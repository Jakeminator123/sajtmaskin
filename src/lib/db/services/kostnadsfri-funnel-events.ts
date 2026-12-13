import { and, desc, eq, gt, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  engineGenerationLogs,
  engineVersions,
  kostnadsfriFunnelEvents as funnel,
  kostnadsfriMailEvents as mail,
} from "@/lib/db/schema";
import { isInviteSlug } from "@/lib/kostnadsfri/analytics-paths";
import {
  FUNNEL_VISIT_ID_RE,
  KOSTNADSFRI_FUNNEL_RETENTION_DAYS,
  funnelEventValue,
  isKostnadsfriFunnelEvent,
  kostnadsfriFunnelEnv,
  type KostnadsfriFunnelEnv,
  type KostnadsfriFunnelEvent,
} from "@/lib/kostnadsfri/funnel-events";
import { assertDbConfigured } from "./shared";

/**
 * Skriv- och lässidan för trattloggen `kostnadsfri_funnel_events` (se
 * `src/lib/kostnadsfri/funnel-events.ts` för vokabulären). Läsningen grupperar
 * i SQL per besök och använder samma verifierade join som stegen i
 * `page_views`: mejl-id:t räknas bara när det är ett accepterat mejl för samma
 * slug och raden skrevs när eller efter att mejlservern accepterade det.
 */

const MAIL_ID = /^[a-f0-9]{32}$/;

export type KostnadsfriFunnelEventInput = {
  slug: string;
  /** Serververifierat mejl-id eller null. Aldrig ett värde ur en header. */
  messageId: string | null;
  visitId: string | null;
  event: KostnadsfriFunnelEvent;
  value?: number | null;
};

type FunnelWriter = Pick<typeof db, "insert">;

/**
 * Skriver händelserna i ett anrop. Ogiltiga rader (okänd händelse, fel slug-
 * eller id-form) hoppas över i stället för att fälla hela omgången. Returnerar
 * antalet sparade rader. Kastar vid DB-fel; anroparna sväljer det, så att en
 * trasig trattlogg aldrig stoppar länken, sidan eller byggaren.
 */
export async function recordKostnadsfriFunnelEvents(
  rows: readonly KostnadsfriFunnelEventInput[],
  writer: FunnelWriter = db,
): Promise<number> {
  assertDbConfigured();
  const env = kostnadsfriFunnelEnv(process.env.VERCEL_ENV);
  const values = rows.flatMap((row) => {
    if (!isInviteSlug(row.slug) || !isKostnadsfriFunnelEvent(row.event)) return [];
    if (row.messageId !== null && !MAIL_ID.test(row.messageId)) return [];
    if (row.visitId !== null && !FUNNEL_VISIT_ID_RE.test(row.visitId)) return [];
    return [{
      slug: row.slug,
      message_id: row.messageId,
      visit_id: row.visitId,
      event: row.event,
      value: funnelEventValue(row.event, row.value),
      env,
    }];
  });
  if (values.length === 0) return 0;
  await writer.insert(funnel).values(values);
  return values.length;
}

/** Tak för antalet grupper per läsning. Över det är talen en undre gräns (`complete=false`). */
export const KOSTNADSFRI_FUNNEL_GROUP_LIMIT = 50_000;

/** En grupp: samma slug, händelse, besök, miljö och verifierade mejl. */
export type KostnadsfriFunnelFact = {
  slug: string;
  event: KostnadsfriFunnelEvent;
  visitId: string | null;
  env: KostnadsfriFunnelEnv;
  /** Det accepterade mejlet för samma slug som raden pekar på; null = inget verifierat mejl-id. */
  messageId: string | null;
  firstAt: Date;
  rows: number;
  /** Största värdet i gruppen (ms), null när ingen rad bar ett. */
  maxValue: number | null;
};

function windowStart(days: number): Date {
  const start = new Date();
  start.setDate(start.getDate() - days);
  return start;
}

