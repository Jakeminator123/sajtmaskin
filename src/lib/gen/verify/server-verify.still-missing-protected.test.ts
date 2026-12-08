import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * SM-034: a repair whose LLM output and fallback both lack a scaffold-protected
 * path must not persist. `reinjectProtectedPathsFromFallback` already reports
 * `stillMissing`; persist used to continue anyway.
 */

const failVersionVerification = vi.hoisted(() => vi.fn());
const saveRepairedFiles = vi.hoisted(() => vi.fn());
const markVersionRepairing = vi.hoisted(() => vi.fn());
const markVersionSupersededByRepair = vi.hoisted(() => vi.fn());
const renewVersionLease = vi.hoisted(() => vi.fn());
const getChat = vi.hoisted(() => vi.fn());
const getVersionById = vi.hoisted(() => vi.fn());
const getVersionFilesSnapshot = vi.hoisted(() => vi.fn());
const shouldPromoteAfterRepair = vi.hoisted(() => vi.fn());
const createEngineVersionErrorLogs = vi.hoisted(() => vi.fn());
const runRepairLoop = vi.hoisted(() => vi.fn());
const isRepairTargetHead = vi.hoisted(() => vi.fn());
const buildExportableProject = vi.hoisted(() => vi.fn());
const chatUsesVerbatimRepo = vi.hoisted(() => vi.fn());
const readServerRepairBudget = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/server-repair-budget", () => ({ readServerRepairBudget }));

vi.mock("@/lib/db/client", () => ({ dbConfigured: true, db: {}, pool: null }));
vi.mock("@/lib/db/chat-repository-pg", () => ({
  markVersionRepairing,
  failVersionVerification,
  saveRepairedFiles,
  getChat,
  getVersionById,
  markVersionSupersededByRepair,
  renewVersionLease,
}));
vi.mock("@/lib/gen/version-manager", () => ({ getVersionFilesSnapshot }));
vi.mock("@/lib/gen/export/build-exportable-project", () => ({
  buildExportableProject,
  chatUsesVerbatimRepo,
}));
vi.mock("@/lib/db/services/version-errors", () => ({ createEngineVersionErrorLogs }));
vi.mock("@/lib/logging/event-bus", () => ({ emit: vi.fn() }));
vi.mock("@/lib/logging/event-bus-subscribers", () => ({}));
vi.mock("@/lib/logging/event-bus-error-log-sink", () => ({}));
vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn() }));
vi.mock("@/lib/logging/error-log-rag", () => ({ appendErrorLogEvent: vi.fn() }));
vi.mock("@/lib/logging/recurring-patterns-reader", () => ({
  readRecurringPatternsForChat: () => [],
}));
vi.mock("@/lib/utils/debug", () => ({ warnLog: vi.fn() }));
vi.mock("@/lib/gen/autofix/llm-repair-gate", () => ({
  RepairLedger: class RepairLedgerStub {
    static hydrate() { return new RepairLedgerStub(); }
  },
}));
vi.mock("./preview-quality-gate", () => ({
  maybeAnalyzeVisualQAForPassedExportable: vi.fn(() => undefined),
  shouldPromoteAfterRepair,
}));
vi.mock("./repair-loop", () => ({
  runRepairLoop,
  buildGroupedRepairErrorContext: () => ({ errorManifest: [], contextLines: [] }),
  buildRepairErrorContextLines: () => [],
}));
vi.mock("./server-verify/lease", () => ({
  isRepairTargetHead,
}));
// Den riktiga katalogen under de tre fasta värdena: reparationen frågar
// `resolveAvailableModelTier` (tier-availability), som läser katalogens
// modell-id:n. Utan ANTHROPIC_API_KEY (CI) behövs hela katalogen.
vi.mock("@/lib/models/catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/models/catalog")>()),
  DEFAULT_MODEL_ID: "pro",
  LEGACY_FALLBACK_MODEL_ID: "pro",
  resolveChatModelTier: () => null,
}));
vi.mock("@/lib/models/phase-routing", () => ({
  resolvePhaseModel: () => ({ modelId: "fixer-model" }),
  resolvePhaseThinking: () => null,
}));

import { serializeCodeProject } from "@/lib/gen/parser";
import { buildVersionSnapshotSourcePart } from "@/lib/gen/context/version-snapshot-source";
import { prepareCustomerFormReplacement } from "@/lib/gen/context/customer-form-replacement";
import { tryServerRepairLoop } from "./server-verify/repair-execution";

const PROTECTED_PATH = "app/api/placeholder/route.ts";

