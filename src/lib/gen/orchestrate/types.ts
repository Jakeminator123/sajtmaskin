/**
 * Public orchestration types — moved verbatim from `src/lib/gen/orchestrate.ts`
 * (structural split, no behavior change).
 */
import type { CustomerIntent } from "@/lib/builder/customer-intent";
import type { BuildIntent, BuildMethod } from "@/lib/builder/build-intent";
import type { PromptStrategyMeta } from "@/lib/builder/prompt-orchestration";
import type { ThemeColors } from "@/lib/builder/theme-presets";
import type { CapabilitySpecificityTier } from "@/lib/builder/follow-up-capability-detection";
import type { Tier3BuildSpec } from "@/lib/integrations/tier3-build-spec";
import type { LookFontPair } from "@/lib/builder/design-looks";
import type { ScaffoldManifest } from "../scaffolds/types";
import type { ScaffoldSelectionMeta } from "../scaffolds";
import type {
  DesignReferenceAsset,
  DynamicContextBlockTrace,
  DynamicContextPruning,
  MediaCatalogItem,
} from "../system-prompt";
import type { InferredCapabilities } from "../capability-inference";
import type { RoutePlan } from "../route-plan";
import type { SuggestedPage } from "../route-plan/route-plan-types";
import type { PreGenerationContractContext } from "../contract/pre-generation-contracts";
import type { OrchestrationContract } from "../orchestration-contract";
import type { BuildSpec, BuildSpecComplexityHint, BuildSpecQualityTarget } from "../build-spec";
import type { RecipeDiscoveryPolicy } from "../data/ui-recipe-discovery";
import type { ShadcnUiRecipe } from "../data/shadcn-ui-recipes";
import type { DossierSelectionResult } from "../dossiers";
import type { FollowUpContract } from "../orchestration-snapshot";
import type { RequestKindClass } from "../request-kind";
import type { FollowUpIntentMode } from "../follow-up-intent-types";
import type { RequestAttachment } from "../request-metadata";
import type { GenerationSource } from "../generation-input-package";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";
import type { ImportedRepoContractContext } from "@/lib/templates/imported-repo-contract";
import type { CodeFile } from "../parser";
import type { DossierIntegrationDecision } from "../contract/provider-compatibility";

import type { InitBuildChoicesMeta } from "@/lib/builder/init-build-choices";

/**
 * Why the interpretation fell to the safe default (plan 2026-12-08 §5.6):
 * the call hit its time limit, failed, or answered something unreadable.
 */
export type InterpretationFailure = "timeout" | "error" | "unparsed";

