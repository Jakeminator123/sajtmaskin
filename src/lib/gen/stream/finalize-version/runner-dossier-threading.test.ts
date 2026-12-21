import { describe, it, expect, vi } from "vitest";
import { deriveBuildSpec } from "@/lib/gen/build-spec";
import { buildOrchestrationContract } from "@/lib/gen/orchestration-contract";
import type { GenerationFinalizeInput } from "@/lib/gen/generation-input-package";
import type { RoutePlan } from "@/lib/gen/route-plan";
import { getDossierById } from "@/lib/gen/dossiers/registry";
import * as prePhases from "./pre-phases";
import * as fastPath from "./fast-path";
import * as chatRepo from "@/lib/db/chat-repository-pg";

// Mocka DB-klienten innan runner.ts laddas — annars kraschar modulladdningen
// med "Missing database connection string" eftersom runner.ts transitive
// importerar chat-repository-pg → db/client.ts. Den helper vi testar
// (resolveSelectedDossiersFromStreamMeta) använder INTE DB:n alls; det är
// bara import-grafens sidoeffekt vi behöver hantera.
vi.mock("@/lib/db/client", () => ({
  getDb: () => {
    throw new Error("getDb() not used in dossier-threading tests");
  },
  isBuildPhase: () => true,
}));

const {
  finalizeAndSaveVersion,
  resolveFinalizeDossierContext,
  resolveExistingDossierCoreFromStreamMeta,
  resolveRemovedDossiersFromStreamMeta,
  resolveSelectedDossiersFromStreamMeta,
  resolveTurnSummaryDossierLabels,
} = await import("./runner");
const { mergeGeneratedProjectFiles } = await import("../finalize-merge");
const { buildOwnEngineGenerationStreamMeta } = await import("@/lib/own-engine/session/own-engine-build-session");
const { CAPABILITIES_NOT_ADDED_NOTE, hasCapabilitiesNotAddedNote, SITE_EFFECTS_KEPT_NOTE } = await import("../turn-summary");
const { readSketchBuildReceipt } = await import("@/lib/gen/verify/sketch-receipt");
const { planSketchBuild, sketchDossierResolver } = await import("@/lib/builder/preparation/sketch-build-plan");
const { acceptanceFrozen } = await import("@/lib/builder/preparation/__fixtures__/sketch-acceptance");
const { getAllDossiers } = await import("@/lib/gen/dossiers/registry");

function decidedInput(overrides: Partial<GenerationFinalizeInput> = {}): GenerationFinalizeInput {
  const routePlan: RoutePlan = {
    provenance: { primarySource: "prompt", sources: ["prompt"] },
    siteType: "one-page",
    reason: "explicit empty route plan",
    routes: [],
  };
  const preGenerationContracts = {
    contracts: { dataMode: "none" as const, integrations: [], envVars: [] },
    unresolvedDecisions: [],
  };
  const buildSpec = deriveBuildSpec({
    prompt: "Bygg sidan",
    buildIntent: "website",
    generationMode: "init",
    resolvedScaffold: null,
    routePlan,
    preGenerationContracts,
  });
  return {
    buildSpec,
    routePlan,
    orchestrationContract: buildOrchestrationContract({
      buildSpec,
      routePlan,
      resolvedScaffold: null,
    }),
    resolvedScaffold: null,
    lineageHash: "decided-lineage",
    variantId: null,
    dossierSelection: { selected: [], poolSize: 0, byCapability: {} },
    preGenerationContracts,
    removedCapabilities: [],
    removedDossierIds: [],
    ...overrides,
  };
}

