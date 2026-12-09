import { describe, expect, it, vi } from "vitest";
import { diffInterpretationIds, logInterpretationShadowDiff } from "./interpretation-shadow";

describe("diffInterpretationIds", () => {
  it("splits today's ids and the interpretation's ids into sorted, unique sides", () => {
    expect(
      diffInterpretationIds(
        ["map-display", "booking", "booking", "contact-form"],
        ["contact-form", "booking", "gallery-lightbox"],
      ),
    ).toEqual({
      keywordOnly: ["map-display"],
      interpretationOnly: ["gallery-lightbox"],
      agreed: ["booking", "contact-form"],
      same: false,
    });
  });

  it("reports agreement when both sides choose the same ids in any order", () => {
    expect(diffInterpretationIds(["a", "b"], ["b", "a"]).same).toBe(true);
    expect(diffInterpretationIds([], []).same).toBe(true);
  });
});

describe("logInterpretationShadowDiff", () => {
  const input = {
    point: "capabilityDetection" as const,
    source: "intent" as const,
    keyword: ["visual-3d", "contact-form"],
    interpretation: ["contact-form"],
    dropped: ["payments:ungrounded"],
  };

  it("logs ids only, and only in shadow mode", () => {
    const log = vi.fn();
    const diff = logInterpretationShadowDiff(input, { mode: () => "shadow", log });

    expect(diff).toEqual({
      point: "capabilityDetection",
      source: "intent",
      keywordOnly: ["visual-3d"],
      interpretationOnly: [],
      agreed: ["contact-form"],
      same: false,
      dropped: ["payments:ungrounded"],
    });
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith("[interpretation] diff", diff);
  });

  it.each(["keyword", "interpretation"] as const)("stays silent in %s mode", (mode) => {
    const log = vi.fn();
    expect(logInterpretationShadowDiff(input, { mode: () => mode, log })).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });

  it("reads the real switch by default, which keeps every point on keyword today", () => {
    const log = vi.fn();
    expect(logInterpretationShadowDiff(input, { log })).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });
});
