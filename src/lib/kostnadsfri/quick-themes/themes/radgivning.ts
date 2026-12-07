import { serif, serviceSteps } from "../fonts";
import { html, type SafeHtml } from "../html";
import { defineQuickTheme, type QuickFeature, type ThemedRenderContext } from "../types";

/**
 * Rådgivning: ett register över expertområden i hjälten, tjänsterna som ett
 * numrerat index i två spalter och en checklista inför första samtalet.
 * Uppdragsformer visas bara när verksamhetstexten själv nämner minst två.
 */

const cap = (text: string) => text.charAt(0).toLocaleUpperCase("sv-SE") + text.slice(1);

/** «Konsultverksamhet inom teknisk projektledning» visas som «Teknisk projektledning». */
export function radgivningTitle(title: string): string {
  const rest = title.replace(/^(?:konsultverksamhet|konsulttjänster|konsultation|rådgivning|tjänster)\s+(?:inom|kring|avseende)\s+/iu, "");
  return rest.length >= 4 && rest !== title ? cap(rest) : title;
}

const FORMS: ReadonlyArray<readonly [RegExp, string, string]> = [
  [/rådgivning|konsult/u, "Rådgivning", "Stöd i enskilda frågor eller löpande över tid."],
  [/projektledning|projekt(?!\p{L})/u, "Projekt", "Ett avgränsat uppdrag med mål och tidplan."],
  [/interim/u, "Interimsuppdrag", "En tillfällig roll i er organisation."],
  [/utbildning|föreläsning|workshop|kurs(?:er)?(?!\p{L})/u, "Utbildning", "Kunskap som stannar kvar i organisationen."],
  [/utredning|granskning|analys/u, "Utredning", "Underlag och analys inför ett beslut."],
];

/** Uppdragsformer som texten nämner, i listans ordning. */
export function radgivningForms(ctx: ThemedRenderContext): Array<readonly [string, string]> {
  const text = [ctx.introduction, ctx.about, ...ctx.offerings.flatMap((item) => [item.title, item.description])]
    .join("\n").toLocaleLowerCase("sv-SE");
  return FORMS.filter(([pattern]) => pattern.test(text)).map(([, title, body]) => [title, body] as const);
}

const PREP: Record<string, readonly string[]> = {
  ekonomi: ["Senaste bokslut eller årsredovisning", "Hur bokföringen sköts i dag", "Vilka system ni använder", "Frågor inför nästa deklaration"],
  juridik: ["En kort bakgrund och tidslinje", "Avtal, beslut och andra handlingar", "Vad ni vill uppnå", "Tidsfrister att hålla"],
  regulatorisk: ["Produkten och dess avsedda användning", "Vilka marknader som är aktuella", "Dokumentation som redan finns", "Tidplan och milstolpar"],
  standard: ["Var ni står i dag", "Vad ni vill uppnå och till när", "Vem som fattar beslut", "Underlag som redan finns"],
};

function heroArt(ctx: ThemedRenderContext): SafeHtml {
  const named = ctx.offerings.map((item) => radgivningTitle(item.title)).filter((title) => title.length <= 48);
  const titles = (named.length > 0 ? named : [ctx.category]).slice(0, 4);
  return html`<div class="dossier"><p class="dossier-label">Expertområden</p><ol class="dossier-list">${titles.map((title) => html`<li>${title}</li>`)}</ol>${ctx.place ? html`<p class="dossier-foot">${ctx.place}</p>` : ""}</div>`;
}

function cards(ctx: ThemedRenderContext): SafeHtml {
  const rows = ctx.offerings.map((item) => {
    const title = radgivningTitle(item.title);
    return html`<li class="row${title.length > 48 ? " long" : ""}"><div><h3>${title}</h3>${item.description ? html`<p>${item.description}</p>` : ""}</div></li>`;
  });
  const add = ctx.offerings.length <= 2
    ? html`<li class="row add"><div><h3>Fler områden</h3><p>Läggs till i byggaren.</p></div></li>`
    : "";
  return html`${rows}${add}`;
}

