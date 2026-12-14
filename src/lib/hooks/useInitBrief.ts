import {
  isOpenAIAssistModel,
  isPromptAssistModelAllowed,
  isPromptAssistOff,
  normalizeAssistModel,
  resolvePromptAssistProvider,
} from "@/lib/builder/prompt-assist";
import {
  buildInitBuildChoicesMeta,
  getCurrentInitBuildChoices,
} from "@/lib/builder/init-build-choices";
import { briefBuildChoicesFromMeta } from "@/lib/builder/brief-build-choices";
import { ASSIST_MODEL } from "@/lib/gen/defaults";
import { debugLog } from "@/lib/utils/debug";
import { useCallback } from "react";
import { toast } from "sonner";
import type { PromptAssistConfig, InitBriefOptions } from "./prompt-assist-types";
import {
  BuilderAuthRequiredError,
    BriefUsageReceiptError,
  buildApiErrorMessage,
  isBriefRouteAuthRefusal,
  isProjectLimitRefusal,
  ProjectLimitRefusalError,
  readAuthRequiredMessage,
} from "./chat/helpers-errors";
import {
  extractErrorMessage,
  isAbortError,
  promptAssistDebugFields,
  PROMPT_ASSIST_TIMEOUT_MS,
} from "./prompt-assist-utils";

const BRIEF_SOURCE_DYNAMIC_INSTRUCTIONS = "dynamic_instructions";

/**
 * Flödesstatusen visas i chattens "Förbereder prompt"-rad, som lever bara så
 * länge `isPreparingPrompt` är sant. Ett avslutande "klar"-läge kan därför
 * aldrig hinna renderas — statusen är in-progress eller ingenting alls.
 * Fel går fortfarande via `toast`: de är systemhändelser, inte flödesstatus.
 */
export const INIT_BRIEF_STATUS_EVENT = "sajtmaskin:init-brief-status";

export type InitBriefStatusDetail = { status: string | null };

function dispatchInitBriefStatus(status: string | null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<InitBriefStatusDetail>(INIT_BRIEF_STATUS_EVENT, { detail: { status } }),
  );
}

