import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shouldUseV0Fallback = vi.hoisted(() => vi.fn(() => false));
const getEngineChatByIdForRequest = vi.hoisted(() => vi.fn());
const getEngineVersionForChatByIdForRequest = vi.hoisted(() => vi.fn());
const getChatByV0ChatIdForRequest = vi.hoisted(() => vi.fn());
const getVersionsByChat = vi.hoisted(() => vi.fn());
const readStoredVersionDesignPlan = vi.hoisted(() => vi.fn());
const updateVersionPreviewUrl = vi.hoisted(() => vi.fn());
const maybeAutoAcceptTimedOutRepair = vi.hoisted(() =>
  vi.fn(async (v: unknown) => ({ version: v, wasAutoAccepted: false })),
);
const addAssistantMessageAndCreateDraftVersion = vi.hoisted(() => vi.fn());
const createEngineVersionErrorLogs = vi.hoisted(() => vi.fn());
const getLatestEngineVersionErrorLogs = vi.hoisted(() => vi.fn());
const getTelemetryForVersion = vi.hoisted(() => vi.fn());
const productPostcheckLogMatchesCurrentFilesRevision = vi.hoisted(() =>
  vi.fn((meta: unknown, currentRevision: string | null | undefined) => {
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) return true;
    const record = meta as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(record, "attestedFilesRevision")) return true;
    const attested = record.attestedFilesRevision;
    if (attested == null) return true;
    return typeof attested === "string" && attested === currentRevision;
  }),
);
const readAll = vi.hoisted(() => vi.fn(() => [] as unknown[]));
const getLatestQualityGateSignalsForChat = vi.hoisted(() => vi.fn());
const incContentRevisionMismatch = vi.hoisted(() => vi.fn());
const dbSelect = vi.hoisted(() => vi.fn());

vi.mock("@/lib/logging/event-bus", () => ({ readAll }));

vi.mock("@/lib/gen/engine", () => ({
  shouldUseV0Fallback,
}));

vi.mock("@/lib/tenant", () => ({
  getEngineChatByIdForRequest,
  getEngineVersionForChatByIdForRequest,
  getChatByV0ChatIdForRequest,
}));

vi.mock("@/lib/db/chat-repository-pg", () => ({
  getVersionsByChat,
  updateVersionPreviewUrl,
  maybeAutoAcceptTimedOutRepair,
  addAssistantMessageAndCreateDraftVersion,
}));

vi.mock("@/lib/db/chat-repository/versions", () => ({ readStoredVersionDesignPlan }));

vi.mock("@/lib/db/services/version-errors", () => ({
  createEngineVersionErrorLogs,
  getLatestEngineVersionErrorLogs,
  productPostcheckLogMatchesCurrentFilesRevision,
}));

// Innehållsrevision R15: list path batches revision reads (not N+1). Mocked so
// importing the route never touches `@/lib/db/client` (same reason as
// version-status's getLatestQualityGateSignalForVersion mock).
vi.mock("@/lib/db/services/generation-telemetry", () => ({
  getLatestQualityGateSignalsForChat,
  getTelemetryForVersion,
}));

vi.mock("@/lib/observability/metrics", () => ({
  incContentRevisionMismatch,
}));

vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: {
    select: dbSelect,
  },
}));

vi.mock("@/lib/db/schema", () => ({
  versions: {
    id: Symbol("id"),
    v0VersionId: Symbol("v0VersionId"),
    v0MessageId: Symbol("v0MessageId"),
    demoUrl: Symbol("demoUrl"),
    pinned: Symbol("pinned"),
    pinnedAt: Symbol("pinnedAt"),
    createdAt: Symbol("createdAt"),
    chatId: Symbol("chatId"),
  },
  engineVersionErrorLogs: {
    version_id: Symbol("version_id"),
    category: Symbol("category"),
    message: Symbol("message"),
    meta: Symbol("meta"),
    created_at: Symbol("created_at"),
  },
}));

vi.mock("drizzle-orm", () => ({
  and: vi.fn(),
  desc: vi.fn(),
  eq: vi.fn(),
  inArray: vi.fn(),
  or: vi.fn(),
  sql: (strings: TemplateStringsArray) => ({
    op: "sql",
    text: strings?.join?.("") ?? "",
  }),
}));

