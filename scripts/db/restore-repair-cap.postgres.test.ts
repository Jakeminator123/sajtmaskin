// @vitest-environment node
/**
 * Återställningens reparationstak mot riktig Postgres (`SM-202`).
 *
 * Den mockade systertesten (`src/lib/db/services/restore-lineage.test.ts`)
 * visar bara att satserna formuleras. Här körs den riktiga återställningen
 * (`addAssistantMessageAndCreateDraftVersion` med `editKind: "restore"`), som
 * skriver kopians ursprung i samma transaktion; gruppen läses från roten i
 * flera led och för syskon; städningen mellan reparationsrundor rör inte raden;
 * och versionens tak räknar gruppens stopp ihop, aldrig en annan chatts.
 * `SM-232`: en snabbändring (`editKind: "quick_edit"`, också effektbrytaren)
 * skriver samma kvitto och går med i källans grupp, i kedja och blandad med
 * återställningar.
 *
 * Säkerhet: testet SKRIVER rader och vägrar allt utom en dev-target
 * (`check-db-env-target.mjs`). Fotavtrycket är EN `engine_chats`-rad och dess
 * markörer, som städas i `afterAll`.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { config as loadEnvFile } from "dotenv";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkDbEnvTarget, loadDbTargets, resolveConfiguredDbUrl } from "./check-db-env-target.mjs";
import { connectionStringForPg, resolveSslConfig } from "./db-ssl.mjs";

// Vitest laddar inte `.env.local`. En explicit CI-URL ska alltid vinna.
if (existsSync(".env.local")) loadEnvFile({ path: ".env.local", override: false });

function resolveDevDbUrl(): { url: string | null; reason: string } {
  const resolved = resolveConfiguredDbUrl(process.env);
  if (!resolved) return { url: null, reason: "ingen databas-URL i env" };
  const verdict = checkDbEnvTarget({ expect: "dev", urlValue: resolved.value, targets: loadDbTargets() });
  return verdict.ok ? { url: resolved.value, reason: verdict.message } : { url: null, reason: verdict.message };
}

const target = resolveDevDbUrl();
const requireDb = process.env.REQUIRE_POSTGRES_TESTS?.trim() === "1";

if (!target.url) {
  const message =
    `[restore-repair-cap.postgres] ingen användbar dev-databas: ${target.reason}. ` +
    "Kör med en dev-POSTGRES_URL (t.ex. ur .env.local) eller CI:s tillfälliga Postgres.";
  if (requireDb) {
    throw new Error(
      `${message} REQUIRE_POSTGRES_TESTS=1 är satt, så ett hopp räknas som fel ` +
        "(annars hade grinden blivit grön utan att återställningens tak testats).",
    );
  }
  console.warn(`${message} SKIPPAS.`);
}

describe.skipIf(!target.url)("återställningens reparationstak mot riktig Postgres (SM-202)", () => {
  const runTag = randomUUID();
  const chatId = `chat_rrctest_${runTag}`;
  const otherChatId = `chat_rrctest_other_${runTag}`;
  const sourceId = `ver_rrctest_source_${runTag}`;
  const loneId = `ver_rrctest_lone_${runTag}`;
  const files = JSON.stringify([{ path: "app/page.tsx", content: "export default function Page(){return null}", language: "tsx" }]);

  let pool: Pool;
  let versions: typeof import("../../src/lib/db/chat-repository/versions");
  let lineage: typeof import("../../src/lib/db/services/restore-lineage");
  let versionErrors: typeof import("../../src/lib/db/services/version-errors");
  let billing: typeof import("../../src/lib/db/services/generation-billing");
  let repairCap: typeof import("../../src/lib/api/engine/chats/waived-version-repair");

  const quickBaseId = `ver_rrctest_qbase_${runTag}`;
  const quickEdit = async (fromId: string) => {
    const { rows } = await pool.query<{ files_revision: string }>(
      "select files_revision from engine_versions where id = $1", [fromId]);
    const edited = await versions.addAssistantMessageAndCreateDraftVersion(chatId, "Quick edit.", files, {
      editKind: "quick_edit",
      parentVersionId: quickBaseId,
      sourceVersionId: fromId,
      sourceFilesRevision: rows[0]!.files_revision,
      lifecycleStage: "design",
    });
    return edited.version.id;
  };
  const restore = async (fromId: string) => {
    const { rows } = await pool.query<{ files_revision: string }>(
      "select files_revision from engine_versions where id = $1", [fromId]);
    const restored = await versions.addAssistantMessageAndCreateDraftVersion(chatId, "Restored snapshot.", files, {
      editKind: "restore",
      sourceVersionId: fromId,
      sourceFilesRevision: rows[0]!.files_revision,
    });
    return restored.version.id;
  };
  /** A marker whose stopped repairs are all `rejected`, `hoursAgo` each. */
  const seedMarker = async (forChatId: string, versionId: string, hoursAgo: number[]) => {
    const stops = hoursAgo.map((hours, index) => ({
      claimKey: `${versionId}-r${index}`, verdict: "rejected",
      stoppedAt: new Date(Date.now() - hours * 3_600_000).toISOString(),
    }));
    await pool.query(
      `insert into generation_billings (id, version_id, chat_id, markup_basis_points, usd_to_sek_ore, sek_per_credit_ore,
         pricing_version, price_breakdown)
       values ($1, $2, $3, 20000, 1050, 100, 'test', $4::jsonb)`,
      [`gb_rrctest_${versionId}`, versionId, forChatId, JSON.stringify({ qualityGateRepairStops: stops })],
    );
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: connectionStringForPg(target.url!), ssl: resolveSslConfig(target.url!), max: 2 });
    await pool.query("insert into engine_chats (id, title, model) values ($1, $2, $3), ($4, $2, $3)", [
      chatId, "restore repair cap postgres-test", "test-model", otherChatId,
    ]);
    await pool.query(
      `insert into engine_versions (id, chat_id, message_id, version_number, files_json, verification_state)
       values ($1, $3, null, 1, $4, 'failed'), ($2, $3, null, 2, $4, 'failed'), ($5, $3, null, 3, $4, 'passed')`,
      [sourceId, loneId, chatId, files, quickBaseId],
    );
    // Ladda efter env-grinden och seedningen: db/client läser URL:en vid import.
    versions = await import("../../src/lib/db/chat-repository/versions");
    lineage = await import("../../src/lib/db/services/restore-lineage");
    versionErrors = await import("../../src/lib/db/services/version-errors");
    billing = await import("../../src/lib/db/services/generation-billing");
    repairCap = await import("../../src/lib/api/engine/chats/waived-version-repair");
  }, 60_000);

  afterAll(async () => {
    if (!pool) return;
    await pool.query("delete from generation_billings where chat_id = any($1)", [[chatId, otherChatId]]).catch(() => null);
    await pool.query("delete from engine_chats where id = any($1)", [[chatId, otherChatId]]).catch(() => null);
    await pool.end();
  });

  it("delar gruppen från roten i flera led och mellan syskon; taket räknar gruppens stopp ihop", async () => {
    const copy1 = await restore(sourceId);
    const copy2 = await restore(sourceId);
    const copyOfCopy = await restore(copy1);

    const { rows: receipts } = await pool.query<{ version_id: string; meta: Record<string, unknown> }>(
      "select version_id, meta from engine_version_error_logs where id = any($1) order by version_id",
      [[copy1, copy2, copyOfCopy].map(lineage.restoreSourceReceiptId)],
    );
    expect(receipts).toHaveLength(3);
    expect(receipts.find((row) => row.version_id === copyOfCopy)!.meta).toMatchObject({
      kind: "restore_source", sourceVersionId: copy1, rootVersionId: sourceId,
    });

    // A diagnostic in the same category with an id the server did not choose never joins a group.
    await pool.query(
      `insert into engine_version_error_logs (id, chat_id, version_id, level, category, message, meta)
       values ($1, $2, $3, 'info', 'restore:source', 'not a receipt', $4::jsonb)`,
      [`rrctest_fake_${runTag}`, chatId, loneId, JSON.stringify({ kind: "restore_source", rootVersionId: sourceId })],
    );

    const group = [sourceId, copy1, copy2, copyOfCopy].sort();
    for (const id of group) {
      expect((await lineage.readRestoreGroupVersionIds({ chatId, versionId: id })).sort()).toEqual(group);
    }
    expect(await lineage.readRestoreGroupVersionIds({ chatId, versionId: loneId })).toEqual([loneId]);
    // Another chat's id never reads this chat's receipts.
    expect(await lineage.readRestoreGroupVersionIds({ chatId: otherChatId, versionId: copy1 })).toEqual([copy1]);

    // Two stops on the source, one on a copy, one outside the window: three in the group.
    await seedMarker(chatId, sourceId, [2, 1]);
    await seedMarker(chatId, copy1, [3, 30]);
    const restoreGroupVersionIds = await lineage.readRestoreGroupVersionIds({ chatId, versionId: copy2 });
    expect(await billing.getQualityGateVersionRepairCap({ versionId: copy2, chatId })).toEqual({ capped: false });
    const cap = await billing.getQualityGateVersionRepairCap({ versionId: copy2, chatId, restoreGroupVersionIds });
    expect(cap).toMatchObject({ capped: true, rejections: 3 });
    // A marker of another chat for a group id never counts (V2 on #2232).
    expect(await billing.getQualityGateVersionRepairCap({ versionId: copy2, chatId: otherChatId, restoreGroupVersionIds }))
      .toEqual({ capped: false });

    // The prune between repair rounds leaves the receipt.
    await versionErrors.pruneStaleVersionErrorLogs(copy1, 2);
    expect((await lineage.readRestoreGroupVersionIds({ chatId, versionId: copy1 })).sort()).toEqual(group);
  }, 60_000);

  // SM-232: en snabbändring (också effektbrytaren) gav en markörlös version
  // utan kvitto, så taket började om för varje snabbändring.
  it("snabbändringar, i kedja och blandade med återställning, delar källans tak; en orörd version räknas för sig", async () => {
    const edit1 = await quickEdit(quickBaseId);
    const editOfEdit = await quickEdit(edit1);
    const restoredEdit = await restore(editOfEdit);
    const editOfRestore = await quickEdit(restoredEdit);

    const { rows: receipts } = await pool.query<{ version_id: string; meta: Record<string, unknown> }>(
      "select version_id, meta from engine_version_error_logs where id = any($1)",
      [[edit1, editOfEdit, editOfRestore].map(lineage.restoreSourceReceiptId)],
    );
    expect(receipts).toHaveLength(3);
    expect(receipts.find((row) => row.version_id === editOfEdit)!.meta).toMatchObject({
      kind: "quick_edit_source", sourceVersionId: edit1, rootVersionId: quickBaseId,
    });

    const group = [quickBaseId, edit1, editOfEdit, restoredEdit, editOfRestore].sort();
    for (const id of group) {
      expect((await lineage.readRestoreGroupVersionIds({ chatId, versionId: id })).sort()).toEqual(group);
    }
    // The earlier test's group and the lone version never join this one.
    expect(await lineage.readRestoreGroupVersionIds({ chatId, versionId: loneId })).toEqual([loneId]);

    // Two stops on the base, one on the first edit: the markerless latest edit is capped.
    await seedMarker(chatId, quickBaseId, [2, 1]);
    await seedMarker(chatId, edit1, [3]);
    expect(await repairCap.readVersionRepairCap({ chatId, versionId: editOfRestore, hasMarker: false }))
      .toMatchObject({ capped: true, rejections: 3 });
    // G5: an ordinary version nobody edited keeps its own count; two stops are under the cap.
    await seedMarker(chatId, loneId, [2, 1]);
    expect(await repairCap.readVersionRepairCap({ chatId, versionId: loneId, hasMarker: true }))
      .toEqual({ capped: false });
  }, 60_000);
});
