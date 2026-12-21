import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ping = vi.hoisted(() => vi.fn());
const features = vi.hoisted(() => ({
  useRedisCache: true,
  useBuilderImageGenerations: true,
  useVercelApi: true,
  useVercelBlob: true,
}));

vi.mock("@/lib/config", () => ({ FEATURES: features }));

vi.mock("@/lib/data/redis", () => ({
  getRedis: () => ({ ping }),
}));

const { GET } = await import("./route");

function request(query = ""): Request {
  return new Request(`http://localhost/api/health${query}`);
}

describe("GET /api/health", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ping.mockResolvedValue("PONG");
    features.useRedisCache = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("checks Redis without writing and exposes no connection metadata", async () => {
    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.ok).toBe(true);
    expect(body.redis).toEqual({ status: "connected" });
    expect(JSON.stringify(body)).not.toMatch(/host|port|password|redis:\/\//i);
    expect(ping).toHaveBeenCalledOnce();
  });

  it.each([
    new Error("redis://user:secret@private-host:6379", { cause: new Error("nested-secret") }),
    "redis://user:secret@private-host:6379",
    { connection: "redis://user:secret@private-host:6379" },
  ])("masks Redis failures in both the response and server logs (%#)", async (failure) => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    ping.mockRejectedValueOnce(failure);

    const response = await GET(request());
    const body = await response.json();

    expect(body).toMatchObject({ redis: { status: "error" } });
    expect(JSON.stringify(body)).not.toContain("private-host");
    expect(consoleError.mock.calls).toEqual([["[API/health] Redis check failed"]]);
  });

  // F-29: en övervakning måste kunna se att Redis inte svarar, utan att
  // byggarens vanliga läsning av `features` slutar fungera.
  describe("when Redis does not answer", () => {
    beforeEach(() => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      ping.mockRejectedValue(new Error("ECONNRESET"));
    });

    it("reports ok false and still answers the builder's plain read with 200 and features", async () => {
      const response = await GET(request());
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.ok).toBe(false);
      expect(body.features).toMatchObject({ vercelBlob: true, imageGenerations: true });
    });

    it("answers a probe with 503", async () => {
      const response = await GET(request("?probe=1"));

      expect(response.status).toBe(503);
      expect((await response.json()).ok).toBe(false);
    });

    it("answers a probe with 503 also for a reply other than PONG", async () => {
      ping.mockResolvedValue("LOADING");

      const response = await GET(request("?probe=1"));

      expect(response.status).toBe(503);
    });
  });

  it("answers a probe with 200 when Redis is healthy or not configured", async () => {
    expect((await GET(request("?probe=1"))).status).toBe(200);

    features.useRedisCache = false;
    const response = await GET(request("?probe=1"));

    expect(response.status).toBe(200);
    expect((await response.json()).ok).toBe(true);
    expect(ping).toHaveBeenCalledOnce();
  });
});