describe("finalize typed image policy bootstrap", () => {
  it.each([true, false, undefined])("writes only the typed image choice %s, never stream metadata", async (choice) => {
    const input = decidedInput({ materializeImages: choice });
    const file = { path: "app/page.tsx", content: "export default function Page(){return null}", language: "tsx" };
    const stop = new Error("mocked version writer boundary");
    const prepare = vi.spyOn(fastPath, "runFinalizeFastPath").mockResolvedValue({
      contentForVersion: "```tsx file=app/page.tsx\nexport default function Page(){return null}\n```",
      filesJson: JSON.stringify([file]), preflightResult: { postMergeFixes: [], previewStart: { canStartPreview: true } },
      preflightIssues: [], preflightFileCount: 1, previewBlockingReason: null, finalizedFilesForPreview: [file],
      scaffoldRetry: null, verifierBlockingFindings: [], rejectedShrinks: [], rejectedStructural: [],
      selectedDossierEnvKeys: [], crossFileStubs: [], stepTelemetry: {}, repairLedger: { exportInvocations: () => [] },
    } as never);
    const save = vi.spyOn(chatRepo, "addAssistantMessageAndCreateDraftVersion").mockRejectedValue(stop);
    try {
      await expect(finalizeAndSaveVersion({ accumulatedContent: "Generated explanation", chatId: "typed-images", model: "gpt-5.4",
        resolvedScaffold: null, urlMap: {}, startedAt: Date.now(), runAutofix: false, generationInput: input,
        orchestrationStreamMeta: { materializeImages: choice !== true, imageGenerations: choice !== true },
      })).rejects.toBe(stop);
      expect(save).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0][3]?.finalizeBootstrap).toMatchObject({ materializeImages: choice === true, source: "trusted_new_finalize" });
      expect(save.mock.calls[0][3]?.finalizeBootstrap?.buildSpec).not.toHaveProperty("materializeImages");
    } finally { prepare.mockRestore(); save.mockRestore(); }
  });

  it("updating a target version never bootstraps another paid scope even with image=true", async () => {
    const input = decidedInput({ materializeImages: true });
    const stop = new Error("mocked existing version writer boundary");
    const prepare = vi.spyOn(fastPath, "runFinalizeFastPath").mockResolvedValue({
      contentForVersion: "Generated explanation", filesJson: "[]", preflightResult: { postMergeFixes: [], previewStart: { canStartPreview: true } },
      preflightIssues: [], preflightFileCount: 0, previewBlockingReason: null, finalizedFilesForPreview: [],
      scaffoldRetry: null, verifierBlockingFindings: [], rejectedShrinks: [], rejectedStructural: [],
      selectedDossierEnvKeys: [], crossFileStubs: [], stepTelemetry: {}, repairLedger: { exportInvocations: () => [] },
    } as never);
    const save = vi.spyOn(chatRepo, "addAssistantMessageAndUpdateExistingVersion").mockRejectedValue(stop);
    const create = vi.spyOn(chatRepo, "addAssistantMessageAndCreateDraftVersion");
    try {
      await expect(finalizeAndSaveVersion({ accumulatedContent: "Generated explanation", chatId: "typed-images", model: "gpt-5.4",
        resolvedScaffold: null, urlMap: {}, startedAt: Date.now(), runAutofix: false, generationInput: input,
        targetVersionId: "existing-version", repairPassIndex: 1,
      })).rejects.toBe(stop);
      expect(save).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0][4]).not.toHaveProperty("finalizeBootstrap");
      expect(create).not.toHaveBeenCalled();
    } finally { prepare.mockRestore(); save.mockRestore(); create.mockRestore(); }
  });
});

// FOTO: only the campaign's first build hands finalize its draft's opening and
// photo files; a version with a base and an in-place repair stay as before.
describe("the campaign's first build → finalize", () => {
  const photos = [{ path: "public/bilder/foto-1.webp", language: "binary", content: "base64:UklGRmhlcm8=" }];
  const page = "```tsx file=\"app/page.tsx\"\nexport default function Page(){return null}\n```";
  async function fastPathArgs(input: GenerationFinalizeInput, extra: Record<string, unknown> = {}) {
    const stop = new Error("mocked finalize boundary");
    const prepare = vi.spyOn(fastPath, "runFinalizeFastPath").mockRejectedValue(stop);
    try {
      await expect(finalizeAndSaveVersion({ accumulatedContent: page, chatId: "campaign-photos", model: "gpt-5.4",
        resolvedScaffold: null, urlMap: {}, startedAt: Date.now(), runAutofix: false, generationInput: input, ...extra,
      })).rejects.toBe(stop);
      return prepare.mock.calls[0]![0];
    } finally { prepare.mockRestore(); }
  }

  const campaignEffects = { path: "lib/site-effects.ts" as const, content: "server-generated" };
  it("hands the flag, the photo files and approved effects on in a first build", async () => {
    const args = await fastPathArgs(decidedInput({ campaignFirstBuild: true, campaignDraftPhotos: photos, campaignEffects }));
    expect(args.campaignFirstBuild).toBe(true);
    expect(args.campaignDraftPhotos).toEqual(photos);
    expect(args.pinnedFiles).toEqual([campaignEffects]);
    // A drawn draft: the flag without files.
    const drawn = await fastPathArgs(decidedInput({ campaignFirstBuild: true }));
    expect(drawn.campaignFirstBuild).toBe(true);
    expect(drawn).not.toHaveProperty("campaignDraftPhotos");
  });

  it("hands neither on with a base version, in a repair of a version, or outside the campaign", async () => {
    const campaign = decidedInput({ campaignFirstBuild: true, campaignDraftPhotos: photos, campaignEffects });
    const previousFiles = [{ path: "app/page.tsx", content: "export default function Page(){return null}", language: "tsx" }];
    for (const args of [
      await fastPathArgs(campaign, { previousFiles, previousVersionId: "base-version" }),
      await fastPathArgs(campaign, { targetVersionId: "existing-version", repairPassIndex: 1 }),
      await fastPathArgs(decidedInput({ campaignDraftPhotos: photos, campaignEffects })),
    ]) {
      expect(args).not.toHaveProperty("campaignFirstBuild");
      expect(args).not.toHaveProperty("campaignDraftPhotos");
      expect(args).not.toHaveProperty("pinnedFiles");
    }
  });
});

