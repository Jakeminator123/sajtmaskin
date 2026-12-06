import { DEFAULT_INIT_BUILD_CHOICES, type InitHeroChoice } from "@/lib/builder/init-build-choices";
import type { GuidedBuildInput } from "@/lib/builder/guided-build-choices";
import { PREVIEW_BACKDROP_VIDEO_SOURCES } from "@/lib/builder/preview-backdrop-media";
import { ROSA_ADVICE_OPTIONS } from "@/lib/openclaw/alina-rosa-options";
import type { SiteKind, SiteVersion } from "./mock-data";
import type { SiteType } from "./use-studio";
import { excludesPageImages, isTermFullyNegated } from "@/lib/builder/prompt-negation";
import { excludesImageGallery } from "@/lib/builder/follow-up-capability-detection";

export type RosaAdviceAccess = "offline" | "guest" | "available";
export type GuideStage = "scaffold" | "dossiers" | "variant";
export type Structure = keyof typeof ROSA_ADVICE_OPTIONS.variant | "auto";
export type Feature = (typeof ROSA_ADVICE_OPTIONS.dossiers)[number];
export type Look = "auto" | "warm" | "minimal";
export type Hero = Exclude<InitHeroChoice, { kind: "none" }>;
export type Placement = Hero["placement"];
export type GuideDraft = {
  target: SiteType;
  stage: GuideStage;
  structure: Structure;
  feature: Feature | "none";
  extraFeatures: Feature[];
  excludedFeatures: Feature[];
  look: Look;
  hero: InitHeroChoice;
  mediaFrom: "catalog" | "alina" | "customer";
  placementFrom: "catalog" | "alina" | "customer";
  imageUrl: string;
  videoUrl: string;
};

export const STAGE_LABELS = {
  scaffold: "Sidstruktur",
  dossiers: "Besökarfunktion",
  variant: "Utseende",
} as const;
export const STRUCTURES: Record<Structure, string> = {
  auto: "Låt byggaren välja struktur",
  "app-shell": "En appvy med en arbetsyta",
  "landing-page": "En sammanhängande sida",
  "base-nextjs": "Tre sidor med meny",
};
export const FEATURES: Record<GuideDraft["feature"], string> = {
  none: "Ingen av dessa funktioner",
  "gallery-lightbox": "Bläddra bland bilder",
  "resend-contact-form": "Skicka en förfrågan",
  "calcom-booking": "Boka en tid",
};
export const LOOKS: Record<Look, string> = {
  auto: "Låt byggaren välja stil",
  warm: "Varm och personlig",
  minimal: "Ljus och avskalad",
};
export const DEMO_FILM = PREVIEW_BACKDROP_VIDEO_SOURCES.find(
  (item) => item.type === "video/mp4",
)!.src;

const PHOTO_IDS: Record<Exclude<SiteKind, "custom">, [string, string]> = {
  cafe: ["photo-1442512595331-e89e73853f31", "photo-1509042239860-f550ce710b93"],
  salon: ["photo-1560066984-138dadb4c035", "photo-1521590832167-7bcbfaa6381f"],
  craft: ["photo-1504148455328-c376907d081c", "photo-1455390582262-044cdead277a"],
};

export function demoPhotos(kind: SiteKind) {
  // Older saved orders used the café catalog for ideas outside the three examples.
  return PHOTO_IDS[kind === "custom" ? "cafe" : kind].map(
    (id) => "https://images.unsplash.com/" + id + "?auto=format&fit=crop&w=1100&q=80",
  );
}

const featureTerms: Record<Feature, RegExp> = {
  "gallery-lightbox": /galleri|gallery|portfolio|arbetsprov/i,
  "calcom-booking": /boka|bokning|booking|appointment/i,
  "resend-contact-form": /kontakt|förfrågan|offert|contact(?: form)?/i,
};
const images = /\bbild(?:er|en|erna)?\b|\bfoton?\b|\b(?:photos?|images?|pictures?)\b/i;
const videos = /\b(?:video(?:s|n)?|film(?:en|er)?)\b/i;
const textOnly = /\b(?:textsida|textbaserad|text[- ]only|(?:enbart|endast|bara) text)\b/i;
const requested = (prompt: string, term: RegExp) => term.test(prompt) && !isTermFullyNegated(prompt, term);
const header = /sidhuvud|huvudmotiv|herobild|\bhero\b|(?:före|efter|ovanför|under|vid|above|below|before|after)\s+(?:huvud)?(?:rubrik|titel|the heading)/i;
const primaryAction = /huvud[- ]?(?:CTA|knapp(?:en)?|funktion(?:en)?)|(?:primär(?:a)?|primary|main)[- ]*(?:CTA|knapp(?:en)?|action|button)/i;

