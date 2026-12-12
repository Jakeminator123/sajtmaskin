/**
 * Live-eval av tolkningen: `npm run eval -- --interpretation-live` (plan
 * docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord §7 nivå L).
 *
 * Betald och frivillig. Varje fall körs genom samma produktionsfunktioner som
 * byggrutterna, fram till kodgenereringen: första bygget `tryGenerateServerAutoBrief`
 * (och `tryGenerateCustomerIntent` när briefen inte gav någon tolkning),
 * uppföljning `tryGenerateCustomerIntent` med sajtens nuläge, sedan
 * `resolveOrchestrationBase`. Det är alltså inte riktiga byggen: ingen
 * kodgenerering, ingen databas, ingen preview, ingen verifierare.
 *
 * Två sidor per fall:
 * - `interpretation` (N körningar): `SAJTMASKIN_MATCH_CAPABILITY_DETECTION=interpretation`,
 *   tolkningen avgör (`base.interpretationDecision`). De hårda kraven räknas här.
 * - `today` (en körning): `shadow`, dagens väg (v1 + ord) avgör och skuggan
 *   loggar `[interpretation] diff`. Ger diffen mot i dag och dagens kostnad.
 *
 * Ett kampanjfall (`campaign`) går kampanjens väg vid första bygget: briefen
 * får serverns kontext och samma förfrågan som `campaign-first-build-phase.ts`
 * bygger (`campaign-brief-request.ts`), och tolkningen grundas i kundens
 * meddelande. Står fler matchningspunkter på `shadow` i processens miljö
 * samlas varje `[interpretation] diff` per punkt (`pointDiffs`).
 *
 * Kostnaden fångas i processen (`observeLlmUsage` och skuggans loggrad) och
 * prissätts med `calculateModelCost`. DB-nycklarna tas bort ur processen under
 * lanen, så `recordLlmUsage` aldrig skriver rader.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { CanonicalTopOutcome } from "./canonical";
import {
  INTERPRETATION_LIVE_CASES,
  interpretationLivePresentFiles,
  type InterpretationLiveCase,
} from "./interpretation-live-cases";

export type LiveSide = "interpretation" | "today";
/** `starter`: the separate starter call of a shadow brief (PR-7), not billed like `shadow`. */
export type LiveStep = "brief" | "interpretation" | "shadow" | "starter" | "other";

export const THREE_D_CAPABILITY_IDS: readonly string[] = ["visual-3d", "physics-3d", "spatial-canvas"];
export const MATCH_CAPABILITY_DETECTION_ENV = "SAJTMASKIN_MATCH_CAPABILITY_DETECTION";
export const DEFAULT_INTERPRETATION_LIVE_RUNS = 3;
export const DEFAULT_INTERPRETATION_LIVE_BUDGET_USD = 20;
/** Plan §7 L: ≥ 95 % recall on explicit orders and right `turn.kind` on questions. */
export const INTERPRETATION_LIVE_MIN_RATE = 0.95;

export interface LiveUsageEntry {
  step: LiveStep;
  model: string;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  durationMs: number | null;
  ok: boolean;
  costUsd: number | null;
}

export interface LiveWarning {
  kind: "brief" | "intent" | "shadow" | "starter";
  /** Error name only (`TimeoutError`, `AbortError`, …), never a message. */
  reason: string;
}

export interface LiveDecision {
  source: string;
  add: string[];
  modify: string[];
  keep: string[];
  remove: string[];
  vetoed: string[];
  providers: Record<string, string>;
  suggestions: string[];
  turn: { kind: string; forbidsChanges: boolean; addsUi: boolean; changesStarter: boolean; acceptsProposalId: string | null } | null;
  dataMode: string | null;
  dropped: string[];
}

export interface LiveShadowDiff {
  /** The match point the diff line names; `capabilityDetection` when absent. */
  point?: string;
  source: string | null;
  keywordOnly: string[];
  interpretationOnly: string[];
  agreed: string[];
  same: boolean;
  dropped: string[];
}

export interface LiveTurnOutcome {
  decision: LiveDecision | null;
  dossierRequestedCapabilities: string[];
  mutedCapabilities: string[];
  selectedDossierIds: string[];
  /** `<providerKey>:<status>` per integration contract. */
  integrationProviders: string[];
  /** `preGenerationContracts.contracts.dataMode` (PR-5 input). */
  contractDataMode: string | null;
  scaffoldId: string | null;
  variantId: string | null;
  /** `[orchestrate] capability_intent`: whether today's path had a grounded interpretation. */
  todayIntent: "llm" | "fallback" | null;
  /** `capabilityDetection`'s diff (the last one of the turn). */
  shadowDiff: LiveShadowDiff | null;
  /** Every `[interpretation] diff` line of the turn, all points, in order. */
  pointDiffs?: LiveShadowDiff[];
  usage: LiveUsageEntry[];
  warnings: LiveWarning[];
  wallMs: number;
  /** Error name when the turn itself threw. */
  error: string | null;
}

export interface LiveUnit {
  caseId: string;
  side: LiveSide;
  run: number;
}

export interface LiveUnitResult extends LiveUnit {
  outcome: LiveTurnOutcome;
}

export type LiveTurnRunner = (liveCase: InterpretationLiveCase, side: LiveSide) => Promise<LiveTurnOutcome>;

export interface InterpretationLiveDeps {
  runTurn: LiveTurnRunner;
  /** Ids per requirement class; defaults read the policy and the manifests. */
  capabilityClasses?: { hard: ReadonlySet<string>; explicitAsk: ReadonlySet<string> };
  /** Dossier id → capability (SITE NOW); defaults to the registry. */
  capabilityOfDossier?: (dossierId: string) => string | null;
  writeReport?: (report: InterpretationLiveReport) => Promise<string | null>;
  now?: () => Date;
}

export interface InterpretationLiveOptions {
  runs?: number;
  caseIds?: string[] | null;
  budgetUsd?: number;
  concurrency?: number;
  print?: (line: string) => void;
  cases?: readonly InterpretationLiveCase[];
}

