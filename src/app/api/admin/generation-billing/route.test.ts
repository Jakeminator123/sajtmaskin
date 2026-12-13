import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requireAdminAccess = vi.hoisted(() => vi.fn());
const getGenerationBillingAdminData = vi.hoisted(() => vi.fn());
const updateGenerationBillingSettings = vi.hoisted(() => vi.fn());
const reconcilePendingGenerationBillings = vi.hoisted(() => vi.fn());
const reopenQualityGateBuildBlock = vi.hoisted(() => vi.fn());
const reopenUnbilledOrderBuildBlock = vi.hoisted(() => vi.fn());
const fetchOpenAiOrganizationCosts = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess }));
vi.mock("@/lib/db/services/generation-billing", () => ({
  getGenerationBillingAdminData,
  reconcilePendingGenerationBillings,
  reopenQualityGateBuildBlock,
  updateGenerationBillingSettings,
}));
vi.mock("@/lib/db/services/unbilled-order-block", () => ({ reopenUnbilledOrderBuildBlock }));
vi.mock("@/lib/openai/organization-costs", () => ({ fetchOpenAiOrganizationCosts }));

const { GET, PATCH, POST } = await import("./route");

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminAccess.mockResolvedValue({ ok: true, user: { id: "admin_1" } });
  fetchOpenAiOrganizationCosts.mockResolvedValue({ status: "ok", totalCostMicroUsd: 12 });
  reconcilePendingGenerationBillings.mockResolvedValue({ attempted: 2, settled: 2, failed: 0 });
});

describe("admin generation billing route", () => {
  it("returns the requested period", async () => {
    getGenerationBillingAdminData.mockResolvedValue({ days: 90, generations: [] });
    const response = await GET(
      new NextRequest("http://localhost/api/admin/generation-billing?days=90"),
    );
    expect(response.status).toBe(200);
    expect(getGenerationBillingAdminData).toHaveBeenCalledWith(90, 200, expect.any(Date));
    expect(fetchOpenAiOrganizationCosts).toHaveBeenCalledWith({
      days: 90,
      now: expect.any(Date),
    });
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      openAiReconciliation: { status: "ok", totalCostMicroUsd: 12 },
    });
  });

  it("passes through billed amount and negative free-generation margin", async () => {
    getGenerationBillingAdminData.mockResolvedValue({
      days: 30,
      generations: [],
      users: [
        {
          userId: "user_1",
          name: "Ada",
          email: "ada@example.com",
          generations: 1,
          providerCostOre: 300,
          billableOre: 0,
          marginOre: -300,
          creditsCharged: 0,
          freeGenerations: 1,
        },
      ],
    });
    const response = await GET(new NextRequest("http://localhost/api/admin/generation-billing"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      users: [
        {
          billableOre: 0,
          marginOre: -300,
          providerCostOre: 300,
        },
      ],
    });
  });

  it("persists validated settings with the admin actor", async () => {
    updateGenerationBillingSettings.mockResolvedValue({ markupMultiplier: 2.8 });
    const response = await PATCH(
      new NextRequest("http://localhost/api/admin/generation-billing", {
        method: "PATCH",
        body: JSON.stringify({ markupMultiplier: 2.8, usdToSek: 10.5, sekPerCredit: 3 }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(response.status).toBe(200);
    expect(updateGenerationBillingSettings).toHaveBeenCalledWith({
      markupMultiplier: 2.8,
      usdToSek: 10.5,
      sekPerCredit: 3,
      updatedBy: "admin_1",
    });
  });

  it("rejects invalid numeric input", async () => {
    const response = await PATCH(
      new NextRequest("http://localhost/api/admin/generation-billing", {
        method: "PATCH",
        body: JSON.stringify({ markupMultiplier: "nej", usdToSek: 10.5, sekPerCredit: 3 }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(response.status).toBe(400);
    expect(updateGenerationBillingSettings).not.toHaveBeenCalled();
  });

  it.each([null, []])("rejects invalid settings payload: %j", async (body) => {
    const response = await PATCH(
      new NextRequest("http://localhost/api/admin/generation-billing", {
        method: "PATCH",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
      }),
    );

    expect(response.status).toBe(400);
    expect(updateGenerationBillingSettings).not.toHaveBeenCalled();
  });

  it("runs explicit idempotent reconciliation", async () => {
    const response = await POST(
      new NextRequest("http://localhost/api/admin/generation-billing", { method: "POST" }),
    );
    expect(response.status).toBe(200);
    expect(reconcilePendingGenerationBillings).toHaveBeenCalledOnce();
    await expect(response.json()).resolves.toMatchObject({
      reconciliation: { attempted: 2, settled: 2, failed: 0 },
    });
  });

  // D04, point B: the admin reopening of an account's build block.
  const reopen = (body: unknown) =>
    POST(
      new NextRequest("http://localhost/api/admin/generation-billing", {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
      }),
    );

  it("reopens an account's quality-gate build block with the admin as actor, and reconciles nothing", async () => {
    reopenQualityGateBuildBlock.mockResolvedValue({ released: 3 });
    reopenUnbilledOrderBuildBlock.mockResolvedValue({ released: 0 });
    const response = await reopen({ action: "reopen_quality_gate_block", userId: " user_1 " });
    expect(response.status).toBe(200);
    expect(reopenQualityGateBuildBlock).toHaveBeenCalledExactlyOnceWith({ userId: "user_1", actorId: "admin_1" });
    expect(reconcilePendingGenerationBillings).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({ success: true, reopened: { released: 3 } });
  });

  it("F07 step 5: the same action reopens the cap on orders without a version, and says how many it released", async () => {
    reopenQualityGateBuildBlock.mockResolvedValue({ released: 0 });
    reopenUnbilledOrderBuildBlock.mockResolvedValue({ released: 5 });
    const response = await reopen({ action: "reopen_quality_gate_block", userId: "user_1" });
    expect(response.status).toBe(200);
    expect(reopenUnbilledOrderBuildBlock).toHaveBeenCalledExactlyOnceWith({ userId: "user_1", actorId: "admin_1" });
    await expect(response.json()).resolves.toEqual({ success: true, reopened: { released: 0, unbilledOrdersReleased: 5 } });
  });

  it("answers 500 when the cap cannot be reopened", async () => {
    reopenQualityGateBuildBlock.mockResolvedValue({ released: 0 });
    reopenUnbilledOrderBuildBlock.mockRejectedValue(new Error("db blink"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await reopen({ action: "reopen_quality_gate_block", userId: "user_1" });
    expect(response.status).toBe(500);
    errors.mockRestore();
  });

  it("refuses a reopening without an account", async () => {
    const response = await reopen({ action: "reopen_quality_gate_block" });
    expect(response.status).toBe(400);
    expect(reopenQualityGateBuildBlock).not.toHaveBeenCalled();
    expect(reopenUnbilledOrderBuildBlock).not.toHaveBeenCalled();
  });

  it("never reopens for a caller who is not admin", async () => {
    requireAdminAccess.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    const response = await reopen({ action: "reopen_quality_gate_block", userId: "user_1" });
    expect(response.status).toBe(403);
    expect(reopenQualityGateBuildBlock).not.toHaveBeenCalled();
    expect(reopenUnbilledOrderBuildBlock).not.toHaveBeenCalled();
  });
});
