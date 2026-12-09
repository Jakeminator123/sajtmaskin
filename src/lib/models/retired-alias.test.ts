import { tokenBudgetsForContextPolicy } from "@/lib/gen/build-spec/token-budgets";
import { getModelContextWindowTokens } from "@/lib/models/context-window";
import { describe, expect, it, vi } from "vitest";
import {
  aliasRetiredModelId,
  ownModelIdToCanonicalModelId,
  resolveChatModelTier,
} from "@/lib/models/catalog";

it.each(["openai/gpt-6-astra", "openai/gpt-6.1-astra", "openai/gpt-6.2-astra"])(
  "retains the Ultra context and generation tier for saved %s", (model) => {
    const window = getModelContextWindowTokens(model);
    expect(window).toBe(922_000);
    expect(tokenBudgetsForContextPolicy("normal", window)).toEqual(
      tokenBudgetsForContextPolicy("normal", 1_050_000),
    );
    expect(ownModelIdToCanonicalModelId(model)).toBe("ultra");
    expect(resolveChatModelTier({ model })).toBe("ultra");
  },
);

it("preserves the original Astra tier when Pro is now configured for current Astra", ({ onTestFinished }) => {
  vi.stubEnv("SAJTMASKIN_MODEL_PRO", "gpt-6.2-astra");
  onTestFinished(() => { vi.unstubAllEnvs(); });
  for (const model of ["gpt-6-astra", "openai/gpt-6-astra", "gpt-6.1-astra", "openai/gpt-6.1-astra"]) {
    expect(resolveChatModelTier({ model }), model).toBe("ultra");
    expect(resolveChatModelTier({ model, orchestration_snapshot: { modelTier: "premium" } })).toBe("premium");
  }
  for (const model of ["gpt-6.2-astra", "openai/gpt-6.2-astra"]) {
    expect(resolveChatModelTier({ model }), model).toBe("ultra");
    expect(resolveChatModelTier({ model, orchestration_snapshot: { modelTier: "pro" } })).toBe("pro");
  }
});

describe("resolveChatModelTier — shared Sol build model", () => {
  it("prefers the persisted snapshot tier over the ambiguous chat.model", () => {
    expect(
      resolveChatModelTier({
        model: "gpt-5.6-sol",
        orchestration_snapshot: { modelTier: "premium" },
      }),
    ).toBe("premium");
    expect(
      resolveChatModelTier({ model: "gpt-5.6-sol", orchestration_snapshot: { modelTier: "pro" } }),
    ).toBe("pro");
    expect(
      resolveChatModelTier({
        model: "claude-fable-5.2",
        orchestration_snapshot: { modelTier: "super" },
      }),
    ).toBe("super");
  });

  it("falls back to the model heuristic without a usable snapshot tier", () => {
    expect(resolveChatModelTier({ model: "gpt-5.6-sol", orchestration_snapshot: null })).toBe("max");
    expect(resolveChatModelTier({ model: "gpt-6.1-sol", orchestration_snapshot: null })).toBe("max");
    expect(
      resolveChatModelTier({ model: "gpt-5.6-sol", orchestration_snapshot: { modelTier: "nope" } }),
    ).toBe("max");
    expect(resolveChatModelTier({ model: "claude-opus-4.8" })).toBe("anthropic");
    expect(resolveChatModelTier({ model: "claude-opus-5.5" })).toBe("anthropic");
    expect(resolveChatModelTier({ model: "claude-fable-5.2" })).toBe("anthropic");
    expect(resolveChatModelTier(null)).toBeNull();
  });
});

