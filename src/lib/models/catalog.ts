/**
 * Builder model catalog.
 *
 * This is the neutral source of truth for internal model tiers used across the
 * own engine, pricing, and validation.
 *
 * Default concrete model IDs per tier also live in `config/ai_models/manifest.json`
 * (loaded via `@/lib/ai-models/load-manifest`); env vars still override.
 */
import {
  getBuildProfileDefaultOwnEngineModel,
  getDefaultMaxTierOwnEngineModel,
  getQualityToOwnEngineModels,
} from "@/lib/ai-models/load-manifest";
import { getBuildProfileEnvKey } from "@/lib/gen/defaults";

/** Internal canonical IDs for the builder's own model profiles. */
export const CANONICAL_MODEL_IDS = [
  "premium",
  "pro",
  "max",
  "codex",
  "anthropic",
  "ultra",
  "ultra-opus",
  "super",
] as const;

export type CanonicalModelId = (typeof CANONICAL_MODEL_IDS)[number];

/**
 * Förvald nivå för ett NYTT bygge: Hög (ägarbeslut 2026-12-11, som tar tillbaka
 * Hög från 2026-12-06, H19, efter Mellan 2026-12-10) för alla kundingångar.
 * Byggaren sänker förvalet till den högsta nivå saldot räcker till när kunden
 * inte kan starta på Hög (`resolveNewBuildDefaultTier` i
 * `@/lib/credits/pricing`). Provbyggen som en agent eller ett skript startar
 * väljer Mellan själva; `npm run eval` läser inte förvalet.
 */
export const DEFAULT_MODEL_ID: CanonicalModelId = "premium";

/**
 * Reservnivå för en befintlig chatt eller version som saknar sparad nivå, eller
 * för ett nivåvärde som inte går att tolka. Mellan, som var förvalet när de
 * byggdes: en gammal chatt räknas och byggs aldrig tyst dyrare (H19). Hålls
 * skild från {@link DEFAULT_MODEL_ID}, så att ett ändrat förval för nya byggen
 * aldrig ändrar nivån för en gammal chatt.
 */
export const LEGACY_FALLBACK_MODEL_ID: CanonicalModelId = "max";

/**
 * Concrete model IDs for the own engine.
 *
 * GPT-6.2 Sol builds Låg/Mellan; GPT-6.2 Astra builds Hög and Extra hög · Astra;
 * Claude Opus 5.5 builds Extra hög · Opus; Claude Fable 5.2 builds Super. The GPT-5.6 family and older full-size IDs remain for persisted
 * chat/version rows and environment overrides.
 * GPT-5.3 Codex and GPT-4.1 are deprecated by OpenAI and alias to GPT-6.2 Sol
 * via {@link aliasRetiredModelId}.
 *
 * `claude-sonnet-4.6` is **retired** (2026-06-28): it is no longer a default
 * or selectable model and is never sent to a provider — any lingering reference
 * is routed to `claude-opus-4.8` via {@link aliasRetiredModelId}. The token is
 * kept here only so persisted/legacy strings still parse and round-trip.
 */
export const OWN_MODEL_IDS = [
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-6.1-terra",
  "gpt-6.1-sol",
  "gpt-6-astra",
  "gpt-6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.5",
  "gpt-5.4",
  "gpt-5.2",
  "claude-sonnet-4.6",
  "claude-fable-5.2",
  "claude-opus-5.5",
  "claude-opus-4.8",
  "claude-opus-4.6",
] as const;

export type OwnModelId = (typeof OWN_MODEL_IDS)[number];

/** Must match `buildProfiles.defaults.max` in config/ai_models/manifest.json */
export const DEFAULT_OWN_MODEL_ID = getDefaultMaxTierOwnEngineModel() as OwnModelId;

/**
 * Models shared by multiple Sol build profiles (see `buildProfiles.notes`): the
 * current and previously persisted Sol builds.
 */
const SHARED_BUILD_MODEL_IDS: ReadonlySet<string> = new Set(["gpt-6.2-sol", "gpt-6.1-sol", "gpt-5.6-sol"]);

/**
 * Old model IDs that may exist in persisted data (localStorage, DB rows,
 * URL params). These are compatibility aliases, not separate active models.
 */
const LEGACY_ALIAS: Record<string, CanonicalModelId> = {
  fast: "premium",
  "v0-max-fast": "premium",
  "v0-1.5-sm": "premium",
  "v0-max": "premium",
  "v0-1.5-md": "pro",
  "v0-mini": "pro",
  "v0-pro": "pro",
  "v0-1.5-lg": "max",
  "v0-gpt-5": "codex",
};

