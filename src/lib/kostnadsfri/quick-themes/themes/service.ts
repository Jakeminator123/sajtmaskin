import { grotesk, serviceSteps } from "../fonts";
import { html } from "../html";
import { defineQuickTheme, type QuickFeature, type ThemedRenderContext } from "../types";

/**
 * Service och trygghet: en checklista med företagets egna tjänster i
 * hjältebilden, mjuka kort med bockar och en sektion om hur ofta kunden
 * behöver hjälp. Upplägget beskriver vanliga sätt att beställa service,
 * aldrig priser eller löften om tider.
 */

function heroArt(ctx: ThemedRenderContext) {
  const rows = ctx.shortTitles.slice(0, 4);
  const list = rows.length > 0 ? rows : [ctx.category];
  return html`<span class="spark s1"></span><span class="spark s2"></span><span class="spark s3"></span><div class="clip"><div class="clip-head"><span class="seal">${ctx.mark}</span><span class="clip-text"><span class="clip-label">Uppdrag</span><span class="clip-name">${ctx.brand}</span></span></div><ul class="clip-list">${list.map((title) => html`<li>${title}</li>`)}</ul>${ctx.place ? html`<p class="clip-place">${ctx.place}</p>` : ""}</div>`;
}

const PLANS: ReadonlyArray<readonly [string, string, number]> = [
  ["Enstaka uppdrag", "Ett tillfälle, när behovet uppstår.", 1],
  ["Återkommande", "Fasta tider, till exempel varje vecka eller månad.", 4],
  ["Vid behov", "När något händer eller behöver ses över.", 0],
];

function plans(): QuickFeature {
  return {
    id: "upplagg",
    placement: "after-offer",
    eyebrow: "Upplägg",
    title: "Hur ofta behöver ni hjälp?",
    body: html`<ul class="plans">${PLANS.map(([title, text, filled]) => html`<li><span class="dots">${[0, 1, 2, 3].map((index) => html`<span class="${index < filled ? "on" : "off"}"></span>`)}</span><h3>${title}</h3><p>${text}</p></li>`)}</ul><p class="plans-note">Berätta vad som passar er, så tas upplägget fram tillsammans.</p>`,
  };
}

