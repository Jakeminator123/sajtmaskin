import JSZip from "jszip";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createProject = vi.hoisted(() => vi.fn());
const allocateProjectId = vi.hoisted(() => vi.fn());
const saveProjectData = vi.hoisted(() => vi.fn());
const getProjectByIdForOwner = vi.hoisted(() => vi.fn());
const getProjectData = vi.hoisted(() => vi.fn());
const createChat = vi.hoisted(() => vi.fn());
const addMessage = vi.hoisted(() => vi.fn());
const createDraftVersion = vi.hoisted(() => vi.fn());
const updateVersionPreviewUrl = vi.hoisted(() => vi.fn());
const getChat = vi.hoisted(() => vi.fn());
const getCurrentUser = vi.hoisted(() => vi.fn());
const prepareCredits = vi.hoisted(() => vi.fn());
const commitCredits = vi.hoisted(() => vi.fn());
const resolveAppProjectIdForRequest = vi.hoisted(() => vi.fn());
const startPreviewSession = vi.hoisted(() => vi.fn());
const persistImportedRepoInitialization = vi.hoisted(() => vi.fn());
const recordImportedRepoPreviewOutcome = vi.hoisted(() => vi.fn());
const safeFetch = vi.hoisted(() => vi.fn());
const getStoredProjectEnvVarMap = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/services/projects", () => ({
  allocateProjectId,
  createProject,
  saveProjectData,
  getProjectByIdForOwner,
  getProjectData,
}));

// Projekttaket vid första chatten (SM-133). Standard: tillåtet, och chatten
// skrivs genom en skenbar transaktion så att testet ser att den går den vägen.
const projectCapState = vi.hoisted(() => ({
  early: { allowed: true } as
    | { allowed: true }
    | { allowed: false; reason: string; limit: number; current: number },
  locked: null as null | { allowed: false; reason: string; limit: number; current: number },
}));
vi.mock("@/lib/projects/project-cap", () => ({
  checkProjectCapForFirstChat: async () => projectCapState.early,
  createFirstChatWithinProjectCap: async ({
    createChat,
  }: {
    createChat: (database: unknown) => Promise<unknown>;
  }) =>
    projectCapState.locked
      ? { status: "project_limit", denial: projectCapState.locked }
      : { status: "created", chat: await createChat("project-cap-tx") },
}));

beforeEach(() => {
  projectCapState.early = { allowed: true };
  projectCapState.locked = null;
});

vi.mock("@/lib/db/chat-repository-pg", () => ({
  createChat,
  addMessage,
  createDraftVersion,
  updateVersionPreviewUrl,
  getChat,
}));

vi.mock("@/lib/auth/auth", () => ({
  getCurrentUser,
}));

vi.mock("@/lib/auth/session", () => ({
  ensureSessionIdFromRequest: () => ({ sessionId: "sess_1", setCookie: null }),
}));

vi.mock("@/lib/credits/server", () => ({
  prepareCredits,
}));

vi.mock("@/lib/tenant", () => ({
  resolveAppProjectIdForRequest,
}));

vi.mock("@/lib/gen/preview/preview-session", () => ({
  startPreviewSession,
}));

vi.mock("@/lib/templates/imported-repo-initialization", () => ({
  persistImportedRepoInitialization,
  recordImportedRepoPreviewOutcome,
}));

vi.mock("@/lib/models/selection", () => ({
  resolveEngineModelId: () => "gpt-5.4",
}));

vi.mock("@/lib/projects/project-env-vars", () => ({
  getStoredProjectEnvVarMap,
}));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));

// H17: the project download route records the download after the response.
// The recorder's database import is outside what this test covers.
vi.mock("@/lib/analytics/track-site-download", () => ({
  trackSiteDownload: vi.fn(),
}));

vi.mock("@/lib/ssrf-guard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ssrf-guard")>();
  return { ...actual, safeFetch };
});

import { POST } from "./route";
import { MAX_GITHUB_TREE_SEGMENTS } from "@/lib/import/import-init-contract";
import { PREVIEW_HOST_FILE_BUDGET } from "../../../../../../preview-host/src/files-contract.js";
import { PLACEHOLDER_API_ROUTE } from "@/lib/gen/export/placeholder-route";
import { buildPreviewEnvLocalContents } from "@/lib/gen/preview/env-local";

