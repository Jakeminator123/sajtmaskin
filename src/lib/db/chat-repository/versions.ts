import { db } from "../client";
import { buildVersionDesignPlanPart, readVersionDesignPlan, type DesignPlan } from "@/lib/builder/design-plan";
import type { AcceptedRegistrySourceReceipt } from "@/lib/gen/orchestrate/source-receipt";
import {
  type EngineVersionReleaseState,
  type EngineVersionVerificationState,
  resolveRestoredVersionLifecycle,
  selectPreferredEngineVersion,
} from "../engine-version-lifecycle";
import { INSTALL_PEER_FALLBACK_RECEIPT_CATEGORY } from "@/lib/gen/validation/install-peer-fallback-receipt";
import { appProjects, engineChats, engineMessages, engineVersionErrorLogs, engineVersionJobs, engineVersions, generationBillings } from "../schema";
import { and, asc, eq, desc, gt, gte, inArray, isNull, like, lte, or, sql } from "drizzle-orm";
import type { Message, Version } from "./types";
import { uuid, toRow, loadVersionById } from "./internal";
import { isServerPostcheckResumeDue, writeServerFinalizeBootstrap, type ServerFinalizeBootstrap } from "../services/server-repair-budget";
import { SERVER_REPAIR_BUDGET_LOG_CATEGORY } from "../services/version-errors";
import { carryCustomerFilesEdit, recordCustomerFilesEdit } from "../services/customer-files-edit";
import { recordRestoreSource } from "../services/restore-lineage";
import { isCurrentIntegrationMigrationHold } from "@/lib/gen/verify/stale-verification";
import { readQuickBuilderBillingEntitlementId } from "@/lib/kostnadsfri/quick-builder-campaign";
import {
  buildVersionSnapshotSourcePart,
  isVersionSnapshotRevision,
  readVersionSnapshotSource,
} from "@/lib/gen/context/version-snapshot-source";
import {
  buildInstructionDossierPart,
  readInstructionDossierIds,
  updateInstructionDossierIds,
} from "@/lib/gen/dossiers/instruction-selection";

import { QuickEditBaseChangedError } from "@/lib/gen/quick-edit/types";
import { rebindVersionRegistrySourceParts } from "@/lib/gen/context/version-registry-source";
import { buildVersionOrderOriginPart, readVersionOrderOrigin } from "@/lib/gen/context/version-order-origin";
import { refreshSketchReceiptPart } from "@/lib/gen/verify/sketch-parts";
import { stampSketchReceiptBasis } from "@/lib/gen/verify/sketch-receipt-basis.server";

const MAX_VERSION_INSERT_RETRIES = 3;

function readVersionAssistantParts(executor: typeof db, chatId: string, versionId: string) {
  return executor
    .select({
      uiParts: engineMessages.uiParts,
      messageId: engineVersions.messageId,
      lifecycleStage: engineVersions.lifecycleStage,
      parentVersionId: engineVersions.parentVersionId,
      filesRevision: engineVersions.filesRevision,
      versionNumber: engineVersions.versionNumber,
    })
    .from(engineVersions)
    .leftJoin(
      engineMessages,
      and(
        eq(engineMessages.id, engineVersions.messageId),
        eq(engineMessages.chatId, engineVersions.chatId),
        eq(engineMessages.role, "assistant"),
      ),
    )
    .where(and(eq(engineVersions.chatId, chatId), eq(engineVersions.id, versionId)))
    .limit(1);
}

function exactIntegrationForkSource(version: {
  messageId: string | null;
  lifecycleStage: string;
  parentVersionId: string | null;
} | undefined) {
  return version?.messageId === null && version.lifecycleStage === "integrations"
    ? version.parentVersionId
    : null;
}

type VersionAssistantParts = Awaited<ReturnType<typeof readVersionAssistantParts>>[number];

async function readLockedIntegrationForkSource(
  executor: typeof db,
  chatId: string,
  source: VersionAssistantParts | undefined,
): Promise<VersionAssistantParts | undefined> {
  const parentId = exactIntegrationForkSource(source);
  if (!parentId) return undefined;
  const [parent] = await readVersionAssistantParts(executor, chatId, parentId).for("share", { of: engineVersions });
  return parent;
}

function designPlanFromExactVersion(
  versionId: string,
  source: VersionAssistantParts | undefined,
  forkSource: VersionAssistantParts | undefined,
): DesignPlan | null {
  const own = readVersionDesignPlan(source?.uiParts, versionId);
  if (own) return own;
  const parentId = exactIntegrationForkSource(source);
  if (!parentId || !source || !forkSource || !isVersionSnapshotRevision(source.filesRevision) ||
      forkSource.lifecycleStage !== "design" || forkSource.filesRevision !== source.filesRevision ||
      forkSource.versionNumber >= source.versionNumber) return null;
  return readVersionDesignPlan(forkSource.uiParts, parentId);
}

