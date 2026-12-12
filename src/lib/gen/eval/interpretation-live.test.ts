import { afterEach, describe, expect, it } from "vitest";

import { resolveCapabilitiesPresentInVersion } from "../dossiers/version-presence";
import { getDossierById } from "../dossiers";
import {
  INTERPRETATION_LIVE_CASES,
  interpretationLivePresentFiles,
  type InterpretationLiveCase,
} from "./interpretation-live-cases";
import {
  countsAsLaneUsageRecord,
  MATCH_CAPABILITY_DETECTION_ENV,
  planInterpretationLiveUnits,
  resolveInterpretationLiveCapabilityClasses,
  runInterpretationLiveSuite,
  scoreInterpretationLive,
  summarizeInterpretationLiveMetrics,
  type LiveDecision,
  type LiveSide,
  type LiveTurnOutcome,
  type LiveUnitResult,
} from "./interpretation-live";

const classes = { hard: new Set(["payments", "auth", "database", "booking", "contact-form"]), explicitAsk: new Set(["payments", "auth", "database", "booking", "contact-form", "map-display"]) };
const capabilityOfDossier = (id: string) => getDossierById(id)?.capability ?? null;

function decision(partial: Partial<LiveDecision> = {}): LiveDecision {
  return { source: "intent", add: [], modify: [], keep: [], remove: [], vetoed: [], providers: {}, suggestions: [],
    turn: null, dataMode: null, dropped: [], ...partial };
}

function outcome(partial: Partial<LiveTurnOutcome> = {}): LiveTurnOutcome {
  return { decision: decision(), dossierRequestedCapabilities: [], mutedCapabilities: [], selectedDossierIds: [],
    integrationProviders: [], contractDataMode: null, scaffoldId: null, variantId: null, todayIntent: "llm",
    shadowDiff: null, usage: [], warnings: [], wallMs: 10, error: null, ...partial };
}

function result(caseId: string, run: number, value: LiveTurnOutcome, side: LiveSide = "interpretation"): LiveUnitResult {
  return { caseId, side, run, outcome: value };
}

const cases: InterpretationLiveCase[] = [
  { id: "shop", mode: "init", prompt: "x", expect: { explicit: ["ecommerce", "payments"], provider: { payments: "stripe-checkout" } } },
  { id: "mood", mode: "init", prompt: "x", expect: { no3d: true, forbidden: ["video-embed"] } },
  { id: "question", mode: "followUp", prompt: "x", expect: { noAdd: true, turnKinds: ["question"] } },
  { id: "booking", mode: "followUp", prompt: "x", presentDossiers: ["calcom-booking"], expect: { modify: ["booking"], explicit: ["booking"] } },
];

describe("the lane's usage capture (F30)", () => {
  it("counts a shadow call from its log line only, not again from its own-cost row", () => {
    expect(countsAsLaneUsageRecord({ phase: "shadow" })).toBe(false);
    expect(countsAsLaneUsageRecord({ phase: "brief" })).toBe(true);
  });
});

