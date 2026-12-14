import { beforeEach, describe, expect, it, vi } from "vitest";

const generateSiteBriefObject = vi.hoisted(() => vi.fn());
const getAppProjectByIdForRequest = vi.hoisted(() => vi.fn());
const getCurrentUser = vi.hoisted(() => vi.fn());
const checkProjectCapForFirstChat = vi.hoisted(() => vi.fn());
const readBriefCache = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/client", () => ({ dbConfigured: true, db: {} }));
vi.mock("@/lib/db/services/llm-usage", () => ({ hasRecordedBriefUsageClaim: async () => true, createLlmUsageRecord: vi.fn() }));
vi.mock("@/lib/bot-protection", () => ({ requireNotBot: () => null }));
vi.mock("@/lib/rate-limit", () => ({ withRateLimit: (_req: Request, _key: string, run: () => unknown) => run() }));
vi.mock("@/lib/tenant", () => ({ getRequestUserId: async () => "user-1", getAppProjectByIdForRequest }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));
vi.mock("@/lib/projects/project-cap", () => ({ checkProjectCapForFirstChat }));
const readBriefQualityGateBuildBlock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/credits/brief-build-block", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/credits/brief-build-block")>(),
  readBriefQualityGateBuildBlock,
}));
vi.mock("@/lib/db/services/generation-billing", () => ({
  QUALITY_GATE_BUILD_BLOCK_CODE: "quality_gate_build_block",
  qualityGateBuildBlockMessage: (reopensAt: Date) => `Nya byggen kan startas igen ${reopensAt.toISOString()}.`,
}));
vi.mock("@/lib/db/services/kostnadsfri-campaign", () => ({ hasKostnadsfriCampaignEntitlement: vi.fn() }));
vi.mock("@/lib/db/services/users", () => ({ isTestUser: () => false }));
vi.mock("@/lib/projects/business-facts-loader", () => ({ loadBusinessFactsForProject: vi.fn(async () => null) }));
vi.mock("@/lib/config", () => ({ FEATURES: { useRedisCache: true } }));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn(), errorLog: vi.fn() }));
vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn() }));
vi.mock("@/lib/observability/metrics", () => ({ incBriefCache: vi.fn() }));
vi.mock("@/lib/api/ai/brief-cache", () => ({
  buildBriefCacheKey: () => ({ chatId: null, modelId: "gpt-5.6-sol" }), readBriefCache, writeBriefCache: vi.fn(),
}));
vi.mock("@/lib/observability/llm-usage", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/observability/llm-usage")>(),
  flushPendingUsageWrites: async () => undefined,
}));
vi.mock("@/lib/builder/site-brief-generation", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/builder/site-brief-generation")>(),
  generateSiteBriefObject, validateBriefModelForHttp: () => null,
}));

import { UNBILLED_ORDER_BUILD_BLOCK_CODE, unbilledOrderBuildBlockMessage } from "@/lib/db/services/unbilled-order-block";
import { POST } from "./route";

const FREE_USER = { id: "user-1", email: "kund@example.se", diamonds: 0 };
const CAP_REASON = "Du har nått maxgränsen för gratiskonton (8 projekt). Ta bort ett projekt eller uppgradera för att bygga fler.";
const DENIED = { allowed: false, reason: CAP_REASON, limit: 8, current: 8 };

function request(extra: Record<string, unknown> = {}) {
  return new Request("http://localhost/api/ai/brief", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "Eriks Bygg, snickare i Uppsala", model: "gpt-5.6-sol", ...extra }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  readBriefQualityGateBuildBlock.mockResolvedValue(null);
  getCurrentUser.mockResolvedValue(FREE_USER);
  readBriefCache.mockResolvedValue(null);
  generateSiteBriefObject.mockResolvedValue({
    brief: { projectTitle: "Eriks Bygg" }, provider: "openai", reasoningSummary: null,
    trace: { source: "test", traceId: "trace-1", promptHash: "prompt-hash" },
  });
});

