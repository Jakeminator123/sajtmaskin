import { DEFAULT_INIT_BUILD_CHOICES, type InitHeroChoice } from "@/lib/builder/init-build-choices";
import type { GuidedBuildInput } from "@/lib/builder/guided-build-handoff";
import { PREVIEW_BACKDROP_VIDEO_SOURCES } from "@/lib/builder/preview-backdrop-media";
import { ROSA_ADVICE_OPTIONS } from "@/lib/openclaw/alina-rosa-options";
import type { SiteKind, SiteVersion } from "./mock-data";

export type RosaAdviceAccess = "offline" | "guest" | "available";
export type GuideStage = "scaffold" | "dossiers" | "variant";
export type Structure = (typeof ROSA_ADVICE_OPTIONS.scaffold)[number];
export type Feature = (typeof ROSA_ADVICE_OPTIONS.dossiers)[number];
export type Look = "warm" | "minimal";
export type Hero = Exclude<InitHeroChoice, { kind: "none" }>;
export type Placement = Hero["placement"];
export type GuideDraft = {
  stage: GuideStage;
  structure: Structure;
  feature: Feature;
  extraFeatures: Feature[];
  look: Look;
  hero: Hero;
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
  "landing-page": "En sammanhängande sida",
  "base-nextjs": "Tre sidor med meny",
};
export const FEATURES: Record<Feature, string> = {
  "gallery-lightbox": "Bläddra bland bilder",
  "resend-contact-form": "Skicka en förfrågan",
  "calcom-booking": "Boka en tid",
};
export const LOOKS: Record<Look, string> = {
  warm: "Varm och personlig",
  minimal: "Ljus och avskalad",
};
export const DEMO_FILM = PREVIEW_BACKDROP_VIDEO_SOURCES.find(
  (item) => item.type === "video/mp4",
)!.src;

const PHOTO_IDS: Record<SiteKind, [string, string]> = {
  cafe: ["photo-1442512595331-e89e73853f31", "photo-1509042239860-f550ce710b93"],
  salon: ["photo-1560066984-138dadb4c035", "photo-1521590832167-7bcbfaa6381f"],
  craft: ["photo-1504148455328-c376907d081c", "photo-1455390582262-044cdead277a"],
};

export function demoPhotos(kind: SiteKind) {
  return PHOTO_IDS[kind].map(
    (id) => "https://images.unsplash.com/" + id + "?auto=format&fit=crop&w=1100&q=80",
  );
}

export function initialGuide(version: SiteVersion): GuideDraft {
  const { prompt } = version;
  const imageUrl = demoPhotos(version.content.kind)[0];
  const feature: Feature = /galleri|bilder|portfolio|arbetsprover/i.test(prompt)
    ? "gallery-lightbox"
    : /boka|bokning/i.test(prompt)
      ? "calcom-booking"
      : /kontakt|förfrågan|offert/i.test(prompt)
        ? "resend-contact-form"
        : "gallery-lightbox";
  return {
    stage: "scaffold",
    structure: /undersidor|flera sidor|tre sidor/i.test(prompt) ? "base-nextjs" : "landing-page",
    feature,
    extraFeatures: [],
    look: /minimal|avskal|stilren/i.test(prompt) ? "minimal" : "warm",
    hero: { kind: "image", placement: "before-title", url: imageUrl },
    mediaFrom: "catalog", placementFrom: "catalog",
    imageUrl,
    videoUrl: DEMO_FILM,
  };
}

type HeroSuggestion = import("@/lib/openclaw/alina-advice").AlinaHeroSuggestion;
export function applyHeroSuggestion(draft: GuideDraft, suggestion: HeroSuggestion): Partial<GuideDraft> {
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

export function selectedVariant(draft: GuideDraft) {
  return ROSA_ADVICE_OPTIONS.variant[draft.structure][draft.look === "warm" ? 0 : 1];
}

export function guideFeatures(draft: GuideDraft) {
  return [draft.feature, ...draft.extraFeatures];
}

export function guideOrder(prompt: string, draft: GuideDraft): GuidedBuildInput {
  const onePage = draft.structure === "landing-page";
  return {
    prompt,
    dossierIds: guideFeatures(draft),
    variantId: selectedVariant(draft),
    choices: {
      ...DEFAULT_INIT_BUILD_CHOICES,
      primaryDossierId: draft.feature,
      buildTarget: "website",
      siteType: onePage ? "landing" : "starter",
      pageCount: onePage ? 1 : 3,
      style: draft.look,
      tone: draft.look === "warm" ? "warm" : "professional",
      hero: draft.hero,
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
    return "/demo/builder?guide=rosa";
  }
  return "/demo/builder?guide=rosa&resume=" + token;
}

export function consumeGuideAfterLogin(
  token: string,
  origin: string,
): { prompt: string; draft: GuideDraft } | null {
  if (!/^[0-9a-f-]{36}$/i.test(token)) return null;
  const key = "rosa-login:" + token;
  try {
    const raw = window.sessionStorage.getItem(key);
    window.sessionStorage.removeItem(key);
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
    if (
      !Object.hasOwn(STAGE_LABELS, draft.stage) ||
      !Object.hasOwn(STRUCTURES, draft.structure) ||
      !Object.hasOwn(FEATURES, draft.feature) ||
      !Object.hasOwn(LOOKS, draft.look) ||
      !["catalog", "alina", "customer"].includes(draft.mediaFrom) ||
      !["catalog", "alina", "customer"].includes(draft.placementFrom)
    )
      return null;
    if (
      !(draft.hero?.kind === "image" || draft.hero?.kind === "video") ||
      !(draft.hero.placement === "before-title" || draft.hero.placement === "after-title")
    )
      return null;
    if (
      !Object.keys(PHOTO_IDS).some((kind) =>
        demoPhotos(kind as SiteKind).includes(draft.imageUrl),
      ) ||
      !playableVideoUrl(draft.videoUrl, origin) ||
      draft.hero.url !== (draft.hero.kind === "image" ? draft.imageUrl : draft.videoUrl)
    )
      return null;
    // Drafts saved before multi-select had a single main feature.
    const extras: unknown = draft.extraFeatures === undefined ? [] : draft.extraFeatures;
    if (!Array.isArray(extras) || new Set([draft.feature, ...extras]).size !== extras.length + 1 ||
        !extras.every((id) => typeof id === "string" && Object.hasOwn(FEATURES, id))) return null;
    return { prompt, draft: { ...draft, extraFeatures: extras } };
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
