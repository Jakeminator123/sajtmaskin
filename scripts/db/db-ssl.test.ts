import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { connectionStringForPg, resolveSslConfig } from "./db-ssl.mjs";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * Every DB script that opens a pool (`db-init.mjs`, `run-migrations.ts`,
 * `ensure-schema.mjs`) resolves SSL through here, so these cases lock the
 * contract they all depend on. The failure this prevents is subtle: one script
 * connecting while another rejects the SAME url, which made `db:migrate` fail on
 * `sslmode=disable` even though `db:init` worked.
 */
describe("resolveSslConfig", () => {
  it("disables TLS entirely for sslmode=disable (documented local Postgres)", () => {
    expect(
      resolveSslConfig("postgresql://u:p@localhost:5432/db?sslmode=disable", {
        env: {},
      }),
    ).toBe(false);
  });

  it("verifies certificates by default", () => {
    expect(
      resolveSslConfig("postgresql://u:p@host.pooler.supabase.com:5432/postgres", {
        env: {},
      }),
    ).toEqual({ rejectUnauthorized: true });
  });

  it("keeps verification on for sslmode=require (the production shape)", () => {
    expect(
      resolveSslConfig("postgresql://u:p@host.pooler.supabase.com:5432/postgres?sslmode=require", {
        env: {},
      }),
    ).toEqual({ rejectUnauthorized: true });
  });

  it("relaxes verification via DB_SSL_REJECT_UNAUTHORIZED=false", () => {
    // How prod migrations connect: Supabase presents a self-signed chain.
    expect(
      resolveSslConfig("postgresql://u:p@host:5432/db?sslmode=require", {
        env: { DB_SSL_REJECT_UNAUTHORIZED: "false" },
      }),
    ).toEqual({ rejectUnauthorized: false });
  });

  it("relaxes verification via allowInsecureSsl", () => {
    expect(
      resolveSslConfig("postgresql://u:p@host:5432/db", {
        allowInsecureSsl: true,
        env: {},
      }),
    ).toEqual({ rejectUnauthorized: false });
  });

  it("keeps sslmode=disable winning over the verification overrides", () => {
    // `disable` means "no TLS", not "TLS without verification" — those inputs
    // control strictness, never whether TLS is used at all.
    expect(
      resolveSslConfig("postgresql://u:p@localhost:5432/db?sslmode=disable", {
        allowInsecureSsl: true,
        env: { DB_SSL_REJECT_UNAUTHORIZED: "false" },
      }),
    ).toBe(false);
  });

  it("falls back to verifying TLS for an unparseable or missing string", () => {
    expect(resolveSslConfig("not-a-url", { env: {} })).toEqual({
      rejectUnauthorized: true,
    });
    expect(resolveSslConfig(undefined, { env: {} })).toEqual({
      rejectUnauthorized: true,
    });
  });
});

describe("connectionStringForPg", () => {
  it("strips sslmode so pg cannot override a relaxed ssl option", () => {
    // Live CI after #1340: URL sslmode=require + ssl.rejectUnauthorized=false
    // still verified the cert, because pg aliases require → verify-full.
    const cleaned = connectionStringForPg(
      "postgresql://u:p@host.pooler.supabase.com:6543/postgres?sslmode=require&supa=base-pooler.x",
    );
    const url = new URL(cleaned ?? "");
    expect(url.searchParams.has("sslmode")).toBe(false);
    expect(url.searchParams.has("supa")).toBe(false);
    expect(url.hostname).toBe("host.pooler.supabase.com");
  });

  it("leaves an unparseable string alone", () => {
    expect(connectionStringForPg("not-a-url")).toBe("not-a-url");
  });
});

// F-26: tolv skript strök `sslmode` för hand och tvingade TLS, så
// `sslmode=disable` (lokal Postgres) gav SSL-fel i dem men inte i db:init.
describe("DB scripts that open a connection", () => {
  const scripts = readdirSync(SCRIPTS_DIR)
    .filter((name) => /\.(mjs|ts)$/.test(name) && !name.includes(".test.") && name !== "db-ssl.mjs")
    .map((name) => ({ name, source: readFileSync(join(SCRIPTS_DIR, name), "utf8") }))
    .filter(({ source }) => /new (pg\.)?(Pool|Client)\(/.test(source));

  it("finds the scripts", () => {
    expect(scripts.length).toBeGreaterThan(10);
  });

  it.each(scripts.map(({ name }) => name))("%s resolves SSL through db-ssl.mjs", (name) => {
    const { source } = scripts.find((script) => script.name === name)!;
    expect(source).toContain("db-ssl.mjs");
    expect(source).not.toMatch(/rejectUnauthorized/);
  });
});
