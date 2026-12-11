/**
 * Tokenvolym → USD med samma regler som `src/lib/billing/model-cost.ts`.
 *
 * `inputTokens` är totalt (inkl. cache). Cache read/write dras av innan
 * ordinarie input prissätts. Reasoning räknas redan i output och läggs inte på.
 */
export function normalizeModelId(raw) {
  const value = String(raw ?? "")
    .trim()
    .toLowerCase();
  const slash = value.lastIndexOf("/");
  return slash >= 0 ? value.slice(slash + 1) : value;
}

function tokens(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
}

/**
 * Dagsnyckel som text (`YYYY-MM-DD`) direkt ur SQL. `::date` får inte användas:
 * node-postgres tolkar `date` som lokal midnatt, så JSON blir t.ex.
 * `2026-11-04T23:00:00.000Z` för dagen 2026-11-05 i svensk tid — vyn visade då
 * fel dag.
 */
export function dayBucketSql(column = "created_at") {
  return `to_char(date_trunc('day', ${column}), 'YYYY-MM-DD')`;
}

export function usd(n) {
  return Math.round((Number(n) || 0) * 1e6) / 1e6;
}

export function resolvePriceModel(pricing, rawModel) {
  const models = pricing?.models ?? {};
  const model = normalizeModelId(rawModel);
  if (!model) return null;
  const candidates = Object.entries(models).flatMap(([key, entry]) => {
    const matchList = Array.isArray(entry?.match) && entry.match.length ? entry.match : [key];
    return matchList.map((match) => ({ key, entry, match: String(match).toLowerCase() }));
  });
  candidates.sort((a, b) => b.match.length - a.match.length);
  const found = candidates.find(({ match }) => model === match || model.startsWith(`${match}-20`));
  return found ? { key: found.key, entry: found.entry } : null;
}

export function ratesForModel(pricing, rawModel, tier = "standard") {
  const resolved = resolvePriceModel(pricing, rawModel);
  if (!resolved) return null;
  const tiers = resolved.entry.tiers ?? {};
  const rates = tiers[tier] ?? tiers.standard ?? null;
  if (!rates) return null;
  return { key: resolved.key, entry: resolved.entry, rates };
}

/**
 * @param {object} row
 * @param {string} [row.model]
 * @param {number} [row.inputTokens]
 * @param {number} [row.cachedInputTokens]
 * @param {number} [row.cacheWriteTokens]
 * @param {number} [row.outputTokens]
 * @param {number} [row.rows]
 */
export function priceUsageRow(pricing, row, tier = "standard", options = {}) {
  const applyLongContext = options.applyLongContext !== false;
  const p = ratesForModel(pricing, row.model, tier);
  const cachedInputTokens = tokens(row.cachedInputTokens);
  const cacheWriteTokens = tokens(row.cacheWriteTokens);
  const suppliedInputTokens = tokens(row.inputTokens);
  const inputTotal = Math.max(suppliedInputTokens, cachedInputTokens + cacheWriteTokens);
  const uncachedInputTokens = Math.max(0, inputTotal - cachedInputTokens - cacheWriteTokens);
  const outputTokens = tokens(row.outputTokens);
  const reasoningTokens = tokens(row.reasoningTokens);
  const rows = tokens(row.rows);

  if (!p) {
    return {
      model: row.model,
      phase: row.phase ?? null,
      matched: null,
      priced: false,
      rows,
      promptTokens: inputTotal,
      uncachedInputTokens,
      cachedInputTokens,
      cacheWriteTokens,
      completionTokens: outputTokens,
      reasoningTokens,
      inputUsd: 0,
      cachedUsd: 0,
      cacheWriteUsd: 0,
      outputUsd: 0,
      totalUsd: 0,
    };
  }

  const threshold = p.entry.contextThreshold;
  const longContext = Boolean(
    applyLongContext && threshold && inputTotal > Number(threshold.inputTokens || 0),
  );
  const inputMultiplier = longContext ? Number(threshold?.aboveMultiplier?.input ?? 1) : 1;
  const outputMultiplier = longContext ? Number(threshold?.aboveMultiplier?.output ?? 1) : 1;
  const inputRate = (Number(p.rates.input) || 0) * inputMultiplier;
  const cachedInputRate = (Number(p.rates.cachedInput ?? p.rates.input) || 0) * inputMultiplier;
  const cacheWriteInputRate =
    (Number(p.rates.cacheWriteInput ?? (p.rates.input == null ? 0 : Number(p.rates.input) * 1.25)) ||
      0) * inputMultiplier;
  const outputRate = (Number(p.rates.output) || 0) * outputMultiplier;

  const inputUsd = usd((uncachedInputTokens / 1e6) * inputRate);
  const cachedUsd = usd((cachedInputTokens / 1e6) * cachedInputRate);
  const cacheWriteUsd = usd((cacheWriteTokens / 1e6) * cacheWriteInputRate);
  const outputUsd = usd((outputTokens / 1e6) * outputRate);

  return {
    model: row.model,
    phase: row.phase ?? null,
    matched: p.key,
    label: p.entry.label ?? p.key,
    estimated: Boolean(p.entry.estimated),
    priced: true,
    longContext,
    rows,
    promptTokens: inputTotal,
    uncachedInputTokens,
    cachedInputTokens,
    cacheWriteTokens,
    completionTokens: outputTokens,
    reasoningTokens,
    inputUsd,
    cachedUsd,
    cacheWriteUsd,
    outputUsd,
    totalUsd: usd(inputUsd + cachedUsd + cacheWriteUsd + outputUsd),
  };
}

