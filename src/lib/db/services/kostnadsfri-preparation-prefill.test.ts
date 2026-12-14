// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The campaign's side of the mail customer's prefill (leverans 5, PR O): which
// invitation pages give a prefill, read from the page row alone. The one query
// in `readQuickStartPrefill` is the shape `readCampaignRegisterAddress` already
// runs (`kostnadsfri-quick-start.test.ts`); here only what is made of its row.
// `isCampaignInvitationProject` runs drizzle's real statement over a proxy that records it.
const proxy = vi.hoisted(() => ({ statements: [] as { sql: string; params: unknown[] }[], rows: [] as unknown[][] }));
vi.mock("@/lib/db/client", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  return {
    db: drizzle(async (sql, params) => {
      proxy.statements.push({ sql, params });
      return { rows: proxy.rows };
    }),
    dbConfigured: true,
  };
});

import { buildAlinaQuestions } from "@/lib/kostnadsfri/alina-questions";
import { newQuickDemo } from "@/lib/kostnadsfri/quick-access";
import type { QuickStartRecord } from "@/lib/kostnadsfri/quick-start";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { isCampaignInvitationProject, quickStartPrefillFromPage } from "./kostnadsfri-preparation-prefill";
import type { KostnadsfriPage } from "./shared";

const slug = "provekafe-ab";
const projectId = "project-1";
const chatId = "chat-1";
const site = prepareQuickSite({ companyName: "Provekafé AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." })!;
const [focus] = buildAlinaQuestions(site);

let extra: Record<string, unknown>;
let start: QuickStartRecord;

function page(overrides: Partial<KostnadsfriPage> = {}): KostnadsfriPage {
  return {
    id: 17, slug, company_name: "Provekafé AB", industry: "Restaurang/Café", status: "active", expires_at: null,
    extra_data: extra, ...overrides,
  } as unknown as KostnadsfriPage;
}

beforeEach(() => {
  vi.stubEnv("QUICK_KOSTNADSFRI", "1");
  vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "prefill-test-only");
  const draft = newQuickDemo(site);
  start = {
    version: 1, id: "0b1c2d3e-4f50-4617-8899-aabbccddeeff", projectId, chatId, initialVersionId: "version-1",
    createdAt: 1, consumedAt: null,
    answers: [{ questionId: "focus", position: 1, kind: "choice", choiceId: focus.choices[0].id, label: focus.choices[0].label }],
    style: "warm",
  };
  extra = {
    quickDemo: draft,
    quickBuilder: { version: 1, projectId, chatId, initialVersionId: "version-1", priorTextEdits: 0, expiresAt: draft.expiresAt },
    quickStart: start,
    profile: { orgNumber: "556000-0000", streetAddress: "Kafégatan 1", postalCode: "41101", city: "Göteborg" },
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("quickStartPrefillFromPage", () => {
  it("gives the stored start, the draft, the allowlisted facts and the register's address", () => {
    const input = quickStartPrefillFromPage(page(), slug, projectId);
    expect(input).toMatchObject({
      record: { id: start.id, answers: start.answers, style: "warm" },
      site: { companyName: "Provekafé AB" },
      company: { companyName: "Provekafé AB" },
      registerAddress: { street: "Kafégatan 1", postalCode: "411 01", city: "Göteborg" },
    });
    // Never the org number or anything else of the profile.
    expect(JSON.stringify(input?.company)).not.toContain("556000");
  });

  it("gives nothing for another invitation, project or chat", () => {
    expect(quickStartPrefillFromPage(page(), "annan-inbjudan", projectId)).toBeNull();
    expect(quickStartPrefillFromPage(page(), slug, "other-project")).toBeNull();
    extra = { ...extra, quickStart: { ...start, chatId: "other-chat" } };
    expect(quickStartPrefillFromPage(page(), slug, projectId)).toBeNull();
  });

  it("gives nothing without a stored start, or with one it cannot read", () => {
    const { quickStart: _start, ...withoutStart } = extra;
    extra = withoutStart;
    expect(quickStartPrefillFromPage(page(), slug, projectId)).toBeNull();
    extra = { ...withoutStart, quickStart: { ...start, version: 2 } };
    expect(quickStartPrefillFromPage(page(), slug, projectId)).toBeNull();
  });

  it("gives nothing when the draft may not be read: the flag off, the company opted out, the invitation closed", () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "0");
    expect(quickStartPrefillFromPage(page(), slug, projectId)).toBeNull();
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    expect(quickStartPrefillFromPage(page({ status: "expired" }), slug, projectId)).toBeNull();
    extra = { ...extra, unsubscribedAt: new Date().toISOString() };
    expect(quickStartPrefillFromPage(page(), slug, projectId)).toBeNull();
  });
});

describe("isCampaignInvitationProject", () => {
  beforeEach(() => {
    proxy.statements.length = 0;
    proxy.rows = [];
  });

  it("asks for the project's entitlement only, whichever account holds it", async () => {
    expect(await isCampaignInvitationProject(projectId)).toBe(false);
    expect(proxy.statements).toEqual([{
      sql: `select "id" from "kostnadsfri_campaign_entitlements" where "kostnadsfri_campaign_entitlements"."project_id" = $1 limit $2`,
      params: [projectId, 1],
    }]);
    proxy.rows = [["entitlement-1"]];
    expect(await isCampaignInvitationProject(projectId)).toBe(true);
  });
});
