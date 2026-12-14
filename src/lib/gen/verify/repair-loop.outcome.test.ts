import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mirror the mocking strategy of repair-loop.preview-policy.test.ts: the LLM
// fixer and the esbuild-backed syntax validator are stubbed so the test fully
// controls what the loop observes. `runAutoFix` (the deterministic mechanical
// pipeline) runs for real — it is harmless on already-valid content.
const runLlmFixer = vi.hoisted(() => vi.fn());
const devLogAppend = vi.hoisted(() => vi.fn());
const appendErrorLogEvent = vi.hoisted(() => vi.fn());
const reserveServerRepairBudget = vi.hoisted(() => vi.fn());
const recordServerRepairBudgetOutcome = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/server-repair-budget", () => ({ reserveServerRepairBudget, recordServerRepairBudgetOutcome }));
const validateGeneratedCode = vi.hoisted(() =>
  vi.fn(async (content: string) => {
    const broken = content.includes("( {");
    return broken
      ? {
          valid: false,
          errors: [
            { file: "app/page.tsx", line: 3, column: 33, message: "')' expected." },
          ],
          fileErrors: new Map<string, string[]>(),
        }
      : { valid: true, errors: [], fileErrors: new Map<string, string[]>() };
  }),
);

vi.mock("@/lib/gen/autofix/llm-fixer", () => ({ runLlmFixer }));
vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend }));
vi.mock("@/lib/logging/error-log-rag", () => ({ appendErrorLogEvent }));
vi.mock("@/lib/gen/retry/validate-syntax", () => ({ validateGeneratedCode }));

import { RepairLedger } from "@/lib/gen/autofix/llm-repair-gate";
import { runRepairLoop, type RepairMethod } from "./repair-loop";

function file(path: string, content: string): string {
  return `\`\`\`tsx file="${path}"\n${content}\n\`\`\``;
}

// Syntactically valid page (no "( {") — the validator stub treats it as clean.
const validPage = file(
  "app/page.tsx",
  `export default function Page() {\n  return <main><h1>Acme</h1></main>;\n}`,
);
const validPageEdited = file(
  "app/page.tsx",
  `export default function Page() {\n  return <main><h1>Acme Inc</h1></main>;\n}`,
);

// A quality-gate (typecheck) failure that is NOT a syntax error: esbuild sees
// clean code, but the gate keeps failing. This is the "gate-only" failure mode
// that produced 0/16 promoted server-repairs with earlyStopReason=null (M#sr0).
const gateFailure = {
  check: "typecheck",
  exitCode: 1,
  output:
    "app/page.tsx(2,10): error TS2322: Type 'number' is not assignable to type 'string'.",
};

const fixerSucceedsWithChange = {
  fixedContent: validPageEdited,
  fixedFiles: ["app/page.tsx"],
  missingFiles: [],
  incompleteFiles: [],
  partial: false,
  success: true,
  aborted: false,
  durationMs: 1,
};

