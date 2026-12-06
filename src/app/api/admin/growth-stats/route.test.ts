import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireAdminAccess = vi.hoisted(() => vi.fn());
const getAdminGrowthStats = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess }));
vi.mock("@/lib/db/services/admin-growth-stats", () => ({ getAdminGrowthStats }));

const { GET } = await import("./route");

const request = () => new NextRequest("http://localhost/api/admin/growth-stats");

describe("H17: GET /api/admin/growth-stats", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("answers with the admin guard's refusal and never reads the numbers", async () => {
    requireAdminAccess.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 }),
    });

    const res = await GET(request());

    expect(res.status).toBe(403);
    expect(getAdminGrowthStats).not.toHaveBeenCalled();
  });

  it("returns the server-computed counts to an admin without caching", async () => {
    requireAdminAccess.mockResolvedValue({ ok: true, user: { id: "admin_1" } });
    getAdminGrowthStats.mockResolvedValue({ generatedAt: "2026-12-06T12:00:00.000Z" });

    const res = await GET(request());

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      success: true,
      stats: { generatedAt: "2026-12-06T12:00:00.000Z" },
    });
  });

  it("does not leak database errors", async () => {
    requireAdminAccess.mockResolvedValue({ ok: true, user: { id: "admin_1" } });
    getAdminGrowthStats.mockRejectedValue(new Error("postgres://user:secret@db/internal"));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const res = await GET(request());
      const body = await res.json();

      expect(res.status).toBe(500);
      expect(JSON.stringify(body)).not.toContain("secret");
      expect(JSON.stringify(error.mock.calls)).not.toContain("secret");
    } finally {
      error.mockRestore();
    }
  });
});
