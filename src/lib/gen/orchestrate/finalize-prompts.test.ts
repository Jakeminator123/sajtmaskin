import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InferredCapabilities } from "../capability-inference";
import type { FollowUpIntentMode } from "../follow-up-intent-types";
import {
  mergePersistedOrchestrationSnapshots,
  sanitizeOrchestrationSnapshotForStorage,
} from "../orchestration-snapshot";
import { serializePackageForDump } from "../generation-input-package";
import { VARIANT_TEMPLATE_STYLE_REFERENCE_PURPOSE } from "../request-metadata";
import type { VariantTemplateInspiration } from "../scaffold-variants";
import { SCAFFOLD_OFF_BASELINE_ID } from "../scaffolds/types";

const inspirationMocks = vi.hoisted(() => {
  const fixture: VariantTemplateInspiration = {
    templateId: "k3-redesign-fixture",
    title: "K3 Redesign Fixture",
    category: "landing-pages",
    archiveUrl: "https://cdn.example.com/k3.zip",
    stillImageUrl: "https://cdn.example.com/k3-still.png",
    structuralReferences: [
      {
        path: "app/page.tsx",
        language: "tsx",
        reason: "primary-page",
        excerpt: "export default function Page() { return <main />; }",
      },
    ],
  };
  return {
    fixture,
    resolve: vi.fn<typeof import("../scaffold-variants").resolveVariantTemplateInspirationWithDecision>(),
  };
});

/** The options each `buildDynamicContext` call got, so a test can see what finalize passed on. */
const dynamicContextCalls = vi.hoisted(() => [] as Array<{ campaignFirstBuild?: boolean }>);

vi.mock("../system-prompt", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../system-prompt")>();
  return {
    ...actual,
    buildDynamicContext: (options: Parameters<typeof actual.buildDynamicContext>[0]) => {
      dynamicContextCalls.push(options);
      return actual.buildDynamicContext(options);
    },
    composeEngineSystemPrompt: (dynamicContext: string) => dynamicContext,
  };
});

vi.mock("../scaffold-variants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../scaffold-variants")>();
  return {
    ...actual,
    resolveVariantTemplateInspirationWithDecision: inspirationMocks.resolve,
  };
});

// The real `openingAiImageAvailable` runs; only the image keys are stubbed.
const openingImageMocks = vi.hoisted(() => ({
  credentials: vi.fn((): { apiKey: string; blobToken: string } | null => null),
}));
vi.mock("@/lib/media/image-generation-provider", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/media/image-generation-provider")>(),
  getImageGenerationCredentials: openingImageMocks.credentials,
}));

// Testa den riktiga keyword-matchningen utan nätberoende till Blob/OpenAI.
// Embedding-matchningen har egna tester i scaffold-variants/matcher.test.ts.
vi.mock("@/lib/gen/embeddings/embeddings-storage", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("@/lib/gen/embeddings/embeddings-storage")
  >();
  return { ...actual, loadEmbeddingsArtifact: vi.fn(async () => null) };
});

import {
  finalizeOrchestrationPrompts,
  shouldResolveVariantTemplateInspiration,
  subordinateTemplateToCampaignDraft,
} from "./finalize-prompts";
import { resolveOrchestrationBase } from "./resolve-base";
import { buildGenerationInputPackage } from "./generation-package";
import {
  DRAFT_OPENING_PHOTO_INSTRUCTION, OPENING_PHOTO_SLOT_INSTRUCTION, OPENING_PHOTO_SLOT_URL, resolveBuildDesignPlan,
} from "../build-spec/design-plan";
import { plansOpeningImagePrefetch, startOpeningImagePrefetch } from "../post-process/opening-image-prefetch";
import { FEATURES } from "@/lib/config";

const noCapabilities: InferredCapabilities = {
  needsMotion: false,
  needs3D: false,
  needsPhysics: false,
  needsParallax: false,
  needsPayments: false,
  needsCharts: false,
  needsDatabase: false,
  needsAuth: false,
  needsAppShell: false,
  needsDataUI: false,
  needsForms: false,
  needsEcommerce: false,
  needsCarousel: false,
  needsPremiumVisuals: false,
  needsCalendar: false,
  needsCommandSearch: false,
  needsThemeToggle: false,
};

const REGULAR_FOLLOW_UP_INTENTS = [
  "clear-refine",
  "capability-add",
  "capability-modify",
  "neutral",
] as const satisfies readonly FollowUpIntentMode[];

function followUpInput(overrides: Record<string, unknown> = {}) {
  return {
    prompt: "Byt hero-rubriken till Välkommen",
    buildIntent: "website" as const,
    generationMode: "followUp" as const,
    followUpIntent: "clear-refine" as FollowUpIntentMode,
    persistedScaffoldId: "landing-page",
    persistedVariantId: "editorial-lux",
    previousFilesCount: 12,
    existingRoutePaths: ["/"],
    embeddingScaffoldMatch: false,
    capabilities: noCapabilities,
    ...overrides,
  };
}

async function finalizeFollowUp(overrides: Record<string, unknown> = {}) {
  const input = followUpInput(overrides);
  const base = await resolveOrchestrationBase(input);
  return finalizeOrchestrationPrompts(base, input);
}

describe("explicit contact in generator prompts", () => {
  it.each([
    { mode: "init", original: "Bygg Tenn & Tons startsida och visa kontakt via verkstad@tennochton.example.", expected: "verkstad@tennochton.example" },
    { mode: "followUp", original: "Byt kontaktmejlen från verkstad@tennochton.example till service@tennochton.example som klickbar e-postadress.", expected: "service@tennochton.example" },
    { mode: "followUp", original: "Byt kontaktmejlen: hej@firman.se", expected: "hej@firman.se" },
    { mode: "followUp", original: "Ändra e-postadressen: hej@firman.se", expected: "hej@firman.se" },
  ] as const)("carries the exact original address through $mode assembly", async ({ mode, original, expected }) => {
    const input = {
      ...followUpInput(mode === "init" ? { previousFilesCount: 0 } : {}),
      generationMode: mode,
      rawPrompt: "Visa kontakt via rewritten@example.com.",
      originalCustomerPrompt: original,
    };
    const base = await resolveOrchestrationBase(input);
    if (mode === "init") inspirationMocks.resolve.mockReturnValueOnce({
      inspiration: inspirationMocks.fixture,
      decision: { status: "selected", templateId: inspirationMocks.fixture.templateId, reason: "Testval." },
    });
    const { engineSystemPrompt } = await finalizeOrchestrationPrompts(base, input);
    expect(engineSystemPrompt).toContain("## Explicit customer contact address");
    expect(engineSystemPrompt).toContain("Show " + JSON.stringify(expected) + " as visible, readable text");
    expect(engineSystemPrompt).not.toContain('Show "rewritten@example.com" as visible');
  });
});