describe("runRepairLoop — non-promoted outcome is never silent (M#sr0)", () => {
  beforeEach(() => {
    runLlmFixer.mockReset();
    devLogAppend.mockReset();
    validateGeneratedCode.mockClear();
    reserveServerRepairBudget.mockReset().mockResolvedValue({ status: "reserved" });
    recordServerRepairBudgetOutcome.mockReset().mockResolvedValue({ status: "outcome_recorded" });
  });

  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it.each(["primary", "retry"] as const)("real port stops after a slow %s reservation without inventing another invocation", async delayedSlot => {
    vi.useFakeTimers(); vi.setSystemTime(100_000);
    const target = { chatId: "c", versionId: "v", runId: "r", filesRevision: "rev", scopeId: "s" };
    const ledger = new RepairLedger();
    const reservations: Array<{ passIndex: number; slot: string }> = [];
    reserveServerRepairBudget.mockImplementation(async (_target: unknown, slot: { passIndex: number; slot: string }) => {
      reservations.push({ ...slot });
      if (slot.slot === delayedSlot) await new Promise(resolve => setTimeout(resolve, 600_001));
      return { status: "reserved" };
    });
    if (delayedSlot === "retry") runLlmFixer.mockResolvedValueOnce({ ...fixerSucceedsWithChange,
      fixedContent: validPage, fixedFiles: [], success: false, aborted: true });
    const promote = vi.fn(async (_projectContent: string, _method: RepairMethod) => ({ promoted: false }));
    const pending = runRepairLoop({ initialContent: validPage, failedOutputs: [gateFailure], contextLines: [], maxLlmPasses: 2,
      llmTimeoutMs: 1_000, llmRetryTimeoutMs: 500, repairDeadlineEpochMs: 700_000, enableTargetedRepair: false,
      chatId: "c", repairScopeId: "s", repairLedger: ledger, serverRepairBudget: { target, consumed: [] },
      onAttemptPromotion: promote });
    await vi.waitFor(() => expect(reserveServerRepairBudget).toHaveBeenCalledTimes(delayedSlot === "primary" ? 1 : 2));
    await vi.advanceTimersByTimeAsync(600_001);
    expect(await pending).toMatchObject({ promoted: false, earlyStopReason: "time_budget_exceeded", llmPasses: delayedSlot === "primary" ? 0 : 1 });
    expect(runLlmFixer).toHaveBeenCalledTimes(delayedSlot === "primary" ? 0 : 1);
    expect(recordServerRepairBudgetOutcome).toHaveBeenCalledTimes(delayedSlot === "primary" ? 1 : 2);
    expect(recordServerRepairBudgetOutcome).toHaveBeenLastCalledWith(target, expect.objectContaining({
      passIndex: 0, slot: delayedSlot, outcome: "aborted",
    }), "aborted");
    expect(reservations.at(-1)).toMatchObject({ passIndex: 0, slot: delayedSlot });
    expect(ledger.exportInvocations("c", "s")).toHaveLength(delayedSlot === "primary" ? 0 : 1);
    expect(promote.mock.calls.map(([candidate]) => candidate)).toEqual([validPage]); // Original deterministic candidate only; no post-STOP merge/promotion.
    expect(appendErrorLogEvent).not.toHaveBeenCalled();
  });

  it.each(["reserve", "outcome"])("never promotes fixer output after a durable %s write failure", async (stage) => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    if (stage === "reserve") reserveServerRepairBudget.mockResolvedValue({ status: "history_unknown" });
    if (stage === "outcome") recordServerRepairBudgetOutcome.mockResolvedValue({ status: "unavailable" });
    const promote = vi.fn(async () => ({ promoted: false }));
    await expect(runRepairLoop({ initialContent: validPage, failedOutputs: [gateFailure], contextLines: [], maxLlmPasses: 2,
      llmTimeoutMs: 1_000, enableTargetedRepair: false, chatId: "c", repairScopeId: "s", repairLedger: new RepairLedger(),
      serverRepairBudget: { target: { chatId: "c", versionId: "v", runId: "r", filesRevision: "rev", scopeId: "s" }, consumed: [] },
      onAttemptPromotion: promote })).rejects.toThrow(stage === "reserve" ? "reservation denied" : "outcome denied");
    expect(runLlmFixer).toHaveBeenCalledTimes(stage === "reserve" ? 0 : 1);
    expect(promote).toHaveBeenCalledTimes(1); // Only the unchanged deterministic candidate was checked.
    expect(promote).not.toHaveBeenCalledWith(validPageEdited, "llm", expect.anything());
  });

  it("does not reopen exhausted capacity or recreate a lost partial candidate after restart", async () => {
    const target = { chatId: "c", versionId: "v", runId: "r", filesRevision: "rev", scopeId: "s" };
    const identity = { contentHash: "a".repeat(16), diagnosticFingerprint: "b".repeat(16), requiredFiles: [] };
    const common = { initialContent: validPage, failedOutputs: [gateFailure], contextLines: [], maxLlmPasses: 1,
      llmTimeoutMs: 1_000, enableTargetedRepair: false, chatId: "c", repairScopeId: "s", repairLedger: new RepairLedger(), onAttemptPromotion: async () => ({ promoted: false }) };
    await runRepairLoop({ ...common, serverRepairBudget: { target, consumed: [{ ...identity, passIndex: 0, slot: "retry", outcome: "success" }] } });
    expect(runLlmFixer).not.toHaveBeenCalled();
    expect(reserveServerRepairBudget).not.toHaveBeenCalled();
    await expect(runRepairLoop({ ...common, serverRepairBudget: { target, consumed: [{ ...identity, passIndex: 0, slot: "primary", outcome: "partial" }] } })).rejects.toThrow("partial repair candidate unavailable");
    expect(runLlmFixer).not.toHaveBeenCalled();
  });

  it.each([
    { primaryOutcome: "aborted", retryOutcome: "partial" },
    { primaryOutcome: "partial", retryOutcome: "aborted" },
  ] as const)("blocks restart payment after primary/$primaryOutcome -> retry/$retryOutcome even with changed diagnostics", async ({ primaryOutcome, retryOutcome }) => {
    const target = { chatId: "c", versionId: "v", runId: "takeover", filesRevision: "rev", scopeId: "original:root" };
    const original = new RepairLedger().begin({ chatId: "c", scopeId: target.scopeId, content: validPage,
      errors: ["original TS2322 failure"], requiredFiles: ["app/page.tsx"] }).record;
    const identity = { contentHash: original.contentHash, diagnosticFingerprint: original.diagnosticFingerprint, requiredFiles: original.requiredFiles };
    const consumed = [{ ...identity, passIndex: 0, slot: "primary" as const, outcome: primaryOutcome },
      { ...identity, passIndex: 0, slot: "retry" as const, outcome: retryOutcome }];
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    const promote = vi.fn(async (_content: string, _method: RepairMethod) => ({ promoted: false }));
    await expect(runRepairLoop({ initialContent: validPage,
      failedOutputs: [{ ...gateFailure, output: "app/page.tsx(2,10): error TS9999: changed diagnostics after restart." }],
      contextLines: [], maxLlmPasses: 2, llmTimeoutMs: 1_000, enableTargetedRepair: false,
      chatId: "c", repairScopeId: target.scopeId, repairLedger: RepairLedger.hydrate("c", target.scopeId, consumed),
      serverRepairBudget: { target, consumed }, onAttemptPromotion: promote })).rejects.toThrow("Durable partial repair candidate unavailable");
    expect(runLlmFixer).not.toHaveBeenCalled();
    expect(reserveServerRepairBudget).not.toHaveBeenCalled();
    expect(recordServerRepairBudgetOutcome).not.toHaveBeenCalled();
    expect(promote.mock.calls.every((call) => call[1] !== "llm")).toBe(true);
  });

  it.each([
    { stage: "deterministic", maxLlmPasses: 2, stopCall: 1, expectedLlmCalls: 0 },
    { stage: "mid", maxLlmPasses: 2, stopCall: 2, expectedLlmCalls: 1 },
    { stage: "final", maxLlmPasses: 1, stopCall: 2, expectedLlmCalls: 1 },
  ])(
    "honors a caller terminal stop at the $stage promotion attempt",
    async ({ maxLlmPasses, stopCall, expectedLlmCalls }) => {
      runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
      let calls = 0;
      const result = await runRepairLoop<{ reason: string }>({
        initialContent: validPage,
        failedOutputs: [gateFailure],
        contextLines: [],
        maxLlmPasses,
        llmTimeoutMs: 1_000,
        enableTargetedRepair: false,
        onAttemptPromotion: async () => {
          calls += 1;
          return calls === stopCall
            ? {
                promoted: false,
                stop: true,
                payload: { reason: "integration_migration_required" },
              }
            : { promoted: false };
        },
      });

      expect(result).toMatchObject({
        promoted: false,
        stopped: true,
        payload: { reason: "integration_migration_required" },
      });
      expect(runLlmFixer).toHaveBeenCalledTimes(expectedLlmCalls);
      expect(calls).toBe(stopCall);
    },
  );

  it("sets earlyStopReason=no_improvement when the gate never passes (was null)", async () => {
    // The fixer 'succeeds' (returns changed, syntactically valid content) but
    // the quality gate keeps failing, so the version is never promoted. The
    // loop exits via the syntax-clean break, then the final gate also fails.
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);

    const result = await runRepairLoop({
      initialContent: validPage,
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 2,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      // Gate never passes — neither the deterministic nor the final llm attempt.
      onAttemptPromotion: async () => ({ promoted: false }),
    });

    expect(result.promoted).toBe(false);
    expect(result.method).toBe("llm");
    expect(result.remainingErrors).toBe(0); // syntax clean — gate-only failure
    // The regression this guards: earlyStopReason used to be null here, which
    // is what made prod server-repairs look "silent".
    expect(result.earlyStopReason).toBe("no_improvement");
  });

  // Task 6 root cause: for a gate-class (typecheck) failure the content is
  // syntax-clean throughout, so `bestContent` never advanced past the ORIGINAL
  // pre-fix content and the final gate promoted the drifted code — the LLM's
  // real fix was silently discarded ("could not resolve after 1 attempt").
  it("promotes the LLM's edited content (not the stale pre-fix content) for a gate-class failure", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    const promoted: Array<{ method: RepairMethod; isEdit: boolean }> = [];
    const result = await runRepairLoop({
      initialContent: validPage,
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 2,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      // The real gate only passes for the LLM-edited content.
      onAttemptPromotion: async (content, method) => {
        const isEdit = content === validPageEdited;
        promoted.push({ method, isEdit });
        return { promoted: method === "llm" && isEdit };
      },
    });

    expect(result.promoted).toBe(true);
    expect(result.earlyStopReason).toBeNull();
    // The final LLM gate attempt was handed the edited content, not the original.
    const llmAttempt = promoted.find((p) => p.method === "llm");
    expect(llmAttempt?.isEdit).toBe(true);
  });

  // Review round 2, fix 11d: the gate-class second pass must NOT leak into
  // pure syntax repairs — an initial SYNTAX failure (gateClassFailure=false)
  // still stops at the first syntax-clean pass even with budget left.
  it("keeps a pure syntax repair single-pass at maxLlmPasses=2", async () => {
    const brokenPage = file(
      "app/page.tsx",
      // "( {" marks the content broken for the validator stub above.
      `export default function Page( {) {\n  return <main />;\n}`,
    );
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);

    const result = await runRepairLoop({
      initialContent: brokenPage,
      // Pure syntax lane: no originating quality-gate failures.
      failedOutputs: [],
      contextLines: [],
      maxLlmPasses: 2,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      onAttemptPromotion: async (_content, method) =>
        method === "llm" ? { promoted: true } : { promoted: false },
    });

    expect(result.promoted).toBe(true);
    expect(result.improvedSyntax).toBe(true);
    // Exactly ONE pass: syntax went clean and the loop stopped — the
    // gate-class second pass never fires for syntax-class repairs.
    expect(runLlmFixer).toHaveBeenCalledTimes(1);
  });

  // Gate-class extra pass is allowed only after the original quality-gate
  // signal is re-checked and still fails. Bounded by maxLlmPasses.
  it("attempts a second LLM pass for a gate-class failure only after re-verify still fails", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    const result = await runRepairLoop({
      initialContent: validPage,
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 2,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      onAttemptPromotion: async () => ({ promoted: false }),
    });
    expect(result.promoted).toBe(false);
    // Two LLM passes were attempted (the fixer changes content on pass 0, the
    // re-verified gate still fails, then pass 1 retries), still bounded.
    expect(runLlmFixer).toHaveBeenCalledTimes(2);
  });

  it("C6: does not overwrite a first gate-class fix that already passes the quality gate", async () => {
    const overwritten = file(
      "app/page.tsx",
      `export default function Page() {\n  return <main><h1>WRONG</h1></main>;\n}`,
    );
    runLlmFixer
      .mockResolvedValueOnce(fixerSucceedsWithChange)
      .mockResolvedValueOnce({
        ...fixerSucceedsWithChange,
        fixedContent: overwritten,
      });
    const llmPromotionContents: string[] = [];

    const result = await runRepairLoop({
      initialContent: validPage,
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 2,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      onAttemptPromotion: async (content, method) => {
        if (method === "llm") llmPromotionContents.push(content);
        return { promoted: method === "llm" && content === validPageEdited };
      },
    });

    expect(result.promoted).toBe(true);
    expect(runLlmFixer).toHaveBeenCalledTimes(1);
    expect(llmPromotionContents).toEqual([validPageEdited]);
    expect(llmPromotionContents).not.toContain(overwritten);
  });

  it("C6: second-pass notes require a failed re-verify, not an assumed still-red gate", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);

    await runRepairLoop({
      initialContent: validPage,
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 2,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      onAttemptPromotion: async () => ({ promoted: false }),
    });

    expect(runLlmFixer).toHaveBeenCalledTimes(2);
    const secondPassErrors = (runLlmFixer.mock.calls[1]?.[1] ?? []) as string[];
    expect(secondPassErrors.join("\n")).toContain(
      "quality gate still failed after re-verify",
    );
    expect(secondPassErrors.join("\n")).not.toContain(
      "original failure is still unresolved (0 syntax error(s) remain)",
    );
  });

  // Targeted repair (the DEFAULT) used to compare the merged FULL project
  // against the PARTIAL bundle handed to the fixer — two different formats, so
  // `contentChanged` was always true and the `no_improvement` stop was dead
  // code. An echoing model therefore bought a paid pass per remaining budget
  // slot instead of stopping after the first no-op.
  it("stops after one pass when the fixer echoes its input back under targeted repair", async () => {
    const standalonePage = file(
      "app/page.tsx",
      `export default function Page() {\n  return <main><h1>Acme</h1></main>;\n}`,
    );
    const untouchedHero = file(
      "components/hero.tsx",
      `export function Hero() {\n  return <section>Hero</section>;\n}`,
    );
    // Echo the exact input: a model that regurgitates the bundle verbatim.
    runLlmFixer.mockImplementation(async (content: string) => ({
      fixedContent: content,
      fixedFiles: ["app/page.tsx"],
      missingFiles: [],
      incompleteFiles: [],
      partial: false,
      success: true,
      aborted: false,
      durationMs: 1,
    }));

    const result = await runRepairLoop({
      initialContent: `${standalonePage}\n\n${untouchedHero}`,
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 3,
      llmTimeoutMs: 1_000,
      // Targeted repair ON — this is the default in production.
      enableTargetedRepair: true,
      onAttemptPromotion: async () => ({ promoted: false }),
    });

    // The discriminating assertion: one pass, not one per remaining budget slot.
    // (`earlyStopReason` ends up null here because the deterministic pre-pass
    // did make progress — that branch rewrites `no_improvement` to null.)
    expect(runLlmFixer).toHaveBeenCalledTimes(1);
    expect(result.llmPasses).toBe(1);
  });

  it("keeps earlyStopReason null when the repair actually converges (no regression)", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);

    const result = await runRepairLoop({
      initialContent: validPage,
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 2,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      // Deterministic attempt fails, but the final llm gate passes → promoted.
      onAttemptPromotion: async (_content, method) =>
        method === "llm" ? { promoted: true } : { promoted: false },
    });

    expect(result.promoted).toBe(true);
    expect(result.method).toBe("llm");
    expect(result.earlyStopReason).toBeNull();
  });
});

