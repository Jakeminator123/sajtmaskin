/**
 * Guard tests for the SM-080 guest agent (`guest/agent.js`), run against a
 * real agent process on loopback:
 *
 *   1. Fail-closed startup config (no token / no chatId refuses).
 *   2. Every endpoint requires the per-machine bearer token; the proxy too.
 *   3. Workspace writes stay inside the workspace (traversal, absolute, drive
 *      letter) and binary transport entries land as bytes.
 *   4. exec settles on timeout; dev start/status/proxy/stop lifecycle works.
 *   5. The warm-layer fingerprint equals the host's dependencyFingerprint for
 *      the same files (the policy string is duplicated on purpose).
 *
 * Plain node, no framework: node scripts/test-guest-agent.mjs
 *   6. Warm seeding: an exact fingerprint takes the whole warm tree
 *      (`warm-seed`), the baseline plus extra packages takes the baseline and
 *      installs only the delta (`base-seed`), and any changed baseline version,
 *      removed baseline package or lockfile falls back to a full install
 *      (`cold-install`). Hard links are used when possible, never for files
 *      npm rewrites in place, and symlinks stay relative.
 */
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const agentModule = require("../guest/agent.js");
const warmState = require("../guest/scripts/write-warm-state.cjs");

const tmp = mkdtempSync(join(tmpdir(), "preview-guest-test-"));
process.env.PREVIEW_HOST_DATA_DIR = join(tmp, "host-data");
const packageInstall = require("../src/runtime/package-install.js");
const guestWorkspace = require("../guest/lib/workspace.js");
const warmBase = require("../guest/lib/warm-base.js");
const { createGuestClient } = require("../src/machines/guest-client.js");
const { installInGuest } = require("../src/runtime/machine-runtime.js");

