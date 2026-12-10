/**
 * Public + internal types for `system-prompt/`.
 *
 * Split out of `system-prompt.ts` (OMTAG-03 wave-rest) — no behavior change.
 * All types below are re-exported by `index.ts`; callers should continue to
 * import them from `@/lib/gen/system-prompt` (barrel-stable).
 */

import type { BuildIntent } from "@/lib/builder/build-intent";
import type { DesignLook } from "@/lib/builder/design-looks";
import type { ThemeColors, ThemePalette } from "@/lib/builder/theme-presets";
import type { BuildSpec } from "../build-spec";
import type { PreGenerationContractContext } from "../contract/pre-generation-contracts";
import type { ScaffoldVariant, VariantTemplateInspiration } from "../scaffold-variants";
import type { RoutePlan } from "../route-plan";
import type { ScaffoldManifest } from "../scaffolds/types";
import type { PromptBudgetBlock } from "../tokens";
import type { DossierSelectionResult } from "../dossiers";
import type { ShadcnUiRecipe } from "../data/shadcn-ui-recipes";
import type { Tier3BuildSpec } from "@/lib/integrations/tier3-build-spec";
import type { ImportedRepoContractContext } from "@/lib/templates/imported-repo-contract";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";

export interface Brief {
  projectTitle?: string;
  brandName?: string;
  oneSentencePitch?: string;
  tagline?: string;
  targetAudience?: string;
  primaryCallToAction?: string;
  toneAndVoice?: string[];
  visualDirection?: {
    styleKeywords?: string[];
    colorPalette?: {
      primary?: string;
      secondary?: string;
      accent?: string;
      background?: string;
      text?: string;
    };
    typography?: {
      headings?: string;
      body?: string;
    };
  };
  pages?: Array<{
    name?: string;
    path?: string;
    purpose?: string;
    sections?: Array<{
      type?: string;
      heading?: string;
      bullets?: string[];
    }>;
  }>;
  imagery?: {
    styleKeywords?: string[];
    suggestedSubjects?: string[];
    styleNotes?: string[];
    subjects?: string[];
    shotTypes?: string[];
    altTextRules?: string[];
  };
  domainProfile?: string;
  motionLevel?: "minimal" | "moderate" | "lively";
  qualityBar?: "clean" | "premium" | "bold-dramatic";
  seasonalHints?: string[];
  mustHave?: string[];
  avoid?: string[];
  uiNotes?: {
    components?: string[];
    interactions?: string[];
    accessibility?: string[];
  };
  seo?: {
    titleTemplate?: string;
    metaDescription?: string;
    keywords?: string[];
  };
  siteName?: string;
  /**
   * Set by the Deep Brief when a short order left the content open and the
   * section plan was filled in by trade convention (`briefExpansionSchema`).
   */
  expansion?: {
    applied?: boolean;
    assumptions?: Array<{ area?: string; text?: string }>;
  };
  /**
   * Capabilities the brief-LLM declared the site needs (v2 dossier system).
   * Each capability resolves to one dossier (or none) at runtime via
   * `selectDossiersForRequest`. Free-form kebab-case strings.
   */
  requestedCapabilities?: string[];
}

export interface MediaCatalogItem {
  alias: string;
  url: string;
  alt?: string;
}

export interface DesignReferenceAsset {
  kind: "figma" | "image";
  label: string;
  note?: string;
  url?: string;
  purpose?: string;
}

