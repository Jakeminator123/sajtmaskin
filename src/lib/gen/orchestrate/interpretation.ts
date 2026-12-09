/**
 * Validator for the structured interpretation (plan
 * docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord §5.5).
 *
 * Code validates, it does not choose: every claim is checked on its own
 * (catalog id, provider sibling, verbatim quote, file evidence for
 * `modify`/`keep`, policy), so one ungrounded line drops that line instead of
 * the whole interpretation. `readCustomerIntentForPrompt` keeps its
 * all-or-nothing rule for today's path. In `shadow` this validator feeds the
 * diff; in `interpretation` (PR-4) its result is the capability decision in
 * `resolve-base.ts`.
 *
 * Pure: no I/O apart from the dossier registry and the committed policy.
 */
import { getInterpretationMode } from "@/lib/ai-models/load-manifest";
import {
  customerInterpretationSchema,
  isGroundedCustomerQuote,
  type CustomerDataMode,
  type CustomerTurn,
} from "@/lib/builder/customer-intent";
import { getCapabilityPolicy, isCustomerCapabilityId } from "@/lib/builder/customer-intent-capabilities";
import type { ContractInterpretation, ContractProviderChoice } from "../contract/pre-generation-contracts";
import { getDossierById } from "../dossiers";
import { resolveCustomerCapabilityId } from "./customer-intent";
import {
  logInterpretationShadowDiff,
  type InterpretationDiff,
  type InterpretationSource,
} from "./interpretation-shadow";

export const MAX_INTERPRETATION_SUGGESTIONS = 2;

/** Stands in for an id outside the catalog in `dropped`, so model strings never reach a log. */
const UNKNOWN_ID = "unknown";

export interface ValidatedInterpretation {
  source: InterpretationSource;
  /** New on the site this turn. */
  add: string[];
  /** Already on the site (file evidence) and changed this turn. */
  modify: string[];
  /** Already on the site and explicitly kept. */
  keep: string[];
  /** Grounded exclusions. */
  remove: string[];
  /** Ungrounded exclusions: never added this turn, but nothing present is removed. */
  vetoed: string[];
  /** Capability id → provider dossier id, only when the provider is a sibling under that id. */
  providers: Record<string, string>;
  /**
   * Provider dossiers the customer excluded by name ("byt från Clerk"). A
   * provider veto never removes the capability itself (F8); the selection
   * only skips that sibling.
   */
  vetoedProviders: string[];
  /** Suggestion cards; never selected without a click (D6). */
  suggestions: string[];
  turn: CustomerTurn | null;
  dataMode: CustomerDataMode | null;
  /** `<id>:<reason>` for every claim the validator did not accept. */
  dropped: string[];
}

