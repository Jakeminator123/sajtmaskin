"use client";

import type { Dispatch, SetStateAction } from "react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import type { MessageOptions, SendMessageOutcome } from "@/lib/hooks/chat/types";
import { readAlinaBuildGuide, type AlinaBuildGuide } from "@/lib/kostnadsfri/alina-build-guide";
import {
  clearAlinaBuildGuide,
  finishAlinaBuildGuide,
  showAlinaBuildGuide,
} from "@/lib/kostnadsfri/alina-build-guide-store";
import {
  QUICK_START_BUSY_MESSAGE,
  QUICK_START_PARAM,
  type QuickStartConsumeRequest,
  type QuickStartConsumeResponse,
} from "@/lib/kostnadsfri/quick-start";
import { DEFAULT_MODEL_TIER } from "@/lib/builder/defaults";
import type { ModelTier } from "@/lib/validations/chat-schemas";
import { canAutoStartQuickFollowup } from "./auto-start-generation";

/**
 * The first real build of a quick proposal runs on the new-build default,
 * Hög (owner decision 2026-12-11, D4's Hög from 2026-12-07 again after Mellan
 * on 2026-12-10). The server's `started` answer names the same tier.
 */
const QUICK_START_MODEL_TIER: ModelTier = DEFAULT_MODEL_TIER;
/** How often the tier is set again if something else changes it back. */
const MAX_TIER_REQUESTS = 3;
const QUICK_START_URL = "/api/kostnadsfri/quick-start";

/** Shown when a start was handed back after the send did not get going. */
export const QUICK_START_RETRY_MESSAGE =
  "Det första bygget kom inte i gång. Skissen finns kvar.";
export const QUICK_START_RETRY_LABEL = "Försök igen";
/** One retry on screen at a time; leaving the chat or the builder removes it. */
export const QUICK_START_RETRY_TOAST_ID = "sajtmaskin-quick-start-retry";
/** The line shown while the hook waits to ask the server again; same lifetime as the retry. */
export const QUICK_START_WAIT_TOAST_ID = "sajtmaskin-quick-start-wait";
/**
 * The waits before each new ask while the chat is busy (`busy`, or a 409
 * `generation_in_progress` on the start's send), growing apart. Together
 * (230 s) they outlast a crashed build's lock (180 s) and a first build's
 * brief before its turn is written (150 s). After the last one the hook offers
 * «Försök igen» instead.
 */
export const QUICK_START_WAIT_DELAYS_MS = [5_000, 10_000, 20_000, 30_000, 45_000, 60_000, 60_000] as const;

type Params = {
  isAuthenticated: boolean;
  chatId: string | null;
  appProjectId: string | null;
  latestVersionId: string | null;
  isStreaming: boolean;
  templateId: string | null;
  promptParam: string | null;
  /** From `useBuilderGenerationPreferences`: false while the chat's stored tier is applied. */
  isModelTierReady: () => boolean;
  selectedModelTier: ModelTier;
  setSelectedModelTier: Dispatch<SetStateAction<ModelTier>>;
  sendMessage: (text: string, options?: MessageOptions) => Promise<SendMessageOutcome>;
};

type StartRequest = Omit<QuickStartConsumeRequest, "action">;
/** `baseVersionId`: the seeded version the server's `started` answer builds on. */
type PendingSend = { prompt: string | null; request: StartRequest; baseVersionId: string; guide: AlinaBuildGuide | null };

function stripQuickStartParam() {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has(QUICK_START_PARAM)) return;
  url.searchParams.delete(QUICK_START_PARAM);
  const query = url.searchParams.toString();
  window.history.replaceState(null, "", `${url.pathname}${query ? `?${query}` : ""}${url.hash}`);
}

function isConsumeResponse(value: unknown): value is QuickStartConsumeResponse {
  if (!value || typeof value !== "object") return false;
  const status = (value as { status?: unknown }).status;
  if (status === "ready") return typeof (value as { baseVersionId?: unknown }).baseVersionId === "string";
  if (status === "started") {
    return (
      typeof (value as { prompt?: unknown }).prompt === "string" &&
      typeof (value as { baseVersionId?: unknown }).baseVersionId === "string"
    );
  }
  if (status === "busy") return typeof (value as { message?: unknown }).message === "string";
  return status === "capped" || status === "unavailable";
}

