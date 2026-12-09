import { getDefaultVariantForScaffold, getVariantsForScaffold, getVariantById } from "./registry";
import type { PickScaffoldVariantInput, ScaffoldVariant, VariantSelection } from "./types";
import { cosineSimilarityOrNull } from "@/lib/gen/embeddings/cosine";
import {
  invalidateEmbeddingsArtifactCache,
  loadEmbeddingsArtifact,
} from "@/lib/gen/embeddings/embeddings-storage";
import { recordLlmUsage } from "@/lib/observability/llm-usage";
import type { FollowUpIntentMode } from "@/lib/gen/follow-up-intent-types";
import { inferDomain, type DomainProfile } from "@/lib/builder/domain-inference";

export interface LockedVariantForFollowUpInput {
  chatId?: string | null;
  intent: FollowUpIntentMode;
  scaffoldId: string | null | undefined;
  priorVariantId: string | null | undefined;
  /**
   * The scaffold-side redesign unlock (`ignorePersistedScaffoldForMatch`).
   * Some full-redesign phrasings ("gör om hela sajten") unlock the scaffold via
   * the supplement patterns in `follow-up-clarification.ts` while the intent
   * classifier still reports `neutral`. Without this input the variant stayed
   * pinned to the old look, so the user got a rematched scaffold rendered in the
   * exact style they asked to replace. Optional/back-compat: absent = locked as
   * before.
   */
  scaffoldUnlocked?: boolean;
}

/**
 * P22: variant-lock på follow-ups. Returnerar prior versionens variant så
 * länge intenten inte är `clear-redesign` — då släpper vi loss matchern
 * så användaren kan få en ny stilriktning. För `clear-refine`,
 * `ambiguous-*` och `neutral` håller vi variant stabil mellan turns,
 * vilket stoppar drift av typen `warm-local → corporate-grid` mellan
 * v1 och v2 i samma chat.
 *
 * Returnerar `null` när:
 *  - intent === 'clear-redesign'
 *  - `scaffoldUnlocked` (scaffold-sidans redesign-unlock) är satt
 *  - prior-id eller scaffold-id saknas
 *  - prior-id inte längre resolvar i registret
 *
 * P26: varje skip-path loggas så vi kan attribuera variant-flippar i
 * produktion till rätt orsak (saknad snapshot vs scaffold-byte vs
 * intent-klassificering vs registrymismatch).
 */
export function lockedVariantForFollowUp(
  input: LockedVariantForFollowUpInput,
): ScaffoldVariant | null {
  if (input.intent === "clear-redesign" || input.scaffoldUnlocked === true) {
    console.info("[scaffold-variant] variant_lock_skip", {
      reason:
        input.intent === "clear-redesign" ? "clear_redesign_intent" : "scaffold_unlocked_for_match",
      chatId: input.chatId ?? null,
      scaffoldId: input.scaffoldId ?? null,
      priorVariantId: input.priorVariantId ?? null,
    });
    return null;
  }
  if (!input.scaffoldId) {
    console.info("[scaffold-variant] variant_lock_skip", {
      reason: "missing_scaffold_id",
      chatId: input.chatId ?? null,
      scaffoldId: null,
      priorVariantId: input.priorVariantId ?? null,
      intent: input.intent,
    });
    return null;
  }
  // Plan 11 / open-question #8: when the snapshot lost the prior
  // variantId (e.g. chat created before variant tracking landed, or a
  // shallow merge wrote `null` over an earlier value), do NOT release
  // the matcher into a fresh keyword/embedding pick — that produced
  // the `corporate-grid → warm-local` mid-chat flips users complained
  // about. Fall back to the scaffold's default variant instead so the
  // look stays stable across turns. `clear-redesign` intent is handled
  // above and intentionally skips this fallback.
  if (!input.priorVariantId) {
    const fallback = getDefaultVariantForScaffold(
      input.scaffoldId as ScaffoldVariant["scaffoldId"],
    );
    console.info("[scaffold-variant] variant_lock_fallback", {
      reason: "missing_prior_variant_id",
      chatId: input.chatId ?? null,
      scaffoldId: input.scaffoldId,
      priorVariantId: null,
      intent: input.intent,
      fallbackVariantId: fallback?.id ?? null,
    });
    return fallback;
  }
  const variant = getVariantById(
    input.scaffoldId as ScaffoldVariant["scaffoldId"],
    input.priorVariantId,
  );
  if (!variant) {
    console.info("[scaffold-variant] variant_lock_skip", {
      reason: "prior_variant_unresolved",
      chatId: input.chatId ?? null,
      scaffoldId: input.scaffoldId,
      priorVariantId: input.priorVariantId,
      intent: input.intent,
    });
    return null;
  }
  if (variant.scaffoldId !== input.scaffoldId) {
    console.info("[scaffold-variant] variant_lock_skip", {
      reason: "scaffold_id_mismatch",
      chatId: input.chatId ?? null,
      scaffoldId: input.scaffoldId,
      variantScaffoldId: variant.scaffoldId,
      priorVariantId: input.priorVariantId,
      intent: input.intent,
    });
    return null;
  }
  return variant;
}

