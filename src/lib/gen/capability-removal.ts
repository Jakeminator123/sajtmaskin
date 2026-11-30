import type { InferredCapabilities } from "./capability-inference";
import { INFERRED_CAPABILITY_DOSSIER_BRIDGE } from "./capability-dossier-bridge";
import type { PreGenerationContractContext } from "./contract/pre-generation-contracts";
import { getDossiersByCapability, type DossierEntry } from "./dossiers";
import { mapProviderKeysToDossierCapabilities } from "@/lib/integrations/tier3-build-spec";

function normalizeCapabilitySet(values: readonly string[]): Set<string> {
  return new Set(
    values
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  );
}

function providerMatchesRemovedCapability(
  provider: string | null | undefined,
  removed: ReadonlySet<string>,
): boolean {
  if (!provider) return false;
  if (
    mapProviderKeysToDossierCapabilities([provider]).some((capability) =>
      removed.has(capability.toLowerCase()),
    )
  ) {
    return true;
  }
  // Manifest-only providers (mailchimp, neon, postgres, …) have no
  // integrationRegistry entry. Fall back to the dossier registry instead
  // of letting stale provider approvals survive removal.
  const compactProvider = provider.toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (!compactProvider) return false;
  for (const capability of removed) {
    for (const dossier of getDossiersByCapability(capability)) {
      const compactId = dossier.id.toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (
        compactId === compactProvider ||
        compactId.startsWith(compactProvider) ||
        compactProvider.startsWith(compactId)
      ) {
        return true;
      }
    }
  }
  return false;
}

export function capabilityForIntegrationKind(
  kind: PreGenerationContractContext["contracts"]["integrations"][number]["kind"],
): string | null {
  if (kind === "database") return "database";
  if (kind === "auth") return "auth";
  if (kind === "payment") return "payments";
  return null;
}

/**
 * Explicit capability removal must win over raw prompt inference. Otherwise
 * "ta bort Stripe" still sets `needsPayments` from the word Stripe and feeds
 * payment hints/contracts back into the same generation.
 */
export function suppressRemovedInferredCapabilities(
  capabilities: InferredCapabilities,
  removedCapabilities: readonly string[],
): InferredCapabilities {
  const removed = normalizeCapabilitySet(removedCapabilities);
  if (removed.size === 0) return capabilities;
  const next: InferredCapabilities = { ...capabilities };
  for (const entry of INFERRED_CAPABILITY_DOSSIER_BRIDGE) {
    if (
      entry.dossierCapabilities.some((capability) =>
        removed.has(capability.toLowerCase()),
      )
    ) {
      next[entry.flag] = false;
    }
  }
  return next;
}

/**
 * Remove provider/env contract residue for capabilities the user explicitly
 * removed. Provider→capability mapping reuses the same registry-backed owner as
 * F3 approval, avoiding a second provider alias table.
 */
