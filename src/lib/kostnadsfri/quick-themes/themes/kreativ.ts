import { serviceSteps } from "../fonts";
import { html } from "../html";
import { defineQuickTheme, type QuickFeature, type QuickFont, type ThemedRenderContext } from "../types";

/**
 * Kreativ studio. Tät, tung grotesk med kursiv antikva som accent, tjänsterna
 * som ett redaktionellt register och en arbetsyta med ritade omslag där
 * företagets egna verk läggs in i byggaren. Musikföretag får en skiva i
 * hjälten och omslag i stället för verk.
 * Inga verk, kunder eller spår hittas på.
 */

const display: QuickFont = { family: '"Segoe UI Variable Display","Segoe UI",system-ui,-apple-system,"Helvetica Neue",Arial,sans-serif', weight: 700 };

function isMusic(ctx: ThemedRenderContext): boolean {
  return ctx.variant === "musik";
}

function heroArt(ctx: ThemedRenderContext) {
  const items = ctx.shortTitles.slice(0, 3);
  const list = items.length > 0 ? items : [ctx.category];
  if (isMusic(ctx)) {
    return html`<div class="record"><span class="disc"><span class="label">${ctx.mark}</span></span></div><ol class="tracks">${list.map((title, index) => html`<li><span class="side">A${index + 1}</span>${title}</li>`)}</ol>`;
  }
  return html`<div class="frames"><span class="frame f1"></span><span class="frame f2"></span><span class="frame f3"></span></div><ul class="captions">${list.map((title) => html`<li>${title}</li>`)}</ul>`;
}

function cards(ctx: ThemedRenderContext) {
  const rows = ctx.offerings.map((item) => html`<li${item.title.length > 48 ? html` class="long"` : ""}><h3>${item.title}</h3>${item.description ? html`<p>${item.description}</p>` : ""}<span class="arrow" aria-hidden="true">↗</span></li>`);
  const add = ctx.offerings.length <= 2 ? html`<li class="add-card"><h3>Plats för mer</h3><p>Fler tjänster lägger ni till i byggaren.</p></li>` : "";
  return html`${rows}${add}`;
}

/**
 * Omslag ritade i CSS. Bildtexten är en egen tjänst när en sådan finns; övriga
 * omslag är bara form. Att verken byts i byggaren sägs en gång under ytan.
 */
function work(ctx: ThemedRenderContext): QuickFeature {
  const count = ctx.offerings.length >= 5 ? 6 : 3;
  const music = isMusic(ctx);
  const covers = Array.from({ length: count }, (_, index) => ctx.offerings[index]?.title);
  return {
    id: "arbeten", placement: "after-offer", eyebrow: music ? "Produktioner" : "Arbeten", title: music ? "Utvalda produktioner." : "Utvalda arbeten.",
    body: html`<div class="gallery n${count}${music ? " covers" : ""}">${covers.map((caption, index) => html`<figure class="cover c${index + 1}"><div class="art-box" aria-hidden="true"></div>${caption ? html`<figcaption><strong>${caption}</strong></figcaption>` : ""}</figure>`)}</div><p class="gallery-note">${music ? "Omslag, spår och ljudklipp lägger ni till i byggaren." : "Egna verk och bilder lägger ni till i byggaren."}</p>`,
  };
}

