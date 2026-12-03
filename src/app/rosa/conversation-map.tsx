"use client";

import { useId, useState, type ReactNode } from "react";
import styles from "./conversation-map.module.css";

const edges = {
  toBuilder: { tone: "build", path: "M160 69V79Q160 84 155 84H92Q84 84 84 92V104" },
  toAgent: { tone: "agent", path: "M160 69V79Q160 84 165 84H228Q236 84 236 92V104" },
  handoff: { tone: "agent", path: "M202 123H118" },
  generate: { tone: "build", path: "M84 174V190" },
  quickEdit: { tone: "agent", path: "M236 174V190" },
  built: { tone: "build", path: "M84 260V287Q84 294 91 294H125" },
  edited: { tone: "agent", path: "M236 260V287Q236 294 229 294H195" },
  answer: { tone: "agent", path: "M270 120H303Q309 120 309 126V313Q309 319 303 319H214" },
  receipt: { tone: "agent", path: "M195 307H293Q299 307 299 301V137Q299 131 293 131H270" },
  clarify: { tone: "neutral", path: "M160 69V274" },
} as const;
type Edge = keyof typeof edges;
type Scenario = {
  label: string;
  active: readonly Edge[];
  note: string;
  example?: string;
  result: string;
  broken?: Edge;
};

const scenarios: Record<string, Scenario> = {
  overview: {
    label: "Alla vägar",
    active: ["toBuilder", "toAgent", "handoff", "generate", "quickEdit", "built", "edited", "answer", "receipt"],
    result: "En chatt för frågor, order och resultat",
    note: "Sajtagenten svarar, kan föreslå en snabbändring eller lämna en godkänd order till byggmotorn. Svar och versionskvitton visas i samma chatt.",
  },
  ask: {
    label: "Fråga · diskutera rubrikbytet",
    example: "Byt rubriken till Sommar",
    active: ["toAgent", "answer"],
    result: "Samtal i samma chatt · ingen ny version",
    note: "Sajtagenten kan diskutera rubriken. Fråga-läget ger inget ändringsmedgivande.",
  },
  auto: {
    label: "Auto · snabbändra rubriken",
    example: "Byt rubriken till Sommar",
    active: ["toAgent", "quickEdit", "edited"],
    result: "Ny version med ändrad rubrik",
    note: "I det här fallet finns en sajt och Sajtagenten får göra avgränsade ändringar. En snabbändring utgår från den version agenten såg.",
  },
  build: {
    label: "Bygg · skicka rubrikbytet direkt",
    example: "Byt rubriken till Sommar",
    active: ["toBuilder", "generate", "built"],
    result: "Byggmotorns version och status",
    note: "En uttrycklig order i Bygg går direkt till byggmotorn. En tydlig första beställning i Auto kan också gå direkt dit.",
  },
  handoff: {
    label: "Kunden väljer agentens byggförslag",
    example: "Gör punkt 2",
    active: ["toAgent", "handoff", "generate", "built"],
    result: "Byggordern och resultatet syns i samma chatt",
    note: "När en godkänd punkt gäller ett större bygge går den via byggordern till motorn. Förslaget måste gälla den aktuella versionen och åtgärden kräver medgivande.",
  },
  reply: {
    label: "En byggfråga väntar på svar",
    example: "Ja, gör det",
    active: ["toBuilder", "generate"],
    result: "Svaret går till den väntande byggfrågan",
    note: "När byggmotorn är den enda mottagaren i sammanhanget kan den fortsätta sin plan efter svaret.",
  },
  clarify: {
    label: "En byggfråga och ett agentförslag väntar",
    example: "Ja, gör det",
    active: ["clarify"],
    result: "Chatten frågar vilket du menar",
    note: "I Auto kan ja-svaret syfta på två saker. I provchatten kan du välja Svara på byggfrågan eller skriva vilken punkt du vill genomföra.",
  },
  read: {
    label: "Auto · läs koden",
    example: "Läs koden",
    active: ["toAgent", "answer"],
    result: "Svar i samma chatt · ingen ny version",
    note: "Sajtagenten får läsa den aktuella versionen. En ren lästur ger inget medgivande till ändringar.",
  },
  after: {
    label: "Sajtagenten kommenterar byggresultatet",
    active: ["toBuilder", "generate", "built", "receipt", "answer"],
    result: "Kvitto för den sparade versionen",
    note: "När kommentarer efter bygge är aktiverade kan Sajtagenten läsa kvittot, förklara vad som ändrades och ge ett nästa steg.",
  },
  lost: {
    label: "Anslutningen bryts efter sparandet",
    active: ["toBuilder", "generate"],
    broken: "built",
    result: "Kvarstår · slutbeskedet kan saknas",
    note: "Versionen kan ha sparats före avbrottet. Samma order kan ännu inte säkert kopplas tillbaka till den sparade versionen vid ett nytt försök.",
  },
};

