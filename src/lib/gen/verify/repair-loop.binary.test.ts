import { beforeEach, describe, expect, it, vi } from "vitest";

// FOTO F3: without a targeted bundle the fixer used to get the whole project,
// binary files' base64 included, and its answer replaced the project as it
// stood. Same mocks as repair-loop.outcome.test.ts.
const runLlmFixer = vi.hoisted(() => vi.fn());
const devLogAppend = vi.hoisted(() => vi.fn());
const appendErrorLogEvent = vi.hoisted(() => vi.fn());
const validateGeneratedCode = vi.hoisted(() =>
  vi.fn(async () => ({ valid: true, errors: [], fileErrors: new Map<string, string[]>() })),
);
vi.mock("@/lib/gen/autofix/llm-fixer", () => ({ runLlmFixer }));
vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend }));
vi.mock("@/lib/logging/error-log-rag", () => ({ appendErrorLogEvent }));
vi.mock("@/lib/gen/retry/validate-syntax", () => ({ validateGeneratedCode }));

import { RepairLedger } from "@/lib/gen/autofix/llm-repair-gate";
import { parseCodeProject, serializeCodeProject } from "@/lib/gen/parser";
import type { CodeFile } from "@/lib/gen/parser";
import { runRepairLoop, type RepairMethod } from "./repair-loop";

const page: CodeFile = {
  path: "app/page.tsx",
  language: "tsx",
  content: `export default function Page() {\n  return <main><h1>Acme</h1></main>;\n}`,
};
const photo: CodeFile = {
  path: "public/bilder/foto-1.webp",
  language: "binary",
  content: `base64:${"UklGRmhlcm8".repeat(400)}=`,
};
const font: CodeFile = {
  path: "public/fonts/brand.woff2",
  language: "binary",
  content: `base64:${"d09GMgABAAAA".repeat(300)}`,
};
const binaries = [photo, font];
const project = serializeCodeProject([page, ...binaries]);

// The fixer answers with the page edited and every binary path written as text.
function fixerAnswer(input: string) {
  const files = parseCodeProject(input).files.map((file) =>
    file.path === page.path
      ? { ...file, content: file.content.replace("Acme", "Acme Inc") }
      : binaries.some((binary) => binary.path === file.path)
        ? { ...file, content: "<svg/>" }
        : file);
  return {
    fixedContent: serializeCodeProject(files),
    fixedFiles: files.map((file) => file.path),
    missingFiles: [],
    incompleteFiles: [],
    partial: false,
    success: true,
    aborted: false,
    durationMs: 1,
  };
}

async function repair(failure: { check: string; exitCode: number; output: string }, enableTargetedRepair: boolean, initialContent = project) {
  const promote = vi.fn(async (_content: string, method: RepairMethod) => ({ promoted: method === "llm" }));
  const result = await runRepairLoop({ initialContent, failedOutputs: [failure], contextLines: [], maxLlmPasses: 1,
    llmTimeoutMs: 1_000, enableTargetedRepair, chatId: "c", repairScopeId: "s", repairLedger: new RepairLedger(),
    onAttemptPromotion: promote });
  const llmCandidate = promote.mock.calls.find(([, method]) => method === "llm")?.[0];
  return { result, llmCandidate, fixerInput: String(runLlmFixer.mock.calls[0]?.[0] ?? "") };
}

const gateOnPage = { check: "typecheck", exitCode: 1, output: "app/page.tsx(2,10): error TS2322: Type 'number' is not assignable to type 'string'." };
const gateWithoutFile = { check: "build", exitCode: 1, output: "Build failed because of an unknown problem." };

describe("runRepairLoop — binary files (FOTO F3)", () => {
  beforeEach(() => {
    runLlmFixer.mockReset().mockImplementation(async (input: string) => fixerAnswer(input));
    devLogAppend.mockReset();
    validateGeneratedCode.mockClear();
  });

  it.each([
    ["targeting is off", gateOnPage, false, [page.path]],
    ["no file is named", gateWithoutFile, true, []],
  ] as const)("shows the fixer one line per binary file and keeps their bytes when %s", async (_label, failure, targeted, required) => {
    const { result, llmCandidate, fixerInput } = await repair(failure, targeted);
    expect(result).toMatchObject({ promoted: true, method: "llm" });
    // r2-20: in the whole-project bundle the fixer must return the broken files
    // only, never every file it was shown (the binary lines included).
    const options = runLlmFixer.mock.calls[0]?.[2] as { requiredFiles?: string[] } | undefined;
    expect(options?.requiredFiles ?? []).toEqual(required);
    expect(fixerInput).not.toContain("base64:");
    for (const binary of binaries) expect(fixerInput).toContain(`[binary file ${binary.path}: `);
    expect(fixerInput).toContain("<h1>Acme</h1>");
    const files = new Map(parseCodeProject(llmCandidate ?? "").files.map((file) => [file.path, file.content]));
    for (const binary of binaries) expect(files.get(binary.path)).toBe(binary.content);
    expect(files.get(page.path)).toContain("Acme Inc");
  });

  it("keeps the whole project with its binary lines in the retry after an aborted attempt", async () => {
    runLlmFixer.mockReset()
      .mockResolvedValueOnce({ ...fixerAnswer(project), fixedFiles: [], success: false, aborted: true })
      .mockImplementationOnce(async (input: string) => fixerAnswer(input));
    const { llmCandidate } = await repair(gateOnPage, false);
    expect(runLlmFixer).toHaveBeenCalledTimes(2);
    const retryInput = String(runLlmFixer.mock.calls[1]?.[0]);
    expect(retryInput).not.toContain("base64:");
    for (const binary of binaries) expect(retryInput).toContain(`[binary file ${binary.path}: `);
    const files = new Map(parseCodeProject(llmCandidate ?? "").files.map((file) => [file.path, file.content]));
    for (const binary of binaries) expect(files.get(binary.path)).toBe(binary.content);
  });

  it("leaves a text-only project's fixer input as the whole project", async () => {
    // Not in the serializer's own form, so a rebuilt bundle would show.
    const textOnly = `${serializeCodeProject([page])}\n\n\n${serializeCodeProject([{ path: "lib/site.ts", language: "ts", content: "export const site = 1;" }])}`;
    const { result, fixerInput } = await repair(gateOnPage, false, textOnly);
    expect(result).toMatchObject({ promoted: true, method: "llm" });
    expect(fixerInput).toBe(textOnly);
  });
});
