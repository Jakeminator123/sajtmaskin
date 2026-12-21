import { describe, expect, it } from "vitest";
import {
  ANTHROPIC_ASSIST_MODELS,
  ASSIST_MODELS,
  isPromptAssistModelAllowed,
} from "@/lib/builder/prompt-assist";
import { ASSIST_MODEL } from "@/lib/gen/defaults";
import { existsSync } from "node:fs";

import {
  getAiModelsManifest,
  getBriefingDefaultsFromManifest,
  getBuildProfileDefaultOwnEngineModel,
  getMatchStrategy,
  getPostGenerationPassesFromManifest,
  getPreGenerationContractsConfigFromManifest,
  getPromptOrchestrationFromManifest,
  getPhaseRoutingFromManifest,
  getPromptAssistAllowedFromManifest,
  getQualityGateTiersFromManifest,
  getRepairPoliciesFromManifest,
} from "@/lib/ai-models/load-manifest";
import {
  parseGeneratedSitePlaceholderLines,
  readGeneratedSitePlaceholdersEnvText,
  resolveHarmlessPlaceholdersPath,
  resolveTier3StubPlaceholdersPath,
} from "@/lib/ai-models/load-generated-site-placeholders";
import { resolvePriceModel } from "@/lib/billing/model-cost";
import {
  CANONICAL_MODEL_IDS,
  canonicalModelIdToOwnModelId,
  DEFAULT_OWN_MODEL_ID,
  QUALITY_TO_OPENAI_MODEL,
} from "@/lib/models/catalog";
import { getOpenAIModelCapabilities } from "@/lib/models/openai-capabilities";
import { resolvePhaseModel } from "@/lib/models/phase-routing";
import {
  DESIGN_PREVIEW_QUALITY_GATE_CHECKS,
  INTEGRATIONS_BUILD_QUALITY_GATE_CHECKS,
} from "@/lib/gen/verify/quality-gate-checks";

