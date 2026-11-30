import {
  buildInitBuildChoicesInstructions,
  buildInitBuildChoicesMeta,
  type InitBuildChoices,
} from "@/lib/builder/init-build-choices";
import { parseChatRequestMeta, type ParsedChatRequestMeta } from "./parse-chat-request-meta";

/** Apply an owned order as defaults; actual choices on the answering turn win field by field. */
export function restoreGuidedInit(
  choices: InitBuildChoices,
  requestMeta: unknown,
  parsed: ParsedChatRequestMeta,
  system: string | undefined,
) {
  const explicit = parsed.initBuildChoices;
  const inherited = buildInitBuildChoicesMeta({
    ...choices,
    buildTarget: explicit?.buildIntent ?? choices.buildTarget,
    colorMode: parsed.colorModeHint ?? choices.colorMode,
    style: parsed.styleChoiceHint ?? choices.style,
  });
  const raw = (requestMeta ?? {}) as Record<string, unknown>;
  const clearDossiers = Array.isArray(raw.dossierIds) && raw.dossierIds.length === 0;
  const useOrderedScaffold = parsed.scaffoldMode === "auto" && !parsed.scaffoldId && inherited.scaffoldId;
  const parsedMeta = parseChatRequestMeta({
    ...raw,
    ...inherited,
    ...explicit,
    ...(clearDossiers && { dossierIds: [] }),
    scaffoldMode: useOrderedScaffold ? "manual" : parsed.scaffoldMode,
    scaffoldId: useOrderedScaffold || parsed.scaffoldId,
  });
  // The normal client already adds instructions for its explicit controls.
  const instructions = buildInitBuildChoicesInstructions({
    ...choices,
    complexity: parsed.complexityHint ? "auto" : choices.complexity,
    colorMode: parsed.colorModeHint ? "auto" : choices.colorMode,
    tone: parsed.toneKeywordsHint.length ? "auto" : choices.tone,
  });
  return { parsedMeta, system: [system?.trim(), instructions].filter(Boolean).join("\n\n") };
}
