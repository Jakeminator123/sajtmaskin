/**
 * `finalizeOrchestrationPrompts` — build the full system prompt from a
 * resolved orchestration base. Moved verbatim from
 * `src/lib/gen/orchestrate.ts` (structural split, no behavior change).
 */
import { formatCustomerIntentForPrompt } from "@/lib/builder/customer-intent";
import type { BuildIntent } from "@/lib/builder/build-intent";
import { applyBriefColorPalette } from "@/lib/builder/brief-build-choices";
import {
  normalizeDesignTheme,
  getThemeColors,
  resolveThemePalette,
  THEME_CLUSTERS,
  type ThemeClusterId,
} from "@/lib/builder/theme-presets";
import {
  buildVariantTemplateReferenceAttachments,
  getVariantById,
  resolveVariantTemplateInspirationWithDecision,
} from "../scaffold-variants";
import type {
  ScaffoldVariant,
  VariantSelection,
  VariantTemplateDecisionReceipt,
  VariantTemplateInspiration,
} from "../scaffold-variants";
import type { VariantTemplateSelectionContext } from "../scaffold-variants/template-inspiration";
import { SCAFFOLD_OFF_BASELINE_ID } from "../scaffolds/types";
import { resolveVariantForStyleChoice } from "../scaffold-variants/style-choice-variants";
import { resolveScaffoldVariantWithReceipt } from "./scaffold-variant-resolver";
import { lockedVariantForFollowUp } from "../scaffold-variants/matcher";
import {
  buildDynamicContext,
  composeEngineSystemPrompt,
  type DynamicContextOptions,
} from "../system-prompt";
import { filterRemovedCapabilitiesFromBriefSummary } from "../capability-removal";
import { variantTemplateImageInSentPayload } from "../request-metadata";
import { resolveVariantTemplateAddendum } from "../scaffold-variants/variant-template-addendum";
import type { FollowUpIntentMode } from "../follow-up-intent-types";
import { emitFollowUpFreezeDrift, enforceFollowUpVariantFreeze } from "./follow-up-freeze";
import { resolveGenerationMode } from "./generation-mode";
import { buildSourceReceipt } from "./source-receipt";
import type { FinalizedOrchestrationContext, OrchestrationBase, OrchestrationInput } from "./types";

/**
 * Style inspiration (still image + SHA-bound addendum excerpts) is resolved
 * on init and on `clear-redesign`. Regular follow-ups stay silent so their
 * prompt, attachments and source receipt stay byte-identical to the
 * init-only gate. Imported-repo mode and Scaffold: Av never resolve.
 */
type TemplateTurn = {
  resolvedMode: "init" | "followUp";
  followUpIntent?: FollowUpIntentMode | null;
  importedRepoMode?: boolean;
  scaffoldId?: string | null;
};

export function shouldResolveVariantTemplateInspiration(input: TemplateTurn): boolean {
  const allowedMode = input.resolvedMode === "init" || input.followUpIntent === "clear-redesign";
  return (
    allowedMode && input.importedRepoMode !== true && input.scaffoldId !== SCAFFOLD_OFF_BASELINE_ID
  );
}

/** Shared by real builds and the local canvas so skipping and abstaining have the same meaning. */
export function resolveTemplateForGeneration(
  turn: TemplateTurn,
  variant: ScaffoldVariant | null | undefined,
  selectionContext: VariantTemplateSelectionContext,
): { inspiration: VariantTemplateInspiration | null; decision: VariantTemplateDecisionReceipt } {
  if (shouldResolveVariantTemplateInspiration(turn)) {
    return resolveVariantTemplateInspirationWithDecision(variant, { selectionContext });
  }
  const reason = turn.importedRepoMode
    ? "Mallinspiration är avstängd vid repoimport."
    : turn.scaffoldId === SCAFFOLD_OFF_BASELINE_ID
      ? "Mallinspiration är avstängd med Scaffold Av."
      : "Denna uppföljning behåller tidigare formgivning.";
  return { inspiration: null, decision: { status: "skipped", templateId: null, reason } };
}

/**
 * Build full system prompt from a resolved orchestration base.
 */
