import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const markKostnadsfriPageUnsubscribed = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/services/kostnadsfri", () => ({
  markKostnadsfriPageUnsubscribed,
}));

const rateLimitCalls = vi.hoisted(() => [] as Array<{ key: string; verifiedResourceId?: string }>);

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit: (
    _req: unknown,
    key: string,
    handler: () => Promise<Response>,
    options?: { verifiedResourceId?: string },
  ) => {
    rateLimitCalls.push({ key, verifiedResourceId: options?.verifiedResourceId });
    return handler();
  },
}));

import { createUnsubscribeToken } from "@/lib/kostnadsfri/unsubscribe";
import { POST } from "./route";

const ENV = { KOSTNADSFRI_PASSWORD_SEED: "test-unsub-seed" };

function post(token: string | null) {
  const url = token
    ? `http://localhost/api/kostnadsfri/unsubscribe?token=${encodeURIComponent(token)}`
    : "http://localhost/api/kostnadsfri/unsubscribe";
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "List-Unsubscribe=One-Click",
  });
}

beforeEach(() => {
  process.env.KOSTNADSFRI_PASSWORD_SEED = ENV.KOSTNADSFRI_PASSWORD_SEED;
  markKostnadsfriPageUnsubscribed.mockResolvedValue({ slug: "acme-ab" });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  rateLimitCalls.length = 0;
  delete process.env.KOSTNADSFRI_PASSWORD_SEED;
});

describe("POST /api/kostnadsfri/unsubscribe", () => {
  it("marks the page when the token is valid", async () => {
    const token = createUnsubscribeToken({ email: "ada@acme.se", slug: "acme-ab" }, ENV);
    const res = await POST(post(token));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(markKostnadsfriPageUnsubscribed).toHaveBeenCalledWith("acme-ab");
  });

  it("rejects a missing or forged token without touching the register", async () => {
    expect((await POST(post(null))).status).toBe(400);
    expect((await POST(post("not-a-token"))).status).toBe(400);
    expect((await POST(post(`${"x".repeat(4_097)}.sig`))).status).toBe(400);
    expect(markKostnadsfriPageUnsubscribed).not.toHaveBeenCalled();
  });

  it("counts a real token per page and a forged one per IP", async () => {
    const token = createUnsubscribeToken({ email: "ada@acme.se", slug: "acme-ab" }, ENV);
    await POST(post(token));
    await POST(post("not-a-token"));
    expect(rateLimitCalls).toEqual([
      { key: "kostnadsfri:unsubscribe", verifiedResourceId: "acme-ab" },
      { key: "kostnadsfri:unsubscribe", verifiedResourceId: undefined },
    ]);
  });

  it("answers 200 but logs when the slug was never saved", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    markKostnadsfriPageUnsubscribed.mockResolvedValueOnce(null);
    const token = createUnsubscribeToken({ email: "ada@acme.se", slug: "ghost-ab" }, ENV);
    const res = await POST(post(token));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]?.[0])).toContain("ghost-ab");
    expect(String(logged.mock.calls[0]?.[0])).not.toContain("ada@acme.se");
  });

  it("does not log when the page was marked", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const token = createUnsubscribeToken({ email: "ada@acme.se", slug: "acme-ab" }, ENV);
    await POST(post(token));
    expect(logged).not.toHaveBeenCalled();
  });
});
