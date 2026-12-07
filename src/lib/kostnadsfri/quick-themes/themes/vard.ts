import { serif } from "../fonts";
import { html, type SafeHtml } from "../html";
import { defineQuickTheme, type QuickFeature, type ThemedRenderContext } from "../types";

/**
 * Hälsa och välmående: en välvd skylt i hjälten, utbudet som en salongsmeny
 * (priser nämns en gång under menyn) och en ruta med besöksinformation när
 * orten är känd. Kurser (simskola, dans, yoga) får målgrupperna
 * som verksamhetstexten själv nämner.
 */

type MenuKind = "behandlingar" | "kurser" | "tjanster";

const TREATMENT = /frisör|skönhet|massage|hudvård|(?<!\p{L})hud(?!\p{L})|naglar|nagel|(?<!\p{L})spa(?!\p{L})|behandling|fransar|bryn|tandvård|tandläk|fotvård|naprapat|kiroprakt|fysioterap|zonterap|akupunktur|estetisk|salong|klippning/u;

export function vardMenuKind(ctx: ThemedRenderContext): MenuKind {
  if (ctx.variant === "kurs") return "kurser";
  if (ctx.variant === "omsorg") return "tjanster";
  const text = [ctx.category, ...ctx.offerings.map((item) => item.title)].join("\n").toLocaleLowerCase("sv-SE");
  return TREATMENT.test(text) ? "behandlingar" : "tjanster";
}

// Priser och tider sägs en gång under menyn, aldrig per rad.
const MENU: Record<MenuKind, { label: string; more: string; add: string; note?: string }> = {
  behandlingar: { label: "Behandlingar", more: "Fler behandlingar", add: "Fler rader och priser lägger ni till i byggaren.", note: "Priser lägger ni till i byggaren." },
  kurser: { label: "Kurser", more: "Fler kurser", add: "Fler rader och tider lägger ni till i byggaren.", note: "Tider och priser lägger ni till i byggaren." },
  tjanster: { label: "Tjänster", more: "Fler tjänster", add: "Fler rader lägger ni till i byggaren." },
};

const AUDIENCES: ReadonlyArray<readonly [RegExp, string]> = [
  [/allmänhet/u, "Allmänheten"],
  [/förening/u, "Föreningar"],
  [/(?<!\p{L})skol(?:a|an|or|orna)(?!\p{L})/u, "Skolor"],
  [/(?<!\p{L})företag(?:en)?(?!\p{L})/u, "Företag"],
  [/privatperson/u, "Privatpersoner"],
  [/(?<!\p{L})kommun(?:er|erna)?(?!\p{L})/u, "Kommuner"],
  [/(?<!\p{L})organisationer(?!\p{L})/u, "Organisationer"],
];

/** Målgrupper som verksamhetstexten nämner, i listans ordning. */
export function vardAudiences(ctx: ThemedRenderContext): string[] {
  const text = [ctx.introduction, ctx.about, ...ctx.offerings.flatMap((item) => [item.title, item.description])]
    .join("\n").toLocaleLowerCase("sv-SE");
  return AUDIENCES.filter(([pattern]) => pattern.test(text)).map(([, label]) => label);
}

function heroArt(ctx: ThemedRenderContext): SafeHtml {
  const titles = (ctx.shortTitles.length > 0 ? ctx.shortTitles : [ctx.category]).slice(0, 3);
  return html`<div class="arch"><p class="arch-label">${MENU[vardMenuKind(ctx)].label}</p><ul class="arch-list">${titles.map((title) => html`<li>${title}</li>`)}</ul>${ctx.place ? html`<p class="arch-place">${ctx.place}</p>` : ""}</div>`;
}

function cards(ctx: ThemedRenderContext): SafeHtml {
  const menu = MENU[vardMenuKind(ctx)];
  const rows = ctx.offerings.map((item) => html`<li class="item${item.title.length > 48 ? " long" : ""}"><div class="item-row"><h3>${item.title}</h3></div>${item.description ? html`<p>${item.description}</p>` : ""}</li>`);
  const add = ctx.offerings.length <= 2
    ? html`<li class="item add"><div class="item-row"><h3>${menu.more}</h3></div><p>${menu.add}</p></li>`
    : menu.note ? html`<li class="menu-note"><p>${menu.note}</p></li>` : "";
  return html`${rows}${add}`;
}