// L4 PR F: only the sketch build's first version hands its pinned file to finalize.
describe("the sketch build's pinned file → finalize", () => {
  const pinned = { path: "lib/site-effects.ts", content: "export const siteEffects = {} as const;" };
  const sketchBuild = {
    preparation: { id: "prep:" + "b".repeat(64), revision: 2, digest: "a".repeat(64) },
    pinnedFiles: [pinned], expect: {}, sourcesDigest: null,
  } as unknown as NonNullable<GenerationFinalizeInput["sketchBuild"]>;
  async function fastPathArgs(input: GenerationFinalizeInput, extra: Record<string, unknown> = {}) {
    const stop = new Error("mocked finalize boundary");
    const prepare = vi.spyOn(fastPath, "runFinalizeFastPath").mockRejectedValue(stop);
    try {
      await expect(finalizeAndSaveVersion({ accumulatedContent: "<main>Kafé</main>", chatId: "sketch-pins", model: "gpt-5.4",
        resolvedScaffold: null, urlMap: {}, startedAt: Date.now(), runAutofix: false, generationInput: input, ...extra,
      })).rejects.toBe(stop);
      return prepare.mock.calls[0]![0];
    } finally { prepare.mockRestore(); }
  }

  it("hands the frozen file on in the first build", async () => {
    expect((await fastPathArgs(decidedInput({ sketchBuild }))).pinnedFiles).toEqual([pinned]);
  });

  it("hands nothing on with a base version, in a repair of a version, or without a sketch", async () => {
    const previousFiles = [{ path: "app/page.tsx", content: "export default function Page(){return null}", language: "tsx" }];
    for (const args of [
      await fastPathArgs(decidedInput({ sketchBuild }), { previousFiles, previousVersionId: "base-version" }),
      await fastPathArgs(decidedInput({ sketchBuild }), { targetVersionId: "existing-version", repairPassIndex: 1 }),
      await fastPathArgs(decidedInput()),
    ]) expect(args).not.toHaveProperty("pinnedFiles");
  });
});

// L4 PR G: the sketch receipt is saved on the version's message, beside the other receipts.
describe("the sketch receipt → the saved version", () => {
  const sketchPlan = planSketchBuild(acceptanceFrozen(), { dossierFor: sketchDossierResolver(getAllDossiers()) })!;
  const sketchBuild = { preparation: sketchPlan.preparation, pinnedFiles: sketchPlan.pinnedFiles,
    expect: sketchPlan.expect, sourcesDigest: null };
  const page = { path: "app/page.tsx", content: 'export default function Page(){return <section data-sajtmaskin-part="p1" />}', language: "tsx" };
  const lightbox = { path: "components/gallery-lightbox.tsx", content: "export function GalleryLightbox(){return null}", language: "tsx" };
  const effects = { path: "lib/site-effects.ts", content: sketchPlan.pinnedFiles[0].content, language: "ts" };
  const pinnedOutcome = { path: "lib/site-effects.ts", digest: "c".repeat(64), restored: true };

  async function saved(input: GenerationFinalizeInput, extra: Record<string, unknown> = {}) {
    const files = [page, lightbox, effects];
    const stop = new Error("mocked version writer boundary");
    const prepare = vi.spyOn(fastPath, "runFinalizeFastPath").mockResolvedValue({
      contentForVersion: "```tsx file=app/page.tsx\nexport default function Page(){return null}\n```",
      filesJson: JSON.stringify(files), preflightResult: { postMergeFixes: [], previewStart: { canStartPreview: true } },
      preflightIssues: [], preflightFileCount: files.length, previewBlockingReason: null, finalizedFilesForPreview: files,
      scaffoldRetry: null, verifierBlockingFindings: [], rejectedShrinks: [], rejectedStructural: [],
      selectedDossierEnvKeys: [], crossFileStubs: [], stepTelemetry: {}, repairLedger: { exportInvocations: () => [] },
      pinnedFiles: [pinnedOutcome],
    } as never);
    const create = vi.spyOn(chatRepo, "addAssistantMessageAndCreateDraftVersion").mockRejectedValue(stop);
    const update = vi.spyOn(chatRepo, "addAssistantMessageAndUpdateExistingVersion").mockRejectedValue(stop);
    try {
      await expect(finalizeAndSaveVersion({ accumulatedContent: "Generated explanation", chatId: "sketch-receipt", model: "gpt-5.4",
        resolvedScaffold: null, urlMap: {}, startedAt: Date.now(), runAutofix: false, generationInput: input, ...extra,
      })).rejects.toBe(stop);
      const [call] = [...create.mock.calls.map((args) => ({ content: String(args[1]), options: args[3] })),
        ...update.mock.calls.map((args) => ({ content: String(args[2]), options: args[4] }))];
      return call!;
    } finally { prepare.mockRestore(); create.mockRestore(); update.mockRestore(); }
  }

  it("saves the receipt on the first version: a clicked function's file no page imports is file_only", async () => {
    const lightboxEntry = getDossierById("gallery-lightbox")!;
    const { options } = await saved(decidedInput({ sketchBuild,
      dossierSelection: { selected: [{ entry: lightboxEntry, reason: "capability-match", configured: true }], poolSize: 1, byCapability: {} } as never }));
    const receipt = readSketchBuildReceipt(options?.uiParts);
    expect(receipt).toMatchObject({ checked: true, preparation: sketchPlan.preparation, pinned: [pinnedOutcome] });
    expect(receipt!.functions).toContainEqual({ id: "gallery-lightbox", label: lightboxEntry.label, use: "file_only",
      paths: ["components/gallery-lightbox.tsx"] });
    expect(receipt!.parts.find((part) => part.id === "p1")).toMatchObject({ use: "on_page" });
    expect(receipt!.parts.find((part) => part.id === "p14")).toMatchObject({ use: "missing" });
  });

  // F5 on #2263: the autofix repair runs on the follow-up's input, without
  // `sketchBuild`. The runner leaves the repair's receipt to the version
  // writer (`refreshSketchReceiptPart` in versions.ts), which checks the
  // replaced message's receipt again against the repaired files.
  it("never writes a receipt on an in-place repair or on a build without a sketch", async () => {
    const repair = { targetVersionId: "existing-version", repairPassIndex: 1 };
    expect((await saved(decidedInput(), repair)).options).not.toHaveProperty("uiParts");
    expect((await saved(decidedInput({ sketchBuild }), repair)).options).not.toHaveProperty("uiParts");
    expect((await saved(decidedInput())).options).not.toHaveProperty("uiParts");
  });

  it("a broken expectation gives an unverified receipt, never a stopped save", async () => {
    const broken = { ...sketchBuild, expect: {} } as unknown as NonNullable<GenerationFinalizeInput["sketchBuild"]>;
    const { options } = await saved(decidedInput({ sketchBuild: broken }));
    expect(readSketchBuildReceipt(options?.uiParts)).toMatchObject({ checked: false, parts: [] });
  });

  // The follow-up also changed the page, so a version is saved. Put back as
  // its only change, the follow-up saves no copy of its base
  // (`runner-change-not-applied.test.ts`).
  it("a follow-up whose change to the effect list was put back says so", async () => {
    const previousFiles = [{ ...page, content: "export default function Page(){return <section />}" }, lightbox, effects];
    const followUp = decidedInput({ buildSpec: { ...decidedInput().buildSpec, generationMode: "followUp" } as never });
    const { content } = await saved(followUp, { previousFiles, previousVersionId: "base-version" });
    expect(content).toContain(SITE_EFFECTS_KEPT_NOTE);
    expect((await saved(decidedInput({ sketchBuild }))).content).not.toContain(SITE_EFFECTS_KEPT_NOTE);
  });
});

