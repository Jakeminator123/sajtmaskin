/**
 * Dynamic guidance resolvers for code generation system prompts.
 *
 * These produce request-specific guidance blocks for motion, visual identity,
 * quality bar, and domain structure — consumed directly by the system-prompt
 * package's dynamic context builder.
 *
 * Previously these lived in the prompt-assist package and were wired through a
 * client-side addendum. Now they are server-side only.
 */

import { getInterpretationMode, type InterpretationMode } from "@/lib/ai-models/load-manifest";
import { hasRawPaletteDirection } from "./system-prompt/init-variant";
import { logInterpretationShadowDiff } from "./orchestrate/interpretation-shadow";
import type { BuildIntent } from "@/lib/builder/build-intent";
import type { ThemeColors } from "@/lib/builder/theme-presets";
import {
  type DomainProfile,
  inferDomain,
  isDomainProfile,
  permitsStorefrontGuidance,
} from "@/lib/builder/domain-inference";

// ── Keyword arrays ────────────────────────────────────────────────────────

const MOTION_STATIC_STRICT_KEYWORDS = [
  "statisk",
  "stillsam",
  "ingen animation",
  "inga animationer",
  "undvik animationer",
  "utan animation",
  "no animation",
  "no animations",
  "avoid animation",
  "avoid animations",
  "no motion",
  "motionless",
  "static site",
  "still website",
  "still page",
  "reduced motion only",
] as const;

const MOTION_STATIC_KEYWORDS = [
  "minimal motion",
  "subtle motion",
  "calm",
  "quiet",
  "lugn",
  "still",
  "static",
  "no effects",
  "reduced motion",
  "prefers-reduced-motion",
] as const;

const MOTION_LIVELY_KEYWORDS = [
  "livlig",
  "lively",
  "animated",
  "animerad",
  "animerade",
  "animation",
  "animationer",
  "motion",
  "dynamic",
  "interaktiv",
  "energisk",
  "energetic",
  "parallax",
  "stagger",
  "scroll reveal",
  "micro-interactions",
  "wow",
  "glow",
  "floating",
  "playful",
] as const;

const MOTION_LIVELY_STYLE_KEYWORDS = [
  "animated",
  "animerad",
  "dynamic",
  "motion",
  "futuristic",
  "neon",
  "bold",
  "dramatic",
  "maximal",
  "playful",
] as const;

const MOTION_STATIC_STYLE_KEYWORDS = [
  "minimal",
  "clean",
  "simple",
  "corporate",
  "professional",
  "quiet",
] as const;

const MOTION_GUIDANCE = {
  detailed: [
    "Use motion where it helps the visitor understand an action, a change of state or the relationship between items. Keep other areas still.",
    "For each meaningful animation, choose the element, trigger and message. A gallery may transition when a visitor selects a different work. A price list can stay still.",
    "Use CSS transitions or a scoped client component when needed. Preserve the same content, controls and feedback with prefers-reduced-motion enabled.",
  ],
  compact: [
    "Choose motion by visitor task. Specify the element, trigger and state it communicates, or keep it still.",
    "Respect prefers-reduced-motion and keep controls and feedback available without animation.",
  ],
};

const CLEAN_QUALITY_GUIDANCE = [
  "Use readable typography, comfortable spacing and a clear hierarchy.",
  "Choose the arrangement and density of each section for its content and the visitor's action.",
  "Keep focal points and actions clear across screen sizes.",
];

const QUALITY_BAR_GUIDANCE = {
  detailed: [
    "Give each section a clear focal point and keep text legible at all screen sizes.",
    "Vary the arrangement of the requested content through spacing, alignment and image scale.",
    "Give images and captions enough room to communicate their subject.",
    "Choose surfaces and decoration to suit the brief and selected visual direction.",
  ],
  compact: [
    "Keep typography, spacing and image treatment consistent.",
    "Vary spacing, alignment and image scale across the requested sections.",
    "Use icons when they clarify an action or a label.",
    "Keep hierarchy readable across screen sizes.",
  ],
};

