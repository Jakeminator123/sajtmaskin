import { saveMediaLibraryItem } from "@/lib/db/services/media";
import {
  IMAGE_GENERATION_MIME_TYPE,
  IMAGE_GENERATION_QUALITY,
  imageGenerationFilename,
  type ImageGenerationOrder,
  type ImageGenerationResponse,
} from "./image-generation-contract";
import { ImageGenerationError } from "./image-generation-error";
import {
  cleanupGeneratedImage,
  generateOpenAiImage,
  ImageModerationError,
  InvalidImageOutputError,
  storeGeneratedImage,
} from "./image-generation-provider";
import {
  markImageGenerationDelivered,
  refundImageGeneration,
  reserveImageGeneration,
} from "./image-generation-store";
import { MediaUploadPolicyError } from "./upload-policy-error";

export const IMAGE_MODERATION_REFUNDED =
  "OpenAI:s innehållskontroll nekade bilden. Krediterna har återförts. Beskriv bilden på ett annat sätt.";
export const IMAGE_FAILED_REFUNDED = "Bilden kunde inte skapas. Krediterna har återförts.";
export const IMAGE_STORAGE_REFUNDED = "Bilden kunde inte sparas. Krediterna har återförts.";
export const IMAGE_ALREADY_REFUNDED = "Beställningen misslyckades och krediterna har återförts. Gör en ny beställning.";
export const IMAGE_IN_PROGRESS =
  "Beställningen är inte avslutad. Om den avbröts återförs krediterna automatiskt inom 15 minuter.";
export const IMAGE_OTHER_SITE = "Beställningen hör till en annan sajt. Gör en ny beställning.";
export const IMAGE_REMOVED = "Bilden från beställningen har redan sparats och sedan tagits bort. Gör en ny beställning.";

/** Taggen som märker bilden som AI-genererad i mediebiblioteket. */
export const AI_GENERATED_MEDIA_TAG = "ai-genererad";

/**
 * Beställ, skapa och spara en bild. Krediterna dras före anropet och betalas
 * tillbaka vid varje fel efter dragningen, också när OpenAI nekar bilden.
 */
export async function orderImageGeneration(
  userId: string,
  order: ImageGenerationOrder,
  credits: number,
  credentials: { apiKey: string; blobToken: string },
): Promise<ImageGenerationResponse> {
  const reservation = await reserveImageGeneration(userId, order, credits);
  if (reservation.kind === "done") return { image: reservation.image, credits: reservation.credits };
  if (reservation.kind === "refunded") throw new ImageGenerationError(IMAGE_ALREADY_REFUNDED, 409);
  if (reservation.kind === "in_progress") throw new ImageGenerationError(IMAGE_IN_PROGRESS, 423);
  if (reservation.kind === "other_site") throw new ImageGenerationError(IMAGE_OTHER_SITE, 409);
  if (reservation.kind === "removed") throw new ImageGenerationError(IMAGE_REMOVED, 409);

  const owner = { userId, projectId: order.projectId, filename: imageGenerationFilename(order.requestId) };
  let stored = false;
  try {
    const image = await generateOpenAiImage(credentials.apiKey, {
      prompt: order.prompt,
      format: order.format,
      quality: IMAGE_GENERATION_QUALITY,
      userId,
    });
    const blob = await storeGeneratedImage(credentials.blobToken, image.bytes, owner);
    stored = true;
    const item = await saveMediaLibraryItem(
      userId, blob.filename, blob.filename, blob.path, IMAGE_GENERATION_MIME_TYPE, blob.size, blob.url,
      order.projectId, order.prompt, [AI_GENERATED_MEDIA_TAG, image.model],
      // The delivery receipt commits with the library row, or neither does.
      (tx) => markImageGenerationDelivered(tx, userId, order.requestId),
    );
    return {
      image: { id: String(item.id), url: blob.url, filename: blob.filename, mimeType: IMAGE_GENERATION_MIME_TYPE },
      credits,
    };
  } catch (error) {
    // Delivered orders are never refunded and their Blob stays; the retry
    // returns the saved image.
    if (!await refundImageGeneration(userId, order.requestId)) throw error;
    if (stored) {
      try {
        await cleanupGeneratedImage(credentials.blobToken, owner);
      } catch {
        console.error("[ImageGeneration] Unbound Blob cleanup failed");
      }
    }
    if (error instanceof ImageModerationError) throw new ImageGenerationError(IMAGE_MODERATION_REFUNDED, 422);
    if (error instanceof MediaUploadPolicyError) {
      throw new ImageGenerationError(error.message + " Krediterna har återförts.", 400);
    }
    if (stored || error instanceof InvalidImageOutputError) {
      throw new ImageGenerationError(IMAGE_STORAGE_REFUNDED, 502);
    }
    throw new ImageGenerationError(IMAGE_FAILED_REFUNDED, 502);
  }
}
