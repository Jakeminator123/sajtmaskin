import { afterEach, describe, expect, it } from "vitest";
import {
  getInterpretationMode,
  getMatchStrategy,
  MATCH_FOLLOW_UP_INTENT_ENV_KEY,
  MATCH_POINTS,
  matchStrategyEnvKey,
  type MatchStrategy,
} from "@/lib/ai-models/load-manifest";

/**
 * Backoffice 2.0 fas 6 — config-level no-op proof.
 *
 * The matchStrategy switch must default every matching point to the method
 * used today. These assertions read the REAL manifest (no mocks) so a future
 * edit that flips a default to "small-llm" without intent will fail here.
 */
describe("getMatchStrategy (manifest matching block)", () => {
  afterEach(() => {
    delete process.env[MATCH_FOLLOW_UP_INTENT_ENV_KEY];
  });

  it("defaults every matching point to its current method", () => {
    const expected: Record<(typeof MATCH_POINTS)[number], MatchStrategy> = {
      followUpIntent: "keyword",
      capabilityDetection: "keyword",
      scaffoldSelection: "embedding",
      variantSelection: "embedding",
      domainInference: "keyword",
      routePlan: "keyword",
      alinaTools: "keyword",
      alinaContextModel: "keyword",
      integrationContracts: "keyword",
      auditCapabilities: "keyword",
    };
    for (const point of MATCH_POINTS) {
      expect(getMatchStrategy(point)).toBe(expected[point]);
    }
  });

  it("never silently enables small-llm for any point by default", () => {
    for (const point of MATCH_POINTS) {
      expect(getMatchStrategy(point)).not.toBe("small-llm");
    }
  });

  it("lets one deployment turn the follow-up classifier on without touching other points", () => {
    process.env[MATCH_FOLLOW_UP_INTENT_ENV_KEY] = " Small-LLM ";
    expect(getMatchStrategy("followUpIntent")).toBe("small-llm");
    for (const point of MATCH_POINTS) {
      if (point === "followUpIntent") continue;
      expect(getMatchStrategy(point)).not.toBe("small-llm");
    }
  });

  it.each(["", "   ", "smal-llm", "embedding", "true", '"small-llm"', "shadow", "interpretation"])(
    "leaves the manifest in charge for the unusable value %j",
    (value) => {
      // A typo must not silently pick a strategy; `embedding`, `shadow` and
      // `interpretation` have no wired path for this point and would only be a
      // confusing spelling of keyword.
      process.env[MATCH_FOLLOW_UP_INTENT_ENV_KEY] = value;
      expect(getMatchStrategy("followUpIntent")).toBe("keyword");
    },
  );
});