const works = {
  source: {
    title: "Gemensam skrivruta", detail: "Fråga · Auto · Bygg", tone: "neutral",
    edges: ["toBuilder", "toAgent", "clarify"],
    art: <g transform="matrix(.95 .04 -.12 .88 7 3)">
      <path className={styles.shade} d="M2 44h102l2-4H4z" />
      <rect className={styles.paper} x="3" y="5" width="102" height="36" rx="6" />
      <path className={styles.ink} d="M12 16h47m5 0h9" />
      <rect className={styles.tint} x="12" y="24" width="47" height="10" rx="4" />
      <path className={styles.ink} d="M17 29h7m6 0h7m6 0h9" />
      <rect className={styles.tint} x="81" y="23" width="15" height="10" rx="4" />
    </g>,
  },
  builder: {
    title: "Byggchatten", detail: "Order och byggsvar", tone: "build",
    edges: ["toBuilder", "handoff"],
    art: <g transform="matrix(.9 .07 -.14 .87 12 1)">
      <path className={styles.shade} d="M10 8l70-1 12 5v38H18l-8-4z" />
      <rect className={styles.paper} x="10" y="5" width="74" height="40" rx="3" />
      <path className={styles.ink} d="M10 15h74m-66-5h1m4 0h1m4 0h1" />
      <rect className={styles.tint} x="17" y="20" width="41" height="7" rx="2" />
      <path className={styles.ink} d="M21 23.5h29" />
      <rect className={styles.shade} x="30" y="32" width="45" height="7" rx="2" />
      <path className={styles.ink} d="M35 35.5h29" />
    </g>,
  },
  agent: {
    title: "Sajtagenten", detail: "Läser och föreslår", tone: "agent",
    edges: ["toAgent", "receipt"],
    art: <g transform="matrix(.92 .06 -.13 .88 9 1)">
      <path className={styles.shade} d="M7 16h59l9 6v27H7z" />
      <path className={styles.paper} d="M7 15V9h23l6 5h31v29H7z" />
      <path className={styles.tint} d="M8 16h57v7H8z" />
      <path className={styles.ink} d="M14 28h24m-24 6h19" />
      <path className={styles.paper} d="M47 6h46v25H61l-7 6v-6h-7z" />
      <path className={styles.ink} d="M55 15h28m-28 7h17" />
    </g>,
  },
  engine: {
    title: "Byggmotorn", detail: "Bygger och verifierar", tone: "build",
    edges: ["generate"],
    art: <g transform="matrix(.88 .08 -.15 .88 13 0)">
      <path className={styles.shade} d="M10 31l55-11 24 11-55 14z M10 31v6l24 13v-5z M34 45l55-14v6L34 50z" />
      <path className={styles.paper} d="M10 23l55-11 24 10-55 14z M10 23v4l24 13v-4z M34 36l55-14v4L34 40z" />
      <path className={styles.paper} d="M10 15L65 4l24 10-55 14z M10 15v4l24 13v-4z M34 28l55-14v4L34 32z" />
      <path className={styles.tint} d="M25 15l37-7 12 5-37 9z" />
      <path className={styles.ink} d="M42 13l-6 3 6 2m12-7 6 2-6 3" />
    </g>,
  },
  quick: {
    title: "Snabbändring", detail: "Sparar en ny version", tone: "agent",
    edges: ["quickEdit"],
    art: <g transform="matrix(.92 .065 -.15 .84 14 2)">
      <path className={styles.shade} d="M17 9h68v39H17z" />
      <path className={styles.paper} d="M12 5h68v39H12z" />
      <path className={styles.ink} d="M19 11h30m-30 6h45m-45 19h36" />
      <rect className={styles.tint} x="15" y="22" width="62" height="8" rx="2" />
      <path className={styles.ink} d="M20 26h33m6-4v8" />
    </g>,
  },
  timeline: {
    title: "Samma chatt", detail: "Svar, status och kvitto", tone: "neutral",
    edges: ["answer", "built", "edited", "receipt", "clarify"],
    art: <g transform="matrix(.93 .045 -.12 .87 9 2)">
      <rect className={styles.paper} x="7" y="4" width="71" height="41" rx="3" />
      <path className={styles.ink} d="M7 13h71m-64-4h1m4 0h1m4 0h1" />
      <path className={styles.tint} d="M13 18h59v10H13z" />
      <path className={styles.ink} d="M14 34h25m-25 5h16" />
      <rect className={styles.shade} x="53" y="29" width="42" height="20" rx="2" />
      <path className={styles.ink} d="M59 35h9m4 0h16m-29 7h18" />
    </g>,
  },
} satisfies Record<string, { title: string; detail: string; tone: string; edges: readonly Edge[]; art: ReactNode }>;

