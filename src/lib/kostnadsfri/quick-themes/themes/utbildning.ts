import { rounded, serviceSteps } from "../fonts";
import { html, type SafeHtml } from "../html";
import { defineQuickTheme, type QuickFeature, type ThemedRenderContext } from "../types";

/**
 * Utbildning: ett anteckningsblock med innehållsförteckning i hjälten,
 * målgrupper som verksamhetstexten själv nämner och en lista över vad en
 * förfrågan brukar behöva. Bemanning får i stället två vägar in, för
 * arbetsgivare och för kandidater.
 */

const AUDIENCES: ReadonlyArray<readonly [RegExp, string]> = [
  [/allmänhet/u, "Allmänheten"],
  [/förening/u, "Föreningar"],
  [/(?<!\p{L})skol(?:a|an|or|orna)(?!\p{L})/u, "Skolor"],
  [/(?<!\p{L})företag(?:en)?(?!\p{L})/u, "Företag"],
  [/privatperson/u, "Privatpersoner"],
  [/(?<!\p{L})kommun(?:er|erna)?(?!\p{L})/u, "Kommuner"],
  [/(?<!\p{L})organisationer(?!\p{L})/u, "Organisationer"],
  [/myndighet/u, "Myndigheter"],
  [/arbetsplats/u, "Arbetsplatser"],
  [/(?<!\p{L})(?:chefer|ledare)(?!\p{L})/u, "Chefer och ledare"],
];

/** Målgrupper som verksamhetstexten nämner, i listans ordning. */
export function utbildningAudiences(ctx: ThemedRenderContext): string[] {
  const text = [ctx.introduction, ctx.about, ...ctx.offerings.flatMap((item) => [item.title, item.description])]
    .join("\n").toLocaleLowerCase("sv-SE");
  return AUDIENCES.filter(([pattern]) => pattern.test(text)).map(([, label]) => label);
}

// Vad en förfrågan brukar behöva. Säger inget om företaget.
const INQUIRY = [
  "Vad ni vill lära er eller utveckla",
  "Hur många som ska delta",
  "När och var det skulle passa",
  "Om något behöver anpassas",
];

function heroArt(ctx: ThemedRenderContext): SafeHtml {
  const named = ctx.offerings.map((item) => item.title).filter((title) => title.length <= 48);
  const titles = (named.length > 0 ? named : [ctx.category]).slice(0, 4);
  return html`<div class="note"><p class="note-head">${ctx.variant === "bemanning" ? "Det här gör vi" : "Innehåll"}</p><ol class="note-list">${titles.map((title) => html`<li>${title}</li>`)}</ol>${ctx.place ? html`<p class="note-foot">${ctx.place}</p>` : ""}</div>`;
}

function features(ctx: ThemedRenderContext): QuickFeature[] {
  const list: QuickFeature[] = [];
  if (ctx.variant === "bemanning") {
    list.push({
      id: "tva-vagar", placement: "after-offer", eyebrow: "Två vägar in", title: "För arbetsgivare och kandidater.",
      body: html`<div class="ways"><div class="way"><h3>För arbetsgivare</h3><p>Berätta vilken kompetens ni behöver och när.</p></div><div class="way"><h3>För kandidater</h3><p>Se vilka uppdrag som är aktuella och hör av er.</p></div></div>`,
    });
  }
  const audiences = utbildningAudiences(ctx);
  if (audiences.length >= 2) {
    list.push({
      id: "for-vem", placement: "after-offer", eyebrow: "För vem", title: "Vi vänder oss till.",
      body: html`<ul class="chips">${audiences.map((audience) => html`<li>${audience}</li>`)}</ul>`,
    });
  }
  if (ctx.variant !== "bemanning") {
    list.push({
      id: "forfragan", placement: "after-steps", eyebrow: "Inför förfrågan", title: "Bra att berätta när ni hör av er.",
      body: html`<ul class="checks">${INQUIRY.map((item) => html`<li>${item}</li>`)}</ul>`,
    });
  }
  return list;
}

