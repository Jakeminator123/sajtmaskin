import { describe, expect, it } from "vitest";
import type { PromptStrategyMeta } from "@/lib/builder/prompt-orchestration";
import type { BuildSpec } from "@/lib/gen/build-spec";
import type { OrchestrationBase } from "@/lib/gen/orchestrate";
import { scopeBriefToPlannedPages } from "@/lib/gen/route-plan/page-suggestions";
import {
  buildOwnEngineGenerationStreamMeta,
} from "./own-engine-build-session";

const strategyMeta: PromptStrategyMeta = {
  strategy: "direct",
  promptType: "freeform",
  promptSource: "user",
  budgetTarget: 1000,
  originalLength: 10,
  optimizedLength: 10,
  reductionRatio: 0,
  reason: "test",
  phaseHints: [],
  complexityScore: 0,
  wasChanged: false,
};

const buildSpec: BuildSpec = {
  buildIntent: "website",
  generationMode: "init",
  changeScope: "redesign",
  scaffoldId: null,
  routePlanSummary: "prompt:one-page:/",
  stylePack: "brand-led",
  qualityTarget: "standard",
  stage: "design",
  verificationPolicy: "standard",
  contextPolicy: "normal",
  referenceCategories: ["marketing-sites"],
  forbiddenPatterns: ["leave_bracket_placeholders"],
  tokenBudgets: {
    scaffoldChars: 48_000,
    refsChars: 24_000,
    systemContextChars: 96_000,
  },
};

function minimalOrchestrationBase(): OrchestrationBase {
  return {
    resolvedScaffold: null,
    orchestrationContract: {
      scaffoldToRoute: {
        scaffoldId: null,
        routeSource: "prompt",
        plannedRoutes: [],
        requiredRoutePaths: [],
      },
      generationToValidate: {
        requiredRoutePaths: [],
        requiredFiles: ["app/layout.tsx", "app/page.tsx"],
        stage: "design",
        verificationPolicy: "standard",
        qualityTarget: "standard",
      },
    },
    scaffoldContext: undefined,
    routePlan: {
      provenance: { primarySource: "prompt", sources: ["prompt"] },
      siteType: "one-page",
      reason: "t",
      routes: [],
    },
    preGenerationContracts: {
      contracts: {
        dataMode: "none",
        integrations: [],
        envVars: [],
      },
      unresolvedDecisions: [],
    },
    capabilities: {
      needsMotion: false,
      needs3D: false,
      needsCharts: false,
      needsDatabase: false,
      needsAuth: false,
      needsAppShell: false,
      needsDataUI: false,
      needsForms: false,
      needsEcommerce: false,
      needsCarousel: false,
      needsPremiumVisuals: false,
      needsCalendar: false,
      needsCommandSearch: false,
      needsThemeToggle: false,
    },
    buildSpec,
    serializeMode: null,
    uiRecipes: [],
    dossierRequestedCapabilities: [],
    capabilityHints: undefined,
    scaffoldVariantId: null,
    capabilityModifyHint: null,
  };
}

const common = {
  engineModel: "test-model",
  resolvedModelTier: "max" as const,
  buildProfileId: "bp",
  buildProfileLabel: "Max",
  resolvedThinking: true,
  resolvedImageGenerations: true,
  strategyMeta,
  orchestrationBase: minimalOrchestrationBase(),
  engineSystemPromptLength: 42,
  buildSpec,
  metaBriefApplied: false,
  customInstructionsLength: 0,
  scaffoldId: "sc1",
};