export async function finalizeOrchestrationPrompts(
  base: OrchestrationBase,
  input: OrchestrationInput,
): Promise<FinalizedOrchestrationContext> {
  const {
    prompt,
    buildIntent: _inputBuildIntent,
    brief: inputBrief = null,
    themeColors = null,
    imageGenerations = false,
    componentPalette = null,
    designThemePreset = null,
    designReferences = [],
    mediaCatalog,
    customInstructions,
  } = input;
  const brief =
    base.effectiveBrief ??
    filterRemovedCapabilitiesFromBriefSummary(
      inputBrief as Record<string, unknown> | null,
      base.removedCapabilities ?? [],
    );

  const resolvedMode = resolveGenerationMode(input);

  const scaffoldIdForVariant = base.resolvedScaffold?.id ?? base.buildSpec.scaffoldId;
  // P22: variant-lock på follow-ups. När caller lämnar `followUpIntent`
  // omarkerat tolkas det som "neutral" — då behåller vi nuvarande beteende
  // och låser till `persistedVariantId`. Om en framtida caller skickar in
  // `clear-redesign` släpper helpern loss matchern så att en ny stilriktning
  // kan väljas.
  // Samma unlock-signal som scaffold-sidan: `clear-redesign` ELLER
  // `ignorePersistedScaffoldForMatch` (supplement-mönstren, t.ex.
  // "gör om hela sajten").
  const variantLockReleased =
    resolvedMode === "followUp" &&
    (input.followUpIntent === "clear-redesign" || input.ignorePersistedScaffoldForMatch === true);
  const lockedVariant =
    resolvedMode === "followUp"
      ? lockedVariantForFollowUp({
          chatId: input.chatId,
          intent: input.followUpIntent ?? "neutral",
          scaffoldId: scaffoldIdForVariant,
          priorVariantId: input.persistedVariantId,
          scaffoldUnlocked: input.ignorePersistedScaffoldForMatch === true,
        })
      : null;
  // Utan `!variantLockReleased` band den här fallbacken omedelbart tillbaka den
  // gamla varianten som låset just släppte — en redesign fick alltså rematchad
  // scaffold men identisk stil. Persisted-id hör enbart till follow-up-vägen;
  // initens preliminära val bärs separat av `variantHintId` nedan.
  const persistedVariant =
    lockedVariant ??
    (resolvedMode === "followUp" &&
    !variantLockReleased &&
    input.persistedVariantId &&
    scaffoldIdForVariant
      ? getVariantById(scaffoldIdForVariant, input.persistedVariantId)
      : null);
  // Byggval "Stil" → a pinned variant, resolved against the FINAL scaffold.
  //
  // Deliberately ahead of `variantHintId`: the pre-match must never beat the
  // user's explicit choice. Follow-ups are excluded — a frozen project keeps
  // its accepted style through `persistedVariantId`.
  const exactVariant = resolvedMode === "init" && !input.importedRepoMode && input.initBuildChoices?.variantId
    ? getVariantById(scaffoldIdForVariant, input.initBuildChoices.variantId)
    : null;
  const styleChoiceVariant =
    resolvedMode === "init"
      ? resolveVariantForStyleChoice(scaffoldIdForVariant, input.styleChoiceHint)
      : null;

  const hintedVariant =
    resolvedMode === "init" && input.variantHintId && scaffoldIdForVariant
      ? getVariantById(scaffoldIdForVariant, input.variantHintId)
      : null;
  // Pre-match `variantHintId` is a brief-time preference, not a user lock.
  // Only Byggval Stil and follow-up-lock skip the matcher. A valid hint is
  // kept as fallback when the matcher returns nothing.
  const matched =
    exactVariant || styleChoiceVariant || persistedVariant
      ? null
      : await resolveScaffoldVariantWithReceipt(
          scaffoldIdForVariant,
          prompt,
          brief,
          resolvedMode,
          input.sessionSeed,
          // Byggval (init controls): structured style keywords participate in
          // the fresh pick. No-op on follow-ups (persisted/locked variant wins).
          input.styleKeywordsHint,
          input.toneKeywordsHint,
          // Explicit variant commands must come from the canonical raw request,
          // never previous-file context or brief text embedded in `prompt`.
          input.rawPrompt ?? "",
          hintedVariant?.id,
        );
  let resolvedVariant =
    exactVariant ?? styleChoiceVariant ?? persistedVariant ?? matched?.variant ?? hintedVariant ?? null;
  const hintId = input.variantHintId ?? null;
  const variantSelection: VariantSelection = matched?.selection ?? {
    source: exactVariant ? ("explicit" as const) : styleChoiceVariant
      ? ("style-choice" as const)
      : persistedVariant
        ? ("follow-up-lock" as const)
        : ("hint-fallback" as const),
    score: null,
    runnerUpScore: null,
    margin: null,
    hintId,
    finalId: resolvedVariant?.id ?? null,
    changedFromHint: hintId !== null && resolvedVariant?.id !== hintId,
  };
  if (matched) {
    variantSelection.hintId = hintId;
    variantSelection.finalId = resolvedVariant?.id ?? null;
    variantSelection.changedFromHint = hintId !== null && resolvedVariant?.id !== hintId;
  }

  // ── 5-3 freeze-enforcement (variant) ──
  // Neutral follow-ups must keep the frozen contract variant. `lockedVariantForFollowUp`
  // already pins neutral runs; this clamps the residual case where the lock fell
  // through to a fresh pick. clear-redesign stays exempt. Behaviour-neutral when
  // there is no drift.
  const variantFreeze = enforceFollowUpVariantFreeze({
    resolvedMode,
    followUpIntent: input.followUpIntent,
    ignorePersistedScaffoldForMatch: input.ignorePersistedScaffoldForMatch === true,
    contractVariantId: input.followUpContract?.variantId ?? null,
    resolvedVariantId: resolvedVariant?.id ?? null,
  });
  if (variantFreeze.clamped && variantFreeze.variantId) {
    const frozenVariant = getVariantById(scaffoldIdForVariant, variantFreeze.variantId);
    if (frozenVariant) {
      const driftedFromVariantId = resolvedVariant?.id ?? null;
      resolvedVariant = frozenVariant;
      emitFollowUpFreezeDrift("variant", {
        chatId: input.chatId ?? null,
        from: driftedFromVariantId,
        to: frozenVariant.id,
        scaffoldId: scaffoldIdForVariant,
      });
      variantSelection.source = "follow-up-lock";
      variantSelection.score = null;
      variantSelection.runnerUpScore = null;
      delete variantSelection.runnerUpId;
      delete variantSelection.hintScore;
      variantSelection.margin = null;
    }
  }

  const { inspiration: variantTemplateInspiration, decision: templateDecision } =
    resolveTemplateForGeneration(
      {
        resolvedMode,
        followUpIntent: input.followUpIntent,
        importedRepoMode: input.importedRepoMode,
        scaffoldId: scaffoldIdForVariant,
      },
      resolvedVariant,
      { prompt, brief },
    );
  const variantTemplateReferenceAttachments = buildVariantTemplateReferenceAttachments(
    variantTemplateInspiration,
  );

  // ── Dossier capability vs final selection diff (v2 — capability-driven) ──
  // Logs which REQUESTED capabilities resolved to dossiers and which did not.
  // Uses the RUNTIME requested list (`base.dossierRequestedCapabilities` =
  // brief ∪ inferred-bridge ∪ caller-provided ∪ follow-up floor, after F2/F3
  // filtering) rather than only `brief.requestedCapabilities`, so a capability
  // that arrived via the inferred bridge or a follow-up detector but has no
  // dossier is surfaced too. Both sides are lowercased to match how
  // `selectDossiersForRequest` normalizes capabilities — otherwise a stray
  // "Payments" would produce a false "unresolved" warning.
  const runtimeRequestedCaps = base.dossierRequestedCapabilities ?? [];
  if (runtimeRequestedCaps.length > 0 && base.dossierSelection) {
    const requested = new Set(
      runtimeRequestedCaps
        .filter((c): c is string => typeof c === "string")
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean),
    );
    const resolved = new Set(
      Object.keys(base.dossierSelection.byCapability).map((c) => c.toLowerCase()),
    );
    const unresolved = [...requested].filter((c) => !resolved.has(c));
    if (unresolved.length > 0) {
      console.info("[orchestrate] dossier_capability_unresolved", {
        mode: resolvedMode,
        requested: [...requested],
        resolved: [...resolved],
        unresolved,
      });
    }
  }

  const finalBuildIntent: BuildIntent = base.buildSpec.buildIntent;

  // Byggval "Färg" → the cluster's full surface palette, locked over the
  // variant's own `themeTokens`.
  //
  // INIT ONLY, and that restriction is load-bearing. Resolving the palette needs
  // the Färgläge choice, which only Byggval sends — but `designTheme` rides along
  // on every follow-up. A later round would therefore re-resolve the cluster
  // without knowing the mode. Guessing it from the pinned variant's `colorMode`
  // is not a fix: pick Färgläge=mörkt with a light variant (minimal → the light
  // `minimalist-mag`) and every follow-up would re-lock the LIGHT palette and
  // flip a dark site back mid-project.
  //
  // On a follow-up the palette is already baked into the project's own
  // `app/globals.css`, which the model receives as file context, so nothing is
  // lost by staying quiet. `themeColors` still locks primary/secondary/accent
  // through Visual Identity, and that lock is mode-agnostic — it cannot flip a
  // surface. Persisting the resolved mode in the orchestration snapshot would let
  // the block render on follow-ups too; that is a schema change, not a fix here.
  //
  // On Auto, a complete brief palette carries the early light/dark decision.
  // Older briefs without surfaces keep using the resolved variant's mode.
  const normalizedDesignTheme = normalizeDesignTheme(designThemePreset);
  const briefVisual = brief?.visualDirection as {
    colorPalette?: { background?: unknown; text?: unknown };
  } | undefined;
  const briefBackground = briefVisual?.colorPalette?.background;
  const briefText = briefVisual?.colorPalette?.text;
  const hasBriefSurfaces =
    typeof briefBackground === "string" && briefBackground.trim().length > 0 &&
    typeof briefText === "string" && briefText.trim().length > 0;
  const useAutoBriefSurfaces = !input.colorModeHint && hasBriefSurfaces;
  const lockedColorPalette =
    resolvedMode === "init" && !useAutoBriefSurfaces
      ? resolveThemePalette(normalizedDesignTheme, input.colorModeHint ?? "auto", {
          variantColorMode: resolvedVariant?.colorMode ?? null,
        })
      : null;
  const lockedColorPaletteLabel = lockedColorPalette
    ? (THEME_CLUSTERS[normalizedDesignTheme as ThemeClusterId]?.label ?? null)
    : null;

  const colorThemeOverride = resolvedMode === "init"
    ? lockedColorPalette ?? getThemeColors(normalizedDesignTheme) ?? themeColors
    : themeColors;
  const effectiveBrief = applyBriefColorPalette(brief, resolvedMode === "init" ? colorThemeOverride : null);
  const dynamicOpts: DynamicContextOptions = {
    intent: finalBuildIntent,
    brief: effectiveBrief as DynamicContextOptions["brief"],
    themeOverride: colorThemeOverride,
    imageGenerations,
    scaffoldContext: base.scaffoldContext,
    capabilityHints: base.capabilityHints,
    resolvedScaffold: base.resolvedScaffold,
    routePlan: base.routePlan,
    preGenerationContracts: base.preGenerationContracts,
    tier3BuildSpec: input.tier3BuildSpec,
    tier3ApprovedProviders: input.dossierProviderHints,
    componentPalette,
    designThemePreset,
    lockedColorPalette,
    lockedColorPaletteLabel,
    designReferences,
    mediaCatalog,
    buildSpec: base.buildSpec,
    customInstructions,
    businessFacts: input.businessFacts ?? null,
    userPrompt: resolvedMode === "init" ? input.rawPrompt ?? input.prompt : input.prompt,
    colorModeHint: input.colorModeHint,
    generationMode: resolvedMode,
    importedRepoMode: input.importedRepoMode === true,
    importedRepoContractContext: input.importedRepoContractContext,
    followUpIntent: input.followUpIntent,
    sessionSeed: input.sessionSeed,
    chatId: input.chatId ?? null,
    uiRecipes: base.uiRecipes,
    resolvedVariant,
    variantTemplateInspiration,
    dossierSelection: base.dossierSelection,
    mutedCapabilities: base.mutedCapabilities ?? null,
    previousFilePaths: input.previousFilePaths ?? null,
    dossierPromptContext: {
      generationMode: resolvedMode,
      requestedCapabilityTiers: base.requestedCapabilityTiers ?? null,
      previousFilePaths: input.previousFilePaths ?? null,
    },
    capabilityModifyHint: base.capabilityModifyHint,
  };

  const dynamic = buildDynamicContext(dynamicOpts);
  const customerOrderContext = formatCustomerIntentForPrompt(base.customerIntent ?? null);
  const originalOrderContext = input.originalCustomerPrompt && input.originalCustomerPrompt !== input.rawPrompt
    ? `## Original customer order\nThe customer's wording governs where the prepared specification differs.\n${JSON.stringify(input.originalCustomerPrompt)}`
    : undefined;
  const dynamicContext = [originalOrderContext, customerOrderContext, dynamic.context].filter(Boolean).join("\n\n");
  const engineSystemPrompt = composeEngineSystemPrompt(dynamicContext);
  const variantTemplateAddendumState = variantTemplateInspiration
    ? resolveVariantTemplateAddendum(variantTemplateInspiration.templateId).state
    : null;
  const sources = buildSourceReceipt({
    variantTemplateInspiration,
    variantTemplateAddendumState,
    variantTemplateImageSent: variantTemplateImageInSentPayload([
      ...variantTemplateReferenceAttachments,
      ...(input.requestAttachments ?? []),
    ]),
    uiRecipes: base.uiRecipes,
    reachedUiRecipeNames: dynamic.reachedUiRecipeNames,
    dossierSelection: base.dossierSelection,
    mediaCatalog,
    designReferences,
    pruning: dynamic.pruning,
  });

  return {
    effectiveBrief,
    customerIntent: base.customerIntent,
    engineSystemPrompt,
    dynamicContext,
    dynamicContextPruning: dynamic.pruning,
    dynamicContextBlocks: dynamic.blocks,
    variantId: dynamic.variantId,
    variantSelection: {
      ...variantSelection,
      finalId: dynamic.variantId,
      changedFromHint: hintId !== null && dynamic.variantId !== hintId,
      templateDecision,
    },
    variantTemplateId: variantTemplateInspiration?.templateId ?? null,
    variantTemplateReferenceAttachments,
    sources,
  };
}
