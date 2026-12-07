/**
 * H22 guards: the guest image cannot become stale without it showing.
 *
 *   D1. The guest fingerprint comes from Git objects at a commit: same on any
 *       checkout, blind to dockerignored files, sensitive to content and mode.
 *   D2. The guest image bakes { sourceSha, fingerprint } and the agent's
 *       /health reports it (null without the file).
 *   D4. `npm run deploy` builds, smoke-tests and stages a new guest image
 *       before the host deploy when the image in use differs or is unknown,
 *       stops before the host on any guest failure, always destroys the smoke
 *       machine, never prints the smoke token and prints the rollback first.
 *   D5. `guest-status` tells OK, stale image and unknown apart.
 *
 * No Fly, no network: Fly, npm and /health are injected; Git runs against a
 * temporary repository with a local bare origin.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const {
  compileDockerignore, dirtyGuestInputs, fingerprintFromEntries, gitReader, isExcluded, readGuestTree,
} = require("./lib/guest-fingerprint.cjs");
const { checkGuestHealth } = require("./lib/guest-deploy.cjs");
const { main } = require("./deploy.cjs");
const { guestStatus } = require("./guest-status.cjs");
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
  git("update-index", "--chmod=+x", "preview-host/guest/agent.js");
  const sha4 = commit("guest agent executable");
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
  const status = (getHealth, options = {}) => guestStatus({ hostDir: fixtureHost, getHealth, ...options });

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
  assert.match(outcome.message, /sha-e66108eeb\) saknar fingeravtryck .*Kör npm --prefix preview-host run deploy/);
  const unknownOutcomes = [
    await status(async () => { throw new Error("getaddrinfo ENOTFOUND"); }, { fetch: false }),
    await status(healthWith(undefined), { fetch: false }),
    await status(healthWith(guestField(null, null)), { fetch: false }),
    await status(healthWith(guestField(OLD_TAG, null)), { runGit: () => ({ status: 128 }) }),
    await status(healthWith(guestField(OLD_TAG, null)), { fetch: false, readGit: () => { throw new Error("git broke"); } }),
  ];
  for (const unknown of unknownOutcomes) {
    assert.equal(unknown.exitCode, 2, `D5: unknown, not stale: ${unknown.message}`);
    assert.equal(unknown.outcome, "unknown");
    assert.doesNotMatch(unknown.message, /matchar varken|saknar fingeravtryck/, "D5: never reported as an old image");
  }
  assert.match(unknownOutcomes[0].message, /Kunde inte läsa .*ENOTFOUND/);
  assert.match(unknownOutcomes[1].message, /saknar fältet guest.*före H22.*npm --prefix preview-host run deploy/);
  assert.match(unknownOutcomes[2].message, /ingen gästavbild/);
  assert.match(unknownOutcomes[3].message, /Kunde inte hämta origin\/master och origin\/preview/);

  // ---- D4: deploy with the guest step (HEAD = sha5, in origin/preview).
  const tag5 = guestImageTag(fingerprint5, sha5);
  const imageRef5 = `registry.fly.io/local-test-guests:${tag5}`;
  const currentAfterDeploy = { imageTag: tag5, fingerprint: previewShort, expectedFingerprint: previewShort, current: true };
  const oldGuest = guestField(OLD_TAG, null);

  function makeFly({ live = { release: { sourceSha: sha4 }, guest: oldGuest }, after, fail = {}, execHealth, npmStatus = 0 } = {}) {
    const state = { calls: [], events: [], logs: [], warnings: [], npm: [], sleeps: 0, token: null, name: null, deployed: false, build: null, destroyed: [] };
    const afterHealth = after ?? { release: { sourceSha: sha5 }, guest: currentAfterDeploy };
    const keyOf = (args) => (args[0] === "deploy" ? (args.includes("--build-only") ? "build" : "host") : `${args[0]} ${args[1]}`);
    state.runFly = (executable, args, options = {}) => {
      assert.equal(executable, "local-test-fly");
      const key = keyOf(args);
      state.calls.push(key);
      state.events.push(`fly:${key}`);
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
          state.token = args.find((arg) => arg.startsWith("SAJTMASKIN_GUEST_TOKEN=")).slice("SAJTMASKIN_GUEST_TOKEN=".length);
          state.name = args[args.indexOf("--name") + 1];
          return { status: 0, stdout: `config env SAJTMASKIN_GUEST_TOKEN=${state.token}\n`, stderr: "" };
        case "machines list":
          return { status: 0, stdout: JSON.stringify([{ id: "other1", name: "guest-chat" }, ...(state.name ? [{ id: "smoke1", name: state.name }] : [])]) };
        case "machine wait":
          return { status: 0, stdout: "" };
        case "machine exec": {
          assert.equal(args[2], "smoke1");
          assert.ok(args.at(-1).includes(`x-sajtmaskin-guest-token:${state.token}`), "D4: the exec sends the smoke token header");
          const health = execHealth
            ? execHealth(state)
            : { ok: true, chatId: state.name, release: { sourceSha: sha5, fingerprint: fingerprint5 }, warm: { fingerprint: "w".repeat(64), cache: { failed: 0 } } };
          return { status: 0, stdout: `${JSON.stringify(health)}\n` };
        }
        case "machine destroy":
          state.destroyed.push(args[2]);
          return { status: 0 };
        case "secrets set":
          state.stageArgs = args;
          return { status: 0 };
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
      log: (line) => { state.logs.push(line); state.events.push(`log:${line}`); },
      warn: (line) => { state.warnings.push(line); state.events.push(`warn:${line}`); },
      ...extra,
    });
    state.printed = () => [...state.logs, ...state.warnings].join("\n");
    return state;
  }

  // Happy path: unknown fingerprint in use -> guest step, then host.
  let fly = makeFly();
  await main([], fly.deps());
  assert.deepEqual(fly.calls, ["build", "machine run", "machines list", "machine wait", "machine exec", "machine destroy", "secrets set", "host"],
    "D4: build, smoke, stage, host deploy, in that order");
  assert.deepEqual(fly.npm.map((call) => call.args), [["run", "preview-warm:check"]], "D4(a): the warm check runs first");
  assert.equal(fs.realpathSync(fly.npm[0].cwd), fs.realpathSync(repoDir), "D4(a): in the repo root");
  assert.ok(fly.events.indexOf("npm") < fly.events.indexOf("fly:build"));
  const buildArgs = fly.build.args;
  assert.deepEqual(buildArgs.slice(0, 6), ["deploy", "--build-only", "--push", "--remote-only", "--config", "fly.toml"]);
  assert.equal(buildArgs[buildArgs.indexOf("--image-label") + 1], tag5, "D2: tag g<fingerprint12>-<sha9>");
  assert.ok(buildArgs.includes(`GUEST_SOURCE_SHA=${sha5}`) && buildArgs.includes(`GUEST_FINGERPRINT=${fingerprint5}`), "D2: identity as build args");
  assert.equal(fly.build.agent, "agent v2\n", "D4(b): the build context is the commit's guest files");
  assert.equal(fly.build.readme, false, "D4(b): dockerignored files are not uploaded");
  assert.ok(!fs.existsSync(fly.build.cwd), "D4(b): the guest build context is removed");
  assert.equal(fly.runArgs[2], imageRef5, "D4(c): the smoke machine runs the pushed image");
  assert.ok(fly.runArgs.includes("local-test-guests") && fly.runArgs.includes("--detach") && fly.runArgs.join(" ").includes("--restart no"));
  assert.ok(fly.token.length >= 32, "D4(c): a random smoke token");
  assert.deepEqual(fly.destroyed, ["smoke1"], "D4(c): the smoke machine is destroyed");
  assert.deepEqual(fly.stageArgs, ["secrets", "set", "--stage", "-a", "local-test-app", `PREVIEW_GUEST_IMAGE=${imageRef5}`], "D4(d)");
  assert.ok(fly.hostArgs.includes(`PREVIEW_HOST_BUILD_SHA=${sha5}`) && fly.hostArgs.includes(`PREVIEW_HOST_GUEST_FINGERPRINT=${fingerprint5}`), "D4(e)");
  const previousLine = fly.events.findIndex((event) => event === `log:Previous guest image: registry.fly.io/local-test-guests:${OLD_TAG}`);
  const rollbackLine = fly.events.findIndex((event) => event.startsWith("log:Rollback if needed:") &&
    event.includes(`fly secrets set --stage -a local-test-app PREVIEW_GUEST_IMAGE=registry.fly.io/local-test-guests:${OLD_TAG}`) &&
    event.includes("npm --prefix preview-host run deploy -- --host-only"));
  assert.ok(previousLine >= 0 && rollbackLine >= 0, "D4: the old tag and the exact rollback are printed");
  assert.ok(rollbackLine < fly.events.indexOf("fly:secrets set"), "D4: before the host is pointed at the new image");
  assert.ok(fly.logs.includes(`Verified: guest.current is true (${tag5}).`), "D4(f)");
  assert.ok(!fly.printed().includes(fly.token), "D4: the smoke token is never printed");

  // (a) A failed warm check stops everything.
  fly = makeFly({ npmStatus: 1 });
  await assert.rejects(main([], fly.deps()), /preview-warm:check failed.*host is unchanged/);
  assert.deepEqual(fly.calls, [], "D4(a): no Fly call after a failed warm check");

  // (b) A failed build stops before any machine or the host.
  fly = makeFly({ fail: { build: () => ({ status: 1 }) } });
  await assert.rejects(main([], fly.deps()), /Guest image build failed.*host is unchanged/);
  assert.deepEqual(fly.calls, ["build"]);

  // (c) Wrong image identity, missing warm layer, failed cache, no answer: the
  // machine is destroyed and the host is not touched.
  const smokeFailures = [
    [{ ok: true, release: { sourceSha: sha5, fingerprint: "0".repeat(64) }, warm: { fingerprint: "w", cache: { failed: 0 } } }, /release\.fingerprint is 0{64}, expected/],
    [{ ok: true, release: null, warm: null }, /release\.sourceSha is missing.*warm\.fingerprint is missing.*warm\.cache\.failed is missing/],
    [{ ok: true, release: { sourceSha: sha5, fingerprint: fingerprint5 }, warm: { fingerprint: "w", cache: { failed: 2 } } }, /warm\.cache\.failed is 2, expected 0/],
  ];
  for (const [health, pattern] of smokeFailures) {
    fly = makeFly({ execHealth: (state) => ({ chatId: state.name, ...health }) });
    await assert.rejects(main([], fly.deps()), (error) => pattern.test(error.message) && /Guest smoke test failed .*host is unchanged/.test(error.message));
    assert.deepEqual(fly.destroyed, ["smoke1"], "D4(c): destroyed after a failed check");
    assert.ok(!fly.calls.includes("secrets set") && !fly.calls.includes("host"), "D4(c): the host is not touched");
  }
  fly = makeFly({ fail: { "machine exec": (state) => ({ status: 1, stderr: `Error: 408 timeout for ${state.token}\n` }) } });
  let failure = await main([], fly.deps()).then(() => null, (error) => error);
  assert.match(failure?.message ?? "", /the agent did not answer \/health \(Error: 408 timeout for <redacted>\)/);
  assert.ok(!failure.message.includes(fly.token) && !fly.printed().includes(fly.token), "D4: the token is redacted from Fly output");
  assert.equal(fly.calls.filter((call) => call === "machine exec").length, 10);
  assert.equal(fly.sleeps, 9);
  assert.deepEqual(fly.destroyed, ["smoke1"]);
  fly = makeFly({
    fail: {
      "machine run": (state, args) => {
        state.name = args[args.indexOf("--name") + 1];
        return { status: 1, stderr: "Error: timed out waiting for machine\n" };
      },
    },
  });
  await assert.rejects(main([], fly.deps()), /fly machine run failed/);
  assert.deepEqual(fly.destroyed, ["smoke1"], "D4(c): a machine created by a failed run is still destroyed");
  assert.ok(!fly.calls.includes("secrets set"));

  // (d) A failed stage leaves the host unchanged.
  fly = makeFly({ fail: { "secrets set": () => ({ status: 1 }) } });
  await assert.rejects(main([], fly.deps()), /Staging PREVIEW_GUEST_IMAGE failed.*host is unchanged/);
  assert.ok(!fly.calls.includes("host"));

  // (f) The host must end up on the new image; the error carries the rollback.
  fly = makeFly({ after: { release: { sourceSha: sha5 }, guest: { ...currentAfterDeploy, current: false } } });
  await assert.rejects(main([], fly.deps()), /not the guest image its source expects.*--host-only/);
  fly = makeFly({ fail: { host: () => ({ status: 1 }) } });
  await assert.rejects(main([], fly.deps()), new RegExp(`Fly deploy failed \\(1\\)\\. PREVIEW_GUEST_IMAGE is staged as ${imageRef5.replace(/[.]/g, "\\.")}.*--host-only`));

  // The image in use already matches: host deploy only, still verified.
  fly = makeFly({ live: { release: { sourceSha: sha4 }, guest: { imageTag: tag5, fingerprint: previewShort, expectedFingerprint: masterShort, current: false } } });
  await main([], fly.deps());
  assert.deepEqual(fly.calls, ["host"], "D4: a current guest image is not rebuilt");
  assert.deepEqual(fly.npm, []);
  assert.ok(fly.logs.some((line) => line.startsWith("Guest step: skipped (the image in use")));

  // /health unreachable before the deploy: unknown, so the guest step runs.
  fly = makeFly({ live: new Error("HTTP 503") });
  await main([], fly.deps());
  assert.ok(fly.calls.includes("build") && fly.calls.includes("secrets set"));
  assert.ok(fly.logs.includes("Guest image in use: unknown, health request failed: HTTP 503."));
  assert.ok(fly.warnings.some((line) => line.startsWith("Previous guest image: unknown")), "D4: an unknown old image is said out loud");

  // --host-only: no guest step, verification does not require guest.current.
  fly = makeFly({ after: { release: { sourceSha: sha5 }, guest: oldGuest } });
  await main(["--host-only"], fly.deps());
  assert.deepEqual(fly.calls, ["host"]);
  assert.ok(fly.warnings.some((line) => line.startsWith("WARNING: --host-only keeps the guest image in use (sha-e66108eeb)")));
  assert.ok(fly.warnings.some((line) => line.startsWith("--host-only: guest.current unknown")));

  // --plan: the comparison and the steps, nothing else.
  fly = makeFly();
  await main(["--plan"], fly.deps({ findExecutable: () => { throw new Error("must not look for Fly"); } }));
  assert.deepEqual(fly.calls, []);
  assert.deepEqual(fly.npm, []);
  const planText = fly.logs.join("\n");
  assert.match(planText, /Guest step: needed \(the image in use is unknown: the tag sha-e66108eeb carries no fingerprint/);
  assert.match(planText, new RegExp(`--image-label ${tag5}`));
  assert.match(planText, new RegExp(`fly secrets set --stage -a local-test-app PREVIEW_GUEST_IMAGE=${imageRef5.replace(/[.]/g, "\\.")}`));
  assert.match(planText, /verify https:\/\/local-test-app\.fly\.dev\/health: release\.sourceSha [a-f0-9]{40} and guest\.current true/);
  assert.ok(fly.logs.at(-1).startsWith("--plan: nothing was built"));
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

  console.log("OK guest release (H22): Git fingerprint, baked identity in agent /health, guest-status outcomes, deploy guest step with smoke test, rollback and token redaction");
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
