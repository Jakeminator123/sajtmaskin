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
 *   6. Warm seeding (H27): the image's baseline is used IN PLACE. Only `live`
 *      takes it, once per machine: the workspace becomes a link to the
 *      baseline's project directory, the baseline's own files do not leak in,
 *      and the path jail holds through the link. An exact fingerprint is a
 *      `warm-seed`, the baseline plus extra packages a `base-seed` (the delta
 *      is installed on top), and everything else (a changed baseline version,
 *      a lockfile, a second workspace, a used baseline, the kill switch) a
 *      `cold-install`. Nothing is ever linked or copied file by file from the
 *      baseline, and deleting the workspace removes only the link.
 *   7. The image self-test (`guest/scripts/selftest.cjs`) passes against a real
 *      agent with a fake `next` and installer and the real tsc (both linked
 *      verdicts), fails on a used baseline, and never writes the token.
 *   8. A typecheck-only verify links live's installed tree instead of
 *      installing: the real tsc gives the same verdict, writes nothing in live's
 *      node_modules, and every case the guest cannot vouch for (other checks,
 *      other dependencies or install config, a tsconfig that is not plain JSON
 *      on the allowlist, a busy or changed live tree, no links) installs as
 *      before with its own reason code.
 *
 * Directory links: Linux CI always has them; on Windows the agent uses a
 * junction, which needs no privilege. Where neither works, the in-place
 * sections print SKIP and Linux CI (`preview-host-guards`) runs them.
 *
 * Plain node, no framework: node scripts/test-guest-agent.mjs
 */
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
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
const warmInPlace = require("../guest/lib/warm-in-place.js");
const selftest = require("../guest/scripts/selftest.cjs");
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
  const warmDir = join(tmp, "warm-parity");
  mkdirSync(join(warmDir, "project"), { recursive: true });
  writeFileSync(join(warmDir, "project", "package.json"), baseline["package.json"]);
  const state = warmState.writeWarmState(warmDir);
  check("writeWarmState stamps the same fingerprint", state.fingerprint === packageInstall.dependencyFingerprint(baseline));
}

// 6a. A small fake image baseline per agent: project/package.json, a file only
// the baseline has, node_modules with one package, npm's hidden lockfile and a
// relative `.bin` link, and the fingerprint stamp. `escapeLink` adds a link
// inside node_modules to a directory outside; `fakeNext` makes `next dev` a
// tiny server that serves app/page.tsx (for the self-test).
const WARM_BASELINE = JSON.stringify({ name: "x", dependencies: { next: "16.4.2" } });
// The tsconfig.json every generated project gets, read from the scaffold itself (section 8).
const SCAFFOLD_TSCONFIG = (() => {
  try {
    const source = readFileSync(join(process.cwd(), "..", "src", "lib", "gen", "export", "project-scaffold.ts"), "utf8");
    return /const TSCONFIG = `([\s\S]*?)`;/.exec(source)?.[1] ?? null;
  } catch {
    return null;
  }
})();
// The real tsc (preview-host devDependency, the image's version) for sections 7 and 8.
const TYPESCRIPT_DIR = (() => {
  try {
    return join(require.resolve("typescript/package.json"), "..");
  } catch {
    return null;
  }
})();
const canSymlink = process.platform !== "win32";
const token = "test-token-0123456789abcdef";
const utf8 = (content) => ({ encoding: "utf8", content });
const isLink = (p) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};
const pathExists = (p) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};
const linksWork = (() => {
  const target = join(tmp, "link-probe-target");
  const link = join(tmp, "link-probe");
  try {
    mkdirSync(target);
    symlinkSync(target, link, "junction");
    unlinkSync(link);
    return true;
  } catch {
    return false;
  }
})();
const skipLinks = (section) =>
  console.log(`  SKIP  ${section}: directory links are not permitted here; Linux CI (preview-host-guards) runs it`);
// Only Windows may skip: on Linux (CI and the image) a missing link is a broken
// environment, and a silent skip there would leave the in-place path untested.
if (process.platform !== "win32") check("directory links work outside Windows (the in-place sections must run here)", linksWork);

function makeWarm(name, { packageJson = WARM_BASELINE, escapeLink = false, fakeNext = false, cachePackages = null } = {}) {
  const warmDir = join(tmp, name);
  const project = join(warmDir, "project");
  const modules = join(project, "node_modules");
  mkdirSync(join(modules, "next", "dist", "bin"), { recursive: true });
  mkdirSync(join(modules, ".bin"), { recursive: true });
  writeFileSync(join(project, "package.json"), packageJson);
  writeFileSync(join(project, "baseline-only.txt"), "only in the image");
  writeFileSync(join(modules, "next", "package.json"), JSON.stringify({ name: "next", version: "16.4.2" }));
  writeFileSync(
    join(modules, "next", "dist", "bin", "next"),
    fakeNext
      ? [
          "const http = require('node:http');",
          "const fs = require('node:fs');",
          "const at = process.argv.indexOf('--port');",
          "const port = Number(at >= 0 ? process.argv[at + 1] : process.env.PORT);",
          "http.createServer((req, res) => {",
          "  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });",
          "  res.end('<html><body>' + fs.readFileSync('app/page.tsx', 'utf8') + '</body></html>');",
          "}).listen(port, '127.0.0.1');",
          "",
        ].join("\n")
      : "#!/usr/bin/env node\n",
  );
  writeFileSync(join(modules, ".package-lock.json"), JSON.stringify({ name: "x", lockfileVersion: 3 }));
  if (canSymlink) symlinkSync("../next/dist/bin/next", join(modules, ".bin", "next"));
  if (escapeLink && linksWork) {
    const outside = `${warmDir}-outside`;
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.txt"), "outside the workspace");
    symlinkSync(outside, join(modules, "escape-link"), "junction");
  }
  if (cachePackages) writeFileSync(join(warmDir, "cache-packages.json"), JSON.stringify({ packages: cachePackages }));
  warmState.writeWarmState(warmDir);
  return warmDir;
}
makeWarm("warm", { escapeLink: true });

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

// 6c. Taking over the baseline, without HTTP.
check("the guest no longer seeds file by file (no seedDirectory)", guestWorkspace.seedDirectory === undefined);
if (!linksWork) {
  skipLinks("6c in-place takeover");
} else {
  const unitWarm = makeWarm("warm-unit");
  const unitRoot = join(tmp, "unit-root");
  const ws = join(unitRoot, "live");
  mkdirSync(join(ws, "app"), { recursive: true });
  writeFileSync(join(ws, "package.json"), WARM_BASELINE);
  writeFileSync(join(ws, "app", "page.tsx"), "page");
  const refusalOf = (overrides = {}) =>
    warmInPlace.warmInPlaceRefusal({ warmDir: unitWarm, workspaceName: "live", workspaceDir: ws, ...overrides });
  check("the kill switch refuses the baseline", refusalOf({ enabled: false }) === "warm_in_place_disabled");
  check("a verify workspace is refused the baseline", refusalOf({ workspaceName: "verify-x" }) === "warm_reserved_for_live");
  mkdirSync(join(ws, "node_modules"));
  check("a workspace with its own node_modules is refused", refusalOf() === "workspace_has_node_modules");
  rmSync(join(ws, "node_modules"), { recursive: true });
  rmSync(join(ws, "package.json"));
  check("a workspace without package.json is refused", refusalOf() === "workspace_package_json_missing");
  writeFileSync(join(ws, "package.json"), WARM_BASELINE);
  check("a fresh live workspace may take the unused baseline", refusalOf() === null);

  let threw = false;
  try {
    warmInPlace.takeOverWarmBaseline({
      warmDir: unitWarm,
      workspaceName: "live",
      workspaceDir: ws,
      link: () => {
        throw new Error("no links here");
      },
    });
  } catch (error) {
    threw = error.message === "no links here";
  }
  check(
    "a failed link throws and leaves the workspace as it was",
    threw && !isLink(ws) && readFileSync(join(ws, "package.json"), "utf8") === WARM_BASELINE && existsSync(join(ws, "app", "page.tsx")),
  );
  check("... no directory is left beside it", readdirSync(unitRoot).join(",") === "live");
  check("... and the half-changed baseline stays claimed, so no seed can stamp it", refusalOf() === "warm_in_use" && warmInPlace.readWarmClaim(unitWarm)?.workspace === "live");

  const unitWarm2 = makeWarm("warm-unit-2");
  const ws2 = join(tmp, "unit-root-2", "live");
  mkdirSync(ws2, { recursive: true });
  writeFileSync(join(ws2, "package.json"), WARM_BASELINE);
  const { projectDir } = warmInPlace.takeOverWarmBaseline({ warmDir: unitWarm2, workspaceName: "live", workspaceDir: ws2 });
  check("a takeover links the workspace to the baseline's project directory", isLink(ws2) && realpathSync(ws2) === realpathSync(projectDir));
  check("the baseline's own top-level files are gone", !existsSync(join(projectDir, "baseline-only.txt")) && readdirSync(projectDir).sort().join(",") === "node_modules,package.json");
  if (canSymlink) {
    check("the baseline's relative .bin links are untouched", readlinkSync(join(projectDir, "node_modules", ".bin", "next")) === "../next/dist/bin/next");
  }
  guestWorkspace.removeWorkspace(ws2);
  check("removing the workspace removes only the link", !pathExists(ws2) && existsSync(join(projectDir, "node_modules", "next", "package.json")));
}

// Spawn a real agent.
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
  return callAt(base, method, path, body, headers);
}

