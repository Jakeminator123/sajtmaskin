import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireAdminAccess = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess }));

const { GET } = await import("./route");

const request = () => new NextRequest("http://localhost/api/admin/ai-service-tiers");

describe("GET /api/admin/ai-service-tiers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("answers with the admin guard's refusal", async () => {
    requireAdminAccess.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ success: false, error: "Forbidden" }, { status: 403 }),
    });

    expect((await GET(request())).status).toBe(403);
  });

  it("returns the tier per workload to an admin without caching", async () => {
    requireAdminAccess.mockResolvedValue({ ok: true, user: { id: "admin_1" } });

    const res = await GET(request());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(body.success).toBe(true);
    expect(body.overview.rows.length).toBeGreaterThan(10);
    expect(body.overview.rows.find((row: { id: string }) => row.id === "live_review")).toMatchObject({
      model: "gpt-6.2-astra",
    });
  });
});
