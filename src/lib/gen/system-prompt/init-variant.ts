import { CHECKOUT_FLOW_TERMS, isTermFullyNegated } from "@/lib/builder/prompt-negation";
import { imagesRemovedFrom, proposesBooking } from "../build-spec/design-exclusions";
import type { ScaffoldVariant } from "../scaffold-variants";
import { namesReplacedTypeface } from "../scaffold-variants/variant-look";
import type { DynamicContextOptions } from "./types";

// Only search curated variant prose. User content and gallery subjects
// are never edited. Text geometry, image cropping, credits and type survive.
const PALETTE_CUE =
  /#[\da-f]{3,8}\b|\b(?:oklch|palette|dark|light|pastel|neon|black|white|charcoal|ivory|cream|beige|slate|navy|indigo|teal|cyan|magenta|violet|purple|blue|green|pink|red|orange|yellow|gold|amber|cobalt|coral|peach|sand|lavender|monochrome|monochromatic|sepia|grayscale|rainbow)\b|(?<!\p{L})(?:mörk[ta]?|ljus[ta]?|mörkläge|ljusläge|färgpalett\p{L}*|(?:varm|ben|kol|rost|mörk|ljus)?(?:vit|svart|grå|blå|grön|röd|gul|lila|rosa|brun|plommon)\p{L}*|guld\p{L}*|turkos\p{L}*|brons\p{L}*)(?!\p{L})/iu;
const RAW_COLOR =
  /#[\da-f]{3,8}\b|\b(?:oklch|rgba?|hsla?)\(|(?<!\p{L})(?:(?:varm|ben|kol|rost|mörk|ljus)?(?:vit|svart|grå|blå|grön|röd|gul|lila|rosa|brun|plommon|ljus|mörk)\p{L}*|beige|orange|turkos|violett|silver|guld|white|black|grey|gray|green|blue|red|yellow|purple|pink|plum|brown|ivory|cream|charcoal|rust|navy|teal|cyan|magenta|amber|gold|lavender|light|dark)(?!\p{L})/iu;
const RAW_COLOR_ROLE =
  /(?:bakgrund|textfärg|färgade|accent|rubrik|palett|färgschema|färgläge|färgtema|background|text colou?r|heading|palette|colou?r scheme|(?:light|dark) mode)/iu;

// Curated cues that propose a photograph. They are dropped only when the
// customer removed imagery from the whole site; a cue that rules a photograph
// out ("no featured-hero image") stays.
const PHOTO_CUE = /\b(?:photos?|photograph(?:s|y|ic)?|imagery|images?|pictures?)\b/i;

export function hasRawPaletteDirection(prompt: string): boolean {
  return prompt
    .split(/[.!?;\n]/u)
    .some((clause) => RAW_COLOR_ROLE.test(clause) && RAW_COLOR.test(clause));
}

export function hasRawTypographyDirection(prompt: string): boolean {
  return /(?<!\p{L})(?:typsnitt\p{L}*|font family|fonts?)(?!\p{L})/iu.test(prompt);
}

/**
 * The customer named a typeface themselves (prompt text or a design-plan
 * decision). That outranks a look's font pair; the look keeps radius and style.
 */
export function customerDirectedTypography(
  { userPrompt = "", buildSpec }: Pick<DynamicContextOptions, "userPrompt" | "buildSpec">,
): boolean {
  return hasRawTypographyDirection(userPrompt) ||
    Boolean(buildSpec?.designPlan?.sectionDecisions.some(({ aspect }) => aspect === "typography"));
}

// A website variant may arrange supplied commercial content, never commission
// it. Operational dashboard metrics and catalogue prices have their own owners.
const COMMERCIAL_CUES = [
  {
    cue: /\bpric(?:e|es|ing)\b/i,
    evidence:
      /(?<!\p{L})(?:pris(?:er|et|lista|listan)?|prissättning|prices?|pricing|paket(?:en)?|pricing plans?|price plans?|kostnad(?:er)?)(?!\p{L})/iu,
  },
  {
    cue: /\b(?:testimonials?|reviews?|quotes?)\b/i,
    evidence:
      /(?<!\p{L})(?:(?:kund)?omdöme\p{L}*|recension\p{L}*|kundcitat\p{L}*|reviews?|testimonials?|quotes?)(?!\p{L})/iu,
  },
  {
    cue: /\b(?:(?:customer|client|partner|brand) logos?|logo (?:clouds?|strips?|rows?|cards?|bars?|walls?)|certifications?|badges? of trust)\b/i,
    evidence:
      /kundlogg|kundlogot|partnerlog|client logo|customer logo|partner logo|logo (?:strip|wall|cloud)|certifi/iu,
  },
  {
    cue: /\b(?:metrics?|stats?|KPIs?|benchmarks?|proof|migration wins)\b/i,
    evidence:
      /(?<!\p{L})(?:(?:kund)?siffror|siffersektion\p{L}*|statistik\p{L}*|kundantal\p{L}*|användarantal\p{L}*|nyckeltal\p{L}*|metrics?|stats?|benchmarks?|social proof|(?:customer|user) counts?)(?!\p{L})/iu,
  },
];

