import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mediaLibrary, transactions, users } from "@/lib/db/schema";
import { getMediaLibraryCounts, requireMediaUploadProject } from "@/lib/db/services/media";
import { createTransaction } from "@/lib/db/services/transactions";
import {
  imageGenerationFilename,
  type ImageGenerationMedia,
  type ImageGenerationOrder,
} from "./image-generation-contract";
import { ImageGenerationError } from "./image-generation-error";
import { MAX_MEDIA_IMAGES } from "./upload-limits";

export const IMAGE_GENERATION_DEBIT = "image_generation_usage";
export const IMAGE_GENERATION_REFUND = "image_generation_usage_refund";
/** Längre än routens maxDuration (300 s), så att en levande beställning aldrig räknas som död. */
export const IMAGE_ORDER_STALE_MS = 6 * 60 * 1000;
const REFUND_DESCRIPTION = "Återbetalning för misslyckad bildgenerering";

export type ImageReservation =
  | { kind: "new" }
  | { kind: "done"; image: ImageGenerationMedia; credits: number }
  | { kind: "refunded" }
  | { kind: "in_progress" };

/**
 * Drar krediterna före modellanropet, med beställnings-ID:t som
 * idempotensnyckel. Ett nytt försök med samma ID dras aldrig två gånger: det
 * får den sparade bilden, beskedet att den återbetalats eller att den pågår.
 */
export async function reserveImageGeneration(
  userId: string,
  order: ImageGenerationOrder,
  credits: number,
): Promise<ImageReservation> {
  return db.transaction(async (tx) => {
    await requireMediaUploadProject(userId, order.projectId, tx);
    // Same account lock as createTransaction, taken before the lookup so two
    // concurrent retries of one order cannot both see "no debit yet".
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const ledger = (type: string) => tx.select({
      amount: transactions.amount,
      createdAt: transactions.created_at,
    }).from(transactions).where(and(
      eq(transactions.user_id, userId),
      eq(transactions.type, type),
      eq(transactions.idempotency_key, order.requestId),
    )).limit(1);

    const [debit] = await ledger(IMAGE_GENERATION_DEBIT);
    if (debit) {
      const [saved] = await tx.select({
        id: sql<string>`${mediaLibrary.id}::text`,
        url: mediaLibrary.blob_url,
        filename: mediaLibrary.original_name,
        mimeType: mediaLibrary.mime_type,
      }).from(mediaLibrary).where(and(
        eq(mediaLibrary.user_id, userId),
        eq(mediaLibrary.project_id, order.projectId),
        eq(mediaLibrary.filename, imageGenerationFilename(order.requestId)),
      )).limit(1);
      if (saved?.url) return { kind: "done", image: { ...saved, url: saved.url }, credits: -debit.amount };
      const [refund] = await ledger(IMAGE_GENERATION_REFUND);
      if (refund) return { kind: "refunded" };
      // A request that outlived the route's maxDuration died before it could
      // refund. The retry settles it with the same idempotent refund.
      if (debit.createdAt && Date.now() - debit.createdAt.getTime() > IMAGE_ORDER_STALE_MS) {
        await createTransaction(
          userId, IMAGE_GENERATION_REFUND, -debit.amount, REFUND_DESCRIPTION,
          undefined, undefined, { executor: tx, idempotencyKey: order.requestId },
        );
        return { kind: "refunded" };
      }
      return { kind: "in_progress" };
    }

    // Quota before the debit; the library write re-checks it under its own lock.
    const { images } = await getMediaLibraryCounts(userId, order.projectId, tx);
    if (images >= MAX_MEDIA_IMAGES) {
      throw new ImageGenerationError(`Sajten har nått gränsen på ${MAX_MEDIA_IMAGES} bilder och logotyper.`, 400);
    }
    if (credits > order.maxCredits) {
      throw new ImageGenerationError("Priset har ändrats. Kontrollera priset och godkänn igen.", 409);
    }
    await createTransaction(
      userId, IMAGE_GENERATION_DEBIT, -credits, "Bildgenerering med OpenAI",
      undefined, undefined, { executor: tx, idempotencyKey: order.requestId, rejectIfNegative: true },
    );
    return { kind: "new" };
  }, { isolationLevel: "read committed" });
}

export async function refundImageGeneration(userId: string, requestId: string, credits: number) {
  await createTransaction(
    userId, IMAGE_GENERATION_REFUND, credits, REFUND_DESCRIPTION,
    undefined, undefined, { idempotencyKey: requestId },
  );
}
