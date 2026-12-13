/**
 * Tokenförbrukning per LLM-anrop — insamlingslagret.
 *
 * Problemet: bara own-engine:s codegen-ström loggade tokens
 * (`engine_generation_logs`/`generation_telemetry`). Deep Brief, verifier,
 * RepairGate, embeddings och klassificerarna kastade sin `usage`, så en körnings
 * verkliga kostnad gick inte att veta — bara gissa.
 *
 * Två regler styr designen:
 *
 * 1. **Aldrig blockerande.** `recordLlmUsage` är fire-and-forget och kastar
 *    aldrig. En trasig loggning får inte fälla en generering.
 * 2. **Inga nya parametrar genom hela kedjan.** Ägaren (`chatId`, `versionId`,
 *    `userId`, `runId`) sätts EN gång per request/körning med
 *    `runWithLlmUsageContext` och ärvs av alla nästlade anrop via
 *    `AsyncLocalStorage`. Callsites som redan har id:n kan skicka dem explicit —
 *    explicit vinner över kontexten.
 *
 * Tabellen ligger vid sidan av de befintliga codegen-tabellerna.
 * Backoffice Generation Cost läser den här som default.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { calculateModelCost, priceServiceTier, type ServiceTierPricing } from "@/lib/billing/model-cost";
import { resolveConfiguredDbEnv } from "@/lib/db/env";
import type { CreateLlmUsageRecord } from "@/lib/db/services/llm-usage";

/** Pipeline-faser. Fritext i DB, men håll dig till listan så rollups blir jämförbara. */
export const LLM_PHASES = [
  "codegen",
  "planner",
  "brief",
  "verifier",
  "fixer",
  "embeddings",
  "classifier",
  "prompt_assist",
  "qa",
  "wizard",
  "audit",
  "analyze",
  "image",
  /** Our own measurement calls (F30); never a customer's cost, see `customerBillable`. */
  "shadow",
] as const;
export type LlmPhase = (typeof LLM_PHASES)[number];

export type LlmUsageContext = {
  runId?: string | null;
  chatId?: string | null;
  versionId?: string | null;
  userId?: string | null;
  sessionId?: string | null;
  modelTier?: string | null;
  /**
   * Unik nyckel för det yttersta scopet (en per request). Skrivs i `meta` och
   * används för att claima rader som skrevs innan `chat_id` fanns. Utan den
   * skulle två parallella init-strömmar som delar sessionscookie kunna stämpla
   * varandras brief-/embedding-rader.
   */
  claimKey?: string | null;
  /**
   * `false`: every call in the scope is Sajtmaskin's own cost, as if each
   * record said `customerBillable: false` (no `version_id`, no
   * `meta.claimKey`). Set for work the customer never ordered: a repair the
   * schedule starts (F07 step 2, `runVersionPostchecks` with `trigger:
   * "schedule"`). Nested scopes inherit it.
   */
  customerBillable?: false;
};

const storage = new AsyncLocalStorage<LlmUsageContext>();

/**
 * Kör `fn` med ägarkontext. Nästlade anrop ärver den och slår samman med sin
 * egen (yttre värden behålls när det inre inte anger något).
 */
export function runWithLlmUsageContext<T>(context: LlmUsageContext, fn: () => T): T {
  const parent = storage.getStore();
  const merged: LlmUsageContext = { ...(parent ?? {}), ...pruneUndefined(context) };
  // Yttersta scopet får en claim-nyckel; nästlade scope ärver samma.
  if (!merged.claimKey) merged.claimKey = randomUUID();
  return storage.run(merged, fn);
}

export function getLlmUsageContext(): LlmUsageContext {
  return storage.getStore() ?? {};
}

/**
 * Fyll i id:n som blir kända senare i samma scope (t.ex. `versionId`, som inte
 * finns förrän finalize skapat raden).
 *
 * Kontextobjektet muteras med avsikt: alternativet vore att tråda ids genom
 * varje mellanliggande funktion, vilket är precis vad kontexten finns för att
 * slippa. No-op utanför ett scope, så anrop utan `runWithLlmUsageContext` är
 * ofarliga.
 */
export function setLlmUsageContext(patch: LlmUsageContext): void {
  const store = storage.getStore();
  if (!store) return;
  Object.assign(store, pruneUndefined(patch));
}