/** Read the plan at the caller's exact saved revision, including message-less F3 copies. */
export async function readStoredVersionDesignPlan(
  chatId: string,
  versionId: string,
  filesRevision: string,
): Promise<DesignPlan | null> {
  return db.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    const [source] = await readVersionAssistantParts(executor, chatId, versionId)
      .for("share", { of: engineVersions });
    if (!source || source.filesRevision !== filesRevision) return null;
    const forkSource = await readLockedIntegrationForkSource(executor, chatId, source);
    return designPlanFromExactVersion(versionId, source, forkSource);
  });
}

/**
 * Loggkategorier som publiceringsgrindarna läser för en versions filer:
 * grindens verdikt (`resolveLatestGateAdvisoryChecks`, samma lista som
 * `GATE_VERDICT_CATEGORIES` i `gate-failure-summary.ts`) och npm-kvittot
 * (`resolvePackageTreePublishGate`). En återställd rad får källans rader, så
 * en typvarning eller ett `--legacy-peer-deps`-kvitto följer med samma bytes.
 */
export const RESTORE_GATE_EVIDENCE_CATEGORIES = [
  "preflight:quality-gate",
  "quality-gate:typecheck-advisory",
  "quality-gate:background-typecheck",
  INSTALL_PEER_FALLBACK_RECEIPT_CATEGORY,
] as const;

async function readLockedRestoreSource(
  executor: typeof db,
  chatId: string,
  sourceId: string | null | undefined,
  sourceRevision: string | null | undefined,
) {
  if (!sourceId) throw new Error("Restore requires the source version it copies");
  const [source] = await executor
    .select({
      id: engineVersions.id,
      lifecycleStage: engineVersions.lifecycleStage,
      parentVersionId: engineVersions.parentVersionId,
      releaseState: engineVersions.releaseState,
      verificationState: engineVersions.verificationState,
      verificationSummary: engineVersions.verificationSummary,
      filesRevision: engineVersions.filesRevision,
    })
    .from(engineVersions)
    .where(and(eq(engineVersions.chatId, chatId), eq(engineVersions.id, sourceId)))
    .for("share");
  // Källan skrevs om (autofix, reparation) efter att routen läste filerna:
  // grindutfallet gäller då andra bytes än dem som skulle kopieras.
  if (!source || (source.filesRevision ?? null) !== (sourceRevision ?? null)) {
    throw new QuickEditBaseChangedError("stale_base_revision");
  }
  return source;
}

async function copyRestoreGateEvidence(
  executor: typeof db,
  chatId: string,
  sourceId: string,
  versionId: string,
): Promise<void> {
  // Samma `created_at` och `meta` (inklusive `filesRevision`), så grindarna
  // läser kopians logg i samma ordning och med samma revision som källans.
  await executor.execute(
    sql`INSERT INTO engine_version_error_logs (id, chat_id, version_id, v0_version_id, level, category, message, meta, created_at)
        SELECT ${`restore:${versionId}:`} || id, chat_id, ${versionId}, v0_version_id, level, category, message, meta, created_at
        FROM engine_version_error_logs
        WHERE chat_id = ${chatId}
          AND version_id = ${sourceId}
          AND category IN (${sql.join(
            RESTORE_GATE_EVIDENCE_CATEGORIES.map((category) => sql`${category}`),
            sql`, `,
          )})`,
  );
}

