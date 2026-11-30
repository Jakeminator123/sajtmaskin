"use client";
import { useEffect, useRef, useState } from "react";
import type { AdviceCard, AdviceStage } from "@/lib/openclaw/alina-advice";
import { useDemoWorkspace } from "../../_components/demo-session";
import { requestDemoAlina } from "../../_lib/alina-request";
import type { CanvasRequest } from "./session-types";

export function AlinaChoice({
  stage,
  input,
  onApply,
}: {
  stage: AdviceStage;
  input: CanvasRequest;
  onApply: (id: string) => void;
}) {
  const { alinaRun } = useDemoWorkspace();
  const [cards, setCards] = useState<AdviceCard[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  if ((stage === "scaffold" && input.scaffoldId) || (stage === "variant" && input.variantId))
    return <p className="init-note">Ditt manuella val är sparat i sidplanen.</p>;
  async function ask() {
    if (pending.current) return;
    const controller = new AbortController();
    const run = alinaRun.current;
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      const res = await requestDemoAlina(
        "/api/demo/alina/advice",
        { stage, input },
        run,
        controller.signal,
      );
      if (!res.ok) throw Error();
      const data = await res.json();
      if (controller.signal.aborted || alinaRun.current !== run) return;
      setCards(data.choices);
    } catch {
      if (!controller.signal.aborted && alinaRun.current === run)
        setError("Alina kunde inte lämna råd. Du kan välja själv.");
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <section className="init-group" aria-label="Alinas råd">
      {cards === null && (
        <button type="button" className="sf-action" disabled={busy} onClick={ask}>
          {busy
            ? "Alina läser beställningen…"
            : "Fråga Alina om " +
              { scaffold: "sidans upplägg", dossiers: "funktioner", variant: "stilen" }[stage]}
        </button>
      )}
      <div aria-live="polite">
        {error && <p>{error}</p>}
        {cards?.length === 0 && (
          <p>Alina har inget särskilt förslag för den här beställningen. Välj själv nedan.</p>
        )}
        {cards?.map((card, i) => (
          <article className="alina-option" key={card.id}>
            <small>
              {i === 0 ? "Alinas förslag" : "Alinas alternativ"} · {card.label}
            </small>
            <h3>{card.title}</h3>
            <p>{card.reason}</p>
            <p>{card.effect}</p>
            <small>{card.status}</small>
            <button type="button" className="sf-action" onClick={() => onApply(card.id)}>
              Prova i sidplanen
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}
