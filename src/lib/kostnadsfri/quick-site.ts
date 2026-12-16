import images from "./quick-site-images.json";
import { quickSiteStyles } from "./quick-site-styles";
import {
  escapeHtml,
  isThemedQuickSite,
  prepareThemedQuickSite,
  renderThemedQuickSiteHtml,
  type ThemedProfile,
  type ThemedQuickSite,
} from "./quick-site-themed";

type SiteTemplate = "cafe" | "barber" | "wilderness";
type Offering = { title: string; description: string };

/** En av de tre fotomallarna. Kräver styrkt undertyp och styrkta tjänster. */
export type PhotoQuickSite = {
  version: 1;
  template: SiteTemplate;
  companyName: string;
  heading: string;
  introduction: string;
  offerings: Offering[];
  isDemo: boolean;
};

export type QuickSite = PhotoQuickSite | ThemedQuickSite;

type Profile = ThemedProfile;

const pilotFacts = {
  cafe: { name: "A&M Café AB", facts: "Kaffe, bakverk, lättare måltider och drycker." },
  barber: { name: "Melvins Barbershop AB", facts: "Barbering och herrfrisering, klippning, styling, skäggvård och rakning." },
  wilderness: { name: "Jakobs Vildmarkshotell", facts: "Fiktivt boende i svensk vildmark." },
} as const;

const offeringText = {
  coffee: { title: "Kaffe", description: "För morgonens första kopp eller pausen mitt på dagen." },
  pastry: { title: "Bakverk", description: "Något sött till kaffet eller en fika för sig." },
  food: { title: "Lättare måltider", description: "För den som vill ha något mer än en fika." },
  drinks: { title: "Drycker", description: "Något att dricka till måltiden eller bakverket." },
  haircut: { title: "Herrklippning", description: "Längd, form och linjer efter dina önskemål." },
  styling: { title: "Styling", description: "Forma frisyren och ge den ett färdigt uttryck." },
  beard: { title: "Skäggvård", description: "Form och konturer som passar skägget." },
  shave: { title: "Rakning", description: "För ett renrakat resultat och tydliga linjer." },
} satisfies Record<string, Offering>;

// The three original v1s supply the editorial layout, palette and image choices.
// Björk & Bord and Äng & Vik supply the coffee and forest photographs. The salon
// interior comes from Lilla Ro. Other images are illustrative stock, not premises.
// Source image IDs (images.unsplash.com/photo-…):
// cafe 1442512595331-e89e73853f31, pastry 1555507036-ab1f4038808a,
// barber 1503951914875-452162b0f3f1, salon 1600948836101-f9ffda59d250,
// forest 1441974231531-c6227db76b6e, cabin 1499696010180-025ef6e1a8f9.
const themes = {
  cafe: {
    category: "Kafé", nav: "På menyn", section: "För fikat och den lilla hungern.",
    hero: "cafe", heroAlt: "Kaffe bryggs för hand genom ett filter.",
    detail: "pastry", detailAlt: "Genrebild av ett gyllene bakverk.",
  },
  barber: {
    category: "Barbering & herrfrisering", nav: "Tjänster", section: "Hantverket i stolen.",
    hero: "barber", heroAlt: "En barberare arbetar med en kunds skägg.",
    detail: "salon", detailAlt: "Genrebild av barberarstolar och speglar i en salong.",
  },
  wilderness: {
    category: "Vildmarkshotell", nav: "Vistelsen", section: "Livet mellan träden.",
    hero: "forest", heroAlt: "Solljus faller över en stig genom skogen.",
    detail: "cabin", detailAlt: "En liten trästuga och en hängmatta i skogen, en bild av hotellkonceptet.",
  },
} as const;

/** The heading over a photo template's offer, as its draft shows it (`draft-floor.ts`). */
export function photoOfferHeading(template: string): string | undefined {
  return Object.hasOwn(themes, template) ? themes[template as keyof typeof themes].section : undefined;
}

function normalized(text: string) {
  return text.toLocaleLowerCase("sv-SE").normalize("NFKD").replace(/\p{M}/gu, "").trim();
}