function explicitPrimaryFeature(clauses: string[], features: Feature[]) {
  for (const clause of clauses) {
    const cue = primaryAction.exec(clause);
    if (!cue || isTermFullyNegated(clause, primaryAction)) continue;
    const before = clause.slice(0, cue.index);
    const after = clause.slice(cue.index + cue[0].length);
    // "Bokning som huvudknapp" and "Huvudknappen ska boka en tid" name
    // the action on opposite sides of the cue.
    const named = /(?:^|\s)(?:som|vara|är|as|is)(?:\s+(?:den|vår|the))?\s*$/iu.test(before)
      ? before.split(/\s+(?:och|samt|and)\s+/iu).at(-1)
      : after.split(/\s+(?:och|samt|and)\s+/iu)[0];
    const matches = features.filter((id) => requested(named ?? "", featureTerms[id]));
    if (matches.length === 1) return matches[0];
  }
}

function guideIntent(prompt: string) {
  const clauses = prompt.split(/[.!?;\n]+|\s+(?:men|but)\s+|,\s*/i);
  const headerClauses = clauses.filter((clause) => header.test(clause));
  const elsewhere = clauses.filter((clause) => !header.test(clause)).join(". ");
  function mediaScope(term: RegExp) {
    const scoped = headerClauses.filter((clause) => term.test(clause));
    return (scoped.length ? scoped : clauses.filter((clause) =>
      !requested(clause, featureTerms["gallery-lightbox"]) && !/längre (?:ned|ner)|i galleriet/i.test(clause)
    )).join(". ");
  }
  const imageScope = mediaScope(images);
  const videoScope = mediaScope(videos);
  const image = requested(imageScope, images);
  const headerRejectsImages = isTermFullyNegated(headerClauses.join(". "), images);
  const withoutImages = headerRejectsImages || ((excludesPageImages(prompt) || requested(prompt, textOnly)) && !image);
  const video = requested(videoScope, videos);
  const medium = video ? videos : images;
  const placementClause = headerClauses.find((clause) => requested(clause, medium));
  let placement: Placement | undefined;
  if (placementClause && requested(placementClause, /\b(?:efter|under|below|after)\b/i)) placement = "after-title";
  else if (placementClause && requested(placementClause, /\b(?:före|ovanför|above|before)\b/i)) placement = "before-title";
  const noFeatures = isTermFullyNegated(prompt, /(?:besökar)?funktion(?:er)?\b|\bfeatures?\b/i);
  const excludedFeatures = ROSA_ADVICE_OPTIONS.dossiers.filter((id) => {
    if (noFeatures && !requested(prompt, featureTerms[id])) return true;
    return id === "gallery-lightbox" ? excludesImageGallery(prompt) : isTermFullyNegated(prompt, featureTerms[id]);
  });
  const allowed = ROSA_ADVICE_OPTIONS.dossiers.filter((id) => !excludedFeatures.includes(id));
  const requestedFeatures = allowed.filter((id) => requested(prompt, featureTerms[id]));
  const feature: GuideDraft["feature"] = explicitPrimaryFeature(clauses, requestedFeatures) ?? requestedFeatures.at(0)
    ?? (allowed.includes("gallery-lightbox") && requested(elsewhere, /\bbilder\b|\bphotos\b/i) ? "gallery-lightbox" : "none");
  const extraFeatures = requestedFeatures.filter((id) => id !== feature);
  return { video, image, withoutImages, placement, excludedFeatures, feature, extraFeatures };
}

