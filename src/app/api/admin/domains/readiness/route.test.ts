import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireAdminAccess = vi.hoisted(() => vi.fn());
const resolveDomainPurchaseReadiness = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess }));
vi.mock("@/lib/domains/purchase-readiness", () => ({ resolveDomainPurchaseReadiness }));

const { GET } = await import("./route");
const url = "http://localhost/api/admin/domains/readiness";

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminAccess.mockResolvedValue({ ok: true, user: { id: "admin_1" } });
  resolveDomainPurchaseReadiness.mockResolvedValue({
    checks: [],
    stages: { search: true, purchase: false, connect: false },
    loopiaMethods: { search: [], purchase: [], connect: [] },
  });
});

describe("admin domain readiness route", () => {
  it("refuses anyone who is not an admin before reading any state", async () => {
    requireAdminAccess.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ success: false }, { status: 403 }),
    });
    expect((await GET(new NextRequest(url + "?probe=1"))).status).toBe(403);
    expect(resolveDomainPurchaseReadiness).not.toHaveBeenCalled();
  });

  it("asks Loopia only when the admin requests the probe", async () => {
    const plain = await GET(new NextRequest(url));
    expect(await plain.json()).toMatchObject({ success: true, stages: { search: true, purchase: false } });
    expect(resolveDomainPurchaseReadiness).toHaveBeenLastCalledWith({ probe: false });
    await GET(new NextRequest(url + "?probe=1"));
    expect(resolveDomainPurchaseReadiness).toHaveBeenLastCalledWith({ probe: true });
  });

  it("answers with a plain error when the state cannot be read", async () => {
    resolveDomainPurchaseReadiness.mockRejectedValue(new Error("boom"));
    const response = await GET(new NextRequest(url));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ success: false, error: "Kunde inte läsa läget för domänköp." });
  });
});
