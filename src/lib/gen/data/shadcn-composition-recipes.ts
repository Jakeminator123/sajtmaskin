import { contentTokens, scoreText, SMALL_BUSINESS_SECTION_TERMS } from "@/lib/shadcn/registry-search";
import { escapeRegexLiteral } from "@/lib/utils/unicode-word-boundary";
import { isTermFullyNegated } from "@/lib/builder/prompt-negation";
import type { DesignComposition } from "@/lib/builder/design-plan";
import type { ShadcnUiRecipe } from "./shadcn-ui-recipes";
import { buildRecipeSearchIntents, hashSeed } from "./shadcn-recipe-search";
import type { InferredCapabilities } from "../capability-inference";
import type { PlannedRoute } from "../route-plan";
import { filterRecipesForCustomerExclusions } from "../orchestrate/customer-intent";

type SectionNeed = NonNullable<DesignComposition["sectionNeeds"]>[number] & {
  /**
   * Section group taken from the brief's typed page section. Set only when the
   * need's own words name no group: "Kontakta Lasse" says contact to a reader
   * but matches no whole-word term, and such a need used to rank nothing.
   */
  role?: string;
};

/** The brief's page sections, as far as recipe needs read them. */
export type BriefPageSections = ReadonlyArray<{
  path?: string | null;
  sections?: ReadonlyArray<{ type?: string | null; heading?: string | null }> | null;
}>;

/** Brief section types that name a recipe group. `custom`, `footer` and `social-proof` name none. */
const BRIEF_SECTION_GROUPS: Readonly<Record<string, string>> = {
  hero: "hero", features: "features", benefits: "features", testimonials: "testimonials",
  pricing: "pricing", faq: "faq", gallery: "gallery", about: "about", contact: "contact", cta: "cta",
};

export type RecipeMaterial = {
  kind?: NonNullable<SectionNeed["material"]>;
  media?: "none" | "slot" | "image" | "portrait" | "landscape" | "square";
  textSpace?: "short" | "long";
  density?: "airy" | "compact";
  mobile?: "single-column" | "stack" | "horizontal-scroll";
  previewUrl?: string;
};

export type CompositionRecipeItem = Pick<ShadcnUiRecipe,
  "name" | "title" | "description" | "source" | "itemType" | "dependencies" | "registryDependencies"
> & {
  groups?: readonly string[];
  toolkit?: boolean;
  material?: RecipeMaterial;
};

export type RecipeSectionRequest = {
  sectionNeeds: readonly SectionNeed[];
  hasImages: boolean;
  excluded: ReadonlySet<string>;
};

export type RecipeSelection = RecipeMaterial & {
  section: string;
  route?: string | null;
  hasImages: boolean;
  avoidImages: boolean;
  toolkit?: boolean;
};

const SECTION_TERMS: Record<string, readonly string[]> = {
  hero: ["hero", "opening", "intro", "inledning", "öppning", "introduktion"],
  gallery: ["gallery", "galleri", "portfolio", "photo grid", "image grid", "project index", "projektindex", "bildindex", "projektbilder"],
  pricing: ["pricing", "prislista", "priser", "prissättning", "plans", "paket"],
  testimonials: [
    "testimonial", "testimonials", "reviews", "customer reviews", "recension", "recensioner", "recensionerna",
    "kundrecensioner", "omdöme", "omdömen", "kundomdömen", "kundröster",
  ],
  faq: ["faq", "questions", "frågor"],
  stats: ["stats", "metrics", "siffror", "nyckeltal", "statistik"],
  features: ["features", "services", "tjänster", "tjänsterna", "funktioner"],
  dashboard: ["dashboard", "kontrollpanel", "workspace", "arbetsyta", "overview", "översikt"],
  sidebar: ["sidebar", "sidomeny", "sidopanel"],
  chart: ["chart", "diagram", "graf"],
  login: ["login", "sign-up", "signup", "inloggning", "registrering"],
  calendar: ["calendar", "date picker", "kalender", "datumväljare"],
  form: ["contact form", "kontaktformulär", "validated form", "offertformulär", "offertförfrågan", "quote form", "request a quote"],
  carousel: ["carousel", "karusell", "bildspel"],
  "data table": ["data table", "tabell", "data grid", "record list"],
  // A contact block is the layout that carries address, map and opening hours.
  contact: [
    "contact", "kontakt", "hitta hit", "hitta till oss", "öppettider", "öppettiderna",
    "opening hours", "find us", "karta", "kartan", "map", "vägbeskrivning",
    "serviceområde", "serviceområden", "service area", "jourtelefon", "journummer",
    "kontakta oss", "kontaktuppgifter", "kontaktkort", "contact details", "contact card",
  ],
  cta: ["cta", "primary action", "huvudåtgärd", "call to action"],
  menu: ["restaurant menu", "matmeny", "restaurangmeny", "meny med rätter", "dishes"],
  team: ["team", "medarbetare"],
  about: ["about us", "om oss"],
  content: ["content section", "innehållssektion"],
  "logo-cloud": ["logo cloud", "logo-cloud", "logos", "logotyper", "kundlogotyper", "kundloggor", "partnerlogotyper", "trusted by"],
  // After the original groups on purpose: needs derived from a prompt keep
  // the first four matches in this order.
  ...SMALL_BUSINESS_SECTION_TERMS,
};