export interface ValidateInterpretationInput {
  /** Raw model output (schema v2 or v1); `null` when the interpreter did not answer. */
  candidate: unknown;
  originalCustomerPrompt: string;
  source: InterpretationSource;
  /** Capabilities whose dossier files exist in the version being edited. */
  presentCapabilities?: Iterable<string>;
  /**
   * Byggval, Byggblock ids and suggestion cards (capability or dossier ids);
   * clicks win over the interpretation, a clicked sibling (`supabase-auth`)
   * also over the model's provider (§5.5, finding F2 on #2068).
   */
  clickedCapabilities?: Iterable<string>;
  /**
   * Capabilities another source proposes without the customer's words (a site
   * analysis, `auditCapabilities = interpretation`). They only ever become
   * suggestions, and only when the policy marks them suggestable (D6).
   */
  suggestedCapabilities?: Iterable<string>;
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

/** The provider dossier id when the claim names a sibling (`clerk-auth`) instead of the capability (`auth`). */
function namedProviderDossier(value: string, capability: string): string | null {
  const raw = value.trim().toLowerCase();
  return raw !== capability && getDossierById(raw)?.capability === capability ? raw : null;
}

/** What decides whether a build turn interprets the customer's words at all. */
export interface CustomerInterpretationTurn {
  technical?: boolean;
  preservePayload?: boolean;
  /** The client sent the customer's own order next to a rewritten prompt. */
  explicitOriginal?: boolean;
  /** First build after an approved plan, without a prior version. */
  planContinuation?: boolean;
  confirmedHeroOrder?: boolean;
  acceptedRegistryBlock?: boolean;
  registryReferenceInstructions?: boolean;
  siteAnalysis?: boolean;
}

/**
 * Turns that skip the customer interpretation on purpose. They are marked
 * `interpretationExempt` and keep today's capability path on `interpretation`:
 * the safe default (§5.6, D2) is for an interpretation that failed, not for
 * one that never runs (finding F1 on #2068).
 */
export function skipsCustomerInterpretation(turn: CustomerInterpretationTurn): boolean {
  return Boolean(
    turn.technical || turn.confirmedHeroOrder || turn.acceptedRegistryBlock ||
    turn.registryReferenceInstructions || turn.siteAnalysis ||
    (!turn.explicitOriginal && (turn.preservePayload || turn.planContinuation)),
  );
}

/** The ids the interpretation selects for this turn (dossiers to inject). */
export function selectedInterpretationIds(result: Pick<ValidatedInterpretation, "add" | "modify">): string[] {
  return sortedUnique([...result.add, ...result.modify]);
}

export function validateInterpretation(input: ValidateInterpretationInput): ValidatedInterpretation {
  const policy = getCapabilityPolicy().capabilities;
  const clicked: string[] = [];
  const clickedProviders = new Map<string, string>();
  for (const value of input.clickedCapabilities ?? []) {
    const id = resolveCustomerCapabilityId(value);
    if (!id) continue;
    clicked.push(id);
    const dossier = namedProviderDossier(value, id);
    if (dossier) clickedProviders.set(id, dossier);
  }
  const proposed = [...(input.suggestedCapabilities ?? [])]
    .flatMap((value) => resolveCustomerCapabilityId(value) ?? [])
    .filter((id) => policy[id]?.suggestable);
  const parsed = input.originalCustomerPrompt.trim()
    ? customerInterpretationSchema.safeParse(input.candidate)
    : null;
  if (!parsed?.success) {
    // §5.6 safe default: no interpretation selects nothing; only clicks count.
    const add = sortedUnique(clicked);
    return {
      source: "fallback",
      add,
      modify: [], keep: [], remove: [], vetoed: [],
      providers: Object.fromEntries([...clickedProviders].sort(([a], [b]) => a.localeCompare(b))),
      vetoedProviders: [],
      suggestions: sortedUnique(proposed).filter((id) => !add.includes(id)).slice(0, MAX_INTERPRETATION_SUGGESTIONS),
      turn: null, dataMode: null,
      dropped: input.candidate == null ? [] : ["*:unparsed"],
    };
  }

  const present = new Set([...(input.presentCapabilities ?? [])].flatMap((value) => resolveCustomerCapabilityId(value) ?? []));
  // S3: whole words and a minimum length, so a fragment never grounds a claim.
  const grounded = (evidence: string) => isGroundedCustomerQuote(evidence, input.originalCustomerPrompt);
  const interpretation = parsed.data;
  const dropped: string[] = [];
  const add = new Set<string>();
  const modify = new Set<string>();
  const keep = new Set<string>();
  const remove = new Set<string>();
  const vetoed = new Set<string>();
  const suggested = new Set<string>();
  const providers = new Map<string, string>();
  const vetoedProviders = new Set<string>();

  for (const claim of interpretation.excluded) {
    if (!claim.capability) continue;
    const id = resolveCustomerCapabilityId(claim.capability);
    if (!id) {
      // Never echo the model's string: it can carry customer text.
      dropped.push(`${UNKNOWN_ID}:unknown_id`);
    } else if (namedProviderDossier(claim.capability, id)) {
      // "Byt från Clerk till Supabase": the customer leaves a provider, not the
      // capability. Like any exclusion it needs the customer's own quote, or a
      // follow-up could swap the site's provider on the model's word (F3 on #2068).
      const dossier = namedProviderDossier(claim.capability, id)!;
      // The capability id, not the dossier id: the decision log keeps only
      // capability ids with a reason (`loggableInterpretationIds`).
      if (grounded(claim.evidence)) vetoedProviders.add(dossier);
      else dropped.push(`${id}:ungrounded_provider_veto`);
    } else if (grounded(claim.evidence)) {
      remove.add(id);
    } else {
      vetoed.add(id);
      dropped.push(`${id}:ungrounded_exclusion`);
    }
  }

  for (const claim of interpretation.requested) {
    if (!claim.capability) continue;
    const id = resolveCustomerCapabilityId(claim.capability);
    if (!id) {
      dropped.push(`${UNKNOWN_ID}:unknown_id`);
      continue;
    }
    // A claim may name the provider's dossier id as its capability (supabase-auth).
    const provider = claim.provider?.trim().toLowerCase() || namedProviderDossier(claim.capability, id);
    if (provider && getDossierById(provider)?.capability !== id) {
      dropped.push(`${id}:provider_mismatch`);
      continue;
    }
    if (!grounded(claim.evidence)) {
      if (policy[id]?.suggestable) suggested.add(id);
      dropped.push(`${id}:ungrounded`);
      continue;
    }
    // modify/keep need file evidence; otherwise the claim is an add with the same quote.
    const operation = claim.operation && claim.operation !== "add" && present.has(id) ? claim.operation : "add";
    (operation === "modify" ? modify : operation === "keep" ? keep : add).add(id);
    if (provider) providers.set(id, provider);
  }

  for (const suggestion of interpretation.suggestions ?? []) {
    const id = resolveCustomerCapabilityId(suggestion.capability);
    if (!id || !policy[id]?.suggestable) {
      dropped.push(`${id ?? UNKNOWN_ID}:${id ? "not_suggestable" : "unknown_id"}`);
      continue;
    }
    suggested.add(id);
  }
  for (const id of proposed) suggested.add(id);

  // Same conflict rules as today's resolver: an explicit no wins, and the 3D
  // and shop couplings follow (resolveCustomerIntentSignals).
  if (remove.has("ecommerce") && !add.has("payments") && !modify.has("payments")) remove.add("payments");
  if (remove.has("visual-3d")) remove.add("physics-3d");
  if (vetoed.has("visual-3d")) vetoed.add("physics-3d");
  for (const id of [...remove, ...vetoed]) {
    add.delete(id);
    modify.delete(id);
    keep.delete(id);
    providers.delete(id);
  }
  for (const [id, provider] of providers) {
    if (vetoedProviders.has(provider)) providers.delete(id);
  }
  // After the no's: an excluded physics-3d must not pull in visual-3d.
  if ((add.has("physics-3d") || modify.has("physics-3d")) && !remove.has("visual-3d") && !vetoed.has("visual-3d") &&
      !modify.has("visual-3d") && !keep.has("visual-3d")) {
    add.add("visual-3d");
  }

  for (const id of clicked) {
    remove.delete(id);
    vetoed.delete(id);
    if (!modify.has(id) && !keep.has(id)) add.add(id);
  }
  // A clicked sibling is the provider, whatever the model named or vetoed.
  for (const [id, dossier] of clickedProviders) {
    providers.set(id, dossier);
    vetoedProviders.delete(dossier);
  }

  const selected = new Set([...add, ...modify, ...keep]);
  const suggestions = [...suggested]
    .filter((id) => !selected.has(id) && !remove.has(id) && !vetoed.has(id) && !present.has(id))
    .slice(0, MAX_INTERPRETATION_SUGGESTIONS);
  // The schema carries no quote for dataMode, so `persisted` (a database
  // default in the contracts, PR-5) stands only with a selected database.
  const persistedWithoutDatabase = interpretation.dataMode === "persisted" && !selected.has("database");
  if (persistedWithoutDatabase) dropped.push("data-mode:ungrounded");

  return {
    source: input.source,
    add: sortedUnique(add),
    modify: sortedUnique(modify),
    keep: sortedUnique(keep),
    remove: sortedUnique(remove),
    vetoed: sortedUnique(vetoed),
    providers: Object.fromEntries([...providers].sort(([a], [b]) => a.localeCompare(b))),
    vetoedProviders: sortedUnique(vetoedProviders),
    suggestions,
    turn: interpretation.turn ?? null,
    dataMode: persistedWithoutDatabase ? null : interpretation.dataMode ?? null,
    dropped: sortedUnique(dropped),
  };
}

/** A provider dossier id as the contracts key it: capability plus the manifest's providerKey. */
function providerChoices(dossierIds: Iterable<string>): ContractProviderChoice[] {
  return [...dossierIds].flatMap((id) => {
    const dossier = getDossierById(id);
    return dossier ? (dossier.providers ?? []).map((providerKey) => ({ capability: dossier.capability, providerKey })) : [];
  });
}

/**
 * The decision's part in the provider contracts (`integrationContracts =
 * interpretation`, PR-5). `namedReferences` are the grounded reference names
 * of the same interpretation (Swish, Google Analytics, Prisma): providers the
 * catalog has no dossier for.
 */
export function contractInterpretationFromDecision(
  decision: ValidatedInterpretation,
  namedReferences: readonly string[] = [],
): ContractInterpretation {
  return {
    selected: sortedUnique([...decision.add, ...decision.modify, ...decision.keep]),
    removed: decision.remove,
    providers: providerChoices(Object.values(decision.providers)),
    vetoedProviders: providerChoices(decision.vetoedProviders),
    namedProviders: decision.source === "fallback" ? [] : [...namedReferences],
    dataMode: decision.dataMode,
  };
}

/** A catalog id, optionally with a validator reason: `booking`, `map-display:ungrounded`, `unknown:unknown_id`. */
const LOGGABLE_ENTRY = /^([a-z0-9]+(?:-[a-z0-9]+)*|\*)(?::([a-z_]+))?$/;
/** Validator fields that are not catalog ids but carry a reason (`data-mode:ungrounded`). */
const LOGGABLE_FIELD_IDS = new Set([UNKNOWN_ID, "*", "data-mode"]);

/**
 * Only catalog ids (and `unknown`/`*`/`data-mode` with a reason) may reach
 * the shadow log. The diff fields are free strings, so this is the one place
 * that keeps customer text out of `[interpretation] diff`, whatever the
 * callers pass.
 */
export function loggableInterpretationIds(values: Iterable<string>, { withReason = false } = {}): string[] {
  return [...values].filter((value) => {
    const match = LOGGABLE_ENTRY.exec(value);
    if (!match) return false;
    const [, id, reason] = match;
    if (withReason !== Boolean(reason)) return false;
    return LOGGABLE_FIELD_IDS.has(id!) ? withReason : isCustomerCapabilityId(id!);
  });
}

/**
 * `[interpretation] decision` for `interpretation` (plan §5.5): what decided
 * this turn, as catalog ids, dossier ids and validator reasons only.
 */
export function logInterpretationDecision(
  decision: ValidatedInterpretation,
  log: (message: string, payload: Record<string, unknown>) => void = console.info,
): void {
  const ids = (values: Iterable<string>) => loggableInterpretationIds(values);
  const dossiers = (values: Iterable<string>) => [...values].filter((id) => getDossierById(id) !== null);
  log("[interpretation] decision", {
    point: "capabilityDetection",
    source: decision.source,
    add: ids(decision.add),
    modify: ids(decision.modify),
    keep: ids(decision.keep),
    remove: ids(decision.remove),
    vetoed: ids(decision.vetoed),
    providers: dossiers(Object.values(decision.providers)),
    vetoedProviders: dossiers(decision.vetoedProviders),
    suggestions: ids(decision.suggestions),
    turn: decision.turn
      ? { kind: decision.turn.kind, forbidsChanges: decision.turn.forbidsChanges, addsUi: decision.turn.addsUi }
      : null,
    dataMode: decision.dataMode,
    dropped: loggableInterpretationIds(decision.dropped, { withReason: true }),
  });
}

/**
 * The shadow for `capabilityDetection` (PR-3): validate the interpretation and
 * log how it differs from today's selection. Today's path keeps deciding; a
 * failure here is logged by name and never reaches the build.
 */
export function logCapabilityInterpretationShadow(
  input: {
    candidate: { value: unknown; source: InterpretationSource } | null;
    originalCustomerPrompt: string;
    presentCapabilities: Iterable<string>;
    clickedCapabilities: Iterable<string>;
    /** Today's selection: interpretation ids plus keyword additions, or the keyword fallback. */
    keyword: Iterable<string>;
  },
  deps: Parameters<typeof logInterpretationShadowDiff>[1] = {},
): InterpretationDiff | null {
  if ((deps.mode ?? getInterpretationMode)("capabilityDetection") !== "shadow") return null;
  try {
    const validated = validateInterpretation({
      candidate: input.candidate?.value ?? null,
      originalCustomerPrompt: input.originalCustomerPrompt,
      source: input.candidate?.source ?? "fallback",
      presentCapabilities: input.presentCapabilities,
      clickedCapabilities: input.clickedCapabilities,
    });
    return logInterpretationShadowDiff({
      point: "capabilityDetection",
      source: validated.source,
      keyword: loggableInterpretationIds(input.keyword),
      interpretation: loggableInterpretationIds(selectedInterpretationIds(validated)),
      dropped: loggableInterpretationIds(validated.dropped, { withReason: true }),
    }, deps);
  } catch (error) {
    console.warn("[interpretation] shadow skipped:", error instanceof Error ? error.name : "unknown");
    return null;
  }
}
