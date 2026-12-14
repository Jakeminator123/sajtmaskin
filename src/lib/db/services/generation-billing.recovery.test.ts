import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

const execute = vi.hoisted(() => vi.fn());
const insertedValues = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const conflictConfigs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const updatedValues = vi.hoisted(() => [] as Array<Record<string, unknown>>);
/** What the upsert's RETURNING answers, in call order; the projection is kept for the SQL check. */
const upsertAnswers = vi.hoisted(() => [] as Array<Array<{ inserted: boolean }>>);
const returningProjections = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("@/lib/db/client", () => {
  const db: Record<string, unknown> = {
    // The quick campaign's marker is written inside a transaction on the same client.
    transaction: (run: (tx: unknown) => Promise<unknown>) => run(db),
    execute,
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        insertedValues.push(values);
        return {
          onConflictDoNothing: () => Promise.resolve(),
          onConflictDoUpdate: (config: Record<string, unknown>) => {
            conflictConfigs.push(config);
            return Object.assign(Promise.resolve(), {
              returning: (projection: Record<string, unknown>) => {
                returningProjections.push(projection);
                return Promise.resolve(upsertAnswers.shift() ?? []);
              },
            });
          },
        };
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        updatedValues.push(values);
        return {
          where: () => ({
            returning: () => Promise.resolve([{ id: "billing-1" }]),
          }),
        };
      },
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () =>
            Promise.resolve([
              {
                id: "generation",
                markup_basis_points: 28_000,
                usd_to_sek_ore: 1_050,
                sek_per_credit_ore: 300,
                updated_by: null,
                updated_at: new Date("2026-08-12T00:00:00.000Z"),
              },
            ]),
        }),
      }),
    }),
  };
  return { dbConfigured: true, db };
});

vi.mock("./shared", () => ({ assertDbConfigured: vi.fn() }));
// The quick slot is free for this version; its own rules are tested in the campaign's tests.
vi.mock("./kostnadsfri-campaign", () => ({
  shouldWriteQuickBuilderCampaignMarker: vi.fn(async () => true),
  settleQuickBuilderCampaignSlot: vi.fn(),
}));

import { CREDIT_PACKAGE_SEK_PER_CREDIT_ORE } from "@/lib/billing/credit-packages";
import { MODEL_PRICE_VERSION } from "@/lib/billing/model-cost";
import {
  appendGenerationBillingClaimKey,
  establishGenerationBilling,
  getGenerationBillingSettings,
  normalizeGenerationBillingClaimKeys,
  PRICE_TABLE_CONTENT_VERSION,
  reattributeGenerationBillingUsage,
  reconcilePendingGenerationBillings,
} from "./generation-billing";

function renderSql(value: unknown): { sql: string; params: unknown[] } {
  const query = new PgDialect().sqlToQuery(value as never);
  return { sql: query.sql.toLowerCase(), params: query.params };
}

