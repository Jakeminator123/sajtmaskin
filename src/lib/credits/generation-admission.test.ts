import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prepareCredits = vi.hoisted(() => vi.fn());
const getRedis = vi.hoisted(() => vi.fn());
const getQualityGateBuildBlock = vi.hoisted(() => vi.fn());
const settlePendingQualityGateStops = vi.hoisted(() => vi.fn());
const getUnbilledOrderBuildBlock = vi.hoisted(() => vi.fn());
vi.mock("./server", () => ({ prepareCredits }));
vi.mock("@/lib/data/redis", () => ({ getRedis }));
vi.mock("@/lib/config", () => ({ REDIS_KEY_PREFIX: "test:" }));
vi.mock("@/lib/db/client", () => ({ dbConfigured: true, db: {} }));
// The block's Swedish text is tested with the billing service; here only that
// admission passes it on.
vi.mock("@/lib/db/services/generation-billing", () => ({
  getQualityGateBuildBlock,
  QUALITY_GATE_BUILD_BLOCK_CODE: "quality_gate_build_block",
  qualityGateBuildBlockMessage: (reopensAt: Date) => `Nya byggen kan startas igen ${reopensAt.toISOString()}.`,
  settlePendingQualityGateStops,
}));
vi.mock("@/lib/db/services/unbilled-order-block", () => ({
  getUnbilledOrderBuildBlock,
  UNBILLED_ORDER_BUILD_BLOCK_CODE: "unbilled_order_build_block",
  unbilledOrderBuildBlockMessage: (reopensAt: Date) => `Pausat till ${reopensAt.toISOString()}.`,
}));
// B1 on #2290: the guard's build-start read; its SQL and text have their own tests.
const admitOurCostBuildStart = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/our-cost-guard", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/db/services/our-cost-guard")>(),
  admitOurCostBuildStart,
}));

import { prepareGenerationCredits } from "./generation-admission";
import {
  acquireUserGenerationLock,
  releaseChatGenerationLock,
  resetChatGenerationLocksForTests,
} from "@/lib/gen/stream/generation-lock";
import { runWithGenerationWork } from "@/lib/gen/stream/generation-work";

function eligible() {
  return { ok: true, user: { id: "user-1" }, cost: 10, usingFreeGeneration: true };
}
const request = (signal?: AbortSignal) => new Request("https://example.test", { signal });
const admit = (req = request(), action: "prompt.create" | "prompt.refine" = "prompt.create") =>
  prepareGenerationCredits(req, action, {}, { allowFreeGeneration: true });

beforeEach(() => {
  vi.clearAllMocks();
  getRedis.mockReturnValue(null);
  prepareCredits.mockResolvedValue(eligible());
  getQualityGateBuildBlock.mockResolvedValue({ blocked: false });
  getUnbilledOrderBuildBlock.mockResolvedValue({ blocked: false });
  settlePendingQualityGateStops.mockResolvedValue(0);
  admitOurCostBuildStart.mockResolvedValue(null);
  resetChatGenerationLocksForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetChatGenerationLocksForTests();
});

