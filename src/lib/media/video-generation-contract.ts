export { parseMediaLibraryId as parseVideoGenerationMediaId } from "./media-library-id";

export const MAX_GENERATED_VIDEO_BYTES = 32 * 1024 * 1024;
export const VIDEO_GENERATION_PROMPT_MAX_LENGTH = 1000;

/**
 * Runway-modellerna kunden kan välja i fliken Video (ägarbeslut 2026-12-10:
 * ett eller flera alternativ ur Runways register, och video ska gå att
 * beställa utan startbild). Längd och format följer Runways API-referens
 * (docs.dev.runwayml.com/api, `X-Runway-Version: 2024-11-06`):
 * - `gen4_turbo` finns bara för image_to_video och kräver en startbild.
 * - `veo3.1_fast`, `gen4.5` och `grok_imagine_1_5_lite` finns för både
 *   text_to_video och image_to_video, så en startbild är valfri.
 * Priset per sekund ägs av `video-generation-cost.ts`.
 */
export const VIDEO_GENERATION_MODELS = [
  "gen4_turbo", "veo3.1_fast", "gen4.5", "grok_imagine_1_5_lite",
] as const;
export type VideoGenerationModel = (typeof VIDEO_GENERATION_MODELS)[number];

export interface VideoGenerationOption {
  label: string;
  description: string;
  durationSeconds: number;
  requiresSourceImage: boolean;
}

export const VIDEO_GENERATION_OPTIONS: Record<VideoGenerationModel, VideoGenerationOption> = {
  gen4_turbo: {
    label: "Gen-4 Turbo",
    description: "Kräver en startbild.",
    durationSeconds: 5,
    requiresSourceImage: true,
  },
  "veo3.1_fast": {
    label: "Veo 3.1 Fast",
    description: "Standard. Fungerar med eller utan startbild.",
    durationSeconds: 4,
    requiresSourceImage: false,
  },
  "gen4.5": {
    label: "Gen-4.5",
    description: "Högre kvalitet. Fungerar med eller utan startbild.",
    durationSeconds: 5,
    requiresSourceImage: false,
  },
  grok_imagine_1_5_lite: {
    label: "Grok Imagine 1.5 Lite",
    description: "Billigast. Fungerar med eller utan startbild.",
    durationSeconds: 5,
    requiresSourceImage: false,
  },
};

/**
 * Standardvalet efter kundens underlag. Det är inte längre det billigaste
 * alternativet (Grok Imagine 1.5 Lite är billigare); kunden väljer det själv.
 */
export const VIDEO_GENERATION_IMAGE_MODEL: VideoGenerationModel = "gen4_turbo";
export const VIDEO_GENERATION_TEXT_MODEL: VideoGenerationModel = "veo3.1_fast";

export function isVideoGenerationModel(value: unknown): value is VideoGenerationModel {
  return typeof value === "string" && (VIDEO_GENERATION_MODELS as readonly string[]).includes(value);
}

export function defaultVideoGenerationModel(hasSourceImage: boolean): VideoGenerationModel {
  return hasSourceImage ? VIDEO_GENERATION_IMAGE_MODEL : VIDEO_GENERATION_TEXT_MODEL;
}

export const VIDEO_GENERATION_SOURCE_MIME_TYPES: readonly string[] = [
  "image/png", "image/jpeg", "image/jpg", "image/webp",
];

export type VideoGenerationStatus = "pending" | "processing" | "succeeded" | "failed";

export interface VideoGenerationQuote {
  /** Pris utan startbild. För en modell som kräver startbild: priset med den. */
  credits: number;
  /** Pris med startbild; högre när Runway tar betalt för startbilden. */
  creditsWithSourceImage: number;
  durationSeconds: number;
  model: VideoGenerationModel;
  requiresSourceImage: boolean;
}

/** Priset kunden godkänner för en order med eller utan startbild. */
export function videoQuoteCredits(quote: VideoGenerationQuote, hasSourceImage: boolean): number {
  return hasSourceImage ? quote.creditsWithSourceImage : quote.credits;
}

export interface VideoGenerationMedia {
  id: string;
  url: string;
  filename: string;
  mimeType: string;
}

export interface VideoGenerationJob {
  id: string;
  projectId: string;
  status: VideoGenerationStatus;
  credits: number;
  media?: VideoGenerationMedia;
  error?: string;
}

export interface VideoGenerationOrder {
  projectId: string;
  /** Utan startbild skapas videon från bara beskrivningen (text till video). */
  sourceMediaId?: string;
  /** Saknas den väljer servern `defaultVideoGenerationModel`. */
  model?: VideoGenerationModel;
  prompt: string;
  requestId: string;
  maxCredits: number;
}

export interface VideoGenerationsResponse {
  enabled: boolean;
  /** Ett pris per alternativ i `VIDEO_GENERATION_MODELS`, i samma ordning. */
  quotes: VideoGenerationQuote[];
  jobs: VideoGenerationJob[];
}

export interface VideoGenerationResponse {
  job: VideoGenerationJob;
}
