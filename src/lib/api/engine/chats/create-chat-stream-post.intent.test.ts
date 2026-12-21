// Drive the real create handler through its pre-brief boundary. Only external
// admission/context and downstream generation are stubbed; scaffold matching,
// request intent, variants and hint formatting remain the production owners.
import { beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
const buildOrders = vi.hoisted(() => ({ replay: vi.fn(async () => null as Response | null), accept: vi.fn<(order: unknown) => Promise<Response | null>>(async () => null), fail: vi.fn(async () => {}) }));
vi.mock("@/lib/db/services/build-request", async (original) => ({
  ...await original<typeof import("@/lib/db/services/build-request")>(),
  replayBuildRequest: buildOrders.replay, acceptBuildRequest: buildOrders.accept, failBuildRequest: buildOrders.fail,
}));

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { ...actual, FEATURES: { ...actual.FEATURES, useDossierPipeline: true } };
});
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _key: string, run: () => unknown) => run(),
}));
// Företagsuppgifter read the DB; this test has no POSTGRES_URL.
vi.mock("@/lib/projects/business-facts-loader", () => ({
  loadBusinessFactsForProject: vi.fn(async () => null),
}));
vi.mock("@/lib/gen/stream/generation-work", () => ({
  runWithGenerationWork: (run: (done: () => Promise<void>) => unknown) =>
    run(() => Promise.resolve()),
  keepGenerationCleanupAlive: (pending: Promise<unknown>) => { void pending.catch(() => {}); },
  generationAbortSignal: (req: Request) => req.signal,
  detachGenerationFromClient: (response: Response) => response,
  watchGenerationStop: () => {},
}));
vi.mock("@/lib/observability/llm-usage", () => ({
  runWithLlmUsageContext: (_context: unknown, run: () => unknown) => run(),
  setLlmUsageContext: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({
  ensureSessionIdFromRequest: () => ({ sessionId: "fixture-session" }),
}));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: vi.fn(async () => null) }));
vi.mock("@/lib/bot-protection", () => ({ requireNotBot: () => null }));
vi.mock("@/lib/tenant", () => ({ resolveAppProjectIdForRequest: vi.fn(async () => null) }));
vi.mock("@/lib/db/services/guided-chat-start", () => ({
  GuidedChatStartError: class extends Error {},
  readGuidedChatStart: vi.fn(async () => null),
}));
vi.mock("@/lib/credits/generation-admission", () => ({
  prepareGenerationCredits: vi.fn(async () => ({
    ok: true,
    user: { id: "fixture-user" },
    generationLock: null,
  })),
}));
vi.mock("@/lib/builder/audit-handoff-resolve", () => ({
  resolveAuditHandoffForOwner: vi.fn(async () => null),
}));
vi.mock("@/lib/kostnadsfri/wizard-snapshot-resolve", () => ({
  resolveKostnadsfriWizardSnapshotForOwner: vi.fn(async () => null),
}));
vi.mock("@/lib/media/rehost-remote-image", () => ({ rehostAuditSourceImages: vi.fn() }));
vi.mock("@/lib/gen/attachment-text-hydrate", () => ({
  appendHydratedTextAttachmentExcerpts: vi.fn(async (prompt: string) => prompt),
}));
vi.mock("@/lib/gen/preview/preview-prewarm", () => ({
  createPreviewPrewarmLeaseKey: () => "fixture-lease",
  prewarmPreviewSession: vi.fn(),
}));
vi.mock("@/lib/gen/stream/generation-lock", () => ({
  bindUserGenerationLockToResponse: (response: Response) => response,
  acquireChatGenerationLock: vi.fn(),
  bindChatGenerationLockToResponse: vi.fn(),
  chatGenerationLockFailureResponse: vi.fn(),
  releaseChatGenerationLock: vi.fn(),
}));
vi.mock("./stream-error-response", () => ({
  buildEngineStreamResponse: vi.fn(),
  buildStreamErrorResponse: () =>
    new Response("stopped at keyless brief boundary", { status: 500 }),
}));
vi.mock("@/lib/builder/server-auto-brief-policy", () => ({
  shouldRunServerAutoBrief: () => true,
  createServerAutoBriefSignal: (signal: AbortSignal) => signal,
}));
vi.mock("@/lib/builder/site-brief-generation", () => ({
  tryGenerateCustomerIntent: vi.fn(async () => null),
  tryGenerateServerAutoBrief: vi.fn(async () => {
    throw new Error("keyless brief boundary");
  }),
}));
vi.mock("@/lib/gen/scaffold-variants/variant-hints", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gen/scaffold-variants/variant-hints")>();
  return { ...actual, buildVariantHintsForBrief: vi.fn(actual.buildVariantHintsForBrief) };
});
// Projekttaket vid första chatten (SM-133). Standard: tillåtet, och chatten
// skrivs genom en skenbar transaktion så att testet ser att den går den vägen.
const projectCapState = vi.hoisted(() => ({
  early: { allowed: true } as
    | { allowed: true }
    | { allowed: false; reason: string; limit: number; current: number },
  locked: null as null | { allowed: false; reason: string; limit: number; current: number },
}));
vi.mock("@/lib/projects/project-cap", () => ({
  checkProjectCapForFirstChat: async () => projectCapState.early,
  createFirstChatWithinProjectCap: async ({
    createChat,
  }: {
    createChat: (database: unknown) => Promise<unknown>;
  }) =>
    projectCapState.locked
      ? { status: "project_limit", denial: projectCapState.locked }
      : { status: "created", chat: await createChat("project-cap-tx") },
}));