// D2, F2 on #2163: the safe default's flag goes from the build session's meta
// to the receipt the customer reads; without it the card stays away.
describe("safe default → the customer's card", () => {
  it.each([
    [{ reason: "timeout" as const }, true],
    [undefined, false],
  ])("carries interpretationFallback %o from the session meta to the receipt", async (fallback, expectsNote) => {
    const input = decidedInput();
    const orchestrationStreamMeta = buildOwnEngineGenerationStreamMeta({
      orchestrationBase: {
        preGenerationContracts: input.preGenerationContracts,
        capabilities: {},
        ...(fallback && { interpretationFallback: fallback }),
      } as never,
      strategyMeta: {} as never,
      buildSpec: input.buildSpec,
      routeVariant: "follow-up",
    } as never);
    const stop = new Error("mocked receipt boundary");
    // A receipt needs at least one file; with none there is no card either.
    const file = { path: "app/page.tsx", content: "export default function Page(){return null}", language: "tsx" };
    const prepare = vi.spyOn(fastPath, "runFinalizeFastPath").mockResolvedValue({
      contentForVersion: "```tsx file=app/page.tsx\nexport default function Page(){return null}\n```",
      filesJson: JSON.stringify([file]), preflightResult: { postMergeFixes: [], previewStart: { canStartPreview: true } },
      preflightIssues: [], preflightFileCount: 1, previewBlockingReason: null, finalizedFilesForPreview: [file],
      scaffoldRetry: null, verifierBlockingFindings: [], rejectedShrinks: [], rejectedStructural: [],
      selectedDossierEnvKeys: [], crossFileStubs: [], stepTelemetry: {}, repairLedger: { exportInvocations: () => [] },
    } as never);
    const save = vi.spyOn(chatRepo, "addAssistantMessageAndCreateDraftVersion").mockRejectedValue(stop);
    try {
      await expect(finalizeAndSaveVersion({ accumulatedContent: "Generated explanation", chatId: "safe-default", model: "gpt-5.4",
        resolvedScaffold: null, urlMap: {}, startedAt: Date.now(), runAutofix: false, generationInput: input,
        orchestrationStreamMeta,
      })).rejects.toBe(stop);
      expect(save).toHaveBeenCalledTimes(1);
      const content = String(save.mock.calls[0][1]);
      expect(content.includes(CAPABILITIES_NOT_ADDED_NOTE.init)).toBe(expectsNote);
      expect(hasCapabilitiesNotAddedNote(content)).toBe(expectsNote);
    } finally { prepare.mockRestore(); save.mockRestore(); }
  });
});

