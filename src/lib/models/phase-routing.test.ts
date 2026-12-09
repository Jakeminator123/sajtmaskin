import { afterEach, describe, expect, it, vi } from "vitest";
import { CANONICAL_MODEL_IDS } from "./catalog";
import {
  resolvePhaseModel,
  resolvePhaseThinking,
  getPhaseRoutingSummary,
  type GenerationPhase,
} from "./phase-routing";

const PHASES: GenerationPhase[] = [
  "planner",
  "generator",
  "fixer",
  "verifier",
  "deploy-assistant",
];

const OPENAI_TIERS = ["pro", "max", "premium", "codex"] as const;

describe("resolvePhaseModel", () => {
  it("Hög uses Astra for planning and generation", () => {
    const planner = resolvePhaseModel("premium", "planner");
    const generator = resolvePhaseModel("premium", "generator");
    const fixer = resolvePhaseModel("premium", "fixer");
    const verifier = resolvePhaseModel("premium", "verifier");
    const deploy = resolvePhaseModel("premium", "deploy-assistant");

    expect(planner.modelId).toBe("gpt-6.2-astra");
    expect(generator.modelId).toBe("gpt-6.2-astra");
    expect(fixer.modelId).toBe("gpt-6.2-sol");
    expect(fixer.reason).toBe("manifest-phase-override");
    expect(verifier.modelId).toBe("gpt-6.2-sol");
    expect(verifier.reason).toBe("manifest-phase-override");
    expect(deploy.modelId).toBe("gpt-6.2-sol");
    expect(planner.reason).toBe("premium-tier-unified");
    expect(generator.reason).toBe("premium-tier-unified");
    expect(deploy.reason).toBe("manifest-phase-override");
  });

  it("Låg (pro): GPT-6.2 Sol on every phase", () => {
    expect(resolvePhaseModel("pro", "planner")).toEqual({
      phase: "planner",
      modelId: "gpt-6.2-sol",
      reason: "full-tier",
    });
    expect(resolvePhaseModel("pro", "generator")).toEqual({
      phase: "generator",
      modelId: "gpt-6.2-sol",
      reason: "full-tier",
    });
    expect(resolvePhaseModel("pro", "fixer")).toEqual({
      phase: "fixer",
      modelId: "gpt-6.2-sol",
      reason: "manifest-phase-override",
    });
    expect(resolvePhaseModel("pro", "verifier")).toEqual({
      phase: "verifier",
      modelId: "gpt-6.2-sol",
      reason: "manifest-phase-override",
    });
    expect(resolvePhaseModel("pro", "deploy-assistant")).toEqual({
      phase: "deploy-assistant",
      modelId: "gpt-6.2-sol",
      reason: "manifest-phase-override",
    });
  });

  it("Mellan (max): GPT-6.2 Sol on every phase", () => {
    expect(resolvePhaseModel("max", "planner").modelId).toBe("gpt-6.2-sol");
    expect(resolvePhaseModel("max", "generator").modelId).toBe("gpt-6.2-sol");
    expect(resolvePhaseModel("max", "fixer").modelId).toBe("gpt-6.2-sol");
    expect(resolvePhaseModel("max", "fixer").reason).toBe("manifest-phase-override");
    expect(resolvePhaseModel("max", "verifier").modelId).toBe("gpt-6.2-sol");
    expect(resolvePhaseModel("max", "deploy-assistant").modelId).toBe("gpt-6.2-sol");
    expect(resolvePhaseModel("max", "planner").reason).toBe("full-tier");
  });

  it("codex mirrors Mellan (hidden compatibility tier)", () => {
    expect(resolvePhaseModel("codex", "planner").modelId).toBe("gpt-6.2-sol");
    expect(resolvePhaseModel("codex", "generator").modelId).toBe("gpt-6.2-sol");
    expect(resolvePhaseModel("codex", "fixer").modelId).toBe("gpt-6.2-sol");
    expect(resolvePhaseModel("codex", "verifier").modelId).toBe("gpt-6.2-sol");
    expect(resolvePhaseModel("codex", "deploy-assistant").modelId).toBe("gpt-6.2-sol");
  });

  it("anthropic tier uses Claude Opus 5.5 across all phases (Sonnet retired)", () => {
    const planner = resolvePhaseModel("anthropic", "planner");
    const verifier = resolvePhaseModel("anthropic", "verifier");
    const generator = resolvePhaseModel("anthropic", "generator");
    const fixer = resolvePhaseModel("anthropic", "fixer");

    expect(planner.modelId).toBe("claude-opus-5.5");
    expect(generator.modelId).toBe("claude-opus-5.5");
    expect(verifier.modelId).toBe("claude-opus-5.5");
    expect(fixer.modelId).toBe("claude-opus-5.5");
    expect(verifier.reason).toBe("anthropic-tier-unified");
    expect(planner.reason).toBe("anthropic-tier-unified");
  });

  describe("anthropic tier follows SAJTMASKIN_MODEL_ANTHROPIC", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("routes every phase to the configured Claude model instead of a hardcoded id", () => {
      vi.stubEnv("SAJTMASKIN_MODEL_ANTHROPIC", "claude-fable-5.2");
      for (const phase of PHASES) {
        expect(resolvePhaseModel("anthropic", phase).modelId).toBe("claude-fable-5.2");
      }
    });
  });

  it("routes the build profiles to the selected model families", () => {
    expect(resolvePhaseModel("premium", "generator").modelId).toBe("gpt-6.2-astra");
    expect(resolvePhaseModel("pro", "generator").modelId).toBe("gpt-6.2-sol");
    expect(resolvePhaseModel("max", "generator").modelId).toBe("gpt-6.2-sol");
    expect(resolvePhaseModel("codex", "generator").modelId).toBe("gpt-6.2-sol");
    expect(resolvePhaseModel("anthropic", "generator").modelId).toBe("claude-opus-5.5");
  });
});