// --------------------------------------------------------------------------- //
// Scoring (pure)
// --------------------------------------------------------------------------- //

export interface LiveCaseFailure {
  run: number;
  check: "forbidden" | "modify" | "keep" | "remove" | "provider" | "forbidsChanges" | "dataModeNull" | "noAdd" |
    "explicit" | "turnKind" | "hardWithoutAsk" | "threeD";
  ids: string[];
}

export interface LiveRequirements {
  hardIntegrationWithoutGroundedAsk: { count: number; pass: boolean };
  threeDOnMoodOrSubject: { count: number; pass: boolean };
  explicitRecall: { hits: number; expected: number; rate: number | null; pass: boolean };
  questionTurnAccuracy: { hits: number; expected: number; rate: number | null; pass: boolean };
}

export interface LiveScores {
  requirements: LiveRequirements;
  /** requiresExplicitAsk ids (3D excluded) selected without an order; not a gate. */
  explicitAskWithoutOrder: number;
  failuresByCase: Record<string, LiveCaseFailure[]>;
  fallback: Record<LiveSide, { runs: number; fallbacks: number; rate: number | null }>;
}

function union(...lists: (readonly string[] | undefined)[]): Set<string> {
  return new Set(lists.flatMap((list) => list ?? []));
}

function rate(hits: number, expected: number): number | null {
  return expected > 0 ? hits / expected : null;
}

export function isFallbackOutcome(outcome: LiveTurnOutcome, side: LiveSide): boolean {
  if (side === "today") return outcome.todayIntent !== "llm";
  return !outcome.decision || outcome.decision.source === "fallback";
}

export function scoreInterpretationLive(input: {
  cases: readonly InterpretationLiveCase[];
  results: readonly LiveUnitResult[];
  capabilityClasses: { hard: ReadonlySet<string>; explicitAsk: ReadonlySet<string> };
  capabilityOfDossier: (dossierId: string) => string | null;
}): LiveScores {
  const byId = new Map(input.cases.map((row) => [row.id, row]));
  let hardCount = 0;
  let threeDCount = 0;
  let explicitHits = 0;
  let explicitExpected = 0;
  let turnHits = 0;
  let turnExpected = 0;
  let explicitAskWithoutOrder = 0;
  const failuresByCase: Record<string, LiveCaseFailure[]> = {};
  const fallback: LiveScores["fallback"] = {
    interpretation: { runs: 0, fallbacks: 0, rate: null },
    today: { runs: 0, fallbacks: 0, rate: null },
  };

  for (const result of input.results) {
    const tally = fallback[result.side];
    tally.runs += 1;
    if (isFallbackOutcome(result.outcome, result.side)) tally.fallbacks += 1;
    if (result.side !== "interpretation") continue;
    const liveCase = byId.get(result.caseId);
    if (!liveCase) continue;
    const { expect: wanted } = liveCase;
    const decision = result.outcome.decision;
    const fail = (check: LiveCaseFailure["check"], ids: string[]) => {
      (failuresByCase[liveCase.id] ??= []).push({ run: result.run, check, ids: [...ids].sort() });
    };
    const decided = union(decision?.add, decision?.modify);
    const selected = union(decision?.add, decision?.modify, decision?.keep);
    const requested = union(result.outcome.dossierRequestedCapabilities, result.outcome.mutedCapabilities);
    const present = (liveCase.presentDossiers ?? []).flatMap((id) => input.capabilityOfDossier(id) ?? []);
    const covered = union(wanted.explicit, wanted.modify, wanted.keep, wanted.allowed, present);
    const reached = new Set([...decided, ...requested]);

    const hardViolations = [...reached].filter((id) => input.capabilityClasses.hard.has(id) && !covered.has(id));
    if (hardViolations.length) {
      hardCount += 1;
      fail("hardWithoutAsk", hardViolations);
    }
    explicitAskWithoutOrder += [...decided].filter((id) =>
      input.capabilityClasses.explicitAsk.has(id) && !covered.has(id)).length;

    if (wanted.no3d) {
      const threeD = [...reached].filter((id) => THREE_D_CAPABILITY_IDS.includes(id));
      if (threeD.length) {
        threeDCount += 1;
        fail("threeD", threeD);
      }
    }

    const missing = (wanted.explicit ?? []).filter((id) => !selected.has(id));
    explicitExpected += wanted.explicit?.length ?? 0;
    explicitHits += (wanted.explicit?.length ?? 0) - missing.length;
    if (missing.length) fail("explicit", missing);

    if (wanted.turnKinds) {
      turnExpected += 1;
      if (decision?.turn && wanted.turnKinds.includes(decision.turn.kind as never)) turnHits += 1;
      else fail("turnKind", decision?.turn ? [decision.turn.kind] : ["none"]);
    }

    const forbidden = (wanted.forbidden ?? []).filter((id) => reached.has(id));
    if (forbidden.length) fail("forbidden", forbidden);
    const notModified = (wanted.modify ?? []).filter((id) => !decision?.modify.includes(id));
    if (notModified.length) fail("modify", notModified);
    const notKept = (wanted.keep ?? []).filter((id) =>
      decision?.add.includes(id) || !(decision?.keep.includes(id) || decision?.modify.includes(id)));
    if (notKept.length) fail("keep", notKept);
    const notRemoved = (wanted.remove ?? []).filter((id) => !decision?.remove.includes(id));
    if (notRemoved.length) fail("remove", notRemoved);
    const wrongProvider = Object.entries(wanted.provider ?? {})
      .filter(([capability, dossierId]) => decision?.providers[capability] !== dossierId)
      .map(([capability]) => capability);
    if (wrongProvider.length) fail("provider", wrongProvider);
    if (wanted.forbidsChanges && decision?.turn?.forbidsChanges !== true) fail("forbidsChanges", []);
    if (wanted.dataModeNull && decision?.dataMode != null) fail("dataModeNull", [decision.dataMode]);
    if (wanted.noAdd && decided.size > 0) fail("noAdd", [...decided]);
  }

  for (const side of ["interpretation", "today"] as const) {
    fallback[side].rate = rate(fallback[side].fallbacks, fallback[side].runs);
  }
  const explicitRate = rate(explicitHits, explicitExpected);
  const turnRate = rate(turnHits, turnExpected);
  return {
    requirements: {
      hardIntegrationWithoutGroundedAsk: { count: hardCount, pass: hardCount === 0 },
      threeDOnMoodOrSubject: { count: threeDCount, pass: threeDCount === 0 },
      explicitRecall: {
        hits: explicitHits, expected: explicitExpected, rate: explicitRate,
        pass: explicitRate === null || explicitRate >= INTERPRETATION_LIVE_MIN_RATE,
      },
      questionTurnAccuracy: {
        hits: turnHits, expected: turnExpected, rate: turnRate,
        pass: turnRate === null || turnRate >= INTERPRETATION_LIVE_MIN_RATE,
      },
    },
    explicitAskWithoutOrder,
    failuresByCase,
    fallback,
  };
}

