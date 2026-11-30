import { getDossierById, getDossiersByCapability, resolveDossierProvider } from "./registry";
import type { InitBuildChoicesMeta } from "@/lib/builder/init-build-choices";

type DossierChoices = Pick<InitBuildChoicesMeta, "dossierIds" | "excludedDossierIds">;

export function resolveInitDossierExclusions(choices?: DossierChoices) {
  const selected = new Set(choices?.dossierIds);
  const entries = (choices?.excludedDossierIds ?? [])
    .filter((id) => !selected.has(id))
    .map(getDossierById)
    .filter((entry) => entry !== null);
  const ids = new Set(entries.map((entry) => entry.id));
  const capabilities = [...new Set(entries.map((entry) => entry.capability))]
    .filter((capability) => getDossiersByCapability(capability).every((sibling) => ids.has(sibling.id)));
  // A provider-specific alias (e.g. supabase-auth) can be removed while the
  // shared capability ("auth") still has viable siblings.
  const exactAliases = entries.filter((entry) => entry.id !== entry.capability).map((entry) => entry.id);
  const signals = new Set([...capabilities, ...exactAliases]);
  function excludesIntegration(capability: string | null, provider?: string) {
    if (!capability) return false;
    if (!provider) return capabilities.includes(capability);
    const candidates = resolveDossierProvider(provider, getDossiersByCapability(capability)).dossiers;
    return candidates.length > 0 && candidates.every((entry) => ids.has(entry.id));
  }
  return { entries, ids, capabilities, signals, excludesIntegration };
}

/** Shared by the Deep Brief and the final model. Name the exact excluded building blocks. */
export function describeInitDossierExclusions(choices?: DossierChoices) {
  if (!choices?.excludedDossierIds?.length) return "";
  const { entries } = resolveInitDossierExclusions(choices);
  if (!entries.length) return "";
  const labels = entries.map((entry) => entry.label + " (" + entry.id + ")").join(", ");
  return "The customer explicitly deselected these building blocks after the original request: " + labels +
    ". Omit their functionality even if the original prompt or a draft brief requested it. Keep the other choices.";
}
