import { serif } from "../fonts";
import { html } from "../html";
import { defineQuickTheme, type QuickFeature, type ThemedRenderContext } from "../types";

/**
 * Mat & upplevelser. Utbudet ritas som ett menykort och sidan får ett
 * «Besök oss»-block i stället för de allmänna stegen när det finns något att
 * säga (orten, eller vad en gäst berättar i sin beställning). Evenemang visas
 * bara när företagets egen text nämner dem, och då med orden ur texten. Inga
 * rätter, priser eller tider hittas på: de fylls i byggaren.
 */

type Kind = "restaurang" | "catering" | "upplevelse";

function kind(ctx: ThemedRenderContext): Kind {
  return ctx.variant === "upplevelse" || ctx.variant === "catering" ? ctx.variant : "restaurang";
}

const CARD_HINTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/catering/, "Mat till möten, fester och sällskap."],
  [/restaurang/, "Mat och dryck på plats."],
  [/bakverk|konditori|bageri/, "Bakat till fikat."],
  [/frukost/, "Dagens första måltid."],
  [/tilltugg|maträtt/, "Något att äta till drycken."],
  [/evenemang|event/, "Tillfällen att samlas."],
];
const HINT_TEXTS = new Set(CARD_HINTS.map(([, text]) => text));

/** Företagets egen text ur registret, i gemener. Temats stödrader räknas inte: de är inte företagets ord. */
function ownText(ctx: ThemedRenderContext): string {
  return ctx.offerings.flatMap((item) => [item.title, HINT_TEXTS.has(item.description) ? "" : item.description]).join("\n").toLocaleLowerCase("sv-SE");
}

// Ordet i texten och hur det visas på biljetten. Bara det företaget självt skriver visas.
const EVENT_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bquiz/, "Quiz"],
  [/livemusik/, "Livemusik"],
  [/konsert/, "Konserter"],
  [/\bdj\b|discjockey/, "DJ"],
  [/musikunderhållning|\bmusik\b/, "Musik"],
  [/underhållning/, "Underhållning"],
  [/provning/, "Provningar"],
  [/bröllop/, "Bröllop"],
  [/\bfest(?:er)?\b/, "Fester"],
  [/jubileum|jubileer/, "Jubileer"],
  [/\bdop\b/, "Dop"],
  [/konferens/, "Konferenser"],
  [/\bmöten\b/, "Möten"],
  [/evenemang|\bevent\b/, "Evenemang"],
];

function eventLabels(ctx: ThemedRenderContext): string[] {
  const text = ownText(ctx);
  const labels = EVENT_WORDS.filter(([pattern]) => pattern.test(text)).map(([, label]) => label);
  // «Evenemang» är bara reserv: finns det mer precisa ord räcker de.
  const specific = labels.filter((label) => label !== "Evenemang");
  return (specific.length > 0 ? specific : labels).slice(0, 4);
}

function heroArt(ctx: ThemedRenderContext) {
  const items = ctx.shortTitles.slice(0, 4);
  const kicker = { restaurang: "Meny", catering: "Catering", upplevelse: "Välkommen" }[kind(ctx)];
  return html`<div class="menu"><p class="menu-kicker">${kicker}</p><ul class="menu-items">${(items.length > 0 ? items : [ctx.category]).map((title) => html`<li>${title}</li>`)}</ul><p class="menu-place">${ctx.place ?? ctx.brand}</p></div>`;
}

function cards(ctx: ThemedRenderContext) {
  const note = {
    restaurang: "Rätter, drycker och priser lägger ni till i byggaren.",
    catering: "Menyer, rätter och priser lägger ni till i byggaren.",
    upplevelse: "Paket, lokaler och priser lägger ni till i byggaren.",
  }[kind(ctx)];
  return html`${ctx.offerings.map((item) => html`<li class="dish${ctx.offerings.length === 1 ? " solo" : ""}"><h3>${item.title}</h3>${item.description ? html`<p>${item.description}</p>` : ""}</li>`)}<li class="menu-note"><p>${note}</p></li>`;
}

/**
 * «Besök oss» med det som går att säga utan att hitta på: orten, och vad en
 * gäst kan berätta i sin förfrågan. Öppettider, adress och bokning nämns en gång.
 * Restaurangen utan ort får stegen i stället.
 */
