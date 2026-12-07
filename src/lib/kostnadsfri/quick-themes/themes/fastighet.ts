import { serif, serviceSteps } from "../fonts";
import { html } from "../html";
import { defineQuickTheme, type ThemedRenderContext } from "../types";

/**
 * Fastigheter: en fasadteckning med en mässingsskylt (monogram, namn, ort) i
 * hjältebilden, verksamheten som ett linjerat register i stället för rutor,
 * objektkort att fylla i och vanliga frågor från hyresgäster när företaget
 * hyr ut eller förvaltar. Objekten är tomma exempel; inga fakta hittas på.
 */

type Box = readonly [x: number, y: number, w: number, h: number];

const BUILDINGS: readonly Box[] = [[30, 112, 66, 88], [96, 40, 128, 160], [224, 80, 70, 120]];
const WINDOWS: readonly Box[] = [
  ...[124, 154].flatMap((y) => [42, 68].map((x): Box => [x, y, 16, 16])),
  ...[54, 82, 110, 138].flatMap((y) => [112, 148, 184].map((x): Box => [x, y, 24, 18])),
  ...[94, 122, 150].flatMap((y) => [236, 264].map((x): Box => [x, y, 18, 18])),
];

function facade() {
  const rect = ([x, y, w, h]: Box, kind: string) => html`<rect class="${kind}" x="${x}" y="${y}" width="${w}" height="${h}"></rect>`;
  return html`<div class="facade"><svg viewBox="0 0 320 214" focusable="false">${BUILDINGS.map((box) => rect(box, "ln"))}<rect class="ln" x="104" y="28" width="112" height="12"></rect><line class="ln" x1="88" y1="40" x2="232" y2="40"></line>${WINDOWS.map((box) => rect(box, "win"))}<rect class="door" x="146" y="166" width="28" height="34"></rect><line class="ln" x1="12" y1="200" x2="308" y2="200"></line></svg></div>`;
}

function heroArt(ctx: ThemedRenderContext) {
  // Verksamheten visas bara i det breda bandet (l2), där det annars blir tomt mellan fasad och skylt.
  const lines = ctx.shortTitles.slice(0, 3);
  return html`${facade()}<div class="plaque"><span class="seal">${ctx.mark}</span><div class="plaque-text"><span class="plaque-name">${ctx.brand}</span><span class="plaque-place">${ctx.place ?? ctx.category}</span></div></div>${lines.length > 0
    ? html`<ul class="lines">${lines.map((title) => html`<li>${title}</li>`)}</ul>`
    : ""}`;
}

// Temats egna stödrader. De är inte registertext och räknas därför aldrig som underlag.
const CARD_HINTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/förvalt/, "Skötsel och administration av fastigheter."],
  [/uthyrning av (?:bostäder|lokaler|lägenheter)|hyra ut/, "Bostäder och lokaler att hyra."],
  [/förmedl/, "Från värdering till tillträde."],
  [/fastighetsskötsel/, "Löpande tillsyn och underhåll."],
  [/städ/, "Städning av gemensamma utrymmen och lokaler."],
];
const HINT_TEXTS = new Set(CARD_HINTS.map(([, text]) => text));

function signal(ctx: ThemedRenderContext): string {
  const own = ctx.offerings.flatMap((item) => [item.title, HINT_TEXTS.has(item.description) ? "" : item.description]);
  return [ctx.introduction, ctx.about, ...own].join(" ").toLocaleLowerCase("sv-SE");
}

const RENTAL = /uthyr|hyr ut|hyra ut|bostäder|lokaler|hyresgäst/u;
const MANAGED = /förvalt|fastighetsskötsel|äga och|ägande/u;
const BROKERAGE = /förmedl|mäklar|försäljning av (?:bostäder|fastigheter)/u;

function objects(ctx: ThemedRenderContext) {
  const text = signal(ctx);
  const rental = RENTAL.test(text);
  const title = rental ? "Lediga lokaler och bostäder." : BROKERAGE.test(text) ? "Objekt till salu." : "Fastigheter och objekt.";
  const third = rental ? "Tillträde" : "Läge";
  const card = (label: string) => html`<li><div class="obj-image"><span>Bild</span></div><div class="obj-body"><p class="obj-tag">${label}</p><h3>Namn eller adress</h3><dl class="rows"><div><dt>Typ</dt><dd>–</dd></div><div><dt>Yta</dt><dd>–</dd></div><div><dt>${third}</dt><dd>–</dd></div></dl></div></li>`;
  return {
    id: "objekt",
    placement: "after-offer" as const,
    eyebrow: "Objekt",
    title,
    body: html`<ul class="objects">${card("Exempel 1")}${card("Exempel 2")}</ul><p class="obj-note">Exemplen ersätts med riktiga objekt, bilder och uppgifter när ni fortsätter i byggaren.</p>`,
  };
}

