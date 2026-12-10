import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GenerationInputPackage } from "../generation-input-package";

// Hoisted so the mock factories below can reference them directly.
const { writeLatestPromptDumpMock, isPromptDumpEnabledMock, serializePackageForDumpMock } =
  vi.hoisted(() => ({
    writeLatestPromptDumpMock: vi.fn(),
    isPromptDumpEnabledMock: vi.fn(),
    serializePackageForDumpMock: vi.fn(() => ({ serialized: true })),
  }));

vi.mock("../prompt-dump", () => ({
  PROMPT_DUMP_CATEGORY: {
    orchestrationDynamic: "orchestration-dynamic",
    ownEngineCodegen: "own-engine-codegen",
    planModePlanner: "plan-mode-planner",
  },
  writeLatestPromptDump: writeLatestPromptDumpMock,
  isPromptDumpEnabled: isPromptDumpEnabledMock,
}));

vi.mock("../generation-input-package", () => ({
  serializePackageForDump: serializePackageForDumpMock,
  buildGenerationPromptSize: vi.fn(),
  computeLineageHash: vi.fn(),
}));

// Imported after the mocks so the module under test picks up the mocked deps.
import { buildGenerationInputPackage, writeOrchestrationDynamicDump } from "./generation-package";
import type { GenerationSource } from "../generation-input-package";

function makePkg(): GenerationInputPackage {
  return {
    dynamicContext: "DYNAMIC_CONTEXT_MARKER",
    lineageHash: "lh",
    userPrompt: "prompt",
    variantId: null,
    buildSpec: {
      buildIntent: "website",
      changeScope: "full",
      contextPolicy: "standard",
      stage: "design",
    },
    resolvedScaffold: { id: "landing-page" },
    promptSize: {
      total: { chars: 10, estimatedTokens: 3 },
      staticCore: { chars: 5, estimatedTokens: 2 },
      dynamicContext: { chars: 5, estimatedTokens: 1 },
      blocks: { largest: [] },
    },
    dynamicContextPruning: { budgetTokens: 100, usedTokens: 50, droppedBlockKeys: [] },
    sources: [
      {
        kind: "ui-recipe",
        id: "hero-01",
        origin: "shadcn-official",
        reason: "hero match; source-code",
        authority: "mönster",
        reachedPrompt: true,
      },
    ],
  } as unknown as GenerationInputPackage;
}

function lastMetaArg(): Record<string, unknown> {
  const call = writeLatestPromptDumpMock.mock.calls.at(-1);
  return call?.[2] as Record<string, unknown>;
}

function lastFilesArg(): Record<string, string> {
  const call = writeLatestPromptDumpMock.mock.calls.at(-1);
  return call?.[1] as Record<string, string>;
}

describe("writeOrchestrationDynamicDump — prompt-dump gating", () => {
  beforeEach(() => {
    writeLatestPromptDumpMock.mockReset();
    isPromptDumpEnabledMock.mockReset();
    serializePackageForDumpMock.mockClear();
  });

  it("skips the heavy generation-input-package.json when dumping is disabled (prod path)", () => {
    isPromptDumpEnabledMock.mockReturnValue(false);
    writeOrchestrationDynamicDump(makePkg());
    expect(writeLatestPromptDumpMock).toHaveBeenCalledTimes(1);
    const files = lastFilesArg();
    expect(files["latest.md"]).toBe("DYNAMIC_CONTEXT_MARKER");
    expect(files).not.toHaveProperty("generation-input-package.json");
    // The expensive serialization must not run at all when the dump is disabled.
    expect(serializePackageForDumpMock).not.toHaveBeenCalled();
  });

  it("builds generation-input-package.json only when dumping is enabled", () => {
    isPromptDumpEnabledMock.mockReturnValue(true);
    writeOrchestrationDynamicDump(makePkg());
    const files = lastFilesArg();
    expect(files["latest.md"]).toBe("DYNAMIC_CONTEXT_MARKER");
    expect(files).toHaveProperty("generation-input-package.json");
    expect(typeof files["generation-input-package.json"]).toBe("string");
    expect(serializePackageForDumpMock).toHaveBeenCalledTimes(1);
    expect(lastMetaArg()).toMatchObject({
      sourceCount: 1,
      sourceKinds: ["ui-recipe"],
      sourcesReachedPrompt: 1,
    });
  });
});

