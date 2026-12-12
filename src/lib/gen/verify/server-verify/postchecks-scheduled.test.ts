import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db/client", () => ({ dbConfigured: true, db: {}, pool: null }));
vi.mock("@/lib/logging/event-bus-subscribers", () => ({}));
vi.mock("@/lib/logging/event-bus-error-log-sink", () => ({}));
vi.mock("@/lib/logging/event-bus", () => ({ emit: vi.fn() }));
vi.mock("@/lib/db/promote-guard", () => ({ assertPromoteAllowed: vi.fn() }));
import * as repo from "@/lib/db/chat-repository-pg";
import * as budget from "@/lib/db/services/server-repair-budget";
import * as billing from "@/lib/db/services/generation-billing";
import * as usage from "@/lib/observability/llm-usage";
import * as versions from "@/lib/gen/version-manager";
import * as images from "../version-image-validation";
import * as preview from "@/lib/gen/preview/ensure-version-preview";
import * as sessions from "@/lib/gen/preview/session-store";
import * as telemetry from "@/lib/db/services/generation-telemetry";
import * as tier2 from "@/lib/gen/preview/tier2-config";
import * as product from "../version-product-postcheck";
import * as probes from "../product-postcheck-preview-wait";
import * as claims from "@/lib/db/services/product-postcheck-runs";
import * as gate from "../preview-quality-gate";
import * as lease from "./lease";
import { runVersionPostchecks } from "./verify-run";

/**
 * The scheduled route's own restart cap (F23 follow-up). A version whose preview stays
 * in `starting` after a reserved attempt must not be prepared and restarted by every tick.
 * Harness trimmed from postchecks.test.ts; only the resume path up to the preview wait is real.
 */
