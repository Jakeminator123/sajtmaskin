import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CustomerIntent } from "@/lib/builder/customer-intent";
import { detectFollowUpCapabilities } from "@/lib/builder/follow-up-capability-detection";
import { resolveOrchestrationBase } from "@/lib/gen/orchestrate/resolve-base";
import { buildAlinaPlan, normalizeAlinaPlan } from "@/lib/kostnadsfri/alina-plan";
import { buildAlinaQuestions } from "@/lib/kostnadsfri/alina-questions";
import { composeAlinaStartPrompt, normalizeAlinaAnswers, type AlinaAnswerInput } from "@/lib/kostnadsfri/alina-start-prompt";
import { alinaPlanSiteFor } from "@/lib/kostnadsfri/draft-floor";
import { prepareQuickSite, type QuickSite } from "@/lib/kostnadsfri/quick-site";
import { buildFollowUpOrchestrationInput } from "../follow-up-orchestration-input";
import { parseChatRequestMeta } from "../parse-chat-request-meta";
import { runCampaignFirstBuildPhase } from "./campaign-first-build-phase";

// Dokument 05 §3B, B4, B7 och F17 (2026-12-12): kubens «Boka ett möte» är en
// bokningsförfrågan, inte Cal.com-blocket med exempeltider, och en bortvald del
// når motorn. Hela kedjan körs: kubens svar och plan → kundens första meddelande
// → kampanjfasen → orkestreringens indata → nyckelord och dossierval. Bara
// briefens modellanrop, inbjudans lagrade skiss och mejlets bild är attrapper.
vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { ...actual, FEATURES: { ...actual.FEATURES, useDossierPipeline: true } };
});
vi.mock("@/lib/builder/site-brief-generation", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/builder/site-brief-generation")>(),
  tryGenerateServerAutoBrief: vi.fn(),
}));
vi.mock("@/lib/db/services/kostnadsfri-quick-start", () => ({
  readCampaignFirstBuildInput: vi.fn(),
}));
vi.mock("@/lib/kostnadsfri/quick-email-image", () => ({
  renderQuickDraftJpeg: vi.fn(),
}));
// B9: the phase reads Företagsuppgifter on the server; none confirmed here.
vi.mock("@/lib/projects/business-facts-loader", () => ({
  loadBusinessFactsForProject: vi.fn(async () => null),
}));

import { tryGenerateServerAutoBrief } from "@/lib/builder/site-brief-generation";
import { readCampaignFirstBuildInput } from "@/lib/db/services/kostnadsfri-quick-start";
import { renderQuickDraftJpeg } from "@/lib/kostnadsfri/quick-email-image";

const briefMock = vi.mocked(tryGenerateServerAutoBrief);
const inputMock = vi.mocked(readCampaignFirstBuildInput);

const ACTIVITY = "Bolaget ska bedriva konsultverksamhet inom IT och mjukvaruutveckling.";
const site = prepareQuickSite({
  companyName: "Provbolaget IT AB",
  industry: "IT – Konsult",
  businessDescription: ACTIVITY,
  city: "Uppsala",
}) as QuickSite;
const facts = { companyName: "Provbolaget IT AB", industryLabel: "IT-konsult", place: "Uppsala" };
/** The plan as the cube showed it: the sketch's parts are preselected too. */
const planSite = alinaPlanSiteFor(site);

/** The kube's answers and plan as the server normalizes them, and the customer's first message. */
function cube({ bokning, edge, action = "boka" }: { bokning: boolean; edge?: string; action?: string }) {
  const raw: AlinaAnswerInput[] = [{ questionId: "action", choiceId: action }];
  if (edge) raw.push({ questionId: "edge", text: edge });
  const answers = normalizeAlinaAnswers(site, raw);
  const chosen = buildAlinaPlan(planSite, answers)
    .filter((section) => section.selected && (bokning || section.id !== "bokning"))
    .map((section) => section.id);
  const sections = normalizeAlinaPlan(planSite, answers, chosen)!;
  const message = composeAlinaStartPrompt({ site, facts, answers, sections });
  return { message, stored: { site, facts, activity: ACTIVITY, answers, sections } };
}