async function insertDraftVersionRow(
  executor: typeof db,
  params: {
    chatId: string;
    messageId: string | null;
    filesJson: string;
    previewUrl?: string;
    /** F2/F3 lifecycle stage. Defaults to "design". */
    lifecycleStage?: "design" | "integrations";
    /** When set, F3 row pointing at the F2 version it was forked from. */
    parentVersionId?: string | null;
    /**
     * The version these files were built from (follow-up, quick edit,
     * restore). With `parentVersionId`, the bases whose record of a customer
     * save the new version carries ({@link carryCustomerFilesEdit}).
     */
    sourceVersionId?: string | null;
    /** Fast Edit Lane provenance ("quick_edit") or null for normal versions. */
    editKind?: string | null;
    /**
     * The files are the customer's own (a ZIP or GitHub import, or the
     * customer's quick edit). Such a version gets its own record of a
     * customer save.
     */
    customerFiles?: boolean;
    /**
     * Selected dossiers' declared env keys (F2 preview mock-seed contract).
     * Stored as jsonb; null/omitted when the generation selected no dossier
     * with env keys. See `engineVersions.selectedDossierEnvKeys` in schema.ts.
     */
    selectedDossierEnvKeys?: string[] | null;
    /** Bara återställning: källans grindutfall (`resolveRestoredVersionLifecycle`). */
    verificationState?: "pending" | "passed" | "failed";
    verificationSummary?: string | null;
  },
): Promise<Version> {
  const id = uuid();
  // Lineage contract (schema.ts `parentVersionId`): every F3/integrations row
  // must record which F2 design version it forked from. Prod chat fc0f053b
  // (2026-08-11) wrote two integrations rows with NULL parent, which breaks
  // the finalize-design reuse filter (every retry forks anew) and leaves the
  // version history without provenance. Fail closed — a missing parent is a
  // writer bug; persisting NULL duplicates forks and is worse than failing
  // the persist step with an attributable stack.
  if (params.lifecycleStage === "integrations" && !params.parentVersionId) {
    const err = new Error(
      "[versions] integrations version refused WITHOUT parent_version_id — lineage contract violation (see schema.ts parentVersionId)",
    );
    console.error(err.message, {
      chatId: params.chatId,
      messageId: params.messageId,
      editKind: params.editKind ?? null,
      stack: err.stack,
    });
    throw err;
  }
  const selectedDossierEnvKeysJson =
    Array.isArray(params.selectedDossierEnvKeys) && params.selectedDossierEnvKeys.length > 0
      ? JSON.stringify(params.selectedDossierEnvKeys)
      : null;

  for (let attempt = 0; attempt < MAX_VERSION_INSERT_RETRIES; attempt++) {
    // DO NOTHING keeps the transaction usable after a concurrent allocation.
    // Catching 23505 inside the transaction would leave PostgreSQL aborted.
    const inserted = await executor.execute(
      sql`INSERT INTO engine_versions (id, chat_id, message_id, version_number, files_json, repaired_files_json, preview_url, release_state, verification_state, verification_summary, repair_available_at, promoted_at, lifecycle_stage, parent_version_id, edit_kind, selected_dossier_env_keys, created_at)
            VALUES (
              ${id},
              ${params.chatId},
              ${params.messageId},
              (SELECT COALESCE(MAX(version_number), 0) + 1 FROM engine_versions WHERE chat_id = ${params.chatId}),
              ${params.filesJson},
              ${null},
              ${params.previewUrl ?? null},
              ${"draft"},
              ${params.verificationState ?? "pending"},
              ${params.verificationSummary ?? null},
              ${null},
              ${null},
              ${params.lifecycleStage ?? "design"},
              ${params.parentVersionId ?? null},
              ${params.editKind ?? null},
              ${selectedDossierEnvKeysJson}::jsonb,
              NOW()
            ) ON CONFLICT (chat_id, version_number) DO NOTHING RETURNING id`,
    );
    if (inserted.rows.length > 0) {
      // G6 (the rests after #2249): the customer's quick edit takes the
      // customer's text and files (`replace_content`), and a ZIP or GitHub
      // import is the customer's code, so either version gets its own record
      // in this transaction, not only what it carries. A template or campaign
      // import is our own code and gets none, nor does a quick edit we make
      // (the site-effects toggle, F5 on #2254).
      if (params.customerFiles === true) {
        await recordCustomerFilesEdit(executor, id, new Date());
      }
      // SM-201, the rests (b) and (c) on #2244: a customer's save on a base
      // stays with every version built on it.
      await carryCustomerFilesEdit(executor, {
        chatId: params.chatId,
        versionId: id,
        sourceVersionIds: [params.sourceVersionId, params.parentVersionId],
      });
      return loadVersionById(executor, id);
    }
  }
  throw new Error("Could not allocate a draft version after concurrent version inserts");
}

/**
 * Inserts the assistant row and draft version in a single DB transaction.
 * If the version insert fails, the message row is rolled back (no orphan assistant).
 */