let failures = 0;
function check(label, condition) {
  if (condition) console.log(`  OK    ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL  ${label}`);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// 0. The stop predicate treats a signal-ended child as ended (CI hang 2026-10-22).
{
  const { createDevProcessManager } = require("../guest/lib/process.js");
  const probe = createDevProcessManager().childHasEndedForTesting;
  check("signal-killed child counts as ended", probe({ exitCode: null, child: { exitCode: null, signalCode: "SIGKILL" } }));
  check("exit-0 child counts as ended", probe({ exitCode: null, child: { exitCode: 0, signalCode: null } }));
  check("recorded entry exit counts as ended", probe({ exitCode: 1, child: { exitCode: null, signalCode: null } }));
  check("running child does not count as ended", !probe({ exitCode: null, child: { exitCode: null, signalCode: null } }));
}

// 1. Config fail-closed.
{
  const bad = agentModule.loadConfig({});
  check("config without token/chatId reports problems", bad.problems.length === 2);
  const short = agentModule.loadConfig({ SAJTMASKIN_GUEST_TOKEN: "short", SAJTMASKIN_GUEST_CHAT_ID: "c" });
  check("short token is rejected", short.problems.some((p) => /16 characters/.test(p)));
  check("tokenMatches is exact", agentModule.tokenMatches("abcdefghijklmnop", "abcdefghijklmnop") && !agentModule.tokenMatches("abcdefghijklmnop", "abcdefghijklmnoq"));
}

// 5. Fingerprint parity with the host.
{
  const baseline = { "package.json": JSON.stringify({ name: "x", dependencies: { next: "16.4.2" } }) };
  check(
    "warm fingerprint equals host dependencyFingerprint",
    warmState.dependencyFingerprintFromFiles(baseline) === packageInstall.dependencyFingerprint(baseline),
  );
  check(
    "warm policy string equals host DEPENDENCY_INSTALL_POLICY",
    warmState.DEPENDENCY_INSTALL_POLICY === packageInstall.DEPENDENCY_INSTALL_POLICY,
  );
  const warmDir = join(tmp, "warm");
  mkdirSync(join(warmDir, "project"), { recursive: true });
  writeFileSync(join(warmDir, "project", "package.json"), baseline["package.json"]);
  const state = warmState.writeWarmState(warmDir);
  check("writeWarmState stamps the same fingerprint", state.fingerprint === packageInstall.dependencyFingerprint(baseline));
}

// 6a. A small warm node_modules for the seed guards below: one package with a
// nested file, npm's root-level hidden lockfile and a relative `.bin` link.
const WARM_BASELINE = JSON.stringify({ name: "x", dependencies: { next: "16.4.2" } });
const canSymlink = process.platform !== "win32";
{
  const modules = join(tmp, "warm", "project", "node_modules");
  mkdirSync(join(modules, "next", "dist", "bin"), { recursive: true });
  mkdirSync(join(modules, ".bin"), { recursive: true });
  writeFileSync(join(modules, "next", "package.json"), JSON.stringify({ name: "next", version: "16.4.2" }));
  writeFileSync(join(modules, "next", "dist", "bin", "next"), "#!/usr/bin/env node\n");
  writeFileSync(join(modules, ".package-lock.json"), JSON.stringify({ name: "x", lockfileVersion: 3 }));
  if (canSymlink) symlinkSync("../next/dist/bin/next", join(modules, ".bin", "next"));
}

// 6b. The delta rule, without a process.
{
  const delta = (project, lockfiles = []) =>
    warmBase.resolveWarmBaseDelta({ warmPackageJson: WARM_BASELINE, projectPackageJson: JSON.stringify(project), lockfiles });
  const added = delta({ name: "p", dependencies: { next: "16.4.2", three: "0.185.1" }, devDependencies: { "@types/three": "^0.185.0" } });
  check("baseline + extra packages is a base seed and names the delta", added.ok === true && added.deltaPackages.join(",") === "@types/three,three");
  check("identical dependencies with another name is a base seed with an empty delta", delta({ name: "other", dependencies: { next: "16.4.2" } }).deltaPackages?.length === 0);
  check("a changed baseline version is refused", delta({ dependencies: { next: "16.4.3", three: "0.185.1" } }).reason === "baseline_version_differs:next");
  check("a removed baseline package is refused", delta({ dependencies: { three: "0.185.1" } }).reason === "baseline_package_missing:next");
  check("a lockfile is refused", delta({ dependencies: { next: "16.4.2", three: "0.185.1" } }, ["package-lock.json"]).reason === "lockfile:package-lock.json");
  check("another package manager is refused", delta({ packageManager: "pnpm@10.0.0", dependencies: { next: "16.4.2" } }).reason === "package_manager_not_npm");
  check("overrides the baseline lacks are refused", delta({ dependencies: { next: "16.4.2" }, overrides: { react: "19.0.0" } }).reason === "field_differs:overrides");
  check("an unreadable project package.json is refused", warmBase.resolveWarmBaseDelta({ warmPackageJson: WARM_BASELINE, projectPackageJson: "{nope" }).reason === "project_package_json_unreadable");
}

// 6c. seedDirectory: links where possible, copies otherwise, never shares root files.
{
  const source = join(tmp, "warm", "project", "node_modules");
  const linked = join(tmp, "seed-linked");
  const linkResult = guestWorkspace.seedDirectory(source, linked);
  const nested = ["next", "dist", "bin", "next"];
  const sameInode = (a, b) => statSync(a).ino === statSync(b).ino;
  check(`seedDirectory reports its method (${linkResult.method}, ${linkResult.linkedFiles} linked, ${linkResult.copiedFiles} copied)`, linkResult.method === "hardlink" || linkResult.method === "copy");
  if (linkResult.method === "hardlink") {
    check("nested files are hard links to the warm layer", sameInode(join(source, ...nested), join(linked, ...nested)));
  }
  check("root-level files are copies (npm rewrites .package-lock.json in place)", !sameInode(join(source, ".package-lock.json"), join(linked, ".package-lock.json")));
  writeFileSync(join(linked, ".package-lock.json"), "changed");
  check("writing a seeded root file leaves the warm layer untouched", readFileSync(join(source, ".package-lock.json"), "utf8").includes("lockfileVersion"));
  if (canSymlink) {
    check("relative symlinks stay relative (not rewritten into the warm layer)", readlinkSync(join(linked, ".bin", "next")) === "../next/dist/bin/next");
  }
  rmSync(join(linked, "next"), { recursive: true, force: true });
  check("removing a seeded package leaves the warm layer intact", existsSync(join(source, ...nested)));

  const copied = join(tmp, "seed-copied");
  const copyResult = guestWorkspace.seedDirectory(source, copied, { preferLinks: false });
  check("preferLinks:false copies every file", copyResult.method === "copy" && copyResult.linkedFiles === 0 && !sameInode(join(source, ...nested), join(copied, ...nested)));
  check("copied tree has the same content", readFileSync(join(copied, "next", "package.json"), "utf8") === readFileSync(join(source, "next", "package.json"), "utf8"));
  writeFileSync(join(copied, "stale.txt"), "x");
  guestWorkspace.seedDirectory(source, copied, { preferLinks: false });
  check("seeding replaces the target instead of merging into it", !existsSync(join(copied, "stale.txt")));
}

// Spawn a real agent.
const token = "test-token-0123456789abcdef";
const chatId = "chat-guest-test";
const port = await freePort();
const root = join(tmp, "root");
const agent = spawn(process.execPath, [join(process.cwd(), "guest", "agent.js")], {
  env: {
    ...process.env,
    SAJTMASKIN_GUEST_TOKEN: token,
    SAJTMASKIN_GUEST_CHAT_ID: chatId,
    SAJTMASKIN_GUEST_PORT: String(port),
    SAJTMASKIN_GUEST_BIND: "127.0.0.1",
    SAJTMASKIN_GUEST_ROOT: root,
    SAJTMASKIN_GUEST_DEV_PORT: String(await freePort()),
    SAJTMASKIN_GUEST_WARM_DIR: join(tmp, "warm"),
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const agentLog = [];
agent.stdout.on("data", (chunk) => agentLog.push(String(chunk)));
agent.stderr.on("data", (chunk) => agentLog.push(String(chunk)));
const base = `http://127.0.0.1:${port}`;
const auth = { authorization: `Bearer ${token}` };

async function call(method, path, body, headers = auth) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
  return { status: res.status, body: parsed, text };
}

async function waitForAgent() {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const res = await call("GET", "/health");
      if (res.status === 200) return res.body;
    } catch { /* not yet */ }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`agent did not start: ${agentLog.join("")}`);
}

try {
  const health = await waitForAgent();
  check("health reports agent identity and chatId", health.agent === "sajtmaskin-preview-guest" && health.chatId === chatId);
  check("health reports warm fingerprint", typeof health.warm?.fingerprint === "string");
  check("health reports release null without a baked guest-release.json (H22)", health.release === null);

  // 2. Auth.
  const noAuth = await call("GET", "/health", undefined, {});
  check("health without token is 401", noAuth.status === 401);
  const wrongAuth = await call("GET", "/health", undefined, { authorization: "Bearer nope-nope-nope-nope" });
  check("health with wrong token is 401", wrongAuth.status === 401);
  const proxyNoAuth = await call("GET", "/proxy/", undefined, {});
  check("proxy without token is 401", proxyNoAuth.status === 401);
  const proxyNoDev = await call("GET", "/proxy/");
  check("proxy before dev start is 503", proxyNoDev.status === 503 && proxyNoDev.body.error === "dev_not_running");

  // 3. Workspace writes.
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const put = await call("PUT", "/workspaces/live", {
    files: {
      "package.json": { encoding: "utf8", content: JSON.stringify({ name: "p", private: true, scripts: { dev: "node server.js" } }) },
      "server.js": {
        encoding: "utf8",
        content: [
          "const http = require('node:http');",
          "const fs = require('node:fs');",
          "const port = Number(process.env.PORT);",
          "http.createServer((req, res) => {",
          "  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });",
          "  res.end('<html><body><h1>' + fs.readFileSync('message.txt', 'utf8') + '</h1><p>' + req.url + ' filler filler filler filler filler filler filler</p></body></html>');",
          "}).listen(port, process.env.HOSTNAME || '127.0.0.1');",
        ].join("\n"),
      },
      "message.txt": "hello-v1",
      "public/img.png": { encoding: "base64", content: png.toString("base64") },
    },
  });
  check("full snapshot write succeeds", put.status === 200 && put.body.written === 4);
  check("utf8 file landed", readFileSync(join(root, "live", "message.txt"), "utf8") === "hello-v1");
  check("binary file landed as bytes", readFileSync(join(root, "live", "public", "img.png")).equals(png));

  const traversal = await call("PATCH", "/workspaces/live", { files: { "../escape.txt": "x" } });
  check("traversal path is rejected", traversal.status === 400 && traversal.body.error === "unsafe_path");
  check("traversal wrote nothing", !existsSync(join(root, "escape.txt")));
  const absolute = await call("PATCH", "/workspaces/live", { files: { "/etc/passwd": "x" } });
  check("absolute path is rejected", absolute.status === 400);
  const drive = await call("PATCH", "/workspaces/live", { files: { "C:/x.txt": "x" } });
  check("drive-letter path is rejected", drive.status === 400);
  const badWs = await call("PUT", "/workspaces/../live", { files: {} });
  check("invalid workspace name is rejected", badWs.status === 400 || badWs.status === 404);

  const patch = await call("PATCH", "/workspaces/live", { files: { "message.txt": "hello-v2" }, removedPaths: ["public/img.png"] });
  check("patch writes and removes", patch.status === 200 && patch.body.written === 1 && patch.body.removed === 1);
  check("patch removed the binary", !existsSync(join(root, "live", "public", "img.png")));
  const file = await call("GET", "/workspaces/live/file?path=message.txt");
  check("file read returns content", file.body.exists === true && file.body.content === "hello-v2");
  const badRead = await call("GET", `/workspaces/live/file?path=${encodeURIComponent("../x")}`);
  check("file read rejects traversal", badRead.status === 400);

  const deps = await call("POST", "/workspaces/live/deps-state", { fingerprint: "a".repeat(64) });
  const state = await call("GET", "/workspaces/live/state?probe=message.txt,node_modules/x");
  check("deps-state round-trips through state", deps.status === 200 && state.body.dependencyState?.fingerprint === "a".repeat(64));
  check("state probes report existence", state.body.probes["message.txt"] === true && state.body.probes["node_modules/x"] === false);

  // 4. exec + dev lifecycle.
  const exec = await call("POST", "/workspaces/live/exec", { command: "node -p 40+2", timeoutMs: 20_000 });
  check("exec runs a command", exec.status === 200 && exec.body.exitCode === 0 && /42/.test(exec.body.output));
  const hang = join(tmp, "hang.mjs");
  writeFileSync(hang, "setTimeout(() => {}, 60000)\n");
  const startedAt = Date.now();
  const timeout = await call("POST", "/workspaces/live/exec", { command: `node ${hang}`, timeoutMs: 1500 });
  check("exec settles on timeout", timeout.body.timedOut === true && timeout.body.exitCode === 124 && Date.now() - startedAt < 20_000);
  // A script FILE, not `node -e`/`-p`: the command goes through `sh -lc` on
  // Linux, where parentheses are shell syntax (the same lesson as
  // test-runtime-guards.mjs).
  const envProbe = join(tmp, "env-probe.cjs");
  writeFileSync(envProbe, "console.log(String(process.env.SAJTMASKIN_GUEST_TOKEN) + String(process.env.LD_PRELOAD));\n");
  const envLeak = await call("POST", "/workspaces/live/exec", {
    command: `node ${envProbe}`,
    env: { LD_PRELOAD: "/evil.so" },
    timeoutMs: 20_000,
  });
  check("guest token and non-allowlisted env never reach child processes", /^undefinedundefined/m.test(envLeak.body.output.trim()));

  const devStart = await call("POST", "/dev/start", { args: ["run", "dev"], env: { SAJTMASKIN_PREVIEW_BASE_PATH: "/x" } });
  check("dev start returns a generation", devStart.status === 200 && devStart.body.generation === 1);
  let page = null;
  for (let i = 0; i < 40 && !page; i += 1) {
    const res = await call("GET", "/proxy/x/");
    if (res.status === 200) page = res.text;
    else await new Promise((resolve) => setTimeout(resolve, 250));
  }
  check("proxy serves the dev process", typeof page === "string" && page.includes("hello-v2") && page.includes("/x/"));
  const viaHeader = await call("GET", "/proxy/x/with-header", undefined, {
    "x-sajtmaskin-guest-token": token,
    authorization: "Bearer browser-token-passes-through",
  });
  check("proxy accepts the dedicated token header and keeps the browser Authorization", viaHeader.status === 200 && viaHeader.text.includes("/x/with-header"));
  // fetch() normalizes dot segments before sending, so use a raw socket.
  const rawRequest = (path) =>
    new Promise((resolve, reject) => {
      const socket = connect(port, "127.0.0.1");
      let data = "";
      socket.on("data", (chunk) => { data += String(chunk); });
      socket.on("end", () => resolve(data));
      socket.on("error", reject);
      socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${token}\r\nConnection: close\r\n\r\n`);
    });
  const dotControl = await rawRequest("/proxy/%2e%2e/dev/status");
  check("dot-segment reach through proxy is proxied, not a control call", !dotControl.includes('"generation"'));
  const dotRaw = await rawRequest("/workspaces/live/../live/state");
  check("dot segments on control routes are refused", /^HTTP\/1\.1 400/.test(dotRaw));
  const status = await call("GET", "/dev/status?since=0");
  check("dev status reports running", status.body.running === true && status.body.generation === 1);
  const mismatch = await call("POST", "/dev/stop", { generation: 99 });
  check("dev stop with wrong generation is a no-op", mismatch.body.stopped === false);
  const stop = await call("POST", "/dev/stop", { generation: 1 });
  check("dev stop stops the process", stop.body.stopped === true);
  const after = await call("GET", "/dev/status");
  check("dev status reports stopped", after.body.running === false);

  // Regression (CI 2026-10-22): a second stop of a signal-killed process must
  // return immediately, not wait for a `close` that already fired.
  const stopAgainAt = Date.now();
  const stopAgain = await call("POST", "/dev/stop", { generation: 1 });
  check("stop after a signal-ended process returns at once", stopAgain.status === 200 && Date.now() - stopAgainAt < 3000);

  // Crash → restart: the next start must not wait on the dead process either.
  await call("PATCH", "/workspaces/live", { files: { "server.js": "process.exit(3);" } });
  const crashStart = await call("POST", "/dev/start", { args: ["run", "dev"] });
  check("start after stop yields a new generation", crashStart.body.generation === 2);
  let crashed = null;
  for (let i = 0; i < 40 && !crashed; i += 1) {
    const res = await call("GET", "/dev/status");
    if (res.body.running === false && res.body.generation === 2) crashed = res.body;
    else await new Promise((resolve) => setTimeout(resolve, 250));
  }
  check("crashed dev process reports its exit code", crashed?.exitCode === 3);
  const restartAt = Date.now();
  const restart = await call("POST", "/dev/start", { args: ["run", "dev"] });
  check("restart after crash does not hang", restart.body.generation === 3 && Date.now() - restartAt < 3000);
  await call("POST", "/dev/stop", { generation: 3 });

  const delAt = Date.now();
  const del = await call("DELETE", "/workspaces/live");
  check("workspace delete removes the directory", del.status === 200 && !existsSync(join(root, "live")));
  check("workspace delete after a stopped dev process is prompt", Date.now() - delAt < 8000);

  // 6d. Seed endpoint over HTTP.
  const fp = (packageJson) => packageInstall.dependencyFingerprint({ "package.json": packageJson });
  const putPackageJson = (workspace, packageJson, extra = {}) =>
    call("PUT", `/workspaces/${workspace}`, {
      files: { "package.json": { encoding: "utf8", content: packageJson }, ...extra },
    });
  const seed = (workspace, body) => call("POST", `/workspaces/${workspace}/seed-node-modules`, body);
  const stateOf = async (workspace) => (await call("GET", `/workspaces/${workspace}/state`)).body;
  const withThree = JSON.stringify({ name: "p", dependencies: { next: "16.4.2", three: "0.185.1" } });
  const otherNext = JSON.stringify({ name: "p", dependencies: { next: "16.4.3", three: "0.185.1" } });
  {
    await putPackageJson("verify-seed-exact", WARM_BASELINE);
    const exact = await seed("verify-seed-exact", { fingerprint: fp(WARM_BASELINE), from: "warm" });
    check(`exact fingerprint seeds the whole warm tree (${exact.body.method})`, exact.body.seeded === true && exact.body.mode === "exact" && typeof exact.body.durationMs === "number");
    const exactState = await stateOf("verify-seed-exact");
    check("exact seed stamps the fingerprint", exactState.dependencyState?.fingerprint === fp(WARM_BASELINE) && exactState.hasNodeModules === true);

    await putPackageJson("verify-seed-base", withThree);
    await call("POST", "/workspaces/verify-seed-base/deps-state", { fingerprint: "b".repeat(64) });
    const legacy = await seed("verify-seed-base", { fingerprint: fp(withThree), from: "warm" });
    check("without mode:base a different fingerprint is refused as before", legacy.body.seeded === false && legacy.body.reason === "fingerprint_mismatch");
    check("a refused seed leaves the workspace untouched", (await stateOf("verify-seed-base")).dependencyState?.fingerprint === "b".repeat(64));
    const base = await seed("verify-seed-base", { fingerprint: fp(withThree), from: "warm", mode: "base" });
    check("baseline + three is a base seed that names the delta", base.body.seeded === true && base.body.mode === "base" && base.body.deltaPackages?.join(",") === "three");
    const baseState = await stateOf("verify-seed-base");
    check("base seed copies the baseline tree", existsSync(join(root, "verify-seed-base", "node_modules", "next", "package.json")) && !existsSync(join(root, "verify-seed-base", "node_modules", "three")));
    check("base seed does not stamp a fingerprint and clears an older one", baseState.dependencyState === null);

    await putPackageJson("verify-seed-drift", otherNext);
    const drift = await seed("verify-seed-drift", { fingerprint: fp(otherNext), from: "warm", mode: "base" });
    check("a changed baseline version is not seeded", drift.body.seeded === false && drift.body.reason === "base_mismatch:baseline_version_differs:next");
    check("a refused base seed creates no node_modules", (await stateOf("verify-seed-drift")).hasNodeModules === false);

    await putPackageJson("verify-seed-lock", withThree, { "package-lock.json": { encoding: "utf8", content: "{}" } });
    const locked = await seed("verify-seed-lock", { fingerprint: fp(withThree), from: "warm", mode: "base" });
    check("a workspace with a lockfile is not base seeded", locked.body.seeded === false && locked.body.reason === "base_mismatch:lockfile:package-lock.json");
    const health = (await call("GET", "/health")).body;
    check("health reports no cache state for an image without one", health.warm?.cache === null);
  }

  // 6e. Host install flow against the real agent. Only the package manager is
  // faked: "install" creates the declared packages that are missing, and
  // `npm ls` answers from what is really on the guest's disk.
  {
    const realGuest = createGuestClient({ baseUrl: base, token });
    const modulesOf = (workspace) => join(root, workspace, "node_modules");
    const makeGuest = ({ failInstalls = 0 } = {}) => {
      const calls = { installs: 0, removals: 0, seeds: [] };
      let remainingFailures = failInstalls;
      const guest = {
        ...realGuest,
        seedNodeModules: (name, options) => {
          calls.seeds.push(options.mode ?? "exact");
          return realGuest.seedNodeModules(name, options);
        },
        patchWorkspace: (name, files, removedPaths) => {
          if (removedPaths.includes("node_modules")) calls.removals += 1;
          return realGuest.patchWorkspace(name, files, removedPaths);
        },
        exec: async (name, { command, timeoutMs, env }) => {
          if (command.startsWith("npm install")) {
            calls.installs += 1;
            if (remainingFailures > 0) {
              remainingFailures -= 1;
              return { exitCode: 1, signal: null, timedOut: false, durationMs: 1, output: "npm error code ETARGET" };
            }
            const declared = JSON.parse(readFileSync(join(root, name, "package.json"), "utf8")).dependencies ?? {};
            for (const dep of Object.keys(declared)) {
              const dir = join(modulesOf(name), dep);
              if (existsSync(dir)) continue;
              mkdirSync(dir, { recursive: true });
              writeFileSync(join(dir, "package.json"), JSON.stringify({ name: dep, version: "0.0.0-installed" }));
            }
            return { exitCode: 0, signal: null, timedOut: false, durationMs: 1, output: "" };
          }
          if (command.startsWith("npm ls")) {
            const present = existsSync(modulesOf(name))
              ? readdirSync(modulesOf(name)).filter((entry) => !entry.startsWith("."))
              : [];
            return {
              exitCode: 0,
              durationMs: 1,
              output: JSON.stringify({ dependencies: Object.fromEntries(present.map((dep) => [dep, { version: "x" }])) }),
            };
          }
          return realGuest.exec(name, { command, timeoutMs, env });
        },
      };
      return { guest, calls };
    };
    // H22 D6: one host log line per installation, captured instead of stdout.
    const installLines = [];
    const writeInstallLogLine = (line) => installLines.push(line);
    const lastInstallLine = () => {
      const line = installLines.at(-1) ?? "";
      return line.startsWith("[preview-host] guest-install ") ? JSON.parse(line.slice("[preview-host] guest-install ".length)) : null;
    };
    const run = async (workspace, packageJson, options) => {
      await putPackageJson(workspace, packageJson);
      const { guest, calls } = makeGuest(options);
      const linesBefore = installLines.length;
      const outcome = await installInGuest({ guest, workspace, filesJson: { "package.json": packageJson }, log: async () => {}, writeInstallLogLine });
      return { outcome, calls, state: await stateOf(workspace), lines: installLines.length - linesBefore, line: lastInstallLine() };
    };

    const exactRun = await run("verify-flow-exact", WARM_BASELINE);
    check(
      `warm-seed writes one install log line (${JSON.stringify(exactRun.line)})`,
      exactRun.lines === 1 && exactRun.line?.installType === "warm-seed" && exactRun.line.ok === true &&
        typeof exactRun.line.durationMs === "number" && exactRun.line.deltaPackageCount === null,
    );
    check(
      `exact baseline reports warm-seed (${JSON.stringify(exactRun.outcome.installType)}, ${exactRun.outcome.seedMethod})`,
      exactRun.outcome.installType === "warm-seed" && exactRun.outcome.seededFrom === "warm" && exactRun.calls.installs === 0 &&
        ["hardlink", "copy"].includes(exactRun.outcome.seedMethod),
    );

    const baseRun = await run("verify-flow-base", withThree);
    check(
      `baseline + three reports base-seed (${JSON.stringify(baseRun.outcome.installType)})`,
      baseRun.outcome.installType === "base-seed" && baseRun.outcome.seededFrom === "warm" && baseRun.outcome.deltaPackageCount === 1 &&
        typeof baseRun.outcome.durationMs === "number" && typeof baseRun.outcome.seedDurationMs === "number",
    );
    check("base-seed runs the package manager once, on top of the baseline", baseRun.calls.installs === 1 && baseRun.calls.removals === 0 &&
      readFileSync(join(modulesOf("verify-flow-base"), "next", "package.json"), "utf8").includes("16.4.2") && existsSync(join(modulesOf("verify-flow-base"), "three")));
    check("base-seed stamps the fingerprint only after the install", baseRun.state.dependencyState?.fingerprint === fp(withThree));
    check(
      `base-seed writes one install log line with the delta size and nothing about the chat (${installLines.at(-1)})`,
      baseRun.lines === 1 && baseRun.line?.installType === "base-seed" && baseRun.line.deltaPackageCount === 1 && baseRun.line.ok === true &&
        Object.keys(baseRun.line).sort().join(",") === "deltaPackageCount,durationMs,installType,ok" &&
        !/three|verify-flow|chat/.test(installLines.at(-1)),
    );
    const again = await makeGuest();
    const linesBeforeSkip = installLines.length;
    const skipped = await installInGuest({ guest: again.guest, workspace: "verify-flow-base", filesJson: { "package.json": withThree }, log: async () => {}, writeInstallLogLine });
    check("the next boot with the same dependencies skips", skipped.installType === "skip" && again.calls.installs === 0);
    check("a skip is not an installation and writes no install log line", installLines.length === linesBeforeSkip);

    const driftRun = await run("verify-flow-drift", otherNext);
    check(
      `a changed baseline version reports cold-install (${JSON.stringify(driftRun.outcome.installType)})`,
      driftRun.outcome.installType === "cold-install" && driftRun.outcome.seededFrom === null && driftRun.calls.installs === 1 &&
        driftRun.outcome.seedMethod === undefined,
    );
    check("cold-install got no seeded baseline", readFileSync(join(modulesOf("verify-flow-drift"), "next", "package.json"), "utf8").includes("0.0.0-installed"));

    check(
      "cold-install writes one install log line",
      driftRun.lines === 1 && driftRun.line?.installType === "cold-install" && driftRun.line.ok === true && driftRun.line.deltaPackageCount === null,
    );

    const failRun = await run("verify-flow-fallback", withThree, { failInstalls: 1 });
    check(
      "a failed install on the baseline drops the seed and falls back to a full install",
      failRun.outcome.installType === "cold-install" && failRun.outcome.seededFrom === null && failRun.calls.installs === 2 && failRun.calls.removals === 1 &&
        readFileSync(join(modulesOf("verify-flow-fallback"), "next", "package.json"), "utf8").includes("0.0.0-installed"),
    );
    check("a base seed that falls back is still ONE install log line (cold-install)", failRun.lines === 1 && failRun.line?.installType === "cold-install");

    await putPackageJson("verify-flow-failed", otherNext);
    const failedGuest = makeGuest({ failInstalls: 2 });
    const linesBeforeFailure = installLines.length;
    const failedInstall = await installInGuest({
      guest: failedGuest.guest, workspace: "verify-flow-failed",
      filesJson: { "package.json": otherNext }, log: async () => {}, writeInstallLogLine,
    }).then(() => null, (err) => err);
    const failedLine = lastInstallLine();
    check(
      `a failed installation writes one line with ok:false (${installLines.at(-1)})`,
      failedInstall instanceof Error && installLines.length === linesBeforeFailure + 1 && failedLine?.ok === false &&
        failedLine.installType === "cold-install" && typeof failedLine.failureReason === "string",
    );

    // An install that exits 0 but leaves the dependencies out is a failed installation too.
    await putPackageJson("verify-flow-postcondition", otherNext);
    const emptyGuest = makeGuest();
    emptyGuest.guest.exec = async (name, { command }) =>
      command.startsWith("npm ls")
        ? { exitCode: 0, durationMs: 1, output: JSON.stringify({ dependencies: {} }) }
        : { exitCode: 0, signal: null, timedOut: false, durationMs: 1, output: "" };
    const linesBeforePostcondition = installLines.length;
    const postconditionError = await installInGuest({
      guest: emptyGuest.guest, workspace: "verify-flow-postcondition",
      filesJson: { "package.json": otherNext }, log: async () => {}, writeInstallLogLine,
    }).then(() => null, (err) => err);
    const postconditionLine = lastInstallLine();
    check(
      `a failed dependency postcondition writes one line with ok:false (${installLines.at(-1)})`,
      /Dependency postcondition failed/.test(postconditionError?.message ?? "") && installLines.length === linesBeforePostcondition + 1 &&
        postconditionLine?.ok === false && postconditionLine.failureReason === "postcondition_failed" && postconditionLine.installType === "cold-install",
    );

    const cleanupWorkspace = "verify-flow-cleanup-error";
    await putPackageJson(cleanupWorkspace, withThree);
    const cleanupRun = makeGuest({ failInstalls: 1 });
    cleanupRun.guest.patchWorkspace = async () => { throw new Error("seed cleanup failed"); };
    const blockedOnCleanup = await installInGuest({
      guest: cleanupRun.guest, workspace: cleanupWorkspace,
      filesJson: { "package.json": withThree }, log: async () => {},
    }).then(() => false, (err) => err.message === "seed cleanup failed");
    check("a failed seed cleanup stops before the cold install", blockedOnCleanup && cleanupRun.calls.installs === 1);

    const lockedFiles = { "package.json": withThree, "package-lock.json": "{}" };
    await call("PUT", "/workspaces/verify-flow-lock", {
      files: Object.fromEntries(Object.entries(lockedFiles).map(([name, content]) => [name, { encoding: "utf8", content }])),
    });
    const lockGuest = makeGuest();
    lockGuest.guest.exec = async (name, { command }) =>
      command.startsWith("npm ls")
        ? { exitCode: 0, durationMs: 1, output: JSON.stringify({ dependencies: { next: {}, three: {} } }) }
        : { exitCode: 0, signal: null, timedOut: false, durationMs: 1, output: "" };
    const lockRun = await installInGuest({ guest: lockGuest.guest, workspace: "verify-flow-lock", filesJson: lockedFiles, log: async () => {} });
    check("a project with a lockfile never asks for a base seed", lockRun.installType === "cold-install" && !lockGuest.calls.seeds.includes("base"));

    // A follow-up that adds a package to an installed workspace keeps its tree.
    const grown = JSON.stringify({ name: "p", dependencies: { next: "16.4.2", three: "0.185.1", "maplibre-gl": "^5" } });
    await call("PATCH", "/workspaces/verify-flow-base", { files: { "package.json": { encoding: "utf8", content: grown } }, removedPaths: [] });
    const growGuest = makeGuest();
    const grownRun = await installInGuest({ guest: growGuest.guest, workspace: "verify-flow-base", filesJson: { "package.json": grown }, log: async () => {} });
    check("an existing node_modules is not replaced by the baseline", grownRun.installType === "cold-install" && !growGuest.calls.seeds.includes("base") &&
      existsSync(join(modulesOf("verify-flow-base"), "three")) && existsSync(join(modulesOf("verify-flow-base"), "maplibre-gl")));

    const metrics = packageInstall.installMetrics("base-seed", Date.now(), "warm", { seedMethod: "magic", seedDurationMs: -1, deltaPackageCount: 2.4, extra: "x" });
    check("installMetrics keeps only valid detail fields", metrics.seedMethod === undefined && metrics.seedDurationMs === undefined && metrics.deltaPackageCount === 2 && metrics.extra === undefined);
    check("base-seed is a declared install type", packageInstall.INSTALL_TYPES.includes("base-seed"));
  }

  // IPv6: Fly's private network is IPv6-only, so the default bind must answer
  // on an IPv6 address. Second agent with the default bind, reached via ::1.
  const v6Port = await freePort();
  const v6Agent = spawn(process.execPath, [join(process.cwd(), "guest", "agent.js")], {
    env: {
      ...process.env,
      SAJTMASKIN_GUEST_TOKEN: token,
      SAJTMASKIN_GUEST_CHAT_ID: "chat-v6",
      SAJTMASKIN_GUEST_PORT: String(v6Port),
      SAJTMASKIN_GUEST_ROOT: join(tmp, "root-v6"),
      SAJTMASKIN_GUEST_DEV_PORT: String(await freePort()),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    let v6 = null;
    for (let i = 0; i < 60 && !v6; i += 1) {
      try {
        const res = await fetch(`http://[::1]:${v6Port}/health`, { headers: auth });
        if (res.status === 200) v6 = await res.json();
      } catch { /* not yet */ }
      if (!v6) await new Promise((resolve) => setTimeout(resolve, 150));
    }
    check("default bind answers over IPv6 (Fly 6PN)", v6?.chatId === "chat-v6");
    const v4 = await fetch(`http://127.0.0.1:${v6Port}/health`, { headers: auth }).then((r) => r.status).catch(() => 0);
    check("default bind still answers over IPv4", v4 === 200);
  } finally {
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(v6Agent.pid), "/t", "/f"], { stdio: "ignore" });
    else v6Agent.kill("SIGTERM");
  }
} catch (error) {
  failures += 1;
  console.error(`  FAIL  unexpected error: ${error instanceof Error ? error.stack : error}`);
  console.error(agentLog.join(""));
} finally {
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(agent.pid), "/t", "/f"], { stdio: "ignore" });
  } else {
    agent.kill("SIGTERM");
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  // Windows: `taskkill` is asynchronous, so the agent's dev child can still
  // hold `root/live` open for a moment (EBUSY). Retry, and never let a temp
  // cleanup turn green guards red.
  try {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (error) {
    console.warn(`  WARN  temp cleanup left ${tmp}: ${error instanceof Error ? error.message : error}`);
  }
}

if (failures > 0) {
  console.error(`\n${failures} guest-agent guard(s) failed`);
  process.exit(1);
}
console.log("\nguest-agent guards passed");
