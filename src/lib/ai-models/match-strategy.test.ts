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
    ]);
    expect(MATCH_FOLLOW_UP_INTENT_ENV_KEY).toBe("SAJTMASKIN_MATCH_FOLLOW_UP_INTENT");
  });

  it("ignores env keys for points that accept no env value yet", () => {
    for (const point of MATCH_POINTS) {
      if (point === "followUpIntent") continue;
      process.env[matchStrategyEnvKey(point)] = "shadow";
    }
    expect(getMatchStrategy("capabilityDetection")).toBe("keyword");
    expect(getMatchStrategy("scaffoldSelection")).toBe("embedding");
  });

  it("keeps every point on the keyword axis by default, so etapp 1 changes no behaviour", () => {
    for (const point of MATCH_POINTS) {
      expect(getInterpretationMode(point)).toBe("keyword");
    }
  });
});
