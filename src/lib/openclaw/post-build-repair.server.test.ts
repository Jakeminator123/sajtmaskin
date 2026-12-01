import { beforeEach, describe, expect, it, vi } from "vitest";
import { readPostBuildRepairRevision } from "./post-build-repair.server";

const { telemetry, logs } = vi.hoisted(() => ({ telemetry: vi.fn(), logs: vi.fn() }));

vi.mock("@/lib/db/services/generation-telemetry", () => ({ getTelemetryForVersion: telemetry }));
vi.mock("@/lib/db/services/version-errors", () => ({ getLatestEngineVersionErrorLogs: logs }));

describe("readPostBuildRepairRevision", () => {
  const failed = { id: "v3", files_revision: "rev3", verification_state: "failed" };

  beforeEach(() => {
    telemetry.mockReset().mockResolvedValue([]);
    logs.mockReset().mockResolvedValue([]);
  });

  it("uses a hard preflight failure for the version's current file revision", async () => {
    telemetry.mockResolvedValue([{ filesRevision: "rev3", qualityGateResult: "preflight_failed" }]);
    expect(await readPostBuildRepairRevision(failed)).toBe("rev3");
  });

  it("uses a hard server verifier failure whose log attests the same files", async () => {
    logs.mockResolvedValue([{ category: "preflight:quality-gate", level: "error", meta: { filesRevision: "rev3" } }]);
    expect(await readPostBuildRepairRevision(failed)).toBe("rev3");
  });

  it("rejects older verdicts, unbound errors, missing evidence and advisory findings", async () => {
    telemetry.mockResolvedValue([{ filesRevision: "rev2", qualityGateResult: "preflight_failed" }]);
    logs.mockResolvedValue([
      { category: "preflight:quality-gate", level: "warning", meta: { filesRevision: "rev3" } },
      { category: "preflight:quality-gate", level: "error", meta: { filesRevision: "rev2" } },
      { category: "preflight:quality-gate", level: "error", meta: null },
    ]);
    expect(await readPostBuildRepairRevision(failed)).toBeNull();
  });

  it("leaves passed versions and server repair candidates alone", async () => {
    expect(await readPostBuildRepairRevision({ ...failed, verification_state: "passed" })).toBeNull();
    expect(await readPostBuildRepairRevision({ ...failed, repaired_files_json: "[]" })).toBeNull();
    expect(telemetry).not.toHaveBeenCalled();
  });
});
