/**
 * Shared, client-safe types + labels for the builder "Dossiers" panel.
 *
 * The server route `GET /api/engine/chats/[chatId]/dossiers` produces
 * `DossierOverviewResponse`; the client `PreviewPanelDossiers` component
 * consumes it. Keeping the contract here (no server imports) lets both sides
 * share it without pulling server-only code into the client bundle.
 */

import type { SelectedDossier } from "@/lib/gen/dossiers/types";
import type { DossierLifecycleOverviewStatus } from "@/lib/gen/dossiers/lifecycle";

/**
 * Hard-dossier status model (PR 1 av Byggblock-ägarbeslutet 2026-07-13).
 *
 * - `instruction-selected` — selected generation guidance with no file or
 *   configuration from the dossier itself.
 * - `self-contained` — no separate integration build is required; this can
 *   apply to either class (for example keyless, client-only analytics).
 * - `planned` — requested but its real integration code is not in the
 *   version yet (F2 renders the mock/demo surface). Missing manifest keys
 *   surface as per-key badges, never as blocked-build — the finalize gate
 *   only validates detected integrations (+ pending approved providers).
 * - `blocked-build` — the readiness gate reports a `build`-enforced key
 *   without either a real value or an approved placeholder for a DETECTED
 *   integration. "Bygg integrationer" would 412 before credits (#517).
 * - `built-demo` — real integration code is in the version but at least one
 *   `feature-runtime` key lacks a real value → the shipped demo fallback
 *   (canned/seed/success) is what actually runs. Also the cap (M#li1) when
 *   the block lacks server-side file evidence in the version (manifest
 *   server file or an API route referencing its env keys) — filled keys
 *   alone never make a client-side mock "live".
 * - `built-live` — the overview's declared code/key evidence is satisfied.
 *   This reporting status is shown as "Live" (hint: konfigurerad) and is never evidence
 *   that an external provider request has succeeded.
 */
export type DossierStatus = DossierLifecycleOverviewStatus;

export interface DossierOverviewEnvVar {
  key: string;
  required: boolean;
  enforcement: "build" | "feature-runtime" | "warn-only";
  purpose: string;
  setupUrl?: string;
  /**
   * True when the user has stored a non-empty real value for this key
   * (`project_data.meta.projectEnvVars`). Lets the UI show "Ifylld" without a
   * second round-trip.
   */
  hasRealValue: boolean;
  /**
   * True when the key is covered by an auto-injected placeholder in F2
   * (`loadPlaceholderKeySet()`), so the preview boots without a real value.
   * Distinguishes "auto-stubbat i F2" from "du måste fylla i".
   */
  placeholderCovered: boolean;
}

export interface DossierOverviewEntry {
  id: string;
  label: string;
  class: "hard" | "soft";
  capability: string;
  summary: string;
  /** Swedish catalog description (manifest `summarySv`); fallback: `summary`. */
  summarySv?: string;
  complexity: "simple" | "medium" | "advanced";
  requiresF3: boolean;
  /**
   * Manifest `demoDescription` — Swedish text for what the block's own code
   * does without its keys. Independent of `class` and `requiresF3`.
   */
  demoDescription?: string;
  configured: boolean;
  dependencies: string[];
  envVars: DossierOverviewEnvVar[];
  status: DossierStatus;
  /**
   * BUILD-enforced env keys lacking both a real value and placeholder coverage
   * (the F3-blocking set — same scope as the 412 gate's
   * `missingByIntegration`). Non-empty ⇒ `blocked-build`.
   */
  missingKeys: string[];
  /**
   * Missing `feature-runtime` real env keys ("lägg till för livefunktion").
   * They never block F3; non-empty on a built dossier ⇒ `built-demo`.
   */
  missingLiveKeys: string[];
  lastVerified: string;
  /**
   * Catalog acceptance status from the manifest (`verificationStatus`; only
   * an explicit `accepted` counts, omitted there means unverified, H14).
   * `unverified` means the dossier's live acceptance pass is not done, so
   * `lastVerified` is only a curation date.
   * Display only: it never changes selection or `status` (H13).
   */
  verificationStatus?: "accepted" | "unverified";
}

export interface DossierOverviewResponse {
  success: true;
  /**
   * App-project id that owns the stored env vars, so the panel can write keys
   * via `POST /api/v0/projects/[projectId]/env-vars` without an extra lookup.
   * Null when the chat has no linked app project (keys cannot be stored yet).
   */
  projectId: string | null;
  versionId: string | null;
  lifecycleStage: "design" | "integrations";
  /** False when the version's files could not be read (build status unknown). */
  versionFilesAvailable: boolean;
  counts: {
    total: number;
    hard: number;
    soft: number;
    builtLive: number;
    builtDemo: number;
    blockedBuild: number;
    planned: number;
  };
  dossiers: DossierOverviewEntry[];
  recommendedDossierIds?: string[];
}

