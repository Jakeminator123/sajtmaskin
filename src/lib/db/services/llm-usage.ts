import { and, eq, gt, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "@/lib/db/client";
import { llmUsage } from "@/lib/db/schema";
import {
  calculateModelCost,
  costUsdToMicroUsd,
  MODEL_PRICE_VERSION,
  SERVED_TIER_PRICE_VERSION,
} from "@/lib/billing/model-cost";
import { assertDbConfigured } from "./shared";

/**
 * En rad per LLM-anrop. Skrivs av `recordLlmUsage`
 * (`src/lib/observability/llm-usage.ts`), som är den enda anropsvägen
 * pipeline-koden ska använda — den är best-effort och kastar aldrig.
 *
 * Ligger vid sidan av `engine_generation_logs`/`generation_telemetry`: de
 * beskriver genereringen, den här tabellen beskriver varje enskilt anrop.
 */
export type CreateLlmUsageRecord = {
  phase: string;
  model: string;
  /** Prices the tokens when `model` is an alias without a price (H23); not stored as a column. */
  priceModel?: string | null;
  /**
   * The tier OpenAI served the call on, as a key in `pricing.json`, set only
   * when the response named a tier we have a price for. The row's cost is then
   * frozen at that tier (ägarbeslut 2026-12-11); without it, at the standard
   * price. Not stored as a column: `pricing_version` and `cost_breakdown` say it.
   */
  priceTier?: string | null;
  runId?: string | null;
  chatId?: string | null;
  versionId?: string | null;
  userId?: string | null;
  sessionId?: string | null;
  workload?: string | null;
  provider?: string | null;
  modelTier?: string | null;
  inputTokens?: number | null;
  cachedInputTokens?: number | null;
  cacheWriteTokens?: number | null;
  outputTokens?: number | null;
  reasoningTokens?: number | null;
  costMicroUsd?: number | null;
  pricingVersion?: string | null;
  costBreakdown?: Record<string, unknown> | null;
  durationMs?: number | null;
  ok?: boolean;
  errorCode?: string | null;
  meta?: Record<string, unknown> | null;
};

export type LlmUsageRow = typeof llmUsage.$inferSelect;

/** Confirms a fresh, owner-bound brief receipt; a drained best-effort write is not proof. */
export async function hasRecordedBriefUsageClaim(userId: string, claimKey: string): Promise<boolean> {
  assertDbConfigured();
  const rows = await db.select({ id: llmUsage.id }).from(llmUsage).where(and(
    eq(llmUsage.user_id, userId),
    eq(llmUsage.phase, "brief"),
    sql`${llmUsage.meta} ->> 'claimKey' = ${claimKey}`,
    sql`${llmUsage.chat_id} IS NULL`,
    sql`${llmUsage.version_id} IS NULL`,
  )).limit(1);
  return rows.length > 0;
}

/**
 * Vår kostnad för en sajts automatiska AI-bilder (fas `image`), i mikro-USD.
 * Rader med `ok: false` räknas med: OpenAI tog betalt även när bilden inte
 * nådde sidan. Taket i `ai-opening-image.ts` läser den här summan.
 */
export async function sumChatImageCostMicroUsd(chatId: string): Promise<number> {
  assertDbConfigured();
  const rows = await db
    .select({ total: sql<string | number | null>`COALESCE(SUM(${llmUsage.cost_microusd}), 0)` })
    .from(llmUsage)
    .where(and(eq(llmUsage.chat_id, chatId), eq(llmUsage.phase, "image")));
  return Number(rows[0]?.total ?? 0);
}

/**
 * The row's frozen cost: at the tier OpenAI served the call on when the record
 * names a priced one (`priceTier`), otherwise at the standard price. It is
 * written once here and never updated, so billing (`buildGenerationQuote`)
 * charges every call at the price it was frozen at, also rows from before the
 * served tier was billed.
 */
function freezeUsageCost(record: CreateLlmUsageRecord) {
  const hasTokenUsage = [
    record.inputTokens,
    record.cachedInputTokens,
    record.cacheWriteTokens,
    record.outputTokens,
    record.reasoningTokens,
  ].some((value) => value !== null && value !== undefined);
  if (!hasTokenUsage) return null;
  const priceModel = record.priceModel || record.model;
  const usage = {
    inputTokens: record.inputTokens ?? null,
    cachedInputTokens: record.cachedInputTokens ?? null,
    cacheWriteTokens: record.cacheWriteTokens ?? null,
    outputTokens: record.outputTokens ?? null,
    reasoningTokens: record.reasoningTokens ?? null,
  };
  const priceTier = record.costMicroUsd == null ? record.priceTier?.trim() || null : null;
  const served = priceTier ? calculateModelCost(priceModel, usage, { tier: priceTier }) : null;
  if (served) {
    return { cost: served, priceVersion: SERVED_TIER_PRICE_VERSION, priceTier };
  }
  const standard = calculateModelCost(priceModel, usage);
  return standard ? { cost: standard, priceVersion: MODEL_PRICE_VERSION, priceTier: null } : null;
}

export async function createLlmUsageRecord(record: CreateLlmUsageRecord): Promise<LlmUsageRow> {
  assertDbConfigured();
  const frozen = freezeUsageCost(record);
  const frozenCostMicroUsd =
    record.costMicroUsd ?? (frozen ? costUsdToMicroUsd(frozen.cost.costUsd) : null);
  const frozenPricingVersion = record.pricingVersion ?? frozen?.priceVersion ?? null;
  const frozenCostBreakdown =
    record.costBreakdown ??
    (frozen
      ? ({
          ...frozen.cost,
          priceVersion: frozen.priceVersion,
          ...(frozen.priceTier ? { priceTier: frozen.priceTier } : {}),
        } as Record<string, unknown>)
      : null);
  const rows = await db
    .insert(llmUsage)
    .values({
      id: nanoid(),
      run_id: record.runId ?? null,
      chat_id: record.chatId ?? null,
      version_id: record.versionId ?? null,
      user_id: record.userId ?? null,
      session_id: record.sessionId ?? null,
      phase: record.phase,
      workload: record.workload ?? null,
      provider: record.provider ?? null,
      model: record.model,
      model_tier: record.modelTier ?? null,
      input_tokens: record.inputTokens ?? null,
      cached_input_tokens: record.cachedInputTokens ?? null,
      cache_write_tokens: record.cacheWriteTokens ?? null,
      output_tokens: record.outputTokens ?? null,
      reasoning_tokens: record.reasoningTokens ?? null,
      cost_microusd: frozenCostMicroUsd,
      pricing_version: frozenPricingVersion,
      cost_breakdown: frozenCostBreakdown,
      duration_ms: record.durationMs ?? null,
      ok: record.ok ?? true,
      error_code: record.errorCode ?? null,
      meta: record.meta ?? null,
    })
    .returning();
  return rows[0];
}

/**
 * Alinas rader (fas `openclaw`) bär sin chatt och session från början (K2,
 * SM-171) men hör aldrig till ett bygge: en `version_id` skulle lägga turen i
 * versionens debitering (`buildGenerationQuote`), och chatten är gratis för
 * kunden. Därför efterstämplas de aldrig, inte heller på den gamla vägen utan
 * `claimKey` som annars tar varje ostämplad rad i chatten.
 *
 * Samma sak gäller shadow-anropen (fas `shadow`, F30): Sajtmaskins egen
 * mätning, journalförd som egenkostnad och aldrig kunddebiterbar.
 */
const neverVersionedRow = sql`${llmUsage.phase} NOT IN ('openclaw', 'shadow')`;

/**
 * Stämpla `chat_id` på sessionens rader som saknar det.
 *
 * På init körs Deep Brief och scaffold-embeddings INNAN chatten existerar, så
 * `chat_id` kan inte sättas vid skrivning. Utan den här claim:en blir de raderna
 * föräldralösa: de syns inte i chat-filtrerad export, och versions-stämplingen
 * nedan (som matchar på `chat_id`) hittar dem aldrig.
 *
 * Nyckeln är `claimKey` — unik per request — vilket gör claim:en exakt även när
 * två init-strömmar delar sessionscookie. Saknas nyckeln (äldre rader) faller den
 * tillbaka på session + tidsfönster, och rader utan `session_id` claimas aldrig.
 *
 * Returnerar antalet uppdaterade rader.
 */
export async function attachChatToUnassignedLlmUsage(
  sessionId: string,
  chatId: string,
  options?: { maxAgeMinutes?: number; claimKey?: string | null },
): Promise<number> {
  assertDbConfigured();
  if (!sessionId) return 0;
  const maxAgeMinutes = Math.min(Math.max(options?.maxAgeMinutes ?? 30, 1), 24 * 60);
  const claimKey = options?.claimKey?.trim() || null;
  const rows = await db
    .update(llmUsage)
    .set({ chat_id: chatId })
    .where(
      and(
        eq(llmUsage.session_id, sessionId),
        sql`${llmUsage.chat_id} IS NULL`,
        neverVersionedRow,
        gt(llmUsage.created_at, sql`now() - (${String(maxAgeMinutes)} || ' minutes')::interval`),
        ...(claimKey ? [sql`${llmUsage.meta} ->> 'claimKey' = ${claimKey}`] : []),
      ),
    )
    .returning({ id: llmUsage.id });
  return rows.length;
}

/**
 * Stämpla `version_id` på chattens rader som saknar det.
 *
 * Deep Brief, scaffold-embeddings och intent-klassificeraren körs INNAN
 * versionsraden finns, så de kan inte bära `version_id` vid skrivning. Utan den
 * här efterstämplingen faller de utanför körningens summa och kostnaden per
 * körning blir systematiskt underskattad.
 *
 * När `claimKey` finns är den request-unik och därför den starkaste gränsen.
 * Då får en redan versionsstämplad, senare rad med samma nyckel inte kapa bort
 * äldre rader vid en retry: exakt samma request kan ha skrivit verifieringsraden
 * efter att den första efterstämplingen redan körde.
 *
 * Utan `claimKey` hindrar två legacy-gränser att en TIDIGARE generations
 * föräldralösa rader knyts till den här versionen och blåser upp dess kostnad:
 *
 * 1. raden måste vara nyare än chattens senast attribuerade rad (allt äldre hör
 *    per definition till en föregående körning), och
 * 2. den måste ligga inom `maxAgeMinutes` (gäller den allra första versionen i en
 *    chat, där ingen tidigare attribuering finns att jämföra med).
 *
 * Returnerar antalet uppdaterade rader.
 */
export async function attachVersionToUnassignedLlmUsage(
  chatId: string,
  versionId: string,
  options?: { maxAgeMinutes?: number; claimKey?: string | null },
): Promise<number> {
  assertDbConfigured();
  const maxAgeMinutes = Math.min(Math.max(options?.maxAgeMinutes ?? 30, 1), 24 * 60);
  const claimKey = options?.claimKey?.trim() || null;
  const rows = await db
    .update(llmUsage)
    .set({ version_id: versionId })
    .where(
      and(
        eq(llmUsage.chat_id, chatId),
        sql`${llmUsage.version_id} IS NULL`,
        neverVersionedRow,
        ...(claimKey ? [sql`${llmUsage.meta} ->> 'claimKey' = ${claimKey}`] : []),
        gt(llmUsage.created_at, sql`now() - (${String(maxAgeMinutes)} || ' minutes')::interval`),
        ...(!claimKey
          ? [
              sql`${llmUsage.created_at} > COALESCE(
                (
                  SELECT MAX(prior.created_at)
                  FROM ${llmUsage} AS prior
                  WHERE prior.chat_id = ${chatId} AND prior.version_id IS NOT NULL
                ),
                '-infinity'::timestamptz
              )`,
            ]
          : []),
      ),
    )
    .returning({ id: llmUsage.id });
  return rows.length;
}
