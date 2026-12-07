import {
  QUICK_THEMES,
  isQuickThemeId,
  quickCategoryLabel,
  quickDisplayWeight,
  quickLabelParts,
  quickThemeForIndustry,
  type QuickThemeId,
} from "./quick-site-themes";
import { themedSiteStyles } from "./quick-site-themed-styles";

/**
 * Branschtemade snabbförslag: ett personligt utkast för företag som saknar en
 * av de tre fotomallarna. Allt som visas kommer från inbjudans egna uppgifter
 * (namn, bransch, registrerad verksamhet, säte, org.nr). Priser, omdömen,
 * öppettider och kontaktuppgifter hittas aldrig på; kontaktytan är en tydlig
 * platshållare som företaget fyller i byggaren.
 */

type Offering = { title: string; description: string };

export type ThemedQuickSite = {
  version: 1;
  template: QuickThemeId;
  companyName: string;
  heading: string;
  introduction: string;
  offerings: Offering[];
  isDemo: boolean;
  /** Visad bransch, till exempel «Snickeri & inredning». */
  category: string;
  /** 0–5: väljer layout och färgställning, härlett ur företagsnamnet. */
  look: number;
  about: string;
  place?: string;
  orgNumber?: string;
  founded?: string;
};

export type ThemedProfile = {
  companyName: string;
  industry?: string | null;
  businessDescription?: string | null;
  registeredOffice?: string | null;
  city?: string | null;
  orgNumber?: string | null;
  registeredAt?: string | null;
};

export const QUICK_LOOK_COUNT = 6;
const MAX_OFFERINGS = 6;

export function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function quickBrandName(companyName: string): string {
  return companyName.replace(/\s+AB$/iu, "").trim() || companyName.trim();
}

/** Stabilt per företag, så samma inbjudan alltid får samma utseende. */
function lookFor(companyName: string): number {
  let hash = 0x811c9dc5;
  for (const char of companyName.normalize("NFC").trim().toLocaleLowerCase("sv-SE")) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % QUICK_LOOK_COUNT;
}

const LEAD_IN = /^(?:föremålet för (?:bolagets|aktiebolagets) verksamhet (?:är|ska vara|skall vara)(?: att)?|(?:bolagets|aktiebolagets|företagets) verksamhet (?:är|ska vara|skall vara)(?: att)?|(?:bolaget|aktiebolaget|företaget|verksamheten|föreningen) (?:ska|skall)(?: ha till föremål för sin verksamhet att)?)\s+/iu;
const LEAD_VERB = /^(?:bedriva|idka|utöva|bestå av|omfatta|vara att|ägna sig åt)\s+/iu;
const BOILERPLATE_TAIL = /[,;]?\s*(?:(?:samt|och|jämte|eller)\s+)?(?:att\s+)?(?:(?:bedriva|idka|utöva)\s+)?(?:(?:annan|all|övrig)\s+)?(?:där|här)med\s+(?:förenlig|förenliga|sammanhängande|jämförlig|jämförliga|besläktad|närliggande)\s+(?:verksamhet|verksamheter|rörelse)\b.*$/iu;
const HOLDING = /värdepapper|aktier\b|andelar\b|fast och lös egendom|lös egendom|förvalta kapital/iu;
const VERB_FIRST = /^(?:äga|äger|förvalta|förvaltar|hyra|hyr|uthyra|bedriva|bedriver|idka|utföra|utför|sälja|säljer|köpa|köper|driva|driver|erbjuda|erbjuder|tillhandahålla|tillhandahåller|utveckla|utvecklar|producera|producerar|tillverka|tillverkar|importera|importerar|exportera|exporterar|förmedla|förmedlar|leverera|levererar|arbeta|arbetar|utöva|utövar|serverar|servera)\b/iu;

function capitalize(text: string): string {
  return text.charAt(0).toLocaleUpperCase("sv-SE") + text.slice(1);
}

/** «Snickeri» blir «snickeri», men «IT-konsult» och «VVS» behålls. */
function sentenceCase(text: string): string {
  return /^\p{Lu}[\p{Ll}\s]/u.test(text) ? text.charAt(0).toLocaleLowerCase("sv-SE") + text.slice(1) : text;
}

function joinList(items: string[]): string {
  if (items.length < 2) return items[0] ?? "";
  // «a, b samt c och d» läser bättre än två «och» i rad.
  const last = items.some((item) => / och /u.test(item)) ? "samt" : "och";
  return `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)}`;
}