describe("scheduled restart cap in the postchecks chain", () => {
  const NOW = 1_700_000_000_000;
  const deadline = NOW + 900_000;
  const scheduled = { chatId: "c", versionId: "v", entry: "resume" as const, trigger: "schedule" as const, deadlineEpochMs: deadline };
  const builder = { chatId: "c", versionId: "v", entry: "resume" as const, deadlineEpochMs: deadline };
  const files = [{ path: "app/page.tsx", content: "export default function Page(){return null}", language: "tsx" as const }];
  let target: repo.ServerPostcheckTarget;
  let revision: string;
  const control = (scheduledRestartGate: budget.ScheduledRestartGate, scheduledRestarts = 0) =>
    ({ disposition: "eligible", scheduledRestartGate, scheduledRestarts }) as never;
  const snapshot = () => ({ files, filesJson: JSON.stringify(files), filesRevision: revision,
    lifecycleStage: "design", editKind: null, releaseState: "draft", verificationState: "pending", verificationSummary: null, parentVersionId: null });

  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW); revision = "r1";
    target = { chat: { id: "c", project_id: "p" }, userId: "u", sessionId: "s", hasBilling: true, imported: false, latest: true,
      version: { id: "v", chat_id: "c", files_revision: revision, files_json: JSON.stringify(files), lifecycle_stage: "design",
        edit_kind: null, release_state: "draft", verification_state: "pending", verification_summary: null,
        selected_dossier_env_keys: null, preview_url: null, created_at: new Date(NOW - 600_000).toISOString() } as never };
    vi.spyOn(repo, "getServerPostcheckTarget").mockImplementation(async () => ({ ...target, version: { ...target.version, files_revision: revision } }));
    vi.spyOn(versions, "getVersionFilesSnapshot").mockImplementation(async () => snapshot() as never);
    vi.spyOn(lease, "acquireVerifyLease").mockResolvedValue({ proceed: true, runId: "holder" });
    vi.spyOn(lease, "releaseVerifyLease").mockResolvedValue(undefined);
    vi.spyOn(repo, "renewVersionLease").mockResolvedValue(true);
    vi.spyOn(budget, "readServerRepairBudget").mockResolvedValue({ status: "ready", snapshot: {
      scopeId: "original", filesRevision: "r1", finalize: [], consumed: [],
      startPolicy: { stage: "design", verificationPolicy: "standard", serverVerify: { run: false, reason: "design_preview_skip_verify" },
        preview: { canStartPreview: true, hasBuildBreakingFindings: false },
        postChecks: { materializeImages: true, willRunQualityGate: false, qualityGatePlanned: false } } } });
    vi.spyOn(budget, "readServerResumeControl").mockResolvedValue({ status: "resume_control", snapshot: control("open") });
    vi.spyOn(budget, "reserveServerResumeAttempt").mockResolvedValue({ status: "resume_reserved", attemptId: 1 } as never);
    vi.spyOn(budget, "settleServerResumeAttempt").mockResolvedValue({ status: "resume_settled", snapshot: control("backoff", 1) });
    vi.spyOn(budget, "recordServerResumeHold").mockResolvedValue({ status: "resume_held" } as never);
    vi.spyOn(images, "prepareVersionImages").mockImplementation(async () => { revision = "r2";
      return { kind: "prepared", persisted: true, filesRevision: revision, materialization: null, warnings: [] }; });
    vi.spyOn(preview, "ensureVersionPreview").mockImplementation(async () => ({ ok: true, result: {
      versionId: "v", previewSessionId: "session", lifecycleToken: "token", previewUrl: "https://preview.example/c",
      filesRevision: revision, runtimeReady: false, previewMode: "dev_only", fidelityTier: 2,
      startOutcome: "recreated", bookkeepingRequired: true, previewDeadlineEpochMs: deadline } }));
    vi.spyOn(preview, "persistVersionPreviewOutcome").mockResolvedValue(true);
    vi.spyOn(sessions, "getActivePreviewSessionAsync").mockImplementation(async () => ({ versionId: "v", filesRevision: revision,
      previewSessionId: "session", lifecycleToken: "token", mutationRevision: 1 } as never));
    vi.spyOn(telemetry, "recordPreviewRuntimeOutcomeForVersion").mockResolvedValue(undefined);
    vi.spyOn(product, "runHeldVersionProductPostcheck").mockResolvedValue({ kind: "unavailable", code: "not_reached" } as never);
    vi.spyOn(probes, "readProductPostcheckPreviewProbe").mockImplementation(async () => ({ running: true, versionId: "v",
      filesRevision: revision, previewSessionId: "session", lifecycleToken: "token", mutationRevision: 1,
      readinessState: "ready", httpReady: true, previewUrl: "https://preview.example/c" }) as never);
    // The restarted preview never leaves `starting` within the wait.
    vi.spyOn(probes, "waitForProductPostcheckPreviewRunning").mockResolvedValue({ ok: false, reason: "preview_not_ready",
      lastProbe: { running: true, versionId: "v", filesRevision: "r2", readinessState: "starting", httpReady: false } } as never);
    vi.spyOn(claims, "lookupProductPostcheckRun").mockResolvedValue({ kind: "available" } as never);
    vi.spyOn(gate, "isQualityGateConfigured").mockReturnValue(true);
    vi.spyOn(tier2, "isTier2PreviewConfigured").mockReturnValue(true);
    vi.spyOn(usage, "flushPendingUsageWrites").mockResolvedValue(undefined);
    vi.spyOn(billing, "settleExistingGenerationBillingIfPresent").mockResolvedValue(null);
  });
  afterEach(() => { vi.restoreAllMocks(); lease.inflight.clear(); });

  it("a scheduled wake reserves as scheduled; the builder wake keeps its one-argument reservation", async () => {
    expect(await runVersionPostchecks(scheduled)).toMatchObject({ kind: "stop", reason: "starting" });
    expect(budget.reserveServerResumeAttempt).toHaveBeenLastCalledWith(expect.objectContaining({ runId: "holder" }), { scheduled: true });
    expect(budget.settleServerResumeAttempt).toHaveBeenLastCalledWith(expect.anything(), 1, "starting");
    vi.mocked(budget.reserveServerResumeAttempt).mockClear();
    expect(await runVersionPostchecks(builder)).toMatchObject({ kind: "stop", reason: "starting" });
    expect(vi.mocked(budget.reserveServerResumeAttempt).mock.calls[0]).toHaveLength(1);
  });

  it("the restart that reaches the cap reports the fixed reason code instead of `starting`", async () => {
    vi.mocked(budget.settleServerResumeAttempt).mockResolvedValue({ status: "resume_settled", snapshot: control("exhausted", 6) });
    expect(await runVersionPostchecks(scheduled)).toEqual({ kind: "stop", reason: "resume_scheduled_restarts_exhausted", retryable: false });
    // A builder wake that ends the same way keeps today's reason.
    expect(await runVersionPostchecks(builder)).toMatchObject({ kind: "stop", reason: "starting" });
  });

  it.each([
    ["exhausted", "resume_scheduled_restarts_exhausted", false],
    ["backoff", "resume_scheduled_restart_backoff", true],
  ] as const)("after the cap (%s) a scheduled wake runs no probe, reservation, images or preview", async (gateState, reason, retryable) => {
    vi.mocked(budget.readServerResumeControl).mockResolvedValue({ status: "resume_control", snapshot: control(gateState, 6) });
    expect(await runVersionPostchecks(scheduled)).toEqual({ kind: "stop", reason, retryable });
    expect(probes.readProductPostcheckPreviewProbe).not.toHaveBeenCalled();
    expect(budget.reserveServerResumeAttempt).not.toHaveBeenCalled();
    expect(images.prepareVersionImages).not.toHaveBeenCalled();
    expect(preview.ensureVersionPreview).not.toHaveBeenCalled();
    expect(lease.releaseVerifyLease).toHaveBeenCalledTimes(1);
  });

  it("the builder wake is not stopped by the scheduled cap", async () => {
    vi.mocked(budget.readServerResumeControl).mockResolvedValue({ status: "resume_control", snapshot: control("exhausted", 6) });
    await runVersionPostchecks(builder);
    expect(budget.reserveServerResumeAttempt).toHaveBeenCalledTimes(1);
    expect(images.prepareVersionImages).toHaveBeenCalledTimes(1);
  });
});
