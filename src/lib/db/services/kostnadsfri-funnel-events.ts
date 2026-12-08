import { and, desc, eq, gt, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  engineGenerationLogs,
  kostnadsfriFunnelEvents as funnel,
  kostnadsfriMailEvents as mail,
} from "@/lib/db/schema";
import { isInviteSlug } from "@/lib/kostnadsfri/analytics-paths";
import {
  FUNNEL_VISIT_ID_RE,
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
        success: row.success === true,
        durationMs: typeof row.durationMs === "number" && row.durationMs >= 0 ? row.durationMs : null,
      });
      result.set(row.chatId, list);
    }
  }
  return result;
}