function visit(ctx: ThemedRenderContext): QuickFeature | undefined {
  const find = ctx.place ? html`<li><h3>Hitta hit</h3><p>Vi finns i ${ctx.place}.</p></li>` : "";
  const ask = (title: string, text: string) => html`<li><h3>${title}</h3><p>${text}</p></li>`;
  const which = kind(ctx);
  if (which === "catering") {
    return {
      id: "besok", placement: "after-steps", eyebrow: "Beställ", title: "Så beställer ni.",
      body: html`<ul class="visit">${ask("Tillfället", "Berätta vad ni ska fira eller samlas kring.")}${ask("Antal gäster", "Säg ungefär hur många ni blir.")}${ask("Leverans", "Säg om maten ska levereras eller hämtas.")}</ul>`,
    };
  }
  if (which === "upplevelse") {
    return {
      id: "besok", placement: "after-steps", eyebrow: "Besök oss", title: "Planera ert besök.",
      body: html`<ul class="visit">${find}${ask("Förfrågan", "Berätta vilket datum ni tänker er och hur många ni blir.")}</ul><p class="visit-note">Öppettider och adress lägger ni till i byggaren.</p>`,
    };
  }
  if (!ctx.place) return undefined;
  return {
    id: "besok", placement: "after-steps", eyebrow: "Besök oss", title: "Välkommen in.",
    body: html`<ul class="visit">${find}${ask("Hör av er", "Fråga gärna om bokning eller önskemål.")}</ul><p class="visit-note">Öppettider, adress och bordsbokning lägger ni till i byggaren.</p>`,
  };
}

function events(ctx: ThemedRenderContext): QuickFeature | undefined {
  const labels = eventLabels(ctx);
  if (labels.length === 0) return undefined;
  return {
    id: "evenemang", placement: "after-offer", eyebrow: "Evenemang", title: "Tillfällen att samlas.",
    body: html`<ul class="tickets">${labels.map((label) => html`<li><span class="stub" aria-hidden="true">✦</span><div><h3>${label}</h3></div></li>`)}</ul><p class="tickets-note">Datum och detaljer lägger ni till i byggaren.</p>`,
  };
}

