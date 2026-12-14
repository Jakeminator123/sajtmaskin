import { createHash } from "node:crypto";
import { and, eq, exists, ne, notExists, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod/v4";
import { isLockTimeoutError } from "@/lib/db/chat-repository/internal";
import { db, dbConfigured } from "@/lib/db/client";
import { appProjects, promptHandoffs } from "@/lib/db/schema";
import {
  capacityNeedsAcknowledgement,
  capacityRejects,
  evaluatePreparationCapacity,
} from "@/lib/builder/preparation/capacity";
import { preparationDigest } from "@/lib/builder/preparation/digest";
import type { SketchDossierLookup, SketchDossierResolver } from "@/lib/builder/preparation/sketch-build-plan";
import {
  confirmedPreparationPayloadSchema,
  preparationBasisSchema,
  preparationDraftPayloadSchema,
} from "@/lib/builder/preparation/schema";
import type {
  CapacityReport,
  CapacityTransport,
  ConfirmedPreparationPayload,
  FrozenPreparation,
  FrozenSourcesV1,
  PreparationAuthor,
  PreparationBasisV1,
  PreparationConfirmation,
  PreparationDraftPayload,
  PreparationFacts,
} from "@/lib/builder/preparation/types";
import { readBusinessFactsForProject } from "@/lib/projects/business-facts-loader";
import { BUILD_REQUEST_DEAD_AFTER_SECONDS, BUILD_REQUEST_PREFIX, BUILD_REQUEST_SOURCE } from "./build-request";

/**
 * The build basis as two row types in `prompt_handoffs`, no migration: one
 * mutable draft per project and one immutable row per confirmation. Every
 * read and write of them goes by primary key, scoped to the signed-in
 * account, the project and the row type, and the project must still be the
 * account's own; a new row takes its owner from the project row.
 * `consumed_at` is never used, and the public handoff API refuses both id
 * prefixes (`isPrivatePromptHandoffId` in `projects.ts`). Nothing here
 * creates a chat or a message.
 */
export const PREPARATION_DRAFT_PREFIX = "prep_draft:";
export const PREPARATION_PREFIX = "prep:";
export const PREPARATION_DRAFT_SOURCE = "build-preparation-draft";
export const PREPARATION_SOURCE = "build-preparation";

/** L2 starts a prepared build through `InitBuildChoices` (PR C), so its limits decide the confirmation. */
export const PREPARATION_START_TRANSPORT: CapacityTransport = "init-choices";

/** The account from the session and a project already proven to be its own. */
export type PreparationOwner = { userId: string; projectId: string };

/**
 * The service guard without `./shared`, like `unbilled-order-block.ts`:
 * `./shared` reads the app config at import, and this module sits under the
 * build start's admission (PR C).
 */
function assertDbConfigured(): void {
  if (!dbConfigured) throw new Error("Database not configured.");
}

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export const preparationDraftId = (projectId: string) => PREPARATION_DRAFT_PREFIX + sha256([projectId]);

/**
 * One immutable row per confirmed revision and facts snapshot. The facts are
 * part of the id so that a customer whose facts changed after confirming can
 * confirm the same revision again, without touching the earlier row.
 */
export const preparationConfirmationId = (projectId: string, revision: number, confirmationDigest: string) =>
  PREPARATION_PREFIX + sha256([projectId, revision, confirmationDigest]);

/** The build receipt's id for a client order key: the formula of `identifyBuildRequest` (pinned in the tests). */
const buildReceiptId = (owner: PreparationOwner, key: string) =>
  BUILD_REQUEST_PREFIX + sha256([owner.userId, owner.projectId, key]);

function rowCondition(owner: PreparationOwner, id: string, source: string): SQL {
  return and(
    eq(promptHandoffs.id, id),
    eq(promptHandoffs.user_id, owner.userId),
    eq(promptHandoffs.project_id, owner.projectId),
    eq(promptHandoffs.source, source),
  )!;
}

const ownedProject = (owner: PreparationOwner) =>
  and(eq(appProjects.id, owner.projectId), eq(appProjects.user_id, owner.userId));

/** The project is still the account's own when the statement runs. */
function projectStillOwned(owner: PreparationOwner): SQL {
  return exists(db.select({ one: sql`1` }).from(appProjects).where(ownedProject(owner)));
}

/**
 * Writes a new row only while the project is the account's own, with the
 * owner columns taken from the project row itself. The statement holds that
 * row `FOR SHARE`: an account move (the campaign takeover updates the project
 * first, then its handoff rows) either commits first, and nothing is written,
 * or waits for this insert and then moves the new row with the others. An
 * existing id writes nothing. Returns whether a row was written.
 */
async function insertWhileOwned(
  owner: PreparationOwner,
  row: { id: string; prompt: string; source: string; payload: unknown },
): Promise<boolean> {
  const inserted = await db
    .insert(promptHandoffs)
    .select(
      db
        // Every column in the table's order: drizzle checks the keys, Postgres the types.
        .select({
          id: sql<string>`${row.id}::text`.as("id"),
          prompt: sql<string>`${row.prompt}::text`.as("prompt"),
          source: sql<string>`${row.source}::text`.as("source"),
          project_id: appProjects.id,
          user_id: appProjects.user_id,
          session_id: sql<null>`null::text`.as("session_id"),
          payload: sql<Record<string, unknown>>`${JSON.stringify(row.payload)}::jsonb`.as("payload"),
          consumed_at: sql<null>`null::timestamptz`.as("consumed_at"),
          created_at: sql<Date>`now()`.as("created_at"),
        })
        .from(appProjects)
        .where(ownedProject(owner))
        .for("share"),
    )
    .onConflictDoNothing({ target: promptHandoffs.id })
    .returning({ id: promptHandoffs.id });
  return inserted.length > 0;
}

/**
 * Another order that builds, or built, from this confirmation. A live order is
 * a build receipt of the account and project whose
 * `payload->'preparation'->>'id'` names the confirmation (`acceptBuildRequest`
 * writes it) and that did not fail. A stopped order still locks while its build
 * can run (pending, not settled, younger than `BUILD_REQUEST_DEAD_AFTER_SECONDS`):
 * Avbryt frees the account at once, but the stopped build saves what it has and
 * is charged. It also locks once it saved a version (`versionId`). It frees the
 * confirmation when it ended without one (failed, settled or completed without
 * a version) or outlived its build. A tombstone (a stop before admission) is
 * failed and names nothing. The age is the receipt alias's own `created_at`,
 * never `receiptOutlivedItsBuild()`, which names the outer table. The
 * caller's own order is not another one: its receipt replays. Scoped by the
 * receipt's columns, not by an id computed from a holder, so an account move
 * takes the lock along. Without a key (a confirmation, not a start) every
 * live order counts.
 */
function otherLiveOrder(owner: PreparationOwner, confirmationId: string, key: string | null) {
  const receipt = alias(promptHandoffs, "receipt");
  const where = and(
    eq(receipt.source, BUILD_REQUEST_SOURCE),
    eq(receipt.user_id, owner.userId),
    eq(receipt.project_id, owner.projectId),
    sql`${receipt.payload}->'preparation'->>'id' = ${confirmationId}`,
    key === null ? undefined : ne(receipt.id, buildReceiptId(owner, key)),
    sql`coalesce(${receipt.payload}->>'failed', '') <> 'true'`,
    sql`(coalesce(${receipt.payload}->>'stopRequested', '') <> 'true' or ${receipt.payload}->>'versionId' is not null or (${receipt.payload}->>'pending' = 'true' and coalesce(${receipt.payload}->>'settled', '') <> 'true' and ${receipt.created_at} > now() - ${BUILD_REQUEST_DEAD_AFTER_SECONDS} * interval '1 second'))`,
  )!;
  return { receipt, where };
}

function noOtherLiveOrder(owner: PreparationOwner, confirmationId: string, key: string | null): SQL {
  const { receipt, where } = otherLiveOrder(owner, confirmationId, key);
  return notExists(db.select({ one: sql`1` }).from(receipt).where(where));
}

/**
 * The check after admission (PR C). The claim and `acceptBuildRequest` are two
 * statements, so two keys can both pass the claim before either receipt
 * exists. Each order, once its own receipt is written, looks for another live
 * order on the confirmation; the start that finds one marks its own receipt
 * failed and builds nothing. Of two such orders at most one finds none: each
 * looks only after its own receipt is committed. Returns the other order's
 * client key, `null` when its receipt has none.
 */
export async function findOtherLivePreparationOrder(
  owner: PreparationOwner,
  confirmationId: string,
  buildRequestKey: string,
): Promise<{ requestKey: string | null } | null> {
  assertDbConfigured();
  const { receipt, where } = otherLiveOrder(owner, confirmationId, buildRequestKey);
  const [row] = await db.select({ payload: receipt.payload }).from(receipt).where(where).limit(1);
  if (!row) return null;
  const requestKey = (row.payload as Record<string, unknown> | null)?.requestKey;
  return { requestKey: typeof requestKey === "string" ? requestKey : null };
}

/**
 * The second check after admission (R1, G7): the draft still points at the
 * confirmation the start took. Between the claim and the receipt no order is
 * live, so a confirmation of the same revision under a new id (changed facts
 * or sources) may move the pointer; the new confirmation would then carry no
 * lock and could be built a second time. Once the receipt is written, this
 * conditional UPDATE holds the pointer: it writes the start's key on the
 * claim only while `confirmed.id` is the one taken. On the draft row it is
 * ordered with the confirmation's pointer UPDATE: a move committed first makes
 * it match nothing, and the start fails its own receipt (no charge, no build).
 * A confirmation that moves the pointer away from the same revision first
 * locks this row and only then looks for live orders (`movePointerUnderLock`,
 * N4): so its look either sees this order's receipt, or this statement waits
 * for its commit and then finds the pointer moved. True while held.
 */
export async function holdPreparationAfterAdmission(
  owner: PreparationOwner,
  confirmationId: string,
  buildRequestKey: string,
): Promise<boolean> {
  assertDbConfigured();
  const held = await db
    .update(promptHandoffs)
    .set({ payload: sql`jsonb_set(${promptHandoffs.payload}, '{confirmed,startedBy}', to_jsonb(${buildRequestKey}::text))` })
    .where(and(
      rowCondition(owner, preparationDraftId(owner.projectId), PREPARATION_DRAFT_SOURCE),
      projectStillOwned(owner),
      sql`${promptHandoffs.payload}->'confirmed'->>'id' = ${confirmationId}`,
    ))
    .returning({ id: promptHandoffs.id });
  return held.length > 0;
}

/** Whether any order (any key) builds, or built, from this confirmation: the lock `otherLiveOrder` describes. */
async function liveOrderOn(owner: PreparationOwner, confirmationId: string): Promise<boolean> {
  const { receipt, where } = otherLiveOrder(owner, confirmationId, null);
  const [row] = await db.select({ payload: receipt.payload }).from(receipt).where(where).limit(1);
  return Boolean(row);
}

function parseStored<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(`Stored build preparation ${what} is unreadable.`);
  return parsed.data;
}

