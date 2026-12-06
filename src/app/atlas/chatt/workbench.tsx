"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { COMPOSER_MODES, COMPOSER_MODE_META, type ComposerMode } from "@/lib/builder/composer-route";
import type { OpenClawMessage } from "@/lib/openclaw/openclaw-store";
import { createInitialVersion, SITE_THEMES, type SiteVersion } from "@/app/demo/_lib/mock-data";
import { stages } from "@/app/demo/builder/canvas/stages";
import { canAnswerWorkbenchQuestion, outcomes, simulateTurn } from "./logic";

type Turn = { text: string; result: ReturnType<typeof simulateTurn> };
type ChatStage = "agent" | "prompt";
const stageForTurn = (result?: Turn["result"]): ChatStage =>
  result?.routing.route === "agent" ? "agent" : "prompt";
const example = () => createInitialVersion("Bygg en webbplats åt Kafé Linnea i Göteborg.", "amber");
const examples = [
  "Vad tycker du om huvudrubriken?",
  "Föreslå två ändringar för sajten.",
  "Ja, gör det.",
  "Gör punkt 1.",
  "Byt knapptexten till ”Vår meny”.",
  "Gör sajten mörk och lägg till bokning.",
];
const firstExamples = [
  "Jag funderar på en sida åt min cykelverkstad i Umeå.",
  "Bygg den",
  "Bygg en webbplats åt Kafé Linnea i Göteborg.",
];

