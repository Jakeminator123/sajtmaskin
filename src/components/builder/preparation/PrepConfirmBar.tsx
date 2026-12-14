"use client";

/**
 * «Bekräfta och bygg» (L5b PR M, kontrakt §3.2). Sparar det som väntar,
 * bekräftar den sparade revisionen, visar kapacitetsbeskedet när servern
 * svarar 422 och startar sedan bygget från den bekräftade revisionen. Att
 * bekräfta är gratis och anropar ingen modell; bara starten kostar.
 *
 * Serverns nej till starten (#2251) kommer tillbaka hit som `refusal` och
 * säger vad kunden kan göra. Inget startas om av sig självt.
 */
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PreparationStartRefusal } from "@/lib/builder/preparation/preparation-session";
import type { CapacityReport } from "@/lib/builder/preparation/types";
import type { PreparationController } from "@/lib/builder/preparation/use-preparation";
import { CapacityNotice, capacityNeedsChanges } from "./CapacityNotice";

/** What the customer reads for each refusal of the start, and whether a new confirmation helps. */
export function describeStartRefusal(refusal: PreparationStartRefusal): { text: string; reconfirm: boolean } {
  switch (refusal.reason) {
    case "preparation_already_started":
      return {
        text: refusal.chatId
          ? "Bygget har redan startats."
          : "Ett bygge från den här bekräftelsen har redan startats. Har det avbrutits kan det dröja några sekunder innan det släpper. Bekräfta igen om du vill bygga på nytt.",
        reconfirm: !refusal.chatId,
      };
    case "preparation_unconfirmed_changes":
    case "preparation_not_latest":
    case "preparation_facts_changed":
    case "preparation_not_found":
      return { text: "Underlaget har ändrats sedan bekräftelsen. Läs igenom det och bekräfta igen.", reconfirm: true };
    default:
      return { text: refusal.message, reconfirm: true };
  }
}

export interface PrepConfirmBarProps {
  controller: Pick<PreparationController, "confirm" | "saveNow" | "status" | "revision" | "dirty">;
  /** The composer can start a build now (the bridge's `start`). */
  canStart: boolean;
  /** Writes the composer's text and the palette into the basis before it is saved and confirmed. */
  syncBeforeConfirm: () => void;
  onStart: (revision: number) => void;
  refusal: PreparationStartRefusal | null;
  onRefusalSeen: () => void;
  /** The build is starting: nothing more to click. */
  starting: boolean;
}

export function PrepConfirmBar({
  controller,
  canStart,
  syncBeforeConfirm,
  onStart,
  refusal,
  onRefusalSeen,
  starting,
}: PrepConfirmBarProps) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [capacity, setCapacity] = useState<{ report: CapacityReport; revision: number | null } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  // The revision after the confirm's own save: the props of the click's render are older.
  const revisionRef = useRef(controller.revision);
  useEffect(() => {
    revisionRef.current = controller.revision;
  });

  // A notice belongs to the revision it was given for; a new change asks again.
  const shownCapacity = capacity && capacity.revision === controller.revision && !controller.dirty ? capacity.report : null;
  const refusalText = refusal ? describeStartRefusal(refusal) : null;
  const blockedByCapacity = shownCapacity ? capacityNeedsChanges(shownCapacity) || !acknowledged : false;
  const stale = controller.status === "stale";
  const disabled = busy || starting || !canStart || stale || blockedByCapacity;

  const confirmAndBuild = async () => {
    setBusy(true);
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
        setCapacity({ report: result.capacity, revision: revisionRef.current });
        setAcknowledged(false);
        return;
      }
      setMessage(result.reason === "stale"
        ? "Underlaget ändrades medan du bekräftade. Läs igenom det och bekräfta igen."
        : result.message);
    } finally {
      setBusy(false);
    }
  };

  const label = starting ? "Bygget startar…" : refusalText?.reconfirm ? "Bekräfta igen och bygg" : "Bekräfta och bygg";

  return (
    <div className="bg-card border-border/60 sticky bottom-0 mt-4 space-y-2 border-t pt-3 pb-1">
      {shownCapacity ? (
        <CapacityNotice
          capacity={shownCapacity}
          acknowledged={acknowledged}
          onAcknowledgedChange={setAcknowledged}
          disabled={busy || starting}
        />
      ) : null}
      {refusalText ? (
        <p role="alert" className="text-xs leading-relaxed text-amber-200">{refusalText.text}</p>
      ) : null}
      {message ? <p role="alert" className="text-xs leading-relaxed text-rose-300">{message}</p> : null}
      {!canStart && !starting ? (
        <p className="text-muted-foreground text-xs leading-relaxed">
          Skriv vad du vill bygga i chatten först. Texten följer med i underlaget.
        </p>
      ) : null}
      <Button type="button" className="w-full" disabled={disabled} onClick={() => void confirmAndBuild()}>
        {busy || starting ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
        {label}
        {busy || starting ? null : <ArrowRight className="size-4" aria-hidden="true" />}
      </Button>
      <p className="text-muted-foreground text-center text-[11px] leading-snug">
        Att bekräfta är gratis. Bygget kostar som vanligt när det startar.
      </p>
    </div>
  );
}
