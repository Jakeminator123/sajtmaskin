import { grotesk, mono, serviceSteps } from "../fonts";
import { html, type SafeHtml } from "../html";
import { defineQuickTheme, type QuickFeature, type ThemedRenderContext } from "../types";

/**
 * IT: en kodredigerare i hjälten som listar företagets egna tjänster, numrerade
 * kort i monospace och en rad med tekniker som verksamhetstexten själv nämner.
 */

// Ord i verksamhetstexten som blir taggar. Bara det texten säger visas.
const TECH: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<!\p{L})ai(?!\p{L})|artificiell intelligens/u, "AI"],
  [/maskininlärning|machine learning/u, "Maskininlärning"],
  [/dataanalys|datavetenskap|data science|analys av data/u, "Dataanalys"],
  [/automatiser/u, "Automatisering"],
  [/integration/u, "Integrationer"],
  [/(?<!\p{L})moln|cloud/u, "Molntjänster"],
  [/webbutveckling|webbplats|webbtjänst|webbapplikation/u, "Webb"],
  [/(?<!\p{L})appar(?!\p{L})|(?<!\p{L})app(?!\p{L})|mobilapp|applikation/u, "Appar"],
  [/systemutveckling|mjukvaruutveckling|programvar|mjukvar/u, "Mjukvara"],
  [/it-säkerhet|cybersäkerhet|informationssäkerhet/u, "IT-säkerhet"],
  [/(?<!\p{L})(?:it-)?drift(?!\p{L})|hosting|servrar/u, "Drift"],
  [/nätverk/u, "Nätverk"],
  [/prediktiv/u, "Prediktiv modellering"],
  [/beslutsstöd/u, "Beslutsstöd"],
  [/e-handel|webbutik/u, "E-handel"],
  [/digitaliser/u, "Digitalisering"],
  [/(?<!\p{L})support|helpdesk/u, "Support"],
  [/spelutveckling|digitala spel|dataspel/u, "Spelutveckling"],
  [/(?<!\p{L})pc(?!\p{L})/u, "PC"],
  [/konsol(?:er|spel)?(?!\p{L})/u, "Konsol"],
];

/** Taggarna texten nämner, i listans ordning. */
export function itTechTags(ctx: ThemedRenderContext): string[] {
  const lower = (text: string) => text.toLocaleLowerCase("sv-SE");
  const text = lower([ctx.introduction, ctx.about, ...ctx.offerings.flatMap((item) => [item.title, item.description])].join("\n"));
  const titles = ctx.offerings.map((item) => lower(item.title));
  // Det ett kort redan heter upprepas inte som tagg.
  return TECH.filter(([pattern]) => pattern.test(text) && !titles.some((title) => pattern.test(title))).map(([, label]) => label);
}

function heroArt(ctx: ThemedRenderContext): SafeHtml {
  const spel = ctx.variant === "spel";
  const named = ctx.offerings.map((item) => item.title).filter((title) => title.length <= 44);
  const items = (named.length > 0 ? named : [ctx.field]).slice(0, 4);
  const lines = items.map((title, index) => html`<li class="i"><span class="s">"${title}"</span>${index < items.length - 1 ? "," : ""}</li>`);
  return html`<div class="ide"><p class="ide-bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span class="ide-file">${spel ? "projekt.ts" : "tjanster.ts"}</span></p><ol class="ide-code"><li><span class="k">const</span> <span class="v">${spel ? "projekt" : "tjanster"}</span> = [</li>${lines}<li>];</li>${ctx.place
    ? html`<li><span class="k">const</span> <span class="v">ort</span> = <span class="s">"${ctx.place}"</span>;<span class="caret"></span></li>`
    : html`<li><span class="caret"></span></li>`}</ol></div>`;
}

function features(ctx: ThemedRenderContext): QuickFeature[] {
  const list: QuickFeature[] = [];
  const tags = itTechTags(ctx);
  if (tags.length >= 3) {
    list.push({
      id: "teknik", placement: "after-offer", eyebrow: "Teknik", title: "Områden vi arbetar inom.",
      body: html`<ul class="chips">${tags.map((tag) => html`<li>${tag}</li>`)}</ul>`,
    });
  }
  return list;
}

