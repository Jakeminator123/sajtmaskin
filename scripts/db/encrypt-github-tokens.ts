/**
 * F-06, valfritt engångsskript: krypterar GitHub-token som skrevs i klartext
 * innan `updateUserGitHub` började kryptera. Appen läser klartextrader och
 * krypterar dem vid nästa koppling, så skriptet behövs inte för att något ska
 * fungera; det tar bara bort klartexten tidigare.
 *
 * Torrkörning är förval och skriver inget. `--apply` skriver, och varje rad
 * skrivs bara om den fortfarande har samma klartextvärde. Kör med samma
 * ENV_VAR_ENCRYPTION_KEY som miljön som läser databasen: en rad krypterad med
 * en annan nyckel räknas som ej kopplad, och kunden får koppla om GitHub.
 *
 *   npx tsx scripts/db/encrypt-github-tokens.ts
 *   npx tsx scripts/db/encrypt-github-tokens.ts --apply
 */
import { config } from "dotenv";
import { and, eq, isNotNull, notLike } from "drizzle-orm";
import { assertSafeWriteTarget } from "./db-target-guard.mjs";

const apply = process.argv.includes("--apply");
config({ path: ".env.local" });

async function main(): Promise<void> {
  const [{ db }, { users }, cipher] = await Promise.all([
    import("@/lib/db/client"),
    import("@/lib/db/schema"),
    import("@/lib/crypto/env-var-cipher"),
  ]);
  if (!cipher.hasEnvVarEncryptionKey()) {
    throw new Error("ENV_VAR_ENCRYPTION_KEY saknas; inget krypteras.");
  }
  if (apply) assertSafeWriteTarget({ commandName: "db:encrypt-github-tokens" });

  const rows = await db
    .select({ id: users.id, token: users.github_token })
    .from(users)
    .where(and(isNotNull(users.github_token), notLike(users.github_token, "enc:%")));

  let written = 0;
  if (apply) {
    for (const row of rows) {
      if (!row.token) continue;
      const updated = await db
        .update(users)
        .set({ github_token: cipher.encryptValue(row.token), updated_at: new Date() })
        .where(and(eq(users.id, row.id), eq(users.github_token, row.token)))
        .returning({ id: users.id });
      written += updated.length;
    }
  }

  // Bara antal: aldrig token eller användar-id i utdata.
  console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", plaintextRows: rows.length, written }));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