export async function addAssistantMessageAndCreateDraftVersion(
  chatId: string,
  content: string,
  filesJson: string,
  options: {
    tokenCount?: number;
    uiParts?: Record<string, unknown>[] | null;
    previewUrl?: string;
    lifecycleStage?: "design" | "integrations";
    parentVersionId?: string | null;
    /** Fast Edit Lane provenance ("quick_edit") or null for normal versions. */
    editKind?: string | null;
    /**
     * The customer's own edit (the quick-edit route, never the site-effects
     * toggle): the version gets its own record of a customer save (G6).
     */
    customerFiles?: boolean;
    /** Actual resolved file source, separate from the F3 anchor and minor-version group. */
    sourceVersionId?: string | null;
    sourceFilesRevision?: string | null;
    contactFormEdit?: import("@/lib/builder/customer-intent").CustomerStructuralEdit;
    /** When the caller requires the source to remain the preferred chat head. */
    requirePreferredQuickEditBase?: boolean;
    instructionDossierSelection?: { selectedIds: unknown; removedCapabilities: unknown };
    /**
     * Selected dossiers' declared env keys, persisted on the version row so
     * later preview (re)starts rebuild the F2 mock-seed `.env.local` surface.
     * Null/omitted when empty.
     */
    selectedDossierEnvKeys?: string[] | null;
    /**
     * Concatenated reasoning captured from the stream for this
     * assistant message. Persisted on the row so the builder UI can
     * re-show the "thinking" panel after an F5 refresh.
     */
    thinking?: string | null;
    /** Internal, trusted normal finalize only; persisted atomically with the new version. */
    finalizeBootstrap?: ServerFinalizeBootstrap;
    confirmedHeroOrder?: import("@/lib/builder/init-build-choices").ConfirmedHeroOrder;
    designPlan?: DesignPlan;
    projectQuickEditDesignPlan?: (source: DesignPlan) => DesignPlan;
    acceptedRegistrySource?: AcceptedRegistrySourceReceipt;
  } = {},
  database: Pick<typeof db, "transaction"> = db,
): Promise<{ message: Message; version: Version }> {
  const {
    tokenCount,
    uiParts,
    previewUrl,
    lifecycleStage,
    parentVersionId,
    editKind,
    selectedDossierEnvKeys,
    thinking,
  } = options;
  return database.transaction(async (tx) => {
    const executor = tx as unknown as typeof db;
    const sourceId = options.sourceVersionId;
    const sourceRevision = options.sourceFilesRevision;
    let registryForkSource: VersionAssistantParts | undefined;
    if (options.acceptedRegistrySource && (
      !sourceId || sourceId !== options.acceptedRegistrySource.baseVersionId ||
      sourceRevision !== options.acceptedRegistrySource.baseFilesRevision
    )) throw new QuickEditBaseChangedError("stale_base_revision");
    if ((editKind === "quick_edit" || options.acceptedRegistrySource) && sourceId) {
      // Match the chat -> version lock order used when allocating a version.
      // Keeping both through the insert prevents a queued edit from forking
      // a preferred head or persisting a snapshot read before verification.
      await tx.select({ id: engineChats.id }).from(engineChats)
        .where(eq(engineChats.id, chatId)).for("no key update");
      const [source] = await readVersionAssistantParts(executor, chatId, sourceId)
        .for("share", { of: engineVersions });
      if (!source || (source.filesRevision ?? null) !== (sourceRevision ?? null)) {
        throw new QuickEditBaseChangedError("stale_base_revision");
      }
      if (options.acceptedRegistrySource) {
        const [latest] = await tx.select({ id: engineVersions.id }).from(engineVersions)
          .where(eq(engineVersions.chatId, chatId))
          .orderBy(desc(engineVersions.versionNumber), desc(engineVersions.createdAt)).limit(1);
        if (latest?.id !== sourceId) throw new QuickEditBaseChangedError("stale_base_version");
        registryForkSource = await readLockedIntegrationForkSource(executor, chatId, source);
        if (designPlanFromExactVersion(sourceId, source, registryForkSource)?.revision !== options.acceptedRegistrySource.planRevision) {
          throw new QuickEditBaseChangedError("stale_base_revision");
        }
      }
      if (options.requirePreferredQuickEditBase) {
        const versions = await tx.select({
          id: engineVersions.id, versionNumber: engineVersions.versionNumber,
          createdAt: engineVersions.createdAt, releaseState: engineVersions.releaseState,
          verificationState: engineVersions.verificationState,
        }).from(engineVersions).where(eq(engineVersions.chatId, chatId));
        if (selectPreferredEngineVersion(versions)?.id !== sourceId) {
          throw new QuickEditBaseChangedError("stale_base_version");
        }
      }
    }
    const messageId = uuid();
    await tx.insert(engineMessages).values({
      id: messageId,
      chatId,
      role: "assistant",
      content,
      uiParts: Array.isArray(uiParts) ? uiParts : null,
      tokenCount: tokenCount ?? null,
      thinking: typeof thinking === "string" && thinking.length > 0 ? thinking : null,
    });
    await tx
      .update(engineChats)
      .set({ updatedAt: new Date() })
      .where(eq(engineChats.id, chatId));

    // F-01: en återställd rad ärver källans stadium, F3-förälder och
    // grindutfall. Källan läses låst efter chattlåset (samma ordning som
    // allokeringen) och måste fortfarande ha de bytes som kopieras.
    const restoreSource = editKind === "restore"
      ? await readLockedRestoreSource(executor, chatId, sourceId, sourceRevision)
      : null;
    const restored = restoreSource ? resolveRestoredVersionLifecycle(restoreSource) : null;
    const version = await insertDraftVersionRow(executor, {
      chatId,
      messageId,
      filesJson,
      previewUrl,
      lifecycleStage: restored ? restored.lifecycleStage : lifecycleStage,
      parentVersionId: restored ? restored.parentVersionId : parentVersionId,
      sourceVersionId: sourceId,
      editKind,
      customerFiles: options.customerFiles === true,
      selectedDossierEnvKeys,
      ...(restored && {
        verificationState: restored.verificationState,
        verificationSummary: restored.verificationSummary,
      }),
    });
    if (restoreSource) {
      await copyRestoreGateEvidence(executor, chatId, restoreSource.id, version.id);
      // SM-202: the copy shares the source's repair cap, so a restore never resets it.
      await recordRestoreSource(executor, { chatId, versionId: version.id, sourceVersionId: restoreSource.id });
    } else if (editKind === "quick_edit" && sourceId) {
      // SM-232: a quick edit (also the site-effects toggle) shares its source's
      // repair cap the same way; the source was read under lock above.
      await recordRestoreSource(executor, {
        chatId, versionId: version.id, sourceVersionId: sourceId, kind: "quick_edit",
      });
    }
    const serverParts: Record<string, unknown>[] = [];
    if (options.confirmedHeroOrder) {
      if (!version.files_revision || lifecycleStage !== "design" || editKind != null) {
        throw new Error("Cannot bind the confirmed hero order to the saved design");
      }
      serverParts.push({
        type: "confirmed-hero-order",
        ...options.confirmedHeroOrder,
        versionId: version.id,
        filesRevision: version.files_revision,
      });
    }
    const sourceQuery = sourceId ? readVersionAssistantParts(executor, chatId, sourceId) : null;
    // Keep a matched source stable through the version/assistant transaction.
    // Prompt assembly checks the revision again to catch later in-place edits.
    const [source] = sourceQuery
      ? await (isVersionSnapshotRevision(sourceRevision)
          ? sourceQuery.for("share", { of: engineVersions })
          : sourceQuery)
      : [];
    if (sourceId && source && isVersionSnapshotRevision(sourceRevision) &&
        source.filesRevision === sourceRevision && source.versionNumber < version.version_number) {
      serverParts.push(buildVersionSnapshotSourcePart(version.id, {
        versionId: sourceId, filesRevision: sourceRevision, contactFormEdit: options.contactFormEdit,
      }));
    } else if (options.contactFormEdit) {
      throw new Error("Contact form replacement source changed while saving");
    }
    const selected = options.instructionDossierSelection;
    const forkSourceId = exactIntegrationForkSource(source);
    const forkSource = options.acceptedRegistrySource
      ? registryForkSource
      : await readLockedIntegrationForkSource(executor, chatId, source);
    if (sourceId || selected) {
      const inheritedFrom = forkSourceId || sourceId;
      const inheritedIds = inheritedFrom
        ? readInstructionDossierIds((forkSource ?? source)?.uiParts, inheritedFrom)
        : [];
      const activeIds = updateInstructionDossierIds(
        inheritedIds,
        selected?.selectedIds,
        selected?.removedCapabilities,
      );
      if (activeIds.length > 0) serverParts.push(buildInstructionDossierPart(version.id, activeIds));
    }
    const inheritedDesign = sourceId && source && (!sourceRevision || source.filesRevision === sourceRevision)
      ? designPlanFromExactVersion(sourceId, source, forkSource) : null;
    const designPlan = options.designPlan ??
      (editKind === "quick_edit" && inheritedDesign && options.projectQuickEditDesignPlan
        ? options.projectQuickEditDesignPlan(inheritedDesign) : inheritedDesign);
    if (designPlan) serverParts.push(buildVersionDesignPlanPart(version.id, designPlan));
    if (options.acceptedRegistrySource) serverParts.push({
      type: "version-accepted-registry-source", versionId: version.id, filesRevision: version.files_revision,
      ...options.acceptedRegistrySource,
    });
    // N4 on #2263: the sketch receipt names the version and the files it checked.
    const stampedParts = stampSketchReceiptBasis(uiParts, version.id, filesJson);
    if (serverParts.length > 0 || stampedParts) {
      await tx.update(engineMessages).set({
        uiParts: [...(stampedParts ?? (Array.isArray(uiParts) ? uiParts : [])), ...serverParts],
      }).where(eq(engineMessages.id, messageId));
    }
    if (options.finalizeBootstrap) {
      if (editKind != null) throw new Error("Only normal finalize may bootstrap afterchecks");
      await writeServerFinalizeBootstrap(tx, chatId, version, options.finalizeBootstrap);
    }

    const msgRows = await tx.select().from(engineMessages).where(eq(engineMessages.id, messageId)).limit(1);
    return {
      message: toRow(msgRows[0]) as unknown as Message,
      version,
    };
  });
}

