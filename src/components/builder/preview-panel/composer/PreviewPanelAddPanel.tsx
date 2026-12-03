"use client";

import { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { Search, Sparkles, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ShadcnInsertHandler, ShadcnPlacementPicker } from "@/lib/builder/shadcn-insert";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PreviewPanelBrowseGallery } from "./PreviewPanelBrowseGallery";
import { PreviewPanelProposeTab } from "./PreviewPanelProposeTab";

/**
 * "Lägg till"-ytan — tabbad vänsterkolumn i buildern (alltid på).
 *
 * Flikar:
 * - **Föreslå** (standard) — sektionschip eller fritext → förslagsytan med
 *   registerblock (`PreviewPanelProposeTab`). Fritexten går till Sajtagenten
 *   när den finns; ett val blir en byggorder via builderbryggan.
 * - **Bläddra** — teaser i asiden + overlay-galleri (shadcn/ui + Marknadsblock);
 *   kortval → stäng overlay → `onPickPlacement` → `onInsertShadcnItem`
 *   (own-engine-lane v1, se `shadcn-insert.ts`). Galleriet ritas aldrig i
 *   den 280 px smala asiden — kategorichips + rutnät kräver overlay-ytan.
 */

type AddPanelTab = "propose" | "browse";

interface PreviewPanelAddPanelProps {
  disabled?: boolean;
  /** Sidan som visas i previewn; förslagen gäller den. */
  currentRoute?: string | null;
  /**
   * Insättnings-lane v1: valt kort i Bläddra skickas som välformat prompt-
   * meddelande genom befintliga sendMessage/own-engine-vägen. Saknas
   * callbacken är insättningsknapparna disabled (read-only-läge).
   */
  onInsertShadcnItem?: ShadcnInsertHandler;
  /** Klick-väg: befintligt placeringsläge innan insättning (Esc → avbryt). */
  onPickPlacement?: ShadcnPlacementPicker;
}

const TABS: {
  id: AddPanelTab;
  label: string;
  icon: typeof Search;
}[] = [
  { id: "propose", label: "Föreslå", icon: Sparkles },
  { id: "browse", label: "Bläddra", icon: Search },
];

export function PreviewPanelAddPanel({
  disabled,
  currentRoute,
  onInsertShadcnItem,
  onPickPlacement,
}: PreviewPanelAddPanelProps) {
  const [activeTab, setActiveTab] = useState<AddPanelTab>("propose");
  const [browseOpen, setBrowseOpen] = useState(false);

  const closeBrowseOverlay = useCallback(() => {
    // Synkron stängning så overlayn hinner få `data-state="closed"` innan
    // placeringsläget lyssnar. Exit-animationen äter inte klick:
    // `pointer-events-none` på stängd dialog + PreviewPanel ignorerar den ytan.
    flushSync(() => setBrowseOpen(false));
  }, []);

  const handleSelectTab = useCallback((tab: AddPanelTab) => {
    setActiveTab(tab);
    if (tab !== "browse") setBrowseOpen(false);
  }, []);

  return (
    <aside
      className="flex w-[280px] shrink-0 flex-col border-r border-violet-900/50 bg-zinc-950/95"
      aria-label="Lägg till"
    >
      <div className="border-b border-violet-900/40 px-3 py-2">
        <p className="text-[11px] font-medium text-violet-100">Lägg till i sajten</p>
        <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">
          Låt Sajtmaskin föreslå block, eller bläddra själv i galleriet.
        </p>
      </div>
      <div
        className="flex items-center gap-1 border-b border-violet-900/40 px-2 py-2"
        role="tablist"
        aria-label="Lägg till-flikar"
      >
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => handleSelectTab(tab.id)}
              className={cn(
                "flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition",
                isActive
                  ? "bg-violet-900/45 text-violet-100"
                  : "text-zinc-400 hover:bg-violet-950/40 hover:text-violet-200",
              )}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden />
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === "propose" ? (
        <PreviewPanelProposeTab disabled={disabled} currentRoute={currentRoute} />
      ) : (
        <BrowseTeaser disabled={disabled} onOpen={() => setBrowseOpen(true)} />
      )}

      <Dialog open={browseOpen} onOpenChange={setBrowseOpen}>
        <DialogContent
          showCloseButton={false}
          className="flex h-[80vh] max-h-[80vh] w-full max-w-4xl flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl"
        >
          <DialogHeader className="shrink-0 space-y-1 border-b border-violet-900/40 px-4 py-3 pr-12 text-left">
            <DialogTitle className="text-sm text-violet-100">Bläddra bland block</DialogTitle>
            <DialogDescription className="text-[11px] text-zinc-500">
              Sök, filtrera och lägg till shadcn/ui eller Marknadsblock i sajten.
            </DialogDescription>
          </DialogHeader>
          <DialogClose className="absolute top-3.5 right-3 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden">
            <X className="h-4 w-4" aria-hidden />
            <span className="sr-only">Stäng</span>
          </DialogClose>
          <PreviewPanelBrowseGallery
            disabled={disabled}
            onInsertItem={onInsertShadcnItem}
            onPickPlacement={onPickPlacement}
            onCloseBeforeInsert={closeBrowseOverlay}
          />
        </DialogContent>
      </Dialog>
    </aside>
  );
}

/** Kort aside-yta — hela galleriet lever i overlayn, inte i 280 px. */
function BrowseTeaser({
  disabled,
  onOpen,
}: {
  disabled?: boolean;
  onOpen: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 py-8 text-center">
      <Search className="h-6 w-6 text-zinc-600" aria-hidden />
      <p className="text-[12px] font-medium text-violet-200/80">Bläddra bland block</p>
      <p className="text-[11px] leading-snug text-zinc-500">
        shadcn/ui och Marknadsblock öppnas i ett större fönster så kategorier och resultat ryms
        på skärmen.
      </p>
      <button
        type="button"
        onClick={onOpen}
        disabled={disabled}
        className="rounded-md border border-violet-800/60 bg-violet-950/30 px-3 py-1.5 text-[11px] font-medium text-violet-200 transition hover:bg-violet-900/40 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Öppna galleri
      </button>
    </div>
  );
}