const pageFile = {
  path: "app/page.tsx",
  content: "export default function Page(){return null}",
  language: "tsx",
};

const llmProtectedFile = {
  path: PROTECTED_PATH,
  content: "export async function GET(){return null}",
  language: "ts",
};

const fallbackWithoutProtected = [pageFile];
const llmWithProtected = [pageFile, llmProtectedFile];

const baseFilesJson = JSON.stringify(fallbackWithoutProtected);

async function driveOnePromotion(projectContent: string) {
  runRepairLoop.mockImplementation(
    async (opts: {
      onAttemptPromotion: (
        content: string,
        method: "deterministic" | "llm",
      ) => Promise<{ promoted: boolean }>;
    }) => {
      const attempt = await opts.onAttemptPromotion(projectContent, "llm");
      return {
        promoted: attempt.promoted,
        remainingErrors: 0,
        llmPasses: 1,
        method: "llm",
        earlyStopReason: null,
        improvedSyntax: false,
        noContext: false,
        errorManifest: null,
      };
    },
  );
}

beforeEach(() => {
  // Existing authenticated bootstrap, not a newly invented empty ledger.
  readServerRepairBudget.mockReset().mockImplementation(async (target: { chatId: string; versionId: string; runId: string; filesRevision: string }) => {
    expect(target).toMatchObject({ runId: "run-protected", filesRevision: "rev-protected" });
    return { status: "ready", snapshot: { scopeId: `${target.versionId}:original`, filesRevision: target.filesRevision, finalize: [], consumed: [] } };
  });
  failVersionVerification.mockReset().mockResolvedValue(null);
  saveRepairedFiles.mockReset().mockResolvedValue({
    status: "saved",
    version: { id: "ver-sm034", verification_summary: "ok", repair_available_at: null },
  });
  markVersionRepairing.mockReset().mockResolvedValue(null);
  markVersionSupersededByRepair.mockReset().mockResolvedValue(null);
    renewVersionLease.mockReset().mockResolvedValue(true);
  getChat.mockReset().mockResolvedValue(null);
  getVersionById.mockReset().mockResolvedValue(null);
  getVersionFilesSnapshot.mockReset().mockResolvedValue({
    files: fallbackWithoutProtected,
    filesJson: baseFilesJson,
    filesRevision: "rev-protected",
  });
  shouldPromoteAfterRepair.mockReset().mockResolvedValue({
    promote: true,
    results: [],
    verifyLaneDurationMs: 1,
    firstFailureCheck: null,
    jobStartedAt: null,
    jobFinishedAt: null,
  });
  createEngineVersionErrorLogs.mockReset().mockResolvedValue(undefined);
  runRepairLoop.mockReset();
  isRepairTargetHead.mockReset().mockResolvedValue(true);
  buildExportableProject.mockReset().mockImplementation(async (files: typeof pageFile[]) => files);
  chatUsesVerbatimRepo.mockReset().mockResolvedValue(false);
});

