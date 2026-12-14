/**
 * One state per building block, for the list before and after the first build
 * (Leverans 3, PR J). Pure and client-safe: the callers bring the evidence,
 * this module only combines it.
 *
 * - Before the build the live choices are the Byggval store
 *   (`InitBuildChoices`), the catalog is `GET /api/dossiers/catalog` and the
 *   suggestions come from `GET /api/builder/init-catalog` (the scaffold's and
 *   variant's optional dossiers, no model call).
 * - After the build the version decides: the wired overview
 *   (`GET /api/engine/chats/[chatId]/dossiers`) says what is selected, whether
 *   its code is in the version and whether it is configured.
 *
 * Nothing here guesses. «Mounted» is true only for ids the caller has a
 * rendered receipt for (L4); without one the row stops at «code added».
 */
import type { DossierCatalogEntry } from "@/lib/builder/dossier-catalog";
import type { DossierOverviewEntry } from "@/lib/builder/dossier-overview";
import { normalizeInitDossierExclusions, type InitBuildChoices } from "@/lib/builder/init-build-choices";

/** The single state a row shows, most advanced first. */
export type ChoiceDisplayState =
  | "configured"
  | "mounted"
  | "code-added"
  | "planned"
  | "selected"
  | "excluded"
  | "deferred"
  | "suggested"
  | "available";

export interface ChoiceState {
  id: string;
  capability: string;
  /** In the catalog, so the customer can find and pick it. */
  available: boolean;
  /** Deterministic suggestion for the chosen site type and variant; never a choice. */
  suggested: boolean;
  selected: boolean;
  /** Actively deselected by the customer. A selection always wins over an exclusion. */
  excluded: boolean;
  /** The selected block the homepage's main call to action points to. */
  primary: boolean;
  /** Needs a provider account: the real integration lands in «Bygg integrationer». */
  requiresAccount: boolean;
  /** Waits until later: needs an account, is muted in Design, or the caller's capacity deferred it. */
  deferred: boolean;
  /** Integration code is in the version (`self-contained`, `built-demo`, `built-live`). After the build only. */
  codeAdded: boolean;
  /** Rendered receipt from the caller (L4). After the build only. */
  mounted: boolean;
  /** A block with keys has its real values stored or is live. After the build only. */
  configured: boolean;
  /** Other blocks for the same capability, for a radio group. */
  alternatives: string[];
  display: ChoiceDisplayState;
}

type CatalogEntry = Pick<DossierCatalogEntry, "id" | "capability" | "requiresF3" | "deferredInDesign">;
type OverviewEntry = Pick<DossierOverviewEntry, "id" | "capability" | "requiresF3" | "status" | "configured" | "envVars">;

interface SharedInput {
  catalog: readonly CatalogEntry[];
  suggestedDossierIds?: readonly string[];
  /** Ids the caller's capacity check deferred (L2 `deferred`), passed as plain ids. */
  deferredDossierIds?: readonly string[];
}

export type ResolveChoiceStatesInput =
  | (SharedInput & {
      phase: "before-build";
      choices: Pick<InitBuildChoices, "dossierIds" | "excludedDossierIds" | "primaryDossierId">;
    })
  | (SharedInput & {
      phase: "after-build";
      overview: readonly OverviewEntry[];
      /** Exclusions recorded with the version's order, if the caller has them. */
      excludedDossierIds?: readonly string[];
      primaryDossierId?: string;
      /** Ids with a rendered receipt (L4 `sketch_part`); empty until one exists. */
      mountedDossierIds?: readonly string[];
    });

const CODE_ADDED_STATUSES = new Set<DossierOverviewEntry["status"]>(["self-contained", "built-demo", "built-live"]);

function displayState(
  state: Omit<ChoiceState, "display" | "alternatives" | "id" | "capability">,
  wiredStatus: DossierOverviewEntry["status"] | undefined,
): ChoiceDisplayState {
  if (state.configured) return "configured";
  if (state.mounted) return "mounted";
  if (state.codeAdded) return "code-added";
  // Selected, but the integration code is not in the version (yet).
  const planned = state.deferred || wiredStatus === "planned" || wiredStatus === "blocked-build";
  if (state.selected) return planned ? "planned" : "selected";
  if (state.excluded) return "excluded";
  if (state.deferred) return "deferred";
  if (state.suggested) return "suggested";
  return "available";
}

/**
 * The state of every block in the catalog plus any selected block the catalog
 * no longer lists (it stays visible, marked `available: false`). Order: the
 * catalog's, then the extra selected ids.
 */
export function resolveChoiceStates(input: ResolveChoiceStatesInput): ChoiceState[] {
  const before = input.phase === "before-build";
  const choices = before
    ? normalizeInitDossierExclusions({
        dossierIds: input.choices.dossierIds ?? [],
        excludedDossierIds: input.choices.excludedDossierIds ?? [],
      })
    : normalizeInitDossierExclusions({
        dossierIds: input.overview.map(({ id }) => id),
        excludedDossierIds: [...(input.excludedDossierIds ?? [])],
      });
  const selected = new Set(choices.dossierIds);
  const excluded = new Set(choices.excludedDossierIds ?? []);
  const primaryId = before ? input.choices.primaryDossierId : input.primaryDossierId;
  const suggested = new Set(input.suggestedDossierIds ?? []);
  const capacityDeferred = new Set(input.deferredDossierIds ?? []);
  const overview = new Map((before ? [] : input.overview).map((entry) => [entry.id, entry]));
  const mounted = new Set(before ? [] : input.mountedDossierIds ?? []);

  const rows = new Map<string, { capability: string; requiresF3: boolean; deferredInDesign: boolean; available: boolean }>();
  for (const entry of input.catalog) {
    rows.set(entry.id, { capability: entry.capability, requiresF3: entry.requiresF3, deferredInDesign: entry.deferredInDesign, available: true });
  }
  for (const id of selected) {
    if (rows.has(id)) continue;
    const wired = overview.get(id);
    rows.set(id, {
      capability: wired?.capability ?? "",
      requiresF3: wired?.requiresF3 ?? false,
      deferredInDesign: false,
      available: false,
    });
  }

  const byCapability = new Map<string, string[]>();
  for (const [id, row] of rows) {
    if (!row.capability) continue;
    byCapability.set(row.capability, [...(byCapability.get(row.capability) ?? []), id]);
  }

  return [...rows].map(([id, row]) => {
    const wired = overview.get(id);
    const isSelected = selected.has(id);
    // Only a block with keys can be configured externally: the overview also
    // calls a keyless block `configured`, and that is no external fact.
    const configured = Boolean(wired && wired.envVars.length > 0 && (wired.status === "built-live" ||
      wired.configured || wired.envVars.every(({ hasRealValue }) => hasRealValue)));
    const codeAdded = Boolean(wired && CODE_ADDED_STATUSES.has(wired.status));
    const state = {
      available: row.available,
      suggested: suggested.has(id),
      selected: isSelected,
      excluded: !isSelected && excluded.has(id),
      primary: isSelected && primaryId === id,
      requiresAccount: row.requiresF3,
      deferred: row.requiresF3 || row.deferredInDesign || capacityDeferred.has(id),
      codeAdded,
      mounted: isSelected && mounted.has(id),
      configured,
    };
    return {
      id,
      capability: row.capability,
      ...state,
      alternatives: (byCapability.get(row.capability) ?? []).filter((other) => other !== id),
      display: displayState(state, wired?.status),
    };
  });
}
