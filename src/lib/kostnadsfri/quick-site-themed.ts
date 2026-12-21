import { joinList, quickAffirmedText, quickOfferings, sentenceCase } from "./quick-site-activities";
import { themedSiteStyles } from "./quick-site-themed-styles";
import {
  QUICK_THEMES,
  isQuickThemeId,
  quickCategoryLabel,
  quickDisplayWeight,
  quickLabelParts,
  quickThemeForIndustry,
  type QuickTheme,
  type QuickThemeId,
} from "./quick-site-themes";
import { escapeHtml, html, isSafeHtml, type SafeHtml } from "./quick-themes/html";
import { QUICK_BARE_CARD, type QuickFeature, type QuickOffering, type QuickThemeVariant, type ThemedRenderContext } from "./quick-themes/types";

export { escapeHtml } from "./quick-themes/html";
export { quickActivities, quickOfferings } from "./quick-site-activities";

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
  /** Temats undertyp, till exempel «taxi». Okänt id visas som temats grundutförande. */
  variant?: string;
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
const MAX_FEATURES = 2;
const NAME_IN_HEADING = 24;

export function quickBrandName(companyName: string): string {
  return companyName.replace(/\s+AB$/iu, "").trim() || companyName.trim();
}

const FUNCTION_WORDS = new Set(["och", "i", "på", "av", "för", "med", "till", "vid", "o", "&"]);

/**
 * Ett namn i versaler («VÄST STÄD OCH BYGGSERVICE») skrivs om för rubriker:
 * «Väst Städ och Byggservice». Korta förkortningar som AB och VVS behålls.
 * Bara skiftläget ändras, så namnet läses likadant.
 */
