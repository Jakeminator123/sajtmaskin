import { asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { kostnadsfriMailEvents, kostnadsfriMailSuppressions as suppressions } from "@/lib/db/schema";
import type {
  KostnadsfriSuppression,
  KostnadsfriSuppressionSource,
} from "@/lib/kostnadsfri/mail-register-contract";
import { kostnadsfriSuppressionKey } from "@/lib/kostnadsfri/unsubscribe";
import { assertDbConfigured } from "./shared";

/**
 * Spärrlistan per mejladress för kostnadsfri-utskicken
 * (`kostnadsfri_mail_suppressions`, ägarbeslut 2026-12-14). Adressen är nyckeln,
 * så en spärr gäller oavsett vilket företag (slug) ett senare mejl gäller och
 * också när företagsraden saknas. Raderna skrivs aldrig över och tas inte bort
 * av koden.
 *
 * Alla funktioner kastar vid DB-fel, också när tabellen saknas för att
 * migreringen inte är körd. Anroparna avgör vad som händer då: läsningen i
 * registret svarar `available: false`, och avregistreringen faller tillbaka på
 * företagsraden.
 */

/** Läs- och skrivytan som behövs; testet mot riktig Postgres ger en egen anslutning. */
type SuppressionExecutor = Pick<typeof db, "select" | "insert">;

function toSuppression(row: typeof suppressions.$inferSelect): KostnadsfriSuppression {
  return { email: row.email, suppressedAt: new Date(row.suppressed_at).toISOString(), source: row.source };
}

/**
 * Lägger adressen på listan. Finns den redan ändras inget och den första
 * spärren lämnas tillbaka (`created: false`). En tidpunkt i framtiden sparas
 * som nu. Returnerar null när värdet inte kan vara en adress.
 */
export async function suppressKostnadsfriEmail(
  input: { email: string; source: KostnadsfriSuppressionSource; at?: Date },
  executor: SuppressionExecutor = db,
): Promise<(KostnadsfriSuppression & { created: boolean }) | null> {
  assertDbConfigured();
  const email = kostnadsfriSuppressionKey(input.email);
  if (!email) return null;
  const now = new Date();
  const at = input.at && !Number.isNaN(input.at.getTime()) && input.at <= now ? input.at : now;
  const inserted = await executor
    .insert(suppressions)
    .values({ email, suppressed_at: at, source: input.source })
    .onConflictDoNothing({ target: suppressions.email })
    .returning();
  if (inserted[0]) return { ...toSuppression(inserted[0]), created: true };
  const existing = await executor.select().from(suppressions).where(eq(suppressions.email, email)).limit(1);
  // The insert was a no-op, so the row exists unless the owner removed it in between.
  return existing[0] ? { ...toSuppression(existing[0]), created: false } : null;
}

/**
 * Adressen som ett registrerat mejl skickades till, eller null när mejl-id:t
 * inte finns. Ett «nej tack» kan komma från en annan adress än den vi
 * skickade till (en info@-adress som vidarebefordras), och då ska också
 * mottagaradressen spärras.
 */
export async function findKostnadsfriMailRecipient(
  messageId: string,
  executor: Pick<typeof db, "select"> = db,
): Promise<string | null> {
  assertDbConfigured();
  const rows = await executor
    .select({ recipient: kostnadsfriMailEvents.recipient })
    .from(kostnadsfriMailEvents)
    .where(eq(kostnadsfriMailEvents.message_id, messageId))
    .limit(1);
  return rows[0]?.recipient ?? null;
}

/** Spärrarna för just de här adresserna, med den normaliserade adressen som nyckel. */
export async function findKostnadsfriSuppressions(
  emails: readonly (string | null | undefined)[],
  executor: SuppressionExecutor = db,
): Promise<Map<string, KostnadsfriSuppression>> {
  assertDbConfigured();
  const keys = [...new Set(emails.flatMap((email) => kostnadsfriSuppressionKey(email) ?? []))];
  if (keys.length === 0) return new Map();
  const rows = await executor.select().from(suppressions).where(inArray(suppressions.email, keys));
  return new Map(rows.map((row) => [row.email, toSuppression(row)]));
}

/** Spärren för en adress, eller null. */
export async function getKostnadsfriSuppression(
  email: string | null | undefined,
  executor: SuppressionExecutor = db,
): Promise<KostnadsfriSuppression | null> {
  const key = kostnadsfriSuppressionKey(email);
  if (!key) return null;
  return (await findKostnadsfriSuppressions([key], executor)).get(key) ?? null;
}

/**
 * Hela listan, senaste spärren först, upp till `limit`. `complete: false`
 * betyder att taket klippte listan och att en adress kan saknas i svaret.
 */
export async function listKostnadsfriSuppressions(
  limit: number,
  executor: SuppressionExecutor = db,
): Promise<{ addresses: KostnadsfriSuppression[]; complete: boolean }> {
  assertDbConfigured();
  const rows = await executor
    .select()
    .from(suppressions)
    .orderBy(desc(suppressions.suppressed_at), asc(suppressions.email))
    .limit(limit + 1);
  return { addresses: rows.slice(0, limit).map(toSuppression), complete: rows.length <= limit };
}
