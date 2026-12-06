/**
 * Targeted guard tests for the M#fly1 runtime changes (PR #357):
 *
 *   1. `runShellCommand` with `timeoutMs` MUST settle (kill a hung child and
 *      resolve with `timedOut: true`) — the global install queue serializes
 *      every install, so a hung install would otherwise wedge all later
 *      boots/verifies VM-wide (VADE/Codex P1).
 *   2. `runShellCommand` without a timeout keeps today's behavior.
 *   3. `sweepIdleRuntimes` is a no-op on an empty runtime table and respects
 *      the PREVIEW_HOST_RUNTIME_IDLE_STOP_MS=0 kill switch.
 *   4. `registerPreviewSocket` counts and releases viewer sockets (the
 *      "never reap a watched preview" invariant's input signal).
 *
 * Runs with plain node (no test framework — preview-host has none):
 *   node scripts/test-runtime-guards.mjs
 */
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Isolated store dir so the test never touches a real data dir.
const dataDir = mkdtempSync(join(tmpdir(), "preview-host-guard-test-"));
process.env.PREVIEW_HOST_DATA_DIR = dataDir;

const require = createRequire(import.meta.url);
const runtime = require("../src/runtime.js");
const {
  runShellCommand,
  collectInstallFailureDiagnostics,
  readLatestNpmDebugLog,
  npmLogsDirForWorkspace,
  clearWorkspaceNpmLogs,
} = runtime.__testing;

let failures = 0;
function check(label, condition) {
  if (condition) {
    console.log(`  OK    ${label}`);
  } else {
    failures += 1;
    console.error(`  FAIL  ${label}`);
  }
}

// Quote-free commands: the Windows fallback path (`cmd /d /s /c <string>`)
// mangles embedded quotes when spawn re-quotes the joined argument, and the
// production callers (npm/pnpm/yarn installs) never need embedded quotes either.
//
// An inline `node -e setTimeout(function(){},60000)` is NOT safe: runShellCommand
// runs `sh -lc <string>` on unix, where `(){}` are shell metacharacters, so sh
// mangled the expression and node exited instantly on Linux (the guard only ever
// passed on Windows cmd.exe — surfaced when this suite started running in CI,
// A#28). Run a temp SCRIPT FILE instead so the command string is just
// `node <path>` — no parens/metachars, hung on both platforms.
const hangScript = join(dataDir, "hang.mjs");
writeFileSync(hangScript, "setTimeout(() => {}, 60000)\n");
// 1. Hung child + timeoutMs → settles with timedOut/exit 124.
{
  const startedAt = Date.now();
  const result = await runShellCommand(
    `node ${hangScript}`,
    { stdio: ["ignore", "pipe", "pipe"], timeoutMs: 1500, timeoutLabel: "Guard test" },
  );
  check("hung command settles via timeoutMs", Date.now() - startedAt < 30_000);
  check("timeout resolves timedOut=true", result.timedOut === true);
  check("timeout resolves non-zero exit code", result.exitCode !== 0);
  check(
    "timeout output mentions the kill",
    /timed out after/.test(result.output ?? ""),
  );
}

// 2. Normal command without timeout — unchanged contract.
{
  const result = await runShellCommand("node -p 40+2", {
    stdio: ["ignore", "pipe", "pipe"],
  });
  check("plain command exits 0", result.exitCode === 0);
  check("plain command captures output", /42/.test(result.output ?? ""));
  check("plain command is not timedOut", result.timedOut === false);
}