export function projectInitVariant(
  variant: ScaffoldVariant,
  {
    brief,
    userPrompt = "",
    themeOverride,
    lockedColorPalette,
    designLook,
    colorModeHint,
    buildSpec,
  }: DynamicContextOptions,
): ScaffoldVariant {
  const palette = brief?.visualDirection?.colorPalette;
  const typography = brief?.visualDirection?.typography;
  const designPlan = buildSpec?.designPlan;
  const decision = (aspect: "typography" | "palette") =>
    designPlan?.sectionDecisions.some((item) => item.aspect === aspect);
  const fontWasSpecified = Boolean(hasRawTypographyDirection(userPrompt) || decision("typography") ||
    (!designPlan && (typography?.headings || typography?.body)));
  const hasPalette = Boolean(
    lockedColorPalette ||
    (colorModeHint && colorModeHint !== variant.colorMode) ||
    hasRawPaletteDirection(userPrompt) ||
    decision("palette") ||
    (!designPlan && Object.values(palette ?? {}).some(Boolean)) ||
    Object.values(themeOverride ?? {}).some(Boolean),
  );
  const marketing = ["portfolio", "landing-page", "saas-landing"].includes(variant.scaffoldId);
  const briefContent = [
    brief?.oneSentencePitch,
    ...(Array.isArray(brief?.mustHave) ? brief.mustHave : []),
    ...(Array.isArray(brief?.pages) ? brief.pages : []).flatMap((page) => [
      page?.name,
      page?.purpose,
      ...(Array.isArray(page?.sections) ? page.sections : []).flatMap((section) => [
        section?.type,
        section?.heading,
        ...(Array.isArray(section?.bullets) ? section.bullets : []),
      ]),
    ]),
  ]
    .filter((value): value is string => typeof value === "string")
    .join(". ");
  const unrequestedCues = marketing
    ? COMMERCIAL_CUES.filter(({ evidence }) => {
        if (evidence.test(userPrompt)) return isTermFullyNegated(userPrompt, evidence);
        return (
          (Array.isArray(brief?.avoid) && brief.avoid.some((line) => evidence.test(line))) ||
          !evidence.test(briefContent) ||
          isTermFullyNegated(briefContent, evidence)
        );
      })
    : [];
  const lookFonts = designLook && !customerDirectedTypography({ userPrompt, buildSpec })
    ? designLook.fonts
    : null;
  const imagesRemoved = imagesRemovedFrom(designPlan?.sectionDecisions ?? [], null);
  const keep = (line: string) =>
    !(lookFonts && namesReplacedTypeface(line, variant.fontPairings, lookFonts)) &&
    !(imagesRemoved && PHOTO_CUE.test(line) && !isTermFullyNegated(line, PHOTO_CUE)) &&
    !(designPlan?.excludedCapabilities.includes("booking") && proposesBooking(line)) &&
    !(designPlan?.excludedCapabilities.includes("payments") && CHECKOUT_FLOW_TERMS.test(line) &&
      !isTermFullyNegated(line, CHECKOUT_FLOW_TERMS)) &&
    !(hasPalette && PALETTE_CUE.test(line)) &&
    !(buildSpec?.initBuildChoices?.heroChoice && /\b(?:hero|above[- ]the[- ]fold)\b/i.test(line)) &&
    !unrequestedCues.some(({ cue }) => cue.test(line));
  const patterns = variant.signaturePatterns;
  const mediaGuidance = (line: string) => userPrompt.trim() && PHOTO_CUE.test(line) && !isTermFullyNegated(line, PHOTO_CUE)
    ? `Only if the customer allows imagery and suitable assets are available: ${line}`
    : line;
  const projected: ScaffoldVariant = {
    ...variant,
    ...(fontWasSpecified && { fontPairings: [] }),
    // A picked look replaces the variant's pairings (the brief's typography was
    // already set to the same pair), unless the customer named a typeface.
    ...(designLook && { fontPairings: lookFonts ? [lookFonts] : [] }),
    signatureMotif: keep(variant.signatureMotif) ? mediaGuidance(variant.signatureMotif) : "",
    description: variant.description && keep(variant.description) ? mediaGuidance(variant.description) : undefined,
    promptHints: variant.promptHints.filter(keep).map(mediaGuidance),
    signaturePatterns: patterns && {
      layouts: patterns.layouts.filter(keep).map(mediaGuidance),
      motifs: patterns.motifs.filter(keep).map(mediaGuidance),
      antiPatterns: patterns.antiPatterns.filter(keep),
    },
    ...(hasPalette && {
      colorMode: colorModeHint ?? (lockedColorPalette ? variant.colorMode : "either"),
      themeTokens: {
        radius: variant.themeTokens?.radius,
        primary: palette?.primary,
        secondary: palette?.secondary,
        accent: palette?.accent,
        background: palette?.background,
        foreground: palette?.text,
        ...themeOverride,
        ...lockedColorPalette,
      },
    }),
  };
  // Explicit look wins over the variant's own radius, with or without a palette.
  return designLook
    ? { ...projected, themeTokens: { ...projected.themeTokens, radius: designLook.radius } }
    : projected;
}
