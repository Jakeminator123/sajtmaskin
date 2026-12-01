"use client";

import { Badge } from "@/components/ui/badge";
import { describeF3Requirement } from "@/lib/builder/dossier-axes";
import type { DossierRequestPayload } from "@/lib/builder/dossier-id-request";
import type {
  DossierOverviewEntry,
  DossierOverviewResponse,
  DossierStatusDescriptor,
} from "@/lib/builder/dossier-overview";

export type { DossierRequestPayload };

export interface PreviewPanelDossiersProps {
  chatId: string;
  versionId: string | null;
  lifecycleStage?: "design" | "integrations" | null;
  className?: string;
  /**
   * Called when the user CONFIRMS a staged catalog pick («Lägg till i
   * sajten»). A catalog-row click only stages — this fires once, with
   * optional `stagingLines` (`Placering: …` / `Innehåll: …`). Threaded
   * from `BuilderShellContent` down to `vm.sendMessage` via
   * `buildAddDossierMessage`. When absent, catalog rows are shown but
   * not selectable.
   */
  onRequestDossier?: (
    payload: DossierRequestPayload,
  ) => void | boolean | Promise<boolean | void>;
  /**
   * True while a catalog pick must wait: a generation is streaming (sending
   * would abort it) or an unanswered pending question exists. Rows are
   * disabled with a short hint while true.
   */
  catalogPickDisabled?: boolean;
  /**
   * Lucka 3 (ägarbeslut 2026-08-11): reports the wired-list counts on every
   * fetch so `builder-shell-content/` can weave `builtLive`/`builtDemo` into
   * the F3-statusradens framgångstitel — without a second fetch of the same
   * route from `PreviewPanelF3Trigger`.
   */
  onCountsChange?: (counts: DossierOverviewResponse["counts"] | null) => void;
  /**
   * Lucka 2 (ägarbeslut 2026-08-11): vilken version panelens huvudrad
   * beskriver, buren av den befintliga versionslistan (`versionNumber` +
   * `createdAt`) — ingen ny signal.
   */
  activeVersionMeta?: { versionNumber?: number | null; createdAt?: string | Date | null } | null;
}

/**
 * "Version 4 · byggd 14:32" i panelens huvudrad — ersätter raden
 * `Version: N kopplade · M fristående`, som bara dubblerade fliken
 * `Inkopplade (N)` och katalogfiltren utan att säga VILKEN version statusen
 * gäller (lucka 2, ägarbeslut 2026-08-11).
 *
 * `versionId` is a fallback when `meta` lags behind the selected id (common
 * right after `handleDeterministicF3Settled` selects a brand-new F3 version
 * before `mutateVersions()` has put it in `effectiveVersionsList` — Bugbot
 * on this diff). Prefer a short id over a blank header while dossiers for
 * that version are already visible.
 */
export function describeActiveVersionLabel(
  meta: { versionNumber?: number | null; createdAt?: string | Date | null } | null | undefined,
  versionId?: string | null,
): string | null {
  const versionLabel =
    typeof meta?.versionNumber === "number" ? `Version ${meta.versionNumber}` : null;
  let timeLabel: string | null = null;
  if (meta?.createdAt) {
    const date = meta.createdAt instanceof Date ? meta.createdAt : new Date(meta.createdAt);
    if (!Number.isNaN(date.getTime())) {
      // Pin `sv-SE` + 24h so CI (often en-US → "12:32 PM") and local both
      // render the same shape. The UI around this label is Swedish already.
      timeLabel = date.toLocaleTimeString("sv-SE", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
    }
  }
  if (versionLabel && timeLabel) return `${versionLabel} · byggd ${timeLabel}`;
  if (versionLabel) return versionLabel;
  if (timeLabel) return `Byggd ${timeLabel}`;
  const trimmed = typeof versionId === "string" ? versionId.trim() : "";
  if (trimmed) return `Version #${trimmed.slice(0, 6)}`;
  return null;
}

export type PanelTab = "wired" | "catalog";

export const TONE_BADGE_CLASS: Record<DossierStatusDescriptor["tone"], string> = {
  neutral: "border-sky-500/40 bg-sky-500/10 text-sky-200",
  success: "border-emerald-500/40 bg-emerald-500/10 text-emerald-200",
  warning: "border-amber-500/40 bg-amber-500/10 text-amber-200",
  muted: "border-gray-600/50 bg-gray-500/10 text-gray-300",
};

/**
 * Presentation-only heading tooltip. The group buckets rows for reading; it
 * never influences which dossier the pipeline picks (that is the capability).
 */
export const GROUP_HEADING_TITLE =
  "Bara en rubrik för läsbarhet — gruppen påverkar aldrig vilket byggblock som väljs. Det gör funktionen (capability) som briefen ber om.";

/** Amber "Kräver F3" badge — the axis hard/soft does NOT answer. */
export function RequiresF3Badge() {
  const descriptor = describeF3Requirement(true);
  return (
    <Badge
      variant="outline"
      className="shrink-0 border-violet-500/40 bg-violet-500/10 text-[10px] text-violet-200"
      title={descriptor.hint}
    >
      {descriptor.label}
    </Badge>
  );
}

/**
 * The single next action for a wired dossier. Copy is owned by
 * `describeDossierStatus` (hint) plus the existing built-demo / blocked-build
 * sentences — no new status model, no new triggers.
 */
export function describeDossierNextAction(
  entry: DossierOverviewEntry,
  descriptor: DossierStatusDescriptor,
): string | null {
  if (entry.status === "blocked-build") {
    return entry.missingKeys.length > 0
      ? `Lägg till ${entry.missingKeys.join(", ")} innan du kör "Bygg integrationer".`
      : descriptor.hint;
  }
  if (entry.status === "built-demo") {
    const builtDemoKeysNeedingRealValue =
      entry.missingLiveKeys.length === 0
        ? entry.envVars
            .filter(
              (env) =>
                env.required &&
                !env.hasRealValue &&
                (env.enforcement === "build" || env.enforcement === "feature-runtime"),
            )
            .map((env) => env.key)
        : [];
    if (entry.missingLiveKeys.length > 0) {
      return `Demo just nu. Lägg till ${entry.missingLiveKeys.join(", ")} för att gå live.`;
    }
    if (builtDemoKeysNeedingRealValue.length > 0) {
      return `Demo just nu. Lägg till ${builtDemoKeysNeedingRealValue.join(", ")} för att gå live.`;
    }
    return descriptor.hint;
  }
  if (entry.status === "planned" || entry.status === "instruction-selected") {
    return descriptor.hint;
  }
  return null;
}