describe("account generation admission", () => {
  it("admits only one simultaneous create/follow-up for the same account", async () => {
    const results = await Promise.all([admit(), admit(request(), "prompt.refine")]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const denied = results.find((result) => !result.ok);
    expect(denied && !denied.ok && denied.response.status).toBe(409);
    // Both initial reads pass; only the lease holder reaches the fresh read.
    expect(prepareCredits).toHaveBeenCalledTimes(3);
  });

  it("denies entitlement or balance consumed between the initial read and acquisition", async () => {
    prepareCredits.mockResolvedValueOnce(eligible()).mockResolvedValueOnce({
      ok: false, cost: 10, response: new Response(null, { status: 402 }),
    });
    const result = await admit();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(402);
    expect(prepareCredits).toHaveBeenCalledTimes(2);
    expect(await acquireUserGenerationLock("user-1")).toMatchObject({ status: "acquired" });
  });

  it("cleans up admission if the fresh account read throws", async () => {
    prepareCredits.mockResolvedValueOnce(eligible()).mockRejectedValueOnce(new Error("db down"));
    await expect(admit()).rejects.toThrow("db down");
    expect(await acquireUserGenerationLock("user-1")).toMatchObject({ status: "acquired" });
  });

  it("requires durable Redis in production and rejects Redis errors", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const missing = await admit();
    expect(!missing.ok && missing.response.status).toBe(503);
    getRedis.mockReturnValue({ set: vi.fn().mockRejectedValue(new Error("redis down")) });
    const failed = await admit();
    expect(!failed.ok && failed.response.status).toBe(503);
    expect(prepareCredits).toHaveBeenCalledTimes(2); // no second read or admitted work
  });

  it("does not acquire a lease for a denied preliminary credit check", async () => {
    prepareCredits.mockResolvedValueOnce({
      ok: false, cost: 10, response: new Response(null, { status: 401 }),
    });
    expect((await admit()).ok).toBe(false);
    expect(await acquireUserGenerationLock("user-1")).toMatchObject({ status: "acquired" });
  });

  it("releases admission when the request aborts during the fresh read", async () => {
    const controller = new AbortController();
    prepareCredits.mockResolvedValueOnce(eligible()).mockImplementationOnce(async () => {
      controller.abort();
      return eligible();
    });
    const result = await admit(request(controller.signal));
    expect(!result.ok && result.response.status).toBe(499);
    expect(await acquireUserGenerationLock("user-1")).toMatchObject({ status: "acquired" });
  });

  it("H24: admits a build with an order id whose customer left before admission, and still drops one without", async () => {
    const gone = new AbortController();
    gone.abort();
    const kept = await runWithGenerationWork(() => admit(request(gone.signal)), {
      clientSignal: gone.signal, outlivesClient: true,
    });
    expect(kept.ok).toBe(true);
    if (kept.ok) await releaseChatGenerationLock(kept.generationLock);

    const dropped = await runWithGenerationWork(() => admit(request(gone.signal)), { clientSignal: gone.signal });
    expect(!dropped.ok && dropped.response.status).toBe(499);
    expect(await acquireUserGenerationLock("user-1")).toMatchObject({ status: "acquired" });
  });

  it("rechecks the next request after a prior generation has settled and released", async () => {
    const first = await admit();
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    await releaseChatGenerationLock(first.generationLock);
    prepareCredits.mockResolvedValue({
      ok: false, cost: 10, response: new Response(null, { status: 402 }),
    });
    const second = await admit(request(), "prompt.refine");
    expect(!second.ok && second.response.status).toBe(402);
  });
});