const MATERIAL_TERMS = /^(?:image|images|bild|photo|photography|portrait|landscape|wide|square|mobile|mobil|section|sektion|long|short|compact|airy|layout|column|kolumn|stack|single|centered|left|right)$/u;

function materialFromDescription(item: CompositionRecipeItem): RecipeMaterial {
  const text = [item.title, item.description].filter(Boolean).join(" ");
  const media =
    /\b(?:text-only|without (?:photos|images)|image-free|no (?:photos|images))\b/iu.test(text) ? "none" :
    /\b(?:portrait|(?:tall|vertical) (?:photo\w*|imag\w*))\b/iu.test(text) ? "portrait" :
    /\b(?:aspect-video|landscape|wide (?:media|photo\w*|imag\w*))\b/iu.test(text) ? "landscape" :
    /\bsquare (?:photo\w*|imag\w*|media)\b/iu.test(text) ? "square" :
    /\b(?:image|images|imagery|photo|photos|photography|avatars?|screenshots?)\b/iu.test(text) ? "image" : undefined;
  const textSpace =
    /\b(?:long (?:headlines?|titles?|copy)|long-form|generous (?:text|copy))\b/iu.test(text) ? "long" :
    /\bshort (?:headlines?|titles?|copy)\b/iu.test(text) ? "short" : undefined;
  const density =
    /\b(?:compact|dense|condensed)\b/iu.test(text) ? "compact" :
    /\b(?:spacious|airy|generous whitespace)\b/iu.test(text) ? "airy" : undefined;
  const mobile =
    /\b(?:single.column|en kolumn)(?: layout)? (?:on|på) mobil/iu.test(text) ? "single-column" :
    /\b(?:stack(?:ed|s)? on (?:mobile|small screens)|stacked on phones)\b/iu.test(text) ? "stack" :
    /\b(?:horizontal(?:ly)? (?:scrol\w*|carousel)|free.scrolling carousel)\b/iu.test(text) ? "horizontal-scroll" : undefined;
  const kind =
    /\b(?:audio player|audio clips?|waveform|sound clips?)\b/iu.test(text) ? "audio" :
    /\b(?:video player|video clips?|video comparison)\b/iu.test(text) ? "video" :
    /\b(?:diagram|schematic|flowchart)\b/iu.test(text) ? "diagram" :
    /\b(?:charts?|data tables?|datasets?|metrics)\b/iu.test(text) ? "data" :
    /\b(?:photos?|photography)\b/iu.test(text) ? "photo" :
    media === "none" && textSpace ? "type" : undefined;
  return { kind, media, textSpace, density, mobile, ...item.material };
}

