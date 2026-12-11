"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { fetchPreviewStatus } from "@/lib/builder/preview-session/api";
import { describePreviewDiagnosticCode } from "@/lib/gen/preview/diagnostics";
import { isTerminalPreviewStatus } from "@/lib/gen/preview/preview-contract";
import {
  isSameTier2PreviewSession,
  isTier2LivePreviewUrl,
  rehomeTier2PreviewUrl,
} from "@/lib/gen/preview/preview-url-classifier";
import { detectOwnEnginePreviewIssue, type PreviewIssuePayload } from "./iframe-diagnostics";

const PREVIEW_READY_TIMEOUT_MS = 45_000;
const PREVIEW_READY_POLL_MS = 250;
// Match the preview host's 4s starting-page refresh and leave ample room in
// the shared 60 requests/minute preview-status bucket (including other tabs
// and the bounded recovery window that can run after a timeout).
const TIER2_STATUS_POLL_MS = 4_000;
// `/preview-status` legally reports `starting` for a 90s boot grace. Allow two
// complete poll intervals beyond that boundary before failing closed.
const TIER2_LOAD_TIMEOUT_MS = 90_000 + TIER2_STATUS_POLL_MS * 2;
// A matching running receipt starts a same-src reload. That reload has its own
// bounded recovery window and must not inherit the nearly-expired boot timer.
const TIER2_READY_RELOAD_TIMEOUT_MS = 15_000;
// The normal timeout still reports the suspect session to the controller. A
// short, read-only status window then gives that exact session time to finish
// starting without creating another restart loop or an unbounded poller.
const TIER2_LATE_RECOVERY_WINDOW_MS = 30_000;
// After the 30s late-recovery window the red banner can still sit on a
// healthy site (prod 2026-08-31, chat 47607bca): Fly finished after both
// the 98s boot deadline and the 30s tail. Keep a sparse, read-only poll
// (~12s) so a later matching running receipt can reuse ready-reload.
// 12s ≈ 5 req/min from this tab; together with the 4s boot/late polls
// and other tabs this stays inside the shared 60 req/min bucket.
const TIER2_SELF_HEAL_POLL_MS = 12_000;
// POLLTAK (2026-12-11): den glesa pollen hade varken tak eller paus. En
// bortglömd flik frågade var 12:e s för evigt, också när svaret uteblev (nät,
// 429, 5xx efter Redis-taket) och i dold flik; varje fråga kostar 2–4
// Redis-kommandon. Uteblivet svar dubblar nu väntan upp till 2 min, och ett
// giltigt svar återställer 12 s.
const TIER2_SELF_HEAL_MAX_POLL_MS = 120_000;
// Total väntan per identitet innan pollen ger upp. En kall maskinstart tar upp
// till cirka 10 min (`usePreviewHeartbeat.ts`), en normal 115–125 s
// (`useStalledFlag.ts`); 20 min här plus 98 s boot och 30 s sen återhämtning
// ger mer än dubbla värsta kallstarten. Väntan i dold flik räknas inte.
const TIER2_SELF_HEAL_BUDGET_MS = 20 * 60_000;
// SM-074: en self-heal-reload vars onLoad missar 15s-fönstret får inte döda
// hela läkningen — första kompileringen efter en VM-omstart kan ta längre på
// delad CPU. Taket håller det ändå ändligt: max så här många reload-försök
// per identitet, och varje försök kräver ett nytt matchande running-kvitto.
const TIER2_SELF_HEAL_MAX_RELOADS = 3;
// The boot-deadline's final status check must itself be bounded: a hung
// /preview-status request may otherwise suppress the failure state forever.
const TIER2_FINAL_CHECK_TIMEOUT_MS = 5_000;

type Tier2StatusReceipt = Awaited<ReturnType<typeof fetchPreviewStatus>>;

/**
 * SM-074, reviderad rotorsak (prod 2026-09-01, chat c2371f9c): en follow-up
 * mot en hibernerad VM handoff:ade den gamla sessionens identitet medan boot:en
 * kom upp under en ny (`preview_url_handoff` bar ps_gammal; hosten svarade
 * `running` med ps_ny). Alla kvitton föll då för evigt på identitetsmatchningen
 * och varje återhämtningsväg dog — permanent falsk banner + död inspector.
 *
 * Det här läser ett sådant kvitto som SESSIONSROTATION: `running` eller
 * `starting`, exakt förväntad version, samma kanoniska tier-2-session-URL —
 * men annan session/lifecycle. `starting` räknas sedan 2026-11-11 (chat
 * ff62820f): servern hade startat en ny session för versionen, buildern höll
 * kvar det gamla id:t, dömde ut den nya som misstänkt och tvångsstartade om den.
 * Efter adoption följer pollen den nya sessionen tills den kör. Allt annat (fel
 * version, annan chat-URL, stoppad/terminal) returnerar null och behåller
 * fail-closed-beteendet.
 *
 * M03 (prod 2026-11-20, chatt 3fdcf6be): en adress sparad före bytet av
 * PREVIEW_HOST_ORIGIN_MODE pekar på hostens andra origin-form. Iframen hamnade
 * via 307 på chattens egen origin, kvittona bar den adressen, och kedjan dömde
 * dem som "annan session" för evigt. Samma chatt i den andra formen adopteras
 * nu som `previewUrl` (rutten behålls); en annan chatt eller värd godtas aldrig.
 */