describe("retired cheap model → shared Sol / Mellan", () => {
  it("aliases gpt-5.4-mini to Sol and resolves that shared build model to max", () => {
    const previous = process.env.SAJTMASKIN_MODEL_PREMIUM;
    process.env.SAJTMASKIN_MODEL_PREMIUM = "gpt-5.5";
    try {
      expect(aliasRetiredModelId("gpt-5.4-mini")).toBe("gpt-6.2-sol");
      expect(aliasRetiredModelId("openai/gpt-5.4-mini")).toBe("openai/gpt-6.2-sol");
      expect(ownModelIdToCanonicalModelId("fast")).toBe("premium");
      expect(ownModelIdToCanonicalModelId("gpt-5.4-mini")).toBe("max");
      // Both the pre-2026-10-17 and the current shared Sol resolve to Mellan
      // instead of the first tier that happens to share the model.
      expect(ownModelIdToCanonicalModelId("gpt-5.6-sol")).toBe("max");
      expect(ownModelIdToCanonicalModelId("gpt-6.1-sol")).toBe("max");
      // Historical Astra rows without a recorded selection belonged to Extra hög.
      expect(ownModelIdToCanonicalModelId("gpt-6.2-astra")).toBe("ultra");
      expect(ownModelIdToCanonicalModelId("gpt-6-astra")).toBe("ultra");
      // Terra has no build tier. Retired Luna selections now resolve to shared Sol.
      expect(ownModelIdToCanonicalModelId("gpt-5.6-terra")).toBeNull();
      expect(ownModelIdToCanonicalModelId("gpt-5.6-luna")).toBe("max");
      expect(ownModelIdToCanonicalModelId("gpt-6-luna")).toBe("max");
    } finally {
      if (previous === undefined) {
        delete process.env.SAJTMASKIN_MODEL_PREMIUM;
      } else {
        process.env.SAJTMASKIN_MODEL_PREMIUM = previous;
      }
    }
  });
});

// Regression for Bugbot #283 high-severity findings: the retired Sonnet 4.6 id
// must alias to Opus 4.8 across BOTH the dot form and the version-normalized
// dash form (produced by resolveAnthropicBriefModelId before createDirectModel),
// for every provider prefix. A missing variant lets the retired model reach a
// provider call (server auto-brief) or silently fall back to "off" in the
// builder prompt-assist default.
describe("aliasRetiredModelId — retired Sonnet 4.6 → Opus 4.8", () => {
  it.each([
    ["claude-sonnet-4.6", "claude-opus-4.8"],
    ["claude-sonnet-4-6", "claude-opus-4-8"],
    ["anthropic/claude-sonnet-4.6", "anthropic/claude-opus-4.8"],
    ["anthropic/claude-sonnet-4-6", "anthropic/claude-opus-4-8"],
    ["anthropic-direct/claude-sonnet-4.6", "anthropic-direct/claude-opus-4-8"],
    ["anthropic-direct/claude-sonnet-4-6", "anthropic-direct/claude-opus-4-8"],
  ])("maps %s -> %s", (input, expected) => {
    expect(aliasRetiredModelId(input)).toBe(expected);
  });

  it("trims surrounding whitespace before lookup", () => {
    expect(aliasRetiredModelId("  anthropic/claude-sonnet-4-6  ")).toBe(
      "anthropic/claude-opus-4-8",
    );
  });

  it("passes through live models unchanged", () => {
    for (const id of [
      "claude-opus-4.8",
      "anthropic/claude-opus-4.8",
      "anthropic-direct/claude-opus-4-8",
      "openai/gpt-5.5",
      "gpt-5.6-sol",
      "openai/gpt-6.2-sol",
    ]) {
      expect(aliasRetiredModelId(id)).toBe(id);
    }
  });

  it("returns an empty string for null/undefined", () => {
    expect(aliasRetiredModelId(null)).toBe("");
    expect(aliasRetiredModelId(undefined)).toBe("");
  });
});

describe("aliasRetiredModelId — OpenAI-deprecated models", () => {
  it.each([
    ["gpt-6-luna", "gpt-6.2-sol"],
    ["openai/gpt-5.6-luna", "openai/gpt-6.2-sol"],
    ["gpt-6.1-sol", "gpt-6.2-sol"],
    ["openai/gpt-6.1-sol", "openai/gpt-6.2-sol"],
    ["gpt-5.3-codex", "gpt-6.2-sol"],
    ["openai/gpt-5.3-codex", "openai/gpt-6.2-sol"],
    ["gpt-5.3-codex-max", "gpt-6.2-sol"],
    ["gpt-4.1", "gpt-6.2-sol"],
    ["openai/gpt-4.1", "openai/gpt-6.2-sol"],
    ["gpt-4o-mini", "gpt-6.2-sol"],
    ["openai/gpt-4o-mini", "openai/gpt-6.2-sol"],
  ])("maps %s -> %s", (input, expected) => {
    expect(aliasRetiredModelId(input)).toBe(expected);
  });

  it("resolves a persisted deprecated build model to the shared Sol tier", () => {
    expect(ownModelIdToCanonicalModelId("gpt-5.3-codex")).toBe("max");
  });
});