function features(ctx: ThemedRenderContext): QuickFeature[] {
  const list: QuickFeature[] = [];
  const forms = radgivningForms(ctx);
  // Rådgivning och projekt säger nästan alla konsulter; blocket visas när texten säger mer än så.
  if (forms.length >= 2 && forms.some(([title]) => title !== "Rådgivning" && title !== "Projekt")) {
    list.push({
      id: "uppdrag", placement: "after-offer", eyebrow: "Uppdrag", title: "Så kan ett uppdrag se ut.",
      body: html`<dl class="forms">${forms.map(([title, body]) => html`<div><dt>${title}</dt><dd>${body}</dd></div>`)}</dl>`,
    });
  }
  const items = PREP[ctx.variant ?? ""] ?? PREP.standard;
  list.push({
    id: "forsta-samtalet", placement: "after-steps", eyebrow: "Inför första samtalet", title: "Bra att ha tänkt på.",
    body: html`<div class="prep"><p class="prep-note">Ett första samtal blir mer givande när några saker är tänkta i förväg. Allt behöver inte vara klart.</p><ul class="checks">${items.map((item) => html`<li>${item}</li>`)}</ul></div>`,
  });
  return list;
}

const css = `
.t-radgivning h1{letter-spacing:-.025em}
.t-radgivning.l2 h1{font-size:clamp(2.5rem,5.2vw,4.4rem)}
.t-radgivning h1 em{font-style:italic}
.t-radgivning .mono{border-radius:50%;min-width:42px;height:42px}
.t-radgivning .action{border-radius:4px}
.t-radgivning .ghost{border-radius:4px}
.t-radgivning .art{justify-content:center}
.t-radgivning .art::after{content:"";position:absolute;inset:12px;border:1px solid color-mix(in srgb,var(--soft) 30%,transparent);border-radius:16px;pointer-events:none}
.t-radgivning .dossier{position:relative;z-index:1;display:grid;gap:18px;padding:clamp(8px,1.6vw,22px)}
.t-radgivning .dossier-label{font-size:.74rem;font-weight:700;letter-spacing:.2em;text-transform:uppercase;color:var(--soft)}
.t-radgivning .dossier-list{counter-reset:rg-idx;display:grid;border-top:1px solid color-mix(in srgb,var(--soft) 40%,transparent)}
.t-radgivning .dossier-list li{counter-increment:rg-idx;display:flex;align-items:baseline;gap:18px;padding:13px 0;border-bottom:1px solid color-mix(in srgb,var(--soft) 22%,transparent);font-family:var(--display);font-size:clamp(1.15rem,1.9vw,1.55rem);line-height:1.2;color:var(--paper)}
.t-radgivning .dossier-list li::before{content:counter(rg-idx,upper-roman);flex:none;width:2.2em;font-size:.72em;letter-spacing:.06em;color:var(--soft)}
.t-radgivning .dossier-foot{font-size:.74rem;font-weight:700;letter-spacing:.2em;text-transform:uppercase;color:color-mix(in srgb,var(--soft) 80%,transparent)}
.t-radgivning .cards{grid-template-columns:repeat(2,minmax(0,1fr));gap:0 clamp(28px,5vw,72px);counter-reset:rg-kort}
.t-radgivning .cards li.row{grid-column:auto;counter-increment:rg-kort;flex-direction:row;align-items:baseline;gap:22px;min-height:0;padding:24px 0 28px;border:0;border-top:1px solid var(--line);border-radius:0;background:none}
.t-radgivning .cards li.row::before{content:counter(rg-kort,decimal-leading-zero);flex:none;width:2em;height:auto;margin:0;border-radius:0;background:none;font-family:var(--display);font-size:1.05rem;color:var(--accent)}
.t-radgivning .cards li.row>div{display:grid;gap:6px;min-width:0}
.t-radgivning .cards h3{font-family:var(--display);font-weight:400;font-size:clamp(1.25rem,1.8vw,1.5rem);line-height:1.25;letter-spacing:-.01em}
.t-radgivning .cards li.long h3{font-size:1.15rem}
.t-radgivning .cards li.add::before{content:"+";color:var(--muted)}
.t-radgivning .cards li.add h3{color:var(--muted)}
.t-radgivning .f-uppdrag{padding-top:0}
.t-radgivning .forms{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:16px}
.t-radgivning .forms div{padding:22px 22px 24px;border-radius:6px;background:color-mix(in srgb,var(--accent) 6%,var(--paper));border-left:3px solid var(--soft)}
.t-radgivning .forms dt{font-family:var(--display);font-size:1.2rem;line-height:1.25}
.t-radgivning .forms dd{margin-top:6px;color:var(--muted);font-size:.94rem}
.t-radgivning .f-forsta-samtalet{background:color-mix(in srgb,var(--soft) 16%,var(--paper))}
.t-radgivning .prep{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:clamp(24px,5vw,80px);align-items:start}
.t-radgivning .prep-note{font-family:var(--display);font-size:clamp(1.15rem,1.6vw,1.4rem);line-height:1.45}
.t-radgivning .prep .checks{grid-template-columns:1fr}
.t-radgivning.l2 .art{display:block;padding:clamp(20px,2.6vw,30px)}
.t-radgivning.l2 .art::after{inset:8px}
.t-radgivning.l2 .dossier{grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:18px 32px;padding:4px 10px}
.t-radgivning.l2 .dossier-list{display:flex;flex-wrap:wrap;gap:6px 30px;border:0}
.t-radgivning.l2 .dossier-list li{padding:0;border:0;font-size:clamp(1.05rem,1.5vw,1.3rem)}
.t-radgivning.l2 .dossier-list li::before{width:auto}
@media(max-width:900px){.t-radgivning .cards{grid-template-columns:1fr}}
@media(max-width:740px){
.t-radgivning .art,.t-radgivning.l2 .art{display:block;padding:14px}
.t-radgivning .art::after{inset:6px;border-radius:14px}
.t-radgivning .dossier,.t-radgivning.l2 .dossier{grid-template-columns:1fr;gap:10px;padding:6px 8px}
.t-radgivning .dossier-list li,.t-radgivning.l2 .dossier-list li{padding:8px 0;font-size:1.02rem}
.t-radgivning.l2 .dossier-list{display:grid;gap:0}
.t-radgivning .cards li.row{padding:18px 0 20px;gap:16px}
.t-radgivning .prep{grid-template-columns:1fr}
}
`;

