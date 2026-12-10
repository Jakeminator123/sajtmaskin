import { PROMPT_DUMP_CATEGORY, isPromptDumpEnabled, writeLatestPromptDump } from "../prompt-dump";
import {
  type GenerationInputPackage,
  buildGenerationPromptSize,
  computeLineageHash,
  serializePackageForDump,
} from "../generation-input-package";
import type { ImportedRepoContractContext } from "@/lib/templates/imported-repo-contract";
import type { OrchestrationBase } from "./types";

interface OrchestrationInputLike {
  prompt: string;
  materializeImages?: boolean;
  imageGenerations?: boolean;
  confirmedHeroOrder?: GenerationInputPackage["confirmedHeroOrder"];
  rawPrompt?: string;
  brief?: Record<string, unknown> | null;
  scaffoldMode?: "auto" | "manual" | "off";
  customInstructions?: string;
  themeColors?: unknown;
  designReferences?: unknown;
  importedRepoMode?: boolean;
  importedRepoContractContext?: ImportedRepoContractContext;
  businessFacts?: GenerationInputPackage["businessFacts"];
}

interface FinalizedOrchestrationContextLike {
  effectiveBrief?: Record<string, unknown> | null;
  engineSystemPrompt: string;
  dynamicContext: string;
  dynamicContextPruning: GenerationInputPackage["dynamicContextPruning"];
  dynamicContextBlocks: GenerationInputPackage["dynamicContextBlocks"];
  variantId: string | null;
  lookFontPair?: GenerationInputPackage["lookFontPair"];
  variantSelection: GenerationInputPackage["variantSelection"];
  variantTemplateId: string | null;
  variantTemplateReferenceAttachments: GenerationInputPackage["variantTemplateReferenceAttachments"];
  sources?: GenerationInputPackage["sources"];
}

export function buildGenerationInputPackage(
  base: OrchestrationBase,
  input: OrchestrationInputLike,
  finalized: FinalizedOrchestrationContextLike,
): GenerationInputPackage {
  const effectiveBrief = finalized.effectiveBrief ?? base.effectiveBrief ?? input.brief ?? null;
  const order = input.confirmedHeroOrder;
  const buildSpec = order ? { ...base.buildSpec, initBuildChoices: { heroChoice: order.choice } } : base.buildSpec;
  const uiRecipeCandidates = base.uiRecipes?.filter(({ selection }) => selection);
  const lineageHash = computeLineageHash({
    userPrompt: input.prompt,
    brief: effectiveBrief,
    scaffoldMode: input.scaffoldMode ?? "auto",
    scaffoldContext: base.scaffoldContext,
    routePlan: base.routePlan,
    preGenerationContracts: base.preGenerationContracts,
    buildSpec,
    capabilityHints: base.capabilityHints,
    customInstructions: input.customInstructions ?? null,
    themeColors: input.themeColors ?? null,
    designReferences: input.designReferences ?? null,
    variantId: finalized.variantId,
    lookFontPair: finalized.lookFontPair,
    variantTemplateId: finalized.variantTemplateId,
    uiRecipeDiscovery: base.uiRecipeDiscovery,
    uiRecipeCandidates: uiRecipeCandidates?.length ? uiRecipeCandidates : undefined,
    importedRepoMode: input.importedRepoMode === true,
    importedRepoBaselineHash:
      input.importedRepoContractContext?.baseline?.contract.contractHash ?? null,
    importedRepoCurrentHash: input.importedRepoContractContext?.current.contractHash ?? null,
  });

  const promptSize = buildGenerationPromptSize({
    engineSystemPrompt: finalized.engineSystemPrompt,
    dynamicContext: finalized.dynamicContext,
    dynamicContextPruning: finalized.dynamicContextPruning,
    dynamicContextBlocks: finalized.dynamicContextBlocks,
  });

  return {
    ...base,
    buildSpec,
    ...(order && { confirmedHeroOrder: order }),
    effectiveBrief,
    materializeImages: input.materializeImages === true && input.importedRepoMode !== true,
    imageGenerations: input.imageGenerations === true,
    userPrompt: input.prompt,
    rawPrompt: input.rawPrompt ?? input.prompt,
    brief: effectiveBrief,
    scaffoldMode: input.scaffoldMode ?? "auto",
    engineSystemPrompt: finalized.engineSystemPrompt,
    dynamicContext: finalized.dynamicContext,
    dynamicContextPruning: finalized.dynamicContextPruning,
    dynamicContextBlocks: finalized.dynamicContextBlocks,
    promptSize,
    variantId: finalized.variantId,
    lookFontPair: finalized.lookFontPair,
    variantSelection: finalized.variantSelection,
    variantTemplateId: finalized.variantTemplateId,
    variantTemplateReferenceAttachments: finalized.variantTemplateReferenceAttachments,
    sources: finalized.sources ?? [],
    ...(input.businessFacts && { businessFacts: input.businessFacts }),
    importedRepoMode: input.importedRepoMode === true,
    importedRepoContractHashes: input.importedRepoContractContext
      ? {
          baseline: input.importedRepoContractContext.baseline?.contract.contractHash ?? null,
          current: input.importedRepoContractContext.current.contractHash,
        }
      : null,
    lineageHash,
  };
}

