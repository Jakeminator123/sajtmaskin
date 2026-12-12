import { posix } from "node:path";

import { negatedWindowRanges } from "../../builder/prompt-negation";
import {
  VARIANT_TEMPLATE_STYLE_REFERENCE_PURPOSE,
  type RequestAttachment,
} from "../request-metadata";
import blobManifestData from "../../templates/template-blob-manifest.json";
import type { ScaffoldVariant, VariantTemplateDecisionReceipt } from "./types";
import {
  resolveVariantTemplateAddendum,
  type VariantTemplateAddendumResolution,
  type VariantTemplateStructuralReference,
  warnVariantTemplateAddendumFallback,
} from "./variant-template-addendum";

export const VARIANT_TEMPLATE_FULL_PROJECT_CATEGORIES = [
  "landing-pages",
  "website-templates",
  "apps-and-games",
  "dashboards",
  "login-and-sign-up",
  "e-commerce",
  "blog-and-portfolio",
] as const;

export type VariantTemplateFullProjectCategory =
  (typeof VARIANT_TEMPLATE_FULL_PROJECT_CATEGORIES)[number];

/**
 * Explicitly reviewed complete projects whose gallery category is topical or
 * otherwise too broad to allow as a category. Id, category **and** archive
 * SHA-256 must all match: the id and category stop a regenerated catalog from
 * silently broadening the exception, and the SHA stops the reverse — the same
 * id keeping its reviewed status after the archive behind it was replaced with
 * different content.
 */
export const VARIANT_TEMPLATE_REVIEWED_FULL_PROJECTS = {
  h4nibkqysVJ: {
    category: "ai",
    archiveSha256: "4bc0cb3cf73ba2e4f98ded19a1240e040d179faecbcf1c41f7037059a040e337",
  },
} as const;

type VariantTemplateReviewedFullProjectCategory =
  (typeof VARIANT_TEMPLATE_REVIEWED_FULL_PROJECTS)[keyof typeof VARIANT_TEMPLATE_REVIEWED_FULL_PROJECTS]["category"];

export type VariantTemplateReferenceCategory =
  VariantTemplateFullProjectCategory | VariantTemplateReviewedFullProjectCategory;

type ManifestTemplate = {
  id: string;
  title: string;
  category: string;
  archiveUrl: string;
  archiveSha256: string | null;
  stillImageUrl: string;
  /**
   * Whether the project archive fits the preview host. Inspiration never
   * loads the archive, so this is only a cohort preference (see
   * `decideVariantTemplateReference`), never a hard filter.
   */
  previewFits: boolean | null;
};

export type VariantTemplateInspiration = {
  templateId: string;
  title: string;
  category: VariantTemplateReferenceCategory;
  archiveUrl: string;
  stillImageUrl: string;
  structuralReferences: VariantTemplateStructuralReference[];
  /** Deterministic, non-sensitive summary of why this candidate won. */
  selectionReason?: string;
};

type TemplateAddendumLoader = (templateId: string) => VariantTemplateAddendumResolution;

type VariantTemplateReference = Omit<VariantTemplateInspiration, "structuralReferences">;

export type VariantTemplateSelectionDecision =
  | { status: "selected"; reference: VariantTemplateReference; reason: string }
  | { status: "abstained"; reference: null; reason: string };

type ResolveVariantTemplateInspirationOptions = {
  includeStructure?: boolean;
  loadAddendum?: TemplateAddendumLoader;
  selectionContext?: VariantTemplateSelectionContext;
  searchCatalog?: boolean;
};

export type VariantTemplateSelectionContext = {
  /** Raw request text. Used only for deterministic lexical ranking. */
  prompt?: string | null;
  /** Deep Brief. Values are flattened for matching; it never becomes authority here. */
  brief?: unknown;
};

const FULL_PROJECT_CATEGORY_SET = new Set<string>(VARIANT_TEMPLATE_FULL_PROJECT_CATEGORIES);
const REVIEWED_FULL_PROJECT_BY_ID: Readonly<
  Record<string, { category: string; archiveSha256: string }>
