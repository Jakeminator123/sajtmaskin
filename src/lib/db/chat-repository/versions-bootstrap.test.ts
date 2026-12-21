import { beforeEach, describe, expect, it, vi } from "vitest";
import { readVersionDesignPlan } from "@/lib/builder/design-plan";
import { formatVersionDesignPlan, resolveBuildDesignPlan } from "@/lib/gen/build-spec/design-plan";
import { runQuickEdit } from "@/lib/gen/quick-edit/service";
import { buildVersionOrderOriginPart, readVersionOrderOrigin } from "@/lib/gen/context/version-order-origin";
import { marketDataOrderForVersion } from "@/lib/gen/verify/market-data-order";
import { getTableName, type SQL, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import type { ServerFinalizeBootstrap } from "../services/server-repair-budget";

const state = vi.hoisted(() => ({
  messages: [] as Record<string, unknown>[],
  versions: [] as Record<string, unknown>[],
  receipts: [] as Record<string, unknown>[],
  order: [] as string[],
  revision: "db-generated-revision" as string | null,
  repairRevision: undefined as string | undefined,
  wrongChat: false,
  wrongId: false,
  storedEditKind: null as string | null,
  failReceipt: false,
  conflictReceipt: false,
  versionConflicts: 0,
  versionError: null as Error | null,
  carries: [] as unknown[][],
  failCarry: false,
  /** A version's own record of a customer save (`recordCustomerFilesEdit`), G6. */
  ownRecords: [] as unknown[][],
  failOwnRecord: false,
  /** The record ids written, so a carry finds its bases' records as the SQL does. */
  customerRecords: new Set<string>(),
}));
const eligible = vi.hoisted(() => vi.fn(() => true));
vi.mock("@/lib/gen/verify/server-verify", () => ({ isServerVerifyEligible: eligible }));
vi.mock("../services/version-errors", () => ({ SERVER_REPAIR_BUDGET_LOG_CATEGORY: "server-repair:budget" }));
vi.mock("./version-lifecycle", () => ({ promoteVersion: vi.fn() }));
vi.mock("@/lib/db/chat-repository-pg", async () => ({
  addAssistantMessageAndCreateDraftVersion: (await import("./versions")).addAssistantMessageAndCreateDraftVersion,
  acquireVersionLease: async () => ({ runId: "test-lease" }), releaseVersionLease: async () => true,
  updateVersionPreviewUrl: async () => true,
}));
vi.mock("@/lib/gen/preview/preview-session", () => ({
  tryPatchPreviewSession: async () => ({ ok: true, previewUrl: null }),
}));
vi.mock("../client", () => ({
  dbConfigured: true,
  db: { transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
    const snapshot = { messages: [...state.messages], versions: [...state.versions], receipts: [...state.receipts] };
    const tx = {
      insert: (table: Table) => ({ values: (row: Record<string, unknown>) => {
        if (getTableName(table) === "engine_messages") {
          state.messages.push(row); state.order.push("message");
          return Promise.resolve();
        }
        return { onConflictDoNothing: () => ({ returning: async () => {
          state.order.push("receipt");
          if (state.failReceipt) throw new Error("receipt unavailable");
          if (state.conflictReceipt) return [];
          state.receipts.push(row);
          return [{ id: row.id }];
        } }) };
      } }),
      update: (table: Table) => ({ set: (patch: Record<string, unknown>) => ({ where: async (where: SQL) => {
        if (getTableName(table) === "engine_messages") {
          Object.assign(state.messages.at(-1)!, patch);
          state.order.push("hero");
        }
        if (getTableName(table) === "engine_versions") {
          const [id, chatId] = new PgDialect().sqlToQuery(where).params;
          const index = state.versions.findIndex((v) => v.id === id && v.chatId === chatId);
          if (index < 0) return { rowCount: 0 };
          state.versions[index] = {
            ...state.versions[index], ...patch,
            ...("filesJson" in patch && state.repairRevision && { filesRevision: state.repairRevision }),
          };
          return { rowCount: 1 };
        }
      } }) }),
      execute: async (statement: SQL) => {
        const query = new PgDialect().sqlToQuery(statement);
        if (query.sql.includes("INSERT INTO engine_version_error_logs") && query.sql.includes("v0_version_id")) {
          // F-01: a restore copies its source's gate evidence; no record of a customer save.
          return { rows: [], rowCount: 0 };
        }
        if (query.sql.includes("INSERT INTO engine_version_error_logs") && query.sql.includes("'rootVersionId'")) {
          // SM-202 and SM-232: a restore or quick edit records its source for the repair cap.
          state.order.push("source_receipt");
          return { rows: [], rowCount: 0 };
        }
        if (query.sql.includes("INSERT INTO engine_version_error_logs")) {
          // The carry reads its bases' records; the version's own record reads the version row.
          const own = !query.sql.includes("FROM engine_version_error_logs source");
          state.order.push(own ? "own_record" : "carry");
          if (own ? state.failOwnRecord : state.failCarry) throw new Error(own ? "record unavailable" : "carry unavailable");
          (own ? state.ownRecords : state.carries).push(query.params);
          const [recordId, ...rest] = query.params as string[];
          // Params: own (record id, category, time, version id); carry (record id, chat, version, category, base record ids…).
          if (own || rest.slice(3).some((id) => state.customerRecords.has(id))) state.customerRecords.add(recordId!);
          return { rows: [], rowCount: 0 };
        }
        expect(query.sql).toContain("INSERT INTO engine_versions");
        // Revision must come from DB readback, never INSERT or caller metadata.
        expect(query.sql).not.toContain("files_revision");
        if (state.versionError) throw state.versionError;
        expect(query.sql).toContain("ON CONFLICT (chat_id, version_number) DO NOTHING RETURNING id");
        if (state.versionConflicts-- > 0) {
          state.order.push("version_conflict");
          return { rows: [], rowCount: 0 };
        }
        state.versions.push({ id: state.wrongId ? " " : query.params[0], messageId: query.params[2],
          chatId: state.wrongChat ? "other-chat" : query.params[1],
          filesJson: query.params[4], filesRevision: state.revision, versionNumber: state.versions.length + 1,
          editKind: state.storedEditKind ?? query.params.at(-2) });
        state.order.push("version");
        return { rows: [{ id: query.params[0] }], rowCount: 1 };
      },
      select: () => ({ from: (table: Table) => ({
        where: (where: SQL) => ({ for: async () => {
          // F-01: a restore reads its source locked, by chat and version id.
          if (getTableName(table) !== "engine_versions") return [];
          const [chatId, versionId] = new PgDialect().sqlToQuery(where).params;
          return state.versions.filter((version) => version.chatId === chatId && version.id === versionId);
        }, limit: async () =>
          getTableName(table) === "engine_versions" ? state.versions.slice(-1) : state.messages.slice(-1),
          orderBy: () => ({ limit: async (count: number) => {
            const [chatId] = new PgDialect().sqlToQuery(where).params;
            return state.versions.filter(version => version.chatId === chatId)
              .sort((a, b) => Number(b.versionNumber) - Number(a.versionNumber)).slice(0, count);
          } }),
        }),
        leftJoin: () => ({
          where: (where: SQL) => ({
            limit: () => {
              const rows = async () => {
                const [chatId, versionId] = new PgDialect().sqlToQuery(where).params;
                const version = state.versions.find((v) => v.id === versionId && v.chatId === chatId);
                if (!version) return [];
                const message = state.messages.find((m) =>
                  m.id === version.messageId && m.chatId === chatId && m.role === "assistant",
                );
                return [{
                  uiParts: message?.uiParts ?? null,
                  messageId: version.messageId,
                  lifecycleStage: version.lifecycleStage,
                  parentVersionId: version.parentVersionId,
                  filesRevision: version.filesRevision,
                  versionNumber: version.versionNumber,
                }];
              };
              return Object.assign(rows(), { for: rows });
            },
          }),
        }),
      }) }),
    };
    try { const result = await fn(tx); state.order.push("commit"); return result; }
    catch (error) { Object.assign(state, snapshot); state.order.push("rollback"); throw error; }
  } },
}));

