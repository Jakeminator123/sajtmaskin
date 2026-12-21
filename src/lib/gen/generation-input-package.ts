/**
 * Canonical orchestration/system fan-in type for own-engine generation.
 *
 * Captures the system-side inputs that shape generation before the LLM call:
 * scaffold, routes, contracts, brief, theme, dynamic context, and lineage.
 * User-turn and chat history are still assembled separately by the API/pipeline
 * layer, so this artifact should be read as the canonical source of truth for
 * orchestration/system assembly — not the entire completions request.
 */
import { createHash } from "node:crypto";

import type { OrchestrationBase } from "./orchestrate";
import type { BuildSpec } from "./build-spec";
import type { LookFontPair } from "@/lib/builder/design-looks";
import type { RequestAttachment } from "./request-metadata";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";
import type { CodeFile } from "./parser";
import type { DynamicContextBlockTrace, DynamicContextPruning } from "./system-prompt";
import { buildPromptSizeMetrics, type PromptSizeMetrics } from "./prompt-size-metrics";

export const GENERATION_SOURCE_KINDS = [
  "variant-reference",
  "ui-recipe",
  "dossier",
  "media",
] as const;
export type GenerationSourceKind = (typeof GENERATION_SOURCE_KINDS)[number];

export const GENERATION_SOURCE_AUTHORITIES = ["krav", "mönster", "inspiration"] as const;
export type GenerationSourceAuthority = (typeof GENERATION_SOURCE_AUTHORITIES)[number];

/**
 * One selected source ingredient. Built after token budgeting so a
 * chosen-but-pruned source stays visible with `reachedPrompt: false`.
 * IDs, origin, reason and status only — never prompt text or code excerpts.
 */
export interface GenerationSource {
  kind: GenerationSourceKind;
  id: string;
  origin: string;
  reason: string;
  authority: GenerationSourceAuthority;
  /**
   * For `variant-reference` this is the OR of `inspirationBlockKept` and
   * `stillImageSent`. Kept as an OR on purpose: the image and text channels
   * are independent, and narrowing it would make an image-only run look like
   * the inspiration never arrived.
   */
  reachedPrompt: boolean;
  /** `variant-reference` only: still image was in the sent vision payload. */
  stillImageSent?: boolean;
  /** `variant-reference` only: the inspiration text block survived budgeting. */
  inspirationBlockKept?: boolean;
  /** `variant-reference` only: excerpt delivery. Unknown when a shortened block carried excerpts. */
  addendumTextSent?: boolean;
  /** `ui-recipe` read by the generator: the registry's licence marking at read time, null when unmarked. */
  license?: { id: string; status: string } | null;
  /** `ui-recipe` read by the generator: sha256 per source file it received. */
  fileDigests?: Record<string, string>;
}

