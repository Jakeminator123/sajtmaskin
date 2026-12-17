import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KostnadsfriPage as KostnadsfriPageRow } from "@/lib/db/services/shared";
import { KostnadsfriPage } from "@/components/kostnadsfri/kostnadsfri-page";
import { QuickDemoPage } from "@/components/kostnadsfri/quick-demo-page";
import { buildAlinaStart } from "@/lib/kostnadsfri/alina-questions";
import { draftLookOptions, type DraftLooks } from "@/lib/kostnadsfri/draft-look";
import { draftPlanParts, draftSectionRefs } from "@/lib/kostnadsfri/draft-floor";
import { isThemedQuickSite } from "@/lib/kostnadsfri/quick-site-themed";
import { QUICK_THEMES } from "@/lib/kostnadsfri/quick-site-themes";
import { prepareQuickMailTokens } from "@/lib/kostnadsfri/quick-mail-link";
import { newQuickDemo, quickInviteUrl, type QuickDemo } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickSite, quickSketchPhotos } from "@/lib/kostnadsfri/quick-site";
import KostnadsfriSlugPage from "./page";

const api = vi.hoisted(() => ({ page: vi.fn(), reentry: vi.fn() }));
vi.mock("@/lib/db/services/kostnadsfri", () => ({ getKostnadsfriPageBySlug: api.page }));
vi.mock("@/lib/db/services/kostnadsfri-campaign", () => ({ getKostnadsfriReentryProject: api.reentry }));
vi.mock("@/components/kostnadsfri/kostnadsfri-page", () => ({ KostnadsfriPage: () => null }));
vi.mock("@/components/kostnadsfri/quick-demo-page", () => ({ QuickDemoPage: () => null }));

const slug = "fika-ab";
const built = { projectId: "project_built", chatId: "chat_built", userId: "campaign-user" };
let row: KostnadsfriPageRow;
let draft: QuickDemo;

const open = async (visa?: string) =>
  (await KostnadsfriSlugPage({
    params: Promise.resolve({ slug }),
    searchParams: Promise.resolve(visa ? { visa } : {}),
  })) as ReactElement<Record<string, unknown>>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("QUICK_KOSTNADSFRI", "1");
  vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "local-test-seed");
  draft = newQuickDemo(prepareQuickSite({ companyName: "Fika AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." })!);
  row = { slug, id: 5, company_name: "Fika AB", status: "active", expires_at: null, extra_data: {} } as unknown as KostnadsfriPageRow;
  api.page.mockImplementation(async () => row);
  api.reentry.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

// Återinträde (ägarbeslut 2026-12-07): the invitation's own keys lead back to a
// site built on its unsaved campaign account after the end date and the time limit.
describe("/kostnadsfri/[slug] efter slutdatum och tidsgräns", () => {
  it("släpper igenom koden efter slutdatum när inbjudan har ett byggt projekt", async () => {
    row.expires_at = new Date("2026-11-01T00:00:00Z");
    api.reentry.mockResolvedValue(built);
    const gate = await open();
    expect(gate.type).toBe(KostnadsfriPage);
    expect(gate.props).toMatchObject({ slug, companyName: "Fika AB" });
    expect(api.reentry).toHaveBeenCalledWith(slug);

    // Utan byggt projekt har länken gått ut, som förut.
    api.reentry.mockResolvedValue(null);
    render(await open());
    expect(screen.getByRole("heading", { name: "Länken har gått ut" })).toBeTruthy();
  });

  it("håller en inbjudan som ägaren stängt för hand stängd, också med byggt projekt", async () => {
    const key = new URL(quickInviteUrl(row, draft)).searchParams.get("visa")!;
    row.extra_data = { quickDemo: draft, quickBuilder: {
      version: 1, projectId: built.projectId, chatId: built.chatId, initialVersionId: "v1",
      priorTextEdits: 0, expiresAt: draft.expiresAt,
    } };
    row.status = "expired";
    api.reentry.mockResolvedValue(built);
    for (const visa of [undefined, key]) {
      render(await open(visa));
      expect(screen.getByRole("heading", { name: "Länken har gått ut" })).toBeTruthy();
      expect(screen.getByText("Denna länk har gått ut.")).toBeTruthy();
      cleanup();
    }
  });

  it("visar förslaget med ?visa= efter tidsgränsen när det har öppnat byggaren", async () => {
    const key = new URL(quickInviteUrl(row, draft)).searchParams.get("visa")!;
    row.extra_data = { quickDemo: draft, quickBuilder: {
      version: 1, projectId: built.projectId, chatId: built.chatId, initialVersionId: "v1",
      priorTextEdits: 0, expiresAt: draft.expiresAt,
    } };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(draft.expiresAt + 1);
    // Förslagets tidsgräns, och dessutom inbjudans slutdatum.
    for (const expiresAt of [null, new Date("2026-11-01T00:00:00Z")]) {
      row.expires_at = expiresAt;
      const proposal = await open(key);
      expect(proposal.type).toBe(QuickDemoPage);
      expect(proposal.props).toMatchObject({ slug, viewKey: key, companyName: "Fika AB" });
    }

    // Ett förslag som aldrig öppnade byggaren visas inte efter tidsgränsen.
    row.expires_at = null;
    row.extra_data = { quickDemo: draft };
    expect((await open(key)).type).toBe(KostnadsfriPage);
  });
});