// ── Helpers ───────────────────────────────────────────────────────────────

function hasAny(list: readonly string[], keywords: readonly string[]): boolean {
  const lower = list.map((s) => s.toLowerCase());
  return keywords.some((k) => lower.some((l) => l.includes(k)));
}

function extractKeywordMatches(value: string, keywords: readonly string[]): string[] {
  const normalized = value.toLowerCase();
  const matches = keywords.filter((keyword) => normalized.includes(keyword));
  return Array.from(new Set(matches));
}

export interface ColorPalette {
  primary?: string;
  secondary?: string;
  accent?: string;
  background?: string;
  text?: string;
}

function isSeasonalOrCulturalTopic(value: string): boolean {
  const lower = value.toLowerCase();
  return [
    "jul", "christmas", "holiday", "festive", "vinter", "winter",
    "gran", "granar", "tree", "trees", "tyskland", "germany",
    "julmarknad", "market", "skog", "forest",
  ].some((keyword) => lower.includes(keyword));
}

function getSubjectPaletteGuidance(value: string): string[] {
  const lower = value.toLowerCase();
  if (
    ["jul", "christmas", "festive", "holiday", "gran", "granar",
      "julmarknad", "snow", "snö", "winter", "vinter"].some((k) => lower.includes(k))
  ) {
    return [
      "Suggested subject palette: evergreen/spruce green, deep Christmas red, snow white, bark brown, and warm gold.",
      "Use those colors in hero backgrounds, CTA accents, badges, borders, and decorative details instead of default SaaS blue.",
    ];
  }
  return [];
}

// ── Motion profile ────────────────────────────────────────────────────────

export type MotionProfile = "static" | "balanced" | "lively";

export function inferMotionProfile(params: {
  prompt?: string;
  tone?: string[];
  styleKeywords?: string[];
  buildIntent?: BuildIntent;
  preferLively?: boolean;
}): MotionProfile {
  const prompt = params.prompt ?? "";
  const tone = params.tone ?? [];
  const styleKeywords = params.styleKeywords ?? [];
  const preferLively = params.preferLively ?? true;

  const strictStaticHits = extractKeywordMatches(prompt, MOTION_STATIC_STRICT_KEYWORDS).length;
  if (strictStaticHits > 0) return "static";

  let staticScore = extractKeywordMatches(prompt, MOTION_STATIC_KEYWORDS).length;
  let livelyScore = extractKeywordMatches(prompt, MOTION_LIVELY_KEYWORDS).length;

  if (hasAny(tone, ["playful", "fun", "energetic", "lively", "lekfull"])) livelyScore += 1;
  if (hasAny(tone, ["professional", "corporate", "minimal", "calm", "lugn", "serious", "formal"])) staticScore += 1;

  if (hasAny(styleKeywords, MOTION_LIVELY_STYLE_KEYWORDS)) livelyScore += 1;
  if (hasAny(styleKeywords, MOTION_STATIC_STYLE_KEYWORDS)) staticScore += 1;

  if (params.buildIntent === "template") staticScore += 1;

  if (livelyScore >= staticScore + 1) return "lively";
  if (staticScore >= livelyScore + 1) return "static";
  return preferLively ? "lively" : "balanced";
}

export function resolveMotionGuidance(
  tone: string[],
  styleKeywords: string[],
  variant: "detailed" | "compact" = "detailed",
  profile: MotionProfile = "balanced",
): string[] {
  if (profile === "static") {
    return [
      "Keep the composition still. Provide visible hover, focus and state feedback without animation.",
    ];
  }

  const base = [...MOTION_GUIDANCE[variant]];
  if (hasAny(tone, ["playful", "fun", "energetic", "lekfull"])) {
    base.push("Where motion serves a task, a playful transition may suit the tone.");
  }
  if (hasAny(tone, ["professional", "corporate", "serious", "formal"])) {
    base.push("Keep any motion restrained and its feedback clear.");
  }
  if (profile === "lively" || hasAny(styleKeywords, ["animated", "dynamic", "motion", "animerad"])) {
    base.push("Use more expressive motion on the surfaces that benefit from it. Follow the scaffold's dependency contract for any implementation.");
  }
  return base;
}