beforeEach(() => {
  projectCapState.early = { allowed: true };
  projectCapState.locked = null;
});

vi.mock("@/lib/db/chat-repository-pg", () => ({ createChat: vi.fn() }));
vi.mock("@/lib/db/services/kostnadsfri-campaign", () => ({
  bindKostnadsfriCampaignInitialChat: vi.fn(),
}));
vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn(), devLogStartNewSite: vi.fn() }));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn() }));
vi.mock("./create-chat-prompt-log", () => ({
  attachCreateChatPromptLogChatId: vi.fn(),
  recordCreateChatPromptLog: vi.fn(),
}));
vi.mock("./credits-handler", () => ({ createCommitCreditsOnce: vi.fn(), createUnbilledOrderRecorder: vi.fn() }));
vi.mock("./configured-env-keys", () => ({ resolveConfiguredEnvKeys: vi.fn() }));
vi.mock("@/lib/gen/orchestrate", () => ({
  buildGenerationInputPackage: vi.fn(),
  finalizeOrchestrationPrompts: vi.fn(),
  prepareGenerationContext: vi.fn(),
  resolveOrchestrationBase: vi.fn(),
  writeOrchestrationDynamicDump: vi.fn(),
}));
vi.mock("@/lib/own-engine/session/own-engine-pipeline-generation", () => ({
  createOwnEnginePipelineAndGenerationStream: vi.fn(),
}));
vi.mock("@/lib/own-engine/session/own-engine-build-session", () => ({
  buildOwnEngineGenerationStreamMeta: vi.fn(),
}));
vi.mock("@/lib/own-engine/session/own-engine-plan-mode", () => ({
  computePlanModePlannerPrompts: vi.fn(),
  dumpPlanModePlannerPrompts: vi.fn(),
  logPlanModeGenerationStart: vi.fn(),
  resolvePlanModePlannerSettings: vi.fn(),
}));
vi.mock("./create-chat-plan-mode-trace", () => ({
  startTracedCreateChatPlanModeResponse: vi.fn(),
}));

import { tryGenerateCustomerIntent, tryGenerateServerAutoBrief } from "@/lib/builder/site-brief-generation";
import { buildVariantHintsForBrief } from "@/lib/gen/scaffold-variants/variant-hints";
import { getVariantById } from "@/lib/gen/scaffold-variants/registry";
import { handleCreateChatStreamPost } from "./create-chat-stream-post";
import { createCommitCreditsOnce } from "./credits-handler";
import { resolveAppProjectIdForRequest } from "@/lib/tenant";
import { resolveConfiguredEnvKeys } from "./configured-env-keys";
import { resolveOrchestrationBase, finalizeOrchestrationPrompts, buildGenerationInputPackage, prepareGenerationContext } from "@/lib/gen/orchestrate";
import { resolvePlanModePlannerSettings } from "@/lib/own-engine/session/own-engine-plan-mode";
import { prepareGenerationCredits } from "@/lib/credits/generation-admission";
import { getCurrentUser } from "@/lib/auth/auth";
import { appendHydratedTextAttachmentExcerpts } from "@/lib/gen/attachment-text-hydrate";
import { rehostAuditSourceImages } from "@/lib/media/rehost-remote-image";
import { createInitialVersion } from "@/app/demo/_lib/mock-data";
import { sketchOrder } from "@/app/demo/_lib/studio-order";
import { buildInitBuildChoicesMeta } from "@/lib/builder/init-build-choices";
import { detectFollowUpCapabilities } from "@/lib/builder/follow-up-capability-detection";
import { buildRoutePlan } from "@/lib/gen/route-plan";
import { loadBusinessFactsForProject } from "@/lib/projects/business-facts-loader";
import { resolveAuditHandoffForOwner } from "@/lib/builder/audit-handoff-resolve";
import { deriveAuditInitHints, extractAuditHandoffPayload } from "@/lib/builder/audit-handoff";
import { matchStrategyEnvKey } from "@/lib/ai-models/load-manifest";

const landingPrompt = "Bygg en landing page med hero och call to action för ett lokalt företag";
const dashboardPrompt = "Bygg en dashboard med analytics, charts, metrics, kpi och reports";