function chooseTemplate(text: string): SiteTemplate | null {
  const matches: SiteTemplate[] = [];
  if (/\b(?:[ck]afe(?:et|er|verksamhet|rorelse|servering)?|konditori(?:et|verksamhet)?|kaffebar(?:en)?)\b/.test(text)) matches.push("cafe");
  if (/\b(?:barber(?:are|ing|arsalong|shop)?|herrfris(?:or|ering)|herrklippning)\b/.test(text)) matches.push("barber");
  if (/\b(?:vildmarkshotell|naturhotell|skogshotell)(?:et)?\b/.test(text) ||
      (/\bvildmark/.test(text) && /\b(?:hotell|boende|overnattning)/.test(text))) matches.push("wilderness");
  return matches.length === 1 ? matches[0] : null;
}

// A mixed industry label describes a segment. Only these single-purpose labels
// may identify a subtype without an independent signal in the name or business.
const preciseIndustry = /^(?:[ck]afe|konditori|kaffebar|barberare|barbershop|herrfrisering|vildmarkshotell|naturhotell|skogshotell)$/;
const compatibleIndustry = {
  cafe: /[ck]afe|konditori|kaffebar|restaurang|mat\b|dryck/,
  barber: /barber|frisor|frisering|skonhet|harvard/,
  wilderness: /hotell|boende|overnattning|logi|turism|vildmark|besoksnaring/,
};

const supplierRole = /\b(?:grossist\w*|partihandel\w*|aterforsalj\w*|leverantor\w*|leverer\w*|utrustning\w*|forser|tillverk\w*)\b/;

function descriptionSupports(template: SiteTemplate, description: string): boolean {
  if (/\b(?:inte|ej|utan|ingen|inga|inget)\b/.test(description)) return false;
  if (/\b(?:till|for)\s+(?:[ck]afeer|konditorier|barberare|frisorer|salonger|hotell|vildmarkshotell|skogshotell|naturhotell)\b/.test(description)) return false;
  // En krog, pub eller bar som också har café är en restaurang: branschtemat mat
  // visar hela verksamheten, fotomallen bara kaffe och bakverk.
  // «pub- och barverksamhet» räknas, men inte «kaffebar-» eller «mjölkbar-».
  if (template === "cafe" && /\b(?:bar|baren|pub|puben|vinbar|cocktailbar|krog|krogen)\b|restaurang|(?<![a-z])(?:pub|bar)(?:-|verksamhet|rorelse)/.test(description)) return false;
  if (chooseTemplate(description) === template) return true;
  if (template === "cafe") {
    return !/\b(?:bar|pub|vinbar|cocktailbar|restaurang)\b/.test(description) && /\b(?:kaffe|bakverk|bakelser)\b/.test(description);
  }
  if (template === "barber") {
    return !/tatuering|tatuerare|tatueringsstudio|nagelsalong/.test(description) && /\b(?:skaggvard|rakning|herrklippning)\b/.test(description);
  }
  return false;
}

function confirmedOfferings(template: SiteTemplate, signals: string, isDemo: boolean): Offering[] {
  if (template === "wilderness") {
    return isDemo ? [
      { title: "Skogsstugorna", description: "Små trästugor med plats för långa kvällar och en bok vid fönstret." },
      { title: "Stigarna", description: "I hotellkonceptet börjar promenaden vid dörren och slingrar sig mellan tallarna." },
      { title: "Kvällen", description: "När mörkret kommer får skogen och den öppna himlen ta plats." },
    ] : [{ title: "Boende", description: "En vistelse med vildmarken som utgångspunkt." }];
  }
  if (template === "cafe") {
    const items = [];
    if (/\bkaffe/.test(signals)) items.push(offeringText.coffee);
    if (/bakverk|konditori|bakelse/.test(signals)) items.push(offeringText.pastry);
    if (/lattare (?:mat|maltid)|lattlunch/.test(signals)) items.push(offeringText.food);
    if (/dryck/.test(signals)) items.push(offeringText.drinks);
    return items;
  }
  const items = [];
  if (/klipp|herrfris/.test(signals)) items.push(offeringText.haircut);
  if (/styling|harstyling/.test(signals)) items.push(offeringText.styling);
  if (/skagg/.test(signals)) items.push(offeringText.beard);
  if (/rakning/.test(signals)) items.push(offeringText.shave);
  return items;
}

/**
 * Ett nytt förslag för mejlet och för koden: fotomallen när undertypen är
 * styrkt, annars branschtemat. Utan igenkänd bransch («Övrigt», saknad eller
 * okänd etikett) blir det det neutrala temat «original», så varje företag får
 * en grundsida (beslut D7, 2026-12-07). `null` bara för lagerbolag och
 * namn som inte går att visa.
 */
