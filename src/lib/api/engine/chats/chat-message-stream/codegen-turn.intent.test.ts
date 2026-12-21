import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAiModelsManifest } from "@/lib/ai-models/load-manifest";
import type { Version } from "@/lib/db/chat-repository/types";
import { buildVersionSnapshotSourcePart } from "@/lib/gen/context/version-snapshot-source";
import { buildVersionDesignPlanPart, type DesignPlan } from "@/lib/builder/design-plan";

const resolvedEngineBudget = vi.hoisted(() => ({ seconds: undefined as number | undefined }));
vi.mock("@/lib/gen/defaults", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gen/defaults")>();
  return { ...actual, get ENGINE_ROUTE_MAX_DURATION_SECONDS() {
    return resolvedEngineBudget.seconds ?? actual.ENGINE_ROUTE_MAX_DURATION_SECONDS;
  } };
});

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/db/chat-repository-pg", () => ({ addMessage: vi.fn() }));
// Företagsuppgifter read the DB; this test has no POSTGRES_URL.
vi.mock("@/lib/projects/business-facts-loader", () => ({
  loadBusinessFactsForProject: vi.fn(async () => null),
}));
vi.mock("@/lib/gen/orchestrate", () => ({ resolveOrchestrationBase: vi.fn(),
  finalizeOrchestrationPrompts: vi.fn(), buildGenerationInputPackage: vi.fn(), writeOrchestrationDynamicDump: vi.fn() }));
vi.mock("../configured-env-keys", () => ({
  resolveConfiguredEnvKeys: vi.fn(async () => new Set<string>()),
}));
vi.mock("../request-kind-log", () => ({
  logRequestKindClassification: vi.fn(() => ({ kind: "code-edit" })),
}));
vi.mock("@/lib/models/phase-routing", () => ({
  resolvePhaseModel: vi.fn(() => ({ modelId: "gpt-5.4" })),
  resolvePhaseThinking: vi.fn(() => ({ thinking: false })),
}));
vi.mock("@/lib/own-engine/session/own-engine-pipeline-generation", () => ({
  createOwnEnginePipelineAndGenerationStream: vi.fn(),
}));
vi.mock("./qa-short-circuit", () => ({
  generateQaShortCircuitText: vi.fn(),
  buildQaShortCircuitStream: vi.fn(),
}));

import { addMessage } from "@/lib/db/chat-repository-pg";
import { resolveOrchestrationBase, finalizeOrchestrationPrompts, buildGenerationInputPackage } from "@/lib/gen/orchestrate";
import { createOwnEnginePipelineAndGenerationStream } from "@/lib/own-engine/session/own-engine-pipeline-generation";
import { parseChatRequestMeta } from "../parse-chat-request-meta";
import { logRequestKindClassification } from "../request-kind-log";
import { runCodegenTurn } from "./codegen-turn";
import { buildQaShortCircuitStream, generateQaShortCircuitText } from "./qa-short-circuit";
import { orchestratePromptMessage } from "@/lib/builder/prompt-orchestration";

const stopAtBoundary = new Error("keyless orchestration boundary captured");

function params(
  buildMethod: string,
  importedRepoMode = false,
): Parameters<typeof runCodegenTurn>[0] {
  const parsedMeta = parseChatRequestMeta({
    buildMethod,
    buildIntent: "website",
    scaffoldMode: "manual",
    scaffoldId: "dashboard",
  });
  return {
    req: new Request("https://example.com/api/engine/chats/test/stream"),
    chatId: "test",
    promptStartedAt: 0,
    attachSessionCookie: (response) => response,
    engineChat: {
      id: "test", project_id: "app_test", messages: [], orchestration_snapshot: null,
      title: "Test", model: "max", system_prompt: null, scaffold_id: null,
      created_at: "1970-01-01T00:00:00Z", updated_at: "1970-01-01T00:00:00Z",
    },
    message: "Byt rubriken",
    optimizedMessage: "Byt rubriken",
    followUpIntentMessage: "Byt rubriken",
    system: undefined,
    metaBuildIntent: parsedMeta.buildIntent,
    metaBuildMethod: parsedMeta.buildMethod,
    metaPromptSourceKind: null,
    metaEngineBaseVersionId: null,
    parsedMeta,
    metaBrief: null,
    deltaBriefSkipReason: null,
    hasPersistedBrief: false,
    resolvedModelId: "max",
    resolvedModelTier: "max",
    resolvedThinking: false,
    resolvedImageGenerations: false,
    buildProfileId: "max",
    requestAttachments: [],
    designReferences: [],
    promptOrchestration: orchestratePromptMessage({
      message: "Byt rubriken",
      isFirstPrompt: false,
    }),
    previousFiles: [],
    hasFollowUpBase: false,
    existingRoutePaths: [],
    existingShellRoutePaths: [],
    followUpCapabilityDetection: {
      capabilities: [],
      capabilityIds: [],
      tierByCapability: {},
      wordCount: 0,
      referencesExistingCapability: false,
      modifyReferenceMatches: [],
    },
    followUpIntent: "neutral",
    persistedScaffoldId: null,
    importedRepoMode,
    ignorePersistedScaffoldForMatch: false,
    f3ContinuationDecision: null,
    f3ApprovalBuildRound: false,
    f3ApprovedDossierCapabilities: [],
    f3EffectiveApprovedProviders: [],
    fileDerivedTier3BuildSpec: null,
    f3ResolvedBaseVersionId: null,
    commitCreditsOnce: vi.fn(),
    prewarmLeaseKey: "test",
    versionsQuerySucceeded: true,
    existingVersionsForChat: [],
  };
}

