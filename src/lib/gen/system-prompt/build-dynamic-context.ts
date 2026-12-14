/**
 * System prompt builder for sajtmaskin's own code generation engine.
 *
 * Architecture (post 2026-04-18 directive-cascade removal):
 *  ┌─────────────────────────────────────────────────┐
 *  │  Core Rules — config/codegen-core-manifest.json +              │
 *  │    config/prompt-core/*.md (immutable product rules,           │
 *  │    incl. visual-design + coding-direction)                     │
 *  │  (size varies; see prompt telemetry + slim plan) │
 *  ├─────────────────────────────────────────────────┤
 *  │  Dynamic context  (varies per request)           │
 *  │  → Build intent, scaffold variant, brief, route, │
 *  │    contracts, dossiers, guidance                 │
 *  └─────────────────────────────────────────────────┘
 *
 * Per-request signal cascade (highest precedence first):
 *  1. EXPLICIT  — Brief/prompt provides an exact value
 *  2. INDICATED — Brief-LLM infers from context
 *  3. INFERRED  — `resolveGuidanceBlocks` (deterministic heuristics)
 *  4. STATIC    — Plain text in `config/prompt-core/*.md`
 *
 * The legacy `prompt-directives/` folder + `directive-loader.ts` were
 * removed 2026-04-18: only `visual-design` and `content-voice` were ever
 * runtime-injected, so they are now plain core fragments. The 10 unused
 * directive files were aspirational placeholders the substitution engine
 * never actually used. Brief and scaffold variant carry the per-request
 * signal those defaults pretended to switch on.
 *
 * What reaches the model (own-engine):
 *  - **Core Rules** (`getStaticCoreFromWorkspace`) + `SYSTEM_PROMPT_SEPARATOR` +
 *    **dynamic context** from this file = full **system** message.
 *  - **User turn** = current request prompt; not duplicated here.
 *  - **Chat history** = prior turns, assembled by the generation pipeline.
 * Canonical map: `docs/architecture/llm-pipeline.md`.
 *
 * Split out of the pre-OMTAG-03 monolith `system-prompt.ts` into the
 * `system-prompt/` package. Public API stays identical and is re-exported
 * from `./index.ts` (barrel). No behavior change.
 */

import {
  customerDirectedTypography,
  hasRawPaletteDirection,
  hasRawTypographyDirection,
  projectInitVariant,
} from "./init-variant";
import { permitsStorefrontGuidance } from "@/lib/builder/domain-inference";
import { debugLog } from "@/lib/utils/debug";
import { SCAFFOLD_PROTECTED_PATHS } from "../scaffolds/protected-paths";
import { pickScaffoldVariant } from "../scaffold-variants";
import { resolveBuildIntentRules } from "../intent-guidance";
import { buildBudgetedSystemPrompt } from "../tokens";
import { MAX_UI_RECIPES_PER_GENERATION } from "../data/shadcn-ui-recipe-limits";
import { splitContextIntoBudgetBlocks, DEFAULT_DYNAMIC_CONTEXT_BUDGET_TOKENS } from "./budget";
import type { BuildDynamicContextResult, DynamicContextOptions } from "./types";
import {
  renderBuildIntentBlock,
  renderCustomInstructionsBlock,
  renderF2ContractBlock,
  renderFileSurfaceBudgetBlock,
  renderGenerationModeBlock,
  renderGenerationProfileBlock,
  renderImportedRepoBlock,
  renderPreGenerationContractsBlock,
  renderTier3IntegrationBlock,
} from "./sections/session-contracts";
import {
  renderDesignPriorityBlock,
  renderScaffoldContextBlock,
  renderScaffoldResearchBlock,
  renderScaffoldVariantBlock,
  renderVariantTemplateInspirationBlock,
  renderToolkitBlock,
} from "./sections/scaffold-stack";
import { renderCapabilityModifyHintBlock, renderDossierBlocks } from "./sections/dossiers";
import {
  renderAppRouterModuleContractBlock,
  renderExistingRoutePagesBlock,
  renderHydrationDeterminismBlock,
  renderLucideIconsReminderBlock,
  renderRequiredImportsChecklistBlock,
  renderRoutePlanBlock,
} from "./sections/routing-and-tooling";
import { renderBusinessFactsBlock } from "./sections/business-facts";
import {
  renderBriefLockedDesignValuesBlock,
  renderBriefBlocks,
  renderDesignReferencesBlock,
  renderGuidanceBlocks,
  renderImageryBlock,
  renderLockedColorPaletteBlock,
  renderLockedLookBlock,
  renderMediaCatalogBlock,
  renderSeoBlock,
  renderUiRecipeGroups,
  renderVisualIdentityBlock,
} from "./sections/brief-visual-media";

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => str(x)).filter(Boolean) : [];
}