describe("runRepairLoop — tsc origin diagnostics reach the fixer as PRIMARY structured lines (Fas 3)", () => {
  beforeEach(() => {
    runLlmFixer.mockReset();
    devLogAppend.mockReset();
    validateGeneratedCode.mockClear();
  });

  it("feeds the tsc diagnostic (with its TS code) in file:line:col form", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);

    await runRepairLoop({
      initialContent: validPage,
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 1,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      onAttemptPromotion: async () => ({ promoted: false }),
    });

    expect(runLlmFixer).toHaveBeenCalledTimes(1);
    const errorsArg = runLlmFixer.mock.calls[0]?.[1] as string[];
    // `file:line:col message` is the structured shape buildFixerUserPrompt
    // promotes to "Primary blocking diagnostics" — and the TSxxxx code must
    // survive (the generic diagnostics parser strips it).
    expect(errorsArg).toContain(
      "app/page.tsx:2:10 error TS2322: Type 'number' is not assignable to type 'string'.",
    );
  });
});

describe("runRepairLoop — cross-lane ledger dedupe (Fas 3 RepairGate)", () => {
  beforeEach(() => {
    runLlmFixer.mockReset();
    devLogAppend.mockReset();
    validateGeneratedCode.mockClear();
  });

  // Pin to a single pass so the dedup assertions stay crisp: dedup behavior is
  // independent of the pass budget, and the gate-class second pass (Task 6)
  // would otherwise record an extra content snapshot per run.
  const loopParams = (ledger: RepairLedger, initialContent: string) => ({
    initialContent,
    failedOutputs: [gateFailure],
    contextLines: [],
    maxLlmPasses: 1,
    llmTimeoutMs: 1_000,
    enableTargetedRepair: false,
    repairLedger: ledger,
    repairScopeId: "ver_1:root",
    onAttemptPromotion: async () => ({ promoted: false }),
  });

  it("skips the LLM when the shared ledger already holds the same content+diagnostics (deduped → fixer_noop)", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    const ledger = new RepairLedger();

    // "Finalize lane": first run records the repair attempt in the ledger.
    const first = await runRepairLoop(loopParams(ledger, validPage));
    expect(first.promoted).toBe(false);
    expect(runLlmFixer).toHaveBeenCalledTimes(1);

    // "Server-repair lane": identical content + identical diagnostics with the
    // SAME shared ledger + scope → the gate dedupes; no second LLM call.
    const second = await runRepairLoop(loopParams(ledger, validPage));
    expect(runLlmFixer).toHaveBeenCalledTimes(1);
    expect(second.promoted).toBe(false);
    expect(second.earlyStopReason).toBe("fixer_noop");
    expect(devLogAppend).toHaveBeenCalledWith(
      "in-progress",
      expect.objectContaining({ type: "llm_repair_gate.deduped", scopeId: "ver_1:root" }),
    );
  });

  it("allows a legitimate retry on NEW content (contentHash differs)", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    const ledger = new RepairLedger();

    await runRepairLoop(loopParams(ledger, validPage));
    expect(runLlmFixer).toHaveBeenCalledTimes(1);

    // Same diagnostics but the project content changed → new ledger key.
    await runRepairLoop(loopParams(ledger, validPageEdited));
    expect(runLlmFixer).toHaveBeenCalledTimes(2);
  });
});