function hashSeed(value: string): number {
  let hash = 5381;
  for (let i = 0; i < value.length; i += 1) {
    hash = ((hash << 5) + hash) ^ value.charCodeAt(i);
  }
  return Math.abs(hash);
}

/**
 * Deterministic seed for tie-breaking variant picks across sessions.
 * Same prompt + scaffold + mode + sessionSeed always picks the same variant.
 */
function buildVariantSeedKey(input: PickScaffoldVariantInput): string {
  return [
    input.prompt.trim().toLowerCase().slice(0, 200),
    input.scaffoldId ?? "none",
    input.generationMode ?? "init",
    input.sessionSeed ?? "",
  ].join("::");
}

/**
 * Minimum cosine similarity that qualifies a variant pick as "semantic-driven".
 * Below this, the embedding signal is treated as noise and we fall back to
 * keyword scoring. Prevents brand-new variants without embeddings (or
 * extremely off-topic prompts) from ranking purely on near-zero cosines.
 */
const VARIANT_EMBEDDING_MIN_SCORE = 0.25;

/**
 * When #1 leads #2 by at least this margin, pick the winner outright instead
 * of seed-hash rotating among the top pool. Shared by keyword and embedding
 * paths; keyword scores are integers so any positive gap clears 0.05.
 */
const VARIANT_DOMINANT_MARGIN = 0.05;

/**
 * Ordgräns-mönster med svensk böjningstolerans: för keywords ≥ 4 tecken får
 * stammen följas av upp till 4 extra bokstäver, så "natur" träffar
 * "naturen"/"naturens", "skog" träffar "skogen"/"skogarna" och "kafé" träffar
 * "kaféet". Korta keywords ("eco", "law", "b2b") förblir exakta ord, och
 * taket på 4 hindrar breda felträffar ("product" träffar inte
 * "productivity"). Sammansättningar täcks medvetet inte
 * ("trädgårdsplanering" kräver eget keyword) — precision före recall.
 * Exporterad för test.
 */
