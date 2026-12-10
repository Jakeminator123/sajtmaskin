import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { admin, list, get, redirect } = vi.hoisted(() => ({
  admin: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));
vi.mock("@/lib/auth/admin", () => ({ getAdminUserForPage: admin }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/db/services/admin-build-foundation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/services/admin-build-foundation")>()),
  listBuildFoundations: list,
  getBuildFoundation: get,
}));
vi.mock("@/lib/db/client", () => ({ db: {} }));

const { default: BuildFoundationPage } = await import("./page");

const stored = {
  chatId: "chat_abcd",
  chatCreatedAt: "2026-12-09T18:00:00.000Z",
  projectName: "Bageriet AB",
  kostnadsfri: true,
  telemetry: null,
  firstPromptLog: null,
  snapshotModelTier: null,
  routePlan: null,
  pagePaths: null,
};

async function render(params: Record<string, string> = {}) {
  const element = await BuildFoundationPage({ searchParams: Promise.resolve(params) });
  return element ? renderToStaticMarkup(element) : "";
}

describe("/admin/grundval", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    admin.mockResolvedValue({ ok: true, user: { id: "admin", email: "admin@example.test" } });
    list.mockResolvedValue({ rows: [stored], hasMore: true });
    get.mockResolvedValue(stored);
  });

  it("requires admin and never reads builds for anyone else", async () => {
    admin.mockResolvedValue({ ok: false, reason: "denied" });
    await expect(render()).rejects.toThrow("NEXT_REDIRECT /");
    admin.mockResolvedValue({ ok: false, reason: "unavailable", message: "db down" });
    expect(await render()).toBe("");
    expect(list).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it("lists the latest builds with «saknas» for what was not stored", async () => {
    const html = await render({ sida: "2" });
    expect(list).toHaveBeenCalledWith(2);
    expect(html).toContain("Bageriet AB");
    expect(html).toContain("Kostnadsfri");
    expect(html).toContain("saknas");
    expect(html).toContain('href="/admin/grundval?sida=3"');
    expect(html).toContain('href="/admin/grundval?sida=1"');
  });

  it("shows the build's environment, commit and the campaign brief's outcome", async () => {
    const telemetry = {
      createdAt: "2026-12-10T18:04:00.000Z", scaffoldId: "landing-page", variantId: null, buildIntent: "website",
      buildSpec: null, selectedDossierIds: null, interpretationFallback: null,
      deployment: { env: "preview", commit: "c335dd252" },
    };
    const missingBrief = { applied: false, missing: "timeout", durationMs: 150_000, limitMs: 150_000 };
    get.mockResolvedValueOnce({ ...stored, telemetry, campaignBrief: missingBrief });
    const html = await render({ chat: "chat_abcd" });
    expect(html).toContain("Miljö · commit");
    expect(html).toContain("preview · c335dd252");
    expect(html).toContain("Brief uteblev: tidsgränsen (efter 150 s, gräns 150 s)");

    get.mockResolvedValueOnce({ ...stored, kostnadsfri: false, telemetry, campaignBrief: missingBrief });
    expect(await render({ chat: "chat_abcd" })).not.toContain("Brief");
  });

  it("looks up one build by chat id and rejects malformed ids without a query", async () => {
    await render({ chat: " chat_abcd " });
    expect(get).toHaveBeenCalledWith("chat_abcd");
    const html = await render({ chat: "x'; drop" });
    expect(html).toContain("Ogiltigt chatt-id.");
    expect(get).toHaveBeenCalledTimes(1);
  });
});