describe("runRepairLoop — base-aware early abort (Fas 3 superseded)", () => {
  beforeEach(() => {
    runLlmFixer.mockReset();
    devLogAppend.mockReset();
    validateGeneratedCode.mockClear();
  });

  it("aborts BEFORE the first LLM pass when the version is already superseded", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    const promotionAttempts: RepairMethod[] = [];

    const result = await runRepairLoop({
      initialContent: validPage,
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 2,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      shouldAbortSuperseded: async () => true,
      onAttemptPromotion: async (_content, method) => {
        promotionAttempts.push(method);
        return { promoted: false };
      },
    });

    expect(result.promoted).toBe(false);
    expect(result.earlyStopReason).toBe("superseded");
    // No LLM pass was spent on a version whose result would be discarded.
    expect(runLlmFixer).not.toHaveBeenCalled();
    // The FINAL verify gate is also skipped: only the early deterministic
    // attempt ran (it precedes the superseded check by design — its save is
    // base-bound anyway); no "llm" promotion attempt.
    expect(promotionAttempts).not.toContain("llm");
  });

  it("aborts between the last pass and the final verify gate when superseded mid-repair", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    const promotionAttempts: RepairMethod[] = [];
    let checks = 0;
    // Pass-start check (1st call) → not superseded; post-pass re-verify
    // check (2nd call) → superseded (a newer version landed while the LLM ran).
    const shouldAbortSuperseded = async () => ++checks > 1;

    const result = await runRepairLoop({
      initialContent: validPage,
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 2,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      shouldAbortSuperseded,
      onAttemptPromotion: async (_content, method) => {
        promotionAttempts.push(method);
        return { promoted: false };
      },
    });

    expect(runLlmFixer).toHaveBeenCalledTimes(1);
    expect(result.promoted).toBe(false);
    expect(result.earlyStopReason).toBe("superseded");
    expect(promotionAttempts).not.toContain("llm");
  });
});

