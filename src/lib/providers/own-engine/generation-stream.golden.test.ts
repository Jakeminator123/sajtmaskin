import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APICallError, jsonSchema, stepCountIs, streamText, tool } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV3 } from "ai/test";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { APIConnectionError, APIConnectionTimeoutError } from "openai";
import { DatabaseError } from "pg";
import { runWithGenerationWork } from "@/lib/gen/stream/generation-work";
import { parseSSEBuffer } from "@/lib/gen/stream/sse-parser";
import { formatSSEEvent } from "@/lib/streaming";
import type { FinalizeResult } from "@/lib/gen/stream/finalize-version";
import type { GenerationFinalizeInput } from "@/lib/gen/generation-input-package";
import { buildOrchestrationContract } from "@/lib/gen/orchestration-contract";

const finalizeAndSaveVersionMock = vi.hoisted(() => vi.fn());
const addMessageMock = vi.hoisted(() => vi.fn());
const failVersionVerificationMock = vi.hoisted(() => vi.fn());
const logGenerationMock = vi.hoisted(() => vi.fn());
const establishGenerationBillingMock = vi.hoisted(() => vi.fn());
const settleGenerationBillingMock = vi.hoisted(() => vi.fn());
const keepGenerationCleanupAliveMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/gen/stream/generation-work", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/gen/stream/generation-work")>(),
  keepGenerationCleanupAlive: keepGenerationCleanupAliveMock,
}));
vi.mock("@/lib/db/services/generation-billing", () => ({
  establishGenerationBilling: establishGenerationBillingMock,
  reattributeGenerationBillingUsage: vi.fn(),
  settleGenerationBilling: settleGenerationBillingMock,
}));
vi.mock("./generation-stream-post-finalize", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./generation-stream-post-finalize")>();
  return { ...actual, runOwnEngineStreamPostFinalize: vi.fn(actual.runOwnEngineStreamPostFinalize) };
});

vi.mock("@/lib/db/client", () => ({
  db: new Proxy({}, { get() { return vi.fn(); } }),
  dbConfigured: false,
}));

vi.mock("@/lib/db/chat-repository-pg", () => ({
  addMessage: addMessageMock,
  failVersionVerification: failVersionVerificationMock,
  logGeneration: logGenerationMock,
}));

vi.mock("@/lib/gen/stream/finalize-version", async () => ({
  PartialFileOutputError: (await import("@/lib/gen/stream/finalize-version/errors")).PartialFileOutputError,
  EmptyGenerationError: class EmptyGenerationError extends Error {
    readonly chatId: string;
    readonly scaffoldId: string | null;
    constructor(chatId: string, scaffoldId: string | null) {
      super("Generation produced no code output");
      this.name = "EmptyGenerationError";
      this.chatId = chatId;
      this.scaffoldId = scaffoldId;
    }
  },
  finalizeAndSaveVersion: finalizeAndSaveVersionMock,
}));

vi.mock("@/lib/logging/dev-log", () => ({
  devLogAppend: vi.fn(),
  devLogFinalizeSite: vi.fn(),
}));

vi.mock("@/lib/utils/debug", () => ({
  debugLog: vi.fn(),
  warnLog: vi.fn(),
  errorLog: vi.fn(),
}));

import { ChangeNotAppliedError, PartialFileOutputError } from "@/lib/gen/stream/finalize-version/errors";
import { createCommitCreditsOnce } from "@/lib/api/engine/chats/credits-handler";
import { OUR_FAULT_LOG_PREFIX } from "@/lib/db/chat-repository/generation-logs";
import { createOwnEngineGenerationStream } from "./generation-stream";
import { runOwnEngineStreamPostFinalize } from "./generation-stream-post-finalize";
import { STREAM_INCOMPLETE_CODE, STREAM_INCOMPLETE_SV } from "./provider-error-messages";
import { devLogAppend } from "@/lib/logging/dev-log";
import { errorLog } from "@/lib/utils/debug";
import { createCodeGenSSEStream } from "@/lib/gen/stream/stream-format";
import { buildMeta } from "@/lib/logging/generation-log-writer/status";
import {
  F3_CONTINUATION_EMPTY_QUESTION,
  F3_EMPTY_NO_CODE_REASON,
} from "@/lib/gen/stream/f3-continuation";

async function collectSseEvents(stream: ReadableStream<Uint8Array>): Promise<
  Array<{ event: string; data: unknown }>
> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buffer = "";
  const events: Array<{ event: string; data: unknown }> = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += dec.decode(value, { stream: true });
    const parsed = parseSSEBuffer(buffer);
    events.push(...parsed.events);
    buffer = parsed.remaining;
  }
  buffer += dec.decode();
  if (buffer.trim()) {
    const parsed = parseSSEBuffer(`${buffer}\n`);
    events.push(...parsed.events);
  }
  return events;
}

async function collectSseEventsUntilError(stream: ReadableStream<Uint8Array>): Promise<{
  events: Array<{ event: string; data: unknown }>;
  error: unknown;
}> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buffer = "";
  const events: Array<{ event: string; data: unknown }> = [];

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error("Expected stream to fail");
      buffer += dec.decode(value, { stream: true });
      const parsed = parseSSEBuffer(buffer);
      events.push(...parsed.events);
      buffer = parsed.remaining;
    }
  } catch (error) {
    return { events, error };
  }
}

function pipelineStreamFromSsePayload(payload: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload));
      controller.close();
    },
  });
}

