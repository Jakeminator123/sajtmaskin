/**
 * Startmall och variant ur tolkningen (plan docs/plans/active/
 * 2026-12-08-tolkning-i-stallet-for-ord §5.3 `starter`, PR-7, beslut D8).
 *
 * The first-build brief chooses `starter.scaffoldId` and `starter.variantId`
 * from the catalog rendered here. Code validates the choice (the id exists,
 * the scaffold is offered in Auto, the variant belongs to the scaffold) and
 * never reads the customer's words. Points: `scaffoldSelection` and
 * `variantSelection` in `config/ai_models/manifest.json` `matching`.
 *
 * - `keyword` (the manifest default, spelled `embedding` for these points):
 *   the brief is not asked for a starter; today's matchers decide.
 * - `shadow`: the brief is asked; today's matchers still decide and the id
 *   difference is logged as `[interpretation] diff`.
 * - `interpretation`: a valid starter decides. Without one the reserve reads
 *   no words: embeddings for the scaffold (intent baseline when they are
 *   missing) and the embedding picker without keyword scoring for the variant.
 */
import { z } from "zod";
import { getInterpretationMode, type InterpretationMode } from "@/lib/ai-models/load-manifest";
import type { BuildIntent } from "@/lib/builder/build-intent";
import { getVariantById, getVariantsForScaffold } from "../scaffold-variants/registry";
import type { ScaffoldVariant } from "../scaffold-variants/types";
import { logInterpretationShadowDiff, type InterpretationDiff } from "../orchestrate/interpretation-shadow";
import type { ScaffoldSelectionMeta } from "./matcher";
import { getAllScaffolds, getScaffoldById } from "./registry";
import { SCAFFOLD_OFF_BASELINE_ID, type ScaffoldManifest } from "./types";

/** Bump when the catalog wording or schema changes, so cached briefs are not reused. */
export const BRIEF_STARTER_VERSION = "v2";

/** Stands in for a model string outside the catalog, so it never reaches a log. */
const UNKNOWN_ID = "unknown";

type StarterPoint = "scaffoldSelection" | "variantSelection";
type StarterModeReader = (point: StarterPoint) => InterpretationMode;

/** Scaffolds Auto may select. The off baseline is reachable only through Scaffold: Av. */
export function starterScaffolds(): ScaffoldManifest[] {
  return getAllScaffolds().filter((scaffold) => scaffold.id !== SCAFFOLD_OFF_BASELINE_ID);
}

/**
 * Provider contract: the brief fills it after its other fields (§5.3 field
 * order). Ids are plain strings, not an enum: providers without strict mode
 * (the Anthropic brief) would fail the whole brief on one invented id, and
 * `readBriefStarter` validates against the registries anyway.
 */
export function briefStarterSchema() {
  return z.object({
    scaffoldId: z.string().trim().max(64)
      .describe("Starter template id from the STARTER CATALOG"),
    variantId: z.string().trim().max(64).nullable()
      .describe("Variant id listed under the chosen starter, or null"),
    reason: z.string().trim().max(200)
      .describe("One short sentence in the customer's language: why this starter and variant fit the order"),
  });
}

/** Whether a first-build brief should carry `starter`. Clicks and Scaffold: Av never ask for it. */
export function isBriefStarterRequested(deps: { mode?: StarterModeReader } = {}): boolean {
  const mode = deps.mode ?? getInterpretationMode;
  return mode("scaffoldSelection") !== "keyword" || mode("variantSelection") !== "keyword";
}

/**
 * The one rule for asking a first-build brief for `starter`: Scaffold: Auto
 * (no scaffold click, not `off`/`manual`), a website or app, and a starter
 * point off today's path. Create-chat, the campaign first build and
 * `/api/ai/brief` all call it.
 */
export function shouldRequestBriefStarter(
  input: { scaffoldMode?: string | null; scaffoldId?: string | null; buildIntent?: string | null },
  deps: { mode?: StarterModeReader } = {},
): boolean {
  if (input.scaffoldMode === "off" || input.scaffoldMode === "manual") return false;
  if (input.scaffoldId || input.buildIntent === "template") return false;
  return isBriefStarterRequested(deps);
}

/**
 * In `interpretation` the brief chooses the variant from the full catalog, so
 * the keyword-ranked design shortlist is not offered to it.
 */
export function offersKeywordVariantShortlist(deps: { mode?: (point: "variantSelection") => InterpretationMode } = {}): boolean {
  return (deps.mode ?? getInterpretationMode)("variantSelection") !== "interpretation";
}