describe("getPhaseRoutingSummary", () => {
  it("returns all 5 phases for Hög (premium)", () => {
    const summary = getPhaseRoutingSummary("premium");
    for (const phase of PHASES) {
      expect(summary).toHaveProperty(phase);
      expect(typeof summary[phase]).toBe("string");
    }
    expect(summary.planner).toBe("gpt-6.2-astra");
    expect(summary.generator).toBe("gpt-6.2-astra");
    expect(summary.fixer).toBe("gpt-6.2-sol");
    expect(summary.verifier).toBe("gpt-6.2-sol");
    expect(summary["deploy-assistant"]).toBe("gpt-6.2-sol");
  });

  it("keeps Låg (pro) on Sol for every phase, verifier included", () => {
    const summary = getPhaseRoutingSummary("pro");
    expect(summary.planner).toBe("gpt-6.2-sol");
    expect(summary.generator).toBe("gpt-6.2-sol");
    expect(summary.fixer).toBe("gpt-6.2-sol");
    expect(summary.verifier).toBe("gpt-6.2-sol");
    expect(summary["deploy-assistant"]).toBe("gpt-6.2-sol");
  });

  it("Extra hög (ultra): Astra plans, builds, fixes and verifies", () => {
    expect(getPhaseRoutingSummary("ultra")).toEqual({
      planner: "gpt-6.2-astra",
      generator: "gpt-6.2-astra",
      fixer: "gpt-6.2-astra",
      verifier: "gpt-6.2-astra",
      "deploy-assistant": "gpt-6.2-sol",
    });
  });

  it("Super (super): Fable 5.2 plans, builds, fixes and verifies; Sol deploys", () => {
    expect(getPhaseRoutingSummary("super")).toEqual({
      planner: "claude-fable-5.2",
      generator: "claude-fable-5.2",
      fixer: "claude-fable-5.2",
      verifier: "claude-fable-5.2",
      "deploy-assistant": "gpt-6.2-sol",
    });
  });

  it("Extra hög · Opus (ultra-opus): Opus 5.5 plans, builds, fixes and verifies; Sol deploys", () => {
    expect(getPhaseRoutingSummary("ultra-opus")).toEqual({
      planner: "claude-opus-5.5",
      generator: "claude-opus-5.5",
      fixer: "claude-opus-5.5",
      verifier: "claude-opus-5.5",
      "deploy-assistant": "gpt-6.2-sol",
    });
    for (const phase of ["planner", "generator"] as const) {
      expect(resolvePhaseThinking("ultra-opus", phase)).toMatchObject({
        thinking: true,
        reasoningEffort: "xhigh",
      });
    }
  });

  it("Super keeps every Fable phase at high effort, never higher", () => {
    for (const phase of ["planner", "generator", "fixer", "verifier"] as const) {
      expect(resolvePhaseThinking("super", phase)).toEqual({
        phase,
        thinking: true,
        reasoningEffort: "high",
        reason: "manifest-phase-thinking",
      });
    }
  });

  it("Mellan and hidden Kod Max share the same resolved models", () => {
    expect(getPhaseRoutingSummary("max")).toEqual({
      planner: "gpt-6.2-sol",
      generator: "gpt-6.2-sol",
      fixer: "gpt-6.2-sol",
      verifier: "gpt-6.2-sol",
      "deploy-assistant": "gpt-6.2-sol",
    });
    expect(getPhaseRoutingSummary("codex")).toEqual(getPhaseRoutingSummary("max"));
  });

  it("anthropic tier: Opus 5.5 across every phase (Sonnet retired)", () => {
    const summary = getPhaseRoutingSummary("anthropic");
    expect(summary.planner).toBe("claude-opus-5.5");
    expect(summary.generator).toBe("claude-opus-5.5");
    expect(summary.fixer).toBe("claude-opus-5.5");
    expect(summary.verifier).toBe("claude-opus-5.5");
    expect(summary["deploy-assistant"]).toBe("claude-opus-5.5");
  });
});