describe("generation billing recovery", () => {
  beforeEach(() => {
    execute.mockReset();
    execute.mockResolvedValue({ rows: [] });
    insertedValues.length = 0;
    conflictConfigs.length = 0;
    updatedValues.length = 0;
    upsertAnswers.length = 0;
    returningProjections.length = 0;
  });

  it("normalizes persisted claim keys to a distinct non-empty list", () => {
    expect(
      normalizeGenerationBillingClaimKeys([" claim-a ", "claim-a", null, "", "claim-b"]),
    ).toEqual(["claim-a", "claim-b"]);
    expect(normalizeGenerationBillingClaimKeys({ claim: "claim-a" })).toEqual([]);
  });

  it("appends a distinct claim key on conflict without replacing frozen pricing", async () => {
    await establishGenerationBilling({
      chatId: "chat-1",
      versionId: "version-1",
      userId: "user-1",
      claimKey: " claim-a ",
    });

    expect(insertedValues[1]).toMatchObject({
      version_id: "version-1",
      status: "pending",
      free_generation_eligible: true,
      claim_keys: ["claim-a"],
      markup_basis_points: 28_000,
    });
    const conflictSet = conflictConfigs[0]?.set as Record<string, unknown>;
    expect(conflictSet).toMatchObject({ status: "pending" });
    expect(conflictSet).not.toHaveProperty("markup_basis_points");
    expect(conflictSet).not.toHaveProperty("usd_to_sek_ore");
    expect(conflictSet).not.toHaveProperty("sek_per_credit_ore");
    expect(conflictSet).not.toHaveProperty("pricing_version");
    expect(conflictSet).not.toHaveProperty("usage_started_at");

    const rendered = renderSql(conflictSet.claim_keys);
    expect(rendered.sql).toContain("jsonb_agg(distinct receipt.value order by receipt.value)");
    expect(rendered.sql).toContain("jsonb_array_elements_text");
    expect(rendered.params).toContain(JSON.stringify(["claim-a"]));
  });

  it("H03 E1: reads and freezes the package credit value when the stored row still holds 300 öre", async () => {
    // Migrationen sätter raden till 300 och ensureSettings skriver aldrig över
    // den. Avräkningen och videopriset får ändå aldrig räkna över paketpriset.
    expect(CREDIT_PACKAGE_SEK_PER_CREDIT_ORE).toBe(100);
    await expect(getGenerationBillingSettings()).resolves.toMatchObject({
      sekPerCreditOre: 100,
      sekPerCredit: 1,
    });

    await establishGenerationBilling({ chatId: "chat-1", versionId: "version-1", userId: "user-1" });
    expect(insertedValues.at(-1)).toMatchObject({
      version_id: "version-1",
      sek_per_credit_ore: 100,
    });
  });

  it("atomically stores both the generation and brief receipts on insert and merges them on retry", async () => {
    await establishGenerationBilling({ chatId: "chat-1", versionId: "version-1", userId: "user-1", claimKey: "generation-claim", claimKeys: ["brief-claim", "generation-claim"] });
    expect(insertedValues[1]?.claim_keys).toEqual(["generation-claim", "brief-claim"]);
    const conflict = renderSql((conflictConfigs[0]?.set as Record<string, unknown>).claim_keys);
    expect(conflict.sql).toContain("jsonb_agg(distinct receipt.value order by receipt.value)");
    expect(conflict.params).toContain(JSON.stringify(["generation-claim", "brief-claim"]));
  });

  it("fills a missing campaign binding on conflict without replacing an existing one", async () => {
    await establishGenerationBilling({
      chatId: "chat-1",
      versionId: "version-1",
      userId: "user-1",
      campaignEntitlementId: "campaign-1",
      campaignPhase: "initial",
    });

    expect(insertedValues[1]).toMatchObject({
      campaign_entitlement_id: "campaign-1",
      campaign_phase: "initial",
    });
    const conflictSet = conflictConfigs[0]?.set as Record<string, unknown>;
    const entitlement = renderSql(conflictSet.campaign_entitlement_id);
    const phase = renderSql(conflictSet.campaign_phase);
    expect(entitlement.sql).toContain("coalesce");
    expect(entitlement.sql).toContain("campaign_entitlement_id");
    expect(entitlement.params).toContain("campaign-1");
    expect(phase.sql).toContain("coalesce");
    expect(phase.sql).toContain("campaign_phase");
    expect(phase.params).toContain("initial");
  });

  it("persists a non-free policy for markerless post-processing", async () => {
    await establishGenerationBilling({
      chatId: "chat-1",
      versionId: "version-historical",
      userId: "user-1",
      freeGenerationEligible: false,
      usageStartsAtNow: true,
    });

    expect(insertedValues[1]).toMatchObject({
      version_id: "version-historical",
      free_generation_eligible: false,
    });
    expect(renderSql(insertedValues[1]?.usage_started_at).sql).toBe("now()");
    const conflictSet = conflictConfigs[0]?.set as Record<string, unknown>;
    expect(conflictSet).not.toHaveProperty("free_generation_eligible");
    expect(conflictSet).not.toHaveProperty("usage_started_at");
  });

  // Ägarbeslut 2026-12-12: a version recovered after our fault.
  it("writes the stream-interruption waiver on a fresh marker and never through a conflict", async () => {
    await establishGenerationBilling({
      chatId: "chat-1",
      versionId: "version-recovered",
      userId: "user-1",
      claimKey: "claim-a",
      interruptedByOurFault: true,
    });

    expect(insertedValues[1]).toMatchObject({
      version_id: "version-recovered",
      free_generation_eligible: false,
      price_breakdown: { streamInterruptionWaived: true },
    });
    // A retry or an in-place repair keeps what the existing marker holds: a
    // paid marker never gains the waiver, a waived one never loses it. The
    // conflict only names its request as the open repair (SM-198).
    const conflictSet = conflictConfigs[0]?.set as Record<string, unknown>;
    const conflictBreakdown = renderSql(conflictSet.price_breakdown);
    expect(conflictBreakdown.sql).toContain("'qualitygateopenrepair'");
    expect(conflictBreakdown.sql).not.toContain("streaminterruptionwaived");
    expect(conflictSet).not.toHaveProperty("free_generation_eligible");
  });

  // SM-198: the stream's commit of a repair in place makes its request the
  // version's open repair, only through the conflict branch: the insert is
  // a new order, whose verdict stops the order itself.
  it("names the committing request as the open repair on a conflict, never on the insert or for markerless post-processing", async () => {
    await establishGenerationBilling({ chatId: "chat-1", versionId: "version-a", userId: "user-1", claimKey: "claim-fix" });

    const [marker] = insertedValues.filter((values) => "version_id" in values);
    expect(marker?.price_breakdown).toEqual({ qualityGateOrder: "open" });
    const conflict = renderSql((conflictConfigs[0]?.set as Record<string, unknown>).price_breakdown);
    expect(conflict.sql).toMatch(
      /coalesce\("generation_billings"\."price_breakdown", '\{\}'::jsonb\) \|\| jsonb_build_object\(\s*'qualitygateopenrepair', jsonb_build_object\('claimkey', \$\d+::text\)\s*\)/,
    );
    expect(conflict.params).toEqual(["claim-fix"]);

    await establishGenerationBilling({
      chatId: "chat-1", versionId: "version-h", userId: "user-1", claimKey: "claim-route", usageStartsAtNow: true, freeGenerationEligible: false,
    });
    await establishGenerationBilling({ chatId: "chat-1", versionId: "version-k", userId: "user-1" });
    expect(conflictConfigs[1]?.set).not.toHaveProperty("price_breakdown");
    expect(conflictConfigs[2]?.set).not.toHaveProperty("price_breakdown");
  });

  // SM-196 (fynd D3 on #2230): the customer's stop of a repair in place
  // closes the request's own open repair and nothing else. An order that is
  // still open keeps its right to a verdict: the conflict never writes
  // `recovered`, and never reads or touches the order's key.
  // SM-231 (PR E): it also notes the stopped request, once, on a marker that
  // is charged now, so a later verdict that waives the version still charges
  // that repair's own usage (the owner's decision 2026-12-12).
  it("SM-196 and SM-231: a customer's stop of a repair in place closes only its open repair and notes the request on a charged marker", async () => {
    await establishGenerationBilling({
      chatId: "chat-1", versionId: "version-stopped", userId: "user-1", claimKey: "claim-fix", recoveredAfterStreamAbort: true,
    });
    const conflict = renderSql((conflictConfigs[0]?.set as Record<string, unknown>).price_breakdown);
    const flat = conflict.sql.replace(/\s+/g, " ");
    expect(flat).toMatch(/^case when "generation_billings"\."free_generation_applied" is not true/);
    expect(flat).toContain(`and "generation_billings"."campaign_entitlement_id" is null`);
    expect(flat).toContain(`("generation_billings"."price_breakdown" ->> 'streaminterruptionwaived') is distinct from 'true'`);
    expect(flat).toContain(`("generation_billings"."price_breakdown" -> 'qualitygatestop') is null`);
    expect(flat).toContain(`@> jsonb_build_array($1::text)`);
    expect(flat).toContain(`then (coalesce("generation_billings"."price_breakdown", '{}'::jsonb) - 'qualitygateopenrepair') || jsonb_build_object(`);
    expect(flat).toContain(`'qualitygatecustomerstoppedrepairs'`);
    expect(flat).toMatch(/else "generation_billings"\."price_breakdown" - 'qualitygateopenrepair' end$/);
    expect(conflict.params).toEqual(["claim-fix", "claim-fix"]);
    expect(conflict.sql).not.toContain("'claimkey'");
    expect(conflict.sql).not.toContain("qualitygateorder");
    expect(conflict.sql).not.toContain("recovered");
  });

  // Granskningsfynd på #2201: the log line counts waived versions, so the
  // marker tells whether this call wrote the waiver. Only the insert does.
  it("answers whether it wrote the waiver: the insert yes, the conflict branch no", async () => {
    upsertAnswers.push([{ inserted: true }], [{ inserted: false }]);
    const target = { chatId: "chat-1", versionId: "version-recovered", userId: "user-1", interruptedByOurFault: true };

    expect(await establishGenerationBilling(target)).toEqual({ streamInterruptionWaived: true });
    expect(await establishGenerationBilling(target)).toEqual({ streamInterruptionWaived: false });
    expect(returningProjections).toHaveLength(2);
    expect(renderSql(returningProjections[0]?.inserted).sql).toBe("(xmax = 0)");
  });

  it("keeps campaign and ordinary markers without the waiver", async () => {
    expect(await establishGenerationBilling({
      chatId: "chat-1",
      versionId: "version-campaign",
      userId: "user-1",
      campaignEntitlementId: "campaign-1",
      campaignPhase: "initial",
      interruptedByOurFault: true,
    })).toEqual({ streamInterruptionWaived: false });
    expect(await establishGenerationBilling({ chatId: "chat-1", versionId: "version-ordinary", userId: "user-1" }))
      .toEqual({ streamInterruptionWaived: false });
    expect(returningProjections).toEqual([]);

    const markers = insertedValues.filter((values) => "version_id" in values);
    expect(markers.map((values) => values.version_id)).toEqual(["version-campaign", "version-ordinary"]);
    for (const values of markers) {
      expect(values.price_breakdown ?? {}).not.toHaveProperty("streamInterruptionWaived");
      expect(values).toMatchObject({ free_generation_eligible: true });
    }
    // D04, fynd F1 on #2210: only the ordinary build order opens its
    // quality-gate verdict, and only the insert does (never a conflict).
    expect(markers[0]).not.toHaveProperty("price_breakdown");
    expect(markers[1]?.price_breakdown).toEqual({ qualityGateOrder: "open" });
    expect(conflictConfigs.every((config) => !("price_breakdown" in (config.set as object)))).toBe(true);
  });

  it("opens no quality-gate order for a waived version or a markerless post-processing marker", async () => {
    upsertAnswers.push([{ inserted: true }]);
    await establishGenerationBilling({ chatId: "chat-1", versionId: "version-recovered", userId: "user-1", interruptedByOurFault: true });
    await establishGenerationBilling({
      chatId: "chat-1", versionId: "version-historical", userId: "user-1", usageStartsAtNow: true, freeGenerationEligible: false,
    });
    const [recovered, historical] = insertedValues.filter((values) => "version_id" in values);
    expect(recovered?.price_breakdown).toEqual({ streamInterruptionWaived: true });
    expect(historical).not.toHaveProperty("price_breakdown");
  });

  // F07 (N2 on #2230): a stream stop that was not our fault closes a new
  // order at the source: the insert writes `recovered`. SM-196: the conflict
  // (a repair in place) leaves the version's order as it is; this test used
  // to lock the conflict closing an open order, which was the fault.
  it("closes the order of a version recovered after a stop that was not our fault, on insert only", async () => {
    await establishGenerationBilling({
      chatId: "chat-1", versionId: "version-stopped", userId: "user-1", recoveredAfterStreamAbort: true,
    });

    const [marker] = insertedValues.filter((values) => "version_id" in values);
    expect(marker?.price_breakdown).toEqual({
      qualityGateOrder: "recovered",
      qualityGateRecoveredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect(marker).toMatchObject({ free_generation_eligible: true });
    const conflict = renderSql((conflictConfigs[0]?.set as Record<string, unknown>).price_breakdown);
    expect(conflict.sql).not.toContain("qualitygateorder");
    expect(conflict.sql).not.toContain("qualitygaterecoveredat");
    expect(conflict.params).toEqual([]);
  });

  it.each([
    ["our fault (the waiver decides)", { interruptedByOurFault: true }, { streamInterruptionWaived: true }],
    ["a campaign marker", { campaignEntitlementId: "campaign-1", campaignPhase: "initial" as const }, undefined],
    ["markerless post-processing", { usageStartsAtNow: true, freeGenerationEligible: false }, undefined],
  ])("never writes `recovered` for %s, and its conflict keeps the breakdown", async (_label, target, breakdown) => {
    upsertAnswers.push([{ inserted: true }]);
    await establishGenerationBilling({
      chatId: "chat-1", versionId: "version-x", userId: "user-1", recoveredAfterStreamAbort: true, ...target,
    });

    const [marker] = insertedValues.filter((values) => "version_id" in values);
    expect(marker?.price_breakdown).toEqual(breakdown);
    const conflictSet = conflictConfigs[0]?.set as Record<string, unknown>;
    if ("interruptedByOurFault" in target) expect(conflictSet).not.toHaveProperty("price_breakdown");
    // SM-196: the conflict only closes the open repair; no marker's order is touched.
    else expect(renderSql(conflictSet.price_breakdown).sql).toBe(`"generation_billings"."price_breakdown" - 'qualitygateopenrepair'`);
  });

  // Granskarbeslut 2026-12-12 på Jakobs uttryckliga delegation: vårt fel ska
  // inte förbruka kundens kampanjförsök. A quick slot's marker gets no waiver,
  // so it carries the mark the campaign guard reads (only on insert, like the waiver).
  it("marks a quick slot's marker for a version our provider cut short, and no other quick marker", async () => {
    const quick = { chatId: "chat-1", userId: "user-1", campaignEntitlementId: "entitlement-1", campaignPhase: "quick_followup_1" as const };
    expect(await establishGenerationBilling({ ...quick, versionId: "version-cut", interruptedByOurFault: true }))
      .toEqual({ streamInterruptionWaived: false });
    await establishGenerationBilling({ ...quick, versionId: "version-whole" });

    const [cut, whole] = insertedValues.filter((values) => "version_id" in values);
    expect(cut).toMatchObject({
      version_id: "version-cut",
      campaign_phase: "quick_followup_1",
      free_generation_eligible: false,
      price_breakdown: { quickBuilderInterruptedByOurFault: true },
    });
    expect(cut?.price_breakdown).not.toHaveProperty("streamInterruptionWaived");
    expect(whole).toMatchObject({ version_id: "version-whole" });
    expect(whole).not.toHaveProperty("price_breakdown");
    expect(conflictConfigs[0]?.set).not.toHaveProperty("price_breakdown");
  });

  it("appends to an existing marker without a creation or pricing-reset path", async () => {
    await appendGenerationBillingClaimKey({
      versionId: "version-historical",
      claimKey: " claim-next ",
    });

    expect(insertedValues).toHaveLength(0);
    expect(updatedValues).toHaveLength(1);
    expect(updatedValues[0]).toMatchObject({ status: "pending" });
    expect(updatedValues[0]).not.toHaveProperty("usage_started_at");
    expect(updatedValues[0]).not.toHaveProperty("free_generation_eligible");
    expect(updatedValues[0]).not.toHaveProperty("markup_basis_points");
    const rendered = renderSql(updatedValues[0]?.claim_keys);
    expect(rendered.sql).toContain("@> jsonb_build_array");
    expect(rendered.params).toContain("claim-next");
  });

  it("marks the row pending before exact, age-independent reattribution", async () => {
    await reattributeGenerationBillingUsage({
      chatId: "chat-1",
      versionId: "version-1",
      claimKeys: ["claim-a", "claim-a", "claim-b"],
    });

    expect(execute).toHaveBeenCalledTimes(2);
    const pending = renderSql(execute.mock.calls[0]?.[0]);
    expect(pending.sql).toContain("update generation_billings");
    expect(pending.sql).toContain("set status = 'pending'");
    expect(pending.params).toContain("version-1");

    const attach = renderSql(execute.mock.calls[1]?.[0]);
    expect(attach.sql).toContain("update llm_usage");
    expect(attach.sql).toContain("version_id is null");
    expect(attach.sql).toContain("meta ->> 'claimkey'");
    expect(attach.sql).not.toContain("minutes");
    expect(attach.params).toContain(JSON.stringify(["claim-a", "claim-b"]));
  });

  it("leaves an attachment failure visible as pending", async () => {
    execute.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(new Error("db unavailable"));

    await expect(
      reattributeGenerationBillingUsage({
        chatId: "chat-1",
        versionId: "version-1",
        claimKeys: ["claim-a"],
      }),
    ).rejects.toThrow("db unavailable");

    const pending = renderSql(execute.mock.calls[0]?.[0]);
    expect(pending.sql).toContain("set status = 'pending'");
  });

  it("recovers a client's separate brief by exact receipt and persisted billing owner, never by session or age", async () => {
    await reattributeGenerationBillingUsage({ chatId: "chat-1", versionId: "version-1", claimKeys: ["generation-claim", "brief-claim"] });
    const attach = renderSql(execute.mock.calls[1]?.[0]);
    expect(attach.sql).toContain("set chat_id =");
    expect(attach.sql).toContain("chat_id is null");
    expect(attach.sql).toContain("phase = 'brief'");
    expect(attach.sql).toContain("user_id = (");
    expect(attach.sql).toContain("select user_id from generation_billings");
    expect(attach.sql).toContain("version_id is null");
    expect(attach.params).toContain(JSON.stringify(["generation-claim", "brief-claim"]));
    expect(attach.sql).not.toContain("session_id");
    expect(attach.sql).not.toContain("minutes");
  });

  it("selects every stored/count mismatch regardless of terminal status", async () => {
    await expect(reconcilePendingGenerationBillings(25)).resolves.toEqual({
      attempted: 0,
      settled: 0,
      failed: 0,
    });

    const candidateQuery = renderSql(execute.mock.calls[0]?.[0]);
    expect(candidateQuery.sql).toContain("gb.llm_calls <>");
    expect(candidateQuery.sql).toContain("count(*)::integer");
    expect(candidateQuery.sql).toContain("gb.usage_started_at is null");
    expect(candidateQuery.sql).toContain("counted.created_at >= gb.usage_started_at");
    expect(candidateQuery.sql).toContain("unattached.version_id is null");
    expect(candidateQuery.sql).toContain("gb.claim_keys");
    expect(candidateQuery.sql).toContain("unattached.chat_id is null");
    expect(candidateQuery.sql).toContain("unattached.phase = 'brief'");
    expect(candidateQuery.sql).toContain("unattached.user_id = gb.user_id");
    expect(candidateQuery.sql).not.toMatch(/status in \([^)]*charged[^)]*\)/);
  });

  // SM-175: a marker that waits only for a model's price is retried on new
  // usage or a changed model in the price table (finding F3 on #2235: the
  // table's content, not `schemaVersion:verifiedAt`).
  it("takes an unpriced marker up again only on new usage or a new price table", async () => {
    await reconcilePendingGenerationBillings(25);
    const candidateQuery = renderSql(execute.mock.calls[0]?.[0]);
    const text = candidateQuery.sql.replace(/\s+/g, " ");
    expect(text).toContain("gb.status in ( 'pending', 'no_usage', 'usage_incomplete', 'campaign_verification_pending' )");
    expect(text).toMatch(
      /gb\.status in \('unpriced', 'needs_reconciliation'\) and \(gb\.price_breakdown ->> 'unpricedatpriceversion'\) is distinct from \$\d+::text/,
    );
    expect(candidateQuery.params).toContain(PRICE_TABLE_CONTENT_VERSION);
    expect(candidateQuery.params).not.toContain(MODEL_PRICE_VERSION);
    // New usage still takes it up: the count and the unattached claim.
    expect(text).toContain("or gb.llm_calls <>");
    expect(text).toContain("or exists ( select 1 from llm_usage unattached");
  });

  // SM-208 (fynd F6 on #2235): a marker whose own cost waits for a model's
  // price is taken up when its own-cost version is not the current table's,
  // whatever its status (a charged marker too), and by no other status rule.
  it("SM-208: takes a marker whose own cost waits for a price up again on a new price table, whatever its status", async () => {
    await reconcilePendingGenerationBillings(25);
    const candidateQuery = renderSql(execute.mock.calls[0]?.[0]);
    const text = candidateQuery.sql.replace(/\s+/g, " ");
    expect(text).toMatch(
      /or \( gb\.price_breakdown -> 'ownCostUnpricedModels' is not null and \(gb\.price_breakdown ->> 'ownCostUnpricedAtPriceVersion'\) is distinct from \$(\d+)::text \)/i,
    );
    const ownCostParam = Number(text.match(/'owncostunpricedatpriceversion'\) is distinct from \$(\d+)::text/)?.[1]);
    expect(candidateQuery.params[ownCostParam - 1]).toBe(PRICE_TABLE_CONTENT_VERSION);
  });
});
