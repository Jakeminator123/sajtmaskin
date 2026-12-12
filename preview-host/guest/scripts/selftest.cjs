"use strict";

// Self-test of a guest image, run INSIDE one throwaway machine before the
// host is pointed at the image (H27): the deploy's smoke test
// (preview-host/scripts/lib/guest-deploy.cjs) starts it detached and accepts
// the image only when every step passed. It talks only to this machine's own
// agent on loopback and takes the same steps the control plane takes for a
// new chat:
//
//   preflight         /health answers, the warm baseline is present and unused
//   write             PUT live: a minimal Next site with the image's exact baseline package.json
//   seed              warm seed (exact). Must answer `in-place` within --max-seed-ms
//   dev-start         /dev/start with the host's arguments
//   first-page        the start page through the agent's proxy
//   add-package       one package from the image's cache list, installed with the
//                     host's npm command on top of the baseline (the base-seed install)
//   page-after-add    the start page still answers
//   second-workspace  a verify workspace gets neither the baseline nor a copy of live's tree,
//                     but a typecheck-only verify gets a link to it: the linked tsc passes a
//                     correct file (exit 0) and fails it with a type error (TS2322), the
//                     guest vouches for both runs, writes the build info in the verify
//                     workspace, refuses an install there, and live's node_modules has no
//                     new build-info file and an unchanged marker
//   cleanup           dev stop and DELETE live; the baseline's node_modules is still there
//
// It USES UP the machine's baseline, so it refuses to run when the live
// workspace exists, a dev process runs or the baseline is taken (--force skips
// that check). The token comes from SAJTMASKIN_GUEST_TOKEN or, on Linux, from
// the agent process's environment, and is never printed or written.
//
// `fly machine exec` gives up after about a minute, so `--detach --out <file>`
// starts the test in the background and returns at once. The file says
// `"running": true` until the result is written; read it afterwards.
//
//   node selftest.cjs [--out <file>] [--detach] [--max-seed-ms 20000] [--package <name>] [--force]
//   Tests only: --base-url <url>, --install-command <cmd>, --page-timeout-ms <ms>,
//   --allow-missing-typescript (a baseline without typescript skips the linked
//   verdicts and says so in `skipped`; the deploy rejects such a report)
//
// Exit 0 when every step passed, 1 when a step failed, 2 on a usage error, 3
// when every step passed but a check was skipped (never a pass).

const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { spawn } = require("node:child_process");
const { dependencyFingerprintFromFiles } = require("./write-warm-state.cjs");
const { CLAIM_NAME, warmProjectDir } = require("../lib/warm-in-place.js");
const { LINKED_TREE_COMMAND, treeSignature } = require("../lib/linked-tree.js");

const SELFTEST_NAME = "sajtmaskin-preview-guest-selftest";
const DEFAULT_MAX_SEED_MS = 20_000;
const DEFAULT_PAGE_TIMEOUT_MS = 180_000;
const INSTALL_TIMEOUT_MS = 10 * 60_000;
// The host's install for an npm project without a lockfile (`resolveInstallCommand`
// and `installEnvOverrides` in preview-host/src/runtime). scripts/test-guest-agent.mjs
// locks the command to the host's.
const INSTALL_COMMAND = "npm install --no-audit --include=dev";
const INSTALL_ENV = {
  NODE_ENV: "development",
  NPM_CONFIG_PRODUCTION: "false",
  NPM_CONFIG_OMIT: "",
  NPM_CONFIG_PREFER_OFFLINE: "true",
};
const PREFERRED_PACKAGE = "three";
const VERIFY_WORKSPACE = "verify-selftest";
// Incremental like the generated projects' tsconfig, so tsc writes its build
// info. Only the self-test's own file is checked, so the verdict depends on
// the linked tsc and nothing else in the site.
const VERIFY_TSCONFIG = `${JSON.stringify(
  {
    compilerOptions: {
      target: "ES2017",
      lib: ["dom", "esnext"],
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      module: "esnext",
      moduleResolution: "bundler",
      incremental: true,
    },
    include: ["selftest-typecheck/**/*.ts"],
    exclude: ["node_modules"],
  },
  null,
  2,
)}\n`;
const TYPECHECK_FILE = "selftest-typecheck/answer.ts";
const TYPECHECK_PASSING = "export const answer: number = 42;\n";
const TYPECHECK_FAILING = 'export const answer: number = "forty-two";\n';
const BUILD_INFO = "tsconfig.tsbuildinfo";

