import { serviceSteps } from "../fonts";
import { html } from "../html";
import { defineQuickTheme, type QuickFont, type QuickFeature, type ThemedRenderContext } from "../types";

/**
 * Industri och teknik: en måttsatt detaljritning och en typskylt i
 * hjältebilden, raka hörn, DIN-lik rubrikstil och tabellsiffror. Egna delar:
 * ett specifikationsblad med företagets registrerade inriktning och ort (det
 * som saknas nämns en gång under bladet), samt områden som registertexten
 * själv nämner.
 */

// Bahnschrift (Windows) och DIN Alternate (iPhone, Mac) är systemtypsnitt med samma tekniska DIN-känsla.
const din: QuickFont = { family: 'Bahnschrift,"DIN Alternate","DIN Condensed","Roboto Condensed","Arial Narrow",sans-serif-condensed,"Segoe UI",sans-serif', weight: 700 };

const HOLES: ReadonlyArray<readonly [number, number]> = [[220, 105], [185, 166], [115, 166], [80, 105], [115, 44], [185, 44]];

function part() {
  return html`<div class="part"><svg viewBox="0 0 300 222" focusable="false"><line class="axis" x1="34" y1="105" x2="266" y2="105"></line><line class="axis" x1="150" y1="8" x2="150" y2="202"></line><circle class="ln" cx="150" cy="105" r="84"></circle><circle class="thin" cx="150" cy="105" r="70"></circle><circle class="ln" cx="150" cy="105" r="46"></circle><circle class="ln" cx="150" cy="105" r="22"></circle>${HOLES.map(([cx, cy]) => html`<circle class="hole" cx="${cx}" cy="${cy}" r="7"></circle>`)}<line class="thin" x1="66" y1="214" x2="234" y2="214"></line><line class="thin" x1="66" y1="206" x2="66" y2="222"></line><line class="thin" x1="234" y1="206" x2="234" y2="222"></line></svg></div>`;
}

function heroArt(ctx: ThemedRenderContext) {
  const focus = ctx.shortTitles[0] ?? ctx.category;
  return html`${part()}<div class="plate"><span class="seal">${ctx.mark}</span><dl><div><dt>Företag</dt><dd>${ctx.brand}</dd></div><div><dt>Inriktning</dt><dd>${focus}</dd></div>${ctx.place
    ? html`<div><dt>Ort</dt><dd>${ctx.place}</dd></div>`
    : ""}</dl></div>`;
}

type Sheet = { title: string; first: string; note: string };

// Bladet visar bara registrets uppgifter; det som saknas nämns en gång under bladet.
const SHEETS: Record<string, Sheet> = {
  standard: { title: "Kapacitet och inriktning.", first: "Inriktning", note: "Material, volymer, certifieringar och leveransområde lägger ni till i byggaren." },
  produkt: { title: "Om produkterna.", first: "Produkter", note: "Material, tillverkning och var produkterna säljs lägger ni till i byggaren." },
  uthyrning: { title: "Utrustning att hyra.", first: "Utrustning", note: "Hyrperiod, leverans och villkor lägger ni till i byggaren." },
  energi: { title: "Teknik och inriktning.", first: "Inriktning", note: "Tekniker, kunder och certifieringar lägger ni till i byggaren." },
};

function specSheet(ctx: ThemedRenderContext): QuickFeature {
  const sheet = SHEETS[ctx.variant ?? ""] ?? SHEETS.standard;
  const first = ctx.offerings[0]?.title ?? ctx.category;
  const more = ctx.offerings.slice(1, 4).map((item) => item.title).filter((title) => title.length <= 48);
  return {
    id: "specifikation",
    placement: "after-offer",
    eyebrow: "Specifikation",
    title: sheet.title,
    body: html`<dl class="spec"><div><dt>${sheet.first}</dt><dd>${first}</dd></div>${more.length > 0 ? html`<div><dt>Omfattar</dt><dd>${more.join(" · ")}</dd></div>` : ""}${ctx.place ? html`<div><dt>Ort</dt><dd>${ctx.place}</dd></div>` : ""}</dl><p class="spec-note">${sheet.note}</p>`,
  };
}