async function readOwnedPayload(owner: PreparationOwner, id: string, source: string): Promise<unknown> {
  const [row] = await db
    .select({ payload: promptHandoffs.payload })
    .from(promptHandoffs)
    .innerJoin(appProjects, eq(appProjects.id, promptHandoffs.project_id))
    .where(and(rowCondition(owner, id, source), eq(appProjects.user_id, owner.userId)))
    .limit(1);
  return row ? row.payload : undefined;
}

export async function readPreparationDraft(owner: PreparationOwner): Promise<PreparationDraftPayload | null> {
  assertDbConfigured();
  const payload = await readOwnedPayload(owner, preparationDraftId(owner.projectId), PREPARATION_DRAFT_SOURCE);
  return payload === undefined ? null : parseStored(preparationDraftPayloadSchema, payload, "draft");
}

async function readConfirmation(owner: PreparationOwner, id: string): Promise<ConfirmedPreparationPayload | null> {
  const payload = await readOwnedPayload(owner, id, PREPARATION_SOURCE);
  return payload === undefined ? null : parseStored(confirmedPreparationPayloadSchema, payload, "confirmation");
}

/**
 * The project's confirmed facts, from `project_data.meta.business` only
 * (decision B9). A database error throws: an unreadable read must never be
 * frozen as «no facts». The register address is never read from here.
 */
