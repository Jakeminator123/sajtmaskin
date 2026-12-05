import { Console } from "node:console";
import { expect, it, vi } from "vitest";

vi.mock("node:fs", () => {
  const fs = { existsSync: () => false, readFileSync: vi.fn() };
  return { ...fs, default: fs };
});
vi.mock("./canonical", () => ({
  parseCanonicalEvalArgs: () => ({ mode: "free", json: true }),
  async runCanonicalEval() {
    console.info("Orchestration diagnostics", { count: 1 });
    return { result: { outcome: "PASS" } };
  },
  toCanonicalJson: (result: unknown) => result,
  canonicalExitCode: () => 0,
}));

it("writes one parseable report to stdout even when a nested eval logs an object", async () => {
  const previousExitCode = process.exitCode;
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  vi.stubGlobal("console", new Console({ stdout: process.stdout, stderr: process.stderr }));
  try {
    await import("./cli");
    const report = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(JSON.parse(report)).toEqual({ outcome: "PASS" });
    expect(stderr.mock.calls.map(([chunk]) => String(chunk)).join("")).toContain("Orchestration diagnostics");
  } finally {
    process.exitCode = previousExitCode;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