describe("interpretation live cases", () => {
  it("have unique ids, cover F1–F13 and only use catalog ids", async () => {
    const ids = INTERPRETATION_LIVE_CASES.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(INTERPRETATION_LIVE_CASES.length).toBeGreaterThanOrEqual(40);
    const plans = INTERPRETATION_LIVE_CASES.flatMap(({ plan }) => plan ?? []);
    for (let index = 1; index <= 13; index += 1) expect(plans).toContain(`F${index}`);
    const { isCustomerCapabilityId } = await import("@/lib/builder/customer-intent-capabilities");
    for (const { id, expect: wanted } of INTERPRETATION_LIVE_CASES) {
      const named = [...wanted.explicit ?? [], ...wanted.modify ?? [], ...wanted.keep ?? [], ...wanted.remove ?? [],
        ...wanted.forbidden ?? [], ...wanted.allowed ?? [], ...Object.keys(wanted.provider ?? {})];
      for (const capability of named) expect(isCustomerCapabilityId(capability), `${id}: ${capability}`).toBe(true);
      for (const dossierId of Object.values(wanted.provider ?? {})) expect(getDossierById(dossierId), `${id}: ${dossierId}`).not.toBeNull();
    }
  });

  it("derive SITE NOW from the dossier files, as the routes do", () => {
    for (const liveCase of INTERPRETATION_LIVE_CASES.filter(({ mode }) => mode === "followUp")) {
      const expected = (liveCase.presentDossiers ?? []).map((id) => getDossierById(id)?.capability).sort();
      expect(resolveCapabilitiesPresentInVersion(interpretationLivePresentFiles(liveCase.presentDossiers)).sort(), liveCase.id)
        .toEqual(expected);
    }
  });

  it("carry the campaign's first build: the customer's message, plus the route's context in the brief only", async () => {
    const { prepareCampaignBriefRequest } = await import("@/lib/api/engine/chats/chat-message-stream/campaign-brief-request");
    const { buildCampaignFirstBuildContext } = await import("@/lib/kostnadsfri/campaign-first-build");
    const { parseChatRequestMeta } = await import("@/lib/api/engine/chats/parse-chat-request-meta");
    const campaign = INTERPRETATION_LIVE_CASES.find((row) => row.campaign);
    expect(campaign?.mode).toBe("init");
    expect(campaign?.prompt).toMatch(/^Gör en färdig första version av sajten för /);
    const { request } = prepareCampaignBriefRequest({
      message: campaign!.prompt,
      context: buildCampaignFirstBuildContext(campaign!.campaign!),
      style: campaign!.campaign!.style,
      parsedMeta: parseChatRequestMeta({ buildIntent: "website" }),
    });
    expect(request.originalCustomerPrompt).toBe(campaign!.prompt);
    expect(request.prompt.startsWith(campaign!.prompt)).toBe(true);
    expect(request.prompt).toContain("## First build for an invited company");
  });

  it("classes: hard integrations are a subset of the explicit-ask ids and never 3D", async () => {
    const { hard, explicitAsk } = await resolveInterpretationLiveCapabilityClasses();
    expect([...hard].every((id) => explicitAsk.has(id))).toBe(true);
    expect(hard.has("payments")).toBe(true);
    expect(hard.has("ecommerce")).toBe(true);
    expect(hard.has("gallery-lightbox")).toBe(false);
    for (const id of ["visual-3d", "physics-3d", "spatial-canvas"]) expect(explicitAsk.has(id)).toBe(false);
  });
});

