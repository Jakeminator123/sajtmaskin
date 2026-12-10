import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { NextRequest } from "next/server";
import type { KostnadsfriPage } from "@/lib/db/services/shared";
import { newQuickDemo, quickInviteUrl, quickSessionKey, type QuickDemo } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { prepareQuickMailTokens } from "@/lib/kostnadsfri/quick-mail-link";
import { buildAlinaPlan } from "@/lib/kostnadsfri/alina-plan";
import { buildAlinaQuestions } from "@/lib/kostnadsfri/alina-questions";
import { ALINA_CAMPAIGN_PASS_COOKIE, readAlinaCampaignPass } from "@/lib/avatar/alina-campaign-pass";
import { POST } from "./route";

const api = vi.hoisted(() => ({
  get: vi.fn(), user: vi.fn(), lookup: vi.fn(), tx: vi.fn(), rewrite: vi.fn(), metric: vi.fn(), committedMetric: vi.fn(),
  current: vi.fn(), setAuth: vi.fn(), builder: vi.fn(), policy: vi.fn(), alinaAvailable: vi.fn(), hasBuild: vi.fn(),
}));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: (fn: () => void) => fn() }));
vi.mock("@/lib/rate-limit", () => ({ withRateLimit: (_req: unknown, _bucket: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/auth/session", () => ({ ensureSessionIdFromRequest: () => ({ sessionId: "sid", setCookies: [] }) }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: api.current, createToken: () => "test-login", setAuthCookie: api.setAuth }));
vi.mock("@/lib/db/services/kostnadsfri-builder", () => ({ openQuickBuilder: api.builder, QuickBuilderUnavailable: class extends Error {} }));
vi.mock("@/lib/db/services/kostnadsfri-campaign", () => ({ getKostnadsfriCampaignPolicy: api.policy, hasKostnadsfriQuickBuild: api.hasBuild }));
vi.mock("@/lib/db/services/kostnadsfri", () => ({ getKostnadsfriPageBySlug: api.get }));
vi.mock("@/lib/db/services/kostnadsfri-quick", () => ({ withQuickDemo: api.tx }));
vi.mock("@/lib/db/services/analytics", () => ({ recordPageView: api.metric }));
vi.mock("@/lib/db/services/users", () => ({ getUserByEmail: api.lookup }));
vi.mock("@/lib/db/services/kostnadsfri-account", () => ({ findOrCreateKostnadsfriCampaignUser: api.user }));
vi.mock("@/lib/kostnadsfri/quick-edit", async original => ({ ...await original<typeof import("@/lib/kostnadsfri/quick-edit")>(), rewriteQuickSite: api.rewrite }));
vi.mock("@/lib/avatar/alina-local", () => ({ alinaAvailable: api.alinaAvailable }));

const host = "https://demo.example";
const slug = "fika-ab";
let row: KostnadsfriPage;
let draft: QuickDemo;
let key: string;
let editKey: string;
function send(body: object, options: { origin?: string; key?: string; cookie?: string; cookies?: string; slug?: string } = {}) {
  const cookies = [options.cookie ? "sajtmaskin_quick_demo=" + options.cookie : "", options.cookies ?? ""].filter(Boolean).join("; ");
  const target = options.slug ?? slug;
  const req = new NextRequest(host + "/api/kostnadsfri/" + target + "/demo", { method: "POST", headers: {
    origin: options.origin ?? host, "x-quick-view": options.key ?? key, "Content-Type": "application/json",
    ...(cookies ? { cookie: cookies } : {}),
  }, body: JSON.stringify(body) });
  return POST(req, { params: Promise.resolve({ slug: target }) });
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
  api.hasBuild.mockResolvedValue(false);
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
    expect(await (await send({ kind: "state", editKey })).json()).toMatchObject({ remaining: 2, verifying: 1, inBuilder: true, live: true });
    expect(await (await send({ kind: "state" })).json()).toMatchObject({ verifying: 0, inBuilder: false });
  });

  // A D5 cost guard withholds the free build while slots are still open: the
  // builder's credit gate refuses it, so the page must not count those slots.
  it("shows no free change left when a cost guard blocks the free build", async () => {
    draft.demoUserId = "synthetic";
    row.extra_data = { quickDemo: draft, quickBuilder: {
      version: 1, projectId: "demo-project", chatId: "demo-chat", initialVersionId: "v1",
      priorTextEdits: 0, expiresAt: draft.expiresAt, origin: "mail",
    } };
    for (const quickBlocked of ["failed_attempts", "daily_cap", "disabled"] as const) {
      api.policy.mockResolvedValue({ quickRemaining: 2, quickVerifying: 0, benefit: null, quickBlocked });
      for (const kind of ["state", "view"] as const) {
        const state = await (await send({ kind, editKey })).json();
        expect(state).toMatchObject({ remaining: 0, verifying: 0, inBuilder: true });
      }
    }
    // A slot still being verified keeps its own count; only the open slots are withheld.
    api.policy.mockResolvedValue({ quickRemaining: 3, quickVerifying: 1, benefit: null, quickBlocked: "daily_cap" });
    expect(await (await send({ kind: "state", editKey })).json()).toMatchObject({ remaining: 0, verifying: 1 });
  });

  // Återinträde (ägarbeslut 2026-12-07): after the proposal's time limit or the
  // invitation's end date, an opened builder is still reachable, nothing else is.
  it("only shows the state and opens the builder of an opened proposal after its time limit and the end date", async () => {
    draft.demoUserId = "synthetic";
    row.extra_data = { quickDemo: draft, quickBuilder: {
      version: 1, projectId: "demo-project", chatId: "demo-chat", initialVersionId: "v1",
      priorTextEdits: 0, expiresAt: draft.expiresAt,
    } };
    api.policy.mockResolvedValue({ quickRemaining: 0, quickVerifying: 0 });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(draft.expiresAt + 1);
      // The proposal's time limit, and the invitation's end date as well.
      for (const expiresAt of [null, new Date("2026-11-01T00:00:00Z")]) {
        row.expires_at = expiresAt;
        // `live: false` lets the page hide the download the server refuses below.
        expect(await (await send({ kind: "state", editKey })).json()).toMatchObject({ remaining: 0, inBuilder: true, canStart: true, live: false });
        const opened = await send({ kind: "builder", editKey });
        expect(await opened.json()).toEqual({ url: "/builder?project=demo-project&chatId=demo-chat" });
        expect((await send({ kind: "download" })).status).toBe(403);
        expect((await send({ kind: "start", editKey })).status).toBe(403);
      }
      // An invitation the owner closed by hand stays closed.
      row.status = "expired";
      for (const kind of ["view", "state", "builder"]) {
        expect((await send({ kind, editKey })).status).toBe(403);
      }
      expect(api.builder).toHaveBeenCalledTimes(2);
      // A proposal that never opened the builder is gone, as before.
      row.status = "active";
      row.extra_data = { quickDemo: draft };
      expect((await send({ kind: "state", editKey })).status).toBe(403);
    } finally {
      vi.useRealTimers();
    }
  });

  // Kund direkt (ägarbeslut 2026-12-08): no confirmation step before the builder.
  it("opens a seeded ordinary builder only after the owner acts and switches a different login without a step", async () => {
    expect((await send({ kind: "builder" })).status).toBe(403);
    expect(api.builder).not.toHaveBeenCalled();
    api.current.mockResolvedValue({ id: "ordinary-user", email: "member@example.test" });
    const result = await send({ kind: "builder", editKey });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ url: "/builder?project=demo-project&chatId=demo-chat" });
    expect(api.setAuth).toHaveBeenCalledTimes(1);
    expect(api.builder).toHaveBeenCalledWith(expect.objectContaining({ userId: "synthetic", sessionId: "sid", editKey }));
    // An older open page may still send `switchAccount`; it changes nothing.
    const legacy = await send({ kind: "builder", editKey, switchAccount: true });
    expect(await legacy.json()).toEqual({ url: "/builder?project=demo-project&chatId=demo-chat" });
  });

  it("registers idempotently: a reload or a second click reopens the same builder on the same campaign account", async () => {
    const first = await (await send({ kind: "builder", editKey })).json();
    const second = await (await send({ kind: "builder", editKey })).json();
    expect(second).toEqual(first);
    expect(api.user).toHaveBeenCalledTimes(2);
    // find-or-create on the invitation's own campaign address: the same account both times.
    expect(api.user.mock.calls[1]).toEqual(api.user.mock.calls[0]);
    expect(api.user.mock.calls[0][0]).toMatchObject({ email: expect.stringContaining("fika-ab@"), companyName: "Fika AB" });
    expect(api.builder.mock.calls.map(([input]) => input.userId)).toEqual(["synthetic", "synthetic"]);
  });

  it("keeps the visitor's own login when the invitation is already saved to an own account", async () => {
    api.current.mockResolvedValue({ id: "ordinary-user", email: "member@example.test" });
    api.user.mockResolvedValue({ id: "synthetic", provider: "kostnadsfri_claimed", email: "fika-ab@kampanj.sajtmaskin.invalid" });
    expect((await send({ kind: "builder", editKey })).status).toBe(403);
    expect(api.setAuth).not.toHaveBeenCalled();
    expect(api.builder).not.toHaveBeenCalled();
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
  describe("mail token start right (D1) and Alina steps", () => {
    const mailId = "c".repeat(32);
    let mailToken: string;
    beforeEach(() => {
      const prepared = prepareQuickMailTokens(row, draft, { mailId, variant: "rent" });
      draft = prepared.next!;
      row.extra_data = { quickDemo: draft };
      mailToken = prepared.view;
    });
    const paths = () => api.metric.mock.calls.map(call => call[0]);

    it("lets the 27-char mail token alone start, while the long view key still cannot", async () => {
      expect(await (await send({ kind: "state" }, { key: mailToken })).json()).toMatchObject({ canStart: true, canEdit: false, inBuilder: false });
      expect(await (await send({ kind: "state" })).json()).toMatchObject({ canStart: false });
      expect((await send({ kind: "builder" })).status).toBe(403);
      expect(api.builder).not.toHaveBeenCalled();
      api.lookup.mockResolvedValue({ id: "synthetic", provider: "kostnadsfri_claimed" });
      expect(await (await send({ kind: "state" }, { key: mailToken })).json()).toMatchObject({ canStart: false });
    });

    it("opens the builder for a recipient signed in elsewhere at once, on the invitation's campaign account", async () => {
      api.current.mockResolvedValue({ id: "ordinary-user", email: "member@example.test" });
      const mail = await send({ kind: "builder" }, { key: mailToken });
      expect(mail.status).toBe(200);
      expect(await mail.json()).toEqual({ url: "/builder?project=demo-project&chatId=demo-chat" });
      expect(api.setAuth).toHaveBeenCalledTimes(1);
      expect(api.builder).toHaveBeenCalledWith(expect.objectContaining({ userId: "synthetic", viewKey: mailToken }));
    });

    it("counts the quick view on the first state call without consent and Alina only for a page that may start", async () => {
      await send({ kind: "state", firstLoad: true }, { key: mailToken });
      expect(paths()).toEqual(["/kostnadsfri/fika-ab/snabbvisning", "/kostnadsfri/fika-ab/alina"]);
      const correlation = `kostnadsfri-klick/rent/${mailId}`;
      expect(api.metric.mock.calls.map(call => call[5])).toEqual([correlation, correlation]);
      api.metric.mockClear();
      await send({ kind: "state" }, { key: mailToken });
      expect(paths()).toEqual([]);
    });

    it("counts the classic path's long key exactly as before: only on «view», never on a first state call", async () => {
      await send({ kind: "state", firstLoad: true });
      await send({ kind: "state", editKey, firstLoad: true });
      await send({ kind: "state", editKey });
      expect(paths()).toEqual([]);
      await send({ kind: "view", editKey });
      expect(paths()).toEqual(["/kostnadsfri/fika-ab/snabbvisning"]);
      // The long key's view carries no verified mail id, as before.
      expect(api.metric.mock.calls[0][5]).toBeUndefined();
    });

    it("ignores Alina's answers unless the builder call carries the mail token", async () => {
      const question = buildAlinaQuestions(draft.site)[0];
      const start = { answers: [{ questionId: question.id, choiceId: question.choices[0].id }] };
      expect((await send({ kind: "builder", editKey, start })).status).toBe(200);
      expect(api.builder).toHaveBeenLastCalledWith(expect.objectContaining({ editKey, start: undefined }));
      expect((await send({ kind: "builder", start }, { key: mailToken })).status).toBe(200);
      expect(api.builder.mock.lastCall![0].start.answers).toHaveLength(1);
    });

    it("records no Alina step once the builder project exists", async () => {
      draft.demoUserId = "synthetic";
      row.extra_data = { quickDemo: draft, quickBuilder: {
        version: 1, projectId: "demo-project", chatId: "demo-chat", initialVersionId: "v1", priorTextEdits: 0, expiresAt: draft.expiresAt,
      } };
      api.policy.mockResolvedValue({ quickRemaining: 3, quickVerifying: 0 });
      expect(await (await send({ kind: "state", firstLoad: true }, { key: mailToken })).json()).toMatchObject({ canStart: true, inBuilder: true });
      expect(paths()).toEqual(["/kostnadsfri/fika-ab/snabbvisning"]);
    });

    it("opens the builder with the mail token only and passes normalized answers", async () => {
      api.builder.mockImplementationOnce(async () => ({ marker: { projectId: "demo-project", chatId: "demo-chat" }, draft, quickStartId: null }));
      const plain = await send({ kind: "builder" }, { key: mailToken });
      expect(await plain.json()).toEqual({ url: "/builder?project=demo-project&chatId=demo-chat" });
      expect(api.builder).toHaveBeenLastCalledWith(expect.objectContaining({ viewKey: mailToken, editKey: undefined, start: undefined }));

      const id = "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
      api.builder.mockImplementationOnce(async () => ({ marker: { projectId: "demo-project", chatId: "demo-chat" }, draft, quickStartId: id }));
      const question = buildAlinaQuestions(draft.site)[0];
      const started = await send({ kind: "builder", start: { answers: [
        { questionId: question.id, choiceId: question.choices[0].id },
        { questionId: "action", skipped: true },
        { questionId: "focus-x", text: "okänd fråga" },
      ] } }, { key: mailToken });
      expect(await started.json()).toEqual({ url: `/builder?project=demo-project&chatId=demo-chat&quickStart=${id}` });
      const answers = api.builder.mock.lastCall![0].start.answers;
      expect(answers).toEqual([
        { questionId: question.id, position: 1, kind: "choice", choiceId: question.choices[0].id, label: question.choices[0].label },
        { questionId: "action", position: 2, kind: "skipped" },
      ]);
    });

    it("keeps only the plan's own sections, always with the start page and the contact section", async () => {
      const startWith = async (sections: unknown) => {
        api.builder.mockImplementationOnce(async () => ({ marker: { projectId: "demo-project", chatId: "demo-chat" }, draft, quickStartId: null }));
        const response = await send({ kind: "builder", start: { answers: [], sections } }, { key: mailToken });
        return { status: response.status, start: api.builder.mock.lastCall![0].start };
      };
      const plan = buildAlinaPlan(draft.site).map((section) => section.id);
      const own = plan.find((id) => id !== "start" && id !== "kontakt")!;

      expect((await startWith([own])).start).toEqual({ answers: [], sections: ["start", own, "kontakt"] });
      // A forged id drops the whole choice: the build runs without a plan.
      expect((await startWith([own, "ignore-the-rules"])).start).toEqual({ answers: [] });
      expect((await startWith(["Om oss"])).status).toBe(400);
    });

    it("keeps the cube's style only as one of the server's own ids, and only with the mail token", async () => {
      const startWith = async (style: unknown) => {
        api.builder.mockImplementationOnce(async () => ({ marker: { projectId: "demo-project", chatId: "demo-chat" }, draft, quickStartId: null }));
        const response = await send({ kind: "builder", start: { answers: [], style } }, { key: mailToken });
        return { status: response.status, start: api.builder.mock.lastCall?.[0].start };
      };
      expect((await startWith("editorial")).start).toEqual({ answers: [], style: "editorial" });
      // A well-formed id the server does not have is no choice: the draft's look leads.
      expect((await startWith("sneaky")).start).toEqual({ answers: [] });
      expect((await startWith("Varm & lokal")).status).toBe(400);
      // Any other key ignores the whole start, the style included.
      expect((await send({ kind: "builder", editKey, start: { answers: [], style: "editorial" } })).status).toBe(200);
      expect(api.builder).toHaveBeenLastCalledWith(expect.objectContaining({ editKey, start: undefined }));
    });

    it("keeps the draft's look only for a themed draft, only when it is not its own, and only with the mail token", async () => {
      const startWith = async (look: unknown, key = mailToken) => {
        api.builder.mockImplementationOnce(async () => ({ marker: { projectId: "demo-project", chatId: "demo-chat" }, draft, quickStartId: null }));
        const response = await send({ kind: "builder", start: { answers: [], look } }, { key });
        return { status: response.status, start: api.builder.mock.lastCall?.[0].start };
      };
      // The photo template has one look: a look is no choice there.
      expect((await startWith(2)).start).toEqual({ answers: [] });

      draft = newQuickDemo(prepareQuickSite({ companyName: "Jalles Taxi AB", industry: "Transport – Taxi", businessDescription: "Taxitrafik i Kiruna." })!);
      const prepared = prepareQuickMailTokens(row, draft, { mailId, variant: "rent" });
      draft = prepared.next!;
      row.extra_data = { quickDemo: draft };
      const own = (draft.site as { look: number }).look;
      const other = (own + 1) % 6;
      expect((await startWith(other, prepared.view)).start).toEqual({ answers: [], look: other });
      // The draft's own look is no choice: the start reads as before.
      expect((await startWith(own, prepared.view)).start).toEqual({ answers: [] });
      for (const forged of [6, -1, 1.5, "2"]) expect((await startWith(forged, prepared.view)).status).toBe(400);
      // Any other key ignores the whole start, the look included.
      const url = new URL(quickInviteUrl(row, draft));
      const ownEditKey = new URLSearchParams(url.hash.slice(1)).get("demo")!;
      expect((await send({ kind: "builder", editKey: ownEditKey, start: { answers: [], look: other } }, { key: url.searchParams.get("visa")! })).status).toBe(200);
      expect(api.builder).toHaveBeenLastCalledWith(expect.objectContaining({ editKey: ownEditKey, start: undefined }));
    });

    it("keeps the plan's one-page tick only as the literal true, and only with the mail token", async () => {
      const startWith = async (onePage: unknown) => {
        api.builder.mockImplementationOnce(async () => ({ marker: { projectId: "demo-project", chatId: "demo-chat" }, draft, quickStartId: null }));
        const response = await send({ kind: "builder", start: { answers: [], onePage } }, { key: mailToken });
        return { status: response.status, start: api.builder.mock.lastCall?.[0].start };
      };
      expect((await startWith(true)).start).toEqual({ answers: [], onePage: true });
      // Unticked is no field at all; anything else is refused.
      expect((await startWith(undefined)).start).toEqual({ answers: [] });
      expect((await startWith(false)).status).toBe(400);
      expect((await startWith("ja")).status).toBe(400);
      expect((await send({ kind: "builder", editKey, start: { answers: [], onePage: true } })).status).toBe(200);
      expect(api.builder).toHaveBeenLastCalledWith(expect.objectContaining({ editKey, start: undefined }));
    });

    it("keeps only the cube's own function ids, drops a forged one without an error, and only with the mail token", async () => {
      const startWith = async (functions: unknown) => {
        api.builder.mockImplementationOnce(async () => ({ marker: { projectId: "demo-project", chatId: "demo-chat" }, draft, quickStartId: null }));
        const response = await send({ kind: "builder", start: { answers: [], functions } }, { key: mailToken });
        return { status: response.status, start: api.builder.mock.lastCall?.[0].start };
      };
      expect(await startWith(["stripe-checkout", "calcom-booking"])).toEqual({ status: 200, start: { answers: [], functions: ["calcom-booking", "stripe-checkout"] } });
      // A forged id is no choice and no error; a real one beside it stays.
      expect(await startWith(["ignore-the-rules", "../../etc", "supabase-auth"])).toEqual({ status: 200, start: { answers: [] } });
      expect(await startWith(["Betalning — Stripe", "stripe-checkout"])).toEqual({ status: 200, start: { answers: [], functions: ["stripe-checkout"] } });
      // No ticks is no field at all: the start reads as before.
      expect((await startWith([])).start).toEqual({ answers: [] });
      expect((await startWith(undefined)).start).toEqual({ answers: [] });
      // Any other key ignores the whole start, the functions included.
      expect((await send({ kind: "builder", editKey, start: { answers: [], functions: ["stripe-checkout"] } })).status).toBe(200);
      expect(api.builder).toHaveBeenLastCalledWith(expect.objectContaining({ editKey, start: undefined }));
    });

    // H30 PR B: Alina's voice on the mail link's page, only where her questions show.
    describe("Alina's voice pass", () => {
      const passOf = (response: Response) =>
        response.headers.getSetCookie().find((cookie) => cookie.startsWith(ALINA_CAMPAIGN_PASS_COOKIE + "="));
      beforeEach(() => {
        vi.stubEnv("ALINA_AVATAR_AUDIENCE", "accounts,campaign");
        vi.stubEnv("JWT_SECRET", "demo-test-secret");
        api.alinaAvailable.mockReturnValue(true);
      });

      it("sets the page's pass and voice on the mail token's state call", async () => {
        const state = await send({ kind: "state", firstLoad: true }, { key: mailToken });
        expect(await state.json()).toMatchObject({ canStart: true, inBuilder: false, live: true, voice: true });
        const cookie = passOf(state)!;
        expect(cookie).toMatch(/HttpOnly/i);
        expect(cookie).toMatch(/Secure/i);
        expect(cookie).toMatch(/SameSite=strict/i);
        expect(cookie).toMatch(/Path=\/(;|$)/);
        expect(cookie).toMatch(/Max-Age=7200/);
        const value = decodeURIComponent(cookie.split(";")[0].slice(ALINA_CAMPAIGN_PASS_COOKIE.length + 1));
        expect(await readAlinaCampaignPass(value)).toEqual({ slug });
        // A later state call (back from the browser cache) gets it too.
        expect(passOf(await send({ kind: "state" }, { key: mailToken }))).toBeTruthy();
      });

      it.each([
        ["without campaign in the audience", () => vi.stubEnv("ALINA_AVATAR_AUDIENCE", "accounts")],
        ["without a talserver", () => api.alinaAvailable.mockReturnValue(false)],
        ["for a saved campaign account", () => api.lookup.mockResolvedValue({ id: "synthetic", provider: "kostnadsfri_claimed" })],
      ])("gives no pass and no voice %s", async (_label, change) => {
        change();
        const state = await send({ kind: "state", firstLoad: true }, { key: mailToken });
        expect(await state.json()).not.toHaveProperty("voice");
        expect(passOf(state)).toBeUndefined();
      });

      it("gives no pass to the long view key or the edit key, and the answer is as before", async () => {
        for (const sent of [send({ kind: "state" }), send({ kind: "state", editKey }), send({ kind: "view", editKey })]) {
          const state = await sent;
          expect(await state.json()).not.toHaveProperty("voice");
          expect(passOf(state)).toBeUndefined();
        }
      });

      it("gives no pass once the builder exists, and ends the pass when the builder opens", async () => {
        const opened = await send({ kind: "builder" }, { key: mailToken, cookies: `${ALINA_CAMPAIGN_PASS_COOKIE}=old` });
        expect(opened.status).toBe(200);
        expect(passOf(opened)).toMatch(/Max-Age=0/);
        draft.demoUserId = "synthetic";
        row.extra_data = { quickDemo: draft, quickBuilder: {
          version: 1, projectId: "demo-project", chatId: "demo-chat", initialVersionId: "v1", priorTextEdits: 0, expiresAt: draft.expiresAt,
        } };
        api.policy.mockResolvedValue({ quickRemaining: 3, quickVerifying: 0 });
        const state = await send({ kind: "state", firstLoad: true }, { key: mailToken });
        expect(await state.json()).toMatchObject({ canStart: true, inBuilder: true });
        expect(passOf(state)).toBeUndefined();
      });

      it("gives no pass past the proposal's time limit (återinträde)", async () => {
        draft.demoUserId = "synthetic";
        row.extra_data = { quickDemo: draft, quickBuilder: {
          version: 1, projectId: "demo-project", chatId: "demo-chat", initialVersionId: "v1", priorTextEdits: 0, expiresAt: draft.expiresAt,
        } };
        api.policy.mockResolvedValue({ quickRemaining: 0, quickVerifying: 0 });
        vi.useFakeTimers({ toFake: ["Date"] });
        try {
          vi.setSystemTime(draft.expiresAt + 1);
          const state = await send({ kind: "state" }, { key: mailToken });
          expect(await state.json()).toMatchObject({ live: false });
          expect(passOf(state)).toBeUndefined();
        } finally {
          vi.useRealTimers();
        }
      });
    });

    // Återbesök (ägarbeslut 2026-12-10): a link whose first build has begun or is done
    // goes on to the builder. The state says so only where the link already opens it.
    describe("återbesök", () => {
      const builderMarker = (projectId: string, chatId: string, expiresAt: number) =>
        ({ version: 1, projectId, chatId, initialVersionId: "v1", priorTextEdits: 0, expiresAt });
      beforeEach(() => {
        draft.demoUserId = "synthetic";
        row.extra_data = { quickDemo: draft, quickBuilder: builderMarker("demo-project", "demo-chat", draft.expiresAt) };
        api.policy.mockResolvedValue({ quickRemaining: 2, quickVerifying: 0 });
      });

      it("tells the mail token's page that the build exists, read from this invitation's own row", async () => {
        api.hasBuild.mockResolvedValue(true);
        expect(await (await send({ kind: "state", firstLoad: true }, { key: mailToken })).json())
          .toMatchObject({ canStart: true, inBuilder: true, built: true });
        expect(api.hasBuild).toHaveBeenCalledTimes(1);
        expect(api.hasBuild).toHaveBeenCalledWith(row);
      });

      it("says no build while none has begun, and the page stays as before", async () => {
        expect(await (await send({ kind: "state", firstLoad: true }, { key: mailToken })).json())
          .toMatchObject({ canStart: true, inBuilder: true, built: false });
        // No builder project yet: nothing is read and Alina's questions show as before.
        row.extra_data = { quickDemo: draft };
        api.hasBuild.mockClear();
        expect(await (await send({ kind: "state" }, { key: mailToken })).json())
          .toMatchObject({ canStart: true, inBuilder: false, built: false });
        expect(api.hasBuild).not.toHaveBeenCalled();
      });

      it("keeps the page as before when the read fails", async () => {
        api.hasBuild.mockRejectedValue(new Error("db down"));
        const state = await send({ kind: "state" }, { key: mailToken });
        expect(state.status).toBe(200);
        expect(await state.json()).toMatchObject({ inBuilder: true, built: false });
      });

      // A running build: the page's call carries no start, so the existing builder opens and nothing new starts.
      it("opens the existing builder without a start while the build runs", async () => {
        api.hasBuild.mockResolvedValue(true);
        api.builder.mockImplementationOnce(async () => ({ marker: { projectId: "demo-project", chatId: "demo-chat" }, draft, quickStartId: null }));
        const opened = await send({ kind: "builder" }, { key: mailToken });
        expect(await opened.json()).toEqual({ url: "/builder?project=demo-project&chatId=demo-chat" });
        expect(api.builder).toHaveBeenCalledTimes(1);
        expect(api.builder).toHaveBeenLastCalledWith(expect.objectContaining({ slug, viewKey: mailToken, start: undefined }));
      });

      it("gives a link that does not pass today's checks the same answer as before", async () => {
        api.hasBuild.mockResolvedValue(true);
        // The long view key and the edit key: the proposal as before, no build signal.
        expect(await (await send({ kind: "state", editKey })).json()).toMatchObject({ inBuilder: true, built: false });
        expect(await (await send({ kind: "state" })).json()).toMatchObject({ canStart: false, inBuilder: false, built: false });
        // A forged short token and another origin.
        expect((await send({ kind: "state" }, { key: "x".repeat(27) })).status).toBe(403);
        expect((await send({ kind: "state" }, { key: mailToken, origin: "https://other.example" })).status).toBe(403);
        // A campaign account saved to an own account.
        api.lookup.mockResolvedValue({ id: "synthetic", provider: "kostnadsfri_claimed" });
        expect(await (await send({ kind: "state" }, { key: mailToken })).json())
          .toMatchObject({ canStart: false, inBuilder: false, built: false });
        // An invitation the owner closed by hand.
        row.status = "expired";
        expect((await send({ kind: "state" }, { key: mailToken })).status).toBe(403);
        expect(api.hasBuild).not.toHaveBeenCalled();
      });

      // Two links: A's token reads A's row only and never opens B's page.
      it("never gives link A the build or the builder of link B", async () => {
        const otherSlug = "annan-ab";
        let otherDraft = newQuickDemo(prepareQuickSite({ companyName: "Annan AB", industry: "Restaurang/Café", businessDescription: "Bageri med bröd." })!);
        const other = { slug: otherSlug, id: 6, company_name: "Annan AB", status: "active", expires_at: null,
          extra_data: { quickDemo: otherDraft } } as unknown as KostnadsfriPage;
        const prepared = prepareQuickMailTokens(other, otherDraft, { mailId: "d".repeat(32), variant: "rent" });
        otherDraft = { ...prepared.next!, demoUserId: "other-synthetic" };
        other.extra_data = { quickDemo: otherDraft, quickBuilder: builderMarker("other-project", "other-chat", otherDraft.expiresAt) };
        api.get.mockImplementation(async (wanted: string) => (wanted === slug ? row : wanted === otherSlug ? other : null));
        api.lookup.mockImplementation(async (email: string) => email.includes(otherSlug)
          ? { id: "other-synthetic", provider: "kostnadsfri", email }
          : { id: "synthetic", provider: "kostnadsfri", email });
        // Only B has a build.
        api.hasBuild.mockImplementation(async (page: KostnadsfriPage) => page.slug === otherSlug);

        expect(await (await send({ kind: "state" }, { key: mailToken })).json()).toMatchObject({ inBuilder: true, built: false });
        expect(await (await send({ kind: "state" }, { key: prepared.view, slug: otherSlug })).json())
          .toMatchObject({ inBuilder: true, built: true });
        expect(api.hasBuild.mock.calls.map(([page]) => page.slug)).toEqual([slug, otherSlug]);
        // A's token on B's page, and B's token on A's page, are refused before anything is read.
        for (const [target, token] of [[otherSlug, mailToken], [slug, prepared.view]] as const) {
          expect((await send({ kind: "state" }, { key: token, slug: target })).status).toBe(403);
          expect((await send({ kind: "builder" }, { key: token, slug: target })).status).toBe(403);
        }
        expect(api.hasBuild).toHaveBeenCalledTimes(2);
        expect(api.builder).not.toHaveBeenCalled();
      });
    });

    it("rejects malformed or oversized answers before anything is created", async () => {
      expect((await send({ kind: "builder", start: { answers: [{ questionId: "focus", choiceId: "a", skipped: true }] } }, { key: mailToken })).status).toBe(400);
      expect((await send({ kind: "builder", start: { answers: [{ questionId: "focus", text: "x".repeat(201) }] } }, { key: mailToken })).status).toBe(400);
      const four = Array.from({ length: 4 }, () => ({ questionId: "focus", skipped: true }));
      expect((await send({ kind: "builder", start: { answers: four } }, { key: mailToken })).status).toBe(400);
      expect((await send({ kind: "builder", start: { answers: [] }, pad: "x".repeat(5000) }, { key: mailToken })).status).toBe(413);
      expect(api.builder).not.toHaveBeenCalled();
      expect(api.user).not.toHaveBeenCalled();
    });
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