// AIBILDSPILL: the opening's AI image starts with the code only when this
// prompt asks for its photo slot. With the flag off the prompt is as before.
describe("the opening's photo slot in the code prompt", () => {
  const FALLBACK_LINE = "If the opening has no selected source, use its graphic or typographic fallback.";
  const composition = {
    direction: "image-led" as const, opening: "Verkstaden i arbete", primaryAction: "Boka service",
    visualRole: "Verkstadsfotot bär öppningen", mobile: "Rubrik, knapp, foto", sectionOrder: ["Verkstaden", "Tjänster"],
    rhythm: "Lugn öppning", signature: "Verktygsvagnen återkommer",
  };
  const features = FEATURES as { aiOpeningImage: boolean };
  const flagBefore = features.aiOpeningImage;
  // Like the first build's caller (`create-chat-stream-post.ts`), the input
  // carries no chat id: the chat is created after the prompt is written.
  async function finalizeImageLed(overrides: Record<string, unknown> = {}, designPlan = imageLedPlan()) {
    const input = {
      ...followUpInput({ previousFilesCount: 0 }),
      generationMode: "init" as const,
      prompt: "En hemsida för vår bilverkstad",
      imageGenerations: true,
      ...overrides,
    };
    const base = await resolveOrchestrationBase(input);
    return finalizeOrchestrationPrompts({ ...base, buildSpec: { ...base.buildSpec, designPlan } }, input);
  }
  function imageLedPlan() {
    return resolveBuildDesignPlan({
      brief: {
        brandName: "Verkstaden", primaryCallToAction: "Boka service", designCompositions: [composition],
        imagery: { needsImages: true, suggestedSubjects: ["Bilverkstad med verktygsvagn"] },
      },
      decisions: [], excludedCapabilities: [], assets: [], routes: ["/"], mode: "init", considerCompositions: true,
    });
  }

  beforeEach(() => {
    features.aiOpeningImage = true;
    openingImageMocks.credentials.mockReturnValue({ apiKey: "k", blobToken: "b" });
    inspirationMocks.resolve.mockReturnValue({
      inspiration: null, decision: { status: "skipped", templateId: null, reason: "Testval." },
    });
  });
  afterEach(() => {
    features.aiOpeningImage = flagBefore;
    openingImageMocks.credentials.mockReset().mockReturnValue(null);
    inspirationMocks.resolve.mockReset();
  });

  it("asks for the slot in a first build, whose chat does not exist yet", async () => {
    const { engineSystemPrompt } = await finalizeImageLed();
    expect(engineSystemPrompt).toContain(OPENING_PHOTO_SLOT_INSTRUCTION);
    expect(engineSystemPrompt).not.toContain(FALLBACK_LINE);
  });

  it("keeps the graphic fallback with the flag off, without the switch or keys, and for a customer's named photo", async () => {
    const prompts = [await finalizeImageLed({ prompt: "Använd https://unsplash.com/photos/abc-XYZ123def45 som hero" })];
    prompts.push(await finalizeImageLed({ imageGenerations: false }));
    openingImageMocks.credentials.mockReturnValue(null);
    prompts.push(await finalizeImageLed());
    features.aiOpeningImage = false;
    openingImageMocks.credentials.mockReturnValue({ apiKey: "k", blobToken: "b" });
    prompts.push(await finalizeImageLed());
    for (const { engineSystemPrompt } of prompts) {
      expect(engineSystemPrompt).toContain(FALLBACK_LINE);
      expect(engineSystemPrompt).not.toContain(OPENING_PHOTO_SLOT_URL);
    }
  });

  // FOTO (samordnarbeslut 2026-12-10): the campaign's first build keeps the
  // draft's opening, so it orders no AI image, even with the flag, the switch and the keys on.
  it("asks for no slot in the campaign's first build, so the opening's AI image never starts", async () => {
    const drawn = await finalizeImageLed({ campaignFirstBuild: true });
    expect(drawn.engineSystemPrompt).not.toContain(OPENING_PHOTO_SLOT_URL);
    // A drawn draft keeps the plan's graphic fallback, which the draft's text describes.
    expect(drawn.engineSystemPrompt).toContain(FALLBACK_LINE);
    expect(drawn.engineSystemPrompt).not.toContain(DRAFT_OPENING_PHOTO_INSTRUCTION);

    const photo = await finalizeImageLed({ campaignFirstBuild: true, campaignDraftPhotos: true });
    expect(photo.engineSystemPrompt).toContain(DRAFT_OPENING_PHOTO_INSTRUCTION);
    expect(photo.engineSystemPrompt).not.toContain(OPENING_PHOTO_SLOT_URL);
    expect(photo.engineSystemPrompt).not.toContain(FALLBACK_LINE);

    // The prefetch reads the same prompt: the plan alone would order the
    // image, but without the slot it starts none.
    const base = await resolveOrchestrationBase({ ...followUpInput({ previousFilesCount: 0 }), generationMode: "init" as const, prompt: "En hemsida för vår bilverkstad" });
    const prefetch = {
      chatId: "chat", imageGenerations: true, isFollowUp: false, isRepair: false,
      buildSpec: { ...base.buildSpec, designPlan: imageLedPlan() }, originalPrompt: "En hemsida för vår bilverkstad",
    };
    expect(plansOpeningImagePrefetch(prefetch)).toBe(true);
    for (const { engineSystemPrompt } of [drawn, photo]) {
      expect(startOpeningImagePrefetch({ ...prefetch, systemPrompt: engineSystemPrompt, signal: new AbortController().signal })).toBeUndefined();
    }
  });

  it("keeps the slot for every other first build, and the photo line out of a follow-up", async () => {
    const { engineSystemPrompt } = await finalizeImageLed({ campaignDraftPhotos: true });
    expect(engineSystemPrompt).toContain(OPENING_PHOTO_SLOT_INSTRUCTION);
    expect(engineSystemPrompt).not.toContain(DRAFT_OPENING_PHOTO_INSTRUCTION);
    const followUp = await finalizeImageLed({
      ...followUpInput({}), prompt: "Byt färg på knapparna", campaignFirstBuild: true, campaignDraftPhotos: true,
    });
    expect(followUp.engineSystemPrompt).not.toContain(DRAFT_OPENING_PHOTO_INSTRUCTION);
  });

  it("puts the company's own chosen opening photo before the draft's", async () => {
    const plan = imageLedPlan()!;
    const own = {
      source: "customer-upload" as const, url: "https://blob.example/eget-foto.jpg",
      desktop: { width: 1440, height: 900, position: "center" }, mobile: { width: 375, height: 500, position: "center" },
    };
    const chosen = { ...plan, imagery: { ...plan.imagery!, opening: { ...plan.imagery!.opening, selected: own } } } as typeof plan;
    const { engineSystemPrompt } = await finalizeImageLed({ campaignFirstBuild: true, campaignDraftPhotos: true }, chosen);
    expect(engineSystemPrompt).not.toContain(DRAFT_OPENING_PHOTO_INSTRUCTION);
    expect(engineSystemPrompt).toContain(own.url);
  });

  // The campaign flag belongs to the first build: a follow-up that orders a
  // new opening photo gets the same prompt with the flag as without it.
  it("leaves a follow-up's ordered opening photo as it is, flag or not", async () => {
    const plan = imageLedPlan()!;
    const ordered = { ...plan, sectionDecisions: [...plan.sectionDecisions, {
      action: "change", aspect: "imagery", route: "/", section: null, direction: null,
      description: plan.imagery!.opening.requestedSubject, evidence: "Byt öppningsbilden",
    }] } as typeof plan;
    const prompt = "Byt öppningsbilden mot verkstaden";
    const plain = await finalizeImageLed({ ...followUpInput({}), prompt }, ordered);
    expect(plain.engineSystemPrompt).toContain(OPENING_PHOTO_SLOT_INSTRUCTION);
    const flagged = await finalizeImageLed({ ...followUpInput({}), prompt, campaignFirstBuild: true, campaignDraftPhotos: true }, ordered);
    expect(flagged.engineSystemPrompt).toBe(plain.engineSystemPrompt);
  });

  // An image-led follow-up keeps its opening, so the prefetch never starts there.
  it("asks for no slot on an image-led follow-up", async () => {
    for (const overrides of [{}, { followUpIntent: "clear-redesign" }]) {
      const { engineSystemPrompt } = await finalizeImageLed({
        ...followUpInput(overrides), prompt: "Gör startsidan modernare med mer luft och starkare färger", imageGenerations: true,
      });
      expect(engineSystemPrompt).not.toContain(OPENING_PHOTO_SLOT_URL);
    }
  });
});