// ── Quality bar ───────────────────────────────────────────────────────────

export function resolveQualityBarGuidance(
  tone: string[],
  styleKeywords: string[],
  variant: "detailed" | "compact" = "detailed",
): string[] {
  const base = [...QUALITY_BAR_GUIDANCE[variant]];
  if (hasAny(styleKeywords, ["minimal", "clean", "simple"])) {
    return [...CLEAN_QUALITY_GUIDANCE];
  }
  if (hasAny(styleKeywords, ["bold", "dramatic", "intense", "maximal"])) {
    base.push("Go bold: oversized typography, full-bleed images, high-contrast sections.");
  }
  if (hasAny(tone, ["playful", "fun", "whimsical"])) {
    base.push("Add personality: custom illustrations, emoji accents, or quirky layout variations.");
  }
  return base;
}

// ── Domain structure & contract hints ─────────────────────────────────────

export function buildDomainStructureHints(domain: DomainProfile): string[] {
  switch (domain) {
    case "restaurant":
      return [
        "Treat this as a hospitality/restaurant website, not an online store.",
        "Strong default pages/sections: home, menu, about, contact, booking/reservation, opening hours, FAQ.",
        "Do not introduce cart, checkout, product catalog, inventory, or payment-provider flows unless the user explicitly asks for online ordering.",
        "Emphasize atmosphere, food/drink presentation, trust, practical visit information, and clear reservation/contact CTAs.",
        "Give opening hours, menu items, prices, address, phone number and e-mail only when confirmed.",
      ];
    case "hotel":
      return [
        "Treat this as a hospitality/hotel website, not ecommerce.",
        "Strong default pages/sections: home, rooms, amenities/spa, about, contact, booking, FAQ.",
        "Focus on stay experience, location, rooms, amenities, and booking journey.",
        "Give room rates, address, phone number, e-mail and reviews only when confirmed.",
      ];
    case "spa-salon":
      return [
        "Treat this as a service-booking website, not ecommerce.",
        "Strong default pages/sections: home, services/treatments, about/team, contact, booking, FAQ.",
        "Focus on treatments/services, trust, staff, ambience, and appointment booking CTAs.",
        "Give prices, opening hours, staff names, address, phone number and e-mail only when confirmed.",
      ];
    case "clinic":
      return [
        "Treat this as a clinic/service website, not ecommerce.",
        "Strong default pages/sections: home, services, practitioners/team, about, contact, booking/request appointment, FAQ.",
        "Focus on trust, credentials, patient journey, and practical contact/booking information.",
        "Give practitioner names, credentials, prices, opening hours, address, phone number and e-mail only when confirmed.",
      ];
    case "event-venue":
      return [
        "Treat this as a venue/hospitality website, not ecommerce.",
        "Strong default pages/sections: home, venue spaces, events/packages, gallery, contact, booking inquiry, FAQ.",
        "Focus on spaces, atmosphere, booking inquiry and logistics.",
      ];
    case "trades":
      return [
        "Treat this as a local trade or home-service business (craftsman, installer, repair or cleaning firm), not a SaaS landing page or an online store.",
        "Honor the brief's content limit. For an open request, consider services, service area, the people, FAQ and contact on one page. Include only sections supported by the order.",
        "Use a tap-to-call `tel:` link only for a confirmed phone number and a `mailto:` link only for a confirmed email address. Omit a link whose destination is missing. Keep requested contact actions easy to reach on mobile.",
        "When the customer requests a quote through a contact form, ask for the relevant contact details and job description.",
        "Show supplied credentials, guarantees, named people and reviews where they help the visitor. Show job photos or before/after pairs only when the order has images.",
        "Give service areas, emergency availability, hours, response time and prices only when confirmed. Mention ROT/RUT deduction only when requested.",
      ];
    case "publishing":
      return [
        "Treat this as an editorial publication (news site or magazine), not a company landing page: the front page is a curated index of stories, not a hero with a sales pitch.",
        "Strong default pages/sections: front page, article page, one section page per category, about the publication/editorial team.",
        "Front page hierarchy: one lead story with headline and standfirst (and its image when the order has images); a secondary row of two to four stories; then a denser latest list and per-category blocks. Vary teaser sizes; never render every story as the same card.",
        "Show each story's supplied headline, category, excerpt, byline and publication date when available. Article pages can add a standfirst, a reading measure of roughly 65-75 characters, and links to related stories from the publication.",
        "Keep stories as typed data shared by the front page, category pages and article route. Use the supplied articles and adapt the layout to their number. Create clearly labelled sample stories only when the customer requests examples or a demo. Format supplied dates in the site's language.",
        "Navigate by section/category and keep the chrome quiet and typographic so headlines carry the page.",
      ];
    case "ecommerce":
      return [
        "Treat this as a real online store/storefront.",
        "Strong default pages/sections: home, product/category pages, cart, trust/returns/shipping information.",
        "Include checkout when it belongs to the requested purchasing flow.",
      ];
    case "portfolio":
      return [
        "Treat this as a portfolio/showcase site.",
        "Strong default pages/sections: home, selected work, about, services/contact, case studies or gallery.",
      ];
    case "saas":
      return [
        "Treat this as product/saas positioning or app-marketing.",
        "Strong default pages/sections: home, features, FAQ, contact/demo CTA. Present pricing when the request calls for offers or supplies plans.",
      ];
    case "agency":
      return [
        "Treat this as an agency/services website.",
        "Strong default pages/sections: home, services, about/team, case studies/portfolio, contact.",
      ];
    case "education":
      return [
        "Treat this as an education/course website.",
        "Strong default pages/sections: home, courses/programs, about, instructors/team, enrollment/contact, FAQ.",
      ];
    case "real-estate":
      return [
        "Treat this as a real estate/property website.",
        "Strong default pages/sections: home, listings/properties, about, agents/team, contact.",
      ];
    default:
      return [];
  }
}