import { addAssistantMessageAndCreateDraftVersion, addAssistantMessageAndUpdateExistingVersion, createDraftVersion, readStoredVersionDesignPlan } from "./versions";
import { systemAutofixEditCheckVersionIds, verifySystemAutofix } from "@/lib/api/engine/chats/system-autofix";

function bootstrap(): ServerFinalizeBootstrap {
  return {
    source: "trusted_new_finalize", scopeId: "original:root", finalize: [],
    buildSpec: { buildIntent: "website", generationMode: "init", changeScope: "redesign",
      scaffoldId: null, routePlanSummary: "", stylePack: "clean", qualityTarget: "standard",
      stage: "design", verificationPolicy: "standard", contextPolicy: "normal",
      referenceCategories: [], forbiddenPatterns: [],
      tokenBudgets: { scaffoldChars: 0, refsChars: 0, systemContextChars: 0 } },
    verifierGatesVerification: false, previewHasBuildBreakingFindings: false,
    willRunQualityGate: true, qualityGatePlanned: true,
    materializeImages: false,
    preflight: { preflightIssues: [], preflightFileCount: 1, finalizedPreviewFileCount: 1,
      previewBlockingReason: null, scaffoldRetry: null, routePlan: null, scaffoldSelection: null,
      previewStart: { canStartPreview: true, primaryPreviewTarget: "preview", shimBlocked: false,
        requiresEnvConfig: false, hasCriticalInstallRisk: false, hasCriticalCodeFailure: false,
        compatibilityPreviewAllowed: false, blockingCategories: [],
        issueCounts: { code_structure_failure: 0, dependency_install_failure: 0, env_config_missing: 0,
          shim_preview_failure: 0, non_blocking_quality_warning: 0 } } },
  };
}
const create = (input = bootstrap(), editKind?: string) => addAssistantMessageAndCreateDraftVersion(
  "chat", "assistant", "[]", { finalizeBootstrap: input, editKind,
    lifecycleStage: input.buildSpec.stage === "integrations" ? "integrations" : "design",
    parentVersionId: input.buildSpec.stage === "integrations" ? "parent-f2" : null },
);
const metadata = () => state.receipts[0].meta as Record<string, unknown>;

beforeEach(() => {
  state.messages = []; state.versions = []; state.receipts = []; state.order = [];
  state.revision = "db-generated-revision"; state.repairRevision = undefined; state.wrongChat = false; state.wrongId = false;
  state.storedEditKind = null; state.failReceipt = false; state.conflictReceipt = false;
  state.versionConflicts = 0; state.versionError = null;
  state.carries = []; state.failCarry = false;
  state.ownRecords = []; state.failOwnRecord = false; state.customerRecords = new Set();
  eligible.mockClear().mockReturnValue(true);
});