const css = `
.t-utbildning h1{letter-spacing:-.03em}
.t-utbildning .mono{border-radius:50%}
.t-utbildning .art{justify-content:center;align-items:center;background:repeating-linear-gradient(0deg,transparent 0 31px,color-mix(in srgb,var(--soft) 22%,transparent) 31px 32px),var(--deep)}
.t-utbildning.l1 .art{background:repeating-linear-gradient(0deg,transparent 0 31px,color-mix(in srgb,var(--soft) 22%,transparent) 31px 32px)}
.t-utbildning .note{position:relative;width:min(100%,440px);padding:30px 26px 26px 64px;border-radius:6px 14px 14px 6px;color:var(--ink);background:linear-gradient(90deg,transparent 46px,color-mix(in srgb,var(--soft) 80%,#c0392b) 46px 48px,transparent 48px),repeating-linear-gradient(180deg,transparent 0 35px,color-mix(in srgb,var(--accent) 22%,transparent) 35px 36px),#fffdf7;background-position:0 0,0 29px,0 0;box-shadow:0 30px 60px -28px rgba(0,0,0,.6);transform:rotate(-1.6deg)}
.t-utbildning .note::before{content:"";position:absolute;left:14px;top:22px;bottom:22px;width:14px;background:radial-gradient(circle at 7px 7px,var(--deep) 5px,transparent 6px) 0 0/14px 36px}
.t-utbildning .note-head{font-family:var(--display);font-weight:var(--weight);font-size:.8rem;letter-spacing:.16em;text-transform:uppercase;color:var(--accent);line-height:36px}
.t-utbildning .note-list{counter-reset:ut-kap}
.t-utbildning .note-list li{counter-increment:ut-kap;display:flex;gap:14px;font-family:var(--display);font-weight:var(--weight);font-size:clamp(1.02rem,1.5vw,1.25rem);line-height:36px;letter-spacing:-.01em}
.t-utbildning .note-list li::before{content:counter(ut-kap) ".";flex:none;min-width:1.4em;color:var(--accent)}
.t-utbildning .note-foot{margin-top:2px;font-size:.78rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--muted);line-height:36px;text-align:right}
.t-utbildning .cards{counter-reset:ut-kort}
.t-utbildning .cards li{counter-increment:ut-kort;border-radius:22px}
.t-utbildning .cards li::before{content:counter(ut-kort);display:grid;place-items:center;width:38px;height:38px;margin-bottom:8px;border-radius:50%;background:var(--soft);color:var(--deep);font-family:var(--display);font-weight:var(--weight);font-size:1rem}
.t-utbildning .cards .add-card::before{content:"+";background:transparent;border:1.5px dashed var(--line);color:var(--muted)}
.t-utbildning .f-for-vem{padding-top:0}
.t-utbildning .f-for-vem .chips li{padding:10px 20px;border:0;background:color-mix(in srgb,var(--soft) 34%,var(--paper));font-family:var(--display);font-weight:var(--weight)}
.t-utbildning .ways{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.t-utbildning .way{display:grid;gap:8px;align-content:start;padding:clamp(22px,3vw,34px);border-radius:22px;background:var(--card);border:1px solid var(--line)}
.t-utbildning .way:first-child{background:var(--deep);color:var(--paper);border-color:var(--deep)}
.t-utbildning .way h3{font-family:var(--display);font-weight:var(--weight);font-size:clamp(1.3rem,2vw,1.6rem)}
.t-utbildning.l2 .art{display:block;padding:clamp(20px,2.6vw,30px)}
.t-utbildning.l2 .note{width:100%;transform:none;display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:0 28px;padding:12px 26px 12px 64px;background-position:0 0,0 11px,0 0}
.t-utbildning.l2 .note-list{display:flex;flex-wrap:wrap;gap:0 28px}
@media(max-width:740px){
.t-utbildning .art,.t-utbildning.l2 .art{display:block;padding:16px}
.t-utbildning .note,.t-utbildning.l2 .note{display:block;width:100%;transform:none;padding:14px 16px 12px 52px}
.t-utbildning .note::before{left:10px;top:14px;bottom:14px}
.t-utbildning .note-head,.t-utbildning .note-list li,.t-utbildning .note-foot{line-height:30px}
.t-utbildning .note,.t-utbildning.l2 .note{background:linear-gradient(90deg,transparent 38px,color-mix(in srgb,var(--soft) 80%,#c0392b) 38px 40px,transparent 40px),repeating-linear-gradient(180deg,transparent 0 29px,color-mix(in srgb,var(--accent) 22%,transparent) 29px 30px),#fffdf7;background-position:0 0,0 13px,0 0}
.t-utbildning.l2 .note-list{display:block}
.t-utbildning .note-list li{font-size:1rem}
.t-utbildning .cards{grid-template-columns:repeat(2,minmax(0,1fr))}
.t-utbildning .cards li,.t-utbildning .cards li.w3,.t-utbildning .cards li.w6{grid-column:auto;padding:16px}
.t-utbildning .cards li:last-child:nth-child(odd){grid-column:1/-1}
.t-utbildning .cards li::before{width:30px;height:30px;font-size:.85rem;margin-bottom:4px}
.t-utbildning .cards h3{font-size:1rem}
.t-utbildning .cards p{font-size:.86rem}
.t-utbildning .ways{grid-template-columns:1fr}
}
@media(max-width:420px){.t-utbildning .cards{grid-template-columns:1fr}.t-utbildning .cards li:last-child:nth-child(odd){grid-column:auto}}
`;

