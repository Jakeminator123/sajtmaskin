"use client";

import type { Dispatch, SetStateAction } from "react";
import { useEffect, useRef } from "react";
import type { BuildMethod } from "@/lib/builder/build-intent";
import { KOSTNADSFRI_MODEL_TIER } from "@/lib/builder/defaults";
import type { ModelTier } from "@/lib/validations/chat-schemas";
import { canAutoStartKostnadsfriGeneration } from "./auto-start-generation";
import { takeGuidedStart } from "@/lib/builder/guided-build-handoff";

type Params = {
  isAuthenticated: boolean;
  templateId: string | null;
  buildMethod: BuildMethod | null;
  resolvedPrompt: string | null;
  chatId: string | null;
  promptId: string | null;
  promptParam: string | null;
  guidedProjectId?: string | null;
  hydratedPromptId?: string | null;
  /** False tills det nya byggets förval är satt (H19); det guidade bygget väntar. */
  isModelTierReady?: boolean;
  setSelectedModelTier: Dispatch<SetStateAction<ModelTier>>;
  promptActions: { requestCreateChat: (message: string) => unknown };
};

/**
 * Auto-start generation for the packaged `kostnadsfri` handoff from the
 * landing page (`promptId` only). A raw `?prompt=` query must not spend
 * credits. `freeform` (fritext) deliberately does NOT auto-start
 * (user decision 2026-07-02): the prompt is only prefilled into the chat
 * input (ChatInterface `initialPrompt`, same as the audit flow) so the user
 * can pick Modell/Inställningar before the explicit send — auto-send also
 * used to force-reset the model tier below, discarding any prior choice.
 *
 * Sidantalet följer byggarens Auto (ägarbeslut 2026-12-10, ersätter 2026-09-14,
 * `docs/decisions/README.md` § Kostnadsfri / sidantal): inget fylls i här, så
 * ruttplanens mjuka tak 4 gäller och namngivna eller obligatoriska sidor får
 * stå över det. Ett byggval som redan finns i storen följer med som vanligt.
 */
export function useBuilderAutoStartGeneration({
  isAuthenticated,
  templateId,
  buildMethod,
  resolvedPrompt,
  chatId,
  promptId,
  promptParam,
  guidedProjectId,
  hydratedPromptId,
  isModelTierReady = true,
  setSelectedModelTier,
  promptActions,
}: Params) {
  const autoGenerateTriggeredRef = useRef(false);
  // CSRF: only the first-hydration query may authorize auto-start.
  // `useBuilderEntryHydration` strips `promptId` via router.replace in the
  // same fetch that sets `resolvedPrompt`; a live-URL check would cancel
  // the 500 ms timer and never retry.
  const hydrationPromptIdRef = useRef(promptId);
  const hydrationPromptParamRef = useRef(promptParam);
  // `promptActions` is a fresh object on every controller render; as an effect
  // dependency it would cancel the 500 ms timer before it ever fires.
  const promptActionsRef = useRef(promptActions);
  useEffect(() => {
    promptActionsRef.current = promptActions;
  }, [promptActions]);

  // A live click in the pink guide authorizes exactly one normal freeform submission.
  // Restored prompts and links remain editable in the regular composer.
  useEffect(() => {
    if (!isAuthenticated || buildMethod !== "freeform" || templateId || chatId || promptParam || !resolvedPrompt?.trim()) return;
    if (!guidedProjectId || !hydratedPromptId || promptId !== hydratedPromptId) return;
    if (!isModelTierReady) return;
    if (takeGuidedStart(guidedProjectId, hydratedPromptId)) {
      void promptActionsRef.current.requestCreateChat(resolvedPrompt);
    }
  }, [isAuthenticated, buildMethod, templateId, chatId, promptParam, resolvedPrompt, guidedProjectId, hydratedPromptId, promptId, isModelTierReady]);

  useEffect(() => {
    if (
      !canAutoStartKostnadsfriGeneration({
        isAuthenticated,
        templateId,
        buildMethod,
        resolvedPrompt,
        chatId,
        handoffPromptId: hydrationPromptIdRef.current,
        promptParam: hydrationPromptParamRef.current,
      })
    ) {
      return;
    }
    if (autoGenerateTriggeredRef.current) return;

    setSelectedModelTier(KOSTNADSFRI_MODEL_TIER);

    const prompt = resolvedPrompt!;
    const timer = setTimeout(() => {
      autoGenerateTriggeredRef.current = true;
      void promptActionsRef.current.requestCreateChat(prompt);
    }, 500);
    return () => clearTimeout(timer);
  }, [isAuthenticated, templateId, buildMethod, resolvedPrompt, chatId, setSelectedModelTier]);
}
