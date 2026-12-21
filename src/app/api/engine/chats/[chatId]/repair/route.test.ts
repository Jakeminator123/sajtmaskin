import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Codex P2 (stale snapshot): the repair route must acquire the per-version
// lease BEFORE reading the version files, so it never repairs a snapshot a
// concurrent job already replaced. These tests pin that ordering + the 409
// busy path + lease release, exiting early via the empty-files 404 so the full
// repair machinery never has to be mocked.

const withRateLimit = vi.hoisted(() => vi.fn());
const getEngineVersionForChatByIdForRequest = vi.hoisted(() => vi.fn());
const getRequestUserId = vi.hoisted(() => vi.fn());
const getVersionFilesSnapshot = vi.hoisted(() => vi.fn());
const acquireVersionLease = vi.hoisted(() => vi.fn());
const releaseVersionLease = vi.hoisted(() => vi.fn());
const renewVersionLease = vi.hoisted(() => vi.fn());
const markVersionRepairing = vi.hoisted(() => vi.fn());
const failVersionVerification = vi.hoisted(() => vi.fn());
const failVersionVerificationIfUnleased = vi.hoisted(() => vi.fn());
const resetVersionVerificationToPending = vi.hoisted(() => vi.fn());
const saveRepairedFiles = vi.hoisted(() => vi.fn());
const getChat = vi.hoisted(() => vi.fn());
const createEngineVersionErrorLogs = vi.hoisted(() => vi.fn());
const getGenerationBillingMarkerPolicy = vi.hoisted(() => vi.fn());
const establishGenerationBilling = vi.hoisted(() => vi.fn());
const appendGenerationBillingClaimKey = vi.hoisted(() => vi.fn());
const bookStreamInterruptionRepair = vi.hoisted(() => vi.fn());
const releaseStreamInterruptionRepair = vi.hoisted(() => vi.fn());
const settleFailedOrder = vi.hoisted(() => vi.fn());
/** SM-198: the request marked as the version's open repair under the lease. */
const markQualityGateOpenRepair = vi.hoisted(() => vi.fn());
/** Point 5 of the review of #2246: the place goes back when the route saved nothing. */
const restoreQualityGateOpenRepair = vi.hoisted(() => vi.fn());
/** Point 4 of the review of #2246: a paid request the fixer's provider cut short is our cost. */
const settleRepairInterruptedByOurFault = vi.hoisted(() => vi.fn());
const admitOurCostRunForChat = vi.hoisted(() => vi.fn());
const recordOurCostRunForChat = vi.hoisted(() => vi.fn());
const releaseOurCostRunForChat = vi.hoisted(() => vi.fn());
/** The account's quality-gate build block, read by the real refusal (F07 step 2). */
const getQualityGateBuildBlock = vi.hoisted(() => vi.fn());
/** F07 step 5: the account's cap on orders that ended without a version, read by the same refusal. */
const getUnbilledOrderBuildBlock = vi.hoisted(() => vi.fn());
/** SM-200: the version's repair cap, read before the booking. */
const getQualityGateVersionRepairCap = vi.hoisted(() => vi.fn());
/** F07 step 2 (R2): the paid request a route verdict names, so a closed order can stop it on its own. */
const PAID_REQUEST = { claimKey: expect.any(String), ordinaryPaid: true };
const prepareCredits = vi.hoisted(() => vi.fn());
const runRepairLoop = vi.hoisted(() => vi.fn());
const shouldPromoteAfterRepair = vi.hoisted(() => vi.fn());
const triggerServerVerification = vi.hoisted(() => vi.fn());
const emitBusEvent = vi.hoisted(() => vi.fn());
const protectedReinjectStillMissing = vi.hoisted(() => ({
  value: [] as string[],
  queue: null as string[][] | null,
}));
const afterCallbacks = vi.hoisted(() => ({ value: [] as Array<() => unknown> }));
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

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: unknown, _key: string, fn: () => unknown) => {
    withRateLimit();
    return fn();
  },
}));
vi.mock("@/lib/tenant", () => ({
  getEngineVersionForChatByIdForRequest,
  getRequestUserId,
}));
vi.mock("@/lib/db/client", () => ({ dbConfigured: true }));
// SM-202: no restore group here; the preflight's own test covers a shared cap.
vi.mock("@/lib/db/services/restore-lineage", () => ({
  readRestoreGroupVersionIds: async ({ versionId }: { versionId: string }) => [versionId],
  RESTORE_SOURCE_LOG_CATEGORY: "restore:source",
}));
vi.mock("@/lib/gen/version-manager", () => ({ getVersionFilesSnapshot }));
vi.mock("@/lib/db/services/version-errors", () => ({ createEngineVersionErrorLogs }));
vi.mock("@/lib/db/services/generation-billing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/services/generation-billing")>();
  return {
    ...actual,
    getGenerationBillingMarkerPolicy,
    establishGenerationBilling,
    appendGenerationBillingClaimKey,
    bookStreamInterruptionRepair,
    releaseStreamInterruptionRepair,
    settleFailedOrder,
    markQualityGateOpenRepair,
    restoreQualityGateOpenRepair,
    settleRepairInterruptedByOurFault,
    admitOurCostRunForChat,
    recordOurCostRunForChat,
    releaseOurCostRunForChat,
    getQualityGateBuildBlock,
    getQualityGateVersionRepairCap,
  };
});
vi.mock("@/lib/db/services/unbilled-order-block", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/db/services/unbilled-order-block")>(),
  getUnbilledOrderBuildBlock,
}));
vi.mock("@/lib/credits/server", () => ({ prepareCredits }));
vi.mock("@/lib/db/chat-repository-pg", () => ({
  markVersionRepairing,
  failVersionVerification,
  failVersionVerificationIfUnleased,
  resetVersionVerificationToPending,
  saveRepairedFiles,
  getChat,
  acquireVersionLease,
  releaseVersionLease,
  renewVersionLease,
}));
vi.mock("@/lib/gen/export/build-exportable-project", () => ({
  buildExportableProject: vi.fn(async (f: unknown) => f),
  chatUsesVerbatimRepo: vi.fn().mockResolvedValue(false),
}));
vi.mock("@/lib/gen/verify/preview-quality-gate", () => ({
  QUALITY_GATE_SETUP_HINT: "hint",
  QualityGateUnavailableError,
  maybeAnalyzeVisualQAForPassedExportable: vi.fn(() => undefined),
  shouldPromoteAfterRepair,
}));
// Mock the repair loop so we can drive a single promotion attempt without the
// real LLM-fixer machinery. The route's other repair-loop helpers are stubbed.
vi.mock("@/lib/gen/verify/repair-loop", () => ({
  runRepairLoop,
  buildGroupedRepairErrorContext: () => ({ errorManifest: [], contextLines: [] }),
  buildRepairErrorContextLines: () => [],
}));
// Fas 3: the route instantiates a per-run RepairLedger. Stub the gate module so
// the test never loads the real llm-fixer chain (whose module scope needs the
// full models catalog, which is minimally mocked here).
vi.mock("@/lib/gen/autofix/llm-repair-gate", () => ({
  RepairLedger: class RepairLedgerStub {},
}));
vi.mock("@/lib/gen/parser", () => ({
  parseCodeProject: () => ({
    files: [{ path: "app/page.tsx", content: "x", language: "tsx" }],
  }),
}));
vi.mock("@/lib/gen/scaffolds/protected-paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gen/scaffolds/protected-paths")>();
  return {
    ...actual,
    partitionGeneratedFilesForProtectedPaths: (files: unknown[]) => ({
      kept: files,
      dropped: [],
    }),
    reinjectProtectedPathsFromFallback: ({ kept }: { kept: unknown[] }) => ({
      files: kept,
      reinjected: [],
      stillMissing:
        protectedReinjectStillMissing.queue &&
        protectedReinjectStillMissing.queue.length > 0
          ? (protectedReinjectStillMissing.queue.shift() ?? [])
          : protectedReinjectStillMissing.value,
    }),
  };
});
vi.mock("@/lib/logging/recurring-patterns-reader", () => ({
  readRecurringPatternsForChat: () => [],
}));
vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn() }));
vi.mock("@/lib/logging/event-bus", () => ({ emit: emitBusEvent }));
// Capture after() callbacks (stale-base re-verify is scheduled via after()) so
// we can assert + run them instead of executing post-response in the test.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (cb: () => unknown) => {
      afterCallbacks.value.push(cb);
    },
  };
});
vi.mock("@/lib/gen/verify/server-verify", () => ({ triggerServerVerification }));

import { type CreditAction, getCreditStartRequirement } from "@/lib/credits/pricing";
import {
  qualityGateBuildBlockMessage,
  qualityGateVersionRepairCapMessage,
  STREAM_INTERRUPTION_REPAIR_CAP_SV,
  STREAM_INTERRUPTION_REPAIR_OFFER_SV,
} from "@/lib/db/services/generation-billing";
import { unbilledOrderBuildBlockMessage } from "@/lib/db/services/unbilled-order-block";
import { resolvePhaseModel } from "@/lib/models/phase-routing";
import { POST } from "./route";

/** The marker of a version waived after our fault (ägarbeslut 2026-12-12). */
const WAIVED_MARKER = {
  freeGenerationEligible: false,
  freeGenerationApplied: false,
  campaignFreeApplied: false,
  campaignEntitlementId: null,
  campaignPhase: null,
  streamInterruptionWaived: true,
};

function req(body: unknown) {
  return new Request("http://localhost/api/engine/chats/chat-1/repair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  protectedReinjectStillMissing.value = [];
  protectedReinjectStillMissing.queue = null;
  getGenerationBillingMarkerPolicy.mockReset().mockResolvedValue({
    freeGenerationEligible: true,
    freeGenerationApplied: false,
    campaignFreeApplied: false,
    campaignEntitlementId: null,
    campaignPhase: null,
  });
  establishGenerationBilling.mockReset().mockResolvedValue(undefined);
  appendGenerationBillingClaimKey.mockReset().mockResolvedValue(undefined);
  bookStreamInterruptionRepair.mockReset().mockResolvedValue("free");
  releaseStreamInterruptionRepair.mockReset().mockResolvedValue(undefined);
  settleFailedOrder.mockReset().mockResolvedValue(undefined);
  markQualityGateOpenRepair.mockReset().mockResolvedValue({ previous: null });
  restoreQualityGateOpenRepair.mockReset().mockResolvedValue(true);
  settleRepairInterruptedByOurFault.mockReset().mockResolvedValue(true);
  admitOurCostRunForChat.mockReset().mockResolvedValue(null);
  recordOurCostRunForChat.mockReset().mockResolvedValue(undefined);
  releaseOurCostRunForChat.mockReset().mockResolvedValue(undefined);
  getQualityGateBuildBlock.mockReset().mockResolvedValue({ blocked: false });
  getUnbilledOrderBuildBlock.mockReset().mockResolvedValue({ blocked: false });
  getQualityGateVersionRepairCap.mockReset().mockResolvedValue({ capped: false });
  prepareCredits.mockReset().mockResolvedValue({
    ok: true,
    user: { id: "user-1" },
    isTest: false,
  });
});

