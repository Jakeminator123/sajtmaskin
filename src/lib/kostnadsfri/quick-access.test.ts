import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KostnadsfriPage } from "@/lib/db/services/shared";
import { acceptsQuickKey, hasUnreadableQuickDemo, isQuickMailViewToken, newQuickDemo, quickEditingPaused, quickInviteUrl, quickSessionKey, readQuickDemo, readQuickDemoForReentry, sameQuickCompany } from "./quick-access";
import { reserveQuickEdit, settleQuickEdit } from "./quick-edit";
import { prepareQuickMailTokens } from "./quick-mail-link";
import { prepareQuickSite } from "./quick-site";

const profile = { companyName: "Provkafé AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." };
function fixture() {
  const draft = newQuickDemo(prepareQuickSite(profile)!);
  const page = { id: 7, slug: "provkafe-ab", company_name: profile.companyName, status: "active", expires_at: null,
    extra_data: { quickDemo: draft, profile: { orgNumber: "556000-0000" } } } as unknown as KostnadsfriPage;
  return { draft, page };
}
beforeEach(() => { vi.stubEnv("QUICK_KOSTNADSFRI", "1"); vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "fixture-seed"); });
afterEach(() => vi.unstubAllEnvs());

describe("personal quick invite", () => {
  it("issues repeatable independent view, edit and browser-session capabilities", () => {
    const { page, draft } = fixture();
    const url = new URL(quickInviteUrl(page, draft));
    url.searchParams.set("mail_id", "1".repeat(32));
    const view = url.searchParams.get("visa"), edit = new URLSearchParams(url.hash.slice(1)).get("demo");
    expect(quickInviteUrl(page, draft)).toBe(quickInviteUrl(page, draft));
    expect(acceptsQuickKey(page, draft, view, "view")).toBe(true);
    expect(acceptsQuickKey(page, draft, view, "edit")).toBe(false);
    expect(acceptsQuickKey(page, draft, edit, "edit")).toBe(true);
    expect(acceptsQuickKey({ ...page, id: 9 }, draft, view, "view")).toBe(false);
    expect(acceptsQuickKey(page, { ...draft, nonce: "revoked" }, view, "view")).toBe(false);
    const session = quickSessionKey(page, draft, "one");
    expect(acceptsQuickKey(page, draft, session, "session", "two")).toBe(false);
  });
  it("builds links on the public app host even on a Vercel preview deployment", () => {
    const { page, draft } = fixture();
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("VERCEL_URL", "sajtmaskin-git-preview-team.vercel.app");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://preview.sajtmaskin.se");
    expect(new URL(quickInviteUrl(page, draft)).origin).toBe("https://preview.sajtmaskin.se");
  });
  it("treats only a stored 27-char mail token as the start right", () => {
    const { page, draft } = fixture();
    const mail = prepareQuickMailTokens(page, draft, { mailId: "a".repeat(32), variant: "rent" });
    const stored = mail.next!;
    const view = new URL(quickInviteUrl(page, stored)).searchParams.get("visa");
    expect(isQuickMailViewToken(page, stored, mail.view)).toBe(true);
    expect(isQuickMailViewToken(page, stored, mail.image)).toBe(false);
    expect(isQuickMailViewToken(page, draft, mail.view)).toBe(false);
    expect(isQuickMailViewToken(page, stored, view)).toBe(false);
    expect(isQuickMailViewToken(page, stored, null)).toBe(false);
  });
  it("honours expiration, opt-out, company identity and the flag", () => {
    const { page, draft } = fixture();
    expect(readQuickDemo(page)).toEqual(draft);
    expect(readQuickDemo(page, draft.expiresAt)).toBeNull();
    expect(readQuickDemo({ ...page, status: "expired" })).toBeNull();
    expect(readQuickDemo({ ...page, extra_data: { quickDemo: draft, unsubscribedAt: new Date().toISOString() } })).toBeNull();
    expect(sameQuickCompany(page, profile.companyName, "5560000000")).toBe(true);
    expect(sameQuickCompany(page, profile.companyName, "5569999999")).toBe(false);
    vi.stubEnv("QUICK_KOSTNADSFRI", "0");
    expect(readQuickDemo(page)).toBeNull();
  });
  // Återinträde (ägarbeslut 2026-12-07): a proposal that opened the builder keeps its keys.
  it("keeps the keys of a proposal that opened the builder after its time limit and the end date", () => {
    const { page, draft } = fixture();
    const marker = { version: 1, projectId: "project", chatId: "chat", initialVersionId: "seed",
      priorTextEdits: 0, expiresAt: draft.expiresAt };
    const opened = { ...page, extra_data: { ...(page.extra_data as object), quickBuilder: marker } } as KostnadsfriPage;
    const later = draft.expiresAt + 1;
    const view = new URL(quickInviteUrl(page, draft)).searchParams.get("visa");
    // The proposal itself has ended either way.
    expect(readQuickDemo(opened, later)).toBeNull();
    expect(readQuickDemo({ ...opened, status: "expired" })).toBeNull();
    // Its keys still lead back to the builder it opened.
    const kept = readQuickDemoForReentry(opened, later)!;
    expect(kept).toEqual(draft);
    expect(acceptsQuickKey(opened, kept, view, "view")).toBe(true);
    const ended = { ...opened, expires_at: new Date(0) } as KostnadsfriPage;
    expect(readQuickDemoForReentry(ended)).toEqual(draft);
    expect(readQuickDemoForReentry(ended, later)).toEqual(draft);
    // Never a proposal that was not opened, an invitation the owner closed by
    // hand (status expired), an opted-out company or with the flag off.
    expect(readQuickDemoForReentry(page, later)).toBeNull();
    expect(readQuickDemoForReentry({ ...opened, status: "expired" } as KostnadsfriPage)).toBeNull();
    expect(readQuickDemoForReentry({ ...ended, status: "expired" } as KostnadsfriPage, later)).toBeNull();
    expect(readQuickDemoForReentry({ ...opened, extra_data: { ...(opened.extra_data as object),
      unsubscribedAt: new Date().toISOString() } } as KostnadsfriPage, later)).toBeNull();
    vi.stubEnv("QUICK_KOSTNADSFRI", "0");
    expect(readQuickDemoForReentry(opened, later)).toBeNull();
  });
  it("tells a stored draft that cannot be read apart from no draft to read", () => {
    const { page, draft } = fixture();
    const broken = { ...page, extra_data: { quickDemo: { ...draft, site: { companyName: 42 } } } } as unknown as KostnadsfriPage;
    expect(readQuickDemo(broken)).toBeNull();
    expect(hasUnreadableQuickDemo(broken)).toBe(true);
    expect(hasUnreadableQuickDemo(page)).toBe(false);
    expect(hasUnreadableQuickDemo({ ...page, extra_data: {} } as KostnadsfriPage)).toBe(false);
    expect(hasUnreadableQuickDemo({ ...page, extra_data: { quickDemo: null } } as KostnadsfriPage)).toBe(false);
    expect(hasUnreadableQuickDemo({ ...broken, status: "expired" } as KostnadsfriPage)).toBe(false);
    expect(hasUnreadableQuickDemo({ ...broken, extra_data: { ...(broken.extra_data as object),
      unsubscribedAt: new Date().toISOString() } } as KostnadsfriPage)).toBe(false);
    vi.stubEnv("QUICK_KOSTNADSFRI", "0");
    expect(hasUnreadableQuickDemo(broken)).toBe(false);
  });
  it("charges successful changes once, releases failures and fences stale workers", () => {
    const { draft } = fixture();
    const a = "11111111-1111-4111-8111-111111111111", b = "22222222-2222-4222-8222-222222222222";
    const first = reserveQuickEdit(draft, "req1", a, 1).next!;
    expect(reserveQuickEdit(first, "req2", b, 2).result).toBe("busy");
    expect(settleQuickEdit(first, a)?.completed).toEqual([]);
    const later = reserveQuickEdit(first, "req1", b, 100_000).next!;
    expect(settleQuickEdit(later, a)).toBeNull();
    const saved = settleQuickEdit(later, b, { heading: "Kortare rubrik", introduction: "Kaffe och bakverk." })!;
    expect(reserveQuickEdit(saved, "req1").result).toBe("complete");
    expect(saved.site.heading).toBe("Kortare rubrik");
    const full = { ...saved, completed: ["req1", "req2", "req3"] };
    expect(reserveQuickEdit(full, "req4").result).toBe("empty");
    expect(reserveQuickEdit(full, "req3").result).toBe("complete");
    expect(reserveQuickEdit({ ...saved, attempts: 6 }, "retry").result).toBe("unavailable");
    expect(quickEditingPaused({ ...saved, attempts: 6 })).toBe(true);
    expect(quickEditingPaused({ ...first, attempts: 6 }, 500)).toBe(false);
    expect(quickEditingPaused({ ...first, attempts: 6 }, 100_000)).toBe(true);
  });
});
