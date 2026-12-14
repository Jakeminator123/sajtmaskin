/**
 * `finalizeOrchestrationPrompts` — build the full system prompt from a
 * resolved orchestration base. Moved verbatim from
 * `src/lib/gen/orchestrate.ts` (structural split, no behavior change).
 */
import { formatCustomerContactOrderForPrompt } from "@/lib/builder/customer-contact-order";
import { formatCustomerIntentForPrompt } from "@/lib/builder/customer-intent";
import { formatVersionDesignPlan } from "../build-spec/design-plan";
import { plansOpeningImagePrefetch } from "../post-process/opening-image-prefetch";
import type { BuildIntent } from "@/lib/builder/build-intent";
import { applyBriefColorPalette, applyBriefTypography } from "@/lib/builder/brief-build-choices";
import {
  normalizeDesignTheme,
  getThemeColors,
  getDesignThemeLabel,
  resolveThemePalette,
} from "@/lib/builder/theme-presets";
import { getDesignLook } from "@/lib/builder/design-looks";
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
import {
  classifyVariantTemplateCandidate,
  type VariantTemplateSelectionContext,
} from "../scaffold-variants/template-inspiration";
import { SCAFFOLD_OFF_BASELINE_ID } from "../scaffolds/types";
import { resolveVariantForStyleChoice } from "../scaffold-variants/style-choice-variants";
import { resolveScaffoldVariantWithReceipt } from "./scaffold-variant-resolver";
import { logStarterShadow, planStarter, starterVariantForScaffold } from "../scaffolds/starter";
import {
  interpretedDomainForVariant,
  logDomainInterpretationShadow,
  readBriefDomainProfile,
} from "../domain-interpretation";
import {
  lockedVariantForFollowUp,
  resolveExplicitDesignVariant,
  resolveFollowUpDesignChange,
  shortlistDesignVariants,
} from "../scaffold-variants/matcher";
import {
  canonicalDesignRequest,
  readBriefDesignVariant,
  removeBriefDesignVariant,
} from "../scaffold-variants/variant-hints";
import {
  buildDynamicContext,
  composeEngineSystemPrompt,
  type DynamicContextOptions,
} from "../system-prompt";
import { customerDirectedTypography } from "../system-prompt/init-variant";
import { filterRemovedCapabilitiesFromBriefSummary } from "../capability-removal";
import { variantTemplateImageInSentPayload } from "../request-metadata";
import { resolveVariantTemplateAddendum } from "../scaffold-variants/variant-template-addendum";
import type { FollowUpIntentMode } from "../follow-up-intent-types";
import { emitFollowUpFreezeDrift, enforceFollowUpVariantFreeze } from "./follow-up-freeze";
import { resolveGenerationMode } from "./generation-mode";
import { buildSourceReceipt } from "./source-receipt";
import { collectBuiltTier3SdkModules } from "@/lib/integrations/tier3-sdk-deny";
import type { FinalizedOrchestrationContext, OrchestrationBase, OrchestrationInput } from "./types";

/**
 * Style inspiration (still image + SHA-bound addendum excerpts) is resolved
 * on init and when the user requests a new visual direction. Imported-repo
 * mode and Scaffold: Av never resolve.
 */
type TemplateTurn = {
  resolvedMode: "init" | "followUp";
  followUpIntent?: FollowUpIntentMode | null;
  redesigningVariant?: boolean;
  importedRepoMode?: boolean;
  scaffoldId?: string | null;
  searchCatalog?: boolean;
  /** The inspiration card the customer clicked (init only). Decides before any ranking or search. */
  requestedTemplateId?: string | null;
};

export function shouldResolveVariantTemplateInspiration(input: TemplateTurn): boolean {
  const allowedMode = input.resolvedMode === "init" ||
    input.followUpIntent === "clear-redesign" || input.redesigningVariant === true;
  return (
    allowedMode && input.importedRepoMode !== true && input.scaffoldId !== SCAFFOLD_OFF_BASELINE_ID
  );
}