// H30 PR B: on the mail link's page Alina greets the contact person by first
// name, only when ALINA_AVATAR_AUDIENCE includes `campaign`.
describe("/kostnadsfri/[slug] med mejlets korta länk och Alinas hälsning", () => {
  async function mailPage() {
    const prepared = prepareQuickMailTokens(row, draft, { mailId: "c".repeat(32), variant: "rent" });
    draft = prepared.next!;
    row.extra_data = { quickDemo: draft };
    return (await open(prepared.view)).props.alina as ReturnType<typeof buildAlinaStart>;
  }
  beforeEach(() => {
    (row as { contact_name?: string | null }).contact_name = "JAKOB Eberg";
  });

  it.each([undefined, "accounts", "admin"])("visar dagens hälsning utan campaign (%s)", async (audience) => {
    if (audience) vi.stubEnv("ALINA_AVATAR_AUDIENCE", audience);
    const alina = await mailPage();
    expect(alina).toEqual({ ...buildAlinaStart(draft.site), planSections: draftSectionRefs(draft.site), planPhotos: quickSketchPhotos(draft.site) });
    expect(alina.planPhotos?.hero.src.startsWith("data:image/webp;base64,")).toBe(true);
    expect(alina.intro.lines[0]).toBe("Hej Fika, jag är Alina.");
    expect(JSON.stringify(alina)).not.toContain("Jakob");
  });

  it("hälsar kontaktpersonen med förnamn med campaign", async () => {
    vi.stubEnv("ALINA_AVATAR_AUDIENCE", "accounts,campaign");
    const alina = await mailPage();
    expect(alina.personal).toBe(true);
    expect(alina.intro.lines[0]).toBe("Hej Jakob, jag är Alina.");
    expect(alina.intro.lines[1]).toContain("första skiss till sajten för Fika");
  });

  it("hälsar som i dag när kontaktnamnet är företagets", async () => {
    vi.stubEnv("ALINA_AVATAR_AUDIENCE", "campaign");
    (row as { contact_name?: string | null }).contact_name = "Fika AB";
    const alina = await mailPage();
    expect(alina.intro.lines[0]).toBe("Hej Fika, jag är Alina.");
  });

  it("ger kuben skissens delar, så att den förväljer det som byggs (SKISSGOLV2)", async () => {
    row = { ...row, company_name: "Exempelkrogen AB" } as KostnadsfriPageRow;
    for (const audience of [undefined, "campaign"]) {
      if (audience) vi.stubEnv("ALINA_AVATAR_AUDIENCE", audience);
      draft = newQuickDemo(prepareQuickSite({ companyName: "Exempelkrogen AB", industry: "Restaurang", businessDescription: "Restaurang med lunch och middag.", city: "Exempelstad" })!);
      expect(draft.site).toMatchObject({ template: "mat" });
      const alina = await mailPage();
      expect(alina.planSections?.flatMap((s) => s.part ? [s.part] : [])).toEqual(draftPlanParts(draft.site));
      // Mat förväljer inte «Om oss», men skissen har en om-sektion.
      expect(alina.planSections?.some((s) => s.part === "om-oss")).toBe(true);
    }
  });

  it("ger den långa nyckeln inga frågor, med eller utan campaign", async () => {
    vi.stubEnv("ALINA_AVATAR_AUDIENCE", "campaign");
    row.extra_data = { quickDemo: draft };
    const key = new URL(quickInviteUrl(row, draft)).searchParams.get("visa")!;
    expect((await open(key)).props.alina).toBeUndefined();
  });
});

// Arbetslistans rad 11, steg 1: the mail link's page offers a themed draft's six
// looks; a photo template and the long key get none.
describe("/kostnadsfri/[slug] med utkastets utseenden", () => {
  async function mailLooks() {
    const prepared = prepareQuickMailTokens(row, draft, { mailId: "c".repeat(32), variant: "rent" });
    draft = prepared.next!;
    row.extra_data = { quickDemo: draft };
    return (await open(prepared.view)).props.draftLooks as DraftLooks | undefined;
  }

  it("ger ett tema-utkast sex utseenden i temats färger", async () => {
    row = { ...row, company_name: "Jalles Taxi AB" } as KostnadsfriPageRow;
    draft = newQuickDemo(prepareQuickSite({ companyName: "Jalles Taxi AB", industry: "Transport – Taxi", businessDescription: "Taxi dygnet runt." })!);
    expect(isThemedQuickSite(draft.site)).toBe(true);
    const looks = await mailLooks();
    expect(looks?.site).toEqual(draft.site);
    expect(looks?.options).toEqual(draftLookOptions(QUICK_THEMES.transport.palettes));
    expect(looks?.options).toHaveLength(6);

    // The long key keeps the draft as it is.
    const key = new URL(quickInviteUrl(row, draft)).searchParams.get("visa")!;
    expect((await open(key)).props.draftLooks).toBeUndefined();
  });

  it("ger ett fotomallsutkast inga utseenden", async () => {
    expect(isThemedQuickSite(draft.site)).toBe(false);
    expect(await mailLooks()).toBeUndefined();
  });
});