function renderScaffoldProtectedPathsBlock(): string[] {
  const paths = Array.from(SCAFFOLD_PROTECTED_PATHS).sort();
  if (paths.length === 0) return [];

  return [
    [
      "## Scaffold-default files",
      "",
      "Do NOT emit these files. They are owned by the scaffold runtime, and generated copies are dropped before save:",
      ...paths.map((path) => `- \`${path}\``),
    ].join("\n"),
  ];
}

/**
 * Builds the dynamic (per-request) portion of the system prompt.
 * Contains build intent guidance, project context, visual identity, and media catalog.
 */
export function buildDynamicContext(options: DynamicContextOptions): BuildDynamicContextResult {
  const {
    intent,
    brief: proposedBrief,
    themeOverride,
    imageGenerations: _imageGenerations = false,
    mediaCatalog,
    scaffoldContext,
    capabilityHints,
    resolvedScaffold,
    resolvedVariant,
    routePlan,
    preGenerationContracts,
    tier3BuildSpec,
    tier3ApprovedProviders,
    designThemePreset,
    designReferences,
    customInstructions,
    userPrompt,
    generationMode,
    followUpIntent,
    buildSpec,
    sessionSeed,
    chatId,
    uiRecipes,
    ragContext,
  } = options;

  const isFollowUp = generationMode === "followUp";
  const storefrontSelected = options.explicitStorefront || buildSpec?.initBuildChoices?.scaffoldId === "ecommerce" ||
    (isFollowUp && resolvedScaffold?.id === "ecommerce");
  const exclusions = buildSpec?.designPlan?.excludedCapabilities;
  const brief = proposedBrief?.domainProfile === "ecommerce" && !permitsStorefrontGuidance(userPrompt ?? "", storefrontSelected, exclusions)
    ? { ...proposedBrief, domainProfile: undefined } : proposedBrief;
  // Follow-ups render compact unless the user actually asked for a redesign
  // (BuildSpec `changeScope === "redesign"` or explicit `clear-redesign`
  // intent). Previously `contextPolicy: "heavy"` also forced the full
  // (non-compact) path, but `heavy` triggers on capability weight (e.g.
  // needs3D) even for small edits on an existing 3D site — the previous
  // project files already carry the variant/toolkit/route detail, so
  // re-expanding those blocks wastes ~8-10k chars per repair/follow-up.
  //
  // Required blocks (Brief-Locked Design Values, Generation Stage, File
  // Surface Budget, Route Plan, Dossier Files To Emit Verbatim, …) survive
  // compact rendering because their `required: true` priority comes from
  // rubric-matching in `system-prompt/budget.ts`, independently of the
  // contextPolicy/heavy signal.
  const compactFollowUpContext =
    isFollowUp &&
    Boolean(buildSpec) &&
    buildSpec?.changeScope !== "redesign" &&
    followUpIntent !== "clear-redesign" && !options.redesigningVariant;
  const styleKeywords = strList(brief?.visualDirection?.styleKeywords);
  const toneKeywords = strList(brief?.toneAndVoice);

  // Variant resolution: production callers (orchestrate) always pass
  // `resolvedVariant`. The fallback below exists for legacy callers
  // (`buildSystemPrompt` from eval/runner). Keep its inputs aligned with
  // `orchestrate.resolveScaffoldVariant` so the fallback picks the same
  // variant as orchestrate would — otherwise `variantId` logged downstream
  // can drift from what shaped the prompt. Prefer the raw user prompt
  // (canonical orchestrate input); fall back to brief-derived text only
  // when no userPrompt is available.
  const fallbackVariantPrompt =
    str(userPrompt) ||
    [
      str(brief?.oneSentencePitch),
      str(brief?.tagline),
      strList(brief?.mustHave).join(" "),
      toneKeywords.join(" "),
      styleKeywords.join(" "),
    ]
      .filter(Boolean)
      .join(" ")
      .trim() ||
    resolveBuildIntentRules(
      intent,
      buildSpec?.stage === "integrations" ? "integrations" : "design",
    ).join(" ");
  // resolvedVariant is the embedding-driven pick from resolveOrchestrationBase
  // (orchestrate.ts → pickScaffoldVariantAsync). The keyword fallback below
  // only runs when buildDynamicContext is called outside the standard
  // orchestrate flow (e.g. legacy tests, snapshot rendering) — keeping it
  // sync avoids forcing this whole function async.
  const selectedVariant = resolvedVariant !== undefined ? resolvedVariant :
    options.importedRepoMode ? null :
    pickScaffoldVariant({
      prompt: fallbackVariantPrompt,
      // Legacy/snapshot fallback has no canonical raw request. Preserve its
      // keyword pick, but never promote brief/wrapped text to an explicit pin.
      rawPrompt: "",
      scaffoldId: resolvedScaffold?.id ?? buildSpec?.scaffoldId ?? null,
      styleKeywords,
      toneKeywords,
      generationMode,
      sessionSeed,
    });

  const effectiveVariant = selectedVariant && (!isFollowUp ||
    followUpIntent === "clear-redesign" || options.redesigningVariant)
    ? projectInitVariant(selectedVariant, options)
    : selectedVariant;

  const parts: string[] = [];
  parts.push(...renderGenerationModeBlock(isFollowUp));
  parts.push(
    ...renderImportedRepoBlock(options.importedRepoMode, options.importedRepoContractContext),
  );
  parts.push(...renderCustomInstructionsBlock(customInstructions));
  parts.push(
    ...renderF2ContractBlock(buildSpec, options.mutedCapabilities, options.builtSdkModules),
  );
  parts.push(...renderBuildIntentBlock(intent, buildSpec));
  parts.push(...renderGenerationProfileBlock(buildSpec));
  parts.push(
    ...renderFileSurfaceBudgetBlock({
      buildSpec,
      routeCount: routePlan?.routes?.length ?? 1,
      scaffoldId: resolvedScaffold?.id ?? null,
      ...(options.campaignFirstBuild && !isFollowUp && { campaignFirstBuild: true }),
    }),
  );
  if (options.variantChangeRequested) {
    parts.push(
      "- Apply the selected variant across the existing site's visual design. Preserve its content, facts, functionality and routes unless the user separately asks to change them.",
    );
  }
  if (options.variantChangedAfterBrief && !buildSpec?.designPlan?.composition) {
    parts.push(
      "- Use the final scaffold variant for composition and layout. Carry over the brief's customer requirements, palette and typography. Adapt its motif and styling to the final variant.",
    );
  }
  parts.push(
    ...renderBriefLockedDesignValuesBlock({
      brief,
      themeOverride,
      ...(buildSpec?.designPlan && {
        paletteSuggested: !hasRawPaletteDirection(options.userPrompt ?? "") &&
          !buildSpec.designPlan.sectionDecisions.some(({ aspect }) => aspect === "palette"),
        typographySuggested: !hasRawTypographyDirection(options.userPrompt ?? "") &&
          !buildSpec.designPlan.sectionDecisions.some(({ aspect }) => aspect === "typography"),
      }),
    }),
  );
  // Placed immediately before the variant block it supersedes. Deliberately not
  // gated on `compactFollowUpContext`: the caller already decides that this is
  // init-only (see `finalize-prompts.ts`), so an empty value here means "no
  // palette", not "compact mode dropped it".
  parts.push(
    ...renderLockedColorPaletteBlock(options.lockedColorPalette, options.lockedColorPaletteLabel, {
      hasLook: Boolean(options.designLook),
    }),
  );
  parts.push(
    ...renderLockedLookBlock(
      options.designLook,
      options.designLook && !customerDirectedTypography(options) ? options.designLook.fonts : null,
    ),
  );
  parts.push(
    ...renderScaffoldVariantBlock(effectiveVariant, {
      compact: compactFollowUpContext,
    }),
  );
  if (!compactFollowUpContext) {
    parts.push(...renderVariantTemplateInspirationBlock(options.variantTemplateInspiration));
  }
  parts.push(...renderDesignPriorityBlock());

  // ── Import Rules & Known Pitfalls live in config/prompt-core/01-behavioral-contract.md
  // (static core, cached per process — no longer eats dynamic context token budget)

  parts.push(...renderScaffoldContextBlock(scaffoldContext));
  if (!compactFollowUpContext) {
    parts.push(...renderScaffoldResearchBlock(resolvedScaffold));
  }
  parts.push(
    ...renderToolkitBlock({
      resolvedScaffold,
      capabilityHints,
      compact: compactFollowUpContext,
    }),
  );
  parts.push(
    ...renderDossierBlocks(options.dossierSelection, {
      generationMode,
      requestedCapabilityTiers: options.dossierPromptContext?.requestedCapabilityTiers ?? null,
      previousFilePaths: options.dossierPromptContext?.previousFilePaths ?? null,
      // Leverans 4: the customer's own confirmed choices get a mount line.
      confirmedDossierIds: buildSpec?.initBuildChoices?.dossierIds ?? null,
    }),
  );
  // Plan 11 / open-question #12: when the follow-up was classified as
  // `capability-modify` the dossier branch above is intentionally
  // empty (upstream suppresses `requestedDossierCapabilities`). Restore
  // a directional signal to the LLM so it knows to mutate the existing
  // scene file rather than fall back to a generic dossier-less render.
  parts.push(...renderCapabilityModifyHintBlock(options.capabilityModifyHint));
  parts.push(
    ...renderRoutePlanBlock({
      routePlan,
      buildSpec,
      isFollowUp,
      compactMode: compactFollowUpContext,
      chatId,
      userPrompt,
      resolvedScaffold,
      ragContext,
    }),
  );
  // Follow-up route-drift guard: existing `app/**/page.tsx` routes rendered
  // as an explicit no-duplicate / no-unrequested-pages contract, right after
  // the route plan so the model reads "planned paths" and "already existing
  // pages" together. Init renders nothing (no previous version).
  parts.push(
    ...renderExistingRoutePagesBlock({
      isFollowUp,
      previousFilePaths: options.previousFilePaths ?? null,
    }),
  );
  parts.push(...renderScaffoldProtectedPathsBlock());
  parts.push(...renderHydrationDeterminismBlock());
  // E4 (OMTAG fas 2·C) — deterministic shadcn imports checklist. Placed
  // right after the route plan so the LLM has scaffold + route context
  // in mind when it reads which components are about to be in play.
  // Reduces safe autofix churn from forgotten imports of components the model
  // demonstrably knows how to use.
  parts.push(
    ...renderRequiredImportsChecklistBlock({
      routePlan,
      capabilityHints,
      compactMode: compactFollowUpContext,
    }),
  );
  parts.push(...renderAppRouterModuleContractBlock());
  if (!compactFollowUpContext) {
    parts.push(...renderLucideIconsReminderBlock());
  }
  parts.push(
    ...renderTier3IntegrationBlock({
      buildSpec,
      preGenerationContracts,
      tier3BuildSpec,
      approvedProviders: tier3ApprovedProviders,
    }),
  );
  // F3-gated: pre-generation contracts (integrations/env/placeholder policy)
  // must not render in F2, where `renderF2ContractBlock` forbids that wiring.
  // SM-005: one integration authority per F3 round. File-derived spec is the
  // base; a non-empty current-round approval is also stronger than prompt
  // contracts. Rendering `## Pre-Generation Contracts` beside either can
  // reintroduce speculative providers the stronger source did not approve.
  const hasFileDerivedTier3 = (tier3BuildSpec?.requirements.length ?? 0) > 0;
  const hasApprovedProviders = (tier3ApprovedProviders?.length ?? 0) > 0;
  if (!hasFileDerivedTier3 && !hasApprovedProviders) {
    parts.push(...renderPreGenerationContractsBlock(preGenerationContracts, buildSpec));
  }
  parts.push(...renderBriefBlocks(brief));
  // Owner-verified hours/contact. After the brief so brand copy is already set,
  // before visual identity so the module contract is read before layout work.
  // Skipped for verbatim imported repos: their layout and `@/*` alias are the
  // repo's own, so `lib/business-facts.ts` + `@/lib/business-facts` may not resolve.
  if (!options.importedRepoMode) {
    parts.push(
      ...renderBusinessFactsBlock(options.businessFacts, {
        previousFilePaths: options.previousFilePaths,
      }),
    );
  }
  parts.push(...renderVisualIdentityBlock({ themeOverride, brief, designThemePreset }));
  parts.push(...renderDesignReferencesBlock(designReferences));
  parts.push(
    ...renderGuidanceBlocks({
      excludedCapabilities: exclusions,
      storefrontSelected,
      firstBuild: !isFollowUp,
      userPrompt,
      intent,
      brief,
      themeOverride,
      toneKeywords,
      styleKeywords,
    }),
  );
  parts.push(...renderImageryBlock({ brief, styleKeywords }));
  parts.push(...renderMediaCatalogBlock(mediaCatalog));
  const renderedRecipes = uiRecipes?.slice(0, MAX_UI_RECIPES_PER_GENERATION) ?? [];
  const recipeGroups = options.canBrowseUiRecipes
    ? [[
        "## UI Recipes",
        "For a new or redesigned section, compare real catalog alternatives with browseUiRecipes where appropriate. " +
          "Choose the layout by reasoning about what the visitor needs to do, the available content and mobile use. " +
          "Read the source of your chosen IDs with readUiRecipeSource. Build an original section if it fits better. " +
          "Respect each section’s visitor task, contactForm and media constraints. Use only confirmed customer details and capabilities.",
        "",
      ]]
    : renderUiRecipeGroups(renderedRecipes);
  parts.push(...recipeGroups.flat());
  parts.push(...renderSeoBlock(brief));

  // User prompt text is carried by the **user** message in the chat/completions
  // request — do not duplicate it here as a second "original request" block.

  const contextBlocks = splitContextIntoBudgetBlocks(parts);
  const recipeBlock = contextBlocks.find((block) => block.key === "ui_recipes");
  if (recipeBlock) {
    const alternatives: string[] = [];
    for (let groupCount = recipeGroups.length - 1; groupCount > 1; groupCount--) {
      alternatives.push(recipeGroups.slice(0, groupCount).flat().join("\n").trim());
    }
    recipeBlock.alternatives = alternatives;
  }
  const budgetTokens = Math.max(
    900,
    buildSpec?.tokenBudgets.systemContextTokens ?? DEFAULT_DYNAMIC_CONTEXT_BUDGET_TOKENS,
  );
  const budgeted = buildBudgetedSystemPrompt({
    staticCore: "",
    separator: "",
    dynamicBlocks: contextBlocks,
    dynamicBudgetTokens: budgetTokens,
  });
  const context = budgeted.dynamicContext;
  const keptKeys = new Set(budgeted.keptKeys);
  const omittedRecipes = budgeted.keptAlternativeIndexes.get("ui_recipes") ?? 0;
  const blockTrace = contextBlocks.map((block) => ({
    key: block.key,
    title: block.title,
    priority: block.priority,
    required: Boolean(block.required),
    chars: block.text.length,
    estimatedTokens: block.estimatedTokens,
    kept: keptKeys.has(block.key),
  }));

  if (budgeted.droppedKeys.length > 0 || budgeted.truncatedKeys.length > 0) {
    try {
      debugLog("engine", "Dynamic context pruned to token budget", {
        budgetTokens,
        usedTokens: budgeted.usedTokens,
        droppedBlocks: budgeted.droppedKeys,
        truncatedBlocks: budgeted.truncatedKeys,
        keptBlocks: budgeted.keptKeys,
      });
    } catch {
      // Some isolated tests mock "@/lib/utils/debug" without debugLog.
    }
  }

  return {
    context,
    pruning: {
      budgetTokens: budgeted.budgetTokens,
      usedTokens: budgeted.usedTokens,
      droppedBlockKeys: budgeted.droppedKeys,
      keptBlockKeys: budgeted.keptKeys,
      truncatedBlockKeys: budgeted.truncatedKeys,
    },
    blocks: blockTrace,
    variantId: effectiveVariant?.id ?? null,
    reachedUiRecipeNames: keptKeys.has("ui_recipes")
      ? renderedRecipes.slice(0, renderedRecipes.length - omittedRecipes).map(({ name }) => name)
      : [],
  };
}
