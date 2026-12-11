/**
 * Tokenloggning från codegen-strömmen.
 *
 * Två invarianter som båda gick fel en gång: strömmen måste logga sin
 * förbrukning på ALLA utgångar (en trunkerad körning kostar ofta mest), och den
 * får bara skriva EN rad per API-anrop (providerabort loggar tidigt men avbryter
 * inte strömmen, så done-vägen skulle annars dubbla summan).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const recordLlmUsage = vi.hoisted(() => vi.fn());

vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage }));

const { createCodeGenSSEStream } = await import("./stream-format");

type StreamPart = {
  type: string;
  text?: string;
  finishReason?: string | null;
  error?: unknown;
  usage?: { inputTokens: number | undefined; outputTokens: number | undefined };
  response?: { modelId: string };
  providerMetadata?: unknown;
  toolName?: string;
  toolCallId?: string;
  input?: unknown;
};

type StreamResultLike = Parameters<typeof createCodeGenSSEStream>[0];

function createResult(
  parts: StreamPart[],
  usage: { inputTokens: number | undefined; outputTokens: number | undefined } = {
    inputTokens: 100,
    outputTokens: 20,
  },
): StreamResultLike {
  return {
    fullStream: (async function* () {
      for (const part of parts) yield part;
    })(),
    usage: Promise.resolve(usage),
  };
}

async function drain(result: StreamResultLike) {
  const stream = createCodeGenSSEStream(result, {
    meta: { chatId: "chat_1", versionId: "ver_1", modelId: "gpt-5.5", modelTier: "max" },
  });
  const reader = stream.getReader();
  for (;;) {
    const { done } = await reader.read();
    if (done) break;
  }
}

describe("codegen-strömmens tokenloggning", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loggar en rad med ägare och modell när strömmen går klart", async () => {
    await drain(createResult([{ type: "text-delta", text: "hej" }, { type: "finish" }]));
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({
      phase: "codegen",
      model: "gpt-5.5",
      modelTier: "max",
      chatId: "chat_1",
      versionId: "ver_1",
      ok: true,
      errorCode: null,
      usage: { inputTokens: 100, outputTokens: 20 },
    });
  });

  it("loggar trunkerad körning i stället för att tiga", async () => {
    await drain(
      createResult([
        { type: "text-delta", text: "halvt svar" },
        { type: "finish", finishReason: "length" },
      ]),
    );
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({
      phase: "codegen",
      ok: false,
      errorCode: "output_truncated",
    });
  });

  it("bokför separata leverantörsanrop även när totalsumman passerar långkontextgränsen", async () => {
    const first = { inputTokens: 150_000, outputTokens: 4_000 };
    const second = { inputTokens: 160_000, outputTokens: 6_000 };
    const response = { modelId: "gpt-6.2-sol" };
    await drain({
      ...createResult([
        { type: "start-step" }, { type: "finish-step", usage: first, response },
        { type: "start-step" }, { type: "text-delta", text: "klart" },
        { type: "finish-step", usage: second, response }, { type: "finish", finishReason: "stop" },
      ], second),
      totalUsage: Promise.resolve({ inputTokens: 310_000, outputTokens: 10_000 }),
    });
    expect(recordLlmUsage.mock.calls.map(([row]) => [row.model, row.usage, row.ok])).toEqual([
      [response.modelId, first, true], [response.modelId, second, true],
    ]);
  });

  it("skickar varje stegs providerMetadata vidare så raden får den nivå OpenAI körde på", async () => {
    const usage = { inputTokens: 1_000, outputTokens: 100 };
    const fast = { openai: { responseId: "resp_1", serviceTier: "priority" } };
    await drain(createResult([
      { type: "start-step" }, { type: "finish-step", usage, providerMetadata: fast },
      { type: "start-step" }, { type: "finish-step", usage },
      { type: "finish", finishReason: "stop" },
    ], usage));
    expect(recordLlmUsage.mock.calls.map(([row]) => row.providerMetadata)).toEqual([fast, undefined]);
  });

  it("tar nivån från resultatet när strömmen saknar finish-step", async () => {
    const fast = { openai: { serviceTier: "priority" } };
    await drain({
      ...createResult([{ type: "text-delta", text: "hej" }, { type: "finish" }]),
      providerMetadata: Promise.resolve(fast),
    });
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({ providerMetadata: fast, ok: true });
  });

  it("läser nivån en gång och fångar avvisningen när strömmen avbryts", async () => {
    // AI SDK:s getter ger ett nytt löfte vid varje läsning, och det avvisas
    // vid avbrott. Två läsningar lämnade ett av dem ohanterat (CI 48382558597).
    let reads = 0;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const result = createResult([{ type: "text-delta", text: "delvis" }, { type: "abort" }]);
      Object.defineProperty(result, "providerMetadata", {
        get() {
          reads += 1;
          return Promise.reject(new Error("No output generated."));
        },
      });
      await drain(result);
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    expect(reads).toBe(1);
    expect(unhandled).toEqual([]);
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({ providerMetadata: null });
  });

  it("bevarar ett färdigt stegs kostnad när nästa steg avbryts utan tokenkvitto", async () => {
    const first = { inputTokens: 150_000, outputTokens: 4_000 };
    await drain(createResult([
      { type: "start-step" }, { type: "finish-step", usage: first },
      { type: "start-step" }, { type: "abort" }, { type: "finish" },
    ], first));
    expect(recordLlmUsage.mock.calls.map(([row]) => [row.usage, row.ok])).toEqual([
      [first, true], [null, false],
    ]);
  });

  // Bygge B2 på preview 2026-12-11: anropet efter verktygsanropen slutade utan
  // OpenAI:s slutsignal. En ok-rad utan tokenräkning sparas inte, så anropet
  // syntes inte alls i llm_usage.
  describe("ett sista anrop som slutar utan slutsignal", () => {
    const none = { inputTokens: undefined, outputTokens: undefined };
    const first = { inputTokens: 9_000, outputTokens: 300 };
    const rows = () => recordLlmUsage.mock.calls.map(([row]) => [row.usage, row.ok, row.errorCode]);

    it("bokförs som en misslyckad rad med egen felkod", async () => {
      await drain(createResult([
        { type: "start-step" },
        { type: "tool-call", toolName: "browseUiRecipes", toolCallId: "c1", input: {} },
        { type: "finish-step", finishReason: "tool-calls", usage: first },
        { type: "start-step" }, { type: "finish-step", finishReason: "other", usage: none },
        { type: "finish", finishReason: "other" },
      ], none));
      expect(rows()).toEqual([[first, true, null], [none, false, "provider_stream_incomplete"]]);
    });

    it("lämnar ett rent tomt svar med slutsignal som förut", async () => {
      const empty = { inputTokens: 500, outputTokens: 0 };
      await drain(createResult([
        { type: "start-step" }, { type: "finish-step", finishReason: "stop", usage: empty },
        { type: "finish", finishReason: "stop" },
      ], empty));
      expect(rows()).toEqual([[empty, true, null]]);
    });

    it("rör inte plan-lägets rader", async () => {
      const stream = createCodeGenSSEStream(createResult([
        { type: "start-step" }, { type: "finish-step", finishReason: "other", usage: none },
        { type: "finish", finishReason: "other" },
      ], none), { usagePhase: "planner", usageModelId: "gpt-5.3-codex" });
      const reader = stream.getReader();
      for (;;) {
        const { done } = await reader.read();
        if (done) break;
      }
      expect(rows()).toEqual([[none, true, null]]);
    });
  });

  it("skriver bara EN rad per API-anrop även när providern avbryter", async () => {
    await drain(
      createResult([
        { type: "text-delta", text: "delvis" },
        { type: "abort" },
        { type: "finish" },
      ]),
    );
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
  });

  it("loggar även när strömmen kastar", async () => {
    const result: StreamResultLike = {
      fullStream: (async function* () {
        yield { type: "text-delta", text: "start" };
        throw new Error("provider blew up");
      })(),
      usage: Promise.resolve({ inputTokens: 5, outputTokens: 0 }),
    };
    await drain(result);
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({ ok: false });
  });

  it("bokför plan-läget som planner med modell trots att meta saknas", async () => {
    const stream = createCodeGenSSEStream(
      createResult([{ type: "text-delta", text: "plan" }, { type: "finish" }]),
      { usagePhase: "planner", usageModelId: "gpt-5.3-codex" },
    );
    const reader = stream.getReader();
    for (;;) {
      const { done } = await reader.read();
      if (done) break;
    }
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
    expect(recordLlmUsage.mock.calls[0][0]).toMatchObject({
      phase: "planner",
      model: "gpt-5.3-codex",
    });
  });

  it("tål att usage inte går att läsa", async () => {
    const result: StreamResultLike = {
      fullStream: (async function* () {
        yield { type: "finish" };
      })(),
      // Får aldrig bubbla upp som ett ohanterat avslag.
      usage: Promise.reject(new Error("no usage")) as StreamResultLike["usage"],
    };
    // Får inte kasta vidare och får inte hindra strömmen från att stängas.
    await expect(drain(result)).resolves.toBeUndefined();
    expect(recordLlmUsage).toHaveBeenCalledTimes(1);
  });
});
