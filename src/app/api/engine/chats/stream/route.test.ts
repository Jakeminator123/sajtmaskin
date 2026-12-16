import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAiModelsManifest } from "@/lib/ai-models/load-manifest";
import { runOwnEngineStreamPostFinalize } from "@/lib/providers/own-engine/generation-stream-post-finalize";

const resolvedEngineBudget = vi.hoisted(() => ({ seconds: undefined as number | undefined }));
vi.mock("@/lib/gen/defaults", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gen/defaults")>();
  return { ...actual, get ENGINE_ROUTE_MAX_DURATION_SECONDS() {
    return resolvedEngineBudget.seconds ?? actual.ENGINE_ROUTE_MAX_DURATION_SECONDS;
  } };
});
vi.mock("@/lib/providers/own-engine/generation-stream-post-finalize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/providers/own-engine/generation-stream-post-finalize")>();
  return { ...actual, runOwnEngineStreamPostFinalize: vi.fn(actual.runOwnEngineStreamPostFinalize) };
});
afterEach(() => { vi.restoreAllMocks(); resolvedEngineBudget.seconds = undefined; });

const handleCreateChatStreamPost = vi.hoisted(() => vi.fn());
const attachVersionToPendingUsageAsync = vi.hoisted(() => vi.fn());
const getLlmUsageContext = vi.hoisted(() => vi.fn(() => ({ claimKey: "claim_stream_1" })));
const establishGenerationBilling = vi.hoisted(() => vi.fn());
const settleGenerationBilling = vi.hoisted(() => vi.fn());
const reattributeGenerationBillingUsage = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/engine/chats/create-chat-stream-post", () => ({
  handleCreateChatStreamPost,
}));

// No signed-in user unless a case says so: an unkeyed order then never reaches the receipt.
const currentUser = vi.hoisted(() => vi.fn(async (_req: Request) => null as { id: string } | null));
vi.mock("@/lib/auth/auth", async (original) => ({
  ...await original<typeof import("@/lib/auth/auth")>(),
  getCurrentUser: currentUser,
}));
type BuildOrder = import("@/lib/db/services/build-request").BuildRequest | null;
const buildOrders = vi.hoisted(() => ({
  replay: vi.fn(async (_order: BuildOrder) => null as Response | null),
  accept: vi.fn(async (_order: BuildOrder, _chatId?: string, _admission?: unknown) => null as Response | null),
  bind: vi.fn(async (_order: BuildOrder, _chatId: string, _lock?: unknown) => {}),
  fail: vi.fn(async (_order: BuildOrder) => {}),
  complete: vi.fn(async (_order: BuildOrder, _versionId?: string) => {}),
  settle: vi.fn(async (_order: BuildOrder) => {}),
  stopRequested: vi.fn(async (_order: NonNullable<BuildOrder>) => false),
}));
vi.mock("@/lib/db/services/build-request", async (original) => ({
  ...await original<typeof import("@/lib/db/services/build-request")>(),
  replayBuildRequest: buildOrders.replay, acceptBuildRequest: buildOrders.accept, bindBuildRequestChat: buildOrders.bind,
  failBuildRequest: buildOrders.fail, completeBuildRequest: buildOrders.complete, settleBuildRequest: buildOrders.settle,
  readBuildStopRequested: buildOrders.stopRequested,
}));

// L2 PR C: the build basis service. Its SQL is proven in build-preparation.test.ts and the Postgres lane.
type ClaimResult = Awaited<ReturnType<typeof import("@/lib/db/services/build-preparation").claimPreparationStart>>;
const preparationService = vi.hoisted(() => ({
  claim: vi.fn(async (_owner: unknown, _input: unknown) => ({ ok: false, reason: "not_found" }) as ClaimResult),
  otherLive: vi.fn(async (_owner: unknown, _id: string, _key: string) => null as { requestKey: string | null } | null),
  // R1 (L4 PR F): the draft still points at the confirmation the start took.
  hold: vi.fn(async (_owner: unknown, _id: string, _key: string) => true),
}));
vi.mock("@/lib/db/services/build-preparation", async () => {
  // The real catalogue, as the service loads it: the sketch's functions resolve as in production.
  const { getAllDossiers } = await import("@/lib/gen/dossiers/registry");
  const { sketchDossierResolver } = await import("@/lib/builder/preparation/sketch-build-plan");
  return {
    claimPreparationStart: preparationService.claim,
    findOtherLivePreparationOrder: preparationService.otherLive,
    holdPreparationAfterAdmission: preparationService.hold,
    PREPARATION_SOURCES_TIMEOUT_MS: 25_000,
    sketchDossierCatalogue: async () => ({ dossierFor: sketchDossierResolver(getAllDossiers()) }),
  };
});
// L4 PR F: the start reads the frozen sources again. Their reads are proven in sources.server.test.ts.
type SeedsResult = Awaited<ReturnType<typeof import("@/lib/builder/preparation/sources.server").readSourceSeeds>>;
const readSourceSeeds = vi.hoisted(() => vi.fn(async (_frozen: unknown, _signal: AbortSignal) =>
  ({ ok: true, seeds: null }) as SeedsResult));
vi.mock("@/lib/builder/preparation/sources.server", () => ({ readSourceSeeds }));
const resolveSourcePhotos = vi.hoisted(() => vi.fn());
vi.mock("@/lib/builder/preparation/source-photos.server", () => ({ resolveSourcePhotos }));
const loadBusinessFactsForProject = vi.hoisted(() => vi.fn(async (_projectId: string | null | undefined) => null as unknown));
vi.mock("@/lib/projects/business-facts-loader", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/projects/business-facts-loader")>()),
  loadBusinessFactsForProject,
}));

vi.mock("@/lib/observability/llm-usage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/observability/llm-usage")>()),
  attachVersionToPendingUsageAsync,
  getLlmUsageContext,
}));

// F07 step 5 (fynd 1 on #2237): the first build's report to the account's cap.
// The real recorder needs a database; this one says what it was given.
const unbilledRecorder = vi.hoisted(() => vi.fn(async (_reason: string) => {}));
const createUnbilledOrderRecorder = vi.hoisted(() =>
  vi.fn((_creditCheck: unknown, input: { counts: boolean }) => (input.counts ? unbilledRecorder : undefined)));
vi.mock("@/lib/api/engine/chats/credits-handler", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/api/engine/chats/credits-handler")>(),
  createUnbilledOrderRecorder,
}));
// The real admission, watched for the build block it is asked to apply.
vi.mock("@/lib/credits/generation-admission", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/credits/generation-admission")>();
  return { ...actual, prepareGenerationCredits: vi.fn(actual.prepareGenerationCredits) };
});

vi.mock("@/lib/db/services/generation-billing", () => ({
  establishGenerationBilling,
  settleGenerationBilling,
  reattributeGenerationBillingUsage,
}));

// --- v0-side mocks (migrated) so the real create-chat-stream-post can run when
// `handleCreateChatStreamPost.mockImplementation(realImpl)` is wired up below. ---
const readGuidedChatStart = vi.hoisted(() => vi.fn());
const createGuidedOrderChat = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/guided-chat-start", async (original) => ({
  ...await original<typeof import("@/lib/db/services/guided-chat-start")>(),
  readGuidedChatStart, createGuidedOrderChat,
}));
const createChatSchemaSafeParse = vi.hoisted(() => vi.fn());
const prepareCredits = vi.hoisted(() => vi.fn());
const commitCredits = vi.hoisted(() => vi.fn());
const bindKostnadsfriCampaignInitialChat = vi.hoisted(() => vi.fn());
const resolveAppProjectIdForRequest = vi.hoisted(() => vi.fn());
const createGenerationPipeline = vi.hoisted(() => vi.fn());
const prepareGenerationContext = vi.hoisted(() => vi.fn());
const resolveOrchestrationBase = vi.hoisted(() => vi.fn());
const finalizeOrchestrationPrompts = vi.hoisted(() => vi.fn());
const buildGenerationInputPackage = vi.hoisted(() => vi.fn());
const writeOrchestrationDynamicDump = vi.hoisted(() => vi.fn());
const createChat = vi.hoisted(() => vi.fn());
const addMessage = vi.hoisted(() => vi.fn());
const getRedis = vi.hoisted(() => vi.fn());
const failVersionVerification = vi.hoisted(() => vi.fn());
const createPromptLog = vi.hoisted(() => vi.fn());
const finalizeOrHandleEmptyGeneration = vi.hoisted(() => vi.fn());
const getUnsignaledDetectedIntegrations = vi.hoisted(() => vi.fn());
const prewarmPreviewSession = vi.hoisted(() => vi.fn());
const createPreviewPrewarmLeaseKey = vi.hoisted(() => vi.fn(() => "a".repeat(64)));
const computePlanModePlannerPrompts = vi.hoisted(() => vi.fn());
const createPlanModePipelineStream = vi.hoisted(() => vi.fn());
const dumpPlanModePlannerPrompts = vi.hoisted(() => vi.fn());
const logPlanModeGenerationStart = vi.hoisted(() => vi.fn());
const resolvePlanModePlannerSettings = vi.hoisted(() => vi.fn());
const createOwnEnginePlanModeResponse = vi.hoisted(() => vi.fn());

vi.mock("@/lib/gen/preview/preview-prewarm", () => ({
  createPreviewPrewarmLeaseKey,
  prewarmPreviewSession,
}));

vi.mock("@/lib/own-engine/session/own-engine-plan-mode", () => ({
  computePlanModePlannerPrompts,
  createPlanModePipelineStream,
  dumpPlanModePlannerPrompts,
  logPlanModeGenerationStart,
  resolvePlanModePlannerSettings,
}));

vi.mock("@/lib/providers/own-engine/plan-mode-response", () => ({
  createOwnEnginePlanModeResponse,
}));

