"use client";

/**
 * The building-block catalog as one list (L5a PR L): Byggblock after the
 * build and the preparation before it draw the same rows.
 *
 * The list owns no choice. What a row is (picked, suggested, excluded, …)
 * comes from `resolveChoiceStates`, whose input differs on purpose: before
 * the build the Byggval store, after it the version's overview. Byggblock
 * passes no states today, so its rows look and act as before.
 */
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { describeDossierClass } from "@/lib/builder/dossier-axes";
import type { DossierCatalogEntry, DossierCatalogResponse } from "@/lib/builder/dossier-catalog";
import type { ChoiceDisplayState, ChoiceState } from "@/lib/builder/preparation/choice-state";
import { cn } from "@/lib/utils";
import { GROUP_HEADING_TITLE, RequiresF3Badge } from "@/components/builder/preview-panel/dossiers/dossiers-shared";

export type DossierCatalogClassFilter = "all" | DossierCatalogEntry["class"];

export type DossierCatalogListGroup = { id: string; label: string; dossiers: DossierCatalogEntry[] };

/** One word per state a row can show; «available» shows none. */
export const CHOICE_STATE_LABELS: Record<Exclude<ChoiceDisplayState, "available">, string> = {
  configured: "Konfigurerad",
  mounted: "Monterad",
  "code-added": "Kod tillagd",
  planned: "Planerad",
  selected: "Vald",
  excluded: "Bortvald",
  deferred: "Senare",
  suggested: "Föreslagen",
};

export interface DossierCatalogListProps {
  catalog: DossierCatalogResponse | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  classFilter: DossierCatalogClassFilter;
  onClassFilterChange: (filter: DossierCatalogClassFilter) => void;
  counts: { total: number; hard: number; soft: number };
  /** The groups to draw, already filtered and ordered by the caller. */
  groups: readonly DossierCatalogListGroup[];
  /** Byggblock: a click on a row stages that block. */
  onPick?: (entry: DossierCatalogEntry) => void;
  pickDisabled: boolean;
  pickTitle?: (entry: DossierCatalogEntry) => string | undefined;
  /** One state per row from `resolveChoiceStates`. Without it a row shows no state. */
  states?: readonly ChoiceState[];
  /** The preparation (PR M): a click on a row picks or unpicks the block. Wins over `onPick`. */
  onToggle?: (id: string) => void;
  /** Adds «Välj bort» per row: the block is kept out of the build (or back in). */
  onExclude?: (id: string) => void;
  /** Adds «Huvudknapp» to a picked row: the homepage's main call to action points there. */
  onPrimary?: (id: string) => void;
}