const FOOD = /restaurang|restaurant|[ck]af[eé]|catering|livsmedel|bageri|konditori/iu;

/** Den registrerade verksamheten som korta rader, utan juridisk inramning. */
export function quickActivities(description: string | null | undefined, keepHolding = false): string[] {
  const text = (description ?? "").replace(/\s+/g, " ").trim();
  if (!text || text.length > 2000) return [];
  const found: string[] = [];
  for (const sentence of text.split(/(?<![\s.](?:t\.ex|bl\.a)\.)(?<=[.!?])\s+(?=\p{Lu})/u)) {
    const core = sentence.replace(/[.!?]+$/u, "").replace(LEAD_IN, "").replace(LEAD_VERB, "").replace(BOILERPLATE_TAIL, "");
    // «massage och friskvård» är två rader, «utveckling av webbplatser och appar» en.
    // «bygg- och anläggningsverksamhet» delar ordled och hålls ihop.
    const parts = core.split(/\s*[,;]\s*|\s+samt\s+/u)
      .flatMap((part) => /^[\p{L}-]*\p{L} och [\p{L}-]+$/u.test(part.trim()) ? part.trim().split(" och ") : [part]);
    for (const raw of parts) {
      const part = raw.replace(/^(?:att|även|dessutom|och)\s+/iu, "").replace(LEAD_VERB, "").trim();
      if (part.length < 4 || part.length > 64 || !/\p{L}{3}/u.test(part)) continue;
      if (!keepHolding && HOLDING.test(part)) continue;
      const title = capitalize(part);
      if (!found.some((known) => known.toLocaleLowerCase("sv-SE") === title.toLocaleLowerCase("sv-SE"))) found.push(title);
      if (found.length === MAX_OFFERINGS) return found;
    }
  }
  return found;
}

