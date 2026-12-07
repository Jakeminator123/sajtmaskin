import { beforeEach, describe, expect, it, vi } from "vitest";

const recordLlmUsage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage }));

import {
  observeOpenClawGatewayStream,
  recordObservedOpenClawChatTurn,
  recordOpenClawChatTurn,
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