describe("shouldResolveVariantTemplateInspiration", () => {
  it("matches init and clear-redesign, and stays closed for regular follow-ups", () => {
    expect(
      shouldResolveVariantTemplateInspiration({
        resolvedMode: "init",
        scaffoldId: "landing-page",
      }),
    ).toBe(true);
    expect(
      shouldResolveVariantTemplateInspiration({
        resolvedMode: "followUp",
        followUpIntent: "clear-redesign",
        scaffoldId: "landing-page",
      }),
    ).toBe(true);

    for (const followUpIntent of REGULAR_FOLLOW_UP_INTENTS) {
      expect(
        shouldResolveVariantTemplateInspiration({
          resolvedMode: "followUp",
          followUpIntent,
          scaffoldId: "landing-page",
        }),
      ).toBe(false);
    }
  });

  it("never resolves for Imported repo mode or Scaffold: Av", () => {
    expect(
      shouldResolveVariantTemplateInspiration({
        resolvedMode: "init",
        importedRepoMode: true,
        scaffoldId: "landing-page",
      }),
    ).toBe(false);
    expect(
      shouldResolveVariantTemplateInspiration({
        resolvedMode: "followUp",
        followUpIntent: "clear-redesign",
        importedRepoMode: true,
        scaffoldId: "landing-page",
      }),
    ).toBe(false);
    expect(
      shouldResolveVariantTemplateInspiration({
        resolvedMode: "init",
        scaffoldId: SCAFFOLD_OFF_BASELINE_ID,
      }),
    ).toBe(false);
    expect(
      shouldResolveVariantTemplateInspiration({
        resolvedMode: "followUp",
        followUpIntent: "clear-redesign",
        scaffoldId: SCAFFOLD_OFF_BASELINE_ID,
      }),
    ).toBe(false);
  });

  it("does not treat scaffold-unlock alone as a redesign", () => {
    expect(
      shouldResolveVariantTemplateInspiration({
        resolvedMode: "followUp",
        followUpIntent: "neutral",
        scaffoldId: "landing-page",
      }),
    ).toBe(false);
  });
});