describe("POST repair — lease before snapshot (Codex P2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getRequestUserId.mockResolvedValue("user-1");
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", model: "pro" },
      version: { id: "ver-1", verification_state: "failed" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
  });

  it("rejects guests before reading version state or starting repair work", async () => {
    getRequestUserId.mockResolvedValue("guest:session-1");

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({
      success: false,
      requiresAuth: true,
    });
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
    expect(getVersionFilesSnapshot).not.toHaveBeenCalled();
    expect(runRepairLoop).not.toHaveBeenCalled();
  });

  it("rejects oversized repair diagnostics before reading tenant state", async () => {
    const res = await POST(req({
      versionId: "ver-1",
      repairContext: {
        qualityGate: [{ check: "build", exitCode: 1, output: "x".repeat(256_001) }],
      },
    }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(400);
    expect(getRequestUserId).not.toHaveBeenCalled();
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
    expect(acquireVersionLease).not.toHaveBeenCalled();
  });

  it("accepts diagnostics up to the preview-host output budget", async () => {
    getVersionFilesSnapshot.mockResolvedValue({ files: [], filesJson: "[]" });

    const res = await POST(req({
      versionId: "ver-1",
      repairContext: {
        qualityGate: [{ check: "build", exitCode: 1, output: "x".repeat(256_000) }],
      },
    }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    // Empty files stop the test after validation, ownership, and lease acquisition.
    expect(res.status).toBe(404);
    expect(acquireVersionLease).toHaveBeenCalledWith("ver-1", "manual_repair");
  });

  it("acquires the lease BEFORE reading version files", async () => {
    getVersionFilesSnapshot.mockResolvedValue({ files: [], filesJson: "[]" }); // empty -> early 404 after acquire+read

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(404);
    expect(acquireVersionLease).toHaveBeenCalledWith("ver-1", "manual_repair");
    // Ordering proof: acquire was invoked before the snapshot read.
    expect(acquireVersionLease.mock.invocationCallOrder[0]).toBeLessThan(
      getVersionFilesSnapshot.mock.invocationCallOrder[0],
    );
    // Lease released in finally even on the early 404.
    expect(releaseVersionLease).toHaveBeenCalledWith("ver-1", "run-1");
  });

  it("returns retryable 503 lease_unavailable when acquiring the lease throws — never starts repair", async () => {
    acquireVersionLease.mockRejectedValue(new Error("relation engine_version_jobs does not exist"));
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "x" }],
      filesJson: '[{"path":"app/page.tsx","content":"x"}]',
    });

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body).toMatchObject({
      success: false,
      code: "lease_unavailable",
      retryable: true,
    });
    expect(res.headers.get("Retry-After")).toBe("3");
    expect(getVersionFilesSnapshot).not.toHaveBeenCalled();
    expect(markVersionRepairing).not.toHaveBeenCalled();
    expect(runRepairLoop).not.toHaveBeenCalled();
    expect(releaseVersionLease).not.toHaveBeenCalled();
  });

  it("returns 409 version_busy without reading files when another job owns the lease", async () => {
    acquireVersionLease.mockResolvedValue(null);
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "x" }],
      filesJson: '[{"path":"app/page.tsx","content":"x"}]',
    });

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.code).toBe("version_busy");
    expect(getVersionFilesSnapshot).not.toHaveBeenCalled();
    expect(markVersionRepairing).not.toHaveBeenCalled();
  });

  it("creates a non-free marker before paid repair work on a historical version", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValue(null);
    getVersionFilesSnapshot.mockResolvedValue({ files: [], filesJson: "[]" });

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(404);
    // Låg kör Sol-fixern och förhandskollas därför på Mellans krav (`repair-tier.ts`).
    expect(prepareCredits).toHaveBeenCalledWith(
      expect.any(Request),
      "prompt.refine",
      { modelId: "max" },
      { allowFreeGeneration: false },
    );
    expect(establishGenerationBilling).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "chat-1",
        versionId: "ver-1",
        userId: "user-1",
        freeGenerationEligible: false,
        usageStartsAtNow: true,
      }),
    );
    expect(establishGenerationBilling.mock.invocationCallOrder[0]).toBeLessThan(
      acquireVersionLease.mock.invocationCallOrder[0],
    );
  });

  it("returns 402 before lease or LLM work when markerless repair lacks credits", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValue(null);
    prepareCredits.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ insufficientCredits: true }), {
        status: 402,
        headers: { "Content-Type": "application/json" },
      }),
    });

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(402);
    expect(establishGenerationBilling).not.toHaveBeenCalled();
    expect(acquireVersionLease).not.toHaveBeenCalled();
    expect(getVersionFilesSnapshot).not.toHaveBeenCalled();
    expect(runRepairLoop).not.toHaveBeenCalled();
  });

  it("fails closed before lease or LLM work when the marker cannot be persisted", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValue(null);
    establishGenerationBilling.mockRejectedValue(new Error("db unavailable"));

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      code: "billing_preflight_unavailable",
      retryable: true,
    });
    expect(acquireVersionLease).not.toHaveBeenCalled();
    expect(getVersionFilesSnapshot).not.toHaveBeenCalled();
    expect(runRepairLoop).not.toHaveBeenCalled();
  });

  it("does not let a markerless in-progress generation create a post-processing marker", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValue(null);
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", model: "pro" },
      version: { id: "ver-1", verification_state: "pending" },
    });

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "generation_not_finalized" });
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(establishGenerationBilling).not.toHaveBeenCalled();
    expect(acquireVersionLease).not.toHaveBeenCalled();
    expect(runRepairLoop).not.toHaveBeenCalled();
  });

  it("rechecks credit eligibility on every non-free post-processing retry", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValue({
      freeGenerationEligible: false,
      freeGenerationApplied: false,
    });
    prepareCredits.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ insufficientCredits: true }), { status: 402 }),
    });

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(402);
    expect(establishGenerationBilling).not.toHaveBeenCalled();
    expect(acquireVersionLease).not.toHaveBeenCalled();
    expect(runRepairLoop).not.toHaveBeenCalled();
  });

  it("appends the request claim key after every successful non-free preflight", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValue({
      freeGenerationEligible: false,
      freeGenerationApplied: false,
    });
    getVersionFilesSnapshot.mockResolvedValue({ files: [], filesJson: "[]" });

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(404);
    expect(prepareCredits).toHaveBeenCalledOnce();
    expect(establishGenerationBilling).not.toHaveBeenCalled();
    expect(appendGenerationBillingClaimKey).toHaveBeenCalledWith(
      expect.objectContaining({
        versionId: "ver-1",
        claimKey: expect.any(String),
      }),
    );
    expect(appendGenerationBillingClaimKey.mock.invocationCallOrder[0]).toBeLessThan(
      acquireVersionLease.mock.invocationCallOrder[0],
    );
  });

  it("preflights an ordinary paid generation marker before repair", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValue({
      freeGenerationEligible: true,
      freeGenerationApplied: false,
    });
    getVersionFilesSnapshot.mockResolvedValue({ files: [], filesJson: "[]" });

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(404);
    expect(prepareCredits).toHaveBeenCalledWith(
      expect.any(Request),
      "prompt.refine",
      { modelId: "max" },
      { allowFreeGeneration: false },
    );
    expect(appendGenerationBillingClaimKey).toHaveBeenCalledOnce();
    expect(acquireVersionLease).toHaveBeenCalledOnce();
  });

  describe("preflights on the tier the fixer runs, not on chat.model", () => {
    // Saldo mellan Mellans och Supers startkrav för ändring: räcker för Mellan,
    // inte för Super. Förut tolkades `chat.model` (`claude-fable-5.2`) som Mellan.
    const mellanStart = getCreditStartRequirement("prompt.refine", { modelId: "max" });
    const balance = mellanStart + 1;
    const superChat = {
      id: "chat-1",
      model: "claude-fable-5.2",
      orchestration_snapshot: { modelTier: "super" },
    };

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    beforeEach(() => {
      getGenerationBillingMarkerPolicy.mockResolvedValue({
        freeGenerationEligible: false,
        freeGenerationApplied: false,
      });
      getVersionFilesSnapshot.mockResolvedValue({ files: [], filesJson: "[]" });
      prepareCredits.mockImplementation(
        async (_req: Request, action: CreditAction, context: { modelId?: string }) =>
          getCreditStartRequirement(action, context) <= balance
            ? { ok: true, user: { id: "user-1" }, isTest: false }
            : {
                ok: false,
                response: new Response(JSON.stringify({ insufficientCredits: true }), {
                  status: 402,
                }),
              },
      );
    });

    it("denies a Super chat whose balance covers Mellan but not Super", async () => {
      vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
      expect(balance).toBeLessThan(getCreditStartRequirement("prompt.refine", { modelId: "super" }));
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: superChat,
        version: { id: "ver-1", verification_state: "failed" },
      });

      const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
        params: Promise.resolve({ chatId: "chat-1" }),
      });

      expect(res.status).toBe(402);
      expect(prepareCredits).toHaveBeenCalledWith(
        expect.any(Request),
        "prompt.refine",
        { modelId: "super" },
        { allowFreeGeneration: false },
      );
      expect(acquireVersionLease).not.toHaveBeenCalled();
      expect(runRepairLoop).not.toHaveBeenCalled();
    });

    it("preflights a Super chat on Extra hög · Astra when the Claude key is missing", async () => {
      vi.stubEnv("ANTHROPIC_API_KEY", "");
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: superChat,
        version: { id: "ver-1", verification_state: "failed" },
      });

      const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
        params: Promise.resolve({ chatId: "chat-1" }),
      });

      expect(res.status).toBe(402);
      expect(prepareCredits).toHaveBeenCalledWith(
        expect.any(Request),
        "prompt.refine",
        { modelId: "ultra" },
        { allowFreeGeneration: false },
      );
    });

    it("denies an Extra hög · Astra chat whose balance covers Mellan but not Astra", async () => {
      expect(balance).toBeLessThan(getCreditStartRequirement("prompt.refine", { modelId: "ultra" }));
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat-1", model: "gpt-6.2-astra", orchestration_snapshot: { modelTier: "ultra" } },
        version: { id: "ver-1", verification_state: "failed" },
      });

      const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
        params: Promise.resolve({ chatId: "chat-1" }),
      });

      expect(res.status).toBe(402);
      expect(prepareCredits).toHaveBeenCalledWith(
        expect.any(Request),
        "prompt.refine",
        { modelId: "ultra" },
        { allowFreeGeneration: false },
      );
      expect(acquireVersionLease).not.toHaveBeenCalled();
      expect(runRepairLoop).not.toHaveBeenCalled();
    });

    // Låg, Mellan och Hög kör Sol-fixern: samma krav som före #2017 (Mellans).
    it.each([
      ["Låg", { id: "chat-1", model: "gpt-6.2-sol", orchestration_snapshot: { modelTier: "pro" } }],
      ["Mellan", { id: "chat-1", model: "gpt-6.2-sol" }],
      ["Hög", { id: "chat-1", model: "gpt-6.2-sol", orchestration_snapshot: { modelTier: "premium" } }],
    ])("lets a %s chat with the same balance through on Mellan's requirement", async (_label, chat) => {
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat,
        version: { id: "ver-1", verification_state: "failed" },
      });

      const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
        params: Promise.resolve({ chatId: "chat-1" }),
      });

      // Förbi förhandskollen; tom fil-lista ger 404 före fixern.
      expect(res.status).toBe(404);
      expect(prepareCredits).toHaveBeenCalledWith(
        expect.any(Request),
        "prompt.refine",
        { modelId: "max" },
        { allowFreeGeneration: false },
      );
      expect(acquireVersionLease).toHaveBeenCalledOnce();
    });
  });

  it("skips paid preflight for a campaign-free version even at 0 credits", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValue({
      freeGenerationEligible: false,
      freeGenerationApplied: false,
      campaignFreeApplied: true,
      campaignEntitlementId: "campaign_1",
      campaignPhase: "initial",
    });
    prepareCredits.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ insufficientCredits: true }), {
        status: 402,
        headers: { "Content-Type": "application/json" },
      }),
    });
    getVersionFilesSnapshot.mockResolvedValue({ files: [], filesJson: "[]" });

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(404);
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(establishGenerationBilling).not.toHaveBeenCalled();
    expect(appendGenerationBillingClaimKey).toHaveBeenCalledWith(
      expect.objectContaining({
        versionId: "ver-1",
        claimKey: expect.any(String),
      }),
    );
    expect(acquireVersionLease).toHaveBeenCalledOnce();
  });

  it("treats a reserved campaign marker as free before settlement applies the flag", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValue({
      freeGenerationEligible: false,
      freeGenerationApplied: false,
      campaignFreeApplied: false,
      campaignEntitlementId: "campaign_1",
      campaignPhase: "followup",
    });
    prepareCredits.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ insufficientCredits: true }), { status: 402 }),
    });
    getVersionFilesSnapshot.mockResolvedValue({ files: [], filesJson: "[]" });

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(404);
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(appendGenerationBillingClaimKey).toHaveBeenCalledOnce();
  });

  it("rejects repeat repair of a free marker that is not failed or repair-available", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValue({
      freeGenerationEligible: true,
      freeGenerationApplied: true,
      campaignFreeApplied: false,
      campaignEntitlementId: null,
      campaignPhase: null,
    });
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1", model: "pro" },
      version: { id: "ver-1", verification_state: "passed" },
    });

    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "generation_not_finalized" });
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(appendGenerationBillingClaimKey).not.toHaveBeenCalled();
    expect(acquireVersionLease).not.toHaveBeenCalled();
  });

  // Ägarbeslut 2026-12-12 («Ska gratis reparationer på en version med undantag
  // ha ett tak?» «ja 2»): two free repairs, then ordinary paid ones that the
  // caller must agree to before anything runs (samordnarens beslut).
  describe("on a version waived after our fault", () => {
    const post = (body: Record<string, unknown> = {}) =>
      POST(req({ versionId: "ver-1", repairContext: {}, ...body }), { params: Promise.resolve({ chatId: "chat-1" }) });
    const bookedClaimKey = () =>
      (bookStreamInterruptionRepair.mock.calls[0]?.[0] as { claimKey: string }).claimKey;

    beforeEach(() => {
      getGenerationBillingMarkerPolicy.mockResolvedValue(WAIVED_MARKER);
      getVersionFilesSnapshot.mockResolvedValue({ files: [], filesJson: "[]" });
    });

    it("books one of the two free repairs instead of the credit gate, and gives it back when the version has no files", async () => {
      const res = await post();

      expect(res.status).toBe(404);
      expect(bookStreamInterruptionRepair).toHaveBeenCalledOnce();
      expect(bookStreamInterruptionRepair).toHaveBeenCalledWith({
        versionId: "ver-1", chatId: "chat-1", claimKey: expect.any(String), acceptPaid: false,
      });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(appendGenerationBillingClaimKey).not.toHaveBeenCalled();
      expect(establishGenerationBilling).not.toHaveBeenCalled();
      expect(bookStreamInterruptionRepair.mock.invocationCallOrder[0]).toBeLessThan(
        acquireVersionLease.mock.invocationCallOrder[0],
      );
      // No files: the repair never ran, so the free repair goes back.
      expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith({ versionId: "ver-1", claimKey: bookedClaimKey() });
    });

    it("refuses the third repair before any work until the caller agrees to pay", async () => {
      bookStreamInterruptionRepair.mockResolvedValueOnce("cap_reached");

      const res = await post();

      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: STREAM_INTERRUPTION_REPAIR_OFFER_SV,
        code: "repair_cap_reached",
        reason: "repair_cap_reached",
        notice: STREAM_INTERRUPTION_REPAIR_CAP_SV,
        paidRepairOffer: true,
      });
      expect(bookStreamInterruptionRepair).toHaveBeenCalledOnce();
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(acquireVersionLease).not.toHaveBeenCalled();
      expect(releaseStreamInterruptionRepair).not.toHaveBeenCalled();
    });

    it("runs a paid repair the caller agreed to: one booking answers paid, then the credit gate", async () => {
      bookStreamInterruptionRepair.mockResolvedValueOnce("paid");

      const res = await post({ acceptPaidRepair: true });

      expect(res.status).toBe(404);
      expect(bookStreamInterruptionRepair).toHaveBeenCalledOnce();
      expect(bookStreamInterruptionRepair).toHaveBeenCalledWith({
        versionId: "ver-1", chatId: "chat-1", claimKey: expect.any(String), acceptPaid: true,
      });
      expect(prepareCredits).toHaveBeenCalledWith(
        expect.any(Request),
        "prompt.refine",
        expect.any(Object),
        { allowFreeGeneration: false },
      );
      expect(bookStreamInterruptionRepair.mock.invocationCallOrder[0]).toBeLessThan(
        prepareCredits.mock.invocationCallOrder[0],
      );
      expect(prepareCredits.mock.invocationCallOrder[0]).toBeLessThan(
        acquireVersionLease.mock.invocationCallOrder[0],
      );
      expect(appendGenerationBillingClaimKey).not.toHaveBeenCalled();
      // An ordinary repair: the paid booking is never given back for a missing file set.
      expect(releaseStreamInterruptionRepair).not.toHaveBeenCalled();
    });

    it("uses a free repair when the one booking finds a free slot, even with the caller's yes", async () => {
      const res = await post({ acceptPaidRepair: true });

      expect(res.status).toBe(404);
      expect(bookStreamInterruptionRepair).toHaveBeenCalledWith(expect.objectContaining({ acceptPaid: true }));
      expect(prepareCredits).not.toHaveBeenCalled();
    });

    it("says why when the paid repair lacks credits, gives the booking back and starts nothing", async () => {
      bookStreamInterruptionRepair.mockResolvedValueOnce("paid");
      prepareCredits.mockResolvedValue({
        ok: false,
        response: new Response(JSON.stringify({ error: "Du har för få credits.", insufficientCredits: true, required: 5 }), {
          status: 402,
          headers: { "Content-Type": "application/json" },
        }),
      });

      const res = await post({ acceptPaidRepair: true });
      const body = await res.json();

      expect(res.status).toBe(402);
      expect(body).toMatchObject({
        error: `${STREAM_INTERRUPTION_REPAIR_CAP_SV} Du har för få credits.`,
        notice: STREAM_INTERRUPTION_REPAIR_CAP_SV,
        insufficientCredits: true,
        required: 5,
      });
      expect(bookStreamInterruptionRepair).toHaveBeenCalledOnce();
      expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith({
        versionId: "ver-1", claimKey: bookedClaimKey(), includePaid: true,
      });
      expect(acquireVersionLease).not.toHaveBeenCalled();
    });

    it.each([
      ["another job holds the version", () => acquireVersionLease.mockResolvedValue(null), 409],
      ["the lease cannot be read", () => acquireVersionLease.mockRejectedValue(new Error("db down")), 503],
    ])("gives the free repair back when %s", async (_label, arrange, status) => {
      arrange();

      const res = await post();

      expect(res.status).toBe(status);
      expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith({ versionId: "ver-1", claimKey: bookedClaimKey() });
    });

    it("keeps a paid repair booked when another job holds the version", async () => {
      bookStreamInterruptionRepair.mockResolvedValueOnce("paid");
      acquireVersionLease.mockResolvedValue(null);

      expect((await post({ acceptPaidRepair: true })).status).toBe(409);
      expect(releaseStreamInterruptionRepair).not.toHaveBeenCalled();
    });

    it("books nothing while the version is not ready for a repair", async () => {
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat: { id: "chat-1", model: "pro" },
        version: { id: "ver-1", verification_state: "passed" },
      });

      const res = await post();

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "generation_not_finalized" });
      expect(bookStreamInterruptionRepair).not.toHaveBeenCalled();
    });

    it("refuses untracked work when the booking cannot be written", async () => {
      bookStreamInterruptionRepair.mockRejectedValueOnce(new Error("db down"));

      const res = await post();

      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ code: "billing_preflight_unavailable" });
      expect(acquireVersionLease).not.toHaveBeenCalled();
    });

    it("leaves other free markers on their old path without a booking", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValue({ ...WAIVED_MARKER, streamInterruptionWaived: false,
        freeGenerationEligible: true, freeGenerationApplied: true });

      await post();

      expect(bookStreamInterruptionRepair).not.toHaveBeenCalled();
      expect(appendGenerationBillingClaimKey).toHaveBeenCalledOnce();
    });
  });

  // D04: a version the quality gate finally stopped costs 0 and books its
  // repairs like a version waived after our fault: two free, then paid ones.
  describe("on a version the quality gate finally stopped", () => {
    const REJECTED_MARKER = { ...WAIVED_MARKER, streamInterruptionWaived: undefined, qualityGateStopped: true };
    const post = (body: Record<string, unknown> = {}) =>
      POST(req({ versionId: "ver-1", repairContext: {}, ...body }), { params: Promise.resolve({ chatId: "chat-1" }) });

    beforeEach(() => {
      getGenerationBillingMarkerPolicy.mockResolvedValue(REJECTED_MARKER);
      getVersionFilesSnapshot.mockResolvedValue({ files: [], filesJson: "[]" });
    });

    it("books one of the two free repairs instead of the credit gate", async () => {
      expect((await post()).status).toBe(404);
      expect(bookStreamInterruptionRepair).toHaveBeenCalledExactlyOnceWith({
        versionId: "ver-1", chatId: "chat-1", claimKey: expect.any(String), acceptPaid: false,
      });
      expect(prepareCredits).not.toHaveBeenCalled();
    });

    it("refuses the third repair before any work until the caller agrees to pay", async () => {
      bookStreamInterruptionRepair.mockResolvedValueOnce("cap_reached");

      const res = await post();

      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "repair_cap_reached", paidRepairOffer: true });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(acquireVersionLease).not.toHaveBeenCalled();
    });

    it("runs the repair as an ordinary paid one when the booking finds no waiver under the marker's lock", async () => {
      bookStreamInterruptionRepair.mockResolvedValueOnce("not_waived");

      expect((await post()).status).toBe(404);
      expect(prepareCredits).toHaveBeenCalledWith(
        expect.any(Request), "prompt.refine", expect.any(Object), { allowFreeGeneration: false });
      expect(appendGenerationBillingClaimKey).toHaveBeenCalledOnce();
    });

    it("leaves a stopped marker that is free for another reason without a booking", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValue({ ...REJECTED_MARKER, campaignFreeApplied: true });

      await post();

      expect(bookStreamInterruptionRepair).not.toHaveBeenCalled();
      expect(prepareCredits).not.toHaveBeenCalled();
    });
  });

  // F07 step 2 (the coordinator's reading of points B and C, and its decision
  // on fynd F5, #2231): a paid repair the customer explicitly accepted is a
  // new order, refused with the build start's answer while the account's
  // build block holds. An ordinary repair of the version belongs to its own
  // order, and the two free repairs are the customer's right.
  describe("while the account's build block holds", () => {
    const reopensAt = new Date("2026-12-13T09:00:00.000Z");
    const post = (body: Record<string, unknown> = {}) =>
      POST(req({ versionId: "ver-1", repairContext: {}, ...body }), { params: Promise.resolve({ chatId: "chat-1" }) });
    const expectBlockRefusal = async (res: Response) => {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        success: false,
        // Fynd F4: this repair is refused, so the text never says it can run.
        error: qualityGateBuildBlockMessage(reopensAt, { freeRepairsLeft: false }),
        code: "quality_gate_build_block",
        limitReached: true,
        reopensAt: reopensAt.toISOString(),
      });
      expect(acquireVersionLease).not.toHaveBeenCalled();
      expect(runRepairLoop).not.toHaveBeenCalled();
    };

    beforeEach(() => {
      // Another stopped version still has a free repair; the paid one is refused all the same.
      getQualityGateBuildBlock.mockResolvedValue({ blocked: true, rejections: 3, reopensAt, freeRepairsLeft: true });
      getVersionFilesSnapshot.mockResolvedValue({ files: [], filesJson: "[]" });
    });

    it("runs an ordinary paid repair of the version without asking: it repairs the version's own order (fynd F5)", async () => {
      expect((await post()).status).toBe(404);
      expect(getQualityGateBuildBlock).not.toHaveBeenCalled();
      expect(appendGenerationBillingClaimKey).toHaveBeenCalledOnce();
      expect(acquireVersionLease).toHaveBeenCalledOnce();
    });

    it("refuses a paid booking on a waived version before any model call, and gives the booking back", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValue(WAIVED_MARKER);
      bookStreamInterruptionRepair.mockResolvedValueOnce("paid");

      await expectBlockRefusal(await post({ acceptPaidRepair: true }));
      expect(getQualityGateBuildBlock).toHaveBeenCalledExactlyOnceWith("user-1");
      expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith({
        versionId: "ver-1", claimKey: expect.any(String), includePaid: true,
      });
    });

    it.each([
      ["a free booking on a waived version", () => getGenerationBillingMarkerPolicy.mockResolvedValue(WAIVED_MARKER)],
      ["a marker free for the campaign", () => getGenerationBillingMarkerPolicy.mockResolvedValue({
        ...WAIVED_MARKER, streamInterruptionWaived: false, campaignFreeApplied: true })],
    ])("lets %s through: it never asks", async (_label, arrange) => {
      arrange();
      expect((await post()).status).toBe(404);
      expect(getQualityGateBuildBlock).not.toHaveBeenCalled();
      expect(acquireVersionLease).toHaveBeenCalledOnce();
    });

    // As at the build start (`prepareGenerationCredits`).
    it.each([
      ["a test account", { isTest: true }],
      ["a campaign benefit", { isTest: false, campaignBenefit: { entitlementId: "ent-1", phase: "continuation" } }],
    ])("never blocks %s", async (_label, credits) => {
      prepareCredits.mockResolvedValue({ ok: true, user: { id: "user-1" }, ...credits });
      getGenerationBillingMarkerPolicy.mockResolvedValue(WAIVED_MARKER);
      bookStreamInterruptionRepair.mockResolvedValueOnce("paid");
      expect((await post({ acceptPaidRepair: true })).status).toBe(404);
      expect(getQualityGateBuildBlock).not.toHaveBeenCalled();
    });

    it("lets a paid booking run when the account is not blocked", async () => {
      getQualityGateBuildBlock.mockResolvedValue({ blocked: false });
      getGenerationBillingMarkerPolicy.mockResolvedValue(WAIVED_MARKER);
      bookStreamInterruptionRepair.mockResolvedValueOnce("paid");
      expect((await post({ acceptPaidRepair: true })).status).toBe(404);
      expect(getQualityGateBuildBlock).toHaveBeenCalledExactlyOnceWith("user-1");
      expect(getUnbilledOrderBuildBlock).toHaveBeenCalledExactlyOnceWith("user-1");
      expect(acquireVersionLease).toHaveBeenCalledOnce();
    });

    // F07 step 5 (SM-209, the coordinator's limit): the cap on orders that
    // ended without a version refuses the same paid repair, in its own words.
    it("refuses a paid booking while the unbilled-order cap holds, and gives the booking back", async () => {
      const capReopensAt = new Date("2026-12-14T10:00:00.000Z");
      getQualityGateBuildBlock.mockResolvedValue({ blocked: false });
      getUnbilledOrderBuildBlock.mockResolvedValue({ blocked: true, kind: "unbilled_orders", orders: 5, reopensAt: capReopensAt });
      getGenerationBillingMarkerPolicy.mockResolvedValue(WAIVED_MARKER);
      bookStreamInterruptionRepair.mockResolvedValueOnce("paid");

      const res = await post({ acceptPaidRepair: true });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        success: false,
        error: unbilledOrderBuildBlockMessage(capReopensAt),
        code: "unbilled_order_build_block",
        limitReached: true,
        reopensAt: capReopensAt.toISOString(),
      });
      expect(runRepairLoop).not.toHaveBeenCalled();
      expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith({
        versionId: "ver-1", claimKey: expect.any(String), includePaid: true,
      });
    });
  });

  // SM-200 (the coordinator's decision 2026-12-13 under policy B): past three
  // repairs of the version stopped at cost 0 in 24 hours, a repair that is not
  // one of its free ones is refused before any model call. The account is not
  // blocked, and the free repairs are the customer's right.
  describe("while the version's repair cap holds", () => {
    const reopensAt = new Date("2026-12-14T08:30:00.000Z");
    const post = (body: Record<string, unknown> = {}) =>
      POST(req({ versionId: "ver-1", repairContext: {}, ...body }), { params: Promise.resolve({ chatId: "chat-1" }) });
    const expectCapRefusal = async (res: Response) => {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        success: false,
        error: qualityGateVersionRepairCapMessage(reopensAt),
        code: "quality_gate_version_repair_cap",
        limitReached: true,
        reopensAt: reopensAt.toISOString(),
      });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(appendGenerationBillingClaimKey).not.toHaveBeenCalled();
      expect(acquireVersionLease).not.toHaveBeenCalled();
      expect(runRepairLoop).not.toHaveBeenCalled();
      expect(getQualityGateBuildBlock).not.toHaveBeenCalled();
    };

    beforeEach(() => {
      getQualityGateVersionRepairCap.mockResolvedValue({ capped: true, rejections: 3, reopensAt });
      getVersionFilesSnapshot.mockResolvedValue({ files: [], filesJson: "[]" });
    });

    it("refuses an ordinary paid repair before the credit gate and any model call", async () => {
      await expectCapRefusal(await post());
      expect(getQualityGateVersionRepairCap).toHaveBeenCalledExactlyOnceWith({ versionId: "ver-1", chatId: "chat-1" });
    });

    it("never books a paid repair on a waived version, even with the customer's yes, and answers with the cap", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValue(WAIVED_MARKER);
      bookStreamInterruptionRepair.mockResolvedValueOnce("cap_reached");

      await expectCapRefusal(await post({ acceptPaidRepair: true }));
      expect(bookStreamInterruptionRepair).toHaveBeenCalledExactlyOnceWith({
        versionId: "ver-1", chatId: "chat-1", claimKey: expect.any(String), acceptPaid: false,
      });
      expect(releaseStreamInterruptionRepair).not.toHaveBeenCalled();
    });

    it("refuses a request the version had already booked as paid", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValue(WAIVED_MARKER);
      bookStreamInterruptionRepair.mockResolvedValueOnce("paid");
      await expectCapRefusal(await post({ acceptPaidRepair: true }));
    });

    it("lets one of the free repairs of a waived version run", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValue(WAIVED_MARKER);
      bookStreamInterruptionRepair.mockResolvedValueOnce("free");
      expect((await post()).status).toBe(404);
      expect(acquireVersionLease).toHaveBeenCalledOnce();
    });

    it("passes the customer's yes on when the version is not capped", async () => {
      getQualityGateVersionRepairCap.mockResolvedValue({ capped: false });
      getGenerationBillingMarkerPolicy.mockResolvedValue(WAIVED_MARKER);
      bookStreamInterruptionRepair.mockResolvedValueOnce("paid");
      expect((await post({ acceptPaidRepair: true })).status).toBe(404);
      expect(bookStreamInterruptionRepair).toHaveBeenCalledWith(expect.objectContaining({ acceptPaid: true }));
      expect(prepareCredits).toHaveBeenCalledOnce();
    });

    it("never reads it for a version without a marker: it has no stops", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValue(null);
      expect((await post()).status).toBe(404);
      expect(getQualityGateVersionRepairCap).not.toHaveBeenCalled();
      expect(establishGenerationBilling).toHaveBeenCalledOnce();
    });

    it("refuses untracked work when the cap cannot be read", async () => {
      getQualityGateVersionRepairCap.mockRejectedValue(new Error("db blink"));
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const res = await post();
      errors.mockRestore();
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ code: "billing_preflight_unavailable" });
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(acquireVersionLease).not.toHaveBeenCalled();
    });
  });
});