export interface OrchestrationInput {
  /** Verified hero-only correction for one existing version; never inherited from the snapshot. */
  confirmedHeroCorrection?: InitBuildChoicesMeta["heroChoice"];
  /** Explicit init selections retained separately from the inferred result. */
  initBuildChoices?: InitBuildChoicesMeta;
  prompt: string;
  /** Original customer wording, before any assistant or file-context rewrite. */
  originalCustomerPrompt?: string;
  /** Current order, grounded against originalCustomerPrompt by the server. */
  customerIntent?: CustomerIntent | null;
  /**
   * B3 (owner decision 2026-12-08): capability ids Alina chose from the
   * catalog in `start_build`. Validated against the catalog and treated like
   * requested capabilities: the interpretation's exclusions, literal
   * exclusions, F2 mute and the 3D grounding still apply (`resolve-base.ts`).
   */
  agentCapabilityIds?: string[];
  /**
   * Raw model interpretation before grounding (schema v2) and where it came
   * from. Set only when matching.capabilityDetection is not `keyword`; read
   * by the shadow diff and, in `interpretation`, by the decision in
   * `resolve-base.ts` (validated there). Never persisted or rendered.
   */
  interpretationCandidate?: {
    value: unknown;
    source: import("./interpretation-shadow").InterpretationSource;
    /**
     * Why the turn's interpretation call gave no answer (`interpretation`
     * only). Kept next to an earlier candidate, which it never replaces; the
     * value is `null` when there was none.
     */
    failure?: InterpretationFailure;
  };
  /**
   * PR-4: this turn keeps today's capability path even when
   * matching.capabilityDetection is `interpretation`. Set for every turn that
   * skips the customer interpretation on purpose (`skipsCustomerInterpretation`:
   * approved plan, plan continuation, preserved payload, hero, Byggblock, and a
   * site analysis while matching.auditCapabilities is `keyword` or `shadow`);
   * the safe default is only for an interpretation that failed.
   */
  interpretationExempt?: boolean;
  /**
   * L3 K: only the customer's confirmed clicks count, in every matching mode
   * and before `interpretationExempt`. The turn runs the safe default (§5.6)
   * without its fallback card: vocabulary hits, the brief's or the intent's
   * claims, Alina's catalog ids and provider words add no dossier; the
   * integration contracts read the decision (as `integrationContracts =
   * interpretation`), never the brief's prose; the customer order keeps no
   * requests or references. Exclusions (`init-exclusions.ts`) and the
   * customer's own "no" still apply. A Byggblock marker
   * (`byggblocket … (id: x)`) in the text still counts as a click: keeping it
   * out of the prompt is the caller's job.
   */
  confirmedChoicesOnly?: true;
  /**
   * Capabilities a site analysis found (`auditCapabilities = interpretation`).
   * The decision turns them into suggestions only, never a selection (D6).
   */
  interpretationSuggestions?: readonly string[];
  priorDesignPlan?: import("@/lib/builder/design-plan").DesignPlan | null;
  /**
   * User's original message before any wrapping/optimization. Used downstream
   * by `inferScaffoldRetrySuggestion` to avoid P26-poisoning where wrapped
   * prompts confuse scaffold-suggestion regex.
   */
  rawPrompt?: string;
  /** Optional prompt used specifically for route-planning inference (defaults to `prompt`). */
  routePlanPrompt?: string;
  /** Optional prompt used for BuildSpec classification (defaults to `prompt`). */
  buildSpecPrompt?: string;
  /**
   * Optional prompt used for pre-generation contract inference (defaults to `prompt`).
   * QW-1: stream callers should pass the *raw* user message here, not the
   * file-context-wrapped optimizedMessage — wrapped prompts contain previous
   * file content that drowns out the user's actual intent and biases contract
   * inference toward whatever libraries the previous files imported.
   */
  contractsPrompt?: string;
  /**
   * Optional prompt used for capability inference (defaults to `prompt`).
   * QW-1 follow-up: capability inference (`needsAuth`, `needsEcommerce`, …)
   * is keyword-based and triggers on terms like "login", "cart", "checkout"
   * found anywhere in the input string. When the wrapped follow-up prompt
   * carries previous file content (e.g. `LoginForm.tsx`), capabilities get
   * stuck on "auth" even when the user only asked to change a color.
   *
   * Stream callers should pass the *raw* user message so capability-driven
   * scaffold boosts, capabilityHints text, prompt-driven shadcn refs and
   * dossier pick query reflect actual intent — not stale file context.
   */
  capabilitiesPrompt?: string;
  /**
   * Optional prompt used for scaffold matching (embedding + keyword) and
   * `expandQuery`-based semantic search (defaults to `prompt`). P26: when
   * stream callers pass `optimizedMessage` (~30k chars with wrapped file
   * context) here, the embedding API rejects with `400 max 8192 tokens`
   * and the keyword fallback finds APP_KEYWORDS in the file dump — flipping
   * `landing-page` to `app-shell` on a follow-up that just asked to change
   * a color/image. Stream callers must pass the *raw* user message so the
   * matcher sees the actual intent, not the file context blob.
   */
  scaffoldMatchPrompt?: string;
  buildIntent: BuildIntent;
  /** Existing entry-method precedence must survive the final intent/scaffold clamp. */
  buildMethod?: BuildMethod | null;
  scaffoldMode?: "auto" | "manual" | "off";
  scaffoldId?: string | null;
  /**
   * Byggval (init controls): structured page-count hint (1–20). Takes
   * precedence over `detectExplicitPageCount(prompt)` in `buildRoutePlan`.
   * Init and first codegen after plan/contract (no follow-up base). Normal
   * follow-ups leave it unset — route freeze owns page structure.
   */
  pageCountHint?: number | null;
  /**
   * The website first build's page count when the customer chose none
   * (`buildRoutePlan`). Unset: `DEFAULT_FIRST_BUILD_PAGE_COUNT`. `null`: no
   * default, as for a site analysis, whose site already has its pages.
   */
  firstBuildPageCount?: number | null;
  /**
   * The parts the customer chose (the mail link's plan) as page suggestions,
   * so every chosen part that is not a page of the first build is saved.
   */
  pageTopics?: SuggestedPage[] | null;
  /**
   * Byggval (init controls): structured style keywords merged with the
   * brief-derived keywords in scaffold-variant matching. Init / first
   * codegen after plan-contract only.
   */
  styleKeywordsHint?: string[];
  /**
   * Byggval (init controls): the user picked Hemsida/App themselves, so
   * `buildIntent` is a decision rather than an inherited default. Suppresses the
   * website→app promotion in `resolveBuildIntentPromotion`.
   */
  buildIntentExplicit?: boolean;
  /**
   * Byggval (init controls): structured tone keywords, merged with the brief's
   * `toneAndVoice` in scaffold-variant matching. Init / first codegen after
   * plan-contract only.
   */
  toneKeywordsHint?: string[];
  /**
   * Byggval (init controls): the raw style choice. On init (and first codegen
   * after plan/contract) it resolves to a concrete variant id and PINS it, so
   * the choice cannot lose the scorer's keyword contest against the user's own
   * prompt wording. Follow-ups with a base keep the frozen variant.
   */
  styleChoiceHint?: string | null;
  /**
   * Byggval (init controls): ljust/mörkt. Selects which palette a color cluster
   * resolves to. Absent once a follow-up base exists, where the frozen
   * variant's own `colorMode` stands in.
   */
  colorModeHint?: "light" | "dark" | null;
  /**
   * Byggval (init controls): structured complexity choice, forwarded to
   * `deriveBuildSpec` (`complex` → premium-golv + heavy context-bias,
   * `simple` → lättare context-bias, `medium` → no-op). Init / first codegen
   * after plan-contract only.
   */
  complexityHint?: BuildSpecComplexityHint | null;
  brief?: Record<string, unknown> | null;
  themeColors?: ThemeColors | null;
  imageGenerations?: boolean;
  designThemePreset?: string | null;
  designReferences?: DesignReferenceAsset[];
  /**
   * User-turn attachments for this generation. Video files can select the
   * native video dossier. Finalize uses them for variant image budget checks.
   * The send path owns attaching media to the model request.
   */
  requestAttachments?: RequestAttachment[];
  /**
   * The campaign's first build where the draft leads the look
   * (`campaignDraftLeads` in `campaign-first-build.ts`). The catalog template is
   * still chosen and its code excerpts give structure and depth, but the draft's
   * picture is the only visual reference: no template still image and no
   * `global-styles` excerpt (`subordinateTemplateToCampaignDraft`).
   */
  campaignDraftLeads?: boolean;
  /**
   * The campaign's first build, whatever the style (SKISSGOLV, ägarbeslut
   * 2026-12-10). Init only: the start page carries the draft's sections and
   * more, each in a component of its own, so the file surface budget is the
   * campaign's own (`renderFileSurfaceBudgetBlock`). Every other build keeps
   * its surface. The cube's «Boka …» is a booking request here, so the hosted
   * scheduler needs an explicit provider order (dokument 05 §3B, `resolve-base.ts`).
   */
  campaignFirstBuild?: boolean;
  /**
   * The campaign's first build when the draft has photographs (FOTO). Init
   * only: the draft's photo files go into the version and its hero photograph
   * is the opening's bound source, so the design plan names it in place of
   * the graphic fallback and the opening gets no AI photo slot.
   */
  campaignDraftPhotos?: boolean;
  /**
   * Optional alias catalog for `## Media Catalog`. Callers that already
   * compressed uploads/URLs into aliases pass them here so the receipt
   * matches the prompt. Empty/omitted is the normal path today.
   */
  mediaCatalog?: MediaCatalogItem[];
  /** Optional persisted scaffold id from a previous turn in the same chat */
  persistedScaffoldId?: string | null;
  /** User-supplied custom instructions from the builder UI */
  customInstructions?: string;
  /**
   * Företagsuppgifter (`project_data.meta.business`) loaded by the stream
   * caller via `loadBusinessFactsForProject`. Forwarded unchanged to the
   * dynamic context; `null`/omitted renders no block.
   */
  businessFacts?: BusinessFactsPersisted | null;
  /**
   * `init` = first generation (Deep Brief, full scaffold selection).
   * `followUp` = editing/refining an existing generation.
   * Default: inferred from persistedScaffoldId presence.
   */
  generationMode?: "init" | "followUp";
  /**
   * When true, do not lock scaffold selection to `persistedScaffoldId` — re-run auto/manual
   * resolution (e.g. clear-redesign follow-ups where the chat scaffold may be stale).
   */
  ignorePersistedScaffoldForMatch?: boolean;
  /**
   * When false, auto scaffold selection uses keyword matching only (no embedding API).
   * Default true. Used by CLI trace tools; production callers omit this.
   */
  embeddingScaffoldMatch?: boolean;
  /** Optional prompt strategy metadata from builder orchestration. */
  promptStrategyMeta?: Pick<PromptStrategyMeta, "strategy" | "promptType"> &
    Partial<Pick<PromptStrategyMeta, "complexityScore">>;
  /** Existing App Router paths from previous version files (follow-up route freeze/clamp). */
  existingRoutePaths?: string[];
  /** Route paths whose existing content is a deferred shell page (auto-detected from file content). */
  existingShellRoutePaths?: string[];
  /**
   * All file paths present in the previous version (follow-up / auto-repair).
   * Used by the dossier renderer to suppress redundant verbatim blocks for
   * files that already exist in `## Current Project Files`. Optional — an
   * empty/undefined value falls back to the legacy "always emit verbatim"
   * behavior, so init callers that don't carry this signal stay unaffected.
   */
  previousFilePaths?: string[];
  /** Exact prior files used for provider evidence and occupied-path checks. */
  previousFiles?: readonly CodeFile[];
  /** Optional pre-inferred capabilities so callers can reuse the same deterministic pass. */
  capabilities?: InferredCapabilities;
  /** Per-session seed (e.g. chatId) to vary scaffold variant selection across sessions with identical prompts. */
  sessionSeed?: string;
  /** Accepted follow-up variant reused from orchestration_snapshot.variantId to prevent drift. */
  persistedVariantId?: string | null;
  /** Preliminary init pre-match. Unlike persistedVariantId, this is not an accepted follow-up lock. */
  variantHintId?: string | null;
  /** Compatible options offered to the generation's Deep Brief design pass. */
  variantBriefCandidateIds?: string[];
  /**
   * True when this is the first real code generation in a chat that already has a
   * persistedScaffoldId (e.g. after a contract gate turn). Allows init-only features
   * like template guidance to activate even though generationMode resolves to "followUp".
   */
  isFirstCodeGeneration?: boolean;
  /**
   * F2/F3 lifecycle stage. `"integrations"` triggers F3:
   * `BuildSpec.stageOverride: "integrations"` and the dynamic
   * context block `## Tier-3 Integration Build Plan` is rendered.
   * Defaults to `"design"` (F2) when unset.
   */
  lifecycleStage?: "design" | "integrations";
  /** File-derived parent-version build plan used by the F3 system prompt. */
  tier3BuildSpec?: Tier3BuildSpec | null;
  /**
   * P22: optional chatId — propagated to inheritance helpers + variant lock
   * so per-chat decisions can be made deterministically. Stays optional so
   * existing callers compile unchanged.
   */
  chatId?: string | null;
  /**
   * P22: previously accepted version's `qualityTarget` (from
   * `orchestration_snapshot.buildSpec`). Lets follow-up runs reuse the
   * same target instead of re-running `quality_target_promoted_for_multipage`.
   */
  priorQualityTarget?: BuildSpecQualityTarget | null;
  /**
   * P22: previously persisted follow-up intent for this chat. Used by
   * the variant-lock helper — `clear-redesign` allows fresh matching,
   * everything else reuses the prior variant. Plan 06 added
   * `capability-add` for follow-ups that name a dossier capability.
   */
  followUpIntent?: FollowUpIntentMode;
  /**
   * Plan 06 (2026-04-24): explicit dossier capability ids the caller
   * detected on the follow-up text (via `detectFollowUpCapabilities`).
   * Merged into the brief-derived + inferred-capability bridge before
   * `selectDossiersForRequest` runs, so follow-ups that name a capability
   * (3D, contact-form, payments, …) actually inject a dossier even when
   * the snapshot-hydrated brief and the keyword-based `inferCapabilities`
   * pass both miss the signal.
   */
  requestedDossierCapabilities?: string[];
  /**
   * Provider identity hints from an APPROVED F3 integration proposal
   * (e.g. `["mongodb"]`, from the consumed continuation marker). The raw
   * approval reply ("Godkänn"/"bygg integrationer") carries no provider
   * keyword, so sibling selection under a shared capability (`database` →
   * postgres-drizzle | mongodb-atlas | neon-postgres) would otherwise fall
   * back to the capability default and silently swap the approved provider
   * (Codex P1 on PR #445). Appended to the dossier-selection promptText
   * surface only — never used for capability detection/filtering.
   */
  dossierProviderHints?: string[];
  /**
   * Plan 06: per-capability specificity tier (`generic` / `specific` /
   * `beyond-dossier`) computed by `detectFollowUpCapabilities`. Surfaced
   * back on `OrchestrationBase.requestedCapabilityTiers` so Plan 07 (3D
   * capability paths) knows whether to render the dossier verbatim, layer
   * custom code on top, or treat the dossier as a base for a fully custom
   * scene. Plan 06 itself does NOT mutate package.json, scaffold-files or
   * dossier-internals based on tier — that is plan 07 territory.
   */
  requestedCapabilityTiers?: Record<string, CapabilitySpecificityTier>;
  /**
   * Plan 11 / open-question #12: signal that the caller classified this
   * follow-up as `capability-modify` (the user named a dossier
   * capability AND referenced an existing on-page element such as
   * "pricken" / "den 3D-grejen"). When set, the dossier-shell branch is
   * suppressed and `buildDynamicContext` renders an explicit "modify
   * existing capability files" hint instead, so the LLM mutates the
   * working scene file rather than re-injecting a placeholder shell on
   * top of it.
   */
  capabilityModifyHint?: {
    capabilityIds: string[];
    references: string[];
  } | null;
  /**
   * Project locale forwarded to {@link buildRoutePlan} for locale-alternate
   * route dedupe. When omitted, we read `brief.locale` (forward-compatible
   * with future brief schema additions) and finally fall back to "sv" — the
   * value every Sajtmaskin scaffold currently emits via `<html lang="sv">`.
   * Pass an explicit value (e.g. "en") to keep the English route variants
   * (`/contact`, `/blog`, …) instead.
   */
  locale?: string;
  /**
   * Concrete own-engine model ID that will consume this generation
   * (e.g. `"gpt-5.4"`, `"claude-opus-4.8"`). When provided we look up
   * the model's input context window via `getModelContextWindowTokens()`
   * and pass it to `deriveBuildSpec()` so token budgets scale up to ~3×
   * for 1M-window models. Omit to use legacy 200k-baseline budgets.
   */
  engineModelId?: string | null;
  /**
   * P32: follow-up request taxonomy (regex). Telemetry only until later phases
   * branch the pipeline; does not change {@link deriveBuildSpec} yet.
   */
  requestKind?: RequestKindClass | null;
  /**
   * OMTAG Fas 2·A / E2: number of previously-persisted files resolved for
   * this chat's follow-up base version. Optional so legacy callers compile
   * unchanged. When present, feeds {@link deriveFollowUpStateFromInputs}
   * alongside `persistedScaffoldId` to resolve `generationMode` consistently
   * with `finalize-merge.ts` (the P26 edge case
   * `persistedScaffoldId !== null && previousFilesCount === 0` used to split
   * the two call-sites).
   */
  previousFilesCount?: number;
  /**
   * Område 5 / 5-1: consolidated inherited/frozen follow-up signals
   * ({@link FollowUpContract}). 5-3 makes orchestrate read this as the *active*
   * source to enforce the scaffold/variant/route freeze on neutral follow-ups
   * (clamp on drift; clear-redesign exempt). Later activities (5-4..5-7) extend
   * the validation to other surfaces.
   */
  followUpContract?: FollowUpContract;
  /**
   * Env keys the CURRENT PROJECT has stored a real value for (resolved by the
   * stream caller from `getStoredProjectEnvVarMap`). Threaded into
   * `selectDossiersForRequest` so the hard-dossier `configured` prompt signal
   * reflects the project's env instead of the platform `process.env`. Omit
   * (legacy) → deprecated `process.env` fallback. Prompt-only; no gate impact.
   */
  configuredEnvKeys?: ReadonlySet<string>;
  /**
   * True when the chat started from a verbatim repo import (v0-template from
   * Blob, or ZIP/GitHub import) — detected via `edit_kind="imported_repo"` on
   * the chat's version history (`chatHasImportedRepoVersion`). In this mode
   * the project does NOT follow the own-engine scaffold contract, so
   * orchestration must not force one onto it:
   *
   *  - scaffold resolution is disabled (treated as `scaffoldMode: "off"`),
   *    including any persisted/contract scaffold id (which older buggy
   *    follow-ups may have pinned onto imported chats);
   *  - the system prompt renders an "Imported Template Project" contract
   *    block instead of scaffold/variant context.
   *
   * Finalize (`runFinalizePreflight`) reads the same signal independently to
   * skip scaffold assembly + baseline dependency force-pins.
   */
  importedRepoMode?: boolean;
  /**
   * Compact structural map for a verbatim repo import. `baseline` describes
   * the exact imported revision; `current` is re-derived from the follow-up's
   * selected parent files. It is prompt context only and never activates the
   * normal scaffold/project merge path.
   */
  importedRepoContractContext?: ImportedRepoContractContext;
}