const TENANT_QUESTIONS: ReadonlyArray<readonly [string, string]> = [
  ["Hur gör jag en felanmälan?", "Använd kontaktuppgifterna längre ner på sidan och beskriv felet och var det finns."],
  ["Hur söker jag en bostad eller lokal?", "Hör av er och berätta vad ni söker: typ, ungefärlig storlek och när ni behöver tillträde."],
  ["Vad ingår i hyran?", "Det skiljer sig mellan objekten. Fråga om det objekt ni är intresserade av."],
];

function tenants() {
  return {
    id: "hyresgaster",
    placement: "after-steps" as const,
    eyebrow: "För hyresgäster",
    title: "Vanliga frågor.",
    body: html`<div class="faq">${TENANT_QUESTIONS.map(([question, answer]) => html`<details><summary>${question}</summary><p>${answer}</p></details>`)}</div>`,
  };
}

export default defineQuickTheme({
  id: "fastighet",
  match: /^fastighet|^realestate$|investering|forvaltning|maklare/,
  label: "Fastigheter", nav: "Verksamhet", section: "Det här arbetar vi med.", action: "Se verksamheten",
  headings: ["Långsiktigt,\nmed omsorg.", "Värden som\nbestår."],
  lead: "med ett långsiktigt perspektiv",
  steps: serviceSteps("Berätta vad ni söker eller vill veta mer om.", "Vi tar nästa steg tillsammans."),
  stepsHeading: "Så kommer vi vidare.",
  palettes: [
    ["#f5f3ee", "#1c2530", "#56606b", "#d8d9d6", "#1c2530", "#846639", "#d9c39a"],
    ["#f3f1ec", "#202a26", "#55605a", "#d6d8d0", "#202a26", "#7b6b46", "#d5cba6"],
  ],
  display: serif,
  pattern: "linear-gradient(var(--tint) 1px,transparent 1px) 0 0/100% 34px",
  variants: [
    {
      id: "formedling",
      match: /^[^\n]*förmedling|mäklar/,
      headings: ["Från värdering\ntill tillträde.", "Värden som\nbestår."],
      steps: [
        { title: "Hör av er", description: "Berätta om bostaden eller fastigheten och vad ni vill göra." },
        { title: "Genomgång", description: "Objektet gås igenom tillsammans och nästa steg bestäms." },
        { title: "Affären", description: "Försäljningen planeras och genomförs steg för steg." },
      ],
      stepsHeading: "Så går en affär till.",
    },
  ],
  cardHints: CARD_HINTS,
  slots: {
    heroArt,
    features: (ctx) => {
      const text = signal(ctx);
      return [objects(ctx), ...(RENTAL.test(text) || MANAGED.test(text) ? [tenants()] : [])];
    },
  },
  css: `
.t-fastighet .art{gap:20px}
.t-fastighet .facade{flex:1;display:grid;place-items:end center;min-height:0}
.t-fastighet .facade svg{display:block;width:100%;max-width:360px;height:auto}
.t-fastighet .facade .ln{fill:none;stroke:var(--soft);stroke-width:1.6}
.t-fastighet .facade .win{fill:color-mix(in srgb,var(--soft) 22%,transparent);stroke:color-mix(in srgb,var(--soft) 70%,transparent);stroke-width:1}
.t-fastighet .facade .door{fill:var(--soft)}
.t-fastighet .plaque{display:flex;align-items:center;gap:16px;padding:14px 18px;border-radius:4px;background:linear-gradient(135deg,var(--soft),color-mix(in srgb,var(--soft) 78%,var(--accent)));color:var(--deep);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--deep) 18%,transparent),inset 0 0 0 5px var(--soft),inset 0 0 0 6px color-mix(in srgb,var(--deep) 25%,transparent)}
.t-fastighet .plaque .seal{background:var(--deep);color:var(--soft);border-radius:50%;min-width:52px;height:52px;font-size:1.2rem}
.t-fastighet .plaque-text{display:grid;gap:2px;min-width:0}
.t-fastighet .plaque-name{font-family:var(--display);font-size:clamp(1.15rem,1.8vw,1.5rem);line-height:1.15;overflow-wrap:break-word}
.t-fastighet .plaque-place{font-size:.72rem;font-weight:700;letter-spacing:.18em;text-transform:uppercase}
.t-fastighet .art-tag{display:none}
.t-fastighet.l2 .art{flex-wrap:nowrap;align-items:flex-end}
.t-fastighet.l2 .facade{flex:0 0 240px}
.t-fastighet.l2 .plaque{flex:0 1 auto;align-self:center}
.t-fastighet .lines{display:none}
.t-fastighet.l2 .lines{display:grid;gap:6px;margin-left:auto;align-self:center;padding-left:22px;border-left:1px solid color-mix(in srgb,var(--soft) 35%,transparent)}
.t-fastighet.l2 .lines li{font-family:var(--display);font-size:clamp(1rem,1.4vw,1.2rem);line-height:1.25;color:var(--paper)}
.t-fastighet .cards{gap:0 clamp(24px,4vw,48px);counter-reset:fast}
.t-fastighet .cards li{counter-increment:fast;background:none;border:0;border-top:1px solid var(--ink);border-radius:0;padding:22px 0 30px}
.t-fastighet .cards li::before{content:counter(fast,decimal-leading-zero);width:auto;height:auto;margin:0 0 10px;background:none;border-radius:0;font-family:var(--display);font-style:italic;font-size:1rem;color:var(--accent)}
.t-fastighet .cards h3{font-family:var(--display);font-weight:400;font-size:clamp(1.3rem,1.8vw,1.55rem);line-height:1.2;letter-spacing:-.01em}
.t-fastighet .cards li.long h3{font-size:1.2rem}
.t-fastighet .cards .add-card{border-top:1px dashed var(--accent)}
.t-fastighet .cards .add-card::before{content:"+";background:none}
.t-fastighet .action,.t-fastighet .ghost{border-radius:2px;letter-spacing:.02em}
.t-fastighet .f-objekt{background:color-mix(in srgb,var(--soft) 22%,var(--paper))}
.t-fastighet.l1 .f-objekt{background:var(--paper);border-top:1px solid var(--line)}
.t-fastighet .objects{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:clamp(16px,3vw,32px)}
.t-fastighet .objects li{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);border:1px solid var(--line);background:var(--card);border-radius:4px;overflow:hidden}
.t-fastighet .obj-image{display:grid;place-items:center;min-height:200px;background:repeating-linear-gradient(90deg,var(--deep) 0 16px,transparent 16px 40px) 8px 0,repeating-linear-gradient(var(--deep) 0 18px,transparent 18px 44px) 0 6px,color-mix(in srgb,var(--soft) 34%,var(--deep))}
.t-fastighet .obj-image span{padding:5px 12px;border-radius:2px;background:var(--paper);color:var(--muted);font-size:.72rem;font-weight:700;letter-spacing:.16em;text-transform:uppercase}
.t-fastighet .obj-body{display:flex;flex-direction:column;gap:10px;padding:20px 22px}
.t-fastighet .obj-tag{font-size:.7rem;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--accent)}
.t-fastighet .obj-body h3{font-family:var(--display);font-weight:400;font-size:1.3rem;line-height:1.2;color:var(--muted)}
.t-fastighet .obj-body .rows div{padding:9px 0}
.t-fastighet .obj-note{margin-top:18px;font-size:.92rem;color:var(--muted)}
.t-fastighet .faq{display:grid;max-width:52rem;border-top:1px solid var(--ink)}
.t-fastighet .faq details{border-bottom:1px solid var(--line)}
.t-fastighet .faq summary{display:flex;justify-content:space-between;gap:20px;padding:20px 0;cursor:pointer;list-style:none;font-family:var(--display);font-size:clamp(1.15rem,1.6vw,1.35rem);line-height:1.3}
.t-fastighet .faq summary::-webkit-details-marker{display:none}
.t-fastighet .faq summary::after{content:"+";flex:none;color:var(--accent);font-size:1.4rem;line-height:1}
.t-fastighet .faq details[open] summary::after{content:"–"}
.t-fastighet .faq details p{padding:0 0 20px;max-width:40rem;color:var(--muted)}
@media(max-width:900px){.t-fastighet .objects{grid-template-columns:1fr}}
@media(max-width:740px){
.t-fastighet .art,.t-fastighet.l2 .art{flex-wrap:wrap;gap:14px}
.t-fastighet .facade,.t-fastighet.l2 .facade{flex:1 1 100%}
.t-fastighet .facade svg{max-width:230px}
.t-fastighet .plaque,.t-fastighet.l2 .plaque{flex:1 1 100%;margin:0;padding:12px 14px}
.t-fastighet.l2 .lines{display:none}
.t-fastighet .plaque .seal{min-width:44px;height:44px;font-size:1rem}
.t-fastighet .cards li,.t-fastighet .cards li.w3,.t-fastighet .cards li.w6{padding:18px 0 22px}
.t-fastighet .objects li{grid-template-columns:1fr}
.t-fastighet .obj-image{min-height:120px}
}
`,
});