export function initialGuide(version: SiteVersion, target: SiteType = "auto"): GuideDraft {
  const { prompt } = version;
  const imageUrl = demoPhotos(version.content.kind)[0];
  const { video, image, withoutImages, placement, excludedFeatures, feature, extraFeatures } = guideIntent(prompt);
  const position = placement ?? "before-title";
  const hero: InitHeroChoice = video ? { kind: "video", url: DEMO_FILM, placement: position }
    : withoutImages ? { kind: "none" } : { kind: "image", url: imageUrl, placement: position };
  return {
    target,
    stage: "scaffold",
    structure: target === "app" ? "app-shell" : requested(prompt, /undersidor|flera sidor|tre sidor/i) ? "base-nextjs" : target === "site" ? "landing-page" : "auto",
    feature,
    extraFeatures,
    excludedFeatures,
    look: requested(prompt, /minimal|avskal|stilren/i) ? "minimal" : requested(prompt, /\bvarm|personlig|mjuka färger/i) ? "warm" : "auto",
    hero,
    mediaFrom: withoutImages || video || image ? "customer" : "catalog",
    placementFrom: placement ? "customer" : "catalog",
    imageUrl,
    videoUrl: DEMO_FILM,
  };
}

type HeroSuggestion = import("@/lib/openclaw/alina-advice").AlinaHeroSuggestion;
export function applyHeroSuggestion(draft: GuideDraft, suggestion: HeroSuggestion): Partial<GuideDraft> {
  if (draft.hero.kind === "none") return {};
  const mediaOpen = draft.mediaFrom === "catalog";
  const positionOpen = draft.placementFrom === "catalog";
  const kind = mediaOpen ? suggestion.kind : draft.hero.kind;
  return {
    mediaFrom: mediaOpen ? "alina" : draft.mediaFrom,
    placementFrom: positionOpen ? "alina" : draft.placementFrom,
    hero: { kind, url: kind === "image" ? draft.imageUrl : draft.videoUrl,
      placement: positionOpen ? (suggestion.placement === "above" ? "before-title" : "after-title") : draft.hero.placement },
  };
}

export function visualVariants(draft: GuideDraft) {
  return ROSA_ADVICE_OPTIONS.variant[draft.structure === "auto" ? "landing-page" : draft.structure];
}
export function selectedVariant(draft: GuideDraft) {
  return draft.look === "auto" ? undefined : visualVariants(draft)[draft.look === "warm" ? 0 : 1];
}

export function guideFeatures(draft: GuideDraft) {
  return draft.feature === "none" ? [] : [draft.feature, ...draft.extraFeatures];
}

export function hasGuideHeroChoice(draft: GuideDraft) {
  return draft.hero.kind === "none" || draft.mediaFrom !== "catalog" || draft.placementFrom !== "catalog";
}

export function guideHeroMediaForAdvice(prompt: string, draft: GuideDraft): InitHeroChoice["kind"] | undefined {
  if (draft.mediaFrom !== "catalog") return draft.hero.kind;
  return isTermFullyNegated(prompt, videos) ? "image" : undefined;
}

export function guideOrder(prompt: string, draft: GuideDraft): GuidedBuildInput {
  const multi = draft.structure === "base-nextjs";
  const dossierIds = guideFeatures(draft);
  const excludedDossierIds = draft.excludedFeatures.filter((id) => !dossierIds.includes(id));
  return {
    prompt,
    dossierIds,
    ...(draft.structure !== "auto" && draft.look !== "auto" ? { variantId: selectedVariant(draft) } : {}),
    choices: {
      ...DEFAULT_INIT_BUILD_CHOICES,
      ...(excludedDossierIds.length ? { excludedDossierIds } : {}),
      ...(draft.feature === "none" ? {} : { primaryDossierId: draft.feature }),
      buildTarget: draft.target === "site" ? "website" : draft.target,
      siteType: draft.structure === "auto" ? "auto" : draft.target === "app" ? "appshell" : multi ? "starter" : "landing",
      pageCount: draft.structure === "auto" ? 0 : multi ? 3 : 1,
      style: draft.look,
      tone: draft.look === "auto" ? "auto" : draft.look === "warm" ? "warm" : "professional",
      ...(hasGuideHeroChoice(draft) ? { hero: draft.hero } : {}),
    },
  };
}

// The opaque history entry restores this tab’s sketch after reload or sign-in.
export function saveGuideForLogin(
  prompt: string,
  draft: GuideDraft,
  token = crypto.randomUUID() as string,
): string {
  const key = "rosa-login:" + token;
  try {
    window.sessionStorage.setItem(key, JSON.stringify({ prompt, draft, at: Date.now() }));
  } catch {
    return "/atlas/mall";
  }
  return "/atlas/mall?resume=" + token;
}