/**
 * Rebuild the minimal {@link SelectedDossier} shape the integration detector
 * needs (`entry.envVars` per-key enforcement) from a dossiers-overview
 * response. Lets a client surface (the F3 env panel) scope
 * `detectIntegrationsFromVersionFiles` to the SAME dossier set the readiness
 * route uses — so a detected integration WITHOUT a matching selected dossier
 * downgrades to warn-only instead of demanding every env key it references.
 *
 * The detector reads only `entry.envVars`; the remaining `DossierEntry` fields
 * are filled with harmless, valid placeholders (they never influence detection)
 * so the result is a well-typed `SelectedDossier` without a cast.
 */
export function selectedDossiersFromOverview(dossiers: DossierOverviewEntry[]): SelectedDossier[] {
  return dossiers.map((dossier) => ({
    entry: {
      class: dossier.class,
      id: dossier.id,
      label: dossier.label,
      capability: dossier.capability,
      codeFidelity: "rewritable",
      complexity: dossier.complexity,
      defaultForCapability: false,
      summary: dossier.summary,
      dependencies: dossier.dependencies,
      envVars: dossier.envVars.map((env) => ({
        key: env.key,
        required: env.required,
        purpose: env.purpose,
        setupUrl: env.setupUrl,
        enforcement: env.enforcement,
      })),
      lastVerified: dossier.lastVerified,
    },
    reason: "capability-match",
    configured: dossier.configured,
  }));
}

export interface DossierStatusDescriptor {
  label: string;
  /** Tone drives the badge colour in the UI. */
  tone: "neutral" | "success" | "warning" | "muted";
  hint: string;
}

/**
 * Customer-facing block level — a PRESENTATION mapping on top of the six
 * internal overview outcomes (docs/contracts/dossier-system.md § Byggläge och blockstatus):
 *
 * | Nivå | Etikett | Interna utfall |
 * |---|---|---|
 * | `included` | Ingår direkt | `self-contained`, `instruction-selected` |
 * | `planned` | Planerad | `planned` |
 * | `demo` | Demo | `built-demo` |
 * | `live` | Live | `built-live` (nycklar + kodevidens = konfigurerad; inget provat anrop) |
 * | `blocked` | Nyckel krävs | `blocked-build` (eget besked: bygget väntar på en nyckel) |
 *
 * The internal statuses stay (rapportering, tester, telemetri); only the
 * words the customer sees collapse to Planerad / Demo / Live.
 */
export type DossierCustomerLevel = "included" | "planned" | "demo" | "live" | "blocked";

export const DOSSIER_CUSTOMER_LEVEL: Readonly<Record<DossierStatus, DossierCustomerLevel>> = {
  "instruction-selected": "included",
  "self-contained": "included",
  planned: "planned",
  "blocked-build": "blocked",
  "built-demo": "demo",
  "built-live": "live",
};

/**
 * Human-facing status label + tone for a dossier row. Kept here (not in the
 * component) so the route's status enum and the UI copy stay in one place.
 * Labels follow {@link DOSSIER_CUSTOMER_LEVEL}: Ingår direkt / Planerad /
 * Demo / Live, plus the explicit blocked message "Nyckel krävs".
 *
 * `dossierClass` is optional but matters for `self-contained`: the route sets
 * that status from `!requiresF3`, which a KOPPLAD (hard) dossier can also
 * reach (e.g. vercel-analytics — `envVars: []`, client-only, self-disables
 * without a hosting token). A hard dossier can still have optional keys, so
 * its wording stays neutral about configuration and live behavior.
 */
