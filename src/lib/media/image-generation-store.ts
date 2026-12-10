import { and, asc, eq, gt, isNotNull, lte, sql } from "drizzle-orm";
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
/**
 * Kvitto på 0 krediter som bevisar att bilden sparades. Det skrivs i samma
 * transaktion som mediebiblioteksraden och finns kvar när bilden raderas, så
 * en levererad bild kan aldrig återbetalas.
 */
export const IMAGE_GENERATION_DELIVERED = "image_generation_delivered";
/** Klart över routens maxDuration (300 s): en levande beställning räknas aldrig som död. */
export const IMAGE_ORDER_STALE_MS = 10 * 60 * 1000;
/** Svepet läser bara en veckas dragningar, så frågan växer inte med hela historiken. */
export const IMAGE_ORDER_SWEEP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const REFUND_DESCRIPTION = "Återbetalning för misslyckad bildgenerering";
const DELIVERED_DESCRIPTION = "Bilden sparades i mediebiblioteket";

type LedgerExecutor = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type ImageReservation =
  | { kind: "new" }
  | { kind: "done"; image: ImageGenerationMedia; credits: number }
  | { kind: "refunded" }
  | { kind: "in_progress" }
  /** Beställningen levererades till en annan sajt än den som anges nu. */
  | { kind: "other_site" }
  /** Beställningen levererades, men bilden har tagits bort ur biblioteket. */
  | { kind: "removed" };

/** Leveransen hann inte före återbetalningen; bilden får inte sparas. */
export class ImageOrderSettledError extends Error {}

/** Same account lock as createTransaction: every ledger decision for one account is serial. */
async function lockAccount(tx: LedgerExecutor, userId: string) {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
}

async function ledgerRow(tx: LedgerExecutor, userId: string, type: string, requestId: string) {
  const [row] = await tx.select({ amount: transactions.amount }).from(transactions).where(and(
    eq(transactions.user_id, userId),
    eq(transactions.type, type),
    eq(transactions.idempotency_key, requestId),
  )).limit(1);
  return row;
}

/**
 * Drar krediterna före modellanropet, med beställnings-ID:t som
 * idempotensnyckel. Ett nytt försök med samma ID dras aldrig två gånger och
 * återbetalar aldrig något: det får den sparade bilden eller ett besked.
 * Döda beställningar återbetalas av {@link refundStaleImageGenerations}.
 */
export async function reserveImageGeneration(
  userId: string,
  order: ImageGenerationOrder,
  credits: number,
): Promise<ImageReservation> {
  return db.transaction(async (tx) => {
    await requireMediaUploadProject(userId, order.projectId, tx);
    // Taken before the lookup so two concurrent retries of one order cannot
    // both see "no debit yet".
    await lockAccount(tx, userId);

    const debit = await ledgerRow(tx, userId, IMAGE_GENERATION_DEBIT, order.requestId);
    if (debit) {
      if (await ledgerRow(tx, userId, IMAGE_GENERATION_DELIVERED, order.requestId)) {
        const [saved] = await tx.select({
          id: sql<string>`${mediaLibrary.id}::text`,
          url: mediaLibrary.blob_url,
          filename: mediaLibrary.original_name,
          mimeType: mediaLibrary.mime_type,
          projectId: mediaLibrary.project_id,
        }).from(mediaLibrary).where(and(
          eq(mediaLibrary.user_id, userId),
          eq(mediaLibrary.filename, imageGenerationFilename(order.requestId)),
        )).limit(1);
        if (!saved?.url) return { kind: "removed" };
        if (saved.projectId !== order.projectId) return { kind: "other_site" };
        const image = { id: saved.id, url: saved.url, filename: saved.filename, mimeType: saved.mimeType };
        return { kind: "done", image, credits: -debit.amount };
      }
      if (await ledgerRow(tx, userId, IMAGE_GENERATION_REFUND, order.requestId)) return { kind: "refunded" };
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

/**
 * Skrivs i mediebibliotekets transaktion. En beställning som redan
 * återbetalats får ingen bild: kastet rullar tillbaka biblioteksraden.
 */
export async function markImageGenerationDelivered(tx: LedgerExecutor, userId: string, requestId: string) {
  await lockAccount(tx, userId);
  if (await ledgerRow(tx, userId, IMAGE_GENERATION_REFUND, requestId)) {
    throw new ImageOrderSettledError("Image order was refunded before delivery");
  }
  await createTransaction(
    userId, IMAGE_GENERATION_DELIVERED, 0, DELIVERED_DESCRIPTION,
    undefined, undefined, { executor: tx, idempotencyKey: requestId },
  );
}

/** Återbetalar dragningen om bilden inte levererats. Samma nyckel gör det idempotent. */
async function refundUndelivered(tx: LedgerExecutor, userId: string, requestId: string): Promise<boolean> {
  await lockAccount(tx, userId);
  const debit = await ledgerRow(tx, userId, IMAGE_GENERATION_DEBIT, requestId);
  if (!debit || await ledgerRow(tx, userId, IMAGE_GENERATION_DELIVERED, requestId)) return false;
  await createTransaction(
    userId, IMAGE_GENERATION_REFUND, -debit.amount, REFUND_DESCRIPTION,
    undefined, undefined, { executor: tx, idempotencyKey: requestId },
  );
  return true;
}

/** `false` betyder att bilden redan levererats och att inget återbetalades. */
export async function refundImageGeneration(userId: string, requestId: string): Promise<boolean> {
  return db.transaction((tx) => refundUndelivered(tx, userId, requestId));
}

/**
 * Återbetalar beställningar vars funktion dog efter dragningen: dragningar
 * äldre än {@link IMAGE_ORDER_STALE_MS} utan leveranskvitto och utan
 * återbetalning. Körs av den befintliga reconcile-cronen.
 */
export async function refundStaleImageGenerations(now = new Date(), limit = 25) {
  const unsettled = sql`not exists (
    select 1 from ${transactions} as settled
    where settled.user_id = ${transactions.user_id}
      and settled.idempotency_key = ${transactions.idempotency_key}
      and settled.type in (${IMAGE_GENERATION_DELIVERED}, ${IMAGE_GENERATION_REFUND})
  )`;
  const candidates = await db.select({
    userId: transactions.user_id,
    requestId: transactions.idempotency_key,
  }).from(transactions).where(and(
    eq(transactions.type, IMAGE_GENERATION_DEBIT),
    isNotNull(transactions.idempotency_key),
    lte(transactions.created_at, new Date(now.getTime() - IMAGE_ORDER_STALE_MS)),
    gt(transactions.created_at, new Date(now.getTime() - IMAGE_ORDER_SWEEP_WINDOW_MS)),
    unsettled,
  )).orderBy(asc(transactions.created_at)).limit(limit);

  let refunded = 0;
  let errors = 0;
  for (const { userId, requestId } of candidates) {
    if (!requestId) continue;
    try {
      if (await refundImageGeneration(userId, requestId)) refunded += 1;
    } catch {
      errors += 1;
    }
  }
  return { checked: candidates.length, refunded, errors };
}
