// @vitest-environment node
/**
 * SM-225: `toolingInstallFailureKind` reads the preview host's thrown install
 * error («<command> failed with exit code <n> (<reason>[ after <reason>])»).
 * This contract runs the host's own failure path and feeds its message to the
 * reader, so a changed host message turns red here instead of turning every
 * tooling install into a code error again.
 *
 * Lives beside `verify/` rather than in it: it binds two owners (the host and
 * the gate reader) and runs host code.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { toolingInstallFailureKind } from "./verify/gate-code-refusal";

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(__dirname, "../../..");

type InstallResult = {
  passed: boolean;
  exitCode: number | null;
  durationMs: number;
  output: string;
  failureReason?: string;
  primaryFailureReason?: string;
};
type HostInstall = {
  runInstallCommand: (workspaceDir: string, previewSessionId: string, filesJson: Record<string, string>) => Promise<unknown>;
  setBootInstallRunnersForTesting: (params?: { installRunner?: () => Promise<InstallResult> }) => void;
};

const FILES = { "package.json": JSON.stringify({ dependencies: { next: "16.0.0", react: "19", "react-dom": "19" } }) };

let dataDir = "";
let previousDataDir: string | undefined;
let host: HostInstall;

beforeAll(() => {
  dataDir = mkdtempSync(path.join(tmpdir(), "sm225-host-"));
  previousDataDir = process.env.PREVIEW_HOST_DATA_DIR;
  process.env.PREVIEW_HOST_DATA_DIR = dataDir;
  host = require(path.join(repoRoot, "preview-host/src/runtime/package-install.js")) as HostInstall;
});
afterEach(() => host.setBootInstallRunnersForTesting());
afterAll(() => {
  if (previousDataDir === undefined) delete process.env.PREVIEW_HOST_DATA_DIR;
  else process.env.PREVIEW_HOST_DATA_DIR = previousDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

async function hostInstallError(result: Omit<InstallResult, "passed" | "durationMs">, name: string): Promise<string> {
  host.setBootInstallRunnersForTesting({ installRunner: async () => ({ passed: false, durationMs: 1, ...result }) });
  const workspace = mkdtempSync(path.join(dataDir, `${name}-`));
  const error = await host.runInstallCommand(workspace, `ps_${name}`, FILES).then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
}

describe("SM-225: the host's install error and the gate's reader agree", () => {
  it.each([
    ["timeout", undefined, "timeout"],
    ["network", undefined, "network"],
    ["out_of_memory", undefined, "out_of_memory"],
    ["killed_by_signal:SIGKILL", undefined, "killed_by_signal"],
    ["no_output", undefined, "no_output"],
    // The deciding attempt is the first reason; a fallback's reason follows «after».
    ["timeout", "network", "timeout"],
  ] as const)("reads the host's %s install (after %s) as our tooling", async (reason, prior, kind) => {
    const message = await hostInstallError(
      { exitCode: 1, output: "", failureReason: reason, ...(prior ? { primaryFailureReason: prior } : {}) },
      `tool-${kind}-${prior ?? "first"}`,
    );
    expect(toolingInstallFailureKind({ check: "install", passed: false, exitCode: 1, output: message })).toBe(kind);
  });

  it.each(["peer_conflict", "missing_package", "unknown"])("reads the host's %s install as the code's", async (reason) => {
    const message = await hostInstallError({ exitCode: 1, output: "", failureReason: reason }, `code-${reason}`);
    expect(toolingInstallFailureKind({ check: "install", passed: false, exitCode: 1, output: message })).toBeNull();
  });

  // The guest path builds the same message in its own code.
  it("keeps the guest runtime's install error in the same format", () => {
    const hostSource = readFileSync(path.join(repoRoot, "preview-host/src/runtime/package-install.js"), "utf8");
    const guestSource = readFileSync(path.join(repoRoot, "preview-host/src/runtime/machine-runtime.js"), "utf8");
    const format = '`${install.logLabel} failed with exit code ${installResult.exitCode ?? "unknown"} (${failureReason}${priorReason})`';
    expect(hostSource).toContain(format);
    expect(guestSource).toContain(format);
  });
});