/**
 * The campaign's first build where the draft leads the look
 * (`OrchestrationInput.campaignDraftLeads`): the catalog template is chosen as
 * always and its code excerpts give the build its structure and depth, but the
 * draft's picture is the only visual reference. So the template's still image
 * stays out (the caller sends no template attachment), and so does its
 * `global-styles` excerpt: that excerpt is the template's colours, fonts and
 * surface tokens, exactly where the draft wins, so it could only compete.
 */
export function subordinateTemplateToCampaignDraft(
  inspiration: VariantTemplateInspiration | null,
  decision: VariantTemplateDecisionReceipt,
): { inspiration: VariantTemplateInspiration | null; decision: VariantTemplateDecisionReceipt } {
  if (!inspiration || decision.status !== "selected") return { inspiration, decision };
  return {
    inspiration: {
      ...inspiration,
      structuralReferences: inspiration.structuralReferences.filter(({ reason }) => reason !== "global-styles"),
    },
    decision: {
      ...decision,
      reason: `${decision.reason} Skissen styr utseendet; mallen ger uppbyggnaden, utan sin bild och sina globala stilar.`,
    },
  };
}

/**
 * Why a clicked inspiration card cannot be used, or null when it can. The
 * server accepts only an id in the resolved variant's `sourceTemplateIds` that
 * is runtime-eligible and whose addendum is not disabled — the same rule the
 * customer catalog (`/api/builder/init-catalog`) and the atlas use.
 */
export function rejectRequestedTemplate(
  variant: Pick<ScaffoldVariant, "sourceTemplateIds"> | null | undefined,
  templateId: string,
): string | null {
  if (!variant) return "Ingen variant valdes, så det valda mallkortet kunde inte prövas.";
  if (!(variant.sourceTemplateIds ?? []).includes(templateId)) {
    return "Den valda mallen hör inte till den valda varianten.";
  }
  if (classifyVariantTemplateCandidate(templateId) !== "eligible") {
    return "Den valda mallen får inte användas som inspiration.";
  }
  if (resolveVariantTemplateAddendum(templateId).state === "disabled") {
    return "Den valda mallen är avstängd som inspiration.";
  }
  return null;
}

function resolveRequestedTemplate(
  variant: ScaffoldVariant | null | undefined,
  requested: string,
): { inspiration: VariantTemplateInspiration | null; decision: VariantTemplateDecisionReceipt } {
  const rejection = rejectRequestedTemplate(variant, requested);
  // A refused card is reported, never swapped for another template.
  const refuse = (reason: string) => ({
    inspiration: null,
    decision: {
      status: "abstained" as const,
      templateId: null,
      reason: `${reason} Ingen annan mall väljs i stället.`,
      requested,
      accepted: false,
    },
  });
  if (rejection) return refuse(rejection);
  // The accepted id is the only candidate, so the shared resolver loads exactly
  // it (still image and SHA-bound excerpts) without ranking or catalog search.
  const resolved = resolveVariantTemplateInspirationWithDecision({ sourceTemplateIds: [requested] });
  if (resolved.decision.status !== "selected" || resolved.decision.templateId !== requested) {
    return refuse("Den valda mallen kunde inte läsas in.");
  }
  return {
    inspiration: resolved.inspiration,
    decision: {
      status: "selected",
      templateId: requested,
      reason: "Kunden valde mallen uttryckligen.",
      requested,
      accepted: true,
    },
  };
}

/**
 * The canvas uses its variant's anchors. Customer builds can also search the
 * catalog. A clicked card (`requestedTemplateId`) goes before both.
 */
