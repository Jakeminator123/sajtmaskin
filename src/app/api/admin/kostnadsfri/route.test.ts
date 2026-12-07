import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requireAdminAccess = vi.hoisted(() => vi.fn());
const listKostnadsfriPages = vi.hoisted(() => vi.fn());
const getKostnadsfriVisitStats = vi.hoisted(() => vi.fn());
const getKostnadsfriGenerationBySlug = vi.hoisted(() => vi.fn());
const getKostnadsfriMailEventStats = vi.hoisted(() => vi.fn());
const getMailboxFeedback = vi.hoisted(() => vi.fn());
const getKostnadsfriQuickBuilderBySlug = vi.hoisted(() => vi.fn());
const getKostnadsfriStepFunnel = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess }));
vi.mock("@/lib/auth/auth", () => ({ hashPassword: vi.fn(), verifyPassword: vi.fn() }));
vi.mock("@/lib/db/services/kostnadsfri-mail-feedback", () => ({ getMailboxFeedback }));
vi.mock("@/lib/db/services/kostnadsfri-quick-builder-stats", () => ({ getKostnadsfriQuickBuilderBySlug }));
vi.mock("@/lib/db/services/kostnadsfri-step-stats", () => ({ getKostnadsfriStepFunnel }));
vi.mock("@/lib/db/services/kostnadsfri", () => ({
  createKostnadsfriPage: vi.fn(),
  getKostnadsfriGenerationBySlug,
  getKostnadsfriMailEventStats,
  getKostnadsfriPageBySlug: vi.fn(),
  getKostnadsfriVisitStats,
  listKostnadsfriPages,
}));

const { GET } = await import("./route");

const row = {
  id: 1, slug: "acme-ab", company_name: "Acme AB", industry: null, website: null, contact_email: null,
  contact_name: null, extra_data: null, status: "active", password_hash: "x",
  created_at: new Date("2026-12-01T10:00:00.000Z"), updated_at: new Date("2026-12-01T10:00:00.000Z"),
  expires_at: null, consumed_at: null, sent_at: null, source: null,
};
const funnel = {
  available: true, complete: true, windowDays: 30, checkedAt: "2026-12-07T10:00:00.000Z",
  groups: [], outsideCohort: null, unlinked: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminAccess.mockResolvedValue({ ok: true, user: { id: "admin_1" } });
  listKostnadsfriPages.mockResolvedValue([row]);
  getKostnadsfriVisitStats.mockResolvedValue({ perSlug: [], recent: [], truncated: false });
  getKostnadsfriGenerationBySlug.mockResolvedValue(new Map());
  getKostnadsfriMailEventStats.mockResolvedValue({ total: 0, accepted: 0, delivered: 0, replied: 0, byVariant: [] });
  getMailboxFeedback.mockResolvedValue(null);
  getKostnadsfriQuickBuilderBySlug.mockResolvedValue(new Map([["acme-ab", null]]));
  getKostnadsfriStepFunnel.mockResolvedValue(funnel);
});

describe("GET /api/admin/kostnadsfri", () => {
  it("passes the step funnel through with the same period, pages and builder facts", async () => {
    const response = await GET(new NextRequest("http://localhost/api/admin/kostnadsfri?days=30"));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.stepFunnel).toEqual(funnel);
    const [input] = getKostnadsfriStepFunnel.mock.calls[0];
    expect(input).toMatchObject({ days: 30, pages: [row], checkedAt: body.analytics.checkedAt });
    expect(input.quickBuilders).toBe(await getKostnadsfriQuickBuilderBySlug.mock.results[0].value);
  });

  it("keeps the rest of the payload unchanged", async () => {
    const body = await (await GET(new NextRequest("http://localhost/api/admin/kostnadsfri"))).json();
    expect(Object.keys(body).sort()).toEqual([
      "analytics", "configured", "days", "generationStatus", "mailStats", "mailboxFeedback", "pages",
      "recent", "registry", "stats", "stepFunnel", "success", "truncated",
    ]);
    expect(body).toMatchObject({
      success: true, days: 90, stats: [], recent: [], truncated: false,
      analytics: { available: true, complete: true, windowDays: 90 },
      mailStats: { available: true, accepted: 0 },
      pages: [{ slug: "acme-ab", quickBuilder: null, generation: { state: "not-started" } }],
    });
  });
});
