/**
 * The one capability catalog the LLM sees (customer intent and Deep Brief).
 *
 * Dossier capabilities come from the manifest registry, so a new dossier is
 * visible to the interpreter without a second hand-written list. The semantic
 * entries below have no dossier but still steer flags, exclusions or prompt
 * hints downstream (`orchestrate/customer-intent.ts`).
 *
 * `config/capability-policy.json` adds when, when not, the default
 * alternative and R1–R7 per id. Hard/soft, keys, sibling providers and F2
 * mute come from the manifests. Prompts on the `keyword` path still render the
 * short catalog; the policy catalog is opt-in per caller.
 */
import capabilityPolicyJson from "@/../config/capability-policy.json";
import { getF2MutedIntegrationCapabilities } from "@/lib/gen/dossiers/f2-mute";
import { getAllDossiers, getDossierById } from "@/lib/gen/dossiers/registry";
import { resolveDossierIdsPresentInVersion } from "@/lib/gen/dossiers/version-presence";

export interface CustomerCapabilityCatalogEntry {
  id: string;
  label: string;
  source: "dossier" | "semantic";
}

/** Capabilities without a dossier. Exclusion semantics live in the guidance. */
export const SEMANTIC_CUSTOMER_CAPABILITIES: readonly CustomerCapabilityCatalogEntry[] = [
  { id: "ecommerce", label: "Webbshop med produkter och varukorg", source: "semantic" },
  { id: "testimonials-section", label: "Riktiga kundomdömen som kunden ber att visa", source: "semantic" },
  { id: "fabricated-testimonials", label: "Påhittade omdömen (används som uteslutning)", source: "semantic" },
  { id: "scroll-parallax", label: "Parallax vid scroll", source: "semantic" },
  { id: "pointer-parallax", label: "Parallax som följer muspekaren", source: "semantic" },
];

/** Strip the provider suffix ("Inloggning — Clerk" → "Inloggning"). */
function capabilityLabel(label: string): string {
  return label.split(" — ")[0]?.trim() || label;
}

export function getCustomerCapabilityCatalog(): CustomerCapabilityCatalogEntry[] {
  const labels = new Map<string, string[]>();
  for (const entry of getAllDossiers()) {
    const list = labels.get(entry.capability) ?? [];
    const label = capabilityLabel(entry.label);
    if (entry.defaultForCapability) list.unshift(label);
    else list.push(label);
    labels.set(entry.capability, list);
  }
  const dossierEntries = [...labels].map(([id, list]) => ({
    id,
    label: [...new Set(list)].join(" / "),
    source: "dossier" as const,
  }));
  const dossierIds = new Set(labels.keys());
  return [
    ...dossierEntries.sort((a, b) => a.id.localeCompare(b.id)),
    ...SEMANTIC_CUSTOMER_CAPABILITIES.filter(({ id }) => !dossierIds.has(id)),
  ];
}

export function isCustomerCapabilityId(id: string): boolean {
  return getCustomerCapabilityCatalog().some((entry) => entry.id === id);
}

/** One short line per id. Both LLM prompts render exactly this block. */
export function formatCustomerCapabilityCatalog(): string {
  return [
    CATALOG_HEADING,
    ...getCustomerCapabilityCatalog().map(({ id, label }) => `- ${id}: ${label}`),
  ].join("\n");
}

const CATALOG_HEADING =
  "CAPABILITY CATALOG (the only capability ids; use one only for explicitly requested or excluded functionality):";

export interface CapabilityPolicyEntry {
  whenToUse: string;
  notWhen: string[];
  defaultAlternative: string | null;
  requiresExplicitAsk: boolean;
  suggestable: boolean;
  rules: string[];
}

export interface CapabilityPolicy {
  version: 1;
  projectRules: { id: string; text: string }[];
  capabilities: Record<string, CapabilityPolicyEntry>;
}

/**
 * Hand-written rules per id (`config/capability-policy.json`, schema
 * `docs/schemas/strict/capability-policy.schema.json`). Plan
 * docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord §5.4.
 */
export function getCapabilityPolicy(): CapabilityPolicy {
  return capabilityPolicyJson as CapabilityPolicy;
}

export interface CapabilityProviderFact {
  dossierId: string;
  isDefault: boolean;
  dossierClass: "hard" | "soft";
  requiredKeys: number;
}

/** Facts read from the dossier manifests, never written by hand. */
export interface CapabilityManifestFacts {
  /** `null` for a semantic id without a dossier. */
  dossierClass: "hard" | "soft" | "mixed" | null;
  /** Planned in Design (F2) but built in the integration step. */
  f2Muted: boolean;
  /** Sibling dossiers under the id, default first. */
  providers: CapabilityProviderFact[];
}