export interface GenerationInputPackage extends OrchestrationBase {
  acceptedRegistryBlock?: import("@/lib/openclaw/registry-choice.server").AcceptedRegistryBlock;
  confirmedHeroOrder?: import("@/lib/builder/init-build-choices").ConfirmedHeroOrder;
  /** Post-processing policy, not prompt/hash input. Legacy packages omit it (= off). */
  materializeImages?: boolean;
  /** The customer's «AI-bilder» switch. Post-processing policy, not prompt/hash input. Absent = off. */
  imageGenerations?: boolean;
  /** User-turn text that shaped orchestration/system assembly for this run. */
  userPrompt: string;
  /** User's original message before prompt-assist wrapping/optimization. */
  rawPrompt: string;
  /** Deep Brief when available. */
  brief: Record<string, unknown> | null;
  /** Scaffold selection mode used for this generation. */
  scaffoldMode: "auto" | "manual" | "off";
  /** Full system prompt (STATIC_CORE + dynamic) for own engine. */
  engineSystemPrompt: string;
  /** Dynamic-only context for plan mode, prompt dump, and debug. */
  dynamicContext: string;
  /** Token budgeting / pruning applied to dynamic context (see `buildBudgetedSystemPrompt`). */
  dynamicContextPruning: DynamicContextPruning;
  /** Structured observability for the dynamic prompt blocks before/after pruning. */
  dynamicContextBlocks: DynamicContextBlockTrace[];
  /** Prompt-size observability used to identify bloat before trimming context. */
  promptSize: PromptSizeMetrics;
  /** Chosen scaffold variant for this generation. */
  variantId: string | null;
  /** Init look typography. Null defers to the customer's explicit type choice. */
  lookFontPair?: LookFontPair | null;
  /** Why the final variant won, including the preliminary init hint. */
  variantSelection: import("./scaffold-variants").VariantSelection;
  /** The one complete-project Blob reference selected for the variant. */
  variantTemplateId: string | null;
  /** Style-only vision attachment corresponding to `variantTemplateId`. */
  variantTemplateReferenceAttachments: RequestAttachment[];
  /**
   * Source receipt. Canonical builder is `finalizeOrchestrationPrompts` —
   * consumers must not reconstruct this.
   */
  sources: GenerationSource[];
  /**
   * H15: the owner-checked project's Företagsuppgifter that codegen got, from
   * the wizard or the portal. The first build's contact scan counts their
   * phone and e-mail as confirmed, like the order itself.
   */
  businessFacts?: BusinessFactsPersisted | null;
  /**
   * FOTO: the campaign's first build (`campaignFirstBuild` on the request's
   * server-only meta). The draft's opening leads, so finalize orders no AI
   * image for it. Post-processing policy, not prompt/hash input.
   */
  campaignFirstBuild?: true;
  /**
   * FOTO: the campaign draft's photo files, made on the server from the stored
   * draft (`campaignDraftPhotos` on the request's server-only meta). The first
   * build's version carries them. Post-processing input, not prompt/hash input,
   * and never in a dump.
   */
  campaignDraftPhotos?: CodeFile[];
  /** An invitation with an explicit motion choice uses the same server-pinned module. */
  campaignEffects?: import("@/lib/builder/preparation/to-create-request").SketchBuildInput["pinnedFiles"][number];
  /**
   * L4 PR F: a start from a confirmed revision with a sketch. Finalize pins
   * `pinnedFiles` (`lib/site-effects.ts`) in the first build's version; the
   * receipt (PR G) checks `expect`. Post-processing input, not prompt/hash
   * input, and never in a dump.
   */
  sketchBuild?: import("@/lib/builder/preparation/to-create-request").SketchBuildInput;
  /** Imported repos remain scaffold-less; these hashes bind the prompt to its structural map. */
  importedRepoMode: boolean;
  importedRepoContractHashes: { baseline: string | null; current: string } | null;
  /** SHA-256 of deterministic inputs for lineage tracking. */
  lineageHash: string;
}

/** The decided inputs needed after generation; no prompts or source receipts. */
export type GenerationFinalizeInput = Pick<
  GenerationInputPackage,
  | "buildSpec"
  | "routePlan"
  | "orchestrationContract"
  | "resolvedScaffold"
  | "lineageHash"
  | "materializeImages"
  | "imageGenerations"
  | "confirmedHeroOrder"
  | "acceptedRegistryBlock"
  | "variantId"
  | "lookFontPair"
  | "dossierSelection"
  | "preGenerationContracts"
  | "customerIntent"
  | "removedCapabilities"
  | "removedDossierIds"
  | "businessFacts"
  | "campaignFirstBuild"
  | "campaignDraftPhotos"
  | "campaignEffects"
  | "sketchBuild"
>;

/**
 * Compute a stable hash over the deterministic inputs that shaped generation.
 * Time-dependent or embedding-dependent fields are excluded so the same
 * logical input always produces the same hash.
 *
 * **Lineage invariant:** if any field in here changes between two runs, the
 * resulting system prompt MAY differ. The optional fields cover signals that
 * end up in the dynamic context (theme tokens, custom instructions, palette,
 * design references, picked variant) — leaving them out caused two different
 * prompts to share the same hash.
 */
