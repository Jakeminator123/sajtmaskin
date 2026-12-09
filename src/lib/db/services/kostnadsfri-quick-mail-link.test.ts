import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { KostnadsfriPage } from "./shared";
import type { QuickDemo } from "@/lib/kostnadsfri/quick-access";
import { newQuickDemo, acceptsQuickKey, readQuickDemo } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { quickMailCorrelationFromView } from "@/lib/kostnadsfri/quick-mail-link";
import { sameKostnadsfriPageId } from "@/lib/kostnadsfri/page-id";

const state = vi.hoisted(() => ({ page: null as KostnadsfriPage | null, reads: 0, writes: 0, clicks: [] as unknown[] }));
// The click row (trattloggen) is written after the response; it never touches the invitation.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (fn: () => unknown) => void fn(),
}));
vi.mock("./kostnadsfri-funnel-events", () => ({
  recordKostnadsfriFunnelEvents: async (rows: unknown[]) => { state.clicks.push(...rows); return rows.length; },
}));
vi.mock("@/lib/db/client", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => { state.reads++; return [state.page]; } }) }) }) },
}));
vi.mock("./kostnadsfri-quick", () => ({
  withQuickDemo: async (slug: string, change: (page: KostnadsfriPage, draft: QuickDemo) => { result: unknown; next?: QuickDemo }) => {
    const page = state.page;
    const draft = page && readQuickDemo(page);
    if (!page || !draft || page.slug !== slug) return null;
    const { next, result } = change(page, draft);
    if (next) {
      state.writes++;
      state.page = { ...page, extra_data: { ...(page.extra_data as Record<string, unknown>), quickDemo: next } };
    }
    return result;
  },
}));
import { registerQuickMailLink, resolveQuickImageToken, resolveQuickReadToken } from "./kostnadsfri-quick-mail-link";
import { GET } from "@/app/q/[token]/route";

const trace = { mailId: "a".repeat(32), variant: "rent" } as const;
const company = { name: "Provkafé AB", email: "test@example.com", orgNumber: "5560000000" };
const slug = "provkafe-ab";