/** Grupperade fakta för perioden. Kastar vid DB-fel (t.ex. när migrationen inte är applicerad). */
export async function readKostnadsfriFunnelFacts(input: {
  days: number;
  limit?: number;
}): Promise<{ facts: KostnadsfriFunnelFact[]; complete: boolean }> {
  assertDbConfigured();
  const limit = input.limit ?? KOSTNADSFRI_FUNNEL_GROUP_LIMIT;
  const firstAt = sql<Date>`min(${funnel.created_at})`.mapWith(funnel.created_at);
  const rows = await db
    .select({
      slug: funnel.slug,
      event: funnel.event,
      visitId: funnel.visit_id,
      env: funnel.env,
      messageId: mail.message_id,
      firstAt,
      rows: sql<number>`count(*)`.mapWith(Number),
      maxValue: sql<number | null>`max(${funnel.value})`,
    })
    .from(funnel)
    .leftJoin(mail, and(
      eq(mail.message_id, funnel.message_id),
      eq(mail.slug, funnel.slug),
      eq(mail.outcome, "accepted"),
      gte(funnel.created_at, mail.smtp_accepted_at),
    ))
    .where(gt(funnel.created_at, windowStart(input.days)))
    .groupBy(funnel.slug, funnel.event, funnel.visit_id, funnel.env, mail.message_id)
    .orderBy(desc(sql`min(${funnel.created_at})`))
    .limit(limit + 1);
  const facts: KostnadsfriFunnelFact[] = [];
  for (const row of rows.slice(0, limit)) {
    if (!isKostnadsfriFunnelEvent(row.event)) continue;
    facts.push({
      slug: row.slug,
      event: row.event,
      visitId: row.visitId,
      env: kostnadsfriFunnelEnv(row.env),
      messageId: row.messageId !== null && MAIL_ID.test(row.messageId) ? row.messageId : null,
      firstAt: new Date(row.firstAt),
      rows: Number(row.rows) || 0,
      maxValue: row.maxValue === null || row.maxValue === undefined ? null : Number(row.maxValue),
    });
  }
  return { facts, complete: rows.length <= limit };
}

/** En körning i byggarchattens genereringslogg. */
export type KostnadsfriBuildLog = { at: Date; success: boolean; durationMs: number | null };

/** Loggar för de givna chattarna, äldst först. Kastar vid DB-fel. */
export async function readKostnadsfriBuildLogs(chatIds: readonly string[]): Promise<Map<string, KostnadsfriBuildLog[]>> {
  assertDbConfigured();
  const result = new Map<string, KostnadsfriBuildLog[]>();
  const unique = [...new Set(chatIds)];
  for (let offset = 0; offset < unique.length; offset += 2000) {
    const rows = await db
      .select({
        chatId: engineGenerationLogs.chatId,
        success: engineGenerationLogs.success,
        durationMs: engineGenerationLogs.durationMs,
        createdAt: engineGenerationLogs.createdAt,
      })
      .from(engineGenerationLogs)
      .where(inArray(engineGenerationLogs.chatId, unique.slice(offset, offset + 2000)))
      .orderBy(engineGenerationLogs.createdAt);
    for (const row of rows) {
      const list = result.get(row.chatId) ?? [];
      list.push({
        at: new Date(row.createdAt),
        success: Boolean(row.success),
        durationMs: typeof row.durationMs === "number" && row.durationMs >= 0 ? row.durationMs : null,
      });
      result.set(row.chatId, list);
    }
  }
  return result;
}

/**
 * En version i byggarchatten (kriterium B3). `editKind` och `messageId`
 * skiljer AI-byggen (`isAiGeneratedVersion`) från skissen, annan importerad
 * eller handgjord version och integrationsbyggets rena filkopia; `usable` är
 * att versionen klarade verifieringen och befordrades
 * (`verification_state = 'passed'` och `release_state = 'promoted'`, samma
 * krav som kampanjens godkännande), alltså att sidan går att använda.
 */