describe("POST repair — stale-base no-op must not fail the user's newer edit (#260 P2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    renewVersionLease.mockResolvedValue(undefined);
    markVersionRepairing.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
    getChat.mockResolvedValue(undefined);
    afterCallbacks.value = [];
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    // The repaired files pass the post-repair gate, so the route attempts a save.
    shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [] });
    // The save no-ops because a concurrent user edit advanced files_json.
    saveRepairedFiles.mockResolvedValue({ status: "stale_base" });
    // Drive exactly one promotion attempt through the (mocked) repair loop.
    runRepairLoop.mockImplementation(
      async (opts: {
        onAttemptPromotion: (
          content: string,
          method: "deterministic" | "llm",
        ) => Promise<{ promoted: boolean; payload: { newVersionId: string | null } }>;
      }) => {
        const attempt = await opts.onAttemptPromotion(
          '```tsx file="app/page.tsx"\nx\n```',
          "llm",
        );
        return {
          promoted: attempt.promoted,
          remainingErrors: 0,
          llmPasses: 1,
          method: "llm",
          payload: attempt.payload,
          earlyStopReason: null,
          improvedSyntax: false,
          noContext: false,
          errorManifest: null,
        };
      },
    );
  });

  it("keeps the original Ultra fixer when Pro now uses the newer Astra model", async ({ onTestFinished }) => {
    vi.stubEnv("SAJTMASKIN_MODEL_PRO", "gpt-6.2-astra");
    onTestFinished(() => { vi.unstubAllEnvs(); });
    getChat.mockResolvedValue({ model: "openai/gpt-6-astra" });
    await POST(req({
      versionId: "ver-1", repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
    }), { params: Promise.resolve({ chatId: "chat-1" }) });
    expect(runRepairLoop).toHaveBeenCalledWith(expect.objectContaining({
      fixerModel: "gpt-6.2-astra", fixerReasoningEffort: "high", fixerThinking: true,
    }));
  });

  it("does NOT call failVersionVerification and reports superseded when the save is stale_base", async () => {
    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();
    // The repair was attempted and the base was threaded through to the save.
    expect(saveRepairedFiles).toHaveBeenCalledTimes(1);
    expect(saveRepairedFiles.mock.calls[0]?.[4]).toBe(
      '[{"path":"app/page.tsx","content":"A"}]',
    );
    // The newer edit B must NOT be finalized as failed by either path.
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
    // The response surfaces the concurrent edit instead of a fake failure.
    expect(res.status).toBe(200);
    expect(body.repaired).toBe(false);
    expect(body.status).toBe("superseded");
    // Lease still released in finally.
    expect(releaseVersionLease).toHaveBeenCalledWith("ver-1", "run-1");
    // #260 P2: the current files (B) are re-verified on a fresh lease, scheduled
    // via after() (NOT a detached fire-and-forget). Run the scheduled callback
    // and assert it re-verifies this version.
    expect(afterCallbacks.value).toHaveLength(1);
    triggerServerVerification.mockResolvedValue(undefined);
    await afterCallbacks.value[0]?.();
    expect(triggerServerVerification).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "chat-1", versionId: "ver-1" }),
    );
  });

  // Ägarbeslut 2026-12-12: the customer learns why a repair past the two free
  // ones on a waived version costs credits.
  it.each([
    ["past the free ones, with the caller's yes", "paid", true, STREAM_INTERRUPTION_REPAIR_CAP_SV],
    ["within the free ones", "free", false, undefined],
  ])("answers a repair on a waived version %s with the right notice", async (_label, booking, acceptPaidRepair, notice) => {
    getGenerationBillingMarkerPolicy.mockResolvedValue(WAIVED_MARKER);
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1", verification_state: "failed" },
    });
    bookStreamInterruptionRepair.mockResolvedValueOnce(booking);

    const res = await POST(req({
      versionId: "ver-1",
      repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      acceptPaidRepair,
    }), { params: Promise.resolve({ chatId: "chat-1" }) });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe("superseded");
    expect(body.notice).toBe(notice);
    expect(prepareCredits).toHaveBeenCalledTimes(notice ? 1 : 0);
  });

  it.each([
    [{ id: "chat-1", model: "unknown-legacy-model" }, "medium"],
    [{ id: "chat-1", model: "gpt-6.2-sol", orchestration_snapshot: { modelTier: "premium" } }, "high"],
  ])("uses the manifest fixer phase for %j", async (chat, effort) => {
    getChat.mockResolvedValue(chat);
    const response = await POST(req({
      versionId: "ver-1",
      repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
    }), { params: Promise.resolve({ chatId: "chat-1" }) });

    expect(response.status).toBe(200);
    expect(runRepairLoop).toHaveBeenCalledWith(expect.objectContaining({
      fixerModel: "gpt-6.2-sol",
      fixerThinking: false,
      fixerReasoningEffort: effort,
    }));
  });

  // Förhandskollen och fixern hämtar beslutet ur samma funktion: nivån saldot
  // prissätts på har samma fixermodell som fixern faktiskt kör.
  describe("preflight and fixer share one decision", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it.each([
      ["Hög", "test-key", { id: "chat-1", model: "gpt-6.2-sol", orchestration_snapshot: { modelTier: "premium" } }, "max"],
      ["Låg", "test-key", { id: "chat-1", model: "gpt-6.2-sol", orchestration_snapshot: { modelTier: "pro" } }, "max"],
      ["gammal Astra-chatt", "test-key", { id: "chat-1", model: "gpt-6.2-astra" }, "ultra"],
      ["Super", "test-key", { id: "chat-1", model: "claude-fable-5.2", orchestration_snapshot: { modelTier: "super" } }, "super"],
      ["Super utan Claude-nyckel", "", { id: "chat-1", model: "claude-fable-5.2", orchestration_snapshot: { modelTier: "super" } }, "ultra"],
    ] as const)("for %s", async (_label, anthropicKey, chat, preflightTier) => {
      vi.stubEnv("ANTHROPIC_API_KEY", anthropicKey);
      getEngineVersionForChatByIdForRequest.mockResolvedValue({
        chat,
        version: { id: "ver-1" },
      });
      getChat.mockResolvedValue(chat);

      const response = await POST(req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }), { params: Promise.resolve({ chatId: "chat-1" }) });

      expect(response.status).toBe(200);
      expect(prepareCredits).toHaveBeenCalledWith(
        expect.any(Request),
        "prompt.refine",
        { modelId: preflightTier },
        { allowFreeGeneration: false },
      );
      const fixerModel = runRepairLoop.mock.calls[0]?.[0]?.fixerModel;
      expect(fixerModel).toBe(resolvePhaseModel(preflightTier, "fixer").modelId);
    });
  });
});