describe("finalizeOrchestrationPrompts variant inspiration", () => {
  beforeEach(() => {
    inspirationMocks.resolve.mockClear();
    inspirationMocks.resolve.mockReturnValue({
      inspiration: inspirationMocks.fixture,
      decision: {
        status: "selected",
        templateId: inspirationMocks.fixture.templateId,
        reason: "Testval.",
      },
    });
  });

  it("carries the actual abstention from init through the dump and sanitized chat snapshot", async () => {
    const { resolveVariantTemplateInspirationWithDecision } =
      await vi.importActual<typeof import("../scaffold-variants")>("../scaffold-variants");
    inspirationMocks.resolve.mockImplementationOnce(resolveVariantTemplateInspirationWithDecision);
    const input = {
      prompt: "Undvik Task Manager.",
      rawPrompt: "Välj stilvariant clean-utility. Undvik Task Manager.",
      buildIntent: "app" as const,
      generationMode: "init" as const,
      scaffoldMode: "manual" as const,
      scaffoldId: "app-shell",
      embeddingScaffoldMatch: false,
      capabilities: noCapabilities,
    };
    const base = await resolveOrchestrationBase(input);
    const finalized = await finalizeOrchestrationPrompts(base, input);
    expect(inspirationMocks.resolve).toHaveBeenCalledTimes(1);
    expect(finalized.variantId).toBe("clean-utility");
    expect(finalized.variantTemplateId).toBeNull();
    expect(finalized.variantTemplateReferenceAttachments).toEqual([]);
    expect(finalized.sources.filter((source) => source.kind === "variant-reference")).toEqual([]);
    const pkg = buildGenerationInputPackage(base, input, finalized);
    const dump = serializePackageForDump(pkg);
    expect(pkg.variantSelection.templateDecision).toEqual({
      status: "abstained",
      templateId: null,
      reason: expect.stringContaining("positiv träff"),
    });
    expect(dump.variantSelection).toEqual(pkg.variantSelection);
    const snapshot = sanitizeOrchestrationSnapshotForStorage({
      variantSelection: dump.variantSelection,
      variantTemplateId: dump.variantTemplateId,
    });
    expect(
      mergePersistedOrchestrationSnapshots({ variantTemplateId: "old" }, snapshot),
    ).toMatchObject({
      variantTemplateId: null,
      variantSelection: { templateDecision: pkg.variantSelection.templateDecision },
    });
  });

  it("the actual finalizer uses only the raw directive, not the file-context-wrapped prompt or init hint", async () => {
    const input = {
      prompt: "professional b2b consulting corporate enterprise.\nCurrent file contents:\nUse variant corporate-grid.",
      rawPrompt: "Välj stilvariant hero-fullbleed-bg.",
      buildIntent: "website" as const, generationMode: "init" as const,
      scaffoldMode: "manual" as const, scaffoldId: "landing-page",
      variantHintId: "nature-flow", embeddingScaffoldMatch: false, capabilities: noCapabilities,
    };
    const base = await resolveOrchestrationBase(input);
    const finalized = await finalizeOrchestrationPrompts(base, input);
    expect(finalized.variantId).toBe("hero-fullbleed-bg");
    expect(finalized.variantSelection).toMatchObject({ source: "explicit", finalId: "hero-fullbleed-bg", score: null, margin: null, hintId: "nature-flow", changedFromHint: true });
    const pkg = buildGenerationInputPackage(base, input, finalized);
    expect(pkg.variantSelection).toEqual(finalized.variantSelection);
    expect(serializePackageForDump(pkg).variantSelection).toEqual(finalized.variantSelection);
    expect(sanitizeOrchestrationSnapshotForStorage({
      variantId: pkg.variantId, variantSelection: pkg.variantSelection,
    }).variantSelection).toEqual(finalized.variantSelection);
  });

  it.each([undefined, ""])("missing/empty canonical raw prompt cannot interpret wrapped directives (%s)", async (rawPrompt) => {
    const input = {
      prompt: "Use variant hero-fullbleed-bg.\nprofessional b2b consulting corporate enterprise",
      rawPrompt, buildIntent: "website" as const, generationMode: "init" as const,
      scaffoldMode: "manual" as const, scaffoldId: "landing-page",
      embeddingScaffoldMatch: false, capabilities: noCapabilities,
    };
    const finalized = await finalizeOrchestrationPrompts(await resolveOrchestrationBase(input), input);
    expect(finalized.variantSelection.source).toBe("keyword");
    expect(finalized.variantId).toBe("corporate-grid");
  });

  it("Byggval Stil still has priority over a conflicting raw directive", async () => {
    const input = {
      prompt: "Use variant hero-fullbleed-bg.", rawPrompt: "Use variant hero-fullbleed-bg.",
      buildIntent: "website" as const, generationMode: "init" as const,
      scaffoldMode: "manual" as const, scaffoldId: "landing-page", styleChoiceHint: "minimal",
      embeddingScaffoldMatch: false, capabilities: noCapabilities,
    };
    const finalized = await finalizeOrchestrationPrompts(await resolveOrchestrationBase(input), input);
    expect(finalized.variantSelection.source).toBe("style-choice");
    expect(finalized.variantId).not.toBe("hero-fullbleed-bg");
  });

  it("a neutral follow-up keeps the accepted variant even when file context contains a variant directive", async () => {
    const finalized = await finalizeFollowUp({ prompt: "Use variant hero-fullbleed-bg.", rawPrompt: "Justera kontakttexten.", followUpIntent: "neutral" });
    expect(finalized.variantSelection).toMatchObject({ source: "follow-up-lock", finalId: "editorial-lux" });
  });

  it("uses a compatible shortlist decision in the code prompt while keeping the brief palette and fonts", async () => {
    const input = {
      prompt: "Build a website for a lamp maker.", rawPrompt: "Ljus bakgrund och Geist som typsnitt.",
      buildIntent: "website" as const, generationMode: "init" as const,
      scaffoldMode: "manual" as const, scaffoldId: "landing-page",
      variantHintId: "asymmetric-stack",
      variantBriefCandidateIds: ["asymmetric-stack", "futuristic-investment-landing", "corporate-grid"],
      brief: {
        visualDirection: {
          styleKeywords: ["variant:futuristic-investment-landing", "precise"],
          colorPalette: { background: "#fdfaf2", text: "#341d09" },
          typography: { headings: "Geist", body: "Geist" },
        },
      },
      embeddingScaffoldMatch: false, capabilities: noCapabilities,
    };
    const finalized = await finalizeOrchestrationPrompts(await resolveOrchestrationBase(input), input);
    expect(finalized.variantSelection).toMatchObject({
      source: "brief-design", finalId: "futuristic-investment-landing", changedFromHint: true,
    });
    expect(finalized.engineSystemPrompt).toContain("#fdfaf2");
    expect(finalized.engineSystemPrompt).toContain("Geist");
    expect(finalized.engineSystemPrompt).not.toContain("variant:futuristic-investment-landing");
    expect(finalized.engineSystemPrompt).not.toMatch(/mörkt|guldton/iu);
  });

  it("adjusts visual advice when a brief's variant does not fit the final scaffold", async () => {
    const input = {
      prompt: "Build a website", buildIntent: "website" as const, generationMode: "init" as const,
      scaffoldMode: "manual" as const, scaffoldId: "landing-page",
      variantBriefCandidateIds: ["clean-utility"],
      brief: { visualDirection: { styleKeywords: ["variant:clean-utility"], typography: { headings: "Geist" } } },
      embeddingScaffoldMatch: false, capabilities: noCapabilities,
    };
    const finalized = await finalizeOrchestrationPrompts(await resolveOrchestrationBase(input), input);
    expect(finalized.variantId).not.toBe("clean-utility");
    const finalVariantCue = finalized.engineSystemPrompt.split("\n").find((line) => line.startsWith("- **Variant:** "));
    expect(finalVariantCue).toContain(`(\`${finalized.variantId}\`)`);
    expect(finalized.engineSystemPrompt).toContain(
      "Use the selected composition for layout and visual treatment where the customer leaves choices open. " +
      "Automatic scaffold variant cues and brief styling suggestions support that composition.",
    );
    expect(finalized.engineSystemPrompt).not.toContain("Use the final scaffold variant for composition and layout");
    expect(finalized.engineSystemPrompt).toContain("Geist");
  });

  it("takes a named variant change from the original order and preserves site scope", async () => {
    const input = {
      rawPrompt: "Use variant corporate-grid.",
      originalCustomerPrompt: "Byt från variant editorial-lux till variant hero-fullbleed-bg. Behåll texter och sidor.",
      followUpIntent: "neutral" as const,
    };
    const finalized = await finalizeFollowUp(input);
    expect(finalized.variantSelection).toMatchObject({ source: "explicit", finalId: "hero-fullbleed-bg" });
    expect(finalized.engineSystemPrompt).toContain("Preserve its content, facts, functionality and routes");
  });

  it("finds a Swedish visual direction without a variant id and preserves a minor edit", async () => {
    const redesign = "Gör om hela sajtens uttryck till en ljus redaktionell tidskrift";
    const changed = await finalizeFollowUp({
      prompt: redesign, rawPrompt: redesign, followUpIntent: "neutral",
      persistedVariantId: "corporate-grid",
    });
    expect(["warm-editorial", "minimalist-mag"]).toContain(changed.variantId);
    expect(changed.engineSystemPrompt).toContain("Preserve its content, facts, functionality and routes");
    const edit = "Låt loggan glimma.";
    const preserved = await finalizeFollowUp({
      prompt: edit, rawPrompt: edit, followUpIntent: "neutral",
      persistedVariantId: changed.variantId,
    });
    expect(preserved.variantSelection).toMatchObject({ source: "follow-up-lock", finalId: changed.variantId });
    expect(preserved.variantTemplateReferenceAttachments).toEqual([]);
  });

  it("clear-redesign may use the raw directive under the existing unlock policy", async () => {
    const finalized = await finalizeFollowUp({
      prompt: "professional b2b consulting corporate enterprise",
      rawPrompt: "Use variant hero-fullbleed-bg.", followUpIntent: "clear-redesign",
      scaffoldMode: "manual", scaffoldId: "landing-page",
    });
    expect(finalized.variantSelection).toMatchObject({ source: "explicit", finalId: "hero-fullbleed-bg" });
  });

  it.each([false, true])("off/import does not reactivate a foreign scaffold through a raw directive (import=%s)", async (importedRepoMode) => {
    const input = {
      prompt: "Use variant hero-fullbleed-bg.", rawPrompt: "Use variant hero-fullbleed-bg.",
      buildIntent: "website" as const, generationMode: "init" as const,
      scaffoldMode: "off" as const, importedRepoMode,
      embeddingScaffoldMatch: false, capabilities: noCapabilities,
    };
    const base = await resolveOrchestrationBase(input);
    const finalized = await finalizeOrchestrationPrompts(base, input);
    expect(base.resolvedScaffold?.id ?? null).toBe(importedRepoMode ? null : SCAFFOLD_OFF_BASELINE_ID);
    expect(finalized.variantSelection.source).not.toBe("explicit");
    expect(finalized.variantId).not.toBe("hero-fullbleed-bg");
    if (importedRepoMode) expect(finalized.variantId).toBeNull();
  });

  it("re-evaluates a pre-match init hint against the brief instead of locking it", async () => {
    const input = {
      prompt: "professional b2b consulting corporate enterprise",
      buildIntent: "website" as const,
      persistedScaffoldId: "landing-page",
      previousFilesCount: 0,
      variantHintId: "nature-flow",
      embeddingScaffoldMatch: false,
      capabilities: noCapabilities,
    };
    const base = await resolveOrchestrationBase(input);
    const finalized = await finalizeOrchestrationPrompts(base, input);

    expect(finalized.variantSelection.source).toBe("keyword");
    expect(finalized.variantSelection.hintId).toBe("nature-flow");
    expect(finalized.variantSelection.hintScore).toBe(0);
    expect(finalized.variantSelection.runnerUpId).toBeTruthy();
    expect(finalized.variantSelection.finalId).toBeTruthy();
    expect(finalized.variantSelection.changedFromHint).toBe(
      finalized.variantSelection.finalId !== "nature-flow",
    );
  });

  it("lets explicit Byggval Stil beat the init hint", async () => {
    const input = {
      prompt: "nåt lugnt för min lilla salong",
      buildIntent: "website" as const,
      generationMode: "init" as const,
      persistedScaffoldId: "landing-page",
      variantHintId: "nature-flow",
      styleChoiceHint: "minimal",
      embeddingScaffoldMatch: false,
      capabilities: noCapabilities,
    };
    const base = await resolveOrchestrationBase(input);
    const finalized = await finalizeOrchestrationPrompts(base, input);

    expect(finalized.variantSelection.source).toBe("style-choice");
    expect(finalized.variantSelection.finalId).not.toBe("nature-flow");
    expect(finalized.variantSelection.changedFromHint).toBe(true);
  });

  it("falls back deterministically when an init hint is stale", async () => {
    const input = {
      prompt: "skogen och naturen ska kännas i designen",
      buildIntent: "website" as const,
      generationMode: "init" as const,
      persistedScaffoldId: "landing-page",
      variantHintId: "stale-variant",
      sessionSeed: "stale-hint",
      embeddingScaffoldMatch: false,
      capabilities: noCapabilities,
    };
    const base = await resolveOrchestrationBase(input);
    const first = await finalizeOrchestrationPrompts(base, input);
    const second = await finalizeOrchestrationPrompts(base, input);

    expect(first.variantId).toBe(second.variantId);
    expect(first.variantSelection.source).toBe("keyword");
    expect(first.variantSelection.changedFromHint).toBe(true);
    expect(first.variantSelection).not.toHaveProperty("hintScore");
  });

  it("receipts a neutral accepted follow-up as a lock", async () => {
    const finalized = await finalizeFollowUp({ followUpIntent: "neutral" });
    expect(finalized.variantId).toBe("editorial-lux");
    expect(finalized.variantSelection).toMatchObject({
      source: "follow-up-lock",
      hintId: null,
      finalId: "editorial-lux",
      changedFromHint: false,
    });
  });

  it("receipts the contract lock when freeze clamps a stale persisted id", async () => {
    const finalized = await finalizeFollowUp({
      followUpIntent: "neutral",
      persistedVariantId: "stale-variant",
      followUpContract: {
        variantId: "editorial-lux",
        scaffoldId: "landing-page",
        routePlan: { existingRoutePaths: ["/"], existingShellRoutePaths: [] },
        capabilities: [],
        qualityTarget: null,
        previewSessionId: null,
      },
    });

    expect(finalized.variantId).toBe("editorial-lux");
    expect(finalized.variantSelection).not.toHaveProperty("runnerUpId");
    expect(finalized.variantSelection).not.toHaveProperty("hintScore");
    expect(finalized.variantSelection).toMatchObject({
      source: "follow-up-lock",
      score: null,
      runnerUpScore: null,
      margin: null,
      finalId: "editorial-lux",
    });
  });

  it("does not receipt an unresolved contract variant as a lock", async () => {
    const finalized = await finalizeFollowUp({
      followUpIntent: "neutral",
      persistedVariantId: "stale-variant",
      followUpContract: {
        variantId: "also-stale",
        scaffoldId: "landing-page",
        routePlan: { existingRoutePaths: ["/"], existingShellRoutePaths: [] },
        capabilities: [],
        qualityTarget: null,
        previewSessionId: null,
      },
    });

    expect(finalized.variantId).not.toBe("also-stale");
    expect(finalized.variantSelection.source).not.toBe("follow-up-lock");
  });

  it("resolves inspiration, still image and source receipt on clear-redesign", async () => {
    const finalized = await finalizeFollowUp({
      prompt: "Gör om hela sajten i en mörk editorial stil",
      followUpIntent: "clear-redesign",
      ignorePersistedScaffoldForMatch: true,
    });

    expect(inspirationMocks.resolve).toHaveBeenCalledTimes(1);
    expect(inspirationMocks.resolve).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        searchCatalog: true,
        selectionContext: expect.objectContaining({
          prompt: "Gör om hela sajten i en mörk editorial stil",
        }),
      }),
    );
    expect(finalized.variantTemplateId).toBe("k3-redesign-fixture");
    expect(finalized.variantSelection.templateDecision).toEqual({
      status: "selected", templateId: "k3-redesign-fixture", reason: "Testval.",
    });
    expect(finalized.variantTemplateReferenceAttachments).toEqual([
      expect.objectContaining({
        type: "system_reference",
        url: inspirationMocks.fixture.stillImageUrl,
        purpose: VARIANT_TEMPLATE_STYLE_REFERENCE_PURPOSE,
      }),
    ]);
    expect(finalized.dynamicContext).toContain("## Variant Template Inspiration");
    expect(finalized.dynamicContext).toContain("K3 Redesign Fixture");
    expect(finalized.dynamicContext).toContain(
      "These are visual reference points, not a contract.",
    );
    expect(finalized.dynamicContextPruning.keptBlockKeys).toContain("variant_template_inspiration");
    expect(finalized.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "variant-reference",
          id: "k3-redesign-fixture",
          origin: "blob-template",
          authority: "inspiration",
          reachedPrompt: true,
        }),
      ]),
    );
  });

  it.each(REGULAR_FOLLOW_UP_INTENTS)(
    "keeps %s byte-identical to the init-only gate (no inspiration)",
    async (followUpIntent) => {
      const finalized = await finalizeFollowUp({ followUpIntent });

      expect(inspirationMocks.resolve).not.toHaveBeenCalled();
      expect(finalized.variantSelection.templateDecision).toMatchObject({ status: "skipped", templateId: null });
      expect(finalized.variantTemplateId).toBeNull();
      expect(finalized.variantTemplateReferenceAttachments).toEqual([]);
      expect(finalized.dynamicContext).not.toContain("## Variant Template Inspiration");
      expect(finalized.dynamicContext).toContain("Follow-up delta rule");
      expect(finalized.sources.filter((source) => source.kind === "variant-reference")).toEqual([]);
    },
  );

  it("does not resolve inspiration when only the scaffold lock is released", async () => {
    const finalized = await finalizeFollowUp({
      followUpIntent: "neutral",
      ignorePersistedScaffoldForMatch: true,
    });

    expect(inspirationMocks.resolve).not.toHaveBeenCalled();
    expect(finalized.variantTemplateId).toBeNull();
    expect(finalized.variantTemplateReferenceAttachments).toEqual([]);
    expect(finalized.dynamicContext).not.toContain("## Variant Template Inspiration");
  });

  describe("when the campaign draft leads the first build", () => {
    const input = {
      prompt: "Gör en färdig första version av sajten.", rawPrompt: "Gör en färdig första version av sajten.",
      buildIntent: "website" as const, generationMode: "init" as const,
      scaffoldMode: "manual" as const, scaffoldId: "landing-page",
      embeddingScaffoldMatch: false, capabilities: noCapabilities,
    };
    const STYLES_EXCERPT = ":root { --color-primary: oklch(0.6 0.2 30); --font-sans: 'Template Sans'; }";
    const withStyles: VariantTemplateInspiration = {
      ...inspirationMocks.fixture,
      structuralReferences: [
        ...inspirationMocks.fixture.structuralReferences,
        { path: "app/globals.css", language: "css", reason: "global-styles", excerpt: STYLES_EXCERPT },
      ],
    };
    beforeEach(() => {
      inspirationMocks.resolve.mockReturnValue({
        inspiration: withStyles,
        decision: { status: "selected", templateId: withStyles.templateId, reason: "Testval." },
      });
    });

    it("keeps the template's code excerpts but sends neither its still image nor its global styles", async () => {
      const finalized = await finalizeOrchestrationPrompts(
        await resolveOrchestrationBase({ ...input, campaignDraftLeads: true }),
        { ...input, campaignDraftLeads: true },
      );
      // Chosen exactly as always.
      expect(inspirationMocks.resolve).toHaveBeenCalledTimes(1);
      expect(finalized.variantTemplateId).toBe("k3-redesign-fixture");
      expect(finalized.dynamicContext).toContain("## Variant Template Inspiration");
      expect(finalized.dynamicContext).toContain("export default function Page() { return <main />; }");
      expect(finalized.dynamicContext).not.toContain(STYLES_EXCERPT);
      expect(finalized.variantTemplateReferenceAttachments).toEqual([]);
      expect(finalized.dynamicContext).not.toContain(withStyles.stillImageUrl);
      expect(finalized.variantSelection.templateDecision).toEqual({
        status: "selected", templateId: "k3-redesign-fixture",
        reason: "Testval. Skissen styr utseendet; mallen ger uppbyggnaden, utan sin bild och sina globala stilar.",
      });
      // The receipt says the template's picture did not reach the model.
      expect(finalized.sources).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "variant-reference", stillImageSent: false, addendumTextSent: true }),
      ]));
    });

    it("leaves every other first build as before: still image and global styles included", async () => {
      const finalized = await finalizeOrchestrationPrompts(await resolveOrchestrationBase(input), input);
      expect(finalized.variantTemplateReferenceAttachments).toEqual([
        expect.objectContaining({ url: withStyles.stillImageUrl, purpose: VARIANT_TEMPLATE_STYLE_REFERENCE_PURPOSE }),
      ]);
      expect(finalized.dynamicContext).toContain(STYLES_EXCERPT);
      expect(finalized.variantSelection.templateDecision).toEqual({
        status: "selected", templateId: "k3-redesign-fixture", reason: "Testval.",
      });
    });

    it("gives the campaign's first build its larger file surface, and a follow-up today's (SKISSGOLV)", async () => {
      dynamicContextCalls.length = 0;
      const campaign = await finalizeOrchestrationPrompts(
        await resolveOrchestrationBase({ ...input, campaignFirstBuild: true }),
        { ...input, campaignFirstBuild: true },
      );
      expect(campaign.dynamicContext).toContain("aim for <= 20 app-surface files");
      expect(dynamicContextCalls.some((options) => options.campaignFirstBuild === true)).toBe(true);
      const plain = await finalizeOrchestrationPrompts(await resolveOrchestrationBase(input), input);
      expect(plain.dynamicContext).not.toContain("aim for <= 20");

      dynamicContextCalls.length = 0;
      const followUp = await finalizeFollowUp({ campaignFirstBuild: true });
      expect(followUp.dynamicContext).not.toContain("aim for <= 20");
      // Finalize's own guard (M24): a follow-up never passes the flag on, whatever the input says.
      expect(dynamicContextCalls.length).toBeGreaterThan(0);
      expect(dynamicContextCalls.every((options) => !("campaignFirstBuild" in options))).toBe(true);
      expect(followUp.dynamicContext).toBe((await finalizeFollowUp()).dynamicContext);
    });

    it("keeps an abstention unchanged", () => {
      const abstained = { status: "abstained" as const, templateId: null, reason: "Ingen positiv träff." };
      expect(subordinateTemplateToCampaignDraft(null, abstained)).toEqual({ inspiration: null, decision: abstained });
    });
  });

  it("still skips inspiration on clear-redesign in Imported repo mode", async () => {
    const finalized = await finalizeFollowUp({
      prompt: "Gör om hela sajten",
      followUpIntent: "clear-redesign",
      importedRepoMode: true,
      persistedScaffoldId: undefined,
      persistedVariantId: undefined,
      ignorePersistedScaffoldForMatch: true,
    });

    expect(inspirationMocks.resolve).not.toHaveBeenCalled();
    expect(finalized.variantTemplateId).toBeNull();
    expect(finalized.variantTemplateReferenceAttachments).toEqual([]);
    expect(finalized.dynamicContext).not.toContain("## Variant Template Inspiration");
  });

  it("still skips inspiration on clear-redesign for Scaffold: Av", async () => {
    const finalized = await finalizeFollowUp({
      prompt: "Gör om hela sajten",
      buildIntent: "app",
      scaffoldMode: "off",
      followUpIntent: "clear-redesign",
      persistedScaffoldId: undefined,
      persistedVariantId: undefined,
      ignorePersistedScaffoldForMatch: true,
    });

    expect(inspirationMocks.resolve).not.toHaveBeenCalled();
    expect(finalized.variantTemplateId).toBeNull();
    expect(finalized.variantTemplateReferenceAttachments).toEqual([]);
    expect(finalized.dynamicContext).not.toContain("## Variant Template Inspiration");
  });

  it("lets a redesign snapshot replace a previous variantTemplateId", async () => {
    const finalized = await finalizeFollowUp({
      prompt: "Gör om hela sajten i en mörk editorial stil",
      followUpIntent: "clear-redesign",
      ignorePersistedScaffoldForMatch: true,
    });

    expect(finalized.variantTemplateId).toBe("k3-redesign-fixture");

    const merged = mergePersistedOrchestrationSnapshots(
      {
        variantTemplateId: "stale-init-template",
        capturedAt: "2026-08-01T00:00:00Z",
      },
      {
        variantTemplateId: finalized.variantTemplateId,
        capturedAt: "2026-08-21T00:00:00Z",
      },
    );

    expect(merged.variantTemplateId).toBe("k3-redesign-fixture");
    expect(merged.variantTemplateId).not.toBe("stale-init-template");
  });
});