const capabilityAliases: Record<string, RegExp> = {
  booking: /(?<!\p{L})(?:booking|reservation|appointment|bokning|boka)\p{L}*/iu,
  // Any form or request block: a customer who wants calls and email instead of
  // a contact form is not served by a booking or quote request either.
  "contact-form": /(?<!\p{L})(?:(?:contact|quote|booking|inquiry|enquiry)[ -]requests?|forms?(?!\p{L})|\p{L}*formulär\p{L}*|\p{L}*förfrågan|\p{L}*förfrågningar)/iu,
  "newsletter-subscribe": /(?<!\p{L})(?:newsletter|nyhetsbrev|subscribe)\p{L}*/iu,
  "testimonials-section": /(?<!\p{L})(?:testimonial|review|ratings?|star score|recension|omdöme)\p{L}*/iu,
  "gallery-lightbox": /(?<!\p{L})(?:gallery|galleri|lightbox)\p{L}*/iu,
  ecommerce: /(?<!\p{L})(?:ecommerce|e-commerce|cart|checkout|storefront|kundvagn|varukorg)\p{L}*/iu,
  "video-embed": /(?<!\p{L})(?:video player|video embed|videospelare)\p{L}*/iu,
  motion: /(?<!\p{L})(?:auto.scroll|autoplay|animation|parallax)\p{L}*/iu,
};

export function descriptionRespectsRecipeExclusions(
  text: string, exclusions: ReadonlySet<string>,
): boolean {
  return [...exclusions].every((capability) => !capabilityAliases[capability]?.test(text));
}