function readTier2SessionRotation(params: {
  status: Tier2StatusReceipt;
  expectedVersionId: string;
  expectedPreviewSessionId: string;
  expectedLifecycleToken: string | null;
  expectedPreviewUrl: string;
}): { previewSessionId: string; lifecycleToken: string | null; previewUrl?: string } | null {
  const status = params.status;
  if (!status || (status.status !== "running" && status.status !== "starting")) return null;
  if (status.versionId !== params.expectedVersionId) return null;
  const movedUrl = rehomeTier2PreviewUrl(params.expectedPreviewUrl, status.previewUrl);
  if (!movedUrl && !isSameTier2PreviewSession(status.previewUrl, params.expectedPreviewUrl)) {
    return null;
  }
  const nextSessionId = status.previewSessionId?.trim() ?? "";
  if (!nextSessionId) return null;
  const nextLifecycleToken = status.lifecycleToken ?? null;
  if (
    !movedUrl &&
    nextSessionId === params.expectedPreviewSessionId &&
    nextLifecycleToken === params.expectedLifecycleToken
  ) {
    return null;
  }
  return {
    previewSessionId: nextSessionId,
    lifecycleToken: nextLifecycleToken,
    ...(movedUrl ? { previewUrl: movedUrl } : {}),
  };
}

