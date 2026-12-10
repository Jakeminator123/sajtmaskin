import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { NextRequest, NextResponse } from "next/server";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KostnadsfriPage } from "@/lib/db/services/shared";
import { ALINA_CAMPAIGN_PASS_COOKIE, createAlinaCampaignPass } from "@/lib/avatar/alina-campaign-pass";
import { alinaSpeechParts } from "@/lib/avatar/alina-speech-parts";
import { ALINA_SPEECH_DEFAULT_CAMPAIGN_USD, alinaSpeechCostCents } from "@/lib/avatar/alina-speech-budget";
import { buildAlinaBuildGuide, composeAlinaBuildRequest } from "@/lib/kostnadsfri/alina-build-guide";
import { ALINA_BUILD_GUIDE_VOICE_MS, ALINA_BUILD_VOICE_DONE, alinaBuildVoiceScript } from "@/lib/kostnadsfri/alina-build-voice";
import { buildPersonalAlinaStart } from "@/lib/kostnadsfri/alina-questions";
import { alinaOpeningLine, alinaVoiceScript } from "@/lib/kostnadsfri/alina-voice-lines";
import { newQuickDemo, type QuickDemo } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { GET, POST } from "./route";

const { alinaUser, alinaVisitor, forwardAlina, requireAdminAccess, hosted, budget, db } = vi.hoisted(() => ({
  alinaUser: vi.fn(),
  alinaVisitor: vi.fn(),
  forwardAlina: vi.fn(),
  requireAdminAccess: vi.fn(),
  hosted: vi.fn(),
  budget: { charge: vi.fn(), peek: vi.fn(), record: vi.fn(), campaignCharge: vi.fn(), campaignPeek: vi.fn() },
  db: { page: vi.fn() },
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
  chargeAlinaCampaignSpeech: budget.campaignCharge,
  peekAlinaCampaignSpeech: budget.campaignPeek,
}));
vi.mock("@/lib/db/services/kostnadsfri", () => ({ getKostnadsfriPageBySlug: db.page }));

/** The shipped scene's own functions (`studio.js`), as `alina-scene.test.ts` runs them. */
function sceneFunctions(...names: string[]) {
  const source = readFileSync(path.join(process.cwd(), "public/video/alina/presenter-v2/SCEN/studio.js"), "utf8");
  const parsed = ts.createSourceFile("studio.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return names.map((name) => {
    const node = parsed.statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    if (!node) throw Error(`Missing scene function: ${name}`);
    return node.getText(parsed);
  }).join("\n");
}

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
  const customer = { kind: "account", userId: "123", name: "Anna-Lisa Lind", admin: false };
  const admin = { kind: "account", userId: "7", name: "Jakob", admin: true };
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

