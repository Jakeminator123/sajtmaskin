// @vitest-environment node
/** Metadata-only ACL regression: no DELETE, TRUNCATE or other denied operation is executed. */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { checkDbEnvTarget, loadDbTargets, resolveConfiguredDbUrl } from "./check-db-env-target.mjs";
import { connectionStringForPg, resolveSslConfig } from "./db-ssl.mjs";

const resolved = resolveConfiguredDbUrl(process.env);
const verdict = resolved && checkDbEnvTarget({ expect: "dev", urlValue: resolved.value, targets: loadDbTargets() });
const url = verdict?.ok ? resolved!.value : null;
if (!url && process.env.REQUIRE_POSTGRES_TESTS?.trim() === "1") {
  throw new Error("An explicit dev/loopback PostgreSQL target is required for the mail ACL regression");
}

describe.skipIf(!url)("mail feedback forward grants", () => {
  it("removes broad inherited defaults only from the two feedback tables, preserving RLS and definitions", async () => {
    const suffix = randomUUID().replaceAll("-", "");
    const schema = `mail_acl_${suffix}`;
    const backend = `mail_backend_${suffix}`;
    const anon = `mail_anon_${suffix}`;
    const authenticated = `mail_auth_${suffix}`;
    const client = new Client({ connectionString: connectionStringForPg(url!), ssl: resolveSslConfig(url!) });
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query(`
        CREATE ROLE ${backend} NOLOGIN NOSUPERUSER NOBYPASSRLS;
        CREATE ROLE ${anon} NOLOGIN NOSUPERUSER NOBYPASSRLS;
        CREATE ROLE ${authenticated} NOLOGIN NOSUPERUSER NOBYPASSRLS;
        CREATE SCHEMA ${schema};
        GRANT USAGE ON SCHEMA ${schema} TO PUBLIC;
        CREATE TABLE ${schema}.kostnadsfri_mail_events (message_id text PRIMARY KEY);
        ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT ALL PRIVILEGES ON TABLES TO ${backend} WITH GRANT OPTION;
        ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT ALL PRIVILEGES ON TABLES TO ${anon}, ${authenticated};
        CREATE TABLE ${schema}.unrelated_table (id integer);
      `);
      const readMigration = async (name: string) => (await readFile(join(process.cwd(), "src/lib/db/migrations", name), "utf8"))
        .replaceAll("public.", `${schema}.`).replaceAll("service_role", backend)
        .replace(/\banon\b/g, anon).replace(/\bauthenticated\b/g, authenticated);
      await client.query(await readMigration("add-kostnadsfri-mail-feedback.sql"));
      const metadata = async () => (await client.query(`
        SELECT c.oid::text, c.relname, c.relowner::text, c.relrowsecurity, c.relforcerowsecurity,
          c.relacl::text, pg_get_userbyid(c.relowner) = $2 AS backend_owns_table
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=$1 AND c.relkind='r' ORDER BY c.relname
      `, [schema, backend])).rows;
      const policies = async () => (await client.query(`
        SELECT c.relname, p.polname, p.polcmd, p.polroles::text,
          pg_get_expr(p.polqual,p.polrelid) AS using_expression,
          pg_get_expr(p.polwithcheck,p.polrelid) AS check_expression
        FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 ORDER BY c.relname,p.polname
      `, [schema])).rows;
      const grants = async () => (await client.query(`
        SELECT c.relname, a.privilege_type, a.is_grantable
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE n.nspname=$1 AND a.grantee=$2::regrole AND c.relname IN
          ('kostnadsfri_mail_feedback','kostnadsfri_mailbox_checks')
        ORDER BY c.relname,a.privilege_type
      `, [schema, backend])).rows;
      const before = await metadata();
      const beforePolicies = await policies();
      expect((await grants()).some(row => row.privilege_type === "DELETE")).toBe(true);
      expect((await grants()).some(row => row.privilege_type === "TRUNCATE")).toBe(true);
      const forward = await readMigration("restrict-kostnadsfri-mail-feedback-backend-grants.sql");
      await client.query(forward);
      const narrowed = await grants();
      expect(narrowed).toEqual(["kostnadsfri_mail_feedback", "kostnadsfri_mailbox_checks"].flatMap(relname =>
        ["INSERT", "SELECT", "UPDATE"].map(privilege_type => ({ relname, privilege_type, is_grantable: false }))));
      await client.query(forward);
      expect(await grants()).toEqual(narrowed);
      const after = await metadata();
      expect(after.map(({ relacl: _acl, ...row }) => row)).toEqual(before.map(({ relacl: _acl, ...row }) => row));
      expect(after.filter(row => ["unrelated_table", "kostnadsfri_mail_events"].includes(row.relname)))
        .toEqual(before.filter(row => ["unrelated_table", "kostnadsfri_mail_events"].includes(row.relname)));
      expect(after.filter(row => row.relname.startsWith("kostnadsfri_mail") && row.relname !== "kostnadsfri_mail_events")
        .every(row => row.relrowsecurity && !row.backend_owns_table)).toBe(true);
      expect(await policies()).toEqual(beforePolicies);
      const clientAccess = await client.query(`
        SELECT c.relname, r.rolname,
          has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS any_access
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN pg_roles r
        WHERE n.nspname=$1 AND r.rolname IN ($2,$3) AND c.relname IN
          ('kostnadsfri_mail_feedback','kostnadsfri_mailbox_checks')
      `, [schema, anon, authenticated]);
      expect(clientAccess.rows).toHaveLength(4);
      expect(clientAccess.rows.every(row => !row.any_access)).toBe(true);
    } finally {
      await client.query("ROLLBACK").catch(() => null);
      await client.end();
    }
  }, 30_000);
});
