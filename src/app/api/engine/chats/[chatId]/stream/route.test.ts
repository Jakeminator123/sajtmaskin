import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildRequest } from "@/lib/db/services/build-request";
const buildOrders = vi.hoisted(() => ({
  replay: vi.fn(async (_order: BuildRequest | null) => null as Response | null),
  accept: vi.fn(async (_order: BuildRequest | null, _chatId?: string) => null as Response | null),
  fail: vi.fn(async () => {}),
  complete: vi.fn(async (_order: BuildRequest | null) => {}),
  settle: vi.fn(async (_order: BuildRequest | null) => {}),
  stopRequested: vi.fn(async (_order: BuildRequest) => false),
}));
vi.mock("@/lib/db/services/build-request", async (original) => ({
  ...await original<typeof import("@/lib/db/services/build-request")>(),
  replayBuildRequest: buildOrders.replay, acceptBuildRequest: buildOrders.accept, failBuildRequest: buildOrders.fail,
  completeBuildRequest: buildOrders.complete, settleBuildRequest: buildOrders.settle,
  readBuildStopRequested: buildOrders.stopRequested,
}));
import type { AgentBuildOrder } from "@/lib/openclaw/agent-build-order";
import type { PostBuildRepairExecution } from "@/lib/openclaw/post-build-repair";
import { registryAdviceContentDigest, signRegistryAdviceReceipt } from "@/lib/openclaw/registry-advice-receipt.server";
import type { AcceptedRegistryChoice } from "@/lib/openclaw/registry-choice";
import { readRegistryInstallation } from "@/lib/sajtmaskin-registry/installation";
import legacyMenu from "@/lib/sajtmaskin-registry/fixtures/legacy-menu-e31b625.json";
import { prepareRegistrySection } from "@/lib/sajtmaskin-registry/customer-section";
import { resolveAcceptedRegistryBlock, type AcceptedRegistryBlock } from "@/lib/openclaw/registry-choice.server";
import { verifyAcceptedRegistrySource } from "@/lib/gen/orchestrate/source-receipt";
import type { CodeFile } from "@/lib/gen/parser";
import { CAMPAIGN_DRAFT_REFERENCE_PURPOSE } from "@/lib/gen/request-metadata";

const delegatedPost = vi.hoisted(() => vi.fn());

const { readPostBuildRepairEvidence } = vi.hoisted(() => ({ readPostBuildRepairEvidence: vi.fn() }));
const readStoredVersionDesignPlan = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/chat-repository/versions", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/db/chat-repository/versions")>(),
  readStoredVersionDesignPlan,
}));
vi.mock("@/lib/openclaw/post-build-repair.server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/openclaw/post-build-repair.server")>(),
  readPostBuildRepairEvidence,
}));

vi.mock("@/lib/api/engine/chats/chat-message-stream-post", () => ({
  POST: delegatedPost,
  handleMessageStreamRequest: vi.fn(),
}));

// --- v0-side mocks (migrated) so the real chat-message-stream-post can run
// when `delegatedPost.mockImplementation(realImpl)` is wired up below. ---
const sendMessageSchemaSafeParse = vi.hoisted(() => vi.fn());
const getEngineChatByIdForRequest = vi.hoisted(() => vi.fn());
const getAppProjectByIdForRequest = vi.hoisted(() => vi.fn(async (): Promise<{ id: string } | null> => null));
const getGuidedChoicesForFirstChat = vi.hoisted(() => vi.fn());
const getVersionHeroChoice = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/version-hero-orders", () => ({ getConfirmedHeroSource: getVersionHeroChoice }));
vi.mock("@/lib/db/services/guided-chat-order", () => ({ getGuidedChoicesForFirstChat }));
const kostnadsfriQuickTierLocked = vi.hoisted(() => vi.fn(async () => false));
vi.mock("@/lib/db/services/kostnadsfri-campaign", () => ({ kostnadsfriQuickTierLocked }));
const runCampaignFirstBuildPhase = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<unknown> => null));
vi.mock("@/lib/api/engine/chats/chat-message-stream/campaign-first-build-phase", () => ({
  runCampaignFirstBuildPhase,
}));
// Alina's start: the admission and the turn's transaction. By default the turn
// is written on the transaction it is handed (`turnTx`).
const quickStart = vi.hoisted(() => {
  const turnTx = { name: "TURN_TX" };
  return {
    turnTx,
    admit: vi.fn(async (..._args: unknown[]): Promise<string> => "open"),
    addTurn: vi.fn(async (input: { addTurn: (tx: unknown) => Promise<unknown> }): Promise<string> => {
      await input.addTurn(turnTx);
      return "added";
    }),
    // The register address the server gave Alina for this chat (B9 guard).
    registerAddress: vi.fn(async (..._args: unknown[]): Promise<{ street: string; postalCode: string; city: string } | null> => null),
  };
});
vi.mock("@/lib/db/services/kostnadsfri-quick-start", () => ({
  admitQuickStartTurn: quickStart.admit,
  addFirstBuildTurn: quickStart.addTurn,
  readCampaignRegisterAddress: quickStart.registerAddress,
}));
// Företagsuppgifter (`meta.business`) as the server reads them.
const businessFacts = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<unknown> => null));
// The guard's own read, which throws on a DB error (`readBusinessFactsForProject`).
const confirmedRead = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<unknown> => null));
vi.mock("@/lib/projects/business-facts-loader", () => ({
  loadBusinessFactsForProject: businessFacts,
  readBusinessFactsForProject: confirmedRead,
}));
const getChatByV0ChatIdForRequest = vi.hoisted(() => vi.fn());
const resolveFollowUpPreviousFiles = vi.hoisted(() => vi.fn());
const resolveFollowUpPreviousBase = vi.hoisted(() => vi.fn());
const resolveChatPreferredVersionId = vi.hoisted(() => vi.fn());
const updateChatProjectId = vi.hoisted(() => vi.fn());
const failVersionVerification = vi.hoisted(() => vi.fn());
const getVersionById = vi.hoisted(() => vi.fn());
const consumeF3ContinuationMarker = vi.hoisted(() => vi.fn());
const appendF3ApprovedToSnapshot = vi.hoisted(() => vi.fn(async () => true));
const createGenerationPipeline = vi.hoisted(() => vi.fn());
const addMessage = vi.hoisted(() => vi.fn());
const getRepairChat = vi.hoisted(() => vi.fn());
const prepareCredits = vi.hoisted(() => vi.fn());
const commitCredits = vi.hoisted(() => vi.fn());
const prepareGenerationContext = vi.hoisted(() => vi.fn());
const resolveOrchestrationBase = vi.hoisted(() => vi.fn());
const finalizeOrchestrationPrompts = vi.hoisted(() => vi.fn());
const buildGenerationInputPackage = vi.hoisted(() => vi.fn());
const writeOrchestrationDynamicDump = vi.hoisted(() => vi.fn());
const finalizeOrHandleEmptyGeneration = vi.hoisted(() => vi.fn());
const buildFileContext = vi.hoisted(() => vi.fn());
const parseSSEBuffer = vi.hoisted(() => vi.fn());
const createPromptLog = vi.hoisted(() => vi.fn());
const resolveModelSelection = vi.hoisted(() => vi.fn(() => ({
  modelId: "test-model-id",
  modelTier: "test-tier",
})));
const checkTier3ReadinessForVersion = vi.hoisted(() => vi.fn());
const prewarmPreviewSession = vi.hoisted(() => vi.fn());
const createPreviewPrewarmLeaseKey = vi.hoisted(() => vi.fn(() => "a".repeat(64)));
const computePlanModePlannerPrompts = vi.hoisted(() => vi.fn());
const createPlanModePipelineStream = vi.hoisted(() => vi.fn());
const dumpPlanModePlannerPrompts = vi.hoisted(() => vi.fn());
const logPlanModeGenerationStart = vi.hoisted(() => vi.fn());
const resolvePlanModePlannerSettings = vi.hoisted(() => vi.fn());
const createOwnEnginePlanModeResponse = vi.hoisted(() => vi.fn());
const createCommitCreditsOnce = vi.hoisted(() => vi.fn(() => vi.fn(async () => undefined)));
// F07 step 5: the stream's report toward the unbilled-order cap; the real
// recorder is proven in credits-handler.test.ts.
const unbilledRecorder = vi.hoisted(() => vi.fn(async (_reason: string) => {}));
const createUnbilledOrderRecorder = vi.hoisted(() =>
  vi.fn((_creditCheck: unknown, input: { counts: boolean; journalOnly?: boolean }) =>
    (input.counts || input.journalOnly ? unbilledRecorder : undefined)));
const getVersionsByChat = vi.hoisted(() =>
  vi.fn(async (): Promise<Array<{ id: string; edit_kind?: string | null }>> => []),
);
// SM-201: the server's record of the customer's own file save (`customer-files-edit.ts`).
const hasCustomerFilesEdit = vi.hoisted(() => vi.fn(async (_versionIds: readonly string[]) => false));
const updateChatScaffoldId = vi.hoisted(() => vi.fn());
const readyF3GateResult = {
  ok: true,
  spec: {
    requirements: [{ requiredRealEnvKeys: ["REQUIRED_BUILD_KEY"] }],
  },
};

vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return actual;
});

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

vi.mock("drizzle-orm", () => ({
  and: vi.fn(),
  eq: vi.fn(),
  sql: (strings: TemplateStringsArray) => ({
    op: "sql",
    text: strings?.join?.("") ?? "",
  }),
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));

vi.mock("@/lib/tenant", () => ({
  getAppProjectByIdForRequest,
  getChatByV0ChatIdForRequest,
  getEngineChatByIdForRequest,
  // Ägaren till tokenförbrukningen (llm_usage) slås upp här.
  getRequestUserId: vi.fn(async () => "user_1"),
}));

vi.mock("@/lib/auth/session", () => ({
  ensureSessionIdFromRequest: () => ({ sessionId: "sess_1", setCookie: null }),
}));

vi.mock("@/lib/credits/server", () => ({
  prepareCredits,
}));

vi.mock("@/lib/logging/dev-log", () => ({
  devLogAppend: vi.fn(),
  devLogFinalizeSite: vi.fn(),
  devLogStartGeneration: vi.fn(),
}));

vi.mock("@/lib/utils/debug", () => ({
  debugLog: vi.fn(),
  errorLog: vi.fn(),
  warnLog: vi.fn(),
}));

vi.mock("@/lib/providers/errors/normalize-provider-error", () => ({
  normalizeProviderError: (error: unknown) => ({
    message: error instanceof Error ? error.message : "Unknown error",
    status: 500,
    code: null,
    retryAfter: null,
  }),
}));

vi.mock("@/lib/validations/chat-schemas", () => ({
  sendMessageSchema: {
    safeParse: sendMessageSchemaSafeParse,
  },
}));

vi.mock("@/lib/builder/prompt-limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/builder/prompt-limits")>()),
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
  looksDesignHeavyMessage: () => false,
}));

vi.mock("@/lib/db/services/prompt-logs", () => ({
  createPromptLog,
}));

vi.mock("@/lib/models/selection", () => ({
  resolveModelSelection,
  resolveEngineModelId: () => "gpt-5.4",
}));

vi.mock("@/lib/models/catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/models/catalog")>()),
  DEFAULT_MODEL_ID: "test-model-id",
  // H19: en befintlig chatt utan sparad nivå faller tillbaka på reservnivån,
  // inte på det nya byggets förval.
  LEGACY_FALLBACK_MODEL_ID: "test-legacy-model-id",
  DEFAULT_OWN_MODEL_ID: "gpt-5.4",
  MODEL_LABELS: {
    "test-tier": "Test Tier",
  },
  canonicalModelIdToOwnModelId: () => "gpt-5.4",
  getBuildProfileId: () => "profile-test",
  isCanonicalModelId: () => false,
}));

vi.mock("@/lib/gen/engine", () => ({
  shouldUseExplicitBuilderFallback: () => false,
  shouldUseV0Fallback: () => false,
  createGenerationPipeline,
}));

vi.mock("@/lib/models/phase-routing", () => ({
  resolvePhaseThinking: () => ({
    phase: "generator",
    thinking: true,
    reasoningEffort: "medium",
    reason: "mock",
  }),
  resolvePhaseModel: () => ({
    phase: "generator",
    modelId: "gpt-5.4",
    reason: "mock",
  }),
}));

vi.mock("@/lib/builder/site-brief-generation", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/builder/site-brief-generation")>(),
  tryGenerateCustomerIntent: vi.fn(async () => null),
  tryGenerateServerAutoBrief: vi.fn(async () => null),
}));

// OpenClaw prepared-prompt fast lane: controllable OC_EDIT act gate. Only
// `OPENCLAW.editEnabled` is overridden — the rest of the real config module is
// kept as-is so unrelated consumers behave exactly like production.
const openClawEditEnabled = vi.hoisted(() => ({ value: false }));
const registryReceiptTestKey = vi.hoisted(() => "local-menu-receipt-test");
const readRegistryReferenceSource = vi.hoisted(() => vi.fn(async () => null as Record<string, unknown> | null));
vi.mock("@/lib/openclaw/registry-reference.server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/openclaw/registry-reference.server")>(),
  readRegistryReferenceSource,
}));

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return {
    ...actual,
    OPENCLAW: {
      ...actual.OPENCLAW,
      gatewayToken: registryReceiptTestKey,
      get editEnabled() {
        return openClawEditEnabled.value;
      },
    },
  };
});

vi.mock("@/lib/api/preview-url-contract", () => ({
  previewUrlField: (url: string | null | undefined) => ({
    previewUrl: url == null || url === "" ? null : String(url),
  }),
}));

vi.mock("@/lib/gen/url-compress", () => ({
  compressUrls: (value: string) => ({ compressed: value, urlMap: {} }),
}));

vi.mock("@/lib/gen/orchestrate", () => ({
  prepareGenerationContext,
  resolveOrchestrationBase,
  finalizeOrchestrationPrompts,
  buildGenerationInputPackage,
  writeOrchestrationDynamicDump,
}));

vi.mock("@/lib/gen/version-manager", () => ({
  resolveFollowUpPreviousFiles,
  resolveFollowUpPreviousBase,
  resolveChatPreferredVersionId,
}));

vi.mock("@/lib/gen/verify/tier3-readiness", () => ({
  checkTier3ReadinessForVersion,
}));

vi.mock("@/lib/gen/dossiers/snapshot-selection", () => ({
  resolveSelectedDossiersFromSnapshot: vi.fn(() => []),
}));

vi.mock("@/lib/gen/plan/prompt", () => ({
  buildPlannerSystemPrompt: vi.fn(),
  parsePlanResponse: vi.fn(),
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
  getSystemPromptLengths: () => ({ prompt: 10 }),
}));

vi.mock("@/lib/gen/agent-tools", () => ({
  getAgentTools: () => [],
}));

vi.mock("@/lib/gen/request-metadata", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/gen/request-metadata")>()),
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

  return {
    SuspenseLineProcessor,
    parseSSEBuffer,
  };
});

vi.mock("@/lib/db/chat-repository-pg", () => ({
  updateChatProjectId,
  addMessage,
  getChat: getRepairChat,
  createChat: vi.fn(),
  updateChatScaffoldId,
  failVersionVerification,
  getVersionById,
  getVersionsByChat,
  consumeF3ContinuationMarker,
  appendF3ApprovedToSnapshot,
}));

vi.mock("@/lib/gen/preview/preview-prewarm", () => ({
  createPreviewPrewarmLeaseKey,
  prewarmPreviewSession,
}));

vi.mock("@/lib/gen/context/file-context-builder", () => ({
  buildFileContext,
}));

vi.mock("@/lib/gen/prompt-dump", () => ({
  dumpOwnEngineCodegenFromFullSystem: vi.fn(),
}));

vi.mock("@/lib/gen/attachment-text-hydrate", () => ({
  appendHydratedTextAttachmentExcerpts: vi.fn(async (msg: string) => msg),
}));

vi.mock("@/lib/own-engine/session/own-engine-build-session", () => ({
  buildOwnEngineGenerationStreamMeta: vi.fn(() => ({})),
}));

vi.mock("@/lib/own-engine/session/own-engine-pipeline-generation", () => ({
  createOwnEnginePipelineAndGenerationStream: vi.fn(
    (input: {
      chatId: string;
      engineModel: string;
      onGenerationStarted?: () => void;
      previousFiles?: Array<{ path: string; content?: string; language?: string }>;
      previousVersionId?: string | null;
      previousSelectedDossierEnvKeys?: string[];
      pipeline: { prompt: string; systemPrompt: string; model?: string; abortSignal?: AbortSignal };
    }) => {
      input.onGenerationStarted?.();
      const pipelineStream = createGenerationPipeline({
        prompt: input.pipeline.prompt,
        systemPrompt: input.pipeline.systemPrompt,
        abortSignal: input.pipeline.abortSignal,
      });
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      return new ReadableStream<Uint8Array>({
        async start(controller) {
          const reader = pipelineStream.getReader();
          let buffer = "";
          let accumulatedContent = "";
          try {
            while (true) {
              const { done: readerDone, value } = await reader.read();
              if (readerDone) break;
              buffer += decoder.decode(value, { stream: true });
              const parsed = parseSSEBuffer(buffer);
              buffer = parsed.remaining;
              for (const evt of parsed.events) {
                if (evt.event === "content" && evt.data?.text) {
                  accumulatedContent += evt.data.text;
                  controller.enqueue(encoder.encode(
                    `event: content\ndata: ${JSON.stringify(evt.data)}\n\n`,
                  ));
                } else if (evt.event === "done") {
                  const finalized = await finalizeOrHandleEmptyGeneration({
                    emptyGenerationReason: "done_empty_output",
                    finalizeParams: {
                      chatId: input.chatId,
                      accumulatedContent,
                      model: input.engineModel ?? "gpt-5.4",
                      previousFiles: input.previousFiles ?? [],
                      previousVersionId: input.previousVersionId ?? null,
                      previousSelectedDossierEnvKeys: input.previousSelectedDossierEnvKeys,
                    },
                  });
                  controller.enqueue(encoder.encode(
                    `event: done\ndata: ${JSON.stringify({
                      chatId: input.chatId,
                      versionId: finalized.version?.id ?? null,
                      messageId: finalized.messageId ?? null,
                      previewUrl: null,
                      previewBlocked: finalized.preflight?.previewBlocked ?? false,
                      verificationBlocked: finalized.preflight?.verificationBlocked ?? false,
                      previewBlockingReason: finalized.preflight?.previewBlockingReason ?? null,
                    })}\n\n`,
                  ));
                } else {
                  controller.enqueue(encoder.encode(
                    `event: ${evt.event}\ndata: ${JSON.stringify(evt.data)}\n\n`,
                  ));
                }
              }
            }
          } finally {
            controller.close();
          }
        },
      });
    },
  ),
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

vi.mock("@/lib/own-engine/resolve-max-steps", () => ({
  resolveOwnEngineMaxSteps: vi.fn(() => 4),
}));

vi.mock("@/lib/gen/stream/finalize-version", () => ({
  EmptyGenerationError: class EmptyGenerationError extends Error {},
}));

vi.mock("@/lib/api/engine/chats/credits-handler", () => ({
  createCommitCreditsOnce,
  createUnbilledOrderRecorder,
}));

vi.mock("@/lib/db/services/customer-files-edit", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/db/services/customer-files-edit")>(),
  hasCustomerFilesEdit,
}));

// Ägarbeslut 2026-12-12: the autofix's booking on a waived version. Every
// other test sees an ordinary version (`none`).
const bookWaivedVersionRepair = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ kind: "none" })));
vi.mock("@/lib/api/engine/chats/waived-version-repair", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/api/engine/chats/waived-version-repair")>(),
  bookWaivedVersionRepair,
}));
// Real admission, watched for the options each caller passes (D04, point B).
const prepareGenerationCredits = vi.hoisted(() => vi.fn());
vi.mock("@/lib/credits/generation-admission", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/credits/generation-admission")>();
  prepareGenerationCredits.mockImplementation(actual.prepareGenerationCredits);
  return { ...actual, prepareGenerationCredits };
});
// The answer-only path's model call (`qa-or-score`). Real unless a test answers it.
const qaShortCircuitText = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<string> => ""));
vi.mock("@/lib/api/engine/chats/chat-message-stream/qa-short-circuit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/engine/chats/chat-message-stream/qa-short-circuit")>();
  qaShortCircuitText.mockImplementation((...args: unknown[]) =>
    actual.generateQaShortCircuitText(...(args as Parameters<typeof actual.generateQaShortCircuitText>)));
  return { ...actual, generateQaShortCircuitText: qaShortCircuitText };
});

vi.mock("@/lib/gen/stream/shared-own-engine-helpers", () => ({
  appendPreview: vi.fn(),
  extractToolNames: vi.fn(),
  finalizeOrHandleEmptyGeneration,
  getUnsignaledDetectedIntegrations: vi.fn(() => []),
  looksLikeIncompleteJson: vi.fn(() => false),
}));

import { buildBriefTrace, siteBriefSchema, tryGenerateCustomerIntent, tryGenerateServerAutoBrief } from "@/lib/builder/site-brief-generation";
import { buildFollowUpBriefFromSnapshot } from "@/lib/gen/orchestration-snapshot";
import { devLogAppend } from "@/lib/logging/dev-log";
import { buildF3AwaitingInputUiPart } from "@/lib/gen/stream/f3-continuation";
import { createOwnEnginePipelineAndGenerationStream } from "@/lib/own-engine/session/own-engine-pipeline-generation";
import {
  STREAM_INTERRUPTION_FREE_REPAIRS,
  STREAM_INTERRUPTION_REPAIR_CAP_SV,
  STREAM_INTERRUPTION_REPAIR_OFFER_SV,
  qualityGateBuildBlockMessage,
  qualityGateVersionRepairCapMessage,
} from "@/lib/db/services/generation-billing";
import { streamInterruptionRepairCapResponse, trackWaivedVersionRepair } from "@/lib/api/engine/chats/waived-version-repair";
import { qualityGateVersionRepairCapResponse } from "@/lib/credits/quality-gate-build-block";

import { acquireChatGenerationLock, acquireUserGenerationLock, resetChatGenerationLocksForTests } from "@/lib/gen/stream/generation-lock";
import { GENERATION_STOP_POLL_MS, GenerationStoppedError, trackGenerationWork } from "@/lib/gen/stream/generation-work";
import { POST, maxDuration, runtime } from "./route";

describe("POST /api/engine/chats/[chatId]/stream", () => {
  it("delegates to follow-up stream handler", async () => {
    const expected = new Response("stream", { status: 200 });
    delegatedPost.mockResolvedValue(expected);
    const request = new Request("https://example.com/api/engine/chats/chat_1/stream", {
      method: "POST",
      body: JSON.stringify({ message: "uppdatera" }),
      headers: { "Content-Type": "application/json" },
    });
    const ctx = { params: Promise.resolve({ chatId: "chat_1" }) };

    const response = await POST(request, ctx);

    expect(delegatedPost).toHaveBeenCalledWith(request, ctx);
    expect(response).toBe(expected);
  });

  it("uses node runtime and stream maxDuration", () => {
    expect(runtime).toBe("nodejs");
    expect(maxDuration).toBe(950);
  });
});

const unitTestRoutePlan = {
  provenance: { primarySource: "prompt" as const, sources: ["prompt" as const] },
  siteType: "one-page" as const,
  reason: "unit-test",
  routes: [] as Array<{ path: string; name: string; intent: string; required: boolean }>,
};

async function readSseEvents(response: Response) {
  const body = await response.text();
  const blocks = body.trim().split("\n\n").filter(Boolean);

  return blocks.map((block) => {
    const eventLine = block
      .split("\n")
      .find((line) => line.startsWith("event:"));
    const dataLine = block
      .split("\n")
      .find((line) => line.startsWith("data:"));

    return {
      event: eventLine?.slice("event:".length).trim() ?? "",
      data: dataLine ? JSON.parse(dataLine.slice("data:".length).trim()) : null,
    };
  });
}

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

