import {
  buildInitBuildChoicesInstructions,
  buildInitBuildChoicesMeta,
  initDossierIdsSchema,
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
  // An inspiration card belongs to the variant it was picked under. A turn
  // that picks another variant, site type or style (the client drops its
  // variant for the last two) takes its own card, or none, never the order's.
  const variantContextChanged =
    (explicit?.variantId !== undefined && explicit.variantId !== inherited.variantId) ||
    (explicit?.scaffoldId !== undefined && explicit.scaffoldId !== inherited.scaffoldId) ||
    (parsed.styleChoiceHint != null && parsed.styleChoiceHint !== choices.style);
  if (variantContextChanged) delete inherited.inspirationTemplateId;
  const raw = (requestMeta ?? {}) as Record<string, unknown>;
  const clearDossiers = Array.isArray(raw.dossierIds) && raw.dossierIds.length === 0;
  const currentExclusions = initDossierIdsSchema.safeParse(raw.excludedDossierIds).data;
  // Current deselections can override an older positive pick even when the
  // client has no remaining picks to send. Explicit picks on this turn win.
  const inheritedPicks = currentExclusions && inherited.dossierIds?.filter((id) => !currentExclusions.includes(id));
  const useOrderedScaffold = parsed.scaffoldMode === "auto" && !parsed.scaffoldId && inherited.scaffoldId;
  const parsedMeta = parseChatRequestMeta({
    ...raw,
    ...inherited,
    ...(inheritedPicks && { dossierIds: inheritedPicks }),
    ...explicit,
    ...(clearDossiers && { dossierIds: [] }),
    ...(currentExclusions && { excludedDossierIds: currentExclusions }),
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
