"use client";

import { ArrowUpRight, Check, ChevronDown, Loader2 } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { StudioPageOutline } from "@/lib/builder/studio-page-outline";
import { requestDemoAlina } from "../_lib/alina-request";
import { choicesFor, explicitVisitorAccess, sketchOrder, visitorContribution, type StudioProposal } from "../_lib/studio-order";
import type { Studio } from "../_lib/use-studio";

type Advice = { id: string; kind: "variant" | "dossiers" | "scaffold"; label: string; status: string; title: string; reason: string; effect: string };
type AvailablePlan = { key: string; plan: StudioProposal; asked: boolean; advice?: Advice[]; livePending?: boolean };
type Planning = {
  result: AvailablePlan | null;
  error: string;
  busy: boolean;
  ask: (question: string) => void;
  retry: () => void;
};
const PlanningContext = createContext<Planning | null>(null);
export const useStudioPlan = () => useContext(PlanningContext);

export function StudioPlanning({ studio, live, children }: { studio: Studio; live: boolean; children: ReactNode }) {
  const version = studio.activeVersion ?? (studio.state.pending?.first ? studio.state.pending.version : null);
  const target = studio.state.siteType;
  const idea = version ? choicesFor(version).idea : "";
  // The advice request uses customer choices. Adding Alina's answer to this request
  // would consult her again about her own reply instead of enriching the same sketch.
  const order = useMemo(() => version ? sketchOrder(version, target, false) : null, [target, version]);
  const versionId = version?.id;
  const createdAt = version?.createdAt;
  const applyOutline = studio.applyOutline;
  const prompt = order?.prompt;
  const design = version?.sketchChoices?.design;
  const scaffold = version?.sketchChoices?.scaffold?.id ?? design?.scaffoldId;
  const dossierIds = order?.choices.dossierIds?.join(",") ?? "";
  const excludedIds = order?.choices.excludedDossierIds?.join(",") ?? "";
  const [question, setQuestion] = useState({ idea: "", version: "", text: "" });
  const questionText = question.idea === idea && question.version === version?.id ? question.text : "";
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<AvailablePlan | null>(null);
  const [failure, setFailure] = useState({ key: "", text: "" });
  const key = JSON.stringify([prompt, target, scaffold, design?.id, dossierIds, excludedIds, questionText, attempt, live]);
  const run = studio.alinaRun;
  useEffect(() => {
    if (!prompt) return;
    const controller = new AbortController();
    const { signal } = controller;
    const input = {
      prompt, buildIntent: target === "app" ? "app" : "website",
      ...(scaffold && { scaffoldId: scaffold }),
      ...(design && { variantId: design.id }),
      ...(dossierIds && { dossierIds: dossierIds.split(",") }),
      excludedDossierIds: excludedIds ? excludedIds.split(",") : [],
    };
    async function prepare() {
      const response = await fetch("/api/demo/studio-plan", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal,
      });
      if (!response.ok) throw new Error("Planen kunde inte läsas. Din skiss finns kvar.");
      const plan: StudioProposal = await response.json();
      signal.throwIfAborted();
      const asked = Boolean(questionText);
      const consult = live;
      setResult({ key, plan, asked, livePending: consult });
      if (!consult) return;
      try {
        const adviceResponse = await requestDemoAlina("/api/demo/alina/advice", {
          input, surface: "studio", stage: "plan",
          ...(questionText && { question: questionText }),
        }, run.current, signal);
        if (!adviceResponse.ok) throw new Error("Alina kunde inte svara just nu.");
        const { choices, pageOutline } = await adviceResponse.json() as { choices: Advice[]; pageOutline?: StudioPageOutline };
        signal.throwIfAborted();
        if (pageOutline && versionId && createdAt !== undefined) applyOutline(versionId, createdAt, idea, pageOutline);
        setResult({ key, plan, asked, advice: choices });
      } catch (error) {
        if (!signal.aborted) {
          setResult({ key, plan, asked });
          setFailure({ key, text: error instanceof Error ? error.message : "Alina kunde inte svara just nu." });
        }
      }
    }
    void prepare().catch(() => {
      if (!signal.aborted) setFailure({ key, text: "Förslaget kunde inte hämtas. Din idé och dina val finns kvar." });
    });
    return () => controller.abort();
  }, [applyOutline, createdAt, design, dossierIds, excludedIds, idea, key, live, prompt, questionText, run, scaffold, target, versionId]);
  const current = result?.key === key ? result : null;
  const error = failure.key === key ? failure.text : "";
  return <PlanningContext.Provider value={{
    result: current, error, busy: Boolean(prompt && !current && !error),
    ask: (text) => setQuestion({ idea, version: version?.id ?? "", text }), retry: () => setAttempt((n) => n + 1),
  }}>{children}</PlanningContext.Provider>;
}

