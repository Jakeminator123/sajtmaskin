import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveBuildSpec } from "@/lib/gen/build-spec";
import { buildOrchestrationContract } from "@/lib/gen/orchestration-contract";
import type { GenerationFinalizeInput } from "@/lib/gen/generation-input-package";
import type { RoutePlan } from "@/lib/gen/route-plan";
import * as fastPath from "./fast-path";
import * as chatRepo from "@/lib/db/chat-repository-pg";

// runner.ts importerar chat-repository-pg → db/client.ts transitivt.
vi.mock("@/lib/db/client", () => ({
  getDb: () => {
    throw new Error("getDb() not used in change-not-applied tests");
  },
  isBuildPhase: () => true,
}));

const { finalizeAndSaveVersion } = await import("./runner");
const { ChangeNotAppliedError } = await import("./errors");
const { SITE_EFFECTS_KEPT_NOTE } = await import("../turn-summary");

function input(generationMode: "init" | "followUp"): GenerationFinalizeInput {
  const routePlan: RoutePlan = {
    provenance: { primarySource: "prompt", sources: ["prompt"] },
    siteType: "one-page",
    reason: "explicit empty route plan",
    routes: [],
  };
  const preGenerationContracts = {
    contracts: { dataMode: "none" as const, integrations: [], envVars: [] },
    unresolvedDecisions: [],
  };
  const buildSpec = deriveBuildSpec({
    prompt: "Ta bort den stora bilden överst",
    buildIntent: "website",
    generationMode,
    resolvedScaffold: null,
    routePlan,
    preGenerationContracts,
  });
  return {
    buildSpec,
    routePlan,
    orchestrationContract: buildOrchestrationContract({ buildSpec, routePlan, resolvedScaffold: null }),
    resolvedScaffold: null,
    lineageHash: "change-not-applied",
    variantId: null,
    dossierSelection: { selected: [], poolSize: 0, byCapability: {} },
    preGenerationContracts,
    removedCapabilities: [],
    removedDossierIds: [],
  };
}

// Nattbygge 27 (2026-12-09): vakten backade page.tsx, och det sparade
// projektet var basen fil för fil.
const base = [
  { path: "app/page.tsx", language: "tsx", content: "export default function Page() { return <main><SurveyMap /></main>; }" },
  { path: "components/survey-illustrations.tsx", language: "tsx", content: "export function SurveyMap() { return <svg />; }" },
];
const reverted = [{ file: "app/page.tsx", droppedElements: [{ kind: "svg-block", label: "inline SVG illustration" }] }];

function prepared(
  files: typeof base,
  rejectedStructural: typeof reverted,
  pinnedFiles?: Array<{ path: string; digest: string; restored: boolean }>,
) {
  return {
    contentForVersion: files.map((file) => "```tsx file=" + file.path + "\n" + file.content + "\n```").join("\n"),
    filesJson: JSON.stringify(files), preflightResult: { postMergeFixes: [], previewStart: { canStartPreview: true } },
    preflightIssues: [], preflightFileCount: files.length, previewBlockingReason: null, finalizedFilesForPreview: files,
    scaffoldRetry: null, verifierBlockingFindings: [], rejectedShrinks: [], rejectedStructural,
    selectedDossierEnvKeys: [], crossFileStubs: [], stepTelemetry: {}, repairLedger: { exportInvocations: () => [] },
    ...(pinnedFiles && { pinnedFiles }),
  } as never;
}

