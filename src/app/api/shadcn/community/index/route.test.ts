import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queryCommunityRegistryIndex = vi.hoisted(() => vi.fn());
const getRequestUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tenant", () => ({ getRequestUserId }));
vi.mock("@/lib/bot-protection", () => ({ requireNotBot: () => null }));
vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));
vi.mock("@/lib/shadcn/community-registry-index", () => ({
  capCommunityIndexNames: (names?: string[]) => names,
  queryCommunityRegistryIndex,
  SHADCNBLOCKS_NAMESPACE: "@shadcnblocks",
}));

vi.mock("@/lib/shadcn/community-registry-fetch", () => ({
  buildCommunityRegistryRequest: (url: string) => ({ url, init: {} }),
}));
vi.mock("@/lib/shadcn/registry-service", () => ({ isUsableRegistryItem: () => true }));

const { GET: getIndex } = await import("./route");
const { GET: getItem } = await import("../item/route");

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("GET /api/shadcn/community/index", () => {
  it("rejects oversized query values before index work", async () => {
    const res = await getIndex(
      new Request(`http://localhost/api/shadcn/community/index?q=${"x".repeat(257)}`),
    );

    expect(res.status).toBe(400);
    expect(queryCommunityRegistryIndex).not.toHaveBeenCalled();
  });

  it("does not expose upstream failures", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    queryCommunityRegistryIndex.mockRejectedValueOnce(new Error("community token secret"));

    const res = await getIndex(new Request("http://localhost/api/shadcn/community/index"));

    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({ error: "Community registry index failed" });
  });
});

describe("GET /api/shadcn/community/item", () => {
  beforeEach(() => {
    getRequestUserId.mockResolvedValue("user_1");
  });

  it("does not expose fetch failures", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5"));

    const res = await getItem(
      new Request("http://localhost/api/shadcn/community/item?name=hero1"),
    );

    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({ error: "Community registry fetch failed" });
  });

  it("rejects an oversized item name before fetching", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await getItem(
      new Request(`http://localhost/api/shadcn/community/item?name=${"x".repeat(201)}`),
    );

    expect(res.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