describe("POST repair — warning-only lint remains Advisory after repair", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    renewVersionLease.mockResolvedValue(undefined);
    markVersionRepairing.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
    getChat.mockResolvedValue(undefined);
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    shouldPromoteAfterRepair.mockResolvedValue({
      promote: true,
      results: [
        {
          check: "lint",
          passed: true,
          advisory: true,
          repairable: false,
          failureKind: null,
          warningCount: 2,
          exitCode: 0,
          output: "2 warnings",
          durationMs: 10,
        },
      ],
      verifyLaneDurationMs: 10,
      firstFailureCheck: null,
      jobStartedAt: null,
      jobFinishedAt: null,
    });
    saveRepairedFiles.mockResolvedValue({
      status: "saved",
      version: { id: "ver-1" },
    });
    runRepairLoop.mockImplementation(
      async (opts: {
        onAttemptPromotion: (
          content: string,
          method: "deterministic" | "llm",
        ) => Promise<{ promoted: boolean; payload: { newVersionId: string | null } }>;
      }) => {
        const attempt = await opts.onAttemptPromotion(
          '```tsx file="app/page.tsx"\nx\n```',
          "llm",
        );
        return {
          promoted: attempt.promoted,
          remainingErrors: 0,
          llmPasses: 1,
          method: "llm",
          payload: attempt.payload,
          earlyStopReason: null,
          improvedSyntax: false,
          noContext: false,
          errorManifest: null,
        };
      },
    );
  });

  it("logs warning metadata and emits lint_advisory instead of solid green", async () => {
    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: {
          qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }],
        },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe("repair_available");
    expect(emitBusEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        t: "version.degraded",
        kind: "lint_advisory",
        versionId: "ver-1",
        meta: expect.objectContaining({
          advisoryChecks: ["lint"],
          warningCount: 2,
        }),
      }),
    );
    expect(createEngineVersionErrorLogs).toHaveBeenCalledWith([
      expect.objectContaining({
        level: "warning",
        category: "preflight:quality-gate",
        message: expect.stringContaining("lint warnings"),
        meta: expect.objectContaining({
          passed: true,
          advisory: true,
          advisoryChecks: ["lint"],
          repass: true,
          promoted: true,
        }),
      }),
    ]);
  });
});

describe("POST repair — no-context AND stale-base must not fail the user's newer edit (#260 P2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    renewVersionLease.mockResolvedValue(undefined);
    markVersionRepairing.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
    getChat.mockResolvedValue(undefined);
    afterCallbacks.value = [];
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [] });
    // The save no-ops because a concurrent user edit advanced files_json.
    saveRepairedFiles.mockResolvedValue({ status: "stale_base" });
    // Drive a promotion attempt (which sets staleBaseNoOp) and THEN the
    // no-context branch. onNoContext must be guarded so it does NOT fail the
    // version once a stale-base no-op has occurred.
    runRepairLoop.mockImplementation(
      async (opts: {
        onAttemptPromotion: (
          content: string,
          method: "deterministic" | "llm",
        ) => Promise<{ promoted: boolean; payload: { newVersionId: string | null } }>;
        onNoContext?: () => Promise<void> | void;
      }) => {
        await opts.onAttemptPromotion('```tsx file="app/page.tsx"\nx\n```', "llm");
        await opts.onNoContext?.();
        return {
          promoted: false,
          remainingErrors: 0,
          llmPasses: 1,
          method: "llm",
          payload: { newVersionId: null },
          earlyStopReason: null,
          improvedSyntax: false,
          noContext: true,
          errorManifest: null,
        };
      },
    );
  });

  it("skips the no-context failVersionVerification and reports superseded on stale_base", async () => {
    const res = await POST(req({ versionId: "ver-1", repairContext: {} }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });
    const body = await res.json();

    // The no-context branch must NOT finalize the user's newer edit B as failed
    // from the stale repair(A).
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
    // Surfaced as superseded, not a plain no-context result that would imply B
    // itself is unrepairable.
    expect(res.status).toBe(200);
    expect(body.repaired).toBe(false);
    expect(body.status).toBe("superseded");
    // B is re-verified on a fresh lease, scheduled via after().
    expect(afterCallbacks.value).toHaveLength(1);
    triggerServerVerification.mockResolvedValue(undefined);
    await afterCallbacks.value[0]?.();
    expect(triggerServerVerification).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "chat-1", versionId: "ver-1" }),
    );
  });
});

describe("POST repair — build-originated stale-base re-verify forces the build gate (#265 F1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    renewVersionLease.mockResolvedValue(undefined);
    markVersionRepairing.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
    getChat.mockResolvedValue(undefined);
    afterCallbacks.value = [];
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [] });
    // A concurrent user edit advanced files_json, so the save no-ops.
    saveRepairedFiles.mockResolvedValue({ status: "stale_base" });
    runRepairLoop.mockImplementation(
      async (opts: {
        onAttemptPromotion: (
          content: string,
          method: "deterministic" | "llm",
        ) => Promise<{ promoted: boolean; payload: { newVersionId: string | null } }>;
      }) => {
        const attempt = await opts.onAttemptPromotion(
          '```tsx file="app/page.tsx"\nx\n```',
          "llm",
        );
        return {
          promoted: attempt.promoted,
          remainingErrors: 0,
          llmPasses: 1,
          method: "llm",
          payload: attempt.payload,
          earlyStopReason: null,
          improvedSyntax: false,
          noContext: false,
          errorManifest: null,
        };
      },
    );
  });

  it("threads forceBuildCheck:true into the after() re-verify when the repair was build-originated", async () => {
    const res = await POST(
      req({
        versionId: "ver-1",
        // Build-origin is driven by a `build` quality-gate failure.
        repairContext: {
          qualityGate: [{ check: "build", exitCode: 1, output: "next build failed" }],
        },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    expect(body.status).toBe("superseded");
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
    // The scheduled re-verify of B must keep `build` in its gate so a still-broken
    // next build cannot be false-greened by the typecheck-only design-preview lane.
    expect(afterCallbacks.value).toHaveLength(1);
    triggerServerVerification.mockResolvedValue(undefined);
    await afterCallbacks.value[0]?.();
    expect(triggerServerVerification).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "chat-1",
        versionId: "ver-1",
        forceBuildCheck: true,
      }),
    );
  });

  it("drives the build gate via qualityGateMeta.firstFailureCheck === 'build' too", async () => {
    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGateMeta: { firstFailureCheck: "build" } },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    expect(body.status).toBe("superseded");
    expect(afterCallbacks.value).toHaveLength(1);
    triggerServerVerification.mockResolvedValue(undefined);
    await afterCallbacks.value[0]?.();
    expect(triggerServerVerification).toHaveBeenCalledWith(
      expect.objectContaining({ forceBuildCheck: true }),
    );
  });
});

describe("POST repair — non-promoted repair re-checks base before failing (#265 F3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    renewVersionLease.mockResolvedValue(undefined);
    markVersionRepairing.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
    getChat.mockResolvedValue(undefined);
    afterCallbacks.value = [];
    // First read = base (A). The post-loop stale-base re-check reads again and
    // sees the user's newer edit (B) — files_json advanced past base.
    getVersionFilesSnapshot
      .mockResolvedValueOnce({
        files: [{ path: "app/page.tsx", content: "A" }],
        filesJson: '[{"path":"app/page.tsx","content":"A"}]',
      })
      .mockResolvedValue({
        files: [{ path: "app/page.tsx", content: "B" }],
        filesJson: '[{"path":"app/page.tsx","content":"B"}]',
      });
    // The loop exhausts without promoting and WITHOUT a stale_base save signal
    // (promotion gate never passed, so saveRepairedFiles is never reached).
    runRepairLoop.mockResolvedValue({
      promoted: false,
      remainingErrors: 0,
      llmPasses: 1,
      method: "llm",
      payload: { newVersionId: null },
      earlyStopReason: null,
      improvedSyntax: false,
      noContext: false,
      errorManifest: null,
    });
  });

  it("skips failVersionVerification and reports superseded when files_json advanced past base", async () => {
    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    // No promotion attempt reached saveRepairedFiles on this path.
    expect(saveRepairedFiles).not.toHaveBeenCalled();
    // The newer edit B must NOT be finalized as failed from the stale repair(A).
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    expect(body.repaired).toBe(false);
    expect(body.status).toBe("superseded");
    // B is re-verified on a fresh lease, scheduled via after().
    expect(afterCallbacks.value).toHaveLength(1);
    triggerServerVerification.mockResolvedValue(undefined);
    await afterCallbacks.value[0]?.();
    expect(triggerServerVerification).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "chat-1", versionId: "ver-1" }),
    );
  });

  it("still fails the version when files_json is unchanged (true unrepairable B)", async () => {
    // Base stays A on the re-check — no concurrent edit, so the version is
    // genuinely unrepairable and must be finalized as failed (not superseded).
    getVersionFilesSnapshot.mockReset();
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    failVersionVerification.mockResolvedValue({ id: "ver-1" });
    // The route's own gate fails the code, as the real loop's final gate would.
    shouldPromoteAfterRepair.mockResolvedValue({
      promote: false,
      results: [{ check: "typecheck", passed: false, exitCode: 2, output: "TS2322" }],
    });
    runRepairLoop.mockImplementation(async (opts: {
      onAttemptPromotion: (content: string, method: "deterministic" | "llm") => Promise<unknown>;
    }) => {
      await opts.onAttemptPromotion('```tsx file="app/page.tsx"\nA\n```', "llm");
      return { promoted: false, remainingErrors: 0, llmPasses: 1, method: "llm", payload: { newVersionId: null },
        earlyStopReason: "no_improvement", improvedSyntax: false, noContext: false, errorManifest: null };
    });

    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    expect(failVersionVerification).toHaveBeenCalledTimes(1);
    expect(body.status).toBe("completed");
    // No stale-base recovery scheduled when nothing advanced.
    expect(afterCallbacks.value).toHaveLength(0);
    // F07: the route's gate still fails the code after the repair; an open order is stopped as rejected.
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({ chatId: "chat-1", versionId: "ver-1",
      verdict: "rejected", source: "repair_route", repairRequest: PAID_REQUEST });
  });

  it.each([
    [{ applied: false, reason: "cas_miss" }, false],
    [{ applied: true }, true],
  ])("F07: when this run lost the fail, settles only if the unleased fallback applied (%o)", async (unleased, settles) => {
    getVersionFilesSnapshot.mockReset();
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    failVersionVerification.mockResolvedValue(null);
    failVersionVerificationIfUnleased.mockResolvedValue(unleased);
    // The route's gate fails the code, so the run's verdict is `rejected`.
    shouldPromoteAfterRepair.mockResolvedValue({
      promote: false,
      results: [{ check: "typecheck", passed: false, exitCode: 2, output: "TS2322" }],
    });
    runRepairLoop.mockImplementation(async (opts: {
      onAttemptPromotion: (content: string, method: "deterministic" | "llm") => Promise<unknown>;
    }) => {
      await opts.onAttemptPromotion('```tsx file="app/page.tsx"\nA\n```', "llm");
      return { promoted: false, remainingErrors: 0, llmPasses: 1, method: "llm", payload: { newVersionId: null },
        earlyStopReason: "no_improvement", improvedSyntax: false, noContext: false, errorManifest: null };
    });

    await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    if (settles) {
      expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({ chatId: "chat-1", versionId: "ver-1",
        verdict: "rejected", source: "repair_route", repairRequest: PAID_REQUEST });
    } else {
      expect(settleFailedOrder).not.toHaveBeenCalled();
    }
  });
});

