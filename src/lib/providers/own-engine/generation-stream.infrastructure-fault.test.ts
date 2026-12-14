import { beforeEach, describe, expect, it, vi } from "vitest";
import { streamText } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { formatSSEEvent } from "@/lib/streaming";

// Uppföljning av granskningen av #2124 (Q1, mutant k4): flaggan
// `infrastructureFault` håller turen utanför kampanjspärren, men den får inte
// ändra debiteringen. Bara `providerFault` styr att krediterna inte dras.

const logGenerationMock = vi.hoisted(() => vi.fn());
const finalizeAndSaveVersionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/services/generation-billing", () => ({
  establishGenerationBilling: vi.fn(),
  reattributeGenerationBillingUsage: vi.fn(),
  settleGenerationBilling: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({
  db: new Proxy({}, { get() { return vi.fn(); } }),
  dbConfigured: false,
}));
vi.mock("@/lib/db/chat-repository-pg", () => ({
  addMessage: vi.fn(async () => null),
  failVersionVerification: vi.fn(async () => null),
  logGeneration: logGenerationMock,
}));
vi.mock("@/lib/gen/stream/finalize-version", async () => ({
  PartialFileOutputError: (await import("@/lib/gen/stream/finalize-version/errors")).PartialFileOutputError,
  EmptyGenerationError: class EmptyGenerationError extends Error {
    constructor(readonly chatId: string, readonly scaffoldId: string | null) {
      super("Generation produced no code output");
      this.name = "EmptyGenerationError";
    }
  },
  finalizeAndSaveVersion: finalizeAndSaveVersionMock,
}));
vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn(), devLogFinalizeSite: vi.fn() }));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }));

import { OUR_FAULT_LOG_PREFIX } from "@/lib/db/chat-repository/generation-logs";
import { createCodeGenSSEStream } from "@/lib/gen/stream/stream-format";
import { createOwnEngineGenerationStream } from "./generation-stream";

type StreamParams = Parameters<typeof createOwnEngineGenerationStream>[0];

const commitCredits = vi.fn();
/** F07 step 5: the account's cap hears only a final order at cost 0. */
const onUnbilled = vi.fn(async (_reason: string, _kind: "counted" | "repeated" | "journal") => {});

function streamParams(chatId: string, pipelineStream: ReadableStream<Uint8Array>): StreamParams {
  return {
    chatId,
    pipelineStream,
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
      tokenBudgets: { scaffoldChars: 48_000, refsChars: 24_000, systemContextChars: 96_000 },
    } as StreamParams["buildSpec"],
    routePlan: null,
    resolvedScaffold: null,
    urlMap: {},
    commitCredits,
    onUnbilledWithoutVersion: onUnbilled,
  };
}

function ssePayload(payload: string): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload));
      controller.close();
    },
  });
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<void> {
  const reader = stream.getReader();
  for (;;) {
    const { done } = await reader.read();
    if (done) return;
  }
}

/** The customer presses Avbryt after the payload was read, as in the reviewer's prob 21 and 22. */
function stopAfter(payload: string): { abortSignal: AbortSignal; pipelineStream: ReadableStream<Uint8Array> } {
  const stop = new AbortController();
  let pulls = 0;
  return {
    abortSignal: stop.signal,
    pipelineStream: new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulls++ === 0) {
          controller.enqueue(new TextEncoder().encode(payload));
          return;
        }
        stop.abort();
        controller.close();
      },
    }),
  };
}

const ourFaultRows = () => logGenerationMock.mock.calls
  .filter((call) => String(call[5]).startsWith(OUR_FAULT_LOG_PREFIX));