export function Workbench({ onSelectStage }: { onSelectStage?: (stage: ChatStage) => void } = {}) {
  const [site, setSite] = useState<SiteVersion | null>(example);
  const [mode, setMode] = useState<ComposerMode>("auto");
  const [agentCanBuild, setAgentCanBuild] = useState(true);
  const [builderAwaitingReply, setBuilderAwaitingReply] = useState(false);
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [history, setHistory] = useState<OpenClawMessage[]>([]);
  const messages = useRef<HTMLDivElement>(null);
  const last = turns.at(-1)?.result;
  const lastOrder = turns.findLast((turn) => turn.result.order)?.result;
  const stage = stageForTurn(last);
  const theme = site ? SITE_THEMES[site.theme] : null;
  const Container = onSelectStage ? "section" : "main";
  const Heading = onSelectStage ? "h2" : "h1";
  const input = { text: draft.trim(), mode, site, history, agentCanBuild, builderAwaitingReply };

  useEffect(() => {
    const list = messages.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [turns]);

  function reset(next: SiteVersion | null) {
    setSite(next);
    setDraft("");
    setBuilderAwaitingReply(false);
    setTurns([]);
    setHistory([]);
    onSelectStage?.("prompt");
  }

  function send(timestamp: number, replyToBuilder = false) {
    const { text } = input;
    if (!text) return;
    const result = simulateTurn(input, replyToBuilder);
    setTurns([...turns, { text, result }]);
    onSelectStage?.(stageForTurn(result));
    if (result.kind === "blocked" || result.kind === "clarify") return;
    setDraft("");
    if (result.routing.answersBuilder) setBuilderAwaitingReply(false);
    if (result.next) setSite(result.next);
    const user: OpenClawMessage = { id: `tur-${turns.length + 1}`, role: "user", content: text, timestamp };
    setHistory([...history, user, ...(result.advice ? [result.advice] : [])]);
  }

  return (
    <Container className="dummy-workbench" aria-labelledby="workbench-title">
      <header className="top">
        <div><Heading id="workbench-title" className="workbench-title">Prova en byggchatt</Heading><p>Lokal simulering · inga modell-, bygg- eller publiceringsanrop</p></div>
        <div className="controls">
          {onSelectStage ? <a href="#karta">Till rosa kartan</a> : <Link href="/atlas">Till Atlas</Link>}
          <button type="button" onClick={() => reset(example())}>Återställ exempelsajt</button>
          <button type="button" onClick={() => reset(null)}>Börja utan sajt</button>
        </div>
      </header>
      <div className="workspace">
        <section className="panel chat" aria-labelledby="chat-title">
          <div className="panel-head"><h2 id="chat-title">Chatt</h2>
            <label>Sänd till <select value={mode} onChange={(event) => {
              const next = COMPOSER_MODES.find((candidate) => candidate === event.currentTarget.value);
              if (next) setMode(next);
            }}>{COMPOSER_MODES.map((value) => <option key={value} value={value}>{COMPOSER_MODE_META[value].label}</option>)}</select></label>
          </div>
          <label className="mandate"><input type="checkbox" checked={agentCanBuild} onChange={(event) => setAgentCanBuild(event.currentTarget.checked)} /> Simulera byggmandat i Auto</label>
          <label className="mandate"><input type="checkbox" checked={builderAwaitingReply} disabled={!site} onChange={(event) => setBuilderAwaitingReply(event.currentTarget.checked)} /> Simulera väntande byggfråga</label>
          <div ref={messages} className="messages" role="log" aria-label="Meddelanden">
            {turns.map(({ text, result }, index) => <div key={index} className="turn">
              <p className="customer">{text}</p>
              <div className="response"><strong>{outcomes[result.kind]}</strong><p>{result.reply}</p></div>
            </div>)}
            {!turns.length && <p className="empty">Ställ en fråga eller beställ en ändring.</p>}
          </div>
          <div className="examples" aria-label="Exempel att prova">
            {(site ? examples : firstExamples).map((text) => <button key={text} type="button" onClick={() => setDraft(text)}>{text}</button>)}
          </div>
          {canAnswerWorkbenchQuestion(input) && (
            <button type="button" onClick={() => send(Date.now(), true)}>Svara på byggfrågan</button>
          )}
          <form onSubmit={(event) => { event.preventDefault(); send(Date.now()); }} className="send">
            <label className="sr-only" htmlFor="draft">Meddelande</label>
            <textarea id="draft" value={draft} onChange={(event) => setDraft(event.currentTarget.value)} rows={2} placeholder="Skriv ett meddelande…" />
            <button type="submit" disabled={!draft.trim()}>Skicka</button>
          </form>
        </section>
        <aside>
          <section className="panel" aria-labelledby="preview-title">
            <div className="panel-head"><h2 id="preview-title">Sajtskiss</h2><span className="tag">{site ? `Skiss ${site.number}` : "Ingen skiss"}</span></div>
            {site && theme ? <div className="site" style={{ background: theme.bg, color: theme.text }}>
              <div className="site-nav"><b>{site.content.brand}</b><span>{site.content.nav.slice(0, 3).join(" · ")}</span></div>
              <div className="site-hero" style={{ background: theme.surface }}>
                {site.content.hero.eyebrow && <span className="eyebrow" style={{ color: theme.muted }}>{site.content.hero.eyebrow}</span>}
                <h3>{site.content.hero.title}</h3>
                <p>{site.content.hero.lead}</p>
                {site.content.hero.cta && <span className="site-cta" style={{ color: theme.accentText, background: theme.accent }}>{site.content.hero.cta}</span>}
              </div>
              {(site.content.offers.length > 0 || site.content.booking) && <div className="site-content">
                {site.content.offers.slice(0, 2).map((offer) => <div key={offer.name}>{offer.name}<span>{offer.price}</span></div>)}
                {site.content.booking && <p>Bokning</p>}
              </div>}
            </div> : <p className="empty">En första byggorder skapar en lokal exempelskiss.</p>}
          </section>
          <section className="panel" aria-labelledby="route-title">
            <div className="panel-head"><h2 id="route-title">Routing och order</h2>{last && <span className="tag" role="status">{outcomes[last.kind]}</span>}</div>
            {last && <dl className="trace">
              <dt>Komposerns beslut</dt><dd><code>{last.routing.route}</code>{last.routing.blockReason ? ` · ${last.routing.blockReason}` : ""}</dd>
              <dt>Rosa kartans nod</dt><dd>{onSelectStage
                ? <a href="#karta" onClick={() => onSelectStage(stage)}>{stages[stage].title}</a>
                : <Link href={`/atlas?steg=${stage}`}>{stages[stage].title}</Link>}</dd>
              <dt>Nodens kodägare</dt><dd><code>{stages[stage].owner}</code></dd>
              <dt>Komposerns kod</dt><dd><code>{stages.prompt.owner}</code></dd>
              <dt>Skiss för turen</dt><dd>{last.next ? `Simulerad skiss v${last.next.number}` : "Ingen ny skissversion i provet"}</dd>
              {last.builderReply && <><dt>Svar på byggfrågan i {last.builderReply.baseVersion}</dt><dd>{last.builderReply.text}</dd></>}
            </dl>}
            {lastOrder?.order && <div className="order">
              <h3>{lastOrder === last ? "Simulerad order för turen" : "Föregående simulerade order"}</h3>
              <p>{lastOrder.order.instruction}</p>
              <p className="hint">{lastOrder.next ? `Resulterade i simulerad skiss v${lastOrder.next.number}` : "Gav ingen ny simulerad version"}</p>
              <details><summary>Visa JSON-detaljer</summary><pre aria-label="Orderdata">{JSON.stringify(lastOrder.order.details, null, 2)}</pre></details>
            </div>}
            <p className="hint">Komposern och valet av numrerat råd använder riktiga regler. Agentens svar, val av snabbåtgärd och sajtskissen simuleras. Snabborder och förtydligande saknar egna noder i rosa kartan. </p>
          </section>
        </aside>
      </div>
    </Container>
  );
}