> = VARIANT_TEMPLATE_REVIEWED_FULL_PROJECTS;
// Request boilerplate and negation operators carry no design evidence.
const SELECTION_STOP_WORDS = new Set(
  (
    "add and any app att avoid build bygg bygga choose create den det din do don dont en ett for from gor " +
    "ha hej hello hemsida inga ingen inget inte jag like make mall med mig min my not och on our page " +
    "please prefer sajt ska skapa site som template the this till undvik use utan using valj alls detta bygge bygget " +
    "vill want web webbsida webbplats website with without anvand"
  ).split(" "),
);
// These occur throughout excerpts without describing theme or composition.
// Accent folding also turns Swedish "vår" into the JavaScript keyword "var".
const CODE_STOP_WORDS = new Set(
  "class const default export false function import let null return true undefined var".split(" "),
);

function readManifestTemplates(): ManifestTemplate[] {
  const templates = (blobManifestData as { templates?: unknown }).templates;
  if (!Array.isArray(templates)) return [];
  return templates.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const row = value as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id.trim() : "";
    const title = typeof row.title === "string" ? row.title.trim() : "";
    const category = typeof row.category === "string" ? row.category.trim() : "";
    const archiveUrl = typeof row.archiveUrl === "string" ? row.archiveUrl.trim() : "";
    const stillImageUrl = typeof row.stillImageUrl === "string" ? row.stillImageUrl.trim() : "";
    if (!id || !title || !category || !archiveUrl || !stillImageUrl) return [];
    return [
      {
        id,
        title,
        category,
        archiveUrl,
        archiveSha256: typeof row.archiveSha256 === "string" ? row.archiveSha256.trim() : null,
        stillImageUrl,
        previewFits: typeof row.previewFits === "boolean" ? row.previewFits : null,
      },
    ];
  });
}

const MANIFEST_TEMPLATES = readManifestTemplates();
const TEMPLATE_BY_ID = new Map(MANIFEST_TEMPLATES.map((template) => [template.id, template] as const));

/** Manifest metadata for a configured id, including disallowed categories. */
export function getVariantTemplateManifestMetadata(
  templateId: string,
): Pick<ManifestTemplate, "title" | "category" | "stillImageUrl" | "previewFits"> | null {
  const template = TEMPLATE_BY_ID.get(templateId);
  if (!template) return null;
  const { title, category, stillImageUrl, previewFits } = template;
  return { title, category, stillImageUrl, previewFits };
}

function isReviewedFullProjectTemplate(template: ManifestTemplate): boolean {
  const reviewed = REVIEWED_FULL_PROJECT_BY_ID[template.id];
  if (!reviewed || reviewed.category !== template.category) return false;
  return template.archiveSha256?.trim().toLowerCase() === reviewed.archiveSha256;
}

function isFullProjectTemplate(
  template: ManifestTemplate,
): template is ManifestTemplate & { category: VariantTemplateReferenceCategory } {
  return (
    FULL_PROJECT_CATEGORY_SET.has(template.category) || isReviewedFullProjectTemplate(template)
  );
}

/**
 * How a configured `sourceTemplateIds` entry relates to runtime selection.
 * Shared with the save-time validator so Backoffice and the integrity gate
 * cannot disagree about which ids are dead config.
 */
export type VariantTemplateCandidateEligibility =
  "unknown-template" | "never-selectable" | "eligible";

export function classifyVariantTemplateCandidate(
  templateId: string,
): VariantTemplateCandidateEligibility {
  const template = TEMPLATE_BY_ID.get(templateId);
  if (!template) return "unknown-template";
  return isFullProjectTemplate(template) ? "eligible" : "never-selectable";
}

type SelectionOptions = Pick<
  ResolveVariantTemplateInspirationOptions,
  "selectionContext" | "loadAddendum" | "searchCatalog"
>;