export async function readPreparationFacts(owner: PreparationOwner): Promise<PreparationFacts> {
  const business = await readBusinessFactsForProject(owner.projectId);
  return { business, lastSetAt: business?.lastSetAt ?? null };
}

export type SavePreparationDraftResult =
  | { ok: true; revision: number; digest: string }
  | { ok: false; reason: "stale"; current: PreparationDraftPayload | null };

/**
 * Saves the next revision. `baseRevision` is the revision the writer last
 * saw (Alina's: when the question was asked); a save from any other
 * revision is stale and changes nothing. `null` creates the first draft,
 * the only save a prefill may make. The same `saveId` with the same basis,
 * resent after a lost answer, returns the revision it already wrote.
 */
export async function savePreparationDraft(
  owner: PreparationOwner,
  input: { baseRevision: number | null; saveId: string; by: PreparationAuthor; basis: PreparationBasisV1 },
): Promise<SavePreparationDraftResult> {
  assertDbConfigured();
  if (input.by === "prefill" && input.baseRevision !== null) {
    throw new Error("A prefill only creates the first draft.");
  }
  const basis = preparationBasisSchema.parse(input.basis);
  const digest = preparationDigest(basis);
  const id = preparationDraftId(owner.projectId);
  const fields = { v: 1 as const, digest, basis, lastSaveId: input.saveId, updatedBy: input.by, updatedAt: new Date().toISOString() };
  let revision: number | null = null;
  if (input.baseRevision === null) {
    const payload: PreparationDraftPayload = { ...fields, revision: 1, confirmed: null };
    if (await insertWhileOwned(owner, { id, prompt: basis.prompt, source: PREPARATION_DRAFT_SOURCE, payload })) {
      revision = 1;
    }
  } else {
    const next = input.baseRevision + 1;
    // `||` replaces the top-level keys it names and keeps `confirmed`: a
    // confirmation stays pointed at its immutable row until a new one.
    const updated = await db
      .update(promptHandoffs)
      .set({ prompt: basis.prompt,
        payload: sql`${promptHandoffs.payload} || ${JSON.stringify({ ...fields, revision: next })}::jsonb` })
      .where(and(
        rowCondition(owner, id, PREPARATION_DRAFT_SOURCE),
        projectStillOwned(owner),
        sql`(${promptHandoffs.payload}->>'revision')::int = ${input.baseRevision}`,
      ))
      .returning({ id: promptHandoffs.id });
    if (updated.length) revision = next;
  }
  if (revision !== null) return { ok: true, revision, digest };
  const current = await readPreparationDraft(owner);
  if (current && current.lastSaveId === input.saveId && current.digest === digest) {
    return { ok: true, revision: current.revision, digest };
  }
  return { ok: false, reason: "stale", current };
}

