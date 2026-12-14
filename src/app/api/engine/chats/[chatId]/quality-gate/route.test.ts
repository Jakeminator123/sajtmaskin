import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getEngineVersionForChatByIdForRequest = vi.hoisted(() => vi.fn());
const getRequestUserId = vi.hoisted(() => vi.fn());
const getVersionFiles = vi.hoisted(() => vi.fn());
const getVersionFilesSnapshot = vi.hoisted(() => vi.fn());
const getChat = vi.hoisted(() => vi.fn());
const automaticRepair = vi.hoisted(() => vi.fn());
const isPreferredHeadVersion = vi.hoisted(() => vi.fn());
const getVersionById = vi.hoisted(() => vi.fn());
const checkTier3ReadinessForVersion = vi.hoisted(() => vi.fn());
const markVersionVerifying = vi.hoisted(() => vi.fn());
const markVersionSupersededByRepair = vi.hoisted(() => vi.fn());
const promoteVersion = vi.hoisted(() => vi.fn());
const failVersionVerification = vi.hoisted(() => vi.fn());
const acquireVersionLease = vi.hoisted(() => vi.fn());
const releaseVersionLease = vi.hoisted(() => vi.fn());
const resetVersionVerificationToPending = vi.hoisted(() => vi.fn());
const createEngineVersionErrorLogs = vi.hoisted(() => vi.fn());
const buildExportableProject = vi.hoisted(() => vi.fn());
const isQualityGateConfigured = vi.hoisted(() => vi.fn());
const isQualityGateDisabledByEnv = vi.hoisted(() => vi.fn());
const exportableToQualityGateFiles = vi.hoisted(() => vi.fn());
const maybeAnalyzeVisualQAForPassedExportable = vi.hoisted(() => vi.fn());
const describeQualityGateVerification = vi.hoisted(() => vi.fn());
const runQualityGateChecks = vi.hoisted(() => vi.fn());
const qualityGateAllPassed = vi.hoisted(() => vi.fn());
const buildServerVerifyQualityGateMeta = vi.hoisted(() => vi.fn());
const compactVisualQAForQualityGateLog = vi.hoisted(() => vi.fn());
const assertPromoteAllowed = vi.hoisted(() => vi.fn());
const recordQualityGatePassedForCurrentContent = vi.hoisted(() => vi.fn());
const settleGenerationBillingAfterVerification = vi.hoisted(() => vi.fn());
const QualityGateUnavailableError = vi.hoisted(
  () =>
    class QualityGateUnavailableError extends Error {
      retryable: boolean;
      constructor(message: string, retryable: boolean) {
        super(message);
        this.name = "QualityGateUnavailableError";
        this.retryable = retryable;
      }
    },
);

// Pass-through the rate limiter so the suite is deterministic regardless of how
// many requests the tests fire (the real in-memory limiter otherwise starts
// returning 429 after ~a dozen calls in a single run).
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: unknown, _key: unknown, fn: () => unknown) => fn(),
}));

vi.mock("@/lib/tenant", () => ({
  getEngineVersionForChatByIdForRequest,
  getRequestUserId,
}));

vi.mock("@/lib/db/promote-guard", () => ({
  assertPromoteAllowed,
}));

vi.mock("@/lib/db/services/generation-telemetry", () => ({
  recordQualityGatePassedForCurrentContent,
}));

vi.mock("@/lib/db/services/version-errors", () => ({
  createEngineVersionErrorLogs,
}));

vi.mock("@/lib/db/services/generation-billing", () => ({
  settleGenerationBillingAfterVerification,
}));

vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
}));

vi.mock("@/lib/gen/version-manager", () => ({
  getVersionFiles,
  getVersionFilesSnapshot,
}));

vi.mock("@/lib/logging/event-bus-subscribers", () => ({}));
vi.mock("@/lib/logging/event-bus-error-log-sink", () => ({}));
vi.mock("@/lib/gen/verify/server-verify/repair-execution", () => ({ tryServerRepairLoop: automaticRepair }));

vi.mock("@/lib/db/chat-repository-pg", () => ({
  getPreferredVersion: async (chatId: string) => {
    const scoped = await getEngineVersionForChatByIdForRequest.mock.results.at(-1)?.value;
    const versionId = scoped?.version.id;
    return await isPreferredHeadVersion(chatId, versionId) ? { id: versionId } : { id: "newer-version" };
  },
  getLatestVersion: vi.fn(),
  getChat,
  failVersionVerification,
  isPreferredHeadVersion,
  getVersionById,
  markVersionVerifying,
  markVersionSupersededByRepair,
  promoteVersion,
  acquireVersionLease,
  releaseVersionLease,
  resetVersionVerificationToPending,
}));

vi.mock("@/lib/gen/verify/tier3-readiness", () => ({
  checkTier3ReadinessForVersion,
  serverOwnedF3ReadinessParams: (input: {
    versionId: string;
    chatId: string;
    parentVersionId: string | null;
    filesRevision: string | null;
    preloadedFiles: unknown;
    orchestrationSnapshot: unknown;
    projectId: string | null;
    previewIdentity?: unknown;
  }) => ({
    versionId: input.versionId,
    chatId: input.chatId,
    parentVersionId: input.parentVersionId,
    requireF2Parent: true,
    filesRevision: input.filesRevision,
    preloadedFiles: input.preloadedFiles,
    productPostcheckVersionId: input.parentVersionId ?? undefined,
    orchestrationSnapshot: input.orchestrationSnapshot,
    projectId: input.projectId,
    previewIdentity: input.previewIdentity ?? undefined,
  }),
}));

vi.mock("@/lib/gen/export/build-exportable-project", () => ({
  buildExportableProject,
  chatUsesVerbatimRepo: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/lib/gen/verify/preview-quality-gate", () => ({
  QUALITY_GATE_COMMANDS: {
    typecheck: "node ./node_modules/typescript/bin/tsc --noEmit",
    lint: "node ./node_modules/eslint/bin/eslint.js . --format stylish --no-color",
    build: "node ./node_modules/next/dist/bin/next build",
  },
  QUALITY_GATE_SETUP_HINT: "hint",
  QualityGateNotConfiguredError: class QualityGateNotConfiguredError extends Error {},
  QualityGateUnavailableError,
  describeQualityGateVerification,
  exportableToQualityGateFiles,
  isQualityGateConfigured,
  isQualityGateDisabledByEnv,
  maybeAnalyzeVisualQAForPassedExportable,
  runQualityGateChecks,
  runQualityGateOnExportable: async (input: { chatId: string; versionId: string; exportable: unknown; checks: unknown }) => {
    if (!isQualityGateConfigured()) return null;
    return runQualityGateChecks({ chatId: input.chatId, versionId: input.versionId,
      files: exportableToQualityGateFiles(input.exportable), checks: input.checks });
  },
  qualityGateAllPassed,
}));

vi.mock("@/lib/gen/verify/server-verify-log-meta", () => ({
  buildServerVerifyQualityGateMeta,
  compactVisualQAForQualityGateLog,
  collectLintAdvisories: (results: { check: string; advisory?: boolean }[]) => results.filter((r) => r.check === "lint" && r.advisory === true),
}));

