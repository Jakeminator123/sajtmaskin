import { createHash } from "node:crypto";
import { put } from "@vercel/blob";
import { FEATURES } from "@/lib/config";
import { IMAGE_GENERATION_MIME_TYPE, IMAGE_GENERATION_MODEL, type ImageGenerationFormat } from "@/lib/media/image-generation-contract";
import { generateOpenAiImage, getImageGenerationCredentials, ImageModerationError } from "@/lib/media/image-generation-provider";
import { getLlmUsageContext, recordLlmUsage } from "@/lib/observability/llm-usage";
import { buildBlobPath } from "@/lib/vercel/blob-service";
import { warnLog } from "@/lib/utils/debug";

/**
 * Etapp B1: en enkel AI-bild i öppningen när fotosökningen inte gav något foto.
 *
 * - Bakom `SAJTMASKIN_AI_OPENING_IMAGE` (av som standard) och kundens reglage
 *   «AI-bilder» (`imageGenerations`).
 * - `gpt-image-2`, kvalitet `low`: $0,005 för liggande och stående, $0,006 för
 *   kvadrat (OpenAI:s bildguide, «Historical output costs», 2026-12-10).
 * - Högst `MAX_AI_OPENING_IMAGES_PER_BUILD` bilder per finalize.
 * - Kostnaden skrivs i `llm_usage` (fas `image`) och ingår därför i byggets
 *   pris. Ingen egen kreditrad.
 * - Ett fel, en nekad beställning eller en tidsgräns ger reservytan som förut.
 * - Bilden ligger i finalizens kritiska väg: högst 45 s för bilden och 15 s
 *   för uppladdningen, gånger två bilder.
 */
export const MAX_AI_OPENING_IMAGES_PER_BUILD = 2;
export const AI_OPENING_IMAGE_QUALITY = "low";
export const AI_OPENING_IMAGE_TIMEOUT_MS = 45_000;
export const AI_OPENING_IMAGE_UPLOAD_TIMEOUT_MS = 15_000;

export type OpeningAiImageRequest = {
  subject: string;
  avoid?: string;
  mood?: string;
  width: number;
  height: number;
};
export type OpeningAiImage = (request: OpeningAiImageRequest) => Promise<{ url: string; query: string } | null>;

export function openingImageFormat(width: number, height: number): ImageGenerationFormat {
  const ratio = width / height;
  if (ratio > 1.15) return "landscape";
  if (ratio < 0.87) return "portrait";
  return "square";
}

/** Miljö, föremål och händer. Aldrig ansikten, personer i fokus, text eller märken. */
export function buildOpeningImagePrompt(request: OpeningAiImageRequest): string {
  const clean = (value: string | undefined) => (value ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return [
    "Photorealistic photo for the opening section of a small business website.",
    `Subject: ${clean(request.subject)}.`,
    clean(request.mood) && `Mood: ${clean(request.mood)}.`,
    "Show the place, objects or hands at work. No faces and no person as the main subject.",
    "No text, letters, signs, logos or brand names anywhere in the image.",
    clean(request.avoid) && `Avoid: ${clean(request.avoid)}.`,
    "Natural light, calm composition with room for a headline.",
  ].filter(Boolean).join(" ");
}

/**
 * Returnerar en bildskapare för ett bygge, eller `undefined` när flaggan,
 * reglaget eller nycklarna saknas. Skaparen kastar aldrig.
 */
export function createOpeningAiImage(input: {
  chatId?: string | null;
  imageGenerations?: boolean;
}): OpeningAiImage | undefined {
  if (!FEATURES.aiOpeningImage || input.imageGenerations !== true) return undefined;
  const credentials = getImageGenerationCredentials();
  if (!credentials) return undefined;
  let used = 0;

  return async (request) => {
    if (used >= MAX_AI_OPENING_IMAGES_PER_BUILD || !request.subject.trim()) return null;
    used += 1;
    const prompt = buildOpeningImagePrompt(request);
    const owner = getLlmUsageContext().userId ?? input.chatId ?? "build";
    const startedAt = Date.now();
    try {
      const image = await generateOpenAiImage(credentials.apiKey, {
        prompt,
        format: openingImageFormat(request.width, request.height),
        quality: AI_OPENING_IMAGE_QUALITY,
        userId: owner,
        signal: AbortSignal.timeout(AI_OPENING_IMAGE_TIMEOUT_MS),
      });
      // OpenAI har tagit betalt nu, så raden skrivs även om uppladdningen
      // fallerar: den behövs för avstämningen mot OpenAI. En bild som aldrig
      // når sidan skrivs med `ok: false`, och den raden räknas inte i kundens
      // pris (`buildGenerationQuote` hoppar över `ok === false`).
      const recordCost = (delivered: boolean) => recordLlmUsage({
        phase: "image",
        model: image.model,
        priceModel: IMAGE_GENERATION_MODEL,
        usage: { inputTokens: image.usage.inputTokens, outputTokens: image.usage.outputTokens },
        durationMs: Date.now() - startedAt,
        ...(!delivered && { ok: false, errorCode: "blob_put_failed" }),
        meta: { kind: "opening-fallback", quality: AI_OPENING_IMAGE_QUALITY, delivered },
      });
      const digest = createHash("sha256").update(image.bytes).digest("hex").slice(0, 32);
      const path = buildBlobPath("builds", `oppning-${digest}.webp`, {
        projectId: input.chatId ?? "chat",
        category: "ai-images",
      });
      let blob: Awaited<ReturnType<typeof put>>;
      try {
        blob = await put(path, Buffer.from(image.bytes), {
          access: "public",
          token: credentials.blobToken,
          contentType: IMAGE_GENERATION_MIME_TYPE,
          addRandomSuffix: false,
          allowOverwrite: true,
          abortSignal: AbortSignal.timeout(AI_OPENING_IMAGE_UPLOAD_TIMEOUT_MS),
        });
      } catch (error) {
        recordCost(false);
        throw error;
      }
      recordCost(true);
      return { url: blob.url, query: request.subject };
    } catch (error) {
      warnLog("images", "AI opening image unavailable, keeping the fallback", {
        reason: error instanceof ImageModerationError ? "moderation_blocked" : "failed",
      });
      return null;
    }
  };
}
