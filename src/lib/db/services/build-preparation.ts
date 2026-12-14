import { createHash } from "node:crypto";
import { and, eq, exists, notExists, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod/v4";
import { db, dbConfigured } from "@/lib/db/client";
import { appProjects, promptHandoffs } from "@/lib/db/schema";
import {
  capacityNeedsAcknowledgement,
  capacityRejects,
  evaluatePreparationCapacity,
} from "@/lib/builder/preparation/capacity";
import { preparationDigest } from "@/lib/builder/preparation/digest";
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
  PreparationAuthor,
  PreparationBasisV1,
  PreparationConfirmation,
  PreparationDraftPayload,
  PreparationFacts,
} from "@/lib/builder/preparation/types";
import { readBusinessFactsForProject } from "@/lib/projects/business-facts-loader";
import { BUILD_REQUEST_PREFIX } from "./build-request";

/**
 * The build basis as two row types in `prompt_handoffs`, no migration: one
 * mutable draft per project and one immutable row per confirmation. Every
 * read and write goes by primary key, scoped to the signed-in account, the
 * project and the row type, and the project must still be the account's own.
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

/** The project is still the account's own when the statement runs. */
function projectStillOwned(owner: PreparationOwner): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(appProjects)
      .where(and(eq(appProjects.id, owner.projectId), eq(appProjects.user_id, owner.userId))),
  );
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
    // The route proved the project; every read joins it again, so a row can never be read past its owner.
    const inserted = await db
      .insert(promptHandoffs)
      .values({ id, prompt: basis.prompt, source: PREPARATION_DRAFT_SOURCE, project_id: owner.projectId,
        user_id: owner.userId, session_id: null, payload })
      .onConflictDoNothing({ target: promptHandoffs.id })
      .returning({ id: promptHandoffs.id });
    if (inserted.length) revision = 1;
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
  | { ok: false; reason: "capacity"; capacity: CapacityReport }
  | { ok: false; reason: "facts_unreadable" };

/**
 * Freezes the draft's current revision as an immutable row with the
 * project's facts and the capacity report. Only the revision and digest the
 * customer saw can be confirmed. A rejected class stops it; a deferred or
 * reduced class needs `acknowledgedCapacity` equal to the report's digest.
 * Confirming the same revision with the same facts again writes nothing.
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
  const capacity = evaluatePreparationCapacity(draft.basis, PREPARATION_START_TRANSPORT);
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
  const confirmationDigest = preparationDigest({ basis: draft.basis, facts });
  const id = preparationConfirmationId(owner.projectId, draft.revision, confirmationDigest);
  const done = { ok: true as const, id, revision: draft.revision, digest: draft.digest, capacity };
  if (draft.confirmed?.id === id) return done;

  const frozen: ConfirmedPreparationPayload = {
    v: 1, revision: draft.revision, digest: draft.digest, confirmationDigest, basis: draft.basis, facts, capacity,
    confirmedAt: new Date().toISOString(), confirmedBy: "customer",
  };
  // The id carries project, revision, basis and facts: a conflict is the same confirmation, kept as first written.
  await db
    .insert(promptHandoffs)
    .values({ id, prompt: draft.basis.prompt, source: PREPARATION_SOURCE, project_id: owner.projectId,
      user_id: owner.userId, session_id: null, payload: frozen })
    .onConflictDoNothing({ target: promptHandoffs.id });
  const pointer: PreparationConfirmation = { revision: draft.revision, digest: draft.digest, id, startedBy: null };
  const pointed = await db
    .update(promptHandoffs)
    .set({ payload: sql`jsonb_set(${promptHandoffs.payload}, '{confirmed}', ${JSON.stringify(pointer)}::jsonb)` })
    .where(and(
      rowCondition(owner, preparationDraftId(owner.projectId), PREPARATION_DRAFT_SOURCE),
      projectStillOwned(owner),
      sql`(${promptHandoffs.payload}->>'revision')::int = ${draft.revision}`,
      sql`${promptHandoffs.payload}->>'digest' = ${draft.digest}`,
      // Never re-point the same confirmation: that would drop a start's claim on it.
      sql`(${promptHandoffs.payload}->'confirmed'->>'id') is distinct from ${id}`,
    ))
    .returning({ id: promptHandoffs.id });
  if (pointed.length) return done;
  // A save landed in between, or a parallel confirm pointed the draft first.
  const latest = await readPreparationDraft(owner);
  if (latest?.confirmed?.id === id && latest.revision === draft.revision && latest.digest === draft.digest) return done;
  return { ok: false, reason: "stale", current: latest };
}

export type ClaimPreparationStartResult =
  | { ok: true; frozen: FrozenPreparation }
  | { ok: false; reason: "not_found" | "not_latest" | "unconfirmed_changes" | "facts_changed" | "already_started";
      startedBy?: string };

/**
 * Takes the latest confirmed revision for one build order (the client's
 * `x-build-request-id`). The same key again is the same order. Another key
 * is refused while the holder's order has an accepted build receipt; a
 * holder whose start never became an accepted order (it failed before
 * `acceptBuildRequest`, or was stopped before admission) is taken over. The
 * conditional UPDATE is the arbiter between parallel claims. A facts read
 * that fails throws: the start must not read it as «no facts».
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
  let holderCondition: SQL = freeOrOwn;
  if (holder !== null && holder !== key) {
    const receipt = alias(promptHandoffs, "receipt");
    const accepted = db
      .select({ one: sql`1` })
      .from(receipt)
      .where(and(
        eq(receipt.id, buildReceiptId(owner, holder)),
        eq(receipt.user_id, owner.userId),
        // A stop before admission leaves a tombstone under the id, not an accepted order (`stopBuildRequest`).
        sql`coalesce(${receipt.payload}->>'digest', '') <> 'stopped'`,
      ));
    holderCondition = sql`(${freeOrOwn} or (${startedBy} = ${holder} and ${notExists(accepted)}))`;
  }
  const claimed = await db
    .update(promptHandoffs)
    .set({ payload: sql`jsonb_set(${promptHandoffs.payload}, '{confirmed,startedBy}', to_jsonb(${key}::text))` })
    .where(and(
      rowCondition(owner, preparationDraftId(owner.projectId), PREPARATION_DRAFT_SOURCE),
      projectStillOwned(owner),
      sql`${promptHandoffs.payload}->'confirmed'->>'id' = ${confirmed.id}`,
      sql`${promptHandoffs.payload}->>'digest' = ${confirmed.digest}`,
      holderCondition,
    ))
    .returning({ id: promptHandoffs.id });
  if (claimed.length) {
    return { ok: true, frozen: { id: confirmed.id, revision: row.revision, digest: row.digest,
      confirmationDigest: row.confirmationDigest, basis: row.basis, facts: row.facts, capacity: row.capacity,
      confirmedAt: row.confirmedAt } };
  }
  // Lost the arbiter: say why from the state now, without writing.
  const latest = await readPreparationDraft(owner);
  if (!latest?.confirmed) return { ok: false, reason: "not_found" };
  if (latest.confirmed.id !== confirmed.id) return { ok: false, reason: "not_latest" };
  if (latest.digest !== latest.confirmed.digest) return { ok: false, reason: "unconfirmed_changes" };
  return { ok: false, reason: "already_started", ...(latest.confirmed.startedBy && { startedBy: latest.confirmed.startedBy }) };
}