export function resolveTemplateForGeneration(
  turn: TemplateTurn,
  variant: ScaffoldVariant | null | undefined,
  selectionContext: VariantTemplateSelectionContext,
): { inspiration: VariantTemplateInspiration | null; decision: VariantTemplateDecisionReceipt } {
  const requested = turn.requestedTemplateId || null;
  if (shouldResolveVariantTemplateInspiration(turn)) {
    if (requested) return resolveRequestedTemplate(variant, requested);
    return resolveVariantTemplateInspirationWithDecision(variant, {
      selectionContext,
      searchCatalog: turn.searchCatalog === true,
    });
  }
  const reason = turn.importedRepoMode
    ? "Mallinspiration är avstängd vid repoimport."
    : turn.scaffoldId === SCAFFOLD_OFF_BASELINE_ID
      ? "Mallinspiration är avstängd med Scaffold Av."
      : "Denna uppföljning behåller tidigare formgivning.";
  return {
    inspiration: null,
    decision: {
      status: "skipped",
      templateId: null,
      reason,
      ...(requested && { requested, accepted: false }),
    },
  };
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
    designThemePreset = null,
    designReferences = [],
    mediaCatalog,
    customInstructions,
  } = input;
  const inputEffectiveBrief =
    base.effectiveBrief ??
    filterRemovedCapabilitiesFromBriefSummary(
      inputBrief as Record<string, unknown> | null,
      base.removedCapabilities ?? [],
    );

  const resolvedMode = resolveGenerationMode(input);
  const scaffoldIdForVariant = base.resolvedScaffold?.id ?? base.buildSpec.scaffoldId;
  const designRequest = canonicalDesignRequest(input, input.rawPrompt ?? "");
  const followingUp = resolvedMode === "followUp";
  const priorVariantId = input.persistedVariantId ?? input.followUpContract?.variantId;
  const followUpDesignChange = followingUp && !input.importedRepoMode
    ? resolveFollowUpDesignChange(designRequest, scaffoldIdForVariant)
    : null;
  const variantLockReleased =
    followingUp && (input.followUpIntent === "clear-redesign" ||
      input.ignorePersistedScaffoldForMatch === true || Boolean(followUpDesignChange));
  const redesigningVariant = followingUp && (input.followUpIntent === "clear-redesign" ||
    Boolean(followUpDesignChange) || Boolean(designRequest && input.ignorePersistedScaffoldForMatch));
  const lockedVariant =
    followingUp && !followUpDesignChange && !input.importedRepoMode
      ? lockedVariantForFollowUp({
          chatId: input.chatId,
          intent: input.followUpIntent ?? "neutral",
          scaffoldId: scaffoldIdForVariant,
          priorVariantId,
          scaffoldUnlocked: input.ignorePersistedScaffoldForMatch === true,
        })
      : null;
  const persistedVariant =
    lockedVariant ??
    (followingUp && !input.importedRepoMode &&
    !variantLockReleased &&
    priorVariantId &&
    scaffoldIdForVariant
      ? getVariantById(scaffoldIdForVariant, priorVariantId)
      : null);
  const exactVariant = !followingUp && !input.importedRepoMode && input.initBuildChoices?.variantId
    ? getVariantById(scaffoldIdForVariant, input.initBuildChoices.variantId)
    : null;
  const styleChoiceVariant =
    !followingUp && !input.importedRepoMode
      ? resolveVariantForStyleChoice(scaffoldIdForVariant, input.styleChoiceHint)
      : null;
  const requestedVariant = input.importedRepoMode
    ? null
    : followingUp
      ? followUpDesignChange?.variant
      : resolveExplicitDesignVariant(designRequest, scaffoldIdForVariant);
  const briefVariantId = readBriefDesignVariant(inputEffectiveBrief);
  const brief = removeBriefDesignVariant(inputEffectiveBrief);
  const briefVariant = (!followingUp || variantLockReleased) &&
    !input.importedRepoMode && briefVariantId && input.variantBriefCandidateIds?.includes(briefVariantId)
      ? getVariantById(scaffoldIdForVariant, briefVariantId)
      : null;
  // Plan 2026-12-08 PR-7: the first-build brief's `starter` variant decides in
  // `interpretation` (after clicks and an exact variant id); the reserve below
  // then reads no words from the order, so the industry comes from the brief
  // (`general` without one). Only a first build in Scaffold: Auto asks the
  // brief for a starter; a manual scaffold and a template build keep today's path.
  const starter = planStarter("variantSelection", {
    brief: inputBrief as Record<string, unknown> | null,
    firstBuild: !followingUp && !input.importedRepoMode && (input.scaffoldMode ?? "auto") === "auto" &&
      base.buildSpec.buildIntent !== "template",
  });
  const starterVariant = starter.mode === "interpretation"
    ? starterVariantForScaffold(starter.choice, scaffoldIdForVariant)
    : null;
  const interpretedDomain = interpretedDomainForVariant(inputBrief) ??
    (starter.mode === "interpretation" ? readBriefDomainProfile(inputBrief) ?? "general" : undefined);
  const variantInterpretation = {
    ...(interpretedDomain && { domainProfile: interpretedDomain }),
    ...(starter.mode === "interpretation" && { wordScoring: false }),
  };
  const unnamedStyleChangeFallback = followUpDesignChange && !followUpDesignChange.variant
    ? shortlistDesignVariants({ prompt: designRequest, scaffoldId: scaffoldIdForVariant }, priorVariantId)[0] ??
      getVariantById(scaffoldIdForVariant, priorVariantId ?? "")
    : null;

  const hintedVariant =
    !followingUp && !input.importedRepoMode && input.variantHintId && scaffoldIdForVariant
      ? getVariantById(scaffoldIdForVariant, input.variantHintId)
      : null;
  const overrides = [
    { variant: exactVariant, source: "explicit" },
    { variant: styleChoiceVariant, source: "style-choice" },
    { variant: requestedVariant, source: "explicit" },
    { variant: persistedVariant, source: "follow-up-lock" },
    { variant: briefVariant, source: "brief-design" },
    { variant: starterVariant, source: "brief-design" },
    { variant: unnamedStyleChangeFallback, source: "keyword" },
  ] satisfies { variant: ScaffoldVariant | null | undefined; source: VariantSelection["source"] }[];
  const selected = overrides.find(({ variant }) => variant);
  const matched =
    selected || input.importedRepoMode
      ? null
      : await resolveScaffoldVariantWithReceipt(
          scaffoldIdForVariant,
          designRequest || prompt,
          brief,
          resolvedMode,
          input.sessionSeed,
          // Byggval (init controls): structured style keywords participate in
          // the fresh pick. No-op on follow-ups (persisted/locked variant wins).
          input.styleKeywordsHint,
          input.toneKeywordsHint,
          // Explicit variant commands must come from the canonical raw request,
          // never previous-file context or brief text embedded in `prompt`.
          designRequest,
          hintedVariant?.id,
          variantInterpretation,
        );
  let resolvedVariant = selected?.variant ?? matched?.variant ?? hintedVariant ?? null;
  const hintId = input.variantHintId ?? null;
  const variantSelection: VariantSelection = matched?.selection ?? {
    source: selected?.source ?? "hint-fallback",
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
    ignorePersistedScaffoldForMatch: input.ignorePersistedScaffoldForMatch === true ||
      Boolean(followUpDesignChange) || input.importedRepoMode === true,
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
  // A click or an exact variant id decided; the brief's choice is not compared.
  if (starter.mode === "shadow" && !exactVariant && !styleChoiceVariant && !requestedVariant &&
      (input.scaffoldMode ?? "auto") === "auto") {
    logStarterShadow({
      point: "variantSelection",
      today: resolvedVariant?.id,
      interpretation: starter.choice.variant?.id,
      briefHasStarter: starter.briefHasStarter,
      dropped: starter.choice.dropped,
    });
  }
  logDomainInterpretationShadow({ prompt: designRequest || prompt, brief: inputBrief });

  const chosenComposition = base.buildSpec.designPlan?.composition;
  const templateSelectionBrief = chosenComposition
    ? { ...brief, designCompositions: undefined, designComposition: chosenComposition }
    : brief;
  const resolvedTemplate = resolveTemplateForGeneration(
    {
      resolvedMode,
      followUpIntent: input.followUpIntent,
      redesigningVariant,
      importedRepoMode: input.importedRepoMode,
      scaffoldId: scaffoldIdForVariant,
      searchCatalog: true,
      requestedTemplateId: resolvedMode === "init" && !input.importedRepoMode
        ? input.initBuildChoices?.inspirationTemplateId
        : null,
    },
    resolvedVariant,
    { prompt: designRequest || prompt, brief: templateSelectionBrief },
  );
  const campaignDraftLeads = input.campaignDraftLeads === true;
  const { inspiration: variantTemplateInspiration, decision: templateDecision } = campaignDraftLeads
    ? subordinateTemplateToCampaignDraft(resolvedTemplate.inspiration, resolvedTemplate.decision)
    : resolvedTemplate;
  // The draft's own picture is the visual reference (the send path attaches it).
  const variantTemplateReferenceAttachments = campaignDraftLeads
    ? []
    : buildVariantTemplateReferenceAttachments(variantTemplateInspiration);
  if (campaignDraftLeads) {
    console.info("[orchestrate] campaign_draft_leads_template", {
      templateId: variantTemplateInspiration?.templateId ?? null,
      decision: templateDecision.status,
      excerpts: variantTemplateInspiration?.structuralReferences.map(({ reason }) => reason) ?? [],
      templateImage: false,
    });
  }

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
    ? getDesignThemeLabel(normalizedDesignTheme)
    : null;
  // A look (`look-*` in the same field) also owns radius, typography and the
  // shadcn style's density. INIT ONLY for the same reason as the palette: the
  // look is baked into `app/globals.css` and `app/layout.tsx` after the first
  // build, and re-asserting it on a follow-up would undo the user's own edits.
  // Unlike the palette it does not depend on Färgläge, so it also renders when
  // the brief's surfaces carry the light/dark decision.
  const designLook = resolvedMode === "init" ? getDesignLook(normalizedDesignTheme) : null;

  const colorThemeOverride = resolvedMode === "init"
    ? lockedColorPalette ?? getThemeColors(normalizedDesignTheme) ?? themeColors
    : themeColors;
  const lookFonts = designLook && !customerDirectedTypography({
    userPrompt: designRequest || input.prompt,
    buildSpec: base.buildSpec,
  }) ? designLook.fonts : null;
  const effectiveBrief = applyBriefTypography(
    applyBriefColorPalette(brief, resolvedMode === "init" ? colorThemeOverride : null),
    lookFonts,
  );
  const variantChangedAfterBrief = Boolean(
    brief && (!followingUp || variantLockReleased) && input.variantBriefCandidateIds?.length &&
    (briefVariantId ? briefVariantId !== resolvedVariant?.id :
      resolvedVariant && !input.variantBriefCandidateIds.includes(resolvedVariant.id)),
  );
  const dynamicOpts: DynamicContextOptions = {
    intent: finalBuildIntent,
    explicitStorefront: input.scaffoldMode === "manual" && base.resolvedScaffold?.id === "ecommerce",
    brief: effectiveBrief as DynamicContextOptions["brief"],
    themeOverride: colorThemeOverride,
    imageGenerations,
    scaffoldContext: base.scaffoldContext,
    capabilityHints: base.capabilityHints,
    resolvedScaffold: base.resolvedScaffold,
    routePlan: base.routePlan,
    // SKISSGOLV: the campaign's first build only, never a follow-up or a repair.
    ...(input.campaignFirstBuild === true && resolvedMode === "init" && { campaignFirstBuild: true }),
    preGenerationContracts: base.preGenerationContracts,
    tier3BuildSpec: input.tier3BuildSpec,
    tier3ApprovedProviders: input.dossierProviderHints,
    designThemePreset,
    lockedColorPalette,
    lockedColorPaletteLabel,
    designLook,
    designReferences,
    mediaCatalog,
    buildSpec: base.buildSpec,
    customInstructions,
    businessFacts: input.businessFacts ?? null,
    userPrompt: designRequest || input.prompt,
    colorModeHint: input.colorModeHint,
    generationMode: resolvedMode,
    importedRepoMode: input.importedRepoMode === true,
    importedRepoContractContext: input.importedRepoContractContext,
    followUpIntent: input.followUpIntent,
    redesigningVariant,
    variantChangeRequested: Boolean(followUpDesignChange),
    variantChangedAfterBrief,
    sessionSeed: input.sessionSeed,
    chatId: input.chatId ?? null,
    uiRecipes: base.uiRecipes,
    canBrowseUiRecipes: Boolean(base.uiRecipeDiscovery),
    resolvedVariant,
    variantTemplateInspiration,
    dossierSelection: base.dossierSelection,
    mutedCapabilities: base.mutedCapabilities ?? null,
    builtSdkModules: collectBuiltTier3SdkModules(input.previousFiles ?? []),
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
  const contactOrderContext = formatCustomerContactOrderForPrompt(
    input.originalCustomerPrompt ?? input.rawPrompt ?? "",
    base.customerIntent?.requested.map(({ evidence }) => evidence),
  );
  // AIBILDSPILL: when the opening's AI image will start with the code, the
  // model is asked for its photo slot. The prefetch then reads this prompt.
  // No chat id: a first build writes this prompt before its chat exists.
  // FOTO (samordnarbeslut 2026-12-10): in the campaign's first build the
  // draft's opening leads, so the build orders no AI image for it. With
  // photographs the plan names the draft's hero photograph; a drawn opening
  // keeps the plan's graphic fallback, which the draft's text describes.
  const campaignFirstBuild = input.campaignFirstBuild === true && !followingUp;
  const draftOpeningPhoto = campaignFirstBuild && input.campaignDraftPhotos === true;
  const openingPhotoSlot = !campaignFirstBuild && plansOpeningImagePrefetch({
    imageGenerations,
    buildSpec: base.buildSpec,
    originalPrompt: input.originalCustomerPrompt ?? input.rawPrompt ?? prompt,
    isFollowUp: followingUp || base.buildSpec.generationMode === "followUp" ||
      Boolean(input.previousFiles?.length) || (input.previousFilesCount ?? 0) > 0,
    isRepair: false,
  });
  const versionDesignContext = formatVersionDesignPlan(base.buildSpec.designPlan, {
    inherit: followingUp && input.followUpIntent !== "clear-redesign",
    currentDecisions: base.customerIntent?.designDecisions ?? [],
    ...(openingPhotoSlot && { openingPhotoSlot }),
    ...(draftOpeningPhoto && { draftOpeningPhoto }),
  });
  const dynamicContext = [originalOrderContext, customerOrderContext, contactOrderContext, versionDesignContext, dynamic.context]
    .filter(Boolean)
    .join("\n\n");
  const engineSystemPrompt = composeEngineSystemPrompt(dynamicContext);
  const variantTemplateAddendumState = variantTemplateInspiration
    ? resolveVariantTemplateAddendum(variantTemplateInspiration.templateId).state
    : null;
  const variantTemplateImageSent = variantTemplateImageInSentPayload([
    ...variantTemplateReferenceAttachments,
    ...(input.requestAttachments ?? []),
  ]);
  // Only an order that named a card gets the request fields; every other
  // receipt keeps today's shape.
  const finalTemplateDecision: VariantTemplateDecisionReceipt = templateDecision.requested === undefined
    ? templateDecision
    : { ...templateDecision, addendum: variantTemplateAddendumState, imageSent: variantTemplateImageSent };
  const sources = buildSourceReceipt({
    variantTemplateInspiration,
    variantTemplateAddendumState,
    variantTemplateImageSent,
    uiRecipes: base.uiRecipes,
    reachedUiRecipeNames: dynamic.reachedUiRecipeNames,
    dossierSelection: base.dossierSelection,
    mediaCatalog,
    designReferences,
    pruning: dynamic.pruning,
  });

  return {
    effectiveBrief,
    ...(designLook ? { lookFontPair: lookFonts } : {}),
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
      templateDecision: finalTemplateDecision,
    },
    variantTemplateId: variantTemplateInspiration?.templateId ?? null,
    variantTemplateReferenceAttachments,
    sources,
  };
}
