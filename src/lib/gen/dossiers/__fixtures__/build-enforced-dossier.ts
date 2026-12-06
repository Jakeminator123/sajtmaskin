import type { DossierEntry } from "@/lib/gen/dossiers/types";

type DossierRegistry = typeof import("@/lib/gen/dossiers/registry");

/**
 * Test-only registry wrapper for `vi.mock("@/lib/gen/dossiers/registry")`
 * (moved out of `src/lib/integrations/` so the production tree carries no
 * test helper). No shipped dossier declares `build` env keys, but the
 * manifest schema still allows them; this fixture is the reachability proof
 * for that path (Integrationer 412 `tier3_env_not_ready`, `blocked-build`). Registry-internal derivations
 * (`getF3RequiredCapabilities`, `getCapabilityMap`, provider catalog defaults)
 * still read the unpatched entries.
 */
export function withBuildEnforcedDossier(
  actual: DossierRegistry,
  dossierId: string,
): DossierRegistry {
  const patch = (entry: DossierEntry): DossierEntry =>
    entry.id === dossierId
      ? {
          ...entry,
          envVars: (entry.envVars ?? []).map((envVar) =>
            envVar.required ? { ...envVar, enforcement: "build" } : envVar,
          ),
        }
      : entry;
  let source: DossierEntry[] | null = null;
  let patched: DossierEntry[] = [];
  const getAllDossiers = (): DossierEntry[] => {
    const current = actual.getAllDossiers();
    if (current !== source) {
      source = current;
      patched = current.map(patch);
    }
    return patched;
  };
  return {
    ...actual,
    getAllDossiers,
    getDossierById: (id) => getAllDossiers().find((entry) => entry.id === id) ?? null,
    getDossiersByCapability: (capability) =>
      getAllDossiers().filter(
        (entry) => entry.capability.toLowerCase() === capability.toLowerCase(),
      ),
    resolveDossierProvider: (provider, dossiers = getAllDossiers()) =>
      actual.resolveDossierProvider(provider, dossiers),
  };
}
