"use strict";

// Sajtmaskin preview guest agent. Runs INSIDE one customer project's own Fly
// Machine (SM-080). The control plane (preview-host) is the only client:
// every request must carry the per-machine bearer token that the control
// plane generated when it created the machine. The agent owns the project's
// workspaces, runs install/verify commands and the single `next dev`
// process, and proxies browser traffic to that process on loopback.
//
// Trust model:
//   - No host secret, API key or other project's data exists on this machine.
//   - The dev server binds 127.0.0.1 only; siblings on the private network
//     reach nothing without the token, and the token never leaves the control
//     plane's store and this machine's environment.
//   - Identity is proven, not assumed: `/health` reports the chatId this
//     machine was created for and the control plane refuses any mismatch.
//
// Fail-closed: without a token and chatId the agent refuses to start.

const http = require("node:http");
const path = require("node:path");
const { timingSafeEqual } = require("node:crypto");
const httpProxy = require("http-proxy");

const {
  clearDependencyState,
  copyDirectory,
  isSafeRelativePath,
  isValidWorkspaceName,
  patchWorkspace,
  readDependencyState,
  readManifestFiles,
  readWorkspaceFile,
  removeWorkspace,
  workspaceDirFor,
  writeDependencyState,
  writeWorkspaceSnapshot,
} = require("./lib/workspace.js");
const { childEnv, createDevProcessManager, runCommand } = require("./lib/process.js");
const { resolveWarmBaseDeltaFromDisk } = require("./lib/warm-base.js");
const { isDirectoryLink, takeOverWarmBaseline, warmInPlaceRefusal } = require("./lib/warm-in-place.js");
const {
  isLinkedTreeWorkspace,
  linkLiveTree,
  linkRefusal,
  linkedExecRefusal,
  linkedRunStable,
  stampLiveTree,
  touchesNodeModules,
} = require("./lib/linked-tree.js");
const { RELEASE_FILE_NAME, readGuestRelease } = require("./lib/release.js");

const AGENT_NAME = "sajtmaskin-preview-guest";
const AGENT_VERSION = "1";
const FILE_READ_MAX_BYTES = 4 * 1024 * 1024;
const BODY_MAX_BYTES = 48 * 1024 * 1024;
const EXEC_TIMEOUT_MAX_MS = 30 * 60 * 1000;
const WARM_STATE_NAME = ".sajtmaskin-warm.json";
const WARM_CACHE_STATE_NAME = ".sajtmaskin-warm-cache.json";