function normalizeWords(value: string): string {
  return (
    value
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(" ");
}

function selectionTokens(words: string): Set<string> {
  return new Set(
    words
      .split(" ")
      .filter((token) =>
        (token.length >= 3 || token === "ai") && !SELECTION_STOP_WORDS.has(token) && !CODE_STOP_WORDS.has(token),
      )
      .map((token) => token
        .replace(/^(?:restaurang(?:en|er|erna)?|restaurants)$/u, "restaurant")
        .replace(/^(?:meny(?:n|er|erna)?|menus)$/u, "menu")),
  );
}

const NEGATIVE_SELECTION_KEYS = new Set(["avoid", "avoidpatterns", "antipatterns"]);
// Photo subjects, search queries and alt text describe the picture, not
// the site's design. Keep the imagery style keywords available for ranking.
const PHOTO_CONTENT_KEYS = new Set(["suggestedSubjects", "openingPhotoQuery", "altTextRules"]);

function collectSelectionSignals(context: VariantTemplateSelectionContext | undefined) {
  const positive: string[] = [];
  const negative: string[] = [];
  let remaining = 16_000;
  function collect(text: string, excluded: boolean) {
    text = text.slice(0, remaining);
    remaining -= text.length;
    if (excluded) {
      negative.push(normalizeWords(text));
      return;
    }
    // The shared negation windows already understand "men/but" and imperative
    // clauses after commas. Template requests also coordinate explicit choices.
    const clauses = text
      .replace(/[’‘]/g, "'")
      .replace(
        /(?<![\p{L}\p{N}_])(?:never|aldrig|instead of|rather than|istället för|i stället för|hellre än)(?![\p{L}\p{N}_])/giu,
        "avoid",
      )
      .split(/(?:,\s*|\s+(?:och|and)\s+)(?=(?:använd|välj|föredra|use|choose|prefer)\b)/iu);
    for (const clause of clauses) {
      let start = 0;
      for (const range of negatedWindowRanges(clause)) {
        if (range.start > start) positive.push(normalizeWords(clause.slice(start, range.start)));
        negative.push(normalizeWords(clause.slice(range.start, range.end)));
        start = Math.max(start, range.end);
      }
      if (start < clause.length) positive.push(normalizeWords(clause.slice(start)));
    }
  }
  function visit(value: unknown, depth: number, excluded: boolean, parentKey?: string) {
    if (depth > 4 || remaining <= 0 || value == null) return;
    if (typeof value === "string") {
      collect(value.slice(0, 1000), excluded);
    } else if (Array.isArray(value)) {
      for (const item of value.slice(0, 24)) visit(item, depth + 1, excluded);
    } else if (typeof value === "object") {
      for (const [key, item] of Object.entries(value).slice(0, 40)) {
        if (parentKey === "imagery" && PHOTO_CONTENT_KEYS.has(key)) continue;
        visit(item, depth + 1, excluded || NEGATIVE_SELECTION_KEYS.has(key.toLowerCase()), key);
      }
    }
  }
  if (context?.prompt) collect(context.prompt.slice(0, 8000), false);
  visit(context?.brief, 0, false);
  return { positive, negative };
}

// Attribute an entire known name to its own candidate. For example, rejecting
// "Shadcn Dashboard" should leave "Simple dashboard" available.
function matchTemplateNames(clauses: string[], names: { id: string; title: string }[]) {
  const named = new Set<string>();
  const remaining = clauses.map((clause) => {
    let words = ` ${clause} `;
    for (const { id, title } of names) {
      for (const phrase of [title, id.toLowerCase()]) {
        const padded = ` ${phrase} `;
        if (words.includes(padded)) {
          named.add(id);
          words = words.replaceAll(padded, " ");
        }
      }
    }
    // Keep multiword cues within their own clause. Plain Swedish "glas"
    // can just be a drinking glass.
    return words.replace(/ (?:frostat|flytande) glas(?= )/gu, " glaseffekt");
  });
  return { named, tokens: selectionTokens(remaining.join(" ")) };
}

const TEMPLATE_TERMS = new Set([
  "mall",
  "mallar",
  "inspirationsmall",
  "inspirationsmallar",
  "mallinspiration",
  "template",
  "templates",
  "inspiration",
]);

function rejectsAllTemplates(clause: string): boolean {
  const words = clause
    .split(" ")
    .filter(
      (word) => TEMPLATE_TERMS.has(word) || (word.length >= 3 && !SELECTION_STOP_WORDS.has(word)),
    );
  return words.length > 0 && words.every((word) => TEMPLATE_TERMS.has(word));
}

// Search aliases normalize the original Swedish request against the English
// gallery and excerpts. Each alias denotes a single visual characteristic.
const MOTIF_ALIASES: readonly [RegExp, string][] = [
  [/^(?:tra(?:yta|material)?|bjork(?:tra)?|ektra|virke|wooden|timber)$/u, "wood"],
  [/^(?:vav(?:stol|ning)|linnevarp|solvoga|weave|woven)$/u, "weaving"],
  [/^(?:sfar(?:er|en)?|klot(?:et)?|globe)$/u, "sphere"],
  [/^(?:skroll\p{L}*|scroll\p{L}*)$/u, "scroll"],
  [/^(?:n[aä]rbild\p{L}*|makrofoto|closeup)$/u, "closeup"],
  [/^(?:glaseffekt(?:en|er|erna)?|glaspanel(?:en|er|erna)?|glasdesign|glass|glassmorphism|glassmorphic|glassy|glass?morfism\p{L}*)$/u, "glass"],
  [/^(?:skuggprogram|shaders?)$/u, "shader"],
  [/^(?:videor|videoklipp|filmklipp|video)$/u, "video"],
  [/^(?:brutalism|brutalist\p{L}*)$/u, "brutalist"],
  [/^(?:typografi|typography)$/u, "typography"],
];
const CURATED_MOTIFS: Readonly<Record<string, { archiveSha256: string; terms: readonly string[] }>> = {
  // Full project evidence supplements the bounded excerpts.
  "0brPGNpjNkt": {
    archiveSha256: "4371d23e550ca1c2b23c1074ae78ffa87e11e163fa9ad8935db8b9bb3c26dedd",
    terms: ["brutalist", "sphere", "scroll", "typography"],
  },
  ezmvVsZJxz8: {
    archiveSha256: "076e9a177173f5a831471d2a209a7be50c489a347034dc72ac1145c6eaaa6b01",
    terms: ["glass", "shader", "video"],
  },
  iBPsMqPGRTZ: {
    archiveSha256: "31bf8a6ed33af5a8d10e6de895650b22916be3e491ed9836aed18b7f0f7d636d",
    terms: ["wood"],
  },
};

const GENERIC_CATALOG_TERMS = new Set(
  "about button business cards clean color contact content design features footer heading hero image landing layout modern page portfolio simple style system template website".split(" "),
);

// H08: words that occur in nearly every excerpt as code, not as design. Tailwind
// utilities ("Ring oss" met `focus-visible:ring` in 51 of 57 excerpts; a brief's
// "DM Serif Display" met `font-display`) never count as an excerpt match; a
// title can still match ("Bento Grid").
const EXCERPT_NOISE_TERMS = new Set(
  (
    "absolute accent apply auto background base between black block body bold border bottom button card " +
    "center col cols color colors container cursor dark display end fixed flex focus font foreground full " +
    "gap grid group hidden hover inline input inset items justify left light link max medium min mono muted " +
    "none outline overflow pointer primary relative right ring root rounded sans screen secondary serif " +
    "shadow size space span start sticky text top transition variant visible white width"
  ).split(" "),
);
// The section and component names every brief and every landing page share
// ("hero", "contact", "contact form"). They name a part of a page, not a
// template's look, so they match neither an excerpt nor a title ("Shaders
// Hero Section").
const SECTION_NAME_TERMS = new Set(
  (
    "about contact cta faq features footer form header hero home main nav navbar navigation pricing " +
    "section services sidebar testimonials"
  ).split(" "),
);

function motifTokens(tokens: Iterable<string>): Set<string> {
  const found = new Set<string>();
  for (const [pattern, term] of MOTIF_ALIASES) {
    for (const token of tokens) {
      if (!pattern.test(token)) continue;
      found.add(term);
      break;
    }
  }
  return found;
}

const catalogReferenceTokens = new Map<string, Set<string>>();

function referenceTokensFor(
  id: string,
  excerpts: readonly VariantTemplateStructuralReference[],
  cache: boolean,
) {
  const cached = cache ? catalogReferenceTokens.get(id) : undefined;
  if (cached) return cached;
  const tokens = selectionTokens(normalizeWords(excerpts.map((ref) => `${ref.path} ${ref.excerpt}`).join(" ")));
  if (cache) catalogReferenceTokens.set(id, tokens);
  return tokens;
}

/** Decide once for runtime and the atlas. Archive size breaks relevance ties
 * because inspiration consumes only a still and SHA-bound excerpts. */
export function decideVariantTemplateReference(
  variant: Pick<ScaffoldVariant, "sourceTemplateIds"> | null | undefined,
  options: SelectionOptions = {},
): VariantTemplateSelectionDecision {
  const signals = collectSelectionSignals(options.selectionContext);
  if (signals.negative.some(rejectsAllTemplates)) {
    return {
      status: "abstained",
      reference: null,
      reason: "Prompten eller briefen väljer bort mallinspiration.",
    };
  }
  const loadAddendum = options.loadAddendum ?? resolveVariantTemplateAddendum;
  const eligible = (variant?.sourceTemplateIds ?? []).flatMap((id) => {
    const template = TEMPLATE_BY_ID.get(id);
    return template && isFullProjectTemplate(template) ? [template] : [];
  });
  const localIds = new Set(eligible.map(({ id }) => id));
  const catalog = options.searchCatalog && variant
    ? MANIFEST_TEMPLATES.filter(isFullProjectTemplate).filter(({ id }) => !localIds.has(id))
    : [];
  const names = [...eligible, ...catalog]
    .map(({ id, title }) => ({ id, title: normalizeWords(title) }))
    .sort((a, b) => b.title.length - a.title.length);
  const wanted = matchTemplateNames(signals.positive, names);
  const avoided = matchTemplateNames(signals.negative, names);
  const wantedMotifs = motifTokens(wanted.tokens);
  const avoidedMotifs = motifTokens(avoided.tokens);
  // An avoided glass word of any form vetoes the motif: a false veto costs little.
  if ([...avoided.tokens].some((token) => /^glas\p{L}*$/u.test(token))) avoidedMotifs.add("glass");
  const catalogTokens = [...wanted.tokens].filter(
    (token) => token.length >= 5 && !GENERIC_CATALOG_TERMS.has(token),
  );
  // With one active source no sibling can win on a chance word, so a single
  // excerpt word is enough there ("investment" for Skal Ventures).
  const soleSource = eligible.filter(({ id }) => loadAddendum(id).state !== "disabled").length === 1;
  function rankCandidate(template: (typeof eligible)[number], catalogCandidate: boolean) {
    const id = template.id;
    const addendum = loadAddendum(id);
    if (addendum.state === "disabled") return [];
    const name = normalizeWords(template.title);
    const titleTokens = selectionTokens(name);
    const named = wanted.named.has(id);
    const excerpts = addendum.structuralReferences ?? [];
    if (catalogCandidate && (addendum.state !== "hit" || !excerpts.length)) return [];
    const referenceTokens = referenceTokensFor(id, excerpts, !options.loadAddendum);
    const notes = CURATED_MOTIFS[id];
    const curated = notes && notes.archiveSha256 === template.archiveSha256 ? notes.terms : [];
    const templateMotifs = motifTokens([...titleTokens, ...referenceTokens]);
    for (const token of curated) templateMotifs.add(token);
    const conflict = avoided.named.has(id) ||
      [...titleTokens].some((token) => avoided.tokens.has(token)) ||
      [...avoidedMotifs].some((token) => templateMotifs.has(token));
    const matchedMotifs = [...wantedMotifs].filter((token) => templateMotifs.has(token));
    const catalogTitleHits = catalogCandidate ? catalogTokens.filter((token) => titleTokens.has(token)).length : 0;
    const catalogExcerptHits = catalogCandidate ? catalogTokens.filter((token) => referenceTokens.has(token)).length : 0;
    // Broad search requires a concrete motif, a named project, or multiple
    // distinctive terms backed by both the gallery title and frontend excerpts.
    if (catalogCandidate && !named && !matchedMotifs.length &&
      !(catalogTitleHits > 0 && catalogExcerptHits > 0 && catalogTitleHits + catalogExcerptHits > 2)) return [];
    let titleHits = 0;
    let excerptHits = 0;
    for (const token of catalogCandidate ? [] : wanted.tokens) {
      if (SECTION_NAME_TERMS.has(token)) continue;
      if (titleTokens.has(token)) {
        titleHits++;
      } else if (!EXCERPT_NOISE_TERMS.has(token) && referenceTokens.has(token)) {
        excerptHits++;
      }
    }
    // A single shared excerpt word is chance, not evidence (H08): without a
    // name, title hit or motif, require at least two distinct excerpt words,
    // unless the variant has a single active source.
    if (!named && !titleHits && !matchedMotifs.length && excerptHits < 2 && !soleSource) excerptHits = 0;
    let matches = (named ? 1 : 0) + titleHits + excerptHits;
    let score = titleHits * 8 + excerptHits * 2;
    matches += matchedMotifs.length + (catalogCandidate ? catalogTitleHits + catalogExcerptHits : 0);
    score += matchedMotifs.reduce((total, token) => total + (curated.includes(token) ? 8 : 3), 0) +
      (catalogCandidate ? catalogTitleHits * 3 + catalogExcerptHits : 0);
    return [
      {
        template,
        named,
        conflict,
        score,
        matches,
        state: addendum.state,
        hasExcerpts: excerpts.length > 0,
        catalogCandidate,
        motifMatches: matchedMotifs.length,
      },
    ];
  }
  const candidates = eligible.flatMap((template) => rankCandidate(template, false));
  const namedOutsideVariant = catalog.some(({ id }) => wanted.named.has(id) && !avoided.named.has(id));
  const localMatch = candidates.some((item) => !item.conflict &&
    (item.named || (wantedMotifs.size ? item.motifMatches === wantedMotifs.size : item.matches > 0)));
  const broadCandidates = namedOutsideVariant || (!localMatch && (wantedMotifs.size || catalogTokens.length > 1))
    ? catalog.flatMap((template) => rankCandidate(template, true))
    : [];
  const allCandidates = [...candidates, ...broadCandidates];
  if (!allCandidates.length) {
    return {
      status: "abstained",
      reference: null,
      reason: "Varianten saknar en tillåten, aktiv inspirationsmall.",
    };
  }
  const allowed = allCandidates.filter((item) => !item.conflict);
  if (!allowed.length) {
    return {
      status: "abstained",
      reference: null,
      reason: "Alla tillåtna mallar är uttryckligen bortvalda i prompten eller briefen.",
    };
  }
  const ranked = allowed.filter((item) => item.named || item.matches > 0);
  if (
    !ranked.length &&
    (wanted.tokens.size || wanted.named.size || avoided.tokens.size || avoided.named.size)
  ) {
    return {
      status: "abstained",
      reference: null,
      reason: "Ingen tillåten mall har en positiv träff i prompten eller briefen.",
    };
  }
  // With no informative context retain the existing preview-fit cohort, then
  // addendum preference and source order. Sorting preserves order on ties.
  const primary = allowed.filter((item) => item.template.previewFits !== false);
  const pool = ranked.length ? ranked : primary.length ? primary : allowed;
  pool.sort(
    (a, b) =>
      Number(b.named) - Number(a.named) ||
      (options.searchCatalog ? b.motifMatches - a.motifMatches : 0) ||
      b.score - a.score ||
      b.matches - a.matches ||
      Number(a.template.previewFits === false) - Number(b.template.previewFits === false) ||
      Number(b.hasExcerpts) - Number(a.hasExcerpts),
  );
  const winner = pool[0];
  const selected = winner.template;
  const cohort = selected.previewFits === false ? "preview-fallback" : "preview-fit";
  return {
    status: "selected",
    reason: winner.named
      ? "Mallen är namngiven i prompten eller briefen."
      : winner.catalogCandidate
        ? "En tillåten mall i katalogen matchar ett visuellt motiv."
      : winner.matches
        ? "Mallen matchar ord i prompten eller briefen."
        : "Utan särskilda önskemål används variantens standardval.",
    reference: {
      templateId: selected.id,
      title: selected.title,
      category: selected.category,
      archiveUrl: selected.archiveUrl,
      stillImageUrl: selected.stillImageUrl,
      selectionReason: `brief-ranked:candidates=${pool.length};matches=${winner.matches};addendum=${winner.state};cohort=${cohort}`,
    },
  };
}

export function selectVariantTemplateReference(
  variant: Pick<ScaffoldVariant, "sourceTemplateIds"> | null | undefined,
  options: SelectionOptions = {},
): VariantTemplateReference | null {
  return decideVariantTemplateReference(variant, options).reference;
}

/**
 * Resolve one selected template. A SHA-bound addendum is the only
 * inspiration source in the user-site hot path. `missing` / `stale` /
 * `invalid` stay silent (empty excerpts + still image) instead of
 * fetching the archive. Offline `templates:addenda` still reads ZIPs.
 */
function loadSelectedInspiration(
  selected: VariantTemplateReference,
  options: ResolveVariantTemplateInspirationOptions,
): VariantTemplateInspiration {
  const includeStructure = options.includeStructure ?? process.env.NODE_ENV !== "test";
  if (!includeStructure) return { ...selected, structuralReferences: [] };

  const addendum = (options.loadAddendum ?? resolveVariantTemplateAddendum)(selected.templateId);
  if (addendum.structuralReferences !== null) {
    return { ...selected, structuralReferences: addendum.structuralReferences };
  }

  if (addendum.state === "missing" || addendum.state === "stale" || addendum.state === "invalid") {
    warnVariantTemplateAddendumFallback(selected.templateId, addendum);
  }

  return { ...selected, structuralReferences: [] };
}

/** Materialize and receipt the same decision, including an explicit abstention. */
export function resolveVariantTemplateInspirationWithDecision(
  variant: Pick<ScaffoldVariant, "sourceTemplateIds"> | null | undefined,
  options: ResolveVariantTemplateInspirationOptions = {},
): { inspiration: VariantTemplateInspiration | null; decision: VariantTemplateDecisionReceipt } {
  const choice = decideVariantTemplateReference(variant, options);
  if (choice.status === "abstained") {
    return {
      inspiration: null,
      decision: { status: choice.status, templateId: null, reason: choice.reason },
    };
  }
  return {
    inspiration: loadSelectedInspiration(choice.reference, options),
    decision: {
      status: choice.status,
      templateId: choice.reference.templateId,
      reason: choice.reason,
    },
  };
}

export async function resolveVariantTemplateInspiration(
  variant: Pick<ScaffoldVariant, "sourceTemplateIds"> | null | undefined,
  options: ResolveVariantTemplateInspirationOptions = {},
): Promise<VariantTemplateInspiration | null> {
  return resolveVariantTemplateInspirationWithDecision(variant, options).inspiration;
}

/** Build review-safe metadata for the exact id already selected by runtime. */
export function getVariantTemplateReviewReference(templateId: string): {
  templateId: string;
  title: string;
  category: VariantTemplateReferenceCategory;
  addendumState: VariantTemplateAddendumResolution["state"];
  hasStructuralReferences: boolean;
} | null {
  const template = TEMPLATE_BY_ID.get(templateId);
  if (!template || !isFullProjectTemplate(template)) return null;
  const addendum = resolveVariantTemplateAddendum(templateId);
  return {
    templateId,
    title: template.title,
    category: template.category,
    addendumState: addendum.state,
    hasStructuralReferences: (addendum.structuralReferences?.length ?? 0) > 0,
  };
}

function stillImageExtension(url: string): string {
  try {
    const extension = posix.extname(new URL(url).pathname).toLowerCase();
    return [".png", ".jpg", ".jpeg", ".webp", ".gif"].includes(extension) ? extension : ".jpg";
  } catch {
    return ".jpg";
  }
}

export function buildVariantTemplateReferenceAttachments(
  inspiration: VariantTemplateInspiration | null | undefined,
): RequestAttachment[] {
  if (!inspiration?.stillImageUrl) return [];
  return [
    {
      type: "system_reference",
      url: inspiration.stillImageUrl,
      filename: `${inspiration.templateId}-style-reference${stillImageExtension(
        inspiration.stillImageUrl,
      )}`,
      purpose: VARIANT_TEMPLATE_STYLE_REFERENCE_PURPOSE,
    },
  ];
}
