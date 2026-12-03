/**
 * Client-safe browse catalog types, the featured shadcnblocks set and category
 * labels. No fetch, no cache, no API key. Browser modules must import from
 * here — not from `community-registry-index.ts` (server index + Bearer fetch).
 * Which registries exist and what they allow: `registry-descriptors.ts`.
 */

export const SHADCNBLOCKS_NAMESPACE = "@shadcnblocks";

export type CommunityIndexItem = {
  name: string;
  type: string;
  title: string;
  description: string;
  category: string;
};

export type CommunityIndexCategory = {
  id: string;
  label: string;
  count: number;
};

export type CommunityIndexQuery = {
  /** Browsable descriptor namespace (default `@shadcnblocks`). */
  namespace?: string;
  q?: string;
  category?: string;
  limit?: number;
  cursor?: string | null;
};

export type CommunityIndexPage = {
  namespace: string;
  total: number;
  categories: CommunityIndexCategory[];
  items: CommunityIndexItem[];
  nextCursor: string | null;
};

/** Known marketing-section prefixes → stable category ids (Swedish labels). */
const CATEGORY_LABELS: Record<string, string> = {
  about: "Om",
  blog: "Blogg",
  contact: "Kontakt",
  cta: "CTA",
  faq: "FAQ",
  feature: "Funktioner",
  footer: "Sidfot",
  gallery: "Galleri",
  hero: "Hero",
  login: "Inloggning",
  navbar: "Navbar",
  pricing: "Prissättning",
  signup: "Registrering",
  stats: "Statistik",
  team: "Team",
  testimonial: "Omdömen",
};

/**
 * Derive a gallery category from a shadcnblocks item name.
 * `hero1` → `hero`, `pricing12` → `pricing`, `mist-hero-section-1` → `mist`.
 */
export function categoryFromCommunityName(name: string): string {
  const trimmed = name.trim().toLowerCase();
  if (!trimmed) return "other";
  const letterPrefix = trimmed.match(/^([a-z]+)/)?.[1];
  if (letterPrefix && CATEGORY_LABELS[letterPrefix]) return letterPrefix;
  const hyphenPrefix = trimmed.split("-")[0];
  if (hyphenPrefix && CATEGORY_LABELS[hyphenPrefix]) return hyphenPrefix;
  return letterPrefix || hyphenPrefix || "other";
}

export function categoryLabelSv(categoryId: string): string {
  return CATEGORY_LABELS[categoryId] ?? categoryId;
}