export type KostnadsfriBuildVersion = { at: Date; editKind: string | null; messageId: string | null; usable: boolean };

/** Versioner för de givna chattarna, äldst först. Kastar vid DB-fel. */
export async function readKostnadsfriBuildVersions(
  chatIds: readonly string[],
): Promise<Map<string, KostnadsfriBuildVersion[]>> {
  assertDbConfigured();
  const result = new Map<string, KostnadsfriBuildVersion[]>();
  const unique = [...new Set(chatIds)];
  for (let offset = 0; offset < unique.length; offset += 2000) {
    const rows = await db
      .select({
        chatId: engineVersions.chatId,
        createdAt: engineVersions.createdAt,
        editKind: engineVersions.editKind,
        messageId: engineVersions.messageId,
        releaseState: engineVersions.releaseState,
        verificationState: engineVersions.verificationState,
      })
      .from(engineVersions)
      .where(inArray(engineVersions.chatId, unique.slice(offset, offset + 2000)))
      .orderBy(engineVersions.createdAt);
    for (const row of rows) {
      const list = result.get(row.chatId) ?? [];
      list.push({
        at: new Date(row.createdAt),
        editKind: row.editKind ?? null,
        messageId: row.messageId ?? null,
        usable: row.releaseState === "promoted" && row.verificationState === "passed",
      });
      result.set(row.chatId, list);
    }
  }
  return result;
}

/** Rader per DELETE. Små batchar håller varje sats kort och låser lite. */
export const KOSTNADSFRI_FUNNEL_PRUNE_BATCH_SIZE = 1_000;
/** Högst så många batchar per körning; resten tas nästa dag. */
export const KOSTNADSFRI_FUNNEL_PRUNE_MAX_BATCHES = 50;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Rader skapade före den här tidpunkten är äldre än gränsen i `KOSTNADSFRI_FUNNEL_RETENTION_DAYS`. */
export function kostnadsfriFunnelRetentionCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - KOSTNADSFRI_FUNNEL_RETENTION_DAYS * DAY_MS);
}

type FunnelPruner = Pick<typeof db, "select" | "delete">;

export type KostnadsfriFunnelPruneResult = {
  cutoff: Date;
  deleted: number;
  batches: number;
  /** false = taket för batchar nåddes och äldre rader kan finnas kvar till nästa körning. */
  complete: boolean;
};

/**
 * Raderar rader äldre än {@link KOSTNADSFRI_FUNNEL_RETENTION_DAYS} dagar, i
 * batchar om högst `batchSize` rader (äldst id först, via indexet på
 * `created_at`). Varje batch är en egen sats, så ett avbrott lämnar bara
 * resten till nästa körning. Kastar vid DB-fel.
 */
export async function pruneKostnadsfriFunnelEvents(
  input: { now?: Date; batchSize?: number; maxBatches?: number } = {},
  database: FunnelPruner = db,
): Promise<KostnadsfriFunnelPruneResult> {
  assertDbConfigured();
  const cutoff = kostnadsfriFunnelRetentionCutoff(input.now);
  const batchSize = Math.max(1, Math.floor(input.batchSize ?? KOSTNADSFRI_FUNNEL_PRUNE_BATCH_SIZE));
  const maxBatches = Math.max(1, Math.floor(input.maxBatches ?? KOSTNADSFRI_FUNNEL_PRUNE_MAX_BATCHES));
  let deleted = 0;
  let batches = 0;
  while (batches < maxBatches) {
    const expired = database
      .select({ id: funnel.id })
      .from(funnel)
      .where(lt(funnel.created_at, cutoff))
      .orderBy(funnel.id)
      .limit(batchSize);
    const removed = await database.delete(funnel).where(inArray(funnel.id, expired)).returning({ id: funnel.id });
    batches += 1;
    deleted += removed.length;
    if (removed.length < batchSize) return { cutoff, deleted, batches, complete: true };
  }
  return { cutoff, deleted, batches, complete: false };
}