const css = `
.t-it h1{font-size:clamp(2.3rem,4.5vw,4rem);letter-spacing:-.05em;line-height:1.06}
.t-it.l2 h1{font-size:clamp(2.4rem,5vw,4.2rem);max-width:20ch}
.t-it h2{font-family:${grotesk.family};font-weight:700;font-size:clamp(1.7rem,3vw,2.6rem);letter-spacing:-.035em}
.t-it .eyebrow,.t-it .action,.t-it .ghost{font-family:${mono.family};letter-spacing:.06em}
.t-it .eyebrow{text-transform:none;font-size:.8rem}
.t-it .eyebrow::before{content:"// ";opacity:.7}
.t-it .art{justify-content:flex-end;padding:clamp(18px,2.2vw,28px)}
.t-it .ide{flex:1;display:flex;flex-direction:column;border-radius:14px;overflow:hidden;font-family:${mono.family};background:color-mix(in srgb,var(--deep) 86%,#000);border:1px solid color-mix(in srgb,var(--soft) 26%,transparent);box-shadow:0 28px 60px -30px rgba(0,0,0,.7)}
.t-it .ide-bar{display:flex;align-items:center;gap:7px;padding:11px 14px;border-bottom:1px solid color-mix(in srgb,var(--soft) 18%,transparent);font-size:.75rem;color:color-mix(in srgb,var(--paper) 64%,transparent)}
.t-it .dot{flex:none;width:10px;height:10px;border-radius:50%;background:color-mix(in srgb,var(--soft) 34%,transparent)}
.t-it .ide-bar .dot:first-child{background:var(--soft)}
.t-it .ide-file{margin-left:10px;padding:2px 10px;border-radius:6px;background:color-mix(in srgb,var(--soft) 14%,transparent)}
.t-it .ide-code{flex:1;align-content:center;display:grid;counter-reset:it-rad;padding:18px 18px 22px 0;font-size:clamp(.88rem,1.2vw,1.08rem);line-height:1.85;color:var(--paper)}
.t-it .ide-code li{position:relative;counter-increment:it-rad;padding-left:3.4em;overflow-wrap:anywhere}
.t-it .ide-code li::before{content:counter(it-rad);position:absolute;left:0;width:2.2em;text-align:right;color:color-mix(in srgb,var(--paper) 32%,transparent)}
.t-it .ide-code li.i{padding-left:4.8em}
.t-it .ide-code .k{color:var(--soft)}
.t-it .ide-code .s{color:color-mix(in srgb,var(--soft) 55%,var(--paper))}
.t-it .caret{display:inline-block;width:.55em;height:1.15em;margin-left:6px;vertical-align:-.22em;background:var(--soft)}
.t-it .cards{counter-reset:it-kort}
.t-it .cards li{counter-increment:it-kort;border-radius:12px}
.t-it .cards li::before{content:counter(it-kort,decimal-leading-zero);width:auto;height:auto;margin-bottom:2px;background:none;font-family:${mono.family};font-size:.82rem;font-weight:600;letter-spacing:.06em;color:var(--accent)}
.t-it .cards .add-card::before{content:"+";background:none;color:var(--muted)}
.t-it .f-teknik{padding-top:0}
.t-it .f-teknik .chips li{border-radius:8px;font-family:${mono.family};font-weight:600;font-size:.88rem;background:color-mix(in srgb,var(--accent) 7%,var(--paper));border-color:color-mix(in srgb,var(--accent) 26%,var(--line))}
.t-it .f-teknik .chips li::before{content:"#";margin-right:6px;color:var(--accent)}
.t-it.l2 .art{display:block}
.t-it.l2 .ide-code{display:block;padding-block:16px}
@media(max-width:740px){
.t-it .art,.t-it.l2 .art{display:block;padding:12px}
.t-it .ide-code,.t-it.l2 .ide-code{display:block;padding:12px 14px 14px 0;font-size:.8rem;line-height:1.7}
.t-it .ide-bar{padding:9px 12px}
}
@media(prefers-reduced-motion:no-preference){
.t-it .caret{animation:it-blink 1.1s steps(1) infinite}
}
@keyframes it-blink{50%{opacity:0}}
`;

export default defineQuickTheme({
  id: "it",
  match: /^it\b|^tech$|programvara|mjukvara|webbutveckling|spelutveckling/,
  label: "IT & digitalt", nav: "Tjänster", section: "Det här gör vi.", action: "Se våra tjänster",
  headings: ["Digitalt som\nbara fungerar.", "Från idé till\nfärdig lösning."],
  lead: "med teknik som gör vardagen enklare",
  steps: serviceSteps("Berätta om idén eller problemet ni vill lösa.", "Vi bygger, testar och levererar i tydliga steg."),
  stepsHeading: "Från idé till lösning.",
  palettes: [
    ["#f3f4f8", "#101426", "#4c5270", "#d5d8e6", "#101426", "#4b3fe0", "#8ee6d3"],
    ["#f1f5f6", "#0d1b21", "#48606a", "#cfdde1", "#0d1b21", "#0b7a86", "#b6f08a"],
  ],
  display: mono,
  pattern: "radial-gradient(circle at 2px 2px,var(--tint) 2px,transparent 3px) 0 0/26px 26px",
  variants: [
    {
      id: "spel",
      match: /spelutveckling|digitala spel|dataspel|tv-spel/,
      headings: ["Spel med\negen värld.", "Från idé till\nspelbart."],
      lead: "med fokus på spelutveckling",
      steps: serviceSteps("Berätta om spelet, plattformen eller uppdraget.", "Vi prototypar, testar och bygger vidare i tydliga steg."),
      stepsHeading: "Från idé till spelbart.",
    },
  ],
  cardHints: [
    [/systemutveckling|mjukvaruutveckling|programvar/, "Skräddarsydda system och verktyg."],
    [/webb/, "Webbplatser och webbtjänster."],
    [/maskininlärning|artificiell intelligens|\bai\b/, "Modeller och verktyg som lär av data."],
    [/datavetenskap|dataanalys/, "Insikter ur er egen data."],
    [/digitalisering/, "Från manuella steg till digitala flöden."],
    [/spel/, "Spel från första idé till färdig utgåva."],
  ],
  css,
  slots: { heroArt, features },
});
