import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

/**
 * SM-228 (G10): två samtidiga publiceringar av samma version debiterades båda,
 * eftersom varje anrop fick en egen deploy-rad och debiteringen nycklas på
 * raden. `createDeploymentRecord` skapar nu raden under ett lås per version och
 * nekar när en publicering av versionen redan pågår.
 *
 * Det här testet låser ordningen och frågan mot en attrapp (lås före läsning,
 * ingen rad när en publicering pågår). Att låset verkligen håller två samtidiga
 * transaktioner isär prövas mot riktig Postgres i
 * `scripts/db/deployment-publish-claim.postgres.test.ts`.
 */

const calls = vi.hoisted(() => ({
  order: [] as string[],
  executed: [] as SQL[],
  where: [] as SQL[],
  inserted: [] as Array<Record<string, unknown>>,
  inFlightRows: [] as Array<{ id: string }>,
}));

vi.mock("@/lib/db/client", () => {
  const tx = {
    execute: async (query: SQL) => {
      calls.order.push("lock");
      calls.executed.push(query);
      return { rows: [] };
    },
    select: () => ({
      from: () => ({
        where: (condition: SQL) => {
          calls.order.push("select");
          calls.where.push(condition);
          return {
            orderBy: () => ({
              limit: async () => calls.inFlightRows,
            }),
          };
        },
      }),
    }),
    insert: () => ({
      values: async (values: Record<string, unknown>) => {
        calls.order.push("insert");
        calls.inserted.push(values);
      },
    }),
  };
  return {
    db: {
      transaction: async <T>(run: (executor: typeof tx) => Promise<T>) => run(tx),
    },
  };
});

vi.mock("@/lib/tenant", () => ({
  getEngineChatByIdForRequest: vi.fn(),
  getChatByIdForRequest: vi.fn(),
}));

const { createDeploymentRecord, DEPLOYMENT_CLAIM_STALE_AFTER_SECONDS } = await import(
  "./deployment"
);
const { DeploymentInProgressError } = await import("@/lib/deploy/deployment-in-progress");

const dialect = new PgDialect();

describe("createDeploymentRecord: en publicering i taget per version (SM-228)", () => {
  beforeEach(() => {
    calls.order.length = 0;
    calls.executed.length = 0;
    calls.where.length = 0;
    calls.inserted.length = 0;
    calls.inFlightRows = [];
  });

  it("refuses a second publish of a version that is already being published, before any row exists", async () => {
    calls.inFlightRows = [{ id: "dep_first" }];

    const claim = createDeploymentRecord({ chatId: "chat_1", versionId: "ver_1" });

    await expect(claim).rejects.toBeInstanceOf(DeploymentInProgressError);
    await expect(claim).rejects.toMatchObject({ deploymentId: "dep_first" });
    // Före rättningen skapades en andra rad här, och debiteringen nycklades på den.
    expect(calls.inserted).toEqual([]);
  });

  it("creates the pending row when no publish of the version is in flight, after the lock and the read", async () => {
    const id = await createDeploymentRecord({ chatId: "chat_1", versionId: "ver_1" });

    expect(id).toEqual(expect.any(String));
    expect(calls.order).toEqual(["lock", "select", "insert"]);
    expect(calls.inserted).toEqual([
      expect.objectContaining({ id, chatId: "chat_1", versionId: "ver_1", status: "pending", vercelDeploymentId: null }),
    ]);
  });

  it("locks on the version, so two tabs and an own API client share one lock", async () => {
    await createDeploymentRecord({ chatId: "chat_1", versionId: "ver_1" });

    const lock = dialect.sqlToQuery(calls.executed[0]!);
    expect(lock.sql).toBe("select pg_advisory_xact_lock(hashtextextended($1, 0))");
    expect(lock.params).toEqual(["deploy-publish:ver_1"]);
  });

  it("counts only an open, undelivered and fresh row of the same version as in flight", async () => {
    await createDeploymentRecord({ chatId: "chat_1", versionId: "ver_1" });

    const where = dialect.sqlToQuery(calls.where[0]!);
    expect(where.sql).toContain('"deployments"."version_id" = $1');
    expect(where.sql).toContain('"deployments"."status" = $2');
    expect(where.sql).toContain('"deployments"."vercel_deployment_id" is null');
    expect(where.sql).toContain('"deployments"."created_at" > now() - make_interval(secs => $3)');
    expect(where.params).toEqual(["ver_1", "pending", DEPLOYMENT_CLAIM_STALE_AFTER_SECONDS]);
  });

  it("treats a row as stale only after every route in the project could have stopped", () => {
    // Publiceringsrutten sätter ingen egen `maxDuration` (plattformens gräns
    // gäller, och en egen skulle räknas här). Fönstret ska vara längre än den
    // längsta som någon rutt begär, annars kan en levande publicering räknas
    // som död och en andra debiteras.
    const durations: number[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name === "route.ts") {
          const match = /export const maxDuration = (\d[\d_]*)/u.exec(readFileSync(path, "utf8"));
          if (match) durations.push(Number(match[1]!.replace(/_/gu, "")));
        }
      }
    };
    walk(join(process.cwd(), "src", "app"));

    expect(durations.length).toBeGreaterThan(0);
    expect(DEPLOYMENT_CLAIM_STALE_AFTER_SECONDS).toBeGreaterThan(Math.max(...durations));
  });
});