/**
 * `run_id` for finalize's rows (K6, SM-173).
 *
 * The run's own id is the scope's claim key: one per request, and already the
 * `run_id` of every row the run wrote before finalize (brief, codegen,
 * classifiers). The first pass keeps it, so a whole run shares one id; a
 * repair pass adds `:repair-N`, so passes stay apart within the run. Before
 * this every first pass wrote the fixed text `root` and every repair pass
 * `repair-N`, which no two runs could be told apart by. Undefined outside a
 * scope, where `setLlmUsageContext` is a no-op anyway.
 */
export function finalizeUsageRunId(repairPassIndex: number): string | undefined {
  const { claimKey } = getLlmUsageContext();
  if (!claimKey) return undefined;
  return repairPassIndex > 0 ? `${claimKey}:repair-${repairPassIndex}` : claimKey;
}

function pruneUndefined(context: LlmUsageContext): LlmUsageContext {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(context)) {
    if (value !== undefined) out[key] = value;
  }
  return out as LlmUsageContext;
}

// --------------------------------------------------------------------------- //
// Usage-normalisering
// --------------------------------------------------------------------------- //

export type NormalizedUsage = {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
};

const EMPTY_USAGE: NormalizedUsage = {
  inputTokens: null,
  cachedInputTokens: null,
  cacheWriteTokens: null,
  outputTokens: null,
  reasoningTokens: null,
};

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function firstNum(...values: unknown[]): number | null {
  for (const value of values) {
    const parsed = num(value);
    if (parsed !== null) return parsed;
  }
  return null;
}

