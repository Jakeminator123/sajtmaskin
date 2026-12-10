import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { matchStrategyEnvKey } from "@/lib/ai-models/load-manifest";
import { isAppScaffold } from "@/lib/builder/build-intent";
import { FEATURES } from "@/lib/config";
import { TRANSIENT_DB_RETRY_AFTER_SECONDS } from "@/lib/db/transient-error";
import { resolvePendingIntegrationDossiers } from "@/lib/gen/dossiers/pending-integrations";
import { resolveOrchestrationBase } from "@/lib/gen/orchestrate/resolve-base";
import { buildRoutePlan, MAX_ROUTES_PER_GENERATION } from "@/lib/gen/route-plan/route-plan-builder";
import { getScaffoldById } from "@/lib/gen/scaffolds/registry";
import { ALINA_PLAN_PAGE_LIMIT } from "@/lib/kostnadsfri/alina-plan";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { OUR_FAULT_PERMANENT_SV, OUR_FAULT_TRANSIENT_SV } from "@/lib/providers/own-engine/provider-error-messages";
import { buildFollowUpOrchestrationInput } from "../follow-up-orchestration-input";
import { campaignDraftReferenceAttachments, parseChatRequestMeta } from "../parse-chat-request-meta";
import { CAMPAIGN_DRAFT_REFERENCE_PURPOSE } from "@/lib/gen/request-metadata";
import { MAX_QUICK_EMAIL_IMAGE_BYTES } from "@/lib/kostnadsfri/quick-email-image-store";
import {
  CAMPAIGN_DRAFT_UNAVAILABLE_CODE,
  classifyCampaignDraftReadError,
  runCampaignFirstBuildPhase,
} from "./campaign-first-build-phase";

// The brief's model pass and the invitation's stored draft are the phase's two
// outside dependencies; everything else (scaffold pre-match, design
// candidates, the context text) runs for real.
vi.mock("@/lib/builder/site-brief-generation", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/builder/site-brief-generation")>(),
  tryGenerateServerAutoBrief: vi.fn(),
}));
vi.mock("@/lib/db/services/kostnadsfri-quick-start", () => ({
  readCampaignFirstBuildInput: vi.fn(),
}));
// The mail's picture of the draft starts a browser; the phase only needs its bytes.
vi.mock("@/lib/kostnadsfri/quick-email-image", () => ({
  renderQuickDraftJpeg: vi.fn(),
}));

import { tryGenerateServerAutoBrief } from "@/lib/builder/site-brief-generation";
import { readCampaignFirstBuildInput } from "@/lib/db/services/kostnadsfri-quick-start";
import { renderQuickDraftJpeg } from "@/lib/kostnadsfri/quick-email-image";

const briefMock = vi.mocked(tryGenerateServerAutoBrief);
const inputMock = vi.mocked(readCampaignFirstBuildInput);
const jpegMock = vi.mocked(renderQuickDraftJpeg);
/** A JPEG's start and end markers around a few bytes: what the phase passes on. */
const JPEG = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);

const MESSAGE = "Gör en färdig första version av sajten för Norrtälje Snickeri & Bygg AB (Bygg · Snickeri i Norrtälje). Utgå från utkastet och behåll våra uppgifter därifrån.";
const site = prepareQuickSite({
  companyName: "Norrtälje Snickeri & Bygg AB",
  industry: "Bygg – Snickeri",
  businessDescription: "Bolaget ska bedriva byggnadsverksamhet, snickeriarbeten och renovering.",
  city: "Norrtälje",
})!;
const stored = {
  site,
  facts: { companyName: site.companyName, industryLabel: "Bygg · Snickeri", place: "Norrtälje" },
  activity: "Bolaget ska bedriva byggnadsverksamhet, snickeriarbeten och renovering.",
  answers: [{ questionId: "action" as const, position: 2 as const, kind: "choice" as const, choiceId: "offert", label: "Be om en offert" }],
  sections: ["start", "tjanster", "offert", "kontakt"],
};

function stop(parsedMeta = parseChatRequestMeta({ buildIntent: "website" })) {
  return runCampaignFirstBuildPhase({
    chatId: "chat_1",
    projectId: "project_1",
    message: MESSAGE,
    metaPromptAssistModel: null,
    resolvedModelTier: "premium" as never,
    resolvedImageGenerations: true,
    req: new Request("https://sajtmaskin.test/api/engine/chats/chat_1/stream", { method: "POST" }),
    parsedMeta,
  }).then((result) => ({ result, parsedMeta }));
}

