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
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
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
    expect(info).toHaveBeenCalledWith("[KostnadsfriFunnel] Retention prune", { deleted: 1200, batches: 2, complete: true });
    info.mockRestore();
  });

  it("answers 503 without details and logs the error's name and SQLSTATE, not its text", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const driverError = Object.assign(new Error("permission denied for table kostnadsfri_funnel_events"), {
      code: "42501",
      severity: "ERROR",
    });
    mocks.prune.mockRejectedValue(Object.assign(new Error("Failed query: delete from … params: 2024-12-10"), {
      name: "DrizzleQueryError",
      cause: driverError,
    }));
    const response = await GET(request("Bearer cron-test-secret"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "Prune unavailable" });
    expect(error).toHaveBeenCalledWith("[KostnadsfriFunnel] Retention prune failed", {
      name: "DrizzleQueryError",
      code: "42501",
    });
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/permission denied|Failed query|params/);
    error.mockRestore();
  });

  it("logs a plain error without a code", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.prune.mockRejectedValue(new TypeError("boom"));
    expect((await GET(request("Bearer cron-test-secret"))).status).toBe(503);
    expect(error).toHaveBeenCalledWith("[KostnadsfriFunnel] Retention prune failed", { name: "TypeError", code: null });
    error.mockRestore();
  });
});