function cleanPlace(...candidates: Array<string | null | undefined>): string | undefined {
  for (const candidate of candidates) {
    const place = (candidate ?? "").replace(/\s+/g, " ").trim();
    if (/^\p{Lu}[\p{L} .'-]{1,38}$/u.test(place)) return place;
  }
  return undefined;
}

function foundedYear(registeredAt: string | null | undefined): string | undefined {
  const year = /^(\d{4})-\d{2}-\d{2}/.exec(registeredAt ?? "")?.[1];
  return year && Number(year) >= 1850 && Number(year) <= new Date().getFullYear() ? year : undefined;
}

export function prepareThemedQuickSite(profile: ThemedProfile): ThemedQuickSite | null {
  const companyName = profile.companyName.trim();
  if (!companyName || companyName.length > 200) return null;
  const description = (profile.businessDescription ?? "").replace(/\s+/g, " ").trim();
  if (/lagerbolag/iu.test(`${profile.industry ?? ""} ${description}`)) return null;

  const known = quickThemeForIndustry(profile.industry);
  const template = known ?? "original";
  const activities = quickActivities(description, template === "fastighet");
  // Utan igenkänd bransch och utan läsbar verksamhet finns inget personligt att visa.
  if (!known && activities.length === 0) return null;

  const theme = QUICK_THEMES[template];
  const brand = quickBrandName(companyName);
  const category = quickCategoryLabel(profile.industry, template);
  const place = cleanPlace(profile.registeredOffice, profile.city);
  const look = lookFor(companyName);
  const titles = activities.length ? activities : quickLabelParts(profile.industry);
  const offerings = (titles.length ? titles : [theme.label]).map((title) => ({ title, description: "" }));

  // Hotell och evenemang delar tema med restaurangerna men serverar inte alltid mat.
  const headings = template === "mat" && !FOOD.test(profile.industry ?? "") ? [] : theme.headings;
  const options = [...headings, "Välkommen till\n{namn}."];
  const chosen = options[look % options.length];
  const heading = chosen.includes("{namn}") && brand.length > 28
    ? (headings.find((option) => !option.includes("{namn}")) ?? "Välkommen\ntill oss.")
    : chosen.replaceAll("{namn}", brand);

  const nounPhrases = activities.length > 0 && activities.every((item) => !VERB_FIRST.test(item));
  const field = sentenceCase(category.split(" · ").at(-1) ?? category);
  const base = place && !/\si\s/u.test(brand) ? `${brand} i ${place}` : brand;
  const introduction = nounPhrases
    ? `${base} arbetar med ${joinList(activities.slice(0, 3).map(sentenceCase))}.`
    : known ? `${base} är verksamt inom ${field}, ${theme.lead}.` : `${base} – ${theme.lead.replace(/^och\s+/u, "")}.`;
  const about = nounPhrases
    ? `${companyName} arbetar med ${joinList(activities.map(sentenceCase))}.`
    : description && description.length <= 320 && !LEAD_IN.test(description)
      ? description.replace(/[.!?]*$/u, ".")
      : known ? `${companyName} är verksamt inom ${field}.` : `Det här är ${companyName}.`;

  const orgNumber = /^\d{6}-\d{4}$/.test(profile.orgNumber ?? "") ? (profile.orgNumber as string) : undefined;
  const founded = foundedYear(profile.registeredAt);
  return {
    version: 1, template, companyName, heading, introduction, offerings, isDemo: false, category, look, about,
    ...(place && { place }), ...(orgNumber && { orgNumber }), ...(founded && { founded }),
  };
}

function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function isOptionalText(value: unknown, max: number): boolean {
  return value === undefined || isText(value, max);
}

export function isThemedQuickSite(value: unknown): value is ThemedQuickSite {
  if (!value || typeof value !== "object") return false;
  const site = value as Partial<ThemedQuickSite>;
  return site.version === 1 && isQuickThemeId(site.template) && site.isDemo === false
    && isText(site.companyName, 200) && isText(site.heading, 500) && isText(site.introduction, 2000)
    && isText(site.category, 80) && isText(site.about, 2000)
    && Number.isInteger(site.look) && (site.look as number) >= 0 && (site.look as number) < QUICK_LOOK_COUNT
    && isOptionalText(site.place, 40) && isOptionalText(site.founded, 4)
    && (site.orgNumber === undefined || /^\d{6}-\d{4}$/.test(site.orgNumber))
    && Array.isArray(site.offerings) && site.offerings.length > 0 && site.offerings.length <= 12
    && site.offerings.every((item: unknown) => {
      if (!item || typeof item !== "object") return false;
      const offering = item as Partial<Offering>;
      return isText(offering.title, 120) && typeof offering.description === "string" && offering.description.length <= 500;
    });
}

// Småord och bolagsform bär inget av namnet: «Kod i Väst AB» blir «KV», inte «KI».
const MINOR_WORDS = new Set([
  "och", "i", "på", "av", "för", "med", "till", "vid", "the", "and", "of",
  "ab", "hb", "kb", "aktiebolag", "aktiebolaget", "handelsbolag", "handelsbolaget", "kommanditbolag",
]);

/** Monogrammet: första bokstaven i namnets två första bärande ord. */
export function quickMonogram(brand: string): string {
  const words = brand.split(/[\s&/+-]+/u).filter((word) => /^[\p{L}\p{N}]/u.test(word));
  const significant = words.filter((word) => !MINOR_WORDS.has(word.replace(/\.+$/u, "").toLocaleLowerCase("sv-SE")));
  const chosen = (significant.length > 0 ? significant : words).slice(0, 2);
  const letters = (chosen.length > 0 ? chosen : [brand]).map((word) => [...word][0] ?? "");
  const mark = letters.join("").toLocaleUpperCase("sv-SE");
  return mark || "•";
}

/** Ord från denna längd får inte plats i en stor rubrik på mobil. */
const LONG_WORD = 16;

function hasLongWord(text: string): boolean {
  return text.split(/[\s-]+/u).some((word) => [...word].length >= LONG_WORD);
}

// Samma regler som fotomallarna: inga skript, inga externa resurser, inga
// formulär eller kontaktlänkar. Markupen blir JSX i byggaren, så den använder
// bara klasser (inga style-attribut) och attribut som är giltiga i JSX.
export function renderThemedQuickSiteHtml(site: ThemedQuickSite): string {
  if (!isThemedQuickSite(site)) throw new Error("Ogiltigt webbplatsutkast.");
  const theme = QUICK_THEMES[site.template];
  const company = escapeHtml(site.companyName);
  const brandName = quickBrandName(site.companyName);
  const brand = escapeHtml(brandName);
  const mark = escapeHtml(quickMonogram(brandName));
  // Ett ord som är längre än raden måste brytas mitt i. Rubrikerna med namnet
  // blir därför mindre när namnet har ett långt ord, så att det bryts mellan orden.
  const longName = hasLongWord(brandName);
  const h2Named = longName ? ' class="named"' : "";
  const h1Named = longName && site.heading.includes(brandName) ? h2Named : "";
  const lines = site.heading.trim().split(/\n+/).map(escapeHtml);
  const heading = lines.length === 1 ? lines[0] : `${lines.slice(0, -1).join("<br>")}<br><em>${lines.at(-1)}</em>`;
  const eyebrow = escapeHtml(site.place ? `${site.category} · ${site.place}` : site.category);
  const cards = site.offerings.map((item, index) => `<li><span class="num" aria-hidden="true">${String(index + 1).padStart(2, "0")}</span><h3>${escapeHtml(item.title)}</h3>${item.description ? `<p>${escapeHtml(item.description)}</p>` : ""}</li>`).join("");
  const steps = theme.steps.map((step) => `<li><h3>${escapeHtml(step.title)}</h3><p>${escapeHtml(step.description)}</p></li>`).join("");
  const facts = [
    ["Bransch", site.category], ["Ort", site.place], ["Org.nr", site.orgNumber], ["Registrerat", site.founded],
  ].filter((fact): fact is [string, string] => Boolean(fact[1]))
    .map(([term, detail]) => `<div><dt>${term}</dt><dd>${escapeHtml(detail)}</dd></div>`).join("");
  const footnote = [site.category, site.place, site.orgNumber && `Org.nr ${site.orgNumber}`].filter(Boolean).join(" · ");
  const bodyClass = `themed t-${site.template} l${site.look % 3}${theme.upper ? " upper" : ""}${longName ? " long-name" : ""}`;
  const styles = themedSiteStyles({
    palette: theme.palettes[Math.floor(site.look / 3) % theme.palettes.length],
    display: theme.display, weight: quickDisplayWeight(theme), pattern: theme.pattern,
  });
  return `<!doctype html>
<html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<meta name="description" content="${escapeHtml(site.introduction)}"><link rel="icon" href="data:,"><title>${company} – ${escapeHtml(site.category)}</title><style>${styles}</style></head>
<body class="${bodyClass}" id="start"><a class="skip" href="#innehall">Till innehållet</a>
<header class="mast"><div class="wrap headrow"><span class="mono" aria-hidden="true">${mark}</span><a href="#start" class="wordmark">${brand}</a><nav aria-label="Huvudmeny"><a href="#utbud">${theme.nav}</a><a href="#om">Om oss</a><a href="#kontakt">Kontakt</a></nav></div></header>
<main id="innehall"><section class="hero" aria-labelledby="rubrik"><div class="wrap hero-grid">
<div class="hero-copy"><p class="eyebrow">${eyebrow}</p><h1 id="rubrik"${h1Named}>${heading}</h1>
<p class="intro">${escapeHtml(site.introduction)}</p><div class="actions"><a class="action" href="#utbud">${theme.action} <span aria-hidden="true">↓</span></a><a class="ghost" href="#kontakt">Kontakt</a></div></div>
<div class="art" aria-hidden="true"><span class="seal">${mark}</span>${site.place ? `<span class="art-tag">${escapeHtml(site.place)}</span>` : ""}</div>
</div></section>
<section class="offer wrap" id="utbud" aria-labelledby="utbud-rubrik"><p class="eyebrow">${theme.nav}</p><h2 id="utbud-rubrik">${theme.section}</h2><ol class="cards">${cards}</ol></section>
<section class="steps" aria-labelledby="steg-rubrik"><div class="wrap"><p class="eyebrow">Så går det till</p><h2 id="steg-rubrik">Tre enkla steg.</h2><ol>${steps}</ol></div></section>
<section class="about wrap" id="om" aria-labelledby="om-rubrik"><div><p class="eyebrow">Om oss</p><h2 id="om-rubrik"${h2Named}>Om ${brand}.</h2></div>
<div><p class="about-text">${escapeHtml(site.about)}</p><dl class="facts">${facts}</dl></div></section>
<section class="contact" id="kontakt" aria-labelledby="kontakt-rubrik"><div class="wrap contact-box"><div><p class="eyebrow">Kontakt</p><h2 id="kontakt-rubrik"${h2Named}>Hör av er till ${brand}.</h2></div>
<p class="placeholder">Här visas telefon, e-post och adress. Ni lägger till uppgifterna när ni öppnar förslaget i byggaren.</p></div></section></main>
<footer><div class="wrap footrow"><div><p class="footbrand">${company}</p><p>${escapeHtml(footnote)}</p></div><a href="#start">Till toppen <span aria-hidden="true">↑</span></a></div></footer>
</body></html>`;
}