/** The phase applied or stepped aside; a stop (a `Response`) fails the test. */
async function run(parsedMeta?: ReturnType<typeof parseChatRequestMeta>) {
  const { result, parsedMeta: meta } = await stop(parsedMeta);
  expect(result).not.toBeInstanceOf(Response);
  return { result: result as Exclude<typeof result, Response>, parsedMeta: meta };
}

describe("runCampaignFirstBuildPhase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inputMock.mockResolvedValue(stored);
    briefMock.mockResolvedValue({ brief: { projectTitle: "Norrtälje Snickeri & Bygg" }, modelUsed: "fixture-model", trace: {} as never });
    jpegMock.mockResolvedValue(JPEG);
  });

  it("gives the code generation the draft's picture when the draft leads, and makes the catalog template serve it", async () => {
    const { parsedMeta, result } = await run();
    expect(result?.context).toContain("- LOOK follows the draft");

    // The picture is made from the draft in the look the company saw.
    expect(jpegMock).toHaveBeenCalledWith(site, expect.any(AbortSignal));
    const image = parsedMeta.campaignDraftLead?.image;
    expect(image).toMatchObject({
      type: "image",
      mimeType: "image/jpeg",
      purpose: CAMPAIGN_DRAFT_REFERENCE_PURPOSE,
      url: `data:image/jpeg;base64,${JPEG.toString("base64")}`,
    });
    // Inline data only: no stored picture's address reaches the model.
    expect(image?.url).not.toMatch(/^https?:/);
    expect(campaignDraftReferenceAttachments(parsedMeta)).toEqual([image]);

    // The code turn's orchestration keeps the catalog template's code but not its picture.
    const orchestration = buildFollowUpOrchestrationInput({
      mode: "codegen",
      optimizedMessage: MESSAGE,
      message: MESSAGE,
      buildIntent: "website",
      parsedMeta,
      resolvedImageGenerations: true,
      designReferences: [],
      requestAttachments: [],
      persistedScaffoldId: null,
      previousFilesCount: 0,
      hasFollowUpBase: false,
      ignorePersistedScaffoldForMatch: false,
      existingRoutePaths: [],
      existingShellRoutePaths: [],
      followUpCapabilityDetection: { capabilities: [], capabilityIds: [], tierByCapability: {}, wordCount: 0, referencesExistingCapability: false, modifyReferenceMatches: [] },
      followUpIntent: "neutral",
    } as never);
    expect(orchestration.campaignDraftLeads).toBe(true);
  });

  it("sends no draft picture when the company chose a style, or the request carries one", async () => {
    inputMock.mockResolvedValue({ ...stored, style: "bold" });
    const styled = await run();
    expect(styled.parsedMeta.campaignDraftLead).toBeUndefined();
    expect(campaignDraftReferenceAttachments(styled.parsedMeta)).toEqual([]);

    inputMock.mockResolvedValue(stored);
    const requested = await run(parseChatRequestMeta({ buildIntent: "website", styleChoiceHint: "minimal" }));
    expect(requested.parsedMeta.campaignDraftLead).toBeUndefined();
    expect(jpegMock).not.toHaveBeenCalled();
    // The text follows the same decision: no promise that the draft's picture is the only one.
    expect(requested.result?.context).not.toContain("LOOK follows the draft");
    expect(requested.result?.context).toContain("- The company chose a style in the builder.");
  });

  it("keeps the draft leading without a picture when the picture cannot be made", async () => {
    jpegMock.mockRejectedValue(new Error("Incomplete quick email preview"));
    const { parsedMeta } = await run();
    expect(parsedMeta.campaignDraftLead).toEqual({ image: null });
    expect(campaignDraftReferenceAttachments(parsedMeta)).toEqual([]);
  });

  it("sends no picture over the mail picture's size cap, and an empty one neither", async () => {
    jpegMock.mockResolvedValue(Buffer.alloc(MAX_QUICK_EMAIL_IMAGE_BYTES + 1, 0xff));
    expect((await run()).parsedMeta.campaignDraftLead).toEqual({ image: null });
    jpegMock.mockResolvedValue(Buffer.alloc(0));
    expect((await run()).parsedMeta.campaignDraftLead).toEqual({ image: null });
    // Exactly at the cap still goes.
    jpegMock.mockResolvedValue(Buffer.alloc(MAX_QUICK_EMAIL_IMAGE_BYTES, 0xff));
    expect((await run()).parsedMeta.campaignDraftLead?.image).toMatchObject({ size: MAX_QUICK_EMAIL_IMAGE_BYTES });
  });

  it("never lets a request set the draft's picture or the draft's lead itself", () => {
    const forged = parseChatRequestMeta({
      buildIntent: "website",
      campaignDraftLead: { image: { url: "https://evil.example/x.jpg", purpose: CAMPAIGN_DRAFT_REFERENCE_PURPOSE } },
    });
    expect(forged.campaignDraftLead).toBeUndefined();
    expect(campaignDraftReferenceAttachments(forged)).toEqual([]);
  });

  it("does nothing for a chat that is not an invitation's builder (the free-text path)", async () => {
    inputMock.mockResolvedValue(null);
    const { result, parsedMeta } = await run();
    expect(result).toBeNull();
    expect(parsedMeta.campaignDraftLead).toBeUndefined();
    expect(jpegMock).not.toHaveBeenCalled();
  });

  it("writes the brief from the customer's message plus the server's context and routes it into orchestration", async () => {
    const { result, parsedMeta } = await run();

    expect(inputMock).toHaveBeenCalledWith({ projectId: "project_1", chatId: "chat_1" });
    const call = briefMock.mock.calls[0][0];
    expect(call.originalCustomerPrompt).toBe(MESSAGE);
    expect(call.prompt.startsWith(MESSAGE)).toBe(true);
    expect(call.prompt).toContain("## First build for an invited company");
    expect(call.prompt).toContain("- Besökaren ska kunna: «Be om en offert»");
    expect(call.modelTier).toBe("premium");
    expect(result?.brief).toEqual({ projectTitle: "Norrtälje Snickeri & Bygg" });
    expect(parsedMeta.brief).toEqual({ projectTitle: "Norrtälje Snickeri & Bygg" });
    expect(result?.context).toContain("design reference, not code");
  });

  it("hands the brief's interpretation on, so the handler makes no interpretation call of its own", async () => {
    const raw = { requested: [{ capability: "booking", evidence: "Boka" }] };
    briefMock.mockResolvedValueOnce({
      brief: { projectTitle: "Norrtälje Snickeri & Bygg" }, modelUsed: "fixture-model", trace: {} as never,
      interpretationCandidate: raw,
    });

    const { result } = await run();

    expect(result?.interpretationCandidate).toBe(raw);
  });

  it("leaves the candidate out when the brief has none (keyword and shadow)", async () => {
    const { result } = await run();

    expect(result).not.toHaveProperty("interpretationCandidate");
  });

  it("offers the brief a scaffold's design directions, as the ordinary first generation does", async () => {
    const { parsedMeta } = await run();

    expect(briefMock.mock.calls[0][0].variantHints).toBeTruthy();
    expect(parsedMeta.variantBriefCandidateIds?.length).toBeGreaterThan(0);
    for (const id of parsedMeta.variantBriefCandidateIds ?? []) expect(briefMock.mock.calls[0][0].variantHints).toContain(id);
  });

  it("keeps the context for the code generation when the brief pass fails", async () => {
    briefMock.mockResolvedValue(null);

    const { result, parsedMeta } = await run();

    expect(result?.brief).toBeNull();
    expect(result?.context).toContain("- Name: «Norrtälje Snickeri & Bygg AB»");
    expect(parsedMeta.brief).toBeFalsy();
  });

  it("turns the style chosen on Alina's cube into the builder's own style choice, which picks the design variant", async () => {
    inputMock.mockResolvedValue({ ...stored, style: "editorial" });
    const { result, parsedMeta } = await run();

    expect(parsedMeta.styleChoiceHint).toBe("editorial");
    expect(parsedMeta.styleKeywordsHint).toEqual(expect.arrayContaining(["editorial", "magazine"]));
    // The landing page scaffold has a variant for this choice. It is pinned: the
    // brief gets that one direction, and no shortlist to choose from.
    expect(parsedMeta.variantBriefCandidateIds).toEqual([]);
    const hints = briefMock.mock.calls[0][0].variantHints ?? "";
    expect(hints).toContain("- Style choice: editorial");
    expect(hints).toContain("Signature motif: editorial framing");
    expect(result?.context).toContain("(shown to them as «Redaktionell»)");

    // Without a style nothing is set: the draft's look leads and the matcher chooses freely.
    inputMock.mockResolvedValue(stored);
    const plain = await run();
    expect(plain.parsedMeta.styleChoiceHint).toBeNull();
    expect(plain.parsedMeta.styleKeywordsHint).toEqual([]);
  });

  it("lets a style choice the request already carries win over the cube's", async () => {
    inputMock.mockResolvedValue({ ...stored, style: "editorial" });
    const { parsedMeta } = await run(parseChatRequestMeta({ buildIntent: "website", styleChoiceHint: "minimal", styleKeywordsHint: ["minimal"] }));
    expect(parsedMeta.styleChoiceHint).toBe("minimal");
    expect(parsedMeta.styleKeywordsHint).toEqual(["minimal"]);
  });

  it("leaves the page count on Auto, so a scaffold's required page is built above the four parts", async () => {
    // Ägarbeslut 2026-12-10 (ersätter 2026-09-14): kampanjsajter följer byggarens
    // Auto. The chat already has the draft as its version and the client sends no
    // page count; the phase adds none, so the route plan's soft ceiling of four
    // holds and a scaffold's required route (here /login) stays.
    const { parsedMeta } = await run();
    expect(parsedMeta.pageCountHint).toBeNull();
    expect(briefMock.mock.calls[0][0].variantHints ?? "").not.toContain("Page count ceiling");

    const brief = { pages: ["/", "/tjanster", "/offert", "/kontakt"].map((path) => ({ name: path, path, sections: [] })) };
    const plan = buildRoutePlan({
      prompt: MESSAGE,
      buildIntent: "website",
      brief: brief as never,
      resolvedScaffold: getScaffoldById("auth-pages") ?? null,
      pageCountHint: parsedMeta.pageCountHint,
    });
    expect(plan.routes.map((route) => route.path)).toEqual(["/", "/tjanster", "/offert", "/kontakt", "/login"]);
    expect(ALINA_PLAN_PAGE_LIMIT).toBe(MAX_ROUTES_PER_GENERATION);

    // A count the request already carries still reaches the route plan.
    const explicit = await run(parseChatRequestMeta({ buildIntent: "website", pageCountHint: 1 }));
    expect(explicit.parsedMeta.pageCountHint).toBe(1);
  });

  it("turns the plan's one-page tick into the builder's strict page count 1, and leaves Auto otherwise", async () => {
    const plain = await run();
    expect(plain.parsedMeta.pageCountHint).toBeNull();
    expect(briefMock.mock.calls[0][0].variantHints ?? "").not.toContain("Page count ceiling");

    inputMock.mockResolvedValue({ ...stored, onePage: true });
    const ticked = await run();
    expect(ticked.parsedMeta.pageCountHint).toBe(1);
    expect(briefMock.mock.calls[1][0].variantHints).toContain("- Page count ceiling (this round): 1");
    expect(ticked.result?.context).toContain("The company chose one page, like the draft");

    // The tick wins over a count the request carries, so the plan and the text agree.
    const explicit = await run(parseChatRequestMeta({ buildIntent: "website", pageCountHint: 2 }));
    expect(explicit.parsedMeta.pageCountHint).toBe(1);
  });

  it("turns the functions ticked on the cube into the build's own clicks, and adds nothing without ticks", async () => {
    // Without ticks the request's choices stand as before: none here.
    const plain = await run();
    expect(plain.parsedMeta.initBuildChoices).toBeUndefined();
    expect(briefMock.mock.calls[0][0].variantHints ?? "").not.toContain("Requested building blocks");

    inputMock.mockResolvedValue({ ...stored, functions: ["calcom-booking", "stripe-checkout"] });
    const ticked = await run();
    expect(ticked.parsedMeta.initBuildChoices?.dossierIds).toEqual(["calcom-booking", "stripe-checkout"]);
    // The brief hears the same clicks, as from Byggförval.
    expect(briefMock.mock.calls[1][0].variantHints).toContain("- Requested building blocks: calcom-booking, stripe-checkout");

    // The phase trusts only the list's own ids, whatever the stored start says.
    inputMock.mockResolvedValue({ ...stored, functions: ["supabase-auth", "stripe-checkout"] as never });
    expect((await run()).parsedMeta.initBuildChoices?.dossierIds).toEqual(["stripe-checkout"]);

    // A click the request already carries stays, and the cube's are added.
    inputMock.mockResolvedValue({ ...stored, functions: ["stripe-checkout"] });
    const both = await run(parseChatRequestMeta({ buildIntent: "website", dossierIds: ["embla-carousel"] }));
    expect(both.parsedMeta.initBuildChoices?.dossierIds).toEqual(["embla-carousel", "stripe-checkout"]);
  });

  describe("a ticked function reaches the build (FUNKTIONSRAD)", () => {
    const INTERPRETATION_KEY = matchStrategyEnvKey("capabilityDetection");
    // The dossier selection is off in unit tests by default (`FEATURES.useDossierPipeline`).
    // Switched on for this block only, and back afterwards.
    const features = FEATURES as { useDossierPipeline: boolean };
    let pipeline: boolean;
    beforeEach(() => {
      pipeline = features.useDossierPipeline;
      features.useDossierPipeline = true;
      vi.spyOn(console, "info").mockImplementation(() => undefined);
      inputMock.mockResolvedValue({ ...stored, functions: ["calcom-booking", "stripe-checkout"] });
    });
    afterEach(() => {
      features.useDossierPipeline = pipeline;
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    /** The codegen turn's own path for the campaign chat: no follow-up base, so a first build. */
    function orchestrate(parsedMeta: ReturnType<typeof parseChatRequestMeta>, interpretationFailed = false) {
      const input = buildFollowUpOrchestrationInput({
        mode: "codegen",
        optimizedMessage: MESSAGE,
        message: MESSAGE,
        originalCustomerPrompt: MESSAGE,
        ...(interpretationFailed && { interpretationCandidate: { value: null, source: "intent" as const, failure: "timeout" as const } }),
        buildIntent: parsedMeta.buildIntent,
        parsedMeta,
        resolvedImageGenerations: false,
        designReferences: [],
        persistedScaffoldId: null,
        previousFilesCount: 0,
        hasFollowUpBase: false,
        ignorePersistedScaffoldForMatch: false,
        promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
        existingRoutePaths: [],
        existingShellRoutePaths: [],
        followUpCapabilityDetection: {
          capabilities: [], capabilityIds: [], tierByCapability: {}, wordCount: 0,
          referencesExistingCapability: false, modifyReferenceMatches: [],
        },
        followUpIntent: null,
        orchestrationSnapshot: null,
        engineModelId: "gpt-5.4",
        chatId: "chat_1",
      });
      return resolveOrchestrationBase({ ...input, embeddingScaffoldMatch: false }, { includeRemoteUiRecipes: false });
    }

    /** What «Bygg integrationer» builds from the version this turn saves (its snapshot's parked ids). */
    function integrationsBuild(base: Awaited<ReturnType<typeof orchestrate>>) {
      return resolvePendingIntegrationDossiers({
        snapshot: { mutedDossierIds: base.mutedDossierIds, mutedCapabilities: base.mutedCapabilities },
        versionFiles: [],
      }).map(({ entry }) => entry.id);
    }

    it("is a first build's click: booking is built, payment is parked by F2 and built at «Bygg integrationer»", async () => {
      const { parsedMeta } = await run();
      const base = await orchestrate(parsedMeta);

      // `init`: resolve-base keeps the build's clicks only on a first build.
      expect(base.buildSpec.generationMode).toBe("init");
      expect(base.buildSpec.initBuildChoices?.dossierIds).toEqual(["calcom-booking", "stripe-checkout"]);
      expect(base.dossierSelection?.selected.map(({ entry }) => entry.id)).toContain("calcom-booking");
      // F2 as before: payment is not injected into the design round, it is parked with its chosen sibling.
      expect(base.dossierSelection?.selected.map(({ entry }) => entry.id)).not.toContain("stripe-checkout");
      expect(base.mutedCapabilities).toEqual(["payments"]);
      expect(base.mutedDossierIds).toEqual(["stripe-checkout"]);
      expect(integrationsBuild(base)).toEqual(["stripe-checkout"]);
    });

    it("keeps the clicked blocks when the interpretation does not answer (D2: the safe default keeps clicks)", async () => {
      vi.stubEnv(INTERPRETATION_KEY, "interpretation");
      const { parsedMeta } = await run();
      const base = await orchestrate(parsedMeta, true);

      expect(base.interpretationDecision).toMatchObject({ source: "fallback" });
      expect(base.interpretationFallback).toEqual({ reason: "timeout" });
      expect(base.interpretationDecision?.add).toEqual(expect.arrayContaining(["booking", "payments"]));
      expect(base.dossierSelection?.selected.map(({ entry }) => entry.id)).toContain("calcom-booking");
      expect(base.mutedDossierIds).toEqual(["stripe-checkout"]);
      expect(integrationsBuild(base)).toEqual(["stripe-checkout"]);
    });

    it("selects and parks nothing without a tick", async () => {
      inputMock.mockResolvedValue(stored);
      vi.stubEnv(INTERPRETATION_KEY, "interpretation");
      const { parsedMeta } = await run();
      const base = await orchestrate(parsedMeta, true);

      expect(base.buildSpec.initBuildChoices?.dossierIds).toBeUndefined();
      expect(base.interpretationDecision).toMatchObject({ source: "fallback", add: [] });
      expect(base.mutedDossierIds ?? []).toEqual([]);
      expect(integrationsBuild(base)).toEqual([]);
    });
  });

  it("steps aside for a chat no invitation points at: the phase does not apply", async () => {
    inputMock.mockResolvedValue(null);
    const { result, parsedMeta } = await run();
    expect(result).toBeNull();
    expect(parsedMeta.brief).toBeFalsy();
    expect(briefMock).not.toHaveBeenCalled();
  });

  describe("the campaign's first build is always a website (ägarbeslut 2026-12-10)", () => {
    // Alina's start from the mail link: the builder's address carries no
    // `buildMethod`, and the text has two dashboard words. Outside the campaign
    // that is enough for an auto-matched app scaffold to promote the build to app.
    const APP_WORDED = "Gör en färdig första version av sajten för Norrtälje Snickeri & Bygg AB. Kunderna ska se statistik och en översikt över sina pågående projekt.";

    /** The codegen turn's own path: parsedMeta → orchestration input → resolved base. */
    function orchestrate(parsedMeta: ReturnType<typeof parseChatRequestMeta>) {
      const input = buildFollowUpOrchestrationInput({
        mode: "codegen",
        optimizedMessage: APP_WORDED,
        message: APP_WORDED,
        buildIntent: parsedMeta.buildIntent,
        parsedMeta,
        resolvedImageGenerations: false,
        designReferences: [],
        persistedScaffoldId: null,
        previousFilesCount: 0,
        hasFollowUpBase: false,
        ignorePersistedScaffoldForMatch: false,
        promptStrategyMeta: { strategy: "direct", promptType: "followup_general" },
        existingRoutePaths: [],
        existingShellRoutePaths: [],
        followUpCapabilityDetection: {
          capabilities: [], capabilityIds: [], tierByCapability: {}, wordCount: 0,
          referencesExistingCapability: false, modifyReferenceMatches: [],
        },
        followUpIntent: null,
        orchestrationSnapshot: null,
        engineModelId: "gpt-5.4",
        chatId: "chat_1",
      });
      return resolveOrchestrationBase({ ...input, embeddingScaffoldMatch: false }, { includeRemoteUiRecipes: false });
    }

    async function phase(parsedMeta: ReturnType<typeof parseChatRequestMeta>) {
      const { result } = await stop(parsedMeta);
      expect(result).not.toBeInstanceOf(Response);
      return parsedMeta;
    }

    it("builds a website from the mail link even when Alina's text has app words", async () => {
      const parsedMeta = await phase(parseChatRequestMeta({}));

      const base = await orchestrate(parsedMeta);
      expect(base.buildSpec.buildIntent).toBe("website");
      expect(isAppScaffold(base.resolvedScaffold?.id)).toBe(false);
      expect(parsedMeta.buildMethod).toBe("kostnadsfri");
      expect(parsedMeta.buildIntent).toBe("website");
    });

    it("holds against a request that asks for an app", async () => {
      const parsedMeta = await phase(parseChatRequestMeta({ buildIntent: "app", buildIntentExplicit: true }));

      const base = await orchestrate(parsedMeta);
      expect(base.buildSpec.buildIntent).toBe("website");
      expect(isAppScaffold(base.resolvedScaffold?.id)).toBe(false);
      expect(parsedMeta.buildIntent).toBe("website");
    });

    it("leaves free text outside the campaign as today: the same words still promote to app", async () => {
      inputMock.mockResolvedValue(null);
      const parsedMeta = await phase(parseChatRequestMeta({}));

      expect(parsedMeta.buildMethod).toBeNull();
      const base = await orchestrate(parsedMeta);
      expect(base.buildSpec.buildIntent).toBe("app");
      expect(isAppScaffold(base.resolvedScaffold?.id)).toBe(true);
    });

    it("keeps the /kostnadsfri page's own lock, which needs no campaign phase", async () => {
      const parsedMeta = parseChatRequestMeta({ buildMethod: "kostnadsfri", buildIntent: "app" });

      expect(parsedMeta.buildIntent).toBe("website");
      const base = await orchestrate(parsedMeta);
      expect(base.buildSpec.buildIntent).toBe("website");
      expect(isAppScaffold(base.resolvedScaffold?.id)).toBe(false);
    });
  });

  describe("the brief's own deadline (KAMPANJBRIEF)", () => {
    // `AbortSignal.timeout` runs on Node's own timer, which fake timers do not
    // reach. The stand-in uses the faked `setTimeout`, so the test owns the clock.
    let timeoutSpy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")), ms);
        return controller.signal;
      });
    });
    afterEach(() => {
      timeoutSpy.mockRestore();
      vi.useRealTimers();
    });

    /**
     * A brief pass that takes `ms`, and like the real one gives `null` as soon
     * as its signal aborts. Resolves `started` once the phase has called it.
     */
    function briefTaking(ms: number) {
      let started!: () => void;
      const startedPromise = new Promise<void>((resolve) => { started = resolve; });
      briefMock.mockImplementation((params) => new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ brief: { projectTitle: "Slow brief" }, modelUsed: "fixture-model", trace: {} as never }), ms);
        params.signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(null); }, { once: true });
        started();
      }));
      return startedPromise;
    }

    function phaseWith(signal?: AbortSignal) {
      const parsedMeta = parseChatRequestMeta({ buildIntent: "website" });
      const result = runCampaignFirstBuildPhase({
        chatId: "chat_1",
        projectId: "project_1",
        message: MESSAGE,
        metaPromptAssistModel: null,
        resolvedModelTier: "premium" as never,
        resolvedImageGenerations: true,
        req: new Request("https://sajtmaskin.test/api/engine/chats/chat_1/stream", { method: "POST", signal }),
        parsedMeta,
      }).then((value) => value as Exclude<typeof value, Response | null>);
      return { result, parsedMeta };
    }

    it("uses a brief that takes 100 s, which the shared 70 s deadline used to drop", async () => {
      const started = briefTaking(100_000);
      const { result, parsedMeta } = phaseWith();
      await started;
      await vi.advanceTimersByTimeAsync(100_000);

      const value = await result;
      expect(value.brief).toEqual({ projectTitle: "Slow brief" });
      expect(parsedMeta.brief).toEqual({ projectTitle: "Slow brief" });
      expect(value.briefOutcome).toEqual({ applied: true, missing: null, durationMs: 100_000, limitMs: 150_000 });
    });

    it("goes on without a brief past 150 s and says it was the deadline", async () => {
      const started = briefTaking(200_000);
      const { result, parsedMeta } = phaseWith();
      await started;
      await vi.advanceTimersByTimeAsync(149_999);
      expect(briefMock.mock.calls[0][0].signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      const value = await result;
      expect(value.brief).toBeNull();
      expect(parsedMeta.brief).toBeFalsy();
      // The build keeps the company's facts and answers.
      expect(value.context).toContain("- Name: «Norrtälje Snickeri & Bygg AB»");
      expect(value.briefOutcome).toEqual({ applied: false, missing: "timeout", durationMs: 150_000, limitMs: 150_000 });
    });

    it("stops the brief at once when the customer aborts, and says so", async () => {
      const customer = new AbortController();
      const started = briefTaking(100_000);
      const { result } = phaseWith(customer.signal);
      await started;
      await vi.advanceTimersByTimeAsync(5_000);
      customer.abort();

      // No more time passes: the phase answers on the abort itself.
      const value = await result;
      expect(value.brief).toBeNull();
      expect(value.briefOutcome).toEqual({ applied: false, missing: "aborted", durationMs: 5_000, limitMs: 150_000 });
    });

    it("tells a failed pass from the deadline and the customer's abort", async () => {
      briefMock.mockResolvedValue(null);
      const { result } = phaseWith();

      expect((await result).briefOutcome).toMatchObject({ applied: false, missing: "error" });
    });
  });

  describe("when the invitation's draft cannot be read", () => {
    let warn: ReturnType<typeof vi.spyOn>;
    let error: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      error = vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => {
      warn.mockRestore();
      error.mockRestore();
    });

    async function stopped() {
      const { result, parsedMeta } = await stop();
      expect(result).toBeInstanceOf(Response);
      expect(briefMock).not.toHaveBeenCalled();
      expect(parsedMeta.brief).toBeFalsy();
      const response = result as Response;
      return { response, body: await response.json() as Record<string, unknown> };
    }

    it("stops the turn on a dropped connection, as our passing fault the customer may retry", async () => {
      inputMock.mockRejectedValue(Object.assign(new Error("Connection terminated unexpectedly"), { code: "ECONNRESET" }));
      const { response, body } = await stopped();
      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe(String(TRANSIENT_DB_RETRY_AFTER_SECONDS));
      expect(body).toMatchObject({ code: CAMPAIGN_DRAFT_UNAVAILABLE_CODE, failureClass: "transient", error: OUR_FAULT_TRANSIENT_SV });
      expect(String(warn.mock.calls[0]?.[0])).toContain("class=transient");
    });

    it("stops the turn on any other read error, as our fault that a retry does not fix", async () => {
      inputMock.mockRejectedValue(new Error("column \"extra_data\" does not exist"));
      const { response, body } = await stopped();
      expect(response.status).toBe(500);
      expect(body).toMatchObject({ code: CAMPAIGN_DRAFT_UNAVAILABLE_CODE, failureClass: "unexpected", error: OUR_FAULT_PERMANENT_SV });
      expect(String(error.mock.calls[0]?.[0])).toContain("class=unexpected");
    });

    it("stops the turn when the invitation's stored draft cannot be read, instead of building as an ordinary chat", async () => {
      inputMock.mockResolvedValue("unreadable_draft");
      const { response, body } = await stopped();
      expect(response.status).toBe(500);
      expect(response.headers.get("Retry-After")).toBeNull();
      expect(body).toMatchObject({ code: CAMPAIGN_DRAFT_UNAVAILABLE_CODE, failureClass: "unreadable", error: OUR_FAULT_PERMANENT_SV, retryAfter: null });
      expect(String(error.mock.calls[0]?.[0])).toContain("class=unreadable");
    });

    it("stops the turn when the stored draft cannot be described, instead of building without it", async () => {
      inputMock.mockResolvedValue({ ...stored, site: null as never });
      const { response, body } = await stopped();
      expect(response.status).toBe(500);
      expect(body).toMatchObject({ code: CAMPAIGN_DRAFT_UNAVAILABLE_CODE, failureClass: "undescribable" });
      expect(String(error.mock.calls[0]?.[0])).toContain("class=undescribable");
    });
  });
});

describe("classifyCampaignDraftReadError", () => {
  it("tells a passing connection fault from our other infrastructure and from a plain bug", () => {
    expect(classifyCampaignDraftReadError(Object.assign(new Error("x"), { code: "57P01" }))).toBe("transient");
    expect(classifyCampaignDraftReadError(new Error("timeout exceeded when trying to connect"))).toBe("transient");
    expect(classifyCampaignDraftReadError(new Error("Database not configured."))).toBe("infrastructure");
    expect(classifyCampaignDraftReadError(new Error("boom"))).toBe("unexpected");
  });
});