/**
 * Where a requested starter comes from. An interpreted point may let the
 * starter shape the brief (only an interpreted variant pulls
 * `visualDirection` toward it), so `starter` is a field of the brief call.
 * With no point interpreted (shadow only) the brief must stay exactly today's
 * brief, or the diff would report agreement the matchers did not reach on
 * their own: the starter then comes from a separate call that sees the same
 * order, and the brief call keeps today's prompt and schema.
 */
export function briefStarterPlacement(deps: { mode?: StarterModeReader } = {}): "brief" | "separate" {
  const mode = deps.mode ?? getInterpretationMode;
  return mode("scaffoldSelection") === "interpretation" || mode("variantSelection") === "interpretation"
    ? "brief"
    : "separate";
}

/** Cache identity for a starter brief: placement and catalog wording follow the modes. */
export function briefStarterCacheKey(deps: { mode?: StarterModeReader } = {}): string {
  const mode = deps.mode ?? getInterpretationMode;
  const shape = briefStarterPlacement({ mode }) === "separate"
    ? "separate"
    : mode("variantSelection") === "interpretation" ? "variant" : "scaffold";
  return `${BRIEF_STARTER_VERSION}:${shape}`;
}

function oneLine(value: string | undefined, max: number): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function buildIntentsLabel(scaffold: ScaffoldManifest): string {
  return scaffold.allowedBuildIntents.filter((intent) => intent !== "template").join("/") || "website";
}

/**
 * System-prompt block for the starter: rules plus one line per scaffold and
 * variant. Rendered from the registries, so a new scaffold or variant reaches
 * the brief without a parallel list. `standalone` is the separate shadow
 * call, which has no other fields to fill or keep coherent.
 */
export function formatStarterCatalogForBrief(
  deps: { mode?: StarterModeReader; standalone?: boolean } = {},
): string {
  const mode = deps.mode ?? getInterpretationMode;
  const variantDecides = !deps.standalone && mode("variantSelection") === "interpretation";
  const subject = deps.standalone ? "the order and planning context" : "the brief";
  const lines = [
    deps.standalone
      ? "STARTER (fill `starter` only, from the order and planning context below):"
      : "STARTER (fill `starter` last, after every other field):",
    "- Choose `starter.scaffoldId` from the STARTER CATALOG by what the site must do for its visitors: its structure, pages and primary task. A subject, product or industry mentioned in the order does not decide the starter on its own; a bakery that takes no online orders is not a store.",
    "- An explicit Byggval choice in the planning context (build type Hemsida/App, scaffold, variant or style) binds you: pick a starter that allows that build type and keep a pinned scaffold or variant.",
    `- Choose \`starter.variantId\` from the variants listed under the chosen starter, matching ${subject}'s audience, tone, palette and visual direction. Use null when none fits better than the others.`,
    ...(variantDecides
      ? ["- Keep `visualDirection` coherent with the chosen variant unless the customer specified colors, fonts or style."]
      : []),
    "- `starter.reason`: one short sentence in the customer's language.",
    "",
    "STARTER CATALOG (id: label, build types, purpose; variants as id · label (color mode): signature):",
  ];
  for (const scaffold of starterScaffolds()) {
    lines.push(`- ${scaffold.id}: ${scaffold.label} (${buildIntentsLabel(scaffold)}). ${oneLine(scaffold.description, 180)}`);
    for (const variant of getVariantsForScaffold(scaffold.id)) {
      lines.push(`  - ${variant.id} · ${variant.label} (${variant.colorMode}): ${oneLine(variant.signatureMotif, 110)}`);
    }
  }
  return lines.join("\n");
}

export interface BriefStarterChoice {
  scaffold: ScaffoldManifest | null;
  variant: ScaffoldVariant | null;
  /** `<id>:<reason>` for every part the validator did not accept; ids only. */
  dropped: string[];
}

/**
 * Validate the brief's `starter`. Pure: catalog lookups only. A scaffold the
 * build intent does not allow is dropped (the Byggval choice is a click and
 * wins); a variant outside the chosen scaffold is dropped on its own.
 */
