import { inArray, sql, type SQL } from "drizzle-orm";
import { db, dbConfigured } from "@/lib/db/client";
import { engineVersionErrorLogs } from "@/lib/db/schema";

/**
 * `SM-201` (the second correction round on #2244): the server's own record
 * that the customer saved a change to a version's files (`/files`
 * PUT/PATCH/DELETE, `updateVersionFiles` with `customerEdit`). Written in the
 * save's transaction, once per version, whatever the version's verdict. A
 * system autofix is verified only on a version without it, and for a forked
 * version only when its parent has none either (`system-autofix.ts`): the
 * newest revision must come from our own generation or repair, never from the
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
    SELECT ${customerFilesEditReceiptId(versionId)}, chat_id, id, 'info', ${CUSTOMER_FILES_EDIT_LOG_CATEGORY},
           'The customer saved their own change to the files.',
           jsonb_build_object('kind', 'customer_files_edit', 'editedAt', ${editedAt.toISOString()}::text)
    FROM engine_versions
    WHERE id = ${versionId}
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