// Match the original, negation-blind default only when migrating drafts that
// predate target and exclusion tracking. A different saved choice was manual.
function legacyDefaultFeature(prompt: string): Feature {
  if (/galleri|bilder|portfolio|arbetsprover/i.test(prompt)) return "gallery-lightbox";
  if (/boka|bokning/i.test(prompt)) return "calcom-booking";
  if (/kontakt|förfrågan|offert/i.test(prompt)) return "resend-contact-form";
  return "gallery-lightbox";
}

export function readSavedGuide(
  token: string,
  origin: string,
): { prompt: string; draft: GuideDraft } | null {
  if (!/^[0-9a-f-]{36}$/i.test(token)) return null;
  const key = "rosa-login:" + token;
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const { at, prompt, draft } = JSON.parse(raw);
    if (
      !Number.isFinite(at) ||
      Date.now() - at > 60 * 60_000 ||
      typeof prompt !== "string" ||
      !prompt.trim() ||
      !draft
    )
      return null;
    if (draft.target === undefined) {
      if (draft.mediaFrom === undefined) draft.mediaFrom = draft.hero?.kind === "image" && draft.hero.url === draft.imageUrl ? "catalog" : "customer";
      if (draft.placementFrom === undefined) draft.placementFrom = draft.hero?.placement === "after-title" ? "customer" : "catalog";
    }
    if (
      !Object.hasOwn(STAGE_LABELS, draft.stage) ||
      !Object.hasOwn(STRUCTURES, draft.structure) ||
      !Object.hasOwn(FEATURES, draft.feature) ||
      !Object.hasOwn(LOOKS, draft.look) ||
      !["catalog", "alina", "customer"].includes(draft.mediaFrom) ||
      !["catalog", "alina", "customer"].includes(draft.placementFrom)
    )
      return null;
    const target = draft.target === undefined ? "site" : draft.target;
    if (!["app", "site", "auto"].includes(target) || (target === "app") !== (draft.structure === "app-shell")) return null;
    const noMedia = draft.hero?.kind === "none";
    if (noMedia ? Object.keys(draft.hero).length !== 1 : (
      !(draft.hero?.kind === "image" || draft.hero?.kind === "video") ||
      !(draft.hero.placement === "before-title" || draft.hero.placement === "after-title")
    )) return null;
    if (
      !Object.keys(PHOTO_IDS).some((kind) =>
        demoPhotos(kind as SiteKind).includes(draft.imageUrl),
      ) ||
      !playableVideoUrl(draft.videoUrl, origin) ||
      (!noMedia && draft.hero.url !== (draft.hero.kind === "image" ? draft.imageUrl : draft.videoUrl))
    )
      return null;
    // Drafts saved before multi-select had a single main feature.
    const extras: unknown = draft.extraFeatures === undefined ? [] : draft.extraFeatures;
    const excluded = draft.excludedFeatures ?? [];
    const validIds = (value: unknown): value is Feature[] => Array.isArray(value) && value.every((id) => ROSA_ADVICE_OPTIONS.dossiers.some((valid) => valid === id));
    if (!validIds(extras) || !validIds(excluded) || new Set([draft.feature, ...extras]).size !== extras.length + 1 ||
        (draft.feature === "none" && extras.length)) return null;
    if (draft.target === undefined) {
      const intent = guideIntent(prompt);
      if (draft.mediaFrom === "catalog" && intent.withoutImages) {
        draft.hero = intent.video ? { kind: "video", url: draft.videoUrl, placement: "before-title" } : { kind: "none" };
        draft.mediaFrom = "customer";
      }
      // Additional functions in these legacy drafts were always checked by the customer.
      if (draft.feature === legacyDefaultFeature(prompt) && intent.excludedFeatures.includes(draft.feature)) {
        draft.feature = intent.feature === "none" ? extras[0] ?? "none" : intent.feature;
      }
      return { prompt, draft: {
        ...draft, target, extraFeatures: extras.filter((id) => id !== draft.feature),
        excludedFeatures: intent.excludedFeatures.filter((id) => id !== draft.feature && !extras.includes(id)),
      } };
    }
    return { prompt, draft: { ...draft, target, extraFeatures: extras, excludedFeatures: excluded } };
  } catch {
    return null;
  }
}

// The demo CSP allows videos from the platform's public Blob store or this origin.
export function playableVideoUrl(value: string, origin: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (!url.hostname.endsWith(".public.blob.vercel-storage.com") && url.origin !== origin)
      return null;
    if (
      url.hostname === "localhost" ||
      !url.hostname.includes(".") ||
      /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}
