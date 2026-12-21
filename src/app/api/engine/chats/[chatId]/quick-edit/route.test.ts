import { describeQuickEditHardError, quickEditChatFiles } from "@/lib/builder/engine-files-patch";
import { getEngineVersionForChatByIdForRequest } from "@/lib/tenant";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPreferredVersion, type Version } from "@/lib/db/chat-repository-pg";
import { runQuickEdit } from "@/lib/gen/quick-edit";
import { getVersionFilesSnapshot } from "@/lib/gen/version-manager";
import {
  acquireChatGenerationLock,
  releaseChatGenerationLock,
  resetChatGenerationLocksForTests,
} from "@/lib/gen/stream/generation-lock";

const getEngineChatByIdForRequest = vi.hoisted(() => vi.fn());

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_request: Request, _key: string, handler: () => unknown) => handler(),
}));
vi.mock("@/lib/tenant", () => ({
  getEngineChatByIdForRequest,
  getEngineVersionForChatByIdForRequest: vi.fn(),
  getRequestUserId: vi.fn(async () => "user-1"),
}));
// B9: the register address the server gave Alina, and Företagsuppgifter read strictly.
const registerAddress = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<{ street: string; postalCode: string; city: string } | null> => null));
const confirmedRead = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<unknown> => null));
vi.mock("@/lib/db/services/kostnadsfri-quick-start", () => ({ readCampaignRegisterAddress: registerAddress }));
vi.mock("@/lib/projects/business-facts-loader", () => ({ readBusinessFactsForProject: confirmedRead }));
vi.mock("@/lib/db/chat-repository-pg", () => ({
  acquireVersionLease: vi.fn(),
  releaseVersionLease: vi.fn(),
  addAssistantMessageAndCreateDraftVersion: vi.fn(),
  updateVersionPreviewUrl: vi.fn(),
  getLatestVersion: vi.fn(),
  getPreferredVersion: vi.fn(),
}));
vi.mock("@/lib/gen/version-manager", () => ({
  getVersionFilesSnapshot: vi.fn(),
  parseCodeFilesFromFilesJson: vi.fn(),
}));
vi.mock("@/lib/gen/quick-edit", () => ({ runQuickEdit: vi.fn() }));
vi.mock("@/lib/gen/preview/preview-session", () => ({ startPreviewSession: vi.fn(), tryPatchPreviewSession: vi.fn() }));

import { POST } from "./route";
import { acquireVersionLease, addAssistantMessageAndCreateDraftVersion, releaseVersionLease } from "@/lib/db/chat-repository-pg";
import { tryPatchPreviewSession } from "@/lib/gen/preview/preview-session";
import { runQuickEdit as runRealQuickEdit } from "@/lib/gen/quick-edit/service";