export default defineQuickTheme({
  id: "utbildning",
  match: /utbildning|^education$|coaching|bemanning|rekrytering/,
  label: "Kompetens & utveckling", nav: "Tjänster", section: "Det här erbjuder vi.", action: "Se vad vi erbjuder",
  headings: ["Kunskap som\nväxer.", "Lär nytt,\nväx vidare."],
  lead: "med människor och lärande i fokus",
  steps: serviceSteps("Berätta om behovet och vilka det gäller.", "Vi lägger upp arbetet tillsammans."),
  stepsHeading: "Så lägger vi upp det.",
  palettes: [
    ["#fbf7ec", "#1e2233", "#5a5f74", "#e3ddca", "#1e2233", "#2f4bb0", "#f2c14e"],
    ["#f4f6ee", "#1d2a22", "#56645a", "#d7ddcb", "#1d2a22", "#2c7a52", "#f3b760"],
  ],
  display: rounded,
  pattern: "repeating-linear-gradient(0deg,transparent 0 31px,var(--tint) 31px 32px)",
  variants: [
    {
      id: "bemanning",
      match: /bemanning|rekrytering|rekrytera|personaluthyrning/,
      headings: ["Rätt kompetens\npå rätt plats.", "Människor som\npassar uppdraget."],
      lead: "med fokus på rätt person för uppdraget",
      steps: [
        { title: "Hör av er", description: "Berätta vilken kompetens ni behöver och när." },
        { title: "Få ett förslag", description: "Vi återkommer med upplägg och nästa steg." },
        { title: "Rätt person", description: "Vi presenterar kandidater som passar uppdraget." },
      ],
      stepsHeading: "Från behov till rätt person.",
    },
    {
      id: "coach",
      // Bara verksamhetstexten räknas: etiketten «Utbildning/Coaching» säger inget om just detta företag.
      match: /\n[\s\S]*coach/,
      headings: ["Nästa steg\nbörjar här.", "Samtal som\nför framåt."],
      lead: "med fokus på mål och nästa steg",
    },
  ],
  cardHints: [
    [/coachning|coaching/, "Samtal med fokus på mål och nästa steg."],
    [/föreläsning/, "För grupper, konferenser och arbetsplatser."],
    [/rekrytering|bemanning/, "Rätt person till rätt uppdrag."],
    [/utbildning|kurs/, "Upplägg och innehåll efter gruppens behov."],
  ],
  css,
  slots: { heroArt, features },
});