export interface DynamicContextOptions {
  intent: BuildIntent;
  explicitStorefront?: boolean;
  brief?: Brief | null;
  themeOverride?: ThemeColors | null;
  imageGenerations?: boolean;
  mediaCatalog?: MediaCatalogItem[];
  scaffoldContext?: string;
  capabilityHints?: string;
  resolvedScaffold?: ScaffoldManifest | null;
  resolvedVariant?: ScaffoldVariant | null;
  redesigningVariant?: boolean;
  /** Visual-only variant change within the current scaffold. */
  variantChangeRequested?: boolean;
  /** The brief's choice could not bind to the final scaffold or a user override won. */
  variantChangedAfterBrief?: boolean;
  /** One allowlisted complete-project reference selected from the variant. */
  variantTemplateInspiration?: VariantTemplateInspiration | null;
  routePlan?: RoutePlan | null;
  /** The campaign's first build, init only (SKISSGOLV): the campaign's own file surface. */
  campaignFirstBuild?: boolean;
  preGenerationContracts?: PreGenerationContractContext | null;
  /** File-derived F3 build plan from the selected parent version. */
  tier3BuildSpec?: Tier3BuildSpec | null;
  /** Explicit providers approved for addition in the current F3 round. */
  tier3ApprovedProviders?: readonly string[] | null;
  designThemePreset?: string | null;
  /**
   * Byggval "Färg": full surface palette for the chosen cluster, already resolved
   * against the Färgläge choice. Locks color over the variant's `themeTokens`.
   */
  lockedColorPalette?: ThemePalette | null;
  /** Swedish label of the chosen cluster, for the prompt block's wording. */
  lockedColorPaletteLabel?: string | null;
  /**
   * Byggval look (`look-*`), init only: shadcn style + radius + font pair. The
   * look's colors travel through `lockedColorPalette` like any other choice.
   */
  designLook?: DesignLook | null;
  colorModeHint?: "light" | "dark" | null;
  designReferences?: DesignReferenceAsset[];
  /** User-supplied custom instructions from the builder UI */
  customInstructions?: string;
  /**
   * Företagsuppgifter from `project_data.meta.business` (portal). Renders the
   * `## Business Facts` block + the `lib/business-facts.ts` module contract.
   * `null`/omitted = owner has stated nothing; no block.
   */
  businessFacts?: BusinessFactsPersisted | null;
  /** Raw user prompt text — used for domain/motion/quality inference. */
  userPrompt?: string;
  /** `init` = first gen (rich brief), `followUp` = delta-only editing. */
  generationMode?: "init" | "followUp";
  /**
   * True when the chat started from a verbatim repo import (v0-template /
   * ZIP). Renders the "Imported Template Project" contract block so the LLM
   * edits the repo on its own terms (structure, dependency versions, package
   * manager) instead of assuming the own-engine scaffold stack.
   */
  importedRepoMode?: boolean;
  /** Baseline + current structural contract for a verbatim imported repo. */
  importedRepoContractContext?: ImportedRepoContractContext;
  /** Follow-up intent helps choose compact context; heavy context and redesign still keep full context. */
  followUpIntent?:
    | "clear-refine"
    | "clear-redesign"
    | "ambiguous-redesign"
    | "ambiguous-followup"
    | "capability-add"
    | "capability-modify"
    | "neutral";
  buildSpec?: BuildSpec | null;
  /** Per-session seed (chatId or similar) to vary scaffold variant selection across sessions with identical prompts. */
  sessionSeed?: string;
  /**
   * Chat id — used for the Phase 2D `### Recurring failures on this site`
   * block. Must be the real chat id (not a hashed seed) because we need it
   * to read `logs/site-observability/<chatId>/latest/fix-patterns.json`.
   * Optional so legacy callers (eval/runner, snapshot tests) compile
   * unchanged; the block is silently skipped when missing.
   */
  chatId?: string | null;
  /** Curated shadcn registry/UI recipes matched to this request's capabilities. */
  uiRecipes?: ShadcnUiRecipe[];
  /** The build model may browse actual registry metadata and inspect chosen sources. */
  canBrowseUiRecipes?: boolean;
  /** Dossier-poolen (legoklossar) selected for this request — opt-in via FEATURES.useDossierPipeline. */
  dossierSelection?: DossierSelectionResult | null;
  /**
   * All file paths from the previous version (follow-up only). Feeds the
   * `## Existing Route Pages (do not duplicate)` block: existing App Router
   * page files (`page.tsx` under `app/` or `src/app/`) are normalized to
   * route paths and rendered with an explicit no-duplicate /
   * no-unrequested-pages contract, so a follow-up asking for `/priser`
   * cannot also grow an English `/pricing` twin or unrequested extra pages
   * (prod route-drift 2026-08-01).
   */
  previousFilePaths?: string[] | null;
  /**
   * Integration capabilities the F2 mute removed from this round. Rendered as
   * an explicit counter-instruction in the F2 contract block so the model
   * builds the surface instead of hand-rolling the integration.
   */
  mutedCapabilities?: string[] | null;
  /**
   * Deny-listed SDKs the base version already imports
   * (`collectBuiltTier3SdkModules(previousFiles)`). The Design contract keeps
   * them instead of banning already-built integration code.
   */
  builtSdkModules?: readonly string[] | null;
  /**
   * Prompt-shaping context for dossier blocks. Follow-ups can render selected
   * dossiers in a compact shape when the deterministic files/context already
   * carry the safety contract.
   */
  dossierPromptContext?: {
    generationMode?: "init" | "followUp";
    requestedCapabilityTiers?: Record<string, string> | null;
    /**
     * Output paths already present in the previous version (follow-up /
     * auto-repair). When a verbatim dossier file resolves to one of these
     * paths we skip the full CodeProject block and emit a short pointer
     * instead — the file is already visible to the LLM via
     * `## Current Project Files` + file contents, and re-shipping the
     * verbatim block costs ~5k chars for a 3D repair.
     */
    previousFilePaths?: string[] | null;
  };
  /**
   * Plan 11 / open-question #12: when the follow-up was classified as
   * `capability-modify` (user named a dossier capability AND referenced
   * an existing on-page element such as "pricken" / "den 3D-grejen"),
   * the dossier-shell pipeline is intentionally suppressed upstream and
   * this hint instead instructs the LLM to mutate the existing scene
   * file rather than emit a fresh placeholder shell. Rendered as a
   * dedicated block by `renderCapabilityModifyHintBlock` so the
   * instruction is visible without competing with the regular dossier
   * "Available Dossiers" list.
   */
  capabilityModifyHint?: {
    capabilityIds: string[];
    references: string[];
  } | null;
  /** Optional exact fault context for error-log RAG reranking. */
  ragContext?: {
    faultType?: string | null;
    routePath?: string | null;
    variantId?: string | null;
    capabilityIds?: string[];
    generationMode?: "init" | "followup" | "auto_repair" | null;
  };
}

/** Observability for dynamic-context token budgeting (`buildBudgetedSystemPrompt`). */
export interface DynamicContextPruning {
  budgetTokens: number;
  /** Heuristic estimate of the assembled dynamic text. */
  usedTokens: number;
  droppedBlockKeys: string[];
  keptBlockKeys: string[];
  /** Subset of keptBlockKeys. Older receipts omit this and cannot distinguish partial blocks. */
  truncatedBlockKeys?: string[];
}

export interface DynamicContextBlockTrace {
  key: string;
  title: string;
  priority: number;
  required: boolean;
  chars: number;
  estimatedTokens: number;
  kept: boolean;
}

export type BuildDynamicContextResult = {
  context: string;
  pruning: DynamicContextPruning;
  blocks: DynamicContextBlockTrace[];
  variantId: string | null;
  reachedUiRecipeNames: string[];
};

/** Internal: block shape consumed by the budget splitter. */
export type DynamicContextBlock = PromptBudgetBlock & {
  title: string;
  estimatedTokens: number;
};
