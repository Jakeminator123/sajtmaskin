/**
 * The one capability catalog the LLM sees (customer intent and Deep Brief).
 *
 * Dossier capabilities come from the manifest registry, so a new dossier is
 * visible to the interpreter without a second hand-written list. The semantic
 * entries below have no dossier but still steer flags, exclusions or prompt
 * hints downstream (`orchestrate/customer-intent.ts`).
 */
import { getAllDossiers } from "@/lib/gen/dossiers/registry";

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
  { id: "motion", label: "Uttryckligt beställda animationer", source: "semantic" },
  { id: "theme-toggle", label: "Växla ljust/mörkt tema", source: "semantic" },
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
    "CAPABILITY CATALOG (the only capability ids; use one only for explicitly requested or excluded functionality):",
    ...getCustomerCapabilityCatalog().map(({ id, label }) => `- ${id}: ${label}`),
  ].join("\n");
}
