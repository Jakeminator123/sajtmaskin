import { createHash } from "crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const state = vi.hoisted(() => ({
  row: { email_verified: false, password_hash: "attacker-hash", verification_token: "", verification_token_expires: new Date() },
  queries: [] as { sql: string; params: unknown[] }[],
}));
vi.mock("@/lib/config", () => ({ SECRETS: { testUserEmail: "", superadminEmail: "" } }));
vi.mock("@/lib/db/client", () => ({ dbConfigured: true, db: {
  update: () => ({ set: (values: Record<string, unknown>) => ({ where: (condition: SQL) => ({
    returning: async () => {
      const query = new PgDialect().sqlToQuery(condition);
      state.queries.push(query);
      const [verified, hashedToken, now] = query.params;
      if (state.row.email_verified !== verified ||
        state.row.verification_token !== hashedToken ||
        state.row.verification_token_expires <= new Date(now as string)) return [];
      Object.assign(state.row, values);
      return [{ id: "owner" }];
    },
  }) }) }),
  select: () => ({ from: () => ({ where: (condition: SQL) => ({
    limit: async () => {
      const query = new PgDialect().sqlToQuery(condition);
      state.queries.push(query);
      const [hashedToken] = query.params;
      return state.row.verification_token === hashedToken ? [{ id: "owner", ...state.row }] : [];
    },
  }) }) }),
} }));
import { getUserByVerificationToken, verifyEmailWithPassword } from "./users";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe("atomic email verification", () => {
  beforeEach(() => {
    state.queries = [];
    state.row = { email_verified: false, password_hash: "attacker-hash", verification_token: sha256("email-token"), verification_token_expires: new Date(Date.now() + 60_000) };
  });
  it("lets only one racing request replace the password and consume the token", async () => {
    const results = await Promise.all([verifyEmailWithPassword("email-token", "owner-hash"), verifyEmailWithPassword("email-token", "raced-hash")]);
    expect(results).toEqual([true, false]);
    expect(state.row).toMatchObject({ password_hash: "owner-hash", email_verified: true, verification_token: null, verification_token_expires: null });
    expect(state.queries[0].sql).toContain('"users"."email_verified" =');
    expect(state.queries[0].sql).toContain('"users"."verification_token_expires" >');
  });
  it.each(["expired", "replaced", "already-verified"])("refuses %s proof without changing the stored secret", async (mode) => {
    if (mode === "expired") state.row.verification_token_expires = new Date(0);
    if (mode === "replaced") state.row.verification_token = "replacement";
    if (mode === "already-verified") state.row.email_verified = true;
    expect(await verifyEmailWithPassword("email-token", "new-hash")).toBe(false);
    expect(state.row.password_hash).toBe("attacker-hash");
  });
  // F-07: den som har läst kolumnen ska inte kunna använda hashen som länk.
  // Råa token har inte skrivits sedan hashningen infördes och slutade gälla
  // efter 24 timmar; en kvarglömd länk ger «ogiltig», kunden begär en ny.
  it("compares only sha256 of the incoming value, never the stored column itself", async () => {
    const storedHash = state.row.verification_token;
    expect(await verifyEmailWithPassword(storedHash, "attacker-hash-2")).toBe(false);
    expect(await getUserByVerificationToken(storedHash)).toBeNull();
    for (const query of state.queries) {
      expect(query.params).not.toContain(storedHash);
      expect(query.sql.match(/"users"\."verification_token" =/g)).toHaveLength(1);
    }
    expect(state.row.password_hash).toBe("attacker-hash");
  });
  it("still finds the account from the real link token", async () => {
    await expect(getUserByVerificationToken("email-token")).resolves.toMatchObject({ id: "owner" });
  });
});
