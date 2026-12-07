import { humanist } from "../fonts";
import { html } from "../html";
import { defineQuickTheme, type QuickFeature, type ThemedRenderContext } from "../types";

/**
 * Handel. Hjältebilden är en hylla med företagets egna sortimentsrader, korten
 * har en tydlig plats för produktbild och «Så handlar ni» visar bara de
 * kanaler företagets egen text nämner (webbutik, butik, grossist). Länkar,
 * villkor och öppettider fylls i byggaren; sidan säger det en gång.
 */

const CARD_HINTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/e-handel|ehandel|webbutik/, "Beställ när det passar."],
  [/detaljhandel/, "Försäljning direkt till kund."],
  [/partihandel|grossist/, "Försäljning till företag och återförsäljare."],
  [/present/, "Till den ni vill glädja."],
];
const HINT_TEXTS = new Set(CARD_HINTS.map(([, text]) => text));

/** Företagets egen text ur registret, i gemener. Temats stödrader räknas inte. */
function ownText(ctx: ThemedRenderContext): string {
  return [ctx.category, ...ctx.offerings.flatMap((item) => [item.title, HINT_TEXTS.has(item.description) ? "" : item.description])].join("\n").toLocaleLowerCase("sv-SE");
}

const ONLINE = /e-handel|ehandel|webbutik|webbhandel|näthandel|internethandel|via internet|\bonline\b|postorder/;
const SHOP = /detaljhandel|\bbutik|kiosk|\bdetalj\b/;
const WHOLESALE = /partihandel|grossist|\bparti\b|återförsälj/;

function isOnline(ctx: ThemedRenderContext): boolean {
  return ctx.variant === "e-handel" || ONLINE.test(ownText(ctx));
}

/** Första bokstaven i raden, för den ritade produktbilden. */
function initial(title: string): string {
  return ([...title.replace(/^[^\p{L}\p{N}]+/u, "")][0] ?? "•").toLocaleUpperCase("sv-SE");
}

function widths(count: number): string[] {
  if (count === 1) return ["w3", "w3"];
  if (count === 2) return ["w2", "w2", "w2"];
  const list = Array.from({ length: count }, () => "w2");
  if (count % 3 === 2) list.splice(count - 2, 2, "w3", "w3");
  if (count % 3 === 1) list.splice(count - 4, 4, "w3", "w3", "w3", "w3");
  return list;
}

function heroArt(ctx: ThemedRenderContext) {
  const items = ctx.shortTitles.slice(0, 4);
  const list = items.length > 0 ? items : [ctx.category];
  // Hyllan har alltid fyra platser; tomma förpackningar utan text fyller ut den.
  const blanks = Array.from({ length: 4 - list.length }, () => html`<div class="item blank"><span class="pkg"></span></div>`);
  return html`<div class="shelf">${list.map((title) => html`<div class="item"><span class="pkg"><b>${initial(title)}</b></span><span class="tag">${title}</span></div>`)}${blanks}</div>${ctx.place ? html`<span class="art-tag">${ctx.place}</span>` : ""}`;
}

function cards(ctx: ThemedRenderContext) {
  const list = widths(ctx.offerings.length);
  const rows = ctx.offerings.map((item, index) => html`<li class="${list[index]}${item.title.length > 48 ? " long" : ""}"><div class="ph" aria-hidden="true"><b>${initial(item.title)}</b><span>Bild</span></div><div class="txt"><h3>${item.title}</h3>${item.description ? html`<p>${item.description}</p>` : ""}</div></li>`);
  const add = ctx.offerings.length <= 2
    ? html`<li class="add-card ${list.at(-1)}"><div class="txt"><h3>Plats för mer</h3><p>Fler varor och kategorier lägger ni till i byggaren.</p></div></li>`
    : "";
  return html`${rows}${add}`;
}

function channels(ctx: ThemedRenderContext): QuickFeature {
  const text = ownText(ctx);
  const tiles = [];
  if (isOnline(ctx)) tiles.push(html`<li class="ch-web"><span class="ico" aria-hidden="true"></span><h3>Webbutik</h3><p>Beställ när det passar, var ni än är.</p></li>`);
  if (SHOP.test(text)) tiles.push(html`<li class="ch-shop"><span class="ico" aria-hidden="true"></span><h3>Butik</h3><p>Handla direkt hos oss.</p></li>`);
  if (WHOLESALE.test(text)) tiles.push(html`<li class="ch-bulk"><span class="ico" aria-hidden="true"></span><h3>För företag</h3><p>Försäljning till företag och återförsäljare.</p></li>`);
  if (tiles.length === 0) tiles.push(html`<li class="ch-order"><span class="ico" aria-hidden="true"></span><h3>Beställning</h3><p>Hör av er med det ni vill beställa.</p></li>`);
  if (tiles.length < 3) tiles.push(html`<li class="ch-ask"><span class="ico" aria-hidden="true"></span><h3>Fråga oss</h3><p>Undrar ni över något i sortimentet? Hör av er.</p></li>`);
  return {
    id: "handla", placement: "after-offer", eyebrow: "Handla", title: "Så handlar ni.",
    body: html`<ul class="channels n${tiles.length}">${tiles}</ul><p class="channels-note">Länkar, adress, öppettider och villkor lägger ni till i byggaren.</p>`,
  };
}