describe("ordinary initial full-build receipt placement", () => {
  const request = () => new Request("https://example.com/api/engine/chats/stream", {
    method: "POST", headers: { "content-type": "application/json", "x-build-request-id": "11111111-1111-4111-8111-111111111111" },
    body: JSON.stringify({ message: landingPrompt, meta: { appProjectId: "fixture-project", engineOperation: "build" } }),
  });
  it("replays a saved ordinary full order before credits, brief, chat insertion or generation", async () => {
    vi.mocked(getCurrentUser).mockResolvedValueOnce({ id: "fixture-user" } as never);
    buildOrders.replay.mockResolvedValueOnce(Response.json({ id: "saved-chat", reusedBuildRequest: true }));
    const response = await handleCreateChatStreamPost(request());
    expect(await response.json()).toMatchObject({ id: "saved-chat", reusedBuildRequest: true });
    expect(prepareGenerationCredits).not.toHaveBeenCalled();
    expect(tryGenerateServerAutoBrief).not.toHaveBeenCalled();
    expect(buildOrders.accept).not.toHaveBeenCalled();
  });
  it("does not claim a rejected unauthenticated/credit order; the same request can be repaired", async () => {
    vi.mocked(prepareGenerationCredits).mockResolvedValueOnce({ ok: false, response: Response.json({ requiresAuth: true }, { status: 401 }) } as never);
    expect((await handleCreateChatStreamPost(request())).status).toBe(401);
    expect(buildOrders.accept).not.toHaveBeenCalled();
    await handleCreateChatStreamPost(request());
    expect(buildOrders.accept).toHaveBeenCalledTimes(1);
    expect(buildOrders.accept.mock.calls[0][0]).toMatchObject({ userId: "fixture-user", projectId: "fixture-project" });
  });
  it("does not touch a private receipt until project ownership is resolved", async () => {
    vi.mocked(resolveAppProjectIdForRequest).mockResolvedValueOnce(null);
    expect((await handleCreateChatStreamPost(request())).status).toBe(400);
    expect(buildOrders.replay).not.toHaveBeenCalled();
    expect(buildOrders.accept).not.toHaveBeenCalled();
  });
  it("marks an accepted init's pre-stream failure without reporting its bound chat as a completed build", async () => {
    await handleCreateChatStreamPost(request()); // Existing fixture fails at the initial brief boundary.
    expect(buildOrders.accept).toHaveBeenCalledOnce();
    expect(buildOrders.fail).toHaveBeenCalledOnce();
  });
  // D04, point B: a new build order is checked against the account's
  // quality-gate build block under the admission lease.
  it("asks admission to apply the quality-gate build block to a new build order", async () => {
    await handleCreateChatStreamPost(request());
    expect(prepareGenerationCredits).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), expect.anything(), expect.anything(), { qualityGateBuildBlock: true, ourCostBuildBlock: true });
  });
  it("H20: ties a charge without a version (a plan, a question) to the accepted order", async () => {
    vi.mocked(tryGenerateServerAutoBrief).mockResolvedValueOnce(null as never); // Past the brief boundary.
    await handleCreateChatStreamPost(request());
    const accepted = buildOrders.accept.mock.calls[0][0] as { id: string };
    expect(accepted.id).toMatch(/^build_request:[0-9a-f]{64}$/);
    expect(createCommitCreditsOnce).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ fixedChargeKey: accepted.id }));
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveAppProjectIdForRequest).mockReset().mockResolvedValue("fixture-project");
});