describe.each(["legacy", "structured"] as const)("repair of a %s contact replacement", (mode) => {
  it.each(["returns the form", "adds the contacts on the sibling", "rewrites the integration manifest", "keeps the approved scope"])("%s", async (attempt) => {
    const destination = "klickbara telefonnumret +1 202 555 0147 och mejlet atelje@example.org";
    const order = mode === "legacy"
      ? "Ersätt bara kontaktformuläret på startsidan med två klickbara kontaktuppgifter: telefon +1 202 555 0147 och mejl atelje@example.org."
      : "Byt ut kontaktformuläret på /ateljen mot " + destination + ".";
    const contactFormEdit = mode === "structured" ? {
      action: "replace" as const, kind: "form" as const, route: "/ateljen", instance: "kontaktformuläret",
      evidence: order, destination, contactLinks: { phone: "+1 202 555 0147", email: "atelje@example.org" },
    } : undefined;
    const home = { ...pageFile, path: mode === "structured" ? "app/ateljen/page.tsx" : pageFile.path,
      content: 'export default function Page(){return <section id="kontakt"><h2>Kontakt</h2><form><input type="email" name="customerEmail" /><button>Skicka</button></form></section>}' };
    const sibling = { ...pageFile, path: "app/kontakt/page.tsx", content: "export default function Page(){return <main>Övrig kontakt</main>}" };
    const baseline = [home, sibling];
    const manifest = { path: "sajtmaskin.integration-manifest.json", language: "json", content: '{"integrations":[]}' };
    const approved = [prepareCustomerFormReplacement(order, baseline, contactFormEdit)!.canonicalFile!, sibling, manifest];
    const reference = { versionId: "source", filesRevision: "adde08888aaaaabbbcccddeeff00440b", contactFormEdit };
    getChat.mockResolvedValue({ messages: [
      { id: "request", role: "user", chat_id: "chat-sm034", content: order },
      { id: "receipt", role: "assistant", chat_id: "chat-sm034",
        ui_parts: [buildVersionSnapshotSourcePart("ver-sm034", reference)] },
    ] });
    getVersionById.mockImplementation(async (id: string) => id === "source"
      ? { chat_id: "chat-sm034", version_number: 1, files_revision: reference.filesRevision, files_json: JSON.stringify(baseline) }
      : { chat_id: "chat-sm034", message_id: "receipt", version_number: 2 });
    const trial = attempt === "returns the form"
      ? [{ ...approved[0], content: approved[0].content.replace("</section>", '<form><button>Skicka</button></form></section>') }, sibling, manifest]
      : attempt === "adds the contacts on the sibling"
        ? [approved[0], { ...sibling, content: sibling.content.replace("</main>", '<a href="mailto:atelje@example.org">atelje@example.org</a></main>') }, manifest]
        : attempt === "rewrites the integration manifest"
          ? [approved[0], sibling, { ...manifest, content: "{}" }]
          : approved;
    await driveOnePromotion(serializeCodeProject(trial));
    chatUsesVerbatimRepo.mockResolvedValue(true);
    await tryServerRepairLoop({
      chatId: "chat-sm034", versionId: "ver-sm034", runId: "run-protected", baseFilesRevision: "rev-protected",
      codeFiles: approved, baseFilesJson: JSON.stringify(approved),
      failedOutputs: [{ check: "typecheck", exitCode: 1, output: "boom", durationMs: 10 }],
      verifyLaneDurationMs: 10, firstFailureCheck: "typecheck", jobStartedAt: null, jobFinishedAt: null,
    });
    expect(getVersionById).toHaveBeenCalledWith("source");
    expect(saveRepairedFiles).toHaveBeenCalledTimes(attempt === "keeps the approved scope" ? 1 : 0);
  });
});

