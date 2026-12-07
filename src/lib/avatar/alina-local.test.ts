import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alinaAudienceAdmits, parseAlinaAudience } from "./alina-audience";
import { alinaVisitor, forwardAlina } from "./alina-local";

const mocks = vi.hoisted(() => ({ admin: vi.fn(), config: vi.fn(), health: vi.fn(), user: vi.fn() }));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess: mocks.admin }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: mocks.user }));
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
  vi.unstubAllEnvs();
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

describe("the audience in ALINA_AVATAR_AUDIENCE (H30)", () => {
  const people = {
    admin: { id: "7", name: "Jakob", email: "boss@example.test" },
    account: { id: "123", name: "Anna", email: "anna@example.test" },
    campaign: { id: "c1", name: "", email: "kostnadsfri+zax@kampanj.sajtmaskin.invalid" },
  };
  const admitted = async () => {
    const result: Record<string, unknown> = {};
    for (const [name, user] of Object.entries(people)) {
      mocks.user.mockResolvedValueOnce(user);
      const access = await alinaVisitor(new NextRequest("https://site.example/api/alina/config"));
      result[name] = access.ok ? access.visitor.admin : access.status;
    }
    mocks.user.mockResolvedValueOnce(null);
    result.anonymous = (await alinaVisitor(new NextRequest("https://site.example/api/alina/config")) as { status?: number }).status;
    return result;
  };

  beforeEach(() => vi.stubEnv("ADMIN_EMAILS", "boss@example.test"));

  it.each([
    ["admin", { admin: true, account: 403, campaign: 403, anonymous: 401 }],
    ["campaign", { admin: true, account: 403, campaign: 403, anonymous: 401 }],
    ["accounts", { admin: true, account: false, campaign: false, anonymous: 401 }],
  ])("%s admits the expected visitors", async (audience, expected) => {
    vi.stubEnv("ALINA_AVATAR_AUDIENCE", audience);
    expect(await admitted()).toEqual(expected);
  });

  it.each([
    [undefined, false],
    ["admin, Accounts", true],
    ["accounts,campaign", true],
    // A typo or a wildcard keeps the avatar closed rather than open.
    ["acounts", false],
    ["*", false],
  ])("parses %j as accounts=%s", (raw, accounts) => {
    expect(parseAlinaAudience(raw)).toEqual({ accounts });
    expect(alinaAudienceAdmits(parseAlinaAudience(raw), { signedIn: false, admin: false })).toBe(false);
  });

  it("answers 503 when the session cannot be read", async () => {
    mocks.user.mockRejectedValueOnce(new Error("db down"));
    expect(await alinaVisitor(new NextRequest("https://site.example/api/alina/config"))).toEqual({ ok: false, status: 503 });
  });
});

describe("a customer never sees the talserver's own errors (H30)", () => {
  const customer = { userId: "123", name: "Anna", admin: false };
  const post = (route: string) => new NextRequest("https://site.example" + route, {
    method: "POST", headers: { origin: "https://site.example" },
  });

  it.each([
    [Response.json({ error: "Alinas nödbroms stoppade en ny reservation. RunPod kräver 0.2 USD." }, { status: 400 }), 400],
    [Response.json({ error: "Alinas chattuppläsning är avstängd." }, { status: 409 }), 409],
    [new Response("Bad gateway", { status: 502 }), 503],
  ])("replaces a refused speech job with the neutral text (%#)", async (upstreamResponse, status) => {
    upstream.mockResolvedValue(upstreamResponse);
    const response = await forwardAlina(post("/api/alina/speech"), "/api/alina/speech", { kind: "reply", text: "Hej." }, undefined, customer);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: "Alinas röst är inte tillgänglig just nu. Hon svarar som vanligt i text." });
    expect(mocks.admin).not.toHaveBeenCalled();
    expect(upstream.mock.calls[0][1].headers.get("x-alina-owner")).toBe("account-123");
  });

  it("replaces a failed job's reason and keeps a ready job", async () => {
    const route = "/api/alina/jobs/" + "a".repeat(32) + "?wait=1";
    upstream.mockResolvedValueOnce(Response.json({ status: "failed", error: "Kontrollera RunPod. Betalstatus är okänd." }));
    const failed = await forwardAlina(new NextRequest("https://site.example" + route), route, undefined, undefined, customer);
    expect(await failed.json()).toEqual({ status: "failed", error: "Alinas röst är inte tillgänglig just nu. Hon svarar som vanligt i text." });
    upstream.mockResolvedValueOnce(Response.json({ status: "ready", timings: { method: "visemes" } }));
    const ready = await forwardAlina(new NextRequest("https://site.example" + route), route, undefined, undefined, customer);
    expect(await ready.json()).toEqual({ status: "ready", timings: { method: "visemes" } });
  });

  it("gives a customer the neutral text when the talserver cannot be reached, and the director the details", async () => {
    upstream.mockRejectedValue(new TypeError("fetch failed"));
    const forCustomer = await forwardAlina(post("/api/alina/speech"), "/api/alina/speech", { kind: "welcome" }, undefined, customer);
    expect(forCustomer.status).toBe(503);
    expect(JSON.stringify(await forCustomer.json())).not.toMatch(/RunPod|Betalstatus/);
    const forDirector = await forwardAlina(post("/api/alina/speech"), "/api/alina/speech", { kind: "welcome" }, undefined,
      { ...customer, admin: true });
    expect((await forDirector.json()).error).toContain("RunPod");
  });
});
