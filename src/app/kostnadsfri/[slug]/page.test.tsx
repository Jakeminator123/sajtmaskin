import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KostnadsfriPage as KostnadsfriPageRow } from "@/lib/db/services/shared";
import { KostnadsfriPage } from "@/components/kostnadsfri/kostnadsfri-page";
import { QuickDemoPage } from "@/components/kostnadsfri/quick-demo-page";
import { newQuickDemo, quickInviteUrl, type QuickDemo } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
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
