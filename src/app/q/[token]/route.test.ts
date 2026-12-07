// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const resolver = vi.hoisted(() => ({ resolve: vi.fn() }));
vi.mock("@/lib/db/services/kostnadsfri-quick-mail-link", () => ({ resolveQuickReadToken: resolver.resolve }));

const token = "AAAABxxxxxxxxxxxxxxxxxxxxxx";
const open = () => GET(new Request("https://demo.example/q/" + token), { params: Promise.resolve({ token }) });

beforeEach(() => { resolver.resolve.mockReset(); });

describe("GET /q/<token>", () => {
  it("redirects a valid token to the proposal without a body and keeps the private headers", async () => {
    resolver.resolve.mockResolvedValue({ page: { slug: "fika-ab" }, draft: {} });
    const response = await open();
    expect(response.status).toBe(307);
    expect(response.headers.get("Location")).toBe(`/kostnadsfri/fika-ab?visa=${token}`);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("X-Robots-Tag")).toContain("noindex");
    expect(await response.text()).toBe("");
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