// --------------------------------------------------------------------------- //
// Metrics (pure)
// --------------------------------------------------------------------------- //

function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index]!;
}

function latency(values: readonly number[]) {
  return { n: values.length, p50: percentile(values, 0.5), p95: percentile(values, 0.95) };
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function unitCostUsd(outcome: LiveTurnOutcome, { includeShadow = true } = {}): number {
  return sum(outcome.usage
    .filter(({ step }) => includeShadow || (step !== "shadow" && step !== "starter"))
    .map(({ costUsd }) => costUsd ?? 0));
}

const isTimeout = ({ reason }: LiveWarning) => /timeout|abort/i.test(reason);

export function summarizeInterpretationLiveMetrics(
  cases: readonly InterpretationLiveCase[],
  results: readonly LiveUnitResult[],
  usdToSek: number,
) {
  const modeOf = new Map(cases.map((row) => [row.id, row.mode]));
  const pick = (side: LiveSide, mode?: "init" | "followUp") =>
    results.filter((result) => result.side === side && (!mode || modeOf.get(result.caseId) === mode));
  const callDurations = (side: LiveSide, steps: LiveStep[]) => pick(side).flatMap(({ outcome }) =>
    outcome.usage.filter(({ step, durationMs }) => steps.includes(step) && durationMs !== null)
      .map(({ durationMs }) => durationMs!));
  const average = (values: number[]) => values.length ? round(sum(values) / values.length) : null;
  const perRun = (side: LiveSide, mode: "init" | "followUp", includeShadow: boolean) =>
    average(pick(side, mode).map(({ outcome }) => unitCostUsd(outcome, { includeShadow })));
  const byStep: Record<LiveStep, number> = { brief: 0, interpretation: 0, shadow: 0, starter: 0, other: 0 };
  for (const { outcome } of results) {
    for (const { step, costUsd } of outcome.usage) byStep[step] += costUsd ?? 0;
  }
  const total = sum(results.map(({ outcome }) => unitCostUsd(outcome)));
  const interpretationInit = perRun("interpretation", "init", true);
  const interpretationFollowUp = perRun("interpretation", "followUp", true);
  // Today's build pays for v1 only; the shadow call is our measurement.
  const todayInit = perRun("today", "init", false);
  const todayFollowUp = perRun("today", "followUp", false);
  const delta = (a: number | null, b: number | null) => a !== null && b !== null ? round(a - b) : null;
  const interpretationCall = latency(callDurations("interpretation", ["brief", "interpretation"]));
  const todayCall = latency(callDurations("today", ["brief", "interpretation"]));
  return {
    timeouts: {
      interpretation: sum(pick("interpretation").map(({ outcome }) => outcome.warnings.filter(isTimeout).length)),
      today: sum(pick("today").map(({ outcome }) => outcome.warnings
        .filter((warning) => warning.kind !== "shadow" && warning.kind !== "starter" && isTimeout(warning)).length)),
      shadow: sum(pick("today").map(({ outcome }) => outcome.warnings.filter((warning) => warning.kind === "shadow" && isTimeout(warning)).length)),
      starterShadow: sum(pick("today").map(({ outcome }) => outcome.warnings.filter((warning) => warning.kind === "starter" && isTimeout(warning)).length)),
    },
    errors: results.filter(({ outcome }) => outcome.error).map(({ caseId, side, run, outcome }) => ({ caseId, side, run, error: outcome.error })),
    latencyMs: {
      interpretationCall,
      todayCall,
      shadowCall: latency(callDurations("today", ["shadow"])),
      p50Delta: interpretationCall.p50 !== null && todayCall.p50 !== null ? interpretationCall.p50 - todayCall.p50 : null,
      wallInterpretation: latency(pick("interpretation").map(({ outcome }) => outcome.wallMs)),
      wallToday: latency(pick("today").map(({ outcome }) => outcome.wallMs)),
    },
    costUsd: {
      total: round(total),
      totalSek: round(total * usdToSek, 2),
      byStep: Object.fromEntries(Object.entries(byStep).map(([step, value]) => [step, round(value)])),
      bySide: { interpretation: round(sum(pick("interpretation").map(({ outcome }) => unitCostUsd(outcome)))),
        today: round(sum(pick("today").map(({ outcome }) => unitCostUsd(outcome)))) },
      perRun: { interpretationInit, interpretationFollowUp, todayInit, todayFollowUp },
      deltaPerBuild: { init: delta(interpretationInit, todayInit), followUp: delta(interpretationFollowUp, todayFollowUp) },
      unpricedCalls: results.flatMap(({ outcome }) => outcome.usage).filter(({ costUsd }) => costUsd === null).length,
    },
  };
}

function caseReport(
  liveCase: InterpretationLiveCase,
  results: readonly LiveUnitResult[],
  failures: LiveCaseFailure[],
) {
  const runs = results.filter((result) => result.caseId === liveCase.id && result.side === "interpretation")
    .sort((a, b) => a.run - b.run);
  const today = results.find((result) => result.caseId === liveCase.id && result.side === "today");
  const reached = (outcome: LiveTurnOutcome | undefined) =>
    outcome ? union(outcome.dossierRequestedCapabilities, outcome.mutedCapabilities) : null;
  const todayReached = reached(today?.outcome);
  const firstReached = reached(runs[0]?.outcome);
  const unit = ({ run, outcome }: LiveUnitResult) => ({
    run,
    decision: outcome.decision,
    dossierRequestedCapabilities: outcome.dossierRequestedCapabilities,
    mutedCapabilities: outcome.mutedCapabilities,
    selectedDossierIds: outcome.selectedDossierIds,
    integrationProviders: outcome.integrationProviders,
    contractDataMode: outcome.contractDataMode,
    scaffoldId: outcome.scaffoldId,
    variantId: outcome.variantId,
    costUsd: round(unitCostUsd(outcome)),
    wallMs: outcome.wallMs,
    warnings: outcome.warnings,
    error: outcome.error,
  });
  return {
    id: liveCase.id,
    plan: liveCase.plan ?? null,
    mode: liveCase.mode,
    presentDossiers: liveCase.presentDossiers ?? [],
    failures,
    runs: runs.map(unit),
    today: today ? {
      ...unit(today), todayIntent: today.outcome.todayIntent, shadowDiff: today.outcome.shadowDiff,
      pointDiffs: today.outcome.pointDiffs ?? [],
    } : null,
    endToEndDiff: todayReached && firstReached ? {
      todayOnly: [...todayReached].filter((id) => !firstReached.has(id)).sort(),
      interpretationOnly: [...firstReached].filter((id) => !todayReached.has(id)).sort(),
    } : null,
  };
}

export interface InterpretationLiveReport {
  timestamp: string;
  outcome: CanonicalTopOutcome;
  aborted: "budget" | null;
  note: string;
  runs: number;
  concurrency: number;
  budgetUsd: number;
  caseCount: number;
  unitsPlanned: number;
  unitsCompleted: number;
  requirements: LiveRequirements;
  explicitAskWithoutOrder: number;
  fallback: LiveScores["fallback"];
  timeouts: ReturnType<typeof summarizeInterpretationLiveMetrics>["timeouts"];
  errors: ReturnType<typeof summarizeInterpretationLiveMetrics>["errors"];
  latencyMs: ReturnType<typeof summarizeInterpretationLiveMetrics>["latencyMs"];
  costUsd: ReturnType<typeof summarizeInterpretationLiveMetrics>["costUsd"];
  cases: ReturnType<typeof caseReport>[];
  reportPath: string | null;
}

/**
 * A run whose production chain threw has an empty outcome, which would
 * otherwise pass every "selects nothing" check; any caught error fails.
 */
export function resolveInterpretationLiveOutcome(
  scores: LiveScores,
  aborted: "budget" | null,
  errorCount = 0,
): CanonicalTopOutcome {
  const tally = scores.fallback.interpretation;
  if (tally.runs > 0 && tally.fallbacks === tally.runs) return "provider_error";
  if (aborted || errorCount > 0) return "fail";
  return Object.values(scores.requirements).every(({ pass }) => pass) ? "pass" : "fail";
}

// --------------------------------------------------------------------------- //
// Orchestration (budget, phases, pool)
// --------------------------------------------------------------------------- //

/** Interpretation runs first (run-major, so an early stop still covers every case), then today's side. */
export function planInterpretationLiveUnits(cases: readonly InterpretationLiveCase[], runs: number): LiveUnit[] {
  const units: LiveUnit[] = [];
  for (let run = 1; run <= runs; run += 1) {
    for (const { id } of cases) units.push({ caseId: id, side: "interpretation", run });
  }
  for (const { id } of cases) units.push({ caseId: id, side: "today", run: 1 });
  return units;
}

function selectCases(all: readonly InterpretationLiveCase[], ids: string[] | null | undefined) {
  if (!ids?.length) return [...all];
  const missing = ids.filter((id) => !all.some((row) => row.id === id));
  if (missing.length) {
    throw new Error(`Unknown interpretation-live case id(s): ${missing.join(", ")}. Available: ${all.map(({ id }) => id).join(", ")}`);
  }
  return all.filter((row) => ids.includes(row.id));
}

async function withMatchMode<T>(mode: "interpretation" | "shadow", fn: () => Promise<T>): Promise<T> {
  const previous = process.env[MATCH_CAPABILITY_DETECTION_ENV];
  process.env[MATCH_CAPABILITY_DETECTION_ENV] = mode;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env[MATCH_CAPABILITY_DETECTION_ENV];
    else process.env[MATCH_CAPABILITY_DETECTION_ENV] = previous;
  }
}

