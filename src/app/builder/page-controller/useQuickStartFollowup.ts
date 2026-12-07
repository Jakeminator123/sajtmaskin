"use client";

import type { Dispatch, SetStateAction } from "react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import type { MessageOptions, SendMessageOutcome } from "@/lib/hooks/chat/types";
import {
  QUICK_START_PARAM,
  type QuickStartConsumeRequest,
  type QuickStartConsumeResponse,
} from "@/lib/kostnadsfri/quick-start";
import type { ModelTier } from "@/lib/validations/chat-schemas";
import { canAutoStartQuickFollowup } from "./auto-start-generation";

/** The first real build of a quick proposal runs on Hög (D4). */
const QUICK_START_MODEL_TIER: ModelTier = "premium";
/** How often the tier is set again if something else changes it back. */
const MAX_TIER_REQUESTS = 3;
const QUICK_START_URL = "/api/kostnadsfri/quick-start";

/** Shown when a start was handed back after the send did not get going. */
export const QUICK_START_RETRY_MESSAGE =
  "Det första bygget kom inte i gång. Utkastet finns kvar.";
export const QUICK_START_RETRY_LABEL = "Försök igen";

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
type PendingSend = { prompt: string; request: StartRequest };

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
  if (status === "started") {
    return (
      typeof (value as { prompt?: unknown }).prompt === "string" &&
      typeof (value as { baseVersionId?: unknown }).baseVersionId === "string"
    );
  }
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
 * on the seeded marker chat. On the first hydration this hook trades the id for
 * the server-composed prompt (`POST /api/kostnadsfri/quick-start`, once per
 * mount; the server releases it once in total) and sends it as an ordinary
 * follow-up on that chat at Hög. The server picks the free quick slot itself, and
 * the existing generation overlay shows the base page with the shimmer while the
 * first real version is built.
 *
 * When the send does not get going (refused, failed, aborted, the tier keeps
 * changing back, or the client sees another version), the hook hands the start
 * back to the server (`action: "release"`) and shows «Försök igen», which trades
 * the id again. A consume that fails on the network, 429 or 503 keeps the id
 * and offers the same retry; only 400/401/403 drop it. The composer is not used: in an open chat it ignores prefilled
 * text, so a prompt put there would be lost.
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
  const sentRef = useRef(false);
  const tierRequestsRef = useRef(0);
  const mountedRef = useRef(true);
  const latestVersionIdRef = useRef(latestVersionId);
  const [pendingSend, setPendingSend] = useState<PendingSend | null>(null);

  useEffect(() => {
    latestVersionIdRef.current = latestVersionId;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Both live in refs so the retry toast, created in an earlier render, calls the current versions.
  const consumeRef = useRef<(request: StartRequest) => Promise<void>>(async () => {});
  const handBackRef = useRef<(request: StartRequest, notify: boolean) => Promise<void>>(
    async () => {},
  );

  // Assigned in an effect (not during render); it runs before the phases below in the same commit.
  useEffect(() => {
    // The only way back to the first build in this page load, so it stays until
    // the visitor acts or closes it. Nothing retries by itself.
    const offerRetry = (request: StartRequest) => {
      if (!mountedRef.current) return;
      toast(QUICK_START_RETRY_MESSAGE, {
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

    consumeRef.current = async (request) => {
      const result = await postQuickStart(request);
      const payload = result?.payload;

      if (!result || !isConsumeResponse(payload)) {
        if (result && isFinalRefusal(result.httpStatus)) {
          // `{ error }` only: the start is not ours to run.
          stripQuickStartParam();
          return;
        }
        // Network error, 429 or 503: nothing was consumed. The id stays in the
        // address and the visitor can try again.
        offerRetry(request);
        return;
      }

      if (payload.status === "capped") {
        // Nothing was consumed; the id stays so a later visit can start it. The
        // message says what to do later, so it stays until the visitor closes it.
        toast.info(payload.message, { duration: Infinity, closeButton: true });
        return;
      }

      stripQuickStartParam();

      if (payload.status === "unavailable") {
        if (payload.reason === "no_free_build") toast(payload.message);
        return;
      }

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
      setPendingSend({ prompt: payload.prompt, request });
    };
  });

  // Phase 1: consume the pending start once.
  useEffect(() => {
    if (consumeStartedRef.current) return;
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
  }, [
    isAuthenticated,
    chatId,
    appProjectId,
    latestVersionId,
    isStreaming,
    templateId,
    promptParam,
  ]);

  // Phase 2: select Hög, then send in a later render. `sendMessage` reads the
  // tier from its own closure, so it must be the one built with "premium".
  // `isModelTierReady` is a ref-backed function whose changes do not show up
  // in any dependency, so this effect checks on every render while a send waits.
  // `sentRef` ends the wait for good: the stale `pendingSend` stays in state but
  // is never sent. Only a retry the server answers with `started` clears
  // `sentRef`, and it sets a new `pendingSend` in the same synchronous step.
  useEffect(() => {
    if (!pendingSend || sentRef.current) return;
    const { prompt, request } = pendingSend;
    if (request.chatId !== chatId) {
      // The customer opened another chat before the send: hand the start back
      // quietly so a later visit to this chat can run it.
      sentRef.current = true;
      void handBackRef.current(request, false);
      return;
    }
    if (isStreaming) return;
    if (!isModelTierReady()) return;
    if (selectedModelTier !== QUICK_START_MODEL_TIER) {
      if (tierRequestsRef.current >= MAX_TIER_REQUESTS) {
        // Something keeps changing the tier back: do not build on another tier.
        sentRef.current = true;
        void handBackRef.current(request, true);
        return;
      }
      tierRequestsRef.current += 1;
      setSelectedModelTier(QUICK_START_MODEL_TIER);
      return;
    }

    sentRef.current = true;
    void sendMessage(prompt)
      .then((outcome) => {
        if (
          outcome.status === "rejected" ||
          outcome.status === "failed" ||
          outcome.status === "aborted"
        ) {
          void handBackRef.current(request, true);
        }
      })
      .catch(() => {
        void handBackRef.current(request, true);
      });
  });
}
