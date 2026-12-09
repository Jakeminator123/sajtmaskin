// @vitest-environment node
/**
 * Trattloggens ACL/RLS mot riktig Postgres (granskningsfynd F3 på #2021).
 * `kostnadsfri-funnel-events-migration.test.ts` läser bara SQL-texten, och
 * CI:s Postgres saknar rollerna `anon`, `authenticated` och `service_role`, så
 * migrationens grant- och policygren kördes aldrig. Här skapas rollerna och
 * migrationen körs två gånger i ett transaktionslokalt schema. Samma mönster
 * som `kostnadsfri-mail-feedback-rls.postgres.test.ts`: en ägande eller
 * BYPASSRLS-roll skulle dölja en saknad policy, så migrationens backendroll
 * byts mot en vanlig testroll när värdens `service_role` inte är vanlig.
 * Allt rullas tillbaka i afterAll.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { config as loadEnvFile } from "dotenv";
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
  const message = `[kostnadsfri-funnel-events-rls.postgres] ingen användbar dev-databas: ${verdict?.message ?? "ingen databas-URL i env"}`;
  if (process.env.REQUIRE_POSTGRES_TESTS?.trim() === "1") throw new Error(message);
  console.warn(`${message}. SKIPPAS.`);
}

const MAIL_ID = "a".repeat(32);
const VISIT_ID = "b".repeat(32);

describe.skipIf(!url).each(["host-compatible", "isolated-backend"] as const)("kostnadsfri funnel events ACL/RLS: %s", (mode) => {
  const schema = `funnel_rls_${randomUUID().replaceAll("-", "")}`;
  const isolatedRole = `funnel_backend_${randomUUID().replaceAll("-", "")}`;
  let backendRole = "service_role";
  const namespace = `"${schema}"`;
  const funnel = `${namespace}.kostnadsfri_funnel_events`;
  const sequence = `${namespace}.kostnadsfri_funnel_events_id_seq`;
  const insertRow = (event: string) =>
    `INSERT INTO ${funnel} (slug, message_id, visit_id, event, value, env)
     VALUES ('inbjudan-a', '${MAIL_ID}', '${VISIT_ID}', '${event}', 1200, 'development') RETURNING event`;
  let client: Client;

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
    const role = await client.query(`
      SELECT rolsuper, rolbypassrls, pg_has_role(rolname, current_user, 'USAGE') AS inherits_owner
      FROM pg_roles WHERE rolname = $1
    `, [backendRole]);
    expect(role.rows).toEqual([{ rolsuper: false, rolbypassrls: false, inherits_owner: false }]);

    await client.query(`
      CREATE SCHEMA ${namespace};
      GRANT USAGE ON SCHEMA ${namespace} TO PUBLIC;
      CREATE TABLE ${namespace}.kostnadsfri_mail_events (message_id text PRIMARY KEY);
      -- Model exposed-table defaults: the migration must revoke what clients would inherit.
      ALTER DEFAULT PRIVILEGES IN SCHEMA ${namespace}
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated;
    `);
    const source = await readFile(join(process.cwd(), "src/lib/db/migrations/add-kostnadsfri-funnel-events.sql"), "utf8");
    const migration = source.replaceAll("public.", `${namespace}.`).replaceAll("service_role", backendRole);
    await client.query(migration);
    await client.query(migration); // reruns must keep grants and the policy
    await client.query(insertRow("klick"));
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    await client.query("ROLLBACK").catch(() => null);
    await client.end().catch(() => null);
  }, 60_000);

  async function asRole(role: string, statements: string[], grantClientAccess = false) {
    await client.query("SAVEPOINT role_access");
    try {
      if (grantClientAccess) {
        await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${funnel} TO ${role}`);
        await client.query(`GRANT USAGE ON SEQUENCE ${sequence} TO ${role}`);
      }
      await client.query(`SET LOCAL ROLE ${role}`);
      const results = [];
      for (const statement of statements) results.push(await client.query(statement));
      return results;
    } finally {
      await client.query("ROLLBACK TO SAVEPOINT role_access");
      await client.query("RELEASE SAVEPOINT role_access");
    }
  }

  it("keeps RLS enabled and gives the backend role select and insert only, through one policy", async () => {
    const state = await client.query(`
      SELECT c.relrowsecurity,
        c.relowner = '${backendRole}'::regrole AS backend_owns_table,
        has_table_privilege('${backendRole}', c.oid, 'SELECT') AS backend_select,
        has_table_privilege('${backendRole}', c.oid, 'INSERT') AS backend_insert,
        has_table_privilege('${backendRole}', c.oid, 'UPDATE') AS backend_update,
        has_table_privilege('${backendRole}', c.oid, 'DELETE') AS backend_delete,
        has_table_privilege('${backendRole}', c.oid, 'TRUNCATE') AS backend_truncate,
        has_sequence_privilege('${backendRole}', '${sequence}', 'USAGE') AS backend_sequence
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = 'kostnadsfri_funnel_events'
    `, [schema]);
    expect(state.rows).toEqual([{
      relrowsecurity: true, backend_owns_table: false,
      backend_select: true, backend_insert: true, backend_update: false,
      backend_delete: false, backend_truncate: false, backend_sequence: true,
    }]);
    const policies = await client.query(`
      SELECT tablename, policyname, roles::text[] AS roles FROM pg_policies
      WHERE schemaname = $1 ORDER BY tablename
    `, [schema]);
    expect(policies.rows).toEqual([{
      tablename: "kostnadsfri_funnel_events",
      policyname: "kostnadsfri_funnel_events_backend_full_access",
      roles: [backendRole],
    }]);
  });

  it("adds the three nullable label columns to the mail register", async () => {
    const columns = await client.query(`
      SELECT column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = 'kostnadsfri_mail_events'
        AND column_name IN ('industry', 'industry_theme', 'campaign')
      ORDER BY column_name
    `, [schema]);
    expect(columns.rows).toEqual(["campaign", "industry", "industry_theme"].map((column_name) => ({
      column_name, data_type: "text", is_nullable: "YES",
    })));
  });

  it("lets the backend role read and append without ownership or BYPASSRLS, never update or delete", async () => {
    const [identity, existing, inserted] = await asRole(backendRole, [
      "SELECT current_user",
      `SELECT event FROM ${funnel} WHERE message_id = '${MAIL_ID}' ORDER BY id`,
      insertRow("sidvisning"),
    ]);
    expect(identity.rows).toEqual([{ current_user: backendRole }]);
    expect(existing.rows).toEqual([{ event: "klick" }]);
    expect(inserted.rows).toEqual([{ event: "sidvisning" }]);
    for (const statement of [`UPDATE ${funnel} SET value = 0`, `DELETE FROM ${funnel}`, `TRUNCATE ${funnel}`]) {
      await expect(asRole(backendRole, [statement])).rejects.toMatchObject({ code: "42501" });
    }
  });

  it.each(["anon", "authenticated"] as const)("%s has no SQL access to the log", async (role) => {
    for (const statement of [
      `SELECT * FROM ${funnel}`,
      insertRow("klick"),
      `UPDATE ${funnel} SET value = 0`,
      `DELETE FROM ${funnel}`,
    ]) {
      await expect(asRole(role, [statement])).rejects.toMatchObject({ code: "42501" });
    }
  });

  it.each(["anon", "authenticated"] as const)("%s also has no RLS row access if table ACLs are granted separately", async (role) => {
    const results = await asRole(role, [
      `SELECT * FROM ${funnel}`,
      `UPDATE ${funnel} SET value = 0`,
      `DELETE FROM ${funnel}`,
    ], true);
    expect(results.map((result) => result.rowCount)).toEqual([0, 0, 0]);
    await expect(asRole(role, [insertRow("klick")], true)).rejects.toThrow(/row-level security/);
  });
});