/**
 * Whether the linked typecheck can give a verdict here. The real image always
 * has typescript in its baseline (guest/warm/package.json), so a missing tsc
 * fails the step. Only a local or CI baseline without it may skip, with
 * --allow-missing-typescript, and the report then says so (`skipped`); the
 * deploy's smoke test rejects such a report.
 */
function linkedTypecheckSkip(tscPresent, options) {
  if (tscPresent) return null;
  if (options.allowMissingTypescript) return "typescript is not installed in live's tree (a test baseline without it)";
  throw new Error("typescript is missing in live's tree; the image cannot show that a linked typecheck gives the right verdict");
}

/** Relative paths of every .tsbuildinfo under a directory, links not followed. */
function buildInfoFiles(dir) {
  const found = [];
  const walk = (current, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(current, entry.name), relPath);
      else if (entry.name.endsWith(".tsbuildinfo")) found.push(relPath);
    }
  };
  walk(dir, "");
  return found.sort();
}

class UsageError extends Error {}

function parseArgs(argv) {
  const options = {
    detach: false,
    force: false,
    allowMissingTypescript: false,
    maxSeedMs: DEFAULT_MAX_SEED_MS,
    pageTimeoutMs: DEFAULT_PAGE_TIMEOUT_MS,
  };
  const takesValue = {
    "--out": "out",
    "--max-seed-ms": "maxSeedMs",
    "--package": "package",
    "--base-url": "baseUrl",
    "--install-command": "installCommand",
    "--page-timeout-ms": "pageTimeoutMs",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--detach") options.detach = true;
    else if (arg === "--force") options.force = true;
    else if (arg === "--allow-missing-typescript") options.allowMissingTypescript = true;
    else if (takesValue[arg]) {
      if (i + 1 >= argv.length) throw new UsageError(`${arg} needs a value`);
      options[takesValue[arg]] = argv[(i += 1)];
    } else throw new UsageError(`unknown argument ${arg}`);
  }
  for (const [flag, key] of [["--max-seed-ms", "maxSeedMs"], ["--page-timeout-ms", "pageTimeoutMs"]]) {
    const value = Number(options[key]);
    if (!Number.isFinite(value) || value < 0) throw new UsageError(`${flag} must be a number of milliseconds`);
    options[key] = value;
  }
  if (options.detach && !options.out) throw new UsageError("--detach needs --out <file>");
  return options;
}

/** The agent's own SAJTMASKIN_GUEST_* environment, read from /proc (Linux, same user or root). */
function agentEnvFromProc() {
  if (process.platform !== "linux") return {};
  let pids = [];
  try {
    pids = fs.readdirSync("/proc").filter((entry) => /^\d+$/.test(entry));
  } catch {
    return {};
  }
  for (const pid of pids) {
    try {
      const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      if (!cmdline.some((arg) => /(^|\/)agent\.js$/.test(arg))) continue;
      const env = {};
      for (const entry of fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0")) {
        const eq = entry.indexOf("=");
        if (eq > 0 && entry.startsWith("SAJTMASKIN_GUEST_")) env[entry.slice(0, eq)] = entry.slice(eq + 1);
      }
      if (env.SAJTMASKIN_GUEST_TOKEN) return env;
    } catch {
      /* not ours to read */
    }
  }
  return {};
}

function resolveTarget(options, env = process.env) {
  let token = (env.SAJTMASKIN_GUEST_TOKEN ?? "").trim();
  let port = env.SAJTMASKIN_GUEST_PORT;
  let tokenSource = "env";
  if (!token) {
    const agentEnv = agentEnvFromProc();
    token = (agentEnv.SAJTMASKIN_GUEST_TOKEN ?? "").trim();
    port = port || agentEnv.SAJTMASKIN_GUEST_PORT;
    tokenSource = "agent-process";
  }
  if (!token) throw new UsageError("no agent token: SAJTMASKIN_GUEST_TOKEN is not set and the agent's environment is not readable");
  const baseUrl = (options.baseUrl || `http://127.0.0.1:${Number.parseInt(port ?? "", 10) || 7070}`).replace(/\/$/, "");
  const warmDir = path.resolve(env.SAJTMASKIN_GUEST_WARM_DIR?.trim() || "/opt/sajtmaskin-warm");
  return { token, tokenSource, baseUrl, warmDir };
}

