import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILDER_STREAM_PING_INTERVAL_MS } from "./builder-stream-contract";
import { createPlanModeStream } from "./plan-mode-stream";

function silentPlanner() {
  let finish!: () => void;
  const pipelineStream = new ReadableStream<Uint8Array>({ start(controller) { finish = () => controller.close(); } });
  const stream = createPlanModeStream({
    pipelineStream,
    meta: {},
    resolvePlanArtifact: () => null,
    persistAssistantSummary: async () => {},
    buildDonePayload: () => ({}),
    commitCredits: async () => {},
  });
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const read = { text: "" };
  const delivered = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      read.text += decoder.decode(value, { stream: true });
    }
  })();
  return { finish, reader, read, delivered };
}

const pings = (text: string) => text.match(/^event: ping$/gmu)?.length ?? 0;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("a planner that thinks silently", () => {
  it("pings like a build so the client's silence window does not give it up", async () => {
    const planner = silentPlanner();
    await vi.advanceTimersByTimeAsync(3 * BUILDER_STREAM_PING_INTERVAL_MS);
    expect(pings(planner.read.text)).toBe(3);

    planner.finish();
    await planner.delivered;
    expect(planner.read.text).toContain("event: done");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops pinging when the client leaves", async () => {
    const planner = silentPlanner();
    await vi.advanceTimersByTimeAsync(BUILDER_STREAM_PING_INTERVAL_MS);
    await planner.reader.cancel();
    expect(vi.getTimerCount()).toBe(0);
  });
});
