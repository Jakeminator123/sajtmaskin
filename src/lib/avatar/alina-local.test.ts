import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forwardAlina } from "./alina-local";

const mocks = vi.hoisted(() => ({ admin: vi.fn(), config: vi.fn(), health: vi.fn() }));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: mocks.admin }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: vi.fn() }));
vi.mock("./alina-hosted", () => ({ hostedAlina: mocks.config }));
vi.mock("@/lib/openclaw/status", () => ({ checkOpenClawGatewayHealth: mocks.health }));
vi.mock("@/lib/config", () => ({ OPENCLAW: {
  gatewayUrl: "https://user:secret@gateway.preview.example/internal?token=private",
} }));

const upstream = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", upstream);
  mocks.config.mockReturnValue({ origin: "https://studio.example", token: "test-bridge" });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([401, 403, 503])("keeps hosted jobs and runtime behind the admin gate (%i)", async status => {
  mocks.admin.mockResolvedValue({ ok: false, response: NextResponse.json({}, { status }) });
  expect((await forwardAlina(new NextRequest("https://site.example/api/alina/runtime"), "/api/alina/runtime")).status).toBe(status);
  expect(upstream).not.toHaveBeenCalled();
  expect(mocks.health).not.toHaveBeenCalled();
});

it("rejects a cross-origin write before it reaches the worker", async () => {
  const request = new NextRequest("https://site.example/api/alina/speech", {
    method: "POST", headers: { origin: "https://elsewhere.example" },
  });
  expect((await forwardAlina(request, "/api/alina/speech", {})).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
  expect(mocks.health).not.toHaveBeenCalled();
});

it.each([
  ["ok", true, "enabled", "Chattens OpenClaw svarar."],
  ["unreachable", true, "enabled", "kunde inte bekräftas (unreachable, enabled)"],
  ["ok", false, "disabled_missing_flag", "kunde inte bekräftas (ok, disabled_missing_flag)"],
])("reports this chat environment's gateway with safe provenance (%s/%s)", async (status, surfaceEnabled, surfaceStatus, expected) => {
  mocks.admin.mockResolvedValue({ok: true, user: {id: "7"}});
  mocks.health.mockResolvedValue({status, surfaceEnabled, surfaceStatus});
  upstream.mockResolvedValue(Response.json({
    "OpenClaw / Render": "Production is green", Budget: "1 USD", RunPod: "12 USD",
  }));
  const route = "/api/alina/diagnostics";
  const request = new NextRequest("https://preview.example" + route, {
    method: "POST", headers: {origin: "https://preview.example",
      "x-forwarded-host": "attacker.example", "x-openclaw-gateway": "http://127.0.0.1:9999"},
  });
  const response = await forwardAlina(request, route, {check: "accounts"});
  const data = await response.json();
  expect(data["OpenClaw / Render"]).toContain(expected);
  expect(data["OpenClaw / Render"]).toContain("denna chattservers OPENCLAW_GATEWAY_URL → https://gateway.preview.example");
  for (const secret of ["secret", "private", "internal", "attacker", "Production is green"])
    expect(data["OpenClaw / Render"]).not.toContain(secret);
  expect(data).toMatchObject({Budget: "1 USD", RunPod: "12 USD"});
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.health).toHaveBeenCalledExactlyOnceWith();
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(upstream.mock.calls[0][0]).toBe("https://studio.example" + route);
});

it("does not probe the gateway when the speech server rejected the diagnostics request", async () => {
  mocks.admin.mockResolvedValue({ok: true, user: {id: "7"}});
  upstream.mockResolvedValue(Response.json({error: "Denied"}, {status: 403}));
  const request = new NextRequest("https://preview.example/api/alina/diagnostics", {
    method: "POST", headers: {origin: "https://preview.example"},
  });
  expect((await forwardAlina(request, "/api/alina/diagnostics", {check: "accounts"})).status).toBe(403);
  expect(mocks.health).not.toHaveBeenCalled();
});

it("streams a private range for the authenticated account", async () => {
  mocks.admin.mockResolvedValue({ ok: true, user: { id: "7" } });
  upstream.mockResolvedValue(new Response("abcd", {status: 206, headers: {
    "content-range": "bytes 0-3/10", "set-cookie": "unwanted=1",
  }}));
  const route = "/api/alina/media/" + "a".repeat(32);
  const request = new NextRequest("https://site.example" + route, { headers: {
    range: "bytes=0-3", "x-alina-owner": "foreign", cookie: "session=private",
  } });
  const response = await forwardAlina(request, route, undefined, "foreign");
  const [url, init] = upstream.mock.calls[0];
  expect(url).toBe("https://studio.example" + route);
  expect(init.redirect).toBe("error");
  expect(init.headers.get("x-alina-owner")).toBe("account-7");
  expect(init.headers.get("x-alina-bridge")).toBe("test-bridge");
  expect(init.headers.get("cookie")).toBeNull();
  expect(init.headers.get("range")).toBe("bytes=0-3");
  expect(response.status).toBe(206);
  expect(response.headers.get("set-cookie")).toBeNull();
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.text()).toBe("abcd");
});

it.each([
  ["/api/alina/jobs/" + "a".repeat(32) + "?wait=1", 25000],
  ["/api/alina/jobs/" + "a".repeat(32), 12000],
  ["/api/alina/media/" + "a".repeat(32) + "?wait=1", 12000],
  ["/api/alina/runtime?wait=1", 12000],
  ["/api/alina/diagnostics", 18000],
])("uses the long-poll timeout only for a waiting speech job: %s", async (route, timeoutMs) => {
  mocks.admin.mockResolvedValue({ok: true, user: {id: "7"}});
  upstream.mockResolvedValue(new Response("{}", {headers: {"content-type": "application/json"}}));
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(new AbortController().signal);
  await forwardAlina(new NextRequest("https://site.example" + route), route);
  expect(timeout).toHaveBeenCalledWith(timeoutMs);
  expect(upstream).toHaveBeenCalledTimes(1);
});