// Temats egna stödrader. De är inte registertext och räknas därför aldrig som underlag.
const CARD_HINTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/service|underhåll|reparation/, "Underhåll och reparationer av maskiner och utrustning."],
  [/automation/, "Styrning och automatisering av processer."],
  [/tillverkning/, "Från prototyp till serie."],
  [/konsult/, "Teknisk kompetens i era projekt."],
  [/svets/, "Sammanfogning av metall efter ritning."],
];
const HINT_TEXTS = new Set(CARD_HINTS.map(([, text]) => text));

// Områden räknas bara upp när registertexten själv nämner dem.
const AREAS: ReadonlyArray<readonly [RegExp, string]> = [
  [/fordon|\bbil(?:ar|industri)?\b|bildelar/u, "Fordon"],
  [/lantbruk|jordbruk/u, "Lantbruk"],
  [/\bskog/u, "Skog"],
  [/livsmedel/u, "Livsmedel"],
  [/medicinteknik|sjukvård/u, "Medicinteknik"],
  [/\bbygg/u, "Bygg"],
  [/energi|solcell|vindkraft/u, "Energi"],
  [/marin|\bbåt/u, "Marin"],
  [/automation|automatisering/u, "Automation"],
  [/verkstad/u, "Verkstad"],
  [/process/u, "Processindustri"],
  [/\bmiljö|återvinning/u, "Miljö"],
  [/\bspel\b|pussel|leksak/u, "Spel och pussel"],
  [/möbler|inredning/u, "Möbler och inredning"],
  [/konsult/u, "Konsulttjänster"],
];

/** Områden som registertexten nämner, i fast ordning. Tom lista när texten inte nämner något. */
export function industriAreas(ctx: ThemedRenderContext): string[] {
  const own = ctx.offerings.flatMap((item) => [item.title, HINT_TEXTS.has(item.description) ? "" : item.description]);
  const text = [ctx.introduction, ctx.about, ...own].join(" ").toLocaleLowerCase("sv-SE");
  return AREAS.filter(([pattern]) => pattern.test(text)).map(([, label]) => label);
}

function areas(ctx: ThemedRenderContext): QuickFeature | undefined {
  const found = industriAreas(ctx);
  if (found.length < 2) return undefined;
  return {
    id: "omraden",
    placement: "after-about",
    eyebrow: "Områden",
    title: "Det verksamheten berör.",
    body: html`<ul class="chips">${found.slice(0, 8).map((label) => html`<li>${label}</li>`)}</ul>`,
  };
}

