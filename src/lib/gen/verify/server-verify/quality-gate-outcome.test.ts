/**
 * SM-224 (fynd M3 i tredje granskningen av #2246): grindens slutliga utslag i
 * den automatiska kedjan och `/quality-gate`. En install som föll på vårt eget
 * verktyg är vårt fel, också när värden märker raden reparerbar; en install som
 * föll på koden (saknat paket, versionskonflikt) och annan kodvägran är kundens.
 */
import { describe, expect, it } from "vitest";
import type { QualityGateCheckResult } from "../preview-quality-gate";
import { qualityGateStopCause, qualityGateStopVerdict, type QualityGateEvidence } from "./quality-gate-outcome";

const evidence = (checks: QualityGateCheckResult[]): QualityGateEvidence => ({
  passed: false,
  checks,
  verifyLaneDurationMs: 42,
  firstFailureCheck: checks.find((check) => !check.passed)?.check ?? null,
  jobStartedAt: null,
  jobFinishedAt: null,
});
const failed = (...checks: QualityGateCheckResult[]) =>
  qualityGateStopVerdict({ kind: "failed", evidence: evidence(checks), hostAdvisories: [] });
/** The host's thrown install error, as it reaches the verify row (repairable as the host marks it). */
const install = (reason: string): QualityGateCheckResult => ({
  check: "install", passed: false, repairable: true, exitCode: 1,
  output: `npm install --no-audit --include=dev failed with exit code 1 (${reason})`,
});
const typecheck: QualityGateCheckResult = { check: "typecheck", passed: false, exitCode: 2, output: "TS2322" };

describe("qualityGateStopVerdict (D04, SM-224)", () => {
  it.each(["timeout", "network", "out_of_memory", "killed_by_signal:SIGKILL", "no_output"])(
    "en install som föll på vårt verktyg (%s) är vårt fel, inte rejected",
    (reason) => {
      expect(failed(install(reason))).toBe("our_fault");
    },
  );

  it.each([
    ["timeout utan värdens skäl", { exitCode: 124, output: "npm install timed out after 300s and was killed" }],
    ["tom utskrift", { exitCode: 1, output: "" }],
  ])("läser också råutskriften: %s", (_label, row) => {
    expect(failed({ check: "install", passed: false, repairable: true, ...row })).toBe("our_fault");
  });

  it.each([
    ["saknat paket (värdens skäl)", install("missing_package")],
    ["versionskonflikt (värdens skäl)", install("peer_conflict")],
    ["saknat paket (råutskrift)", { check: "install", passed: false, exitCode: 1, output: "npm error code E404\nnpm error 404 Not Found" }],
    ["versionskonflikt (råutskrift)", { check: "install", passed: false, exitCode: 1, output: "npm error code ERESOLVE\nunable to resolve dependency tree" }],
  ])("en install som föll på koden är rejected: %s", (_label, row) => {
    expect(failed(row as QualityGateCheckResult)).toBe("rejected");
  });

  it("annan kodvägran bredvid vårt installfel är rejected", () => {
    expect(failed(install("timeout"), typecheck)).toBe("rejected");
    expect(failed(typecheck)).toBe("rejected");
  });

  it("verktygsfel som värden märkt `repairable: false` är vårt fel, också ihop med vårt installfel", () => {
    const tooling: QualityGateCheckResult = { check: "build", passed: false, repairable: false, exitCode: 1, output: "ENOSPC" };
    expect(failed(tooling)).toBe("our_fault");
    expect(failed(tooling, install("network"))).toBe("our_fault");
  });

  it("en blockerad promotion är rejected; andra utfall ger inget utslag", () => {
    expect(qualityGateStopVerdict({ kind: "promotion_blocked", evidence: evidence([typecheck]) })).toBe("rejected");
    expect(qualityGateStopVerdict({ kind: "time_budget_exceeded" })).toBeUndefined();
  });
});

// Kundens kod kan framkalla vårt installfel (livscykelskript, `.npmrc`), så
// ett sådant `our_fault` namnges; sedan PR E är det skälet i skyddet mot
// omtag på vår bekostnad, aldrig i kundens tak.
describe("qualityGateStopCause", () => {
  const cause = (...checks: QualityGateCheckResult[]) =>
    qualityGateStopCause({ kind: "failed", evidence: evidence(checks), hostAdvisories: [] });
  const tooling: QualityGateCheckResult = { check: "build", passed: false, repairable: false, exitCode: 1, output: "ENOSPC" };

  it.each(["timeout", "network", "out_of_memory", "killed_by_signal:SIGKILL", "no_output"])(
    "vårt installfel (%s) namnges som install_tooling",
    (reason) => {
      expect(cause(install(reason))).toBe("install_tooling");
      expect(cause(tooling, install(reason))).toBe("install_tooling");
    },
  );

  it("övriga `our_fault`, rejected och andra utfall namnges inte", () => {
    expect(cause(tooling)).toBeUndefined();
    expect(cause(install("missing_package"))).toBeUndefined();
    expect(cause(install("timeout"), typecheck)).toBeUndefined();
    expect(qualityGateStopCause({ kind: "promotion_blocked", evidence: evidence([typecheck]) })).toBeUndefined();
    expect(qualityGateStopCause({ kind: "time_budget_exceeded" })).toBeUndefined();
  });
});
