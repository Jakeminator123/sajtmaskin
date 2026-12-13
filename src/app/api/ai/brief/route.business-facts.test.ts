import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";

const generateSiteBriefObject = vi.hoisted(() => vi.fn());
const getAppProjectByIdForRequest = vi.hoisted(() => vi.fn());
const loadBusinessFactsForProject = vi.hoisted(() => vi.fn());
const buildBriefCacheKey = vi.hoisted(() =>
  vi.fn((_input: { extraInputsForHash?: Record<string, unknown> }) => ({ chatId: null, modelId: "gpt-5.6-sol", promptHash: "h" })),
);
vi.mock("@/lib/db/client", () => ({ dbConfigured: true, db: {} }));
vi.mock("@/lib/db/services/llm-usage", () => ({ hasRecordedBriefUsageClaim: async () => true, createLlmUsageRecord: vi.fn() }));
vi.mock("@/lib/bot-protection", () => ({ requireNotBot: () => null }));
vi.mock("@/lib/rate-limit", () => ({ withRateLimit: (_req: Request, _key: string, run: () => unknown) => run() }));
vi.mock("@/lib/tenant", () => ({ getRequestUserId: async () => "user-1", getAppProjectByIdForRequest }));
// SM-156: the project cap has its own test (route.project-cap.test.ts).
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: async () => ({ id: "user-1", diamonds: 0 }) }));
vi.mock("@/lib/projects/project-cap", () => ({ checkProjectCapForFirstChat: async () => ({ allowed: true }) }));
vi.mock("@/lib/credits/brief-build-block", () => ({ readBriefQualityGateBuildBlock: async () => null, qualityGateBuildBlockResponse: vi.fn() }));
vi.mock("@/lib/projects/business-facts-loader", () => ({ loadBusinessFactsForProject }));
vi.mock("@/lib/config", () => ({ FEATURES: { useRedisCache: false } }));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn(), errorLog: vi.fn() }));
vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn() }));
vi.mock("@/lib/observability/metrics", () => ({ incBriefCache: vi.fn() }));
vi.mock("@/lib/api/ai/brief-cache", () => ({ buildBriefCacheKey, readBriefCache: vi.fn(), writeBriefCache: vi.fn() }));
vi.mock("@/lib/observability/llm-usage", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/observability/llm-usage")>(),
  flushPendingUsageWrites: async () => undefined,
}));
vi.mock("@/lib/builder/site-brief-generation", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/builder/site-brief-generation")>(),
  generateSiteBriefObject, validateBriefModelForHttp: () => null,
}));

import { POST } from "./route";

const FACTS: BusinessFactsPersisted = {
  hours: { mode: "by_appointment", week: null },
  contact: { phone: "070-123 45 67", email: null, orgNumber: null, address: null },
  lastSetAt: "2026-12-06T10:00:00.000Z",
};

function request(extra: Record<string, unknown> = {}) {
  return new Request("http://localhost/api/ai/brief", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: "Eriks Bygg, snickare i Uppsala", model: "gpt-5.6-sol", ...extra }),
  });
}

const cacheExtras = () => buildBriefCacheKey.mock.calls[0][0].extraInputsForHash ?? {};

beforeEach(() => {
  vi.clearAllMocks();
  generateSiteBriefObject.mockResolvedValue({
    brief: { projectTitle: "Eriks Bygg" }, provider: "openai", reasoningSummary: null,
    trace: { source: "test", traceId: "trace-1", promptHash: "prompt-hash" },
  });
});

describe("/api/ai/brief reads Företagsuppgifter before the first build (H15)", () => {
  it("gives the brief the facts of the caller's own project and keys the shared cache by them", async () => {
    getAppProjectByIdForRequest.mockResolvedValue({ id: "proj_1" });
    loadBusinessFactsForProject.mockResolvedValue(FACTS);

    const response = await POST(request({ projectId: "proj_1" }));

    expect(response.status).toBe(200);
    expect(getAppProjectByIdForRequest).toHaveBeenCalledWith(expect.any(Request), "proj_1");
    expect(loadBusinessFactsForProject).toHaveBeenCalledWith("proj_1");
    expect(generateSiteBriefObject).toHaveBeenCalledWith(expect.objectContaining({ businessFacts: FACTS }));
    expect(cacheExtras().businessFacts).toEqual(expect.stringContaining("- Phone: 070-123 45 67"));
  });

  it("never reads facts for a project the caller does not own", async () => {
    getAppProjectByIdForRequest.mockResolvedValue(null);

    const response = await POST(request({ projectId: "someone-elses-project" }));

    expect(response.status).toBe(200);
    expect(loadBusinessFactsForProject).not.toHaveBeenCalled();
    expect(generateSiteBriefObject).toHaveBeenCalledWith(expect.objectContaining({ businessFacts: null }));
    expect(cacheExtras()).not.toHaveProperty("businessFacts");
  });

  it("keeps an order without a project on its earlier cache key", async () => {
    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(getAppProjectByIdForRequest).not.toHaveBeenCalled();
    expect(cacheExtras()).not.toHaveProperty("businessFacts");
  });

  it("still returns a brief when the ownership lookup fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    getAppProjectByIdForRequest.mockRejectedValue(new Error("db down"));

    const response = await POST(request({ projectId: "proj_1" }));

    expect(response.status).toBe(200);
    expect(generateSiteBriefObject).toHaveBeenCalledWith(expect.objectContaining({ businessFacts: null }));
  });
});
