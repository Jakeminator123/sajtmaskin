import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";

const api = vi.hoisted(() => ({ current: vi.fn(), consume: vi.fn(), release: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ withRateLimit: (_req: unknown, bucket: string, fn: () => unknown) => {
  if (bucket !== "kostnadsfri:demo") throw new Error("unexpected bucket");
  return fn();
} }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: api.current }));
vi.mock("@/lib/db/services/kostnadsfri-quick-start", async () => {
  class QuickStartDenied extends Error { readonly status = 403; }
  return { consumeQuickStart: api.consume, releaseQuickStart: api.release, QuickStartDenied };
});

const host = "https://demo.example";
const body = { id: "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b", projectId: "quick-project", chatId: "quick-chat" };
const user = { id: "campaign-owner", email: "provekafe-ab@kampanj.sajtmaskin.invalid", provider: "kostnadsfri" };
function send(payload: unknown = body, origin = host) {
  return POST(new NextRequest(host + "/api/kostnadsfri/quick-start", {
    method: "POST",
    headers: { origin, "Content-Type": "application/json", "user-agent": "vitest" },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  }));
}

beforeEach(() => {
  vi.stubEnv("QUICK_KOSTNADSFRI", "1");
  vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "route-test-only");
  api.current.mockReset().mockResolvedValue(user);
  api.consume.mockReset();
  api.release.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/kostnadsfri/quick-start", () => {
  it("allows a private readiness check without a release or a prompt", async () => {
    api.consume.mockResolvedValue({ status: "ready", baseVersionId: "v1", httpStatus: 200 });
    const response = await send({ ...body, action: "check" });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ status: "ready", baseVersionId: "v1" });
    expect(api.consume).toHaveBeenCalledWith(expect.objectContaining({ ...body, user, checkOnly: true }));
    expect(api.release).not.toHaveBeenCalled();
  });

  it("returns the started prompt privately to the signed-in owner", async () => {
    api.consume.mockResolvedValue({ status: "started", prompt: "Bygg vidare", modelTier: "premium", baseVersionId: "v1", httpStatus: 200 });
    const response = await send();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ status: "started", prompt: "Bygg vidare", modelTier: "premium", baseVersionId: "v1" });
    expect(api.consume).toHaveBeenCalledWith({ ...body, checkOnly: false, user });
  });

  it("trades the start for real on a plain request: checkOnly is false, never missing", async () => {
    api.consume.mockResolvedValue({ status: "started", prompt: "Bygg vidare", modelTier: "premium", baseVersionId: "v1", httpStatus: 200 });
    await send();
    expect(api.consume).toHaveBeenCalledTimes(1);
    const [args] = api.consume.mock.calls[0] as [Record<string, unknown>];
    expect(args).toHaveProperty("checkOnly", false);
    expect(args).toEqual({ ...body, checkOnly: false, user });
  });

  it.each([
    [{ status: "capped", reason: "daily_cap", message: "Senare" }, 200],
    [{ status: "unavailable", reason: "not_found", message: "Saknas" }, 404],
    [{ status: "unavailable", reason: "consumed", message: "Redan" }, 409],
    [{ status: "unavailable", reason: "moved_on", message: "Vidare" }, 409],
    [{ status: "unavailable", reason: "no_free_build", message: "Slut" }, 409],
  ])("maps %o to HTTP %i", async (result, status) => {
    api.consume.mockResolvedValue({ ...result, httpStatus: status });
    const response = await send();
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual(result);
  });

  // Fynd 2: a busy chat decides nothing; the builder keeps the id and asks again.
  it("answers busy with 503 and Retry-After, so the builder asks again", async () => {
    const result = { status: "busy", reason: "chat_busy", message: "Strax" };
    api.consume.mockResolvedValue({ ...result, httpStatus: 503 });
    const response = await send();
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("5");
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(await response.json()).toEqual(result);
  });

  it("refuses a foreign origin and a disabled flag before reading anything", async () => {
    expect((await send(body, "https://evil.example")).status).toBe(403);
    vi.stubEnv("QUICK_KOSTNADSFRI", "0");
    expect((await send()).status).toBe(403);
    expect(api.current).not.toHaveBeenCalled();
    expect(api.consume).not.toHaveBeenCalled();
  });

  it.each([
    ["no JSON", "nope"],
    ["a prompt instead of an id", { ...body, id: "Bygg en sajt åt mig" }],
    ["extra fields", { ...body, prompt: "x" }],
    ["a long project id", { ...body, projectId: "p".repeat(65) }],
    ["an oversized body", { ...body, pad: "x".repeat(1100) }],
  ])("answers 400 for %s", async (_label, payload) => {
    expect((await send(payload)).status).toBe(400);
    expect(api.consume).not.toHaveBeenCalled();
  });

  it("hands a consumed start back with action release, and never consumes then", async () => {
    api.release.mockResolvedValue({ status: "released", httpStatus: 200 });
    const response = await send({ ...body, action: "release" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "released" });
    expect(api.release).toHaveBeenCalledWith({ ...body, user });
    expect(api.consume).not.toHaveBeenCalled();

    api.release.mockResolvedValue({ status: "unavailable", reason: "moved_on", message: "Vidare", httpStatus: 409 });
    expect((await send({ ...body, action: "release" })).status).toBe(409);
    expect((await send({ ...body, action: "delete" })).status).toBe(400);
  });

  it("requires a signed-in user", async () => {
    api.current.mockResolvedValue(null);
    expect((await send()).status).toBe(401);
    expect(api.consume).not.toHaveBeenCalled();
  });

  it("answers 403 for another account and 503 for an unexpected failure", async () => {
    const { QuickStartDenied } = await import("@/lib/db/services/kostnadsfri-quick-start");
    api.consume.mockRejectedValueOnce(new QuickStartDenied());
    expect((await send()).status).toBe(403);
    api.consume.mockRejectedValueOnce(new Error("db down"));
    const failed = await send();
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ error: expect.any(String) });
  });
});
