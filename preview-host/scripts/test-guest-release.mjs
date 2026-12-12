/**
 * H22 guards: the guest image cannot become stale without it showing.
 *
 *   D1. The guest fingerprint comes from Git objects at a commit: same on any
 *       checkout, blind to dockerignored files, sensitive to content and mode.
 *   D2. The guest image bakes { sourceSha, fingerprint } and the agent's
 *       /health reports it (null without the file).
 *   D4. `npm run deploy` builds, smoke-tests and stages a new guest image
 *       before the host deploy when the image in use has another fingerprint.
 *       When the image in use has no known fingerprint it stops before
 *       anything is built unless --first-guest-image is given. It stops
 *       before the host on any guest failure, destroys the smoke machine also
 *       when it is interrupted, fails when the machine is left behind, never
 *       prints the smoke token and prints the rollback first.
 *   D5. `guest-status` tells OK, stale image, unknown and "the host cannot
 *       say yet" (a warning) apart, and retries /health.
 *   H27 D2/D5. The smoke test runs the image self-test; a host deploy that
 *       builds no guest image stops on a staged PREVIEW_GUEST_IMAGE unless
 *       --apply-staged-guest-image; Ctrl-C while staging or deploying says
 *       what is staged; --first-guest-image needs an answer from /health;
 *       the cleanup only touches this run's smoke machine.
 *
 * No Fly, no network: Fly, npm and /health are injected; Git runs against a
 * temporary repository with a local bare origin.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const {
  compileDockerignore, dirtyGuestInputs, fingerprintFromEntries, gitReader, isExcluded, readGuestTree,
} = require("./lib/guest-fingerprint.cjs");
const { SELFTEST_POLLS, checkGuestHealth, checkSelftestReport, readStagedGuestImage, smokeTestGuestImage } = require("./lib/guest-deploy.cjs");
const { main } = require("./deploy.cjs");
const { formatOutcome, guestStatus } = require("./guest-status.cjs");
const {
  describeGuestImage, fingerprintFromImageTag, guestImageTag, imageTagFromRef,
} = require("../src/guest-image.js");
const { readGuestRelease } = require("../guest/lib/release.js");
const agentModule = require("../guest/agent.js");

const hostDir = fileURLToPath(new URL("..", import.meta.url));
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "preview-guest-release-test-"));
const repoDir = path.join(tempDir, "repo");
const fixtureHost = path.join(repoDir, "preview-host");
const OLD_TAG = "sha-e66108eeb";

const write = (relativePath, content) => {
  const file = path.join(repoDir, ...relativePath.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};
const git = (...args) => execFileSync("git", args, { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const noHooks = `core.hooksPath=${path.join(tempDir, "no-hooks")}`;
const commit = (message) => {
  git("add", "preview-host");
  git("-c", "user.name=Guest Test", "-c", "user.email=guest-test@example.invalid", "-c", noHooks, "commit", "--quiet", "-m", message);
  return git("rev-parse", "HEAD");
};
const originDir = path.join(tempDir, "origin.git");
const publish = (...branches) => git("-c", noHooks, "push", "--quiet", "--force", originDir, ...branches.map((branch) => `HEAD:refs/heads/${branch}`));

try {
  // ---- Fixture: host + guest, committed and published to a local origin.
  write("preview-host/Dockerfile", "FROM node:24-alpine\n");
  write("preview-host/.dockerignore", "README.md\nnode_modules\n");
  write("preview-host/fly.toml", 'app = "local-test-app"\n');
  write("preview-host/src/server.js", "host source\n");
  write("preview-host/guest/Dockerfile", "FROM node:24-alpine\nCOPY agent.js ./\n");
  write("preview-host/guest/.dockerignore", "node_modules\nREADME.md\n*.tmp\n");
  write("preview-host/guest/fly.toml", 'app = "local-test-guests"\nprimary_region = "arn"\n');
  write("preview-host/guest/agent.js", "agent v1\n");
  write("preview-host/guest/lib/x.js", "lib v1\n");
  write("preview-host/guest/README.md", "guest notes v1\n");
  git("init", "--quiet");
  git("config", "core.autocrlf", "false");
  const sha1 = commit("fixture");
  execFileSync("git", ["init", "--bare", "--quiet", originDir], { stdio: "ignore" });
  git("remote", "add", "origin", originDir);
  const readGit = gitReader(repoDir);

  // ---- D1: fingerprint.
  const tree1 = readGuestTree(sha1, { readGit });
  assert.match(tree1.fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(tree1.sourceSha, sha1);
  assert.deepEqual(tree1.entries.map((entry) => entry.path), [".dockerignore", "Dockerfile", "agent.js", "fly.toml", "lib/x.js"],
    "D1: dockerignored files are not build content");
  assert.equal(readGuestTree("HEAD", { readGit }).fingerprint, tree1.fingerprint, "D1: any revision name resolves to the same commit");
  const ignoreText = "node_modules\nREADME.md\n*.tmp\n";
  const readmeEntry = { mode: "100644", type: "blob", hash: "1".repeat(40), path: "README.md" };
  assert.equal(fingerprintFromEntries([...tree1.entries].reverse(), ignoreText).fingerprint, tree1.fingerprint, "D1: entry order does not matter");
  assert.equal(fingerprintFromEntries([...tree1.entries, readmeEntry], ignoreText).fingerprint, tree1.fingerprint, "D1: an ignored entry does not count");
  assert.notEqual(fingerprintFromEntries([...tree1.entries, readmeEntry], "").fingerprint, tree1.fingerprint, "D1: without the ignore rule the file counts");
  assert.throws(() => fingerprintFromEntries(tree1.entries.filter((entry) => entry.path !== "Dockerfile"), ignoreText), /no Dockerfile/);

  // Working-copy line endings and edits never change the fingerprint of a commit.
  write("preview-host/guest/agent.js", "agent v1\r\n");
  assert.equal(readGuestTree(sha1, { readGit }).fingerprint, tree1.fingerprint, "D1: CRLF in the working copy does not change the fingerprint");
  assert.deepEqual(dirtyGuestInputs(tree1, { readGit }), ["agent.js"], "D1: an uncommitted build input is reported");
  assert.deepEqual(dirtyGuestInputs(tree1, { readGit: gitReader(fixtureHost) }), ["agent.js"], "D1: also when Git runs from preview-host/ (the deploy's cwd)");
  write("preview-host/guest/agent.js", "agent v1\n");
  write("preview-host/guest/README.md", "local note\n");
  write("preview-host/guest/scratch.tmp", "x");
  assert.deepEqual(dirtyGuestInputs(tree1, { readGit }), [], "D1: dockerignored local changes are not build inputs");
  write("preview-host/guest/lib/y.tmp", "x");
  assert.deepEqual(dirtyGuestInputs(tree1, { readGit }), ["lib/y.tmp"], "D1: .dockerignore patterns are anchored at the context root");
  fs.rmSync(path.join(fixtureHost, "guest/lib/y.tmp"));
  fs.rmSync(path.join(fixtureHost, "guest/scratch.tmp"));

  const sha2 = commit("guest readme only");
  assert.equal(readGuestTree(sha2, { readGit }).fingerprint, tree1.fingerprint, "D1: a README commit needs no new image");
  write("preview-host/guest/lib/x.js", "lib v2\n");
  const sha3 = commit("guest lib change");
  const fingerprint3 = readGuestTree(sha3, { readGit }).fingerprint;
  assert.notEqual(fingerprint3, tree1.fingerprint, "D1: a content change is a new image");
  // Both: `commit` runs `git add`, which on Linux (core.fileMode=true) takes
  // the mode from the working copy, and on Windows keeps the index's mode.
  fs.chmodSync(path.join(fixtureHost, "guest/agent.js"), 0o755);
  git("update-index", "--chmod=+x", "preview-host/guest/agent.js");
  const sha4 = commit("guest agent executable");
  assert.equal(readGuestTree(sha4, { readGit }).entries.find((entry) => entry.path === "agent.js").mode, "100755", "D1: the mode change is committed");
  const fingerprint4 = readGuestTree(sha4, { readGit }).fingerprint;
  assert.notEqual(fingerprint4, fingerprint3, "D1: a mode change is a new image");
  assert.throws(() => readGuestTree("no-such-branch", { readGit }), /Cannot resolve no-such-branch/);

  const rules = compileDockerignore("# comment\n\nnode_modules\n/README.md\n*.tmp\n!keep.tmp\n**/*.log\ndocs/\n");
  for (const excluded of ["README.md", "node_modules", "node_modules/a/b.js", "a.tmp", "x.log", "lib/deep/x.log", "docs/a.md"]) {
    assert.equal(isExcluded(rules, excluded), true, `D1: ${excluded} is dockerignored`);
  }
  for (const included of ["lib/README.md", "keep.tmp", "lib/a.tmp", "agent.js", "docsy.md"]) {
    assert.equal(isExcluded(rules, included), false, `D1: ${included} is build content`);
  }
  for (const unsupported of ["[ab].js", "../outside", "a/./b", "a\\b"]) {
    assert.throws(() => compileDockerignore(unsupported), /Unsupported \.dockerignore pattern/, `D1: ${unsupported} fails closed`);
  }
  const realTree = readGuestTree("HEAD", { readGit: gitReader(hostDir) });
  assert.ok(realTree.entries.some((entry) => entry.path === "agent.js") && !realTree.entries.some((entry) => entry.path === "README.md"),
    "D1: the real guest .dockerignore is supported");

  // ---- Tag format (host side).
  const tag4 = guestImageTag(fingerprint4, sha4);
  assert.equal(tag4, `g${fingerprint4.slice(0, 12)}-${sha4.slice(0, 9)}`);
  assert.throws(() => guestImageTag("abc", sha4), /64-hex guest fingerprint/);
  assert.equal(fingerprintFromImageTag(tag4), fingerprint4.slice(0, 12));
  for (const old of [OLD_TAG, "deployment-01JABCDEF", "latest", null]) assert.equal(fingerprintFromImageTag(old), null);
  assert.equal(imageTagFromRef(`registry.fly.io/guests:${tag4}`), tag4);
  assert.equal(imageTagFromRef(`registry.fly.io/guests:${tag4}@sha256:${"0".repeat(64)}`), tag4);
  assert.equal(imageTagFromRef(`registry.fly.io/guests@sha256:${"0".repeat(64)}`), null);
  assert.equal(imageTagFromRef("localhost:5000/guests"), null, "a registry port is not a tag");
  assert.equal(imageTagFromRef(""), null);
  assert.deepEqual(describeGuestImage(`registry.fly.io/guests:${tag4}`, fingerprint4),
    { imageTag: tag4, fingerprint: fingerprint4.slice(0, 12), expectedFingerprint: fingerprint4.slice(0, 12), current: true });
  assert.equal(describeGuestImage(`registry.fly.io/guests:${tag4}`, null).current, null);

  // ---- D2: the image's baked identity and the agent's /health.
  const writeCli = (args) => spawnSync(process.execPath, [path.join(hostDir, "guest/scripts/write-guest-release.cjs"), ...args], { cwd: tempDir, encoding: "utf8" });
  const releaseFile = path.join(tempDir, "baked", "guest-release.json");
  fs.mkdirSync(path.dirname(releaseFile));
  assert.equal(writeCli([]).status, 1, "D2: a guest build without build args fails");
  assert.equal(writeCli([sha4, "", releaseFile]).status, 1, "D2: a guest build without the fingerprint fails");
  assert.equal(writeCli([sha4, fingerprint4.toUpperCase(), releaseFile]).status, 1);
  assert.ok(!fs.existsSync(releaseFile) && !fs.existsSync(path.join(tempDir, "guest-release.json")));
  assert.equal(writeCli([sha4, fingerprint4, releaseFile]).status, 0);
  assert.deepEqual(readGuestRelease(releaseFile), { sourceSha: sha4, fingerprint: fingerprint4 });
  assert.equal(readGuestRelease(path.join(tempDir, "missing.json")), null);
  assert.equal(agentModule.loadConfig({}).releaseFile, path.join(hostDir, "guest", "guest-release.json"),
    "D2: the agent reads the identity next to itself, never from the environment");

  const agentToken = "agent-release-token-0123456789";
  const agentHealth = async (file) => {
    const config = {
      ...agentModule.loadConfig({
        SAJTMASKIN_GUEST_TOKEN: agentToken,
        SAJTMASKIN_GUEST_CHAT_ID: "chat-release",
        SAJTMASKIN_GUEST_ROOT: path.join(tempDir, "agent-root"),
        SAJTMASKIN_GUEST_WARM_DIR: path.join(tempDir, "no-warm"),
      }),
      releaseFile: file,
    };
    const { server } = agentModule.createAgent(config);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const authed = await fetch(`${base}/health`, { headers: { "x-sajtmaskin-guest-token": agentToken } });
      const anonymous = await fetch(`${base}/health`);
      return { status: authed.status, body: await authed.json(), anonymous: anonymous.status };
    } finally {
      server.close();
      server.closeAllConnections();
    }
  };
  const baked = await agentHealth(releaseFile);
  assert.equal(baked.status, 200);
  assert.deepEqual(baked.body.release, { sourceSha: sha4, fingerprint: fingerprint4 }, "D2: agent /health reports the baked identity");
  assert.equal(baked.anonymous, 401, "D2: /health still needs the guest token");
  assert.equal((await agentHealth(path.join(tempDir, "missing.json"))).body.release, null, "D2: no file means release null");
  fs.writeFileSync(path.join(tempDir, "broken.json"), JSON.stringify({ schemaVersion: 1, sourceSha: sha4, fingerprint: "secret" }));
  assert.equal((await agentHealth(path.join(tempDir, "broken.json"))).body.release, null, "D2: an invalid file means release null");

  // ---- D5: guest-status.
  publish("master", "preview");
  write("preview-host/guest/agent.js", "agent v2\n");
  const sha5 = commit("guest change on preview only");
  publish("preview");
  const fingerprint5 = readGuestTree(sha5, { readGit }).fingerprint;
  const masterShort = fingerprint4.slice(0, 12);
  const previewShort = fingerprint5.slice(0, 12);
  const healthWith = (guest) => async (url) => {
    assert.equal(url, "https://local-test-app.fly.dev/health", "D5: the health URL comes from preview-host/fly.toml");
    return { ok: true, release: { sourceSha: sha4 }, ...(guest === undefined ? {} : { guest }) };
  };
  const guestField = (imageTag, fingerprint) => ({ imageTag, fingerprint, expectedFingerprint: null, current: null });
  let statusSleeps = 0;
  const status = (getHealth, options = {}) => guestStatus({ hostDir: fixtureHost, getHealth, sleep: async () => { statusSleeps += 1; }, ...options });

  let outcome = await status(healthWith(guestField(`g${previewShort}-${sha5.slice(0, 9)}`, previewShort)));
  assert.equal(outcome.exitCode, 0, outcome.message);
  assert.match(outcome.message, /^OK: .*matchar origin\/preview/, "D5: the real fetch reads the advanced preview");
  outcome = await status(healthWith(guestField(`g${masterShort}-${sha4.slice(0, 9)}`, masterShort)), { fetch: false });
  assert.equal(outcome.exitCode, 0);
  assert.match(outcome.message, /matchar origin\/master/);
  outcome = await status(healthWith(guestField(`g${"e".repeat(12)}-${"1".repeat(9)}`, "e".repeat(12))), { fetch: false });
  assert.equal(outcome.exitCode, 1, "D5: an image that matches neither branch is stale");
  assert.match(outcome.message, /matchar varken origin\/master .* eller origin\/preview .*Kör npm --prefix preview-host run deploy/);
  outcome = await status(healthWith(guestField(OLD_TAG, null)), { fetch: false });
  assert.equal(outcome.exitCode, 1, "D5: an image without a fingerprint predates H22 and needs the deploy");
  assert.match(outcome.message, /sha-e66108eeb\) saknar fingeravtryck .*Kör npm --prefix preview-host run deploy -- --first-guest-image .*när H27 är mergad/);
  let healthReads = 0;
  const unreachable = async () => { healthReads += 1; throw new Error("getaddrinfo ENOTFOUND"); };
  const unknownOutcomes = [
    await status(unreachable, { fetch: false }),
    await status(healthWith(guestField(null, null)), { fetch: false }),
    await status(healthWith(guestField(OLD_TAG, null)), { runGit: () => ({ status: 128 }) }),
    await status(healthWith(guestField(OLD_TAG, null)), { fetch: false, readGit: () => { throw new Error("git broke"); } }),
  ];
  for (const unknown of unknownOutcomes) {
    assert.equal(unknown.exitCode, 2, `D5: unknown, not stale: ${unknown.message}`);
    assert.equal(unknown.outcome, "unknown");
    assert.doesNotMatch(unknown.message, /matchar varken|saknar fingeravtryck/, "D5: never reported as an old image");
  }
  assert.match(unknownOutcomes[0].message, /Kunde inte läsa .* efter 3 försök \(getaddrinfo ENOTFOUND\)/);
  assert.deepEqual([healthReads, statusSleeps], [3, 2], "D5: an unreachable /health is read three times before the job turns red");
  assert.match(unknownOutcomes[1].message, /ingen gästavbild/);
  assert.match(unknownOutcomes[2].message, /Kunde inte hämta origin\/master och origin\/preview/);
  // One dropped answer is not an alarm.
  healthReads = 0;
  statusSleeps = 0;
  const currentPreview = healthWith(guestField(`g${previewShort}-${sha5.slice(0, 9)}`, previewShort));
  outcome = await status(async (url) => { healthReads += 1; if (healthReads < 3) throw new Error("HTTP 503"); return currentPreview(url); }, { fetch: false });
  assert.deepEqual([outcome.exitCode, outcome.outcome, healthReads, statusSleeps], [0, "ok", 3, 2], "D5: /health is retried after a network error");
  // A host from before H22 cannot say which image it runs. Nobody can act on
  // that before the first deploy, so it is a warning (exit 0), not a daily red.
  outcome = await status(healthWith(undefined), { fetch: false });
  assert.deepEqual([outcome.exitCode, outcome.outcome], [0, "pending"], "D5: a host without the guest field is a warning, not a failure");
  assert.match(outcome.message, /saknar fältet guest.*före H22.*inte skarpt än.*npm --prefix preview-host run deploy.*varning, inte ett fel/);
  assert.doesNotMatch(outcome.message, /^OK|matchar/, "D5: never reported as a current image");
  assert.deepEqual(formatOutcome(outcome, { inActions: true }), { stream: "warn", text: `::warning title=Gästavbild::${outcome.message}` },
    "D5: GitHub Actions shows it as a warning annotation");
  assert.equal(formatOutcome(outcome, { inActions: false }).text, `VARNING: ${outcome.message}`);
  assert.deepEqual(formatOutcome(unknownOutcomes[0], { inActions: true }), { stream: "error", text: `::error title=Gästavbild::${unknownOutcomes[0].message}` });
  assert.deepEqual(formatOutcome({ exitCode: 0, outcome: "ok", message: "OK: x" }, { inActions: true }), { stream: "log", text: "OK: x" });

  // ---- D4: deploy with the guest step (HEAD = sha5, in origin/preview).
  const tag5 = guestImageTag(fingerprint5, sha5);
  const imageRef5 = `registry.fly.io/local-test-guests:${tag5}`;
  const currentAfterDeploy = { imageTag: tag5, fingerprint: previewShort, expectedFingerprint: previewShort, current: true };
  const oldGuest = guestField(OLD_TAG, null);
  // An image this command built earlier, from other guest content.
  const otherTag = `g${"e".repeat(12)}-${"1".repeat(9)}`;
  const otherGuest = { imageTag: otherTag, fingerprint: "e".repeat(12), expectedFingerprint: "e".repeat(12), current: true };
  const FIRST = ["--first-guest-image"];
  // H27: /health, then the image self-test is started and its result file read (once when it is already done).
  const smokeCalls = ["machine run", "machines list", "machine wait", "machine exec", "machine exec", "machine exec", "machine destroy", "machines list"];
  const selftestSteps = ["preflight", "write", "seed", "dev-start", "first-page", "add-package", "page-after-add", "second-workspace", "cleanup"];
  const stepMs = { seed: 12, "first-page": 17_000, "add-package": 9_000 };
  const stepDetail = {
    seed: { method: "in-place", mode: "exact" },
    "second-workspace": {
      link: {
        method: "link", stable: true, installRefused: "command_not_allowed", buildInfoInLive: [],
        typecheck: { skipped: false, passExitCode: 0, failExitCode: 2, passMs: 3_100, failMs: 2_900, buildInfoInVerify: true },
      },
    },
  };
  const passingSelftest = () => ({
    selftest: "sajtmaskin-preview-guest-selftest", ok: true, running: false, exitCode: 0, error: null,
    limits: { maxSeedMs: 20_000 }, package: "three", totalMs: 61_234, skipped: [],
    steps: selftestSteps.map((step) => ({ step, ok: true, ms: stepMs[step] ?? 100, ...(stepDetail[step] ? { detail: structuredClone(stepDetail[step]) } : {}) })),
  });

  // `fly secrets list --json` as flyctl prints it (internal/command/secrets/list.go).
  const secretsListed = (guestStatus) => ({
    status: 0,
    stdout: `${JSON.stringify([
      { name: "DATABASE_URL", digest: "0a1b2c3d4e5f6a7b", status: "Deployed" },
      ...(guestStatus === undefined ? [] : [{ name: "PREVIEW_GUEST_IMAGE", digest: "1b2c3d4e5f6a7b8c", ...(guestStatus === null ? {} : { status: guestStatus }) }]),
    ], null, 2)}\n`,
  });
  function makeFly({ live = { release: { sourceSha: sha4 }, guest: oldGuest }, after, fail = {}, during = {}, execHealth, selftestLaunch, selftestReport, npmStatus = 0, otherMachines = [], secrets = () => secretsListed("Deployed") } = {}) {
    const state = {
      calls: [], events: [], logs: [], warnings: [], npm: [], sleeps: 0, token: null, name: null, deployed: false, build: null,
      destroyed: [], smokeCwds: new Set(), signals: new EventEmitter(), listenersDuringRun: null,
      selftestLaunches: [], selftestOut: null, selftestReads: 0, listenersAt: {},
    };
    const afterHealth = after ?? { release: { sourceSha: sha5 }, guest: currentAfterDeploy };
    const keyOf = (args) => (args[0] === "deploy" ? (args.includes("--build-only") ? "build" : "host") : `${args[0]} ${args[1]}`);
    state.runFly = (executable, args, options = {}) => {
      assert.equal(executable, "local-test-fly");
      const key = keyOf(args);
      state.calls.push(key);
      state.events.push(`fly:${key}`);
      if (key.startsWith("machine")) {
        state.smokeCwds.add(options.cwd);
        assert.ok(options.cwd && fs.existsSync(options.cwd) && fs.readdirSync(options.cwd).length === 0,
          `D4(c): ${key} runs in an empty directory, never where a fly.toml lies`);
      }
      state.listenersAt[key] = state.signals.listenerCount("SIGINT");
      during[key]?.(state, args);
      if (fail[key]) return fail[key](state, args);
      switch (key) {
        case "build":
          state.build = {
            args,
            cwd: options.cwd,
            agent: fs.readFileSync(path.join(options.cwd, "agent.js"), "utf8"),
            readme: fs.existsSync(path.join(options.cwd, "README.md")),
          };
          return { status: 0 };
        case "machine run":
          state.runArgs = args;
          state.listenersDuringRun = state.signals.listenerCount("SIGINT");
          state.token = args.find((arg) => arg.startsWith("SAJTMASKIN_GUEST_TOKEN=")).slice("SAJTMASKIN_GUEST_TOKEN=".length);
          state.name = args[args.indexOf("--name") + 1];
          return { status: 0, stdout: `config env SAJTMASKIN_GUEST_TOKEN=${state.token}\n`, stderr: "" };
        case "machines list":
          return {
            status: 0,
            stdout: JSON.stringify([
              { id: "other1", name: "guest-chat", state: "started", config: { metadata: { sajtmaskin_role: "preview-guest" } } },
              ...otherMachines,
              ...(state.name && !state.destroyed.includes("smoke1") ? [{ id: "smoke1", name: state.name, state: "started" }] : []),
            ]),
          };
        case "machine wait":
          return { status: 0, stdout: "" };
        case "machine exec": {
          assert.equal(args[2], "smoke1");
          const command = args.at(-1);
          if (command.includes("/health")) {
            assert.ok(command.includes(`x-sajtmaskin-guest-token:${state.token}`), "D4: the exec sends the smoke token header");
            const health = execHealth
              ? execHealth(state)
              : { ok: true, chatId: state.name, release: { sourceSha: sha5, fingerprint: fingerprint5 }, warm: { fingerprint: "w".repeat(64), cache: { failed: 0 } } };
            return { status: 0, stdout: `${JSON.stringify(health)}\n` };
          }
          if (command.includes("selftest.cjs")) {
            state.selftestLaunches.push(command);
            state.selftestOut = command.match(/--out (\S+)/)?.[1] ?? null;
            if (selftestLaunch) return selftestLaunch(state);
            return { status: 0, stdout: `${JSON.stringify({ selftest: "sajtmaskin-preview-guest-selftest", detached: true, pid: 42, out: state.selftestOut })}\n` };
          }
          if (command.startsWith("cat ")) {
            assert.equal(command, `cat ${state.selftestOut}`, "H27 D2: the result file the self-test was started with is read");
            state.selftestReads += 1;
            const report = selftestReport ? selftestReport(state) : passingSelftest();
            return { status: 0, stdout: `${JSON.stringify(report, null, 2)}\n` };
          }
          throw new Error(`unexpected exec ${command}`);
        }
        case "machine destroy":
          state.destroyed.push(args[2]);
          return { status: 0 };
        case "secrets set":
          state.stageArgs = args;
          return { status: 0 };
        case "secrets list":
          state.secretsListArgs = args;
          return secrets(state);
        case "host":
          state.hostArgs = args;
          state.deployed = true;
          return { status: 0 };
        default:
          throw new Error(`unexpected fly call ${args.join(" ")}`);
      }
    };
    state.runNpm = (args, options) => {
      state.npm.push({ args, cwd: options.cwd });
      state.events.push("npm");
      return { status: npmStatus };
    };
    state.getHealth = async () => {
      state.events.push("health");
      if (live instanceof Error && !state.deployed) throw live;
      return state.deployed ? afterHealth : live;
    };
    state.deps = (extra = {}) => ({
      hostDir: fixtureHost,
      findExecutable: () => "local-test-fly",
      runFly: state.runFly,
      runNpm: state.runNpm,
      getHealth: state.getHealth,
      sleep: async () => { state.sleeps += 1; },
      signals: state.signals,
      log: (line) => { state.logs.push(line); state.events.push(`log:${line}`); },
      warn: (line) => { state.warnings.push(line); state.events.push(`warn:${line}`); },
      ...extra,
    });
    state.printed = () => [...state.logs, ...state.warnings].join("\n");
    state.untouched = () => !state.calls.includes("secrets set") && !state.calls.includes("host");
    return state;
  }
  const failed = async (promise) => {
    const error = await promise.then(() => null, (caught) => caught);
    assert.ok(error instanceof Error, "the deploy must stop with an error");
    return error;
  };
  const noFlyLookup = { findExecutable: () => { throw new Error("must not look for Fly"); } };

  // ---- The first switch of guest image is never a side effect of a host deploy.
  // The image in use has no known fingerprint in four ways; each one stops an
  // ordinary deploy before anything is built, set or deployed.
  const unknownLive = [
    [{ release: { sourceSha: sha4 } }, /the live host does not report guest \(it predates H22\)/],
    [{ release: { sourceSha: sha4 }, guest: oldGuest }, /the tag sha-e66108eeb carries no fingerprint/],
    [{ release: { sourceSha: sha4 }, guest: guestField(null, null) }, /the live host reports no guest image/],
    [new Error("HTTP 503"), /health request failed: HTTP 503.*run the command again first/s],
  ];
  let fly;
  for (const [live, reason] of unknownLive) {
    fly = makeFly({ live });
    const refusal = await failed(main([], fly.deps(noFlyLookup)));
    assert.match(refusal.message, /^Deploy stopped\. Nothing was built, pushed, set or deployed\./);
    assert.match(refusal.message, reason);
    assert.match(refusal.message, /That first switch is never automatic/);
    assert.match(refusal.message, /check that H27 .* is in the commit you deploy/);
    assert.match(refusal.message, /npm --prefix preview-host run deploy -- --host-only/);
    assert.match(refusal.message, /npm --prefix preview-host run deploy -- --first-guest-image/);
    assert.deepEqual([fly.calls, fly.npm], [[], []], "D4: an unknown image in use stops before the warm check, the build and the host");
    assert.ok(fly.logs.some((line) => line.startsWith("Guest step: blocked without --first-guest-image")));
  }
  // --plan says the same and shows the steps the flag would run, without failing.
  fly = makeFly();
  await main(["--plan"], fly.deps(noFlyLookup));
  assert.deepEqual([fly.calls, fly.npm], [[], []]);
  let planText = fly.logs.join("\n");
  assert.match(planText, /Guest step: blocked without --first-guest-image \(the image in use is unknown: the tag sha-e66108eeb carries no fingerprint/);
  assert.match(planText, /Plan: the deploy would stop here, before anything is built, pushed, set or deployed\./);
  assert.match(planText, /check that H27 .*--first-guest-image/);
  assert.match(planText, /With --first-guest-image the steps would be:\n {2}1\. npm run preview-warm:check/);
  assert.ok(fly.logs.at(-1).startsWith("--plan: nothing was built"));
  // The flag is refused once the image in use carries a fingerprint, so it cannot become a habit.
  fly = makeFly({ live: { release: { sourceSha: sha4 }, guest: otherGuest } });
  assert.match((await failed(main(FIRST, fly.deps(noFlyLookup)))).message, /--first-guest-image is only for a host whose guest image has no fingerprint.*run the deploy without the flag/);
  assert.deepEqual([fly.calls, fly.npm], [[], []]);
  for (const guestFlag of ["--first-guest-image", "--guest-no-cache"]) {
    await assert.rejects(main(["--host-only", guestFlag], makeFly().deps(noFlyLookup)), /--host-only skips the guest step/);
  }

  // Happy path, first image: unknown fingerprint in use + the flag -> guest step, then host.
  fly = makeFly();
  await main(FIRST, fly.deps());
  assert.deepEqual(fly.calls, ["build", ...smokeCalls, "secrets set", "host"], "D4: build, smoke, stage, host deploy, in that order");
  assert.deepEqual(fly.npm.map((call) => call.args), [["run", "preview-warm:check"]], "D4(a): the warm check runs first");
  assert.equal(fs.realpathSync(fly.npm[0].cwd), fs.realpathSync(repoDir), "D4(a): in the repo root");
  assert.ok(fly.events.indexOf("npm") < fly.events.indexOf("fly:build"));
  const buildArgs = fly.build.args;
  assert.deepEqual(buildArgs.slice(0, 6), ["deploy", "--build-only", "--push", "--remote-only", "--config", "fly.toml"]);
  assert.ok(!buildArgs.includes("--no-cache"), "D4(b): the build cache is used unless --guest-no-cache");
  assert.equal(buildArgs[buildArgs.indexOf("--image-label") + 1], tag5, "D2: tag g<fingerprint12>-<sha9>");
  assert.ok(buildArgs.includes(`GUEST_SOURCE_SHA=${sha5}`) && buildArgs.includes(`GUEST_FINGERPRINT=${fingerprint5}`), "D2: identity as build args");
  assert.equal(fly.build.agent, "agent v2\n", "D4(b): the build context is the commit's guest files");
  assert.equal(fly.build.readme, false, "D4(b): dockerignored files are not uploaded");
  assert.ok(!fs.existsSync(fly.build.cwd), "D4(b): the guest build context is removed");
  assert.equal(fly.runArgs[2], imageRef5, "D4(c): the smoke machine runs the pushed image");
  assert.ok(fly.runArgs.includes("local-test-guests") && fly.runArgs.includes("--detach") && fly.runArgs.join(" ").includes("--restart no"));
  assert.ok(fly.runArgs.includes("--rm"), "D4(c): Fly removes the machine itself if it ever exits");
  assert.equal(fly.runArgs[fly.runArgs.indexOf("--metadata") + 1], "sajtmaskin_role=smoke-test",
    "D4(c): marked as a smoke machine, with a role the host's guest sweep does not manage");
  assert.ok(fly.token.length >= 32, "D4(c): a random smoke token");
  assert.deepEqual(fly.destroyed, ["smoke1"], "D4(c): the smoke machine is destroyed");
  assert.equal(fly.smokeCwds.size, 1, "D4(c): every smoke call runs in the same temporary directory");
  const [smokeCwd] = fly.smokeCwds;
  assert.ok(!fs.existsSync(smokeCwd) && path.resolve(smokeCwd) !== path.resolve(fixtureHost), "D4(c): which is not preview-host/ and is removed afterwards");
  const manualDestroy = "fly machine destroy smoke1 -a local-test-guests --force";
  const startedLine = fly.events.indexOf(`log:Smoke machine smoke1 is running. If this command is killed, destroy it by hand: ${manualDestroy}`);
  assert.ok(startedLine > fly.events.indexOf("fly:machines list") && startedLine < fly.events.indexOf("fly:machine wait"),
    "D4(c): the exact destroy command is printed as soon as the machine exists");
  assert.equal(fly.listenersDuringRun, 1, "D4(c): interrupt handlers are installed while the machine can exist");
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
    assert.equal(fly.signals.listenerCount(signal), 0, `D4(c): the ${signal} handler is removed after the smoke test`);
  }
  assert.deepEqual(fly.stageArgs, ["secrets", "set", "--stage", "-a", "local-test-app", `PREVIEW_GUEST_IMAGE=${imageRef5}`], "D4(d)");
  assert.ok(fly.hostArgs.includes(`PREVIEW_HOST_BUILD_SHA=${sha5}`) && fly.hostArgs.includes(`PREVIEW_HOST_GUEST_FINGERPRINT=${fingerprint5}`), "D4(e)");
  const previousLine = fly.events.findIndex((event) => event === `log:Previous guest image: registry.fly.io/local-test-guests:${OLD_TAG}`);
  const rollbackLine = fly.events.findIndex((event) => event.startsWith("log:Rollback if needed:") &&
    event.includes(`fly secrets set --stage -a local-test-app PREVIEW_GUEST_IMAGE=registry.fly.io/local-test-guests:${OLD_TAG}`) &&
    event.includes("npm --prefix preview-host run deploy -- --host-only --apply-staged-guest-image"));
  assert.ok(previousLine >= 0 && rollbackLine >= 0, "D4: the old tag and the exact rollback (staged on purpose) are printed");
  assert.deepEqual([fly.listenersAt["machine run"], fly.listenersAt["secrets set"], fly.listenersAt.host], [1, 1, 1],
    "D5 P3: one interrupt handler during the smoke test (its own) and while staging and deploying the host (the deploy's)");
  assert.ok(rollbackLine < fly.events.indexOf("fly:secrets set"), "D4: before the host is pointed at the new image");
  assert.ok(fly.logs.includes(`Verified: guest.current is true (${tag5}).`), "D4(f)");
  assert.ok(!fly.printed().includes(fly.token), "D4: the smoke token is never printed");
  // H27 D2: the image self-test runs in the smoke machine, once, and the smoke test says how long the seed took.
  assert.equal(fly.selftestLaunches.length, 1, "H27 D2: the self-test is started once");
  assert.equal(
    fly.selftestLaunches[0],
    `/usr/bin/env SAJTMASKIN_GUEST_TOKEN=${fly.token} /usr/local/bin/node /opt/sajtmaskin-guest/scripts/selftest.cjs --detach --out ${fly.selftestOut} --max-seed-ms 20000`,
    "H27 D2: started detached with the smoke token, a result file and the 20 s seed limit",
  );
  assert.match(fly.selftestOut, /^\/tmp\/sajtmaskin-selftest-[a-f0-9]{8}\.json$/);
  assert.ok(fly.logs.includes("Smoke test passed: seed in-place 0.0 s (limit 20.0 s), first page 17.0 s, three added in 9.0 s, linked typecheck 3.1 s, total 61.2 s."),
    `H27 D2: the smoke test reports the seed time (${fly.logs.filter((line) => line.startsWith("Smoke test")).join(" | ")})`);
  assert.ok(fly.events.indexOf("log:Smoke test passed: seed in-place 0.0 s (limit 20.0 s), first page 17.0 s, three added in 9.0 s, linked typecheck 3.1 s, total 61.2 s.") < fly.events.indexOf("fly:machine destroy"));

  // H27 D2, the smoke test alone (no Git work per case): the same fake Fly.
  const smokeBuild = { app: "local-test-guests", region: "arn", imageRef: imageRef5, sourceSha: sha5, fingerprint: fingerprint5, shortFingerprint: previewShort };
  const smokeOnly = (state, extra = {}) => smokeTestGuestImage({
    build: smokeBuild, fly: "local-test-fly", runFly: state.runFly, signals: state.signals,
    sleep: async () => { state.sleeps += 1; },
    log: (line) => { state.logs.push(line); state.events.push(`log:${line}`); },
    warn: (line) => { state.warnings.push(line); state.events.push(`warn:${line}`); },
    ...extra,
  });
  // A self-test that is still running is read again, 5 s apart.
  fly = makeFly({ selftestReport: (state) => (state.selftestReads < 3 ? { selftest: "x", ok: null, running: true } : passingSelftest()) });
  await smokeOnly(fly);
  assert.deepEqual([fly.selftestReads, fly.sleeps, fly.destroyed], [3, 3, ["smoke1"]], "H27 D2: polled until finished");
  // ... a failed self-test stops the deploy before anything is staged, with the step and its error, token redacted.
  const failingSelftest = (state) => ({
    ...passingSelftest(), ok: false, exitCode: 1, totalMs: 170_400,
    error: `seed: seed took 169000 ms, limit 20000 ms (token ${state.token})`,
    steps: [{ step: "preflight", ok: true, ms: 40 }, { step: "write", ok: true, ms: 30 }, { step: "seed", ok: false, ms: 169_000, error: "seed took 169000 ms, limit 20000 ms" }],
  });
  fly = makeFly({ selftestReport: failingSelftest });
  const selftestFailure = await failed(main(FIRST, fly.deps()));
  assert.match(selftestFailure.message, /^Guest smoke test failed for .*: the self-test failed at seed: seed: seed took 169000 ms, limit 20000 ms \(token <redacted>\) \(seed \? 169\.0 s \(limit 20\.0 s\), total 170\.4 s\)\. Nothing was staged and the host is unchanged\.$/);
  assert.ok(!fly.printed().includes(fly.token) && !selftestFailure.message.includes(fly.token));
  assert.deepEqual([fly.destroyed, fly.untouched()], [["smoke1"], true], "H27 D2: destroyed, host untouched after a failed self-test");
  // ... a report that says ok without an in-place seed within the limit does not pass either.
  fly = makeFly({ selftestReport: () => {
    const report = passingSelftest();
    report.steps.find((entry) => entry.step === "seed").detail.method = "hardlink";
    return report;
  } });
  assert.match((await failed(smokeOnly(fly))).message, /the seed was hardlink in 0\.0 s, expected in-place within 20\.0 s/);
  assert.deepEqual(fly.destroyed, ["smoke1"]);
  fly = makeFly({ selftestReport: () => ({ ...passingSelftest(), steps: passingSelftest().steps.filter((entry) => entry.step !== "first-page") }) });
  assert.match((await failed(smokeOnly(fly))).message, /the self-test reports ok without passing first-page/);
  // ... a start that fails is not retried (a second start would find the baseline used up).
  fly = makeFly({ selftestLaunch: () => ({ status: 1, stderr: "Error: 408 timeout\n" }) });
  assert.match((await failed(smokeOnly(fly))).message, /the image self-test did not start \(Error: 408 timeout\)/);
  assert.deepEqual([fly.selftestLaunches.length, fly.selftestReads, fly.destroyed], [1, 0, ["smoke1"]]);
  fly = makeFly({ selftestLaunch: () => ({ status: 0, stdout: "Exit code: 127\n", stderr: "env: can't execute 'node': No such file or directory\n" }) });
  assert.match((await failed(smokeOnly(fly))).message, /the image self-test did not start \(the answer was not the detached launch: env: can't execute 'node'/);
  // ... one that never finishes fails after the last read.
  fly = makeFly({ selftestReport: () => ({ selftest: "x", ok: null, running: true }) });
  assert.match((await failed(smokeOnly(fly))).message, new RegExp(`the image self-test did not finish within ${SELFTEST_POLLS} reads 5\\.0 s apart \\(last: still running\\)`));
  assert.deepEqual([fly.selftestReads, fly.destroyed], [SELFTEST_POLLS, ["smoke1"]]);
  // ... an unreadable result file is read again until the last read, and says what Fly printed.
  fly = makeFly({ selftestReport: () => "cat: can't open" });
  assert.match((await failed(smokeOnly(fly))).message, /did not finish within \d+ reads .*\(last: .*cat: can't open/);
  // ... and Ctrl-C while waiting for it destroys the machine.
  fly = makeFly();
  const selftestInterrupt = await failed(smokeOnly(fly, { sleep: async () => { fly.signals.emit("SIGINT"); } }));
  assert.equal(selftestInterrupt.message, "Guest smoke test interrupted by SIGINT. No smoke machine is left. Nothing was staged and the host is unchanged.");
  assert.deepEqual(fly.calls, ["machine run", "machines list", "machine wait", "machine exec", "machine exec", "machine destroy", "machines list"],
    "H27 D2: no read after the interrupt, only the cleanup");

  // Once the image in use carries a fingerprint, a different one is replaced without any flag.
  fly = makeFly({ live: { release: { sourceSha: sha4 }, guest: otherGuest } });
  await main([], fly.deps());
  assert.deepEqual(fly.calls, ["build", ...smokeCalls, "secrets set", "host"], "D4: a fingerprinted image in use is replaced automatically");
  assert.ok(fly.logs.includes(`Guest step: needed (the image in use has fingerprint ${"e".repeat(12)}, this source ${previewShort}).`));
  assert.ok(fly.logs.includes(`Previous guest image: registry.fly.io/local-test-guests:${otherTag}`));

  // (a) A failed warm check stops everything.
  fly = makeFly({ npmStatus: 1 });
  await assert.rejects(main(FIRST, fly.deps()), /preview-warm:check failed.*host is unchanged/);
  assert.deepEqual(fly.calls, [], "D4(a): no Fly call after a failed warm check");

  // (b) A failed build stops before any machine or the host.
  fly = makeFly({ fail: { build: () => ({ status: 1 }) } });
  await assert.rejects(main(FIRST, fly.deps()), /Guest image build failed.*host is unchanged/);
  assert.deepEqual(fly.calls, ["build"]);
  // --guest-no-cache: the way out when Fly's build cache holds a layer from a failed download.
  fly = makeFly();
  await main([...FIRST, "--guest-no-cache"], fly.deps());
  assert.ok(fly.build.args.includes("--no-cache") && fly.build.args.indexOf("--no-cache") < fly.build.args.indexOf("--image-label"));
  assert.ok(!fly.hostArgs.includes("--no-cache"), "D4: only the guest build skips the cache");
  fly = makeFly({ live: { release: { sourceSha: sha4 }, guest: { imageTag: tag5, fingerprint: previewShort, expectedFingerprint: masterShort, current: false } } });
  await main(["--guest-no-cache"], fly.deps());
  assert.ok(fly.warnings.some((line) => line.startsWith("--guest-no-cache has no effect")));

  // (c) Wrong image identity, missing warm layer, failed cache, no answer: the
  // machine is destroyed and the host is not touched.
  const smokeFailures = [
    [{ ok: true, release: { sourceSha: sha5, fingerprint: "0".repeat(64) }, warm: { fingerprint: "w", cache: { failed: 0 } } }, /release\.fingerprint is 0{64}, expected/],
    [{ ok: true, release: null, warm: null }, /release\.sourceSha is missing.*warm\.fingerprint is missing.*warm\.cache\.failed is missing/],
    [{ ok: true, release: { sourceSha: sha5, fingerprint: fingerprint5 }, warm: { fingerprint: "w", cache: { failed: 2 } } }, /warm\.cache\.failed is 2, expected 0 \(.*run the deploy again with --guest-no-cache.*--host-only\)/],
  ];
  for (const [health, pattern] of smokeFailures) {
    fly = makeFly({ execHealth: (state) => ({ chatId: state.name, ...health }) });
    await assert.rejects(main(FIRST, fly.deps()), (error) => pattern.test(error.message) && /Guest smoke test failed .*host is unchanged/.test(error.message));
    assert.deepEqual(fly.destroyed, ["smoke1"], "D4(c): destroyed after a failed check");
    assert.ok(fly.untouched(), "D4(c): the host is not touched");
  }
  fly = makeFly({ fail: { "machine exec": (state) => ({ status: 1, stderr: `Error: 408 timeout for ${state.token}\n` }) } });
  let failure = await failed(main(FIRST, fly.deps()));
  assert.match(failure.message, /the agent did not answer \/health \(Error: 408 timeout for <redacted>\)/);
  assert.ok(!failure.message.includes(fly.token) && !fly.printed().includes(fly.token), "D4: the token is redacted from Fly output");
  assert.equal(fly.calls.filter((call) => call === "machine exec").length, 10);
  assert.equal(fly.sleeps, 9);
  assert.deepEqual(fly.destroyed, ["smoke1"]);
  // `fly machine exec` exits 0 when wget fails in the machine: not an answer, and the error says what was printed.
  fly = makeFly({ fail: { "machine exec": () => ({ status: 0, stdout: "Exit code: 1\n", stderr: "wget: server returned error: HTTP/1.1 401 Unauthorized\n" }) } });
  failure = await failed(main(FIRST, fly.deps()));
  assert.match(failure.message, /the agent did not answer \/health \(the answer was not JSON: wget: server returned error: HTTP\/1\.1 401 Unauthorized \| Exit code: 1\)/);
  assert.deepEqual([fly.destroyed, fly.untouched()], [["smoke1"], true]);
  fly = makeFly({
    fail: {
      "machine run": (state, args) => {
        state.name = args[args.indexOf("--name") + 1];
        state.token = args.find((arg) => arg.startsWith("SAJTMASKIN_GUEST_TOKEN=")).slice("SAJTMASKIN_GUEST_TOKEN=".length);
        return { status: 1, stderr: `Error: timed out waiting for machine with env SAJTMASKIN_GUEST_TOKEN=${state.token}\n` };
      },
    },
  });
  failure = await failed(main(FIRST, fly.deps()));
  assert.match(failure.message, /fly machine run failed \(.*SAJTMASKIN_GUEST_TOKEN=<redacted>\)/);
  assert.ok(!failure.message.includes(fly.token));
  assert.deepEqual(fly.destroyed, ["smoke1"], "D4(c): a machine created by a failed run is still destroyed");
  assert.ok(fly.untouched());
  // A run that created nothing leaves nothing to destroy, and says so.
  fly = makeFly({ fail: { "machine run": () => ({ status: 1, stderr: "Error: could not reserve capacity\n" }) } });
  await assert.rejects(main(FIRST, fly.deps()), /fly machine run failed/);
  assert.deepEqual(fly.destroyed, []);
  assert.ok(fly.logs.some((line) => /^No smoke machine named smoke-[a-f0-9]{9}-[a-f0-9]{6} is left in local-test-guests\.$/.test(line)));

  // An app without machines: flyctl gives `[]`, `null` or a sentence. An empty list, not an unreadable one.
  for (const emptyList of ["[]\n", "null\n", "No machines are available on this app local-test-guests\n"]) {
    fly = makeFly({ fail: {
      "machine run": () => ({ status: 1, stderr: "Error: could not reserve capacity\n" }),
      "machines list": () => ({ status: 0, stdout: emptyList }),
    } });
    failure = await failed(main(FIRST, fly.deps()));
    assert.match(failure.message, /fly machine run failed/);
    assert.doesNotMatch(failure.message, /NOT CLEANED UP/, `D4(c): an empty guest app (${emptyList.trim()}) is not reported as a machine left behind`);
  }
  // Output that is neither is not trusted.
  fly = makeFly({ fail: {
    "machine run": () => ({ status: 1, stderr: "Error: could not reserve capacity\n" }),
    "machines list": () => ({ status: 0, stdout: "<html>502</html>\n" }),
  } });
  assert.match((await failed(main(FIRST, fly.deps()))).message, /NOT CLEANED UP: the machines in local-test-guests could not be listed/);

  // (c) A machine that cannot be destroyed is an error that names the exact
  // command, not a warning that scrolls past, and nothing is staged. The
  // token is redacted from Fly's own output there too.
  const destroyFails = (state) => ({ status: 1, stderr: `Error: failed to destroy machine (env SAJTMASKIN_GUEST_TOKEN=${state.token})\n` });
  fly = makeFly({ fail: { "machine destroy": destroyFails } });
  failure = await failed(main(FIRST, fly.deps()));
  assert.match(failure.message, /^Guest smoke test passed for .*, but smoke machine smoke1 could not be destroyed \(Error: failed to destroy machine \(env SAJTMASKIN_GUEST_TOKEN=<redacted>\)\): destroy it by hand with fly machine destroy smoke1 -a local-test-guests --force\. Then run the deploy again\. Nothing was staged and the host is unchanged\.$/);
  assert.ok(!failure.message.includes(fly.token) && !fly.printed().includes(fly.token), "D4: the token is redacted from a failed destroy");
  assert.equal(fly.calls.filter((call) => call === "machine destroy").length, 2, "D4(c): the destroy is tried twice");
  assert.ok(fly.untouched(), "D4(c): a leftover machine stops the deploy before the host");
  fly = makeFly({ execHealth: (state) => ({ chatId: state.name, ok: false }), fail: { "machine destroy": destroyFails } });
  failure = await failed(main(FIRST, fly.deps()));
  assert.match(failure.message, /Guest smoke test failed .*agent \/health is not ok.*NOT CLEANED UP: smoke machine smoke1 could not be destroyed .*fly machine destroy smoke1 -a local-test-guests --force/);
  // Fly answers "failed" but the machine is in fact gone (--rm removed it): not an error.
  fly = makeFly({ fail: { "machine destroy": (state) => { state.destroyed.push("smoke1"); return { status: 1, stderr: "Error: machine not found\n" }; } } });
  await main(FIRST, fly.deps());
  assert.ok(fly.calls.includes("host") && fly.logs.includes("Smoke machine smoke1 destroyed."));
  // The list cannot be read after a failed run: the machine may exist, so that is an error too.
  fly = makeFly({ fail: { "machine run": () => ({ status: 1, stderr: "Error: timeout\n" }), "machines list": () => ({ status: 1, stderr: "Error: unauthorized\n" }) } });
  failure = await failed(main(FIRST, fly.deps()));
  assert.match(failure.message, /NOT CLEANED UP: the machines in local-test-guests could not be listed, so smoke-[a-f0-9-]+ may still be running/);
  // Smoke machines left by an earlier, killed run are pointed out (by metadata or by name), never the customers' guests.
  fly = makeFly({ otherMachines: [
    { id: "left1", name: "anything", state: "started", config: { metadata: { sajtmaskin_role: "smoke-test" } } },
    { id: "left2", name: "smoke-aaaaaaaaa-bbbbbb", state: "stopped" },
    { id: "left3", name: "smoke-ccccccccc-dddddd", state: "destroyed" },
  ] });
  await main(FIRST, fly.deps());
  const leftoverWarning = fly.warnings.find((line) => line.startsWith("Smoke machines from an earlier run are still in local-test-guests"));
  assert.ok(leftoverWarning?.includes("fly machine destroy left1 -a local-test-guests --force") && leftoverWarning.includes("fly machine destroy left2 "));
  assert.ok(!/left3|other1|smoke1/.test(leftoverWarning), "D4(c): only live smoke machines from earlier runs");
  assert.deepEqual(fly.destroyed, ["smoke1"], "D4(c): the command destroys only its own machine");
  // D5 P3: also when its id is not known (the run failed or was interrupted
  // before the list) and other runs' live smoke machines, by role and by
  // name, are listed before it: only the machine with this run's name goes.
  const otherRuns = [
    { id: "left1", name: "anything", state: "started", config: { metadata: { sajtmaskin_role: "smoke-test" } } },
    { id: "left2", name: "smoke-aaaaaaaaa-bbbbbb", state: "started", config: { metadata: { sajtmaskin_role: "smoke-test" } } },
  ];
  const runFailsAfterCreate = (state, args) => {
    state.name = args[args.indexOf("--name") + 1];
    return { status: 1, stderr: "Error: timed out waiting for machine\n" };
  };
  fly = makeFly({ otherMachines: otherRuns, fail: { "machine run": runFailsAfterCreate } });
  await failed(smokeOnly(fly));
  assert.deepEqual(fly.destroyed, ["smoke1"], "D5 P3: after a failed run only this run's machine is destroyed");
  assert.deepEqual(fly.calls, ["machine run", "machines list", "machine destroy", "machines list"]);
  fly = makeFly({ otherMachines: otherRuns, during: { "machine run": (state) => state.signals.emit("SIGINT") } });
  await failed(smokeOnly(fly));
  assert.deepEqual(fly.destroyed, ["smoke1"], "D5 P3: after Ctrl-C during the run only this run's machine is destroyed");
  // Nothing of this run's in the list: nothing is destroyed, the others are only named.
  fly = makeFly({ otherMachines: otherRuns, fail: { "machine run": () => ({ status: 1, stderr: "Error: could not reserve capacity\n" }) } });
  await failed(smokeOnly(fly));
  assert.deepEqual(fly.destroyed, [], "D5 P3: other runs' smoke machines are never destroyed");
  assert.ok(!fly.calls.includes("machine destroy"));
  const othersNamed = fly.warnings.find((line) => line.startsWith("Smoke machines from an earlier run are still in local-test-guests"));
  assert.ok(othersNamed?.includes("fly machine destroy left1 ") && othersNamed.includes("fly machine destroy left2 ") && !othersNamed.includes("other1"));

  // (c) Interrupted (Ctrl-C, kill, closed terminal) at any point while the
  // machine can exist: it is destroyed, nothing is staged, the host is not deployed.
  // After the interrupted call only the cleanup follows: find the machine (when its id is not known yet), destroy, list.
  const interruptions = [
    ["SIGINT", "machine run", ["machine run", "machines list", "machine destroy", "machines list"]],
    ["SIGTERM", "machines list", ["machine run", "machines list", "machines list", "machine destroy", "machines list"]],
    ["SIGHUP", "machine wait", ["machine run", "machines list", "machine wait", "machine destroy", "machines list"]],
    ["SIGBREAK", "machine exec", ["machine run", "machines list", "machine wait", "machine exec", "machine destroy", "machines list"]],
  ];
  for (const [signal, at, expectedCalls] of interruptions) {
    fly = makeFly({ during: { [at]: (state) => { if (state.destroyed.length === 0 && !state.interruptSent) { state.interruptSent = true; state.signals.emit(signal); } } } });
    failure = await failed(main(FIRST, fly.deps()));
    assert.equal(failure.message, `Guest smoke test interrupted by ${signal}. No smoke machine is left. Nothing was staged and the host is unchanged.`, `D4(c): ${signal} during ${at}`);
    assert.deepEqual(fly.destroyed, ["smoke1"], `D4(c): the machine is destroyed after ${signal} during ${at}`);
    assert.deepEqual(fly.calls, ["build", ...expectedCalls], `D4(c): no further step after ${signal} during ${at}`);
    assert.ok(fly.untouched(), `D4(c): nothing is staged or deployed after ${signal}`);
    assert.ok(fly.warnings.includes(`Received ${signal}: destroying the smoke machine before stopping.`));
    assert.equal(fly.signals.listenerCount(signal), 0);
  }
  // Interrupted while waiting between /health attempts.
  fly = makeFly({ fail: { "machine exec": () => ({ status: 1, stderr: "Error: not ready\n" }) } });
  failure = await failed(main(FIRST, fly.deps({ sleep: async () => { fly.signals.emit("SIGINT"); } })));
  assert.match(failure.message, /interrupted by SIGINT/);
  assert.deepEqual([fly.calls.filter((call) => call === "machine exec").length, fly.destroyed], [1, ["smoke1"]]);
  // Interrupted and the destroy fails too: the error says what is left.
  fly = makeFly({ during: { "machine wait": (state) => state.signals.emit("SIGINT") }, fail: { "machine destroy": destroyFails } });
  failure = await failed(main(FIRST, fly.deps()));
  assert.match(failure.message, /interrupted by SIGINT\. NOT CLEANED UP: smoke machine smoke1 could not be destroyed .*fly machine destroy smoke1 -a local-test-guests --force/);

  // The same with real signals and a real child process, where Windows cannot
  // deliver them: SIGTERM while the (fake) fly is busy must still end in a
  // destroy, and a process without the handler would die before it.
  if (process.platform !== "win32") {
    const fakeFlyLog = path.join(tempDir, "fake-fly.log");
    const fakeFly = path.join(tempDir, "fake-fly.cjs");
    fs.writeFileSync(fakeFly, `
      const fs = require("node:fs");
      const args = process.argv.slice(2);
      const key = args[0] + " " + args[1];
      fs.appendFileSync(${JSON.stringify(fakeFlyLog)}, key + "\\n");
      if (key === "machines list") {
        const lines = fs.readFileSync(${JSON.stringify(fakeFlyLog)}, "utf8");
        console.log(JSON.stringify(lines.includes("machine destroy") ? [] : [{ id: "smoke1", name: process.env.FAKE_SMOKE_NAME, state: "started" }]));
      }
      if (key === "machine exec") setTimeout(() => console.log("not json"), 1500);
    `);
    const runner = path.join(tempDir, "smoke-runner.cjs");
    fs.writeFileSync(runner, `
      const { spawnSync } = require("node:child_process");
      const { smokeTestGuestImage } = require(${JSON.stringify(path.join(hostDir, "scripts/lib/guest-deploy.cjs"))});
      smokeTestGuestImage({
        build: { app: "local-test-guests", region: "arn", imageRef: "registry.fly.io/local-test-guests:x", sourceSha: "a".repeat(40), fingerprint: "b".repeat(64), shortFingerprint: "b".repeat(12) },
        fly: "fake-fly", machineName: process.env.FAKE_SMOKE_NAME,
        runFly: (fly, args, options) => spawnSync(process.execPath, [${JSON.stringify(fakeFly)}, ...args], options),
      }).then(() => { console.log("PASSED"); }, (error) => { console.log(error.message); process.exitCode = 1; });
    `);
    const child = spawn(process.execPath, [runner], { env: { ...process.env, FAKE_SMOKE_NAME: "smoke-real-signal" }, stdio: ["ignore", "pipe", "pipe"] });
    let childOutput = "";
    let signalled = false;
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (chunk) => {
        childOutput += chunk;
        if (!signalled && childOutput.includes("Smoke machine smoke1 is running")) {
          signalled = true;
          child.kill("SIGTERM");
        }
      });
    }
    const childTimeout = setTimeout(() => child.kill("SIGKILL"), 60_000);
    const [childExit, childSignal] = await new Promise((resolve) => child.on("close", (code, signal) => resolve([code, signal])));
    clearTimeout(childTimeout);
    const flyLog = fs.readFileSync(fakeFlyLog, "utf8").trim().split("\n");
    assert.ok(signalled, `the smoke runner started a machine: ${childOutput}`);
    assert.deepEqual([childExit, childSignal], [1, null], `D4(c): a real SIGTERM does not kill the command before its cleanup: ${childOutput}`);
    assert.match(childOutput, /Received SIGTERM: destroying the smoke machine before stopping\.[\s\S]*Smoke machine smoke1 destroyed\.[\s\S]*Guest smoke test interrupted by SIGTERM\. No smoke machine is left\./);
    assert.ok(flyLog.includes("machine destroy"), `D4(c): the machine is destroyed after a real SIGTERM (${flyLog.join(", ")})`);
  }

  // (d) A failed stage leaves the host unchanged.
  fly = makeFly({ fail: { "secrets set": () => ({ status: 1 }) } });
  await assert.rejects(main(FIRST, fly.deps()), /Staging PREVIEW_GUEST_IMAGE failed.*host is unchanged/);
  assert.ok(!fly.calls.includes("host"));

  // (f) The host must end up on the new image; the error carries the rollback.
  fly = makeFly({ after: { release: { sourceSha: sha5 }, guest: { ...currentAfterDeploy, current: false } } });
  await assert.rejects(main(FIRST, fly.deps()), /not the guest image its source expects.*--host-only/);
  fly = makeFly({ fail: { host: () => ({ status: 1 }) } });
  await assert.rejects(main(FIRST, fly.deps()), new RegExp(`Fly deploy failed \\(1\\)\\. PREVIEW_GUEST_IMAGE is staged as ${imageRef5.replace(/[.]/g, "\\.")}.*--host-only`));

  // The image in use already matches: host deploy only, still verified.
  fly = makeFly({ live: { release: { sourceSha: sha4 }, guest: { imageTag: tag5, fingerprint: previewShort, expectedFingerprint: masterShort, current: false } } });
  await main([], fly.deps());
  assert.deepEqual(fly.calls, ["secrets list", "host"], "D4: a current guest image is not rebuilt");
  assert.deepEqual(fly.npm, []);
  assert.ok(fly.logs.some((line) => line.startsWith("Guest step: skipped (the image in use")));

  // D5 P3: /health unreachable before the deploy, with the flag: refused, because
  // the image in use may carry a fingerprint and the build could replace a tag in use.
  fly = makeFly({ live: new Error("HTTP 503") });
  const unreachableFirst = await failed(main(FIRST, fly.deps(noFlyLookup)));
  assert.match(unreachableFirst.message, /^Deploy stopped: --first-guest-image needs to see that the guest image in use has no fingerprint, and https:\/\/local-test-app\.fly\.dev\/health did not answer \(health request failed: HTTP 503\)\. Run the command again when \/health answers; .*--host-only\. Nothing was built, pushed, set or deployed\.$/);
  assert.deepEqual([fly.calls, fly.npm], [[], []], "D5 P3: nothing is built before /health answers");
  await assert.rejects(main(["--plan", ...FIRST], makeFly({ live: new Error("HTTP 503") }).deps(noFlyLookup)), /--first-guest-image needs to see/);
  // A host that answers without a guest image: the flag runs the guest step and says the previous image is unknown.
  fly = makeFly({ live: { release: { sourceSha: sha4 } } });
  await main(FIRST, fly.deps());
  assert.ok(fly.calls.includes("build") && fly.calls.includes("secrets set"));
  assert.ok(fly.logs.includes("Guest image in use: unknown, the live host does not report guest (it predates H22)."));
  assert.ok(fly.warnings.some((line) => line.startsWith("Previous guest image: unknown") && line.includes("preview-host/guest/README.md")), "D4: an unknown old image is said out loud");

  // --host-only: no guest step, verification does not require guest.current.
  fly = makeFly({ after: { release: { sourceSha: sha5 }, guest: oldGuest } });
  await main(["--host-only"], fly.deps());
  assert.deepEqual(fly.calls, ["secrets list", "host"]);
  assert.deepEqual(fly.secretsListArgs, ["secrets", "list", "-a", "local-test-app", "--json"], "D5 P2: the host app's secrets, as JSON");
  assert.ok(fly.warnings.some((line) => line.startsWith("WARNING: --host-only keeps the guest image in use (sha-e66108eeb)")));
  assert.ok(fly.warnings.some((line) => line.startsWith("--host-only: guest.current unknown")));
  assert.ok(!fly.warnings.some((line) => /staged/i.test(line)), "D5 P2: a deployed PREVIEW_GUEST_IMAGE is no warning");
  // ... also from a host that predates H22 (the first deploy after the merge).
  fly = makeFly({ live: { release: { sourceSha: sha4 } }, after: { release: { sourceSha: sha5 }, guest: oldGuest } });
  await main(["--host-only"], fly.deps());
  assert.deepEqual(fly.calls, ["secrets list", "host"], "D4: --host-only deploys the host alone when the image in use is unknown");

  // ---- D5 P2: a PREVIEW_GUEST_IMAGE left staged by an earlier deploy goes live
  // with any host deploy. A deploy that builds no guest image stops on it.
  for (const status of ["Staged", "Partial"]) {
    fly = makeFly({ secrets: () => secretsListed(status) });
    const stopped = await failed(main(["--host-only"], fly.deps()));
    assert.deepEqual(fly.calls, ["secrets list"], `D5 P2: --host-only stops before the host deploy on ${status}`);
    assert.match(stopped.message, new RegExp(`^Deploy stopped before the host deploy\\. Nothing was built, pushed, set or deployed\\.\\nPREVIEW_GUEST_IMAGE is staged on local-test-app \\(fly secrets list -a local-test-app shows ${status}\\).*--host-only is meant to keep the image in use\\.`));
    assert.ok(stopped.message.includes(`  a) Keep the image in use: stage it again, then deploy the host with that value on purpose:\n       fly secrets set --stage -a local-test-app PREVIEW_GUEST_IMAGE=registry.fly.io/local-test-guests:${OLD_TAG}\n       npm --prefix preview-host run deploy -- --host-only --apply-staged-guest-image`));
    assert.match(stopped.message, /\n {2}b\) Switch on purpose: put the staged image live as it is: npm --prefix preview-host run deploy -- --host-only --apply-staged-guest-image; or build, smoke-test and stage the image this source expects: npm --prefix preview-host run deploy -- --first-guest-image/);
  }
  // The guest step skipped because the image in use is current: the same stop, and no way that builds again.
  const currentLive = { release: { sourceSha: sha4 }, guest: { imageTag: tag5, fingerprint: previewShort, expectedFingerprint: previewShort, current: true } };
  fly = makeFly({ live: currentLive, secrets: () => secretsListed("Staged") });
  let stopped = await failed(main([], fly.deps()));
  assert.deepEqual(fly.calls, ["secrets list"]);
  assert.match(stopped.message, /although the guest step is skipped\./);
  assert.match(stopped.message, new RegExp(`PREVIEW_GUEST_IMAGE=registry\\.fly\\.io/local-test-guests:${tag5}\\n`));
  assert.doesNotMatch(stopped.message, /or build, smoke-test/, "D5 P2: no rebuild is offered when the image in use is current");
  // An image in use from an earlier source: the ordinary deploy is offered as the way to switch.
  fly = makeFly({ live: { release: { sourceSha: sha4 }, guest: otherGuest }, secrets: () => secretsListed("Staged") });
  stopped = await failed(main(["--host-only"], fly.deps()));
  assert.match(stopped.message, /; or build, smoke-test and stage the image this source expects: npm --prefix preview-host run deploy$/m);
  // --apply-staged-guest-image: the staged value goes live on purpose (a rollback or a deliberate switch).
  fly = makeFly({ secrets: () => secretsListed("Staged"), after: { release: { sourceSha: sha5 }, guest: currentAfterDeploy } });
  await main(["--host-only", "--apply-staged-guest-image"], fly.deps());
  assert.deepEqual(fly.calls, ["secrets list", "host"], "D5 P2: the flag lets the host deploy put the staged image live");
  assert.ok(fly.logs.includes("PREVIEW_GUEST_IMAGE is staged on local-test-app (Staged); --apply-staged-guest-image: this host deploy puts it live."));
  assert.ok(!fly.warnings.some((line) => line.startsWith("WARNING: --host-only keeps the guest image in use")), "D5 P2: no claim that the image is kept");
  // ... and says so when nothing is staged.
  fly = makeFly({ after: { release: { sourceSha: sha5 }, guest: oldGuest } });
  await main(["--host-only", "--apply-staged-guest-image"], fly.deps());
  assert.ok(fly.warnings.includes("--apply-staged-guest-image: nothing is staged (PREVIEW_GUEST_IMAGE is deployed on local-test-app); the host deploy keeps the guest image in use."));
  await assert.rejects(main(["--apply-staged-guest-image"], makeFly().deps(noFlyLookup)), /--apply-staged-guest-image goes with --host-only/);
  await assert.rejects(main([...FIRST, "--apply-staged-guest-image"], makeFly().deps(noFlyLookup)), /--apply-staged-guest-image goes with --host-only/);
  // Not set at all: nothing to stop on.
  fly = makeFly({ secrets: () => secretsListed(undefined), after: { release: { sourceSha: sha5 }, guest: oldGuest } });
  await main(["--host-only"], fly.deps());
  assert.deepEqual([fly.calls, fly.warnings.some((line) => /staged/i.test(line))], [["secrets list", "host"], false]);
  // What cannot be read is never "nothing staged". --host-only is there to keep
  // the guest image in use, so it stops; only the explicit flag goes on, with a
  // warning and the way back. A list whose entries carry no `name` (another
  // flyctl format) cannot be read either: PREVIEW_GUEST_IMAGE may be in it.
  const ALLOW_UNKNOWN = "--allow-unknown-staged-guest-image";
  const unreadableSecrets = [
    [() => ({ status: 1, stderr: "Error: unauthorized\n" }), /fly secrets list failed: Error: unauthorized/],
    [() => ({ status: 0, stdout: "NAME\tDIGEST\tSTATUS\nPREVIEW_GUEST_IMAGE\t1b2c\tStaged\n" }), /fly secrets list --json did not print a list/],
    [() => secretsListed("Unknown"), /flyctl reports status Unknown/],
    [() => secretsListed(null), /flyctl reports no deployment status/],
    [() => ({ error: new Error("spawnSync fly ETIMEDOUT") }), /fly secrets list failed: spawnSync fly ETIMEDOUT/],
    [() => ({ status: 0, stdout: JSON.stringify([{ Name: "PREVIEW_GUEST_IMAGE", Digest: "1b2c3d4e5f6a7b8c", Status: "Staged" }]) }), /fly secrets list --json printed an entry without a name/],
    [() => ({ status: 0, stdout: JSON.stringify(["PREVIEW_GUEST_IMAGE"]) }), /fly secrets list --json printed an entry without a name/],
  ];
  const keptImage = { release: { sourceSha: sha5 }, guest: oldGuest };
  const wayBack = `fly secrets set --stage -a local-test-app PREVIEW_GUEST_IMAGE=registry.fly.io/local-test-guests:${OLD_TAG}  then  npm --prefix preview-host run deploy -- --host-only --apply-staged-guest-image`;
  const unknownWarning = (state) => state.warnings.find((line) => line.startsWith("WARNING: could not tell whether PREVIEW_GUEST_IMAGE is staged on local-test-app"));
  for (const [secrets, reason] of unreadableSecrets) {
    // --host-only: stop before the host deploy, say why and name the flag that goes on anyway.
    fly = makeFly({ secrets, after: keptImage });
    const unread = await failed(main(["--host-only"], fly.deps()));
    assert.deepEqual(fly.calls, ["secrets list"], `P2: --host-only stops before the host deploy on an unreadable answer (${reason})`);
    assert.match(unread.message, /^Deploy stopped before the host deploy\. Nothing was built, pushed, set or deployed\.\nCould not tell whether PREVIEW_GUEST_IMAGE is staged on local-test-app \(/);
    assert.ok(reason.test(unread.message), `P2: the stop says why (${reason})`);
    assert.match(unread.message, /--host-only is meant to keep the image in use/);
    assert.ok(unread.message.includes("fly secrets list -a local-test-app"), "P2: the stop says how to look by hand");
    assert.ok(unread.message.includes(`npm --prefix preview-host run deploy -- --host-only ${ALLOW_UNKNOWN}`), "P2: and names the flag that goes on anyway");
    assert.ok(unread.message.includes("npm --prefix preview-host run deploy -- --host-only --apply-staged-guest-image"), "P2: and the flag for a staged image that is meant");
    // The explicit flag: a warning with the way back, then the host deploy.
    fly = makeFly({ secrets, after: keptImage });
    await main(["--host-only", ALLOW_UNKNOWN], fly.deps());
    assert.deepEqual(fly.calls, ["secrets list", "host"], `P2: ${ALLOW_UNKNOWN} warns and goes on (${reason})`);
    assert.ok(unknownWarning(fly) && reason.test(unknownWarning(fly)), `D5 P2: the warning says why (${reason})`);
    assert.ok(unknownWarning(fly).includes(wayBack), "D5 P2: with the way back to the image in use");
    // --apply-staged-guest-image already says a staged image is meant: a warning is enough.
    fly = makeFly({ secrets, after: keptImage });
    await main(["--host-only", "--apply-staged-guest-image"], fly.deps());
    assert.deepEqual(fly.calls, ["secrets list", "host"]);
    assert.ok(unknownWarning(fly)?.includes("this host deploy puts it live (as asked)"));
    // Without --host-only (the guest step skipped, the image in use is current): a
    // warning, and the check afterwards requires guest.current.
    fly = makeFly({ live: currentLive, secrets });
    await main([], fly.deps());
    assert.deepEqual(fly.calls, ["secrets list", "host"]);
    assert.ok(unknownWarning(fly) && reason.test(unknownWarning(fly)));
  }
  // The flag is only about an answer that cannot be read: a staged image still stops,
  // a readable answer makes it a no-op that says so, and it goes with --host-only alone.
  fly = makeFly({ secrets: () => secretsListed("Staged") });
  assert.match((await failed(main(["--host-only", ALLOW_UNKNOWN], fly.deps()))).message, /PREVIEW_GUEST_IMAGE is staged on local-test-app/);
  assert.deepEqual(fly.calls, ["secrets list"], `P2: ${ALLOW_UNKNOWN} does not let a staged image through`);
  fly = makeFly({ after: keptImage });
  await main(["--host-only", ALLOW_UNKNOWN], fly.deps());
  assert.ok(fly.warnings.includes(`${ALLOW_UNKNOWN} has no effect: fly secrets list answered (PREVIEW_GUEST_IMAGE is deployed on local-test-app).`));
  await assert.rejects(main([ALLOW_UNKNOWN], makeFly().deps(noFlyLookup)), /--allow-unknown-staged-guest-image goes with --host-only/);
  await assert.rejects(main(["--host-only", "--apply-staged-guest-image", ALLOW_UNKNOWN], makeFly().deps(noFlyLookup)), /use one of them/);
  assert.equal(readStagedGuestImage({ fly: "f", runFly: () => ({ status: 0, stdout: "null\n" }), hostApp: "a" }).state, "absent", "D5 P2: an app without secrets");

  // ---- D5 P3: Ctrl-C (or a kill) while the image is staged or the host deployed
  // says what is staged and how to undo it, and stops before the next step.
  fly = makeFly({ during: { "secrets set": (state) => state.signals.emit("SIGINT") } });
  failure = await failed(main(FIRST, fly.deps()));
  assert.equal(failure.message, `Interrupted by SIGINT while PREVIEW_GUEST_IMAGE was being staged on local-test-app. It may now be staged as ${imageRef5} (fly secrets list -a local-test-app shows Staged), and a staged value goes live with the next host deploy. The host was not deployed. To keep the guest image in use: fly secrets set --stage -a local-test-app PREVIEW_GUEST_IMAGE=registry.fly.io/local-test-guests:${OLD_TAG}  then  npm --prefix preview-host run deploy -- --host-only --apply-staged-guest-image. To switch to the new image instead, run the deploy again.`);
  assert.ok(!fly.calls.includes("host"), "D5 P3: no host deploy after an interrupted stage");
  assert.equal(fly.signals.listenerCount("SIGINT"), 0, "D5 P3: the handler is removed");
  fly = makeFly({ during: { host: (state) => state.signals.emit("SIGTERM") } });
  failure = await failed(main(FIRST, fly.deps()));
  assert.match(failure.message, new RegExp(`^Interrupted by SIGTERM during the host deploy\\. PREVIEW_GUEST_IMAGE is staged as ${imageRef5.replace(/[.]/g, "\\.")}; check fly status -a local-test-app and fly releases -a local-test-app .*To return to the previous guest image: fly secrets set --stage .*--host-only --apply-staged-guest-image$`));
  assert.ok(!fly.events.includes("health") || fly.events.lastIndexOf("health") < fly.events.indexOf("fly:host"), "D5 P3: the release is not polled after the interrupt");
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) assert.equal(fly.signals.listenerCount(signal), 0);
  // A host-only deploy stages nothing, so it installs no handler (Ctrl-C stops it as before).
  fly = makeFly({ after: { release: { sourceSha: sha5 }, guest: oldGuest } });
  await main(["--host-only"], fly.deps());
  assert.equal(fly.listenersAt.host, 0);

  // --plan: the comparison and the steps, nothing else.
  fly = makeFly();
  await main(["--plan", ...FIRST, "--guest-no-cache"], fly.deps(noFlyLookup));
  assert.deepEqual(fly.calls, []);
  assert.deepEqual(fly.npm, []);
  planText = fly.logs.join("\n");
  assert.match(planText, /Guest step: needed \(--first-guest-image: the image in use is unknown: the tag sha-e66108eeb carries no fingerprint/);
  assert.match(planText, new RegExp(`--no-cache --image-label ${tag5}`));
  assert.match(planText, /the image self-test must pass \(seed in place within 20 s, next dev, the first page, a package from the cache\)/, "H27 D2: the plan names the self-test");
  assert.match(planText, new RegExp(`fly secrets set --stage -a local-test-app PREVIEW_GUEST_IMAGE=${imageRef5.replace(/[.]/g, "\\.")}`));
  assert.match(planText, /verify https:\/\/local-test-app\.fly\.dev\/health: release\.sourceSha [a-f0-9]{40} and guest\.current true/);
  assert.ok(fly.logs.at(-1).startsWith("--plan: nothing was built"));
  fly = makeFly({ live: { release: { sourceSha: sha4 }, guest: otherGuest } });
  await main(["--plan"], fly.deps(noFlyLookup));
  assert.match(fly.logs.join("\n"), /Guest step: needed \(the image in use has fingerprint e{12}[\s\S]*Plan:\n {2}1\. npm run preview-warm:check/);
  assert.deepEqual(fly.calls, []);
  // D5 P2: without a guest step the plan names the staged check, and what the flag changes.
  fly = makeFly({ live: currentLive });
  await main(["--plan"], fly.deps(noFlyLookup));
  assert.match(fly.logs.join("\n"), /Plan:\n {2}1\. fly secrets list -a local-test-app --json: stop if PREVIEW_GUEST_IMAGE is staged \(it would go live with this host deploy\)\n {2}2\. fly deploy /);
  fly = makeFly();
  await main(["--plan", "--host-only", "--apply-staged-guest-image"], fly.deps(noFlyLookup));
  assert.match(fly.logs.join("\n"), /1\. fly secrets list -a local-test-app --json: a staged PREVIEW_GUEST_IMAGE goes live with this host deploy \(--apply-staged-guest-image\)/);
  fly = makeFly();
  await main(["--plan", "--host-only"], fly.deps(noFlyLookup));
  assert.match(fly.logs.join("\n"), /1\. fly secrets list -a local-test-app --json: stop if PREVIEW_GUEST_IMAGE is staged, or if that cannot be read \(it would go live with this host deploy\)\n/);
  fly = makeFly();
  await main(["--plan", "--host-only", "--allow-unknown-staged-guest-image"], fly.deps(noFlyLookup));
  assert.match(fly.logs.join("\n"), /1\. fly secrets list -a local-test-app --json: stop if PREVIEW_GUEST_IMAGE is staged; warn if that cannot be read \(--allow-unknown-staged-guest-image\)\n/);
  assert.deepEqual(fly.calls, [], "D5 P2: --plan makes no Fly call, not even the secrets list");
  await assert.rejects(main(["--plan", "--dry-run"], makeFly().deps()), /Use --plan or --dry-run, not both/);

  // Uncommitted guest build input: refused before anything runs.
  write("preview-host/guest/agent.js", "agent v3 local\n");
  fly = makeFly();
  await assert.rejects(main(["--plan"], fly.deps()), /Guest build inputs have uncommitted changes \(agent\.js\)/);
  assert.deepEqual(fly.calls, []);
  assert.ok(!fly.events.includes("health"), "refused before /health is read");
  write("preview-host/guest/agent.js", "agent v2\n");

  // Pure smoke check helper: every field is required.
  assert.deepEqual(checkGuestHealth({ ok: true, chatId: "n", release: { sourceSha: sha5, fingerprint: fingerprint5 }, warm: { fingerprint: "w", cache: { failed: 0 } } },
    { chatId: "n", sourceSha: sha5, fingerprint: fingerprint5 }), []);
  // H27 D2: the self-test verdict. A looser limit in the report never raises the 20 s one.
  assert.deepEqual(checkSelftestReport(passingSelftest()).problems, []);
  const slowSeed = passingSelftest();
  slowSeed.limits.maxSeedMs = 600_000;
  slowSeed.steps.find((entry) => entry.step === "seed").ms = 46_000;
  assert.match(checkSelftestReport(slowSeed).problems.join(";"), /the seed was in-place in 46\.0 s, expected in-place within 20\.0 s/);
  assert.match(checkSelftestReport(null).problems.join(";"), /the self-test failed: no error reported/);
  // The linked typecheck must give both verdicts in the image; a skip or a wrong verdict never passes.
  const linkOf = (report) => report.steps.find((entry) => entry.step === "second-workspace").detail.link;
  const skippedLink = passingSelftest();
  skippedLink.skipped = [{ step: "second-workspace", check: "linked-typecheck-verdicts", reason: "typescript is not installed" }];
  linkOf(skippedLink).typecheck = { skipped: true, reason: "typescript is not installed" };
  assert.match(checkSelftestReport(skippedLink).problems.join(";"), /the self-test skipped linked-typecheck-verdicts in second-workspace: typescript is not installed/);
  assert.match(checkSelftestReport(skippedLink).problems.join(";"), /did not show a linked typecheck/);
  const failedCorrectFile = passingSelftest();
  linkOf(failedCorrectFile).typecheck.passExitCode = 1;
  assert.match(checkSelftestReport(failedCorrectFile).problems.join(";"), /did not show a linked typecheck that passes a correct file/);
  const passedWrongFile = passingSelftest();
  linkOf(passedWrongFile).typecheck.failExitCode = 0;
  assert.match(checkSelftestReport(passedWrongFile).problems.join(";"), /did not show a linked typecheck/);
  const noBuildInfo = passingSelftest();
  linkOf(noBuildInfo).typecheck.buildInfoInVerify = false;
  assert.match(checkSelftestReport(noBuildInfo).problems.join(";"), /did not show a linked typecheck/);
  const leakedBuildInfo = passingSelftest();
  linkOf(leakedBuildInfo).buildInfoInLive = [".cache/tsconfig.tsbuildinfo"];
  assert.match(checkSelftestReport(leakedBuildInfo).problems.join(";"), /did not show a linked typecheck/);
  const noLinkDetail = passingSelftest();
  delete noLinkDetail.steps.find((entry) => entry.step === "second-workspace").detail;
  assert.match(checkSelftestReport(noLinkDetail).problems.join(";"), /did not show a linked typecheck/);

  console.log("OK guest release (H22): Git fingerprint, baked identity in agent /health, guest-status outcomes, first guest image only on request, deploy guest step with smoke test, cleanup on failure and interrupt, rollback and token redaction");
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
