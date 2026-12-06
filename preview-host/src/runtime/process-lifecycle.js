"use strict";

// Processlivscykel: boot/restart-serialisering, dev-server-spawn, readiness,
// Fast Edit Lane-patchning av live-runtimen, hibernate och idle-reaper.
// Ren extraktion ur runtime.js — ingen beteendeändring.

const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { parse } = require("parse5");

const { readStoreSync } = require("./../store.js");
const {
  LOOPBACK,
  activePreviewSocketCount,
  activeVerifyChatKeys,
  clearHotPatchWritten,
  clearPreviewDocumentServedAt,
  markHotPatchWritten,
  markPendingPreviewClientReload,
  requestPreviewClientReload,
  signalPreviewClientReloadAfterHotPatch,
  appendRuntimeLog,
  findSessionByChatId,
  getSessionChatId,
  inflightBootByChat,
  isHmrProxyEnabled,
  nowIso,
  resolvePortForChat,
  runIdResolverFromSession,
  runtimeChildren,
  safeChatKey,
  sanitizedEnv,
  spawnNpm,
  updateSessionById,
} = require("./shared.js");
const {
  patchNextConfigForPreviewBasePath,
  patchTouchesStructuralPath,
  patchWorkspaceFiles,
  writeWorkspaceFiles,
} = require("./workspace-files.js");

const INSTALL_OWNED_LOCKFILES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "pnpm-lock.yml",
  "yarn.lock",
]);

function isInstallOwnedLockfile(relPath) {
  return INSTALL_OWNED_LOCKFILES.has(String(relPath || "").replace(/\\/g, "/"));
}

/**
 * After npm install, rewrite the workspace only when a same-version /patch
 * advanced mutationRevision while install ran. A blanket writeWorkspaceFiles
 * here would replace next.config.* with the raw filesJson copy and wipe the
 * basePath injection from patchNextConfigForPreviewBasePath (every `_next`
 * asset 404s) — and it used to run on every boot, even without a patch.
 *
 * Uses patchWorkspaceFiles (diff only) so an npm-regenerated lockfile that
 * is not in the workspace manifest is left alone. Lockfile keys in filesJson
 * are skipped: npm owns those on disk after install.
 */
function refreshWorkspaceAfterAdoptedPatch(chatId, workspaceDir, bootSnapshot, adoptedSession) {
  const beforeRev = readMutationRevision(bootSnapshot);
  const afterRev = readMutationRevision(adoptedSession);
  if ((afterRev ?? 0) <= (beforeRev ?? 0)) {
    return { rewritten: false, changedFiles: 0, removedPaths: 0 };
  }
  const adopted =
    adoptedSession?.filesJson && typeof adoptedSession.filesJson === "object"
      ? adoptedSession.filesJson
      : {};
  const previous =
    bootSnapshot?.filesJson && typeof bootSnapshot.filesJson === "object"
      ? bootSnapshot.filesJson
      : {};
  const changed = {};
  const removed = [];
  for (const [relPath, content] of Object.entries(adopted)) {
    if (isInstallOwnedLockfile(relPath)) continue;
    if (previous[relPath] !== content) changed[relPath] = content;
  }
  for (const relPath of Object.keys(previous)) {
    if (isInstallOwnedLockfile(relPath)) continue;
    if (!Object.prototype.hasOwnProperty.call(adopted, relPath)) removed.push(relPath);
  }
  if (isMachineRuntime()) {
    // Guest workspace: the diff goes over the agent API (next.config basePath
    // is re-applied in memory by prepareGuestFiles). Returns a promise; the
    // boot path awaits it.
    const result = {
      rewritten: true,
      changedFiles: Object.keys(changed).length,
      removedPaths: removed.length,
    };
    if (result.changedFiles === 0 && result.removedPaths === 0) return Promise.resolve(result);
    return patchWorkspaceInMachine(chatId, changed, removed).then(() => result);
  }
  if (Object.keys(changed).length > 0 || removed.length > 0) {
    patchWorkspaceFiles(chatId, changed, removed);
  }
  // Always re-inject basePath after a rewrite: the adopted next.config (if
  // any) is the raw filesJson copy. Idempotent when the file was not touched.
  patchNextConfigForPreviewBasePath(workspaceDir);
  return {
    rewritten: true,
    changedFiles: Object.keys(changed).length,
    removedPaths: removed.length,
  };
}
const { pickInstallMetricDetails, runInstallCommand } = require("./package-install.js");
// Ingen load-cykel: storage-cleanup kräver denna modul enbart via en lazy
// require inuti stopStaleRuntimes (körs långt efter att allt laddats).
const { withNoSpaceCleanupRetry } = require("./storage-cleanup.js");
const { readMutationRevision, withChatLifecycleLock } = require("../session-lifecycle.js");
// SM-080: när PREVIEW_HOST_ISOLATION=machine körs workspace, install och
// `next dev` i chattens egen Fly Machine. Hosten behåller store, boot-kedja,
// readiness och proxy; bara exekveringsplatsen byts.
const {
  isMachineRuntime,
  noteGuestActivity,
  patchWorkspaceInMachine,
  startRemoteDevServer,
  sweepIdleGuestMachines,
  syncAndInstallInMachine,
} = require("./machine-runtime.js");

/**
 * Where the proxy and readiness probes reach a tracked runtime. Shared mode:
 * the loopback port of the local child. Machine mode: the guest agent's
 * authenticated `/proxy` endpoint on the private network.
 */
function runtimeTargetForTracked(tracked, runtimePort = null) {
  if (tracked?.remoteTarget) return tracked.remoteTarget;
  const port = tracked?.port ?? runtimePort;
  if (!port) return null;
  return {
    http: `http://${LOOPBACK}:${port}`,
    ws: `ws://${LOOPBACK}:${port}`,
    headers: null,
  };
}

function runtimeTargetLabel(target) {
  return target?.http ?? "unknown runtime target";
}

const READINESS_INTERVAL_MS = 1200;
const READINESS_EMPTY_BODY_MIN_CHARS = 50;
/** Per-attempt fetch abort. The connect-fail window is wall-clock; a 90s abort would double it. */
const READINESS_FETCH_TIMEOUT_MS = 8000;

function sameSessionLifecycle(stored, snapshot) {
  return Boolean(
    stored &&
    snapshot &&
    stored.sessionId === snapshot.sessionId &&
    (stored.lifecycleToken ?? null) === (snapshot.lifecycleToken ?? null) &&
    readMutationRevision(stored) === readMutationRevision(snapshot),
  );
}

/**
 * A same-version `/patch` during an in-flight boot advances mutationRevision
 * and lastAction=patch but keeps sessionId + lifecycleToken + versionId.
 * The boot must adopt that snapshot (latest filesJson) instead of aborting
 * as PREVIEW_LIFECYCLE_SUPERSEDED — otherwise the 2026-09-08 image-repair
 * rewrite cannot land without a second full boot.
 */
function isSameVersionPatchAdoption(stored, snapshot) {
  return Boolean(
    stored &&
    snapshot &&
    stored.sessionId === snapshot.sessionId &&
    (stored.lifecycleToken ?? null) === (snapshot.lifecycleToken ?? null) &&
    stored.versionId === snapshot.versionId &&
    stored.lastAction === "patch" &&
    (readMutationRevision(stored) ?? 0) > (readMutationRevision(snapshot) ?? 0),
  );
}

function sameSessionLifecycleOrAdoptedPatch(stored, snapshot) {
  return sameSessionLifecycle(stored, snapshot) || isSameVersionPatchAdoption(stored, snapshot);
}

function currentSessionOrAdoptedPatch(session) {
  const current = findSessionByChatId(readStoreSync(), getSessionChatId(session));
  if (sameSessionLifecycleOrAdoptedPatch(current, session)) return current;
  return null;
}

function assertCurrentSessionLifecycle(session) {
  const current = currentSessionOrAdoptedPatch(session);
  if (!current) {
    const error = new Error("Preview session lifecycle was superseded during runtime boot.");
    error.code = "PREVIEW_LIFECYCLE_SUPERSEDED";
    throw error;
  }
  return current;
}

