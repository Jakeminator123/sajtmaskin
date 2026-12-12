"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  postPreviewHeartbeat,
  postPreviewHibernate,
} from "@/lib/builder/preview-session/api";
import { isTier2LivePreviewUrl } from "@/lib/gen/preview/preview-url-classifier";
import type { PreviewLifecycleState } from "@/lib/builder/preview-lifecycle";

function createPreviewViewerId(): string {
  const uuid =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (token) => {
          const random = Math.floor(Math.random() * 16);
          const nibble = token === "x" ? random : (random & 0x3) | 0x8;
          return nibble.toString(16);
        });
  return `smv_${uuid}`;
}

// Tid som tab får vara dold innan klienten begär hibernation av VM:en.
// 60s var aggressivt under utveckling: ett kort tabbsbyte triggade
// hibernation → cold-boot (upp till 10 min) när användaren kom tillbaka.
// Default höjt till 10 min. Override via NEXT_PUBLIC_PREVIEW_HIBERNATE_DELAY_MS
// så prod kan vara striktare om vi vill spara VM-resurser.
const HIDDEN_HIBERNATE_DELAY_MS = (() => {
  const raw = process.env.NEXT_PUBLIC_PREVIEW_HIBERNATE_DELAY_MS;
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 600_000;
})();

const HEARTBEAT_INTERVAL_MS = 25_000;

// Väntan efter första, andra, tredje och varje senare 429/503 i rad. Redis-
// taket eller spärren ger samma svar 25 s senare, och varje försök kostar
// kommandon. Taket på 5 min ligger långt under sessionens tomgångsgräns (90 min).
// Ett lyckat hjärtslag återställer 25 s.
const HEARTBEAT_BACKOFF_MS = [50_000, 100_000, 200_000, 300_000] as const;
// Intervallet kan ticka något före sin tid; utan marginal skulle en väntan på
// 50 s bli 75 s.
const HEARTBEAT_BACKOFF_SLACK_MS = 1_000;

function previewIdentityKey(parts: {
  chatId: string | null;
  versionId: string | null;
  activePreviewSessionId: string | null | undefined;
  activePreviewLifecycleToken: string | null | undefined;
}): string {
  return [
    parts.chatId ?? "",
    parts.versionId ?? "",
    parts.activePreviewSessionId?.trim() ?? "",
    parts.activePreviewLifecycleToken ?? "",
  ].join("|");
}

