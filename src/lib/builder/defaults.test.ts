import { describe, expect, it } from "vitest";

import { MODEL_TIER_OPTIONS, PROMPT_ASSIST_MODEL_OPTIONS } from "./defaults";
import { MODEL_TIER_LEVELS, SELECTABLE_MODEL_IDS } from "@/lib/models/catalog";

describe("builder model options", () => {
  it("exposes selectable tiers in slider order and drops the cheap fast lane", () => {
    expect(MODEL_TIER_OPTIONS.map((option) => option.value)).toEqual([...SELECTABLE_MODEL_IDS]);
    expect(MODEL_TIER_OPTIONS[0]?.value).toBe("pro");
    expect(MODEL_TIER_OPTIONS.some((option) => option.value === "premium")).toBe(true);
    expect(MODEL_TIER_OPTIONS.some((option) => (option.value as string) === "fast")).toBe(false);
    expect(MODEL_TIER_OPTIONS.some((option) => option.value === "codex")).toBe(false);
    expect(MODEL_TIER_OPTIONS.some((option) => option.value === "anthropic")).toBe(false);
    expect(MODEL_TIER_OPTIONS.map((option) => option.value)).toEqual([
      "pro",
      "max",
      "premium",
      "ultra-opus",
      "ultra",
      "super",
    ]);
    const models: Record<string, string> = {
      pro: "GPT-6.2 Sol",
      max: "GPT-6.2 Sol",
      premium: "GPT-6.2 Astra",
      "ultra-opus": "Claude Opus 5.5",
      ultra: "GPT-6.2 Astra",
      super: "Claude Fable 5.2",
    };
    for (const option of MODEL_TIER_OPTIONS) {
      expect(option.description).toContain(models[option.value]);
    }
  });

  it("puts one slider step per level, with Opus and Astra sharing Extra hög", () => {
    expect(MODEL_TIER_LEVELS.map((level) => level.label)).toEqual([
      "Låg",
      "Mellan",
      "Hög",
      "Extra hög",
      "Super",
    ]);
    expect(MODEL_TIER_LEVELS.flatMap((level) => level.tiers)).toEqual([...SELECTABLE_MODEL_IDS]);
    const extraHigh = MODEL_TIER_LEVELS[3];
    expect(extraHigh?.tiers).toEqual(["ultra-opus", "ultra"]);
    expect(extraHigh?.defaultTier).toBe("ultra");
    for (const level of MODEL_TIER_LEVELS) {
      expect(level.tiers).toContain(level.defaultTier);
    }
  });

  it("offers GPT-6.2 Sol and the retained Sol and Terra choices for prompt assist", () => {
    const values = PROMPT_ASSIST_MODEL_OPTIONS.map((option) => option.value);
    expect(values).toEqual(
      expect.arrayContaining([
        "openai/gpt-6.2-sol",
        "openai/gpt-5.6-sol",
        "openai/gpt-5.6-terra",
      ]),
    );
    expect(values.some((model) => model.includes("luna"))).toBe(false);
    expect(values).not.toContain("openai/gpt-5.3-codex");
    expect(values).not.toContain("openai/gpt-6.1-sol");
  });
});