export function describeDossierStatus(
  status: DossierStatus,
  lifecycleStage: "design" | "integrations",
  dossierClass?: "hard" | "soft",
): DossierStatusDescriptor {
  switch (status) {
    case "instruction-selected":
      return {
        label: "Ingår direkt",
        tone: "neutral",
        hint: "Byggblocket har valts som vägledning för den här versionen och kräver ingen nyckel. Kontrollera resultatet i förhandsvisningen.",
      };
    case "self-contained":
      return {
        label: "Ingår direkt",
        tone: "neutral",
        hint:
          dossierClass === "hard"
            ? "Providerkopplingen kräver inget separat integrationsbygge. Konfiguration och livebeteende avgörs separat."
            : "Byggblocket kräver inget separat integrationsbygge. Publicerad funktion verifieras separat.",
      };
    case "built-live":
      return {
        label: "Live",
        tone: "success",
        hint:
          "Konfigurerad: de nycklar som krävs är sparade och integrationskoden finns i versionen. Ett anrop till leverantören är inte liveverifierat.",
      };
    case "built-demo":
      return {
        label: "Demo",
        tone: "warning",
        // Two causes share this status (M#li1): a missing runtime key, or
        // filled keys WITHOUT server-side file evidence in the version — the
        // copy must not claim the code is wired when the cap was evidence.
        hint: "Riktig kod är byggd men kör i demoläge — en nyckel saknas, eller så är integrationens serverkod inte påvisad i den här versionen ännu.",
      };
    case "blocked-build":
      return {
        label: "Nyckel krävs",
        tone: "warning",
        hint: "Lägg till den saknade nyckeln innan du kör \u201dBygg integrationer\u201d.",
      };
    case "planned":
    default:
      return {
        label: "Planerad",
        tone: "muted",
        hint:
          lifecycleStage === "integrations"
            ? "Funktionen blev inte färdig i integrationsbygget. Kör \u201dBygg integrationer\u201d igen."
            : "Vald. I Design visas en attrapp. Kör \u201dBygg integrationer\u201d för den riktiga koden; nycklar läggs till separat.",
      };
  }
}

/**
 * H13: extra badge for a wired (`hard`) dossier whose catalog acceptance is
 * not done (`verificationStatus: "unverified"`); null when accepted. Shown
 * next to the status badge. It never changes the status, the default pick or
 * the selection.
 *
 * A standalone (`soft`) block gets no badge: it has no coupling to an outside
 * service to confirm, and a badge on every row tells the customer nothing
 * while no catalog dossier is accepted. The status still reaches the payload
 * and Backoffice, where the catalog owner reads it.
 */
export function describeDossierVerification(
  entry: Pick<DossierOverviewEntry, "verificationStatus" | "class">,
): DossierStatusDescriptor | null {
  if (entry.class !== "hard") return null;
  if (entry.verificationStatus !== "unverified") return null;
  return {
    label: "Obekräftad koppling",
    tone: "warning",
    hint: "Kopplingen till tjänsten är inte provad hela vägen ännu. Prova funktionen i förhandsvisningen innan du publicerar.",
  };
}

const OVERVIEW_STATUS_VALUES: ReadonlySet<string> = new Set<DossierStatus>([
  "instruction-selected",
  "self-contained",
  "planned",
  "blocked-build",
  "built-demo",
  "built-live",
]);

/**
 * Same words as {@link describeDossierStatus} when `status` is one of the
 * known overview values; otherwise the raw string is left alone (tool-event
 * copy such as "Kräver konfiguration" is not a lifecycle status).
 */
export function labelForDossierOverviewStatus(
  status: string,
  lifecycleStage: "design" | "integrations" = "design",
  dossierClass?: "hard" | "soft",
): string {
  if (!OVERVIEW_STATUS_VALUES.has(status)) return status;
  return describeDossierStatus(status as DossierStatus, lifecycleStage, dossierClass).label;
}

/**
 * Per-key value-state label + tone, shared so every surface that shows an env
 * key uses the same vocabulary. Precedence: a stored real value wins; then a
 * build-enforced key with no value is a hard requirement; then a
 * feature-runtime key with no value is "add for live" (the demo fallback is
 * what actually runs — placeholder coverage only keeps the preview booting,
 * it never makes the function live); then placeholder coverage; otherwise
 * the key is optional (warn-only self-disables).
 */
export function describeEnvKeyValueState(
  env: Pick<DossierOverviewEnvVar, "enforcement" | "hasRealValue" | "placeholderCovered">,
): DossierStatusDescriptor {
  if (env.hasRealValue) {
    return {
      label: "Ifylld",
      tone: "success",
      hint: "Ett riktigt värde är sparat för den här nyckeln.",
    };
  }
  if (env.enforcement === "build") {
    return {
      label: "Lägg till före bygge",
      tone: "warning",
      hint: "Integrationsbygget väntar tills ett riktigt värde finns.",
    };
  }
  if (env.enforcement === "feature-runtime") {
    return {
      label: "Lägg till för att gå live",
      tone: "warning",
      hint: "Blockerar inte bygget — funktionen kör i demo-läge tills du sparar ett riktigt värde.",
    };
  }
  if (env.placeholderCovered) {
    return {
      label: "Demo-värde används",
      tone: "muted",
      hint: "Previewn använder ett ofarligt demo-värde. Inget riktigt värde krävs för att bygga.",
    };
  }
  return {
    label: "Valfri",
    tone: "muted",
    hint: "Valfri nyckel — funktionen inaktiverar sig själv tyst utan värde.",
  };
}