export function buildKeywordWordPattern(keyword: string): RegExp {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Böjningstoleransen gäller bara en-ords-keywords. För fraser ("dark
  // theme", "white-space") skulle suffixet tyst töja sista ledet ("dark
  // themed") — fraser matchas ordagrant (bugbot-fynd 2026-07-31).
  const isSingleWord = !/[\s-]/.test(keyword);
  const inflectionSuffix = isSingleWord && keyword.length >= 4 ? "\\p{L}{0,4}" : "";
  return new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${escaped}${inflectionSuffix}(?:[^\\p{L}\\p{N}]|$)`,
    "iu",
  );
}

function scoreVariant(
  variant: ScaffoldVariant,
  promptLower: string,
  styleKeywordsLower: string[],
  toneKeywordsLower: string[],
  promptDomain: DomainProfile,
  wordScoring = true,
): number {
  // Tidigare: `let score = variant.default ? 1 : 0;` — gav default-varianten
  // en poäng-fördel även när inga keywords matchade. Konsekvens: för prompts
  // utan tydliga keyword-träffar (t.ex. "graveyard punk museum") vann alltid
  // `corporate-grid` på sin default-flagga, vilket gav bristfällig stilmatch.
  // Nu låter vi keyword/embedding-resultatet bestämma ensamt; vid total
  // tie faller seed-hash-pickern (caller) tillbaka till första kandidaten.
  let score = 0;

  // H08: branschen räknas som en keywordträff. Hantverksorden bor i
  // config/domain-rules.json; utan det här fick "Snickare i Umeå" poäng 0 och
  // en slumpad variant, eftersom inget variant-keyword nämner hantverk.
  let keywordHits = variant.domainProfiles?.includes(promptDomain) ? 1 : 0;
  // Plan 2026-12-08 PR-7: the interpretation reserve reads no words from the
  // order. Structured style and tone (the brief's and Byggval's) still count.
  for (const keyword of variant.keywords) {
    const lower = keyword.toLowerCase();
    const wordBoundary = buildKeywordWordPattern(lower);
    if (wordScoring && wordBoundary.test(promptLower)) {
      keywordHits += 1;
      continue;
    }
    if (styleKeywordsLower.some((value) => value === lower || wordBoundary.test(value))) {
      keywordHits += 1;
      continue;
    }
    if (toneKeywordsLower.some((value) => value === lower || wordBoundary.test(value))) {
      keywordHits += 1;
    }
  }

  score += keywordHits * 3;
  if (keywordHits >= 2) score += keywordHits * 2;
  // Färglägesboosten läser prompt + strukturerade style/tone-keywords: Byggval
  // skickar "dark mode"/"light mode" via styleKeywordsHint i stället för
  // prompt-text, och brief-keywords kan bära samma signal.
  const colorSignalText = [...(wordScoring ? [promptLower] : []), ...styleKeywordsLower, ...toneKeywordsLower].join(" ");
  if (
    variant.colorMode === "dark" &&
    /\b(dark|mörk|noir|black|svart|terminal)\b/i.test(colorSignalText)
  ) {
    score += 2;
  }
  if (variant.colorMode === "light" && /\b(light|ljus|airy|clean|ren)\b/i.test(colorSignalText)) {
    score += 1;
  }

  return score;
}

/**
 * Keyword variant picker. Three entry points own "the" pick at different times
 * — not merged (sync vs async have different cost and callers):
 *
 * 1. Style pin — `resolveVariantForStyleChoice` (Byggval Stil). Wins on init
 *    in `finalize-prompts.ts` before any matcher. Sync, no embeddings.
 * 2. Sync pre-match / fallback — this function. Used by create-chat and
 *    delta-brief (~1ms hints for Deep Brief) and as `buildDynamicContext`
 *    fallback when no orchestrate-resolved variant is passed. Intentionally
 *    not async: embeddings would add ~500ms before Brief.
 * 3. Async codegen pick — `pickScaffoldVariantAsync` via
 *    `resolveScaffoldVariant` in finalize-prompts, after style pin and
 *    persisted/locked variant. Embeddings when available; else this function.
 *
 * Init carries the pre-match separately as `variantHintId`; the wrapper remains
 * useful for legacy callers while the receipt-returning sibling exposes why the
 * same deterministic pick won.
 */
export function pickScaffoldVariant(input: PickScaffoldVariantInput): ScaffoldVariant | null {
  return pickScaffoldVariantWithReceipt(input).variant;
}

/**
 * One positive command sentence, scoped to the already selected scaffold.
 * Exact id/label only; multiple cues, questions, prose, negation and unknown
 * identities do not pin anything. This is not a negative-veto policy: an
 * unrecognized directive leaves the existing keyword/embedding fallback alone.
 */
function explicitVariantFromPrompt(
  source: string,
  variants: readonly ScaffoldVariant[],
): ScaffoldVariant | null {
  const cues = [...source.matchAll(
    /(?<![\p{L}\p{N}_])(?:stilvariant(?:en)?|style\s+variant|variant(?:en)?)(?![\p{L}\p{N}_])\s*[:=]?\s*/giu,
  )];
  if (cues.length !== 1) return null;
  const cue = cues[0]!;
  const before = source.slice(0, cue.index);
  if ((before.match(/```|~~~/g)?.length ?? 0) % 2 !== 0) return null;
  // Newlines alone are whitespace inside a command, not sentence boundaries.
  // A preceding sentence must end before a new command line; dots inside
  // t.ex./e.g., ellipses or list numbers must not discard its context.
  const prefix = before.split(
    /[!?][ \t]*[\r\n]+|(?<![\p{L}\p{N}_.])\p{L}{2,}\.(?!\.)[ \t]*[\r\n]+/u,
  ).at(-1)!.trim();
  // Standalone "Variant: …" or an imperative. An unrestricted substring
  // search would pin quoted/descriptive/negated mentions as user commands.
  if (
    prefix &&
    !/^(?:(?:please|vänligen)\s+)?(?:använd|välj|use|choose|select)(?:\s+(?:den|the))?$/iu.test(prefix)
  ) return null;
  const rest = source.slice(cue.index! + cue[0].length);
  const end = rest.search(/[.!?;\r\n]/);
  if (end >= 0 && rest[end] === "?") return null;
  let identity = (end < 0 ? rest : rest.slice(0, end)).trim();
  for (const [open, close] of [
    ["\"", "\""], ["'", "'"], ["`", "`"], ["“", "”"], ["‘", "’"],
  ]) {
    if (identity.startsWith(open!) && identity.endsWith(close!)) {
      identity = identity.slice(1, -1).trim();
      break;
    }
  }
  return variantFromIdentity(identity, variants);
}

