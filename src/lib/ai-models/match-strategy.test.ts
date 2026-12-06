import { afterEach, describe, expect, it } from "vitest";
import {
  getMatchStrategy,
  MATCH_FOLLOW_UP_INTENT_ENV_KEY,
  MATCH_POINTS,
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

  it.each(["", "   ", "smal-llm", "embedding", "true", '"small-llm"'])(
    "leaves the manifest in charge for the unusable value %j",
    (value) => {
      // A typo must not silently pick a strategy; `embedding` has no wired
      // path for this point and would only be a confusing spelling of keyword.
      process.env[MATCH_FOLLOW_UP_INTENT_ENV_KEY] = value;
      expect(getMatchStrategy("followUpIntent")).toBe("keyword");
    },
  );
});