import { POST } from "./route";
import {
  DESIGN_PREVIEW_QUALITY_GATE_CHECKS,
  INTEGRATIONS_BUILD_QUALITY_GATE_CHECKS,
} from "@/lib/gen/verify/quality-gate-checks";

describe("POST quality-gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getChat.mockReset().mockImplementation(async () => (await getEngineVersionForChatByIdForRequest.mock.results.at(-1)?.value)?.chat);
    getVersionFiles.mockReset().mockResolvedValue([{ path: "app/page.tsx", content: "export default function Page() { return null; }", language: "tsx" }]);
    getVersionFilesSnapshot.mockReset().mockImplementation(async (versionId: string) => {
      const files = await getVersionFiles(versionId);
      if (!files) return null;
      const scoped = await getEngineVersionForChatByIdForRequest.mock.results.at(-1)?.value;
      return { files, filesJson: JSON.stringify(files), filesRevision: scoped?.version.files_revision ?? "rev-current",
        lifecycleStage: scoped?.version.lifecycle_stage ?? "design", parentVersionId: scoped?.version.parent_version_id ?? null,
        editKind: scoped?.version.edit_kind ?? null, verificationState: "pending", releaseState: "draft", verificationSummary: null };
    });
    getRequestUserId.mockResolvedValue("user-1");
    isPreferredHeadVersion.mockResolvedValue(true);
    getVersionById.mockResolvedValue({ id: "ver-f2", chat_id: "chat-1" });
    checkTier3ReadinessForVersion.mockResolvedValue({
      ready: true,
      ok: true,
      spec: { requirements: [] },
    });
    markVersionVerifying.mockResolvedValue({ id: "ver-1" });
    markVersionSupersededByRepair.mockResolvedValue({ id: "ver-1" });
    createEngineVersionErrorLogs.mockResolvedValue([]);
    failVersionVerification.mockResolvedValue({ id: "ver-1" });
    promoteVersion.mockResolvedValue({ id: "ver-1" });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    resetVersionVerificationToPending.mockResolvedValue({ id: "ver-1" });
    assertPromoteAllowed.mockResolvedValue({ allowed: true });
    recordQualityGatePassedForCurrentContent.mockResolvedValue(true);
    maybeAnalyzeVisualQAForPassedExportable.mockReturnValue(undefined);
    describeQualityGateVerification.mockReturnValue("Automatic verification passed.");
    isQualityGateDisabledByEnv.mockReturnValue(false);
  });

  it("does not expose unexpected internal errors", async () => {
    const res = await POST(new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ versionId: "ver-1" }),
    }), {
      params: Promise.reject(new Error("database host: secret.internal")),
    });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Quality gate failed" });
  });

  it.each([
    ["chatId", "x".repeat(201), { versionId: "ver-1" }],
    ["versionId", "chat-1", { versionId: "x".repeat(201) }],
  ])("rejects an oversized %s before user or tenant lookup", async (_field, chatId, body) => {
    const res = await POST(
      new Request("http://localhost/api", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ chatId }) },
    );

    expect(res.status).toBe(400);
    expect(getRequestUserId).not.toHaveBeenCalled();
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
  });
  afterEach(() => expect(automaticRepair).not.toHaveBeenCalled());

  it("maps a null helper result to 501/pending, not a product failure", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({ chat: { id: "chat-1" }, version: { id: "ver-1" } });
    buildExportableProject.mockImplementation(async (files) => files);
    isQualityGateConfigured.mockReset().mockReturnValueOnce(true).mockReturnValueOnce(false);
    const res = await POST(new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ versionId: "ver-1" }),
    }), { params: Promise.resolve({ chatId: "chat-1" }) });
    expect(res.status).toBe(501);
    expect(await res.json()).toMatchObject({ code: "quality_gate_disabled" });
    expect(resetVersionVerificationToPending).toHaveBeenCalledWith("ver-1", undefined, "run-1");
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(runQualityGateChecks).not.toHaveBeenCalled();
  });

  it("uses lifecycle, parent, raw revision and chat context read after lease, not the tenant pre-read", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({ chat: { id: "chat-1", project_id: "old-project" },
      version: { id: "ver-1", lifecycle_stage: "design", parent_version_id: "old-parent", files_revision: "old" } });
    const files = [{ path: "app/page.tsx", content: "canonical", language: "tsx" }];
    getVersionFilesSnapshot.mockResolvedValue({ files, filesJson: JSON.stringify(files, null, 2), filesRevision: "canonical-revision",
      lifecycleStage: "integrations", parentVersionId: "canonical-parent", editKind: null,
      verificationState: "pending", releaseState: "draft", verificationSummary: null });
    getChat.mockResolvedValue({ project_id: "new-project", orchestration_snapshot: { canonical: true } });
    buildExportableProject.mockImplementation(async (inputFiles) => inputFiles);
    exportableToQualityGateFiles.mockReturnValue([{ name: "app/page.tsx", content: "canonical" }]);
    isQualityGateConfigured.mockReset().mockReturnValue(true);
    runQualityGateChecks.mockResolvedValue({ results: [{ check: "build", passed: true, exitCode: 0, output: "" }],
      verifyLaneDurationMs: 1, firstFailureCheck: null, jobStartedAt: null, jobFinishedAt: null });
    qualityGateAllPassed.mockReturnValue(true);
    const res = await POST(new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ versionId: "ver-1" }),
    }), { params: Promise.resolve({ chatId: "chat-1" }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ passed: true, promoted: true });
    expect(getVersionFilesSnapshot.mock.invocationCallOrder[0]).toBeGreaterThan(acquireVersionLease.mock.invocationCallOrder[0]);
    expect(getChat.mock.invocationCallOrder[0]).toBeGreaterThan(acquireVersionLease.mock.invocationCallOrder[0]);
    expect(checkTier3ReadinessForVersion).toHaveBeenCalledWith(expect.objectContaining({
      preloadedFiles: files, filesRevision: "canonical-revision", parentVersionId: "canonical-parent",
      projectId: "new-project", orchestrationSnapshot: { canonical: true },
    }));
    expect(runQualityGateChecks.mock.calls[0][0].checks).toEqual([...INTEGRATIONS_BUILD_QUALITY_GATE_CHECKS]);
    expect(getVersionFilesSnapshot).toHaveBeenCalledTimes(1);
  });

  it("rejects guests before reading version state or starting verifier work", async () => {
    getRequestUserId.mockResolvedValue("guest:session-1");

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", gate: "designPreview" }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({
      success: false,
      requiresAuth: true,
    });
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
    expect(getVersionFiles).not.toHaveBeenCalled();
    expect(runQualityGateChecks).not.toHaveBeenCalled();
  });

  it("rejects an empty checks array before touching verify dependencies", async () => {
    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: [] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("Validation failed");
    expect(JSON.stringify(body.details)).toContain("At least one quality gate check is required.");
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
    expect(getVersionFiles).not.toHaveBeenCalled();
    expect(runQualityGateChecks).not.toHaveBeenCalled();
  });

  it("enforces tenant/chat version ownership before deterministic ReleaseGate", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue(null);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver-foreign",
          gate: "integrationsBuild",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Version not found for chat" });
    expect(getVersionFiles).not.toHaveBeenCalled();
    expect(runQualityGateChecks).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
  });

  it("rejects direct integrationsBuild on an F2 design row", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-f2", lifecycle_stage: "design" },
    });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver-f2",
          gate: "integrationsBuild",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "integrations_version_required",
    });
    expect(checkTier3ReadinessForVersion).not.toHaveBeenCalled();
    expect(runQualityGateChecks).not.toHaveBeenCalled();
  });

  it("keeps direct integrationsBuild behind shared env readiness", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", project_id: "project-1", orchestration_snapshot: null },
      version: {
        id: "ver-f3",
        lifecycle_stage: "integrations",
        parent_version_id: "ver-f2",
      },
    });
    checkTier3ReadinessForVersion.mockResolvedValue({
      ok: false,
      reason: "missing_env",
      spec: { requirements: [] },
      readiness: {
        ready: false,
        missingByIntegration: [
          { key: "clerk", name: "Clerk", missing: ["CLERK_SECRET_KEY"] },
        ],
      },
    });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver-f3",
          gate: "integrationsBuild",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(412);
    expect(await res.json()).toMatchObject({
      error: "tier3_env_not_ready",
      parentVersionId: "ver-f2",
    });
    expect(runQualityGateChecks).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    // R7: durable observation hangs on the design parent, not the F3 fork.
    expect(createEngineVersionErrorLogs).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          chatId: "chat-1",
          versionId: "ver-f2",
          category: "f3-readiness:missing-env",
          level: "info",
          meta: expect.objectContaining({
            source: "quality-gate",
            f3VersionId: "ver-f3",
            missingByIntegration: [
              { key: "clerk", name: "Clerk", missing: ["CLERK_SECRET_KEY"] },
            ],
          }),
        }),
      ],
      expect.objectContaining({ lockTimeoutMs: expect.any(Number) }),
    );
  });

  it("keeps direct integrationsBuild behind the F2 parent Product Postcheck", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
      version: {
        id: "ver-f3",
        lifecycle_stage: "integrations",
        parent_version_id: "ver-f2",
      },
    });
    checkTier3ReadinessForVersion.mockResolvedValue({
      ok: false,
      reason: "product_postcheck_blocked",
      verdict: "blocked",
      retryable: false,
    });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver-f3",
          gate: "integrationsBuild",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "product_postcheck_blocked",
      parentVersionId: "ver-f2",
    });
    expect(checkTier3ReadinessForVersion).toHaveBeenCalledWith(
      expect.objectContaining({ productPostcheckVersionId: "ver-f2" }),
    );
    expect(runQualityGateChecks).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
  });

  it("(f) server-F3 med pending postcheck promoverar inte", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
      version: {
        id: "ver-f3",
        lifecycle_stage: "integrations",
        parent_version_id: "ver-f2",
      },
    });
    checkTier3ReadinessForVersion.mockResolvedValue({
      ok: false,
      reason: "product_postcheck_pending",
      verdict: "pending",
      retryable: true,
    });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver-f3",
          gate: "integrationsBuild",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "product_postcheck_pending",
      ready: false,
      retryable: true,
      verdict: "pending",
      parentVersionId: "ver-f2",
    });
    expect(runQualityGateChecks).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(markVersionVerifying).not.toHaveBeenCalled();
  });

  it("marks the result superseded when a newer version exists before state mutation", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([{ path: "app/page.tsx", content: "export default function Page(){}" }]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([{ path: "app/page.tsx", content: "export default function Page(){}" }]);
    exportableToQualityGateFiles.mockReturnValue([{ name: "app/page.tsx", content: "export default function Page(){}" }]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(false);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.superseded).toBe(true);
    expect(body.promoted).toBe(false);
    expect(markVersionSupersededByRepair).toHaveBeenCalledWith("ver-1", null, "run-1");
    expect(promoteVersion).not.toHaveBeenCalled();
    // 2026-07 early supersede: the expensive VM verify lane must never run for
    // a version a newer one already replaced — settle before markVersionVerifying.
    expect(runQualityGateChecks).not.toHaveBeenCalled();
    expect(markVersionVerifying).not.toHaveBeenCalled();
  });

  it("does not treat a failed newer head as preferred — the usable version stays the gate target", async () => {
    // Wiring test: when `isPreferredHeadVersion` says this row is still the
    // usable head, the gate must not supersede. The selection rule itself
    // (failed F3 vs passed F2) is locked in `engine-version-lifecycle.test.ts`.
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([{ path: "app/page.tsx", content: "export default function Page(){}" }]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([{ path: "app/page.tsx", content: "export default function Page(){}" }]);
    exportableToQualityGateFiles.mockReturnValue([{ name: "app/page.tsx", content: "export default function Page(){}" }]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.superseded).not.toBe(true);
    expect(markVersionSupersededByRepair).not.toHaveBeenCalled();
    expect(runQualityGateChecks).toHaveBeenCalled();
  });

  it("does NOT early-short-circuit as superseded when the lease-guarded settle writes no row (Bugbot false-green)", async () => {
    // The early settle is lease-guarded (versionWriteWhere(id, runId)); it
    // returns null when the lease no longer owns the row. Claiming
    // `superseded: true` regardless left verification_state non-terminal while
    // the API reported a terminal state — a false-green. The fix falls through
    // to the real lane instead of short-circuiting on a write that never landed.
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([{ path: "app/page.tsx", content: "export default function Page(){}" }]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([{ path: "app/page.tsx", content: "export default function Page(){}" }]);
    exportableToQualityGateFiles.mockReturnValue([{ name: "app/page.tsx", content: "export default function Page(){}" }]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(false);
    // The EARLY lease-guarded settle writes no row (guard mismatch) → null.
    markVersionSupersededByRepair.mockResolvedValueOnce(null);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(200);
    // The early false-green path is gone: because the guarded write returned
    // null, the route did NOT short-circuit — it ran the real verify lane.
    expect(runQualityGateChecks).toHaveBeenCalledTimes(1);
    expect(markVersionVerifying).toHaveBeenCalled();
    // The late lane sees the version is no longer latest: its green checks
    // must not surface as a pass for a superseded version.
    const body = await res.json();
    expect(body.superseded).toBe(true);
    expect(body.passed).toBe(false);
  });

  it("SAJTMASKIN_DISABLE_QUALITY_GATE: short-circuits the F2 lane without promoting or mutating state", async () => {
    isQualityGateDisabledByEnv.mockReturnValue(true);
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1", lifecycle_stage: "design" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    // Codex P1 on #573: a skipped gate must NEVER read as verified — no
    // promotion, no `passed:true`; the version stays untouched (pending).
    expect(body).toMatchObject({
      passed: false,
      disabled: true,
      skipped: true,
      promoted: false,
    });
    // No verify lane, no "verifying" spinner, no superseded mutation, and
    // no verification-state mutation of ANY kind.
    expect(runQualityGateChecks).not.toHaveBeenCalled();
    expect(markVersionVerifying).not.toHaveBeenCalled();
    expect(markVersionSupersededByRepair).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    // Durable trace: one warning log row records that the gate was skipped.
    // Bounded row-lock wait (M#el2): the route's own diagnostics writes must
    // pass lockTimeoutMs so lease contention degrades fast instead of blocking
    // to the global statement_timeout.
    expect(createEngineVersionErrorLogs).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          versionId: "ver-1",
          level: "warning",
          category: "quality-gate:disabled-skip",
        }),
      ],
      { lockTimeoutMs: expect.any(Number) },
    );
    // Lease still released.
    expect(releaseVersionLease).toHaveBeenCalledWith("ver-1", "run-1");
  });

  it("SAJTMASKIN_DISABLE_QUALITY_GATE: never auto-promotes a fileless version (404)", async () => {
    isQualityGateDisabledByEnv.mockReturnValue(true);
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1", lifecycle_stage: "design" },
    });
    getVersionFiles.mockResolvedValue([]);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(404);
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(runQualityGateChecks).not.toHaveBeenCalled();
  });

  it("SAJTMASKIN_DISABLE_QUALITY_GATE: never disables the F3 integrations ReleaseGate", async () => {
    isQualityGateDisabledByEnv.mockReturnValue(true);
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", project_id: "project-1", orchestration_snapshot: null },
      version: {
        id: "ver-f3",
        lifecycle_stage: "integrations",
        parent_version_id: "ver-f2",
      },
    });
    getVersionById.mockResolvedValue({ id: "ver-f2", chat_id: "chat-1" });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    checkTier3ReadinessForVersion.mockResolvedValue({
      ready: true,
      ok: true,
      spec: { requirements: [] },
    });
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [
        { check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 },
        { check: "build", passed: true, exitCode: 0, output: "", durationMs: 20 },
      ],
      verifyLaneDurationMs: 30,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.030Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-f3", gate: "integrationsBuild" }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(200);
    // The F3 ReleaseGate still runs the authoritative build lane despite the flag.
    expect(runQualityGateChecks).toHaveBeenCalled();
    expect(runQualityGateChecks.mock.calls[0][0].checks).toEqual([
      ...INTEGRATIONS_BUILD_QUALITY_GATE_CHECKS,
    ]);
  });

  it("marks the version failed and returns passed:false when the promote guard blocks", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);
    // Finalize verifier flagged blocking findings → guard refuses promotion.
    assertPromoteAllowed.mockResolvedValue({
      allowed: false,
      signal: "verifier_failed",
      reason: "finalize quality gate = verifier_failed",
    });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    // A blocked row must never call promote, and must read as not-green.
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(failVersionVerification).toHaveBeenCalledWith(
      "ver-1",
      expect.stringContaining("promotion was blocked"),
      "run-1",
    );
    expect(body.passed).toBe(false);
    expect(body.vmGatePassed).toBe(true);
    expect(body.promotionBlocked).toBe(true);
    expect(body.promotionBlockedReason).toBe("finalize_quality_gate_failed");
  });

  it("returns passed:false + promoteError (not a verifier block) on a transient promote failure", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);
    // Guard allows, but the promote write fails transiently (DB hiccup/race).
    assertPromoteAllowed.mockResolvedValue({ allowed: true });
    promoteVersion.mockResolvedValue(null);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    expect(promoteVersion).toHaveBeenCalledWith("ver-1", expect.any(String), "run-1");
    // Transient failure must NOT be mislabeled as a verifier block.
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(body.passed).toBe(false);
    expect(body.promoteError).toBe(true);
    expect(body.promoted).toBe(false);
    expect(body.promotionBlocked).toBeUndefined();
  });

  it("returns an actionable non-retryable hold when the primitive detects an integration migration", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);
    assertPromoteAllowed.mockResolvedValue({ allowed: true });
    promoteVersion.mockResolvedValue("integration_migration_required");

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(409);
    expect(res.headers.get("Retry-After")).toBeNull();
    expect(await res.json()).toMatchObject({
      code: "integration_migration_required",
      retryable: false,
      promoted: false,
    });
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(createEngineVersionErrorLogs).not.toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          level: "info",
          message: expect.stringContaining("Quality gate passed"),
        }),
      ]),
    );
  });

  it("M#vlane2/BB#299: retries a transient promote statement-timeout, then promotes without failing the version", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-07-13T06:00:00.000Z",
      jobFinishedAt: "2026-07-13T06:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);
    assertPromoteAllowed.mockResolvedValue({ allowed: true });
    // First promote UPDATE dies on the prod-incident statement_timeout, then the
    // bounded retry succeeds. This must NOT leave the row false-red.
    const timeoutErr = Object.assign(
      new Error("canceling statement due to statement timeout"),
      { code: "57014" },
    );
    promoteVersion
      .mockRejectedValueOnce(timeoutErr)
      .mockResolvedValueOnce({ id: "ver-1" });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    // The transient timeout was retried (2 attempts) and succeeded.
    expect(promoteVersion).toHaveBeenCalledTimes(2);
    expect(promoteVersion).toHaveBeenLastCalledWith("ver-1", expect.any(String), "run-1");
    // A retried-then-successful promote must read green, never false-red.
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(body.passed).toBe(true);
    expect(body.promoted).toBe(true);
    expect(body.promoteError).toBeUndefined();
  });

  it("M#vlane2/BB#299: gives up after bounded promote retries on a persistent transient timeout (promoteError, not false-red)", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-07-13T06:00:00.000Z",
      jobFinishedAt: "2026-07-13T06:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);
    assertPromoteAllowed.mockResolvedValue({ allowed: true });
    // Every attempt times out → exhaust the bounded retries and surface a
    // retryable promoteError. The row is NEVER marked failed (no false-red).
    promoteVersion.mockRejectedValue(
      Object.assign(new Error("canceling statement due to statement timeout"), {
        code: "57014",
      }),
    );

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    // 1 initial attempt + 2 retries = 3 total.
    expect(promoteVersion).toHaveBeenCalledTimes(3);
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(body.passed).toBe(false);
    expect(body.promoteError).toBe(true);
    expect(body.promoted).toBe(false);
    expect(body.promotionBlocked).toBeUndefined();
  });

  it("promotes a clean passed gate when the guard allows it", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);
    // Guard allows promotion (default mock returns a truthy promoted row).
    promoteVersion.mockResolvedValue({ id: "ver-1" });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    expect(promoteVersion).toHaveBeenCalledWith("ver-1", expect.any(String), "run-1");
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(body.passed).toBe(true);
    expect(body.promotionBlocked).toBeUndefined();
    expect(body.promoteError).toBeUndefined();
    // TOCTOU fix: the fileset is read EXACTLY ONCE under the lease and threaded
    // to readiness/export/verify — no pre-lease read and no leased re-read.
    expect(getVersionFiles).toHaveBeenCalledTimes(1);
  });

  it("fails closed (retryable) without promoting or failing when the guard is indeterminate (B08)", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);
    // Guard could not read the finalize signal (DB error) → indeterminate.
    // Not staleRevision — must NOT stamp / re-check (DB blip ≠ content mismatch).
    assertPromoteAllowed.mockResolvedValue({
      allowed: false,
      indeterminate: true,
      reason: "promote guard signal unavailable: db timeout",
    });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    // Fail closed: no promotion. Fail safe: not terminally failed either.
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(recordQualityGatePassedForCurrentContent).not.toHaveBeenCalled();
    expect(body.passed).toBe(false);
    expect(body.vmGatePassed).toBe(true);
    expect(body.promoteError).toBe(true);
    expect(body.promoteGuardUnavailable).toBe(true);
    expect(body.promotionBlocked).toBeUndefined();
    // Opted into fail-closed reads.
    expect(assertPromoteAllowed).toHaveBeenCalledWith(
      "ver-1",
      undefined,
      { onReadError: "indeterminate" },
    );
  });

  it("promotes after a bounded staleRevision reassess when files mutated post-verdict (prod 2026-08-05)", async () => {
    // Acceptance: normalize/validate mutate files_json after finalize stamped
    // preflight_passed for revision A → guard says staleRevision → route stamps
    // a fresh verdict for current content, re-checks once, and promotes.
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){ /* fixed */ }" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){ /* fixed */ }" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){ /* fixed */ }" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);
    assertPromoteAllowed
      .mockResolvedValueOnce({
        allowed: false,
        indeterminate: true,
        staleRevision: true,
        reason:
          "promote guard signal describes another content revision (verdikt 241b9ad7 = preflight_passed, innehåll 385a8813) — kör gaten igen",
      })
      .mockResolvedValueOnce({ allowed: true });
    recordQualityGatePassedForCurrentContent.mockResolvedValue(true);
    promoteVersion.mockResolvedValue({ id: "ver-1" });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    expect(recordQualityGatePassedForCurrentContent).toHaveBeenCalledTimes(1);
    expect(recordQualityGatePassedForCurrentContent).toHaveBeenCalledWith("ver-1");
    expect(assertPromoteAllowed).toHaveBeenCalledTimes(2);
    expect(promoteVersion).toHaveBeenCalledWith("ver-1", expect.any(String), "run-1");
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(body.passed).toBe(true);
    expect(body.promoted).toBe(true);
    expect(body.promoteGuardUnavailable).toBeUndefined();
    expect(body.promotionBlocked).toBeUndefined();
  });

  it("never re-assesses a stale verdict that was itself blocking (false-green counterexample)", async () => {
    // The guard classifies a revision mismatch BEFORE it checks whether the
    // verdict blocks, so a `verifier_failed` for revision A looks exactly like a
    // `preflight_passed` for A once the post-check lane mutates the files to B.
    // Stamping a fresh pass there would promote a version the finalize verifier
    // REJECTED, using only the VM lane as evidence. Stay deferred + retryable.
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);
    assertPromoteAllowed.mockResolvedValue({
      allowed: false,
      indeterminate: true,
      staleRevision: true,
      staleSignal: "verifier_failed",
      staleSignalBlocking: true,
      reason:
        "promote guard signal describes another content revision (verdikt 241b9ad7 = verifier_failed, innehåll 385a8813) — kör gaten igen",
    });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    // No stamp, no second guard read, no promotion — and no terminal fail
    // either (the mismatch is retryable, not a verdict about this content).
    expect(recordQualityGatePassedForCurrentContent).not.toHaveBeenCalled();
    expect(assertPromoteAllowed).toHaveBeenCalledTimes(1);
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(body.promoted).toBe(false);
    expect(body.promoteGuardUnavailable).toBe(true);
  });

  it("never promotes on an explicit verifier_failed (false-green counterexample)", async () => {
    // Motprov: a matching verifier_failed must still terminal-block. Without
    // this, "stamp pass + promote on any indeterminate" would green the red
    // acceptance test above while reintroducing false-green.
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);
    assertPromoteAllowed.mockResolvedValue({
      allowed: false,
      signal: "verifier_failed",
      reason: "finalize quality gate = verifier_failed",
    });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    expect(recordQualityGatePassedForCurrentContent).not.toHaveBeenCalled();
    expect(assertPromoteAllowed).toHaveBeenCalledTimes(1);
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(failVersionVerification).toHaveBeenCalledWith(
      "ver-1",
      expect.stringContaining("promotion was blocked"),
      "run-1",
    );
    expect(body.passed).toBe(false);
    expect(body.promotionBlocked).toBe(true);
    expect(body.promoted).toBe(false);
  });

  it("fails closed (retryable) when the guard itself throws", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);
    // Guard throws unexpectedly → route .catch must fail closed, not open.
    assertPromoteAllowed.mockRejectedValue(new Error("boom"));

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(body.passed).toBe(false);
    expect(body.promoteError).toBe(true);
    expect(body.promoteGuardUnavailable).toBe(true);
  });

  it("returns 409 version_busy when another job holds the version lease (Plan C)", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    // Another verify/repair run already owns the active lease.
    acquireVersionLease.mockResolvedValue(null);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.code).toBe("version_busy");
    // No state mutation or gate run when the lock is held elsewhere.
    expect(markVersionVerifying).not.toHaveBeenCalled();
    expect(runQualityGateChecks).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
  });

  it("fails closed with a retryable 503 (lease_unavailable) when acquiring the lease throws — never reaches readiness/verify (TOCTOU)", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
      version: {
        id: "ver-1",
        lifecycle_stage: "integrations",
        parent_version_id: "ver-f2",
      },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    // A thrown acquire (DB error) must NOT fall through as if the lease were held
    // (the historic fail-open let a stale pre-lease snapshot promote).
    acquireVersionLease.mockRejectedValue(new Error("db connection reset"));

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver-1",
          gate: "integrationsBuild",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.code).toBe("lease_unavailable");
    expect(body.retryable).toBe(true);
    // Fail-closed: the lease gate runs FIRST, so a thrown acquire short-circuits
    // before the file read, the readiness check, verify and any state mutation —
    // and never releases a lease that was never taken.
    expect(getVersionFiles).not.toHaveBeenCalled();
    expect(checkTier3ReadinessForVersion).not.toHaveBeenCalled();
    expect(markVersionVerifying).not.toHaveBeenCalled();
    expect(runQualityGateChecks).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(releaseVersionLease).not.toHaveBeenCalled();
  });

  it("a throw BEFORE the verify lane (export step) returns retryable 503 without false-RED, and still releases the lease", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    // Transient failure during export — the verify lane never evaluated the
    // code, so the version must NOT be marked failed (granska-svärm F1 on the
    // TOCTOU fix: the widened try/catch previously false-REDed this case).
    buildExportableProject.mockRejectedValue(new Error("disk full"));

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.code).toBe("quality_gate_unavailable");
    expect(body.retryable).toBe(true);
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(markVersionVerifying).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(releaseVersionLease).toHaveBeenCalledWith("ver-1", "run-1");
  });

  it("releases the lease when the F3 readiness check bails (412) after acquire", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
      version: {
        id: "ver-1",
        lifecycle_stage: "integrations",
        parent_version_id: "ver-f2",
      },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    checkTier3ReadinessForVersion.mockResolvedValue({
      ok: false,
      reason: "missing_env",
      readiness: { missingByIntegration: { stripe: ["STRIPE_SECRET_KEY"] } },
    });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", gate: "integrationsBuild" }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(412);
    // The lease was taken before readiness, so the early 412 return must
    // still release it (finally-block contract).
    expect(releaseVersionLease).toHaveBeenCalledWith("ver-1", "run-1");
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  it("TOCTOU core: the exported/verified fileset is the SAME lease-protected read that fed readiness", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
      version: {
        id: "ver-1",
        lifecycle_stage: "integrations",
        parent_version_id: "ver-f2",
      },
    });
    const snapshotFiles = [
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ];
    getVersionFiles.mockResolvedValue(snapshotFiles);
    isQualityGateConfigured.mockReturnValue(true);
    checkTier3ReadinessForVersion.mockResolvedValue({
      ready: true,
      ok: true,
      spec: { requirements: [] },
    });
    buildExportableProject.mockResolvedValue(snapshotFiles);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    // Real runQualityGateChecks response shape (Codex P1 on #504): a stub
    // shape made the handler throw before promotion while the test stayed
    // green because it discarded the response — the assertions below must
    // prove the FULL readiness→verify→promote path ran on the same snapshot.
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    describeQualityGateVerification.mockReturnValue("ok");
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    maybeAnalyzeVisualQAForPassedExportable.mockResolvedValue(null);
    isPreferredHeadVersion.mockResolvedValue(true);
    assertPromoteAllowed.mockResolvedValue({ allowed: true });
    promoteVersion.mockResolvedValue({ id: "ver-1" });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", gate: "integrationsBuild" }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    // The full readiness→verify→promote path actually ran and succeeded —
    // otherwise the fileset assertions below could pass on a handler that
    // threw before promotion (Codex P1 on #504).
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.passed).toBe(true);
    expect(body.promoted).toBe(true);
    expect(promoteVersion).toHaveBeenCalled();
    // One read under the lease…
    expect(getVersionFiles).toHaveBeenCalledTimes(1);
    // …fed byte-identically to BOTH the readiness gate and the export step.
    expect(checkTier3ReadinessForVersion).toHaveBeenCalledWith(
      expect.objectContaining({ preloadedFiles: snapshotFiles }),
    );
    expect(buildExportableProject).toHaveBeenCalledWith(snapshotFiles, {
      verbatimRepo: false,
    });
  });

  it("returns a retryable 503 (NOT failed) when the verify lane is unreachable", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    // Preview-host unreachable (network/timeout/HTTP) → typed, retryable error.
    runQualityGateChecks.mockRejectedValue(
      new QualityGateUnavailableError("fetch failed", true),
    );

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.code).toBe("quality_gate_unavailable");
    expect(body.retryable).toBe(true);
    // An unreachable gate verified nothing — it must NOT false-RED the version.
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    // The optimistic `verifying` transition is reverted to `pending` so the
    // readiness watchdog can't later false-RED a row with no running job.
    expect(resetVersionVerificationToPending).toHaveBeenCalledWith(
      "ver-1",
      undefined,
      "run-1",
    );
    // The distributed lease is still released in the `finally`.
    expect(releaseVersionLease).toHaveBeenCalledWith("ver-1", "run-1");
  });

  it("forces the F3 integrations build+lint lane even when the client posts the typecheck-only design lane (M#p4qg)", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
      // F3 / integrations row: lifecycle_stage is the server-owned source of truth.
      version: {
        id: "ver-1",
        lifecycle_stage: "integrations",
        parent_version_id: "ver-f2",
      },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Client unconditionally posts the typecheck-only DESIGN_PREVIEW lane.
        body: JSON.stringify({
          versionId: "ver-1",
          checks: ["typecheck"],
        }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(200);
    // Server-authoritative override: the F3 row is verified on the full
    // integrations build lane (typecheck + build; lint borttagen ur den
    // blockerande lanen 2026-07-22), NOT typecheck-only — the client can no
    // longer downgrade an F3 version to a false-green gate.
    expect(runQualityGateChecks).toHaveBeenCalledTimes(1);
    const f3Checks = runQualityGateChecks.mock.calls[0][0].checks;
    expect(f3Checks).toEqual([...INTEGRATIONS_BUILD_QUALITY_GATE_CHECKS]);
    expect(f3Checks).toContain("build");
    expect(f3Checks).not.toEqual(["typecheck"]);
  });

  it("runs direct integrationsBuild only on an F3 fork and promotes after shared readiness passes", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: {
        id: "chat-1",
        project_id: "project-1",
        orchestration_snapshot: { selectedDossierIds: ["openai-chat"] },
      },
      version: {
        id: "ver-1",
        lifecycle_stage: "integrations",
        parent_version_id: "ver-f2",
      },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver-1",
          gate: "integrationsBuild",
          checks: ["typecheck"],
          // Unknown client lineage metadata must never affect gate selection.
          lineageHash: "client-controlled-lineage",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(200);
    expect(runQualityGateChecks.mock.calls[0][0].checks).toEqual([
      "typecheck",
      "build",
    ]);
    expect(promoteVersion).toHaveBeenCalledTimes(1);
    expect(runQualityGateChecks.mock.invocationCallOrder[0]).toBeLessThan(
      promoteVersion.mock.invocationCallOrder[0],
    );
    // TOCTOU fix: the lease is acquired BEFORE the readiness check runs, so both
    // readiness and the verify/promote all evaluate one lease-protected snapshot.
    expect(acquireVersionLease.mock.invocationCallOrder[0]).toBeLessThan(
      checkTier3ReadinessForVersion.mock.invocationCallOrder[0],
    );
    // Readiness is fed the SAME fileset the route read once under the lease.
    expect(checkTier3ReadinessForVersion).toHaveBeenCalledWith({
      versionId: "ver-1",
      chatId: "chat-1",
      parentVersionId: "ver-f2",
      requireF2Parent: true,
      filesRevision: "rev-current",
      productPostcheckVersionId: "ver-f2",
      orchestrationSnapshot: { selectedDossierIds: ["openai-chat"] },
      projectId: "project-1",
      preloadedFiles: [{ path: "app/page.tsx", content: "export default function Page(){}" }],
      previewIdentity: undefined,
    });
    expect(await res.json()).toMatchObject({ passed: true, promoted: true });
  });

  it("forces F2 to typecheck-only even when the client requests lint/build", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1", lifecycle_stage: "design" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 }],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.010Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["lint", "build"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(200);
    expect(runQualityGateChecks).toHaveBeenCalledTimes(1);
    const f2Checks = runQualityGateChecks.mock.calls[0][0].checks;
    expect(f2Checks).toEqual([...DESIGN_PREVIEW_QUALITY_GATE_CHECKS]);
  });

  it("F2 render-first: a typecheck-only failure is advisory — promotes (not failed), no auto-repair (#330)", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1", lifecycle_stage: "design" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    // Typecheck failed, but `next dev` renders JS despite TS type errors.
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: false, exitCode: 2, output: "TS2339", durationMs: 12 }],
      verifyLaneDurationMs: 12,
      firstFailureCheck: "typecheck",
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.012Z",
    });
    qualityGateAllPassed.mockReturnValue(false);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);
    assertPromoteAllowed.mockResolvedValue({ allowed: true });
    promoteVersion.mockResolvedValue({ id: "ver-1" });

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    // Advisory: promote instead of fail; client sees passed:true so no repair,
    // but vmGatePassed:false + designAdvisory keep it from reading solid-green.
    expect(promoteVersion).toHaveBeenCalledWith("ver-1", expect.any(String), "run-1");
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(body.passed).toBe(true);
    expect(body.vmGatePassed).toBe(false);
    expect(body.designAdvisory).toBe(true);
    expect(body.advisoryChecks).toEqual(["typecheck"]);
    expect(body.checks).toEqual([
      expect.objectContaining({
        check: "typecheck",
        passed: false,
        advisory: true,
        exitCode: 2,
      }),
    ]);
  });

  it("deterministic F3 integrationsBuild keeps a typecheck failure hard and never promotes", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
      version: {
        id: "ver-1",
        lifecycle_stage: "integrations",
        parent_version_id: "ver-f2",
      },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [
        {
          check: "typecheck",
          passed: false,
          exitCode: 2,
          output: "app/page.tsx(1,1): error TS2339: Property missing",
          durationMs: 12,
        },
      ],
      verifyLaneDurationMs: 12,
      firstFailureCheck: "typecheck",
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.012Z",
    });
    qualityGateAllPassed.mockReturnValue(false);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver-1",
          gate: "integrationsBuild",
          checks: ["typecheck"],
        }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    expect(runQualityGateChecks.mock.calls[0][0].checks).toEqual([
      ...INTEGRATIONS_BUILD_QUALITY_GATE_CHECKS,
    ]);
    expect(failVersionVerification).toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(body.passed).toBe(false);
    expect(body.promoted).toBe(false);
    expect(body.designAdvisory).toBeUndefined();
    expect(body.checks?.[0]).toEqual(
      expect.objectContaining({
        check: "typecheck",
        passed: false,
      }),
    );
    expect(body.checks?.[0]?.advisory).toBeUndefined();
  });

  it("F3 promotes warning-only lint as advisory without failing the gate", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
      version: {
        id: "ver-1",
        lifecycle_stage: "integrations",
        parent_version_id: "ver-f2",
      },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [
        { check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 5 },
        {
          check: "lint",
          passed: true,
          advisory: true,
          repairable: false,
          warningCount: 2,
          errorCount: 0,
          exitCode: 0,
          output: "2 warnings",
          durationMs: 5,
        },
        { check: "build", passed: true, exitCode: 0, output: "", durationMs: 20 },
      ],
      verifyLaneDurationMs: 30,
      firstFailureCheck: null,
      jobStartedAt: "2026-07-13T10:00:00.000Z",
      jobFinishedAt: "2026-07-13T10:00:00.030Z",
    });
    qualityGateAllPassed.mockReturnValue(true);
    buildServerVerifyQualityGateMeta.mockReturnValue({});

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(promoteVersion).toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(body).toMatchObject({
      passed: true,
      promoted: true,
      qualityGateAdvisory: true,
      advisoryChecks: ["lint"],
    });
  });

  it.each(["build", "lint"] as const)(
    "deterministic F3 integrationsBuild keeps %s failure hard and never promotes",
    async (failedCheck) => {
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
        version: {
          id: "ver-1",
          lifecycle_stage: "integrations",
          parent_version_id: "ver-f2",
        },
      });
      getVersionFiles.mockResolvedValue([
        { path: "app/page.tsx", content: "export default function Page(){}" },
      ]);
      isQualityGateConfigured.mockReturnValue(true);
      buildExportableProject.mockResolvedValue([
        { path: "app/page.tsx", content: "export default function Page(){}" },
      ]);
      exportableToQualityGateFiles.mockReturnValue([
        { name: "app/page.tsx", content: "export default function Page(){}" },
      ]);
      runQualityGateChecks.mockResolvedValue({
        results: [
          {
            check: failedCheck,
            passed: false,
            exitCode: 1,
            output: `${failedCheck} failed`,
            durationMs: 12,
          },
        ],
        verifyLaneDurationMs: 12,
        firstFailureCheck: failedCheck,
        jobStartedAt: "2026-04-13T10:00:00.000Z",
        jobFinishedAt: "2026-04-13T10:00:00.012Z",
      });
      qualityGateAllPassed.mockReturnValue(false);
      buildServerVerifyQualityGateMeta.mockReturnValue({});
      isPreferredHeadVersion.mockResolvedValue(true);

      const res = await POST(
        new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            versionId: "ver-1",
            gate: "integrationsBuild",
          }),
        }),
        { params: Promise.resolve({ chatId: "chat-1" }) },
      );
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(failVersionVerification).toHaveBeenCalled();
      expect(promoteVersion).not.toHaveBeenCalled();
      expect(body).toMatchObject({ passed: false, promoted: false });
    },
  );

  it("F2 defensively treats an unexpected host build failure as hard", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1", lifecycle_stage: "design" },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    // The server requests typecheck-only, but an unexpected extra host result
    // must still never be advisory-promoted.
    runQualityGateChecks.mockResolvedValue({
      results: [
        { check: "typecheck", passed: true, exitCode: 0, output: "", durationMs: 10 },
        { check: "build", passed: false, exitCode: 1, output: "build error", durationMs: 40 },
      ],
      verifyLaneDurationMs: 50,
      firstFailureCheck: "build",
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.050Z",
    });
    qualityGateAllPassed.mockReturnValue(false);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId: "ver-1", checks: ["typecheck", "build"] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    expect(runQualityGateChecks.mock.calls[0][0].checks).toEqual(["typecheck"]);
    expect(failVersionVerification).toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(body.passed).toBe(false);
    expect(body.designAdvisory).toBeUndefined();
  });

  it("F3: a typecheck failure stays HARD (never advisory)", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
      version: {
        id: "ver-1",
        lifecycle_stage: "integrations",
        parent_version_id: "ver-f2",
      },
    });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    isQualityGateConfigured.mockReturnValue(true);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    exportableToQualityGateFiles.mockReturnValue([
      { name: "app/page.tsx", content: "export default function Page(){}" },
    ]);
    runQualityGateChecks.mockResolvedValue({
      results: [{ check: "typecheck", passed: false, exitCode: 2, output: "TS2339", durationMs: 12 }],
      verifyLaneDurationMs: 12,
      firstFailureCheck: "typecheck",
      jobStartedAt: "2026-04-13T10:00:00.000Z",
      jobFinishedAt: "2026-04-13T10:00:00.012Z",
    });
    qualityGateAllPassed.mockReturnValue(false);
    buildServerVerifyQualityGateMeta.mockReturnValue({});
    isPreferredHeadVersion.mockResolvedValue(true);

    const res = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver-1",
          gate: "integrationsBuild",
          checks: ["typecheck"],
        }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    const body = await res.json();
    expect(res.status).toBe(200);
    expect(failVersionVerification).toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(body.passed).toBe(false);
    expect(body.designAdvisory).toBeUndefined();
  });

  // D04: the route settles the version while it holds the lease, and passes
  // on the gate's own verdict: `rejected` for a check the code failed,
  // `our_fault` when only our tooling failed or our code crashed after the
  // lane started. A gate that is not configured stops nothing.
  describe("settlement after the gate (D04)", () => {
    const send = () => POST(new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ versionId: "ver-1" }),
    }), { params: Promise.resolve({ chatId: "chat-1" }) });

    beforeEach(() => {
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
        version: { id: "ver-1", lifecycle_stage: "design" },
      });
      buildExportableProject.mockImplementation(async (files) => files);
      exportableToQualityGateFiles.mockReturnValue([{ name: "app/page.tsx", content: "x" }]);
      buildServerVerifyQualityGateMeta.mockReturnValue({});
    });

    it("passes on a hard failure as the gate's rejection, before the lease is released", async () => {
      isQualityGateConfigured.mockReset().mockReturnValue(true);
      runQualityGateChecks.mockResolvedValue({
        results: [{ check: "build", passed: false, exitCode: 1, output: "build error", durationMs: 40 }],
        verifyLaneDurationMs: 40, firstFailureCheck: "build", jobStartedAt: null, jobFinishedAt: null,
      });
      qualityGateAllPassed.mockReturnValue(false);

      expect((await send()).status).toBe(200);
      expect(failVersionVerification).toHaveBeenCalled();
      expect(settleGenerationBillingAfterVerification).toHaveBeenCalledExactlyOnceWith({
        chatId: "chat-1", versionId: "ver-1", userId: "user-1",
        quickVerificationTerminal: true, quickVerificationRevision: "rev-current", qualityGateVerdict: "rejected",
      });
      expect(settleGenerationBillingAfterVerification.mock.invocationCallOrder[0]).toBeLessThan(
        releaseVersionLease.mock.invocationCallOrder[0]!);
    });

    it("passes on our fault when only tooling checks failed, never a rejection", async () => {
      isQualityGateConfigured.mockReset().mockReturnValue(true);
      runQualityGateChecks.mockResolvedValue({
        results: [{ check: "build", passed: false, exitCode: 1, output: "npm ERR! registry", durationMs: 40,
          repairable: false, failureKind: "tooling" }],
        verifyLaneDurationMs: 40, firstFailureCheck: "build", jobStartedAt: null, jobFinishedAt: null,
      });
      qualityGateAllPassed.mockReturnValue(false);

      expect((await send()).status).toBe(200);
      // B1b on #2290: named, so the guard on our cost counts it for the build start.
      expect(settleGenerationBillingAfterVerification).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ qualityGateVerdict: "our_fault", qualityGateStopCause: "gate_tooling" }));
    });

    // SM-224: an install that failed on our own tooling, which the host marks
    // repairable, is our fault too; one that failed on the code is not. The
    // former is named, as the guard on our cost's reason (PR E).
    it.each([
      ["timeout", "our_fault", "install_tooling"],
      ["missing_package", "rejected", undefined],
    ])("passes on an install that failed with %s as %s", async (reason, verdict, cause) => {
      isQualityGateConfigured.mockReset().mockReturnValue(true);
      runQualityGateChecks.mockResolvedValue({
        results: [{ check: "install", passed: false, exitCode: 1, repairable: true, durationMs: 40,
          output: `npm install --no-audit --include=dev failed with exit code 1 (${reason})` }],
        verifyLaneDurationMs: 40, firstFailureCheck: "install", jobStartedAt: null, jobFinishedAt: null,
      });
      qualityGateAllPassed.mockReturnValue(false);

      expect((await send()).status).toBe(200);
      expect(settleGenerationBillingAfterVerification).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ qualityGateVerdict: verdict }));
      const settled = settleGenerationBillingAfterVerification.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(settled.qualityGateStopCause).toBe(cause);
    });

    it("settles a crash after the lane started as our fault, ordinary markers only, and still answers 503", async () => {
      isQualityGateConfigured.mockReset().mockReturnValue(true);
      runQualityGateChecks.mockRejectedValue(new Error("lane parser blew up"));

      expect((await send()).status).toBe(503);
      expect(failVersionVerification).toHaveBeenCalledWith("ver-1", "Automatic verification could not complete.", expect.anything());
      expect(settleGenerationBillingAfterVerification).toHaveBeenCalledExactlyOnceWith({
        chatId: "chat-1", versionId: "ver-1", userId: "user-1", qualityGateVerdict: "our_fault", ordinaryOnly: true,
      });
      expect(settleGenerationBillingAfterVerification.mock.invocationCallOrder[0]).toBeLessThan(
        releaseVersionLease.mock.invocationCallOrder[0]!);
    });

    it("passes on no verdict when the gate is not configured", async () => {
      isQualityGateConfigured.mockReset().mockReturnValueOnce(true).mockReturnValueOnce(false);

      expect((await send()).status).toBe(501);
      expect(settleGenerationBillingAfterVerification).toHaveBeenCalledOnce();
      expect(settleGenerationBillingAfterVerification.mock.calls[0]![0]).not.toHaveProperty("qualityGateVerdict");
    });

    // SM-195 (the owner's decision 2026-12-14): a direct gate on a version
    // with a saved repair awaiting acceptance would run on the files the
    // repair replaces and could stop the order with a verdict. It answers
    // 409 instead: no lane, no verdict, the version as it was.
    const gateNeverRan = () => {
      for (const untouched of [markVersionVerifying, runQualityGateChecks, failVersionVerification, promoteVersion,
        resetVersionVerificationToPending, markVersionSupersededByRepair, checkTier3ReadinessForVersion,
        settleGenerationBillingAfterVerification]) {
        expect(untouched).not.toHaveBeenCalled();
      }
    };

    it.each(["designPreview", "integrationsBuild"] as const)(
      "SM-195: a %s gate on a repair_available version: 409 before the lease, no verdict",
      async (gate) => {
        getEngineVersionForChatByIdForRequest.mockResolvedValue({
          chat: { id: "chat-1", project_id: null, orchestration_snapshot: null },
          version: { id: "ver-1", lifecycle_stage: gate === "integrationsBuild" ? "integrations" : "design",
            verification_state: "repair_available" },
        });
        isQualityGateConfigured.mockReset().mockReturnValue(true);

        const res = await POST(new Request("http://localhost/api/engine/chats/chat-1/quality-gate", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ versionId: "ver-1", gate }),
        }), { params: Promise.resolve({ chatId: "chat-1" }) });

        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({ code: "repair_awaiting_acceptance", retryable: false });
        expect(acquireVersionLease).not.toHaveBeenCalled();
        expect(getVersionFilesSnapshot).not.toHaveBeenCalled();
        gateNeverRan();
      },
    );

    it("SM-195: a repair saved between the read and the lease: 409 under the lease, which is released", async () => {
      getVersionFilesSnapshot.mockResolvedValue({ files: [{ path: "app/page.tsx", content: "x", language: "tsx" }],
        filesJson: "[]", filesRevision: "rev-current", lifecycleStage: "design", parentVersionId: null, editKind: null,
        verificationState: "repair_available", releaseState: "draft", verificationSummary: null });
      isQualityGateConfigured.mockReset().mockReturnValue(true);

      const res = await send();

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "repair_awaiting_acceptance" });
      expect(releaseVersionLease).toHaveBeenCalledWith("ver-1", "run-1");
      gateNeverRan();
    });

    it("still answers the verdict when the settlement fails", async () => {
      isQualityGateConfigured.mockReset().mockReturnValue(true);
      runQualityGateChecks.mockResolvedValue({
        results: [{ check: "build", passed: false, exitCode: 1, output: "build error", durationMs: 40 }],
        verifyLaneDurationMs: 40, firstFailureCheck: "build", jobStartedAt: null, jobFinishedAt: null,
      });
      qualityGateAllPassed.mockReturnValue(false);
      settleGenerationBillingAfterVerification.mockRejectedValueOnce(new Error("db down"));

      const res = await send();
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ passed: false });
    });
  });
});
