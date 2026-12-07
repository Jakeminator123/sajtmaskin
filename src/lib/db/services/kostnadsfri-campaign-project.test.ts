// @vitest-environment node
import { drizzle } from "drizzle-orm/pg-proxy";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The real query builder over a driver that records the SQL it is sent: the
// lookup must stay a plain read of "this user's project has a campaign
// entitlement", with nothing that locks, claims or restores a campaign row.
const sent = vi.hoisted(() => ({
  queries: [] as { text: string; params: unknown[] }[],
  rows: [] as unknown[][],
}));
vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: drizzle(async (text: string, params: unknown[]) => {
    sent.queries.push({ text, params });
    return { rows: sent.rows };
  }),
}));

import { isKostnadsfriCampaignProject } from "./kostnadsfri-campaign-project";

beforeEach(() => {
  sent.queries.length = 0;
  sent.rows = [];
});

describe("isKostnadsfriCampaignProject", () => {
  it("reads the project's campaign entitlement for its owner, and nothing else", async () => {
    await isKostnadsfriCampaignProject("project_1", "user_1");

    expect(sent.queries).toHaveLength(1);
    const [{ text, params }] = sent.queries;
    expect(text).toMatch(/^select /);
    expect(text).toContain(`from "kostnadsfri_campaign_entitlements"`);
    expect(text).toContain(
      `inner join "app_projects" on "app_projects"."id" = "kostnadsfri_campaign_entitlements"."project_id"`,
    );
    expect(text).toContain(`"kostnadsfri_campaign_entitlements"."project_id" = $1`);
    expect(text).toContain(`"app_projects"."user_id" = $2`);
    expect(params.slice(0, 2)).toEqual(["project_1", "user_1"]);
    // getKostnadsfriCampaignPolicy locks the entitlement and may claim or
    // restore it. This lookup must not.
    expect(text).not.toMatch(/for update|update |insert |delete /i);
  });

  it("answers yes only when such a row exists", async () => {
    await expect(isKostnadsfriCampaignProject("project_1", "user_1")).resolves.toBe(false);
    sent.rows = [["entitlement_1"]];
    await expect(isKostnadsfriCampaignProject("project_1", "user_1")).resolves.toBe(true);
  });
});
