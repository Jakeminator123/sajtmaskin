"use client";

import { useEffect, useRef, useState } from "react";
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import { pollBackoffDelayMs, pollRetryAfterMs } from "@/lib/hooks/poll-backoff";
import type { VersionStatus } from "@/lib/logging/event-bus-types";

/**
 * Read-only client view of the OMTAG-06 server-side `selectVersionStatus`
 * projection. Polls `/api/engine/chats/[chatId]/version-status` so the
 * builder UI can derive its display state from the **bus stream**
 * directly, instead of inferring it from the now-removed parallel
 * DB-helper path (the former `resolveEngineVersionDisplayStatus` in
 * `src/lib/db/engine-version-lifecycle.ts`).
 *
 * Migration note: as of område 6-2 the builder's status surfaces read
 * the bus instead of the legacy DB resolver — `BuilderShellContent` via
 * this hook (live polling of the active version), and `VersionHistory`
 * via the server-enriched `busStatus` field on `/versions`.
 * Single-writer-per-surface: each surface has exactly one status
 * channel, no "halvt byte" between the two.
 *
 * Polling cadence is intentionally light (default 4s), pauses while the tab is
 * hidden, and backs off exponentially while the endpoint is failing (A2 —
 * honouring `Retry-After` from a degraded 503). It stops once the
 * projection is STABLE — `done` AND its `eventCount` unchanged vs the
 * previous fetch — rather than on the first `done`. Server
 * postchecks run after finalize and can emit a late
 * `version.degraded`, so stopping on the first `done` would miss it and
 * render a degraded version as solid green (Finding A, område 6-3). A
 * `failed` phase is rechecked slowly for a bounded window, because a server
 * repair can still promote the same version.
 *
 * The shell also keys `refreshNonce` from the server projection returned
 * by the existing /versions poll. Late changes restart this read-only hook
 * even after stable polling stopped; no client job/completion callback is
 * required. Explicit generation/user refreshes remain supported.
 */

const DEFAULT_POLL_INTERVAL_MS = 4_000;

/**
 * Client-side ultimate backstop against a perpetual "Verifierar" spinner: stop
 * polling once the projection has stayed non-terminal (never `done`/`failed`)
 * for this long. Set strictly ABOVE the server-side stale-verification watchdog
 * (`STALE_VERIFICATION_TIMEOUT_MS`, ~= the verify/repair route budget) so the
 * server settles a genuinely stuck version to `failed` FIRST — and the client
 * observes that terminal phase on its next poll. This cap therefore only trips
 * when the projection itself never resolves (e.g. `/version-status` unreachable),
 * where continuing to poll forever helps nobody. Kept as a plain client
 * constant (not imported from server `defaults.ts`) to avoid pulling server-only
 * code into the client bundle; the value just needs to exceed the server budget.
 */
const DEFAULT_MAX_NON_TERMINAL_POLL_MS = 16 * 60_000;
export const VERSION_STATUS_TIMEOUT = "verification_status_timeout";

/**
 * A `failed` projection is not always final: gate-fail → server repair →
 * accept → promoted happens inside the same version, and nothing on the client
 * triggers a refetch when it lands. `/version-status` upgrades that stale bus
 * `failed` only when the DB row is both `passed` and `promoted` (M#flap1 in
 * `reconcileTerminalDbState`), so rechecking can surface the authoritative
 * outcome but never paint a failed version green. Window covers the static
 * verify/repair route budget (950 s); cadence is deliberately slow.
 */
const DEFAULT_MAX_FAILED_RECHECK_MS = 16 * 60_000;
const FAILED_RECHECK_INTERVAL_MS = 15_000;

type FetchResponseOk = { ok: true; versionId: string; status: VersionStatus };
type FetchResponseErr = { ok: false; error: string };

/**
 * One completed poll. `ok: false` covers both a failed response and a thrown
 * fetch, and drives the backoff; `retryAfterMs` carries the server's hint from
 * a degraded 503 (see `transientDbResponseIfRetryable`).
 */
type FetchOutcome = {
  status: VersionStatus | null;
  ok: boolean;
  retryAfterMs: number | null;
};

type FetchState = {
  status: VersionStatus | null;
  identity: { chatId: string; versionId: string } | null;
  loading: boolean;
  error: string | null;
};