describe("POST repair — catch must not fail B after a stale-base no-op (#260 P2 / Bugbot HIGH)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    renewVersionLease.mockResolvedValue(undefined);
    markVersionRepairing.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
    getChat.mockResolvedValue(undefined);
    afterCallbacks.value = [];
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [] });
    // The promotion attempt no-ops on stale_base (concurrent edit) -> sets
    // staleBaseNoOp, and THEN the loop throws. The catch must NOT fail B.
    saveRepairedFiles.mockResolvedValue({ status: "stale_base" });
    runRepairLoop.mockImplementation(
      async (opts: {
        onAttemptPromotion: (
          content: string,
          method: "deterministic" | "llm",
        ) => Promise<{ promoted: boolean; payload: { newVersionId: string | null } }>;
      }) => {
        await opts.onAttemptPromotion('```tsx file="app/page.tsx"\nx\n```', "llm");
        throw new Error("boom after stale-base no-op");
      },
    );
  });

  it("does NOT fail the version on a crash once staleBaseNoOp is set, and still re-verifies B", async () => {
    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    // Crash path returns 500, but B is NOT finalized as failed from stale repair(A).
    expect(res.status).toBe(500);
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
    // The finally still schedules the re-verify of B via after().
    expect(afterCallbacks.value).toHaveLength(1);
    triggerServerVerification.mockResolvedValue(undefined);
    await afterCallbacks.value[0]?.();
    expect(triggerServerVerification).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "chat-1", versionId: "ver-1" }),
    );
  });
});

describe("POST repair — catch re-reads base when the crash precedes staleBaseNoOp (#260 P2 / Bugbot HIGH)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    renewVersionLease.mockResolvedValue(undefined);
    markVersionRepairing.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
    getChat.mockResolvedValue(undefined);
    afterCallbacks.value = [];
    // Initial snapshot = base A; the catch re-read returns the advanced files B
    // (a concurrent user edit landed during the repair).
    getVersionFilesSnapshot.mockReset();
    getVersionFilesSnapshot.mockResolvedValueOnce({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "B" }],
      filesJson: '[{"path":"app/page.tsx","content":"B"}]',
    });
    // The loop throws BEFORE any promotion attempt -> staleBaseNoOp is still false
    // when the catch runs; the catch must re-read the base to detect the edit.
    runRepairLoop.mockImplementation(async () => {
      throw new Error("boom before any flag was set");
    });
  });

  it("does NOT fail B on a crash when files_json advanced before the flag was set", async () => {
    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(500);
    // B was advanced concurrently -> must NOT be finalized as failed.
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
    // The catch flips staleBaseNoOp, so the finally schedules the re-verify of B.
    expect(afterCallbacks.value).toHaveLength(1);
    triggerServerVerification.mockResolvedValue(undefined);
    await afterCallbacks.value[0]?.();
    expect(triggerServerVerification).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "chat-1", versionId: "ver-1" }),
    );
  });

  it("DOES fail B on a crash when files_json is unchanged (genuine crash, no concurrent edit)", async () => {
    // Both the initial snapshot and the catch re-read return base A.
    getVersionFilesSnapshot.mockReset();
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    failVersionVerification.mockResolvedValue({ id: "ver-1" });

    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Repair failed" });
    // No concurrent edit -> the crash legitimately fails the version.
    expect(failVersionVerification).toHaveBeenCalledWith(
      "ver-1",
      "Repair crashed unexpectedly.",
      "run-1",
    );
    expect(afterCallbacks.value).toHaveLength(0);
    // F07 (N1 on #2230): a crash in a run the caller started is never our
    // fault, and no check of the route refused the code before it: no verdict.
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });

  it("binds the unleased fail CAS to the post-lease snapshot revision, not the pre-lease tenant read (L5)", async () => {
    getRequestUserId.mockResolvedValue("user-1");
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: {
        id: "ver-1",
        files_revision: "rev-pre-lease",
        verification_state: "failed",
      },
    });
    getVersionFilesSnapshot.mockReset();
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "B" }],
      filesJson: '[{"path":"app/page.tsx","content":"B"}]',
      filesRevision: "rev-post-lease",
      verificationState: "failed",
    });
    failVersionVerification.mockResolvedValue(null);
    failVersionVerificationIfUnleased.mockResolvedValue({
      applied: false,
      reason: "cas_miss",
    });

    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(res.status).toBe(500);
    expect(acquireVersionLease.mock.invocationCallOrder[0]).toBeLessThan(
      getVersionFilesSnapshot.mock.invocationCallOrder[0],
    );
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledWith(
      "ver-1",
      expect.stringContaining("Repair crashed"),
      { verificationState: "repairing", filesRevision: "rev-post-lease" },
    );
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalledWith(
      "ver-1",
      expect.anything(),
      expect.objectContaining({ filesRevision: "rev-pre-lease" }),
    );
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalledWith(
      "ver-1",
      expect.anything(),
      expect.objectContaining({ verificationState: "failed" }),
    );
  });
});

describe("POST repair — Fas 3 base-aware early abort (superseded mid-loop)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    renewVersionLease.mockResolvedValue(undefined);
    markVersionRepairing.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
    getChat.mockResolvedValue(undefined);
    afterCallbacks.value = [];
    // Initial snapshot = base A; every later read (the shouldAbortSuperseded
    // callback) sees the user's newer edit B — files_json advanced mid-loop.
    getVersionFilesSnapshot
      .mockResolvedValueOnce({
        files: [{ path: "app/page.tsx", content: "A" }],
        filesJson: '[{"path":"app/page.tsx","content":"A"}]',
      })
      .mockResolvedValue({
        files: [{ path: "app/page.tsx", content: "B" }],
        filesJson: '[{"path":"app/page.tsx","content":"B"}]',
      });
    // The loop honors the route's callback exactly like the real
    // implementation: superseded at pass start → early abort, no LLM pass.
    runRepairLoop.mockImplementation(
      async (opts: {
        shouldAbortSuperseded?: () => Promise<boolean> | boolean;
      }) => {
        const superseded = await opts.shouldAbortSuperseded?.();
        return {
          promoted: false,
          remainingErrors: 0,
          llmPasses: 0,
          method: "llm",
          payload: { newVersionId: null },
          earlyStopReason: superseded ? "superseded" : null,
          improvedSyntax: false,
          noContext: false,
          errorManifest: null,
        };
      },
    );
  });

  it("aborts with status superseded, never fails B, releases the lease and re-verifies B", async () => {
    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    // The route threads the Fas 3 RepairGate params into the loop.
    const loopArgs = runRepairLoop.mock.calls[0]?.[0] as {
      repairLedger?: unknown;
      repairScopeId?: string;
      shouldAbortSuperseded?: unknown;
      verbatimRepo?: boolean;
    };
    expect(loopArgs.repairLedger).toBeTruthy();
    expect(loopArgs.repairScopeId).toBe("ver-1:manual-repair");
    expect(typeof loopArgs.shouldAbortSuperseded).toBe("function");
    expect(loopArgs.verbatimRepo).toBe(false);

    // Early abort: no save was attempted, B is never failed from the stale
    // repair, and the outcome surfaces as superseded.
    expect(saveRepairedFiles).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    expect(body.repaired).toBe(false);
    expect(body.status).toBe("superseded");
    expect(body.earlyStopReason).toBe("superseded");
    // Lease released in finally (early abort must not leak the lease).
    expect(releaseVersionLease).toHaveBeenCalledWith("ver-1", "run-1");
    // The current files (B) are re-verified on a fresh lease via after().
    expect(afterCallbacks.value).toHaveLength(1);
    triggerServerVerification.mockResolvedValue(undefined);
    await afterCallbacks.value[0]?.();
    expect(triggerServerVerification).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "chat-1", versionId: "ver-1" }),
    );
  });
});

// Prod chat 1c34592c v3 (2026-07-02): the post-repair gate's preview-host fetch
// failed (Fly VM unreachable) and the catch-all finalized the version as
// `failed` with "Repair crashed: fetch failed" — a false-RED about infra. An
// unreachable verify lane never evaluated the code, so the route must mirror
// quality-gate/route.ts: reset to `pending` and return a retryable 503.
describe("POST repair — unreachable verify lane must not fail the version (false-RED)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    renewVersionLease.mockResolvedValue(undefined);
    markVersionRepairing.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
    getChat.mockResolvedValue(undefined);
    afterCallbacks.value = [];
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    resetVersionVerificationToPending.mockResolvedValue({ id: "ver-1" });
    // The promotion attempt's quality gate throws because preview-host is
    // unreachable (undici "fetch failed" → typed retryable error).
    shouldPromoteAfterRepair.mockRejectedValue(
      new QualityGateUnavailableError("fetch failed", true),
    );
    runRepairLoop.mockImplementation(
      async (opts: {
        onAttemptPromotion: (
          content: string,
          method: "deterministic" | "llm",
        ) => Promise<{ promoted: boolean; payload: { newVersionId: string | null } }>;
      }) => {
        await opts.onAttemptPromotion('```tsx file="app/page.tsx"\nx\n```', "deterministic");
        throw new Error("unreachable — the promotion attempt already threw");
      },
    );
  });

  it("returns retryable 503, resets to pending and never writes 'Repair crashed'", async () => {
    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.code).toBe("quality_gate_unavailable");
    expect(body.retryable).toBe(true);
    // The version must NOT be finalized as failed — the gate never ran.
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
    // Honest resting state instead: pending (awaiting verification, retryable).
    expect(resetVersionVerificationToPending).toHaveBeenCalledWith(
      "ver-1",
      undefined,
      "run-1",
    );
    // Lease still released in finally.
    expect(releaseVersionLease).toHaveBeenCalledWith("ver-1", "run-1");
  });
});