describe("create handler — actual scaffold/variant hints before the brief", () => {
  it.each(["sketch copy only", "sketch booking keyword", "saved legacy order", "explicit request", "explicit selection"] as const)(
    "resolves the Bankkollen init from customer requirements and choices: %s",
    async (scenario) => {
      const idea = "En sajt som heter Bankkollen där besökare kan jämföra och betygsätta banker.";
      const sketchBookingKeyword = scenario === "sketch booking keyword";
      const outline = {
        mode: "comparison" as const,
        headline: "Bankkollen – jämför banker och sätt ditt eget betyg",
        intro: "Jämför hur du får hjälp hos de fiktiva exempelbankerna nedan.",
        collectionTitle: "Tre exempelbanker – så når du kundservice",
        items: [
          { name: "Exempelbank A – i appen", detail: "Ställ din fråga i appens chatt." },
          // «Boka ett möte» is an appointment keyword since 2026-12-10, so it
          // is the keyword case; a bare «Boka» names no appointment object.
          { name: "Exempelbank B – på kontoret", detail: sketchBookingKeyword
            ? "Boka ett möte på kontoret hos banken eller ring kundservice."
            : "Boka på ett kontor eller ring kundservice." },
          { name: "Exempelbank C – på distans", detail: "Välj chatt eller ett bokat videomöte med en rådgivare." },
        ],
      };
      const requested = scenario === "explicit request";
      const selected = scenario === "explicit selection";
      const version = createInitialVersion(idea, "auto");
      const order = sketchOrder({ ...version, sketchChoices: {
        idea, access: "open", pageOutline: outline,
        requests: requested ? ["Lägg till en sida där besökare kan boka tid för rådgivning direkt på sajten."] : [],
        features: selected ? [{ id: "calcom-booking", label: "Tidsbokning", status: "Vald" }] : [],
        design: { id: "starter-neutral", label: "Neutral", scaffoldId: "base-nextjs", headingFont: "Geist", bodyFont: "Geist", dark: true, colors: {} },
      } }, "site");
      const message = scenario === "saved legacy order" ? [
        idea,
        `Startsidan som kunden har sett i skissen: ${outline.headline}. ${outline.intro}`,
        `${outline.collectionTitle}. Låt besökaren välja två alternativ och jämföra dem. Dessa är illustrativa exempel: ` +
          outline.items.map(({ name, detail }) => `${name} – ${detail}`).join(" / ") +
          ". Märk exempeldata tydligt. Hitta inte på kundbetyg eller finansiella uppgifter.",
        "Använd Geist för rubriker och Geist för brödtext.",
        "Besökare får lämna omdömen utan konto.",
      ].join("\n\n") : order.prompt;
      expect(detectFollowUpCapabilities(message, { mode: "init" }).capabilityIds.includes("booking")).toBe(requested || sketchBookingKeyword);
      // The page word alone plans /booking under the per-round ceiling (the
      // first build's default of one page would hide that the word matched).
      expect(buildRoutePlan({ prompt: message, resolvedScaffold: null, generationMode: "init", buildIntent: "website", firstBuildPageCount: null })
        .routes.map(({ path }) => path)).toContain("/booking");

      vi.mocked(tryGenerateServerAutoBrief).mockResolvedValueOnce(null as never);
      vi.mocked(resolveConfiguredEnvKeys).mockResolvedValueOnce(new Set());
      vi.mocked(resolveOrchestrationBase).mockImplementationOnce(async (input) => {
        const actual = await import("@/lib/gen/orchestrate/resolve-base");
        return actual.resolveOrchestrationBase({ ...input, embeddingScaffoldMatch: false }, { includeRemoteUiRecipes: false });
      });
      vi.mocked(finalizeOrchestrationPrompts).mockImplementationOnce(async () => { throw new Error("keyless generation boundary"); });
      await handleCreateChatStreamPost(new Request("https://example.com/api/engine/chats/stream", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ message, meta: { ...buildInitBuildChoicesMeta(order.choices), scaffoldMode: "manual", buildMethod: "freeform" } }),
      }));

      const briefPrompt = vi.mocked(tryGenerateServerAutoBrief).mock.calls[0][0].prompt;
      expect(briefPrompt).toContain("Låt besökaren välja två alternativ och jämföra dem.");
      expect(briefPrompt).toContain("Besökare får lämna omdömen utan konto.");
      expect(briefPrompt).toContain("Använd Geist för rubriker och Geist för brödtext.");
      expect(briefPrompt).not.toContain("Exempelbank");
      const [base, input] = vi.mocked(finalizeOrchestrationPrompts).mock.calls[0];
      expect(base.routePlan.routes.some(({ path }) => path === "/booking")).toBe(requested);
      expect([...base.dossierRequestedCapabilities, ...(base.mutedCapabilities ?? [])].includes("booking")).toBe(requested || selected);
      expect(input.initBuildChoices?.variantId).toBe("starter-neutral");
      expect(input.initBuildChoices?.excludedDossierIds).toEqual(["clerk-auth", "supabase-auth"]);
      expect(input.customInstructions).toContain("Only implement actions, pages and integrations if requested outside that copy or selected by the customer.");
      for (const { name, detail } of outline.items) {
        expect(input.prompt).toContain(name);
        expect(input.prompt).toContain(detail);
      }
    },
  );

  it.each([
    ["style choice", undefined, "warm-local"],
    ["exact variant", "hero-fullbleed-bg", "hero-fullbleed-bg"],
  ] as const)("passes the structured %s and auto color decision to the server brief", async (_label, variantId, expectedVariant) => {
    await handleCreateChatStreamPost(new Request("https://example.com/api/engine/chats/stream", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: landingPrompt, meta: {
        buildIntent: "website", buildIntentExplicit: true,
        pageCountHint: 2, styleChoiceHint: "warm", complexityHint: "simple", variantId,
        designTheme: "orange",
      } }),
    }));
    const hints = vi.mocked(tryGenerateServerAutoBrief).mock.calls[0][0].variantHints;
    expect(hints).toContain("Build intent (user choice): website");
    expect(hints).toContain("Page count ceiling (this round): 2");
    expect(hints).toContain("Style choice: warm");
    expect(hints).toContain("Complexity: simple");
    expect(hints).toContain("Color theme family: orange");
    expect(hints).toContain("Color mode: auto");
    const [scaffold, pinned] = vi.mocked(buildVariantHintsForBrief).mock.calls[0];
    expect(scaffold?.id).toBe("landing-page");
    expect(pinned?.id).toBe(expectedVariant);
    expect(hints).toContain(pinned?.signatureMotif);
    expect(hints).not.toContain("Compare these design directions");
  });

  it.each([
    ["a text document", { url: "https://blob.example/tjanster.txt", filename: "tjanster.txt", mimeType: "text/plain" }, false],
    ["a PDF", { url: "https://blob.example/meny.pdf", filename: "meny.pdf", mimeType: "application/pdf" }, false],
    ["only a mood image", { url: "https://blob.example/stamning.jpg", filename: "stamning.jpg", mimeType: "image/jpeg" }, undefined],
  ] as const)("H09: keeps a short order with %s from brief expansion only when a document is attached", async (_label, attachment, allowExpansion) => {
    await handleCreateChatStreamPost(new Request("https://example.com/api/engine/chats/stream", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "Bygg sajten utifrån bifogad fil", attachments: [attachment] }),
    }));
    expect(tryGenerateServerAutoBrief).toHaveBeenCalledTimes(1);
    expect(vi.mocked(tryGenerateServerAutoBrief).mock.calls[0][0].allowExpansion).toBe(allowExpansion);
  });

  it("uses the customer's own order for matching and brief while preserving the agent's engineering plan", async () => {
    const originalCustomerPrompt = "Gör en portfolio för en vävateljé, helt fritt från bokning och e-handel.";
    const proposedMessage = "Lägg till onlinebokning och sätt en köpknapp i verkstadsportfolion.";
    vi.mocked(tryGenerateServerAutoBrief).mockResolvedValueOnce(null as never);
    vi.mocked(resolveConfiguredEnvKeys).mockResolvedValueOnce(new Set());
    await handleCreateChatStreamPost(new Request("https://example.com/api/engine/chats/stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: proposedMessage, meta: { buildMethod: "freeform", buildOrder: {
        originalCustomerPrompt, agentCustomerTurnId: "customer-turn", agentActionId: "agent-action",
      } } }),
    }));
    expect(vi.mocked(tryGenerateServerAutoBrief).mock.calls[0][0].prompt).toBe(originalCustomerPrompt);
    const input = vi.mocked(resolveOrchestrationBase).mock.calls[0][0];
    expect(input).toMatchObject({
      originalCustomerPrompt, rawPrompt: originalCustomerPrompt, scaffoldMatchPrompt: originalCustomerPrompt,
      capabilitiesPrompt: originalCustomerPrompt, routePlanPrompt: originalCustomerPrompt,
    });
    expect(input.prompt).toContain(proposedMessage);
  });

  it.each([false, true])("rejects a missing/unowned project before paid work (planMode=%s)", async (planMode) => {
    vi.mocked(resolveAppProjectIdForRequest).mockResolvedValueOnce(null);
    const response = await handleCreateChatStreamPost(new Request("https://example.com/api/engine/chats/stream", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: landingPrompt, meta: { planMode } }),
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("valid app project id") });
    expect(prepareGenerationCredits).not.toHaveBeenCalled();
    expect(rehostAuditSourceImages).not.toHaveBeenCalled();
    expect(appendHydratedTextAttachmentExcerpts).not.toHaveBeenCalled();
    expect(tryGenerateServerAutoBrief).not.toHaveBeenCalled();
    expect(resolveOrchestrationBase).not.toHaveBeenCalled();
    expect(buildGenerationInputPackage).not.toHaveBeenCalled();
  });

  it.each([true, false, undefined])("forwards validated materializeImages %s only to the package factory", async (choice) => {
    vi.mocked(tryGenerateServerAutoBrief).mockResolvedValueOnce(null as never);
    vi.mocked(resolveAppProjectIdForRequest).mockResolvedValueOnce("fixture-project");
    vi.mocked(resolveConfiguredEnvKeys).mockResolvedValueOnce(new Set());
    vi.mocked(resolveOrchestrationBase).mockResolvedValueOnce({ resolvedScaffold: null, routePlan: { routes: [] },
      buildSpec: { qualityTarget: "standard", contextPolicy: "normal" } } as never);
    vi.mocked(finalizeOrchestrationPrompts).mockResolvedValueOnce({ engineSystemPrompt: "fixed prompt", variantId: null } as never);
    vi.mocked(buildGenerationInputPackage).mockImplementationOnce(() => { throw new Error("keyless package boundary"); });
    await handleCreateChatStreamPost(new Request("https://example.com/api/engine/chats/stream", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: landingPrompt, thinking: false, imageGenerations: choice !== true, materializeImages: choice }),
    }));
    expect(buildGenerationInputPackage).toHaveBeenCalledTimes(1);
    expect(resolveAppProjectIdForRequest).toHaveBeenCalledTimes(1);
    expect(vi.mocked(buildGenerationInputPackage).mock.calls[0][1]).toMatchObject({ materializeImages: choice === true });
    expect(vi.mocked(resolveOrchestrationBase).mock.calls[0][0]).not.toHaveProperty("materializeImages");
    expect(vi.mocked(finalizeOrchestrationPrompts).mock.calls[0][1]).not.toHaveProperty("materializeImages");
  });
  it.each([
    [
      "stale auto id",
      landingPrompt,
      { scaffoldMode: "auto", scaffoldId: "dashboard" },
      "landing-page",
    ],
    ["template off", dashboardPrompt, { buildIntent: "template", scaffoldMode: "off" }, null],
    ["category off", dashboardPrompt, { buildMethod: "category", scaffoldMode: "off" }, null],
    [
      "website off",
      dashboardPrompt,
      { scaffoldMode: "off", scaffoldId: "dashboard", variantId: "neutral-core" },
      "projekt-bas-app",
    ],
    ["app off", dashboardPrompt, { buildIntent: "app", scaffoldMode: "off" }, "projekt-bas-app"],
    [
      "manual dashboard promotion",
      landingPrompt,
      { scaffoldMode: "manual", scaffoldId: "dashboard" },
      "dashboard",
    ],
    ["implicit auto promotion", dashboardPrompt, { scaffoldMode: "auto" }, "dashboard"],
    [
      "explicit website clamp",
      dashboardPrompt,
      { scaffoldMode: "auto", buildIntentExplicit: true },
      "landing-page",
    ],
    [
      "audit clamp",
      dashboardPrompt,
      { buildMethod: "audit", scaffoldMode: "auto" },
      "landing-page",
    ],
    [
      "kostnadsfri clamp",
      dashboardPrompt,
      { buildMethod: "kostnadsfri", scaffoldMode: "auto" },
      "landing-page",
    ],
  ] as const)("%s", async (_label, message, selection, expectedScaffold) => {
    vi.mocked(tryGenerateServerAutoBrief).mockResolvedValueOnce(null as never);
    vi.mocked(resolveConfiguredEnvKeys).mockResolvedValueOnce(new Set());
    vi.mocked(resolveOrchestrationBase).mockImplementationOnce(async (input) => {
      const actual = await import("@/lib/gen/orchestrate/resolve-base");
      return actual.resolveOrchestrationBase({ ...input, embeddingScaffoldMatch: false }, { includeRemoteUiRecipes: false });
    });
    vi.mocked(finalizeOrchestrationPrompts).mockRejectedValueOnce(new Error("keyless generation boundary"));

    await handleCreateChatStreamPost(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          message,
          thinking: false,
          meta: {
            buildMethod: "freeform",
            buildIntent: "website",
            ...selection,
          },
        }),
      }),
    );
    expect(buildVariantHintsForBrief).toHaveBeenCalledTimes(1);
    const [scaffold, pinned] = vi.mocked(buildVariantHintsForBrief).mock.calls[0];
    expect(scaffold?.id ?? null).toBe(expectedScaffold);
    expect(pinned).toBeNull();
    expect(tryGenerateServerAutoBrief).toHaveBeenCalledTimes(1);
    const hints = vi.mocked(tryGenerateServerAutoBrief).mock.calls[0][0].variantHints ?? "";
    const offeredIds = Array.from(hints.matchAll(/^- variant:([a-z0-9-]+) ·/gm), (match) => match[1]!);
    expect(finalizeOrchestrationPrompts).toHaveBeenCalledTimes(1);
    const [base, input] = vi.mocked(finalizeOrchestrationPrompts).mock.calls[0];
    expect(base.resolvedScaffold?.id ?? null).toBe(expectedScaffold);
    expect(input.variantBriefCandidateIds).toEqual(offeredIds);
    expect(input.variantHintId).toBe(offeredIds[0] ?? null);

    if (selection.scaffoldMode === "off") {
      expect(offeredIds).toEqual([]);
      expect(hints).not.toContain("Scaffold variant hint");
      expect(hints).not.toContain("Compare these design directions");
      expect(hints).not.toContain("Selected variant");
      return;
    }

    expect(offeredIds.length).toBeGreaterThanOrEqual(2);
    expect(offeredIds.length).toBeLessThanOrEqual(3);
    expect(new Set(offeredIds).size).toBe(offeredIds.length);
    expect(hints).toContain("Compare these design directions");
    for (const id of offeredIds) {
      expect(getVariantById(scaffold?.id, id)?.scaffoldId).toBe(expectedScaffold);
    }
  });
});

