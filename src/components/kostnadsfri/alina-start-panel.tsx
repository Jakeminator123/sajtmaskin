"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { ALINA_PANEL_LABEL, AlinaCubeMark } from "./alina-cube";
import { AlinaPortrait } from "./alina-portrait";

/**
 * Alinas små ark på förslagssidan i direktlänksflödet: medan sidans tillstånd
 * hämtas, vid återbesök när sajten redan ligger i byggaren, och knappen som
 * leder tillbaka till kuben. Frågorna, stilen och ritningen ligger på kuben
 * (`alina-cube.tsx`).
 *
 * På mobil är arket ett bottenark som aldrig täcker hela förslaget; från `sm`
 * är det ett kort i hörnet.
 */

const focus =
  "focus-visible:ring-2 focus-visible:ring-brand-teal focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950 focus-visible:outline-none";
// 44 px tryckyta på mobil, som resten av förslagssidan.
const tap = "max-sm:min-h-11";
const primary = `rounded-full bg-brand-teal px-5 py-2 text-sm font-semibold text-zinc-950 hover:bg-brand-teal/90 disabled:opacity-60 ${tap} ${focus}`;
const secondary = `rounded-full border border-zinc-600 px-4 py-2 text-sm font-medium hover:bg-zinc-800 disabled:opacity-50 ${tap} ${focus}`;
const bubble = "rounded-2xl rounded-tl-sm bg-zinc-900 px-3 py-2 text-sm text-zinc-100";

function AlinaSheet({ children }: { children: ReactNode }) {
  return (
    <aside
      aria-label={ALINA_PANEL_LABEL}
      data-testid="alina-start-panel"
      className="absolute inset-x-0 bottom-0 z-10 flex max-h-[40dvh] flex-col gap-3 overflow-y-auto overscroll-contain rounded-t-2xl border border-zinc-700 bg-zinc-950 p-4 text-zinc-100 shadow-2xl sm:inset-x-auto sm:right-4 sm:bottom-4 sm:max-h-[calc(100%-2rem)] sm:w-[24rem] sm:rounded-2xl"
    >
      <div className="flex items-center gap-2.5">
        <AlinaPortrait />
        <div className="min-w-0 leading-tight">
          <p className="text-sm font-semibold">Alina</p>
          <p className="text-xs text-zinc-400">Sajtmaskins sajtagent</p>
        </div>
      </div>
      {children}
    </aside>
  );
}

/**
 * Innan sidans tillstånd har kommit: inget blinkar, Alina skriver. Vid återbesök
 * när bygget redan finns står byggarens egen text här medan sidan går vidare dit.
 */
export function AlinaWaiting({ text = "Alina skriver …" }: { text?: string }) {
  return (
    <AlinaSheet>
      <p role="status" className="fx-shimmer-text text-sm">
        {text}
      </p>
    </AlinaSheet>
  );
}

/**
 * Sajten ligger redan i byggaren: inga frågor, en tydlig väg in. «Välkommen
 * tillbaka» bara när `knownBrowser` är sann, alltså när den här webbläsaren själv
 * har startat förslaget eller byggaren (serverns `canEdit`). Markören för byggaren
 * hör till sidan, inte till besökaren: den som öppnar mejllänken första gången
 * efter en kollega får den neutrala texten.
 */
export function AlinaReturning({
  companyName,
  knownBrowser,
  busy,
  error,
  onContinue,
  onDismiss,
}: {
  companyName: string;
  knownBrowser: boolean;
  busy: boolean;
  error?: string;
  onContinue: () => void;
  onDismiss: () => void;
}) {
  return (
    <AlinaSheet>
      <p aria-live="polite" className={bubble}>
        {knownBrowser
          ? `Välkommen tillbaka. Sajten för ${companyName} ligger i byggaren och väntar på er.`
          : `Sajten för ${companyName} är byggd och väntar på er i byggaren.`}
      </p>
      {error ? (
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={primary} onClick={onContinue} disabled={busy}>
          {busy ? "Öppnar byggaren …" : knownBrowser ? "Fortsätt där ni slutade" : "Öppna sajten i byggaren"}
        </button>
        <button type="button" className={secondary} onClick={onDismiss} disabled={busy}>
          Titta på utkastet
        </button>
      </div>
    </AlinaSheet>
  );
}

/** Kvar när kunden tittar på utkastet: kuben ihopvikt, ett tryck bort. */
export function AlinaReturnButton({ onReturn }: { onReturn: () => void }) {
  // It replaces the cube whose button had focus, so focus moves here instead of to <body>.
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <button
      ref={ref}
      type="button"
      onClick={onReturn}
      className={`fx-fade-in absolute right-3 bottom-3 z-10 inline-flex items-center gap-3 rounded-2xl border border-zinc-700 bg-zinc-950 py-2 pr-4 pl-3 text-sm font-medium text-zinc-100 shadow-2xl hover:bg-zinc-900 sm:right-4 sm:bottom-4 ${tap} ${focus}`}
    >
      <AlinaCubeMark size={32} />
      Tillbaka till Alina
    </button>
  );
}
