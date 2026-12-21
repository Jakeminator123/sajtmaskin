import { beforeEach, describe, expect, it, vi } from "vitest";
import JSZip from "jszip";

const getEngineVersionForChatByIdForRequest = vi.hoisted(() => vi.fn());
const getVersionFiles = vi.hoisted(() => vi.fn());
const buildExportableProject = vi.hoisted(() => vi.fn());
const put = vi.hoisted(() => vi.fn());
const getCurrentUser = vi.hoisted(() => vi.fn(async () => null as unknown));

vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));

// F-12: the route must never upload anything; the mock proves it.
vi.mock("@vercel/blob", () => ({ put }));

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));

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

// NOTE: `sanitizeEnvSecretsForPublicExport` and `stripGeneratedEnvLocalForZip`
// run REAL so we verify their composition order on the shareable export.

const { GET } = await import("./route");

const params = { params: Promise.resolve({ chatId: "chat-1", versionId: "ver-1" }) };
const exportUrl = "http://localhost/api/engine/chats/chat-1/versions/ver-1/export";

describe("GET version export zip without secrets (F-12)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCurrentUser.mockResolvedValue(null);
  });

  // Ägarbeslut 2026-12-08: kampanjkontot registreras innan koden lämnar Sajtmaskin.
  it("nekar ett kampanjkonto innan något byggs", async () => {
    getCurrentUser.mockResolvedValue({ id: "user_campaign", provider: "kostnadsfri" });
    const res = await GET(new Request(exportUrl), params);

    expect(res.status).toBe(403);
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("answers 404 to a caller who does not own the version, before reading files", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue(null);
    const res = await GET(new Request(exportUrl), params);
    expect(res.status).toBe(404);
    expect(getVersionFiles).not.toHaveBeenCalled();
  });

  it("refuses a format it cannot produce instead of ignoring it", async () => {
    const res = await GET(new Request(`${exportUrl}?format=tar`), params);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Bara zip stöds." });
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
  });

  it("returns the owner the sanitized zip directly and uploads nothing publicly", async () => {
    getEngineVersionForChatByIdForRequest.mockResolvedValue({ version: { id: "ver-abcdef123456" } });
    getVersionFiles.mockResolvedValue([
      { path: "app/page.tsx", content: "export default function Page(){ return null; }" },
    ]);
    buildExportableProject.mockResolvedValue([
      { path: "package.json", content: "{}", language: "json" },
      { path: ".gitignore", content: "node_modules\n.env*\n!.env.example\n", language: "text" },
      { path: "env.example", content: "STRIPE_SECRET_KEY=sk_live_real\n", language: "text" },
      { path: ".env.local", content: "STRIPE_SECRET_KEY=sk_live_real\n", language: "text" },
      { path: "public/fonts/site.woff2", content: "base64:iVBORwD/", language: "binary" },
      { path: "public/binary.txt", content: "base64:iVBORwD/", language: "binary" },
      { path: "README.md", content: "base64:YWJj", language: "text" },
    ]);

    const res = await GET(new Request(`${exportUrl}?format=zip`), params);

    expect(res.status).toBe(200);
    expect(put).not.toHaveBeenCalled();
    expect(res.headers.get("Content-Type")).toBe("application/zip");
    expect(res.headers.get("Content-Disposition")).toBe(
      'attachment; filename="version-ver-abcd-utan-hemligheter.zip"',
    );
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");

    const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
    const names = Object.keys(zip.files);
    expect(names).toContain(".gitignore");
    expect(names).toContain("env.example");
    expect(names).not.toContain(".env.local");
    expect(await zip.file("public/fonts/site.woff2")!.async("nodebuffer")).toEqual(Buffer.from([137, 80, 78, 71, 0, 255]));
    expect(await zip.file("README.md")!.async("string")).toBe("base64:YWJj");

    // sanitize ran (the real secret value is redacted) BEFORE strip removed
    // `.env.local` — proving the boundary composition order.
    const envExample = await zip.file("env.example")!.async("string");
    expect(envExample).toContain("STRIPE_SECRET_KEY=");
    expect(envExample).not.toContain("sk_live_real");
  });

  it("does not expose unexpected internal errors", async () => {
    getEngineVersionForChatByIdForRequest.mockRejectedValue(
      new Error("postgres://user:secret@private-db/internal"),
    );

    const res = await GET(new Request(exportUrl), params);

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to export version" });
  });
});