export interface OrchestrationBase {
  customerIntent?: CustomerIntent | null;
  /**
   * PR-4 (plan 2026-12-08 §5.5): what the validated interpretation decided
   * when matching.capabilityDetection is `interpretation`; `source: "fallback"`
   * is the safe default (§5.6). Absent in `keyword` and `shadow`. Carries
   * catalog ids only, never customer text.
   */
  interpretationDecision?: import("./interpretation").ValidatedInterpretation;
  /**
   * Plan 2026-12-08 §5.6, D2: set only when `interpretationDecision` is the
   * safe default. The turn summary tells the customer (a card in the chat) and
   * the build's telemetry keeps the reason (`/admin/grundval`).
   */
  interpretationFallback?: { reason: InterpretationFailure };
  resolvedScaffold: ScaffoldManifest | null;
  scaffoldSelection?: ScaffoldSelectionMeta;
  orchestrationContract: OrchestrationContract;
  scaffoldContext: string | undefined;
  capabilityHints: string | undefined;
  routePlan: RoutePlan;
  preGenerationContracts: PreGenerationContractContext;
  capabilities: InferredCapabilities;
  /** Deep Brief with explicitly removed capabilities subtracted. */
  effectiveBrief?: Record<string, unknown> | null;
  buildSpec: BuildSpec;
  serializeMode: "inspirational" | "structural" | null;
  uiRecipes: ShadcnUiRecipe[];
  /** Authorizes the generator to inspect the available registry within this build. */
  uiRecipeDiscovery?: RecipeDiscoveryPolicy;
  /**
   * Exact capability ids passed into `selectDossiersForRequest` after brief +
   * inferred + caller merge and F2/F3 filtering. Used by finalize/autofix
   * legacy fallbacks; selected dossiers are a subset of this list.
   */
  dossierRequestedCapabilities: string[];
  /** Explicit instruction selections for this version's Byggblock record. */
  instructionDossierIds?: string[];
  /**
   * Integration capabilities the prompt asked for that the F2 mute removed
   * from this round (`filterDossierCapabilitiesForPromptWithMutes`). Empty in
   * F3. Consumed by the F2 contract block (counter-instruction: render the
   * surface, never the route) and surfaced to the user as
   * the shared `planned` wording (`describeDossierStatus`) instead of
   * disappearing silently.
   */
  mutedCapabilities?: string[];
  /**
   * Exact provider-specific dossiers deferred by the F2 mute. Unlike
   * `mutedCapabilities`, this preserves sibling identity (`mongodb-atlas`
   * versus the `database` default) until the explicit F3 build.
   */
  mutedDossierIds?: string[];
  /**
   * Dossier capabilities with real FILE EVIDENCE in the base version
   * (`resolveCapabilitiesPresentInVersion` over `previousFilePaths`) — the
   * same presence primitive the Byggblock panel reads. Lets status surfaces
   * separate "a contract proposed it" from "a file delivers it".
   */
  fileEvidenceCapabilities?: string[];
  /** Explicit integration capabilities removed by this follow-up. */
  removedCapabilities?: string[];
  /**
   * Explicit integration capabilities re-activated by this follow-up ("lägg
   * tillbaka Stripe"). Threaded to the persisted snapshot so it — and only it —
   * clears a durable removal tombstone; the derived floor never does.
   */
  readdedCapabilities?: string[];
  /** File-evidenced dossier ids whose owned files must be deleted at merge. */
  removedDossierIds?: string[];
  /** Durable F3 approvals after explicit-removal subtraction. */
  f3ApprovedCapabilities?: string[];
  /** Durable F3 provider approvals after explicit-removal subtraction. */
  f3ApprovedProviders?: string[];
  /** Selected dossiers when FEATURES.useDossierPipeline is on, else null/undefined. Optional to keep test fixtures backward-compatible. */
  dossierSelection?: DossierSelectionResult | null;
  dossierIntegrationDecisions?: DossierIntegrationDecision[];
  /**
   * Plan 06 (2026-04-24): per-capability specificity tier resolved for this
   * orchestration. Populated when the caller supplied
   * `requestedCapabilityTiers` (typically follow-ups going through
   * `detectFollowUpCapabilities`). Plan 07 reads this to decide whether to
   * generate a custom scene/file on top of a dossier shell.
   *
   * Captured at the `OrchestrationBase` level (not on `DossierSelectionResult`)
   * because plan 06's hard constraints exclude touching `src/lib/gen/dossiers/**`
   * — the tier metadata lives alongside the selection rather than inside it.
   */
  requestedCapabilityTiers?: Record<string, CapabilitySpecificityTier>;
  /**
   * Plan 11 / open-question #8: scaffold variant id carried along the
   * orchestration base so follow-ups have a deterministic place to read
   * the previous variant from without re-parsing
   * `orchestration_snapshot.variantId` at each callsite.
   *
   * Populated from `OrchestrationInput.persistedVariantId` when present,
   * else `null` (fresh init or a follow-up whose snapshot lost the id —
   * `lockedVariantForFollowUp` will fall back to the scaffold default
   * in that case).
   *
   * The final variant actually used by the codegen LLM is
   * `FinalizedOrchestrationContext.variantId`; this field exposes the
   * *prior* (locked) candidate before the matcher gets a chance to
   * release it. Keeping both lets us trace `prior → locked → final`
   * variant transitions in telemetry without requiring a new column on
   * `engine_versions` (the user's stop rule for Bug 2).
   */
  scaffoldVariantId: string | null;
  /**
   * Plan 11 / open-question #12: forwarded from
   * {@link OrchestrationInput.capabilityModifyHint} so downstream
   * `buildDynamicContext` / `renderCapabilityModifyHintBlock` can emit
   * the "modify existing scene file" instruction without needing a
   * second source of truth.
   */
  capabilityModifyHint: {
    capabilityIds: string[];
    references: string[];
  } | null;
}

export interface FinalizedOrchestrationContext {
  lookFontPair?: LookFontPair | null;
  customerIntent?: CustomerIntent | null;
  effectiveBrief: Record<string, unknown> | null;
  engineSystemPrompt: string;
  dynamicContext: string;
  dynamicContextPruning: DynamicContextPruning;
  dynamicContextBlocks: DynamicContextBlockTrace[];
  variantId: string | null;
  variantSelection: import("../scaffold-variants").VariantSelection;
  variantTemplateId: string | null;
  variantTemplateReferenceAttachments: RequestAttachment[];
  /** Source receipt. Built here after pruning; see `GenerationInputPackage.sources`. */
  sources: GenerationSource[];
}