describe("decided generation input → finalize", () => {
  it("uses the exact selected entries despite malformed or conflicting metadata", () => {
    const entry = { ...getDossierById("stripe-checkout")!, label: "Decided Stripe" };
    const input = decidedInput({
      dossierSelection: {
        selected: [{ entry, reason: "capability-match", configured: false }],
        poolSize: 1,
        byCapability: { payments: [entry.id] },
      },
    });
    const result = resolveFinalizeDossierContext(
      { selectedDossierIds: null, requestedCapabilities: ["auth"], removedCapabilities: ["payments"] },
      input,
    );
    expect(result.selectedDossiers[0]).toBe(entry);
    expect(result.selectedDossierIds).toEqual(["stripe-checkout"]);
    expect(result.requestedCapabilities).toEqual(["payments"]);
  });

  it.each([undefined, null, { selected: [], poolSize: 0, byCapability: {} }])(
    "does not select from metadata when the modern selection is %j",
    (dossierSelection) => {
      const result = resolveFinalizeDossierContext(
        { selectedDossierIds: ["stripe-checkout"], requestedCapabilities: ["payments"] },
        decidedInput({ dossierSelection }),
      );
      expect(result).toEqual({ selectedDossiers: [], selectedDossierIds: [], requestedCapabilities: [] });
    },
  );

  it("keeps decided removals separate from stale metadata and treats [] as authoritative", () => {
    const previousFiles = [
      { path: "components/checkout-button.tsx" },
      { path: "app/api/checkout-session/route.ts" },
      { path: "components/integration-config-notice.tsx" },
    ];
    const meta = { removedCapabilities: ["auth"], removedDossierIds: ["clerk-auth"] };
    const input = decidedInput({ removedCapabilities: ["payments"], removedDossierIds: ["stripe-checkout"] });
    expect(resolveRemovedDossiersFromStreamMeta(meta, previousFiles, input).map((d) => d.id))
      .toEqual(["stripe-checkout"]);
    expect(resolveRemovedDossiersFromStreamMeta(meta, previousFiles, { ...input, removedDossierIds: [] }))
      .toEqual([]);
    expect(resolveRemovedDossiersFromStreamMeta(meta, previousFiles, decidedInput({ removedCapabilities: undefined })))
      .toEqual([]);
  });

  it.each(["chosen-variant", null])(
    "threads variant %j, empty routes and scaffold-less input into the real runner",
    async (variantId) => {
      const lookFontPair = { heading: "Playfair Display", body: "Inter" };
      const input = decidedInput({ variantId, lookFontPair });
      const stop = new Error("captured before project checks and persistence");
      const autofix = vi.spyOn(prePhases, "runAutofixPrePhase");
      const prepare = vi.spyOn(fastPath, "runFinalizeFastPath").mockRejectedValueOnce(stop);
      try {
        await expect(finalizeAndSaveVersion({
          accumulatedContent: "<main>Generated</main>",
          chatId: "decided-input",
          model: "gpt-5.4",
          resolvedScaffold: null,
          urlMap: {},
          startedAt: Date.now(),
          runAutofix: false,
          generationInput: input,
          routePlan: { ...input.routePlan, routes: [{ path: "/stale", name: "Old", intent: "old", required: true }] },
          orchestrationStreamMeta: { selectedDossierIds: ["stripe-checkout"], variantId: "stale-variant" },
        })).rejects.toBe(stop);
        expect(autofix).toHaveBeenCalledWith(expect.objectContaining({ variantId, lookFontPair, selectedDossierIds: [] }));
        const call = prepare.mock.calls.at(-1)?.[0];
        expect(call?.routePlan).toBe(input.routePlan);
        expect(call?.orchestrationContract).toBe(input.orchestrationContract);
        expect(call?.buildSpec).toBe(input.buildSpec);
        expect(call?.resolvedScaffold).toBeNull();
        expect(call?.selectedDossiers).toEqual([]);
        expect(call?.repairScopeId).toBe("decided-lineage:root");
      } finally {
        autofix.mockRestore();
        prepare.mockRestore();
      }
    },
  );

  it("hands the customer's «AI-bilder» switch to the finalize, off unless it is on (B1)", async () => {
    const stop = new Error("captured before project checks and persistence");
    const prepare = vi.spyOn(fastPath, "runFinalizeFastPath").mockRejectedValue(stop);
    const run = (generationInput: GenerationFinalizeInput) => finalizeAndSaveVersion({
      accumulatedContent: "<main>Generated</main>", chatId: "decided-ai-image", model: "gpt-5.4",
      resolvedScaffold: null, urlMap: {}, startedAt: Date.now(), runAutofix: false, generationInput,
    });
    try {
      for (const imageGenerations of [false, undefined, true]) {
        await expect(run(decidedInput({ imageGenerations }))).rejects.toBe(stop);
        expect(prepare.mock.calls.at(-1)?.[0].imageGenerations).toBe(imageGenerations === true);
        expect(prepare.mock.calls.at(-1)?.[0]).not.toHaveProperty("openingAiImage");
      }
      // BILD 2 B: the build's prefetching creator reaches the finalize's image step.
      const openingAiImage = vi.fn();
      await expect(finalizeAndSaveVersion({
        accumulatedContent: "<main>Generated</main>", chatId: "decided-ai-image", model: "gpt-5.4",
        resolvedScaffold: null, urlMap: {}, startedAt: Date.now(), runAutofix: false,
        generationInput: decidedInput({ imageGenerations: true }), openingAiImage,
      })).rejects.toBe(stop);
      expect(prepare.mock.calls.at(-1)?.[0].openingAiImage).toBe(openingAiImage);
    } finally {
      prepare.mockRestore();
    }
  });

  it("hands the Företagsuppgifter codegen got to the contact scan (H15)", async () => {
    const businessFacts = {
      hours: { mode: "unspecified" as const, week: null },
      contact: { phone: "018-12 34 56", email: null, orgNumber: null, address: null },
      lastSetAt: "2026-12-06T10:00:00.000Z",
    };
    const stop = new Error("captured before project checks and persistence");
    const prepare = vi.spyOn(fastPath, "runFinalizeFastPath").mockRejectedValue(stop);
    const run = (generationInput: GenerationFinalizeInput) => finalizeAndSaveVersion({
      accumulatedContent: "<main>Generated</main>", chatId: "decided-facts", model: "gpt-5.4",
      resolvedScaffold: null, urlMap: {}, startedAt: Date.now(), runAutofix: false, generationInput,
    });
    try {
      await expect(run(decidedInput({ businessFacts }))).rejects.toBe(stop);
      expect(prepare.mock.calls.at(-1)?.[0].businessFacts).toBe(businessFacts);
      await expect(run(decidedInput())).rejects.toBe(stop);
      expect(prepare.mock.calls.at(-1)?.[0]).not.toHaveProperty("businessFacts");
    } finally {
      prepare.mockRestore();
    }
  });
});