describe("createOwnEngineGenerationStream (golden SSE)", () => {
  const commitCredits = vi.fn().mockResolvedValue(undefined);

  const mockFinalizeResult: FinalizeResult = {
    version: { id: "ver_golden_1" } as FinalizeResult["version"],
    messageId: "msg_golden_1",
    telemetryRecordId: null,
    previewUrl: "https://preview.example/golden",
    tier2PreviewUrl: null,
    filesJson: "{}",
    contentForVersion: "golden-content",
    preflight: {
      previewBlocked: false,
      verificationBlocked: false,
      previewBlockingReason: null,
      primaryPreviewTarget: "none",
      previewStart: {
        canStartPreview: false,
        primaryPreviewTarget: "none",
        shimBlocked: false,
        requiresEnvConfig: false,
        hasCriticalInstallRisk: false,
        hasCriticalCodeFailure: false,
        compatibilityPreviewAllowed: false,
        issueCounts: {
          code_structure_failure: 0,
          dependency_install_failure: 0,
          env_config_missing: 0,
          shim_preview_failure: 0,
          non_blocking_quality_warning: 0,
        },
        blockingCategories: [],
      },
      issueCount: 0,
      errorCount: 0,
      warningCount: 0,
    },
    rejectedShrinks: [],
    rejectedStructural: [],
    crossFileStubs: [],
  };

  beforeEach(() => {
    finalizeAndSaveVersionMock.mockReset();
    finalizeAndSaveVersionMock.mockResolvedValue(mockFinalizeResult);
    addMessageMock.mockReset();
    addMessageMock.mockResolvedValue(null);
    failVersionVerificationMock.mockReset();
    // Confirmed failed draft. Explicit null/throw cases override this; a
    // missing mark must not be treated as a successful recovery.
    failVersionVerificationMock.mockImplementation(async (versionId: string, summary: string) => ({
      id: versionId,
      release_state: "draft",
      verification_state: "failed",
      verification_summary: summary,
      promoted_at: null,
    }));
    logGenerationMock.mockReset();
    logGenerationMock.mockResolvedValue(null);
    commitCredits.mockClear();
    commitCredits.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it.each([
    ["done", formatSSEEvent("done", {}), undefined],
    ["fallback flush", "", "Done from fallback flush"],
  ])("carries the same decided package through %s without emitting it in SSE", async (_name, ending, logNote) => {
    const params = providerFaultParams("chat_decided", {});
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_800_000);
    finalizeAndSaveVersionMock.mockImplementationOnce(async () => {
      vi.mocked(Date.now).mockReturnValue(1_700_000_899_999);
      return mockFinalizeResult;
    });
    const routePlan: GenerationFinalizeInput["routePlan"] = {
      provenance: { primarySource: "prompt", sources: ["prompt"] },
      siteType: "one-page",
      reason: "decided empty routes",
      routes: [],
    };
    const generationInput: GenerationFinalizeInput = {
      buildSpec: params.buildSpec,
      resolvedScaffold: null,
      routePlan,
      orchestrationContract: buildOrchestrationContract({ buildSpec: params.buildSpec, resolvedScaffold: null, routePlan }),
      variantId: null,
      lineageHash: "decided-lineage",
      dossierSelection: { selected: [], poolSize: 0, byCapability: {} },
      preGenerationContracts: { contracts: { dataMode: "none", integrations: [], envVars: [] }, unresolvedDecisions: [] },
      removedCapabilities: [],
      removedDossierIds: [],
    };
    const events = await collectSseEvents(createOwnEngineGenerationStream({
      ...params,
      generationInput,
      pipelineStream: pipelineStreamFromSsePayload(formatSSEEvent("content", { text: "generated" }) + ending),
    }));
    expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(1);
    expect(finalizeAndSaveVersionMock.mock.calls[0]?.[0].generationInput).toBe(generationInput);
    expect(finalizeAndSaveVersionMock.mock.calls[0]?.[0].logNote).toBe(logNote);
    expect(events.find((event) => event.event === "meta")?.data).not.toHaveProperty("generationInput");
    expect(runOwnEngineStreamPostFinalize).toHaveBeenCalledWith(expect.objectContaining({
      requestDeadlineEpochMs: params.requestDeadlineEpochMs,
      recoveredAfterStreamAbort: ending === "",
    }));
    expect(events.find((event) => event.event === "meta")?.data).not.toHaveProperty("requestDeadlineEpochMs");
  });

  // Ägarbeslut 2026-12-10: vakten backade hela följdändringen. Finalize
  // sparade bara kvittot; ingen version, ingen debitering och inga postchecks.
  describe("a follow-up whose every change the guards reverted", () => {
    const reason = "Ändringsskyddet stoppade den eftersom den tog bort en illustration, och jag kunde inte bekräfta att du bad om det.";
    const receipt = `Jag kunde inte genomföra ändringen. Sajten är kvar som förut. ${reason}`;
    const reverted = () => new ChangeNotAppliedError({
      chatId: "chat_reverted_followup", messageId: "msg_receipt", reason, turnSummary: receipt, baseVersionId: "ver_previous",
    });
    const params = (overrides: Partial<Parameters<typeof createOwnEngineGenerationStream>[0]> = {}) => ({
      ...providerFaultParams("chat_reverted_followup", {}),
      previousFiles: [{ path: "app/page.tsx", language: "tsx", content: "export default () => <main>Saved</main>" }],
      previousVersionId: "ver_previous",
      pipelineStream: pipelineStreamFromSsePayload(formatSSEEvent("content", { text: "generated" }) + formatSSEEvent("done", {})),
      ...overrides,
    });

    it("ends calmly without a version, charges nothing and completes the order", async () => {
      finalizeAndSaveVersionMock.mockRejectedValueOnce(reverted());
      const onCompleted = vi.fn(async () => {});
      const onConfirmedNoArtifact = vi.fn(async () => {});
      const events = await collectSseEvents(createOwnEngineGenerationStream(params({ onCompleted, onConfirmedNoArtifact })));
      expect(events.find((event) => event.event === "turn-summary")?.data).toEqual({ text: receipt });
      expect(events.at(-1)).toEqual({
        event: "done",
        data: expect.objectContaining({
          chatId: "chat_reverted_followup", versionId: null, messageId: "msg_receipt", awaitingInput: false,
          reason: "change_not_applied", changeNotApplied: { reason }, baseVersionId: "ver_previous",
        }),
      });
      expect(events.some((event) => event.event === "error")).toBe(false);
      expect(commitCredits).not.toHaveBeenCalled();
      expect(runOwnEngineStreamPostFinalize).not.toHaveBeenCalled();
      expect(onCompleted).toHaveBeenCalledWith(undefined);
      expect(onConfirmedNoArtifact).not.toHaveBeenCalled();
      expect(devLogAppend).toHaveBeenCalledWith("in-progress", expect.objectContaining({
        type: "site.change_not_applied", chatId: "chat_reverted_followup", baseVersionId: "ver_previous",
      }));
    });

    // Samma kreditgrind som byggrouten: en vanlig kund och en kampanjkund i
    // snabbfasen. Inget av dem når saldot eller kampanjens gratistur.
    it.each([
      ["a regular customer", undefined],
      ["a campaign customer on a free turn", { entitlementId: "ent_1", phase: "quick_followup_2" }],
    ])("charges %s nothing", async (_label, campaignBenefit) => {
      const commit = vi.fn(async () => {});
      const realCommitCredits = createCommitCreditsOnce({
        ok: true, user: { id: "user_1" }, isTest: false, commit, ...(campaignBenefit && { campaignBenefit }),
      } as never);
      finalizeAndSaveVersionMock.mockRejectedValueOnce(reverted());
      const events = await collectSseEvents(createOwnEngineGenerationStream(params({ commitCredits: realCommitCredits })));
      expect(events.at(-1)?.data).toMatchObject({ versionId: null, reason: "change_not_applied" });
      expect(commit).not.toHaveBeenCalled();
      expect(establishGenerationBillingMock).not.toHaveBeenCalled();
      expect(settleGenerationBillingMock).not.toHaveBeenCalled();
    });

    // SM-214: the reverted follow-up is not the customer's failure (fynd 3 on
    // #2237), so it stays out of the five, but its model cost cannot repeat
    // freely: the customer can repeat it, so it counts toward the cap of ten
    // (the coordinator's decision 2026-12-14), after the order completed.
    it("counts toward the cap of ten, never toward the five", async () => {
      finalizeAndSaveVersionMock.mockRejectedValueOnce(reverted());
      const onCompleted = vi.fn(async () => {});
      const unbilled = vi.fn(async (_reason: string, _kind: "counted" | "repeated" | "journal") => {});
      await collectSseEvents(createOwnEngineGenerationStream(params({ onCompleted, onUnbilledWithoutVersion: unbilled })));
      expect(unbilled).toHaveBeenCalledExactlyOnceWith("change_not_applied", "repeated");
      expect(onCompleted.mock.invocationCallOrder[0]!).toBeLessThan(unbilled.mock.invocationCallOrder[0]!);
    });

    it("does not count a reverted follow-up after the customer's stop", async () => {
      finalizeAndSaveVersionMock.mockRejectedValueOnce(reverted());
      const unbilled = vi.fn(async (_reason: string, _kind: "counted" | "repeated" | "journal") => {});
      await collectSseEvents(createOwnEngineGenerationStream(params({
        abortSignal: AbortSignal.abort(), onUnbilledWithoutVersion: unbilled,
      })));
      expect(unbilled).not.toHaveBeenCalled();
    });
  });

  it("emits chatId, meta, forwarded content, then done with version after pipeline done", async () => {
    const pipelinePayload =
      formatSSEEvent("content", { text: "### Out\n\nHello from pipeline." }) +
      formatSSEEvent("done", { promptTokens: 3, completionTokens: 4 });

    const out = createOwnEngineGenerationStream({
      chatId: "chat_golden",
      pipelineStream: pipelineStreamFromSsePayload(pipelinePayload),
      meta: {
        modelId: "gpt-5.4",
        modelTier: "pro",
        buildProfileId: "default",
        buildProfileLabel: "Default",
        enginePath: "own-engine",
        thinking: false,
      },
      engineModel: "gpt-5.4",
      requestDeadlineEpochMs: 1_700_000_900_000,
      optimizedMessage: "build me a page",
      engineIntent: "website",
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 48_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
      },
      routePlan: null,
      resolvedScaffold: null,
      urlMap: {},
      commitCredits,
    });

    const events = await collectSseEvents(out);
    const names = events.map((e) => e.event);

    expect(names[0]).toBe("chatId");
    expect(names[1]).toBe("meta");
    expect(names[names.length - 1]).toBe("done");

    expect(events[0]?.data).toEqual({ id: "chat_golden" });
    expect((events[1]?.data as Record<string, unknown>).enginePath).toBe("own-engine");
    const contentPayload = events
      .filter((e) => e.event === "content")
      .map((e) => e.data)
      .join("");
    expect(contentPayload).toContain("Hello from pipeline.");

    const doneData = events.at(-1)?.data as Record<string, unknown>;
    expect(doneData.chatId).toBe("chat_golden");
    expect(doneData.versionId).toBe("ver_golden_1");
    expect(doneData.messageId).toBe("msg_golden_1");
    expect(doneData.previewUrl).toBeNull();
    expect(doneData.previewBlocked).toBe(false);
    expect(doneData.verificationBlocked).toBe(false);

    expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(1);
    const finalizeArg = finalizeAndSaveVersionMock.mock.calls[0]?.[0] as {
      accumulatedContent: string;
      chatId: string;
    };
    expect(finalizeArg.chatId).toBe("chat_golden");
    expect(finalizeArg.accumulatedContent).toContain("Hello from pipeline.");

    expect(commitCredits).toHaveBeenCalled();
  });

  it("forwards accumulatedThinkingRef.current into finalize at done time", async () => {
    const pipelinePayload =
      formatSSEEvent("content", { text: "code" }) +
      formatSSEEvent("done", { promptTokens: 1, completionTokens: 1 });

    // Simulates the pipeline reporting the accumulated reasoning before
    // the SSE consumer processes the `done` event (matches the real
    // ordering enforced in `stream-format.ts`).
    const ref = { current: "I picked the hero scaffold because…" };

    const out = createOwnEngineGenerationStream({
      chatId: "chat_thinking",
      pipelineStream: pipelineStreamFromSsePayload(pipelinePayload),
      meta: {
        modelId: "gpt-5.4",
        modelTier: "pro",
        buildProfileId: "default",
        buildProfileLabel: "Default",
        enginePath: "own-engine",
        thinking: true,
      },
      engineModel: "gpt-5.4",
      requestDeadlineEpochMs: 1_700_000_900_000,
      optimizedMessage: "build me a page",
      engineIntent: "website",
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 48_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
      },
      routePlan: null,
      resolvedScaffold: null,
      urlMap: {},
      commitCredits,
      accumulatedThinkingRef: ref,
    });

    await collectSseEvents(out);

    expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(1);
    const finalizeArg = finalizeAndSaveVersionMock.mock.calls[0]?.[0] as {
      accumulatedThinking?: string | null;
    };
    expect(finalizeArg.accumulatedThinking).toBe("I picked the hero scaffold because…");
  });

  describe("BILD 2 B: the opening image started with the code", () => {
    const streamParams = (chatId: string, payload: string) => ({
      chatId,
      pipelineStream: pipelineStreamFromSsePayload(payload),
      meta: {
        modelId: "gpt-5.4", modelTier: "pro", buildProfileId: "default", buildProfileLabel: "Default",
        enginePath: "own-engine", thinking: false,
      },
      engineModel: "gpt-5.4",
      requestDeadlineEpochMs: 1_700_000_900_000,
      optimizedMessage: "build me a page",
      engineIntent: "website" as const,
      buildSpec: {
        buildIntent: "website", generationMode: "init", changeScope: "redesign", scaffoldId: null,
        routePlanSummary: "prompt:one-page:/", stylePack: "brand-led", qualityTarget: "standard", stage: "design",
        verificationPolicy: "standard", contextPolicy: "normal", referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: { scaffoldChars: 48_000, refsChars: 24_000, systemContextChars: 96_000 },
      } as Parameters<typeof createOwnEngineGenerationStream>[0]["buildSpec"],
      routePlan: null,
      resolvedScaffold: null,
      urlMap: {},
      commitCredits,
    });
    const done = formatSSEEvent("content", { text: "code" }) + formatSSEEvent("done", { promptTokens: 1, completionTokens: 1 });

    it("hands finalize the build's creator and settles the image once the run has ended", async () => {
      const session = { generate: vi.fn(), prefetch: vi.fn(), settle: vi.fn(async () => {}) };
      await collectSseEvents(createOwnEngineGenerationStream({ ...streamParams("chat_prefetch", done), openingAiImageSession: session }));
      expect(finalizeAndSaveVersionMock.mock.calls[0]?.[0].openingAiImage).toBe(session.generate);
      await vi.waitFor(() => expect(session.settle).toHaveBeenCalledOnce());
    });

    // The user's build lock and the build receipt are released when the
    // build's tracked work has settled. An image still on its way must not
    // hold them: the customer answering a question or pressing «Försök igen»
    // would get «bygge pågår» for up to a minute.
    it("releases the build when a run without a version ends, before the image has landed, and settles it after", async () => {
      let landImage!: () => void;
      const imageRow = vi.fn();
      const settle = vi.fn(() => new Promise<void>((resolve) => { landImage = () => { imageRow(); resolve(); }; }));
      const session = { generate: vi.fn(), prefetch: vi.fn(), settle };
      const released = vi.fn();
      await runWithGenerationWork(async (completion) => {
        const out = createOwnEngineGenerationStream({ ...streamParams("chat_prefetch_early_end", ""), openingAiImageSession: session });
        const events = await collectSseEvents(out);
        expect(events.find((event) => event.event === "done")?.data).toMatchObject({ versionId: null });
        await vi.waitFor(() => expect(settle).toHaveBeenCalledOnce());
        void completion()?.then(released);
        await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());
        expect(imageRow).not.toHaveBeenCalled();
      });
      // The platform keeps the invocation alive until the image has settled.
      expect(keepGenerationCleanupAliveMock).toHaveBeenCalledOnce();
      const kept = vi.fn();
      void keepGenerationCleanupAliveMock.mock.calls[0][0].then(kept);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(kept).not.toHaveBeenCalled();
      landImage();
      await vi.waitFor(() => expect(kept).toHaveBeenCalledOnce());
      expect(imageRow).toHaveBeenCalledOnce();
    });

    it("settles the image also when finalize fails", async () => {
      finalizeAndSaveVersionMock.mockRejectedValue(new Error("finalize failed"));
      const session = { generate: vi.fn(), prefetch: vi.fn(), settle: vi.fn(async () => {}) };
      await collectSseEventsUntilError(createOwnEngineGenerationStream({ ...streamParams("chat_prefetch_fail", done), openingAiImageSession: session }))
        .catch(() => undefined);
      await vi.waitFor(() => expect(session.settle).toHaveBeenCalledOnce());
    });

    it("settles the image also when the run itself fails", async () => {
      const billingDown = new Error("billing down");
      const session = { generate: vi.fn(), prefetch: vi.fn(), settle: vi.fn(async () => {}) };
      const result = await collectSseEventsUntilError(createOwnEngineGenerationStream({
        ...streamParams("chat_prefetch_run_fail", ""),
        // The customer's stop is charged without a version (F07), so the
        // failing charge fails the run.
        abortSignal: AbortSignal.abort(),
        commitCredits: vi.fn().mockRejectedValue(billingDown),
        openingAiImageSession: session,
      }));
      expect(result.error).toBe(billingDown);
      await vi.waitFor(() => expect(session.settle).toHaveBeenCalledOnce());
    });

    it("leaves a build without a prefetched image exactly as before", async () => {
      await collectSseEvents(createOwnEngineGenerationStream(streamParams("chat_no_prefetch", done)));
      expect(finalizeAndSaveVersionMock.mock.calls[0]?.[0]).not.toHaveProperty("openingAiImage");
    });
  });

  it("turns tool-only suggestIntegration output into explicit awaiting input", async () => {
    const EmptyGenerationError = (await import("@/lib/gen/stream/finalize-version"))
      .EmptyGenerationError;
    finalizeAndSaveVersionMock.mockRejectedValueOnce(
      new EmptyGenerationError("chat_tool_only", null),
    );
    const pipelinePayload =
      formatSSEEvent("tool-call", {
        toolName: "suggestIntegration",
        args: {
          provider: "stripe",
          name: "Stripe",
          envVars: ["STRIPE_SECRET_KEY"],
        },
      }) +
      formatSSEEvent("done", { promptTokens: 2, completionTokens: 1 });

    const out = createOwnEngineGenerationStream({
      chatId: "chat_tool_only",
      pipelineStream: pipelineStreamFromSsePayload(pipelinePayload),
      meta: {
        modelId: "gpt-5.4",
        modelTier: "pro",
        buildProfileId: "default",
        buildProfileLabel: "Default",
        enginePath: "own-engine",
        thinking: false,
      },
      engineModel: "gpt-5.4",
      requestDeadlineEpochMs: 1_700_000_900_000,
      optimizedMessage: "bygg integrationer",
      engineIntent: "website",
      buildSpec: {
        buildIntent: "website",
        generationMode: "followUp",
        changeScope: "local-layout",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "integrations",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 48_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
      },
      routePlan: null,
      resolvedScaffold: null,
      urlMap: {},
      commitCredits,
      lifecycleParentVersionId: "ver_f2_parent",
    });

    const events = await collectSseEvents(out);
    const doneData = events.find((event) => event.event === "done")?.data as Record<
      string,
      unknown
    >;

    expect(doneData.versionId).toBeNull();
    expect(doneData.awaitingInput).toBe(true);
    expect(doneData.reason).toBe("tool_only_empty_generation");
    expect(doneData.toolCalls).toEqual(["suggestIntegration"]);
    expect(String(doneData.awaitingInputPrompt)).toContain("Integrationer signalerades");
    expect(events.some((event) => event.event === "integration")).toBe(true);
    expect(events.some((event) => event.event === "content")).toBe(true);
    expect(devLogAppend).toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({
        type: "site.awaiting_input",
        chatId: "chat_tool_only",
        reason: "tool_only_empty_generation",
        toolCalls: ["suggestIntegration"],
      }),
    );

    // P1 F3-entry: the awaiting-input question is persisted WITH the
    // F3-continuation marker so the follow-up route can inherit the
    // integrations stage server-side for the user's direct reply.
    expect(addMessageMock).toHaveBeenCalledTimes(1);
    const [persistChatId, persistRole, persistContent, , persistUiParts] =
      addMessageMock.mock.calls[0] as [
        string,
        string,
        string,
        unknown,
        Array<Record<string, unknown>>,
      ];
    expect(persistChatId).toBe("chat_tool_only");
    expect(persistRole).toBe("assistant");
    expect(persistContent).toContain("Integrationer signalerades");
    const markerOutput = persistUiParts?.[0]?.output as Record<string, unknown>;
    expect(persistUiParts?.[0]?.type).toBe("tool:awaiting-input");
    expect(markerOutput.f3Continuation).toBe(true);
    expect(markerOutput.lifecycleStage).toBe("integrations");
    expect(markerOutput.parentVersionId).toBe("ver_f2_parent");
    // P2 F3-loop: the marker carries the signaled providers (approval →
    // dossier-capability injection) and the loop-breaker round counter.
    expect(markerOutput.suggestedProviders).toEqual(["stripe"]);
    expect(markerOutput.toolOnlyRounds).toBe(1);
    // Canonical quick-replies persisted (server classifies against these) and
    // a toolName that must not trip the client's integration/env filters.
    expect(markerOutput.options).toEqual(["Godkänn förslag", "Avvisa förslag", "Annat"]);
    expect(String(persistUiParts?.[0]?.toolName).toLowerCase()).not.toContain("integration");
  });

  it("does NOT persist an F3-continuation marker for an F2 (fidelity2) tool-only run", async () => {
    const EmptyGenerationError = (await import("@/lib/gen/stream/finalize-version"))
      .EmptyGenerationError;
    finalizeAndSaveVersionMock.mockRejectedValueOnce(
      new EmptyGenerationError("chat_f2_tool_only", null),
    );
    // In F2 a well-formed suggestIntegration is still REGISTERED (the SSE is
    // dropped — F2-mute net) so the run parks in the same awaiting-input
    // prompt. The F3-continuation marker must NOT be persisted here: an F2
    // reply must never inherit the integrations stage.
    const pipelinePayload =
      formatSSEEvent("tool-call", {
        toolName: "suggestIntegration",
        args: {
          provider: "stripe",
          name: "Stripe",
          envVars: ["STRIPE_SECRET_KEY"],
        },
      }) +
      formatSSEEvent("done", { promptTokens: 2, completionTokens: 1 });

    const out = createOwnEngineGenerationStream({
      chatId: "chat_f2_tool_only",
      pipelineStream: pipelineStreamFromSsePayload(pipelinePayload),
      meta: {
        modelId: "gpt-5.4",
        modelTier: "pro",
        buildProfileId: "default",
        buildProfileLabel: "Default",
        enginePath: "own-engine",
        thinking: false,
      },
      engineModel: "gpt-5.4",
      requestDeadlineEpochMs: 1_700_000_900_000,
      optimizedMessage: "uppdatera hero",
      engineIntent: "website",
      buildSpec: {
        buildIntent: "website",
        generationMode: "followUp",
        changeScope: "local-layout",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 48_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
      },
      routePlan: null,
      resolvedScaffold: null,
      urlMap: {},
      commitCredits,
    });

    const events = await collectSseEvents(out);
    const doneData = events.find((event) => event.event === "done")?.data as Record<
      string,
      unknown
    >;

    expect(doneData.versionId).toBeNull();
    // Same awaiting-input contract as before (pinned by stream/route.test.ts)…
    expect(doneData.reason).toBe("tool_only_empty_generation");
    // …but no F3 marker: the reply to an F2 run must not inherit F3.
    expect(addMessageMock).not.toHaveBeenCalled();
  });

  // ── C1/C3 (empty-output tool feedback fix, prod chat e298da50) ───────────
  it("F2 (fidelity2, default lane): malformed-only suggestIntegration call gets a helpful awaiting-input response instead of the generic 'no code' dead end", async () => {
    const EmptyGenerationError = (await import("@/lib/gen/stream/finalize-version"))
      .EmptyGenerationError;
    finalizeAndSaveVersionMock.mockRejectedValueOnce(
      new EmptyGenerationError("chat_f2_malformed", null),
    );
    // Reproduces the prod bug: free chat text ("Bygg integrationer nu") with
    // no lifecycleStage meta runs the default F2 lane. The model emits ONLY
    // a malformed suggestIntegration call (no provider/name, no envVars) —
    // the #375 guard drops it silently before it reaches toolCallNames, so
    // this round looked completely silent to `handleEmptyGeneration` and
    // fell into the generic "Försök igen med samma prompt" dead end.
    const pipelinePayload =
      formatSSEEvent("tool-call", {
        toolName: "suggestIntegration",
        args: { name: "integration" },
      }) + formatSSEEvent("done", { promptTokens: 2, completionTokens: 0 });

    const out = createOwnEngineGenerationStream({
      chatId: "chat_f2_malformed",
      pipelineStream: pipelineStreamFromSsePayload(pipelinePayload),
      meta: {
        modelId: "gpt-5.4",
        modelTier: "pro",
        buildProfileId: "default",
        buildProfileLabel: "Default",
        enginePath: "own-engine",
        thinking: false,
      },
      engineModel: "gpt-5.4",
      requestDeadlineEpochMs: 1_700_000_900_000,
      optimizedMessage: "Bygg integrationer nu",
      engineIntent: "website",
      buildSpec: {
        buildIntent: "website",
        generationMode: "followUp",
        changeScope: "local-layout",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 48_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
      },
      routePlan: null,
      resolvedScaffold: null,
      urlMap: {},
      commitCredits,
    });

    const events = await collectSseEvents(out);
    const doneData = events.find((e) => e.event === "done")?.data as Record<string, unknown>;

    expect(doneData.toolCalls).toEqual([]);
    expect(doneData.versionId).toBeNull();
    expect(doneData.awaitingInput).toBe(true);
    expect(doneData.reason).toBe("malformed_integration_tool_call_empty_generation");
    expect(String(doneData.awaitingInputPrompt)).toContain("kunde inte tolkas");
    expect(String(doneData.awaitingInputPrompt)).toContain("integrationsbygget");
    expect(String(doneData.awaitingInputPrompt)).not.toContain(
      "Försök igen med samma prompt",
    );
    const contentPayload = events
      .filter((e) => e.event === "content")
      .map((e) => e.data)
      .join("");
    expect(contentPayload).toContain("kunde inte tolkas");

    // No F3-continuation marker: this is the F2 lane, so the reply must
    // not inherit the integrations stage (same contract as the well-formed
    // F2 tool-only test above).
    expect(addMessageMock).not.toHaveBeenCalled();
  });

  it("F3 (fidelity3): malformed-only suggestIntegration call still takes the silent-F3 loop-breaker path (regression guard, unchanged by C1)", async () => {
    const EmptyGenerationError = (await import("@/lib/gen/stream/finalize-version"))
      .EmptyGenerationError;
    finalizeAndSaveVersionMock.mockRejectedValueOnce(
      new EmptyGenerationError("chat_f3_malformed", null),
    );
    const pipelinePayload =
      formatSSEEvent("tool-call", {
        toolName: "suggestIntegration",
        args: { name: "integration" },
      }) + formatSSEEvent("done", { promptTokens: 2, completionTokens: 0 });

    const out = createOwnEngineGenerationStream({
      chatId: "chat_f3_malformed",
      pipelineStream: pipelineStreamFromSsePayload(pipelinePayload),
      meta: {
        modelId: "gpt-5.4",
        modelTier: "pro",
        buildProfileId: "default",
        buildProfileLabel: "Default",
        enginePath: "own-engine",
        thinking: false,
      },
      engineModel: "gpt-5.4",
      requestDeadlineEpochMs: 1_700_000_900_000,
      optimizedMessage: "Bygg integrationer nu utifrån den finaliserade designversionen.",
      engineIntent: "website",
      buildSpec: {
        buildIntent: "website",
        generationMode: "followUp",
        changeScope: "local-layout",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "integrations",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 48_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
      },
      routePlan: null,
      resolvedScaffold: null,
      urlMap: {},
      commitCredits,
      lifecycleParentVersionId: "ver_f2_parent",
    });

    const events = await collectSseEvents(out);
    const doneData = events.find((e) => e.event === "done")?.data as Record<string, unknown>;

    // Unchanged from the pre-C1 contract: F3's own isSilentF3NoCode branch
    // (f3-continuation.ts) owns this case, with an F3-continuation marker —
    // the malformed-call counter added by C1 must not short-circuit it.
    expect(doneData.reason).toBe("f3_empty_no_code_generation");
    expect(doneData.awaitingInput).toBe(true);
    expect(addMessageMock).toHaveBeenCalledTimes(1);
  });

  // ── P2 F3-loop: loop-breaker rounds (BUG-SWARM-BACKLOG åtgärd 3) ─────────
  const f3ToolOnlyBuildSpec = {
    buildIntent: "website",
    generationMode: "followUp",
    changeScope: "local-layout",
    scaffoldId: null,
    routePlanSummary: "prompt:one-page:/",
    stylePack: "brand-led",
    qualityTarget: "standard",
    stage: "integrations",
    verificationPolicy: "standard",
    contextPolicy: "normal",
    referenceCategories: ["marketing-sites"],
    forbiddenPatterns: ["leave_bracket_placeholders"],
    tokenBudgets: {
      scaffoldChars: 48_000,
      refsChars: 24_000,
      systemContextChars: 96_000,
    },
  } as Parameters<typeof createOwnEngineGenerationStream>[0]["buildSpec"];

  function f3ToolOnlyStreamParams(
    chatId: string,
    priorRounds: number,
  ): Parameters<typeof createOwnEngineGenerationStream>[0] {
    const pipelinePayload =
      formatSSEEvent("tool-call", {
        toolName: "suggestIntegration",
        args: {
          provider: "stripe",
          name: "Stripe",
          envVars: ["STRIPE_SECRET_KEY"],
        },
      }) + formatSSEEvent("done", { promptTokens: 2, completionTokens: 1 });
    return {
      chatId,
      pipelineStream: pipelineStreamFromSsePayload(pipelinePayload),
      meta: {
        modelId: "gpt-5.4",
        modelTier: "pro",
        buildProfileId: "default",
        buildProfileLabel: "Default",
        enginePath: "own-engine",
        thinking: false,
      },
      engineModel: "gpt-5.4",
      requestDeadlineEpochMs: 1_700_000_900_000,
      optimizedMessage: "Godkänn förslag",
      engineIntent: "website",
      buildSpec: f3ToolOnlyBuildSpec,
      routePlan: null,
      resolvedScaffold: null,
      urlMap: {},
      commitCredits,
      lifecycleParentVersionId: "ver_f2_parent",
      f3PriorToolOnlyRounds: priorRounds,
    };
  }

  it.each(["question", "version"])("confirms the persisted %s with no original response reader", async ending => {
    const onCompleted = vi.fn(async () => {});
    if (ending === "question") {
      const { EmptyGenerationError } = await import("@/lib/gen/stream/finalize-version");
      finalizeAndSaveVersionMock.mockRejectedValueOnce(new EmptyGenerationError("chat_receipt_terminal", null));
    }
    await runWithGenerationWork(async completion => {
      const stream = createOwnEngineGenerationStream({
        ...(ending === "question" ? f3ToolOnlyStreamParams("chat_receipt_terminal", 0) : {
          ...providerFaultParams("chat_receipt_terminal", {}),
          pipelineStream: pipelineStreamFromSsePayload(formatSSEEvent("content", { text: "generated output" }) + formatSSEEvent("done", {})),
        }),
        onCompleted,
      });
      await completion();
      await stream.cancel();
    });
    expect(onCompleted).toHaveBeenCalledOnce();
    if (ending === "question") {
      expect(onCompleted).toHaveBeenCalledWith(undefined);
      expect(addMessageMock.mock.invocationCallOrder[0]).toBeLessThan(onCompleted.mock.invocationCallOrder[0]);
    } else {
      const saved = await finalizeAndSaveVersionMock.mock.results[0].value;
      expect(onCompleted).toHaveBeenCalledWith(saved.version.id);
      expect(finalizeAndSaveVersionMock.mock.invocationCallOrder[0]).toBeLessThan(onCompleted.mock.invocationCallOrder[0]);
    }
  });

  it.each(["question", "version"])("keeps a successful %s successful when receipt observation cannot be saved", async ending => {
    const onCompleted = vi.fn(async () => { throw new Error("Receipt DB unavailable"); });
    if (ending === "question") {
      const { EmptyGenerationError } = await import("@/lib/gen/stream/finalize-version");
      finalizeAndSaveVersionMock.mockRejectedValueOnce(new EmptyGenerationError("chat_receipt_observer_failure", null));
    }
    const events = await collectSseEvents(createOwnEngineGenerationStream({
      ...(ending === "question" ? f3ToolOnlyStreamParams("chat_receipt_observer_failure", 0) : {
        ...providerFaultParams("chat_receipt_observer_failure", {}),
        pipelineStream: pipelineStreamFromSsePayload(formatSSEEvent("content", { text: "generated output" }) + formatSSEEvent("done", {})),
      }),
      onCompleted,
    }));
    expect(onCompleted).toHaveBeenCalledOnce();
    expect(events.filter(event => event.event === "done")).toHaveLength(1);
    expect(events.filter(event => event.event === "error")).toHaveLength(0);
    expect(events.find(event => event.event === "done")?.data).toMatchObject(ending === "question" ? { awaitingInput: true } : { versionId: "ver_golden_1" });
    expect(finalizeAndSaveVersionMock).toHaveBeenCalledOnce();
    expect(commitCredits).toHaveBeenCalledOnce();
  });

  it("keeps a failed question write uncertain", async () => {
    const onCompleted = vi.fn(async () => {});
    const { EmptyGenerationError } = await import("@/lib/gen/stream/finalize-version");
    finalizeAndSaveVersionMock.mockRejectedValueOnce(new EmptyGenerationError("chat_receipt_no_question", null));
    addMessageMock.mockRejectedValueOnce(new Error("DB unavailable"));
    await collectSseEvents(createOwnEngineGenerationStream({ ...f3ToolOnlyStreamParams("chat_receipt_no_question", 0), onCompleted }));
    expect(onCompleted).not.toHaveBeenCalled();
  });

  it("observes engine billing completion after reader cancellation", async () => {
    let finishBilling!: () => void;
    const billing = new Promise<void>((resolve) => { finishBilling = resolve; });
    commitCredits.mockReturnValueOnce(billing);
    const executionFinished = vi.fn();
    await runWithGenerationWork(async (completion) => {
      const stream = createOwnEngineGenerationStream({
        ...f3ToolOnlyStreamParams("chat_cancel_billing", 0),
        pipelineStream: new ReadableStream<Uint8Array>(),
      });
      const execution = completion()!.then(executionFinished);
      await stream.cancel("client disconnected");
      await vi.waitFor(() => expect(commitCredits).toHaveBeenCalledOnce());
      expect(executionFinished).not.toHaveBeenCalled();
      finishBilling();
      await execution;
      expect(executionFinished).toHaveBeenCalledOnce();
    });
  });

  it("round 2 (approval STILL tool-only): persists a closure-offering marker, not the identical question", async () => {
    const EmptyGenerationError = (await import("@/lib/gen/stream/finalize-version"))
      .EmptyGenerationError;
    finalizeAndSaveVersionMock.mockRejectedValueOnce(
      new EmptyGenerationError("chat_loop_2", null),
    );

    const out = createOwnEngineGenerationStream(f3ToolOnlyStreamParams("chat_loop_2", 1));
    const events = await collectSseEvents(out);
    const doneData = events.find((e) => e.event === "done")?.data as Record<string, unknown>;

    expect(doneData.reason).toBe("tool_only_empty_generation");
    expect(doneData.awaitingInput).toBe(true);
    // Honest loop-breaker copy — offers closure instead of an identical loop.
    expect(String(doneData.awaitingInputPrompt)).toContain("försöka en sista gång");
    expect(String(doneData.awaitingInputPrompt)).not.toContain(
      "Integrationer signalerades",
    );

    expect(addMessageMock).toHaveBeenCalledTimes(1);
    const [, , persistContent, , persistUiParts] = addMessageMock.mock.calls[0] as [
      string,
      string,
      string,
      unknown,
      Array<Record<string, unknown>>,
    ];
    expect(persistContent).toContain("försöka en sista gång");
    const markerOutput = persistUiParts?.[0]?.output as Record<string, unknown>;
    expect(markerOutput.f3Continuation).toBe(true);
    expect(markerOutput.toolOnlyRounds).toBe(2);
    expect(markerOutput.suggestedProviders).toEqual(["stripe"]);
  });

  it("round 3 (second repeated tool-only): terminal calm close — NO new marker, no awaiting-input", async () => {
    const EmptyGenerationError = (await import("@/lib/gen/stream/finalize-version"))
      .EmptyGenerationError;
    finalizeAndSaveVersionMock.mockRejectedValueOnce(
      new EmptyGenerationError("chat_loop_3", null),
    );

    const out = createOwnEngineGenerationStream(f3ToolOnlyStreamParams("chat_loop_3", 2));
    const events = await collectSseEvents(out);
    const doneData = events.find((e) => e.event === "done")?.data as Record<string, unknown>;

    expect(doneData.reason).toBe("tool_only_rounds_exhausted");
    expect(doneData.awaitingInput).toBe(false);
    expect(doneData.versionId).toBeNull();

    // A terminal assistant message IS persisted — but WITHOUT any
    // F3-continuation marker (no ui_parts), so the next user message runs
    // as a plain F2 follow-up instead of a third identical dialog.
    expect(addMessageMock).toHaveBeenCalledTimes(1);
    const persistArgs = addMessageMock.mock.calls[0] as unknown[];
    expect(String(persistArgs[2])).toContain("Integrationsbygget avslutades");
    expect(persistArgs[4]).toBeUndefined();

    const contentPayload = events
      .filter((e) => e.event === "content")
      .map((e) => e.data)
      .join("");
    expect(contentPayload).toContain("Integrationsbygget avslutades");
  });

  it("first tool-only round but PARENT already has the integration code: honest 'finns redan i designversionen' copy, never 'inga kodfiler' (F3 parent-has-code)", async () => {
    const EmptyGenerationError = (await import("@/lib/gen/stream/finalize-version"))
      .EmptyGenerationError;
    finalizeAndSaveVersionMock.mockRejectedValueOnce(
      new EmptyGenerationError("chat_parent_has_code", null),
    );

    const out = createOwnEngineGenerationStream({
      ...f3ToolOnlyStreamParams("chat_parent_has_code", 0),
      // Parent design version already carries the openai-chat dossier's
      // built chat route — the F3 round writing no NEW files is NOT the
      // same as "no code files exist".
      previousFiles: [
        {
          path: "app/api/chat/route.ts",
          content: "// built chat route",
          language: "ts",
        },
        { path: "components/ai-assistant.tsx", content: "// ui", language: "tsx" },
      ],
    });
    const events = await collectSseEvents(out);
    const doneData = events.find((e) => e.event === "done")?.data as Record<string, unknown>;

    expect(doneData.awaitingInput).toBe(true);
    // Honest copy — the integration code exists in the design version.
    expect(String(doneData.awaitingInputPrompt)).toContain(
      "Integrationskoden finns redan i designversionen",
    );
    // The lie the incident exposed must be gone.
    expect(String(doneData.awaitingInputPrompt)).not.toContain(
      "Integrationer signalerades",
    );

    // The awaiting-input marker is still persisted so the approve/continue
    // flow works.
    expect(addMessageMock).toHaveBeenCalledTimes(1);
    const [, , persistContent, , persistUiParts] = addMessageMock.mock.calls[0] as [
      string,
      string,
      string,
      unknown,
      Array<Record<string, unknown>>,
    ];
    expect(persistContent).toContain("finns redan i designversionen");
    const markerOutput = persistUiParts?.[0]?.output as Record<string, unknown>;
    expect(markerOutput.f3Continuation).toBe(true);
  });

  it("silent F3 round (malformed-only tool calls): loop-breaker path with honest EMPTY copy, no ghost 'Integrationer signalerades' (Bugbot HIGH PR #383 + åtgärd 5)", async () => {
    const EmptyGenerationError = (await import("@/lib/gen/stream/finalize-version"))
      .EmptyGenerationError;
    finalizeAndSaveVersionMock.mockRejectedValueOnce(
      new EmptyGenerationError("chat_malformed_only", null),
    );
    // Malformed: no provider, generic name, no envVars — the #375 guard
    // drops it and must NOT register it in toolCallNames. The round is
    // therefore SILENT (zero surviving tool calls, zero code) and must take
    // the SAME loop-breaker path as tool-only rounds — previously it fell
    // into the generic "Försök igen med samma prompt" dead end while the
    // consumed marker was already spent (Bugbot HIGH).
    const pipelinePayload =
      formatSSEEvent("tool-call", {
        toolName: "suggestIntegration",
        args: { name: "integration" },
      }) + formatSSEEvent("done", { promptTokens: 2, completionTokens: 1 });

    const out = createOwnEngineGenerationStream({
      ...f3ToolOnlyStreamParams("chat_malformed_only", 1),
      pipelineStream: pipelineStreamFromSsePayload(pipelinePayload),
      // Providers from the consumed marker survive silent rounds so a
      // retry-approval keeps its provider→dossier mapping.
      f3PriorSuggestedProviders: ["stripe"],
    });
    const events = await collectSseEvents(out);
    const doneData = events.find((e) => e.event === "done")?.data as Record<string, unknown>;

    expect(doneData.toolCalls).toEqual([]);
    expect(doneData.reason).toBe("f3_empty_no_code_generation");
    expect(doneData.awaitingInput).toBe(true);
    // Honest copy: never claims integrations were signaled (nothing survived).
    expect(String(doneData.awaitingInputPrompt)).toContain(
      "Modellen skrev inga kodfiler i integrationsrundan",
    );
    expect(String(doneData.awaitingInputPrompt)).not.toContain(
      "Integrationer signalerades",
    );

    // Marker persisted with escalated counter + forwarded providers.
    expect(addMessageMock).toHaveBeenCalledTimes(1);
    const persistUiParts = (addMessageMock.mock.calls[0] as unknown[])[4] as Array<
      Record<string, unknown>
    >;
    const markerOutput = persistUiParts?.[0]?.output as Record<string, unknown>;
    expect(markerOutput.f3Continuation).toBe(true);
    expect(markerOutput.toolOnlyRounds).toBe(2);
    expect(markerOutput.suggestedProviders).toEqual(["stripe"]);
  });

  it("silent F3 round at the cap: terminal calm close, no third dialog (Bugbot HIGH PR #383)", async () => {
    const EmptyGenerationError = (await import("@/lib/gen/stream/finalize-version"))
      .EmptyGenerationError;
    finalizeAndSaveVersionMock.mockRejectedValueOnce(
      new EmptyGenerationError("chat_silent_exhausted", null),
    );
    // Completely silent stream: no tool calls at all (the prod "Model
    // produced no text events" case) after two prior no-code rounds.
    const pipelinePayload = formatSSEEvent("done", {
      promptTokens: 2,
      completionTokens: 0,
    });

    const out = createOwnEngineGenerationStream({
      ...f3ToolOnlyStreamParams("chat_silent_exhausted", 2),
      pipelineStream: pipelineStreamFromSsePayload(pipelinePayload),
    });
    const events = await collectSseEvents(out);
    const doneData = events.find((e) => e.event === "done")?.data as Record<string, unknown>;

    expect(doneData.reason).toBe("tool_only_rounds_exhausted");
    expect(doneData.awaitingInput).toBe(false);
    expect(addMessageMock).toHaveBeenCalledTimes(1);
    const persistArgs = addMessageMock.mock.calls[0] as unknown[];
    expect(String(persistArgs[2])).toContain("Integrationsbygget avslutades");
    expect(persistArgs[4]).toBeUndefined();
  });

  // ── Provider fault: our account failed, so the user does not pay ──────────
  // Prod 2026-07-28: a revoked OPENAI_API_KEY made every generation end with
  // no version. Each attempt still charged credits and wrote no generation
  // row, so the outage was invisible outside Vercel's logs.
  function providerFaultParams(
    chatId: string,
    errorPayload: Record<string, unknown>,
  ): Parameters<typeof createOwnEngineGenerationStream>[0] {
    return {
      chatId,
      pipelineStream: pipelineStreamFromSsePayload(formatSSEEvent("error", errorPayload)),
      meta: {
        modelId: "gpt-5.4",
        modelTier: "pro",
        buildProfileId: "default",
        buildProfileLabel: "Default",
        enginePath: "own-engine",
        thinking: false,
      },
      engineModel: "gpt-5.4",
      requestDeadlineEpochMs: 1_700_000_900_000,
      optimizedMessage: "build me a page",
      engineIntent: "website",
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "redesign",
        scaffoldId: null,
        routePlanSummary: "prompt:one-page:/",
        stylePack: "brand-led",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["marketing-sites"],
        forbiddenPatterns: ["leave_bracket_placeholders"],
        tokenBudgets: {
          scaffoldChars: 48_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
      } as Parameters<typeof createOwnEngineGenerationStream>[0]["buildSpec"],
      routePlan: null,
      resolvedScaffold: null,
      urlMap: {},
      commitCredits,
    };
  }

  it.each([false, true])("confirms a no-artifact failure on the server when client cancellation is %s", async (cancelClient) => {
    const onConfirmedNoArtifact = vi.fn(async () => {});
    await runWithGenerationWork(async completion => {
      const stream = createOwnEngineGenerationStream({
        ...providerFaultParams("chat_receipt_failed", { message: "Provider failed", providerFault: true }),
        onConfirmedNoArtifact,
      });
      if (cancelClient) await stream.cancel("connection dropped before done");
      await completion();
      if (!cancelClient) await stream.cancel();
    });
    expect(onConfirmedNoArtifact).toHaveBeenCalledOnce();
  });

  it("preserves unknown persistence outcomes instead of authorizing a second build", async () => {
    const onConfirmedNoArtifact = vi.fn(async () => {});
    const onCompleted = vi.fn(async () => {});
    finalizeAndSaveVersionMock.mockRejectedValue(new Error("Persistence acknowledgement lost after write"));
    const stream = createOwnEngineGenerationStream({
      ...providerFaultParams("chat_receipt_unknown", {}),
      onCompleted,
      pipelineStream: pipelineStreamFromSsePayload(formatSSEEvent("content", { text: "generated output" }) + formatSSEEvent("done", {})),
      onConfirmedNoArtifact,
    });
    const events = await collectSseEvents(stream);
    expect(events.find(event => event.event === "done")?.data).toMatchObject({ buildRequestOutcome: "unknown" });
    expect(onCompleted).not.toHaveBeenCalled();
    expect(onConfirmedNoArtifact).not.toHaveBeenCalled();
  });

  it("ends a build whose client left after text streamed, and whose text held no code, as a confirmed failure", async () => {
    // The client gave up the stream (req.signal) after the model had written
    // text. The fallback finalize finds no code: the receipt must read failed,
    // so the same Laga text orders anew, not unknown.
    const { EmptyGenerationError } = await import("@/lib/gen/stream/finalize-version");
    finalizeAndSaveVersionMock.mockRejectedValueOnce(new EmptyGenerationError("chat_client_left", null));
    const onConfirmedNoArtifact = vi.fn(async () => {});
    const onCompleted = vi.fn(async () => {});
    const clientLeft = new AbortController();
    let pulls = 0;
    const stream = createOwnEngineGenerationStream({
      ...providerFaultParams("chat_client_left", {}),
      abortSignal: clientLeft.signal,
      pipelineStream: new ReadableStream({
        pull(controller) {
          if (pulls++ === 0) {
            controller.enqueue(new TextEncoder().encode(formatSSEEvent("content", { text: "Jag lagar förhandsvisningen nu." })));
            return;
          }
          clientLeft.abort();
          controller.close();
        },
      }),
      onConfirmedNoArtifact,
      onCompleted,
    });
    const events = await collectSseEvents(stream);
    expect(finalizeAndSaveVersionMock).toHaveBeenCalledOnce();
    expect(events.find(event => event.event === "done")?.data).toMatchObject({ buildRequestOutcome: "failed" });
    expect(onConfirmedNoArtifact).toHaveBeenCalledOnce();
    expect(onCompleted).not.toHaveBeenCalled();
  });

  it("preserves a recovered saved version after an upstream error", async () => {
    const onConfirmedNoArtifact = vi.fn(async () => {});
    const stream = createOwnEngineGenerationStream({
      ...providerFaultParams("chat_receipt_recovered", {}),
      pipelineStream: pipelineStreamFromSsePayload(formatSSEEvent("error", { message: "Connection ended" }) + formatSSEEvent("content", { text: "generated output" }) + formatSSEEvent("done", {})),
      onConfirmedNoArtifact,
    });
    const events = await collectSseEvents(stream);
    expect(events.find(event => event.event === "done")?.data).toMatchObject({ versionId: "ver_golden_1" });
    expect(events.find(event => event.event === "done")?.data).not.toHaveProperty("buildRequestOutcome", "failed");
    expect(onConfirmedNoArtifact).not.toHaveBeenCalled();
  });

  it("settles one persisted version after multiple tool steps and one final completion", async () => {
    const chatId = "chat_multi_step_billing";
    const params = providerFaultParams(chatId, {});
    const pipelineStream = createCodeGenSSEStream({
      fullStream: (async function* () {
        yield { type: "tool-call", toolCallId: "lookup-1", toolName: "inspect", input: {} };
        yield { type: "tool-result", toolCallId: "lookup-1", toolName: "inspect" };
        yield { type: "finish-step", finishReason: "tool-calls" };
        yield { type: "tool-call", toolCallId: "lookup-2", toolName: "inspect", input: {} };
        yield { type: "tool-result", toolCallId: "lookup-2", toolName: "inspect" };
        yield { type: "finish-step", finishReason: "tool-calls" };
        yield {
          type: "text-delta",
          text: '```tsx file="app/page.tsx"\nexport default function Page(){return <main>Klar</main>}\n```',
        };
        yield { type: "finish", finishReason: "stop" };
      })(),
      usage: Promise.resolve({ inputTokens: 20, outputTokens: 6 }),
      totalUsage: Promise.resolve({ inputTokens: 30, outputTokens: 10 }),
    }, { meta: { chatId } });

    const events = await collectSseEvents(createOwnEngineGenerationStream({
      ...params,
      pipelineStream,
    }));

    expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(1);
    expect(events.filter((event) => event.event === "done")).toHaveLength(1);
    expect(commitCredits).toHaveBeenCalledTimes(1);
    expect(commitCredits).toHaveBeenCalledWith(
      { chatId, versionId: "ver_golden_1", campaignGenerationEligible: true },
      { onSettlementNotice: expect.any(Function) },
    );
  });

  it("a provider fault (revoked key) charges no credits and leaves a failed generation row", async () => {
    const out = createOwnEngineGenerationStream(
      providerFaultParams("chat_bad_key", {
        message: "Något gick fel hos Sajtmaskin, inte hos dig.",
        code: "invalid_api_key",
        permanent: true,
        providerFault: true,
      }),
    );

    const events = await collectSseEvents(out);

    const errorData = events.find((e) => e.event === "error")?.data as Record<string, unknown>;
    // The customer reads that the fault is ours; the operator's code stays in
    // the failed generation row below.
    expect(errorData.message).toMatch(/hos Sajtmaskin, inte hos dig/);
    expect(errorData.message).not.toMatch(/OpenAI|API|provider/);

    expect(commitCredits).not.toHaveBeenCalled();
    expect(logGenerationMock).toHaveBeenCalledTimes(1);
    const [loggedChatId, loggedModel, , , success, message] = logGenerationMock.mock
      .calls[0] as unknown[];
    expect(loggedChatId).toBe("chat_bad_key");
    expect(loggedModel).toBe("gpt-5.4");
    expect(success).toBe(false);
    expect(String(message)).toContain("invalid_api_key");
    // Jakobs beslut 2026-12-10: the campaign's failed attempts skip our faults.
    expect(String(message).startsWith(OUR_FAULT_LOG_PREFIX)).toBe(true);
  });

  // Jakobs beslut 2026-12-10: spärren räknar bara kundens egna misslyckanden.
  // The stream marks a turn that failed because of us once; the customer's own
  // failures and the pipeline's diagnoses of the model's answer stay unmarked.
  describe("marks a turn that failed because of us for the campaign guard", () => {
    const ourFaultRows = () => logGenerationMock.mock.calls
      .filter((call) => String(call[5] ?? "").startsWith(OUR_FAULT_LOG_PREFIX));

    it.each([
      ["a spent quota", { message: "Quota", code: "insufficient_quota" }],
      ["a provider timeout", { message: "Gateway timeout", status: 504 }],
      ["a capacity response", { message: "Overloaded", code: "rate_limit_exceeded" }],
    ])("%s", async (_label, error) => {
      await collectSseEvents(createOwnEngineGenerationStream(providerFaultParams("chat_ours", error)));
      expect(ourFaultRows()).toHaveLength(1);
      expect(ourFaultRows()[0]?.[0]).toBe("chat_ours");
    });

    // Real error objects as the libraries throw them (granskningsfynd F5):
    // node-postgres sets `code` and `severity` on a `DatabaseError`, Drizzle
    // wraps it in `DrizzleQueryError` (`.name` is "Error"), and pg-pool's
    // connect timeout is a plain `Error` without a code.
    const pgError = (code: string, message: string) =>
      Object.assign(new DatabaseError(message, 0, "error"), { code, severity: "ERROR" });
    const query = (cause: Error) => new DrizzleQueryError("insert into engine_versions ...", [], cause);
    const dbError = () => query(pgError("57P01", "terminating connection due to administrator command"));
    const poolTimeout = () => query(new Error("timeout exceeded when trying to connect"));
    const uniqueViolation = () => query(pgError("23505", "duplicate key value violates unique constraint"));
    const nulByte = () => query(pgError("22021", 'invalid byte sequence for encoding "UTF8": 0x00'));
    const undefinedColumn = () => query(pgError("42703", 'column "x" does not exist'));
    /** Undici's network failure: `fetch failed` with the socket error as `cause`. */
    const networkError = () => new TypeError("fetch failed", {
      cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
    });

    it.each([
      ["an admin shutdown in a failed query", dbError],
      ["the pool's connect timeout in a failed query", poolTimeout],
      ["a network error", networkError],
      ["OpenAI's connection error", () => new APIConnectionError({ message: "Connection error." })],
      ["OpenAI's connection timeout", () => new APIConnectionTimeoutError({ message: "Request timed out." })],
    ])("%s thrown in the stream", async (_label, makeError) => {
      const error = makeError();
      await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams("chat_our_infra", {}),
        pipelineStream: new ReadableStream({ start(controller) { controller.error(error); } }),
      }));
      expect(ourFaultRows()).toHaveLength(1);
      expect(String(ourFaultRows()[0]?.[5])).toBe(`${OUR_FAULT_LOG_PREFIX}Engine streaming failed`);
      expect(String(ourFaultRows()[0]?.[5])).not.toMatch(/Failed query|57P01|ECONNRESET/);
    });

    // Granskningsfynd P1 på #2120: a network failure inside the model call
    // reaches the pipeline as an `error` event, not as a thrown error. Real
    // `streamText` with the AI SDK's mock model, through the SSE formatter.
    const connectionReset = () => new TypeError("fetch failed", {
      cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
    });
    it.each([
      ["fetch failed on all three attempts as the stream starts", () => new MockLanguageModelV3({
        doStream: async () => {
          // What provider-utils throws when fetch fails; the header only keeps the retries short.
          throw new APICallError({
            message: "Cannot connect to API: fetch failed", url: "https://api.openai.com/v1/responses",
            requestBodyValues: {}, isRetryable: true, cause: connectionReset(),
            responseHeaders: { "retry-after-ms": "1" },
          });
        },
      })],
      ["a socket dropped in the middle of the stream", () => new MockLanguageModelV3({
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              controller.enqueue({ type: "text-start", id: "t" });
              controller.enqueue({ type: "text-delta", id: "t", delta: "Jag bygger sidan" });
              controller.error(new TypeError("terminated", {
                cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }),
              }));
            },
          }),
        }),
      })],
    ])("%s, reported as an error event", async (_label, makeModel) => {
      const result = streamText({ model: makeModel(), prompt: "x", onError: () => {} });
      await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams("chat_network_event", {}),
        pipelineStream: createCodeGenSSEStream(result, { meta: { chatId: "chat_network_event" } }),
      }));
      expect(ourFaultRows()).toHaveLength(1);
      expect(ourFaultRows()[0]?.[0]).toBe("chat_network_event");
    });

    it("not for the customer's own refused request reported as an error event", async () => {
      const model = new MockLanguageModelV3({
        doStream: async () => {
          throw new APICallError({
            message: "Invalid value", url: "https://api.openai.com/v1/responses",
            requestBodyValues: {}, statusCode: 400, isRetryable: false,
          });
        },
      });
      const result = streamText({ model, prompt: "x", onError: () => {} });
      await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams("chat_customer_event", {}),
        pipelineStream: createCodeGenSSEStream(result, { meta: { chatId: "chat_customer_event" } }),
      }));
      expect(ourFaultRows()).toHaveLength(0);
    });

    it("not for a data error (NUL byte) thrown in the stream", async () => {
      const error = nulByte();
      await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams("chat_data_error", {}),
        pipelineStream: new ReadableStream({ start(controller) { controller.error(error); } }),
      }));
      expect(ourFaultRows()).toHaveLength(0);
    });

    // Granskningsfynd F12 på #2110: no SQL identifier and no unique key in the
    // generation's writes comes from the model, so these are ours.
    it.each([
      ["an undefined column (42703)", undefinedColumn],
      ["our own unique race (23505)", uniqueViolation],
    ])("%s thrown in the stream", async (_label, makeError) => {
      const error = makeError();
      await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams("chat_schema_error", {}),
        pipelineStream: new ReadableStream({ start(controller) { controller.error(error); } }),
      }));
      expect(ourFaultRows()).toHaveLength(1);
    });

    // Granskningsfynd F9 på #2110: the model's text never decides.
    it.each([
      ["a finalize refusal quoting the model's text", () =>
        new Error('Dossier path conflict: "app/Connection terminated unexpectedly/page.tsx"')],
      ["a failed query whose params carry the model's text", () =>
        new DrizzleQueryError("insert into engine_messages ...", ["Connection terminated unexpectedly"],
          pgError("22021", 'invalid byte sequence for encoding "UTF8": 0x00'))],
    ])("not for %s", async (_label, makeError) => {
      const error = makeError();
      await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams("chat_model_text", {}),
        pipelineStream: new ReadableStream({ start(controller) { controller.error(error); } }),
      }));
      expect(ourFaultRows()).toHaveLength(0);
    });

    /** The model answered and finalize threw; the fallback flush runs finalize once more. */
    function finalizeParams(chatId: string) {
      return {
        ...providerFaultParams(chatId, {}),
        pipelineStream: pipelineStreamFromSsePayload(
          formatSSEEvent("content", { text: "generated output" }) + formatSSEEvent("done", {}),
        ),
      };
    }
    const registryRefusal = () => new Error("Det valda registerblocket kunde inte verifieras i resultatfilerna.");
    const dossierRefusal = () => new Error("[dossiers] post-removal-verbatim-mutation: cross-file repair mutated canonical bytes for x:y");

    it("a database error thrown by finalize, also when the fallback throws it again", async () => {
      finalizeAndSaveVersionMock.mockRejectedValueOnce(dbError()).mockRejectedValueOnce(dbError());
      await collectSseEvents(createOwnEngineGenerationStream(finalizeParams("chat_finalize_db")));
      expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(2);
      expect(ourFaultRows()).toHaveLength(1);
    });

    it("once for a partial version saved after finalize threw a database error", async () => {
      finalizeAndSaveVersionMock.mockRejectedValueOnce(dbError());
      await collectSseEvents(createOwnEngineGenerationStream(finalizeParams("chat_finalize_db_partial")));
      expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(2);
      expect(ourFaultRows()).toHaveLength(1);
    });

    it.each([
      ["the registry block", registryRefusal],
      ["the dossier bytes", dossierRefusal],
    ])("not when finalize refuses the model's answer (%s), also when the fallback throws it again", async (_label, refusal) => {
      finalizeAndSaveVersionMock.mockRejectedValueOnce(refusal()).mockRejectedValueOnce(refusal());
      await collectSseEvents(createOwnEngineGenerationStream(finalizeParams("chat_finalize_refused")));
      expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(2);
      expect(ourFaultRows()).toHaveLength(0);
    });

    /** The stream ended without `done`: only the fallback flush runs finalize. */
    function fallbackOnlyParams(chatId: string) {
      return {
        ...providerFaultParams(chatId, {}),
        pipelineStream: pipelineStreamFromSsePayload(formatSSEEvent("content", { text: "generated output" })),
      };
    }

    // Granskningsfynd F7: the fallback flush's own error was never classified.
    it("a database error thrown only by the fallback finalize", async () => {
      finalizeAndSaveVersionMock.mockRejectedValueOnce(poolTimeout());
      await collectSseEvents(createOwnEngineGenerationStream(fallbackOnlyParams("chat_fallback_db")));
      expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(1);
      expect(ourFaultRows()).toHaveLength(1);
    });

    it("a database error in the fallback after finalize refused the model's answer", async () => {
      finalizeAndSaveVersionMock.mockRejectedValueOnce(registryRefusal()).mockRejectedValueOnce(dbError());
      await collectSseEvents(createOwnEngineGenerationStream(finalizeParams("chat_refused_then_db")));
      expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(2);
      expect(ourFaultRows()).toHaveLength(1);
    });

    it("not for a data error thrown only by the fallback finalize", async () => {
      finalizeAndSaveVersionMock.mockRejectedValueOnce(nulByte());
      await collectSseEvents(createOwnEngineGenerationStream(fallbackOnlyParams("chat_fallback_data")));
      expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(1);
      expect(ourFaultRows()).toHaveLength(0);
    });

    it("not for a partial version saved after finalize refused the model's answer", async () => {
      finalizeAndSaveVersionMock.mockRejectedValueOnce(registryRefusal());
      await collectSseEvents(createOwnEngineGenerationStream(finalizeParams("chat_finalize_refused_partial")));
      expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(2);
      expect(ourFaultRows()).toHaveLength(0);
    });

    it("not for a bug in our code that is no infrastructure fault", async () => {
      const error = new TypeError("Cannot read properties of undefined (reading 'path')");
      await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams("chat_plain_bug", {}),
        pipelineStream: new ReadableStream({ start(controller) { controller.error(error); } }),
      }));
      expect(ourFaultRows()).toHaveLength(0);
    });

    it("once for a partial version saved after a provider fault", async () => {
      await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams("chat_partial_ours", {}),
        pipelineStream: pipelineStreamFromSsePayload(
          formatSSEEvent("content", { text: "generated output" }) +
            formatSSEEvent("error", { message: "Upstream 502", status: 502, providerFault: true }),
        ),
      }));
      expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(1);
      expect(ourFaultRows()).toHaveLength(1);
    });

    it.each([
      ["too long a prompt", { message: "Too long", code: "context_length_exceeded" }],
      ["a truncated answer", { message: "Truncated", code: "output_truncated" }],
      ["a silent model", { message: "Model produced no text events (silent output)." }],
      ["an aborted model answer", { message: "Modellens svar avbröts innan någon kod kom fram." }],
    ])("not for %s", async (_label, error) => {
      await collectSseEvents(createOwnEngineGenerationStream(providerFaultParams("chat_customer", error)));
      expect(ourFaultRows()).toHaveLength(0);
    });
  });

  // Samordnarens beslut 2026-12-12: a free repair of a waived version goes
  // back only when our fault stopped it (`waived-version-repair.ts`). The
  // stream tells the caller exactly when it files the our-fault row above;
  // every other turn without a version used the free slot.
  describe("tells the caller when the turn failed because of us", () => {
    const fetchFailed = () => new TypeError("fetch failed", {
      cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
    });
    const stopped = new AbortController();
    stopped.abort();
    it.each([
      ["a provider fault without a version", true, (chatId: string) =>
        providerFaultParams(chatId, { message: "Quota", code: "insufficient_quota", providerFault: true })],
      ["our network failing in the stream", true, (chatId: string) => ({
        ...providerFaultParams(chatId, {}),
        pipelineStream: new ReadableStream<Uint8Array>({ start(controller) { controller.error(fetchFailed()); } }),
      })],
      ["the customer's Avbryt before any code", false, (chatId: string) => ({
        ...providerFaultParams(chatId, {}),
        abortSignal: stopped.signal,
        pipelineStream: pipelineStreamFromSsePayload(""),
      })],
      ["an empty answer", false, (chatId: string) =>
        providerFaultParams(chatId, { message: "Model produced no text events (silent output)." })],
      ["a truncated answer", false, (chatId: string) =>
        providerFaultParams(chatId, { message: "Svaret blev för långt.", code: "output_truncated", finishReason: "length" })],
    ])("%s: %s", async (_label, ours, params) => {
      const onOurFault = vi.fn();
      await collectSseEvents(createOwnEngineGenerationStream({ ...params("chat_fault_signal"), onOurFault }));
      expect(finalizeAndSaveVersionMock).not.toHaveBeenCalled();
      expect(onOurFault).toHaveBeenCalledTimes(ours ? 1 : 0);
    });

    it("not for a question to the customer after a fault the run survived", async () => {
      const { EmptyGenerationError } = await import("@/lib/gen/stream/finalize-version");
      finalizeAndSaveVersionMock.mockRejectedValueOnce(new EmptyGenerationError("chat_fault_question", null));
      const onOurFault = vi.fn();
      const events = await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams("chat_fault_question", {}),
        onOurFault,
        pipelineStream: pipelineStreamFromSsePayload(
          formatSSEEvent("error", { message: "Överbelastad.", code: "rate_limit_exceeded", providerFault: true }) +
            formatSSEEvent("tool-call", {
              toolName: "suggestIntegration",
              args: { provider: "stripe", name: "Stripe", envVars: ["STRIPE_SECRET_KEY"] },
            }) +
            formatSSEEvent("done", { promptTokens: 2, completionTokens: 1 }),
        ),
      }));
      expect(events.find((event) => event.event === "done")?.data).toMatchObject({ versionId: null, awaitingInput: true });
      expect(onOurFault).not.toHaveBeenCalled();
    });
  });

  it("does not expose raw pipeline diagnostics in public SSE or dev logs", async () => {
    const events = await collectSseEvents(createOwnEngineGenerationStream(
      providerFaultParams("chat_private_error", { message: "Failed query: secret-prompt sk-proj-secret0123456789" }),
    ));
    expect(JSON.stringify(events)).not.toMatch(/secret-prompt|sk-proj/);
    expect(JSON.stringify(vi.mocked(devLogAppend).mock.calls)).not.toMatch(/secret-prompt|sk-proj/);
    expect(events.find((event) => event.event === "error")?.data)
      .toMatchObject({ message: "Ett oväntat fel uppstod. Försök igen." });
  });

  it("routes thrown stream errors through the safe logger and public fallback", async () => {
    const error = Object.assign(new Error("Failed query: secret-prompt sk-proj-secret0123456789"), { code: "DB_FAIL" });
    const events = await collectSseEvents(createOwnEngineGenerationStream({
      ...providerFaultParams("chat_thrown_private_error", {}),
      pipelineStream: new ReadableStream({ start(controller) { controller.error(error); } }),
    }));
    expect(JSON.stringify(events)).not.toMatch(/secret-prompt|sk-proj|DB_FAIL/);
    expect(errorLog).toHaveBeenCalledWith("engine", "Engine streaming error", error);
    expect(events.find((event) => event.event === "error")?.data)
      .toMatchObject({ message: "Engine streaming failed" });
  });

  it("infers the fault from a bare 401 even when the pipeline forwarded no flag", async () => {
    const out = createOwnEngineGenerationStream(
      providerFaultParams("chat_bare_401", {
        message: "Incorrect API key provided: sk-proj-***",
        status: 401,
      }),
    );

    await collectSseEvents(out);

    expect(commitCredits).not.toHaveBeenCalled();
    expect(logGenerationMock).toHaveBeenCalledTimes(1);
  });

  it("a SURVIVED fault charges normally and files no failure row when the run ends awaiting input", async () => {
    // The `error` case only breaks its own switch, so the stream keeps reading:
    // a transient 429 early in the run is still recorded when the model then
    // makes a blocking tool call and the run ends the way it was designed to.
    // Filing `success=false` with the provider's message there is a false-red —
    // a generation row describes the outcome, not the worst moment along the
    // way (ägarbeslut 2026-07-30).
    const EmptyGenerationError = (await import("@/lib/gen/stream/finalize-version"))
      .EmptyGenerationError;
    finalizeAndSaveVersionMock.mockRejectedValueOnce(
      new EmptyGenerationError("chat_survived_429", null),
    );
    const params = providerFaultParams("chat_survived_429", {});
    const out = createOwnEngineGenerationStream({
      ...params,
      pipelineStream: pipelineStreamFromSsePayload(
        formatSSEEvent("error", {
          message: "Modellen är överbelastad just nu.",
          code: "rate_limit_exceeded",
          providerFault: true,
        }) +
          formatSSEEvent("tool-call", {
            toolName: "suggestIntegration",
            args: { provider: "stripe", name: "Stripe", envVars: ["STRIPE_SECRET_KEY"] },
          }) +
          formatSSEEvent("done", { promptTokens: 2, completionTokens: 1 }),
      ),
    });

    const events = await collectSseEvents(out);
    const doneData = events.find((e) => e.event === "done")?.data as Record<string, unknown>;

    // The run reached the terminal state it was supposed to.
    expect(doneData.versionId).toBeNull();
    expect(doneData.awaitingInput).toBe(true);
    // No row claiming the run failed on the provider.
    expect(logGenerationMock).not.toHaveBeenCalled();
    // Charged like every other awaiting-input round. The survived blip is
    // invisible to the user, so it must not change the price (ägarbeslut
    // 2026-07-30, credit-halvan) — the guard withholds credits only when the
    // provider fault is why the run produced nothing.
    expect(commitCredits).toHaveBeenCalledTimes(1);
  });

  // Ägarbeslut F07 («Återbetalning när strömmen slutar utan version»): an
  // accepted order that ends for good without a version costs 0 and takes no
  // free version, exactly once. A question to the customer and the customer's
  // own stop are charged as before. Charged through the real once-wrapper, so
  // "0" means no fixed charge and no billing marker (no free version).
  describe("F07: an accepted order that ends without a version", () => {
    const chargeSpy = () => {
      const commit = vi.fn(async (_options: unknown) => {});
      const once = createCommitCreditsOnce(
        { ok: true, user: { id: "user_1" }, isTest: false, commit } as never,
        { fixedChargeKey: "order_1" },
      );
      return { commit, once };
    };
    const doneOf = (events: Array<{ event: string; data: unknown }>) =>
      events.find((event) => event.event === "done")?.data as Record<string, unknown> | undefined;
    const unbilledSpy = () => vi.fn(async (_reason: string, _kind: "counted" | "repeated" | "journal") => {});
    const emptyGeneration = async (chatId: string) => {
      const { EmptyGenerationError } = await import("@/lib/gen/stream/finalize-version");
      finalizeAndSaveVersionMock.mockRejectedValue(new EmptyGenerationError(chatId, null));
    };
    const withPipeline = (chatId: string, payload: string) => ({
      ...providerFaultParams(chatId, {}),
      pipelineStream: pipelineStreamFromSsePayload(payload),
    });

    it.each([
      ["a: text without code", "done_empty_output", async (chatId: string) => {
        await emptyGeneration(chatId);
        return withPipeline(chatId, formatSSEEvent("content", { text: "Jag skulle bygga en sida åt dig." }) + formatSSEEvent("done", {}));
      }],
      ["b: empty output", "stream_ended_empty_output", async (chatId: string) => withPipeline(chatId, "")],
      ["c: a form scope we could not bound", "customer_form_scope_unresolved", async (chatId: string) => {
        const { CustomerFormReplacementScopeError } = await import("@/lib/gen/stream/finalize-version/errors");
        finalizeAndSaveVersionMock.mockRejectedValue(new CustomerFormReplacementScopeError());
        return withPipeline(chatId, formatSSEEvent("content", { text: "code" }) + formatSSEEvent("done", {}));
      }],
      ["d: the F3 loop-breaker's third round without code", "f3_tool_only_exhausted", async (chatId: string) => {
        await emptyGeneration(chatId);
        return f3ToolOnlyStreamParams(chatId, 2);
      }],
      ["e: a cut answer that left a partial file", "partial_file_output", async (chatId: string) => {
        finalizeAndSaveVersionMock.mockRejectedValue(new PartialFileOutputError(chatId, null, ["app/page.tsx"]));
        return withPipeline(
          chatId,
          formatSSEEvent("content", { text: '```tsx file="app/page.tsx"\nexport default function' }) +
            formatSSEEvent("error", { code: "output_truncated", finishReason: "length", message: "Svaret blev för långt." }),
        );
      }],
      // The pipeline marks a model that said nothing (`stream-format.ts`): its
      // own outcome, counted like empty output.
      ["f: a silent model", "done_empty_output", async (chatId: string) => {
        await emptyGeneration(chatId);
        return withPipeline(chatId, formatSSEEvent("error", {
          message: "Model produced no text events (silent output). No code was emitted for this run.",
          silentModel: true,
        }) + formatSSEEvent("done", { promptTokens: 2, completionTokens: 0 }));
      }],
      // SM-214: finalize refused the model's answer after a full call, like the
      // form scope (c): typed, so it counts instead of ending as a thrown error.
      ["g: a registry block section finalize could not verify", "registry_block_unverified", async (chatId: string) => {
        const { RegistryBlockUnverifiedError } = await import("@/lib/gen/stream/finalize-version/errors");
        finalizeAndSaveVersionMock.mockRejectedValue(new RegistryBlockUnverifiedError("section"));
        return withPipeline(chatId, formatSSEEvent("content", { text: "code" }) + formatSSEEvent("done", {}));
      }],
      ["h: a registry block result finalize could not verify", "registry_block_unverified", async (chatId: string) => {
        const { RegistryBlockUnverifiedError } = await import("@/lib/gen/stream/finalize-version/errors");
        finalizeAndSaveVersionMock.mockRejectedValue(new RegistryBlockUnverifiedError("result"));
        return withPipeline(chatId, formatSSEEvent("content", { text: "code" }) + formatSSEEvent("done", {}));
      }],
    ])("%s costs 0 and takes no free version", async (_label, reason, setup) => {
      const chatId = `chat_f07_${reason}`;
      const { commit, once } = chargeSpy();
      const params = await setup(chatId);
      const unbilled = unbilledSpy();
      const events = await collectSseEvents(createOwnEngineGenerationStream({
        ...params,
        commitCredits: once,
        onUnbilledWithoutVersion: unbilled,
      }));

      expect(doneOf(events)).toMatchObject({ versionId: null, awaitingInput: false });
      if (reason !== "f3_tool_only_exhausted") expect(doneOf(events)?.reason).toBe(reason);
      expect(commit).not.toHaveBeenCalled();
      expect(establishGenerationBillingMock).not.toHaveBeenCalled();
      // None of these is our fault: the campaign guard counts the turn as before.
      expect(logGenerationMock.mock.calls.filter((call) => String(call[5] ?? "").startsWith(OUR_FAULT_LOG_PREFIX)))
        .toHaveLength(0);
      // F07 step 5: the order ended for good at cost 0, so the account's cap
      // hears it exactly once, with the ending's reason.
      expect(unbilled).toHaveBeenCalledOnce();
      expect(unbilled).toHaveBeenCalledWith(doneOf(events)?.reason, "counted");
    });

    it.each(["section", "result"] as const)(
      "tells the customer why a registry block (%s) gave no version (SM-214)",
      async (check) => {
        const { RegistryBlockUnverifiedError } = await import("@/lib/gen/stream/finalize-version/errors");
        const error = new RegistryBlockUnverifiedError(check);
        finalizeAndSaveVersionMock.mockRejectedValue(error);
        const events = await collectSseEvents(createOwnEngineGenerationStream({
          ...withPipeline(`chat_sm214_${check}`, formatSSEEvent("content", { text: "code" }) + formatSSEEvent("done", {})),
          commitCredits: chargeSpy().once,
        }));
        expect(events.find((event) => event.event === "error")?.data).toEqual({ message: error.message });
        expect(doneOf(events)).toMatchObject({ reason: "registry_block_unverified", buildRequestOutcome: "failed" });
        expect(error.message).toBe(check === "section"
          ? "Kundens befintliga innehåll i den valda sektionen kunde inte verifieras för monteringen."
          : "Det valda registerblocket kunde inte verifieras i resultatfilerna.");
      },
    );

    // The coordinator's decision on fynd 2 in the review of #2237 (not the
    // owner's words): an ending after a thrown error, or after a pipeline error
    // that is not the model's own outcome, still costs 0 but is not counted
    // toward the five. Such an error is more often ours. The coordinator's
    // decision 2026-12-14 (SM-214): a request the provider refused as too long
    // or too large, which the customer can repeat, counts toward the cap of
    // ten; any other such ending goes to the journal only and never blocks.
    it.each([
      ["finalize throwing in the fallback flush (prob 03)", "stream_ended_without_version", "journal", (chatId: string) => {
        finalizeAndSaveVersionMock.mockRejectedValue(new Error("persist exploded"));
        return withPipeline(chatId, formatSSEEvent("content", { text: '```tsx file="app/page.tsx"\nexport default 1\n```' }));
      }],
      ["finalize throwing at done and again in the fallback flush", "stream_ended_without_version", "journal", (chatId: string) => {
        finalizeAndSaveVersionMock.mockRejectedValue(new Error("persist exploded"));
        return withPipeline(chatId, formatSSEEvent("content", { text: '```tsx file="app/page.tsx"\nexport default 1\n```' }) +
          formatSSEEvent("done", {}));
      }],
      ["an unclassified pipeline error (prob 07)", "stream_ended_empty_output", "journal", (chatId: string) =>
        withPipeline(chatId, formatSSEEvent("error", { message: "Something unexpected" }))],
      ["a request the provider refused as too long", "stream_ended_empty_output", "repeated", (chatId: string) =>
        withPipeline(chatId, formatSSEEvent("error", { message: "Underlaget blev för långt.", code: "context_length_exceeded" }))],
      ["a request the provider refused as too large (413)", "stream_ended_empty_output", "repeated", (chatId: string) =>
        withPipeline(chatId, formatSSEEvent("error", { message: "Request too large", status: 413 }))],
      ["a stream that threw in our code", "stream_ended_empty_output", "journal", (chatId: string) => ({
        ...providerFaultParams(chatId, {}),
        pipelineStream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new Error("unexpected state"));
          },
        }),
      })],
      ["a thrown request-too-long error", "stream_ended_empty_output", "repeated", (chatId: string) => ({
        ...providerFaultParams(chatId, {}),
        pipelineStream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(Object.assign(new Error("too long"), { code: "context_length_exceeded" }));
          },
        }),
      })],
    ] as const)("%s costs 0, stays out of the five and is told as %s", async (_label, reason, kind, setup) => {
      const chatId = `chat_f07_error_${reason}`;
      const { commit, once } = chargeSpy();
      const unbilled = unbilledSpy();
      const events = await collectSseEvents(createOwnEngineGenerationStream({
        ...setup(chatId),
        commitCredits: once,
        onUnbilledWithoutVersion: unbilled,
      }));

      expect(doneOf(events)).toMatchObject({ versionId: null, awaitingInput: false, reason });
      expect(commit).not.toHaveBeenCalled();
      expect(establishGenerationBillingMock).not.toHaveBeenCalled();
      // Not classified as ours: the campaign guard counts the turn as before.
      expect(logGenerationMock.mock.calls.filter((call) => String(call[5] ?? "").startsWith(OUR_FAULT_LOG_PREFIX)))
        .toHaveLength(0);
      expect(unbilled).toHaveBeenCalledExactlyOnceWith(reason, kind);
    });

    it("charges the customer's own stop (Avbryt) as before, once", async () => {
      const { commit, once } = chargeSpy();
      const unbilled = unbilledSpy();
      const events = await collectSseEvents(createOwnEngineGenerationStream({
        ...withPipeline("chat_f07_avbryt", formatSSEEvent("content", { text: "Jag bygger" })),
        abortSignal: AbortSignal.abort(),
        commitCredits: once,
        onUnbilledWithoutVersion: unbilled,
      }));
      expect(doneOf(events)).toMatchObject({ versionId: null });
      expect(commit).toHaveBeenCalledOnce();
      expect(commit).toHaveBeenCalledWith({ rejectIfNegative: true, idempotencyKey: "order_1" });
      expect(unbilled).not.toHaveBeenCalled();
    });

    it("charges a client that left (the body was cancelled) as before, once", async () => {
      const { commit, once } = chargeSpy();
      const unbilled = unbilledSpy();
      await runWithGenerationWork(async (completion) => {
        const stream = createOwnEngineGenerationStream({
          ...providerFaultParams("chat_f07_left", {}),
          pipelineStream: new ReadableStream<Uint8Array>(),
          commitCredits: once,
          onUnbilledWithoutVersion: unbilled,
        });
        const execution = completion();
        await stream.cancel("client disconnected");
        await execution;
      });
      expect(commit).toHaveBeenCalledOnce();
      expect(unbilled).not.toHaveBeenCalled();
    });

    it("charges a question to the customer as before, once", async () => {
      await emptyGeneration("chat_f07_question");
      const { commit, once } = chargeSpy();
      const unbilled = unbilledSpy();
      const events = await collectSseEvents(createOwnEngineGenerationStream({
        ...f3ToolOnlyStreamParams("chat_f07_question", 0),
        commitCredits: once,
        onUnbilledWithoutVersion: unbilled,
      }));
      expect(doneOf(events)).toMatchObject({ versionId: null, awaitingInput: true });
      expect(commit).toHaveBeenCalledOnce();
      expect(unbilled).not.toHaveBeenCalled();
    });

    it("charges the model's well-formed proposal in F2 as a question, once", async () => {
      await emptyGeneration("chat_f07_f2_proposal");
      const { commit, once } = chargeSpy();
      const unbilled = unbilledSpy();
      const events = await collectSseEvents(createOwnEngineGenerationStream({
        ...f3ToolOnlyStreamParams("chat_f07_f2_proposal", 0),
        buildSpec: { ...f3ToolOnlyBuildSpec, stage: "design" as const },
        commitCredits: once,
        onUnbilledWithoutVersion: unbilled,
      }));
      expect(doneOf(events)).toMatchObject({ versionId: null, awaitingInput: true, reason: "tool_only_empty_generation" });
      expect(commit).toHaveBeenCalledOnce();
      expect(unbilled).not.toHaveBeenCalled();
    });

    // The coordinator's decision on fynd 1 in the review of #2236 (not the
    // owner's words): a question the system asks after the model failed is no
    // question to the customer. The customer still gets it; the order costs 0.
    const silentF3 = (chatId: string, priorRounds: number) => ({
      ...f3ToolOnlyStreamParams(chatId, priorRounds),
      pipelineStream: pipelineStreamFromSsePayload(formatSSEEvent("done", { promptTokens: 2, completionTokens: 0 })),
    });
    it.each([
      ["a silent F3 round 1 (prob 14)", "f3_empty_no_code_generation", (chatId: string) => silentF3(chatId, 0)],
      ["a silent F3 round 2 (prob 15)", "f3_empty_no_code_generation", (chatId: string) => silentF3(chatId, 1)],
      ["an F3 round 2 that only proposes again", "tool_only_empty_generation",
        (chatId: string) => f3ToolOnlyStreamParams(chatId, 1)],
      ["a malformed integration call in F2 (prob 17)", "malformed_integration_tool_call_empty_generation", (chatId: string) => ({
        ...f3ToolOnlyStreamParams(chatId, 0),
        buildSpec: { ...f3ToolOnlyBuildSpec, stage: "design" as const },
        f3PriorToolOnlyRounds: null,
        pipelineStream: pipelineStreamFromSsePayload(
          formatSSEEvent("tool-call", { toolName: "suggestIntegration", args: { name: "integration" } }) +
            formatSSEEvent("done", { promptTokens: 2, completionTokens: 0 }),
        ),
      })],
    ])("%s asks the customer but costs 0", async (_label, reason, params) => {
      const chatId = `chat_f07_system_question_${reason}`;
      await emptyGeneration(chatId);
      const { commit, once } = chargeSpy();
      const unbilled = unbilledSpy();
      const events = await collectSseEvents(createOwnEngineGenerationStream({
        ...params(chatId),
        commitCredits: once,
        onUnbilledWithoutVersion: unbilled,
      }));
      expect(doneOf(events)).toMatchObject({ versionId: null, awaitingInput: true, reason });
      expect(commit).not.toHaveBeenCalled();
      expect(establishGenerationBillingMock).not.toHaveBeenCalled();
      expect(logGenerationMock.mock.calls.filter((call) => String(call[5] ?? "").startsWith(OUR_FAULT_LOG_PREFIX)))
        .toHaveLength(0);
      // The round stays open for the customer: not final, so the cap counts
      // nothing yet (the coordinator's decision on fynd 1, #2236).
      expect(unbilled).not.toHaveBeenCalled();
    });

    it("lets a provider fault go before a silent F3 round: 0, and the turn is ours", async () => {
      await emptyGeneration("chat_f07_silent_provider");
      const { commit, once } = chargeSpy();
      const unbilled = unbilledSpy();
      await collectSseEvents(createOwnEngineGenerationStream({
        ...silentF3("chat_f07_silent_provider", 0),
        pipelineStream: pipelineStreamFromSsePayload(
          formatSSEEvent("error", { message: "Överbelastad.", code: "rate_limit_exceeded", providerFault: true }) +
            formatSSEEvent("done", { promptTokens: 2, completionTokens: 0 }),
        ),
        commitCredits: once,
        onUnbilledWithoutVersion: unbilled,
      }));
      expect(commit).not.toHaveBeenCalled();
      expect(logGenerationMock.mock.calls.filter((call) => String(call[5] ?? "").startsWith(OUR_FAULT_LOG_PREFIX)))
        .toHaveLength(1);
      expect(unbilled).not.toHaveBeenCalled();
    });

    // F07 step 5 (the coordinator's limit): the cap hears only an order that
    // ended for good at cost 0, never a delivered version or a fault of ours.
    it.each([
      ["a provider fault without a version", (chatId: string) =>
        providerFaultParams(chatId, { message: "Quota", code: "insufficient_quota", providerFault: true })],
      ["our network failing in the stream", (chatId: string) => ({
        ...providerFaultParams(chatId, {}),
        pipelineStream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new TypeError("fetch failed", {
              cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
            }));
          },
        }),
      })],
      ["a delivered version", (chatId: string) => withPipeline(chatId, formatSSEEvent("content", { text: "generated" }) +
        formatSSEEvent("done", {}))],
    ])("does not count %s toward the account's cap", async (_label, params) => {
      const unbilled = unbilledSpy();
      await collectSseEvents(createOwnEngineGenerationStream({
        ...params("chat_f07_not_counted"),
        onUnbilledWithoutVersion: unbilled,
      }));
      expect(unbilled).not.toHaveBeenCalled();
    });

    it("ends the stream as before when counting the order fails, and logs it", async () => {
      await emptyGeneration("chat_f07_count_fails");
      const { commit, once } = chargeSpy();
      const unbilled = vi.fn(async (_reason: string) => {
        throw new Error("database unreachable");
      });
      const events = await collectSseEvents(createOwnEngineGenerationStream({
        ...withPipeline("chat_f07_count_fails", formatSSEEvent("content", { text: "Jag skulle bygga en sida åt dig." }) +
          formatSSEEvent("done", {})),
        commitCredits: once,
        onUnbilledWithoutVersion: unbilled,
      }));
      expect(doneOf(events)).toMatchObject({ versionId: null, awaitingInput: false, reason: "done_empty_output" });
      expect(commit).not.toHaveBeenCalled();
      expect(unbilled).toHaveBeenCalledOnce();
      expect(errorLog).toHaveBeenCalledWith(
        "engine",
        "Could not count the unbilled order toward the account's cap (F07 step 5)",
        expect.objectContaining({ chatId: "chat_f07_count_fails", reason: "done_empty_output", error: "database unreachable" }),
      );
    });
  });

  it("charges nothing when the model itself answered nothing (F07), and keeps the turn the customer's", async () => {
    const out = createOwnEngineGenerationStream(
      providerFaultParams("chat_silent_model", {
        message: "Model produced no text events (silent output).",
      }),
    );

    await collectSseEvents(out);

    // Ägarbeslut F07 replaces the old rule that only our failures were free:
    // the order ended for good without a version, so it costs 0. It is no
    // fault of ours, so no our-fault row: the campaign guard counts it as
    // before.
    expect(commitCredits).not.toHaveBeenCalled();
    expect(logGenerationMock).not.toHaveBeenCalled();
  });

  // Bygge B2 on preview 2026-12-11: tool calls, then the next request stopped
  // before OpenAI's final event. No code, no error, an open build order, and
  // the client fell back to "Own-engine genererade ingen användbar kod…".
  // Real `streamText` with the AI SDK's mock model, through the SSE formatter.
  describe("a model stream that stopped before the final event", () => {
    const EMPTY_V3_USAGE = {
      inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: undefined, text: undefined, reasoning: undefined },
    };
    const v3Usage = (input: number, output: number) => ({
      inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: undefined },
      outputTokens: { total: output, text: output, reasoning: 0 },
    });
    const modelStep = (parts: unknown[]) => ({
      stream: convertArrayToReadableStream([{ type: "stream-start", warnings: [] }, ...parts] as never[]),
    });
    const toolStep = () => modelStep([
      { type: "tool-call", toolCallId: "call_1", toolName: "browseUiRecipes", input: "{}" },
      { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage: v3Usage(900, 40) },
    ]);
    const interruptedStep = () => modelStep([
      { type: "finish", finishReason: { unified: "other", raw: undefined }, usage: EMPTY_V3_USAGE },
    ]);
    const cleanEmptyStep = () => modelStep([
      { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage: v3Usage(500, 0) },
    ]);
    const codegenStream = (chatId: string, steps: Array<ReturnType<typeof modelStep>>) => {
      const result = streamText({
        model: new MockLanguageModelV3({ doStream: steps as never }),
        prompt: "bygg en sida",
        tools: {
          browseUiRecipes: tool({
            description: "recipes",
            inputSchema: jsonSchema<Record<string, never>>({ type: "object", properties: {} }),
            execute: async () => ({ recipes: [] }),
          }),
        },
        stopWhen: stepCountIs(4),
        onError: () => {},
      });
      return createCodeGenSSEStream(result, { meta: { chatId } });
    };
    const run = async (
      chatId: string,
      steps: Array<ReturnType<typeof modelStep>>,
      overrides: Partial<Parameters<typeof createOwnEngineGenerationStream>[0]> = {},
    ) => {
      const { EmptyGenerationError } = await import("@/lib/gen/stream/finalize-version");
      finalizeAndSaveVersionMock.mockRejectedValueOnce(new EmptyGenerationError(chatId, null));
      return collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams(chatId, {}),
        pipelineStream: codegenStream(chatId, steps),
        ...overrides,
      }));
    };
    const errorsOf = (events: Array<{ event: string; data: unknown }>) =>
      events.filter((event) => event.event === "error").map((event) => event.data);
    const ourFaultRows = () => logGenerationMock.mock.calls
      .filter((call) => String(call[5] ?? "").startsWith(OUR_FAULT_LOG_PREFIX));

    // Ägarbeslut 2026-12-12: an interrupted provider stream is our fault. A
    // run without a version charges nothing and is ours for the campaign guard.
    it("after tool calls: one Swedish error, a failed build order, no charge and one our-fault row", async () => {
      const onConfirmedNoArtifact = vi.fn(async () => {});
      const events = await run("chat_b2", [toolStep(), interruptedStep()], { onConfirmedNoArtifact });
      expect(errorsOf(events)).toEqual([{ message: STREAM_INCOMPLETE_SV, code: STREAM_INCOMPLETE_CODE }]);
      expect(events.at(-1)).toEqual({
        event: "done",
        data: expect.objectContaining({
          versionId: null, awaitingInput: false, reason: "done_empty_output", buildRequestOutcome: "failed",
        }),
      });
      expect(onConfirmedNoArtifact).toHaveBeenCalledOnce();
      expect(commitCredits).not.toHaveBeenCalled();
      expect(logGenerationMock).toHaveBeenCalledOnce();
      expect(ourFaultRows()).toHaveLength(1);
      expect(String(ourFaultRows()[0]?.[5])).toContain(STREAM_INCOMPLETE_CODE);
    });

    // Mergvakten F1 on #2192: this branch never wrote the receipt before, so
    // a failed receipt write must not cost `done`. Since 2026-12-12 the
    // interrupted run charges nothing either way.
    it("after tool calls: a failed receipt write still sends done and charges nothing", async () => {
      const commit = vi.fn(async (_options: unknown) => {});
      const realCommitCredits = createCommitCreditsOnce(
        { ok: true, user: { id: "user_1" }, isTest: false, commit } as never,
        { fixedChargeKey: "order_1" },
      );
      const onConfirmedNoArtifact = vi.fn(async () => {
        throw new Error("receipt update failed");
      });
      const events = await run("chat_b2_receipt_down", [toolStep(), interruptedStep()], {
        commitCredits: realCommitCredits,
        onConfirmedNoArtifact,
      });
      expect(onConfirmedNoArtifact).toHaveBeenCalledOnce();
      expect(commit).not.toHaveBeenCalled();
      expect(errorsOf(events)).toEqual([{ message: STREAM_INCOMPLETE_SV, code: STREAM_INCOMPLETE_CODE }]);
      // The order stays unconfirmed, as it was before this branch marked it.
      expect(events.at(-1)?.event).toBe("done");
      expect(events.at(-1)?.data).toMatchObject({ versionId: null, awaitingInput: false, reason: "done_empty_output" });
      expect(events.at(-1)?.data).not.toHaveProperty("buildRequestOutcome");
      expect(ourFaultRows()).toHaveLength(1);
    });

    it("without tool calls: the Swedish error replaces the generic text and the retry line", async () => {
      const events = await run("chat_b2_silent", [interruptedStep()]);
      expect(errorsOf(events)).toEqual([{ message: STREAM_INCOMPLETE_SV, code: STREAM_INCOMPLETE_CODE }]);
      expect(JSON.stringify(events)).not.toMatch(/Ingen kod genererades|Own-engine|Model produced/);
      expect(events.at(-1)?.data).toMatchObject({ versionId: null, buildRequestOutcome: "failed" });
    });

    // The charge is the owner's call (ägarbeslut 2026-12-12): an interrupted
    // run is our fault and costs nothing, while a silent model still costs the
    // fixed price (10 credits on Mellan). The switch is the catalog row in
    // `provider-error-messages.ts`; flipping it turns this test red.
    it.each([
      ["after tool calls", () => [toolStep(), interruptedStep()], () => [toolStep(), cleanEmptyStep()]],
      ["without tool calls", () => [interruptedStep()], () => [cleanEmptyStep()]],
    ])("charges nothing for an interrupted stream, nor for a silent model (F07), %s", async (_label, interrupted, silent) => {
      const charges = async (chatId: string, steps: Array<ReturnType<typeof modelStep>>) => {
        const commit = vi.fn(async (_options: unknown) => {});
        const realCommitCredits = createCommitCreditsOnce(
          { ok: true, user: { id: "user_1" }, isTest: false, commit } as never,
          { fixedChargeKey: "order_1" },
        );
        await run(chatId, steps, { commitCredits: realCommitCredits });
        return commit.mock.calls;
      };
      const interruptedCharges = await charges("chat_charge_interrupted", interrupted());
      expect(ourFaultRows()).toHaveLength(1);
      const silentCharges = await charges("chat_charge_silent", silent());
      expect(interruptedCharges).toEqual([]);
      // F07: the silent model's order failed for good; it is the customer's
      // turn for the campaign guard (no our-fault row), but it costs 0.
      expect(silentCharges).toEqual([]);
      expect(establishGenerationBillingMock).not.toHaveBeenCalled();
      expect(ourFaultRows()).toHaveLength(1);
    });

    // Ägarbeslut 2026-12-12: the earlier steps wrote code, then the provider's
    // stream stopped before its final event. Finalize saves that version from
    // the normal `done`; it gets the same waiver as a recovered version and no
    // our-fault row (the version may hold a quick campaign slot, which the
    // campaign guard already subtracts).
    const codeStep = () => modelStep([
      { type: "text-start", id: "t1" },
      { type: "text-delta", id: "t1", delta: '```tsx file="app/page.tsx"\nexport default function Page(){return <main>Hej</main>}\n```' },
      { type: "text-end", id: "t1" },
      { type: "tool-call", toolCallId: "call_1", toolName: "browseUiRecipes", input: "{}" },
      { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage: v3Usage(900, 40) },
    ]);

    it("waives a version saved from earlier steps and shows no error", async () => {
      const chatId = "chat_b2_saved";
      const events = await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams(chatId, {}),
        pipelineStream: codegenStream(chatId, [codeStep(), interruptedStep()]),
      }));
      expect(finalizeAndSaveVersionMock).toHaveBeenCalledOnce();
      expect(errorsOf(events)).toEqual([]);
      expect(events.at(-1)?.event).toBe("done");
      expect(events.find((event) => event.event === "done")?.data).toMatchObject({ versionId: "ver_golden_1" });
      expect(commitCredits).toHaveBeenCalledOnce();
      expect(commitCredits).toHaveBeenCalledWith(
        { chatId, versionId: "ver_golden_1", campaignGenerationEligible: true, interruptedByOurFault: true },
        { onSettlementNotice: expect.any(Function), onStreamInterruptionWaiver: expect.any(Function) },
      );
      expect(ourFaultRows()).toHaveLength(0);
    });

    it.each([
      ["a provider stream that ended cleanly", () => modelStep([
        { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: v3Usage(500, 10) },
      ])],
      ["a truncated answer", () => modelStep([
        { type: "finish", finishReason: { unified: "length", raw: "max_output_tokens" }, usage: v3Usage(500, 10) },
      ])],
    ])("charges a version as before after %s", async (_label, lastStep) => {
      const chatId = "chat_b2_charged";
      await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams(chatId, {}),
        pipelineStream: codegenStream(chatId, [codeStep(), lastStep()]),
      }));
      expect(commitCredits).toHaveBeenCalledOnce();
      expect(commitCredits.mock.calls[0]?.[0]).toMatchObject({ chatId, versionId: "ver_golden_1" });
      expect(commitCredits.mock.calls[0]?.[0]).not.toHaveProperty("interruptedByOurFault");
    });

    it("drops the waiver when the customer stopped the run after the interruption", async () => {
      const chatId = "chat_b2_stopped";
      const stop = new AbortController();
      const incompleteError = formatSSEEvent("error", {
        code: STREAM_INCOMPLETE_CODE, message: STREAM_INCOMPLETE_SV, providerFault: true,
      });
      let pulls = 0;
      await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams(chatId, {}),
        abortSignal: stop.signal,
        pipelineStream: new ReadableStream({
          pull(controller) {
            if (pulls++ === 0) {
              controller.enqueue(new TextEncoder().encode(
                formatSSEEvent("content", { text: '```tsx file="app/page.tsx"\nexport default function Page(){return <main>Hej</main>}\n```' }) +
                  incompleteError,
              ));
              return;
            }
            // Avbryt before `done`: the fallback flush saves the partial version.
            stop.abort();
            controller.close();
          },
        }),
      }));
      expect(commitCredits).toHaveBeenCalledOnce();
      // N2 on #2230: the customer's stop is charged and closes the order.
      expect(commitCredits).toHaveBeenCalledWith(
        { chatId, versionId: "ver_golden_1", campaignGenerationEligible: false, recoveredAfterStreamAbort: true },
        { onSettlementNotice: expect.any(Function) },
      );
    });

    it("drops the waiver when the customer stopped the run just before done", async () => {
      const chatId = "chat_b2_stopped_late";
      const stop = new AbortController();
      let pulls = 0;
      await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams(chatId, {}),
        abortSignal: stop.signal,
        pipelineStream: new ReadableStream({
          pull(controller) {
            if (pulls++ === 0) {
              controller.enqueue(new TextEncoder().encode(
                formatSSEEvent("content", { text: '```tsx file="app/page.tsx"\nexport default function Page(){return <main>Hej</main>}\n```' }) +
                  formatSSEEvent("error", { code: STREAM_INCOMPLETE_CODE, message: STREAM_INCOMPLETE_SV, providerFault: true }),
              ));
              return;
            }
            stop.abort();
            controller.enqueue(new TextEncoder().encode(formatSSEEvent("done", {})));
            controller.close();
          },
        }),
      }));
      expect(commitCredits).toHaveBeenCalledOnce();
      expect(commitCredits.mock.calls[0]?.[0]).toMatchObject({ chatId, versionId: "ver_golden_1" });
      expect(commitCredits.mock.calls[0]?.[0]).not.toHaveProperty("interruptedByOurFault");
    });

    it("keeps a clean empty ending after tool calls as before, at no charge (F07)", async () => {
      const onConfirmedNoArtifact = vi.fn(async () => {});
      const events = await run("chat_clean_empty", [toolStep(), cleanEmptyStep()], { onConfirmedNoArtifact });
      expect(errorsOf(events)).toEqual([]);
      expect(events.at(-1)?.data).toMatchObject({ versionId: null, awaitingInput: false });
      expect(events.at(-1)?.data).not.toHaveProperty("buildRequestOutcome");
      expect(onConfirmedNoArtifact).not.toHaveBeenCalled();
      expect(commitCredits).not.toHaveBeenCalled();
    });

    it("leaves a question to the customer untouched", async () => {
      const { EmptyGenerationError } = await import("@/lib/gen/stream/finalize-version");
      finalizeAndSaveVersionMock.mockRejectedValueOnce(new EmptyGenerationError("chat_question", null));
      const onConfirmedNoArtifact = vi.fn(async () => {});
      const events = await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams("chat_question", {}),
        onConfirmedNoArtifact,
        pipelineStream: pipelineStreamFromSsePayload(
          formatSSEEvent("tool-call", {
            toolName: "askClarifyingQuestion",
            toolCallId: "q1",
            args: { question: "Vilken färg vill du ha?" },
          }) +
            formatSSEEvent("error", { code: STREAM_INCOMPLETE_CODE, message: STREAM_INCOMPLETE_SV, providerFault: true }) +
            formatSSEEvent("done", {}),
        ),
      }));
      expect(errorsOf(events)).toEqual([]);
      expect(events.at(-1)?.data).toMatchObject({ versionId: null, awaitingInput: true });
      expect(events.at(-1)?.data).not.toHaveProperty("buildRequestOutcome");
      expect(onConfirmedNoArtifact).not.toHaveBeenCalled();
      // A question ended the run as designed: charged (ägarbeslut 2026-07-30).
      expect(commitCredits).toHaveBeenCalledTimes(1);
      expect(ourFaultRows()).toHaveLength(0);
    });
  });

  // ── A stream that dies must say so ────────────────────────────────────────
  // The last-resort `done` in the finally block used to carry no `reason` and no
  // progress event at all: the client got "klart" with a null versionId and the
  // logs held nothing to explain the round — while the credit was still charged.
  it("gives the client a reason when the pipeline ends without a done event", async () => {
    const out = createOwnEngineGenerationStream(
      providerFaultParams("chat_no_done", {
        message: "Model produced no text events (silent output).",
      }),
    );

    const events = await collectSseEvents(out);
    const doneData = events.find((e) => e.event === "done")?.data as Record<string, unknown>;

    expect(doneData.versionId).toBeNull();
    expect(doneData.reason).toBe("stream_ended_empty_output");
    expect(doneData.awaitingInput).toBe(false);

    const progress = events
      .filter((e) => e.event === "progress")
      .map((e) => e.data as Record<string, unknown>);
    expect(progress).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          step: "generation",
          phase: "empty-output",
          reason: "stream_ended_empty_output",
        }),
      ]),
    );
    // A genuinely empty round keeps the empty_generation devlog label —
    // `site.stream_without_version` is reserved for streamed-but-unsaved.
    expect(devLogAppend).toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({
        type: "site.empty_generation",
        reason: "stream_ended_empty_output",
      }),
    );
    // F07: the order ended for good without a version, so it costs 0.
    expect(commitCredits).not.toHaveBeenCalled();
  });

  it("distinguishes 'content arrived but no version was saved' from an empty round", async () => {
    // Content streamed, then finalize threw for a non-empty reason and the
    // fallback finalize threw too. Same terminal state, different cause — and
    // the whole reporting chain (reason, progress phase, devlog type) must
    // tell them apart: the user SAW text in the chat, so neither the UI nor
    // the logs may call the round "empty output".
    finalizeAndSaveVersionMock.mockRejectedValue(new Error("persist exploded"));
    const params = providerFaultParams("chat_finalize_threw", {});
    const out = createOwnEngineGenerationStream({
      ...params,
      pipelineStream: pipelineStreamFromSsePayload(
        formatSSEEvent("content", { text: '```tsx file="app/page.tsx"\nexport default 1\n```' }),
      ),
    });

    const events = await collectSseEvents(out);
    const doneData = events.find((e) => e.event === "done")?.data as Record<string, unknown>;

    expect(doneData.versionId).toBeNull();
    expect(doneData.reason).toBe("stream_ended_without_version");

    const progress = events
      .filter((e) => e.event === "progress")
      .map((e) => e.data as Record<string, unknown>);
    expect(progress).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          step: "generation",
          phase: "stream-without-version",
          reason: "stream_ended_without_version",
        }),
      ]),
    );
    expect(progress).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ phase: "empty-output" })]),
    );

    expect(devLogAppend).toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({
        type: "site.stream_without_version",
        chatId: "chat_finalize_threw",
        reason: "stream_ended_without_version",
      }),
    );
    expect(devLogAppend).not.toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({ type: "site.empty_generation" }),
    );
  });

  it("fails the caller stream when the durable billing marker cannot be established", async () => {
    const markerError = new Error("billing marker unavailable");
    const commitCreditsWithMarker = vi.fn().mockRejectedValue(markerError);
    const params = providerFaultParams("chat_marker_failure", {});
    const out = createOwnEngineGenerationStream({
      ...params,
      pipelineStream: pipelineStreamFromSsePayload(
        // No pipeline `done`: this forces the caller's cleanup recovery lane,
        // where marker errors used to be swallowed before a successful null-
        // version `done` closed the stream.
        formatSSEEvent("content", {
          text: '```tsx file="app/page.tsx"\nexport default function Page(){return null}\n```',
        }),
      ),
      commitCredits: commitCreditsWithMarker,
    });

    const result = await collectSseEventsUntilError(out);

    expect(result.error).toBe(markerError);
    expect(result.events.filter((event) => event.event === "done")).toHaveLength(0);
    expect(commitCreditsWithMarker).toHaveBeenCalledTimes(1);
    expect(commitCreditsWithMarker).toHaveBeenCalledWith(
      {
        chatId: "chat_marker_failure",
        versionId: "ver_golden_1",
        campaignGenerationEligible: false,
        recoveredAfterStreamAbort: true,
      },
      { onSettlementNotice: expect.any(Function) },
    );
    expect(failVersionVerificationMock).toHaveBeenCalledWith(
      "ver_golden_1",
      expect.stringContaining("streamavbrott"),
    );
    // The cleanup lane must not create a second version after a terminal
    // marker failure; the version is already persisted and reconcilable only
    // after the marker succeeds on a later explicit retry.
    expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(1);
  });

  it("reports incomplete follow-up files without creating a new version", async () => {
    const chatId = "chat_incomplete_followup";
    const params = providerFaultParams(chatId, {});
    finalizeAndSaveVersionMock.mockRejectedValueOnce(
      new PartialFileOutputError(chatId, null, ["components/new.tsx: invalid_syntax"]),
    );
    const stream = createOwnEngineGenerationStream({
      ...params,
      previousFiles: [{ path: "app/page.tsx", language: "tsx", content: "export default () => <main>Saved</main>" }],
      previousVersionId: "ver_previous",
      pipelineStream: pipelineStreamFromSsePayload(
        formatSSEEvent("content", { text: '```tsx file="components/new.tsx"\nexport const New = () => <div>\n```' }) +
          formatSSEEvent("done", {}),
      ),
    });

    const events = await collectSseEvents(stream);

    expect(events).toContainEqual({
      event: "error",
      data: expect.objectContaining({ message: expect.stringContaining("tidigare version finns kvar") }),
    });
    expect(events.filter(({ event }) => event === "done")).toEqual([{
      event: "done",
      data: expect.objectContaining({ versionId: null, reason: "partial_file_output" }),
    }]);
    expect(runOwnEngineStreamPostFinalize).not.toHaveBeenCalled();
  });

  it("stores a provider abort with partial files as a failed recovered version, never as site.done", async () => {
    failVersionVerificationMock.mockImplementationOnce(async (versionId: string, summary: string) => ({
      ...mockFinalizeResult.version,
      id: versionId,
      release_state: "draft",
      verification_state: "failed",
      verification_summary: summary,
      promoted_at: null,
    }));
    const pipelineStream = createCodeGenSSEStream(
      {
        fullStream: (async function* () {
          yield { type: "start" };
          yield {
            type: "text-delta",
            textDelta: '```tsx file="app/page.tsx"\nexport default function Page(){return <main>Hel</main>}\n```',
          };
          yield { type: "abort" };
        })(),
        usage: Promise.resolve({ inputTokens: 11, outputTokens: 7 }),
      },
      { meta: { chatId: "chat_provider_abort" } },
    );

    const events = await collectSseEvents(
      createOwnEngineGenerationStream({
        ...providerFaultParams("chat_provider_abort", {}),
        pipelineStream,
      }),
    );

    expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(1);
    expect(finalizeAndSaveVersionMock.mock.calls[0]?.[0]).toMatchObject({
      runAutofix: false,
      logNote: "Done from fallback flush",
    });
    expect(failVersionVerificationMock).toHaveBeenCalledWith(
      "ver_golden_1",
      expect.stringContaining("Återställd ofullständig version efter streamfel"),
    );
    expect(runOwnEngineStreamPostFinalize).toHaveBeenCalledWith(
      expect.objectContaining({ recoveredAfterStreamAbort: true }),
    );
    // The SDK's `abort` part follows our own abort signal (a customer stop or
    // a client that left), so the recovered version is charged as before and
    // its order is closed (N2 on #2230).
    expect(commitCredits).toHaveBeenCalledWith(
      { chatId: "chat_provider_abort", versionId: "ver_golden_1", campaignGenerationEligible: false,
        recoveredAfterStreamAbort: true },
      { onSettlementNotice: expect.any(Function) },
    );

    const doneEvents = events.filter((event) => event.event === "done");
    expect(doneEvents).toHaveLength(1);
    expect(doneEvents[0]?.data).toMatchObject({
      versionId: "ver_golden_1",
      releaseState: "draft",
      verificationState: "failed",
      verificationSummary: expect.stringContaining("Återställd ofullständig version efter streamfel"),
    });

    const logged = vi
      .mocked(devLogAppend)
      .mock.calls.map(([, payload]) => payload as Record<string, unknown>);
    expect(logged.some((entry) => entry.type === "site.done")).toBe(false);
    expect(logged).toContainEqual(
      expect.objectContaining({
        type: "site.aborted",
        versionId: "ver_golden_1",
        reason: "stream_closed_without_done",
      }),
    );
    const meta = buildMeta(
      logged.map((data) => ({
        ts: new Date().toISOString(),
        target: "in-progress",
        slug: null,
        summary: null,
        data,
      })),
    );
    expect(meta).toMatchObject({ status: "aborted", versionId: "ver_golden_1" });
  });

  // Ägarbeslut 2026-12-12: a version recovered after a stream that our
  // provider or infrastructure cut short is not a finished version and is not
  // charged. A customer stop, a client that left and a truncated answer keep
  // the charge exactly as before.
  describe("a recovered version after our fault", () => {
    const partialCode = formatSSEEvent("content", {
      text: '```tsx file="app/page.tsx"\nexport default function Page(){return <main>Hel</main>}\n```',
    });
    const providerFaultEvent = formatSSEEvent("error", {
      message: "Något gick tillfälligt fel hos Sajtmaskin, inte hos dig.",
      code: "server_error",
      providerFault: true,
    });
    const recoveredTarget = (chatId: string, waived: boolean) => ({
      chatId,
      versionId: "ver_golden_1",
      campaignGenerationEligible: false,
      // N2 on #2230: a stop that was not our fault closes the order.
      ...(waived ? { interruptedByOurFault: true } : { recoveredAfterStreamAbort: true }),
    });
    // The waiver's log line hangs on the charge's answer, so only a target
    // our fault cut carries the hook.
    const recoveredHooks = (waived: boolean) => ({
      onSettlementNotice: expect.any(Function),
      ...(waived && { onStreamInterruptionWaiver: expect.any(Function) }),
    });

    it.each([
      ["a provider fault", providerFaultEvent, true],
      ["our network or database", formatSSEEvent("error", { message: "Anslutningen bröts", infrastructureFault: true }), true],
      ["a truncated answer", formatSSEEvent("error", { code: "output_truncated", finishReason: "length", message: "Svaret blev för långt." }), false],
      ["an unclassified stream error", formatSSEEvent("error", { message: "Connection ended" }), false],
    ])("after %s marks the billing target accordingly", async (_label, errorEvent, waived) => {
      const chatId = "chat_recovered_fault";
      const events = await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams(chatId, {}),
        pipelineStream: pipelineStreamFromSsePayload(partialCode + errorEvent),
      }));

      expect(events.find((event) => event.event === "done")?.data).toMatchObject({
        versionId: "ver_golden_1",
        verificationState: "failed",
      });
      expect(commitCredits).toHaveBeenCalledOnce();
      expect(commitCredits).toHaveBeenCalledWith(recoveredTarget(chatId, waived), recoveredHooks(waived));
    });

    it.each([
      ["keeps", false],
      ["drops", true],
    ])("%s the waiver when the customer's abort signal fired after the fault", async (_label, customerStopped) => {
      const chatId = "chat_recovered_stop";
      const stop = new AbortController();
      let pulls = 0;
      await collectSseEvents(createOwnEngineGenerationStream({
        ...providerFaultParams(chatId, {}),
        abortSignal: stop.signal,
        pipelineStream: new ReadableStream({
          pull(controller) {
            if (pulls++ === 0) {
              controller.enqueue(new TextEncoder().encode(partialCode + providerFaultEvent));
              return;
            }
            if (customerStopped) stop.abort();
            controller.close();
          },
        }),
      }));

      expect(commitCredits).toHaveBeenCalledOnce();
      expect(commitCredits).toHaveBeenCalledWith(
        recoveredTarget(chatId, !customerStopped),
        recoveredHooks(!customerStopped),
      );
    });

    it("drops the waiver when the client cancelled the stream", async () => {
      const chatId = "chat_recovered_cancel";
      await runWithGenerationWork(async (completion) => {
        const stream = createOwnEngineGenerationStream({
          ...providerFaultParams(chatId, {}),
          // Stays open: only the consumer's cancel ends the read loop.
          pipelineStream: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(partialCode + providerFaultEvent));
            },
          }),
        });
        const execution = completion();
        const reader = stream.getReader();
        const decoder = new TextDecoder();
        let seen = "";
        while (!seen.includes("event: error")) {
          const { done, value } = await reader.read();
          if (done) break;
          seen += decoder.decode(value, { stream: true });
        }
        await reader.cancel("client left");
        await execution;
      });

      expect(commitCredits).toHaveBeenCalledOnce();
      expect(commitCredits).toHaveBeenCalledWith(recoveredTarget(chatId, false), recoveredHooks(false));
    });

    it("carries the waiver on the direct marker write when the verification mark is unconfirmed", async () => {
      failVersionVerificationMock.mockResolvedValueOnce(null);
      const chatId = "chat_recovered_unconfirmed";
      const result = await collectSseEventsUntilError(createOwnEngineGenerationStream({
        ...providerFaultParams(chatId, {}),
        pipelineStream: pipelineStreamFromSsePayload(partialCode + providerFaultEvent),
      }));

      expect((result.error as Error).message).toContain("not confirmed");
      expect(commitCredits).toHaveBeenCalledOnce();
      expect(commitCredits).toHaveBeenCalledWith(recoveredTarget(chatId, true));
      expect(runOwnEngineStreamPostFinalize).not.toHaveBeenCalled();
    });
  });

  it.each(["null", "throws"] as const)(
    "fails closed when recovered verification marking %s, without emitting stale passed/promoted",
    async (mode) => {
      const markError = new Error("verification mark failed");
      const staleVersion = {
        id: "ver_stale_promoted",
        release_state: "promoted" as const,
        verification_state: "passed" as const,
        verification_summary: "looks done",
        promoted_at: "2026-10-01T00:00:00.000Z",
      };
      finalizeAndSaveVersionMock.mockResolvedValueOnce({
        ...mockFinalizeResult,
        version: staleVersion as FinalizeResult["version"],
      });
      if (mode === "null") {
        failVersionVerificationMock.mockResolvedValueOnce(null);
      } else {
        failVersionVerificationMock.mockRejectedValueOnce(markError);
      }
      const chatId = `chat_unconfirmed_${mode}`;
      const params = providerFaultParams(chatId, {});
      const out = createOwnEngineGenerationStream({
        ...params,
        pipelineStream: pipelineStreamFromSsePayload(
          formatSSEEvent("content", {
            text: '```tsx file="app/page.tsx"\nexport default function Page(){return null}\n```',
          }),
        ),
      });

      const result = await collectSseEventsUntilError(out);

      if (mode === "throws") {
        expect(result.error).toBe(markError);
      } else {
        expect(result.error).toBeInstanceOf(Error);
        expect((result.error as Error).message).toContain("not confirmed");
      }
      expect(result.events.filter((event) => event.event === "done")).toHaveLength(0);
      expect(result.events.filter((event) => event.event === "preview-ready")).toHaveLength(0);
      for (const event of result.events) {
        if (!event.data || typeof event.data !== "object") continue;
        const data = event.data as Record<string, unknown>;
        expect(data.verificationState).not.toBe("passed");
        expect(data.releaseState).not.toBe("promoted");
        expect(data.promotedAt).toBeUndefined();
        expect(data.step).not.toBe("preview");
      }
      expect(finalizeAndSaveVersionMock).toHaveBeenCalledTimes(1);
      expect(failVersionVerificationMock).toHaveBeenCalledTimes(1);
      expect(failVersionVerificationMock).toHaveBeenCalledWith(
        "ver_stale_promoted",
        expect.any(String),
      );
      expect(commitCredits).toHaveBeenCalledTimes(1);
      expect(commitCredits).toHaveBeenCalledWith({
        chatId,
        versionId: "ver_stale_promoted",
        campaignGenerationEligible: false,
        recoveredAfterStreamAbort: true,
      });
      expect(runOwnEngineStreamPostFinalize).not.toHaveBeenCalled();
      const logged = vi
        .mocked(devLogAppend)
        .mock.calls.map(([, payload]) => payload as Record<string, unknown>);
      expect(logged.some((entry) => entry.type === "site.done")).toBe(false);
      expect(logged.some((entry) => entry.type === "site.aborted")).toBe(false);
      expect(logged.some((entry) => entry.type === "server-verify.policy")).toBe(false);
    },
  );

  it.each([
    ["abort", [{ type: "start" }, { type: "abort" }]],
    [
      "provider error without clean finish",
      [
        { type: "start" },
        { type: "error", error: new Error("upstream reset") },
        { type: "finish", finishReason: "error" },
      ],
    ],
  ])("keeps the F3 continuation marker after an empty %s", async (_name, parts) => {
    const { EmptyGenerationError } = await import("@/lib/gen/stream/finalize-version");
    finalizeAndSaveVersionMock.mockRejectedValueOnce(
      new EmptyGenerationError("chat_f3_empty_abort", null),
    );
    const params = providerFaultParams("chat_f3_empty_abort", {});
    const pipelineStream = createCodeGenSSEStream(
      {
        fullStream: (async function* () {
          for (const part of parts) yield part;
        })(),
        usage: Promise.resolve({ inputTokens: 11, outputTokens: 0 }),
      },
      { meta: { chatId: "chat_f3_empty_abort" } },
    );

    const events = await collectSseEvents(
      createOwnEngineGenerationStream({
        ...params,
        buildSpec: { ...params.buildSpec, stage: "integrations" },
        pipelineStream,
      }),
    );

    const doneEvents = events.filter((event) => event.event === "done");
    expect(doneEvents).toHaveLength(1);
    expect(doneEvents[0]?.data).toMatchObject({
      versionId: null,
      awaitingInput: true,
      reason: F3_EMPTY_NO_CODE_REASON,
    });
    expect(addMessageMock).toHaveBeenCalledWith(
      "chat_f3_empty_abort",
      "assistant",
      F3_CONTINUATION_EMPTY_QUESTION,
      undefined,
      [expect.objectContaining({ type: expect.any(String) })],
    );
  });
});