/**
 * Kostnadsgrund för en period.
 *
 * `cost_microusd` skrivs per anrop och bär long-context-påslaget. Token-priset
 * räknas om från SUMMERADE tokens och kan därför aldrig veta om ett enskilt
 * anrop gick över tröskeln — det underskattar systematiskt så snart någon
 * körning gjorde det. Ledgern är alltså sanningen när den täcker perioden;
 * token-priset finns kvar som uppskattning så FX och `pricing.json` går att
 * justera i efterhand.
 *
 * **Ingen blandning.** Antingen täcker ledgern varje anrop — då är den totalen —
 * eller så är hela perioden en token-uppskattning med ledgersumman redovisad
 * bredvid. En proportionerlig utfyllnad av de otäckta anropen vore lockande men
 * är inte invariant under gruppering: samma data ger olika svar beroende på om
 * man räknar per modell, per fas eller per dag. Två ärliga lägen slår en
 * blandning som inte går att summera.
 *
 * Basen bestäms EN gång för hela rapporten och skickas till varje tabell via
 * {@link groupCostUsd}, så modell-, fas- och dagsvyerna alltid summerar till
 * rubriken.
 *
 * @param {Array<{rows?: number, ledgerRows?: number, unledgeredBillableRows?: number, ledgerUsd?: number, pricedUsd?: number, totalUsd?: number}>} groups
 */
export function resolveCostBasis(groups) {
  let ledgerUsd = 0;
  let estimateUsd = 0;
  let rows = 0;
  let ledgerRows = 0;
  let unledgeredBillableRows = 0;

  for (const group of groups ?? []) {
    const groupRows = tokens(group.rows);
    rows += groupRows;
    ledgerRows += Math.min(groupRows, tokens(group.ledgerRows));
    unledgeredBillableRows += Math.min(groupRows, tokens(group.unledgeredBillableRows));
    ledgerUsd = usd(ledgerUsd + (Number(group.ledgerUsd) || 0));
    estimateUsd = usd(estimateUsd + (Number(group.pricedUsd ?? group.totalUsd) || 0));
  }

  // Täckningen mäts på anrop som KAN kosta något. Ett tokenlöst anrop (avbrutet
  // eller misslyckat) lagras med null-ledger by design och kostar noll oavsett
  // grund — räknades det som otäckt skulle ledger-läget aldrig kunna nås.
  const basis =
    ledgerRows > 0 && unledgeredBillableRows === 0
      ? "ledger"
      : ledgerRows > 0
        ? "partial"
        : "estimate";

  return {
    basis,
    totalUsd: basis === "ledger" ? ledgerUsd : estimateUsd,
    ledgerUsd,
    estimateUsd,
    rows,
    ledgerRows,
    rowsWithoutLedger: Math.max(0, rows - ledgerRows),
    unledgeredBillableRows,
  };
}

/**
 * En grupps bidrag till totalen under en redan bestämd bas. Ren summering, så
 * vilken partition som helst (modell, fas, dag) summerar till samma tal.
 */
export function groupCostUsd(group, basis) {
  return usd(
    basis === "ledger"
      ? Number(group?.ledgerUsd) || 0
      : Number(group?.pricedUsd ?? group?.totalUsd) || 0,
  );
}

/**
 * SQL aggregates for the tier OpenAI served each call on (`llm_usage.meta`).
 *
 * `meta.tierCostMicroUsd` is our cost at the served tier. Since 2026-12-11 a
 * new row freezes `cost_microusd` at that tier too (customer billing charges
 * the served price), so only older rows on another tier than standard still
 * hold a standard-price ledger; `non_standard_tier_rows` counts those. A row
 * with no tier in the response (`unknown`, and every OpenAI row from before the
 * tier was stored) or a tier without a price (`unpriced`) is counted at
 * standard and may be too low.
 */