export default defineQuickTheme({
  id: "kreativ",
  match: /marknadsforing|kommunikation|foto|video|media|kultur|konst|design|arkitekt|^creative$/,
  label: "Kreativ studio", nav: "Arbete", section: "Det här gör vi.", action: "Se vad vi gör",
  headings: ["Idéer som\nsyns.", "Form med en\ntanke bakom."],
  lead: "med idé och form i fokus",
  steps: serviceSteps("Berätta om uppdraget och vad ni vill uppnå.", "Vi arbetar fram resultatet tillsammans med er."),
  stepsHeading: "Från idé till färdigt verk.",
  palettes: [
    ["#fbf5ef", "#1f1722", "#62566a", "#e6dbe0", "#1f1722", "#c52f64", "#ffd166"],
    ["#f5f3fb", "#161629", "#56567a", "#dcdaee", "#161629", "#5b35d5", "#ff9e6d"],
  ],
  display,
  pattern: "conic-gradient(from 45deg at 50% 50%,var(--tint) 0 25%,transparent 0 50%,var(--tint) 0 75%,transparent 0) 0 0/72px 72px",
  variants: [
    {
      id: "musik",
      match: /musik|ljudinspelning|inspelning|artist|komposit|mastering/,
      headings: ["Musik som\nhörs.", "Ljud med\negen röst."],
    },
  ],
  cardHints: [
    [/musikproduktion|inspelning/, "Från idé till färdig inspelning."],
    [/mixning|mastering/, "Balans och slutfinish för ljudet."],
    [/komposition/, "Musik skriven för sitt sammanhang."],
    [/foto/, "Bilder för webb, tryck och sociala kanaler."],
    [/grafisk|design/, "Visuell form för varumärke och kanaler."],
    [/film|video/, "Rörlig bild från idé till klipp."],
  ],
  css: `
.t-kreativ h1{letter-spacing:-.055em;line-height:.98}
.t-kreativ h2{letter-spacing:-.04em}
.t-kreativ h1 em,.t-kreativ h2 em{font-family:Georgia,"Iowan Old Style","Times New Roman",serif;font-style:italic;font-weight:400;letter-spacing:-.03em}
.t-kreativ .art{justify-content:flex-end}
.t-kreativ .frames{position:absolute;inset:clamp(22px,2.6vw,34px) clamp(22px,2.6vw,34px) auto auto;width:62%;height:62%}
.t-kreativ .frame{position:absolute;border-radius:6px;box-shadow:0 18px 40px color-mix(in srgb,#000 32%,transparent)}
.t-kreativ .f1{inset:0 28% 22% 0;background:radial-gradient(circle at 70% 30%,var(--soft) 0 18%,transparent 18.5%),linear-gradient(160deg,var(--accent),color-mix(in srgb,var(--accent) 40%,var(--deep)))}
.t-kreativ .f2{inset:30% 0 0 46%;background:conic-gradient(from 200deg at 30% 70%,var(--soft),var(--paper),var(--accent),var(--soft))}
.t-kreativ .f3{inset:54% 58% 6% 8%;background:repeating-linear-gradient(90deg,var(--paper) 0 6px,var(--deep) 6px 12px)}
.t-kreativ .captions{position:relative;display:flex;flex-wrap:wrap;gap:8px}
.t-kreativ .captions li{padding:6px 14px;border-radius:999px;background:var(--paper);color:var(--ink);font-size:.86rem;font-weight:650}
.t-kreativ .record{position:absolute;top:clamp(22px,2.6vw,34px);right:clamp(22px,2.6vw,34px);width:58%;max-width:250px;aspect-ratio:1}
.t-kreativ .disc{position:absolute;inset:0;display:grid;place-items:center;border-radius:50%;background:radial-gradient(circle,transparent 0 30%,color-mix(in srgb,#000 25%,transparent) 30.5% 31.5%,transparent 32%),repeating-radial-gradient(circle,#141017 0 3px,#231c27 3px 4px);box-shadow:0 20px 44px color-mix(in srgb,#000 40%,transparent)}
.t-kreativ .disc::after{content:"";position:absolute;inset:0;border-radius:50%;background:linear-gradient(130deg,color-mix(in srgb,#fff 14%,transparent),transparent 40%,transparent 60%,color-mix(in srgb,#fff 8%,transparent))}
.t-kreativ .label{display:grid;place-items:center;width:34%;aspect-ratio:1;border-radius:50%;background:var(--accent);color:#fff;font-family:var(--display);font-weight:var(--weight);font-size:1rem;letter-spacing:.02em}
.t-kreativ .tracks{position:relative;display:grid;gap:2px;max-width:70%}
.t-kreativ .tracks li{display:flex;align-items:baseline;gap:12px;padding:7px 0;border-bottom:1px solid color-mix(in srgb,var(--soft) 26%,transparent);color:var(--paper);font-size:1.02rem;font-weight:600}
.t-kreativ .side{flex:none;font-size:.72rem;font-weight:700;letter-spacing:.12em;color:var(--soft)}
.t-kreativ.l2 .art{min-height:clamp(200px,20vw,260px);flex-direction:column;align-items:flex-start;justify-content:flex-end}
.t-kreativ.l2 .frames{width:42%;height:auto;inset:clamp(18px,2vw,26px) clamp(22px,3vw,34px) clamp(18px,2vw,26px) auto}
.t-kreativ.l2 .record{width:auto;height:calc(100% - 44px);top:22px}
.t-kreativ .cards{grid-template-columns:1fr;gap:0;border-top:1px solid var(--ink)}
.t-kreativ .cards li,.t-kreativ .cards li.w3,.t-kreativ .cards li.w6{grid-column:1/-1;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;align-items:baseline;gap:8px 32px;padding:24px 4px;border:0;border-bottom:1px solid var(--line);border-radius:0;background:none}
.t-kreativ .cards li::before{display:none}
.t-kreativ .cards h3{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:clamp(1.35rem,2.3vw,2rem);line-height:1.1;letter-spacing:-.035em}
.t-kreativ .cards li.long h3{font-size:clamp(1.15rem,1.8vw,1.5rem)}
.t-kreativ .cards p{grid-column:2;grid-row:1;font-size:1rem}
.t-kreativ .arrow{grid-column:3;grid-row:1;font-size:1.3rem;color:var(--accent)}
.t-kreativ .cards .add-card{border:0;border-bottom:1.5px dashed color-mix(in srgb,var(--accent) 40%,var(--line))}
.t-kreativ .gallery{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:18px}
.t-kreativ .gallery .c1{grid-column:span 2;grid-row:span 2}
.t-kreativ .offer+.f-arbeten{padding-top:0}
.t-kreativ .cover{display:flex;flex-direction:column;gap:12px;min-width:0}
.t-kreativ .art-box{flex:1;min-height:180px;border-radius:10px;background:var(--deep)}
.t-kreativ .c1 .art-box{min-height:380px;background:radial-gradient(circle at 72% 34%,var(--soft) 0 16%,transparent 16.5%),radial-gradient(circle at 28% 78%,color-mix(in srgb,var(--paper) 30%,transparent) 0 22%,transparent 22.5%),linear-gradient(150deg,var(--accent),var(--deep) 78%)}
.t-kreativ .c2 .art-box{background:conic-gradient(from 90deg at 40% 60%,var(--soft),var(--accent),var(--deep),var(--soft))}
.t-kreativ .c3 .art-box{background:repeating-linear-gradient(-45deg,var(--accent) 0 14px,var(--paper) 14px 28px)}
.t-kreativ .c4 .art-box{background:radial-gradient(circle at 50% 120%,var(--soft) 0 40%,transparent 40.5%),var(--deep)}
.t-kreativ .c5 .art-box{background:linear-gradient(90deg,var(--accent) 0 33%,var(--soft) 33% 66%,var(--deep) 66%)}
.t-kreativ .c6 .art-box{background:radial-gradient(circle,var(--accent) 0 3px,transparent 4px) 0 0/22px 22px,color-mix(in srgb,var(--soft) 60%,var(--paper))}
.t-kreativ figcaption{display:grid;gap:2px;overflow-wrap:break-word;hyphens:auto}
.t-kreativ figcaption strong{font-weight:650;font-size:1rem;line-height:1.3}
.t-kreativ .gallery-note{margin-top:18px;color:var(--muted);font-size:.9rem}
.t-kreativ .covers{grid-template-columns:repeat(6,minmax(0,1fr))}
.t-kreativ .covers.n3{grid-template-columns:repeat(3,minmax(0,1fr));max-width:760px}
.t-kreativ .covers .c1{grid-column:auto;grid-row:auto}
.t-kreativ .covers .art-box,.t-kreativ .covers .c1 .art-box{flex:none;min-height:0;aspect-ratio:1;border-radius:4px;box-shadow:0 14px 30px color-mix(in srgb,var(--deep) 22%,transparent)}
@media(max-width:900px){.t-kreativ .gallery{grid-template-columns:repeat(2,minmax(0,1fr))}.t-kreativ .covers,.t-kreativ .covers.n3{grid-template-columns:repeat(3,minmax(0,1fr))}.t-kreativ .gallery .c1{grid-row:auto}.t-kreativ .c1 .art-box{min-height:240px}}
@media(max-width:740px){
.t-kreativ .art,.t-kreativ.l2 .art{position:relative;display:block;min-height:210px;padding:18px}
.t-kreativ .frames,.t-kreativ.l2 .frames{inset:18px 18px auto auto;width:46%;height:130px}
.t-kreativ .record,.t-kreativ.l2 .record{top:18px;right:18px;width:132px;height:auto}
.t-kreativ .captions{position:relative;max-width:56%;margin-top:0}
.t-kreativ .captions li{font-size:.78rem;padding:4px 10px}
.t-kreativ .tracks{max-width:54%}
.t-kreativ .tracks li{font-size:.86rem;padding:5px 0}
.t-kreativ .cards li,.t-kreativ .cards li.w3,.t-kreativ .cards li.w6{grid-template-columns:minmax(0,1fr) auto;padding:18px 2px}
.t-kreativ .cards p{grid-column:1;grid-row:auto}
.t-kreativ .arrow{grid-column:2;grid-row:1}
.t-kreativ .gallery,.t-kreativ .covers{gap:12px}
.t-kreativ .art-box{min-height:120px}
.t-kreativ .c1 .art-box{min-height:200px}
}
`,
  slots: {
    heroArt,
    cards,
    features: (ctx) => [work(ctx)],
  },
});