export default defineQuickTheme({
  id: "industri",
  match: /^industri|tillverkning|^energi|miljo|uthyrning/,
  label: "Industri & teknik", nav: "Verksamhet", section: "Det här gör vi.", action: "Se verksamheten",
  headings: ["Precision i\nvarje led.", "Teknik som\nlevererar."],
  lead: "med teknik och precision i fokus",
  steps: serviceSteps("Beskriv behovet, volymen och tidsramen.", "Leveransen planeras tillsammans med er."),
  stepsHeading: "Från behov till leverans.",
  palettes: [
    ["#eff1f2", "#161b20", "#4d565f", "#cfd5d9", "#161b20", "#b34c16", "#f2c230"],
    ["#eef1ef", "#18211d", "#4e5a54", "#cdd6d0", "#18211d", "#2b7856", "#cfe36a"],
  ],
  display: din,
  pattern: "linear-gradient(var(--tint) 1px,transparent 1px) 0 0/16px 16px,linear-gradient(90deg,var(--tint) 1px,transparent 1px) 0 0/16px 16px",
  variants: [
    {
      // Produktbolag (spel, möbler, medicinteknik) är inte verkstadsindustri.
      id: "produkt",
      match: /pussel|spel\b|leksak|möbler|kläder|medicinteknik|kudde|produkter/,
      headings: ["Utvecklat och\ntillverkat med omsorg.", "Produkter med\nen tanke bakom."],
      steps: [
        { title: "Hör av er", description: "Berätta vilka produkter ni är intresserade av." },
        { title: "Få besked", description: "Ni får information om produkterna och nästa steg." },
        { title: "Leverans", description: "Beställningen planeras tillsammans med er." },
      ],
      stepsHeading: "Från fråga till leverans.",
    },
    {
      id: "uthyrning",
      match: /^uthyrning|maskinuthyrning|uthyrning av (?:maskiner|utrustning|liftar|verktyg|byggmaskiner)/,
      headings: ["Rätt utrustning\nför jobbet.", "Maskiner när\nde behövs."],
      steps: serviceSteps("Berätta vad ni behöver och för hur lång tid.", "Utrustningen bokas för den period ni behöver."),
      stepsHeading: "Från förfrågan till bokning.",
    },
    {
      id: "energi",
      match: /^energi|solcell|solenergi|vindkraft|laddstolp|laddinfrastruktur/,
      headings: ["Energi och miljö\ni praktiken.", "Teknik som\nlevererar."],
    },
  ],
  cardHints: CARD_HINTS,
  slots: {
    heroArt,
    features: (ctx) => {
      const extra = areas(ctx);
      return extra ? [specSheet(ctx), extra] : [specSheet(ctx)];
    },
  },
  css: `
.t-industri{font-variant-numeric:tabular-nums}
.t-industri h1{letter-spacing:-.02em;line-height:1}
.t-industri h2{letter-spacing:-.015em}
.t-industri .eyebrow{font-family:ui-monospace,"Cascadia Code",Consolas,"Courier New",monospace;font-weight:600;letter-spacing:.08em}
.t-industri .mono,.t-industri .seal,.t-industri .action,.t-industri .ghost,.t-industri .placeholder,.t-industri .chips li{border-radius:2px}
.t-industri .art,.t-industri .contact-box{border-radius:4px}
.t-industri .art{gap:16px}
.t-industri .part{flex:1;display:grid;place-items:center;min-height:0}
.t-industri .part svg{display:block;width:100%;max-width:300px;height:auto}
.t-industri .part .ln{fill:none;stroke:var(--soft);stroke-width:2}
.t-industri .part .thin{fill:none;stroke:color-mix(in srgb,var(--soft) 65%,transparent);stroke-width:1}
.t-industri .part .axis{fill:none;stroke:color-mix(in srgb,var(--soft) 60%,transparent);stroke-width:1;stroke-dasharray:14 4 2 4}
.t-industri .part .hole{fill:color-mix(in srgb,var(--soft) 22%,transparent);stroke:var(--soft);stroke-width:1.5}
.t-industri .plate{display:flex;align-items:center;gap:16px;padding:14px 18px;border-radius:3px;color:var(--deep);background:radial-gradient(circle at 9px 9px,color-mix(in srgb,var(--deep) 45%,transparent) 0 2.5px,transparent 3px),radial-gradient(circle at calc(100% - 9px) 9px,color-mix(in srgb,var(--deep) 45%,transparent) 0 2.5px,transparent 3px),radial-gradient(circle at 9px calc(100% - 9px),color-mix(in srgb,var(--deep) 45%,transparent) 0 2.5px,transparent 3px),radial-gradient(circle at calc(100% - 9px) calc(100% - 9px),color-mix(in srgb,var(--deep) 45%,transparent) 0 2.5px,transparent 3px),linear-gradient(180deg,#f4f5f6,#d9dde1)}
.t-industri .plate .seal{background:var(--deep);color:var(--soft)}
.t-industri .plate dl{display:grid;gap:4px;min-width:0;flex:1}
.t-industri .plate div{display:grid;grid-template-columns:6.5em minmax(0,1fr);gap:10px;align-items:baseline}
.t-industri .plate dt{font-family:ui-monospace,"Cascadia Code",Consolas,monospace;font-size:.66rem;font-weight:600;letter-spacing:.1em;text-transform:uppercase;color:#4d565f}
.t-industri .plate dd{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:clamp(.95rem,1.3vw,1.1rem);line-height:1.2;color:#161b20;overflow-wrap:break-word}
.t-industri.l2 .art{flex-wrap:nowrap}
.t-industri.l2 .part{flex:0 0 150px}
.t-industri.l2 .plate{flex:1}
.t-industri .cards{gap:0;counter-reset:ind;border-top:3px solid var(--accent);border-left:1px solid var(--line)}
.t-industri .cards li{counter-increment:ind;border-radius:0;border:0;border-right:1px solid var(--line);border-bottom:1px solid var(--line);background:var(--card)}
.t-industri .cards li.bare{align-self:stretch}
.t-industri .cards li::before{content:counter(ind,decimal-leading-zero) " /";width:auto;height:auto;margin:0 0 4px;background:none;border-radius:0;font-family:ui-monospace,"Cascadia Code",Consolas,monospace;font-size:.82rem;font-weight:600;letter-spacing:.06em;color:var(--accent)}
.t-industri .cards h3{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:1.22rem;letter-spacing:-.005em}
.t-industri .cards .add-card{border:0;border-right:1px solid var(--line);border-bottom:1px solid var(--line);background:repeating-linear-gradient(-45deg,color-mix(in srgb,var(--ink) 4%,transparent) 0 1px,transparent 1px 10px)}
.t-industri .cards .add-card::before{content:"+ /";background:none;color:var(--muted)}
.t-industri .f-specifikation{padding-top:0}
.t-industri .spec{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));padding:8px clamp(18px,3vw,32px);border:1px solid var(--line);border-top:3px solid var(--ink);background:linear-gradient(color-mix(in srgb,var(--accent) 7%,transparent) 1px,transparent 1px) 0 0/16px 16px,linear-gradient(90deg,color-mix(in srgb,var(--accent) 7%,transparent) 1px,transparent 1px) 0 0/16px 16px,var(--card)}
.t-industri .spec div{display:grid;grid-template-columns:minmax(0,10em) minmax(0,1fr);gap:16px;align-items:baseline;padding:16px 0;border-bottom:1px solid var(--line)}
.t-industri .spec div:nth-child(odd){padding-right:28px}
.t-industri .spec div:first-child{grid-column:1/-1;padding-right:0}
.t-industri .spec div:last-child:nth-child(even){grid-column:1/-1;border-bottom:0}
.t-industri .spec div:last-child:nth-child(odd),.t-industri .spec div:nth-last-child(2):nth-child(even){border-bottom:0}
.t-industri .spec dt{font-family:ui-monospace,"Cascadia Code",Consolas,monospace;font-size:.76rem;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--accent)}
.t-industri .spec dd{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:1.1rem;line-height:1.3;overflow-wrap:break-word}
.t-industri .spec div:first-child dd{font-size:clamp(1.2rem,2vw,1.6rem)}
.t-industri .spec-note{margin-top:14px;color:var(--muted);font-size:.9rem}
.t-industri .f-omraden{padding-top:0}
.t-industri .f-omraden .chips li{border-color:color-mix(in srgb,var(--accent) 40%,var(--line));font-family:ui-monospace,"Cascadia Code",Consolas,monospace;font-weight:600;font-size:.85rem;letter-spacing:.02em}
@media(max-width:740px){
.t-industri .art,.t-industri.l2 .art{flex-wrap:wrap;gap:14px}
.t-industri .part,.t-industri.l2 .part{flex:1 1 100%}
.t-industri .part svg{max-width:170px}
.t-industri .plate,.t-industri.l2 .plate{flex:1 1 100%;margin:0;padding:14px}
.t-industri .plate .seal{display:none}
.t-industri .spec{grid-template-columns:1fr}
.t-industri .spec div,.t-industri .spec div:nth-child(odd){grid-template-columns:1fr;gap:4px;padding:12px 0}
.t-industri .cards{border-left:0;border-right:0}
.t-industri .cards li,.t-industri .cards .add-card{border-left:1px solid var(--line)}
}
`,
});