/** The brief's interpretation as the handler hands it on: none, an empty one, or one that grounds the button. */
const INTENTS: Record<string, CustomerIntent | undefined> = {
  "the brief's capability list": undefined,
  "an empty interpretation (vocabulary hit)": { subject: null, requested: [], excluded: [], preserve: [], references: [] },
  "an interpretation that grounds the button": {
    subject: null,
    requested: [{ capability: "booking", description: "Besökaren kan boka ett möte", evidence: "Boka ett möte" }],
    excluded: [],
    preserve: [],
    references: [],
  },
};

/** The code turn's own path for the customer's first message: phase → orchestration input → resolved base. */
async function build(
  { message, stored }: ReturnType<typeof cube>,
  { campaign = true, intent }: { campaign?: boolean; intent?: CustomerIntent },
) {
  inputMock.mockResolvedValue(campaign ? stored : null);
  const parsedMeta = parseChatRequestMeta({});
  const phase = await runCampaignFirstBuildPhase({
    chatId: "chat_1",
    projectId: "project_1",
    message,
    metaPromptAssistModel: null,
    resolvedModelTier: "premium" as never,
    resolvedImageGenerations: false,
    req: new Request("https://sajtmaskin.test/api/engine/chats/chat_1/stream", { method: "POST" }),
    parsedMeta,
  });
  expect(phase).not.toBeInstanceOf(Response);
  const context = phase && !(phase instanceof Response) ? phase.context : "";
  const input = buildFollowUpOrchestrationInput({
    mode: "codegen",
    optimizedMessage: context ? `${message}\n\n${context}` : message,
    message,
    originalCustomerPrompt: message,
    customerIntent: intent,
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
    followUpCapabilityDetection: detectFollowUpCapabilities(message, { mode: "init" }),
    followUpIntent: null,
    orchestrationSnapshot: null,
    engineModelId: "gpt-5.4",
    chatId: "chat_1",
  });
  const base = await resolveOrchestrationBase({ ...input, embeddingScaffoldMatch: false }, { includeRemoteUiRecipes: false });
  return { base, parsedMeta, context };
}

const hostedBooking = (base: Awaited<ReturnType<typeof resolveOrchestrationBase>>) =>
  base.dossierSelection?.selected.map(({ entry }) => entry.id).filter((id) => id === "calcom-booking") ?? [];

