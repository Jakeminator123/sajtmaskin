import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FUNNEL_FLUSH_DELAY_MS, FunnelTracker, newFunnelVisitId } from "./funnel-tracker";

const VISIT = "0".repeat(32);

function tracker() {
  let now = 1_000;
  const sent: Array<{ body: { visitId: string; events: Array<{ event: string; value?: number }> }; keepalive: boolean }> = [];
  const send = vi.fn(async (body: string, keepalive: boolean) => {
    sent.push({ body: JSON.parse(body), keepalive });
  });
  const instance = new FunnelTracker(send, () => now, VISIT);
  return { instance, sent, send, advance: (ms: number) => (now += ms) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("FunnelTracker", () => {
  it("makes a 32-character hex visit id from the random source", () => {
    expect(newFunnelVisitId((bytes) => bytes.fill(171))).toBe("ab".repeat(16));
    expect(newFunnelVisitId()).toMatch(/^[a-f0-9]{32}$/);
  });

  it("batches nearby events into one request after a short delay", () => {
    const { instance, sent } = tracker();
    instance.track("sidvisning");
    instance.track("fraga1-svar", 4_200.4);
    expect(sent).toHaveLength(0);
    vi.advanceTimersByTime(FUNNEL_FLUSH_DELAY_MS);
    expect(sent).toEqual([{
      body: { visitId: VISIT, events: [{ event: "sidvisning" }, { event: "fraga1-svar", value: 4_200 }] },
      keepalive: false,
    }]);
  });

  it("sends at most twenty events per request", () => {
    const { instance, sent } = tracker();
    for (let i = 0; i < 25; i++) instance.track("cta-ladda-ned");
    expect(sent).toHaveLength(1);
    expect(sent[0].body.events).toHaveLength(20);
    instance.flush();
    expect(sent[1].body.events).toHaveLength(5);
  });

  it("sends a once-only event a single time per key", () => {
    const { instance, sent } = tracker();
    instance.trackOnce("fraga1-visad");
    instance.trackOnce("fraga1-visad");
    instance.trackOnce("fraga1-svar", 10, "fraga1-utfall");
    instance.trackOnce("fraga1-hopp", 20, "fraga1-utfall");
    instance.flush();
    expect(sent[0].body.events.map((item) => item.event)).toEqual(["fraga1-visad", "fraga1-svar"]);
  });

  it("counts visible time only and reports it with keepalive when the page is left", () => {
    const { instance, sent, advance } = tracker();
    instance.setVisible(true);
    advance(3_000);
    instance.setVisible(false);
    advance(60_000);
    instance.setVisible(true);
    advance(2_000);
    expect(instance.visibleTime()).toBe(5_000);
    instance.leave("sidtid");
    expect(sent).toEqual([{ body: { visitId: VISIT, events: [{ event: "sidtid", value: 5_000 }] }, keepalive: true }]);
    // Leaving again while hidden repeats the same total; the reader keeps the largest value per visit.
    instance.leave("sidtid");
    expect(sent[1].body.events).toEqual([{ event: "sidtid", value: 5_000 }]);
  });

  it("reports the visible time so far at a checkpoint and keeps the clock running", () => {
    const { instance, sent, advance } = tracker();
    instance.setVisible(true);
    advance(4_000);
    instance.checkpoint("byggare-tid");
    expect(sent).toEqual([{ body: { visitId: VISIT, events: [{ event: "byggare-tid", value: 4_000 }] }, keepalive: true }]);
    advance(1_000);
    expect(instance.visibleTime()).toBe(5_000);
  });

  it("swallows send errors", async () => {
    const send = vi.fn(async () => { throw new Error("offline"); });
    const instance = new FunnelTracker(send, () => 0, VISIT);
    instance.track("sidvisning");
    expect(() => instance.flush()).not.toThrow();
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
