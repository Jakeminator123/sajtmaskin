import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveModelSelection } from "./selection";
import {
  fallbackForUnavailableTier,
  getUnavailableModelTiers,
  resolveAvailableModelTier,
  tierRequiresAnthropic,
} from "./tier-availability";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Claude-nivåer kräver ANTHROPIC_API_KEY", () => {
  it("marks Extra hög · Opus, Super and the hidden Anthropic tier as Claude tiers", () => {
    expect(tierRequiresAnthropic("ultra-opus")).toBe(true);
    expect(tierRequiresAnthropic("super")).toBe(true);
    expect(tierRequiresAnthropic("anthropic")).toBe(true);
    for (const tier of ["pro", "max", "premium", "ultra", "codex"] as const) {
      expect(tierRequiresAnthropic(tier), tier).toBe(false);
    }
  });

  it("lists the Claude tiers as unavailable only when the key is missing", () => {
    expect(getUnavailableModelTiers({ ANTHROPIC_API_KEY: "sk-test" })).toEqual([]);
    expect(getUnavailableModelTiers({ ANTHROPIC_API_KEY: "  " })).toEqual([
      "anthropic",
      "ultra-opus",
      "super",
    ]);
    expect(getUnavailableModelTiers({})).toContain("super");
  });

  it("runs Extra hög · Astra instead of Super or Opus when Claude is missing", () => {
    expect(fallbackForUnavailableTier("super")).toBe("ultra");
    expect(fallbackForUnavailableTier("ultra-opus")).toBe("ultra");
    expect(resolveAvailableModelTier("super", {})).toEqual({ tier: "ultra", fellBackFrom: "super" });
    expect(resolveAvailableModelTier("super", { ANTHROPIC_API_KEY: "sk-test" })).toEqual({
      tier: "super",
      fellBackFrom: null,
    });
    expect(resolveAvailableModelTier("premium", {})).toEqual({ tier: "premium", fellBackFrom: null });
  });

  it("follows an env override that moves a tier off Claude", () => {
    vi.stubEnv("SAJTMASKIN_MODEL_SUPER", "gpt-6.2-astra");
    expect(tierRequiresAnthropic("super")).toBe(false);
    expect(resolveAvailableModelTier("super", {})).toEqual({ tier: "super", fellBackFrom: null });
  });
});

describe("resolveModelSelection utan Claude-nyckel", () => {
  it("builds a requested Super or Opus selection on Extra hög · Astra instead of crashing", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(resolveModelSelection({ requestedModelTier: "super" })).toEqual({
      modelId: "ultra",
      modelTier: "ultra",
    });
    expect(resolveModelSelection({ requestedModelId: "ultra-opus" })).toEqual({
      modelId: "ultra",
      modelTier: "ultra",
    });
    expect(resolveModelSelection({ requestedModelTier: "pro" })).toEqual({
      modelId: "pro",
      modelTier: "pro",
    });
  });

  it("keeps the Claude selection when the key is configured", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-test");
    expect(resolveModelSelection({ requestedModelTier: "super" })).toEqual({
      modelId: "super",
      modelTier: "super",
    });
    expect(resolveModelSelection({ requestedModelTier: "ultra-opus" })).toEqual({
      modelId: "ultra-opus",
      modelTier: "ultra-opus",
    });
  });
});
