"use client";

/**
 * Del 1 av förberedelsen (L5b PR M): byggförvalen, uttryck, inspirationskort
 * och funktionerna. Alla val skrivs till Byggval-storen; panelen har ingen
 * egen state för val. Inget här anropar en modell (kontrakt §8): katalogerna
 * är statiska, och storen speglas till servern av `usePreparation`.
 */
import { useMemo, useState, useSyncExternalStore } from "react";
import type { DesignTheme } from "@/lib/builder/theme-presets";
import {
  DEFAULT_INIT_BUILD_CHOICES,
  editInitBuildChoices,
  getCurrentInitBuildChoices,
  setCurrentInitBuildChoices,
  subscribeInitBuildChoices,
} from "@/lib/builder/init-build-choices";
import { resolveChoiceStates } from "@/lib/builder/preparation/choice-state";
import { toggleDossierExclusion, toggleDossierPick, toggleDossierPrimary } from "@/lib/builder/preparation/dossier-picks";
import { usePreparationCatalogs } from "@/lib/builder/preparation/use-preparation-catalogs";
import { PreviewPanelInitControls } from "@/components/builder/preview-panel/composer/PreviewPanelInitControls";
import { DossierCatalogList, type DossierCatalogClassFilter } from "./DossierCatalogList";
import { InspirationCards } from "./InspirationCards";
import { VariantCards } from "./VariantCards";

export interface PrepFunctionsPartProps {
  /** The panel is open: the catalogs are read only then. */
  active: boolean;
  description: string;
  designTheme?: DesignTheme;
  onDesignThemeChange?: (theme: DesignTheme) => void;
  themeLocked?: boolean;
  /** Choices wait (the build is starting, or another tab's basis must be resolved first). */
  disabled?: boolean;
}

function SectionTitle({ children, hint }: { children: string; hint?: string }) {
  return (
    <div className="mb-2">
      <h3 className="text-foreground text-sm font-semibold tracking-tight">{children}</h3>
      {hint ? <p className="text-muted-foreground mt-0.5 text-xs leading-relaxed">{hint}</p> : null}
    </div>
  );
}

export function PrepFunctionsPart({
  active,
  description,
  designTheme,
  onDesignThemeChange,
  themeLocked = false,
  disabled = false,
}: PrepFunctionsPartProps) {
  const choices = useSyncExternalStore(subscribeInitBuildChoices, getCurrentInitBuildChoices, () => DEFAULT_INIT_BUILD_CHOICES);
  const catalogs = usePreparationCatalogs(active, choices.siteType, choices.variantId);
  const [classFilter, setClassFilter] = useState<DossierCatalogClassFilter>("all");

  const scaffold = catalogs.init?.scaffolds.find((entry) => entry.siteType === choices.siteType) ?? null;
  const variant = scaffold?.variants.find((entry) => entry.id === choices.variantId) ?? null;
  const entries = useMemo(() => catalogs.dossiers?.groups.flatMap((group) => group.dossiers) ?? [], [catalogs.dossiers]);
  const states = useMemo(() => resolveChoiceStates({
    phase: "before-build",
    catalog: entries,
    choices,
    suggestedDossierIds: catalogs.init?.suggestedDossierIds ?? [],
  }), [entries, choices, catalogs.init?.suggestedDossierIds]);
  const counts = useMemo(() => ({
    total: entries.length,
    hard: entries.filter((entry) => entry.class === "hard").length,
    soft: entries.filter((entry) => entry.class === "soft").length,
  }), [entries]);
  const groups = useMemo(() => {
    if (!catalogs.dossiers) return [];
    const suggested = new Set(catalogs.init?.suggestedDossierIds ?? []);
    const visible = (dossierClass: "hard" | "soft") => classFilter === "all" || dossierClass === classFilter;
    const suggestedEntries = entries.filter((entry) => suggested.has(entry.id) && visible(entry.class));
    const rest = catalogs.dossiers.groups
      .map((group) => ({
        ...group,
        dossiers: group.dossiers.filter((entry) => !suggested.has(entry.id) && visible(entry.class)),
      }))
      .filter((group) => group.dossiers.length > 0);
    return suggestedEntries.length > 0
      ? [{ id: "preparation-suggestions", label: "Förslag för sidans upplägg", dossiers: suggestedEntries }, ...rest]
      : rest;
  }, [catalogs.dossiers, catalogs.init?.suggestedDossierIds, classFilter, entries]);
  const alternativesById = useMemo(() => new Map(states.map((state) => [state.id, state.alternatives])), [states]);

  const edit = (next: (current: typeof choices) => typeof choices) => {
    if (disabled) return;
    setCurrentInitBuildChoices(next(getCurrentInitBuildChoices()));
  };

  return (
    <div className="space-y-6">
      <PreviewPanelInitControls
        designTheme={designTheme}
        onDesignThemeChange={onDesignThemeChange}
        themeLocked={themeLocked || disabled}
        description={description}
      />

      <section aria-label="Uttryck och inspiration">
        <SectionTitle
          hint={choices.siteType === "auto"
            ? "Välj typ av sajt under Fler byggval så visas uttrycken för den."
            : "Välj ett uttryck om du vill. Utan val väljer AI."}
        >
          Uttryck
        </SectionTitle>
        {scaffold ? (
          <VariantCards
            variants={scaffold.variants}
            selectedId={choices.variantId}
            disabled={disabled}
            onSelect={(variantId) => edit((current) => editInitBuildChoices(current, { variantId }))}
          />
        ) : null}
        {variant ? (
          <div className="mt-4">
            <SectionTitle hint="Ett kort ger bygget en förebild. Korten hör till uttrycket du valt.">
              Inspiration
            </SectionTitle>
            <InspirationCards
              cards={variant.cards}
              selectedId={choices.inspirationTemplateId}
              disabled={disabled}
              onSelect={(templateId) => edit((current) => {
                // Only the chosen variant's own cards; the store's rule drops a card with its variant.
                if (templateId && !variant.cards.some((card) => card.templateId === templateId)) return current;
                return editInitBuildChoices(current, { inspirationTemplateId: templateId });
              })}
            />
          </div>
        ) : null}
      </section>

      <section aria-label="Funktioner">
        <SectionTitle hint="Välj det sajten ska kunna. Välj bort det som inte ska med. Ett förslag är aldrig ett val.">
          Funktioner
        </SectionTitle>
        <div className="border-border/60 rounded-lg border">
          <DossierCatalogList
            catalog={catalogs.dossiers}
            loading={catalogs.loading}
            error={catalogs.error}
            onRetry={catalogs.retry}
            classFilter={classFilter}
            onClassFilterChange={setClassFilter}
            counts={counts}
            groups={groups}
            pickDisabled={disabled}
            states={states}
            onToggle={(id) => edit((current) => toggleDossierPick(current, id, alternativesById.get(id)))}
            onExclude={(id) => edit((current) => toggleDossierExclusion(current, id))}
            onPrimary={(id) => edit((current) => toggleDossierPrimary(current, id))}
          />
        </div>
      </section>
    </div>
  );
}
