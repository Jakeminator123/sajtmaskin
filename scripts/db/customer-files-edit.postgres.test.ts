// @vitest-environment node
/**
 * Kundens egen filsparning mot riktig Postgres (`SM-201`, resten (d) på #2244).
 *
 * Den mockade systertesten (`src/lib/db/services/customer-files-edit.test.ts`)
 * visar bara att satsen formuleras. Här körs den riktiga skrivaren: raden
 * (`INSERT … SELECT … ON CONFLICT (id) DO NOTHING`) skrivs i samma transaktion
 * som kundens sparning, en andra sparning krockar inte, städningen mellan
 * reparationsrundor rör den inte, och en version byggd på en redigerad bas bär
 * raden vidare i flera led (resterna (b) och (c)).
 *
 * Säkerhet: testet SKRIVER rader och vägrar allt utom en dev-target
 * (`check-db-env-target.mjs`). Fotavtrycket är EN `engine_chats`-rad; resten
 * hänger i `ON DELETE CASCADE` och städas i `afterAll`.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { config as loadEnvFile } from "dotenv";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkDbEnvTarget, loadDbTargets, resolveConfiguredDbUrl } from "./check-db-env-target.mjs";
import { resolveSslConfig } from "./db-ssl.mjs";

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
    `[customer-files-edit.postgres] ingen användbar dev-databas: ${target.reason}. ` +
    "Kör med en dev-POSTGRES_URL (t.ex. ur .env.local) eller CI:s tillfälliga Postgres.";
  if (requireDb) {
    throw new Error(
      `${message} REQUIRE_POSTGRES_TESTS=1 är satt, så ett hopp räknas som fel ` +
        "(annars hade grinden blivit grön utan att kundens rad testats).",
    );
  }
  console.warn(`${message} SKIPPAS.`);
}

describe.skipIf(!target.url)("kundens filsparning mot riktig Postgres", () => {
  const runTag = randomUUID();
  const chatId = `chat_cfetest_${runTag}`;
  const editedId = `ver_cfetest_edited_${runTag}`;
  const cleanId = `ver_cfetest_clean_${runTag}`;
  const staleLogId = `log_cfetest_stale_${runTag}`;
  const files = (content: string) => JSON.stringify([{ path: "app/page.tsx", content, language: "tsx" }]);

  let pool: Pool;
  let edits: typeof import("../../src/lib/db/services/customer-files-edit");
  let versionFiles: typeof import("../../src/lib/db/chat-repository/version-files");
  let versions: typeof import("../../src/lib/db/chat-repository/versions");
  let versionErrors: typeof import("../../src/lib/db/services/version-errors");
  let systemAutofix: typeof import("../../src/lib/api/engine/chats/system-autofix");
  const brokenCss = { path: "app/globals.css", content: ":root {\n  --brand: ;\n}\n", language: "css" };
  /** The system autofix's own decision on the chat's newest version, with the record read from Postgres. */
  const systemAutofixFor = async (version: { id: string; files_revision: string | null; edit_kind?: string | null;
    parent_version_id?: string | null }) => systemAutofix.verifySystemAutofix({
    chatId, baseVersionId: version.id, latest: version,
    base: { versionId: version.id, filesRevision: version.files_revision, files: [brokenCss] },
    messages: [],
    customerEdited: await edits.hasCustomerFilesEdit(systemAutofix.systemAutofixEditCheckVersionIds(version)),
  });

  const receipts = async (versionId: string) =>
    (await pool.query<{ chat_id: string; version_id: string; category: string; meta: Record<string, unknown> }>(
      "select chat_id, version_id, category, meta from engine_version_error_logs where id = $1",
      [`customer-files-edit:${versionId}`],
    )).rows;

  beforeAll(async () => {
    pool = new Pool({ connectionString: target.url!, ssl: resolveSslConfig(target.url!), max: 2 });
    await pool.query("insert into engine_chats (id, title, model) values ($1, $2, $3)", [
      chatId,
      "customer files edit postgres-test",
      "test-model",
    ]);
    await pool.query(
      `insert into engine_versions (id, chat_id, message_id, version_number, files_json)
       values ($1, $3, null, 1, $4), ($2, $3, null, 2, $4)`,
      [editedId, cleanId, chatId, files("generated")],
    );
    // Ladda efter env-grinden och seedningen: db/client läser URL:en vid import.
    edits = await import("../../src/lib/db/services/customer-files-edit");
    versionFiles = await import("../../src/lib/db/chat-repository/version-files");
    versions = await import("../../src/lib/db/chat-repository/versions");
    versionErrors = await import("../../src/lib/db/services/version-errors");
    systemAutofix = await import("../../src/lib/api/engine/chats/system-autofix");
  }, 60_000);

  afterAll(async () => {
    if (!pool) return;
    await pool.query("delete from engine_chats where id = $1", [chatId]).catch(() => null);
    await pool.end();
  });

  it("skriver raden i sparningen, en andra sparning krockar inte och städningen rör den inte", async () => {
    await expect(versionFiles.updateVersionFiles(editedId, files("kundens ändring"), {
      invalidateVerification: true,
      customerEdit: true,
    })).resolves.toBe(true);
    const [first] = await receipts(editedId);
    expect(first).toMatchObject({
      chat_id: chatId,
      version_id: editedId,
      category: edits.CUSTOMER_FILES_EDIT_LOG_CATEGORY,
      meta: { kind: "customer_files_edit", editedAt: expect.any(String) },
    });

    await expect(versionFiles.updateVersionFiles(editedId, files("kundens andra ändring"), {
      invalidateVerification: true,
      customerEdit: true,
    })).resolves.toBe(true);
    expect(await receipts(editedId)).toEqual([first]);

    // En gammal diagnos från en tidigare reparationsrunda städas, raden står kvar.
    await pool.query(
      `insert into engine_version_error_logs (id, chat_id, version_id, level, category, message, meta)
       values ($1, $2, $3, 'error', 'preview', 'stale', '{"repairPassIndex": 0}'::jsonb)`,
      [staleLogId, chatId, editedId],
    );
    await expect(versionErrors.pruneStaleVersionErrorLogs(editedId, 2)).resolves.toBeGreaterThanOrEqual(1);
    const { rows: stale } = await pool.query("select id from engine_version_error_logs where id = $1", [staleLogId]);
    expect(stale).toEqual([]);
    expect(await receipts(editedId)).toEqual([first]);
    await expect(edits.hasCustomerFilesEdit([editedId])).resolves.toBe(true);
  }, 60_000);

  it("bär raden till versioner byggda på en redigerad bas, i flera led, men inte från en oredigerad", async () => {
    const followUp = await versions.addAssistantMessageAndCreateDraftVersion(chatId, "uppföljning", files("vår generering"), {
      sourceVersionId: editedId,
    });
    const next = await versions.addAssistantMessageAndCreateDraftVersion(chatId, "nästa", files("vår generering igen"), {
      sourceVersionId: followUp.version.id,
    });
    const fork = await versions.createDraftVersion(chatId, null, files("vår generering igen"), undefined, {
      stage: "integrations",
      parentVersionId: next.version.id,
    });
    const fromClean = await versions.addAssistantMessageAndCreateDraftVersion(chatId, "ren", files("ren bas"), {
      sourceVersionId: cleanId,
    });

    expect(await receipts(followUp.version.id)).toEqual([
      expect.objectContaining({ version_id: followUp.version.id, meta: expect.objectContaining({ inheritedFrom: editedId }) }),
    ]);
    expect(await receipts(next.version.id)).toEqual([
      expect.objectContaining({ meta: expect.objectContaining({ inheritedFrom: followUp.version.id }) }),
    ]);
    expect(await receipts(fork.id)).toEqual([
      expect.objectContaining({ meta: expect.objectContaining({ inheritedFrom: next.version.id }) }),
    ]);
    await expect(edits.hasCustomerFilesEdit([fork.id])).resolves.toBe(true);
    expect(await receipts(fromClean.version.id)).toEqual([]);
    await expect(edits.hasCustomerFilesEdit([fromClean.version.id, cleanId])).resolves.toBe(false);
  }, 60_000);

  // G6 (resterna efter #2249): kundens ZIP- eller GitHub-import är kundens kod
  // och får en egen rad i versionens transaktion; mallens import är vår och får
  // ingen. Följdbygget ärver raden, så systemautofixen verifieras inte på den.
  it("kundens import får en egen rad och följdbygget nekas autofix; mallimportens följdbygge verifieras", async () => {
    const imported = await versions.createDraftVersion(chatId, null, files("kundens import"), undefined, {
      editKind: "imported_repo",
      customerFiles: true,
    });
    const template = await versions.createDraftVersion(chatId, null, files("mallens kod"), undefined, {
      editKind: "imported_repo",
    });
    expect(await receipts(imported.id)).toEqual([
      expect.objectContaining({ version_id: imported.id, meta: expect.objectContaining({ kind: "customer_files_edit" }) }),
    ]);
    expect(await receipts(template.id)).toEqual([]);

    const onImport = await versions.addAssistantMessageAndCreateDraftVersion(chatId, "uppföljning", files("vår generering"), {
      sourceVersionId: imported.id,
    });
    expect(await receipts(onImport.version.id)).toEqual([
      expect.objectContaining({ meta: expect.objectContaining({ inheritedFrom: imported.id }) }),
    ]);
    expect(await systemAutofixFor(onImport.version)).toBeNull();

    const onTemplate = await versions.addAssistantMessageAndCreateDraftVersion(chatId, "uppföljning", files("vår generering"), {
      sourceVersionId: template.id,
    });
    expect(await receipts(onTemplate.version.id)).toEqual([]);
    expect(await systemAutofixFor(onTemplate.version)).not.toBeNull();
  }, 60_000);

  // G6: kundens snabbändring (snabbändringsrutten sätter `customerFiles`, F5 på
  // #2254) tar kundens text och filer, så den får en egen rad, och
  // ett följdbygge på den eller på en återställning av den nekas autofix.
  it("snabbändringen får en egen rad; följdbygget på den och på en återställning av den nekas autofix", async () => {
    const base = await versions.addAssistantMessageAndCreateDraftVersion(chatId, "bas", files("vår generering"));
    expect(await receipts(base.version.id)).toEqual([]);
    const quick = await versions.addAssistantMessageAndCreateDraftVersion(chatId, "snabbändring", files("kundens text"), {
      editKind: "quick_edit",
      customerFiles: true,
      sourceVersionId: base.version.id,
      sourceFilesRevision: base.version.files_revision,
    });
    const [own] = await receipts(quick.version.id);
    expect(own).toMatchObject({ version_id: quick.version.id, meta: { kind: "customer_files_edit", editedAt: expect.any(String) } });
    expect(own!.meta).not.toHaveProperty("inheritedFrom");

    const onQuick = await versions.addAssistantMessageAndCreateDraftVersion(chatId, "uppföljning", files("vår generering"), {
      sourceVersionId: quick.version.id,
    });
    expect(await systemAutofixFor(onQuick.version)).toBeNull();

    const restored = await versions.addAssistantMessageAndCreateDraftVersion(chatId, "återställning", files("kundens text"), {
      editKind: "restore",
      sourceVersionId: quick.version.id,
      sourceFilesRevision: quick.version.files_revision,
    });
    const onRestore = await versions.addAssistantMessageAndCreateDraftVersion(chatId, "uppföljning", files("vår generering"), {
      sourceVersionId: restored.version.id,
    });
    expect(await receipts(onRestore.version.id)).toEqual([
      expect.objectContaining({ meta: expect.objectContaining({ inheritedFrom: restored.version.id }) }),
    ]);
    expect(await systemAutofixFor(onRestore.version)).toBeNull();
  }, 60_000);
});
