import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireAdminAccess = vi.hoisted(() => vi.fn());
const getAdminPurchaseStats = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess }));
vi.mock("@/lib/db/services/admin-purchases", () => ({ getAdminPurchaseStats }));

const { GET } = await import("./route");

const request = () => new NextRequest("http://localhost/api/admin/purchases");

describe("H26: GET /api/admin/purchases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([401, 403])("answers with the admin guard's %i and never reads purchases", async (status) => {
    requireAdminAccess.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ success: false, error: "nope" }, { status }),
    });

    const res = await GET(request());

    expect(res.status).toBe(status);
    expect(getAdminPurchaseStats).not.toHaveBeenCalled();
    expect(JSON.stringify(await res.json())).not.toContain("stats");
  });

  it("returns the purchases to an admin without caching", async () => {
    requireAdminAccess.mockResolvedValue({ ok: true, user: { id: "admin_1" } });
    getAdminPurchaseStats.mockResolvedValue({ generatedAt: "2026-12-07T12:00:00.000Z" });

    const res = await GET(request());

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      success: true,
      stats: { generatedAt: "2026-12-07T12:00:00.000Z" },
    });
  });

  it("logs only the error name, never the message", async () => {
    requireAdminAccess.mockResolvedValue({ ok: true, user: { id: "admin_1" } });
    getAdminPurchaseStats.mockRejectedValue(new Error("kund@example.test postgres://user:secret@db"));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const res = await GET(request());
      const body = JSON.stringify(await res.json());

      expect(res.status).toBe(500);
      expect(body).not.toContain("secret");
      expect(body).not.toContain("@");
      expect(JSON.stringify(error.mock.calls)).not.toContain("@");
    } finally {
      error.mockRestore();
    }
  });
});
