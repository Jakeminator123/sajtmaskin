import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requireAdminAccess = vi.hoisted(() => vi.fn());
const getGenerationBillingAdminData = vi.hoisted(() => vi.fn());
const updateGenerationBillingSettings = vi.hoisted(() => vi.fn());
const reconcilePendingGenerationBillings = vi.hoisted(() => vi.fn());
const reopenAccountBuildBlocks = vi.hoisted(() => vi.fn());
const fetchOpenAiOrganizationCosts = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess }));
vi.mock("@/lib/db/services/generation-billing", () => ({
  getGenerationBillingAdminData,
  reconcilePendingGenerationBillings,
  reopenAccountBuildBlocks,
  updateGenerationBillingSettings,
}));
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
    reopenAccountBuildBlocks.mockResolvedValue({ released: 3, versionRepairCapsReleased: 0, unbilledOrdersReleased: 0 });
    const response = await reopen({ action: "reopen_quality_gate_block", userId: " user_1 " });
    expect(response.status).toBe(200);
    expect(reopenAccountBuildBlocks).toHaveBeenCalledExactlyOnceWith({ userId: "user_1", actorId: "admin_1" });
    expect(reconcilePendingGenerationBillings).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({ success: true, reopened: { released: 3 } });
  });

  // Both blocks reopen in one transaction (fynd 7 on #2237): `reopenAccountBuildBlocks`.
  it("F07 step 5: the same action reopens the cap on orders without a version, and says how many it released", async () => {
    reopenAccountBuildBlocks.mockResolvedValue({ released: 0, versionRepairCapsReleased: 0, unbilledOrdersReleased: 5 });
    const response = await reopen({ action: "reopen_quality_gate_block", userId: "user_1" });
    expect(response.status).toBe(200);
    expect(reopenAccountBuildBlocks).toHaveBeenCalledExactlyOnceWith({ userId: "user_1", actorId: "admin_1" });
    await expect(response.json()).resolves.toEqual({
      success: true,
      reopened: { released: 0, versionRepairCapsReleased: 0, unbilledOrdersReleased: 5 },
    });
  });

  // SM-206: a reopening that only lifted a version's repair cap says so, in
  // the answer and in the log line.
  it("SM-206: says how many version repair caps it lifted when the block released none", async () => {
    reopenAccountBuildBlocks.mockResolvedValue({ released: 0, versionRepairCapsReleased: 2, unbilledOrdersReleased: 0 });
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const response = await reopen({ action: "reopen_quality_gate_block", userId: "user_1" });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      reopened: { released: 0, versionRepairCapsReleased: 2, unbilledOrdersReleased: 0 },
    });
    expect(info).toHaveBeenCalledWith(
      "[API/admin/generation-billing] Quality-gate build block reopened",
      expect.objectContaining({ released: 0, versionRepairCapsReleased: 2 }),
    );
    info.mockRestore();
  });

  it("answers 500 when the blocks cannot be reopened", async () => {
    reopenAccountBuildBlocks.mockRejectedValue(new Error("db blink"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await reopen({ action: "reopen_quality_gate_block", userId: "user_1" });
    expect(response.status).toBe(500);
    errors.mockRestore();
  });

  it("refuses a reopening without an account", async () => {
    const response = await reopen({ action: "reopen_quality_gate_block" });
    expect(response.status).toBe(400);
    expect(reopenAccountBuildBlocks).not.toHaveBeenCalled();
  });

  it("never reopens for a caller who is not admin", async () => {
    requireAdminAccess.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    const response = await reopen({ action: "reopen_quality_gate_block", userId: "user_1" });
    expect(response.status).toBe(403);
    expect(reopenAccountBuildBlocks).not.toHaveBeenCalled();
  });
});
