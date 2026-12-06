import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KostnadsfriPage } from "./shared";
import { newQuickDemo, readQuickDemo } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";

const state = vi.hoisted(() => ({ page: null as unknown, writes: 0, locks: 0 }));
vi.mock("@/lib/db/client", () => ({
  db: {
    transaction: async (run: (tx: unknown) => unknown) =>
      run({
        select: () => ({ from: () => ({ where: () => ({ for: async () => { state.locks++; return state.page ? [state.page] : []; } }) }) }),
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
});
