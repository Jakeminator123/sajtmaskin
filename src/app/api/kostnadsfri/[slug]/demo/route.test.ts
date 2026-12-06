import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import type { KostnadsfriPage } from "@/lib/db/services/shared";
import { newQuickDemo, quickInviteUrl, quickSessionKey, type QuickDemo } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { POST } from "./route";

const api = vi.hoisted(() => ({
  get: vi.fn(), user: vi.fn(), lookup: vi.fn(), tx: vi.fn(), rewrite: vi.fn(), metric: vi.fn(), committedMetric: vi.fn(),
  current: vi.fn(), setAuth: vi.fn(), builder: vi.fn(), policy: vi.fn(),
}));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: (fn: () => void) => fn() }));
vi.mock("@/lib/rate-limit", () => ({ withRateLimit: (_req: unknown, _bucket: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/auth/session", () => ({ ensureSessionIdFromRequest: () => ({ sessionId: "sid", setCookies: [] }) }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: api.current, createToken: () => "test-login", setAuthCookie: api.setAuth }));
vi.mock("@/lib/db/services/kostnadsfri-builder", () => ({ openQuickBuilder: api.builder, QuickBuilderUnavailable: class extends Error {} }));
vi.mock("@/lib/db/services/kostnadsfri-campaign", () => ({ getKostnadsfriCampaignPolicy: api.policy }));
vi.mock("@/lib/db/services/kostnadsfri", () => ({ getKostnadsfriPageBySlug: api.get }));
vi.mock("@/lib/db/services/kostnadsfri-quick", () => ({ withQuickDemo: api.tx }));
vi.mock("@/lib/db/services/analytics", () => ({ recordPageView: api.metric }));
vi.mock("@/lib/db/services/users", () => ({ getUserByEmail: api.lookup }));
vi.mock("@/lib/db/services/kostnadsfri-account", () => ({ findOrCreateKostnadsfriCampaignUser: api.user }));
vi.mock("@/lib/kostnadsfri/quick-edit", async original => ({ ...await original<typeof import("@/lib/kostnadsfri/quick-edit")>(), rewriteQuickSite: api.rewrite }));

const host = "https://demo.example";
const slug = "fika-ab";
const path = "/api/kostnadsfri/" + slug + "/demo";
let row: KostnadsfriPage;
let draft: QuickDemo;
let key: string;
let editKey: string;
function send(body: object, options: { origin?: string; key?: string; cookie?: string } = {}) {
  const req = new NextRequest(host + path, { method: "POST", headers: {
    origin: options.origin ?? host, "x-quick-view": options.key ?? key, "Content-Type": "application/json",
    ...(options.cookie ? { cookie: "sajtmaskin_quick_demo=" + options.cookie } : {}),
  }, body: JSON.stringify(body) });
  return POST(req, { params: Promise.resolve({ slug }) });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("QUICK_KOSTNADSFRI", "1"); vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "local-test-seed");
  draft = newQuickDemo(prepareQuickSite({ companyName: "Fika AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." })!);
  row = { slug, id: 5, company_name: "Fika AB", status: "active", expires_at: null, extra_data: { quickDemo: draft } } as unknown as KostnadsfriPage;
  const url = new URL(quickInviteUrl(row, draft));
  key = url.searchParams.get("visa")!; editKey = new URLSearchParams(url.hash.slice(1)).get("demo")!;
  api.get.mockResolvedValue(row);
  const user = { id: "synthetic", provider: "kostnadsfri", email: "fika-ab@kampanj.sajtmaskin.invalid" };
  api.current.mockResolvedValue(null);
  api.builder.mockImplementation(async () => ({ marker: { projectId: "demo-project", chatId: "demo-chat" }, draft }));
  api.user.mockResolvedValue(user); api.lookup.mockResolvedValue(user);
  api.tx.mockImplementation(async (_slug, change, ownerId) => {
    if (ownerId) {
      const current = await api.lookup(ownerId);
      if (current?.id !== ownerId || current?.provider !== "kostnadsfri") return null;
    }
    const output = change(row, draft);
    if (output.event) api.committedMetric(output.event.kind, output.event.userId);
    if (output.next) { draft = output.next; row.extra_data = { quickDemo: draft }; }
    return output.result;
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("private demo endpoint", () => {
  it("shows the owner's confirmed remaining turns and the subset still being verified", async () => {
    draft.demoUserId = "synthetic";
    row.extra_data = { quickDemo: draft, quickBuilder: {
      version: 1, projectId: "demo-project", chatId: "demo-chat", initialVersionId: "v1",
      priorTextEdits: 0, expiresAt: draft.expiresAt,
    } };
    api.policy.mockResolvedValue({ quickRemaining: 2, quickVerifying: 1 });
    expect(await (await send({ kind: "state", editKey })).json()).toMatchObject({ remaining: 2, verifying: 1, inBuilder: true });
    expect(await (await send({ kind: "state" })).json()).toMatchObject({ verifying: 0, inBuilder: false });
  });

  it("opens a seeded ordinary builder only after the owner acts and preserves a different login until confirmed", async () => {
    expect((await send({ kind: "builder" })).status).toBe(403);
    expect(api.builder).not.toHaveBeenCalled();
    api.current.mockResolvedValue({ id: "ordinary-user", email: "member@example.test" });
    expect(await (await send({ kind: "builder", editKey })).json()).toMatchObject({ requiresAccountSwitch: true });
    expect(api.setAuth).not.toHaveBeenCalled();
    const result = await send({ kind: "builder", editKey, switchAccount: true });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ url: "/builder?project=demo-project&chatId=demo-chat" });
    expect(api.setAuth).toHaveBeenCalledTimes(1);
    expect(api.builder).toHaveBeenCalledWith(expect.objectContaining({ userId: "synthetic", sessionId: "sid", editKey }));
  });
  it("separates passive view, download and edit, and excludes credentials from the HTML", async () => {
    const state = await send({ kind: "state" });
    expect(await state.json()).toMatchObject({ remaining: 3, canEdit: false });
    expect(api.metric).not.toHaveBeenCalled();
    expect(await (await send({ kind: "view" })).json()).toMatchObject({ remaining: 3 });
    expect(api.metric.mock.calls.map(row => row[0])).toContain("/kostnadsfri/fika-ab/snabbvisning");
    const file = await send({ kind: "download" });
    expect(file.headers.get("Content-Disposition")).toContain("fika-ab.html");
    const content = await file.text();
    expect(content).toContain("Fika AB"); expect(content).not.toContain(key); expect(content).not.toContain(editKey);
    expect((await send({ kind: "start", editKey: key })).status).toBe(403);
    expect((await send({ kind: "download" }, { origin: "https://other.example" })).status).toBe(403);
    expect(api.user).not.toHaveBeenCalled();
    expect(api.rewrite).not.toHaveBeenCalled();
  });
  it("activates a demo without general auth and debits only saved, distinct edits", async () => {
    const started = await send({ kind: "start", editKey });
    expect(started.status).toBe(200);
    expect(started.headers.get("Set-Cookie")).toContain("HttpOnly");
    expect(started.headers.get("Set-Cookie")).not.toContain("sajtmaskin_auth");
    const cookie = quickSessionKey(row, draft, "sid");
    const command = { kind: "edit", id: crypto.randomUUID(), wish: "Gör rubriken kortare" };
    expect((await send(command)).status).toBe(403);
    api.rewrite.mockRejectedValueOnce(new Error("provider unavailable"));
    expect((await send(command, { cookie })).status).toBe(503);
    expect(draft.completed).toHaveLength(0);
    api.rewrite.mockResolvedValue({ heading: "Kaffe och bakverk", introduction: "Här serveras kaffe och bakverk." });
    expect(await (await send(command, { cookie })).json()).toMatchObject({ remaining: 2 });
    expect(await (await send(command, { cookie })).json()).toMatchObject({ remaining: 2 });
    expect(api.rewrite).toHaveBeenCalledTimes(2);
    await send({ ...command, id: crypto.randomUUID() }, { cookie });
    await send({ ...command, id: crypto.randomUUID() }, { cookie });
    expect((await send({ ...command, id: crypto.randomUUID() }, { cookie })).status).toBe(409);
    expect(api.committedMetric.mock.calls.map(([kind]) => kind)).toEqual(["demokonto", "demoonskemal", "demofel",
      "demoonskemal", "demoandring", "demoonskemal", "demoandring", "demoonskemal", "demoandring"]);
    api.lookup.mockResolvedValueOnce({ id: "synthetic", provider: "claimed" });
    expect((await send(command, { cookie })).status).toBe(403);
  });
  it("keeps downloads anonymous after a claim and attributes the active owner's download once", async () => {
    expect(await (await send({ kind: "state", editKey })).json()).toMatchObject({ canStart: true, canEdit: false });
    await send({ kind: "start", editKey });
    const cookie = quickSessionKey(row, draft, "sid");
    expect(await (await send({ kind: "state" }, { cookie })).json()).toMatchObject({ canStart: false, canEdit: true });
    expect((await send({ kind: "download" }, { cookie })).status).toBe(200);
    await vi.waitFor(() => expect(api.committedMetric).toHaveBeenCalledWith("nedladdning", "synthetic"));
    expect(api.metric).not.toHaveBeenCalled();

    api.lookup.mockResolvedValue({ id: "synthetic", provider: "kostnadsfri_claimed" });
    expect(await (await send({ kind: "view", editKey }, { cookie })).json()).toMatchObject({ canStart: false, canEdit: false });
    expect(await (await send({ kind: "state" }, { cookie })).json()).toMatchObject({ canEdit: false });
    const download = await send({ kind: "download" }, { cookie });
    expect(await download.text()).toContain("Fika AB");
    expect((await send({ kind: "download" })).status).toBe(200);
    await vi.waitFor(() => {
      const downloads = api.metric.mock.calls.filter(([path]) => path.endsWith("/nedladdning"));
      expect(downloads.map(call => call[2])).toEqual([undefined, undefined]);
    });
    expect(api.committedMetric.mock.calls.filter(([name]) => name === "nedladdning")).toHaveLength(1);
    expect(api.rewrite).not.toHaveBeenCalled();
  });
  it("requires the invite's current campaign account for the edit controls", async () => {
    await send({ kind: "start", editKey });
    const cookie = quickSessionKey(row, draft, "sid");
    api.lookup.mockResolvedValue({ id: "other-user", provider: "kostnadsfri" });
    expect(await (await send({ kind: "state", editKey }, { cookie })).json()).toMatchObject({ canEdit: false, canStart: false });
    api.lookup.mockResolvedValue(null);
    expect(await (await send({ kind: "state", editKey }, { cookie })).json()).toMatchObject({ canEdit: false, canStart: false });
  });
  it("does not apply a pending rewrite once the demo owner has been transferred", async () => {
    await send({ kind: "start", editKey });
    const cookie = quickSessionKey(row, draft, "sid");
    api.rewrite.mockImplementationOnce(async () => {
      api.lookup.mockResolvedValue({ provider: "claimed" });
      return { heading: "Text från föregående ägare", introduction: "Ska aldrig sparas." };
    });
    const res = await send({ kind: "edit", id: crypto.randomUUID(), wish: "Kortare text" }, { cookie });
    expect(res.status).not.toBe(200);
    expect(draft.site.heading).not.toContain("föregående");
    expect(draft.completed).toHaveLength(0);
  });
});