describe("POST /api/engine/chats/init", () => {
  beforeEach(() => {
    createProject.mockReset();
    allocateProjectId.mockReset();
    saveProjectData.mockReset();
    getProjectByIdForOwner.mockReset();
    getProjectData.mockReset();
    createChat.mockReset();
    addMessage.mockReset();
    createDraftVersion.mockReset();
    updateVersionPreviewUrl.mockReset();
    getChat.mockReset();
    getCurrentUser.mockReset();
    prepareCredits.mockReset();
    commitCredits.mockReset();
    resolveAppProjectIdForRequest.mockReset();
    startPreviewSession.mockReset();
    persistImportedRepoInitialization.mockReset();
    recordImportedRepoPreviewOutcome.mockReset();
    safeFetch.mockReset();
    getStoredProjectEnvVarMap.mockReset();

    getCurrentUser.mockResolvedValue({
      id: "user_import",
      email: "importer@example.com",
      diamonds: 0,
      free_generation_available: true,
      github_token: null,
    });
    prepareCredits.mockResolvedValue({ ok: true, commit: commitCredits, cost: 7, isTest: false });
    resolveAppProjectIdForRequest.mockResolvedValue(null);
    startPreviewSession.mockResolvedValue({
      ok: true,
      result: {
        previewUrl: "https://example-preview.test/?chatId=chat_import",
        previewSessionId: "preview_import",
        previewMode: "dev_only",
        fidelityTier: 2,
        startOutcome: "recreated",
        runtimeReady: false,
        filesRevision: "revision_import",
        tier2Meta: { tier2Provider: "preview_host" },
      },
    });
    createProject.mockResolvedValue({ id: "proj_import" });
    allocateProjectId.mockReturnValue("proj_import");
    getStoredProjectEnvVarMap.mockResolvedValue({});
    createChat.mockResolvedValue({ id: "chat_import" });
    addMessage
      .mockResolvedValueOnce({ id: "msg_user" })
      .mockResolvedValueOnce({ id: "msg_assistant" });
    createDraftVersion.mockResolvedValue({
      id: "ver_import",
      files_revision: "revision_import",
    });
    getChat.mockResolvedValue({ messages: [{ id: "msg_assistant", role: "assistant" }] });
    persistImportedRepoInitialization.mockResolvedValue({
      snapshotPersisted: true,
      telemetryPersisted: true,
    });
    recordImportedRepoPreviewOutcome.mockResolvedValue(false);
  });

  it("does not expose unexpected internal errors", async () => {
    getCurrentUser.mockRejectedValue(
      new Error("postgres://user:secret@private-db/internal"),
    );

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: "eA==" } }),
      }),
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      success: false,
      error: "Importen misslyckades.",
      code: "import_failed",
    });
  });

  it("rejects oversized import metadata before authentication", async () => {
    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: { type: "zip", content: "eA==" },
          message: "x".repeat(4_001),
        }),
      }),
    );

    expect(response.status).toBe(400);
    expect(getCurrentUser).not.toHaveBeenCalled();
  });

  it("imports ZIP content into an own-engine chat and first version", async () => {
    const zip = new JSZip();
    zip.file(
      "repo-root/src/app/page.tsx",
      "export default function Page() { return <div>Hej</div>; }",
    );
    zip.file("repo-root/package.json", '{ "name": "demo" }');
    zip.file("repo-root/pnpm-lock.yaml", "lockfileVersion: '9.0'");
    const buffer = await zip.generateAsync({ type: "nodebuffer" });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: {
            type: "zip",
            content: buffer.toString("base64"),
          },
          message: "Gor detta till en portfolio",
          lockConfigFiles: true,
        }),
      }),
    );
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json).toMatchObject({
      success: true,
      id: "chat_import",
      chatId: "chat_import",
      versionId: "ver_import",
      projectId: "proj_import",
      source: "zip",
      preview: { status: "starting", runtimeReady: false, retryable: true },
    });
    expect(json.previewUrl).toContain("chatId=chat_import");
    expect(Array.isArray(json.lockedFiles)).toBe(true);
    expect(createChat).toHaveBeenCalledWith("proj_import", "gpt-5.4", undefined, undefined, {
      database: "project-cap-tx", modelTier: "premium",
    });
    // G6: the customer's own code gets its own record of a customer save.
    expect(createDraftVersion).toHaveBeenCalledWith(
      "chat_import",
      "msg_assistant",
      expect.stringContaining('"path":"pnpm-lock.yaml"'),
      undefined,
      { editKind: "imported_repo", customerFiles: true },
    );
    const persistedFilesJson = createDraftVersion.mock.calls[0]?.[2] as string;
    expect(persistedFilesJson).not.toContain(".env.local");
    expect(persistedFilesJson).not.toContain("NEXT_PUBLIC_SAJTMASKIN_PROJECT_ID");
    expect(persistImportedRepoInitialization).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "chat_import",
        versionId: "ver_import",
        filesRevision: "revision_import",
        modelTier: "premium",
        origin: { kind: "zip" },
        baseline: expect.objectContaining({
          versionId: "ver_import",
          filesRevision: "revision_import",
        }),
      }),
    );
    expect(persistImportedRepoInitialization.mock.invocationCallOrder[0]).toBeLessThan(
      startPreviewSession.mock.invocationCallOrder[0],
    );
    expect(startPreviewSession).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({
        skipRepair: true,
        skipProjectScaffold: true,
        chatId: "chat_import",
        appProjectId: "proj_import",
        preparedEnvLocalContents: expect.stringContaining(
          "NEXT_PUBLIC_SAJTMASKIN_PROJECT_ID=proj_import",
        ),
        versionIdForSession: "ver_import",
      }),
    );
    expect(createProject).toHaveBeenCalledWith(
      expect.any(String),
      "import",
      expect.any(String),
      undefined,
      "user_import",
      { preallocatedId: "proj_import" },
    );
    expect(recordImportedRepoPreviewOutcome).toHaveBeenCalledWith({
      versionId: "ver_import",
      filesRevision: "revision_import",
      outcome: "pending",
    });
    expect(saveProjectData).toHaveBeenCalled();
    const initialProjectSave = saveProjectData.mock.calls.find(
      ([payload]) => payload.current_code !== undefined,
    )?.[0];
    expect(initialProjectSave?.files).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: ".env.local" })]),
    );
    // H03: importens fasta drag får aldrig ge minussaldo.
    expect(commitCredits).toHaveBeenCalledWith({ rejectIfNegative: true });
    // H19 D4: importen drar bara det fasta priset (Låg 7) och avräknas aldrig
    // mot tokens, så grinden kräver det fasta priset, inte startkravet 20.
    expect(prepareCredits).toHaveBeenCalledWith(
      expect.any(Request),
      "prompt.create",
      { modelId: "pro" },
      expect.objectContaining({ fixedPriceOnly: true }),
    );
    expect(getStoredProjectEnvVarMap).not.toHaveBeenCalled();
  });

  // H19 D3 med förvalet Hög (ägarbeslut 2026-12-11): importens chatt får Hög
  // när kunden kan göra sin första ändring på Hög, annars den högsta nivå som
  // saldot efter importen räcker till (Mellan, sedan Låg). Sedan startkraven
  // räknas på Fast-pris (2026-12-11) har en ändring på Låg och Mellan samma
  // startkrav, 15, så en import landar på Mellan där den förut kunde bli Låg.
  it.each([
    { diamonds: 22, free: false, expected: "max" },
    { diamonds: 21, free: false, expected: "premium" },
    { diamonds: 77, free: false, expected: "premium" },
    { diamonds: 76, free: false, expected: "max" },
    { diamonds: 7, free: false, expected: "premium" },
    { diamonds: 7, free: true, expected: "premium" },
  ])(
    "sparar nivån $expected för en import med saldo $diamonds och gratisgenerering $free (H19)",
    async ({ diamonds, free, expected }) => {
      getCurrentUser.mockResolvedValue({
        id: "user_import",
        email: "importer@example.com",
        diamonds,
        free_generation_available: free,
        github_token: null,
      });
      const zip = new JSZip();
      zip.file("repo-root/src/app/page.tsx", "export default function Page() { return null; }");
      const buffer = await zip.generateAsync({ type: "nodebuffer" });

      const response = await POST(
        new Request("https://example.com/api/engine/chats/init", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
        }),
      );

      expect(response.status).toBe(200);
      expect(createChat).toHaveBeenCalledWith("proj_import", "gpt-5.4", undefined, undefined, {
        database: "project-cap-tx",
        modelTier: expected,
      });
      // Den slutliga skrivningen ersätter snapshoten och måste bära samma nivå.
      expect(persistImportedRepoInitialization).toHaveBeenCalledWith(
        expect.objectContaining({ modelTier: expected }),
      );
    },
  );

  it("räknar den importerade chattens nivå med prislistan grinden läste (H19)", async () => {
    // 77 credits minus importen (7) är 70: nog för en ändring på Hög med
    // startkravet (70), men inte när admin höjt Högs ändringspris till 75.
    getCurrentUser.mockResolvedValue({
      id: "user_import",
      email: "importer@example.com",
      diamonds: 77,
      free_generation_available: false,
      github_token: null,
    });
    prepareCredits.mockResolvedValue({
      ok: true,
      commit: commitCredits,
      cost: 7,
      isTest: false,
      creditActionPrices: { promptRefine: { premium: 75 } },
    });
    const zip = new JSZip();
    zip.file("repo-root/src/app/page.tsx", "export default function Page() { return null; }");
    const buffer = await zip.generateAsync({ type: "nodebuffer" });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
      }),
    );

    expect(response.status).toBe(200);
    expect(createChat).toHaveBeenCalledWith("proj_import", "gpt-5.4", undefined, undefined, {
      database: "project-cap-tx",
      modelTier: "max",
    });
  });

  it("nekar importen över projekttaket innan krediter och projekt (SM-133)", async () => {
    projectCapState.early = { allowed: false, reason: "Du har nått maxgränsen för gratiskonton (8 projekt). Ta bort ett projekt eller uppgradera för att bygga fler.", limit: 8, current: 8 };
    const zip = new JSZip();
    zip.file("repo-root/src/app/page.tsx", "export default function Page() { return null; }");
    const buffer = await zip.generateAsync({ type: "nodebuffer" });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
      }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ success: false, error: "Du har nått maxgränsen för gratiskonton (8 projekt). Ta bort ett projekt eller uppgradera för att bygga fler.", limitReached: true, current: 8, limit: 8 });
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
    expect(createChat).not.toHaveBeenCalled();
  });

  it("nekar importen i den låsta kontrollen utan att skriva chatt eller debitera (SM-133)", async () => {
    projectCapState.locked = { allowed: false, reason: "Du har nått maxgränsen för gratiskonton (8 projekt). Ta bort ett projekt eller uppgradera för att bygga fler.", limit: 8, current: 8 };
    const zip = new JSZip();
    zip.file("repo-root/src/app/page.tsx", "export default function Page() { return null; }");
    zip.file("repo-root/package.json", '{ "name": "demo" }');
    const buffer = await zip.generateAsync({ type: "nodebuffer" });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
      }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ success: false, error: "Du har nått maxgränsen för gratiskonton (8 projekt). Ta bort ett projekt eller uppgradera för att bygga fler.", limitReached: true, current: 8, limit: 8 });
    expect(createChat).not.toHaveBeenCalled();
    expect(createDraftVersion).not.toHaveBeenCalled();
    expect(commitCredits).not.toHaveBeenCalled();
  });

  it("persists importer language and downloads the actual saved projection without inventing binary markers", async () => {
    const bytes = Buffer.from([137, 80, 78, 71, 0, 255]);
    const zip = new JSZip();
    zip.file("repo-root/index.html", "<main>Hej</main>");
    zip.file("repo-root/public/logo.png", bytes);
    zip.file("repo-root/README.md", "base64:YWJj");
    const buffer = await zip.generateAsync({ type: "nodebuffer" });
    const response = await POST(new Request("https://example.com/api/engine/chats/init", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
    }));
    expect(response.status).toBe(200);
    const saved = saveProjectData.mock.calls.find(([payload]) => payload.files !== undefined)?.[0];
    expect(saved.files).toContainEqual(expect.objectContaining({
      name: "public/logo.png", content: `base64:${bytes.toString("base64")}`, language: "binary",
    }));
    getProjectByIdForOwner.mockResolvedValue({ id: "proj_import", name: "Imported" });
    getProjectData.mockResolvedValue(saved);
    const { GET: download } = await import("@/app/api/projects/[id]/download/route");
    const downloaded = await download(new NextRequest("https://example.com/api/projects/proj_import/download"), {
      params: Promise.resolve({ id: "proj_import" }),
    });
    expect(downloaded.status).toBe(200);
    expect(getProjectByIdForOwner).toHaveBeenCalledWith("proj_import", { userId: "user_import" });
    const exported = await JSZip.loadAsync(await downloaded.arrayBuffer());
    expect(await exported.file("public/logo.png")!.async("nodebuffer")).toEqual(bytes);
    expect(await exported.file("README.md")!.async("string")).toBe("base64:YWJj");
  });

  it("prepares and snapshots stored env for an existing project before credits", async () => {
    resolveAppProjectIdForRequest.mockResolvedValueOnce("proj_existing");
    getStoredProjectEnvVarMap.mockResolvedValueOnce({ EXISTING_SECRET: "stored-value" });
    const zip = new JSZip();
    zip.file("repo-root/index.html", "<main>Hej</main>");
    const buffer = await zip.generateAsync({ type: "nodebuffer" });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: "proj_existing",
          source: { type: "zip", content: buffer.toString("base64") },
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(allocateProjectId).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
    expect(getStoredProjectEnvVarMap).toHaveBeenCalledWith("proj_existing");
    expect(startPreviewSession).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({
        appProjectId: "proj_existing",
        preparedEnvLocalContents: expect.stringContaining("EXISTING_SECRET=stored-value"),
      }),
    );
    expect(JSON.stringify(createDraftVersion.mock.calls[0]?.[2])).not.toContain("stored-value");
    expect(JSON.stringify(persistImportedRepoInitialization.mock.calls)).not.toContain(
      "stored-value",
    );
    expect(JSON.stringify(saveProjectData.mock.calls)).not.toContain("stored-value");
  });

  it("rejects an asset-only archive before reserving credits or writing project state", async () => {
    const zip = new JSZip();
    zip.file("repo-root/public/logo.png", Buffer.from([1, 2, 3]));
    zip.file("repo-root/public/mark.svg", "<svg />");
    const buffer = await zip.generateAsync({ type: "nodebuffer" });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "zip_invalid", step: "extract" });
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
    expect(createChat).not.toHaveBeenCalled();
  });

  it("rejects a README-only archive before reserving credits", async () => {
    const zip = new JSZip();
    zip.file("repo-root/README.md", "# Dokumentation");
    const buffer = await zip.generateAsync({ type: "nodebuffer" });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "zip_invalid", step: "extract" });
    expect(prepareCredits).not.toHaveBeenCalled();
  });

  it("uses usable HTML as current_code even when an asset appears first", async () => {
    const zip = new JSZip();
    zip.file("repo-root/public/logo.png", Buffer.from([1, 2, 3]));
    zip.file("repo-root/index.html", "<main>Hej</main>");
    const buffer = await zip.generateAsync({ type: "nodebuffer" });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
      }),
    );

    expect(response.status).toBe(200);
    expect(saveProjectData).toHaveBeenCalledWith(
      expect.objectContaining({ current_code: "<main>Hej</main>" }),
    );
  });

  it("accounts for runtime-injected files before credits while accepting the exact boundary", async () => {
    const makeZip = async (fileCount: number) => {
      const zip = new JSZip();
      for (let index = 0; index < fileCount; index += 1) {
        zip.file(`repo-root/src/file-${index}.ts`, `export const value${index} = ${index};`);
      }
      return zip.generateAsync({ type: "nodebuffer" });
    };

    const over = await makeZip(499);
    const rejected = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: over.toString("base64") } }),
      }),
    );
    expect(rejected.status).toBe(413);
    expect(await rejected.json()).toMatchObject({ code: "zip_too_large", step: "extract" });
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();

    const boundary = await makeZip(498);
    const accepted = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: boundary.toString("base64") } }),
      }),
    );
    expect(accepted.status).toBe(200);
    expect(prepareCredits).toHaveBeenCalledOnce();
    expect(createProject).toHaveBeenCalledOnce();
  });

  it("revalidates normalized package.json bytes before reserving credits", async () => {
    const packageShape = {
      dependencies: { "framer-motion": "12.40.0" },
      padding: "",
    };
    const emptyPackage = JSON.stringify(packageShape);
    packageShape.padding = "x".repeat(
      PREVIEW_HOST_FILE_BUDGET.maxFileBytes - Buffer.byteLength(emptyPackage, "utf8"),
    );
    const packageJson = JSON.stringify(packageShape);
    expect(Buffer.byteLength(packageJson, "utf8")).toBe(
      PREVIEW_HOST_FILE_BUDGET.maxFileBytes,
    );

    const zip = new JSZip();
    zip.file("repo-root/index.html", "<main>Hej</main>");
    zip.file("repo-root/package.json", packageJson);
    const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
      }),
    );

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: "zip_too_large", step: "extract" });
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
  });

  it("counts the real injected placeholder and env body at the total-byte boundary", async () => {
    const placeholderFile = {
      name: "app/api/placeholder/route.ts",
      content: PLACEHOLDER_API_ROUTE,
    };
    const envLocalContents = await buildPreviewEnvLocalContents({
      appProjectId: "proj_import",
      includeStoredProjectEnvVars: false,
      generatedEnvLocal: null,
      scopePlaceholdersToFiles: [placeholderFile],
    });
    const injectedBytes =
      Buffer.byteLength(PLACEHOLDER_API_ROUTE, "utf8") +
      Buffer.byteLength(envLocalContents, "utf8");

    const makeBoundaryZip = async (delta: number) => {
      let remaining = PREVIEW_HOST_FILE_BUDGET.maxTotalBytes - injectedBytes + delta;
      const zip = new JSZip();
      let index = 0;
      while (remaining > 0) {
        const bytes = Math.min(remaining, PREVIEW_HOST_FILE_BUDGET.maxFileBytes);
        zip.file(`repo-root/page-${index}.html`, "a".repeat(bytes));
        remaining -= bytes;
        index += 1;
      }
      return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    };

    const boundary = await makeBoundaryZip(0);
    const accepted = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: boundary.toString("base64") } }),
      }),
    );
    expect(accepted.status).toBe(200);
    expect(prepareCredits).toHaveBeenCalledOnce();

    prepareCredits.mockClear();
    createProject.mockClear();
    const over = await makeBoundaryZip(1);
    const rejected = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: over.toString("base64") } }),
      }),
    );
    expect(rejected.status).toBe(413);
    expect(await rejected.json()).toMatchObject({ code: "zip_too_large", step: "extract" });
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(createProject).not.toHaveBeenCalled();
  });

  // A#7 (P1): yarn.lock has no recognised extension in TEXT_EXTENSIONS, so it
  // was silently dropped before the TEXT_BASENAMES fix. Without it the preview
  // host falls back to `npm install` instead of `yarn install --frozen-lockfile`.
  it("preserves yarn.lock from ZIP so the preview host selects yarn install", async () => {
    const zip = new JSZip();
    zip.file(
      "repo-root/src/app/page.tsx",
      "export default function Page() { return <div>Hi</div>; }",
    );
    zip.file("repo-root/package.json", '{ "name": "yarn-repo" }');
    zip.file("repo-root/yarn.lock", "# yarn lockfile v1\n");
    const buffer = await zip.generateAsync({ type: "nodebuffer" });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: { type: "zip", content: buffer.toString("base64") },
          message: "Make this a portfolio",
          lockConfigFiles: true,
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(createDraftVersion).toHaveBeenCalledWith(
      "chat_import",
      "msg_assistant",
      expect.stringContaining('"path":"yarn.lock"'),
      undefined,
      { editKind: "imported_repo", customerFiles: true },
    );
  });

  it("persists imported png/woff2 as canonical binary envelopes for preview", async () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const woff2 = Buffer.concat([Buffer.from("wOF2", "ascii"), Buffer.alloc(16, 3)]);
    const zip = new JSZip();
    zip.file(
      "repo-root/app/page.tsx",
      'export default function Page() { return <img src="/logo.png" alt="" /> }',
    );
    zip.file(
      "repo-root/app/globals.css",
      '@font-face { font-family: Site; src: url("/fonts/site.woff2"); }',
    );
    zip.file("repo-root/public/logo.png", png);
    zip.file("repo-root/public/fonts/site.woff2", woff2);
    const buffer = await zip.generateAsync({ type: "nodebuffer" });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: { type: "zip", content: buffer.toString("base64") },
        }),
      }),
    );

    expect(response.status).toBe(200);
    const persistedFiles = JSON.parse(String(createDraftVersion.mock.calls[0]?.[2])) as Array<{
      path: string;
      language: string;
      content: string;
    }>;
    const logo = persistedFiles.find((file) => file.path === "public/logo.png");
    const font = persistedFiles.find((file) => file.path === "public/fonts/site.woff2");
    expect(logo).toMatchObject({
      language: "binary",
      content: `base64:${png.toString("base64")}`,
    });
    expect(font).toMatchObject({
      language: "binary",
      content: `base64:${woff2.toString("base64")}`,
    });
    expect(startPreviewSession.mock.calls[0]?.[0]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "public/logo.png", language: "binary" }),
        expect.objectContaining({ path: "public/fonts/site.woff2", language: "binary" }),
      ]),
    );
  });

  it("records an explicit failed outcome when imported preview startup fails", async () => {
    const zip = new JSZip();
    zip.file("repo-root/src/app/page.tsx", "export default function Page() { return null }");
    zip.file("repo-root/package.json", '{"scripts":{"dev":"next dev"}}');
    const buffer = await zip.generateAsync({ type: "nodebuffer" });
    startPreviewSession.mockResolvedValueOnce({
      ok: false,
      error: { stage: "preview-start", message: "host unavailable" },
    });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      chatId: "chat_import",
      projectId: "proj_import",
      versionId: "ver_import",
      preview: { status: "failed", retryable: true },
    });
    expect(recordImportedRepoPreviewOutcome).toHaveBeenCalledWith({
      versionId: "ver_import",
      outcome: "failed",
    });
    expect(commitCredits).toHaveBeenCalled();
    expect(createChat).toHaveBeenCalledTimes(1);
  });

  it("records runtime-ready only after the preview host confirms readiness", async () => {
    const zip = new JSZip();
    zip.file("repo-root/src/app/page.tsx", "export default function Page() { return null }");
    zip.file("repo-root/package.json", '{"scripts":{"dev":"next dev"}}');
    const buffer = await zip.generateAsync({ type: "nodebuffer" });
    startPreviewSession.mockResolvedValueOnce({
      ok: true,
      result: {
        previewUrl: "https://example-preview.test/?chatId=chat_import",
        runtimeReady: true,
        filesRevision: "booted_revision",
      },
    });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      preview: { status: "ready", runtimeReady: true },
    });
    expect(recordImportedRepoPreviewOutcome).toHaveBeenCalledWith({
      versionId: "ver_import",
      filesRevision: "booted_revision",
      outcome: "runtime-ready",
    });
  });

  it("records failure when preview startup returns no usable URL", async () => {
    const zip = new JSZip();
    zip.file("repo-root/src/app/page.tsx", "export default function Page() { return null }");
    zip.file("repo-root/package.json", '{"scripts":{"dev":"next dev"}}');
    const buffer = await zip.generateAsync({ type: "nodebuffer" });
    startPreviewSession.mockResolvedValueOnce({
      ok: true,
      result: { previewUrl: "   ", runtimeReady: false, filesRevision: "revision_import" },
    });

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      preview: { status: "failed", retryable: true },
    });
    expect(recordImportedRepoPreviewOutcome).toHaveBeenCalledWith({
      versionId: "ver_import",
      outcome: "failed",
    });
    expect(commitCredits).toHaveBeenCalled();
  });

  it("rejects a ZIP URL that points at a private/metadata host", async () => {
    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: { type: "zip", url: "http://169.254.169.254/latest/meta-data" },
        }),
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "ZIP-adressen är inte tillåten.",
      code: "zip_url_blocked",
    });
    expect(safeFetch).not.toHaveBeenCalled();
    expect(createChat).not.toHaveBeenCalled();
  });

  it.each([
    [401, "Nedladdningen av arkivet nekades.", "zip_unauthorized"],
    [403, "Nedladdningen av arkivet är förbjuden.", "zip_forbidden"],
    [404, "Arkivet hittades inte.", "zip_not_found"],
    [429, "Nedladdningen begränsas just nu. Försök igen om en stund.", "zip_rate_limited"],
  ] as const)(
    "propagates upstream ZIP HTTP %s without calling it SSRF",
    async (status, error, code) => {
      safeFetch.mockResolvedValueOnce(new Response("rate limit or token problem", { status }));

      const response = await POST(
        new Request("https://example.com/api/engine/chats/init", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source: { type: "zip", url: "https://example.com/repo.zip" },
          }),
        }),
      );

      const body = await response.json();
      expect(response.status).toBe(status);
      expect(body).toMatchObject({ error, code, step: "download" });
      expect(JSON.stringify(body).toLowerCase()).not.toContain("bearer");
      expect(createChat).not.toHaveBeenCalled();
      expect(safeFetch).toHaveBeenCalledWith(
        "https://example.com/repo.zip",
        expect.objectContaining({ maxBodyBytes: 50 * 1024 * 1024 }),
      );
    },
  );

  it("imports a public GitHub repo root using a verified commit SHA", async () => {
    const zip = new JSZip();
    zip.file(
      "repo-root/src/app/page.tsx",
      "export default function Page() { return <div>Hej</div>; }",
    );
    zip.file("repo-root/package.json", '{ "name": "demo" }');
    const buffer = await zip.generateAsync({ type: "nodebuffer" });

    safeFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ private: false, default_branch: "main" }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ sha: "abc1234def" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(buffer), { status: 200 }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: { type: "github", url: "https://github.com/acme/site.git" },
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      projectId: "proj_import",
      chatId: "chat_import",
      source: "github",
    });
    expect(safeFetch.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({
          "User-Agent": expect.stringContaining("Sajtmaskin-Import"),
        }),
      }),
    );
    expect(safeFetch.mock.calls[2]?.[0]).toBe(
      "https://github.com/acme/site/archive/abc1234def.zip",
    );
    expect(createProject).toHaveBeenCalled();
    // G6: a GitHub import is the customer's code too.
    expect(createDraftVersion).toHaveBeenCalledWith(
      "chat_import", expect.any(String), expect.any(String), undefined,
      { editKind: "imported_repo", customerFiles: true },
    );
  });

  it("uses the authenticated zipball for a private repo", async () => {
    const zip = new JSZip();
    zip.file("repo-root/src/app/page.tsx", "export default function Page() { return null }");
    const buffer = await zip.generateAsync({ type: "nodebuffer" });
    getCurrentUser.mockResolvedValueOnce({
      id: "user_import",
      email: "importer@example.com",
      diamonds: 0,
      free_generation_available: true,
      github_token: "user-token",
    });
    safeFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ private: true, default_branch: "main" }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ sha: "fff111" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(buffer), { status: 200 }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: { type: "github", url: "https://github.com/acme/private-site" },
        }),
      }),
    );

    expect(response.status).toBe(200);
    const zipCall = safeFetch.mock.calls[2];
    expect(zipCall?.[0]).toBe("https://api.github.com/repos/acme/private-site/zipball/fff111");
    expect(zipCall?.[1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer user-token",
          "User-Agent": expect.stringContaining("Sajtmaskin-Import"),
        }),
      }),
    );
  });

  it("rejects a long /tree/a/b/c/... GitHub URL before any GitHub request", async () => {
    const segments = Array.from(
      { length: MAX_GITHUB_TREE_SEGMENTS + 1 },
      (_, index) => `s${index}`,
    );
    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: {
            type: "github",
            url: `https://github.com/acme/site/tree/${segments.join("/")}`,
          },
        }),
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "github_url_invalid",
      step: "parse",
    });
    expect(safeFetch).not.toHaveBeenCalled();
    expect(createChat).not.toHaveBeenCalled();
  });

  it("imports a public GitHub repo after a stale saved token fails metadata auth", async () => {
    const zip = new JSZip();
    zip.file(
      "repo-root/src/app/page.tsx",
      "export default function Page() { return <div>Hej</div>; }",
    );
    zip.file("repo-root/package.json", '{ "name": "demo" }');
    const buffer = await zip.generateAsync({ type: "nodebuffer" });
    getCurrentUser.mockResolvedValueOnce({
      id: "user_import",
      email: "importer@example.com",
      diamonds: 0,
      free_generation_available: true,
      github_token: "stale-token",
    });
    safeFetch
      .mockResolvedValueOnce(new Response("bad credentials", { status: 401 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ private: false, default_branch: "main" }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ sha: "abc1234def" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(buffer), { status: 200 }));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: { type: "github", url: "https://github.com/acme/site" },
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      projectId: "proj_import",
      chatId: "chat_import",
    });
    expect(safeFetch.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer stale-token" }),
      }),
    );
    expect(safeFetch.mock.calls[3]?.[0]).toBe(
      "https://github.com/acme/site/archive/abc1234def.zip",
    );
    expect(safeFetch.mock.calls[3]?.[1]).toEqual(
      expect.objectContaining({
        headers: expect.not.objectContaining({ Authorization: expect.anything() }),
      }),
    );
  });

  it("returns the saved import when startPreviewSession throws", async () => {
    const zip = new JSZip();
    zip.file("repo-root/src/app/page.tsx", "export default function Page() { return null }");
    zip.file("repo-root/package.json", '{"scripts":{"dev":"next dev"}}');
    const buffer = await zip.generateAsync({ type: "nodebuffer" });
    startPreviewSession.mockRejectedValueOnce(new Error("preview host exploded"));

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      chatId: "chat_import",
      projectId: "proj_import",
      versionId: "ver_import",
      previewUrl: null,
      preview: { status: "failed", retryable: true },
    });
    expect(commitCredits).toHaveBeenCalled();
    expect(createChat).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "recordImportedRepoPreviewOutcome",
      () =>
        recordImportedRepoPreviewOutcome.mockRejectedValueOnce(new Error("outcome write failed")),
    ],
    [
      "updateVersionPreviewUrl",
      () => updateVersionPreviewUrl.mockRejectedValueOnce(new Error("preview url write failed")),
    ],
    [
      "saveProjectData",
      () => {
        saveProjectData.mockResolvedValueOnce(undefined);
        saveProjectData.mockRejectedValueOnce(new Error("preview project save failed"));
      },
    ],
  ] as const)("returns the saved import when %s throws after persist", async (_name, arrange) => {
    const zip = new JSZip();
    zip.file("repo-root/src/app/page.tsx", "export default function Page() { return null }");
    zip.file("repo-root/package.json", '{"scripts":{"dev":"next dev"}}');
    const buffer = await zip.generateAsync({ type: "nodebuffer" });
    arrange();

    const response = await POST(
      new Request("https://example.com/api/engine/chats/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: { type: "zip", content: buffer.toString("base64") } }),
      }),
    );

    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json).toMatchObject({
      success: true,
      chatId: "chat_import",
      projectId: "proj_import",
      versionId: "ver_import",
      previewUrl: null,
      preview: { status: "failed", retryable: true },
    });
    expect(json.previewUrl).toBeNull();
    expect(commitCredits).toHaveBeenCalled();
  });
});