describe("tryServerRepairLoop — stillMissing protected path must not persist (SM-034)", () => {
  it("does not save when LLM output and fallback both lack a usable protected path", async () => {
    // LLM emitted the path (partition drops it) and fallback cannot restore it
    // — the prod stillMissing case on a scaffold chat (verbatim is skipped).
    await driveOnePromotion(serializeCodeProject(llmWithProtected));

    await tryServerRepairLoop({
      chatId: "chat-sm034",
      versionId: "ver-sm034",
      runId: "run-protected",
      baseFilesRevision: "rev-protected",
      codeFiles: fallbackWithoutProtected,
      baseFilesJson,
      failedOutputs: [{ check: "typecheck", exitCode: 1, output: "boom", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: "typecheck",
      jobStartedAt: null,
      jobFinishedAt: null,
    });

    expect(saveRepairedFiles).not.toHaveBeenCalled();
    expect(failVersionVerification).toHaveBeenCalled();
    const failSummary = String(failVersionVerification.mock.calls[0]?.[1] ?? "");
    expect(failSummary).toContain(PROTECTED_PATH);
    expect(failSummary.toLowerCase()).toMatch(/not saved|was not saved|did not save/);
  });

  it("does not block save in verbatim mode when export injects a protected path absent from files_json", async () => {
    // Imported-repo repair starts from buildExportableProject(..., { verbatimRepo }),
    // which injects app/api/placeholder/route.ts for preview↔verify parity even
    // though that file is intentionally missing from persisted files_json.
    // The persist gate must not treat that injection as a missing scaffold file.
    chatUsesVerbatimRepo.mockResolvedValue(true);
    buildExportableProject.mockImplementation(
      async (files: Array<{ path: string }>, options?: { verbatimRepo?: boolean }) => {
        if (
          options?.verbatimRepo &&
          !files.some((file) => file.path === PROTECTED_PATH)
        ) {
          return [
            ...files,
            { path: PROTECTED_PATH, content: "injected", language: "ts" },
          ];
        }
        return files;
      },
    );
    await driveOnePromotion(serializeCodeProject(llmWithProtected));

    await tryServerRepairLoop({
      chatId: "chat-sm034",
      versionId: "ver-sm034",
      runId: "run-protected",
      baseFilesRevision: "rev-protected",
      codeFiles: fallbackWithoutProtected,
      baseFilesJson,
      failedOutputs: [{ check: "typecheck", exitCode: 1, output: "boom", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: "typecheck",
      jobStartedAt: null,
      jobFinishedAt: null,
    });

    expect(saveRepairedFiles).toHaveBeenCalled();
    expect(runRepairLoop).toHaveBeenCalledWith(
      expect.objectContaining({ verbatimRepo: true }),
    );
    const failSummaries = failVersionVerification.mock.calls.map((call) =>
      String(call[1] ?? ""),
    );
    expect(failSummaries.some((summary) => summary.includes(PROTECTED_PATH))).toBe(
      false,
    );
  });

  it("does not save when a later pass would succeed after an earlier stillMissing block", async () => {
    const llmWithoutProtected = [pageFile];
    runRepairLoop.mockImplementation(
      async (opts: {
        onAttemptPromotion: (
          content: string,
          method: "deterministic" | "llm",
        ) => Promise<{ promoted: boolean }>;
      }) => {
        const first = await opts.onAttemptPromotion(
          serializeCodeProject(llmWithProtected),
          "deterministic",
        );
        const second = await opts.onAttemptPromotion(
          serializeCodeProject(llmWithoutProtected),
          "llm",
        );
        return {
          promoted: first.promoted || second.promoted,
          remainingErrors: 0,
          llmPasses: 1,
          method: "llm",
          earlyStopReason: null,
          improvedSyntax: false,
          noContext: false,
          errorManifest: null,
        };
      },
    );

    await tryServerRepairLoop({
      chatId: "chat-sm034",
      versionId: "ver-sm034",
      runId: "run-protected",
      baseFilesRevision: "rev-protected",
      codeFiles: fallbackWithoutProtected,
      baseFilesJson,
      failedOutputs: [{ check: "typecheck", exitCode: 1, output: "boom", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: "typecheck",
      jobStartedAt: null,
      jobFinishedAt: null,
    });

    expect(saveRepairedFiles).not.toHaveBeenCalled();
    expect(failVersionVerification).toHaveBeenCalled();
    const failSummary = String(failVersionVerification.mock.calls[0]?.[1] ?? "");
    expect(failSummary).toContain(PROTECTED_PATH);
  });
});

describe("tryServerRepairLoop — omitted protected path must not vanish (SM-066)", () => {
  const iconFile = {
    path: "app/icon.svg",
    content: "<svg id='fallback-icon'/>",
    language: "svg",
  };
  const fallbackProtectedFile = {
    path: PROTECTED_PATH,
    content: "export async function GET(){return 'fallback'}",
    language: "ts",
  };
  const fallbackWithProtected = [pageFile, iconFile, fallbackProtectedFile];

  it("reinjects a never-mentioned protected path from fallback and persists it", async () => {
    await driveOnePromotion(serializeCodeProject([pageFile]));

    await tryServerRepairLoop({
      chatId: "chat-sm066",
      versionId: "ver-sm066",
      runId: "run-protected",
      baseFilesRevision: "rev-protected",
      codeFiles: fallbackWithProtected,
      baseFilesJson: JSON.stringify(fallbackWithProtected),
      failedOutputs: [{ check: "typecheck", exitCode: 1, output: "boom", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: "typecheck",
      jobStartedAt: null,
      jobFinishedAt: null,
    });

    expect(saveRepairedFiles).toHaveBeenCalled();
    const savedJson = String(saveRepairedFiles.mock.calls[0]?.[1] ?? "");
    expect(savedJson).toContain("app/icon.svg");
    expect(savedJson).toContain(PROTECTED_PATH);
    expect(savedJson).toContain("fallback-icon");
    expect(savedJson).toContain("fallback");
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  it("blocks persist when the model omits a protected path and fallback lacks it", async () => {
    await driveOnePromotion(serializeCodeProject([pageFile]));

    await tryServerRepairLoop({
      chatId: "chat-sm066",
      versionId: "ver-sm066",
      runId: "run-protected",
      baseFilesRevision: "rev-protected",
      codeFiles: fallbackWithoutProtected,
      baseFilesJson,
      failedOutputs: [{ check: "typecheck", exitCode: 1, output: "boom", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: "typecheck",
      jobStartedAt: null,
      jobFinishedAt: null,
    });

    expect(saveRepairedFiles).not.toHaveBeenCalled();
    expect(failVersionVerification).toHaveBeenCalled();
    const failSummary = String(failVersionVerification.mock.calls[0]?.[1] ?? "");
    expect(failSummary).toContain("app/icon.svg");
    expect(failSummary).toContain(PROTECTED_PATH);
    expect(failSummary.toLowerCase()).toMatch(/not saved|was not saved|did not save/);
  });
});
