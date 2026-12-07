import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const { alinaUser, alinaVisitor, forwardAlina, requireAdminAccess, hosted, budget } = vi.hoisted(() => ({
  alinaUser: vi.fn(),
  alinaVisitor: vi.fn(),
  forwardAlina: vi.fn(),
  requireAdminAccess: vi.fn(),
  hosted: vi.fn(),
  budget: { charge: vi.fn(), peek: vi.fn(), record: vi.fn() },
}));
vi.mock("@/lib/avatar/alina-local", () => ({
  alinaUser,
  alinaVisitor,
  forwardAlina,
  alinaAvailable: () => true,
}));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAccess }));
vi.mock("@/lib/avatar/alina-hosted", () => ({ hostedAlina: hosted }));
vi.mock("@/lib/avatar/alina-speech-budget", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/avatar/alina-speech-budget")>()),
  chargeAlinaSpeech: budget.charge,
  peekAlinaSpeech: budget.peek,
  recordAlinaSpeech: budget.record,
}));

function post(body: object, route = "speech", origin = "http://localhost:3000") {
  const request = new NextRequest("http://localhost:3000/api/alina/" + route, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { origin },
  });
  return POST(request, { params: Promise.resolve({ path: [route] }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  forwardAlina.mockResolvedValue(NextResponse.json({ status: "ready" }));
});

it("waits for a speech job with its visitor identity and keeps media requests immediate", async () => {
  alinaUser.mockResolvedValue({ owner: "account-123" });
  const id = "a".repeat(32);
  for (const path of ["jobs", "media"]) {
    const request = new NextRequest(`http://localhost:3000/api/alina/${path}/${id}?wait=1`);
    await GET(request, { params: Promise.resolve({ path: [path, id] }) });
    const url = `/api/alina/${path}/${id}` + (path === "jobs" ? "?wait=1" : "");
    expect(forwardAlina).toHaveBeenCalledWith(request, url, undefined, "account-123");
  }
});

it("welcomes the signed-in visitor with the name from their own account", async () => {
  alinaUser.mockResolvedValue({ owner: "account-123", name: "Anna-Lisa Lind" });
  await post({ kind: "welcome", name: "Annan person" });
  expect(forwardAlina).toHaveBeenCalledWith(
    expect.anything(),
    "/api/alina/speech",
    { kind: "welcome", name: "Anna-Lisa Lind" },
    "account-123",
  );
});

it("uses a neutral welcome for guests", async () => {
  alinaUser.mockResolvedValue({ owner: undefined, name: "" });
  await post({ kind: "welcome" });
  expect(forwardAlina).toHaveBeenCalledWith(
    expect.anything(),
    "/api/alina/speech",
    { kind: "welcome", name: "" },
    undefined,
  );
});

it("passes only the elapsed time for activity and rejects future activity", async () => {
  await post({ idleForMs: 1100, text: "private draft" }, "activity");
  expect(forwardAlina).toHaveBeenCalledWith(expect.anything(), "/api/alina/activity", {
    idleForMs: 1100,
  });
  expect(alinaUser).not.toHaveBeenCalled();
  expect((await post({ idleForMs: -1 }, "activity")).status).toBe(400);
  expect(forwardAlina).toHaveBeenCalledTimes(1);
});

it("does not accept a browser-selected gateway or environment for diagnostics", async () => {
  await post({check: "accounts", gatewayUrl: "http://127.0.0.1/private", environment: "production"}, "diagnostics");
  expect(forwardAlina).toHaveBeenCalledWith(expect.anything(), "/api/alina/diagnostics", {check: "accounts"});
});

it("keeps the editor recording fixed across methods and rejects invalid tempo", async () => {
  alinaUser.mockResolvedValue({ owner: undefined, name: "" });
  const body = {kind: "reply", text: "Hej.", method: "visemes", voice: "sanna", tempo: 1.25};
  await post(body, "audition");
  expect(forwardAlina).toHaveBeenCalledWith(expect.anything(), "/api/alina/audition", body, undefined);
  expect((await post({...body, tempo: 2}, "audition")).status).toBe(400);
  expect(forwardAlina).toHaveBeenCalledTimes(1);
});

it("only an administrator can override a real session with a preview name", async () => {
  alinaUser.mockResolvedValue({ owner: "account-123", name: "Anna-Lisa Lind" });
  requireAdminAccess.mockResolvedValue({
    ok: false,
    response: NextResponse.json({}, { status: 403 }),
  });
  expect((await post({ kind: "welcome", testName: "Bo" })).status).toBe(403);
  expect(forwardAlina).not.toHaveBeenCalled();
});

describe("hosted speech for the audience in ALINA_AVATAR_AUDIENCE (H30)", () => {
  const customer = { userId: "123", name: "Anna-Lisa Lind", admin: false };
  const admin = { userId: "7", name: "Jakob", admin: true };
  const get = (route: string) => GET(new NextRequest("https://site.example/api/alina/" + route),
    { params: Promise.resolve({ path: route.split("/") }) });

  beforeEach(() => {
    hosted.mockReturnValue({ origin: "https://studio.example", token: "x".repeat(32) });
    budget.charge.mockResolvedValue({ ok: true });
    budget.peek.mockResolvedValue({ ok: true });
  });

  it.each([
    [401, "audience"],
    [403, "audience"],
    [503, "unavailable"],
  ])("answers text when the visitor is outside the audience (%i)", async (status, reason) => {
    alinaVisitor.mockResolvedValue({ ok: false, status });
    const response = await get("config");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: false, reason });
    expect(forwardAlina).not.toHaveBeenCalled();
  });

  it.each(["user_cap", "global_cap", "unavailable"])("answers text for a customer at %s", async (reason) => {
    alinaVisitor.mockResolvedValue({ ok: true, visitor: customer });
    budget.peek.mockResolvedValue({ ok: false, reason });
    const response = await get("config");
    expect(await response.json()).toEqual({ enabled: false, reason });
    expect(forwardAlina).not.toHaveBeenCalled();
  });

  it("gives a customer the talserver's settings with visemes, and text when it does not answer", async () => {
    alinaVisitor.mockResolvedValue({ ok: true, visitor: customer });
    forwardAlina.mockResolvedValueOnce(NextResponse.json({ enabled: true, method: "musetalk", voice: "sanna" }));
    const response = await get("config");
    expect(await response.json()).toEqual({ enabled: true, method: "visemes", voice: "sanna" });
    expect(forwardAlina).toHaveBeenCalledWith(expect.anything(), "/api/alina/config", undefined, undefined, customer);
    forwardAlina.mockResolvedValueOnce(NextResponse.json({ error: "RunPod" }, { status: 503 }));
    expect(await (await get("config")).json()).toEqual({ enabled: false, reason: "unavailable" });
    forwardAlina.mockResolvedValueOnce(NextResponse.json({ enabled: false, method: "visemes" }));
    expect(await (await get("config")).json()).toEqual({ enabled: false, reason: "off" });
  });

  it("forwards the director's own config unchanged and never asks the budget", async () => {
    alinaVisitor.mockResolvedValue({ ok: true, visitor: admin });
    forwardAlina.mockResolvedValueOnce(NextResponse.json({ enabled: true, method: "musetalk" }));
    expect(await (await get("config")).json()).toEqual({ enabled: true, method: "musetalk" });
    expect(budget.peek).not.toHaveBeenCalled();
  });

  it("keeps runtime, diagnostics, activity and auditions behind forwardAlina's admin gate", async () => {
    alinaUser.mockResolvedValue({ owner: undefined, name: "" });
    await get("runtime");
    await post({ check: "openai" }, "diagnostics");
    await post({ idleForMs: 0 }, "activity");
    await post({ kind: "reply", text: "Hej.", voice: "eva", tempo: 1 }, "audition");
    for (const call of forwardAlina.mock.calls) expect(call[4]).toBeUndefined();
    expect(alinaVisitor).not.toHaveBeenCalled();
  });

  it("serves a customer's own jobs and media through the admitted visitor", async () => {
    const id = "a".repeat(32);
    alinaVisitor.mockResolvedValueOnce({ ok: false, status: 403 });
    expect((await get("jobs/" + id)).status).toBe(403);
    alinaVisitor.mockResolvedValueOnce({ ok: true, visitor: customer });
    await get("media/" + id);
    expect(forwardAlina).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), "/api/alina/media/" + id, undefined, undefined, customer);
  });

  it("forces visemes for a customer, charges the reply and logs it", async () => {
    alinaVisitor.mockResolvedValue({ ok: true, visitor: customer });
    const response = await post({ kind: "reply", text: "  " + "a".repeat(21) + " ", method: "musetalk" });
    expect(response.status).toBe(200);
    expect(budget.charge).toHaveBeenCalledWith("123", 3);
    expect(forwardAlina).toHaveBeenCalledWith(expect.anything(), "/api/alina/speech",
      { kind: "reply", text: "a".repeat(21), method: "visemes" }, undefined, customer);
    expect(budget.record).toHaveBeenCalledWith({ userId: "123", text: "a".repeat(21), kind: "reply", admin: false });
  });

  it("charges a customer's welcome at the length of the first name it sends", async () => {
    alinaVisitor.mockResolvedValue({ ok: true, visitor: customer });
    await post({ kind: "welcome" });
    expect(budget.charge).toHaveBeenCalledWith("123", 6);
    expect(forwardAlina).toHaveBeenCalledWith(expect.anything(), "/api/alina/speech",
      { kind: "welcome", name: "Anna-Lisa", method: "visemes" }, undefined, customer);
  });

  // The talserver's length: Python's strip() keeps U+FEFF, which JS trim() removes.
  const talserverChars = (text: string) =>
    Array.from(text.replace(/^[\t-\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t-\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu, "")).length;

  it.each([
    ["leading", "\uFEFF".repeat(449) + "a"],
    ["trailing", "a" + "\uFEFF".repeat(449)],
    ["both", "\uFEFF".repeat(200) + " a " + "\uFEFF".repeat(249)],
  ])("sends the talserver exactly the reply it charged, even with %s BOM padding (P1)", async (_case, text) => {
    alinaVisitor.mockResolvedValue({ ok: true, visitor: customer });
    await post({ kind: "reply", text });
    const sent = forwardAlina.mock.calls[0][2] as { text: string };
    expect(budget.charge).toHaveBeenCalledWith("123", 2);
    expect(talserverChars(sent.text)).toBe(1);
  });

  it("charges a welcome with a long astral first name at the talserver's length (P1)", async () => {
    alinaVisitor.mockResolvedValue({ ok: true, visitor: { ...customer, name: "\u{20000}".repeat(46) + " Lind" } });
    await post({ kind: "welcome" });
    const sent = forwardAlina.mock.calls[0][2] as { name: string };
    expect(Array.from(sent.name)).toHaveLength(45);
    // welcome() in server.py: "Hej " + 45 code points + "! Jag heter Alina. Vad vill du skapa idag?" = 91.
    expect(budget.charge).toHaveBeenCalledWith("123", 10);
  });

  it("refuses a cross-site write before the reply is charged (P3)", async () => {
    alinaVisitor.mockResolvedValue({ ok: true, visitor: customer });
    expect((await post({ kind: "reply", text: "Hej." }, "speech", "https://elsewhere.example")).status).toBe(403);
    expect(budget.charge).not.toHaveBeenCalled();
    expect(forwardAlina).not.toHaveBeenCalled();
  });

  it.each([
    [{ kind: "reply", text: "Hej.", voice: "eva", tempo: 1 }, 403],
    [{ kind: "welcome", testName: "Bo" }, 403],
    [{ kind: "reply", text: "a".repeat(451) }, 400],
    [{ kind: "reply", text: "   " }, 400],
    [{ kind: "reply", text: 42 }, 400],
  ])("refuses a customer's director field or out-of-range text before any charge: %j", async (body, status) => {
    alinaVisitor.mockResolvedValue({ ok: true, visitor: customer });
    expect((await post(body)).status).toBe(status);
    expect(budget.charge).not.toHaveBeenCalled();
    expect(forwardAlina).not.toHaveBeenCalled();
  });

  it.each([
    ["user_cap", 429],
    ["global_cap", 429],
    ["unavailable", 503],
  ])("answers text with a neutral message at %s", async (reason, status) => {
    alinaVisitor.mockResolvedValue({ ok: true, visitor: customer });
    budget.charge.mockResolvedValue({ ok: false, reason });
    const response = await post({ kind: "reply", text: "Hej." });
    expect(response.status).toBe(status);
    const data = await response.json();
    expect(data).toEqual({ error: "Alinas röst är inte tillgänglig just nu. Hon svarar som vanligt i text.", reason });
    expect(forwardAlina).not.toHaveBeenCalled();
    expect(budget.record).not.toHaveBeenCalled();
  });

  it("lets the director keep MuseTalk, voice and test name without a charge, and logs the speech", async () => {
    alinaVisitor.mockResolvedValue({ ok: true, visitor: admin });
    await post({ kind: "welcome", testName: "Bo", method: "musetalk", voice: "eva", tempo: 1 });
    expect(forwardAlina).toHaveBeenCalledWith(expect.anything(), "/api/alina/speech",
      { kind: "welcome", name: "Bo", method: "musetalk", voice: "eva", tempo: 1 }, undefined, admin);
    expect(budget.charge).not.toHaveBeenCalled();
    expect(requireAdminAccess).not.toHaveBeenCalled();
    expect(budget.record).toHaveBeenCalledWith({ userId: "7", text: alinaWelcome("Bo"), kind: "welcome", admin: true });
  });

  it("does not log a reply the talserver refused", async () => {
    alinaVisitor.mockResolvedValue({ ok: true, visitor: customer });
    forwardAlina.mockResolvedValueOnce(NextResponse.json({ error: "neutral" }, { status: 400 }));
    expect((await post({ kind: "reply", text: "Hej." })).status).toBe(400);
    expect(budget.record).not.toHaveBeenCalled();
  });
});

function alinaWelcome(name: string) {
  return `Hej ${name}! Jag heter Alina. Vad vill du skapa idag?`;
}
