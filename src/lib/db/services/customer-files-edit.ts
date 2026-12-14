import { inArray, sql, type SQL } from "drizzle-orm";
import { db, dbConfigured } from "@/lib/db/client";
import { engineVersionErrorLogs } from "@/lib/db/schema";

/**
 * `SM-201` (the second correction round on #2244): the server's own record
 * that the customer saved a change to a version's files (`/files`
 * PUT/PATCH/DELETE, `updateVersionFiles` with `customerEdit`). Written in the
 * save's transaction when `files_json` changes, once per version, whatever the
 * version's verdict. A version whose code is the customer's own (a ZIP or
 * GitHub import, the customer's quick edit, never the site-effects toggle)
 * gets it in the transaction that inserts it
 * (`insertDraftVersionRow`, G6). A version created from a base that has it carries it
 * ({@link carryCustomerFilesEdit}), through any number of steps. A system
 * autofix is verified only on a version without it, and for a forked version
 * only when its parent has none either (`system-autofix.ts`): the newest
 * revision must come from our own generation or repair, never from the
 * customer's edit.
 *
 * A row in `engine_version_error_logs`, no migration. The id decides, never
 * the category: the server chooses it (`customer-files-edit:` and the version
 * id), and a diagnostic written through `/error-log` gets a nanoid, which
 * never contains `:`. Exempt from the repair-pass prune
 * (`PRUNE_EXEMPT_CATEGORIES` in `version-errors.ts`).
 */
export const CUSTOMER_FILES_EDIT_LOG_CATEGORY = "customer-edit:files";

const RECEIPT_PREFIX = "customer-files-edit:";

export function customerFilesEditReceiptId(versionId: string): string {
  return `${RECEIPT_PREFIX}${versionId}`;
}

/**
 * Writes the record in the save's transaction, after the version row is
 * locked and written. A second save of the same version leaves the first row.
 */
export async function recordCustomerFilesEdit(
  executor: { execute: (query: SQL) => PromiseLike<unknown> },
  versionId: string,
  editedAt: Date,
): Promise<void> {
  await executor.execute(sql`
    INSERT INTO engine_version_error_logs (id, chat_id, version_id, level, category, message, meta)
    SELECT ${customerFilesEditReceiptId(versionId)}::text, chat_id, id, 'info', ${CUSTOMER_FILES_EDIT_LOG_CATEGORY}::text,
           'The customer saved their own change to the files.',
           jsonb_build_object('kind', 'customer_files_edit', 'editedAt', ${editedAt.toISOString()}::text)
    FROM engine_versions
    WHERE id = ${versionId}
    ON CONFLICT (id) DO NOTHING
  `);
}

/**
 * Carries the record to a new version, in the transaction that inserts it,
 * when any of its bases has one: the version its files were built from
 * (`sourceVersionId`: a follow-up, quick edit or restore) and the version it
 * was forked from (`parentVersionId`). Our generation rewriting every edited
 * line cannot be told apart cheaply (the customer's change itself is not
 * stored), so the record always follows: fail-closed, a denied system
 * autofix costs the customer nothing.
 */
export async function carryCustomerFilesEdit(
  executor: { execute: (query: SQL) => PromiseLike<unknown> },
  input: { chatId: string; versionId: string; sourceVersionIds: ReadonlyArray<string | null | undefined> },
): Promise<void> {
  const sources = [...new Set(input.sourceVersionIds)]
    .filter((id): id is string => typeof id === "string" && id.length > 0 && id !== input.versionId);
  if (sources.length === 0) return;
  const sourceReceipts = sql.join(sources.map((id) => sql`${customerFilesEditReceiptId(id)}`), sql`, `);
  await executor.execute(sql`
    INSERT INTO engine_version_error_logs (id, chat_id, version_id, level, category, message, meta)
    SELECT ${customerFilesEditReceiptId(input.versionId)}::text, ${input.chatId}::text, ${input.versionId}::text, 'info',
           ${CUSTOMER_FILES_EDIT_LOG_CATEGORY}::text,
           'Built on a version with a customer save to its files.',
           jsonb_build_object('kind', 'customer_files_edit', 'inheritedFrom', source.version_id)
    FROM engine_version_error_logs source
    WHERE source.id IN (${sourceReceipts})
    LIMIT 1
    ON CONFLICT (id) DO NOTHING
  `);
}

/**
 * Whether the customer saved a change to any of these versions. Throws on a
 * database error; the caller treats that as unverified.
 */
export async function hasCustomerFilesEdit(versionIds: readonly string[]): Promise<boolean> {
  if (!dbConfigured) throw new Error("Database not configured.");
  if (versionIds.length === 0) return false;
  const rows = await db
    .select({ id: engineVersionErrorLogs.id })
    .from(engineVersionErrorLogs)
    .where(inArray(engineVersionErrorLogs.id, versionIds.map(customerFilesEditReceiptId)))
    .limit(1);
  return rows.length > 0;
}