export async function runInterpretationLiveSuite(
  options: InterpretationLiveOptions,
  deps: InterpretationLiveDeps & {
    capabilityClasses: { hard: ReadonlySet<string>; explicitAsk: ReadonlySet<string> };
    capabilityOfDossier: (dossierId: string) => string | null;
    usdToSek: number;
  },
): Promise<InterpretationLiveReport> {
  const print = options.print ?? (() => undefined);
  const runs = Math.max(1, Math.trunc(options.runs ?? DEFAULT_INTERPRETATION_LIVE_RUNS));
  const budgetUsd = options.budgetUsd ?? DEFAULT_INTERPRETATION_LIVE_BUDGET_USD;
  const concurrency = Math.max(1, Math.min(8, Math.trunc(options.concurrency ?? 1)));
  const cases = selectCases(options.cases ?? INTERPRETATION_LIVE_CASES, options.caseIds);
  const caseById = new Map(cases.map((row) => [row.id, row]));
  const units = planInterpretationLiveUnits(cases, runs);
  const results: LiveUnitResult[] = [];
  let spent = 0;
  let reserved = 0;
  let aborted: "budget" | null = null;
  let projectionPrinted = false;

  const kindOf = (unit: LiveUnit) => `${unit.side}:${caseById.get(unit.caseId)?.mode}`;
  const estimate = (unit: LiveUnit): number => {
    const same = results.filter((result) => kindOf(result) === kindOf(unit));
    const pool = same.length ? same : results;
    return pool.length ? sum(pool.map(({ outcome }) => unitCostUsd(outcome))) / pool.length : 0;
  };

  const runPhase = async (phaseUnits: LiveUnit[]) => {
    let next = 0;
    const worker = async () => {
      while (!aborted && next < phaseUnits.length) {
        const unit = phaseUnits[next++]!;
        const expected = estimate(unit);
        if (spent + reserved + expected > budgetUsd) {
          aborted = "budget";
          print(`[interpretation-live] budget stop before ${unit.side}/${unit.caseId}#${unit.run}: spent $${spent.toFixed(3)}, next ≈ $${expected.toFixed(3)}, budget $${budgetUsd}`);
          return;
        }
        reserved += expected;
        const outcome = await deps.runTurn(caseById.get(unit.caseId)!, unit.side);
        reserved -= expected;
        spent += unitCostUsd(outcome);
        results.push({ ...unit, outcome });
        print(`[interpretation-live] ${unit.side} ${unit.caseId}#${unit.run} ${outcome.decision?.source ?? outcome.todayIntent ?? "none"} $${unitCostUsd(outcome).toFixed(4)} ${outcome.wallMs} ms${outcome.error ? ` error=${outcome.error}` : ""}`);
        if (!projectionPrinted && results.length >= 3) {
          projectionPrinted = true;
          const remaining = units.filter((candidate) =>
            !results.some((done) => done.caseId === candidate.caseId && done.side === candidate.side && done.run === candidate.run));
          const projected = spent + sum(remaining.map(estimate));
          print(`[interpretation-live] after ${results.length} runs: spent $${spent.toFixed(3)} (${(spent * deps.usdToSek).toFixed(2)} kr); projected suite $${projected.toFixed(2)} (${(projected * deps.usdToSek).toFixed(0)} kr) for ${units.length} runs; budget $${budgetUsd}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, phaseUnits.length) }, worker));
  };

  await withMatchMode("interpretation", () => runPhase(units.filter(({ side }) => side === "interpretation")));
  if (!aborted) await withMatchMode("shadow", () => runPhase(units.filter(({ side }) => side === "today")));

  const scores = scoreInterpretationLive({
    cases, results, capabilityClasses: deps.capabilityClasses, capabilityOfDossier: deps.capabilityOfDossier,
  });
  const metrics = summarizeInterpretationLiveMetrics(cases, results, deps.usdToSek);
  const report: InterpretationLiveReport = {
    timestamp: (deps.now?.() ?? new Date()).toISOString(),
    outcome: resolveInterpretationLiveOutcome(scores, aborted, metrics.errors.length),
    aborted,
    note: "Not real builds: the production interpretation and orchestration functions up to code generation, without database, codegen, preview or verifier.",
    runs,
    concurrency,
    budgetUsd,
    caseCount: cases.length,
    unitsPlanned: units.length,
    unitsCompleted: results.length,
    requirements: scores.requirements,
    explicitAskWithoutOrder: scores.explicitAskWithoutOrder,
    fallback: scores.fallback,
    ...metrics,
    cases: cases.map((row) => caseReport(row, results, scores.failuresByCase[row.id] ?? [])),
    reportPath: null,
  };
  report.reportPath = (await deps.writeReport?.(report)) ?? null;
  return report;
}

export function formatInterpretationLiveSummary(report: InterpretationLiveReport): string {
  const { requirements: r } = report;
  const pct = (value: number | null) => value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
  const failing = report.cases.filter(({ failures }) => failures.length > 0)
    .map(({ id, failures }) => `  ${id}: ${failures.map(({ run, check, ids }) => `#${run} ${check}${ids.length ? `(${ids.join(",")})` : ""}`).join("; ")}`);
  return [
    `[interpretation-live] ${report.outcome.toUpperCase()}${report.aborted ? ` (aborted: ${report.aborted})` : ""} — ${report.unitsCompleted}/${report.unitsPlanned} runs, ${report.caseCount} cases × ${report.runs}`,
    `  hard integrations without grounded ask: ${r.hardIntegrationWithoutGroundedAsk.count} (${r.hardIntegrationWithoutGroundedAsk.pass ? "ok" : "FAIL"})`,
    `  3D on mood/subject words: ${r.threeDOnMoodOrSubject.count} (${r.threeDOnMoodOrSubject.pass ? "ok" : "FAIL"})`,
    `  explicit recall: ${r.explicitRecall.hits}/${r.explicitRecall.expected} = ${pct(r.explicitRecall.rate)} (${r.explicitRecall.pass ? "ok" : "FAIL"})`,
    `  question turn.kind: ${r.questionTurnAccuracy.hits}/${r.questionTurnAccuracy.expected} = ${pct(r.questionTurnAccuracy.rate)} (${r.questionTurnAccuracy.pass ? "ok" : "FAIL"})`,
    `  fallback: interpretation ${pct(report.fallback.interpretation.rate)}, today ${pct(report.fallback.today.rate)}; timeouts interpretation ${report.timeouts.interpretation}, today ${report.timeouts.today}, shadow ${report.timeouts.shadow}`,
    `  latency p50/p95 ms: interpretation ${report.latencyMs.interpretationCall.p50}/${report.latencyMs.interpretationCall.p95}, today ${report.latencyMs.todayCall.p50}/${report.latencyMs.todayCall.p95}, shadow ${report.latencyMs.shadowCall.p50}/${report.latencyMs.shadowCall.p95}`,
    `  cost: $${report.costUsd.total} (${report.costUsd.totalSek} kr); per build delta init ${report.costUsd.deltaPerBuild.init ?? "n/a"}, follow-up ${report.costUsd.deltaPerBuild.followUp ?? "n/a"} USD`,
    ...(failing.length ? ["  case failures:", ...failing] : []),
    ...(report.reportPath ? [`  report: ${report.reportPath}`] : []),
  ].join("\n");
}

// --------------------------------------------------------------------------- //
// Real dependencies (paid)
// --------------------------------------------------------------------------- //

interface TurnCapture {
  records: import("@/lib/db/services/llm-usage").CreateLlmUsageRecord[];
  shadowUsage: Record<string, unknown>[];
  warnings: LiveWarning[];
  shadowDiff: LiveShadowDiff | null;
  pointDiffs: LiveShadowDiff[];
  todayIntent: "llm" | "fallback" | null;
}

const ERROR_NAME = /^[A-Za-z_]{1,40}$/;

function warningReason(value: unknown, { message = false } = {}): string {
  if (message) return /timeout|abort/i.test(String(value)) ? "TimeoutError" : "error";
  return typeof value === "string" && ERROR_NAME.test(value) ? value : "error";
}

function idList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function readShadowDiff(payload: unknown): LiveShadowDiff | null {
  if (!payload || typeof payload !== "object") return null;
  const value = payload as Record<string, unknown>;
  return {
    point: typeof value.point === "string" ? value.point : "capabilityDetection",
    source: typeof value.source === "string" ? value.source : null,
    keywordOnly: idList(value.keywordOnly),
    interpretationOnly: idList(value.interpretationOnly),
    agreed: idList(value.agreed),
    same: value.same === true,
    dropped: idList(value.dropped),
  };
}

/** Patch console for the lane: capture the lines we measure, mute turn noise. */
function patchConsoleForCapture(storage: AsyncLocalStorage<TurnCapture>, verbose: boolean): () => void {
  // eslint-disable-next-line no-console -- the lane mutes turn noise and restores these methods afterwards
  const original = { info: console.info, warn: console.warn, log: console.log, debug: console.debug };
  const capture = (level: "info" | "warn", args: unknown[]) => {
    const store = storage.getStore();
    if (!store) return false;
    const [label, payload] = args;
    if (level === "info") {
      if (label === "[interpretation] diff") {
        const diff = readShadowDiff(payload);
        if (diff) store.pointDiffs.push(diff);
        if (diff?.point === "capabilityDetection") store.shadowDiff = diff;
      }
      else if (label === "[customer-intent] shadow usage (not billed)" && payload && typeof payload === "object") {
        store.shadowUsage.push(payload as Record<string, unknown>);
      } else if (label === "[brief-starter] shadow usage (not billed)" && payload && typeof payload === "object") {
        store.shadowUsage.push({ ...payload as Record<string, unknown>, step: "starter" });
      } else if (label === "[orchestrate] capability_intent" && payload && typeof payload === "object") {
        const intent = (payload as { intent?: unknown }).intent;
        store.todayIntent = intent === "llm" || intent === "fallback" ? intent : null;
      }
    } else if (label === "[customer-intent] Interpretation unavailable:") {
      store.warnings.push({ kind: "intent", reason: warningReason(payload) });
    } else if (label === "[customer-intent] Shadow interpretation unavailable:") {
      store.warnings.push({ kind: "shadow", reason: warningReason(payload) });
    } else if (label === "[brief-starter] Separate starter unavailable:" || label === "[interpretation] starter shadow skipped:") {
      store.warnings.push({ kind: "starter", reason: warningReason(payload) });
    } else if (label === "[server-auto-brief] Generation failed:") {
      store.warnings.push({ kind: "brief", reason: warningReason(payload, { message: true }) });
    }
    return true;
  };
  console.info = (...args: unknown[]) => {
    if (!capture("info", args) || verbose) original.info.apply(console, args);
  };
  console.warn = (...args: unknown[]) => {
    if (!capture("warn", args) || verbose) original.warn.apply(console, args);
  };
  // eslint-disable-next-line no-console -- see `original` above
  console.log = (...args: unknown[]) => {
    if (!storage.getStore() || verbose) original.log.apply(console, args);
  };
  // eslint-disable-next-line no-console -- see `original` above
  console.debug = (...args: unknown[]) => {
    if (!storage.getStore() || verbose) original.debug.apply(console, args);
  };
  return () => Object.assign(console, original);
}

/**
 * Shadow calls are counted from their log line (steps `shadow` and `starter`);
 * their own-cost row (phase `shadow`, F30) would count the same call twice.
 */
export function countsAsLaneUsageRecord(record: { phase: string }): boolean {
  return record.phase !== "shadow";
}

function stepForRecord(record: { phase: string; workload: string | null }): LiveStep {
  const workload = (record.workload ?? "").toLowerCase();
  if (workload.includes("brief")) return "brief";
  if (workload.includes("intent") || workload.includes("interpretation")) return "interpretation";
  return record.phase === "brief" ? "brief" : "other";
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readDecision(value: unknown): LiveDecision | null {
  if (!value || typeof value !== "object") return null;
  const decision = value as Record<string, unknown>;
  const turn = decision.turn && typeof decision.turn === "object" ? decision.turn as Record<string, unknown> : null;
  return {
    source: typeof decision.source === "string" ? decision.source : "unknown",
    add: idList(decision.add),
    modify: idList(decision.modify),
    keep: idList(decision.keep),
    remove: idList(decision.remove),
    vetoed: idList(decision.vetoed),
    providers: decision.providers && typeof decision.providers === "object"
      ? Object.fromEntries(Object.entries(decision.providers as Record<string, unknown>)
          .filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : {},
    suggestions: idList(decision.suggestions),
    turn: turn ? {
      kind: typeof turn.kind === "string" ? turn.kind : "unknown",
      forbidsChanges: turn.forbidsChanges === true,
      addsUi: turn.addsUi === true,
      changesStarter: turn.changesStarter === true,
      acceptsProposalId: typeof turn.acceptsProposalId === "string" ? turn.acceptsProposalId : null,
    } : null,
    dataMode: typeof decision.dataMode === "string" ? decision.dataMode : null,
    dropped: idList(decision.dropped),
  };
}

/** The production call chain, as the routes run it, with in-process capture. */
export async function createRealInterpretationTurnRunner(
  { verbose = false }: { verbose?: boolean } = {},
): Promise<{ runTurn: LiveTurnRunner; dispose: () => void }> {
  const [
    { tryGenerateServerAutoBrief, tryGenerateCustomerIntent },
    { readCustomerIntentForPrompt },
    { createServerAutoBriefSignal },
    { resolveOrchestrationBase },
    { observeLlmUsage },
    { calculateModelCost },
    { detectFollowUpCapabilities },
    { mergeDossierIdCapabilities },
    { getDossierById },
    { prepareCampaignBriefRequest },
    { buildCampaignFirstBuildContext },
    { parseChatRequestMeta },
  ] = await Promise.all([
    import("@/lib/builder/site-brief-generation"),
    import("@/lib/builder/customer-intent"),
    import("@/lib/builder/server-auto-brief-policy"),
    import("../orchestrate"),
    import("@/lib/observability/llm-usage"),
    import("@/lib/billing/model-cost"),
    import("@/lib/builder/follow-up-capability-detection"),
    import("@/lib/builder/dossier-id-request"),
    import("../dossiers"),
    import("@/lib/api/engine/chats/chat-message-stream/campaign-brief-request"),
    import("@/lib/kostnadsfri/campaign-first-build"),
    import("@/lib/api/engine/chats/parse-chat-request-meta"),
  ]);
  const storage = new AsyncLocalStorage<TurnCapture>();
  const stopObserving = observeLlmUsage((record) => {
    if (countsAsLaneUsageRecord(record)) storage.getStore()?.records.push(record);
  });
  const restoreConsole = patchConsoleForCapture(storage, verbose);
  const price = (model: string, usage: { inputTokens: number | null; cachedInputTokens: number | null; outputTokens: number | null; cacheWriteTokens?: number | null }) =>
    calculateModelCost(model, { cacheWriteTokens: null, ...usage })?.costUsd ?? null;

  const runTurn: LiveTurnRunner = (liveCase, side) => {
    const capture: TurnCapture = {
      records: [], shadowUsage: [], warnings: [], shadowDiff: null, pointDiffs: [], todayIntent: null,
    };
    return storage.run(capture, async () => {
      const startedAt = Date.now();
      const prompt = liveCase.prompt;
      const followUp = liveCase.mode === "followUp";
      const presentFiles = followUp
        ? liveCase.presentFiles ?? interpretationLivePresentFiles(liveCase.presentDossiers)
        : undefined;
      let candidate: { value: unknown; source: "brief" | "intent" } | undefined;
      const onInterpretation = (value: unknown) => {
        candidate = { value, source: "intent" };
      };
      let error: string | null = null;
      let orchestrationPrompt = prompt;
      let base: Awaited<ReturnType<typeof resolveOrchestrationBase>> | null = null;
      try {
        let brief: Record<string, unknown> | null = null;
        let customerIntent: Awaited<ReturnType<typeof tryGenerateCustomerIntent>> = null;
        // The campaign's first build: the brief reads the server's context too,
        // the interpretation stays grounded in the customer's message.
        const campaign = !followUp && liveCase.campaign ? prepareCampaignBriefRequest({
          message: prompt,
          context: buildCampaignFirstBuildContext(liveCase.campaign),
          style: liveCase.campaign.style,
          parsedMeta: parseChatRequestMeta({ buildIntent: "website" }),
        }).request : null;
        orchestrationPrompt = campaign?.prompt ?? prompt;
        if (!followUp) {
          const generated = await tryGenerateServerAutoBrief({
            ...(campaign ?? { prompt, originalCustomerPrompt: prompt, allowExpansion: true }),
            imageGenerations: false,
            signal: createServerAutoBriefSignal(),
            ...(liveCase.auditContext && { auditContext: liveCase.auditContext }),
          });
          brief = generated?.brief ?? null;
          if (side === "interpretation" && generated?.interpretationCandidate !== undefined) {
            candidate = { value: generated.interpretationCandidate, source: "brief" };
          }
          customerIntent = readCustomerIntentForPrompt(brief?.customerIntent, prompt);
          // The route skips the customer interpretation for an audit payload.
          const needsIntent = !liveCase.auditContext &&
            (side === "interpretation" ? candidate === undefined : customerIntent === null);
          if (needsIntent) {
            customerIntent = await tryGenerateCustomerIntent({ originalCustomerPrompt: prompt, onInterpretation }) ?? customerIntent;
          }
        } else {
          customerIntent = await tryGenerateCustomerIntent({
            originalCustomerPrompt: prompt, previousFilePaths: presentFiles, onInterpretation,
          });
        }
        const detection = mergeDossierIdCapabilities(
          detectFollowUpCapabilities(prompt, { mode: followUp ? "followUp" : "init" }),
          prompt,
          (id) => getDossierById(id)?.capability ?? null,
        );
        base = await resolveOrchestrationBase({
          prompt: orchestrationPrompt, rawPrompt: orchestrationPrompt, originalCustomerPrompt: prompt,
          buildIntent: "website", scaffoldMode: "auto", embeddingScaffoldMatch: false,
          generationMode: followUp ? "followUp" : "init",
          brief, customerIntent,
          ...(candidate && { interpretationCandidate: candidate }),
          requestedDossierCapabilities: detection.capabilityIds,
          requestedCapabilityTiers: detection.tierByCapability,
          ...(followUp && presentFiles && {
            previousFilePaths: presentFiles, previousFilesCount: presentFiles.length,
            persistedScaffoldId: liveCase.persistedScaffoldId ?? "landing-page",
          }),
        }, { includeRemoteUiRecipes: false });
      } catch (caught) {
        error = caught instanceof Error && ERROR_NAME.test(caught.name) ? caught.name : "error";
      }
      const usage: LiveUsageEntry[] = [
        ...capture.records.map((record) => {
          const model = record.provider ? `${record.provider}/${record.model}` : record.model;
          const tokens = {
            inputTokens: record.inputTokens ?? null,
            cachedInputTokens: record.cachedInputTokens ?? null,
            outputTokens: record.outputTokens ?? null,
            cacheWriteTokens: record.cacheWriteTokens ?? null,
          };
          return {
            step: stepForRecord({ phase: record.phase, workload: record.workload ?? null }), model,
            inputTokens: tokens.inputTokens, cachedInputTokens: tokens.cachedInputTokens,
            outputTokens: tokens.outputTokens, reasoningTokens: record.reasoningTokens ?? null,
            durationMs: record.durationMs ?? null, ok: record.ok !== false,
            // The budget follows the tier OpenAI served the call on, when the response said.
            costUsd: typeof record.meta?.tierCostMicroUsd === "number"
              ? record.meta.tierCostMicroUsd / 1_000_000
              : price(model, tokens),
          };
        }),
        ...capture.shadowUsage.map((line) => {
          const model = typeof line.model === "string" ? line.model : "unknown";
          const inputTokens = numberOrNull(line.inputTokens);
          const outputTokens = numberOrNull(line.outputTokens);
          return {
            step: line.step === "starter" ? "starter" as const : "shadow" as const,
            model, inputTokens, cachedInputTokens: null, outputTokens,
            reasoningTokens: numberOrNull(line.reasoningTokens), durationMs: numberOrNull(line.durationMs), ok: true,
            costUsd: price(model, { inputTokens, cachedInputTokens: null, outputTokens }),
          };
        }),
      ];
      return {
        decision: readDecision((base as { interpretationDecision?: unknown } | null)?.interpretationDecision),
        dossierRequestedCapabilities: [...(base?.dossierRequestedCapabilities ?? [])].sort(),
        mutedCapabilities: [...(base?.mutedCapabilities ?? [])].sort(),
        selectedDossierIds: (base?.dossierSelection?.selected ?? []).map(({ entry }) => entry.id).sort(),
        integrationProviders: (base?.preGenerationContracts.contracts.integrations ?? [])
          .map(({ providerKey, status }) => `${providerKey ?? "unresolved"}:${status}`).sort(),
        contractDataMode: base?.preGenerationContracts.contracts.dataMode ?? null,
        scaffoldId: base?.resolvedScaffold?.id ?? null,
        variantId: base?.scaffoldVariantId ?? null,
        todayIntent: capture.todayIntent,
        shadowDiff: capture.shadowDiff,
        pointDiffs: capture.pointDiffs,
        usage,
        warnings: capture.warnings,
        wallMs: Date.now() - startedAt,
        error,
      };
    });
  };
  return { runTurn, dispose: () => { stopObserving(); restoreConsole(); } };
}

/** Hard integrations (hard dossier class, plus the semantic shop) and every requiresExplicitAsk id, both without 3D. */
export async function resolveInterpretationLiveCapabilityClasses(): Promise<{ hard: Set<string>; explicitAsk: Set<string> }> {
  const { getCapabilityPolicy, getCapabilityManifestFacts } = await import("@/lib/builder/customer-intent-capabilities");
  const explicitAsk = new Set(Object.entries(getCapabilityPolicy().capabilities)
    .filter(([id, entry]) => entry.requiresExplicitAsk && !THREE_D_CAPABILITY_IDS.includes(id))
    .map(([id]) => id));
  const hard = new Set([...explicitAsk].filter((id) => {
    const { dossierClass } = getCapabilityManifestFacts(id);
    return dossierClass === "hard" || dossierClass === "mixed" || id === "ecommerce";
  }));
  return { hard, explicitAsk };
}

async function writeInterpretationLiveReport(report: InterpretationLiveReport): Promise<string> {
  const dir = join(process.cwd(), "data", "eval-runs", "interpretation-live", report.timestamp.replace(/[:.]/g, "-"));
  await mkdir(dir, { recursive: true });
  const path = join(dir, "report.json");
  await writeFile(path, JSON.stringify({ ...report, reportPath: path }, null, 2) + "\n", "utf8");
  return path;
}

/** True when a model key the brief and interpretation can run on is present. */
export function hasInterpretationLiveModelKey(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.OPENAI_API_KEY?.trim() || env.ANTHROPIC_API_KEY?.trim());
}

/**
 * The paid lane. Removes the DB keys from this process for the lane so no
 * usage row is ever written, then restores them.
 */
export async function runInterpretationLiveEval(
  options: InterpretationLiveOptions & { verbose?: boolean },
  deps: Partial<InterpretationLiveDeps> = {},
): Promise<InterpretationLiveReport> {
  const { DB_ENV_VARS } = await import("@/lib/db/env");
  const saved = new Map<string, string | undefined>();
  for (const key of DB_ENV_VARS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  let dispose: (() => void) | null = null;
  try {
    const { DEFAULT_USD_TO_SEK_ORE } = await import("@/lib/billing/model-cost");
    let runTurn = deps.runTurn;
    if (!runTurn) {
      const real = await createRealInterpretationTurnRunner({ verbose: options.verbose });
      runTurn = real.runTurn;
      dispose = real.dispose;
    }
    const capabilityOfDossier = deps.capabilityOfDossier ?? (await (async () => {
      const { getDossierById } = await import("../dossiers");
      return (id: string) => getDossierById(id)?.capability ?? null;
    })());
    const report = await runInterpretationLiveSuite(options, {
      runTurn,
      capabilityClasses: deps.capabilityClasses ?? await resolveInterpretationLiveCapabilityClasses(),
      capabilityOfDossier,
      writeReport: deps.writeReport ?? writeInterpretationLiveReport,
      usdToSek: DEFAULT_USD_TO_SEK_ORE / 100,
      ...(deps.now && { now: deps.now }),
    });
    options.print?.(formatInterpretationLiveSummary(report));
    return report;
  } finally {
    dispose?.();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
