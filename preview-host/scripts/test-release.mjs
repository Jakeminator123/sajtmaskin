import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { readReleaseIdentity } = require("../src/release.js");
const { readExpectedGuestFingerprint } = require("../src/guest-image.js");
const { writeRelease } = require("./write-release.cjs");
const { prepareDeployment, assertMergedSource, assertLiveRelease, main } = require("./deploy.cjs");
const { gitReader, readGuestTree } = require("./lib/guest-fingerprint.cjs");
const hostDir = fileURLToPath(new URL("..", import.meta.url));
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "preview-host-release-test-"));
const sourceSha = "a".repeat(40);
const guestFingerprint = "f".repeat(64);
const expected = { sourceSha, status: "identified" };
const unknown = { sourceSha: null, status: "unknown" };

function healthFromFixture(fixtureDir, { guestImage = "" } = {}) {
  // Exercise the real HTTP route in a fresh process, with a synthetic app SHA
  // and secrets to prove none is used as public build metadata.
  const result = execFileSync(process.execPath, ["-e", `
    const { createServer } = require('./src/server/create-server.js');
    const server = createServer();
    server.listen(0, '127.0.0.1', async () => {
      try {
        const response = await fetch('http://127.0.0.1:' + server.address().port + '/health');
        console.log(JSON.stringify({ status: response.status, body: await response.json() }));
      } catch (error) { console.error(error); process.exitCode = 1; }
      finally { server.close(); }
    });
  `], {
    cwd: fixtureDir,
    env: {
      ...process.env,
      NODE_PATH: path.join(hostDir, "node_modules"),
      PREVIEW_HOST_DATA_DIR: path.join(fixtureDir, "data"),
      VERCEL_GIT_COMMIT_SHA: "b".repeat(40),
      PREVIEW_HOST_BUILD_SHA: "c".repeat(40),
      PREVIEW_HOST_API_KEY: "synthetic-health-test-secret",
      PREVIEW_GUEST_FLY_API_TOKEN: "synthetic-guest-fly-token",
      PREVIEW_GUEST_IMAGE: guestImage,
    },
    encoding: "utf8", timeout: 15_000,
  });
  assert.ok(!result.includes("synthetic-health-test-secret"));
  assert.ok(!result.includes("synthetic-guest-fly-token"), "H22: /health never shows the guest-app token");
  const response = JSON.parse(result.trim());
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.service, "preview-host");
  assert.equal(response.body.sessions, 0);
  assert.ok(Number.isFinite(Date.parse(response.body.ts)));
  return response.body;
}

