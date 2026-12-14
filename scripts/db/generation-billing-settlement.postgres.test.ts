// @vitest-environment node
/**
 * Postgres-backat kontraktstest för den ekonomiska generationssettlementen.
 *
 * De rena enhetstesterna kan bevisa hur kostnaden räknas, men inte att
 * användarrättigheten, saldot, transaktionsloggen och den unika billing-raden
 * ändras atomiskt och idempotent i riktig Postgres. Det här testet kör därför
 * den faktiska `settleGenerationBilling`-funktionen mot fyra färdigställda
 * versioner: kontots tre första blir gratis (H25), den fjärde debiteras enligt
 * den aktiva settings-raden och återkörningar får inte skapa en andra
 * debitering.
 *
 * Säkerhet: testet SKRIVER rader och vägrar allt utom en dev-target via repots
 * `check-db-env-target.mjs`. Alla id:n har ett unikt körprefix. Billing- och
 * usage-tabellerna saknar medvetet FK/cascade, så `afterAll` raderar dem
 * explicit innan resten av testgrafen tas bort.
 *
 * Migrationens historiska backfill körs inte om här: den uppdaterar riktiga
 * befintliga användare och är därför olämplig mot en delad dev-databas. Testet
 * verifierar i stället kolumnerna/defaulten/indexet som settlementen kräver.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { config as loadEnvFile } from "dotenv";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { CREDIT_PACKAGE_SEK_PER_CREDIT_ORE } from "../../src/lib/billing/credit-packages";
import { calculateCustomerCharge, calculateModelCost } from "../../src/lib/billing/model-cost";
import { GENERATION_OVERDRAFT_CREDITS } from "../../src/lib/credits/pricing";
import { checkDbEnvTarget, loadDbTargets, resolveConfiguredDbUrl } from "./check-db-env-target.mjs";
import { resolveSslConfig } from "./db-ssl.mjs";

// Vitest laddar inte `.env.local`. En explicit CI-URL ska alltid vinna.
if (existsSync(".env.local")) loadEnvFile({ path: ".env.local", override: false });

function resolveDevDbUrl(): { url: string | null; reason: string } {
  const resolved = resolveConfiguredDbUrl(process.env);
  if (!resolved) return { url: null, reason: "ingen databas-URL i env" };

  const verdict = checkDbEnvTarget({
    expect: "dev",
    urlValue: resolved.value,
    targets: loadDbTargets(),
  });
  return verdict.ok
    ? { url: resolved.value, reason: verdict.message }
    : { url: null, reason: verdict.message };
}

const target = resolveDevDbUrl();
const requireDb = process.env.REQUIRE_POSTGRES_TESTS?.trim() === "1";

if (!target.url) {
  const message =
    `[generation-billing.postgres] ingen användbar dev-databas: ${target.reason}. ` +
    "Kör med en dev-POSTGRES_URL (t.ex. ur .env.local) eller CI:s tillfälliga Postgres.";
  if (requireDb) {
    throw new Error(
      `${message} REQUIRE_POSTGRES_TESTS=1 är satt, så ett hopp räknas som fel ` +
        "(annars hade grinden blivit grön utan att settlement-kontraktet testats).",
    );
  }
  console.warn(`${message} SKIPPAS.`);
}

describe.skipIf(!target.url)("generationsdebitering mot riktig Postgres", () => {
  const runTag = randomUUID();
  const userId = `usr_gbtest_${runTag}`;
  const projectId = `prj_gbtest_${runTag}`;
  const chatId = `chat_gbtest_${runTag}`;
  const firstMessageId = `msg_gbtest_1_${runTag}`;
  const secondMessageId = `msg_gbtest_2_${runTag}`;
  const firstVersionId = `ver_gbtest_1_${runTag}`;
  const secondVersionId = `ver_gbtest_2_${runTag}`;
  const firstUsageId = `usage_gbtest_1_${runTag}`;
  const secondUsageId = `usage_gbtest_2_${runTag}`;
  // H25: kontots tre första versioner är gratis, så kontraktet behöver fyra.
  const thirdMessageId = `msg_gbtest_3_${runTag}`;
  const fourthMessageId = `msg_gbtest_4_${runTag}`;
  const thirdVersionId = `ver_gbtest_3_${runTag}`;
  const fourthVersionId = `ver_gbtest_4_${runTag}`;
  const thirdUsageId = `usage_gbtest_3_${runTag}`;
  const fourthUsageId = `usage_gbtest_4_${runTag}`;
  const lateUsageId = `usage_gbtest_late_${runTag}`;
  // F07 step 2 (R2): the usage of two paid repair requests.
  const ordinaryRepairUsageId = `usage_gbtest_r2_ordinary_${runTag}`;
  const waivedRepairUsageId = `usage_gbtest_r2_waived_${runTag}`;
  const autofixRepairUsageId = `usage_gbtest_r2_autofix_${runTag}`;
  const secondWaivedRepairUsageId = `usage_gbtest_r2_waived_2_${runTag}`;
  // SM-221: a noted autofix and a paid route repair our fault ended.
  const sm221AutofixUsageId = `usage_gbtest_sm221_autofix_${runTag}`;
  const sm221RouteUsageId = `usage_gbtest_sm221_route_${runTag}`;
  const repairUsageIds = [
    ordinaryRepairUsageId, waivedRepairUsageId, autofixRepairUsageId, secondWaivedRepairUsageId,
    sm221AutofixUsageId, sm221RouteUsageId,
  ];
  const historicalUserId = `usr_gbtest_historical_${runTag}`;
  const historicalProjectId = `prj_gbtest_historical_${runTag}`;
  const historicalChatId = `chat_gbtest_historical_${runTag}`;
  const historicalMessageId = `msg_gbtest_historical_${runTag}`;
  const historicalVersionId = `ver_gbtest_historical_${runTag}`;
  const historicalOldUsageId = `usage_gbtest_historical_old_${runTag}`;
  const historicalNewUsageId = `usage_gbtest_historical_new_${runTag}`;
  const zeroUserId = `usr_gbtest_zero_${runTag}`;
  const zeroProjectId = `prj_gbtest_zero_${runTag}`;
  const zeroChatId = `chat_gbtest_zero_${runTag}`;
  const zeroFirstMessageId = `msg_gbtest_zero_1_${runTag}`;
  const zeroSecondMessageId = `msg_gbtest_zero_2_${runTag}`;
  const zeroFirstVersionId = `ver_gbtest_zero_1_${runTag}`;
  const zeroSecondVersionId = `ver_gbtest_zero_2_${runTag}`;
  const zeroFirstUsageId = `usage_gbtest_zero_1_${runTag}`;
  const zeroSecondUsageId = `usage_gbtest_zero_2_${runTag}`;
  const zeroThirdMessageId = `msg_gbtest_zero_3_${runTag}`;
  const zeroFourthMessageId = `msg_gbtest_zero_4_${runTag}`;
  const zeroThirdVersionId = `ver_gbtest_zero_3_${runTag}`;
  const zeroFourthVersionId = `ver_gbtest_zero_4_${runTag}`;
  const zeroThirdUsageId = `usage_gbtest_zero_3_${runTag}`;
  const zeroFourthUsageId = `usage_gbtest_zero_4_${runTag}`;
  const versionIds = [firstVersionId, secondVersionId, thirdVersionId, fourthVersionId];
  const zeroVersionIds = [
    zeroFirstVersionId,
    zeroSecondVersionId,
    zeroThirdVersionId,
    zeroFourthVersionId,
  ];
  const initialBalance = 1_000_000;
  const frozenCostMicroUsd = 1_000_000;
  // H03: nollsaldo-racet behöver en kostnad över övertrasseringsgränsen
  // (10 credits) vid varje rimlig prisinställning, så att avskrivningen syns.
  const zeroCostMicroUsd = 20_000_000;
  const model = "gpt-5.6-luna";
  const inputTokens = 1_000;
  const outputTokens = 100;

  let pool: Pool;
  let billing: typeof import("../../src/lib/db/services/generation-billing");

  beforeAll(async () => {
    pool = new Pool({
      connectionString: target.url!,
      ssl: resolveSslConfig(target.url!),
      max: 3,
    });

    await pool.query(
      `insert into users (
         id, email, name, provider, diamonds, free_generation_available, email_verified
       ) values ($1, $2, $3, 'email', $4, true, true)`,
      [userId, `generation-billing-${runTag}@example.invalid`, "Billing contract", initialBalance],
    );
    await pool.query(
      `insert into users (
         id, email, name, provider, diamonds, free_generation_available, email_verified
       ) values ($1, $2, $3, 'email', $4, true, true)`,
      [
        historicalUserId,
        `generation-billing-historical-${runTag}@example.invalid`,
        "Historical billing contract",
        initialBalance,
      ],
    );
    await pool.query(
      `insert into users (
         id, email, name, provider, diamonds, free_generation_available, email_verified
       ) values ($1, $2, $3, 'email', 0, true, true)`,
      [zeroUserId, `generation-billing-zero-${runTag}@example.invalid`, "Zero balance race"],
    );
    await pool.query("insert into app_projects (id, user_id, name) values ($1, $2, $3)", [
      projectId,
      userId,
      "generation billing postgres-test",
    ]);
    await pool.query(
      "insert into engine_chats (id, project_id, title, model) values ($1, $2, $3, $4)",
      [chatId, projectId, "generation billing postgres-test", model],
    );
    await pool.query("insert into app_projects (id, user_id, name) values ($1, $2, $3)", [
      historicalProjectId,
      historicalUserId,
      "historical generation billing postgres-test",
    ]);
    await pool.query(
      "insert into engine_chats (id, project_id, title, model) values ($1, $2, $3, $4)",
      [
        historicalChatId,
        historicalProjectId,
        "historical generation billing postgres-test",
        model,
      ],
    );
    await pool.query("insert into app_projects (id, user_id, name) values ($1, $2, $3)", [
      zeroProjectId,
      zeroUserId,
      "zero balance generation race",
    ]);
    await pool.query(
      "insert into engine_chats (id, project_id, title, model) values ($1, $2, $3, $4)",
      [zeroChatId, zeroProjectId, "zero balance generation race", model],
    );
    await pool.query(
      `insert into engine_messages (id, chat_id, role, content)
       values ($1, $5, 'assistant', 'first'), ($2, $5, 'assistant', 'second'),
              ($3, $5, 'assistant', 'third'), ($4, $5, 'assistant', 'fourth')`,
      [firstMessageId, secondMessageId, thirdMessageId, fourthMessageId, chatId],
    );
    await pool.query(
      `insert into engine_versions (
         id, chat_id, message_id, version_number, files_json, edit_kind
       ) values
         ($1, $5, $6, 1, $10, null),
         ($2, $5, $7, 2, $10, null),
         ($3, $5, $8, 3, $10, null),
         ($4, $5, $9, 4, $10, null)`,
      [
        firstVersionId,
        secondVersionId,
        thirdVersionId,
        fourthVersionId,
        chatId,
        firstMessageId,
        secondMessageId,
        thirdMessageId,
        fourthMessageId,
        JSON.stringify({ "app/page.tsx": "export default function Page() { return null; }" }),
      ],
    );
    await pool.query(
      `insert into engine_messages (id, chat_id, role, content)
       values ($1, $5, 'assistant', 'zero first'), ($2, $5, 'assistant', 'zero second'),
              ($3, $5, 'assistant', 'zero third'), ($4, $5, 'assistant', 'zero fourth')`,
      [zeroFirstMessageId, zeroSecondMessageId, zeroThirdMessageId, zeroFourthMessageId, zeroChatId],
    );
    await pool.query(
      `insert into engine_versions (
         id, chat_id, message_id, version_number, files_json, edit_kind
       ) values
         ($1, $5, $6, 1, $10, null),
         ($2, $5, $7, 2, $10, null),
         ($3, $5, $8, 3, $10, null),
         ($4, $5, $9, 4, $10, null)`,
      [
        zeroFirstVersionId,
        zeroSecondVersionId,
        zeroThirdVersionId,
        zeroFourthVersionId,
        zeroChatId,
        zeroFirstMessageId,
        zeroSecondMessageId,
        zeroThirdMessageId,
        zeroFourthMessageId,
        JSON.stringify({ "app/page.tsx": "export default function Zero() { return null; }" }),
      ],
    );
    await pool.query(
      `insert into engine_messages (id, chat_id, role, content)
       values ($1, $2, 'assistant', 'historical')`,
      [historicalMessageId, historicalChatId],
    );
    await pool.query(
      `insert into engine_versions (
         id, chat_id, message_id, version_number, files_json, edit_kind
       ) values ($1, $2, $3, 1, $4, null)`,
      [
        historicalVersionId,
        historicalChatId,
        historicalMessageId,
        JSON.stringify({ "app/page.tsx": "export default function Historical() { return null; }" }),
      ],
    );

    const costBreakdown = calculateModelCost(model, {
      inputTokens,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens,
      reasoningTokens: 0,
    });
    if (!costBreakdown) throw new Error(`Testmodellen ${model} saknar pris`);

    await pool.query(
      `insert into llm_usage (
         id, chat_id, version_id, user_id, phase, provider, model,
         input_tokens, cached_input_tokens, cache_write_tokens, output_tokens,
         reasoning_tokens, cost_microusd, pricing_version, cost_breakdown, ok
       ) values
         ($1, $3, $4, $5, 'codegen', 'openai', $6, $7, 0, 0, $8, 0, $9, 'gbtest-v1', $10, true),
         ($2, $3, $11, $5, 'codegen', 'openai', $6, $7, 0, 0, $8, 0, $9, 'gbtest-v1', $10, true),
         ($12, $3, $13, $5, 'codegen', 'openai', $6, $7, 0, 0, $8, 0, $9, 'gbtest-v1', $10, true),
         ($14, $3, $15, $5, 'codegen', 'openai', $6, $7, 0, 0, $8, 0, $9, 'gbtest-v1', $10, true)`,
      [
        firstUsageId,
        secondUsageId,
        chatId,
        firstVersionId,
        userId,
        model,
        inputTokens,
        outputTokens,
        frozenCostMicroUsd,
        JSON.stringify({ ...costBreakdown, priceVersion: "gbtest-v1" }),
        secondVersionId,
        thirdUsageId,
        thirdVersionId,
        fourthUsageId,
        fourthVersionId,
      ],
    );
    await pool.query(
      `insert into llm_usage (
         id, chat_id, version_id, user_id, phase, provider, model,
         input_tokens, cached_input_tokens, cache_write_tokens, output_tokens,
         reasoning_tokens, cost_microusd, pricing_version, cost_breakdown, ok
       ) values
         ($1, $3, $4, $5, 'codegen', 'openai', $6, $7, 0, 0, $8, 0, $9, 'gbtest-v1', $10, true),
         ($2, $3, $11, $5, 'codegen', 'openai', $6, $7, 0, 0, $8, 0, $9, 'gbtest-v1', $10, true),
         ($12, $3, $13, $5, 'codegen', 'openai', $6, $7, 0, 0, $8, 0, $9, 'gbtest-v1', $10, true),
         ($14, $3, $15, $5, 'codegen', 'openai', $6, $7, 0, 0, $8, 0, $9, 'gbtest-v1', $10, true)`,
      [
        zeroFirstUsageId,
        zeroSecondUsageId,
        zeroChatId,
        zeroFirstVersionId,
        zeroUserId,
        model,
        inputTokens,
        outputTokens,
        zeroCostMicroUsd,
        JSON.stringify({ ...costBreakdown, priceVersion: "gbtest-v1" }),
        zeroSecondVersionId,
        zeroThirdUsageId,
        zeroThirdVersionId,
        zeroFourthUsageId,
        zeroFourthVersionId,
      ],
    );
    await pool.query(
      `insert into llm_usage (
         id, chat_id, version_id, user_id, phase, provider, model,
         input_tokens, cached_input_tokens, cache_write_tokens, output_tokens,
         reasoning_tokens, cost_microusd, pricing_version, cost_breakdown, ok, created_at
       ) values (
         $1, $2, $3, $4, 'historical-codegen', 'openai', $5,
         $6, 0, 0, $7, 0, $8, 'gbtest-v1', $9, true, NOW() - INTERVAL '1 day'
       )`,
      [
        historicalOldUsageId,
        historicalChatId,
        historicalVersionId,
        historicalUserId,
        model,
        inputTokens,
        outputTokens,
        frozenCostMicroUsd,
        JSON.stringify({ ...costBreakdown, priceVersion: "gbtest-v1" }),
      ],
    );

    // Ladda efter env-grinden och seedningen: db/client läser URL:en vid import.
    billing = await import("../../src/lib/db/services/generation-billing");
  }, 60_000);

  beforeEach(async () => {
    await pool.query("delete from generation_billings where version_id = any($1::text[])", [
      [...versionIds, historicalVersionId, ...zeroVersionIds],
    ]);
    await pool.query("delete from transactions where user_id = any($1::text[])", [
      [userId, historicalUserId, zeroUserId],
    ]);
    await pool.query("delete from llm_usage where id = any($1::text[])", [
      [lateUsageId, historicalNewUsageId, ...repairUsageIds],
    ]);
    await pool.query(
      `update users
          set diamonds = $2,
              free_generation_available = true,
              free_generation_claimed_version_id = null,
              free_generation_claimed_at = null
        where id = any($1::text[])`,
      [[userId, historicalUserId], initialBalance],
    );
    await pool.query(
      `update users
          set diamonds = 0,
              free_generation_available = true,
              free_generation_claimed_version_id = null,
              free_generation_claimed_at = null
        where id = $1`,
      [zeroUserId],
    );
  });

  afterAll(async () => {
    if (!pool) return;
    await pool
      .query("delete from generation_billings where version_id = any($1::text[])", [
        [...versionIds, historicalVersionId, ...zeroVersionIds],
      ])
      .catch(() => null);
    await pool
      .query("delete from llm_usage where id = any($1::text[])", [
        [
          firstUsageId,
          secondUsageId,
          thirdUsageId,
          fourthUsageId,
          lateUsageId,
          historicalOldUsageId,
          historicalNewUsageId,
          zeroFirstUsageId,
          zeroSecondUsageId,
          zeroThirdUsageId,
          zeroFourthUsageId,
          ...repairUsageIds,
        ],
      ])
      .catch(() => null);
    await pool
      .query("delete from transactions where user_id = any($1::text[])", [
        [userId, historicalUserId, zeroUserId],
      ])
      .catch(() => null);
    await pool
      .query("delete from engine_chats where id = any($1::text[])", [
        [chatId, historicalChatId, zeroChatId],
      ])
      .catch(() => null);
    await pool
      .query("delete from app_projects where id = any($1::text[])", [
        [projectId, historicalProjectId, zeroProjectId],
      ])
      .catch(() => null);
    await pool
      .query("delete from users where id = any($1::text[])", [
        [userId, historicalUserId, zeroUserId],
      ])
      .catch(() => null);
    await pool.end().catch(() => null);
  }, 60_000);

  it("har migrationens settlement-kolumner, default och versionsunika index", async () => {
    const { rows: columns } = await pool.query<{
      table_name: string;
      column_name: string;
      column_default: string | null;
    }>(
      `select table_name, column_name, column_default
         from information_schema.columns
        where table_schema = 'public'
          and (table_name, column_name) in (
            ('users', 'free_generation_available'),
            ('users', 'free_generation_claimed_version_id'),
            ('generation_billings', 'free_generation_eligible'),
            ('generation_billings', 'free_generation_applied'),
            ('generation_billings', 'claim_keys'),
            ('generation_billings', 'usage_started_at'),
            ('llm_usage', 'cost_microusd'),
            ('llm_usage', 'cost_breakdown')
          )`,
    );
    const byKey = new Map(
      columns.map((row) => [`${row.table_name}.${row.column_name}`, row.column_default]),
    );
    expect(byKey.size).toBe(8);
    expect(byKey.get("users.free_generation_available")).toMatch(/true/i);
    expect(byKey.has("users.free_generation_claimed_version_id")).toBe(true);
    expect(byKey.get("generation_billings.free_generation_eligible")).toMatch(/true/i);
    expect(byKey.get("generation_billings.free_generation_applied")).toMatch(/false/i);
    expect(byKey.get("generation_billings.claim_keys")).toMatch(/'\[\]'::jsonb/i);
    expect(byKey.has("generation_billings.usage_started_at")).toBe(true);

    const { rows: indexes } = await pool.query<{ indexdef: string }>(
      `select indexdef from pg_indexes
        where schemaname = 'public'
          and tablename = 'generation_billings'
          and indexname = 'generation_billings_version_unique'`,
    );
    expect(indexes[0]?.indexdef).toContain("UNIQUE");
    expect(indexes[0]?.indexdef).toContain("version_id");
  });

  it("kan inte skapa billingrad eller konsumera entitlement från usage utan finalize-markör", async () => {
    const result = await billing.settleExistingGenerationBillingIfPresent({
      chatId,
      versionId: firstVersionId,
      userId,
    });
    expect(result).toBeNull();

    const { rows: userRows } = await pool.query<{
      diamonds: number;
      free_generation_available: boolean;
      free_generation_claimed_version_id: string | null;
    }>(
      `select diamonds, free_generation_available, free_generation_claimed_version_id
         from users where id = $1`,
      [userId],
    );
    expect(userRows[0]).toEqual({
      diamonds: initialBalance,
      free_generation_available: true,
      free_generation_claimed_version_id: null,
    });

    const { rows: billingRows } = await pool.query<{ count: string }>(
      "select count(*)::text as count from generation_billings where version_id = $1",
      [firstVersionId],
    );
    expect(billingRows[0]?.count).toBe("0");

    const { rows: transactionRows } = await pool.query<{ count: string }>(
      "select count(*)::text as count from transactions where user_id = $1",
      [userId],
    );
    expect(transactionRows[0]?.count).toBe("0");
  }, 60_000);

  it("debiterar markerless historisk repair endast från den durabla usage-gränsen", async () => {
    const settings = await billing.getGenerationBillingSettings();
    const expectedCharge = calculateCustomerCharge({
      providerCostMicroUsd: frozenCostMicroUsd,
      usdToSekOre: settings.usdToSekOre,
      markupBasisPoints: settings.markupBasisPoints,
      sekPerCreditOre: settings.sekPerCreditOre,
    });
    const claimA = `claim-historical-a-${runTag}`;
    const claimB = `claim-historical-b-${runTag}`;

    await billing.establishGenerationBilling({
      chatId: historicalChatId,
      versionId: historicalVersionId,
      userId: historicalUserId,
      claimKey: claimA,
      freeGenerationEligible: false,
      usageStartsAtNow: true,
    });
    const { rows: beforeRetry } = await pool.query<{
      usage_started_at: Date;
      markup_basis_points: number;
      usd_to_sek_ore: number;
      sek_per_credit_ore: number;
    }>(
      `select usage_started_at, markup_basis_points, usd_to_sek_ore, sek_per_credit_ore
         from generation_billings where version_id = $1`,
      [historicalVersionId],
    );
    expect(beforeRetry[0]?.usage_started_at).toBeInstanceOf(Date);
    // H03 E1: även när databasens rad står kvar på migrationens 300 öre fryses
    // aldrig ett kreditvärde över paketpriset.
    expect(settings.sekPerCreditOre).toBeLessThanOrEqual(CREDIT_PACKAGE_SEK_PER_CREDIT_ORE);
    expect(beforeRetry[0]?.sek_per_credit_ore).toBe(settings.sekPerCreditOre);

    // A subsequent request may append its claim key through the same
    // idempotent conflict path, but must not move the boundary or re-freeze
    // the active pricing settings.
    await billing.establishGenerationBilling({
      chatId: historicalChatId,
      versionId: historicalVersionId,
      userId: historicalUserId,
      claimKey: claimB,
      freeGenerationEligible: false,
      usageStartsAtNow: true,
    });

    const newBreakdown = calculateModelCost(model, {
      inputTokens,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens,
      reasoningTokens: 0,
    });
    if (!newBreakdown) throw new Error(`Testmodellen ${model} saknar pris`);
    await pool.query(
      `insert into llm_usage (
         id, chat_id, version_id, user_id, phase, provider, model,
         input_tokens, cached_input_tokens, cache_write_tokens, output_tokens,
         reasoning_tokens, cost_microusd, pricing_version, cost_breakdown, ok
       ) values (
         $1, $2, $3, $4, 'manual-repair', 'openai', $5,
         $6, 0, 0, $7, 0, $8, 'gbtest-v1', $9, true
       )`,
      [
        historicalNewUsageId,
        historicalChatId,
        historicalVersionId,
        historicalUserId,
        model,
        inputTokens,
        outputTokens,
        frozenCostMicroUsd,
        JSON.stringify({ ...newBreakdown, priceVersion: "gbtest-v1" }),
      ],
    );

    const settled = await billing.settleGenerationBilling({
      chatId: historicalChatId,
      versionId: historicalVersionId,
      userId: historicalUserId,
    });
    expect(settled).toMatchObject({
      status: "charged",
      creditsCharged: expectedCharge.credits,
      providerCostMicroUsd: frozenCostMicroUsd,
      freeGenerationApplied: false,
    });

    const { rows: billingRows } = await pool.query<{
      usage_started_at: Date;
      markup_basis_points: number;
      usd_to_sek_ore: number;
      sek_per_credit_ore: number;
      provider_cost_microusd: number;
      llm_calls: number;
      claim_keys: string[];
    }>(
      `select usage_started_at, markup_basis_points, usd_to_sek_ore,
              sek_per_credit_ore, provider_cost_microusd, llm_calls, claim_keys
         from generation_billings where version_id = $1`,
      [historicalVersionId],
    );
    expect(billingRows[0]).toMatchObject({
      usage_started_at: beforeRetry[0].usage_started_at,
      markup_basis_points: beforeRetry[0].markup_basis_points,
      usd_to_sek_ore: beforeRetry[0].usd_to_sek_ore,
      sek_per_credit_ore: beforeRetry[0].sek_per_credit_ore,
      provider_cost_microusd: frozenCostMicroUsd,
      llm_calls: 1,
      claim_keys: [claimA, claimB],
    });

    const { rows: userRows } = await pool.query<{
      diamonds: number;
      free_generation_available: boolean;
      free_generation_claimed_version_id: string | null;
    }>(
      `select diamonds, free_generation_available, free_generation_claimed_version_id
         from users where id = $1`,
      [historicalUserId],
    );
    expect(userRows[0]).toEqual({
      diamonds: initialBalance - expectedCharge.credits,
      free_generation_available: true,
      free_generation_claimed_version_id: null,
    });

    const { rows: usageRows } = await pool.query<{
      id: string;
      is_included: boolean;
    }>(
      `select lu.id, lu.created_at >= gb.usage_started_at as is_included
         from llm_usage lu
         join generation_billings gb on gb.version_id = lu.version_id
        where lu.id = any($1::text[])
        order by lu.id`,
      [[historicalOldUsageId, historicalNewUsageId]],
    );
    expect(new Map(usageRows.map((row) => [row.id, row.is_included]))).toEqual(
      new Map([
        [historicalOldUsageId, false],
        [historicalNewUsageId, true],
      ]),
    );
  }, 60_000);

  // Ägarbeslut 2026-12-12 och granskningsfynd på #2201: undantaget skrivs bara
  // när markören skapas, och svaret säger om just det här anropet skrev det
  // (`xmax = 0` i RETURNING), så körloggens rad räknar rätt versioner.
  it("skriver undantaget bara när markören skapas och svarar om det skrevs", async () => {
    const waivedVersionId = `ver_gbtest_waived_${runTag}`;
    const target = {
      chatId: historicalChatId,
      versionId: waivedVersionId,
      userId: historicalUserId,
      claimKey: `claim-waived-${runTag}`,
      interruptedByOurFault: true,
    };
    try {
      await expect(billing.establishGenerationBilling(target)).resolves.toEqual({ streamInterruptionWaived: true });
      await expect(
        billing.establishGenerationBilling({ ...target, claimKey: `claim-waived-retry-${runTag}` }),
      ).resolves.toEqual({ streamInterruptionWaived: false });
      const { rows } = await pool.query<{ price_breakdown: Record<string, unknown> | null }>(
        "select price_breakdown from generation_billings where version_id = $1",
        [waivedVersionId],
      );
      expect(rows[0]?.price_breakdown).toMatchObject({ streamInterruptionWaived: true });
    } finally {
      await pool.query("delete from generation_billings where version_id = $1", [waivedVersionId]);
    }
  }, 60_000);

  it("H03/H25: låter den fjärde av fyra parallella nollsaldo-generationer gå högst 10 credits under noll och skriver av resten", async () => {
    const settings = await billing.getGenerationBillingSettings();
    const expectedCharge = calculateCustomerCharge({
      providerCostMicroUsd: zeroCostMicroUsd,
      usdToSekOre: settings.usdToSekOre,
      markupBasisPoints: settings.markupBasisPoints,
      sekPerCreditOre: settings.sekPerCreditOre,
    });
    const expectedAdded = Math.min(expectedCharge.credits, GENERATION_OVERDRAFT_CREDITS);
    const expectedWrittenOff = expectedCharge.credits - expectedAdded;
    expect(expectedWrittenOff).toBeGreaterThan(0);

    await Promise.all(
      zeroVersionIds.map((versionId) =>
        billing.establishGenerationBilling({
          chatId: zeroChatId,
          versionId,
          userId: zeroUserId,
          claimKey: `claim-${versionId}`,
        }),
      ),
    );

    // Alla versioner är redan levererade. Ingen av avräkningarna får kasta, och
    // användarradens lås ger exakt tre av dem kontots gratisplatser (H25).
    const settlements = await Promise.all(
      zeroVersionIds.map(async (versionId) => ({
        versionId,
        result: await billing.settleGenerationBilling({
          chatId: zeroChatId,
          versionId,
          userId: zeroUserId,
        }),
      })),
    );
    const freeSettlements = settlements.filter(
      (settlement) => settlement.result.status === "free_generation",
    );
    const writtenOffSettlements = settlements.filter(
      (settlement) => settlement.result.status === "written_off",
    );
    expect(freeSettlements).toHaveLength(3);
    expect(writtenOffSettlements).toHaveLength(1);
    for (const freeSettlement of freeSettlements) {
      expect(freeSettlement.result).toMatchObject({
        creditsCharged: 0,
        creditsAddedThisRun: 0,
        creditsWrittenOff: 0,
        freeGenerationApplied: true,
      });
    }
    const freeVersionIds = freeSettlements.map((settlement) => settlement.versionId);
    const writtenOffSettlement = writtenOffSettlements[0];
    expect(writtenOffSettlement?.result).toMatchObject({
      creditsCharged: expectedAdded,
      creditsAddedThisRun: expectedAdded,
      creditsWrittenOff: expectedWrittenOff,
      // Strömmens saldobesked läser detta: saldot efter avräkningen, under samma lås.
      balanceAfter: -expectedAdded,
      freeGenerationApplied: false,
    });
    const writtenOffVersionId = writtenOffSettlement!.versionId;

    // En ny avstämning, även efter påfyllning, tar aldrig ut avskrivningen igen.
    await pool.query("update users set diamonds = 1000 where id = $1", [zeroUserId]);
    const retry = await billing.settleGenerationBilling({
      chatId: zeroChatId,
      versionId: writtenOffVersionId,
      userId: zeroUserId,
    });
    expect(retry).toMatchObject({
      status: "written_off",
      creditsCharged: expectedAdded,
      creditsAddedThisRun: 0,
      creditsRefundedThisRun: 0,
      creditsWrittenOff: expectedWrittenOff,
      balanceAfter: 1000,
    });

    const { rows: userRows } = await pool.query<{
      diamonds: number;
      free_generation_available: boolean;
      free_generation_claimed_version_id: string | null;
    }>(
      `select diamonds, free_generation_available, free_generation_claimed_version_id
         from users where id = $1`,
      [zeroUserId],
    );
    expect(userRows[0]).toMatchObject({
      diamonds: 1000,
      free_generation_available: false,
    });
    // Den som tog sista gratisplatsen står kvar som claimad version.
    expect(freeVersionIds).toContain(userRows[0]?.free_generation_claimed_version_id);

    const { rows: billingRows } = await pool.query<{
      version_id: string;
      status: string;
      credits_charged: number;
      free_generation_applied: boolean;
      llm_calls: number;
      transaction_ids: string[] | null;
      written_off: number | null;
    }>(
      `select version_id, status, credits_charged,
              free_generation_applied, llm_calls, transaction_ids,
              (price_breakdown ->> 'writtenOffCredits')::integer as written_off
         from generation_billings
        where version_id = any($1::text[])
        order by version_id`,
      [zeroVersionIds],
    );
    const byVersion = new Map(billingRows.map((row) => [row.version_id, row]));
    for (const versionId of freeVersionIds) {
      expect(byVersion.get(versionId)).toMatchObject({
        status: "free_generation",
        credits_charged: 0,
        free_generation_applied: true,
        llm_calls: 1,
        transaction_ids: [],
        written_off: null,
      });
    }
    expect(byVersion.get(writtenOffVersionId)).toMatchObject({
      status: "written_off",
      credits_charged: expectedAdded,
      free_generation_applied: false,
      llm_calls: 1,
      written_off: expectedWrittenOff,
    });
    expect(byVersion.get(writtenOffVersionId)?.transaction_ids).toHaveLength(1);

    const { rows: transactionRows } = await pool.query<{
      amount: number;
      balance_after: number;
    }>("select amount, balance_after from transactions where user_id = $1", [zeroUserId]);
    expect(transactionRows).toEqual([
      { amount: -expectedAdded, balance_after: -expectedAdded },
    ]);
  }, 60_000);

  it("H25: ger kontots tre första versioner gratis, debiterar den fjärde och är idempotent vid återkörning", async () => {
    const settings = await billing.getGenerationBillingSettings();
    const expectedCharge = calculateCustomerCharge({
      providerCostMicroUsd: frozenCostMicroUsd,
      usdToSekOre: settings.usdToSekOre,
      markupBasisPoints: settings.markupBasisPoints,
      sekPerCreditOre: settings.sekPerCreditOre,
    });
    expect(expectedCharge.credits).toBeGreaterThan(0);

    const readUser = async () => {
      const { rows } = await pool.query<{
        diamonds: number;
        free_generation_available: boolean;
        free_generation_claimed_version_id: string | null;
        free_generation_claimed_at: Date | null;
      }>(
        `select diamonds, free_generation_available,
                free_generation_claimed_version_id, free_generation_claimed_at
           from users where id = $1`,
        [userId],
      );
      return rows[0];
    };

    // Alla fyra generationerna har passerat samma entitlement-aware preflight.
    await Promise.all(
      versionIds.map((versionId) =>
        billing.establishGenerationBilling({
          chatId,
          versionId,
          userId,
          claimKey: `claim-${versionId}`,
        }),
      ),
    );
    await billing.establishGenerationBilling({
      chatId,
      versionId: firstVersionId,
      userId,
      claimKey: `claim-extra-${firstVersionId}`,
    });

    // Bygget och den första ändringen: båda gratis, flaggan står kvar.
    for (const versionId of [firstVersionId, secondVersionId]) {
      expect(await billing.settleGenerationBilling({ chatId, versionId, userId })).toMatchObject({
        status: "free_generation",
        creditsCharged: 0,
        creditsAddedThisRun: 0,
        freeGenerationApplied: true,
      });
      expect(await readUser()).toMatchObject({
        diamonds: initialBalance,
        free_generation_available: true,
        free_generation_claimed_version_id: versionId,
      });
    }

    // Den tredje och fjärde avräknas samtidigt. Settlement-raderna låses
    // separat, så det är användarradens FOR UPDATE som måste ge exakt en av
    // dem kontots sista gratisplats.
    const raced = await Promise.all(
      [thirdVersionId, fourthVersionId].map(async (versionId) => ({
        versionId,
        result: await billing.settleGenerationBilling({ chatId, versionId, userId }),
      })),
    );
    const lastFreeSettlement = raced.find(
      (settlement) => settlement.result.status === "free_generation",
    );
    const chargedSettlement = raced.find((settlement) => settlement.result.status === "charged");
    expect(lastFreeSettlement).toBeDefined();
    expect(chargedSettlement).toBeDefined();
    expect(lastFreeSettlement?.result).toMatchObject({
      creditsCharged: 0,
      creditsAddedThisRun: 0,
      freeGenerationApplied: true,
    });
    expect(chargedSettlement?.result).toMatchObject({
      creditsCharged: expectedCharge.credits,
      creditsAddedThisRun: expectedCharge.credits,
      freeGenerationApplied: false,
    });
    const freeVersionIds = [firstVersionId, secondVersionId, lastFreeSettlement!.versionId];

    const retries = await Promise.all(
      versionIds.map(async (versionId) => ({
        versionId,
        result: await billing.settleGenerationBilling({ chatId, versionId, userId }),
      })),
    );
    for (const versionId of freeVersionIds) {
      expect(retries.find((settlement) => settlement.versionId === versionId)?.result).toMatchObject({
        status: "free_generation",
        creditsCharged: 0,
        creditsAddedThisRun: 0,
        creditsRefundedThisRun: 0,
        freeGenerationApplied: true,
      });
    }
    expect(
      retries.find((settlement) => settlement.versionId === chargedSettlement?.versionId)?.result,
    ).toMatchObject({
      status: "charged",
      creditsCharged: expectedCharge.credits,
      creditsAddedThisRun: 0,
      creditsRefundedThisRun: 0,
      freeGenerationApplied: false,
    });

    // Flaggan stängs av den som tog sista platsen, och claimen pekar på den.
    const userAfter = await readUser();
    expect(userAfter).toMatchObject({
      diamonds: initialBalance - expectedCharge.credits,
      free_generation_available: false,
      free_generation_claimed_version_id: lastFreeSettlement?.versionId,
    });
    expect(userAfter?.free_generation_claimed_at).toBeInstanceOf(Date);

    const { rows: billingRows } = await pool.query<{
      version_id: string;
      status: string;
      provider_cost_microusd: number;
      provider_cost_ore: number;
      billable_ore: number;
      credits_charged: number;
      free_generation_eligible: boolean;
      free_generation_applied: boolean;
      llm_calls: number;
      transaction_ids: string[] | null;
      claim_keys: string[];
    }>(
      `select version_id, status, provider_cost_microusd, provider_cost_ore,
              billable_ore, credits_charged, free_generation_eligible,
              free_generation_applied, llm_calls,
              transaction_ids, claim_keys
         from generation_billings
        where version_id = any($1::text[])
        order by version_id`,
      [versionIds],
    );
    expect(billingRows).toHaveLength(4);
    const byVersion = new Map(billingRows.map((row) => [row.version_id, row]));
    for (const versionId of freeVersionIds) {
      expect(byVersion.get(versionId)).toMatchObject({
        status: "free_generation",
        provider_cost_microusd: frozenCostMicroUsd,
        provider_cost_ore: expectedCharge.providerCostOre,
        billable_ore: expectedCharge.billableOre,
        credits_charged: 0,
        free_generation_eligible: true,
        free_generation_applied: true,
        llm_calls: 1,
        transaction_ids: [],
      });
    }
    expect(byVersion.get(chargedSettlement!.versionId)).toMatchObject({
      status: "charged",
      provider_cost_microusd: frozenCostMicroUsd,
      provider_cost_ore: expectedCharge.providerCostOre,
      billable_ore: expectedCharge.billableOre,
      credits_charged: expectedCharge.credits,
      free_generation_eligible: true,
      free_generation_applied: false,
      llm_calls: 1,
    });
    expect([...(byVersion.get(firstVersionId)?.claim_keys ?? [])].sort()).toEqual([
      `claim-${firstVersionId}`,
      `claim-extra-${firstVersionId}`,
    ].sort());
    expect(byVersion.get(secondVersionId)?.claim_keys).toEqual([`claim-${secondVersionId}`]);

    const { rows: transactionRows } = await pool.query<{
      id: string;
      type: string;
      amount: number;
      balance_after: number;
    }>(
      `select id, type, amount, balance_after
         from transactions
        where user_id = $1
        order by created_at, id`,
      [userId],
    );
    expect(transactionRows).toEqual([
      {
        id: expect.any(String),
        type: "generation_usage",
        amount: -expectedCharge.credits,
        balance_after: initialBalance - expectedCharge.credits,
      },
    ]);
    expect(byVersion.get(chargedSettlement!.versionId)?.transaction_ids).toEqual([
      transactionRows[0].id,
    ]);

    // Simulera usage som hann skrivas efter den interaktiva attachningen och
    // blev kvar utan version. Den durabla claim-nyckeln ska kunna återkoppla
    // raden exakt utan tidsfönster innan nästa settlement.
    await pool.query(
      `insert into llm_usage (
         id, chat_id, version_id, user_id, phase, provider, model,
         input_tokens, cached_input_tokens, cache_write_tokens, output_tokens,
         reasoning_tokens, cost_microusd, pricing_version, cost_breakdown, meta, ok
       ) values (
         $1, $2, null, $3, 'late-verifier', 'openai', $4,
         0, 0, 0, 0, 0, 0, 'gbtest-v1', $5, $6, true
       )`,
      [
        lateUsageId,
        chatId,
        userId,
        model,
        JSON.stringify({
          ...(calculateModelCost(model, {
            inputTokens: 0,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 0,
            reasoningTokens: 0,
          }) ?? {}),
          priceVersion: "gbtest-v1",
        }),
        JSON.stringify({ claimKey: `claim-${firstVersionId}` }),
      ],
    );
    await billing.reattributeGenerationBillingUsage({
      chatId,
      versionId: firstVersionId,
      claimKeys: [`claim-${firstVersionId}`],
    });
    await billing.settleGenerationBilling({ chatId, versionId: firstVersionId, userId });

    const { rows: recoveredRows } = await pool.query<{
      version_id: string | null;
      llm_calls: number;
    }>(
      `select lu.version_id, gb.llm_calls
         from llm_usage lu
         join generation_billings gb on gb.version_id = $2
        where lu.id = $1`,
      [lateUsageId, firstVersionId],
    );
    expect(recoveredRows[0]).toEqual({ version_id: firstVersionId, llm_calls: 2 });
  }, 60_000);

  it("H25: ger inget nytt gratis till ett konto vars flagga redan är stängd", async () => {
    const settings = await billing.getGenerationBillingSettings();
    const expectedCharge = calculateCustomerCharge({
      providerCostMicroUsd: frozenCostMicroUsd,
      usdToSekOre: settings.usdToSekOre,
      markupBasisPoints: settings.markupBasisPoints,
      sekPerCreditOre: settings.sekPerCreditOre,
    });
    await pool.query("update users set free_generation_available = false where id = $1", [userId]);
    await billing.establishGenerationBilling({
      chatId,
      versionId: firstVersionId,
      userId,
      claimKey: `claim-closed-${firstVersionId}`,
    });

    expect(
      await billing.settleGenerationBilling({ chatId, versionId: firstVersionId, userId }),
    ).toMatchObject({
      status: "charged",
      creditsCharged: expectedCharge.credits,
      freeGenerationApplied: false,
    });
    const { rows } = await pool.query<{
      diamonds: number;
      free_generation_available: boolean;
      free_generation_claimed_version_id: string | null;
    }>(
      `select diamonds, free_generation_available, free_generation_claimed_version_id
         from users where id = $1`,
      [userId],
    );
    expect(rows[0]).toEqual({
      diamonds: initialBalance - expectedCharge.credits,
      free_generation_available: false,
      free_generation_claimed_version_id: null,
    });
  }, 60_000);

  // D04 (Jakobs preciseringar 2026-12-12, punkt A, B och D): utslaget skrivs en
  // gång under markörens radlås och återbetalningen sker exakt en gång, också
  // när utslagen kommer samtidigt. Spärrens räkning jämför ISO-tiderna i
  // `price_breakdown` som text och en behörig återöppning släpper den spårbart.
  it("D04: ett slutligt stopp kostar 0 exakt en gång, och spärren räknar och släpps i riktig Postgres", async () => {
    const settings = await billing.getGenerationBillingSettings();
    const expectedCharge = calculateCustomerCharge({
      providerCostMicroUsd: frozenCostMicroUsd,
      usdToSekOre: settings.usdToSekOre,
      markupBasisPoints: settings.markupBasisPoints,
      sekPerCreditOre: settings.sekPerCreditOre,
    });
    await pool.query("update users set free_generation_available = false where id = $1", [userId]);
    await pool.query(
      "update engine_versions set verification_state = 'failed', release_state = 'draft' where id = any($1::text[])",
      [versionIds],
    );
    try {
      for (const versionId of versionIds) {
        await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: `claim-d04-${versionId}` });
        await expect(billing.settleGenerationBilling({ chatId, versionId, userId })).resolves.toMatchObject({
          status: "charged",
          creditsCharged: expectedCharge.credits,
        });
      }

      // Two verdicts per version, all at once: one stop each, one refund each.
      const stops = await Promise.all(
        versionIds.flatMap((versionId) =>
          [0, 1].map(() => billing.settleGenerationBilling({ chatId, versionId, userId, qualityGateVerdict: "rejected" })),
        ),
      );
      for (const stop of stops) {
        expect(stop).toMatchObject({ status: billing.QUALITY_GATE_REJECTED_UNBILLED_STATUS, creditsCharged: 0 });
      }
      // A later settlement without the verdict (late usage, reconciliation) refunds nothing more.
      await billing.settleGenerationBilling({ chatId, versionId: firstVersionId, userId });

      const { rows: refundRows } = await pool.query<{ amount: number }>(
        "select amount from transactions where user_id = $1 and type = 'generation_usage_refund'",
        [userId],
      );
      expect(refundRows).toEqual(versionIds.map(() => ({ amount: expectedCharge.credits })));
      const { rows: userRows } = await pool.query<{ diamonds: number }>(
        "select diamonds from users where id = $1",
        [userId],
      );
      expect(userRows[0]?.diamonds).toBe(initialBalance);

      // Four rejections in the window block new build starts; the block lifts
      // when the window has slid past them, and an admin reopens it.
      await expect(billing.getQualityGateBuildBlock(userId)).resolves.toMatchObject({ blocked: true, rejections: 4 });
      await expect(
        billing.getQualityGateBuildBlock(userId, new Date(Date.now() + 25 * 60 * 60 * 1000)),
      ).resolves.toEqual({ blocked: false });
      await expect(
        billing.reopenQualityGateBuildBlock({ userId, actorId: `admin_gbtest_${runTag}` }),
      ).resolves.toEqual({ released: 4, versionRepairCapsReleased: 0 });
      await expect(billing.getQualityGateBuildBlock(userId)).resolves.toEqual({ blocked: false });

      const { rows: markerRows } = await pool.query<{
        status: string;
        credits_charged: number;
        stop: string | null;
        released_by: string | null;
      }>(
        `select status, credits_charged,
                price_breakdown ->> 'qualityGateStop' as stop,
                price_breakdown ->> 'qualityGateBlockReleasedBy' as released_by
           from generation_billings
          where version_id = any($1::text[])`,
        [versionIds],
      );
      expect(markerRows).toHaveLength(4);
      for (const row of markerRows) {
        expect(row).toEqual({
          status: billing.QUALITY_GATE_REJECTED_UNBILLED_STATUS,
          credits_charged: 0,
          stop: "rejected",
          released_by: `admin_gbtest_${runTag}`,
        });
      }
    } finally {
      await pool.query(
        "update engine_versions set verification_state = 'pending', release_state = 'draft' where id = any($1::text[])",
        [versionIds],
      );
    }
  }, 60_000);

  // Fynd F1 och F5a på #2210: godkännandet skrivs i promotionens transaktion
  // med en UPDATE under markörens radlås, och en godkänd beställning får
  // inget utslag. Ett utslag vars avräkning aldrig blev klar avräknas när
  // kontot nästa gång startar ett bygge, exakt en gång.
  it("D04: en godkänd beställning får inget utslag, och ett oavräknat utslag avräknas i efterhand i riktig Postgres", async () => {
    const { db } = await import("../../src/lib/db/client");
    const { markQualityGateOrderApproved } = await import("../../src/lib/db/services/quality-gate-order");
    const settings = await billing.getGenerationBillingSettings();
    const expectedCharge = calculateCustomerCharge({
      providerCostMicroUsd: frozenCostMicroUsd,
      usdToSekOre: settings.usdToSekOre,
      markupBasisPoints: settings.markupBasisPoints,
      sekPerCreditOre: settings.sekPerCreditOre,
    });
    const delivered = firstVersionId;
    const unsettled = secondVersionId;
    await pool.query("update users set free_generation_available = false where id = $1", [userId]);
    try {
      for (const versionId of [delivered, unsettled]) {
        await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: `claim-f1-${versionId}` });
        await expect(billing.settleGenerationBilling({ chatId, versionId, userId })).resolves.toMatchObject({
          status: "charged",
          creditsCharged: expectedCharge.credits,
        });
      }
      const orders = async () => {
        const { rows } = await pool.query<{ version_id: string; status: string; order_state: string | null; stop: string | null; approved_at: string | null }>(
          `select version_id, status,
                  price_breakdown ->> 'qualityGateOrder' as order_state,
                  price_breakdown ->> 'qualityGateStop' as stop,
                  price_breakdown ->> 'qualityGateApprovedAt' as approved_at
             from generation_billings
            where version_id = any($1::text[])`,
          [[delivered, unsettled]],
        );
        return Object.fromEntries(rows.map((row) => [row.version_id, row]));
      };
      // Finalize opened both orders, and the settlement kept the key.
      expect(await orders()).toMatchObject({ [delivered]: { order_state: "open" }, [unsettled]: { order_state: "open" } });

      // The first was promoted: approved. Then the customer's own edit, and a failing gate run.
      await db.transaction((tx) => markQualityGateOrderApproved(tx, delivered, new Date()));
      await pool.query(
        "update engine_versions set verification_state = 'failed', release_state = 'draft' where id = any($1::text[])",
        [[delivered, unsettled]],
      );
      await expect(
        billing.settleGenerationBilling({ chatId, versionId: delivered, userId, qualityGateVerdict: "rejected" }),
      ).resolves.toMatchObject({ status: "charged", creditsCharged: expectedCharge.credits });

      // The second never was: its verdict is recorded, and the process dies before the settlement.
      await expect(billing.recordQualityGateStop({ chatId, versionId: unsettled, verdict: "rejected" })).resolves.toBe(true);
      // An approval after the stop changes nothing (point C).
      await db.transaction((tx) => markQualityGateOrderApproved(tx, unsettled, new Date()));

      // The account's next build starts settle it, once, also two at the same moment.
      await Promise.all([billing.settlePendingQualityGateStops(userId), billing.settlePendingQualityGateStops(userId)]);
      await expect(billing.settlePendingQualityGateStops(userId)).resolves.toBe(0);

      const { rows: refundRows } = await pool.query<{ amount: number }>(
        "select amount from transactions where user_id = $1 and type = 'generation_usage_refund'",
        [userId],
      );
      expect(refundRows).toEqual([{ amount: expectedCharge.credits }]);
      const { rows: userRows } = await pool.query<{ diamonds: number }>("select diamonds from users where id = $1", [userId]);
      expect(userRows[0]?.diamonds).toBe(initialBalance - expectedCharge.credits);
      expect(await orders()).toMatchObject({
        [delivered]: { status: "charged", order_state: "approved", stop: null, approved_at: expect.any(String) },
        [unsettled]: { status: billing.QUALITY_GATE_REJECTED_UNBILLED_STATUS, order_state: "stopped", stop: "rejected", approved_at: null },
      });
      await expect(billing.getQualityGateBuildBlock(userId)).resolves.toEqual({ blocked: false });
    } finally {
      await pool.query(
        "update engine_versions set verification_state = 'pending', release_state = 'draft' where id = any($1::text[])",
        [[delivered, unsettled]],
      );
    }
  }, 60_000);

  // F07: a path outside the verification chain (watchdog, repair route,
  // deploy repair) stops an open order exactly once, and the customer's own
  // save closes an open order in the save's transaction (R1).
  it("F07: en väg utanför kedjan stoppar en öppen beställning en gång, och kundens egen ändring stänger den i riktig Postgres", async () => {
    const { updateVersionFiles } = await import("../../src/lib/db/chat-repository/version-files");
    const settings = await billing.getGenerationBillingSettings();
    const expectedCharge = calculateCustomerCharge({
      providerCostMicroUsd: frozenCostMicroUsd,
      usdToSekOre: settings.usdToSekOre,
      markupBasisPoints: settings.markupBasisPoints,
      sekPerCreditOre: settings.sekPerCreditOre,
    });
    const edited = firstVersionId;
    const watchdogFailed = secondVersionId;
    const both = [edited, watchdogFailed];
    await pool.query("update users set free_generation_available = false where id = $1", [userId]);
    try {
      for (const versionId of both) {
        await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: `claim-f07-${versionId}` });
        await billing.settleGenerationBilling({ chatId, versionId, userId });
      }
      const savedFiles = JSON.stringify([{ path: "app/page.tsx", content: "export default function Page() { return null; }" }]);
      await pool.query(
        "update engine_versions set verification_state = 'passed', release_state = 'draft', files_json = $2 where id = $1",
        [edited, savedFiles],
      );
      // N3 on #2230: saving the same code again leaves the order open.
      await expect(
        updateVersionFiles(edited, savedFiles, { invalidateVerification: true, customerEdit: true }),
      ).resolves.toBe(true);
      const { rows: unchangedRows } = await pool.query<{ order_state: string | null }>(
        "select price_breakdown ->> 'qualityGateOrder' as order_state from generation_billings where version_id = $1",
        [edited],
      );
      expect(unchangedRows).toEqual([{ order_state: "open" }]);
      await pool.query(
        "update engine_versions set verification_state = 'passed', release_state = 'draft' where id = $1",
        [edited],
      );
      // The customer's own save, through the real writer: the version row is
      // locked and written, then the open order is closed, in one transaction.
      await expect(
        updateVersionFiles(edited, JSON.stringify([{ path: "app/page.tsx", content: "kundens ändring" }]), {
          invalidateVerification: true,
          customerEdit: true,
        }),
      ).resolves.toBe(true);

      await pool.query(
        "update engine_versions set verification_state = 'failed', release_state = 'draft' where id = any($1::text[])",
        [both],
      );
      // Two paths fail each version at the same moment; each records at most once.
      // N5 on #2230: like the production paths, they name no account, so the
      // settlement finds it through the chat's project.
      await Promise.all(
        both.flatMap((versionId) => [
          billing.settleFailedOrder({ chatId, versionId, verdict: "our_fault", source: "watchdog" }),
          billing.settleFailedOrder({ chatId, versionId, verdict: "rejected", source: "repair_route" }),
        ]),
      );

      const { rows } = await pool.query<{
        version_id: string;
        status: string;
        credits_charged: number;
        order_state: string | null;
        stop: string | null;
        edited_at: string | null;
      }>(
        `select version_id, status, credits_charged,
                price_breakdown ->> 'qualityGateOrder' as order_state,
                price_breakdown ->> 'qualityGateStop' as stop,
                price_breakdown ->> 'qualityGateEditedAt' as edited_at
           from generation_billings
          where version_id = any($1::text[])`,
        [both],
      );
      const byVersion = Object.fromEntries(rows.map((row) => [row.version_id, row]));
      expect(byVersion[edited]).toMatchObject({
        status: "charged",
        credits_charged: expectedCharge.credits,
        order_state: "edited",
        stop: null,
        edited_at: expect.any(String),
      });
      expect(byVersion[watchdogFailed]).toMatchObject({ credits_charged: 0, order_state: "stopped" });
      expect(["our_fault", "rejected"]).toContain(byVersion[watchdogFailed]?.stop);
      const { rows: refundRows } = await pool.query<{ amount: number }>(
        "select amount from transactions where user_id = $1 and type = 'generation_usage_refund'",
        [userId],
      );
      expect(refundRows).toEqual([{ amount: expectedCharge.credits }]);
      const { rows: userRows } = await pool.query<{ diamonds: number }>("select diamonds from users where id = $1", [userId]);
      expect(userRows[0]?.diamonds).toBe(initialBalance - expectedCharge.credits);
    } finally {
      await pool.query(
        "update engine_versions set verification_state = 'pending', release_state = 'draft', files_json = $2 where id = any($1::text[])",
        [both, JSON.stringify({ "app/page.tsx": "export default function Page() { return null; }" })],
      );
    }
  }, 60_000);

  // N2 on #2230: a version the stream saved and failed after a stop that was
  // not our fault is charged as before. A new marker closes the order at the
  // source (the insert), so neither the repair route nor the quality-gate
  // route gives it back. SM-196: a repair in place the customer stopped
  // closes only its own request; the version's open order keeps its right to
  // a verdict, so a later rejection gives the original build back once.
  it("F07: en version som strömmen fällt efter kundens eget avbrott stängs vid källan, och en reparation på plats lämnar beställningen öppen, i riktig Postgres", async () => {
    const settings = await billing.getGenerationBillingSettings();
    const expectedCharge = calculateCustomerCharge({
      providerCostMicroUsd: frozenCostMicroUsd,
      usdToSekOre: settings.usdToSekOre,
      markupBasisPoints: settings.markupBasisPoints,
      sekPerCreditOre: settings.sekPerCreditOre,
    });
    const inserted = thirdVersionId;
    const reopened = fourthVersionId;
    const approved = firstVersionId;
    const all = [inserted, reopened, approved];
    await pool.query("update users set free_generation_available = false where id = $1", [userId]);
    try {
      // A fresh marker for the recovered version.
      await billing.establishGenerationBilling({
        chatId, versionId: inserted, userId, claimKey: `claim-n2-${inserted}`, recoveredAfterStreamAbort: true,
      });
      // An open order, then an approved one, that the stream later recovers in place.
      for (const versionId of [reopened, approved]) {
        await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: `claim-n2-${versionId}` });
      }
      await pool.query(
        `update generation_billings
            set price_breakdown = price_breakdown || '{"qualityGateOrder":"approved"}'::jsonb
          where version_id = $1`,
        [approved],
      );
      await Promise.all([reopened, approved].map((versionId) =>
        billing.establishGenerationBilling({
          chatId, versionId, userId, claimKey: `claim-n2-retry-${versionId}`, recoveredAfterStreamAbort: true,
        })));
      for (const versionId of all) await billing.settleGenerationBilling({ chatId, versionId, userId });

      await pool.query(
        "update engine_versions set verification_state = 'failed', release_state = 'draft' where id = any($1::text[])",
        [all],
      );
      await Promise.all(
        all.flatMap((versionId) => [
          billing.settleFailedOrder({ chatId, versionId, verdict: "rejected", source: "repair_route" }),
          billing.settleGenerationBillingAfterVerification({ chatId, versionId, userId, qualityGateVerdict: "rejected" }),
        ]),
      );

      const { rows } = await pool.query<{
        version_id: string;
        status: string;
        credits_charged: number;
        order_state: string | null;
        recovered_at: string | null;
        stop: string | null;
      }>(
        `select version_id, status, credits_charged,
                price_breakdown ->> 'qualityGateOrder' as order_state,
                price_breakdown ->> 'qualityGateRecoveredAt' as recovered_at,
                price_breakdown ->> 'qualityGateStop' as stop
           from generation_billings
          where version_id = any($1::text[])`,
        [all],
      );
      const byVersion = Object.fromEntries(rows.map((row) => [row.version_id, row]));
      expect(byVersion[inserted]).toMatchObject({
        status: "charged",
        credits_charged: expectedCharge.credits,
        order_state: "recovered",
        recovered_at: expect.any(String),
        stop: null,
      });
      // SM-196: the in-place stop left the open order open, so the rejection
      // stopped it: the original build costs 0, once.
      expect(byVersion[reopened]).toMatchObject({
        status: billing.QUALITY_GATE_REJECTED_UNBILLED_STATUS,
        credits_charged: 0,
        order_state: "stopped",
        recovered_at: null,
        stop: "rejected",
      });
      expect(byVersion[approved]).toMatchObject({
        status: "charged",
        credits_charged: expectedCharge.credits,
        order_state: "approved",
        recovered_at: null,
        stop: null,
      });
      const { rows: refundRows } = await pool.query<{ amount: number }>(
        "select amount from transactions where user_id = $1 and type = 'generation_usage_refund'",
        [userId],
      );
      expect(refundRows).toEqual([{ amount: expectedCharge.credits }]);
      const { rows: userRows } = await pool.query<{ diamonds: number }>("select diamonds from users where id = $1", [userId]);
      expect(userRows[0]?.diamonds).toBe(initialBalance - 2 * expectedCharge.credits);
      // One rejection: the block counts it, and three are needed.
      await expect(billing.getQualityGateBuildBlock(userId)).resolves.toEqual({ blocked: false });
    } finally {
      await pool.query(
        "update engine_versions set verification_state = 'pending', release_state = 'draft' where id = any($1::text[])",
        [all],
      );
    }
  }, 60_000);

  // N5 on #2230: a settlement that would give back with no account to give it
  // to leaves the marker as it is, and the catch-up, which names the account,
  // pays it back once.
  it("F07: utan konto i projektet lämnas markören orörd tills ikappkörningen återbetalar en gång i riktig Postgres", async () => {
    const settings = await billing.getGenerationBillingSettings();
    const expectedCharge = calculateCustomerCharge({
      providerCostMicroUsd: frozenCostMicroUsd,
      usdToSekOre: settings.usdToSekOre,
      markupBasisPoints: settings.markupBasisPoints,
      sekPerCreditOre: settings.sekPerCreditOre,
    });
    const versionId = secondVersionId;
    await pool.query("update users set free_generation_available = false where id = $1", [userId]);
    try {
      await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: `claim-n5-${versionId}` });
      await billing.settleGenerationBilling({ chatId, versionId, userId });
      await pool.query("update app_projects set user_id = null where id = $1", [projectId]);
      await pool.query(
        "update engine_versions set verification_state = 'failed', release_state = 'draft' where id = $1",
        [versionId],
      );
      await billing.settleFailedOrder({ chatId, versionId, verdict: "rejected", source: "watchdog" });

      const marker = async () => (await pool.query<{ status: string; credits_charged: number; stop: string | null }>(
        `select status, credits_charged, price_breakdown ->> 'qualityGateStop' as stop
           from generation_billings where version_id = $1`,
        [versionId],
      )).rows[0];
      expect(await marker()).toEqual({ status: "pending", credits_charged: expectedCharge.credits, stop: "rejected" });

      await expect(billing.settlePendingQualityGateStops(userId)).resolves.toBe(1);
      await expect(billing.settlePendingQualityGateStops(userId)).resolves.toBe(0);
      expect(await marker()).toEqual({
        status: billing.QUALITY_GATE_REJECTED_UNBILLED_STATUS,
        credits_charged: 0,
        stop: "rejected",
      });
      const { rows: refundRows } = await pool.query<{ amount: number }>(
        "select amount from transactions where user_id = $1 and type = 'generation_usage_refund'",
        [userId],
      );
      expect(refundRows).toEqual([{ amount: expectedCharge.credits }]);
      const { rows: userRows } = await pool.query<{ diamonds: number }>("select diamonds from users where id = $1", [userId]);
      expect(userRows[0]?.diamonds).toBe(initialBalance);
    } finally {
      await pool.query("update app_projects set user_id = $2 where id = $1", [projectId, userId]);
      await pool.query(
        "update engine_versions set verification_state = 'pending', release_state = 'draft' where id = $1",
        [versionId],
      );
    }
  }, 60_000);

  // F07 step 2 (R2): a paid repair the gate finally fails is its own order:
  // the repair route's ordinary paid repair, an autofix in place the stream
  // noted, and a paid booking on a waived version. Its usage leaves the
  // charge exactly once, also when several verdicts on it arrive at the same
  // moment. Only a paid booking, which the customer explicitly accepted,
  // counts toward the build block next to an order's stop (the coordinator's
  // decision on fynd F1, #2231), until an admin reopens the block.
  it("F07 R2: en betald reparation som fälls kostar 0 en gång, och spärren räknar den i riktig Postgres", async () => {
    const settings = await billing.getGenerationBillingSettings();
    const charge = (providerCostMicroUsd: number) => calculateCustomerCharge({
      providerCostMicroUsd,
      usdToSekOre: settings.usdToSekOre,
      markupBasisPoints: settings.markupBasisPoints,
      sekPerCreditOre: settings.sekPerCreditOre,
    }).credits;
    const expectedCharge = charge(frozenCostMicroUsd);
    const withRepairCharge = charge(2 * frozenCostMicroUsd);
    const stoppedOrder = firstVersionId;
    const approvedOrder = thirdVersionId;
    const autofixOrder = secondVersionId;
    const waivedVersion = fourthVersionId;
    const all = [stoppedOrder, approvedOrder, autofixOrder, waivedVersion];
    const ordinaryRepairKey = `claim-r2-ordinary-repair-${runTag}`;
    const autofixKey = `claim-r2-autofix-${runTag}`;
    const waivedRepairKey = `claim-r2-waived-repair-${runTag}`;
    const secondWaivedRepairKey = `claim-r2-waived-repair-2-${runTag}`;
    const insertRepairUsage = (usageId: string, versionId: string, claimKey: string) => pool.query(
      `insert into llm_usage (
         id, chat_id, version_id, user_id, phase, provider, model,
         input_tokens, cached_input_tokens, cache_write_tokens, output_tokens,
         reasoning_tokens, cost_microusd, pricing_version, cost_breakdown, meta, ok
       ) values ($1, $2, $3, $4, 'repair', 'openai', $5, $6, 0, 0, $7, 0, $8, 'gbtest-v1', $9, $10, true)`,
      [
        usageId, chatId, versionId, userId, model, inputTokens, outputTokens, frozenCostMicroUsd,
        JSON.stringify({
          ...(calculateModelCost(model, {
            inputTokens, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens, reasoningTokens: 0,
          }) ?? {}),
          priceVersion: "gbtest-v1",
        }),
        JSON.stringify({ claimKey }),
      ],
    );
    await pool.query("update users set free_generation_available = false where id = $1", [userId]);
    try {
      // An order the gate stops (point A), next to the two repairs.
      await billing.establishGenerationBilling({ chatId, versionId: stoppedOrder, userId, claimKey: `claim-r2-${stoppedOrder}` });
      await billing.settleGenerationBilling({ chatId, versionId: stoppedOrder, userId });

      // Two delivered (approved) orders.
      for (const versionId of [approvedOrder, autofixOrder]) {
        await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: `claim-r2-${versionId}` });
      }
      await pool.query(
        `update generation_billings
            set price_breakdown = price_breakdown || '{"qualityGateOrder":"approved"}'::jsonb
          where version_id = any($1::text[])`,
        [[approvedOrder, autofixOrder]],
      );
      // The repair route's ordinary paid repair on the first.
      await billing.appendGenerationBillingClaimKey({ versionId: approvedOrder, claimKey: ordinaryRepairKey });
      await insertRepairUsage(ordinaryRepairUsageId, approvedOrder, ordinaryRepairKey);
      await expect(billing.settleGenerationBilling({ chatId, versionId: approvedOrder, userId })).resolves.toMatchObject({
        creditsCharged: withRepairCharge,
      });
      // An autofix the stream noted before it overwrote the second in place;
      // finalize's conflict adds the request's key.
      await expect(
        billing.noteOrdinaryRepairRequest({ versionId: autofixOrder, chatId, claimKey: autofixKey }),
      ).resolves.toBe(true);
      await billing.establishGenerationBilling({ chatId, versionId: autofixOrder, userId, claimKey: autofixKey });
      await insertRepairUsage(autofixRepairUsageId, autofixOrder, autofixKey);
      await expect(billing.settleGenerationBilling({ chatId, versionId: autofixOrder, userId })).resolves.toMatchObject({
        creditsCharged: withRepairCharge,
      });

      // A paid booking past the two free repairs of a version our fault cut short.
      await expect(
        billing.establishGenerationBilling({
          chatId, versionId: waivedVersion, userId, claimKey: `claim-r2-${waivedVersion}`, interruptedByOurFault: true,
        }),
      ).resolves.toEqual({ streamInterruptionWaived: true });
      for (const [claimKey, booking] of [
        [`claim-r2-free-1-${runTag}`, "free"],
        [`claim-r2-free-2-${runTag}`, "free"],
        [waivedRepairKey, "paid"],
      ] as const) {
        await expect(
          billing.bookStreamInterruptionRepair({ versionId: waivedVersion, chatId, claimKey, acceptPaid: true }),
        ).resolves.toBe(booking);
      }
      await insertRepairUsage(waivedRepairUsageId, waivedVersion, waivedRepairKey);
      await expect(billing.settleGenerationBilling({ chatId, versionId: waivedVersion, userId })).resolves.toMatchObject({
        creditsCharged: expectedCharge,
      });

      await pool.query(
        "update engine_versions set verification_state = 'failed', release_state = 'draft' where id = any($1::text[])",
        [all],
      );
      // Several verdicts on each at the same moment: one stop and one refund each.
      await Promise.all([
        billing.settleGenerationBilling({ chatId, versionId: stoppedOrder, userId, qualityGateVerdict: "rejected" }),
        ...[0, 1, 2].map(() => billing.settleFailedOrder({
          chatId, versionId: approvedOrder, verdict: "rejected", source: "repair_route",
          repairRequest: { claimKey: ordinaryRepairKey, ordinaryPaid: true },
        })),
        // The chain's verdict names the request it runs in, nothing more.
        ...[0, 1].map(() => billing.settleExistingGenerationBillingIfPresent({
          chatId, versionId: autofixOrder, userId, qualityGateVerdict: "rejected",
          repairRequest: { claimKey: autofixKey },
        })),
        ...[0, 1, 2].map(() => billing.settleFailedOrder({
          chatId, versionId: waivedVersion, verdict: "rejected", source: "watchdog",
          repairRequest: { claimKey: waivedRepairKey },
        })),
      ]);
      // A later settlement without a verdict refunds nothing more.
      await billing.settleGenerationBilling({ chatId, versionId: approvedOrder, userId });
      await billing.settleGenerationBilling({ chatId, versionId: autofixOrder, userId });

      const { rows } = await pool.query<{
        version_id: string;
        credits_charged: number;
        order_state: string | null;
        stop: string | null;
        repair_requests: string[] | null;
        repair_stops: Array<{ claimKey: string; verdict: string; stoppedAt: string; acceptedPaid?: boolean }> | null;
      }>(
        `select version_id, credits_charged,
                price_breakdown ->> 'qualityGateOrder' as order_state,
                price_breakdown ->> 'qualityGateStop' as stop,
                price_breakdown -> 'qualityGateRepairRequests' as repair_requests,
                price_breakdown -> 'qualityGateRepairStops' as repair_stops
           from generation_billings
          where version_id = any($1::text[])`,
        [all],
      );
      const byVersion = Object.fromEntries(rows.map((row) => [row.version_id, row]));
      expect(byVersion[stoppedOrder]).toMatchObject({ credits_charged: 0, order_state: "stopped", stop: "rejected", repair_stops: null });
      expect(byVersion[approvedOrder]).toMatchObject({
        credits_charged: expectedCharge,
        order_state: "approved",
        stop: null,
        repair_requests: null,
        repair_stops: [{ claimKey: ordinaryRepairKey, verdict: "rejected", stoppedAt: expect.any(String) }],
      });
      expect(byVersion[autofixOrder]).toMatchObject({
        credits_charged: expectedCharge,
        order_state: "approved",
        stop: null,
        repair_requests: [autofixKey],
        repair_stops: [{ claimKey: autofixKey, verdict: "rejected", stoppedAt: expect.any(String) }],
      });
      expect(byVersion[waivedVersion]).toMatchObject({
        credits_charged: 0,
        stop: null,
        repair_stops: [{ claimKey: waivedRepairKey, verdict: "rejected", stoppedAt: expect.any(String), acceptedPaid: true }],
      });
      // Neither the route's ordinary repair nor the noted autofix had the customer's explicit yes.
      expect(byVersion[approvedOrder]?.repair_stops?.[0]).not.toHaveProperty("acceptedPaid");
      expect(byVersion[autofixOrder]?.repair_stops?.[0]).not.toHaveProperty("acceptedPaid");

      // The stopped order and the stopped paid booking: two of three (fynd F1).
      await expect(billing.getQualityGateBuildBlock(userId)).resolves.toEqual({ blocked: false });

      // A second paid booking the customer accepts, charged, then stopped.
      await expect(
        billing.bookStreamInterruptionRepair({ versionId: waivedVersion, chatId, claimKey: secondWaivedRepairKey, acceptPaid: true }),
      ).resolves.toBe("paid");
      await insertRepairUsage(secondWaivedRepairUsageId, waivedVersion, secondWaivedRepairKey);
      await expect(billing.settleGenerationBilling({ chatId, versionId: waivedVersion, userId })).resolves.toMatchObject({
        creditsCharged: expectedCharge,
      });
      await billing.settleFailedOrder({
        chatId, versionId: waivedVersion, verdict: "rejected", source: "watchdog",
        repairRequest: { claimKey: secondWaivedRepairKey },
      });

      const { rows: refundRows } = await pool.query<{ amount: number }>(
        "select amount from transactions where user_id = $1 and type = 'generation_usage_refund' order by amount",
        [userId],
      );
      expect(refundRows.map((row) => row.amount)).toEqual(
        [expectedCharge, withRepairCharge - expectedCharge, withRepairCharge - expectedCharge, expectedCharge, expectedCharge]
          .sort((a, b) => a - b),
      );
      const { rows: userRows } = await pool.query<{ diamonds: number }>("select diamonds from users where id = $1", [userId]);
      expect(userRows[0]?.diamonds).toBe(initialBalance - 2 * expectedCharge);

      // One stopped order and two stopped paid bookings count toward the block
      // (point B); the stopped order still has its two free repairs (fynd F4).
      await expect(billing.getQualityGateBuildBlock(userId)).resolves.toMatchObject({
        blocked: true, rejections: 3, freeRepairsLeft: true,
      });
      await expect(
        billing.getQualityGateBuildBlock(userId, new Date(Date.now() + 25 * 60 * 60 * 1000)),
      ).resolves.toEqual({ blocked: false });
      // SM-200: the version cap reads the marker's stops; two rejected repairs
      // of the waived version are still below it.
      await expect(billing.getQualityGateVersionRepairCap({ versionId: waivedVersion, chatId })).resolves.toEqual({ capped: false });
      await expect(
        billing.reopenQualityGateBuildBlock({ userId, actorId: `admin_gbtest_r2_${runTag}` }),
      ).resolves.toEqual({ released: 3, versionRepairCapsReleased: 0 });
      await expect(billing.getQualityGateBuildBlock(userId)).resolves.toEqual({ blocked: false });
      const { rows: releasedRows } = await pool.query<{ version_id: string; released_at: string | null }>(
        `select version_id, price_breakdown ->> 'qualityGateRepairStopsReleasedAt' as released_at
           from generation_billings
          where version_id = any($1::text[])`,
        [[stoppedOrder, approvedOrder, autofixOrder, waivedVersion]],
      );
      // Every marker with a rejected repair stop in the window is released: the
      // reopening lifts the versions' repair caps too (SM-200). The block
      // counts only the waived version's stops (`released: 3` with the order).
      expect(Object.fromEntries(releasedRows.map((row) => [row.version_id, row.released_at]))).toEqual({
        [stoppedOrder]: null,
        [approvedOrder]: expect.any(String),
        [autofixOrder]: expect.any(String),
        [waivedVersion]: expect.any(String),
      });
    } finally {
      await pool.query("delete from llm_usage where id = any($1::text[])", [repairUsageIds]);
      await pool.query(
        "update engine_versions set verification_state = 'pending', release_state = 'draft' where id = any($1::text[])",
        [all],
      );
    }
  }, 60_000);

  // SM-198: the stream's commit of an autofix in place makes its request the
  // version's open repair (the conflict branch's SQL), every settlement keeps
  // it, a verdict that names no request stops it, and an approval, the
  // customer's own change and a stop that was not our fault close it.
  it("SM-198: den öppna reparationen skrivs, bärs, fälls utan nyckel och stängs i riktig Postgres", async () => {
    const { db } = await import("../../src/lib/db/client");
    const { markQualityGateOrderApproved, markQualityGateOrderEdited } = await import(
      "../../src/lib/db/services/quality-gate-order"
    );
    const settings = await billing.getGenerationBillingSettings();
    const charge = (providerCostMicroUsd: number) => calculateCustomerCharge({
      providerCostMicroUsd,
      usdToSekOre: settings.usdToSekOre,
      markupBasisPoints: settings.markupBasisPoints,
      sekPerCreditOre: settings.sekPerCreditOre,
    }).credits;
    const fixVersion = firstVersionId;
    const approvedVersion = secondVersionId;
    const editedVersion = thirdVersionId;
    const recoveredVersion = fourthVersionId;
    const all = [fixVersion, approvedVersion, editedVersion, recoveredVersion];
    const fixKey = `claim-sm198-fix-${runTag}`;
    const openRepair = async (versionId: string) => {
      const { rows } = await pool.query<{ open: { claimKey: string; ordinaryPaid?: boolean } | null; order_state: string | null }>(
        `select price_breakdown -> 'qualityGateOpenRepair' as open, price_breakdown ->> 'qualityGateOrder' as order_state
           from generation_billings where version_id = $1`,
        [versionId],
      );
      return rows[0];
    };
    await pool.query("update users set free_generation_available = false where id = $1", [userId]);
    try {
      for (const versionId of all) {
        await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: `claim-sm198-${versionId}` });
      }
      // A fresh marker has no open repair.
      await expect(openRepair(fixVersion)).resolves.toEqual({ open: null, order_state: "open" });
      await pool.query(
        `update generation_billings
            set price_breakdown = price_breakdown || '{"qualityGateOrder":"approved"}'::jsonb
          where version_id = any($1::text[])`,
        [[fixVersion, approvedVersion, editedVersion]],
      );

      // The stream notes the autofix and commits it in place: the conflict branch opens it.
      await expect(billing.noteOrdinaryRepairRequest({ versionId: fixVersion, chatId, claimKey: fixKey })).resolves.toBe(true);
      await billing.establishGenerationBilling({ chatId, versionId: fixVersion, userId, claimKey: fixKey });
      await expect(openRepair(fixVersion)).resolves.toEqual({ open: { claimKey: fixKey }, order_state: "approved" });
      await pool.query(
        `insert into llm_usage (
           id, chat_id, version_id, user_id, phase, provider, model,
           input_tokens, cached_input_tokens, cache_write_tokens, output_tokens,
           reasoning_tokens, cost_microusd, pricing_version, cost_breakdown, meta, ok
         ) values ($1, $2, $3, $4, 'repair', 'openai', $5, $6, 0, 0, $7, 0, $8, 'gbtest-v1', $9, $10, true)`,
        [
          autofixRepairUsageId, chatId, fixVersion, userId, model, inputTokens, outputTokens, frozenCostMicroUsd,
          JSON.stringify({
            ...(calculateModelCost(model, {
              inputTokens, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens, reasoningTokens: 0,
            }) ?? {}),
            priceVersion: "gbtest-v1",
          }),
          JSON.stringify({ claimKey: fixKey }),
        ],
      );
      await expect(billing.settleGenerationBilling({ chatId, versionId: fixVersion, userId })).resolves.toMatchObject({
        creditsCharged: charge(2 * frozenCostMicroUsd),
      });
      // The settlement's rewrite of the breakdown keeps it.
      await expect(openRepair(fixVersion)).resolves.toMatchObject({ open: { claimKey: fixKey } });

      // The watchdog's verdict names no request: the open repair is stopped, once.
      await pool.query("update engine_versions set verification_state = 'failed', release_state = 'draft' where id = any($1::text[])", [all]);
      await Promise.all([0, 1, 2].map(() => billing.settleFailedOrder({
        chatId, versionId: fixVersion, verdict: "our_fault", source: "stale_verification",
      })));
      const { rows: fixRows } = await pool.query<{
        credits_charged: number;
        repair_stops: Array<{ claimKey: string; verdict: string }> | null;
      }>(
        `select credits_charged, price_breakdown -> 'qualityGateRepairStops' as repair_stops
           from generation_billings where version_id = $1`,
        [fixVersion],
      );
      expect(fixRows[0]).toMatchObject({
        credits_charged: charge(frozenCostMicroUsd),
        repair_stops: [{ claimKey: fixKey, verdict: "our_fault", stoppedAt: expect.any(String) }],
      });
      await expect(openRepair(fixVersion)).resolves.toEqual({ open: null, order_state: "approved" });

      // A route's paid repair marked under the lease, closed by an approval
      // although the order was approved before.
      await expect(billing.markQualityGateOpenRepair({
        chatId, versionId: approvedVersion, repairRequest: { claimKey: `claim-sm198-route-${runTag}`, ordinaryPaid: true },
      })).resolves.toEqual({ previous: null });
      await expect(openRepair(approvedVersion)).resolves.toEqual({
        open: { claimKey: `claim-sm198-route-${runTag}`, ordinaryPaid: true }, order_state: "approved",
      });
      await db.transaction((tx) => markQualityGateOrderApproved(tx, approvedVersion, new Date()));
      await expect(openRepair(approvedVersion)).resolves.toEqual({ open: null, order_state: "approved" });

      // The customer's own change closes it the same way and leaves the order approved.
      await billing.establishGenerationBilling({ chatId, versionId: editedVersion, userId, claimKey: `claim-sm198-edit-${runTag}` });
      await expect(openRepair(editedVersion)).resolves.toMatchObject({ open: { claimKey: `claim-sm198-edit-${runTag}` } });
      await db.transaction((tx) => markQualityGateOrderEdited(tx, editedVersion, new Date()));
      await expect(openRepair(editedVersion)).resolves.toEqual({ open: null, order_state: "approved" });

      // A stream stop that was not our fault (N2) on a repair in place closes
      // the open repair only (SM-196): the version's open order stays open.
      await billing.establishGenerationBilling({ chatId, versionId: recoveredVersion, userId, claimKey: `claim-sm198-a-${runTag}` });
      await expect(openRepair(recoveredVersion)).resolves.toEqual({ open: { claimKey: `claim-sm198-a-${runTag}` }, order_state: "open" });
      await billing.establishGenerationBilling({
        chatId, versionId: recoveredVersion, userId, claimKey: `claim-sm198-b-${runTag}`, recoveredAfterStreamAbort: true,
      });
      await expect(openRepair(recoveredVersion)).resolves.toEqual({ open: null, order_state: "open" });
    } finally {
      await pool.query("delete from llm_usage where id = $1", [autofixRepairUsageId]);
      await pool.query(
        "update engine_versions set verification_state = 'pending', release_state = 'draft' where id = any($1::text[])",
        [all],
      );
    }
  }, 60_000);

  // SM-221 (N2 in the delta review of #2246): the repair route marks its own
  // paid repair open over a noted autofix in place, and gives the place back
  // when it wrote nothing (`restoreQualityGateOpenRepair`); a verdict that
  // names no request then stops the autofix. A paid route repair our fault
  // ended is stopped on its own and settled at once
  // (`settleRepairInterruptedByOurFault`). Locks, the jsonb writes and the
  // refunds in real Postgres, also when two callers race.
  it("SM-221: ruttens öppna reparation lämnas tillbaka, ett utslag utan nyckel fäller autofixen, och vårt fel stoppar en betald begäran med avräkning i riktig Postgres", async () => {
    const settings = await billing.getGenerationBillingSettings();
    const charge = (providerCostMicroUsd: number) => calculateCustomerCharge({
      providerCostMicroUsd,
      usdToSekOre: settings.usdToSekOre,
      markupBasisPoints: settings.markupBasisPoints,
      sekPerCreditOre: settings.sekPerCreditOre,
    }).credits;
    const versionCharge = charge(frozenCostMicroUsd);
    const withRepairCharge = charge(2 * frozenCostMicroUsd);
    const versionId = thirdVersionId;
    const autofixKey = `claim-sm221-autofix-${runTag}`;
    const routeKey = `claim-sm221-route-${runTag}`;
    const paidRouteKey = `claim-sm221-route-paid-${runTag}`;
    const insertRepairUsage = (usageId: string, claimKey: string) => pool.query(
      `insert into llm_usage (
         id, chat_id, version_id, user_id, phase, provider, model,
         input_tokens, cached_input_tokens, cache_write_tokens, output_tokens,
         reasoning_tokens, cost_microusd, pricing_version, cost_breakdown, meta, ok
       ) values ($1, $2, $3, $4, 'repair', 'openai', $5, $6, 0, 0, $7, 0, $8, 'gbtest-v1', $9, $10, true)`,
      [
        usageId, chatId, versionId, userId, model, inputTokens, outputTokens, frozenCostMicroUsd,
        JSON.stringify({
          ...(calculateModelCost(model, {
            inputTokens, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens, reasoningTokens: 0,
          }) ?? {}),
          priceVersion: "gbtest-v1",
        }),
        JSON.stringify({ claimKey }),
      ],
    );
    const marker = async () => {
      const { rows } = await pool.query<{
        credits_charged: number;
        order_state: string | null;
        open: { claimKey: string; ordinaryPaid?: boolean } | null;
        repair_stops: Array<{ claimKey: string; verdict: string; stoppedAt: string }> | null;
      }>(
        `select credits_charged,
                price_breakdown ->> 'qualityGateOrder' as order_state,
                price_breakdown -> 'qualityGateOpenRepair' as open,
                price_breakdown -> 'qualityGateRepairStops' as repair_stops
           from generation_billings where version_id = $1`,
        [versionId],
      );
      return rows[0];
    };
    await pool.query("update users set free_generation_available = false where id = $1", [userId]);
    try {
      // A delivered order with a paid autofix in place: the stream noted it,
      // and finalize's conflict made it the open repair.
      await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: `claim-sm221-${versionId}` });
      await pool.query(
        `update generation_billings
            set price_breakdown = price_breakdown || '{"qualityGateOrder":"approved"}'::jsonb
          where version_id = $1`,
        [versionId],
      );
      await expect(billing.noteOrdinaryRepairRequest({ versionId, chatId, claimKey: autofixKey })).resolves.toBe(true);
      await billing.establishGenerationBilling({ chatId, versionId, userId, claimKey: autofixKey });
      await insertRepairUsage(sm221AutofixUsageId, autofixKey);
      await expect(billing.settleGenerationBilling({ chatId, versionId, userId })).resolves.toMatchObject({
        creditsCharged: withRepairCharge,
      });
      expect((await marker())?.open).toEqual({ claimKey: autofixKey });

      // The repair route marks its paid repair open under the lease, over the autofix.
      const marked = await billing.markQualityGateOpenRepair({
        chatId, versionId, repairRequest: { claimKey: routeKey, ordinaryPaid: true },
      });
      expect(marked).toEqual({ previous: { claimKey: autofixKey } });
      expect((await marker())?.open).toEqual({ claimKey: routeKey, ordinaryPaid: true });
      // It wrote nothing to the version: the place goes back to the autofix,
      // exactly once, also when two callers give it back at the same moment.
      const restored = await Promise.all([0, 1].map(() => billing.restoreQualityGateOpenRepair({
        chatId, versionId, claimKey: routeKey, previous: marked!.previous,
      })));
      expect([...restored].sort()).toEqual([false, true]);
      expect((await marker())?.open).toEqual({ claimKey: autofixKey });

      // The watchdog fails the version and names no request: the autofix is
      // stopped and given back once; the delivered order keeps its charge.
      await pool.query(
        "update engine_versions set verification_state = 'failed', release_state = 'draft' where id = $1",
        [versionId],
      );
      await Promise.all([0, 1].map(() => billing.settleFailedOrder({
        chatId, versionId, verdict: "rejected", source: "watchdog",
      })));
      await expect(marker()).resolves.toMatchObject({
        credits_charged: versionCharge,
        order_state: "approved",
        open: null,
        repair_stops: [{ claimKey: autofixKey, verdict: "rejected", stoppedAt: expect.any(String) }],
      });

      // A paid route repair, marked open and charged, that our fault ended: it
      // is stopped on its own as `our_fault` and settled at once, exactly once.
      await billing.appendGenerationBillingClaimKey({ versionId, claimKey: paidRouteKey });
      await expect(billing.markQualityGateOpenRepair({
        chatId, versionId, repairRequest: { claimKey: paidRouteKey, ordinaryPaid: true },
      })).resolves.toEqual({ previous: null });
      await insertRepairUsage(sm221RouteUsageId, paidRouteKey);
      await expect(billing.settleGenerationBilling({ chatId, versionId, userId })).resolves.toMatchObject({
        creditsCharged: withRepairCharge,
      });
      const interrupted = await Promise.all([0, 1].map(() => billing.settleRepairInterruptedByOurFault({
        chatId, versionId, repairRequest: { claimKey: paidRouteKey, ordinaryPaid: true }, source: "sm221-test",
      })));
      expect([...interrupted].sort()).toEqual([false, true]);
      await expect(marker()).resolves.toMatchObject({
        credits_charged: versionCharge,
        order_state: "approved",
        open: null,
        repair_stops: [
          { claimKey: autofixKey, verdict: "rejected", stoppedAt: expect.any(String) },
          { claimKey: paidRouteKey, verdict: "our_fault", stoppedAt: expect.any(String) },
        ],
      });

      const { rows: refundRows } = await pool.query<{ amount: number }>(
        "select amount from transactions where user_id = $1 and type = 'generation_usage_refund'",
        [userId],
      );
      expect(refundRows).toEqual([
        { amount: withRepairCharge - versionCharge },
        { amount: withRepairCharge - versionCharge },
      ]);
      const { rows: userRows } = await pool.query<{ diamonds: number }>("select diamonds from users where id = $1", [userId]);
      expect(userRows[0]?.diamonds).toBe(initialBalance - versionCharge);
      // Neither stop had the customer's explicit yes, and `our_fault` never counts.
      await expect(billing.getQualityGateBuildBlock(userId)).resolves.toEqual({ blocked: false });
    } finally {
      await pool.query("delete from llm_usage where id = any($1::text[])", [[sm221AutofixUsageId, sm221RouteUsageId]]);
      await pool.query(
        "update engine_versions set verification_state = 'pending', release_state = 'draft' where id = $1",
        [versionId],
      );
    }
  }, 60_000);
});
