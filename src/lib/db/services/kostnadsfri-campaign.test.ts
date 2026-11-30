import { describe, expect, it, vi } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { engineVersionErrorLogs, engineVersions, generationBillings, kostnadsfriCampaignEntitlements, kostnadsfriPages } from "@/lib/db/schema";

vi.mock("@/lib/db/client", () => ({ db: {}, dbConfigured: false }));

const {
  activeQuickBuilderCampaignMarker,
  decideKostnadsfriCampaignBenefit,
  getQuickBuilderAvailableSlots,
  hasChangedQuickBuilderFiles,
  resolveKostnadsfriCampaignPhase,
  settleQuickBuilderCampaignSlot,
} = await import("./kostnadsfri-campaign");

describe("resolveKostnadsfriCampaignPhase", () => {
  it("reuses the initial slot for a versionless retry on the bound chat", () => {
    expect(
      resolveKostnadsfriCampaignPhase({
        requestedPhase: "continuation",
        chatId: "chat_1",
        initialChatId: "chat_1",
        initialVersionId: null,
      }),
    ).toBe("initial");
  });

  it("moves the same chat to follow-up after the initial version was claimed", () => {
    expect(
      resolveKostnadsfriCampaignPhase({
        requestedPhase: "continuation",
        chatId: "chat_1",
        initialChatId: "chat_1",
        initialVersionId: "version_1",
      }),
    ).toBe("followup");
  });

  it("does not move an unused or claimed invitation to another chat", () => {
    expect(
      resolveKostnadsfriCampaignPhase({
        requestedPhase: "continuation",
        chatId: "chat_2",
        initialChatId: "chat_1",
        initialVersionId: null,
      }),
    ).toBeNull();
    expect(
      resolveKostnadsfriCampaignPhase({
        requestedPhase: "continuation",
        chatId: "chat_2",
        initialChatId: "chat_1",
        initialVersionId: "version_1",
      }),
    ).toBeNull();
  });
});

describe("decideKostnadsfriCampaignBenefit", () => {
  const reservedInit = {
    phase: "initial" as const,
    versionId: "version_1",
    chatId: "chat_1",
  };

  it("grants follow-up when init completed via marker but entitlement version is still null", () => {
    expect(
      decideKostnadsfriCampaignBenefit({
        entitlementId: "campaign_1",
        requestedPhase: "continuation",
        chatId: "chat_1",
        initialChatId: "chat_1",
        initialVersionId: null,
        followupVersionId: null,
        reservedSlots: [reservedInit],
      }),
    ).toMatchObject({
      needsRestore: true,
      restored: {
        initialChatId: "chat_1",
        initialVersionId: "version_1",
        followupVersionId: null,
      },
      phase: "followup",
      benefit: { entitlementId: "campaign_1", phase: "followup" },
    });
  });

  it("still blocks a second init when the completion marker already reserved that slot", () => {
    expect(
      decideKostnadsfriCampaignBenefit({
        entitlementId: "campaign_1",
        requestedPhase: "initial",
        chatId: "chat_1",
        initialChatId: "chat_1",
        initialVersionId: null,
        followupVersionId: null,
        reservedSlots: [reservedInit],
      }),
    ).toMatchObject({
      needsRestore: true,
      restored: { initialVersionId: "version_1" },
      phase: null,
      benefit: null,
    });
  });

  it("keeps a versionless retry on the bound chat as init when no marker exists", () => {
    expect(
      decideKostnadsfriCampaignBenefit({
        entitlementId: "campaign_1",
        requestedPhase: "continuation",
        chatId: "chat_1",
        initialChatId: "chat_1",
        initialVersionId: null,
        followupVersionId: null,
        reservedSlots: [],
      }),
    ).toMatchObject({
      needsRestore: false,
      phase: "initial",
      benefit: { entitlementId: "campaign_1", phase: "initial" },
    });
  });

  it("does not grant a second follow-up after that slot is reserved", () => {
    expect(
      decideKostnadsfriCampaignBenefit({
        entitlementId: "campaign_1",
        requestedPhase: "continuation",
        chatId: "chat_1",
        initialChatId: "chat_1",
        initialVersionId: "version_1",
        followupVersionId: null,
        reservedSlots: [
          reservedInit,
          { phase: "followup", versionId: "version_2", chatId: "chat_1" },
        ],
      }),
    ).toMatchObject({
      phase: "followup",
      benefit: null,
    });
  });
});

