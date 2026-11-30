import { afterEach, describe, expect, it } from "vitest";
import {
  getMatchStrategy,
  MATCH_FOLLOW_UP_INTENT_ENV_KEY,
  MATCH_POINTS,
  readFollowUpIntentEnvMode,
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

  it("honours the followUpIntent env override without touching other points", () => {
    process.env[MATCH_FOLLOW_UP_INTENT_ENV_KEY] = "small-llm";
    expect(getMatchStrategy("followUpIntent")).toBe("small-llm");
    expect(getMatchStrategy("capabilityDetection")).toBe("keyword");
  });

  it("keeps keyword authoritative under shadow while exposing the measure mode", () => {
    process.env[MATCH_FOLLOW_UP_INTENT_ENV_KEY] = "shadow";
    expect(readFollowUpIntentEnvMode()).toBe("shadow");
    expect(getMatchStrategy("followUpIntent")).toBe("keyword");
  });

  it("ignores typos so the manifest stays in charge", () => {
    process.env[MATCH_FOLLOW_UP_INTENT_ENV_KEY] = "smal-llm";
    expect(readFollowUpIntentEnvMode()).toBeNull();
    expect(getMatchStrategy("followUpIntent")).toBe("keyword");
  });
});
