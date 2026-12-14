import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const markKostnadsfriPageUnsubscribed = vi.hoisted(() => vi.fn());
const suppressKostnadsfriEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/services/kostnadsfri", () => ({
  markKostnadsfriPageUnsubscribed,
}));

vi.mock("@/lib/db/services/kostnadsfri-mail-suppressions", () => ({
  suppressKostnadsfriEmail,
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
  suppressKostnadsfriEmail.mockResolvedValue({
    email: "ada@acme.se",
    suppressedAt: "2026-12-14T08:00:00.000Z",
    source: "one-click",
    created: true,
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  rateLimitCalls.length = 0;
  delete process.env.KOSTNADSFRI_PASSWORD_SEED;
});

describe("POST /api/kostnadsfri/unsubscribe", () => {
  it("marks the page and puts the address on the suppression list when the token is valid", async () => {
    const token = createUnsubscribeToken({ email: "  Ada@Acme.se ", slug: "acme-ab" }, ENV);
    const res = await POST(post(token));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(markKostnadsfriPageUnsubscribed).toHaveBeenCalledWith("acme-ab");
    expect(suppressKostnadsfriEmail).toHaveBeenCalledWith({ email: "ada@acme.se", source: "one-click" });
  });

  it("rejects a missing or forged token without touching the register", async () => {
    expect((await POST(post(null))).status).toBe(400);
    expect((await POST(post("not-a-token"))).status).toBe(400);
    expect((await POST(post(`${"x".repeat(4_097)}.sig`))).status).toBe(400);
    expect(markKostnadsfriPageUnsubscribed).not.toHaveBeenCalled();
    expect(suppressKostnadsfriEmail).not.toHaveBeenCalled();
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

  it("saves the address when the slug was never saved", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    markKostnadsfriPageUnsubscribed.mockResolvedValueOnce(null);
    const token = createUnsubscribeToken({ email: "ada@acme.se", slug: "ghost-ab" }, ENV);
    const res = await POST(post(token));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(suppressKostnadsfriEmail).toHaveBeenCalledWith({ email: "ada@acme.se", source: "one-click" });
    expect(logged).not.toHaveBeenCalled();
  });

  it("answers 500 when neither the page nor the list could take the opt-out", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    markKostnadsfriPageUnsubscribed.mockResolvedValueOnce(null);
    suppressKostnadsfriEmail.mockRejectedValueOnce(new Error("relation does not exist: ada@acme.se"));
    const token = createUnsubscribeToken({ email: "ada@acme.se", slug: "ghost-ab" }, ENV);
    const res = await POST(post(token));
    expect(res.status).toBe(500);
    expect((await res.json()).success).toBe(false);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]?.[0])).toContain("ghost-ab");
    expect(String(logged.mock.calls[0]?.[0])).not.toContain("ada@acme.se");
  });

  it("keeps the page opt-out and logs when only the list write fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    suppressKostnadsfriEmail.mockRejectedValueOnce(new Error("relation does not exist"));
    const token = createUnsubscribeToken({ email: "ada@acme.se", slug: "acme-ab" }, ENV);
    const res = await POST(post(token));
    expect(res.status).toBe(200);
    expect(markKostnadsfriPageUnsubscribed).toHaveBeenCalledWith("acme-ab");
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]?.[0])).not.toContain("ada@acme.se");
  });

  it("still blocks the address when the page write throws", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    markKostnadsfriPageUnsubscribed.mockRejectedValueOnce(new Error("db down: ada@acme.se"));
    const token = createUnsubscribeToken({ email: "ada@acme.se", slug: "acme-ab" }, ENV);
    const res = await POST(post(token));
    expect(res.status).toBe(200);
    expect(suppressKostnadsfriEmail).toHaveBeenCalledWith({ email: "ada@acme.se", source: "one-click" });
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]?.[0])).not.toContain("ada@acme.se");
  });

  it("answers 500 when both writes throw", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    markKostnadsfriPageUnsubscribed.mockRejectedValueOnce(new Error("db down"));
    suppressKostnadsfriEmail.mockRejectedValueOnce(new Error("db down"));
    const token = createUnsubscribeToken({ email: "ada@acme.se", slug: "acme-ab" }, ENV);
    const res = await POST(post(token));
    expect(res.status).toBe(500);
    expect(logged).toHaveBeenCalledTimes(2);
  });

  it("does not log when both writes succeed", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const token = createUnsubscribeToken({ email: "ada@acme.se", slug: "acme-ab" }, ENV);
    await POST(post(token));
    expect(logged).not.toHaveBeenCalled();
  });
});
