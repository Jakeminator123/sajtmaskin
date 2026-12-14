// @vitest-environment node
/**
 * Postgres-backat kontrakt för en publicering i taget per version (SM-228, G10).
 *
 * Publiceringens debitering nycklas på deploy-raden (`deploy:<id>`). Före
 * rättningen fick varje anrop en egen rad, så två samtidiga publiceringar av
 * samma version debiterades båda. `createDeploymentRecord` skapar nu raden under
 * ett rådgivande lås per version och nekar när en publicering av versionen
 * pågår. Testet kör repots egna `createDeploymentRecord`, `updateDeploymentStatus`
 * och `createTransaction` mot en riktig databas, så transaktionerna, låset och
 * det unika ledgerindexet är äkta.
 *
 * Säkerhet: testet SKRIVER fixturrader och vägrar allt utom en dev-target via
 * `check-db-env-target.mjs`. Fotavtryck: ett konto, deploy-rader och
 * ledgerrader med ett unikt körprefix, raderade i `afterAll`.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { config as loadEnvFile } from "dotenv";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import * as schema from "../../src/lib/db/schema";
import {
  checkDbEnvTarget,
  loadDbTargets,
  resolveConfiguredDbUrl,
} from "./check-db-env-target.mjs";
import { resolveSslConfig } from "./db-ssl.mjs";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db/client", () => ({
  get db() {
    return state.db;
  },
  dbConfigured: true,
}));

if (existsSync(".env.local")) loadEnvFile({ path: ".env.local", override: false, quiet: true });

function resolveDevDbUrl(): { url: string | null; reason: string } {
  const resolved = resolveConfiguredDbUrl(process.env);
  if (!resolved) return { url: null, reason: "ingen databas-URL i env" };
  const verdict = checkDbEnvTarget({
    expect: "dev",
    urlValue: resolved.value,
    targets: loadDbTargets(),
  });
  return verdict.ok
    ? { url: resolved.value, reason: verdict.message }
    : { url: null, reason: verdict.message };
}

const target = resolveDevDbUrl();
const requireDb = process.env.REQUIRE_POSTGRES_TESTS?.trim() === "1";

if (!target.url) {
  const message =
    `[deployment-publish-claim.postgres] ingen användbar dev-databas: ${target.reason}. ` +
    "Kör med en dev-POSTGRES_URL (t.ex. ur .env.local) eller CI:s tillfälliga Postgres.";
  if (requireDb) {
    throw new Error(
      `${message} REQUIRE_POSTGRES_TESTS=1 är satt, så ett hopp räknas som fel ` +
        "(annars hade grinden blivit grön utan att spärren körts mot en databas).",
    );
  }
  console.warn(`${message} SKIPPAS.`);
}

const DEPLOY_COST = 30;
const DEBIT_TYPE = "deploy_production";

describe.skipIf(!target.url)("en publicering i taget per version mot riktig Postgres (SM-228)", () => {
  const run = randomUUID().replace(/-/gu, "").slice(0, 12);
  const id = (name: string) => `pubclaim_${run}_${name}`;
  const userId = id("user");
  const chatId = id("chat");
  const versionIds: string[] = [];
  const startBalance = 1_000;
  let pool: Pool;
  let deployment: typeof import("../../src/lib/deployment");
  let ledger: typeof import("../../src/lib/db/services/transactions");
  let inProgress: typeof import("../../src/lib/deploy/deployment-in-progress");

  function version(name: string): string {
    const versionId = id(`ver_${name}`);
    versionIds.push(versionId);
    return versionId;
  }

  /** Som publiceringsrutten: raden först, sedan debiteringen nycklad på raden. */
  async function publishAttempt(versionId: string): Promise<string> {
    const deploymentId = await deployment.createDeploymentRecord({ chatId, versionId });
    await ledger.createTransaction(userId, DEBIT_TYPE, -DEPLOY_COST, "Publicering", undefined, undefined, {
      rejectIfNegative: true,
      idempotencyKey: `deploy:${deploymentId}`,
    });
    return deploymentId;
  }

  /** Som `refundDeployCredits`: samma nyckel, typen `_refund`. */
  async function refund(deploymentId: string) {
    await ledger.createTransaction(userId, `${DEBIT_TYPE}_refund`, DEPLOY_COST, "Återbetalning", undefined, undefined, {
      idempotencyKey: `deploy:${deploymentId}`,
    });
  }

  async function rowsFor(versionId: string) {
    const { rows } = await pool.query<{ id: string; status: string }>(
      "select id, status from deployments where version_id = $1 order by created_at",
      [versionId],
    );
    return rows;
  }

  async function balance(): Promise<number> {
    const { rows } = await pool.query<{ diamonds: number }>("select diamonds from users where id = $1", [userId]);
    return rows[0]!.diamonds;
  }

  async function ledgerRows(type: string): Promise<number> {
    const { rows } = await pool.query<{ n: number }>(
      "select count(*)::int as n from transactions where user_id = $1 and type = $2",
      [userId, type],
    );
    return rows[0]!.n;
  }

  async function resetBalance() {
    await pool.query("delete from transactions where user_id = $1", [userId]);
    await pool.query("update users set diamonds = $2 where id = $1", [userId, startBalance]);
  }

  beforeAll(async () => {
    // Plats för tre transaktioner som väntar på låset och för debiteringarna.
    pool = new Pool({ connectionString: target.url!, ssl: resolveSslConfig(target.url!), max: 8 });
    state.db = drizzle(pool, { schema });
    await pool.query(
      `insert into users (id, email, name, provider, diamonds, email_verified)
       values ($1, $2, 'Publiceringsspärr', 'email', $3, true)`,
      [userId, `deployment-publish-claim-${run}@example.invalid`, startBalance],
    );
    deployment = await import("../../src/lib/deployment");
    ledger = await import("../../src/lib/db/services/transactions");
    inProgress = await import("../../src/lib/deploy/deployment-in-progress");
  }, 60_000);

  afterAll(async () => {
    if (!pool) return;
    await pool.query("delete from deployments where version_id = any($1::text[])", [versionIds]).catch(() => null);
    await pool.query("delete from transactions where user_id = $1", [userId]).catch(() => null);
    await pool.query("delete from users where id = $1", [userId]).catch(() => null);
    await pool.end().catch(() => null);
  }, 60_000);

  it("tre samtidiga publiceringar av samma version: en rad och en debitering", async () => {
    await resetBalance();
    const versionId = version("race");

    const results = await Promise.allSettled([
      publishAttempt(versionId),
      publishAttempt(versionId),
      publishAttempt(versionId),
    ]);

    const claimed = results.filter((result) => result.status === "fulfilled");
    const refused = results.filter((result) => result.status === "rejected");
    expect(claimed).toHaveLength(1);
    expect(refused).toHaveLength(2);
    const winner = (claimed[0] as PromiseFulfilledResult<string>).value;
    for (const result of refused) {
      const reason = (result as PromiseRejectedResult).reason;
      expect(reason).toBeInstanceOf(inProgress.DeploymentInProgressError);
      expect(reason.deploymentId).toBe(winner);
    }
    // Före rättningen: tre rader, tre debiteringar och 90 credits.
    expect(await rowsFor(versionId)).toEqual([{ id: winner, status: "pending" }]);
    expect(await ledgerRows(DEBIT_TYPE)).toBe(1);
    expect(await balance()).toBe(startBalance - DEPLOY_COST);
  });

  it("samma försök om igen debiteras inte en gång till (nyckeln på raden)", async () => {
    await resetBalance();
    const versionId = version("restart");
    const deploymentId = await publishAttempt(versionId);

    await ledger.createTransaction(userId, DEBIT_TYPE, -DEPLOY_COST, "Publicering", undefined, undefined, {
      rejectIfNegative: true,
      idempotencyKey: `deploy:${deploymentId}`,
    });

    expect(await ledgerRows(DEBIT_TYPE)).toBe(1);
    expect(await balance()).toBe(startBalance - DEPLOY_COST);
    // Ett nytt anrop medan försöket pågår nekas, utan rad och utan debitering.
    await expect(publishAttempt(versionId)).rejects.toBeInstanceOf(inProgress.DeploymentInProgressError);
    expect(await rowsFor(versionId)).toHaveLength(1);
    expect(await balance()).toBe(startBalance - DEPLOY_COST);
  });

  it("ett misslyckat försök spärrar inte nästa, och kunden betalar netto en gång (G10)", async () => {
    await resetBalance();
    const versionId = version("failed");
    const failed = await publishAttempt(versionId);
    // Publiceringsruttens felväg: återbetala (två gånger, som ett nytt försök
    // efter ett tillfälligt fel) och stäng raden.
    await refund(failed);
    await refund(failed);
    await deployment.updateDeploymentStatus(failed, "error");

    const next = await publishAttempt(versionId);

    expect(next).not.toBe(failed);
    expect(await ledgerRows(DEBIT_TYPE)).toBe(2);
    expect(await ledgerRows(`${DEBIT_TYPE}_refund`)).toBe(1);
    expect(await balance()).toBe(startBalance - DEPLOY_COST);
  });

  it("en levererad publicering spärrar inte en ny publicering av samma version", async () => {
    const versionId = version("delivered");
    const first = await deployment.createDeploymentRecord({ chatId, versionId });
    await expect(deployment.createDeploymentRecord({ chatId, versionId })).rejects.toBeInstanceOf(
      inProgress.DeploymentInProgressError,
    );

    await deployment.updateDeploymentStatus(first, "building", { vercelDeploymentId: id("dpl_first") });
    const second = await deployment.createDeploymentRecord({ chatId, versionId });

    // Vercels okända `readyState` blir `pending`, men med Vercels id: levererad.
    await deployment.updateDeploymentStatus(second, "pending", { vercelDeploymentId: id("dpl_second") });
    const third = await deployment.createDeploymentRecord({ chatId, versionId });

    expect(new Set([first, second, third]).size).toBe(3);
  });

  it("en rad vars funktion dog spärrar bara inom fönstret", async () => {
    const window = deployment.DEPLOYMENT_CLAIM_STALE_AFTER_SECONDS;
    const insertPending = async (versionId: string, rowId: string, ageSeconds: number) => {
      await pool.query(
        `insert into deployments (id, chat_id, version_id, status, created_at, updated_at)
         values ($1, $2, $3, 'pending', now() - make_interval(secs => $4), now() - make_interval(secs => $4))`,
        [rowId, chatId, versionId, ageSeconds],
      );
    };

    const fresh = version("fresh_orphan");
    await insertPending(fresh, id("dep_fresh_orphan"), window - 60);
    await expect(deployment.createDeploymentRecord({ chatId, versionId: fresh })).rejects.toMatchObject({
      deploymentId: id("dep_fresh_orphan"),
    });

    const stale = version("stale_orphan");
    await insertPending(stale, id("dep_stale_orphan"), window + 5);
    await expect(deployment.createDeploymentRecord({ chatId, versionId: stale })).resolves.toEqual(expect.any(String));
  });

  it("en pågående publicering av en version spärrar inte en annan version", async () => {
    const busy = version("busy");
    const other = version("other");
    await deployment.createDeploymentRecord({ chatId, versionId: busy });

    await expect(deployment.createDeploymentRecord({ chatId, versionId: other })).resolves.toEqual(expect.any(String));
  });
});