const LEGACY_MODEL_IDS = Object.keys(LEGACY_ALIAS) as (keyof typeof LEGACY_ALIAS)[];

/**
 * Retired concrete model ids that must never reach a provider call. Any persisted
 * row / env value / phase override that still names one is silently routed to its
 * live replacement at the resolution boundaries (own-engine + prompt-assist), so
 * nothing 400s and the retired model never actually executes.
 *
 * Sonnet 4.6 was retired 2026-06-28 → Opus 4.8 (see manifest `buildProfiles`).
 * Both the dot form (`claude-sonnet-4.6`) and the API/version-normalized dash
 * form (`claude-sonnet-4-6`, produced by `resolveAnthropicBriefModelId` before
 * `createDirectModel`) are mapped across all provider prefixes so no brief /
 * direct-model path can slip the retired id through.
 *
 * OpenAI lists GPT-5.3 Codex (and the never-valid `-max` id), GPT-4.1 and
 * GPT-4o mini as deprecated (2026-10-17); they route to GPT-6.2 Sol.
 */
const RETIRED_MODEL_ALIAS: Record<string, string> = {
  "gpt-6-astra": "gpt-6.2-astra",
  "openai/gpt-6-astra": "openai/gpt-6.2-astra",
  "gpt-6.1-astra": "gpt-6.2-astra",
  "openai/gpt-6.1-astra": "openai/gpt-6.2-astra",
  "gpt-6.1-sol": "gpt-6.2-sol",
  "openai/gpt-6.1-sol": "openai/gpt-6.2-sol",
  // Read saved Luna selections while routing subsequent text calls through Sol.
  "gpt-6-luna": "gpt-6.2-sol",
  "openai/gpt-6-luna": "openai/gpt-6.2-sol",
  "gpt-5.6-luna": "gpt-6.2-sol",
  "openai/gpt-5.6-luna": "openai/gpt-6.2-sol",
  "gpt-5.4-mini": "gpt-6.2-sol",
  "openai/gpt-5.4-mini": "openai/gpt-6.2-sol",
  "gpt-5.3-codex": "gpt-6.2-sol",
  "openai/gpt-5.3-codex": "openai/gpt-6.2-sol",
  "gpt-5.3-codex-max": "gpt-6.2-sol",
  "openai/gpt-5.3-codex-max": "openai/gpt-6.2-sol",
  "gpt-4.1": "gpt-6.2-sol",
  "openai/gpt-4.1": "openai/gpt-6.2-sol",
  "gpt-4o-mini": "gpt-6.2-sol",
  "openai/gpt-4o-mini": "openai/gpt-6.2-sol",
  "claude-sonnet-4.6": "claude-opus-4.8",
  "claude-sonnet-4-6": "claude-opus-4-8",
  "anthropic/claude-sonnet-4.6": "anthropic/claude-opus-4.8",
  "anthropic/claude-sonnet-4-6": "anthropic/claude-opus-4-8",
  "anthropic-direct/claude-sonnet-4.6": "anthropic-direct/claude-opus-4-8",
  "anthropic-direct/claude-sonnet-4-6": "anthropic-direct/claude-opus-4-8",
};

/**
 * Map a retired model id to its live replacement; pass every other value through
 * unchanged (trimmed). Returns "" for null/undefined so callers can short-circuit.
 */
export function aliasRetiredModelId(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  return RETIRED_MODEL_ALIAS[trimmed] ?? trimmed;
}

/** Concrete model ID used by the own engine, its phase routing and token budgets. */
export function resolveOwnEngineModelId(value: string | null | undefined): string {
  return aliasRetiredModelId(value).replace(/^openai\//, "");
}

/** Union of every model ID accepted as input (canonical + legacy). */
export const ACCEPTED_MODEL_IDS = [...CANONICAL_MODEL_IDS, ...LEGACY_MODEL_IDS] as const;

const CANONICAL_SET = new Set<string>(CANONICAL_MODEL_IDS);

export function isCanonicalModelId(value: string): value is CanonicalModelId {
  return CANONICAL_SET.has(value);
}

/** Resolve any accepted model ID to its canonical form. */
export function canonicalizeModelId(value: string | null | undefined): CanonicalModelId | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (isCanonicalModelId(trimmed)) return trimmed;
  if (trimmed in LEGACY_ALIAS) return LEGACY_ALIAS[trimmed];
  return null;
}

/**
 * Tiers the model-id heuristic may return. Extra hög · Opus and Super always
 * carry their tier in the chat snapshot, so a tier-less Claude row stays on the
 * cheaper hidden Anthropic tier and an old chat never silently gets dearer (H19).
 */
