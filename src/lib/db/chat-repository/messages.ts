import { db } from "../client";
import { engineChats, engineMessages, engineVersions } from "../schema";
import { and, eq, sql } from "drizzle-orm";
import type { Message } from "./types";
import { uuid, toRow } from "./internal";

type MessageDatabase = Pick<typeof db, "insert" | "update" | "select">;

export async function addMessage(
  chatId: string,
  role: Message["role"],
  content: string,
  tokenCount?: number,
  uiParts?: Record<string, unknown>[] | null,
  transaction?: MessageDatabase,
): Promise<Message> {
  const id = uuid();
  const write = async (tx: MessageDatabase) => {
    await tx.insert(engineMessages).values({
      id,
      chatId,
      role,
      content,
      uiParts: Array.isArray(uiParts) ? uiParts : null,
      tokenCount: tokenCount ?? null,
    });
    await tx
      .update(engineChats)
      .set({ updatedAt: new Date() })
      .where(eq(engineChats.id, chatId));
    const rows = await tx
      .select()
      .from(engineMessages)
      .where(eq(engineMessages.id, id))
      .limit(1);
    return toRow(rows[0]) as unknown as Message;
  };
  return transaction ? write(transaction) : db.transaction(write);
}

/**
 * Atomic consumption of the F3-continuation marker (Bugbot MEDIUM, PR #382).
 *
 * The follow-up route reads the pending marker from a request-start snapshot
 * of `engine_messages`; without an arbiter two rapid replies would BOTH see
 * it pending and both inherit `lifecycleStage: "integrations"`. This
 * conditional jsonb UPDATE is the arbiter (same pattern as the repository's
 * other jsonb-conditional writes): it flags the marker part with
 * `f3ContinuationConsumed: true` ONLY while the row still contains an
 * unconsumed marker. Under READ COMMITTED the second concurrent UPDATE
 * blocks on the row lock, re-evaluates the WHERE against the committed row,
 * sees the consumed flag and reports 0 rows — exactly one caller ever gets
 * `true`. Callers MUST treat anything but a confirmed `true` (including
 * thrown errors) as "do not inherit F3" (fail-safe F2).
 *
 * Marker contract lives in `src/lib/gen/stream/f3-continuation.ts`
 * (`F3_CONTINUATION_FLAG_KEY` / `F3_CONTINUATION_CONSUMED_KEY`).
 */
export async function consumeF3ContinuationMarker(
  chatId: string,
  messageId: string,
): Promise<boolean> {
  const markerContainment = JSON.stringify([{ output: { f3Continuation: true } }]);
  const consumedContainment = JSON.stringify([
    { output: { f3ContinuationConsumed: true } },
  ]);
  const result = await db
    .update(engineMessages)
    .set({
      uiParts: sql<Record<string, unknown>[]>`(
        SELECT jsonb_agg(
          CASE
            WHEN part -> 'output' -> 'f3Continuation' = 'true'::jsonb
              THEN jsonb_set(part, '{output,f3ContinuationConsumed}'::text[], 'true'::jsonb, true)
            ELSE part
          END
        )
        FROM jsonb_array_elements(${engineMessages.uiParts}) AS part
      )`,
    })
    .where(
      and(
        eq(engineMessages.id, messageId),
        eq(engineMessages.chatId, chatId),
        sql`${engineMessages.uiParts} @> ${markerContainment}::jsonb`,
        sql`NOT (${engineMessages.uiParts} @> ${consumedContainment}::jsonb)`,
      ),
    );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Replace one typed `uiParts` entry on a version's assistant message with a
 * check result for that version's files (Leverans 4 §5 B: the rendered sketch
 * receipt). One conditional jsonb UPDATE: it writes only while the message is
 * still the version's message and the version still holds the files the
 * result describes (`files_revision`), so a later repair or edit is never
 * described by an older check. Other entries keep their order. With `keepIf`,
 * an existing entry containing that object is kept (a run that could not read
 * the site never replaces one that did). True when the row was written.
 */
export async function replaceVersionMessageUiPart(input: {
  chatId: string;
  versionId: string;
  messageId: string;
  filesRevision: string;
  part: Record<string, unknown> & { type: string };
  keepIf?: Record<string, unknown>;
}): Promise<boolean> {
  const { chatId, versionId, messageId, filesRevision, part, keepIf } = input;
  const current = sql`COALESCE(${engineMessages.uiParts}, '[]'::jsonb)`;
  const result = await db
    .update(engineMessages)
    .set({
      uiParts: sql<Record<string, unknown>[]>`(
        SELECT COALESCE(jsonb_agg(existing.value ORDER BY existing.ordinality), '[]'::jsonb)
        FROM jsonb_array_elements(${current}) WITH ORDINALITY AS existing(value, ordinality)
        WHERE existing.value ->> 'type' IS DISTINCT FROM ${part.type}
      ) || jsonb_build_array(${JSON.stringify(part)}::jsonb)`,
    })
    .where(
      and(
        eq(engineMessages.id, messageId),
        eq(engineMessages.chatId, chatId),
        sql`jsonb_typeof(${current}) = 'array'`,
        sql`EXISTS (
          SELECT 1 FROM ${engineVersions}
          WHERE ${engineVersions.id} = ${versionId}
            AND ${engineVersions.chatId} = ${chatId}
            AND ${engineVersions.messageId} = ${messageId}
            AND ${engineVersions.filesRevision} = ${filesRevision}
        )`,
        ...(keepIf ? [sql`NOT (${current} @> ${JSON.stringify([keepIf])}::jsonb)`] : []),
      ),
    );
  return (result.rowCount ?? 0) > 0;
}
