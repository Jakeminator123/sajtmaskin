"use client";

import { useRef, useState, type FormEvent } from "react";
import { ArrowLeftRight, ArrowRight, Check, ChevronDown, MessageSquare, Star } from "lucide-react";
import type { StudioPageOutline } from "@/lib/builder/studio-page-outline";
import type { VisitorAccess } from "../_lib/studio-order";

/** An immediate, clearly illustrative comparison until the live planner supplies the customer's copy. */
export function comparisonDraft(idea: string): StudioPageOutline | undefined {
  if (!/jämför|compar(?:e|ison)|betygsätt|betygssätt|rejta/iu.test(idea)) return undefined;
  const banks = /\bbank(?:e|en|er|erna)?\b/iu.test(idea);
  return {
    mode: "comparison", headline: banks ? "Vilken bank passar dig?" : "Jämför alternativen",
    intro: banks ? "Utforska bankerna sida vid sida och dela din egen erfarenhet." : "Utforska skillnaderna sida vid sida.",
    collectionTitle: banks ? "Jämför banker" : "Jämför alternativen",
    items: banks ? [
      { name: "Bank A", detail: "Vardagsärenden och betalkort" },
      { name: "Bank B", detail: "Sparande och digital service" },
      { name: "Bank C", detail: "Rådgivning och personliga möten" },
    ] : [
      { name: "Alternativ A", detail: "Det första exemplet i din jämförelse." },
      { name: "Alternativ B", detail: "Det andra exemplet i din jämförelse." },
    ],
  };
}

export function StudioCustomerPage({ outline, brand, title, headingFont, goal, access }: {
  outline: StudioPageOutline; brand: string; title: string; headingFont: string;
  goal: string | null; access?: VisitorAccess;
}) {
  const collection = useRef<HTMLElement>(null);
  const feedback = useRef<HTMLElement>(null);
  const [left, setLeft] = useState(0);
  const [right, setRight] = useState(1);
  const [compared, setCompared] = useState(false);
  const [itemIndex, setItemIndex] = useState(0);
  const [rating, setRating] = useState(0);
  const [review, setReview] = useState("");
  const [posted, setPosted] = useState<{ name: string; rating: number; text: string } | null>(null);
  const [writing, setWriting] = useState(false);
  const { items } = outline;
  const comparison = outline.mode === "comparison";
  const headingStyle = { fontFamily: headingFont };
  const action = access === "account" ? "Logga in för att " + goal : goal === "kommentera" ? "Skriv en kommentar" : "Lämna ett omdöme";

  function tryReview(index: number) {
    setItemIndex(index);
    setWriting(true);
    requestAnimationFrame(() => feedback.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (access === "account" || !review.trim() || (goal !== "kommentera" && !rating)) return;
    setPosted({ name: items[itemIndex].name, rating, text: review.trim() });
    setReview(""); setRating(0); setWriting(false);
  }
  function pick(side: "left" | "right", index: number) {
    if (side === "left") { if (index === right) setRight(left); setLeft(index); }
    else { if (index === left) setLeft(right); setRight(index); }
    setCompared(false);
  }
  return <div className="studio-customer-page">
    <nav className="studio-customer-nav" aria-label={brand}>
      <strong style={headingStyle}>{brand}</strong>
      <button type="button" onClick={() => collection.current?.scrollIntoView({ block: "nearest", behavior: "smooth" })}>{outline.collectionTitle} <ArrowRight size={14} /></button>
    </nav>
    <div className="studio-customer-hero">
      <div>
        <h1 style={headingStyle}>{title}</h1>
        <p>{outline.intro}</p>
        {goal && <button type="button" className="studio-customer-cta" aria-expanded={writing} onClick={() => tryReview(itemIndex)}>{action} <ArrowRight size={16} /></button>}
      </div>
      {comparison && <div className="studio-compare" aria-label={outline.collectionTitle}>
        <h2 style={headingStyle}><ArrowLeftRight size={18} /> {outline.collectionTitle}</h2>
        {(["left", "right"] as const).map((side) => <label key={side}>
          {side === "left" ? "Första alternativet" : "Andra alternativet"}
          <span className="studio-select">
            <select value={side === "left" ? left : right} onChange={(e) => pick(side, Number(e.target.value))}>
              {items.map((item, i) => <option key={item.name} value={i}>{item.name}</option>)}
            </select><ChevronDown size={15} aria-hidden="true" />
          </span>
        </label>)}
        <button type="button" className="studio-compare-submit" onClick={() => setCompared(true)}>Jämför valda alternativ <ArrowRight size={14} /></button>
        {compared && <dl className="studio-comparison-result" aria-live="polite">{[items[left], items[right]].map((item) => <div key={item.name}><dt>{item.name}</dt><dd>{item.detail}</dd></div>)}</dl>}
      </div>}
    </div>
    <section ref={collection} className="studio-collection">
      <header><h2 style={headingStyle}>{comparison ? "Alternativ att utforska" : outline.collectionTitle}</h2><small>Exempel i skissen</small></header>
      <div className="studio-items">{items.map((item, index) => <article key={item.name}>
        <h3 style={headingStyle}>{item.name}</h3><p>{item.detail}</p>
        {goal && <button type="button" onClick={() => tryReview(index)}><MessageSquare size={14} /> {access === "account" ? "Prova inloggningen" : "Dela din upplevelse"}</button>}
      </article>)}</div>
    </section>
    {(writing || posted) && <section ref={feedback} className="studio-feedback" aria-label="Omdömen">
      {writing && (access === "account" ? <p>Här möter besökaren inloggningen. Kontot behöver anslutas i den riktiga sajten.</p> : <form onSubmit={submit}>
        <h2 style={headingStyle}>{goal === "kommentera" ? "Skriv en kommentar" : "Lämna ett omdöme"} om {items[itemIndex].name}</h2>
        {goal !== "kommentera" && <fieldset><legend>Ditt betyg</legend><div className="studio-rating">{[1,2,3,4,5].map((value) => <button key={value} type="button" aria-label={value + " av 5"} aria-pressed={rating === value} onClick={() => setRating(value)}><Star size={21} fill={value <= rating ? "currentColor" : "none"} /></button>)}</div></fieldset>}
        <label>Din upplevelse<textarea required maxLength={600} value={review} onChange={(e) => setReview(e.target.value)} /></label>
        <button className="studio-customer-cta" disabled={!review.trim() || (goal !== "kommentera" && !rating)}>Prova att skicka <ArrowRight size={14} /></button>
      </form>)}
      {posted && <div role="status"><strong><Check size={16} /> Ditt provsvar om {posted.name}</strong><p>{posted.rating ? posted.rating + " av 5 · " : ""}{posted.text}</p><small>Visas i den här skissen.</small></div>}
    </section>}
  </div>;
}
