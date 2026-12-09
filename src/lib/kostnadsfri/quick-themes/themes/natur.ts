import { serviceSteps } from "../fonts";
import { html } from "../html";
import { QUICK_BARE_CARD, defineQuickTheme, type QuickFeature, type QuickFont, type ThemedRenderContext } from "../types";

/**
 * Natur & fritid: gårdar, stall, båtliv, djuromsorg och kliniker på landet.
 * Hjältebilden är ett landskap (vatten för båtlivet), utbudet får lövmärken och
 * sidan en «Hitta hit»-karta med orten ur registret, eftersom sådana platser
 * ofta är svåra att hitta. Adress och vägbeskrivning hittas aldrig på.
 */

const display: QuickFont = { family: '"Palatino Linotype","Book Antiqua",Palatino,"Iowan Old Style",Georgia,serif', weight: 700 };

function heroArt(ctx: ThemedRenderContext) {
  const items = ctx.shortTitles.slice(0, 3);
  const list = items.length > 0 ? items : [ctx.category];
  const water = ctx.variant === "marin";
  return html`<div class="scene${water ? " water" : ""}"><span class="sun"></span><span class="ridge r1"></span><span class="ridge r2"></span><span class="ridge r3"></span></div><ul class="trail">${list.map((title) => html`<li>${title}</li>`)}</ul>${ctx.place ? html`<span class="art-tag">${ctx.place}</span>` : ""}`;
}

function cards(ctx: ThemedRenderContext) {
  const count = ctx.offerings.length;
  const widths = count === 1 ? ["w3", "w3"] : count === 2 ? ["w2", "w2", "w2"] : Array.from({ length: count }, () => "w2");
  if (count >= 3 && count % 3 === 2) widths.splice(count - 2, 2, "w3", "w3");
  if (count >= 3 && count % 3 === 1) widths.splice(count - 4, 4, "w3", "w3", "w3", "w3");
  const rows = ctx.offerings.map((item, index) => html`<li class="${widths[index]}${item.title.length > 48 ? " long" : ""}${item.description ? "" : ` ${QUICK_BARE_CARD}`}"><h3>${item.title}</h3>${item.description ? html`<p>${item.description}</p>` : ""}</li>`);
  const add = count <= 2 ? html`<li class="add-card ${widths.at(-1)}"><h3>Plats för mer</h3><p>Fler delar av verksamheten lägger ni till i byggaren.</p></li>` : "";
  return html`${rows}${add}`;
}

function findUs(ctx: ThemedRenderContext): QuickFeature {
  const where = ctx.place ?? ctx.brand;
  return {
    id: "hitta-hit", placement: "after-about", eyebrow: "Hitta hit", title: ctx.place ? `Hitta till oss i ${ctx.place}.` : "Hitta till oss.",
    body: html`<div class="findus"><div class="map" aria-hidden="true"><span class="road a"></span><span class="road b"></span><span class="pin"></span><span class="map-label">${where}</span></div><div class="find-text">${ctx.place ? html`<p class="find-place">Vi finns i ${ctx.place}.</p>` : ""}<p class="find-note">Adress, vägbeskrivning och parkering lägger ni till i byggaren.</p></div></div>`,
  };
}