describe("POST repair — stillMissing protected path must not persist (SM-034)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    protectedReinjectStillMissing.value = ["app/api/placeholder/route.ts"];
    getRequestUserId.mockResolvedValue("user-1");
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    renewVersionLease.mockResolvedValue(undefined);
    markVersionRepairing.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
    getChat.mockResolvedValue(undefined);
    afterCallbacks.value = [];
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [] });
    saveRepairedFiles.mockResolvedValue({
      status: "saved",
      version: { id: "ver-1" },
    });
    failVersionVerification.mockResolvedValue({ id: "ver-1" });
    runRepairLoop.mockImplementation(
      async (opts: {
        onAttemptPromotion: (
          content: string,
          method: "deterministic" | "llm",
        ) => Promise<{ promoted: boolean; payload: { newVersionId: string | null } }>;
      }) => {
        const attempt = await opts.onAttemptPromotion(
          '```tsx file="app/page.tsx"\nx\n```',
          "llm",
        );
        return {
          promoted: attempt.promoted,
          remainingErrors: 0,
          llmPasses: 1,
          method: "llm",
          payload: attempt.payload,
          earlyStopReason: null,
          improvedSyntax: false,
          noContext: false,
          errorManifest: null,
        };
      },
    );
  });

  it("does not save and names the missing file in the existing fail channel", async () => {
    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    expect(saveRepairedFiles).not.toHaveBeenCalled();
    expect(shouldPromoteAfterRepair).not.toHaveBeenCalled();
    expect(failVersionVerification).toHaveBeenCalledWith(
      "ver-1",
      expect.stringContaining("app/api/placeholder/route.ts"),
      "run-1",
    );
    expect(res.status).toBe(200);
    expect(body.repaired).toBe(false);
    expect(body.reason).toContain("app/api/placeholder/route.ts");
    expect(body.reason).toContain("sparades inte");
  });

  it("does not save when a later pass would succeed after an earlier stillMissing block", async () => {
    protectedReinjectStillMissing.queue = [["app/api/placeholder/route.ts"], []];
    runRepairLoop.mockImplementation(
      async (opts: {
        onAttemptPromotion: (
          content: string,
          method: "deterministic" | "llm",
        ) => Promise<{ promoted: boolean; payload: { newVersionId: string | null } }>;
      }) => {
        const first = await opts.onAttemptPromotion(
          '```tsx file="app/page.tsx"\nx\n```',
          "deterministic",
        );
        const second = await opts.onAttemptPromotion(
          '```tsx file="app/page.tsx"\nx\n```',
          "llm",
        );
        return {
          promoted: first.promoted || second.promoted,
          remainingErrors: 0,
          llmPasses: 1,
          method: "llm",
          payload: second.payload,
          earlyStopReason: null,
          improvedSyntax: false,
          noContext: false,
          errorManifest: null,
        };
      },
    );

    const res = await POST(
      req({
        versionId: "ver-1",
        repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    const body = await res.json();

    expect(saveRepairedFiles).not.toHaveBeenCalled();
    expect(res.status).toBe(200);
    expect(body.repaired).toBe(false);
    expect(body.reason).toContain("app/api/placeholder/route.ts");
    expect(failVersionVerification).toHaveBeenCalledWith(
      "ver-1",
      expect.stringContaining("app/api/placeholder/route.ts"),
      "run-1",
    );
  });
});

// Ägarbeslut 2026-12-12 («ja 2»): a free repair on a waived version goes back
// when the repair delivered nothing, also after the lease was taken. A repair
// that ran and finished keeps its slot, and a paid one is charged as usual.
describe("POST repair — gives a free repair back when it delivered nothing", () => {
  type LoopOptions = {
    onAttemptPromotion: (
      content: string,
      method: "deterministic" | "llm",
    ) => Promise<{ promoted: boolean; payload: { newVersionId: string | null } }>;
    onNoContext?: () => Promise<void> | void;
  };
  const loopResult = (overrides: Record<string, unknown> = {}) => ({
    promoted: false,
    remainingErrors: 0,
    llmPasses: 1,
    method: "llm",
    payload: { newVersionId: null },
    earlyStopReason: null,
    improvedSyntax: false,
    noContext: false,
    errorManifest: null,
    ...overrides,
  });
  const post = (body: Record<string, unknown> = {}) => POST(req({
    versionId: "ver-1",
    repairContext: { qualityGate: [{ check: "typecheck", exitCode: 1, output: "boom" }] },
    ...body,
  }), { params: Promise.resolve({ chatId: "chat-1" }) });
  const bookedClaimKey = () =>
    (bookStreamInterruptionRepair.mock.calls[0]?.[0] as { claimKey: string }).claimKey;

  beforeEach(() => {
    vi.clearAllMocks();
    getRequestUserId.mockResolvedValue("user-1");
    getGenerationBillingMarkerPolicy.mockResolvedValue(WAIVED_MARKER);
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1", verification_state: "failed" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    renewVersionLease.mockResolvedValue(undefined);
    markVersionRepairing.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
    getChat.mockResolvedValue(undefined);
    afterCallbacks.value = [];
    getVersionFilesSnapshot.mockReset().mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    failVersionVerification.mockResolvedValue({ id: "ver-1" });
    resetVersionVerificationToPending.mockResolvedValue({ id: "ver-1" });
  });

  it("when there was nothing to repair (no context)", async () => {
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      await opts.onNoContext?.();
      return loopResult({ llmPasses: 0, noContext: true });
    });

    const res = await post();

    expect(res.status).toBe(200);
    expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith({ versionId: "ver-1", claimKey: bookedClaimKey() });
  });

  it("when the verify lane was unreachable (503 quality_gate_unavailable)", async () => {
    shouldPromoteAfterRepair.mockRejectedValue(new QualityGateUnavailableError("fetch failed", true));
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      await opts.onAttemptPromotion('```tsx file="app/page.tsx"\nx\n```', "deterministic");
      throw new Error("unreachable");
    });

    const res = await post();

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "quality_gate_unavailable" });
    expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith({ versionId: "ver-1", claimKey: bookedClaimKey() });
  });

  it("when the repair crashed (500)", async () => {
    runRepairLoop.mockImplementation(async () => {
      throw new Error("boom");
    });

    const res = await post();

    expect(res.status).toBe(500);
    expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith({ versionId: "ver-1", claimKey: bookedClaimKey() });
  });

  it("but keeps it when the repair ran and finished without a fix", async () => {
    runRepairLoop.mockResolvedValue(loopResult());

    const res = await post();

    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe("completed");
    expect(releaseStreamInterruptionRepair).not.toHaveBeenCalled();
  });

  // P2 on the final review of #2246 (G1): a crash or an unreachable verify
  // lane is our failure, so a paid booking is no longer charged: the request
  // is stopped as `our_fault` first (P1), then the booking goes back.
  it.each([
    ["the repair crashed", new Error("boom"), 500, "repair_route_crash"],
    ["the verify lane was unreachable", new QualityGateUnavailableError("fetch failed", true), 503,
      "repair_route_gate_unavailable"],
  ])("and gives a paid repair back when %s: stopped as our fault first, then released", async (
    _label, error, status, source,
  ) => {
    bookStreamInterruptionRepair.mockResolvedValueOnce("paid");
    runRepairLoop.mockImplementation(async () => {
      throw error;
    });

    const res = await post({ acceptPaidRepair: true });

    expect(res.status).toBe(status);
    expect(settleRepairInterruptedByOurFault).toHaveBeenCalledExactlyOnceWith({ chatId: "chat-1", versionId: "ver-1",
      repairRequest: { claimKey: bookedClaimKey(), ordinaryPaid: true }, source });
    expect(releaseStreamInterruptionRepair).toHaveBeenCalledExactlyOnceWith({ versionId: "ver-1",
      claimKey: bookedClaimKey(), includePaid: true });
    expect(settleRepairInterruptedByOurFault.mock.invocationCallOrder[0]).toBeLessThan(
      releaseStreamInterruptionRepair.mock.invocationCallOrder[0]!);
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });

  // The billing service's own check (`writeQualityGateRepairStop`): on a waived
  // version the stop is written only while the request is among the paid
  // bookings, which the release removes. With the bookings kept here, the
  // route's order decides whether the paid request is stopped (P1).
  it("P1: the paid request is stopped while its booking still stands, so the stop is written", async () => {
    const paid = new Set<string>();
    const stops: string[] = [];
    bookStreamInterruptionRepair.mockImplementationOnce(async ({ claimKey }: { claimKey: string }) => {
      paid.add(claimKey);
      return "paid";
    });
    releaseStreamInterruptionRepair.mockImplementation(async ({ claimKey }: { claimKey: string }) => {
      paid.delete(claimKey);
    });
    settleRepairInterruptedByOurFault.mockImplementation(async ({ repairRequest }: { repairRequest: { claimKey: string } }) => {
      if (!paid.has(repairRequest.claimKey)) return false;
      stops.push(repairRequest.claimKey);
      return true;
    });
    runRepairLoop.mockImplementation(async () => {
      throw new Error("boom");
    });

    await post({ acceptPaidRepair: true });

    expect(stops).toEqual([bookedClaimKey()]);
    expect(paid.size).toBe(0);
  });
});