describe("buildOwnEngineGenerationStreamMeta", () => {
  it("adds chatPrivacy and scaffoldLabel for new-chat", () => {
    const meta = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "new-chat",
      chatPrivacy: "private",
      scaffoldLabel: "Label",
    });
    expect(meta.chatPrivacy).toBe("private");
    expect(meta.scaffoldLabel).toBe("Label");
    expect(meta.enginePath).toBe("own-engine");
    expect(meta.contractDataMode).toBe("none");
    expect(meta.buildSpec).toEqual(buildSpec);
  });

  it("saves the first build's page suggestions in the stream meta, and omits the key without them", () => {
    // Ägarbeslut 2026-12-10: the meta is what the snapshot persists.
    const suggestedPages = [{ path: "/tjanster", name: "Tjänster", summary: "Tjänsterna.", anchor: "tjanster" }];
    const base = minimalOrchestrationBase();
    const meta = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "new-chat",
      chatPrivacy: "private",
      scaffoldLabel: null,
      orchestrationBase: { ...base, routePlan: { ...base.routePlan, suggestedPages } },
    });
    expect(meta.suggestedPages).toEqual(suggestedPages);
    const followUp = buildOwnEngineGenerationStreamMeta({ ...common, routeVariant: "follow-up" });
    expect("suggestedPages" in followUp).toBe(false);
  });

  it("omits chatPrivacy and scaffoldLabel for follow-up", () => {
    const meta = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "follow-up",
    });
    expect("chatPrivacy" in meta).toBe(false);
    expect("scaffoldLabel" in meta).toBe(false);
  });

  it("uses canonical requested dossier capabilities, not selected dossier capabilities", () => {
    const meta = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "follow-up",
      orchestrationBase: {
        ...common.orchestrationBase,
        dossierRequestedCapabilities: ["payments", "unknown-capability"],
        dossierSelection: {
          poolSize: 19,
          byCapability: { payments: ["stripe-checkout"] },
          selected: [
            {
              configured: false,
              reason: "capability-match",
              entry: {
                class: "hard",
                id: "stripe-checkout",
                label: "Stripe Checkout",
                capability: "payments",
                codeFidelity: "verbatim",
                complexity: "medium",
                defaultForCapability: true,
                summary: "Hosted Stripe Checkout.",
                lastVerified: "2026-04-20",
              },
            },
          ],
        },
      },
    });

    expect(meta.selectedDossierIds).toEqual(["stripe-checkout"]);
    expect(meta.requestedCapabilities).toEqual(["payments", "unknown-capability"]);
  });

  it("persists removal signals and shrinks stale brief capabilities", () => {
    const meta = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "follow-up",
      metaBriefApplied: true,
      metaBrief: {
        projectTitle: "Butik",
        requestedCapabilities: ["payments", "auth"],
      },
      orchestrationBase: {
        ...common.orchestrationBase,
        dossierRequestedCapabilities: ["auth"],
        removedCapabilities: ["payments"],
        removedDossierIds: ["stripe-checkout"],
        f3ApprovedCapabilities: ["auth"],
        f3ApprovedProviders: ["clerk"],
      },
    });

    expect(meta.removedCapabilities).toEqual(["payments"]);
    expect(meta.removedDossierIds).toEqual(["stripe-checkout"]);
    expect(meta.f3ApprovedCapabilities).toEqual(["auth"]);
    expect(meta.f3ApprovedProviders).toEqual(["clerk"]);
    expect(meta.briefSummary).toMatchObject({
      requestedCapabilities: ["auth"],
    });
  });

  it("persists brief design values for follow-up snapshot rehydration", () => {
    const meta = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "new-chat",
      chatPrivacy: "private",
      scaffoldLabel: null,
      metaBriefApplied: true,
      metaBrief: {
        projectTitle: "Hotel Solskenet",
        brandName: "Solskenet",
        domainProfile: "hospitality",
        motionLevel: "lively",
        qualityBar: "premium",
        toneAndVoice: ["varm", "välkomnande"],
        visualDirection: {
          styleKeywords: ["warm", "editorial"],
          colorPalette: {
            primary: "#f59e0b",
            background: "#fff7ed",
            text: "#1f1308",
          },
          typography: {
            headings: "serif editorial",
            body: "humanist sans",
          },
        },
      },
    });

    expect(meta.briefSummary).toMatchObject({
      projectTitle: "Hotel Solskenet",
      brandName: "Solskenet",
      domainProfile: { domain: "hospitality" },
      motionLevel: "lively",
      qualityBar: "premium",
      toneKeywords: ["varm", "välkomnande"],
      styleKeywords: ["warm", "editorial"],
      colorPalette: {
        primary: "#f59e0b",
        background: "#fff7ed",
        text: "#1f1308",
      },
      typography: {
        headings: "serif editorial",
        body: "humanist sans",
      },
    });
  });

  it("exposes Deep Brief reasoning on new-chat meta and ritning when reasoning is missing", () => {
    const withReasoning = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "new-chat",
      chatPrivacy: "private",
      scaffoldLabel: null,
      metaBriefApplied: true,
      metaBrief: {
        oneSentencePitch: "Ett kafé i Malmö.",
        reasoningSummary: "Jag håller sajten till en sida.",
      },
    });
    expect(withReasoning.deepBriefReasoning).toBe("Jag håller sajten till en sida.");
    expect(withReasoning.deepBriefBlueprint).toBeUndefined();

    const ritningOnly = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "new-chat",
      chatPrivacy: "private",
      scaffoldLabel: null,
      metaBriefApplied: true,
      metaBrief: {
        oneSentencePitch: "Ett kafé i Malmö.",
      },
    });
    expect(ritningOnly.deepBriefReasoning).toBeUndefined();
    expect(ritningOnly.deepBriefBlueprint).toContain("Pitch: Ett kafé i Malmö.");

    const followUp = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "follow-up",
      metaBriefApplied: true,
      metaBrief: {
        oneSentencePitch: "Ett kafé i Malmö.",
        reasoningSummary: "Ska inte synas på follow-up.",
      },
    });
    expect(followUp.deepBriefReasoning).toBeUndefined();
    expect(followUp.deepBriefBlueprint).toBeUndefined();
  });

  it("H09: puts the brief's assumption lines on new-chat meta for the customer card", () => {
    const metaBrief = {
      oneSentencePitch: "Eriks Bygg, snickare i Uppsala.",
      reasoningSummary: "Jag planerar en sida.",
      expansion: {
        applied: true,
        assumptions: [{ area: "sections", text: "Vi lade till en del om vanliga snickarjobb." }],
      },
    };
    const init = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "new-chat",
      chatPrivacy: "private",
      scaffoldLabel: null,
      metaBriefApplied: true,
      metaBrief,
    });
    expect(init.deepBriefAssumptions).toEqual(["Vi lade till en del om vanliga snickarjobb."]);

    const followUp = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "follow-up",
      metaBriefApplied: true,
      metaBrief,
    });
    expect(followUp.deepBriefAssumptions).toBeUndefined();
  });

  it("G1: the card and the admin log read the brief scoped to the pages the plan builds", () => {
    const metaBrief = {
      oneSentencePitch: "Kvarnlida Tennis håller lektioner.",
      reasoningSummary: "Jag planerar startsidan.",
      expansion: {
        applied: true,
        assumptions: [
          { area: "pages", text: "Vi utgår från en startsida och tre undersidor: Lektioner, Turneringar och För klubbar." },
          { area: "sections", text: "Vi lägger tre ingångar på startsidan." },
        ],
      },
    };
    const base = minimalOrchestrationBase();
    const suggestedPages = [
      { path: "/lektioner", name: "Lektioner", summary: "", anchor: "lektioner" },
      { path: "/turneringar-och-lager", name: "Turneringar och läger", summary: "", anchor: "turneringar-och-lager" },
      { path: "/for-klubbar", name: "För klubbar", summary: "", anchor: "for-klubbar" },
    ];
    const routePlan = {
      ...base.routePlan,
      routes: [{ path: "/", name: "Start", intent: "home", required: true }],
      suggestedPages,
    };
    const meta = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "new-chat",
      chatPrivacy: "private",
      scaffoldLabel: null,
      metaBriefApplied: true,
      metaBrief,
      // `resolve-base.ts` scopes the init brief with the same function.
      orchestrationBase: { ...base, routePlan, effectiveBrief: scopeBriefToPlannedPages(metaBrief, routePlan) },
    });
    const planned =
      "Vi bygger startsidan nu. Lektioner, Turneringar och läger samt För klubbar blir avsnitt på startsidan och kan bli egna sidor efteråt.";
    expect(meta.deepBriefAssumptions).toEqual([planned, "Vi lägger tre ingångar på startsidan."]);
    expect(meta.deepBriefReasoning).toContain(`• ${planned}`);
    expect(meta.deepBriefReasoning).not.toContain("undersidor");
  });

  it("carries a non-empty source receipt and omits an empty one", () => {
    const dynamicContextPruning = {
      budgetTokens: 900, usedTokens: 912, keptBlockKeys: ["must_have"],
      truncatedBlockKeys: ["must_have"], droppedBlockKeys: ["variant_template_inspiration"],
    };
    const sources = [
      {
        kind: "dossier" as const,
        id: "stripe-checkout",
        origin: "hard",
        reason: "capability-match (payments)",
        authority: "krav" as const,
        reachedPrompt: true,
      },
    ];
    const withSources = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "follow-up",
      sources,
      dynamicContextPruning,
    });
    expect(withSources.sources).toEqual(sources);
    expect(withSources.dynamicContextPruning).toEqual(dynamicContextPruning);

    const withoutSources = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "follow-up",
    });
    expect(withoutSources).not.toHaveProperty("sources");
    expect(withoutSources).not.toHaveProperty("dynamicContextPruning");
  });

  it("carries the canonical variant-selection receipt into stream meta", () => {
    const variantSelection = {
      source: "hint-fallback" as const,
      score: null,
      runnerUpScore: null,
      margin: null,
      hintId: "nature-flow",
      finalId: "nature-flow",
      changedFromHint: false,
    };

    const meta = buildOwnEngineGenerationStreamMeta({
      ...common,
      routeVariant: "follow-up",
      variantId: "nature-flow",
      variantSelection,
    });

    expect(meta.variantSelection).toEqual(variantSelection);
  });
});