describe("runRepairLoop — TF-IDF error-log RAG producer coverage (best-effort)", () => {
  beforeEach(() => {
    runLlmFixer.mockReset();
    devLogAppend.mockReset();
    appendErrorLogEvent.mockReset();
    validateGeneratedCode.mockClear();
  });

  it("logs a fixed outcome for the originating quality-gate check when the deterministic pass promotes immediately", async () => {
    const result = await runRepairLoop({
      initialContent: validPage,
      chatId: "chat-1",
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 1,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      onAttemptPromotion: async (_content, method) => ({
        promoted: method === "deterministic",
      }),
    });

    expect(result.promoted).toBe(true);
    expect(result.method).toBe("deterministic");
    // The LLM fixer never ran — only the deterministic pass promoted.
    expect(runLlmFixer).not.toHaveBeenCalled();
    expect(appendErrorLogEvent).toHaveBeenCalledTimes(1);
    expect(appendErrorLogEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "server",
        subphase: "repair-loop:deterministic",
        fault: "quality-gate:typecheck",
        faultText: gateFailure.output,
        result: "fixed",
        chatId: "chat-1",
      }),
    );
  });

  it("logs a fixed outcome when only the final LLM verify gate promotes", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);

    const result = await runRepairLoop({
      initialContent: validPage,
      chatId: "chat-2",
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 2,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      onAttemptPromotion: async (_content, method) =>
        method === "llm" ? { promoted: true } : { promoted: false },
    });

    expect(result.promoted).toBe(true);
    expect(appendErrorLogEvent).toHaveBeenCalledTimes(1);
    expect(appendErrorLogEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "server",
        subphase: "repair-loop:llm",
        fault: "quality-gate:typecheck",
        result: "fixed",
        chatId: "chat-2",
      }),
    );
  });

  it("logs a still-failing outcome when the gate never passes", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);

    const result = await runRepairLoop({
      initialContent: validPage,
      chatId: "chat-3",
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 2,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      onAttemptPromotion: async () => ({ promoted: false }),
    });

    expect(result.promoted).toBe(false);
    expect(appendErrorLogEvent).toHaveBeenCalledTimes(1);
    expect(appendErrorLogEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "server",
        subphase: "repair-loop:llm",
        fault: "quality-gate:typecheck",
        result: "still-failing",
        chatId: "chat-3",
      }),
    );
  });

  it("never logs when the loop aborts early because the version was superseded", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);

    const result = await runRepairLoop({
      initialContent: validPage,
      chatId: "chat-4",
      failedOutputs: [gateFailure],
      contextLines: [],
      maxLlmPasses: 2,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      shouldAbortSuperseded: async () => true,
      onAttemptPromotion: async () => ({ promoted: false }),
    });

    expect(result.earlyStopReason).toBe("superseded");
    // A superseded abort is not a real fault outcome — must never be logged
    // to RAG as a `still-failing` lesson.
    expect(appendErrorLogEvent).not.toHaveBeenCalled();
  });

  it("caps producer rows at 5 even with many failed checks (row-explosion guard)", async () => {
    const manyFailures = Array.from({ length: 8 }, (_, i) => ({
      check: `check-${i}`,
      exitCode: 1,
      output: `failure ${i}`,
    }));

    await runRepairLoop({
      initialContent: validPage,
      chatId: "chat-5",
      failedOutputs: manyFailures,
      contextLines: [],
      maxLlmPasses: 1,
      llmTimeoutMs: 1_000,
      enableTargetedRepair: false,
      onAttemptPromotion: async (_content, method) => ({
        promoted: method === "deterministic",
      }),
    });

    expect(appendErrorLogEvent).toHaveBeenCalledTimes(5);
  });
});