/**
 * Create assistant message and update an existing version's files in one transaction.
 * Used by autofix / repair so the result replaces v1 instead of creating v2.
 */
export async function addAssistantMessageAndUpdateExistingVersion(
  chatId: string,
  versionId: string,
  content: string,
  filesJson: string,
  options: {
    tokenCount?: number;
    uiParts?: Record<string, unknown>[] | null;
    /** See `addAssistantMessageAndCreateDraftVersion` for semantics. */
    thinking?: string | null;
    /**
     * Backfill-only dossier env keys: written with COALESCE so an existing
     * non-null selection is NEVER overwritten (a repair rewrites files, not
     * the dossier selection), but a legacy NULL row created before the
     * column existed gets the repair run's computed keys — otherwise a
     * later force-restart/quick-edit fallback on that row drops the F2
     * mock-seed. Null/omitted = leave the column untouched.
     */
    selectedDossierEnvKeysBackfill?: string[] | null;
  } = {},
): Promise<{ message: Message; version: Version }> {
  const { tokenCount, uiParts, thinking, selectedDossierEnvKeysBackfill } = options;
  const backfillJson =
    Array.isArray(selectedDossierEnvKeysBackfill) && selectedDossierEnvKeysBackfill.length > 0
      ? JSON.stringify(selectedDossierEnvKeysBackfill)
      : null;
  return db.transaction(async (tx) => {
    await tx
      .update(engineChats)
      .set({ updatedAt: new Date() })
      .where(eq(engineChats.id, chatId));
    const executor = tx as unknown as typeof db;
    const [target] = await readVersionAssistantParts(executor, chatId, versionId)
      .for("update", { of: engineVersions });
    const serverParts: Record<string, unknown>[] = [];
    const forkSourceId = exactIntegrationForkSource(target);
    const [forkSource] = forkSourceId
      ? await readVersionAssistantParts(executor, chatId, forkSourceId).for("share", { of: engineVersions })
      : [];
    const sourceRef = readVersionSnapshotSource(target?.uiParts, versionId);
    if (target && sourceRef && sourceRef.versionId !== versionId) {
      const [source] = await readVersionAssistantParts(executor, chatId, sourceRef.versionId)
        .for("share", { of: engineVersions });
      if (source?.filesRevision === sourceRef.filesRevision && source.versionNumber < target.versionNumber) {
        serverParts.push(buildVersionSnapshotSourcePart(versionId, sourceRef));
      }
    }
    const inheritedIds = forkSource && forkSourceId
      ? readInstructionDossierIds(forkSource.uiParts, forkSourceId)
      : readInstructionDossierIds(target?.uiParts, versionId);
    if (inheritedIds.length > 0) serverParts.push(buildInstructionDossierPart(versionId, inheritedIds));
    const designPlan = designPlanFromExactVersion(versionId, target, forkSource);
    if (designPlan) serverParts.push(buildVersionDesignPlanPart(versionId, designPlan));
    // L4 PR G: the replaced message's sketch receipt, checked again against the repaired files.
    const sketchReceipt = refreshSketchReceiptPart(target?.uiParts, filesJson);
    const boundReceipt = sketchReceipt ? stampSketchReceiptBasis([sketchReceipt], versionId, filesJson)?.[0] : null;
    if (boundReceipt) serverParts.push(boundReceipt);
    // The version's message_id moves to the repair response. Keep its original
    // customer turn reachable, even after several repairs or an intervening sibling.
    const orderSource = target?.messageId ? target : forkSource;
    const orderVersionId = target?.messageId ? versionId : forkSourceId;
    if (orderVersionId && orderSource?.messageId) {
      const origin = readVersionOrderOrigin(orderSource.uiParts, orderVersionId)
        ?? { versionId: orderVersionId, messageId: orderSource.messageId };
      serverParts.push(buildVersionOrderOriginPart(versionId, origin));
    }
    const messageId = uuid();
    await tx.insert(engineMessages).values({
      id: messageId,
      chatId,
      role: "assistant",
      content,
      uiParts: serverParts.length > 0
        ? [...(Array.isArray(uiParts) ? uiParts : []), ...serverParts]
        : Array.isArray(uiParts) ? uiParts : null,
      tokenCount: tokenCount ?? null,
      thinking: typeof thinking === "string" && thinking.length > 0 ? thinking : null,
    });
    const result = await tx
      .update(engineVersions)
      .set({
        filesJson,
        previewUrl: null,
        repairedFilesJson: null,
        repairAvailableAt: null,
        messageId,
        releaseState: "draft" as EngineVersionReleaseState,
        verificationState: "pending" as EngineVersionVerificationState,
        verificationSummary: null,
        promotedAt: null,
        ...(backfillJson !== null
          ? {
              selectedDossierEnvKeys: sql`COALESCE(${engineVersions.selectedDossierEnvKeys}, ${backfillJson}::jsonb)`,
            }
          : {}),
      })
      .where(and(eq(engineVersions.id, versionId), eq(engineVersions.chatId, chatId)));
    if ((result.rowCount ?? 0) === 0) {
      throw new Error("Version not found for chat.");
    }

    const verRows = await tx
      .select()
      .from(engineVersions)
      .where(and(eq(engineVersions.id, versionId), eq(engineVersions.chatId, chatId)))
      .limit(1);
    const registryParts = rebindVersionRegistrySourceParts(
      target?.uiParts, versionId, target?.filesRevision ?? null, verRows[0]?.filesRevision ?? null,
    );
    if (registryParts.length) {
      await tx.update(engineMessages).set({
        uiParts: [...(Array.isArray(uiParts) ? uiParts : []), ...serverParts, ...registryParts],
      }).where(and(eq(engineMessages.id, messageId), eq(engineMessages.chatId, chatId)));
    }
    const msgRows = await tx.select().from(engineMessages).where(eq(engineMessages.id, messageId)).limit(1);
    return {
      message: toRow(msgRows[0]) as unknown as Message,
      version: toRow(verRows[0]) as unknown as Version,
    };
  });
}