export function prepareQuickSite(profile: Profile): QuickSite | null {
  return preparePhotoQuickSite(profile) ?? prepareThemedQuickSite(profile);
}

/**
 * Förslaget efter koden i den klassiska inbjudan (länk och kod). Den vägen är
 * kampanjens mätbas och ändras inte av D7: utan igenkänd bransch eller styrkt
 * fotomall får företaget guiden, som före 2026-12-07.
 */
export function prepareRecognizedQuickSite(profile: Profile): QuickSite | null {
  const site = prepareQuickSite(profile);
  return site?.template === "original" ? null : site;
}

export function preparePhotoQuickSite(profile: Profile): PhotoQuickSite | null {
  const companyName = profile.companyName.trim();
  if (!companyName || companyName.length > 200) return null;
  const companyKey = normalized(companyName);
  const industry = normalized(profile.industry ?? "");
  const description = normalized(profile.businessDescription ?? "");
  if ([companyKey, industry, description].some((field) => supplierRole.test(field))) return null;
  const narrowIndustry = preciseIndustry.test(industry) ? industry : "";
  const template = chooseTemplate([companyKey, description, narrowIndustry].join(" "));
  if (!template) return null;
  // Pub, krog och restaurang i namnet är aldrig bara ett kafé. «Bar» i namnet
  // («Espresso Bar») avgörs av verksamhetstexten när den finns.
  if (template === "cafe" && /\b(?:pub|puben|krog|krogen)\b|restaurang/.test(companyKey)) return null;
  if (template === "cafe" && !description && /\b(?:bar|baren)\b/.test(companyKey)) return null;
  if (industry && industry !== "ovrigt" && !compatibleIndustry[template].test(industry)) return null;
  if (description && !descriptionSupports(template, description)) return null;

  const isPilot = companyKey === normalized(pilotFacts[template].name);
  const isDemo = template === "wilderness" && isPilot;
  if (isDemo && description && !/\b(?:fiktiv|demo)/.test(description)) return null;
  const signals = description || (isPilot ? normalized(pilotFacts[template].facts) : narrowIndustry);
  const offerings = confirmedOfferings(template, signals, isDemo);
  if (!offerings.length) return null;

  const site = { version: 1 as const, template, companyName, offerings: offerings.map((item) => ({ ...item })), isDemo };
  // Fixed hero text names all four services. A narrower supplied description
  // takes precedence over the name-based defaults, including in the introduction.
  const fullPilotOffer = isPilot && offerings.length === 4;
  if (template === "cafe") {
    return {
      ...site,
      heading: fullPilotOffer ? "En kopp kaffe.\nEn stund för dig." : "Välkommen\ntill kaféet.",
      introduction: fullPilotOffer ? "På A&M Café finns kaffe och bakverk för fikastunden, drycker och lättare måltider när hungern tar vid." : `Upptäck utbudet hos ${companyName}.`,
    };
  }
  if (template === "barber") {
    return {
      ...site,
      heading: fullPilotOffer ? "Klippning, skägg\n& rakning." : "Välkommen\ntill barberaren.",
      introduction: fullPilotOffer ? "Hos Melvins Barbershop står herrfrisering och barbering i centrum, från klippning och styling till skäggvård och rakning." : `Läs om tjänsterna hos ${companyName}.`,
    };
  }
  return {
    ...site,
    heading: isDemo ? "En natt i\nvildmarken." : "Bo nära\nvildmarken.",
    introduction: isDemo ? "Tänk dig en liten stuga mellan träden. På Jakobs Vildmarkshotell börjar dagen i den svenska skogen och kvällen får ta sin tid." : `Upptäck boendet hos ${companyName}.`,
  };
}

function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

export function isQuickSite(value: unknown): value is QuickSite {
  return isPhotoQuickSite(value) || isThemedQuickSite(value);
}

function isPhotoQuickSite(value: unknown): value is PhotoQuickSite {
  if (!value || typeof value !== "object") return false;
  const site = value as Partial<PhotoQuickSite>;
  return site.version === 1 && (site.template === "cafe" || site.template === "barber" || site.template === "wilderness")
    && isText(site.companyName, 200) && isText(site.heading, 500) && isText(site.introduction, 2000)
    && typeof site.isDemo === "boolean" && Array.isArray(site.offerings) && site.offerings.length > 0
    && site.offerings.length <= 12 && site.offerings.every((item: unknown) => {
      if (!item || typeof item !== "object") return false;
      const offering = item as Partial<Offering>;
      return isText(offering.title, 120) && isText(offering.description, 500);
    });
}

