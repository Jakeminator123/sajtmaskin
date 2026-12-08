import { beforeEach, describe, expect, it, vi } from "vitest";

const getCurrentUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));

import { refuseCampaignAccountDownload } from "./campaign-account-guard";

const request = new Request("https://sajtmaskin.se/api/download");

beforeEach(() => {
  getCurrentUser.mockReset();
});

// Ägarbeslut 2026-12-08: «Ladda hem eller publicera – så ska man få regga sig som kund».
describe("refuseCampaignAccountDownload", () => {
  it.each(["kostnadsfri", "kostnadsfri_claimed"])("nekar kampanjkontot %s med 403", async (provider) => {
    const response = await refuseCampaignAccountDownload(request, { provider });

    expect(response?.status).toBe(403);
    await expect(response?.json()).resolves.toMatchObject({
      success: false,
      code: "campaign_account_unclaimed",
      error: expect.stringContaining("ladda ner"),
    });
    expect(getCurrentUser).not.toHaveBeenCalled();
  });

  it.each(["email", "google", "anonymous"])("släpper igenom ett vanligt konto (%s)", async (provider) => {
    expect(await refuseCampaignAccountDownload(request, { provider })).toBeNull();
  });

  it("släpper igenom en gäst utan inloggning", async () => {
    expect(await refuseCampaignAccountDownload(request, null)).toBeNull();
  });

  it("slår upp kontot när routen inte redan har gjort det", async () => {
    getCurrentUser.mockResolvedValueOnce({ id: "u", provider: "kostnadsfri" });
    expect((await refuseCampaignAccountDownload(request))?.status).toBe(403);
    getCurrentUser.mockResolvedValueOnce({ id: "admin", provider: "email" });
    expect(await refuseCampaignAccountDownload(request)).toBeNull();
    expect(getCurrentUser).toHaveBeenCalledTimes(2);
  });
});