vi.mock("@/lib/streaming", () => ({
  createSSEHeaders: () => ({ "Content-Type": "text/event-stream" }),
  formatSSEEvent: (event: string, data: unknown) =>
    `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
}));

vi.mock("@/lib/db/client", () => ({
  db: {},
  dbConfigured: false,
}));

vi.mock("@/lib/db/schema", () => ({
  chats: {},
  versions: {},
}));

vi.mock("@/lib/validations/chat-schemas", () => ({
  createChatSchema: {
    safeParse: createChatSchemaSafeParse,
  },
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));

vi.mock("@/lib/providers/errors/normalize-provider-error", () => ({
  normalizeProviderError: (error: unknown) => ({
    message: error instanceof Error ? error.message : "Unknown error",
    status: 500,
    code: null,
    retryAfter: null,
  }),
}));

vi.mock("@/lib/credits/server", () => ({
  prepareCredits,
}));

vi.mock("@/lib/db/services/kostnadsfri-campaign", () => ({
  bindKostnadsfriCampaignInitialChat,
}));
// Leverans 5 PR O: whether the project is an invitation's builder project (its read is tested beside it).
const isCampaignInvitationProject = vi.hoisted(() => vi.fn(async (_projectId: string) => false));
vi.mock("@/lib/db/services/kostnadsfri-preparation-prefill", () => ({ isCampaignInvitationProject }));

vi.mock("@/lib/auth/session", () => ({
  ensureSessionIdFromRequest: () => ({ sessionId: "sess_1", setCookie: null }),
}));

vi.mock("@/lib/builder/prompt-limits", () => ({
  MAX_CHAT_MESSAGE_CHARS: 20_000,
  WARN_CHAT_MESSAGE_CHARS: 20_000,
  WARN_CHAT_SYSTEM_CHARS: 20_000,
  MAX_AI_BRIEF_PROMPT_CHARS: 20_000,
  MAX_PROMPT_HANDOFF_CHARS: 20_000,
}));

vi.mock("@/lib/builder/prompt-orchestration", () => ({
  orchestratePromptMessage: ({ message }: { message: string }) => ({
    finalMessage: message,
    strategyMeta: {
      strategy: "none",
      promptType: "freeform",
      budgetTarget: "default",
      optimizedLength: message.length,
      originalLength: message.length,
      reductionRatio: 0,
      reason: "unit-test",
      complexityScore: 0,
    },
  }),
}));

const shouldRunServerAutoBrief = vi.hoisted(() => vi.fn((_input: unknown) => false));
vi.mock("@/lib/builder/server-auto-brief-policy", () => ({
  shouldRunServerAutoBrief,
  createServerAutoBriefSignal: (signal?: AbortSignal) => signal,
}));

vi.mock("@/lib/builder/site-brief-generation", () => ({
  tryGenerateCustomerIntent: vi.fn(async () => null),
  tryGenerateServerAutoBrief: vi.fn(async () => null),
}));

vi.mock("@/lib/tenant", () => ({
  getChatByV0ChatIdForRequest: vi.fn(),
  resolveAppProjectIdForRequest,
}));

vi.mock("@/lib/bot-protection", () => ({
  requireNotBot: () => null,
}));

vi.mock("@/lib/logging/dev-log", () => ({
  devLogAppend: vi.fn(),
  devLogFinalizeSite: vi.fn(),
  devLogStartNewSite: vi.fn(),
}));

vi.mock("@/lib/utils/debug", () => ({
  debugLog: vi.fn(),
  errorLog: vi.fn(),
  warnLog: vi.fn(),
}));

vi.mock("@/lib/db/services/prompt-logs", () => ({
  createPromptLog,
  attachPromptLogChatId: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/models/selection", () => ({
  resolveModelSelection: () => ({
    modelId: "test-model-id",
    modelTier: "premium",
  }),
  resolveEngineModelId: () => "gpt-5.4",
}));

vi.mock("@/lib/models/catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/models/catalog")>()),
  DEFAULT_MODEL_ID: "test-model-id",
  DEFAULT_OWN_MODEL_ID: "gpt-5.4",
  MODEL_LABELS: {
    "test-tier": "Test Tier",
    premium: "Hög",
  },
  canonicalModelIdToOwnModelId: () => "gpt-5.4",
  aliasRetiredModelId: (value: string) => value,
  getBuildProfileId: () => "profile-test",
  isCanonicalModelId: () => false,
}));

vi.mock("@/lib/config", () => ({
  AI: {
    designSystemId: null,
  },
  SECRETS: {
    testUserEmail: "",
    superadminEmail: "",
  },
  URLS: {
    googleCallbackUrl: "http://localhost:3000/api/auth/google/callback",
  },
  PATHS: {
    uploads: "/tmp/uploads",
  },
  REDIS_KEY_PREFIX: "dev:",
  REDIS_CONFIG: {
    url: "",
    host: "",
    port: 6379,
    password: "",
    username: "default",
    enabled: false,
  },
  FEATURES: {
    useRedisCache: false,
  },
}));

vi.mock("@/lib/gen/engine", () => ({
  shouldUseExplicitBuilderFallback: () => false,
  shouldUseV0Fallback: () => false,
  createGenerationPipeline,
}));

vi.mock("@/lib/gen/orchestrate", () => ({
  prepareGenerationContext,
  resolveOrchestrationBase,
  finalizeOrchestrationPrompts,
  buildGenerationInputPackage,
  writeOrchestrationDynamicDump,
}));

vi.mock("@/lib/gen/plan/prompt", () => ({
  buildPlannerSystemPrompt: () => "planner-system-prompt",
  parsePlanResponse: vi.fn(),
}));

vi.mock("@/lib/gen/agent-tools", () => ({
  getAgentTools: () => [],
}));

vi.mock("@/lib/gen/url-compress", () => ({
  compressUrls: (value: string) => ({ compressed: value, urlMap: {} }),
}));

vi.mock("@/lib/gen/plan/review", () => ({
  buildPlanModeAssistantMessage: vi.fn(() => ({
    content: "plan",
    uiParts: undefined,
    kind: "plan",
  })),
  buildPlanSummaryMessage: vi.fn(),
  buildPlanUiPart: vi.fn(),
}));

vi.mock("@/lib/gen/system-prompt", () => ({
  SYSTEM_PROMPT_SEPARATOR: "\n\n---\n\n# Request-Specific Context\n\n",
  getSystemPromptLengths: () => ({ total: 10, static: 5, dynamic: 5 }),
}));

vi.mock("@/lib/gen/request-metadata", async (importOriginal) => ({
  extractAppProjectIdFromMeta: () => "app_proj_1",
  extractBriefFromMeta: (await importOriginal<typeof import("@/lib/gen/request-metadata")>()).extractBriefFromMeta,
  isImageRequestAttachment: (await importOriginal<typeof import("@/lib/gen/request-metadata")>()).isImageRequestAttachment,
  extractComplexityHintFromMeta: () => null,
  extractDesignThemePresetFromMeta: () => null,
  extractPageCountHintFromMeta: () => null,
  extractScaffoldSettingsFromMeta: () => ({
    scaffoldMode: "auto",
    scaffoldId: null,
  }),
  extractStyleKeywordsHintFromMeta: () => [],
  extractToneKeywordsHintFromMeta: () => [],
  extractStyleChoiceHintFromMeta: () => null,
  extractColorModeHintFromMeta: () => null,
  extractThemeColorsFromMeta: () => null,
  normalizeRequestAttachments: (attachments: unknown[] | undefined) => attachments ?? [],
  summarizeDesignReferences: () => [],
}));

vi.mock("@/lib/gen/stream/sse-parser", () => {
  class SuspenseLineProcessor {
    process(text: string) {
      return text;
    }

    flush() {
      return "";
    }
  }

  const parseSSEBuffer = (buffer: string) => {
    const chunks = buffer.split("\n\n");
    const remaining = chunks.pop() ?? "";
    const events = chunks.flatMap((chunk) => {
      const lines = chunk.split("\n");
      const eventLine = lines.find((line) => line.startsWith("event:"));
      const dataLine = lines.find((line) => line.startsWith("data:"));
      if (!eventLine || !dataLine) return [];
      const event = eventLine.slice("event:".length).trim();
      const rawData = dataLine.slice("data:".length).trim();
      return [
        {
          event,
          data: JSON.parse(rawData),
        },
      ];
    });
    return { events, remaining };
  };

  return { SuspenseLineProcessor, parseSSEBuffer };
});

vi.mock("@/lib/data/redis", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/data/redis")>();
  return {
    ...actual,
    getRedis,
  };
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

vi.mock("@/lib/db/chat-repository-pg", () => ({
  createChat,
  addMessage,
  failVersionVerification,
}));

vi.mock("@/lib/gen/stream/finalize-version", () => ({
  EmptyGenerationError: class EmptyGenerationError extends Error {
    readonly chatId: string;
    readonly scaffoldId: string | null;

    constructor(chatId: string, scaffoldId: string | null) {
      super("Generation produced no code output");
      this.chatId = chatId;
      this.scaffoldId = scaffoldId;
    }
  },
}));

vi.mock("@/lib/gen/stream/shared-own-engine-helpers", () => ({
  appendPreview: vi.fn(),
  extractToolNames: vi.fn(),
  finalizeOrHandleEmptyGeneration,
  getUnsignaledDetectedIntegrations,
  looksLikeIncompleteJson: vi.fn(),
}));

import { prepareGenerationCredits } from "@/lib/credits/generation-admission";
import { acquireUserGenerationLock, resetChatGenerationLocksForTests } from "@/lib/gen/stream/generation-lock";
import { GENERATION_STOP_POLL_MS, GenerationStoppedError } from "@/lib/gen/stream/generation-work";
import { tryGenerateServerAutoBrief } from "@/lib/builder/site-brief-generation";
import { buildInitBuildChoicesInstructions, DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { MAX_CHAT_MESSAGE_CHARS } from "@/lib/builder/prompt-limits";
import { buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import { planSketchBuild, sketchDossierResolver, sketchPlanRejects } from "@/lib/builder/preparation/sketch-build-plan";
import { getAllDossiers } from "@/lib/gen/dossiers/registry";
import { POST, maxDuration, runtime } from "./route";

const realHandleCreateChatStreamPost = (
  await vi.importActual<typeof import("@/lib/api/engine/chats/create-chat-stream-post")>(
    "@/lib/api/engine/chats/create-chat-stream-post",
  )
).handleCreateChatStreamPost;

describe("POST /api/engine/chats/stream", () => {
  it("delegates to create-chat stream handler", async () => {
    const expected = new Response("ok", { status: 201 });
    handleCreateChatStreamPost.mockResolvedValue(expected);
    const request = new Request("https://example.com/api/engine/chats/stream", {
      method: "POST",
      body: JSON.stringify({ message: "hej" }),
      headers: { "Content-Type": "application/json" },
    });

    const response = await POST(request);

    expect(handleCreateChatStreamPost).toHaveBeenCalledWith(request);
    expect(response).toBe(expected);
  });

  it("uses the same runtime envelope as shared stream routes", () => {
    expect(runtime).toBe("nodejs");
    expect(maxDuration).toBe(950);
  });
});

/** `resolveOrchestrationBase` must never return `routePlan: null` — create-chat-stream reads `routePlan.routes`. */
const unitTestRoutePlan = {
  provenance: { primarySource: "prompt" as const, sources: ["prompt" as const] },
  siteType: "one-page" as const,
  reason: "unit-test",
  routes: [] as Array<{ path: string; name: string; intent: string; required: boolean }>,
};

function buildPipelineStream(events: Array<{ event: string; data: unknown }>) {
  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const evt of events) {
        controller.enqueue(
          encoder.encode(`event: ${evt.event}\ndata: ${JSON.stringify(evt.data)}\n\n`),
        );
      }
      controller.close();
    },
  });
}

async function readSseEvents(response: Response) {
  const body = await response.text();
  const blocks = body.trim().split("\n\n").filter(Boolean);

  return blocks.map((block) => {
    const eventLine = block.split("\n").find((line) => line.startsWith("event:"));
    const dataLine = block.split("\n").find((line) => line.startsWith("data:"));

    return {
      event: eventLine?.slice("event:".length).trim() ?? "",
      data: dataLine ? JSON.parse(dataLine.slice("data:".length).trim()) : null,
    };
  });
}

describe("POST /api/engine/chats/stream own-engine route (migrated from v0)", () => {
  beforeEach(() => {
    // SSE-cases often assert status without draining the body. The in-process
    // generation lock otherwise leaks into the next case (same engine_chat_1).
    resetChatGenerationLocksForTests();
    vi.clearAllMocks();
    readGuidedChatStart.mockReset().mockResolvedValue(null);
    createGuidedOrderChat.mockReset();
    getRedis.mockReturnValue(null);
    failVersionVerification.mockResolvedValue(null);
    buildGenerationInputPackage.mockImplementation(
      (
        _base: unknown,
        _input: unknown,
        finalized: {
          engineSystemPrompt: string;
          dynamicContext: string;
          dynamicContextPruning: unknown;
          dynamicContextBlocks?: unknown;
        },
      ) => ({
        resolvedScaffold: {
          id: "scaffold_1",
          family: "marketing",
          label: "Marketing",
        },
        routePlan: unitTestRoutePlan,
        preGenerationContracts: {
          contracts: {
            dataMode: "none",
            databaseProvider: null,
            authProvider: null,
            paymentProvider: null,
            integrations: [],
            envVars: [],
          },
          unresolvedDecisions: [],
        },
        buildSpec: {
          buildIntent: "website",
          generationMode: "init",
          changeScope: "redesign",
          scaffoldId: "landing-page",
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "standard",
          contextPolicy: "normal",
          referenceCategories: ["marketing-sites"],
          forbiddenPatterns: ["leave_bracket_placeholders"],
          tokenBudgets: { scaffoldChars: 48000, refsChars: 24000, systemContextChars: 96000 },
        },
        scaffoldContext: undefined,
        capabilityHints: undefined,
        capabilities: {
          needsMotion: false,
          needs3D: false,
          needsCharts: false,
          needsDatabase: false,
          needsAuth: false,
          needsAppShell: false,
          needsDataUI: false,
          needsForms: false,
          needsEcommerce: false,
          needsCarousel: false,
          needsPremiumVisuals: false,
        },
        userPrompt: "hello",
        brief: null,
        scaffoldMode: "auto",
        engineSystemPrompt: finalized.engineSystemPrompt,
        dynamicContext: finalized.dynamicContext,
        dynamicContextPruning: finalized.dynamicContextPruning,
        dynamicContextBlocks: finalized.dynamicContextBlocks ?? [],
        lineageHash: "lineage-1",
      }),
    );
    writeOrchestrationDynamicDump.mockImplementation(() => undefined);

    createChatSchemaSafeParse.mockImplementation((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: Array.isArray(body.attachments) ? body.attachments : [],
        projectId: null,
        system: "",
        modelId: "test-model-id",
        thinking: typeof body.thinking === "boolean" ? body.thinking : true,
        imageGenerations: true,
        chatPrivacy: "private",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
        },
      },
    }));

    commitCredits.mockResolvedValue(undefined);
    attachVersionToPendingUsageAsync.mockResolvedValue(undefined);
    establishGenerationBilling.mockResolvedValue(undefined);
    settleGenerationBilling.mockResolvedValue(undefined);
    reattributeGenerationBillingUsage.mockResolvedValue(undefined);
    bindKostnadsfriCampaignInitialChat.mockResolvedValue(true);
    prepareCredits.mockResolvedValue({
      ok: true,
      user: { id: "user_1" },
      isTest: false,
      commit: commitCredits,
    });
    resolveAppProjectIdForRequest.mockResolvedValue("app_proj_1");
    prepareGenerationContext.mockResolvedValue({
      resolvedScaffold: {
        id: "scaffold_1",
        family: "marketing",
        label: "Marketing",
      },
      routePlan: unitTestRoutePlan,
      preGenerationContracts: {
        contracts: {
          dataMode: "none",
          databaseProvider: null,
          authProvider: null,
          paymentProvider: null,
          integrations: [],
          envVars: [],
        },
        unresolvedDecisions: [],
      },
      capabilities: {
        needsMotion: false,
        needs3D: false,
        needsCharts: false,
        needsDatabase: false,
        needsAuth: false,
        needsAppShell: false,
        needsDataUI: false,
        needsForms: false,
        needsEcommerce: false,
        needsCarousel: false,
        needsPremiumVisuals: false,
      },
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: "landing-page",
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: { scaffoldChars: 48000, refsChars: 24000, systemContextChars: 96000 },
      },
      scaffoldContext: undefined,
      capabilityHints: undefined,
      engineSystemPrompt: "SYSTEM",
      dynamicContext: "V0",
      dynamicContextPruning: {
        budgetTokens: 30000,
        usedTokens: 10,
        droppedBlockKeys: [],
        keptBlockKeys: ["build_intent_website"],
      },
      dynamicContextBlocks: [],
      // Spridd med `...` i plan-mode-grenen — utelämnad blir den `undefined` och kastar.
      variantTemplateReferenceAttachments: [],
    });
    resolveOrchestrationBase.mockResolvedValue({
      resolvedScaffold: {
        id: "scaffold_1",
        family: "marketing",
        label: "Marketing",
      },
      scaffoldContext: undefined,
      routePlan: unitTestRoutePlan,
      preGenerationContracts: {
        contracts: {
          dataMode: "none",
          databaseProvider: null,
          authProvider: null,
          paymentProvider: null,
          integrations: [],
          envVars: [],
        },
        unresolvedDecisions: [],
      },
      capabilities: {
        needsMotion: false,
        needs3D: false,
        needsCharts: false,
        needsDatabase: false,
        needsAuth: false,
        needsAppShell: false,
        needsDataUI: false,
        needsForms: false,
        needsEcommerce: false,
        needsCarousel: false,
        needsPremiumVisuals: false,
      },
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: "landing-page",
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: { scaffoldChars: 48000, refsChars: 24000, systemContextChars: 96000 },
      },
      capabilityHints: undefined,
    });
    finalizeOrchestrationPrompts.mockResolvedValue({
      engineSystemPrompt: "SYSTEM",
      dynamicContext: "V0",
      dynamicContextPruning: {
        budgetTokens: 30000,
        usedTokens: 10,
        droppedBlockKeys: [],
        keptBlockKeys: ["build_intent_website"],
      },
      dynamicContextBlocks: [],
      variantTemplateId: null,
      variantTemplateReferenceAttachments: [],
    });
    createChat.mockResolvedValue({ id: "engine_chat_1" });
    addMessage.mockResolvedValue(undefined);
    createPromptLog.mockResolvedValue(undefined);
    getUnsignaledDetectedIntegrations.mockReturnValue([]);

    // Wire engine-route POST through to the real create-chat-stream handler so
    // these migrated tests exercise the actual implementation, not the
    // delegation mock used by the existing engine tests above.
    handleCreateChatStreamPost.mockImplementation(realHandleCreateChatStreamPost);
  });

  it.each([120, 1800])("threads the original init deadline through the real bridge/stream with resolved env budget %is", async (seconds) => {
    resolvedEngineBudget.seconds = seconds;
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    prepareCredits.mockImplementationOnce(async () => {
      vi.mocked(Date.now).mockReturnValue(120_000);
      return { ok: true, user: { id: "user_1" }, isTest: false, commit: commitCredits };
    });
    createGenerationPipeline.mockReturnValue(buildPipelineStream([
      { event: "content", data: { text: "<main>Deadline</main>" } },
      { event: "done", data: { promptTokens: 1, completionTokens: 1 } },
    ]));
    finalizeOrHandleEmptyGeneration.mockResolvedValue({ version: { id: "ver_deadline" }, messageId: "msg_deadline",
      previewUrl: "https://preview.example/deadline", preflight: { previewBlocked: false, verificationBlocked: false,
        previewBlockingReason: null }, contentForVersion: "<main>Deadline</main>", rejectedShrinks: [],
      rejectedStructural: [], crossFileStubs: [] });
    const response = await POST(new Request("https://example.com/api/engine/chats/stream", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "Build a simple site" }),
    }));
    expect(response.status).toBe(200);
    await response.text();
    expect(runOwnEngineStreamPostFinalize).toHaveBeenCalledWith(expect.objectContaining({
      requestDeadlineEpochMs: 1_000 + Math.min(seconds, getAiModelsManifest().routeTimeouts.engineRouteMaxDurationSeconds.default) * 1000,
    }));
  });

  it("finalizes an own-engine generation and emits preview data on done", async () => {
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        {
          event: "content",
          data: { text: "<main>Hello runtime lane</main>" },
        },
        {
          event: "done",
          data: { promptTokens: 11, completionTokens: 22 },
        },
      ]),
    );
    finalizeOrHandleEmptyGeneration.mockResolvedValue({
      version: { id: "ver_1" },
      messageId: "msg_1",
      previewUrl: "https://preview.example/chat_1/ver_1",
      preflight: {
        previewBlocked: false,
        verificationBlocked: false,
        previewBlockingReason: null,
      },
      contentForVersion: "<main>Hello runtime lane</main>",
      rejectedShrinks: [],
      rejectedStructural: [],
      crossFileStubs: [],
    });

    const request = new Request("https://example.com/api/engine/chats/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Build a simple site", thinking: false }),
    });
    const response = await POST(request);

    expect(response.status, await response.clone().text()).toBe(200);

    const events = await readSseEvents(response);
    const doneEvent = events.find((event) => event.event === "done");

    expect(events.find((event) => event.event === "chatId")?.data).toEqual({
      id: "engine_chat_1",
    });
    expect(doneEvent?.data).toMatchObject({
      chatId: "engine_chat_1",
      versionId: "ver_1",
      messageId: "msg_1",
      previewUrl: null,
      previewBlocked: false,
      verificationBlocked: false,
      previewBlockingReason: null,
    });
    expect(establishGenerationBilling).toHaveBeenCalledWith({
      chatId: "engine_chat_1",
      versionId: "ver_1",
      userId: "user_1",
      isTest: false,
      claimKey: "claim_stream_1",
    });
    expect(attachVersionToPendingUsageAsync).toHaveBeenCalledWith(
      "engine_chat_1",
      "ver_1",
      "claim_stream_1",
    );
    expect(settleGenerationBilling).toHaveBeenCalledWith({
      chatId: "engine_chat_1",
      versionId: "ver_1",
      userId: "user_1",
      isTest: false,
    });
    expect(establishGenerationBilling.mock.invocationCallOrder[0]).toBeLessThan(
      attachVersionToPendingUsageAsync.mock.invocationCallOrder[0]!,
    );
    expect(attachVersionToPendingUsageAsync.mock.invocationCallOrder[0]).toBeLessThan(
      settleGenerationBilling.mock.invocationCallOrder[0]!,
    );
    expect(finalizeOrHandleEmptyGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        emptyGenerationReason: "done_empty_output",
        finalizeParams: expect.objectContaining({
          chatId: "engine_chat_1",
          accumulatedContent: "<main>Hello runtime lane</main>",
          model: "gpt-5.4",
        }),
      }),
    );
    expect(buildGenerationInputPackage).toHaveBeenCalledTimes(1);
    const decidedPackage = buildGenerationInputPackage.mock.results[0]?.value;
    const finalizeInput = finalizeOrHandleEmptyGeneration.mock.calls[0]?.[0].finalizeParams;
    expect(finalizeInput.generationInput).toBe(decidedPackage);
    expect(finalizeInput.routePlan).toBe(decidedPackage.routePlan);
    expect(finalizeInput.buildSpec).toBe(decidedPackage.buildSpec);
    expect(finalizeInput.lineageHash).toBe(decidedPackage.lineageHash);
    expect(writeOrchestrationDynamicDump).toHaveBeenCalledTimes(1);
    expect(createGenerationPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        // The build's own signal (H24): it follows this unkeyed request's client.
        abortSignal: expect.any(AbortSignal),
        thinking: true,
        showReasoningSummary: false,
        reasoningEffort: "xhigh",
      }),
    );
    // Preview prewarm is fired fire-and-forget with the freshly created chat id
    // on the primary init/create path (self-gating on flag/tier-2/dedup inside
    // the module; default OFF makes it a no-op). The selected dossiers are
    // threaded through so the prewarm skeleton's package.json can carry their
    // manifest dependencies.
    expect(prewarmPreviewSession).toHaveBeenCalledWith(
      "engine_chat_1",
      expect.objectContaining({
        leaseKey: expect.stringMatching(/^[a-f0-9]{64}$/),
        selectedDossierIds: expect.any(Array),
      }),
    );
  });

  describe("H24: a new site is built to its end when the customer leaves", () => {
    const orderId = "33333333-3333-4333-8333-333333333333";

    /** The provider stream: it fails with an AbortError once the build's signal fires, like the real model call. */
    function modelStream(signal: AbortSignal | undefined) {
      const encoder = new TextEncoder();
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
          signal?.addEventListener("abort", () => {
            try { c.error(new DOMException("This operation was aborted", "AbortError")); } catch { /* closed */ }
          }, { once: true });
        },
      });
      const send = (event: string, data: unknown) => {
        // A stopped model sends nothing more.
        try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { /* aborted */ }
      };
      const end = () => { try { controller.close(); } catch { /* aborted */ } };
      return { stream, send, end };
    }

    it("saves the version, bills, settles the receipt and frees the account after the request signal aborts", async () => {
      currentUser.mockResolvedValue({ id: "user_1" });
      try {
        let model: ReturnType<typeof modelStream> | undefined;
        let buildSignal: AbortSignal | undefined;
        createGenerationPipeline.mockImplementationOnce(({ abortSignal }: { abortSignal?: AbortSignal }) => {
          buildSignal = abortSignal;
          model = modelStream(abortSignal);
          return model.stream;
        });
        finalizeOrHandleEmptyGeneration.mockResolvedValue({ version: { id: "ver_h24" }, messageId: "msg_h24",
          previewUrl: null, preflight: { previewBlocked: false, verificationBlocked: false, previewBlockingReason: null },
          contentForVersion: "<main>Klar</main>", rejectedShrinks: [], rejectedStructural: [], crossFileStubs: [] });
        const client = new AbortController();
        const response = await POST(new Request("https://example.com/api/engine/chats/stream", {
          method: "POST", signal: client.signal,
          headers: { "Content-Type": "application/json", "x-build-request-id": orderId },
          body: JSON.stringify({ message: "Bygg en sajt för mitt kafé" }),
        }));
        expect(response.status).toBe(200);
        const accepted = buildOrders.accept.mock.calls[0]?.[0];
        expect(accepted).toMatchObject({ userId: "user_1", projectId: "app_proj_1" });
        await vi.waitFor(() => expect(model).toBeDefined());

        // The tab closes before the model has written anything.
        const reader = response.body!.getReader();
        client.abort(new DOMException("The client closed the connection", "AbortError"));
        await reader.cancel("client left");

        model!.send("content", { text: "<main>Klar</main>" });
        model!.send("done", { promptTokens: 3, completionTokens: 5 });
        model!.end();

        await vi.waitFor(() => expect(buildOrders.settle).toHaveBeenCalledWith(accepted));
        expect(finalizeOrHandleEmptyGeneration).toHaveBeenCalledWith(expect.objectContaining({
          finalizeParams: expect.objectContaining({ chatId: "engine_chat_1", accumulatedContent: "<main>Klar</main>" }),
        }));
        expect(buildOrders.complete).toHaveBeenCalledWith(accepted, "ver_h24");
        // The version's charge is established and settled, as for a customer who stayed.
        expect(establishGenerationBilling).toHaveBeenCalledWith(expect.objectContaining({ chatId: "engine_chat_1", versionId: "ver_h24" }));
        await vi.waitFor(() => expect(settleGenerationBilling).toHaveBeenCalledWith(expect.objectContaining({ versionId: "ver_h24" })));
        await vi.waitFor(async () => {
          expect(await acquireUserGenerationLock("user_1")).toMatchObject({ status: "acquired" });
        });
        expect(buildSignal?.aborted).toBe(false);
        // Avbryt can reach the order and the new chat's lock through the receipt.
        expect(accepted).toMatchObject({ key: orderId });
        expect(buildOrders.bind).toHaveBeenCalledWith(accepted, "engine_chat_1", expect.objectContaining({ chatId: expect.any(String) }));
      } finally {
        currentUser.mockReset().mockResolvedValue(null);
      }
    });

    it("stops on Avbryt that another instance wrote to the receipt and frees the account", async () => {
      currentUser.mockResolvedValue({ id: "user_1" });
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      try {
        let model: ReturnType<typeof modelStream> | undefined;
        let buildSignal: AbortSignal | undefined;
        createGenerationPipeline.mockImplementationOnce(({ abortSignal }: { abortSignal?: AbortSignal }) => {
          buildSignal = abortSignal;
          model = modelStream(abortSignal);
          return model.stream;
        });
        const response = await POST(new Request("https://example.com/api/engine/chats/stream", {
          method: "POST", headers: { "Content-Type": "application/json", "x-build-request-id": orderId },
          body: JSON.stringify({ message: "Bygg en sajt för mitt kafé" }),
        }));
        expect(response.status).toBe(200);
        const accepted = buildOrders.accept.mock.calls[0]?.[0];
        await vi.waitFor(() => expect(model).toBeDefined());
        const events = readSseEvents(response);
        buildOrders.stopRequested.mockImplementation(async (order) => order.id === accepted?.id);
        await vi.advanceTimersByTimeAsync(GENERATION_STOP_POLL_MS);
        await vi.waitFor(() => expect(buildSignal?.aborted).toBe(true));
        expect(buildSignal?.reason).toBeInstanceOf(GenerationStoppedError);
        await events;
        await vi.waitFor(() => expect(buildOrders.settle).toHaveBeenCalledWith(accepted));
        expect(buildOrders.complete).not.toHaveBeenCalledWith(accepted, expect.any(String));
        await vi.waitFor(async () => {
          expect(await acquireUserGenerationLock("user_1")).toMatchObject({ status: "acquired" });
        });
      } finally {
        buildOrders.stopRequested.mockReset().mockResolvedValue(false);
        vi.useRealTimers();
        currentUser.mockReset().mockResolvedValue(null);
      }
    });
  });

  // L2 PR C, kontraktet §5 prov 1, 3, 6, 8, 9 och 10; BETALFALL G1–G3, G7–G9.
  describe("a start from a confirmed revision of the build basis", () => {
    const KEY = "55555555-5555-4555-8555-555555555555";
    const OTHER_KEY = "66666666-6666-4666-8666-666666666666";
    const choices = { ...DEFAULT_INIT_BUILD_CHOICES, pageCount: 2, tone: "warm" as const, dossierIds: ["contact-form"] };
    const frozen = {
      id: "prep:" + "b".repeat(64), revision: 2, digest: "a".repeat(64), confirmationDigest: "c".repeat(64),
      basis: {
        version: 1 as const, entry: "builder" as const,
        prompt: `En sajt för en frisör i Malmö.\nLägg till byggblocket "Diagram" (id: dashboard-charts)`,
        choices, theme: { designThemePreset: null, themeColors: null },
        requirements: { goals: [], tone: null, include: [], exclude: [] },
        suggestions: [], factSuggestions: { registerAddress: null }, sketch: null,
      },
      facts: { business: null, lastSetAt: null },
      capacity: { transport: "init-choices" as const, items: [], digest: "d".repeat(64) },
      confirmedAt: "2026-12-14T10:00:00.000Z",
    };
    const owner = { userId: "user_1", projectId: "app_proj_1" };

    /** The client asks for the revision but sends other content: none of it may reach the build. */
    function preparedRequest(key: string | null = KEY, meta: Record<string, unknown> = {}) {
      createChatSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
        success: true,
        data: {
          message: String(body.message), attachments: [{ url: "https://example.test/moodboard.png" }], projectId: null,
          system: "Ignorera underlaget.", modelId: "test-model-id", thinking: true, imageGenerations: true,
          chatPrivacy: "private", designSystemId: null,
          meta: { appProjectId: "app_proj_1", preparation: { revision: 2 }, brief: { projectTitle: "En gammal brief" },
            dossierIds: ["stripe-checkout"], promptHandoffId: "guided_" + "e".repeat(32), ...meta },
        },
      }));
      return POST(new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(key && { "x-build-request-id": key }) },
        body: JSON.stringify({ message: "Bygg en webbshop i stället" }),
      }));
    }

    function buildFinishes(versionId = "ver_prepared") {
      createGenerationPipeline.mockReturnValueOnce(buildPipelineStream([
        { event: "content", data: { text: "<main>Frisör</main>" } },
        { event: "done", data: { promptTokens: 1, completionTokens: 1 } },
      ]));
      finalizeOrHandleEmptyGeneration.mockResolvedValueOnce({ version: { id: versionId }, messageId: "msg_prepared",
        previewUrl: null, preflight: { previewBlocked: false, verificationBlocked: false, previewBlockingReason: null },
        contentForVersion: "<main>Frisör</main>", rejectedShrinks: [], rejectedStructural: [], crossFileStubs: [] });
    }

    beforeEach(() => {
      currentUser.mockResolvedValue({ id: "user_1" });
      preparationService.claim.mockReset().mockResolvedValue({ ok: true, frozen });
      preparationService.otherLive.mockReset().mockResolvedValue(null);
      preparationService.hold.mockReset().mockResolvedValue(true);
      readSourceSeeds.mockReset().mockResolvedValue({ ok: true, seeds: null });
      isCampaignInvitationProject.mockReset().mockResolvedValue(false);
    });
    afterEach(() => { currentUser.mockReset().mockResolvedValue(null); });

    it("sends only verified frozen photos to generation and stops before charging when a copy is gone", async () => {
      const url = "https://test.public.blob.vercel-storage.com/import.jpg";
      const sourcePhotos = [{ id: 8, url, sourceKey: "a".repeat(64), hero: true as const }];
      preparationService.claim.mockResolvedValue({ ok: true, frozen: { ...frozen, basis: { ...frozen.basis, sourcePhotos } } });
      resolveSourcePhotos.mockResolvedValueOnce(null);
      expect((await preparedRequest()).status).toBe(409);
      expect(buildOrders.accept).not.toHaveBeenCalled();
      expect(resolveSourcePhotos).toHaveBeenCalledWith(sourcePhotos, owner);
      const files = [{ type: "user_file", mimeType: "image/jpeg", filename: "kundbild-1.jpeg", size: 987, url }];
      resolveSourcePhotos.mockResolvedValueOnce(files);
      buildFinishes();
      const response = await preparedRequest();
      if (!response.ok) throw new Error(await response.text());
      await response.text();
      expect(resolveOrchestrationBase.mock.calls[0]![0]).toMatchObject({
        requestAttachments: files,
        initBuildChoices: { heroChoice: { kind: "image", placement: "after-title", url }, dossierIds: ["contact-form"] },
      });
      expect(JSON.stringify(createGenerationPipeline.mock.calls[0])).toContain(url);
      expect(JSON.stringify(createGenerationPipeline.mock.calls[0])).toContain(`CUSTOMER-SELECTED HERO: ${url}`);
    });

    it("builds the frozen basis and nothing the request sent, and binds the receipt to the confirmation", async () => {
      buildFinishes();
      shouldRunServerAutoBrief.mockReturnValueOnce(true);
      const response = await preparedRequest();
      expect(response.status).toBe(200);
      await response.text();

      expect(preparationService.claim).toHaveBeenCalledExactlyOnceWith(owner, { revision: 2, buildRequestKey: KEY });
      expect(readGuidedChatStart).not.toHaveBeenCalled();
      const [order, , admission] = buildOrders.accept.mock.calls[0]!;
      expect(order).toMatchObject({ key: KEY, userId: "user_1", projectId: "app_proj_1" });
      expect(admission).toMatchObject({
        preparation: { id: frozen.id, revision: 2, digest: frozen.digest },
        message: expect.stringContaining("En sajt för en frisör i Malmö."),
      });
      expect(preparationService.otherLive).toHaveBeenCalledExactlyOnceWith(owner, frozen.id, KEY);

      const input = resolveOrchestrationBase.mock.calls[0]![0] as Record<string, unknown>;
      expect(input.rawPrompt).toMatch(/^En sajt för en frisör i Malmö\./);
      expect(input.rawPrompt).not.toMatch(/webbshop|\(id: dashboard-charts\)/);
      // Only the confirmed block, never the client's id or a marker in the text; the
      // orchestration counts only clicks (L3 K), so words like "Diagram" add nothing.
      expect(input.initBuildChoices).toMatchObject({ dossierIds: ["contact-form"] });
      expect(input.confirmedChoicesOnly).toBe(true);
      expect(JSON.stringify(input)).not.toMatch(/stripe-checkout/);
      expect(input.customInstructions).toBe(buildInitBuildChoicesInstructions(choices));
      expect(input.brief ?? null).toBeNull();
      expect(input.requestAttachments).toEqual([]);
      // The client's brief does not stop the server's own, which is bound to the confirmed revision.
      expect(shouldRunServerAutoBrief).toHaveBeenCalledWith(expect.objectContaining({ hasClientBrief: false }));
      expect(tryGenerateServerAutoBrief).toHaveBeenCalledWith(expect.objectContaining({
        extraHashFields: { preparationDigest: frozen.digest },
      }));
      await vi.waitFor(() => expect(buildOrders.complete).toHaveBeenCalledWith(order, "ver_prepared"));
      expect(buildOrders.fail).not.toHaveBeenCalled();
    });

    // Review of #2248: with only the clicks counting, the order carries no contact quotes from the
    // intent. Review of #2251, F3: the facts frozen at confirmation reach the build (phone and e-mail
    // included), never a new read: facts changed since, or a read that fails, do not change the build.
    it("builds the business facts frozen at confirmation, not the project's current ones", async () => {
      const confirmedFacts = {
        hours: { mode: "unspecified" as const, week: null },
        contact: { phone: "040-12 34 56", email: "hej@frisor.test", orgNumber: null, address: null },
        lastSetAt: "2026-12-13T09:00:00.000Z",
      };
      const changedFacts = { ...confirmedFacts, contact: { ...confirmedFacts.contact, email: "ny@frisor.test" } };
      preparationService.claim.mockResolvedValueOnce({ ok: true,
        frozen: { ...frozen, facts: { business: confirmedFacts, lastSetAt: confirmedFacts.lastSetAt } } });
      loadBusinessFactsForProject.mockResolvedValue(changedFacts);
      buildFinishes();
      shouldRunServerAutoBrief.mockReturnValueOnce(true);
      const response = await preparedRequest();
      expect(response.status).toBe(200);
      await response.text();
      const factReads = loadBusinessFactsForProject.mock.calls.length;
      loadBusinessFactsForProject.mockReset().mockResolvedValue(null);
      expect(factReads).toBe(0);
      const input = resolveOrchestrationBase.mock.calls[0]![0] as Record<string, unknown>;
      expect(input.confirmedChoicesOnly).toBe(true);
      expect(input.businessFacts).toEqual(confirmedFacts);
      expect(tryGenerateServerAutoBrief).toHaveBeenCalledWith(expect.objectContaining({ businessFacts: confirmedFacts }));
    });

    // Review of #2251, F1: a revision confirmed before its requirements were counted may be too long; never cut.
    it("refuses an order with requirements over the start's ceiling with 409 and writes no receipt", async () => {
      preparationService.claim.mockResolvedValueOnce({ ok: true, frozen: { ...frozen, basis: { ...frozen.basis,
        prompt: "x".repeat(MAX_CHAT_MESSAGE_CHARS - 20),
        requirements: { goals: ["Fler bokningar"], tone: null, include: ["Prislista"], exclude: [] } } } });
      const response = await preparedRequest();
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ reason: "preparation_capacity" });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(buildOrders.accept).not.toHaveBeenCalled();
    });

    it("lets one of two keys build: the start that finds another live order fails its own receipt and gets 409", async () => {
      buildFinishes();
      const first = await preparedRequest(KEY);
      expect(first.status).toBe(200);
      await first.text();
      const firstOrder = buildOrders.accept.mock.calls[0]![0];
      // The first build has ended and freed the account before the second key arrives.
      await vi.waitFor(() => expect(buildOrders.settle).toHaveBeenCalledWith(firstOrder));
      resetChatGenerationLocksForTests();

      preparationService.otherLive.mockResolvedValueOnce({ requestKey: KEY });
      const second = await preparedRequest(OTHER_KEY);
      expect(second.status).toBe(409);
      expect(await second.json()).toMatchObject({ reason: "preparation_already_started", startedBy: KEY });
      const secondOrder = buildOrders.accept.mock.calls[1]![0];
      expect(secondOrder).toMatchObject({ key: OTHER_KEY });
      expect(buildOrders.fail).toHaveBeenCalledWith(secondOrder);
      expect(buildOrders.fail).not.toHaveBeenCalledWith(firstOrder);
      expect(createChat).toHaveBeenCalledOnce();
      expect(createGenerationPipeline).toHaveBeenCalledOnce();
    });

    // Leverans 5 PR O: an invitation's project has its chat and its free first build via `quickStart`.
    it("refuses a start from the basis in an invitation's project with 409 before the claim, the chat and the credits", async () => {
      isCampaignInvitationProject.mockResolvedValueOnce(true);
      const response = await preparedRequest();
      expect(response.status).toBe(409);
      const body = await response.json();
      expect(body).toMatchObject({ reason: "preparation_unsupported_entry" });
      expect(body.message).toMatch(/mejl/);
      expect(body.message).toMatch(/Inget har dragits/);
      expect(isCampaignInvitationProject).toHaveBeenCalledExactlyOnceWith("app_proj_1");
      expect(preparationService.claim).not.toHaveBeenCalled();
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(bindKostnadsfriCampaignInitialChat).not.toHaveBeenCalled();
      expect(buildOrders.accept).not.toHaveBeenCalled();
      expect(createChat).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("asks about the invitation only for a start from the basis, and an ordinary project claims as before", async () => {
      buildFinishes();
      const prepared = await preparedRequest();
      expect(prepared.status).toBe(200);
      await prepared.text();
      expect(isCampaignInvitationProject).toHaveBeenCalledExactlyOnceWith("app_proj_1");
      expect(preparationService.claim).toHaveBeenCalledOnce();

      isCampaignInvitationProject.mockClear();
      preparationService.claim.mockClear();
      buildFinishes("ver_plain");
      const plain = await preparedRequest(OTHER_KEY, { preparation: undefined });
      await plain.text();
      expect(isCampaignInvitationProject).not.toHaveBeenCalled();
      expect(preparationService.claim).not.toHaveBeenCalled();
    });

    it("refuses a guest with 401 and a start without an order key with 400, before any claim", async () => {
      currentUser.mockResolvedValue(null);
      const guest = await preparedRequest();
      expect(guest.status).toBe(401);
      currentUser.mockResolvedValue({ id: "user_1" });
      const unkeyed = await preparedRequest(null);
      expect(unkeyed.status).toBe(400);
      expect(await unkeyed.json()).toMatchObject({ reason: "preparation_requires_build_request_id" });
      expect(preparationService.claim).not.toHaveBeenCalled();
      expect(buildOrders.accept).not.toHaveBeenCalled();
    });

    it.each([
      ["not_found", 404, {}],
      ["not_latest", 409, {}],
      ["unconfirmed_changes", 409, {}],
      ["facts_changed", 409, {}],
      ["already_started", 409, { startedBy: OTHER_KEY }],
    ] as const)("answers a refused claim (%s) with %i and writes no receipt", async (reason, status, extra) => {
      preparationService.claim.mockResolvedValueOnce({ ok: false, reason, ...extra });
      const response = await preparedRequest();
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ reason: `preparation_${reason}`, ...extra });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(buildOrders.accept).not.toHaveBeenCalled();
      expect(createChat).not.toHaveBeenCalled();
    });

    it("refuses a confirmed revision with an empty order text instead of building the request's", async () => {
      preparationService.claim.mockResolvedValueOnce({ ok: true, frozen: { ...frozen, basis: { ...frozen.basis, prompt: " " } } });
      const response = await preparedRequest();
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ reason: "preparation_empty_prompt" });
      expect(buildOrders.accept).not.toHaveBeenCalled();
    });

    // G3, G8, korsfråga 1: the account's cap refuses before admission, so no receipt names the confirmation.
    it("writes no receipt when the start falls before admission, so the revision stays startable", async () => {
      prepareCredits.mockResolvedValueOnce({ ok: false, cost: 10, response: Response.json(
        { code: "unbilled_order_build_block", error: "Byggstopp" }, { status: 403 }) });
      const response = await preparedRequest();
      expect(response.status).toBe(403);
      expect(preparationService.claim).toHaveBeenCalledOnce();
      expect(buildOrders.accept).not.toHaveBeenCalled();
      // The tail's `failBuildRequest(null)` is a no-op: no receipt was written.
      expect(buildOrders.fail).not.toHaveBeenCalledWith(expect.anything());
      expect(createChat).not.toHaveBeenCalled();
    });

    // G1, G2, korsfråga 2: our error before the build marks the receipt failed, which no longer locks.
    it("marks the receipt failed when our own error ends the start before the build", async () => {
      resolveOrchestrationBase.mockRejectedValueOnce(new Error("orchestration unavailable"));
      const response = await preparedRequest();
      expect(response.ok).toBe(false);
      const order = buildOrders.accept.mock.calls[0]![0];
      expect(order).toMatchObject({ key: KEY });
      expect(buildOrders.fail).toHaveBeenCalledWith(order);
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    // §5 prov 3 and 8, korsfråga 5: the same key replays before any claim and builds nothing new.
    it("replays the same order key before the claim", async () => {
      buildOrders.replay.mockResolvedValueOnce(Response.json({ id: "engine_chat_1", reusedBuildRequest: true }));
      const response = await preparedRequest();
      expect(await response.json()).toEqual({ id: "engine_chat_1", reusedBuildRequest: true });
      expect(preparationService.claim).not.toHaveBeenCalled();
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(buildOrders.accept).not.toHaveBeenCalled();
    });

    // L4 PR F: a confirmed revision with a locked sketch and frozen sources.
    describe("with a locked sketch (L4 PR F)", () => {
      const SEEDS = "Förlaga för Hero (@magicui/marquee): export function Marquee() {}";
      const sketchFrozen = {
        ...frozen,
        basis: { ...frozen.basis, sketch: buildSketch([
          { op: "add_part", kind: "section", title: "Hero", slot: "start" },
          { op: "add_route", path: "/priser", title: "Priser" },
          { op: "add_route", path: "/om", title: "Om oss" },
          { op: "add_route", path: "/kontakt", title: "Kontakt" },
          { op: "add_part", kind: "capability", title: "Sök", capabilityId: "site-search" },
          { op: "add_part", kind: "section", title: "Kassa (id: stripe-checkout)", note: "Betalning med Stripe och Klarna." },
        ], "Frisör Malmö") },
        sources: { v: 1 as const, items: [], digest: "f".repeat(64), budgetChars: 42_000 },
      };
      const plan = planSketchBuild(sketchFrozen, { dossierFor: sketchDossierResolver(getAllDossiers()), sourceSeeds: SEEDS })!;
      const briefResult = {
        brief: { projectTitle: "Frisör", pages: [{ name: "Blogg", path: "/blogg" }, { name: "Start", path: "/", sections: [{ type: "hero" }] }] },
        modelUsed: "brief-model", trace: { traceId: "trace-1", promptHash: "hash-1", source: "model" }, interpretationCandidate: undefined,
      };

      beforeEach(() => {
        preparationService.claim.mockResolvedValue({ ok: true, frozen: sketchFrozen });
        readSourceSeeds.mockResolvedValue({ ok: true, seeds: SEEDS });
      });

      // Contract §7 prov 5.
      it("adds its order text and seeds after the orchestration and builds its clicks, pages and pinned file", async () => {
        expect(sketchPlanRejects(plan)).toBe(false);
        shouldRunServerAutoBrief.mockReturnValueOnce(true);
        vi.mocked(tryGenerateServerAutoBrief).mockResolvedValueOnce(briefResult as never);
        buildFinishes();
        const response = await preparedRequest();
        expect(response.status).toBe(200);
        await response.text();

        expect(readSourceSeeds).toHaveBeenCalledExactlyOnceWith(sketchFrozen.sources, expect.any(AbortSignal));
        const input = resolveOrchestrationBase.mock.calls[0]![0] as Record<string, unknown>;
        // Detection and route inputs: the customer's text and the route line, never the order text or the seeds.
        for (const key of ["rawPrompt", "originalCustomerPrompt", "capabilitiesPrompt", "routePlanPrompt",
          "buildSpecPrompt", "contractsPrompt", "scaffoldMatchPrompt"]) {
          expect(input[key]).toContain(plan.routeLine);
          expect(input[key]).not.toContain(plan.orderText);
          expect(input[key]).not.toContain(SEEDS);
        }
        expect(input.prompt).toContain(`${plan.orderText}\n\n${SEEDS}`);
        expect(input.initBuildChoices).toMatchObject({ dossierIds: plan.choices.dossierIds });
        expect(plan.choices.dossierIds).toEqual(["contact-form", "local-site-search"]);
        expect(input.requestedDossierCapabilities).not.toContain("payments");
        expect(input.pageTopics).toEqual(plan.pageTopics);
        expect(plan.pageTopics.map((topic) => topic.path)).toEqual(["/kontakt"]);
        // The brief is asked once, with the sketch's outline first, and its pages are locked to the sketch.
        expect(tryGenerateServerAutoBrief).toHaveBeenCalledOnce();
        const hints = vi.mocked(tryGenerateServerAutoBrief).mock.calls[0]![0].variantHints ?? "";
        expect(hints.startsWith(plan.briefOutline)).toBe(true);
        expect((input.brief as { pages: { path: string }[] }).pages.map((page) => page.path)).toEqual(["/", "/priser", "/om"]);
        expect((input.brief as { pages: { sections?: unknown }[] }).pages[0]!.sections).toEqual([{ type: "hero" }]);
        // The model gets the order text; finalize gets the pinned file and the receipt's expectations.
        expect((createGenerationPipeline.mock.calls[0]![0] as { prompt: string }).prompt).toContain(plan.orderText);
        const finalizeInput = finalizeOrHandleEmptyGeneration.mock.calls[0]![0].finalizeParams;
        expect(finalizeInput.generationInput.sketchBuild).toEqual({
          preparation: plan.preparation, pinnedFiles: plan.pinnedFiles, expect: plan.expect, sourcesDigest: "f".repeat(64),
        });
        expect(plan.pinnedFiles.map((file) => file.path)).toEqual(["lib/site-effects.ts"]);
        expect(preparationService.hold).toHaveBeenCalledExactlyOnceWith(owner, frozen.id, KEY);
      });

      it("charges a sketch's start exactly as a start without one: no function, connection or cost is added", async () => {
        preparationService.claim.mockResolvedValueOnce({ ok: true, frozen });
        buildFinishes();
        const plainStart = await preparedRequest(KEY);
        expect(plainStart.status).toBe(200);
        await plainStart.text();
        const plainOrder = buildOrders.accept.mock.calls[0]![0];
        await vi.waitFor(() => expect(buildOrders.settle).toHaveBeenCalledWith(plainOrder));
        resetChatGenerationLocksForTests();
        const plainCharges = prepareCredits.mock.calls.map((call) => call.slice(1));
        expect(plainCharges.length).toBeGreaterThan(0);

        buildFinishes();
        const sketchStart = await preparedRequest(OTHER_KEY);
        expect(sketchStart.status).toBe(200);
        await sketchStart.text();
        expect(readSourceSeeds).toHaveBeenCalledOnce();
        // The same admissions with the same price context: the sketch, its seeds and its order text cost nothing extra.
        expect(prepareCredits.mock.calls.slice(plainCharges.length).map((call) => call.slice(1))).toEqual(plainCharges);
        const [, , plainAdmission] = buildOrders.accept.mock.calls[0]!;
        const [, , sketchAdmission] = buildOrders.accept.mock.calls[1]!;
        expect(sketchAdmission).toMatchObject({ preparation: (plainAdmission as { preparation: unknown }).preparation });
      });

      it("replays the same order key after a sketch's start: no claim, no new read of the sources, no new charge", async () => {
        buildFinishes();
        const first = await preparedRequest();
        expect(first.status).toBe(200);
        await first.text();
        buildOrders.replay.mockResolvedValueOnce(Response.json({ id: "engine_chat_1", reusedBuildRequest: true }));
        const charges = prepareCredits.mock.calls.length;
        expect(charges).toBeGreaterThan(0);
        const again = await preparedRequest();
        expect(await again.json()).toEqual({ id: "engine_chat_1", reusedBuildRequest: true });
        expect(preparationService.claim).toHaveBeenCalledOnce();
        expect(readSourceSeeds).toHaveBeenCalledOnce();
        expect(prepareCredits).toHaveBeenCalledTimes(charges);
        expect(buildOrders.accept).toHaveBeenCalledOnce();
        expect(createGenerationPipeline).toHaveBeenCalledOnce();
      });

      it.each([
        ["sources_changed", 409, { items: ["@magicui/marquee"], revision: 2 }],
        ["sources_unreadable", 503, { items: ["@magicui/marquee"] }],
      ] as const)("answers %s with %i before any charge or receipt", async (reason, status, body) => {
        readSourceSeeds.mockResolvedValueOnce({ ok: false, reason, items: ["@magicui/marquee"] });
        const response = await preparedRequest();
        expect(response.status).toBe(status);
        expect(await response.json()).toMatchObject({ reason: `preparation_${reason}`, ...body });
        expect(prepareCredits).not.toHaveBeenCalled();
        expect(buildOrders.accept).not.toHaveBeenCalled();
        expect(createChat).not.toHaveBeenCalled();
      });

      it("treats a source read that throws as our failure: 503, nothing charged", async () => {
        readSourceSeeds.mockRejectedValueOnce(new Error("aborted"));
        const response = await preparedRequest();
        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ reason: "preparation_sources_unreadable" });
        expect(prepareCredits).not.toHaveBeenCalled();
        expect(buildOrders.accept).not.toHaveBeenCalled();
      });

      it("refuses a sketch whose plan rejects with 409 and the customer's texts, before any charge", async () => {
        const rejecting = { ...sketchFrozen, basis: { ...sketchFrozen.basis, sketch: buildSketch([
          { op: "add_part", kind: "capability", title: "Bokningsförfrågan", capabilityId: "booking-request" },
        ], "Frisör Malmö") } };
        preparationService.claim.mockResolvedValueOnce({ ok: true, frozen: rejecting });
        const response = await preparedRequest();
        expect(response.status).toBe(409);
        const body = await response.json() as { reason: string; items: string[] };
        expect(body.reason).toBe("preparation_sketch_rejected");
        expect(body.items.length).toBeGreaterThan(0);
        expect(prepareCredits).not.toHaveBeenCalled();
        expect(buildOrders.accept).not.toHaveBeenCalled();
      });

      // R1 (G7): the customer confirmed again between this start's claim and its receipt.
      it("fails its own receipt and builds nothing when the confirmation moved before admission", async () => {
        preparationService.hold.mockResolvedValueOnce(false);
        const response = await preparedRequest();
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ reason: "preparation_not_latest" });
        const order = buildOrders.accept.mock.calls[0]![0];
        expect(order).toMatchObject({ key: KEY });
        expect(buildOrders.fail).toHaveBeenCalledWith(order);
        expect(createChat).not.toHaveBeenCalled();
        expect(createGenerationPipeline).not.toHaveBeenCalled();
      });
    });

    // §5 prov 10: an ordinary start never consults the build basis and its receipt names none.
    it("leaves an ordinary start without meta.preparation as it was", async () => {
      buildFinishes();
      const response = await POST(new Request("https://example.com/api/engine/chats/stream", {
        method: "POST", headers: { "Content-Type": "application/json", "x-build-request-id": KEY },
        body: JSON.stringify({ message: "Bygg en sajt för mitt kafé" }),
      }));
      expect(response.status).toBe(200);
      await response.text();
      expect(preparationService.claim).not.toHaveBeenCalled();
      expect(preparationService.otherLive).not.toHaveBeenCalled();
      expect(buildOrders.accept.mock.calls[0]![2]).not.toHaveProperty("preparation");
      expect(readGuidedChatStart).toHaveBeenCalled();
      expect(resolveOrchestrationBase.mock.calls[0]![0]).not.toHaveProperty("confirmedChoicesOnly");
    });
  });

  it("starts one guided generation and settles one version across two tabs and a later retry", async () => {
    const order = { id: "guided_order", userId: "user_1", projectId: "app_proj_1", chatId: null as string | null };
    readGuidedChatStart.mockImplementation(async () => ({ ...order }));
    createGuidedOrderChat.mockImplementation(async (_order, _message, _tx, insertChat) => {
      const chat = await insertChat();
      order.chatId = chat.id;
      return { status: "created", chat };
    });
    createGenerationPipeline.mockReturnValue(buildPipelineStream([
      { event: "content", data: { text: "<main>Kafé</main>" } },
      { event: "done", data: { promptTokens: 1, completionTokens: 1 } },
    ]));
    finalizeOrHandleEmptyGeneration.mockResolvedValue({
      version: { id: "ver_guided" }, messageId: "first", previewUrl: null,
      preflight: { previewBlocked: false, verificationBlocked: false, previewBlockingReason: null },
      contentForVersion: "<main>Kafé</main>", rejectedShrinks: [], rejectedStructural: [], crossFileStubs: [],
    });
    const send = () => POST(new Request("http://localhost/api/engine/chats/stream", {
      method: "POST", body: JSON.stringify({ message: "Bygg ett kafé" }),
    }));
    const responses = await Promise.all([send(), send()]);
    const first = responses.find((res) => res.headers.get("content-type")?.includes("text/event-stream"));
    expect(first?.status).toBe(200);
    await first!.text();
    const duplicate = responses.find((res) => res !== first)!;
    expect([200, 409]).toContain(duplicate.status);
    if (duplicate.ok) expect(await duplicate.json()).toMatchObject({ id: "engine_chat_1", reusedGuidedChat: true });
    const admissions = prepareCredits.mock.calls.length;
    expect(await (await send()).json()).toEqual({ id: "engine_chat_1", reusedGuidedChat: true });
    expect(prepareCredits).toHaveBeenCalledTimes(admissions);
    expect(createChat).toHaveBeenCalledTimes(1);
    expect(createGenerationPipeline).toHaveBeenCalledTimes(1);
    expect(establishGenerationBilling).toHaveBeenCalledTimes(1);
    expect(settleGenerationBilling).toHaveBeenCalledTimes(1);
  });

  it("delivers one version on the bound chat when two tabs retry a lost commit acknowledgement", async () => {
    const order = {
      id: "guided_order", userId: "user_1", projectId: "app_proj_1", chatId: null as string | null,
      pendingMessage: null as string | null, resumeOptions: undefined as Record<string, unknown> | undefined,
    };
    readGuidedChatStart.mockImplementation(async () => ({ ...order }));
    createGuidedOrderChat.mockImplementation(async (_order, message, _tx, insertChat, options) => {
      if (order.chatId) return { status: "existing", chatId: order.chatId, pendingMessage: order.pendingMessage };
      order.chatId = (await insertChat()).id;
      order.pendingMessage = message;
      order.resumeOptions = options;
      throw new Error("Missing commit acknowledgement");
    });
    createGenerationPipeline.mockReturnValue(buildPipelineStream([
      { event: "content", data: { text: "<main>Kafé</main>" } },
      { event: "done", data: { promptTokens: 1, completionTokens: 1 } },
    ]));
    finalizeOrHandleEmptyGeneration.mockImplementationOnce(async () => {
      order.pendingMessage = null;
      return {
        version: { id: "ver_recovered" }, messageId: "reply", previewUrl: null,
        preflight: { previewBlocked: false, verificationBlocked: false, previewBlockingReason: null },
        contentForVersion: "<main>Kafé</main>", rejectedShrinks: [], rejectedStructural: [], crossFileStubs: [],
      };
    });
    const send = (message: string, thinking: boolean) => POST(new Request("http://localhost/api/engine/chats/stream", {
      method: "POST", body: JSON.stringify({ message, thinking }),
    }));
    expect((await send("Bygg ett kafé", false)).status).toBe(500);
    expect(createGenerationPipeline).not.toHaveBeenCalled();
    const priorAdmissions = prepareCredits.mock.calls.length;
    const retries = await Promise.all([send("Ändrad text", true), send("Ändrad text", true)]);
    const response = retries.find((res) => res.headers.get("content-type")?.includes("text/event-stream"));
    expect(response?.status).toBe(200);
    const events = await readSseEvents(response!);
    expect(events.find((event) => event.event === "done")?.data).toMatchObject({
      chatId: "engine_chat_1", versionId: "ver_recovered",
    });
    expect([200, 409]).toContain(retries.find((res) => res !== response)!.status);
    const retryAdmissions = prepareCredits.mock.calls.slice(priorAdmissions);
    expect(retryAdmissions.length).toBeGreaterThan(0);
    for (const [, , context] of retryAdmissions) expect(context.thinking).toBe(false);
    expect(await (await send("Igen", true)).json()).toEqual({ id: "engine_chat_1", reusedGuidedChat: true });
    expect(createChat).toHaveBeenCalledTimes(1);
    expect(addMessage).not.toHaveBeenCalled();
    expect(createGenerationPipeline).toHaveBeenCalledTimes(1);
    expect(finalizeOrHandleEmptyGeneration).toHaveBeenCalledWith(expect.objectContaining({
      finalizeParams: expect.objectContaining({ chatId: "engine_chat_1", originalPrompt: "Bygg ett kafé" }),
    }));
    expect(establishGenerationBilling).toHaveBeenCalledTimes(1);
    expect(settleGenerationBilling).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      chatId: "engine_chat_1", versionId: "ver_recovered",
    }));
  });

  it("denies an unowned guided order before admission or writes", async () => {
    const { GuidedChatStartError } = await import("@/lib/db/services/guided-chat-start");
    readGuidedChatStart.mockRejectedValueOnce(new GuidedChatStartError(404));
    const res = await POST(new Request("http://localhost/api/engine/chats/stream", {
      method: "POST", body: JSON.stringify({ message: "Bygg ett kafé" }),
    }));
    expect(res.status).toBe(404);
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(createChat).not.toHaveBeenCalled();
    expect(settleGenerationBilling).not.toHaveBeenCalled();
  });

  it("passes the client's separate brief receipt through the real create handler to version billing", async () => {
    const parse = createChatSchemaSafeParse.getMockImplementation()!;
    createChatSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => {
      const parsed = parse(body);
      parsed.data.meta.brief = { projectTitle: "Testfika", usageClaimKey: "brief-claim-1" };
      return parsed;
    });
    createGenerationPipeline.mockReturnValue(buildPipelineStream([
      { event: "content", data: { text: "<main>Testfika</main>" } },
      { event: "done", data: { promptTokens: 11, completionTokens: 22 } },
    ]));
    finalizeOrHandleEmptyGeneration.mockResolvedValue({
      version: { id: "ver_brief" }, messageId: "msg_brief", previewUrl: null,
      preflight: { previewBlocked: false, verificationBlocked: false, previewBlockingReason: null },
      contentForVersion: "<main>Testfika</main>", rejectedShrinks: [], rejectedStructural: [], crossFileStubs: [],
    });
    const response = await POST(new Request("https://example.com/api/engine/chats/stream", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: "Testfika" }),
    }));
    expect(response.status).toBe(200);
    const events = await readSseEvents(response);
    expect(createChatSchemaSafeParse.mock.results[0]?.value.data.meta.brief).toMatchObject({ usageClaimKey: "brief-claim-1" });
    const versionId = events.find(event => event.event === "done")?.data?.versionId;
    expect(versionId).toBeTruthy();
    expect(establishGenerationBilling).toHaveBeenCalledWith(expect.objectContaining({ versionId, claimKey: "claim_stream_1", claimKeys: ["brief-claim-1"] }));
    expect(reattributeGenerationBillingUsage).toHaveBeenCalledWith({ chatId: "engine_chat_1", versionId, claimKeys: ["claim_stream_1", "brief-claim-1"] });
    expect(reattributeGenerationBillingUsage.mock.invocationCallOrder[0]).toBeLessThan(settleGenerationBilling.mock.invocationCallOrder[0]!);
  });

  it("threads named section capabilities through the init orchestration input", async () => {
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Sections</main>" } },
        { event: "done", data: {} },
      ]),
    );
    finalizeOrHandleEmptyGeneration.mockResolvedValue({
      version: { id: "ver_sections" },
      messageId: "msg_sections",
      previewUrl: null,
      preflight: {
        previewBlocked: false,
        verificationBlocked: false,
        previewBlockingReason: null,
      },
      contentForVersion: "<main>Sections</main>",
      rejectedShrinks: [],
      rejectedStructural: [],
      crossFileStubs: [],
    });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // Taxonomy 2026-07-22: the former section cues (kundloggor/
          // nyckeltal) are freehand content now; site-search + map-display
          // are the dossier-backed capabilities a simple prompt can name.
          message: "Gör en enkel hemsida med en sökfunktion och en karta som visar hitta hit.",
        }),
      }),
    );

    expect(response.status).toBe(200);
    const orchestrationInput = resolveOrchestrationBase.mock.calls[0]?.[0] as {
      requestedDossierCapabilities?: string[];
      requestedCapabilityTiers?: Record<string, string>;
      embeddingScaffoldMatch?: boolean;
    };
    expect(orchestrationInput.requestedDossierCapabilities).toEqual(
      expect.arrayContaining(["site-search", "map-display"]),
    );
    expect(orchestrationInput.requestedCapabilityTiers).toMatchObject({
      "site-search": "specific",
      "map-display": "specific",
    });
    // B8: init never disables embedding scaffold matching any more. Absent
    // means the orchestration default (true) applies; `false` would mean a
    // fast lane came back.
    expect(orchestrationInput.embeddingScaffoldMatch ?? true).toBe(true);
  });

  it("rejects a second chat for the account before brief, provider, or prewarm work", async () => {
    expect(await acquireUserGenerationLock("user_1")).toMatchObject({ status: "acquired" });
    const response = await POST(new Request("https://example.com/api/engine/chats/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Build another site" }),
    }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "generation_in_progress" });
    expect(createChat).not.toHaveBeenCalled();
    expect(tryGenerateServerAutoBrief).not.toHaveBeenCalled();
    expect(createGenerationPipeline).not.toHaveBeenCalled();
    expect(prewarmPreviewSession).not.toHaveBeenCalled();
  });

  it("does NOT prewarm when create credits are rejected", async () => {
    prepareCredits.mockResolvedValueOnce({
      ok: false,
      cost: 10,
      response: new Response(JSON.stringify({ error: "insufficient_credits" }), {
        status: 402,
        headers: { "content-type": "application/json" },
      }),
    });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Build a simple site" }),
      }),
    );

    expect(response.status).toBe(402);
    expect(createChat).not.toHaveBeenCalled();
    expect(prewarmPreviewSession).not.toHaveBeenCalled();
  });

  // H25: byggaren öppnar köpvägen på ett kreditavslag, utom i ett
  // kampanjprojekt. Planläget räknas inte mot kampanjen, så grinden får
  // projektet enbart för uppgiften i avslaget, aldrig för själva prövningen.
  it("asks the gate to mark a plan-mode refusal in a campaign project without evaluating the campaign", async () => {
    const refusal = { insufficientCredits: true, campaignProject: true, error: "Du behöver minst 10 credits." };
    prepareCredits.mockResolvedValueOnce({
      ok: false,
      cost: 10,
      response: new Response(JSON.stringify(refusal), {
        status: 402,
        headers: { "content-type": "application/json" },
      }),
    });
    createChatSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        projectId: null,
        system: "",
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        chatPrivacy: "private",
        designSystemId: null,
        meta: { appProjectId: "app_proj_1", planMode: true },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Planera en ny marknadssajt." }),
      }),
    );

    expect(response.status).toBe(402);
    expect(await response.json()).toEqual(refusal);
    expect(createChat).not.toHaveBeenCalled();
    expect(prepareCredits).toHaveBeenCalledWith(
      expect.anything(),
      "prompt.create",
      expect.anything(),
      expect.objectContaining({
        allowFreeGeneration: false,
        fixedPriceOnly: true,
        campaignProjectId: null,
        campaignRefusalProjectId: "app_proj_1",
      }),
    );
    // The plan dialog is never held back by the account's build block (K03, #2237).
    expect(vi.mocked(prepareGenerationCredits).mock.calls.at(-1)?.[4]).toEqual({ qualityGateBuildBlock: false, ourCostBuildBlock: false });
  });

  it("sends no refusal project to the gate for an ordinary build", async () => {
    prepareCredits.mockResolvedValueOnce({
      ok: false,
      cost: 10,
      response: new Response(JSON.stringify({ error: "insufficient_credits" }), {
        status: 402,
        headers: { "content-type": "application/json" },
      }),
    });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Build a simple site" }),
      }),
    );

    expect(response.status).toBe(402);
    const options = prepareCredits.mock.calls.at(-1)?.[3] as Record<string, unknown>;
    expect(options).toMatchObject({ allowFreeGeneration: true, fixedPriceOnly: false });
    expect(options.campaignProjectId).toEqual(expect.any(String));
    expect(options.campaignRefusalProjectId ?? null).toBeNull();
    // A new build start waits out the account's build block.
    expect(vi.mocked(prepareGenerationCredits).mock.calls.at(-1)?.[4]).toEqual({ qualityGateBuildBlock: true, ourCostBuildBlock: true });
  });

  // Leverans 4 §4 (PR I): Alina's order over a cap is refused whole, never cut, also in a new chat.
  describe("Alina's order over a cap", () => {
    const blocks = (count: number) => Array.from({ length: count }, (_, index) => `@shadcn/block-${index + 1}`);
    const send = (components: string[]) => {
      createChatSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
        success: true,
        data: {
          message: String(body.message), attachments: [], projectId: null, system: "", modelId: "test-model-id",
          thinking: true, imageGenerations: true, chatPrivacy: "private", designSystemId: null,
          meta: { appProjectId: "app_proj_1", buildOrder: {
            originalCustomerPrompt: "Lägg in blocken", agentCustomerTurnId: "turn_1", agentActionId: "action_1",
            references: { components },
          } },
        },
      }));
      return POST(new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-build-request-id": "11111111-1111-4111-8111-111111111111" },
        body: JSON.stringify({ message: "Bygg med blocken" }),
      }));
    };

    it("answers 422 agent_order_capacity before the project, claim, chat and credits", async () => {
      const response = await send(blocks(3));
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({
        error: "agent_order_capacity",
        message: "Beställningen är större än ett snabbt bygge tar. Lägg delarna i skissen och be kunden bekräfta.",
        overflow: { components: 3 },
      });
      expect(buildOrders.replay).not.toHaveBeenCalled();
      expect(buildOrders.accept).not.toHaveBeenCalled();
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(createChat).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("lets an order at the cap through to the credit gate", async () => {
      prepareCredits.mockResolvedValueOnce({
        ok: false, cost: 10,
        response: new Response(JSON.stringify({ error: "insufficient_credits" }), { status: 402, headers: { "content-type": "application/json" } }),
      });
      const response = await send(blocks(2));
      expect(response.status).toBe(402);
      expect(prepareCredits).toHaveBeenCalledOnce();
      expect(createChat).not.toHaveBeenCalled();
    });
  });

  // Fynd 1 on #2237: the first build's tie to the account's cap (F07 step 5),
  // like the follow-up's `countsTowardCap`. An order that ends without a
  // version at cost 0 reaches the recorder made for this chat and order.
  it("counts a first build that ends without a version toward the account's cap", async () => {
    currentUser.mockResolvedValue({ id: "user_1" });
    try {
      createGenerationPipeline.mockReturnValueOnce(buildPipelineStream([
        { event: "content", data: { text: "Jag skulle bygga en sida åt dig." } },
        { event: "done", data: {} },
      ]));
      finalizeOrHandleEmptyGeneration.mockImplementationOnce(async ({ emptyGenerationReason, handleEmptyGeneration }: {
        emptyGenerationReason: string;
        handleEmptyGeneration: (reason: string, error: { chatId: string; scaffoldId: string | null }) => Promise<void>;
      }) => {
        await handleEmptyGeneration(emptyGenerationReason, { chatId: "engine_chat_1", scaffoldId: null });
        return null;
      });

      const response = await POST(new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-build-request-id": "44444444-4444-4444-8444-444444444444" },
        body: JSON.stringify({ message: "Bygg en sajt för mitt kafé" }),
      }));
      expect(response.status).toBe(200);
      const done = (await readSseEvents(response)).find((event) => event.event === "done");
      expect(done?.data).toMatchObject({ chatId: "engine_chat_1", versionId: null, awaitingInput: false });

      const accepted = buildOrders.accept.mock.calls.at(-1)?.[0];
      expect(accepted?.id).toEqual(expect.any(String));
      expect(createUnbilledOrderRecorder).toHaveBeenCalledOnce();
      expect(createUnbilledOrderRecorder.mock.calls[0]?.[1]).toEqual({
        counts: true,
        chatId: "engine_chat_1",
        projectId: "app_proj_1",
        buildRequestId: accepted?.id,
      });
      expect(unbilledRecorder).toHaveBeenCalledExactlyOnceWith((done?.data as { reason?: string }).reason, "counted");
    } finally {
      currentUser.mockReset().mockResolvedValue(null);
    }
  });

  it("does NOT prewarm a create/init plan-mode request", async () => {
    computePlanModePlannerPrompts.mockReturnValueOnce({
      planPreamble: "PLAN",
      planSystemPrompt: "PLAN SYSTEM",
    });
    resolvePlanModePlannerSettings.mockReturnValueOnce({
      modelId: "test-planner-model",
      thinking: true,
      reasoningEffort: "medium",
    });
    createOwnEnginePlanModeResponse.mockReturnValueOnce(
      new Response("event: done\ndata: {}\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      }),
    );
    createChatSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        projectId: null,
        system: "",
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        chatPrivacy: "private",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          planMode: true,
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Planera en ny marknadssajt." }),
      }),
    );

    expect(response.status).toBe(200);
    expect(prepareGenerationContext).toHaveBeenCalled();
    expect(createGenerationPipeline).not.toHaveBeenCalled();
    expect(prewarmPreviewSession).not.toHaveBeenCalled();

    const planResponseParams = createOwnEnginePlanModeResponse.mock.calls[0]?.[0] as {
      commitCredits: () => Promise<void>;
      commitCreditsPosition: string;
    };
    expect(planResponseParams.commitCreditsPosition).toBe("before-done");
    await planResponseParams.commitCredits();
    expect(commitCredits).toHaveBeenCalledOnce();
    expect(commitCredits).toHaveBeenCalledWith({ rejectIfNegative: true });
    // Planläget drar bara det fasta priset, så grinden kräver inte byggets startkrav (H03).
    expect(prepareCredits).toHaveBeenCalledWith(
      expect.anything(),
      "prompt.create",
      expect.anything(),
      expect.objectContaining({ allowFreeGeneration: false, fixedPriceOnly: true }),
    );

    expect(createPromptLog).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "plan_mode_turn_entry",
        chatId: expect.any(String),
      }),
    );
    const persist = (
      createOwnEnginePlanModeResponse.mock.calls[0]?.[0] as {
        persistAssistantSummary: (
          planData: Record<string, unknown>,
          hasBlockers: boolean,
          context: {
            hasPlanArtifact: boolean;
            accumulatedContent: string;
            upstreamErrorMessage: string | null;
          },
        ) => Promise<void>;
      }
    ).persistAssistantSummary;
    await persist(
      { goal: "Bygg", pages: [{ path: "/", name: "Start", intent: "sälja" }] },
      false,
      {
        hasPlanArtifact: true,
        accumulatedContent: "",
        upstreamErrorMessage: null,
      },
    );
    expect(createPromptLog).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "plan_mode_turn_exit",
        meta: expect.objectContaining({
          outcome: "plan_persisted",
          hasPlanArtifact: true,
        }),
      }),
    );
  });

  it("writes plan_mode_turn_exit when the init planner throws", async () => {
    computePlanModePlannerPrompts.mockReturnValueOnce({
      planPreamble: "PLAN",
      planSystemPrompt: "PLAN SYSTEM",
    });
    resolvePlanModePlannerSettings.mockReturnValueOnce({
      modelId: "test-planner-model",
      thinking: true,
      reasoningEffort: "medium",
    });
    createPlanModePipelineStream.mockImplementationOnce(() => {
      throw new Error("planner boom");
    });
    createChatSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        projectId: null,
        system: "",
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        chatPrivacy: "private",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          planMode: true,
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Planera en ny marknadssajt." }),
      }),
    );

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(createPromptLog).toHaveBeenCalledWith(
      expect.objectContaining({ event: "plan_mode_turn_entry" }),
    );
    expect(createPromptLog).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "plan_mode_turn_exit",
        meta: expect.objectContaining({
          upstreamError: "planner boom",
        }),
      }),
    );
  });

  it("traces init plan-mode with the resolved project id when only projectId is sent", async () => {
    computePlanModePlannerPrompts.mockReturnValueOnce({
      planPreamble: "PLAN",
      planSystemPrompt: "PLAN SYSTEM",
    });
    resolvePlanModePlannerSettings.mockReturnValueOnce({
      modelId: "test-planner-model",
      thinking: true,
      reasoningEffort: "medium",
    });
    createOwnEnginePlanModeResponse.mockReturnValueOnce(
      new Response("event: done\ndata: {}\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      }),
    );
    createChatSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        projectId: "proj_fallback_1",
        system: "",
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        chatPrivacy: "private",
        designSystemId: null,
        meta: {
          planMode: true,
        },
      },
    }));
    resolveAppProjectIdForRequest.mockResolvedValue("proj_resolved_1");

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Planera en ny marknadssajt.",
          projectId: "proj_fallback_1",
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(createPromptLog).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "plan_mode_turn_entry",
        appProjectId: "proj_resolved_1",
      }),
    );

    const persist = (
      createOwnEnginePlanModeResponse.mock.calls[0]?.[0] as {
        persistAssistantSummary: (
          planData: Record<string, unknown>,
          hasBlockers: boolean,
          context: {
            hasPlanArtifact: boolean;
            accumulatedContent: string;
            upstreamErrorMessage: string | null;
          },
        ) => Promise<void>;
      }
    ).persistAssistantSummary;
    await persist(
      { goal: "Bygg", pages: [{ path: "/", name: "Start", intent: "sälja" }] },
      false,
      {
        hasPlanArtifact: true,
        accumulatedContent: "",
        upstreamErrorMessage: null,
      },
    );
    expect(createPromptLog).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "plan_mode_turn_exit",
        appProjectId: "proj_resolved_1",
      }),
    );
  });

  it("pins the scaffold on the chat when the create/init round actually generates", async () => {
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Pinned scaffold</main>" } },
        { event: "done", data: {} },
      ]),
    );
    finalizeOrHandleEmptyGeneration.mockResolvedValue({
      version: { id: "ver_pin" },
      messageId: "msg_pin",
      previewUrl: null,
      preflight: {
        previewBlocked: false,
        verificationBlocked: false,
        previewBlockingReason: null,
      },
      contentForVersion: "<main>Pinned scaffold</main>",
      rejectedShrinks: [],
      rejectedStructural: [],
      crossFileStubs: [],
    });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Bygg en enkel landningssida." }),
      }),
    );

    expect(response.status).toBe(200);
    expect(createChat).toHaveBeenCalledWith(
      "app_proj_1",
      "gpt-5.4",
      "SYSTEM",
      "scaffold_1",
      expect.objectContaining({ id: expect.stringMatching(/^[0-9a-f-]{36}$/i) }),
    );
    // SM-133: chatten skrivs genom takkontrollens transaktion.
    expect(createChat.mock.calls[0]?.[4]).toMatchObject({ database: "project-cap-tx" });
  });

  it("returns 503 and does not insert a chat row when the init lock is unavailable", async () => {
    getRedis.mockReturnValue({
      set: vi.fn().mockRejectedValue(new Error("redis down")),
    });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Build a simple site" }),
      }),
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "generation_lock_unavailable",
      reason: "generation_lock_unavailable",
      message: expect.any(String),
    });
    expect(createChat).not.toHaveBeenCalled();
    expect(addMessage).not.toHaveBeenCalled();
  });

  it("nekar första bygget över projekttaket innan krediter, brief och chatt (SM-133)", async () => {
    projectCapState.early = { allowed: false, reason: "Du har nått maxgränsen för gratiskonton (8 projekt). Ta bort ett projekt eller uppgradera för att bygga fler.", limit: 8, current: 8 };

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Bygg en enkel landningssida." }),
      }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ success: false, error: "Du har nått maxgränsen för gratiskonton (8 projekt). Ta bort ett projekt eller uppgradera för att bygga fler.", limitReached: true, current: 8, limit: 8 });
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(createChat).not.toHaveBeenCalled();
  });

  it("nekar i den låsta kontrollen när en annan flik hann först (SM-133)", async () => {
    projectCapState.locked = { allowed: false, reason: "Du har nått maxgränsen för gratiskonton (8 projekt). Ta bort ett projekt eller uppgradera för att bygga fler.", limit: 8, current: 8 };

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Bygg en enkel landningssida." }),
      }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ success: false, error: "Du har nått maxgränsen för gratiskonton (8 projekt). Ta bort ett projekt eller uppgradera för att bygga fler.", limitReached: true, current: 8, limit: 8 });
    expect(createChat).not.toHaveBeenCalled();
    expect(addMessage).not.toHaveBeenCalled();
    expect(createGenerationPipeline).not.toHaveBeenCalled();
    expect(commitCredits).not.toHaveBeenCalled();
  });

  it("does not insert a plan-mode chat row when the init lock is unavailable", async () => {
    getRedis.mockReturnValue({
      set: vi.fn().mockRejectedValue(new Error("redis down")),
    });
    computePlanModePlannerPrompts.mockReturnValueOnce({
      planPreamble: "PLAN",
      planSystemPrompt: "PLAN SYSTEM",
    });
    resolvePlanModePlannerSettings.mockReturnValueOnce({
      modelId: "test-planner-model",
      thinking: true,
      reasoningEffort: "medium",
    });
    createPlanModePipelineStream.mockReturnValueOnce(
      new ReadableStream({
        start(controller) {
          controller.close();
        },
      }),
    );
    createChatSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        projectId: null,
        system: "",
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        chatPrivacy: "private",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          planMode: true,
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Planera en ny marknadssajt." }),
      }),
    );

    expect(response.status).toBe(503);
    expect(createChat).not.toHaveBeenCalled();
  });

  it("returns awaiting-input done output for tool-only empty generations", async () => {
    prepareCredits.mockResolvedValue({
      ok: true,
      user: { id: "user_1" },
      isTest: false,
      campaignBenefit: { entitlementId: "campaign_1", phase: "initial" },
      campaignProject: true,
      commit: commitCredits,
    });
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        {
          event: "tool-call",
          data: {
            toolName: "suggestIntegration",
            args: {
              provider: "supabase",
              name: "Supabase",
              envVars: ["SUPABASE_URL"],
              reason: "Need database credentials",
            },
          },
        },
        {
          event: "done",
          data: {},
        },
      ]),
    );
    finalizeOrHandleEmptyGeneration.mockImplementation(
      async ({
        emptyGenerationReason,
        handleEmptyGeneration,
      }: {
        emptyGenerationReason: string;
        handleEmptyGeneration: (
          reason: string,
          error: { chatId: string; scaffoldId: string | null },
        ) => Promise<void>;
      }) => {
        await handleEmptyGeneration(emptyGenerationReason, {
          chatId: "engine_chat_1",
          scaffoldId: null,
        });
        return null;
      },
    );

    const response = await POST(
      new Request("https://example.com/api/engine/chats/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Build a site with Supabase auth" }),
      }),
    );

    expect(response.status).toBe(200);

    const events = await readSseEvents(response);
    const integrationEvent = events.find((event) => event.event === "integration");
    const doneEvent = events.find((event) => event.event === "done");

    expect(integrationEvent).toBeUndefined();
    expect(doneEvent?.data).toMatchObject({
      chatId: "engine_chat_1",
      versionId: null,
      messageId: null,
      previewUrl: null,
      awaitingInput: true,
      reason: "tool_only_empty_generation",
      toolCalls: ["suggestIntegration"],
    });
    expect(String((doneEvent?.data as Record<string, unknown>)?.awaitingInputPrompt)).toContain(
      "Integrationer signalerades",
    );
    expect(bindKostnadsfriCampaignInitialChat).toHaveBeenCalledWith({
      entitlementId: "campaign_1",
      projectId: "app_proj_1",
      userId: "user_1",
      chatId: "engine_chat_1",
    });
  });
});
