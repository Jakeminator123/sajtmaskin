/**
 * The customer's picks in the building-block list before the first build
 * (L5b PR M), as pure edits of the Byggval store's three fields. The list
 * owns no choice: every edit returns the next `InitBuildChoices` for the store.
 *
 * - A pick removes the block from the exclusions, and its alternatives for the
 *   same capability from the picks (one block per capability, contract §2).
 *   An alternative is never excluded by it: only the customer excludes.
 * - An exclusion removes the block from the picks (and the main action).
 * - The main action points to one picked block, or none.
 */
import {
  MAX_INIT_DOSSIER_IDS,
  normalizeInitDossierExclusions,
  type InitBuildChoices,
} from "@/lib/builder/init-build-choices";

type Picks = Pick<InitBuildChoices, "dossierIds" | "excludedDossierIds" | "primaryDossierId">;

function withPicks(choices: InitBuildChoices, picks: { dossierIds: string[]; excludedDossierIds: string[]; primaryDossierId?: string }): InitBuildChoices {
  const { dossierIds: _picked, excludedDossierIds: _excluded, primaryDossierId: _primary, ...rest } = choices;
  const normalized = normalizeInitDossierExclusions({
    dossierIds: picks.dossierIds.slice(0, MAX_INIT_DOSSIER_IDS),
    excludedDossierIds: picks.excludedDossierIds.slice(0, MAX_INIT_DOSSIER_IDS),
  });
  const primary = picks.primaryDossierId && normalized.dossierIds.includes(picks.primaryDossierId)
    ? picks.primaryDossierId : undefined;
  return {
    ...rest,
    ...(normalized.dossierIds.length > 0 && { dossierIds: normalized.dossierIds }),
    ...(normalized.excludedDossierIds?.length && { excludedDossierIds: normalized.excludedDossierIds }),
    ...(primary && { primaryDossierId: primary }),
  };
}

function current(choices: Picks) {
  return {
    dossierIds: [...(choices.dossierIds ?? [])],
    excludedDossierIds: [...(choices.excludedDossierIds ?? [])],
    primaryDossierId: choices.primaryDossierId,
  };
}

/** Picks the block, or unpicks it when it is picked. `alternatives`: the other blocks for its capability. */
export function toggleDossierPick(choices: InitBuildChoices, id: string, alternatives: readonly string[] = []): InitBuildChoices {
  const picks = current(choices);
  if (picks.dossierIds.includes(id)) {
    return withPicks(choices, { ...picks, dossierIds: picks.dossierIds.filter((other) => other !== id) });
  }
  if (picks.dossierIds.length >= MAX_INIT_DOSSIER_IDS) return choices;
  const others = new Set(alternatives);
  return withPicks(choices, {
    ...picks,
    dossierIds: [...picks.dossierIds.filter((other) => !others.has(other)), id],
    excludedDossierIds: picks.excludedDossierIds.filter((other) => other !== id),
  });
}

/** Keeps the block out of the build, or lets it back when it is excluded. */
export function toggleDossierExclusion(choices: InitBuildChoices, id: string): InitBuildChoices {
  const picks = current(choices);
  if (picks.excludedDossierIds.includes(id)) {
    return withPicks(choices, { ...picks, excludedDossierIds: picks.excludedDossierIds.filter((other) => other !== id) });
  }
  return withPicks(choices, {
    ...picks,
    dossierIds: picks.dossierIds.filter((other) => other !== id),
    excludedDossierIds: [...picks.excludedDossierIds, id],
  });
}

/** Points the homepage's main call to action at a picked block, or nowhere when it already does. */
export function toggleDossierPrimary(choices: InitBuildChoices, id: string): InitBuildChoices {
  const picks = current(choices);
  if (!picks.dossierIds.includes(id)) return choices;
  return withPicks(choices, { ...picks, primaryDossierId: picks.primaryDossierId === id ? undefined : id });
}
