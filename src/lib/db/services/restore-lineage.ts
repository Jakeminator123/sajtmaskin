import { sql, type SQL } from "drizzle-orm";
import { db, dbConfigured } from "@/lib/db/client";

/**
 * `SM-202`: a restore (or rollback) copies a version's files into a new
 * version without a billing marker. The repair cap per version (SM-200) is
 * counted from the stops on one version's marker, so a restore used to reset
 * it: three rejected repairs at cost 0 per restore. A restored version now
 * records where it came from, and the cap counts the stops of its whole
 * restore group: the version every restore in the chain started from (the
 * root) and every version restored from it, directly or through another
 * restore. Siblings count too, so restoring the same version again does not
 * reset the cap either.
 *
 * A row in `engine_version_error_logs`, no migration, written in the
 * restore's transaction (`addAssistantMessageAndCreateDraftVersion`). The id
 * decides, never the category: the server chooses it (`restore-source:` and
 * the version id), and a diagnostic written through `/error-log` gets a
 * nanoid, which never contains `:`. Exempt from the repair-pass prune
 * (`PRUNE_EXEMPT_CATEGORIES` in `version-errors.ts`). A version restored
 * before this record existed has none and counts on its own, as before.
 *
 * `SM-232`: a quick edit (`edit_kind = 'quick_edit'`, the quick-edit route
 * and the site-effects toggle) also copies a version into a new one without
 * a marker, so it writes the same record, in its own transaction, and joins
 * its source's group: a quick edit never resets the cap either, also on a
 * quick edit of a quick edit or mixed with restores. Only `meta.kind` and the
 * message tell the two apart; the group reads neither. A quick edit made
 * before this record existed counts on its own, as before.
 */
export const RESTORE_SOURCE_LOG_CATEGORY = "restore:source";

const RECEIPT_PREFIX = "restore-source:";

export function restoreSourceReceiptId(versionId: string): string {
  return `${RECEIPT_PREFIX}${versionId}`;
}

/** What copied the source into the new version. */
export type VersionSourceKind = "restore" | "quick_edit";

const SOURCE_RECEIPTS: Record<VersionSourceKind, { kind: string; message: string }> = {
  restore: {
    kind: "restore_source",
    message: "Restored from an earlier version; repairs count toward the same repair cap.",
  },
  quick_edit: {
    kind: "quick_edit_source",
    message: "Quick edit of an earlier version; repairs count toward the same repair cap.",
  },
};

/**
 * Writes the record in the restore's (or quick edit's) transaction, after the
 * new version is inserted. The root is the source's own root when the source
 * was itself restored or quick-edited, otherwise the source.
 */
export async function recordRestoreSource(
  executor: { execute: (query: SQL) => PromiseLike<unknown> },
  input: { chatId: string; versionId: string; sourceVersionId: string; kind?: VersionSourceKind },
): Promise<void> {
  const receipt = SOURCE_RECEIPTS[input.kind ?? "restore"];
  await executor.execute(sql`
    INSERT INTO engine_version_error_logs (id, chat_id, version_id, level, category, message, meta)
    SELECT ${restoreSourceReceiptId(input.versionId)}::text, ${input.chatId}::text, ${input.versionId}::text, 'info',
           ${RESTORE_SOURCE_LOG_CATEGORY}::text,
           ${receipt.message}::text,
           jsonb_build_object(
             'kind', ${receipt.kind}::text,
             'sourceVersionId', ${input.sourceVersionId}::text,
             'rootVersionId', COALESCE(
               (SELECT source.meta ->> 'rootVersionId'
                  FROM engine_version_error_logs source
                 WHERE source.id = ${restoreSourceReceiptId(input.sourceVersionId)}
                   AND source.chat_id = ${input.chatId}),
               ${input.sourceVersionId}::text
             )
           )
    ON CONFLICT (id) DO NOTHING
  `);
}

/**
 * The versions whose repair stops count toward this version's repair cap:
 * its restore root and every version restored or quick-edited from that
 * root, the version itself always included. Only the version when it was
 * never restored or quick-edited and nothing was copied from it. Throws on a database error; the caller
 * refuses untracked work.
 */
export async function readRestoreGroupVersionIds(input: { chatId: string; versionId: string }): Promise<string[]> {
  if (!dbConfigured) throw new Error("Database not configured.");
  const result = await db.execute(sql`
    WITH root AS (
      SELECT COALESCE(
        (SELECT own.meta ->> 'rootVersionId'
           FROM engine_version_error_logs own
          WHERE own.id = ${restoreSourceReceiptId(input.versionId)}
            AND own.chat_id = ${input.chatId}),
        ${input.versionId}::text
      ) AS id
    )
    SELECT root.id AS version_id FROM root
    UNION
    SELECT receipt.version_id
      FROM engine_version_error_logs receipt, root
     WHERE receipt.chat_id = ${input.chatId}
       AND receipt.category = ${RESTORE_SOURCE_LOG_CATEGORY}
       AND receipt.id = ${RECEIPT_PREFIX}::text || receipt.version_id
       AND receipt.meta ->> 'rootVersionId' = root.id
  `);
  const ids = new Set<string>([input.versionId]);
  for (const row of result.rows as Array<{ version_id?: unknown }>) {
    if (typeof row.version_id === "string" && row.version_id.length > 0) ids.add(row.version_id);
  }
  return [...ids];
}