export function usePreviewHeartbeat(params: {
  chatId: string | null;
  versionId: string | null;
  previewUrl: string | null;
  activePreviewSessionId: string | null | undefined;
  /** Exact lifecycle rendered by this panel; undefined means identity is not hydrated yet. */
  activePreviewLifecycleToken: string | null | undefined;
  previewLifecycle: PreviewLifecycleState | undefined;
  /** A build or chat stream is running; keeps the heartbeat alive in a hidden tab. */
  isGenerating?: boolean;
  onSessionSuspect?: () => void;
}): string | null {
  const {
    chatId,
    versionId,
    previewUrl,
    activePreviewSessionId,
    activePreviewLifecycleToken,
    previewLifecycle,
    isGenerating = false,
    onSessionSuspect,
  } = params;

  const [viewerId, setViewerId] = useState<string | null>(null);
  const hibernateRequestedRef = useRef(false);
  const hiddenHibernateTimerRef = useRef<number | null>(null);
  // Hjärtslaget vilar för den identitet vars hibernation en dold flik har
  // begärt. En ny identitet (nytt bygge, ny session) börjar om med hjärtslag.
  const [parkedIdentity, setParkedIdentity] = useState<string | null>(null);
  const backoffStepRef = useRef(0);
  const nextBeatAtRef = useRef(0);

  const identityKey = previewIdentityKey({
    chatId,
    versionId,
    activePreviewSessionId,
    activePreviewLifecycleToken,
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (viewerId) return;
    // The same mounted builder tab owns heartbeat and iframe identity. Setting
    // this after hydration avoids server/client-random mismatch; PreviewPanel
    // waits for it before mounting a tier-2 iframe, so the iframe loads once.
    /* eslint-disable-next-line react-hooks/set-state-in-effect -- client-only stable viewer identity */
    setViewerId(createPreviewViewerId());
  }, [viewerId]);

  const clearHiddenHibernateTimer = () => {
    if (hiddenHibernateTimerRef.current !== null) {
      window.clearTimeout(hiddenHibernateTimerRef.current);
      hiddenHibernateTimerRef.current = null;
    }
  };

  const sendHeartbeat = useCallback(async () => {
    if (!chatId || !versionId || !activePreviewSessionId?.trim()) return;
    if (!previewUrl || !isTier2LivePreviewUrl(previewUrl)) return;
    if (!viewerId) return;
    // Heartbeat must keep firing even when the tab is hidden — long F3 builds
    // (tab switched away) were TTL-ing out of preview-session because we
    // skipped the POST here. Once a hidden tab has asked for hibernation and
    // no build is running, the interval below stops until the tab is visible.
    const startedAt = Date.now();
    const { status, data } = await postPreviewHeartbeat({
      chatId,
      versionId,
      previewSessionId: activePreviewSessionId.trim(),
      viewerId,
    });
    if (status === 429 || status === 503) {
      const step = Math.min(backoffStepRef.current, HEARTBEAT_BACKOFF_MS.length - 1);
      backoffStepRef.current = step + 1;
      nextBeatAtRef.current = startedAt + HEARTBEAT_BACKOFF_MS[step] - HEARTBEAT_BACKOFF_SLACK_MS;
      return;
    }
    if (data?.ok === true) {
      backoffStepRef.current = 0;
      nextBeatAtRef.current = 0;
    }
    if (
      data &&
      data.ok === false &&
      (data.reason === "no_session" || data.reason === "session_mismatch")
    ) {
      onSessionSuspect?.();
    }
  }, [chatId, versionId, activePreviewSessionId, previewUrl, viewerId, onSessionSuspect]);

  // The timers read the latest sendHeartbeat, so a new callback identity (for
  // example a new onSessionSuspect) neither restarts the interval nor the
  // hidden-tab hibernation countdown.
  const sendHeartbeatRef = useRef(sendHeartbeat);
  useEffect(() => {
    sendHeartbeatRef.current = sendHeartbeat;
  }, [sendHeartbeat]);

  // En flik som syns vilar aldrig. Lyssnaren hänger inte på sessionens meta:
  // hibernationseffekten nedan saknar lyssnare medan metan inte är hydrerad,
  // och en identitet som kommer tillbaka oförändrad skulle annars stå parkerad.
  useEffect(() => {
    const unparkWhenVisible = () => {
      if (document.visibilityState !== "hidden") setParkedIdentity(null);
    };
    document.addEventListener("visibilitychange", unparkWhenVisible);
    return () => document.removeEventListener("visibilitychange", unparkWhenVisible);
  }, []);

  // En ny identitet börjar med 25 s, inte med föregående sessions väntan
  // efter 429/503.
  useEffect(() => {
    backoffStepRef.current = 0;
    nextBeatAtRef.current = 0;
  }, [identityKey]);

  const heartbeatRunning = parkedIdentity !== identityKey || isGenerating;

  useEffect(() => {
    if (!chatId || !versionId || !activePreviewSessionId?.trim()) return;
    if (!previewUrl || !isTier2LivePreviewUrl(previewUrl)) return;
    const allowHeartbeat =
      previewLifecycle === "live" ||
      (previewLifecycle === undefined && isTier2LivePreviewUrl(previewUrl));
    if (!allowHeartbeat) return;
    if (!heartbeatRunning) return;

    const id = window.setInterval(() => {
      if (Date.now() < nextBeatAtRef.current) return;
      void sendHeartbeatRef.current();
    }, HEARTBEAT_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [chatId, versionId, activePreviewSessionId, previewUrl, previewLifecycle, heartbeatRunning]);

  useEffect(() => {
    if (!chatId || !versionId || !activePreviewSessionId?.trim()) return;
    if (activePreviewLifecycleToken === undefined) return;
    if (!previewUrl || !isTier2LivePreviewUrl(previewUrl)) return;

    const requestHibernate = () => {
      if (hibernateRequestedRef.current) return;
      hibernateRequestedRef.current = true;
      void postPreviewHibernate({
        chatId,
        versionId,
        previewSessionId: activePreviewSessionId.trim(),
        lifecycleToken: activePreviewLifecycleToken,
        keepalive: true,
      }).finally(() => {
        window.setTimeout(() => {
          hibernateRequestedRef.current = false;
        }, 1000);
      });
    };

    const armHiddenHibernateTimer = () => {
      clearHiddenHibernateTimer();
      hiddenHibernateTimerRef.current = window.setTimeout(() => {
        hiddenHibernateTimerRef.current = null;
        // Hjärtslaget vilar oavsett om begäran lyckas. Misslyckas den är
        // sessionen redan ersatt eller hosten onåbar; en orörd dold flik ska
        // ändå inte fråga Redis var 25:e s. Ett pågående bygge håller
        // hjärtslaget igång (`isGenerating`), och fliken som syns igen skickar
        // genast ett hjärtslag och startar intervallet.
        setParkedIdentity(identityKey);
        requestHibernate();
      }, HIDDEN_HIBERNATE_DELAY_MS);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        armHiddenHibernateTimer();
      } else {
        // Effekten ovan tar bort parkeringen.
        clearHiddenHibernateTimer();
        void sendHeartbeatRef.current();
      }
    };

    // En ny identitet i en flik som redan är dold (bygget blev klart medan
    // fliken låg i bakgrunden) får en egen nedräkning; annars skulle den nya
    // sessionen få hjärtslag för evigt.
    if (document.visibilityState === "hidden") armHiddenHibernateTimer();

    // Ingen hibernation vid `pagehide` (SM-163). Händelsen kommer även vid en
    // vanlig omladdning, och hosten väcker inte en hibernerad session när den
    // nya sidan frågar efter status: buildern startade då en ny maskin, en
    // kallstart på cirka 2 min. En stängd flik tas i stället om hand av
    // hostens tomgångsstopp: dev-servern efter `PREVIEW_HOST_RUNTIME_IDLE_STOP_MS`
    // (10 min utan trafik) och maskinen efter `PREVIEW_GUEST_IDLE_DESTROY_MS`
    // (25 min), som förut. En flik som ligger dold hiberneras efter
    // `HIDDEN_HIBERNATE_DELAY_MS` som förut. En sida som laddas ur hinner aldrig
    // dit: timern dör med den.
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      clearHiddenHibernateTimer();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [
    chatId,
    versionId,
    activePreviewSessionId,
    activePreviewLifecycleToken,
    previewUrl,
    identityKey,
  ]);

  return viewerId;
}
