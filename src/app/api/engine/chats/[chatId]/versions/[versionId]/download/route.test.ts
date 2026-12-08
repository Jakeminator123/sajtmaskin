import { beforeEach, describe, expect, it, vi } from "vitest";
import JSZip from "jszip";

const getEngineVersionForChatByIdForRequest = vi.hoisted(() => vi.fn());
const getVersionFiles = vi.hoisted(() => vi.fn());
const buildExportableProject = vi.hoisted(() => vi.fn());
const trackSiteDownload = vi.hoisted(() => vi.fn());
const getCurrentUser = vi.hoisted(() => vi.fn(async () => null as unknown));

vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));

vi.mock("@/lib/analytics/track-site-download", () => ({ trackSiteDownload }));

vi.mock("@/lib/tenant", () => ({
  getEngineVersionForChatByIdForRequest,
}));

vi.mock("@/lib/gen/version-manager", () => ({
  getVersionFiles,
}));

vi.mock("@/lib/gen/export/build-exportable-project", () => ({
  buildExportableProject,
  chatUsesVerbatimRepo: vi.fn().mockResolvedValue(false),
}));

// NOTE: `stripGeneratedEnvLocalForZip` is intentionally NOT mocked — we exercise
// the real strip at the download boundary.

const { GET } = await import("./route");

describe("GET owner version download zip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCurrentUser.mockResolvedValue(null);
  });

  // Ägarbeslut 2026-12-08: kampanjkontot registreras innan koden lämnar Sajtmaskin.
  it.each(["kostnadsfri", "kostnadsfri_claimed"])(
    "nekar ett kampanjkonto (%s) innan versionen läses",
    async (provider) => {
      getCurrentUser.mockResolvedValue({ id: "user_campaign", provider });
      const res = await GET(new Request("https://sajtmaskin.se/x"), {
        params: Promise.resolve({ chatId: "chat_1", versionId: "ver_1" }),
      });

      expect(res.status).toBe(403);
      await expect(res.json()).resolves.toMatchObject({ code: "campaign_account_unclaimed" });
      expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
      expect(trackSiteDownload).not.toHaveBeenCalled();
    },
  );

  it("ships a clean ZIP with .gitignore + env.example but never the placeholder .env.local", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({ version: { id: "ver-abcdef123456" } });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){ return null; }" },
    ]);
    // Mirror what the shared builder produces: scaffold injects `.gitignore` +
    // the verify-lane placeholder `.env.local`; the version carries `env.example`.
    buildExportableProject.mockResolvedValue([
      { path: "package.json", content: "{}", language: "json" },
      { path: "app/page.tsx", content: "export default function Page(){ return null; }", language: "tsx" },
      { path: ".gitignore", content: "node_modules\n.env*\n!.env.example\n", language: "text" },
      { path: "env.example", content: "STRIPE_SECRET_KEY=\n", language: "text" },
      { path: ".env.local", content: "STRIPE_SECRET_KEY=sk_live_x\n", language: "text" },
      { path: "public/fonts/site.woff2", content: "base64:iVBORwD/", language: "binary" },
      { path: "public/binary.txt", content: "base64:iVBORwD/", language: "binary" },
      { path: "README.md", content: "base64:YWJj", language: "text" },
    ]);

    const res = await GET(
      new Request("http://localhost/api/engine/chats/chat-1/versions/ver-1/download"),
      { params: Promise.resolve({ chatId: "chat-1", versionId: "ver-1" }) },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/zip");

    const zip = await JSZip.loadAsync(await res.arrayBuffer());
    const names = Object.keys(zip.files);
    expect(names).toContain(".gitignore");
    expect(names).toContain("env.example");
    expect(names).not.toContain(".env.local");
    expect(await zip.file("public/fonts/site.woff2")!.async("nodebuffer")).toEqual(Buffer.from([137, 80, 78, 71, 0, 255]));
    expect(await zip.file("public/binary.txt")!.async("nodebuffer")).toEqual(Buffer.from([137, 80, 78, 71, 0, 255]));
    expect(await zip.file("README.md")!.async("string")).toBe("base64:YWJj");
  });

  it("returns 404 when the version is not scoped to the chat", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue(null);

    const res = await GET(
      new Request("http://localhost/api/engine/chats/chat-1/versions/ver-1/download"),
      { params: Promise.resolve({ chatId: "chat-1", versionId: "ver-1" }) },
    );

    expect(res.status).toBe(404);
    expect(buildExportableProject).not.toHaveBeenCalled();
    expect(trackSiteDownload).not.toHaveBeenCalled();
  });

  it("H17: counts a delivered ZIP as a download for /admin, and only then", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({ version: { id: "ver-abcdef123456" } });
    getVersionFiles.mockResolvedValue([{ path: "app/page.tsx", content: "page" }]);
    buildExportableProject.mockResolvedValue([
      { path: "app/page.tsx", content: "page", language: "tsx" },
    ]);
    const req = new Request("http://localhost/api/engine/chats/chat-1/versions/ver-1/download");

    const res = await GET(req, { params: Promise.resolve({ chatId: "chat-1", versionId: "ver-1" }) });

    expect(res.status).toBe(200);
    expect(trackSiteDownload).toHaveBeenCalledTimes(1);
    expect(trackSiteDownload).toHaveBeenCalledWith(req, "zip");

    trackSiteDownload.mockClear();
    getVersionFiles.mockResolvedValue([]);
    const empty = await GET(req, {
      params: Promise.resolve({ chatId: "chat-1", versionId: "ver-1" }),
    });
    expect(empty.status).toBe(404);
    expect(trackSiteDownload).not.toHaveBeenCalled();
  });

  it("does not expose unexpected internal errors", async () => {
    getEngineVersionForChatByIdForRequest.mockRejectedValue(
      new Error("postgres://user:secret@private-db/internal"),
    );

    const res = await GET(
      new Request("http://localhost/api/engine/chats/chat-1/versions/ver-1/download"),
      { params: Promise.resolve({ chatId: "chat-1", versionId: "ver-1" }) },
    );

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to download version" });
  });
});