export type ConfirmPreparationResult =
  | { ok: true; id: string; revision: number; digest: string; capacity: CapacityReport }
  | { ok: false; reason: "stale"; current: PreparationDraftPayload | null }
  /** N1: no order text of the customer's own; the start would always refuse it (`preparedCreateRequest`). */
  | { ok: false; reason: "empty_prompt" }
  | { ok: false; reason: "capacity"; capacity: CapacityReport }
  | { ok: false; reason: "facts_unreadable" }
  | { ok: false; reason: "sources_unreadable"; items: string[] }
  /** The revision builds, or was built, from its confirmation `id` (G7): it is not confirmed again. */
  | { ok: false; reason: "already_started"; id: string; startedBy?: string }
  /**
   * R1 on #2262: the draft row stayed locked past `POINTER_MOVE_LOCK_TIMEOUT_MS`. Our
   * failure: the pointer did not move, the lock went with the rollback, nothing is charged.
   */
  | { ok: false; reason: "busy" };

/** How long the confirmation waits for the sketch's sources before it refuses (our failure, nothing frozen). */
export const PREPARATION_SOURCES_TIMEOUT_MS = 25_000;

/**
 * N4: the longest the pointer move's transaction may sit idle while it holds
 * the draft row. It only sends its next statement in that time, so this ends
 * a transaction whose client vanished without closing the connection, and the
 * lock with it.
 */
