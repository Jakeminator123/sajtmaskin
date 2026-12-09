import { poster } from "../fonts";
import { html } from "../html";
import { defineQuickTheme, type ThemedRenderContext } from "../types";

/**
 * Bygg och installation: en ritning i hjältebilden (fasad med måttlinjer och
 * ett ritningshuvud med monogram, omfattning och ort), numrerade tjänstekort
 * och en checklista inför offerten.
 * Inget om företaget hittas på: ritningen är en symbol, listorna beskriver
 * vad en offert brukar behöva.
 */

function drawing() {
  return html`<div class="drawing"><svg viewBox="0 0 320 210" focusable="false"><rect class="fill" x="60" y="92" width="200" height="78"></rect><polyline class="ln" points="44,104 160,26 276,104"></polyline><polyline class="ln" points="60,170 60,93 160,36 260,93 260,170"></polyline><rect class="ln" x="142" y="118" width="36" height="52"></rect><rect class="ln" x="82" y="112" width="38" height="30"></rect><rect class="ln" x="200" y="112" width="38" height="30"></rect><line class="thin" x1="101" y1="112" x2="101" y2="142"></line><line class="thin" x1="219" y1="112" x2="219" y2="142"></line><line class="ln" x1="22" y1="170" x2="298" y2="170"></line><line class="dim" x1="60" y1="192" x2="260" y2="192"></line><line class="thin" x1="60" y1="184" x2="60" y2="200"></line><line class="thin" x1="260" y1="184" x2="260" y2="200"></line><line class="dim" x1="292" y1="36" x2="292" y2="170"></line><line class="thin" x1="284" y1="36" x2="300" y2="36"></line><line class="thin" x1="284" y1="170" x2="300" y2="170"></line></svg></div>`;
}

function heroArt(ctx: ThemedRenderContext) {
  const scope = ctx.shortTitles.slice(0, 3);
  return html`${drawing()}<span class="tape"></span><div class="stamp"><span class="seal">${ctx.mark}</span><div class="stamp-cell stamp-main"><span class="stamp-label">Omfattning</span><span class="stamp-value">${scope.length > 0 ? scope.join(" · ") : ctx.category}</span></div>${ctx.place
    ? html`<div class="stamp-cell"><span class="stamp-label">Ort</span><span class="stamp-value">${ctx.place}</span></div>`
    : ""}</div>`;
}

const QUOTE_CHECKLIST = [
  "Vad som ska göras och ungefär hur stort jobbet är",
  "Mått eller ritning, om det finns",
  "Bilder på ytan, rummet eller huset",
  "När arbetet helst ska vara klart",
  "Adressen till arbetsplatsen",
];

