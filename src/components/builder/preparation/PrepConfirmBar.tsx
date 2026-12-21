"use client";

/**
 * «Bekräfta och bygg» (L5b PR M, kontrakt §3.2). Sparar det som väntar,
 * bekräftar den sparade revisionen, visar kapacitetsbeskedet när servern
 * svarar 422 och startar sedan bygget från den bekräftade revisionen. Att
 * bekräfta är gratis och anropar ingen modell; bara starten kostar.
 *
 * Serverns nej till starten (#2251) kommer tillbaka hit som `refusal` och
 * säger vad kunden kan göra. Inget startas om av sig självt, och ett redan
 * startat bygge öppnas bara när kunden väljer det.
 */
import { useRef, useState } from "react";
import { ArrowRight, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PreparationStartRefusal } from "@/lib/builder/preparation/preparation-session";
import type { CapacityReport } from "@/lib/builder/preparation/types";
import type { PreparationController } from "@/lib/builder/preparation/use-preparation";
import { CapacityNotice, capacityNeedsChanges } from "./CapacityNotice";

/**
 * What the customer reads for each refusal of the start (#2251, #2260). A new
 * confirmation is free and is always the next step: it also releases a
 * confirmation whose build died. A build the customer stopped holds the
 * basis until it has ended on the server, so that case says how long. None
 * of these refusals charges anything (the server writes no receipt).
 */
export function describeStartRefusal(refusal: PreparationStartRefusal): string {
  switch (refusal.reason) {
    case "preparation_already_started":
      // Company facts live on the project, not in the basis: changing them alone is no new basis (#2255 N3).
      return "Bygget har redan startat från det här underlaget. Öppna bygget. Vill du bygga en gång till: ändra ett val, " +
        "ett krav eller beskrivningen och bekräfta igen. Ändrade företagsuppgifter räcker inte. Ett avbrutet bygge " +
        "avslutas först på servern, vilket kan ta upp till cirka 20 minuter.";
    case "preparation_not_latest":
      return "Underlaget har bekräftats på nytt sedan du tryckte, till exempel i en annan flik. Läs igenom det och " +
        "bekräfta igen, så byggs det senaste. Inget har dragits.";
    case "preparation_sources_changed":
      return "Några block i skissen har uppdaterats sedan du bekräftade. Bekräfta igen, så byggs de nya versionerna. " +
        "Det är gratis och inget har dragits.";
    case "preparation_sources_unreadable":
      return "Vi kunde inte hämta skissens block just nu. Felet är vårt och inget har dragits. Vänta en stund och " +
        "tryck sedan på «Bekräfta igen och bygg».";
    case "preparation_sketch_rejected":
      return refusal.items && refusal.items.length > 0
        ? "Skissen kan inte byggas som den är. Ändra det som står nedan och bekräfta igen. Inget har dragits."
        : "Skissen kan inte byggas som den är. Ändra skissen och bekräfta igen. Inget har dragits.";
    case "preparation_unconfirmed_changes":
    case "preparation_facts_changed":
    case "preparation_not_found":
      return "Underlaget har ändrats sedan bekräftelsen. Läs igenom det och bekräfta igen.";
    default:
      return refusal.message;
  }
}

/** The plan's own lines for a sketch it refused (#2260 N3): what the customer changes. */
function refusalItems(refusal: PreparationStartRefusal | null): string[] {
  return refusal?.reason === "preparation_sketch_rejected" ? (refusal.items ?? []).slice(0, 10) : [];
}

export interface PrepConfirmBarProps {
  sketchNotice?: string | null;
  pendingPhotos?: boolean;
  pendingAddress?: boolean;
  controller: Pick<PreparationController, "confirm" | "saveNow" | "status" | "revision" | "dirty">;
  /** The composer can start a build now (the bridge's `startPrepared`). */
  canStart: boolean;
  /** Writes the composer's text and the palette into the basis before it is saved and confirmed. */
  syncBeforeConfirm: () => void;
  onStart: (revision: number) => void;
  refusal: PreparationStartRefusal | null;
  onRefusalSeen: () => void;
  /** The build is starting: nothing more to click. */
  starting: boolean;
  /** The level the build runs on, as the composer names it (Låg, Mellan, Hög …); `null` when unknown. */
  tierLabel?: string | null;
  /** The panel locks its parts while the confirmation runs (review F-A). */
  onBusyChange?: (busy: boolean) => void;
  /**
   * #2256: the confirmation says this revision already builds or was built.
   * The panel shows it as the start's own refusal (a link, no new reading).
   */
  onAlreadyStarted?: (refusal: { message: string; startedBy: string | null }) => Promise<void>;
}

