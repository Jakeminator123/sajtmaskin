import { sql } from "drizzle-orm";
import { readInitHeroChoice, type HeroVersionRef } from "@/lib/builder/init-build-choices";
import { db } from "@/lib/db/client";
import { assertDbConfigured } from "./shared";

// Only normal finalize creates a correction part on the version's own assistant message.
// Legacy init orders live in the telemetry row for the same exact set of files.
const savedChoice = sql`COALESCE(
  (SELECT part->'choice' FROM engine_messages m
   CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(m.ui_parts) = 'array' THEN m.ui_parts ELSE '[]'::jsonb END) part
   WHERE m.id = v.message_id AND m.chat_id = v.chat_id AND m.role = 'assistant'
     AND part->>'type' = 'confirmed-hero-order'
     AND part->>'versionId' = v.id AND part->>'filesRevision' = v.files_revision LIMIT 1),
  (SELECT t.meta #> '{buildSpec,initBuildChoices,heroChoice}' FROM generation_telemetry t
   WHERE t.chat_id = v.chat_id AND t.version_id = v.id AND t.files_revision = v.files_revision
     AND t.meta ? 'buildSpec' ORDER BY t.created_at DESC LIMIT 1)
)`;

export async function getVersionHeroChoice(versionId: string, filesRevision: string) {
  assertDbConfigured();
  const { rows } = await db.execute<{ choice: unknown }>(sql`
    SELECT ${savedChoice} AS choice FROM engine_versions v
    WHERE v.id = ${versionId} AND v.files_revision = ${filesRevision}`);
  return readInitHeroChoice(rows[0]?.choice);
}

function currentBase(chatId: string, base: HeroVersionRef) {
  return sql`head.id = ${base.versionId} AND head.files_revision = ${base.filesRevision}
    AND head.chat_id = ${chatId} AND head.lifecycle_stage = 'design'
    AND NOT EXISTS (SELECT 1 FROM engine_versions newer
      WHERE newer.chat_id = head.chat_id AND newer.version_number > head.version_number)`;
}

/** Suggest a named source for a NEW choice. It is never the historical order for the head. */
export async function findPreviousHeroSource(chatId: string, base: HeroVersionRef) {
  assertDbConfigured();
  const { rows } = await db.execute<{ versionId: string; filesRevision: string; versionNumber: number; choice: unknown }>(sql`
    SELECT v.id AS "versionId", v.files_revision AS "filesRevision", v.version_number AS "versionNumber", choice.value AS choice
    FROM engine_versions head JOIN engine_versions v ON v.chat_id = head.chat_id AND v.version_number < head.version_number
    CROSS JOIN LATERAL (SELECT ${savedChoice} AS value) choice
    WHERE ${currentBase(chatId, base)} AND v.lifecycle_stage = 'design' AND choice.value IS NOT NULL
    ORDER BY v.version_number DESC LIMIT 1`);
  const row = rows[0];
  if (row && readInitHeroChoice(row.choice)) {
    return { versionId: row.versionId, filesRevision: row.filesRevision, versionNumber: row.versionNumber };
  }
}

/** Recheck the signed-in owner, head and selected source together, under the chat generation lock. */
export async function getConfirmedHeroSource(chatId: string, ownerId: string, base: HeroVersionRef, source: HeroVersionRef) {
  assertDbConfigured();
  const { rows } = await db.execute<{ choice: unknown }>(sql`
    SELECT ${savedChoice} AS choice FROM engine_versions head
    JOIN engine_chats c ON c.id = head.chat_id JOIN app_projects p ON p.id = c.project_id
    JOIN engine_versions v ON v.chat_id = head.chat_id AND v.version_number <= head.version_number
    WHERE ${currentBase(chatId, base)} AND p.user_id = ${ownerId}
      AND v.id = ${source.versionId} AND v.files_revision = ${source.filesRevision} AND v.lifecycle_stage = 'design'`);
  return readInitHeroChoice(rows[0]?.choice);
}