// Samordnarens beslut 2026-12-14 (review of #2246, points 2 and 4): the loop
// says whether its own checks reproduced the failure before any fixer call,
// and whether a fixer call failed at the provider.
describe("runRepairLoop — the code check before the fixer and the fixer's provider fault", () => {
  const brokenPage = file("app/page.tsx", `export default function Page( {) {\n  return <main />;\n}`);
  const fixerProviderDown = { ...fixerSucceedsWithChange, fixedContent: validPage, fixedFiles: [], success: false,
    providerFault: true as const };
  const base = { failedOutputs: [gateFailure], contextLines: [], maxLlmPasses: 1, llmTimeoutMs: 1_000,
    enableTargetedRepair: false };

  beforeEach(() => {
    runLlmFixer.mockReset();
    validateGeneratedCode.mockClear();
  });

  it("not_reproduced: our gate passed the unchanged code, and no fixer ran", async () => {
    const result = await runRepairLoop({ ...base, initialContent: validPage,
      onAttemptPromotion: async () => ({ promoted: true }) });

    expect(result).toMatchObject({ promoted: true, method: "deterministic", codeCheck: "not_reproduced" });
    expect(runLlmFixer).not.toHaveBeenCalled();
  });

  it("reproduced: our gate refused the code before the fixer", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    const result = await runRepairLoop({ ...base, initialContent: validPage,
      onAttemptPromotion: async (_content, method) =>
        method === "deterministic" ? { promoted: false, codeRefused: true as const } : { promoted: false } });

    expect(result).toMatchObject({ promoted: false, codeCheck: "reproduced" });
    expect(result).not.toHaveProperty("fixerProviderFault");
  });

  it("reproduced: esbuild found syntax errors, without a deterministic gate", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    const promote = vi.fn(async (_content: string, method: RepairMethod) => ({ promoted: method === "llm" }));
    const result = await runRepairLoop({ ...base, failedOutputs: [], initialContent: brokenPage,
      onAttemptPromotion: promote });

    expect(result).toMatchObject({ promoted: true, codeCheck: "reproduced" });
    expect(promote.mock.calls.some(([, method]) => method === "deterministic")).toBe(false);
  });

  it("undecided: the gate gave no verdict on the code (could not run, or only our tooling failed)", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    const result = await runRepairLoop({ ...base, initialContent: validPage,
      onAttemptPromotion: async (content, method) => ({ promoted: method === "llm" && content === validPageEdited }) });

    expect(result).toMatchObject({ promoted: true, codeCheck: "undecided" });
    expect(result).not.toHaveProperty("fixerProviderFault");
  });

  it("a fixer call the provider failed is reported when the loop ends without a repair", async () => {
    runLlmFixer.mockResolvedValue(fixerProviderDown);
    const result = await runRepairLoop({ ...base, initialContent: validPage,
      onAttemptPromotion: async (_content, method) =>
        method === "deterministic" ? { promoted: false, codeRefused: true as const } : { promoted: false } });

    expect(result).toMatchObject({ promoted: false, codeCheck: "reproduced", fixerProviderFault: true });
  });

  it("a fixer failure that is not the provider's is not reported", async () => {
    runLlmFixer.mockResolvedValue({ ...fixerProviderDown, providerFault: undefined });
    const result = await runRepairLoop({ ...base, initialContent: validPage,
      onAttemptPromotion: async () => ({ promoted: false }) });

    expect(result.promoted).toBe(false);
    expect(result).not.toHaveProperty("fixerProviderFault");
  });
});