export function computeLineageHash(pkg: {
  userPrompt: string;
  brief: unknown;
  scaffoldMode: string;
  scaffoldContext: string | undefined;
  capabilityHints?: string | undefined;
  routePlan: unknown;
  preGenerationContracts: unknown;
  buildSpec?: BuildSpec | null;
  customInstructions?: string | null;
  themeColors?: unknown;
  designReferences?: unknown;
  variantId?: string | null;
  lookFontPair?: LookFontPair | null;
  variantTemplateId?: string | null;
  uiRecipeCandidates?: unknown;
  uiRecipeDiscovery?: OrchestrationBase["uiRecipeDiscovery"];
  importedRepoMode?: boolean;
  importedRepoBaselineHash?: string | null;
  importedRepoCurrentHash?: string | null;
}): string {
  const h = createHash("sha256");
  h.update(pkg.userPrompt);
  h.update(JSON.stringify(pkg.brief ?? null));
  h.update(pkg.scaffoldMode);
  h.update(pkg.scaffoldContext ?? "");
  h.update(pkg.capabilityHints ?? "");
  h.update(JSON.stringify(pkg.routePlan ?? null));
  h.update(JSON.stringify(pkg.preGenerationContracts ?? null));
  h.update(JSON.stringify(pkg.buildSpec ?? null));
  h.update(pkg.customInstructions ?? "");
  h.update(JSON.stringify(pkg.themeColors ?? null));
  h.update(JSON.stringify(pkg.designReferences ?? null));
  h.update(pkg.variantId ?? "");
  if (pkg.lookFontPair !== undefined) h.update(JSON.stringify(pkg.lookFontPair));
  h.update(pkg.variantTemplateId ?? "");
  if (pkg.uiRecipeCandidates) h.update(JSON.stringify(pkg.uiRecipeCandidates));
  if (pkg.uiRecipeDiscovery) h.update(JSON.stringify(pkg.uiRecipeDiscovery));
  h.update(pkg.importedRepoMode ? "imported-repo" : "standard-project");
  h.update(pkg.importedRepoBaselineHash ?? "");
  h.update(pkg.importedRepoCurrentHash ?? "");
  return h.digest("hex");
}

/**
 * Serialise the package to a JSON-safe object for prompt dumps and logging.
 * Omits the full system prompt (large, already dumped separately) and keeps
 * only a length indicator.
 */
export function serializePackageForDump(pkg: GenerationInputPackage): Record<string, unknown> {
  return {
    materializeImages: pkg.materializeImages === true,
    imageGenerations: pkg.imageGenerations === true,
    lineageHash: pkg.lineageHash,
    userPrompt: pkg.userPrompt,
    rawPrompt: pkg.rawPrompt,
    brief: pkg.brief,
    scaffoldMode: pkg.scaffoldMode,
    scaffoldId: pkg.resolvedScaffold?.id ?? null,
    scaffoldSelection: pkg.scaffoldSelection ?? null,
    buildSpec: pkg.buildSpec,
    routePlan: pkg.routePlan,
    orchestrationContract: pkg.orchestrationContract,
    contracts: pkg.preGenerationContracts,
    capabilityHints: pkg.capabilityHints ?? null,
    engineSystemPromptLength: pkg.engineSystemPrompt.length,
    dynamicContextLength: pkg.dynamicContext.length,
    dynamicContextPruning: pkg.dynamicContextPruning,
    dynamicContextBlocks: pkg.dynamicContextBlocks,
    promptSize: pkg.promptSize,
    variantId: pkg.variantId,
    lookFontPair: pkg.lookFontPair,
    variantSelection: pkg.variantSelection,
    variantTemplateId: pkg.variantTemplateId,
    sources: pkg.sources,
    importedRepoMode: pkg.importedRepoMode,
    importedRepoContractHashes: pkg.importedRepoContractHashes,
  };
}

export function buildGenerationPromptSize(
  pkg: Pick<
    GenerationInputPackage,
    "engineSystemPrompt" | "dynamicContext" | "dynamicContextPruning" | "dynamicContextBlocks"
  >,
): PromptSizeMetrics {
  return buildPromptSizeMetrics({
    engineSystemPrompt: pkg.engineSystemPrompt,
    dynamicContext: pkg.dynamicContext,
    dynamicContextPruning: pkg.dynamicContextPruning,
    dynamicContextBlocks: pkg.dynamicContextBlocks,
  });
}