function nested(source: unknown, key: string): Record<string, unknown> | null {
  if (!source || typeof source !== "object") return null;
  const value = (source as Record<string, unknown>)[key];
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/**
 * Läs usage oavsett SDK-dialekt.
 *
 * Fyra format förekommer i repot: AI SDK 6 (`inputTokens`), äldre AI SDK
 * (`promptTokens`), OpenAI Chat Completions (`prompt_tokens` +
 * `prompt_tokens_details.cached_tokens`) och OpenAI Responses (`input_tokens`).
 * Embeddings rapporterar bara `tokens` — de räknas som input.
 */
export function normalizeUsage(raw: unknown): NormalizedUsage {
  if (!raw || typeof raw !== "object") return { ...EMPTY_USAGE };
  const usage = raw as Record<string, unknown>;
  const promptDetails = nested(usage, "prompt_tokens_details");
  const inputDetails = nested(usage, "input_tokens_details");
  const completionDetails = nested(usage, "completion_tokens_details");
  const outputDetails = nested(usage, "output_tokens_details");
  const aiSdkInputDetails = nested(usage, "inputTokenDetails");
  const aiSdkOutputDetails = nested(usage, "outputTokenDetails");
  const rawInputTokens = firstNum(usage.input_tokens, usage.prompt_tokens);
  const rawAnthropicCacheRead = firstNum(usage.cache_read_input_tokens);
  const rawAnthropicCacheWrite = firstNum(usage.cache_creation_input_tokens);
  const normalizedRawInputTokens =
    rawInputTokens !== null && (rawAnthropicCacheRead !== null || rawAnthropicCacheWrite !== null)
      ? rawInputTokens + (rawAnthropicCacheRead ?? 0) + (rawAnthropicCacheWrite ?? 0)
      : rawInputTokens;

  return {
    inputTokens: firstNum(
      usage.inputTokens,
      usage.promptTokens,
      normalizedRawInputTokens,
      // AI SDK `embed`/`embedMany`: { tokens }
      usage.tokens,
    ),
    cachedInputTokens: firstNum(
      aiSdkInputDetails?.cacheReadTokens,
      usage.cacheReadTokens,
      usage.cachedInputTokens,
      usage.cached_input_tokens,
      usage.cache_read_input_tokens,
      promptDetails?.cached_tokens,
      inputDetails?.cached_tokens,
    ),
    cacheWriteTokens: firstNum(
      aiSdkInputDetails?.cacheWriteTokens,
      usage.cacheWriteTokens,
      usage.cache_write_tokens,
      usage.cache_creation_input_tokens,
      promptDetails?.cache_write_tokens,
      inputDetails?.cache_write_tokens,
    ),
    outputTokens: firstNum(
      usage.outputTokens,
      usage.completionTokens,
      usage.output_tokens,
      usage.completion_tokens,
    ),
    reasoningTokens: firstNum(
      aiSdkOutputDetails?.reasoningTokens,
      usage.reasoningTokens,
      usage.reasoning_tokens,
      completionDetails?.reasoning_tokens,
      outputDetails?.reasoning_tokens,
    ),
  };
}

export function usageIsEmpty(usage: NormalizedUsage): boolean {
  return (
    usage.inputTokens === null &&
    usage.cachedInputTokens === null &&
    usage.cacheWriteTokens === null &&
    usage.outputTokens === null &&
    usage.reasoningTokens === null
  );
}

/**
 * Dela `openai/gpt-5.5` i provider + modell. Bara modell-id (own-engine-formen)
 * får provider härledd ur namnet, så rollups kan grupperas per leverantör.
 */
export function splitModelId(raw: string | null | undefined): {
  provider: string | null;
  model: string;
} {
  const value = String(raw ?? "").trim();
  if (!value) return { provider: null, model: "unknown" };
  const slash = value.indexOf("/");
  if (slash > 0) {
    const provider = value.slice(0, slash);
    return {
      // `anthropic-direct` är samma leverantör, annan transport.
      provider: provider === "anthropic-direct" ? "anthropic" : provider,
      model: value.slice(slash + 1),
    };
  }
  const lower = value.toLowerCase();
  if (lower.startsWith("claude")) return { provider: "anthropic", model: value };
  if (lower.startsWith("gpt") || lower.startsWith("o1") || lower.startsWith("text-embedding")) {
    return { provider: "openai", model: value };
  }
  return { provider: null, model: value };
}

// --------------------------------------------------------------------------- //
// Skrivning
// --------------------------------------------------------------------------- //

export type RecordLlmUsageInput = {
  phase: LlmPhase | string;
  model: string | null | undefined;
  /**
   * Price the tokens as this model when `model` is an alias without a price,
   * such as an OpenClaw agent target (H23). `model` is stored unchanged.
   */
  priceModel?: string | null;
  /** Rå usage från SDK:et — normaliseras här. */
  usage?: unknown;
  /** Persist a successful call whose measurement matters even without token counts. */
  retainWithoutTokens?: boolean;
  /** A cost the caller already knows (an estimate for a call without tokens, H30). */
  costMicroUsd?: number | null;
  workload?: string | null;
  durationMs?: number | null;
  ok?: boolean;
  errorCode?: string | null;
  /**
   * Short sanitized diagnostic stored in `meta.errorMessage`. The llm_usage
   * table has no `error_message` column — do not add one from this layer.
   */
  errorMessage?: string | null;
  meta?: Record<string, unknown> | null;
  /**
   * The AI SDK's `providerMetadata` for this call. Only
   * `openai.serviceTier` is read: the tier OpenAI says it served the call on.
   */
  providerMetadata?: unknown;
  /** The raw `service_tier` from a response made with the OpenAI SDK directly. */
  serviceTier?: string | null;
  /**
   * `false`: Sajtmaskin's own cost, never the customer's (F30, the shadow
   * calls). The row keeps its run (`run_id`), chat, session and owner, but
   * never gets a `version_id` (every row with the version's id is in its
   * settlement) and has no `meta.claimKey` (the billing recovery attaches
   * unversioned rows to a version by that key). It is written once per call,
   * also without token counts, and a cost that cannot be priced says
   * `costStatus: "unknown"` instead of looking like zero. Every row in a phase
   * of `OWN_COST_PHASES` gets this without the flag.
   */
  customerBillable?: false;
} & LlmUsageContext;

/** `providerMetadata.openai.serviceTier`, or null when the response said nothing. */
export function serviceTierFromProviderMetadata(providerMetadata: unknown): string | null {
  const openai = nested(providerMetadata, "openai");
  const value = openai?.serviceTier;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Our cost at the tier OpenAI served the call on.
 *
 * OpenAI's response carries `service_tier`, the tier it actually served the
 * request on (`priority` for Fast). When that tier has a price, the record
 * carries it as `priceTier` and `createLlmUsageRecord` freezes `cost_microusd`
 * and `cost_breakdown` at it, so customer billing (`buildGenerationQuote`)
 * charges the markup on what OpenAI charges us (ägarbeslut 2026-12-11). A
 * response without a tier, or with a tier we have no price for, is frozen at
 * the standard price and says so in `meta`.
 */
function servedTierPricing(
  input: RecordLlmUsageInput,
  model: string,
  usage: NormalizedUsage,
): ServiceTierPricing | null {
  // Embeddings have no service tier. A cost the caller already knows is not ours to reprice.
  if (input.phase === "embeddings" || input.costMicroUsd != null || usageIsEmpty(usage)) {
    return null;
  }
  const rawTier = input.serviceTier ?? serviceTierFromProviderMetadata(input.providerMetadata);
  return priceServiceTier(input.priceModel || model, usage, rawTier);
}

/** The served tier as `meta` fields: what the response said, the price tier and its status. */
function serviceTierMeta(pricing: ServiceTierPricing | null): Record<string, unknown> | null {
  if (!pricing) return null;
  return {
    ...(pricing.serviceTier ? { serviceTier: pricing.serviceTier } : {}),
    priceTier: pricing.priceTier,
    priceTierStatus: pricing.status,
    tierCostMicroUsd: pricing.costMicroUsd,
  };
}

/**
 * Phases whose every row is Sajtmaskin's own cost (F30, data-layer contract):
 * Alina and her gateway, source analysis and web search (`openclaw`), and the
 * shadow calls (`shadow`). The mark is the phase's default, so a new caller in
 * the phase cannot forget `customerBillable: false` (SM-184).
 */
export const OWN_COST_PHASES: ReadonlySet<string> = new Set(["openclaw", "shadow"]);

let warnedOnce = false;

/**
 * Billig grind före DB-lagret laddas.
 *
 * `@/lib/db/client` **kastar vid import** när ingen connection string finns, och
 * den här modulen importeras från hela pipelinen (inklusive tester och
 * kodvägar som inte rör databasen). Nyckellistan ägs av `@/lib/db/env`, som är
 * biverkningsfri — så vi frågar den först och importerar DB:n först när den
 * faktiskt är konfigurerad.
 */
function dbEnvPresent(): boolean {
  try {
    return Boolean(resolveConfiguredDbEnv(process.env)?.connectionString);
  } catch {
    return false;
  }
}

/**
 * Bygg raden som skulle skrivas. Exporterad för test — den innehåller all logik
 * utom själva insert:en.
 */
export function buildLlmUsageRecord(input: RecordLlmUsageInput): CreateLlmUsageRecord | null {
  const usage = normalizeUsage(input.usage);
  const failed = input.ok === false;
  const context = getLlmUsageContext();
  // The record's own flag, the scope's (a scheduled repair, F07 step 2), or the
  // phase: every `openclaw` and `shadow` row is our own cost (SM-184).
  const ownCost = input.customerBillable === false || context.customerBillable === false ||
    OWN_COST_PHASES.has(String(input.phase));
  // Failures explain missing usage. Successful calls without counts only need a
  // row when the caller uses it to record another measurement. Our own cost is
  // one row per call, so a call without counts is still written (as unknown).
  if (usageIsEmpty(usage) && !failed && !input.retainWithoutTokens && !ownCost) return null;

  const { provider, model } = splitModelId(input.model);
  const tierPricing = servedTierPricing(input, model, usage);
  const meta = buildUsageMeta(
    input.meta,
    input.errorMessage,
    ownCost ? null : context.claimKey,
    serviceTierMeta(tierPricing),
  );
  return {
    phase: String(input.phase),
    model,
    provider,
    ...(input.priceModel ? { priceModel: input.priceModel } : {}),
    ...(tierPricing?.status === "priced" ? { priceTier: tierPricing.priceTier } : {}),
    ...(input.costMicroUsd != null ? { costMicroUsd: input.costMicroUsd } : {}),
    workload: input.workload ?? null,
    runId: input.runId ?? context.runId ?? context.claimKey ?? null,
    chatId: input.chatId ?? context.chatId ?? null,
    versionId: ownCost ? null : input.versionId ?? context.versionId ?? null,
    userId: input.userId ?? context.userId ?? null,
    sessionId: input.sessionId ?? context.sessionId ?? null,
    modelTier: input.modelTier ?? context.modelTier ?? null,
    inputTokens: usage.inputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningTokens,
    durationMs: input.durationMs ?? null,
    ok: !failed,
    errorCode: input.errorCode ?? null,
    meta: ownCost
      ? {
          ...meta,
          customerBillable: false,
          ...(ownCostIsUnknown(input, model, usage) ? { costStatus: "unknown" } : {}),
        }
      : meta,
  };
}

/** No token counts, or a model without a price: the row's cost is unknown, not zero. */
function ownCostIsUnknown(input: RecordLlmUsageInput, model: string, usage: NormalizedUsage): boolean {
  if (input.costMicroUsd != null) return false;
  if (usageIsEmpty(usage)) return true;
  return calculateModelCost(input.priceModel || model, usage) === null;
}

function buildUsageMeta(
  meta: Record<string, unknown> | null | undefined,
  errorMessage: string | null | undefined,
  claimKey: string | null | undefined,
  tierMeta: Record<string, unknown> | null,
): Record<string, unknown> | null {
  const merged: Record<string, unknown> = { ...(meta ?? {}), ...(tierMeta ?? {}) };
  const trimmed = typeof errorMessage === "string" ? errorMessage.trim() : "";
  if (trimmed) merged.errorMessage = trimmed;
  if (claimKey) merged.claimKey = claimKey;
  return Object.keys(merged).length > 0 ? merged : null;
}

/**
 * Pågående skrivningar. Claim/stämpling är UPDATE:ar som matchar redan skrivna
 * rader — utan att vänta in dessa kan en UPDATE hinna före sin INSERT och lämna
 * raden permanent oattribuerad.
 */
const inFlightWrites = new Set<Promise<void>>();

/** Max antal rundor `flushPendingUsageWrites` väntar, så den inte kan snurra. */
const FLUSH_MAX_ROUNDS = 3;

/**
 * Håll invokeringen vid liv tills skrivningen landat.
 *
 * På serverless fryser funktionen så fort svaret/strömmen stängs, och en
 * odetacherad skrivning dör då tyst. Det är inte en teori: exakt det hände med
 * `preview_url` (chat 4314362f, 2026-07-02) och står dokumenterat i
 * `generation-stream-post-finalize.ts`. `after()` registrerar promisen hos
 * plattformen i stället, så raden hinner skrivas utan att fördröja svaret.
 *
 * Utanför en request-kontext (skript, tester) kastar `after()` — då räcker
 * fire-and-forget, för där finns ingen invokering som kan frysa.
 */
function keepWriteAlive(pending: Promise<void>): void {
  try {
    after(pending);
  } catch {
    void pending;
  }
}

/**
 * Skriv en förbrukningsrad. Fire-and-forget: returnerar direkt, kastar aldrig,
 * och sväljer alla fel med en varning. Anropas från LLM-callsites.
 */
export function recordLlmUsage(input: RecordLlmUsageInput): void {
  const pending = recordLlmUsageAsync(input);
  inFlightWrites.add(pending);
  void pending.finally(() => inFlightWrites.delete(pending));
  keepWriteAlive(pending);
}

/** Vänta in pågående skrivningar innan en UPDATE som ska matcha dem. */
export async function flushPendingUsageWrites(): Promise<void> {
  for (let round = 0; round < FLUSH_MAX_ROUNDS && inFlightWrites.size > 0; round += 1) {
    await Promise.allSettled([...inFlightWrites]);
  }
}

/**
 * Lyssnare i processen (eval-lanen `--interpretation-live` mäter kostnaden per
 * tolkning utan databas). Får aldrig fälla en skrivning: varje lyssnare körs i
 * try/catch, och utan lyssnare är detta en tom loop.
 */
const usageListeners = new Set<(record: CreateLlmUsageRecord) => void>();

/** Lyssna på varje byggd förbrukningsrad i processen. Returnerar avregistreringen. */
export function observeLlmUsage(listener: (record: CreateLlmUsageRecord) => void): () => void {
  usageListeners.add(listener);
  return () => {
    usageListeners.delete(listener);
  };
}

function notifyUsageListeners(record: CreateLlmUsageRecord): void {
  for (const listener of usageListeners) {
    try {
      listener(record);
    } catch {
      // En trasig lyssnare får aldrig påverka loggningen.
    }
  }
}

/** Samma sak men väntbar — för tester och för `after()`-kontexter. */
export async function recordLlmUsageAsync(input: RecordLlmUsageInput): Promise<void> {
  try {
    const record = buildLlmUsageRecord(input);
    if (record) notifyUsageListeners(record);
    if (!record || !dbEnvPresent()) return;
    const { dbConfigured } = await import("@/lib/db/client");
    if (!dbConfigured) return;
    const { createLlmUsageRecord } = await import("@/lib/db/services/llm-usage");
    const created = await createLlmUsageRecord(record);
    // En versionerad usage-rad kan även skrivas medan finalize fortfarande
    // pågår. Räkna därför bara om när finalize redan etablerat versionens
    // billing-rad; usage får aldrig själv skapa completion-markören eller
    // claima någon av kontots gratisversioner.
    if (created.version_id && created.chat_id) {
      try {
        const { settleExistingGenerationBillingIfPresent } =
          await import("@/lib/db/services/generation-billing");
        await settleExistingGenerationBillingIfPresent({
          chatId: created.chat_id,
          versionId: created.version_id,
          userId: created.user_id,
        });
      } catch (billingError) {
        console.error(
          "[generation-billing] Kunde inte räkna om sen usage:",
          billingError instanceof Error ? billingError.message : billingError,
        );
      }
    }
  } catch (error) {
    if (!warnedOnce) {
      warnedOnce = true;
      console.warn(
        "[llm-usage] Kunde inte spara tokenförbrukning (loggas en gång per process):",
        error instanceof Error ? error.message : error,
      );
    }
  }
}

/**
 * Slå upp ägar-id för loggningen utan att kunna fälla anroparen.
 *
 * Uppslaget går genom auth-lagret, och en route ska aldrig gå sönder för att
 * tokenloggningen inte kunde ta reda på vem användaren var. Sväljer även
 * synkrona fel (t.ex. ett testmock som saknar funktionen).
 */
export async function safeUsageOwnerId(
  lookup: () => Promise<string | null>,
): Promise<string | null> {
  try {
    return await lookup();
  } catch {
    return null;
  }
}

/**
 * Knyt sessionens tidigare anrop till chatten så snart den skapats.
 *
 * Init-flödet hinner köra brief och scaffold-embeddings innan chatten finns; utan
 * det här blir de raderna föräldralösa och faller ur både chat-export och
 * versionsstämplingen. Fire-and-forget som all annan loggning här.
 */
export function attachChatToPendingUsage(sessionId: string, chatId: string): void {
  const { claimKey } = getLlmUsageContext();
  keepWriteAlive(
    (async () => {
      try {
        if (!sessionId || !chatId || !dbEnvPresent()) return;
        await flushPendingUsageWrites();
        const { dbConfigured } = await import("@/lib/db/client");
        if (!dbConfigured) return;
        const { attachChatToUnassignedLlmUsage } = await import("@/lib/db/services/llm-usage");
        await attachChatToUnassignedLlmUsage(sessionId, chatId, { claimKey });
      } catch {
        // Claim är en förbättring, inte ett krav.
      }
    })(),
  );
}

/**
 * Knyt körningens tidigare anrop till versionen så snart den finns.
 *
 * Brief, scaffold-embeddings och klassificeraren hinner köra innan versionsraden
 * skapas. Utan det här hamnar de utanför körningens summa och kostnaden per
 * körning blir för låg. Fire-and-forget, som all annan loggning här.
 */
export async function attachVersionToPendingUsageAsync(
  chatId: string,
  versionId: string,
  claimKey?: string | null,
): Promise<void> {
  if (!chatId || !versionId || !dbEnvPresent()) return;
  await flushPendingUsageWrites();
  const { dbConfigured } = await import("@/lib/db/client");
  if (!dbConfigured) return;
  const { attachVersionToUnassignedLlmUsage } = await import("@/lib/db/services/llm-usage");
  await attachVersionToUnassignedLlmUsage(chatId, versionId, { claimKey });
}

export function attachVersionToPendingUsage(chatId: string, versionId: string): void {
  const { claimKey } = getLlmUsageContext();
  keepWriteAlive(
    attachVersionToPendingUsageAsync(chatId, versionId, claimKey).catch(() => {
      // Efterstämpling är en förbättring för observability-anropare. Den
      // väntbara varianten ovan används av billing när resultatet måste vara
      // komplett före slutdebitering.
    }),
  );
}

/** Nollställer engångsvarningen. Endast för tester. */
export function resetLlmUsageWarning(): void {
  warnedOnce = false;
}