export default defineQuickTheme({
  id: "service",
  match: /fastighetsservice|\bstad\b|stadning|bevakning|^sakerhet|brandskydd/,
  label: "Service & trygghet", nav: "Tjänster", section: "Det här gör vi.", action: "Se våra tjänster",
  headings: ["Ordning och\nreda.", "Trygg service\nnär det behövs."],
  lead: "med ordning och pålitlighet som grund",
  steps: serviceSteps("Berätta vad ni behöver hjälp med och hur ofta.", "Vi kommer överens om upplägget och startar."),
  stepsHeading: "Så kommer vi igång.",
  palettes: [
    ["#f1f6f7", "#11242b", "#4a626a", "#cfe0e3", "#11242b", "#0f7a8a", "#a8e0d1"],
    ["#f3f4fa", "#151b34", "#525a7c", "#d6d9ea", "#151b34", "#2f46b8", "#f3c969"],
  ],
  display: grotesk,
  pattern: "radial-gradient(circle at 1px 1px,var(--tint) 1.5px,transparent 2px) 0 0/22px 22px",
  variants: [
    {
      id: "bevakning",
      match: /bevakning|säkerhet|väktar|larm|brandskydd|\bvakt/,
      headings: ["Trygghet\nsom märks.", "Ordning och\nreda."],
      steps: [
        { title: "Hör av er", description: "Berätta vad som ska skyddas, var och när." },
        { title: "Genomgång", description: "Behovet gås igenom och ett upplägg tas fram." },
        { title: "Vi sätter igång", description: "Uppdraget startar enligt det ni har kommit överens om." },
      ],
    },
  ],
  cardHints: [
    [/hemstäd/, "Städning i hemmet."],
    [/kontorsstäd|lokalvård|kontor/, "Städning av kontor och lokaler."],
    [/flyttstäd/, "Inför eller efter en flytt."],
    [/storstäd/, "Grundlig städning av hela ytan."],
    [/byggstäd/, "Städning efter bygg och renovering."],
    [/trappstäd|trapphus/, "Städning av trapphus och entréer."],
    [/städ/, "Regelbundet eller vid enstaka tillfällen."],
    [/fastighetsskötsel|fastighetsservice/, "Tillsyn och skötsel av hus och utemiljö."],
    [/trädgård/, "Skötsel av gräsytor, buskar och rabatter."],
    [/bevakning/, "Tillsyn av egendom och lokaler."],
    [/fönsterputs/, "Rena fönster, inne och ute."],
    [/brandskydd/, "Kontroll och underhåll av brandskydd."],
  ],
  slots: {
    heroArt,
    features: () => [plans()],
  },
  css: `
.t-service h1,.t-service h2{letter-spacing:-.04em}
.t-service .art{justify-content:center;align-items:center;border-radius:32px}
.t-service .spark{position:absolute;width:26px;height:26px;background:var(--soft);clip-path:polygon(50% 0,61% 39%,100% 50%,61% 61%,50% 100%,39% 61%,0 50%,39% 39%)}
.t-service .spark.s1{top:12%;left:9%}
.t-service .spark.s2{top:22%;right:10%;width:16px;height:16px;opacity:.8}
.t-service .spark.s3{bottom:10%;left:16%;width:14px;height:14px;opacity:.65}
.t-service.v-bevakning .spark,.t-service.l2 .spark{display:none}
.t-service .clip{position:relative;width:min(100%,360px);padding:22px 22px 18px;border-radius:22px;background:var(--paper);color:var(--ink);box-shadow:0 18px 40px -18px rgba(0,0,0,.5)}
.t-service .clip::before{content:"";position:absolute;top:-9px;left:50%;width:84px;height:18px;margin-left:-42px;border-radius:9px;background:var(--soft);border:3px solid var(--deep)}
.t-service .clip-head{display:flex;align-items:center;gap:12px;padding-bottom:14px;border-bottom:1px solid var(--line)}
.t-service .clip .seal{min-width:46px;height:46px;font-size:1.05rem;border-radius:50%;background:var(--deep);color:var(--soft)}
.t-service .clip-text{display:grid;min-width:0}
.t-service .clip-label{font-size:.68rem;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--accent)}
.t-service .clip-name{font-family:var(--display);font-weight:var(--weight);font-size:1.05rem;line-height:1.25;overflow-wrap:break-word}
.t-service .clip-list li{position:relative;padding:11px 0 11px 36px;font-weight:600;line-height:1.35}
.t-service .clip-list li+li{border-top:1px dashed var(--line)}
.t-service .clip-list li::before{content:"";position:absolute;left:0;top:9px;width:22px;height:22px;border-radius:50%;background:var(--accent)}
.t-service .clip-list li::after{content:"";position:absolute;left:7px;top:15px;width:8px;height:4px;border-left:2px solid #fff;border-bottom:2px solid #fff;transform:rotate(-45deg)}
.t-service .clip-place{margin-top:8px;padding-top:12px;border-top:1px solid var(--line);font-size:.72rem;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:var(--muted)}
.t-service.l2 .art{justify-content:flex-start;padding-block:28px}
.t-service.l2 .clip{width:100%;max-width:none;display:grid;grid-template-columns:minmax(0,auto) minmax(0,1fr) auto;align-items:center;gap:8px 28px}
.t-service.l2 .clip-head{padding:0;border:0}
.t-service.l2 .clip-list{display:flex;flex-wrap:wrap;gap:4px 26px}
.t-service.l2 .clip-list li+li{border:0}
.t-service.l2 .clip-place{margin:0;padding:0;border:0}
.t-service .cards li{position:relative;border-radius:24px;border:0;background:var(--card);box-shadow:0 1px 0 var(--line),0 0 0 1px color-mix(in srgb,var(--line) 70%,transparent)}
.t-service .cards li::before{width:34px;height:34px;margin:0 0 6px;border-radius:50%;background:color-mix(in srgb,var(--accent) 16%,var(--paper))}
.t-service .cards li::after{content:"";position:absolute;top:36px;left:36px;width:11px;height:6px;border-left:2.5px solid var(--accent);border-bottom:2.5px solid var(--accent);transform:rotate(-45deg)}
.t-service .cards .add-card::after{display:none}
.t-service .cards .add-card{box-shadow:none}
.t-service .cards .add-card::before{background:color-mix(in srgb,var(--line) 60%,var(--paper))}
.t-service .f-upplagg{background:color-mix(in srgb,var(--accent) 8%,var(--paper))}
.t-service .plans{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px}
.t-service .plans li{display:flex;flex-direction:column;gap:8px;padding:26px;border-radius:24px;background:var(--card);box-shadow:0 0 0 1px color-mix(in srgb,var(--line) 80%,transparent)}
.t-service .plans h3{font-family:var(--display);font-weight:var(--weight);font-size:1.25rem;line-height:1.25;letter-spacing:-.02em}
.t-service .plans p{color:var(--muted);font-size:.95rem}
.t-service .dots{display:flex;gap:6px;margin-bottom:8px}
.t-service .dots span{width:14px;height:14px;border-radius:50%}
.t-service .dots .on{background:var(--accent)}
.t-service .dots .off{border:2px solid color-mix(in srgb,var(--accent) 45%,var(--line))}
.t-service .plans-note{margin-top:18px;font-size:.95rem;color:var(--muted)}
.t-service.l1 .steps{background:var(--paper)}
.t-service .contact-box{border-radius:32px}
@media(max-width:900px){.t-service .plans{grid-template-columns:1fr}}
@media(max-width:740px){
.t-service .art,.t-service.l2 .art{justify-content:center;padding:26px 18px 18px;border-radius:24px}
.t-service .clip,.t-service.l2 .clip{display:block;width:100%;padding:18px 16px 14px}
.t-service.l2 .clip-head{padding-bottom:12px;border-bottom:1px solid var(--line)}
.t-service.l2 .clip-list{display:block}
.t-service.l2 .clip-list li+li{border-top:1px dashed var(--line)}
.t-service.l2 .clip-place{margin-top:8px;padding-top:12px;border-top:1px solid var(--line)}
.t-service .clip-list li{padding-block:8px}
.t-service .clip-list li::before{top:6px}
.t-service .clip-list li::after{top:12px}
.t-service .spark.s1{top:6px;left:12px;width:18px;height:18px}
.t-service .spark.s2{top:10px;right:16px}
.t-service .spark.s3{display:none}
.t-service .plans li{padding:20px}
.t-service .cards li{display:grid;grid-template-columns:auto minmax(0,1fr);align-content:start;column-gap:14px;row-gap:4px}
.t-service .cards li::before{grid-row:span 2;margin:0}
.t-service .cards li>*{grid-column:2}
.t-service .cards li::after{top:30px;left:30px}
}
`,
});
