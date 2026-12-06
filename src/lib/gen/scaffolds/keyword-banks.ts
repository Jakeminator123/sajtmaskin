/**
 * Keyword banks for deterministic scaffold selection heuristics.
 *
 * Extracted from `src/lib/gen/scaffolds/matcher.ts` 2026-04-21. Each bank
 * is a readonly list of lowercased keyword tokens (Swedish + English) that
 * `countKeywordMatches` scans prompts for. The matcher module owns the
 * scoring logic; this module is data-only.
 */

import {
  SCAFFOLD_ECOMMERCE_DOMAIN_KEYWORDS,
  STRONG_ECOMMERCE_INTENT,
} from "@/lib/builder/domain-keywords";

/**
 * The legacy content-marketing scaffold was merged into `landing-page`
 * 2026-04-23 (OMTAG fas 2·B / M1). Its former keyword bank
 * (`CONTENT_KEYWORDS`) is folded into this list: content, innehåll, gallery,
 * galleri, showcase, work, projekt, projects, stories, feature, solution,
 * tjänst were unique to that bank and are now shared. See
 * `docs/architecture/glossary.md` for the migration note.
 */
export const LANDING_KEYWORDS = [
  "landing",
  "marketing",
  "campaign",
  "company",
  "business",
  "services",
  "service",
  "consulting",
  "consultant",
  "studio",
  "agency",
  "corporate",
  "startup",
  "brand",
  "homepage",
  "home page",
  "hemsida",
  "webbplats",
  "sajt",
  "företag",
  "byrå",
  "tjänster",
  "kampanj",
  "content",
  "innehåll",
  "gallery",
  "galleri",
  "showcase",
  "work",
  "projekt",
  "projects",
  "stories",
  "feature",
  "solution",
  "tjänst",
];

export const SAAS_KEYWORDS = [
  "saas",
  "software",
  "platform",
  "subscription",
  "pricing",
  "billing",
  "product-led",
  "product led",
  "b2b",
  "workspace",
  "dashboard preview",
  "free trial",
  "mjukvara",
  "plattform",
  "abonnemang",
  "pris",
  "testperiod",
];

export const PORTFOLIO_KEYWORDS = [
  "portfolio",
  "designer",
  "developer",
  "photographer",
  "photo studio",
  "creator",
  "personal brand",
  "resume",
  "cv",
  "selected work",
  "case study",
  "case studies",
  "founder profile",
  "artist",
  "stylist",
  "copywriter",
  "consultant profile",
  "illustrator",
  "videographer",
  "portfolio site",
  "fotograf",
  "fotostudio",
  "kreatör",
  "personligt varumärke",
  "case",
];

export const PORTFOLIO_MEDIA_KEYWORDS = [
  "photo",
  "photos",
  "image",
  "images",
  "foto",
  "foton",
  "bild",
  "bilder",
  "fotografi",
  "fotografier",
  "photography",
];

export const PORTFOLIO_GALLERY_KEYWORDS = [
  "gallery",
  "galleri",
  "utställning",
  "exhibition",
];

export const PORTFOLIO_ART_DIRECTION_KEYWORDS = [
  "editorial",
  "visuell",
  "visual",
  "estetisk",
  "harmonisk",
  "poetisk",
  "curated",
  "kurerad",
];

export const BLOG_KEYWORDS = [
  "blog",
  "blogg",
  "article",
  "artikel",
  "post",
  "inlägg",
  "writer",
  "författare",
  "newsletter",
  "magazine",
  "magasin",
  // Publication nouns and plurals: the matcher is whole-word, so
  // "nyhetsmagasin" and "artiklar" never reached "magasin"/"artikel".
  "nyhetsmagasin",
  "nyhetssajt",
  "nättidning",
  "webbtidning",
  "tidning",
  "tidskrift",
  "newspaper",
  "articles",
  "artiklar",
  "editorial",
  "redaktion",
  "content",
  "innehåll",
  "reading",
  "läsa",
];

export const DASHBOARD_KEYWORDS = [
  "dashboard",
  "instrumentpanel",
  "analytics",
  "analys",
  "stats",
  "statistik",
  "metrics",
  "mätvärden",
  "overview",
  "översikt",
  "reports",
  "rapport",
  "rapporter",
  "chart",
  "diagram",
  "table",
  "tabell",
  "kontrollpanel",
  "nyckeltal",
  "graf",
  "grafer",
  "sammanställning",
];

export const APP_KEYWORDS = [
  "admin",
  "crm",
  "panel",
  "settings",
  "inställningar",
  "users",
  "användare",
  "sidebar",
  "sidopanel",
  "tool",
  "verktyg",
  "management",
  "monitor",
  "application",
  "app",
  "workspace",
  "portal",
  "backoffice",
  "administrera",
  "hantera",
  "kontoinställningar",
  "kontohantering",
  "systemvy",
  "översiktsvy",
];

export const AUTH_KEYWORDS = [
  "auth",
  "login",
  "inloggning",
  "logga in",
  "signup",
  "sign up",
  "registrera",
  "registrering",
  "register",
  "password",
  "lösenord",
  "forgot password",
  "glömt lösenord",
  "reset password",
  "återställ",
  "autentisering",
  "konto",
  "skapa konto",
  "verifiera",
  "verifiering",
  "tvåfaktor",
];

export const ECOMMERCE_KEYWORDS = [
  ...new Set([
    ...STRONG_ECOMMERCE_INTENT,
    ...SCAFFOLD_ECOMMERCE_DOMAIN_KEYWORDS,
    "butik",
    "produkt",
    "produkter",
    "betalning",
    "order",
    "beställning",
    "inventory",
    "lager",
    "catalog",
    "katalog",
  ]),
];