try {
  const metadata = path.join(tempDir, "build-release.json");
  assert.deepEqual(readReleaseIdentity(metadata), unknown);
  for (const invalid of [undefined, "", "abc1234", "A".repeat(40), `${sourceSha}\n`, "secret-value"]) {
    assert.throws(() => writeRelease(invalid, metadata, guestFingerprint), /full lowercase Git commit SHA/);
    assert.ok(!fs.existsSync(metadata));
  }
  // H22: the host image carries the guest fingerprint its source expects.
  for (const invalid of [undefined, "", "f".repeat(63), "F".repeat(64), "secret-value"]) {
    assert.throws(() => writeRelease(sourceSha, metadata, invalid), /64-character guest fingerprint/);
    assert.ok(!fs.existsSync(metadata));
  }
  writeRelease(sourceSha, metadata, guestFingerprint);
  assert.deepEqual(readReleaseIdentity(metadata), expected);
  assert.equal(readExpectedGuestFingerprint(metadata), guestFingerprint);
  for (const invalid of ["{broken", "null", JSON.stringify({ sourceSha }), JSON.stringify({ schemaVersion: 1, sourceSha: "secret-value" })]) {
    fs.writeFileSync(metadata, invalid);
    assert.deepEqual(readReleaseIdentity(metadata), unknown);
    assert.equal(readExpectedGuestFingerprint(metadata), null);
  }
  fs.writeFileSync(metadata, JSON.stringify({ schemaVersion: 1, sourceSha }));
  assert.equal(readExpectedGuestFingerprint(metadata), null, "H22: a host build from before H22 expects no guest fingerprint");
  const missingArg = spawnSync(process.execPath, [path.join(hostDir, "scripts/write-release.cjs")], {
    cwd: tempDir, encoding: "utf8",
  });
  assert.equal(missingArg.status, 1, "direct image build fails without its required SHA");
  const missingGuest = spawnSync(process.execPath, [path.join(hostDir, "scripts/write-release.cjs"), sourceSha, path.join(tempDir, "no-guest.json")], {
    cwd: tempDir, encoding: "utf8",
  });
  assert.equal(missingGuest.status, 1, "H22: direct image build fails without the guest fingerprint");
  assert.ok(!fs.existsSync(path.join(tempDir, "no-guest.json")));

  const httpFixture = path.join(tempDir, "http");
  fs.cpSync(path.join(hostDir, "src"), path.join(httpFixture, "src"), { recursive: true });
  const unidentified = healthFromFixture(httpFixture, { guestImage: "registry.fly.io/guests:sha-e66108eeb" });
  assert.deepEqual(unidentified.release, unknown, "runtime env cannot invent an image identity");
  assert.deepEqual(unidentified.guest, { imageTag: "sha-e66108eeb", fingerprint: null, expectedFingerprint: null, current: null },
    "H22: an image tagged before H22 and a host without build metadata are unknown, not current");
  writeRelease(sourceSha, path.join(httpFixture, "build-release.json"), guestFingerprint);
  const currentTag = `g${"f".repeat(12)}-${"1".repeat(9)}`;
  const identified = healthFromFixture(httpFixture, { guestImage: `registry.fly.io/guests:${currentTag}` });
  assert.deepEqual(identified.release, expected, "health reports the baked host commit");
  assert.deepEqual(identified.guest, { imageTag: currentTag, fingerprint: "f".repeat(12), expectedFingerprint: "f".repeat(12), current: true },
    "H22: health says the guest image in use is the one this host's source expects");
  const staleTag = `g${"e".repeat(12)}-${"1".repeat(9)}`;
  assert.deepEqual(healthFromFixture(httpFixture, { guestImage: `registry.fly.io/guests:${staleTag}` }).guest,
    { imageTag: staleTag, fingerprint: "e".repeat(12), expectedFingerprint: "f".repeat(12), current: false });
  assert.deepEqual(healthFromFixture(httpFixture).guest, { imageTag: null, fingerprint: null, expectedFingerprint: "f".repeat(12), current: null });
  fs.writeFileSync(path.join(httpFixture, "build-release.json"), "{bad");
  assert.deepEqual(healthFromFixture(httpFixture).release, unknown);

  const repoDir = path.join(tempDir, "repo");
  const fixtureHost = path.join(repoDir, "preview-host");
  fs.mkdirSync(path.join(fixtureHost, "src"), { recursive: true });
  fs.writeFileSync(path.join(fixtureHost, "src/server.js"), "committed source\n");
  fs.writeFileSync(path.join(fixtureHost, "Dockerfile"), "FROM node:24-alpine\n");
  fs.writeFileSync(path.join(fixtureHost, ".dockerignore"), "README.md\nnode_modules\n");
  fs.writeFileSync(path.join(fixtureHost, "fly.toml"), 'app = "local-test-app"\n');
  fs.mkdirSync(path.join(fixtureHost, "guest"), { recursive: true });
  fs.writeFileSync(path.join(fixtureHost, "guest/Dockerfile"), "FROM node:24-alpine\n");
  fs.writeFileSync(path.join(fixtureHost, "guest/.dockerignore"), "README.md\n");
  fs.writeFileSync(path.join(fixtureHost, "guest/fly.toml"), 'app = "local-test-guests"\n');
  fs.writeFileSync(path.join(fixtureHost, "guest/agent.js"), "guest agent\n");
  const git = (...args) => execFileSync("git", args, { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const noHooks = `core.hooksPath=${path.join(tempDir, "no-hooks")}`;
  const commit = (message) => git("-c", "user.name=Release Test", "-c", "user.email=release-test@example.invalid", "-c", noHooks, "commit", "-m", message);
  git("init");
  git("add", "preview-host");
  commit("fixture");
  const committedSha = git("rev-parse", "HEAD");
  // H06: an offline bare repository stands in for GitHub, so the deploy gate
  // runs its real fetch and ancestry commands without network or Fly access.
  const originDir = path.join(tempDir, "origin.git");
  execFileSync("git", ["init", "--bare", "--quiet", originDir], { stdio: "ignore" });
  git("remote", "add", "origin", originDir);
  // Push by path, not by remote name, so only the gate's own fetch can move origin/*.
  const publish = (...branches) => git("-c", noHooks, "push", "--quiet", originDir, ...branches.map((branch) => `HEAD:refs/heads/${branch}`));
  publish("preview", "master");
  fs.writeFileSync(path.join(fixtureHost, "README.md"), "unrelated local note");
  fs.writeFileSync(path.join(repoDir, "unrelated.txt"), "unrelated local change");
  fs.mkdirSync(path.join(fixtureHost, "node_modules"));
  fs.writeFileSync(path.join(fixtureHost, "node_modules/local.txt"), "must not upload");
  const deployment = prepareDeployment(fixtureHost);
  try {
    assert.equal(deployment.sourceSha, committedSha);
    assert.equal(fs.readFileSync(path.join(deployment.contextDir, "src/server.js"), "utf8"), "committed source\n");
    assert.ok(!fs.existsSync(path.join(deployment.contextDir, "node_modules")));
    assert.ok(!fs.existsSync(path.join(deployment.contextDir, "README.md")));
    fs.writeFileSync(path.join(fixtureHost, "src/server.js"), "changed after snapshot\n");
    assert.equal(fs.readFileSync(path.join(deployment.contextDir, "src/server.js"), "utf8"), "committed source\n", "upload is an immutable snapshot of the identified commit");
    assert.throws(() => prepareDeployment(fixtureHost), /uncommitted changes/);
    fs.writeFileSync(path.join(fixtureHost, "src/server.js"), "committed source\n");
    fs.writeFileSync(path.join(fixtureHost, "src/untracked.js"), "uncommitted build input");
    assert.throws(() => prepareDeployment(fixtureHost), /uncommitted changes/);
  } finally {
    fs.rmSync(deployment.contextDir, { recursive: true, force: true });
  }
  fs.rmSync(path.join(fixtureHost, "src/untracked.js"));
  let uploadedContext;
  const logs = [];
  const warnings = [];
  // H22: these H06 cases run with the guest image already current, so the
  // deploy is the host step alone (the guest step is tested in
  // test-guest-release.mjs).
  const fixtureGuestFingerprint = readGuestTree(committedSha, { readGit: gitReader(repoDir), guestDir: "preview-host/guest" }).fingerprint;
  const currentGuest = {
    imageTag: `g${fixtureGuestFingerprint.slice(0, 12)}-${committedSha.slice(0, 9)}`,
    fingerprint: fixtureGuestFingerprint.slice(0, 12),
    expectedFingerprint: fixtureGuestFingerprint.slice(0, 12),
    current: true,
  };
  const liveHealth = (sha) => async (url) => {
    assert.equal(url, "https://local-test-app.fly.dev/health", "H06: health URL comes from the deployed fly.toml");
    return { ok: true, release: { sourceSha: sha, status: "identified" }, guest: currentGuest };
  };
  const noFly = () => { throw new Error("must not call Fly"); };
  const noHealth = async () => { throw new Error("must not read health"); };
  const noNpm = () => { throw new Error("must not run npm"); };
  // H27 D5: a host deploy without a guest step first asks whether
  // PREVIEW_GUEST_IMAGE is staged (test-guest-release.mjs tests the answers).
  const secretsList = (args) => {
    if (args[0] !== "secrets" || args[1] !== "list") return null;
    assert.deepEqual(args, ["secrets", "list", "-a", "local-test-app", "--json"]);
    return { status: 0, stdout: JSON.stringify([{ name: "PREVIEW_GUEST_IMAGE", digest: "1b2c3d4e5f6a7b8c", status: "Deployed" }]) };
  };
  const fakeFly = {
    hostDir: fixtureHost,
    findExecutable: () => "local-test-fly",
    runFly: (executable, args, options) => {
      assert.equal(executable, "local-test-fly");
      const listed = secretsList(args);
      if (listed) return listed;
      assert.deepEqual(args, [
        "deploy", "--remote-only", "--config", "fly.toml",
        "--build-arg", `PREVIEW_HOST_BUILD_SHA=${committedSha}`,
        "--build-arg", `PREVIEW_HOST_GUEST_FINGERPRINT=${fixtureGuestFingerprint}`,
      ]);
      uploadedContext = options.cwd;
      assert.equal(fs.readFileSync(path.join(uploadedContext, "src/server.js"), "utf8"), "committed source\n");
      return { status: 0 };
    },
    runNpm: noNpm,
    getHealth: liveHealth(committedSha),
    sleep: async () => {},
    log: (line) => logs.push(line),
    warn: (line) => warnings.push(line),
  };
  await main([], fakeFly);
  assert.ok(!fs.existsSync(uploadedContext), "successful deploy cleans temporary upload context");
  assert.ok(logs.includes("Deploy gate: source commit is in origin/preview."), "H06: a commit in origin/preview passes the gate");
  assert.ok(logs.some((line) => line.startsWith("Verified:")), "H06: deploy ends with a verified live release");
  await assert.rejects(main([], {
    ...fakeFly,
    runFly: (...args) => secretsList(args[1]) ?? (fakeFly.runFly(...args), { status: 1 }),
  }), /Fly deploy failed/);
  assert.ok(!fs.existsSync(uploadedContext), "failed deploy cleans temporary upload context");
  await main(["--dry-run"], { ...fakeFly, findExecutable: noFly, getHealth: noHealth });
  await assert.rejects(main(["--image", "unrelated-image"]), /cannot be overridden/);
  await assert.rejects(main(["--dry-run", "--dry-run"], fakeFly), /cannot be overridden/);

  // H06: Fly's own success is not release proof; /health must name the commit.
  let healthReads = 0;
  let sleeps = 0;
  await assert.rejects(main([], {
    ...fakeFly,
    getHealth: async () => { healthReads += 1; return { release: { sourceSha: "d".repeat(40), status: "identified" }, guest: currentGuest }; },
    sleep: async () => { sleeps += 1; },
  }), new RegExp(`does not report ${committedSha} \\(release\\.sourceSha d{40}\\)`));
  assert.equal(healthReads, 7, "H06: a mismatch is retried before failing (H22: after one read that compares the guest image)");
  assert.equal(sleeps, 5);
  assert.ok(!fs.existsSync(uploadedContext), "release mismatch still cleans temporary upload context");
  await assert.rejects(assertLiveRelease(committedSha, "https://h.example/health", {
    getHealth: async () => ({ release: { sourceSha: null, status: "unknown" } }), sleep: async () => {},
  }), /release\.sourceSha unknown/);
  await assert.rejects(assertLiveRelease(committedSha, "https://h.example/health", {
    getHealth: async () => { throw new Error("HTTP 503"); }, sleep: async () => {},
  }), /health request failed: HTTP 503/);
  let rollingReads = 0;
  await assertLiveRelease(committedSha, "https://h.example/health", {
    getHealth: async () => ({ release: { sourceSha: ++rollingReads < 3 ? "e".repeat(40) : committedSha } }),
    sleep: async () => {},
  });
  assert.equal(rollingReads, 3, "H06: the new release may appear after a short delay");
  // H22: the right host commit is not enough when the guest image must be current.
  await assert.rejects(assertLiveRelease(committedSha, "https://h.example/health", {
    getHealth: async () => ({ release: { sourceSha: committedSha }, guest: { ...currentGuest, fingerprint: "e".repeat(12), current: false } }),
    sleep: async () => {},
    requireGuestCurrent: true,
  }), new RegExp(`reports ${committedSha}, but not the guest image its source expects \\(guest\\.current false, imageTag g[a-f0-9]{12}-[a-f0-9]{9}, fingerprint e{12}`));
  await assert.rejects(assertLiveRelease(committedSha, "https://h.example/health", {
    getHealth: async () => ({ release: { sourceSha: committedSha } }), sleep: async () => {}, requireGuestCurrent: true,
  }), /not the guest image its source expects \(no guest field\)/);
  const verified = await assertLiveRelease(committedSha, "https://h.example/health", {
    getHealth: async () => ({ release: { sourceSha: committedSha }, guest: currentGuest }), sleep: async () => {}, requireGuestCurrent: true,
  });
  assert.equal(verified.guest.current, true);

  // H06: an unmerged host commit is refused unless the emergency flag is explicit.
  fs.writeFileSync(path.join(fixtureHost, "src/server.js"), "unmerged hotfix\n");
  git("add", "preview-host/src/server.js");
  commit("unmerged hotfix");
  const unmergedSha = git("rev-parse", "HEAD");
  await assert.rejects(main(["--dry-run"], { ...fakeFly, findExecutable: noFly, getHealth: noHealth }),
    new RegExp(`Deploy refused: ${unmergedSha} is not in origin/preview or origin/master.*--allow-unmerged`));
  await assert.rejects(main([], { ...fakeFly, findExecutable: noFly, getHealth: noHealth }), /Deploy refused/);
  warnings.length = 0;
  await main(["--allow-unmerged"], {
    ...fakeFly,
    runFly: (executable, args) => {
      const listed = secretsList(args);
      if (listed) return listed;
      assert.ok(args.includes(`PREVIEW_HOST_BUILD_SHA=${unmergedSha}`));
      return { status: 0 };
    },
    getHealth: liveHealth(unmergedSha),
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^WARNING: --allow-unmerged bypasses the deploy gate .*production/);
  publish("master");
  logs.length = 0;
  await main(["--dry-run"], { ...fakeFly, findExecutable: noFly, getHealth: noHealth });
  assert.ok(logs.includes("Deploy gate: source commit is in origin/master."), "H06: the gate fetches before comparing, so a fresh merge passes");

  // H06: the gate fails closed when Git cannot prove ancestry.
  const fakeGit = (statuses) => (args) => ({ status: statuses[args[0] === "fetch" ? "fetch" : args.at(-1)] ?? 1 });
  const quiet = { log: () => {}, warn: () => {} };
  assert.throws(() => assertMergedSource(committedSha, { runGit: fakeGit({ fetch: 128 }), ...quiet }), /could not fetch origin\/preview and origin\/master/);
  assert.throws(() => assertMergedSource(committedSha, { runGit: () => ({ error: new Error("spawn git ENOENT") }), ...quiet }), /could not fetch/);
  assert.throws(() => assertMergedSource(committedSha, { runGit: fakeGit({ fetch: 0, "origin/preview": 128 }), ...quiet }), /could not compare with origin\/preview/);
  assert.equal(assertMergedSource(committedSha, { runGit: fakeGit({ fetch: 0, "origin/preview": 1, "origin/master": 0 }), ...quiet }), "master");
  assert.equal(assertMergedSource(committedSha, { runGit: fakeGit({ fetch: 128 }), allowUnmerged: true, ...quiet }), null);
  console.log("OK release identity: build validation, real health route (H22 guest field), immutable Git deployment context, dirty-input rejection, H06 merged-source gate and live release check");
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