// F07 (N1 and N4 on #2230): the route runs on the caller's own request and
// context, so none of its verdicts is `our_fault`. `rejected` needs a refusal
// from the route's own checks in this run; otherwise there is no verdict and the
// order stays open. Ported from the reviewer's probe (empty `repairContext`).
describe("POST repair — F07 verdicts come from the route's own checks", () => {
  type LoopOptions = {
    failedOutputs: unknown[];
    contextLines: string[];
    onAttemptPromotion: (content: string, method: "deterministic" | "llm") => Promise<{ promoted: boolean }>;
    onNoContext?: () => Promise<void> | void;
  };
  const PAID_OPEN_MARKER = {
    freeGenerationEligible: false,
    freeGenerationApplied: false,
    campaignFreeApplied: false,
    campaignEntitlementId: null,
    campaignPhase: null,
  };
  const GATE_REFUSES = {
    promote: false,
    results: [{ check: "typecheck", passed: false, exitCode: 2, output: "TS2322" }],
  };
  const GATE_COULD_NOT_RUN = { promote: false, results: null };
  const CANDIDATE = '```tsx file="app/page.tsx"\nA\n```';
  const loopResult = (overrides: Record<string, unknown> = {}) => ({
    promoted: false,
    remainingErrors: 0,
    llmPasses: 1,
    method: "llm",
    payload: { newVersionId: null },
    earlyStopReason: null,
    improvedSyntax: false,
    noContext: false,
    errorManifest: null,
    ...overrides,
  });
  // The real loop's order on a syntax-valid version: the deterministic gate,
  // then the no-context exit when there is nothing to repair from.
  const noContextLoop = async (opts: LoopOptions) => {
    await opts.onAttemptPromotion(CANDIDATE, "deterministic");
    await opts.onNoContext?.();
    return loopResult({ llmPasses: 0, method: null, payload: undefined, noContext: true });
  };
  const post = (repairContext: Record<string, unknown>) =>
    POST(req({ versionId: "ver-1", repairContext }), { params: Promise.resolve({ chatId: "chat-1" }) });
  const GATE_CONTEXT = { qualityGate: [{ check: "typecheck", exitCode: 2, output: "TS2322" }] };
  const rejected = { chatId: "chat-1", versionId: "ver-1", verdict: "rejected", source: "repair_route", repairRequest: PAID_REQUEST };
  // A free repair is part of its version's order: nothing of its own to stop (R2).
  const rejectedFree = { chatId: "chat-1", versionId: "ver-1", verdict: "rejected", source: "repair_route" };
  // SM-195: the state the version had before this call, both in the scoped
  // read and in the row the route reads under its lease.
  const versionWas = (state: string) => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1", verification_state: state },
    });
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
      verificationState: state,
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    getRequestUserId.mockResolvedValue("user-1");
    getGenerationBillingMarkerPolicy.mockResolvedValue(PAID_OPEN_MARKER);
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat-1" },
      version: { id: "ver-1", verification_state: "repair_available" },
    });
    acquireVersionLease.mockResolvedValue({ runId: "run-1" });
    releaseVersionLease.mockResolvedValue(undefined);
    renewVersionLease.mockResolvedValue(undefined);
    markVersionRepairing.mockResolvedValue(undefined);
    createEngineVersionErrorLogs.mockResolvedValue([]);
    getChat.mockResolvedValue(undefined);
    afterCallbacks.value = [];
    getVersionFilesSnapshot.mockReset().mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
    });
    failVersionVerification.mockResolvedValue({ id: "ver-1" });
    shouldPromoteAfterRepair.mockResolvedValue(GATE_REFUSES);
    runRepairLoop.mockImplementation(noContextLoop);
  });

  // SM-195 changed this locked test: it said `rejected` for all three states.
  // Without repair context nothing was repaired, so only a version that was
  // already failed before the call is stopped; on a `pending` version an empty
  // call fails the row but gives no verdict. On a `repair_available` version
  // it is refused with 409 before anything runs (the owner's decision
  // 2026-12-14, the SM-195 tests below), so that row left this table.
  it.each([
    ["pending", null],
    ["failed", "rejected"],
  ] as const)(
    "no context (empty repairContext) on a %s version the gate refuses: verdict %s, never our fault",
    async (state, verdict) => {
      versionWas(state);
      let seen: { failedOutputs: unknown[]; contextLines: string[] } | null = null;
      runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
        seen = { failedOutputs: opts.failedOutputs, contextLines: opts.contextLines };
        return noContextLoop(opts);
      });

      const res = await post({});

      expect(res.status).toBe(200);
      expect(seen).toEqual({ failedOutputs: [], contextLines: [] });
      expect(shouldPromoteAfterRepair).toHaveBeenCalledTimes(1);
      expect(failVersionVerification).toHaveBeenCalledWith(
        "ver-1", "Repair attempted but no actionable error context available.", "run-1");
      if (verdict) expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
      else expect(settleFailedOrder).not.toHaveBeenCalled();
      expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
    },
  );

  it("SM-195: with repair context the gate's refusal is rejected on a repair_available version", async () => {
    versionWas("repair_available");
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      await opts.onAttemptPromotion(CANDIDATE, "deterministic");
      await opts.onAttemptPromotion(CANDIDATE, "llm");
      return loopResult();
    });

    await post(GATE_CONTEXT);

    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
  });

  it("SM-195: a missing protected file without context on a pending version: no verdict", async () => {
    versionWas("pending");
    protectedReinjectStillMissing.value = ["app/api/placeholder/route.ts"];

    await post({});

    expect(failVersionVerification).toHaveBeenCalledTimes(1);
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });

  // SM-195 (the owner's decision 2026-12-14): an empty `/repair` on a version
  // with a saved repair awaiting acceptance answers 409 before the billing
  // preflight, the lease and any write. Without the refusal the first call
  // failed the row without a verdict and the second read `failed` and gave
  // `rejected`: the order cost 0 and the version got two free repairs.
  const nothingRanOrWasWritten = () => {
    for (const untouched of [getGenerationBillingMarkerPolicy, getQualityGateVersionRepairCap,
      bookStreamInterruptionRepair, prepareCredits, establishGenerationBilling, appendGenerationBillingClaimKey,
      acquireVersionLease, getVersionFilesSnapshot, markVersionRepairing, markQualityGateOpenRepair, runRepairLoop,
      shouldPromoteAfterRepair, failVersionVerification, failVersionVerificationIfUnleased, settleFailedOrder,
      settleRepairInterruptedByOurFault, admitOurCostRunForChat, recordOurCostRunForChat, releaseOurCostRunForChat,
      releaseStreamInterruptionRepair, restoreQualityGateOpenRepair]) {
      expect(untouched).not.toHaveBeenCalled();
    }
  };

  it.each([
    ["no context at all", {}],
    ["empty lists", { qualityGate: [], visualQA: [], currentVersionErrors: [], previousVersionErrors: [] }],
    ["blank error lines and only the gate's timing", {
      currentVersionErrors: ["  "], previousVersionErrors: [""],
      qualityGateMeta: { firstFailureCheck: "typecheck", verifyLaneDurationMs: 40 } }],
  ])("SM-195: an empty call (%s) on a repair_available version: 409 before anything runs, twice in a row", async (_label, repairContext) => {
    versionWas("repair_available");

    for (let call = 0; call < 2; call += 1) {
      const res = await post(repairContext);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: "repair_awaiting_acceptance", retryable: false });
    }
    nothingRanOrWasWritten();
  });

  it("SM-195: a repair saved between the read and the lease: 409 under the lease, the booking back, nothing else", async () => {
    versionWas("failed");
    getVersionFilesSnapshot.mockResolvedValue({
      files: [{ path: "app/page.tsx", content: "A" }],
      filesJson: '[{"path":"app/page.tsx","content":"A"}]',
      verificationState: "repair_available",
    });
    getGenerationBillingMarkerPolicy.mockResolvedValue({ ...PAID_OPEN_MARKER, qualityGateStopped: true });
    bookStreamInterruptionRepair.mockResolvedValue("paid");

    const res = await POST(req({ versionId: "ver-1", repairContext: {}, acceptPaidRepair: true }),
      { params: Promise.resolve({ chatId: "chat-1" }) });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "repair_awaiting_acceptance" });
    const booked = (bookStreamInterruptionRepair.mock.calls[0]?.[0] as { claimKey: string }).claimKey;
    expect(releaseStreamInterruptionRepair).toHaveBeenCalledExactlyOnceWith({ versionId: "ver-1", claimKey: booked,
      includePaid: true });
    expect(releaseVersionLease).toHaveBeenCalledWith("ver-1", "run-1");
    for (const untouched of [markVersionRepairing, markQualityGateOpenRepair, runRepairLoop, shouldPromoteAfterRepair,
      failVersionVerification, settleFailedOrder, settleRepairInterruptedByOurFault, recordOurCostRunForChat]) {
      expect(untouched).not.toHaveBeenCalled();
    }
  });

  it("SM-195: a repair with context on a repair_available version still runs and reaches the gate", async () => {
    versionWas("repair_available");
    shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [] });
    saveRepairedFiles.mockResolvedValueOnce({ status: "saved", version: { id: "ver-1" } });
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      const attempt = await opts.onAttemptPromotion(CANDIDATE, "llm");
      return loopResult({ promoted: attempt.promoted });
    });

    const res = await post(GATE_CONTEXT);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ repaired: true, status: "repair_available" });
    expect(markVersionRepairing).toHaveBeenCalledTimes(1);
    expect(shouldPromoteAfterRepair).toHaveBeenCalledTimes(1);
    expect(saveRepairedFiles).toHaveBeenCalledTimes(1);
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });

  it("no context on a free-slot version: rejected too (counted in the block)", async () => {
    versionWas("failed");
    getGenerationBillingMarkerPolicy.mockResolvedValue({
      ...PAID_OPEN_MARKER, freeGenerationEligible: true, freeGenerationApplied: true });

    const res = await post({});

    expect(res.status).toBe(200);
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejectedFree);
  });

  // SM-198: once the route holds the lease and marks the row repairing, its
  // request is the version's open repair, so a verdict that names no request
  // (the watchdog after a hard kill) stops it when it was paid.
  // SM-195: the no-context tests below run on a failed version, where an
  // empty call still runs (on `repair_available` it is refused with 409).
  it("SM-198: marks a paid repair as the version's open repair, vouched as paid, after the row is marked repairing", async () => {
    versionWas("failed");
    await post({});

    expect(markQualityGateOpenRepair).toHaveBeenCalledExactlyOnceWith({
      chatId: "chat-1", versionId: "ver-1", repairRequest: PAID_REQUEST });
    expect(markVersionRepairing.mock.invocationCallOrder[0]).toBeLessThan(
      markQualityGateOpenRepair.mock.invocationCallOrder[0]!);
  });

  it("SM-198: marks a free repair without the paid word, so a verdict on it stops nothing", async () => {
    versionWas("failed");
    getGenerationBillingMarkerPolicy.mockResolvedValue({
      ...PAID_OPEN_MARKER, freeGenerationEligible: true, freeGenerationApplied: true });

    await post({});

    expect(markQualityGateOpenRepair).toHaveBeenCalledExactlyOnceWith({
      chatId: "chat-1", versionId: "ver-1", repairRequest: { claimKey: expect.any(String) } });
  });

  it("SM-198: a repair that never got the lease marks nothing, and a failed mark does not stop the repair", async () => {
    versionWas("failed");
    acquireVersionLease.mockResolvedValueOnce(null);
    expect((await post({})).status).toBe(409);
    expect(markQualityGateOpenRepair).not.toHaveBeenCalled();

    markQualityGateOpenRepair.mockRejectedValueOnce(new Error("db down"));
    expect((await post({})).status).toBe(200);
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
  });

  it.each([
    ["the gate could not run", GATE_COULD_NOT_RUN],
    ["the gate ran no check", { promote: false, results: [] }],
  ])("no context when %s: the version fails but there is no verdict", async (_label, gate) => {
    versionWas("failed");
    shouldPromoteAfterRepair.mockResolvedValue(gate);

    const res = await post({});

    expect(res.status).toBe(200);
    expect(failVersionVerification).toHaveBeenCalledWith(
      "ver-1", "Repair attempted but no actionable error context available.", "run-1");
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });

  // Point D (fynd D1 on #2230): a tooling or configuration failure is not the
  // customer's code, so it never counts toward the build block; the chain and
  // `/quality-gate` call it our fault, and the route gives no verdict.
  it.each([
    ["only a tooling failure", [{ check: "build", passed: false, repairable: false, exitCode: 1, output: "ENOSPC" }]],
    ["a tooling failure and an advisory finding", [
      { check: "build", passed: false, repairable: false, exitCode: 1, output: "ENOSPC" },
      { check: "lint", passed: false, advisory: true, exitCode: 0, output: "warning" },
    ]],
  ])("the gate saw %s: the version fails but there is no verdict", async (_label, results) => {
    versionWas("failed");
    shouldPromoteAfterRepair.mockResolvedValue({ promote: false, results });

    const res = await post({});

    expect(res.status).toBe(200);
    expect(failVersionVerification).toHaveBeenCalledWith(
      "ver-1", "Repair attempted but no actionable error context available.", "run-1");
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });

  it("the gate saw a code failure next to a tooling failure: rejected", async () => {
    versionWas("failed");
    shouldPromoteAfterRepair.mockResolvedValue({ promote: false, results: [
      { check: "build", passed: false, repairable: false, exitCode: 1, output: "ENOSPC" },
      { check: "typecheck", passed: false, repairable: true, exitCode: 2, output: "TS2322" },
    ] });

    await post({});

    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
  });

  // N1 and M1 on #2246: an install that failed on our own tooling is no verdict
  // on the code, though the host marks it `repairable: true`. The run ended in
  // our fault: a paid request is stopped as `our_fault` (it costs 0), a
  // booking goes back, also a paid one, and the version gets no `rejected`.
  describe("M1: a gate that refused only on our install tooling is our cost", () => {
    const installFailedOn = (reason: string) => ({ promote: false, results: [{
      check: "install", passed: false, repairable: true, exitCode: 1,
      output: `npm install --no-audit --include=dev failed with exit code 1 (${reason})`,
    }] });
    // PR E (replacing F2 on #2254): the stop counts in no cap of the
    // customer's; the run counts once in the internal guard on our cost.
    const ourTooling = { chatId: "chat-1", versionId: "ver-1", repairRequest: PAID_REQUEST,
      source: "repair_route_our_tooling" };
    const fixerRan = async (opts: LoopOptions) => {
      await opts.onAttemptPromotion(CANDIDATE, "deterministic");
      await opts.onAttemptPromotion(CANDIDATE, "llm");
      return loopResult();
    };

    it.each(["timeout", "network", "out_of_memory", "killed_by_signal:SIGKILL", "no_output"])(
      "%s after the fixer ran: the paid request is stopped as our fault, no verdict",
      async (reason) => {
        shouldPromoteAfterRepair.mockResolvedValue(installFailedOn(reason));
        runRepairLoop.mockImplementation(fixerRan);

        const res = await post(GATE_CONTEXT);

        expect(res.status).toBe(200);
        expect(settleRepairInterruptedByOurFault).toHaveBeenCalledExactlyOnceWith(ourTooling);
        expect(failVersionVerification).toHaveBeenCalledTimes(1);
        expect(settleFailedOrder).not.toHaveBeenCalled();
        expect(recordOurCostRunForChat).toHaveBeenCalledExactlyOnceWith({ chatId: "chat-1", versionId: "ver-1",
          runKey: expect.any(String), reason: "repair_route_our_tooling" });
      },
    );

    it.each(["timeout", "no_output"])("%s without context: the paid request is stopped as our fault", async (reason) => {
      versionWas("failed");
      shouldPromoteAfterRepair.mockResolvedValue(installFailedOn(reason));

      await post({});

      expect(settleRepairInterruptedByOurFault).toHaveBeenCalledExactlyOnceWith(ourTooling);
      expect(settleFailedOrder).not.toHaveBeenCalled();
    });

    it.each([["paid", true], ["free", false]] as const)(
      "gives a %s booking on a stopped version back",
      async (booking, paid) => {
        getGenerationBillingMarkerPolicy.mockResolvedValue({ ...PAID_OPEN_MARKER, qualityGateStopped: true });
        bookStreamInterruptionRepair.mockResolvedValue(booking);
        shouldPromoteAfterRepair.mockResolvedValue(installFailedOn("timeout"));
        runRepairLoop.mockImplementation(fixerRan);

        await POST(req({ versionId: "ver-1", repairContext: GATE_CONTEXT, acceptPaidRepair: paid }),
          { params: Promise.resolve({ chatId: "chat-1" }) });

        const booked = (bookStreamInterruptionRepair.mock.calls[0]?.[0] as { claimKey: string }).claimKey;
        expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith(expect.objectContaining({
          versionId: "ver-1", claimKey: booked }));
        if (paid) {
          expect(settleRepairInterruptedByOurFault).toHaveBeenCalledExactlyOnceWith({ ...ourTooling,
            repairRequest: { claimKey: booked, ordinaryPaid: true } });
          // P1: stopped while the booking still stands, then released.
          expect(settleRepairInterruptedByOurFault.mock.invocationCallOrder[0]).toBeLessThan(
            releaseStreamInterruptionRepair.mock.invocationCallOrder[0]!);
        } else {
          expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
        }
        expect(settleFailedOrder).not.toHaveBeenCalled();
      },
    );

    it("an install that failed on a missing package refuses the code: rejected, nothing given back", async () => {
      shouldPromoteAfterRepair.mockResolvedValue(installFailedOn("missing_package"));
      runRepairLoop.mockImplementation(fixerRan);

      await post(GATE_CONTEXT);

      expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
      expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
    });

    it("a code refusal in another attempt wins: rejected", async () => {
      shouldPromoteAfterRepair.mockResolvedValueOnce(GATE_REFUSES).mockResolvedValue(installFailedOn("timeout"));
      runRepairLoop.mockImplementation(fixerRan);

      await post(GATE_CONTEXT);

      expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
      expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
    });
  });

  // PR E (`SM-223`, the owner's decision 2026-12-14): a fixer after a gate
  // that refused only on our install tooling runs at our cost, so the guard
  // reserves it or refuses it at its limit (three per version, ten per account).
  describe("PR E: the guard on our cost before the fixer", () => {
    type GuardLoopOptions = LoopOptions & { beforeFixer?: (signal: { codeCheck: string }) => Promise<unknown> };
    const timeoutInstall = { promote: false, results: [{ check: "install", passed: false, repairable: true, exitCode: 1,
      output: "npm install --no-audit --include=dev failed with exit code 1 (timeout)" }] };
    const refusal = { scope: "version", runs: 3, reopensAt: new Date("2026-12-15T09:30:00.000Z") };
    const guardedLoop = (afterFixer: (opts: GuardLoopOptions) => Promise<unknown>) =>
      async (opts: GuardLoopOptions) => {
        await opts.onAttemptPromotion(CANDIDATE, "deterministic");
        const refused = await opts.beforeFixer?.({ codeCheck: "undecided" });
        if (refused) return loopResult({ llmPasses: 0, method: null, codeCheck: "undecided", ourCostGuard: refused });
        return afterFixer(opts);
      };

    it("reserves the run before the fixer; our fault then counts the same run once", async () => {
      shouldPromoteAfterRepair.mockResolvedValue(timeoutInstall);
      runRepairLoop.mockImplementation(guardedLoop(async (opts) => {
        await opts.onAttemptPromotion(CANDIDATE, "llm");
        return loopResult();
      }));

      await post(GATE_CONTEXT);

      expect(admitOurCostRunForChat).toHaveBeenCalledExactlyOnceWith({ chatId: "chat-1", versionId: "ver-1",
        runKey: expect.any(String), reason: "repair_route_our_tooling", reserve: true });
      const runKey = (admitOurCostRunForChat.mock.calls[0]![0] as { runKey: string }).runKey;
      expect(recordOurCostRunForChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ runKey }));
      expect(releaseOurCostRunForChat).not.toHaveBeenCalled();
    });

    it("at the limit: no fixer, 409 with its own code and text, nothing charged, not counted again", async () => {
      shouldPromoteAfterRepair.mockResolvedValue(timeoutInstall);
      admitOurCostRunForChat.mockResolvedValue(refusal);
      const fixer = vi.fn();
      runRepairLoop.mockImplementation(guardedLoop(fixer));

      const res = await post(GATE_CONTEXT);

      expect(res.status).toBe(409);
      const body = await res.json();
      expect(body).toMatchObject({ code: "our_cost_retry_limit", retryable: false, repaired: false,
        reopensAt: "2026-12-15T09:30:00.000Z" });
      expect(body.error).toContain("Felet ligger hos oss och inget har debiterats.");
      expect(fixer).not.toHaveBeenCalled();
      expect(settleRepairInterruptedByOurFault).toHaveBeenCalledExactlyOnceWith({ chatId: "chat-1", versionId: "ver-1",
        repairRequest: PAID_REQUEST, source: "repair_route_our_cost_guard" });
      expect(recordOurCostRunForChat).not.toHaveBeenCalled();
      expect(failVersionVerification).toHaveBeenCalledWith("ver-1", expect.stringContaining("limit for repairs at our cost"),
        "run-1");
      expect(settleFailedOrder).not.toHaveBeenCalled();
    });

    it("gives a paid booking on a stopped version back when it refuses", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValue({ ...PAID_OPEN_MARKER, qualityGateStopped: true });
      bookStreamInterruptionRepair.mockResolvedValue("paid");
      shouldPromoteAfterRepair.mockResolvedValue(timeoutInstall);
      admitOurCostRunForChat.mockResolvedValue(refusal);
      runRepairLoop.mockImplementation(guardedLoop(vi.fn()));

      await POST(req({ versionId: "ver-1", repairContext: GATE_CONTEXT, acceptPaidRepair: true }),
        { params: Promise.resolve({ chatId: "chat-1" }) });

      expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith(expect.objectContaining({
        versionId: "ver-1", includePaid: true }));
    });

    it("never asks the guard when the gate refused the code: a repair under the ordinary rules runs", async () => {
      runRepairLoop.mockImplementation(guardedLoop(async () => loopResult()));

      await post(GATE_CONTEXT);

      expect(admitOurCostRunForChat).not.toHaveBeenCalled();
      expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
    });

    it("gives the reserved place back when the fixer's repair was saved (charged as usual)", async () => {
      shouldPromoteAfterRepair.mockResolvedValueOnce(timeoutInstall).mockResolvedValue({ promote: true, results: [] });
      saveRepairedFiles.mockResolvedValueOnce({ status: "saved", version: { id: "ver-1" } });
      runRepairLoop.mockImplementation(guardedLoop(async (opts) => {
        await opts.onAttemptPromotion(CANDIDATE, "llm");
        return loopResult({ promoted: true });
      }));

      await post(GATE_CONTEXT);

      const runKey = (admitOurCostRunForChat.mock.calls[0]![0] as { runKey: string }).runKey;
      expect(releaseOurCostRunForChat).toHaveBeenCalledExactlyOnceWith({ chatId: "chat-1", runKey });
      expect(recordOurCostRunForChat).not.toHaveBeenCalled();
      expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
    });
  });

  // N3 on #2254 (PR E): a free booking that produced a saved repair was used,
  // so a later throw never gives it back.
  it("a crash after a saved free repair keeps its booking", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValue({ ...PAID_OPEN_MARKER, qualityGateStopped: true });
    bookStreamInterruptionRepair.mockResolvedValue("free");
    shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [] });
    saveRepairedFiles.mockResolvedValueOnce({ status: "saved", version: { id: "ver-1" } });
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      await opts.onAttemptPromotion(CANDIDATE, "deterministic");
      throw new Error("boom after the save");
    });

    const res = await post(GATE_CONTEXT);

    expect(res.status).toBe(500);
    expect(bookStreamInterruptionRepair).toHaveBeenCalledTimes(1);
    expect(releaseStreamInterruptionRepair).not.toHaveBeenCalled();
    expect(recordOurCostRunForChat).not.toHaveBeenCalled();
  });

  it("no context when the gate passed but the save failed: no verdict", async () => {
    versionWas("failed");
    shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [] });
    saveRepairedFiles.mockResolvedValue({ status: "failed" });

    await post({});

    expect(failVersionVerification).toHaveBeenCalledTimes(1);
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });

  it("time budget after the gate refused the code: rejected", async () => {
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      await opts.onAttemptPromotion(CANDIDATE, "deterministic");
      return loopResult({ earlyStopReason: "time_budget_exceeded" });
    });

    await post(GATE_CONTEXT);

    expect(failVersionVerification).toHaveBeenCalledWith(
      "ver-1", expect.stringContaining("time budget exceeded"), "run-1");
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
    expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
    expect(recordOurCostRunForChat).not.toHaveBeenCalled();
  });

  it.each([
    ["syntax errors remain", { remainingErrors: 2 }],
    ["the server's syntax check found errors the unsaved candidate fixed", { improvedSyntax: true }],
  ])("time budget before any gate verdict when %s: rejected", async (_label, overrides) => {
    runRepairLoop.mockResolvedValue(loopResult({ earlyStopReason: "time_budget_exceeded", ...overrides }));

    await post(GATE_CONTEXT);

    expect(shouldPromoteAfterRepair).not.toHaveBeenCalled();
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
  });

  // F3 on #2254 (PR E, the owner's decision 2026-12-14): our time budget
  // running out before any check refused the code is our fault: the paid
  // request is stopped as `our_fault` (it costs 0), no verdict, and the run
  // counts in the internal guard. These two tests said "never our fault".
  it("time budget before any check refused the code: our fault, no verdict, counted in the guard", async () => {
    runRepairLoop.mockResolvedValue(loopResult({ earlyStopReason: "time_budget_exceeded" }));

    const res = await post(GATE_CONTEXT);

    expect(failVersionVerification).toHaveBeenCalledWith(
      "ver-1", expect.stringContaining("time budget exceeded"), "run-1");
    expect(settleFailedOrder).not.toHaveBeenCalled();
    expect(settleRepairInterruptedByOurFault).toHaveBeenCalledExactlyOnceWith({ chatId: "chat-1", versionId: "ver-1",
      repairRequest: PAID_REQUEST, source: "repair_route_time_budget" });
    expect(recordOurCostRunForChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      versionId: "ver-1", reason: "repair_route_time_budget" }));
    expect((await res.json()).reason).toContain("Avbrottet låg hos oss och kostade ingenting.");
  });

  it("time budget when the gate could not run: our fault, no verdict", async () => {
    shouldPromoteAfterRepair.mockResolvedValue(GATE_COULD_NOT_RUN);
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      await opts.onAttemptPromotion(CANDIDATE, "deterministic");
      return loopResult({ earlyStopReason: "time_budget_exceeded" });
    });

    await post(GATE_CONTEXT);

    expect(settleFailedOrder).not.toHaveBeenCalled();
    expect(settleRepairInterruptedByOurFault).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      source: "repair_route_time_budget" }));
  });

  it.each([
    ["a time budget", "time_budget_exceeded"],
    ["no improvement", "no_improvement"],
  ])("a missing protected file with %s: rejected, and the gate never runs", async (_label, earlyStopReason) => {
    protectedReinjectStillMissing.value = ["app/api/placeholder/route.ts"];
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      await opts.onAttemptPromotion(CANDIDATE, "llm");
      return loopResult({ earlyStopReason });
    });

    await post(GATE_CONTEXT);

    expect(shouldPromoteAfterRepair).not.toHaveBeenCalled();
    expect(failVersionVerification).toHaveBeenCalledWith(
      "ver-1", expect.stringContaining("app/api/placeholder/route.ts"), "run-1");
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
  });

  it("a missing protected file with no context on a failed version: rejected", async () => {
    versionWas("failed");
    protectedReinjectStillMissing.value = ["app/api/placeholder/route.ts"];

    await post({});

    expect(shouldPromoteAfterRepair).not.toHaveBeenCalled();
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
  });

  // F1 on the review of #2254 (N1): a verdict the route already has stays.
  it("a crash after the gate refused the code: rejected, never our fault", async () => {
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      await opts.onAttemptPromotion(CANDIDATE, "deterministic");
      throw new Error("boom after the gate");
    });

    const res = await post(GATE_CONTEXT);

    expect(res.status).toBe(500);
    expect(failVersionVerification).toHaveBeenCalledWith("ver-1", "Repair crashed unexpectedly.", "run-1");
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
    expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
  });

  // P2 on the final review of #2246 (G1): a crash before any verdict and
  // before a saved repair is our failure. The paid request is stopped as our
  // fault (it costs 0) and the version gets no verdict.
  it("a crash after the gate could not run: our fault, no verdict", async () => {
    shouldPromoteAfterRepair.mockResolvedValue(GATE_COULD_NOT_RUN);
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      await opts.onAttemptPromotion(CANDIDATE, "deterministic");
      throw new Error("boom after the gate");
    });

    const res = await post(GATE_CONTEXT);

    expect(res.status).toBe(500);
    expect(failVersionVerification).toHaveBeenCalledWith("ver-1", "Repair crashed unexpectedly.", "run-1");
    expect(settleRepairInterruptedByOurFault).toHaveBeenCalledExactlyOnceWith({ chatId: "chat-1", versionId: "ver-1",
      repairRequest: PAID_REQUEST, source: "repair_route_crash" });
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });

  // F1 on the review of #2254: once a repair is saved, a later throw is no
  // exception from the charge; the saved repair is charged as before.
  it("a crash after a saved repair: no our-fault stop, no verdict", async () => {
    shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [] });
    saveRepairedFiles.mockResolvedValueOnce({ status: "saved", version: { id: "ver-1" } });
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      await opts.onAttemptPromotion(CANDIDATE, "deterministic");
      throw new Error("boom after the save");
    });

    const res = await post(GATE_CONTEXT);

    expect(res.status).toBe(500);
    expect(saveRepairedFiles).toHaveBeenCalledTimes(1);
    expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });

  // F1 on the review of #2254: the lane was lost after a check of this run
  // had refused the code, so the version is failed with that verdict (counted
  // as before) instead of going back to `pending`.
  it("an unreachable verify lane after the gate refused the code: rejected, the version is failed", async () => {
    shouldPromoteAfterRepair.mockResolvedValueOnce(GATE_REFUSES)
      .mockRejectedValue(new QualityGateUnavailableError("fetch failed", true));
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      await opts.onAttemptPromotion(CANDIDATE, "deterministic");
      await opts.onAttemptPromotion(CANDIDATE, "llm");
      return loopResult();
    });

    const res = await post(GATE_CONTEXT);

    expect(res.status).toBe(503);
    expect(failVersionVerification).toHaveBeenCalledWith("ver-1", expect.stringContaining("could not re-verify"), "run-1");
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejected);
    expect(resetVersionVerificationToPending).not.toHaveBeenCalled();
    expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
  });

  it("an unreachable verify lane on an ordinary paid repair: our fault, the row goes back to pending", async () => {
    resetVersionVerificationToPending.mockResolvedValue({ id: "ver-1" });
    shouldPromoteAfterRepair.mockRejectedValue(new QualityGateUnavailableError("fetch failed", true));
    runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
      await opts.onAttemptPromotion(CANDIDATE, "deterministic");
      return loopResult();
    });

    const res = await post(GATE_CONTEXT);

    expect(res.status).toBe(503);
    expect(resetVersionVerificationToPending).toHaveBeenCalledWith("ver-1", undefined, "run-1");
    expect(settleRepairInterruptedByOurFault).toHaveBeenCalledExactlyOnceWith({ chatId: "chat-1", versionId: "ver-1",
      repairRequest: PAID_REQUEST, source: "repair_route_gate_unavailable" });
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });

  it("a crash in a free repair has no request to stop", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValue({
      ...PAID_OPEN_MARKER, freeGenerationEligible: true, freeGenerationApplied: true });
    runRepairLoop.mockImplementation(async () => {
      throw new Error("boom");
    });

    expect((await post(GATE_CONTEXT)).status).toBe(500);
    expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });

  // What the route refuses as the caller's answers before any booking, so the
  // catch settles nothing for it.
  it("a request refused before the booking, or a throw before it, settles nothing", async () => {
    const invalid = await POST(req({ versionId: "ver-1" }), { params: Promise.resolve({ chatId: "chat-1" }) });
    expect(invalid.status).toBe(400);

    getEngineVersionForChatByIdForRequest.mockRejectedValueOnce(new Error("db blink"));
    expect((await post(GATE_CONTEXT)).status).toBe(500);

    expect(prepareCredits).not.toHaveBeenCalled();
    expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
    expect(releaseStreamInterruptionRepair).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  // F07 step 2 (R2): a paid repair is its own order. The verdict names the
  // request, so the billing service can stop it when the version's order is
  // already stopped; a free booking names none.
  it("names the paid booking on a stopped version, with the key it was booked under", async () => {
    versionWas("failed");
    getGenerationBillingMarkerPolicy.mockResolvedValue({ ...PAID_OPEN_MARKER, qualityGateStopped: true });
    bookStreamInterruptionRepair.mockResolvedValue("paid");

    const res = await POST(req({ versionId: "ver-1", repairContext: {}, acceptPaidRepair: true }),
      { params: Promise.resolve({ chatId: "chat-1" }) });

    expect(res.status).toBe(200);
    const booked = (bookStreamInterruptionRepair.mock.calls[0]?.[0] as { claimKey: string }).claimKey;
    expect(booked).toEqual(expect.any(String));
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({
      ...rejectedFree, repairRequest: { claimKey: booked, ordinaryPaid: true } });
  });

  it("names no request for a free booking on a stopped version: it is part of that order", async () => {
    versionWas("failed");
    getGenerationBillingMarkerPolicy.mockResolvedValue({ ...PAID_OPEN_MARKER, qualityGateStopped: true });
    bookStreamInterruptionRepair.mockResolvedValue("free");

    const res = await post({});

    expect(res.status).toBe(200);
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(rejectedFree);
  });

  // Point 5 of the review of #2246: the route marks itself open before its
  // fixer runs; when it saved nothing, the repair whose code is still on the
  // version (a paid autofix in place) gets its place back.
  describe("point 5: the open repair goes back when the route saved nothing", () => {
    const previous = { claimKey: "autofix-req", ordinaryPaid: true as const };
    const restored = { chatId: "chat-1", versionId: "ver-1", claimKey: expect.any(String), previous };
    beforeEach(() => {
      markQualityGateOpenRepair.mockResolvedValue({ previous });
    });

    it("no context: after the route's own verdict, before the lease is released", async () => {
      versionWas("failed");
      await post({});

      expect(restoreQualityGateOpenRepair).toHaveBeenCalledExactlyOnceWith(restored);
      expect(restoreQualityGateOpenRepair.mock.calls[0]![0].claimKey).toBe(
        markQualityGateOpenRepair.mock.calls[0]![0].repairRequest.claimKey);
      expect(settleFailedOrder.mock.invocationCallOrder[0]).toBeLessThan(
        restoreQualityGateOpenRepair.mock.invocationCallOrder[0]!);
      expect(restoreQualityGateOpenRepair.mock.invocationCallOrder[0]).toBeLessThan(
        releaseVersionLease.mock.invocationCallOrder[0]!);
    });

    it("a run the gate refused, a stale base and a crash", async () => {
      runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
        await opts.onAttemptPromotion(CANDIDATE, "llm");
        return loopResult();
      });
      await post(GATE_CONTEXT);
      expect(restoreQualityGateOpenRepair).toHaveBeenCalledTimes(1);

      shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [] });
      saveRepairedFiles.mockResolvedValueOnce({ status: "stale_base" });
      await post(GATE_CONTEXT);
      expect(restoreQualityGateOpenRepair).toHaveBeenCalledTimes(2);

      runRepairLoop.mockImplementation(async () => {
        throw new Error("boom");
      });
      await post(GATE_CONTEXT);
      expect(restoreQualityGateOpenRepair).toHaveBeenCalledTimes(3);
      expect(restoreQualityGateOpenRepair).toHaveBeenLastCalledWith(restored);
    });

    it("keeps the place when the route saved its repair", async () => {
      shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [] });
      saveRepairedFiles.mockResolvedValueOnce({ status: "saved", version: { id: "ver-1" } });
      runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
        const attempt = await opts.onAttemptPromotion(CANDIDATE, "llm");
        return loopResult({ promoted: attempt.promoted });
      });

      const res = await post(GATE_CONTEXT);

      expect((await res.json()).status).toBe("repair_available");
      expect(restoreQualityGateOpenRepair).not.toHaveBeenCalled();
    });

    it("restores nothing when the mark was not written", async () => {
      versionWas("failed");
      markQualityGateOpenRepair.mockResolvedValue(null);

      const res = await post({});

      expect(res.status).toBe(200);
      expect(markQualityGateOpenRepair).toHaveBeenCalledTimes(1);
      expect(restoreQualityGateOpenRepair).not.toHaveBeenCalled();
    });

    it("a failed restore does not change the answer", async () => {
      versionWas("failed");
      restoreQualityGateOpenRepair.mockRejectedValueOnce(new Error("db down"));

      const res = await post({});

      expect(res.status).toBe(200);
      expect(releaseVersionLease).toHaveBeenCalledWith("ver-1", "run-1");
    });
  });

  // Point 4 of the review of #2246: the fixer's provider failed (it answered
  // `success: false`), so the run ended in our fault, not the caller's.
  describe("point 4: a provider failure in the fixer is our cost", () => {
    it("stops the paid request as our fault, gives no verdict, and still fails the version", async () => {
      runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
        await opts.onAttemptPromotion(CANDIDATE, "deterministic");
        return loopResult({ fixerProviderFault: true });
      });

      const res = await post(GATE_CONTEXT);

      expect(res.status).toBe(200);
      expect(settleRepairInterruptedByOurFault).toHaveBeenCalledExactlyOnceWith({ chatId: "chat-1", versionId: "ver-1",
        repairRequest: PAID_REQUEST, source: "repair_route_provider_fault" });
      expect(failVersionVerification).toHaveBeenCalledTimes(1);
      expect(settleFailedOrder).not.toHaveBeenCalled();
    });

    it("gives a paid booking back on a stopped version", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValue({ ...PAID_OPEN_MARKER, qualityGateStopped: true });
      bookStreamInterruptionRepair.mockResolvedValue("paid");
      runRepairLoop.mockResolvedValue(loopResult({ fixerProviderFault: true }));

      await POST(req({ versionId: "ver-1", repairContext: GATE_CONTEXT, acceptPaidRepair: true }),
        { params: Promise.resolve({ chatId: "chat-1" }) });

      const booked = (bookStreamInterruptionRepair.mock.calls[0]?.[0] as { claimKey: string }).claimKey;
      expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith({ versionId: "ver-1", claimKey: booked,
        includePaid: true });
      expect(settleRepairInterruptedByOurFault).toHaveBeenCalledWith(expect.objectContaining({
        repairRequest: { claimKey: booked, ordinaryPaid: true } }));
      // P1 on the final review of #2246: the stop reads the booking, so it comes first.
      expect(settleRepairInterruptedByOurFault.mock.invocationCallOrder[0]).toBeLessThan(
        releaseStreamInterruptionRepair.mock.invocationCallOrder[0]!);
    });

    it("a free repair has no request to stop", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValue({
        ...PAID_OPEN_MARKER, freeGenerationEligible: true, freeGenerationApplied: true });
      runRepairLoop.mockResolvedValue(loopResult({ fixerProviderFault: true }));

      await post(GATE_CONTEXT);

      expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
      expect(settleFailedOrder).not.toHaveBeenCalled();
    });

    it("a provider failure the loop recovered from (a saved repair) changes nothing", async () => {
      shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [] });
      saveRepairedFiles.mockResolvedValueOnce({ status: "saved", version: { id: "ver-1" } });
      runRepairLoop.mockImplementation(async (opts: LoopOptions) => {
        const attempt = await opts.onAttemptPromotion(CANDIDATE, "llm");
        return loopResult({ promoted: attempt.promoted, fixerProviderFault: true });
      });

      await post(GATE_CONTEXT);

      expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
    });
  });
});