async function callAt(url, method, path, body, headers = auth) {
  const res = await fetch(`${url}${path}`, {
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

/** An agent in this process with its own fresh baseline and root: one machine. */
async function startInProcessAgent(label, { warmInPlace: inPlace = true } = {}) {
  const warmDir = makeWarm(`warm-${label}`);
  const agentRoot = join(tmp, `root-${label}`);
  const config = agentModule.loadConfig({
    SAJTMASKIN_GUEST_TOKEN: token,
    SAJTMASKIN_GUEST_CHAT_ID: `chat-${label}`,
    SAJTMASKIN_GUEST_ROOT: agentRoot,
    SAJTMASKIN_GUEST_WARM_DIR: warmDir,
    SAJTMASKIN_GUEST_DEV_PORT: String(await freePort()),
    ...(inPlace ? {} : { SAJTMASKIN_GUEST_WARM_IN_PLACE: "0" }),
  });
  const { server, devProcess } = agentModule.createAgent(config);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    warmDir,
    root: agentRoot,
    guest: createGuestClient({ baseUrl: url, token }),
    close: async () => {
      await devProcess.shutdown();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/**
 * 8. A typecheck-only verify reads live's installed tree through a link
 * (`guest/lib/linked-tree.js`, `runVerifyChecksInGuest` in verify-jobs.js).
 * The real host function against real in-process agents, and the real tsc
 * (preview-host's devDependency, the scaffold's version) for the runs whose
 * verdict matters. Only the package manager in the fallback installs is faked.
 */
async function runLinkedTreeSection() {
  const linkedTree = require("../guest/lib/linked-tree.js");
  const verifyJobs = require("../src/runtime/verify-jobs.js");
  const fingerprintOf = (packageJson) => packageInstall.dependencyFingerprint({ "package.json": packageJson });

  // 8a. The rules, without a process.
  check("the guest's linked command is the host's typecheck", linkedTree.LINKED_TREE_COMMAND === verifyJobs.VERIFY_COMMANDS.typecheck);
  check("a typecheck-only job asks for the link", verifyJobs.verifyLinkRefusal(["typecheck"], {}) === null);
  check(
    "a job with build or lint never asks for it",
    verifyJobs.verifyLinkRefusal(["typecheck", "build"], {}) === "checks_not_typecheck_only" &&
      verifyJobs.verifyLinkRefusal(["typecheck", "lint"], {}) === "checks_not_typecheck_only" &&
      verifyJobs.verifyLinkRefusal(["build"], {}) === "checks_not_typecheck_only" &&
      verifyJobs.verifyLinkRefusal([], {}) === "checks_not_typecheck_only",
  );
  check("PREVIEW_GUEST_VERIFY_LINK=0 turns the link off", verifyJobs.verifyLinkRefusal(["typecheck"], { PREVIEW_GUEST_VERIFY_LINK: "0" }) === "link_disabled");
  check(
    "the verify log line names path, reason, rerun and time and nothing else",
    verifyJobs.guestVerifyDepsLogLine({ path: "link", linkReason: null, rerun: false, durationMs: 12.4 }) ===
      '[preview-host] guest-verify-deps {"path":"link","linkReason":null,"rerun":false,"durationMs":12}',
  );
  const tsDir = join(tmp, "tsconfig-rules");
  mkdirSync(tsDir, { recursive: true });
  const tsconfigRefusal = (text) => {
    if (text === null) rmSync(join(tsDir, "tsconfig.json"), { force: true });
    else writeFileSync(join(tsDir, "tsconfig.json"), text);
    return linkedTree.tsconfigRefusal(tsDir);
  };
  check("no tsconfig.json is refused", tsconfigRefusal(null) === "tsconfig_missing");
  check(
    "the generated projects' tsconfig (project-scaffold.ts: incremental, no output paths) may link",
    SCAFFOLD_TSCONFIG !== null && /"incremental": true/.test(SCAFFOLD_TSCONFIG) && tsconfigRefusal(SCAFFOLD_TSCONFIG) === null,
  );
  const scaffoldWith = (compilerOptions, top = {}) => {
    const parsed = JSON.parse(SCAFFOLD_TSCONFIG);
    return JSON.stringify({ ...parsed, ...top, compilerOptions: { ...parsed.compilerOptions, ...compilerOptions } }, null, 2);
  };
  check(
    "... also as the merge writes it (mergeTsconfigWithBaseline: JSON.stringify, 2 spaces) and with options a model adds",
    tsconfigRefusal(scaffoldWith({})) === null &&
      tsconfigRefusal(scaffoldWith({ baseUrl: ".", forceConsistentCasingInFileNames: true, jsx: "preserve", target: "es5", noUnusedLocals: true })) === null &&
      tsconfigRefusal(scaffoldWith({ paths: { "@/*": ["./*"], "@components/*": ["./components/*"] } })) === null,
  );
  // The reviewer's bypasses of the old text check (tsc 5.9.3 wrote into live's tree with each), and generateTrace.
  const REVIEWER_TSCONFIGS = {
    "comment between key and colon": [
      '{ "compilerOptions": { "incremental": true, "noEmit": true, "tsBuildInfoFile" /* c */ : "node_modules/.probe/a.tsbuildinfo" }, "include": ["*.ts"] }',
      "tsconfig_not_json",
    ],
    "line comment before the colon": [
      '{ "compilerOptions": { "incremental": true, "outDir" // c\n : "node_modules/.probe/out" }, "include": ["*.ts"] }',
      "tsconfig_not_json",
    ],
    "key spelled with \\x46": [
      '{ "compilerOptions": { "incremental": true, "tsBuildInfo\\x46ile": "node_modules/.probe/b.tsbuildinfo" }, "include": ["*.ts"] }',
      "tsconfig_not_json",
    ],
    generateTrace: ['{ "compilerOptions": { "generateTrace": "node_modules/.probe/trace" }, "include": ["*.ts"] }', "tsconfig_not_allowed:generateTrace"],
  };
  for (const [label, [text, reason]] of Object.entries(REVIEWER_TSCONFIGS)) {
    check(`a tsconfig with ${label} is refused (${tsconfigRefusal(text)})`, tsconfigRefusal(text) === reason);
  }
  check(
    "anything that is not plain JSON is refused: trailing comma, single quotes, BOM",
    tsconfigRefusal('{ "compilerOptions": { "strict": true, } }') === "tsconfig_not_json" &&
      tsconfigRefusal("{ 'compilerOptions': {} }") === "tsconfig_not_json" &&
      tsconfigRefusal('\uFEFF{ "compilerOptions": {} }') === "tsconfig_not_json" &&
      tsconfigRefusal("[]") === "tsconfig_not_json",
  );
  check(
    "a \\u escape decodes to the key it spells, which is not allowed",
    tsconfigRefusal('{ "compilerOptions": { "tsBuildInfo\\u0046ile": "x" } }') === "tsconfig_not_allowed:tsBuildInfoFile",
  );
  check(
    "a key given twice is refused",
    tsconfigRefusal('{ "compilerOptions": { "strict": true, "strict": false } }') === "tsconfig_duplicate_key" &&
      tsconfigRefusal('{ "include": ["a.ts"], "include": ["b.ts"] }') === "tsconfig_duplicate_key",
  );
  check(
    "every key that is not on the allowlist is refused, in any case",
    ["tsBuildInfoFile", "outDir", "outFile", "out", "rootDir", "declarationDir", "composite", "generateCpuProfile", "typeRoots", "types", "OutDir", "Incremental"].every(
      (key) => tsconfigRefusal(`{ "compilerOptions": { "${key}": "x" } }`) === `tsconfig_not_allowed:${key}`,
    ) &&
      ["extends", "references", "watchOptions", "compileOnSave", "__proto__"].every(
        (key) => tsconfigRefusal(`{ "${key}": [] }`) === `tsconfig_not_allowed:${key === "__proto__" ? "other" : key}`,
      ),
  );
  check(
    "paths into node_modules or out of the workspace are refused",
    tsconfigRefusal(scaffoldWith({ baseUrl: "node_modules" })) === "tsconfig_value_not_allowed:baseUrl" &&
      tsconfigRefusal(scaffoldWith({ baseUrl: ".." })) === "tsconfig_value_not_allowed:baseUrl" &&
      tsconfigRefusal(scaffoldWith({ paths: { "x/*": ["./node_modules/x/*"] } })) === "tsconfig_value_not_allowed:paths" &&
      tsconfigRefusal(scaffoldWith({ paths: { "x/*": ["/etc/*"] } })) === "tsconfig_value_not_allowed:paths" &&
      tsconfigRefusal(scaffoldWith({}, { include: ["../live/**/*.ts"] })) === "tsconfig_value_not_allowed:include" &&
      tsconfigRefusal(scaffoldWith({}, { files: ["node_modules/x/index.ts"] })) === "tsconfig_value_not_allowed:files" &&
      tsconfigRefusal(scaffoldWith({}, { include: ["C:/x/*.ts"] })) === "tsconfig_value_not_allowed:include",
  );
  check(
    "values of the wrong shape are refused",
    tsconfigRefusal(scaffoldWith({ incremental: "yes" })) === "tsconfig_value_not_allowed:incremental" &&
      tsconfigRefusal(scaffoldWith({ plugins: [{ name: "next", path: "./x" }] })) === "tsconfig_value_not_allowed:plugins" &&
      tsconfigRefusal(scaffoldWith({ jsxImportSource: "../x" })) === "tsconfig_value_not_allowed:jsxImportSource" &&
      tsconfigRefusal('{ "compilerOptions": [] }') === "tsconfig_value_not_allowed:compilerOptions",
  );
  const configA = join(tmp, "install-config-a");
  const configB = join(tmp, "install-config-b");
  mkdirSync(configA, { recursive: true });
  mkdirSync(configB, { recursive: true });
  const sameConfigWithout = linkedTree.installConfigSignature(configA) === linkedTree.installConfigSignature(configB);
  writeFileSync(join(configA, ".npmrc"), "legacy-peer-deps=true\n");
  const differsWithNpmrc = linkedTree.installConfigSignature(configA) !== linkedTree.installConfigSignature(configB);
  writeFileSync(join(configB, ".npmrc"), "legacy-peer-deps=true\n");
  check(
    "install config (.npmrc and the like) is compared by content",
    sameConfigWithout && differsWithNpmrc && linkedTree.installConfigSignature(configA) === linkedTree.installConfigSignature(configB),
  );
  check(
    "a write under node_modules counts as a change to the tree, others do not",
    linkedTree.touchesNodeModules(["app/page.tsx", "./node_modules/x/y.js"]) &&
      linkedTree.touchesNodeModules(["node_modules"]) && !linkedTree.touchesNodeModules(["app/node_modules.ts", "package.json"]),
  );
  const markerDir = join(tmp, "marker-rules");
  mkdirSync(markerDir, { recursive: true });
  check("a tree without an install marker has no signature", linkedTree.treeSignature(markerDir) === null);
  writeFileSync(join(markerDir, ".package-lock.json"), "{}");
  const signatureBefore = linkedTree.treeSignature(markerDir);
  writeFileSync(join(markerDir, ".package-lock.json"), '{"rewritten":true}');
  check("rewriting npm's hidden lockfile changes the signature", signatureBefore !== null && linkedTree.treeSignature(markerDir) !== signatureBefore);
  let linkThrew = false;
  try {
    linkedTree.linkLiveTree({ workspaceDir: join(tmp, "link-unit"), stamp: { nodeModulesDir: markerDir }, link: () => { throw new Error("no links"); } });
  } catch {
    linkThrew = !pathExists(join(tmp, "link-unit", "node_modules"));
  }
  check("a link that cannot be made throws and leaves no node_modules", linkThrew);

  if (!linksWork) {
    skipLinks("8b-8e linked verify tree");
    return;
  }
  const typescriptDir = TYPESCRIPT_DIR;
  check("typescript is installed for the real typecheck (npm ci in preview-host)", typescriptDir !== null);
  if (!typescriptDir) return;

  // The threat the tsconfig rule answers, with the real tsc: through a link,
  // each of the reviewer's tsconfigs makes tsc write into the linked tree.
  // A scratch tree, not a guest's: the guest itself never runs these.
  {
    const scratch = join(tmp, "tsc-threat");
    const scratchModules = join(scratch, "live", "node_modules");
    mkdirSync(scratchModules, { recursive: true });
    symlinkSync(typescriptDir, join(scratchModules, "typescript"), "junction");
    const leaksWith = (label, text) => {
      const ws = join(scratch, `verify-${label.replace(/\W+/g, "-")}`);
      mkdirSync(ws, { recursive: true });
      writeFileSync(join(ws, "tsconfig.json"), text);
      writeFileSync(join(ws, "index.ts"), "export const x: number = 1;\n");
      symlinkSync(scratchModules, join(ws, "node_modules"), "junction");
      rmSync(join(scratchModules, ".probe"), { recursive: true, force: true });
      spawnSync(process.execPath, ["./node_modules/typescript/bin/tsc", "--noEmit"], { cwd: ws, encoding: "utf8", timeout: 120_000 });
      unlinkSync(join(ws, "node_modules"));
      const leaked = existsSync(join(scratchModules, ".probe"));
      rmSync(join(scratchModules, ".probe"), { recursive: true, force: true });
      return leaked;
    };
    for (const [label, [text, reason]] of Object.entries(REVIEWER_TSCONFIGS)) {
      check(`real tsc writes into a linked tree with "${label}", and the guest refuses that tsconfig (${reason})`, leaksWith(label, text) && tsconfigRefusal(text) === reason);
    }
    unlinkSync(join(scratchModules, "typescript"));
  }

  const project = (indexTs, { packageJson = WARM_BASELINE, tsconfig = SCAFFOLD_TSCONFIG } = {}) => ({
    "package.json": packageJson,
    ...(tsconfig === null ? {} : { "tsconfig.json": tsconfig }),
    "index.ts": indexTs,
  });
  const passing = project('import type { Answer } from "fake-lib";\nconst answer: Answer = 42;\nexport default answer;\n');
  const failing = project('import type { Answer } from "fake-lib";\nconst answer: Answer = "not a number";\nexport default answer;\n');
  const putProject = (machine, workspace, files) =>
    callAt(machine.url, "PUT", `/workspaces/${workspace}`, {
      files: Object.fromEntries(Object.entries(files).map(([name, content]) => [name, utf8(content)])),
    });
  const addToBaseline = (machine, { typescript }) => {
    const modules = join(machine.warmDir, "project", "node_modules");
    mkdirSync(join(modules, "fake-lib"), { recursive: true });
    writeFileSync(join(modules, "fake-lib", "package.json"), JSON.stringify({ name: "fake-lib", version: "1.0.0", types: "index.d.ts" }));
    writeFileSync(join(modules, "fake-lib", "index.d.ts"), "export type Answer = number;\n");
    if (typescript === "real") symlinkSync(typescriptDir, join(modules, "typescript"), "junction");
    if (typeof typescript === "string" && typescript !== "real") {
      mkdirSync(join(modules, "typescript", "bin"), { recursive: true });
      writeFileSync(join(modules, "typescript", "bin", "tsc"), typescript);
    }
    return modules;
  };
  // Boots live like the host does: the exact baseline is a warm seed in place, which the agent stamps.
  const bootLive = async (machine, files) => {
    await putProject(machine, "live", files);
    const outcome = await installInGuest({ guest: machine.guest, workspace: "live", filesJson: files, log: async () => {}, writeInstallLogLine: () => {} });
    return outcome.installType;
  };
  // The package manager is the only fake: "install" creates the declared packages, `npm ls` reports them.
  const withFakeInstaller = (machine, overrides = {}) => {
    const seedModes = [];
    const guest = {
      ...machine.guest,
      seedNodeModules: (name, options) => {
        seedModes.push(options.mode ?? "exact");
        return machine.guest.seedNodeModules(name, options);
      },
      exec: async (name, options) => {
        const modules = join(machine.root, name, "node_modules");
        if (options.command.startsWith("npm install")) {
          const declared = JSON.parse(readFileSync(join(machine.root, name, "package.json"), "utf8")).dependencies ?? {};
          for (const dep of Object.keys(declared)) {
            mkdirSync(join(modules, dep), { recursive: true });
            writeFileSync(join(modules, dep, "package.json"), JSON.stringify({ name: dep, version: "0.0.0-installed" }));
          }
          return { exitCode: 0, signal: null, timedOut: false, durationMs: 1, output: "" };
        }
        if (options.command.startsWith("npm ls")) {
          const present = existsSync(modules) ? readdirSync(modules).filter((entry) => !entry.startsWith(".")) : [];
          return { exitCode: 0, durationMs: 1, output: JSON.stringify({ dependencies: Object.fromEntries(present.map((dep) => [dep, { version: "x" }])) }) };
        }
        return machine.guest.exec(name, options);
      },
      ...overrides,
    };
    return { guest, seedModes };
  };
  const verify = async (guest, workspace, files, { checks = ["typecheck"], env = {} } = {}) => {
    const lines = [];
    const outcome = await verifyJobs.runVerifyChecksInGuest({ guest, workspace, filesJson: files, checks, env, writeLogLine: (line) => lines.push(line) });
    const line = lines.length === 1 && lines[0].startsWith("[preview-host] guest-verify-deps ")
      ? JSON.parse(lines[0].slice("[preview-host] guest-verify-deps ".length))
      : null;
    const byCheck = (name) => outcome.results.filter((entry) => entry.check === name);
    return { ...outcome, line, lines, byCheck, install: byCheck("install")[0], typecheck: byCheck("typecheck")[0], share: byCheck("install-cache-share") };
  };
  // Every entry under a directory with type, size and mtime, links not followed.
  const snapshotTree = (dir) => {
    const out = {};
    const walk = (current, rel) => {
      for (const entry of readdirSync(current)) {
        const full = join(current, entry);
        const key = rel ? `${rel}/${entry}` : entry;
        const stat = lstatSync(full);
        out[key] = `${stat.isSymbolicLink() ? "l" : stat.isDirectory() ? "d" : "f"}:${stat.size}:${stat.mtimeMs}`;
        if (stat.isDirectory() && !stat.isSymbolicLink()) walk(full, key);
      }
    };
    walk(dir, "");
    return out;
  };
  const sameTree = (before, after) => JSON.stringify(before) === JSON.stringify(after);
  const machines = [];
  const fresh = async (label) => {
    const machine = await startInProcessAgent(label);
    machines.push(machine);
    return machine;
  };

  try {
    // 8b. The link with the real tsc: the right verdict, and nothing written in live's tree.
    const machine = await fresh("link");
    const liveModules = addToBaseline(machine, { typescript: "real" });
    check(`live boots on the exact baseline in place (${await bootLive(machine, passing)})`, isLink(join(machine.root, "live")));
    const liveBefore = snapshotTree(liveModules);
    const typescriptBefore = snapshotTree(typescriptDir);

    const passRun = await verify(machine.guest, "verify-link-pass", passing);
    check(
      `a typecheck-only verify links live's tree and skips the install (${passRun.install?.installType}, ${passRun.install?.seededFrom}, ${passRun.install?.durationMs} ms)`,
      passRun.install?.installType === "workspace-reuse" && passRun.install.seededFrom === "live-link" && passRun.install.passed === true &&
        passRun.share.length === 1 && /^Linked node_modules from live guest workspace/.test(passRun.share[0].output),
    );
    check(
      `... the real tsc passes through the link (exit ${passRun.typecheck?.exitCode}, ${passRun.typecheck?.durationMs} ms)`,
      passRun.typecheck?.passed === true && passRun.typecheck.exitCode === 0 && typeof passRun.typecheck.durationMs === "number" && passRun.firstFailureCheck === null,
    );
    check(`... and the log line says link (${passRun.lines[0]})`, passRun.line?.path === "link" && passRun.line.linkReason === null && passRun.line.rerun === false);

    const failRun = await verify(machine.guest, "verify-link-fail", failing);
    check(
      `a type error through the link still fails the gate (exit ${failRun.typecheck?.exitCode})`,
      failRun.install?.seededFrom === "live-link" && failRun.typecheck?.passed === false && failRun.typecheck.failureKind === "code" &&
        failRun.typecheck.exitCode !== 0 && /TS2322/.test(failRun.typecheck.output) && failRun.firstFailureCheck === "typecheck",
    );
    check("the verify workspaces are gone afterwards", readdirSync(machine.root).every((entry) => !entry.startsWith("verify-")));
    check("nothing in live's node_modules changed (incl. no .tsbuildinfo)", sameTree(liveBefore, snapshotTree(liveModules)) && existsSync(join(liveModules, "fake-lib", "index.d.ts")));
    check("nothing in the typescript package changed", sameTree(typescriptBefore, snapshotTree(typescriptDir)));

    // 8c. The guest's side over HTTP: where tsc writes, the command allowlist, the path jail, DELETE.
    const manual = "verify-link-manual";
    await putProject(machine, manual, passing);
    const linkSeed = await callAt(machine.url, "POST", `/workspaces/${manual}/seed-node-modules`, { fingerprint: fingerprintOf(WARM_BASELINE), from: "live", mode: "link" });
    check(
      `the guest answers method link (${linkSeed.body.method}, ${linkSeed.body.durationMs} ms)`,
      linkSeed.body.seeded === true && linkSeed.body.method === "link" && isLink(join(machine.root, manual, "node_modules")) &&
        realpathSync(join(machine.root, manual, "node_modules")) === realpathSync(liveModules),
    );
    const tscRun = await callAt(machine.url, "POST", `/workspaces/${manual}/exec`, { command: linkedTree.LINKED_TREE_COMMAND, timeoutMs: 120_000 });
    check(`the guest vouches for the run (${JSON.stringify(tscRun.body.linkedTree)})`, tscRun.status === 200 && tscRun.body.exitCode === 0 && tscRun.body.linkedTree?.stable === true);
    check("tsc's build info lands in the verify workspace", existsSync(join(machine.root, manual, "tsconfig.tsbuildinfo")));
    check("... and nothing lands in live's node_modules", sameTree(liveBefore, snapshotTree(liveModules)));
    const npmInLinked = await callAt(machine.url, "POST", `/workspaces/${manual}/exec`, { command: "npm install --no-audit --include=dev", timeoutMs: 20_000 });
    check(
      "a linked workspace refuses every other command (npm install would write into live's tree)",
      npmInLinked.status === 409 && npmInLinked.body.error === "linked_tree_refused" && npmInLinked.body.reason === "command_not_allowed",
    );
    const writeThrough = await callAt(machine.url, "PATCH", `/workspaces/${manual}`, { files: { "node_modules/fake-lib/index.d.ts": "export type Answer = string;\n" } });
    check("a write through the link is refused by the path jail", writeThrough.status === 400 && readFileSync(join(liveModules, "fake-lib", "index.d.ts"), "utf8") === "export type Answer = number;\n");
    const removeThrough = await callAt(machine.url, "PATCH", `/workspaces/${manual}`, { files: {}, removedPaths: ["node_modules"] });
    check("... and so is removing node_modules", removeThrough.status === 400 && existsSync(join(liveModules, "fake-lib")));
    const copyOver = await callAt(machine.url, "POST", `/workspaces/${manual}/seed-node-modules`, { fingerprint: fingerprintOf(WARM_BASELINE), from: "live" });
    check("a copy never replaces the link", copyOver.body.seeded === false);
    const linkLive = await callAt(machine.url, "POST", "/workspaces/live/seed-node-modules", { fingerprint: fingerprintOf(WARM_BASELINE), from: "live", mode: "link" });
    check("live itself is never linked", linkLive.body.seeded === false && linkLive.body.reason === "link_not_for_live");
    const deleted = await callAt(machine.url, "DELETE", `/workspaces/${manual}`);
    check(
      "DELETE of a linked workspace removes the link, never live's tree",
      deleted.status === 200 && !pathExists(join(machine.root, manual)) && sameTree(liveBefore, snapshotTree(liveModules)),
    );

    // 8d. Every fallback installs as before and names its reason.
    const entriesBeforeFallbacks = Object.keys(snapshotTree(liveModules)).sort().join(",");
    const reasonOf = async (label, guest, files, options) => {
      const run = await verify(guest, `verify-${label}`, files, options);
      const installed = run.install?.installType === "cold-install" && run.line?.path === "install" && run.line.rerun === false;
      return { run, installed, reason: run.line?.linkReason ?? null };
    };
    const { guest: fakeGuest, seedModes } = withFakeInstaller(machine);
    const build = await reasonOf("build", fakeGuest, passing, { checks: ["typecheck", "build"] });
    check(
      `build in the checks installs exactly as before (${build.reason}; "${build.run.share[0]?.output}")`,
      build.installed && build.reason === "checks_not_typecheck_only" && !seedModes.includes("link") &&
        build.run.share.length === 1 && build.run.share[0].output === "Skipped node_modules reuse: live_uses_warm_in_place.",
    );
    const off = await reasonOf("off", fakeGuest, passing, { env: { PREVIEW_GUEST_VERIFY_LINK: "0" } });
    check(`the kill switch installs as before (${off.reason})`, off.installed && off.reason === "link_disabled" && off.run.share[0]?.output === "Skipped node_modules reuse: live_uses_warm_in_place.");
    const withThreeFiles = project('export default 1;\n', { packageJson: JSON.stringify({ name: "p", dependencies: { next: "16.4.2", three: "0.185.1" } }) });
    const other = await reasonOf("deps", fakeGuest, withThreeFiles);
    check(
      `other dependencies than live's install (${other.reason}; "${other.run.share[0]?.output}")`,
      other.installed && other.reason === "fingerprint_mismatch" && /^Skipped node_modules link: fingerprint_mismatch\. Skipped node_modules reuse:/.test(other.run.share[0]?.output ?? ""),
    );
    for (const [key, tsconfig, reason] of [
      ["outDir", '{ "compilerOptions": { "incremental": true, "outDir": "node_modules/.cache/out" } }', "tsconfig_not_allowed:outDir"],
      ["tsBuildInfoFile", '{ "compilerOptions": { "incremental": true, "tsBuildInfoFile": "node_modules/.cache/tsbuildinfo" } }', "tsconfig_not_allowed:tsBuildInfoFile"],
      ["extends", '{ "extends": "fake-lib/tsconfig.json" }', "tsconfig_not_allowed:extends"],
      ["references", '{ "references": [{ "path": "./tsconfig.build.json" }] }', "tsconfig_not_allowed:references"],
      ...Object.entries(REVIEWER_TSCONFIGS).map(([label, [text, why]]) => [label, text, why]),
    ]) {
      const moved = await reasonOf(`ts-${key.replace(/\W+/g, "-")}`, fakeGuest, project("export default 1;\n", { tsconfig }));
      check(`a tsconfig with ${key} installs (${moved.reason})`, moved.installed && moved.reason === reason);
    }
    const noTsconfig = await reasonOf("no-tsconfig", fakeGuest, project("export default 1;\n", { tsconfig: null }));
    check(`a project without tsconfig.json installs (${noTsconfig.reason})`, noTsconfig.installed && noTsconfig.reason === "tsconfig_missing");
    // tsc reads the workspace's tsconfig.json and nothing else: a tsconfig.*.json beside it changes nothing.
    const beside = await verify(machine.guest, "verify-tsconfig-beside", {
      ...passing,
      "tsconfig.build.json": '{ "compilerOptions": { "incremental": true, "tsBuildInfoFile": "node_modules/.beside/x.tsbuildinfo" } }',
    });
    check(
      "a tsconfig.build.json beside tsconfig.json is never read: linked, passes, nothing in live's tree",
      beside.line?.path === "link" && beside.typecheck?.passed === true && !existsSync(join(liveModules, ".beside")),
    );
    const npmrc = await reasonOf("npmrc", fakeGuest, { ...passing, ".npmrc": "legacy-peer-deps=true\n" });
    check(`an .npmrc that live's install did not have installs (${npmrc.reason})`, npmrc.installed && npmrc.reason === "install_config_differs");

    const oldImage = withFakeInstaller(machine, {
      seedNodeModules: (name, { mode: _ignoredByOldImage, ...rest }) => machine.guest.seedNodeModules(name, rest),
    }).guest;
    const old = await reasonOf("old-image", oldImage, passing);
    check(`a guest image from before the link installs as before (${old.reason})`, old.installed && old.reason === "live_uses_warm_in_place");

    const fsModule = require("node:fs");
    const realSymlink = fsModule.symlinkSync;
    fsModule.symlinkSync = () => {
      const error = new Error("operation not permitted");
      error.code = "EPERM";
      throw error;
    };
    let noLink;
    try {
      noLink = await reasonOf("no-link", fakeGuest, passing);
    } finally {
      fsModule.symlinkSync = realSymlink;
    }
    check(`a platform without links installs (${noLink.reason})`, noLink.installed && noLink.reason === "link_failed:EPERM");

    // live busy: a command runs in live (an install, as far as the guest knows).
    const started = join(tmp, "live-busy-started");
    const release = join(tmp, "live-busy-release");
    const blocker = join(tmp, "live-busy.cjs");
    writeFileSync(
      blocker,
      `const fs = require("node:fs");\nfs.writeFileSync(${JSON.stringify(started)}, "1");\n` +
        `const until = Date.now() + 30000;\nwhile (!fs.existsSync(${JSON.stringify(release)}) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);\n`,
    );
    const liveCommand = callAt(machine.url, "POST", "/workspaces/live/exec", { command: `node ${blocker}`, timeoutMs: 40_000 });
    for (let i = 0; i < 200 && !existsSync(started); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    const busy = await reasonOf("busy", fakeGuest, passing);
    writeFileSync(release, "1");
    await liveCommand;
    check(`a command running in live installs (${busy.reason})`, busy.installed && busy.reason === "live_busy");
    const afterCommand = await reasonOf("after-command", fakeGuest, passing);
    check(`after a command in live the tree is not vouched for until the host stamps it (${afterCommand.reason})`, afterCommand.installed && afterCommand.reason === "live_tree_unstamped");
    await callAt(machine.url, "POST", "/workspaces/live/deps-state", { fingerprint: fingerprintOf(WARM_BASELINE), usedFallback: true });
    const afterFallback = await reasonOf("after-fallback", fakeGuest, passing);
    check(
      `live's install with the fallback command is not borrowed: the job runs its own install (${afterFallback.reason})`,
      afterFallback.installed && afterFallback.reason === "live_install_used_fallback",
    );
    // The host's side: a checked install that needed --legacy-peer-deps says so in deps-state.
    const stampCalls = [];
    const fallbackGuest = {
      ...machine.guest,
      writeDepsState: async (name, fingerprint, options) => {
        stampCalls.push({ name, options });
      },
      exec: async (name, options) => {
        if (options.command.startsWith("npm ls")) return { exitCode: 0, durationMs: 1, output: JSON.stringify({ dependencies: { next: { version: "x" } } }) };
        if (options.command.includes("--legacy-peer-deps")) {
          mkdirSync(join(machine.root, name, "node_modules", "next"), { recursive: true });
          writeFileSync(join(machine.root, name, "node_modules", "next", "package.json"), JSON.stringify({ name: "next", version: "0.0.0-installed" }));
          return { exitCode: 0, signal: null, timedOut: false, durationMs: 1, output: "" };
        }
        return { exitCode: 1, signal: null, timedOut: false, durationMs: 1, output: "npm ERR! code ERESOLVE\nnpm ERR! ERESOLVE unable to resolve dependency tree" };
      },
    };
    await putProject(machine, "verify-fallback-stamp", passing);
    const fallbackOutcome = await installInGuest({ guest: fallbackGuest, workspace: "verify-fallback-stamp", filesJson: passing, log: async () => {}, writeInstallLogLine: () => {} });
    await callAt(machine.url, "DELETE", "/workspaces/verify-fallback-stamp");
    check(
      "the host tells the guest when its checked install needed the fallback command",
      fallbackOutcome.usedFallback === true && stampCalls.length === 1 && stampCalls[0].options?.usedFallback === true,
    );
    await machine.guest.writeDepsState("live", fingerprintOf(WARM_BASELINE));
    const restamped = await verify(machine.guest, "verify-restamped", passing);
    check("the host's stamp after a checked install allows the link again", restamped.line?.path === "link" && restamped.typecheck?.passed === true);

    // A change the guest did not run (next dev installing @types on its own): npm rewrites its hidden lockfile.
    const hiddenLock = join(liveModules, ".package-lock.json");
    const hiddenLockText = readFileSync(hiddenLock, "utf8");
    writeFileSync(hiddenLock, JSON.stringify({ name: "x", lockfileVersion: 3, packages: { "node_modules/@types/react": {} } }));
    const outOfBand = await reasonOf("out-of-band", fakeGuest, passing);
    check(`a tree changed outside the guest's commands installs (${outOfBand.reason})`, outOfBand.installed && outOfBand.reason === "live_tree_changed");
    rmSync(hiddenLock);
    await callAt(machine.url, "POST", "/workspaces/live/deps-state", { fingerprint: fingerprintOf(WARM_BASELINE) });
    const noMarker = await reasonOf("no-marker", fakeGuest, passing);
    check(`a tree without an install marker installs (${noMarker.reason})`, noMarker.installed && noMarker.reason === "live_tree_unverifiable");
    writeFileSync(hiddenLock, hiddenLockText);
    await callAt(machine.url, "POST", "/workspaces/live/deps-state", { fingerprint: fingerprintOf(WARM_BASELINE) });

    // A new version writes under node_modules, or DELETE live: no stamp until the next checked install.
    await callAt(machine.url, "PATCH", "/workspaces/live", { files: { "app/page.tsx": utf8("page v2") }, removedPaths: [] });
    const sourceOnly = await verify(machine.guest, "verify-source-patch", passing);
    check("a hot patch of source files keeps the link", sourceOnly.line?.path === "link");
    await callAt(machine.url, "PATCH", "/workspaces/live", { files: {}, removedPaths: ["node_modules/fake-lib/unused.txt"] });
    const modulesPatch = await reasonOf("modules-patch", fakeGuest, passing);
    check(`a write under node_modules in live drops the stamp (${modulesPatch.reason})`, modulesPatch.installed && modulesPatch.reason === "live_tree_unstamped");
    check(
      "no fallback added or removed anything in live's tree",
      Object.keys(snapshotTree(liveModules)).sort().join(",") === entriesBeforeFallbacks &&
        readFileSync(join(liveModules, "fake-lib", "index.d.ts"), "utf8") === "export type Answer = number;\n",
    );

    // 8e. A linked run the guest cannot vouch for is thrown away and rerun with an install.
    const race = await fresh("link-race");
    const raceStarted = join(tmp, "race-started");
    const raceRelease = join(tmp, "race-release");
    addToBaseline(race, {
      typescript:
        `const fs = require("node:fs");\nfs.writeFileSync(${JSON.stringify(raceStarted)}, "1");\n` +
        `const until = Date.now() + 30000;\nwhile (!fs.existsSync(${JSON.stringify(raceRelease)}) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);\n`,
    });
    await bootLive(race, passing);
    const raceGuest = withFakeInstaller(race).guest;
    const raceRun = verify(raceGuest, "verify-race", passing);
    for (let i = 0; i < 400 && !existsSync(raceStarted); i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    // A new version takes over live while tsc reads its tree.
    await callAt(race.url, "POST", "/workspaces/live/exec", { command: "node -p 1", timeoutMs: 20_000 });
    writeFileSync(raceRelease, "1");
    const raced = await raceRun;
    check(
      `a tree that changed during the typecheck discards the run and installs (${raced.lines[0]})`,
      raced.rerun === true && raced.line?.path === "install" && raced.line.rerun === true && raced.line.linkReason === "live_changed_during_run" &&
        raced.install?.installType === "cold-install" && raced.install.seededFrom !== "live-link" &&
        /^Discarded the linked typecheck \(live_changed_during_run\)/.test(raced.share[0]?.output ?? ""),
    );
    check("... the discarded run leaves no result behind", raced.byCheck("install").length === 1 && raced.byCheck("typecheck").length === 1);
    check("... and both workspaces are gone", readdirSync(race.root).every((entry) => !entry.startsWith("verify-")));

    const refusedAtStart = withFakeInstaller(race, {
      exec: async (name, options) => {
        if (name.startsWith("verify-") && options.command === linkedTree.LINKED_TREE_COMMAND && !name.endsWith("-r")) {
          // A new version writes under node_modules after the link, before tsc starts.
          await callAt(race.url, "PATCH", "/workspaces/live", { files: {}, removedPaths: ["node_modules/fake-lib/unused.txt"] });
        }
        return withFakeInstaller(race).guest.exec(name, options);
      },
    }).guest;
    await callAt(race.url, "POST", "/workspaces/live/deps-state", { fingerprint: fingerprintOf(WARM_BASELINE) });
    const refused = await verify(refusedAtStart, "verify-refused", passing);
    check(`a typecheck the guest refuses at the start is rerun with an install (${refused.line?.linkReason})`, refused.rerun === true && refused.line?.linkReason === "live_tree_unstamped" && refused.install?.installType === "cold-install");

    const noTool = await fresh("link-no-tool");
    addToBaseline(noTool, { typescript: null });
    await bootLive(noTool, passing);
    const missing = await verify(withFakeInstaller(noTool).guest, "verify-no-tool", passing);
    check(
      `live's tree without typescript is not a verdict: the job installs and decides (${missing.line?.linkReason})`,
      missing.rerun === true && missing.line?.linkReason === "linked_tree_missing_tool" && missing.install?.installType === "cold-install",
    );
  } catch (error) {
    failures += 1;
    console.error(`  FAIL  linked verify section: ${error instanceof Error ? error.stack : error}`);
  } finally {
    for (const machine of machines) await machine.close().catch(() => {});
  }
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

  // 6d. Seed endpoint over HTTP: the baseline is used in place, by live only, once.
  const fp = (packageJson) => packageInstall.dependencyFingerprint({ "package.json": packageJson });
  const putPackageJson = (workspace, packageJson, extra = {}, at = base) =>
    callAt(at, "PUT", `/workspaces/${workspace}`, { files: { "package.json": utf8(packageJson), ...extra } });
  const seed = (workspace, body, at = base) => callAt(at, "POST", `/workspaces/${workspace}/seed-node-modules`, body);
  const stateOf = async (workspace, at = base) => (await callAt(at, "GET", `/workspaces/${workspace}/state`)).body;
  const withThree = JSON.stringify({ name: "p", dependencies: { next: "16.4.2", three: "0.185.1" } });
  const otherNext = JSON.stringify({ name: "p", dependencies: { next: "16.4.3", three: "0.185.1" } });
  if (!linksWork) {
    skipLinks("6d in-place seed over HTTP");
  } else {
    const warmDir = join(tmp, "warm");
    const warmProject = join(warmDir, "project");
    const claimFile = join(warmDir, warmInPlace.CLAIM_NAME);
    const liveDir = join(root, "live");

    // Refusals that leave the baseline unused.
    await putPackageJson("verify-seed-exact", WARM_BASELINE);
    const verifyExact = await seed("verify-seed-exact", { fingerprint: fp(WARM_BASELINE), from: "warm" });
    check("a verify workspace is never given the baseline", verifyExact.body.seeded === false && verifyExact.body.reason === "warm_reserved_for_live");
    check("... it gets no node_modules and the baseline stays unused", (await stateOf("verify-seed-exact")).hasNodeModules === false && !existsSync(claimFile));

    await putPackageJson("live", otherNext);
    const drift = await seed("live", { fingerprint: fp(otherNext), from: "warm", mode: "base" });
    check("a changed baseline version is not seeded", drift.body.seeded === false && drift.body.reason === "base_mismatch:baseline_version_differs:next");
    check("a refused base seed creates no node_modules and no claim", (await stateOf("live")).hasNodeModules === false && !existsSync(claimFile) && !isLink(liveDir));
    await putPackageJson("live", withThree, { "package-lock.json": utf8("{}") });
    const locked = await seed("live", { fingerprint: fp(withThree), from: "warm", mode: "base" });
    check("a workspace with a lockfile is not base seeded", locked.body.seeded === false && locked.body.reason === "base_mismatch:lockfile:package-lock.json");

    await putPackageJson("live", withThree, { "app/page.tsx": utf8("page"), "public/logo.txt": utf8("logo") });
    await call("POST", "/workspaces/live/deps-state", { fingerprint: "b".repeat(64) });
    const legacy = await seed("live", { fingerprint: fp(withThree), from: "warm" });
    check("without mode:base a different fingerprint is refused as before", legacy.body.seeded === false && legacy.body.reason === "fingerprint_mismatch");
    check("a refused seed leaves the workspace untouched", (await stateOf("live")).dependencyState?.fingerprint === "b".repeat(64) && !isLink(liveDir));

    // live takes the baseline.
    const baseSeed = await seed("live", { fingerprint: fp(withThree), from: "warm", mode: "base" });
    check(
      `live takes the baseline in place (${baseSeed.body.method}, ${baseSeed.body.durationMs} ms)`,
      baseSeed.body.seeded === true && baseSeed.body.method === "in-place" && baseSeed.body.mode === "base" &&
        baseSeed.body.deltaPackages?.join(",") === "three" && typeof baseSeed.body.durationMs === "number",
    );
    check("live is now a link to the baseline's project directory", isLink(liveDir) && realpathSync(liveDir) === realpathSync(warmProject));
    check("the claim names live", JSON.parse(readFileSync(claimFile, "utf8")).workspace === "live");
    check("nothing is left beside the link", readdirSync(root).filter((entry) => entry.startsWith("live")).join(",") === "live");
    const baseState = await stateOf("live");
    check("a base seed stamps no fingerprint and clears the older one", baseState.dependencyState === null && baseState.hasNodeModules === true);
    check("the baseline tree is used as it is", existsSync(join(warmProject, "node_modules", "next", "package.json")) && !existsSync(join(warmProject, "node_modules", "three")));
    check(
      "the baseline's own files do not leak into the project",
      !existsSync(join(warmProject, "baseline-only.txt")) && readFileSync(join(warmProject, "package.json"), "utf8") === withThree,
    );
    const manifest = JSON.parse(readFileSync(join(warmProject, guestWorkspace.MANIFEST_NAME), "utf8")).files.sort();
    check(`the manifest lists only the project's files (${manifest.join(",")})`, manifest.join(",") === "app/page.tsx,package.json,public/logo.txt");
    check("reading package.json through the link gives the project's", (await call("GET", "/workspaces/live/file?path=package.json")).body.content === withThree);

    // The path jail through the link.
    const upRead = await call("GET", `/workspaces/live/file?path=${encodeURIComponent("../.sajtmaskin-warm.json")}`);
    check("a read above the baseline's project directory is refused", upRead.status === 400);
    const upWrite = await call("PATCH", "/workspaces/live", { files: { "../pwned.txt": "x" } });
    check("a write above it is refused and lands nowhere", upWrite.status === 400 && !existsSync(join(warmDir, "pwned.txt")));
    const climb = await call("PATCH", "/workspaces/live", { files: { "node_modules/../../pwned.txt": "x" } });
    check("a write that climbs out through node_modules is refused", climb.status === 400 && !existsSync(join(warmDir, "pwned.txt")));
    const escRead = await call("GET", `/workspaces/live/file?path=${encodeURIComponent("node_modules/escape-link/secret.txt")}`);
    check("a link inside the baseline that points outside is refused for reads", escRead.status === 400 && escRead.body.error === "unsafe_path");
    const escWrite = await call("PATCH", "/workspaces/live", { files: { "node_modules/escape-link/pwned.txt": "x" } });
    check("... and for writes", escWrite.status === 400 && !existsSync(join(`${warmDir}-outside`, "pwned.txt")));

    // One baseline per machine, and live's tree is never copied.
    const twice = await seed("live", { fingerprint: fp(WARM_BASELINE), from: "warm" });
    check("the baseline is not handed out twice, not even to live", twice.body.seeded === false && twice.body.reason === "warm_in_use");
    await putPackageJson("verify-seed-base", withThree);
    const second = await seed("verify-seed-base", { fingerprint: fp(withThree), from: "warm", mode: "base" });
    check("a second workspace gets no baseline", second.body.seeded === false && (await stateOf("verify-seed-base")).hasNodeModules === false);
    await call("POST", "/workspaces/live/deps-state", { fingerprint: fp(withThree) });
    const fromLive = await seed("verify-seed-base", { fingerprint: fp(withThree), from: "live" });
    check(
      "live's in-place tree is never copied into a verify workspace",
      fromLive.body.seeded === false && fromLive.body.reason === "live_uses_warm_in_place" && (await stateOf("verify-seed-base")).hasNodeModules === false,
    );

    // A new snapshot through the link.
    await putPackageJson("live", withThree, { "app/page.tsx": utf8("page v2") });
    check(
      "a new snapshot drops what the project dropped and keeps node_modules",
      !existsSync(join(warmProject, "public", "logo.txt")) && readFileSync(join(warmProject, "app", "page.tsx"), "utf8") === "page v2" &&
        existsSync(join(warmProject, "node_modules", "next", "package.json")),
    );

    // DELETE removes the link only; the next live installs.
    const delLive = await call("DELETE", "/workspaces/live");
    check(
      "DELETE live removes the link, not the baseline",
      delLive.status === 200 && !pathExists(liveDir) && existsSync(join(warmProject, "node_modules", "next", "package.json")) && existsSync(claimFile),
    );
    await putPackageJson("live", WARM_BASELINE);
    const afterDelete = await seed("live", { fingerprint: fp(WARM_BASELINE), from: "warm" });
    check("a new live after DELETE is refused the used baseline", afterDelete.body.seeded === false && afterDelete.body.reason === "warm_in_use" && !isLink(liveDir));
  }
  check("health reports no cache state for an image without one", (await call("GET", "/health")).body.warm?.cache === null);

  // 6e. Host install flow (installInGuest) against real agents, each with its
  // own fresh baseline like a new machine. Only the package manager is faked:
  // "install" creates the declared packages that are missing, and `npm ls`
  // answers from what is really on the guest's disk.
  if (!linksWork) {
    skipLinks("6e host install flow on the in-place baseline");
  } else {
    const agents = [];
    const fresh = async (label, options) => {
      const started = await startInProcessAgent(label, options);
      agents.push(started);
      return started;
    };
    const makeGuest = (machine, { failInstalls = 0 } = {}) => {
      const realGuest = machine.guest;
      const modulesOf = (workspace) => join(machine.root, workspace, "node_modules");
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
            const declared = JSON.parse(readFileSync(join(machine.root, name, "package.json"), "utf8")).dependencies ?? {};
            for (const dep of Object.keys(declared)) {
              const dir = join(modulesOf(name), dep);
              if (existsSync(dir)) continue;
              mkdirSync(dir, { recursive: true });
              writeFileSync(join(dir, "package.json"), JSON.stringify({ name: dep, version: "0.0.0-installed" }));
            }
            return { exitCode: 0, signal: null, timedOut: false, durationMs: 1, output: "" };
          }
          if (command.startsWith("npm ls")) {
            const present = existsSync(modulesOf(name)) ? readdirSync(modulesOf(name)).filter((entry) => !entry.startsWith(".")) : [];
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
    const install = async (machine, workspace, packageJson, options) => {
      const { guest, calls } = makeGuest(machine, options);
      const logs = [];
      const linesBefore = installLines.length;
      const outcome = await installInGuest({
        guest,
        workspace,
        filesJson: { "package.json": packageJson },
        log: async (message) => logs.push(message),
        writeInstallLogLine,
      });
      return {
        outcome,
        calls,
        logs,
        state: await stateOf(workspace, machine.url),
        lines: installLines.length - linesBefore,
        line: lastInstallLine(),
      };
    };
    const run = async (machine, workspace, packageJson, options) => {
      await putPackageJson(workspace, packageJson, {}, machine.url);
      return install(machine, workspace, packageJson, options);
    };
    const nextVersionIn = (dir) => JSON.parse(readFileSync(join(dir, "node_modules", "next", "package.json"), "utf8")).version;
    try {
      const exactMachine = await fresh("exact");
      const exactRun = await run(exactMachine, "live", WARM_BASELINE);
      check(
        `exact baseline reports warm-seed in place (${exactRun.outcome.installType}, ${exactRun.outcome.seedMethod})`,
        exactRun.outcome.installType === "warm-seed" && exactRun.outcome.seededFrom === "warm" && exactRun.outcome.seedMethod === "in-place" &&
          typeof exactRun.outcome.seedDurationMs === "number" && exactRun.calls.installs === 0 &&
          exactRun.state.dependencyState?.fingerprint === fp(WARM_BASELINE) && isLink(join(exactMachine.root, "live")),
      );
      check(
        `warm-seed writes one install log line (${JSON.stringify(exactRun.line)})`,
        exactRun.lines === 1 && exactRun.line?.installType === "warm-seed" && exactRun.line.ok === true &&
          typeof exactRun.line.durationMs === "number" && exactRun.line.deltaPackageCount === null,
      );

      const baseMachine = await fresh("base");
      const baseProject = join(baseMachine.warmDir, "project");
      const baseRun = await run(baseMachine, "live", withThree);
      check(
        `baseline + three reports base-seed in place (${baseRun.outcome.installType}, ${baseRun.outcome.seedMethod})`,
        baseRun.outcome.installType === "base-seed" && baseRun.outcome.seededFrom === "warm" && baseRun.outcome.seedMethod === "in-place" &&
          baseRun.outcome.deltaPackageCount === 1 && typeof baseRun.outcome.durationMs === "number" && typeof baseRun.outcome.seedDurationMs === "number",
      );
      check(
        "base-seed runs the package manager once, on top of the baseline in place",
        baseRun.calls.installs === 1 && baseRun.calls.removals === 0 && nextVersionIn(baseProject) === "16.4.2" && existsSync(join(baseProject, "node_modules", "three")),
      );
      check("base-seed stamps the fingerprint only after the install", baseRun.state.dependencyState?.fingerprint === fp(withThree));
      check(
        `base-seed writes one install log line with the delta size and nothing about the chat (${installLines.at(-1)})`,
        baseRun.lines === 1 && baseRun.line?.installType === "base-seed" && baseRun.line.deltaPackageCount === 1 && baseRun.line.ok === true &&
          Object.keys(baseRun.line).sort().join(",") === "deltaPackageCount,durationMs,installType,ok" &&
          !/three|live|verify-flow|chat/.test(installLines.at(-1)),
      );
      const skipped = await install(baseMachine, "live", withThree);
      check("the next boot with the same dependencies skips", skipped.outcome.installType === "skip" && skipped.calls.installs === 0);
      check("a skip is not an installation and writes no install log line", skipped.lines === 0);

      const verifyRun = await run(baseMachine, "verify-flow-second", withThree);
      check(
        `a verify workspace in the same machine installs (${verifyRun.outcome.installType})`,
        verifyRun.outcome.installType === "cold-install" && verifyRun.outcome.seedMethod === undefined && verifyRun.calls.installs === 1 &&
          !isLink(join(baseMachine.root, "verify-flow-second")) && nextVersionIn(join(baseMachine.root, "verify-flow-second")) === "0.0.0-installed",
      );
      check("... the install log says why the baseline was not used", verifyRun.logs.some((line) => line.includes("warm baseline not used: warm_reserved_for_live")));
      check("... and the baseline in live is untouched by it", nextVersionIn(baseProject) === "16.4.2");

      const grown = JSON.stringify({ name: "p", dependencies: { next: "16.4.2", three: "0.185.1", "maplibre-gl": "^5" } });
      await callAt(baseMachine.url, "PATCH", "/workspaces/live", { files: { "package.json": utf8(grown) }, removedPaths: [] });
      const grownRun = await install(baseMachine, "live", grown);
      check(
        "a follow-up installs on the in-place tree, which stays a link",
        grownRun.outcome.installType === "cold-install" && !grownRun.calls.seeds.includes("base") && grownRun.calls.installs === 1 &&
          existsSync(join(baseProject, "node_modules", "three")) && existsSync(join(baseProject, "node_modules", "maplibre-gl")) && isLink(join(baseMachine.root, "live")),
      );
      await callAt(baseMachine.url, "PATCH", "/workspaces/live", { files: { "package.json": utf8(WARM_BASELINE) }, removedPaths: [] });
      const backRun = await install(baseMachine, "live", WARM_BASELINE);
      check(
        "back to the exact baseline, the used tree is installed over, not stamped as the baseline",
        backRun.outcome.installType === "cold-install" && backRun.calls.installs === 1 && backRun.calls.seeds.join(",") === "exact" &&
          backRun.logs.some((line) => line.includes("warm baseline not used: warm_in_use")),
      );

      await callAt(baseMachine.url, "DELETE", "/workspaces/live");
      const afterDelete = await run(baseMachine, "live", WARM_BASELINE);
      check(
        "after DELETE live the next boot installs (slower, correct)",
        afterDelete.outcome.installType === "cold-install" && afterDelete.calls.installs === 1 && !isLink(join(baseMachine.root, "live")) &&
          existsSync(join(baseProject, "node_modules", "next", "package.json")),
      );

      const driftMachine = await fresh("drift");
      const driftRun = await run(driftMachine, "live", otherNext);
      check(
        `a changed baseline version reports cold-install (${driftRun.outcome.installType})`,
        driftRun.outcome.installType === "cold-install" && driftRun.outcome.seededFrom === null && driftRun.calls.installs === 1 &&
          driftRun.outcome.seedMethod === undefined && !isLink(join(driftMachine.root, "live")) &&
          !existsSync(join(driftMachine.warmDir, warmInPlace.CLAIM_NAME)),
      );
      check("cold-install got no seeded baseline", nextVersionIn(join(driftMachine.root, "live")) === "0.0.0-installed");
      check(
        "cold-install writes one install log line",
        driftRun.lines === 1 && driftRun.line?.installType === "cold-install" && driftRun.line.ok === true && driftRun.line.deltaPackageCount === null,
      );

      await putPackageJson("verify-flow-failed", otherNext, {}, driftMachine.url);
      const failedGuest = makeGuest(driftMachine, { failInstalls: 2 });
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
      await putPackageJson("verify-flow-postcondition", otherNext, {}, driftMachine.url);
      const emptyGuest = makeGuest(driftMachine);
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

      const lockedFiles = { "package.json": withThree, "package-lock.json": "{}" };
      await callAt(driftMachine.url, "PUT", "/workspaces/verify-flow-lock", {
        files: Object.fromEntries(Object.entries(lockedFiles).map(([name, content]) => [name, utf8(content)])),
      });
      const lockGuest = makeGuest(driftMachine);
      lockGuest.guest.exec = async (name, { command }) =>
        command.startsWith("npm ls")
          ? { exitCode: 0, durationMs: 1, output: JSON.stringify({ dependencies: { next: {}, three: {} } }) }
          : { exitCode: 0, signal: null, timedOut: false, durationMs: 1, output: "" };
      const lockRun = await installInGuest({ guest: lockGuest.guest, workspace: "verify-flow-lock", filesJson: lockedFiles, log: async () => {} });
      check("a project with a lockfile never asks for a base seed", lockRun.installType === "cold-install" && !lockGuest.calls.seeds.includes("base"));

      const failMachine = await fresh("fallback");
      const failRun = await run(failMachine, "live", withThree, { failInstalls: 1 });
      check(
        "a failed install on the in-place baseline drops node_modules and runs a full install",
        failRun.outcome.installType === "cold-install" && failRun.outcome.seededFrom === null && failRun.calls.installs === 2 &&
          failRun.calls.removals === 1 && nextVersionIn(join(failMachine.root, "live")) === "0.0.0-installed" &&
          failRun.state.dependencyState?.fingerprint === fp(withThree),
      );
      check("a base seed that falls back is still ONE install log line (cold-install)", failRun.lines === 1 && failRun.line?.installType === "cold-install");
      const reoffer = await seed("live", { fingerprint: fp(WARM_BASELINE), from: "warm" }, failMachine.url);
      check("... and the dropped baseline is never offered again", reoffer.body.seeded === false && reoffer.body.reason === "warm_in_use");

      const cleanupMachine = await fresh("cleanup-error");
      await putPackageJson("live", withThree, {}, cleanupMachine.url);
      const cleanupRun = makeGuest(cleanupMachine, { failInstalls: 1 });
      cleanupRun.guest.patchWorkspace = async () => {
        throw new Error("seed cleanup failed");
      };
      const blockedOnCleanup = await installInGuest({
        guest: cleanupRun.guest,
        workspace: "live",
        filesJson: { "package.json": withThree },
        log: async () => {},
      }).then(() => false, (err) => err.message === "seed cleanup failed");
      check("a failed seed cleanup stops before the cold install", blockedOnCleanup && cleanupRun.calls.installs === 1);

      const offMachine = await fresh("switched-off", { warmInPlace: false });
      const offRun = await run(offMachine, "live", WARM_BASELINE);
      check(
        "the kill switch refuses the baseline and the project installs",
        offRun.outcome.installType === "cold-install" && offRun.calls.installs === 1 && !isLink(join(offMachine.root, "live")) &&
          !existsSync(join(offMachine.warmDir, warmInPlace.CLAIM_NAME)) && offRun.logs.some((line) => line.includes("warm_in_place_disabled")),
      );
    } finally {
      for (const machine of agents) await machine.close().catch(() => {});
    }
  }
  {
    const metrics = packageInstall.installMetrics("base-seed", Date.now(), "warm", { seedMethod: "magic", seedDurationMs: -1, deltaPackageCount: 2.4, extra: "x" });
    check("installMetrics keeps only valid detail fields", metrics.seedMethod === undefined && metrics.seedDurationMs === undefined && metrics.deltaPackageCount === 2 && metrics.extra === undefined);
    check("installMetrics keeps the in-place seed method", packageInstall.installMetrics("warm-seed", Date.now(), "warm", { seedMethod: "in-place" }).seedMethod === "in-place");
    check("base-seed is a declared install type", packageInstall.INSTALL_TYPES.includes("base-seed"));
  }

  // 8. A typecheck-only verify reads live's installed tree through a link.
  await runLinkedTreeSection();

  // 7. The image self-test, run like on Fly against a real agent process. The
  // baseline's `next` is a tiny server and the installer is faked; the steps,
  // the HTTP calls and the in-place seed are the real ones.
  {
    check("the self-test installs with the host's command", selftest.INSTALL_COMMAND === packageInstall.resolveInstallCommand({ "package.json": WARM_BASELINE }).command);
    check(
      "a seed over the limit, or not in place, fails the seed step",
      selftest.seedVerdict({ seeded: true, method: "in-place", durationMs: 25_000 }, 100, 20_000).ok === false &&
        selftest.seedVerdict({ seeded: true, method: "in-place", durationMs: 5 }, 21_000, 20_000).ok === false &&
        selftest.seedVerdict({ seeded: true, method: "hardlink", durationMs: 5 }, 5, 20_000).ok === false &&
        selftest.seedVerdict({ seeded: false, reason: "warm_in_use" }, 5, 20_000).ok === false &&
        selftest.seedVerdict({ seeded: true, method: "in-place", durationMs: 5 }, 100, 20_000).ok === true,
    );
    check("the default seed limit is 20 s", selftest.DEFAULT_MAX_SEED_MS === 20_000 && selftest.parseArgs([]).maxSeedMs === 20_000);
    check(
      "the self-test picks three from the cache list, else the first package",
      selftest.pickCachePackage({ zod: "1", three: "2" }) === "three" && selftest.pickCachePackage({ b: "1", a: "1" }) === "a" &&
        selftest.pickCachePackage({ a: "1" }, "x") === null,
    );
    let missingThrew = false;
    try {
      selftest.linkedTypecheckSkip(false, selftest.parseArgs([]));
    } catch {
      missingThrew = true;
    }
    check(
      "without typescript the image's self-test fails; only a test baseline may skip, and says why",
      missingThrew && selftest.linkedTypecheckSkip(true, selftest.parseArgs([])) === null &&
        /typescript is not installed/.test(selftest.linkedTypecheckSkip(false, selftest.parseArgs(["--allow-missing-typescript"])) ?? ""),
    );
    check(
      "a self-test with a skipped check never exits 0",
      selftest.selftestExitCode({ ok: true, skipped: [] }) === 0 &&
        selftest.selftestExitCode({ ok: true, skipped: [{ check: "linked-typecheck-verdicts" }] }) === 3 &&
        selftest.selftestExitCode({ ok: false, skipped: [] }) === 1,
    );
    check("the self-test's own tsconfig may link", (() => {
      const dir = join(tmp, "selftest-tsconfig");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "tsconfig.json"), selftest.VERIFY_TSCONFIG);
      return require("../guest/lib/linked-tree.js").tsconfigRefusal(dir) === null;
    })());
  }
  if (!linksWork) {
    skipLinks("7 image self-test");
  } else {
    const selftestBaseline = `${JSON.stringify(
      { name: "sajtmaskin-project", private: true, scripts: { dev: "node node_modules/next/dist/bin/next dev" }, dependencies: { next: "16.4.2" } },
      null,
      2,
    )}\n`;
    const stWarm = makeWarm("warm-selftest", { packageJson: selftestBaseline, fakeNext: true, cachePackages: { three: "0.185.1", "server-only": "0.0.1" } });
    // The real tsc in the baseline, as in the image (guest/warm/package.json has typescript).
    // Without it the self-test skips the linked verdicts, says so and exits 3: printed below as SKIP.
    if (TYPESCRIPT_DIR) symlinkSync(TYPESCRIPT_DIR, join(stWarm, "project", "node_modules", "typescript"), "junction");
    const stPort = await freePort();
    const stAgent = spawn(process.execPath, [join(process.cwd(), "guest", "agent.js")], {
      env: {
        ...process.env,
        SAJTMASKIN_GUEST_TOKEN: token,
        SAJTMASKIN_GUEST_CHAT_ID: "chat-selftest",
        SAJTMASKIN_GUEST_PORT: String(stPort),
        SAJTMASKIN_GUEST_BIND: "127.0.0.1",
        SAJTMASKIN_GUEST_ROOT: join(tmp, "root-selftest"),
        SAJTMASKIN_GUEST_DEV_PORT: String(await freePort()),
        SAJTMASKIN_GUEST_WARM_DIR: stWarm,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stLog = [];
    stAgent.stdout.on("data", (chunk) => stLog.push(String(chunk)));
    stAgent.stderr.on("data", (chunk) => stLog.push(String(chunk)));
    try {
      const stBase = `http://127.0.0.1:${stPort}`;
      let up = false;
      for (let i = 0; i < 100 && !up; i += 1) {
        up = await callAt(stBase, "GET", "/health").then((res) => res.status === 200, () => false);
        if (!up) await new Promise((resolve) => setTimeout(resolve, 150));
      }
      const fakeInstall = join(tmp, "fake-install.cjs");
      writeFileSync(
        fakeInstall,
        [
          "const fs = require('node:fs');",
          "const deps = JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies || {};",
          "for (const name of Object.keys(deps)) {",
          "  const dir = 'node_modules/' + name;",
          "  if (fs.existsSync(dir)) continue;",
          "  fs.mkdirSync(dir, { recursive: true });",
          "  fs.writeFileSync(dir + '/package.json', JSON.stringify({ name, version: '0.0.0-installed' }));",
          "}",
          "",
        ].join("\n"),
      );
      const selftestPath = join(process.cwd(), "guest", "scripts", "selftest.cjs");
      const stEnv = { ...process.env, SAJTMASKIN_GUEST_TOKEN: token, SAJTMASKIN_GUEST_WARM_DIR: stWarm };
      // Unquoted like the exec guards above: cmd.exe /s /c keeps quotes that node's argv escaping adds.
      const withTsc = TYPESCRIPT_DIR !== null;
      const args = [
        "--base-url", stBase, "--install-command", `node ${fakeInstall}`, "--page-timeout-ms", "45000",
        ...(withTsc ? [] : ["--allow-missing-typescript"]),
      ];
      const outFile = join(tmp, "selftest-out", "result.json");

      const detached = spawnSync(process.execPath, [selftestPath, ...args, "--detach", "--out", outFile], { env: stEnv, encoding: "utf8", timeout: 20_000 });
      let launched = null;
      try { launched = JSON.parse(detached.stdout); } catch { launched = null; }
      check("selftest --detach returns at once and names the result file", detached.status === 0 && launched?.detached === true && launched?.out === outFile);
      let result = null;
      const deadline = Date.now() + 120_000;
      while (Date.now() < deadline) {
        try {
          const parsed = JSON.parse(readFileSync(outFile, "utf8"));
          if (parsed.running === false) {
            result = parsed;
            break;
          }
        } catch { /* not written yet */ }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      const steps = (result?.steps ?? []).map((entry) => `${entry.step}:${entry.ok ? "ok" : "FAIL"}`).join(", ");
      check(
        `the self-test passes every step (${steps}${result?.error ? `; ${result.error}` : ""})`,
        result?.ok === true && result.exitCode === (withTsc ? 0 : 3) &&
          (result.steps ?? []).map((entry) => entry.step).join(",") ===
            "preflight,write,seed,dev-start,first-page,add-package,page-after-add,second-workspace,cleanup",
      );
      const seedStep = result?.steps?.find((entry) => entry.step === "seed");
      check("the self-test seed step was in place and within the limit", seedStep?.detail?.method === "in-place" && seedStep.ms <= result.limits.maxSeedMs);
      check("the self-test added three from the cache list", result?.package === "three");
      // The deploy's smoke test reads this same report (H27 D2): its verdict must accept a real passing run.
      const smokeVerdict = require("./lib/guest-deploy.cjs").checkSelftestReport(result);
      const secondWorkspace = result?.steps?.find((entry) => entry.step === "second-workspace")?.detail;
      check("the self-test saw the second workspace refused", secondWorkspace?.liveReason === "live_uses_warm_in_place");
      check(
        `the self-test linked live's tree and the guest refused an install there (${JSON.stringify(secondWorkspace?.link ?? null)})`,
        secondWorkspace?.link?.method === "link" && secondWorkspace.link.stable === true && secondWorkspace.link.installRefused === "command_not_allowed" &&
          Array.isArray(secondWorkspace.link.buildInfoInLive) && secondWorkspace.link.buildInfoInLive.length === 0,
      );
      if (withTsc) {
        check(
          `the deploy smoke test accepts the real report (${smokeVerdict.problems.join("; ") || smokeVerdict.summary})`,
          smokeVerdict.problems.length === 0 && /^seed in-place \d+\.\d s \(limit 20\.0 s\), first page .*, linked typecheck \d+\.\d s, total/.test(smokeVerdict.summary),
        );
        const verdicts = secondWorkspace?.link?.typecheck;
        check(
          `the linked real tsc passed the correct file, failed the type error and wrote its build info in the verify workspace (${JSON.stringify(verdicts ?? null)})`,
          verdicts?.skipped === false && verdicts.passExitCode === 0 && verdicts.failExitCode !== 0 && verdicts.buildInfoInVerify === true &&
            result.skipped.length === 0,
        );
      } else {
        console.log("  SKIP  self-test linked typecheck verdicts: typescript is not installed in preview-host (npm ci); the report says skipped");
        check(
          "... and the deploy smoke test rejects that report",
          result.skipped.length === 1 && result.steps.find((entry) => entry.step === "second-workspace")?.skipped?.[0] === "linked-typecheck-verdicts" &&
            smokeVerdict.problems.some((problem) => /skipped linked-typecheck-verdicts/.test(problem)),
        );
      }
      check(
        "the token is never printed or written",
        !readFileSync(outFile, "utf8").includes(token) && !detached.stdout.includes(token) && !detached.stderr.includes(token),
      );

      const rerun = spawnSync(process.execPath, [selftestPath, ...args], { env: stEnv, encoding: "utf8", timeout: 60_000 });
      let rerunReport = null;
      try { rerunReport = JSON.parse(rerun.stdout); } catch { rerunReport = null; }
      check(
        "a second self-test in the same machine fails: the baseline is used up",
        rerun.status === 1 && rerunReport?.ok === false && /already in use/.test(rerunReport?.error ?? "") && !rerun.stdout.includes(token),
      );

      const noTokenEnv = { ...stEnv };
      delete noTokenEnv.SAJTMASKIN_GUEST_TOKEN;
      const noToken = spawnSync(process.execPath, [selftestPath, ...args], { env: noTokenEnv, encoding: "utf8", timeout: 60_000 });
      if (process.platform === "linux") {
        // On Linux the self-test reads the token from the agent process (/proc), as on Fly.
        let noTokenReport = null;
        try { noTokenReport = JSON.parse(noToken.stdout); } catch { noTokenReport = null; }
        check(
          "without SAJTMASKIN_GUEST_TOKEN the self-test takes the agent's own token from /proc",
          noTokenReport?.tokenSource === "agent-process" && noToken.status === 1 && !noToken.stdout.includes(token),
        );
      } else {
        check("without a token the self-test stops with a usage error", noToken.status === 2 && /no agent token/.test(noToken.stderr));
      }
    } catch (error) {
      failures += 1;
      console.error(`  FAIL  self-test section: ${error instanceof Error ? error.stack : error}\n${stLog.join("")}`);
    } finally {
      if (process.platform === "win32") spawn("taskkill", ["/pid", String(stAgent.pid), "/t", "/f"], { stdio: "ignore" });
      else stAgent.kill("SIGTERM");
    }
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