// PR E (the owner's decision 2026-12-14): the caller's guard on runs at our
// cost is asked once, after the check and before the first fixer call.
describe("runRepairLoop — the guard on our cost before the fixer (PR E)", () => {
  const base = { failedOutputs: [gateFailure], contextLines: [], maxLlmPasses: 2, llmTimeoutMs: 1_000,
    enableTargetedRepair: false };
  const refusal = { scope: "account" as const, runs: 10, reopensAt: new Date("2026-12-15T10:00:00.000Z") };

  beforeEach(() => {
    runLlmFixer.mockReset();
  });

  it("a refusal ends the loop without any fixer call and says so", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    const beforeFixer = vi.fn(async () => refusal);
    const result = await runRepairLoop({ ...base, initialContent: validPage, beforeFixer,
      onAttemptPromotion: async () => ({ promoted: false }) });

    expect(beforeFixer).toHaveBeenCalledExactlyOnceWith({ codeCheck: "undecided" });
    expect(runLlmFixer).not.toHaveBeenCalled();
    expect(result).toMatchObject({ promoted: false, llmPasses: 0, codeCheck: "undecided", ourCostGuard: refusal });
  });

  it("an admitted run goes on to the fixer, and the guard is asked once for all passes", async () => {
    runLlmFixer.mockResolvedValue(fixerSucceedsWithChange);
    const beforeFixer = vi.fn(async () => null);
    const result = await runRepairLoop({ ...base, initialContent: validPage, beforeFixer,
      onAttemptPromotion: async () => ({ promoted: false }) });

    expect(beforeFixer).toHaveBeenCalledTimes(1);
    expect(runLlmFixer).toHaveBeenCalled();
    expect(result).not.toHaveProperty("ourCostGuard");
  });

  it("is never asked when the check before the fixer settled the run", async () => {
    const beforeFixer = vi.fn(async () => refusal);
    const result = await runRepairLoop({ ...base, initialContent: validPage, beforeFixer,
      onAttemptPromotion: async () => ({ promoted: true }) });

    expect(result.promoted).toBe(true);
    expect(beforeFixer).not.toHaveBeenCalled();
  });
});
