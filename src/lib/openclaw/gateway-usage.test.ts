import { describe, expect, it, vi } from "vitest";
import { observeOpenClawGatewayStream, type OpenClawStreamObservation } from "./gateway-usage";

function chunked(...parts: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
}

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