export function getCapabilityManifestFacts(id: string): CapabilityManifestFacts {
  const providers = getAllDossiers()
    .filter((entry) => entry.capability === id)
    .map((entry) => ({
      dossierId: entry.id,
      isDefault: entry.defaultForCapability,
      dossierClass: entry.class,
      requiredKeys: (entry.envVars ?? []).filter(({ required }) => required).length,
    }))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.dossierId.localeCompare(b.dossierId));
  const classes = new Set(providers.map(({ dossierClass }) => dossierClass));
  return {
    dossierClass: classes.size === 0 ? null : classes.size > 1 ? "mixed" : [...classes][0]!,
    f2Muted: getF2MutedIntegrationCapabilities().has(id),
    providers,
  };
}

/** "R3-integration-explicit" → "R3". */
function shortRuleId(id: string): string {
  return id.split("-")[0] ?? id;
}

const CLASS_LABEL = { hard: "hård", soft: "mjuk", mixed: "hård och mjuk" } as const;

function describeProviders({ dossierClass, f2Muted, providers }: CapabilityManifestFacts): string {
  if (!dossierClass) return "ingen dossier";
  const siblings = providers.map(({ dossierId, isDefault, requiredKeys }) => {
    const notes = [
      ...(isDefault && providers.length > 1 ? ["standard"] : []),
      ...(requiredKeys > 0 ? [`${requiredKeys} ${requiredKeys === 1 ? "nyckel" : "nycklar"}`] : []),
    ];
    return notes.length > 0 ? `${dossierId} (${notes.join(", ")})` : dossierId;
  });
  return [CLASS_LABEL[dossierClass], ...(f2Muted ? ["planeras i design"] : []), siblings.join(", ")].join(", ");
}

/**
 * The catalog with policy and manifest facts: project rules once, then one
 * line per id. Replaces {@link formatCustomerCapabilityCatalog} only where a
 * caller asks for it; the `keyword` path keeps the short catalog.
 */
export function formatCustomerCapabilityPolicyCatalog(): string {
  const policy = getCapabilityPolicy();
  const lines = getCustomerCapabilityCatalog().map(({ id, label }) => {
    const entry = policy.capabilities[id];
    if (!entry) return `- ${id}: ${label} | ${describeProviders(getCapabilityManifestFacts(id))}`;
    return [
      `- ${id}: ${label}`,
      describeProviders(getCapabilityManifestFacts(id)),
      `när: ${entry.whenToUse}`,
      ...(entry.notWhen.length > 0 ? [`inte: ${entry.notWhen.join("; ")}`] : []),
      ...(entry.defaultAlternative ? [`annars: ${entry.defaultAlternative}`] : []),
      ...(entry.requiresExplicitAsk ? ["kräver uttrycklig beställning"] : []),
      ...(entry.suggestable ? ["kan föreslås"] : []),
      ...(entry.rules.length > 0 ? [`regler: ${entry.rules.map(shortRuleId).join(", ")}`] : []),
    ].join(" | ");
  });
  return [
    "CAPABILITY RULES (apply to every id below):",
    ...policy.projectRules.map(({ id, text }) => `- ${shortRuleId(id)}: ${text}`),
    CATALOG_HEADING,
    ...lines,
  ].join("\n");
}

/**
 * SITE NOW for the follow-up interpretation (plan §5.4 point 3): the
 * capabilities whose dossier files exist in the edited version, with the
 * dossier id. Facts from file paths (the owner behind
 * `resolveCapabilitiesPresentInVersion`), never from words. `null` without
 * file paths, i.e. on a first build.
 */
export function formatSiteCapabilitiesNow(filePaths: readonly string[] | undefined): string | null {
  if (!filePaths?.length) return null;
  const byCapability = new Map<string, string[]>();
  for (const dossierId of resolveDossierIdsPresentInVersion(filePaths)) {
    const capability = getDossierById(dossierId)?.capability;
    if (capability) byCapability.set(capability, [...(byCapability.get(capability) ?? []), dossierId]);
  }
  const present = [...byCapability]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([capability, dossierIds]) => `${capability} (${dossierIds.join(", ")})`);
  return [
    "SITE NOW (facts from the files of the version this order edits; not part of the order):",
    `- Capabilities: ${present.length > 0 ? present.join(", ") : "none"}`,
  ].join("\n");
}