export async function createDraftVersion(
  chatId: string,
  messageId: string | null,
  filesJson: string,
  previewUrl?: string,
  lifecycle?: {
    stage?: "design" | "integrations";
    parentVersionId?: string | null;
    /** Provenance marker, e.g. "imported_repo" for verbatim v0-template imports. */
    editKind?: string | null;
    /**
     * The customer's own files (a ZIP or GitHub import, never a template or
     * campaign import): the version gets its own record of a customer save.
     */
    customerFiles?: boolean;
    /**
     * Selected dossiers' declared env keys — copied from the parent version by
     * the deterministic F3 fork so the row carries the same preview env
     * contract as its F2 base (the mock-seed itself only runs in F2/design).
     */
    selectedDossierEnvKeys?: string[] | null;
  },
): Promise<Version> {
  const params = {
    chatId,
    messageId,
    filesJson,
    previewUrl,
    lifecycleStage: lifecycle?.stage,
    parentVersionId: lifecycle?.parentVersionId,
    editKind: lifecycle?.editKind,
    customerFiles: lifecycle?.customerFiles === true,
    selectedDossierEnvKeys: lifecycle?.selectedDossierEnvKeys,
  };
  // A fork carries its parent's record of a customer save, and the customer's
  // import writes its own, in the same transaction as the new row, never one
  // without the other.
  return params.parentVersionId || params.customerFiles
    ? db.transaction((tx) => insertDraftVersionRow(tx as unknown as typeof db, params))
    : insertDraftVersionRow(db, params);
}