const LEDGER_BELOW_TIER_COST = `(meta->>'tierCostMicroUsd')::bigint IS DISTINCT FROM cost_microusd`;
const BILLABLE_TOKENS = "COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0) > 0";
// An older row is OpenAI's when it was priced as an OpenAI model. Alina's
// gateway rows have another `provider` but are priced as GPT-6.2
// (`cost_breakdown.provider = 'openai'`), and they can run on Fast too.
export const TIER_UNKNOWN = `(meta->>'priceTierStatus' = 'unknown'
                OR (meta->>'priceTierStatus' IS NULL
                  AND (provider = 'openai' OR cost_breakdown->>'provider' = 'openai')
                  AND phase <> 'embeddings'))
              AND ${BILLABLE_TOKENS}`;
const TIER_UNPRICED = `meta->>'priceTierStatus' = 'unpriced'`;
export const SERVICE_TIER_SELECT = `COALESCE(SUM(COALESCE((meta->>'tierCostMicroUsd')::bigint, cost_microusd)) FILTER (WHERE cost_microusd IS NOT NULL), 0)::bigint AS tier_cost_microusd,
            COUNT(*) FILTER (WHERE meta->>'priceTierStatus' = 'priced' AND meta->>'priceTier' <> 'standard' AND ${LEDGER_BELOW_TIER_COST})::int AS non_standard_tier_rows,
            COUNT(*) FILTER (WHERE ${TIER_UNPRICED})::int AS unpriced_tier_rows,
            COUNT(*) FILTER (WHERE ${TIER_UNKNOWN})::int AS unknown_tier_rows,
            COALESCE(SUM(cost_microusd) FILTER (WHERE ${TIER_UNPRICED} OR (${TIER_UNKNOWN})), 0)::bigint AS uncertain_tier_microusd`;

/**
 * Period totals for the served tier, from rows of {@link SERVICE_TIER_SELECT}.
 *
 * @param {Array<{tier_cost_microusd?: unknown, non_standard_tier_rows?: unknown, unpriced_tier_rows?: unknown, unknown_tier_rows?: unknown, uncertain_tier_microusd?: unknown}>} rows
 */
export function summarizeServiceTiers(rows) {
  let tierMicroUsd = 0;
  let nonStandardRows = 0;
  let unpricedRows = 0;
  let unknownRows = 0;
  let uncertainMicroUsd = 0;
  for (const row of rows ?? []) {
    tierMicroUsd += Number(row.tier_cost_microusd) || 0;
    nonStandardRows += tokens(row.non_standard_tier_rows);
    unpricedRows += tokens(row.unpriced_tier_rows);
    unknownRows += tokens(row.unknown_tier_rows);
    uncertainMicroUsd += Number(row.uncertain_tier_microusd) || 0;
  }
  return {
    tierLedgerUsd: usd(tierMicroUsd / 1e6),
    nonStandardRows,
    unpricedRows,
    unknownRows,
    uncertainUsd: usd(uncertainMicroUsd / 1e6),
  };
}

/**
 * Caveats that keep a total from passing as complete when some calls ran on
 * another tier than standard, or on a tier we cannot price or do not know.
 *
 * @param {ReturnType<typeof summarizeServiceTiers>} tiers
 * @param {{ledgerUsd: number}} totals
 */
export function serviceTierCaveats(tiers, totals) {
  const caveats = [];
  if (tiers.nonStandardRows > 0) {
    caveats.push(
      `NIVÅ: ${tiers.nonStandardRows} anrop gick på en annan nivå än standard (t.ex. Fast) men sparades före 2026-12-11 med standardpris, som också avräknades. Med den nivåns pris blir ledgern $${tiers.tierLedgerUsd} i stället för $${totals.ledgerUsd}.`,
    );
  }
  if (tiers.unpricedRows > 0 || tiers.unknownRows > 0) {
    caveats.push(
      `UNDERSKATTNING MÖJLIG: ${tiers.unknownRows} anrop saknar känd nivå och ${tiers.unpricedRows} gick på en nivå utan pris i pricing.json. De räknas med standardpris ($${tiers.uncertainUsd}); gick de på Fast kostar GPT-6.2 Sol och Astra dubbelt så mycket.`,
    );
  }
  return caveats;
}

export function resolveCostSource(raw) {
  const value = String(raw ?? "usage").trim().toLowerCase();
  if (value === "telemetry") return "telemetry";
  if (value === "logs" || value === "generation_logs" || value === "engine_generation_logs") {
    return "logs";
  }
  return "usage";
}

export function sourceTableName(source) {
  if (source === "telemetry") return "generation_telemetry";
  if (source === "logs") return "engine_generation_logs";
  return "llm_usage";
}