/** The seed step passes only for an in-place seed within the limit. */
function seedVerdict(response, elapsedMs, maxSeedMs) {
  if (response?.seeded !== true) return { ok: false, error: `seed refused: ${response?.reason ?? "no answer"}` };
  if (response.method !== "in-place") return { ok: false, error: `seed method ${response.method}, expected in-place` };
  const ms = Math.max(elapsedMs, Number.isFinite(response.durationMs) ? response.durationMs : 0);
  if (ms > maxSeedMs) return { ok: false, error: `seed took ${ms} ms, limit ${maxSeedMs} ms` };
  return { ok: true };
}

/** `three` when the cache list has it (measured on Fly), otherwise its first package. */
function pickCachePackage(cachePackages, requested) {
  const names = Object.keys(cachePackages ?? {}).sort();
  if (requested) return names.includes(requested) ? requested : null;
  return names.includes(PREFERRED_PACKAGE) ? PREFERRED_PACKAGE : (names[0] ?? null);
}

function siteFiles(packageJson, marker) {
  const utf8 = (content) => ({ encoding: "utf8", content });
  return {
    "package.json": utf8(packageJson),
    "app/layout.tsx": utf8(
      [
        "export default function RootLayout({ children }: { children: React.ReactNode }) {",
        '  return (<html lang="sv"><body>{children}</body></html>);',
        "}",
        "",
      ].join("\n"),
    ),
    "app/page.tsx": utf8(
      [
        "export default function Page() {",
        `  return (<main><h1>${marker}</h1><p>Sajtmaskin guest selftest.</p></main>);`,
        "}",
        "",
      ].join("\n"),
    ),
  };
}