export function usePreviewIframe(params: {
  previewUrl: string | null;
  refreshToken?: number;
  chatId: string | null;
  versionId: string | null;
  activePreviewSessionId?: string | null;
  /** Exact rendered host lifecycle; undefined means identity is not hydrated yet. */
  activePreviewLifecycleToken: string | null | undefined;
  isOwnEnginePreview: boolean;
  onPreviewSessionSuspect?: () => void;
  /**
   * SM-074 (reviderad rotorsak, prod 2026-09-01 chat c2371f9c): ett `running`-
   * kvitto för EXAKT förväntad version och samma kanoniska tier-2-session-URL
   * men NY previewSessionId/lifecycleToken betyder att VM:en nycklade om
   * sessionen (boot efter hibernate) — inte att previewn är trasig. Callbacken
   * låter controllern adoptera den nya identiteten; propsbytet startar om
   * kvitto-kedjan här, som därefter verifierar och släpper fram ytan. Utan
   * callback behålls det gamla fail-closed-beteendet oförändrat.
   */
  onPreviewSessionRotated?: (meta: {
    previewSessionId: string;
    versionId: string;
    lifecycleToken: string | null;
    /** M03: samma chatt i hostens andra origin-form; iframen ska dit. */
    previewUrl?: string;
  }) => void;
  reportOwnEngineRenderFailure: (payload: PreviewIssuePayload) => void;
  /** When set, this ref is used for the iframe element instead of an internal ref (shared with telemetry). */
  iframeRef?: MutableRefObject<HTMLIFrameElement | null>;
}) {
  const {
    previewUrl,
    refreshToken,
    chatId,
    versionId,
    activePreviewSessionId,
    activePreviewLifecycleToken,
    isOwnEnginePreview,
    onPreviewSessionSuspect,
    onPreviewSessionRotated,
    reportOwnEngineRenderFailure,
    iframeRef: externalIframeRef,
  } = params;

  const [iframeLoading, setIframeLoading] = useState(true);
  const [iframeError, setIframeError] = useState(false);
  const [iframeErrorMessage, setIframeErrorMessage] = useState<string | null>(null);
  const [iframeDiagnosticCode, setIframeDiagnosticCode] = useState<string | null>(null);
  // POLLTAK: självläkningen har slutat fråga utan att se `running`. Gränssnittet
  // får då inte längre säga att förhandsvisningen startar.
  const [tier2ReadyGaveUp, setTier2ReadyGaveUp] = useState(false);

  const internalIframeRef = useRef<HTMLIFrameElement | null>(null);
  const iframeRef = externalIframeRef ?? internalIframeRef;
  // Rotorsak prod 2026-08-31 (chattar 18e55beb, 757d2def): callbacken kom via
  // en inline-funktion i sidkontrollern och bytte identitet på varje render.
  // Identiteten kaskadade genom failTier2Ready → startTier2StatusPolling →
  // huvudeffekten, som då startade om kvitto-kedjan på VARJE builder-render —
  // varje omstart avbröt den pågående /preview-status-frågan (kancellerings-
  // stormen i DevTools), "running"-kvittot observerades aldrig, och en frisk
  // sajt dömdes ut med preview_ready_timeout efter 98 s. Callbacken hålls
  // därför i en ref: förälderns render-brus kan aldrig mer riva kedjan.
  const onPreviewSessionSuspectRef = useRef(onPreviewSessionSuspect);
  useLayoutEffect(() => {
    onPreviewSessionSuspectRef.current = onPreviewSessionSuspect;
  }, [onPreviewSessionSuspect]);
  // Samma latest-ref-skäl som ovan: adoption av en roterad session får aldrig
  // bero på callback-identiteten från förälderns senaste render.
  const onPreviewSessionRotatedRef = useRef(onPreviewSessionRotated);
  useLayoutEffect(() => {
    onPreviewSessionRotatedRef.current = onPreviewSessionRotated;
  }, [onPreviewSessionRotated]);
  const reportOwnEngineRenderFailureRef = useRef(reportOwnEngineRenderFailure);
  useLayoutEffect(() => {
    reportOwnEngineRenderFailureRef.current = reportOwnEngineRenderFailure;
  }, [reportOwnEngineRenderFailure]);
  const previewReadyTimerRef = useRef<number | null>(null);
  const tier2LoadTimerRef = useRef<number | null>(null);
  const tier2StatusPollTimerRef = useRef<number | null>(null);
  const tier2LateRecoveryDeadlineTimerRef = useRef<number | null>(null);
  const tier2StatusAbortRef = useRef<AbortController | null>(null);
  const tier2LoadIdentityRef = useRef<string | null>(null);
  const tier2LoadedFrameIdentityRef = useRef<string | null>(null);
  const tier2ReadyReloadIdentityRef = useRef<string | null>(null);
  const tier2RecoveryRequestedIdentityRef = useRef<string | null>(null);
  const tier2LateRecoveryIdentityRef = useRef<string | null>(null);
  const tier2SelfHealIdentityRef = useRef<string | null>(null);
  /**
   * SM-074: självläkningen gav tidigare upp permanent efter EN ready-reload
   * vars onLoad inte hann inom 15 s — men första sidladdningen efter en
   * VM-omstart kan ta längre än så på Flys delade CPU (första Next-kompilering).
   * Kontexten sparas så att en misslyckad self-heal-reload kan återuppta den
   * glesa pollen, och räknaren begränsar omförsöken så ingen reload-loop kan
   * uppstå: varje nytt försök kräver ett färskt matchande running-kvitto.
   */
  const tier2SelfHealContextRef = useRef<{
    identity: string;
    previewSessionId: string;
    expectedLifecycleToken: string | null;
    expectedChatId: string;
    expectedVersionId: string;
    expectedPreviewUrl: string;
  } | null>(null);
  const tier2SelfHealReloadAttemptsRef = useRef(0);
  // POLLTAK: förbrukad väntan för självläkningens identitet. Nollas bara när
  // identiteten byts, så att en återupptagen poll (SM-074) inte får nytt tak.
  const tier2SelfHealSpentMsRef = useRef(0);
  // POLLTAK: frågan som skulle ha gått medan fliken var dold; körs vid återkomst.
  const tier2SelfHealPausedPollRef = useRef<(() => void) | null>(null);
  const startTier2SelfHealPollingRef = useRef<
    (
      identity: string,
      previewSessionId: string,
      expectedLifecycleToken: string | null,
      expectedChatId: string,
      expectedVersionId: string,
      expectedPreviewUrl: string,
    ) => void
  >(() => {});

  const rememberSelfHealContext = (
    identity: string,
    previewSessionId: string,
    expectedLifecycleToken: string | null,
    expectedChatId: string,
    expectedVersionId: string,
    expectedPreviewUrl: string,
  ) => {
    if (tier2SelfHealContextRef.current?.identity !== identity) {
      tier2SelfHealReloadAttemptsRef.current = 0;
      tier2SelfHealSpentMsRef.current = 0;
    }
    tier2SelfHealContextRef.current = {
      identity,
      previewSessionId,
      expectedLifecycleToken,
      expectedChatId,
      expectedVersionId,
      expectedPreviewUrl,
    };
  };

  const stopTier2StatusPolling = useCallback(() => {
    if (tier2StatusPollTimerRef.current) {
      window.clearTimeout(tier2StatusPollTimerRef.current);
      tier2StatusPollTimerRef.current = null;
    }
    if (tier2LateRecoveryDeadlineTimerRef.current) {
      window.clearTimeout(tier2LateRecoveryDeadlineTimerRef.current);
      tier2LateRecoveryDeadlineTimerRef.current = null;
    }
    tier2StatusAbortRef.current?.abort();
    tier2StatusAbortRef.current = null;
    tier2SelfHealIdentityRef.current = null;
    tier2SelfHealPausedPollRef.current = null;
  }, []);

  const clearPreviewReadyTimer = useCallback(() => {
    if (previewReadyTimerRef.current) {
      window.clearTimeout(previewReadyTimerRef.current);
      previewReadyTimerRef.current = null;
    }
    if (tier2LoadTimerRef.current) {
      window.clearTimeout(tier2LoadTimerRef.current);
      tier2LoadTimerRef.current = null;
    }
    stopTier2StatusPolling();
    tier2LoadIdentityRef.current = null;
    tier2ReadyReloadIdentityRef.current = null;
    tier2RecoveryRequestedIdentityRef.current = null;
    tier2LateRecoveryIdentityRef.current = null;
    tier2SelfHealIdentityRef.current = null;
    tier2SelfHealContextRef.current = null;
    tier2SelfHealReloadAttemptsRef.current = 0;
    tier2SelfHealSpentMsRef.current = 0;
    setTier2ReadyGaveUp(false);
  }, [stopTier2StatusPolling]);

  const settleTier2Ready = useCallback(() => {
    setIframeLoading(false);
    setIframeError(false);
    setIframeErrorMessage(null);
    clearPreviewReadyTimer();
  }, [clearPreviewReadyTimer]);

  const failTier2Ready = useCallback(
    (identity: string) => {
      if (tier2LoadIdentityRef.current !== identity) return;
      // Bara en timeoutad ready-reload får återuppta self-heal. Boot-/finalcheck-
      // timeout ska fortfarande gå via late-recovery — annars hoppar vi över
      // 30s-fönstret och startar två pollers samtidigt.
      const timedOutReadyReload = tier2ReadyReloadIdentityRef.current === identity;
      if (tier2LoadTimerRef.current) {
        window.clearTimeout(tier2LoadTimerRef.current);
        tier2LoadTimerRef.current = null;
      }
      stopTier2StatusPolling();
      // Invalidate the receipt before invoking recovery so a late onLoad
      // cannot settle or restart polling after this timeout has fired.
      tier2LoadIdentityRef.current = null;
      tier2ReadyReloadIdentityRef.current = null;
      setIframeLoading(false);
      // Ägarbeslut 2026-09-01: timeout är tyst i UI. Recovery + telemetri
      // körs oförändrat; diagnostikkoden stannar för tester och logg.
      setIframeError(false);
      setIframeErrorMessage(null);
      setIframeDiagnosticCode("preview_ready_timeout");
      reportOwnEngineRenderFailureRef.current({
        message: "Preview remained blank after waiting for a ready receipt.",
        kind: "transport",
        code: "preview_ready_timeout",
        stage: "iframe",
        source: "tier2-ready-timeout",
      });
      if (tier2RecoveryRequestedIdentityRef.current !== identity) {
        tier2RecoveryRequestedIdentityRef.current = identity;
        onPreviewSessionSuspectRef.current?.();
      }
      const healContext = tier2SelfHealContextRef.current;
      if (
        timedOutReadyReload &&
        healContext &&
        healContext.identity === identity &&
        tier2SelfHealReloadAttemptsRef.current < TIER2_SELF_HEAL_MAX_RELOADS
      ) {
        startTier2SelfHealPollingRef.current(
          healContext.identity,
          healContext.previewSessionId,
          healContext.expectedLifecycleToken,
          healContext.expectedChatId,
          healContext.expectedVersionId,
          healContext.expectedPreviewUrl,
        );
      }
    },
    [stopTier2StatusPolling],
  );

  const startTier2ReadyReload = useCallback(
    (identity: string, expectedPreviewUrl: string) => {
      const iframe = iframeRef.current;
      const currentSrc = iframe?.getAttribute("src") || iframe?.src || "";
      if (
        !iframe ||
        !currentSrc ||
        !isSameTier2PreviewSession(expectedPreviewUrl, currentSrc)
      ) {
        // Never reload a frame that has drifted to another origin/chat-session
        // while the status request was in flight.
        tier2LoadIdentityRef.current = identity;
        failTier2Ready(identity);
        return;
      }

      stopTier2StatusPolling();
      if (tier2LoadTimerRef.current) {
        window.clearTimeout(tier2LoadTimerRef.current);
        tier2LoadTimerRef.current = null;
      }
      tier2LateRecoveryIdentityRef.current = null;
      tier2LoadIdentityRef.current = identity;
      tier2ReadyReloadIdentityRef.current = identity;
      setIframeLoading(true);
      setIframeError(false);
      setIframeDiagnosticCode(null);
      setIframeErrorMessage(null);
      iframe.src = currentSrc;
      tier2LoadTimerRef.current = window.setTimeout(
        () => failTier2Ready(identity),
        TIER2_READY_RELOAD_TIMEOUT_MS,
      );
    },
    [failTier2Ready, iframeRef, stopTier2StatusPolling],
  );

  const startTier2SelfHealPolling = useCallback(
    (
      identity: string,
      previewSessionId: string,
      expectedLifecycleToken: string | null,
      expectedChatId: string,
      expectedVersionId: string,
      expectedPreviewUrl: string,
    ) => {
      stopTier2StatusPolling();
      tier2SelfHealIdentityRef.current = identity;
      rememberSelfHealContext(
        identity,
        previewSessionId,
        expectedLifecycleToken,
        expectedChatId,
        expectedVersionId,
        expectedPreviewUrl,
      );

      // POLLTAK: väntan före nästa fråga. Uteblivet svar dubblar den (högst
      // 2 min); ett giltigt svar återställer 12 s.
      let delayMs = TIER2_SELF_HEAL_POLL_MS;

      // En dold flik frågar inte: frågan sparas och körs genast när fliken
      // syns igen (lyssnaren nedan). Hjärtslaget har sin egen regel.
      const pollOrPause = () => {
        if (tier2SelfHealIdentityRef.current !== identity) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          tier2SelfHealPausedPollRef.current = () => void pollStatus();
          return;
        }
        void pollStatus();
      };

      const scheduleNextPoll = () => {
        const remainingMs = TIER2_SELF_HEAL_BUDGET_MS - tier2SelfHealSpentMsRef.current;
        if (remainingMs <= 0) {
          // Taket nått utan `running`: sluta fråga och sluta lova att något
          // startar. Knappen för omstart och identitetsbyte nollställer.
          stopTier2StatusPolling();
          setTier2ReadyGaveUp(true);
          return;
        }
        const waitMs = Math.min(delayMs, remainingMs);
        tier2SelfHealSpentMsRef.current += waitMs;
        tier2StatusPollTimerRef.current = window.setTimeout(() => {
          tier2StatusPollTimerRef.current = null;
          pollOrPause();
        }, waitMs);
      };

      const pollStatus = async () => {
        if (tier2SelfHealIdentityRef.current !== identity) return;
        const abortController = new AbortController();
        tier2StatusAbortRef.current = abortController;
        const status = await fetchPreviewStatus({
          chatId: expectedChatId,
          versionId: expectedVersionId,
          previewSessionId,
          signal: abortController.signal,
        });
        if (
          abortController.signal.aborted ||
          tier2SelfHealIdentityRef.current !== identity
        ) {
          return;
        }

        tier2StatusAbortRef.current = null;
        const receiptMatchesIdentity =
          status?.versionId === expectedVersionId &&
          status.previewSessionId === previewSessionId &&
          (status.lifecycleToken ?? null) === expectedLifecycleToken &&
          isSameTier2PreviewSession(status.previewUrl, expectedPreviewUrl);
        if (status?.status === "running" && receiptMatchesIdentity) {
          tier2SelfHealIdentityRef.current = null;
          tier2SelfHealReloadAttemptsRef.current += 1;
          startTier2ReadyReload(identity, expectedPreviewUrl);
          return;
        }

        const rotation = readTier2SessionRotation({
          status,
          expectedVersionId,
          expectedPreviewSessionId: previewSessionId,
          expectedLifecycleToken,
          expectedPreviewUrl,
        });
        if (rotation && onPreviewSessionRotatedRef.current) {
          // En roterad session kan aldrig matcha den sparade identiteten, så
          // utan adoption skulle den glesa pollen läsa för evigt utan att läka.
          stopTier2StatusPolling();
          onPreviewSessionRotatedRef.current({ ...rotation, versionId: expectedVersionId });
          return;
        }

        // Terminal receipts do not carry this tab's identity. `/preview-status`
        // answers `missing` with versionId/previewSessionId/previewUrl = null,
        // and `version_mismatch` with the *session's* versionId. Requiring a
        // match left the 12s poll running forever on the real payloads.
        if (isTerminalPreviewStatus(status?.status)) {
          stopTier2StatusPolling();
          return;
        }

        // Starting, mismatch, or a dropped request: keep the banner and
        // keep reading until the budget is spent. Never notify the controller
        // again from this path.
        delayMs = status
          ? TIER2_SELF_HEAL_POLL_MS
          : Math.min(delayMs * 2, TIER2_SELF_HEAL_MAX_POLL_MS);
        scheduleNextPoll();
      };

      scheduleNextPoll();
    },
    [startTier2ReadyReload, stopTier2StatusPolling],
  );

  useEffect(() => {
    const resumePausedSelfHeal = () => {
      if (document.visibilityState === "hidden") return;
      const resume = tier2SelfHealPausedPollRef.current;
      if (!resume) return;
      tier2SelfHealPausedPollRef.current = null;
      resume();
    };
    document.addEventListener("visibilitychange", resumePausedSelfHeal);
    return () => document.removeEventListener("visibilitychange", resumePausedSelfHeal);
  }, []);
  // Latest-ref över en äkta cykel: `failTier2Ready` måste kunna återuppta
  // pollen (SM-074), men `startTier2SelfHealPolling` beror på
  // `startTier2ReadyReload`. Refen deklareras därför före callbacken så
  // `react-hooks/immutability` inte ser en useRef(callback)-mutation.
  useLayoutEffect(() => {
    startTier2SelfHealPollingRef.current = startTier2SelfHealPolling;
  }, [startTier2SelfHealPolling]);

  const startTier2StatusPolling = useCallback(
    (
      identity: string,
      previewSessionId: string,
      expectedLifecycleToken: string | null,
      expectedChatId: string,
      expectedVersionId: string,
      expectedPreviewUrl: string,
    ) => {
      if (
        tier2LoadIdentityRef.current !== identity ||
        tier2ReadyReloadIdentityRef.current === identity ||
        tier2RecoveryRequestedIdentityRef.current === identity
      ) {
        return;
      }

      stopTier2StatusPolling();
      const abortController = new AbortController();
      tier2StatusAbortRef.current = abortController;

      const pollStatus = async () => {
        if (abortController.signal.aborted || tier2LoadIdentityRef.current !== identity) return;
        const status = await fetchPreviewStatus({
          chatId: expectedChatId,
          versionId: expectedVersionId,
          previewSessionId,
          signal: abortController.signal,
        });
        if (abortController.signal.aborted || tier2LoadIdentityRef.current !== identity) return;

        const receiptMatchesIdentity =
          status?.versionId === expectedVersionId &&
          status.previewSessionId === previewSessionId &&
          (status.lifecycleToken ?? null) === expectedLifecycleToken &&
          isSameTier2PreviewSession(status.previewUrl, expectedPreviewUrl);

        if (status?.status === "running" && receiptMatchesIdentity) {
          // A running receipt can arrive while the iframe still displays the
          // host's HTTP-200 starting document. Reload the exact current src now
          // that the runtime accepts traffic, and reveal only on that reload's
          // subsequent onLoad.
          rememberSelfHealContext(
            identity,
            previewSessionId,
            expectedLifecycleToken,
            expectedChatId,
            expectedVersionId,
            expectedPreviewUrl,
          );
          startTier2ReadyReload(identity, expectedPreviewUrl);
          return;
        }

        const rotation = readTier2SessionRotation({
          status,
          expectedVersionId,
          expectedPreviewSessionId: previewSessionId,
          expectedLifecycleToken,
          expectedPreviewUrl,
        });
        if (rotation && onPreviewSessionRotatedRef.current) {
          // Rätt version kör, men VM:en nycklade om sessionen — adoptera den
          // nya identiteten i stället för att döma ut previewn som misstänkt.
          stopTier2StatusPolling();
          onPreviewSessionRotatedRef.current({ ...rotation, versionId: expectedVersionId });
          return;
        }

        if (status && !(status.status === "starting" && receiptMatchesIdentity)) {
          // Terminal/mismatched states belong to the existing recovery owner.
          // Keep the overlay covered while it acts, and avoid refetching this
          // terminal receipt every four seconds.
          stopTier2StatusPolling();
          tier2RecoveryRequestedIdentityRef.current = identity;
          onPreviewSessionSuspectRef.current?.();
          return;
        }

        tier2StatusPollTimerRef.current = window.setTimeout(
          () => void pollStatus(),
          TIER2_STATUS_POLL_MS,
        );
      };

      void pollStatus();
    },
    [startTier2ReadyReload, stopTier2StatusPolling],
  );

  const queueTier2LateRecoveryPolling = useCallback(
    (
      identity: string,
      previewSessionId: string,
      expectedLifecycleToken: string | null,
      expectedChatId: string,
      expectedVersionId: string,
      expectedPreviewUrl: string,
    ) => {
      if (tier2RecoveryRequestedIdentityRef.current !== identity) return;

      stopTier2StatusPolling();
      tier2LateRecoveryIdentityRef.current = identity;
      tier2LateRecoveryDeadlineTimerRef.current = window.setTimeout(() => {
        if (tier2LateRecoveryIdentityRef.current !== identity) return;
        tier2LateRecoveryIdentityRef.current = null;
        stopTier2StatusPolling();
        // Banner stays up after the 30s tail. A later matching running
        // receipt (prod 2026-08-31, chat 47607bca) must still be able
        // to take the existing ready-reload path — no new restart loop.
        startTier2SelfHealPollingRef.current(
          identity,
          previewSessionId,
          expectedLifecycleToken,
          expectedChatId,
          expectedVersionId,
          expectedPreviewUrl,
        );
      }, TIER2_LATE_RECOVERY_WINDOW_MS);

      const pollStatus = async () => {
        if (tier2LateRecoveryIdentityRef.current !== identity) return;
        const abortController = new AbortController();
        tier2StatusAbortRef.current = abortController;
        const status = await fetchPreviewStatus({
          chatId: expectedChatId,
          versionId: expectedVersionId,
          previewSessionId,
          signal: abortController.signal,
        });
        if (
          abortController.signal.aborted ||
          tier2LateRecoveryIdentityRef.current !== identity
        ) {
          return;
        }

        tier2StatusAbortRef.current = null;
        const receiptMatchesIdentity =
          status?.versionId === expectedVersionId &&
          status.previewSessionId === previewSessionId &&
          (status.lifecycleToken ?? null) === expectedLifecycleToken &&
          isSameTier2PreviewSession(status.previewUrl, expectedPreviewUrl);
        if (status?.status === "running" && receiptMatchesIdentity) {
          tier2LateRecoveryIdentityRef.current = null;
          rememberSelfHealContext(
            identity,
            previewSessionId,
            expectedLifecycleToken,
            expectedChatId,
            expectedVersionId,
            expectedPreviewUrl,
          );
          startTier2ReadyReload(identity, expectedPreviewUrl);
          return;
        }

        const rotation = readTier2SessionRotation({
          status,
          expectedVersionId,
          expectedPreviewSessionId: previewSessionId,
          expectedLifecycleToken,
          expectedPreviewUrl,
        });
        if (rotation && onPreviewSessionRotatedRef.current) {
          // Före den här grenen dog HELA återhämtningen här: ett running-kvitto
          // med ny session lästes som "terminal/mismatched" och stängde fönstret
          // utan att self-heal någonsin armerades (prod 2026-09-01, c2371f9c).
          tier2LateRecoveryIdentityRef.current = null;
          stopTier2StatusPolling();
          onPreviewSessionRotatedRef.current({ ...rotation, versionId: expectedVersionId });
          return;
        }

        if (status && !(status.status === "starting" && receiptMatchesIdentity)) {
          // A terminal or mismatched receipt ends the late window immediately.
          // The controller already received exactly one suspect notification,
          // so this path cannot trigger another restart or callback.
          tier2LateRecoveryIdentityRef.current = null;
          stopTier2StatusPolling();
          return;
        }

        tier2StatusPollTimerRef.current = window.setTimeout(() => {
          tier2StatusPollTimerRef.current = null;
          void pollStatus();
        }, TIER2_STATUS_POLL_MS);
      };

      tier2StatusPollTimerRef.current = window.setTimeout(() => {
        tier2StatusPollTimerRef.current = null;
        void pollStatus();
      }, TIER2_STATUS_POLL_MS);
    },
    [startTier2ReadyReload, stopTier2StatusPolling],
  );

  /**
   * The boot deadline alone is not proof of failure: the running receipt can
   * be seconds late (slow Fly boot, rate-limited /preview-status) while the
   * site below already renders. Prod 2026-08-31 (chat a3346e1e) and
   * 2026-09-01 (chat 5efde3c4): a `preview_ready_timeout` UI covered a
   * working preview. Do one final read-only status check at the deadline —
   * a matching running receipt goes to ready-reload with no UI; anything
   * else keeps recovery + telemetry but stays visually silent.
   */
  const confirmOrFailTier2Ready = useCallback(
    (
      identity: string,
      session: {
        previewSessionId: string;
        lifecycleToken: string | null;
        chatId: string;
        versionId: string;
        previewUrl: string;
      } | null,
    ) => {
      if (tier2LoadIdentityRef.current !== identity) return;
      const failAndQueueLateRecovery = () => {
        failTier2Ready(identity);
        if (!session) return;
        queueTier2LateRecoveryPolling(
          identity,
          session.previewSessionId,
          session.lifecycleToken,
          session.chatId,
          session.versionId,
          session.previewUrl,
        );
      };
      if (!session) {
        failAndQueueLateRecovery();
        return;
      }
      stopTier2StatusPolling();
      const abortController = new AbortController();
      tier2StatusAbortRef.current = abortController;
      const guardTimer = window.setTimeout(() => {
        if (tier2LoadIdentityRef.current !== identity) return;
        abortController.abort();
        failAndQueueLateRecovery();
      }, TIER2_FINAL_CHECK_TIMEOUT_MS);
      void (async () => {
        const status = await fetchPreviewStatus({
          chatId: session.chatId,
          versionId: session.versionId,
          previewSessionId: session.previewSessionId,
          signal: abortController.signal,
        });
        window.clearTimeout(guardTimer);
        if (abortController.signal.aborted || tier2LoadIdentityRef.current !== identity) return;
        const receiptMatchesIdentity =
          status?.versionId === session.versionId &&
          status.previewSessionId === session.previewSessionId &&
          (status.lifecycleToken ?? null) === session.lifecycleToken &&
          isSameTier2PreviewSession(status.previewUrl, session.previewUrl);
        if (status?.status === "running" && receiptMatchesIdentity) {
          rememberSelfHealContext(
            identity,
            session.previewSessionId,
            session.lifecycleToken,
            session.chatId,
            session.versionId,
            session.previewUrl,
          );
          startTier2ReadyReload(identity, session.previewUrl);
          return;
        }
        const rotation = readTier2SessionRotation({
          status,
          expectedVersionId: session.versionId,
          expectedPreviewSessionId: session.previewSessionId,
          expectedLifecycleToken: session.lifecycleToken,
          expectedPreviewUrl: session.previewUrl,
        });
        if (rotation && onPreviewSessionRotatedRef.current) {
          // Deadline-kontrollen såg rätt version `running` under en omnycklad
          // session — adoptera identiteten i stället för banner + late recovery.
          onPreviewSessionRotatedRef.current({ ...rotation, versionId: session.versionId });
          return;
        }
        failAndQueueLateRecovery();
      })();
    },
    [
      failTier2Ready,
      queueTier2LateRecoveryPolling,
      startTier2ReadyReload,
      stopTier2StatusPolling,
    ],
  );

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- clear diagnostic when error clears */
    if (!iframeError) setIframeDiagnosticCode(null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [iframeError]);

  useEffect(() => {
    return () => clearPreviewReadyTimer();
  }, [clearPreviewReadyTimer]);

  useEffect(() => {
    // Session metadata may arrive after the iframe's first load, so retain the
    // loaded receipt across session-id changes but never across frame identity.
    tier2LoadedFrameIdentityRef.current = null;
  }, [chatId, previewUrl, refreshToken]);

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- reset iframe error state when preview identity changes */
    clearPreviewReadyTimer();
    setIframeError(false);
    setIframeErrorMessage(null);
    setIframeDiagnosticCode(null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [
    chatId,
    versionId,
    previewUrl,
    activePreviewSessionId,
    activePreviewLifecycleToken,
    clearPreviewReadyTimer,
  ]);

  useEffect(() => {
    if (!previewUrl) return;
    /* eslint-disable react-hooks/set-state-in-effect -- loading state when URL or refresh token changes */
    clearPreviewReadyTimer();
    setIframeLoading(true);
    setIframeError(false);
    setIframeErrorMessage(null);
    /* eslint-enable react-hooks/set-state-in-effect */

    if (!isOwnEnginePreview && isTier2LivePreviewUrl(previewUrl)) {
      const previewSessionId = activePreviewSessionId?.trim() ?? "";
      const frameIdentity = JSON.stringify([chatId ?? "", previewUrl, refreshToken ?? 0]);
      const identity = JSON.stringify([
        chatId ?? "",
        versionId ?? "",
        previewSessionId,
        activePreviewLifecycleToken !== undefined,
        activePreviewLifecycleToken ?? null,
        previewUrl,
        refreshToken ?? 0,
      ]);
      tier2LoadIdentityRef.current = identity;
      tier2LoadTimerRef.current = window.setTimeout(() => {
        confirmOrFailTier2Ready(
          identity,
          chatId && versionId && previewSessionId && activePreviewLifecycleToken !== undefined
            ? {
                previewSessionId,
                lifecycleToken: activePreviewLifecycleToken,
                chatId,
                versionId,
                previewUrl,
              }
            : null,
        );
      }, TIER2_LOAD_TIMEOUT_MS);

      if (
        chatId &&
        versionId &&
        previewSessionId &&
        activePreviewLifecycleToken !== undefined &&
        tier2LoadedFrameIdentityRef.current === frameIdentity
      ) {
        startTier2StatusPolling(
          identity,
          previewSessionId,
          activePreviewLifecycleToken,
          chatId,
          versionId,
          previewUrl,
        );
      }
    }
  }, [
    previewUrl,
    refreshToken,
    chatId,
    versionId,
    activePreviewSessionId,
    activePreviewLifecycleToken,
    isOwnEnginePreview,
    clearPreviewReadyTimer,
    confirmOrFailTier2Ready,
    startTier2StatusPolling,
  ]);

  const reloadControlledPreview = useCallback(() => {
    const iframe = iframeRef.current;
    const controlledSrc = iframe?.getAttribute("src");
    if (!iframe || !controlledSrc) return false;

    clearPreviewReadyTimer();
    setIframeLoading(true);
    setIframeError(false);
    setIframeErrorMessage(null);
    setIframeDiagnosticCode(null);

    if (!isOwnEnginePreview && previewUrl && isTier2LivePreviewUrl(previewUrl)) {
      const previewSessionId = activePreviewSessionId?.trim() ?? "";
      const identity = JSON.stringify([
        chatId ?? "",
        versionId ?? "",
        previewSessionId,
        activePreviewLifecycleToken !== undefined,
        activePreviewLifecycleToken ?? null,
        previewUrl,
        refreshToken ?? 0,
      ]);
      tier2LoadedFrameIdentityRef.current = null;
      tier2LoadIdentityRef.current = identity;
      tier2LoadTimerRef.current = window.setTimeout(() => {
        confirmOrFailTier2Ready(
          identity,
          chatId && versionId && previewSessionId && activePreviewLifecycleToken !== undefined
            ? {
                previewSessionId,
                lifecycleToken: activePreviewLifecycleToken,
                chatId,
                versionId,
                previewUrl,
              }
            : null,
        );
      }, TIER2_LOAD_TIMEOUT_MS);
    }

    // A controlled URL is often unchanged after SPA navigation. React will
    // therefore not write the src again, so explicitly reload the exact
    // decorated URL (including viewer/refresh parameters).
    iframe.src = controlledSrc;
    return true;
  }, [
    activePreviewLifecycleToken,
    activePreviewSessionId,
    chatId,
    clearPreviewReadyTimer,
    confirmOrFailTier2Ready,
    iframeRef,
    isOwnEnginePreview,
    previewUrl,
    refreshToken,
    versionId,
  ]);

  const handleIframeLoad = useCallback(() => {
    if (!isOwnEnginePreview && previewUrl && isTier2LivePreviewUrl(previewUrl)) {
      const previewSessionId = activePreviewSessionId?.trim() ?? "";
      const frameIdentity = JSON.stringify([chatId ?? "", previewUrl, refreshToken ?? 0]);
      tier2LoadedFrameIdentityRef.current = frameIdentity;
      if (
        !chatId ||
        !versionId ||
        !previewSessionId ||
        activePreviewLifecycleToken === undefined
      ) {
        return;
      }
      const identity = JSON.stringify([
        chatId,
        versionId,
        previewSessionId,
        true,
        activePreviewLifecycleToken,
        previewUrl,
        refreshToken ?? 0,
      ]);
      if (tier2LoadIdentityRef.current !== identity) return;
      if (tier2ReadyReloadIdentityRef.current === identity) {
        settleTier2Ready();
        return;
      }
      startTier2StatusPolling(
        identity,
        previewSessionId,
        activePreviewLifecycleToken,
        chatId,
        versionId,
        previewUrl,
      );
      return;
    }

    clearPreviewReadyTimer();

    const iframe = iframeRef.current;
    if (!iframe) {
      setIframeLoading(false);
      setIframeError(false);
      setIframeErrorMessage(null);
      return;
    }

    if (isOwnEnginePreview) {
      const startedAt = Date.now();
      const checkReady = () => {
        try {
          const doc = iframe.contentDocument;
          const previewIssue = detectOwnEnginePreviewIssue(doc);
          if (previewIssue) {
            setIframeLoading(false);
            setIframeError(false);
            setIframeErrorMessage(null);
            clearPreviewReadyTimer();
            reportOwnEngineRenderFailure(previewIssue);
            return;
          }
          const root = doc?.getElementById("root");
          const hasRootChildren = Boolean(root && root.childElementCount > 0);
          const hasBodyContent = Boolean((doc?.body?.innerText || "").trim().length > 0);
          const hasSubstantialDom = Boolean((doc?.body?.querySelectorAll("*").length || 0) > 12);
          if (hasRootChildren || hasBodyContent || hasSubstantialDom) {
            setIframeLoading(false);
            setIframeError(false);
            setIframeErrorMessage(null);
            clearPreviewReadyTimer();
            return;
          }
        } catch {
          setIframeLoading(false);
          setIframeError(true);
          setIframeDiagnosticCode("preview_document_unavailable");
          setIframeErrorMessage(describePreviewDiagnosticCode("preview_document_unavailable"));
          clearPreviewReadyTimer();
          reportOwnEngineRenderFailure({
            message: "Preview iframe document could not be read.",
            kind: "transport",
            code: "preview_document_unavailable",
            stage: "iframe",
            source: "preview-ready-poll",
          });
          return;
        }

        if (Date.now() - startedAt >= PREVIEW_READY_TIMEOUT_MS) {
          setIframeLoading(false);
          setIframeError(false);
          setIframeErrorMessage(null);
          setIframeDiagnosticCode("preview_ready_timeout");
          clearPreviewReadyTimer();
          if (previewUrl && isTier2LivePreviewUrl(previewUrl)) {
            onPreviewSessionSuspectRef.current?.();
          }
          reportOwnEngineRenderFailure({
            message: `Preview remained blank after waiting ${PREVIEW_READY_TIMEOUT_MS}ms.`,
            kind: "transport",
            code: "preview_ready_timeout",
            stage: "iframe",
            source: "preview-ready-poll",
          });
          return;
        }

        previewReadyTimerRef.current = window.setTimeout(checkReady, PREVIEW_READY_POLL_MS);
      };

      previewReadyTimerRef.current = window.setTimeout(checkReady, PREVIEW_READY_POLL_MS);
      return;
    }

    if (tier2LoadTimerRef.current) {
      window.clearTimeout(tier2LoadTimerRef.current);
      tier2LoadTimerRef.current = null;
    }
    setIframeLoading(false);
    setIframeError(false);
    setIframeErrorMessage(null);
  }, [
    clearPreviewReadyTimer,
    previewUrl,
    refreshToken,
    chatId,
    versionId,
    activePreviewSessionId,
    activePreviewLifecycleToken,
    isOwnEnginePreview,
    reportOwnEngineRenderFailure,
    iframeRef,
    settleTier2Ready,
    startTier2StatusPolling,
  ]);

  return {
    iframeRef,
    iframeLoading,
    setIframeLoading,
    iframeError,
    setIframeError,
    iframeErrorMessage,
    setIframeErrorMessage,
    iframeDiagnosticCode,
    setIframeDiagnosticCode,
    tier2ReadyGaveUp,
    clearPreviewReadyTimer,
    handleIframeLoad,
    reloadControlledPreview,
  };
}