describe("scoreInterpretationLive", () => {
  it("counts the four hard requirements and per-case failures", () => {
    const scores = scoreInterpretationLive({
      cases, capabilityClasses: classes, capabilityOfDossier,
      results: [
        result("shop", 1, outcome({ decision: decision({ add: ["ecommerce", "payments"], providers: { payments: "stripe-checkout" } }) })),
        result("shop", 2, outcome({ decision: decision({ add: ["ecommerce"] }) })),
        // A mood word gave 3D through the dossier list, and auth reached the muted list.
        result("mood", 1, outcome({ decision: decision(), dossierRequestedCapabilities: ["visual-3d"], mutedCapabilities: ["auth"] })),
        result("question", 1, outcome({ decision: decision({ turn: { kind: "question", forbidsChanges: false, addsUi: false, changesStarter: false, acceptsProposalId: null } }) })),
        result("question", 2, outcome({ decision: decision({ add: ["motion"], turn: { kind: "copy", forbidsChanges: false, addsUi: false, changesStarter: false, acceptsProposalId: null } }) })),
        // SITE NOW booking may stay in the dossier list without counting as a violation.
        result("booking", 1, outcome({ decision: decision({ modify: ["booking"] }), dossierRequestedCapabilities: ["booking"] })),
      ],
    });
    expect(scores.requirements.hardIntegrationWithoutGroundedAsk).toEqual({ count: 1, pass: false });
    expect(scores.requirements.threeDOnMoodOrSubject).toEqual({ count: 1, pass: false });
    expect(scores.requirements.explicitRecall).toMatchObject({ hits: 4, expected: 5, pass: false });
    expect(scores.requirements.questionTurnAccuracy).toMatchObject({ hits: 1, expected: 2, rate: 0.5, pass: false });
    expect(scores.failuresByCase.shop).toEqual([
      { run: 2, check: "explicit", ids: ["payments"] },
      { run: 2, check: "provider", ids: ["payments"] },
    ]);
    expect(scores.failuresByCase.mood?.map(({ check }) => check)).toEqual(["hardWithoutAsk", "threeD"]);
    expect(scores.failuresByCase.question).toEqual([
      { run: 2, check: "turnKind", ids: ["copy"] },
      { run: 2, check: "noAdd", ids: ["motion"] },
    ]);
    expect(scores.failuresByCase.booking).toBeUndefined();
  });

  it("passes when every requirement holds and counts fallbacks per side", () => {
    const scores = scoreInterpretationLive({
      cases: [cases[0]!], capabilityClasses: classes, capabilityOfDossier,
      results: [
        result("shop", 1, outcome({ decision: decision({ add: ["ecommerce", "payments"], providers: { payments: "stripe-checkout" } }) })),
        result("shop", 2, outcome({ decision: decision({ source: "fallback" }) })),
        result("shop", 1, outcome({ decision: null, todayIntent: "fallback" }), "today"),
      ],
    });
    expect(scores.fallback.interpretation).toEqual({ runs: 2, fallbacks: 1, rate: 0.5 });
    expect(scores.fallback.today).toEqual({ runs: 1, fallbacks: 1, rate: 1 });
    // The fallback run selected nothing, so recall drops to 2 of 4.
    expect(scores.requirements.explicitRecall.rate).toBe(0.5);
  });
});

