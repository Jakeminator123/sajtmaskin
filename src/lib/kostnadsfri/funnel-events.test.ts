import { describe, expect, it } from "vitest";
import {
  builderFunnelBatchSchema,
  funnelEventValue,
  funnelQuestionPosition,
  isKostnadsfriFunnelEvent,
  KOSTNADSFRI_BUILDER_FUNNEL_EVENTS,
  KOSTNADSFRI_FUNNEL_EVENTS,
  KOSTNADSFRI_FUNNEL_MAX_MS,
  KOSTNADSFRI_PAGE_FUNNEL_EVENTS,
  kostnadsfriFunnelEnv,
  pageFunnelBatchSchema,
} from "./funnel-events";

const VISIT = "a".repeat(32);

describe("trattloggens vokabulär", () => {
  it("keeps every event name within the table's format check and unique", () => {
    for (const event of KOSTNADSFRI_FUNNEL_EVENTS) expect(event).toMatch(/^[a-z0-9-]{1,40}$/);
    expect(new Set(KOSTNADSFRI_FUNNEL_EVENTS).size).toBe(KOSTNADSFRI_FUNNEL_EVENTS.length);
    expect(isKostnadsfriFunnelEvent("klick")).toBe(true);
    expect(isKostnadsfriFunnelEvent("bygge")).toBe(false);
  });

  it("stores a value only for timed events, rounded and capped at six hours", () => {
    expect(funnelEventValue("fraga2-svar", 1234.6)).toBe(1235);
    expect(funnelEventValue("sidtid", KOSTNADSFRI_FUNNEL_MAX_MS * 4)).toBe(KOSTNADSFRI_FUNNEL_MAX_MS);
    expect(funnelEventValue("sidtid", -1)).toBeNull();
    expect(funnelEventValue("sidtid", Number.NaN)).toBeNull();
    expect(funnelEventValue("sidvisning", 99)).toBeNull();
    expect(funnelEventValue("klick", 5)).toBeNull();
  });

  it("maps Vercel's environment and treats anything else as development", () => {
    expect(kostnadsfriFunnelEnv("production")).toBe("production");
    expect(kostnadsfriFunnelEnv("preview")).toBe("preview");
    expect(kostnadsfriFunnelEnv("development")).toBe("development");
    expect(kostnadsfriFunnelEnv(undefined)).toBe("development");
  });

  it("reads the question position from question events only", () => {
    expect(funnelQuestionPosition("fraga1-visad")).toBe(1);
    expect(funnelQuestionPosition("fraga3-hopp")).toBe(3);
    expect(funnelQuestionPosition("fraga4-svar")).toBeNull();
    expect(funnelQuestionPosition("sidtid")).toBeNull();
  });

  it("lets the page and the builder send only their own events", () => {
    for (const event of KOSTNADSFRI_PAGE_FUNNEL_EVENTS) {
      expect(pageFunnelBatchSchema.safeParse({ visitId: VISIT, events: [{ event }] }).success).toBe(true);
      expect(builderFunnelBatchSchema.safeParse({ visitId: VISIT, events: [{ event }] }).success).toBe(false);
    }
    for (const event of KOSTNADSFRI_BUILDER_FUNNEL_EVENTS) {
      expect(builderFunnelBatchSchema.safeParse({ visitId: VISIT, events: [{ event }] }).success).toBe(true);
      expect(pageFunnelBatchSchema.safeParse({ visitId: VISIT, events: [{ event }] }).success).toBe(false);
    }
    expect(pageFunnelBatchSchema.safeParse({ visitId: VISIT, events: [{ event: "klick" }] }).success).toBe(false);
    expect(pageFunnelBatchSchema.safeParse({ visitId: "A".repeat(32), events: [{ event: "sidvisning" }] }).success).toBe(false);
  });
});