/** #2256: the sketch's sources could not be read; nothing was confirmed and nothing is charged. */
export function describeSourcesUnreadable(items: string[]): string {
  const parts = items.length > 0 ? ` Det gäller ${items.slice(0, 5).join(", ")}${items.length > 5 ? " med flera" : ""}.` : "";
  return `Skissens delar kunde inte hämtas just nu, så inget bekräftades.${parts} Försök igen om en stund.`;
}

export function PrepConfirmBar({
  sketchNotice,
  pendingPhotos = false,
  pendingAddress = false,
  controller,
  canStart,
  syncBeforeConfirm,
  onStart,
  refusal,
  onRefusalSeen,
  starting,
  tierLabel = null,
  onBusyChange,
  onAlreadyStarted,
}: PrepConfirmBarProps) {
  const [busy, setBusy] = useState(false);
  // A second click before the re-render still finds the first one running.
  const busyRef = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  const [capacity, setCapacity] = useState<CapacityReport | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);

  // A notice belongs to the basis it was given for: the customer's next change
  // drops it, and the next confirmation asks again (set during render, React's
  // pattern for state that follows a prop).
  if (capacity && controller.dirty && !busy) setCapacity(null);
  const shownCapacity = controller.dirty ? null : capacity;
  const refusalText = refusal ? describeStartRefusal(refusal) : null;
  const items = refusalItems(refusal);
  const blockedByCapacity = shownCapacity ? capacityNeedsChanges(shownCapacity) || !acknowledged : false;
  const stale = controller.status === "stale";
  const disabled = busy || starting || !canStart || stale || blockedByCapacity || pendingPhotos || pendingAddress || Boolean(sketchNotice);

  const confirmAndBuild = async () => {
    if (busyRef.current || pendingPhotos || pendingAddress || sketchNotice) return;
    busyRef.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setMessage(null);
    onRefusalSeen();
    try {
      syncBeforeConfirm();
      await controller.saveNow();
      const result = await controller.confirm(shownCapacity && acknowledged ? shownCapacity.digest : undefined);
      if (result.ok) {
        setCapacity(null);
        onStart(result.confirmed.revision);
        return;
      }
      if (result.reason === "capacity") {
        setCapacity(result.capacity);
        setAcknowledged(false);
        return;
      }
      if (result.reason === "already_started") {
        if (onAlreadyStarted) await onAlreadyStarted({ message: result.message, startedBy: result.startedBy });
        else setMessage(result.message);
        return;
      }
      if (result.reason === "sources_unreadable") {
        setMessage(describeSourcesUnreadable(result.items));
        return;
      }
      setMessage(result.reason === "stale"
        ? "Underlaget ändrades medan du bekräftade. Läs igenom det och bekräfta igen."
        : result.message);
    } finally {
      busyRef.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  };

  const label = starting ? "Bygget startar…" : refusal ? "Bekräfta igen och bygg" : "Bekräfta och bygg";

  return (
    <div className="bg-card border-border/60 sticky -bottom-4 mt-4 space-y-2 border-t pt-3 pb-4">
      {shownCapacity ? (
        <CapacityNotice
          capacity={shownCapacity}
          acknowledged={acknowledged}
          onAcknowledgedChange={setAcknowledged}
          disabled={busy || starting}
        />
      ) : null}
      {refusalText ? (
        <div role="alert" className="space-y-1.5">
          <p className="text-xs leading-relaxed text-amber-200">{refusalText}</p>
          {items.length > 0 ? (
            <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-amber-100">
              {items.map((item, index) => <li key={`${index}:${item}`} className="break-words">{item}</li>)}
            </ul>
          ) : null}
          {refusal?.chatHref ? (
            <Button asChild size="xs" variant="outline">
              <a href={refusal.chatHref}>Öppna bygget</a>
            </Button>
          ) : null}
        </div>
      ) : null}
      {message ? <p role="alert" className="text-xs leading-relaxed text-rose-300">{message}</p> : null}
      {!canStart && !starting ? (
        <p className="text-muted-foreground text-xs leading-relaxed">
          Skriv vad du vill bygga i chatten först. Texten följer med i underlaget.
        </p>
      ) : null}
      {sketchNotice && <p role="status" className="text-xs">{sketchNotice}</p>}
      {pendingPhotos && <p className="text-xs">Godkänn eller avmarkera bilderna innan du bygger.</p>}
      <Button type="button" className="w-full" disabled={disabled} onClick={() => void confirmAndBuild()}>
        {busy || starting ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
        {label}
        {busy || starting ? null : <ArrowRight className="size-4" aria-hidden="true" />}
      </Button>
      <p className="text-muted-foreground text-center text-[11px] leading-snug">
        {tierLabel ? <>Bygget körs på nivån {tierLabel}, som du väljer i chatten. </> : null}
        Att bekräfta är gratis. Bygget kostar som vanligt när det startar.
      </p>
    </div>
  );
}