describe("the campaign mail page's pass speaks only the page's script (H30 PR B)", () => {
  const slug = "fika-ab";
  const campaign = { kind: "campaign", slug };
  const host = "https://site.example";
  let draft: QuickDemo;
  let row: KostnadsfriPage;
  let pass: string;

  function withPass(path: string, init: { method?: string; body?: object; origin?: string; cookie?: string } = {}) {
    const headers: Record<string, string> = { cookie: `${ALINA_CAMPAIGN_PASS_COOKIE}=${init.cookie ?? pass}` };
    if (init.method === "POST") headers.origin = init.origin ?? host;
    return new NextRequest(host + "/api/alina/" + path, {
      method: init.method ?? "GET", headers, ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
  }
  const speak = (body: object, options: { origin?: string; cookie?: string } = {}) =>
    POST(withPass("speech", { method: "POST", body, ...options }), { params: Promise.resolve({ path: ["speech"] }) });
  const read = (route: string, cookie?: string) =>
    GET(withPass(route, { cookie }), { params: Promise.resolve({ path: route.split("/") }) });
  const script = () => buildPersonalAlinaStart(draft.site, row);
  const opening = () => alinaOpeningLine(script(), true);

  beforeEach(async () => {
    vi.stubEnv("JWT_SECRET", "route-test-secret");
    vi.stubEnv("ALINA_AVATAR_AUDIENCE", "campaign");
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "local-test-seed");
    hosted.mockReturnValue({ origin: "https://studio.example", token: "x".repeat(32) });
    // An anonymous visitor: no account is admitted.
    alinaVisitor.mockResolvedValue({ ok: false, status: 401 });
    budget.campaignCharge.mockResolvedValue({ ok: true });
    budget.campaignPeek.mockResolvedValue({ ok: true });
    draft = newQuickDemo(prepareQuickSite({ companyName: "Fika AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." })!);
    row = { slug, id: 5, company_name: "Fika AB", contact_name: "Jakob Eberg", status: "active", expires_at: null,
      extra_data: { quickDemo: draft } } as unknown as KostnadsfriPage;
    // Only the pass's own page exists: a lookup of any other slug finds nothing.
    db.page.mockImplementation(async (wanted: string) => (wanted === slug ? row : null));
    pass = (await createAlinaCampaignPass(slug))!;
  });
  afterEach(() => vi.unstubAllEnvs());

  it("answers as today without campaign in the audience, even with a valid pass", async () => {
    vi.stubEnv("ALINA_AVATAR_AUDIENCE", "accounts");
    expect((await speak({ kind: "reply", text: opening() })).status).toBe(401);
    expect(await (await read("config")).json()).toEqual({ enabled: false, reason: "audience" });
    expect((await read("jobs/" + "a".repeat(32))).status).toBe(401);
    expect(budget.campaignCharge).not.toHaveBeenCalled();
    expect(budget.campaignPeek).not.toHaveBeenCalled();
    expect(forwardAlina).not.toHaveBeenCalled();
  });

  it("says every part of the page's script with visemes as campaign-<slug>, charged to the page", async () => {
    expect(opening()).toContain("Hej Jakob, jag är Alina. Först har jag bara");
    const parts = alinaVoiceScript(script()).flatMap(alinaSpeechParts);
    for (const text of parts) {
      forwardAlina.mockClear();
      const response = await speak({ kind: "reply", text: "  " + text + " ", method: "visemes", owner: "account-7" });
      expect(response.status).toBe(200);
      expect(forwardAlina).toHaveBeenCalledExactlyOnceWith(expect.anything(), "/api/alina/speech",
        { kind: "reply", text, method: "visemes" }, undefined, campaign);
      expect(budget.campaignCharge).toHaveBeenLastCalledWith(slug, Math.max(2, Math.ceil(Array.from(text).length / 10)));
      expect(budget.record).toHaveBeenLastCalledWith({ campaign: slug, text, kind: "reply", admin: false });
    }
    expect(budget.campaignCharge).toHaveBeenCalledTimes(parts.length);
    expect(db.page.mock.calls.every(([wanted]) => wanted === slug)).toBe(true);
    expect(budget.charge).not.toHaveBeenCalled();
    expect(requireAdminAccess).not.toHaveBeenCalled();
  });

  it.each([
    // A line outside the script: only that line is refused (`reason: "script"`).
    ["free text", { kind: "reply", text: "Köp aktier nu." }, 403, "script"],
    ["another visitor's greeting", { kind: "reply", text: "Hej Anna, jag är Alina." }, 403, "script"],
    ["the welcome", { kind: "welcome" }, 403, undefined],
    ["a voice and tempo", { kind: "reply", text: "Vad ska besökarna se först?", voice: "eva", tempo: 1 }, 403, undefined],
    ["a test name", { kind: "reply", text: "Vad ska besökarna se först?", testName: "Bo" }, 403, undefined],
    ["MuseTalk", { kind: "reply", text: "Vad ska besökarna se först?", method: "musetalk" }, 403, undefined],
    ["a text that is not a string", { kind: "reply", text: 42 }, 400, undefined],
  ])("refuses %s before any charge", async (_label, body, status, reason) => {
    const response = await speak(body);
    expect(response.status).toBe(status);
    expect((await response.json()).reason).toBe(reason);
    expect(budget.campaignCharge).not.toHaveBeenCalled();
    expect(forwardAlina).not.toHaveBeenCalled();
    expect(budget.record).not.toHaveBeenCalled();
  });

  it("refuses a cross-site write before the reply is charged", async () => {
    expect((await speak({ kind: "reply", text: "Vad ska besökarna se först?" }, { origin: "https://elsewhere.example" })).status).toBe(403);
    expect(budget.campaignCharge).not.toHaveBeenCalled();
  });

  it("refuses another page's real opening line: the script is read from the pass's own page", async () => {
    const otherDraft = newQuickDemo(prepareQuickSite({ companyName: "Bageri AB", industry: "Restaurang/Café", businessDescription: "Bageri med surdegsbröd." })!);
    const other = { ...row, slug: "bageri-ab", id: 6, company_name: "Bageri AB", contact_name: "Anna Berg",
      extra_data: { quickDemo: otherDraft } } as unknown as KostnadsfriPage;
    db.page.mockImplementation(async (wanted: string) => (wanted === slug ? row : wanted === other.slug ? other : null));
    // The first speech request of page B's opening line, as its scene sends it.
    const theirs = alinaSpeechParts(alinaOpeningLine(buildPersonalAlinaStart(otherDraft.site, other), true))[0]!;
    expect(theirs).toContain("Hej Anna, jag är Alina.");
    expect(alinaVoiceScript(script()).flatMap(alinaSpeechParts)).not.toContain(theirs);
    // Page A's pass: page B's line is not in page A's script.
    expect((await speak({ kind: "reply", text: theirs })).status).toBe(403);
    expect(db.page).toHaveBeenCalledExactlyOnceWith(slug);
    expect(budget.campaignCharge).not.toHaveBeenCalled();
    // Page B's own pass says it, charged to page B.
    const response = await speak({ kind: "reply", text: theirs }, { cookie: (await createAlinaCampaignPass(other.slug))! });
    expect(response.status).toBe(200);
    expect(db.page).toHaveBeenLastCalledWith(other.slug);
    expect(budget.campaignCharge).toHaveBeenCalledExactlyOnceWith(other.slug, expect.any(Number));
  });

  it.each([
    ["an expired pass", async () => (await createAlinaCampaignPass(slug, Date.now() - 3 * 60 * 60 * 1000))!],
    ["a pass from another secret", async () => {
      vi.stubEnv("JWT_SECRET", "other-secret");
      const foreign = (await createAlinaCampaignPass(slug))!;
      vi.stubEnv("JWT_SECRET", "route-test-secret");
      return foreign;
    }],
    ["garbage", async () => "nope.nope"],
  ])("answers as for any anonymous visitor with %s", async (_label, make) => {
    const cookie = await make();
    expect((await speak({ kind: "reply", text: opening() }, { cookie })).status).toBe(401);
    expect(await (await read("config", cookie)).json()).toEqual({ enabled: false, reason: "audience" });
    expect((await read("media/" + "a".repeat(32), cookie)).status).toBe(401);
    expect(budget.campaignCharge).not.toHaveBeenCalled();
    expect(forwardAlina).not.toHaveBeenCalled();
  });

  it.each([
    ["past its time limit", () => { draft.expiresAt = Date.now() - 1000; }],
    ["unsubscribed", () => { row.extra_data = { quickDemo: draft, unsubscribedAt: "2026-12-01T00:00:00Z" }; }],
    ["past the invitation's end date", () => { row.status = "expired" as KostnadsfriPage["status"]; }],
    ["already open in the builder", () => { row.extra_data = { quickDemo: draft, quickBuilder: { version: 1 } }; }],
    ["gone", () => db.page.mockResolvedValue(null)],
  ])("refuses the script of a proposal that is %s, before any charge", async (_label, change) => {
    change();
    const response = await speak({ kind: "reply", text: opening() });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Alinas röst är inte tillgänglig just nu. Hon svarar som vanligt i text." });
    expect(budget.campaignCharge).not.toHaveBeenCalled();
    expect(forwardAlina).not.toHaveBeenCalled();
  });

  it("answers text when the page's database cannot be read", async () => {
    db.page.mockRejectedValue(new Error("db down"));
    expect((await speak({ kind: "reply", text: opening() })).status).toBe(503);
    expect(budget.campaignCharge).not.toHaveBeenCalled();
  });

  it.each([
    ["campaign_cap", 429],
    ["global_cap", 429],
    ["unavailable", 503],
  ])("answers the neutral text at %s", async (reason, status) => {
    budget.campaignCharge.mockResolvedValue({ ok: false, reason });
    const response = await speak({ kind: "reply", text: opening() });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: "Alinas röst är inte tillgänglig just nu. Hon svarar som vanligt i text.", reason });
    expect(forwardAlina).not.toHaveBeenCalled();
    expect(budget.record).not.toHaveBeenCalled();
  });

  it("gives the scene the talserver's settings with visemes, and text at a cap", async () => {
    forwardAlina.mockResolvedValueOnce(NextResponse.json({ enabled: true, method: "musetalk", voice: "sanna" }));
    expect(await (await read("config")).json()).toEqual({ enabled: true, method: "visemes", voice: "sanna" });
    expect(forwardAlina).toHaveBeenCalledWith(expect.anything(), "/api/alina/config", undefined, undefined, campaign);
    expect(budget.campaignPeek).toHaveBeenCalledWith(slug);
    for (const reason of ["campaign_cap", "global_cap", "unavailable"]) {
      budget.campaignPeek.mockResolvedValueOnce({ ok: false, reason });
      expect(await (await read("config")).json()).toEqual({ enabled: false, reason });
    }
    expect(budget.peek).not.toHaveBeenCalled();
  });

  it("reads only the page's own jobs and media as campaign-<slug>", async () => {
    const id = "b".repeat(32);
    await read("jobs/" + id);
    await read("media/" + id);
    expect(forwardAlina.mock.calls.map((call) => [call[1], call[4]])).toEqual([
      ["/api/alina/jobs/" + id, campaign],
      ["/api/alina/media/" + id, campaign],
    ]);
  });

  it("keeps an admin and an admitted account on PR A's path even with a pass", async () => {
    const account = { kind: "account", userId: "123", name: "Anna", admin: false };
    alinaVisitor.mockResolvedValue({ ok: true, visitor: account });
    budget.charge.mockResolvedValue({ ok: true });
    await speak({ kind: "reply", text: "Fri text från ett konto." });
    expect(budget.charge).toHaveBeenCalledWith("123", 3);
    expect(forwardAlina).toHaveBeenLastCalledWith(expect.anything(), "/api/alina/speech",
      { kind: "reply", text: "Fri text från ett konto.", method: "visemes" }, undefined, account);
    const admin = { kind: "account", userId: "7", name: "Jakob", admin: true };
    alinaVisitor.mockResolvedValue({ ok: true, visitor: admin });
    await speak({ kind: "reply", text: "Vad som helst.", method: "musetalk" });
    expect(forwardAlina).toHaveBeenLastCalledWith(expect.anything(), "/api/alina/speech",
      { kind: "reply", text: "Vad som helst.", method: "musetalk" }, undefined, admin);
    expect(budget.campaignCharge).not.toHaveBeenCalled();
    expect(db.page).not.toHaveBeenCalled();
  });

  describe("in the builder: the build guide's lines for the page's own first build (J2)", () => {
    const ownWords = "Vi bakar allt själva på natten.";
    const answers = [
      { questionId: "action", position: 1, kind: "choice", choiceId: "boka", label: "Boka bord" },
      { questionId: "edge", position: 2, kind: "text", text: ownWords },
    ] as const;
    let started: number;

    function inBuilder(change: { started?: number; marker?: object; record?: object } = {}) {
      started = change.started ?? Date.now() - 60_000;
      row.extra_data = {
        quickDemo: draft,
        quickBuilder: { version: 1, projectId: "p1", chatId: "c1", initialVersionId: "v1", priorTextEdits: 0,
          expiresAt: Date.now() + 24 * 60 * 60 * 1000, ...change.marker },
        quickStart: { version: 1, id: "12345678-1234-4234-8234-123456789abc", projectId: "p1", chatId: "c1",
          initialVersionId: "v1", answers, createdAt: started - 5_000, consumedAt: started, firstConsumedAt: started,
          ...change.record },
      };
    }
    const guide = () => buildAlinaBuildGuide({ site: draft.site, answers: [...answers] });
    const parts = () => alinaBuildVoiceScript(guide()).flatMap(alinaSpeechParts);

    it("says every part of the guide's script, charged to the page, while the first build is fresh", async () => {
      inBuilder();
      expect(parts().length).toBeGreaterThan(5);
      for (const text of parts()) {
        forwardAlina.mockClear();
        expect((await speak({ kind: "reply", text })).status).toBe(200);
        expect(forwardAlina).toHaveBeenCalledExactlyOnceWith(expect.anything(), "/api/alina/speech",
          { kind: "reply", text, method: "visemes" }, undefined, campaign);
        expect(budget.campaignCharge).toHaveBeenLastCalledWith(slug, Math.max(2, Math.ceil(Array.from(text).length / 10)));
      }
      expect(budget.charge).not.toHaveBeenCalled();
    });

    it("fits the mail page's script and the guide's whole script in the page's default daily cap", () => {
      const cost = (texts: string[]) => texts.reduce((sum, text) => sum + alinaSpeechCostCents(text), 0);
      const mailPage = cost(alinaVoiceScript(script()).flatMap(alinaSpeechParts));
      // `ALINA_CAMPAIGN_PAGE_DAILY_USD` defaults to 1 USD: no new cap, and both pages' lines fit in it.
      expect(mailPage + cost(parts())).toBeLessThanOrEqual(ALINA_SPEECH_DEFAULT_CAMPAIGN_USD * 100);
    });

    it.each([
      ["the mail page's script", () => opening()],
      ["the customer's own words from the mail page", () => ownWords],
      ["an answer from the card", () => "Ring 070-111 22 33"],
      ["the composed proposal", () => composeAlinaBuildRequest(guide(), { goalId: guide().goals[0]!.id, questions: {}, step: 0 })!],
      ["a tip from the card", () => `${guide().tips[0]!.title}. ${guide().tips[0]!.text}`],
      ["free text", () => "Köp aktier nu."],
    ])("refuses %s in the builder before any charge", async (_label, text) => {
      inBuilder();
      const response = await speak({ kind: "reply", text: text() });
      expect(response.status).toBe(403);
      // Only this line: the page still has the guide's script (Bugbot #2096).
      expect(await response.json()).toEqual({ error: "Alinas röst är inte tillgänglig just nu. Hon svarar som vanligt i text.", reason: "script" });
      expect(budget.campaignCharge).not.toHaveBeenCalled();
      expect(forwardAlina).not.toHaveBeenCalled();
    });

    it.each([
      ["once the first build is older than the window", () => inBuilder({ started: Date.now() - ALINA_BUILD_GUIDE_VOICE_MS - 1000 })],
      ["before the start has been consumed", () => inBuilder({ record: { consumedAt: null, firstConsumedAt: undefined } })],
      ["while a start is handed back", () => inBuilder({ record: { consumedAt: null } })],
      ["without a start record", () => {
        inBuilder();
        delete (row.extra_data as Record<string, unknown>).quickStart;
      }],
      ["after the free changes have ended", () => inBuilder({ marker: { expiresAt: Date.now() - 1000 } })],
      ["with a broken builder marker", () => inBuilder({ marker: { version: 2 } })],
      ["when the proposal is gone", () => {
        inBuilder();
        draft.expiresAt = Date.now() - 1000;
      }],
    ])("refuses the guide's lines %s", async (_label, setup) => {
      setup();
      const text = alinaSpeechParts(alinaBuildVoiceScript(guide())[0]!)[0]!;
      const response = await speak({ kind: "reply", text });
      expect(response.status).toBe(403);
      // No script left: no `reason: "script"`, so the scene goes back to text.
      expect(await response.json()).toEqual({ error: "Alinas röst är inte tillgänglig just nu. Hon svarar som vanligt i text." });
      expect(budget.campaignCharge).not.toHaveBeenCalled();
    });

    it("keeps the scene after a chat reply the pass may not say: the done line is still said (Bugbot #2096)", async () => {
      inBuilder();
      forwardAlina.mockImplementation(async (_request, _path, body: { text: string }) =>
        NextResponse.json({ status: "ready", text: body.text }));
      const unavailable = vi.fn();
      const readySpeech: Array<{ text: string }> = [];
      // The shipped scene's request queue; this route is its only way out.
      const scene = {
        fetch: (_url: string, init: RequestInit) => speak(JSON.parse(String(init.body))),
        config: { enabled: true, method: "visemes" }, connected: true, epoch: 0, readySpeech, phase: "A-IDLE",
        editing: false, speechParts: alinaSpeechParts, el: () => ({ textContent: "" }), unavailable,
        reportBusy: vi.fn(), showTranscript: vi.fn(), markActivity: vi.fn(), speakReady: vi.fn(),
      };
      const queueSpeech = runInNewContext(sceneFunctions("api", "queueSpeech") + "\nqueueSpeech;", scene) as
        (body: { kind: string; text: string }) => Promise<boolean>;

      // The builder's chat answers while the pass is valid: that reply is not in the guide's script.
      expect(await queueSpeech({ kind: "reply", text: "Klart! Jag har byggt en första version med meny och bokning." })).toBe(false);
      expect(budget.campaignCharge).not.toHaveBeenCalled();
      expect(unavailable).not.toHaveBeenCalled();
      // The card's done line comes next and is said, charged to the page.
      expect(await queueSpeech({ kind: "reply", text: ALINA_BUILD_VOICE_DONE })).toBe(true);
      expect(forwardAlina).toHaveBeenCalledExactlyOnceWith(expect.anything(), "/api/alina/speech",
        { kind: "reply", text: ALINA_BUILD_VOICE_DONE, method: "visemes" }, undefined, campaign);
      expect(readySpeech).toMatchObject([{ text: ALINA_BUILD_VOICE_DONE }]);
      expect(unavailable).not.toHaveBeenCalled();
      // Unchanged (H30): at the page's cap the scene goes back to text.
      budget.campaignCharge.mockResolvedValueOnce({ ok: false, reason: "campaign_cap" });
      expect(await queueSpeech({ kind: "reply", text: ALINA_BUILD_VOICE_DONE })).toBe(false);
      expect(unavailable).toHaveBeenCalledOnce();
    });

    it("counts the window from the start that runs now, also when an earlier start was handed back", async () => {
      inBuilder({ record: { firstConsumedAt: Date.now() - ALINA_BUILD_GUIDE_VOICE_MS - 60_000 } });
      expect((await speak({ kind: "reply", text: parts()[0]! })).status).toBe(200);
      // The done line said late in the window: still the same build.
      inBuilder({ started: Date.now() - ALINA_BUILD_GUIDE_VOICE_MS + 60_000 });
      expect((await speak({ kind: "reply", text: parts().at(-1)! })).status).toBe(200);
    });

    it("reads the guide from the pass's own page: another page's first build lends it nothing", async () => {
      inBuilder();
      const other = { ...row, slug: "bageri-ab", id: 6, extra_data: { quickDemo: draft } } as unknown as KostnadsfriPage;
      db.page.mockImplementation(async (wanted: string) => (wanted === slug ? other : row));
      expect((await speak({ kind: "reply", text: parts()[0]! })).status).toBe(403);
      expect(db.page).toHaveBeenCalledExactlyOnceWith(slug);
    });
  });
});