export default defineQuickTheme({
  id: "handel",
  match: /^handel|^retail$|^ecommerce$|e-handel|butik/,
  label: "Handel", nav: "Sortiment", section: "Det här hittar ni hos oss.", action: "Se sortimentet",
  headings: ["Rätt saker,\nnära till hands.", "Välkommen in\ntill oss."],
  lead: "med ett utbud valt med omsorg",
  steps: [
    { title: "Se utbudet", description: "Här presenterar vi det vi säljer." },
    { title: "Ställ en fråga", description: "Hör av er om ni undrar över något." },
    { title: "Handla", description: "Beställ eller kom förbi när det passar." },
  ],
  stepsHeading: "Så handlar ni hos oss.",
  palettes: [
    ["#f7f5f0", "#191d27", "#555b68", "#dcd9cf", "#1b2340", "#2f4fb5", "#f5c451"],
    ["#f5f4ef", "#1f2a2c", "#566366", "#d8dcd6", "#1f2a2c", "#1f6f6b", "#f7b59b"],
  ],
  display: humanist,
  pattern: "radial-gradient(circle at 10px 10px,var(--tint) 3px,transparent 4px) 0 0/28px 28px",
  variants: [
    {
      id: "e-handel",
      match: /e-handel|ehandel|webbutik|näthandel|internet/,
      headings: ["Rätt saker,\nnära till hands.", "Handla när\ndet passar."],
      steps: [
        { title: "Se utbudet", description: "Här presenterar vi det vi säljer." },
        { title: "Ställ en fråga", description: "Hör av er om ni undrar över något." },
        { title: "Beställ", description: "Beställ när det passar er." },
      ],
    },
  ],
  cardHints: CARD_HINTS,
  css: `
.t-handel h1{letter-spacing:-.045em}
.t-handel h2{letter-spacing:-.035em}
.t-handel .art{justify-content:flex-end;padding-top:clamp(64px,7vw,88px)}
.t-handel .shelf{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:22px 18px}
.t-handel .item{display:flex;flex-direction:column;align-items:flex-start;justify-content:flex-end;gap:12px;padding-bottom:14px;border-bottom:6px solid color-mix(in srgb,var(--soft) 55%,var(--deep))}
.t-handel .pkg{display:grid;place-items:center;width:clamp(64px,7vw,92px);aspect-ratio:3/4;border-radius:10px 10px 6px 6px;background:var(--soft);color:var(--deep);box-shadow:inset 0 10px 0 color-mix(in srgb,var(--deep) 14%,transparent)}
.t-handel .item:nth-child(2) .pkg{aspect-ratio:1;border-radius:50% 50% 12px 12px;background:var(--paper)}
.t-handel .item:nth-child(3) .pkg{aspect-ratio:4/5;border-radius:18px;background:color-mix(in srgb,var(--soft) 55%,var(--paper))}
.t-handel .item:nth-child(4) .pkg{aspect-ratio:5/4;border-radius:6px;background:color-mix(in srgb,var(--accent) 45%,var(--paper))}
.t-handel .blank .pkg{opacity:.35;box-shadow:none}
.t-handel .blank{border-bottom-color:color-mix(in srgb,var(--soft) 55%,var(--deep))}
.t-handel .pkg b{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:clamp(1.6rem,2.6vw,2.3rem);line-height:1}
.t-handel .tag{position:relative;max-width:100%;padding:5px 12px 5px 22px;border-radius:4px 8px 8px 4px;background:var(--paper);color:var(--ink);font-size:.86rem;font-weight:650;line-height:1.3;overflow-wrap:break-word}
.t-handel .tag::before{content:"";position:absolute;left:8px;top:50%;width:6px;height:6px;margin-top:-3px;border-radius:50%;background:var(--deep)}
.t-handel.l1 .art{background:var(--pattern),color-mix(in srgb,var(--paper) 7%,var(--deep))}
.t-handel.l2 .art{flex-direction:row;align-items:flex-end;padding-top:26px}
.t-handel.l2 .shelf{flex:1;grid-template-columns:repeat(4,minmax(0,1fr))}
.t-handel.l2 .art-tag{position:absolute;margin:0}
.t-handel .cards li{padding:0;overflow:hidden}
.t-handel .cards li::before{display:none}
.t-handel .ph{position:relative;display:grid;place-items:center;height:clamp(118px,11vw,150px);background:var(--pattern),color-mix(in srgb,var(--accent) 12%,var(--paper));color:var(--accent)}
.t-handel .cards li:nth-child(3n+2) .ph{background:var(--pattern),color-mix(in srgb,var(--soft) 40%,var(--paper));color:var(--deep)}
.t-handel .cards li:nth-child(3n) .ph{background:var(--pattern),color-mix(in srgb,var(--deep) 10%,var(--paper));color:var(--ink)}
.t-handel .ph b{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:3rem;line-height:1;opacity:.85}
.t-handel .ph span{position:absolute;right:12px;bottom:10px;padding:2px 9px;border-radius:999px;background:var(--card);color:var(--muted);font-size:.68rem;font-weight:700;letter-spacing:.12em;text-transform:uppercase}
.t-handel .txt{display:flex;flex-direction:column;gap:6px;padding:20px 22px 24px}
.t-handel .cards .add-card{justify-content:center}
.t-handel .channels{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,250px),1fr));gap:18px}
.t-handel .channels li{display:flex;flex-direction:column;gap:8px;padding:0 24px 26px;border-radius:18px;border:1px solid var(--line);background:var(--card);overflow:hidden}
.t-handel .channels .ico{display:block;height:34px;margin:0 -24px 14px;background:color-mix(in srgb,var(--accent) 14%,var(--paper))}
.t-handel .ch-shop .ico{background:repeating-linear-gradient(90deg,var(--accent) 0 22px,var(--card) 22px 44px);border-radius:0 0 50% 50%/0 0 12px 12px}
.t-handel .ch-web .ico{background:radial-gradient(circle at 20px 50%,var(--accent) 4px,transparent 5px),radial-gradient(circle at 36px 50%,var(--soft) 4px,transparent 5px),radial-gradient(circle at 52px 50%,var(--line) 4px,transparent 5px),color-mix(in srgb,var(--deep) 8%,var(--paper))}
.t-handel .ch-bulk .ico{background:linear-gradient(90deg,transparent 24px,var(--accent) 24px 64px,transparent 64px 70px,var(--soft) 70px 110px,transparent 110px) 0 8px/100% 18px no-repeat,color-mix(in srgb,var(--deep) 8%,var(--paper))}
.t-handel .ch-order .ico,.t-handel .ch-ask .ico{background:linear-gradient(90deg,var(--accent) 0 28%,color-mix(in srgb,var(--accent) 14%,var(--paper)) 28%)}
.t-handel .channels h3{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:1.3rem;line-height:1.2}
.t-handel .channels p{color:var(--muted);font-size:.94rem}
.t-handel .channels-note{margin-top:18px;color:var(--muted);font-size:.9rem}
.t-handel .f-handla{background:color-mix(in srgb,var(--accent) 6%,var(--paper));border-block:1px solid var(--line)}
@media(max-width:740px){
.t-handel .art,.t-handel.l2 .art{display:block;padding:18px}
.t-handel .shelf,.t-handel.l2 .shelf{grid-template-columns:minmax(0,1fr);gap:10px}
.t-handel .blank{display:none}
.t-handel .item{min-width:0;flex-direction:row;align-items:center;justify-content:flex-start;gap:10px;padding-bottom:8px;border-bottom-width:4px}
.t-handel .pkg{width:32px;flex:none}
.t-handel .pkg b{font-size:1.15rem}
.t-handel .tag{min-width:0;padding:3px 10px 3px 18px;font-size:.84rem}
.t-handel .tag::before{left:6px}
.t-handel .art-tag,.t-handel.l2 .art-tag{display:inline-block;position:static;margin-top:14px}
.t-handel .cards li{flex-direction:row;align-items:stretch}
.t-handel .ph{flex:none;width:88px;height:auto}
.t-handel .ph b{font-size:1.8rem}
.t-handel .ph span{display:none}
.t-handel .txt{padding:16px 16px 18px}
.t-handel .channels li{padding:0 20px 20px}
.t-handel .channels .ico{margin:0 -20px 10px;height:26px}
}
`,
  slots: {
    heroArt,
    cards,
    features: (ctx) => [channels(ctx)],
    hideSteps: () => true,
  },
});
