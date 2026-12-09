import { describe, expect, it, vi } from "vitest";

// A premature manifest edit: every point set to shadow/interpretation before
// any code for them is wired (tolkningsplanen §5.9, etapp 1).
vi.mock("../../../config/ai_models/manifest.json", async (importOriginal) => {
  const actual = await importOriginal<{ default: { matching: Record<string, string> } }>();
  return {
    default: {
      ...actual.default,
      matching: {
        ...actual.default.matching,
        followUpIntent: "shadow",
        capabilityDetection: "interpretation",
        scaffoldSelection: "shadow",
        variantSelection: "interpretation",
        domainInference: "shadow",
      },
    },
  };
});

const { getInterpretationMode, getMatchStrategy, MATCH_POINTS } = await import(
  "@/lib/ai-models/load-manifest"
);

describe("unwired shadow/interpretation values", () => {
  it("are accepted by the manifest schema and reported by getMatchStrategy", () => {
    expect(getMatchStrategy("followUpIntent")).toBe("shadow");
    expect(getMatchStrategy("capabilityDetection")).toBe("interpretation");
  });

  it("resolve to keyword on the interpretation axis until a point wires them", () => {
    // PR-4 wires both values for capabilityDetection, PR-7 for the starter
    // points and domainInference.
    const wired = new Set(["capabilityDetection", "scaffoldSelection", "variantSelection", "domainInference"]);
    for (const point of MATCH_POINTS) {
      if (!wired.has(point)) expect(getInterpretationMode(point)).toBe("keyword");
    }
    expect(getInterpretationMode("capabilityDetection")).toBe("interpretation");
    expect(getInterpretationMode("scaffoldSelection")).toBe("shadow");
    expect(getInterpretationMode("variantSelection")).toBe("interpretation");
    expect(getInterpretationMode("domainInference")).toBe("shadow");
  });
});