export async function getLatestVersion(chatId: string): Promise<Version | null> {
  const rows = await db
    .select()
    .from(engineVersions)
    .where(eq(engineVersions.chatId, chatId))
    .orderBy(desc(engineVersions.versionNumber))
    .limit(1);
  return rows.length > 0 ? (toRow(rows[0]) as unknown as Version) : null;
}

export type ServerPostcheckTarget = {
  chat: { id: string; project_id: string };
  version: Version;
  userId: string;
  sessionId: string | null;
  hasBilling: boolean;
  quickCampaign?: boolean;
  imported: boolean;
  latest: boolean;
};
/** Persisted identity only: never synthesize a Request or an anonymous paying owner. */
export async function getServerPostcheckTarget(chatId: string, versionId: string): Promise<ServerPostcheckTarget | null> {
  const rows = await db.select({ version: engineVersions, projectId: appProjects.id,
    userId: appProjects.user_id, sessionId: appProjects.session_id,
    billingId: generationBillings.id,
    campaignPhase: generationBillings.campaign_phase,
    campaignEntitlementId: generationBillings.campaign_entitlement_id,
    priceBreakdown: generationBillings.price_breakdown,
    imported: sql<boolean>`EXISTS (SELECT 1 FROM engine_versions provenance WHERE provenance.chat_id = ${engineVersions.chatId} AND provenance.edit_kind = 'imported_repo')`,
    latest: sql<boolean>`NOT EXISTS (SELECT 1 FROM engine_versions newer WHERE newer.chat_id = ${engineVersions.chatId} AND newer.version_number > ${engineVersions.versionNumber})`,
  }).from(engineVersions).innerJoin(engineChats, eq(engineChats.id, engineVersions.chatId))
    .innerJoin(appProjects, eq(appProjects.id, engineChats.projectId))
    .leftJoin(generationBillings, and(eq(generationBillings.version_id, engineVersions.id), eq(generationBillings.chat_id, engineChats.id)))
    .where(and(eq(engineVersions.id, versionId), eq(engineVersions.chatId, chatId))).limit(1);
  const row = rows[0];
  const sessionId = row?.sessionId?.trim() || null;
  const userId = row?.userId?.trim() || (sessionId ? `guest:${sessionId}` : null);
  if (!row || !userId || userId === "guest:" || typeof row.imported !== "boolean" || typeof row.latest !== "boolean") return null;
  const quickCampaign = Boolean(readQuickBuilderBillingEntitlementId(row));
  return { chat: { id: chatId, project_id: row.projectId }, version: toRow(row.version) as unknown as Version,
    userId, sessionId, hasBilling: !!row.billingId, imported: row.imported && !quickCampaign, latest: row.latest,
    ...(quickCampaign && { quickCampaign }) };
}

/**
 * Latest version_number per chat FIRST. Walk past unknown/not-due rows before filling the small batch.
 * Unscoped selection is the scheduled route and applies its restart gate; a scoped builder wake does not
 * unless `options.scheduled` says so.
 */