describe("POST /api/engine/chats/[chatId]/stream own-engine follow-up route (migrated from v0)", () => {
  beforeEach(async () => {
    // SSE-cases often assert status without draining the body. The in-process
    // generation lock otherwise leaks into the next case (same chat_1).
    resetChatGenerationLocksForTests();
    vi.clearAllMocks();
    addMessage.mockResolvedValue(null);
    updateChatScaffoldId.mockResolvedValue(true);
    failVersionVerification.mockResolvedValue(null);
    createPromptLog.mockResolvedValue(undefined);
    buildFileContext.mockReset();
    parseSSEBuffer.mockReset();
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
          generationMode: "followUp",
          changeScope: "local-layout",
          scaffoldId: "landing-page",
          routePlanSummary: "prompt:one-page:/",
          stylePack: "brand-led",
          qualityTarget: "standard",
          stage: "design",
          verificationPolicy: "fast",
          contextPolicy: "light",
          referenceCategories: ["marketing-sites"],
          forbiddenPatterns: ["leave_bracket_placeholders"],
          tokenBudgets: { scaffoldChars: 36000, refsChars: 12000, systemContextChars: 48000 },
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
    commitCredits.mockResolvedValue(undefined);
    prepareCredits.mockResolvedValue({
      ok: true,
      user: { id: "user_1" },
      commit: commitCredits,
    });

    sendMessageSchemaSafeParse.mockImplementation((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
        },
      },
    }));

    getEngineChatByIdForRequest.mockResolvedValue({
      id: "chat_1",
      project_id: "app_proj_1",
      scaffold_id: null,
      messages: [],
    });
    getChatByV0ChatIdForRequest.mockResolvedValue(null);
    resolveFollowUpPreviousFiles.mockResolvedValue([
      {
        path: "src/app/page.tsx",
        content: "export default function Page() { return <div>Old</div>; }",
        language: "tsx",
      },
    ]);
    resolveFollowUpPreviousBase.mockImplementation(
      async (chatId: string, engineBaseVersionId?: string | null) => {
        const files = await resolveFollowUpPreviousFiles(chatId, engineBaseVersionId);
        const list = Array.isArray(files) ? files : [];
        return {
          files: list,
          versionId: list.length > 0 ? (engineBaseVersionId ?? "ver_resolved") : null,
          selectedDossierEnvKeys: list.length > 0 ? ["RESEND_API_KEY"] : [],
        };
      },
    );
    // 5-2: default server-preferred version. Only consulted when a request
    // carries BOTH engineBaseVersionId and engineLatestKnownVersionId (the
    // stale-base gate); the other tests below never send the latter so the
    // gate short-circuits before this is read.
    resolveChatPreferredVersionId.mockResolvedValue("ver_current");
    checkTier3ReadinessForVersion.mockResolvedValue(readyF3GateResult);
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
      buildSpec: {
        buildIntent: "website",
        generationMode: "followUp",
        changeScope: "local-layout",
        scaffoldId: "landing-page",
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "fast",
        contextPolicy: "light",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: { scaffoldChars: 36000, refsChars: 12000, systemContextChars: 48000 },
      },
      engineSystemPrompt: "SYSTEM",
      dynamicContext: "V0",
      dynamicContextPruning: {
        budgetTokens: 15000,
        usedTokens: 10,
        droppedBlockKeys: [],
        keptBlockKeys: ["build_intent_website"],
      },
      dynamicContextBlocks: [],
      // Spridd med `...` i plan-mode-turn — utelämnad blir den `undefined` och kastar.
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
        generationMode: "followUp",
        changeScope: "local-layout",
        scaffoldId: "landing-page",
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "fast",
        contextPolicy: "light",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: { scaffoldChars: 36000, refsChars: 12000, systemContextChars: 48000 },
      },
      capabilityHints: undefined,
    });
    finalizeOrchestrationPrompts.mockResolvedValue({
      engineSystemPrompt: "SYSTEM",
      dynamicContext: "V0",
      dynamicContextPruning: {
        budgetTokens: 15000,
        usedTokens: 10,
        droppedBlockKeys: [],
        keptBlockKeys: ["build_intent_website"],
      },
      dynamicContextBlocks: [],
      variantTemplateId: null,
      variantTemplateReferenceAttachments: [],
    });
    finalizeOrHandleEmptyGeneration.mockResolvedValue({
      version: { id: "ver_2" },
      messageId: "msg_2",
      previewUrl: "https://preview.example/chat_1/ver_2",
      preflight: {
        previewBlocked: false,
        verificationBlocked: false,
        previewBlockingReason: null,
      },
      contentForVersion: "<main>Updated follow-up</main>",
      rejectedShrinks: [],
      rejectedStructural: [],
      crossFileStubs: [],
    });
    buildFileContext.mockReturnValue({
      summary: "## Existing Project Files\n\n- src/app/page.tsx",
    });
    parseSSEBuffer.mockImplementation((buffer: string) => {
      const chunks = buffer.split("\n\n");
      const remaining = chunks.pop() ?? "";
      const events = chunks.flatMap((chunk) => {
        const lines = chunk.split("\n");
        const eventLine = lines.find((line) => line.startsWith("event:"));
        const dataLine = lines.find((line) => line.startsWith("data:"));
        if (!eventLine || !dataLine) return [];
        const event = eventLine.slice("event:".length).trim();
        const rawData = dataLine.slice("data:".length).trim();
        return [{
          event,
          data: JSON.parse(rawData),
        }];
      });
      return { events, remaining };
    });

    // Wire engine-route POST through to the real chat-message-stream-post POST
    // so the migrated tests below exercise the actual implementation rather
    // than the delegation mock used by the existing engine tests above.
    const realModule = await vi.importActual<
      typeof import("@/lib/api/engine/chats/chat-message-stream-post")
    >("@/lib/api/engine/chats/chat-message-stream-post");
    delegatedPost.mockImplementation(realModule.POST);
  });

  it("replays a saved ordinary full follow-up before credit admission, user message and paid generation", async () => {
    buildOrders.replay.mockResolvedValueOnce(Response.json({ id: "chat_1", reusedBuildRequest: true }));
    const response = await POST(new Request("https://example.com/api/engine/chats/chat_1/stream", {
      method: "POST", headers: { "content-type": "application/json", "x-build-request-id": "11111111-1111-4111-8111-111111111111" },
      body: JSON.stringify({ message: "Bygg om startsidan" }),
    }), { params: Promise.resolve({ chatId: "chat_1" }) });
    expect(await response.json()).toMatchObject({ id: "chat_1", reusedBuildRequest: true });
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(addMessage).not.toHaveBeenCalled();
    expect(createGenerationPipeline).not.toHaveBeenCalled();
    expect(buildOrders.accept).not.toHaveBeenCalled();
  });

  it("does not read or claim receipts before chat ownership is verified", async () => {
    getEngineChatByIdForRequest.mockResolvedValueOnce(null);
    const response = await POST(new Request("https://example.com/api/engine/chats/chat_1/stream", {
      method: "POST", headers: { "content-type": "application/json", "x-build-request-id": "11111111-1111-4111-8111-111111111111" },
      body: JSON.stringify({ message: "Bygg om startsidan" }),
    }), { params: Promise.resolve({ chatId: "chat_1" }) });
    expect(response.status).toBe(404);
    expect(buildOrders.replay).not.toHaveBeenCalled();
    expect(buildOrders.accept).not.toHaveBeenCalled();
  });

  // Leverans 4 §4 (PR I): Alina's order over a cap is refused whole, never cut.
  it("answers 422 agent_order_capacity for an order over a cap, before any booking or build", async () => {
    // The real schema, so `meta.buildOrder` reaches the parser as the client sends it.
    const { sendMessageSchema } = await vi.importActual<typeof import("@/lib/validations/chat-schemas")>("@/lib/validations/chat-schemas");
    sendMessageSchemaSafeParse.mockImplementationOnce((body) => sendMessageSchema.safeParse(body));
    const response = await POST(new Request("https://example.com/api/engine/chats/chat_1/stream", {
      method: "POST", headers: { "content-type": "application/json", "x-build-request-id": "11111111-1111-4111-8111-111111111111" },
      body: JSON.stringify({ message: "Bygg tre block", meta: { buildOrder: {
        originalCustomerPrompt: "Lägg in tre block", agentCustomerTurnId: "turn_1", agentActionId: "action_1",
        references: { components: ["@shadcn/a", "@shadcn/b", "@shadcn/c"] },
      } } }),
    }), { params: Promise.resolve({ chatId: "chat_1" }) });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: "agent_order_capacity",
      message: "Beställningen är större än ett snabbt bygge tar. Lägg delarna i skissen och be kunden bekräfta.",
      overflow: { components: 3 },
    });
    expect(getEngineChatByIdForRequest).not.toHaveBeenCalled();
    expect(buildOrders.replay).not.toHaveBeenCalled();
    expect(buildOrders.accept).not.toHaveBeenCalled();
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(addMessage).not.toHaveBeenCalled();
    expect(createGenerationPipeline).not.toHaveBeenCalled();
  });

  // B9 (dokument 06 §3), coordinator's decision 2026-12-12: the guard stops
  // what ALINA brings in from the register (her build command, her repair),
  // never the customer's own words. The register's street, which the same
  // server gave her for this chat, reaches the generation from her only when
  // the company confirmed that street in Företagsuppgifter.
  describe("the register's street address in a turn", () => {
    const REGISTER = { street: "Kafégatan 1", postalCode: "411 01", city: "Göteborg" };
    const confirmed = (street: string) => ({ contact: { phone: null, email: null, orgNumber: null, address: { street, postalCode: "411 01", city: "Göteborg" } } });
    const order = (originalCustomerPrompt: string) => ({ originalCustomerPrompt, agentCustomerTurnId: "turn_1", agentActionId: "action_1" });
    const post = (body: Record<string, unknown>) => POST(new Request("https://example.com/api/engine/chats/chat_1/stream", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ chatId: "chat_1" }) });
    /** Alina's unedited composer fill: `start_build` or `fill_text_field` with `submit`. */
    const alina = (message: string) => post({ message, promptSource: "openclaw-prepared", meta: { buildOrder: order("Lägg adressen i sidfoten") } });
    const customer = (message: string) => post({ message });
    const generated = async (response: Response) => {
      expect(response.status).toBe(200);
      await readSseEvents(response);
      expect(createGenerationPipeline).toHaveBeenCalledTimes(1);
    };

    beforeEach(async () => {
      const { sendMessageSchema } = await vi.importActual<typeof import("@/lib/validations/chat-schemas")>("@/lib/validations/chat-schemas");
      sendMessageSchemaSafeParse.mockImplementation((body) => sendMessageSchema.safeParse(body));
      quickStart.registerAddress.mockReset().mockResolvedValue(REGISTER);
      confirmedRead.mockReset().mockResolvedValue(null);
      createGenerationPipeline.mockImplementation(() => buildPipelineStream([{ event: "done", data: {} }]));
    });
    afterEach(() => {
      quickStart.registerAddress.mockReset().mockResolvedValue(null);
      confirmedRead.mockReset().mockResolvedValue(null);
    });

    it.each([
      ["her build command", () => alina("Lägg besöksadressen Kafégatan 1, 411 01 Göteborg i sidfoten")],
      ["her build command, other case and spacing", () => alina("Hitta hit: KAFÉGATAN  1 i Göteborg")],
      ["her fill without a build order", () => post({ message: "Karta till Kafégatan1.", promptSource: "openclaw-prepared" })],
      // Pictures, an inspect point or a Figma link drop the fast-lane tag and the order.
      ["her proposal's point after the customer's yes", () => post({ message: "Lägg till besöksadressen Kafégatan 1 i sidfoten.", meta: { agentAuthored: true } })],
      ["her unedited text with something riding along", () => post({ message: "Karta till Kafégatan 1.\n\nUse this Figma design as a reference: https://www.figma.com/design/k", meta: { agentAuthored: true } })],
      ["her request_repair", () => post({ message: "Laga sidfoten med Kafégatan 1", meta: { promptSourceKind: "autofix", buildOrder: order("Laga sidfoten") } })],
      ["her repair after the build", () => post({ message: "Laga sidfoten med Kafégatan 1", meta: { promptSourceKind: "autofix", postBuildRepairExecution: { agentCustomerTurnId: "turn_1", agentActionId: "action_2", baseActionId: "action_1", attemptId: "action_2", trigger: "automatic" } } })],
    ])("stops Alina's unconfirmed register street before lock, credits and generation (%s)", async (_label, send) => {
      const response = await send();
      expect(response.status).toBe(409);
      const body = await response.json();
      expect(body).toMatchObject({ error: "unconfirmed_register_address", reason: "unconfirmed_register_address" });
      expect(body.message).toContain("Företagsuppgifter");
      expect(body.message).toContain("skriv adressen själv");
      expect(quickStart.registerAddress).toHaveBeenCalledWith({ projectId: "app_proj_1", chatId: "chat_1", userId: "user_1" });
      expect(confirmedRead).toHaveBeenCalledWith("app_proj_1");
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(await acquireChatGenerationLock("chat_1")).toMatchObject({ status: "acquired" });
    });

    it("stops it also when the company confirmed another street", async () => {
      confirmedRead.mockResolvedValue(confirmed("Storgatan 5"));
      expect((await alina("Visa Kafégatan 1 på kartan")).status).toBe(409);
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("lets Alina's street through once the company confirmed it in Företagsuppgifter", async () => {
      confirmedRead.mockResolvedValue(confirmed("kafégatan 1"));
      await generated(await alina("Lägg besöksadressen Kafégatan 1, 411 01 Göteborg i sidfoten"));
    });

    // Coordinator's decision: the customer's own written words are the customer's confirmation.
    it("lets the customer's own words through, also the register's street, without a read", async () => {
      await generated(await customer("Vår adress är Kafégatan 1, 411 01 Göteborg. Lägg den i sidfoten."));
      expect(quickStart.registerAddress).not.toHaveBeenCalled();
    });

    it("lets Alina's order through when the customer wrote the street in it", async () => {
      await generated(await post({
        message: "Lägg besöksadressen Kafégatan 1 i sidfoten",
        promptSource: "openclaw-prepared",
        meta: { buildOrder: order("Vår adress är kafégatan 1, lägg den i sidfoten") },
      }));
      expect(confirmedRead).not.toHaveBeenCalled();
    });

    // Finding 2 on 0ab75dabb: the customer's free-text answer in the cube carries
    // the street into the campaign's first build. It is the customer's turn.
    it("starts the campaign's first build when the customer's free text has the register street", async () => {
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_draft", edit_kind: "kostnadsfri_draft" }]);
      resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
      runCampaignFirstBuildPhase.mockResolvedValueOnce({ brief: null, context: "## First build", confirmedFacts: null });
      await generated(await post({
        message: "Gör en färdig första version. Kundens svar: «Hitta hit: Kafégatan 1, 411 01 Göteborg».",
        meta: { quickStartId: "0b4f6c2e-1d3a-4c5b-8e9f-0a1b2c3d4e5f" },
      }));
      expect(runCampaignFirstBuildPhase).toHaveBeenCalledOnce();
      expect(quickStart.registerAddress).not.toHaveBeenCalled();
    });

    it.each([
      "Vår adress är Storgatan 5, 411 02 Göteborg",
      "Vi har flyttat till Kafégatan 12",
    ])("leaves another address in Alina's command alone (%s)", async (message) => {
      await generated(await alina(message));
      expect(confirmedRead).not.toHaveBeenCalled();
    });

    // Finding 3: the guard reads with `readBusinessFactsForProject`, which throws
    // on a DB error (the loader's own test), so a read error is told apart from
    // «nothing saved» and lets the turn through.
    it.each(["register", "facts"])("never fails the turn when a read throws (%s)", async (which) => {
      if (which === "register") quickStart.registerAddress.mockRejectedValue(new Error("db down"));
      else confirmedRead.mockRejectedValue(new Error("db down"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      try {
        await generated(await alina("Lägg besöksadressen Kafégatan 1 i sidfoten"));
        expect(warn).toHaveBeenCalledWith("[register-address-guard] Read failed; the turn goes through", expect.any(Error));
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe("one build order while moving between the user's own projects", () => {
    let projectId: string;
    let receipts: Map<string, BuildRequest>;
    const request = () => new Request("https://example.com/api/engine/chats/chat_1/stream", {
      method: "POST", headers: { "content-type": "application/json", "x-build-request-id": "11111111-1111-4111-8111-111111111111" },
      body: JSON.stringify({ message: "Bygg om startsidan", meta: { appProjectId: "app_proj_2" } }),
    });
    const post = () => POST(request(), { params: Promise.resolve({ chatId: "chat_1" }) });

    beforeEach(async () => {
      projectId = "app_proj_1";
      receipts = new Map();
      const { sendMessageSchema } = await vi.importActual<typeof import("@/lib/validations/chat-schemas")>("@/lib/validations/chat-schemas");
      sendMessageSchemaSafeParse.mockImplementation(body => sendMessageSchema.safeParse(body));
      getEngineChatByIdForRequest.mockImplementation(async () => ({ id: "chat_1", project_id: projectId, scaffold_id: null, messages: [] }));
      getAppProjectByIdForRequest.mockResolvedValue({ id: "app_proj_2" });
      updateChatProjectId.mockImplementation(async (_chatId: string, target: string) => { projectId = target; return true; });
      // Exercise the real order identity with an in-memory receipt store, not a
      // provider or database. A refetch returns a new chat snapshot each time.
      buildOrders.replay.mockImplementation(async order => order && receipts.has(order.id)
        ? Response.json({ id: "chat_1", reusedBuildRequest: true }) : null);
      buildOrders.accept.mockImplementation(async order => {
        if (!order) throw new Error("Expected a keyed build order");
        if (receipts.has(order.id)) return Response.json({ id: "chat_1", reusedBuildRequest: true });
        receipts.set(order.id, order);
        return null;
      });
      createGenerationPipeline.mockImplementation(() => buildPipelineStream([{ event: "done", data: {} }]));
    });
    afterEach(() => {
      getAppProjectByIdForRequest.mockReset().mockResolvedValue(null);
      updateChatProjectId.mockReset();
      buildOrders.replay.mockReset().mockResolvedValue(null);
      buildOrders.accept.mockReset().mockResolvedValue(null);
    });

    it("replays the same destination-scoped order after the move and refetch", async () => {
      const first = await post();
      expect(first.status).toBe(200);
      await readSseEvents(first);
      expect(projectId).toBe("app_proj_2");
      const accepted = buildOrders.accept.mock.calls[0][0]!;
      expect(accepted.projectId).toBe("app_proj_2");
      expect(await (await post()).json()).toMatchObject({ reusedBuildRequest: true });
      expect(buildOrders.accept).toHaveBeenCalledOnce();
      expect(buildOrders.replay.mock.calls.every(([order]) => order?.id === accepted.id)).toBe(true);
      expect(updateChatProjectId).toHaveBeenCalledOnce();
      expect(createGenerationPipeline).toHaveBeenCalledOnce();
    });

    it("keeps concurrent retries on one order while the owned project move is pending", async () => {
      let releaseMove!: () => void;
      let moveStarted!: () => void;
      const moving = new Promise<void>(resolve => { moveStarted = resolve; });
      const continueMove = new Promise<void>(resolve => { releaseMove = resolve; });
      updateChatProjectId.mockImplementationOnce(async (_chatId: string, target: string) => {
        moveStarted();
        await continueMove;
        projectId = target;
        return true;
      });
      const firstRequest = post();
      await moving;
      const concurrent = await post();
      expect(concurrent.status).toBe(409);
      expect(buildOrders.accept).not.toHaveBeenCalled();
      releaseMove();
      await readSseEvents(await firstRequest);
      expect(await (await post()).json()).toMatchObject({ reusedBuildRequest: true });
      const accepted = buildOrders.accept.mock.calls[0][0]!;
      expect(buildOrders.replay.mock.calls.every(([order]) => order?.id === accepted.id)).toBe(true);
      expect(receipts.size).toBe(1);
      expect(updateChatProjectId).toHaveBeenCalledOnce();
      expect(createGenerationPipeline).toHaveBeenCalledOnce();
    });

    it("does not inspect receipts when the requested own project can no longer be resolved", async () => {
      getAppProjectByIdForRequest.mockResolvedValueOnce(null);
      expect((await post()).status).toBe(403);
      expect(buildOrders.replay).not.toHaveBeenCalled();
      expect(buildOrders.accept).not.toHaveBeenCalled();
      expect(updateChatProjectId).not.toHaveBeenCalled();
      expect(prepareCredits).not.toHaveBeenCalled();
    });

    it.each(["missing", "unavailable"])("does not build under an unsaved project mapping (%s)", async failure => {
      if (failure === "missing") updateChatProjectId.mockResolvedValueOnce(false);
      else updateChatProjectId.mockRejectedValueOnce(new Error("Local mapping unavailable"));
      expect((await post()).status).toBe(503);
      expect(projectId).toBe("app_proj_1");
      expect(buildOrders.accept).not.toHaveBeenCalled();
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });
  });

  it("marks a bound follow-up's pre-stream orchestration failure as failed", async () => {
    resolveOrchestrationBase.mockRejectedValueOnce(new Error("Local pre-stream orchestration failed"));
    const response = await POST(new Request("https://example.com/api/engine/chats/chat_1/stream", {
      method: "POST", headers: { "content-type": "application/json", "x-build-request-id": "11111111-1111-4111-8111-111111111111" },
      body: JSON.stringify({ message: "Bygg om startsidan" }),
    }), { params: Promise.resolve({ chatId: "chat_1" }) });
    expect(response.ok).toBe(false);
    expect(buildOrders.accept).toHaveBeenCalledWith(expect.objectContaining({ projectId: "app_proj_1" }), "chat_1",
      expect.objectContaining({ message: "Bygg om startsidan" }));
    expect(buildOrders.fail).toHaveBeenCalledOnce();
    expect(createGenerationPipeline).not.toHaveBeenCalled();
  });

  it("H20: ties a charge without a version to the accepted order, and leaves an unkeyed request as before", async () => {
    const send = (headers: Record<string, string>) => POST(new Request("https://example.com/api/engine/chats/chat_1/stream", {
      method: "POST", headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ message: "Bygg om startsidan" }),
    }), { params: Promise.resolve({ chatId: "chat_1" }) });

    createGenerationPipeline
      .mockImplementationOnce(() => buildPipelineStream([{ event: "done", data: {} }]))
      .mockImplementationOnce(() => buildPipelineStream([{ event: "done", data: {} }]));
    await readSseEvents(await send({ "x-build-request-id": "11111111-1111-4111-8111-111111111111" }));
    const accepted = buildOrders.accept.mock.calls[0][0]!;
    expect(accepted.id).toMatch(/^build_request:[0-9a-f]{64}$/);
    expect(createCommitCreditsOnce).toHaveBeenLastCalledWith(expect.anything(), {
      rejectIfNegativeFixedCommit: false, fixedChargeKey: accepted.id,
    });
    // F07 step 5 (H07 on #2237): the cap's row carries the accepted order.
    expect(createUnbilledOrderRecorder.mock.calls.at(-1)?.[1]).toMatchObject({ counts: true, buildRequestId: accepted.id });

    await readSseEvents(await send({}));
    expect(createCommitCreditsOnce).toHaveBeenLastCalledWith(expect.anything(), { rejectIfNegativeFixedCommit: false });
    expect((createUnbilledOrderRecorder.mock.calls.at(-1)?.[1] as { buildRequestId?: string }).buildRequestId)
      .toBeUndefined();
  });

  describe("H24: the build runs to its end when the customer leaves", () => {
    const orderId = "11111111-1111-4111-8111-111111111111";

    /**
     * Engine like the real one: tracked work that stops on its build signal
     * (as the model call does) and writes without a guard, so a cancelled
     * stream ends it.
     */
    function engineThatWaits() {
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const cancelled = vi.fn();
      const commit = vi.fn(async () => undefined);
      createCommitCreditsOnce.mockReturnValueOnce(commit);
      const seen: { signal?: AbortSignal } = {};
      vi.mocked(createOwnEnginePipelineAndGenerationStream).mockImplementationOnce((input) => {
        input.onGenerationStarted?.();
        const signal = input.pipeline.abortSignal;
        seen.signal = signal;
        const encoder = new TextEncoder();
        const write = (controller: ReadableStreamDefaultController<Uint8Array>, event: string, data: unknown) =>
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        return new ReadableStream<Uint8Array>({
          start(controller) {
            void trackGenerationWork(async () => {
              write(controller, "progress", { step: "generating" });
              await gate;
              if (signal.aborted) {
                await input.commitCredits();
                try { controller.close(); } catch { /* reader cancelled */ }
                return;
              }
              write(controller, "content", { text: "<main>Klar</main>" });
              const finalized = await finalizeOrHandleEmptyGeneration({
                emptyGenerationReason: "done_empty_output",
                finalizeParams: { chatId: input.chatId, accumulatedContent: "<main>Klar</main>" },
              });
              await input.onCompleted?.(finalized.version?.id);
              await input.commitCredits();
              write(controller, "done", { chatId: input.chatId, versionId: finalized.version?.id ?? null });
              controller.close();
            });
          },
          cancel: cancelled,
        });
      });
      return { release, cancelled, commit, seen };
    }

    const send = (signal: AbortSignal) => POST(new Request("https://example.com/api/engine/chats/chat_1/stream", {
      method: "POST", signal,
      headers: { "content-type": "application/json", "x-build-request-id": orderId },
      body: JSON.stringify({ message: "Bygg om startsidan" }),
    }), { params: Promise.resolve({ chatId: "chat_1" }) });

    const locksFree = async () => {
      expect(await acquireChatGenerationLock("chat_1")).toMatchObject({ status: "acquired" });
      expect(await acquireUserGenerationLock("user_1")).toMatchObject({ status: "acquired" });
    };

    it("saves the version, settles and releases the locks after the request signal aborts and the body is cancelled", async () => {
      const engine = engineThatWaits();
      const client = new AbortController();
      const response = await send(client.signal);
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      await reader.read();
      // What Next does when the tab closes: the request signal first, then the body.
      client.abort(new DOMException("The client closed the connection", "AbortError"));
      await reader.cancel("client left");

      engine.release();
      const accepted = buildOrders.accept.mock.calls[0][0]!;
      await vi.waitFor(() => expect(buildOrders.settle).toHaveBeenCalledWith(accepted));
      expect(finalizeOrHandleEmptyGeneration).toHaveBeenCalledWith(expect.objectContaining({
        finalizeParams: expect.objectContaining({ accumulatedContent: "<main>Klar</main>" }),
      }));
      expect(buildOrders.complete).toHaveBeenCalledWith(accepted, "ver_2");
      expect(engine.commit).toHaveBeenCalledOnce();
      expect(engine.cancelled).not.toHaveBeenCalled();
      expect(buildOrders.complete.mock.invocationCallOrder[0]).toBeLessThan(buildOrders.settle.mock.invocationCallOrder[0]!);
      await vi.waitFor(locksFree);
      expect(engine.seen.signal?.aborted).toBe(false);
    });

    it("keeps an unkeyed follow-up on the old rule: it stops with its client", async () => {
      const engine = engineThatWaits();
      const client = new AbortController();
      const response = await POST(new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST", signal: client.signal, headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "Bygg om startsidan" }),
      }), { params: Promise.resolve({ chatId: "chat_1" }) });
      const reader = response.body!.getReader();
      await reader.read();
      client.abort();
      await reader.cancel("client left");
      expect(engine.seen.signal?.aborted).toBe(true);
      engine.release();
      await vi.waitFor(() => expect(engine.commit).toHaveBeenCalledOnce());
      expect(finalizeOrHandleEmptyGeneration).not.toHaveBeenCalled();
    });

    it("stops on Avbryt that another instance wrote to the receipt, like a disconnect did, and releases the locks", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      try {
        const engine = engineThatWaits();
        const response = await send(new AbortController().signal);
        const reader = response.body!.getReader();
        await reader.read();
        const accepted = buildOrders.accept.mock.calls[0][0]!;
        buildOrders.stopRequested.mockImplementation(async (order) => order.id === accepted.id);
        await vi.advanceTimersByTimeAsync(GENERATION_STOP_POLL_MS);
        await vi.waitFor(() => expect(engine.seen.signal?.aborted).toBe(true));
        expect(engine.seen.signal?.reason).toBeInstanceOf(GenerationStoppedError);
        // The body is cancelled after the signal, as when a client left before H24.
        await vi.waitFor(() => expect(engine.cancelled).toHaveBeenCalledOnce());

        engine.release();
        await vi.waitFor(() => expect(buildOrders.settle).toHaveBeenCalledWith(accepted));
        expect(finalizeOrHandleEmptyGeneration).not.toHaveBeenCalled();
        // What a stopped build costs is still decided by the engine itself.
        expect(engine.commit).toHaveBeenCalledOnce();
        await vi.waitFor(locksFree);
      } finally {
        buildOrders.stopRequested.mockReset().mockResolvedValue(false);
        vi.useRealTimers();
      }
    });
  });

  it("keeps a construction error after generation starts uncertain instead of authorizing a second build", async () => {
    createGenerationPipeline.mockImplementationOnce(() => { throw new Error("Pipeline construction acknowledgement unknown"); });
    const response = await POST(new Request("https://example.com/api/engine/chats/chat_1/stream", {
      method: "POST", headers: { "content-type": "application/json", "x-build-request-id": "11111111-1111-4111-8111-111111111111" },
      body: JSON.stringify({ message: "Bygg om startsidan" }),
    }), { params: Promise.resolve({ chatId: "chat_1" }) });
    expect(response.ok).toBe(false);
    expect(createGenerationPipeline).toHaveBeenCalledOnce();
    expect(buildOrders.fail).not.toHaveBeenCalled();
  });

  // 2026-09-05: the canned scope-clarification card was removed. Vague or
  // "new site"-sounding follow-ups generate directly instead of stopping the
  // turn with "Tydlig redesign?" options (prod chat 28af0778).
  it.each([
    "Bygg en ny hemsida for samma kund",
    "Kan du förbättra den lite?",
    "känns småfelaktigt fixa.. grafiken e ful",
  ])("does NOT stop a follow-up on a scope clarification: %s", async (message) => {
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Updated follow-up</main>" } },
        { event: "done", data: {} },
      ]),
    );

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(createGenerationPipeline).toHaveBeenCalledTimes(1);

    const events = await readSseEvents(response);
    expect(
      events.find(
        (event) =>
          event.event === "tool-call" &&
          (event.data as { toolName?: string })?.toolName === "askClarifyingQuestion",
      ),
    ).toBeUndefined();
    expect(events.find((event) => event.event === "done")?.data).not.toMatchObject({
      awaitingInput: true,
    });
    const pipelinePrompt = (
      createGenerationPipeline.mock.calls[0]?.[0] as { prompt: string }
    ).prompt;
    expect(pipelinePrompt).toContain(message);
  });

  it.each([
    [undefined, "ultra", "ultra"],
    [undefined, "historic-unknown", "test-legacy-model-id"],
    ["pro", "ultra", "test-legacy-model-id"],
  ])("hands off the correct tier when requested %s and stored %s", async (modelId, storedTier, fallbackTier) => {
    sendMessageSchemaSafeParse.mockReturnValueOnce({
      success: true,
      data: { message: "Change the page title", modelId, thinking: true, meta: { appProjectId: "app_proj_1" } },
    });
    getEngineChatByIdForRequest.mockResolvedValueOnce({
      id: "chat_1", project_id: "app_proj_1", scaffold_id: null, messages: [],
      orchestration_snapshot: { modelTier: storedTier },
    });
    createGenerationPipeline.mockReturnValueOnce(buildPipelineStream([
      { event: "content", data: { text: "<main>New title</main>" } },
      { event: "done", data: {} },
    ]));

    const response = await POST(new Request("https://example.com/api/engine/chats/chat_1/stream", {
      method: "POST",
      body: "{}",
    }), { params: Promise.resolve({ chatId: "chat_1" }) });
    expect(response.status).toBe(200);
    await readSseEvents(response);
    expect(resolveModelSelection).toHaveBeenCalledWith(expect.objectContaining({
      requestedModelId: modelId, fallbackTier,
    }));
  });

  it("persists the rematched scaffold when a follow-up round generates", async () => {
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Updated follow-up</main>" } },
        { event: "done", data: {} },
      ]),
    );

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Uppdatera hero copy och CTA-knappen men behåll nuvarande design.",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    await readSseEvents(response);
    expect(updateChatScaffoldId).toHaveBeenCalledWith("chat_1", "scaffold_1");
  });

  it("does NOT prewarm a plan-mode follow-up", async () => {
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
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          planMode: true,
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Planera nästa iteration av startsidan.",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(prepareGenerationContext).toHaveBeenCalled();
    expect(createGenerationPipeline).not.toHaveBeenCalled();
    expect(prewarmPreviewSession).not.toHaveBeenCalled();
    expect(createCommitCreditsOnce).toHaveBeenCalledWith(
      expect.anything(),
      { rejectIfNegativeFixedCommit: true },
    );
    // Planläget drar bara det fasta priset, så grinden kräver inte byggets startkrav (H03).
    expect(prepareCredits).toHaveBeenCalledWith(
      expect.anything(),
      "prompt.refine",
      expect.anything(),
      expect.objectContaining({ allowFreeGeneration: false, fixedPriceOnly: true }),
    );
  });

  // D2, F3 on #2163: the plan turn logs the same reason as a build turn.
  it("hands a failed interpretation's reason to the plan turn's orchestration", async () => {
    computePlanModePlannerPrompts.mockReturnValueOnce({ planPreamble: "PLAN", planSystemPrompt: "PLAN SYSTEM" });
    resolvePlanModePlannerSettings.mockReturnValueOnce({ modelId: "test-planner-model", thinking: true, reasoningEffort: "medium" });
    createOwnEnginePlanModeResponse.mockReturnValueOnce(
      new Response("event: done\ndata: {}\n\n", { headers: { "Content-Type": "text/event-stream" } }),
    );
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [], modelId: "test-model-id", thinking: true, imageGenerations: true, system: "",
        designSystemId: null, meta: { appProjectId: "app_proj_1", planMode: true },
      },
    }));
    vi.mocked(tryGenerateCustomerIntent).mockImplementationOnce(async (params) => {
      params.onInterpretationFailure?.("timeout");
      return null;
    });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Planera en bokningssida." }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(vi.mocked(tryGenerateCustomerIntent)).toHaveBeenCalledOnce();
    expect(prepareGenerationContext).toHaveBeenCalledWith(expect.objectContaining({
      interpretationCandidate: { value: null, source: "intent", failure: "timeout" },
    }), expect.anything());
  });

  it("rejects follow-up while another chat holds account admission, before paid work", async () => {
    expect(await acquireUserGenerationLock("user_1")).toMatchObject({ status: "acquired" });
    const response = await POST(new Request("https://example.com/api/engine/chats/chat_1/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Gör en tydlig redesign av hela sajten" }),
    }), { params: Promise.resolve({ chatId: "chat_1" }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "generation_in_progress" });
    expect(tryGenerateServerAutoBrief).not.toHaveBeenCalled();
    expect(createGenerationPipeline).not.toHaveBeenCalled();
    expect(createOwnEnginePipelineAndGenerationStream).not.toHaveBeenCalled();
    expect(prewarmPreviewSession).not.toHaveBeenCalled();
  });

  // Kreditgrinden ligger före prompt-loggen och före user-raden, så ett avslag
  // i plan-läget lämnade tidigare INGET durabelt spår — en av de öppna
  // kandidaterna bakom prod-chatten 785c8d7a. Se `plan-mode-trace.ts`.
  it("spårar kreditgrindens avslag för en plan-lägestur", async () => {
    prepareCredits.mockResolvedValueOnce({
      ok: false,
      cost: 12,
      response: new Response(JSON.stringify({ error: "insufficient_credits" }), {
        status: 402,
        headers: { "Content-Type": "application/json" },
      }),
    });
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: { appProjectId: "app_proj_1", planMode: true },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Planera nästa iteration." }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(402);
    await vi.waitFor(() => {
      expect(createPromptLog).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "plan_mode_credit_gate_rejected",
          chatId: "chat_1",
          meta: expect.objectContaining({ planMode: true, status: 402, cost: 12 }),
        }),
      );
    });
    expect(prepareGenerationContext).not.toHaveBeenCalled();
  });

  // H25: byggaren öppnar köpvägen på ett kreditavslag, utom i ett
  // kampanjprojekt. Planläget räknas inte mot kampanjen, så grinden får
  // projektet enbart för uppgiften i avslaget, aldrig för själva prövningen.
  it("ber grinden märka ett plan-lägesavslag i ett kampanjprojekt utan att pröva kampanjen", async () => {
    const refusal = { insufficientCredits: true, campaignProject: true, error: "Du behöver minst 30 credits." };
    prepareCredits.mockResolvedValueOnce({
      ok: false,
      cost: 30,
      response: new Response(JSON.stringify(refusal), {
        status: 402,
        headers: { "Content-Type": "application/json" },
      }),
    });
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: { appProjectId: "app_proj_1", planMode: true },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Planera nästa iteration." }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(402);
    expect(await response.json()).toEqual(refusal);
    expect(prepareCredits).toHaveBeenCalledWith(
      expect.any(Request),
      "prompt.refine",
      expect.any(Object),
      expect.objectContaining({
        allowFreeGeneration: false,
        fixedPriceOnly: true,
        campaignProjectId: null,
        campaignRefusalProjectId: "app_proj_1",
      }),
    );
  });

  it("skickar inget avslagsprojekt till grinden för ett vanligt bygge", async () => {
    getVersionsByChat.mockResolvedValueOnce([]);
    resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
    prepareCredits.mockResolvedValueOnce({
      ok: false,
      cost: 10,
      response: new Response(JSON.stringify({ error: "insufficient_credits" }), {
        status: 402,
        headers: { "Content-Type": "application/json" },
      }),
    });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Bygg den första versionen nu." }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(402);
    const options = prepareCredits.mock.calls.at(-1)?.[3] as Record<string, unknown>;
    expect(options).toMatchObject({ campaignProjectId: "app_proj_1", allowFreeGeneration: true });
    expect(options.campaignRefusalProjectId ?? null).toBeNull();
  });

  it("passes engineBaseVersionId from meta into follow-up base resolution", async () => {
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          engineBaseVersionId: "ver_selected",
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Kan du förbättra den lite?",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(resolveFollowUpPreviousBase).toHaveBeenCalledWith("chat_1", "ver_selected");
    expect(resolveFollowUpPreviousFiles).toHaveBeenCalledWith("chat_1", "ver_selected");
    // 5-2 (changed assumption): a bare engineBaseVersionId — without the
    // companion engineLatestKnownVersionId signal — is still honoured and is
    // NEVER routed through the stale-base gate. The gate only engages when the
    // client also reports which version it believes is newest (the new tests
    // below). This deliberately refines the previous assumption that *any*
    // explicit base is silently accepted: bare bases stay accepted; the
    // stale-race is caught only once the client reports its known-latest.
    expect(resolveChatPreferredVersionId).not.toHaveBeenCalled();
  });

  it("returns 409 stale_base_version when the client's known-latest is behind the server", async () => {
    resolveChatPreferredVersionId.mockResolvedValue("ver_new");
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          engineBaseVersionId: "ver_old",
          engineLatestKnownVersionId: "ver_old",
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Uppdatera hero copy och CTA-knappen." }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.reason).toBe("stale_base_version");
    expect(body.requestedBaseVersionId).toBe("ver_old");
    expect(body.latestVersionId).toBe("ver_new");
    // Must not silently build on the superseded base.
    expect(createGenerationPipeline).not.toHaveBeenCalled();
    expect(prewarmPreviewSession).not.toHaveBeenCalled();
  });

  it("allows a follow-up when the explicit base equals the server's preferred version", async () => {
    resolveChatPreferredVersionId.mockResolvedValue("ver_current");
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Updated</main>" } },
        { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
      ]),
    );
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          engineBaseVersionId: "ver_current",
          engineLatestKnownVersionId: "ver_current",
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Uppdatera hero copy och CTA-knappen men behåll nuvarande design.",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(createGenerationPipeline).toHaveBeenCalled();
  });


  describe("accepterat menyförslag i ordinarie byggstream", () => {
    const choice = {
      itemId: "@sajtmaskin/restaurant-menu-tabs",
      versionId: "menu-base",
      filesRevision: "a".repeat(32),
      planRevision: "b".repeat(64),
      route: "/meny",
      section: "Meny",
    } as const;

    type SignedProof = Parameters<typeof signRegistryAdviceReceipt>;

    async function post({
      selected = choice, latestId = selected.versionId, savedPlan = selected.planRevision, duplicate = false,
      proofIdentity, proofChoice, proofMissing = false, proofForged = false, f3Plan, customerRequest,
      previousFiles, previousParts = [],
    }: {
      selected?: AcceptedRegistryChoice; customerRequest?: string;
      previousFiles?: CodeFile[]; previousParts?: Record<string, unknown>[];
      latestId?: string; savedPlan?: string; duplicate?: boolean;
      proofIdentity?: Partial<SignedProof[0]>; proofChoice?: Partial<SignedProof[2]>;
      proofMissing?: boolean; proofForged?: boolean;
      f3Plan?: "exact" | "stale";
    } = {}) {
      const { registryChoiceCustomerOrder } = await import("@/lib/openclaw/registry-choice");
      const choice = selected;
      const message = registryChoiceCustomerOrder(choice);
      const installation = choice.sourceRevision && customerRequest ? {
        sourceRevisions: { [choice.itemId]: choice.sourceRevision },
        customerRequestDigest: registryAdviceContentDigest(customerRequest),
      } : undefined;
      const signed = signRegistryAdviceReceipt(
        { chatId: "chat_1", assistantMessageId: "a", ...proofIdentity },
        "Två lästa menyförslag",
        { itemIds: [choice.itemId], versionId: choice.versionId, filesRevision: choice.filesRevision, installation, ...proofChoice },
        registryReceiptTestKey,
      );
      const order = {
        originalCustomerPrompt: message, agentCustomerTurnId: "u", agentActionId: "a", registryChoice: choice,
        registryCustomerRequest: customerRequest,
        ...(!proofMissing && { registryAdviceReceipt: proofForged ? { ...signed, signature: "0".repeat(64) } : signed }),
      };
      const plan = { revision: savedPlan, origin: "customer", composition: null, sectionDecisions: [],
        excludedCapabilities: [], site: "Kvällskrogen", primaryAction: null, routes: [choice.route], assets: [] };
      readStoredVersionDesignPlan.mockResolvedValue(f3Plan === "exact" ? plan : null);
      const chat = {
        id: "chat_1", project_id: "app_proj_1", scaffold_id: "landing-page",
        messages: f3Plan ? [] : [{ id: "saved-plan", role: "assistant", chat_id: "chat_1", ui_parts: [{
          type: "version-design-plan", versionId: choice.versionId, plan,
        }, ...previousParts] }],
      };
      getEngineChatByIdForRequest.mockResolvedValueOnce(chat).mockResolvedValue({
        ...chat, messages: duplicate ? [...chat.messages, { role: "user", ui_parts: [
          { type: "sajtagent-build-order", ...order },
        ] }] : chat.messages,
      });
      const savedVersion = {
        id: latestId, chat_id: "chat_1", message_id: f3Plan ? null : "saved-plan", files_revision: choice.filesRevision,
        lifecycle_stage: f3Plan ? "integrations" : "design",
      };
      getVersionsByChat.mockResolvedValueOnce([savedVersion]);
      resolveFollowUpPreviousBase.mockResolvedValue({
        versionId: choice.versionId, filesRevision: choice.filesRevision, selectedDossierEnvKeys: [], files: previousFiles ?? [{
          path: `app${choice.route === "/" ? "" : choice.route}/page.tsx`, content: "export default function Page(){return <main/>}", language: "tsx",
        }],
      });
      const { sendMessageSchema } = await vi.importActual<typeof import("@/lib/validations/chat-schemas")>("@/lib/validations/chat-schemas");
      sendMessageSchemaSafeParse.mockImplementationOnce((body) => sendMessageSchema.safeParse(body));
      createGenerationPipeline.mockReturnValue(buildPipelineStream([{ event: "done", data: {} }]));
      return POST(new Request("https://example.test/api/engine/chats/chat_1/stream", {
        method: "POST",
        body: JSON.stringify({ message, meta: { buildIntent: "website", engineBaseVersionId: choice.versionId, buildOrder: order } }),
      }), { params: Promise.resolve({ chatId: "chat_1" }) });
    }

    it.each([
      { latestId: "newer" }, { savedPlan: "c".repeat(64) }, { duplicate: true },
    ])("avvisar ett inaktuellt eller redan skickat menyval före krediter (%j)", async (changes) => {
      const response = await post(changes);
      expect(response.status).toBe(409);
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("bygger från en meddelandelös F3-bas med E:s exakta ärvda plan", async () => {
      const response = await post({ f3Plan: "exact" });
      expect(response.status).toBe(200);
      await readSseEvents(response);
      expect(readStoredVersionDesignPlan).toHaveBeenCalledWith("chat_1", choice.versionId, choice.filesRevision);
      expect(createGenerationPipeline).toHaveBeenCalledTimes(1);
    });

    it("avstår från en F3-bas med obestyrkt revisionsarv", async () => {
      const response = await post({ f3Plan: "stale" });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: "registry_choice_unavailable" });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it.each([
      { proofMissing: true },
      { proofForged: true },
      { proofIdentity: { chatId: "annan-chatt" } },
      { proofIdentity: { assistantMessageId: "annat-svar" } },
      { proofChoice: { itemIds: ["@sajtmaskin/restaurant-menu-list"] } },
      { proofChoice: { versionId: "annan-version" } },
      { proofChoice: { filesRevision: "c".repeat(32) } },
    ])("avvisar ett obestyrkt menyval före krediter (%j)", async (changes) => {
      const response = await post(changes);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: "invalid_registry_choice" });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it.each([
      ["@sajtmaskin/saas-hero", "Hero", "/", "SaasHero", "Föreslå en hero med rubriken Nästa station"],
      ["@sajtmaskin/pricing-section", "Priser", "/priser", "PricingSection", "Föreslå en prisdel för Bas som kostar 230 kr"],
      ["@sajtmaskin/faq-accordion", "FAQ", "/hjalp", "FaqAccordion", "Föreslå en FAQ om support mellan 9 och 16"],
    ] as const)("skickar %s med kundens underlag till ordinarie generation", async (itemId, section, route, entryExport, customerRequest) => {
      const sourceRevision = readRegistryInstallation(itemId)!.sourceRevision;
      const selected = { ...choice, itemId, section, route, sourceRevision };
      const response = await post({ selected, customerRequest });
      expect(response.status).toBe(200);
      await readSseEvents(response);
      expect(createGenerationPipeline).toHaveBeenCalledWith(expect.objectContaining({
        prompt: expect.stringContaining(customerRequest),
      }));
      expect(writeOrchestrationDynamicDump).toHaveBeenCalledWith(expect.objectContaining({
        acceptedRegistryBlock: expect.objectContaining({ choice: selected, sourceRevision, entryExport }),
      }));
    });

    it("skyddar mot ändrad registerkälla efter godkännandet före krediter", async () => {
      const response = await post({
        selected: { ...choice, itemId: "@sajtmaskin/faq-accordion", section: "FAQ", sourceRevision: "e".repeat(64) },
        customerRequest: "Föreslå ett FAQ-block.",
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: "registry_choice_unavailable" });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it.each([
      "ingen äldre fil", "oförändrad äldre fil", "kundändrad äldre fil",
    ] as const)("prövar andra godkända menyvalet med %s", async (previousInstallation) => {
      const firstChoice = { ...choice, itemId: "@sajtmaskin/restaurant-menu-list", versionId: "native-base", filesRevision: "e".repeat(32) } as const;
      const nativePage = { path: "app/meny/page.tsx", language: "tsx", content:
        'export default () => <main><section id="meny"><h2>Meny</h2><h3>Middag</h3><p>Svamp</p><p>199 kr</p></section></main>;' };
      const first = resolveAcceptedRegistryBlock(firstChoice, { ...firstChoice, routes: [choice.route] }, [nativePage])!;
      const data = '[{id:"middag",title:"Middag",dishes:[{id:"svamp",name:"Svamp",price:"199 kr"}]}]';
      const prepared = prepareRegistrySection(first, nativePage.content,
        `import { RestaurantMenuList } from "${first.entryImport}"; export default () => <RestaurantMenuList title="Meny" groups={${data}} />;`)!;
      const archive = previousInstallation === "ingen äldre fil" ? [] : legacyMenu.files
        .filter(({ path }) => path !== first.entryPath)
        .map((file) => previousInstallation === "kundändrad äldre fil" && file.path.endsWith("restaurant-menu-tabs.tsx")
          ? { ...file, content: file.content + "\n/* Kundens ändring */" } : file);
      const previousFiles = [{ ...nativePage, content: prepared.content }, ...first.files, ...archive];
      const receipt = verifyAcceptedRegistrySource(first, previousFiles, choice.planRevision, prepared);
      expect(receipt).not.toBeNull();
      const part = { ...receipt!, type: "version-accepted-registry-source", versionId: choice.versionId, filesRevision: choice.filesRevision };
      const current = readRegistryInstallation(choice.itemId)!;
      const response = await post({
        previousFiles, previousParts: [part],
        ...(archive.length && {
          selected: { ...choice, sourceRevision: current.sourceRevision },
          customerRequest: "Byt tillbaka till flikmenyn.",
        }),
      });
      if (previousInstallation === "kundändrad äldre fil") {
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ error: "registry_choice_unavailable" });
        expect(prepareCredits).not.toHaveBeenCalled();
        expect(createGenerationPipeline).not.toHaveBeenCalled();
        return;
      }
      expect(response.status).toBe(200);
      await readSseEvents(response);
      const input = writeOrchestrationDynamicDump.mock.calls.at(-1)?.[0] as { acceptedRegistryBlock: AcceptedRegistryBlock };
      const next = input.acceptedRegistryBlock;
      expect(next.previousRegistrySourceParts).toEqual([part]);
      expect(next).toMatchObject({
        sourceRevision: current.sourceRevision,
        choice: { versionId: choice.versionId, filesRevision: choice.filesRevision },
      });
      expect(next.files).toEqual(current.files);
      const updated = prepareRegistrySection(next, prepared.content,
        `import { RestaurantMenuTabs } from "${next.entryImport}"; export default () => <RestaurantMenuTabs title="Meny" categories={${data}} />;`,
        { files: previousFiles, uiParts: next.previousRegistrySourceParts });
      expect(updated).toMatchObject({ visible: ["Svamp"] });
      expect(updated?.content).toContain('id={"meny"}');
      expect(updated?.content).not.toContain("restaurant-menu-list");
    });

    it("skickar rätt paket och sidfil till ordinarie generation", async () => {
      const response = await post();
      expect(response.status).toBe(200);
      await readSseEvents(response);
      expect(createGenerationPipeline).toHaveBeenCalledTimes(1);
      expect(createGenerationPipeline).toHaveBeenCalledWith(expect.objectContaining({
        prompt: expect.stringContaining("In app/meny/page.tsx, import { RestaurantMenuTabs }"),
      }));
      expect(writeOrchestrationDynamicDump).toHaveBeenCalledWith(expect.objectContaining({
        acceptedRegistryBlock: expect.objectContaining({
          choice, pagePath: "app/meny/page.tsx", packages: ["radix-ui"],
        }),
      }));
    });
  });

  describe("valt referensblock i ordinarie byggstream", () => {
    const reference = {
      itemId: "@shadcnblocks/pricing4",
      title: "Tre priskort",
      section: "Priser",
      route: "/priser",
    } as const;
    const source = {
      name: "pricing4",
      type: "registry:block",
      files: [{ path: "blocks/pricing4.tsx", type: "registry:block", content: "export function Pricing4() { return <section />; }" }],
    };

    async function postReference(
      { message, customization, placement }: {
        message?: string; customization?: string; placement?: { mode: "replace" | "after" | "top" | "bottom"; anchor?: string };
      } = {},
    ) {
      const { registryReferenceCustomerOrder } = await import("@/lib/openclaw/component-proposal");
      const sent = { ...reference, ...(placement && { placement }), ...(customization && { customization }) };
      const text = message ?? registryReferenceCustomerOrder(sent);
      const order = {
        originalCustomerPrompt: text, agentCustomerTurnId: "u", agentActionId: "a", registryReference: sent,
      };
      getEngineChatByIdForRequest.mockResolvedValue({
        id: "chat_1", project_id: "app_proj_1", scaffold_id: "landing-page", messages: [],
      });
      const baseVersion = {
        id: "ref-base", chat_id: "chat_1", message_id: null, files_revision: "a".repeat(32), lifecycle_stage: "design",
      };
      getVersionsByChat.mockResolvedValueOnce([baseVersion]);
      resolveFollowUpPreviousBase.mockResolvedValue({
        versionId: "ref-base", filesRevision: "a".repeat(32), selectedDossierEnvKeys: [], files: [{
          path: "app/priser/page.tsx", content: "export default function Page(){return <main/>}", language: "tsx",
        }],
      });
      const { sendMessageSchema } = await vi.importActual<typeof import("@/lib/validations/chat-schemas")>("@/lib/validations/chat-schemas");
      sendMessageSchemaSafeParse.mockImplementationOnce((body) => sendMessageSchema.safeParse(body));
      createGenerationPipeline.mockReturnValue(buildPipelineStream([{ event: "done", data: {} }]));
      return POST(new Request("https://example.test/api/engine/chats/chat_1/stream", {
        method: "POST",
        body: JSON.stringify({ message: text, meta: { buildIntent: "website", engineBaseVersionId: "ref-base", buildOrder: order } }),
      }), { params: Promise.resolve({ chatId: "chat_1" }) });
    }

    it("avvisar en ordertext som inte är serverns exakta text före källhämtning och krediter", async () => {
      const response = await postReference({ message: "Lägg in tre priskort någonstans." });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: "invalid_registry_reference" });
      expect(readRegistryReferenceSource).not.toHaveBeenCalled();
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("binder kundens anpassning i ordertexten: utan den avvisas ordern, med den når den källhämtningen", async () => {
      const { registryReferenceCustomerOrder } = await import("@/lib/openclaw/component-proposal");
      const customization = "Tre nivåer i blått, gult och vitt";
      const stripped = await postReference({ customization, message: registryReferenceCustomerOrder(reference) });
      expect(stripped.status).toBe(409);
      expect(await stripped.json()).toMatchObject({ error: "invalid_registry_reference" });
      expect(readRegistryReferenceSource).not.toHaveBeenCalled();

      readRegistryReferenceSource.mockResolvedValueOnce(null);
      const exact = await postReference({ customization });
      expect(await exact.json()).toMatchObject({ error: "registry_reference_unavailable" });
      expect(readRegistryReferenceSource).toHaveBeenCalledWith({ ...reference, customization }, expect.anything());
    });

    it("startar ingen generation när blockets källa inte går att läsa", async () => {
      readRegistryReferenceSource.mockResolvedValueOnce(null);
      const response = await postReference();
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: "registry_reference_unavailable" });
      expect(readRegistryReferenceSource).toHaveBeenCalledWith(reference, expect.anything());
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("skickar ordern med källan, sidfilen och kundens placering sist till ordinarie generation", async () => {
      readRegistryReferenceSource.mockResolvedValueOnce(source);
      const placement = { mode: "replace", anchor: "Våra priser" } as const;
      const response = await postReference({ placement });
      expect(response.status).toBe(200);
      await readSseEvents(response);
      expect(createGenerationPipeline).toHaveBeenCalledTimes(1);
      const prompt = String(createGenerationPipeline.mock.calls[0][0].prompt);
      const { registryReferenceCustomerOrder } = await import("@/lib/openclaw/component-proposal");
      expect(prompt).toContain(registryReferenceCustomerOrder({ ...reference, placement }));
      expect(prompt).toContain("the page for route /priser (`app/priser/page.tsx`)");
      expect(prompt).toContain('REPLACE the existing section "Våra priser" on that page');
      expect(prompt).toContain("export function Pricing4()");
      expect(prompt).not.toContain("homepage (`app/page.tsx`)");
      // Ordern, med sida och placering, sparas på kundraden som versionen hör till.
      expect(addMessage).toHaveBeenCalledWith("chat_1", "user", registryReferenceCustomerOrder({ ...reference, placement }),
        undefined, [expect.objectContaining({
          type: "sajtagent-build-order", registryReference: { ...reference, placement },
        })]);
    });
  });

  describe("agent repair of a failed build", () => {
    const revision = "12".repeat(16);
    const files = [{ path: "src/app/page.tsx", content: "export default function Page() {return <main/>}" }];
    const automatic = {
      agentCustomerTurnId: "turn-tenn", agentActionId: "repair-tenn", baseActionId: "build-tenn",
      attemptId: "repair-tenn", trigger: "automatic",
    } satisfies PostBuildRepairExecution;
    let messages: Array<{ id: string; role: string; ui_parts: Record<string, unknown>[] }>;

    beforeEach(() => {
      messages = [
        {
          id: "original-order", role: "user", ui_parts: [{
            type: "sajtagent-build-order", originalCustomerPrompt: "Visa en signalpanel.",
            agentCustomerTurnId: "turn-tenn", agentActionId: "build-tenn",
          }] as Record<string, unknown>[],
        },
        { id: "build-result", role: "assistant", ui_parts: [] },
      ];
      getRepairChat.mockImplementation(async () => ({ messages: [...messages] }));
      addMessage.mockImplementation(async (_chatId, role, _message, _tokens, parts) => {
        messages.push({ id: `msg-${messages.length}`, role, ui_parts: parts ?? [] });
        return null;
      });
      createGenerationPipeline.mockImplementation(() => buildPipelineStream([{ event: "done", data: {} }]));
    });

    afterEach(() => {
      getVersionsByChat.mockResolvedValue([]);
      getRepairChat.mockReset();
    });

    async function post({
      latestId = "v3", currentRevision = revision, baseRevision = revision,
      proof = revision, execution = automatic, firstOrder,
    }: {
      latestId?: string; currentRevision?: string; baseRevision?: string;
      proof?: string; execution?: PostBuildRepairExecution | null; firstOrder?: AgentBuildOrder;
    } = {}) {
      readPostBuildRepairEvidence.mockResolvedValue(proof
        ? { filesRevision: proof, diagnosis: "CURRENT_B: app/page.tsx saknar SignalPanel." }
        : null);
      const baseVersionId = firstOrder ? "v2" : "v3";
      const latest = { id: latestId, files_revision: currentRevision, message_id: "build-result" };
      getVersionsByChat.mockResolvedValue([latest]);
      resolveFollowUpPreviousBase.mockResolvedValue({
        versionId: baseVersionId, filesRevision: baseRevision, selectedDossierEnvKeys: [], files,
      });
      const { sendMessageSchema } = await vi.importActual<typeof import("@/lib/validations/chat-schemas")>("@/lib/validations/chat-schemas");
      sendMessageSchemaSafeParse.mockImplementationOnce((body) => sendMessageSchema.safeParse(body));
      return POST(new Request("https://example.test/api/engine/chats/chat_1/stream", {
        method: "POST",
        body: JSON.stringify({
          message: "AUTO-FIX REQUEST — TARGETED REPAIR\nOLDER_A: ändra rubrikens typsnitt.",
          meta: {
            engineBaseVersionId: baseVersionId, promptSourceKind: "autofix",
            ...(firstOrder ? { buildOrder: firstOrder } : {
              postBuildRepairFilesRevision: revision,
              ...(execution && { postBuildRepairExecution: execution }),
            }),
          },
        }),
      }), { params: Promise.resolve({ chatId: "chat_1" }) });
    }

    it.each([
      { latestId: "v4" },
      { currentRevision: "34".repeat(16) },
      { baseRevision: "34".repeat(16) },
      { proof: "" },
    ])("rejects a stale or unverified repair without charging or generating (%j)", async (changes) => {
      const response = await post(changes);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: "stale_post_build_repair" });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("rejects an autonomous repair without persisted customer and action identity", async () => {
      const missing = await post({ execution: null });
      expect(missing.status).toBe(400);
      expect(await missing.json()).toMatchObject({ error: "post_build_repair_identity_required" });

      const wrong = await post({ execution: { ...automatic, agentCustomerTurnId: "different-customer-turn" } });
      expect(wrong.status).toBe(409);
      expect(await wrong.json()).toMatchObject({ error: "post_build_repair_origin_mismatch" });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("runs verified repair after an initial request_repair with the saved customer origin", async () => {
      messages.length = 0;
      const order = {
        originalCustomerPrompt: "Visa en signalpanel.",
        agentCustomerTurnId: automatic.agentCustomerTurnId,
        agentActionId: automatic.baseActionId,
      };
      const first = await post({ latestId: "v2", firstOrder: order });
      expect(first.status).toBe(200);
      await readSseEvents(first);
      expect(messages).toContainEqual(expect.objectContaining({
        role: "user",
        ui_parts: expect.arrayContaining([
          expect.objectContaining({ type: "prompt-source" }),
          { type: "sajtagent-build-order", ...order },
        ]),
      }));
      const firstPrompt = createGenerationPipeline.mock.calls[0][0].prompt;
      expect(firstPrompt).toContain("OLDER_A");
      expect(firstPrompt).not.toContain(order.originalCustomerPrompt);

      // Complete the engine's first result and read the authored version as its new head.
      messages.push({ id: "build-result", role: "assistant", ui_parts: [] });
      resetChatGenerationLocksForTests();
      const verified = await post();
      expect(verified.status).toBe(200);
      await readSseEvents(verified);
      const verifiedPrompt = createGenerationPipeline.mock.calls[1][0].prompt;
      expect(verifiedPrompt).toContain("CURRENT_B");
      expect(verifiedPrompt).not.toContain("OLDER_A");
    });

    it("runs the verified failed file revision with only its server diagnosis and stores the original identity", async () => {
      const response = await post();
      expect(response.status).toBe(200);
      await readSseEvents(response);
      expect(createGenerationPipeline).toHaveBeenCalledTimes(1);
      // The coordinator's decision on fynd F5 (#2231), as before #2231: a
      // post-build repair whose identity and evidence the server matched
      // repairs the version's own order, so the build block never refuses it.
      expect(prepareGenerationCredits.mock.calls.at(-1)?.[4]).toEqual({ qualityGateBuildBlock: false, ourCostBuildBlock: false });
      const prompt = createGenerationPipeline.mock.calls[0][0].prompt;
      expect(prompt).toContain("CURRENT_B");
      expect(prompt).not.toContain("OLDER_A");
      expect(addMessage).toHaveBeenCalledWith(
        "chat_1", "user", expect.any(String), undefined, expect.arrayContaining([
          { type: "sajtagent-post-build-repair", versionId: "v3", filesRevision: revision, ...automatic },
        ]),
      );
    });

    // Fynd N5 on #2231 (mutant D9): a paid booking the customer accepted is a
    // new order, so matched evidence does not lift the build block from it.
    it("applies the build block to a verified post-build repair booked as paid", async () => {
      bookWaivedVersionRepair.mockResolvedValueOnce({
        kind: "booked",
        repair: {
          versionId: "v3",
          paid: true,
          wrapCommit: (commit: unknown) => commit,
          noteOurFault: () => {},
          finish: async () => {},
        },
      });
      const response = await post();
      await response.text();
      expect(bookWaivedVersionRepair).toHaveBeenCalledOnce();
      expect(prepareGenerationCredits.mock.calls.at(-1)?.[4]).toEqual({ qualityGateBuildBlock: true, ourCostBuildBlock: false });
    });

    it("deduplicates concurrent and reloaded automatic attempts and permits one new explicit attempt ID", async () => {
      let finish!: () => void;
      const activePipeline = new ReadableStream<Uint8Array>({
        start(controller) {
          finish = () => controller.close();
        },
      });
      createGenerationPipeline.mockReturnValueOnce(activePipeline);
      const first = await post();
      try {
        expect(first.status).toBe(200);
        const concurrent = await post();
        expect(concurrent.status).toBe(409);
        expect(await concurrent.json()).toMatchObject({ error: "generation_in_progress" });
      } finally {
        finish();
        await readSseEvents(first);
      }

      // Reload or another process has no local receipt but reads the same DB history.
      resetChatGenerationLocksForTests();
      const replay = await post();
      expect(replay.status).toBe(409);
      expect(await replay.json()).toMatchObject({ error: "duplicate_post_build_repair" });

      const renewedAutomatic = await post({
        execution: { ...automatic, agentActionId: "another-auto", attemptId: "another-auto" },
      });
      expect(renewedAutomatic.status).toBe(409);
      expect(await renewedAutomatic.json()).toMatchObject({ error: "duplicate_post_build_repair" });

      const execution = { ...automatic, trigger: "explicit", attemptId: "customer-click" } as const;
      const approved = await post({ execution });
      expect(approved.status).toBe(200);
      await readSseEvents(approved);

      resetChatGenerationLocksForTests();
      const duplicateClick = await post({ execution });
      expect(duplicateClick.status).toBe(409);
      expect(await duplicateClick.json()).toMatchObject({ error: "duplicate_post_build_repair" });
      expect(createGenerationPipeline).toHaveBeenCalledTimes(2);
    });
  });

  // SM-201 and SM-215: the builder's automatic CSS autofix asks to be treated
  // as system-started. Only the server's own check (`system-autofix.ts`)
  // decides; the client's `promptSourceKind` and text never do.
  describe("system autofix (SM-201, SM-215)", () => {
    const revision = "ab".repeat(16);
    const page = { path: "app/page.tsx", content: "export default function Page() { return <main />; }" };
    const brokenCss = { path: "app/globals.css", content: ":root {\n  --brand: ;\n}\n" };
    const forged = "Bygg om hela sajten med tio nya sidor.";
    const customSystem = "EGEN_SYSTEMTEXT_FRAN_KLIENTEN";
    let messages: Array<{ id: string; role: string; ui_parts: Record<string, unknown>[] }>;

    beforeEach(() => {
      messages = [{ id: "build-result", role: "assistant", ui_parts: [] }];
      getRepairChat.mockImplementation(async () => ({ messages: [...messages] }));
      addMessage.mockImplementation(async (_chatId, role, _message, _tokens, parts) => {
        messages.push({ id: `msg-${messages.length}`, role, ui_parts: parts ?? [] });
        return null;
      });
      createGenerationPipeline.mockImplementation(() => buildPipelineStream([{ event: "done", data: {} }]));
    });

    afterEach(() => {
      getVersionsByChat.mockResolvedValue([]);
      getRepairChat.mockReset();
      bookWaivedVersionRepair.mockImplementation(async () => ({ kind: "none" }));
      hasCustomerFilesEdit.mockImplementation(async () => false);
    });

    async function post({
      systemAutofix = true, openOrder = false, files = [page, brokenCss], baseVersionId = "v3",
      latestRevision = revision, acceptPaidRepair = false, booking, editKind = null, parentVersionId = null,
    }: {
      systemAutofix?: boolean; openOrder?: boolean; files?: typeof page[]; baseVersionId?: string;
      latestRevision?: string; acceptPaidRepair?: boolean; booking?: Record<string, unknown>;
      editKind?: string | null; parentVersionId?: string | null;
    } = {}) {
      bookWaivedVersionRepair.mockImplementation(async () => booking ?? { kind: "none", openOrder });
      const latest = {
        id: "v3", files_revision: latestRevision, edit_kind: editKind, parent_version_id: parentVersionId,
        message_id: "build-result",
      };
      getVersionsByChat.mockResolvedValue([latest]);
      resolveFollowUpPreviousBase.mockResolvedValue({
        versionId: baseVersionId, filesRevision: revision, selectedDossierEnvKeys: [], files,
      });
      const { sendMessageSchema } = await vi.importActual<typeof import("@/lib/validations/chat-schemas")>("@/lib/validations/chat-schemas");
      sendMessageSchemaSafeParse.mockImplementationOnce((body) => sendMessageSchema.safeParse(body));
      return POST(new Request("https://example.test/api/engine/chats/chat_1/stream", {
        method: "POST",
        body: JSON.stringify({
          message: forged,
          system: customSystem,
          meta: {
            engineBaseVersionId: baseVersionId, promptSourceKind: "autofix",
            ...(systemAutofix && { systemAutofix: true }),
            ...(acceptPaidRepair && { acceptPaidRepair: true }),
          },
        }),
      }), { params: Promise.resolve({ chatId: "chat_1" }) });
    }
    const exemptFromBlock = () => prepareGenerationCredits.mock.calls.at(-1)?.[4];
    const recorderInput = () => createUnbilledOrderRecorder.mock.calls.at(-1)?.[1];
    const customInstructions = () =>
      (resolveOrchestrationBase.mock.calls.at(-1)?.[0] as { customInstructions?: string } | undefined)?.customInstructions;
    const receipt = { type: "sajtmaskin-system-autofix", versionId: "v3", filesRevision: revision };
    const freeRepair = {
      kind: "booked",
      repair: { versionId: "v3", paid: false, wrapCommit: (commit: unknown) => commit, noteOurFault: () => {}, finish: async () => {} },
    };

    it("runs a verified autofix of an open order with the server's own prompt, outside the block and every cap", async () => {
      const response = await post({ openOrder: true });
      expect(response.status).toBe(200);
      await readSseEvents(response);
      expect(exemptFromBlock()).toEqual({ qualityGateBuildBlock: false, ourCostBuildBlock: false });
      // The second correction round on #2244: no cap, but its ending without
      // a version goes to the journal.
      expect(recorderInput()).toMatchObject({ counts: false, journalOnly: true });
      expect(hasCustomerFilesEdit).toHaveBeenCalledWith(["v3"]);
      const { prompt } = createGenerationPipeline.mock.calls[0][0];
      expect(prompt).toContain("[css] app/globals.css:2:2 empty-value");
      // Only what the server derives itself: never the files' text.
      expect(prompt).not.toContain("empty-value (--brand)");
      expect(prompt).not.toContain(forged);
      expect(customInstructions()).toBeUndefined();
      expect(addMessage).toHaveBeenCalledWith(
        "chat_1", "user", expect.stringContaining("AUTO-FIX REQUEST"), undefined, expect.arrayContaining([receipt]),
      );
    });

    // SM-215 and the coordinator's decision 2026-12-14: the customer did not
    // start it, so it counts toward no cap; a closed order is still a build
    // start for the block.
    it("counts a verified autofix of a closed order toward no cap, and still asks the block", async () => {
      await readSseEvents(await post());
      expect(exemptFromBlock()).toEqual({ qualityGateBuildBlock: true, ourCostBuildBlock: false });
      expect(recorderInput()).toMatchObject({ counts: false, journalOnly: true });
      expect(createGenerationPipeline.mock.calls[0][0].prompt).not.toContain(forged);
    });

    // The second correction round on #2244 (fynd, påverkan 3): the newest
    // revision must come from our own generation or repair. A customer who
    // made it herself (a quick edit, a save through /files) gets nothing run.
    it.each([
      ["a quick edit", { editKind: "quick_edit" }, false],
      ["a restored version", { editKind: "restore" }, false],
      ["the customer's own save through /files", {}, true],
    ])("answers 409 without running when the newest revision is %s", async (_label, changes, customerEdited) => {
      hasCustomerFilesEdit.mockImplementation(async () => customerEdited);
      const response = await post({ openOrder: true, ...changes });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ reason: "system_autofix_unverified" });
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(prepareGenerationCredits).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
    });

    it("answers 409 without running when the forked-from version carries the customer's save", async () => {
      hasCustomerFilesEdit.mockImplementation(async (ids) => ids.includes("v2"));
      const response = await post({ openOrder: true, parentVersionId: "v2" });
      expect(response.status).toBe(409);
      expect(hasCustomerFilesEdit).toHaveBeenCalledWith(["v3", "v2"]);
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("never verifies when the record of the customer's saves cannot be read: 409, nothing runs", async () => {
      hasCustomerFilesEdit.mockRejectedValue(new Error("db blink"));
      const response = await post({ openOrder: true });
      expect(response.status).toBe(409);
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
    });

    // SM-201: the forgery case. An own client labels its free text as an
    // autofix of a version whose order is still open, without the flag.
    it("treats an own client's autofix of an open order without the flag as the customer's build start", async () => {
      await readSseEvents(await post({ openOrder: true, systemAutofix: false }));
      expect(exemptFromBlock()).toEqual({ qualityGateBuildBlock: true, ourCostBuildBlock: true });
      expect(recorderInput()).toMatchObject({ counts: true, journalOnly: false });
      expect(createGenerationPipeline.mock.calls[0][0].prompt).toContain(forged);
      expect(customInstructions()).toBe(customSystem);
      expect(messages.flatMap((message) => message.ui_parts)).not.toContainEqual(receipt);
    });

    // Fynd 3 on #2244: a turn shaped as the automatic fix that the server
    // cannot verify runs nothing, so it never becomes the customer's turn
    // with the client's text.
    it.each([
      ["no CSS error the server can see", { files: [page] }],
      ["a version that is not the newest", { baseVersionId: "v2" }],
      ["a newer revision between the reads", { latestRevision: "cd".repeat(16) }],
    ])("answers 409 without running when the flag meets %s", async (_label, changes) => {
      const response = await post({ openOrder: true, ...changes });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ reason: "system_autofix_unverified" });
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(prepareGenerationCredits).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
    });

    it("refuses a blocked account's forged autofix of an open order with 403 before any work", async () => {
      const actual = await vi.importActual<typeof import("@/lib/credits/generation-admission")>("@/lib/credits/generation-admission");
      const reopensAt = new Date("2026-12-14T09:30:00.000Z");
      prepareGenerationCredits.mockImplementationOnce(async (...args: Parameters<typeof actual.prepareGenerationCredits>) =>
        args[4]?.qualityGateBuildBlock
          ? { ok: false, cost: 0, response: actual.qualityGateBuildBlockResponse({ blocked: true, rejections: 3, reopensAt }) }
          : actual.prepareGenerationCredits(...args));
      const response = await post({ systemAutofix: false, openOrder: true });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "quality_gate_build_block", limitReached: true });
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
    });

    // B1 on #2290: the guard on our cost refuses the customer's build start
    // after ten stops on our install tooling, with 409 before any work.
    it("passes the guard's build-start refusal through as 409 before any work", async () => {
      const actual = await vi.importActual<typeof import("@/lib/credits/quality-gate-build-block")>(
        "@/lib/credits/quality-gate-build-block");
      const reopensAt = new Date("2026-12-14T09:30:00.000Z");
      prepareGenerationCredits.mockImplementationOnce(async (...args: unknown[]) => {
        expect(args[4]).toEqual({ qualityGateBuildBlock: true, ourCostBuildBlock: true });
        return { ok: false, cost: 0, response: actual.ourCostBuildBlockResponse({ scope: "build", runs: 10, reopensAt }) };
      });
      const response = await post({ systemAutofix: false, openOrder: true });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "our_cost_retry_limit", reason: "our_cost_retry_limit",
        retryable: false, reopensAt: reopensAt.toISOString() });
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
    });

    it("verifies one system autofix per version and revision; a replay runs nothing", async () => {
      await readSseEvents(await post({ openOrder: true }));
      expect(recorderInput()).toMatchObject({ counts: false, journalOnly: true });
      resetChatGenerationLocksForTests();
      const replay = await post({ openOrder: true });
      expect(replay.status).toBe(409);
      expect(createGenerationPipeline).toHaveBeenCalledOnce();
    });

    it("never verifies when the chat's history cannot be read: 409, nothing runs", async () => {
      getRepairChat.mockRejectedValue(new Error("db blink"));
      const response = await post({ openOrder: true });
      expect(response.status).toBe(409);
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
    });

    // Fynd 4 on #2244: the paid-repair offer resends the automatic fix's
    // options; a paid repair the customer accepted is never the system's.
    it("ignores the flag on a paid repair the customer accepted: the customer's own order", async () => {
      const response = await post({ openOrder: true, acceptPaidRepair: true });
      expect(response.status).toBe(200);
      await readSseEvents(response);
      expect(exemptFromBlock()).toEqual({ qualityGateBuildBlock: true, ourCostBuildBlock: true });
      expect(recorderInput()).toMatchObject({ counts: true, journalOnly: false });
      expect(createGenerationPipeline.mock.calls[0][0].prompt).toContain(forged);
      expect(messages.flatMap((message) => message.ui_parts)).not.toContainEqual(receipt);
    });

    // Fynd 4 on #2244: one of the two free repairs after our fault never
    // counted toward a cap, with or without the system's flag. With the flag
    // verified, its ending without a version is still journaled.
    it.each([
      ["with the system's flag", true],
      ["without it", false],
    ])("never counts a free repair of a waived version %s", async (_label, systemAutofix) => {
      const response = await post({ systemAutofix, booking: freeRepair });
      expect(response.status).toBe(200);
      await readSseEvents(response);
      expect(exemptFromBlock()).toEqual({ qualityGateBuildBlock: false, ourCostBuildBlock: false });
      expect(recorderInput()).toMatchObject({ counts: false, journalOnly: systemAutofix });
    });
  });

  describe("explicit hero correction", () => {
    const revision = "12".repeat(16);
    const hero = { kind: "video", url: "https://assets.test/correct.mp4?original=1", placement: "after-title" };
    const head = { id: "v1", files_revision: revision, lifecycle_stage: "design" };
    const correction = { heroCorrectionFilesRevision: revision, engineBaseVersionId: "v1" };
    async function post(meta: object, newestId = "v1", baseRevision = revision) {
      const latest = { ...head, id: newestId };
      getVersionsByChat.mockResolvedValue([latest]);
      resolveFollowUpPreviousBase.mockResolvedValue({
        versionId: "v1", filesRevision: baseRevision, selectedDossierEnvKeys: [],
        files: [{ path: "src/app/page.tsx", content: "export default function Page() {return <main/>}" }],
      });
      const { sendMessageSchema } = await vi.importActual<typeof import("@/lib/validations/chat-schemas")>("@/lib/validations/chat-schemas");
      sendMessageSchemaSafeParse.mockImplementationOnce((body) => sendMessageSchema.safeParse(body));
      createGenerationPipeline.mockReturnValue(buildPipelineStream([{ event: "done", data: {} }]));
      return POST(new Request("https://example.test/api/engine/chats/chat_1/stream", {
        method: "POST", body: JSON.stringify({ message: "Tillämpa mitt heroval på startsidan.", thinking: true, meta }),
      }), { params: Promise.resolve({ chatId: "chat_1" }) });
    }
    afterEach(() => { getVersionsByChat.mockResolvedValue([]); });

    it("uses only the order read from the exact owned base revision", async () => {
      getVersionHeroChoice.mockResolvedValueOnce(hero);
      const response = await post({ ...correction, heroChoice: { kind: "none" }, dossierIds: ["clerk-auth"] });
      expect(response.status).toBe(200);
      await readSseEvents(response);
      expect(getVersionHeroChoice).toHaveBeenCalledWith("chat_1", "user_1", { versionId: "v1", filesRevision: revision }, { versionId: "v1", filesRevision: revision });
      const input = resolveOrchestrationBase.mock.calls[0][0];
      expect(input.generationMode).toBe("followUp");
      expect(input.confirmedHeroCorrection).toEqual(hero);
      expect(input.initBuildChoices).toBeUndefined();
      expect(createGenerationPipeline.mock.calls[0][0].prompt).toContain(hero.url);
      expect(createGenerationPipeline.mock.calls[0][0].prompt).toContain("after the main heading");
    });
    it.each([["v2", revision], ["v1", "34".repeat(16)]])(
      "rejects a stale version or changed file content before lookup or charging (%s, %s)",
      async (newestId, baseRevision) => {
        expect((await post(correction, newestId, baseRevision)).status).toBe(409);
        expect(getVersionHeroChoice).not.toHaveBeenCalled();
        expect(prepareCredits).not.toHaveBeenCalled();
        expect(addMessage).not.toHaveBeenCalled();
      },
    );
    it("rejects a missing receipt or foreign chat without generating", async () => {
      getVersionHeroChoice.mockResolvedValueOnce(undefined);
      expect((await post(correction)).status).toBe(409);
      getEngineChatByIdForRequest.mockResolvedValueOnce(null);
      expect((await post(correction)).status).toBe(404);
      expect(getVersionHeroChoice).toHaveBeenCalledTimes(1);
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });
    it("requires explicit source and latest base revisions for a previous version's order", async () => {
      const source = { versionId: "older", filesRevision: "ab".repeat(16) };
      getVersionHeroChoice.mockResolvedValueOnce(hero);
      const response = await post({ ...correction, heroCorrectionSource: source });
      expect(response.status).toBe(200);
      await readSseEvents(response);
      expect(getVersionHeroChoice).toHaveBeenCalledWith("chat_1", "user_1", { versionId: "v1", filesRevision: revision }, source);
      expect(createGenerationPipeline.mock.calls[0][0].prompt).toContain(hero.url);
      expect((await post({ heroCorrectionSource: source })).status).toBe(409);
      expect((await post({ ...correction, promptSourceKind: "autofix" })).status).toBe(409);
    });
    it("leaves free text and untrusted init metadata on the ordinary follow-up policy", async () => {
      const response = await post({ engineBaseVersionId: "v1", heroChoice: hero });
      expect(response.status).toBe(200);
      await readSseEvents(response);
      expect(getVersionHeroChoice).not.toHaveBeenCalled();
      expect(resolveOrchestrationBase.mock.calls[0][0].confirmedHeroCorrection).toBeUndefined();
      expect(resolveOrchestrationBase.mock.calls[0][0].initBuildChoices).toBeUndefined();
    });
  });

  describe("the first design after answering a guided project's clarification", () => {
    const orderedHero = { kind: "video", url: "https://media.example.se/order-7.mp4", placement: "after-title" };
    const dossiers = ["native-video-embed", "resend-contact-form"];
    async function answer(meta: Record<string, unknown> = {}, built = false) {
      if (built) getVersionsByChat.mockResolvedValueOnce([{ id: "version_1" }]);
      else resolveFollowUpPreviousFiles.mockResolvedValue([]);
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1", project_id: "saved-project", scaffold_id: "landing-page",
        messages: [
          { id: "msg_1", role: "user", content: "Bygg en sida för filmklubben." },
          { id: "msg_2", role: "assistant", content: "Vad heter filmklubben?" },
        ],
      });
      getGuidedChoicesForFirstChat.mockResolvedValueOnce({
        buildTarget: "website", siteType: "landing", pageCount: 2, complexity: "auto",
        style: "auto", colorMode: "dark", tone: "auto",
        hero: orderedHero, variantId: "bold-startup", dossierIds: dossiers,
      });
      const { sendMessageSchema } = await vi.importActual<typeof import("@/lib/validations/chat-schemas")>("@/lib/validations/chat-schemas");
      sendMessageSchemaSafeParse.mockImplementationOnce((body) => sendMessageSchema.safeParse(body));
      createGenerationPipeline.mockReturnValue(buildPipelineStream([{ event: "done", data: {} }]));
      const response = await POST(new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Den heter Skymning. Bygg sidan.", thinking: true, meta }),
      }), { params: Promise.resolve({ chatId: "chat_1" }) });
      if (!response.ok) throw new Error(`Stream returned ${response.status}: ${await response.text()}`);
      await readSseEvents(response);
      return resolveOrchestrationBase.mock.calls[0][0];
    }

    afterEach(() => getGuidedChoicesForFirstChat.mockReset());

    it("recovers the exact order without client choices or a handoff ID after reload", async () => {
      const input = await answer();
      expect(getGuidedChoicesForFirstChat).toHaveBeenCalledWith("saved-project", "chat_1", "user_1");
      expect(input).toMatchObject({
        initBuildChoices: { heroChoice: orderedHero, variantId: "bold-startup", dossierIds: dossiers },
        scaffoldMode: "manual", scaffoldId: "landing-page", colorModeHint: "dark", pageCountHint: 2,
      });
      expect(input.customInstructions).toContain("mörkt färgtema");
    });

    it("recovers the order when the first version lookup failed and a retry confirms an empty chat", async () => {
      getVersionsByChat.mockRejectedValueOnce(new Error("temporary version lookup failure"));
      const input = await answer();
      expect(input.initBuildChoices).toMatchObject({ heroChoice: orderedHero, variantId: "bold-startup", dossierIds: dossiers });
      expect(getVersionsByChat).toHaveBeenCalledTimes(2);
    });

    it("keeps an existing version with unreadable files out of guided initialization", async () => {
      getVersionsByChat.mockRejectedValueOnce(new Error("temporary version lookup failure"))
        .mockResolvedValueOnce([{ id: "version_without_files" }]);
      const input = await answer();
      expect(input.initBuildChoices).toBeUndefined();
      expect(getVersionsByChat).toHaveBeenCalledTimes(2);
    });

    it("continues without another version lookup when the project has no guided order", async () => {
      getVersionsByChat.mockRejectedValueOnce(new Error("temporary version lookup failure"));
      getGuidedChoicesForFirstChat.mockResolvedValueOnce(null);
      const input = await answer();
      expect(input.initBuildChoices).toBeUndefined();
      expect(getVersionsByChat).toHaveBeenCalledTimes(1);
    });

    it.each(["order", "version retry"])("stops before charging or generating when the %s lookup fails", async (lookup) => {
      if (lookup === "order") {
        getGuidedChoicesForFirstChat.mockRejectedValueOnce(new Error("order unavailable"));
      } else {
        getVersionsByChat.mockRejectedValueOnce(new Error("versions unavailable"))
          .mockRejectedValueOnce(new Error("versions still unavailable"));
      }
      await expect(answer()).rejects.toThrow(/Stream returned 503:.*guided_order_unavailable/);
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("honors new explicit choices while preserving unedited fields", async () => {
      const input = await answer({ heroChoice: { kind: "none" }, variantId: "asymmetric-stack", dossierIds: [] });
      expect(input.initBuildChoices).toMatchObject({ heroChoice: { kind: "none" }, variantId: "asymmetric-stack" });
      expect(input.initBuildChoices.dossierIds).toBeUndefined();
      expect(input.pageCountHint).toBe(2);
    });

    it("keeps an existing version on the ordinary follow-up policy", async () => {
      const input = await answer({}, true);
      expect(getGuidedChoicesForFirstChat).not.toHaveBeenCalled();
      expect(input.generationMode).toBe("followUp");
      expect(input.initBuildChoices).toBeUndefined();
    });

    it("rejects a foreign project from the client without consulting its order", async () => {
      await expect(answer({ appProjectId: "someone-elses-project", source: "guided-init" })).rejects.toThrow("Stream returned 403");
      expect(getGuidedChoicesForFirstChat).not.toHaveBeenCalled();
    });
  });

  it("fires a fire-and-forget preview prewarm for a chat with no versions yet", async () => {
    // getVersionsByChat defaults to [] (see hoisted spy) → this generation is
    // treated as the first for the chat, so the prewarm hook fires. The call is
    // fire-and-forget with the chatId; it never blocks or awaits the stream.
    getVersionsByChat.mockResolvedValueOnce([]);
    resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
    resolveChatPreferredVersionId.mockResolvedValue("ver_current");
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Updated</main>" } },
        { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
      ]),
    );
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          engineBaseVersionId: "ver_current",
          engineLatestKnownVersionId: "ver_current",
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Uppdatera hero copy och CTA-knappen men behåll nuvarande design.",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(createGenerationPipeline).toHaveBeenCalled();
    // The selected dossiers are threaded through so the prewarm skeleton's
    // package.json can carry their manifest dependencies.
    expect(prewarmPreviewSession).toHaveBeenCalledWith(
      "chat_1",
      expect.objectContaining({
        leaseKey: expect.stringMatching(/^[a-f0-9]{64}$/),
        selectedDossierIds: expect.any(Array),
      }),
    );
  });

  it("rejects versionless follow-up credits before any prewarm attempt", async () => {
    getVersionsByChat.mockResolvedValueOnce([]);
    resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
    prepareCredits.mockResolvedValueOnce({
      ok: false,
      cost: 10,
      response: new Response(JSON.stringify({ error: "insufficient_credits" }), {
        status: 402,
        headers: { "Content-Type": "application/json" },
      }),
    });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Bygg den första versionen nu." }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(402);
    expect(getVersionsByChat).toHaveBeenCalledWith("chat_1");
    expect(resolveFollowUpPreviousBase).toHaveBeenCalled();
    expect(resolveFollowUpPreviousFiles).toHaveBeenCalled();
    expect(prepareCredits).toHaveBeenCalledWith(
      expect.any(Request),
      "prompt.refine",
      expect.any(Object),
      expect.objectContaining({
        campaignProjectId: "app_proj_1",
        campaignPhase: "continuation",
        campaignChatId: "chat_1",
      }),
    );
    expect(prewarmPreviewSession).not.toHaveBeenCalled();
    expect(createGenerationPipeline).not.toHaveBeenCalled();
  });

  it("leaves a direct-link campaign out of the credit gate above Hög (D5 tier lock)", async () => {
    kostnadsfriQuickTierLocked.mockResolvedValueOnce(true);
    prepareCredits.mockResolvedValueOnce({
      ok: false,
      cost: 10,
      response: new Response(JSON.stringify({ error: "insufficient_credits" }), {
        status: 402,
        headers: { "Content-Type": "application/json" },
      }),
    });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Bygg den första versionen nu." }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(402);
    expect(kostnadsfriQuickTierLocked).toHaveBeenCalledWith({
      projectId: "app_proj_1",
      chatId: "chat_1",
      modelTier: "test-model-id",
    });
    // The campaign account cannot buy, so a refusal still names the campaign
    // project and the builder shows the message instead of the buy dialog (H25).
    expect(prepareCredits).toHaveBeenCalledWith(
      expect.any(Request),
      "prompt.refine",
      expect.any(Object),
      expect.objectContaining({ campaignProjectId: null, campaignRefusalProjectId: "app_proj_1" }),
    );
    expect(createGenerationPipeline).not.toHaveBeenCalled();
  });

  it("does NOT prewarm when authoritative follow-up base files exist despite an empty version lookup", async () => {
    // The broad version-list query is only an additional guard. Actual base
    // files make `hasFollowUpBase` authoritative, so an inconsistent empty
    // list must never restart the established preview workspace.
    getVersionsByChat.mockResolvedValueOnce([]);
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Updated</main>" } },
        { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
      ]),
    );

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Uppdatera hero copy och CTA-knappen men behåll nuvarande design.",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(createGenerationPipeline).toHaveBeenCalled();
    expect(prewarmPreviewSession).not.toHaveBeenCalled();
  });

  describe("campaign first build after Alina's questions", () => {
    const post = () => POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Gör en färdig första version av sajten för Snickarglädje AB." }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const pipeline = () => createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Built</main>" } },
        { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
      ]),
    );

    it("runs the first build as a real init: the server's brief and context reach the generation", async () => {
      // The chat's only version is the draft, which is a reference and never a base.
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_draft", edit_kind: "kostnadsfri_draft" }]);
      resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
      const brief = { projectTitle: "CAMPAIGN_BRIEF_SENTINEL" };
      // The phase's contract: it writes the brief to `parsedMeta`, which is what orchestration reads.
      runCampaignFirstBuildPhase.mockImplementationOnce(async (...args: unknown[]) => {
        (args[0] as { parsedMeta: { brief?: unknown } }).parsedMeta.brief = brief;
        return { brief, context: "## First build for an invited company\nCAMPAIGN_CONTEXT_SENTINEL" };
      });
      pipeline();

      const response = await post();

      expect(response.status).toBe(200);
      expect(runCampaignFirstBuildPhase).toHaveBeenCalledWith(expect.objectContaining({
        chatId: "chat_1",
        projectId: "app_proj_1",
        message: expect.stringContaining("Snickarglädje AB"),
      }));
      expect(resolveOrchestrationBase).toHaveBeenCalledWith(expect.objectContaining({ brief }));
      const prompt = (createGenerationPipeline.mock.calls[0]?.[0] as { prompt: string }).prompt;
      expect(prompt).toContain("Snickarglädje AB");
      expect(prompt).toContain("CAMPAIGN_CONTEXT_SENTINEL");
      // The draft is not handed over as files to edit.
      expect(buildFileContext).not.toHaveBeenCalled();
      // Fel 2 and fynd 3: `byggstart` is written with the customer's turn, in its transaction.
      expect(quickStart.addTurn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        projectId: "app_proj_1", chatId: "chat_1", sessionId: "sess_1", quickStartId: null, firstBuild: true,
      }));
      const userTurn = addMessage.mock.calls.find(([, role]) => role === "user");
      expect(userTurn?.[5]).toBe(quickStart.turnTx);
      expect(quickStart.admit).not.toHaveBeenCalled();
    });

    // B9, finding 3 on #2216: Företagsuppgifter are read once for the first
    // build; the code generation's block gets the value the rule and brief got.
    it.each([
      { facts: { contact: { phone: "031-12 34 56", email: null, orgNumber: null, address: null } } },
      { facts: null },
    ])("hands the phase's Företagsuppgifter to the code generation without a second read (%j)", async ({ facts }) => {
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_draft", edit_kind: "kostnadsfri_draft" }]);
      resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
      businessFacts.mockResolvedValue({ contact: { phone: "STALE", email: null, orgNumber: null, address: null } });
      runCampaignFirstBuildPhase.mockResolvedValueOnce({ brief: null, context: "## First build", confirmedFacts: facts });
      pipeline();
      try {
        expect((await post()).status).toBe(200);
        expect(businessFacts).not.toHaveBeenCalled();
        expect(resolveOrchestrationBase).toHaveBeenCalledWith(expect.objectContaining({ businessFacts: facts }));
      } finally {
        businessFacts.mockReset().mockResolvedValue(null);
      }
    });

    it("reads the interpretation from the campaign brief instead of making a call of its own", async () => {
      // Spår E:s 30 kampanjbyggen: the phase dropped the brief's interpretation,
      // so the handler made its own interpretation call (8 s limit), which
      // timed out on 8 of 30 first builds in shadow.
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_draft", edit_kind: "kostnadsfri_draft" }]);
      resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
      const customerIntent = {
        subject: { description: "Snickeri", evidence: "Snickarglädje AB" },
        requested: [], excluded: [], preserve: [], references: [],
      };
      const brief = { projectTitle: "CAMPAIGN_BRIEF_SENTINEL", customerIntent };
      const rawIntent = { version: 2, claims: "RAW_V2_SENTINEL" };
      runCampaignFirstBuildPhase.mockImplementationOnce(async (...args: unknown[]) => {
        (args[0] as { parsedMeta: { brief?: unknown } }).parsedMeta.brief = brief;
        return { brief, context: "## First build for an invited company", interpretationCandidate: rawIntent };
      });
      pipeline();

      const response = await post();

      expect(response.status).toBe(200);
      expect(vi.mocked(tryGenerateCustomerIntent)).not.toHaveBeenCalled();
      expect(resolveOrchestrationBase).toHaveBeenCalledWith(expect.objectContaining({
        brief,
        customerIntent: expect.objectContaining({ subject: customerIntent.subject }),
        interpretationCandidate: { value: rawIntent, source: "brief" },
      }));
    });

    // D2, F2 on #2163: when the turn still makes its own call and it fails,
    // the reason joins the brief's raw candidate; the candidate is kept.
    it("keeps the campaign brief's candidate when the turn's own call fails, and adds why", async () => {
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_draft", edit_kind: "kostnadsfri_draft" }]);
      resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
      const brief = { projectTitle: "CAMPAIGN_BRIEF_SENTINEL" };
      const rawIntent = { version: 2, claims: "RAW_V2_SENTINEL" };
      runCampaignFirstBuildPhase.mockImplementationOnce(async (...args: unknown[]) => {
        (args[0] as { parsedMeta: { brief?: unknown } }).parsedMeta.brief = brief;
        return { brief, context: "## First build for an invited company", interpretationCandidate: rawIntent };
      });
      vi.mocked(tryGenerateCustomerIntent).mockImplementationOnce(async (params) => {
        params.onInterpretationFailure?.("timeout");
        return null;
      });
      pipeline();

      const response = await post();

      expect(response.status).toBe(200);
      expect(vi.mocked(tryGenerateCustomerIntent)).toHaveBeenCalledOnce();
      expect(resolveOrchestrationBase).toHaveBeenCalledWith(expect.objectContaining({
        interpretationCandidate: { value: rawIntent, source: "brief", failure: "timeout" },
      }));
    });

    it("builds on without the brief when it ran out, and saves why on the build's prompt log", async () => {
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_draft", edit_kind: "kostnadsfri_draft" }]);
      resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
      const briefOutcome = { applied: false, missing: "timeout", durationMs: 150_000, limitMs: 150_000 };
      runCampaignFirstBuildPhase.mockResolvedValueOnce({ brief: null, briefOutcome, context: "## First build for an invited company" });
      pipeline();

      const response = await post();

      expect(response.status).toBe(200);
      expect(createGenerationPipeline).toHaveBeenCalled();
      expect(createPromptLog).toHaveBeenCalledWith(expect.objectContaining({
        event: "follow_up",
        chatId: "chat_1",
        meta: expect.objectContaining({ campaignBrief: briefOutcome }),
      }));
    });

    it("keeps the build going on the message alone when no invitation points at the chat", async () => {
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_draft", edit_kind: "kostnadsfri_draft" }]);
      resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
      runCampaignFirstBuildPhase.mockResolvedValueOnce(null);
      pipeline();

      const response = await post();

      expect(response.status).toBe(200);
      const prompt = (createGenerationPipeline.mock.calls[0]?.[0] as { prompt: string }).prompt;
      expect(prompt).toContain("Snickarglädje AB");
      expect(prompt).not.toContain("First build for an invited company");
      const followUpLog = createPromptLog.mock.calls.find(([entry]) => (entry as { event?: string }).event === "follow_up")?.[0] as { meta?: unknown };
      expect(followUpLog?.meta).not.toHaveProperty("campaignBrief");
      expect(quickStart.addTurn).not.toHaveBeenCalled();
      // An ordinary turn: written on its own, outside the start's transaction.
      expect(addMessage.mock.calls.find(([, role]) => role === "user")).toHaveLength(5);
    });

    it("stops before the user row and the generation when the invitation's draft cannot be read", async () => {
      // The user row is what the campaign's free-build guard counts, so a stop
      // before it is our fault and never the customer's failed attempt.
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_draft", edit_kind: "kostnadsfri_draft" }]);
      resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
      runCampaignFirstBuildPhase.mockResolvedValueOnce(
        Response.json({ error: "Tillfälligt fel", code: "campaign_draft_unavailable" }, { status: 503 }),
      );
      pipeline();

      const response = await post();

      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: "campaign_draft_unavailable" });
      expect(addMessage).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(quickStart.addTurn).not.toHaveBeenCalled();
    });

    it("leaves later turns alone once a real build is the base", async () => {
      getVersionsByChat.mockResolvedValueOnce([
        { id: "ver_built", edit_kind: null },
        { id: "ver_draft", edit_kind: "kostnadsfri_draft" },
      ]);
      pipeline();

      const response = await post();

      expect(response.status).toBe(200);
      expect(runCampaignFirstBuildPhase).not.toHaveBeenCalled();
    });

    const withMeta = (meta: Record<string, unknown>) =>
      sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
        success: true,
        data: {
          message: typeof body.message === "string" ? body.message : "",
          attachments: [],
          modelId: "test-model-id",
          thinking: true,
          imageGenerations: true,
          system: "",
          designSystemId: null,
          meta: { appProjectId: "app_proj_1", ...meta },
        },
      }));

    it.each([
      ["a repair of the draft, which would overwrite it with a build from nothing", { promptSourceKind: "autofix", engineBaseVersionId: "ver_draft" }],
      ["an integration build on the draft", { lifecycleStage: "integrations", engineBaseVersionId: "ver_draft" }],
    ])("refuses %s while the draft is all the chat has", async (_name, meta) => {
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_draft", edit_kind: "kostnadsfri_draft" }]);
      resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
      withMeta(meta);

      const response = await post();

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: "draft_needs_first_build" });
      expect(runCampaignFirstBuildPhase).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(prepareCredits).not.toHaveBeenCalled();
    });

    it("refuses a repair aimed at the draft also when a built version is the base", async () => {
      getVersionsByChat.mockResolvedValueOnce([
        { id: "ver_built", edit_kind: null },
        { id: "ver_draft", edit_kind: "kostnadsfri_draft" },
      ]);
      withMeta({ promptSourceKind: "autofix", engineBaseVersionId: "ver_draft" });

      const response = await post();

      expect(response.status).toBe(409);
      // The builder shows `message` and reads `reason` as a refusal for good.
      expect(await response.json()).toMatchObject({
        error: "draft_needs_first_build",
        reason: "draft_needs_first_build",
        message: expect.stringContaining("första version"),
      });
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("does not run for a chat without a draft", async () => {
      getVersionsByChat.mockResolvedValueOnce([]);
      resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
      pipeline();

      const response = await post();

      expect(response.status).toBe(200);
      expect(runCampaignFirstBuildPhase).not.toHaveBeenCalled();
    });

    const DRAFT_IMAGE = {
      type: "image" as const,
      url: "data:image/jpeg;base64,RFJBRlRfU0VOVElORUw=",
      filename: "draft-first-screen.jpg",
      mimeType: "image/jpeg",
      purpose: CAMPAIGN_DRAFT_REFERENCE_PURPOSE,
    };
    // What the route hands the own engine's pipeline (`createGenerationPipeline` options).
    const sentReferences = () => {
      const calls = vi.mocked(createOwnEnginePipelineAndGenerationStream).mock.calls;
      expect(calls).toHaveLength(1);
      const references = (calls[0]?.[0] as { pipeline: { referenceAttachments?: Array<{ purpose?: string }> } })
        .pipeline.referenceAttachments;
      expect(Array.isArray(references)).toBe(true);
      return references ?? [];
    };
    const orchestrationInputs = () =>
      resolveOrchestrationBase.mock.calls.map((call) => call[0] as { campaignDraftLeads?: boolean });

    it("carries the draft's picture into the code model's call when the draft leads the first build", async () => {
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_draft", edit_kind: "kostnadsfri_draft" }]);
      resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
      runCampaignFirstBuildPhase.mockImplementationOnce(async (...args: unknown[]) => {
        (args[0] as { parsedMeta: { campaignDraftLead?: unknown } }).parsedMeta.campaignDraftLead = { image: DRAFT_IMAGE };
        return { brief: null, context: "## First build for an invited company" };
      });
      pipeline();

      const response = await post();

      expect(response.status).toBe(200);
      expect(sentReferences()[0]).toEqual(DRAFT_IMAGE);
      expect(orchestrationInputs().some((input) => input.campaignDraftLeads === true)).toBe(true);
    });

    it.each([
      ["a free-text first build", () => {
        getVersionsByChat.mockResolvedValueOnce([]);
        resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
      }],
      ["a free-text app build", () => {
        getVersionsByChat.mockResolvedValueOnce([]);
        resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
        withMeta({ buildIntent: "app" });
      }],
      ["a later turn once a real build is the base", () => {
        getVersionsByChat.mockResolvedValueOnce([
          { id: "ver_built", edit_kind: null },
          { id: "ver_draft", edit_kind: "kostnadsfri_draft" },
        ]);
      }],
      ["a repair of a real build", () => {
        getVersionsByChat.mockResolvedValueOnce([{ id: "ver_built", edit_kind: null }]);
        withMeta({ promptSourceKind: "autofix", engineBaseVersionId: "ver_built" });
      }],
      ["a draft chat no invitation points at", () => {
        getVersionsByChat.mockResolvedValueOnce([{ id: "ver_draft", edit_kind: "kostnadsfri_draft" }]);
        resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
        runCampaignFirstBuildPhase.mockResolvedValueOnce(null);
      }],
    ])("sends no draft picture and no draft lead for %s", async (_name, arrange) => {
      arrange();
      pipeline();

      const response = await post();

      expect(response.status).toBe(200);
      expect(createGenerationPipeline).toHaveBeenCalled();
      expect(sentReferences().some((attachment) => attachment.purpose === CAMPAIGN_DRAFT_REFERENCE_PURPOSE)).toBe(false);
      expect(orchestrationInputs().some((input) => "campaignDraftLeads" in input)).toBe(false);
    });

    // Fynd 1: one build per start, decided under the chat's lock and before the credit gate.
    describe("Alina's start (meta.quickStartId)", () => {
      const START_ID = "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
      const startTurn = () => {
        getVersionsByChat.mockResolvedValueOnce([{ id: "ver_draft", edit_kind: "kostnadsfri_draft" }]);
        resolveFollowUpPreviousFiles.mockResolvedValueOnce([]);
        runCampaignFirstBuildPhase.mockResolvedValueOnce({ brief: null, context: "## First build for an invited company" });
        withMeta({ quickStartId: START_ID });
        pipeline();
      };

      it.each([
        ["taken", "Bygget har redan startats. Följ det i chatten här i byggaren."],
        ["not_found", "Starten hittades inte. Skissen finns kvar här i byggaren."],
      ])("refuses a %s start with 409 quick_start_taken before the credit gate, the turn and the build", async (admission, message) => {
        startTurn();
        quickStart.admit.mockResolvedValueOnce(admission);

        const response = await post();

        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({ error: "quick_start_taken", reason: "quick_start_taken", message });
        expect(quickStart.admit).toHaveBeenCalledExactlyOnceWith({ id: START_ID, projectId: "app_proj_1", chatId: "chat_1" });
        expect(prepareCredits).not.toHaveBeenCalled();
        expect(runCampaignFirstBuildPhase).not.toHaveBeenCalled();
        expect(addMessage).not.toHaveBeenCalled();
        expect(quickStart.addTurn).not.toHaveBeenCalled();
        expect(createGenerationPipeline).not.toHaveBeenCalled();
      });

      it("admits the start's turn before the credit gate and writes it in the start's transaction", async () => {
        startTurn();

        const response = await post();

        expect(response.status).toBe(200);
        expect(quickStart.admit.mock.invocationCallOrder[0]).toBeLessThan(prepareCredits.mock.invocationCallOrder[0]);
        expect(quickStart.addTurn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          projectId: "app_proj_1", chatId: "chat_1", quickStartId: START_ID, firstBuild: true,
        }));
        expect(addMessage.mock.calls.find(([, role]) => role === "user")?.[5]).toBe(quickStart.turnTx);
        expect(createGenerationPipeline).toHaveBeenCalled();
      });

      it("refuses the turn when another turn of the start got in first after all", async () => {
        startTurn();
        quickStart.addTurn.mockResolvedValueOnce("taken");

        const response = await post();

        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          reason: "quick_start_taken", message: "Bygget har redan startats. Följ det i chatten här i byggaren.",
        });
        expect(createGenerationPipeline).not.toHaveBeenCalled();
      });

      // Fynd 3: the turn and its step row fail together, and nothing builds without them.
      it("stops before the build when the turn's transaction fails", async () => {
        startTurn();
        quickStart.addTurn.mockRejectedValueOnce(new Error("db down"));

        const response = await post();

        expect(response.ok).toBe(false);
        expect(addMessage).not.toHaveBeenCalled();
        expect(createGenerationPipeline).not.toHaveBeenCalled();
      });
    });
  });

  it("does NOT prewarm a follow-up that already has versions", async () => {
    // A real follow-up (>=1 existing version) already has a warm workspace on
    // the preview host, so the prewarm hook must be skipped.
    getVersionsByChat.mockResolvedValueOnce([{ id: "ver_current" }]);
    resolveChatPreferredVersionId.mockResolvedValue("ver_current");
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Updated</main>" } },
        { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
      ]),
    );
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          engineBaseVersionId: "ver_current",
          engineLatestKnownVersionId: "ver_current",
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Uppdatera hero copy och CTA-knappen men behåll nuvarande design.",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(createGenerationPipeline).toHaveBeenCalled();
    expect(prewarmPreviewSession).not.toHaveBeenCalled();
  });

  it("does NOT prewarm when the version lookup throws (fail-open must not look like a new chat)", async () => {
    // A transient DB/repo error makes existingVersionsForChat fall back to []
    // (fail-open). That empty array must NOT be treated as "new chat" — an
    // established follow-up would otherwise get its warm preview workspace
    // restarted with the baseline skeleton.
    getVersionsByChat.mockRejectedValueOnce(new Error("db down"));
    resolveChatPreferredVersionId.mockResolvedValue("ver_current");
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Updated</main>" } },
        { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
      ]),
    );
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          engineBaseVersionId: "ver_current",
          engineLatestKnownVersionId: "ver_current",
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Uppdatera hero copy och CTA-knappen men behåll nuvarande design.",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(createGenerationPipeline).toHaveBeenCalled();
    expect(prewarmPreviewSession).not.toHaveBeenCalled();
  });

  it("allows a deliberate edit of an older version (no 409) when the client is up to date", async () => {
    // base is an older version, but the client's known-latest matches the
    // server's preferred — i.e. the user deliberately picked an older version.
    resolveChatPreferredVersionId.mockResolvedValue("ver_new");
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Edited older</main>" } },
        { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
      ]),
    );
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          engineBaseVersionId: "ver_old",
          engineLatestKnownVersionId: "ver_new",
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Uppdatera hero copy och CTA-knappen men behåll nuvarande design.",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(createGenerationPipeline).toHaveBeenCalled();
  });

  it("gates F3 readiness against the build base (preferred) when only parentVersionId is sent", async () => {
    // Post-#351 hardening: `parentVersionId` is lineage-only — the generation
    // builds from `engineBaseVersionId ?? preferred`. When the meta omits
    // `engineBaseVersionId`, the readiness gate must inspect the preferred
    // version (the actual build base), never the parentVersionId.
    resolveChatPreferredVersionId.mockResolvedValue("ver_preferred");
    checkTier3ReadinessForVersion.mockResolvedValue({
      ok: false,
      reason: "missing_env",
      readiness: {
        ready: false,
        missingByIntegration: { stripe: ["STRIPE_SECRET_KEY"] },
      },
    });
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          lifecycleStage: "integrations",
          parentVersionId: "ver_parent_no_integrations",
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Bygg integrationer nu." }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(412);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.error).toBe("tier3_env_not_ready");
    expect(checkTier3ReadinessForVersion).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: "ver_preferred" }),
    );
    expect(createGenerationPipeline).not.toHaveBeenCalled();
  });

  it("refuses a direct F3 LLM stream when the build spec has no required real build keys", async () => {
    resolveChatPreferredVersionId.mockResolvedValue("ver_f2_exact");
    checkTier3ReadinessForVersion.mockResolvedValue({
      ok: true,
      spec: {
        requirements: [
          {
            requiredRealEnvKeys: [],
            featureRuntimeEnvKeys: ["OPENAI_API_KEY"],
          },
        ],
      },
    });
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          lifecycleStage: "integrations",
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Bygg integrationer nu." }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      error: "f3_deterministic_release_required",
      ready: false,
      action: "deterministic_release",
      parentVersionId: "ver_f2_exact",
    });
    expect(createGenerationPipeline).not.toHaveBeenCalled();
    expect(resolveOrchestrationBase).not.toHaveBeenCalled();
    expect(prewarmPreviewSession).not.toHaveBeenCalled();
  });

  it("does not fall back when an explicit F3 base belongs to another chat", async () => {
    getVersionById.mockResolvedValue({
      id: "ver_foreign",
      chat_id: "chat_other",
    });
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          lifecycleStage: "integrations",
          engineBaseVersionId: "ver_foreign",
          parentVersionId: "ver_foreign",
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Bygg integrationer nu." }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: "f3_base_version_not_found",
      parentVersionId: "ver_foreign",
    });
    expect(resolveChatPreferredVersionId).not.toHaveBeenCalled();
    expect(createGenerationPipeline).not.toHaveBeenCalled();
  });

  it("blocks F3 stream start when the gate reports product_postcheck_blocked (Codex P1 r5)", async () => {
    // The Product Postcheck block must hold on BOTH F3 entry points — a
    // client that skips finalize-design and posts straight to /stream with
    // lifecycleStage: "integrations" hits the same shared gate.
    resolveChatPreferredVersionId.mockResolvedValue("ver_preferred");
    checkTier3ReadinessForVersion.mockResolvedValue({
      ok: false,
      reason: "product_postcheck_blocked",
    });
    sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
      success: true,
      data: {
        message: typeof body.message === "string" ? body.message : "",
        attachments: [],
        modelId: "test-model-id",
        thinking: true,
        imageGenerations: true,
        system: "",
        designSystemId: null,
        meta: {
          appProjectId: "app_proj_1",
          lifecycleStage: "integrations",
        },
      },
    }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Bygg integrationer nu." }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.error).toBe("product_postcheck_blocked");
    expect(createGenerationPipeline).not.toHaveBeenCalled();
    expect(prewarmPreviewSession).not.toHaveBeenCalled();
  });

  it("finalizes a follow-up generation and emits done output for a scoped edit", async () => {
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        {
          event: "content",
          data: { text: "<main>Updated follow-up</main>" },
        },
        {
          event: "done",
          data: { promptTokens: 7, completionTokens: 13 },
        },
      ]),
    );

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Uppdatera hero copy och CTA-knappen men behåll nuvarande design.",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(createGenerationPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        abortSignal: expect.any(AbortSignal),
      }),
    );

    const events = await readSseEvents(response);
    const doneEvent = events.find((event) => event.event === "done");

    expect(doneEvent?.data).toMatchObject({
      chatId: "chat_1",
      versionId: "ver_2",
      messageId: "msg_2",
      previewUrl: null,
      previewBlocked: false,
      verificationBlocked: false,
      previewBlockingReason: null,
    });
    expect(finalizeOrHandleEmptyGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        emptyGenerationReason: "done_empty_output",
        finalizeParams: expect.objectContaining({
          chatId: "chat_1",
          accumulatedContent: "<main>Updated follow-up</main>",
          model: "gpt-5.4",
          previousFiles: [
            expect.objectContaining({
              path: "src/app/page.tsx",
            }),
          ],
          previousVersionId: "ver_resolved",
          previousSelectedDossierEnvKeys: ["RESEND_API_KEY"],
        }),
      }),
    );
    expect(buildGenerationInputPackage).toHaveBeenCalledTimes(1);
    expect(writeOrchestrationDynamicDump).toHaveBeenCalledTimes(1);
  });

  it("uses the richer follow-up file context for capability-heavy visual edits", async () => {
    await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Lägg till en klickbar karusell med klockor och en 3D-figur som skjuter laser över hero-sektionen.",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(buildFileContext).toHaveBeenCalledWith(
      expect.objectContaining({
        maxChars: 72_000,
        includeContents: true,
        maxFilesWithContent: 6,
        includeStructuralInventory: true,
      }),
    );
  });

  it("ignores persisted scaffold lock for clear-redesign follow-ups in auto mode", async () => {
    getEngineChatByIdForRequest.mockResolvedValueOnce({
      id: "chat_1",
      project_id: "app_proj_1",
      scaffold_id: "scaffold_locked",
      messages: [],
      orchestration_snapshot: null,
    });
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        {
          event: "content",
          data: { text: "<main>Redesigned follow-up</main>" },
        },
        {
          event: "done",
          data: { promptTokens: 9, completionTokens: 15 },
        },
      ]),
    );

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Gör om från grunden med mörk editorial stil och ny layout.",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(resolveOrchestrationBase).toHaveBeenCalledWith(
      expect.objectContaining({
        persistedScaffoldId: "scaffold_locked",
        generationMode: "followUp",
        ignorePersistedScaffoldForMatch: true,
      }),
    );
  });

  it("keeps the scaffold on a factual Alina order that preserves design", async () => {
    const { sendMessageSchema } = await vi.importActual<typeof import("@/lib/validations/chat-schemas")>("@/lib/validations/chat-schemas");
    sendMessageSchemaSafeParse.mockImplementationOnce((payload) => sendMessageSchema.safeParse(payload));
    getEngineChatByIdForRequest.mockResolvedValueOnce({
      id: "chat_1",
      project_id: "app_proj_1",
      scaffold_id: "landing-page",
      messages: [],
      orchestration_snapshot: { variantId: "warm-local" },
    });
    const originalCustomerPrompt =
      "Ändra priset till 790 kr och öppettiderna till 11–19. Behåll struktur, design, bilder och länkar exakt som nu.";
    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Gör om hela sajten från grunden med ny stil. Uppdatera priset.",
          meta: { buildOrder: {
            originalCustomerPrompt,
            agentCustomerTurnId: "customer-turn",
            agentActionId: "agent-action",
          } },
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(tryGenerateServerAutoBrief).not.toHaveBeenCalled();
    expect(resolveOrchestrationBase).toHaveBeenCalledWith(
      expect.objectContaining({
        originalCustomerPrompt,
        followUpIntent: "clear-refine",
        persistedScaffoldId: "landing-page",
        persistedVariantId: "warm-local",
        ignorePersistedScaffoldForMatch: false,
      }),
    );
  });

  // 5-4 / F1: the clear-redesign delta-brief is generated (tryGenerateServerAutoBrief)
  // but must actually reach orchestrate. Before the fix `metaBrief` was computed,
  // logged, then dropped — orchestrate fell back to the snapshot brief.
  it.each([
    "Gör om från grunden med mörk editorial stil och ny layout.",
    "I stället för att behålla nuvarande design vill jag ha en helt ny stil.",
    "I stället för att behålla nuvarande design: byt till mörkt tema.",
    "I stället för att behålla vår nuvarande design vill jag ha en helt ny stil.",
  ])("unlocks the scaffold and routes the generated delta-brief into orchestration (%s)", async (message) => {
    // Snapshot carries a recognizable base brief so the assertion can prove the
    // fresh delta — not the snapshot fallback — is what reaches orchestrate.
    const snapshot = {
      briefSummary: {
        projectTitle: "SNAPSHOT_BASE_BRIEF",
        requestedCapabilities: ["contact-form"],
      },
    };
    getEngineChatByIdForRequest.mockResolvedValueOnce({
      id: "chat_1",
      project_id: "app_proj_1",
      scaffold_id: "scaffold_locked",
      messages: [],
      orchestration_snapshot: snapshot,
    });
    const deltaBrief = {
      projectTitle: "DELTA_REDESIGN_SENTINEL",
      visualDirection: { styleKeywords: ["dark", "editorial"] },
    };
    vi.mocked(tryGenerateServerAutoBrief).mockResolvedValueOnce(
      { brief: deltaBrief, modelUsed: "test-delta-model" } as unknown as Awaited<
        ReturnType<typeof tryGenerateServerAutoBrief>
      >,
    );
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Redesigned</main>" } },
        { event: "done", data: { promptTokens: 9, completionTokens: 15 } },
      ]),
    );

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    expect(tryGenerateServerAutoBrief).toHaveBeenCalledTimes(1);
    expect(resolveOrchestrationBase).toHaveBeenCalledWith(
      expect.objectContaining({
        followUpIntent: "clear-redesign",
        persistedScaffoldId: "scaffold_locked",
        ignorePersistedScaffoldForMatch: true,
        brief: deltaBrief,
      }),
    );
  });

  // Ägarbeslut 2026-12-12 («ja 2»): the Fixa button, Alina's request_repair
  // and the automatic autofix all send this autofix, which overwrites its base
  // version. On a version waived after our fault it is booked before the
  // credit gate and counts against the same cap as the manual repair route.
  describe("autofix on a version waived after our fault", () => {
    const post = (message = "Laga byggfelet i den här versionen.") => POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    /**
     * One waived version's booking ledger, as `bookStreamInterruptionRepair`
     * keeps it under the marker's row lock, with the real per-request rule
     * (`trackWaivedVersionRepair`) giving bookings back.
     */
    const ledger = () => {
      const slots = { free: new Set<string>(), booked: [] as string[] };
      bookWaivedVersionRepair.mockImplementation(async (...args: unknown[]) => {
        const { claimKey, acceptPaid } = args[0] as { claimKey: string; acceptPaid: boolean };
        const paid = slots.free.size >= STREAM_INTERRUPTION_FREE_REPAIRS;
        if (paid && !acceptPaid) return { kind: "refused", response: streamInterruptionRepairCapResponse() };
        if (!paid) slots.free.add(claimKey);
        slots.booked.push(claimKey);
        return {
          kind: "booked",
          repair: trackWaivedVersionRepair({
            versionId: "ver_built",
            paid,
            release: async () => { slots.free.delete(claimKey); },
          }),
        };
      });
      return slots;
    };
    afterEach(() => {
      bookWaivedVersionRepair.mockImplementation(async () => ({ kind: "none" }));
    });
    const autofix = (meta: Record<string, unknown> = {}) => {
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_built", edit_kind: null }]);
      sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
        success: true,
        data: {
          message: typeof body.message === "string" ? body.message : "",
          attachments: [],
          modelId: "test-model-id",
          thinking: true,
          imageGenerations: true,
          system: "",
          designSystemId: null,
          meta: { appProjectId: "app_proj_1", promptSourceKind: "autofix", engineBaseVersionId: "ver_built", ...meta },
        },
      }));
    };
    const booked = (paid: boolean) => {
      const repair = {
        versionId: "ver_built",
        paid,
        wrapCommit: vi.fn((commit: unknown) => commit),
        noteOurFault: vi.fn(),
        finish: vi.fn(async (_outcome: { admitted: boolean }) => {}),
      };
      bookWaivedVersionRepair.mockResolvedValueOnce({ kind: "booked", repair });
      return repair;
    };
    const pipeline = () => createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Repaired</main>" } },
        { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
      ]),
    );

    it("refuses a repair past the free ones before the credit gate and before any work", async () => {
      autofix();
      bookWaivedVersionRepair.mockResolvedValueOnce({ kind: "refused", response: streamInterruptionRepairCapResponse() });

      const response = await post();

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ reason: "repair_cap_reached", paidRepairOffer: true });
      expect(bookWaivedVersionRepair).toHaveBeenCalledWith({
        chatId: "chat_1", versionId: "ver_built", claimKey: expect.any(String), acceptPaid: false,
      });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    // SM-200: the booking's refusal while the version's repair cap holds ends
    // the request the same way, before the credit gate and any model call.
    it("refuses an autofix of a version whose repair cap holds before the credit gate and any work", async () => {
      autofix({ acceptPaidRepair: true });
      const reopensAt = new Date("2026-12-14T08:30:00.000Z");
      bookWaivedVersionRepair.mockResolvedValueOnce({
        kind: "refused",
        response: qualityGateVersionRepairCapResponse({ capped: true, rejections: 3, reopensAt }),
      });

      const response = await post();

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "quality_gate_version_repair_cap",
        limitReached: true,
        error: qualityGateVersionRepairCapMessage(reopensAt),
      });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("runs a booked repair with its charge watched, and settles the booking only after the build's work", async () => {
      autofix({ acceptPaidRepair: true });
      const repair = booked(true);
      // The build's work, charge included, runs on after the response is
      // returned and waits here until released.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const commit = vi.fn(async () => undefined);
      createCommitCreditsOnce.mockReturnValueOnce(commit);
      const workEnded = vi.fn();
      vi.mocked(createOwnEnginePipelineAndGenerationStream).mockImplementationOnce((input) => {
        input.onGenerationStarted?.();
        return new ReadableStream<Uint8Array>({
          start(controller) {
            void trackGenerationWork(async () => {
              await gate;
              await input.commitCredits();
              workEnded();
              controller.close();
            });
          },
        });
      });

      const response = await post();

      expect(response.status).toBe(200);
      expect(bookWaivedVersionRepair).toHaveBeenCalledWith(expect.objectContaining({ acceptPaid: true }));
      expect(bookWaivedVersionRepair.mock.invocationCallOrder[0]).toBeLessThan(prepareCredits.mock.invocationCallOrder[0]);
      expect(repair.wrapCommit).toHaveBeenCalledWith(commit);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(commit).not.toHaveBeenCalled();
      expect(repair.finish).not.toHaveBeenCalled();

      release();
      await response.text();
      await vi.waitFor(() => expect(repair.finish).toHaveBeenCalledOnce());
      expect(repair.finish).toHaveBeenCalledWith({ admitted: true });
      expect(commit).toHaveBeenCalledOnce();
      expect(commit.mock.invocationCallOrder[0]).toBeLessThan(workEnded.mock.invocationCallOrder[0]!);
      expect(workEnded.mock.invocationCallOrder[0]).toBeLessThan(repair.finish.mock.invocationCallOrder[0]!);
    });

    it("says why a paid repair lacks credits, and gives the booking back without starting", async () => {
      autofix({ acceptPaidRepair: true });
      const repair = booked(true);
      prepareCredits.mockResolvedValueOnce({
        ok: false,
        response: Response.json({ error: "Du har för få credits.", insufficientCredits: true }, { status: 402 }),
      });

      const response = await post();

      expect(response.status).toBe(402);
      expect(await response.json()).toMatchObject({
        error: `${STREAM_INTERRUPTION_REPAIR_CAP_SV} Du har för få credits.`,
        notice: STREAM_INTERRUPTION_REPAIR_CAP_SV,
        insufficientCredits: true,
      });
      expect(repair.finish).toHaveBeenCalledExactlyOnceWith({ admitted: false });
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    // Samordnarens beslut 2026-12-12: once admitted, a free booking goes back
    // only when our fault stopped the turn. The stream says so through
    // `onOurFault` (its `recordOurFault`); a run that ends without it used
    // the slot.
    it("gives a free repair back when the stream signals our fault, keeps it used otherwise, and signals nothing without a booking", async () => {
      const slots = ledger();
      const signalled = vi.fn();
      const run = (ourFault: boolean) => vi.mocked(createOwnEnginePipelineAndGenerationStream).mockImplementationOnce((input) => {
        input.onGenerationStarted?.();
        // No version was written: the provider failed, or the model said nothing.
        const onOurFault = (input as { onOurFault?: () => void }).onOurFault;
        if (ourFault && onOurFault) {
          signalled();
          onOurFault();
        }
        return buildPipelineStream([]);
      });

      autofix();
      run(true);
      const faulted = await post();
      await faulted.text();
      expect(faulted.status).toBe(200);
      expect(signalled).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(slots.free.size).toBe(0));
      resetChatGenerationLocksForTests();

      autofix();
      run(false);
      await (await post()).text();
      resetChatGenerationLocksForTests();
      expect(slots.booked).toHaveLength(2);
      await vi.waitFor(() => expect([...slots.free]).toEqual([slots.booked[1]]));

      bookWaivedVersionRepair.mockImplementation(async () => ({ kind: "none" }));
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_built", edit_kind: null }]);
      pipeline();
      expect((await post()).status).toBe(200);
      const [plain] = vi.mocked(createOwnEnginePipelineAndGenerationStream).mock.calls.at(-1)!;
      expect((plain as { onOurFault?: () => void }).onOurFault).toBeUndefined();
    });

    it("books nothing for a turn that is not an autofix", async () => {
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_built", edit_kind: null }]);
      pipeline();

      expect((await post()).status).toBe(200);
      expect(bookWaivedVersionRepair).not.toHaveBeenCalled();
    });

    // D04, point B, and the coordinator's decisions on fynd F1 and F5 (#2231):
    // the quality-gate build block holds back a new build start and a paid
    // repair the customer explicitly accepted. A free booking on a waived
    // version is exempt; an autofix of a version whose order is closed is a
    // build start (fynd F3 on #2210). SM-201: so is the client's autofix of an
    // open order; only a system autofix the server verified is exempt there
    // ("system autofix (SM-201, SM-215)" above).
    it("applies the quality-gate build block to an ordinary turn, an autofix of a closed or open order and a paid booking, never to a free booking", async () => {
      // F07 step 5: exactly the starts the block may refuse count toward the
      // unbilled-order cap when they end without a version at cost 0.
      const countsTowardCap = (expected: boolean) => {
        expect(createUnbilledOrderRecorder.mock.calls.at(-1)?.[1]).toMatchObject({ counts: expected, chatId: "chat_1" });
        const [input] = vi.mocked(createOwnEnginePipelineAndGenerationStream).mock.calls.at(-1)!;
        expect((input as { onUnbilledWithoutVersion?: unknown }).onUnbilledWithoutVersion)
          .toBe(expected ? unbilledRecorder : undefined);
      };
      getVersionsByChat.mockResolvedValueOnce([{ id: "ver_built", edit_kind: null }]);
      pipeline();
      await (await post()).text();
      expect(prepareGenerationCredits.mock.calls.at(-1)?.[4]).toEqual({ qualityGateBuildBlock: true, ourCostBuildBlock: true });
      countsTowardCap(true);
      resetChatGenerationLocksForTests();

      autofix();
      pipeline();
      await (await post()).text();
      expect(prepareGenerationCredits.mock.calls.at(-1)?.[4]).toEqual({ qualityGateBuildBlock: true, ourCostBuildBlock: true });
      countsTowardCap(true);
      resetChatGenerationLocksForTests();

      autofix();
      bookWaivedVersionRepair.mockImplementationOnce(async () => ({ kind: "none", openOrder: true }));
      pipeline();
      await (await post()).text();
      expect(prepareGenerationCredits.mock.calls.at(-1)?.[4]).toEqual({ qualityGateBuildBlock: true, ourCostBuildBlock: true });
      countsTowardCap(true);
      resetChatGenerationLocksForTests();

      autofix({ acceptPaidRepair: true });
      booked(true);
      pipeline();
      await (await post()).text();
      expect(prepareGenerationCredits.mock.calls.at(-1)?.[4]).toEqual({ qualityGateBuildBlock: true, ourCostBuildBlock: false });
      countsTowardCap(true);
      resetChatGenerationLocksForTests();

      autofix();
      booked(false);
      pipeline();
      await (await post()).text();
      expect(prepareGenerationCredits.mock.calls.at(-1)?.[4]).toEqual({ qualityGateBuildBlock: false, ourCostBuildBlock: false });
      countsTowardCap(false);
    });

    const blockedAt = new Date("2026-12-13T09:30:00.000Z");
    /**
     * The gate answers as a blocked account's would (proven in
     * generation-admission.test.ts), where a stopped version still has a free repair.
     */
    const blockedGate = async () => {
      const actual = await vi.importActual<typeof import("@/lib/credits/generation-admission")>("@/lib/credits/generation-admission");
      prepareGenerationCredits.mockImplementationOnce(async (...args: Parameters<typeof actual.prepareGenerationCredits>) =>
        args[4]?.qualityGateBuildBlock
          ? {
              ok: false,
              cost: 0,
              response: actual.qualityGateBuildBlockResponse({ blocked: true, rejections: 3, reopensAt: blockedAt, freeRepairsLeft: true }),
            }
          : actual.prepareGenerationCredits(...args));
    };

    it("refuses a blocked account's hand-built autofix with 403 quality_gate_build_block before any work", async () => {
      autofix();
      pipeline();
      await blockedGate();

      const response = await post();

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "quality_gate_build_block",
        limitReached: true,
        error: qualityGateBuildBlockMessage(blockedAt, { freeRepairsLeft: true }),
      });
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
    });

    it("refuses a blocked account's paid booking with the build start's own words, and gives the booking back", async () => {
      autofix({ acceptPaidRepair: true });
      const repair = booked(true);
      pipeline();
      await blockedGate();

      const response = await post();

      expect(response.status).toBe(403);
      // The build start's answer, no repair-cap notice in front, in the
      // variant that says paid repairs are paused: this one is refused (fynd F4).
      expect(await response.json()).toEqual({
        success: false,
        error: qualityGateBuildBlockMessage(blockedAt, { freeRepairsLeft: false }),
        code: "quality_gate_build_block",
        limitReached: true,
        reopensAt: blockedAt.toISOString(),
      });
      expect(repair.finish).toHaveBeenCalledExactlyOnceWith({ admitted: false });
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
    });

    // F07 step 5: the unbilled-order cap refuses a paid booking in its own
    // words, without the repair cap's notice in front. SM-214: so does the
    // cap of ten for endings the customer can repeat.
    it.each([
      ["unbilled_orders", "unbilled_order_build_block"],
      ["repeated_orders", "repeated_order_build_block"],
    ] as const)("refuses a paid booking under the %s cap with the cap's own words, and gives the booking back", async (kind, code) => {
      autofix({ acceptPaidRepair: true });
      const repair = booked(true);
      pipeline();
      const { accountBuildBlockResponse } =
        await vi.importActual<typeof import("@/lib/credits/quality-gate-build-block")>("@/lib/credits/quality-gate-build-block");
      const { unbilledOrderBuildBlockMessage, repeatedOrderBuildBlockMessage } =
        await vi.importActual<typeof import("@/lib/db/services/unbilled-order-block")>("@/lib/db/services/unbilled-order-block");
      prepareGenerationCredits.mockImplementationOnce(async () => ({
        ok: false,
        cost: 0,
        response: accountBuildBlockResponse({ blocked: true, kind, orders: 5, reopensAt: blockedAt }),
      }));

      const response = await post();

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        success: false,
        error: kind === "unbilled_orders"
          ? unbilledOrderBuildBlockMessage(blockedAt)
          : repeatedOrderBuildBlockMessage(blockedAt),
        code,
        limitReached: true,
        reopensAt: blockedAt.toISOString(),
      });
      expect(repair.finish).toHaveBeenCalledExactlyOnceWith({ admitted: false });
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("lets a blocked account's free booking through: the free repairs are the customer's right", async () => {
      autofix();
      const repair = booked(false);
      pipeline();
      await blockedGate();

      const response = await post();
      await response.text();

      expect(response.status).toBe(200);
      expect(createGenerationPipeline).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(repair.finish).toHaveBeenCalledWith({ admitted: true }));
    });

    // The gate itself (a 0-credit account passes only with the waiver) is
    // proven in `credits/server.test.ts`; here the gate answers as it would.
    const zeroCreditGate = () => prepareCredits.mockImplementation(
      async (_req: Request, _action: string, _context: unknown, options?: { startRequirementWaived?: boolean }) =>
        options?.startRequirementWaived
          ? { ok: true, user: { id: "user_1" }, commit: commitCredits }
          : {
              ok: false,
              cost: 15,
              response: Response.json(
                { error: "Du behöver minst 70 credits för förfining. Du har 0 credits.", insufficientCredits: true, current: 0 },
                { status: 402 },
              ),
            },
    );
    const waivedGateReads = () => prepareCredits.mock.calls.map(
      ([, , , options]) => (options as { startRequirementWaived?: boolean } | undefined)?.startRequirementWaived === true,
    );

    it("gives a customer with 0 credits repairs 1 and 2 free, offers the third, and gates it after the click", async () => {
      zeroCreditGate();
      for (const repair of [1, 2]) {
        autofix();
        booked(false);
        pipeline();
        const response = await post();
        await response.text();
        resetChatGenerationLocksForTests();
        expect(response.status, `repair ${repair}`).toBe(200);
      }

      autofix();
      bookWaivedVersionRepair.mockResolvedValueOnce({ kind: "refused", response: streamInterruptionRepairCapResponse() });
      const third = await post();
      expect(third.status).toBe(409);
      expect(await third.json()).toMatchObject({ error: STREAM_INTERRUPTION_REPAIR_OFFER_SV, reason: "repair_cap_reached" });
      resetChatGenerationLocksForTests();

      autofix({ acceptPaidRepair: true });
      const paid = booked(true);
      const afterClick = await post();
      expect(afterClick.status).toBe(402);
      expect(await afterClick.json()).toMatchObject({ notice: STREAM_INTERRUPTION_REPAIR_CAP_SV, insufficientCredits: true });
      expect(paid.finish).toHaveBeenCalledExactlyOnceWith({ admitted: false });

      // Admission reads the gate twice per admitted request (generation-admission.ts):
      // the free repairs ran without the requirement, the paid one met it.
      expect(waivedGateReads()).toEqual([true, true, true, true, false]);
    });

    // Granskningsfynd F1 på #2201: an autofix on a free booking whose message
    // is a question gets an answer from a model and no build. Admitted on a
    // free booking, it uses the slot, so it cannot repeat without end on 0 credits.
    it("uses a free repair that ended in an answer instead of a build, so the third is refused before any work", async () => {
      const slots = ledger();
      zeroCreditGate();
      for (const turn of [1, 2]) {
        autofix();
        qaShortCircuitText.mockResolvedValueOnce("Felet betyder att en import saknas.");
        const response = await post("Vad betyder felet?");
        expect(response.status, `turn ${turn}`).toBe(200);
        expect(await response.text()).toContain("Felet betyder att en import saknas.");
        resetChatGenerationLocksForTests();
      }
      expect(qaShortCircuitText).toHaveBeenCalledTimes(2);
      expect(createOwnEnginePipelineAndGenerationStream).not.toHaveBeenCalled();
      expect(slots.free.size).toBe(2);

      autofix();
      const third = await post("Vad betyder felet?");
      expect(third.status).toBe(409);
      expect(await third.json()).toMatchObject({ reason: "repair_cap_reached", paidRepairOffer: true });
      expect(qaShortCircuitText).toHaveBeenCalledTimes(2);
      expect(waivedGateReads()).toEqual([true, true, true, true]);
    });

    // Granskningsfynd F2 på #2201: an error of ours before the stream took
    // over gives a free repair back; the model's empty answer does not.
    it("gives a free repair back when our wiring throws after the build started or our network fails before it", async () => {
      const slots = ledger();
      zeroCreditGate();

      autofix();
      vi.mocked(createOwnEnginePipelineAndGenerationStream).mockImplementationOnce((input) => {
        input.onGenerationStarted?.();
        throw new Error("Pipeline wiring failed");
      });
      expect((await post()).status).toBe(500);
      expect(slots.booked).toHaveLength(1);
      expect(slots.free.size).toBe(0);
      resetChatGenerationLocksForTests();

      autofix();
      qaShortCircuitText.mockRejectedValueOnce(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
      expect((await post("Vad betyder felet?")).status).toBe(500);
      expect(slots.booked).toHaveLength(2);
      expect(slots.free.size).toBe(0);
      resetChatGenerationLocksForTests();

      autofix();
      qaShortCircuitText.mockResolvedValueOnce("   ");
      expect((await post("Vad betyder felet?")).status).toBe(500);
      expect(slots.booked).toHaveLength(3);
      expect([...slots.free]).toEqual([slots.booked[2]]);
    });

    it("keeps the start requirement for an autofix on a version without the waiver", async () => {
      zeroCreditGate();
      autofix();
      pipeline();

      const response = await post();

      expect(response.status).toBe(402);
      expect(bookWaivedVersionRepair).toHaveBeenCalledOnce();
      expect(waivedGateReads()).toEqual([false]);
    });
  });

  // Prod chat e8bd3ba6: a follow-up scope clarification threw away the user's
  // original detailed prompt. The card itself is retired (2026-09-05), but
  // chats that still have a pending `followUpClarification` marker must be
  // able to answer it: turn 2 (the quick-reply option) rebuilds the
  // generation prompt from BOTH the original request and the chosen option.
  describe("legacy follow-up scope clarification answer (prod chat e8bd3ba6)", () => {
    const originalDetailedPrompt =
      "Bygg bort felet där sidan laddas om två gånger vid start på vår sajt. " +
      "Det verkar vara ett hydration-problem i Next.js: konsolen visar en hydration mismatch " +
      "när man öppnar den första gången, och innehållet blinkar till innan det stabiliserar sig.";
    const clarificationQuestion =
      "Vill du att jag förfinar den nuvarande sajten eller behandlar detta som en riktig redesign?";
    const chosenOption = "Förfina nuvarande design";

    it("turn 1 (retired card): the bug report generates directly instead of asking about redesign", async () => {
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Hydration fixed</main>" } },
          { event: "done", data: { promptTokens: 9, completionTokens: 15 } },
        ]),
      );

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: originalDetailedPrompt }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      expect(createGenerationPipeline).toHaveBeenCalledTimes(1);
      const events = await readSseEvents(response);
      expect(events.find((event) => event.event === "done")?.data).not.toMatchObject({
        awaitingInput: true,
      });
    });

    it("turn 2: the quick-reply option rebuilds the prompt from the ORIGINAL request and does not re-ask", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: null,
        orchestration_snapshot: null,
        // History as persisted by turn 1: the original follow-up, then the
        // clarification question with the followUpClarification marker.
        messages: [
          { role: "user", content: originalDetailedPrompt },
          {
            role: "assistant",
            content: clarificationQuestion,
            ui_parts: [
              {
                type: "tool:awaiting-input",
                toolName: "Klargörande fråga",
                state: "approval-requested",
                output: {
                  question: clarificationQuestion,
                  options: [
                    chosenOption,
                    "Gör en tydlig redesign i samma projekt",
                    "Starta om från en ny grund",
                  ],
                  kind: "scope",
                  blocking: true,
                  reason: "followup_redesign_ambiguous",
                  awaitingInput: true,
                  followUpClarification: true,
                  sourceUserMessage: originalDetailedPrompt,
                },
              },
            ],
          },
        ],
      });
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Hydration fixed</main>" } },
          { event: "done", data: { promptTokens: 9, completionTokens: 15 } },
        ]),
      );

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: chosenOption }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      // The turn must generate — never stop on a second clarification.
      expect(createGenerationPipeline).toHaveBeenCalledTimes(1);
      const events = await readSseEvents(response);
      expect(
        events.find(
          (event) =>
            event.event === "tool-call" &&
            (event.data as { toolName?: string })?.toolName === "askClarifyingQuestion",
        ),
      ).toBeUndefined();
      expect(events.find((event) => event.event === "done")?.data).not.toMatchObject({
        awaitingInput: true,
      });

      // The generation prompt carries BOTH the original detailed request and
      // the chosen scope option (Question + Answer wrapper).
      const pipelinePrompt = (
        createGenerationPipeline.mock.calls[0]?.[0] as { prompt: string }
      ).prompt;
      expect(pipelinePrompt).toContain("## Follow-up Scope Clarification Answer");
      expect(pipelinePrompt).toContain(`Question: ${clarificationQuestion}`);
      expect(pipelinePrompt).toContain(`Answer: ${chosenOption}`);
      expect(pipelinePrompt).toContain(originalDetailedPrompt);

      // The user turn persisted is what the user actually sent (the option).
      const userCall = addMessage.mock.calls.find((call) => call[1] === "user");
      expect(userCall?.[2]).toBe(chosenOption);
    });

    it("turn 2 negative: a free-typed different reply is a NEW prompt, not a clarification answer", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: null,
        orchestration_snapshot: null,
        messages: [
          { role: "user", content: originalDetailedPrompt },
          {
            role: "assistant",
            content: clarificationQuestion,
            ui_parts: [
              {
                type: "tool:awaiting-input",
                output: {
                  question: clarificationQuestion,
                  options: [
                    chosenOption,
                    "Gör en tydlig redesign i samma projekt",
                    "Starta om från en ny grund",
                  ],
                  kind: "scope",
                  blocking: true,
                  reason: "followup_redesign_ambiguous",
                  awaitingInput: true,
                  followUpClarification: true,
                  sourceUserMessage: originalDetailedPrompt,
                },
              },
            ],
          },
        ],
      });
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>New edit</main>" } },
          { event: "done", data: { promptTokens: 9, completionTokens: 15 } },
        ]),
      );
      const freeTypedPrompt = "Byt hero-bilden till en elefant";

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: freeTypedPrompt }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      expect(createGenerationPipeline).toHaveBeenCalledTimes(1);
      const pipelinePrompt = (
        createGenerationPipeline.mock.calls[0]?.[0] as { prompt: string }
      ).prompt;
      // The free-typed message runs as its own prompt — no clarification-answer
      // wrapper, no smuggled-in original request.
      expect(pipelinePrompt).not.toContain("## Follow-up Scope Clarification Answer");
      expect(pipelinePrompt).toContain(freeTypedPrompt);
      expect(pipelinePrompt).not.toContain(originalDetailedPrompt);
    });

    it("turn 2 paraphrase: a short refine reply recovers the ORIGINAL request (SM-041)", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: null,
        orchestration_snapshot: null,
        messages: [
          { role: "user", content: originalDetailedPrompt },
          {
            role: "assistant",
            content: clarificationQuestion,
            ui_parts: [
              {
                type: "tool:awaiting-input",
                output: {
                  question: clarificationQuestion,
                  options: [
                    chosenOption,
                    "Gör en tydlig redesign i samma projekt",
                    "Starta om från en ny grund",
                  ],
                  kind: "scope",
                  blocking: true,
                  reason: "followup_redesign_ambiguous",
                  awaitingInput: true,
                  followUpClarification: true,
                  sourceUserMessage: originalDetailedPrompt,
                },
              },
            ],
          },
        ],
      });
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Hydration fixed</main>" } },
          { event: "done", data: { promptTokens: 9, completionTokens: 15 } },
        ]),
      );

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "förfina den" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      expect(createGenerationPipeline).toHaveBeenCalledTimes(1);
      const pipelinePrompt = (
        createGenerationPipeline.mock.calls[0]?.[0] as { prompt: string }
      ).prompt;
      expect(pipelinePrompt).toContain("## Follow-up Scope Clarification Answer");
      expect(pipelinePrompt).toContain(`Question: ${clarificationQuestion}`);
      expect(pipelinePrompt).toContain(`Answer: ${chosenOption}`);
      expect(pipelinePrompt).toContain(originalDetailedPrompt);
    });
  });

  // ── OpenClaw prepared-prompt fast lane (delta-brief skip) ────────────────
  // A follow-up tagged `promptSource: "openclaw-prepared"` may skip the
  // clear-redesign delta-brief LLM pass — ONLY when the server act gate
  // (OPENCLAW.editEnabled / OC_EDIT) is on AND the current message contains
  // a complete siteBriefSchema JSON brief. Markdown still needs a typed brief.
  describe("OpenClaw prepared-prompt fast lane", () => {
    // The real keyword classifier sees clear-redesign. These headings and
    // bullets need the normal LLM pass to produce machine-readable decisions.
    const preparedRedesignPrompt = [
      "Gör om från grunden med mörk editorial stil och ny layout.",
      "",
      "Mål:",
      "- Ny visuell identitet med mörk bakgrund och stor typografi",
      "- Tydligare fokus på byråns senaste projekt",
      "",
      "Sektioner:",
      "- Hero med stort namn och kort positionering",
      "- Projektgrid med tre utvalda case och hovringseffekt",
      "- Kontaktband med e-post och sociala länkar",
      "",
      "Design:",
      "- Serif-rubriker, sans-serif brödtext och generös luft",
    ].join("\n");

    const preparedBrief = siteBriefSchema.parse({
      projectTitle: "PREPARED_REDESIGN_DECISIONS",
      brandName: "Studio",
      oneSentencePitch: "En portfolio med utvalda kundprojekt",
      targetAudience: "Nya kunder",
      primaryCallToAction: "Visa projekt",
      toneAndVoice: ["personlig"],
      domainProfile: "general",
      motionLevel: "minimal",
      qualityBar: "premium",
      seasonalHints: [],
      requestedCapabilities: ["gallery-lightbox"],
      pages: [{
        name: "Hem",
        path: "/",
        purpose: "Presentera studions projekt",
        sections: [{ type: "hero", heading: "Studio", bullets: ["Utvalda kundprojekt"] }],
      }],
      visualDirection: {
        styleKeywords: ["mörk", "editorial"],
        colorPalette: {
          primary: "#45ccaa",
          secondary: "#556677",
          accent: "#ffcc44",
          background: "#121212",
          text: "#eeeeee",
        },
        typography: { headings: "Instrument Serif", body: "Inter" },
      },
      imagery: {
        needsImages: true,
        styleKeywords: ["arkitektur", "natt"],
        suggestedSubjects: ["byggnad", "detalj"],
        altTextRules: ["Beskriv motivet", "Var konkret"],
      },
      uiNotes: {
        components: ["hero", "galleri", "kontaktband"],
        interactions: ["fokus", "hovring"],
        accessibility: ["etiketter", "kontrast", "tangentbord"],
      },
      seo: {
        titleTemplate: "{page} | Studio",
        metaDescription: "Utvalda kundprojekt",
        keywords: ["studio", "design", "portfolio"],
      },
    });

    const chatWithLockedScaffold = {
      id: "chat_1",
      project_id: "app_proj_1",
      scaffold_id: "scaffold_locked",
      messages: [],
      orchestration_snapshot: {
        briefSummary: {
          projectTitle: "SNAPSHOT_BASE_BRIEF",
          requestedCapabilities: ["contact-form"],
        },
      },
    };

    /** safeParse mock that ALSO forwards the top-level promptSource tag. */
    function mockParseWithPromptSource() {
      sendMessageSchemaSafeParse.mockImplementationOnce(
        (body: Record<string, unknown>) => ({
          success: true,
          data: {
            message: typeof body.message === "string" ? body.message : "",
            attachments: [],
            modelId: "test-model-id",
            thinking: true,
            imageGenerations: true,
            system: "",
            designSystemId: null,
            promptSource:
              typeof body.promptSource === "string" ? body.promptSource : undefined,
            meta: {
              appProjectId: "app_proj_1",
            },
          },
        }),
      );
    }

    function postPrepared(message: string, promptSource?: string) {
      return POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            promptSource ? { message, promptSource } : { message },
          ),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );
    }

    beforeEach(() => {
      getEngineChatByIdForRequest.mockResolvedValueOnce(chatWithLockedScaffold);
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Redesigned</main>" } },
          { event: "done", data: { promptTokens: 9, completionTokens: 15 } },
        ]),
      );
    });

    afterEach(() => {
      openClawEditEnabled.value = false;
    });

    it("generates and forwards a typed delta brief for tagged Markdown when OC_EDIT is on", async () => {
      openClawEditEnabled.value = true;
      mockParseWithPromptSource();
      vi.mocked(tryGenerateServerAutoBrief).mockResolvedValueOnce({
        brief: preparedBrief,
        modelUsed: "test-delta-model",
        trace: buildBriefTrace({
          source: "server_auto_brief",
          prompt: preparedRedesignPrompt,
          modelId: "test-delta-model",
          imageGenerations: true,
        }),
      });

      const response = await postPrepared(preparedRedesignPrompt, "openclaw-prepared");

      expect(response.status).toBe(200);
      expect(tryGenerateServerAutoBrief).toHaveBeenCalledTimes(1);
      expect(tryGenerateServerAutoBrief).toHaveBeenCalledWith(expect.objectContaining({
        prompt: preparedRedesignPrompt,
      }));
      expect(resolveOrchestrationBase).toHaveBeenCalledWith(expect.objectContaining({
        brief: preparedBrief,
      }));
      expect(createGenerationPipeline).toHaveBeenCalled();
      const followupEvent = vi.mocked(devLogAppend).mock.calls.find(
        ([, entry]) => (entry as { type?: string }).type === "comm.request.followup",
      )?.[1] as Record<string, unknown> | undefined;
      expect(followupEvent).toBeDefined();
      expect(followupEvent?.briefSkipReason).toBeUndefined();
    });

    it("reuses a schema-valid JSON brief from the current tagged message and forwards its decisions", async () => {
      openClawEditEnabled.value = true;
      mockParseWithPromptSource();
      const message = `Gör om från grunden enligt dessa beslut.\n\n\`\`\`json\n${JSON.stringify(preparedBrief)}\n\`\`\``;

      const response = await postPrepared(message, "openclaw-prepared");

      expect(response.status).toBe(200);
      expect(tryGenerateServerAutoBrief).not.toHaveBeenCalled();
      expect(resolveOrchestrationBase).toHaveBeenCalledWith(expect.objectContaining({
        brief: preparedBrief,
      }));
      const orchestrationInput = resolveOrchestrationBase.mock.calls[0]?.[0] as {
        brief: unknown;
      };
      expect(orchestrationInput.brief).not.toEqual(
        buildFollowUpBriefFromSnapshot(chatWithLockedScaffold.orchestration_snapshot),
      );
      expect(createGenerationPipeline).toHaveBeenCalled();
      const followupEvent = vi
        .mocked(devLogAppend)
        .mock.calls.find(
          ([, entry]) =>
            (entry as { type?: string }).type === "comm.request.followup",
        )?.[1] as Record<string, unknown> | undefined;
      expect(followupEvent).toBeDefined();
      expect(followupEvent?.briefSkipReason).toBe("structured_prompt");
    });

    it("runs the normal delta-brief pass when the tag is present but OC_EDIT is off", async () => {
      openClawEditEnabled.value = false;
      mockParseWithPromptSource();

      const response = await postPrepared(preparedRedesignPrompt, "openclaw-prepared");

      expect(response.status).toBe(200);
      expect(tryGenerateServerAutoBrief).toHaveBeenCalledTimes(1);
      const followupEvent = vi
        .mocked(devLogAppend)
        .mock.calls.find(
          ([, entry]) =>
            (entry as { type?: string }).type === "comm.request.followup",
        )?.[1] as Record<string, unknown> | undefined;
      expect(followupEvent?.briefSkipReason).toBeUndefined();
    });

    it("fails open to the normal delta-brief pass when the tagged prompt is unstructured", async () => {
      openClawEditEnabled.value = true;
      mockParseWithPromptSource();

      const response = await postPrepared(
        "Gör om från grunden med mörk editorial stil och ny layout.",
        "openclaw-prepared",
      );

      expect(response.status).toBe(200);
      expect(tryGenerateServerAutoBrief).toHaveBeenCalledTimes(1);
    });

    it("runs the normal delta-brief pass without the tag even when OC_EDIT is on", async () => {
      openClawEditEnabled.value = true;
      // Default safeParse mock — no promptSource forwarded.

      const response = await postPrepared(preparedRedesignPrompt);

      expect(response.status).toBe(200);
      expect(tryGenerateServerAutoBrief).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps using the snapshot brief for a neutral follow-up (no F1 regression)", async () => {
    const snapshot = {
      briefSummary: {
        projectTitle: "SNAPSHOT_BASE_BRIEF",
        requestedCapabilities: ["contact-form"],
      },
    };
    getEngineChatByIdForRequest.mockResolvedValueOnce({
      id: "chat_1",
      project_id: "app_proj_1",
      scaffold_id: "scaffold_1",
      messages: [],
      orchestration_snapshot: snapshot,
    });
    createGenerationPipeline.mockReturnValue(
      buildPipelineStream([
        { event: "content", data: { text: "<main>Updated</main>" } },
        { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
      ]),
    );

    const response = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Uppdatera hero copy och CTA-knappen men behåll nuvarande design.",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );

    expect(response.status).toBe(200);
    // A neutral follow-up never generates a delta-brief…
    expect(tryGenerateServerAutoBrief).not.toHaveBeenCalled();
    expect(resolveOrchestrationBase).toHaveBeenCalled();
    const orchestrationInput = resolveOrchestrationBase.mock.calls[0]?.[0] as {
      brief: unknown;
    };
    // …so the deterministic snapshot brief is what reaches orchestrate (unchanged).
    expect(orchestrationInput.brief).toEqual(buildFollowUpBriefFromSnapshot(snapshot));
  });

  // ── P1 F3-entry: server-side lifecycle-stage inheritance over awaiting-input ──
  // Reproduces the prod chain (chat cc10e7de): F3 auto-kick ends tool-only
  // (awaiting-input, marker persisted) → the user's "Godkänn förslag" reply is a
  // plain follow-up send WITHOUT meta.lifecycleStage. The server must derive the
  // F3 stage from persisted history — not default the codegen into the F2 lane.
  describe("F3-entry inheritance (P1, BUG-SWARM-BACKLOG)", () => {
    const F3_QUESTION =
      "Integrationer signalerades, men modellen skrev inga kodfiler. Välj om du vill köra integrationsbygget igen eller fortsätta med designversionen.";

    function f3AwaitingHistory(
      parentVersionId: string,
      markerOptions?: { suggestedProviders?: string[]; toolOnlyRounds?: number },
    ) {
      return [
        {
          id: "msg_kick",
          chat_id: "chat_1",
          role: "user",
          content: "Bygg integrationer nu utifrån den finaliserade designversionen.",
          ui_parts: null,
          token_count: null,
          created_at: "2026-07-03T10:00:00.000Z",
        },
        {
          id: "msg_marker",
          chat_id: "chat_1",
          role: "assistant",
          content: F3_QUESTION,
          ui_parts: [
            buildF3AwaitingInputUiPart({
              question: F3_QUESTION,
              parentVersionId,
              suggestedProviders: markerOptions?.suggestedProviders,
              toolOnlyRounds: markerOptions?.toolOnlyRounds,
            }),
          ],
          token_count: null,
          created_at: "2026-07-03T10:01:00.000Z",
        },
      ];
    }

    function mockApprovalReplyRequestMeta() {
      sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
        success: true,
        data: {
          message: typeof body.message === "string" ? body.message : "",
          attachments: [],
          modelId: "test-model-id",
          thinking: true,
          imageGenerations: true,
          system: "",
          designSystemId: null,
          // A real approval reply is a NORMAL follow-up send: base + known-latest,
          // but NO lifecycleStage / parentVersionId meta.
          meta: {
            appProjectId: "app_proj_1",
            engineBaseVersionId: "ver_f2_parent",
            engineLatestKnownVersionId: "ver_f2_parent",
          },
        },
      }));
    }

    it("inherits F3 for the direct approval reply: gate engaged, orchestrate + stream run in the integrations lane", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        // Providers on the marker: a provider-less approval with no evidence
        // takes the honest nothing-to-build close (own test below) — this
        // test exercises the BUILD path.
        messages: f3AwaitingHistory("ver_f2_parent", {
          suggestedProviders: ["stripe"],
        }),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      const fileDerivedSpec = {
        requirements: [
          {
            key: "stripe",
            name: "Stripe",
            provider: "stripe",
            requiredRealEnvKeys: ["STRIPE_SECRET_KEY"],
            placeholderOkEnvKeys: [],
            featureRuntimeEnvKeys: [],
            warnOnlyEnvKeys: [],
            buildInstructions: ["Wire Stripe from the parent version."],
            setupGuide: "Add Stripe keys.",
            hasConfigNoticeComponent: true,
          },
        ],
      };
      checkTier3ReadinessForVersion.mockResolvedValue({
        ok: true,
        spec: fileDerivedSpec,
      });
      consumeF3ContinuationMarker.mockResolvedValue(true);
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Integrations build</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      // The atomic marker consume ran BEFORE generation (exactly once), on
      // the marker message — at the persistence boundary after the gates.
      expect(consumeF3ContinuationMarker).toHaveBeenCalledTimes(1);
      expect(consumeF3ContinuationMarker).toHaveBeenCalledWith("chat_1", "msg_marker");
      // The shared M#818-2 env-readiness gate MUST have run on the build base.
      expect(checkTier3ReadinessForVersion).toHaveBeenCalledWith(
        expect.objectContaining({ versionId: "ver_f2_parent" }),
      );
      // Orchestrate sees the inherited stage → stageOverride "integrations"
      // downstream (build-spec.test.ts locks that mapping), so tier3-sdk-guard-fixer
      // (active only when stage !== "integrations") does NOT strip SDK imports.
      expect(resolveOrchestrationBase).toHaveBeenCalledWith(
        expect.objectContaining({ lifecycleStage: "integrations" }),
      );
      // P2 F3-loop (åtgärd 1): the approval round FORCES codegen — the
      // proposal tools are pulled OUT of the tool set (the proposal phase is
      // over) and an explicit end-to-end build directive with the #374
      // graceful-fallback contract is injected into the round's prompt.
      expect(createOwnEnginePipelineAndGenerationStream).toHaveBeenCalledWith(
        expect.objectContaining({
          includeIntegrationSignals: false,
          lifecycleParentVersionId: "ver_f2_parent",
          f3PriorToolOnlyRounds: 1,
        }),
      );
      const orchestrationInput = resolveOrchestrationBase.mock.calls[0]?.[0] as {
        prompt: string;
      };
      expect(orchestrationInput.prompt).toContain("## F3 Integration Build Approval");
      expect(orchestrationInput.prompt).toContain("not-configured");
    });

    it("maps approved providers to dossier capabilities so the build round gets the hard-dossier templates (P2 F3-loop åtgärd 2)", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent", {
          suggestedProviders: ["stripe"],
          toolOnlyRounds: 1,
        }),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      const fileDerivedSpec = {
        requirements: [
          {
            key: "stripe",
            name: "Stripe",
            provider: "stripe",
            requiredRealEnvKeys: ["STRIPE_SECRET_KEY"],
            placeholderOkEnvKeys: [],
            featureRuntimeEnvKeys: [],
            warnOnlyEnvKeys: [],
            buildInstructions: ["Wire Stripe from the parent version."],
            setupGuide: "Add Stripe keys.",
            hasConfigNoticeComponent: true,
          },
        ],
      };
      checkTier3ReadinessForVersion.mockResolvedValue({
        ok: true,
        spec: fileDerivedSpec,
      });
      consumeF3ContinuationMarker.mockResolvedValue(true);
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Integrations build</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      // stripe → the stripe-checkout hard dossier (capability "payments"),
      // resolved via the REAL integrationRegistry + dossier registry — the
      // same selection mechanic the init path feeds.
      const orchestrationInput = resolveOrchestrationBase.mock.calls[0]?.[0] as {
        requestedDossierCapabilities?: string[];
        prompt: string;
        tier3BuildSpec?: unknown;
      };
      expect(orchestrationInput.requestedDossierCapabilities).toContain("payments");
      expect(orchestrationInput.tier3BuildSpec).toEqual(fileDerivedSpec);
      // The build directive names the approved provider.
      expect(orchestrationInput.prompt).toContain(
        "Approved integration providers: stripe",
      );
      // Durable approval (review round 2, fix 5a): the approved capabilities +
      // providers are persisted on the snapshot so LATER rounds still treat
      // them as approved even when the build ends without file evidence.
      expect(appendF3ApprovedToSnapshot).toHaveBeenCalledWith(
        "chat_1",
        expect.arrayContaining(["payments"]),
        ["stripe"],
      );
    });

    it("closes F3 honestly when the approval has NOTHING approvable — no providers, no persisted approvals, no file evidence (fix 5b)", async () => {
      addMessage.mockResolvedValue({ id: "confirmed-f3-close-out" });
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        // Marker with zero providers (malformed suggestIntegration round).
        messages: f3AwaitingHistory("ver_f2_parent"),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      checkTier3ReadinessForVersion.mockResolvedValue(readyF3GateResult);
      consumeF3ContinuationMarker.mockResolvedValue(true);
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-build-request-id": "22222222-2222-4222-8222-222222222222" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      // The marker is consumed (no re-ask loop) …
      expect(consumeF3ContinuationMarker).toHaveBeenCalledWith("chat_1", "msg_marker");
      // … an honest close-out message is persisted …
      expect(addMessage).toHaveBeenCalledWith(
        "chat_1",
        "assistant",
        expect.stringContaining("inga konkreta integrationer"),
      );
      // … and NO generation runs (previously: a doomed silent round).
      expect(resolveOrchestrationBase).not.toHaveBeenCalled();
      expect(createOwnEnginePipelineAndGenerationStream).not.toHaveBeenCalled();
      const accepted = buildOrders.accept.mock.calls[0][0];
      expect(accepted).not.toBeNull();
      expect(buildOrders.complete).toHaveBeenCalledExactlyOnceWith(accepted);
      expect(buildOrders.settle).toHaveBeenCalledExactlyOnceWith(accepted);
      expect(commitCredits).not.toHaveBeenCalled();
      const body = await response.text();
      expect(body).toContain("f3_approval_nothing_to_build");
    });

    it("falls back to PERSISTED approvals when the marker carries zero providers (fix 5a durability)", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent"),
        // An earlier approval round persisted stripe → payments.
        orchestration_snapshot: {
          f3ApprovedCapabilities: ["payments"],
          f3ApprovedProviders: ["stripe"],
        },
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      checkTier3ReadinessForVersion.mockResolvedValue(readyF3GateResult);
      consumeF3ContinuationMarker.mockResolvedValue(true);
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Integrations build</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      // The persisted approval powers the build round: capabilities reach
      // orchestration and the directive names the provider.
      const orchestrationInput = resolveOrchestrationBase.mock.calls[0]?.[0] as {
        requestedDossierCapabilities?: string[];
        prompt: string;
      };
      expect(orchestrationInput.requestedDossierCapabilities).toContain("payments");
      expect(orchestrationInput.prompt).toContain(
        "Approved integration providers: stripe",
      );
    });

    it("closes F3 calmly on a rejecting reply — marker consumed, NO generation runs (P2 F3-loop åtgärd 4)", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent"),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      consumeF3ContinuationMarker.mockResolvedValue(true);
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Avvisa förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      // The reject consumes the marker (a later reply cannot resurrect F3)…
      expect(consumeF3ContinuationMarker).toHaveBeenCalledWith("chat_1", "msg_marker");
      // …and NOTHING is generated: the observed prod reject ran a fully
      // silent generation (toolCalls: [], no text) and re-asked the same
      // question. Now the route short-circuits before orchestration.
      expect(checkTier3ReadinessForVersion).not.toHaveBeenCalled();
      expect(resolveOrchestrationBase).not.toHaveBeenCalled();
      expect(createOwnEnginePipelineAndGenerationStream).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      // No credits are prepared/charged for the acknowledgement.
      expect(prepareCredits).not.toHaveBeenCalled();

      // The user reply and a short assistant confirmation are persisted.
      expect(addMessage).toHaveBeenCalledWith("chat_1", "user", "Avvisa förslag");
      expect(addMessage).toHaveBeenCalledWith(
        "chat_1",
        "assistant",
        expect.stringContaining("avvisades"),
      );

      // SSE: confirmation content + calm done (versionId null, dedicated reason).
      const events = await readSseEvents(response);
      const contentEvent = events.find((event) => event.event === "content");
      expect(
        String((contentEvent?.data as Record<string, unknown>)?.text ?? contentEvent?.data),
      ).toContain("avvisades");
      const doneEvent = events.find((event) => event.event === "done");
      expect(doneEvent?.data).toMatchObject({
        chatId: "chat_1",
        versionId: null,
        awaitingInput: false,
        reason: "f3_reject_acknowledged",
      });
    });

    it("does NOT inherit for an unrelated design reply to the F3 question (Bugbot HIGH)", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent"),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      consumeF3ContinuationMarker.mockResolvedValue(true);
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Blue hero</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Byt hero-färgen till blå, tack." }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      expect(consumeF3ContinuationMarker).toHaveBeenCalledWith("chat_1", "msg_marker");
      expect(checkTier3ReadinessForVersion).not.toHaveBeenCalled();
      expect(resolveOrchestrationBase).toHaveBeenCalledWith(
        expect.objectContaining({ lifecycleStage: "design" }),
      );
      expect(createOwnEnginePipelineAndGenerationStream).toHaveBeenCalledWith(
        expect.objectContaining({ includeIntegrationSignals: false }),
      );
    });

    it("does NOT inherit when the atomic consume is not confirmed — race loser stays F2 (Bugbot MEDIUM)", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent"),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      // The provisional F3 stage runs the readiness gate BEFORE the consume
      // (Codex P1 r3 ordering) — green here so the request reaches Phase B.
      checkTier3ReadinessForVersion.mockResolvedValue(readyF3GateResult);
      // A concurrent reply already consumed the marker: the conditional
      // jsonb UPDATE reports 0 rows for this request.
      consumeF3ContinuationMarker.mockResolvedValue(false);
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Race loser</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      expect(consumeF3ContinuationMarker).toHaveBeenCalledWith("chat_1", "msg_marker");
      // The unconfirmed consume downgrades the provisional stage: the
      // generation itself runs in the F2 design lane.
      expect(resolveOrchestrationBase).toHaveBeenCalledWith(
        expect.objectContaining({ lifecycleStage: "design" }),
      );
      expect(createOwnEnginePipelineAndGenerationStream).toHaveBeenCalledWith(
        expect.objectContaining({
          includeIntegrationSignals: false,
          lifecycleParentVersionId: null,
        }),
      );
    });

    it("does NOT inherit when the consume write throws — unconfirmed is never F3 (Bugbot MEDIUM)", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent"),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      checkTier3ReadinessForVersion.mockResolvedValue(readyF3GateResult);
      consumeF3ContinuationMarker.mockRejectedValue(new Error("db down"));
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Fail-safe F2</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      expect(resolveOrchestrationBase).toHaveBeenCalledWith(
        expect.objectContaining({ lifecycleStage: "design" }),
      );
      expect(createOwnEnginePipelineAndGenerationStream).toHaveBeenCalledWith(
        expect.objectContaining({ includeIntegrationSignals: false }),
      );
    });

    it("resolves inherited F3 lineage from the SAME resolution as the build base, not the raw marker parent (Codex P2 r3)", async () => {
      // The marker points at an older parent (ver_old_parent), but the reply
      // carries no engineBaseVersionId → files + gate resolve from the chat's
      // preferred version. Lineage must follow that SAME resolution.
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_old_parent", {
          suggestedProviders: ["stripe"],
        }),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_preferred");
      checkTier3ReadinessForVersion.mockResolvedValue(readyF3GateResult);
      consumeF3ContinuationMarker.mockResolvedValue(true);
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Integrations build</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );
      // Plain approval reply WITHOUT engineBaseVersionId (e.g. after reload
      // with no active version selected).
      sendMessageSchemaSafeParse.mockImplementationOnce((body: Record<string, unknown>) => ({
        success: true,
        data: {
          message: typeof body.message === "string" ? body.message : "",
          attachments: [],
          modelId: "test-model-id",
          thinking: true,
          imageGenerations: true,
          system: "",
          designSystemId: null,
          meta: { appProjectId: "app_proj_1" },
        },
      }));

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      // Gate and lineage agree on the resolved base (preferred)…
      expect(checkTier3ReadinessForVersion).toHaveBeenCalledWith(
        expect.objectContaining({ versionId: "ver_preferred" }),
      );
      expect(createOwnEnginePipelineAndGenerationStream).toHaveBeenCalledWith(
        expect.objectContaining({
          // Approval build round: proposal tools are OFF (P2 F3-loop åtgärd 1).
          includeIntegrationSignals: false,
          // …NOT the raw marker parent (ver_old_parent), which was never the
          // build base for this generation.
          lifecycleParentVersionId: "ver_preferred",
        }),
      );
    });

    it("BB#f3det1: approve-continuation with a NEW provider missing from the parent runs the LLM build round, not deterministic release", async () => {
      // stripe was approved on the marker, but the parent version carries NO
      // stripe-checkout files (default previousFiles = page.tsx only). Even
      // though the file-derived spec has no required real build keys, the
      // dossier must be INJECTED via the LLM/dossier round — F3 installs the
      // dormant-but-real integration code. The deterministic backstop must be
      // exempted for this round.
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent", {
          suggestedProviders: ["stripe"],
        }),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      checkTier3ReadinessForVersion.mockResolvedValue({
        ok: true,
        spec: {
          requirements: [
            {
              key: "stripe",
              requiredRealEnvKeys: [],
              featureRuntimeEnvKeys: ["STRIPE_SECRET_KEY"],
            },
          ],
        },
      });
      consumeF3ContinuationMarker.mockResolvedValue(true);
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Stripe wired</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      // NOT the deterministic 409 — a real integrations LLM round runs instead.
      expect(response.status).toBe(200);
      expect(createGenerationPipeline).toHaveBeenCalled();
      expect(resolveOrchestrationBase).toHaveBeenCalledWith(
        expect.objectContaining({ lifecycleStage: "integrations" }),
      );
      // The marker is consumed at the Phase B persistence boundary, not the
      // deterministic backstop.
      expect(consumeF3ContinuationMarker).toHaveBeenCalledWith("chat_1", "msg_marker");
      // The approved provider's dossier capability reaches orchestration so the
      // hard-dossier templates get injected (stripe → payments).
      const orchestrationInput = resolveOrchestrationBase.mock.calls[0]?.[0] as {
        requestedDossierCapabilities?: string[];
      };
      expect(orchestrationInput.requestedDossierCapabilities).toContain("payments");
    });

    it("BB#f3det1: approve-continuation whose provider already has files in the parent still takes the deterministic release (marker consumed before handoff)", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent", {
          suggestedProviders: ["stripe"],
        }),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      // The parent version already carries the stripe-checkout dossier (its
      // distinctive server route is present) → payments capability present →
      // no injection needed → the #493 deterministic policy still applies.
      resolveFollowUpPreviousFiles.mockResolvedValue([
        {
          path: "app/api/checkout-session/route.ts",
          content: "export async function POST() { return new Response(); }",
          language: "ts",
        },
        {
          path: "components/checkout-button.tsx",
          content: "export function CheckoutButton() { return null; }",
          language: "tsx",
        },
      ]);
      checkTier3ReadinessForVersion.mockResolvedValue({
        ok: true,
        spec: {
          requirements: [
            {
              key: "stripe",
              requiredRealEnvKeys: [],
              featureRuntimeEnvKeys: ["STRIPE_SECRET_KEY"],
            },
          ],
        },
      });
      consumeF3ContinuationMarker.mockResolvedValue(true);
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: "f3_deterministic_release_required",
        ready: false,
        parentVersionId: "ver_f2_parent",
      });
      // BB#f3det2 ordering: the marker is consumed BEFORE the user row is
      // persisted…
      expect(consumeF3ContinuationMarker).toHaveBeenCalledWith("chat_1", "msg_marker");
      // …and on a confirmed consume the user reply IS persisted.
      expect(addMessage).toHaveBeenCalledWith("chat_1", "user", "Godkänn förslag");
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("BB#f3det1 (Codex P1): an approved SIBLING provider of an already-present capability still runs the LLM round (dossier-id granularity)", async () => {
      // The parent carries clerk-auth (capability `auth` present at capability
      // level). Approving exact `supabase-auth` must still exempt the
      // deterministic backstop — capability-granularity would wrongly treat
      // the clerk sibling as satisfying the Supabase approval.
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent", {
          suggestedProviders: ["supabase-auth"],
        }),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      resolveFollowUpPreviousFiles.mockResolvedValue([
        {
          path: "lib/auth/clerk.ts",
          content: "export const clerk = {};",
          language: "ts",
        },
        {
          path: "components/auth-buttons.tsx",
          content: "export function AuthButtons() { return null; }",
          language: "tsx",
        },
        {
          path: "middleware.ts",
          content: "export default function middleware() {}",
          language: "ts",
        },
      ]);
      checkTier3ReadinessForVersion.mockResolvedValue({
        ok: true,
        spec: {
          requirements: [
            {
              key: "clerk",
              requiredRealEnvKeys: [],
              featureRuntimeEnvKeys: ["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"],
            },
          ],
        },
      });
      consumeF3ContinuationMarker.mockResolvedValue(true);
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Supabase auth wired</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      expect(createGenerationPipeline).toHaveBeenCalled();
    });

    it("BB#f3det1: a MIXED approval (one provider with parent files, one without) still runs the LLM round", async () => {
      // stripe's dossier files are present in the parent, but resend's are
      // not — ANY approved capability missing file evidence must exempt the
      // round from the deterministic backstop (helper returns true on first
      // missing capability).
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent", {
          suggestedProviders: ["stripe", "resend"],
        }),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      resolveFollowUpPreviousFiles.mockResolvedValue([
        {
          path: "app/api/checkout-session/route.ts",
          content: "export async function POST() { return new Response(); }",
          language: "ts",
        },
      ]);
      checkTier3ReadinessForVersion.mockResolvedValue({
        ok: true,
        spec: {
          requirements: [
            {
              key: "stripe",
              requiredRealEnvKeys: [],
              featureRuntimeEnvKeys: ["STRIPE_SECRET_KEY"],
            },
          ],
        },
      });
      consumeF3ContinuationMarker.mockResolvedValue(true);
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Resend wired</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      expect(createGenerationPipeline).toHaveBeenCalled();
    });

    it("BB#f3det1: an approve round with NO resolvable approvals keeps the deterministic backstop", async () => {
      // Empty marker providers + no persisted snapshot approvals → nothing to
      // inject → the #493 deterministic policy still applies (fail-open toward
      // the cheap path, never toward a silent skipped injection).
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent", {
          suggestedProviders: [],
        }),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      checkTier3ReadinessForVersion.mockResolvedValue({
        ok: true,
        spec: {
          requirements: [
            {
              key: "stripe",
              requiredRealEnvKeys: [],
              featureRuntimeEnvKeys: ["STRIPE_SECRET_KEY"],
            },
          ],
        },
      });
      consumeF3ContinuationMarker.mockResolvedValue(true);
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: "f3_deterministic_release_required",
      });
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("BB#f3det1: snapshot-persisted approved CAPABILITIES (empty providers) also exempt the deterministic backstop", async () => {
      // The union logic must honor durable f3ApprovedCapabilities from the
      // orchestration snapshot even when marker/persisted providers are empty.
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent", {
          suggestedProviders: [],
        }),
        orchestration_snapshot: { f3ApprovedCapabilities: ["payments"] },
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      checkTier3ReadinessForVersion.mockResolvedValue({
        ok: true,
        spec: {
          requirements: [
            {
              key: "stripe",
              requiredRealEnvKeys: [],
              featureRuntimeEnvKeys: ["STRIPE_SECRET_KEY"],
            },
          ],
        },
      });
      consumeF3ContinuationMarker.mockResolvedValue(true);
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Payments wired</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      expect(createGenerationPipeline).toHaveBeenCalled();
    });

    it("coach #503: an approved DOSSIER-LESS registry provider (posthog) runs the generic LLM round, never a deterministic fork without its code", async () => {
      // posthog exists in integrationRegistry (approvable via
      // suggestIntegration) but has NO backing dossier. The parent has no
      // posthog evidence in its file-derived spec → the deterministic
      // exact-file fork would ship zero PostHog code. Policy (2026-07-13):
      // generic LLM build path.
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent", {
          suggestedProviders: ["posthog"],
        }),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      checkTier3ReadinessForVersion.mockResolvedValue({
        ok: true,
        spec: { requirements: [] },
      });
      consumeF3ContinuationMarker.mockResolvedValue(true);
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>PostHog wired</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      expect(checkTier3ReadinessForVersion).toHaveBeenCalledWith(
        expect.objectContaining({
          versionId: "ver_f2_parent",
          pendingApprovedProviderKeys: ["posthog"],
        }),
      );
      expect(createGenerationPipeline).toHaveBeenCalled();
    });

    it("coach #503: a dossier-less provider ALREADY in the parent's file-derived spec keeps the deterministic release", async () => {
      // The parent's spec already carries posthog (its wiring exists in the
      // files) → nothing new to inject → #493's deterministic policy applies.
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent", {
          suggestedProviders: ["posthog"],
        }),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      checkTier3ReadinessForVersion.mockResolvedValue({
        ok: true,
        spec: {
          requirements: [
            {
              key: "posthog",
              requiredRealEnvKeys: [],
              featureRuntimeEnvKeys: ["NEXT_PUBLIC_POSTHOG_KEY"],
            },
          ],
        },
      });
      consumeF3ContinuationMarker.mockResolvedValue(true);
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: "f3_deterministic_release_required",
      });
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("BB#f3det2: a lost consume race on the deterministic approve path returns 409 without persisting an orphan user row", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent", {
          suggestedProviders: ["stripe"],
        }),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      // Provider files present → deterministic branch (not the injection path).
      resolveFollowUpPreviousFiles.mockResolvedValue([
        {
          path: "app/api/checkout-session/route.ts",
          content: "export async function POST() { return new Response(); }",
          language: "ts",
        },
      ]);
      checkTier3ReadinessForVersion.mockResolvedValue({
        ok: true,
        spec: {
          requirements: [
            {
              key: "stripe",
              requiredRealEnvKeys: [],
              featureRuntimeEnvKeys: ["STRIPE_SECRET_KEY"],
            },
          ],
        },
      });
      // A concurrent reply already claimed the marker: this consume reports 0 rows.
      consumeF3ContinuationMarker.mockResolvedValue(false);
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: "f3_continuation_race_lost",
        ready: false,
      });
      expect(consumeF3ContinuationMarker).toHaveBeenCalledWith("chat_1", "msg_marker");
      // BB#f3det2: the user row must NOT be persisted on a lost race, so a
      // retry cannot double-write it.
      expect(addMessage).not.toHaveBeenCalledWith("chat_1", "user", "Godkänn förslag");
      expect(createGenerationPipeline).not.toHaveBeenCalled();
    });

    it("keeps the env-requirement strict: inherited F3 still 412s when keys are missing", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent"),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      consumeF3ContinuationMarker.mockResolvedValue(true);
      checkTier3ReadinessForVersion.mockResolvedValue({
        ok: false,
        reason: "missing_env",
        readiness: {
          ready: false,
          missingByIntegration: { stripe: ["STRIPE_SECRET_KEY"] },
        },
      });
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(412);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body.error).toBe("tier3_env_not_ready");
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      // Codex P1 r3: a 412-aborted approval must NOT consume the marker —
      // after the user fixes the env keys, the same approval inherits F3.
      expect(consumeF3ContinuationMarker).not.toHaveBeenCalled();
      // Nothing was persisted either, so the pending walk stays armed.
      expect(addMessage).not.toHaveBeenCalled();
    });

    it("M#f3env1: pending approved clerk blocks with 412 before credits and marker consume", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent", {
          suggestedProviders: ["clerk"],
        }),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      checkTier3ReadinessForVersion.mockImplementation(
        async (params: { pendingApprovedProviderKeys?: string[] }) => {
          const pending = Array.isArray(params.pendingApprovedProviderKeys)
            ? params.pendingApprovedProviderKeys.map((key) => key.toLowerCase())
            : [];
          if (pending.includes("clerk")) {
            return {
              ok: false,
              reason: "missing_env",
              spec: { requirements: [] },
              readiness: {
                ready: false,
                missingByIntegration: [
                  {
                    key: "clerk",
                    name: "Clerk",
                    missing: [
                      "CLERK_SECRET_KEY",
                      "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
                    ],
                  },
                ],
              },
            };
          }
          return { ok: true, spec: { requirements: [] } };
        },
      );
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(412);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body.error).toBe("tier3_env_not_ready");
      expect(body.missingByIntegration).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: "clerk",
            missing: expect.arrayContaining([
              "CLERK_SECRET_KEY",
              "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
            ]),
          }),
        ]),
      );
      expect(checkTier3ReadinessForVersion).toHaveBeenCalledWith(
        expect.objectContaining({
          versionId: "ver_f2_parent",
          pendingApprovedProviderKeys: ["clerk"],
        }),
      );
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(consumeF3ContinuationMarker).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
    });

    it("does NOT consume the marker when the credit gate aborts the send (Codex P1 r3)", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: f3AwaitingHistory("ver_f2_parent"),
        orchestration_snapshot: null,
      });
      resolveChatPreferredVersionId.mockResolvedValue("ver_f2_parent");
      getVersionById.mockResolvedValue({ id: "ver_f2_parent", chat_id: "chat_1" });
      checkTier3ReadinessForVersion.mockResolvedValue(readyF3GateResult);
      prepareCredits.mockResolvedValueOnce({
        ok: false,
        response: new Response(JSON.stringify({ error: "insufficient_credits" }), {
          status: 402,
          headers: { "Content-Type": "application/json" },
        }),
      });
      mockApprovalReplyRequestMeta();

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: "Godkänn förslag" }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(402);
      // Credit abort → marker untouched → the retried approval inherits F3.
      expect(consumeF3ContinuationMarker).not.toHaveBeenCalled();
      expect(addMessage).not.toHaveBeenCalled();
      expect(createGenerationPipeline).not.toHaveBeenCalled();
      expect(prewarmPreviewSession).not.toHaveBeenCalled();
    });

    it("does NOT inherit for a plain design follow-up (no pending marker)", async () => {
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Design edit</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: "Uppdatera hero copy och CTA-knappen men behåll nuvarande design.",
          }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      expect(checkTier3ReadinessForVersion).not.toHaveBeenCalled();
      expect(resolveOrchestrationBase).toHaveBeenCalledWith(
        expect.objectContaining({ lifecycleStage: "design" }),
      );
      expect(createOwnEnginePipelineAndGenerationStream).toHaveBeenCalledWith(
        expect.objectContaining({
          includeIntegrationSignals: false,
          lifecycleParentVersionId: null,
        }),
      );
    });

    it("does NOT inherit after the marker is consumed — a design follow-up after finished F3 stays F2", async () => {
      getEngineChatByIdForRequest.mockResolvedValueOnce({
        id: "chat_1",
        project_id: "app_proj_1",
        scaffold_id: "scaffold_1",
        messages: [
          ...f3AwaitingHistory("ver_f2_parent"),
          {
            id: "msg_reply",
            chat_id: "chat_1",
            role: "user",
            content: "Godkänn förslag",
            ui_parts: null,
            token_count: null,
            created_at: "2026-07-03T10:02:00.000Z",
          },
          {
            id: "msg_f3_done",
            chat_id: "chat_1",
            role: "assistant",
            content: "Integrationerna är byggda.",
            ui_parts: null,
            token_count: null,
            created_at: "2026-07-03T10:05:00.000Z",
          },
        ],
        orchestration_snapshot: null,
      });
      createGenerationPipeline.mockReturnValue(
        buildPipelineStream([
          { event: "content", data: { text: "<main>Design edit</main>" } },
          { event: "done", data: { promptTokens: 5, completionTokens: 9 } },
        ]),
      );

      const response = await POST(
        new Request("https://example.com/api/engine/chats/chat_1/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: "Uppdatera hero copy och CTA-knappen men behåll nuvarande design.",
          }),
        }),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );

      expect(response.status).toBe(200);
      expect(checkTier3ReadinessForVersion).not.toHaveBeenCalled();
      expect(resolveOrchestrationBase).toHaveBeenCalledWith(
        expect.objectContaining({ lifecycleStage: "design" }),
      );
      expect(createOwnEnginePipelineAndGenerationStream).toHaveBeenCalledWith(
        expect.objectContaining({
          includeIntegrationSignals: false,
          lifecycleParentVersionId: null,
        }),
      );
    });
  });
});