const MODEL_HEURISTIC_TIERS = CANONICAL_MODEL_IDS.filter(
  (tier) => tier !== "super" && tier !== "ultra-opus",
);

/** Best-effort reverse lookup from resolved own-engine model id back to canonical tier. */
export function ownModelIdToCanonicalModelId(
  value: string | null | undefined,
): CanonicalModelId | null {
  const persistedTier = canonicalizeModelId(value);
  if (persistedTier) return persistedTier;

  const storedModel = value?.trim() ?? "";
  const trimmed = resolveOwnEngineModelId(storedModel);
  if (!trimmed) return null;
  // Older rows stored only a provider model. Astra historically meant Ultra;
  // current Hög/Extra hög rows carry their explicit tier in the snapshot.
  if (trimmed === "gpt-6.2-astra") return "ultra";
  if (SHARED_BUILD_MODEL_IDS.has(trimmed)) return "max";

  for (const candidate of MODEL_HEURISTIC_TIERS) {
    if (canonicalModelIdToOwnModelId(candidate) === trimmed) {
      return candidate;
    }
  }

  // Fall back to canonical manifest defaults when live env overrides have
  // changed since the chat was persisted.
  for (const candidate of MODEL_HEURISTIC_TIERS) {
    if (resolveOwnEngineModelId(getBuildProfileDefaultOwnEngineModel(candidate)) === trimmed) {
      return candidate;
    }
  }
  // Older Claude rows (e.g. Opus 4.8) stay on the hidden Anthropic tier after
  // its default moved to Opus 5.5.
  if (trimmed.startsWith("claude-")) return "anthropic";
  return null;
}

/**
 * Resolve the tier a persisted chat was built with. `chat.model` is the shared
 * Sol or Astra ID for multiple profiles, so prefer the `modelTier` stored on
 * creation and confirmed when the generation completes. Only
 * fall back to the model-id heuristic for chats predating that snapshot.
 */
export function resolveChatModelTier(
  chat:
    | { model?: string | null; orchestration_snapshot?: unknown }
    | null
    | undefined,
): CanonicalModelId | null {
  if (!chat) return null;
  const snapshot = chat.orchestration_snapshot;
  if (snapshot && typeof snapshot === "object") {
    const tier = (snapshot as Record<string, unknown>).modelTier;
    if (typeof tier === "string") {
      const canonical = canonicalizeModelId(tier);
      if (canonical) return canonical;
    }
  }
  return ownModelIdToCanonicalModelId(chat.model ?? null);
}

/**
 * User-facing labels for the builder profiles.
 *
 * Tier ladder (2026-09-02): `pro` = Låg, `max` = Mellan, `premium` = Hög;
 * `ultra` = Extra hög (2026-10-18). 2026-12-08: Extra hög har två val,
 * `ultra-opus` (Claude Opus 5.5 xhigh) och `ultra` (GPT-6.2 Astra, nu xhigh i
 * stället för max), och `super` = Super (Claude Fable 5.2 high) är nytt toppsteg.
 * The internal ids are kept for persisted
 * chats/URL params; only the labels and the manifest routing changed. `codex`
 * is a hidden compatibility tier.
 */
export const MODEL_LABELS: Record<CanonicalModelId, string> = {
  premium: "Hög",
  pro: "Låg",
  max: "Mellan",
  codex: "Kod Max",
  anthropic: "Anthropic",
  ultra: "Extra hög · Astra",
  "ultra-opus": "Extra hög · Opus",
  super: "Super",
};

/**
 * Tiers the builder UI offers, in ladder order (cheapest/fastest first). Extra
 * hög has two choices on the same step: Opus just below Astra.
 * `codex` and `anthropic` are intentionally absent: persisted selections still
 * resolve and build with their own routing, but they are not a user choice.
 */
export const SELECTABLE_MODEL_IDS = [
  "pro",
  "max",
  "premium",
  "ultra-opus",
  "ultra",
  "super",
] as const satisfies readonly CanonicalModelId[];

export type SelectableModelId = (typeof SELECTABLE_MODEL_IDS)[number];

export function isSelectableModelId(value: string): value is SelectableModelId {
  return (SELECTABLE_MODEL_IDS as readonly string[]).includes(value);
}

/**
 * Reglagets steg: en punkt per nivå. Extra hög är ett steg med två val
 * (Opus 5.5 och Astra); förvalt på steget är Astra, som alltid finns.
 */
export type ModelTierLevel = {
  label: string;
  tiers: readonly [SelectableModelId, ...SelectableModelId[]];
  defaultTier: SelectableModelId;
};

