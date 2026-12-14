// @vitest-environment node
/**
 * Postgres lane for the cost journal's remaining gaps (fas två, område 3, and
 * the receipt's «Inte visat i koden»):
 *
 * - SM-170: a failed call with tokens is our provider cost on the marker, and
 *   never the customer's, also a cut response (finding F1 on #2235).
 * - SM-175: a marker that waits only for a model's price is taken up by the
 *   reconciliation again only on new usage or a changed model in the price
 *   table, also when `schemaVersion:verifiedAt` stays (finding F3 on #2235).
 * - SM-208: a marker whose own cost waits for a model's price is taken up once
 *   per changed price table, whatever its status (finding F6 on #2235).
 * - #2217: the settlement's SQL (the `version_id` filter, and the
 *   `meta.claimKey` requirement in the recovery and the reconciliation) run
 *   against a real shadow row.
 * - K4: the booking lock on `generation_billings` for the free repairs, and the
 *   campaign guard's JSON query on the marker.
 *
 * Safety as in `generation-billing-settlement.postgres.test.ts`: the test
 * WRITES rows, refuses everything but a dev target (`check-db-env-target.mjs`),
 * tags every id with a run prefix and deletes its rows in `afterAll`. It never
 * calls the reconciliation itself, which would settle other markers in a
 * shared database: it runs the reconciliation's predicate against its own rows.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { config as loadEnvFile } from "dotenv";
import { PgDialect } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import priceTable from "../../config/ai_models/pricing.json";
import { calculateCustomerCharge, calculateModelCost, MODEL_PRICE_VERSION } from "../../src/lib/billing/model-cost";
import { checkDbEnvTarget, loadDbTargets, resolveConfiguredDbUrl } from "./check-db-env-target.mjs";
import { resolveSslConfig } from "./db-ssl.mjs";

if (existsSync(".env.local")) loadEnvFile({ path: ".env.local", override: false });

function resolveDevDbUrl(): { url: string | null; reason: string } {
  const resolved = resolveConfiguredDbUrl(process.env);
  if (!resolved) return { url: null, reason: "ingen databas-URL i env" };
  const verdict = checkDbEnvTarget({ expect: "dev", urlValue: resolved.value, targets: loadDbTargets() });
  return verdict.ok ? { url: resolved.value, reason: verdict.message } : { url: null, reason: verdict.message };
}

const target = resolveDevDbUrl();
const requireDb = process.env.REQUIRE_POSTGRES_TESTS?.trim() === "1";

if (!target.url) {
  const message =
    `[generation-billing-journal.postgres] ingen användbar dev-databas: ${target.reason}. ` +
    "Kör med en dev-POSTGRES_URL (t.ex. ur .env.local) eller CI:s tillfälliga Postgres.";
  if (requireDb) {
    throw new Error(`${message} REQUIRE_POSTGRES_TESTS=1 är satt, så ett hopp räknas som fel.`);
  }
  console.warn(`${message} SKIPPAS.`);
}

describe.skipIf(!target.url)("kostnadsjournalen mot riktig Postgres", () => {
  const runTag = randomUUID();
  const userId = `usr_gbjournal_${runTag}`;
  const projectId = `prj_gbjournal_${runTag}`;
  const chatId = `chat_gbjournal_${runTag}`;
  const quickChatId = `chat_gbjournal_quick_${runTag}`;
  const version = (name: string) => `ver_gbjournal_${name}_${runTag}`;
  const versionNames = ["failed", "unpriced", "shadow", "booking", "own_cost", "kept", "released_ours", "released_customer"] as const;
  const versionIds = versionNames.map(version);
  const model = "gpt-5.6-luna";
  const unpricedModel = `model-without-a-price-${runTag}`;
  const inputTokens = 1_000;
  const outputTokens = 100;
  const callCost = 1_000_000;
  const usageIds: string[] = [];

  let pool: Pool;
  let billing: typeof import("../../src/lib/db/services/generation-billing");
  let guard: typeof import("../../src/lib/db/services/kostnadsfri-free-build-guard");
  let db: typeof import("../../src/lib/db/client").db;

  const frozenBreakdown = () =>
    JSON.stringify({
      ...(calculateModelCost(model, { inputTokens, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens, reasoningTokens: 0 }) ?? {}),
      priceVersion: "gbjournal-v1",
    });

  /** One `llm_usage` row the way `createLlmUsageRecord` writes it. */
  async function insertUsage(row: {
    id: string;
    chatId?: string | null;
    versionId: string | null;
    phase?: string;
    model?: string;
    runId?: string | null;
    ok?: boolean;
    errorCode?: string | null;
    frozen?: boolean;
    meta?: Record<string, unknown> | null;
  }) {
    usageIds.push(row.id);
    const frozen = row.frozen !== false;
    await pool.query(
      `insert into llm_usage (
         id, run_id, chat_id, version_id, user_id, phase, provider, model,
         input_tokens, cached_input_tokens, cache_write_tokens, output_tokens, reasoning_tokens,
         cost_microusd, pricing_version, cost_breakdown, ok, error_code, meta
       ) values ($1, $2, $3, $4, $5, $6, 'openai', $7, $8, 0, 0, $9, 0, $10, $11, $12, $13, $14, $15)`,
      [
        row.id,
        row.runId ?? null,
        row.chatId === undefined ? chatId : row.chatId,
        row.versionId,
        userId,
        row.phase ?? "codegen",
        row.model ?? model,
        inputTokens,
        outputTokens,
        frozen ? callCost : null,
        frozen ? "gbjournal-v1" : null,
        frozen ? frozenBreakdown() : null,
        row.ok ?? true,
        row.errorCode ?? null,
        row.meta ? JSON.stringify(row.meta) : null,
      ],
    );
  }

  /** The reconciliation's predicate for these versions only. */
  async function reconciliationCandidates(ids: string[]): Promise<string[]> {
    const predicate = new PgDialect().sqlToQuery(billing.generationBillingReconciliationCandidateSql());
    const { rows } = await pool.query<{ version_id: string }>(
      `select gb.version_id from generation_billings gb
        where gb.version_id = any($${predicate.params.length + 1}::text[]) and ${predicate.sql}
        order by gb.version_id`,
      [...predicate.params, ids],
    );
    return rows.map((row) => row.version_id);
  }

  async function marker(versionId: string) {
    const { rows } = await pool.query<{
      status: string;
      credits_charged: number;
      llm_calls: number;
      provider_cost_microusd: number;
      provider_cost_ore: number;
      billable_ore: number;
      price_breakdown: Record<string, unknown> | null;
    }>(
      `select status, credits_charged, llm_calls, provider_cost_microusd, provider_cost_ore, billable_ore, price_breakdown
         from generation_billings where version_id = $1`,
      [versionId],
    );
    return rows[0];
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: target.url!, ssl: resolveSslConfig(target.url!), max: 3 });
    // Free versions are used up: every settlement here is charged or waived.
    await pool.query(
      `insert into users (id, email, name, provider, diamonds, free_generation_available, email_verified)
       values ($1, $2, 'Cost journal', 'email', 1000000, false, true)`,
      [userId, `generation-billing-journal-${runTag}@example.invalid`],
    );
    await pool.query("insert into app_projects (id, user_id, name) values ($1, $2, 'cost journal postgres-test')", [
      projectId,
      userId,
    ]);
    await pool.query(
      `insert into engine_chats (id, project_id, title, model)
       values ($1, $3, 'cost journal postgres-test', $4), ($2, $3, 'cost journal quick postgres-test', $4)`,
      [chatId, quickChatId, projectId, model],
    );
    for (const [index, versionId] of versionIds.entries()) {
      const owningChat = index >= versionNames.indexOf("kept") ? quickChatId : chatId;
      const messageId = `msg_gbjournal_${index}_${runTag}`;
      await pool.query("insert into engine_messages (id, chat_id, role, content) values ($1, $2, 'assistant', 'v')", [
        messageId,
        owningChat,
      ]);
      await pool.query(
        `insert into engine_versions (id, chat_id, message_id, version_number, files_json, edit_kind)
         values ($1, $2, $3, $4, $5, null)`,
        [versionId, owningChat, messageId, index + 1, JSON.stringify({ "app/page.tsx": "export default function Page() { return null; }" })],
      );
    }
    billing = await import("../../src/lib/db/services/generation-billing");
    guard = await import("../../src/lib/db/services/kostnadsfri-free-build-guard");
    db = (await import("../../src/lib/db/client")).db;
  }, 60_000);

  afterAll(async () => {
    if (!pool) return;
    await pool.query("delete from generation_billings where version_id = any($1::text[])", [versionIds]).catch(() => null);
    await pool
      .query("delete from llm_usage where id = any($1::text[]) or chat_id = any($2::text[])", [usageIds, [chatId, quickChatId]])
      .catch(() => null);
    await pool.query("delete from transactions where user_id = $1", [userId]).catch(() => null);
    await pool.query("delete from engine_chats where id = any($1::text[])", [[chatId, quickChatId]]).catch(() => null);
    await pool.query("delete from app_projects where id = $1", [projectId]).catch(() => null);
    await pool.query("delete from users where id = $1", [userId]).catch(() => null);
    await pool.end().catch(() => null);
  }, 60_000);

  it("SM-170: räknar misslyckade anrop med tokens i vår kostnad och inget av dem i kundens pris", async () => {
    const settings = await billing.getGenerationBillingSettings();
    const charge = (providerCostMicroUsd: number) =>
      calculateCustomerCharge({
        providerCostMicroUsd,
        usdToSekOre: settings.usdToSekOre,
        markupBasisPoints: settings.markupBasisPoints,
        sekPerCreditOre: settings.sekPerCreditOre,
      });
    const versionId = version("failed");
    await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: `claim-failed-${runTag}` });
    await insertUsage({ id: `usage_gbjournal_ok_${runTag}`, versionId });
    await insertUsage({ id: `usage_gbjournal_cut_${runTag}`, versionId, ok: false, errorCode: "output_truncated" });
    await insertUsage({ id: `usage_gbjournal_provider_${runTag}`, versionId, ok: false, errorCode: "provider_stream_error" });

    const first = await billing.settleGenerationBilling({ chatId, versionId, userId });
    expect(first).toMatchObject({ creditsCharged: charge(callCost).credits, providerCostMicroUsd: 3 * callCost });
    // Settled again: nothing more is charged (exactly once).
    await expect(billing.settleGenerationBilling({ chatId, versionId, userId })).resolves.toMatchObject({
      creditsCharged: charge(callCost).credits,
      creditsAddedThisRun: 0,
      creditsRefundedThisRun: 0,
    });
    expect(await marker(versionId)).toMatchObject({
      llm_calls: 3,
      credits_charged: charge(callCost).credits,
      provider_cost_microusd: 3 * callCost,
      provider_cost_ore: charge(3 * callCost).providerCostOre,
      billable_ore: charge(callCost).billableOre,
    });
    const { rows } = await pool.query<{ amount: number }>(
      "select amount from transactions where user_id = $1 and type = 'generation_usage'",
      [userId],
    );
    expect(rows.map((row) => row.amount)).toEqual([-charge(callCost).credits]);
    // Admin's served-tier lateral reads the same rows; its SQL must run in Postgres.
    await expect(billing.getGenerationBillingAdminData(1, 5)).resolves.toBeDefined();
  }, 60_000);

  it("SM-175: tar upp en markör som bara väntar på ett pris först vid ny usage eller ny pristabell", async () => {
    const versionId = version("unpriced");
    await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: `claim-unpriced-${runTag}` });
    await insertUsage({ id: `usage_gbjournal_unpriced_${runTag}`, versionId, model: unpricedModel, frozen: false });

    await expect(billing.settleGenerationBilling({ chatId, versionId, userId })).resolves.toMatchObject({
      status: "unpriced",
      creditsCharged: 0,
      unpricedModels: [unpricedModel],
    });
    expect((await marker(versionId))?.price_breakdown).toMatchObject({
      unpricedAtPriceVersion: billing.PRICE_TABLE_CONTENT_VERSION,
    });
    expect(await reconciliationCandidates([versionId])).toEqual([]);

    // Finding F3 on #2235: a model got its price in the table, and
    // `schemaVersion:verifiedAt` stayed. The marker was settled at the table
    // without that model; the reconciliation takes it up exactly once.
    const { [Object.keys(priceTable.models)[0]!]: _added, ...modelsBefore } = priceTable.models as Record<string, unknown>;
    expect(`${priceTable.schemaVersion}:${priceTable.verifiedAt}`).toBe(MODEL_PRICE_VERSION);
    await pool.query(
      `update generation_billings
          set price_breakdown = price_breakdown || jsonb_build_object('unpricedAtPriceVersion', $2::text)
        where version_id = $1`,
      [versionId, billing.priceTableContentVersion(modelsBefore)],
    );
    expect(await reconciliationCandidates([versionId])).toEqual([versionId]);
    await billing.settleGenerationBilling({ chatId, versionId, userId });
    expect(await reconciliationCandidates([versionId])).toEqual([]);
    await billing.settleGenerationBilling({ chatId, versionId, userId });
    expect(await reconciliationCandidates([versionId])).toEqual([]);

    // New usage on the version takes it up too, and its settlement leaves it again.
    await insertUsage({ id: `usage_gbjournal_unpriced_late_${runTag}`, versionId, model: unpricedModel, frozen: false });
    expect(await reconciliationCandidates([versionId])).toEqual([versionId]);
    await expect(billing.settleGenerationBilling({ chatId, versionId, userId })).resolves.toMatchObject({ status: "unpriced" });
    expect(await reconciliationCandidates([versionId])).toEqual([]);
  }, 60_000);

  // SM-208 (finding F6 on #2235): a failed call on a model without a price is
  // our cost only, so the customer's price and the marker's status wait for
  // nothing; the marker carries the table's content version under its own key,
  // and the reconciliation takes it up once when that version is not current.
  it("SM-208: tar upp en markör vars egna kostnad väntar på ett pris en gång per ny pristabell, oavsett status", async () => {
    const versionId = version("own_cost");
    await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: `claim-own-cost-${runTag}` });
    await insertUsage({ id: `usage_gbjournal_own_cost_ok_${runTag}`, versionId });
    await insertUsage({
      id: `usage_gbjournal_own_cost_failed_${runTag}`,
      versionId,
      model: unpricedModel,
      frozen: false,
      ok: false,
      errorCode: "provider_stream_error",
    });

    await expect(billing.settleGenerationBilling({ chatId, versionId, userId })).resolves.toMatchObject({
      status: "charged",
      unpricedModels: [],
    });
    const settled = await marker(versionId);
    expect(settled?.price_breakdown).toMatchObject({
      ownCostUnpricedModels: [unpricedModel],
      ownCostUnpricedAtPriceVersion: billing.PRICE_TABLE_CONTENT_VERSION,
    });
    // The customer's price waits for nothing: SM-175's mark stays off.
    expect(settled?.price_breakdown).not.toHaveProperty("unpricedAtPriceVersion");
    expect(await reconciliationCandidates([versionId])).toEqual([]);

    // Settled at a table without a model the current one has: taken up exactly once.
    const { [Object.keys(priceTable.models)[0]!]: _added, ...modelsBefore } = priceTable.models as Record<string, unknown>;
    await pool.query(
      `update generation_billings
          set price_breakdown = price_breakdown || jsonb_build_object('ownCostUnpricedAtPriceVersion', $2::text)
        where version_id = $1`,
      [versionId, billing.priceTableContentVersion(modelsBefore)],
    );
    expect(await reconciliationCandidates([versionId])).toEqual([versionId]);
    await expect(billing.settleGenerationBilling({ chatId, versionId, userId })).resolves.toMatchObject({
      status: "charged",
      creditsAddedThisRun: 0,
      creditsRefundedThisRun: 0,
    });
    expect(await reconciliationCandidates([versionId])).toEqual([]);

    // A marker settled before the field existed is taken up once too.
    await pool.query(
      "update generation_billings set price_breakdown = price_breakdown - 'ownCostUnpricedAtPriceVersion' where version_id = $1",
      [versionId],
    );
    expect(await reconciliationCandidates([versionId])).toEqual([versionId]);
    await billing.settleGenerationBilling({ chatId, versionId, userId });
    expect(await reconciliationCandidates([versionId])).toEqual([]);
    // The customer's charge never moved.
    expect(await marker(versionId)).toMatchObject({ status: "charged", credits_charged: settled?.credits_charged });
  }, 60_000);

  it("#2217: en shadow-rad med körningens nyckel kopplas aldrig till versionen och väcker ingen avstämning", async () => {
    const versionId = version("shadow");
    const claimKey = `claim-shadow-${runTag}`;
    await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey });
    // The customer's call, written before the version existed, carries the claim key.
    await insertUsage({ id: `usage_gbjournal_customer_${runTag}`, versionId: null, runId: claimKey, meta: { claimKey } });
    // The shadow calls as `recordLlmUsage` writes our own cost: the run's id, no version, no claim key.
    await insertUsage({
      id: `usage_gbjournal_shadow_${runTag}`,
      versionId: null,
      phase: "shadow",
      runId: claimKey,
      meta: { customerBillable: false },
    });
    await insertUsage({
      id: `usage_gbjournal_shadow_brief_${runTag}`,
      chatId: null,
      versionId: null,
      phase: "brief",
      runId: claimKey,
      meta: { customerBillable: false },
    });

    // The unattached customer call makes the marker a candidate.
    expect(await reconciliationCandidates([versionId])).toEqual([versionId]);
    await billing.reattributeGenerationBillingUsage({ chatId, versionId, claimKeys: [claimKey] });
    const { rows } = await pool.query<{ id: string; version_id: string | null }>(
      "select id, version_id from llm_usage where id = any($1::text[]) order by id",
      [[`usage_gbjournal_customer_${runTag}`, `usage_gbjournal_shadow_${runTag}`, `usage_gbjournal_shadow_brief_${runTag}`]],
    );
    expect(Object.fromEntries(rows.map((row) => [row.id, row.version_id]))).toEqual({
      [`usage_gbjournal_customer_${runTag}`]: versionId,
      [`usage_gbjournal_shadow_${runTag}`]: null,
      [`usage_gbjournal_shadow_brief_${runTag}`]: null,
    });

    await expect(billing.settleGenerationBilling({ chatId, versionId, userId })).resolves.toMatchObject({
      status: "charged",
      providerCostMicroUsd: callCost,
    });
    expect(await marker(versionId)).toMatchObject({ llm_calls: 1, provider_cost_microusd: callCost });
    // The shadow rows never make the settled marker a candidate again.
    expect(await reconciliationCandidates([versionId])).toEqual([]);
  }, 60_000);

  it("K4: bokningslåset ger exakt två gratis reparationer också när tio bokar samtidigt", async () => {
    const versionId = version("booking");
    await expect(
      billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: `claim-booking-${runTag}`, interruptedByOurFault: true }),
    ).resolves.toEqual({ streamInterruptionWaived: true });
    const requests = Array.from({ length: 10 }, (_, index) => ({ claimKey: `claim-booking-repair-${index}-${runTag}`, acceptPaid: index % 2 === 0 }));

    const bookings = await Promise.all(
      requests.map((request) => billing.bookStreamInterruptionRepair({ versionId, chatId, ...request })),
    );
    expect(bookings.filter((booking) => booking === "free")).toHaveLength(2);
    const ledger = billing.readStreamInterruptionRepairs((await marker(versionId))?.price_breakdown);
    expect(ledger.free).toHaveLength(2);
    // Every other request got paid with the customer's yes, and nothing without it.
    const paidKeys = requests.filter((request, index) => request.acceptPaid && bookings[index] === "paid").map((r) => r.claimKey);
    expect([...ledger.paid].sort()).toEqual([...paidKeys].sort());
    requests.forEach((request, index) => {
      if (bookings[index] === "free") return;
      expect(bookings[index]).toBe(request.acceptPaid ? "paid" : "cap_reached");
    });
    // The same request booked again gets the same answer and writes nothing new.
    const again = await Promise.all(
      requests.map((request) => billing.bookStreamInterruptionRepair({ versionId, chatId, ...request })),
    );
    expect(again).toEqual(bookings.map((booking) => booking));
    expect(billing.readStreamInterruptionRepairs((await marker(versionId))?.price_breakdown)).toEqual(ledger);
  }, 60_000);

  it("K4: vaktens JSON-fråga räknar inte vårt fel som kundens misslyckade försök", async () => {
    const entitlementId = `ent_gbjournal_${runTag}`;
    for (const name of ["kept", "released_ours", "released_customer"] as const) {
      await billing.establishGenerationBilling({ chatId: quickChatId, versionId: version(name), userId, claimKey: `claim-${name}-${runTag}` });
    }
    // A slot the chat still holds, one verification released after our provider's
    // stream stopped (the mark the marker keeps), and one it released otherwise.
    await pool.query(
      `update generation_billings set campaign_entitlement_id = $2, campaign_phase = 'quick_followup_1' where version_id = $1`,
      [version("kept"), entitlementId],
    );
    await pool.query(
      `update generation_billings
          set campaign_entitlement_id = null, campaign_phase = null,
              price_breakdown = '{"quickBuilderInterruptedByOurFault":true}'::jsonb
        where version_id = $1`,
      [version("released_ours")],
    );
    await pool.query(
      `update generation_billings set campaign_entitlement_id = null, campaign_phase = null, price_breakdown = '{}'::jsonb
        where version_id = $1`,
      [version("released_customer")],
    );
    // Six customer turns, one of which failed because of us (its generation row).
    for (let index = 0; index < 6; index += 1) {
      await pool.query("insert into engine_messages (id, chat_id, role, content) values ($1, $2, 'user', 'turn')", [
        `msg_gbjournal_turn_${index}_${runTag}`,
        quickChatId,
      ]);
    }
    await pool.query(
      `insert into engine_generation_logs (id, chat_id, model, success, error_message)
       values ($1, $2, $3, false, '[our fault] provider_quota')`,
      [`log_gbjournal_${runTag}`, quickChatId, model],
    );

    // 6 turns − 1 kept − 1 our generation row − 1 released after our fault = 3.
    await expect(db.transaction((tx) => guard.countFailedQuickFreeAttempts(tx, quickChatId))).resolves.toBe(3);
  }, 60_000);
});
