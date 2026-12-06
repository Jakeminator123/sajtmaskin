import { getDossierById } from "../dossiers/registry";
import type { ScaffoldVariant } from "../scaffold-variants/types";
import type { ScaffoldManifest } from "./types";

/** Suggestions are available choices. Selecting one still uses the normal dossier order. */
export function resolveScaffoldOptionalDossiers(
  scaffold: Pick<ScaffoldManifest, "id" | "optionalDossierIds">,
  variant?: Pick<ScaffoldVariant, "scaffoldId" | "optionalDossierIds"> | null,
) {
  const ids = new Set([
    ...(scaffold.optionalDossierIds ?? []),
    ...(variant?.scaffoldId === scaffold.id ? variant.optionalDossierIds ?? [] : []),
  ]);
  return [...ids].flatMap((id) => getDossierById(id) ?? []);
}
