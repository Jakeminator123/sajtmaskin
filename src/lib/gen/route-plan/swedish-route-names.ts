/**
 * Vanliga engelska sidnamn från ruttplanen, på svenska för kunden (V-12,
 * 2026-11-11): i byggsammanfattningen och i sidförslagen (ägarbeslut
 * 2026-12-10). Bara exakta träffar; ett eget namn står kvar som det är.
 */
const SWEDISH_ROUTE_NAMES: Record<string, string> = {
  home: "Startsida",
  "home page": "Startsida",
  homepage: "Startsida",
  about: "Om oss",
  "about us": "Om oss",
  pricing: "Priser",
  prices: "Priser",
  contact: "Kontakt",
  "contact us": "Kontakt",
  menu: "Meny",
  services: "Tjänster",
  blog: "Blogg",
  news: "Nyheter",
  gallery: "Galleri",
  faq: "Vanliga frågor",
  careers: "Jobb",
  jobs: "Jobb",
  products: "Produkter",
  shop: "Butik",
  store: "Butik",
  projects: "Projekt",
  work: "Projekt",
  team: "Team",
  testimonials: "Omdömen",
  reviews: "Omdömen",
  booking: "Bokning",
  support: "Kundservice",
  docs: "Guider",
  categories: "Kategorier",
  "opening hours": "Öppettider",
  hours: "Öppettider",
  location: "Hitta hit",
  features: "Funktioner",
  privacy: "Integritet",
  terms: "Villkor",
};

export function swedishRouteName(name: string): string {
  return SWEDISH_ROUTE_NAMES[name.trim().toLowerCase()] ?? name;
}