describe("infrastructureFault utan version (granskningen av #2124, k4; F07)", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    logGenerationMock.mockResolvedValue(null);
    commitCredits.mockResolvedValue(undefined);
    // The streamed text holds no code: no version, so the no-version charge path decides.
    const { EmptyGenerationError } = await import("@/lib/gen/stream/finalize-version");
    finalizeAndSaveVersionMock.mockRejectedValue(new EmptyGenerationError("chat_infra", null));
  });

  // F07: an order that our infrastructure stopped without a version costs 0
  // (it used to pay the fixed price), and the turn is still ours.
  it("en error-händelse med infrastructureFault kostar 0 och markeras som vår", async () => {
    await drain(createOwnEngineGenerationStream(streamParams("chat_infra_event", ssePayload(
      formatSSEEvent("error", { message: "Anslutningen bröts.", infrastructureFault: true }),
    ))));

    expect(commitCredits).not.toHaveBeenCalled();
    expect(ourFaultRows()).toHaveLength(1);
    expect(ourFaultRows()[0]?.[0]).toBe("chat_infra_event");
    expect(onUnbilled).not.toHaveBeenCalled();
  });

  it("samma sak när flaggan kommer från pipelinen: ett socketfel mitt i strömmen", async () => {
    const model = new MockLanguageModelV3({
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
    });
    const result = streamText({ model, prompt: "x", onError: () => {} });

    await drain(createOwnEngineGenerationStream(streamParams("chat_infra_socket",
      createCodeGenSSEStream(result, { meta: { chatId: "chat_infra_socket" } }))));

    expect(commitCredits).not.toHaveBeenCalled();
    expect(ourFaultRows()).toHaveLength(1);
    expect(onUnbilled).not.toHaveBeenCalled();
  });

  it("kontroll: ett leverantörsfel i samma form debiteras inte", async () => {
    await drain(createOwnEngineGenerationStream(streamParams("chat_provider_event", ssePayload(
      formatSSEEvent("error", { message: "Något gick fel hos Sajtmaskin, inte hos dig.", providerFault: true }),
    ))));

    expect(commitCredits).not.toHaveBeenCalled();
    expect(ourFaultRows()).toHaveLength(1);
    expect(onUnbilled).not.toHaveBeenCalled();
  });

  // Samordnarens beslut på fynd 3 och 4 i granskningen av #2236 (inte ägarens
  // ord): vårt fel och leverantörens fel går före kundens stopp. Avbryt under
  // vårt fel kostar 0, och turen är vår som förut.
  it.each([
    ["vårt infrastrukturfel", { message: "Anslutningen bröts.", infrastructureFault: true }],
    ["ett leverantörsfel", { message: "Kvoten är slut.", code: "insufficient_quota", providerFault: true }],
  ])("Avbryt under %s kostar 0 och turen är vår", async (_label, errorPayload) => {
    const onOurFault = vi.fn();
    const stopped = stopAfter(formatSSEEvent("error", errorPayload));
    await drain(createOwnEngineGenerationStream({
      ...streamParams("chat_stop_and_fault", stopped.pipelineStream),
      abortSignal: stopped.abortSignal,
      onOurFault,
    }));
    expect(stopped.abortSignal.aborted).toBe(true);

    expect(commitCredits).not.toHaveBeenCalled();
    expect(ourFaultRows()).toHaveLength(1);
    expect(onOurFault).toHaveBeenCalledOnce();
    expect(onUnbilled).not.toHaveBeenCalled();
  });

  // Fynd A i andra granskningen av #2236 (mutant N12): modellens riktiga
  // fråga till kunden går före vårt fel. Rundan slutade som den var tänkt,
  // så den debiteras som förut, utan vår-fel-rad, och räknas inte i taket.
  it.each([
    ["en klargörande fråga", formatSSEEvent("tool-call", {
      toolName: "askClarifyingQuestion",
      args: { question: "Vilka öppettider ska stå på sajten?" },
    })],
    ["ett välformat integrationsförslag", formatSSEEvent("tool-call", {
      toolName: "suggestIntegration",
      args: { provider: "stripe", name: "Stripe", envVars: ["STRIPE_SECRET_KEY"] },
    })],
  ])("modellens fråga efter vårt infrastrukturfel (%s) debiteras som förut, utan vår-fel-rad", async (_label, question) => {
    const onOurFault = vi.fn();
    await drain(createOwnEngineGenerationStream({
      ...streamParams("chat_question_after_infra", ssePayload(
        formatSSEEvent("error", { message: "Anslutningen bröts.", infrastructureFault: true }) +
          question +
          formatSSEEvent("done", { promptTokens: 2, completionTokens: 1 }),
      )),
      onOurFault,
    }));

    expect(commitCredits).toHaveBeenCalledOnce();
    expect(ourFaultRows()).toHaveLength(0);
    expect(onOurFault).not.toHaveBeenCalled();
    expect(onUnbilled).not.toHaveBeenCalled();
  });

  it("kontroll: Avbryt utan fel debiteras som förut", async () => {
    const stopped = stopAfter(formatSSEEvent("content", { text: "Jag bygger" }));
    await drain(createOwnEngineGenerationStream({
      ...streamParams("chat_stop_only", stopped.pipelineStream),
      abortSignal: stopped.abortSignal,
    }));

    expect(commitCredits).toHaveBeenCalledOnce();
    expect(ourFaultRows()).toHaveLength(0);
    expect(onUnbilled).not.toHaveBeenCalled();
  });

  // Samordnarens beslut på fynd 2 (#2236): en halv fil efter vårt fel får
  // vår-fel-raden, så turen inte räknas som kundens kampanjförsök och en
  // gratis reparationsbokning lämnas tillbaka (`onOurFault`).
  it("en halv fil efter vårt infrastrukturfel kostar 0 och turen är vår", async () => {
    const { PartialFileOutputError } = await import("@/lib/gen/stream/finalize-version");
    finalizeAndSaveVersionMock.mockRejectedValue(new PartialFileOutputError("chat_partial_infra", null, ["app/page.tsx"]));
    const onOurFault = vi.fn();
    await drain(createOwnEngineGenerationStream({
      ...streamParams("chat_partial_infra", ssePayload(
        formatSSEEvent("content", { text: '```tsx file="app/page.tsx"\nexport default function' }) +
          formatSSEEvent("error", { message: "Anslutningen bröts.", infrastructureFault: true }),
      )),
      onOurFault,
    }));

    expect(commitCredits).not.toHaveBeenCalled();
    expect(ourFaultRows()).toHaveLength(1);
    expect(onOurFault).toHaveBeenCalledOnce();
    expect(onUnbilled).not.toHaveBeenCalled();
  });

  it("kontroll: en halv fil utan vårt fel är kundens tur", async () => {
    const { PartialFileOutputError } = await import("@/lib/gen/stream/finalize-version");
    finalizeAndSaveVersionMock.mockRejectedValue(new PartialFileOutputError("chat_partial_plain", null, ["app/page.tsx"]));
    const onOurFault = vi.fn();
    await drain(createOwnEngineGenerationStream({
      ...streamParams("chat_partial_plain", ssePayload(
        formatSSEEvent("content", { text: '```tsx file="app/page.tsx"\nexport default function' }),
      )),
      onOurFault,
    }));

    expect(commitCredits).not.toHaveBeenCalled();
    expect(ourFaultRows()).toHaveLength(0);
    expect(onOurFault).not.toHaveBeenCalled();
    // A final order at cost 0 that was not our fault: counted toward the cap, once.
    expect(onUnbilled).toHaveBeenCalledOnce();
    expect(onUnbilled).toHaveBeenCalledWith("partial_file_output", "counted");
  });
});
