// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const resolver = vi.hoisted(() => ({ resolve: vi.fn(), record: vi.fn(), pending: [] as Array<() => unknown> }));
vi.mock("@/lib/db/services/kostnadsfri-quick-mail-link", () => ({ resolveQuickReadToken: resolver.resolve }));
vi.mock("@/lib/db/services/kostnadsfri-funnel-events", () => ({ recordKostnadsfriFunnelEvents: resolver.record }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (fn: () => unknown) => { resolver.pending.push(fn); },
}));
const MAIL_ID = "0123456789abcdef0123456789abcdef";
async function flushAfter() {
  for (const fn of resolver.pending.splice(0)) await fn();
}

const token = "AAAABxxxxxxxxxxxxxxxxxxxxxx";
const open = () => GET(new Request("https://demo.example/q/" + token), { params: Promise.resolve({ token }) });

beforeEach(() => {
  resolver.resolve.mockReset();
  resolver.record.mockReset();
  resolver.record.mockResolvedValue(1);
  resolver.pending.length = 0;
});

describe("GET /q/<token>", () => {
  it("redirects a valid token to the proposal without a body and keeps the private headers", async () => {
    resolver.resolve.mockResolvedValue({ page: { slug: "fika-ab" }, draft: {}, trace: { mailId: MAIL_ID, variant: "rent" } });
    const response = await open();
    expect(response.status).toBe(307);
    expect(response.headers.get("Location")).toBe(`/kostnadsfri/fika-ab?visa=${token}`);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("X-Robots-Tag")).toContain("noindex");
    expect(await response.text()).toBe("");
  });

  it("writes one click row with the token's own mail id after the response", async () => {
    resolver.resolve.mockResolvedValue({ page: { slug: "fika-ab" }, draft: {}, trace: { mailId: MAIL_ID, variant: "rent" } });
    const response = await open();
    expect(response.status).toBe(307);
    expect(resolver.record).not.toHaveBeenCalled();
    await flushAfter();
    expect(resolver.record).toHaveBeenCalledWith([{ slug: "fika-ab", messageId: MAIL_ID, visitId: null, event: "klick" }]);
  });

  it("still redirects when the click row cannot be written", async () => {
    resolver.resolve.mockResolvedValue({ page: { slug: "fika-ab" }, draft: {}, trace: { mailId: MAIL_ID, variant: "animated" } });
    resolver.record.mockRejectedValue(new Error("relation does not exist"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await open();
    expect(response.status).toBe(307);
    await expect(flushAfter()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith("[q] Kunde inte registrera klicket");
    error.mockRestore();
  });

  it("shows a friendly Swedish page for an unknown, expired or revoked token", async () => {
    resolver.resolve.mockResolvedValue(null);
    const response = await open();
    expect(response.status).toBe(404);
    expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    const body = await response.text();
    expect(body).toContain('lang="sv"');
    expect(body).toContain("Länken fungerar inte längre");
    expect(body).toContain("Svara på mejlet");
    expect(body).not.toMatch(/<script|<link|https?:\/\//i);
    expect(body).not.toContain(token);
    await flushAfter();
    expect(resolver.record).not.toHaveBeenCalled();
  });

  it("answers a database error with 503 and a similar page", async () => {
    resolver.resolve.mockImplementation(async () => { throw new Error("db down"); });
    const response = await open();
    expect(response.status).toBe(503);
    expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    const body = await response.text();
    expect(body).toContain("svara på mejlet");
    expect(body).not.toMatch(/<script/i);
  });
});