export function buildDomainContractHints(domain: DomainProfile): string[] {
  switch (domain) {
    case "trades":
      return [
        "Quote, call-back and on-call wording in a trade business does not imply Stripe, checkout, carts or persisted database contracts.",
        "Use `tel:` or `mailto:` only when the corresponding contact detail is confirmed. Leave missing destinations unlinked.",
        "A contact form for quotes confirms locally unless real delivery is explicitly requested.",
      ];
    case "publishing":
      return [
        "Articles, categories, authors and search wording in a publication does not imply a CMS, database, auth or paywall contract unless explicitly requested.",
        "If no real backend is explicitly requested, serve stories from a typed in-repo data module and static routes.",
      ];
    case "restaurant":
    case "hotel":
    case "spa-salon":
    case "clinic":
    case "event-venue":
      return [
        "Booking/contact keywords in hospitality or service domains do not automatically imply Stripe, checkout, carts, or persisted database contracts.",
        "If no real backend is explicitly requested, prefer static/reservation-request flows, contact forms, booking CTAs, or external-booking placeholders over local databases and payment providers.",
      ];
    case "ecommerce":
      return [
        "The requested storefront can use a cart. Add payment/provider contracts only for a requested payment flow.",
      ];
    default:
      return [];
  }
}

// ── Seasonal / thematic palette ───────────────────────────────────────────