export default defineQuickTheme({
  id: "mat",
  match: /restaurang|^restaurant$|[ck]afe|catering|livsmedel|hotell|boende|event|turism|bageri|konditori/,
  label: "Mat & upplevelser", nav: "Utbud", section: "Det här bjuder vi på.", action: "Se vårt utbud",
  headings: ["Smaker att\nlängta till.", "Välkommen\ntill bords."],
  lead: "med gästen i centrum",
  steps: [
    { title: "Se utbudet", description: "Här presenterar vi det vi erbjuder." },
    { title: "Hör av er", description: "Fråga gärna om bokning eller önskemål." },
    { title: "Välkommen", description: "Vi ser fram emot ert besök." },
  ],
  stepsHeading: "Välkommen till oss.",
  palettes: [
    ["#fbf4ea", "#2b1d16", "#6a574a", "#e7d8c5", "#2b1d16", "#a9441f", "#f0c987"],
    ["#f6f3e8", "#1f2a1f", "#566355", "#dadcc8", "#1f2a1f", "#4d6b2f", "#e9cf7a"],
  ],
  display: serif,
  pattern: "radial-gradient(circle at 50% 50%,transparent 20px,var(--tint) 21px 23px,transparent 24px 34px,var(--tint) 35px 36px,transparent 37px) 0 0/96px 96px",
  variants: [
    {
      // Hotell och evenemang delar tema med restaurangerna men serverar inte alltid mat.
      id: "upplevelse",
      match: /^(?![\s\S]*(?:restaurang|restaurant|café|cafe|kafé|kafe|catering|livsmedel|bageri|konditori))[\s\S]*(?:hotell|boende|event|turism)/,
      headings: ["Välkommen till\n{namn}."],
      stepsHeading: "Välkommen hit.",
    },
    {
      // Ett café eller en restaurang som också har catering behåller bordsbokningen.
      id: "catering",
      match: /^(?![\s\S]*(?:restaurang|restaurant|café|cafe|kafé|kafe|\bpub\b|\bbar\b))[\s\S]*catering/,
      headings: ["Mat för\nvarje tillfälle.", "Välkommen\ntill bords."],
      lead: "med maten i centrum",
    },
  ],
  cardHints: CARD_HINTS,
  css: `
.t-mat h1 em{font-style:italic}
.t-mat .art{justify-content:center;align-items:center}
.t-mat .menu{position:relative;width:min(100%,340px);padding:36px 30px 30px;border-radius:4px;background:var(--paper);color:var(--ink);text-align:center;box-shadow:0 22px 48px color-mix(in srgb,#000 30%,transparent);transform:rotate(-2deg)}
.t-mat .menu::before{content:"";position:absolute;inset:9px;border:3px double color-mix(in srgb,var(--accent) 45%,var(--line));border-radius:2px;pointer-events:none}
.t-mat .menu-kicker{font-family:var(--display);font-style:italic;font-size:2rem;line-height:1;color:var(--accent)}
.t-mat .menu-items{margin-top:18px}
.t-mat .menu-items li{font-family:var(--display);font-size:1.16rem;line-height:1.3;padding-block:9px;overflow-wrap:break-word}
.t-mat .menu-items li+li::before{content:"";display:block;width:6px;height:6px;margin:0 auto 13px;background:var(--accent);transform:rotate(45deg)}
.t-mat .menu-place{margin-top:16px;font-size:.7rem;font-weight:700;letter-spacing:.24em;text-transform:uppercase;color:var(--muted)}
.t-mat.l2 .art{justify-content:center;padding:28px}
.t-mat.l2 .menu{width:100%;max-width:none;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:10px 30px;padding:26px 36px;transform:none}
.t-mat.l2 .menu-items{display:flex;flex-wrap:wrap;justify-content:center;gap:6px 0;margin:0}
.t-mat.l2 .menu-items li{padding:0 18px}
.t-mat.l2 .menu-items li+li::before{display:inline-block;margin:0 18px 0 -18px;vertical-align:middle;transform:translate(-50%,-2px) rotate(45deg)}
.t-mat.l2 .menu-place{margin:0}
.t-mat .cards{grid-template-columns:repeat(2,minmax(0,1fr));gap:0 clamp(28px,5vw,72px);padding:clamp(22px,4vw,52px) clamp(22px,4.5vw,64px);border:1px solid var(--line);border-radius:6px;background:var(--card);box-shadow:inset 0 0 0 7px var(--card),inset 0 0 0 8px var(--line)}
.t-mat .cards li{grid-column:auto;gap:4px;padding:20px 0 18px;border:0;border-bottom:1px dashed var(--line);border-radius:0;background:none}
.t-mat .cards li::before{display:none}
.t-mat .cards li.solo{grid-column:1/-1}
.t-mat .cards h3{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:1.34rem;line-height:1.25;letter-spacing:-.01em}
.t-mat .cards li.long h3{font-size:1.18rem}
.t-mat .cards p{font-style:italic}
.t-mat .cards .menu-note{grid-column:1/-1;align-items:center;padding:24px 0 4px;border:0;text-align:center}
.t-mat .cards .menu-note p{font-size:.86rem;font-style:normal;letter-spacing:.02em}
.t-mat .f-evenemang{padding-top:0}
.t-mat .tickets{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,250px),1fr));gap:18px}
.t-mat .tickets li{display:flex;align-items:center;gap:20px;padding:22px 30px;border-radius:12px;color:#fff;background:radial-gradient(circle at 0 50%,var(--paper) 12px,transparent 13px),radial-gradient(circle at 100% 50%,var(--paper) 12px,transparent 13px),var(--accent)}
.t-mat .tickets .stub{flex:none;padding-right:20px;border-right:2px dashed color-mix(in srgb,#fff 50%,transparent);font-size:1.3rem;color:var(--soft)}
.t-mat .tickets h3{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:1.45rem;line-height:1.2}
.t-mat .f-besok{background:var(--deep);color:var(--paper)}
.t-mat .f-besok .eyebrow{color:var(--soft)}
.t-mat .visit{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:18px}
.t-mat .visit li{display:flex;flex-direction:column;gap:10px;padding:26px 26px 28px;border:1.5px dashed color-mix(in srgb,var(--soft) 42%,transparent);border-radius:16px}
.t-mat .visit h3{font-family:var(--display);font-weight:var(--weight);font-synthesis:none;font-size:1.5rem;line-height:1.2;color:var(--soft)}
.t-mat .visit p{font-size:.95rem;color:color-mix(in srgb,var(--paper) 80%,transparent)}
.t-mat .visit-note{margin-top:16px;font-size:.9rem;color:color-mix(in srgb,var(--paper) 72%,transparent)}
.t-mat .tickets-note{margin-top:16px;font-size:.9rem;color:var(--muted)}
.t-mat.l1 .f-besok{background:color-mix(in srgb,var(--accent) 9%,var(--paper));color:var(--ink)}
.t-mat.l1 .f-besok .eyebrow,.t-mat.l1 .visit h3{color:var(--accent)}
.t-mat.l1 .visit li{border-color:color-mix(in srgb,var(--accent) 38%,var(--line));background:var(--card)}
.t-mat.l1 .visit p,.t-mat.l1 .visit-note{color:var(--muted)}
@media(max-width:740px){
.t-mat .art,.t-mat.l2 .art{justify-content:center;padding:22px 16px}
.t-mat .menu,.t-mat.l2 .menu{display:block;width:100%;padding:24px 20px 20px;transform:rotate(-1deg)}
.t-mat .menu-kicker{font-size:1.5rem}
.t-mat .menu-items,.t-mat.l2 .menu-items{display:block;margin-top:10px}
.t-mat .menu-items li,.t-mat.l2 .menu-items li{padding:6px 0;font-size:1rem}
.t-mat .menu-items li+li::before,.t-mat.l2 .menu-items li+li::before{display:block;margin:0 auto 8px;transform:rotate(45deg)}
.t-mat .menu-place,.t-mat.l2 .menu-place{margin-top:10px}
.t-mat .cards{grid-template-columns:1fr;padding:12px 22px}
.t-mat .cards li{padding:16px 0 14px}
.t-mat .tickets li{padding:18px 24px}
.t-mat .visit{gap:12px}
.t-mat .visit li{gap:6px;padding:18px 20px 20px}
.t-mat .visit h3{font-size:1.25rem}
}
`,
  slots: {
    heroArt,
    cards,
    features: (ctx) => [events(ctx), visit(ctx)].filter((feature): feature is QuickFeature => Boolean(feature)),
    // «Besök oss» ersätter stegen när det finns.
    hideSteps: (ctx) => Boolean(visit(ctx)),
  },
});