function createClient({ baseUrl, token }) {
  async function call(method, urlPath, body, { timeoutMs = 60_000, proxy = false } = {}) {
    // Proxied requests carry only the dedicated header, which the agent strips,
    // so the token never reaches the project's dev process.
    const headers = proxy ? { "x-sajtmaskin-guest-token": token } : { authorization: `Bearer ${token}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    return { status: res.status, body: parsed, text };
  }
  return { call };
}

function expectOk(res, what) {
  if (res.status !== 200 || res.body?.ok !== true) {
    throw new Error(`${what} answered HTTP ${res.status}: ${(res.body?.message ?? res.body?.error ?? res.text ?? "").slice(0, 300)}`);
  }
  return res.body;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runSelftest(options, target) {
  const { call } = createClient(target);
  const startedAtMs = Date.now();
  const report = {
    selftest: SELFTEST_NAME,
    ok: false,
    running: false,
    startedAt: new Date(startedAtMs).toISOString(),
    finishedAt: null,
    totalMs: null,
    limits: { maxSeedMs: options.maxSeedMs },
    tokenSource: target.tokenSource,
    package: null,
    steps: [],
    // Checks that could not run here, with the reason; never empty in a passing image.
    skipped: [],
    error: null,
  };
  const step = async (name, fn) => {
    const at = Date.now();
    try {
      const detail = await fn();
      // A step with a skipped check says so on its own line, not only in `skipped`.
      const skipped = report.skipped.filter((entry) => entry.step === name).map((entry) => entry.check);
      report.steps.push({ step: name, ok: true, ...(skipped.length > 0 ? { skipped } : {}), ms: Date.now() - at, ...(detail ? { detail } : {}) });
      return detail;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      report.steps.push({ step: name, ok: false, ms: Date.now() - at, error: message });
      throw new Error(`${name}: ${message}`);
    }
  };
  const marker = `sajtmaskin-selftest-${randomBytes(6).toString("hex")}`;
  const pageHasMarker = async (timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    let last = "no answer";
    while (Date.now() < deadline) {
      try {
        const res = await call("GET", "/proxy/", undefined, { timeoutMs: 30_000, proxy: true });
        if (res.status === 200 && res.text.includes(marker)) return { status: res.status };
        last = `HTTP ${res.status}`;
      } catch (error) {
        last = error instanceof Error ? error.message : String(error);
      }
      const dev = await call("GET", "/dev/status").catch(() => null);
      if (dev?.body && dev.body.running === false) {
        const tail = (await call("GET", "/dev/status?since=0").catch(() => null))?.body?.lines ?? [];
        throw new Error(`dev process exited (${dev.body.exitCode ?? dev.body.signal}): ${tail.slice(-8).join(" | ")}`);
      }
      await sleep(1000);
    }
    throw new Error(`no page with the marker within ${timeoutMs} ms (last: ${last})`);
  };

  let devGeneration = null;
  let devPort = null;
  let warmFingerprint = null;
  let baselinePackageJson = null;
  let fingerprint = null;
  let extended = null;
  try {
    await step("preflight", async () => {
      const body = expectOk(await call("GET", "/health"), "/health");
      if (typeof body.warm?.fingerprint !== "string") throw new Error("the image has no warm baseline");
      if (fs.existsSync(path.join(target.warmDir, CLAIM_NAME))) {
        throw new Error("the warm baseline is already in use in this machine; run the selftest in a fresh machine");
      }
      if (!options.force) {
        if (body.dev?.running) throw new Error("a dev process is running; this machine is in use (--force to run anyway)");
        const live = expectOk(await call("GET", "/workspaces/live/state"), "live state");
        if (live.exists) throw new Error("the live workspace exists; this machine is in use (--force to run anyway)");
      }
      devPort = body.devPort;
      warmFingerprint = body.warm.fingerprint.toLowerCase();
      return { agentVersion: body.agentVersion, devPort, warmFingerprint: warmFingerprint.slice(0, 12), cache: body.warm.cache ?? null };
    });

    await step("write", async () => {
      baselinePackageJson = fs.readFileSync(path.join(warmProjectDir(target.warmDir), "package.json"), "utf8");
      fingerprint = dependencyFingerprintFromFiles({ "package.json": baselinePackageJson });
      if (fingerprint !== warmFingerprint) {
        throw new Error(`the baseline package.json fingerprints as ${fingerprint.slice(0, 12)}, the agent says ${warmFingerprint.slice(0, 12)}`);
      }
      const put = expectOk(await call("PUT", "/workspaces/live", { files: siteFiles(baselinePackageJson, marker) }), "PUT live");
      return { written: put.written };
    });

    await step("seed", async () => {
      const at = Date.now();
      const seeded = expectOk(
        await call("POST", "/workspaces/live/seed-node-modules", { fingerprint, from: "warm" }, { timeoutMs: 180_000 }),
        "seed",
      );
      const verdict = seedVerdict(seeded, Date.now() - at, options.maxSeedMs);
      if (!verdict.ok) throw new Error(verdict.error);
      return { method: seeded.method, mode: seeded.mode, agentDurationMs: seeded.durationMs };
    });

    await step("dev-start", async () => {
      const started = expectOk(
        await call("POST", "/dev/start", {
          args: ["run", "dev", "--", "--hostname", "127.0.0.1", "--port", String(devPort)],
          env: { NEXT_TELEMETRY_DISABLED: "1" },
        }),
        "dev start",
      );
      devGeneration = started.generation;
      return { generation: started.generation };
    });

    await step("first-page", () => pageHasMarker(options.pageTimeoutMs));

    await step("add-package", async () => {
      const listPath = path.join(target.warmDir, "cache-packages.json");
      const cachePackages = JSON.parse(fs.readFileSync(listPath, "utf8")).packages;
      const name = pickCachePackage(cachePackages, options.package);
      if (!name) throw new Error(`no package ${options.package ? `"${options.package}" ` : ""}in ${listPath}`);
      report.package = name;
      const pkg = JSON.parse(baselinePackageJson);
      pkg.dependencies = { ...(pkg.dependencies ?? {}), [name]: cachePackages[name] };
      const packageJson = `${JSON.stringify(pkg, null, 2)}\n`;
      expectOk(
        await call("PATCH", "/workspaces/live", { files: { "package.json": { encoding: "utf8", content: packageJson } }, removedPaths: [] }),
        "PATCH package.json",
      );
      const installed = expectOk(
        await call(
          "POST",
          "/workspaces/live/exec",
          { command: options.installCommand || INSTALL_COMMAND, env: INSTALL_ENV, timeoutMs: INSTALL_TIMEOUT_MS },
          { timeoutMs: INSTALL_TIMEOUT_MS + 30_000 },
        ),
        "install",
      );
      if (installed.exitCode !== 0) {
        throw new Error(`install exited ${installed.exitCode}: ${String(installed.output ?? "").slice(-1500)}`);
      }
      const probe = `node_modules/${name}/package.json`;
      const state = expectOk(await call("GET", `/workspaces/live/state?probe=${encodeURIComponent(probe)}`), "state");
      if (state.probes?.[probe] !== true) throw new Error(`${probe} is missing after the install`);
      // The host stamps the fingerprint after a checked install; so does this test.
      extended = { packageJson, fingerprint: dependencyFingerprintFromFiles({ "package.json": packageJson }) };
      expectOk(await call("POST", "/workspaces/live/deps-state", { fingerprint: extended.fingerprint }), "deps-state");
      return { package: name, range: cachePackages[name], installMs: installed.durationMs };
    });

    await step("page-after-add", () => pageHasMarker(Math.min(options.pageTimeoutMs, 90_000)));

    await step("second-workspace", async () => {
      expectOk(await call("PUT", `/workspaces/${VERIFY_WORKSPACE}`, { files: siteFiles(extended.packageJson, marker) }), "PUT verify");
      const warm = expectOk(
        await call("POST", `/workspaces/${VERIFY_WORKSPACE}/seed-node-modules`, { fingerprint: extended.fingerprint, from: "warm", mode: "base" }),
        "verify warm seed",
      );
      if (warm.seeded !== false) throw new Error(`a second workspace was given the warm baseline (${warm.method})`);
      const fromLive = expectOk(
        await call("POST", `/workspaces/${VERIFY_WORKSPACE}/seed-node-modules`, { fingerprint: extended.fingerprint, from: "live" }),
        "verify live seed",
      );
      if (fromLive.seeded !== false || fromLive.reason !== "live_uses_warm_in_place") {
        throw new Error(`live's tree was offered for copying (${fromLive.reason ?? fromLive.method})`);
      }
      const state = expectOk(await call("GET", `/workspaces/${VERIFY_WORKSPACE}/state`), "verify state");
      if (state.hasNodeModules) throw new Error("the verify workspace got a node_modules");

      // A typecheck-only gate links live's tree instead (lib/linked-tree.js).
      // The linked tsc must pass a correct file, fail the same file with a type
      // error, and write its build info in the verify workspace only.
      const liveModules = path.join(warmProjectDir(target.warmDir), "node_modules");
      const markerBefore = treeSignature(liveModules);
      const buildInfoBefore = buildInfoFiles(liveModules);
      const writeTypecheckFile = async (content) =>
        expectOk(
          await call("PATCH", `/workspaces/${VERIFY_WORKSPACE}`, { files: { [TYPECHECK_FILE]: { encoding: "utf8", content } }, removedPaths: [] }),
          "PATCH verify typecheck file",
        );
      expectOk(
        await call("PATCH", `/workspaces/${VERIFY_WORKSPACE}`, { files: { "tsconfig.json": { encoding: "utf8", content: VERIFY_TSCONFIG } }, removedPaths: [] }),
        "PATCH verify tsconfig",
      );
      await writeTypecheckFile(TYPECHECK_PASSING);
      const linked = expectOk(
        await call("POST", `/workspaces/${VERIFY_WORKSPACE}/seed-node-modules`, { fingerprint: extended.fingerprint, from: "live", mode: "link" }),
        "verify link",
      );
      if (linked.seeded !== true || linked.method !== "link") throw new Error(`the typecheck link was refused (${linked.reason ?? linked.method})`);
      const linkedTypecheck = async (what) => {
        const run = expectOk(
          await call("POST", `/workspaces/${VERIFY_WORKSPACE}/exec`, { command: LINKED_TREE_COMMAND, timeoutMs: 180_000 }, { timeoutMs: 200_000 }),
          what,
        );
        if (run.linkedTree?.stable !== true) {
          throw new Error(`the guest did not vouch for the ${what} (${run.linkedTree?.reason ?? "no answer"})`);
        }
        return run;
      };
      const skip = linkedTypecheckSkip(fs.existsSync(path.join(liveModules, "typescript", "bin", "tsc")), options);
      let typecheck;
      if (skip) {
        report.skipped.push({ step: "second-workspace", check: "linked-typecheck-verdicts", reason: skip });
        typecheck = { skipped: true, reason: skip };
      } else {
        const passing = await linkedTypecheck("linked typecheck of a correct file");
        if (passing.exitCode !== 0) {
          throw new Error(`the linked tsc failed a correct file (exit ${passing.exitCode}): ${String(passing.output ?? "").slice(-800)}`);
        }
        const buildInfo = expectOk(await call("GET", `/workspaces/${VERIFY_WORKSPACE}/state?probe=${BUILD_INFO}`), "verify state after typecheck");
        if (buildInfo.probes?.[BUILD_INFO] !== true) throw new Error(`tsc wrote no ${BUILD_INFO} next to the verify workspace's tsconfig.json`);
        await writeTypecheckFile(TYPECHECK_FAILING);
        const failing = await linkedTypecheck("linked typecheck of a file with a type error");
        if (failing.exitCode === 0 || !/TS2322/.test(String(failing.output ?? ""))) {
          throw new Error(`the linked tsc did not report the type error (exit ${failing.exitCode}): ${String(failing.output ?? "").slice(-800)}`);
        }
        typecheck = {
          skipped: false,
          passExitCode: passing.exitCode,
          failExitCode: failing.exitCode,
          passMs: passing.durationMs,
          failMs: failing.durationMs,
          buildInfoInVerify: true,
        };
      }
      const install = await call("POST", `/workspaces/${VERIFY_WORKSPACE}/exec`, { command: options.installCommand || INSTALL_COMMAND, env: INSTALL_ENV, timeoutMs: 60_000 });
      if (install.status !== 409) throw new Error(`the linked workspace ran an install (HTTP ${install.status})`);
      if (treeSignature(liveModules) !== markerBefore) throw new Error("live's install marker changed during the linked typecheck");
      const buildInfoAfter = buildInfoFiles(liveModules);
      const leaked = buildInfoAfter.filter((entry) => !buildInfoBefore.includes(entry));
      if (leaked.length > 0 || buildInfoAfter.length !== buildInfoBefore.length) {
        throw new Error(`tsc build info changed in live's node_modules: ${leaked.join(", ") || "a file disappeared"}`);
      }
      expectOk(await call("DELETE", `/workspaces/${VERIFY_WORKSPACE}`), "DELETE verify");
      if (!fs.existsSync(path.join(liveModules, "next", "package.json"))) {
        throw new Error("DELETE of the linked verify workspace removed live's node_modules");
      }
      return {
        warmReason: warm.reason,
        liveReason: fromLive.reason,
        link: {
          method: linked.method,
          stable: true,
          installRefused: install.body?.reason ?? null,
          buildInfoInLive: leaked,
          typecheck,
        },
      };
    });

    await step("cleanup", async () => {
      expectOk(await call("POST", "/dev/stop", { generation: devGeneration }), "dev stop");
      devGeneration = null;
      expectOk(await call("DELETE", "/workspaces/live"), "DELETE live");
      const live = expectOk(await call("GET", "/workspaces/live/state"), "live state");
      if (live.exists) throw new Error("live still exists after DELETE");
      const modules = path.join(warmProjectDir(target.warmDir), "node_modules");
      if (!fs.existsSync(modules)) throw new Error("DELETE live removed the baseline's node_modules");
      if (!fs.existsSync(path.join(target.warmDir, CLAIM_NAME))) throw new Error("the baseline's claim is gone after DELETE");
      return { baselineKept: true };
    });
    report.ok = true;
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    if (devGeneration !== null) await call("POST", "/dev/stop", { generation: devGeneration }).catch(() => {});
  }
  report.finishedAt = new Date().toISOString();
  report.totalMs = Date.now() - startedAtMs;
  return report;
}

