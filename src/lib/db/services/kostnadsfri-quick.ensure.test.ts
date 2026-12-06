import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KostnadsfriPage } from "./shared";
import { newQuickDemo, readQuickDemo } from "@/lib/kostnadsfri/quick-access";
import { isQuickSite, prepareQuickSite } from "@/lib/kostnadsfri/quick-site";

const state = vi.hoisted(() => ({ page: null as unknown, binding: null as unknown, writes: 0, locks: 0 }));
vi.mock("@/lib/db/client", () => ({
  db: {
    transaction: async (run: (tx: unknown) => unknown) =>
      run({
        // The page row is read FOR UPDATE; the invitation's binding with limit(1).
        select: () => ({ from: () => ({ where: () => ({
          for: async () => { state.locks++; return state.page ? [state.page] : []; },
          limit: async () => (state.binding ? [state.binding] : []),
        }) }) }),
        update: () => ({ set: () => ({ where: async () => { state.writes++; } }) }),
      }),
  },
}));
vi.mock("./analytics", () => ({ recordPageView: vi.fn() }));
vi.mock("./shared", async (original) => ({ ...(await original<typeof import("./shared")>()), assertDbConfigured: () => {} }));

import { ensureQuickDemo } from "./kostnadsfri-quick";

const site = () => prepareQuickSite({ companyName: "Jalles Taxi AB", industry: "Taxi" })!;
const page = (overrides: Record<string, unknown> = {}) => ({
  id: 7, slug: "jalles-taxi-ab", company_name: "Jalles Taxi AB", industry: "Taxi", status: "active",
  expires_at: null, extra_data: null, ...overrides,
}) as unknown as KostnadsfriPage;

beforeEach(() => {
  vi.stubEnv("QUICK_KOSTNADSFRI", "1");
  vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "local-only-fixture");
  state.page = page();
  state.binding = null;
  state.writes = 0;
  state.locks = 0;
});
afterEach(() => vi.unstubAllEnvs());

describe("ensureQuickDemo", () => {
  it("skapar ett utkast under radlås för en inbjudan som saknar ett", async () => {
    const result = await ensureQuickDemo("jalles-taxi-ab", site);
    expect(result?.draft.site.template).toBe("transport");
    expect(result?.draft.demoUserId).toBeNull();
    expect(state.locks).toBe(1);
    expect(state.writes).toBe(1);
    // Det sparade utkastet går att läsa tillbaka med samma regler som mejllänken.
    expect(readQuickDemo({ ...page(), extra_data: { quickDemo: result!.draft } } as KostnadsfriPage)).toEqual(result!.draft);
  });

  it("returnerar ett befintligt utkast orört", async () => {
    const draft = { ...newQuickDemo(site()), demoUserId: "user_1" };
    state.page = page({ extra_data: { quickDemo: draft, profile: { city: "Kista" } } });
    const prepare = vi.fn(site);
    expect((await ensureQuickDemo("jalles-taxi-ab", prepare))?.draft).toEqual(draft);
    expect(prepare).not.toHaveBeenCalled();
    expect(state.writes).toBe(0);
  });

  it("följer inbjudans utgångsdatum", async () => {
    const expires = new Date(Date.now() + 3 * 86_400_000);
    state.page = page({ expires_at: expires });
    expect((await ensureQuickDemo("jalles-taxi-ab", site))?.draft.expiresAt).toBe(expires.getTime());
  });

  it.each([
    ["flaggan är av", () => vi.stubEnv("QUICK_KOSTNADSFRI", "0")],
    ["raden saknas", () => { state.page = null; }],
    ["ett utgånget utkast finns kvar", () => { state.page = page({ extra_data: { quickDemo: { ...newQuickDemo(site()), expiresAt: 1 } } }); }],
    ["projektet redan skapats från ett förslag", () => { state.page = page({ extra_data: { quickBuilder: { version: 1 } } }); }],
    ["företaget har avregistrerat sig", () => { state.page = page({ extra_data: { unsubscribedAt: "2026-11-01T10:00:00.000Z" } }); }],
    ["inbjudan har gått ut", () => { state.page = page({ status: "expired" }); }],
  ])("skriver ingenting när %s", async (_label, arrange) => {
    arrange();
    expect(await ensureQuickDemo("jalles-taxi-ab", site)).toBeNull();
    expect(state.writes).toBe(0);
  });

  it("skriver ingenting när inget förslag kan förberedas", async () => {
    expect(await ensureQuickDemo("jalles-taxi-ab", () => null)).toBeNull();
    expect(state.writes).toBe(0);
  });

  it("sparar inget förslag som inte går att läsa tillbaka", async () => {
    // Taxi och 27 enbokstavsled ryms i registrets 60 tecken men ger en 86 tecken lång kategori.
    const industry = ["Taxi", ...Array.from({ length: 27 }, (_, index) => String.fromCharCode(65 + (index % 26)))].join("/");
    const prepare = () => prepareQuickSite({
      companyName: "Jalles Taxi AB", industry, businessDescription: "Bolaget ska bedriva taxitrafik.",
    });
    expect(prepare()?.template).toBe("transport");
    expect(isQuickSite(prepare())).toBe(false);
    expect(await ensureQuickDemo("jalles-taxi-ab", prepare)).toBeNull();
    expect(state.writes).toBe(0);
  });

  // Byggaren svarar 409 för en bindning som förslaget inte skapade, vems den än är.
  it.each([
    ["inget utkast finns", null],
    ["ett utkast redan finns", () => newQuickDemo(site())],
  ])("ger guiden när inbjudan redan är bunden till ett annat bygge och %s", async (_label, existing) => {
    state.binding = { id: "entitlement_guide" };
    state.page = page({ extra_data: existing ? { quickDemo: existing() } : null });
    const prepare = vi.fn(site);
    expect(await ensureQuickDemo("jalles-taxi-ab", prepare)).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
    expect(state.writes).toBe(0);
  });

  it("leder tillbaka till utkastet när bindningen kom från förslaget", async () => {
    const draft = { ...newQuickDemo(site()), demoUserId: "user_campaign" };
    state.binding = { id: "entitlement_quick" };
    state.page = page({ extra_data: { quickDemo: draft, quickBuilder: { version: 1 } } });
    expect((await ensureQuickDemo("jalles-taxi-ab", site))?.draft).toEqual(draft);
  });
});