describe("buildGenerationInputPackage — source receipt", () => {
  it("carries the font decision from prompt assembly to finalization", () => {
    const base = makePkg();
    const lookFontPair = { heading: "Playfair Display", body: "Inter" };
    const finalized = { ...base, lookFontPair, variantTemplateReferenceAttachments: [] };
    const pkg = buildGenerationInputPackage(base, { prompt: "prompt" }, finalized as never);
    expect(pkg.lookFontPair).toBe(lookFontPair);
  });

  it.each([true, false, undefined])("carries post-processing %s outside prompt/BuildSpec/hash inputs", (materializeImages) => {
    const base = makePkg();
    const finalized = { ...base, variantSelection: null, variantTemplateId: null, variantTemplateReferenceAttachments: [] };
    const pkg = buildGenerationInputPackage(base, { prompt: "prompt", materializeImages }, finalized as never);
    expect(pkg.materializeImages).toBe(materializeImages === true);
    expect(pkg.buildSpec).toBe(base.buildSpec);
    expect(pkg.engineSystemPrompt).toBe(finalized.engineSystemPrompt);
    expect(pkg.dynamicContext).toBe(finalized.dynamicContext);
    expect(pkg.buildSpec).not.toHaveProperty("materializeImages");
  });

  it("carries the Företagsuppgifter codegen got on to finalization (H15)", () => {
    const base = makePkg();
    const finalized = { ...base, variantTemplateReferenceAttachments: [] };
    const businessFacts = {
      hours: { mode: "unspecified" as const, week: null },
      contact: { phone: "018-12 34 56", email: "info@eriksbygg.se", orgNumber: null, address: null },
      lastSetAt: "2026-12-06T10:00:00.000Z",
    };
    expect(buildGenerationInputPackage(base, { prompt: "prompt", businessFacts }, finalized as never).businessFacts)
      .toBe(businessFacts);
    expect(buildGenerationInputPackage(base, { prompt: "prompt", businessFacts: null }, finalized as never))
      .not.toHaveProperty("businessFacts");
  });

  it.each([true, false, undefined])("carries the «AI-bilder» switch %s as post-processing policy (B1)", (imageGenerations) => {
    const base = makePkg();
    const finalized = { ...base, variantTemplateReferenceAttachments: [] };
    const pkg = buildGenerationInputPackage(base, { prompt: "prompt", imageGenerations }, finalized as never);
    expect(pkg.imageGenerations).toBe(imageGenerations === true);
    expect(pkg.buildSpec).not.toHaveProperty("imageGenerations");
  });

  it("forces imported lineage off despite an explicit image choice", () => {
    const base = makePkg();
    const pkg = buildGenerationInputPackage(base, { prompt: "prompt", importedRepoMode: true, materializeImages: true }, base as never);
    expect(pkg.materializeImages).toBe(false);
  });
  it("copies finalized sources onto the package without rebuilding them", () => {
    const sources: GenerationSource[] = [
      {
        kind: "ui-recipe",
        id: "hero-01",
        origin: "shadcn-official",
        reason: "hero match; source-code",
        authority: "mönster",
        reachedPrompt: false,
      },
    ];

    const dossierSelection = { selected: [], poolSize: 0, byCapability: {} };
    const removedCapabilities = ["payments"];
    const removedDossierIds = ["stripe-checkout"];
    const requestedCapabilities = ["auth"];
    const approvedCapabilities = ["auth"];
    const presentCapabilities = ["payments"];
    const routePlan = { routes: [] };
    const pkg = buildGenerationInputPackage(
      {
        resolvedScaffold: null,
        orchestrationContract: {},
        scaffoldContext: undefined,
        capabilityHints: undefined,
        routePlan,
        preGenerationContracts: {},
        capabilities: {},
        buildSpec: { buildIntent: "website" },
        serializeMode: null,
        uiRecipes: [],
        dossierRequestedCapabilities: requestedCapabilities,
        dossierSelection,
        removedCapabilities,
        removedDossierIds,
        f3ApprovedCapabilities: approvedCapabilities,
        fileEvidenceCapabilities: presentCapabilities,
        scaffoldVariantId: null,
        capabilityModifyHint: null,
      } as never,
      { prompt: "Bygg en hero" },
      {
        engineSystemPrompt: "system",
        dynamicContext: "dynamic",
        dynamicContextPruning: {
          budgetTokens: 100,
          usedTokens: 10,
          droppedBlockKeys: ["ui_recipes"],
          keptBlockKeys: [],
        },
        dynamicContextBlocks: [],
        variantId: null,
        variantSelection: {
          source: "hash",
          score: 0,
          runnerUpScore: 0,
          margin: 0,
          hintId: null,
          finalId: null,
          changedFromHint: false,
        },
        variantTemplateId: null,
        variantTemplateReferenceAttachments: [],
        sources,
      },
    );

    expect(pkg.sources).toEqual(sources);
    expect(pkg.sources[0]?.reachedPrompt).toBe(false);
    expect(pkg.variantSelection.source).toBe("hash");
    expect(pkg.dossierSelection).toBe(dossierSelection);
    expect(pkg.dossierSelection?.selected).toEqual([]);
    expect(pkg.dossierRequestedCapabilities).toBe(requestedCapabilities);
    expect(pkg.f3ApprovedCapabilities).toBe(approvedCapabilities);
    expect(pkg.fileEvidenceCapabilities).toBe(presentCapabilities);
    expect(pkg.removedCapabilities).toBe(removedCapabilities);
    expect(pkg.removedDossierIds).toBe(removedDossierIds);
    expect(pkg.routePlan).toBe(routePlan);
  });
});