export default defineQuickTheme({
  id: "bygg",
  match: /^bygg|snickeri|^el\b|vvs|^mark\b|tradgard|malare|maleri|plattsattning/,
  label: "Bygg & installation", nav: "Tjänster", section: "Det här gör vi.", action: "Se våra tjänster",
  headings: ["Byggt för att\nhålla.", "Hantverk från\ngrunden."],
  lead: "med hantverket i centrum",
  steps: [
    { title: "Hör av er", description: "Berätta vad som ska göras och när det passar." },
    { title: "Offert", description: "Ni får ett förslag på upplägg och pris utifrån underlaget." },
    { title: "Utförande", description: "Arbetet planeras och utförs tillsammans med er." },
  ],
  stepsHeading: "Från första samtal till färdigt jobb.",
  palettes: [
    ["#f6f1e7", "#1d1a16", "#5d554a", "#dcd3c2", "#1d1a16", "#ac4e0c", "#f2b33d"],
    ["#f2f0ea", "#16202a", "#4f5a64", "#d3d6d6", "#16202a", "#a8480c", "#f0c14b"],
  ],
  display: poster, upper: true,
  // Rutpapper: hjältebilden är en ritning.
  pattern: "linear-gradient(var(--tint) 1px,transparent 1px) 0 0/22px 22px,linear-gradient(90deg,var(--tint) 1px,transparent 1px) 0 0/22px 22px",
  variants: [
    {
      id: "vvs",
      match: /\bvvs\b|rörinstallation|rörarbete|värmepump|ventilation/,
      headings: ["Värme och vatten\nsom fungerar.", "Byggt för att\nhålla."],
    },
    {
      id: "el",
      match: /^el\b|\belinstallation|\belarbete|elektriker/,
      headings: ["Elarbeten med\nnoggrannhet.", "Hantverk från\ngrunden."],
    },
    {
      id: "maleri",
      match: /^[^\n]*(?:måleri|målning|målare)|^[^\n]*(?:plattsättning|golv)/,
      headings: ["Ytor som\nhåller länge.", "Hantverk från\ngrunden."],
    },
  ],
  cardHints: [
    [/renover/, "Från planering till färdig yta."],
    [/nybygg/, "Nya hus, tillbyggnader och byggnader."],
    [/ombygg/, "Ändringar i befintliga hus och lokaler."],
    [/målning|måleri/, "Inomhus och utomhus."],
    [/snickeri/, "Måttanpassat arbete i trä."],
    [/vvs|rör/, "Installation och service av rör och värme."],
    [/\bel\b|elinstallation|elarbete/, "Installation, felsökning och service."],
    [/tak/, "Läggning, byte och reparation av tak."],
    [/golv|plattsättning|kakel/, "Underarbete och färdig yta."],
    [/mark|anläggning|schakt/, "Markarbeten inför bygge och anläggning."],
  ],
  slots: {
    heroArt,
    features: () => [
      {
        id: "offert",
        placement: "after-offer",
        eyebrow: "Inför offerten",
        title: "Det här är bra att ha med.",
        body: html`<div class="offert-grid"><ul class="checks">${QUOTE_CHECKLIST.map((item) => html`<li>${item}</li>`)}</ul><p class="offert-note"><strong>Tips</strong>Skicka gärna med bilder. Det gör det lättare att förstå jobbet från början.</p></div>`,
      },
    ],
  },
  css: `
.t-bygg .art{gap:18px}
.t-bygg .drawing{flex:1;display:grid;place-items:center;min-height:0;padding-top:8px}
.t-bygg .drawing svg{display:block;width:100%;max-width:340px;height:auto;overflow:visible}
.t-bygg .drawing .ln{fill:none;stroke:var(--soft);stroke-width:2.4;stroke-linejoin:round;stroke-linecap:round}
.t-bygg .drawing .thin{fill:none;stroke:color-mix(in srgb,var(--soft) 70%,transparent);stroke-width:1.2}
.t-bygg .drawing .dim{fill:none;stroke:color-mix(in srgb,var(--soft) 70%,transparent);stroke-width:1.2;stroke-dasharray:6 4}
.t-bygg .drawing .fill{fill:color-mix(in srgb,var(--soft) 14%,transparent)}
.t-bygg .tape{display:block;height:10px;border-radius:2px;background:repeating-linear-gradient(135deg,var(--soft) 0 12px,var(--deep) 12px 24px)}
.t-bygg .stamp{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:stretch;border:1.5px solid color-mix(in srgb,var(--soft) 45%,transparent);border-radius:6px;background:color-mix(in srgb,var(--deep) 88%,transparent)}
.t-bygg .stamp .seal{align-self:center;margin:12px;border-radius:6px}
.t-bygg .stamp-cell{display:flex;flex-direction:column;justify-content:center;gap:4px;min-width:0;padding:12px 16px;border-left:1.5px solid color-mix(in srgb,var(--soft) 30%,transparent)}
.t-bygg .stamp-label{font-size:.66rem;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:color-mix(in srgb,var(--soft) 80%,transparent)}
.t-bygg .stamp-value{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:clamp(.9rem,1.25vw,1.1rem);line-height:1.25;text-transform:uppercase;color:var(--paper);overflow-wrap:break-word;hyphens:auto}
.t-bygg.l2 .art{flex-wrap:nowrap;align-items:stretch}
.t-bygg.l2 .drawing{flex:0 0 220px;padding:0}
.t-bygg.l2 .tape{width:10px;height:auto;flex:none;background:repeating-linear-gradient(45deg,var(--soft) 0 12px,var(--deep) 12px 24px)}
.t-bygg.l2 .stamp{flex:1;align-self:center}
.t-bygg .cards{counter-reset:bygg}
.t-bygg .cards li{counter-increment:bygg;border-radius:6px;border-width:1.5px}
.t-bygg .cards li::before{content:counter(bygg,decimal-leading-zero);width:auto;height:auto;margin:0 0 6px;background:none;border-radius:0;font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:2.3rem;line-height:1;color:var(--accent)}
.t-bygg .cards .add-card::before{content:"+";background:none;color:var(--muted)}
.t-bygg .cards h3{font-size:1.2rem}
.t-bygg .action,.t-bygg .ghost{border-radius:6px}
.t-bygg .f-offert{background:color-mix(in srgb,var(--accent) 7%,var(--paper));border-block:1px solid var(--line)}
.t-bygg .offert-grid{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);gap:clamp(20px,4vw,56px);align-items:start}
.t-bygg .offert-grid .checks{grid-template-columns:1fr;gap:0}
.t-bygg .offert-grid .checks li{font-weight:600}
.t-bygg .offert-note{display:grid;gap:8px;padding:24px;border-radius:6px;background:var(--deep);color:var(--paper);font-size:1rem;line-height:1.55;border-top:6px solid var(--soft)}
.t-bygg .offert-note strong{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:1.3rem;text-transform:uppercase;color:var(--soft)}
.t-bygg.l1 .f-offert{background:var(--paper)}
@media(max-width:740px){
.t-bygg .art,.t-bygg.l2 .art{flex-wrap:wrap;gap:12px}
.t-bygg .drawing,.t-bygg.l2 .drawing{flex:1 1 100%;padding:0}
.t-bygg .drawing svg{max-width:200px}
.t-bygg .tape,.t-bygg.l2 .tape{flex:1 1 100%;width:auto;height:8px;background:repeating-linear-gradient(135deg,var(--soft) 0 12px,var(--deep) 12px 24px)}
.t-bygg .stamp,.t-bygg.l2 .stamp{flex:1 1 100%}
.t-bygg .stamp .seal{margin:10px}
.t-bygg .stamp-cell{padding:10px 12px}
.t-bygg .offert-grid{grid-template-columns:1fr}
.t-bygg .cards li::before{font-size:1.8rem}
}
@media(max-width:420px){.t-bygg .stamp{grid-template-columns:auto minmax(0,1fr)}.t-bygg .stamp-cell+.stamp-cell{grid-column:1/-1;border-left:0;border-top:1.5px solid color-mix(in srgb,var(--soft) 30%,transparent)}}
`,
});