export async function listServerPostcheckCandidates(limit: number, deadlineEpochMs: number,
  scope?: { chatId: string; versionId: string }, options?: { scheduled?: boolean },
): Promise<Array<{ chatId: string; versionId: string }>> {
  const candidates: Array<{ chatId: string; versionId: string }> = [];
  const scheduled = options?.scheduled ?? !scope;
  const take = Math.min(2, Math.max(0, Math.floor(limit)));
  if (!Number.isFinite(deadlineEpochMs) || !take) return candidates;
  if (scope && (!scope.chatId.trim() || !scope.versionId.trim())) return candidates;
  const latest = db.selectDistinctOn([engineVersions.chatId]).from(engineVersions)
    .orderBy(engineVersions.chatId, desc(engineVersions.versionNumber)).as("latest_postcheck_version");
  let cursor: string | undefined;
  while (candidates.length < take && Date.now() < deadlineEpochMs) {
    const now = Date.now();
    const page = await db.select().from(latest).where(and(
      scope ? eq(latest.chatId, scope.chatId) : undefined,
      scope ? eq(latest.id, scope.versionId) : undefined,
      eq(latest.releaseState, "draft"), inArray(latest.verificationState, ["pending", "verifying", "repairing"]), eq(latest.lifecycleStage, "design"),
      isNull(latest.repairedFilesJson),
      or(isNull(latest.editKind), eq(latest.editKind, "imported_repo")),
      gte(latest.createdAt, new Date(now - 7 * 24 * 60 * 60_000)), lte(latest.createdAt, new Date(now - 90_000)),
      cursor ? gt(latest.id, cursor) : undefined,
      sql`NOT EXISTS (SELECT 1 FROM ${engineVersionJobs} job WHERE job.version_id = ${latest.id} AND job.status = 'running' AND job.lease_expires_at > clock_timestamp())`,
    )).orderBy(asc(latest.id)).limit(64);
    if (!page.length || Date.now() >= deadlineEpochMs) break;
    const receipts = await db.select({ id: engineVersionErrorLogs.id, category: engineVersionErrorLogs.category,
      meta: engineVersionErrorLogs.meta, versionId: engineVersionErrorLogs.version_id }).from(engineVersionErrorLogs)
      .where(and(inArray(engineVersionErrorLogs.version_id, page.map(version => version.id)),
        or(eq(engineVersionErrorLogs.category, SERVER_REPAIR_BUDGET_LOG_CATEGORY), like(engineVersionErrorLogs.id, "server-repair-budget:%"))));
    for (const version of page) {
      if (Date.now() >= deadlineEpochMs || candidates.length === take) break;
      if (isCurrentIntegrationMigrationHold({ release_state: version.releaseState, verification_state: version.verificationState,
        verification_summary: version.verificationSummary, files_revision: version.filesRevision })) continue;
      const target = await getServerPostcheckTarget(version.chatId, version.id);
      if (!target?.latest || (!target.imported && !target.hasBilling)) continue;
      // A selection hint only. The new holder must CAS and read back pending before r-authority can proceed.
      const resumable = { ...version, verificationState: "pending" };
      if (isServerPostcheckResumeDue(resumable, receipts.filter(row => row.versionId === version.id), target.imported, Date.now(), scheduled)) {
        candidates.push({ chatId: version.chatId, versionId: version.id });
      }
    }
    cursor = page.at(-1)!.id;
  }
  return candidates;
}

export async function getPreferredVersion(chatId: string): Promise<Version | null> {
  const versions = await getVersionsByChat(chatId);
  return selectPreferredEngineVersion(versions) ?? null;
}

/**
 * True when `versionId` is the chat's preferred head (newest non-failed,
 * non-superseded). Falls back to raw latest when every row is rejected.
 * Quality-gate and server-verify must share this — a failed F3 head must
 * not make the still-usable design version look superseded.
 */
export async function isPreferredHeadVersion(
  chatId: string,
  versionId: string,
): Promise<boolean> {
  const preferred =
    (await getPreferredVersion(chatId).catch(() => null)) ??
    (await getLatestVersion(chatId).catch(() => null));
  return !preferred || preferred.id === versionId;
}

export async function getVersionsByChat(chatId: string): Promise<Version[]> {
  const rows = await db
    .select()
    .from(engineVersions)
    .where(eq(engineVersions.chatId, chatId))
    .orderBy(desc(engineVersions.versionNumber));
  return rows.map((r) => toRow(r) as unknown as Version);
}

/**
 * True when the chat's version history contains an `edit_kind="imported_repo"`
 * row — i.e. the chat started from a verbatim repo import (v0-template from
 * Blob via `POST /api/template`, or ZIP/GitHub via `/api/engine/chats/init`).
 *
 * Canonical detection for "imported repo mode": follow-up orchestration,
 * finalize preflight and export/verify assembly all branch on this signal so
 * an imported repo is edited verbatim instead of being forced through the
 * own-engine scaffold contract (baseline dep pins, scaffold-file injection).
 */
export async function chatHasImportedRepoVersion(chatId: string): Promise<boolean> {
  const rows = await db
    .select({ id: engineVersions.id })
    .from(engineVersions)
    .where(
      and(
        eq(engineVersions.chatId, chatId),
        eq(engineVersions.editKind, "imported_repo"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function getVersionById(versionId: string): Promise<Version | null> {
  const rows = await db
    .select()
    .from(engineVersions)
    .where(eq(engineVersions.id, versionId))
    .limit(1);
  return rows.length > 0 ? (toRow(rows[0]) as unknown as Version) : null;
}