/** 0 every check ran and passed, 1 a step failed, 3 every step passed but a check was skipped. */
function selftestExitCode(report) {
  if (report.ok !== true) return 1;
  return Array.isArray(report.skipped) && report.skipped.length > 0 ? 3 : 0;
}

function serialize(report, token) {
  const text = `${JSON.stringify(report, null, 2)}\n`;
  return token ? text.split(token).join("[redacted]") : text;
}

function writeReport(file, text) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

async function main(argv) {
  let options;
  let target;
  try {
    options = parseArgs(argv);
    target = resolveTarget(options);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`[selftest] ${error.message}`);
    return 2;
  }
  if (options.detach) {
    writeReport(options.out, serialize({ selftest: SELFTEST_NAME, ok: null, running: true, startedAt: new Date().toISOString() }));
    const child = spawn(process.execPath, [__filename, ...argv.filter((arg) => arg !== "--detach")], {
      detached: true,
      stdio: "ignore",
      env: process.env,
      windowsHide: true,
    });
    child.unref();
    console.log(JSON.stringify({ selftest: SELFTEST_NAME, detached: true, pid: child.pid, out: options.out }));
    return 0;
  }
  const report = await runSelftest(options, target);
  report.exitCode = selftestExitCode(report);
  const text = serialize(report, target.token);
  if (options.out) writeReport(options.out, text);
  process.stdout.write(text);
  return report.exitCode;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`[selftest] fatal: ${error instanceof Error ? error.message : error}`);
      process.exit(1);
    },
  );
}

module.exports = {
  DEFAULT_MAX_SEED_MS,
  INSTALL_COMMAND,
  INSTALL_ENV,
  VERIFY_TSCONFIG,
  linkedTypecheckSkip,
  parseArgs,
  pickCachePackage,
  seedVerdict,
  selftestExitCode,
};
