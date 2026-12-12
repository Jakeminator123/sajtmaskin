// @vitest-environment node
/**
 * Postgres-backad test för den schemalagda återupptagningen (F23): bara ett
 * befintligt väntande jobb väljs, två samtidiga körningar tar inte samma
 * version, och försökstaket håller över flera körningar. Partiellt unikt index,
 * `FOR UPDATE` och resume-kvittot kan inte emuleras rättvist av en mock.
 *
 * Säkerhet: testet SKRIVER rader och vägrar allt utom en dev-target
 * (`check-db-env-target.mjs`). Fotavtrycket är EN `app_projects`-rad; chatt,
 * version, jobb och kvitton hänger i ON DELETE CASCADE. Versionen är en
 * importerad gästversion, så ingen betalrad eller användare behövs.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { config as loadEnvFile } from "dotenv";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  checkDbEnvTarget,
  loadDbTargets,
  resolveConfiguredDbUrl,
} from "./check-db-env-target.mjs";
import { resolveSslConfig } from "./db-ssl.mjs";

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
    `[postchecks-schedule.postgres] ingen användbar dev-databas: ${target.reason}. ` +
    "Kör med en dev-POSTGRES_URL eller CI:s tillfälliga Postgres.";
  if (requireDb) {
    throw new Error(`${message} REQUIRE_POSTGRES_TESTS=1 är satt, så ett hopp räknas som fel.`);
  }
  console.warn(`${message} SKIPPAS.`);
}

describe.skipIf(!target.url)("schemalagd återupptagning mot riktig Postgres (F23)", () => {
  const projectId = `proj_schedtest_${randomUUID()}`;
  const deadline = () => Date.now() + 60_000;

  let pool: Pool;
  let repo: typeof import("@/lib/db/chat-repository-pg");
  let budget: typeof import("@/lib/db/services/server-repair-budget");

  beforeAll(async () => {
    pool = new Pool({ connectionString: target.url!, ssl: resolveSslConfig(target.url!), max: 4 });
    repo = await import("@/lib/db/chat-repository-pg");
    budget = await import("@/lib/db/services/server-repair-budget");

    await pool.query("insert into app_projects (id, session_id, name) values ($1, $2, 'schematest')",
      [projectId, `sess_schedtest_${randomUUID()}`]);
  }, 60_000);

  afterAll(async () => {
    if (!pool) return;
    await pool.query("delete from app_projects where id = $1", [projectId]).catch(() => null);
    await pool.end().catch(() => null);
  }, 60_000);

  /** Each test owns one chat with one existing, interrupted import postcheck: draft, pending, design, past the 90 s floor. */
  async function seedVersion() {
    const chatId = `chat_schedtest_${randomUUID()}`;
    const versionId = `ver_schedtest_${randomUUID()}`;
    await pool.query("insert into engine_chats (id, project_id) values ($1, $2)", [chatId, projectId]);
    const inserted = await pool.query<{ files_revision: string }>(
      `insert into engine_versions (id, chat_id, version_number, files_json, edit_kind, created_at)
       values ($1, $2, 1, $3, 'imported_repo', now() - interval '10 minutes') returning files_revision`,
      [versionId, chatId, '[{"path":"app/page.tsx","content":"x"}]'],
    );
    const filesRevision = inserted.rows[0].files_revision;
    return { versionId, scope: { chatId, versionId },
      resumeTarget: (runId: string) => ({ chatId, versionId, filesRevision, runId }) };
  }

  it("väljer den befintliga väntande versionen", async () => {
    const { scope } = await seedVersion();
    expect(await repo.listServerPostcheckCandidates(2, deadline(), scope)).toEqual([scope]);
  });

  it("två samtidiga körningar: en tar jobbet, den andra varken väljer eller reserverar det", async () => {
    const { versionId, scope, resumeTarget } = await seedVersion();
    const [a, b] = await Promise.all([
      repo.acquireVersionLease(versionId, "server_verify"),
      repo.acquireVersionLease(versionId, "server_verify"),
    ]);
    const winners = [a, b].filter((lease): lease is { runId: string } => lease != null);
    expect(winners).toHaveLength(1);
    const holder = winners[0].runId;
    try {
      // The other run's selection skips a version under a live lease.
      expect(await repo.listServerPostcheckCandidates(2, deadline(), scope)).toEqual([]);
      // Even with a stale selection it cannot reserve an attempt without the lease.
      expect(await budget.reserveServerResumeAttempt(resumeTarget(`other_${randomUUID()}`)))
        .toMatchObject({ status: "lease_unavailable" });
      expect(await budget.reserveServerResumeAttempt(resumeTarget(holder)))
        .toMatchObject({ status: "resume_reserved", attemptId: 1 });
      expect(await budget.settleServerResumeAttempt(resumeTarget(holder), 1, "retryable_failure", 1))
        .toMatchObject({ status: "resume_settled" });
    } finally {
      await repo.releaseVersionLease(versionId, holder);
    }
  });

  it("försökstaket: efter tre förbrukade försök väljs och reserveras versionen inte igen", async () => {
    const { versionId, scope, resumeTarget } = await seedVersion();
    for (const attemptId of [1, 2, 3]) {
      await new Promise(resolve => setTimeout(resolve, 5));
      expect(await repo.listServerPostcheckCandidates(2, deadline(), scope)).toEqual([scope]);
      const lease = await repo.acquireVersionLease(versionId, "server_verify");
      expect(lease?.runId).toBeTruthy();
      try {
        expect(await budget.reserveServerResumeAttempt(resumeTarget(lease!.runId)))
          .toMatchObject({ status: "resume_reserved", attemptId });
        expect(await budget.settleServerResumeAttempt(resumeTarget(lease!.runId), attemptId, "retryable_failure", 1))
          .toMatchObject({ status: "resume_settled" });
      } finally {
        await repo.releaseVersionLease(versionId, lease!.runId);
      }
    }
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(await repo.listServerPostcheckCandidates(2, deadline(), scope)).toEqual([]);
    const lease = await repo.acquireVersionLease(versionId, "server_verify");
    try {
      expect(await budget.reserveServerResumeAttempt(resumeTarget(lease!.runId))).toMatchObject({
        status: "terminal", snapshot: { terminal: "attempts_exhausted", attemptsUsed: 3 },
      });
    } finally {
      await repo.releaseVersionLease(versionId, lease!.runId);
    }
  });

  it("schemalagda omstarter i starting: efter sex väljs och reserveras versionen inte av schemat, men byggaren kan", async () => {
    const { versionId, scope, resumeTarget } = await seedVersion();
    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset);
    const waits = [15, 30, 60, 120, 240].map(minutes => minutes * 60_000);
    try {
      for (let attemptId = 1; attemptId <= 6; attemptId++) {
        expect(await repo.listServerPostcheckCandidates(2, deadline(), scope, { scheduled: true })).toEqual([scope]);
        const lease = await repo.acquireVersionLease(versionId, "server_verify");
        try {
          expect(await budget.reserveServerResumeAttempt(resumeTarget(lease!.runId), { scheduled: true }))
            .toMatchObject({ status: "resume_reserved", attemptId });
          // The preview was prepared and started, then stayed in `starting`: a refunded hold.
          expect(await budget.settleServerResumeAttempt(resumeTarget(lease!.runId), attemptId, "starting")).toMatchObject({
            status: "resume_settled", snapshot: { attemptsUsed: 0, scheduledRestarts: attemptId } });
        } finally {
          await repo.releaseVersionLease(versionId, lease!.runId);
        }
        if (attemptId < 6) {
          offset += 60_000;
          expect(await repo.listServerPostcheckCandidates(2, deadline(), scope, { scheduled: true })).toEqual([]);
          offset += waits[attemptId - 1];
        }
      }
      offset += 24 * 60 * 60_000;
      expect(await repo.listServerPostcheckCandidates(2, deadline(), scope, { scheduled: true })).toEqual([]);
      // The customer's open builder tab still selects it (scoped, unscheduled). Selection
      // skips any version under a live lease, so this runs before the lease below.
      expect(await repo.listServerPostcheckCandidates(1, deadline(), scope)).toEqual([scope]);
      const lease = await repo.acquireVersionLease(versionId, "server_verify");
      try {
        expect(await budget.reserveServerResumeAttempt(resumeTarget(lease!.runId), { scheduled: true })).toMatchObject({
          status: "scheduled_restarts_exhausted", snapshot: { scheduledRestarts: 6, scheduledRestartGate: "exhausted" } });
        // ...and its unscheduled reservation is not stopped by the scheduled cap.
        expect(await budget.reserveServerResumeAttempt(resumeTarget(lease!.runId)))
          .toMatchObject({ status: "resume_reserved", attemptId: 7 });
      } finally {
        await repo.releaseVersionLease(versionId, lease!.runId);
      }
    } finally {
      clock.mockRestore();
    }
  });
});