export function filterRemovedCapabilitiesFromContracts(
  context: PreGenerationContractContext,
  removedCapabilities: readonly string[],
  excludedAtInit?: (capability: string | null, provider?: string) => boolean,
): PreGenerationContractContext {
  const removed = normalizeCapabilitySet(removedCapabilities);
  if (removed.size === 0 && !excludedAtInit) return context;
  // (The former `retainedCapabilities` parameter and its subscriptions→
  // payments residue-sweep left 2026-08-06 with the parked paddle-billing
  // dossier — `subscriptions` is no longer a detectable capability.)

  const removedIntegrations = context.contracts.integrations.filter(
    (integration) => {
      const methodCapability = integration.dossierCapability
        ? null
        : capabilityForIntegrationKind(integration.kind);
      return (
        excludedAtInit?.(integration.dossierCapability ?? methodCapability, integration.providerKey) ||
        (integration.dossierCapability
          ? removed.has(integration.dossierCapability.toLowerCase())
          : false) ||
        (methodCapability ? removed.has(methodCapability) : false) ||
        providerMatchesRemovedCapability(integration.providerKey ?? integration.provider, removed)
      );
    },
  );
  const retainedIntegrations = context.contracts.integrations.filter(
    (integration) => !removedIntegrations.includes(integration),
  );
  const retainedEnvKeys = new Set(
    retainedIntegrations.flatMap((integration) => integration.envVars ?? []),
  );
  const removedOnlyEnvKeys = new Set(
    removedIntegrations
      .flatMap((integration) => integration.envVars ?? [])
      .filter((key) => !retainedEnvKeys.has(key)),
  );

  // Top-level provider fields may be display names; match them to the typed
  // integration that was actually removed, within the same capability.
  function excludedProvider(capability: string, value?: string) {
    if (!excludedAtInit || !value) return false;
    return removedIntegrations.some((integration) =>
      (integration.dossierCapability ?? capabilityForIntegrationKind(integration.kind)) === capability &&
      [integration.providerKey, integration.provider, integration.name].includes(value) &&
      excludedAtInit(capability, integration.providerKey));
  }
  const contracts = {
    ...context.contracts,
    integrations: retainedIntegrations,
    envVars: context.contracts.envVars.filter(
      (envVar) => !removedOnlyEnvKeys.has(envVar.key),
    ),
    databaseProvider: excludedProvider("database", context.contracts.databaseProvider) || removed.has("database") || providerMatchesRemovedCapability(
      context.contracts.databaseProvider,
      removed,
    )
      ? undefined
      : context.contracts.databaseProvider,
    authProvider: excludedProvider("auth", context.contracts.authProvider) || removed.has("auth") || removed.has("supabase-auth") || providerMatchesRemovedCapability(
      context.contracts.authProvider,
      removed,
    )
      ? undefined
      : context.contracts.authProvider,
    paymentProvider: excludedProvider("payments", context.contracts.paymentProvider) || removed.has("payments") || providerMatchesRemovedCapability(
      context.contracts.paymentProvider,
      removed,
    )
      ? undefined
      : context.contracts.paymentProvider,
  };

  const removedDecisionKinds = new Set<string>();
  if (removed.has("payments") || excludedAtInit?.("payments")) {
    removedDecisionKinds.add("payment");
  }
  if (removed.has("auth") || removed.has("supabase-auth") || excludedAtInit?.("auth")) {
    removedDecisionKinds.add("auth");
  }
  return {
    ...context,
    contracts,
    unresolvedDecisions: context.unresolvedDecisions.filter(
      (decision) => !removedDecisionKinds.has(decision.kind),
    ),
  };
}

export function filterRemovedCapabilitiesFromBriefSummary(
  briefSummary: Record<string, unknown> | null,
  removedCapabilities: readonly string[],
): Record<string, unknown> | null {
  if (!briefSummary) return null;
  const removed = normalizeCapabilitySet(removedCapabilities);
  if (removed.size === 0 || !Array.isArray(briefSummary.requestedCapabilities)) {
    return briefSummary;
  }
  return {
    ...briefSummary,
    requestedCapabilities: briefSummary.requestedCapabilities.filter(
      (capability): capability is string =>
        typeof capability === "string" &&
        !removed.has(capability.trim().toLowerCase()),
    ),
  };
}

export function filterProvidersForRemovedCapabilities(
  providers: readonly string[],
  removedCapabilities: readonly string[],
  providerContracts: ReadonlyArray<
    PreGenerationContractContext["contracts"]["integrations"][number]
  > = [],
): string[] {
  const removed = normalizeCapabilitySet(removedCapabilities);
  if (removed.size === 0) return [...providers];
  return providers.filter(
    (provider) =>
      !providerMatchesRemovedCapability(provider, removed) &&
      !providerContracts.some(
        (contract) =>
          contract.status === "chosen" &&
          contract.providerKey?.toLowerCase() === provider.trim().toLowerCase() &&
          Boolean(
            contract.dossierCapability &&
              removed.has(contract.dossierCapability.toLowerCase()),
          ),
      ),
  );
}

export function buildCapabilityRemovalHint(
  removedCapabilities: readonly string[],
  removedDossiers: readonly DossierEntry[],
): string | null {
  const removed = Array.from(normalizeCapabilitySet(removedCapabilities));
  if (removed.length === 0) return null;
  const removedPaths = Array.from(
    new Set(
      removedDossiers.flatMap((dossier) =>
        (dossier.files ?? []).map((file) => file.path.replace(/\\/g, "/")),
      ),
    ),
  ).sort();
  return [
    "## Explicit capability removal",
    `The user explicitly removed: ${removed.join(", ")}.`,
    "Delete its UI, routes, imports, navigation links, provider calls, env usage, and contracts. Do not re-add it because its name appears in the removal request.",
    removedPaths.length > 0
      ? `Known files owned by the removed dossier(s): ${removedPaths.join(", ")}.`
      : null,
  ]
    .filter((line): line is string => Boolean(line))
    .join("\n");
}