function variantFromIdentity(identity: string, variants: readonly ScaffoldVariant[]) {
  const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();
  const requested = normalize(identity);
  const matches = variants.filter((variant) =>
    normalize(variant.id) === requested || normalize(variant.label) === requested,
  );
  return matches.length === 1 ? matches[0]! : null;
}

export function resolveExplicitDesignVariant(source: string, scaffoldId: PickScaffoldVariantInput["scaffoldId"]) {
  return explicitVariantFromPrompt(source, getVariantsForScaffold(scaffoldId));
}

/** A visual change within the active scaffold can leave the rest of the site frozen. */
export function resolveFollowUpDesignChange(source: string, scaffoldId: PickScaffoldVariantInput["scaffoldId"]) {
  const variants = getVariantsForScaffold(scaffoldId);
  if (!variants.length) return null;
  const explicit = explicitVariantFromPrompt(source, variants);
  if (explicit) return { variant: explicit };

  const clauses = source.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, "")
    .split(/[.!;\r\n]+/u);
  const changes = clauses.flatMap<{ variant: ScaffoldVariant | null }>((clause) => {
    const command = clause.trim().replace(/^(?:please|vänligen)\s+/iu, "");
    if (/^(?:gör om|förnya|byt)\s+(?:hela\s+)?(?:sajtens|hemsidans|webbplatsens)\s+(?:uttryck|design|stil|utseende)\s+(?:till|med)\s+[^?]+$/iu.test(command)) {
      return [{ variant: null }];
    }
    const match = command.match(
      /^(?:byt(?:\s+(?:stil(?:variant)?|variant)(?:en)?)?|switch(?:\s+(?:the\s+)?(?:style\s+)?variant)?|change\s+(?:the\s+)?(?:style\s+)?variant)(?:\s+(?:från|from)\s+.+?)?\s+(?:till|to)\s+(.+)$/iu,
    );
    if (match) {
      const target = match[1]!.trim();
      if (/^(?:(?:en|a)\s+)?(?:annan|ny|different|new)\s+(?:stilvariant|variant|style variant)$/iu.test(target)) {
        return [{ variant: null }];
      }
      const identity = target.replace(/^(?:(?:stilvariant(?:en)?|style variant|variant(?:en)?)\s*[:=]?\s+)/iu, "")
        .replace(/^["'`“‘]|["'`”’]$/gu, "");
      const variant = variantFromIdentity(identity, variants);
      return variant ? [{ variant }] : [];
    }
    return /^(?:byt\s+(?:stil)?variant(?:en)?|switch\s+(?:style\s+)?variants?|change\s+(?:the\s+)?(?:style\s+)?variant)$/iu.test(command)
      ? [{ variant: null }]
      : [];
  });
  return changes.length === 1 ? changes[0]! : null;
}

export function shortlistDesignVariants(
  input: PickScaffoldVariantInput,
  excludeVariantId?: string | null,
): ScaffoldVariant[] {
  const prompt = input.prompt.toLowerCase();
  const style = [
    ...(input.styleKeywords ?? []).map((value) => value.toLowerCase()),
    ...(/(?<!\p{L})(?:redaktionell\p{L}*|tidskrift\p{L}*)(?!\p{L})/u.test(prompt)
      ? ["editorial", "magazine"]
      : []),
  ];
  const candidates = getVariantsForScaffold(input.scaffoldId)
    .filter((variant) => variant.id !== excludeVariantId);
  const first = pickScaffoldVariant({ ...input, styleKeywords: style });
  const tone = (input.toneKeywords ?? []).map((value) => value.toLowerCase());
  const domain = input.domainProfile ?? inferDomain(input.prompt);
  const ranked = candidates
    .map((variant) => ({ variant, score: scoreVariant(variant, prompt, style, tone, domain, input.wordScoring !== false) }))
    .sort((a, b) => b.score - a.score || a.variant.id.localeCompare(b.variant.id));
  // Give two alternatives even when jargon yields no signal. Rotate zero-score
  // candidates deterministically instead of always surfacing the first ids.
  const offset = ranked.length ? hashSeed(buildVariantSeedKey(input)) % ranked.length : 0;
  const positive = ranked.filter((candidate) => candidate.score > 0);
  const order = [...positive, ...ranked.slice(offset), ...ranked.slice(0, offset)];
  const distinct = new Map<string, ScaffoldVariant>();
  if (first && first.id !== excludeVariantId) distinct.set(first.id, first);
  for (const { variant } of order) distinct.set(variant.id, variant);
  return [...distinct.values()].slice(0, 3);
}

export function pickScaffoldVariantWithReceipt(input: PickScaffoldVariantInput): {
  variant: ScaffoldVariant | null;
  selection: VariantSelection;
} {
  const variants = getVariantsForScaffold(input.scaffoldId);
  if (variants.length === 0) {
    return { variant: null, selection: matcherReceipt("hash", null, null, null, input.hintId) };
  }

  const explicit = explicitVariantFromPrompt(input.rawPrompt ?? input.prompt, variants);
  if (explicit) {
    return { variant: explicit, selection: matcherReceipt("explicit", explicit, null, null, input.hintId) };
  }

  const promptLower = input.prompt.toLowerCase();
  const styleKeywordsLower = (input.styleKeywords ?? []).map((value) => value.toLowerCase());
  const toneKeywordsLower = (input.toneKeywords ?? []).map((value) => value.toLowerCase());
  const promptDomain = input.domainProfile ?? inferDomain(input.prompt);

  const ranked = variants
    .map((variant) => ({
      variant,
      score: scoreVariant(
        variant, promptLower, styleKeywordsLower, toneKeywordsLower, promptDomain, input.wordScoring !== false,
      ),
    }))
    .sort((a, b) => b.score - a.score || a.variant.id.localeCompare(b.variant.id));

  const topScore = ranked[0]?.score ?? 0;
  // Vid nollpoäng finns ingen rankning att bevara: `ranked` är då sorterad
  // enbart på variant-id, så `slice(0, 4)` gjorde bara de fyra första
  // varianterna i bokstavsordning nåbara. Under `landing-page` kunde t.ex.
  // hero-fullbleed-bg, nature-flow och warm-editorial ALDRIG väljas för
  // prompts utan keyword-träff (vanligt för svenska prompts — "skogen"
  // matchar inte "forest"). Rotera i stället över hela kandidatfältet;
  // seed-hashen håller valet deterministiskt per prompt/session.
  if (topScore <= 0) {
    const hash = hashSeed(buildVariantSeedKey(input));
    const variant = ranked[hash % ranked.length]?.variant ?? variants[0] ?? null;
    return {
      variant,
      selection: rankedMatcherReceipt("hash", variant, ranked, input.hintId),
    };
  }

  // Speglar embedding-vägens dominance-margin: när #1 leder klart över #2
  // vinner toppen rakt av. Seed-hash-rotation bara när poängfältet är jämnt.
  const positive = ranked.filter((entry) => entry.score > 0);
  const top = positive[0]!;
  if (positive.length === 1 || top.score - positive[1]!.score >= VARIANT_DOMINANT_MARGIN) {
    return {
      variant: top.variant,
      selection: rankedMatcherReceipt("keyword", top.variant, ranked, input.hintId),
    };
  }
  const tiedCandidates = positive
    .filter((entry) => top.score - entry.score < VARIANT_DOMINANT_MARGIN)
    .slice(0, 4);
  const hash = hashSeed(buildVariantSeedKey(input));
  const variant = tiedCandidates[hash % tiedCandidates.length]?.variant ?? top.variant;
  return {
    variant,
    selection: rankedMatcherReceipt("hash", variant, ranked, input.hintId),
  };
}

function rankedMatcherReceipt(
  source: VariantSelection["source"],
  variant: ScaffoldVariant | null,
  ranked: Array<{ variant: ScaffoldVariant; score: number; measured?: boolean }>,
  hintId?: string,
): VariantSelection {
  const selected = ranked.find((entry) => entry.variant.id === variant?.id);
  const runnerUp = ranked.find((entry) => entry.variant.id !== variant?.id);
  const hint = hintId ? ranked.find((entry) => entry.variant.id === hintId) : undefined;
  return {
    ...matcherReceipt(source, variant, selected?.score ?? null, runnerUp?.score ?? null, hintId),
    ...(runnerUp && runnerUp.measured !== false && { runnerUpId: runnerUp.variant.id }),
    ...(hint && hint.measured !== false && { hintScore: hint.score }),
  };
}

function matcherReceipt(
  source: VariantSelection["source"],
  variant: ScaffoldVariant | null,
  score: number | null,
  runnerUpScore: number | null,
  hintId?: string,
): VariantSelection {
  return {
    source,
    score,
    runnerUpScore,
    margin: score !== null && runnerUpScore !== null ? score - runnerUpScore : null,
    hintId: hintId ?? null,
    finalId: variant?.id ?? null,
    changedFromHint: Boolean(hintId && variant?.id !== hintId),
  };
}

// ─────────────────────────────────────────────────────────────────────────
// Embedding-driven variant matching (opt-in, used by orchestrate when
// FEATURES.useDossierPipeline is on so we already have an OpenAI client).
//
// Strategy: precomputed embeddings (Blob key embeddings/variant-embeddings.json,
// local cache under config/scaffold-variants/_index/) are process-cached.
// At runtime, embed the user prompt once via OpenAI,
// cosine-search vs all variants for the chosen scaffoldId, take top 3,
// then use the same deterministic seed-hash to vary across sessions.
//
// Falls back to `pickScaffoldVariant` (keyword) when embeddings file is
// missing or no API key.
// ─────────────────────────────────────────────────────────────────────────

interface VariantEmbedding {
  id: string;
  scaffoldId: string;
  /** Hash of the embedded text; absent on artifacts generated before H08. */
  textSha256?: string;
  embedding: number[];
}

interface VariantEmbeddingsFile {
  _meta: { model: string; dimensions: number; generated: string; count: number };
  embeddings: VariantEmbedding[];
}

async function loadVariantEmbeddings(): Promise<VariantEmbeddingsFile | null> {
  try {
    const data = (await loadEmbeddingsArtifact("variant")) as VariantEmbeddingsFile | null;
    if (!data || !Array.isArray(data.embeddings)) return null;
    return data;
  } catch {
    return null;
  }
}

/** Clear process cache after regenerate/promote. */
export function invalidateVariantEmbeddingsCache(): void {
  invalidateEmbeddingsArtifactCache("variant");
}

export interface PickScaffoldVariantAsyncOptions extends PickScaffoldVariantInput {
  /** Pre-embedded query vector (e.g. from dossier-select). When set, no API call. */
  queryVector?: number[];
  /** OpenAI API key. When set, embeds the prompt internally (extra API call). */
  embeddingApiKey?: string;
}

/**
 * Async variant pick — uses embedding-cosine when possible, falls back to
 * keyword `pickScaffoldVariant`. Safe to call when embeddings/API-key absent.
 */
export async function pickScaffoldVariantAsync(
  input: PickScaffoldVariantAsyncOptions,
): Promise<ScaffoldVariant | null> {
  return (await pickScaffoldVariantAsyncWithReceipt(input)).variant;
}

export async function pickScaffoldVariantAsyncWithReceipt(
  input: PickScaffoldVariantAsyncOptions,
): Promise<{ variant: ScaffoldVariant | null; selection: VariantSelection }> {
  const variants = getVariantsForScaffold(input.scaffoldId);
  if (variants.length === 0) return pickScaffoldVariantWithReceipt(input);

  const explicit = explicitVariantFromPrompt(input.rawPrompt ?? input.prompt, variants);
  if (explicit) {
    return { variant: explicit, selection: matcherReceipt("explicit", explicit, null, null, input.hintId) };
  }

  const embeddingsFile = await loadVariantEmbeddings();
  if (!embeddingsFile) return pickScaffoldVariantWithReceipt(input);

  // Get query vector
  let queryVec: number[] | null = input.queryVector ?? null;
  if (!queryVec) {
    const apiKey = (input.embeddingApiKey ?? process.env.OPENAI_API_KEY ?? "").trim();
    if (!apiKey) return pickScaffoldVariantWithReceipt(input);
    try {
      const { default: OpenAI } = await import("openai");
      const openai = new OpenAI({ apiKey });
      const text = [
        input.prompt,
        (input.styleKeywords ?? []).join(" "),
        (input.toneKeywords ?? []).join(" "),
      ]
        .filter(Boolean)
        .join("\n");
      const embeddingStartedAt = Date.now();
      const res = await openai.embeddings.create({
        model: embeddingsFile._meta.model,
        input: text,
        dimensions: embeddingsFile._meta.dimensions,
      });
      recordLlmUsage({
        phase: "embeddings",
        workload: "scaffold_variant_match",
        model: embeddingsFile._meta.model,
        usage: res.usage,
        durationMs: Date.now() - embeddingStartedAt,
      });
      queryVec = res.data[0]?.embedding ?? null;
    } catch {
      return pickScaffoldVariantWithReceipt(input);
    }
  }
  if (!queryVec) return pickScaffoldVariantWithReceipt(input);

  // Cosine vs each variant for this scaffold
  const variantVecsById = new Map(
    embeddingsFile.embeddings
      .filter((e) => e.scaffoldId === input.scaffoldId)
      .map((e) => [e.id, e.embedding]),
  );

  const ranked = variants
    .map((variant) => {
      const vec = variantVecsById.get(variant.id);
      const cos = vec ? cosineSimilarityOrNull(queryVec!, vec) : null;
      // Tidigare: `cos + (variant.default ? 0.05 : 0)` — när alla varianters
      // cosine låg nära varandra (vanligt vid prompts som inte träffar någon
      // variant tydligt) tippade +0.05 över till default-varianten. Nu får
      // semantik bestämma ensamt; det ger LLM/embedding större roll.
      return { variant, score: cos ?? 0, measured: cos !== null };
    })
    .sort((a, b) => b.score - a.score || a.variant.id.localeCompare(b.variant.id));

  // Fallback to keyword scoring whenever the embedding signal is too weak
  // to be informative. Three cases handled:
  //   1) No variant under this scaffold has an embedding → top score = 0.
  //   2) Top score sits below `VARIANT_EMBEDDING_MIN_SCORE` (noise floor).
  //   3) The pick we'd return is a variant whose own embedding is missing
  //      (cos = 0 by construction) — in that case the pick is effectively
  //      arbitrary, so let keyword scoring decide instead.
  const hasAnyEmbedding = ranked.some((entry) => entry.score > 0);
  if (!hasAnyEmbedding) {
    return pickScaffoldVariantWithReceipt(input);
  }
  if (!ranked[0] || ranked[0].score < VARIANT_EMBEDDING_MIN_SCORE) {
    return pickScaffoldVariantWithReceipt(input);
  }

  // Only consider candidates that actually cleared the floor; otherwise the
  // hash-modulo could land on a variant lacking embeddings entirely.
  const qualifying = ranked.filter((entry) => entry.score >= VARIANT_EMBEDDING_MIN_SCORE);
  if (qualifying.length === 0) {
    return pickScaffoldVariantWithReceipt(input);
  }

  // Rotera bara mellan toppvarianter som faktiskt är *nära varandra*.
  // Tidigare: `slice(0, 3)` och alltid hash-modulo over top-3 — gav
  // corporate-grid 0/20 i 2026-04-18 landing-audit trots att dess
  // embedding-cosine var högst för B2B/consulting-prompts (OMTAG fas 2·B / E7).
  // Nu: kräv att toppresultatet inte leder över #2 med mer än
  // `VARIANT_DOMINANT_MARGIN` för att rotationen ska slå in; annars vinner
  // toppen rakt av. Bevarar variation mellan sessioner när cosine-fältet är
  // jämnt men skyddar dominanta embedding-vinster.
  const top = qualifying[0]!;
  if (qualifying.length === 1 || top.score - qualifying[1]!.score >= VARIANT_DOMINANT_MARGIN) {
    return {
      variant: top.variant,
      selection: rankedMatcherReceipt("embedding", top.variant, ranked, input.hintId),
    };
  }
  const tiedCandidates = qualifying
    .filter((entry) => top.score - entry.score < VARIANT_DOMINANT_MARGIN)
    .slice(0, 3);
  const hash = hashSeed(buildVariantSeedKey(input));
  const variant = tiedCandidates[hash % tiedCandidates.length]?.variant ?? top.variant;
  return {
    variant,
    selection: rankedMatcherReceipt("hash", variant, ranked, input.hintId),
  };
}