export function writeOrchestrationDynamicDump(pkg: GenerationInputPackage): void {
  // `latest.md` is an existing string (cheap reference). The full-package JSON
  // is a large pretty-printed serialization that writeLatestPromptDump only
  // persists when dumping is enabled; building it unconditionally allocated a
  // multi-MB string that prod discards, contributing to heap-OOM on large
  // builds. Build it only when it will actually be written (same predicate the
  // writer uses to decide whether files are written: isPromptDumpEnabled()).
  const files: Record<string, string> = { "latest.md": pkg.dynamicContext };
  if (isPromptDumpEnabled()) {
    files["generation-input-package.json"] = JSON.stringify(serializePackageForDump(pkg), null, 2);
  }
  writeLatestPromptDump(PROMPT_DUMP_CATEGORY.orchestrationDynamic, files, {
    lineageHash: pkg.lineageHash,
    buildIntent: pkg.buildSpec.buildIntent,
    scaffoldId: pkg.resolvedScaffold?.id ?? null,
    buildSpecChangeScope: pkg.buildSpec.changeScope,
    buildSpecContextPolicy: pkg.buildSpec.contextPolicy,
    buildSpecStage: pkg.buildSpec.stage,
    promptLength: pkg.userPrompt.length,
    engineSystemPromptLength: pkg.promptSize.total.chars,
    engineSystemPromptEstimatedTokens: pkg.promptSize.total.estimatedTokens,
    staticCoreLength: pkg.promptSize.staticCore.chars,
    staticCoreEstimatedTokens: pkg.promptSize.staticCore.estimatedTokens,
    dynamicContextLength: pkg.promptSize.dynamicContext.chars,
    dynamicContextEstimatedTokens: pkg.promptSize.dynamicContext.estimatedTokens,
    dynamicContextBudgetTokens: pkg.dynamicContextPruning.budgetTokens,
    dynamicContextUsedTokens: pkg.dynamicContextPruning.usedTokens,
    dynamicContextDroppedBlocks: pkg.dynamicContextPruning.droppedBlockKeys,
    dynamicContextLargestBlocks: pkg.promptSize.blocks.largest,
    variantId: pkg.variantId ?? null,
    variantSelection: pkg.variantSelection,
    variantTemplateId: pkg.variantTemplateId ?? null,
    sourceCount: pkg.sources.length,
    sourceKinds: [...new Set(pkg.sources.map((source) => source.kind))],
    sourcesReachedPrompt: pkg.sources.filter((source) => source.reachedPrompt).length,
  });
}