describe("atomic trusted new finalize bootstrap", () => {
  it.each([
    { path: "app/page.tsx", find: "Se menyn", replace: "Ring oss", expected: "Ring oss" },
    { path: "app/page.tsx", find: "Se menyn", replace: "Kontakta oss", expected: "Kontakta oss", fileEdit: true },
    { path: "app/page.tsx", find: "100 kr", replace: "110 kr", expected: "Se menyn" },
    { path: "app/besok/page.tsx", find: "Se menyn", replace: "Ring oss", expected: "Se menyn" },
    { path: "app/page.tsx", find: '<a href="/meny">Se menyn</a>', replace: "<p>Drop-in</p>", expected: null },
    { path: "app/page.tsx", find: "Se menyn", replace: "Ring oss", expected: null, dynamic: true },
  ])("saves $path ($find → $replace) and reconciles only the changed homepage action", async ({path, find, replace, expected, fileEdit, dynamic}) => {
    state.revision = "a".repeat(32);
    const source = dynamic ? 'const copy = { cta: "Se menyn" }; export default function Page(){return <a href="/meny">{copy.cta}</a>}' :
      'export default function Page(){return <main><a href="/meny">Se menyn</a><p>100 kr</p></main>}';
    const baseFiles = ["app/page.tsx", "app/besok/page.tsx"].map(path => ({ path, content: source, language: "tsx" }));
    const inputs = { brief: { primaryCallToAction: "Se menyn" }, decisions: [], excludedCapabilities: [], routes: ["/", "/besok"] };
    const originalPlan = resolveBuildDesignPlan({ ...inputs, mode: "init", considerCompositions: true })!;
    const first = await addAssistantMessageAndCreateDraftVersion("chat", "initial", JSON.stringify(baseFiles), { designPlan: originalPlan });
    const sourceRevision = state.revision;
    state.revision = "c".repeat(32);
    const result = await runQuickEdit({ chatId: "chat", baseVersion: first.version, baseFiles, baseFilesRevision: sourceRevision,
      appProjectId: null, ops: [fileEdit ? { kind: "replace_content", path, content: source.replace(find, replace) } :
        { kind: "replace_text", path, find, replace }] });
    if (!result.ok) throw new Error(result.reason);
    const saved = state.versions.find(v => v.id === result.versionId)!;
    expect(JSON.parse(String(saved.filesJson)).find((f: {path:string}) => f.path === path).content).toBe(source.replace(find, replace));
    const child = await readStoredVersionDesignPlan("chat", result.versionId, state.revision);
    expect(child?.primaryAction).toBe(expected);
    expect(child?.composition).toEqual({ ...originalPlan.composition, primaryAction: expected ?? "Keep the action in the saved page, if any." });
    expect(child?.revision === originalPlan.revision).toBe(expected === originalPlan.primaryAction);
    expect(await readStoredVersionDesignPlan("chat", first.version.id, sourceRevision)).toEqual(originalPlan);
    const later = resolveBuildDesignPlan({ ...inputs, priorPlan: child, mode: "followUp", considerCompositions: false });
    expect(later?.revision).toBe(child?.revision);
    expect(formatVersionDesignPlan(later, { inherit: true, currentDecisions: [] })).toContain('"primaryAction": ' + JSON.stringify(expected));
  });
  it("binds the plan to the saved version and retains its exact revision through a quick edit and repair", async () => {
    state.revision = "a".repeat(32);
    const designPlan = {
      revision: "b".repeat(64), origin: "customer" as const, composition: null,
      sectionDecisions: [], excludedCapabilities: ["booking"], site: "Kajkrogen",
      primaryAction: "Se menyn", routes: ["/"], assets: [],
    };
    const first = await addAssistantMessageAndCreateDraftVersion("chat", "initial", "[]", { designPlan });
    const child = await addAssistantMessageAndCreateDraftVersion("chat", "quick edit", "[]", {
      sourceVersionId: first.version.id,
      sourceFilesRevision: state.revision,
    });
    const repaired = await addAssistantMessageAndUpdateExistingVersion("chat", child.version.id, "repair", "[]");
    expect(readVersionDesignPlan(first.message.ui_parts, first.version.id)).toEqual(designPlan);
    expect(readVersionDesignPlan(child.message.ui_parts, first.version.id)).toBeNull();
    expect(readVersionDesignPlan(child.message.ui_parts, child.version.id)).toEqual(designPlan);
    expect(readVersionDesignPlan(repaired.message.ui_parts, child.version.id)).toEqual(designPlan);
  });

  it.each(["exact", "foreign parent", "changed parent files", "wrong requested revision", "unknown parent", "later parent", "non-design parent"])(
    "resolves only the exact deterministic F3 design plan (%s)",
    async (scenario) => {
      state.revision = "a".repeat(32);
      const designPlan = {
        revision: "b".repeat(64), origin: "customer" as const, composition: null,
        sectionDecisions: [], excludedCapabilities: ["booking"], site: "Kajkrogen",
        primaryAction: null, routes: ["/"], assets: [],
      };
      const base = await addAssistantMessageAndCreateDraftVersion("chat", "design", "[]", { designPlan });
      const parent = state.versions.find((record) => record.id === base.version.id)!;
      parent.lifecycleStage = scenario === "non-design parent" ? "integrations" : "design";
      if (scenario === "foreign parent") parent.chatId = "other-chat";
      if (scenario === "changed parent files") parent.filesRevision = "c".repeat(32);
      if (scenario === "later parent") parent.versionNumber = 3;
      const fork = { id: "deterministic-f3", chatId: "chat", messageId: null, lifecycleStage: "integrations",
        parentVersionId: scenario === "unknown parent" ? "unknown" : base.version.id, versionNumber: 2,
        filesRevision: state.revision };
      state.versions.push(fork);
      const requestedRevision = scenario === "wrong requested revision" ? "d".repeat(32) : state.revision;
      const expected = scenario === "exact" ? designPlan : null;
      expect(await readStoredVersionDesignPlan("chat", fork.id, requestedRevision)).toEqual(expected);
      const menuOptions = {
        sourceVersionId: fork.id,
        sourceFilesRevision: requestedRevision,
        acceptedRegistrySource: {
          kind: "ui-recipe", id: "@sajtmaskin/restaurant-menu-tabs", origin: "sajtmaskin", authority: "krav",
          reachedPrompt: true, baseVersionId: fork.id, baseFilesRevision: requestedRevision,
          planRevision: designPlan.revision, route: "/", section: "Meny", resultFile: "app/page.tsx",
          blockFile: "components/blocks/restaurant-menu-tabs.tsx", installedFiles: [], packageVersions: {},
          renderVerification: "pending",
        },
      } satisfies NonNullable<Parameters<typeof addAssistantMessageAndCreateDraftVersion>[3]>;
      if (expected) {
        const accepted = await addAssistantMessageAndCreateDraftVersion("chat", "chosen menu", "[]", menuOptions);
        expect(readVersionDesignPlan(accepted.message.ui_parts, accepted.version.id)).toEqual(expected);
        expect(accepted.message.ui_parts).toContainEqual(expect.objectContaining({
          type: "version-accepted-registry-source", versionId: accepted.version.id, baseVersionId: fork.id,
        }));
        await expect(addAssistantMessageAndCreateDraftVersion("chat", "stale menu", "[]", menuOptions))
          .rejects.toMatchObject({ message: "stale_base_version" });
        state.repairRevision = "e".repeat(32);
        const repaired = await addAssistantMessageAndUpdateExistingVersion("chat", accepted.version.id, "repair menu", "[]");
        expect(repaired.version.id).toBe(accepted.version.id);
        expect(repaired.version.files_revision).toBe(state.repairRevision);
        expect(repaired.message.ui_parts).toContainEqual(expect.objectContaining({
          type: "version-accepted-registry-source", versionId: accepted.version.id,
          filesRevision: state.repairRevision, baseVersionId: fork.id, planRevision: designPlan.revision,
          renderVerification: "pending",
        }));
        state.repairRevision = undefined;
      } else {
        const versionsBefore = state.versions.length;
        await expect(addAssistantMessageAndCreateDraftVersion("chat", "unproved menu", "[]", menuOptions))
          .rejects.toMatchObject({ reason: scenario === "later parent" ? "stale_base_version" : "stale_base_revision" });
        expect(state.versions).toHaveLength(versionsBefore);
      }
      const child = await addAssistantMessageAndCreateDraftVersion("chat", "follow-up", "[]", {
        sourceVersionId: fork.id, sourceFilesRevision: requestedRevision,
      });
      expect(readVersionDesignPlan(child.message.ui_parts, child.version.id)).toEqual(expected);
      if (scenario !== "wrong requested revision") {
        const repaired = await addAssistantMessageAndUpdateExistingVersion("chat", fork.id, "repair", "[]");
        expect(readVersionDesignPlan(repaired.message.ui_parts, fork.id)).toEqual(expected);
      }
    },
  );
  it.each(["ordinary", "contact form"] as const)("preserves the exact source and scope on %s versions through repair", async (kind) => {
    const sourceFilesRevision = "a".repeat(32);
    state.revision = sourceFilesRevision;
    const root = await addAssistantMessageAndCreateDraftVersion("chat", "initial", "[]", {
      instructionDossierSelection: { selectedIds: ["native-video-embed"], removedCapabilities: [] },
    });
    const destination = "klickbara mejlet press@example.org och telefonnumret +46 8 123 45 67";
    const contactFormEdit = kind === "contact form" ? {
      action: "replace" as const, kind: "form" as const, route: "/press", instance: "kontaktformuläret",
      evidence: "Visa " + destination + " i stället för kontaktformuläret på /press.",
      destination, contactLinks: { email: "press@example.org", phone: "+46 8 123 45 67" },
    } : undefined;
    const child = await addAssistantMessageAndCreateDraftVersion("chat", "neutral", "[]", {
      sourceVersionId: root.version.id,
      sourceFilesRevision,
      contactFormEdit,
    });
    const expected = [
      { type: "version-snapshot-source", versionId: child.version.id, sourceVersionId: root.version.id, sourceFilesRevision,
        ...(contactFormEdit && { contactFormEdit }) },
      { type: "version-instruction-dossiers", versionId: child.version.id, dossierIds: ["native-video-embed"] },
    ];
    expect(child.message.ui_parts).toEqual(expected);
    const repaired = await addAssistantMessageAndUpdateExistingVersion("chat", child.version.id, "repair", "[]");
    expect(repaired.message.id).not.toBe(child.message.id);
    expect(repaired.message.ui_parts).toEqual([...expected,
      buildVersionOrderOriginPart(child.version.id, { versionId: child.version.id, messageId: child.message.id }),
    ]);

    const unrelated = await addAssistantMessageAndCreateDraftVersion("other-chat", "new", "[]", {
      sourceVersionId: root.version.id,
      sourceFilesRevision,
    });
    expect(unrelated.message.ui_parts).toBeNull();
  });
  it("omits unprovable snapshot metadata after a source changes, preserving file writes and dossier state", async () => {
    const sourceFilesRevision = "a".repeat(32);
    state.revision = sourceFilesRevision;
    const root = await addAssistantMessageAndCreateDraftVersion("chat", "initial", "[]", {
      instructionDossierSelection: { selectedIds: ["native-video-embed"], removedCapabilities: [] },
    });
    const source = { sourceVersionId: root.version.id, sourceFilesRevision };
    const { version } = await addAssistantMessageAndCreateDraftVersion("chat", "original", "[]", source);
    state.versions[0].filesRevision = "b".repeat(32);
    const raced = await addAssistantMessageAndCreateDraftVersion("chat", "built from A", "[]", source);
    expect(raced.message.ui_parts).toEqual([
      { type: "version-instruction-dossiers", versionId: raced.version.id, dossierIds: ["native-video-embed"] },
    ]);
    const repaired = await addAssistantMessageAndUpdateExistingVersion("chat", version.id, "repair", "[]");
    expect(repaired.message.ui_parts).toEqual([
      { type: "version-instruction-dossiers", versionId: version.id, dossierIds: ["native-video-embed"] },
      buildVersionOrderOriginPart(version.id, { versionId: version.id, messageId: version.message_id! }),
    ]);
  });
  // F5 on #2263: the autofix repair has no sketch input; the writer checks the
  // replaced message's sketch receipt again against the repaired files.
  // N4 on #2263: the receipt names the saved version and the files it checked.
  it("binds a new version's sketch receipt to the saved version and files", async () => {
    const { readSketchBuildReceipt, sketchReceiptPart } = await import("@/lib/gen/verify/sketch-receipt");
    const { sketchReceiptBasis } = await import("@/lib/gen/verify/sketch-receipt-basis.server");
    const receipt = {
      v: 1 as const, preparation: { id: "prep_1", revision: 2, digest: "d1" }, checked: true,
      parts: [], effects: [], functions: [], pinned: [], sourcesDigest: null,
    };
    const filesJson = JSON.stringify([{ path: "app/page.tsx", content: "export default function P(){return null}" }]);
    const built = await addAssistantMessageAndCreateDraftVersion("chat", "built", filesJson, { uiParts: [{ type: "plan" }, sketchReceiptPart(receipt)] });
    expect(readSketchBuildReceipt(built.message.ui_parts)?.basis).toEqual(sketchReceiptBasis(built.version.id, filesJson));
    expect(built.message.ui_parts?.[0]).toEqual({ type: "plan" });
    const plain = await addAssistantMessageAndCreateDraftVersion("chat", "no sketch", filesJson, { uiParts: [{ type: "plan" }] });
    expect(plain.message.ui_parts).toEqual([{ type: "plan" }]);
  });
  it("gives the repaired version a fresh sketch receipt from the replaced message", async () => {
    const { readSketchBuildReceipt, sketchReceiptPart } = await import("@/lib/gen/verify/sketch-receipt");
    const receipt = {
      v: 1 as const, preparation: { id: "prep_1", revision: 2, digest: "d1" }, checked: true,
      parts: [{ id: "p14", kind: "section", title: "Galleri", route: "/", item: null, static: "marked" as const, use: "file_only" as const, deferredBecause: null }],
      effects: [],
      functions: [{ id: "gallery-lightbox", label: "Bildgalleri", use: "file_only" as const, paths: ["components/gallery-lightbox.tsx"] }],
      pinned: [], sourcesDigest: null,
    };
    const { version } = await addAssistantMessageAndCreateDraftVersion("chat", "built", "[]", { uiParts: [sketchReceiptPart(receipt)] });
    const repairedFiles = JSON.stringify([
      { path: "app/page.tsx", content: 'import { GalleryLightbox } from "@/components/gallery-lightbox";\nexport default function Page(){return <GalleryLightbox />}' },
      { path: "components/gallery-lightbox.tsx", content: 'export function GalleryLightbox(){return <div data-sajtmaskin-part="p14" />}' },
    ]);
    const repaired = await addAssistantMessageAndUpdateExistingVersion("chat", version.id, "repair", repairedFiles);
    const { sketchReceiptBasis } = await import("@/lib/gen/verify/sketch-receipt-basis.server");
    expect(readSketchBuildReceipt(repaired.message.ui_parts)).toMatchObject({
      preparation: receipt.preparation, checked: true,
      parts: [expect.objectContaining({ id: "p14", use: "on_page" })],
      functions: [expect.objectContaining({ id: "gallery-lightbox", use: "used" })],
      // N4: bound to the repaired files, not the built ones.
      basis: sketchReceiptBasis(version.id, repairedFiles),
    });
    const plain = await addAssistantMessageAndCreateDraftVersion("chat", "no sketch", "[]");
    const plainRepair = await addAssistantMessageAndUpdateExistingVersion("chat", plain.version.id, "repair", repairedFiles);
    expect(readSketchBuildReceipt(plainRepair.message.ui_parts)).toBeNull();
  });
  it("keeps the original customer order through repeated repairs of a design with no parent", async () => {
    const design = await addAssistantMessageAndCreateDraftVersion("chat", "initial design", "[]");
    const first = await addAssistantMessageAndUpdateExistingVersion("chat", design.version.id, "repair", "[]");
    const second = await addAssistantMessageAndUpdateExistingVersion("chat", design.version.id, "repair again", "[]");
    expect(readVersionOrderOrigin(second.message.ui_parts, design.version.id)).toEqual({
      versionId: design.version.id, messageId: design.message.id,
    });
    const messages = [
      { id: "original-order", role: "user" as const, content: "Show live stock quotes." }, design.message,
      { id: "sibling-order", role: "user" as const, content: "Show only demo stock prices." },
      first.message, second.message,
    ];
    expect(marketDataOrderForVersion(messages, second.version)).toBe("Show live stock quotes");
  });
  it("inherits instructions using the parent only for a deterministic integrations fork", async () => {
    const root = await addAssistantMessageAndCreateDraftVersion("chat", "initial", "[]", {
      instructionDossierSelection: { selectedIds: ["native-video-embed"], removedCapabilities: [] },
    });
    state.versions.push({
      id: "fork",
      chatId: "chat",
      lifecycleStage: "integrations",
      parentVersionId: root.version.id,
      messageId: null,
    });
    const child = await addAssistantMessageAndCreateDraftVersion("chat", "edited", "[]", {
      lifecycleStage: "integrations",
      parentVersionId: root.version.id,
      sourceVersionId: "fork",
    });
    expect(child.message.ui_parts).toEqual([
      { type: "version-instruction-dossiers", versionId: child.version.id, dossierIds: ["native-video-embed"] },
    ]);
  });
  it("atomically records the confirmed source, base and DB-generated child revision on its assistant", async () => {
    const order = { source: { versionId: "v1", filesRevision: "1".repeat(32) },
      base: { versionId: "v2", filesRevision: "2".repeat(32) },
      choice: { kind: "video", placement: "after-title", url: "https://assets.test/hero.mp4" } } as const;
    const write = () => addAssistantMessageAndCreateDraftVersion("chat", "output", "[]", {
      confirmedHeroOrder: order, lifecycleStage: "design",
    });
    state.revision = null;
    await expect(write()).rejects.toThrow(/bind the confirmed/);
    expect(state.messages).toHaveLength(0);
    expect(state.versions).toHaveLength(0);
    state.revision = "c".repeat(32);
    const { version } = await write();
    expect(state.messages[0].uiParts).toEqual([{ type: "confirmed-hero-order", ...order, versionId: version.id, filesRevision: state.revision }]);
    expect(state.order.slice(-4)).toEqual(["message", "version", "hero", "commit"]);
  });
  it("retries only the version allocation while keeping assistant and receipt atomic", async () => {
    state.versionConflicts = 2;
    await create();
    expect(state.messages).toHaveLength(1);
    expect(state.versions).toHaveLength(1);
    expect(state.receipts).toHaveLength(1);
    expect(state.order).toEqual(["message", "version_conflict", "version_conflict", "version", "receipt", "commit"]);
  });

  it("rolls the assistant back after bounded version contention", async () => {
    state.versionConflicts = 3;
    await expect(create()).rejects.toThrow("Could not allocate a draft version");
    expect(state.messages).toEqual([]);
    expect(state.versions).toEqual([]);
    expect(state.receipts).toEqual([]);
    expect(state.order.at(-1)).toBe("rollback");
  });

  it("does not retry unrelated wrapped database failures", async () => {
    state.versionError = new Error("Failed query", { cause: { code: "23503" } });
    await expect(create()).rejects.toBe(state.versionError);
    expect(state.order).toEqual(["message", "rollback"]);
    expect(state.messages).toEqual([]);
  });
  it.each([true, false, undefined])("persists typed materializeImages %s in the existing atomic start receipt", async (choice) => {
    await create({ ...bootstrap(), materializeImages: choice });
    expect(metadata().startPolicy).toMatchObject({ postChecks: { materializeImages: choice === true } });
    expect(state.order).toEqual(["message", "version", "receipt", "commit"]);
    expect(state.receipts).toHaveLength(1);
  });

  it.each(["imported_repo", "quick_edit", "restore"])("image choice never permits %s to bootstrap paid authority", async (editKind) => {
    // F-01: a restore without its source is refused even earlier, before the version is written.
    await expect(create({ ...bootstrap(), materializeImages: true }, editKind)).rejects.toThrow(
      editKind === "restore" ? "Restore requires the source version" : "Only normal finalize",
    );
    expect(state.receipts).toEqual([]);
    expect(state.messages).toEqual([]);
  });
  it("commits message/version/start together with actual DB identity, without lease or model reservation", async () => {
    const result = await create();
    expect(state.order).toEqual(["message", "version", "receipt", "commit"]);
    expect(metadata()).toMatchObject({ chatId: "chat", versionId: result.version.id,
      filesRevision: "db-generated-revision", scopeId: "original:root",
      history: { source: "observed_fixer_calls", finalize: [], consumed: [] } });
    expect(state.receipts).toHaveLength(1);
    expect(eligible).toHaveBeenCalledWith(result.version.id);
  });

  it.each(["write", "conflict"])("rolls back assistant/version on receipt %s failure", async (failure) => {
    state.failReceipt = failure === "write"; state.conflictReceipt = failure === "conflict";
    await expect(create()).rejects.toThrow(failure === "write" ? "receipt unavailable" : "not stored");
    expect(state.messages).toEqual([]); expect(state.versions).toEqual([]); expect(state.receipts).toEqual([]);
    expect(state.order.at(-1)).toBe("rollback");
  });

  it.each(["chat", "id", "revision", "provenance"])("rolls back invalid DB %s", async (invalid) => {
    state.wrongChat = invalid === "chat"; state.wrongId = invalid === "id";
    if (invalid === "revision") state.revision = null;
    if (invalid === "provenance") state.storedEditKind = "quick_edit";
    await expect(create()).rejects.toThrow("bootstrap identity/history");
    expect(state.messages).toEqual([]); expect(state.versions).toEqual([]); expect(state.receipts).toEqual([]);
  });

  it("rejects explicit quick-edit bootstrap and untrusted source", async () => {
    await expect(create(bootstrap(), "quick_edit")).rejects.toThrow("Only normal finalize");
    const input = bootstrap(); Object.assign(input, { source: "manual" });
    await expect(create(input)).rejects.toThrow("bootstrap identity/history");
    expect(state.receipts).toEqual([]); expect(state.messages).toEqual([]);
  });

  it.each([undefined, "quick_edit"])("does not bootstrap a generic/manual writer (%s)", async (editKind) => {
    await addAssistantMessageAndCreateDraftVersion("chat", "manual", "[]", { editKind });
    expect(state.order).toEqual(["message", "version", "commit"]);
    expect(state.receipts).toEqual([]); expect(eligible).not.toHaveBeenCalled();
  });

  it("keeps normal F2 post-check and preview intent despite server-verify skip", async () => {
    await create();
    expect(metadata().startPolicy).toMatchObject({ stage: "design",
      serverVerify: { run: false, reason: "design_preview_skip_verify" },
      postChecks: { willRunQualityGate: true, qualityGatePlanned: true },
      preview: { canStartPreview: true, hasBuildBreakingFindings: false } });
  });

  // SM-201, the rests (b) and (c) on #2244: a customer's save on a base stays
  // with the version built on it, in the transaction that inserts it.
  it("carries a customer save from the source and the fork parent in the version's transaction", async () => {
    const root = await addAssistantMessageAndCreateDraftVersion("chat", "initial", "[]");
    expect(state.carries).toEqual([]);
    state.order = [];
    const child = await addAssistantMessageAndCreateDraftVersion("chat", "follow-up", "[]", {
      lifecycleStage: "integrations", parentVersionId: "parent-f2", sourceVersionId: root.version.id,
    });
    expect(state.order).toEqual(["message", "version", "carry", "commit"]);
    expect(state.carries).toHaveLength(1);
    expect(state.carries[0]).toEqual(expect.arrayContaining([
      `customer-files-edit:${child.version.id}`, "chat", child.version.id,
      `customer-files-edit:${root.version.id}`, "customer-files-edit:parent-f2",
    ]));
  });

  it("rolls the new version back when the carry cannot be written", async () => {
    const root = await addAssistantMessageAndCreateDraftVersion("chat", "initial", "[]");
    state.failCarry = true;
    await expect(addAssistantMessageAndCreateDraftVersion("chat", "follow-up", "[]", { sourceVersionId: root.version.id }))
      .rejects.toThrow("carry unavailable");
    expect(state.versions).toHaveLength(1);
    expect(state.messages).toHaveLength(1);
    expect(state.order.at(-1)).toBe("rollback");
  });

  // G6 (the rests after #2249): the customer's import and a quick edit carry the
  // customer's own code, so the version gets its own record, not only what it
  // inherits, in the transaction that inserts it.
  describe("a version with the customer's own code gets its own record (G6)", () => {
    const record = (versionId: string) => `customer-files-edit:${versionId}`;
    const broken = { path: "app/globals.css", content: ":root {\n  --brand: ;\n}\n", language: "css" };
    /** The system autofix's verification of the chat's newest version, with the record read as the route reads it. */
    const systemAutofixFor = (version: { id: string; files_revision: string | null; edit_kind?: string | null;
      parent_version_id?: string | null }) => verifySystemAutofix({
      chatId: "chat", baseVersionId: version.id, latest: version,
      base: { versionId: version.id, filesRevision: version.files_revision, files: [broken] },
      messages: [],
      customerEdited: systemAutofixEditCheckVersionIds(version).some((id) => state.customerRecords.has(record(id))),
    });

    it("a ZIP or GitHub import: the record in the import's own transaction", async () => {
      const imported = await createDraftVersion("chat", null, "[]", undefined, { editKind: "imported_repo", customerFiles: true });
      expect(state.order).toEqual(["version", "own_record", "commit"]);
      expect(state.ownRecords).toEqual([expect.arrayContaining([record(imported.id), "customer-edit:files", imported.id])]);
    });

    it("rolls the import back when its record cannot be written", async () => {
      state.failOwnRecord = true;
      await expect(createDraftVersion("chat", null, "[]", undefined, { editKind: "imported_repo", customerFiles: true }))
        .rejects.toThrow("record unavailable");
      expect(state.versions).toEqual([]);
      expect(state.order.at(-1)).toBe("rollback");
    });

    it("a quick edit: its own record before the carry, in the version's transaction; a restore or a follow-up writes none", async () => {
      const root = await addAssistantMessageAndCreateDraftVersion("chat", "initial", "[]");
      state.order = [];
      const quick = await addAssistantMessageAndCreateDraftVersion("chat", "quick", "[]", {
        editKind: "quick_edit", customerFiles: true, sourceVersionId: root.version.id,
        sourceFilesRevision: root.version.files_revision,
      });
      expect(state.order).toEqual(["message", "version", "own_record", "carry", "source_receipt", "commit"]);
      expect(state.ownRecords).toEqual([expect.arrayContaining([record(quick.version.id), quick.version.id])]);

      await addAssistantMessageAndCreateDraftVersion("chat", "restore", "[]", {
        editKind: "restore", sourceVersionId: root.version.id, sourceFilesRevision: root.version.files_revision,
      });
      await addAssistantMessageAndCreateDraftVersion("chat", "follow-up", "[]", { sourceVersionId: root.version.id });
      expect(state.ownRecords).toHaveLength(1);
    });

    // F5 on #2254: the site-effects toggle saves through the quick-edit lane,
    // but it is our change, so it writes no record and a free system autofix
    // on a follow-up still runs.
    it("the site-effects toggle (a quick edit without the customer's flag) writes no record", async () => {
      const root = await addAssistantMessageAndCreateDraftVersion("chat", "initial", "[]");
      const toggle = await addAssistantMessageAndCreateDraftVersion("chat", "effects", "[]", {
        editKind: "quick_edit", sourceVersionId: root.version.id, sourceFilesRevision: root.version.files_revision,
      });
      expect(state.ownRecords).toEqual([]);
      const onToggle = await addAssistantMessageAndCreateDraftVersion("chat", "follow-up", JSON.stringify([broken]),
        { sourceVersionId: toggle.version.id });
      expect(systemAutofixFor(onToggle.version)).not.toBeNull();
    });

    it("a follow-up on the customer's import is never a verified system autofix; one on a template import still is", async () => {
      const imported = await createDraftVersion("chat", null, "[]", undefined, { editKind: "imported_repo", customerFiles: true });
      const onImport = await addAssistantMessageAndCreateDraftVersion("chat", "follow-up", JSON.stringify([broken]),
        { sourceVersionId: imported.id });
      expect(systemAutofixFor(onImport.version)).toBeNull();

      // A template import's row: the same edit kind without the customer's files.
      const template = await addAssistantMessageAndCreateDraftVersion("chat", "template", "[]", { editKind: "imported_repo" });
      const onTemplate = await addAssistantMessageAndCreateDraftVersion("chat", "follow-up", JSON.stringify([broken]),
        { sourceVersionId: template.version.id });
      expect(systemAutofixFor(onTemplate.version)).not.toBeNull();
    });

    it("a follow-up on a quick edit, and on a restore of it, is never a verified system autofix", async () => {
      const root = await addAssistantMessageAndCreateDraftVersion("chat", "initial", JSON.stringify([broken]));
      expect(systemAutofixFor(root.version)).not.toBeNull();
      const quick = await addAssistantMessageAndCreateDraftVersion("chat", "quick", "[]", {
        editKind: "quick_edit", customerFiles: true, sourceVersionId: root.version.id,
        sourceFilesRevision: root.version.files_revision,
      });
      const onQuick =await addAssistantMessageAndCreateDraftVersion("chat", "follow-up", JSON.stringify([broken]),
        { sourceVersionId: quick.version.id });
      expect(systemAutofixFor(onQuick.version)).toBeNull();

      const restored = await addAssistantMessageAndCreateDraftVersion("chat", "restore", "[]",
        { editKind: "restore", sourceVersionId: quick.version.id, sourceFilesRevision: quick.version.files_revision });
      const onRestore = await addAssistantMessageAndCreateDraftVersion("chat", "follow-up", JSON.stringify([broken]),
        { sourceVersionId: restored.version.id });
      expect(systemAutofixFor(onRestore.version)).toBeNull();
    });
  });

  it.each(["f3", "fast", "blocked", "diagnostic", "not_eligible"])("reuses existing policy for %s with actual version id", async (mode) => {
    const input = bootstrap();
    if (mode === "f3") input.buildSpec.stage = "integrations";
    if (mode === "fast") input.buildSpec.verificationPolicy = "fast";
    if (mode === "diagnostic") input.verifierGatesVerification = true;
    if (mode === "not_eligible") eligible.mockReturnValue(false);
    if (mode === "blocked") {
      input.preflight.previewStart.canStartPreview = false;
      input.preflight.previewStart.primaryPreviewTarget = "none";
      input.preflight.previewStart.blockingCategories = ["code_structure_failure"];
    }
    const result = await create(input);
    const reason = { f3: "policy_match", fast: "fast_policy", blocked: "preview_blocked",
      diagnostic: "diagnostic_only_verification_blocked", not_eligible: "not_eligible" }[mode];
    expect(metadata().startPolicy).toMatchObject({ serverVerify: {
      run: mode === "f3" || mode === "diagnostic", reason,
      ...(mode === "diagnostic" ? { diagnosticOnly: true } : {}),
    } });
    if (mode !== "fast") expect(eligible).toHaveBeenCalledWith(result.version.id);
  });
});