type QuickStartReply = { httpStatus: number; payload: unknown };

/** `null` on a network error. */
async function postQuickStart(body: QuickStartConsumeRequest): Promise<QuickStartReply | null> {
  try {
    const response = await fetch(QUICK_START_URL, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { httpStatus: response.status, payload: await response.json().catch(() => null) };
  } catch {
    return null;
  }
}

/** 400/401/403: the start is not ours to run, and a retry would get the same answer. */
function isFinalRefusal(httpStatus: number): boolean {
  return httpStatus === 400 || httpStatus === 401 || httpStatus === 403;
}

/**
 * Starts the first follow-up of a kostnadsfri quick proposal (Alina start).
 *
 * The proposal page sends the customer to `/builder?project&chatId&quickStart=<id>`
 * on the seeded marker chat. If a tier change is needed, a read-only check
 * validates the start before switching. The hook then trades the id for
 * the server-composed prompt (`POST /api/kostnadsfri/quick-start`, once per
 * mount and one request at a time) and sends it as an ordinary follow-up on
 * that chat at the default tier (Hög). The server picks the free quick slot
 * itself, and the existing generation overlay shows the base page with the
 * shimmer while the first real version is built.
 *
 * The id stays in the address until the send leaves: a lost answer or a reload
 * before the send trades it again, and the server hands the prompt out again
 * only while nothing of the build has reached it. The send carries the id
 * (`quickStartId`), and the build route admits one turn per start: a second
 * tab, or a send that arrives after the first build, gets 409
 * `quick_start_taken` («Bygget har redan startats…», told by `useSendMessage`).
 * A start whose build already reached the server answers `consumed`, which is
 * told, as is `no_free_build`; `moved_on` and `not_found` say nothing unless
 * the customer was told that the hook waits.
 *
 * Nothing is decided while the chat is busy: a consume answered `busy` (the
 * chat's lock is held or cannot be read), or a send answered 409
 * `generation_in_progress`, keeps the start and asks the server again after a
 * growing wait (`QUICK_START_WAIT_DELAYS_MS`), saying so meanwhile. After the
 * last wait the hook offers «Försök igen».
 *
 * When the send does not get going (refused, failed, stopped with Avbryt, the
 * tier keeps changing back, or the client stands on another base), the hook
 * hands the start back to the server (`action: "release"`) and shows «Försök
 * igen» in that chat, which trades the id again. The start stays used when the
 * build may still run on the server: a turn of the start already reached the
 * route (`quick_start_taken`), another build runs in the chat (the hook waits
 * and asks again), the stream was let go without Avbryt (leaving the builder or
 * the chat, Hem, a template switch; H24 lets that build finish), or a lost
 * stream left the build unresolved. A lost stream whose build failed is handed
 * back quietly, since the chat already offers its own «Försök igen». A newer version that comes
 * while the send waits counts as the server's `moved_on`: nothing is sent and
 * nothing is said. A consume that fails on the network, 429 or 503 keeps the id
 * and offers the same retry; only 400/401/403 drop it. The composer is not used:
 * in an open chat it ignores prefilled text, so a prompt put there would be lost.
 *
 * The id and chat come from the first render only, never the live URL; see
 * `canAutoStartQuickFollowup` for why nothing in the URL may be the prompt.
 */
export function useQuickStartFollowup({
  isAuthenticated,
  chatId,
  appProjectId,
  latestVersionId,
  isStreaming,
  templateId,
  promptParam,
  isModelTierReady,
  selectedModelTier,
  setSelectedModelTier,
  sendMessage,
}: Params) {
  const searchParams = useSearchParams();
  const hydrationQuickStartIdRef = useRef<string | null>(
    searchParams?.get(QUICK_START_PARAM) ?? null,
  );
  const hydrationChatIdRef = useRef<string | null>(searchParams?.get("chatId") ?? null);
  const hydrationPromptParamRef = useRef<string | null>(searchParams?.get("prompt") ?? null);

  const consumeStartedRef = useRef(false);
  /** One trade at a time: a second click or a racing effect waits for the answer. */
  const consumeInFlightRef = useRef(false);
  const sentRef = useRef(false);
  const tierRequestsRef = useRef(0);
  const mountedRef = useRef(true);
  const latestVersionIdRef = useRef(latestVersionId);
  const chatIdRef = useRef(chatId);
  /** The next ask while the chat is busy, and the waits since the visitor last got «Försök igen». */
  const waitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waitAttemptsRef = useRef(0);
  const [pendingSend, setPendingSend] = useState<PendingSend | null>(null);

  useEffect(() => {
    latestVersionIdRef.current = latestVersionId;
    chatIdRef.current = chatId;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // The retry and the wait belong to the chat their start was made for: leaving
  // that chat or the builder removes them, so a late click or a pending ask
  // never trades the start elsewhere.
  useEffect(() => {
    const waitTimer = waitTimerRef;
    const waitAttempts = waitAttemptsRef;
    return () => {
      toast.dismiss(QUICK_START_RETRY_TOAST_ID);
      toast.dismiss(QUICK_START_WAIT_TOAST_ID);
      if (waitTimer.current !== null) clearTimeout(waitTimer.current);
      waitTimer.current = null;
      waitAttempts.current = 0;
    };
  }, [chatId]);

  // In refs so the toasts and timers, made in an earlier render, call the current versions.
  const consumeRef = useRef<(request: StartRequest) => Promise<void>>(async () => {});
  const retryRef = useRef<(request: StartRequest) => void>(() => {});
  const waitRef = useRef<(request: StartRequest, message: string) => void>(() => {});
  const handBackRef = useRef<(request: StartRequest, notify: boolean) => Promise<void>>(
    async () => {},
  );

  // Assigned in an effect (not during render); it runs before the phases below in the same commit.
  useEffect(() => {
    // Ends a wait for the chat. True when the visitor was told that the hook waits.
    const stopWaiting = (): boolean => {
      if (waitTimerRef.current !== null) clearTimeout(waitTimerRef.current);
      waitTimerRef.current = null;
      toast.dismiss(QUICK_START_WAIT_TOAST_ID);
      return waitAttemptsRef.current > 0;
    };

    // The only way back to the first build in this page load once nothing more
    // is waited for, so it stays until the visitor acts or closes it.
    const offerRetry = (request: StartRequest) => {
      stopWaiting();
      waitAttemptsRef.current = 0;
      // Only where it can run: in the builder, in the chat the start belongs to.
      if (!mountedRef.current || chatIdRef.current !== request.chatId) return;
      toast(QUICK_START_RETRY_MESSAGE, {
        id: QUICK_START_RETRY_TOAST_ID,
        duration: Infinity,
        closeButton: true,
        action: {
          label: QUICK_START_RETRY_LABEL,
          // The send unlocks only when the server answers `started` again (below):
          // a refused or moved-on start must never send the earlier prompt.
          onClick: () => {
            void consumeRef.current(request);
          },
        },
      });
    };

    // Nothing is decided while the chat is busy: keep the start, say so, and ask
    // the server again after a growing wait. After the last one, «Försök igen».
    const waitAndAskAgain = (request: StartRequest, message: string) => {
      if (!mountedRef.current || chatIdRef.current !== request.chatId) return;
      const attempt = waitAttemptsRef.current;
      const delay = QUICK_START_WAIT_DELAYS_MS[attempt];
      if (delay === undefined) {
        offerRetry(request);
        return;
      }
      waitAttemptsRef.current = attempt + 1;
      toast.dismiss(QUICK_START_RETRY_TOAST_ID);
      toast(message, { id: QUICK_START_WAIT_TOAST_ID, duration: Infinity });
      if (waitTimerRef.current !== null) clearTimeout(waitTimerRef.current);
      waitTimerRef.current = setTimeout(() => {
        waitTimerRef.current = null;
        if (!mountedRef.current || chatIdRef.current !== request.chatId) return;
        void consumeRef.current(request);
      }, delay);
    };

    retryRef.current = offerRetry;
    waitRef.current = waitAndAskAgain;
    handBackRef.current = async (request, notify) => {
      const result = await postQuickStart({ ...request, action: "release" });
      const payload = result?.payload;
      const released = Boolean(
        payload &&
        typeof payload === "object" &&
        (payload as { status?: unknown }).status === "released",
      );
      if (!notify || !released) return;
      offerRetry(request);
    };

    const trade = async (request: StartRequest) => {
      const checkOnly = selectedModelTier !== QUICK_START_MODEL_TIER || !isModelTierReady();
      const result = await postQuickStart(checkOnly ? { ...request, action: "check" } : request);
      const payload = result?.payload;

      if (!result || !isConsumeResponse(payload)) {
        if (result && isFinalRefusal(result.httpStatus)) {
          // `{ error }` only: the start is not ours to run.
          stopWaiting();
          stripQuickStartParam();
          return;
        }
        // A missing response does not prove whether the server consumed the id.
        // Keep it for a retry, never send a prompt from an earlier response.
        offerRetry(request);
        return;
      }

      if (payload.status === "busy") {
        // The chat's lock is held or cannot be read: the id stays, and the hook asks again.
        waitAndAskAgain(request, payload.message);
        return;
      }
      const waited = stopWaiting();

      if (payload.status === "capped") {
        // Nothing was consumed; the id stays so a later visit can start it. The
        // message says what to do later, so it stays until the visitor closes it.
        toast.info(payload.message, { duration: Infinity, closeButton: true });
        return;
      }

      if (payload.status === "ready") {
        if (!checkOnly || !mountedRef.current || chatIdRef.current !== request.chatId) return;
        if (payload.baseVersionId !== latestVersionIdRef.current) {
          offerRetry(request);
          return;
        }
        sentRef.current = false;
        tierRequestsRef.current = 0;
        setPendingSend({ request, prompt: null, baseVersionId: payload.baseVersionId, guide: null });
        return;
      }

      if (payload.status === "unavailable") {
        stripQuickStartParam();
        // `consumed`: the build already reached the server; the message says where to follow it.
        // After a wait the visitor expects an answer, so every outcome is told.
        if (waited || payload.reason === "no_free_build" || payload.reason === "consumed") toast(payload.message);
        return;
      }

      // The id stays in the address until the send leaves (phase 2): a reload
      // before it trades the id again instead of losing the start.
      if (payload.baseVersionId !== latestVersionIdRef.current) {
        // The client stands on another version than the server's seeded one:
        // do not build on the wrong base. Hand the start back.
        await handBackRef.current(request, true);
        return;
      }
      if (!mountedRef.current) {
        await handBackRef.current(request, false);
        return;
      }
      // The only place a send is unlocked: a fresh `started` for the client's own base.
      sentRef.current = false;
      tierRequestsRef.current = 0;
      setPendingSend({
        prompt: payload.prompt,
        request,
        baseVersionId: payload.baseVersionId,
        // Alina's advice while the build runs. Anything unexpected shows nothing.
        guide: readAlinaBuildGuide((payload as { guide?: unknown }).guide),
      });
    };

    consumeRef.current = async (request) => {
      if (consumeInFlightRef.current) return;
      consumeInFlightRef.current = true;
      try {
        await trade(request);
      } finally {
        consumeInFlightRef.current = false;
      }
    };
  });

  // The first trade runs once per mount. A reload during settings hydration
  // must still have the id, not just an in-memory pendingSend.
  // Readiness lives in a ref, so check it after every commit until ready.
  useEffect(() => {
    if (consumeStartedRef.current || !isModelTierReady()) return;
    const quickStartId = hydrationQuickStartIdRef.current;
    const hydrationChatId = hydrationChatIdRef.current;
    if (
      !canAutoStartQuickFollowup({
        isAuthenticated,
        quickStartId,
        hydrationChatId,
        chatId,
        appProjectId,
        latestVersionId,
        isStreaming,
        templateId,
        promptParam: promptParam ?? hydrationPromptParamRef.current,
      })
    ) {
      return;
    }
    consumeStartedRef.current = true;
    void consumeRef.current({ id: quickStartId!, projectId: appProjectId!, chatId: chatId! });
  });

  // Phase 2: select the start's tier, then send in a later render. `sendMessage`
  // reads the tier from its own closure, so it must be the one built with it.
  // `isModelTierReady` is a ref-backed function whose changes do not show up
  // in any dependency, so this effect checks on every render while a send waits.
  // `sentRef` ends the wait for good: the stale `pendingSend` stays in state but
  // is never sent. A check has no prompt and cannot send or release a start.
  useEffect(() => {
    if (!pendingSend || sentRef.current) return;
    const { prompt, request, baseVersionId, guide } = pendingSend;
    if (request.chatId !== chatId || request.projectId !== appProjectId) {
      // The customer opened another chat before the send: hand the start back
      // quietly so a later visit to this chat can run it.
      sentRef.current = true;
      if (prompt !== null) void handBackRef.current(request, false);
      return;
    }
    if (isStreaming) return;
    if (!latestVersionId) return;
    if (latestVersionId !== baseVersionId) {
      // A newer version came while the send waited, for example a build that
      // ran on after the customer left (H24): the site has moved on, as the
      // server's `moved_on`. Nothing is sent and nothing is said; the server
      // refuses the release once that version is saved, so the start stays used.
      sentRef.current = true;
      if (prompt !== null) void handBackRef.current(request, false);
      return;
    }
    if (!isModelTierReady()) return;
    if (selectedModelTier !== QUICK_START_MODEL_TIER) {
      if (tierRequestsRef.current >= MAX_TIER_REQUESTS) {
        // Something keeps changing the tier back: do not build on another tier.
        sentRef.current = true;
        if (prompt === null) retryRef.current(request);
        else void handBackRef.current(request, true);
        return;
      }
      tierRequestsRef.current += 1;
      setSelectedModelTier(QUICK_START_MODEL_TIER);
      return;
    }

    sentRef.current = true;
    if (prompt === null) {
      // Same gate as the first consume, and as silent: a template or a prompt
      // is another start the customer chose, and a signed-out visitor cannot
      // trade the id. Nothing was consumed, so a reload still finds the start.
      if (isAuthenticated && !templateId && !promptParam?.trim()) void consumeRef.current(request);
      return;
    }
    if (guide) showAlinaBuildGuide({ chatId: request.chatId, baseVersionId, guide });
    // From here the build may reach the server; a reload while it runs would only hear `consumed`.
    stripQuickStartParam();
    // The send carries the start: the build route admits one turn per start.
    void sendMessage(prompt, { quickStartId: request.id })
      .then((outcome) => {
        // The turn ran: the card shows the next step once the new version is there.
        // Anything else is told by the chat or the retry toast, and Alina says nothing.
        if (outcome.status === "started") finishAlinaBuildGuide(request.chatId);
        else clearAlinaBuildGuide(request.chatId);
        if (outcome.status === "rejected" && outcome.reason === "generation_in_progress") {
          // Another build holds the chat, for example this start's build from
          // another tab: nothing goes back, and the hook asks the server again,
          // which answers `consumed` once that build has the start.
          waitRef.current(request, QUICK_START_BUSY_MESSAGE);
          return;
        }
        // A turn of this start already reached the route; `useSendMessage` said so.
        if (outcome.status === "rejected" && outcome.reason === "quick_start_taken") return;
        // Let go without Avbryt (leaving the builder or the chat, Hem, a template
        // switch): the server may still finish the build, as after a closed tab,
        // so the start stays used. Avbryt stopped the build and falls through.
        if (outcome.status === "aborted" && outcome.by === "client" && !outcome.stoppedByCustomer) return;
        if (outcome.status === "failed" && outcome.stalledBuild) {
          // A lost stream: the chat has already said what became of the build.
          // A failed build goes back quietly, since the chat offers its own
          // «Försök igen»; an unresolved one may still run, so the start stays used.
          if (outcome.stalledBuild === "failed") void handBackRef.current(request, false);
          return;
        }
        if (
          outcome.status === "rejected" ||
          outcome.status === "failed" ||
          outcome.status === "aborted"
        ) {
          void handBackRef.current(request, true);
        }
      })
      .catch(() => {
        clearAlinaBuildGuide(request.chatId);
        void handBackRef.current(request, true);
      });
  });
}