describe("config/ai_models/manifest.json parity", () => {
  it("parses and matches prompt-assist allowlists", () => {
    const m = getAiModelsManifest();
    const allowed = getPromptAssistAllowedFromManifest();

    expect([...allowed.gatewayClassModels]).toEqual([...ASSIST_MODELS]);
    expect([...allowed.anthropicDirectModels]).toEqual([...ANTHROPIC_ASSIST_MODELS]);
    expect([...allowed.models]).toEqual([
      ...allowed.gatewayClassModels,
      ...allowed.anthropicDirectModels,
    ]);

    // `vitest.setup.ts` tömmer SAJTMASKIN_ASSIST_MODEL, så förvalet prövas alltid.
    expect(process.env.SAJTMASKIN_ASSIST_MODEL).toBeUndefined();
    expect(ASSIST_MODEL).toBe(m.briefing.defaults.assist);
  });

  it("retains pre-#221 prompt-assist ids for back-compat (MB-1 regression guard)", () => {
    // #221 bumped prompt-assist to gpt-5.5 / claude-opus-4.8 but must APPEND,
    // not replace: a deployment/env/persisted value still set to one of the
    // previous ids must keep passing isPromptAssistModelAllowed() instead of
    // 400-ing /api/ai/brief.
    const allowed = getPromptAssistAllowedFromManifest();
    const backCompatGateway = ["openai/gpt-5.4", "anthropic/claude-opus-4.6"];
    const backCompatDirect = ["anthropic-direct/claude-opus-4-6"];

    for (const id of backCompatGateway) {
      expect(allowed.gatewayClassModels).toContain(id);
      expect(allowed.models).toContain(id);
      expect(isPromptAssistModelAllowed(id)).toBe(true);
    }
    for (const id of backCompatDirect) {
      expect(allowed.anthropicDirectModels).toContain(id);
      expect(allowed.models).toContain(id);
      expect(isPromptAssistModelAllowed(id)).toBe(true);
    }

    // Current defaults must remain present alongside the back-compat ones.
    for (const id of [
      "openai/gpt-6.2-sol",
      "openai/gpt-5.6-sol",
      "openai/gpt-5.6-terra",
      "openai/gpt-5.5",
      "anthropic/claude-fable-5.2",
      "anthropic/claude-opus-5.5",
      "anthropic/claude-opus-4.8",
      "anthropic-direct/claude-fable-5-2",
      "anthropic-direct/claude-opus-5-5",
      "anthropic-direct/claude-opus-4-8",
    ]) {
      expect(allowed.models).toContain(id);
      expect(isPromptAssistModelAllowed(id)).toBe(true);
    }

    // Sonnet 4.6 was retired from the allow-list but persisted selections must
    // still pass via aliasRetiredModelId() — never 400 on /api/ai/brief.
    for (const id of ["openai/gpt-6.1-sol", "anthropic/claude-sonnet-4.6", "anthropic-direct/claude-sonnet-4-6"]) {
      expect(allowed.models).not.toContain(id);
      expect(isPromptAssistModelAllowed(id)).toBe(true);
    }
  });

  it("build profile defaults in manifest match getters and the Sol ladder", () => {
    const m = getAiModelsManifest();
    expect(m.buildProfiles.defaults).toEqual({
      premium: "gpt-6.2-astra",
      pro: "gpt-6.2-sol",
      max: "gpt-6.2-sol",
      codex: "gpt-6.2-sol",
      anthropic: "claude-opus-5.5",
      ultra: "gpt-6.2-astra",
      "ultra-opus": "claude-opus-5.5",
      super: "claude-fable-5.2",
    });
    expect(getBuildProfileDefaultOwnEngineModel("premium")).toBe(m.buildProfiles.defaults.premium);
    expect(getBuildProfileDefaultOwnEngineModel("pro")).toBe(m.buildProfiles.defaults.pro);
    expect(getBuildProfileDefaultOwnEngineModel("max")).toBe(m.buildProfiles.defaults.max);
    expect(getBuildProfileDefaultOwnEngineModel("codex")).toBe(m.buildProfiles.defaults.codex);
    expect(getBuildProfileDefaultOwnEngineModel("anthropic")).toBe(
      m.buildProfiles.defaults.anthropic,
    );
    expect(getBuildProfileDefaultOwnEngineModel("ultra")).toBe(m.buildProfiles.defaults.ultra);
    expect(getBuildProfileDefaultOwnEngineModel("super")).toBe(m.buildProfiles.defaults.super);
    expect(getBuildProfileDefaultOwnEngineModel("ultra-opus")).toBe(
      m.buildProfiles.defaults["ultra-opus"],
    );
    expect(DEFAULT_OWN_MODEL_ID).toBe(m.buildProfiles.defaults.max);
  });

  it("catalog tier resolution matches manifest when SAJTMASKIN_MODEL_* are unset", () => {
    const keys = [
      "SAJTMASKIN_MODEL_PREMIUM",
      "SAJTMASKIN_MODEL_PRO",
      "SAJTMASKIN_MODEL_MAX",
      "SAJTMASKIN_MODEL_CODEX",
      "SAJTMASKIN_MODEL_ANTHROPIC",
      "SAJTMASKIN_MODEL_ULTRA",
      "SAJTMASKIN_MODEL_SUPER",
      "SAJTMASKIN_MODEL_ULTRA_OPUS",
    ] as const;
    // `vitest.setup.ts` tömmer dem. Ett kvarvarande värde är ett fel i
    // testmiljön, inte ett skäl att godkänna utan att jämföra.
    expect(keys.filter((k) => process.env[k]?.trim())).toEqual([]);
    expect(canonicalModelIdToOwnModelId("premium")).toBe(
      getBuildProfileDefaultOwnEngineModel("premium"),
    );
    expect(canonicalModelIdToOwnModelId("pro")).toBe(getBuildProfileDefaultOwnEngineModel("pro"));
    expect(canonicalModelIdToOwnModelId("max")).toBe(getBuildProfileDefaultOwnEngineModel("max"));
    expect(canonicalModelIdToOwnModelId("codex")).toBe(
      getBuildProfileDefaultOwnEngineModel("codex"),
    );
    expect(canonicalModelIdToOwnModelId("anthropic")).toBe(
      getBuildProfileDefaultOwnEngineModel("anthropic"),
    );
    expect(canonicalModelIdToOwnModelId("ultra")).toBe(
      getBuildProfileDefaultOwnEngineModel("ultra"),
    );
    expect(canonicalModelIdToOwnModelId("super")).toBe(
      getBuildProfileDefaultOwnEngineModel("super"),
    );
    expect(canonicalModelIdToOwnModelId("ultra-opus")).toBe(
      getBuildProfileDefaultOwnEngineModel("ultra-opus"),
    );
  });

  it("quality map matches manifest qualityToOwnEngineModel (all Sol)", () => {
    const m = getAiModelsManifest();
    expect(m.qualityToOwnEngineModel).toEqual({
      light: "gpt-6.2-sol",
      standard: "gpt-6.2-sol",
      pro: "gpt-6.2-sol",
      premium: "gpt-6.2-astra",
      max: "gpt-6.2-sol",
    });
    const q = m.qualityToOwnEngineModel!;
    expect(QUALITY_TO_OPENAI_MODEL.light).toBe(q.light);
    expect(QUALITY_TO_OPENAI_MODEL.standard).toBe(q.standard);
    expect(QUALITY_TO_OPENAI_MODEL.pro).toBe(q.pro);
    expect(QUALITY_TO_OPENAI_MODEL.premium).toBe(q.premium);
    expect(QUALITY_TO_OPENAI_MODEL.max).toBe(q.max);
  });

  it("briefing, phase routing, repair policies, orchestration, post-generation config, and contract config exist for runtime control", () => {
    const briefing = getBriefingDefaultsFromManifest();
    const phaseRouting = getPhaseRoutingFromManifest();
    const repairPolicies = getRepairPoliciesFromManifest();
    const qualityGateTiers = getQualityGateTiersFromManifest();
    const promptOrchestration = getPromptOrchestrationFromManifest();
    const postGenerationPasses = getPostGenerationPassesFromManifest();
    const contractConfig = getPreGenerationContractsConfigFromManifest();

    expect(briefing.assist).toBeTruthy();
    expect(briefing.requestModel).toBeTruthy();
    expect(briefing.serverAutoOpenAI).toBeTruthy();
    expect(briefing.serverAutoAnthropic).toBeTruthy();
    expect(briefing).toHaveProperty("assist");
    expect(briefing).toHaveProperty("requestModel");
    expect(Object.keys(briefing)).toEqual(
      expect.arrayContaining(["assist", "requestModel", "serverAutoOpenAI", "serverAutoAnthropic"]),
    );

    expect(phaseRouting.premium.planner).toBeTruthy();
    expect(phaseRouting.pro.verifier).toBeTruthy();
    expect(phaseRouting.max.fixer).toBeTruthy();

    expect(repairPolicies.deterministicAutofixPasses).toBeGreaterThan(0);
    expect(repairPolicies.syntaxFixPasses).toBeGreaterThan(0);
    expect(repairPolicies.manualRepairRouteLlmPasses).toBeGreaterThan(0);
    expect(repairPolicies.serverRepairPasses).toBeGreaterThan(0);
    expect(repairPolicies.repairAcceptTimeoutMinutes).toBeGreaterThan(0);
    expect(repairPolicies.repairAcceptTimeoutMinutes).toBeLessThanOrEqual(120);
    expect(repairPolicies.partialFileRepairMaxAttempts).toBeGreaterThan(0);
    expect(repairPolicies.partialFileRepairMaxAttempts).toBeLessThanOrEqual(3);

    expect(qualityGateTiers.designPreview.length).toBeGreaterThan(0);
    expect(qualityGateTiers.integrationsBuild.length).toBeGreaterThan(0);
    expect(DESIGN_PREVIEW_QUALITY_GATE_CHECKS).toEqual(qualityGateTiers.designPreview);
    expect(INTEGRATIONS_BUILD_QUALITY_GATE_CHECKS).toEqual(qualityGateTiers.integrationsBuild);

    expect(promptOrchestration.hardCaps.maxChatMessageChars.envKey).toBe(
      "SAJTMASKIN_MAX_PROMPT_LENGTH",
    );
    expect(promptOrchestration.softTargets.freeformChars.default).toBeGreaterThan(0);
    expect(promptOrchestration.phaseThresholds.defaultChars.default).toBeGreaterThan(0);

    expect(postGenerationPasses.verifierMaxOutputTokens.default).toBeGreaterThan(0);
    expect(postGenerationPasses.verifierTimeoutMs.default).toBeGreaterThan(0);

    expect(contractConfig.defaults.fallbackDatabaseProvider).toBeTruthy();
    expect(contractConfig.defaults.fallbackAuthProvider).toBeTruthy();
    expect(contractConfig.defaults.fallbackPaymentProvider).toBeTruthy();
    expect(contractConfig.providerRules.length).toBeGreaterThan(5);
  });

  it("generated-site integration placeholders files exist and parse (harmless + tier-3 stub)", () => {
    const m = getAiModelsManifest();
    expect(m.generatedSiteIntegrationPlaceholders?.harmlessEnvFragmentFile).toBeTruthy();
    expect(m.generatedSiteIntegrationPlaceholders?.tier3StubEnvFragmentFile).toBeTruthy();
    const preGenerationContractsEntry =
      m.generatedSiteIntegrationPlaceholders?.preGenerationContractsEntry;
    expect(preGenerationContractsEntry).toBe("src/lib/gen/contract/pre-generation-contracts.ts");
    const cwd = process.cwd();
    expect(preGenerationContractsEntry && existsSync(preGenerationContractsEntry)).toBe(true);
    expect(existsSync(resolveHarmlessPlaceholdersPath(cwd))).toBe(true);
    expect(existsSync(resolveTier3StubPlaceholdersPath(cwd))).toBe(true);
    const raw = readGeneratedSitePlaceholdersEnvText(cwd);
    const pairs = parseGeneratedSitePlaceholderLines(raw);
    expect(pairs.length).toBeGreaterThan(10);
    expect(pairs.some((p) => p.key === "NEXT_PUBLIC_SUPABASE_URL")).toBe(true);
    expect(pairs.some((p) => p.key === "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY")).toBe(true);
  });

  it("per-tier briefing overrides cover all 5 tiers on GPT-6.2 Sol", () => {
    const m = getAiModelsManifest();
    expect(m.perTierBriefing).toBeDefined();
    const briefing = m.perTierBriefing!;
    expect(briefing.pro.briefingModel).toBe("openai/gpt-6.2-sol");
    expect(briefing.max.briefingModel).toBe("openai/gpt-6.2-sol");
    expect(briefing.premium.briefingModel).toBe("openai/gpt-6.2-sol");
    expect(briefing.codex.briefingModel).toBe("openai/gpt-6.2-sol");
    expect(briefing.anthropic.briefingModel).toBe("anthropic/claude-opus-5.5");
  });

  it("routes the advanced audit to Astra and the public audit to Sol", () => {
    const m = getAiModelsManifest();
    const product = m.workloads.find((w) => w.id === "audit_structured");
    const pub = m.workloads.find((w) => w.id === "audit_structured_public");

    expect(product?.defaultModel).toBe("openai/gpt-6.2-astra");
    expect(product?.fallbackModels).toEqual(["openai/gpt-6.2-sol"]);
    expect(product?.codeEntry).toContain("src/app/api/audit/route.ts");
    expect(product?.codeEntry).not.toContain("src/app/api/analys/route.ts");
    expect(pub?.defaultModel).toBe("openai/gpt-6.2-sol");
    expect(pub?.reasoningEffort).toBe("medium");
    expect(pub?.fallbackModels).toBeUndefined();
    expect(pub?.codeEntry).toEqual([
      "src/app/api/analys/route.ts",
      "src/lib/audit/run-website-audit.ts",
    ]);
  });

  it("documents prompt_rewrite as its own pre-send step, not Deep Brief", () => {
    const m = getAiModelsManifest();
    const rewrite = m.workloads.find((w) => w.id === "prompt_rewrite");

    expect(rewrite?.defaultModel).toBe("openai/gpt-6.2-sol");
    expect(rewrite?.reasoningEffort).toBe("low");
    expect(rewrite?.envOverrides?.model).toBe("SAJTMASKIN_PROMPT_REWRITE_MODEL");
    expect(rewrite?.codeEntry).toContain("src/app/api/ai/prompt-assist/route.ts");
    expect(rewrite?.id).not.toBe("prompt_assist");
    expect(m.briefing.envKeys.assist).toBe("SAJTMASKIN_ASSIST_MODEL");
  });

  it("documents post-generation verifier workload", () => {
    const m = getAiModelsManifest();
    const verifier = m.workloads.find((w) => w.id === "post_generation_verifier");

    expect(verifier?.invocation).toBe("ai_generateObject");
    expect(verifier?.codeEntry).toContain("src/lib/gen/verify/verifier-pass.ts");
    expect(m.workloads.some((w) => w.id === "post_generation_polish")).toBe(false);
  });

  it("documents the three backoffice AI workloads as separate entries (Fas D)", () => {
    // The wizard persona (vision), the wizard guide (text) and dossier curation
    // are deliberately THREE entries: merging persona+guide would force a cheap
    // Q&A onto a vision model and make the vision gate meaningless. None of them
    // may be analyze_presentation_vision, which belongs to the body-language
    // feature in src/app/api/analyze-presentation/route.ts.
    const m = getAiModelsManifest();
    const persona = m.workloads.find((w) => w.id === "backoffice_scaffold_wizard_persona");
    const guide = m.workloads.find((w) => w.id === "backoffice_scaffold_wizard_guide");
    const curation = m.workloads.find((w) => w.id === "backoffice_dossier_curation");

    for (const entry of [persona, guide, curation]) {
      expect(entry?.defaultModel).toBeTruthy();
      expect(entry?.authEnv).toEqual(["OPENAI_API_KEY"]);
    }
    expect(persona?.defaultModel).toBe("gpt-6.1-terra");
    expect(guide?.defaultModel).toBe("gpt-6.2-sol");
    expect(curation?.defaultModel).toBe("gpt-6.2-sol");
    expect(persona?.id).not.toBe(guide?.id);
    expect(persona?.reasoningEffort).toBe("medium");
    expect(guide?.reasoningEffort).toBe("low");
    expect(curation?.reasoningEffort).toBe("medium");

    // visionModels must survive the Zod parse (an undeclared key would be
    // stripped here while Python still read it — silent drift between surfaces).
    expect(persona?.visionModels?.length).toBeGreaterThan(0);
    expect(persona?.visionModels).toContain(persona?.defaultModel);
    expect(persona?.visionModels).toEqual(["gpt-6.1-terra", "gpt-6.2-sol"]);
    expect(persona?.visionModels).not.toContain("gpt-4o");
    expect(persona?.fallbackModels ?? []).not.toContain("gpt-6-luna");
    expect(guide?.fallbackModels).toBeUndefined();
    expect(curation?.fallbackModels).toBeUndefined();
    expect(guide?.visionModels).toBeUndefined();

    expect(curation?.codeEntry).toContain("scripts/dossiers/curate-from-reference.ts");
  });

  it("exposes the matchStrategy switch defaulting every point to its current method (B2.0 fas 6)", () => {
    // Every wired matching point defaults to the method used today, so the
    // switch is a no-op until explicitly changed.
    expect(getMatchStrategy("followUpIntent")).toBe("keyword");
    expect(getMatchStrategy("capabilityDetection")).toBe("keyword");
    expect(getMatchStrategy("scaffoldSelection")).toBe("embedding");
    expect(getMatchStrategy("variantSelection")).toBe("embedding");
    expect(getMatchStrategy("domainInference")).toBe("keyword");

    // The small-LLM classifier workload exists and points at a small model.
    const m = getAiModelsManifest();
    const matchClassifier = m.workloads.find((w) => w.id === "match_classifier");
    expect(matchClassifier?.invocation).toBe("ai_generateObject");
    expect(matchClassifier?.defaultModel).toBeTruthy();
  });

  it("documents live_review as a vision generateObject workload on GPT-6", () => {
    const m = getAiModelsManifest();
    const liveReview = m.workloads.find((w) => w.id === "live_review");
    expect(liveReview?.invocation).toBe("ai_generateObject");
    expect(liveReview?.defaultModel).toBe("gpt-6.2-astra");
    expect(liveReview?.reasoningEffort).toBe("high");
    expect(liveReview?.fallbackModels).toEqual(["gpt-6.2-sol"]);
    expect(liveReview?.visionModels).toEqual(["gpt-6.2-sol", "gpt-6.2-astra"]);
    expect(liveReview?.visionModels).not.toContain("gpt-4o");
    expect(liveReview?.codeEntry).toContain("src/lib/gen/verify/live-review.ts");
  });

  it("keeps small text workloads, OpenAI verifiers and new callers on their configured Sol effort", () => {
    const m = getAiModelsManifest();
    const byId = new Map(m.workloads.map((w) => [w.id, w]));
    const textWorkloads = [
      ["project_analyze", "gpt-6.2-sol", "medium"],
      ["text_analyze", "gpt-6.2-sol", "medium"],
      ["wizard_enrich_competitors", "openai/gpt-6.2-sol", "medium"],
      ["company_lookup", "openai/gpt-6.2-sol", "medium"],
      ["domain_suggestions", "openai/gpt-6.2-sol", "low"],
      ["match_classifier", "openai/gpt-6.2-sol", "medium"],
      ["qa_short_circuit", "gpt-6.2-sol", "medium"],
    ] as const;
    for (const [id, model, effort] of textWorkloads) {
      expect(byId.get(id)?.defaultModel, id).toBe(model);
      expect(byId.get(id)?.reasoningEffort, id).toBe(effort);
    }
    expect(byId.get("qa_short_circuit")?.invocation).toBe("ai_sdk_generateText");
    expect(byId.get("qa_short_circuit")?.authEnv).toEqual(["OPENAI_API_KEY"]);
    expect(byId.get("qa_short_circuit")?.codeEntry).toEqual([
      "src/lib/api/engine/chats/chat-message-stream/qa-short-circuit.ts",
    ]);
    expect(byId.get("runtime_embeddings_query")?.defaultModel).toBeUndefined();
    expect(byId.get("transcribe")?.defaultModel).toBeUndefined();
    for (const workload of m.workloads) {
      for (const model of workload.fallbackModels ?? []) {
        expect(model, workload.id).not.toMatch(/luna/i);
      }
    }
    const thinking = m.phaseRouting.thinkingByTier!;
    for (const tier of ["premium", "pro", "max", "codex"] as const) {
      expect(thinking[tier].verifier.reasoningEffort, tier).toBe("medium");
      expect(thinking[tier].verifier.thinking, tier).toBe(false);
    }
    expect(thinking.pro["deploy-assistant"].reasoningEffort).toBe("medium");
    expect(thinking.premium.generator.reasoningEffort).toBe("xhigh");
    expect(thinking.pro.generator.reasoningEffort).toBe("high");
    // Extra hög: Astra och Opus 5.5 bygger båda på xhigh (Astra max är borta).
    expect(thinking.ultra.generator.reasoningEffort).toBe("xhigh");
    expect(thinking.ultra.planner.reasoningEffort).toBe("xhigh");
    expect(m.buildProfiles.defaults["ultra-opus"]).toBe("claude-opus-5.5");
    for (const phase of ["planner", "generator"] as const) {
      expect(thinking["ultra-opus"][phase], phase).toEqual({ thinking: true, reasoningEffort: "xhigh" });
    }
    for (const phase of ["fixer", "verifier"] as const) {
      expect(m.phaseRouting.defaultByTier["ultra-opus"][phase], phase).toBe("selected_build_model");
      expect(thinking["ultra-opus"][phase], phase).toEqual({ thinking: true, reasoningEffort: "high" });
    }
    for (const phase of ["fixer", "verifier"] as const) {
      expect(m.phaseRouting.defaultByTier.ultra[phase]).toBe("selected_build_model");
      expect(thinking.ultra[phase]).toMatchObject({ thinking: true, reasoningEffort: "high" });
    }
    expect(thinking.premium.fixer.reasoningEffort).toBe("high");
    expect(m.buildProfiles.defaults.ultra).toBe("gpt-6.2-astra");
    // Super: Claude Fable 5.2 på high i alla Claude-faser, aldrig högre.
    expect(m.buildProfiles.defaults.super).toBe("claude-fable-5.2");
    for (const phase of ["planner", "generator", "fixer", "verifier"] as const) {
      expect(m.phaseRouting.defaultByTier.super[phase], phase).toBe("selected_build_model");
      expect(thinking.super[phase], phase).toEqual({ thinking: true, reasoningEffort: "high" });
    }
    expect(m.phaseRouting.defaultByTier.super["deploy-assistant"]).toBe("gpt-6.2-sol");
    expect(m.perTierBriefing?.super.briefingModel).toBe("openai/gpt-6.2-sol");
  });

  it("prices every model the manifest routes to", () => {
    const m = getAiModelsManifest();
    const routed = new Set<string>([
      ...Object.values(m.buildProfiles.defaults),
      ...Object.values(m.qualityToOwnEngineModel ?? {}),
      ...Object.values(m.briefing.defaults),
      ...Object.values(m.perTierBriefing ?? {}).map((entry) => entry.briefingModel),
      ...Object.values(m.phaseRouting.defaultByTier).flatMap((tier) => Object.values(tier)),
      ...m.workloads.flatMap((w) => [w.defaultModel ?? "", ...(w.fallbackModels ?? [])]),
    ]);
    routed.delete("selected_build_model");
    routed.delete("");
    const unpriced = [...routed].filter((model) => resolvePriceModel(model) === null);
    expect(unpriced).toEqual([]);
  });

  it("only asks registered models for reasoning efforts they accept", () => {
    const m = getAiModelsManifest();
    const thinking = m.phaseRouting.thinkingByTier!;
    for (const tier of CANONICAL_MODEL_IDS) {
      for (const phase of [
        "planner",
        "generator",
        "fixer",
        "verifier",
        "deploy-assistant",
      ] as const) {
        const modelId = resolvePhaseModel(tier, phase).modelId;
        const caps = getOpenAIModelCapabilities(modelId);
        if (!caps) continue;
        expect(caps.efforts, `${tier}/${phase} on ${modelId}`).toContain(
          thinking[tier][phase].reasoningEffort,
        );
      }
    }
    for (const workload of m.workloads) {
      if (!workload.reasoningEffort || !workload.defaultModel) continue;
      const caps = getOpenAIModelCapabilities(workload.defaultModel);
      expect(caps, `${workload.id} default ${workload.defaultModel}`).not.toBeNull();
      expect(caps!.efforts, workload.id).toContain(workload.reasoningEffort);
    }
  });
});