export function quickDisplayName(name: string): string {
  const parts = name.trim().split(/\s+/u);
  const letters = [...name].filter((char) => /\p{L}/u.test(char));
  const upper = letters.filter((char) => /\p{Lu}/u.test(char));
  if (parts.length < 2 || letters.length < 6 || upper.length / letters.length < 0.8) return name.trim();
  return parts.map((word) => {
    const lower = word.toLocaleLowerCase("sv-SE");
    if (FUNCTION_WORDS.has(lower)) return lower;
    const bare = word.replace(/[^\p{L}]/gu, "");
    if (bare.length <= 3) return word;
    return lower.replace(/^(\P{L}*)(\p{L})/u, (_match, lead: string, first: string) => lead + first.toLocaleUpperCase("sv-SE"));
  }).join(" ");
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

const VERB_FIRST = /^(?:äga|äger|förvalta|förvaltar|hyra|hyr|uthyra|bedriva|bedriver|idka|utföra|utför|sälja|säljer|köpa|köper|driva|driver|erbjuda|erbjuder|tillhandahålla|tillhandahåller|utveckla|utvecklar|producera|producerar|tillverka|tillverkar|importera|importerar|exportera|exporterar|förmedla|förmedlar|leverera|levererar|arbeta|arbetar|utöva|utövar|serverar|servera)(?![\p{L}])/iu;
// Text som aldrig får visas som löptext, oavsett vad registret innehåller.
const BROKEN_PROSE = /\bmed med\b|\bsamt (?:samt|inklusive|och)\b|\boch samt\b|-[.,]|arbetar med (?:verksamheten|bolaget|företaget|aktiebolaget)\b|(?:^|\s)(?:ska|skall|skatt) bedriva\b|verksamhetsbeskrivning|förenlig verksamhet|\bomfattar\b.*\bomfattar\b/iu;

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

/** Branschetiketten som löptext: «IT · Webb & utveckling» blir «webb och utveckling». */
function proseField(category: string): string {
  const parts = category.split(" · ");
  const last = parts.at(-1) ?? category;
  // «Hälsa · Kropp» blir «hälsa och kropp», inte bara «kropp»; «IT · AI & data» blir «AI och data».
  const field = parts.length > 1 && !/\s/u.test(last) ? parts.map(sentenceCase).join(" och ") : last;
  return sentenceCase(field.replaceAll(" & ", " och "));
}

function variantFor(theme: QuickTheme, id: string | undefined): QuickThemeVariant | undefined {
  return id ? theme.variants?.find((variant) => variant.id === id) : undefined;
}

export function prepareThemedQuickSite(profile: ThemedProfile): ThemedQuickSite | null {
  const companyName = profile.companyName.trim();
  if (!companyName || companyName.length > 200) return null;
  const description = (profile.businessDescription ?? "").replace(/\s+/g, " ").trim();
  if (/lagerbolag/iu.test(`${profile.industry ?? ""} ${description}`)) return null;

  // Utan igenkänd bransch får företaget det neutrala temat (beslut D7, 2026-12-07).
  const known = quickThemeForIndustry(profile.industry);
  const template = known ?? "original";
  const theme = QUICK_THEMES[template];
  const parsed = quickOfferings(description, template === "fastighet");
  // Varianten väljs ur det bolaget säger sig göra: «ska inte bedriva taxitrafik»
  // får inte ge taxivarianten.
  const signal = `${profile.industry ?? ""}\n${quickAffirmedText(description)}`.toLocaleLowerCase("sv-SE");
  const variant = theme.variants?.find((candidate) => candidate.match.test(signal));

  const brandName = quickBrandName(companyName);
  const brand = quickDisplayName(brandName);
  // Samma skrivning som i rubrikerna, med bolagsformen kvar: «KZKZ AB», inte «Kzkz AB».
  const displayCompany = `${brand}${companyName.slice(brandName.length)}`;
  const category = quickCategoryLabel(profile.industry, template);
  const place = cleanPlace(profile.registeredOffice, profile.city);
  const look = lookFor(companyName);
  const labelParts = quickLabelParts(profile.industry);
  const offerings: Offering[] = parsed.length > 0
    ? parsed.map((item) => ({ ...item }))
    : labelParts.length > 0
      ? labelParts.map((title) => ({ title, description: "" }))
      : known
        ? [{ title: theme.label, description: "" }]
        : [{ title: "Vårt erbjudande", description: "Beskriv vad ni erbjuder när ni fortsätter i byggaren." }];

  const headings = variant?.headings ?? theme.headings;
  const options = [...headings, "Välkommen till\n{namn}."];
  const chosen = options[look % options.length];
  const heading = chosen.includes("{namn}") && brand.length > NAME_IN_HEADING
    ? (headings.find((option) => !option.includes("{namn}")) ?? "Välkommen\ntill oss.")
    : chosen.replaceAll("{namn}", brand);

  const lead = variant?.lead ?? theme.lead;
  const field = proseField(category);
  const base = place && !/\si\s/u.test(brand) ? `${brand} i ${place}` : brand;
  const titles = parsed.map((item) => item.title);
  // Ingressen nämner en eller två korta rader bland de tre första; en lång eller
  // verbinledd rad hoppas över i stället för att hela ingressen blir allmän.
  const listed = titles.slice(0, 3).filter((title) => title.length <= 44 && !VERB_FIRST.test(title)).slice(0, 2);
  const fallbackIntro = known ? `${base} är verksamt inom ${field}, ${lead}.` : `${base} – ${lead.replace(/^och\s+/u, "")}.`;
  const listedIntro = `${base} arbetar med ${joinList(listed.map(sentenceCase))}.`;
  const introduction = listed.length > 0 && !BROKEN_PROSE.test(listedIntro) ? listedIntro : fallbackIntro;

  // «Om oss» säger var och inom vad, och nämner det ingressen inte redan sa.
  const opening = known
    ? `${displayCompany} är verksamt inom ${field}${place ? `, med bas i ${place}` : ""}.`
    : place ? `${displayCompany} har sin bas i ${place}.` : `Det här är ${displayCompany}.`;
  const used = introduction === listedIntro ? listed : [];
  const rest = titles.filter((title) => !used.includes(title)).filter((title) => title.length <= 48 && !VERB_FIRST.test(title)).slice(0, 4).map(sentenceCase);
  const more = rest.length > 0 ? `Verksamheten omfattar ${used.length > 0 ? "också " : ""}${joinList(rest)}.` : "";
  const about = more && !BROKEN_PROSE.test(more) ? `${opening} ${more}` : opening;

  const orgNumber = /^\d{6}-\d{4}$/.test(profile.orgNumber ?? "") ? (profile.orgNumber as string) : undefined;
  const founded = foundedYear(profile.registeredAt);
  return {
    version: 1, template, companyName, heading, introduction, offerings, isDemo: false, category, look, about,
    ...(place && { place }), ...(orgNumber && { orgNumber }), ...(founded && { founded }), ...(variant && { variant: variant.id }),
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
    && (site.variant === undefined || (typeof site.variant === "string" && /^[a-z0-9-]{1,32}$/.test(site.variant)))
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

/**
 * Monogrammet: första bokstaven i namnets två första bärande ord, eller
 * förkortningen när namnet börjar med en («EMC Transport» blir «EMC»).
 */
export function quickMonogram(brand: string): string {
  const words = brand.split(/[\s&/+-]+/u).filter((word) => /^[\p{L}\p{N}]/u.test(word));
  const significant = words.filter((word) => !MINOR_WORDS.has(word.replace(/\.+$/u, "").toLocaleLowerCase("sv-SE")));
  const first = significant[0] ?? "";
  if (/^\p{Lu}{2,4}$/u.test(first) && first !== brand.toLocaleUpperCase("sv-SE") && words.length > 1) return first;
  const chosen = (significant.length > 0 ? significant : words).slice(0, 2);
  const letters = (chosen.length > 0 ? chosen : [brand]).map((word) => [...word][0] ?? "");
  const mark = letters.join("").toLocaleUpperCase("sv-SE");
  return mark || "•";
}

/** Ord från denna längd får inte plats i en stor rubrik på mobil. */
const LONG_WORD = 16;
const SHORT_TITLE = 34;
const LONG_TITLE = 48;

function hasLongWord(text: string): boolean {
  return text.split(/[\s-]+/u).some((word) => [...word].length >= LONG_WORD);
}

function cardHint(theme: QuickTheme, title: string): string {
  const key = title.toLocaleLowerCase("sv-SE");
  return theme.cardHints?.find(([pattern]) => pattern.test(key))?.[1] ?? "";
}

/**
 * Kortens bredd i ett rutnät med sex kolumner: tre per rad, och sista raden
 * fylls ut så att inget kort blir ensamt (2 blir två halva, 1 blir 2 + 2).
 */
export function quickCardWidths(count: number): Array<"w2" | "w3" | "w6"> {
  if (count <= 0) return [];
  if (count === 1) return ["w6"];
  const widths: Array<"w2" | "w3" | "w6"> = Array.from({ length: count }, () => "w2");
  const remainder = count % 3;
  if (remainder === 2) widths.splice(count - 2, 2, "w3", "w3");
  if (remainder === 1) widths.splice(count - 4, 4, "w3", "w3", "w3", "w3");
  return widths;
}

/** Det neutrala temats etikett («Företag») säger ingenting om företaget och visas inte. */
function isNeutralCategory(template: string, category: string): boolean {
  return template === "original" && category === QUICK_THEMES.original.label;
}

function defaultHeroArt(ctx: ThemedRenderContext): SafeHtml {
  const list = ctx.shortTitles.slice(0, 3);
  return html`<span class="seal">${ctx.mark}</span>${list.length > 0
    ? html`<ul class="art-list">${list.map((title) => html`<li>${title}</li>`)}</ul>`
    : html`<p class="art-field">${isNeutralCategory(ctx.themeId, ctx.category) ? ctx.brand : ctx.category}</p>`}${ctx.place ? html`<span class="art-tag">${ctx.place}</span>` : ""}`;
}

function defaultCards(ctx: ThemedRenderContext): SafeHtml {
  const items = [...ctx.offerings];
  // Ett eller två kort får en tydlig plats för fler, så raden ser avsiktlig ut.
  const extra = items.length <= 2;
  const widths = items.length === 1 ? ["w3", "w3"] : items.length === 2 ? ["w2", "w2", "w2"] : quickCardWidths(items.length);
  const cards = items.map((item, index) => {
    const classes = [widths[index], item.title.length > LONG_TITLE ? "long" : "", item.description ? "" : QUICK_BARE_CARD]
      .filter(Boolean).join(" ");
    return html`<li class="${classes}"><h3>${item.title}</h3>${item.description ? html`<p>${item.description}</p>` : ""}</li>`;
  });
  const add = extra ? html`<li class="add-card ${widths.at(-1)}"><h3>Plats för mer</h3><p>Fler rader lägger ni till i byggaren.</p></li>` : "";
  return html`${cards}${add}`;
}

/** Ett temas egen del får aldrig fälla sidan: vid fel används grundutförandet. */
function slot<T>(run: (() => T) | undefined, check: (value: unknown) => value is T): T | undefined {
  if (!run) return undefined;
  try {
    const value = run();
    return check(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function isFeature(value: unknown): value is QuickFeature {
  if (!value || typeof value !== "object") return false;
  const feature = value as Partial<QuickFeature>;
  return typeof feature.id === "string" && /^[a-z0-9-]{1,32}$/.test(feature.id)
    && (feature.placement === "after-offer" || feature.placement === "after-steps" || feature.placement === "after-about")
    && typeof feature.eyebrow === "string" && typeof feature.title === "string" && feature.title.trim().length > 0
    && isSafeHtml(feature.body);
}

function isFeatureList(value: unknown): value is readonly QuickFeature[] {
  return Array.isArray(value) && value.every(isFeature);
}

function renderFeature(feature: QuickFeature): string {
  return html`<section class="feature f-${feature.id}" aria-labelledby="feature-${feature.id}"><div class="wrap"><div class="section-head">${feature.eyebrow ? html`<p class="eyebrow">${feature.eyebrow}</p>` : ""}<h2 id="feature-${feature.id}">${feature.title}</h2></div><div class="feature-body">${feature.body}</div></div></section>`.value;
}

/** Sammanhanget som temats delar ritar från. */
export function quickRenderContext(site: ThemedQuickSite): ThemedRenderContext {
  const theme = QUICK_THEMES[site.template];
  const variant = variantFor(theme, site.variant);
  const brand = quickDisplayName(quickBrandName(site.companyName));
  // Samma stödrad på två kort ser ut som en mall; den visas bara första gången.
  const usedHints = new Set<string>();
  const offerings: QuickOffering[] = site.offerings.map((item) => {
    if (item.description) return { title: item.title, description: item.description };
    const hint = cardHint(theme, item.title);
    if (!hint || usedHints.has(hint)) return { title: item.title, description: "" };
    usedHints.add(hint);
    return { title: item.title, description: hint };
  });
  return {
    themeId: site.template,
    ...(variant && { variant: variant.id }),
    layout: (site.look % 3) as 0 | 1 | 2,
    palette: (Math.floor(site.look / 3) % 2) as 0 | 1,
    look: site.look,
    companyName: site.companyName,
    brand,
    mark: quickMonogram(brand),
    heading: site.heading,
    introduction: site.introduction,
    about: site.about,
    category: site.category,
    field: proseField(site.category),
    ...(site.place && { place: site.place }),
    ...(site.founded && { founded: site.founded }),
    ...(site.orgNumber && { orgNumber: site.orgNumber }),
    offerings,
    shortTitles: offerings.map((item) => item.title).filter((title) => title.length <= SHORT_TITLE),
  };
}

/** Temats egna sektioner och om stegen visas, som renderaren ritar dem. */
function themedParts(theme: QuickTheme, ctx: ThemedRenderContext) {
  const features = (slot(theme.slots?.features && (() => theme.slots!.features!(ctx)), isFeatureList) ?? [])
    .filter((feature, index, list) => list.findIndex((other) => other.id === feature.id) === index).slice(0, MAX_FEATURES);
  const hideSteps = slot(theme.slots?.hideSteps && (() => theme.slots!.hideSteps!(ctx)), (value): value is boolean => typeof value === "boolean") ?? false;
  return { features, hideSteps };
}

export type QuickDraftSection = {
  kind: "hero" | "offer" | "steps" | "feature" | "about" | "contact";
  heading: string;
  /** A theme's own section: its id and place, for the table section ↔ part (`draft-floor.ts`). */
  feature?: { id: string; placement: QuickFeature["placement"] };
};

/**
 * Utkastets sektioner i den ordning sidan visar dem, med rubrikerna som står
 * på sidan. Första bygget får dem som förlaga för ordningen och som golv för
 * startsidan (`campaign-first-build.ts`, `draft-floor.ts`); testet håller dem
 * ihop med renderaren.
 */
export function quickDraftSections(site: ThemedQuickSite): QuickDraftSection[] {
  const theme = QUICK_THEMES[site.template];
  const variant = variantFor(theme, site.variant);
  const ctx = quickRenderContext(site);
  const { features, hideSteps } = themedParts(theme, ctx);
  const placed = (placement: QuickFeature["placement"]): QuickDraftSection[] => features
    .filter((feature) => feature.placement === placement)
    .map((feature) => ({ kind: "feature", heading: feature.title, feature: { id: feature.id, placement } }));
  return [
    { kind: "hero", heading: site.heading.replace(/\s*\n+\s*/g, " ") },
    { kind: "offer", heading: theme.section },
    ...placed("after-offer"),
    ...(hideSteps ? [] : [{ kind: "steps" as const, heading: variant?.stepsHeading ?? theme.stepsHeading }]),
    ...placed("after-steps"),
    { kind: "about", heading: `Om ${ctx.brand}.` },
    ...placed("after-about"),
    { kind: "contact", heading: `Hör av er till ${ctx.brand}.` },
  ];
}

/** True when the theme draws its own picture in the hero, not the monogram and the offer list. */
export function quickDraftHasDrawnHero(site: ThemedQuickSite): boolean {
  return Boolean(QUICK_THEMES[site.template].slots?.heroArt);
}

// Samma regler som fotomallarna: inga skript, inga externa resurser, inga
// formulär eller kontaktlänkar. Markupen blir JSX i byggaren, så den använder
// bara klasser (inga style-attribut) och attribut som är giltiga i JSX.
export function renderThemedQuickSiteHtml(site: ThemedQuickSite): string {
  return renderThemedDocument(site, false);
}

/** A single decorative block in the interactive sketch, isolated from the editor's styles. */
export function renderThemedSketchArt(site: ThemedQuickSite): string {
  return renderThemedDocument(site, true);
}

function renderThemedDocument(site: ThemedQuickSite, artOnly: boolean): string {
  if (!isThemedQuickSite(site)) throw new Error("Ogiltigt webbplatsutkast.");
  const theme = QUICK_THEMES[site.template];
  const variant = variantFor(theme, site.variant);
  const ctx = quickRenderContext(site);
  const company = escapeHtml(site.companyName);
  const brand = escapeHtml(ctx.brand);
  const mark = escapeHtml(ctx.mark);
  // Ett ord som är längre än raden måste brytas mitt i. Rubrikerna med namnet
  // blir därför mindre när namnet har ett långt ord, så att det bryts mellan orden.
  const longName = hasLongWord(ctx.brand);
  const h2Named = longName ? ' class="named"' : "";
  const h1Named = longName && site.heading.includes(ctx.brand) ? h2Named : "";
  const lines = site.heading.trim().split(/\n+/).map(escapeHtml);
  const heading = lines.length === 1 ? lines[0] : `${lines.slice(0, -1).join("<br>")}<br><em>${lines.at(-1)}</em>`;
  const shownCategory = isNeutralCategory(site.template, site.category) ? undefined : site.category;
  const eyebrowText = [shownCategory, site.place].filter(Boolean).join(" · ");
  const eyebrow = eyebrowText ? `<p class="eyebrow">${escapeHtml(eyebrowText)}</p>` : "";

  const art = slot(theme.slots?.heroArt && (() => theme.slots!.heroArt!(ctx)), isSafeHtml) ?? defaultHeroArt(ctx);
  const cards = slot(theme.slots?.cards && (() => theme.slots!.cards!(ctx)), isSafeHtml) ?? defaultCards(ctx);
  const { features, hideSteps } = themedParts(theme, ctx);
  const placed = (placement: QuickFeature["placement"]) => features.filter((feature) => feature.placement === placement).map(renderFeature).join("\n");

  const steps = (variant?.steps ?? theme.steps).map((step) => `<li><h3>${escapeHtml(step.title)}</h3><p>${escapeHtml(step.description)}</p></li>`).join("");
  const stepsHeading = escapeHtml(variant?.stepsHeading ?? theme.stepsHeading);
  // Ett nyregistrerat år säger mest att företaget är nytt; det visas först efter två år.
  const showFounded = site.founded && Number(site.founded) <= new Date().getFullYear() - 2 ? site.founded : undefined;
  const facts = [["Bransch", shownCategory], ["Ort", site.place], ["Registrerat", showFounded]]
    .filter((fact): fact is [string, string] => Boolean(fact[1]))
    .map(([term, detail]) => `<div><dt>${term}</dt><dd>${escapeHtml(detail)}</dd></div>`).join("");
  const footnote = [shownCategory, site.place, site.orgNumber && `Org.nr ${site.orgNumber}`].filter(Boolean).join(" · ");
  const bodyClass = [
    "themed", `t-${site.template}`, `l${ctx.layout}`, `p${ctx.palette}`,
    theme.upper ? "upper" : "", longName ? "long-name" : "", variant ? `v-${variant.id}` : "",
  ].filter(Boolean).join(" ");
  const styles = themedSiteStyles({
    palette: theme.palettes[ctx.palette],
    display: theme.display.family, weight: quickDisplayWeight(theme), pattern: theme.pattern, css: theme.css,
  });
  if (artOnly) {
    return `<!doctype html><html lang="sv"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<style>${styles}
body{margin:0;overflow:hidden}body.themed .art{box-sizing:border-box;min-height:0;height:100vh;width:100%;margin:0;border-radius:0;padding:12px;overflow:hidden}
body.themed .art{transform-origin:top left;transform:scale(.75);width:133.34vw;height:133.34vh}
@media(max-width:225px){body.themed .art{transform:scale(.45);width:222.23vw;height:222.23vh}}
</style></head><body class="${bodyClass}"><div class="art">${art.value}</div></body></html>`;
  }
  const offerCount = Math.min(site.offerings.length, 12);
  return `<!doctype html>
<html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<meta name="description" content="${escapeHtml(site.introduction)}"><link rel="icon" href="data:,"><title>${company}${shownCategory ? ` – ${escapeHtml(shownCategory)}` : ""}</title><style>${styles}</style></head>
<body class="${bodyClass}" id="start"><a class="skip" href="#innehall">Till innehållet</a>
<header class="mast"><div class="wrap headrow"><span class="mono" aria-hidden="true">${mark}</span><a href="#start" class="wordmark">${brand}</a><nav aria-label="Huvudmeny"><a href="#utbud">${escapeHtml(theme.nav)}</a><a href="#om">Om oss</a><a href="#kontakt">Kontakt</a></nav></div></header>
<main id="innehall"><section class="hero" aria-labelledby="rubrik"><div class="wrap hero-grid">
<div class="hero-copy">${eyebrow}<h1 id="rubrik"${h1Named}>${heading}</h1>
<p class="intro">${escapeHtml(site.introduction)}</p><div class="actions"><a class="action" href="#utbud">${escapeHtml(theme.action)} <span aria-hidden="true">↓</span></a><a class="ghost" href="#kontakt">Kontakt</a></div></div>
<div class="art" aria-hidden="true">${art.value}</div>
</div></section>
<section class="offer wrap" id="utbud" aria-labelledby="utbud-rubrik"><div class="section-head"><p class="eyebrow">${escapeHtml(theme.nav)}</p><h2 id="utbud-rubrik">${escapeHtml(theme.section)}</h2></div><ol class="cards n${offerCount}">${cards.value}</ol></section>
${placed("after-offer")}${hideSteps ? "" : `<section class="steps" aria-labelledby="steg-rubrik"><div class="wrap"><p class="eyebrow">Så går det till</p><h2 id="steg-rubrik">${stepsHeading}</h2><ol>${steps}</ol></div></section>`}
${placed("after-steps")}<section class="about wrap" id="om" aria-labelledby="om-rubrik"><div><p class="eyebrow">Om oss</p><h2 id="om-rubrik"${h2Named}>Om ${brand}.</h2></div>
<div><p class="about-text">${escapeHtml(site.about)}</p><dl class="facts">${facts}</dl></div></section>
${placed("after-about")}<section class="contact" id="kontakt" aria-labelledby="kontakt-rubrik"><div class="wrap contact-box"><div><p class="eyebrow">Kontakt</p><h2 id="kontakt-rubrik"${h2Named}>Hör av er till ${brand}.</h2></div>
<p class="placeholder">Telefon, e-post och adress fyller ni i när ni fortsätter i byggaren.</p></div></section></main>
<footer><div class="wrap footrow"><div><p class="footbrand">${company}</p><p>${escapeHtml(footnote)}</p></div><a href="#start">Till toppen <span aria-hidden="true">↑</span></a></div></footer>
</body></html>`;
}