function features(ctx: ThemedRenderContext): QuickFeature[] {
  const list: QuickFeature[] = [];
  const kind = vardMenuKind(ctx);
  const audiences = vardAudiences(ctx);
  if (kind === "kurser" && audiences.length >= 2) {
    list.push({
      id: "for-vem", placement: "after-offer", eyebrow: "För vem", title: "Vi vänder oss till.",
      body: html`<ul class="chips">${audiences.map((audience) => html`<li>${audience}</li>`)}</ul>`,
    });
  }
  // Besöksrutan visas när orten är känd; det som saknas nämns en gång.
  if (ctx.place) {
    const missing = kind === "kurser" ? "Anmälan, kurstider och vad som ska tas med" : "Öppettider, bokning och tillgänglighet";
    list.push({
      id: "besok", placement: "after-about", eyebrow: kind === "kurser" ? "Praktiskt" : "Besöksinfo",
      title: kind === "kurser" ? "Bra att veta innan första gången." : "Bra att veta inför besöket.",
      body: html`<div class="visit"><dl class="visit-rows"><div><dt>Ort</dt><dd>${ctx.place}</dd></div></dl><p class="visit-note">${missing} lägger ni till i byggaren.</p></div>`,
    });
  }
  return list;
}

const css = `
.t-vard h1{letter-spacing:-.025em}
.t-vard h1 em{font-style:italic}
.t-vard .mono{border-radius:50%;min-width:42px;height:42px;background:var(--soft);color:var(--deep)}
.t-vard .art{align-items:center;justify-content:center;padding:clamp(26px,3vw,40px) clamp(26px,3vw,40px) 0}
.t-vard .arch{position:relative;display:grid;justify-items:center;align-content:start;gap:14px;width:min(100%,340px);min-height:clamp(270px,30vw,400px);padding:clamp(54px,6vw,76px) 28px 34px;border-radius:999px 999px 0 0;background:var(--soft);color:var(--deep);text-align:center}
.t-vard .arch::before{content:"";position:absolute;inset:-12px -12px 0;border:1px solid color-mix(in srgb,var(--soft) 55%,transparent);border-bottom:0;border-radius:999px 999px 0 0}
.t-vard .arch-label{font-size:.72rem;font-weight:700;letter-spacing:.2em;text-transform:uppercase}
.t-vard .arch-list{display:grid;gap:4px}
.t-vard .arch-list li{font-family:var(--display);font-style:italic;font-size:clamp(1.2rem,1.9vw,1.55rem);line-height:1.3;overflow-wrap:break-word}
.t-vard .arch-list li+li::before{content:"";display:block;width:18px;height:1px;margin:8px auto 10px;background:currentColor;opacity:.4}
.t-vard .arch-place{margin-top:auto;padding-top:14px;font-size:.72rem;font-weight:700;letter-spacing:.2em;text-transform:uppercase;opacity:.75}
.t-vard .offer .section-head{margin-inline:auto;text-align:center}
.t-vard .cards{grid-template-columns:repeat(2,minmax(0,1fr));gap:0 clamp(28px,5vw,64px);padding:clamp(24px,4vw,48px) clamp(22px,4vw,56px);border-radius:28px;background:var(--card);border:1px solid var(--line)}
.t-vard .cards li.item{grid-column:auto;gap:4px;min-height:0;padding:20px 0;border:0;border-bottom:1px solid var(--line);border-radius:0;background:none}
.t-vard .cards li.item::before{content:none}
.t-vard .item-row{display:flex;align-items:baseline;gap:12px;min-width:0}
.t-vard .item-row h3{min-width:0;font-family:var(--display);font-weight:400;font-size:clamp(1.15rem,1.6vw,1.35rem);line-height:1.3}
.t-vard .cards li.long h3{font-size:1.08rem}
.t-vard .cards li.add{border-bottom-style:dashed}
.t-vard .cards li.add h3{color:var(--muted);font-style:italic}
.t-vard .cards .menu-note{grid-column:1/-1;padding:16px 0 0;border:0;background:none}
.t-vard .cards .menu-note::before{content:none}
.t-vard .cards .menu-note p{font-style:italic}
.t-vard .f-for-vem{padding-top:0}
.t-vard .f-for-vem .section-head{margin-inline:auto;text-align:center}
.t-vard .f-for-vem .chips{justify-content:center}
.t-vard .f-for-vem .chips li{border:0;background:color-mix(in srgb,var(--soft) 55%,var(--paper));color:var(--deep);font-family:var(--display);font-weight:400;font-size:1.02rem}
.t-vard .f-besok{padding-top:0}
.t-vard .visit{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:clamp(24px,5vw,80px);align-items:start}
.t-vard .visit-note{font-family:var(--display);font-size:clamp(1.1rem,1.5vw,1.3rem);line-height:1.5;color:var(--muted)}
.t-vard .visit-rows{display:grid;border-top:1px solid var(--ink)}
.t-vard .visit-rows div{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 16px;padding:16px 0;border-bottom:1px solid var(--line)}
.t-vard .visit-rows dt{font-family:var(--display);font-size:1.12rem}
.t-vard .visit-rows dd{font-weight:600}
.t-vard .steps li::before{content:counter(steg);font-style:italic;font-size:1.4rem;letter-spacing:0}
.t-vard.l1 .art{background:var(--pattern)}
.t-vard.l2 .art{display:block;padding:clamp(18px,2.4vw,26px)}
.t-vard.l2 .arch{width:100%;min-height:0;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:12px 32px;padding:20px 34px;border-radius:999px;text-align:left}
.t-vard.l2 .arch::before{inset:-8px;border-bottom:1px solid color-mix(in srgb,var(--soft) 55%,transparent);border-radius:999px}
.t-vard.l2 .arch-list{display:flex;flex-wrap:wrap;gap:4px 26px}
.t-vard.l2 .arch-list li+li::before{display:none}
.t-vard.l2 .arch-place{margin:0;padding:0}
@media(max-width:900px){.t-vard .cards{grid-template-columns:1fr}}
@media(max-width:740px){
.t-vard .art{padding:18px 18px 0}
.t-vard.l2 .art{padding:12px}
.t-vard .arch{width:min(100%,300px);min-height:0;margin-inline:auto;padding:38px 20px 20px;gap:10px}
.t-vard .arch::before{inset:-7px -7px 0}
.t-vard.l2 .arch{width:100%;grid-template-columns:1fr;justify-items:center;text-align:center;padding:16px 20px;border-radius:26px}
.t-vard.l2 .arch::before{border-radius:32px}
.t-vard.l2 .arch-list{justify-content:center}
.t-vard .arch-list li{font-size:1.1rem}
.t-vard .cards{padding:6px 20px;border-radius:22px}
.t-vard .cards li.item{padding:16px 0}
.t-vard .item-row{flex-wrap:wrap;row-gap:2px}
.t-vard .visit{grid-template-columns:1fr}
}
`;