// D04, point B (Jakobs preciseringar 2026-12-12): after three final quality
// rejections in 24 hours a new build start stops before any model call.
describe("quality-gate build block at admission", () => {
  const reopensAt = new Date("2026-12-13T09:30:00.000Z");
  const startBuild = (req = request()) =>
    prepareGenerationCredits(req, "prompt.create", {}, { allowFreeGeneration: true }, { qualityGateBuildBlock: true });

  it("refuses a new build order under the lease with the explanation, and lets the lease go", async () => {
    getQualityGateBuildBlock.mockResolvedValue({ blocked: true, rejections: 3, reopensAt });
    const result = await startBuild();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(403);
    const body = await result.response.json();
    expect(body).toMatchObject({ success: false, code: "quality_gate_build_block", limitReached: true,
      reopensAt: reopensAt.toISOString(), error: "Nya byggen kan startas igen 2026-12-13T09:30:00.000Z." });
    expect(getQualityGateBuildBlock).toHaveBeenCalledExactlyOnceWith("user-1");
    // Read after the fresh eligibility read under the lease, never before it.
    expect(prepareCredits.mock.invocationCallOrder[1]).toBeLessThan(getQualityGateBuildBlock.mock.invocationCallOrder[0]!);
    expect(await acquireUserGenerationLock("user-1")).toMatchObject({ status: "acquired" });
  });

  it("admits when the block does not hold", async () => {
    const result = await startBuild();
    expect(result.ok).toBe(true);
    if (result.ok) await releaseChatGenerationLock(result.generationLock);
  });

  it("never reads the block for a run the caller did not mark as a new build order (repair, plan)", async () => {
    getQualityGateBuildBlock.mockResolvedValue({ blocked: true, rejections: 5, reopensAt });
    const result = await admit();
    expect(result.ok).toBe(true);
    if (result.ok) await releaseChatGenerationLock(result.generationLock);
    expect(getQualityGateBuildBlock).not.toHaveBeenCalled();
  });

  it.each([
    ["a test account", { isTest: true }],
    ["a campaign benefit", { campaignBenefit: { entitlementId: "e1", phase: "initial" } }],
  ])("never blocks %s", async (_label, overrides) => {
    getQualityGateBuildBlock.mockResolvedValue({ blocked: true, rejections: 3, reopensAt });
    prepareCredits.mockResolvedValue({ ...eligible(), ...overrides });
    const result = await startBuild();
    expect(result.ok).toBe(true);
    if (result.ok) await releaseChatGenerationLock(result.generationLock);
    expect(getQualityGateBuildBlock).not.toHaveBeenCalled();
  });

  it("admits when the block cannot be read (fail-open)", async () => {
    getQualityGateBuildBlock.mockRejectedValue(new Error("db blink"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await startBuild();
    expect(result.ok).toBe(true);
    if (result.ok) await releaseChatGenerationLock(result.generationLock);
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });
});

// F07 step 5 (SM-209, the coordinator's limit): five orders that ended without
// a version at cost 0 in 24 hours stop new build starts the same way.
describe("unbilled-order cap at admission", () => {
  const reopensAt = new Date("2026-12-13T15:00:00.000Z");
  const startBuild = () =>
    prepareGenerationCredits(request(), "prompt.create", {}, { allowFreeGeneration: true }, { qualityGateBuildBlock: true });

  it("refuses a new build order with its own code and text, under the lease, and lets the lease go", async () => {
    getUnbilledOrderBuildBlock.mockResolvedValue({ blocked: true, kind: "unbilled_orders", orders: 5, reopensAt });
    const result = await startBuild();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(403);
    expect(await result.response.json()).toEqual({ success: false, code: "unbilled_order_build_block", limitReached: true,
      reopensAt: reopensAt.toISOString(), error: "Pausat till 2026-12-13T15:00:00.000Z." });
    expect(getUnbilledOrderBuildBlock).toHaveBeenCalledExactlyOnceWith("user-1");
    expect(prepareCredits.mock.invocationCallOrder[1]).toBeLessThan(getUnbilledOrderBuildBlock.mock.invocationCallOrder[0]!);
    expect(await acquireUserGenerationLock("user-1")).toMatchObject({ status: "acquired" });
  });

  it("answers with the quality-gate block when both hold; the two are never added together", async () => {
    getQualityGateBuildBlock.mockResolvedValue({ blocked: true, rejections: 3, reopensAt });
    getUnbilledOrderBuildBlock.mockResolvedValue({ blocked: true, kind: "unbilled_orders", orders: 5, reopensAt });
    const result = await startBuild();
    expect(!result.ok && (await result.response.json()).code).toBe("quality_gate_build_block");
    expect(getUnbilledOrderBuildBlock).not.toHaveBeenCalled();
  });

  it("never reads the cap for a run that is not a new build order, a test account or a campaign benefit", async () => {
    getUnbilledOrderBuildBlock.mockResolvedValue({ blocked: true, kind: "unbilled_orders", orders: 9, reopensAt });
    for (const run of [
      () => admit(),
      () => { prepareCredits.mockResolvedValue({ ...eligible(), isTest: true }); return startBuild(); },
      () => { prepareCredits.mockResolvedValue({ ...eligible(), campaignBenefit: { entitlementId: "e1", phase: "initial" } }); return startBuild(); },
    ]) {
      const result = await run();
      expect(result.ok).toBe(true);
      if (result.ok) await releaseChatGenerationLock(result.generationLock);
    }
    expect(getUnbilledOrderBuildBlock).not.toHaveBeenCalled();
  });

  it("admits when the cap cannot be read (fail-open)", async () => {
    getUnbilledOrderBuildBlock.mockRejectedValue(new Error("db blink"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await startBuild();
    expect(result.ok).toBe(true);
    if (result.ok) await releaseChatGenerationLock(result.generationLock);
    expect(errors).toHaveBeenCalledWith("[credits] Unbilled-order build block unreadable; admitting the build:", expect.any(Error));
    errors.mockRestore();
  });
});

// B1 on #2290 (the coordinator's choice (a)): after ten stops on our install
// tooling in 24 hours, the guard on our cost refuses a new build start before
// any work, with 409 and its own code; never a run not marked as a build start.
describe("the guard on our cost at admission (B1 on #2290)", () => {
  const reopensAt = new Date("2026-12-14T09:30:00.000Z");
  const refusal = { scope: "build" as const, runs: 10, reopensAt };
  const startBuild = (admission = { qualityGateBuildBlock: true, ourCostBuildBlock: true }) =>
    prepareGenerationCredits(request(), "prompt.refine", {}, { allowFreeGeneration: true, campaignChatId: "chat_1" },
      admission);

  it("refuses the build start with 409 our_cost_retry_limit, the text and reopensAt, and lets the lease go", async () => {
    admitOurCostBuildStart.mockResolvedValue(refusal);
    const result = await startBuild();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.response.status).toBe(409);
    const body = await result.response.json();
    expect(body).toMatchObject({ success: false, code: "our_cost_retry_limit", reason: "our_cost_retry_limit",
      limitReached: true, retryable: false, reopensAt: reopensAt.toISOString() });
    expect(body.error).toContain("Felet ligger hos oss och inget har debiterats.");
    expect(body.error).toContain("fler byggen är stoppade tills vidare");
    expect(admitOurCostBuildStart).toHaveBeenCalledExactlyOnceWith({
      userId: "user-1", chatId: "chat_1", runKey: expect.stringMatching(/^build-start:/u),
    });
    // After the fresh read under the lease, before any generation.
    expect(prepareCredits.mock.invocationCallOrder[1]).toBeLessThan(admitOurCostBuildStart.mock.invocationCallOrder[0]!);
    expect(await acquireUserGenerationLock("user-1")).toMatchObject({ status: "acquired" });
  });

  it("answers with the customer's caps first when they hold too", async () => {
    admitOurCostBuildStart.mockResolvedValue(refusal);
    getUnbilledOrderBuildBlock.mockResolvedValue({ blocked: true, kind: "unbilled_orders", orders: 5, reopensAt });
    const result = await startBuild();
    expect(!result.ok && result.response.status).toBe(403);
    expect(admitOurCostBuildStart).not.toHaveBeenCalled();
  });

  it("never asks for a run not marked as a build start (a paid repair), a test account or a campaign benefit", async () => {
    admitOurCostBuildStart.mockResolvedValue(refusal);
    for (const run of [
      () => startBuild({ qualityGateBuildBlock: true, ourCostBuildBlock: false }),
      () => { prepareCredits.mockResolvedValue({ ...eligible(), isTest: true }); return startBuild(); },
      () => { prepareCredits.mockResolvedValue({ ...eligible(), campaignBenefit: { entitlementId: "e1", phase: "initial" } }); return startBuild(); },
    ]) {
      const result = await run();
      expect(result.ok).toBe(true);
      if (result.ok) await releaseChatGenerationLock(result.generationLock);
    }
    expect(admitOurCostBuildStart).not.toHaveBeenCalled();
  });

  it("admits when the guard lets the start through (under the limit or unreadable)", async () => {
    const result = await startBuild();
    expect(result.ok).toBe(true);
    if (result.ok) await releaseChatGenerationLock(result.generationLock);
    expect(admitOurCostBuildStart).toHaveBeenCalledOnce();
  });
});

// D04, point D (fynd F5a on #2210): a refund whose settlement never finished
// is made when the account next starts a build, before its balance is read.
describe("catch-up of unsettled quality-gate stops at admission", () => {
  it("settles the account's stops under the lease, before the fresh balance read, for every start", async () => {
    for (const run of [admit, () => prepareGenerationCredits(request(), "prompt.create", {}, {}, { qualityGateBuildBlock: true })]) {
      vi.clearAllMocks();
      prepareCredits.mockResolvedValue(eligible());
      getQualityGateBuildBlock.mockResolvedValue({ blocked: false });
      const result = await run();
      expect(result.ok).toBe(true);
      if (result.ok) await releaseChatGenerationLock(result.generationLock);
      expect(settlePendingQualityGateStops).toHaveBeenCalledExactlyOnceWith("user-1");
      const settledAt = settlePendingQualityGateStops.mock.invocationCallOrder[0]!;
      expect(prepareCredits.mock.invocationCallOrder[0]).toBeLessThan(settledAt);
      expect(settledAt).toBeLessThan(prepareCredits.mock.invocationCallOrder[1]!);
    }
  });

  it("never blocks the start when the catch-up fails, and never runs for a test account", async () => {
    settlePendingQualityGateStops.mockRejectedValue(new Error("db blink"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const result = await admit();
    expect(result.ok).toBe(true);
    if (result.ok) await releaseChatGenerationLock(result.generationLock);
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();

    settlePendingQualityGateStops.mockClear();
    prepareCredits.mockResolvedValue({ ...eligible(), isTest: true });
    const test = await admit();
    if (test.ok) await releaseChatGenerationLock(test.generationLock);
    expect(settlePendingQualityGateStops).not.toHaveBeenCalled();
  });
});