export function readBriefStarter(
  brief: Record<string, unknown> | null | undefined,
  options: { buildIntent?: BuildIntent | null } = {},
): BriefStarterChoice {
  const raw = brief?.starter;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { scaffold: null, variant: null, dropped: raw == null ? [] : ["*:unparsed"] };
  }
  const { scaffoldId, variantId } = raw as { scaffoldId?: unknown; variantId?: unknown };
  const dropped: string[] = [];
  const candidate = typeof scaffoldId === "string" ? getScaffoldById(scaffoldId.trim()) : null;
  let scaffold: ScaffoldManifest | null = null;
  if (!candidate || candidate.id === SCAFFOLD_OFF_BASELINE_ID) {
    dropped.push(`${UNKNOWN_ID}:unknown_scaffold`);
  } else if (
    (options.buildIntent === "website" || options.buildIntent === "app") &&
    !candidate.allowedBuildIntents.includes(options.buildIntent)
  ) {
    dropped.push(`${candidate.id}:intent_mismatch`);
  } else {
    scaffold = candidate;
  }
  let variant: ScaffoldVariant | null = null;
  if (typeof variantId === "string" && variantId.trim()) {
    variant = scaffold ? getVariantById(scaffold.id, variantId.trim()) : null;
    if (!variant) {
      const known = getVariantsForScaffold(candidate?.id).some(({ id }) => id === variantId.trim());
      dropped.push(`${known ? variantId.trim() : UNKNOWN_ID}:${scaffold ? "variant_not_in_scaffold" : "no_scaffold"}`);
    }
  }
  return { scaffold, variant, dropped };
}

export interface StarterPlan {
  /** `keyword` also when the turn is not a first build: the starter is not read. */
  mode: InterpretationMode;
  choice: BriefStarterChoice;
  /** The brief carried a `starter` object at all (source `brief` vs `fallback`). */
  briefHasStarter: boolean;
}

const NO_STARTER: BriefStarterChoice = { scaffold: null, variant: null, dropped: [] };

/**
 * Read the starter for one point. Only a first build in Scaffold: Auto asks
 * the brief for one, so follow-ups and clicks keep `keyword` here.
 * `firstBuild` must therefore be true only for a first build in Scaffold: Auto.
 */
export function planStarter(
  point: "scaffoldSelection" | "variantSelection",
  input: { brief: Record<string, unknown> | null | undefined; buildIntent?: BuildIntent | null; firstBuild: boolean },
  deps: { mode?: StarterModeReader } = {},
): StarterPlan {
  const mode = input.firstBuild ? (deps.mode ?? getInterpretationMode)(point) : "keyword";
  if (mode === "keyword") return { mode, choice: NO_STARTER, briefHasStarter: false };
  return {
    mode,
    choice: readBriefStarter(input.brief, { buildIntent: input.buildIntent }),
    briefHasStarter: input.brief?.starter != null,
  };
}

/** Selection receipt for a scaffold the brief's starter chose. */
export function starterSelectionMeta(scaffold: ScaffoldManifest): ScaffoldSelectionMeta {
  return {
    selectedScaffold: scaffold.id,
    selectionMethod: "interpretation",
    selectionConfidence: "high",
    topCandidates: [{ id: scaffold.id, score: 1, source: "keyword" }],
    keywordScores: {},
    embeddingAvailable: false,
    embeddingFailed: false,
    embeddingTopResult: null,
    semanticUnavailableReason: null,
    embeddingOverrideReason: null,
    briefContextApplied: true,
  };
}

/** `variant` from the brief, only when it belongs to the scaffold the build actually uses. */
export function starterVariantForScaffold(
  choice: BriefStarterChoice,
  scaffoldId: string | null | undefined,
): ScaffoldVariant | null {
  return choice.variant && choice.variant.scaffoldId === scaffoldId ? choice.variant : null;
}

/**
 * Shadow log for one starter point. Ids come from the registries only (the
 * caller passes validated manifests), so no customer text reaches the log.
 */
export function logStarterShadow(
  input: {
    point: "scaffoldSelection" | "variantSelection";
    today: string | null | undefined;
    interpretation: string | null | undefined;
    briefHasStarter: boolean;
    dropped: string[];
  },
  deps: Parameters<typeof logInterpretationShadowDiff>[1] = {},
): InterpretationDiff | null {
  try {
    return logInterpretationShadowDiff({
      point: input.point,
      source: input.briefHasStarter ? "brief" : "fallback",
      keyword: input.today ? [input.today] : [],
      interpretation: input.interpretation ? [input.interpretation] : [],
      dropped: input.dropped,
    }, deps);
  } catch (error) {
    console.warn("[interpretation] starter shadow skipped:", error instanceof Error ? error.name : "unknown");
    return null;
  }
}