beforeEach(() => {
  vi.stubEnv("QUICK_KOSTNADSFRI", "1");
  vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "local-only-fixture");
  const draft = newQuickDemo(prepareQuickSite({ companyName: company.name, industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." })!);
  state.page = {
    id: 13, slug, company_name: company.name, contact_email: company.email, status: "active", expires_at: null,
    extra_data: { quickDemo: draft, profile: { orgNumber: company.orgNumber } },
  } as unknown as KostnadsfriPage;
  state.reads = 0;
  state.writes = 0;
  state.clicks = [];
});
afterEach(() => vi.unstubAllEnvs());

describe("short first-party mail links", () => {
  it("joins only the same positive integer across the hosted and freshly migrated schemas", () => {
    expect(sameKostnadsfriPageId("13", 13)).toBe(true);
    for (const malformed of [null, "", "013", "13.0", "13e0", -13, 13.1, 2 ** 31]) {
      expect(sameKostnadsfriPageId(malformed, malformed)).toBe(false);
      expect(sameKostnadsfriPageId(malformed, 13)).toBe(false);
    }
    expect(sameKostnadsfriPageId("13", 14)).toBe(false);
  });
  it("opens both original capabilities when pg returns the bigint page id as text", async () => {
    state.page = { ...state.page!, id: "13" } as unknown as KostnadsfriPage;
    const { view, image } = (await registerQuickMailLink(slug, company, trace))!;
    expect((await resolveQuickReadToken(view))?.page.id).toBe("13");
    expect((await resolveQuickImageToken(image))?.page.id).toBe("13");
    expect(await resolveQuickReadToken(image)).toBeNull();
    expect((await registerQuickMailLink(slug, company, trace))?.view).toBe(view);
  });
  it("recovers the same tokens on retry, separates messages and image scope, and resolves the trace only on the server", async () => {
    const one = (await registerQuickMailLink(slug, company, trace))!;
    const again = (await registerQuickMailLink(slug, company, trace))!;
    expect([again.view, again.image]).toEqual([one.view, one.image]);
    expect(state.writes).toBe(1);
    const other = (await registerQuickMailLink(slug, company, { ...trace, variant: "animated" }))!;
    expect(other.view).not.toBe(one.view);
    expect(other.image).not.toBe(one.image);
    const { page, draft } = (await resolveQuickReadToken(one.view))!;
    expect(JSON.stringify(draft.mailTraces)).not.toContain(one.view);
    expect(quickMailCorrelationFromView(one.view, page, draft)).toBe(`kostnadsfri-klick/rent/${trace.mailId}`);
    expect(quickMailCorrelationFromView(other.view, page, draft)).toBe(`kostnadsfri-klick/animated/${trace.mailId}`);
    expect(acceptsQuickKey(page, draft, one.view, "view")).toBe(true);
    expect(acceptsQuickKey(page, draft, one.view, "edit")).toBe(false);
    expect(await resolveQuickImageToken(one.view)).toBeNull();
    expect(await resolveQuickReadToken(one.image)).toBeNull();
    expect((await resolveQuickImageToken(one.image))?.page.id).toBe(page.id);
    expect(quickMailCorrelationFromView(one.image, page, draft)).toBeUndefined();
    expect(await registerQuickMailLink(slug, { ...company, orgNumber: "5569999999" }, trace)).toBeNull();
  });

  it("redirects with a read capability only and never mutates the invitation on GET", async () => {
    const { view } = (await registerQuickMailLink(slug, company, trace))!;
    const visit = (token: string) => GET(new Request("https://example.org/q/" + token), { params: Promise.resolve({ token }) });
    const response = await visit(view);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`/kostnadsfri/${slug}?visa=${view}`);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(state.writes).toBe(1);
    expect(state.clicks).toEqual([{ slug, messageId: trace.mailId, visitId: null, event: "klick" }]);
    expect((await visit("invalid")).status).toBe(404);
    expect(state.reads).toBe(1);
    expect(state.clicks).toHaveLength(1);
  });

  it("revokes both scopes for an expired, unsubscribed, reassigned or disabled invite", async () => {
    const { view, image } = (await registerQuickMailLink(slug, company, trace))!;
    const saved = state.page!;
    const draft = readQuickDemo(saved)!;
    for (const page of [
      { ...saved, status: "expired" },
      { ...saved, slug: "other-ab" },
      { ...saved, extra_data: { quickDemo: { ...draft, expiresAt: Date.now() - 1 } } },
      { ...saved, extra_data: { quickDemo: draft, unsubscribedAt: new Date().toISOString() } },
      { ...saved, extra_data: { quickDemo: { ...draft, nonce: "replaced" } } },
    ]) {
      state.page = page;
      expect(await resolveQuickReadToken(view)).toBeNull();
      expect(await resolveQuickImageToken(image)).toBeNull();
    }
    state.page = saved;
    vi.stubEnv("QUICK_KOSTNADSFRI", "0");
    expect(await resolveQuickReadToken(view)).toBeNull();
    expect(await resolveQuickImageToken(image)).toBeNull();
  });

  // Återinträde (ägarbeslut 2026-12-07): the mail link is the mail path's only key.
  it("keeps leading back to a builder the mail link opened, past the time limit and the end date", async () => {
    const { view, image } = (await registerQuickMailLink(slug, company, trace))!;
    const saved = state.page!;
    const draft = readQuickDemo(saved)!;
    const marker = { version: 1, projectId: "project", chatId: "chat", initialVersionId: "seed",
      priorTextEdits: 0, expiresAt: draft.expiresAt, origin: "mail" };
    const visit = (token: string) => GET(new Request("https://example.org/q/" + token), { params: Promise.resolve({ token }) });
    const opened = { ...saved, extra_data: { ...(saved.extra_data as object), quickBuilder: marker } };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(draft.expiresAt + 1);
      // The proposal's time limit, and the invitation's end date as well.
      for (const page of [opened, { ...opened, expires_at: new Date(0) }]) {
        state.page = page as KostnadsfriPage;
        expect((await resolveQuickReadToken(view))?.page.id).toBe(saved.id);
        expect(await resolveQuickImageToken(image)).toBeNull();
        const response = await visit(view);
        expect(response.status).toBe(307);
        expect(response.headers.get("location")).toBe(`/kostnadsfri/${slug}?visa=${view}`);
      }
      // An invitation the owner closed by hand stays closed.
      state.page = { ...opened, status: "expired" } as KostnadsfriPage;
      expect(await resolveQuickReadToken(view)).toBeNull();
      expect((await visit(view)).status).toBe(404);
      // A proposal that never opened the builder has gone, as before.
      state.page = saved;
      expect((await visit(view)).status).toBe(404);
    } finally {
      vi.useRealTimers();
    }
  });
});
