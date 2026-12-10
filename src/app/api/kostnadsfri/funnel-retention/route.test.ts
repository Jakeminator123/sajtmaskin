import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ prune: vi.fn() }));

vi.mock("@/lib/db/services/kostnadsfri-funnel-events", () => ({
  pruneKostnadsfriFunnelEvents: mocks.prune,
}));

const { GET } = await import("./route");

const request = (authorization?: string) =>
  new Request("https://sajtmaskin.se/api/kostnadsfri/funnel-retention", {
    headers: authorization ? { authorization } : {},
  });

describe("GET /api/kostnadsfri/funnel-retention", () => {
  beforeEach(() => {
    mocks.prune.mockReset();
    vi.stubEnv("CRON_SECRET", "cron-test-secret");
    vi.stubEnv("VERCEL_ENV", "production");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("refuses without the cron secret and deletes nothing", async () => {
    for (const auth of [undefined, "Bearer wrong"]) {
      const response = await GET(request(auth));
      expect(response.status).toBe(401);
    }
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(request("Bearer "))).status).toBe(401);
    expect(mocks.prune).not.toHaveBeenCalled();
  });

  it("prunes with the cron secret and reports the count", async () => {
    mocks.prune.mockResolvedValue({
      cutoff: new Date("2024-12-10T03:17:00.000Z"),
      deleted: 1200,
      batches: 2,
      complete: true,
    });
    const response = await GET(request("Bearer cron-test-secret"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      deleted: 1200,
      batches: 2,
      complete: true,
      cutoff: "2024-12-10T03:17:00.000Z",
    });
    expect(mocks.prune).toHaveBeenCalledTimes(1);
  });

  it("answers 503 without details when the database fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.prune.mockRejectedValue(new Error("relation does not exist"));
    const response = await GET(request("Bearer cron-test-secret"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Prune unavailable" });
    error.mockRestore();
  });
});
