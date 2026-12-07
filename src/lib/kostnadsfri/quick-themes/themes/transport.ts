import { poster, serviceSteps } from "../fonts";
import { html } from "../html";
import { defineQuickTheme, type QuickFeature, type ThemedRenderContext } from "../types";

/**
 * Fordon och transport: en avgångstavla med företagets tjänster och en väg
 * från orten i hjältebilden, kort med vägskyltsnummer och en förfrågan som
 * en fraktsedel. Fälten följer undertypen (gods, taxi, verkstad, bilhandel)
 * och är tomma: de visar vad en kund brukar ange, inte vad företaget lovar.
 */

function heroArt(ctx: ThemedRenderContext) {
  const rows = ctx.shortTitles.slice(0, 3);
  const list = rows.length > 0 ? rows : [ctx.category];
  const label = ctx.place ? (ctx.variant === "verkstad" || ctx.variant === "bilhandel" ? "Ort" : "Från") : "Företag";
  return html`<div class="board"><div class="board-head"><span class="seal">${ctx.mark}</span><span class="board-from"><span class="board-label">${label}</span><span class="board-place">${ctx.place ?? ctx.brand}</span></span></div><ol class="board-rows">${list.map((title, index) => html`<li><span class="no">${String(index + 1).padStart(2, "0")}</span><span class="what">${title}</span></li>`)}</ol></div><div class="road"><span class="pin"></span><span class="lane"></span><span class="pin end"></span></div>`;
}

type Slip = { eyebrow: string; title: string; heading: string; fields: ReadonlyArray<readonly [string, string]> };

const SLIPS: Record<string, Slip> = {
  standard: {
    eyebrow: "Förfrågan", title: "Det här behöver vi veta.", heading: "Fraktförfrågan",
    fields: [["Upphämtning", "Adress och tid"], ["Leverans", "Adress och tid"], ["Gods", "Typ, antal, vikt och mått"], ["Övrigt", "Till exempel krav på lastning eller tider"]],
  },
  taxi: {
    eyebrow: "Boka resa", title: "Bra att ange när ni bokar.", heading: "Bokning",
    fields: [["Hämtas", "Adress"], ["Till", "Adress"], ["När", "Datum och tid"], ["Resenärer", "Antal och eventuellt bagage"]],
  },
  verkstad: {
    eyebrow: "Boka tid", title: "Bra att ha till hands.", heading: "Bokning",
    fields: [["Bil", "Registreringsnummer"], ["Ärende", "Vad som behöver göras"], ["När", "Önskad dag"], ["Kontakt", "Hur ni vill bli kontaktade"]],
  },
  bilhandel: {
    eyebrow: "Intresseanmälan", title: "Berätta vad ni söker.", heading: "Intresseanmälan",
    fields: [["Bil", "Märke och modell"], ["Önskemål", "Årsmodell, miltal eller utrustning"], ["När", "När ni vill ha bilen"], ["Kontakt", "Hur ni vill bli kontaktade"]],
  },
};

function slip(ctx: ThemedRenderContext): QuickFeature {
  const chosen = SLIPS[ctx.variant ?? ""] ?? SLIPS.standard;
  return {
    id: "forfragan",
    placement: "after-offer",
    eyebrow: chosen.eyebrow,
    title: chosen.title,
    body: html`<div class="slip"><div class="slip-head"><span class="slip-title">${chosen.heading}</span><span class="slip-brand">${ctx.brand}</span></div><dl class="slip-fields">${chosen.fields.map(([label, hint]) => html`<div><dt>${label}</dt><dd>${hint}</dd></div>`)}</dl></div><p class="slip-note">Skicka uppgifterna via kontaktvägarna längre ner på sidan.</p>`,
  };
}