export function useInitBrief(params: PromptAssistConfig) {
  const { model, deep, imageGenerations, themeColors, designThemePreset, appProjectId } = params;

  const generateDynamicInstructions = useCallback(
    async (
      originalPrompt: string,
      options: InitBriefOptions = {},
    ): Promise<Record<string, unknown> | null> => {
      const normalizedModel = normalizeAssistModel(options.modelOverride ?? model);
      // P22: hård guard — Deep Brief är init-only. När en chatId redan finns
      // är det per definition en follow-up; brief-anropet växer prompten med
      // ~70 kB delta-context utan nytta. Kastas tidigt så att en framtida
      // regression i builder-callern fångas i CI istället för i produktion.
      const chatId = options.chatId ?? null;
      if (chatId && options.forceDeepBrief) {
        throw new Error("forceDeepBrief is init-only — use shallow brief on follow-ups");
      }
      if (isPromptAssistOff(normalizedModel)) {
        debugLog("AI", "Deep Brief off – skipping dynamic instructions", {
          model: normalizedModel,
        });
        return null;
      }
      if (!isPromptAssistModelAllowed(normalizedModel)) {
        toast.error("Ogiltig Deep Brief-modell. Välj en giltig modell.");
        return null;
      }

      const provider = resolvePromptAssistProvider(normalizedModel);
      const startedAt = Date.now();
      const resolvedOpenAIDeep = isOpenAIAssistModel(normalizedModel) ? deep : false;
      const useDeepBrief = options.forceDeepBrief === true || resolvedOpenAIDeep;
      const briefUsesOpenAI =
        options.forceDeepBrief === true && !isOpenAIAssistModel(normalizedModel)
          ? true
          : provider !== "anthropic";
      const briefProvider = briefUsesOpenAI ? "openai" : "anthropic";
      const briefModel = briefUsesOpenAI
        ? isOpenAIAssistModel(normalizedModel)
          ? normalizedModel
          : normalizeAssistModel(ASSIST_MODEL)
        : normalizedModel;

      debugLog("AI", "Client Deep Brief started", {
        ...promptAssistDebugFields(provider),
        flow: useDeepBrief ? BRIEF_SOURCE_DYNAMIC_INSTRUCTIONS : "client_brief_skipped",
        briefProvider: useDeepBrief ? briefProvider : null,
        briefModel: useDeepBrief ? briefModel : null,
        model: normalizedModel,
        deep: useDeepBrief,
        imageGenerations,
        promptLength: originalPrompt.length,
      });

      if (!useDeepBrief) {
        return null;
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), PROMPT_ASSIST_TIMEOUT_MS);
      try {
        dispatchInitBriefStatus("Planerar sajten…");

        const buildChoices = briefBuildChoicesFromMeta(
          buildInitBuildChoicesMeta(getCurrentInitBuildChoices()),
        );
        const res = await fetch("/api/ai/brief", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            provider: briefProvider,
            model: briefModel,
            temperature: 0.2,
            prompt: originalPrompt,
            imageGenerations,
            ...(appProjectId ? { projectId: appProjectId } : {}),
            source: BRIEF_SOURCE_DYNAMIC_INSTRUCTIONS,
            ...buildChoices,
            designThemePreset,
            themeColors,
            ...(options.attachedDocument ? { attachedDocument: true } : {}),
          }),
        });

        if (!res.ok) {
          const err = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          if (err?.code === "brief_usage_unavailable") {
            throw new BriefUsageReceiptError(extractErrorMessage(err) || "Briefens kostnadskvitto saknas.");
          }
          if (isBriefRouteAuthRefusal(res.status, err)) {
            throw new BuilderAuthRequiredError(readAuthRequiredMessage(err));
          }
          // SM-156: projekttaket, eller byggspärren efter tre underkända
          // beställningar (F07), nekade starten före briefens modellanrop.
          if (isProjectLimitRefusal(res.status, err)) {
            throw new ProjectLimitRefusalError(
              buildApiErrorMessage({ response: res, errorData: err, fallbackMessage: "Projektgränsen har nåtts." }),
            );
          }
          if (err?.code === "brief_schema_unavailable") {
            toast("Briefsteget är tillfälligt otillgängligt. Bygget fortsätter med din beskrivning.", {
              id: "sajtmaskin:dynamic-instructions",
            });
            return null;
          }
          const msg =
            extractErrorMessage(err) ||
            `Dynamic instructions failed (HTTP ${res.status})`;
          throw new Error(String(msg));
        }

        const brief = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (!brief || typeof brief !== "object") {
          throw new Error("Dynamic instructions returned invalid JSON");
        }

        debugLog("AI", "Client Deep Brief completed", {
          durationMs: Date.now() - startedAt,
        });
        const usageClaimKey = res.headers?.get("X-Brief-Usage-Claim-Key")?.trim();
        return usageClaimKey ? { ...brief, usageClaimKey } : brief;
      } catch (err) {
        if (
          err instanceof BuilderAuthRequiredError ||
          err instanceof BriefUsageReceiptError ||
          err instanceof ProjectLimitRefusalError
        ) throw err;
        const rawMessage = err instanceof Error ? err.message : "Dynamic instructions failed";
        const isAbort = isAbortError(err);
        const normalizedMessage = rawMessage.toLowerCase();
        const isParseError =
          normalizedMessage.includes("no object generated") ||
          normalizedMessage.includes("could not parse");

        debugLog("AI", "Client Deep Brief failed", {
          durationMs: Date.now() - startedAt,
          error: rawMessage,
        });

        if (isAbort) {
          toast.error("Brief/instruktions-generering tog för lång tid (timeout)", {
            id: "sajtmaskin:dynamic-instructions",
          });
        } else if (isParseError) {
          toast("Instruktions‑generering misslyckades, använder snabbare variant.", {
            id: "sajtmaskin:dynamic-instructions",
            icon: "⚠️",
          });
        } else {
          toast.error(`Instruktions‑generering misslyckades: ${rawMessage}`, {
            id: "sajtmaskin:dynamic-instructions",
          });
        }

        return null;
      } finally {
        clearTimeout(timeoutId);
        dispatchInitBriefStatus(null);
      }
    },
    [model, deep, imageGenerations, themeColors, designThemePreset, appProjectId],
  );

  return { generateDynamicInstructions };
}