export default defineQuickTheme({
  id: "vard",
  match: /frisor|skonhet|^vard|omsorg|halsa|^health$|life science|lakemedel|tandvard|massage/,
  label: "Hälsa & välmående", nav: "Tjänster", section: "Det här erbjuder vi.", action: "Se vad vi erbjuder",
  headings: ["Tid för\ndig.", "Omtanke i\nvarje detalj."],
  lead: "med omtanke i varje möte",
  steps: [
    { title: "Hör av er", description: "Berätta vad ni önskar hjälp med." },
    { title: "Boka en tid", description: "Vi hittar en tid som passar." },
    { title: "Välkommen", description: "Vi tar hand om resten." },
  ],
  stepsHeading: "Så bokar ni.",
  palettes: [
    ["#f8f3f0", "#2a2024", "#6a5a60", "#e7d9d8", "#2a2024", "#a8506a", "#f2cdbf"],
    ["#f1f6f3", "#16272a", "#4f6568", "#d2e0db", "#16272a", "#287a73", "#cfe8c9"],
  ],
  display: serif,
  pattern: "radial-gradient(ellipse at 30% 30%,var(--tint),transparent 58%),radial-gradient(ellipse at 76% 70%,var(--tint),transparent 52%)",
  variants: [
    {
      id: "kurs",
      match: /simskol|kurser|utbilda|instruktör|yoga|dans/,
      headings: ["Lär dig\nnågot nytt.", "Rörelse för\nalla åldrar."],
      lead: "med glädje och trygghet i fokus",
      steps: [
        { title: "Hör av er", description: "Berätta vad ni är intresserade av." },
        { title: "Anmälan", description: "Vi hittar en plats som passar." },
        { title: "Välkommen", description: "Vi ses på första tillfället." },
      ],
      stepsHeading: "Så anmäler ni er.",
    },
    {
      // Hemtjänst, assistans och boenden: ingen bokning av en tid, utan ett första samtal.
      // Bara verksamhetstexten räknas: etiketten «Vård/Omsorg» har även terapeuter och kliniker.
      id: "omsorg",
      match: /\n[\s\S]*(?:hemtjänst|omsorg|personlig assistans|assistansverksamhet|äldreboende|(?<!\p{L})lss(?!\p{L})|stödboende)/u,
      headings: ["Omsorg i\nvarje möte.", "Trygghet i\nvardagen."],
      lead: "med trygghet och respekt i fokus",
      steps: [
        { title: "Hör av er", description: "Berätta om behovet och vem det gäller." },
        { title: "Ett första samtal", description: "Vi går igenom önskemål och hur stödet kan se ut." },
        { title: "Vi kommer igång", description: "Stödet börjar som ni har kommit överens om." },
      ],
      stepsHeading: "Så kommer ni igång.",
    },
  ],
  cardHints: [
    [/frisör|klippning/, "Klippning, färg och form."],
    [/massage/, "Behandlingar för kropp och återhämtning."],
    [/hudvård|skönhet/, "Behandlingar för hud och välmående."],
    [/simskol|simundervisning/, "Undervisning i simning."],
  ],
  css,
  slots: { heroArt, cards, features },
});