export default defineQuickTheme({
  id: "transport",
  match: /^fordon|transport|akeri|taxi|logistik|flyg|dronare|bilverkstad/,
  label: "Fordon & transport", nav: "Tjänster", section: "Det här gör vi.", action: "Se våra tjänster",
  headings: ["Hela vägen\nfram.", "Alltid på\nväg."],
  lead: "med fokus på att allt ska rulla",
  steps: serviceSteps("Berätta vad som ska göras, var och när.", "Vi planerar uppdraget och genomför det."),
  stepsHeading: "Från förfrågan till framme.",
  palettes: [
    ["#f3f3ef", "#16181c", "#51555c", "#d6d6d0", "#16181c", "#c8301f", "#f4cf3a"],
    ["#eff3f6", "#101c28", "#4a5b6b", "#cdd8e0", "#101c28", "#1763b8", "#f0b429"],
  ],
  display: poster, upper: true,
  pattern: "repeating-linear-gradient(0deg,var(--tint) 0 1px,transparent 1px 28px)",
  variants: [
    {
      // En taxikund vill boka en resa, inte få ett upplägg.
      id: "taxi",
      match: /taxi|persontransport|limousin|färdtjänst/,
      headings: ["Vi kör er dit\nni ska.", "Hela vägen\nfram."],
      steps: [
        { title: "Boka", description: "Hör av er med tid och adress." },
        { title: "Bli hämtad", description: "Bilen kommer till den plats ni har angett." },
        { title: "Framme", description: "Ni kliver ur där ni ska." },
      ],
      stepsHeading: "Så åker ni med oss.",
    },
    {
      id: "verkstad",
      match: /^fordon – verkstad|bilverkstad|bilreparation|fordonsreparation|reparationer? av (?:bilar|fordon)|bilservice|däckservice/,
      headings: ["Bilen i\ngoda händer.", "Service som håller\nbilen rullande."],
      steps: [
        { title: "Boka tid", description: "Berätta vilken bil det gäller och vad som behöver göras." },
        { title: "Arbetet görs", description: "Bilen tas om hand på den tid ni har kommit överens om." },
        { title: "Klart", description: "Ni får besked när bilen är klar." },
      ],
      stepsHeading: "Så bokar ni.",
    },
    {
      id: "bilhandel",
      match: /^fordon – handel|bilhandel|handel med (?:bilar|fordon)|försäljning av (?:nya och begagnade |begagnade |nya )?(?:bilar|fordon)/,
      headings: ["Rätt bil för\ner vardag.", "Hela vägen\nfram."],
      steps: [
        { title: "Hör av er", description: "Berätta vilken typ av bil ni söker." },
        { title: "Få besked", description: "Ni får veta vad som finns och vad nästa steg är." },
        { title: "Affären", description: "Köpet görs klart tillsammans med er." },
      ],
      stepsHeading: "Från fråga till nycklar.",
    },
  ],
  cardHints: [
    [/godstransport|åkeri/, "Transporter av gods på väg."],
    [/logistik/, "Planering av flöden och leveranser."],
    [/distribution/, "Leveranser ut till mottagare."],
    [/taxi/, "Resor till och från adresser ni väljer."],
    [/bud/, "Försändelser från dörr till dörr."],
    [/verkstad|reparation/, "Service och reparation av fordon."],
  ],
  slots: {
    heroArt,
    features: (ctx) => [slip(ctx)],
  },
  css: `
.t-transport .art{gap:18px;justify-content:flex-end}
.t-transport .board{display:grid;border-radius:10px;overflow:hidden;background:color-mix(in srgb,#000 40%,var(--deep));border:1px solid color-mix(in srgb,var(--soft) 22%,transparent)}
.t-transport .board-head{display:flex;align-items:center;gap:14px;padding:14px 16px;background:color-mix(in srgb,var(--soft) 10%,transparent);border-bottom:1px solid color-mix(in srgb,var(--soft) 22%,transparent)}
.t-transport .board .seal{min-width:48px;height:48px;font-size:1.15rem;border-radius:8px}
.t-transport .board-from{display:grid;gap:2px;min-width:0}
.t-transport .board-label{font-size:.66rem;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:color-mix(in srgb,var(--paper) 70%,transparent)}
.t-transport .board-place{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:clamp(1.2rem,2vw,1.6rem);line-height:1.1;text-transform:uppercase;color:var(--paper);overflow-wrap:break-word}
.t-transport .board-rows li{display:grid;grid-template-columns:2.6em minmax(0,1fr);align-items:baseline;gap:10px;padding:12px 16px;font-family:var(--display);font-weight:var(--weight);font-synthesis:none;text-transform:uppercase;letter-spacing:.03em;color:var(--soft)}
.t-transport .board-rows li+li{border-top:1px dashed color-mix(in srgb,var(--soft) 22%,transparent)}
.t-transport .board-rows .no{font-family:ui-monospace,"Cascadia Code",Consolas,monospace;font-size:.85rem;font-weight:600;color:color-mix(in srgb,var(--soft) 70%,transparent)}
.t-transport .board-rows .what{font-size:clamp(1.05rem,1.7vw,1.35rem);line-height:1.15;overflow-wrap:break-word}
.t-transport .road{position:relative;display:flex;align-items:center;gap:10px;height:54px;padding-inline:4px;border-block:2px solid color-mix(in srgb,var(--paper) 45%,transparent)}
.t-transport .lane{flex:1;height:4px;background:repeating-linear-gradient(90deg,var(--soft) 0 26px,transparent 26px 46px)}
.t-transport .pin{flex:none;width:18px;height:18px;border-radius:50%;background:var(--soft);box-shadow:0 0 0 5px color-mix(in srgb,var(--soft) 25%,transparent)}
.t-transport .pin.end{background:transparent;border:3px solid var(--soft);box-shadow:none}
.t-transport.l2 .art{flex-wrap:nowrap;align-items:center}
.t-transport.l2 .board{flex:0 1 560px}
.t-transport.l2 .road{flex:1}
.t-transport .action,.t-transport .ghost{border-radius:8px}
.t-transport .cards{counter-reset:tr}
.t-transport .cards li{counter-increment:tr;border-radius:10px;border-width:1.5px}
.t-transport .cards li::before{content:counter(tr);display:grid;place-items:center;width:38px;height:38px;margin:0 0 8px;border-radius:8px;background:var(--accent);color:#fff;font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:1.2rem}
.t-transport .cards .add-card::before{content:"+";background:transparent;color:var(--muted);border:1.5px dashed var(--line)}
.t-transport .f-forfragan{padding-top:0}
.t-transport .slip{border:2px solid var(--ink);border-radius:10px;background:var(--card);overflow:hidden}
.t-transport .slip-head{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px 20px;padding:14px 22px;background:var(--ink);color:var(--paper)}
.t-transport .slip-title{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:1.25rem;text-transform:uppercase;letter-spacing:.03em;color:var(--soft)}
.t-transport .slip-brand{align-self:center;font-size:.74rem;font-weight:700;letter-spacing:.16em;text-transform:uppercase;opacity:.85}
.t-transport .slip-fields{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))}
.t-transport .slip-fields div{display:grid;gap:22px;align-content:space-between;min-height:126px;padding:18px 22px 20px}
.t-transport .slip-fields div+div{border-left:1.5px dashed var(--line)}
.t-transport .slip-fields dt{font-size:.74rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--accent)}
.t-transport .slip-fields dd{padding-top:8px;border-top:1.5px solid var(--ink);color:var(--muted);font-size:.9rem;line-height:1.4}
.t-transport .slip-note{margin-top:14px;font-size:.92rem;color:var(--muted)}
@media(max-width:900px){.t-transport .slip-fields{grid-template-columns:repeat(2,minmax(0,1fr))}.t-transport .slip-fields div:nth-child(3){border-left:0}.t-transport .slip-fields div:nth-child(n+3){border-top:1.5px dashed var(--line)}}
@media(max-width:740px){
.t-transport .art,.t-transport.l2 .art{flex-wrap:wrap;gap:12px}
.t-transport .board,.t-transport.l2 .board,.t-transport .road,.t-transport.l2 .road{flex:1 1 100%}
.t-transport .road{height:40px}
.t-transport .board-rows li{padding:9px 14px}
.t-transport .board-rows .what{font-size:1rem}
.t-transport .slip-fields div{min-height:104px;padding:14px 16px}
.t-transport .slip-head{padding:12px 16px}
}
@media(max-width:740px){.t-transport .cards li{display:grid;grid-template-columns:auto minmax(0,1fr);align-content:start;column-gap:14px;row-gap:4px}.t-transport .cards li::before{grid-row:span 2;margin:0;width:34px;height:34px;font-size:1.05rem}.t-transport .cards li>*{grid-column:2}}
@media(max-width:420px){.t-transport .slip-fields{grid-template-columns:1fr}.t-transport .slip-fields div+div{border-left:0;border-top:1.5px dashed var(--line)}.t-transport .slip-fields div{min-height:0}}
`,
});
