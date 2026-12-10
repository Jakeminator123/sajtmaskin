/**
 * «Skapa media», fliken Bild (etapp A1/A2): en bild ur kundens beskrivning,
 * sparad i mediebiblioteket.
 *
 * Modell och nivå, lästa i OpenAI:s egna dokument 2026-12-10:
 * - `gpt-image-2`, kvalitet `medium`. Bildguiden, avsnittet «Historical output
 *   costs»: $0,041 för 1536×1024 och 1024×1536, $0,053 för 1024×1024.
 *   `low` kostar $0,005–0,006 men är för grov för en bild kunden själv beställer.
 * - Images API (`POST /v1/images/generations`) har inget fält `service_tier`,
 *   och prissidan visar bara Standard och Batch för bildmodeller. Därför skickas
 *   inget tier-fält: anropet går alltid på Standard, aldrig på Fast.
 */
export const IMAGE_GENERATION_MODEL = "gpt-image-2";
export const IMAGE_GENERATION_QUALITY = "medium";
export const IMAGE_GENERATION_PROMPT_MAX_LENGTH = 1000;
export const IMAGE_GENERATION_MIME_TYPE = "image/webp";

export const IMAGE_GENERATION_FORMATS = ["landscape", "portrait", "square"] as const;
export type ImageGenerationFormat = (typeof IMAGE_GENERATION_FORMATS)[number];

export const IMAGE_GENERATION_SIZES: Record<ImageGenerationFormat, string> = {
  landscape: "1536x1024",
  portrait: "1024x1536",
  square: "1024x1024",
};

export const IMAGE_GENERATION_FORMAT_LABELS: Record<ImageGenerationFormat, string> = {
  landscape: "Liggande",
  portrait: "Stående",
  square: "Kvadrat",
};

export type ImageGenerationQuotes = Record<ImageGenerationFormat, number>;

export interface ImageGenerationMedia {
  id: string;
  url: string;
  filename: string;
  mimeType: string;
}

/** Ett ifyllt förslag (till exempel från Sajtagenten). Bär aldrig pris eller mandat. */
export interface ImageGenerationIntent {
  prompt: string;
  format?: ImageGenerationFormat;
}

export interface ImageGenerationOrder {
  projectId: string;
  prompt: string;
  format: ImageGenerationFormat;
  requestId: string;
  maxCredits: number;
}

export interface ImageGenerationsResponse {
  enabled: boolean;
  model: typeof IMAGE_GENERATION_MODEL;
  /** Krediter per format, med samma påslag som videons pris. */
  quotes: ImageGenerationQuotes;
}

export interface ImageGenerationResponse {
  image: ImageGenerationMedia;
  credits: number;
}

/** Filnamnet följer beställningen, så att ett nytt försök hittar samma bild. */
export function imageGenerationFilename(requestId: string): string {
  return "bild-" + requestId + ".webp";
}