describe("quick builder campaign", () => {
  const marker = { version: 1 as const, projectId: "project", chatId: "chat", initialVersionId: "seed", priorTextEdits: 0,
    expiresAt: Date.now() + 60_000 };
  const realPage = { id: 7, slug: "example-ab", status: "active", extra_data: { quickBuilder: marker } } as Parameters<typeof activeQuickBuilderCampaignMarker>[0];
  const entitlement = { kostnadsfri_page_id: 7, invitation_slug: realPage.slug, project_id: "project",
    initial_chat_id: "chat", initial_version_id: "seed" } as Parameters<typeof activeQuickBuilderCampaignMarker>[1];

  it("validates the live invitation and all stored bindings before offering credits", () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    try {
      expect(activeQuickBuilderCampaignMarker(realPage, entitlement)).toEqual(marker);
      const pgPage = { ...realPage, id: "7" } as unknown as typeof realPage;
      expect(activeQuickBuilderCampaignMarker(pgPage, entitlement)).toEqual(marker);
      expect(activeQuickBuilderCampaignMarker({ ...pgPage, id: "8" } as unknown as typeof realPage, entitlement)).toBeNull();
      for (const invalid of [
        { ...realPage, status: "expired" },
        { ...realPage, expires_at: new Date(0) },
        { ...realPage, extra_data: { quickBuilder: marker, unsubscribedAt: new Date().toISOString() } },
        { ...realPage, extra_data: { quickBuilder: { ...marker, expiresAt: 0 } } },
        { ...realPage, extra_data: { quickBuilder: { ...marker, priorTextEdits: -1 } } },
      ]) expect(activeQuickBuilderCampaignMarker(invalid, entitlement)).toBeNull();
      expect(activeQuickBuilderCampaignMarker(realPage, { ...entitlement, initial_chat_id: "other" })).toBeNull();
      expect(activeQuickBuilderCampaignMarker(realPage, { ...entitlement, initial_version_id: "other" })).toBeNull();
      expect(activeQuickBuilderCampaignMarker(realPage, { ...entitlement, project_id: "other" })).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("offers one slot per completed full version in the seeded chat, including pending settlement", () => {
    const input = { marker, requestedPhase: "continuation" as const, chatId: marker.chatId, reservedSlots: [] };
    expect(getQuickBuilderAvailableSlots(input)).toEqual(["quick_followup_1", "quick_followup_2", "quick_followup_3"]);
    expect(getQuickBuilderAvailableSlots({ ...input, chatId: "another-chat" })).toEqual([]);
    expect(getQuickBuilderAvailableSlots({ ...input, requestedPhase: "initial" })).toEqual([]);

    const completed = getQuickBuilderAvailableSlots(input).map((phase, index) => ({
      phase, chatId: marker.chatId, versionId: `completed-${index + 1}`,
    }));
    expect(getQuickBuilderAvailableSlots({ ...input, reservedSlots: completed.slice(0, 1) })).toEqual(["quick_followup_2", "quick_followup_3"]);
    expect(getQuickBuilderAvailableSlots({ ...input, reservedSlots: completed })).toEqual([]);
  });

  it("subtracts previously consumed text and legacy follow-up from the same invitation allowance", () => {
    const input = { marker: { ...marker, priorTextEdits: 1 }, requestedPhase: "continuation" as const, chatId: marker.chatId, reservedSlots: [] };
    expect(getQuickBuilderAvailableSlots(input)).toEqual(["quick_followup_1", "quick_followup_2"]);
    expect(getQuickBuilderAvailableSlots({ ...input, followupVersionId: "legacy" })).toEqual(["quick_followup_1"]);
    expect(getQuickBuilderAvailableSlots({ ...input, reservedSlots: [{ phase: "followup", versionId: "legacy", chatId: marker.chatId }] }))
      .toEqual(["quick_followup_1"]);
    expect(getQuickBuilderAvailableSlots({ ...input, marker: { ...marker, priorTextEdits: 3 } })).toEqual([]);
  });

  const encode = (files: Array<[string, string]>) => JSON.stringify(files.map(([path, content]) => ({ path, content })));
  const seedFiles = encode([["app/page.tsx", "baseline\n"], ["public/old.svg", "old"]]);
  const changedFiles = encode([["app/page.tsx", "baseline\n"]]);

  it("compares actual final files independently of order, path spelling and CRLF, but counts removed files", () => {
    expect(hasChangedQuickBuilderFiles(seedFiles, encode([["public\\old.svg", "old"], ["./app/page.tsx", "baseline\r\n"]]))).toBe(false);
    expect(hasChangedQuickBuilderFiles(seedFiles, changedFiles)).toBe(true);
    expect(hasChangedQuickBuilderFiles(seedFiles, "invalid")).toBe(false);
  });

  function settlementFixture(options: { verification: string; files?: string; occupied?: string[]; newer?: boolean;
    number?: number; readPrior?: (where: SQL, order: SQL) => unknown[] }) {
    const version = { number: options.number ?? 2, revision: "verified-revision", files: options.files ?? changedFiles,
      release: options.verification === "passed" ? "promoted" : "draft", verification: options.verification,
      editKind: null, projectId: marker.projectId, newer: options.newer ?? false };
    const currentReads: unknown[] = [];
    const chain = (rows: unknown[]) => ({
      innerJoin: () => chain(rows), where: () => chain(rows), orderBy: () => chain(rows), limit: async () => rows,
      for: async () => rows, then: (onFulfilled: (result: unknown[]) => unknown) => Promise.resolve(rows).then(onFulfilled),
    });
    const tx = { select: () => ({ from: (table: unknown) => {
      const readCount = currentReads.filter((value) => value === table).length;
      currentReads.push(table);
      if (table === engineVersions && readCount > 0 && options.readPrior) {
        const { readPrior } = options;
        return { where: (where: SQL) => ({ orderBy: (order: SQL) => ({ limit: async () => readPrior(where, order) }) }) };
      }
      if (table === engineVersions) return chain(readCount === 0 ? [version] : [{ files: seedFiles }]);
      if (table === engineVersionErrorLogs) return chain([]);
      if (table === kostnadsfriCampaignEntitlements) return chain([{ ...entitlement, id: "ent" }]);
      if (table === kostnadsfriPages) return chain([realPage]);
      if (table === generationBillings) return chain((options.occupied ?? []).map(phase => ({ phase, approved: true, versionId: phase, chatId: marker.chatId })));
      throw new Error("Unexpected quick settlement table");
    } }) } as unknown as Parameters<typeof settleQuickBuilderCampaignSlot>[0];
    return { tx, currentReads };
  }

  it("holds the slot while verification is pending, releases on failure or supersession, and approves a later changed pass", async () => {
    const input = { entitlementId: "ent", chatId: marker.chatId, versionId: "new-version", reservedPhase: "quick_followup_1" as const };
    expect(await settleQuickBuilderCampaignSlot(settlementFixture({ verification: "pending" }).tx, input))
      .toEqual({ phase: "quick_followup_1", outcome: "pending" });
    for (const verification of ["failed", "superseded"]) {
      expect(await settleQuickBuilderCampaignSlot(settlementFixture({ verification }).tx, input)).toEqual({ phase: null, outcome: "unapproved" });
    }
    expect(await settleQuickBuilderCampaignSlot(settlementFixture({ verification: "pending", newer: true }).tx, input))
      .toEqual({ phase: null, outcome: "unapproved" });
    expect(await settleQuickBuilderCampaignSlot(settlementFixture({ verification: "passed", files: seedFiles }).tx, input))
      .toEqual({ phase: null, outcome: "unapproved" });
    expect(await settleQuickBuilderCampaignSlot(settlementFixture({ verification: "passed" }).tx, input))
      .toEqual({ phase: "quick_followup_1", outcome: "approved", revision: "verified-revision" });
    const replay = settlementFixture({ verification: "failed" });
    expect(await settleQuickBuilderCampaignSlot(replay.tx, { ...input, approvedRevision: "verified-revision" }))
      .toEqual({ phase: "quick_followup_1", outcome: "approved", revision: "verified-revision" });
    expect(replay.currentReads).toHaveLength(0);
  });

  it("uses a historically approved superseded v2 and its working files as the v3 comparison base", async () => {
    const sqlite = new DatabaseSync(":memory:");
    try {
      sqlite.exec(`
        create table engine_versions (id text, chat_id text, version_number integer, files_json text, release_state text, verification_state text);
        create table generation_billings (version_id text, chat_id text, campaign_entitlement_id text, campaign_phase text, campaign_free_applied integer, price_breakdown text);
      `);
      const insert = sqlite.prepare("insert into engine_versions values (?, 'chat', ?, ?, 'draft', ?)");
      insert.run("seed", 1, seedFiles, "pending");
      insert.run("v2", 2, changedFiles, "superseded");
      sqlite.prepare("insert into generation_billings values ('v2', 'chat', 'ent', 'quick_followup_1', 1, ?)")
        .run(JSON.stringify({ quickBuilderVerifiedRevision: "v2-verified" }));
      const dialect = new PgDialect();
      const readPrior = (where: SQL, order: SQL) => {
        const query = dialect.sqlToQuery(sql`select files_json as files from engine_versions where ${where} order by ${order} limit 1`);
        const bindings = Object.fromEntries(query.params.map((value, index) => [`$${index + 1}`, value as SQLInputValue]));
        return sqlite.prepare(query.sql).all(bindings);
      };
      const input = { entitlementId: "ent", chatId: marker.chatId, versionId: "v3", reservedPhase: "quick_followup_2" as const };
      const settle = (files: string) => settleQuickBuilderCampaignSlot(settlementFixture({ verification: "passed", number: 3, files, readPrior }).tx, input);

      await expect(settle(changedFiles)).resolves.toEqual({ phase: null, outcome: "unapproved" });
      const laterFiles = encode([["app/page.tsx", "manual working edit"]]);
      sqlite.prepare("update engine_versions set files_json = ? where id = 'v2'").run(laterFiles);
      await expect(settle(laterFiles)).resolves.toEqual({ phase: null, outcome: "unapproved" });
      await expect(settle(changedFiles)).resolves.toEqual({
        phase: "quick_followup_2", outcome: "approved", revision: "verified-revision",
      });
    } finally {
      sqlite.close();
    }
  });

  it("reclaims a free slot after a previous failure without taking a held or fourth slot", async () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    try {
      const input = { entitlementId: "ent", chatId: marker.chatId, versionId: "recovered-version", reservedPhase: null };
      const occupied = ["quick_followup_1", "quick_followup_2"];
      expect(await settleQuickBuilderCampaignSlot(settlementFixture({ verification: "passed", occupied }).tx, input))
        .toEqual({ phase: "quick_followup_3", outcome: "approved", revision: "verified-revision" });
      expect(await settleQuickBuilderCampaignSlot(settlementFixture({ verification: "passed", occupied: [...occupied, "quick_followup_3"] }).tx, input))
        .toEqual({ phase: null, outcome: "unapproved" });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
