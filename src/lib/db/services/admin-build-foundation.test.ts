// @vitest-environment node
import { drizzle } from "drizzle-orm/pg-proxy";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The real query builder over a driver that records the SQL it is sent: the
// page's only server read, checked for what it may and may not select.
const sent = vi.hoisted(() => ({ queries: [] as string[], params: [] as unknown[][] }));
vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: drizzle(async (text: string, params: unknown[]) => {
    sent.queries.push(text);
    sent.params.push(params);
    return { rows: [] };
  }),
}));

import {
  BUILD_FOUNDATION_PAGE_SIZE,
  getBuildFoundation,
  listBuildFoundations,
  normalizeChatIdQuery,
} from "./admin-build-foundation";

beforeEach(() => {
  sent.queries.length = 0;
  sent.params.length = 0;
});

describe("admin build foundation query", () => {
  it("selects no personal data or prompt text", async () => {
    await listBuildFoundations(1);
    const text = sent.queries[0]!.toLowerCase();
    for (const column of ["email", "phone", "telefon", "contact", "user_id", "session_id", "prompt_original", "prompt_formatted", "system_prompt", "users"]) {
      expect(text, column).not.toContain(column);
    }
  });

  it("pages newest first and fetches one extra row to know about older ones", async () => {
    await listBuildFoundations(3);
    expect(sent.queries[0]).toContain("ORDER BY c.created_at DESC, c.id DESC");
    expect(sent.params[0]!.slice(-2)).toEqual([BUILD_FOUNDATION_PAGE_SIZE + 1, 2 * BUILD_FOUNDATION_PAGE_SIZE]);
  });

  it("reads the deployment stamp and the campaign brief's outcome from the build's own rows", async () => {
    await listBuildFoundations(1);
    const text = sent.queries[0]!.replace(/\s+/g, " ");
    expect(text).toContain("t.meta->'deployment' AS deployment");
    expect(text).toContain("SELECT l.meta->'campaignBrief' AS campaign_brief FROM prompt_logs l");
    expect(text).toContain("l.event = 'follow_up' AND l.meta->'campaignBrief' IS NOT NULL");
  });

  it("looks up one chat id as a bound parameter", async () => {
    await getBuildFoundation("chat_abcd");
    expect(sent.queries[0]).toContain("c.id = $");
    expect(sent.params[0]).toContain("chat_abcd");
  });

  it("accepts id-shaped input only", () => {
    expect(normalizeChatIdQuery(" chat_abcd ")).toBe("chat_abcd");
    expect(normalizeChatIdQuery("x'; drop")).toBeNull();
    expect(normalizeChatIdQuery("abc")).toBeNull();
    expect(normalizeChatIdQuery(42)).toBeNull();
  });
});