/**
 * Regressionstest för Wave 6 verbatim-policy:
 *
 * Bevisar att `resolveSelectedDossiersFromStreamMeta` faktiskt löser fram
 * dossier-entries från orchestrationStreamMeta. Detta är pricken över i:et
 * för spår 4 (dossier hard/soft enforcement) — utan denna trådning körs
 * `applyDossierVerbatimPolicy` med tom array och verbatim-restore blir
 * de facto avstängd i produktion (vilket var review-fyndet i c538d89a0).
 */
describe("resolveSelectedDossiersFromStreamMeta — orchestration → finalize trådning", () => {
  it("returnerar tom array när capabilities saknas i streamMeta", () => {
    expect(resolveSelectedDossiersFromStreamMeta(null)).toEqual([]);
    expect(resolveSelectedDossiersFromStreamMeta(undefined)).toEqual([]);
    expect(resolveSelectedDossiersFromStreamMeta({})).toEqual([]);
    expect(resolveSelectedDossiersFromStreamMeta({ capabilities: {} })).toEqual([]);
  });

  it("föredrar explicit selectedDossierIds från orchestration framför capability-replay", () => {
    const result = resolveSelectedDossiersFromStreamMeta({
      selectedDossierIds: ["stripe-checkout"],
      requestedCapabilities: ["visual-3d"],
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe("stripe-checkout");
    expect(result[0]?.capability).toBe("payments");
  });

  it("treats an explicitly empty dossier selection as authoritative", () => {
    const result = resolveSelectedDossiersFromStreamMeta({
      selectedDossierIds: [],
      requestedCapabilities: ["booking"],
      briefSummary: { requestedCapabilities: ["booking"] },
    });
    expect(result).toEqual([]);
  });

  it("does not replay capability defaults for valid unknown or partially known explicit ids", () => {
    expect(
      resolveSelectedDossiersFromStreamMeta({
        selectedDossierIds: ["dossier-that-does-not-exist"],
        requestedCapabilities: ["auth"],
      }),
    ).toEqual([]);
    expect(
      resolveSelectedDossiersFromStreamMeta({
        selectedDossierIds: ["supabase-auth", "dossier-that-does-not-exist"],
        requestedCapabilities: ["auth", "payments"],
      }).map((entry) => entry.id),
    ).toEqual(["supabase-auth"]);
  });

  it("keeps removed capabilities out of an authoritative explicit selection", () => {
    expect(
      resolveSelectedDossiersFromStreamMeta({
        selectedDossierIds: ["stripe-checkout"],
        requestedCapabilities: ["payments"],
        removedCapabilities: ["payments"],
      }),
    ).toEqual([]);
  });

  it.each([null, { id: "clerk-auth" }, ["clerk-auth", 7]])(
    "fails closed for malformed present selectedDossierIds metadata: %j",
    (selectedDossierIds) => {
      expect(() =>
        resolveSelectedDossiersFromStreamMeta({
          selectedDossierIds,
          requestedCapabilities: ["auth"],
        }),
      ).toThrow("selectedDossierIds");
    },
  );

  it("derives autofix inputs from explicit entries only and preserves absent legacy fallback", () => {
    expect(
      resolveFinalizeDossierContext({
        selectedDossierIds: ["supabase-auth", "dossier-that-does-not-exist"],
        requestedCapabilities: ["auth", "payments"],
      }),
    ).toMatchObject({
      selectedDossierIds: ["supabase-auth"],
      requestedCapabilities: ["auth"],
    });
    expect(
      resolveFinalizeDossierContext({
        selectedDossierIds: [],
        requestedCapabilities: ["auth"],
      }),
    ).toMatchObject({ selectedDossierIds: [], requestedCapabilities: [] });
    expect(
      resolveFinalizeDossierContext({ requestedCapabilities: ["auth"] }),
    ).toMatchObject({ selectedDossierIds: undefined, requestedCapabilities: ["auth"] });
  });

  it("faller tillbaka till requestedCapabilities när selectedDossierIds saknas", () => {
    const result = resolveSelectedDossiersFromStreamMeta({
      requestedCapabilities: ["visual-3d"],
    });
    expect(result.length).toBeGreaterThan(0);
    expect(result[0]?.id).toBe("three-fiber-canvas");
  });

  it("returnerar dossier entries när requestedCapabilities matchar visual-3d", () => {
    const result = resolveSelectedDossiersFromStreamMeta({
      requestedCapabilities: ["visual-3d"],
    });
    expect(result.length).toBeGreaterThan(0);
    expect(result[0]?.id).toBe("three-fiber-canvas");
    expect(result[0]?.class).toBe("soft");
    expect(result[0]?.codeFidelity).toBe("rewritable");
  });

  it("härleder visual-3d från capabilities.needs3D=true (legacy-format)", () => {
    const result = resolveSelectedDossiersFromStreamMeta({
      capabilities: { needs3D: true },
    });
    expect(result.length).toBeGreaterThan(0);
    expect(result[0]?.id).toBe("three-fiber-canvas");
  });

  it("läser även från briefSummary.requestedCapabilities", () => {
    const result = resolveSelectedDossiersFromStreamMeta({
      briefSummary: {
        requestedCapabilities: ["visual-3d"],
      },
    });
    expect(result.length).toBeGreaterThan(0);
    expect(result[0]?.id).toBe("three-fiber-canvas");
  });

  it("mergar top-level och briefSummary capabilities för legacy-replay", () => {
    const result = resolveSelectedDossiersFromStreamMeta({
      requestedCapabilities: ["visual-3d"],
      briefSummary: {
        requestedCapabilities: ["payments"],
      },
    });
    const ids = result.map((entry) => entry.id);
    expect(ids).toContain("three-fiber-canvas");
    expect(ids).toContain("stripe-checkout");
  });

  it("låter removedCapabilities vinna över stale explicit ids och brief replay", () => {
    const result = resolveSelectedDossiersFromStreamMeta({
      selectedDossierIds: ["stripe-checkout"],
      requestedCapabilities: [],
      removedCapabilities: ["payments"],
      briefSummary: {
        requestedCapabilities: ["payments"],
      },
    });
    expect(result).toEqual([]);
  });

  it("ignorerar tomma/whitespace strings i requestedCapabilities", () => {
    const result = resolveSelectedDossiersFromStreamMeta({
      requestedCapabilities: ["", "   ", "visual-3d", ""],
    });
    expect(result.length).toBeGreaterThan(0);
    expect(result[0]?.id).toBe("three-fiber-canvas");
  });

  it("returnerar tom array för okänd capability", () => {
    const result = resolveSelectedDossiersFromStreamMeta({
      requestedCapabilities: ["nonexistent-capability-xyz"],
    });
    expect(result).toEqual([]);
  });
});

// Prod chat 92c84c88: "Interaktivt spel" was selected once on a slogan and
// then stayed selected (capabilities only grow). The receipt said "Jag lade
// till byggblocket Interaktivt spel" on five turns; the site never had a game.
describe("resolveTurnSummaryDossierLabels", () => {
  const stripe = getDossierById("stripe-checkout")!;
  const game = getDossierById("interactive-game-loop")!;
  const stripeFiles = [
    { path: "components/checkout-button.tsx" },
    { path: "app/api/checkout-session/route.ts" },
    { path: "components/integration-config-notice.tsx" },
  ];
  const page = { path: "app/page.tsx" };

  it("names every selected block on the first build", () => {
    expect(
      resolveTurnSummaryDossierLabels({
        isFollowUp: false,
        selectedDossiers: [stripe, game],
        files: [page],
        previousFiles: null,
      }),
    ).toEqual([stripe.label, game.label]);
  });

  it("names a block on the follow-up that brings its files into the site", () => {
    expect(
      resolveTurnSummaryDossierLabels({
        isFollowUp: true,
        selectedDossiers: [stripe],
        files: [page, ...stripeFiles],
        previousFiles: [page],
      }),
    ).toEqual([stripe.label]);
  });

  it("does not repeat a block whose files were already there", () => {
    expect(
      resolveTurnSummaryDossierLabels({
        isFollowUp: true,
        selectedDossiers: [stripe],
        files: [page, ...stripeFiles],
        previousFiles: [page, ...stripeFiles],
      }),
    ).toEqual([]);
  });

  it("does not claim a block that left no files in the site", () => {
    expect(
      resolveTurnSummaryDossierLabels({
        isFollowUp: true,
        selectedDossiers: [game],
        files: [page, { path: "components/site-header.tsx" }],
        previousFiles: [page, { path: "components/site-header.tsx" }],
      }),
    ).toEqual([]);
  });
});

describe("resolveRemovedDossiersFromStreamMeta", () => {
  it("resolves explicit removed dossier ids from orchestration", () => {
    const result = resolveRemovedDossiersFromStreamMeta(
      {
        removedCapabilities: ["payments"],
        removedDossierIds: ["stripe-checkout"],
      },
      [],
    );
    expect(result.map((entry) => entry.id)).toEqual(["stripe-checkout"]);
  });

  it("falls back to previous-file evidence when ids are unavailable", () => {
    const result = resolveRemovedDossiersFromStreamMeta(
      { removedCapabilities: ["payments"] },
      [
        { path: "components/checkout-button.tsx" },
        { path: "app/api/checkout-session/route.ts" },
        { path: "components/integration-config-notice.tsx" },
      ],
    );
    expect(result.map((entry) => entry.id)).toEqual(["stripe-checkout"]);
  });
});

describe("resolveExistingDossierCoreFromStreamMeta", () => {
  it("preserves proven old Clerk on a Stripe-only follow-up without inherited auth metadata", () => {
    const result = resolveExistingDossierCoreFromStreamMeta(
      {
        selectedDossierIds: ["stripe-checkout"],
        contractIntegrations: [
          {
            kind: "payment",
            providerKey: "stripe",
            dossierCapability: "payments",
            provider: "Stripe",
            name: "Stripe",
            reason: "Payment follow-up",
            status: "chosen",
          },
        ],
      },
      [
        {
          path: "middleware.ts",
          content: 'import { clerkMiddleware } from "@clerk/nextjs/server"; // older bytes',
        },
        { path: "components/auth-buttons.tsx", content: "older buttons" },
        { path: "components/clerk-provider-shell.tsx", content: "older shell" },
        {
          path: "package.json",
          content: JSON.stringify({ dependencies: { "@clerk/nextjs": "^6.0.0" } }),
        },
      ],
    );

    expect(result.preservedDossiers.map((dossier) => dossier.id)).toEqual(["clerk-auth"]);
    expect(result.migrationRequired).toBe(false);
  });

  it("preserves divergent existing Clerk bytes without re-selecting Clerk from an explicit empty list", () => {
    const streamMeta = {
      selectedDossierIds: [],
      requestedCapabilities: ["auth"],
      contractIntegrations: [
        {
          kind: "payment",
          providerKey: "stripe",
          dossierCapability: "payments",
          provider: "Stripe",
          name: "Stripe",
          reason: "Unrelated follow-up",
          status: "chosen",
        },
      ],
    };
    const previousFiles = [
      {
        path: "middleware.ts",
        content: 'import { clerkMiddleware } from "@clerk/nextjs/server"; // older bytes',
        language: "ts" as const,
      },
      {
        path: "components/auth-buttons.tsx",
        content: "export const AuthButtons = () => null; // older bytes",
        language: "tsx" as const,
      },
      {
        path: "components/clerk-provider-shell.tsx",
        content: "export const ClerkProviderShell = () => null; // older bytes",
        language: "tsx" as const,
      },
      {
        path: "package.json",
        content: JSON.stringify({ dependencies: { "@clerk/nextjs": "^6.0.0" } }),
        language: "json" as const,
      },
    ];
    const selectedDossiers = resolveSelectedDossiersFromStreamMeta(streamMeta);
    const existingCore = resolveExistingDossierCoreFromStreamMeta(streamMeta, previousFiles);
    const generatedFiles = [
      {
        path: "middleware.ts",
        content: "export const middleware = 'rewritten';",
        language: "ts" as const,
      },
      {
        path: "app/page.tsx",
        content: "export default function Page() { return null; }",
        language: "tsx" as const,
      },
    ];
    const result = mergeGeneratedProjectFiles({
      chatId: "authoritative-empty-selection",
      originalFilesJson: JSON.stringify(generatedFiles),
      generatedFiles,
      resolvedScaffold: null,
      previousFiles,
      selectedDossiers,
      preservedDossiers: existingCore.preservedDossiers,
    });
    const merged = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;

    expect(selectedDossiers).toEqual([]);
    expect(existingCore.preservedDossiers.map((dossier) => dossier.id)).toEqual(["clerk-auth"]);
    expect(merged.find((file) => file.path === "middleware.ts")?.content).toContain(
      "older bytes",
    );
    expect(merged.filter((file) => file.path === "middleware.ts")).toHaveLength(1);
  });
});
