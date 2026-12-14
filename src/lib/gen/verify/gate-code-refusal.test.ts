import { describe, expect, it } from "vitest";
import { qualityGateRefusedCode, toolingInstallFailureKind } from "./gate-code-refusal";

// N1 on #2246: the preview host marks every failed install but a full disk as
// a code failure. Its own classification says which ones are our tooling's.
const install = (output: string, exitCode = 1) => ({
  check: "install",
  passed: false,
  repairable: true,
  exitCode,
  output,
});
const hostMessage = (reason: string, exitCode = 1) =>
  `npm install --no-audit --include=dev failed with exit code ${exitCode} (${reason})`;

describe("toolingInstallFailureKind", () => {
  it.each([
    ["timeout", hostMessage("timeout", 124)],
    ["network", hostMessage("network")],
    ["out_of_memory", hostMessage("out_of_memory", 134)],
    ["killed_by_signal", hostMessage("killed_by_signal:SIGKILL", 137)],
    ["no_output", hostMessage("no_output", 254)],
    ["network", hostMessage("network after peer_conflict")],
  ])("reads the host's reason %s", (kind, output) => {
    expect(toolingInstallFailureKind(install(output))).toBe(kind);
  });

  it.each([
    hostMessage("missing_package"),
    hostMessage("peer_conflict"),
    hostMessage("peer_conflict after network"),
    hostMessage("permissions"),
    hostMessage("unknown_npm_crash", 254),
    hostMessage("unknown"),
  ])("a host reason on the code is no tooling failure: %s", (output) => {
    expect(toolingInstallFailureKind(install(output))).toBeNull();
  });

  it.each([
    ["timeout", "npm install timed out after 300s and was killed", 1],
    ["timeout", "anything", 124],
    ["out_of_memory", "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory", 134],
    ["killed_by_signal", "added 12 packages", 137],
    ["network", "npm error code ECONNRESET\nnpm error network aborted", 1],
    ["no_output", "(No install output captured; exit 254).", 254],
    ["no_output", "", 1],
  ])("reads raw output without a host reason: %s", (kind, output, exitCode) => {
    expect(toolingInstallFailureKind(install(output, exitCode))).toBe(kind);
  });

  it.each([
    "npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/not-a-package",
    "npm error code ETARGET\nnpm error notarget No matching version found for react@99",
    "npm error code ERESOLVE\nnpm error ERESOLVE unable to resolve dependency tree",
    "npm error ENOSPC: no space left on device",
    "Dependency postcondition failed after install: missing next (checked via npm ls).",
  ])("raw output on the code is no tooling failure: %s", (output) => {
    expect(toolingInstallFailureKind(install(output))).toBeNull();
  });

  it("only reads failed install rows", () => {
    expect(toolingInstallFailureKind({ ...install(hostMessage("timeout")), check: "build" })).toBeNull();
    expect(toolingInstallFailureKind({ ...install(hostMessage("timeout")), passed: true })).toBeNull();
  });
});

describe("qualityGateRefusedCode", () => {
  it.each(["timeout", "network", "out_of_memory", "killed_by_signal:SIGKILL", "no_output"])(
    "an install that failed on %s is no refusal",
    (reason) => {
      expect(qualityGateRefusedCode([install(hostMessage(reason))])).toBe(false);
    },
  );

  it("an install that failed on the code refuses it", () => {
    expect(qualityGateRefusedCode([install(hostMessage("missing_package"))])).toBe(true);
    expect(qualityGateRefusedCode([install(hostMessage("peer_conflict"))])).toBe(true);
  });

  it("a code failure next to a tooling install still refuses the code", () => {
    expect(
      qualityGateRefusedCode([
        install(hostMessage("timeout", 124)),
        { check: "typecheck", passed: false, repairable: true, exitCode: 2, output: "TS2322" },
      ]),
    ).toBe(true);
  });

  it("keeps the earlier rules: advisory and `repairable: false` are no refusal, no results is none", () => {
    expect(
      qualityGateRefusedCode([
        { check: "build", passed: false, repairable: false, exitCode: 1, output: "ENOSPC" },
        { check: "lint", passed: false, advisory: true, exitCode: 0, output: "warning" },
      ]),
    ).toBe(false);
    expect(qualityGateRefusedCode(null)).toBe(false);
    expect(qualityGateRefusedCode(undefined)).toBe(false);
    expect(qualityGateRefusedCode([])).toBe(false);
  });
});