export function resolveSeasonalPaletteGuidance(signal: string): string[] {
  if (!isSeasonalOrCulturalTopic(signal)) return [];
  return [
    "Use a subject-led palette instead of default SaaS blue. Seasonal/cultural themes should borrow color cues from the actual subject matter.",
    ...getSubjectPaletteGuidance(signal),
  ];
}

// ── Composite: all guidance blocks for a generation request ───────────────

export interface GuidanceBlocksInput {
  userPrompt: string;
  buildIntent: BuildIntent;
  tone: string[];
  styleKeywords: string[];
  briefPalette?: ColorPalette;
  themeOverride?: ThemeColors | null;
  topicSignal?: string;
  /** Brief-LLM-provided overrides (Cascade Level 1-2). When set, skip deterministic inference. */
  briefDomainProfile?: string;
  storefrontSelected?: boolean;
  excludedCapabilities?: readonly string[];
  briefMotionLevel?: "minimal" | "moderate" | "lively";
  briefQualityBar?: "clean" | "premium" | "bold-dramatic";
  briefSeasonalHints?: string[];
  /** `matching.domainInference`; read from the manifest/env when absent. */
  domainInference?: InterpretationMode;
  /**
   * `false` on follow-ups: motion and season stay on today's path there,
   * because a reloaded brief does not interpret the current instruction
   * ("no animations") until the turn interpretation (PR-6).
   */
  firstBuild?: boolean;
}

export interface GuidanceBlocks {
  domainProfile: DomainProfile;
  domainStructureHints: string[];
  domainContractHints: string[];
  motionProfile: MotionProfile;
  motionGuidance: string[];
  qualityBarGuidance: string[];
  seasonalPaletteGuidance: string[];
}

function mapBriefMotionLevel(level: "minimal" | "moderate" | "lively"): MotionProfile {
  switch (level) {
    case "minimal": return "static";
    case "moderate": return "balanced";
    case "lively": return "lively";
  }
}

function resolveQualityBarFromBrief(
  bar: "clean" | "premium" | "bold-dramatic",
  tone: string[],
  styleKeywords: string[],
): string[] {
  switch (bar) {
    case "clean":
      return [...CLEAN_QUALITY_GUIDANCE];
    case "bold-dramatic": {
      const base = [...QUALITY_BAR_GUIDANCE["detailed"]];
      base.push("Go bold: oversized typography, full-bleed images, high-contrast sections.");
      if (hasAny(tone, ["playful", "fun", "whimsical"])) {
        base.push("Add personality: custom illustrations, emoji accents, or quirky layout variations.");
      }
      return base;
    }
    case "premium":
    default:
      return resolveQualityBarGuidance(tone, styleKeywords, "detailed");
  }
}

