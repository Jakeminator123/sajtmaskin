// @vitest-environment node
/**
 * Upgrade-only feedback ACL/RLS contract against real Postgres. A minimal
 * pre-existing event table is enough: db:init and its general policies never
 * run. Only the public namespace is remapped to a transaction-local schema.
 * A privileged/owning host service_role is preserved: its policy role is
 * remapped to a unique ordinary role. Vanilla Postgres also exercises the
 * real service_role. All fixtures, grants, roles and DDL roll back in afterAll.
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
  const message = `[kostnadsfri-mail-feedback-rls.postgres] ingen användbar dev-databas: ${verdict?.message ?? "ingen databas-URL i env"}`;
  if (process.env.REQUIRE_POSTGRES_TESTS?.trim() === "1") throw new Error(message);
  console.warn(`${message}. SKIPPAS.`);
}

describe.skipIf(!url).each(["host-compatible", "isolated-backend"] as const)("kostnadsfri feedback upgrade ACL/RLS: %s", (mode) => {
  const schema = `feedback_rls_${randomUUID().replaceAll("-", "")}`;
  const isolatedRole = `feedback_backend_${randomUUID().replaceAll("-", "")}`;
  let backendRole = "service_role";
  const namespace = `"${schema}"`;
  const feedback = `${namespace}.kostnadsfri_mail_feedback`;
  const checks = `${namespace}.kostnadsfri_mailbox_checks`;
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
    // A bypass/owner role would hide a missing policy. Preserve host roles;
    // remap only the migration's role name when an ordinary test role is needed.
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
      INSERT INTO ${namespace}.kostnadsfri_mail_events VALUES ('owner-message');
      -- Model exposed-table defaults before the upgrade revokes client ACLs.
      ALTER DEFAULT PRIVILEGES IN SCHEMA ${namespace}
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated;
    `);
    const source = await readFile(join(process.cwd(), "src/lib/db/migrations/add-kostnadsfri-mail-feedback.sql"), "utf8");
    const migration = source.replaceAll("public.", `${namespace}.`).replaceAll("service_role", backendRole);
    await client.query(migration);
    await client.query(migration); // upgrade reruns must preserve the policies
    await client.query(`
      INSERT INTO ${feedback} VALUES ('owner-message', 'reply', '2026-12-01T10:00:00Z');
      INSERT INTO ${checks} VALUES ('owner@example.test', '2026-12-01T10:00:00Z');
    `);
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
        await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${feedback}, ${checks} TO ${role}`);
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

  it("keeps RLS enabled, backend policy roles narrow and DELETE ungranted", async () => {
    const state = await client.query(`
      SELECT c.relname, c.relrowsecurity,
        c.relowner = '${backendRole}'::regrole AS service_owns_table,
        has_table_privilege('${backendRole}', c.oid, 'SELECT') AS service_select,
        has_table_privilege('${backendRole}', c.oid, 'INSERT') AS service_insert,
        has_table_privilege('${backendRole}', c.oid, 'UPDATE') AS service_update,
        has_table_privilege('${backendRole}', c.oid, 'DELETE') AS service_delete
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname <> 'kostnadsfri_mail_events' AND c.relkind = 'r'
      ORDER BY c.relname
    `, [schema]);
    expect(state.rows).toEqual(["kostnadsfri_mail_feedback", "kostnadsfri_mailbox_checks"].map((relname) => ({
      relname, relrowsecurity: true, service_owns_table: false,
      service_select: true, service_insert: true, service_update: true, service_delete: false,
    })));
    const policies = await client.query(`
      SELECT tablename, roles::text[] AS roles FROM pg_policies
      WHERE schemaname = $1 ORDER BY tablename
    `, [schema]);
    expect(policies.rows).toEqual(["kostnadsfri_mail_feedback", "kostnadsfri_mailbox_checks"].map((tablename) => ({
      tablename, roles: [backendRole],
    })));
  });

  it("backend role reads, inserts and upserts both tables without ownership or BYPASSRLS", async () => {
    const [identity, existingFeedback, insertedFeedback, updatedFeedback, existingCheck, insertedCheck, updatedCheck] = await asRole(backendRole, [
      "SELECT current_user",
      `SELECT kind FROM ${feedback} WHERE message_id = 'owner-message'`,
      `INSERT INTO ${feedback} VALUES ('owner-message', 'automatic', '2026-12-02T10:00:00Z') RETURNING kind`,
      `INSERT INTO ${feedback} VALUES ('owner-message', 'automatic', '2026-12-01T09:00:00Z')
       ON CONFLICT (message_id, kind) DO UPDATE SET observed_at = LEAST(${feedback}.observed_at, EXCLUDED.observed_at)
       RETURNING observed_at`,
      `SELECT mailbox FROM ${checks} WHERE mailbox = 'owner@example.test'`,
      `INSERT INTO ${checks} VALUES ('service@example.test', '2026-12-01T10:00:00Z') RETURNING mailbox`,
      `INSERT INTO ${checks} VALUES ('service@example.test', '2026-12-02T10:00:00Z')
       ON CONFLICT (mailbox) DO UPDATE SET checked_at = EXCLUDED.checked_at RETURNING checked_at`,
    ]);
    expect(identity.rows).toEqual([{ current_user: backendRole }]);
    expect(existingFeedback.rows).toEqual([{ kind: "reply" }]);
    expect(insertedFeedback.rows).toEqual([{ kind: "automatic" }]);
    expect(updatedFeedback.rows).toEqual([{ observed_at: new Date("2026-12-01T09:00:00Z") }]);
    expect(existingCheck.rows).toEqual([{ mailbox: "owner@example.test" }]);
    expect(insertedCheck.rows).toEqual([{ mailbox: "service@example.test" }]);
    expect(updatedCheck.rows).toEqual([{ checked_at: new Date("2026-12-02T10:00:00Z") }]);
    for (const table of [feedback, checks]) {
      await expect(asRole(backendRole, [`DELETE FROM ${table}`])).rejects.toMatchObject({ code: "42501" });
    }
  });

  it.each(["anon", "authenticated"] as const)("%s retains no SQL access after the upgrade", async (role) => {
    for (const statement of [
      `SELECT * FROM ${feedback}`, `SELECT * FROM ${checks}`,
      `INSERT INTO ${feedback} VALUES ('owner-message', 'automatic', now())`,
      `INSERT INTO ${checks} VALUES ('client@example.test', now())`,
      `UPDATE ${feedback} SET observed_at = now()`, `UPDATE ${checks} SET checked_at = now()`,
      `DELETE FROM ${feedback}`, `DELETE FROM ${checks}`,
    ]) {
      await expect(asRole(role, [statement])).rejects.toMatchObject({ code: "42501" });
    }
  });

  it.each(["anon", "authenticated"] as const)("%s also has no RLS row access if table ACLs are granted separately", async (role) => {
    const results = await asRole(role, [
      `SELECT * FROM ${feedback}`, `SELECT * FROM ${checks}`,
      `UPDATE ${feedback} SET observed_at = now()`, `UPDATE ${checks} SET checked_at = now()`,
      `DELETE FROM ${feedback}`, `DELETE FROM ${checks}`,
    ], true);
    expect(results.map((result) => result.rowCount)).toEqual([0, 0, 0, 0, 0, 0]);
    for (const statement of [
      `INSERT INTO ${feedback} VALUES ('owner-message', 'automatic', now())`,
      `INSERT INTO ${checks} VALUES ('client@example.test', now())`,
    ]) {
      await expect(asRole(role, [statement], true)).rejects.toMatchObject({ code: "42501" });
    }
  });
});
