import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KostnadsfriPage } from "@/lib/db/services/shared";
import { acceptsQuickKey, newQuickDemo, quickEditingPaused, quickInviteUrl, quickSessionKey, readQuickDemo, sameQuickCompany } from "./quick-access";
import { reserveQuickEdit, settleQuickEdit } from "./quick-edit";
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