export const POINTER_MOVE_IDLE_TIMEOUT_MS = 5_000;

/**
 * R1 on #2262: the longest the pointer move waits for the draft row's lock
 * (local to its transaction, like the repository's other row locks). Past it
 * Postgres raises `lock_not_available` (55P03), the transaction rolls back
 * and the customer is asked to try again (`busy`).
 */
export const POINTER_MOVE_LOCK_TIMEOUT_MS = 5_000;

type PreparationTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * N4 (G7): moves the draft's pointer away from a confirmation of the same
 * revision only after locking the draft row, so that the move's look for live
 * orders (`noOtherLiveOrder` in `move`, a statement of its own) takes its
 * snapshot after the lock. A single UPDATE takes its snapshot before it
 * reaches the row: when an order's receipt commits in between, and its check
 * after admission (`holdPreparationAfterAdmission`, the same row) commits
 * before the UPDATE gets there, the UPDATE checks the row again but not the
 * receipts, and the pointer moves away from a live order. Under the lock the
 * check after admission either committed first (and its receipt before it,
 * which the look then sees) or waits for this commit and finds the pointer
 * moved, so its order fails its own receipt (no build, no charge).
 *
 * The lock lasts one transaction of database statements only, no other await:
 * a commit, a rollback (any throw) or a closed connection ends it, and the
 * idle timeout ends it when the client vanishes without closing. The wait for
 * it is bounded by the lock timeout; then this throws 55P03 after rolling back.
 */