export default defineQuickTheme({
  id: "natur",
  match: /sjofart|\bmarin|lantbruk|hast\b|\bsport|fritid|djurvard|veterinar/,
  label: "Natur & fritid", nav: "Verksamhet", section: "Det här gör vi.", action: "Se verksamheten",
  headings: ["Nära naturen,\nvarje dag.", "Ute i det\nfria."],
  lead: "med naturen som utgångspunkt",
  steps: serviceSteps("Berätta vad ni är intresserade av.", "Vi planerar resten tillsammans."),
  stepsHeading: "Så kommer ni igång.",
  palettes: [
    ["#f4f3e9", "#1b2a20", "#52614f", "#d6dbc8", "#1b2a20", "#2f6b47", "#d9c56b"],
    ["#eef4f5", "#12262f", "#4a626c", "#cddde2", "#12262f", "#1c6b8a", "#f0c98a"],
  ],
  display,
  pattern: "repeating-radial-gradient(circle at 20% 110%,transparent 0 26px,var(--tint) 26px 28px)",
  variants: [
    {
      // Hunddagis och pensionat är omsorg, inte sjukvård: före kliniken.
      id: "djuromsorg",
      match: /hunddagis|hundpensionat|kattpensionat|djurpensionat|hundgård|hundskola/,
      headings: ["Trygg omsorg\nom djuren.", "Välkommen till\n{namn}."],
      lead: "med djurens trivsel i fokus",
      steps: [
        { title: "Hör av er", description: "Berätta om ert djur och vad ni behöver." },
        { title: "Lär känna oss", description: "Vi hittar ett upplägg som passar er och djuret." },
        { title: "Välkommen", description: "Vi ser fram emot att träffa er." },
      ],
      stepsHeading: "Så kommer ni igång.",
    },
    {
      id: "klinik",
      match: /veterinär|djurvård|djursjukvård|klinik/,
      headings: ["Vård för\ndjuren.", "Omsorg om\nvarje djur."],
      lead: "med djurens hälsa i fokus",
      steps: [
        { title: "Hör av er", description: "Berätta om djuret och vad ni har märkt." },
        { title: "Boka en tid", description: "Vi hittar en tid som passar." },
        { title: "Besöket", description: "Vi undersöker och föreslår nästa steg." },
      ],
      stepsHeading: "Så bokar ni.",
    },
    {
      id: "konsult",
      match: /konsult|forskning|analys/,
      headings: ["Välkommen till\n{namn}."],
      lead: "med kunskap som grund",
      steps: serviceSteps("Berätta om frågan ni vill ha svar på.", "Vi genomför arbetet och redovisar resultatet."),
      stepsHeading: "Så arbetar vi.",
    },
    {
      id: "marin",
      match: /båt|sjösättning|\bvarv|marin|hamn|sjöfart/,
      headings: ["Redo för\nsjön.", "Klart för\nsäsongen."],
      lead: "med båtlivet i fokus",
    },
  ],
  cardHints: [
    [/träning/, "Planerad träning efter mål och förutsättningar."],
    [/diagnostik/, "Undersökning och utredning."],
    [/rehabilitering/, "Återhämtning steg för steg."],
    [/sjösättning|upptagning/, "När båten ska i eller ur sjön."],
    [/vinterkonservering|förvaring/, "Båten väl omhändertagen över vintern."],
  ],
  css: `
.t-natur h1{letter-spacing:-.025em}
.t-natur h1 em{font-style:italic}
.t-natur .art{justify-content:flex-end}
.t-natur .scene{position:absolute;inset:0;overflow:hidden}
.t-natur .sun{position:absolute;top:16%;right:18%;width:clamp(56px,7vw,92px);aspect-ratio:1;border-radius:50%;background:var(--soft);box-shadow:0 0 0 14px color-mix(in srgb,var(--soft) 14%,transparent),0 0 0 30px color-mix(in srgb,var(--soft) 7%,transparent)}
.t-natur .ridge{position:absolute;left:-10%;right:-10%;bottom:0;border-radius:50% 50% 0 0/100% 100% 0 0}
.t-natur .r1{height:52%;left:-30%;right:30%;background:color-mix(in srgb,var(--accent) 55%,var(--deep))}
.t-natur .r2{height:40%;left:20%;right:-40%;background:color-mix(in srgb,var(--accent) 34%,var(--deep))}
.t-natur .r3{height:24%;background:color-mix(in srgb,var(--accent) 18%,var(--deep));border-radius:60% 40% 0 0/100% 100% 0 0}
.t-natur .water .r1,.t-natur .water .r2{border-radius:0;left:0;right:0;background:repeating-linear-gradient(180deg,color-mix(in srgb,var(--accent) 50%,var(--deep)) 0 10px,color-mix(in srgb,var(--accent) 30%,var(--deep)) 10px 20px)}
.t-natur .water .r1{height:38%}
.t-natur .water .r2{height:30%;background:repeating-radial-gradient(ellipse at 50% 0,transparent 0 10px,color-mix(in srgb,var(--soft) 24%,transparent) 10px 12px,transparent 12px 22px) 0 0/90px 30px,color-mix(in srgb,var(--accent) 38%,var(--deep))}
.t-natur .water .r3{height:12%;left:8%;right:52%;border-radius:40% 60% 0 0/100% 100% 0 0}
.t-natur .trail{position:relative;display:grid;gap:8px;max-width:78%}
.t-natur .trail li{position:relative;align-self:flex-start;justify-self:start;padding:8px 18px 8px 16px;border-radius:4px 18px 18px 4px;background:var(--paper);color:var(--ink);font-family:var(--display);font-weight:var(--weight);font-size:clamp(1rem,1.5vw,1.2rem);line-height:1.25}
.t-natur .trail li::before{content:"";display:inline-block;width:9px;height:9px;margin-right:10px;border-radius:0 100% 0 100%;background:var(--accent);vertical-align:.08em}
.t-natur.l1 .art{background:var(--deep)}
.t-natur.l1 .scene{opacity:.92}
.t-natur.l2 .art{min-height:clamp(220px,22vw,280px);flex-direction:column;align-items:flex-start;justify-content:flex-end}
.t-natur.l2 .trail{display:flex;flex-wrap:wrap;max-width:none}
.t-natur.l2 .art-tag{position:absolute;top:22px;right:clamp(22px,3vw,34px)}
.t-natur.l2 .sun{right:30%;top:20%}
.t-natur .cards li{border-radius:22px;background:linear-gradient(160deg,color-mix(in srgb,var(--accent) 7%,var(--card)),var(--card) 60%)}
.t-natur .cards li::before{width:16px;height:16px;border-radius:0 100% 0 100%;background:var(--accent)}
.t-natur .cards li:nth-child(even)::before{background:color-mix(in srgb,var(--soft) 70%,var(--accent))}
.t-natur .cards h3{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:1.22rem}
.t-natur .cards .add-card{background:transparent}
.t-natur .cards .add-card::before{background:var(--line)}
.t-natur .f-aret-runt{padding-top:0}
.t-natur .findus{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:clamp(24px,4vw,56px);align-items:center}
.t-natur .map{position:relative;min-height:300px;border-radius:22px;overflow:hidden;border:1px solid var(--line);background:repeating-radial-gradient(circle at 34% 62%,transparent 0 22px,color-mix(in srgb,var(--accent) 22%,transparent) 22px 23.5px),radial-gradient(ellipse 30% 22% at 82% 18%,color-mix(in srgb,#5aa3c8 34%,var(--paper)) 0 98%,transparent 100%),color-mix(in srgb,var(--accent) 6%,var(--paper))}
.t-natur .road{position:absolute;height:10px;border-radius:5px;background:var(--card);box-shadow:0 0 0 2px color-mix(in srgb,var(--soft) 70%,var(--line))}
.t-natur .road.a{left:-10%;right:-10%;top:58%;transform:rotate(-12deg)}
.t-natur .road.b{top:-10%;bottom:-10%;left:56%;width:10px;height:auto;transform:rotate(18deg)}
.t-natur .pin{position:absolute;left:calc(56% - 18px);top:calc(50% - 46px);width:36px;height:36px;border-radius:50% 50% 50% 0;background:var(--accent);transform:rotate(-45deg);box-shadow:0 6px 14px color-mix(in srgb,var(--deep) 30%,transparent)}
.t-natur .pin::after{content:"";position:absolute;inset:11px;border-radius:50%;background:var(--paper)}
.t-natur .map-label{position:absolute;left:calc(56% + 26px);top:calc(50% - 44px);padding:6px 14px;border-radius:999px;background:var(--deep);color:var(--soft);font-size:.8rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase}
.t-natur .find-place{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:clamp(1.3rem,2vw,1.7rem);line-height:1.25}
.t-natur .find-note{margin-top:12px;color:var(--muted);font-size:.92rem}
.t-natur .f-hitta-hit{padding-top:0}
@media(max-width:900px){.t-natur .findus{grid-template-columns:1fr}}
@media(max-width:740px){
.t-natur .art,.t-natur.l2 .art{position:relative;display:flex;flex-direction:column;align-items:flex-start;justify-content:flex-end;min-height:220px;padding:18px}
.t-natur .sun{top:16px;right:22px;width:46px;box-shadow:0 0 0 9px color-mix(in srgb,var(--soft) 14%,transparent)}
.t-natur .trail,.t-natur.l2 .trail{display:flex;flex-wrap:wrap;gap:6px;max-width:100%}
.t-natur .trail li{padding:5px 12px 5px 10px;font-size:.88rem}
.t-natur .art-tag,.t-natur.l2 .art-tag{position:absolute;top:16px;left:18px;right:auto;margin:0}
.t-natur .cards li,.t-natur .cards li.w3,.t-natur .cards li.w6{position:relative;gap:4px;padding:15px 16px 16px 46px}
.t-natur .cards li::before{position:absolute;left:17px;top:20px;margin:0}
.t-natur .map{min-height:220px}
}
`,
  slots: {
    heroArt,
    cards,
    features: (ctx) => (ctx.variant === "konsult" ? [] : [findUs(ctx)]),
  },
});