describe("SAJTMASKIN_MATCH_<POINT> and the interpretation axis (tolkningsplanen §5.9)", () => {
  afterEach(() => {
    for (const point of MATCH_POINTS) delete process.env[matchStrategyEnvKey(point)];
  });

  it("derives one env key per point and keeps the existing follow-up key", () => {
    expect(MATCH_POINTS.map(matchStrategyEnvKey)).toEqual([
      "SAJTMASKIN_MATCH_FOLLOW_UP_INTENT",
      "SAJTMASKIN_MATCH_CAPABILITY_DETECTION",
      "SAJTMASKIN_MATCH_SCAFFOLD_SELECTION",
      "SAJTMASKIN_MATCH_VARIANT_SELECTION",
      "SAJTMASKIN_MATCH_DOMAIN_INFERENCE",
      "SAJTMASKIN_MATCH_ROUTE_PLAN",
      "SAJTMASKIN_MATCH_ALINA_TOOLS",
      "SAJTMASKIN_MATCH_ALINA_CONTEXT_MODEL",
      "SAJTMASKIN_MATCH_INTEGRATION_CONTRACTS",
      "SAJTMASKIN_MATCH_AUDIT_CAPABILITIES",
    ]);
    expect(MATCH_FOLLOW_UP_INTENT_ENV_KEY).toBe("SAJTMASKIN_MATCH_FOLLOW_UP_INTENT");
  });

  it.each(["scaffoldSelection", "variantSelection", "domainInference", "routePlan"] as const)(
    "lets one deployment put %s in shadow or interpretation without touching other points (PR-7, PR-8)",
    (point) => {
      for (const mode of ["shadow", "interpretation"] as const) {
        process.env[matchStrategyEnvKey(point)] = ` ${mode.toUpperCase()} `;
        expect(getMatchStrategy(point)).toBe(mode);
        expect(getInterpretationMode(point)).toBe(mode);
        for (const other of MATCH_POINTS) {
          if (other !== point) expect(getInterpretationMode(other)).toBe("keyword");
        }
      }
    },
  );

  it.each([
    ["scaffoldSelection", "keyword", "embedding"],
    ["variantSelection", "small-llm", "embedding"],
    ["domainInference", "embedding", "keyword"],
    ["routePlan", "small-llm", "keyword"],
  ] as const)("leaves %s on the manifest for the env value %j it has no path for", (point, value, manifest) => {
    process.env[matchStrategyEnvKey(point)] = value;
    expect(getMatchStrategy(point)).toBe(manifest);
    expect(getInterpretationMode(point)).toBe("keyword");
  });

  it("keeps every point on the keyword axis by default, so etapp 1 changes no behaviour", () => {
    for (const point of MATCH_POINTS) {
      expect(getInterpretationMode(point)).toBe("keyword");
    }
  });

  it("lets one deployment put capabilityDetection in shadow without touching other points", () => {
    process.env[matchStrategyEnvKey("capabilityDetection")] = " Shadow ";
    expect(getMatchStrategy("capabilityDetection")).toBe("shadow");
    expect(getInterpretationMode("capabilityDetection")).toBe("shadow");
    for (const point of MATCH_POINTS) {
      if (point === "capabilityDetection") continue;
      expect(getInterpretationMode(point)).toBe("keyword");
    }
  });

  it("lets one deployment let the interpretation decide capabilityDetection (PR-4)", () => {
    process.env[matchStrategyEnvKey("capabilityDetection")] = "interpretation";
    expect(getMatchStrategy("capabilityDetection")).toBe("interpretation");
    expect(getInterpretationMode("capabilityDetection")).toBe("interpretation");
    for (const point of MATCH_POINTS) {
      if (point === "capabilityDetection") continue;
      expect(getInterpretationMode(point)).toBe("keyword");
    }
  });

  it.each(["integrationContracts", "auditCapabilities"] as const)(
    "lets one deployment set %s to shadow or interpretation on its own (PR-5)",
    (point) => {
      for (const value of ["shadow", "interpretation"] as const) {
        process.env[matchStrategyEnvKey(point)] = value;
        expect(getInterpretationMode(point)).toBe(value);
        for (const other of MATCH_POINTS) {
          if (other !== point) expect(getInterpretationMode(other)).toBe("keyword");
        }
      }
      process.env[matchStrategyEnvKey(point)] = "small-llm";
      expect(getMatchStrategy(point)).toBe("keyword");
    },
  );

  it.each(["small-llm", "embedding", "", "shdow", "interpret"])(
    "keeps capabilityDetection on keyword for the env value %j it does not accept",
    (value) => {
      process.env[matchStrategyEnvKey("capabilityDetection")] = value;
      expect(getMatchStrategy("capabilityDetection")).toBe("keyword");
      expect(getInterpretationMode("capabilityDetection")).toBe("keyword");
    },
  );

  it.each(["shadow", "interpretation"] as const)("lets one deployment put alinaTools in %s (PR-10)", (mode) => {
    process.env[matchStrategyEnvKey("alinaTools")] = mode;
    expect(getInterpretationMode("alinaTools")).toBe(mode);
    for (const point of MATCH_POINTS) {
      if (point === "alinaTools") continue;
      expect(getInterpretationMode(point)).toBe("keyword");
    }
  });

  it("gives alinaContextModel the shadow only: the model choice (H23) is not handed over (D10)", () => {
    process.env[matchStrategyEnvKey("alinaContextModel")] = "shadow";
    expect(getInterpretationMode("alinaContextModel")).toBe("shadow");
    process.env[matchStrategyEnvKey("alinaContextModel")] = "interpretation";
    expect(getMatchStrategy("alinaContextModel")).toBe("keyword");
    expect(getInterpretationMode("alinaContextModel")).toBe("keyword");
  });
});
