// @vitest-environment node
import { drizzle } from "drizzle-orm/pg-proxy";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The real query builder over a driver that records the SQL it is sent. The
// dead receipt rule lives in that text. build-request-dead-receipt.test.ts
// hands the service ready-made rows, and scripts/db/build-request.postgres.test.ts
// executes the SQL only in CI's database job, so this is the check that runs
// on every machine.
const sent = vi.hoisted(() => ({ queries: [] as string[], params: new Map<string, unknown[]>() }));
vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: drizzle(async (text: string, params: unknown[]) => {
    sent.queries.push(text);
    sent.params.set(text, params);
    return { rows: [] };
  }),
}));

import { F3_CONTINUATION_DESIGN_ROUND_NOTICE } from "@/lib/gen/stream/f3-continuation";
import { acceptBuildRequest, identifyBuildRequest, readBuildRequestOutcome, replayBuildRequest } from "./build-request";

const key = "33333333-3333-4333-8333-333333333333";
const order = identifyBuildRequest(
  new Request("https://example.test/api/engine/chats/chat-1/stream", { headers: { "x-build-request-id": key } }),
  "user-1", "project-1", { message: "Laga förhandsvisningen" },
)!;

beforeEach(() => { sent.queries.length = 0; });

/** The three statements that carry the rule: the status read, the replay and the conditional re-arm. */
async function receiptQueries() {
  await readBuildRequestOutcome("user-1", "project-1", key, "chat-1");
  const statusRead = sent.queries.at(-1)!;
  await replayBuildRequest(order);
  const replay = sent.queries.at(-1)!;
  sent.queries.length = 0;
  await acceptBuildRequest(order, "chat-1");
  const rearm = sent.queries.find((text) => text.startsWith("update"))!;
  return { statusRead, replay, rearm };
}

describe("the dead receipt rule as SQL", () => {
  it("compares the chat's versions and billing markers with the receipt's own created_at in every statement", async () => {
    const queries = await receiptQueries();
    for (const [name, text] of Object.entries(queries)) {
      // A bare `"created_at" >= "created_at"` inside the subquery is the
      // version's own column on both sides: true for any version the chat ever had.
      expect(text, name).not.toMatch(/(?<!\.)"created_at"\s*>=/);
      expect(text, name).not.toMatch(/>=\s*"created_at"/);
      expect(text, name).toContain(`"engine_versions"."chat_id" = "prompt_handoffs"."payload"->>'chatId'`);
      expect(text, name).toContain(`"engine_versions"."created_at" >= "prompt_handoffs"."created_at"`);
      expect(text, name).toContain(`"generation_billings"."chat_id" = "prompt_handoffs"."payload"->>'chatId'`);
      expect(text, name).toContain(`"generation_billings"."created_at" >= "prompt_handoffs"."created_at"`);
      expect(text, name).toContain(`"prompt_handoffs"."created_at" < now() - `);
    }
  });

  it("counts a fixed charge made for this order, which has no version to be found by", async () => {
    const queries = await receiptQueries();
    for (const [name, text] of Object.entries(queries)) {
      expect(text, name).toContain(`exists (select 1 from "transactions" where "transactions"."user_id" = "prompt_handoffs"."user_id"`);
      expect(text, name).toContain(`"transactions"."idempotency_key" = "prompt_handoffs"."id"`);
    }
  });

  // H25: one of the account's free versions has a billing marker with
  // `free_generation_applied` and no row in `transactions`. The version and
  // the marker alone must make the receipt count as saved.
  it("counts a free version: neither the version nor its billing marker asks for a charge", async () => {
    const queries = await receiptQueries();
    for (const [name, text] of Object.entries(queries)) {
      const versionSince = `exists (select 1 from "engine_versions" where "engine_versions"."chat_id" = "prompt_handoffs"."payload"->>'chatId' and "engine_versions"."created_at" >= "prompt_handoffs"."created_at")`;
      const markerSince = `exists (select 1 from "generation_billings" where "generation_billings"."chat_id" = "prompt_handoffs"."payload"->>'chatId' and "generation_billings"."created_at" >= "prompt_handoffs"."created_at")`;
      const normalized = text.replace(/\s+/g, " ");
      expect(normalized, name).toContain(`${versionSince} or ${markerSince} or exists (`);
      expect(text, name).not.toMatch(/free_generation|credits_charged|"status"/);
    }
  });

  it("counts a plan, answer or question saved since the receipt, but not the notice written before a build starts", async () => {
    const queries = await receiptQueries();
    for (const [name, text] of Object.entries(queries)) {
      expect(text, name).toContain(`exists (select 1 from "engine_messages" where "engine_messages"."chat_id" = "prompt_handoffs"."payload"->>'chatId'`);
      expect(text, name).toContain(`"engine_messages"."created_at" >= "prompt_handoffs"."created_at"`);
      const [, excluded] = /"engine_messages"\."role" = 'assistant' and "engine_messages"\."content" <> \$(\d+)/.exec(text) ?? [];
      expect(excluded, name).toBeDefined();
      expect(sent.params.get(text)![Number(excluded) - 1], name).toBe(F3_CONTINUATION_DESIGN_ROUND_NOTICE);
    }
  });

  it("re-arms only a pending receipt of the same order that nothing was saved or charged for", async () => {
    const { rearm } = await receiptQueries();
    expect(rearm).toMatch(/^update "prompt_handoffs" set "payload" = \$1, "created_at" = now\(\) where /);
    expect(rearm).toContain(" and not case when ");
    expect(rearm).toContain(`"prompt_handoffs"."payload"->>'pending' = 'true'`);
    expect(rearm).toContain(`coalesce("prompt_handoffs"."payload"->>'settled', '') <> 'true'`);
    expect(rearm).toContain(`coalesce("prompt_handoffs"."payload"->>'failed', '') <> 'true'`);
  });
});
