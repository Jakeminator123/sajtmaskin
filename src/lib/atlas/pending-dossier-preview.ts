import { resolvePendingIntegrationDossiers } from "../gen/dossiers/pending-integrations";
import type { OrchestrationBase } from "../gen/orchestrate/types";

/** Apply the F3 dossier resolver to this init plan before a design version exists. */
export function previewPendingDossiers(base: OrchestrationBase) {
  if (!base.dossierSelection) return null;

  return resolvePendingIntegrationDossiers({
    // Same dossier and contract fields as buildOwnEngineGenerationStreamMeta.
    snapshot: {
      mutedCapabilities: base.mutedCapabilities,
      mutedDossierIds: base.mutedDossierIds,
      contractIntegrations: base.preGenerationContracts.contracts.integrations,
      removedCapabilities: base.removedCapabilities,
      removedDossierIds: base.removedDossierIds,
      f3ApprovedCapabilities: base.f3ApprovedCapabilities,
      f3ApprovedProviders: base.f3ApprovedProviders,
    },
    versionFiles: [],
  }).map(({ entry }) => ({
    id: entry.id,
    label: entry.label,
    capability: entry.capability,
    providers: entry.providers ?? [],
  }));
}

export type PendingDossierPreview = ReturnType<typeof previewPendingDossiers>;