describe("/api/ai/brief tests the project cap before any paid call (SM-156)", () => {
  it("refuses the first build's brief in an empty placeholder at the cap with the build start's 403", async () => {
    getAppProjectByIdForRequest.mockResolvedValue({ id: "proj_empty" });
    checkProjectCapForFirstChat.mockResolvedValue(DENIED);

    const response = await POST(request({ projectId: "proj_empty" }));

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ success: false, error: CAP_REASON, limitReached: true, current: 8, limit: 8 });
    expect(checkProjectCapForFirstChat).toHaveBeenCalledWith("proj_empty", { userId: "user-1", sessionId: null, isPaidUser: false });
    expect(generateSiteBriefObject).not.toHaveBeenCalled();
    expect(readBriefCache).not.toHaveBeenCalled();
  });

  it("lets the brief run in a project that already has a chat, even when the account is at the cap", async () => {
    getAppProjectByIdForRequest.mockResolvedValue({ id: "proj_built" });
    // checkProjectCapForFirstChat passes a project with a chat before counting.
    checkProjectCapForFirstChat.mockResolvedValue({ allowed: true });

    const response = await POST(request({ projectId: "proj_built" }));

    expect(response.status).toBe(200);
    expect(checkProjectCapForFirstChat).toHaveBeenCalledWith("proj_built", expect.any(Object));
    expect(generateSiteBriefObject).toHaveBeenCalledOnce();
  });

  it.each([
    ["no project", {}, undefined],
    ["a project the caller does not own", { projectId: "someone-elses" }, null],
  ])("tests %s as a new project", async (_label, extra, owned) => {
    getAppProjectByIdForRequest.mockResolvedValue(owned);
    checkProjectCapForFirstChat.mockResolvedValue(DENIED);

    const response = await POST(request(extra));

    expect(response.status).toBe(403);
    expect(checkProjectCapForFirstChat).toHaveBeenCalledWith(null, expect.objectContaining({ userId: "user-1" }));
    expect(generateSiteBriefObject).not.toHaveBeenCalled();
  });

  it("uses the paid tier for an account with the paid project tier", async () => {
    getCurrentUser.mockResolvedValue({ ...FREE_USER, diamonds: 500 });
    getAppProjectByIdForRequest.mockResolvedValue({ id: "proj_empty" });
    checkProjectCapForFirstChat.mockResolvedValue({ allowed: true });

    expect((await POST(request({ projectId: "proj_empty" }))).status).toBe(200);
    expect(checkProjectCapForFirstChat).toHaveBeenCalledWith("proj_empty", expect.objectContaining({ isPaidUser: true }));
  });

  it("lets the brief run when the lookup fails; the build start checks again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    getAppProjectByIdForRequest.mockResolvedValue({ id: "proj_empty" });
    checkProjectCapForFirstChat.mockRejectedValue(new Error("db down"));

    const response = await POST(request({ projectId: "proj_empty" }));

    expect(response.status).toBe(200);
    expect(generateSiteBriefObject).toHaveBeenCalledOnce();
  });
});

// F07 step 2 (D04, point B): the Deep Brief is a build's first model call.
describe("/api/ai/brief waits out the quality-gate build block before any paid call", () => {
  const reopensAt = new Date("2026-12-13T09:30:00.000Z");

  it("refuses the brief with the build start's 403 while the block holds", async () => {
    getAppProjectByIdForRequest.mockResolvedValue({ id: "proj_built" });
    checkProjectCapForFirstChat.mockResolvedValue({ allowed: true });
    readBriefQualityGateBuildBlock.mockResolvedValue({ blocked: true, rejections: 3, reopensAt });

    const response = await POST(request({ projectId: "proj_built" }));

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      success: false,
      error: `Nya byggen kan startas igen ${reopensAt.toISOString()}.`,
      code: "quality_gate_build_block",
      limitReached: true,
      reopensAt: reopensAt.toISOString(),
    });
    expect(readBriefQualityGateBuildBlock).toHaveBeenCalledExactlyOnceWith({ user: FREE_USER, projectId: "proj_built" });
    expect(generateSiteBriefObject).not.toHaveBeenCalled();
    expect(readBriefCache).not.toHaveBeenCalled();
  });

  // F07 step 5 (B04 on #2237): the cap on orders that ended without a
  // version answers the brief with its own code and words.
  it("refuses the brief with the unbilled-order cap's own 403 while that cap holds", async () => {
    getAppProjectByIdForRequest.mockResolvedValue({ id: "proj_built" });
    checkProjectCapForFirstChat.mockResolvedValue({ allowed: true });
    readBriefQualityGateBuildBlock.mockResolvedValue({ blocked: true, kind: "unbilled_orders", orders: 5, reopensAt });

    const response = await POST(request({ projectId: "proj_built" }));

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      success: false,
      error: unbilledOrderBuildBlockMessage(reopensAt),
      code: UNBILLED_ORDER_BUILD_BLOCK_CODE,
      limitReached: true,
      reopensAt: reopensAt.toISOString(),
    });
    expect(generateSiteBriefObject).not.toHaveBeenCalled();
    expect(readBriefCache).not.toHaveBeenCalled();
  });

  it.each([
    ["no project", {}, undefined, null],
    ["a project the caller does not own", { projectId: "someone-elses" }, null, null],
  ])("asks for %s as a new project", async (_label, extra, owned, projectId) => {
    getAppProjectByIdForRequest.mockResolvedValue(owned);
    checkProjectCapForFirstChat.mockResolvedValue({ allowed: true });

    expect((await POST(request(extra))).status).toBe(200);
    expect(readBriefQualityGateBuildBlock).toHaveBeenCalledExactlyOnceWith({ user: FREE_USER, projectId });
  });

  it("lets the brief run when the account or the project cannot be read; the build start checks again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    getAppProjectByIdForRequest.mockRejectedValueOnce(new Error("db down"));
    expect((await POST(request({ projectId: "proj_built" }))).status).toBe(200);
    getAppProjectByIdForRequest.mockResolvedValue({ id: "proj_built" });
    getCurrentUser.mockRejectedValueOnce(new Error("auth store down"));
    expect((await POST(request({ projectId: "proj_built" }))).status).toBe(200);
    expect(readBriefQualityGateBuildBlock).not.toHaveBeenCalled();
    expect(generateSiteBriefObject).toHaveBeenCalledTimes(2);
  });
});
