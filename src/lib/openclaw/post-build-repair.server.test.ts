import { beforeEach, describe, expect, it, vi } from "vitest";
import { readPostBuildRepairEvidence } from "./post-build-repair.server";

const { telemetry, logs } = vi.hoisted(() => ({ telemetry: vi.fn(), logs: vi.fn() }));

vi.mock("@/lib/db/services/generation-telemetry", () => ({ getTelemetryForVersion: telemetry }));
vi.mock("@/lib/db/services/version-errors", () => ({ getLatestEngineVersionErrorLogs: logs }));

describe("readPostBuildRepairEvidence", () => {
  const failed = { id: "v3", files_revision: "rev3", verification_state: "failed" };

  beforeEach(() => {
    telemetry.mockReset().mockResolvedValue([]);
    logs.mockReset().mockResolvedValue([]);
  });

  it("uses only the hard preflight diagnosis for the current file revision", async () => {
    telemetry.mockResolvedValue([{ filesRevision: "rev3", qualityGateResult: "preflight_failed" }]);
    const issues = (filesRevision: string, message: string, severity = "error") => ({
      category: "preflight:issues", level: "error", meta: { filesRevision, issues: [
        { category: "code_structure_failure", severity, file: "app/page.tsx", message },
      ] },
    });
    logs.mockResolvedValue([
      issues("rev2", "A: saknad header"),
      issues("rev3", "B: saknad signalpanel"),
      issues("rev3", "C: rådgivande fynd", "warning"),
    ]);
    expect(await readPostBuildRepairEvidence(failed)).toEqual({
      filesRevision: "rev3", diagnosis: "app/page.tsx: B: saknad signalpanel",
    });
  });

  it("uses a hard server verifier failure whose diagnostics attest the same files", async () => {
    logs.mockResolvedValue([{
      category: "preflight:quality-gate", level: "error",
      meta: { filesRevision: "rev3", repairDiagnostics: ["typecheck: Missing SignalPanel."] },
    }]);
    expect(await readPostBuildRepairEvidence(failed)).toEqual({
      filesRevision: "rev3", diagnosis: "typecheck: Missing SignalPanel.",
    });
  });

  it("fails closed on empty, stale or inaccessible diagnostics", async () => {
    telemetry.mockResolvedValue([{ filesRevision: "rev3", qualityGateResult: "preflight_failed" }]);
    expect(await readPostBuildRepairEvidence(failed)).toBeNull();
    logs.mockResolvedValue([
      { category: "preflight:quality-gate", level: "error", meta: { filesRevision: "rev2", repairDiagnostics: ["A"] } },
      { category: "preflight:issues", level: "error", meta: null },
    ]);
    expect(await readPostBuildRepairEvidence(failed)).toBeNull();
    logs.mockRejectedValue(new Error("storage unavailable"));
    expect(await readPostBuildRepairEvidence(failed)).toBeNull();
  });

  it("leaves passed versions and server repair candidates alone", async () => {
    expect(await readPostBuildRepairEvidence({ ...failed, verification_state: "passed" })).toBeNull();
    expect(await readPostBuildRepairEvidence({ ...failed, repaired_files_json: "[]" })).toBeNull();
    expect(telemetry).not.toHaveBeenCalled();
  });
});