// F1 on #2068 and plan PR-5: a turn that skips the customer interpretation on
// purpose is exempt; a site analysis goes through the decision only when both
// points are `interpretation`, so its seeds are never lost on today's path.
describe("create handler — which turns the interpretation decides", () => {
  const auditPayload = () => extractAuditHandoffPayload({
    audit_type: "website_audit", company: "Granit & Co", domain: "granit.se",
    site_content: {
      company_name: "Granit & Co", description: "Vi levererar natursten.", industry: "Bygg",
      services: ["Bokning av konsultation"],
      sections: [
        { name: "Kontakt", content: "Skicka ett formulär så hör vi av oss.", type: "contact" },
        { name: "Galleri", content: "Se våra projekt.", type: "portfolio" },
      ],
    },
  } as never);

  const orchestrationInputFor = async (meta: Record<string, unknown>, env: Record<string, string>) => {
    for (const [point, mode] of Object.entries(env)) vi.stubEnv(matchStrategyEnvKey(point as never), mode);
    vi.mocked(tryGenerateServerAutoBrief).mockResolvedValueOnce(null as never);
    vi.mocked(resolveConfiguredEnvKeys).mockResolvedValueOnce(new Set());
    vi.mocked(resolveOrchestrationBase).mockRejectedValueOnce(new Error("orchestration boundary"));
    try {
      await handleCreateChatStreamPost(new Request("https://example.com/api/engine/chats/stream", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: landingPrompt, thinking: false, meta: { buildMethod: "freeform", ...meta } }),
      }));
    } finally {
      vi.unstubAllEnvs();
    }
    return vi.mocked(resolveOrchestrationBase).mock.calls[0][0];
  };

  it("an ordinary first build is interpreted", async () => {
    const input = await orchestrationInputFor({}, { capabilityDetection: "interpretation" });
    expect(input.interpretationExempt).toBeUndefined();
  });

  it("a site analysis plans its pages as before the one-page default; an ordinary first build keeps the default (F12)", async () => {
    vi.mocked(resolveAuditHandoffForOwner).mockResolvedValueOnce(auditPayload());
    const audit = await orchestrationInputFor({}, { capabilityDetection: "interpretation" });
    expect(audit.firstBuildPageCount).toBeNull();
    vi.mocked(resolveOrchestrationBase).mockClear();
    const ordinary = await orchestrationInputFor({}, { capabilityDetection: "interpretation" });
    expect(ordinary).not.toHaveProperty("firstBuildPageCount");
  });

  it("a site analysis in plan mode also plans its pages as before the one-page default (N6)", async () => {
    const planInputFor = async () => {
      vi.mocked(resolvePlanModePlannerSettings).mockReturnValueOnce({ modelId: "plan-model" } as never);
      vi.mocked(tryGenerateServerAutoBrief).mockResolvedValueOnce(null as never);
      vi.mocked(resolveConfiguredEnvKeys).mockResolvedValueOnce(new Set());
      vi.mocked(prepareGenerationContext).mockRejectedValueOnce(new Error("plan boundary"));
      await handleCreateChatStreamPost(new Request("https://example.com/api/engine/chats/stream", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: landingPrompt, thinking: false, meta: { buildMethod: "freeform", planMode: true } }),
      }));
      const input = vi.mocked(prepareGenerationContext).mock.calls.at(-1)?.[0];
      expect(input).toBeDefined();
      return input!;
    };
    vi.mocked(resolveAuditHandoffForOwner).mockResolvedValueOnce(auditPayload());
    expect((await planInputFor()).firstBuildPageCount).toBeNull();
    expect(await planInputFor()).not.toHaveProperty("firstBuildPageCount");
  });

  // D2, F2 on #2163: a failed interpretation call records why, beside the
  // brief's raw candidate, which it never throws away.
  it.each([
    ["keeps the brief's candidate", { version: 2, claims: "RAW_BRIEF_SENTINEL" }, "brief"],
    ["without a brief candidate the value is null", undefined, "intent"],
  ] as const)("a failed call %s and adds the reason", async (_name, raw, source) => {
    vi.mocked(tryGenerateCustomerIntent).mockImplementationOnce(async (params) => {
      params.onInterpretationFailure?.("timeout");
      return null;
    });
    vi.stubEnv(matchStrategyEnvKey("capabilityDetection"), "interpretation");
    vi.mocked(tryGenerateServerAutoBrief).mockResolvedValueOnce({
      brief: { projectTitle: "Brief" }, modelUsed: "test-model",
      trace: { traceId: "t", promptHash: "h", source: "server" },
      ...(raw && { interpretationCandidate: raw }),
    } as never);
    vi.mocked(resolveConfiguredEnvKeys).mockResolvedValueOnce(new Set());
    vi.mocked(resolveOrchestrationBase).mockRejectedValueOnce(new Error("orchestration boundary"));
    try {
      await handleCreateChatStreamPost(new Request("https://example.com/api/engine/chats/stream", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: landingPrompt, thinking: false, meta: { buildMethod: "freeform" } }),
      }));
    } finally {
      vi.unstubAllEnvs();
    }
    expect(vi.mocked(tryGenerateCustomerIntent)).toHaveBeenCalledOnce();
    expect(vi.mocked(resolveOrchestrationBase).mock.calls[0][0].interpretationCandidate).toEqual({
      value: raw ?? null, source, failure: "timeout",
    });
  });

  it.each([
    ["technical prompt (approved plan)", { promptSourceTechnical: true }],
    ["preserved payload without the customer's order", { promptSourcePreservePayload: true }],
  ])("%s is exempt", async (_name, meta) => {
    const input = await orchestrationInputFor(meta, { capabilityDetection: "interpretation" });
    expect(input.interpretationExempt).toBe(true);
    expect(input.interpretationCandidate).toBeUndefined();
  });

  it("a site analysis is exempt while auditCapabilities is keyword", async () => {
    vi.mocked(resolveAuditHandoffForOwner).mockResolvedValueOnce(auditPayload());
    const input = await orchestrationInputFor({}, { capabilityDetection: "interpretation" });
    expect(input.interpretationExempt).toBe(true);
    expect(input.interpretationSuggestions).toBeUndefined();
  });

  it("a site analysis keeps its seeds when only auditCapabilities is interpretation", async () => {
    vi.mocked(resolveAuditHandoffForOwner).mockResolvedValueOnce(auditPayload());
    const input = await orchestrationInputFor({}, { capabilityDetection: "keyword", auditCapabilities: "interpretation" });
    expect(input.interpretationExempt).toBe(true);
    expect(input.interpretationSuggestions).toBeUndefined();
    expect(vi.mocked(tryGenerateServerAutoBrief).mock.calls[0][0].auditContext).toContain("Seed requestedCapabilities");
  });

  it("with both points on interpretation the analysis's seeds become suggestions", async () => {
    vi.mocked(resolveAuditHandoffForOwner).mockResolvedValueOnce(auditPayload());
    const input = await orchestrationInputFor({}, { capabilityDetection: "interpretation", auditCapabilities: "interpretation" });
    expect(input.interpretationExempt).toBeUndefined();
    expect(input.interpretationSuggestions).toEqual(expect.arrayContaining(["contact-form", "gallery-lightbox", "booking"]));
    expect(vi.mocked(tryGenerateServerAutoBrief).mock.calls[0][0].auditContext).not.toContain("Seed requestedCapabilities");
  });

  describe("auditCapabilities = shadow logs only what interpretation would drop (mergvakt finding 2)", () => {
    const auditDiffs = (info: MockInstance<typeof console.info>) => info.mock.calls
      .filter(([message, payload]) => message === "[interpretation] diff" &&
        (payload as { point?: string } | undefined)?.point === "auditCapabilities")
      .map(([, payload]) => payload as { keywordOnly: string[] });

    it("logs the seeds when the decision would select capabilities", async () => {
      const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
      vi.mocked(resolveAuditHandoffForOwner).mockResolvedValueOnce(auditPayload());
      await orchestrationInputFor({}, { capabilityDetection: "interpretation", auditCapabilities: "shadow" });
      const diffs = auditDiffs(info);
      expect(diffs).toHaveLength(1);
      expect(diffs[0]?.keywordOnly).toEqual(expect.arrayContaining(["contact-form", "gallery-lightbox", "booking"]));
    });

    it.each([
      ["capabilityDetection is not interpretation", {}, { capabilityDetection: "shadow", auditCapabilities: "shadow" }],
      ["a technical turn", { promptSourceTechnical: true }, { capabilityDetection: "interpretation", auditCapabilities: "shadow" }],
    ])("logs nothing when %s, since the seeds would stay", async (_name, meta, env) => {
      const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
      vi.mocked(resolveAuditHandoffForOwner).mockResolvedValueOnce(auditPayload());
      await orchestrationInputFor(meta, env);
      expect(auditDiffs(info)).toEqual([]);
      expect(vi.mocked(tryGenerateServerAutoBrief).mock.calls[0][0].auditContext).toContain("Seed requestedCapabilities");
    });
  });

  it("the fixture's analysis seeds capabilities on today's path", () => {
    expect(deriveAuditInitHints(auditPayload()).requestedCapabilities)
      .toEqual(expect.arrayContaining(["contact-form", "gallery-lightbox", "booking"]));
  });
});