describe("codegen consumes the same effective metadata without late promotion", () => {
  afterEach(() => { vi.restoreAllMocks(); resolvedEngineBudget.seconds = undefined; });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(resolveOrchestrationBase).mockRejectedValue(stopAtBoundary);
  });
  it("passes the outstanding quote order from the selected F2 parent to the actual F3 generator", async () => {
    const input = params("freeform");
    const revision = "a".repeat(32);
    const marketOrder = "Koppla graferna till aktiekurser i realtid";
    const previousFiles = [{ path: "lib/stock-quotes.ts", language: "ts", content: "export const demoQuotes = [120];" }];
    const message = { chat_id: input.chatId, created_at: "", token_count: null };
    input.engineChat.messages.push(
      { ...message, id: "u", role: "user", content: marketOrder },
      { ...message, id: "a", role: "assistant", content: "Design" },
      { ...message, id: "later", role: "user", content: "Bygg en helt annan sida." },
    );
    vi.mocked(resolveOrchestrationBase).mockResolvedValue({
      resolvedScaffold: null, routePlan: { routes: [] },
      preGenerationContracts: { contracts: { dataMode: "none", integrations: [], envVars: [] }, unresolvedDecisions: [] },
      buildSpec: { qualityTarget: "standard", contextPolicy: "normal" },
    } as never);
    vi.mocked(finalizeOrchestrationPrompts).mockResolvedValue({
      engineSystemPrompt: "fixed prompt", variantId: null, variantTemplateReferenceAttachments: [],
    } as never);
    vi.mocked(buildGenerationInputPackage).mockReturnValue({} as never);
    vi.mocked(createOwnEnginePipelineAndGenerationStream).mockImplementation(() => { throw stopAtBoundary; });
    await expect(runCodegenTurn({
      ...input, hasFollowUpBase: true, previousVersionId: "design", previousFilesRevision: revision, previousFiles,
      parsedMeta: { ...input.parsedMeta, lifecycleStage: "integrations", parentVersionId: "design" },
      f3ResolvedBaseVersionId: "design", optimizedMessage: "Bygg integrationer",
      existingVersionsForChat: [{ id: "design", chat_id: input.chatId, message_id: "a", files_revision: revision,
        files_json: JSON.stringify(previousFiles), version_number: 1 } as Version],
    })).rejects.toBe(stopAtBoundary);
    const generated = vi.mocked(createOwnEnginePipelineAndGenerationStream).mock.calls[0][0];
    expect(generated.pipeline.prompt).toContain(marketOrder);
    expect(generated.pipeline.prompt).not.toContain("helt annan sida");
    expect(generated.lifecycleParentVersionId).toBe("design");
  });
  // FOTO: the campaign's first build hands its flag and the draft's photo files
  // to finalize; a turn on a base version never does, whatever its meta says.
  it("hands the campaign flag and the draft's photos to finalize in a first build only", async () => {
    const photos = [{ path: "public/bilder/foto-1.webp", language: "binary", content: "base64:UklGRmhlcm8=" }];
    vi.mocked(resolveOrchestrationBase).mockResolvedValue({
      resolvedScaffold: null, routePlan: { routes: [] },
      preGenerationContracts: { contracts: { dataMode: "none", integrations: [], envVars: [] }, unresolvedDecisions: [] },
      buildSpec: { qualityTarget: "standard", contextPolicy: "normal" },
    } as never);
    vi.mocked(finalizeOrchestrationPrompts).mockResolvedValue({
      engineSystemPrompt: "fixed prompt", variantId: null, variantTemplateReferenceAttachments: [],
    } as never);
    vi.mocked(buildGenerationInputPackage).mockImplementation(() => ({}) as never);
    vi.mocked(createOwnEnginePipelineAndGenerationStream).mockImplementation(() => { throw stopAtBoundary; });
    const input = params("freeform");
    const campaignEffects = { path: "lib/site-effects.ts" as const, content: "server-generated" };
    const parsedMeta = { ...input.parsedMeta, campaignFirstBuild: true as const, campaignDraftPhotos: photos, campaignEffects };
    await expect(runCodegenTurn({ ...input, parsedMeta })).rejects.toBe(stopAtBoundary);
    const revision = "a".repeat(32);
    const previousFiles = [{ path: "app/page.tsx", language: "tsx", content: "export default function Page(){return null}" }];
    await expect(runCodegenTurn({
      ...input, parsedMeta, hasFollowUpBase: true, previousVersionId: "base", previousFilesRevision: revision, previousFiles,
      existingVersionsForChat: [{ id: "base", chat_id: input.chatId, message_id: "a", files_revision: revision,
        files_json: JSON.stringify(previousFiles), version_number: 2 } as Version],
    })).rejects.toBe(stopAtBoundary);
    const [first, followUp] = vi.mocked(createOwnEnginePipelineAndGenerationStream).mock.calls.map(([args]) => args.generationInput);
    expect(first).toMatchObject({ campaignFirstBuild: true, campaignDraftPhotos: photos, campaignEffects });
    expect(followUp).toBeDefined();
    expect(followUp).not.toHaveProperty("campaignFirstBuild");
    expect(followUp).not.toHaveProperty("campaignDraftPhotos");
    expect(followUp).not.toHaveProperty("campaignEffects");
  });
  it("passes historical excerpts only to codegen and leaves the active base intact", async () => {
    const input = params("audit");
    const request = "Sätt tillbaka loggan och behåll de nya navigatorknapparna";
    const originalCustomerPrompt = "Återställ bara loggan och låt navigeringen vara.";
    const previousFiles = [{ path: "components/header.tsx", content: "<nav>Two buttons</nav>", language: "tsx" }];
    const olderFiles = [{ ...previousFiles[0], content: '<nav><img src="/logo.svg" /></nav>' }];
    const activeRevision = "a".repeat(32);
    const sourceRevision = "b".repeat(32);
    const makeVersion = (id: string, version_number: number, files: typeof previousFiles) => ({
      id, version_number, files_json: JSON.stringify(files), chat_id: input.chatId, message_id: "m-" + id,
      files_revision: id === "current" ? activeRevision : sourceRevision,
    }) as Version;
    input.engineChat.messages.push({
      chat_id: input.chatId, id: "m-current", role: "assistant", content: "Navigation updated.",
      token_count: null, created_at: "",
      ui_parts: [buildVersionSnapshotSourcePart("current", { versionId: "older", filesRevision: sourceRevision })],
    });
    vi.mocked(resolveOrchestrationBase).mockResolvedValue({
      resolvedScaffold: null, routePlan: { routes: [] },
      preGenerationContracts: { contracts: { dataMode: "none", integrations: [], envVars: [] }, unresolvedDecisions: [] },
      buildSpec: { qualityTarget: "standard", contextPolicy: "normal" },
    } as never);
    vi.mocked(finalizeOrchestrationPrompts).mockResolvedValue({
      engineSystemPrompt: "fixed prompt", variantId: null, variantTemplateReferenceAttachments: [],
    } as never);
    vi.mocked(buildGenerationInputPackage).mockReturnValue({} as never);
    const stop = new Error("generator prompt captured");
    vi.mocked(createOwnEnginePipelineAndGenerationStream).mockImplementation(() => { throw stop; });
    await expect(runCodegenTurn({
      ...input,
      message: request,
      followUpIntentMessage: request,
      originalCustomerPrompt,
      optimizedMessage: "## Current Project Files\n" + previousFiles[0].content + "\n\n" + request,
      hasFollowUpBase: true,
      previousVersionId: "current",
      previousFilesRevision: activeRevision,
      versionExcerptBudget: 600,
      previousFiles,
      existingVersionsForChat: [
        makeVersion("current", 5, previousFiles),
        makeVersion("older", 2, olderFiles),
      ],
    })).rejects.toBe(stop);
    const generated = vi.mocked(createOwnEnginePipelineAndGenerationStream).mock.calls[0][0];
    expect(generated.pipeline.prompt).toContain('Version 2 · "components/header.tsx"');
    expect(generated.pipeline.prompt).toContain('src="/logo.svg"');
    expect(generated.pipeline.prompt).toContain("<nav>Two buttons</nav>");
    expect(generated.pipeline.prompt.endsWith(request)).toBe(true);
    expect(generated.rawPrompt).toBe(originalCustomerPrompt);
    expect(generated.previousVersionId).toBe("current");
    expect(generated.previousFilesRevision).toBe(activeRevision);
    expect(generated.previousFiles).toBe(previousFiles);
    expect(resolveOrchestrationBase).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: expect.not.stringContaining("/logo.svg") }),
    );
  });
  it.each([false, true])("clarifies an unverified historical restore with unrelated history=%s", async (unrelatedHistory) => {
    const actual = await vi.importActual<typeof import("./qa-short-circuit")>("./qa-short-circuit");
    vi.mocked(buildQaShortCircuitStream).mockImplementationOnce(actual.buildQaShortCircuitStream);
    vi.mocked(addMessage).mockResolvedValueOnce(undefined as never);
    const input = {
      ...params("audit"),
      hasFollowUpBase: true,
      previousVersionId: "current",
      previousFilesRevision: "a".repeat(32),
      followUpIntentMessage: "Återställ header från en tidigare version och behåll ändringen i sidfoten.",
      versionExcerptBudget: 600,
    };
    if (unrelatedHistory) {
      const historicalRevision = "b".repeat(32);
      const currentPage = { path: "app/page.tsx", language: "tsx",
        content: "export default () => <><header>Ny logo</header><footer>Ny adress</footer></>" };
      input.previousFiles = [currentPage];
      input.existingVersionsForChat = [
        { id: "current", chat_id: input.chatId, message_id: "m-current", version_number: 2,
          files_revision: input.previousFilesRevision, files_json: JSON.stringify([currentPage]) } as Version,
        { id: "older", chat_id: input.chatId, version_number: 1, files_revision: historicalRevision,
          files_json: JSON.stringify([{ ...currentPage, content: currentPage.content.replace("Ny adress", "Gammal adress") }]) } as Version,
      ];
      input.engineChat.messages.push({
        chat_id: input.chatId, id: "m-current", role: "assistant", content: "Ändrade sidfoten.", token_count: null, created_at: "",
        ui_parts: [buildVersionSnapshotSourcePart("current", { versionId: "older", filesRevision: historicalRevision })],
      });
    }

    const response = await runCodegenTurn(input);
    const body = await response.text();
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(body).toContain("Jag kunde inte verifiera källan i en tidigare version");
    expect(body).toContain('"versionId":null');
    expect(addMessage).toHaveBeenCalledWith(input.chatId, "assistant", expect.stringContaining("Den aktuella sajten är kvar"));
    expect(resolveOrchestrationBase).not.toHaveBeenCalled();
    expect(createOwnEnginePipelineAndGenerationStream).not.toHaveBeenCalled();
  });

  it.each([120, 1800])("preserves the original followup deadline with resolved env budget %is", async (seconds) => {
    resolvedEngineBudget.seconds = seconds;
    vi.spyOn(Date, "now").mockReturnValue(120_000);
    vi.mocked(resolveOrchestrationBase).mockResolvedValue({ resolvedScaffold: null, routePlan: { routes: [] },
      preGenerationContracts: { contracts: { dataMode: "none", integrations: [], envVars: [] }, unresolvedDecisions: [] },
      buildSpec: { qualityTarget: "standard", contextPolicy: "normal" } } as never);
    vi.mocked(finalizeOrchestrationPrompts).mockResolvedValue({ engineSystemPrompt: "fixed prompt", variantId: null,
      variantTemplateReferenceAttachments: [] } as never);
    vi.mocked(buildGenerationInputPackage).mockReturnValue({} as never);
    const boundary = new Error("deadline captured without provider work");
    vi.mocked(createOwnEnginePipelineAndGenerationStream).mockImplementation(() => { throw boundary; });
    await expect(runCodegenTurn({ ...params("audit"), promptStartedAt: 1_000, hasFollowUpBase: true })).rejects.toBe(boundary);
    expect(createOwnEnginePipelineAndGenerationStream).toHaveBeenCalledWith(expect.objectContaining({
      requestDeadlineEpochMs: 1_000 + Math.min(seconds, getAiModelsManifest().routeTimeouts.engineRouteMaxDurationSeconds.default) * 1000,
    }));
  });
  it.each([[true, false], [false, false], [undefined, false], [true, true]] as const)(
    "passes typed image choice %s to the package factory (import=%s), never to prompt inputs", async (choice, imported) => {
      const input = { ...params("audit", imported), materializeImages: choice };
      const stop = new Error("keyless package boundary");
      vi.mocked(resolveOrchestrationBase).mockResolvedValue({ resolvedScaffold: null, routePlan: { routes: [] },
        preGenerationContracts: { contracts: { dataMode: "none", integrations: [], envVars: [] }, unresolvedDecisions: [] },
        buildSpec: { qualityTarget: "standard", contextPolicy: "normal" } } as never);
      vi.mocked(finalizeOrchestrationPrompts).mockResolvedValue({ engineSystemPrompt: "fixed prompt", variantId: null } as never);
      vi.mocked(buildGenerationInputPackage).mockImplementation(() => { throw stop; });
      await expect(runCodegenTurn(input)).rejects.toBe(stop);
      expect(buildGenerationInputPackage).toHaveBeenCalledTimes(1);
      expect(vi.mocked(buildGenerationInputPackage).mock.calls[0][1]).toMatchObject({ materializeImages: choice === true && !imported });
      expect(vi.mocked(resolveOrchestrationBase).mock.calls[0][0]).not.toHaveProperty("materializeImages");
      expect(vi.mocked(finalizeOrchestrationPrompts).mock.calls[0][1]).not.toHaveProperty("materializeImages");
      expect(createOwnEnginePipelineAndGenerationStream).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["freeform", "app"],
    ["audit", "website"],
    ["kostnadsfri", "website"],
    ["category", "template"],
  ])("forwards %s as %s", async (method, intent) => {
    await expect(runCodegenTurn(params(method))).rejects.toBe(stopAtBoundary);
    expect(vi.mocked(resolveOrchestrationBase).mock.calls[0][0]).toMatchObject({
      buildMethod: method,
      buildIntent: intent,
      scaffoldMode: "manual",
      scaffoldId: "dashboard",
    });
    expect(createOwnEnginePipelineAndGenerationStream).not.toHaveBeenCalled();
  });
  it.each(["reference", "verified"] as const)(
    "H07: a customer-chosen %s registry order resolves without catalog browsing", async (kind) => {
      const input = params("audit");
      const revision = "a".repeat(32);
      const plan = { revision: "c".repeat(64), origin: "version", composition: null, sectionDecisions: [],
        excludedCapabilities: [], site: null, primaryAction: null, routes: [], assets: [] };
      input.engineChat.messages.push({ chat_id: input.chatId, id: "m-design", role: "assistant", content: "Design",
        token_count: null, created_at: "", ui_parts: [buildVersionDesignPlanPart("design", plan as DesignPlan)] });
      await expect(runCodegenTurn({
        ...input, hasFollowUpBase: true, previousVersionId: "design", previousFilesRevision: revision,
        existingVersionsForChat: [{ id: "design", chat_id: input.chatId, message_id: "m-design", files_revision: revision,
          files_json: "[]", version_number: 1 } as Version],
        ...(kind === "reference"
          ? { registryReferenceOrder: true }
          : { acceptedRegistryBlock: { choice: { planRevision: plan.revision } } as never }),
      })).rejects.toBe(stopAtBoundary);
      expect(vi.mocked(resolveOrchestrationBase).mock.calls[0][1]).toEqual({ includeRemoteUiRecipes: false });
    },
  );
  // Finding 1 on #2068 (51a151697): handler → codegen turn → follow-up input
  // dropped the flag, so a skipped turn still got the safe default.
  it("forwards interpretationExempt and the candidate to the orchestration", async () => {
    const candidate = { value: { requested: [] }, source: "intent" as const };
    await expect(runCodegenTurn({ ...params("freeform"), interpretationExempt: true, interpretationCandidate: candidate }))
      .rejects.toBe(stopAtBoundary);
    expect(vi.mocked(resolveOrchestrationBase).mock.calls[0][0]).toMatchObject({
      interpretationExempt: true, interpretationCandidate: candidate,
    });
  });

  it("an interpreted turn carries no exemption", async () => {
    await expect(runCodegenTurn(params("freeform"))).rejects.toBe(stopAtBoundary);
    expect(vi.mocked(resolveOrchestrationBase).mock.calls[0][0]).not.toHaveProperty("interpretationExempt");
  });

  it("H07: an ordinary follow-up keeps the default catalog access", async () => {
    await expect(runCodegenTurn(params("audit"))).rejects.toBe(stopAtBoundary);
    expect(vi.mocked(resolveOrchestrationBase).mock.calls[0]).toHaveLength(1);
  });
  it("keeps import mode scaffold-less despite a stale manual app selection", async () => {
    await expect(runCodegenTurn(params("audit", true))).rejects.toBe(stopAtBoundary);
    expect(vi.mocked(resolveOrchestrationBase).mock.calls[0][0]).toMatchObject({
      importedRepoMode: true,
      scaffoldMode: "off",
      scaffoldId: null,
      buildIntent: "website",
    });
  });
  it("does not materialize when the versions/provenance query was unavailable", async () => {
    vi.mocked(resolveOrchestrationBase).mockResolvedValue({ resolvedScaffold: null, routePlan: { routes: [] },
      preGenerationContracts: { contracts: { dataMode: "none", integrations: [], envVars: [] }, unresolvedDecisions: [] },
      buildSpec: { qualityTarget: "standard", contextPolicy: "normal" } } as never);
    vi.mocked(finalizeOrchestrationPrompts).mockResolvedValue({ engineSystemPrompt: "fixed", variantId: null } as never);
    const stop = new Error("keyless package boundary");
    vi.mocked(buildGenerationInputPackage).mockImplementation(() => { throw stop; });
    await expect(runCodegenTurn({ ...params("audit"), materializeImages: true, versionsQuerySucceeded: false })).rejects.toBe(stop);
    expect(vi.mocked(buildGenerationInputPackage).mock.calls[0][1]).toMatchObject({ materializeImages: false });
    expect(createOwnEnginePipelineAndGenerationStream).not.toHaveBeenCalled();
  });
});

