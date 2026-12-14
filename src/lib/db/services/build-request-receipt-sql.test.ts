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
import {
  acceptBuildRequest,
  bindBuildRequestChat,
  identifyBuildRequest,
  readBuildRequestOutcome,
  readBuildStopRequested,
  readLatestBuildRequest,
  replayBuildRequest,
  stopBuildRequest,
} from "./build-request";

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

  // L2 PR C: `payload->'preparation'->>'id'` is what locks the confirmation, also after a re-arm replaced the payload.
  it("writes the confirmation into the receipt at the first insert and again when a dead receipt is re-armed", async () => {
    const preparation = { id: "prep:" + "b".repeat(64), revision: 2, digest: "a".repeat(64) };
    await acceptBuildRequest(order, undefined, { message: "Bygg", newSite: true, preparation });
    const insert = sent.queries.find((text) => text.startsWith("insert"))!;
    const rearm = sent.queries.find((text) => text.startsWith("update"))!;
    expect(JSON.parse(sent.params.get(insert)!.at(-1) as string)).toMatchObject({ pending: true, requestKey: key, preparation });
    expect(rearm).toMatch(/^update "prompt_handoffs" set "prompt" = \$1, "payload" = \$2, /);
    expect(JSON.parse(sent.params.get(rearm)![1] as string)).toMatchObject({ pending: true, requestKey: key, preparation });

    sent.queries.length = 0;
    await acceptBuildRequest(order, undefined, { message: "Bygg", newSite: true });
    const plain = sent.queries.find((text) => text.startsWith("insert"))!;
    expect(JSON.parse(sent.params.get(plain)!.at(-1) as string)).not.toHaveProperty("preparation");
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

describe("H24: Avbryt and the returning customer as SQL", () => {
  const scoped = `("prompt_handoffs"."id" = $1 and "prompt_handoffs"."user_id" = $2 and "prompt_handoffs"."project_id" = $3 and "prompt_handoffs"."source" = $4)`;

  it("flags only a running receipt of this user's order, then leaves a tombstone for an order not admitted yet", async () => {
    await stopBuildRequest("user-1", "project-1", key, "chat-1");
    const [flag, tombstone, retry] = sent.queries;
    expect(flag).toBe(`update "prompt_handoffs" set "payload" = "prompt_handoffs"."payload" || '{"stopRequested": true}'::jsonb where (${scoped}`
      + ` and "prompt_handoffs"."payload"->>'pending' = 'true' and coalesce("prompt_handoffs"."payload"->>'settled', '') <> 'true'`
      + ` and coalesce("prompt_handoffs"."payload"->>'failed', '') <> 'true') returning "payload"`);
    expect(sent.params.get(flag)).toEqual([order.id, "user-1", "project-1", "engine-build-request"]);
    // The receipt's primary key decides between the stop and a late admission.
    expect(tombstone).toMatch(/^insert into "prompt_handoffs" .* on conflict \("id"\) do nothing returning "id"$/);
    const values = sent.params.get(tombstone)!;
    expect(values[0]).toBe(order.id);
    expect(JSON.parse(values.at(-1) as string)).toEqual({ digest: "stopped", pending: false, failed: true, stopRequested: true, chatId: "chat-1" });
    // Lost the insert: the order was admitted in between, so it is flagged after all.
    expect(retry).toBe(flag);
  });

  it("reads the stop flag of exactly this order", async () => {
    await readBuildStopRequested(order);
    expect(sent.queries.at(-1)).toBe(`select "payload" from "prompt_handoffs" where ${scoped} limit $5`);
    expect(sent.params.get(sent.queries.at(-1)!)!.slice(0, 4)).toEqual([order.id, "user-1", "project-1", "engine-build-request"]);
  });

  it("finds a returning customer's newest order in the chat from the last day, and nothing older", async () => {
    await readLatestBuildRequest("user-1", "project-1", "chat-1");
    const text = sent.queries.at(-1)!;
    expect(text).toContain(`where ("prompt_handoffs"."source" = $4 and "prompt_handoffs"."user_id" = $5 and "prompt_handoffs"."project_id" = $6`
      + ` and "prompt_handoffs"."payload"->>'chatId' = $7 and "prompt_handoffs"."created_at" > now() - $8 * interval '1 hour')`
      + ` order by "prompt_handoffs"."created_at" desc limit $9`);
    expect(sent.params.get(text)!.slice(3)).toEqual(["engine-build-request", "user-1", "project-1", "chat-1", 24, 1]);
  });

  it("stores the order id, the lock tokens and the order text at admission, and the new chat's lock at binding", async () => {
    await acceptBuildRequest(order, "chat-1", {
      userLock: { chatId: "user-1", token: "user-token", scope: "user" }, chatLock: { chatId: "chat-1", token: "chat-token" },
      message: "Laga förhandsvisningen", newSite: true,
    });
    const insert = sent.queries.find((text) => text.startsWith("insert"))!;
    const values = sent.params.get(insert)!;
    expect(values[1]).toBe("Laga förhandsvisningen");
    expect(JSON.parse(values.at(-1) as string)).toMatchObject({
      pending: true, chatId: "chat-1", requestKey: key, newSite: true,
      userLock: { chatId: "user-1", token: "user-token", scope: "user" }, chatLock: { chatId: "chat-1", token: "chat-token" },
    });
    sent.queries.length = 0;
    await bindBuildRequestChat(order, "chat-2", { chatId: "chat-2", token: "new-chat-token" }).catch(() => {});
    const bind = sent.queries[0]!;
    expect(bind).toMatch(/^update "prompt_handoffs" set "payload" = "prompt_handoffs"\."payload" \|\| \$1::jsonb where /);
    expect(JSON.parse(sent.params.get(bind)![0] as string)).toEqual({ chatId: "chat-2", chatLock: { chatId: "chat-2", token: "new-chat-token" } });
  });
});