export function resolveGuidanceBlocks(input: GuidanceBlocksInput): GuidanceBlocks {
  const {
    userPrompt, buildIntent, tone, styleKeywords, topicSignal,
    briefDomainProfile, briefMotionLevel, briefQualityBar, briefSeasonalHints, storefrontSelected, excludedCapabilities,
  } = input;

  // Domain: brief override (Level 1) > deterministic inference (Level 3).
  // Guard the LLM-provided field: an unknown slug should fall back to the
  // deterministic canonical domain inference instead of silently disabling
  // all domain-specific structure/contract hints.
  const storefrontRequested = permitsStorefrontGuidance(userPrompt, storefrontSelected, excludedCapabilities);
  const acceptsDomain = (domain: DomainProfile) => domain !== "ecommerce" || storefrontRequested;
  const briefDomain = briefDomainProfile && isDomainProfile(briefDomainProfile) && acceptsDomain(briefDomainProfile)
    ? briefDomainProfile : null;
  // Plan 2026-12-08 PR-7/PR-8: in `interpretation` the brief's profile,
  // motion level and seasonal hints decide and no word list infers them
  // (`general`, balanced motion and no seasonal palette without a brief).
  const domainMode = input.domainInference ?? getInterpretationMode("domainInference");
  const interpreted = domainMode === "interpretation";
  const inferredDomain = interpreted ? "general" : inferDomain(userPrompt, acceptsDomain);
  const domainProfile: DomainProfile = storefrontSelected && storefrontRequested ? "ecommerce"
    : briefDomain ?? (!interpreted && inferredDomain === "general" && storefrontRequested ? "ecommerce" : inferredDomain);
  const domainStructureHints = buildDomainStructureHints(domainProfile);
  const domainContractHints = buildDomainContractHints(domainProfile);

  // Motion: brief override (Level 1) > deterministic inference (Level 3)
  const motionFromWords = (): MotionProfile =>
    extractKeywordMatches(userPrompt, MOTION_STATIC_STRICT_KEYWORDS).length > 0
      ? "static"
      : briefMotionLevel
        ? mapBriefMotionLevel(briefMotionLevel)
        : inferMotionProfile({ prompt: userPrompt, tone, styleKeywords, buildIntent, preferLively: false });
  const motionFromBrief = (): MotionProfile => briefMotionLevel ? mapBriefMotionLevel(briefMotionLevel) : "balanced";
  // Motion and season read the brief only on the first build (see `firstBuild`).
  const briefDecidesLook = interpreted && input.firstBuild !== false;
  const motionProfile: MotionProfile = briefDecidesLook ? motionFromBrief() : motionFromWords();
  const motionGuidance = resolveMotionGuidance(tone, styleKeywords, "detailed", motionProfile);

  // Quality bar: brief override (Level 1) > deterministic inference (Level 3)
  const qualityBarGuidance = briefQualityBar
    ? resolveQualityBarFromBrief(briefQualityBar, tone, styleKeywords)
    : resolveQualityBarGuidance(tone, styleKeywords, "detailed");

  // Seasonal palette: brief override (Level 1) > deterministic inference (Level 3)
  const effectiveTopicSignal = topicSignal || userPrompt;
  const hasChosenPalette =
    Object.values(input.briefPalette ?? {}).some(Boolean) ||
    Object.values(input.themeOverride ?? {}).some(Boolean) ||
    hasRawPaletteDirection(userPrompt);
  const briefSeasonGuidance = briefSeasonalHints && briefSeasonalHints.length > 0
    ? [
        "Use a subject-led palette instead of default SaaS blue. Seasonal/cultural themes should borrow color cues from the actual subject matter.",
        `Seasonal themes detected from brief: ${briefSeasonalHints.join(", ")}.`,
      ]
    : null;
  // `includes("jul")` also matches "juli"; the word path stays only as today's default.
  const seasonFromWords = () => briefSeasonGuidance ?? resolveSeasonalPaletteGuidance(effectiveTopicSignal);
  const seasonalPaletteGuidance = hasChosenPalette ? [] : briefDecidesLook ? briefSeasonGuidance ?? [] : seasonFromWords();

  if (domainMode === "shadow" && input.firstBuild !== false) {
    const ids = (motion: MotionProfile, season: readonly string[]) =>
      [`motion:${motion}`, `season:${season.length > 0 ? "on" : "off"}`];
    try {
      logInterpretationShadowDiff({
        point: "domainInference",
        source: briefMotionLevel || briefSeasonGuidance ? "brief" : "fallback",
        keyword: ids(motionProfile, seasonalPaletteGuidance),
        interpretation: ids(motionFromBrief(), hasChosenPalette ? [] : briefSeasonGuidance ?? []),
      }, { mode: () => "shadow" });
    } catch (error) {
      console.warn("[interpretation] guidance shadow skipped:", error instanceof Error ? error.name : "unknown");
    }
  }

  return {
    domainProfile,
    domainStructureHints,
    domainContractHints,
    motionProfile,
    motionGuidance,
    qualityBarGuidance,
    seasonalPaletteGuidance,
  };
}