/**
 * The photo draft's only line about its photographs: they are genre pictures,
 * not the company's premises. No photographer is named. The first build
 * carries the same line with the same photos (`campaign-first-build.ts`).
 */
export const QUICK_PHOTO_NOTE = "Fotografierna är genrebilder.";

/** The draft's line about its photographs; `null` for a draft without one (themed or demo). */
export function quickSitePhotoNote(site: QuickSite): string | null {
  return isPhotoQuickSite(site) && !site.isDemo ? QUICK_PHOTO_NOTE : null;
}

function photoSrc(name: keyof typeof images) {
  return `data:image/webp;base64,${images[name]}`;
}

/** Keep the invitation's visual preview on the same local files as the first build. */
export function quickSketchPhotos(site: QuickSite) {
  if (!isPhotoQuickSite(site)) return undefined;
  const theme = themes[site.template];
  return {
    hero: { src: photoSrc(theme.hero), alt: theme.heroAlt },
    detail: { src: photoSrc(theme.detail), alt: theme.detailAlt },
    note: quickSitePhotoNote(site),
  };
}

function imageTag(name: keyof typeof images, alt: string, className: string): string {
  return `<img class="${className}" src="${photoSrc(name)}" alt="${escapeHtml(alt)}">`;
}

// This output also runs directly from file://. Avoid scripts, external resources
// and simulated contact/booking flows in the portable version.
export function renderQuickSiteHtml(site: QuickSite): string {
  if (isThemedQuickSite(site)) return renderThemedQuickSiteHtml(site);
  if (!isPhotoQuickSite(site)) throw new Error("Ogiltigt webbplatsutkast.");
  const theme = themes[site.template];
  const company = escapeHtml(site.companyName);
  const brand = escapeHtml(site.companyName.replace(/\s+AB$/iu, ""));
  const lines = site.heading.trim().split(/\n+/).map(escapeHtml);
  const heading = lines.length === 1 ? lines[0] : `${lines.slice(0, -1).join("<br>")}<br><em>${lines.at(-1)}</em>`;
  const offerings = site.offerings.map((item) => `<li><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.description)}</p></li>`).join("");
  const demo = site.isDemo ? '<span class="demo">Demobolag</span>' : "";
  const footerText = site.isDemo ? "Fiktivt hotellkoncept i svensk vildmark." : `${theme.category} · ${QUICK_PHOTO_NOTE}`;
  return `<!doctype html>
<html lang="sv"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<meta name="description" content="${escapeHtml(site.introduction)}"><link rel="icon" href="data:,"><title>${company} – ${theme.category}</title><style>${quickSiteStyles}</style></head>
<body class="${site.template}" id="start"><a class="skip" href="#innehall">Till innehållet</a>
<header class="mast"><div class="wrap headrow"><a href="#start" class="wordmark">${brand}</a>${demo}<nav aria-label="Huvudmeny"><a href="#utbud">${theme.nav}</a><a href="#foretaget">Om företaget</a></nav></div></header>
<main id="innehall"><section class="hero" aria-labelledby="rubrik"><div class="hero-frame">
<div class="hero-media">${imageTag(theme.hero, theme.heroAlt, "photo")}</div>
<div class="hero-copy"><p class="eyebrow">${theme.category}</p><h1 id="rubrik">${heading}</h1>
<p class="intro">${escapeHtml(site.introduction)}</p><a class="action" href="#utbud">${site.template === "cafe" ? "Se vårt utbud" : site.template === "barber" ? "Se våra tjänster" : "Upptäck vistelsen"} <span aria-hidden="true">↓</span></a></div>
</div></section><section class="offer wrap" id="utbud" aria-labelledby="utbud-rubrik"><div class="offer-photo">${imageTag(theme.detail, theme.detailAlt, "photo")}</div>
<div class="offer-copy"><p class="eyebrow">${theme.nav}</p><h2 id="utbud-rubrik">${theme.section}</h2><ul>${offerings}</ul></div></section></main>
<footer id="foretaget"><div class="wrap footrow"><div><p class="footbrand">${company}</p><p>${footerText}</p></div><a href="#start">Till toppen <span aria-hidden="true">↑</span></a></div></footer>
</body></html>`;
}