export function PlanConversation({ studio }: { studio: Studio }) {
  const planning = useStudioPlan();
  const [comparing, setComparing] = useState(false);
  const [allStyles, setAllStyles] = useState(false);
  const [changingAccess, setChangingAccess] = useState(false);
  const version = studio.activeVersion;
  if (!planning || !version || studio.state.pending) return null;
  const choices = choicesFor(version);
  const { result, error } = planning;
  const instructions = [choices.idea, ...choices.requests].join(" ");
  const contribution = visitorContribution(instructions);
  const askAccess = contribution && (!(choices.access ?? explicitVisitorAccess(instructions)) || changingAccess);
  const advice = result?.advice;
  const selected = choices.design;
  const styleAdvice = advice?.filter((card) => card.kind === "variant") ?? [];
  const suggestionIds = styleAdvice.length ? styleAdvice.map((card) => card.id) : [result?.plan.suggestedId, result?.plan.alternativeId];
  const recommended = suggestionIds.flatMap((id) => result?.plan.designs.filter((d) => d.id === id) ?? []);
  const designs = allStyles ? [...recommended, ...(result?.plan.designs ?? []).filter((d) => !recommended.some((r) => r.id === d.id))] : recommended;
  const source = advice?.length ? "Alina" : "Byggplanen";
  const engineQuestion = advice?.length && advice.some((card) => card.kind !== "variant");
  return <section className="lab-plan-message" aria-label="Förslag till din sajt">
    {engineQuestion && !changingAccess && !comparing ? <>
      <p className="lab-plan-question">{advice[0].kind === "scaffold" ? "Hur ska besökaren hitta runt?" : "Vad ska besökaren kunna göra?"}</p>
      {advice.map((option) => <div key={option.kind + option.id} className="mt-2">
        <p className="lab-plan-detail">{option.reason} {option.effect}</p>
        <button type="button" className="lab-plan-link" onClick={() => {
          if (option.kind === "dossiers") studio.choose({ feature: { id: option.id, label: option.title, status: option.status } });
          if (option.kind === "scaffold") studio.choose({ scaffold: { id: option.id, label: option.title } });
        }}>{option.title}</button>
      </div>)}
      <small>Förslag från Alina</small>
    </> : result?.asked && !advice?.length ? <p className="lab-plan-detail" role="status">{result.livePending
      ? "Alina läser din fråga…" : "Inget personligt råd har kommit på frågan. Du kan läsa byggplanen nedan eller skriva vad du vill ändra."}</p>
    : !comparing && askAccess && (!styleAdvice.length || changingAccess) ? <>
      <p className="lab-plan-question">Vem får {contribution}?</p>
      <p className="lab-plan-detail">Med ett öppet formulär kan besökaren skriva direkt. Med konto möter besökaren först en inloggning.</p>
      <div className="lab-plan-actions">
        <button type="button" onClick={() => { studio.choose({ access: "open" }); setChangingAccess(false); }}>Alla besökare</button>
        <button type="button" onClick={() => { studio.choose({ access: "account" }); setChangingAccess(false); }}>Den som loggar in</button>
      </div>
      <small>Förslag från byggplanen</small>
    </> : selected && !comparing ? <>
      <p className="lab-plan-question"><Check aria-hidden="true" /> {selected.headingFont} i rubrikerna</p>
      <p className="lab-plan-detail">{selected.bodyFont} används i brödtexten. Välj <strong>Bygg sajten</strong> när skissen känns rätt.</p>
      <button type="button" className="lab-plan-link" onClick={() => setComparing(true)}>Jämför uttryck <ArrowUpRight /></button>
    </> : designs.length > 0 ? <>
      <p className="lab-plan-question">Hur ska första intrycket kännas?</p>
      <p className="lab-plan-detail">{advice?.[0]?.reason ?? `Prova ${designs[0].headingFont} på rubriken i din egen skiss.`}</p>
      <div className="lab-font-samples">{designs.map((d) => <button type="button" key={d.id}
        data-variant={d.id}
        aria-label={`Prova ${d.headingFont}`} aria-pressed={d.id === selected?.id}
        title={advice?.find((a) => a.id === d.id)?.effect ?? d.label}
        onClick={() => { studio.choose({ design: d }); setComparing(false); setAllStyles(false); }}>
        <span aria-hidden="true" style={{ fontFamily: `"${d.headingFont}", ${/serif|playfair|garamond|cormorant|display/i.test(d.headingFont) ? "Georgia, serif" : "system-ui, sans-serif"}` }}>Aa</span>
        <span>{allStyles ? d.headingFont + " · " + d.label : d.headingFont}</span>
      </button>)}</div>
      <link rel="stylesheet" href={`https://fonts.googleapis.com/css2?${[...new Set(designs.map((d) => d.headingFont))].map((f) => "family=" + encodeURIComponent(f)).join("&")}&display=swap`} />
      <small>{result?.livePending ? "Alina läser din idé…" : source === "Alina" ? "Förslag från Alina" : "Förslag från byggplanen"}</small>
      {result && result.plan.designs.length > recommended.length && <button type="button" className="lab-plan-link" aria-expanded={allStyles} onClick={() => setAllStyles(!allStyles)}>
        {allStyles ? "Visa föreslagna stilar" : "Prova en annan stil"}
      </button>}
    </> : planning.busy ? <p className="lab-plan-detail" role="status"><Loader2 className="animate-spin" /> Byggmotorn läser din idé…</p>
      : <p className="lab-plan-detail">Du kan beskriva ett eget önskemål i chatten.</p>}
    {error && <p className="lab-plan-detail" role="status">{error} <button type="button" onClick={planning.retry}>Försök igen</button></p>}
    <details className="lab-plan-summary">
      <summary>Vad följer med i bygget? <ChevronDown aria-hidden="true" /></summary>
      <p>{choices.idea}</p>
      {choices.requests.map((note, i) => <p key={i}>{note}</p>)}
      {choices.headline && <p>Startsidan får rubriken ”{choices.headline}”.</p>}
      {contribution && <p>{choices.access === "open" ? "Besökare kan delta utan konto." : choices.access === "account" ? "Besökarkonto ingår i planen. Inloggningen behöver anslutas." : "Öppet formulär eller besökarkonto."}{" "}<button type="button" onClick={() => { setComparing(false); setChangingAccess(true); }}>{choices.access ? "Ändra" : "Välj"}</button></p>}
      {selected && <p>{selected.label} med {selected.headingFont} och {selected.bodyFont}.</p>}
      {result?.plan.designs.length ? <button type="button" onClick={() => { setChangingAccess(false); setComparing(true); setAllStyles(true); }}>Välj typsnitt och stil</button> : null}
      {choices.scaffold && <p>{choices.scaffold.label}</p>}
      {choices.features?.map((f) => <p key={f.id}>{f.label}. {f.status}</p>)}
      {Boolean(result?.plan.dossierLabels.length) && <p>Motorn föreslår {result!.plan.dossierLabels.join(", ")}.</p>}
      {Boolean(result?.plan.routes.length) && <p>Planerade sidor · {result!.plan.routes.join(" · ")}</p>}
      <button type="button" onClick={() => studio.set({ answeringHeadline: true })}>Skriv startsidans rubrik</button>
    </details>
  </section>;
}
