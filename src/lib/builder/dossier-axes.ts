/**
 * Shared Swedish vocabulary for the dossier facts a customer sees.
 *
 * The system's most common misreading is that the provider class answers when
 * a block is built. It does not — a Kopplad (hard) dossier can be fully usable
 * in Design:
 *
 * | Fakta | Fråga | Ägare (kanonisk) |
 * |---|---|---|
 * | Kopplad/Fristående | Har implementationen en deklarerad provider-/integrationskoppling? | mappen `data/dossiers/{hard,soft}/` |
 * | Byggs direkt / i integrationssteget | Måste den riktiga integrationen byggas i ett eget steg? | `dossierRequiresF3()` (build-nyckel ELLER serverfil) + Design-muten |
 * | Utan nyckel | Vad gör blockets egen kod utan nycklar? | manifestets fria text `demoDescription` |
 *
 * Every user-facing surface that shows a dossier reads its labels here so the
 * builder panel, the catalog tab and the docs cannot drift into several
 * vocabularies. The backoffice list (Python) consumes the same words via the
 * generated `labelsSv` projection in `capability-map.json` — it does not keep
 * its own copy.
 *
 * Canonical contract: `docs/contracts/dossier-system.md` § Tre oberoende axlar.
 */

import type { DossierEnvVarEnforcement } from "@/lib/gen/dossiers/types";

export interface DossierAxisDescriptor {
  /** Short badge/chip label. */
  label: string;
  /** Longer tooltip text — always says what the user actually gets. */
  hint: string;
}

/** Short UI labels for the manifest's per-key enforcement contract. */
export const DOSSIER_ENV_ENFORCEMENT_LABELS: Record<DossierEnvVarEnforcement, string> = {
  build: "krävs",
  "feature-runtime": "vid användning",
  "warn-only": "valfri",
};

/**
 * Axis 1 — does the manifest declare a provider/integration coupling?
 * Deliberately says nothing about env keys, key-less behaviour or the
 * integration step: those are independent contracts. Keyless public resources alone do
 * not make a dossier hard; hard manifests declare `providers`.
 */
export function describeDossierClass(dossierClass: "hard" | "soft"): DossierAxisDescriptor {
  if (dossierClass === "hard") {
    return {
      label: "Kopplad",
      hint: "Har en deklarerad koppling till en extern provider/tjänst eller dess integrations-/runtimekontrakt. Kan använda nycklar, SDK eller serverkod; demoläge och behov av extra bygge avgörs separat.",
    };
  }
  return {
    label: "Fristående",
    hint: "Har ingen deklarerad extern provider eller hemlig nyckel. Kan använda npm-paket, lokala filer och publika nyckelfria resurser.",
  };
}

/**
 * The next step a customer sees right after picking a catalog block in the
 * current build mode. Reads the REAL requirement — `requiresF3`
 * (`dossierRequiresF3()`: build-enforced key or server file) and
 * `deferredInDesign` (the capability is muted in Design, e.g. analytics by
 * policy) — never the provider class: a Kopplad block such as
 * `calcom-booking` is fully usable in Design. Returns `null` when the block
 * lands directly in the current mode.
 */
export function describeDossierDesignNextStep(
  entry: { requiresF3: boolean; deferredInDesign: boolean },
  stage: "design" | "integrations",
): string | null {
  if (stage === "integrations") return null;
  if (entry.requiresF3) {
    return 'I Design visas en demo. Kör "Bygg integrationer" för riktig funktion.';
  }
  if (entry.deferredInDesign) {
    return 'Läggs in först när du kör "Bygg integrationer". Designen visar det inte än.';
  }
  return null;
}

/**
 * Axis 3 — the one that actually decides when the user gets the real thing.
 * Derived server-side from `dossierRequiresF3()`; never re-derived in the UI.
 */
export function describeF3Requirement(requiresF3: boolean): DossierAxisDescriptor {
  if (requiresF3) {
    return {
      label: "Kräver integrationsbygge",
      hint: 'Den riktiga funktionen skapas när du kör "Bygg integrationer". Innan dess kan ytan visas som demo.',
    };
  }
  return {
    label: "Klar utan extra bygge",
    hint: 'Fungerar färdigt redan i designläget — ingen "Bygg integrationer"-runda behövs.',
  };
}