async function movePointerUnderLock(
  owner: PreparationOwner,
  move: (tx: PreparationTransaction) => PromiseLike<{ id: string }[]>,
): Promise<{ id: string }[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('idle_in_transaction_session_timeout', ${String(POINTER_MOVE_IDLE_TIMEOUT_MS)}, true)`);
    await tx.execute(sql`select set_config('lock_timeout', ${String(POINTER_MOVE_LOCK_TIMEOUT_MS)}, true)`);
    await tx
      .select({ id: promptHandoffs.id })
      .from(promptHandoffs)
      .where(rowCondition(owner, preparationDraftId(owner.projectId), PREPARATION_DRAFT_SOURCE))
      .for("update");
    return move(tx);
  });
}

/**
 * The sketch's sources (L4 PR E), read before anything is written. `null`
 * without a sketch with library parts: then nothing is read and nothing
 * stored, so the confirmation is exactly what it was before. Loaded on use,
 * like the claim in the create route: the library modules read the server
 * env, and a basis without a sketch never needs them.
 */
async function readConfirmationSources(basis: PreparationBasisV1): Promise<
  { ok: true; sources: FrozenSourcesV1 | null } | { ok: false; items: string[] }
> {
  if (!basis.sketch?.parts.some((part) => part.source)) return { ok: true, sources: null };
  const { resolveSketchSources } = await import("@/lib/builder/preparation/sources.server");
  try {
    const result = await resolveSketchSources(basis.sketch, AbortSignal.timeout(PREPARATION_SOURCES_TIMEOUT_MS));
    return result.ok ? result : { ok: false, items: result.items };
  } catch (error) {
    console.warn("[build-preparation] Sources unreadable at confirmation", error);
    return { ok: false, items: [] };
  }
}

/**
 * The sketch build's plan for the capacity check (L4 PR F, S4), with the same
 * revision and dossier catalogue the start uses (`sketchDossierCatalogue`), so the
 * customer sees before confirming what the start will do and a plan that
 * refuses is refused here. `null` without a sketch: nothing is loaded and the
 * report is exactly what it was.
 */
async function confirmationSketchPlan(basis: PreparationBasisV1, revision: number) {
  if (!basis.sketch) return null;
  const { sketchPlanCapacity } = await import("@/lib/builder/preparation/sketch-build-plan");
  return sketchPlanCapacity(basis, revision, await sketchDossierCatalogue());
}

/**
 * The dossier catalogue for the sketch's functions, loaded on use like the
 * sources: a basis without a sketch never needs it. The start and the
 * confirmation read it from here, so both plan from the same catalogue.
 */
export async function sketchDossierCatalogue(): Promise<{ dossierFor: SketchDossierResolver; dossierById?: SketchDossierLookup }> {
  const [{ getAllDossiers }, { sketchDossierResolver, sketchDossierLookup }] = await Promise.all([
    import("@/lib/gen/dossiers/registry"),
    import("@/lib/builder/preparation/sketch-build-plan"),
  ]);
  const entries = getAllDossiers();
  return { dossierFor: sketchDossierResolver(entries), dossierById: sketchDossierLookup(entries) };
}

/**
 * Freezes the draft's current revision as an immutable row with the
 * project's facts, the capacity report and the sketch's sources. Only the
 * revision and digest the customer saw can be confirmed. A basis without the
 * customer's own order text is refused before anything is read (N1). A rejected class
 * stops it; a deferred or reduced class needs `acknowledgedCapacity` equal to
 * the report's digest. Sources or facts that cannot be read refuse it before
 * anything is written. Confirming the same revision with the same facts and
 * sources again writes nothing; confirming it under a new id (changed facts
 * or sources) is refused with `already_started` while an order builds, or
 * built, from the current confirmation (G7).
 */
export async function confirmPreparation(
  owner: PreparationOwner,
  input: { revision: number; digest: string; acknowledgedCapacity?: string },
): Promise<ConfirmPreparationResult> {
  assertDbConfigured();
  const draft = await readPreparationDraft(owner);
  if (!draft || draft.revision !== input.revision || draft.digest !== input.digest) {
    return { ok: false, reason: "stale", current: draft };
  }
  // N1: the start refuses an empty order text (`empty_prompt`), also with a sketch, so it is not confirmed either.
  if (!draft.basis.prompt.trim()) return { ok: false, reason: "empty_prompt" };
  const read = await readConfirmationSources(draft.basis);
  if (!read.ok) return { ok: false, reason: "sources_unreadable", items: read.items };
  const sources = read.sources;
  const sketchPlan = await confirmationSketchPlan(draft.basis, draft.revision);
  const capacity = evaluatePreparationCapacity(draft.basis, PREPARATION_START_TRANSPORT, sources, sketchPlan);
  if (capacityRejects(capacity) ||
    (capacityNeedsAcknowledgement(capacity) && input.acknowledgedCapacity !== capacity.digest)) {
    return { ok: false, reason: "capacity", capacity };
  }
  let facts: PreparationFacts;
  try {
    facts = await readPreparationFacts(owner);
  } catch (error) {
    console.warn("[build-preparation] Facts unreadable at confirmation", owner.projectId, error);
    return { ok: false, reason: "facts_unreadable" };
  }
  // Without sources the formula is the one every earlier confirmation was written with (pinned in the tests).
  const confirmationDigest = preparationDigest(sources
    ? { basis: draft.basis, facts, sources: sources.digest }
    : { basis: draft.basis, facts });
  const id = preparationConfirmationId(owner.projectId, draft.revision, confirmationDigest);
  const done = { ok: true as const, id, revision: draft.revision, digest: draft.digest, capacity };
  if (draft.confirmed?.id === id) return done;
  // G7: a revision that builds, or was built, from its confirmation is never confirmed again under a new id,
  // whatever changed it (the facts, or the sketch's sources): the new id would carry no lock.
  const current = draft.confirmed;
  const sameRevision = current?.revision === draft.revision && current.digest === draft.digest;
  if (current && sameRevision && await liveOrderOn(owner, current.id)) return alreadyStarted(current);

  const frozen: ConfirmedPreparationPayload = {
    v: 1, revision: draft.revision, digest: draft.digest, confirmationDigest, basis: draft.basis, facts, capacity,
    ...(sources && { sources }),
    confirmedAt: new Date().toISOString(), confirmedBy: "customer",
  };
  // The id carries project, revision, basis and facts: a conflict is the same confirmation, kept as first written.
  // After an account move nothing is written, and the pointer below finds no draft of this account.
  await insertWhileOwned(owner, { id, prompt: draft.basis.prompt, source: PREPARATION_SOURCE, payload: frozen });
  const pointer: PreparationConfirmation = { revision: draft.revision, digest: draft.digest, id, startedBy: null };
  const guarded = current && sameRevision ? current : null;
  const move = (exec: Pick<typeof db, "update">) => exec
    .update(promptHandoffs)
    .set({ payload: sql`jsonb_set(${promptHandoffs.payload}, '{confirmed}', ${JSON.stringify(pointer)}::jsonb)` })
    .where(and(
      rowCondition(owner, preparationDraftId(owner.projectId), PREPARATION_DRAFT_SOURCE),
      projectStillOwned(owner),
      sql`(${promptHandoffs.payload}->>'revision')::int = ${draft.revision}`,
      sql`${promptHandoffs.payload}->>'digest' = ${draft.digest}`,
      // Never re-point the same confirmation: that would drop a start's claim on it.
      sql`(${promptHandoffs.payload}->'confirmed'->>'id') is distinct from ${id}`,
      // Only from the pointer read above, and (G7) never away from a confirmation an order was admitted on
      // since: the check above and this statement are one decision, this look taken under the lock (N4).
      sql`(${promptHandoffs.payload}->'confirmed'->>'id') is not distinct from ${current?.id ?? null}::text`,
      guarded ? noOtherLiveOrder(owner, guarded.id, null) : undefined,
    ))
    .returning({ id: promptHandoffs.id });
  // N4: away from the same revision only under the draft row's lock (`movePointerUnderLock`); a first
  // confirmation or a new revision moves as before, in one statement.
  let pointed: { id: string }[];
  try {
    pointed = guarded ? await movePointerUnderLock(owner, move) : await move(db);
  } catch (error) {
    // R1 on #2262: the lock wait ran out; the transaction rolled back, so no lock is left and nothing moved.
    if (!guarded || !isLockTimeoutError(error)) throw error;
    console.warn("[build-preparation] Draft row locked at confirmation; asking to try again", owner.projectId);
    return { ok: false, reason: "busy" };
  }
  if (pointed.length) return done;
  // A save landed in between, a parallel confirm pointed the draft first, or an order was admitted meanwhile.
  const latest = await readPreparationDraft(owner);
  if (latest?.confirmed?.id === id && latest.revision === draft.revision && latest.digest === draft.digest) return done;
  const now = latest?.confirmed;
  if (now && now.revision === draft.revision && now.digest === draft.digest && latest.digest === draft.digest &&
    await liveOrderOn(owner, now.id)) {
    return alreadyStarted(now);
  }
  return { ok: false, reason: "stale", current: latest };
}

function alreadyStarted(confirmation: PreparationConfirmation): ConfirmPreparationResult {
  return { ok: false, reason: "already_started", id: confirmation.id,
    ...(confirmation.startedBy && { startedBy: confirmation.startedBy }) };
}

export type ClaimPreparationStartResult =
  /** `frozen.sources` is always set here: the row's frozen sources, `null` when it has none (also every row before L4 PR E). */
  | { ok: true; frozen: FrozenPreparation }
  | { ok: false; reason: "not_found" | "not_latest" | "unconfirmed_changes" | "facts_changed" | "already_started";
      startedBy?: string };

/**
 * Takes the latest confirmed revision for one build order (the client's
 * `x-build-request-id`). The same key again is the same order. Any key is
 * refused while another order is live on this confirmation: an accepted
 * build receipt that names it in `payload->'preparation'->>'id'`, did not
 * fail, and, if stopped, still runs or saved a version (`otherLiveOrder`),
 * whichever key holds the claim. A holder whose start never became a live
 * order (it failed before or after `acceptBuildRequest`, was stopped and ended
 * without a version, or never got that far) is taken over. The conditional UPDATE is the
 * arbiter between parallel claims. A facts read that fails throws: the start
 * must not read it as «no facts».
 */
export async function claimPreparationStart(
  owner: PreparationOwner,
  input: { revision: number; buildRequestKey: string },
): Promise<ClaimPreparationStartResult> {
  assertDbConfigured();
  const draft = await readPreparationDraft(owner);
  const confirmed = draft?.confirmed;
  if (!draft || !confirmed) return { ok: false, reason: "not_found" };
  if (input.revision !== confirmed.revision) {
    return { ok: false, reason: input.revision < confirmed.revision ? "not_latest" : "not_found" };
  }
  if (draft.digest !== confirmed.digest) return { ok: false, reason: "unconfirmed_changes" };
  const row = await readConfirmation(owner, confirmed.id);
  if (!row) return { ok: false, reason: "not_found" };
  const facts = await readPreparationFacts(owner);
  if (preparationDigest(facts) !== preparationDigest(row.facts)) return { ok: false, reason: "facts_changed" };

  const key = input.buildRequestKey;
  const startedBy = sql`${promptHandoffs.payload}->'confirmed'->>'startedBy'`;
  const freeOrOwn = sql`coalesce(${startedBy}, ${key}) = ${key}`;
  const holder = confirmed.startedBy;
  // Of parallel claims one wins: the claim moves only from the holder this call read.
  const holderUnchanged = holder === null || holder === key ? freeOrOwn : sql`(${freeOrOwn} or ${startedBy} = ${holder})`;
  const claimed = await db
    .update(promptHandoffs)
    .set({ payload: sql`jsonb_set(${promptHandoffs.payload}, '{confirmed,startedBy}', to_jsonb(${key}::text))` })
    .where(and(
      rowCondition(owner, preparationDraftId(owner.projectId), PREPARATION_DRAFT_SOURCE),
      projectStillOwned(owner),
      sql`${promptHandoffs.payload}->'confirmed'->>'id' = ${confirmed.id}`,
      sql`${promptHandoffs.payload}->>'digest' = ${confirmed.digest}`,
      holderUnchanged,
      noOtherLiveOrder(owner, confirmed.id, key),
    ))
    .returning({ id: promptHandoffs.id });
  if (claimed.length) {
    return { ok: true, frozen: { id: confirmed.id, revision: row.revision, digest: row.digest,
      confirmationDigest: row.confirmationDigest, basis: row.basis, facts: row.facts, capacity: row.capacity,
      sources: row.sources ?? null, confirmedAt: row.confirmedAt } };
  }
  // Lost the arbiter: say why from the state now, without writing.
  const latest = await readPreparationDraft(owner);
  if (!latest?.confirmed) return { ok: false, reason: "not_found" };
  if (latest.confirmed.id !== confirmed.id) return { ok: false, reason: "not_latest" };
  if (latest.digest !== latest.confirmed.digest) return { ok: false, reason: "unconfirmed_changes" };
  return { ok: false, reason: "already_started", ...(latest.confirmed.startedBy && { startedBy: latest.confirmed.startedBy }) };
}