const SECTION_PATTERNS = Object.entries(SECTION_TERMS).map(([group, terms]) => [
  group,
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${terms.map(escapeRegexLiteral).join("|")})(?![\\p{L}\\p{N}])`, "iu"),
] as const);

// These roles describe visitor interactions, independent of subject or
// implementation. Keep the matches specific enough to abstain on vague copy.
const TASK_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ["filter-control", /(?<!\p{L})(?:statusfilter\p{L}*|(?:status|category) filters?|filter(?:ing)? (?:by|across) (?:status|category)|filtrer\p{L}* (?:på|efter) (?:status|kategori)|filtr(?:ar|er|os?) por (?:estado|categoría))(?!\p{L})/iu],
  ["data table", /(?<!\p{L})(?:postlist\p{L}*|lista (?:med|över) (?:poster|resultat)|(?:sortable|filterable) (?:records?|lists?|rows?)|lista de registros)(?!\p{L})/iu],
  ["carousel", /(?<!\p{L})(?:(?:\p{L}*bildsväljar\p{L}*|bildbläddr\p{L}*)|bläddra (?:mellan|bland|igenom) (?:\p{L}+ )?(?:bilder|fotografier)|(?:previous and next|next and previous) (?:slides?|images?|photos?)|(?:image|photo|slide) (?:picker|carousel|slideshow)|carrusel de (?:fotos|imágenes))(?!\p{L})/iu],
  ["tabpanel", /(?<!\p{L})(?:tabs|tab panels?|flikar|flikpanel\p{L}*|pestañas)(?!\p{L})/iu],
  ["disclosure", /(?<!\p{L})(?:accordion|expandable|fäll ut|utfällbar\p{L}*|desplegable\p{L}*)(?!\p{L})/iu],
  ["range-control", /(?<!\p{L})(?:range sliders?|(?:adjustable|adjust) (?:the )?volume|volume (?:slider|control)|volymreglage|intervallreglage|control de volumen)(?!\p{L})/iu],
  ["page-navigation", /(?<!\p{L})(?:pagination|paginering|sidnumrering|paginación)(?!\p{L})/iu],
  ["dialog", /(?<!\p{L})(?:modal\p{L}*|popup|pop-up|dialog|dialogruta|betalningsmodal)(?!\p{L})/iu],
];

function matchRoles(text: string, patterns: ReadonlyArray<readonly [string, RegExp]>): string[] {
  return patterns.flatMap(([role, pattern]) => pattern.test(text) && !isTermFullyNegated(text, pattern) ? [role] : []);
}

// "Cookie banner" and "hero banner" name other blocks than the campaign banner.
const OTHER_BANNER = /(?<![\p{L}\p{N}])(?:hero|cookie)[\s-]?banner(?![\p{L}\p{N}])/giu;
const BANNER_PATTERN = SECTION_PATTERNS.filter(([group]) => group === "banner");

function matchingSections(text: string): string[] {
  const groups = matchRoles(text, SECTION_PATTERNS);
  if (!groups.includes("banner") || matchRoles(text.replace(OTHER_BANNER, " "), BANNER_PATTERN).length) {
    return groups;
  }
  return groups.filter((group) => group !== "banner");
}

/** Read typed page sections from a brief of unknown shape (stored briefs predate fields). */
export function readBriefPageSections(brief: unknown): BriefPageSections {
  const pages = (brief as { pages?: unknown } | null | undefined)?.pages;
  if (!Array.isArray(pages)) return [];
  const text = (value: unknown) => typeof value === "string" ? value : null;
  return pages.flatMap((page) => {
    if (!page || typeof page !== "object") return [];
    const { path, sections } = page as { path?: unknown; sections?: unknown };
    return [{
      path: text(path),
      sections: Array.isArray(sections) ? sections.flatMap((section) => {
        if (!section || typeof section !== "object") return [];
        const { type, heading } = section as { type?: unknown; heading?: unknown };
        return [{ type: text(type), heading: text(heading) }];
      }) : [],
    }];
  });
}

function normalizeHeading(value: string | null | undefined): string {
  return (value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** The group of the brief page section that carries this heading, on the need's route first. */
function briefSectionRole(
  section: string, route: string | null | undefined, pages: BriefPageSections,
): string | undefined {
  const wanted = normalizeHeading(section);
  if (!wanted) return undefined;
  const onRoute = pages.filter((page) => route && page.path === route);
  for (const scope of [onRoute, pages]) {
    const sections = scope.flatMap((page) => page.sections ?? [])
      .map((section) => ({ type: section.type, named: normalizeHeading(section.heading) }));
    // A hero heading is often just the brand name, which other section names
    // repeat ("Lasse" in "Kontakta Lasse direkt"): a partial match never
    // takes the hero, and the longest heading is the most specific one.
    const match = sections.find(({ named }) => named === wanted) ??
      sections
        .filter(({ type, named }) => type !== "hero" && named.length >= 4 && wanted.length >= 4 &&
          (named.includes(wanted) || wanted.includes(named)))
        .sort((a, b) => b.named.length - a.named.length)[0];
    const role = match?.type ? BRIEF_SECTION_GROUPS[match.type] : undefined;
    if (role) return role;
  }
  return undefined;
}

function namesSectionOrTask(need: Pick<SectionNeed, "section" | "query" | "visitorTask" | "interaction">): boolean {
  const query = [need.section, need.query, need.visitorTask, need.interaction].filter(Boolean).join(" ");
  return matchingSections(`${need.section} ${need.query}`).length > 0 || matchRoles(query, TASK_PATTERNS).length > 0;
}

/**
 * Older plans can still describe their opening and section order. Use those
 * facts first, then concrete route or capability signals. Generic section
 * labels leave the resolver free to use its original capability search.
 */
export function deriveCompositionRecipeNeeds(input: {
  composition: DesignComposition;
  routes: readonly Pick<PlannedRoute, "path" | "name" | "intent">[];
  capabilities: InferredCapabilities;
  prompt: string;
  hasImages: boolean;
  /** Brief pages: their typed sections give a role to a need whose name states none. */
  pages?: BriefPageSections;
}): readonly SectionNeed[] {
  const { composition, routes, capabilities, prompt, hasImages, pages = [] } = input;
  if (composition.sectionNeeds?.length) {
    return composition.sectionNeeds.map((need) => {
      if (namesSectionOrTask(need)) return need;
      const role = briefSectionRole(need.section, need.route, pages);
      return role ? { ...need, role } : need;
    });
  }

  const needs = new Map<string, SectionNeed>();
  const mobile = /\bsingle[ -]column\b/iu.test(composition.mobile) ? "single-column" as const :
    /\bstack(?:ed|ing)?\b/iu.test(composition.mobile) ? "stack" as const : undefined;

  // Needs that only the brief's section type identifies come last: they must
  // not push a named section, route or requested capability out of the four.
  const roleNeeds: SectionNeed[] = [];
  for (const section of composition.sectionOrder) {
    const named = matchingSections(section);
    const role = named.length ? undefined : briefSectionRole(section, "/", pages);
    const needFor = (group: string): SectionNeed => {
      const isOpening = group === "hero";
      return {
        section, route: "/", query: isOpening ? `hero ${composition.opening}` : `${group} ${section}`,
        visitorTask: isOpening ? composition.primaryAction : section,
        ...(isOpening && !hasImages ? { media: "none", material: "type" } : {}),
        ...(isOpening ? { mobile } : {}),
      };
    };
    if (role) {
      roleNeeds.push({ ...needFor(role), role });
      continue;
    }
    for (const group of named) {
      if (group === "cta" && /^primary action$/iu.test(section)) continue;
      needs.set(group, needFor(group));
    }
  }

  for (const route of routes) {
    if (route.path === "/") continue;
    for (const group of matchingSections(`${route.path} ${route.name}`)) {
      if (!needs.has(group)) needs.set(group, {
        section: route.name, route: route.path, query: `${group} ${route.name}`, visitorTask: route.intent,
      });
    }
  }

  for (const need of deriveFeatureRecipeNeeds(capabilities, prompt, composition.primaryAction)) {
    if (!needs.has(need.section)) needs.set(need.section, need);
  }
  for (const need of roleNeeds) {
    if (!needs.has(need.role!)) needs.set(need.role!, need);
  }
  return [...needs.values()].slice(0, 4);
}

/**
 * Needs from capability signals and prompt keywords alone: the follow-up
 * ("lägg till …") path and the tail of a composition without named sections.
 */
export function deriveFeatureRecipeNeeds(
  capabilities: InferredCapabilities,
  prompt: string,
  visitorTask?: string,
): SectionNeed[] {
  const intents = buildRecipeSearchIntents(capabilities, prompt);
  const groups = [
    ...matchingSections(prompt),
    ...matchRoles(prompt, TASK_PATTERNS),
    ...intents.flatMap(({ query }) => query === "form" && capabilities.needsForms ? ["form"] : matchingSections(query)),
  ];
  return [...new Set(groups)].slice(0, 4).map((group) => ({
    section: group, route: "/", query: group === "form" ? "validated form" : group,
    visitorTask: visitorTask ?? group,
  }));
}

function fit<T extends string>(need: T | null | undefined, actual: T | undefined, weight: number): number {
  return need && actual ? (need === actual ? weight : -weight) : 0;
}

function registryOf(name: string): string | null {
  return name.startsWith("@") ? name.slice(0, name.indexOf("/")) : null;
}

/**
 * Compact model shortlist. The hash orders only candidates with identical
 * evidence. `maxPerRegistry` caps recipes per namespace (descriptor
 * `maxPerGeneration`); unprefixed official/toolkit items are uncapped.
 */
export function shortlistCompositionRecipes(
  catalog: readonly CompositionRecipeItem[],
  request: RecipeSectionRequest,
  prompt: string,
  limit: number,
  options: { maxPerRegistry?: Readonly<Record<string, number>> } = {},
): ShadcnUiRecipe[] {
  if (limit <= 0) return [];
  const available = catalog.flatMap((item) => {
    const combined = [item.name, item.title, item.description, ...(item.groups ?? [])].join(" ");
    const recipe = { ...item, files: [], reason: "" };
    if (!descriptionRespectsRecipeExclusions(combined, request.excluded) ||
        filterRecipesForCustomerExclusions([recipe], request.excluded).length === 0) return [];
    return [{ item, combined, material: materialFromDescription(item) }];
  });

  const rankedBySection = request.sectionNeeds.map((need) => {
    const query = [need.section, need.query, need.visitorTask, need.interaction].filter(Boolean).join(" ");
    const queryTerms = [...new Set(contentTokens(query).filter((token) => !MATERIAL_TERMS.test(token)))];
    const roleGroups = need.role ? [need.role] : [];
    const sectionGroups = [...matchingSections(`${need.section} ${need.query}`), ...roleGroups];
    const exactGroups = [...matchingSections(need.section), ...roleGroups];
    const taskGroups = matchRoles(query, TASK_PATTERNS);
    const avoidImages = !request.hasImages || need.media === "none";
    return available.flatMap(({ item, material, combined }) => {
      const assetFree = material.media === "none" || material.media === "slot";
      // A candidate with known image media never serves an image-free need.
      // Unknown media stays in: most index items carry no media attribute, and
      // dropping them left an image-free section with no candidate at all. A
      // verified asset-free candidate still ranks first through `mediaFit`, the
      // prompt marks the rest as "Media: unknown", and the source reader skips
      // files with image markup for an image-free request.
      if (avoidImages && material.media && !assetFree) return [];
      const groups = new Set([...(item.groups ?? []), ...matchingSections(item.name)]);
      if (!request.hasImages && groups.has("gallery") && !assetFree) return [];
      const exactGroup = exactGroups.some((group) => groups.has(group));
      const relatedGroup = sectionGroups.some((group) => groups.has(group));
      const taskMatches = taskGroups.filter((group) => groups.has(group)).length;
      // A word like "content" or "button" in a description adds context,
      // but does not establish that the candidate serves the visitor's task.
      if (!exactGroup && !relatedGroup && taskMatches === 0) return [];
      const lexical = scoreText(combined, queryTerms);
      const mediaFit = need.media === "none" && assetFree ? 9 :
        material.media === "slot" ? 0 :
        need.media && material.media === "image" ? 2 : fit(need.media, material.media, 9);
      const mobileFit = fit(need.mobile, material.mobile, 7);
      const textFit = fit(need.textSpace, material.textSpace, 5);
      const densityFit = fit(need.density, material.density, 4);
      const roleFit = (exactGroup ? 24 : relatedGroup ? 14 : 0) + taskMatches * 32;
      const materialFit = fit(need.material, material.kind, 5);
      const score = roleFit + Math.min(lexical, 12) + mediaFit + mobileFit + textFit + densityFit +
        materialFit + Number(Boolean(material.previewUrl));
      if (score <= 0) return [];
      return [{
        score,
        tie: hashSeed(`${prompt}::${need.section}::${item.name}`),
        recipe: {
          name: item.name, title: item.title, description: item.description,
          source: item.source, itemType: item.itemType,
          files: [], reason: "Composition shortlist",
          selection: {
            ...material, section: need.section, route: need.route, hasImages: request.hasImages, avoidImages,
            ...(item.toolkit ? { toolkit: true } : {}),
          },
        } satisfies ShadcnUiRecipe,
      }];
    }).sort((a, b) => b.score - a.score || a.tie - b.tie || a.recipe.name.localeCompare(b.recipe.name));
  });

  // Cover distinct needs first, then offer a second material where there is
  // room. An unsupported need stays open for an original component.
  const byName = new Map<string, ShadcnUiRecipe>();
  const perRegistry = new Map<string, number>();
  const allowed = (name: string) => {
    const registry = registryOf(name);
    const cap = registry ? options.maxPerRegistry?.[registry] : undefined;
    return cap === undefined || (perRegistry.get(registry!) ?? 0) < cap;
  };
  for (let rank = 0; rank < limit; rank++) {
    for (const ranking of rankedBySection) {
      const match = rank === 0
        ? ranking.find(({ recipe }) => !byName.has(recipe.name) && allowed(recipe.name))
        : ranking[rank];
      if (!match || byName.has(match.recipe.name) || !allowed(match.recipe.name)) continue;
      byName.set(match.recipe.name, match.recipe);
      const registry = registryOf(match.recipe.name);
      if (registry) perRegistry.set(registry, (perRegistry.get(registry) ?? 0) + 1);
      if (byName.size === limit) return [...byName.values()];
    }
  }
  return [...byName.values()];
}