describe("create handler — Företagsuppgifter before the first build (H15)", () => {
  it("gives the server Deep Brief the facts of the owner-checked project", async () => {
    const facts = {
      hours: { mode: "always_open" as const, week: null },
      contact: { phone: "070-123 45 67", email: null, orgNumber: null, address: null },
      lastSetAt: "2026-12-06T10:00:00.000Z",
    };
    vi.mocked(loadBusinessFactsForProject).mockResolvedValueOnce(facts);
    await handleCreateChatStreamPost(new Request("https://example.com/api/engine/chats/stream", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: landingPrompt }),
    })); // The default fixture stops at the brief boundary.
    expect(loadBusinessFactsForProject).toHaveBeenCalledWith("fixture-project");
    expect(vi.mocked(tryGenerateServerAutoBrief).mock.calls[0][0].businessFacts).toEqual(facts);
  });

  it("hands the same facts to the generation package, which finalize's contact scan reads", async () => {
    const facts = {
      hours: { mode: "unspecified" as const, week: null },
      contact: { phone: "018-12 34 56", email: "info@eriksbygg.se", orgNumber: null, address: null },
      lastSetAt: "2026-12-06T10:00:00.000Z",
    };
    vi.mocked(loadBusinessFactsForProject).mockImplementation(async () => facts);
    vi.mocked(tryGenerateServerAutoBrief).mockResolvedValueOnce(null as never);
    vi.mocked(resolveConfiguredEnvKeys).mockResolvedValueOnce(new Set());
    vi.mocked(resolveOrchestrationBase).mockResolvedValueOnce({ resolvedScaffold: null, routePlan: { routes: [] },
      buildSpec: { qualityTarget: "standard", contextPolicy: "normal" } } as never);
    vi.mocked(finalizeOrchestrationPrompts).mockResolvedValueOnce({ engineSystemPrompt: "fixed prompt", variantId: null } as never);
    vi.mocked(buildGenerationInputPackage).mockImplementationOnce(() => { throw new Error("package boundary"); });
    try {
      await handleCreateChatStreamPost(new Request("https://example.com/api/engine/chats/stream", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: landingPrompt, thinking: false }),
      }));
    } finally {
      vi.mocked(loadBusinessFactsForProject).mockImplementation(async () => null);
    }
    expect(buildGenerationInputPackage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(buildGenerationInputPackage).mock.calls[0][1]).toMatchObject({ businessFacts: facts });
  });
});