export default defineQuickTheme({
  id: "radgivning",
  // Life science och läkemedel är oftast regulatoriska konsulter, inte vård.
  match: /^konsult|^consulting$|ekonomi|redovisning|revision|juridik|finans|forsakring/,
  label: "Rådgivning", nav: "Tjänster", section: "Det här hjälper vi till med.", action: "Se våra tjänster",
  headings: ["Råd som gör\nskillnad.", "Klarhet inför\nvarje beslut."],
  lead: "med kunskap och ett tydligt arbetssätt",
  steps: serviceSteps("Berätta om läget och vad ni vill uppnå.", "Vi arbetar strukturerat mot målet."),
  stepsHeading: "Så går ett uppdrag till.",
  palettes: [
    ["#f4f2ec", "#141d2b", "#515b6b", "#d5d6d2", "#141d2b", "#1d3f72", "#c8b27a"],
    ["#f2f3f0", "#18201d", "#525c57", "#d5d9d3", "#18201d", "#2f5d4a", "#c9b98a"],
  ],
  display: serif,
  pattern: "repeating-linear-gradient(90deg,var(--tint) 0 1px,transparent 1px 16px)",
  variants: [
    {
      // Regulatoriska konsulter inom läkemedel och medicinteknik.
      id: "regulatorisk",
      match: /regulator|life science|läkemedel|medicinteknik/,
      headings: ["Rätt krav\nfrån början.", "Regelverk\nmed överblick."],
      lead: "med kunskap om krav och regelverk",
    },
    {
      id: "juridik",
      match: /juridik|juridisk|advokat|jurist/,
      headings: ["Juridik med\ntydliga besked.", "Rätt stöd i\nrätt läge."],
      lead: "med tydliga besked i juridiska frågor",
    },
    {
      id: "ekonomi",
      match: /redovisning|bokföring|revision|revisor|lönehantering|bokslut|ekonomitjänst/,
      headings: ["Ordning i\nsiffrorna.", "Ekonomi med\növerblick."],
      lead: "med ordning och överblick i ekonomin",
      steps: serviceSteps("Berätta om bolaget och vad ni behöver hjälp med.", "Vi tar hand om det löpande arbetet."),
      stepsHeading: "Så kommer vi igång.",
    },
  ],
  cardHints: [
    [/redovisning|bokföring/, "Löpande bokföring, bokslut och deklaration."],
    [/projektledning/, "Planering och styrning av projekt."],
    [/affärsutveckling/, "Vägval, mål och nästa steg för verksamheten."],
    [/regulator/, "Krav, dokumentation och kontakter med myndigheter."],
  ],
  css,
  slots: { heroArt, cards, features },
});
