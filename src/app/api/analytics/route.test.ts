import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const withRateLimit = vi.hoisted(() =>
  vi.fn((_req: Request, _bucket: string, handler: () => Promise<Response>) => handler()),
);

vi.mock("@/lib/rate-limit", () => ({
  withRateLimit,
}));

vi.mock("@/lib/auth/admin", () => ({
  requireAdminAccess: vi.fn(),
}));

vi.mock("@/lib/auth/auth", () => ({
  getCurrentUser: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionIdFromRequest: () => "sess_1",
}));

vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@/lib/db/services/analytics", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/db/services/analytics")>(),
  getAnalyticsStats: vi.fn(),
  recordPageView: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: (cb: () => unknown) => void cb() };
});

const { POST } = await import("./route");

describe("POST /api/analytics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    withRateLimit.mockImplementation(
      (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
    );
  });

  it("rejects a non-string path before recording", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/analytics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: 12 }),
      }),
    );

    expect(res.status).toBe(400);
  });

  it.each([null, undefined, "https://example.com/"])("records direct and referred visits: %s", async (referrer) => {
    const { recordPageView } = await import("@/lib/db/services/analytics");
    const res = await POST(new NextRequest("http://localhost/api/analytics", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "/builder", referrer }),
    }));
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(recordPageView).toHaveBeenCalledWith(
      "/builder", "sess_1", undefined, "unknown", undefined, referrer ?? undefined,
    ));
  });

  it("rejects an oversized body before parsing or recording", async () => {
    const { recordPageView } = await import("@/lib/db/services/analytics");
    const res = await POST(
      new NextRequest("http://localhost/api/analytics", {
        method: "POST",
        headers: { "Content-Type": "application/json", "content-length": "16385" },
        body: "{}",
      }),
    );

    expect(res.status).toBe(413);
    expect(recordPageView).not.toHaveBeenCalled();
  });

  it.each([
    { path: `/${"x".repeat(2_048)}` },
    { path: "/builder", referrer: 12 },
    { path: "/builder", referrer: `https://example.com/${"x".repeat(2_100)}` },
  ])("rejects oversized or malformed pageview fields", async (body) => {
    const { recordPageView } = await import("@/lib/db/services/analytics");
    const res = await POST(
      new NextRequest("http://localhost/api/analytics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

    expect(res.status).toBe(400);
    expect(recordPageView).not.toHaveBeenCalled();
  });

  it("refuses the server-only kostnadsfri funnel events from the browser", async () => {
    const { recordPageView } = await import("@/lib/db/services/analytics");
    for (const event of [
      "verifierad", "skapad", "snabbvisning", "demokonto", "nedladdning", "demoonskemal", "demoandring", "demofel",
    ]) {
      const res = await POST(
        new NextRequest("http://localhost/api/analytics", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: `/kostnadsfri/ikea-ab/${event}` }),
        }),
      );
      expect(res.status).toBe(400);
    }
    expect(recordPageView).not.toHaveBeenCalled();
  });

  it("H17: refuses the server-authored download events from the browser", async () => {
    const { recordPageView } = await import("@/lib/db/services/analytics");
    for (const path of ["/nedladdning/zip", "/nedladdning/github", "/nedladdning", "/nedladdning/zip   "]) {
      const res = await POST(
        new NextRequest("http://localhost/api/analytics", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path }),
        }),
      );
      expect(res.status).toBe(400);
    }
    expect(recordPageView).not.toHaveBeenCalled();
  });

  it("refuses the server-authored campaign registration steps from the browser", async () => {
    const { recordPageView } = await import("@/lib/db/services/analytics");
    for (const path of [
      "/registrering-kampanj/visad/ladda-ner",
      "/registrering-kampanj/visad/publicera",
      "/registrering-kampanj/klar",
      "/registrering-kampanj",
    ]) {
      const res = await POST(
        new NextRequest("http://localhost/api/analytics", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path }),
        }),
      );
      expect(res.status).toBe(400);
    }
    expect(recordPageView).not.toHaveBeenCalled();
  });

  it("accepts the client-reported kostnadsfri wizard diagnostic", async () => {
    const { recordPageView } = await import("@/lib/db/services/analytics");
    const res = await POST(
      new NextRequest("http://localhost/api/analytics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/kostnadsfri/ikea-ab/wizard" }),
      }),
    );

    expect(res.status).toBe(200);
    await vi.waitFor(() =>
      expect(recordPageView).toHaveBeenCalledWith(
        "/kostnadsfri/ikea-ab/wizard",
        "sess_1",
        undefined,
        "unknown",
        undefined,
        undefined,
      ),
    );
  });

  it("checks reserved events against their persisted path", async () => {
    const { recordPageView } = await import("@/lib/db/services/analytics");
    const path = "/kostnadsfri/ikea-ab/demokonto";
    for (const value of [` ${path} `, path.padEnd(512, "/") + "unused", path.padEnd(512, " ") + "unused"]) {
      const res = await POST(new NextRequest("http://localhost/api/analytics", {
        method: "POST",
        body: JSON.stringify({ path: value }),
      }));
      expect(res.status).toBe(400);
    }
    expect(recordPageView).not.toHaveBeenCalled();
  });

  it("returns 429 when the pageview bucket is exhausted", async () => {
    withRateLimit.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Too many requests" }), { status: 429 }),
    );

    const res = await POST(
      new NextRequest("http://localhost/api/analytics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "/builder" }),
      }),
    );

    expect(res.status).toBe(429);
    expect(withRateLimit).toHaveBeenCalledWith(
      expect.anything(),
      "analytics:pageview",
      expect.any(Function),
    );
  });
});