export function useVersionStatus(params: {
  chatId: string | null;
  versionId: string | null;
  /**
   * Override poll interval. Set to `0` to disable polling — the hook
   * still does an initial fetch when the params are present.
   */
  pollIntervalMs?: number;
  /**
   * Bump a counter from the parent to force-refresh outside the
   * polling cadence (e.g. after a repair-triggered button press).
   */
  refreshNonce?: number | string;
  /**
   * Override the wall-clock cap after which a never-terminal projection stops
   * polling (see `DEFAULT_MAX_NON_TERMINAL_POLL_MS`). Mainly for tests.
   */
  maxNonTerminalMs?: number;
  /**
   * How long a `failed` projection keeps being rechecked before polling stops
   * (see `DEFAULT_MAX_FAILED_RECHECK_MS`). Mainly for tests.
   */
  maxFailedRecheckMs?: number;
}): FetchState {
  const {
    chatId,
    versionId,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    refreshNonce = 0,
    maxNonTerminalMs = DEFAULT_MAX_NON_TERMINAL_POLL_MS,
    maxFailedRecheckMs = DEFAULT_MAX_FAILED_RECHECK_MS,
  } = params;
  const [state, setState] = useState<FetchState>({
    status: null,
    identity: null,
    loading: false,
    error: null,
  });

  const lastKeyRef = useRef<string | null>(null);
  // Finding A (område 6-3): the `eventCount` from the immediately
  // preceding fetch. We only stop polling a `done` projection once this
  // count holds steady, so a late `version.degraded` (which bumps the
  // count) is always observed before polling ends. `null` = no prior
  // fetch yet for this key.
  const prevEventCountRef = useRef<number | null>(null);
  // Wall-clock timestamp of the first non-terminal poll for the current key —
  // drives the client-side perpetual-spinner backstop. `null` = not in a
  // tracked non-terminal window. Reset per key, while a `failed` recheck owns
  // the watch, when a real phase leaves `failed`, and whenever `done` is reached.
  const nonTerminalStartRef = useRef<number | null>(null);
  // Wall-clock timestamp of the first `failed` poll for the current key.
  // Survives a later transport failure (`null`); only a real other phase clears it.
  const failedStartRef = useRef<number | null>(null);
  // Latest `failed` projection for this key. State is not cleared on key
  // change, so a transport error must restore this snapshot rather than the
  // status still sitting in state.
  const lastFailedStatusRef = useRef<VersionStatus | null>(null);

  useEffect(() => {
    if (!chatId || !versionId) {
      lastKeyRef.current = null;
      return;
    }
    const identity = { chatId, versionId };

    const key = `${chatId}:${versionId}:${refreshNonce}`;
    lastKeyRef.current = key;
    // Fresh stability tracking for each (chat, version, refresh) key.
    prevEventCountRef.current = null;
    nonTerminalStartRef.current = null;
    failedStartRef.current = null;
    lastFailedStatusRef.current = null;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled && lastKeyRef.current === key) {
        setState((prev) => ({ ...prev, loading: true, error: null }));
      }
    });

    const url = `${engineChatBaseUrl(chatId)}/version-status?versionId=${encodeURIComponent(versionId)}`;

    async function fetchOnce(): Promise<FetchOutcome> {
      try {
        const res = await fetch(url, { cache: "no-store" });
        const data = (await res.json()) as FetchResponseOk | FetchResponseErr;
        if (!res.ok || data.ok !== true || data.versionId !== versionId) {
          if (!cancelled && lastKeyRef.current === key) {
            const message = "error" in data ? data.error
              : !res.ok ? `HTTP ${res.status}` : "Version status identity mismatch";
            setState({ status: null, identity: null, loading: false, error: message });
          }
          return { status: null, ok: false, retryAfterMs: pollRetryAfterMs(res) };
        }
        if (!cancelled && lastKeyRef.current === key) {
          setState({ status: data.status, identity, loading: false, error: null });
        }
        return { status: data.status, ok: true, retryAfterMs: null };
      } catch (err) {
        if (!cancelled && lastKeyRef.current === key) {
          setState({
            status: null,
            identity: null,
            loading: false,
            error: err instanceof Error ? err.message : "Network error",
          });
        }
        return { status: null, ok: false, retryAfterMs: null };
      }
    }
    // Safety cap: stop after at most this many `done` confirmation polls
    // even if `eventCount` never settles, so a projection whose count
    // keeps changing can never poll forever. Stability is normally
    // reached within 1–2 polls.
    const MAX_DONE_CONFIRM_POLLS = 5;
    let doneConfirmPolls = 0;

    // Finding A (område 6-3): decide whether to stop polling after a
    // fetch. A `done: true` projection is NOT necessarily final — the
    // client post-check flow runs after finalize and may emit a late
    // `version.degraded` (product-postcheck skipped/crashed). Stopping on
    // the first `done` would miss that and show solid green for a degraded
    // version (the false-green the område 6/7 invariant forbids). So we
    // stop only once the projection is STABLE (`done` + `eventCount`
    // unchanged vs the previous fetch) — guaranteeing a late degradation,
    // which bumps `eventCount`, is observed first. `failed` is rechecked
    // slowly for a bounded window (see `DEFAULT_MAX_FAILED_RECHECK_MS`):
    // only the server's M#flap1 reconcile can turn it into `done`.
    // A transport failure during that window is not a phase change.
    const shouldStopPolling = (s: VersionStatus | null): boolean => {
      if (s?.phase === "failed") {
        prevEventCountRef.current = s.eventCount ?? null;
        const now = Date.now();
        failedStartRef.current ??= now;
        lastFailedStatusRef.current = s;
        // The failed window owns the watch, so the earlier non-terminal clock
        // must not stay armed underneath it.
        nonTerminalStartRef.current = null;
        return now - failedStartRef.current > maxFailedRecheckMs;
      }
      // `null` is a dropped response, not a phase. Restarting the failed
      // window here — or applying the non-terminal cap — stops the recheck
      // before a repair can land.
      if (s == null && failedStartRef.current !== null) {
        const lastFailed = lastFailedStatusRef.current;
        if (lastFailed && !cancelled && lastKeyRef.current === key) {
          setState((prev) => ({ ...prev, status: lastFailed, identity }));
        }
        return Date.now() - failedStartRef.current > maxFailedRecheckMs;
      }
      // A real phase that leaves `failed` (verifying, repairing, done, …)
      // is assessed from scratch.
      if (failedStartRef.current !== null) {
        nonTerminalStartRef.current = null;
      }
      failedStartRef.current = null;
      lastFailedStatusRef.current = null;
      // Terminal-neutral supersede (2026-07): the row was replaced by a newer
      // version — nothing more will ever arrive for it. Hard-stop like failed.
      if (s?.phase === "superseded") return true;
      if (
        s?.phase === "blocked" &&
        s.verificationBlocked === true &&
        s.lastBuildError?.failureCode === "integration_migration_required"
      ) {
        return true;
      }

      const prev = prevEventCountRef.current;
      const current = s?.eventCount ?? null;
      prevEventCountRef.current = current;

      if (s?.done !== true) {
        // Still in-flight (or a transient fetch error → null): keep
        // polling and restart the done-confirmation window.
        doneConfirmPolls = 0;
        // Perpetual-spinner backstop: if the projection never reaches a
        // terminal phase within the cap, stop polling. The server-side
        // stale-verification watchdog (shared by /version-status + /readiness)
        // normally settles a genuinely stuck version to `failed` well before
        // this, so reaching the cap means the projection itself never resolved
        // — surface it as an error rather than spin (or churn network) forever.
        const now = Date.now();
        if (nonTerminalStartRef.current === null) {
          nonTerminalStartRef.current = now;
        } else if (now - nonTerminalStartRef.current > maxNonTerminalMs) {
          if (!cancelled && lastKeyRef.current === key) {
            setState((prevState) => ({
              ...prevState,
              loading: false,
              error: VERSION_STATUS_TIMEOUT,
            }));
          }
          return true;
        }
        return false;
      }

      // Reached a `done` projection → clear the non-terminal window so a later
      // (post-refresh) non-terminal phase starts a fresh cap.
      nonTerminalStartRef.current = null;

      doneConfirmPolls += 1;
      // Stable: `done` AND no new event since the previous fetch.
      if (prev !== null && current === prev) return true;
      // First `done` fetch (no prior to compare) or a late event just
      // bumped the count → not stable yet; keep polling within the cap.
      return doneConfirmPolls >= MAX_DONE_CONFIRM_POLLS;
    };

    // A2: the poll is a self-scheduling timeout chain rather than a fixed
    // `setInterval`, so a failing endpoint can be given a longer next delay
    // (exponential backoff + `Retry-After`) and a hidden tab can skip polling
    // entirely. A healthy poll still ticks at exactly `pollIntervalMs`.
    const pollingEnabled = pollIntervalMs > 0;
    let timeoutId: number | undefined;
    let consecutiveErrors = 0;
    let stopped = false;
    let resumeWhenVisible = false;

    const clearPendingTick = () => {
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
        timeoutId = undefined;
      }
    };

    const documentHidden = () =>
      typeof document !== "undefined" && document.visibilityState === "hidden";

    // Nothing else serialises the ticks, so a quick hide/show (or a resume
    // landing on top of the mount fetch) could otherwise run two polls at once
    // — doubling load on the very route A2 protects and letting the two
    // `shouldStopPolling` calls mutate the shared stability state out of order.
    let inFlight = false;
    const fetchGuarded = async (): Promise<FetchOutcome | null> => {
      if (inFlight) return null;
      inFlight = true;
      try {
        return await fetchOnce();
      } finally {
        inFlight = false;
      }
    };

    const nextDelayMs = (outcome: FetchOutcome) =>
      outcome.ok
        ? outcome.status?.phase === "failed"
          ? Math.max(pollIntervalMs, FAILED_RECHECK_INTERVAL_MS)
          : pollIntervalMs
        : Math.max(
            pollBackoffDelayMs(pollIntervalMs, consecutiveErrors),
            outcome.retryAfterMs ?? 0,
          );

    const scheduleNextTick = (delayMs: number) => {
      clearPendingTick();
      if (cancelled || stopped || lastKeyRef.current !== key) return;
      // A hidden tab has nothing to render — park the loop and let
      // `visibilitychange` restart it, so a backgrounded builder stops
      // contributing to the pool pressure that caused the 500-storm.
      if (documentHidden()) {
        resumeWhenVisible = true;
        return;
      }
      timeoutId = window.setTimeout(() => void runTick(), delayMs);
    };

    // Codex P2 #1 guard: a poll started under this key can resolve after
    // cleanup or after the (chatId/versionId/refreshNonce) key changed.
    // `shouldStopPolling` mutates the shared `prevEventCountRef`, so a stale
    // in-flight poll must never reach it — otherwise it corrupts the new key's
    // stability tracking.
    const runTick = async () => {
      if (cancelled || stopped || lastKeyRef.current !== key) return;
      // The tab may have been hidden after this tick was armed — park instead
      // of firing, so a backgrounded builder never polls at all.
      if (documentHidden()) {
        clearPendingTick();
        resumeWhenVisible = true;
        return;
      }
      const outcome = await fetchGuarded();
      // A poll is already running; it schedules the next tick when it lands.
      if (outcome === null) return;
      if (cancelled || lastKeyRef.current !== key) return;
      if (shouldStopPolling(outcome.status)) {
        stopped = true;
        clearPendingTick();
        return;
      }
      consecutiveErrors = outcome.ok ? 0 : consecutiveErrors + 1;
      scheduleNextTick(nextDelayMs(outcome));
    };

    const handleVisibilityChange = () => {
      if (cancelled || stopped || lastKeyRef.current !== key) return;
      if (documentHidden()) {
        // Cancel an armed tick right away rather than letting it fire once more.
        clearPendingTick();
        resumeWhenVisible = true;
        return;
      }
      if (!resumeWhenVisible) return;
      resumeWhenVisible = false;
      // Cleared so the resumed tick can never race a leftover timeout.
      clearPendingTick();
      void runTick();
    };

    if (pollingEnabled && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    void fetchGuarded().then((outcome) => {
      if (outcome === null) return;
      if (cancelled || lastKeyRef.current !== key) return;
      if (!pollingEnabled) return;
      if (shouldStopPolling(outcome.status)) {
        stopped = true;
        return;
      }
      consecutiveErrors = outcome.ok ? 0 : 1;
      scheduleNextTick(nextDelayMs(outcome));
    });

    return () => {
      cancelled = true;
      clearPendingTick();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [chatId, versionId, pollIntervalMs, refreshNonce, maxNonTerminalMs, maxFailedRecheckMs]);

  if (!chatId || !versionId) {
    return { status: null, identity: null, loading: false, error: null };
  }
  if (state.status && (state.identity?.chatId !== chatId || state.identity.versionId !== versionId)) {
    return { status: null, identity: null, loading: true, error: null };
  }
  return state;
}