import { GET, PATCH, POST } from "./route";
import {
  acquireChatGenerationLock,
  releaseChatGenerationLock,
  resetChatGenerationLocksForTests,
} from "@/lib/gen/stream/generation-lock";

const REVISION_N = "1".repeat(32);
const REVISION_N_PLUS_1 = "2".repeat(32);

const terminalDoneBus = [
  {
    t: "version.done",
    id: "e1",
    ts: "2026-08-04T10:00:00.000Z",
    runId: "root",
    versionId: "ver_rewritten",
    chatId: "chat_1",
    durationMs: 1000,
  },
];

describe("GET /api/engine/chats/[chatId]/versions", () => {
  beforeEach(() => {
    shouldUseV0Fallback.mockReturnValue(false);
    getEngineChatByIdForRequest.mockReset();
    getEngineVersionForChatByIdForRequest.mockReset();
    getChatByV0ChatIdForRequest.mockReset();
    getVersionsByChat.mockReset();
    readStoredVersionDesignPlan.mockReset().mockResolvedValue(null);
    updateVersionPreviewUrl.mockReset();
    maybeAutoAcceptTimedOutRepair.mockReset();
    maybeAutoAcceptTimedOutRepair.mockImplementation(async (v: unknown) => ({
      version: v,
      wasAutoAccepted: false,
    }));
    createEngineVersionErrorLogs.mockReset();
    createEngineVersionErrorLogs.mockResolvedValue(null);
    getLatestEngineVersionErrorLogs.mockReset().mockResolvedValue([]);
    getTelemetryForVersion.mockReset().mockResolvedValue([]);
    readAll.mockReset();
    readAll.mockReturnValue([]);
    getLatestQualityGateSignalsForChat.mockReset();
    getLatestQualityGateSignalsForChat.mockResolvedValue(new Map());
    incContentRevisionMismatch.mockReset();
    dbSelect.mockReset();
    dbSelect.mockImplementation(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          orderBy: vi.fn(async () => []),
        })),
      })),
    }));
    delete process.env.SAJTMASKIN_CONTENT_REVISION_GATE;
  });

  it.each([
    ["GET", GET, undefined, "Failed to list versions"],
    ["PATCH", PATCH, { method: "PATCH" }, "Failed to update version"],
    ["POST", POST, { method: "POST" }, "Failed to restore version"],
  ] as const)("does not expose unexpected %s errors", async (_method, handler, init, error) => {
    const response = await handler(
      new Request("https://example.com/api/engine/chats/chat_1/versions", init),
      { params: Promise.reject(new Error("postgres://user:secret@private-db/internal")) },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error });
  });

  afterEach(() => {
    delete process.env.SAJTMASKIN_CONTENT_REVISION_GATE;
  });

  it.each(["restore", "rollback"])("creates a manual %s draft from the chosen snapshot", async (action) => {
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([{
      id: "source", version_number: 2, files_json: "[]", files_revision: REVISION_N,
      selected_dossier_env_keys: ["PUBLIC_SETTING"],
    }]);
    addAssistantMessageAndCreateDraftVersion.mockResolvedValueOnce({ version: { id: "created" } });
    const result = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/versions", {
        method: "POST",
        body: JSON.stringify({ action, versionId: "source" }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ success: true, versionId: "created" });
    expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenLastCalledWith(
      "chat_1",
      action === "restore" ? "Restored snapshot from version 2." : "Rolled back to snapshot from version 2.",
      "[]",
      { editKind: "restore", sourceVersionId: "source", sourceFilesRevision: REVISION_N, selectedDossierEnvKeys: ["PUBLIC_SETTING"] },
    );
  });

  // F-01: kopian ärver källans F3-förälder. En äldre F3-rad utan förälder får
  // inte bli en designrad som slipper ReleaseGate; den nekas före skrivning.
  it("refuses to restore a legacy integrations version without a parent and saves nothing", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([{
      id: "source", version_number: 2, files_json: "[]", files_revision: REVISION_N,
      lifecycle_stage: "integrations", parent_version_id: null,
    }]);
    addAssistantMessageAndCreateDraftVersion.mockReset();
    const result = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/versions", {
        method: "POST",
        body: JSON.stringify({ action: "rollback", versionId: "source" }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: "restore_source_missing_parent" });
    expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
  });

  it("answers a retryable 409 when the source was rewritten while it was restored", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([{
      id: "source", version_number: 2, files_json: "[]", files_revision: REVISION_N,
      lifecycle_stage: "design", parent_version_id: null,
    }]);
    const { QuickEditBaseChangedError } = await import("@/lib/gen/quick-edit/types");
    addAssistantMessageAndCreateDraftVersion.mockRejectedValueOnce(
      new QuickEditBaseChangedError("stale_base_revision"),
    );
    const result = await POST(
      new Request("https://example.com/api/engine/chats/chat_1/versions", {
        method: "POST",
        body: JSON.stringify({ action: "restore", versionId: "source" }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    expect(result.status).toBe(409);
    expect(await result.json()).toEqual({
      error: "Versionen ändrades medan den återställdes. Inget återställdes. Försök igen.",
      code: "restore_source_changed",
      retryable: true,
    });
  });

  describe("restore during a build (chat lock)", () => {
    const restore = () => POST(
      new Request("https://example.com/api/engine/chats/chat_1/versions", {
        method: "POST",
        body: JSON.stringify({ action: "restore", versionId: "source" }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    beforeEach(() => {
      resetChatGenerationLocksForTests();
      getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
      getVersionsByChat.mockResolvedValue([{
        id: "source", version_number: 2, files_json: "[]", files_revision: REVISION_N,
      }]);
      addAssistantMessageAndCreateDraftVersion.mockReset();
    });
    afterEach(() => {
      resetChatGenerationLocksForTests();
      addAssistantMessageAndCreateDraftVersion.mockReset();
    });

    it("answers the build's 409 and saves nothing while a build holds the chat lock, and restores once it is free", async () => {
      const build = await acquireChatGenerationLock("chat_1");
      if (build.status !== "acquired") throw new Error("test setup: lock not acquired");
      const refused = await restore();
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        error: "generation_in_progress", reason: "generation_in_progress", chatId: "chat_1",
      });
      expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();

      await releaseChatGenerationLock(build.lock);
      addAssistantMessageAndCreateDraftVersion.mockResolvedValueOnce({ version: { id: "created" } });
      const accepted = await restore();
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toMatchObject({ success: true, versionId: "created" });
      expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledOnce();
      // The restore only held the lock for its save.
      expect((await acquireChatGenerationLock("chat_1")).status).toBe("acquired");
    });

    it("closes the gap: a build that starts while the restore is saving is refused, and the restore is the newest version it reads", async () => {
      let finishSave!: () => void;
      addAssistantMessageAndCreateDraftVersion.mockImplementationOnce(
        () => new Promise((resolve) => { finishSave = () => resolve({ version: { id: "created" } }); }),
      );
      const restoring = restore();
      await vi.waitFor(() => expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledOnce());
      // A build arriving between the check and the save would read the old
      // base and later save over the restore. It must not get the lock.
      expect(await acquireChatGenerationLock("chat_1")).toEqual({ status: "held" });
      finishSave();
      expect((await restoring).status).toBe(200);
      expect((await acquireChatGenerationLock("chat_1")).status).toBe("acquired");
    });

    it("two restores at the same moment: exactly one is saved", async () => {
      let finishSave!: () => void;
      addAssistantMessageAndCreateDraftVersion.mockImplementationOnce(
        () => new Promise((resolve) => { finishSave = () => resolve({ version: { id: "created" } }); }),
      );
      const both = Promise.all([restore(), restore()]);
      await vi.waitFor(() => expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledOnce());
      finishSave();
      const statuses = (await both).map((response) => response.status).sort();
      expect(statuses).toEqual([200, 409]);
      expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledOnce();
    });

    it("a second restore sent while the first is being saved is refused, and only the first is saved", async () => {
      let finishSave!: () => void;
      addAssistantMessageAndCreateDraftVersion.mockImplementationOnce(
        () => new Promise((resolve) => { finishSave = () => resolve({ version: { id: "created" } }); }),
      );
      const first = restore();
      await vi.waitFor(() => expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledOnce());
      const second = await restore();
      expect(second.status).toBe(409);
      expect(await second.json()).toMatchObject({ reason: "generation_in_progress" });
      finishSave();
      expect((await first).status).toBe(200);
      expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledOnce();
    });
  });

  it("waits for the durable diagnosis after the verifier has emitted a failed result", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    const version = {
      id: "ver_failed", version_number: 3, message_id: "msg_1", files_revision: REVISION_N,
      created_at: "2026-03-13T10:01:00.000Z", release_state: "draft", verification_state: "verifying",
    };
    readAll.mockReturnValue([{
      t: "version.verifier.done", id: "e1", ts: version.created_at, runId: "root",
      versionId: version.id, chatId: "chat_1", outcome: "failed", blocked: true, findings: [],
    }]);
    async function readRepair(versionId = version.id) {
      const response = await GET(
        new Request("https://example.com/api/engine/chats/chat_1/versions?agentRepairVersionId=" + versionId),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );
      expect(response.status).toBe(200);
      return (await response.json()).agentRepair;
    }

    getVersionsByChat.mockResolvedValue([version]);
    expect(await readRepair()).toEqual({ status: "pending", versionId: version.id });

    getLatestEngineVersionErrorLogs.mockResolvedValue([{
      category: "preflight:quality-gate", level: "error",
      meta: { filesRevision: REVISION_N, repairDiagnostics: ["typecheck: Missing SignalPanel."] },
    }]);
    getVersionsByChat.mockResolvedValue([{ ...version, verification_state: "failed" }]);
    expect(await readRepair()).toEqual({
      status: "verified", versionId: version.id, filesRevision: REVISION_N, diagnosis: "typecheck: Missing SignalPanel.",
    });
    expect(await readRepair("older")).toEqual({ status: "unavailable", versionId: "older" });

    getLatestEngineVersionErrorLogs.mockResolvedValue([]);
    expect(await readRepair()).toEqual({ status: "unavailable", versionId: version.id });
  });

  it("returns failed own-engine versions without a preview URL", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([
      {
        id: "ver_failed",
        created_at: "2026-03-13T10:01:00.000Z",
        version_number: 3,
        message_id: "msg_1",
        sandbox_url: "https://sandbox.example",
        release_state: "draft",
        verification_state: "failed",
        verification_summary: "Broken build",
        promoted_at: null,
      },
    ]);

    const response = await GET(
      new Request("https://example.com/api/engine/chats/chat_1/versions"),
      {
        params: Promise.resolve({ chatId: "chat_1" }),
      },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.versions).toHaveLength(1);
    expect(json.versions[0].previewUrl).toBeNull();
    expect(json.versions[0]).not.toHaveProperty("legacyShimPreviewUrl");
  });

  it("forwards lifecycleStage so VersionHistory tooltip can tell F2 design from F3 integrations", async () => {
    // Postmortem follow-up: VersionHistory.tsx tooltip läser `lifecycleStage`
    // för att skilja F2 design-rader (server-verify skipped) från F3
    // integrations-rader (server-verify aktiv). Pre-fix mappade route.ts
    // bort fältet och frontend defaultade alltid till "design", vilket gjorde
    // att F3 integrations-rader felaktigt visades som "Klar" istället för
    // "Verifierar".
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([
      {
        id: "ver_f3",
        created_at: "2026-04-28T10:00:00.000Z",
        version_number: 5,
        message_id: "msg_1",
        release_state: "draft",
        verification_state: "pending",
        verification_summary: null,
        promoted_at: null,
        lifecycle_stage: "integrations",
      },
      {
        id: "ver_f2",
        created_at: "2026-04-28T09:00:00.000Z",
        version_number: 4,
        message_id: "msg_0",
        release_state: "draft",
        verification_state: "pending",
        verification_summary: null,
        promoted_at: null,
        lifecycle_stage: "design",
      },
    ]);

    const response = await GET(
      new Request("https://example.com/api/engine/chats/chat_1/versions"),
      {
        params: Promise.resolve({ chatId: "chat_1" }),
      },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.versions).toHaveLength(2);
    expect(json.versions[0].lifecycleStage).toBe("integrations");
    expect(json.versions[1].lifecycleStage).toBe("design");
  });

  it("keeps own-engine version rows free of legacyShimPreviewUrl entirely", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([
      {
        id: "ver_ok",
        created_at: "2026-03-13T10:01:00.000Z",
        version_number: 3,
        message_id: "msg_1",
        sandbox_url: "https://sandbox.example",
        release_state: "draft",
        verification_state: "passed",
        verification_summary: null,
        promoted_at: null,
      },
    ]);
    const response = await GET(
      new Request("https://example.com/api/engine/chats/chat_1/versions"),
      {
        params: Promise.resolve({ chatId: "chat_1" }),
      },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.versions).toHaveLength(1);
    expect(json.versions[0].previewUrl).toBeNull();
    expect(json.versions[0]).not.toHaveProperty("legacyShimPreviewUrl");
  });

  it("reconciles a still-spinning bus badge to the terminal DB state (no perpetual VersionHistory spinner)", async () => {
    // A version whose bus stream is stuck non-terminal (repair started, no
    // terminal event) but whose DB row is already `failed` must render a
    // terminal lifecycle badge — not a perpetual "Reparerar". Read-only
    // reconcile parity with /version-status (#337 follow-up).
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([
      {
        id: "ver_stuck",
        created_at: "2026-07-01T17:47:00.000Z",
        version_number: 3,
        message_id: "msg_1",
        release_state: "draft",
        verification_state: "failed",
        verification_summary: "took too long",
        promoted_at: null,
      },
    ]);
    readAll.mockReturnValue([
      {
        t: "version.repair.started",
        id: "e1",
        ts: "2026-07-01T17:47:10.000Z",
        runId: "root",
        versionId: "ver_stuck",
        chatId: "chat_1",
        reason: "verify",
        trigger: "server-verify",
      },
    ]);

    const response = await GET(
      new Request("https://example.com/api/engine/chats/chat_1/versions"),
      {
        params: Promise.resolve({ chatId: "chat_1" }),
      },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    // Without the reconcile this would be "repairing" (a perpetual spinner).
    expect(json.versions[0].busStatus.phase).toBe("failed");
  });

  it("batches persisted postcheck signals and degrades every affected history row without N+1", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([
      {
        id: "ver_2",
        created_at: "2026-08-26T10:02:00Z",
        version_number: 2,
        message_id: "msg_2",
        release_state: "promoted",
        verification_state: "passed",
        verification_summary: "PASS",
        promoted_at: "2026-08-26T10:02:30Z",
      },
      {
        id: "ver_1",
        created_at: "2026-08-26T10:00:00Z",
        version_number: 1,
        message_id: "msg_1",
        release_state: "promoted",
        verification_state: "passed",
        verification_summary: "PASS",
        promoted_at: "2026-08-26T10:00:30Z",
      },
    ]);
    dbSelect.mockImplementation(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          orderBy: vi.fn(async () => [
            {
              versionId: "ver_2",
              category: "product_postcheck.skipped",
              message: "F2 Product Postcheck skipped.",
              meta: { skippedReason: "transport_error" },
              created_at: "2026-08-26T10:03:00Z",
            },
            {
              versionId: "ver_1",
              category: "product_postcheck.skipped",
              message: "F2 Product Postcheck skipped.",
              meta: { skippedReason: "timeout" },
              created_at: "2026-08-26T10:01:00Z",
            },
          ]),
        })),
      })),
    }));

    const response = await GET(
      new Request("https://example.com/api/engine/chats/chat_1/versions"),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(dbSelect).toHaveBeenCalledTimes(1);
    expect(
      json.versions.map((version: { busStatus: { degradations: Array<{ kind: string }> } }) =>
        version.busStatus.degradations.map((item) => item.kind),
      ),
    ).toEqual([
      ["product_postcheck_skipped"],
      ["product_postcheck_skipped"],
    ]);
  });

  it("ignores an attested N postcheck after the same version became N+1", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([
      {
        id: "ver_1",
        created_at: "2026-08-27T10:00:00Z",
        version_number: 1,
        message_id: "msg_1",
        release_state: "promoted",
        verification_state: "passed",
        verification_summary: "PASS",
        promoted_at: "2026-08-27T10:00:30Z",
        files_revision: "rev_n_plus_1",
      },
    ]);
    dbSelect.mockImplementation(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          orderBy: vi.fn(async () => [
            {
              versionId: "ver_1",
              category: "product_postcheck.summary",
              message: "N var blockerad",
              meta: { productBlocked: true, attestedFilesRevision: "rev_n" },
              created_at: "2026-08-27T10:01:00Z",
            },
          ]),
        })),
      })),
    }));

    const response = await GET(
      new Request("https://example.com/api/engine/chats/chat_1/versions"),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(productPostcheckLogMatchesCurrentFilesRevision).toHaveBeenCalledWith(
      expect.objectContaining({ attestedFilesRevision: "rev_n" }),
      "rev_n_plus_1",
    );
    expect(json.versions[0].busStatus.verificationBlocked).toBe(false);
    expect(json.versions[0].busStatus.degradations).toEqual([]);
  });

  it("ignores a stamped N bus degradation after the same version became N+1", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([
      {
        id: "ver_1",
        created_at: "2026-08-27T10:00:00Z",
        version_number: 1,
        message_id: "msg_1",
        release_state: "promoted",
        verification_state: "passed",
        verification_summary: "PASS",
        promoted_at: "2026-08-27T10:00:30Z",
        files_revision: "rev_n_plus_1",
      },
    ]);
    readAll.mockReturnValue([
      {
        t: "version.degraded",
        id: "e_stale",
        ts: "2026-08-27T10:01:00Z",
        runId: "root",
        versionId: "ver_1",
        chatId: "chat_1",
        kind: "product_postcheck_blocked",
        message: "revision N was blocked",
        meta: { attestedFilesRevision: "rev_n" },
      },
    ]);

    const response = await GET(
      new Request("https://example.com/api/engine/chats/chat_1/versions"),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.versions[0].busStatus.phase).toBe("done");
    expect(json.versions[0].busStatus.eventCount).toBe(0);
    expect(json.versions[0].busStatus.verificationBlocked).toBe(false);
    expect(json.versions[0].busStatus.degradations).toEqual([]);
  });

  it("degrades empty-bus terminal history rows when the batched postcheck read fails", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([
      {
        id: "ver_1",
        created_at: "2026-08-26T10:00:00Z",
        version_number: 1,
        message_id: "msg_1",
        release_state: "promoted",
        verification_state: "passed",
        verification_summary: "PASS",
        promoted_at: "2026-08-26T10:00:30Z",
      },
    ]);
    readAll.mockReturnValue([]);
    dbSelect.mockImplementation(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          orderBy: vi.fn(async () => {
            throw new Error("db read failed");
          }),
        })),
      })),
    }));

    const response = await GET(
      new Request("https://example.com/api/engine/chats/chat_1/versions"),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.versions[0].busStatus.phase).toBe("done");
    expect(json.versions[0].busStatus.degradations).toEqual([
      expect.objectContaining({
        kind: "product_postcheck_skipped",
        meta: expect.objectContaining({ skippedReason: "log_read_error" }),
      }),
    ]);
    expect(json.versions[0].busStatus.verificationBlocked).toBe(false);
  });

  describe("innehållsrevision (R15) — historikbadgen får inte visa solid Klar för omskrivet innehåll", () => {
    beforeEach(() => {
      getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
      getVersionsByChat.mockResolvedValue([
        {
          id: "ver_rewritten",
          created_at: "2026-08-04T10:00:00.000Z",
          version_number: 2,
          message_id: "msg_1",
          release_state: "draft",
          verification_state: "pending",
          verification_summary: null,
          promoted_at: null,
          files_revision: REVISION_N_PLUS_1,
        },
      ]);
      readAll.mockReturnValue(terminalDoneBus);
    });

    it("degraderar terminal busStatus när senaste gate-signalen är stale (flagga PÅ)", async () => {
      process.env.SAJTMASKIN_CONTENT_REVISION_GATE = "true";
      getLatestQualityGateSignalsForChat.mockResolvedValue(
        new Map([
          [
            "ver_rewritten",
            {
              result: "preflight_passed",
              revisionMatch: "stale",
              verdictRevision: REVISION_N,
              contentRevision: REVISION_N_PLUS_1,
            },
          ],
        ]),
      );
      readAll.mockReturnValue([
        ...terminalDoneBus,
        {
          t: "version.degraded",
          id: "e_stale_product",
          ts: "2026-08-04T10:00:01.000Z",
          runId: "root",
          versionId: "ver_rewritten",
          chatId: "chat_1",
          kind: "product_postcheck_blocked",
          message: "revision N was blocked",
          meta: { attestedFilesRevision: REVISION_N },
        },
      ]);

      const response = await GET(
        new Request("https://example.com/api/engine/chats/chat_1/versions"),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );
      const json = await response.json();

      expect(response.status).toBe(200);
      expect(json.versions[0].busStatus.phase).toBe("done");
      expect(json.versions[0].busStatus.degradations.map((d: { kind: string }) => d.kind)).toEqual([
        "stale_content_revision",
      ]);
      expect(incContentRevisionMismatch).toHaveBeenCalledWith("versions_list", {
        verdict: "preflight_passed",
      });
    });

    it("degraderar även när bussen är tom och DB:n är terminal — serverless cold start (Bugbot)", async () => {
      process.env.SAJTMASKIN_CONTENT_REVISION_GATE = "true";
      // Per-instans in-memory buss: en ny instans har inga events alls, och
      // reconcileTerminalDbState uppgraderar idle → done från DB-tillståndet.
      readAll.mockReturnValue([]);
      getVersionsByChat.mockResolvedValue([
        {
          id: "ver_rewritten",
          created_at: "2026-08-04T10:00:00.000Z",
          version_number: 2,
          message_id: "msg_1",
          release_state: "draft",
          verification_state: "passed",
          verification_summary: null,
          promoted_at: null,
        },
      ]);
      getLatestQualityGateSignalsForChat.mockResolvedValue(
        new Map([
          [
            "ver_rewritten",
            {
              result: "preflight_passed",
              revisionMatch: "stale",
              verdictRevision: REVISION_N,
              contentRevision: REVISION_N_PLUS_1,
            },
          ],
        ]),
      );

      const response = await GET(
        new Request("https://example.com/api/engine/chats/chat_1/versions"),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );
      const json = await response.json();

      expect(response.status).toBe(200);
      expect(getLatestQualityGateSignalsForChat).toHaveBeenCalledWith("chat_1");
      expect(json.versions[0].busStatus.phase).toBe("done");
      expect(json.versions[0].busStatus.degradations.map((d: { kind: string }) => d.kind)).toEqual([
        "stale_content_revision",
      ]);
      expect(incContentRevisionMismatch).toHaveBeenCalledWith("versions_list", {
        verdict: "preflight_passed",
      });
    });

    it("läser inte revision alls med flaggan av (exakt dagens beteende)", async () => {
      const response = await GET(
        new Request("https://example.com/api/engine/chats/chat_1/versions"),
        { params: Promise.resolve({ chatId: "chat_1" }) },
      );
      const json = await response.json();

      expect(response.status).toBe(200);
      expect(getLatestQualityGateSignalsForChat).not.toHaveBeenCalled();
      expect(json.versions[0].busStatus.phase).toBe("done");
      expect(json.versions[0].busStatus.degradations).toEqual([]);
      expect(incContentRevisionMismatch).not.toHaveBeenCalled();
    });

    it("degraderar inte när revisionMatch är unknown eller current (fail-open)", async () => {
      process.env.SAJTMASKIN_CONTENT_REVISION_GATE = "true";
      for (const revisionMatch of ["unknown", "current"] as const) {
        getLatestQualityGateSignalsForChat.mockResolvedValue(
          new Map([
            [
              "ver_rewritten",
              {
                result: "preflight_passed",
                revisionMatch,
                verdictRevision: revisionMatch === "current" ? REVISION_N_PLUS_1 : null,
                contentRevision: revisionMatch === "current" ? REVISION_N_PLUS_1 : null,
              },
            ],
          ]),
        );

        const response = await GET(
          new Request("https://example.com/api/engine/chats/chat_1/versions"),
          { params: Promise.resolve({ chatId: "chat_1" }) },
        );
        const json = await response.json();

        expect(json.versions[0].busStatus.phase).toBe("done");
        expect(json.versions[0].busStatus.degradations).toEqual([]);
        expect(incContentRevisionMismatch).not.toHaveBeenCalled();
        incContentRevisionMismatch.mockReset();
      }
    });
  });

  it("projects a durable migration hold over stale done history without exposing the marker as user copy", async () => {
    const revision = "a".repeat(32);
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([
      {
        id: "ver_hold",
        created_at: "2026-10-05T00:00:00Z",
        version_number: 3,
        message_id: "msg_1",
        release_state: "draft",
        verification_state: "pending",
        verification_summary: `integration_migration_required:${revision}`,
        files_revision: revision,
        promoted_at: null,
      },
    ]);
    readAll.mockReturnValue([
      {
        t: "version.done",
        id: "done",
        ts: "2026-10-05T00:00:01Z",
        runId: "root",
        versionId: "ver_hold",
        chatId: "chat_1",
      },
    ]);
    const response = await GET(
      new Request("https://example.com/api/engine/chats/chat_1/versions"),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const json = await response.json();
    expect(json.versions[0].busStatus).toMatchObject({
      phase: "blocked",
      done: false,
      verificationBlocked: true,
      lastBuildError: { failureCode: "integration_migration_required" },
    });
    expect(json.versions[0].verificationSummary).not.toContain(
      "integration_migration_required:",
    );
  });

  it("uses a normalized auto-accept hold row even when no repair was accepted", async () => {
    const revision = "b".repeat(32);
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getVersionsByChat.mockResolvedValue([
      {
        id: "ver_hold",
        created_at: "2026-10-05T00:00:00Z",
        version_number: 4,
        message_id: "msg_2",
        release_state: "draft",
        verification_state: "repair_available",
        verification_summary: "Repair available.",
        files_revision: revision,
        promoted_at: null,
      },
    ]);
    maybeAutoAcceptTimedOutRepair.mockResolvedValue({
      version: {
        id: "ver_hold",
        created_at: "2026-10-05T00:00:00Z",
        version_number: 4,
        message_id: "msg_2",
        release_state: "draft",
        verification_state: "pending",
        verification_summary: `integration_migration_required:${revision}`,
        files_revision: revision,
        promoted_at: null,
      },
      wasAutoAccepted: false,
    });

    const response = await GET(
      new Request("https://example.com/api/engine/chats/chat_1/versions"),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const json = await response.json();

    expect(json.versions[0].busStatus).toMatchObject({
      phase: "blocked",
      verificationBlocked: true,
      lastBuildError: { failureCode: "integration_migration_required" },
    });
    expect(createEngineVersionErrorLogs).not.toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ category: "server-repair:auto-accepted" }),
      ]),
    );
  });

  it("returns empty versions when chat is not engine-backed and has no legacy DB mapping", async () => {
    getEngineChatByIdForRequest.mockResolvedValue(null);
    getChatByV0ChatIdForRequest.mockResolvedValue(null);

    const response = await GET(
      new Request("https://example.com/api/engine/chats/chat_external/versions"),
      { params: Promise.resolve({ chatId: "chat_external" }) },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.versions).toEqual([]);
    // P0 stream-abort recovery (2026-04-26). Even when the chat is not
    // engine-backed and has no legacy mapping, the route always emits a
    // chatStatus envelope so useVersions can decide whether to keep
    // polling. With no run log on disk we default to in_progress.
    expect(json.chatStatus).toEqual({
      status: "in_progress",
      statusReason: null,
      hasVersion: false,
      updatedAt: null,
    });
  });

  it("persists preview URLs for own-engine versions", async () => {
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat_1" });
    getEngineVersionForChatByIdForRequest.mockResolvedValue({
      chat: { id: "chat_1" },
      version: { id: "ver_1" },
    });
    updateVersionPreviewUrl.mockResolvedValue(true);

    const response = await PATCH(
      new Request("https://example.com/api/engine/chats/chat_1/versions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          versionId: "ver_1",
          previewUrl: "https://sandbox.example/ver_1",
        }),
      }),
      { params: Promise.resolve({ chatId: "chat_1" }) },
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(updateVersionPreviewUrl).toHaveBeenCalledWith("ver_1", "https://sandbox.example/ver_1");
    expect(json).toEqual({
      success: true,
      versionId: "ver_1",
      previewUrl: "https://sandbox.example/ver_1",
    });
  });
});