describe("the kube's booking part in the campaign's first build (dokument 05 §3B)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    briefMock.mockResolvedValue({
      brief: { projectTitle: "Provbolaget IT", requestedCapabilities: ["booking"] },
      modelUsed: "fixture-model",
      trace: {} as never,
    });
    vi.mocked(renderQuickDraftJpeg).mockResolvedValue(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  });

  it("is the IT theme's «Boka ett möte», which the vocabulary reads as an appointment", () => {
    const action = buildAlinaQuestions(site).find((question) => question.id === "action");
    expect(action?.choices.find((choice) => choice.id === "boka")?.label).toBe("Boka ett möte");
    const { message, stored } = cube({ bokning: true });
    expect(stored.sections).toContain("bokning");
    expect(message).toContain("«Boka ett möte»");
    expect(detectFollowUpCapabilities(message, { mode: "init" }).capabilityIds).toContain("booking");
  });

  it.each(Object.keys(INTENTS))("builds a booking request, not the hosted scheduler, from %s", async (name) => {
    const { base, parsedMeta, context } = await build(cube({ bokning: true }), { intent: INTENTS[name] });
    expect(hostedBooking(base)).toEqual([]);
    expect(base.dossierSelection?.byCapability.booking).toBeUndefined();
    expect(base.effectiveBrief?.requestedCapabilities ?? []).not.toContain("booking");
    // Not a deselection: the request form stays in the build's instructions.
    expect(parsedMeta.initBuildChoices?.excludedDossierIds).toBeUndefined();
    expect(context).toContain("A booking request section");
    expect(context).toContain("Never invent times, prices or availability.");
  });

  it.each(Object.keys(INTENTS))("keeps the customer's explicit Cal.com order, from %s", async (name) => {
    const { base } = await build(cube({ bokning: true, edge: "Kunderna bokar möten i vår Cal.com-kalender" }), { intent: INTENTS[name] });
    expect(base.dossierSelection?.byCapability.booking).toEqual(["calcom-booking"]);
  });

  it("keeps a request for a real booking calendar as an explicit order", async () => {
    const { base } = await build(cube({ bokning: true, edge: "Vi vill ha en riktig bokningskalender" }), { intent: INTENTS["an empty interpretation (vocabulary hit)"] });
    expect(base.dossierSelection?.byCapability.booking).toEqual(["calcom-booking"]);
  });

  it("reads a negated provider as no order", async () => {
    const { base } = await build(cube({ bokning: true, edge: "Inte Cal.com, bara ett enkelt formulär" }), { intent: INTENTS["an empty interpretation (vocabulary hit)"] });
    expect(hostedBooking(base)).toEqual([]);
  });

  it.each(Object.keys(INTENTS))("hands a part left unticked to the engine as a deselection, from %s", async (name) => {
    // The visitor still answered «Boka ett möte», so the message keeps the words.
    const unticked = cube({ bokning: false, edge: "Kunderna bokar möten i vår Cal.com-kalender" });
    expect(unticked.stored.sections).not.toContain("bokning");
    expect(unticked.message).toContain("«Boka ett möte»");
    const { base, parsedMeta } = await build(unticked, { intent: INTENTS[name] });
    expect(parsedMeta.initBuildChoices?.excludedDossierIds).toEqual(["calcom-booking"]);
    expect(hostedBooking(base)).toEqual([]);
    expect(base.dossierSelection?.byCapability.booking).toBeUndefined();
    // The brief is told as well (Byggval's own exclusion text).
    expect(briefMock.mock.calls[0][0].variantHints).toContain("calcom-booking");
  });

  describe("a booking part the cube never preselected (review F1 on #2219)", () => {
    // The visitor wants visitors to send a question, so «Boka ett möte» stays unticked as offered.
    it("is offered unticked in the IT theme", () => {
      const answers = normalizeAlinaAnswers(site, [{ questionId: "action", choiceId: "fraga" }]);
      expect(buildAlinaPlan(planSite, answers).find((section) => section.id === "bokning")?.selected).toBe(false);
    });

    it.each(Object.keys(INTENTS))("keeps the customer's own Cal.com order and is no deselection, from %s", async (name) => {
      const untouched = cube({ bokning: false, action: "fraga", edge: "Boka ett möte via Cal.com" });
      expect(untouched.stored.sections).not.toContain("bokning");
      const { base, parsedMeta } = await build(untouched, { intent: INTENTS[name] });
      expect(parsedMeta.initBuildChoices?.excludedDossierIds).toBeUndefined();
      expect(base.dossierSelection?.byCapability.booking).toEqual(["calcom-booking"]);
    });

    it("adds neither a deselection nor the scheduler without booking words", async () => {
      const { base, parsedMeta } = await build(cube({ bokning: false, action: "fraga" }), {
        intent: INTENTS["an empty interpretation (vocabulary hit)"],
      });
      expect(parsedMeta.initBuildChoices?.excludedDossierIds).toBeUndefined();
      expect(hostedBooking(base)).toEqual([]);
    });
  });

  it("leaves the ordinary builder as today: the same message outside the campaign selects the scheduler", async () => {
    const { base, parsedMeta } = await build(cube({ bokning: true }), {
      campaign: false,
      intent: INTENTS["an empty interpretation (vocabulary hit)"],
    });
    expect(parsedMeta.campaignFirstBuild).toBeUndefined();
    expect(base.dossierSelection?.byCapability.booking).toEqual(["calcom-booking"]);
  });
});
