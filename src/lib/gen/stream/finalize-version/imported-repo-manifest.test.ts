import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializeCodeProject, type CodeFile } from "@/lib/gen/parser";
import { runAutofixPrePhase } from "./pre-phases";
import { tryRepairPartialFileOutput } from "./partial-file";

const runLlmRepairGate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn() }));
vi.mock("@/lib/gen/autofix/llm-repair-gate", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/gen/autofix/llm-repair-gate")>(),
  runLlmRepairGate,
}));

/**
 * H12: the dependency validator has no manifest fallback, so an imported repo
 * is only safe when finalize passes `verbatimRepo`. A generated project must
 * lose a git/URL/file spec on every autofix path, repairs included.
 */
const name = () => `fake-pkg-${randomUUID()}`;

function project(dependencies: Record<string, string>): string {
  const files: CodeFile[] = [
    { path: "package.json", content: JSON.stringify({ name: "repo", dependencies }, null, 2), language: "json" },
    { path: "app/page.tsx", content: "export default function Page() { return <main>Repo</main>; }", language: "tsx" },
  ];
  return serializeCodeProject(files);
}

function prePhase(contentForVersion: string, verbatimRepo?: boolean) {
  return runAutofixPrePhase({
    runAutofix: true,
    contentForVersion,
    chatId: "imported-repo-manifest",
    model: "offline",
    resolvedScaffold: null,
    stepTelemetry: {},
    ...(verbatimRepo === undefined ? {} : { verbatimRepo }),
  });
}

function partialRepair(fixedContent: string, verbatimRepo?: boolean) {
  runLlmRepairGate.mockResolvedValueOnce({
    result: { success: true, partial: false, fixedContent, fixedFiles: ["app/page.tsx"] },
    fixerModel: "offline",
  });
  return tryRepairPartialFileOutput({
    contentForVersion: fixedContent,
    chatId: "imported-repo-manifest",
    partialFileIssues: ["app/page.tsx: partial repair snippet"],
    ...(verbatimRepo === undefined ? {} : { verbatimRepo }),
  });
}

describe("dependency validation by finalize lane (H12)", () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    runLlmRepairGate.mockReset();
    // Every fake name is unknown to npm.
    fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response("Not found", { status: 404 }),
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps an imported repo's git and file specs in the pre-phase without blocking", async () => {
    const [git, local] = [name(), name()];

    const result = await prePhase(project({ [git]: "github:org/repo", [local]: "file:../local" }), true);

    expect(result.contentForVersion).toContain(`"${git}": "github:org/repo"`);
    expect(result.contentForVersion).toContain(`"${local}": "file:../local"`);
    expect(result.previewBlockingWarnings).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps an imported repo's git and file specs after a partial-file repair", async () => {
    const [git, local] = [name(), name()];

    const result = await partialRepair(project({ [git]: "github:org/repo", [local]: "file:../local" }), true);

    expect(result.succeeded).toBe(true);
    expect(result.repairedContent).toContain(`"${git}": "github:org/repo"`);
    expect(result.repairedContent).toContain(`"${local}": "file:../local"`);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("removes a generated project's URL spec in the pre-phase and in a repair", async () => {
    const pkg = name();
    const generated = project({ [pkg]: "https://evil.example/x.tgz" });

    const pre = await prePhase(generated);
    const repaired = await partialRepair(generated);

    expect(pre.contentForVersion).not.toContain("evil.example");
    expect(repaired.repairedContent).not.toContain("evil.example");
  });
});