const nodes = Object.entries(works);
const paths = Object.keys(edges) as Edge[];
const labels = {
  toBuilder: "Bygg / Auto",
  toAgent: "Fråga / Auto",
  handoff: "Byggorder",
  answer: "Svar",
  receipt: "Kvitto",
};

export function ConversationMap() {
  const [selected, setSelected] = useState("overview");
  const prefix = useId();
  const scenario = scenarios[selected] ?? scenarios.overview;
  const marker = `${prefix}-map-arrow`;

  return (
    <section className={styles.map} aria-labelledby={`${prefix}-heading`}>
      <div className={styles.header}>
        <h2 id={`${prefix}-heading`}>Sajtagenten och byggmotorn</h2>
        <label className={styles.control}>
          Situation i illustrationen
          <select value={selected} onChange={(event) => setSelected(event.currentTarget.value)}>
            {Object.entries(scenarios).map(([id, entry]) => <option value={id} key={id}>{entry.label}</option>)}
          </select>
        </label>
      </div>
      <figure className={styles.figure}>
        <div className={styles.diagram} aria-hidden="true">
          <svg className={styles.wires} viewBox="0 0 320 346" preserveAspectRatio="none">
            <defs>
              <marker id={marker} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto" overflow="visible">
                <path d="M1 1L7 4 1 7" fill="none" stroke="context-stroke" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </marker>
            </defs>
            {paths.map((id) => {
              const { path, tone } = edges[id];
              return (scenario.active.includes(id) || scenario.broken === id) && <path
                key={id}
                className={styles.edge}
                data-tone={scenario.broken === id ? "warning" : tone}
                data-broken={scenario.broken === id || undefined}
                d={path}
                markerEnd={`url(#${marker})`}
                vectorEffect="non-scaling-stroke"
              />;
            })}
          </svg>
          {Object.entries(labels).map(([id, label]) => scenario.active.includes(id as Edge) && (
            <span className={styles.wireLabel} data-label={id} key={id}>{label}</span>
          ))}
          {nodes.map(([id, node]) => {
            const active = node.edges.some((edge) => scenario.active.includes(edge) || scenario.broken === edge);
            return (
              <div className={styles.node} data-node={id} data-tone={node.tone} data-active={active} key={id}>
                <svg className={styles.art} viewBox="0 0 108 52">{node.art}</svg>
                <strong>{node.title}</strong>
                <span>{node.detail}</span>
              </div>
            );
          })}
        </div>
        <figcaption className={styles.caption} aria-live="polite">
          {scenario.example && <p className={styles.example}>”{scenario.example}”</p>}
          <p className={styles.result} data-open={Boolean(scenario.broken)}>{scenario.result}</p>
          <p>{scenario.note}</p>
        </figcaption>
      </figure>
    </section>
  );
}
