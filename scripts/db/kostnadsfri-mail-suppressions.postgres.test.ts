// @vitest-environment node
/**
 * Spärrlistan per mejladress mot riktig Postgres.
 *
 * Varför DB-backat: listans löften är SQL. Nyckeln på adressen, `ON CONFLICT DO
 * NOTHING` (första spärren gäller), engångsläsningen av redan avregistrerade
 * företagsrader och behörigheterna går inte att se i enhetstesterna, som mockar
 * databasen. Här körs migrationen två gånger i ett transaktionslokalt schema
 * med en liten `kostnadsfri_pages`, och de riktiga tjänstefunktionerna körs
 * mot samma anslutning (`search_path` pekar på schemat). Inget skrivs i
 * `public`, och allt rullas tillbaka i afterAll.
 *
 * Samma rollmönster som `kostnadsfri-funnel-events-rls.postgres.test.ts`: CI:s
 * Postgres saknar `anon`, `authenticated` och `service_role`, och en ägande
 * eller BYPASSRLS-roll skulle dölja en saknad policy, så migrationens
 * backendroll byts mot en vanlig testroll när värdens `service_role` inte är
 * vanlig.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { config as loadEnvFile } from "dotenv";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkDbEnvTarget, loadDbTargets, resolveConfiguredDbUrl } from "./check-db-env-target.mjs";
import { connectionStringForPg, resolveSslConfig } from "./db-ssl.mjs";

if (existsSync(".env.local")) loadEnvFile({ path: ".env.local", override: false });

const resolved = resolveConfiguredDbUrl(process.env);
const verdict = resolved && checkDbEnvTarget({
  expect: "dev", urlValue: resolved.value, targets: loadDbTargets(),
});
const url = verdict?.ok ? resolved!.value : null;
if (!url) {
  const message = `[kostnadsfri-mail-suppressions.postgres] ingen användbar dev-databas: ${verdict?.message ?? "ingen databas-URL i env"}`;
  if (process.env.REQUIRE_POSTGRES_TESTS?.trim() === "1") throw new Error(message);
  console.warn(`${message}. SKIPPAS.`);
}

type Service = typeof import("@/lib/db/services/kostnadsfri-mail-suppressions");

describe.skipIf(!url).each(["host-compatible", "isolated-backend"] as const)("kostnadsfri mail suppressions: %s", (mode) => {
  const schema = `suppress_${randomUUID().replaceAll("-", "")}`;
  const isolatedRole = `suppress_backend_${randomUUID().replaceAll("-", "")}`;
  let backendRole = "service_role";
  const namespace = `"${schema}"`;
  const list = `${namespace}.kostnadsfri_mail_suppressions`;
  let client: Client;
  let service: Service;
  let executor: NonNullable<Parameters<Service["suppressKostnadsfriEmail"]>[1]>;

  beforeAll(async () => {
    client = new Client({ connectionString: connectionStringForPg(url!), ssl: resolveSslConfig(url!) });
    await client.connect();
    await client.query("BEGIN");
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
          CREATE ROLE anon NOLOGIN NOSUPERUSER NOBYPASSRLS;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
          CREATE ROLE authenticated NOLOGIN NOSUPERUSER NOBYPASSRLS;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
          CREATE ROLE service_role NOLOGIN NOSUPERUSER NOBYPASSRLS;
        END IF;
      END $$;
    `);
    const hostRole = await client.query(`
      SELECT rolsuper, rolbypassrls,
        pg_has_role('service_role', current_user, 'USAGE') AS inherits_owner
      FROM pg_roles WHERE rolname = 'service_role'
    `);
    const host = hostRole.rows[0];
    if (mode === "isolated-backend" || host.rolsuper || host.rolbypassrls || host.inherits_owner) {
      backendRole = isolatedRole;
      await client.query(`CREATE ROLE ${backendRole} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
    }

    await client.query(`
      CREATE SCHEMA ${namespace};
      GRANT USAGE ON SCHEMA ${namespace} TO PUBLIC;
      -- Model exposed-table defaults: the migration must revoke what clients would inherit.
      ALTER DEFAULT PRIVILEGES IN SCHEMA ${namespace}
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated;
      CREATE TABLE ${namespace}.kostnadsfri_pages (
        id BIGSERIAL PRIMARY KEY, slug TEXT UNIQUE NOT NULL, contact_email TEXT, extra_data JSONB
      );
      INSERT INTO ${namespace}.kostnadsfri_pages (slug, contact_email, extra_data) VALUES
        -- Same address under two slugs, unsubscribed at different times: the earliest is kept.
        ('avreg-sen-ab', ' Ada@Acme.SE ', '{"unsubscribedAt":"2026-10-05T09:00:00.000Z"}'),
        ('avreg-tidig-ab', 'ada@acme.se', '{"unsubscribedAt":"2026-10-02T09:00:00.000Z","profile":{"city":"Lund"}}'),
        -- A timestamp the route never wrote: the address is listed, with the migration's own time.
        ('avreg-udda-ab', 'udda@exempel.se', '{"unsubscribedAt":"igår"}'),
        -- Not unsubscribed, no address, or no object: never on the list.
        ('aktiv-ab', 'aktiv@exempel.se', '{"profile":{"city":"Lund"}}'),
        ('tom-avreg-ab', 'tom@exempel.se', '{"unsubscribedAt":"  "}'),
        ('utan-adress-ab', NULL, '{"unsubscribedAt":"2026-10-02T09:00:00.000Z"}'),
        ('blank-adress-ab', '   ', '{"unsubscribedAt":"2026-10-02T09:00:00.000Z"}'),
        ('ingen-extra-ab', 'ingen@exempel.se', NULL),
        ('lista-extra-ab', 'lista@exempel.se', '["unsubscribedAt"]');
    `);
    // Only what the «nej tack» lookup reads: which address a registered mail went to.
    await client.query(`
      CREATE TABLE ${namespace}.kostnadsfri_mail_events (message_id TEXT PRIMARY KEY, recipient TEXT NOT NULL);
      INSERT INTO ${namespace}.kostnadsfri_mail_events VALUES ('${"a".repeat(32)}', 'info@vidare.se');
    `);
    const pagesBefore = await client.query(`SELECT md5(string_agg(t::text, '|' ORDER BY id)) AS sum FROM ${namespace}.kostnadsfri_pages t`);
    const source = await readFile(join(process.cwd(), "src/lib/db/migrations/add-kostnadsfri-mail-suppressions.sql"), "utf8");
    const migration = source.replaceAll("public.", `${namespace}.`).replaceAll("service_role", backendRole);
    await client.query(migration);
    await client.query(migration); // a rerun must keep the rows, the grants and the policy
    const pagesAfter = await client.query(`SELECT md5(string_agg(t::text, '|' ORDER BY id)) AS sum FROM ${namespace}.kostnadsfri_pages t`);
    expect(pagesAfter.rows).toEqual(pagesBefore.rows);

    // The service's unqualified table name resolves to the test schema on this connection only.
    await client.query(`SET LOCAL search_path TO ${namespace}`);
    process.env.POSTGRES_URL ??= url!;
    service = await import("@/lib/db/services/kostnadsfri-mail-suppressions");
    executor = drizzle(client);
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    await client.query("ROLLBACK").catch(() => null);
    await client.end().catch(() => null);
  }, 60_000);

  async function asRole(role: string, statements: string[], grantClientAccess = false) {
    await client.query("SAVEPOINT role_access");
    try {
      if (grantClientAccess) await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${list} TO ${role}`);
      await client.query(`SET LOCAL ROLE ${role}`);
      const results = [];
      for (const statement of statements) results.push(await client.query(statement));
      return results;
    } finally {
      await client.query("ROLLBACK TO SAVEPOINT role_access");
      await client.query("RELEASE SAVEPOINT role_access");
    }
  }

  it("lists the addresses of company rows that were already unsubscribed, once each", async () => {
    const rows = await client.query(`SELECT email, suppressed_at, source FROM ${list} ORDER BY email`);
    expect(rows.rows.map((row) => [row.email, row.source])).toEqual([
      ["ada@acme.se", "page"],
      ["udda@exempel.se", "page"],
    ]);
    expect(rows.rows[0].suppressed_at.toISOString()).toBe("2026-10-02T09:00:00.000Z");
    // The unreadable timestamp became the migration's own time, not a failed migration.
    expect(Date.now() - rows.rows[1].suppressed_at.getTime()).toBeLessThan(10 * 60_000);
  });

  it("blocks an address for every later send, whatever slug it is sent under and without any company row", async () => {
    const address = `nej-${randomUUID()}@exempel.se`;
    expect(await service.getKostnadsfriSuppression(address, executor)).toBeNull();

    // The one-click token carries the address as it was typed in the send list.
    const saved = await service.suppressKostnadsfriEmail(
      { email: `  ${address.toUpperCase()} `, source: "one-click", at: new Date("2026-12-01T08:00:00.000Z") },
      executor,
    );
    expect(saved).toEqual({ email: address, suppressedAt: "2026-12-01T08:00:00.000Z", source: "one-click", created: true });

    // No kostnadsfri_pages row exists for the address; the list alone answers.
    const pages = await client.query(`SELECT 1 FROM ${namespace}.kostnadsfri_pages WHERE lower(btrim(contact_email)) = $1`, [address]);
    expect(pages.rowCount).toBe(0);
    expect(await service.getKostnadsfriSuppression(` ${address.toUpperCase()}`, executor)).toEqual({
      email: address, suppressedAt: "2026-12-01T08:00:00.000Z", source: "one-click",
    });
    const found = await service.findKostnadsfriSuppressions([address, "aktiv@exempel.se", null, "inte en adress"], executor);
    expect([...found.keys()]).toEqual([address]);
  });

  it("finds the address a registered mail went to, so a forwarded «nej tack» can block it too", async () => {
    expect(await service.findKostnadsfriMailRecipient("a".repeat(32), executor)).toBe("info@vidare.se");
    expect(await service.findKostnadsfriMailRecipient("b".repeat(32), executor)).toBeNull();
  });

  it("keeps the first suppression when the same address says no again", async () => {
    const address = `igen-${randomUUID()}@exempel.se`;
    const first = await service.suppressKostnadsfriEmail(
      { email: address, source: "reply", at: new Date("2026-12-02T08:00:00.000Z") }, executor,
    );
    const again = await service.suppressKostnadsfriEmail({ email: address.toUpperCase(), source: "one-click" }, executor);
    expect(first?.created).toBe(true);
    expect(again).toEqual({ email: address, suppressedAt: "2026-12-02T08:00:00.000Z", source: "reply", created: false });
    const rows = await client.query(`SELECT count(*)::int AS n FROM ${list} WHERE email = $1`, [address]);
    expect(rows.rows).toEqual([{ n: 1 }]);
  });

  it("stores a future time as now and refuses a value that cannot be an address", async () => {
    const address = `framtid-${randomUUID()}@exempel.se`;
    const saved = await service.suppressKostnadsfriEmail(
      { email: address, source: "manual", at: new Date(Date.now() + 86_400_000) }, executor,
    );
    expect(Math.abs(Date.now() - new Date(saved!.suppressedAt).getTime())).toBeLessThan(10 * 60_000);
    for (const junk of ["", "   ", "ingen-snabel-a", "två@snabel@a.se", "med mellanslag@a.se", `${"a".repeat(320)}@a.se`]) {
      expect(await service.suppressKostnadsfriEmail({ email: junk, source: "manual" }, executor), junk).toBeNull();
    }
  });

  it("returns the newest suppressions first and says when the cap cut the list", async () => {
    const all = await service.listKostnadsfriSuppressions(10_000, executor);
    expect(all.complete).toBe(true);
    expect(all.addresses.length).toBeGreaterThanOrEqual(2);
    const times = all.addresses.map((row) => row.suppressedAt);
    expect(times).toEqual([...times].sort().reverse());
    expect(all.addresses.find((row) => row.email === "ada@acme.se")).toEqual({
      email: "ada@acme.se", suppressedAt: "2026-10-02T09:00:00.000Z", source: "page",
    });
    const capped = await service.listKostnadsfriSuppressions(1, executor);
    expect(capped).toEqual({ addresses: [all.addresses[0]], complete: false });
  });

  it("rejects an unknown source and a key that is not trimmed", async () => {
    for (const statement of [
      `INSERT INTO ${list} (email, source) VALUES ('a@exempel.se', 'okänd')`,
      `INSERT INTO ${list} (email, source) VALUES (' a@exempel.se', 'manual')`,
      `INSERT INTO ${list} (email, source) VALUES ('', 'manual')`,
    ]) {
      await client.query("SAVEPOINT bad_row");
      await expect(client.query(statement)).rejects.toMatchObject({ code: "23514" });
      await client.query("ROLLBACK TO SAVEPOINT bad_row");
      await client.query("RELEASE SAVEPOINT bad_row");
    }
  });

  it("keeps RLS on and lets the backend role read and add without ownership, never change or remove", async () => {
    const state = await client.query(`
      SELECT c.relrowsecurity,
        c.relowner = '${backendRole}'::regrole AS backend_owns_table,
        has_table_privilege('${backendRole}', c.oid, 'SELECT') AS backend_select,
        has_table_privilege('${backendRole}', c.oid, 'INSERT') AS backend_insert,
        has_table_privilege('${backendRole}', c.oid, 'UPDATE') AS backend_update,
        has_table_privilege('${backendRole}', c.oid, 'DELETE') AS backend_delete,
        has_table_privilege('${backendRole}', c.oid, 'TRUNCATE') AS backend_truncate
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = 'kostnadsfri_mail_suppressions'
    `, [schema]);
    expect(state.rows).toEqual([{
      relrowsecurity: true, backend_owns_table: false,
      backend_select: true, backend_insert: true, backend_update: false,
      backend_delete: false, backend_truncate: false,
    }]);
    const policies = await client.query(`
      SELECT tablename, policyname, roles::text[] AS roles FROM pg_policies WHERE schemaname = $1
    `, [schema]);
    expect(policies.rows).toEqual([{
      tablename: "kostnadsfri_mail_suppressions",
      policyname: "kostnadsfri_mail_suppressions_backend_full_access",
      roles: [backendRole],
    }]);

    const [existing, inserted] = await asRole(backendRole, [
      `SELECT email FROM ${list} WHERE email = 'ada@acme.se'`,
      `INSERT INTO ${list} (email, source) VALUES ('backend@exempel.se', 'manual') RETURNING email`,
    ]);
    expect(existing.rows).toEqual([{ email: "ada@acme.se" }]);
    expect(inserted.rows).toEqual([{ email: "backend@exempel.se" }]);
    for (const statement of [`UPDATE ${list} SET source = 'manual'`, `DELETE FROM ${list}`, `TRUNCATE ${list}`]) {
      await expect(asRole(backendRole, [statement])).rejects.toMatchObject({ code: "42501" });
    }
  });

  it.each(["anon", "authenticated"] as const)("%s has no access to the list, with or without table grants", async (role) => {
    const insert = `INSERT INTO ${list} (email, source) VALUES ('klient@exempel.se', 'manual')`;
    for (const statement of [`SELECT * FROM ${list}`, insert, `UPDATE ${list} SET source = 'manual'`, `DELETE FROM ${list}`]) {
      await expect(asRole(role, [statement])).rejects.toMatchObject({ code: "42501" });
    }
    const results = await asRole(role, [
      `SELECT * FROM ${list}`, `UPDATE ${list} SET source = 'manual'`, `DELETE FROM ${list}`,
    ], true);
    expect(results.map((result) => result.rowCount)).toEqual([0, 0, 0]);
    await expect(asRole(role, [insert], true)).rejects.toThrow(/row-level security/);
  });
});