// SM-035 process E2E: a real child dying of SIGTERM/SIGKILL, not just classify().
// Production spawns `sh -lc`, so a killed node reports as the shell's 128+n.
{
  const termScript = join(dataDir, "self-term.mjs");
  writeFileSync(
    termScript,
    "setTimeout(() => process.kill(process.pid, 'SIGTERM'), 50);\nsetTimeout(() => {}, 60000);\n",
  );
  const termResult = await runShellCommand(`node ${termScript}`, {
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (process.platform === "win32") {
    check(
      "self-SIGTERM child exits non-zero on Windows",
      termResult.exitCode !== 0 || Boolean(termResult.signal),
    );
  } else {
    check(
      "self-SIGTERM child is observed as SIGTERM (signal or shell 143)",
      termResult.signal === "SIGTERM" || termResult.exitCode === 143,
    );
    check(
      "self-SIGTERM classifies as killed_by_signal:SIGTERM",
      runtime.__testing.classifyInstallFailure(
        termResult.output,
        termResult.exitCode,
        termResult.signal,
      ) === "killed_by_signal:SIGTERM",
    );
  }

  const killScript = join(dataDir, "self-kill.mjs");
  writeFileSync(
    killScript,
    "setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50);\nsetTimeout(() => {}, 60000);\n",
  );
  const killResult = await runShellCommand(`node ${killScript}`, {
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (process.platform === "win32") {
    check(
      "self-SIGKILL child exits non-zero on Windows",
      killResult.exitCode !== 0 || Boolean(killResult.signal),
    );
  } else {
    check(
      "self-SIGKILL child is observed as SIGKILL (signal or shell 137)",
      killResult.signal === "SIGKILL" || killResult.exitCode === 137,
    );
    check(
      "self-SIGKILL classifies as killed_by_signal:SIGKILL",
      runtime.__testing.classifyInstallFailure(
        killResult.output,
        killResult.exitCode,
        killResult.signal,
      ) === "killed_by_signal:SIGKILL",
    );
  }
}

// 3. Idle sweep no-op + kill switch.
{
  const swept = await runtime.sweepIdleRuntimes();
  check("idle sweep on empty table stops nothing", swept.stoppedRuntimes === 0);
}

// 4. Preview-socket viewer counting.
{
  const { registerPreviewSocket, activePreviewSocketCount } = runtime.__testing;
  const socket = new EventEmitter();
  registerPreviewSocket("guard-chat", socket);
  check("open socket counts as viewer", activePreviewSocketCount("guard-chat") === 1);
  socket.emit("close");
  check("closed socket releases viewer", activePreviewSocketCount("guard-chat") === 0);
}

// 5. Repeated unexpected clean exits are bounded per session+version window.
//    Before this guard every proxy refresh queued another boot and each boot
//    rewrote readiness to `starting`, so the app never received a failure.
{
  const {
    classifyRuntimeCleanExitLoop,
    RUNTIME_CLEAN_EXIT_LIMIT,
    RUNTIME_CLEAN_EXIT_WINDOW_MS,
  } = runtime.__testing;
  let timestamps = [];
  const startedAt = 1_000_000;
  for (let index = 0; index < RUNTIME_CLEAN_EXIT_LIMIT; index += 1) {
    const result = classifyRuntimeCleanExitLoop({
      timestamps,
      now: startedAt + index * 1_000,
    });
    timestamps = result.timestamps;
    check(
      `clean exit ${index + 1} has expected terminal state`,
      result.failed === (index + 1 >= RUNTIME_CLEAN_EXIT_LIMIT),
    );
  }
  const afterWindow = classifyRuntimeCleanExitLoop({
    timestamps,
    now: startedAt + RUNTIME_CLEAN_EXIT_WINDOW_MS + 5_000,
  });
  check("clean-exit window expires old attempts", afterWindow.failed === false);
  check("clean-exit window retains only the new attempt", afterWindow.timestamps.length === 1);
}

// 5a. Install attempts advance independently of file/session mutations so a
// proxy-driven recovery boot gets a fresh durable receipt identity.
{
  const { nextInstallAttemptRevision } = runtime.__testing;
  check("first install attempt starts at one", nextInstallAttemptRevision({}) === 1);
  check(
    "recovery boot advances persisted install attempt",
    nextInstallAttemptRevision({ installAttemptRevision: 7, mutationRevision: 3 }) === 8,
  );
}

// 5b. A hot patch promotes the receipt owned by the existing child. When that
// child later exits, the current patched session must be settled; the stale
// boot-time receipt must not make the exit callback silently ignore it.
{
  const {
    promoteTrackedRuntimeReceipt,
    runtimeExitOwnsStoredSession,
  } = runtime.__testing;
  const tracked = {
    lifecycleToken: "life-current",
    mutationRevision: 1,
    versionId: "v1",
  };
  const bootSession = {
    sessionId: "session-hot-patch",
    lifecycleToken: "life-current",
    mutationRevision: 1,
    versionId: "v1",
  };
  check(
    "hot patch promotes the tracked child receipt",
    promoteTrackedRuntimeReceipt(tracked, bootSession, {
      versionId: "v2",
      mutationRevision: 2,
      expectedPreviousMutationRevision: 1,
    }) === true && tracked.versionId === "v2" && tracked.mutationRevision === 2,
  );
  const patchedSession = {
    sessionId: "session-hot-patch",
    lifecycleToken: "life-current",
    mutationRevision: 2,
    versionId: "v2",
  };
  check(
    "patched child exit still owns the current stored session",
    runtimeExitOwnsStoredSession(patchedSession, tracked, patchedSession.sessionId) === true,
  );
  check(
    "boot-time receipt no longer owns the patched session",
    runtimeExitOwnsStoredSession(patchedSession, bootSession, patchedSession.sessionId) === false,
  );
}

// 6. Per-chat boot serialization (prod-incident 2026-07-03, chat e8420220):
//    concurrent `restart: true` boots must NEVER run bootRuntimeForSession
//    concurrently — the old "await existing, then run" released all waiters in
//    parallel, spawning two dev servers (EADDRINUSE) and orphaning a child
//    that held Next 16's workspace dev-lock.
{
  const { setBootRunnerForTesting } = runtime.__testing;
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const chatId = "guard-serial-chat";
  const session = {
    sessionId: "guard-serial-session",
    previewSessionId: "ps_guard-serial",
    chatId,
    versionId: "v1",
    previewUrl: `http://localhost/${chatId}`,
    status: "starting",
    lastAction: "start",
    sessionExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    filesJson: { "package.json": "{}" },
  };
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    join(dataDir, "preview-host-store.json"),
    JSON.stringify({
      sessions: { [session.sessionId]: session },
      logs: {},
      previewSessionToSession: { [session.previewSessionId]: session.sessionId },
    }),
    "utf8",
  );

  let active = 0;
  let maxActive = 0;
  let bootRuns = 0;
  setBootRunnerForTesting(async () => {
    active += 1;
    bootRuns += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 40));
    active -= 1;
    return { runtimePort: 4000 + bootRuns };
  });

  try {
    // (a) A burst of concurrent restart boots serializes (concurrency 1) and
    //     coalesces queued restarts instead of running one boot per request.
    const burst = [
      runtime.ensureRuntimeForChat(chatId, { restart: true }),
      runtime.ensureRuntimeForChat(chatId, { restart: true }),
      runtime.ensureRuntimeForChat(chatId, { restart: true }),
    ];
    const burstResults = await Promise.all(burst);
    check("restart burst never overlaps boots", maxActive === 1);
    check("restart burst coalesces queued restarts", bootRuns <= 2);
    check(
      "restart burst boots resolve with the session",
      burstResults.every((r) => r && r.session && r.runtimePort > 0),
    );

    // (b) A restart arriving MID-boot still triggers one follow-up boot
    //     (the original "restart is never dropped" guarantee).
    const before = bootRuns;
    const first = runtime.ensureRuntimeForChat(chatId, { restart: true });
    await new Promise((resolve) => setTimeout(resolve, 10)); // first is now running
    const second = runtime.ensureRuntimeForChat(chatId, { restart: true });
    await Promise.all([first, second]);
    check("mid-boot restart runs a follow-up boot", bootRuns - before === 2);
    check("mid-boot restart still never overlaps", maxActive === 1);

    // (c) Non-restart boots dedupe onto whatever is in flight.
    const beforePlain = bootRuns;
    const restartBoot = runtime.ensureRuntimeForChat(chatId, { restart: true });
    const plainBoot = runtime.ensureRuntimeForChat(chatId, {});
    check("plain boot dedupes to in-flight boot", plainBoot === restartBoot);
    await Promise.all([restartBoot, plainBoot]);
    check("deduped plain boot ran no extra boot", bootRuns - beforePlain === 1);
  } finally {
    setBootRunnerForTesting(null);
  }
}

// 6. C3: verify-job identity is bound to verified file contents, not just
//    chat/version/checks/dependency fingerprint. Two snapshots that share a
//    version and package.json but differ in page.tsx must not share a job key.
//    dependencyFingerprint remains the install-cache key.
{
  const { buildVerifyJobKey, dependencyFingerprint, filesContentFingerprint } =
    runtime.__testing;
  const packageJson = JSON.stringify({
    name: "site",
    dependencies: { next: "15.0.0", react: "19.0.0" },
  });
  const shared = {
    chatId: "chat-c3",
    versionId: "ver-c3",
    checks: ["typecheck", "lint"],
  };
  const filesA = {
    "package.json": packageJson,
    "app/page.tsx": "export default function Page(){return <main>A</main>}",
  };
  const filesB = {
    "package.json": packageJson,
    "app/page.tsx": "export default function Page(){return <main>B</main>}",
  };
  const keyA = buildVerifyJobKey({ ...shared, filesJson: filesA });
  const keyB = buildVerifyJobKey({ ...shared, filesJson: filesB });
  check("C3 verify-job key differs when page.tsx differs", keyA !== keyB);
  check(
    "C3 same snapshot keeps a stable verify-job key",
    keyA === buildVerifyJobKey({ ...shared, filesJson: { ...filesA } }),
  );
  check(
    "C3 dependency fingerprint stays shared across page.tsx edits",
    dependencyFingerprint(filesA) === dependencyFingerprint(filesB),
  );
  check(
    "C3 content fingerprint changes when page.tsx changes",
    filesContentFingerprint(filesA) !== filesContentFingerprint(filesB),
  );
  check(
    "C3 check order remains part of the job identity",
    buildVerifyJobKey({ ...shared, filesJson: filesA }) !==
      buildVerifyJobKey({ ...shared, checks: ["lint", "typecheck"], filesJson: filesA }),
  );
}

// 6b. dependencyFingerprint mixes in the install-policy token so a policy change
//    invalidates prior cached fingerprints (Codex P2 on PR #454). Same deps but
//    a different policy MUST produce a different fingerprint; identical deps +
//    policy MUST be stable.
{
  const { dependencyFingerprint } = runtime.__testing;
  const files = { "package.json": "{}", "pnpm-lock.yaml": "lockfile: 9" };
  const fp1 = dependencyFingerprint(files);
  const fp2 = dependencyFingerprint({ ...files });
  check("fingerprint is stable for identical deps+policy", fp1 === fp2);
  check("fingerprint changes when deps change", fp1 !== dependencyFingerprint({ ...files, "package.json": '{"x":1}' }));
  check(
    "fingerprint includes the install policy token",
    typeof runtime.__testing.DEPENDENCY_INSTALL_POLICY === "string" &&
      runtime.__testing.DEPENDENCY_INSTALL_POLICY.length > 0,
  );
}

// 7. ReleaseGate uses only project-local tools, keeps lint warnings advisory,
//    and classifies missing/broken lint tooling separately from user-code errors.
{
  const {
    VERIFY_COMMANDS,
    classifyLintResult,
    inspectProjectLintSetup,
    resolveInstallCommand,
  } = runtime.__testing;
  check("verify commands never invoke npx", Object.values(VERIFY_COMMANDS).every((cmd) => !/\bnpx\b/.test(cmd)));
  check("lint command resolves project-local eslint", /node_modules\/eslint\/bin\/eslint\.js/.test(VERIFY_COMMANDS.lint));

  const warning = classifyLintResult({
    exitCode: 0,
    output: "✖ 2 problems (0 errors, 2 warnings)",
  });
  check("lint warnings pass", warning.passed === true);
  check("lint warnings are advisory", warning.advisory === true && warning.warningCount === 2);
  check("lint warnings are never repairable", warning.repairable === false);

  const error = classifyLintResult({
    exitCode: 1,
    output: "✖ 1 problem (1 error, 0 warnings)",
  });
  check("lint errors block", error.passed === false);
  check("lint errors remain repairable user-code failures", error.repairable === true && error.failureKind === "code");

  const tooling = classifyLintResult({ exitCode: 2, output: "ESLint configuration failed" });
  check("lint config/tool failures block", tooling.passed === false);
  check("lint config/tool failures never enter code repair", tooling.repairable === false && tooling.failureKind === "tooling");

  const validLintFiles = {
    "package.json": JSON.stringify({ devDependencies: { eslint: "9.39.2" } }),
    "eslint.config.mjs": "export default [];",
  };
  check("canonical export owns complete lint setup", inspectProjectLintSetup(validLintFiles).ok === true);
  check(
    "missing lint config is a tooling error",
    inspectProjectLintSetup({ "package.json": validLintFiles["package.json"] }).ok === false,
  );
  check(
    "missing local eslint dependency is a tooling error",
    inspectProjectLintSetup({ "package.json": "{}", "eslint.config.mjs": "export default [];" }).ok === false,
  );

  const npmLockInstall = resolveInstallCommand({ "package-lock.json": "{}" });
  check(
    "npm lock primary and fallback include devDependencies",
    [npmLockInstall.command, npmLockInstall.fallbackCommand].every((command) =>
      /--include=dev/.test(command),
    ),
  );
  const npmInstall = resolveInstallCommand({ "package.json": "{}" });
  check(
    "npm unlocked primary and fallback include devDependencies",
    [npmInstall.command, npmInstall.fallbackCommand].every((command) =>
      /--include=dev/.test(command),
    ),
  );
  const pnpmInstall = resolveInstallCommand({ "pnpm-lock.yaml": "lockfileVersion: 9" });
  check(
    "pnpm primary and fallback include devDependencies",
    [pnpmInstall.command, pnpmInstall.fallbackCommand].every((command) =>
      /--prod=false/.test(command),
    ),
  );
  check(
    "yarn install avoids the Berry-incompatible production flag",
    !/--production(?:=|\s|$)/.test(
      [
        resolveInstallCommand({ "yarn.lock": "" }).command,
        resolveInstallCommand({ "yarn.lock": "" }).fallbackCommand,
      ].join(" "),
    ),
  );
  check(
    "verify commands only use installed project-local tooling",
    Object.values(runtime.__testing.VERIFY_COMMANDS).every(
      (command) => command.startsWith("node ./node_modules/") && !/\bnpx\b/.test(command),
    ),
  );
}

// 8. Matching dependency fingerprints are copied into an isolated verify
//    workspace and skip install. A mismatch performs the project's own install.
{
  const {
    dependencyFingerprint,
    dependencyStatePathForWorkspace,
    setVerifyRunnersForTesting,
    tryShareNodeModules,
    workspaceDirForChat,
  } = runtime.__testing;
  const chatId = "guard-dependency-reuse";
  const source = workspaceDirForChat(chatId);
  const target = join(dataDir, "copy-target");
  const filesJson = {
    "package.json": JSON.stringify({ devDependencies: { eslint: "9.39.2" } }),
    "eslint.config.mjs": "export default [];",
  };
  const fingerprint = dependencyFingerprint(filesJson);
  for (const [relativePath, contents] of [
    [["eslint", "bin", "eslint.js"], "source"],
    [["typescript", "bin", "tsc"], "source"],
    [["next", "dist", "bin", "next"], "source"],
  ]) {
    const localToolPath = join(source, "node_modules", ...relativePath);
    mkdirSync(join(localToolPath, ".."), { recursive: true });
    writeFileSync(localToolPath, contents, "utf8");
  }
  writeFileSync(
    dependencyStatePathForWorkspace(source),
    JSON.stringify({ fingerprint }),
    "utf8",
  );
  mkdirSync(target, { recursive: true });

  const copied = tryShareNodeModules({
    sourceWorkspaceDir: source,
    targetWorkspaceDir: target,
    expectedFingerprint: fingerprint,
  });
  check("matching fingerprint reuses dependencies", copied.reused === true && copied.method === "copy");
  check("verify dependency reuse is never a symlink", !lstatSync(join(target, "node_modules")).isSymbolicLink());
  writeFileSync(join(target, "node_modules", "eslint", "bin", "eslint.js"), "verify-copy", "utf8");
  check(
    "verify copy cannot mutate live node_modules",
    readFileSync(join(source, "node_modules", "eslint", "bin", "eslint.js"), "utf8") === "source",
  );
  check(
    "fingerprint mismatch refuses dependency reuse",
    tryShareNodeModules({
      sourceWorkspaceDir: source,
      targetWorkspaceDir: target,
      expectedFingerprint: dependencyFingerprint({
        ...filesJson,
        "package.json": JSON.stringify({ devDependencies: { eslint: "9.39.3" } }),
      }),
    }).reused === false,
  );

  let installRuns = 0;
  const commands = [];
  setVerifyRunnersForTesting({
    installRunner: async (workspaceDir) => {
      installRuns += 1;
      mkdirSync(join(workspaceDir, "node_modules", "eslint", "bin"), { recursive: true });
      writeFileSync(join(workspaceDir, "node_modules", "eslint", "bin", "eslint.js"), "", "utf8");
      return {
        passed: true,
        exitCode: 0,
        durationMs: 1,
        output: "installed",
        usedFallback: false,
        peerConflictDetected: false,
      };
    },
    commandRunner: async (command) => {
      commands.push(command);
      return command.includes("eslint")
        ? { exitCode: 0, output: "✖ 1 problem (0 errors, 1 warning)", timedOut: false }
        : { exitCode: 0, output: "", timedOut: false };
    },
  });
  try {
    const reused = await runtime.runVerifyJob({
      verifyId: "reuse",
      chatId,
      versionId: "v-reuse",
      filesJson,
      checks: ["typecheck", "lint", "build"],
    });
    check("matching fingerprint skips verify install", installRuns === 0);
    check(
      "F3 checks execute typecheck then lint then build",
      commands.join("|") ===
        [
          runtime.__testing.VERIFY_COMMANDS.typecheck,
          runtime.__testing.VERIFY_COMMANDS.lint,
          runtime.__testing.VERIFY_COMMANDS.build,
        ].join("|"),
    );
    const lint = reused.results.find((result) => result.check === "lint");
    check("warning-only VM lint is promotable", lint?.passed === true && lint?.advisory === true);

    commands.length = 0;
    const mismatchFiles = {
      ...filesJson,
      "package.json": JSON.stringify({
        dependencies: { next: "16.2.9" },
        devDependencies: { eslint: "9.39.2", typescript: "5.9.3" },
      }),
    };
    const mismatch = await runtime.runVerifyJob({
      verifyId: "mismatch",
      chatId: "guard-dependency-mismatch",
      versionId: "v-mismatch",
      filesJson: mismatchFiles,
      checks: ["lint"],
    });
    check("fingerprint mismatch installs project dependencies", installRuns === 1);
    check("mismatch lint used the installed local binary", mismatch.results.some((result) => result.check === "lint"));

    const missingSetup = await runtime.runVerifyJob({
      verifyId: "missing-eslint",
      chatId: "guard-missing-eslint",
      versionId: "v-missing-eslint",
      filesJson: { "package.json": "{}" },
      checks: ["lint"],
    });
    const missingLint = missingSetup.results.find((result) => result.check === "lint");
    check("missing local ESLint never false-greens", missingLint?.passed === false);
    check("missing local ESLint is non-repairable tooling failure", missingLint?.repairable === false && missingLint?.failureKind === "tooling");
    check("missing local ESLint never invokes a package runner", commands.length === 1);

    commands.length = 0;
    const missingCoreTools = await runtime.runVerifyJob({
      verifyId: "missing-core-tools",
      chatId: "guard-missing-core-tools",
      versionId: "v-missing-core-tools",
      filesJson: { "package.json": "{}" },
      checks: ["typecheck", "build"],
    });
    for (const checkName of ["typecheck", "build"]) {
      const result = missingCoreTools.results.find((entry) => entry.check === checkName);
      check(`${checkName} missing local binary never false-greens`, result?.passed === false);
      check(
        `${checkName} missing local binary is non-repairable tooling failure`,
        result?.repairable === false && result?.failureKind === "tooling",
      );
    }
    check("missing typecheck/build tooling never invokes a package runner", commands.length === 0);
  } finally {
    setVerifyRunnersForTesting();
  }
}

// 8b. Verify queue in shared mode: every job runs on this one host, so jobs
//     of DIFFERENT chats still serialize host-wide (machine mode runs them per
//     chat — locked in test-machine-isolation.mjs).
{
  const { setVerifyRunnersForTesting } = runtime.__testing;
  const started = [];
  const releases = new Map();
  setVerifyRunnersForTesting({
    jobRunner: (params) =>
      new Promise((resolve) => {
        started.push(params.verifyId);
        releases.set(params.verifyId, () => resolve({ verifyId: params.verifyId, results: [] }));
      }),
  });
  const job = (verifyId, chatId) =>
    runtime.runQueuedVerifyJob({ verifyId, chatId, versionId: "v1", filesJson: { "a.txt": chatId }, checks: ["typecheck"] });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  try {
    check("guard runs in shared mode", runtime.isMachineRuntime() === false);
    const first = job("shared-a", "guard-verify-queue-a");
    const second = job("shared-b", "guard-verify-queue-b");
    await settle();
    check("shared mode: verify jobs of different chats serialize host-wide", started.join(",") === "shared-a");
    releases.get("shared-a")();
    await first;
    await settle();
    check("shared mode: the next chat's verify starts after the previous job", started.join(",") === "shared-a,shared-b");
    releases.get("shared-b")();
    await second;
  } finally {
    setVerifyRunnersForTesting();
  }
}

// 9. Referer-fallback inputs for supported root-absolute runtime requests:
//    Next internals and generated `/api/*` calls omit the multiplexed chatId
//    prefix. Plain site routes must never match, or real 404s would be masked.
{
  const {
    APP_API_ROOT_PATH_RE,
    chatIdFromReferer,
    NEXT_INTERNAL_ROOT_PATH_RE,
  } = runtime.__testing;
  check(
    "referer with chatId prefix resolves the chatId",
    chatIdFromReferer({
      headers: { referer: "https://vm-fly-jakem.fly.dev/7e8f51e0-abc?t=1&inspect=1" },
    }) === "7e8f51e0-abc",
  );
  check("referer without a path resolves to null", chatIdFromReferer({ headers: { referer: "https://vm-fly-jakem.fly.dev/" } }) === null);
  check("missing referer resolves to null", chatIdFromReferer({ headers: {} }) === null);
  check("malformed referer resolves to null", chatIdFromReferer({ headers: { referer: "not a url" } }) === null);
  check("font path matches the Next-internal matcher", NEXT_INTERNAL_ROOT_PATH_RE.test("/__nextjs_font/geist-latin.woff2"));
  check("_next asset path matches the Next-internal matcher", NEXT_INTERNAL_ROOT_PATH_RE.test("/_next/static/media/x.woff2"));
  check("App Router API path matches the app-api matcher", APP_API_ROOT_PATH_RE.test("/api/chat"));
  check("App Router API root matches the app-api matcher", APP_API_ROOT_PATH_RE.test("/api"));
  // SM-062: Next 16.3 dopte om /_next/webpack-hmr till /_next/hmr. Missar
  // matcharen det aktuella namnet satts __sm_viewer aldrig pa socketen, och
  // reload-signalen kan inte scopas per flik. Genererade sajter kan ligga kvar
  // pa en aldre Next, sa alla tre namnen maste fangas.
  {
    const { isHmrPath, PREVIEW_HMR_PATH_SUFFIXES } = runtime.__testing;
    check("Next 16.3 /_next/hmr is recognised", isHmrPath("/chat_1/_next/hmr?id=abc"));
    check("legacy /_next/webpack-hmr still recognised", isHmrPath("/chat_1/_next/webpack-hmr?id=abc"));
    check("turbopack /_next/turbopack-hmr still recognised", isHmrPath("/chat_1/_next/turbopack-hmr"));
    check("a plain _next asset is NOT an HMR path", !isHmrPath("/chat_1/_next/static/chunk.js"));
    check("a route that merely contains hmr does NOT match", !isHmrPath("/chat_1/hmr-dashboard"));
    check(
      "the browser bootstrap list covers the same three names",
      ["/_next/hmr", "/_next/webpack-hmr", "/_next/turbopack-hmr"].every((suffix) =>
        PREVIEW_HMR_PATH_SUFFIXES.includes(suffix),
      ),
    );
    check(
      "every bootstrap suffix is also matched server-side",
      PREVIEW_HMR_PATH_SUFFIXES.every((suffix) => isHmrPath(`/chat_1${suffix}?id=abc`)),
    );
  }

  check("API-looking page path does NOT match", !APP_API_ROOT_PATH_RE.test("/apis/chat"));
  check("plain site route does NOT match the matcher", !NEXT_INTERNAL_ROOT_PATH_RE.test("/om/kontakt"));
  check("chatId-prefixed path does NOT match the matcher", !NEXT_INTERNAL_ROOT_PATH_RE.test("/7e8f51e0-abc/__nextjs_font/geist-latin.woff2"));
}

// 10. Stale-lockfile protocol (prod incident 2026-07-31, radix-ui): when the
//     app marks a mutated lockfile stale, resolveInstallCommand must run the
//     package manager WITHOUT frozen-lockfile as the PRIMARY command so the
//     newly-pinned dependency is actually installed and the lockfile updated.
{
  const { resolveInstallCommand, readStaleLockfileMarker, LOCKFILE_STALE_MARKER_PATH } =
    runtime.__testing;
  const staleMarker = JSON.stringify({
    reason: "dep-completer pinned radix-ui",
    packageManager: "pnpm",
    mutatedAt: new Date().toISOString(),
  });
  const pnpmStale = resolveInstallCommand({
    "package.json": "{}",
    "pnpm-lock.yaml": "lockfileVersion: 9",
    [LOCKFILE_STALE_MARKER_PATH]: staleMarker,
  });
  check("stale pnpm lock installs WITHOUT --frozen-lockfile", /--no-frozen-lockfile/.test(pnpmStale.command));
  check("stale pnpm lock never runs frozen as primary", !/\s--frozen-lockfile/.test(pnpmStale.command));
  check("stale pnpm lock is flagged for lockfile capture", pnpmStale.lockfileStale === true && pnpmStale.packageManager === "pnpm");

  const npmStale = resolveInstallCommand({
    "package.json": "{}",
    "package-lock.json": "{}",
    [LOCKFILE_STALE_MARKER_PATH]: staleMarker,
  });
  check("stale npm lock uses `npm install` not `npm ci`", /^npm install/.test(npmStale.command) && !/npm ci/.test(npmStale.command));

  const yarnStale = resolveInstallCommand({
    "package.json": "{}",
    "yarn.lock": "",
    [LOCKFILE_STALE_MARKER_PATH]: staleMarker,
  });
  check("stale yarn lock drops --frozen-lockfile", !/--frozen-lockfile/.test(yarnStale.command));

  // Non-stale keeps today's frozen behaviour.
  const pnpmFresh = resolveInstallCommand({ "package.json": "{}", "pnpm-lock.yaml": "lockfileVersion: 9" });
  check("fresh pnpm lock still runs frozen", /--frozen-lockfile/.test(pnpmFresh.command) && pnpmFresh.lockfileStale === false);

  check("stale marker parses shape", readStaleLockfileMarker({ [LOCKFILE_STALE_MARKER_PATH]: staleMarker })?.packageManager === "pnpm");
  check("absent stale marker is null", readStaleLockfileMarker({ "package.json": "{}" }) === null);
}

// 11. Readiness ≠ process running: the Next build-error overlay is HTTP 200
//     HTML with visible text, so waitForReady must REJECT it instead of
//     accepting it as ready (the false-green behind the incident).
{
  const { htmlLooksLikeBuildError, waitForReady } = runtime.__testing;
  const { createServer } = await import("node:http");
  const overlayHtml =
    "<!doctype html><html><head><title>Build Error</title></head><body><nextjs-portal></nextjs-portal><pre>Module not found: Can't resolve 'radix-ui'</pre></body></html>";
  const goodHtml =
    "<!doctype html><html><head><title>My site</title></head><body><main><h1>Welcome to the homepage</h1><p>Lots of real visible content here for readiness.</p></main></body></html>";

  check("overlay HTML is detected as a build error", htmlLooksLikeBuildError(overlayHtml) === true);
  check("normal HTML is not a build error", htmlLooksLikeBuildError(goodHtml) === false);

  // A HEALTHY preview whose content legitimately renders error prose (error
  // dashboards, log viewers, monitoring UIs — the kind of v0 project this host
  // serves) must NOT be flagged: generic phrases only count alongside a Next
  // dev-overlay structural marker.
  const errorDashboardHtml =
    "<!doctype html><html><head><title>Error Dashboard</title></head><body><main><h1>Incidents</h1><ul><li>Unhandled Runtime Error &mdash; 12 events</li><li>Module not found &mdash; 3 events</li></ul><p>Cannot find module errors are trending down. 0 Build Errors today.</p></main></body></html>";
  check(
    "healthy error-dashboard content is NOT a build error",
    htmlLooksLikeBuildError(errorDashboardHtml) === false,
  );
  check(
    "generic error prose alongside a Next overlay marker IS a build error",
    htmlLooksLikeBuildError(
      "<!doctype html><html><body><div data-nextjs-dialog>Unhandled Runtime Error</div></body></html>",
    ) === true,
  );
  check(
    "the Next compiler prose alone is a build error",
    htmlLooksLikeBuildError(
      "<!doctype html><html><body><h1>Failed to compile</h1><pre>./app/page.tsx</pre></body></html>",
    ) === true,
  );
  check("empty HTML is not a build error", htmlLooksLikeBuildError("") === false);

  async function withServer(html, fn) {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    try {
      return await fn(`http://127.0.0.1:${port}/`);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  let overlayRejected = false;
  let overlayMessage = "";
  await withServer(overlayHtml, async (url) => {
    try {
      await waitForReady(url);
    } catch (err) {
      overlayRejected = true;
      overlayMessage = err instanceof Error ? err.message : String(err);
    }
  });
  check("waitForReady rejects a persistent build-error overlay", overlayRejected === true);
  check("waitForReady rejection names the build error", /build error overlay/i.test(overlayMessage));

  let goodResolved = false;
  await withServer(goodHtml, async (url) => {
    try {
      await waitForReady(url);
      goodResolved = true;
    } catch {
      goodResolved = false;
    }
  });
  check("waitForReady accepts a real ready page", goodResolved === true);

  const { htmlBodyHasMeaningfulVisibleText } = require("../src/runtime/readiness-html.js");
  const pageWith = body => `<!doctype html><html><head><title>Rörmokare Lasse</title></head><body>${body}</body></html>`;
  const customerHeading = "<h1>Rörmokare <span>Lasse</span></h1>";
  const shortCustomerPage = pageWith(`<main><section>${customerHeading}</section></main>`);
  await withServer(shortCustomerPage, async (url) => {
    await waitForReady(url);
    check("a customer name as the only heading is a ready page", true);
  });
  for (const [label, body, ready] of [
    ["unmarked short loading page", "<main><h1>Loading your account</h1><p>Please wait.</p></main>", false],
    ["closed dialog", `<main><dialog>${customerHeading}</dialog></main>`, false],
    ["collapsed details", `<main><details><summary>Open</summary>${customerHeading}</details></main>`, false],
    ["unresolved Suspense fallback", `<main><!--$?--><template id=\"B:0\"></template>${customerHeading}<!--/$--></main>`, false],
    ["settled heading beside a pending widget", `<main>${customerHeading}<!--$?--><i>…</i><!--/$--></main>`, true],
    ["responsive desktop content", '<main class="hidden md:block"><p>Regular desktop content that has more than fifty visible characters.</p></main>', true],
    ["responsive short heading", `<main class="hidden md:block">${customerHeading}</main>`, true],
    ["hidden utility", `<main class="hidden">${customerHeading}</main>`, false],
    ["H06: invisible utility", `<main class="invisible">${customerHeading}</main>`, false],
    ["H06: responsive visible heading", `<main class="invisible md:visible">${customerHeading}</main>`, true],
    ["H06: print-only visible heading", `<main class="invisible print:visible">${customerHeading}</main>`, false],
    ["H06: inert subtree", `<main inert>${customerHeading}</main>`, false],
    ["screen-reader-only utility", `<main class="sr-only">${customerHeading}</main>`, false],
    ["print-only heading", `<main class="hidden print:block">${customerHeading}</main>`, false],
    ["state-dependent display", `<main data-state="closed" class="hidden data-[state=open]:block">${customerHeading}</main>`, false],
    ["print-only accessibility override", `<main class="sr-only print:not-sr-only">${customerHeading}</main>`, false],
    ["closed native hidden subtree", `<main hidden>${customerHeading}</main>`, false],
    ["empty entity-only heading", '<main><h1>&nbsp;&#8203;</h1></main>', false],
    ["hidden template", `<main><template>${customerHeading}</template></main>`, false],
    ["completed React stream", '<main><!--$?--><template id="B:0"></template><p>…</p><!--/$--></main><div hidden id="S:0"><p>This is the finished customer content streamed by React to the browser.</p></div><script>$RC("B:0","S:0")</script>', true],
  ]) check(label, htmlBodyHasMeaningfulVisibleText(pageWith(body)) === ready);

  let dashboardResolved = false;
  await withServer(errorDashboardHtml, async (url) => {
    try {
      await waitForReady(url);
      dashboardResolved = true;
    } catch {
      dashboardResolved = false;
    }
  });
  check("waitForReady accepts a healthy page that renders error prose", dashboardResolved === true);

  // Persistent empty <body> must NOT false-green, and must NOT wait out the full
  // readiness deadline either: it gets its own, much shorter window. Shrink both
  // for this guard — prod uses 600s readiness / 90s empty-body.
  const emptyHtml = '<!doctype html><html><head><title>Boot</title></head><body><div id="__next"></div></body></html>';
  const previousReadyMax = process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS;
  const previousEmptyMax = process.env.PREVIEW_HOST_RUNTIME_READY_EMPTY_BODY_MAX_MS;
  process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS = "60000";
  process.env.PREVIEW_HOST_RUNTIME_READY_EMPTY_BODY_MAX_MS = "3000";
  let emptyRejected = false;
  let emptyMessage = "";
  const emptyStartedAt = Date.now();
  try {
    await withServer(emptyHtml, async (url) => {
      try {
        await waitForReady(url);
      } catch (err) {
        emptyRejected = true;
        emptyMessage = err instanceof Error ? err.message : String(err);
      }
    });
  } finally {
    if (previousReadyMax === undefined) {
      delete process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS;
    } else {
      process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS = previousReadyMax;
    }
    if (previousEmptyMax === undefined) {
      delete process.env.PREVIEW_HOST_RUNTIME_READY_EMPTY_BODY_MAX_MS;
    } else {
      process.env.PREVIEW_HOST_RUNTIME_READY_EMPTY_BODY_MAX_MS = previousEmptyMax;
    }
  }
  const emptyElapsedMs = Date.now() - emptyStartedAt;
  check("waitForReady rejects a persistent empty HTML body", emptyRejected === true);
  check(
    "empty-body rejection names the empty-body condition",
    /empty body/i.test(emptyMessage) && /body text still empty/i.test(emptyMessage),
  );
  check(
    "empty-body rejection does not accept early (waits out its own window)",
    emptyElapsedMs >= 2500,
  );
  // The point of the separate window: a client-rendered page must fail in ~3s
  // here, not sit for the 60s readiness deadline. Without this the fix trades a
  // false-green for a ten-minute hang in prod.
  check(
    "empty-body rejection uses its OWN window, not the readiness deadline",
    emptyElapsedMs < 20_000,
  );

  // Motprov: empty during first compile, then meaningful content → ready.
  // Proves we keep polling instead of failing on the first empty responses.
  {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits += 1;
      const html = hits < 3 ? emptyHtml : goodHtml;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    let delayedReady = false;
    try {
      await waitForReady(`http://127.0.0.1:${port}/`);
      delayedReady = true;
    } catch {
      delayedReady = false;
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    check(
      "waitForReady accepts a page that fills in after empty compile polls",
      delayedReady === true && hits >= 3,
    );
  }

  // Persistent fetch failure (Next never listened) must not inherit the full
  // readiness deadline — prod sat 10 minutes on "Startar preview" (2026-08-22).
  const previousConnectMax = process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS;
  process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS = "60000";
  process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS = "3000";
  let connectRejected = false;
  let connectMessage = "";
  const connectStartedAt = Date.now();
  try {
    await waitForReady("http://127.0.0.1:1/");
  } catch (err) {
    connectRejected = true;
    connectMessage = err instanceof Error ? err.message : String(err);
  } finally {
    if (previousConnectMax === undefined) {
      delete process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS;
    } else {
      process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS = previousConnectMax;
    }
    if (previousReadyMax === undefined) {
      delete process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS;
    } else {
      process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS = previousReadyMax;
    }
  }
  const connectElapsedMs = Date.now() - connectStartedAt;
  check("waitForReady rejects a port that never accepts HTTP", connectRejected === true);
  check(
    "connect-fail rejection names the never-accepted-HTTP condition",
    /never accepted HTTP/i.test(connectMessage),
  );
  check(
    "connect-fail rejection uses its OWN window, not the readiness deadline",
    connectElapsedMs >= 2500 && connectElapsedMs < 20_000,
  );
}

// 12. PM-safe dependency postcondition: prefer the package manager's own view,
//     fail closed when a declared direct dep is missing from the installed graph.
{
  const { verifyInstalledDependencies, collectInstalledDirectDepNames } = runtime.__testing;
  const filesJson = {
    "package.json": JSON.stringify({
      dependencies: { next: "15.0.0", react: "18", "radix-ui": "^1" },
      devDependencies: { typescript: "5" },
    }),
    "package-lock.json": "{}",
  };
  const wsDir = join(dataDir, "postcond-ws");
  mkdirSync(wsDir, { recursive: true });

  const lsWithAll = JSON.stringify({
    dependencies: { next: { version: "15" }, react: { version: "18" }, "radix-ui": { version: "1" } },
    devDependencies: { typescript: { version: "5" } },
  });
  const lsMissingRadix = JSON.stringify({
    dependencies: { next: { version: "15" }, react: { version: "18" } },
    devDependencies: { typescript: { version: "5" } },
  });

  const okResult = await verifyInstalledDependencies(wsDir, filesJson, {
    packageManager: "npm",
    commandRunner: async () => ({ exitCode: 0, output: lsWithAll, timedOut: false }),
  });
  check("postcondition passes when all direct deps present (PM view)", okResult.ok === true && okResult.checkedWith === "npm-ls");

  const missingResult = await verifyInstalledDependencies(wsDir, filesJson, {
    packageManager: "npm",
    commandRunner: async () => ({ exitCode: 1, output: lsMissingRadix, timedOut: false }),
  });
  check("postcondition fails closed when a direct dep is missing", missingResult.ok === false && missingResult.missing.includes("radix-ui"));

  check(
    "collectInstalledDirectDepNames parses pnpm array shape",
    collectInstalledDirectDepNames(JSON.stringify([{ dependencies: { "radix-ui": { version: "1" } } }]), "pnpm")?.has("radix-ui") === true,
  );
  check(
    "collectInstalledDirectDepNames parses yarn tree shape",
    collectInstalledDirectDepNames('{"type":"tree","data":{"trees":[{"name":"radix-ui@1.0.0"}]}}', "yarn")?.has("radix-ui") === true,
  );
}

// 13. REPRO (old behavior false-greened): warm node_modules + stale pnpm lock +
//     a newly pinned dep. runInstallCommand must (a) NOT stamp the dependency
//     fingerprint when install exits 0 but the dep is still missing, and (b)
//     stamp it AND return the regenerated lockfile only after the postcondition
//     confirms the dep is present. On master, install exit 0 stamped the
//     fingerprint unconditionally → the missing dep was cached as "installed".
{
  const {
    runInstallCommand,
    dependencyStatePathForWorkspace,
    setBootInstallRunnersForTesting,
    LOCKFILE_STALE_MARKER_PATH,
  } = runtime.__testing;

  const filesJson = {
    "package.json": JSON.stringify({
      dependencies: { next: "15.0.0", react: "18", "react-dom": "18", "radix-ui": "^1" },
    }),
    "pnpm-lock.yaml": "lockfileVersion: 9\n# stale: missing radix-ui\n",
    [LOCKFILE_STALE_MARKER_PATH]: JSON.stringify({
      reason: "dep-completer pinned radix-ui",
      packageManager: "pnpm",
      mutatedAt: new Date().toISOString(),
    }),
  };

  // (a) install exits 0 but installs nothing (the stale-lockfile bug) → the
  //     postcondition catches the still-missing dep and the fingerprint is NOT
  //     written, so the next boot re-runs install (no false green).
  {
    const wsDir = join(dataDir, "repro-falsegreen");
    mkdirSync(join(wsDir, "node_modules"), { recursive: true }); // warm modules
    setBootInstallRunnersForTesting({
      installRunner: async () => ({
        passed: true,
        exitCode: 0,
        durationMs: 1,
        output: "Already up to date",
        usedFallback: false,
        peerConflictDetected: false,
      }),
      // PM view reports radix-ui is NOT installed (install did nothing).
      postconditionCommandRunner: async () => ({
        exitCode: 0,
        output: JSON.stringify({
          dependencies: { next: { version: "15" }, react: { version: "18" }, "react-dom": { version: "18" } },
        }),
        timedOut: false,
      }),
    });
    let threw = false;
    try {
      await runInstallCommand(wsDir, "ps_repro_a", filesJson);
    } catch {
      threw = true;
    } finally {
      setBootInstallRunnersForTesting();
    }
    check("repro(a): install exit 0 but missing dep throws", threw === true);
    check(
      "repro(a): dependency fingerprint NOT written on failed postcondition",
      !existsSync(dependencyStatePathForWorkspace(wsDir)),
    );
  }

  // (b) the fix: the non-frozen install actually installs radix-ui and
  //     regenerates the lockfile → postcondition passes, fingerprint is stamped,
  //     and the regenerated lockfile is returned for persistence.
  {
    const wsDir = join(dataDir, "repro-fixed");
    mkdirSync(join(wsDir, "node_modules"), { recursive: true });
    setBootInstallRunnersForTesting({
      installRunner: async (workspaceDir) => {
        // Simulate a real non-frozen install: materialize the dep + rewrite lock.
        mkdirSync(join(workspaceDir, "node_modules", "radix-ui"), { recursive: true });
        writeFileSync(
          join(workspaceDir, "pnpm-lock.yaml"),
          "lockfileVersion: 9\n# regenerated: includes radix-ui\n",
          "utf8",
        );
        return {
          passed: true,
          exitCode: 0,
          durationMs: 1,
          output: "pnpm install passed.",
          usedFallback: false,
          peerConflictDetected: false,
        };
      },
      postconditionCommandRunner: async () => ({
        exitCode: 0,
        output: JSON.stringify({
          dependencies: {
            next: { version: "15" },
            react: { version: "18" },
            "react-dom": { version: "18" },
            "radix-ui": { version: "1" },
          },
        }),
        timedOut: false,
      }),
    });
    let outcome = null;
    try {
      outcome = await runInstallCommand(wsDir, "ps_repro_b", filesJson);
    } finally {
      setBootInstallRunnersForTesting();
    }
    check("repro(b): fingerprint written only after postcondition passes", existsSync(dependencyStatePathForWorkspace(wsDir)));
    check("repro(b): regenerated lockfile returned for persistence", outcome?.regeneratedLockfile?.path === "pnpm-lock.yaml");
    check(
      "repro(b): regenerated lockfile content reflects the reinstall",
      /regenerated: includes radix-ui/.test(outcome?.regeneratedLockfile?.content ?? ""),
    );
    check("repro(b): stale marker cleared flag set", outcome?.staleCleared === true);
    check(
      "repro(b): install outcome carries installType=cold-install and a measured duration",
      outcome?.installType === "cold-install" &&
        typeof outcome?.durationMs === "number" &&
        outcome.durationMs >= 0 &&
        outcome.seededFrom === null,
    );
  }
}

// 14. GUARD (Bugbot finding 2): a fingerprint-match skip must NOT ignore the
//     stale-lockfile marker. A prior boot may have stamped this exact
//     fingerprint BEFORE the lockfile was marked stale, so a plain
//     fingerprint-equality early-return would skip the one non-frozen reconcile
//     forever. With the marker present, runInstallCommand must fall through to
//     the (non-frozen) install + postcondition even though the fingerprint
//     matches the prior stamp.
{
  const {
    runInstallCommand,
    dependencyFingerprint,
    dependencyStatePathForWorkspace,
    setBootInstallRunnersForTesting,
    resolveInstallCommand,
    LOCKFILE_STALE_MARKER_PATH,
  } = runtime.__testing;

  const filesJson = {
    "package.json": JSON.stringify({
      dependencies: { next: "15.0.0", react: "18", "react-dom": "18", "radix-ui": "^1" },
    }),
    "pnpm-lock.yaml": "lockfileVersion: 9\n# stale: missing radix-ui\n",
    [LOCKFILE_STALE_MARKER_PATH]: JSON.stringify({
      reason: "dep-completer pinned radix-ui after a prior fingerprint stamp",
      packageManager: "pnpm",
      mutatedAt: new Date().toISOString(),
    }),
  };

  // Sanity: the marker makes resolveInstallCommand pick the non-frozen path.
  check(
    "finding2: stale marker selects the non-frozen install command",
    resolveInstallCommand(filesJson).lockfileStale === true,
  );

  const wsDir = join(dataDir, "finding2-stale-skip");
  mkdirSync(join(wsDir, "node_modules"), { recursive: true }); // warm modules
  // Pre-stamp the SAME fingerprint a prior boot would have written — this is the
  // exact condition the plain skip would short-circuit on.
  writeFileSync(
    dependencyStatePathForWorkspace(wsDir),
    JSON.stringify({ fingerprint: dependencyFingerprint(filesJson) }, null, 2),
    "utf8",
  );

  let installRan = false;
  let postconditionRan = false;
  setBootInstallRunnersForTesting({
    installRunner: async (workspaceDir) => {
      installRan = true;
      mkdirSync(join(workspaceDir, "node_modules", "radix-ui"), { recursive: true });
      writeFileSync(
        join(workspaceDir, "pnpm-lock.yaml"),
        "lockfileVersion: 9\n# regenerated: includes radix-ui\n",
        "utf8",
      );
      return {
        passed: true,
        exitCode: 0,
        durationMs: 1,
        output: "pnpm install --no-frozen-lockfile passed.",
        usedFallback: false,
        peerConflictDetected: false,
      };
    },
    postconditionCommandRunner: async () => {
      postconditionRan = true;
      return {
        exitCode: 0,
        output: JSON.stringify({
          dependencies: {
            next: { version: "15" },
            react: { version: "18" },
            "react-dom": { version: "18" },
            "radix-ui": { version: "1" },
          },
        }),
        timedOut: false,
      };
    },
  });

  let outcome = null;
  try {
    outcome = await runInstallCommand(wsDir, "ps_finding2", filesJson);
  } finally {
    setBootInstallRunnersForTesting();
  }

  check("finding2: fingerprint match + stale marker does NOT skip install", installRan === true);
  check("finding2: postcondition runs on the forced reconcile", postconditionRan === true);
  check("finding2: install was not reported as skipped", outcome?.skipped !== true);
  check(
    "finding2: regenerated lockfile returned for persistence",
    outcome?.regeneratedLockfile?.path === "pnpm-lock.yaml",
  );
}

// Disk budget: package caches must live on the mounted volume, and a disk-full
// install must be recognised as such. Before this, npm cached into the Fly
// rootfs (`/root/.npm`) — a layer no cleanup path reclaims — and filled it to 0
// bytes free, after which every preview boot died with ENOSPC while `/data`
// still had 17 GB free (2026-07-31).
{
  const { isNoSpaceInstallFailure, sanitizedEnv, PACKAGE_CACHE_DIR, NPM_CACHE_DIR } =
    runtime.__testing;

  check(
    "package cache dir is inside the data volume",
    PACKAGE_CACHE_DIR.startsWith(dataDir),
  );

  // Each key below is the one its tool actually reads. Getting the NAME wrong
  // fails silently — the tool just keeps using its rootfs default — so these
  // assertions are the only thing standing between a typo and a wedged VM.
  // `PNPM_STORE_DIR` (no CONFIG) and a bare `YARN_CACHE_FOLDER` were exactly
  // that mistake: pnpm reads PNPM_CONFIG_*, and Yarn Berry's default global
  // cache overrides cacheFolder entirely.
  const env = sanitizedEnv();
  check("npm cache env points at the volume", env.NPM_CONFIG_CACHE === NPM_CACHE_DIR);
  check(
    "pnpm store env uses the PNPM_CONFIG_ prefix pnpm actually reads",
    String(env.PNPM_CONFIG_STORE_DIR).startsWith(dataDir),
  );
  check("yarn classic cache env points at the volume", String(env.YARN_CACHE_FOLDER).startsWith(dataDir));
  check(
    "yarn berry global folder points at the volume",
    String(env.YARN_GLOBAL_FOLDER).startsWith(dataDir),
  );
  check("corepack home points at the volume", String(env.COREPACK_HOME).startsWith(dataDir));
  check("XDG data home points at the volume", String(env.XDG_DATA_HOME).startsWith(dataDir));
  check("XDG cache home points at the volume", String(env.XDG_CACHE_HOME).startsWith(dataDir));
  check(
    "no cache env var still points at the rootfs home",
    !Object.entries(env)
      .filter(([key]) => /CACHE|STORE_DIR|COREPACK|XDG/.test(key))
      .some(([, value]) => /^\/root\//.test(String(value))),
  );

  // Allowlist-kopieringen lät en ÄRVD cache-variabel vinna över den beräknade
  // sökvägen. `NPM_CONFIG_CACHE=/root/.npm` är npm:s egen default och lätt att
  // ärva från en basbild eller ett `fly secrets`-misstag — och då är hela
  // volym-fixen ovan verkningslös utan att något test märkte det, eftersom
  // sviten körs utan variabeln satt.
  {
    const prior = process.env.NPM_CONFIG_CACHE;
    // `npm run` injicerar sin egen konfiguration som `npm_config_*` i GEMENER.
    // Windows env-namn är skiftlägesokänsliga men BEHÅLLER det skiftläge som
    // sattes först, så en tilldelning till `NPM_CONFIG_CACHE` här skulle dyka
    // upp som `npm_config_cache` i `Object.entries` och missa allowlisten —
    // varpå testet nedan hade blivit grönt utan att bevisa någonting. Radera
    // först, så äger vi skiftläget.
    const setCache = (value) => {
      delete process.env.NPM_CONFIG_CACHE;
      process.env.NPM_CONFIG_CACHE = value;
    };
    try {
      setCache("/root/.npm");
      check(
        "an inherited cache path outside the volume is ignored",
        sanitizedEnv().NPM_CONFIG_CACHE === NPM_CACHE_DIR,
      );

      // Men en ärvd sökväg som ligger PÅ volymen är ett legitimt val (t.ex.
      // fly.toml:s egen rad) och ska respekteras.
      const onVolume = join(dataDir, "package-caches", "npm-custom");
      setCache(onVolume);
      check(
        "an inherited cache path inside the volume is respected",
        sanitizedEnv().NPM_CONFIG_CACHE === onVolume,
      );

      // En syskonmapp med samma prefix ligger INTE i volymen.
      setCache(`${dataDir}-elsewhere`);
      check(
        "a sibling path that merely shares the prefix is ignored",
        sanitizedEnv().NPM_CONFIG_CACHE === NPM_CACHE_DIR,
      );
    } finally {
      delete process.env.NPM_CONFIG_CACHE;
      if (prior !== undefined) process.env.NPM_CONFIG_CACHE = prior;
    }
  }

  check(
    "npm ENOSPC output is recognised as disk-full",
    isNoSpaceInstallFailure("npm error code ENOSPC\nnpm error syscall write"),
  );
  check(
    "plain-text no-space message is recognised",
    isNoSpaceInstallFailure("Error: no space left on device"),
  );
  check(
    "an ordinary dependency failure is NOT disk-full",
    !isNoSpaceInstallFailure("npm error code ERESOLVE\nnpm error ERESOLVE unable to resolve"),
  );
  check("empty output is NOT disk-full", !isNoSpaceInstallFailure(""));
  // Hostens egen efterspelstext, nar purge-och-retry anda tog slut pa disk.
  // npm:s ursprungliga ENOSPC-rad finns da inte kvar i utskriften.
  check(
    "the host's own post-purge wording is still recognised as disk-full",
    isNoSpaceInstallFailure(
      "[disk-full] Reclaimed 512 MB of package cache and retried; still out of space.",
    ),
  );

  // SM-035: exit 254 är npm:s generiska krasch. Rotorsaken måste sitta i det
  // KASTADE felet, annars når den aldrig appens error-log och signaturen
  // `a0bc26af7689` förblir outredbar.
  {
    const { classifyInstallFailure } = runtime.__testing;
    check(
      "disk-full install is classified as no_space",
      classifyInstallFailure("npm error code ENOSPC\nnpm error syscall write", 254) === "no_space",
    );
    check(
      "peer conflict keeps its own class",
      classifyInstallFailure("npm error code ERESOLVE\nnpm error ERESOLVE unable to resolve", 1) ===
        "peer_conflict",
    );
    check(
      "an OOM-killed child is classified as out_of_memory",
      classifyInstallFailure("JavaScript heap out of memory", 134) === "out_of_memory",
    );
    // Hostens egen timeout skriver «was killed». Utan en egen klass blir varje
    // hangd install en falsk OOM — och da leder rotorsaken fel.
    check(
      "the host's own fail-fast timeout is not mistaken for an OOM",
      classifyInstallFailure(
        "[preview-host] npm install timed out after 600s and was killed (fail-fast so the install queue advances).",
        124,
      ) === "timeout",
    );
    check(
      "exit 124 alone is enough to call it a timeout",
      classifyInstallFailure("", 124) === "timeout",
    );
    check(
      "a refused connection is a network fault, not an unknown crash",
      classifyInstallFailure("npm error code ECONNREFUSED\nnpm error errno ECONNREFUSED", 1) ===
        "network",
    );
    check(
      "a dropped socket is a network fault",
      classifyInstallFailure("npm error network socket hang up", 1) === "network",
    );
    check(
      "registry timeouts are classified as network",
      classifyInstallFailure("npm error network request to https://registry.npmjs.org failed, reason: ETIMEDOUT", 1) ===
        "network",
    );
    // npm:s 404-utskrift bar registry-URL:en, sa network-monstret matade forst.
    check(
      "a missing version is not mistaken for a network fault",
      classifyInstallFailure("npm error notarget No matching version found for foo@9.9.9 ETARGET", 1) ===
        "missing_package",
    );
    check(
      "a 404 that mentions the registry URL is still a missing package",
      classifyInstallFailure(
        "npm error code E404\nnpm error 404 GET https://registry.npmjs.org/inte-ett-paket - Not found",
        1,
      ) === "missing_package",
    );
    // Det observerade fallet: barnprocessen dog innan den hann skriva något.
    // Att säga det rakt ut ÄR diagnosen — inte en restpost.
    check(
      "a silent exit 254 is reported as no_output, not unknown",
      classifyInstallFailure("", 254) === "no_output",
    );
    // Det ar SA det faktiskt ser ut i produktion: runInstallCommandWithFallback
    // byter ut tom utskrift mot den har sentineln. Ett test som bara skickar ""
    // bevisar ingenting om verkligt beteende.
    check(
      "the real captured-nothing sentinel also classifies as no_output",
      classifyInstallFailure("(No install output captured; exit 254).", 254) === "no_output",
    );
    check(
      "the fallback's two-attempt sentinel is still no_output",
      classifyInstallFailure(
        "[primary] npm install failed:\n(No install output captured; exit 254).\n\n[fallback] npm install --legacy-peer-deps failed:\n(No install output captured; exit 254).",
        254,
      ) === "no_output",
    );
    // SM-035, andra varvet: `no_output` var för brett. En OOM-dödad install och
    // en tyst npm-krasch hamnade båda där, eftersom signalen kastades bort i
    // `runShellCommand`. Nu skiljs de åt — det är hela poängen med fixen.
    check(
      "a signalled death is named, not hidden in no_output",
      classifyInstallFailure("", 1, "SIGKILL") === "killed_by_signal:SIGKILL",
    );
    check(
      "the sentinel text does not hide a signal either",
      classifyInstallFailure("(No install output captured; exit 254).", 254, "SIGKILL") ===
        "killed_by_signal:SIGKILL",
    );
    // `SIGNAL_EXIT_CODE` är en sentinel vi själva sätter, och exitkoder är
    // lagliga i hela 0–255. Ett livscykelskript som avslutar med 253 på egen
    // hand får INTE kallas dödat — en falsk kill förstör distinktionen.
    check(
      "a bare exit 253 without a signal is not called a kill",
      classifyInstallFailure("", 253) === "no_output",
    );
    check(
      "253 WITH a signal is a kill, because the signal is the authority",
      classifyInstallFailure("", 253, "SIGKILL") === "killed_by_signal:SIGKILL",
    );
    // Utan signal ska den gamla domen stå kvar — annars vore fixen en regression
    // som döpte om varje tyst krasch till en OOM.
    check(
      "a silent exit without a signal is still no_output",
      classifyInstallFailure("", 254) === "no_output",
    );
    // Hostens egen timeout dödar också med signal, men sätter exit 124 först.
    // Den får inte bli en «killed_by_signal» — då tappar vi timeout-diagnosen.
    check(
      "our own timeout keeps its class even though it kills with a signal",
      classifyInstallFailure(
        "[preview-host] npm install timed out after 600s and was killed (fail-fast so the install queue advances).",
        124,
        "SIGKILL",
      ) === "timeout",
    );
    // En full disk kan få npm dödat på vägen ut. ENOSPC är en säkrare slutsats
    // än signalen, så den ska vinna.
    check(
      "ENOSPC beats the signal",
      classifyInstallFailure("npm error code ENOSPC\nnpm error syscall write", 1, "SIGKILL") ===
        "no_space",
    );
    // V8 skriver «heap out of memory» och anropar SEDAN abort(). Processen dör
    // alltså MED signal och MED text. Ett test som bara skickar exitkod utan
    // signal bevisar därför ingenting om verkligt beteende — det var precis den
    // svagheten som lät ordningsbuggen passera första gången.
    check(
      "a V8 heap OOM keeps its own class even though it also dies by signal",
      classifyInstallFailure("JavaScript heap out of memory", 134, "SIGABRT") === "out_of_memory",
    );
    check(
      "the same holds on the shell's 128+n encoding",
      classifyInstallFailure("JavaScript heap out of memory", 134) === "out_of_memory",
    );
    // Den VANLIGA vägen: vi spawnar `sh -lc`, så en OOM-dödad npm når oss som
    // skalets egen exit 137 — inte som en signal. Den föll tidigare rakt
    // igenom till no_output, vilket gjorde SM-035 outredbar.
    check(
      "a shell-reported SIGKILL (exit 137) is recognised as a kill, not no_output",
      classifyInstallFailure("", 137) === "killed_by_signal:SIGKILL",
    );
    check(
      "a shell-reported SIGTERM is recognised too",
      classifyInstallFailure("", 143) === "killed_by_signal:SIGTERM",
    );
    // 126/127 är `sh`s egna koder, inte signaler — de får inte bli falska kills.
    check(
      "the shell's own could-not-execute codes are not mistaken for signals",
      classifyInstallFailure("", 127) === "no_output" &&
        classifyInstallFailure("something", 126) === "unknown",
    );

    check(
      "output without a known marker on 254 is an npm crash",
      classifyInstallFailure("something unexpected happened", 254) === "unknown_npm_crash",
    );
    check(
      "a non-254 unknown failure stays plain unknown",
      classifyInstallFailure("something unexpected happened", 1) === "unknown",
    );
  }

  {
    const workspace = join(dataDir, "diag-workspace");
    mkdirSync(workspace, { recursive: true });
    const isolatedLogsDir = npmLogsDirForWorkspace(workspace);
    mkdirSync(isolatedLogsDir, { recursive: true });
    const debugName = "2026-08-21-debug-0.log";
    const debugPath = join(isolatedLogsDir, debugName);
    writeFileSync(debugPath, "verbose npm-debug fixture\nexit 254\n");

    const sharedLogsDir = join(NPM_CACHE_DIR, "_logs");
    mkdirSync(sharedLogsDir, { recursive: true });
    writeFileSync(
      join(sharedLogsDir, "2026-08-21-other-chat.log"),
      "OTHER_CHAT_SECRET npm_abcdefghijklmnopqrstuvwxyz12\n",
    );

    const latest = readLatestNpmDebugLog(workspace);
    check("latest npm-debug log is the workspace-isolated file", latest?.path === debugName);
    check("latest npm-debug log does not store an absolute path", latest?.path === debugName);
    check(
      "latest npm-debug log keeps the clipped tail",
      typeof latest?.clippedContent === "string" && latest.clippedContent.includes("exit 254"),
    );
    check(
      "shared cache/_logs is never attached",
      typeof latest?.clippedContent === "string" && !latest.clippedContent.includes("OTHER_CHAT"),
    );

    const emptyWorkspace = join(dataDir, "diag-empty-workspace");
    mkdirSync(emptyWorkspace, { recursive: true });
    check(
      "a shared cache/_logs file is ignored when the workspace has no log",
      readLatestNpmDebugLog(emptyWorkspace) == null,
    );

    const huge = `HEAD_MARKER_ONLY_AT_START\n${"x".repeat(8000)}\ntoken=supersecret-value\nexit 254 tail\n`;
    writeFileSync(debugPath, huge);
    const tailed = readLatestNpmDebugLog(workspace);
    check(
      "npm-debug log is read as a bounded tail",
      typeof tailed?.clippedContent === "string" &&
        tailed.clippedContent.includes("exit 254 tail") &&
        !tailed.clippedContent.includes("HEAD_MARKER_ONLY_AT_START"),
    );
    check(
      "npm-debug log redacts credential-like tokens",
      typeof tailed?.clippedContent === "string" &&
        tailed.clippedContent.includes("token=<redacted>") &&
        !tailed.clippedContent.includes("supersecret-value"),
    );

    const diagnostics = collectInstallFailureDiagnostics({
      workspaceDir: workspace,
      exitCode: 254,
      signal: null,
      failureReason: "no_output",
    });
    check("diagnostics record the exit code", diagnostics.exitCode === 254);
    check("diagnostics record a null signal", diagnostics.signal === null);
    check("diagnostics record the failure reason", diagnostics.failureReason === "no_output");
    check(
      "diagnostics record free/total memory",
      Number.isFinite(diagnostics.memory.freeBytes) &&
        Number.isFinite(diagnostics.memory.totalBytes) &&
        diagnostics.memory.totalBytes > 0,
    );
    check(
      "diagnostics record concurrent runtime count",
      Number.isFinite(diagnostics.concurrentRuntimes) && diagnostics.concurrentRuntimes >= 0,
    );
    check(
      "diagnostics attach the latest workspace npm-debug log",
      diagnostics.npmDebugLog?.clippedContent?.includes("exit 254 tail") === true,
    );
    check(
      "diagnostics npm-debug path is a basename",
      diagnostics.npmDebugLog?.path === debugName,
    );

    const staleWorkspace = join(dataDir, "diag-stale-workspace");
    mkdirSync(staleWorkspace, { recursive: true });
    const staleLogsDir = npmLogsDirForWorkspace(staleWorkspace);
    mkdirSync(staleLogsDir, { recursive: true });
    const stalePath = join(staleLogsDir, "old-boot.log");
    writeFileSync(stalePath, "previous boot leftover\n");
    const past = Date.now() + 5_000;
    check(
      "logs older than this install are ignored",
      readLatestNpmDebugLog(staleWorkspace, { notBeforeMs: past }) == null,
    );
    clearWorkspaceNpmLogs(staleWorkspace);
    check(
      "clearing workspace npm logs removes leftover files",
      !existsSync(stalePath),
    );
  }

  // Forced purge must empty the cache tree but leave the directories usable.
  mkdirSync(join(NPM_CACHE_DIR, "_cacache"), { recursive: true });
  writeFileSync(join(NPM_CACHE_DIR, "_cacache", "blob.bin"), "x".repeat(2048));
  const purge = await runtime.cleanupPackageCaches({ force: true });
  check("forced purge reports the reclaimed size", purge.cacheBytesBefore >= 2048);
  check("forced purge removed the cached blob", !existsSync(join(NPM_CACHE_DIR, "_cacache", "blob.bin")));
  check("forced purge recreated the cache dir", existsSync(NPM_CACHE_DIR));

  // A small cache is under budget and must be kept warm.
  writeFileSync(join(NPM_CACHE_DIR, "small.bin"), "y".repeat(64));
  const keep = await runtime.cleanupPackageCaches();
  check("cache under budget is not purged", keep.purgedCache === false);
  check("cache under budget survives cleanup", existsSync(join(NPM_CACHE_DIR, "small.bin")));

  // Storage reporting must surface the cache so a full disk is diagnosable
  // from `GET /admin/storage` instead of requiring `fly ssh`.
  const described = await runtime.describePackageCacheStorage();
  check("storage report includes the cache dir", described.dir === PACKAGE_CACHE_DIR);
  check("storage report includes a byte count", Number.isFinite(described.bytes));
  const reused = await runtime.describePackageCacheStorage({ knownBytes: 4242 });
  check("storage report can reuse an already-measured size", reused.bytes === 4242);

  // The size walk is async by construction (`fsp.readdir` / `fsp.lstat`). A
  // timer-based "did the event loop tick" assertion is flaky: on a fast CI
  // host a one-file tree completes as a chain of already-resolved microtasks
  // before a 1 ms interval ever fires, even though the walk never blocked.
  // Assert the contract we can actually observe — it returns a Promise and a
  // correct byte count — and leave the non-blocking property to code review
  // of the `await fsp.*` body.
  writeFileSync(join(NPM_CACHE_DIR, "loop.bin"), "z".repeat(1024));
  const measuredPromise = runtime.directorySizeBytes(PACKAGE_CACHE_DIR);
  check(
    "directory size walk returns a Promise",
    typeof measuredPromise?.then === "function",
  );
  const measured = await measuredPromise;
  check("directory size walk returns a byte count", measured >= 1024);

  // A purge requested from outside an install (background sweep, admin
  // endpoint) must take the install slot, or it can `rm -rf` the cache out from
  // under an in-flight `npm install` and fail it with a bogus ENOENT.
  const { runInInstallSlot } = runtime.__testing;
  const order = [];
  const slowInstall = runInInstallSlot(async () => {
    order.push("install:start");
    await new Promise((resolve) => setTimeout(resolve, 30));
    order.push("install:end");
  });
  const purgeDuringInstall = runtime.cleanupPackageCaches({ force: true }).then(() => {
    order.push("purge");
  });
  await Promise.all([slowInstall, purgeDuringInstall]);
  check(
    "external cache purge waits for the in-flight install",
    order.join(",") === "install:start,install:end,purge",
  );

  // ...and an install's own ENOSPC purge is queued the same way (15c), so no
  // caller can reach the cache tree without the exclusive slot.
}

// 15b. Install slot pool: `PREVIEW_HOST_INSTALL_CONCURRENCY` admits N shared
//      installs at once (default 1 = the old serialized queue), cache purges
//      stay exclusive at any concurrency, a rejecting task releases its slot,
//      and garbage/oversized env values fall back to safe bounds.
{
  const { runInInstallSlot, installSlotStateForTesting } = runtime.__testing;
  const previousConcurrency = process.env.PREVIEW_HOST_INSTALL_CONCURRENCY;
  const restoreConcurrency = () => {
    if (previousConcurrency === undefined) delete process.env.PREVIEW_HOST_INSTALL_CONCURRENCY;
    else process.env.PREVIEW_HOST_INSTALL_CONCURRENCY = previousConcurrency;
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const tracked = (log, name, ms, { fail = false } = {}) => async () => {
    log.active += 1;
    log.maxActive = Math.max(log.maxActive, log.active);
    log.order.push(`${name}:start`);
    await sleep(ms);
    log.active -= 1;
    log.order.push(`${name}:end`);
    if (fail) throw new Error(`${name} failed`);
    return name;
  };

  try {
    // (a) Default (unset) keeps the serialized behaviour.
    delete process.env.PREVIEW_HOST_INSTALL_CONCURRENCY;
    check("default install concurrency is 1", installSlotStateForTesting().concurrency === 1);
    const single = { active: 0, maxActive: 0, order: [] };
    await Promise.all([
      runInInstallSlot(tracked(single, "a", 20)),
      runInInstallSlot(tracked(single, "b", 20)),
    ]);
    check("default concurrency never overlaps installs", single.maxActive === 1);

    // (b) Concurrency 2 admits two installs, never three.
    process.env.PREVIEW_HOST_INSTALL_CONCURRENCY = "2";
    check("env raises install concurrency to 2", installSlotStateForTesting().concurrency === 2);
    const dual = { active: 0, maxActive: 0, order: [] };
    const results = await Promise.all([
      runInInstallSlot(tracked(dual, "a", 30)),
      runInInstallSlot(tracked(dual, "b", 30)),
      runInInstallSlot(tracked(dual, "c", 30)),
    ]);
    check("concurrency 2 overlaps exactly two installs", dual.maxActive === 2);
    check("concurrency 2 completes every install", results.join(",") === "a,b,c");

    // (c) Exclusive purge waits for every in-flight install and blocks later
    //     shared installs until it is done (head-of-line, no starvation).
    const mixed = { active: 0, maxActive: 0, order: [] };
    const s1 = runInInstallSlot(tracked(mixed, "s1", 30));
    const s2 = runInInstallSlot(tracked(mixed, "s2", 30));
    await sleep(5); // s1 + s2 are now both running
    const purge = runInInstallSlot(
      async () => {
        mixed.order.push("purge");
        check("exclusive purge runs with no shared install active", mixed.active === 0);
      },
      { exclusive: true },
    );
    const s3 = runInInstallSlot(tracked(mixed, "s3", 5));
    await Promise.all([s1, s2, purge, s3]);
    check(
      "exclusive purge waits for both installs and gates the later one",
      mixed.order.join(",") === "s1:start,s2:start,s1:end,s2:end,purge,s3:start,s3:end",
    );

    // (d) A rejecting task releases its slot; the pool never wedges.
    const failing = { active: 0, maxActive: 0, order: [] };
    const rejected = await runInInstallSlot(tracked(failing, "boom", 5, { fail: true })).then(
      () => false,
      () => true,
    );
    check("rejecting install propagates its error", rejected === true);
    const afterFailure = await runInInstallSlot(tracked(failing, "next", 5));
    check("slot is released after a rejecting install", afterFailure === "next");
    const idle = installSlotStateForTesting();
    check(
      "pool is idle after the burst",
      idle.active === 0 && idle.exclusiveActive === false && idle.waiting === 0,
    );

    // (e) Garbage and oversized values are bounded.
    process.env.PREVIEW_HOST_INSTALL_CONCURRENCY = "0";
    check("concurrency 0 falls back to 1", installSlotStateForTesting().concurrency === 1);
    process.env.PREVIEW_HOST_INSTALL_CONCURRENCY = "abc";
    check("non-numeric concurrency falls back to 1", installSlotStateForTesting().concurrency === 1);
    process.env.PREVIEW_HOST_INSTALL_CONCURRENCY = "999";
    check("oversized concurrency is capped at 8", installSlotStateForTesting().concurrency === 8);
  } finally {
    restoreConcurrency();
  }
}

// 15c. ENOSPC retry vs. a sibling install (regression, PR #1324 review):
//      the disk-full purge inside an install must NOT drop the shared package
//      cache while another install is reading it. The install therefore holds
//      its slot per ATTEMPT and queues the purge as exclusive. Also asserts two
//      simultaneous ENOSPC installs cannot deadlock each other's purge.
{
  const { setInstallShellRunnerForTesting, NPM_CACHE_DIR } = runtime.__testing;
  const previousConcurrency = process.env.PREVIEW_HOST_INSTALL_CONCURRENCY;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const sentinel = join(NPM_CACHE_DIR, "_cacache", "sibling-tarball.bin");
  const writeSentinel = () => {
    mkdirSync(join(NPM_CACHE_DIR, "_cacache"), { recursive: true });
    writeFileSync(sentinel, "tarball");
  };
  const installFor = (command) => ({
    command,
    successLabel: `${command} passed.`,
    fallbackCommand: null,
    fallbackLogLabel: null,
    alwaysAllowFallback: false,
  });
  const NO_SPACE_OUTPUT = "npm ERR! nospc ENOSPC: no space left on device, write";

  try {
    process.env.PREVIEW_HOST_INSTALL_CONCURRENCY = "2";

    // (a) A hits ENOSPC and purges; B is mid-install and must keep its cache.
    writeSentinel();
    let diskFullAttempts = 0;
    let cacheSeenBySiblingAtEnd = null;
    setInstallShellRunnerForTesting(async (command) => {
      if (command === "sibling-install") {
        // Long enough that an unqueued purge would land inside this window.
        await sleep(80);
        cacheSeenBySiblingAtEnd = existsSync(sentinel);
        return { exitCode: 0, output: "ok" };
      }
      diskFullAttempts += 1;
      if (diskFullAttempts === 1) return { exitCode: 1, output: NO_SPACE_OUTPUT };
      return { exitCode: 0, output: "ok" };
    });

    const siblingDir = join(dataDir, "enospc-sibling");
    const diskFullDir = join(dataDir, "enospc-diskfull");
    mkdirSync(siblingDir, { recursive: true });
    mkdirSync(diskFullDir, { recursive: true });

    const [diskFullResult, siblingResult] = await Promise.all([
      runtime.__testing.runInstallCommandWithFallback(diskFullDir, installFor("disk-full-install")),
      runtime.__testing.runInstallCommandWithFallback(siblingDir, installFor("sibling-install")),
    ]);

    check(
      "ENOSPC purge does not drop the cache under a sibling install",
      cacheSeenBySiblingAtEnd === true,
    );
    check("sibling install still passes", siblingResult.passed === true);
    check("disk-full install recovers on the retry", diskFullResult.passed === true);
    check("disk-full retry actually re-ran the command", diskFullAttempts === 2);
    check("ENOSPC purge emptied the cache", !existsSync(sentinel));

    // (b) Two simultaneous ENOSPC installs each queue an exclusive purge. If a
    //     purge ever waited on a slot its own install holds, this would hang.
    writeSentinel();
    const attemptsByCommand = new Map();
    setInstallShellRunnerForTesting(async (command) => {
      const seen = (attemptsByCommand.get(command) ?? 0) + 1;
      attemptsByCommand.set(command, seen);
      await sleep(10);
      if (seen === 1) return { exitCode: 1, output: NO_SPACE_OUTPUT };
      return { exitCode: 0, output: "ok" };
    });
    const bothPurging = Promise.all([
      runtime.__testing.runInstallCommandWithFallback(diskFullDir, installFor("both-a")),
      runtime.__testing.runInstallCommandWithFallback(siblingDir, installFor("both-b")),
    ]);
    const settled = await Promise.race([
      bothPurging.then((results) => results.every((r) => r.passed)),
      sleep(5000).then(() => "timeout"),
    ]);
    check("two simultaneous ENOSPC purges do not deadlock", settled === true);

    const idle = runtime.__testing.installSlotStateForTesting();
    check(
      "install pool is idle after the ENOSPC runs",
      idle.active === 0 && idle.exclusiveActive === false && idle.waiting === 0,
    );
  } finally {
    setInstallShellRunnerForTesting(null);
    if (previousConcurrency === undefined) delete process.env.PREVIEW_HOST_INSTALL_CONCURRENCY;
    else process.env.PREVIEW_HOST_INSTALL_CONCURRENCY = previousConcurrency;
  }
}

// 16. Boot-failure cap (P2 crash-loop without error surface):
//     When install/boot fails, splash refresh + status traffic used to call
//     ensureRuntimeForChat forever. After N failures for the same version the
//     session must stay terminal `error` and refuse further boots so the app
//     can project readinessState=failed (existing preview-status → error log).
{
  const { setBootInstallRunnersForTesting, clearRuntimeStateForTesting } =
    runtime.__testing;
  // Mirror the clean-exit budget: three strikes, then terminal.
  const BOOT_FAILURE_CAP = 3;
  const chatId = "guard-boot-fail-cap";
  const sessionId = "guard-boot-fail-session";
  const previewSessionId = "ps_guard-boot-fail";
  const versionId = "v-boot-fail";

  function writeBootFailSession() {
    const session = {
      sessionId,
      previewSessionId,
      chatId,
      versionId,
      previewUrl: `http://localhost/${chatId}`,
      status: "starting",
      lastAction: "start",
      sessionExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      filesJson: {
        "package.json": JSON.stringify({
          name: "boot-fail-cap",
          private: true,
          dependencies: { next: "15.0.0", react: "18", "react-dom": "18" },
        }),
      },
    };
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      join(dataDir, "preview-host-store.json"),
      JSON.stringify({
        sessions: { [sessionId]: session },
        logs: {},
        previewSessionToSession: { [previewSessionId]: sessionId },
      }),
      "utf8",
    );
  }

  let installAttempts = 0;
  setBootInstallRunnersForTesting({
    installRunner: async () => {
      installAttempts += 1;
      return {
        passed: false,
        exitCode: 1,
        durationMs: 1,
        output: "pnpm install failed: simulated boot failure",
        usedFallback: false,
        peerConflictDetected: false,
      };
    },
  });

  // ensureRuntimeForChat clears inflightBootByChat in a trailing microtask.
  // Await one macrotask so the next call does not reuse the rejected promise
  // (same gap the 4s splash refresh has in production).
  async function ensureBootAttempt() {
    try {
      await runtime.ensureRuntimeForChat(chatId);
    } catch {
      /* boot failure expected */
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  try {
    writeBootFailSession();

    // Motprov: one failure must still be retriable — the next ensure still boots.
    await ensureBootAttempt();
    check("boot failure #1 records an install attempt", installAttempts === 1);
    const afterFirst = installAttempts;
    await ensureBootAttempt();
    check(
      "boot after fewer-than-N failures still retries",
      installAttempts === afterFirst + 1,
    );

    // Drive remaining failures up to the cap.
    while (installAttempts < BOOT_FAILURE_CAP) {
      await ensureBootAttempt();
    }
    check(
      "boot failure cap reached exactly N install attempts",
      installAttempts === BOOT_FAILURE_CAP,
    );

    const atCap = installAttempts;
    await ensureBootAttempt();
    const storeAfter = JSON.parse(
      readFileSync(join(dataDir, "preview-host-store.json"), "utf8"),
    );
    const terminal = storeAfter.sessions[sessionId];
    check(
      "boot failure cap refuses further boots",
      installAttempts === atCap,
    );
    check(
      "boot failure cap leaves session terminal error",
      terminal?.status === "error" && terminal?.readinessState === "failed",
    );
  } finally {
    setBootInstallRunnersForTesting();
    clearRuntimeStateForTesting(chatId, sessionId);
  }
}

// 17. Boot-failure budget vs the same-version repair (Bugbot finding on #799):
//     `POST /preview/session/update` resets the budget because rewriting content
//     IS the repair. Install runs for minutes, so that reset routinely lands
//     while a boot is in flight. The failing boot must count from the STORE, not
//     from the session snapshot it started with — otherwise its catch writes the
//     pre-reset strikes back, reaches the cap, and the pre-boot guard refuses
//     the very boot the update asked for.
{
  const { setBootInstallRunnersForTesting, clearRuntimeStateForTesting } = runtime.__testing;
  const chatId = "guard-boot-reset-race";
  const sessionId = "guard-boot-reset-session";
  const previewSessionId = "ps_guard-boot-reset";
  const versionId = "v-boot-reset";
  const storePath = join(dataDir, "preview-host-store.json");
  const readStore = () => JSON.parse(readFileSync(storePath, "utf8"));
  const writeStore = (data) => writeFileSync(storePath, JSON.stringify(data), "utf8");

  // Seed ONE strike short of the cap for this version.
  const seededStrikes = [Date.now() - 3_000, Date.now() - 2_000];
  mkdirSync(dataDir, { recursive: true });
  writeStore({
    sessions: {
      [sessionId]: {
        sessionId,
        previewSessionId,
        chatId,
        versionId,
        previewUrl: `http://localhost/${chatId}`,
        status: "starting",
        lastAction: "start",
        sessionExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        runtimeBootFailureVersionId: versionId,
        runtimeBootFailureTimestamps: [...seededStrikes],
        filesJson: {
          "package.json": JSON.stringify({
            name: "boot-reset-race",
            private: true,
            dependencies: { next: "15.0.0", react: "18", "react-dom": "18" },
          }),
        },
      },
    },
    logs: {},
    previewSessionToSession: { [previewSessionId]: sessionId },
  });

  let installAttempts = 0;
  let resetApplied = false;
  setBootInstallRunnersForTesting({
    installRunner: async () => {
      installAttempts += 1;
      if (!resetApplied) {
        // Mirror exactly what the update route writes to the budget when the
        // same version is rewritten — mid-install, as it happens in production.
        resetApplied = true;
        const data = readStore();
        data.sessions[sessionId].runtimeBootFailureVersionId = versionId;
        data.sessions[sessionId].runtimeBootFailureTimestamps = [];
        writeStore(data);
      }
      return {
        passed: false,
        exitCode: 1,
        durationMs: 1,
        output: "pnpm install failed: simulated failure after a mid-install reset",
        usedFallback: false,
        peerConflictDetected: false,
      };
    },
  });

  async function attemptBoot() {
    try {
      await runtime.ensureRuntimeForChat(chatId);
    } catch {
      /* boot failure expected */
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  try {
    await attemptBoot();
    const afterRace = readStore().sessions[sessionId];
    const afterRaceStrikes = Array.isArray(afterRace?.runtimeBootFailureTimestamps)
      ? afterRace.runtimeBootFailureTimestamps
      : null;
    check(
      "mid-install reset survives the failing boot's own write",
      afterRaceStrikes?.length === 1,
    );
    check(
      "the failing boot does not resurrect pre-reset strikes",
      !seededStrikes.some((stamp) => (afterRaceStrikes ?? []).includes(stamp)),
    );

    // The whole point of the reset: the repaired project must get to boot.
    const beforeRetry = installAttempts;
    await attemptBoot();
    check("a boot after a mid-install reset is not refused", installAttempts === beforeRetry + 1);

    // Motprov: with no update in between, genuine repeated failures must STILL
    // cap. The fix must not disarm the guard it protects.
    await attemptBoot();
    const atCap = installAttempts;
    await attemptBoot();
    const capped = readStore().sessions[sessionId];
    check("genuine repeated failures still reach the cap", installAttempts === atCap);
    check(
      "capped session is still terminal error",
      capped?.status === "error" && capped?.readinessState === "failed",
    );
  } finally {
    setBootInstallRunnersForTesting();
    clearRuntimeStateForTesting(chatId, sessionId);
  }
}

// SM-044: swapping the runtime under an open iframe must tell that client to
// reload. The preview URL is stable (host proxies /{chatId}/), so a leftover
// document from the previous Next process hydrates against the new process's
// HTML/JS and throws. Non-restart boots must not send an extra signal.
{
  const {
    registerPreviewSocket,
    setBootRunnerForTesting,
    clearRuntimeStateForTesting,
    markPendingPreviewClientReload,
    clearPendingPreviewClientReload,
    markPreviewSocketHandshakeComplete,
    requestPreviewClientReload,
    acknowledgePreviewClientReload,
    clearPreviewSocketCandidate,
  } = runtime.__testing;

  function fakePreviewSocket() {
    const socket = new EventEmitter();
    socket.writes = [];
    socket.destroyed = false;
    socket.writable = true;
    socket.write = (buf) => {
      socket.writes.push(Buffer.from(buf));
      return true;
    };
    return socket;
  }

  function seedReloadSession(chatId) {
    const session = {
      sessionId: `sess-${chatId}`,
      previewSessionId: `ps-${chatId}`,
      chatId,
      versionId: "v1",
      previewUrl: `http://localhost/${chatId}`,
      status: "warm_project",
      lastAction: "start",
      sessionExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      filesJson: { "package.json": "{}" },
    };
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      join(dataDir, "preview-host-store.json"),
      JSON.stringify({
        sessions: { [session.sessionId]: session },
        logs: {},
        previewSessionToSession: { [session.previewSessionId]: session.sessionId },
      }),
      "utf8",
    );
    return session;
  }

  function wroteReloadPage(socket) {
    return socket.writes.some((buf) => /reloadPage/.test(buf.toString("utf8")));
  }

  setBootRunnerForTesting(async () => ({ runtimePort: 4202 }));

  try {
    const swapChat = "guard-reload-swap";
    const swapSession = seedReloadSession(swapChat);
    const openSocket = fakePreviewSocket();
    registerPreviewSocket(swapChat, openSocket, {
      handshakeComplete: true,
      viewerId: "viewer-swap",
    });
    await runtime.ensureRuntimeForChat(swapChat, { restart: true });
    check(
      "runtime swap with an open iframe sends reloadPage on preview sockets",
      wroteReloadPage(openSocket),
    );
    clearRuntimeStateForTesting(swapChat, swapSession.sessionId);

    const keepChat = "guard-reload-keep";
    const keepSession = seedReloadSession(keepChat);
    const quietSocket = fakePreviewSocket();
    registerPreviewSocket(keepChat, quietSocket, {
      handshakeComplete: true,
      viewerId: "viewer-first-boot",
    });
    await runtime.ensureRuntimeForChat(keepChat, {});
    check(
      "true first boot without a persisted runtime stays quiet",
      quietSocket.writes.length === 0 && !wroteReloadPage(quietSocket),
    );
    clearRuntimeStateForTesting(keepChat, keepSession.sessionId);

    const coldRecoveryChat = "guard-reload-cold-recovery";
    const coldRecoverySession = seedReloadSession(coldRecoveryChat);
    const coldStorePath = join(dataDir, "preview-host-store.json");
    const coldStore = JSON.parse(readFileSync(coldStorePath, "utf8"));
    coldStore.sessions[coldRecoverySession.sessionId].runtimePort = 4203;
    writeFileSync(coldStorePath, JSON.stringify(coldStore), "utf8");
    const survivingSocket = fakePreviewSocket();
    registerPreviewSocket(coldRecoveryChat, survivingSocket, {
      handshakeComplete: true,
      viewerId: "viewer-cold-recovery",
    });
    await runtime.ensureRuntimeForChat(coldRecoveryChat);
    check(
      "cold recovery with a persisted runtime port reloads a surviving viewer",
      wroteReloadPage(survivingSocket),
    );
    clearRuntimeStateForTesting(coldRecoveryChat, coldRecoverySession.sessionId);
    clearPendingPreviewClientReload(coldRecoveryChat);

    const freshChat = "guard-reload-fresh";
    const freshSession = seedReloadSession(freshChat);
    await runtime.ensureRuntimeForChat(freshChat, { restart: true });
    const lateSocket = fakePreviewSocket();
    registerPreviewSocket(freshChat, lateSocket);
    await new Promise((resolve) => setImmediate(resolve));
    check(
      "restart without an open iframe does not leave a pending reload for later sockets",
      lateSocket.writes.length === 0,
    );
    clearRuntimeStateForTesting(freshChat, freshSession.sessionId);

    const ghostChat = "guard-reload-ghost";
    const ghostSession = seedReloadSession(ghostChat);
    const storePath = join(dataDir, "preview-host-store.json");
    const store = JSON.parse(readFileSync(storePath, "utf8"));
    store.sessions[ghostSession.sessionId].runtimePort = 4201;
    writeFileSync(storePath, JSON.stringify(store), "utf8");
    await runtime.ensureRuntimeForChat(ghostChat, { restart: true });
    const ghostSocket = fakePreviewSocket();
    registerPreviewSocket(ghostChat, ghostSocket, { handshakeComplete: true });
    check(
      "restart with a prior runtime port still delivers reload to a late HMR reconnect",
      wroteReloadPage(ghostSocket),
    );
    clearRuntimeStateForTesting(ghostChat, ghostSession.sessionId);
    clearPendingPreviewClientReload(ghostChat);

    const reconnectChat = "guard-reload-reconnect";
    markPendingPreviewClientReload(reconnectChat);
    const reconnectSocket = fakePreviewSocket();
    registerPreviewSocket(reconnectChat, reconnectSocket, { handshakeComplete: true });
    check(
      "pending reload is delivered when a socket connects after the old runtime died",
      wroteReloadPage(reconnectSocket),
    );
    clearPendingPreviewClientReload(reconnectChat);

    const multiViewerChat = "guard-reload-multi-viewer";
    const multiViewerGeneration = markPendingPreviewClientReload(multiViewerChat);
    const viewerAFirstSocket = fakePreviewSocket();
    registerPreviewSocket(multiViewerChat, viewerAFirstSocket, {
      handshakeComplete: true,
      viewerId: "viewer-a",
    });
    check(
      "viewer A receives a runtime-swap signal but remains pending until document ACK",
      wroteReloadPage(viewerAFirstSocket) &&
        runtime.__testing.hasPendingPreviewClientReload(multiViewerChat, "viewer-a") &&
        runtime.__testing.hasPendingPreviewClientReload(multiViewerChat, "viewer-b"),
    );
    viewerAFirstSocket.emit("close");
    const viewerAReconnect = fakePreviewSocket();
    registerPreviewSocket(multiViewerChat, viewerAReconnect, {
      handshakeComplete: true,
      viewerId: "viewer-a",
    });
    check(
      "accepted write plus disconnect does not consume viewer A's delivery",
      wroteReloadPage(viewerAReconnect) &&
        runtime.__testing.hasPendingPreviewClientReload(multiViewerChat, "viewer-a") &&
        runtime.__testing.hasPendingPreviewClientReload(multiViewerChat, "viewer-b"),
    );
    acknowledgePreviewClientReload(
      multiViewerChat,
      "viewer-a",
      multiViewerGeneration,
    );
    const viewerAAfterDocumentAck = fakePreviewSocket();
    registerPreviewSocket(multiViewerChat, viewerAAfterDocumentAck, {
      handshakeComplete: true,
      viewerId: "viewer-a",
    });
    check(
      "viewer A document ACK prevents a reload loop without consuming viewer B",
      viewerAAfterDocumentAck.writes.length === 0 &&
        !runtime.__testing.hasPendingPreviewClientReload(multiViewerChat, "viewer-a") &&
        runtime.__testing.hasPendingPreviewClientReload(multiViewerChat, "viewer-b"),
    );
    const viewerBFirstSocket = fakePreviewSocket();
    registerPreviewSocket(multiViewerChat, viewerBFirstSocket, {
      handshakeComplete: true,
      viewerId: "viewer-b",
    });
    check(
      "viewer B receives its own reload after viewer A has reconnected",
      wroteReloadPage(viewerBFirstSocket) &&
        runtime.__testing.hasPendingPreviewClientReload(multiViewerChat, "viewer-b"),
    );
    acknowledgePreviewClientReload(
      multiViewerChat,
      "viewer-b",
      multiViewerGeneration,
    );
    const viewerBReconnect = fakePreviewSocket();
    registerPreviewSocket(multiViewerChat, viewerBReconnect, {
      handshakeComplete: true,
      viewerId: "viewer-b",
    });
    check(
      "viewer B document ACK prevents a third stale delivery",
      viewerBReconnect.writes.length === 0 &&
        !runtime.__testing.hasPendingPreviewClientReload(multiViewerChat, "viewer-b"),
    );
    clearPendingPreviewClientReload(multiViewerChat);

    const generationBoundChat = "guard-reload-generation-bound";
    const oldGeneration = markPendingPreviewClientReload(generationBoundChat);
    const currentGeneration = markPendingPreviewClientReload(generationBoundChat);
    check(
      "a late document ACK cannot consume a newer runtime-swap generation",
      acknowledgePreviewClientReload(
        generationBoundChat,
        "viewer-generation",
        oldGeneration,
      ) === false &&
        runtime.__testing.hasPendingPreviewClientReload(
          generationBoundChat,
          "viewer-generation",
        ),
    );
    check(
      "the exact current runtime-swap generation accepts its document ACK",
      acknowledgePreviewClientReload(
        generationBoundChat,
        "viewer-generation",
        currentGeneration,
      ) === true &&
        !runtime.__testing.hasPendingPreviewClientReload(
          generationBoundChat,
          "viewer-generation",
        ),
    );
    clearPendingPreviewClientReload(generationBoundChat);

    const anonymousChat = "guard-reload-anonymous";
    markPendingPreviewClientReload(anonymousChat);
    const canonicalOpenTabViewer = runtime.__testing.previewViewerIdFromRequest(
      { headers: {} },
      "?id=next-random-open-tab-a",
      { allowHmrRequestId: true },
    );
    const canonicalOpenTabReconnect = runtime.__testing.previewViewerIdFromRequest(
      { headers: {} },
      "?id=next-random-open-tab-b",
      { allowHmrRequestId: true },
    );
    const anonymousFirst = fakePreviewSocket();
    registerPreviewSocket(anonymousChat, anonymousFirst, {
      handshakeComplete: true,
      viewerId: canonicalOpenTabViewer,
    });
    const anonymousReconnect = fakePreviewSocket();
    registerPreviewSocket(anonymousChat, anonymousReconnect, {
      handshakeComplete: true,
      viewerId: canonicalOpenTabReconnect,
    });
    check(
      "canonical open-tab random HMR ids share anonymous one-shot and cannot loop",
      canonicalOpenTabViewer === null &&
        canonicalOpenTabReconnect === null &&
        wroteReloadPage(anonymousFirst) &&
        anonymousReconnect.writes.length === 0,
    );
    clearPendingPreviewClientReload(anonymousChat);

    const proxyChat = "guard-reload-proxy-handshake";
    markPendingPreviewClientReload(proxyChat);
    const proxySocket = fakePreviewSocket();
    registerPreviewSocket(proxyChat, proxySocket, { viewerId: "viewer-handshake" });
    const preHandshake = requestPreviewClientReload(proxyChat);
    check(
      "pending reload is not written before the WebSocket handshake completes",
      preHandshake.sent === 0 &&
        proxySocket.writes.length === 0 &&
        runtime.__testing.hasPendingPreviewClientReload(proxyChat, "viewer-handshake"),
    );
    markPreviewSocketHandshakeComplete(proxyChat, proxySocket);
    check(
      "pending reload is delivered only after the proxied handshake completes",
      wroteReloadPage(proxySocket),
    );
    clearPendingPreviewClientReload(proxyChat);

    const candidateChat = "guard-reload-current-document-candidate";
    const candidateGeneration = markPendingPreviewClientReload(candidateChat);
    const candidateSocket = fakePreviewSocket();
    registerPreviewSocket(candidateChat, candidateSocket, {
      viewerId: "viewer-candidate",
      candidateGenerationToken: candidateGeneration,
      candidateDocumentId: "smd-candidate",
    });
    markPreviewSocketHandshakeComplete(candidateChat, candidateSocket);
    check(
      "current document candidate reaches 101 without receiving its own stale reload",
      candidateSocket.writes.length === 0 &&
        runtime.__testing.hasPendingPreviewClientReload(candidateChat, "viewer-candidate"),
    );
    clearPreviewSocketCandidate(candidateChat, "smd-candidate");
    requestPreviewClientReload(candidateChat);
    check(
      "aborted document candidate is released and retried exactly once",
      wroteReloadPage(candidateSocket) && candidateSocket.writes.length === 1,
    );
    clearPendingPreviewClientReload(candidateChat);

    const staleCandidateChat = "guard-reload-stale-document-candidate";
    const staleCandidateGeneration = markPendingPreviewClientReload(staleCandidateChat);
    const staleCandidateSocket = fakePreviewSocket();
    registerPreviewSocket(staleCandidateChat, staleCandidateSocket, {
      handshakeComplete: true,
      viewerId: "viewer-stale-candidate",
      candidateGenerationToken: staleCandidateGeneration,
      candidateDocumentId: "smd-stale-candidate",
    });
    check(
      "generation N candidate suppresses only generation N",
      staleCandidateSocket.writes.length === 0,
    );
    markPendingPreviewClientReload(staleCandidateChat);
    requestPreviewClientReload(staleCandidateChat);
    check(
      "generation N+1 releases generation N candidate for reload",
      wroteReloadPage(staleCandidateSocket),
    );
    clearPendingPreviewClientReload(staleCandidateChat);

    const boomChat = "guard-reload-failsafe";
    const boomSession = seedReloadSession(boomChat);
    const boomSocket = fakePreviewSocket();
    boomSocket.write = () => {
      throw new Error("write failed");
    };
    registerPreviewSocket(boomChat, boomSocket, {
      handshakeComplete: true,
      viewerId: "viewer-write-retry",
    });
    let bootThrew = false;
    try {
      await runtime.ensureRuntimeForChat(boomChat, { restart: true });
    } catch {
      bootThrew = true;
    }
    check("reload write failure does not fail the restart boot", bootThrew === false);
    check(
      "failed reload write does not acknowledge the viewer generation",
      runtime.__testing.hasPendingPreviewClientReload(boomChat, "viewer-write-retry"),
    );
    const retrySocket = fakePreviewSocket();
    registerPreviewSocket(boomChat, retrySocket, {
      handshakeComplete: true,
      viewerId: "viewer-write-retry",
    });
    check("same viewer can retry after a failed write", wroteReloadPage(retrySocket));
    clearRuntimeStateForTesting(boomChat, boomSession.sessionId);
    clearPendingPreviewClientReload(boomChat);

    check(
      "pending reload outlasts the default 10 min install timeout",
      runtime.__testing.PREVIEW_CLIENT_RELOAD_PENDING_MS >= 10 * 60 * 1000,
    );
  } finally {
    setBootRunnerForTesting(null);
  }
}

// Hot patch leaves the Next process alive, so the restart-path reload never
// runs. Confirmation is an HTML document served after the workspace write
// (`servedAt` per documentId), not a handshake-complete or recently
// reconnected HMR socket.
{
  const {
    probeReadinessAfterPatch,
    setRuntimeStateForTesting,
    clearRuntimeStateForTesting,
    registerPreviewSocket,
    markHotPatchWritten,
    clearPendingPreviewClientReload,
    hasPendingPreviewClientReload,
  } = runtime.__testing;

  const readyHtml =
    "<!doctype html><html><body><main>Current preview rendered enough meaningful text for readiness.</main></body></html>";

  function fakePreviewSocket() {
    const socket = new EventEmitter();
    socket.writes = [];
    socket.destroyed = false;
    socket.writable = true;
    socket.write = (buf) => {
      socket.writes.push(Buffer.from(buf));
      return true;
    };
    return socket;
  }

  function wroteReloadPage(socket) {
    return socket.writes.some((buf) => /reloadPage/.test(buf.toString("utf8")));
  }

  function seedHotPatchSession(chatId, versionId) {
    const session = {
      sessionId: `sess-${chatId}`,
      previewSessionId: `ps-${chatId}`,
      chatId,
      versionId,
      lifecycleToken: `life-${chatId}`,
      mutationRevision: 2,
      readinessState: "starting",
      readinessError: null,
      previewUrl: `http://localhost/${chatId}`,
      status: "running",
      lastAction: "patch",
      sessionExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      filesJson: { "app/globals.css": "body{color:red}" },
    };
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      join(dataDir, "preview-host-store.json"),
      JSON.stringify({
        sessions: { [session.sessionId]: session },
        logs: {},
        previewSessionToSession: { [session.previewSessionId]: session.sessionId },
      }),
      "utf8",
    );
    return session;
  }

  async function runSuccessfulProbe(chatId, session) {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(readyHtml, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    try {
      await probeReadinessAfterPatch({
        chatId,
        sessionId: session.sessionId,
        previewSessionId: session.previewSessionId,
        versionId: session.versionId,
        lifecycleToken: session.lifecycleToken,
        mutationRevision: session.mutationRevision,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  const previousHmrProxy = process.env.SAJTMASKIN_PREVIEW_HMR_PROXY;
  const DOC_PREWRITE = "smd_11111111-1111-4111-8111-111111111111";
  const DOC_FRESH = "smd_22222222-2222-4222-8222-222222222222";
  const DOC_STUB = "smd_33333333-3333-4333-8333-333333333333";
  const DOC_RELOADED = "smd_44444444-4444-4444-8444-444444444444";
  const DOC_RECONNECT = "smd_55555555-5555-4555-8555-555555555555";

  function restoreHmrProxyEnv() {
    if (previousHmrProxy === undefined) delete process.env.SAJTMASKIN_PREVIEW_HMR_PROXY;
    else process.env.SAJTMASKIN_PREVIEW_HMR_PROXY = previousHmrProxy;
  }

  // (i) Socket registered before the write, handshake-complete / "live" → reloadPage.
  const liveHmrChat = "guard-hot-patch-prewrite-live";
  const liveHmrSession = seedHotPatchSession(liveHmrChat, "v3");
  setRuntimeStateForTesting({
    chatId: liveHmrChat,
    sessionId: liveHmrSession.sessionId,
    previewSessionId: liveHmrSession.previewSessionId,
    lifecycleToken: liveHmrSession.lifecycleToken,
    mutationRevision: liveHmrSession.mutationRevision,
    runtimePort: 4311,
    running: true,
  });
  process.env.SAJTMASKIN_PREVIEW_HMR_PROXY = "true";
  const liveHmrSocket = fakePreviewSocket();
  registerPreviewSocket(liveHmrChat, liveHmrSocket, {
    handshakeComplete: true,
    viewerId: "viewer-live-hmr",
    documentId: DOC_PREWRITE,
    servedAt: 1_000,
    registeredAt: 1_000,
    stub: false,
  });
  markHotPatchWritten(liveHmrChat, 2_000);
  await runSuccessfulProbe(liveHmrChat, liveHmrSession);
  check(
    "pre-write live HMR socket still receives reloadPage after hot patch",
    wroteReloadPage(liveHmrSocket),
  );
  check(
    "pre-write live viewer is ACKed after reloadPage so a later ping cannot loop",
    !hasPendingPreviewClientReload(liveHmrChat, "viewer-live-hmr", DOC_PREWRITE),
  );
  check(
    "ACKing the pre-write viewer does not consume a different viewer's generation",
    hasPendingPreviewClientReload(liveHmrChat, "viewer-other-tab"),
  );
  liveHmrSocket.emit("close");
  const liveHmrPing = fakePreviewSocket();
  registerPreviewSocket(liveHmrChat, liveHmrPing, {
    handshakeComplete: true,
    viewerId: "viewer-live-hmr",
    documentId: DOC_PREWRITE,
    registeredAt: 3_000,
  });
  check(
    "same viewer reconnect after hot-patch reloadPage does not receive a second frame",
    liveHmrPing.writes.length === 0,
  );
  clearRuntimeStateForTesting(liveHmrChat, liveHmrSession.sessionId);
  clearPendingPreviewClientReload(liveHmrChat);

  // (ii)/(b) Document served after the write → ACK, no reload.
  const freshChat = "guard-hot-patch-postwrite-fresh";
  const freshSession = seedHotPatchSession(freshChat, "v3");
  setRuntimeStateForTesting({
    chatId: freshChat,
    sessionId: freshSession.sessionId,
    previewSessionId: freshSession.previewSessionId,
    lifecycleToken: freshSession.lifecycleToken,
    mutationRevision: freshSession.mutationRevision,
    runtimePort: 4314,
    running: true,
  });
  process.env.SAJTMASKIN_PREVIEW_HMR_PROXY = "true";
  markHotPatchWritten(freshChat, 1_000);
  const freshSocket = fakePreviewSocket();
  registerPreviewSocket(freshChat, freshSocket, {
    handshakeComplete: true,
    viewerId: "viewer-postwrite-fresh",
    documentId: DOC_FRESH,
    servedAt: 2_000,
    registeredAt: 2_000,
    stub: false,
  });
  await runSuccessfulProbe(freshChat, freshSession);
  check(
    "document served after the write is not document-reloaded after hot patch",
    freshSocket.writes.length === 0 && !wroteReloadPage(freshSocket),
  );
  check(
    "document served after the write is ACKed as already fresh",
    !hasPendingPreviewClientReload(freshChat, "viewer-postwrite-fresh", DOC_FRESH),
  );
  check(
    "fresh ACK does not consume a different viewer's generation",
    hasPendingPreviewClientReload(freshChat, "viewer-other-tab"),
  );
  clearRuntimeStateForTesting(freshChat, freshSession.sessionId);
  clearPendingPreviewClientReload(freshChat);

  // (iii) Stub mode (HMR proxy off): pre-write handshake-complete stub → reloadPage.
  const stubChat = "guard-hot-patch-stub";
  const stubSession = seedHotPatchSession(stubChat, "v3");
  setRuntimeStateForTesting({
    chatId: stubChat,
    sessionId: stubSession.sessionId,
    previewSessionId: stubSession.previewSessionId,
    lifecycleToken: stubSession.lifecycleToken,
    mutationRevision: stubSession.mutationRevision,
    runtimePort: 4315,
    running: true,
  });
  process.env.SAJTMASKIN_PREVIEW_HMR_PROXY = "false";
  const stubSocket = fakePreviewSocket();
  registerPreviewSocket(stubChat, stubSocket, {
    handshakeComplete: true,
    viewerId: "viewer-stub",
    documentId: DOC_STUB,
    servedAt: 1_000,
    registeredAt: 1_000,
  });
  markHotPatchWritten(stubChat, 2_000);
  await runSuccessfulProbe(stubChat, stubSession);
  check(
    "stub HMR socket (proxy off) registered before the write receives reloadPage",
    wroteReloadPage(stubSocket),
  );
  clearRuntimeStateForTesting(stubChat, stubSession.sessionId);
  clearPendingPreviewClientReload(stubChat);
  restoreHmrProxyEnv();

  // (a) Old document (servedAt < T0) whose HMR socket reconnects between
  // write and readiness must not be treated as fresh.
  const reconnectChat = "guard-hot-patch-stale-doc-reconnect";
  const reconnectSession = seedHotPatchSession(reconnectChat, "v3");
  setRuntimeStateForTesting({
    chatId: reconnectChat,
    sessionId: reconnectSession.sessionId,
    previewSessionId: reconnectSession.previewSessionId,
    lifecycleToken: reconnectSession.lifecycleToken,
    mutationRevision: reconnectSession.mutationRevision,
    runtimePort: 4317,
    running: true,
  });
  process.env.SAJTMASKIN_PREVIEW_HMR_PROXY = "true";
  markHotPatchWritten(reconnectChat, 1_000);
  const reconnectSocket = fakePreviewSocket();
  registerPreviewSocket(reconnectChat, reconnectSocket, {
    handshakeComplete: true,
    viewerId: "viewer-stale-reconnect",
    documentId: DOC_RECONNECT,
    servedAt: 500,
    registeredAt: 1_500,
    stub: false,
  });
  await runSuccessfulProbe(reconnectChat, reconnectSession);
  check(
    "pre-write document whose HMR socket reconnects after the write still receives reloadPage",
    wroteReloadPage(reconnectSocket),
  );
  clearRuntimeStateForTesting(reconnectChat, reconnectSession.sessionId);
  clearPendingPreviewClientReload(reconnectChat);
  restoreHmrProxyEnv();

  // (c) Socket without a document id is never ACK'd as fresh.
  const noDocChat = "guard-hot-patch-no-document-id";
  const noDocSession = seedHotPatchSession(noDocChat, "v3");
  setRuntimeStateForTesting({
    chatId: noDocChat,
    sessionId: noDocSession.sessionId,
    previewSessionId: noDocSession.previewSessionId,
    lifecycleToken: noDocSession.lifecycleToken,
    mutationRevision: noDocSession.mutationRevision,
    runtimePort: 4318,
    running: true,
  });
  markHotPatchWritten(noDocChat, 1_000);
  const noDocSocket = fakePreviewSocket();
  registerPreviewSocket(noDocChat, noDocSocket, {
    handshakeComplete: true,
    viewerId: "viewer-no-document",
    registeredAt: 2_000,
  });
  await runSuccessfulProbe(noDocChat, noDocSession);
  check(
    "socket without a document id is not ACK'd as fresh and receives reloadPage",
    wroteReloadPage(noDocSocket),
  );
  clearRuntimeStateForTesting(noDocChat, noDocSession.sessionId);
  clearPendingPreviewClientReload(noDocChat);

  // (iv) Late reconnect with no socket at signal time → reloadPage as before.
  const deadHmrChat = "guard-hot-patch-no-hmr";
  const deadHmrSession = seedHotPatchSession(deadHmrChat, "v3");
  setRuntimeStateForTesting({
    chatId: deadHmrChat,
    sessionId: deadHmrSession.sessionId,
    previewSessionId: deadHmrSession.previewSessionId,
    lifecycleToken: deadHmrSession.lifecycleToken,
    mutationRevision: deadHmrSession.mutationRevision,
    runtimePort: 4310,
    running: true,
  });
  markHotPatchWritten(deadHmrChat, 1_000);
  await runSuccessfulProbe(deadHmrChat, deadHmrSession);
  check(
    "hot patch readiness without an HMR socket leaves a pending viewer reload",
    hasPendingPreviewClientReload(deadHmrChat, "viewer-stale-iframe"),
  );
  const lateAfterPatch = fakePreviewSocket();
  registerPreviewSocket(deadHmrChat, lateAfterPatch, {
    handshakeComplete: true,
    viewerId: "viewer-stale-iframe",
    registeredAt: 3_000,
  });
  check(
    "late HMR reconnect after hot patch receives reloadPage (no socket at signal time)",
    wroteReloadPage(lateAfterPatch),
  );
  clearRuntimeStateForTesting(deadHmrChat, deadHmrSession.sessionId);
  clearPendingPreviewClientReload(deadHmrChat);

  // (v) Document already reloaded: a new registration of that document after
  // the write must not receive a second reloadPage.
  const reloadedChat = "guard-hot-patch-document-ack";
  const reloadedSession = seedHotPatchSession(reloadedChat, "v3");
  setRuntimeStateForTesting({
    chatId: reloadedChat,
    sessionId: reloadedSession.sessionId,
    previewSessionId: reloadedSession.previewSessionId,
    lifecycleToken: reloadedSession.lifecycleToken,
    mutationRevision: reloadedSession.mutationRevision,
    runtimePort: 4316,
    running: true,
  });
  const reloadedFirst = fakePreviewSocket();
  registerPreviewSocket(reloadedChat, reloadedFirst, {
    handshakeComplete: true,
    viewerId: "viewer-reloaded-first",
    documentId: DOC_RELOADED,
    servedAt: 1_000,
    registeredAt: 1_000,
  });
  markHotPatchWritten(reloadedChat, 2_000);
  await runSuccessfulProbe(reloadedChat, reloadedSession);
  check(
    "first pre-write socket for a document receives reloadPage",
    wroteReloadPage(reloadedFirst),
  );
  reloadedFirst.emit("close");
  const reloadedAgain = fakePreviewSocket();
  registerPreviewSocket(reloadedChat, reloadedAgain, {
    handshakeComplete: true,
    viewerId: "viewer-reloaded-again",
    documentId: DOC_RELOADED,
    registeredAt: 3_000,
  });
  check(
    "new registration of an already-reloaded document after the write is not reloaded again",
    reloadedAgain.writes.length === 0 && !wroteReloadPage(reloadedAgain),
  );
  check(
    "document ACK does not consume a different document's generation",
    hasPendingPreviewClientReload(reloadedChat, "viewer-other-doc"),
  );
  clearRuntimeStateForTesting(reloadedChat, reloadedSession.sessionId);
  clearPendingPreviewClientReload(reloadedChat);

  const failedChat = "guard-hot-patch-failed-readiness";
  const failedSession = seedHotPatchSession(failedChat, "v3");
  setRuntimeStateForTesting({
    chatId: failedChat,
    sessionId: failedSession.sessionId,
    previewSessionId: failedSession.previewSessionId,
    lifecycleToken: failedSession.lifecycleToken,
    mutationRevision: failedSession.mutationRevision,
    runtimePort: 4313,
    running: true,
  });
  const previousReadyMax = process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS;
  const previousConnectMax = process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS;
  process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS = "80";
  process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS = "40";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("ECONNREFUSED simulated after hot patch");
  };
  try {
    await probeReadinessAfterPatch({
      chatId: failedChat,
      sessionId: failedSession.sessionId,
      previewSessionId: failedSession.previewSessionId,
      versionId: failedSession.versionId,
      lifecycleToken: failedSession.lifecycleToken,
      mutationRevision: failedSession.mutationRevision,
    });
  } finally {
    globalThis.fetch = originalFetch;
    if (previousReadyMax === undefined) delete process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS;
    else process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS = previousReadyMax;
    if (previousConnectMax === undefined) {
      delete process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS;
    } else {
      process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS = previousConnectMax;
    }
  }
  const failedLate = fakePreviewSocket();
  registerPreviewSocket(failedChat, failedLate, {
    handshakeComplete: true,
    viewerId: "viewer-failed",
  });
  check(
    "failed hot-patch readiness does not mark a pending viewer reload",
    failedLate.writes.length === 0 && !hasPendingPreviewClientReload(failedChat, "viewer-failed"),
  );
  clearRuntimeStateForTesting(failedChat, failedSession.sessionId);
  clearPendingPreviewClientReload(failedChat);
}

{
  const { waitForReady } = runtime.__testing;
  const previousConnectMax = process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS;
  const previousReadyMax = process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS;
  process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS = "20000";
  process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS = "3000";
  const server = createServer((socket) => {
    void socket;
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const startedAt = Date.now();
  let hungRejected = false;
  try {
    await waitForReady(`http://127.0.0.1:${port}/`);
  } catch {
    hungRejected = true;
  } finally {
    server.close();
    if (previousConnectMax === undefined) {
      delete process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS;
    } else {
      process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS = previousConnectMax;
    }
    if (previousReadyMax === undefined) {
      delete process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS;
    } else {
      process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS = previousReadyMax;
    }
  }
  const elapsedMs = Date.now() - startedAt;
  check("waitForReady fails a TCP-accept hang within the connect window", hungRejected === true);
  check(
    "TCP-accept hang does not wait out a 90s per-fetch abort",
    elapsedMs >= 2500 && elapsedMs < 12_000,
  );
}

{
  const { clearStaleNextDevLock, setRuntimeStateForTesting, clearRuntimeStateForTesting } =
    runtime.__testing;
  const lockWs = join(dataDir, "lock-ws");
  mkdirSync(join(lockWs, ".next", "dev"), { recursive: true });
  const liveLock = join(lockWs, ".next", "dev", "lock");
  writeFileSync(liveLock, String(process.pid));
  clearStaleNextDevLock(lockWs);
  check("clearStaleNextDevLock keeps a lock whose PID is still alive", existsSync(liveLock));

  writeFileSync(liveLock, "99999999");
  clearStaleNextDevLock(lockWs);
  check("clearStaleNextDevLock removes a lock whose PID is dead", existsSync(liveLock) === false);

  writeFileSync(liveLock, "1");
  const liveSession = "session-lock-live";
  setRuntimeStateForTesting({
    sessionId: liveSession,
    chatId: "chat-lock-live",
    running: true,
    workspaceDir: lockWs,
    runtimePort: 4104,
  });
  clearStaleNextDevLock(lockWs);
  check(
    "clearStaleNextDevLock skips when a tracked child still owns the workspace",
    existsSync(liveLock),
  );
  clearRuntimeStateForTesting("chat-lock-live", liveSession);
  rmSync(lockWs, { recursive: true, force: true });
}

{
  const { stopTrackedRuntime, setRuntimeStateForTesting, clearRuntimeStateForTesting } =
    runtime.__testing;
  const boom = ["next hung compile"];
  Object.defineProperty(boom, "slice", {
    value() {
      throw new Error("flush boom");
    },
  });
  const stopSession = "session-flush-boom";
  setRuntimeStateForTesting({
    sessionId: stopSession,
    chatId: "chat-flush-boom",
    running: true,
    runtimePort: 4105,
    previewSessionId: "preview-flush-boom",
    recentOutput: boom,
  });
  const stopped = await stopTrackedRuntime(stopSession, "preview-flush-boom");
  check("stopTrackedRuntime still stops when flush throws", stopped === true);
  clearRuntimeStateForTesting("chat-flush-boom", stopSession);
}

rmSync(dataDir, { recursive: true, force: true });

if (failures > 0) {
  console.error(`[test-runtime-guards] FAILED — ${failures} check(s) failed.`);
  process.exit(1);
}
console.log("[test-runtime-guards] All guards green.");