/** Read at call time so guard tests can shrink the deadline without reloading the module. */
function readinessMaxMs() {
  const parsed = parseInt(process.env.PREVIEW_HOST_RUNTIME_READY_MAX_MS ?? "180000", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 180_000;
}

/**
 * Separate, much shorter deadline for the "HTTP 200 HTML but no meaningful
 * visible body text" condition.
 *
 * Accepting an empty body after ~6s was a false-green (`preview_success` on a
 * blank page), but inheriting the FULL readiness deadline is the opposite
 * failure: `PREVIEW_HOST_RUNTIME_READY_MAX_MS` is 600 000 ms on Fly, and
 * `waitForReady` fetches HTML without executing JavaScript — so a preview that
 * renders client-side (heavy `"use client"` + effect fetching, or a text-free
 * Suspense skeleton) never gains visible text no matter how long we wait. That
 * page would sit in "Startar preview" for ten minutes before failing, which is
 * the very symptom this whole change set exists to remove.
 *
 * 90s is chosen to clear a genuinely cold first compile (the observed prod
 * cases resolved within seconds once compilation finished) while keeping the
 * failure honest and fast. Capped by the overall readiness deadline so a
 * shrunken deadline in tests still wins.
 */
function readinessEmptyBodyMaxMs() {
  const parsed = parseInt(
    process.env.PREVIEW_HOST_RUNTIME_READY_EMPTY_BODY_MAX_MS ?? "90000",
    10,
  );
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 90_000;
}

/**
 * Continuous fetch-failure window after `next dev` is spawned.
 *
 * Empty-body already has its own short deadline, but a process that never
 * binds the port (stale Next lock, hung compile, dead child) keeps throwing
 * `fetch failed` and inherited the full Fly deadline (10 minutes of
 * "Startar preview"). 90s covers a cold first listen without hiding a
 * server that will never accept HTTP.
 */
function readinessConnectFailMaxMs() {
  const parsed = parseInt(
    process.env.PREVIEW_HOST_RUNTIME_READY_CONNECT_MAX_MS ?? "90000",
    10,
  );
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 90_000;
}
// Drain-fönster mellan SIGTERM och SIGKILL när en runtime stoppas (t.ex. vid
// avsiktlig restart). Default 5000 ms = oförändrat beteende; höj för att låta
// pågående HTTP-svar hinna klart innan processen tvångsdödas (mildrar
// "socket hang up"/PU02 vid restart). Reversibelt via env.
const RUNTIME_DRAIN_MS = parseInt(process.env.PREVIEW_HOST_RUNTIME_DRAIN_MS ?? "5000", 10);
// Idle-reaper (M#fly1): en dev-runtime utan preview-trafik (HTTP eller öppen
// WebSocket från en iframe) stoppas efter detta fönster och sessionen markeras
// `hibernated`. Nästa besök bootar om den via den vanliga startsidan. Detta är
// VM-sidans skyddsnät — klientens hibernate-anrop (dold tab) är
// best-effort och når inte alltid fram, och utan reapern levde varje dev-server
// kvar till sessions-TTL:en (2 h på Fly) och trängde ut `npm install` (OOM).
// 0 eller negativt värde stänger av reapern.
const RUNTIME_IDLE_STOP_MS = parseInt(
  process.env.PREVIEW_HOST_RUNTIME_IDLE_STOP_MS ?? `${10 * 60 * 1000}`,
  10,
);
// Observability (README handoff #5): behåll en liten ringbuffert av senaste
// stdout/stderr-rader per runtime så att en tail kan ytliggöras i runtime-loggen
// vid onormal exit (i stället för att tystas helt).
const RUNTIME_OUTPUT_RING_MAX = 60;
const RUNTIME_OUTPUT_LINE_MAX = 500;
const RUNTIME_OUTPUT_EXIT_TAIL = 30;
// A dev server may exit with code 0 even though it never became ready (for
// example when Next mutates the dependency set during boot). Proxy traffic
// would otherwise restart it forever and each boot would overwrite readiness
// back to `starting`. Three unexpected clean exits for the same session+version
// within two minutes are therefore terminal until an explicit start/update
// retries the session.
const RUNTIME_CLEAN_EXIT_LIMIT = 3;
const RUNTIME_CLEAN_EXIT_WINDOW_MS = 2 * 60 * 1000;
// Install/boot failures (pnpm exit 1, postcondition, spawn) are distinct from
// clean process exits above. Splash refresh + ensureRuntimeForChat used to
// clear status back to `starting` and retry forever; three failures for the
// same version within two minutes are terminal so readinessState=failed stays
// visible to the app (preview-status → engine_version_error_logs).
const RUNTIME_BOOT_FAILURE_LIMIT = 3;
const RUNTIME_BOOT_FAILURE_WINDOW_MS = 2 * 60 * 1000;
let nextRuntimeBootId = 1;

function nextInstallAttemptRevision(session) {
  const current = Number(session?.installAttemptRevision);
  if (!Number.isSafeInteger(current) || current < 1) return 1;
  if (current >= Number.MAX_SAFE_INTEGER) {
    throw new Error("Preview install-attempt revision exhausted.");
  }
  return current + 1;
}

let beforeIdleLifecycleCheckForTesting = null;
/** Fires after `stopTrackedRuntime` and before the spawn-time lifecycle adopt. */
let afterRuntimeStopBeforeSpawnForTesting = null;
/** Optional factory that replaces `spawnNpm` so guards can avoid a real Next child. */
let spawnDevServerChildForTesting = null;

function classifyRuntimeCleanExitLoop({ timestamps, now = Date.now() }) {
  const recent = (Array.isArray(timestamps) ? timestamps : [])
    .filter((value) => Number.isFinite(value) && now - value <= RUNTIME_CLEAN_EXIT_WINDOW_MS)
    .concat(now);
  return {
    timestamps: recent,
    failed: recent.length >= RUNTIME_CLEAN_EXIT_LIMIT,
  };
}

function classifyRuntimeBootFailureLoop({ timestamps, now = Date.now(), record = true }) {
  const recent = (Array.isArray(timestamps) ? timestamps : []).filter(
    (value) => Number.isFinite(value) && now - value <= RUNTIME_BOOT_FAILURE_WINDOW_MS,
  );
  if (!record) {
    return {
      timestamps: recent,
      failed: recent.length >= RUNTIME_BOOT_FAILURE_LIMIT,
    };
  }
  const next = recent.concat(now);
  return {
    timestamps: next,
    failed: next.length >= RUNTIME_BOOT_FAILURE_LIMIT,
  };
}

function bootFailureTimestampsForSession(session) {
  if (
    session &&
    session.runtimeBootFailureVersionId === session.versionId &&
    Array.isArray(session.runtimeBootFailureTimestamps)
  ) {
    return session.runtimeBootFailureTimestamps;
  }
  return [];
}

/**
 * Re-probe readiness after a hot patch (HMR), bound to the version that was
 * patched.
 *
 * A hot patch deliberately leaves the dev process alive, so none of the boot
 * path runs — and readiness is written only by the boot path. The session
 * therefore keeps the PREVIOUS boot's `readinessState: "ready"` while Next has
 * not even recompiled the new files yet, and a patch that introduces a build
 * error stays "ready" forever: a false-green with a preview URL that renders
 * an overlay.
 *
 * The probe is version-bound in BOTH directions. The route flips readiness to
 * `starting` for the new version before this runs, and every write here is
 * guarded on `stored.versionId` still being the version we probed — so a slow
 * result belonging to an older patch can never stamp a newer version.
 */
async function probeReadinessAfterPatch({
  chatId,
  sessionId,
  previewSessionId,
  versionId,
  lifecycleToken,
  mutationRevision,
}) {
  const runtimeState = getRuntimeStateForChat(chatId);
  // Defense for the same stale-port hole as the route skip: a persisted
  // session.runtimePort is the previous child. While `booting && !running`
  // there is no tracked process, so using that port probes a dead listener
  // and can overwrite the in-flight boot's later `ready` with `failed`.
  if (runtimeState.booting || !runtimeState.running || !runtimeState.runtimePort) return;
  const runtimePort = runtimeState.runtimePort;
  if (!sessionId || !versionId) return;
  const probeLifecycle = {
    sessionId,
    lifecycleToken: lifecycleToken ?? null,
    mutationRevision: mutationRevision ?? null,
  };
  const target = runtimeTargetForTracked(
    runtimeChildren.get(runtimeState.session?.sessionId),
    runtimePort,
  );
  const url = `${target.http}/${encodeURIComponent(chatId)}/`;
  try {
    await waitForReady(url, { headers: target.headers, redirectBase: target.http });
    let applied = false;
    await updateSessionById(sessionId, (stored) => {
      if (stored.versionId !== versionId || !sameSessionLifecycle(stored, probeLifecycle)) return;
      stored.readinessState = "ready";
      stored.readinessError = null;
      stored.updatedAt = nowIso();
      applied = true;
    });
    if (applied) {
      await appendRuntimeLog(
        previewSessionId,
        `Readiness confirmed after hot patch (version ${versionId}).`,
      );
      // Same pending-reload generation as a runtime swap. Only documents
      // served after the workspace write are ACKed as already fresh;
      // pre-write / unknown documents (live, stub, or zombie) get reloadPage.
      const signaled = signalPreviewClientReloadAfterHotPatch(chatId);
      await appendRuntimeLog(
        previewSessionId,
        signaled.sent > 0
          ? `Signaled preview client reload after hot patch (${signaled.sent} open socket(s)).`
          : signaled.freshCount > 0
            ? `Hot patch ready; post-write document(s) already fresh (${signaled.freshCount}).`
            : "Hot patch ready; reload pending until HMR reconnects.",
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown readiness failure";
    let applied = false;
    await updateSessionById(sessionId, (stored) => {
      if (stored.versionId !== versionId || !sameSessionLifecycle(stored, probeLifecycle)) return;
      stored.readinessState = "failed";
      stored.readinessError = message;
      stored.updatedAt = nowIso();
      applied = true;
    });
    if (applied) {
      await appendRuntimeLog(
        previewSessionId,
        `Readiness failed after hot patch (version ${versionId}): ${message}`,
      );
    }
  }
}

/**
 * Apply a Fast Edit Lane patch to the live runtime for a chat.
 * - Structural/config change -> full restart (npm install / config reload).
 * - Runtime not running, OR a (re)boot already in flight -> force a restart boot
 *   from the merged session filesJson (caller merges before invoking this).
 * - Otherwise -> write only the changed files; leave the dev process alive.
 * - On a synchronous workspace-write failure (e.g. ENOSPC) -> return
 *   `{ mode: "error" }` so the caller can roll the session back instead of
 *   advertising a version that never actually landed on disk.
 */
function applyRuntimePatch(
  chatId,
  {
    files,
    removedPaths,
    versionId,
    mutationRevision,
    expectedPreviousMutationRevision,
    previousVersionId,
  } = {},
) {
  const changed = files && typeof files === "object" ? files : {};
  const removed = Array.isArray(removedPaths) ? removedPaths : [];
  const allPaths = [...Object.keys(changed), ...removed];
  if (patchTouchesStructuralPath(allPaths)) {
    queueRuntimeBoot(chatId, { restart: true });
    return { mode: "restarted", reason: "structural_change" };
  }
  const runtimeState = getRuntimeStateForChat(chatId);
  const previousVersion =
    typeof previousVersionId === "string" && previousVersionId.trim()
      ? previousVersionId.trim()
      : "";
  const nextVersion = typeof versionId === "string" && versionId.trim() ? versionId.trim() : "";
  const sameVersionRewrite = Boolean(previousVersion && nextVersion && previousVersion === nextVersion);
  if (!runtimeState.running || runtimeState.booting) {
    // Same-version rewrite while the first boot is still in flight (`running`
    // is false, `booting` is true): write the new files into the workspace.
    // session.filesJson is already merged by the route. The in-flight boot
    // adopts the advanced mutationRevision and re-reads filesJson before
    // spawn, so Next compiles the rewrite on first request — no stop+reboot
    // (2026-09-08 ready → stop → reload).
    //
    // FEL-4 still applies when a live process exists AND a restart is in
    // flight (`running && booting`): a hot write can be clobbered by that
    // boot's workspace snapshot. A dead runtime (`!running && !booting`)
    // still needs a boot. A new versionId during boot still restarts.
    if (sameVersionRewrite && runtimeState.booting && !runtimeState.running) {
      if (isMachineRuntime()) {
        // The in-flight boot re-reads session.filesJson (already merged by the
        // route) before syncing the guest, so the rewrite lands either way.
        // A best-effort diff write covers the window after that sync.
        return patchWorkspaceInMachine(chatId, changed, removed)
          .catch(() => undefined)
          .then(() => ({ mode: "patched", reason: "boot_in_flight" }));
      }
      try {
        patchWorkspaceFiles(chatId, changed, removed);
      } catch (error) {
        return {
          mode: "error",
          reason: error instanceof Error ? error.message : "Workspace patch write failed.",
        };
      }
      return { mode: "patched", reason: "boot_in_flight" };
    }
    // Not running / still cold-booting a *different* version, or a restart
    // already in flight against a live process -> force a restart boot.
    // ensureRuntimeForChat waits for any in-flight boot to finish, then
    // re-boots from the merged filesJson the caller already committed.
    queueRuntimeBoot(chatId, { restart: true });
    return {
      mode: "booted",
      reason: runtimeState.running ? "runtime_booting" : "runtime_not_running",
    };
  }
  if (isMachineRuntime()) {
    // Hot patch into the guest workspace; the dev process in the machine
    // picks the files up through its own watcher. Async by nature: the route
    // awaits the promise. Failure maps to the same `{ mode: "error" }`
    // rollback contract as a local write failure.
    return patchWorkspaceInMachine(chatId, changed, removed).then(
      () => {
        markHotPatchWritten(chatId);
        const tracked = runtimeChildren.get(runtimeState.session.sessionId);
        promoteTrackedRuntimeReceipt(tracked, runtimeState.session, {
          versionId,
          mutationRevision,
          expectedPreviousMutationRevision,
        });
        return { mode: "patched", reason: null };
      },
      (error) => ({
        mode: "error",
        reason: error instanceof Error ? error.message : "Guest workspace patch failed.",
      }),
    );
  }
  try {
    patchWorkspaceFiles(chatId, changed, removed);
    markHotPatchWritten(chatId);
  } catch (error) {
    // Surface the failure so the patch route can roll the session back (the
    // dev process is still serving the pre-patch files). ENOSPC messages flow
    // back to the app client, which triggers /admin/cleanup + one retry.
    return {
      mode: "error",
      reason: error instanceof Error ? error.message : "Workspace patch write failed.",
    };
  }
  const tracked = runtimeChildren.get(runtimeState.session.sessionId);
  promoteTrackedRuntimeReceipt(tracked, runtimeState.session, {
    versionId,
    mutationRevision,
    expectedPreviousMutationRevision,
  });
  return { mode: "patched", reason: null };
}

/**
 * A hot patch keeps the same child process but advances the content receipt it
 * owns. The exit handler must therefore compare against this promoted receipt,
 * not the boot-time session snapshot captured before the patch.
 */
function promoteTrackedRuntimeReceipt(
  tracked,
  session,
  { versionId, mutationRevision, expectedPreviousMutationRevision } = {},
) {
  if (
    !tracked ||
    (tracked.lifecycleToken ?? null) !== (session?.lifecycleToken ?? null) ||
    readMutationRevision(tracked) !== (expectedPreviousMutationRevision ?? null)
  ) {
    return false;
  }
  tracked.versionId = typeof versionId === "string" && versionId.trim()
    ? versionId.trim()
    : session?.versionId ?? null;
  tracked.mutationRevision = mutationRevision ?? null;
  return true;
}

function runtimeExitOwnsStoredSession(stored, tracked, sessionId) {
  return Boolean(
    stored &&
      tracked &&
      stored.versionId === tracked.versionId &&
      sameSessionLifecycle(stored, {
        sessionId,
        lifecycleToken: tracked.lifecycleToken ?? null,
        mutationRevision: readMutationRevision(tracked),
      }),
  );
}

function responseHeadersLookLikeHtmlDocument(res) {
  if (!res.ok) return false;
  const ct = res.headers.get("content-type")?.toLowerCase() ?? "";
  if (!ct.trim()) return true;
  return (
    ct.includes("text/html") ||
    ct.includes("text/x-component") ||
    ct.includes("application/xhtml+xml")
  );
}

// Next.js dev serves an HTTP 200 HTML page for build/compile errors (the
// full-screen "Build Error" / "Failed to compile" overlay, and the
// module-not-found error). That page HAS visible text, so the plain
// "meaningful visible text" check below would ACCEPT it as ready — the exact
// false-green behind the radix-ui incident (readiness ≠ HTTP-ready). Detect the
// overlay so readiness rejects it instead of stamping preview_success.
//
// STRONG signatures are the Next compiler's own prose. They do not appear in
// healthy pages, so a match anywhere in the document is trusted on its own.
const NEXT_BUILD_ERROR_STRONG_SIGNATURES = [
  /Failed to compile/i,
  /This error occurred during the build process/i,
  /__NEXT_ERROR_OVERLAY__/i,
];

// GENERIC signatures are ordinary English phrases that legitimately appear in
// real page CONTENT: preview-host serves arbitrary v0/user projects, and error
// dashboards, log viewers, monitoring UIs and docs routinely render text like
// "Module not found" or "Unhandled Runtime Error". Matching these anywhere
// would keep a perfectly healthy preview from ever going live, so they only
// count together with a structural marker that identifies the response as the
// Next dev error page.
const NEXT_BUILD_ERROR_GENERIC_SIGNATURES = [
  /Build Error/i,
  /Module not found/i,
  /Cannot find module/i,
  /Unhandled Runtime Error/i,
];

const NEXT_DEV_OVERLAY_MARKERS = [
  /__NEXT_ERROR_OVERLAY__/i,
  /nextjs-portal/i,
  /data-nextjs-dialog/i,
  /data-nextjs-error/i,
  /nextjs__container_errors/i,
  /id=["']?__next_error__/i,
];

function extractBuildErrorMessage(html) {
  const preMatch = html.match(/<pre[^>]*>([\s\S]{0,400}?)<\/pre>/i);
  if (preMatch) {
    const text = preMatch[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (text) return text.slice(0, 300);
  }
  const titleMatch = html.match(/<title[^>]*>([\s\S]{0,200}?)<\/title>/i);
  if (titleMatch) {
    const text = titleMatch[1].replace(/\s+/g, " ").trim();
    if (text) return text.slice(0, 200);
  }
  return "Next.js build error overlay";
}

function htmlLooksLikeBuildError(html) {
  const text = String(html || "");
  if (!text) return false;
  if (NEXT_BUILD_ERROR_STRONG_SIGNATURES.some((re) => re.test(text))) return true;
  return (
    NEXT_BUILD_ERROR_GENERIC_SIGNATURES.some((re) => re.test(text)) &&
    NEXT_DEV_OVERLAY_MARKERS.some((re) => re.test(text))
  );
}

const NON_CONTENT_TAGS = new Set(["script", "style", "template", "noscript", "svg", "nextjs-portal"]);

function htmlBodyHasMeaningfulVisibleText(html) {
  const document = parse(html);
  const root = document.childNodes.find(node => node.tagName === "html");
  const body = root?.childNodes.find(node => node.tagName === "body");
  if (!body) return false;

  // A complete customer page can consist of a single name. A heading in the
  // main landmark is sufficient even below the general body-text threshold.
  const pending = [{ node: body, inMain: false, inHeading: false }];
  let visibleChars = 0;
  while (pending.length) {
    const { node, inMain, inHeading } = pending.pop();
    if (node.nodeName === "#text") {
      const text = node.value.replace(/[\s\p{Default_Ignorable_Code_Point}]+/gu, " ").trim();
      if (text && inHeading) return true;
      visibleChars += text.length;
      if (visibleChars >= READINESS_EMPTY_BODY_MIN_CHARS) return true;
      continue;
    }
    if (!node.tagName || NON_CONTENT_TAGS.has(node.tagName)) continue;
    const attrs = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
    if (
      Object.hasOwn(attrs, "hidden") || attrs["aria-hidden"]?.toLowerCase() === "true" ||
      /(?:^|\s)(?:hidden|sr-only)(?:\s|$)/.test(attrs.class || "") ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(attrs.style || "")
    ) continue;
    if (attrs["aria-busy"]?.toLowerCase() === "true" || attrs.role === "status" || attrs.role === "progressbar") continue;
    const main = inMain || node.tagName === "main" || attrs.role === "main";
    const heading = inHeading || (main && (node.tagName === "h1" || attrs.role === "heading"));
    for (const child of node.childNodes) pending.push({ node: child, inMain: main, inHeading: heading });
  }
  return false;
}

// A persistent Next build-error overlay never clears on its own (the code is
// broken), so once we have seen it consistently we fail readiness fast instead
// of burning the full 180s deadline. A brief overlay during first compile is
// tolerated (HMR can clear it), hence the streak.
const READINESS_MAX_BUILD_ERROR_RETRIES = 4;

/**
 * Messages that are readiness VERDICTS rather than transient fetch failures.
 * `waitForReady` throws both from inside its own `try`, so the `catch` must
 * re-throw them instead of recording them as "last error" and looping.
 */
const READINESS_VERDICT_RE = /build error overlay|empty body for \d+ms|never accepted HTTP/i;

const READINESS_MAX_REDIRECTS = 5;

/**
 * Follow redirects, but resolve ROOT-RELATIVE `Location` headers against
 * `redirectBase` instead of the URL's origin. `next dev` answers
 * `/<chatId>/` with `308 Location: /<chatId>` (trailing-slash policy). On the
 * shared host the runtime IS the origin, so a plain follow works. In machine
 * mode (SM-080) the runtime sits behind the guest agent's `/proxy` prefix:
 * a plain follow drops the prefix, lands on the agent's own 404 and readiness
 * then loops until its deadline (first seen in the Fly pilot 2026-10-22).
 */
async function fetchFollowingRootRedirects(url, init, redirectBase = null) {
  let current = url;
  for (let hop = 0; hop <= READINESS_MAX_REDIRECTS; hop += 1) {
    const res = await fetch(current, { ...init, redirect: "manual" });
    const location = res.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(res.status) || !location) return res;
    if (hop === READINESS_MAX_REDIRECTS) return res;
    try {
      await res.arrayBuffer();
    } catch {
      // body of a redirect is irrelevant
    }
    if (location.startsWith("/") && !location.startsWith("//")) {
      const base = (redirectBase || new URL(current).origin).replace(/\/$/, "");
      current = `${base}${location}`;
    } else {
      current = new URL(location, current).toString();
    }
  }
  throw new Error("Readiness redirect loop.");
}

async function waitForReady(url, { headers = null, redirectBase = null } = {}) {
  // Empty HTML body is treated like any other "not ready yet" signal: keep
  // polling until meaningful visible text appears. Accepting after a handful of
  // empty polls (~6s) was a false-green — cold starts routinely compile longer
  // than that, so `preview_success` got stamped mid-compile on a blank page.
  //
  // It gets its OWN deadline rather than the full readiness one: a page that
  // renders client-side never gains visible text in a JS-less fetch, and making
  // it wait out the 600s Fly deadline would trade the false-green for a
  // ten-minute "Startar preview" hang. See readinessEmptyBodyMaxMs().
  //
  // Either deadline expiring throws, so the boot path records
  // readinessState=failed through the same channel as build-error overlays
  // (#799) and preview_success is never stamped true on a blank page.
  const readinessMaxMsValue = readinessMaxMs();
  const emptyBodyMaxMsValue = Math.min(readinessEmptyBodyMaxMs(), readinessMaxMsValue);
  const connectFailMaxMsValue = Math.min(readinessConnectFailMaxMs(), readinessMaxMsValue);
  const startedAt = Date.now();
  const deadline = startedAt + readinessMaxMsValue;
  let lastError = "";
  let buildErrorStreak = 0;
  let lastBuildErrorMessage = "";
  let firstEmptyBodyAt = null;
  let firstConnectFailAt = null;
  while (Date.now() < deadline) {
    const remainingConnectMs =
      firstConnectFailAt === null
        ? connectFailMaxMsValue
        : Math.max(1, connectFailMaxMsValue - (Date.now() - firstConnectFailAt));
    const fetchTimeoutMs = Math.min(READINESS_FETCH_TIMEOUT_MS, remainingConnectMs);
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), fetchTimeoutMs);
    const attemptStartedAt = Date.now();
    try {
      const res = await fetchFollowingRootRedirects(url, {
        method: "GET",
        signal: ctrl.signal,
        headers: {
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
          ...(headers && typeof headers === "object" ? headers : {}),
        },
      }, redirectBase);
      if (!responseHeadersLookLikeHtmlDocument(res)) {
        buildErrorStreak = 0;
        firstEmptyBodyAt = null;
        firstConnectFailAt = null;
        lastError = `HTTP ${res.status}`;
        await new Promise((resolve) => setTimeout(resolve, READINESS_INTERVAL_MS));
        continue;
      }
      const text = await res.text();
      // Readiness ≠ process running: a Next build-error overlay is HTTP 200
      // HTML with visible text but is NOT a ready page. Reject it (and fail
      // fast once it looks persistent) so preview_success is never stamped on
      // a page that is really showing a build error.
      if (htmlLooksLikeBuildError(text)) {
        buildErrorStreak += 1;
        firstEmptyBodyAt = null;
        firstConnectFailAt = null;
        lastBuildErrorMessage = extractBuildErrorMessage(text);
        lastError = `Next.js build error overlay: ${lastBuildErrorMessage}`;
        if (buildErrorStreak >= READINESS_MAX_BUILD_ERROR_RETRIES) {
          throw new Error(
            `Runtime is serving a Next.js build error overlay (not ready): ${lastBuildErrorMessage}`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, READINESS_INTERVAL_MS));
        continue;
      }
      buildErrorStreak = 0;
      firstConnectFailAt = null;
      if (htmlBodyHasMeaningfulVisibleText(text)) {
        return;
      }
      lastError = "HTTP 200 HTML but body text still empty (compiling or blank page)";
      // Time the empty-body window from the FIRST empty response, not from boot:
      // install and the initial compile can precede it by minutes, and that time
      // is not evidence about the page.
      if (firstEmptyBodyAt === null) firstEmptyBodyAt = Date.now();
      if (Date.now() - firstEmptyBodyAt >= emptyBodyMaxMsValue) {
        throw new Error(
          `Runtime served HTML with an empty body for ${emptyBodyMaxMsValue}ms ` +
            `(not ready): ${lastError}`,
        );
      }
    } catch (err) {
      // A thrown readiness VERDICT (build-error overlay, empty-body deadline) is
      // terminal — propagate it rather than treating it like a transient fetch
      // error and looping to timeout.
      if (err instanceof Error && READINESS_VERDICT_RE.test(err.message)) {
        throw err;
      }
      buildErrorStreak = 0;
      // A failed fetch is not evidence about the body, so the empty-body window
      // measures a CONTIGUOUS run of empty responses.
      firstEmptyBodyAt = null;
      lastError = err instanceof Error ? err.message : String(err);
      if (firstConnectFailAt === null) firstConnectFailAt = attemptStartedAt;
      if (Date.now() - firstConnectFailAt >= connectFailMaxMsValue) {
        throw new Error(
          `Runtime never accepted HTTP within ${connectFailMaxMsValue}ms ` +
            `(not ready): ${lastError}`,
        );
      }
    } finally {
      clearTimeout(tid);
    }
    await new Promise((resolve) => setTimeout(resolve, READINESS_INTERVAL_MS));
  }
  throw new Error(
    `Runtime did not become ready within ${readinessMaxMsValue}ms. Last error: ${lastError}`,
  );
}

function stopChildProcessTree(child) {
  return new Promise((resolve) => {
    // A signal-killed child has exitCode null and signalCode set; its close
    // already fired, so waiting for another one would hang the stop.
    if (!child || child.exitCode !== null || child.signalCode != null) {
      resolve();
      return;
    }
    if (typeof child.stopRemote === "function") {
      // SM-080 guest dev process: the agent owns the process tree.
      child.stopRemote().then(() => resolve(), () => resolve());
      return;
    }
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
        stdio: "ignore",
      });
      killer.once("close", () => resolve());
      return;
    }
    const signalProcessGroup = (signal) => {
      try {
        // `npm run dev` owns a shell + the actual dev server. The child is
        // spawned as a POSIX process-group leader below so both generations
        // receive shutdown signals; killing only npm leaves the server alive
        // with stdout/stderr pipes open and this promise never settles.
        process.kill(-child.pid, signal);
      } catch {
        child.kill(signal);
      }
    };
    signalProcessGroup("SIGTERM");
    const drainMs =
      Number.isFinite(RUNTIME_DRAIN_MS) && RUNTIME_DRAIN_MS >= 0 ? RUNTIME_DRAIN_MS : 5000;
    const timeout = setTimeout(() => {
      if (child.exitCode === null) {
        signalProcessGroup("SIGKILL");
      }
    }, drainMs);
    child.once("close", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

function runtimeOutputTail(tracked) {
  if (!tracked || !Array.isArray(tracked.recentOutput) || tracked.recentOutput.length === 0) {
    return "";
  }
  return tracked.recentOutput.slice(-RUNTIME_OUTPUT_EXIT_TAIL).join("\n");
}

async function flushRuntimeOutputTail(tracked, previewSessionId, reason) {
  const tail = runtimeOutputTail(tracked);
  const sessionId =
    typeof previewSessionId === "string" && previewSessionId.trim()
      ? previewSessionId.trim()
      : typeof tracked?.previewSessionId === "string"
        ? tracked.previewSessionId.trim()
        : "";
  if (!tail || !sessionId) return "";
  await appendRuntimeLog(sessionId, `Last Next.js output (${reason}):\n${tail}`);
  return tail;
}

function workspaceHasLiveTrackedChild(workspaceDir) {
  const resolved = path.resolve(workspaceDir);
  for (const tracked of runtimeChildren.values()) {
    if (!tracked?.workspaceDir) continue;
    if (path.resolve(tracked.workspaceDir) !== resolved) continue;
    if (tracked.child?.exitCode === null) return true;
  }
  return false;
}

function readNextDevLockPid(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, "utf8").trim();
    const pid = Number.parseInt(raw, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function clearStaleNextDevLock(workspaceDir) {
  if (!workspaceDir) return;
  if (workspaceHasLiveTrackedChild(workspaceDir)) return;
  for (const lockPath of [
    path.join(workspaceDir, ".next", "dev", "lock"),
    path.join(workspaceDir, ".next", "lock"),
  ]) {
    try {
      const pid = readNextDevLockPid(lockPath);
      if (pid != null && isPidAlive(pid)) continue;
      fs.rmSync(lockPath, { force: true });
    } catch {
      // Best-effort: a missing or busy lock must not block spawn.
    }
  }
}

async function stopTrackedRuntime(sessionId, previewSessionId = null) {
  const tracked = runtimeChildren.get(sessionId);
  if (!tracked) return false;
  runtimeChildren.delete(sessionId);
  tracked.ignoreExit = true;
  // SM-080: the guest's idle clock continues from this runtime's last traffic.
  noteGuestActivity(tracked.chatId, tracked.lastActivityAt);
  // Hibernate/idle/restart used to drop the in-memory Next tail. Persist it
  // before SIGTERM so /preview/logs still explains a boot that never answered.
  // A store/log failure must not skip SIGTERM — the child would stay in
  // runtimeChildren's former slot as an orphan.
  try {
    await flushRuntimeOutputTail(tracked, previewSessionId, "before stop");
  } catch {
    // keep stopping
  }
  await stopChildProcessTree(tracked.child);
  if (previewSessionId) {
    try {
      await appendRuntimeLog(previewSessionId, "Runtime stopped.");
    } catch {
      // stop already happened
    }
  }
  return true;
}

async function stopRuntimeForSession(session) {
  await stopTrackedRuntime(session.sessionId, session.previewSessionId);
}

function isLiveBoot(sessionId, bootId) {
  if (bootId == null) return false;
  const tracked = runtimeChildren.get(sessionId);
  return Boolean(tracked && tracked.bootId === bootId && tracked.child?.exitCode === null);
}

function exposeRuntimeToClients(session, { restart = false, runtimePort = null, bootId = null } = {}) {
  const chatId = getSessionChatId(session);
  const latest = findSessionByChatId(readStoreSync(), chatId);
  if (!sameSessionLifecycleOrAdoptedPatch(latest, session) || latest.versionId !== session.versionId) {
    return false;
  }
  const tracked = runtimeChildren.get(session.sessionId);
  if (!tracked || tracked.child?.exitCode !== null) return false;
  if (runtimePort != null && tracked.port !== runtimePort) return false;
  if (bootId != null && tracked.bootId !== bootId) return false;
  // Reload first while traffic is still gated. Held HMR stubs are the open
  // iframe; flipping acceptingTraffic first would let a racy JS fetch hit the
  // new build before the document is discarded.
  if (restart) {
    requestPreviewClientReload(chatId);
  }
  tracked.acceptingTraffic = true;
  return true;
}

async function spawnDevServer(session, workspaceDir, runtimePort, machineGuest = null) {
  // Defense-in-depth (prod-incident 2026-07-03): never overwrite a live
  // tracked child. `runtimeChildren.set` below would orphan the previous
  // process, which keeps holding Next 16's workspace dev-lock and kills every
  // later boot with "Another next dev server is already running". Boots are
  // serialized per chat, so this is normally a no-op — it only fires if a
  // prior child survived an aborted/raced boot path.
  await stopTrackedRuntime(session.sessionId, null);
  // stopTrackedRuntime flushes logs asynchronously. A destroy/new start may
  // win while that await is pending; fence immediately before spawning so the
  // old lifecycle cannot leak a dev server after its session was removed.
  if (afterRuntimeStopBeforeSpawnForTesting) {
    await afterRuntimeStopBeforeSpawnForTesting(session);
  }
  // Adopt a same-version patch that landed during the stop so the tracked
  // receipt matches the store (mutationRevision) before the child starts.
  // Return this snapshot so runBoot's waitForReady / readiness writes use it
  // instead of the pre-stop session (strict sameSessionLifecycle would skip
  // the ready stamp and leave preview_success pending).
  session = assertCurrentSessionLifecycle(session);
  clearStaleNextDevLock(workspaceDir);
  const chatId = getSessionChatId(session);
  const basePath = `/${chatId}`;
  const runId = runIdResolverFromSession(session);
  let remoteTarget = null;
  let child;
  if (spawnDevServerChildForTesting) {
    child = await Promise.resolve(
      spawnDevServerChildForTesting({ session, workspaceDir, runtimePort }),
    );
  } else if (isMachineRuntime()) {
    if (!machineGuest) {
      throw new Error("Machine runtime boot reached spawn without a guest handle.");
    }
    const remote = await startRemoteDevServer({
      chatId,
      previewSessionId: session.previewSessionId,
      guest: machineGuest,
      runId,
    });
    child = remote.child;
    remoteTarget = remote.target;
  } else {
    child = spawnNpm(
        ["run", "dev", "--", "--hostname", LOOPBACK, "--port", String(runtimePort)],
        {
          cwd: workspaceDir,
          stdio: ["ignore", "pipe", "pipe"],
          // Required by stopChildProcessTree's negative-PID signaling on POSIX.
          // Keep Windows attached so taskkill /t remains the tree owner there.
          detached: process.platform !== "win32",
          env: sanitizedEnv({
            PORT: String(runtimePort),
            HOSTNAME: LOOPBACK,
            SAJTMASKIN_PREVIEW_BASE_PATH: basePath,
            // Default-on: tystar webpack-HMR-WS i preview-VM så Chrome-konsolen
            // inte spammas med "WebSocket connection ... failed". Hot-reload
            // tappas men sajten reload:as ändå vid varje generation. Sätt till
            // "false" för att återaktivera HMR (t.ex. när man debuggar VM:en
            // direkt). Fast Edit Lane Fas 4: när HMR-proxyn är på tvingar vi
            // DISABLE_HMR=false så Next behåller HMR-pluginen och emitterar events
            // som proxyn vidarebefordrar (true hot reload utan iframe-reload).
            SAJTMASKIN_PREVIEW_DISABLE_HMR: isHmrProxyEnabled()
              ? "false"
              : (process.env.SAJTMASKIN_PREVIEW_DISABLE_HMR ?? "true"),
            ...(runId ? { SAJTMASKIN_PREVIEW_RUN_ID: runId } : {}),
          }),
        },
      );
  }

  const tracked = {
    child,
    port: runtimePort,
    // SM-080: set when the dev process lives in the chat's own machine.
    remoteTarget,
    ignoreExit: false,
    workspaceDir,
    chatId,
    previewSessionId: session.previewSessionId,
    versionId: session.versionId ?? null,
    lifecycleToken:
      typeof session.lifecycleToken === "string" && session.lifecycleToken.trim()
        ? session.lifecycleToken.trim()
        : null,
    mutationRevision: readMutationRevision(session),
    // Idle-reaper: stämplas om vid varje proxad request/WS-upgrade. Boot räknas
    // som aktivitet så en nystartad runtime inte reapas innan iframen hunnit in.
    lastActivityAt: Date.now(),
    // SM-044: process may be alive while waitForReady has not passed. The
    // proxy must not forward app HTML/JS until this flips, or an open iframe
    // can hydrate old markup against the new build.
    acceptingTraffic: false,
    bootId: nextRuntimeBootId++,
    // (D) Ringbuffert av senaste Next.js-output. Live-loggning av allt dev-brus
    // (HMR m.m.) skulle flooda store:n; vi behåller bara en tail i minnet och
    // flushar den vid onormal exit så boot-/runtime-fel blir synliga.
    recentOutput: [],
  };
  runtimeChildren.set(session.sessionId, tracked);

  const captureRuntimeOutput = (chunk) => {
    const text = String(chunk);
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trimEnd();
      if (!line) continue;
      tracked.recentOutput.push(
        line.length > RUNTIME_OUTPUT_LINE_MAX ? `${line.slice(0, RUNTIME_OUTPUT_LINE_MAX)}…` : line,
      );
    }
    if (tracked.recentOutput.length > RUNTIME_OUTPUT_RING_MAX) {
      tracked.recentOutput.splice(0, tracked.recentOutput.length - RUNTIME_OUTPUT_RING_MAX);
    }
  };
  child.stdout.on("data", captureRuntimeOutput);
  child.stderr.on("data", captureRuntimeOutput);

  child.once("exit", async (code, signal) => {
    if (runtimeChildren.get(session.sessionId) === tracked) {
      runtimeChildren.delete(session.sessionId);
    }
    noteGuestActivity(chatId, tracked.lastActivityAt);
    if (tracked.ignoreExit) return;
    const outputTail = tracked.recentOutput.slice(-RUNTIME_OUTPUT_EXIT_TAIL).join("\n");
    let cleanExitLoopDetected = false;
    await updateSessionById(session.sessionId, (stored) => {
      if (!runtimeExitOwnsStoredSession(stored, tracked, session.sessionId)) return;
      if (code === 0 && signal == null) {
        const priorTimestamps =
          stored.runtimeCleanExitVersionId === tracked.versionId &&
          Array.isArray(stored.runtimeCleanExitTimestamps)
            ? stored.runtimeCleanExitTimestamps
            : [];
        const next = classifyRuntimeCleanExitLoop({
          timestamps: priorTimestamps,
          now: Date.now(),
        });
        stored.runtimeCleanExitVersionId = tracked.versionId;
        stored.runtimeCleanExitTimestamps = next.timestamps;
        cleanExitLoopDetected = next.failed;
      }
      stored.status = cleanExitLoopDetected ? "error" : "stopped";
      stored.stoppedAt = nowIso();
      if (cleanExitLoopDetected) {
        stored.readinessState = "failed";
        stored.readinessError = [
          `Preview runtime exited cleanly ${RUNTIME_CLEAN_EXIT_LIMIT} times within ${Math.round(RUNTIME_CLEAN_EXIT_WINDOW_MS / 1000)} seconds before readiness completed.`,
          outputTail ? `Last Next.js output:\n${outputTail}` : "No Next.js output was captured.",
        ].join("\n");
      }
      stored.updatedAt = nowIso();
    });
    await appendRuntimeLog(
      session.previewSessionId,
      `Runtime exited (code=${code ?? "null"}, signal=${signal ?? "null"}).`,
    );
    if (cleanExitLoopDetected) {
      await appendRuntimeLog(
        session.previewSessionId,
        `Runtime clean-exit restart limit reached for version ${tracked.versionId}; readiness marked failed.`,
      );
    }
    // (D) Endast vid onormal exit (krasch/boot-fel) — rena stopp sätter
    // `ignoreExit` och returnerar ovan, så hibernate/destroy/restart dumpar inget.
    if (tracked.recentOutput.length > 0) {
      const tail = tracked.recentOutput.slice(-RUNTIME_OUTPUT_EXIT_TAIL).join("\n");
      await appendRuntimeLog(
        session.previewSessionId,
        `Last Next.js output before exit (tail):\n${tail}`,
      );
    }
  });

  await appendRuntimeLog(
    session.previewSessionId,
    remoteTarget
      ? `Starting dev runtime in guest machine for chat ${chatId}.`
      : `Starting dev runtime on port ${runtimePort} for chat ${chatId}.`,
  );
  return session;
}

async function bootRuntimeForSession(session, options = {}) {
  const restart = options.restart === true;
  if (!session.filesJson || typeof session.filesJson !== "object") {
    throw new Error("Session is missing filesJson for runtime boot.");
  }
  if (restart) {
    // ensureRuntimeForChat already stopped the old process and sent
    // requestPreviewClientReload. A direct restart boot still needs the stop.
    await stopRuntimeForSession(session);
  } else {
    const existing = runtimeChildren.get(session.sessionId);
    if (existing && existing.child.exitCode === null) {
      return { runtimePort: existing.port };
    }
    const stoppedAt = Date.parse(session.stoppedAt ?? "");
    if (Number.isFinite(stoppedAt) && Date.now() - stoppedAt < 5000) {
      throw new Error("Runtime stopped recently; waiting before retry.");
    }
  }

  const priorBootFailures = classifyRuntimeBootFailureLoop({
    timestamps: bootFailureTimestampsForSession(session),
    record: false,
  });
  if (priorBootFailures.failed) {
    const terminalMessage = [
      `Preview boot failed ${RUNTIME_BOOT_FAILURE_LIMIT} times within ${Math.round(RUNTIME_BOOT_FAILURE_WINDOW_MS / 1000)} seconds.`,
      "Retry from the builder after fixing the project, or wait for the failure window to expire.",
    ].join(" ");
    await updateSessionById(session.sessionId, (stored) => {
      if (!sameSessionLifecycleOrAdoptedPatch(stored, session)) return;
      if (stored.versionId !== session.versionId) return;
      stored.status = "error";
      stored.runtimeBootFailureVersionId = session.versionId;
      stored.runtimeBootFailureTimestamps = priorBootFailures.timestamps;
      if (session.prewarm !== true) {
        stored.readinessState = "failed";
        stored.readinessError =
          typeof stored.readinessError === "string" && stored.readinessError.trim()
            ? stored.readinessError
            : terminalMessage;
      }
      stored.updatedAt = nowIso();
    });
    throw new Error(terminalMessage);
  }

  await updateSessionById(session.sessionId, (stored) => {
    if (!sameSessionLifecycleOrAdoptedPatch(stored, session)) return;
    stored.status = "starting";
    // mutationRevision identifies file/session mutations, not boots. Runtime
    // recovery can reinstall the same mutation, so persist a separate monotonic
    // attempt receipt before clearing the previous install snapshot.
    stored.installAttemptRevision = nextInstallAttemptRevision(stored);
    // A start request writes `starting` before it queues the boot. Treat that
    // as an explicit retry and give the same version a fresh exit budget.
    // Update requests reset the budget atomically in their route mutation
    // because normal updates use `warm_project` here. Proxy-driven recovery
    // starts from `stopped` and preserves the counter.
    if (session.status === "starting") {
      stored.runtimeCleanExitVersionId = session.versionId;
      stored.runtimeCleanExitTimestamps = [];
    }
    // Drop a previous boot's readiness verdict before any new child is
    // spawned. A stale `failed` plus a gated live process opens the
    // SM-044 traffic bypass (`running && readinessState === "failed"`).
    // Port-matching cannot close that hole: resolvePortForChat often
    // reuses the same port. Prewarm skeletons stay stateless.
    if (session.prewarm !== true) {
      stored.readinessState = "starting";
      stored.readinessError = null;
    }
    // A new boot must not keep the previous install snapshot on `/status`.
    delete stored.installDiagnostics;
    delete stored.usedLegacyPeerDeps;
    delete stored.peerConflictDetected;
    delete stored.installKind;
    delete stored.installMetrics;
    delete stored.dependencyFingerprint;
    stored.updatedAt = nowIso();
  });

  try {
    const chatId = getSessionChatId(session);
    const isPrewarm = session.prewarm === true;
    const runBoot = async () => {
      session = assertCurrentSessionLifecycle(session);
      const machineMode = isMachineRuntime();
      let workspaceDir = null;
      let runtimePort = null;
      let installOutcome;
      let machineGuest = null;
      if (machineMode) {
        // SM-080: nothing of the project touches this host's disk or process
        // table. Ensure the chat's machine (fail-closed), sync the snapshot
        // and install inside it. The "port" is the guest agent's port; the
        // proxy reaches the runtime through tracked.remoteTarget.
        const synced = await syncAndInstallInMachine({
          chatId,
          previewSessionId: session.previewSessionId,
          filesJson: session.filesJson,
        });
        machineGuest = synced.guest;
        installOutcome = synced.installOutcome;
        runtimePort = synced.record.agentPort;
      } else {
        workspaceDir = writeWorkspaceFiles(chatId, session.filesJson);
        patchNextConfigForPreviewBasePath(workspaceDir);
        runtimePort = await resolvePortForChat(chatId, Number(session.runtimePort));
        // Install (+ stale-lockfile reconcile + dependency postcondition). Throws
        // on install/postcondition failure → outer catch sets status "error", so
        // a broken dependency graph never reaches a running preview.
        installOutcome = await runInstallCommand(
          workspaceDir,
          session.previewSessionId,
          session.filesJson,
        );
      }
      // Re-read after install: a same-version patch may have landed while npm
      // ran. Only rewrite when mutationRevision actually advanced — a full
      // writeWorkspaceFiles here used to clobber the pre-install basePath
      // injection on every boot (Bugbot on #1314).
      const sessionBeforeAdopt = session;
      session = assertCurrentSessionLifecycle(session);
      await refreshWorkspaceAfterAdoptedPatch(
        chatId,
        workspaceDir,
        sessionBeforeAdopt,
        session,
      );
      session = await spawnDevServer(session, workspaceDir, runtimePort, machineGuest);
      const spawnedBootId = runtimeChildren.get(session.sessionId)?.bootId ?? null;
      const readinessTarget = runtimeTargetForTracked(
        runtimeChildren.get(session.sessionId),
        runtimePort,
      );

      await updateSessionById(session.sessionId, (stored) => {
        if (!sameSessionLifecycleOrAdoptedPatch(stored, session)) return;
        if (stored.versionId !== session.versionId) return;
        stored.status = "warm_project";
        stored.runtimePort = runtimePort;
        stored.updatedAt = nowIso();
        // A successful boot clears the install/boot failure budget for this version.
        stored.runtimeBootFailureVersionId = session.versionId;
        stored.runtimeBootFailureTimestamps = [];
        // Readiness is not yet confirmed (page not proven build-error-free).
        // Prewarm skeletons keep today's stateless behaviour.
        if (!isPrewarm) {
          stored.readinessState = "starting";
          stored.readinessError = null;
        }
        delete stored.installDiagnostics;
        // Surface the regenerated lockfile so the app can persist it and clear
        // the stale marker (`/status` returns these fields).
        if (installOutcome && installOutcome.regeneratedLockfile) {
          stored.regeneratedLockfile = installOutcome.regeneratedLockfile;
          stored.lockfileStaleCleared = true;
        }
        if (installOutcome && installOutcome.usedFallback && installOutcome.peerConflictDetected) {
          stored.usedLegacyPeerDeps = true;
          stored.peerConflictDetected = true;
          stored.installKind = "fallback";
        } else if (
          installOutcome &&
          (installOutcome.installKind === "strict_pass" ||
            installOutcome.installKind === "skipped" ||
            installOutcome.installKind === "fallback")
        ) {
          stored.installKind = installOutcome.installKind;
        } else if (installOutcome && installOutcome.skipped === true) {
          stored.installKind = "skipped";
        }
        if (installOutcome && typeof installOutcome.installType === "string") {
          stored.installMetrics = {
            installType: installOutcome.installType,
            durationMs:
              typeof installOutcome.durationMs === "number" ? installOutcome.durationMs : null,
            seededFrom: installOutcome.seededFrom ?? null,
            ...pickInstallMetricDetails(installOutcome),
          };
        }
        if (
          installOutcome &&
          typeof installOutcome.dependencyFingerprint === "string" &&
          /^[a-f0-9]{64}$/i.test(installOutcome.dependencyFingerprint)
        ) {
          stored.dependencyFingerprint = installOutcome.dependencyFingerprint.toLowerCase();
        }
      });

      const readiness = waitForReady(
        `${readinessTarget.http}/${encodeURIComponent(chatId)}/`,
        { headers: readinessTarget.headers, redirectBase: readinessTarget.http },
      );
      // Record the readiness OUTCOME into the session for non-prewarm boots.
      // Previously the normal path fired readiness fire-and-forget and only
      // logged, so an async boot failure after HTTP 201 (build-error overlay)
      // never reached the app / RepairGate. Now `readinessState` flips to
      // "ready"/"failed" and `/status` exposes it → the app stamps
      // preview_success accordingly and can fire the build-error repair path.
      if (!isPrewarm) {
        void readiness
          .then(() =>
            updateSessionById(session.sessionId, (stored) => {
              if (!sameSessionLifecycleOrAdoptedPatch(stored, session)) return;
              if (stored.versionId !== session.versionId) return;
              if (!isLiveBoot(session.sessionId, spawnedBootId)) return;
              stored.readinessState = "ready";
              stored.readinessError = null;
              stored.updatedAt = nowIso();
            }),
          )
          .then(() => {
            exposeRuntimeToClients(session, { restart, runtimePort, bootId: spawnedBootId });
            return appendRuntimeLog(
              session.previewSessionId,
              `Runtime ready on ${runtimeTargetLabel(readinessTarget)}. Preview available at ${session.previewUrl}.`,
            );
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : "unknown readiness failure";
            const tracked = runtimeChildren.get(session.sessionId);
            const tail = runtimeOutputTail(tracked);
            const withTail = tail ? `${message}\nLast Next.js output:\n${tail}` : message;
            return updateSessionById(session.sessionId, (stored) => {
              if (!sameSessionLifecycleOrAdoptedPatch(stored, session)) return;
              if (stored.versionId !== session.versionId) return;
              if (!isLiveBoot(session.sessionId, spawnedBootId)) return;
              stored.readinessState = "failed";
              stored.readinessError = withTail;
              stored.updatedAt = nowIso();
            }).then(() => {
              // Keep status as-is (e.g. warm_project). Opening the gate lets
              // the live Next process show its build-error overlay — the
              // pre-gate behavior. Do not set status "error" here: that would
              // trip isFailedRuntimeTraffic and replace the overlay with the
              // generic held page. Prewarm replacement still awaits this
              // same promise and rethrows into the outer catch, which sets
              // status "error" and stops the process; shouldHoldPrewarmTraffic
              // is checked first, so opening the gate is a no-op there.
              exposeRuntimeToClients(session, { restart, runtimePort, bootId: spawnedBootId });
              return appendRuntimeLog(
                session.previewSessionId,
                `Readiness failed (runtime process alive but page not ready): ${withTail}`,
              );
            });
          });
      } else {
        void readiness
          .then(() => {
            exposeRuntimeToClients(session, { restart: false, runtimePort, bootId: spawnedBootId });
            return appendRuntimeLog(
              session.previewSessionId,
              `Runtime ready on ${runtimeTargetLabel(readinessTarget)}. Preview available at ${session.previewUrl}.`,
            );
          })
          .catch((err) =>
            appendRuntimeLog(
              session.previewSessionId,
              `Readiness probe timed out but runtime is still running: ${err instanceof Error ? err.message : "unknown"}`,
            ),
          );
      }

      if (session.prewarmReplacementPending === true && !isPrewarm) {
        // A real version replacing a prewarm skeleton stays non-public until
        // the replacement itself answers readiness. Only this successful,
        // version-matched transition may clear the host-side traffic hold. If
        // readiness rejects (e.g. build-error overlay) this rethrows into the
        // outer catch, which sets status "error" and keeps the hold in place.
        await readiness;
        await updateSessionById(session.sessionId, (stored) => {
          if (!sameSessionLifecycleOrAdoptedPatch(stored, session)) return;
          if (stored.versionId !== session.versionId || stored.prewarm === true) return;
          stored.prewarmReplacementPending = false;
          stored.status = "warm_project";
          stored.runtimePort = runtimePort;
          stored.updatedAt = nowIso();
        });
      }

      return { runtimePort };
    };

    return await withNoSpaceCleanupRetry(runBoot, {
      onRetry: async () => {
        await appendRuntimeLog(
          session.previewSessionId,
          "Preview-host disk full; cleaning stale workspaces and retrying runtime boot once.",
        );
        const tracked = runtimeChildren.get(session.sessionId);
        if (tracked) {
          await stopRuntimeForSession(session);
        }
      },
    });
  } catch (error) {
    if (error && typeof error === "object" && error.code === "PREVIEW_LIFECYCLE_SUPERSEDED") {
      // Every superseded assertion is before spawn. Do not stop by sessionId
      // here: /start deliberately reuses that id, so a later lifecycle may
      // already own runtimeChildren by the time this catch runs.
      throw error;
    }
    const message = error instanceof Error ? error.message : "unknown error";
    const installDiagnostics =
      error && typeof error === "object" && error.installDiagnostics && typeof error.installDiagnostics === "object"
        ? error.installDiagnostics
        : null;
    // Count this strike from the STORE, inside the mutation. `session` is the
    // snapshot this boot started with, and install runs for minutes: a
    // same-version update resets the budget in that window because rewriting
    // content IS the repair. Classifying from the snapshot would write the
    // pre-reset strikes back and could reach the cap, after which the pre-boot
    // guard refuses the very boot the update asked for.
    let failure = { timestamps: [], failed: false };
    await updateSessionById(session.sessionId, (stored) => {
      if (!sameSessionLifecycleOrAdoptedPatch(stored, session)) return;
      if (stored.versionId !== session.versionId) return;
      failure = classifyRuntimeBootFailureLoop({
        timestamps: bootFailureTimestampsForSession(stored),
        now: Date.now(),
        record: true,
      });
      stored.status = "error";
      stored.runtimeBootFailureVersionId = session.versionId;
      stored.runtimeBootFailureTimestamps = failure.timestamps;
      // Install / postcondition / readiness failure is a hard boot failure —
      // mark readiness failed (unless prewarm) so `/status` reports it and the
      // app stamps preview_success=false + can trigger the repair path.
      if (session.prewarm !== true) {
        stored.readinessState = "failed";
        stored.readinessError = failure.failed
          ? [
              message,
              `Preview boot failed ${RUNTIME_BOOT_FAILURE_LIMIT} times within ${Math.round(RUNTIME_BOOT_FAILURE_WINDOW_MS / 1000)} seconds; further automatic retries are stopped.`,
            ].join("\n")
          : message;
        if (installDiagnostics) stored.installDiagnostics = installDiagnostics;
        else delete stored.installDiagnostics;
      }
      stored.updatedAt = nowIso();
    });
    await appendRuntimeLog(
      session.previewSessionId,
      failure.failed
        ? `Runtime boot failed (retry cap reached): ${message}`
        : `Runtime boot failed: ${message}`,
    );
    const tracked = runtimeChildren.get(session.sessionId);
    if (tracked) {
      await stopRuntimeForSession(session);
    }
    throw error;
  }
}

/**
 * Injectable boot runner for the serialization guard tests
 * (`scripts/test-runtime-guards.mjs`). Production always uses the real
 * `bootRuntimeForSession`.
 */
let bootRunnerForChat = bootRuntimeForSession;

/**
 * Serialized per-chat boot (prod-incident 2026-07-03, chat e8420220):
 *
 * The previous implementation let a `restart: true` boot `await` the
 * in-flight boot and then run its own — but when SEVERAL restart boots
 * arrived while one was in flight, they ALL awaited the SAME promise and
 * were released in parallel once it settled. Two+ concurrent
 * `bootRuntimeForSession` calls for the same chat then raced
 * stop→resolvePort→spawn: two dev servers spawned (EADDRINUSE), the
 * later spawn overwrote `runtimeChildren`, and the earlier child leaked
 * as an orphan holding Next 16's workspace dev-lock — every subsequent
 * boot died with "Another next dev server is already running" until the
 * session hibernated with no working preview.
 *
 * Now every boot for a chat is CHAINED onto the previous one (strict
 * serialization), and restart boots coalesce: while a restart boot is
 * QUEUED (not yet started), further restart requests return that queued
 * boot — it re-reads the session from the store when it runs, so it
 * always boots the latest filesJson. This keeps the original guarantee
 * (a restart is never silently dropped) without ever running two boots
 * concurrently. Non-restart boots keep deduping to whatever is in
 * flight/queued.
 */
const bootChainByChat = new Map();
const queuedRestartBootByChat = new Map();

function ensureRuntimeForChat(chatId, options = {}) {
  const requestedRestart = options.restart === true;
  if (requestedRestart) {
    const queued = queuedRestartBootByChat.get(chatId);
    if (queued) return queued;
  } else {
    const existing = inflightBootByChat.get(chatId);
    if (existing) return existing;
  }
  const prevTail = bootChainByChat.get(chatId) ?? Promise.resolve();
  const run = prevTail
    .catch(() => undefined)
    .then(async () => {
      if (requestedRestart && queuedRestartBootByChat.get(chatId) === run) {
        // The boot is now RUNNING, not queued — a restart request arriving
        // from here on must queue a fresh boot (this one may already have
        // snapshotted pre-update files).
        queuedRestartBootByChat.delete(chatId);
      }
      const data = readStoreSync();
      const session = findSessionByChatId(data, chatId);
      if (!session) return null;
      const hadTrackedRuntime = runtimeChildren.has(session.sessionId);
      const hadAssignedPort =
        Number.isFinite(Number(session.runtimePort)) && Number(session.runtimePort) > 0;
      // A host-process restart loses runtimeChildren/inflight state but keeps
      // the session and assigned port in the store. That is a runtime swap for
      // any browser document which survived/reconnected, even though callers
      // correctly ask only to "ensure" the runtime. A genuinely fresh session
      // has no assigned port and remains a quiet first boot.
      const recoveringPersistedRuntime =
        !requestedRestart && !hadTrackedRuntime && hadAssignedPort;
      const runtimeSwap = requestedRestart || recoveringPersistedRuntime;
      if (runtimeSwap) {
        // SM-044: stop the old process first so a document reload cannot mix
        // HTML from the dying runtime with JS from the next one, then tell any
        // still-open iframe (HMR stub or reconnect) to reload. Missing filesJson
        // lets bootRuntimeForSession throw without killing a healthy preview.
        const canReplaceRuntime =
          session.filesJson && typeof session.filesJson === "object";
        if (canReplaceRuntime) {
          // Open HMR sockets are the common case, but the iframe can still be
          // showing the old document while the socket is mid-reconnect (HMR
          // proxy tears it down with the dying Next process). A tracked child
          // or an assigned runtimePort means this is a swap, not a fresh boot
          // — mark pending so a late registerPreviewSocket still gets reloadPage.
          const openViewerCount = activePreviewSocketCount(chatId);
          const openClient = openViewerCount > 0;
          const shouldSignalClient = openClient || hadTrackedRuntime || hadAssignedPort;
          if (shouldSignalClient) {
            // Open a viewer-keyed generation before stopRuntimeForSession can
            // make proxied sockets disappear. A persisted port is enough for
            // cold recovery: any surviving viewer that reconnects later is
            // identified through the iframe URL / WS Referer contract.
            markPendingPreviewClientReload(chatId);
          }
          await stopRuntimeForSession(session);
          if (shouldSignalClient) {
            const signaled = requestPreviewClientReload(chatId);
            await appendRuntimeLog(
              session.previewSessionId,
              signaled.sent > 0
                ? `Signaled preview client reload after runtime stop (${signaled.sent} open socket(s)).`
                : "Runtime stopped under an open preview; reload pending until HMR reconnects.",
            );
          }
        }
      }
      const result = await bootRunnerForChat(session, {
        ...options,
        restart: runtimeSwap,
      });
      return { session, runtimePort: result.runtimePort };
    });
  const tail = run.catch(() => undefined);
  bootChainByChat.set(chatId, tail);
  inflightBootByChat.set(chatId, run);
  if (requestedRestart) queuedRestartBootByChat.set(chatId, run);
  tail.then(() => {
    if (inflightBootByChat.get(chatId) === run) {
      inflightBootByChat.delete(chatId);
    }
    if (queuedRestartBootByChat.get(chatId) === run) {
      queuedRestartBootByChat.delete(chatId);
    }
    if (bootChainByChat.get(chatId) === tail) {
      bootChainByChat.delete(chatId);
    }
  });
  return run;
}

let restartBootsQueuedForTesting = 0;

function queueRuntimeBoot(chatId, options = {}) {
  if (options.restart === true) restartBootsQueuedForTesting += 1;
  void ensureRuntimeForChat(chatId, options).catch(() => {
    // Failure is already written into session/log state by bootRuntimeForSession.
  });
}

function takeRestartBootsQueuedForTesting() {
  const count = restartBootsQueuedForTesting;
  restartBootsQueuedForTesting = 0;
  return count;
}

function getRuntimeStateForChat(chatId, store = readStoreSync()) {
  const session = findSessionByChatId(store, chatId);
  if (!session) {
    return {
      session: null,
      running: false,
      booting: false,
      persistedStarting: false,
      acceptingTraffic: false,
      runtimePort: null,
      lastActivityAt: null,
    };
  }
  const tracked = runtimeChildren.get(session.sessionId);
  // Process liveness may intentionally lag one mutation while /patch writes
  // into that child. Token identity still fences a superseded lifecycle; the
  // patch promotes tracked.mutationRevision only after the workspace write.
  const trackedOwnsLifecycle = Boolean(
    tracked && (tracked.lifecycleToken ?? null) === (session.lifecycleToken ?? null),
  );
  const running = Boolean(trackedOwnsLifecycle && tracked && tracked.child.exitCode === null);
  // `status:"starting"` is persisted and may survive a host restart; it is not
  // proof that this process owns a live boot. Only the in-memory boot chain is.
  const booting = inflightBootByChat.has(chatId);
  const runtimePort =
    tracked?.port ?? (Number.isFinite(Number(session.runtimePort)) ? Number(session.runtimePort) : null);
  return {
    session,
    running,
    booting,
    persistedStarting: session.status === "starting",
    acceptingTraffic: Boolean(running && tracked && tracked.acceptingTraffic !== false),
    runtimePort,
    // Proxy/readiness address; null until a tracked runtime exists in machine mode.
    runtimeTarget: running ? runtimeTargetForTracked(tracked, runtimePort) : null,
    lastActivityAt: Number.isFinite(tracked?.lastActivityAt) ? tracked.lastActivityAt : null,
  };
}

async function hibernateChatRuntime(chatId) {
  const data = readStoreSync();
  const session = findSessionByChatId(data, chatId);
  if (!session) return null;
  await stopRuntimeForSession(session);
  // SM-080: the guest stays up (a quick return only restarts the dev process)
  // and its idle clock starts now — the viewer was here until this call. The
  // idle sweep destroys it after PREVIEW_GUEST_IDLE_DESTROY_MS.
  noteGuestActivity(chatId);
  return session;
}

/**
 * Idle-reaper (M#fly1): stoppa dev-runtimes som varken fått proxytrafik eller
 * har en öppen preview-socket (≈ öppen iframe) på RUNTIME_IDLE_STOP_MS.
 * Sessionen markeras `hibernated` — samma vilotillstånd som klientens
 * hibernate-anrop — så att status-pollningen INTE auto-bootar om den; nästa
 * riktiga preview-besök väcker den via den vanliga startsidan i proxyn.
 *
 * SM-080: i maskinläge förstörs därefter gäster som varit inaktiva i
 * PREVIEW_GUEST_IDLE_DESTROY_MS, även de som saknar spårad runtime (efter en
 * host-omstart). Det svepet körs även när runtime-reapern är avstängd.
 */
async function sweepIdleRuntimes(nowMs = Date.now()) {
  const stoppedRuntimes = RUNTIME_IDLE_STOP_MS > 0 ? await stopIdleRuntimes(nowMs) : 0;
  const guests = isMachineRuntime()
    ? await sweepIdleGuestMachines(nowMs).catch(() => ({ destroyed: [] }))
    : { destroyed: [] };
  return { stoppedRuntimes, destroyedGuestMachines: guests.destroyed.length };
}

async function stopIdleRuntimes(nowMs) {
  let stoppedRuntimes = 0;
  for (const [sessionId, tracked] of [...runtimeChildren.entries()]) {
    const chatId = typeof tracked.chatId === "string" ? tracked.chatId : "";
    if (chatId && inflightBootByChat.has(chatId)) continue;
    if (chatId && activeVerifyChatKeys.has(safeChatKey(chatId))) continue;
    if (chatId && activePreviewSocketCount(chatId) > 0) continue;
    const session = chatId ? findSessionByChatId(readStoreSync(), chatId) : null;
    if (
      session?.readinessState === "starting" &&
      tracked.child &&
      tracked.child.exitCode === null
    ) {
      continue;
    }
    const lastActivityAt = Number.isFinite(tracked.lastActivityAt)
      ? tracked.lastActivityAt
      : 0;
    if (nowMs - lastActivityAt < RUNTIME_IDLE_STOP_MS) continue;
    if (beforeIdleLifecycleCheckForTesting) {
      await beforeIdleLifecycleCheckForTesting({ chatId, sessionId, tracked });
    }
    await withChatLifecycleLock(chatId, async () => {
      const currentTracked = runtimeChildren.get(sessionId);
      if (currentTracked !== tracked) return;
      if (chatId && inflightBootByChat.has(chatId)) return;
      if (chatId && activeVerifyChatKeys.has(safeChatKey(chatId))) return;
      if (chatId && activePreviewSocketCount(chatId) > 0) return;

      const currentSession = chatId ? findSessionByChatId(readStoreSync(), chatId) : null;
      const trackedLifecycle = {
        sessionId,
        lifecycleToken: tracked.lifecycleToken ?? null,
        mutationRevision: tracked.mutationRevision ?? null,
      };
      if (currentSession && !sameSessionLifecycle(currentSession, trackedLifecycle)) return;
      if (
        currentSession?.readinessState === "starting" &&
        tracked.child &&
        tracked.child.exitCode === null
      ) {
        return;
      }
      const currentLastActivityAt = Number.isFinite(tracked.lastActivityAt)
        ? tracked.lastActivityAt
        : 0;
      if (nowMs - currentLastActivityAt < RUNTIME_IDLE_STOP_MS) return;

      const previewSessionId =
        typeof tracked.previewSessionId === "string" && tracked.previewSessionId.trim()
          ? tracked.previewSessionId.trim()
          : null;
      // Mark `hibernated` before the stop, but only while the snapshotted child
      // and lifecycle are still current under the same per-chat lock as start.
      let marked = currentSession === null;
      if (currentSession) {
        await updateSessionById(sessionId, (stored) => {
          if (!sameSessionLifecycle(stored, trackedLifecycle)) return;
          stored.status = "hibernated";
          stored.lastAction = "idle_stop";
          stored.updatedAt = nowIso();
          marked = true;
        }).catch(() => null);
      }
      if (!marked || runtimeChildren.get(sessionId) !== tracked) return;
      const stopped = await stopTrackedRuntime(sessionId, null).catch(() => false);
      if (!stopped) return;
      stoppedRuntimes += 1;
      if (previewSessionId) {
        await appendRuntimeLog(
          previewSessionId,
          `Runtime idle-stopped after ${Math.round(RUNTIME_IDLE_STOP_MS / 60000)} min without preview traffic; next visit boots it again.`,
        ).catch(() => {});
      }
    });
  }
  return stoppedRuntimes;
}

function createFakeRuntimeChildForTesting() {
  // Must be stoppable on POSIX. `stopChildProcessTree` signals first, then
  // waits for `close`. A plain `{ exitCode: null }` throws on Linux
  // (`child.kill is not a function`) so the idle reaper counts 0 — Windows
  // hides this because it uses taskkill and only waits for that helper.
  // Emit `close` asynchronously: the production stop path registers the
  // listener after kill(), matching a real child_process.
  const child = new EventEmitter();
  child.exitCode = null;
  child.killed = false;
  child.kill = () => {
    if (child.exitCode !== null) return;
    child.killed = true;
    child.exitCode = 1;
    queueMicrotask(() => child.emit("close", 1, null));
  };
  return child;
}

function setRuntimeStateForTesting(params) {
  const sessionId = params.sessionId;
  if (params.running) {
    const stored = findSessionByChatId(readStoreSync(), params.chatId);
    runtimeChildren.set(sessionId, {
      child: createFakeRuntimeChildForTesting(),
      port: params.runtimePort,
      chatId: params.chatId,
      previewSessionId: params.previewSessionId ?? "",
      lifecycleToken:
        params.lifecycleToken === undefined
          ? stored?.lifecycleToken ?? null
          : params.lifecycleToken ?? null,
      mutationRevision:
        params.mutationRevision === undefined
          ? readMutationRevision(stored)
          : readMutationRevision(params),
      workspaceDir: params.workspaceDir ?? null,
      recentOutput: Array.isArray(params.recentOutput) ? params.recentOutput : [],
      lastActivityAt: Number.isFinite(params.lastActivityAt) ? params.lastActivityAt : Date.now(),
      acceptingTraffic: params.acceptingTraffic !== false,
      bootId: Number.isFinite(params.bootId) ? params.bootId : nextRuntimeBootId++,
    });
  } else {
    runtimeChildren.delete(sessionId);
  }
  if (params.booting) {
    inflightBootByChat.set(params.chatId, new Promise(() => {}));
  } else {
    inflightBootByChat.delete(params.chatId);
  }
}

function clearRuntimeStateForTesting(chatId, sessionId) {
  runtimeChildren.delete(sessionId);
  inflightBootByChat.delete(chatId);
  bootChainByChat.delete(chatId);
  queuedRestartBootByChat.delete(chatId);
  clearHotPatchWritten(chatId);
  clearPreviewDocumentServedAt(chatId);
}

function setBootRunnerForTesting(runner) {
  bootRunnerForChat = runner ?? bootRuntimeForSession;
}

function setBeforeIdleLifecycleCheckForTesting(hook) {
  beforeIdleLifecycleCheckForTesting = typeof hook === "function" ? hook : null;
}

function setAfterRuntimeStopBeforeSpawnForTesting(hook) {
  afterRuntimeStopBeforeSpawnForTesting = typeof hook === "function" ? hook : null;
}

function setSpawnDevServerChildForTesting(factory) {
  spawnDevServerChildForTesting = typeof factory === "function" ? factory : null;
}

function getTrackedRuntimeReceiptForTesting(sessionId) {
  const tracked = runtimeChildren.get(sessionId);
  if (!tracked) return null;
  return {
    mutationRevision: readMutationRevision(tracked),
    versionId: tracked.versionId ?? null,
    lifecycleToken: tracked.lifecycleToken ?? null,
    bootId: tracked.bootId ?? null,
  };
}

module.exports = {
  probeReadinessAfterPatch,
  applyRuntimePatch,
  promoteTrackedRuntimeReceipt,
  runtimeExitOwnsStoredSession,
  assertCurrentSessionLifecycle,
  isSameVersionPatchAdoption,
  refreshWorkspaceAfterAdoptedPatch,
  takeRestartBootsQueuedForTesting,
  classifyRuntimeCleanExitLoop,
  RUNTIME_CLEAN_EXIT_LIMIT,
  RUNTIME_CLEAN_EXIT_WINDOW_MS,
  classifyRuntimeBootFailureLoop,
  nextInstallAttemptRevision,
  RUNTIME_BOOT_FAILURE_LIMIT,
  RUNTIME_BOOT_FAILURE_WINDOW_MS,
  htmlLooksLikeBuildError,
  waitForReady,
  exposeRuntimeToClients,
  clearStaleNextDevLock,
  stopTrackedRuntime,
  stopRuntimeForSession,
  bootRuntimeForSession,
  ensureRuntimeForChat,
  queueRuntimeBoot,
  getRuntimeStateForChat,
  runtimeTargetForTracked,
  hibernateChatRuntime,
  sweepIdleRuntimes,
  setRuntimeStateForTesting,
  createFakeRuntimeChildForTesting,
  clearRuntimeStateForTesting,
  setBootRunnerForTesting,
  setBeforeIdleLifecycleCheckForTesting,
  setAfterRuntimeStopBeforeSpawnForTesting,
  setSpawnDevServerChildForTesting,
  getTrackedRuntimeReceiptForTesting,
};