export const MODEL_TIER_LEVELS: readonly ModelTierLevel[] = [
  { label: "Låg", tiers: ["pro"], defaultTier: "pro" },
  { label: "Mellan", tiers: ["max"], defaultTier: "max" },
  { label: "Hög", tiers: ["premium"], defaultTier: "premium" },
  { label: "Extra hög", tiers: ["ultra-opus", "ultra"], defaultTier: "ultra" },
  { label: "Super", tiers: ["super"], defaultTier: "super" },
];

/** Kort namn på valet inom ett delat steg (Extra hög). */
export const MODEL_TIER_VARIANT_LABELS: Partial<Record<CanonicalModelId, string>> = {
  "ultra-opus": "Opus",
  ultra: "Astra",
};

/** Short helper text per tier for the builder slider / pricing table. */
export const MODEL_TIER_DESCRIPTIONS: Record<CanonicalModelId, string> = {
  pro: "GPT-6.2 Sol med högt resonemang.",
  max: "GPT-6.2 Sol med extra högt resonemang.",
  premium: "GPT-6.2 Astra med extra högt resonemang för planering och kod.",
  codex: "Dold kompatibilitetsprofil (samma som Mellan).",
  anthropic: "Claude Opus 5.5 i alla faser.",
  ultra: "GPT-6.2 Astra med extra högt resonemang för planering och kod. Astra granskar och reparerar med högt resonemang.",
  "ultra-opus": "Claude Opus 5.5 med extra högt resonemang för planering och kod. Opus granskar och reparerar med högt resonemang.",
  super: "Claude Fable 5.2 med högt resonemang i planering, kod, granskning och reparation.",
};

export const BUILD_PROFILE_IDS: Record<
  CanonicalModelId,
  "premium" | "pro" | "max" | "codex" | "anthropic" | "ultra" | "ultra-opus" | "super"
> = {
  premium: "premium",
  pro: "pro",
  max: "max",
  codex: "codex",
  anthropic: "anthropic",
  ultra: "ultra",
  "ultra-opus": "ultra-opus",
  super: "super",
};

export type BuildProfileId = (typeof BUILD_PROFILE_IDS)[CanonicalModelId];

export function getBuildProfileId(modelId: CanonicalModelId): BuildProfileId {
  return BUILD_PROFILE_IDS[modelId];
}

export type QualityLevel = "light" | "standard" | "pro" | "premium" | "max";

export const QUALITY_TO_MODEL: Record<QualityLevel, CanonicalModelId> = {
  light: "pro",
  standard: "pro",
  pro: "pro",
  premium: "premium",
  max: "codex",
};

/** Maps quality level to own-engine model ID (defaults from ai_models manifest). */
export const QUALITY_TO_OPENAI_MODEL = getQualityToOwnEngineModels() as Record<
  QualityLevel,
  OwnModelId
>;

/** Maps the canonical builder profile to an own-engine model ID. */
export function canonicalModelIdToOwnModelId(modelId: CanonicalModelId): OwnModelId {
  const tierMap: Record<CanonicalModelId, string> = {
    premium:
      process.env[getBuildProfileEnvKey("premium")]?.trim() ||
      getBuildProfileDefaultOwnEngineModel("premium"),
    pro:
      process.env[getBuildProfileEnvKey("pro")]?.trim() ||
      getBuildProfileDefaultOwnEngineModel("pro"),
    max:
      process.env[getBuildProfileEnvKey("max")]?.trim() ||
      getBuildProfileDefaultOwnEngineModel("max"),
    codex:
      process.env[getBuildProfileEnvKey("codex")]?.trim() ||
      getBuildProfileDefaultOwnEngineModel("codex"),
    anthropic:
      process.env[getBuildProfileEnvKey("anthropic")]?.trim() ||
      getBuildProfileDefaultOwnEngineModel("anthropic"),
    ultra:
      process.env[getBuildProfileEnvKey("ultra")]?.trim() ||
      getBuildProfileDefaultOwnEngineModel("ultra"),
    "ultra-opus":
      process.env[getBuildProfileEnvKey("ultra-opus")]?.trim() ||
      getBuildProfileDefaultOwnEngineModel("ultra-opus"),
    super:
      process.env[getBuildProfileEnvKey("super")]?.trim() ||
      getBuildProfileDefaultOwnEngineModel("super"),
  };
  const raw = tierMap[modelId] ?? getBuildProfileDefaultOwnEngineModel("pro");
  return resolveOwnEngineModelId(raw) as OwnModelId;
}