function readIntEnv(name, fallback) {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function loadConfig(env = process.env) {
  const token = typeof env.SAJTMASKIN_GUEST_TOKEN === "string" ? env.SAJTMASKIN_GUEST_TOKEN.trim() : "";
  const chatId = typeof env.SAJTMASKIN_GUEST_CHAT_ID === "string" ? env.SAJTMASKIN_GUEST_CHAT_ID.trim() : "";
  const problems = [];
  if (token.length < 16) problems.push("SAJTMASKIN_GUEST_TOKEN missing or shorter than 16 characters");
  if (!chatId) problems.push("SAJTMASKIN_GUEST_CHAT_ID missing");
  return {
    token,
    chatId,
    problems,
    port: readIntEnv("SAJTMASKIN_GUEST_PORT", 7070),
    // Fly's private 6PN network is IPv6. "0.0.0.0" listens on IPv4 only and the
    // control plane's connect to the machine's private IP gets ECONNREFUSED.
    // "::" is dual-stack: reachable on the 6PN address AND 127.0.0.1 (tests).
    // The token, not the bind address, is the access control.
    bindHost: env.SAJTMASKIN_GUEST_BIND?.trim() || "::",
    root: path.resolve(env.SAJTMASKIN_GUEST_ROOT?.trim() || "/workspace"),
    devPort: readIntEnv("SAJTMASKIN_GUEST_DEV_PORT", 3000),
    warmDir: path.resolve(env.SAJTMASKIN_GUEST_WARM_DIR?.trim() || "/opt/sajtmaskin-warm"),
    // Kill switch for the in-place warm baseline (set in the image, never per
    // machine). "0" refuses every warm seed, so every project installs.
    warmInPlace: env.SAJTMASKIN_GUEST_WARM_IN_PLACE?.trim() !== "0",
    // Baked by the image build next to this file (H22), never from the environment.
    releaseFile: path.join(__dirname, RELEASE_FILE_NAME),
  };
}

function json(res, statusCode, payload) {
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function tokenMatches(expected, presented) {
  if (typeof presented !== "string" || !presented) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(presented, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Either header may carry the token. Proxied browser traffic uses the
 * dedicated header so the browser's own `Authorization` passes through to
 * the project untouched; control calls use the bearer form.
 */
function requestHasToken(req, expected) {
  const alt = req.headers["x-sajtmaskin-guest-token"];
  if (typeof alt === "string" && tokenMatches(expected, alt.trim())) return true;
  const auth = req.headers.authorization ?? "";
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    return tokenMatches(expected, auth.slice(7).trim());
  }
  return false;
}

/** Control routes are matched on the raw URL; dot segments are refused outright. */
function rawUrlHasDotSegment(rawUrl) {
  return /(^|\/)(\.|\.\.|%2e|%2e%2e|\.%2e|%2e\.)(\/|\?|$)/i.test(rawUrl);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > BODY_MAX_BYTES) throw new Error("Request body too large.");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Body must be valid JSON.");
  }
}

function createAgent(config) {
  const devProcess = createDevProcessManager();
  // Live's installed tree as stamped after its last checked install, and how
  // many commands run in live now. Every change to the tree drops the stamp; a
  // verify workspace may link to the tree only while a stamp holds
  // (lib/linked-tree.js). Memory only: a restarted agent links nothing.
  const liveTree = { stamp: null, busy: 0 };
  const dropLiveStamp = () => {
    liveTree.stamp = null;
  };
  const restampLive = (fingerprint, { usedFallback = false } = {}) => {
    liveTree.stamp = liveTree.busy > 0 ? null : stampLiveTree({ liveDir: workspaceDir("live"), fingerprint, usedFallback });
  };
  const liveFacts = () => ({
    liveDir: workspaceDir("live"),
    liveFingerprint: readDependencyState(workspaceDir("live"))?.fingerprint ?? null,
    stamp: liveTree.stamp,
    liveBusy: liveTree.busy > 0,
  });
  // The image is immutable, so its identity is read once.
  const release = config.releaseFile ? readGuestRelease(config.releaseFile) : null;
  const proxy = httpProxy.createProxyServer({
    target: `http://127.0.0.1:${config.devPort}`,
    ws: true,
    xfwd: false,
  });
  proxy.on("error", (error, req, resOrSocket) => {
    const message = error instanceof Error ? error.message : "proxy error";
    if (resOrSocket && typeof resOrSocket.writeHead === "function") {
      if (!resOrSocket.headersSent) {
        json(resOrSocket, 502, { error: "guest_proxy_error", message });
      } else {
        try { resOrSocket.end(); } catch { /* closed */ }
      }
      return;
    }
    try { resOrSocket?.destroy?.(); } catch { /* closed */ }
  });

  function warmState() {
    try {
      const raw = require("node:fs").readFileSync(path.join(config.warmDir, WARM_STATE_NAME), "utf8");
      const parsed = JSON.parse(raw);
      return typeof parsed?.fingerprint === "string" ? parsed : null;
    } catch {
      return null;
    }
  }

  /** What the image build put in the npm cache on top of the baseline, or null (older image). */
  function warmCacheState() {
    try {
      const parsed = JSON.parse(
        require("node:fs").readFileSync(path.join(config.warmDir, WARM_CACHE_STATE_NAME), "utf8"),
      );
      return parsed && typeof parsed === "object"
        ? {
            mode: typeof parsed.mode === "string" ? parsed.mode : null,
            packages: Number.isFinite(parsed.packages) ? parsed.packages : null,
            failed: Array.isArray(parsed.failed) ? parsed.failed.length : null,
          }
        : null;
    } catch {
      return null;
    }
  }

  function workspaceDir(name) {
    if (!isValidWorkspaceName(name)) {
      const error = new Error(`Invalid workspace name: "${name}"`);
      error.statusCode = 400;
      throw error;
    }
    return workspaceDirFor(config.root, name);
  }

  function stripProxyPrefix(url) {
    const rest = url.slice("/proxy".length);
    return rest.startsWith("/") ? rest : `/${rest}`;
  }

  async function handle(req, res) {
    const rawUrl = req.url ?? "/";
    if (!requestHasToken(req, config.token)) {
      return json(res, 401, { error: "unauthorized" });
    }
    const method = String(req.method || "GET").toUpperCase();

    // Decide proxy vs control on the RAW url (same as the upgrade handler):
    // the project's own URLs may contain anything, while a control route must
    // be a clean path and never be reachable through a dot-segment rewrite.
    if (rawUrl === "/proxy" || rawUrl.startsWith("/proxy/")) {
      const status = devProcess.status();
      if (!status.running) {
        return json(res, 503, { error: "dev_not_running" });
      }
      delete req.headers["x-sajtmaskin-guest-token"];
      req.url = stripProxyPrefix(rawUrl);
      proxy.web(req, res);
      return undefined;
    }
    if (rawUrlHasDotSegment(rawUrl)) {
      return json(res, 400, { error: "bad_request", message: "Dot segments are not allowed." });
    }
    const url = new URL(rawUrl, "http://guest.invalid");
    const pathname = url.pathname;

    if (method === "GET" && pathname === "/health") {
      return json(res, 200, {
        ok: true,
        agent: AGENT_NAME,
        agentVersion: AGENT_VERSION,
        // H22: { sourceSha, fingerprint } of this image; null before H22 and locally.
        release,
        chatId: config.chatId,
        devPort: config.devPort,
        warm: warmState() ? { fingerprint: warmState().fingerprint, cache: warmCacheState() } : null,
        dev: devProcess.status(),
        platform: process.platform,
        node: process.version,
      });
    }

    const wsMatch = pathname.match(/^\/workspaces\/([^/]+)(?:\/(.*))?$/);
    if (wsMatch) {
      const name = decodeURIComponent(wsMatch[1]);
      const sub = wsMatch[2] ?? "";
      const dir = workspaceDir(name);
      if (sub === "" && method === "PUT") {
        const body = await readJsonBody(req);
        // A full snapshot also removes what the previous one wrote.
        if (name === "live" && touchesNodeModules([...Object.keys(body.files ?? {}), ...readManifestFiles(dir)])) dropLiveStamp();
        const result = writeWorkspaceSnapshot(dir, body.files);
        return json(res, 200, { ok: true, workspace: name, ...result });
      }
      if (sub === "" && method === "PATCH") {
        const body = await readJsonBody(req);
        if (name === "live" && touchesNodeModules([...Object.keys(body.files ?? {}), ...(body.removedPaths ?? [])])) dropLiveStamp();
        const result = patchWorkspace(dir, body.files ?? {}, body.removedPaths ?? []);
        return json(res, 200, { ok: true, workspace: name, ...result });
      }
      if (sub === "" && method === "DELETE") {
        if (name === "live") {
          dropLiveStamp();
          await devProcess.stop({ drainMs: 2000 });
        }
        removeWorkspace(dir);
        return json(res, 200, { ok: true, workspace: name, removed: true });
      }
      if (sub === "file" && method === "GET") {
        const relPath = url.searchParams.get("path") ?? "";
        if (!isSafeRelativePath(relPath)) {
          return json(res, 400, { error: "unsafe_path" });
        }
        return json(res, 200, { ok: true, ...readWorkspaceFile(dir, relPath, FILE_READ_MAX_BYTES) });
      }
      if (sub === "state" && method === "GET") {
        const fs = require("node:fs");
        const probes = {};
        for (const probe of (url.searchParams.get("probe") ?? "").split(",").map((v) => v.trim()).filter(Boolean)) {
          if (!isSafeRelativePath(probe)) continue;
          probes[probe] = fs.existsSync(path.join(dir, ...probe.split("/")));
        }
        return json(res, 200, {
          ok: true,
          exists: fs.existsSync(dir),
          dependencyState: readDependencyState(dir),
          hasNodeModules: fs.existsSync(path.join(dir, "node_modules")),
          probes,
        });
      }
      if (sub === "deps-state" && method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.fingerprint !== "string" || !/^[a-f0-9]{64}$/i.test(body.fingerprint)) {
          return json(res, 400, { error: "invalid_fingerprint" });
        }
        writeDependencyState(dir, body.fingerprint.toLowerCase());
        // The host stamps live only after a checked install: that tree may be
        // linked, unless that install needed the fallback command.
        if (name === "live") restampLive(body.fingerprint, { usedFallback: body.usedFallback === true });
        return json(res, 200, { ok: true });
      }
      if (sub === "seed-node-modules" && method === "POST") {
        const body = await readJsonBody(req);
        const fingerprint = typeof body.fingerprint === "string" ? body.fingerprint.toLowerCase() : "";
        const from = body.from === "live" ? "live" : "warm";
        if (!fingerprint) return json(res, 200, { ok: true, seeded: false, reason: "missing_fingerprint" });
        const fs = require("node:fs");
        const refuse = (reason) => json(res, 200, { ok: true, seeded: false, reason });
        const failed = (error) => refuse(`share_failed:${error instanceof Error ? error.message : "unknown"}`);
        const startedAtMs = Date.now();
        if (from === "live" && body.mode === "link") {
          // Typecheck only: node_modules becomes a link to live's stamped tree (lib/linked-tree.js).
          const refusal = linkRefusal({ workspaceName: name, workspaceDir: dir, fingerprint, ...liveFacts() });
          if (refusal) return refuse(refusal);
          try {
            clearDependencyState(dir);
            linkLiveTree({ workspaceDir: dir, stamp: liveTree.stamp });
          } catch (error) {
            return refuse(`link_failed:${error?.code ?? (error instanceof Error ? error.message : "unknown")}`);
          }
          writeDependencyState(dir, fingerprint);
          return json(res, 200, { ok: true, seeded: true, method: "link", from, mode: "exact", durationMs: Date.now() - startedAtMs });
        }
        // Any other seed into live replaces its tree.
        if (name === "live") dropLiveStamp();
        if (from === "live") {
          const liveDir = workspaceDir("live");
          const liveState = readDependencyState(liveDir);
          if (!liveState || liveState.fingerprint.toLowerCase() !== fingerprint) return refuse("fingerprint_mismatch");
          // A live workspace on the warm baseline is mostly read-only image
          // files; copying them is the slow path H27 removed. Install instead.
          if (isDirectoryLink(liveDir)) return refuse("live_uses_warm_in_place");
          const sourceDir = path.join(liveDir, "node_modules");
          if (!fs.existsSync(sourceDir)) return refuse("source_node_modules_missing");
          // Never copy over a link to live's tree: the copy would start by removing it.
          if (isLinkedTreeWorkspace(dir)) return refuse("workspace_has_node_modules");
          try {
            // The tree is about to be replaced: an older stamp must not survive a
            // failed or partial seed and later read as "fingerprint unchanged".
            clearDependencyState(dir);
            // live → verify stays a full copy: the two workspaces must not share files.
            copyDirectory(sourceDir, path.join(dir, "node_modules"));
          } catch (error) {
            return failed(error);
          }
          writeDependencyState(dir, fingerprint);
          return json(res, 200, { ok: true, seeded: true, method: "copy", from, mode: "exact", durationMs: Date.now() - startedAtMs });
        }
        // "exact": the baseline IS the project's tree (fingerprint equal).
        // "base": the baseline is a subset; the caller installs the delta.
        const warm = warmState();
        if (!warm) return refuse("fingerprint_mismatch");
        const exact = warm.fingerprint.toLowerCase() === fingerprint;
        // Only a caller that asks for it gets a partial tree: an older control
        // plane would stamp it as complete.
        if (!exact && body.mode !== "base") return refuse("fingerprint_mismatch");
        const inPlace = { warmDir: config.warmDir, workspaceName: name, workspaceDir: dir, enabled: config.warmInPlace };
        const refusal = warmInPlaceRefusal(inPlace);
        if (refusal) return refuse(refusal);
        let deltaPackages = [];
        if (!exact) {
          const delta = resolveWarmBaseDeltaFromDisk({ warmProjectDir: path.join(config.warmDir, "project"), workspaceDir: dir });
          if (!delta.ok) return refuse(`base_mismatch:${delta.reason}`);
          deltaPackages = delta.deltaPackages;
        }
        try {
          clearDependencyState(dir);
          takeOverWarmBaseline(inPlace);
        } catch (error) {
          return failed(error);
        }
        // A base seed is incomplete until the caller has installed the delta and
        // checked it; the caller stamps the fingerprint then (`deps-state`).
        if (exact) {
          writeDependencyState(dir, fingerprint);
          if (name === "live") restampLive(fingerprint);
        }
        return json(res, 200, {
          ok: true,
          seeded: true,
          method: "in-place",
          from,
          mode: exact ? "exact" : "base",
          durationMs: Date.now() - startedAtMs,
          ...(exact ? {} : { deltaPackages }),
        });
      }
      if (sub === "exec" && method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.command !== "string" || !body.command.trim()) {
          return json(res, 400, { error: "missing_command" });
        }
        const timeoutMs = Math.min(
          Number.isFinite(body.timeoutMs) && body.timeoutMs > 0 ? body.timeoutMs : EXEC_TIMEOUT_MAX_MS,
          EXEC_TIMEOUT_MAX_MS,
        );
        // A workspace linked to live's tree runs the host's typecheck and nothing
        // else, and only while live's tree is the stamped one (lib/linked-tree.js).
        const linked = name !== "live" && isLinkedTreeWorkspace(dir);
        const stampAtStart = linked ? liveTree.stamp : null;
        if (linked) {
          const refusal = linkedExecRefusal({
            command: body.command,
            workspaceDir: dir,
            fingerprint: readDependencyState(dir)?.fingerprint ?? null,
            ...liveFacts(),
          });
          if (refusal) return json(res, 409, { error: "linked_tree_refused", reason: refusal, message: `Linked workspace: ${refusal}.` });
        }
        require("node:fs").mkdirSync(dir, { recursive: true });
        // A command in live may change its tree: no stamp while it runs, or after.
        const inLive = name === "live";
        if (inLive) {
          liveTree.busy += 1;
          dropLiveStamp();
        }
        let result;
        try {
          result = await runCommand(body.command, {
            cwd: dir,
            env: childEnv(body.env),
            timeoutMs,
          });
        } finally {
          if (inLive) liveTree.busy -= 1;
        }
        if (!linked) return json(res, 200, { ok: true, ...result });
        const stable = linkedRunStable({ stampAtStart, stampNow: liveTree.stamp, liveBusy: liveTree.busy > 0 });
        return json(res, 200, {
          ok: true,
          ...result,
          linkedTree: stable ? { stable: true } : { stable: false, reason: "live_changed_during_run" },
        });
      }
      return json(res, 404, { error: "not_found" });
    }

    if (pathname === "/dev/start" && method === "POST") {
      const body = await readJsonBody(req);
      const dir = workspaceDir("live");
      require("node:fs").mkdirSync(dir, { recursive: true });
      const started = await devProcess.start({
        args: Array.isArray(body.args) ? body.args : ["run", "dev"],
        cwd: dir,
        env: childEnv({
          ...(body.env && typeof body.env === "object" ? body.env : {}),
          PORT: String(config.devPort),
          HOSTNAME: "127.0.0.1",
        }),
      });
      return json(res, 200, { ok: true, ...started });
    }
    if (pathname === "/dev/stop" && method === "POST") {
      const body = await readJsonBody(req);
      const result = await devProcess.stop({
        generation: Number.isSafeInteger(body.generation) ? body.generation : undefined,
        drainMs: Number.isFinite(body.drainMs) ? body.drainMs : undefined,
      });
      return json(res, 200, { ok: true, ...result });
    }
    if (pathname === "/dev/status" && method === "GET") {
      const since = Number.parseInt(url.searchParams.get("since") ?? "0", 10);
      return json(res, 200, { ok: true, ...devProcess.status({ since }) });
    }
    return json(res, 404, { error: "not_found" });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 400;
      if (!res.headersSent) {
        json(res, statusCode, {
          error: error?.code === "UNSAFE_WORKSPACE_PATH" ? "unsafe_path" : "bad_request",
          message: error instanceof Error ? error.message : "Unexpected guest error.",
        });
      } else {
        try { res.end(); } catch { /* closed */ }
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    try {
      if (!requestHasToken(req, config.token)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const url = req.url ?? "/";
      if (!(url === "/proxy" || url.startsWith("/proxy/"))) {
        socket.destroy();
        return;
      }
      if (!devProcess.status().running) {
        socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      delete req.headers["x-sajtmaskin-guest-token"];
      req.url = stripProxyPrefix(url);
      proxy.ws(req, socket, head);
    } catch {
      try { socket.destroy(); } catch { /* closed */ }
    }
  });

  return { server, devProcess, config };
}

async function main() {
  const config = loadConfig();
  if (config.problems.length > 0) {
    console.error(`[preview-guest] refusing to start: ${config.problems.join("; ")}`);
    process.exit(2);
  }
  const { server, devProcess } = createAgent(config);
  server.listen(config.port, config.bindHost, () => {
    console.log(
      `[preview-guest] listening on http://${config.bindHost}:${config.port} for chat ${config.chatId} (root ${config.root})`,
    );
  });
  const shutdown = () => {
    devProcess.shutdown().finally(() => process.exit(0));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`[preview-guest] fatal: ${error instanceof Error ? error.stack : error}`);
    process.exit(1);
  });
}

module.exports = {
  AGENT_NAME,
  AGENT_VERSION,
  WARM_CACHE_STATE_NAME,
  WARM_STATE_NAME,
  createAgent,
  loadConfig,
  tokenMatches,
};