describe("a follow-up whose every change the guards reverted (ägarbeslut 2026-12-10)", () => {
  const stop = new Error("mocked version writer boundary");
  afterEach(() => vi.restoreAllMocks());

  function run(overrides: {
    files?: typeof base;
    rejectedStructural?: typeof reverted;
    generationMode?: "init" | "followUp";
    previousFiles?: typeof base | undefined;
    targetVersionId?: string;
    pinnedFiles?: Array<{ path: string; digest: string; restored: boolean }>;
  } = {}) {
    vi.spyOn(fastPath, "runFinalizeFastPath").mockResolvedValue(
      prepared(overrides.files ?? base, overrides.rejectedStructural ?? reverted, overrides.pinnedFiles));
    const addMessage = vi.spyOn(chatRepo, "addMessage").mockResolvedValue({ id: "msg_receipt" } as never);
    const logGeneration = vi.spyOn(chatRepo, "logGeneration").mockResolvedValue({} as never);
    const create = vi.spyOn(chatRepo, "addAssistantMessageAndCreateDraftVersion").mockRejectedValue(stop);
    const update = vi.spyOn(chatRepo, "addAssistantMessageAndUpdateExistingVersion").mockRejectedValue(stop);
    const result = finalizeAndSaveVersion({
      accumulatedContent: "Jag tog bort illustrationen.", chatId: "chat_reverted", model: "gpt-5.4",
      resolvedScaffold: null, urlMap: {}, startedAt: Date.now(), runAutofix: false,
      generationInput: input(overrides.generationMode ?? "followUp"),
      previousFiles: "previousFiles" in overrides ? overrides.previousFiles : base,
      previousVersionId: "ver_base",
      ...(overrides.targetVersionId ? { targetVersionId: overrides.targetVersionId, repairPassIndex: 1 } : {}),
    });
    return { result, addMessage, logGeneration, create, update };
  }

  it("saves only the receipt and creates no version", async () => {
    const { result, addMessage, logGeneration, create, update } = run();
    const error = await result.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ChangeNotAppliedError);
    expect(error).toMatchObject({
      chatId: "chat_reverted",
      messageId: "msg_receipt",
      baseVersionId: "ver_base",
      reason: "Ändringsskyddet stoppade den eftersom den tog bort en illustration, och jag kunde inte bekräfta att du bad om det.",
    });
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(addMessage).toHaveBeenCalledTimes(1);
    const [chatId, role, content] = addMessage.mock.calls[0];
    expect([chatId, role]).toEqual(["chat_reverted", "assistant"]);
    expect(content).toContain("Jag kunde inte genomföra ändringen. Sajten är kvar som förut.");
    // Operators still see the failed run; its LLM rows keep the chat and run.
    expect(logGeneration).toHaveBeenCalledWith("chat_reverted", "gpt-5.4", expect.anything(), expect.any(Number),
      false, expect.stringContaining("change_not_applied"));
  });

  it.each([
    ["a saved change", { files: [{ ...base[0], content: "export default function Page() { return <main />; }" }, base[1]] }],
    ["no guard revert", { rejectedStructural: [] }],
    ["an unknown base", { previousFiles: undefined }],
    ["a first build", { generationMode: "init" as const }],
  ])("still creates a version for %s", async (_label, overrides) => {
    const { result, addMessage, create } = run(overrides);
    await expect(result).rejects.toBe(stop);
    expect(create).toHaveBeenCalledTimes(1);
    expect(addMessage).not.toHaveBeenCalled();
  });

  // L4 PR G: finalize puts the base's `lib/site-effects.ts` back over a
  // follow-up's rewrite. When that was the follow-up's only change, the saved
  // project is its base file for file: no copy of the base, no charge.
  describe("the pinned effect list", () => {
    const effects = { path: "lib/site-effects.ts", language: "ts", content: "export const siteEffects = [];" };
    const withEffects = [...base, effects];
    const restoredPin = [{ path: "lib/site-effects.ts", digest: "e".repeat(64), restored: true }];

    it("a follow-up whose only change was put back saves only the receipt", async () => {
      const { result, addMessage, create, update } = run({
        files: withEffects, previousFiles: withEffects, rejectedStructural: [], pinnedFiles: restoredPin });
      const error = await result.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ChangeNotAppliedError);
      expect(error).toMatchObject({ baseVersionId: "ver_base", reason: SITE_EFFECTS_KEPT_NOTE });
      expect(create).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      const content = String(addMessage.mock.calls[0]?.[2]);
      expect(content).toContain(`Jag kunde inte genomföra ändringen. Sajten är kvar som förut. ${SITE_EFFECTS_KEPT_NOTE}`);
      // The note is said once.
      expect(content.split(SITE_EFFECTS_KEPT_NOTE)).toHaveLength(2);
    });

    it.each([
      ["another saved change", { files: [{ ...base[0], content: "export default function Page() { return <main />; }" }, base[1], effects] }],
      ["a pin that was not put back", { pinnedFiles: [{ ...restoredPin[0]!, restored: false }] }],
    ])("still creates a version with %s", async (_label, overrides) => {
      const { result, addMessage, create } = run({
        files: withEffects, previousFiles: withEffects, rejectedStructural: [], pinnedFiles: restoredPin, ...overrides });
      await expect(result).rejects.toBe(stop);
      expect(create).toHaveBeenCalledTimes(1);
      expect(addMessage).not.toHaveBeenCalled();
    });
  });

  it("still updates the target version on a repair pass", async () => {
    const { result, addMessage, update, create } = run({ targetVersionId: "ver_repair" });
    await expect(result).rejects.toBe(stop);
    expect(update).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(addMessage).not.toHaveBeenCalled();
  });
});
