import { beforeEach, describe, expect, it, vi } from "vitest";

const recordLlmUsage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage }));

import {
  observeOpenClawGatewayStream,
  recordObservedOpenClawChatTurn,
  recordOpenClawChatTurn,
  restoreGatewayCacheWrites,
  type OpenClawChatTurn,
  type OpenClawStreamObservation,
} from "./gateway-usage";
import { OPENCLAW_STRONG_ROUTE } from "./model-routing";

function chunked(...parts: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
}

function strongTurn(): OpenClawChatTurn {
  return {
    route: { ...OPENCLAW_STRONG_ROUTE, reason: "change_request" },
    userId: "owner",
    guest: false,
    fastMode: false,
    startedAt: Date.now(),
    codeContext: "small_site_full",
  };
}

beforeEach(() => {
  recordLlmUsage.mockReset();
});

describe("observeOpenClawGatewayStream (H04)", () => {
  it("H04: forwards the bytes unchanged and reads a usage chunk split across reads", async () => {
    const parts = [
      'data: {"choices":[{"delta":{"content":"Hej"}}]}\n\ndata: {"choices":[],"us',
      'age":{"prompt_tokens":10,"completion_tokens":2}}\n\ndata: [DO',
      "NE]\n\n",
    ];
    const settled = vi.fn<(observation: OpenClawStreamObservation) => void>();
    const text = await new Response(observeOpenClawGatewayStream(chunked(...parts), settled)).text();
    expect(text).toBe(parts.join(""));
    expect(settled).toHaveBeenCalledExactlyOnceWith({
      usage: { prompt_tokens: 10, completion_tokens: 2 },
      sawDone: true,
      sawError: false,
      end: "done",
    });
  });

  it("H04: settles once as cancelled when the client stops or disconnects", async () => {
    const settled = vi.fn<(observation: OpenClawStreamObservation) => void>();
    const stop = new AbortController();
    const upstream = new ReadableStream<Uint8Array>({ pull: () => new Promise(() => undefined) });
    const observed = observeOpenClawGatewayStream(upstream, settled, stop.signal);
    stop.abort();
    await observed.cancel("stopped");
    expect(settled).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ end: "cancelled", usage: null }));
  });
});

describe("recordOpenClawChatTurn (H23)", () => {
  it("prices the turn as the lane's default model and names the rule that chose it", () => {
    recordOpenClawChatTurn(strongTurn(), {
      ok: true,
      observation: { usage: { prompt_tokens: 900, completion_tokens: 40 }, sawDone: true, sawError: false, end: "done" },
    });
    expect(recordLlmUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      phase: "openclaw",
      model: "openclaw:sajtagenten",
      priceModel: "gpt-6.2-astra",
      usage: { prompt_tokens: 900, completion_tokens: 40 },
      meta: expect.objectContaining({
        lane: "strong",
        routeReason: "change_request",
        priceModel: "gpt-6.2-astra",
        codeContext: "small_site_full",
      }),
    }));
  });

  // Bygge 1–30 2026-12-09: every turn logged 69 input tokens. The gateway's
  // chunk leaves cache writes out of prompt_tokens; total_tokens keeps them.
  it("restores the cache-written input the gateway leaves out of prompt_tokens", async () => {
    recordOpenClawChatTurn(strongTurn(), {
      ok: true,
      observation: {
        usage: { prompt_tokens: 69, completion_tokens: 299, total_tokens: 11_068 },
        sawDone: true,
        sawError: false,
        end: "done",
      },
    });
    const recorded = recordLlmUsage.mock.calls[0][0] as { usage: unknown; meta: Record<string, unknown> };
    expect(recorded.usage).toEqual({
      prompt_tokens: 10_769,
      completion_tokens: 299,
      total_tokens: 11_068,
      prompt_tokens_details: { cache_write_tokens: 10_700 },
    });
    expect(recorded.meta.gatewayTotalTokens).toBe(11_068);

    const { normalizeUsage } = await vi.importActual<typeof import("@/lib/observability/llm-usage")>(
      "@/lib/observability/llm-usage",
    );
    expect(normalizeUsage(recorded.usage)).toMatchObject({
      inputTokens: 10_769,
      cachedInputTokens: null,
      cacheWriteTokens: 10_700,
      outputTokens: 299,
    });
  });

  it.each([
    { name: "a total that adds up", usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 } },
    { name: "no total", usage: { prompt_tokens: 900, completion_tokens: 40 } },
    {
      name: "cache writes already named",
      usage: {
        prompt_tokens: 900,
        completion_tokens: 40,
        total_tokens: 2_000,
        prompt_tokens_details: { cache_write_tokens: 500 },
      },
    },
  ])("keeps usage with $name as the gateway sent it", ({ usage }) => {
    expect(restoreGatewayCacheWrites(usage)).toBe(usage);
  });

  it("keeps cache reads next to the restored cache writes", () => {
    expect(restoreGatewayCacheWrites({
      prompt_tokens: 4_069,
      completion_tokens: 100,
      total_tokens: 9_169,
      prompt_tokens_details: { cached_tokens: 4_000 },
    })).toEqual({
      prompt_tokens: 9_069,
      completion_tokens: 100,
      total_tokens: 9_169,
      prompt_tokens_details: { cached_tokens: 4_000, cache_write_tokens: 5_000 },
    });
  });

  it("never fails the answer when recording throws", async () => {
    recordLlmUsage.mockImplementation(() => {
      throw new Error("usage store down");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const turn = strongTurn();
      const body = 'data: {"choices":[{"delta":{"content":"Hej"}}]}\n\ndata: [DONE]\n\n';
      const observed = observeOpenClawGatewayStream(chunked(body), (observation) =>
        recordObservedOpenClawChatTurn(turn, observation, false));
      await expect(new Response(observed).text()).resolves.toBe(body);
      expect(recordLlmUsage).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith("[openclaw/usage] Kunde inte logga Alinas tur:", "usage store down");
    } finally {
      warn.mockRestore();
    }
  });
});