describe("resolvePhaseThinking", () => {
  it("never ships reasoningMode: pro on any tier or phase", () => {
    for (const tier of CANONICAL_MODEL_IDS) {
      for (const phase of PHASES) {
        expect(
          resolvePhaseThinking(tier, phase).reasoningMode,
          `${tier}/${phase}`,
        ).not.toBe("pro");
      }
    }
  });

  it("every OpenAI-tier verifier is thinking:false / medium", () => {
    for (const tier of OPENAI_TIERS) {
      expect(resolvePhaseThinking(tier, "verifier")).toEqual({
        phase: "verifier",
        thinking: false,
        reasoningEffort: "medium",
        reason: "manifest-phase-thinking",
      });
    }
  });

  it("Hög uses xhigh on both planner and generator", () => {
    expect(resolvePhaseThinking("premium", "planner")).toEqual({
      phase: "planner",
      thinking: true,
      reasoningEffort: "xhigh",
      reasoningMode: "standard",
      reason: "manifest-phase-thinking",
    });
    expect(resolvePhaseThinking("premium", "generator")).toEqual({
      phase: "generator",
      thinking: true,
      reasoningEffort: "xhigh",
      reasoningMode: "standard",
      reason: "manifest-phase-thinking",
    });
  });

  it("omits reasoning mode for a Premium env override to a model without it", () => {
    const previous = process.env.SAJTMASKIN_MODEL_PREMIUM;
    process.env.SAJTMASKIN_MODEL_PREMIUM = "gpt-5.5";
    try {
      expect(resolvePhaseModel("premium", "planner").modelId).toBe("gpt-5.5");
      expect(resolvePhaseModel("premium", "generator").modelId).toBe("gpt-5.5");
      expect(resolvePhaseThinking("premium", "generator")).toEqual({
        phase: "generator",
        thinking: true,
        reasoningEffort: "xhigh",
        reason: "manifest-phase-thinking",
      });
    } finally {
      if (previous === undefined) {
        delete process.env.SAJTMASKIN_MODEL_PREMIUM;
      } else {
        process.env.SAJTMASKIN_MODEL_PREMIUM = previous;
      }
    }
  });

  it("disables fixer/verifier/deploy thinking on Låg", () => {
    expect(resolvePhaseThinking("pro", "fixer").thinking).toBe(false);
    expect(resolvePhaseThinking("pro", "verifier").thinking).toBe(false);
    expect(resolvePhaseThinking("pro", "deploy-assistant").thinking).toBe(false);
  });

  it("Hög fixer runs without thinking, high effort", () => {
    expect(resolvePhaseThinking("premium", "fixer")).toEqual({
      phase: "fixer",
      thinking: false,
      reasoningEffort: "high",
      reason: "manifest-phase-thinking",
    });
  });

  it("anthropic tier disables thinking on fixer/verifier (Opus cost control)", () => {
    expect(resolvePhaseThinking("anthropic", "fixer")).toEqual({
      phase: "fixer",
      thinking: false,
      reasoningEffort: "medium",
      reason: "manifest-phase-thinking",
    });
    expect(resolvePhaseThinking("anthropic", "verifier")).toEqual({
      phase: "verifier",
      thinking: false,
      reasoningEffort: "medium",
      reason: "manifest-phase-thinking",
    });
  });

  it.each([
    ["pro", "high"],
    ["max", "xhigh"],
    ["codex", "xhigh"],
    ["premium", "xhigh"],
    ["ultra", "xhigh"],
  ] as const)("keeps the selected effort on both build phases for %s", (tier, effort) => {
    for (const phase of ["planner", "generator"] as const) {
      expect(resolvePhaseThinking(tier, phase)).toMatchObject({
        phase,
        thinking: true,
        reasoningEffort: effort,
        reasoningMode: "standard",
      });
    }
  });

  it("fixer effort is medium on Låg/Mellan/Kod Max and high on Hög; thinking stays off", () => {
    expect(resolvePhaseThinking("pro", "fixer")).toMatchObject({
      thinking: false,
      reasoningEffort: "medium",
    });
    expect(resolvePhaseThinking("max", "fixer")).toMatchObject({
      thinking: false,
      reasoningEffort: "medium",
    });
    expect(resolvePhaseThinking("codex", "fixer")).toMatchObject({
      thinking: false,
      reasoningEffort: "medium",
    });
    expect(resolvePhaseThinking("premium", "fixer")).toMatchObject({
      thinking: false,
      reasoningEffort: "high",
    });
  });

  it("deploy-assistant is thinking:false / medium, including Låg", () => {
    expect(resolvePhaseThinking("pro", "deploy-assistant")).toEqual({
      phase: "deploy-assistant",
      thinking: false,
      reasoningEffort: "medium",
      reason: "manifest-phase-thinking",
    });
    expect(resolvePhaseThinking("max", "deploy-assistant")).toMatchObject({
      thinking: false,
      reasoningEffort: "medium",
    });
    expect(resolvePhaseThinking("premium", "deploy-assistant")).toMatchObject({
      thinking: false,
      reasoningEffort: "medium",
    });
  });
});