describe("runInterpretationLiveSuite", () => {
  afterEach(() => {
    delete process.env[MATCH_CAPABILITY_DETECTION_ENV];
  });

  const usage = (costUsd: number, step: "brief" | "interpretation" | "shadow" = "interpretation", durationMs = 100) =>
    ({ step, model: "openai/gpt-6.2-sol", inputTokens: 1, cachedInputTokens: null, outputTokens: 1, reasoningTokens: null, durationMs, ok: true, costUsd });

  it("runs the interpretation phase under `interpretation`, today's under `shadow`, and restores the env", async () => {
    process.env[MATCH_CAPABILITY_DETECTION_ENV] = "keyword";
    const seen: string[] = [];
    const report = await runInterpretationLiveSuite({ runs: 2, cases: [cases[2]!] }, {
      capabilityClasses: classes, capabilityOfDossier, usdToSek: 10,
      runTurn: async (_case, side) => {
        seen.push(`${side}:${process.env[MATCH_CAPABILITY_DETECTION_ENV]}`);
        return outcome({
          decision: side === "today" ? null : decision({ turn: { kind: "question", forbidsChanges: false, addsUi: false, changesStarter: false, acceptsProposalId: null } }),
          usage: side === "today" ? [usage(0.001), usage(0.002, "shadow", 300)] : [usage(0.003, "interpretation", 200)],
          shadowDiff: side === "today" ? { source: "intent", keywordOnly: ["motion"], interpretationOnly: [], agreed: [], same: false, dropped: [] } : null,
        });
      },
    });
    expect(seen).toEqual(["interpretation:interpretation", "interpretation:interpretation", "today:shadow"]);
    expect(process.env[MATCH_CAPABILITY_DETECTION_ENV]).toBe("keyword");
    expect(report.outcome).toBe("pass"); // no explicit ask in this case: recall is n/a, not a miss
    expect(report.requirements.explicitRecall).toMatchObject({ expected: 0, rate: null, pass: true });
    expect(report.requirements.questionTurnAccuracy).toMatchObject({ hits: 2, expected: 2, pass: true });
    expect(report.cases[0]?.today?.shadowDiff?.keywordOnly).toEqual(["motion"]);
    expect(report.costUsd.total).toBeCloseTo(0.009);
    expect(report.costUsd.perRun.todayFollowUp).toBeCloseTo(0.001); // shadow excluded from today's build
    expect(report.costUsd.deltaPerBuild.followUp).toBeCloseTo(0.002);
    expect(report.latencyMs.interpretationCall.p50).toBe(200);
    expect(report.latencyMs.shadowCall.p50).toBe(300);
  });

  it("stops before a run that would pass the budget and marks the report", async () => {
    const lines: string[] = [];
    let calls = 0;
    const report = await runInterpretationLiveSuite({ runs: 3, cases, budgetUsd: 0.26, print: (line) => lines.push(line) }, {
      capabilityClasses: classes, capabilityOfDossier, usdToSek: 10,
      runTurn: async () => {
        calls += 1;
        return outcome({ usage: [usage(0.05)] });
      },
    });
    expect(report.aborted).toBe("budget");
    expect(report.outcome).toBe("fail");
    expect(calls).toBe(5);
    expect(report.unitsCompleted).toBe(5);
    expect(report.unitsPlanned).toBe(16);
    expect(lines.some((line) => line.includes("after 3 runs") && line.includes("projected suite $0.80"))).toBe(true);
    expect(lines.some((line) => line.includes("budget stop"))).toBe(true);
  });

  it("is a provider error when the interpreter never answered", async () => {
    const report = await runInterpretationLiveSuite({ runs: 1, cases: [cases[0]!] }, {
      capabilityClasses: classes, capabilityOfDossier, usdToSek: 10,
      runTurn: async () => outcome({
        decision: null,
        todayIntent: "fallback",
        warnings: [{ kind: "intent", reason: "TimeoutError" }],
      }),
    });
    expect(report.outcome).toBe("provider_error");
    expect(report.fallback.interpretation.rate).toBe(1);
    expect(report.timeouts.interpretation).toBe(1);
  });

  it.each(["interpretation", "today"] as const)("fails when the production chain threw on the %s side", async (failingSide) => {
    // A thrown run has an empty outcome, which alone would pass the no-hard and no-3D checks.
    const report = await runInterpretationLiveSuite({ runs: 1, cases: [cases[1]!] }, {
      capabilityClasses: classes, capabilityOfDossier, usdToSek: 10,
      runTurn: async (_case, side) => outcome({
        decision: side === "today" ? null : decision(),
        error: side === failingSide ? "TypeError" : null,
      }),
    });
    expect(Object.values(report.requirements).every(({ pass }) => pass)).toBe(true);
    expect(report.errors).toEqual([{ caseId: "mood", side: failingSide, run: 1, error: "TypeError" }]);
    expect(report.outcome).toBe("fail");
  });

  it("orders interpretation runs run-major before today's side", () => {
    expect(planInterpretationLiveUnits(cases.slice(0, 2), 2).map(({ caseId, side, run }) => `${side}:${caseId}#${run}`)).toEqual([
      "interpretation:shop#1", "interpretation:mood#1", "interpretation:shop#2", "interpretation:mood#2",
      "today:shop#1", "today:mood#1",
    ]);
  });

  it("rejects unknown case ids", async () => {
    await expect(runInterpretationLiveSuite({ caseIds: ["nope"] }, {
      capabilityClasses: classes, capabilityOfDossier, usdToSek: 10, runTurn: async () => outcome(),
    })).rejects.toThrow(/Unknown interpretation-live case/);
  });
});

describe("summarizeInterpretationLiveMetrics", () => {
  it("separates today's shadow timeouts (v2 and the separate starter) from today's own calls", () => {
    const metrics = summarizeInterpretationLiveMetrics(cases, [
      result("question", 1, outcome({ warnings: [
        { kind: "shadow", reason: "AbortError" }, { kind: "intent", reason: "TimeoutError" },
        { kind: "starter", reason: "TimeoutError" },
      ] }), "today"),
      result("question", 1, outcome({ warnings: [{ kind: "intent", reason: "TypeError" }] })),
    ], 10);
    expect(metrics.timeouts).toEqual({ interpretation: 0, today: 1, shadow: 1, starterShadow: 1 });
  });
});