describe("POST quick-edit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetChatGenerationLocksForTests();
  });

  it("refuses a quick edit with the build's 409 and saves nothing while the chat's build holds the lock, and saves it once the build is done", async () => {
    const revision = "1".repeat(32);
    const base = { id: "v1", lifecycle_stage: "design", files_revision: revision } as Version;
    const files = [{ path: "app/page.tsx", content: "<main>Current</main>", language: "tsx" }];
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat-1", project_id: null });
    vi.mocked(getPreferredVersion).mockResolvedValue(base);
    vi.mocked(getVersionFilesSnapshot).mockResolvedValue({
      files, filesRevision: revision,
    } as NonNullable<Awaited<ReturnType<typeof getVersionFilesSnapshot>>>);
    vi.mocked(getEngineVersionForChatByIdForRequest).mockResolvedValue({ version: base } as NonNullable<Awaited<ReturnType<typeof getEngineVersionForChatByIdForRequest>>>);
    // The real lane: the chat lock is taken around its save.
    vi.mocked(runQuickEdit).mockImplementation(runRealQuickEdit);
    vi.mocked(acquireVersionLease).mockResolvedValue({ runId: "quick-edit" } as Awaited<ReturnType<typeof acquireVersionLease>>);
    vi.mocked(releaseVersionLease).mockResolvedValue(undefined as unknown as Awaited<ReturnType<typeof releaseVersionLease>>);
    vi.mocked(addAssistantMessageAndCreateDraftVersion).mockResolvedValue({
      version: { id: "v2", files_revision: "2".repeat(32) }, message: { id: "m2" },
    } as Awaited<ReturnType<typeof addAssistantMessageAndCreateDraftVersion>>);
    vi.mocked(tryPatchPreviewSession).mockResolvedValue({
      ok: true, patchMode: "patched", previewUrl: "", previewSessionId: "s2", lifecycleToken: "l2",
    });
    const send = () => POST(
      new Request("http://localhost/api/engine/chats/chat-1/quick-edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseVersionId: "v1", engineLatestKnownVersionId: "v1", baseFilesRevision: revision,
          ops: [{ kind: "replace_text", path: "app/page.tsx", find: "Current", replace: "New" }],
        }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    try {
      // A build is streaming in this chat: it will save its version from its old
      // base, so an edit saved now would be missing from the newest version.
      const build = await acquireChatGenerationLock("chat-1");
      if (build.status !== "acquired") throw new Error("test setup: lock not acquired");
      const refused = await send();
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        error: "generation_in_progress", reason: "generation_in_progress", chatId: "chat-1",
      });
      expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
      expect(tryPatchPreviewSession).not.toHaveBeenCalled();
      // The base lease taken before the refusal is given back.
      expect(releaseVersionLease).toHaveBeenCalledWith("v1", "quick-edit");

      // Once the build is done the same edit is saved, and the lane held the
      // lock for its save only: a new build can take it afterwards.
      await releaseChatGenerationLock(build.lock);
      const accepted = await send();
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toMatchObject({ ok: true, versionId: "v2" });
      expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledOnce();
      expect((await acquireChatGenerationLock("chat-1")).status).toBe("acquired");
    } finally {
      vi.mocked(runQuickEdit).mockReset();
      vi.mocked(acquireVersionLease).mockReset();
      vi.mocked(releaseVersionLease).mockReset();
      vi.mocked(addAssistantMessageAndCreateDraftVersion).mockReset();
      vi.mocked(tryPatchPreviewSession).mockReset();
    }
  });

  it("does not expose unexpected internal errors", async () => {
    getEngineChatByIdForRequest.mockRejectedValue(
      new Error("postgres://user:secret@private-db/internal"),
    );

    const response = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quick-edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ops: [{ kind: "delete_file", path: "app/page.tsx" }] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "Quick edit failed" });
  });

  it("uses the revision from the same read as the edited files if the base changed in between", async () => {
    const firstRevision = "1".repeat(32);
    const editedRevision = "2".repeat(32);
    const files = [{ path: "app/page.tsx", content: "<main>Current</main>", language: "tsx" }];
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat-1", project_id: null });
    vi.mocked(getPreferredVersion).mockResolvedValue({
      id: "base", files_revision: firstRevision,
    } as Version);
    vi.mocked(getVersionFilesSnapshot).mockResolvedValue({
      files, filesRevision: editedRevision,
    } as NonNullable<Awaited<ReturnType<typeof getVersionFilesSnapshot>>>);
    vi.mocked(runQuickEdit).mockResolvedValue({ ok: false, reason: "base_busy", message: "Busy" });
    await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quick-edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ops: [{ kind: "delete_file", path: "app/page.tsx" }] }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );
    expect(runQuickEdit).toHaveBeenCalledWith(expect.objectContaining({
      baseFiles: files, baseFilesRevision: editedRevision,
      // G6, F5 on #2254: the customer's own edit; the version gets its own record.
      customerFiles: true,
    }));
  });

  it("carries the verifier lease conflict to the real client and rejects that same request after the file revision changes", async () => {
    const revision = "1".repeat(32);
    const base = { id: "v1", lifecycle_stage: "design", files_revision: revision } as Version;
    const files = [{ path: "app/page.tsx", content: "<main>Current</main>", language: "tsx" }];
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat-1", project_id: null });
    vi.mocked(getEngineVersionForChatByIdForRequest).mockResolvedValue({ version: base } as NonNullable<Awaited<ReturnType<typeof getEngineVersionForChatByIdForRequest>>>);
    vi.mocked(getPreferredVersion).mockResolvedValue(base);
    vi.mocked(getVersionFilesSnapshot).mockImplementation(async () => ({ files, filesRevision: revision }) as NonNullable<Awaited<ReturnType<typeof getVersionFilesSnapshot>>>);
    vi.mocked(runQuickEdit).mockImplementationOnce(runRealQuickEdit);
    vi.mocked(acquireVersionLease).mockResolvedValueOnce(null);
    const requests: Request[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      const request = new Request(new URL(path, "http://localhost"), init);
      requests.push(request.clone());
      return POST(request, { params: Promise.resolve({ chatId: "chat-1" }) });
    });
    try {
      const edit = {
        chatId: "chat-1", baseVersionId: "v1", engineLatestKnownVersionId: "v1", baseFilesRevision: revision,
        ops: [{ kind: "replace_text" as const, path: "app/page.tsx", find: "Current", replace: "New" }],
      };
      expect(await quickEditChatFiles(edit)).toMatchObject({ ok: false, reason: "base_busy", retryable: true, baseFilesRevision: revision });
      expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
      vi.mocked(getVersionFilesSnapshot).mockResolvedValueOnce({ files, filesRevision: "2".repeat(32) } as NonNullable<Awaited<ReturnType<typeof getVersionFilesSnapshot>>>);
      expect(await quickEditChatFiles(edit)).toMatchObject({ ok: false, reason: "stale_base_revision" });
      expect(acquireVersionLease).toHaveBeenCalledTimes(1);
      const freshRevision = "2".repeat(32);
      const resultRevision = "3".repeat(32);
      vi.mocked(getVersionFilesSnapshot).mockResolvedValueOnce({ files, filesRevision: freshRevision } as NonNullable<Awaited<ReturnType<typeof getVersionFilesSnapshot>>>);
      vi.mocked(runQuickEdit).mockImplementationOnce(runRealQuickEdit);
      vi.mocked(acquireVersionLease).mockResolvedValueOnce({ runId: "quick-edit" });
      vi.mocked(releaseVersionLease).mockResolvedValueOnce(undefined);
      vi.mocked(addAssistantMessageAndCreateDraftVersion).mockResolvedValueOnce({
        version: { id: "v2", files_revision: resultRevision }, message: { id: "a3" },
      } as Awaited<ReturnType<typeof addAssistantMessageAndCreateDraftVersion>>);
      vi.mocked(tryPatchPreviewSession).mockResolvedValueOnce({
        ok: true, patchMode: "patched", previewUrl: "", previewSessionId: "s3", lifecycleToken: "l3",
      });
      expect(await quickEditChatFiles({ ...edit, baseFilesRevision: freshRevision })).toMatchObject({
        ok: true, baseFilesRevision: freshRevision, versionId: "v2", filesRevision: resultRevision,
        changedFiles: ["app/page.tsx"],
      });
      expect(addAssistantMessageAndCreateDraftVersion).toHaveBeenCalledOnce();
      expect(await Promise.all(requests.map((request) => request.json()))).toEqual([
        expect.objectContaining({ baseFilesRevision: revision }), expect.objectContaining({ baseFilesRevision: revision }),
        expect.objectContaining({ baseFilesRevision: freshRevision }),
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // FOTO A1: Alina's quick edit can run without a click; the server refuses to
  // write text over the sketch's photo and says so in Swedish.
  it("refuses text over a photo for every caller and gives a Swedish next step", async () => {
    const base = { id: "v1", lifecycle_stage: "design", files_revision: "1".repeat(32) } as Version;
    const photo = { path: "public/bilder/foto-1.webp", content: "base64:UklGRiQAAABXRUJQVlA4", language: "binary" };
    const files = [{ path: "app/page.tsx", content: "<main>Current</main>", language: "tsx" }, photo];
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat-1", project_id: null });
    vi.mocked(getEngineVersionForChatByIdForRequest).mockResolvedValue({ version: base } as NonNullable<Awaited<ReturnType<typeof getEngineVersionForChatByIdForRequest>>>);
    vi.mocked(getPreferredVersion).mockResolvedValue(base);
    vi.mocked(getVersionFilesSnapshot).mockResolvedValue({ files, filesRevision: base.files_revision } as NonNullable<Awaited<ReturnType<typeof getVersionFilesSnapshot>>>);
    vi.mocked(runQuickEdit).mockImplementation(runRealQuickEdit);
    const statuses: number[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      const response = await POST(new Request(new URL(path, "http://localhost"), init), { params: Promise.resolve({ chatId: "chat-1" }) });
      statuses.push(response.status);
      return response;
    });
    try {
      const result = await quickEditChatFiles({
        chatId: "chat-1", baseVersionId: "v1", engineLatestKnownVersionId: "v1",
        ops: [{ kind: "replace_content", path: photo.path, content: "<svg xmlns=\"http://www.w3.org/2000/svg\"/>" }],
      });
      expect(result).toMatchObject({ ok: false, reason: "binary_file" });
      expect(statuses).toEqual([400]);
      expect(describeQuickEditHardError(result as { error: string; reason?: string }))
        .toBe("Bilder och andra binärfiler kan inte skrivas över med text. Byt bild genom att ändra bildens src eller ladda upp en ny bild; en bild som ska bort kan tas bort som fil.");
      expect(acquireVersionLease).not.toHaveBeenCalled();
      expect(addAssistantMessageAndCreateDraftVersion).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    [{ kind: "replace_content", path: "../secret.ts", content: "x" }],
    [{ kind: "replace_content", path: "app/page.tsx", content: "é".repeat(1024 * 1024 + 1) }],
  ])("rejects unsafe or oversized edit operations", async (ops) => {
    getEngineChatByIdForRequest.mockResolvedValue({ id: "chat-1", project_id: null });

    const response = await POST(
      new Request("http://localhost/api/engine/chats/chat-1/quick-edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ops }),
      }),
      { params: Promise.resolve({ chatId: "chat-1" }) },
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: "Invalid body" });
  });

  // B9 (dokument 06 §3), coordinator's decision 2026-12-12: Alina's
  // `apply_quick_edit` (run without a click under the default powers) may not
  // write the register's unconfirmed street into the site. The customer's own
  // quick edit goes through.
  describe("the register's street address in a quick edit", () => {
    const revision = "1".repeat(32);
    const base = { id: "v1", lifecycle_stage: "design", files_revision: revision } as Version;
    const files = [{ path: "app/page.tsx", content: "<footer>Adress</footer>", language: "tsx" }];
    const ops = [{ kind: "replace_text" as const, path: "app/page.tsx", find: "Adress", replace: "Kafégatan 1, 411 01 Göteborg" }];
    const send = (origin?: "agent") => {
      vi.stubGlobal("fetch", async (path: string, init: RequestInit) =>
        POST(new Request(new URL(path, "http://localhost"), init), { params: Promise.resolve({ chatId: "chat-1" }) }));
      return quickEditChatFiles({ chatId: "chat-1", baseVersionId: "v1", engineLatestKnownVersionId: "v1", ops, ...(origin && { origin }) });
    };

    beforeEach(() => {
      getEngineChatByIdForRequest.mockResolvedValue({ id: "chat-1", project_id: "proj-1" });
      vi.mocked(getEngineVersionForChatByIdForRequest).mockResolvedValue({ version: base } as NonNullable<Awaited<ReturnType<typeof getEngineVersionForChatByIdForRequest>>>);
      vi.mocked(getPreferredVersion).mockResolvedValue(base);
      vi.mocked(getVersionFilesSnapshot).mockResolvedValue({ files, filesRevision: revision } as NonNullable<Awaited<ReturnType<typeof getVersionFilesSnapshot>>>);
      vi.mocked(runQuickEdit).mockResolvedValue({ ok: true, versionId: "v2" } as Awaited<ReturnType<typeof runQuickEdit>>);
      registerAddress.mockReset().mockResolvedValue({ street: "Kafégatan 1", postalCode: "411 01", city: "Göteborg" });
      confirmedRead.mockReset().mockResolvedValue(null);
    });

    it("stops Alina's unconfirmed register street before anything is saved, and the client shows why", async () => {
      const result = await send("agent");
      expect(result).toMatchObject({ ok: false, reason: "unconfirmed_register_address" });
      expect(!result.ok && describeQuickEditHardError(result)).toContain("Företagsuppgifter");
      expect(registerAddress).toHaveBeenCalledWith({ projectId: "proj-1", chatId: "chat-1", userId: "user-1" });
      expect(runQuickEdit).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    });

    it("lets the customer's own quick edit through without a read", async () => {
      expect(await send()).toMatchObject({ ok: true, versionId: "v2" });
      expect(registerAddress).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    });

    it("lets Alina's edit through once the company confirmed the street", async () => {
      confirmedRead.mockResolvedValue({ contact: { address: { street: "Kafégatan 1", postalCode: "411 01", city: "Göteborg" } } });
      expect(await send("agent")).toMatchObject({ ok: true, versionId: "v2" });
      vi.unstubAllGlobals();
    });

    // SM-190: a whole-file rewrite carries the street the file already shows
    // (the customer wrote it earlier); Alina adds nothing to confirm.
    it("lets Alina's whole-file rewrite through when the rewritten file already bears the street", async () => {
      const withStreet = [{ path: "app/page.tsx", content: "<footer>Kafégatan 1, 411 01 Göteborg</footer>", language: "tsx" }];
      vi.mocked(getVersionFilesSnapshot).mockResolvedValue({ files: withStreet, filesRevision: revision } as NonNullable<Awaited<ReturnType<typeof getVersionFilesSnapshot>>>);
      vi.stubGlobal("fetch", async (path: string, init: RequestInit) =>
        POST(new Request(new URL(path, "http://localhost"), init), { params: Promise.resolve({ chatId: "chat-1" }) }));
      const rewrite = (path: string) => quickEditChatFiles({
        chatId: "chat-1", baseVersionId: "v1", engineLatestKnownVersionId: "v1", origin: "agent",
        ops: [{ kind: "replace_content", path, content: "<main>Ny rubrik</main>\n<footer>Kafégatan 1, 411 01 Göteborg</footer>" }],
      });
      expect(await rewrite("app/page.tsx")).toMatchObject({ ok: true, versionId: "v2" });
      // Another file that never bore it still stops: the street would be new there.
      expect(await rewrite("app/kontakt/page.tsx")).toMatchObject({ ok: false, reason: "unconfirmed_register_address" });
      vi.unstubAllGlobals();
    });

    it("lets Alina's edit through on a read error, with a log line", async () => {
      confirmedRead.mockRejectedValue(new Error("db down"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      expect(await send("agent")).toMatchObject({ ok: true, versionId: "v2" });
      expect(warn).toHaveBeenCalledOnce();
      warn.mockRestore();
      vi.unstubAllGlobals();
    });
  });
});