describe("variantSelection starter (tolkningsplanen PR-7)", () => {
  const STARTER = { scaffoldId: "landing-page", variantId: "corporate-grid", reason: "Saklig ton." };
  const init = {
    prompt: "Hemsida för en keramikateljé i Lund",
    buildIntent: "website" as const,
    generationMode: "init" as const,
    embeddingScaffoldMatch: false,
    capabilities: noCapabilities,
    brief: { projectTitle: "Ateljé", pages: [], starter: STARTER },
  };

  async function finalizeInit(overrides: Record<string, unknown> = {}) {
    const input = { ...init, ...overrides };
    return finalizeOrchestrationPrompts(await resolveOrchestrationBase(input), input);
  }

  beforeEach(() => {
    vi.stubEnv("SAJTMASKIN_MATCH_SCAFFOLD_SELECTION", "interpretation");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("uses the brief's starter variant in interpretation", async () => {
    vi.stubEnv("SAJTMASKIN_MATCH_VARIANT_SELECTION", "interpretation");
    const finalized = await finalizeInit();
    expect(finalized.variantSelection).toMatchObject({ source: "brief-design", finalId: "corporate-grid" });
  });

  it("lets a Byggval style click beat the starter", async () => {
    vi.stubEnv("SAJTMASKIN_MATCH_VARIANT_SELECTION", "interpretation");
    const finalized = await finalizeInit({ initBuildChoices: { variantId: "warm-local" } });
    expect(finalized.variantId).toBe("warm-local");
  });

  it("scores no words in the reserve when the starter has no variant", async () => {
    vi.stubEnv("SAJTMASKIN_MATCH_VARIANT_SELECTION", "interpretation");
    const corporate = "professional b2b consulting corporate enterprise";
    const finalized = await finalizeInit({
      prompt: corporate, rawPrompt: corporate, brief: { ...init.brief, starter: { ...STARTER, variantId: null } },
    });
    expect(finalized.variantSelection?.source).not.toBe("keyword");
  });

  it("takes the reserve's industry from the brief, not from the order's words", async () => {
    vi.stubEnv("SAJTMASKIN_MATCH_VARIANT_SELECTION", "interpretation");
    const trades = "Hemsida för en snickare i Umeå";
    const starter = { ...STARTER, variantId: null };
    const general = await finalizeInit({ prompt: trades, rawPrompt: trades, brief: { ...init.brief, starter } });
    expect(general.variantSelection?.source).not.toBe("keyword");
    const fromBrief = await finalizeInit({
      prompt: trades, rawPrompt: trades, brief: { ...init.brief, starter, domainProfile: "trades" },
    });
    expect(fromBrief.variantSelection?.source).toBe("keyword");
  });

  it("keeps today's path for a manual scaffold, where the brief is never asked for a starter", async () => {
    vi.stubEnv("SAJTMASKIN_MATCH_VARIANT_SELECTION", "interpretation");
    const corporate = "professional b2b consulting corporate enterprise";
    const finalized = await finalizeInit({
      prompt: corporate, rawPrompt: corporate, scaffoldMode: "manual", scaffoldId: "landing-page", brief: null,
    });
    expect(finalized.variantSelection).toMatchObject({ source: "keyword", finalId: "corporate-grid" });
  });

  it("keeps today's choice in shadow and logs the brief's variant beside it", async () => {
    vi.stubEnv("SAJTMASKIN_MATCH_VARIANT_SELECTION", "shadow");
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const shadow = await finalizeInit();
    vi.stubEnv("SAJTMASKIN_MATCH_VARIANT_SELECTION", "embedding");
    const today = await finalizeInit();
    expect(shadow.variantId).toBe(today.variantId);
    const diff = info.mock.calls.find(([message, payload]) => message === "[interpretation] diff" &&
      (payload as { point?: string }).point === "variantSelection")?.[1];
    expect(diff).toMatchObject({ source: "brief" });
    expect([...(diff as { agreed: string[]; interpretationOnly: string[] }).agreed,
      ...(diff as { interpretationOnly: string[] }).interpretationOnly]).toContain("corporate-grid");
  });
});

describe("Byggval look (look-* in designThemePreset)", () => {
  const init = {
    prompt: "En hemsida för en liten vinbar i Malmö",
    buildIntent: "website" as const,
    generationMode: "init" as const,
    scaffoldMode: "manual" as const,
    scaffoldId: "landing-page",
    variantHintId: "warm-local",
    embeddingScaffoldMatch: false,
    capabilities: noCapabilities,
  };

  async function finalizeInit(overrides: Record<string, unknown> = {}) {
    const input = { ...init, ...overrides };
    return finalizeOrchestrationPrompts(await resolveOrchestrationBase(input), input);
  }

  it("locks the look's palette, radius and font pair on init", async () => {
    const { DESIGN_LOOKS } = await import("@/lib/builder/design-looks");
    const sera = DESIGN_LOOKS["look-sera"];
    const { engineSystemPrompt, lookFontPair } = await finalizeInit({
      designThemePreset: "look-sera",
      colorModeHint: "dark",
      brief: { visualDirection: { typography: { headings: "Lora", body: "Karla" } } },
    });
    expect(engineSystemPrompt).toContain("## Locked Color Palette");
    expect(engineSystemPrompt).toContain("(Redaktionell & elegant)");
    expect(lookFontPair).toEqual(sera.fonts);
    expect(engineSystemPrompt).toContain(`--color-background: ${sera.dark.background}`);
    expect(engineSystemPrompt).toContain("## Locked Look");
    expect(engineSystemPrompt).toContain("`--radius: 0rem`");
    expect(engineSystemPrompt).toContain('import { Playfair_Display, Inter } from "next/font/google"');
    // One font pair in the whole prompt: the brief's own pair is replaced, not left to compete.
    expect(engineSystemPrompt).toContain("headings Playfair Display, body Inter");
    expect(engineSystemPrompt).not.toContain("Lora");
    expect(engineSystemPrompt).not.toContain("Karla");
    expect(engineSystemPrompt).toContain("Radius, typography and spacing come from the Locked Look block below");
  });

  it("keeps the customer's own typeface over the look's pair", async () => {
    const { engineSystemPrompt, lookFontPair } = await finalizeInit({
      prompt: "En hemsida för en liten vinbar i Malmö. Använd typsnittet Lato i rubrikerna.",
      designThemePreset: "look-sera",
      colorModeHint: "light",
    });
    expect(engineSystemPrompt).toContain("## Locked Look");
    expect(engineSystemPrompt).toContain("`--radius: 0rem`");
    expect(engineSystemPrompt).not.toContain("Playfair_Display");
    expect(lookFontPair).toBeNull();
  });

  /** Same rule as the palette: the look is baked into the project after init. */
  it("does not re-assert the look on a follow-up", async () => {
    const { engineSystemPrompt, lookFontPair } = await finalizeFollowUp({ designThemePreset: "look-sera" });
    expect(lookFontPair).toBeUndefined();
    expect(engineSystemPrompt).not.toContain("## Locked Look");
    expect(engineSystemPrompt).not.toContain("## Locked Color Palette");
    expect(engineSystemPrompt).toContain("- **Internal theme preset:** look-sera");
  });

  it("renders the same init prompt for Auto, `off` and an unknown look id", async () => {
    const auto = (await finalizeInit()).engineSystemPrompt;
    expect(auto).not.toContain("## Locked Look");
    const unknown = (await finalizeInit({ designThemePreset: "look-finns-inte" })).engineSystemPrompt;
    expect(unknown).not.toContain("## Locked Look");
    expect(unknown).not.toContain("## Locked Color Palette");
    expect(unknown.replace("- **Internal theme preset:** look-finns-inte\n", "")).toContain(
      auto.slice(auto.indexOf("## Scaffold Variant"), auto.indexOf("## Scaffold Variant") + 400),
    );
  });
});

// PR J: a clicked inspiration card goes before ranking and catalog search.
describe("an explicitly chosen inspiration template", () => {
  function cardInput(initBuildChoices: Record<string, unknown>) {
    return {
      prompt: "En lugn startsida för en arkitektbyrå.",
      rawPrompt: "En lugn startsida för en arkitektbyrå.",
      buildIntent: "website" as const,
      generationMode: "init" as const,
      scaffoldMode: "manual" as const,
      scaffoldId: "landing-page",
      initBuildChoices,
      embeddingScaffoldMatch: false,
      capabilities: noCapabilities,
    };
  }
  async function finalizeCard(initBuildChoices: Record<string, unknown>) {
    const input = cardInput(initBuildChoices);
    return finalizeOrchestrationPrompts(await resolveOrchestrationBase(input), input);
  }

  beforeEach(async () => {
    const actual = await vi.importActual<typeof import("../scaffold-variants")>("../scaffold-variants");
    inspirationMocks.resolve.mockReset();
    inspirationMocks.resolve.mockImplementation(actual.resolveVariantTemplateInspirationWithDecision);
  });

  it("chooses exactly as today without the field: one ranked call with catalog search, today's receipt shape", async () => {
    const finalized = await finalizeCard({ variantId: "editorial-lux" });
    expect(finalized.variantId).toBe("editorial-lux");
    expect(inspirationMocks.resolve).toHaveBeenCalledTimes(1);
    const [variant, options] = inspirationMocks.resolve.mock.calls[0];
    expect(variant).toMatchObject({ id: "editorial-lux" });
    expect(options).toMatchObject({ searchCatalog: true, selectionContext: expect.any(Object) });
    const decision = finalized.variantSelection.templateDecision;
    expect(Object.keys(decision ?? {}).sort()).toEqual(["reason", "status", "templateId"]);
    expect(finalized.variantTemplateId).toBe(decision?.templateId ?? null);
  });

  it("uses an allowed card from the chosen variant without ranking or search, and receipts it", async () => {
    const finalized = await finalizeCard({ variantId: "editorial-lux", inspirationTemplateId: "ezmvVsZJxz8" });
    expect(finalized.variantId).toBe("editorial-lux");
    expect(finalized.variantTemplateId).toBe("ezmvVsZJxz8");
    expect(inspirationMocks.resolve).toHaveBeenCalledTimes(1);
    expect(inspirationMocks.resolve.mock.calls[0][0]).toEqual({ sourceTemplateIds: ["ezmvVsZJxz8"] });
    expect(inspirationMocks.resolve.mock.calls[0][1]).toBeUndefined();
    expect(finalized.variantSelection.templateDecision).toEqual({
      status: "selected",
      templateId: "ezmvVsZJxz8",
      reason: "Kunden valde mallen uttryckligen.",
      requested: "ezmvVsZJxz8",
      accepted: true,
      addendum: expect.any(String),
      imageSent: finalized.variantTemplateReferenceAttachments.length > 0,
    });
  });

  it.each([
    { variantId: "editorial-lux", card: "iBPsMqPGRTZ", why: "hör inte till den valda varianten" },
    { variantId: "corporate-grid", card: "8QhCJAwn16K", why: "avstängd som inspiration" },
  ])("refuses $card for $variantId in the receipt and picks no other template", async ({ variantId, card, why }) => {
    const finalized = await finalizeCard({ variantId, inspirationTemplateId: card });
    expect(finalized.variantId).toBe(variantId);
    expect(inspirationMocks.resolve).not.toHaveBeenCalled();
    expect(finalized.variantTemplateId).toBeNull();
    expect(finalized.variantTemplateReferenceAttachments).toEqual([]);
    expect(finalized.variantSelection.templateDecision).toEqual({
      status: "abstained",
      templateId: null,
      reason: expect.stringContaining(why),
      requested: card,
      accepted: false,
      addendum: null,
      imageSent: false,
    });
  });

  it("is not read on a follow-up", async () => {
    inspirationMocks.resolve.mockClear();
    const finalized = await finalizeFollowUp({ initBuildChoices: { variantId: "editorial-lux", inspirationTemplateId: "ezmvVsZJxz8" } });
    expect(finalized.variantSelection.templateDecision).toMatchObject({ status: "skipped", templateId: null });
    expect(finalized.variantSelection.templateDecision).not.toHaveProperty("requested");
  });
});