export function DossierCatalogList({
  catalog,
  loading,
  error,
  onRetry,
  classFilter,
  onClassFilterChange,
  counts,
  groups,
  onPick,
  pickDisabled,
  pickTitle,
  states,
  onToggle,
  onExclude,
  onPrimary,
}: DossierCatalogListProps) {
  const stateById = states ? new Map(states.map((state) => [state.id, state])) : null;
  return (
    <div className="p-4">
      {catalog && catalog.groups.length > 0 ? (
        <div
          role="group"
          aria-label="Filtrera katalogen"
          className="mb-3 flex flex-wrap items-center gap-1.5"
        >
          <Button
            type="button"
            size="xs"
            variant={classFilter === "all" ? "secondary" : "ghost"}
            className="h-7 px-2.5 text-xs"
            aria-pressed={classFilter === "all"}
            onClick={() => onClassFilterChange("all")}
          >
            Alla ({counts.total})
          </Button>
          <Button
            type="button"
            size="xs"
            variant={classFilter === "hard" ? "secondary" : "ghost"}
            className="h-7 px-2.5 text-xs"
            aria-pressed={classFilter === "hard"}
            onClick={() => onClassFilterChange("hard")}
          >
            {describeDossierClass("hard").label} ({counts.hard})
          </Button>
          <Button
            type="button"
            size="xs"
            variant={classFilter === "soft" ? "secondary" : "ghost"}
            className="h-7 px-2.5 text-xs"
            aria-pressed={classFilter === "soft"}
            onClick={() => onClassFilterChange("soft")}
          >
            {describeDossierClass("soft").label} ({counts.soft})
          </Button>
        </div>
      ) : null}
      {loading && !catalog ? (
        <div className="flex items-center gap-2 py-4 text-xs text-gray-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          Läser katalogen…
        </div>
      ) : error ? (
        <div className="space-y-2 py-4">
          <p className="text-xs text-rose-300">{error}</p>
          <Button
            size="sm"
            variant="secondary"
            className="h-8 px-3 text-xs"
            onClick={onRetry}
          >
            Försök igen
          </Button>
        </div>
      ) : catalog && catalog.groups.length === 0 ? (
        <p className="py-4 text-xs text-gray-400">Katalogen är tom.</p>
      ) : catalog && groups.length === 0 ? (
        <p className="py-4 text-xs text-gray-400">
          Inga {classFilter === "hard" ? "kopplade" : "fristående"} byggblock i
          katalogen.
        </p>
      ) : (
        <div className="space-y-5">
          {groups.map((group) => (
            <div key={group.id} className="space-y-2">
              <p
                className="px-0.5 text-xs font-medium tracking-wide text-gray-500 uppercase"
                title={GROUP_HEADING_TITLE}
              >
                {group.label}
              </p>
              <ul className="space-y-2">
                {group.dossiers.map((entry) => {
                  const state = stateById?.get(entry.id);
                  return (
                    <li key={entry.id}>
                      <button
                        type="button"
                        onClick={() => (onToggle ? onToggle(entry.id) : onPick?.(entry))}
                        disabled={pickDisabled}
                        title={pickTitle?.(entry)}
                        aria-pressed={state ? state.selected : undefined}
                        className="flex w-full items-start gap-3 rounded-lg border border-gray-800 bg-black/20 px-3 py-3 text-left hover:bg-gray-800/40 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-gray-100">
                              {entry.label}
                            </span>
                            <Badge
                              variant="outline"
                              className={cn(
                                "shrink-0 text-[10px]",
                                entry.class === "hard"
                                  ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                                  : "border-gray-600/50 bg-gray-500/10 text-gray-300",
                              )}
                              title={describeDossierClass(entry.class).hint}
                            >
                              {describeDossierClass(entry.class).label}
                            </Badge>
                            {entry.requiresF3 ? <RequiresF3Badge /> : null}
                            {state && state.display !== "available" ? (
                              <Badge
                                variant="outline"
                                data-choice-state={state.display}
                                className="shrink-0 border-sky-500/40 bg-sky-500/10 text-[10px] text-sky-200"
                              >
                                {CHOICE_STATE_LABELS[state.display]}
                              </Badge>
                            ) : null}
                          </span>
                          <span className="mt-1 block text-xs leading-relaxed text-gray-500">
                            {entry.summarySv ?? entry.summary}
                          </span>
                        </span>
                      </button>
                      {(onExclude || (onPrimary && state?.selected)) ? (
                        <div className="mt-1 flex flex-wrap gap-1 pl-1">
                          {onPrimary && state?.selected ? (
                            <Button
                              type="button"
                              size="xs"
                              variant={state.primary ? "secondary" : "ghost"}
                              className="h-7 px-2 text-xs"
                              aria-pressed={state.primary}
                              disabled={pickDisabled}
                              onClick={() => onPrimary(entry.id)}
                            >
                              Huvudknapp{" "}
                              <span className="sr-only">till {entry.label}</span>
                            </Button>
                          ) : null}
                          {onExclude ? (
                            <Button
                              type="button"
                              size="xs"
                              variant={state?.excluded ? "secondary" : "ghost"}
                              className="h-7 px-2 text-xs"
                              aria-pressed={Boolean(state?.excluded)}
                              disabled={pickDisabled}
                              onClick={() => onExclude(entry.id)}
                            >
                              Välj bort{" "}
                              <span className="sr-only">{entry.label}</span>
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