describe("qa-or-score does not fall through into codegen", () => {
  function qaTurn() {
    return {
      ...params("audit"),
      hasFollowUpBase: true,
      message: "Hur promptar jag för parallax?",
      optimizedMessage: "Hur promptar jag för parallax?",
      followUpIntentMessage: "Hur promptar jag för parallax?",
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(logRequestKindClassification).mockReturnValue({ kind: "qa-or-score" } as never);
  });

  it.each([
    ["composer build", { engineOperation: "build" }],
    ["agent order from an older client", { buildOrder: {
      originalCustomerPrompt: "Vad gick snett?", agentCustomerTurnId: "customer", agentActionId: "action",
    } }],
    ["integration build", { lifecycleStage: "integrations", parentVersionId: "design" }],
  ])("sends a %s to the generator even when the classifier reports a question", async (_label, meta) => {
    const input = { ...qaTurn(), parsedMeta: parseChatRequestMeta(meta) };
    vi.mocked(resolveOrchestrationBase).mockResolvedValue({
      resolvedScaffold: null, routePlan: { routes: [] },
      preGenerationContracts: { contracts: { dataMode: "none", integrations: [], envVars: [] }, unresolvedDecisions: [] },
      buildSpec: { qualityTarget: "standard", contextPolicy: "normal" },
    } as never);
    vi.mocked(finalizeOrchestrationPrompts).mockResolvedValue({
      engineSystemPrompt: "build instructions", variantId: null, variantTemplateReferenceAttachments: [],
    } as never);
    vi.mocked(buildGenerationInputPackage).mockReturnValue({} as never);
    vi.mocked(createOwnEnginePipelineAndGenerationStream).mockImplementation(() => { throw stopAtBoundary; });
    await expect(runCodegenTurn(input)).rejects.toBe(stopAtBoundary);
    expect(createOwnEnginePipelineAndGenerationStream).toHaveBeenCalledOnce();
    expect(generateQaShortCircuitText).not.toHaveBeenCalled();
    expect(buildQaShortCircuitStream).not.toHaveBeenCalled();
  });

  it("persists one assistant answer and does not build", async () => {
    const onCompleted = vi.fn(async () => {});
    const input = { ...qaTurn(), onCompleted };
    vi.mocked(generateQaShortCircuitText).mockResolvedValue("Kort svar om parallax.");
    vi.mocked(buildQaShortCircuitStream).mockReturnValue(
      new ReadableStream({
        start(controller) {
          controller.close();
        },
      }),
    );
    vi.mocked(addMessage).mockResolvedValue({} as never);

    const response = await runCodegenTurn(input);

    expect(response.status).toBe(200);
    expect(generateQaShortCircuitText).toHaveBeenCalledTimes(1);
    expect(generateQaShortCircuitText).toHaveBeenCalledWith({
      optimizedMessage: input.optimizedMessage,
      signal: input.req.signal,
    });
    expect(addMessage).toHaveBeenCalledTimes(1);
    expect(addMessage).toHaveBeenCalledWith("test", "assistant", "Kort svar om parallax.");
    expect(onCompleted).toHaveBeenCalledOnce();
    expect(vi.mocked(addMessage).mock.invocationCallOrder[0]).toBeLessThan(onCompleted.mock.invocationCallOrder[0]);
    expect(buildQaShortCircuitStream).toHaveBeenCalledTimes(1);
    expect(resolveOrchestrationBase).not.toHaveBeenCalled();
    expect(finalizeOrchestrationPrompts).not.toHaveBeenCalled();
    expect(buildGenerationInputPackage).not.toHaveBeenCalled();
    expect(createOwnEnginePipelineAndGenerationStream).not.toHaveBeenCalled();
    // An intended text dialog follows its own price rule (F07): it charges nothing.
    expect(input.commitCreditsOnce).not.toHaveBeenCalled();
  });

  it.each(["persist", "receipt"])("keeps a short answer successful when %s observation fails", async failure => {
    const onCompleted = vi.fn(async () => { if (failure === "receipt") throw new Error("Receipt unavailable"); });
    vi.mocked(generateQaShortCircuitText).mockResolvedValue("Kort svar.");
    vi.mocked(buildQaShortCircuitStream).mockReturnValue(new ReadableStream({ start(controller) { controller.close(); } }));
    if (failure === "persist") vi.mocked(addMessage).mockRejectedValueOnce(new Error("Persistence unavailable"));
    else vi.mocked(addMessage).mockResolvedValueOnce({} as never);
    expect((await runCodegenTurn({ ...qaTurn(), onCompleted })).status).toBe(200);
    expect(onCompleted).toHaveBeenCalledTimes(failure === "receipt" ? 1 : 0);
    expect(createOwnEnginePipelineAndGenerationStream).not.toHaveBeenCalled();
  });

  it.each([
    ["provider rejection", Object.assign(new Error("provider rejected the QA call"), { name: "AI_APICallError" })],
    ["AbortError", Object.assign(new Error("The operation was aborted"), { name: "AbortError" })],
  ])("%s rejects before orchestration, generation, or a saved version", async (_label, error) => {
    vi.mocked(generateQaShortCircuitText).mockRejectedValue(error);

    await expect(runCodegenTurn(qaTurn())).rejects.toBe(error);

    expect(addMessage).not.toHaveBeenCalled();
    expect(buildQaShortCircuitStream).not.toHaveBeenCalled();
    expect(resolveOrchestrationBase).not.toHaveBeenCalled();
    expect(finalizeOrchestrationPrompts).not.toHaveBeenCalled();
    expect(buildGenerationInputPackage).not.toHaveBeenCalled();
    expect(createOwnEnginePipelineAndGenerationStream).not.toHaveBeenCalled();
  });

  it("fails empty QA text without codegen", async () => {
    vi.mocked(generateQaShortCircuitText).mockResolvedValue("   ");

    await expect(runCodegenTurn(qaTurn())).rejects.toThrow(/empty text/);

    expect(addMessage).not.toHaveBeenCalled();
    expect(buildQaShortCircuitStream).not.toHaveBeenCalled();
    expect(resolveOrchestrationBase).not.toHaveBeenCalled();
    expect(finalizeOrchestrationPrompts).not.toHaveBeenCalled();
    expect(buildGenerationInputPackage).not.toHaveBeenCalled();
    expect(createOwnEnginePipelineAndGenerationStream).not.toHaveBeenCalled();
  });
});
