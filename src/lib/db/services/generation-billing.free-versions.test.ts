// @vitest-environment node
/**
 * H25: avräkningen ger kontots tre första färdiga versioner gratis, aldrig fler.
 *
 * Testet kör den riktiga `settleGenerationBilling` mot en databasattrapp i
 * minnet. Attrappen har radlås som hålls till transaktionens slut och
 * skrivningar som andra transaktioner ser först efter commit, och varje sats
 * läser det som är committat när den körs (som READ COMMITTED i Postgres). Varje
 * anrop släpper händelseslingan, så samtidiga avräkningar flätas in i varandra.
 * Det bevisar ordningen lås, räkna, skriv i koden, inte Postgres själv; det gör
 * `scripts/db/generation-billing-settlement.postgres.test.ts` i CI:s
 * Postgres-lane.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName, type SQL, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import priceTable from "@/../config/ai_models/pricing.json";
import { calculateCustomerCharge, MODEL_PRICE_VERSION } from "@/lib/billing/model-cost";
import { FREE_GENERATION_VERSIONS, GENERATION_OVERDRAFT_CREDITS } from "@/lib/credits/pricing";

type Row = Record<string, unknown>;

const fake = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db/client", () => ({ dbConfigured: true, db: fake.db }));
/** The quick campaign's verdict on a slot; only the quick-slot test below reaches it. */
const quickSlot = vi.hoisted(() => vi.fn());
vi.mock("./kostnadsfri-campaign", () => ({
  settleQuickBuilderCampaignSlot: quickSlot,
  shouldWriteQuickBuilderCampaignMarker: vi.fn(),
}));
/** The cap on orders without a version (F07 step 5) has its own tests; here only its place in the admin's transaction. */
const unbilledReopen = vi.hoisted(() =>
  vi.fn(async (_input: unknown, _now?: Date, _executor?: unknown) => ({ released: 0 })));
/**
 * The rows of the caps in `prompt_handoffs`, written here by the caps' own
 * writer's rule (one row per account and run key) and read by the caps' real
 * reader through the fake below. PR E: an `our_fault` stop never writes one.
 */
const handoffs = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const unbilledRecord = vi.hoisted(() => vi.fn(async (input: {
  userId: string; chatId: string; runKey: string; reason: string; kind?: string;
}) => {
  if (handoffs.some((row) => row.user_id === input.userId && row.run_key === input.runKey)) return false;
  handoffs.push({ user_id: input.userId, run_key: input.runKey, reason: input.reason, kind: input.kind,
    source: input.kind === "repeated" ? "f07-repeated-order" : input.kind === "journal" ? "f07-unbilled-journal" : "f07-unbilled-order",
    created_at: new Date() });
  return true;
}));
vi.mock("./unbilled-order-block", async (importOriginal) => ({
  ...await importOriginal<typeof import("./unbilled-order-block")>(),
  reopenUnbilledOrderBuildBlock: unbilledReopen,
  recordUnbilledOrder: unbilledRecord,
}));
/**
 * PR E: the internal guard's counted runs, by its writer's rule (one row per
 * account and run key). The guard's SQL has its own tests.
 */
const ourCostRuns = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("./our-cost-guard", async (importOriginal) => ({
  ...await importOriginal<typeof import("./our-cost-guard")>(),
  recordOurCostRun: async (input: { userId: string; versionId: string; runKey: string; reason: string }) => {
    if (ourCostRuns.some((row) => row.user_id === input.userId && row.run_key === input.runKey)) return false;
    ourCostRuns.push({ user_id: input.userId, version_id: input.versionId, run_key: input.runKey, reason: input.reason,
      created_at: new Date() });
    return true;
  },
}));
/** SM-202: restore groups by version; a version outside any group is alone. The SQL has its own tests. */
const restoreGroups = vi.hoisted(() => new Map<string, string[]>());
vi.mock("./restore-lineage", () => ({
  readRestoreGroupVersionIds: async ({ versionId }: { versionId: string }) => restoreGroups.get(versionId) ?? [versionId],
  RESTORE_SOURCE_LOG_CATEGORY: "restore:source",
}));

const dialect = new PgDialect();
const state = {
  users: new Map<string, Row>(),
  /** generation_billings, nyckel version_id. */
  billings: new Map<string, Row>(),
  usage: [] as Row[],
  transactions: [] as Row[],
  /** engine_versions, nyckel id: bara kvalitetsgrindens läge (D04). */
  versions: new Map<string, Row>(),
  /** deployments: en publicerad version undantas aldrig (D04, fynd 6). */
  deployments: [] as Row[],
  /** Så många avräkningar (låset på hela markören) faller innan nästa går igenom (D04, fynd 5). */
  failSettlementLocks: 0,
  /**
   * Kontot som chattens projekt pekar på (chatt → projekt → användare), när
   * avräkningen inte fått något konto (F07, N5 på #2230). Null: projektet saknar användare.
   */
  chatOwner: null as string | null,
  locks: new Map<string, Promise<void>>(),
  /** Ordningen för lås och räkning per transaktion, för ordningstestet. */
  trace: [] as string[],
};

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function render(condition: SQL | undefined) {
  return condition ? dialect.sqlToQuery(condition) : { sql: "", params: [] as unknown[] };
}

function project(row: Row, projection: Record<string, unknown> | undefined): Row {
  if (!projection) return { ...row };
  return Object.fromEntries(
    Object.entries(projection).map(([key, column]) => [key, row[(column as { name: string }).name]]),
  );
}

function createScope(txId: number) {
  const writes: Array<{ table: string; key: string; changes: Row }> = [];
  const inserts: Row[] = [];
  const held: Array<() => void> = [];

  const view = (table: string, key: string): Row | undefined => {
    const base = table === "users" ? state.users.get(key) : state.billings.get(key);
    if (!base) return undefined;
    return writes
      .filter((write) => write.table === table && write.key === key)
      .reduce<Row>((row, write) => ({ ...row, ...write.changes }), { ...base });
  };

  const heldKeys = new Set<string>();
  const lock = async (key: string) => {
    // A row lock the transaction already holds is held again at once, as in Postgres.
    if (heldKeys.has(key)) return;
    heldKeys.add(key);
    const prior = state.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    state.locks.set(key, prior.then(() => mine));
    await prior;
    held.push(release);
  };

  const read = (table: string, projection: Record<string, unknown> | undefined, condition: SQL) => {
    const { sql, params } = render(condition);
    if (table === "users") {
      const row = view("users", String(params[0]));
      return row ? [project(row, projection)] : [];
    }
    if (table === "llm_usage") return state.usage.filter((row) => row.version_id === params[0]);
    if (table === "engine_versions") {
      const row = state.versions.get(String(params[0]));
      return row && row.chat_id === params[1] ? [project(row, projection)] : [];
    }
    // The settlement's account without a named one: chat → project → user (N5).
    if (table === "engine_chats" && projection && "user" in projection) {
      const owner = state.chatOwner ? view("users", state.chatOwner) : undefined;
      return owner ? [{ user: owner }] : [];
    }
    // The classic campaign's entitlement and chat; no test here grants one.
    if (table === "kostnadsfri_campaign_entitlements" || table === "engine_chats") return [];
    // F2 on #2254: the account's rows of the two caps (never the journal), all inside the window.
    if (table === "prompt_handoffs") {
      return handoffs
        .filter((row) => row.user_id === params[0] && row.source !== "f07-unbilled-journal")
        .map((row) => project(row, projection));
    }
    if (table === "deployments") {
      return state.deployments
        .filter((row) => row.version_id === params[0] && row.status === params[1])
        .map((row) => project(row, projection));
    }
    if (table === "generation_billings") {
      if (projection && "stoppedAt" in projection) {
        // D04, point B: the account's stops that count toward the build block.
        if (!(sql.includes("'qualityGateStop'") && sql.includes("= 'rejected'") && sql.includes("IS NULL"))) {
          throw new Error(`unexpected build-block query: ${sql}`);
        }
        const breakdownOf = (row: Row) => (row.price_breakdown as Row | null) ?? {};
        return [...state.billings.keys()]
          .map((key) => view("generation_billings", key)!)
          .filter((row) => {
            const breakdown = breakdownOf(row);
            return (
              row.user_id === params[0] &&
              breakdown.qualityGateStop === "rejected" &&
              typeof breakdown.qualityGateStoppedAt === "string" &&
              breakdown.qualityGateStoppedAt > String(params[1]) &&
              breakdown.qualityGateBlockReleasedAt == null
            );
          })
          .map((row) => ({ ...project(row, projection), stoppedAt: breakdownOf(row).qualityGateStoppedAt }));
      }
      if (projection && "repairStopBreakdown" in projection) {
        // F07 step 2 (R2): the account's markers with stopped paid repairs.
        if (!(sql.includes("'qualityGateRepairStops'") && sql.includes("IS NOT NULL"))) {
          throw new Error(`unexpected repair-stop query: ${sql}`);
        }
        return [...state.billings.keys()]
          .map((key) => view("generation_billings", key)!)
          .filter((row) => row.user_id === params[0] &&
            ((row.price_breakdown as Row | null) ?? {}).qualityGateRepairStops != null)
          .map((row) => project(row, projection));
      }
      if (projection && "versionId" in projection && "chatId" in projection) {
        // D04, fynd F5a: the account's stops whose settlement never finished,
        // a stopped order or a stopped paid repair (F07 step 2, R2).
        if (!(sql.includes("'qualityGateStop'") && sql.includes("'qualityGateRepairStops'") && sql.includes("IS NOT NULL"))) {
          throw new Error(`unexpected catch-up query: ${sql}`);
        }
        return [...state.billings.keys()]
          .map((key) => view("generation_billings", key)!)
          .filter((row) => {
            const breakdown = (row.price_breakdown as Row | null) ?? {};
            return row.user_id === params[0] && row.status === params[1] &&
              (breakdown.qualityGateStop != null || breakdown.qualityGateRepairStops != null);
          })
          .map((row) => project(row, projection));
      }
      if (projection && "used" in projection) {
        state.trace.push(`count:${txId}`);
        const excluded = sql.includes("<>") ? params[2] : undefined;
        const used = [...state.billings.keys()]
          .map((key) => view("generation_billings", key)!)
          .filter(
            (row) =>
              row.user_id === params[0] &&
              row.free_generation_applied === true &&
              row.version_id !== excluded,
          ).length;
        return [{ used }];
      }
      // SM-202: the repair cap of a restore group reads every member's marker at once.
      if (projection && "priceBreakdown" in projection && params.length > 1 && sql.includes(" or ")) {
        return params.flatMap((id) => {
          const row = view("generation_billings", String(id));
          return row ? [project(row, projection)] : [];
        });
      }
      const row = view("generation_billings", String(params[0]));
      return row ? [project(row, projection)] : [];
    }
    throw new Error(`unexpected read from ${table}`);
  };

  const api = {
    select: (projection?: Record<string, unknown>) => ({
      from: (table: Table) => {
        const name = getTableName(table);
        // The owner lookup joins the project and the user onto the chat.
        const joined = {
          leftJoin: () => joined,
          where: (condition: SQL) => {
            const run = async () => {
              await tick();
              return read(name, projection, condition);
            };
            const query = {
              then: (resolve: (rows: Row[]) => unknown, reject?: (error: unknown) => unknown) =>
                run().then(resolve, reject),
              for: async () => {
                await tick();
                if (name === "generation_billings" && !projection && state.failSettlementLocks > 0) {
                  state.failSettlementLocks -= 1;
                  throw new Error("connection terminated unexpectedly");
                }
                const key = render(condition).params[0];
                state.trace.push(`lock:${name}:${txId}`);
                await lock(`${name}:${String(key)}`);
                return read(name, projection, condition);
              },
            };
            return { ...query, limit: () => query };
          },
        };
        return joined;
      },
    }),
    update: (table: Table) => ({
      set: (changes: Row) => ({
        where: async (condition: SQL) => {
          await tick();
          const name = getTableName(table);
          const key = String(render(condition).params[0]);
          if (name === "users") {
            writes.push({ table: name, key, changes });
            return;
          }
          if (name === "generation_billings") {
            const versionId = [...state.billings.values()].find((row) => row.id === key)?.version_id;
            if (typeof versionId !== "string") throw new Error(`no billing row ${key}`);
            writes.push({ table: name, key: versionId, changes });
            return;
          }
          throw new Error(`unexpected write to ${name}`);
        },
      }),
    }),
    insert: (table: Table) => ({
      values: async (row: Row) => {
        await tick();
        if (getTableName(table) !== "transactions") throw new Error("unexpected insert");
        inserts.push(row);
      },
    }),
    // D04, fynd F1: the promotion's approval of the order (quality-gate-order.ts).
    // One UPDATE that takes the marker's row lock and reads the row again once it has it.
    // SM-198: the same UPDATE closes the open repair, also on an order that is no longer open.
    execute: async (query: SQL) => {
      await tick();
      const { sql, params } = dialect.sqlToQuery(query);
      if (!(sql.includes("UPDATE generation_billings") && sql.includes("->> 'qualityGateOrder' = 'open'") &&
        sql.includes("- 'qualityGateOpenRepair'") && sql.includes("-> 'qualityGateOpenRepair' IS NOT NULL"))) {
        throw new Error(`unexpected statement: ${sql}`);
      }
      // F07 (R1): the customer's own save closes the open order the same way.
      const edited = sql.includes("'edited'");
      const [at, versionId] = params.map(String);
      state.trace.push(`lock:generation_billings:${txId}`);
      await lock(`generation_billings:${versionId}`);
      const row = view("generation_billings", versionId!);
      const breakdown = (row?.price_breakdown as Row | null) ?? null;
      const orderOpen = breakdown?.qualityGateOrder === "open";
      if (!row || !breakdown || (!orderOpen && breakdown.qualityGateOpenRepair == null)) return { rowCount: 0 };
      const { qualityGateOpenRepair: _closed, ...rest } = breakdown;
      writes.push({
        table: "generation_billings",
        key: versionId!,
        changes: {
          price_breakdown: !orderOpen
            ? rest
            : edited
              ? { ...rest, qualityGateOrder: "edited", qualityGateEditedAt: at }
              : { ...rest, qualityGateOrder: "approved", qualityGateApprovedAt: at },
        },
      });
      return { rowCount: 1 };
    },
  };

  return {
    api,
    commit() {
      for (const write of writes) {
        const target = write.table === "users" ? state.users : state.billings;
        target.set(write.key, { ...target.get(write.key), ...write.changes });
      }
      state.transactions.push(...inserts);
    },
    release() {
      for (const release of held.splice(0)) release();
    },
  };
}

let txSeq = 0;
fake.db = {
  select: (projection?: Record<string, unknown>) => createScope(0).api.select(projection),
  transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
    const scope = createScope(++txSeq);
    try {
      const result = await fn(scope.api);
      scope.commit();
      return result;
    } finally {
      scope.release();
    }
  },
};

const billing = await import("./generation-billing");
const order = await import("./quality-gate-order");
const waivedRepair = await import("@/lib/api/engine/chats/waived-version-repair");
const { ourCostBuildBlockResponse, readAccountBuildBlock } = await import("@/lib/credits/quality-gate-build-block");
const { ourCostBuildStartLimit } = await import("./our-cost-guard");
const { qualityGateStopCause } = await import("@/lib/gen/verify/server-verify/quality-gate-outcome");
const { GATE_TOOLING_STOP_CAUSE } = await import("@/lib/gen/verify/gate-code-refusal");

const USER = "user_h25";
const CHAT = "chat_h25";
const COST_MICRO_USD = 1_000_000;
const PRICING = { usdToSekOre: 1_050, markupBasisPoints: 20_000, sekPerCreditOre: 100 };
const EXPECTED_CHARGE = calculateCustomerCharge({ providerCostMicroUsd: COST_MICRO_USD, ...PRICING }).credits;

function seedUser(overrides: Row = {}) {
  state.users.set(USER, {
    id: USER,
    email: "kund@example.test",
    provider: "email",
    diamonds: 100,
    free_generation_available: true,
    free_generation_claimed_version_id: null,
    free_generation_claimed_at: null,
    ...overrides,
  });
}

/** En färdig version: finalize har skrivit markören och modellanropet är loggat. */
function seedVersion(versionId: string, overrides: Row = {}) {
  state.billings.set(versionId, {
    id: `gb_${versionId}`,
    version_id: versionId,
    chat_id: CHAT,
    user_id: USER,
    status: "pending",
    provider_cost_microusd: 0,
    markup_basis_points: PRICING.markupBasisPoints,
    usd_to_sek_ore: PRICING.usdToSekOre,
    sek_per_credit_ore: PRICING.sekPerCreditOre,
    credits_charged: 0,
    free_generation_eligible: true,
    free_generation_applied: false,
    campaign_entitlement_id: null,
    campaign_phase: null,
    campaign_free_applied: false,
    usage_started_at: null,
    llm_calls: 0,
    price_breakdown: null,
    transaction_ids: [],
    created_at: new Date(),
    ...overrides,
  });
  state.usage.push({
    id: `usage_${versionId}`,
    version_id: versionId,
    chat_id: CHAT,
    user_id: USER,
    phase: "codegen",
    provider: "openai",
    model: "h25-test-model",
    input_tokens: 1_000,
    cached_input_tokens: 0,
    cache_write_tokens: 0,
    output_tokens: 100,
    reasoning_tokens: 0,
    cost_microusd: COST_MICRO_USD,
    pricing_version: "h25-test",
    cost_breakdown: { model: "h25-test-model", estimated: false, costUsd: 1 },
    ok: true,
    created_at: new Date("2026-12-07T10:00:00.000Z"),
  });
}

/**
 * A build order's marker as finalize writes it since D04: its quality-gate
 * verdict is open (quality-gate-order.ts). A marker from before has none.
 */
function seedOrder(versionId: string, overrides: Row = {}) {
  seedVersion(versionId, { price_breakdown: { qualityGateOrder: "open" }, ...overrides });
}

const settle = (versionId: string) =>
  billing.settleGenerationBilling({ chatId: CHAT, versionId, userId: USER, isTest: false });
const user = () => state.users.get(USER)!;
const freeRows = () =>
  [...state.billings.values()].filter((row) => row.free_generation_applied === true);
const remaining = () =>
  billing.getRemainingFreeGenerationVersions({
    id: USER,
    free_generation_available: user().free_generation_available as boolean,
  });

function resetState() {
  state.users.clear();
  state.billings.clear();
  state.usage = [];
  state.transactions = [];
  state.versions.clear();
  state.deployments = [];
  state.failSettlementLocks = 0;
  state.chatOwner = null;
  state.locks.clear();
  state.trace = [];
  handoffs.length = 0;
  ourCostRuns.length = 0;
  restoreGroups.clear();
  txSeq = 0;
}

beforeEach(resetState);

describe("H25: kontots tre första färdiga versioner är gratis", () => {
  it("ger bygget och två ändringar gratis, stänger flaggan på den tredje och debiterar den fjärde som vanligt", async () => {
    expect(FREE_GENERATION_VERSIONS).toBe(3);
    expect(EXPECTED_CHARGE).toBeGreaterThan(0);
    seedUser({ diamonds: 100 });
    for (const id of ["v1", "v2", "v3", "v4"]) seedVersion(id);

    for (const id of ["v1", "v2"]) {
      expect(await settle(id)).toMatchObject({
        status: "free_generation",
        creditsCharged: 0,
        creditsAddedThisRun: 0,
        freeGenerationApplied: true,
      });
      // Flaggan står kvar, så grinden släpper in nästa ändring på nollsaldo.
      expect(user()).toMatchObject({
        diamonds: 100,
        free_generation_available: true,
        free_generation_claimed_version_id: id,
      });
    }

    expect(await settle("v3")).toMatchObject({ status: "free_generation", freeGenerationApplied: true });
    expect(user()).toMatchObject({
      diamonds: 100,
      free_generation_available: false,
      free_generation_claimed_version_id: "v3",
    });
    expect(user().free_generation_claimed_at).toBeInstanceOf(Date);

    expect(await settle("v4")).toMatchObject({
      status: "charged",
      creditsCharged: EXPECTED_CHARGE,
      creditsAddedThisRun: EXPECTED_CHARGE,
      balanceAfter: 100 - EXPECTED_CHARGE,
      freeGenerationApplied: false,
    });
    expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE, free_generation_claimed_version_id: "v3" });
    expect(state.transactions).toEqual([
      expect.objectContaining({ type: "generation_usage", amount: -EXPECTED_CHARGE, balance_after: 100 - EXPECTED_CHARGE }),
    ]);
    expect(freeRows().map((row) => row.version_id).sort()).toEqual(["v1", "v2", "v3"]);
  });

  it("visar hur många gratisversioner kontot har kvar", async () => {
    seedUser({ diamonds: 0 });
    for (const id of ["v1", "v2", "v3"]) seedVersion(id);
    expect(await remaining()).toBe(3);
    for (const [id, left] of [["v1", 2], ["v2", 1], ["v3", 0]] as const) {
      await settle(id);
      expect(await remaining()).toBe(left);
    }
  });

  it("debiterar den fjärde versionen exakt som ett konto utan gratisrätt", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("paid");
    const withoutFreeRight = await settle("paid");

    resetState();
    seedUser({ diamonds: 100 });
    for (const id of ["v1", "v2", "v3", "v4"]) seedVersion(id);
    for (const id of ["v1", "v2", "v3"]) await settle(id);
    const fourth = await settle("v4");

    expect(fourth).toMatchObject({
      status: withoutFreeRight.status,
      creditsCharged: withoutFreeRight.creditsCharged,
      creditsAddedThisRun: withoutFreeRight.creditsAddedThisRun,
      balanceAfter: withoutFreeRight.balanceAfter,
    });
  });

  it("ger aldrig fler än tre gratis när fyra färdiga versioner avräknas samtidigt", async () => {
    seedUser({ diamonds: 0 });
    const ids = ["v1", "v2", "v3", "v4"];
    for (const id of ids) seedVersion(id);

    const results = await Promise.all(ids.map(async (id) => ({ id, result: await settle(id) })));

    const free = results.filter(({ result }) => result.freeGenerationApplied);
    const paid = results.filter(({ result }) => !result.freeGenerationApplied);
    expect(free).toHaveLength(3);
    expect(paid).toHaveLength(1);
    for (const { result } of free) {
      expect(result).toMatchObject({ status: "free_generation", creditsCharged: 0 });
    }
    // Saldot var noll: den fjärde går som vanligt högst 10 credits under noll.
    expect(paid[0].result).toMatchObject({
      status: "written_off",
      creditsAddedThisRun: GENERATION_OVERDRAFT_CREDITS,
      creditsWrittenOff: EXPECTED_CHARGE - GENERATION_OVERDRAFT_CREDITS,
      balanceAfter: -GENERATION_OVERDRAFT_CREDITS,
    });
    expect(freeRows()).toHaveLength(3);
    expect(user()).toMatchObject({ diamonds: -GENERATION_OVERDRAFT_CREDITS, free_generation_available: false });
    expect(free.map(({ id }) => id)).toContain(user().free_generation_claimed_version_id);
  });

  it("ger kontots sista plats till exakt en av två samtidiga ändringar", async () => {
    seedUser({ diamonds: 100 });
    for (const id of ["v1", "v2", "v3", "v4"]) seedVersion(id);
    await settle("v1");
    await settle("v2");

    const raced = await Promise.all(["v3", "v4"].map(async (id) => ({ id, result: await settle(id) })));

    expect(raced.filter(({ result }) => result.freeGenerationApplied)).toHaveLength(1);
    expect(raced.find(({ result }) => !result.freeGenerationApplied)?.result).toMatchObject({
      status: "charged",
      creditsCharged: EXPECTED_CHARGE,
    });
    expect(freeRows()).toHaveLength(3);
    expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE, free_generation_available: false });
  });

  it("räknar kontots gratisversioner först när användarraden är låst", async () => {
    seedUser();
    seedVersion("v1");
    await settle("v1");
    const lockUser = state.trace.indexOf("lock:users:1");
    const count = state.trace.indexOf("count:1");
    expect(lockUser).toBeGreaterThanOrEqual(0);
    expect(count).toBeGreaterThan(lockUser);
  });

  it("tar inte en ny plats när en gratis version avräknas igen", async () => {
    seedUser({ diamonds: 0 });
    for (const id of ["v1", "v2"]) seedVersion(id);
    await settle("v1");
    expect(await settle("v1")).toMatchObject({ status: "free_generation", creditsAddedThisRun: 0 });
    expect(await remaining()).toBe(2);
    expect(await settle("v2")).toMatchObject({ status: "free_generation" });
    expect(user()).toMatchObject({ free_generation_available: true, diamonds: 0 });
    expect(await remaining()).toBe(1);
  });

  it("ger inga gratisversioner till ett konto vars flagga redan är stängd", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("v1");

    expect(await settle("v1")).toMatchObject({
      status: "charged",
      creditsCharged: EXPECTED_CHARGE,
      freeGenerationApplied: false,
    });
    expect(user()).toMatchObject({
      free_generation_available: false,
      free_generation_claimed_version_id: null,
    });
    expect(state.trace.some((entry) => entry.startsWith("count:"))).toBe(false);
    expect(await remaining()).toBe(0);
  });

  // Extra hög, kampanjprojekt och reparation får markören
  // `free_generation_eligible = false` (credits-handler.ts och repair/route.ts);
  // planläge, mall och import avräknas aldrig mot en version.
  it("debiterar en ej berättigad version efter gratisbygget utan att den tar en plats", async () => {
    seedUser({ diamonds: 100 });
    seedVersion("v1");
    seedVersion("extra-hog", { free_generation_eligible: false });
    seedVersion("v2");
    seedVersion("v3");
    seedVersion("v4");

    await settle("v1");
    expect(await settle("extra-hog")).toMatchObject({
      status: "charged",
      creditsCharged: EXPECTED_CHARGE,
      freeGenerationApplied: false,
    });
    expect(user()).toMatchObject({ free_generation_available: true, free_generation_claimed_version_id: "v1" });

    expect(await settle("v2")).toMatchObject({ status: "free_generation" });
    expect(await settle("v3")).toMatchObject({ status: "free_generation" });
    expect(await settle("v4")).toMatchObject({ status: "charged" });
    expect(freeRows().map((row) => row.version_id).sort()).toEqual(["v1", "v2", "v3"]);
  });

  it("förbrukar inget när ett bygge misslyckas utan färdig version", async () => {
    seedUser({ diamonds: 0 });
    for (const id of ["v1", "v2", "v3"]) seedVersion(id);
    await settle("v1");

    // Ett misslyckat bygge når aldrig finalize, så ingen markör finns. Sen
    // usage för versionen får inte skapa någon avräkning eller ta en plats.
    expect(
      await billing.settleExistingGenerationBillingIfPresent({ chatId: CHAT, versionId: "failed", userId: USER }),
    ).toBeNull();
    expect(user()).toMatchObject({ free_generation_available: true, free_generation_claimed_version_id: "v1" });
    expect(await remaining()).toBe(2);

    expect(await settle("v2")).toMatchObject({ status: "free_generation" });
    expect(await settle("v3")).toMatchObject({ status: "free_generation" });
    expect(state.transactions).toEqual([]);
  });
});

// Ägarbeslut 2026-12-12: en version som återställts efter att vår leverantör
// eller vår infrastruktur bröt strömmen är ingen färdig version. Den tar ingen
// gratisplats och kunden debiteras inget; leverantörskostnaden står kvar.
describe("en återställd version efter vårt fel", () => {
  /** Markören som `establishGenerationBilling` skriver (generation-billing.recovery.test.ts). */
  const seedRecovered = (versionId: string) =>
    seedVersion(versionId, {
      free_generation_eligible: false,
      price_breakdown: { streamInterruptionWaived: true },
    });
  const providerCost = calculateCustomerCharge({ providerCostMicroUsd: COST_MICRO_USD, ...PRICING });

  it("tar ingen plats och debiterar inget på nollsaldo, och nästa färdiga version får den tredje platsen", async () => {
    seedUser({ diamonds: 0 });
    for (const id of ["v1", "v2"]) seedVersion(id);
    seedRecovered("recovered");
    seedVersion("v3");
    await settle("v1");
    await settle("v2");

    expect(await settle("recovered")).toMatchObject({
      status: billing.STREAM_INTERRUPTED_UNBILLED_STATUS,
      creditsCharged: 0,
      creditsAddedThisRun: 0,
      creditsWrittenOff: 0,
      balanceAfter: 0,
      providerCostMicroUsd: COST_MICRO_USD,
      freeGenerationApplied: false,
    });
    expect(user()).toMatchObject({
      diamonds: 0,
      free_generation_available: true,
      free_generation_claimed_version_id: "v2",
    });
    expect(await remaining()).toBe(1);

    expect(await settle("v3")).toMatchObject({ status: "free_generation", freeGenerationApplied: true });
    expect(user()).toMatchObject({ diamonds: 0, free_generation_available: false, free_generation_claimed_version_id: "v3" });
    expect(freeRows().map((row) => row.version_id).sort()).toEqual(["v1", "v2", "v3"]);
    expect(state.transactions).toEqual([]);
  });

  it("debiterar inget och lämnar saldot orört när kontot saknar gratisplatser, men vår kostnad syns", async () => {
    seedUser({ diamonds: 50, free_generation_available: false });
    seedRecovered("recovered");

    expect(await settle("recovered")).toMatchObject({
      status: billing.STREAM_INTERRUPTED_UNBILLED_STATUS,
      creditsCharged: 0,
      creditsAddedThisRun: 0,
      balanceAfter: 50,
    });
    expect(user()).toMatchObject({ diamonds: 50 });
    expect(state.transactions).toEqual([]);
    expect(state.billings.get("recovered")).toMatchObject({
      credits_charged: 0,
      provider_cost_microusd: COST_MICRO_USD,
      provider_cost_ore: providerCost.providerCostOre,
      billable_ore: providerCost.billableOre,
      free_generation_applied: false,
      price_breakdown: expect.objectContaining({ streamInterruptionWaived: true }),
    });
    expect(providerCost.providerCostOre).toBeGreaterThan(0);
  });

  it("förblir obetald när versionen avräknas igen och när sen usage kommer", async () => {
    seedUser({ diamonds: 0 });
    seedRecovered("recovered");
    await settle("recovered");

    // Sen usage på samma version (verifiering, efterkontroller, reparation).
    state.usage.push({
      ...state.usage.find((row) => row.version_id === "recovered")!,
      id: "usage_recovered_late",
      phase: "verify",
      created_at: new Date("2026-12-07T10:05:00.000Z"),
    });
    for (const result of [
      await billing.settleExistingGenerationBillingIfPresent({ chatId: CHAT, versionId: "recovered", userId: USER }),
      await settle("recovered"),
    ]) {
      expect(result).toMatchObject({
        status: billing.STREAM_INTERRUPTED_UNBILLED_STATUS,
        creditsCharged: 0,
        creditsAddedThisRun: 0,
        balanceAfter: 0,
        providerCostMicroUsd: 2 * COST_MICRO_USD,
        freeGenerationApplied: false,
      });
    }
    expect(state.billings.get("recovered")).toMatchObject({
      llm_calls: 2,
      price_breakdown: expect.objectContaining({ streamInterruptionWaived: true }),
    });
    expect(user()).toMatchObject({ diamonds: 0, free_generation_available: true, free_generation_claimed_version_id: null });
    expect(await remaining()).toBe(3);
    expect(state.transactions).toEqual([]);
  });

  // Ägarbeslut 2026-12-12 («Ska gratis reparationer på en version med
  // undantag ha ett tak?» «ja 2»): bokningen sker under markörens radlås, samma
  // lås som avräkningen tar. En enda bokning svarar gratis eller betald.
  describe("gratis reparationer har ett tak på två", () => {
    const book = (claimKey: string, acceptPaid?: boolean) =>
      billing.bookStreamInterruptionRepair({ versionId: "recovered", chatId: CHAT, claimKey, ...(acceptPaid && { acceptPaid }) });
    const ledger = () => billing.readStreamInterruptionRepairs(state.billings.get("recovered")?.price_breakdown);
    const repairUsage = (claimKey: string) => {
      state.usage.push({
        ...state.usage.find((row) => row.version_id === "recovered")!,
        id: `usage_repair_${claimKey}`,
        phase: "repair",
        meta: { claimKey },
        created_at: new Date("2026-12-07T10:10:00.000Z"),
      });
    };

    it("ger exakt två gratis och skriver inget för den tredje", async () => {
      seedUser({ diamonds: 0 });
      seedRecovered("recovered");
      expect(billing.STREAM_INTERRUPTION_FREE_REPAIRS).toBe(2);

      expect(await book("r1")).toBe("free");
      expect(await book("r2")).toBe("free");
      expect(await book("r3")).toBe("cap_reached");
      expect(ledger()).toEqual({ free: ["r1", "r2"], paid: [] });
      expect(state.billings.get("recovered")).toMatchObject({
        claim_keys: ["r1", "r2"],
        price_breakdown: expect.objectContaining({ streamInterruptionWaived: true }),
      });
    });

    it("låter samma begäran behålla sin bokning", async () => {
      seedUser();
      seedRecovered("recovered");
      expect(await book("r1")).toBe("free");
      expect(await book("r1")).toBe("free");
      expect(await book("r2")).toBe("free");
      expect(await book("r2", true)).toBe("free");
      expect(ledger()).toEqual({ free: ["r1", "r2"], paid: [] });
    });

    it("ger den sista gratisplatsen till exakt en av två samtidiga reparationer", async () => {
      seedUser();
      seedRecovered("recovered");
      await book("r1");

      const raced = await Promise.all([book("r2"), book("r3")]);

      expect(raced.sort()).toEqual(["cap_reached", "free"]);
      expect(ledger().free).toHaveLength(2);
    });

    it("ger aldrig mer än två gratis när fyra reparationer bokas samtidigt", async () => {
      seedUser();
      seedRecovered("recovered");
      const raced = await Promise.all(["r1", "r2", "r3", "r4"].map((key) => book(key)));
      expect(raced.filter((booking) => booking === "free")).toHaveLength(2);
      expect(raced.filter((booking) => booking === "cap_reached")).toHaveLength(2);
    });

    it("lämnar tillbaka en gratisplats vars reparation aldrig körde", async () => {
      seedUser();
      seedRecovered("recovered");
      await book("r1");
      await book("r2");
      await billing.releaseStreamInterruptionRepair({ versionId: "recovered", claimKey: "r2" });
      expect(ledger()).toEqual({ free: ["r1"], paid: [] });
      expect(await book("r3")).toBe("free");
    });

    it("nekar den tredje utan kundens ja och bokar den som betald med ja", async () => {
      seedUser();
      seedRecovered("recovered");
      await book("r1");
      await book("r2");
      expect(await book("r3")).toBe("cap_reached");
      expect(ledger()).toEqual({ free: ["r1", "r2"], paid: [] });
      expect(await book("r3", true)).toBe("paid");
      expect(ledger()).toEqual({ free: ["r1", "r2"], paid: ["r3"] });
    });

    // Granskning P3: förut bokade `paid` utan att se på gratisplatserna, så en
    // plats som lämnats tillbaka mellan två anrop kunde ändå ge en betald.
    it("tar aldrig betalt när en gratisplats är ledig: samma bokning svarar gratis", async () => {
      seedUser();
      seedRecovered("recovered");
      await book("r1");
      await book("r2");
      await billing.releaseStreamInterruptionRepair({ versionId: "recovered", claimKey: "r2" });

      expect(await book("r3", true)).toBe("free");
      expect(ledger()).toEqual({ free: ["r1", "r3"], paid: [] });
    });

    it("ger den sista gratisplatsen till exakt en av en betald och en gratis begäran samtidigt", async () => {
      seedUser();
      seedRecovered("recovered");
      await book("r1");

      const raced = await Promise.all([book("r2", true), book("r3")]);

      expect(raced.filter((booking) => booking === "free")).toHaveLength(1);
      expect(ledger().free).toHaveLength(2);
      expect(ledger().paid.length + raced.filter((booking) => booking === "cap_reached").length).toBe(1);
    });

    it("lämnar tillbaka en betald bokning bara när det begärs", async () => {
      seedUser();
      seedRecovered("recovered");
      await book("r1");
      await book("r2");
      await book("r3", true);

      await billing.releaseStreamInterruptionRepair({ versionId: "recovered", claimKey: "r3" });
      expect(ledger()).toEqual({ free: ["r1", "r2"], paid: ["r3"] });
      await billing.releaseStreamInterruptionRepair({ versionId: "recovered", claimKey: "r3", includePaid: true });
      expect(ledger()).toEqual({ free: ["r1", "r2"], paid: [] });
    });

    it("bokar inget på en version utan undantag eller utan markör", async () => {
      seedUser();
      seedVersion("recovered");
      expect(await book("r1")).toBe("not_waived");
      expect(state.billings.get("recovered")?.price_breakdown).toBeNull();
      expect(
        await billing.bookStreamInterruptionRepair({ versionId: "missing", chatId: CHAT, claimKey: "r1" }),
      ).toBe("not_waived");
    });

    it("bokar inget på en markör i en annan chatt", async () => {
      seedUser();
      seedRecovered("recovered");
      expect(
        await billing.bookStreamInterruptionRepair({ versionId: "recovered", chatId: "another_chat", claimKey: "r1" }),
      ).toBe("not_waived");
      expect(ledger()).toEqual({ free: [], paid: [] });
    });

    it("lämnar en markör som är gratis av annat skäl utan tak", async () => {
      seedUser();
      seedVersion("recovered", {
        free_generation_eligible: false,
        free_generation_applied: true,
        price_breakdown: { streamInterruptionWaived: true },
      });
      expect(await book("r1")).toBe("not_waived");
      expect(ledger()).toEqual({ free: [], paid: [] });
    });

    it("debiterar den tredje reparationen på dess egen usage och lämnar resten obetalt", async () => {
      seedUser({ diamonds: 100 });
      seedRecovered("recovered");
      await settle("recovered");
      await book("r1");
      await book("r2");
      expect(await book("r3")).toBe("cap_reached");
      // With the customer's yes, one booking answers paid.
      expect(await book("r3", true)).toBe("paid");
      for (const key of ["r1", "r2", "r3"]) repairUsage(key);

      const charged = await settle("recovered");

      expect(charged).toMatchObject({
        status: "charged",
        creditsCharged: EXPECTED_CHARGE,
        creditsAddedThisRun: EXPECTED_CHARGE,
        balanceAfter: 100 - EXPECTED_CHARGE,
        providerCostMicroUsd: 4 * COST_MICRO_USD,
        freeGenerationApplied: false,
      });
      expect(state.billings.get("recovered")?.price_breakdown).toMatchObject({
        streamInterruptionWaived: true,
        streamInterruptionRepairs: { free: ["r1", "r2"], paid: ["r3"] },
      });
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE, free_generation_available: true });
      expect(state.transactions).toEqual([
        expect.objectContaining({ type: "generation_usage", amount: -EXPECTED_CHARGE }),
      ]);

      // Settling again, also from late usage, never charges the repair twice.
      expect(await settle("recovered")).toMatchObject({ creditsCharged: EXPECTED_CHARGE, creditsAddedThisRun: 0 });
      expect(
        await billing.settleExistingGenerationBillingIfPresent({ chatId: CHAT, versionId: "recovered", userId: USER }),
      ).toMatchObject({ creditsCharged: EXPECTED_CHARGE, creditsAddedThisRun: 0 });
      expect(state.transactions).toHaveLength(1);
    });

    it("håller de två gratis reparationerna obetalda", async () => {
      seedUser({ diamonds: 0 });
      seedRecovered("recovered");
      await book("r1");
      await book("r2");
      for (const key of ["r1", "r2"]) repairUsage(key);

      expect(await settle("recovered")).toMatchObject({
        status: billing.STREAM_INTERRUPTED_UNBILLED_STATUS,
        creditsCharged: 0,
        balanceAfter: 0,
      });
      expect(state.billings.get("recovered")?.price_breakdown).toMatchObject({
        streamInterruptionRepairs: { free: ["r1", "r2"], paid: [] },
      });
      expect(state.transactions).toEqual([]);
    });

    // Granskning P2/P3: Fixa-knappen, Alinas `request_repair` och den
    // automatiska autofixen går alla genom autofix-strömmen, som skriver över
    // versionen på plats. Här körs strömmens bokning (`bookWaivedVersionRepair`),
    // dess bevakade debitering och avslut mot de riktiga bokning-, återlämnings-
    // och avräkningsfunktionerna.
    describe("autofix på en version med undantag", () => {
      /**
       * How the autofix stream ends (`generation-stream.ts`, `handler.ts`):
       * - `wrote`: the repair wrote the version; the charge settles it.
       * - `our_fault`: our fault cut the stream after a partial version.
       * - `customer_end`: no version for the customer's reason (Avbryt, an
       *   empty or truncated answer): the stream calls its untargeted charge.
       * - `change_not_applied`: the guards reverted the change; no charge.
       * - `provider_fault`: no version, the provider failed: no charge, our-fault row.
       * - `infrastructure_fault`: no version, our network or database failed:
       *   the untargeted charge as before, and the our-fault row.
       * - `answered`: let in by the credit gate, then answered the message as a
       *   question (`generateQaShortCircuitText`) before any build started.
       * - `refused`: refused before the credit gate let it in.
       */
      type Outcome =
        | "wrote" | "our_fault" | "customer_end" | "change_not_applied"
        | "provider_fault" | "infrastructure_fault" | "answered" | "refused";
      let fixedCharges: string[] = [];
      beforeEach(() => {
        fixedCharges = [];
      });
      const autofix = async (claimKey: string, outcome: Outcome, acceptPaid = false) => {
        const booking = await waivedRepair.bookWaivedVersionRepair({
          chatId: CHAT, versionId: "recovered", claimKey, acceptPaid,
        });
        if (booking.kind !== "booked") return booking;
        // The stream's charge: finalize attached the request's usage to the
        // version, then settlement runs (`credits-handler.ts`). Without a
        // version it is the gate's fixed charge; this records only that the
        // wrapper passed it on (what the gate draws is `credits/server.test.ts`).
        const commit = booking.repair.wrapCommit(async (target) => {
          if (target) await settle(target.versionId);
          else fixedCharges.push(claimKey);
        });
        const version = { chatId: CHAT, versionId: "recovered" };
        if (outcome !== "refused") repairUsage(claimKey);
        if (outcome === "wrote") await commit(version);
        if (outcome === "our_fault") await commit({ ...version, interruptedByOurFault: true });
        if (outcome === "provider_fault" || outcome === "infrastructure_fault") booking.repair.noteOurFault();
        if (outcome === "customer_end" || outcome === "infrastructure_fault") await commit();
        await booking.repair.finish({ admitted: outcome !== "refused" });
        return booking;
      };

      it("ger första och andra gratis och nekar den tredje före allt arbete", async () => {
        seedUser({ diamonds: 100 });
        seedRecovered("recovered");
        await settle("recovered");

        for (const key of ["a1", "a2"]) {
          const booking = await autofix(key, "wrote");
          expect(booking).toMatchObject({ kind: "booked", repair: { paid: false } });
          expect(state.billings.get("recovered")).toMatchObject({ credits_charged: 0 });
        }
        const third = await autofix("a3", "wrote");

        expect(third.kind).toBe("refused");
        const response = (third as { response: Response }).response;
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          code: billing.STREAM_INTERRUPTION_REPAIR_CAP_CODE,
          reason: billing.STREAM_INTERRUPTION_REPAIR_CAP_CODE,
          error: billing.STREAM_INTERRUPTION_REPAIR_OFFER_SV,
          notice: billing.STREAM_INTERRUPTION_REPAIR_CAP_SV,
          paidRepairOffer: true,
        });
        expect(ledger()).toEqual({ free: ["a1", "a2"], paid: [] });
        expect(state.billings.get("recovered")?.claim_keys).toEqual(["a1", "a2"]);
        expect(user()).toMatchObject({ diamonds: 100 });
        expect(state.transactions).toEqual([]);
      });

      it("debiterar den tredje på dess egen usage först efter kundens ja", async () => {
        seedUser({ diamonds: 100 });
        seedRecovered("recovered");
        await settle("recovered");
        await autofix("a1", "wrote");
        await autofix("a2", "wrote");

        const paid = await autofix("a3", "wrote", true);

        expect(paid).toMatchObject({ kind: "booked", repair: { paid: true } });
        expect(ledger()).toEqual({ free: ["a1", "a2"], paid: ["a3"] });
        expect(state.billings.get("recovered")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE });
        expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
        expect(state.transactions).toEqual([
          expect.objectContaining({ type: "generation_usage", amount: -EXPECTED_CHARGE }),
        ]);
      });

      it("lämnar tillbaka bokningen bara när vårt fel stoppade reparationen eller grinden aldrig släppte in den", async () => {
        seedUser({ diamonds: 0 });
        seedRecovered("recovered");
        await autofix("a1", "provider_fault");
        await autofix("a2", "infrastructure_fault");
        await autofix("a3", "our_fault");
        await autofix("a4", "refused");
        expect(ledger()).toEqual({ free: [], paid: [] });

        // None of them counted: two free ones are left.
        expect(await autofix("a5", "wrote")).toMatchObject({ kind: "booked" });
        expect(await autofix("a6", "wrote")).toMatchObject({ kind: "booked" });
        expect((await autofix("a7", "wrote")).kind).toBe("refused");
        expect(state.billings.get("recovered")).toMatchObject({ credits_charged: 0 });
        expect(state.transactions).toEqual([]);
      });

      // Granskning P2-1 (samordnarens beslut 2026-12-12): a free repair skips
      // the start requirement, so one that ends without a version for the
      // customer's reason uses its slot. Otherwise a customer at 0 credits
      // could repeat it without end while the fixed charge is refused.
      it("förbrukar gratisplatsen när en kund med saldo 0 avbryter och sedan får ett tomt svar, och erbjuder den tredje", async () => {
        seedUser({ diamonds: 0 });
        seedRecovered("recovered");

        // Avbryt, then an empty answer: both end without a version.
        expect(await autofix("a1", "customer_end")).toMatchObject({ kind: "booked", repair: { paid: false } });
        expect(await autofix("a2", "customer_end")).toMatchObject({ kind: "booked", repair: { paid: false } });
        const third = await autofix("a3", "customer_end");

        expect(third.kind).toBe("refused");
        const response = (third as { response: Response }).response;
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          reason: billing.STREAM_INTERRUPTION_REPAIR_CAP_CODE,
          error: billing.STREAM_INTERRUPTION_REPAIR_OFFER_SV,
          paidRepairOffer: true,
        });
        expect(ledger()).toEqual({ free: ["a1", "a2"], paid: [] });
        expect(state.billings.get("recovered")).toMatchObject({ credits_charged: 0 });
        expect(user()).toMatchObject({ diamonds: 0 });
        expect(state.transactions).toEqual([]);
      });

      // Granskningsfynd F1 på #2201: an autofix that the credit gate let in on
      // a free booking and that answered the message as a question ran a model
      // without a build. It uses its slot like any other admitted turn, so the
      // answers cannot repeat without end on 0 credits.
      it("förbrukar gratisplatsen när turen blev ett svar i stället för ett bygge", async () => {
        seedUser({ diamonds: 0 });
        seedRecovered("recovered");
        expect(await autofix("a1", "answered")).toMatchObject({ kind: "booked", repair: { paid: false } });
        expect(await autofix("a2", "answered")).toMatchObject({ kind: "booked", repair: { paid: false } });
        expect((await autofix("a3", "answered")).kind).toBe("refused");
        expect(ledger()).toEqual({ free: ["a1", "a2"], paid: [] });
        expect(fixedCharges).toEqual([]);
      });

      it("förbrukar gratisplatsen också när vakterna backade hela ändringen", async () => {
        seedUser({ diamonds: 0 });
        seedRecovered("recovered");
        await autofix("a1", "change_not_applied");
        await autofix("a2", "customer_end");
        expect((await autofix("a3", "wrote")).kind).toBe("refused");
        expect(ledger()).toEqual({ free: ["a1", "a2"], paid: [] });
      });

      it("ett leverantörsfel lämnar fortfarande tillbaka platsen, en avbruten reparation gör det inte", async () => {
        seedUser({ diamonds: 0 });
        seedRecovered("recovered");
        await autofix("a1", "customer_end");
        await autofix("a2", "provider_fault");
        expect(ledger()).toEqual({ free: ["a1"], paid: [] });

        expect(await autofix("a3", "wrote")).toMatchObject({ kind: "booked", repair: { paid: false } });
        expect((await autofix("a4", "wrote")).kind).toBe("refused");
        expect(ledger()).toEqual({ free: ["a1", "a3"], paid: [] });
      });

      it("lämnar tillbaka en betald bokning som inte skrev versionen, som förut", async () => {
        seedUser({ diamonds: 100 });
        seedRecovered("recovered");
        await autofix("a1", "wrote");
        await autofix("a2", "wrote");
        await autofix("a3", "customer_end", true);
        expect(ledger()).toEqual({ free: ["a1", "a2"], paid: [] });
        expect(fixedCharges).toEqual(["a3"]);
      });

      it("debiterar inte en betald autofix som vi bröt", async () => {
        seedUser({ diamonds: 100 });
        seedRecovered("recovered");
        await autofix("a1", "wrote");
        await autofix("a2", "wrote");

        await autofix("a3", "our_fault", true);

        expect(ledger()).toEqual({ free: ["a1", "a2"], paid: [] });
        expect(state.billings.get("recovered")).toMatchObject({ credits_charged: 0 });
        expect(user()).toMatchObject({ diamonds: 100 });
        expect(state.transactions).toEqual([]);
      });

      it("räknar den manuella rutten och autofixen mot samma tak", async () => {
        seedUser();
        seedRecovered("recovered");
        expect(await book("route-1")).toBe("free");
        await autofix("a1", "wrote");

        expect((await autofix("a2", "wrote")).kind).toBe("refused");
        expect(await book("route-2")).toBe("cap_reached");
        expect(ledger()).toEqual({ free: ["route-1", "a1"], paid: [] });
      });

      it("lämnar vanliga versioner utan bokning och utan tak, och noterar bara autofixen (F07 steg 2, R2)", async () => {
        seedUser({ diamonds: 100, free_generation_available: false });
        seedVersion("recovered");
        for (const key of ["a1", "a2", "a3"]) {
          expect(await autofix(key, "wrote")).toEqual({ kind: "none", openOrder: false });
        }
        expect(state.billings.get("recovered")?.price_breakdown).toEqual({ qualityGateRepairRequests: ["a1", "a2", "a3"] });
      });

      // The coordinator's decision on fynd F5 (#2231): a repair of a version
      // whose own order is still open belongs to that order.
      it("säger om versionens egen order är öppen, och bara för versionen i den egna chatten", async () => {
        seedUser({ diamonds: 100, free_generation_available: false });
        seedOrder("recovered");
        expect(await autofix("a1", "wrote")).toEqual({ kind: "none", openOrder: true });
        await expect(billing.isQualityGateOrderOpen({ versionId: "recovered", chatId: CHAT })).resolves.toBe(true);
        await expect(billing.isQualityGateOrderOpen({ versionId: "recovered", chatId: "another-chat" })).resolves.toBe(false);
        await expect(billing.isQualityGateOrderOpen({ versionId: "missing", chatId: CHAT })).resolves.toBe(false);
        for (const order of ["approved", "stopped", "edited", "recovered"]) {
          seedOrder("recovered", { price_breakdown: { qualityGateOrder: order } });
          await expect(billing.isQualityGateOrderOpen({ versionId: "recovered", chatId: CHAT })).resolves.toBe(false);
        }
      });
    });
  });

  it("lämnar vanliga versioner som förut, även en icke berättigad på nollsaldo", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("ordinary");
    expect(await settle("ordinary")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
    expect(state.billings.get("ordinary")?.price_breakdown).not.toHaveProperty("streamInterruptionWaived");

    // Utan undantaget räcker inte `free_generation_eligible = false`: kunden
    // debiteras och hamnar under noll.
    resetState();
    seedUser({ diamonds: 0 });
    seedVersion("ineligible", { free_generation_eligible: false });
    expect(await settle("ineligible")).toMatchObject({
      status: "written_off",
      creditsAddedThisRun: GENERATION_OVERDRAFT_CREDITS,
      balanceAfter: -GENERATION_OVERDRAFT_CREDITS,
    });
  });
});

// Granskarbeslut 2026-12-12 på Jakobs uttryckliga delegation: vårt fel ska inte
// förbruka kundens kampanjförsök. A quick slot's marker for a version our
// provider cut short carries the mark (`establishGenerationBilling`); the
// campaign guard reads it after verification released the slot, so the
// settlement that releases it must keep it.
describe("snabbkampanjens plats för en version som vårt fel bröt", () => {
  it("behåller märket när verifieringen släpper platsen, och sätter det aldrig på en annan plats", async () => {
    seedUser({ diamonds: 0 });
    const quick = { free_generation_eligible: false, campaign_entitlement_id: "entitlement-1", campaign_phase: "quick_followup_1" };
    seedVersion("cut", { ...quick, price_breakdown: { quickBuilderInterruptedByOurFault: true } });
    seedVersion("whole", quick);
    quickSlot.mockResolvedValue({ phase: null, outcome: "unapproved" });

    for (const id of ["cut", "whole"]) {
      expect(await settle(id)).toMatchObject({ status: "campaign_verification_unapproved", creditsCharged: 0 });
    }

    expect(state.billings.get("cut")).toMatchObject({
      campaign_entitlement_id: null,
      campaign_phase: null,
      price_breakdown: { quickBuilderEntitlementId: "entitlement-1", quickBuilderInterruptedByOurFault: true },
    });
    expect(state.billings.get("whole")).toMatchObject({ campaign_entitlement_id: null, campaign_phase: null });
    expect(state.billings.get("whole")?.price_breakdown).not.toHaveProperty("quickBuilderInterruptedByOurFault");
    expect(state.transactions).toEqual([]);
  });
});

/// D04 (beslutsdokument 05, 2026-12-12, med Jakobs preciseringar A–D i hans
// meddelande till samordnaren samma dag): en beställning som den obligatoriska
// kvalitetsgrinden slutligt stoppar kostar 0 credits och tar ingen
// gratisversion, exakt en gång, för alltid. Leverantörskostnaden står kvar som
// vår egen kostnad. Tre underkända per konto och rullande dygn spärrar nya
// byggstarter, aldrig återbetalningen.
describe("D04: en version som kvalitetsgrinden slutligt stoppar", () => {
  const REJECTED = billing.QUALITY_GATE_REJECTED_UNBILLED_STATUS;
  const OUR_FAULT = billing.VERIFICATION_FAILED_UNBILLED_STATUS;
  /** The verification owner's settlement after its run ended in a final stop. */
  const settleStop = (versionId: string, verdict: "rejected" | "our_fault" = "rejected") =>
    billing.settleGenerationBilling({ chatId: CHAT, versionId, userId: USER, isTest: false, qualityGateVerdict: verdict });
  const gateRow = (versionId: string, verification_state: string, release_state = "draft") =>
    state.versions.set(versionId, { id: versionId, chat_id: CHAT, verification_state, release_state });
  const refunds = () => state.transactions.filter((row) => row.type === "generation_usage_refund");
  const providerCost = calculateCustomerCharge({ providerCostMicroUsd: COST_MICRO_USD, ...PRICING });
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
  const breakdown = (versionId: string) => (state.billings.get(versionId)?.price_breakdown ?? {}) as Row;
  const book = (versionId: string, claimKey: string, acceptPaid?: boolean) =>
    billing.bookStreamInterruptionRepair({ versionId, chatId: CHAT, claimKey, ...(acceptPaid && { acceptPaid }) });
  /** A repair request's model call on the version, under its claim key. */
  const repairUsage = (versionId: string, claimKey: string) =>
    state.usage.push({
      ...state.usage.find((row) => row.version_id === versionId)!,
      id: `usage_repair_${versionId}_${claimKey}`,
      phase: "repair",
      meta: { claimKey },
    });
  /** A finished, failed version whose verification owner gave a verdict. */
  const stopped = async (versionId: string, verdict: "rejected" | "our_fault" = "rejected") => {
    if (!state.billings.has(versionId)) seedOrder(versionId);
    gateRow(versionId, "failed");
    return settleStop(versionId, verdict);
  };

  // SM-231 (PR E, fynd F1 on #2274): the customer stopped a repair in place
  // while the order was open (the conflict notes the request, SQL in the
  // recovery test). A later rejection stops the order and gives the build
  // back, but the stopped repair's own usage stays charged (the owner's
  // decision 2026-12-12: the customer's own stop is charged).
  describe("SM-231: kundens avbrutna reparation på plats", () => {
    const twoCalls = calculateCustomerCharge({ providerCostMicroUsd: 2 * COST_MICRO_USD, ...PRICING }).credits;

    it("en senare underkänd kontroll ger tillbaka bygget men inte den avbrutna reparationens egen kostnad", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1", { free_generation_eligible: false,
        price_breakdown: { qualityGateOrder: "open", qualityGateCustomerStoppedRepairs: ["fix"] } });
      repairUsage("v1", "fix");
      expect(await settle("v1")).toMatchObject({ status: "charged", creditsCharged: twoCalls });
      expect(breakdown("v1").qualityGateCustomerStoppedRepairs).toEqual(["fix"]);

      expect(await stopped("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE,
        creditsRefundedThisRun: twoCalls - EXPECTED_CHARGE });
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
      expect(breakdown("v1")).toMatchObject({ qualityGateStop: "rejected", qualityGateCustomerStoppedRepairs: ["fix"] });
    });

    it("utan en avbruten reparation ger samma underkännande tillbaka allt, som förut", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1", { free_generation_eligible: false });
      repairUsage("v1", "fix");
      expect(await settle("v1")).toMatchObject({ creditsCharged: twoCalls });
      expect(await stopped("v1")).toMatchObject({ status: REJECTED, creditsCharged: 0 });
      expect(user()).toMatchObject({ diamonds: 100 });
    });
  });

  describe("punkt A: kostar 0 och tar ingen gratisversion, exakt en gång", () => {
    it("ger tillbaka det som debiterades medan kontrollen pågick, och vår kostnad står kvar i usage och på markören", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1");
      gateRow("v1", "verifying");
      // Finalize settles while the check is still running: charged as today.
      expect(await settle("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
      const usageBefore = structuredClone(state.usage);

      gateRow("v1", "failed");
      expect(await settleStop("v1")).toMatchObject({
        status: REJECTED,
        creditsCharged: 0,
        creditsAddedThisRun: 0,
        creditsRefundedThisRun: EXPECTED_CHARGE,
        balanceAfter: 100,
        providerCostMicroUsd: COST_MICRO_USD,
        freeGenerationApplied: false,
      });
      expect(user()).toMatchObject({ diamonds: 100, free_generation_available: false });
      expect(state.billings.get("v1")).toMatchObject({
        credits_charged: 0,
        provider_cost_microusd: COST_MICRO_USD,
        provider_cost_ore: providerCost.providerCostOre,
        free_generation_applied: false,
      });
      expect(breakdown("v1")).toMatchObject({ qualityGateStop: "rejected", qualityGateStoppedAt: expect.any(String) });
      expect(state.transactions).toEqual([
        expect.objectContaining({ type: "generation_usage", amount: -EXPECTED_CHARGE }),
        expect.objectContaining({ type: "generation_usage_refund", amount: EXPECTED_CHARGE, balance_after: 100 }),
      ]);
      // The provider cost is journalled once, in llm_usage; settlement never writes it.
      expect(state.usage).toEqual(usageBefore);
    });

    it("släpper exakt en gång när utslaget kommer två gånger samtidigt och när versionen avräknas igen", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1");
      await settle("v1");
      gateRow("v1", "failed");

      await Promise.all([settleStop("v1"), settleStop("v1")]);
      // The verdict is written once: a later, different one changes nothing.
      await settleStop("v1", "our_fault");
      // Later settlements without the verdict: late usage, reconciliation.
      await settle("v1");
      await billing.settleExistingGenerationBillingIfPresent({ chatId: CHAT, versionId: "v1", userId: USER });

      expect(refunds()).toHaveLength(1);
      expect(state.transactions).toHaveLength(2);
      expect(user()).toMatchObject({ diamonds: 100 });
      expect(state.billings.get("v1")).toMatchObject({ status: REJECTED, credits_charged: 0 });
      expect(breakdown("v1").qualityGateStop).toBe("rejected");
    });

    it("ger tillbaka gratisversionen och öppnar flaggan igen när den stängdes av versionen", async () => {
      seedUser({ diamonds: 0 });
      for (const id of ["v1", "v2", "v3"]) seedOrder(id);
      for (const id of ["v1", "v2", "v3"]) await settle(id);
      expect(user()).toMatchObject({ free_generation_available: false, free_generation_claimed_version_id: "v3" });

      gateRow("v3", "failed");
      expect(await settleStop("v3")).toMatchObject({
        status: REJECTED, creditsCharged: 0, balanceAfter: 0, freeGenerationApplied: false,
      });
      expect(user()).toMatchObject({ diamonds: 0, free_generation_available: true });
      expect(await remaining()).toBe(1);
      expect(state.transactions).toEqual([]);

      // The next finished version takes the third free version.
      seedOrder("v4");
      expect(await settle("v4")).toMatchObject({ status: "free_generation", freeGenerationApplied: true });
      expect(user()).toMatchObject({ free_generation_available: false, free_generation_claimed_version_id: "v4" });
      expect(freeRows().map((row) => row.version_id).sort()).toEqual(["v1", "v2", "v4"]);
    });

    it("öppnar flaggan också när en tidigare version stoppas efter att en senare tog sista platsen", async () => {
      seedUser({ diamonds: 0 });
      for (const id of ["v1", "v2", "v3"]) seedOrder(id);
      for (const id of ["v1", "v2", "v3"]) await settle(id);

      gateRow("v2", "failed");
      expect(await settleStop("v2")).toMatchObject({ status: REJECTED, freeGenerationApplied: false });
      expect(user()).toMatchObject({ free_generation_available: true });
      expect(await remaining()).toBe(1);
    });
  });

  describe("andra utfall än ett slutligt stopp debiteras som i dag", () => {
    it.each([
      ["pending", "draft"],
      ["verifying", "draft"],
      ["repairing", "draft"],
      ["repair_available", "draft"],
      ["superseded", "draft"],
      // An advisory warning promotes the version: it was delivered.
      ["failed", "promoted"],
      ["passed", "promoted"],
    ])("när raden är %s/%s, också med ett utslag (avstängd grind, ej konfigurerad, pågående, rådgivande)",
      async (verificationState, releaseState) => {
        seedUser({ diamonds: 100, free_generation_available: false });
        seedOrder("v1");
        gateRow("v1", verificationState, releaseState);
        expect(await settleStop("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
        expect(breakdown("v1")).not.toHaveProperty("qualityGateStop");
        expect(refunds()).toEqual([]);
      });

    it("när versionsraden saknas", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1");
      expect(await settleStop("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
    });

    it("när raden är failed men ingen ägare av verifieringen gav ett utslag", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1");
      gateRow("v1", "failed");
      expect(await settle("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
      expect(
        await billing.settleExistingGenerationBillingIfPresent({ chatId: CHAT, versionId: "v1", userId: USER }),
      ).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
      expect(breakdown("v1")).not.toHaveProperty("qualityGateStop");
    });

    // Granskningsfynd 6 (agentens val): a published version's delivery was
    // not stopped, whatever a later run on it says.
    it("när versionen redan är publicerad", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1");
      state.deployments.push({ id: "dep_1", version_id: "v1", status: "ready" });
      gateRow("v1", "failed");
      expect(await settleStop("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
      expect(breakdown("v1")).not.toHaveProperty("qualityGateStop");
    });

    it("lämnar kampanjens markörer, efterbearbetning, testkonton och en version som vårt avbrott bröt som förut", async () => {
      seedUser({ diamonds: 0 });
      // Quick builder slot: the campaign decides; no verdict.
      seedOrder("quick", { free_generation_eligible: false, campaign_entitlement_id: "entitlement-1", campaign_phase: "quick_followup_1" });
      gateRow("quick", "failed");
      quickSlot.mockResolvedValue({ phase: null, outcome: "unapproved" });
      expect(await settleStop("quick")).toMatchObject({ status: "campaign_verification_unapproved", creditsCharged: 0 });
      expect(breakdown("quick")).not.toHaveProperty("qualityGateStop");

      // Classic campaign marker: settled exactly as without the verdict.
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("classic", { free_generation_eligible: false, campaign_entitlement_id: "entitlement-2", campaign_phase: "initial" });
      gateRow("classic", "failed");
      expect(await settleStop("classic")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
      expect(breakdown("classic")).not.toHaveProperty("qualityGateStop");

      // A marker created for post-processing of a version without one: no build order.
      seedOrder("post", { usage_started_at: new Date("2026-12-01T00:00:00.000Z") });
      gateRow("post", "failed");
      expect(await settleStop("post")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
      expect(breakdown("post")).not.toHaveProperty("qualityGateStop");

      // Test account: no charge either way.
      seedOrder("test");
      gateRow("test", "failed");
      expect(
        await billing.settleGenerationBilling({ chatId: CHAT, versionId: "test", userId: USER, isTest: true, qualityGateVerdict: "rejected" }),
      ).toMatchObject({ status: "test", creditsCharged: 0 });

      // Stream waiver: keeps its own status and its own two free repairs.
      seedVersion("recovered", { free_generation_eligible: false, price_breakdown: { streamInterruptionWaived: true } });
      gateRow("recovered", "failed");
      expect(await settleStop("recovered")).toMatchObject({ status: billing.STREAM_INTERRUPTED_UNBILLED_STATUS });
      expect(breakdown("recovered")).not.toHaveProperty("qualityGateStop");
    });

    it("efter verifieringen: en vanlig markör avräknas bara med utslaget, en klassisk kampanjmarkör lämnas orörd", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1");
      await settle("v1");
      gateRow("v1", "failed");
      // Without a verdict nothing about an ordinary marker changes after a gate run.
      await billing.settleGenerationBillingAfterVerification({ chatId: CHAT, versionId: "v1", userId: USER });
      expect(state.billings.get("v1")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE });

      await billing.settleGenerationBillingAfterVerification({
        chatId: CHAT, versionId: "v1", userId: USER, qualityGateVerdict: "rejected",
      });
      expect(state.billings.get("v1")).toMatchObject({ status: REJECTED, credits_charged: 0 });

      seedOrder("classic", { free_generation_eligible: false, campaign_entitlement_id: "entitlement-2", campaign_phase: "initial" });
      gateRow("classic", "failed");
      await billing.settleGenerationBillingAfterVerification({
        chatId: CHAT, versionId: "classic", userId: USER, qualityGateVerdict: "rejected",
      });
      expect(state.billings.get("classic")).toMatchObject({ status: "pending", credits_charged: 0 });
      expect(breakdown("classic")).not.toHaveProperty("qualityGateStop");
    });
  });

  describe("punkt C: ett senare godkännande återdebiterar aldrig originalbygget", () => {
    // Granskningsfynd 1 och Grokbot 1: automatic and manual acceptance have
    // the same economics, since neither touches the waiver.
    it("håller versionen gratis och gratisversionen återlämnad när en gratis reparation sedan godkänns", async () => {
      seedUser({ diamonds: 0 });
      seedOrder("v1");
      expect(await settle("v1")).toMatchObject({ status: "free_generation", freeGenerationApplied: true });
      expect(await remaining()).toBe(2);
      await stopped("v1");
      expect(await remaining()).toBe(3);
      for (const claimKey of ["r1", "r2"]) {
        expect(await book("v1", claimKey)).toBe("free");
        repairUsage("v1", claimKey);
      }

      // The second free repair passes the gate and is accepted, automatically
      // or by the customer: every later settlement of the version.
      gateRow("v1", "passed", "promoted");
      for (const settleLater of [
        () => settle("v1"),
        () => billing.settleExistingGenerationBillingIfPresent({ chatId: CHAT, versionId: "v1", userId: USER }),
        () => billing.settleGenerationBillingAfterVerification({ chatId: CHAT, versionId: "v1", userId: USER, ordinaryOnly: true }),
      ]) {
        await settleLater();
        expect(state.billings.get("v1")).toMatchObject({ status: REJECTED, credits_charged: 0, free_generation_applied: false });
        expect(breakdown("v1")).toMatchObject({ qualityGateStop: "rejected" });
      }
      expect(await remaining()).toBe(3);
      expect(user()).toMatchObject({ diamonds: 0 });
      expect(state.transactions).toEqual([]);
    });

    // Granskningsfynd 2: the version took a free version at finalize. The
    // slot stays returned; past the two shared free repairs only the paid
    // repair the customer chose is charged, on its own usage.
    it("debiterar bara den betalda reparationen, också på en version som tog en gratisversion", async () => {
      seedUser({ diamonds: 100 });
      seedOrder("v1");
      await settle("v1");
      await stopped("v1");
      expect(await remaining()).toBe(3);

      expect(await book("v1", "r1")).toBe("free");
      expect(await book("v1", "r2")).toBe("free");
      expect(await book("v1", "r3")).toBe("cap_reached");
      expect(await book("v1", "r3", true)).toBe("paid");
      for (const claimKey of ["r1", "r2", "r3"]) repairUsage("v1", claimKey);

      expect(await settle("v1")).toMatchObject({
        status: "charged", creditsCharged: EXPECTED_CHARGE, providerCostMicroUsd: 4 * COST_MICRO_USD,
      });
      expect(breakdown("v1")).toMatchObject({
        qualityGateStop: "rejected",
        streamInterruptionRepairs: { free: ["r1", "r2"], paid: ["r3"] },
      });

      // The paid repair is approved: nothing more is charged, no slot taken.
      gateRow("v1", "passed", "promoted");
      expect(await settle("v1")).toMatchObject({ creditsCharged: EXPECTED_CHARGE, creditsAddedThisRun: 0 });
      expect(await remaining()).toBe(3);
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
    });

    // Probe H: a free booking given back after a crash stays free, also
    // after the version is later approved.
    it("håller en gratisbokad reparation gratis när den kraschar och bokningen lämnas tillbaka", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      await stopped("v1");
      expect(await book("v1", "r1")).toBe("free");
      repairUsage("v1", "r1");
      await billing.releaseStreamInterruptionRepair({ versionId: "v1", claimKey: "r1" });
      expect(breakdown("v1").streamInterruptionRepairs).toEqual({ free: [], paid: [] });

      expect(await settle("v1")).toMatchObject({ status: REJECTED, creditsCharged: 0 });
      gateRow("v1", "passed", "promoted");
      expect(await settle("v1")).toMatchObject({ status: REJECTED, creditsCharged: 0 });
      expect(user()).toMatchObject({ diamonds: 100 });
      expect(state.transactions).toEqual([]);
    });

    // Point B: no new repair quota when the error type changes name.
    it("öppnar inga nya gratis reparationer när utslaget kommer igen eller byter namn", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      await stopped("v1");
      expect(await book("v1", "r1")).toBe("free");
      expect(await book("v1", "r2")).toBe("free");
      await settleStop("v1", "our_fault");
      await settleStop("v1");
      expect(await book("v1", "r3")).toBe("cap_reached");
      expect(breakdown("v1").qualityGateStop).toBe("rejected");
    });

    // The verdict is recorded before its settlement runs: a repair booked in
    // between must not ride on the free version the settlement gives back.
    it("bokar reparationen mot de två gemensamma också innan avräkningen hunnit lämna tillbaka gratisversionen", async () => {
      seedUser({ diamonds: 0 });
      seedOrder("v1");
      await settle("v1");
      gateRow("v1", "failed");
      expect(await billing.recordQualityGateStop({ chatId: CHAT, versionId: "v1", verdict: "rejected" })).toBe(true);
      expect(state.billings.get("v1")).toMatchObject({ status: "pending", free_generation_applied: true });

      expect(await book("v1", "r1")).toBe("free");
      const policy = await billing.getGenerationBillingMarkerPolicy("v1");
      expect(billing.isRepairBookedOnWaivedVersion(policy!)).toBe(true);

      expect(await settle("v1")).toMatchObject({ status: REJECTED, freeGenerationApplied: false });
      expect(await book("v1", "r2")).toBe("free");
      expect(await book("v1", "r3")).toBe("cap_reached");
    });
  });

  describe("punkt D: vårt eget fel skiljs från ett underkännande", () => {
    it("kostar 0 med egen status, ger tillbaka gratisversionen och räknas aldrig mot spärren", async () => {
      seedUser({ diamonds: 0 });
      seedOrder("v1");
      await settle("v1");
      expect(await stopped("v1", "our_fault")).toMatchObject({ status: OUR_FAULT, creditsCharged: 0, freeGenerationApplied: false });
      expect(await remaining()).toBe(3);
      for (const id of ["o2", "o3", "o4"]) await stopped(id, "our_fault");
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      // It still shares the two free repairs.
      expect(await book("v1", "r1")).toBe("free");
    });

    // Granskningsfynd 5: the verdict is durable before the settlement runs.
    it("står kvar när avräkningen faller, och nästa avräkning ger tillbaka exakt en gång", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1");
      await settle("v1");
      gateRow("v1", "failed");
      state.failSettlementLocks = 3;
      await expect(settleStop("v1")).rejects.toThrow("connection terminated");

      // The marker carries the verdict and stays pending for the reconciliation.
      expect(state.billings.get("v1")).toMatchObject({ status: "pending", credits_charged: EXPECTED_CHARGE });
      expect(breakdown("v1")).toMatchObject({ qualityGateStop: "rejected" });
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });

      // Any later settlement of the version, without the verdict, refunds it.
      expect(
        await billing.settleExistingGenerationBillingIfPresent({ chatId: CHAT, versionId: "v1", userId: USER }),
      ).toMatchObject({ status: REJECTED, creditsRefundedThisRun: EXPECTED_CHARGE });
      await settle("v1");
      expect(refunds()).toHaveLength(1);
      expect(user()).toMatchObject({ diamonds: 100 });
    });

    // Fynd F5a: the refund does not wait for the admin's reconciliation.
    it("avräknas när kontot nästa gång startar ett bygge, exakt en gång, och en ny miss stoppar inget", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      for (const id of ["v1", "v2"]) {
        seedOrder(id);
        await settle(id);
      }
      gateRow("v1", "failed");
      state.failSettlementLocks = 3;
      await expect(settleStop("v1")).rejects.toThrow("connection terminated");
      expect(state.billings.get("v1")).toMatchObject({ status: "pending", credits_charged: EXPECTED_CHARGE });

      // The catch-up's own settlement fails once more: logged, nothing thrown.
      state.failSettlementLocks = 1;
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect(await billing.settlePendingQualityGateStops(USER)).toBe(0);
      expect(errors).toHaveBeenCalled();
      errors.mockRestore();
      expect(refunds()).toEqual([]);

      // Two starts at the same moment still refund once.
      await Promise.all([billing.settlePendingQualityGateStops(USER), billing.settlePendingQualityGateStops(USER)]);
      expect(refunds()).toHaveLength(1);
      expect(state.billings.get("v1")).toMatchObject({ status: REJECTED, credits_charged: 0 });
      expect(state.billings.get("v2")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE });
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
      expect(await billing.settlePendingQualityGateStops(USER)).toBe(0);
    });

    it("försöker igen när databasen blinkar och ger tillbaka i samma anrop", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1");
      await settle("v1");
      gateRow("v1", "failed");
      state.failSettlementLocks = 2;
      expect(await settleStop("v1")).toMatchObject({ status: REJECTED, creditsRefundedThisRun: EXPECTED_CHARGE });
      expect(refunds()).toHaveLength(1);
    });
  });

  // PR E (the owner's decision 2026-12-14, replacing F2 on #2254): our
  // install tooling's stop, which the customer's code can bring about, costs
  // 0 and counts in none of the customer's caps (G1, G2); like every
  // `our_fault` stop it counts once in the internal guard on our cost.
  // B1 on #2290 (the coordinator's choice (a)): ten such stops in 24 hours
  // close the account's next build start in the guard, before any work; since
  // B1b every other gate stop on our tooling counts with them.
  describe("PR E: vårt installfel räknas bara i det interna skyddet, aldrig i taket på tio", () => {
    const buildStartAfterRecordedStops = () => ourCostBuildStartLimit(ourCostRuns.map((row) => ({
      reason: row.reason, createdAt: row.created_at as Date,
    })));

    const stopOnOurTooling = (versionId: string,
      cause: import("./generation-billing").QualityGateStopCause | null = "install_tooling",
      verdict: "rejected" | "our_fault" = "our_fault", repairRequest?: { claimKey: string; ordinaryPaid: true }) => {
      if (!state.billings.has(versionId)) seedOrder(versionId);
      gateRow(versionId, "failed");
      return billing.settleGenerationBilling({ chatId: CHAT, versionId, userId: USER, isTest: false,
        qualityGateVerdict: verdict, ...(cause && { qualityGateStopCause: cause }),
        ...(repairRequest && { repairRequest }) });
    };

    it("elva installfel samma dygn: de tio första kostar 0 och står i skyddet, det elfte bygget nekas, inget debiteras", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      for (let i = 1; i <= 10; i++) {
        expect(buildStartAfterRecordedStops()).toBeNull();
        expect(await stopOnOurTooling(`t${i}`)).toMatchObject({ status: OUR_FAULT, creditsCharged: 0 });
      }
      // The customer's caps are not touched: no row of the five or ten, no block of three.
      expect(await readAccountBuildBlock(USER)).toBeNull();
      expect(handoffs).toEqual([]);
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      expect(ourCostRuns).toHaveLength(10);
      expect(ourCostRuns[0]).toMatchObject({ user_id: USER, version_id: "t1", run_key: "order-stop:t1", reason: "install_tooling" });

      // The eleventh build start: the guard's limit over the stops the
      // settlement recorded refuses it with 409 before generation, booking or charge.
      const refusal = buildStartAfterRecordedStops();
      expect(refusal).toMatchObject({ scope: "build", runs: 10 });
      const response = ourCostBuildBlockResponse(refusal!);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "our_cost_retry_limit", retryable: false, limitReached: true });

      // Never charged.
      expect(user()).toMatchObject({ diamonds: 100 });
      expect(state.transactions.filter((row) => row.type === "generation_usage")).toEqual([]);
    });

    // B1b on #2290: the review's two tricks, a `preinstall` that writes ENOSPC
    // and exits 1 (the host: `no_space`, `repairable: false`) and a
    // `postinstall` that deletes typescript (the probe: `repairable: false`).
    // The gate's own classification names them, and they count with the
    // installs: the tenth stop closes the next build start, nothing is charged.
    it("B1b: ENOSPC i preinstall och raderat typescript räknas i skyddet; det elfte bygget nekas, inget debiteras", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      const enospc = { check: "install", passed: false, repairable: false, exitCode: 1, failureKind: "tooling" as const,
        output: "npm install --no-audit --include=dev failed with exit code 1 (no_space)" };
      const noTypescript = { check: "typecheck", passed: false, repairable: false, exitCode: 2, failureKind: "tooling" as const,
        output: "typecheck tooling/configuration error: installed project is missing node_modules/typescript/bin/tsc. " +
          "No package download was attempted." };
      const gateCause = (check: typeof enospc) => qualityGateStopCause({ kind: "failed", hostAdvisories: [],
        evidence: { passed: false, checks: [check], verifyLaneDurationMs: 1, firstFailureCheck: check.check,
          jobStartedAt: null, jobFinishedAt: null } });
      for (let i = 1; i <= 10; i++) {
        expect(buildStartAfterRecordedStops()).toBeNull();
        const cause = gateCause(i % 2 === 1 ? enospc : noTypescript);
        expect(cause).toBe("gate_tooling");
        expect(await stopOnOurTooling(`b${i}`, cause ?? null)).toMatchObject({ status: OUR_FAULT, creditsCharged: 0 });
      }
      expect(ourCostRuns.map((row) => row.reason)).toEqual(Array.from({ length: 10 }, () => "gate_tooling"));
      expect(buildStartAfterRecordedStops()).toMatchObject({ scope: "build", runs: 10 });
      expect(await readAccountBuildBlock(USER)).toBeNull();
      expect(user()).toMatchObject({ diamonds: 100 });
      expect(state.transactions.filter((row) => row.type === "generation_usage")).toEqual([]);
    });

    // T1 and T1b on #2290: the watchdog fails a pending integrations row that
    // is the chat's latest version as our fault, gives back the charge and
    // names the gate's cause (`settle-stale-verification.test.ts`), whether
    // the gate started and hung, the repair route overwrote the row's summary,
    // or the customer's code stopped the chain before the gate. Ten such stops
    // close the build start, alternating the paths.
    it("T1b: tio vakthundsstopp på chattens senaste väntande version nekar byggstarten, också när grinden aldrig startade", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      state.chatOwner = USER;
      const watchdogStop = (versionId: string) => {
        if (!state.billings.has(versionId)) seedOrder(versionId);
        gateRow(versionId, "failed");
        return billing.settleFailedOrder({ chatId: CHAT, versionId, verdict: "our_fault",
          source: "stale_verification_watchdog", cause: GATE_TOOLING_STOP_CAUSE });
      };
      for (let i = 1; i <= 10; i++) {
        expect(buildStartAfterRecordedStops()).toBeNull();
        await watchdogStop(i % 2 === 1 ? `a${i}` : `b${i}`);
      }
      expect(ourCostRuns.map((row) => row.reason)).toEqual(Array.from({ length: 10 }, () => "gate_tooling"));
      expect(buildStartAfterRecordedStops()).toMatchObject({ scope: "build", runs: 10 });
      expect(user()).toMatchObject({ diamonds: 100 });
      expect(state.transactions.filter((row) => row.type === "generation_usage")).toEqual([]);
    });

    it("installfel och övriga verktygsfel räknas tillsammans mot samma gräns", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      for (let i = 1; i <= 4; i++) await stopOnOurTooling(`i${i}`, "install_tooling");
      for (let i = 1; i <= 5; i++) await stopOnOurTooling(`g${i}`, "gate_tooling");
      expect(buildStartAfterRecordedStops()).toBeNull();
      await stopOnOurTooling("g6", "gate_tooling");
      expect(buildStartAfterRecordedStops()).toMatchObject({ scope: "build", runs: 10 });
    });

    // Our crash or a provider fault in the generation, and the watchdog on a
    // superseded version or another state, give no cause: they never close
    // the build start.
    it("andra our_fault-stopp stänger aldrig byggstarten, hur många de än är", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      state.chatOwner = USER;
      for (let i = 1; i <= 6; i++) await stopOnOurTooling(`o${i}`, null);
      for (let i = 1; i <= 6; i++) {
        seedOrder(`w${i}`);
        gateRow(`w${i}`, "failed");
        await billing.settleFailedOrder({ chatId: CHAT, versionId: `w${i}`, verdict: "our_fault",
          source: "stale_verification_watchdog" });
      }
      expect(ourCostRuns).toHaveLength(12);
      expect(ourCostRuns.map((row) => row.reason)).toEqual(Array.from({ length: 12 }, () => "our_fault"));
      expect(buildStartAfterRecordedStops()).toBeNull();
    });

    it("räknas en gång per stopp, också övriga our_fault; ett underkännande räknas inte i skyddet", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      await stopOnOurTooling("t1");
      await stopOnOurTooling("t1");
      await stopOnOurTooling("o1", null);
      await stopOnOurTooling("r1", "install_tooling", "rejected");
      expect(ourCostRuns).toEqual([
        expect.objectContaining({ version_id: "t1", reason: "install_tooling" }),
        expect.objectContaining({ version_id: "o1", run_key: "order-stop:o1", reason: "our_fault" }),
      ]);
      expect(handoffs).toEqual([]);
    });

    it("en namngiven begäran räknas på sin egen nyckel, samma rad som reservationen före fixern", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      await stopOnOurTooling("d1", null, "our_fault", { claimKey: "deploy-req", ordinaryPaid: true });
      expect(ourCostRuns).toEqual([expect.objectContaining({ version_id: "d1", run_key: "deploy-req" })]);
    });

    it("reparationsruttens betalda begäran stoppas som vårt fel utan rad här: rutten räknar sin körning själv", async () => {
      seedUser({ diamonds: 100 });
      state.chatOwner = USER;
      seedOrder("a", { free_generation_eligible: false, claim_keys: ["base", "dep"],
        price_breakdown: { qualityGateOrder: "approved" } });
      expect(await billing.settleRepairInterruptedByOurFault({ chatId: CHAT, versionId: "a",
        repairRequest: { claimKey: "dep", ordinaryPaid: true }, source: "repair_route_our_tooling" })).toBe(true);
      expect(handoffs).toEqual([]);
      expect(ourCostRuns).toEqual([]);
    });
  });

  describe("punkt B: inget tak på återbetalningen, en spärr på nya byggstarter", () => {
    it("undantar också den fjärde underkända versionen samma dygn, när de avräknas samtidigt", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      const ids = ["r1", "r2", "r3", "r4"];
      for (const id of ids) {
        seedOrder(id);
        await settle(id);
        gateRow(id, "failed");
      }
      expect(user()).toMatchObject({ diamonds: 100 - 4 * EXPECTED_CHARGE });

      const results = await Promise.all(ids.map((id) => settleStop(id)));

      expect(results.map((result) => result.status)).toEqual([REJECTED, REJECTED, REJECTED, REJECTED]);
      expect(refunds()).toHaveLength(4);
      expect(user()).toMatchObject({ diamonds: 100 });
    });

    it("undantar en markör äldre än ett dygn", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("stale", { created_at: hoursAgo(25) });
      await settle("stale");
      expect(await stopped("stale")).toMatchObject({ status: REJECTED, creditsCharged: 0 });
      expect(user()).toMatchObject({ diamonds: 100 });
    });

    it("spärrar efter tre underkända på ett rullande dygn och lyfter när fönstret glider", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      const at = (hours: number) => hoursAgo(hours).toISOString();
      // Neither counts: older than the window, or another account's.
      seedVersion("old", { price_breakdown: { qualityGateStop: "rejected", qualityGateStoppedAt: at(25) } });
      seedVersion("other", { user_id: "user_other", price_breakdown: { qualityGateStop: "rejected", qualityGateStoppedAt: at(1) } });
      await stopped("r1");
      await stopped("r2");
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });

      await stopped("r3");
      const block = await billing.getQualityGateBuildBlock(USER);
      const first = Date.parse(String(breakdown("r1").qualityGateStoppedAt));
      expect(block).toEqual({
        blocked: true,
        rejections: 3,
        reopensAt: new Date(first + billing.QUALITY_GATE_BUILD_BLOCK_WINDOW_MS),
        // None of the three stopped orders has used a free repair (fynd F4 on #2231).
        freeRepairsLeft: true,
      });

      // The window slides past the oldest of the three.
      const reopensAt = (block as { reopensAt: Date }).reopensAt;
      expect(await billing.getQualityGateBuildBlock(USER, new Date(reopensAt.getTime() - 1))).toMatchObject({ blocked: true });
      expect(await billing.getQualityGateBuildBlock(USER, new Date(reopensAt.getTime() + 1))).toEqual({ blocked: false });
    });

    it("öppnas av en behörig admin spårbart, utan att röra återbetalningarna, och nya underkännanden räknas igen", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      for (const id of ["r1", "r2", "r3"]) {
        seedOrder(id);
        await settle(id);
        await stopped(id);
      }
      seedVersion("other", { user_id: "user_other", price_breakdown: { qualityGateStop: "rejected", qualityGateStoppedAt: hoursAgo(1).toISOString() } });
      expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true });

      expect(await billing.reopenQualityGateBuildBlock({ userId: USER, actorId: "admin_1" }))
        .toEqual({ released: 3, versionRepairCapsReleased: 0 });
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      for (const id of ["r1", "r2", "r3"]) {
        expect(state.billings.get(id)).toMatchObject({ status: REJECTED, credits_charged: 0 });
        expect(breakdown(id)).toMatchObject({
          qualityGateStop: "rejected",
          qualityGateBlockReleasedAt: expect.any(String),
          qualityGateBlockReleasedBy: "admin_1",
        });
      }
      expect(breakdown("other")).not.toHaveProperty("qualityGateBlockReleasedAt");
      expect(user()).toMatchObject({ diamonds: 100 });
      expect(refunds()).toHaveLength(3);

      // A later settlement keeps the trace.
      await settle("r1");
      expect(breakdown("r1")).toMatchObject({ qualityGateBlockReleasedBy: "admin_1" });

      for (const id of ["r4", "r5"]) await stopped(id);
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      await stopped("r6");
      expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true, rejections: 3 });
    });

    // Fynd 7 på #2237: adminens enda åtgärd öppnar båda spärrarna i en
    // transaktion. Faller taket för order utan version (F07 steg 5) öppnas
    // ingen av dem, och ett nytt försök börjar rent.
    it("öppnar kvalitetsspärren och taket för order utan version i en och samma transaktion", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      for (const id of ["r1", "r2", "r3"]) {
        seedOrder(id);
        await settle(id);
        await stopped(id);
      }

      unbilledReopen.mockRejectedValueOnce(new Error("db blink"));
      await expect(billing.reopenAccountBuildBlocks({ userId: USER, actorId: "admin_1" })).rejects.toThrow("db blink");
      expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true, rejections: 3 });
      for (const id of ["r1", "r2", "r3"]) expect(breakdown(id)).not.toHaveProperty("qualityGateBlockReleasedAt");

      unbilledReopen.mockResolvedValueOnce({ released: 2 });
      expect(await billing.reopenAccountBuildBlocks({ userId: USER, actorId: "admin_1" }))
        .toEqual({ released: 3, versionRepairCapsReleased: 0, unbilledOrdersReleased: 2 });
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      // The cap's rows are written in the same transaction, at the same time.
      const [input, at, executor] = unbilledReopen.mock.calls.at(-1)!;
      expect(input).toEqual({ userId: USER, actorId: "admin_1" });
      expect(at).toEqual(new Date(String(breakdown("r1").qualityGateBlockReleasedAt)));
      expect(executor).toBeDefined();
      expect(executor).not.toBe(fake.db);
    });
  });

  // Fynd F1 och F4 på #2210: punkt A gäller en slutligt underkänd beställning.
  // En beställning som en gång godkänts är levererad; ett senare underkännande
  // efter kundens egen ändring eller en autofix på plats ger inget tillbaka.
  describe("en godkänd beställning är levererad (fynd F1 och F4)", () => {
    type ApprovalTx = { execute: (query: SQL) => Promise<unknown> };
    /** The promotion's transaction (promoteVersion, acceptRepair): it approves the order. */
    const approve = (versionId: string) =>
      (fake.db as { transaction: (fn: (tx: ApprovalTx) => Promise<unknown>) => Promise<unknown> }).transaction(
        (tx) => order.markQualityGateOrderApproved(tx, versionId, new Date()),
      );
    /** Exactly what POST /quality-gate calls after a `failed` outcome. */
    const routeSettle = (versionId: string) =>
      billing.settleGenerationBillingAfterVerification({ chatId: CHAT, versionId, userId: USER, qualityGateVerdict: "rejected" });

    it("ger ingen återbetalning, ingen gratisplats och ingen rad i spärren när kunden ändrar en godkänd version och grinden sedan fäller den", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      for (const id of ["a", "b", "c"]) {
        seedOrder(id);
        gateRow(id, "verifying");
        await settle(id);
        // The postchecks promote the version: approved and delivered.
        gateRow(id, "passed", "promoted");
        await approve(id);
        expect(breakdown(id)).toMatchObject({ qualityGateOrder: "approved", qualityGateApprovedAt: expect.any(String) });
      }
      for (const id of ["a", "b", "c"]) {
        // The customer saves a broken file (the row is pending again) and runs the gate: failed.
        gateRow(id, "failed");
        await routeSettle(id);
        // The customer restores the file and runs the gate again: approved.
        gateRow(id, "passed", "promoted");
        await approve(id);
        await settle(id);
      }
      for (const id of ["a", "b", "c"]) {
        expect(state.billings.get(id)).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE });
        expect(breakdown(id)).not.toHaveProperty("qualityGateStop");
        expect(breakdown(id).qualityGateOrder).toBe("approved");
      }
      expect(refunds()).toEqual([]);
      expect(user()).toMatchObject({ diamonds: 100 - 3 * EXPECTED_CHARGE });
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
    });

    it("låter en godkänd gratisversion behålla sin plats när en autofix på plats sedan fäller den", async () => {
      seedUser({ diamonds: 0 });
      seedOrder("v1");
      expect(await settle("v1")).toMatchObject({ status: "free_generation", freeGenerationApplied: true });
      await approve("v1");
      expect(await remaining()).toBe(2);
      // The autofix's verification owner fails the version and gives its verdict.
      gateRow("v1", "failed");
      expect(await settleStop("v1")).toMatchObject({ status: "free_generation", freeGenerationApplied: true });
      expect(await remaining()).toBe(2);
      // No waiver, so no shared free repairs either.
      expect(await book("v1", "r1")).toBe("not_waived");
    });

    it("ger en beställning som aldrig godkänts sitt utslag, också bredvid en godkänd", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      for (const id of ["approved", "never"]) {
        seedOrder(id);
        await settle(id);
      }
      await approve("approved");
      for (const id of ["approved", "never"]) {
        gateRow(id, "failed");
        await routeSettle(id);
      }
      expect(state.billings.get("approved")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE });
      expect(state.billings.get("never")).toMatchObject({ status: REJECTED, credits_charged: 0 });
      expect(breakdown("never")).toMatchObject({ qualityGateOrder: "stopped", qualityGateStop: "rejected" });
      expect(refunds()).toHaveLength(1);
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
    });

    it("låter den som låser markören först vinna när godkännandet och utslaget kommer samtidigt", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      // The stop locks first: it stays, and the approval changes nothing.
      seedOrder("stop_first");
      await settle("stop_first");
      gateRow("stop_first", "failed");
      await Promise.all([settleStop("stop_first"), approve("stop_first")]);
      expect(state.billings.get("stop_first")).toMatchObject({ status: REJECTED, credits_charged: 0 });
      expect(breakdown("stop_first")).toMatchObject({ qualityGateOrder: "stopped", qualityGateStop: "rejected" });
      expect(breakdown("stop_first")).not.toHaveProperty("qualityGateApprovedAt");
      // A refund already given is never torn up by a later approval (point C).
      gateRow("stop_first", "passed", "promoted");
      await approve("stop_first");
      expect(await settle("stop_first")).toMatchObject({ status: REJECTED, creditsCharged: 0 });

      // The approval locks first: the stop is refused and the order stays charged.
      seedOrder("approval_first");
      await settle("approval_first");
      gateRow("approval_first", "failed");
      await Promise.all([approve("approval_first"), settleStop("approval_first")]);
      expect(state.billings.get("approval_first")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE });
      expect(breakdown("approval_first")).toMatchObject({ qualityGateOrder: "approved" });
      expect(breakdown("approval_first")).not.toHaveProperty("qualityGateStop");
      expect(refunds()).toHaveLength(1);
    });

    it("ger ett konto från före H25 inga nya gratisversioner av ett utslag på en gammal version", async () => {
      seedUser({ diamonds: 0, free_generation_available: false, free_generation_claimed_version_id: "old" });
      // A marker written before the order key existed.
      seedVersion("old", { status: "free_generation", free_generation_applied: true, llm_calls: 1 });
      expect(await remaining()).toBe(0);
      gateRow("old", "failed");
      await routeSettle("old");
      expect(breakdown("old")).not.toHaveProperty("qualityGateStop");
      expect(user()).toMatchObject({ free_generation_available: false });
      expect(await remaining()).toBe(0);

      // An open order there gives back only its own slot: the flag closed with
      // fewer free versions than the limit stays closed.
      seedOrder("new", { status: "free_generation", free_generation_applied: true, llm_calls: 1 });
      gateRow("new", "failed");
      expect(await settleStop("new")).toMatchObject({ status: REJECTED, creditsCharged: 0, freeGenerationApplied: false });
      expect(user()).toMatchObject({ free_generation_available: false });
      expect(await remaining()).toBe(0);
    });
  });

  // F07: an accepted order without a delivered version costs 0 also when a
  // path outside the verification chain failed it (finalize's preflight, the
  // watchdog, the repair route, a deploy repair, a crashed chain).
  describe("F07: en beställning utan levererad version, fälld utanför efterkontrollkedjan", () => {
    type OrderTx = { execute: (query: SQL) => Promise<unknown> };
    /** The customer's own save (`/files`): it closes an open order (R1). */
    const edit = (versionId: string) =>
      (fake.db as { transaction: (fn: (tx: OrderTx) => Promise<unknown>) => Promise<unknown> }).transaction(
        (tx) => order.markQualityGateOrderEdited(tx, versionId, new Date()),
      );
    const failedOutside = (versionId: string, verdict: "rejected" | "our_fault") =>
      billing.settleFailedOrder({ chatId: CHAT, versionId, userId: USER, verdict, source: "test" });

    it("ger en öppen gratisversion som vakthunden fällt 0 kr och platsen tillbaka, och vårt fel räknas inte i spärren", async () => {
      seedUser({ diamonds: 0 });
      seedOrder("v1");
      expect(await settle("v1")).toMatchObject({ status: "free_generation", freeGenerationApplied: true });
      expect(await remaining()).toBe(2);
      gateRow("v1", "failed");
      await failedOutside("v1", "our_fault");
      expect(state.billings.get("v1")).toMatchObject({ status: OUR_FAULT, credits_charged: 0, free_generation_applied: false });
      expect(breakdown("v1")).toMatchObject({ qualityGateOrder: "stopped", qualityGateStop: "our_fault" });
      expect(await remaining()).toBe(3);
      // A second path that fails the same version changes nothing: exactly once.
      await failedOutside("v1", "rejected");
      expect(breakdown("v1").qualityGateStop).toBe("our_fault");
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
    });

    it("återbetalar en betald order som en väg utanför kedjan underkänt en gång, och räknar den i spärren", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      for (const id of ["p1", "p2", "p3"]) {
        seedOrder(id);
        await settle(id);
        gateRow(id, "failed");
        await failedOutside(id, "rejected");
        await failedOutside(id, "rejected");
        expect(state.billings.get(id)).toMatchObject({ status: REJECTED, credits_charged: 0 });
      }
      expect(refunds()).toHaveLength(3);
      expect(user()).toMatchObject({ diamonds: 100 });
      expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true, rejections: 3 });
    });

    it("lämnar en version som inte är fälld, en godkänd beställning och en version utan markör som de är", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("pending");
      await settle("pending");
      gateRow("pending", "pending");
      await failedOutside("pending", "our_fault");
      expect(breakdown("pending").qualityGateOrder).toBe("open");

      seedOrder("approved");
      await settle("approved");
      gateRow("approved", "passed", "promoted");
      await (fake.db as { transaction: (fn: (tx: OrderTx) => Promise<unknown>) => Promise<unknown> }).transaction(
        (tx) => order.markQualityGateOrderApproved(tx, "approved", new Date()),
      );
      gateRow("approved", "failed");
      await failedOutside("approved", "rejected");
      expect(breakdown("approved").qualityGateOrder).toBe("approved");

      await expect(failedOutside("no_marker", "our_fault")).resolves.toBeUndefined();
      expect(refunds()).toEqual([]);
      expect(user()).toMatchObject({ diamonds: 100 - 2 * EXPECTED_CHARGE });
    });

    it("lämnar kampanjens markörer orörda: vägarna utanför kedjan har inget kampanjutslag att ge", async () => {
      quickSlot.mockClear();
      seedUser({ diamonds: 0 });
      seedOrder("quick", { free_generation_eligible: false, campaign_entitlement_id: "entitlement-1", campaign_phase: "quick_followup_1" });
      seedOrder("classic", { free_generation_eligible: false, campaign_entitlement_id: "entitlement-2", campaign_phase: "initial" });
      for (const id of ["quick", "classic"]) {
        gateRow(id, "failed");
        await failedOutside(id, "our_fault");
        expect(state.billings.get(id)).toMatchObject({ status: "pending", credits_charged: 0 });
        expect(breakdown(id)).not.toHaveProperty("qualityGateStop");
      }
      expect(quickSlot).not.toHaveBeenCalled();
    });

    it("kastar aldrig när utslaget inte går att skriva, och loggar det", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1");
      await settle("v1");
      gateRow("v1", "failed");
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const down = vi.spyOn(fake.db as { transaction: () => Promise<unknown> }, "transaction")
        .mockRejectedValue(new Error("connection terminated unexpectedly"));
      await expect(failedOutside("v1", "rejected")).resolves.toBeUndefined();
      await expect(billing.recordQualityGateStopWithRetries({ chatId: CHAT, versionId: "v1", verdict: "rejected" }))
        .resolves.toBe(false);
      down.mockRestore();
      expect(errors).toHaveBeenCalled();
      errors.mockRestore();
      expect(state.billings.get("v1")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE });
      expect(breakdown("v1").qualityGateOrder).toBe("open");
      // The database is back: the same order still gets its verdict, once.
      expect(await billing.recordQualityGateStopWithRetries({ chatId: CHAT, versionId: "v1", verdict: "rejected" })).toBe(true);
      expect(await billing.recordQualityGateStopWithRetries({ chatId: CHAT, versionId: "v1", verdict: "rejected" })).toBe(false);
    }, 10_000);

    it("ger ingen återbetalning när kunden ändrat en öppen beställning och grinden sedan fäller den (R1)", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("e");
      await settle("e");
      await edit("e");
      expect(breakdown("e")).toMatchObject({ qualityGateOrder: "edited", qualityGateEditedAt: expect.any(String) });
      gateRow("e", "failed");
      await billing.settleGenerationBillingAfterVerification({ chatId: CHAT, versionId: "e", userId: USER, qualityGateVerdict: "rejected" });
      await failedOutside("e", "rejected");
      expect(state.billings.get("e")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE });
      expect(breakdown("e")).not.toHaveProperty("qualityGateStop");
      // Every settlement keeps the edited order and its time.
      expect(breakdown("e")).toMatchObject({ qualityGateOrder: "edited", qualityGateEditedAt: expect.any(String) });
      expect(refunds()).toEqual([]);
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });

      // A save changes nothing on an order that is no longer open.
      seedOrder("s");
      await settle("s");
      gateRow("s", "failed");
      await failedOutside("s", "rejected");
      await edit("s");
      expect(breakdown("s")).toMatchObject({ qualityGateOrder: "stopped", qualityGateStop: "rejected" });
      expect(breakdown("s")).not.toHaveProperty("qualityGateEditedAt");
    });

    // N2 on #2230: the stream closed the order of a version it saved and failed
    // after the customer's own stop (Avbryt, a client that left, a cut answer,
    // an unknown error). Such a build is charged as before: neither the
    // quality-gate route nor the repair route gives it back.
    it("ger ingen återbetalning för en version som strömmen fällde efter kundens eget avbrott (N2)", async () => {
      seedUser({ diamonds: 100, free_generation_available: true });
      const recovered = { qualityGateOrder: "recovered", qualityGateRecoveredAt: "2026-12-12T20:00:00.000Z" };
      seedVersion("free", { price_breakdown: recovered });
      seedVersion("paid", { price_breakdown: recovered, free_generation_eligible: false });
      expect(await settle("free")).toMatchObject({ status: "free_generation", freeGenerationApplied: true });
      await settle("paid");
      for (const id of ["free", "paid"]) {
        gateRow(id, "failed");
        // The quality-gate route's settlement, then the repair route's.
        await billing.settleGenerationBillingAfterVerification({ chatId: CHAT, versionId: id, userId: USER, qualityGateVerdict: "rejected" });
        await failedOutside(id, "rejected");
        await failedOutside(id, "our_fault");
        expect(await billing.recordQualityGateStop({ chatId: CHAT, versionId: id, verdict: "rejected" })).toBe(false);
        expect(breakdown(id)).not.toHaveProperty("qualityGateStop");
        // Every settlement keeps the closed order and its time.
        expect(breakdown(id)).toMatchObject(recovered);
      }
      expect(state.billings.get("free")).toMatchObject({ status: "free_generation", free_generation_applied: true });
      expect(state.billings.get("paid")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE });
      expect(await remaining()).toBe(2);
      expect(refunds()).toEqual([]);
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      // A customer's save and a promotion leave a recovered order as it is.
      await edit("paid");
      await (fake.db as { transaction: (fn: (tx: OrderTx) => Promise<unknown>) => Promise<unknown> }).transaction(
        (tx) => order.markQualityGateOrderApproved(tx, "paid", new Date()),
      );
      expect(breakdown("paid")).toMatchObject(recovered);
      expect(order.readQualityGateOrder(breakdown("paid"))).toBe("recovered");
    });

    // N5 on #2230: the production paths name no account, so the settlement
    // finds it through the chat's project.
    const failedOutsideUnnamed = (versionId: string, verdict: "rejected" | "our_fault") =>
      billing.settleFailedOrder({ chatId: CHAT, versionId, verdict, source: "test" });

    it("hittar kontot via chattens projekt när vägen inte namnger något, och återbetalar en gång (N5)", async () => {
      seedUser({ diamonds: 100 });
      state.chatOwner = USER;
      seedOrder("free");
      seedOrder("paid", { free_generation_eligible: false });
      await settle("free");
      await settle("paid");
      expect(await remaining()).toBe(2);
      for (const id of ["free", "paid"]) {
        gateRow(id, "failed");
        await failedOutsideUnnamed(id, "rejected");
        await failedOutsideUnnamed(id, "rejected");
      }
      expect(state.billings.get("free")).toMatchObject({ status: REJECTED, credits_charged: 0, free_generation_applied: false });
      expect(state.billings.get("paid")).toMatchObject({ status: REJECTED, credits_charged: 0, user_id: USER });
      expect(refunds()).toEqual([expect.objectContaining({ user_id: USER, amount: EXPECTED_CHARGE })]);
      expect(user()).toMatchObject({ diamonds: 100 });
      expect(await remaining()).toBe(3);
    });

    it("lämnar markören orörd när projektet saknar konto, och ikappkörningen återbetalar sedan en gång (N5)", async () => {
      seedUser({ diamonds: 100 });
      seedOrder("free");
      seedOrder("paid", { free_generation_eligible: false });
      await settle("free");
      await settle("paid");
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      for (const id of ["free", "paid"]) {
        gateRow(id, "failed");
        await failedOutsideUnnamed(id, "rejected");
      }
      expect(errors).toHaveBeenCalledWith(
        "[generation-billing] No account for a settlement that gives back; marker left for the catch-up:",
        expect.objectContaining({ versionId: "paid", creditsCharged: EXPECTED_CHARGE, desiredCredits: 0 }),
      );
      errors.mockRestore();
      // The stop is recorded, nothing else moved: no charge dropped, no slot lost.
      expect(state.billings.get("free")).toMatchObject({ status: "pending", free_generation_applied: true });
      expect(state.billings.get("paid")).toMatchObject({ status: "pending", credits_charged: EXPECTED_CHARGE });
      for (const id of ["free", "paid"]) expect(breakdown(id)).toMatchObject({ qualityGateOrder: "stopped", qualityGateStop: "rejected" });
      expect(refunds()).toEqual([]);
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });

      // The account's next build start settles both, once.
      expect(await billing.settlePendingQualityGateStops(USER)).toBe(2);
      expect(await billing.settlePendingQualityGateStops(USER)).toBe(0);
      expect(state.billings.get("free")).toMatchObject({ status: REJECTED, free_generation_applied: false });
      expect(state.billings.get("paid")).toMatchObject({ status: REJECTED, credits_charged: 0 });
      expect(refunds()).toEqual([expect.objectContaining({ amount: EXPECTED_CHARGE })]);
      expect(user()).toMatchObject({ diamonds: 100 });
      expect(await remaining()).toBe(3);
    });
  });

  // F07 steg 2 (R2): en betald reparation är en egen order (punkt C). Fälls
  // den när versionens order inte längre kan stoppas, stoppas begäran själv:
  // dess usage lämnar kundens debitering (punkt A), exakt en gång, och ett
  // `rejected` på en betald bokning som kunden uttryckligen godkänt räknas i
  // spärren (punkt B; samordnarens beslut på fynd F1 i #2231).
  describe("F07 steg 2 (R2): en betald reparation som fälls kostar 0", () => {
    const repairFailed = (versionId: string, claimKey: string, options: { ordinaryPaid?: boolean; verdict?: "rejected" | "our_fault" } = {}) =>
      billing.settleFailedOrder({
        chatId: CHAT, versionId, userId: USER, verdict: options.verdict ?? "rejected", source: "test",
        repairRequest: { claimKey, ...(options.ordinaryPaid && { ordinaryPaid: true }) },
      });
    const twoRowsCharge = calculateCustomerCharge({ providerCostMicroUsd: 2 * COST_MICRO_USD, ...PRICING }).credits;
    /** A stopped version whose two free repairs are used and whose third, r3, was paid and charged. */
    const paidRepairOnStoppedVersion = async (versionId = "v") => {
      seedUser({ diamonds: 100 });
      await stopped(versionId);
      await book(versionId, "r1");
      await book(versionId, "r2");
      expect(await book(versionId, "r3", true)).toBe("paid");
      for (const key of ["r1", "r2", "r3"]) repairUsage(versionId, key);
      await settle(versionId);
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
    };

    it("ger tillbaka den betalda reparationen på en stoppad version, en gång, och räknar den i spärren", async () => {
      await paidRepairOnStoppedVersion();

      await repairFailed("v", "r3");
      await repairFailed("v", "r3");

      expect(breakdown("v")).toMatchObject({
        qualityGateOrder: "stopped",
        qualityGateStop: "rejected",
        qualityGateRepairStops: [{ claimKey: "r3", verdict: "rejected", stoppedAt: expect.any(String), acceptedPaid: true }],
      });
      expect(state.billings.get("v")).toMatchObject({ status: REJECTED, credits_charged: 0 });
      expect(refunds()).toEqual([expect.objectContaining({ amount: EXPECTED_CHARGE })]);
      expect(user()).toMatchObject({ diamonds: 100 });
      // Every later settlement keeps the stop and charges nothing back.
      repairUsage("v", "late");
      await settle("v");
      expect(billing.readQualityGateRepairStops(breakdown("v"))).toHaveLength(1);
      expect(user()).toMatchObject({ diamonds: 100 });
      // The version's own stop and the repair's: two of three.
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      await stopped("w");
      expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true, rejections: 3 });
    });

    it("ger tillbaka vårt eget fel på en betald reparation utan att räkna det i spärren", async () => {
      await paidRepairOnStoppedVersion();
      await repairFailed("v", "r3", { verdict: "our_fault" });
      expect(billing.readQualityGateRepairStops(breakdown("v"))).toEqual([expect.objectContaining({ verdict: "our_fault" })]);
      expect(user()).toMatchObject({ diamonds: 100 });
      await stopped("w");
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
    });

    it("stoppar aldrig en gratis reparation, en begäran utan markörens nyckel eller en version som inte är fälld", async () => {
      await paidRepairOnStoppedVersion();
      await repairFailed("v", "r1");
      await repairFailed("v", "unknown", { ordinaryPaid: true });
      gateRow("v", "verifying");
      await repairFailed("v", "r3");
      expect(breakdown("v")).not.toHaveProperty("qualityGateRepairStops");
      expect(refunds()).toEqual([]);
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
    });

    it("ger tillbaka en vanlig betald reparation på en godkänd order bara när vägen säger att den var betald", async () => {
      seedUser({ diamonds: 100 });
      seedOrder("a", { free_generation_eligible: false, claim_keys: ["rep"], price_breakdown: { qualityGateOrder: "approved" } });
      repairUsage("a", "rep");
      await settle("a");
      expect(state.billings.get("a")).toMatchObject({ credits_charged: twoRowsCharge });
      gateRow("a", "failed");

      // The chain's or the stream's verdict names no ordinary repair: the order is delivered.
      await repairFailed("a", "rep");
      expect(breakdown("a")).not.toHaveProperty("qualityGateRepairStops");
      // Fynd F7 on #2231 (mutant G3): the route's word alone is not enough; the
      // request's key must be on the marker.
      await repairFailed("a", "unknown", { ordinaryPaid: true });
      expect(breakdown("a")).not.toHaveProperty("qualityGateRepairStops");
      // The repair route's does: only the repair's own usage goes back.
      await repairFailed("a", "rep", { ordinaryPaid: true });
      await repairFailed("a", "rep", { ordinaryPaid: true });

      expect(breakdown("a")).toMatchObject({ qualityGateOrder: "approved", qualityGateRepairStops: [expect.objectContaining({ claimKey: "rep" })] });
      expect(breakdown("a")).not.toHaveProperty("qualityGateStop");
      expect(state.billings.get("a")).toMatchObject({ credits_charged: EXPECTED_CHARGE, provider_cost_microusd: 2 * COST_MICRO_USD });
      expect(refunds()).toEqual([expect.objectContaining({ amount: twoRowsCharge - EXPECTED_CHARGE })]);
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
    });

    it("ger tillbaka en vanlig autofix på plats som strömmen noterat, utan att vägen behöver säga något", async () => {
      seedUser({ diamonds: 100 });
      seedOrder("a", { free_generation_eligible: false, claim_keys: ["base"], price_breakdown: { qualityGateOrder: "approved" } });
      await expect(billing.noteOrdinaryRepairRequest({ versionId: "a", chatId: CHAT, claimKey: "fix" })).resolves.toBe(true);
      await expect(billing.noteOrdinaryRepairRequest({ versionId: "a", chatId: CHAT, claimKey: "fix" })).resolves.toBe(true);
      expect(breakdown("a")).toMatchObject({ qualityGateRepairRequests: ["fix"] });
      repairUsage("a", "fix");
      await settle("a");
      // The settlement's rewrite of the breakdown keeps the note.
      expect(billing.readQualityGateRepairRequests(breakdown("a"))).toEqual(["fix"]);
      expect(state.billings.get("a")).toMatchObject({ credits_charged: twoRowsCharge });
      gateRow("a", "failed");

      // A key the stream never noted stays charged; the noted one is stopped once.
      await repairFailed("a", "other");
      expect(breakdown("a")).not.toHaveProperty("qualityGateRepairStops");
      await Promise.all([repairFailed("a", "fix"), repairFailed("a", "fix")]);

      expect(breakdown("a")).toMatchObject({
        qualityGateOrder: "approved",
        qualityGateRepairStops: [expect.objectContaining({ claimKey: "fix", verdict: "rejected" })],
      });
      expect(state.billings.get("a")).toMatchObject({ credits_charged: EXPECTED_CHARGE });
      expect(refunds()).toEqual([expect.objectContaining({ amount: twoRowsCharge - EXPECTED_CHARGE })]);
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
    });

    // Fynd F1 on #2231, the coordinator's reading of points B and C: the block
    // counts build orders and paid repairs the customer explicitly accepted,
    // never an autofix the client or Alina started without that yes.
    it("F1: tre fällda autofixar och en vanlig reparation på en godkänd version kostar 0 men låser inte kontot", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("a", { free_generation_eligible: false, claim_keys: ["base", "rep"], price_breakdown: { qualityGateOrder: "approved" } });
      await settle("a");
      for (const key of ["fix1", "fix2", "fix3"]) {
        await billing.noteOrdinaryRepairRequest({ versionId: "a", chatId: CHAT, claimKey: key });
        repairUsage("a", key);
        await settle("a");
        gateRow("a", "failed");
        await repairFailed("a", key);
      }
      // The repair route's ordinary paid repair, without a waiver to book on.
      repairUsage("a", "rep");
      await settle("a");
      await repairFailed("a", "rep", { ordinaryPaid: true });

      const stops = billing.readQualityGateRepairStops(breakdown("a"));
      expect(stops.map((stop) => [stop.claimKey, stop.verdict])).toEqual([
        ["fix1", "rejected"], ["fix2", "rejected"], ["fix3", "rejected"], ["rep", "rejected"],
      ]);
      expect(stops.some((stop) => "acceptedPaid" in stop)).toBe(false);
      // R2 still holds: each stopped request costs 0.
      expect(state.billings.get("a")).toMatchObject({ credits_charged: EXPECTED_CHARGE });
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      // Two stopped build orders are still two of three.
      await stopped("w");
      await stopped("x");
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      await stopped("y");
      expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true, rejections: 3 });
    });

    it("F1: tre fällda reparationer som kunden uttryckligen godkänt att betala låser kontot", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      // Our fault stopped the order: it never counts, and gives the two free repairs.
      await stopped("v", "our_fault");
      await book("v", "r1");
      await book("v", "r2");
      for (const key of ["p1", "p2"]) {
        expect(await book("v", key, true)).toBe("paid");
        repairUsage("v", key);
        await settle("v");
        await repairFailed("v", key);
      }
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      expect(await book("v", "p3", true)).toBe("paid");
      repairUsage("v", "p3");
      await settle("v");
      await repairFailed("v", "p3");

      expect(billing.readQualityGateRepairStops(breakdown("v"))).toEqual([
        expect.objectContaining({ claimKey: "p1", acceptedPaid: true }),
        expect.objectContaining({ claimKey: "p2", acceptedPaid: true }),
        expect.objectContaining({ claimKey: "p3", acceptedPaid: true }),
      ]);
      expect(user()).toMatchObject({ diamonds: 100 });
      // No counted stopped order is left with a free repair: the text says paid repairs are paused.
      expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true, rejections: 3, freeRepairsLeft: false });
    });

    it("F4: spärren säger om en räknad stoppad beställning har en gratis reparation kvar", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      for (const id of ["s1", "s2", "s3"]) await stopped(id);
      expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true, freeRepairsLeft: true });
      for (const id of ["s1", "s2"]) {
        await book(id, "r1");
        await book(id, "r2");
      }
      await book("s3", "r1");
      expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true, freeRepairsLeft: true });
      await book("s3", "r2");
      expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true, freeRepairsLeft: false });
    });

    // Fynd F3 on #2231: a stopped request costs 0 whether or not its own usage is priced yet.
    it("F3: ger tillbaka en stoppad begäran också när en av dess usage-rader saknar tokens", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("a", { free_generation_eligible: false, claim_keys: ["base"], price_breakdown: { qualityGateOrder: "approved" } });
      await settle("a");
      await billing.noteOrdinaryRepairRequest({ versionId: "a", chatId: CHAT, claimKey: "fix" });
      repairUsage("a", "fix");
      await settle("a");
      expect(user()).toMatchObject({ diamonds: 100 - twoRowsCharge });
      state.usage.push({
        ...state.usage.find((row) => row.version_id === "a")!,
        id: "usage_pending_fix",
        phase: "repair",
        meta: { claimKey: "fix" },
        input_tokens: null,
        cached_input_tokens: null,
        cache_write_tokens: null,
        output_tokens: null,
        reasoning_tokens: null,
        cost_microusd: null,
        cost_breakdown: null,
      });
      gateRow("a", "failed");
      await repairFailed("a", "fix");

      expect(state.billings.get("a")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE });
      expect(refunds()).toEqual([expect.objectContaining({ amount: twoRowsCharge - EXPECTED_CHARGE })]);
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
      // The whole quote stays the marker's record, the incomplete row with it.
      expect(breakdown("a")).toMatchObject({ incompleteUsageIds: ["usage_pending_fix"] });
    });

    it("F3: en ofullständig rad i den debiterade delen håller fortfarande debiteringen", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("a", { free_generation_eligible: false, claim_keys: ["base"], price_breakdown: { qualityGateOrder: "approved" } });
      await settle("a");
      await billing.noteOrdinaryRepairRequest({ versionId: "a", chatId: CHAT, claimKey: "fix" });
      repairUsage("a", "fix");
      await settle("a");
      // Still pending (no tokens yet) but with a frozen price, so only the
      // incompleteness check holds the charge back.
      state.usage.push({
        ...state.usage.find((row) => row.version_id === "a")!,
        id: "usage_pending_base",
        meta: { claimKey: "base" },
        input_tokens: null,
        cached_input_tokens: null,
        cache_write_tokens: null,
        output_tokens: null,
        reasoning_tokens: null,
      });
      gateRow("a", "failed");
      await repairFailed("a", "fix");

      expect(state.billings.get("a")).toMatchObject({ status: "needs_reconciliation", credits_charged: twoRowsCharge });
      expect(refunds()).toEqual([]);
    });

    // Fynd N1 on #2231: the repair route gives a markerless version a marker
    // (no order, the request's key, usage from now), so all of its usage is
    // the stopped request's. Nothing is left to charge, and the refund is
    // exactly what the marker charged, once.
    const routeMarker = (versionId: string) => {
      seedVersion(versionId, { free_generation_eligible: false, claim_keys: ["rep"] });
      const row = state.usage.find((usage) => usage.version_id === versionId)!;
      row.meta = { claimKey: "rep" };
      row.phase = "repair";
    };

    it("N1: ger tillbaka en fälld reparation när all usage på markören är dess egen", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      routeMarker("m");
      await settle("m");
      expect(state.billings.get("m")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE });
      gateRow("m", "failed");

      await repairFailed("m", "rep", { ordinaryPaid: true });
      await repairFailed("m", "rep", { ordinaryPaid: true });
      await settle("m");

      expect(state.billings.get("m")).toMatchObject({ credits_charged: 0, provider_cost_microusd: COST_MICRO_USD });
      expect(state.billings.get("m")?.status).not.toBe("needs_reconciliation");
      expect(refunds()).toEqual([expect.objectContaining({ amount: EXPECTED_CHARGE })]);
      expect(user()).toMatchObject({ diamonds: 100 });
    });

    it("N1: debiterar ingenting när utslaget kommer före markörens första avräkning", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      routeMarker("m");
      gateRow("m", "failed");

      await repairFailed("m", "rep", { ordinaryPaid: true });
      await settle("m");

      expect(state.billings.get("m")).toMatchObject({ credits_charged: 0, free_generation_applied: false });
      expect(refunds()).toEqual([]);
      expect(user()).toMatchObject({ diamonds: 100 });
    });

    // SM-180: an autofix in place that our fault cut short is our cost.
    it("SM-180: debiterar inte en noterad autofix som vårt fel bröt, och räknar den inte i spärren", async () => {
      seedUser({ diamonds: 100 });
      seedOrder("a", { free_generation_eligible: false, claim_keys: ["base"], price_breakdown: { qualityGateOrder: "approved" } });
      await settle("a");
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
      await billing.noteOrdinaryRepairRequest({ versionId: "a", chatId: CHAT, claimKey: "fix" });
      repairUsage("a", "fix");
      gateRow("a", "pending");

      // An unnoted request (the original build) is never waived this way.
      await expect(billing.recordOurFaultRepairInterruption({ chatId: CHAT, versionId: "a", claimKey: "base" })).resolves.toBe(false);
      await expect(billing.recordOurFaultRepairInterruption({ chatId: CHAT, versionId: "a", claimKey: "fix" })).resolves.toBe(true);
      await expect(billing.recordOurFaultRepairInterruption({ chatId: CHAT, versionId: "a", claimKey: "fix" })).resolves.toBe(false);
      await settle("a");

      expect(billing.readQualityGateRepairStops(breakdown("a"))).toEqual([expect.objectContaining({ claimKey: "fix", verdict: "our_fault" })]);
      expect(state.billings.get("a")).toMatchObject({ credits_charged: EXPECTED_CHARGE, provider_cost_microusd: 2 * COST_MICRO_USD });
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
    });

    it("SM-180: rör inte en version med undantag, där en avbruten betald bokning redan lämnats tillbaka", async () => {
      await paidRepairOnStoppedVersion();
      await billing.releaseStreamInterruptionRepair({ versionId: "v", claimKey: "r3", includePaid: true });
      await expect(billing.recordOurFaultRepairInterruption({ chatId: CHAT, versionId: "v", claimKey: "r3" })).resolves.toBe(false);
      expect(breakdown("v")).not.toHaveProperty("qualityGateRepairStops");
    });

    it("noterar aldrig en autofix på en version med undantag, en kampanjplats, en annan chatt eller utan markör", async () => {
      seedUser({ diamonds: 100 });
      await stopped("v");
      seedOrder("c", { campaign_entitlement_id: "ent_1", campaign_phase: "continuation" });
      seedOrder("o");
      const note = (versionId: string, chatId = CHAT) =>
        billing.noteOrdinaryRepairRequest({ versionId, chatId, claimKey: "fix" });
      await expect(note("v")).resolves.toBe(false);
      await expect(note("c")).resolves.toBe(false);
      await expect(note("o", "another-chat")).resolves.toBe(false);
      await expect(note("missing")).resolves.toBe(false);
      await expect(billing.noteOrdinaryRepairRequest({ versionId: "o", chatId: CHAT, claimKey: "  " })).resolves.toBe(false);
      for (const versionId of ["v", "c", "o"]) expect(breakdown(versionId)).not.toHaveProperty("qualityGateRepairRequests");
    });

    it("stoppar ingen reparation på en version som tog en gratisplats: den kostade inget", async () => {
      seedUser({ diamonds: 100 });
      seedOrder("f", { claim_keys: ["rep"], price_breakdown: { qualityGateOrder: "approved" } });
      repairUsage("f", "rep");
      await settle("f");
      expect(state.billings.get("f")).toMatchObject({ free_generation_applied: true, credits_charged: 0 });
      gateRow("f", "failed");
      await repairFailed("f", "rep", { ordinaryPaid: true });
      expect(breakdown("f")).not.toHaveProperty("qualityGateRepairStops");
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
    });

    it("öppnas av admin som andra stopp, och en ny betald reparation räknas igen", async () => {
      await paidRepairOnStoppedVersion();
      await repairFailed("v", "r3");
      await stopped("w");
      expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true, rejections: 3 });

      // One stop on `v`: its cap did not hold, so none is lifted.
      expect(await billing.reopenQualityGateBuildBlock({ userId: USER, actorId: "admin-1" }))
        .toEqual({ released: 3, versionRepairCapsReleased: 0 });
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      expect(breakdown("v")).toMatchObject({
        qualityGateBlockReleasedAt: expect.any(String),
        qualityGateRepairStopsReleasedAt: expect.any(String),
      });

      await new Promise((resolve) => setTimeout(resolve, 2));
      expect(await book("v", "r4", true)).toBe("paid");
      repairUsage("v", "r4");
      await settle("v");
      await repairFailed("v", "r4");
      await stopped("x");
      await stopped("y");
      expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true, rejections: 3 });
      expect(user()).toMatchObject({ diamonds: 100 });
    });

    it("lämnar stoppet till ikappkörningen när avräkningen faller, som återbetalar en gång", async () => {
      await paidRepairOnStoppedVersion();
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      state.failSettlementLocks = 10;
      await repairFailed("v", "r3");
      state.failSettlementLocks = 0;
      errors.mockRestore();
      expect(state.billings.get("v")).toMatchObject({ status: "pending", credits_charged: EXPECTED_CHARGE });
      expect(billing.readQualityGateRepairStops(breakdown("v"))).toHaveLength(1);

      expect(await billing.settlePendingQualityGateStops(USER)).toBe(1);
      expect(await billing.settlePendingQualityGateStops(USER)).toBe(0);
      expect(refunds()).toEqual([expect.objectContaining({ amount: EXPECTED_CHARGE })]);
      expect(user()).toMatchObject({ diamonds: 100 });
    });

    it("ger varje samtidig begäran om samma stopp en enda återbetalning", async () => {
      await paidRepairOnStoppedVersion();
      await Promise.all([repairFailed("v", "r3"), repairFailed("v", "r3"), repairFailed("v", "r3")]);
      expect(billing.readQualityGateRepairStops(breakdown("v"))).toHaveLength(1);
      expect(refunds()).toEqual([expect.objectContaining({ amount: EXPECTED_CHARGE })]);
      expect(user()).toMatchObject({ diamonds: 100 });
    });

    // SM-200 (the coordinator's decision 2026-12-13 under policy B, «interna
    // kostnads-/omförsöksskydd behålls»; not the owner's words): an internal
    // cap per version. Here the stream's booking (`bookWaivedVersionRepair`)
    // runs against the real cap, booking, note and stop functions.
    describe("SM-200: ett internt tak per version", () => {
      const autofixBooking = (versionId: string, claimKey: string, acceptPaid = false) =>
        waivedRepair.bookWaivedVersionRepair({ chatId: CHAT, versionId, claimKey, acceptPaid });
      /** A delivered version: its order is closed, so a repair of it is its own order (R2). */
      const approvedVersion = async (versionId: string) => {
        seedOrder(versionId, { free_generation_eligible: false, claim_keys: ["base", "r1", "r2"], price_breakdown: { qualityGateOrder: "approved" } });
        await settle(versionId);
      };
      /** The stream's ordinary autofix of the version, its usage, and the gate's final verdict on it. */
      const failedAutofix = async (versionId: string, claimKey: string, verdict: "rejected" | "our_fault" = "rejected") => {
        await expect(autofixBooking(versionId, claimKey)).resolves.toEqual({ kind: "none", openOrder: false });
        repairUsage(versionId, claimKey);
        await settle(versionId);
        gateRow(versionId, "failed");
        await repairFailed(versionId, claimKey, { verdict });
      };
      const expectCapRefusal = async (booking: Awaited<ReturnType<typeof autofixBooking>>, reopensAt: Date) => {
        expect(booking.kind).toBe("refused");
        const response = (booking as { response: Response }).response;
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          success: false,
          error: billing.qualityGateVersionRepairCapMessage(reopensAt),
          code: billing.QUALITY_GATE_VERSION_REPAIR_CAP_CODE,
          limitReached: true,
          reopensAt: reopensAt.toISOString(),
        });
      };
      const capOf = async (versionId: string, now?: Date, chatId = CHAT) =>
        billing.getQualityGateVersionRepairCap({ versionId, chatId }, now);
      const stopAt = (claimKey: string, hours: number, verdict: "rejected" | "our_fault" = "rejected") =>
        ({ claimKey, verdict, stoppedAt: hoursAgo(hours).toISOString() });

      it("nekar den fjärde autofixen i strömmen före allt arbete efter tre fällda, utan att spärra kontot eller röra en annan version", async () => {
        seedUser({ diamonds: 100, free_generation_available: false });
        await approvedVersion("a");
        await failedAutofix("a", "fix1");
        await failedAutofix("a", "fix2");
        expect(await capOf("a")).toEqual({ capped: false });
        await failedAutofix("a", "fix3");

        const firstStop = billing.readQualityGateRepairStops(breakdown("a"))[0]!;
        const cap = await capOf("a");
        expect(cap).toEqual({
          capped: true,
          rejections: 3,
          reopensAt: new Date(Date.parse(firstStop.stoppedAt) + billing.QUALITY_GATE_BUILD_BLOCK_WINDOW_MS),
        });
        await expectCapRefusal(await autofixBooking("a", "fix4"), (cap as { reopensAt: Date }).reopensAt);
        // Refused before any work: the request was never noted, so nothing of it can be charged.
        expect(billing.readQualityGateRepairRequests(breakdown("a"))).toEqual(["fix1", "fix2", "fix3"]);
        // Each stopped repair cost 0, the account is not blocked, and another version runs as before.
        expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
        expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
        await approvedVersion("b");
        await expect(autofixBooking("b", "fixb")).resolves.toEqual({ kind: "none", openOrder: false });
        expect(await capOf("b")).toEqual({ capped: false });
      });

      // Fynd V2 on #2232: another chat's version id never reads that version's
      // cap, so its text and `reopensAt` never leak into a foreign chat.
      it("V2: läser aldrig taket på en annan chatts version", async () => {
        seedUser({ diamonds: 100, free_generation_available: false });
        await approvedVersion("a");
        for (const key of ["fix1", "fix2", "fix3"]) await failedAutofix("a", key);
        expect(await capOf("a")).toMatchObject({ capped: true });

        expect(await capOf("a", undefined, "another-chat")).toEqual({ capped: false });
        await expect(waivedRepair.bookWaivedVersionRepair({
          chatId: "another-chat", versionId: "a", claimKey: "foreign", acceptPaid: false,
        })).resolves.toEqual({ kind: "none", openOrder: false });
        expect(billing.readQualityGateRepairRequests(breakdown("a"))).toEqual(["fix1", "fix2", "fix3"]);
      });

      // SM-202: a restore (or rollback) copies the version into a new one. The
      // cap counts the stops of the whole restore group, so neither the copy
      // nor a second copy of the same source starts over at zero, and the
      // source counts its copies' stops too. Another chat's marker never counts.
      it("SM-202: en återställning nollar inte taket; gruppens stopp räknas ihop", async () => {
        seedUser({ diamonds: 100, free_generation_available: false });
        await approvedVersion("src");
        await approvedVersion("copy1");
        await approvedVersion("copy2");
        const group = ["src", "copy1", "copy2"];
        for (const id of group) restoreGroups.set(id, group);
        await failedAutofix("src", "fix1");
        await failedAutofix("copy1", "fix2");
        // Two in the group: none of its versions is capped yet, each alone has fewer.
        expect(await capOf("copy2")).toEqual({ capped: false });
        await failedAutofix("copy1", "fix3");

        const firstStop = billing.readQualityGateRepairStops(breakdown("src"))[0]!;
        const expected = {
          capped: true, rejections: 3,
          reopensAt: new Date(Date.parse(firstStop.stoppedAt) + billing.QUALITY_GATE_BUILD_BLOCK_WINDOW_MS),
        };
        // Each version alone has fewer than three; the group has three.
        expect(await capOf("copy1")).toEqual({ capped: false });
        for (const id of group) {
          expect(await billing.getQualityGateVersionRepairCap({ versionId: id, chatId: CHAT, restoreGroupVersionIds: group }))
            .toEqual(expected);
        }
        // The stream's autofix reads the group: a fresh copy is refused before any work, and so is the source.
        await expectCapRefusal(await autofixBooking("copy2", "fix4"), expected.reopensAt);
        await expectCapRefusal(await autofixBooking("src", "fix5"), expected.reopensAt);
        expect(billing.readQualityGateRepairRequests(breakdown("copy2"))).toEqual([]);
        // Not counted toward the account's block, as before.
        expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
        // A version of another chat in the list is never read (V2 on #2232).
        expect(await billing.getQualityGateVersionRepairCap({ versionId: "copy2", chatId: "another-chat",
          restoreGroupVersionIds: group })).toEqual({ capped: false });
      });

      it("räknar reparationsruttens vanliga betalda reparationer med strömmens autofixar", async () => {
        seedUser({ diamonds: 100, free_generation_available: false });
        await approvedVersion("a");
        for (const key of ["r1", "r2"]) {
          repairUsage("a", key);
          await settle("a");
          gateRow("a", "failed");
          await repairFailed("a", key, { ordinaryPaid: true });
        }
        expect(await capOf("a")).toEqual({ capped: false });
        await failedAutofix("a", "fix1");
        expect(await capOf("a")).toMatchObject({ capped: true, rejections: 3 });
        expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      });

      it("bokar aldrig en uttryckligen betald reparation på en version med tre fällda, men låter en gratis reparation gå", async () => {
        seedUser({ diamonds: 100, free_generation_available: false });
        // Our fault stopped the order: it gives the two free repairs and never counts.
        await stopped("v", "our_fault");
        await book("v", "f1");
        await book("v", "f2");
        for (const key of ["p1", "p2", "p3"]) {
          const booking = await autofixBooking("v", key, true);
          expect(booking).toMatchObject({ kind: "booked", repair: { paid: true } });
          repairUsage("v", key);
          await settle("v");
          await repairFailed("v", key);
        }
        const cap = await capOf("v");
        expect(cap).toMatchObject({ capped: true, rejections: 3 });

        await expectCapRefusal(await autofixBooking("v", "p4", true), (cap as { reopensAt: Date }).reopensAt);
        expect(billing.readStreamInterruptionRepairs(breakdown("v"))).toEqual({ free: ["f1", "f2"], paid: ["p1", "p2", "p3"] });
        // The block counts the three the customer accepted, as before; the cap adds nothing to it.
        expect(await billing.getQualityGateBuildBlock(USER)).toMatchObject({ blocked: true, rejections: 3 });
        // A free repair is the customer's right: one given back can be booked again.
        await billing.releaseStreamInterruptionRepair({ versionId: "v", claimKey: "f1" });
        await expect(autofixBooking("v", "f3")).resolves.toMatchObject({ kind: "booked", repair: { paid: false } });
      });

      it("räknar aldrig vårt eget fel", async () => {
        seedUser({ diamonds: 100, free_generation_available: false });
        seedOrder("a", { price_breakdown: { qualityGateOrder: "approved", qualityGateRepairStops: [
          stopAt("o1", 6, "our_fault"), stopAt("o2", 5, "our_fault"), stopAt("o3", 4, "our_fault"),
          stopAt("x1", 3), stopAt("x2", 2),
        ] } });
        expect(await capOf("a")).toEqual({ capped: false });
      });

      it("släpper när fönstret passerat, räknat från den äldsta av de tre senaste", async () => {
        seedUser({ diamonds: 100, free_generation_available: false });
        seedOrder("a", { price_breakdown: { qualityGateOrder: "approved", qualityGateRepairStops: [
          stopAt("x0", 25), stopAt("x1", 20), stopAt("x2", 10), stopAt("x3", 5), stopAt("x4", 1),
        ] } });
        const now = new Date();
        const cap = await capOf("a", now);
        const reopensAt = new Date(Date.parse(stopAt("x2", 10).stoppedAt) + billing.QUALITY_GATE_BUILD_BLOCK_WINDOW_MS);
        expect(cap).toMatchObject({ capped: true, rejections: 4 });
        expect(Math.abs((cap as { reopensAt: Date }).reopensAt.getTime() - reopensAt.getTime())).toBeLessThan(1_000);
        const lifts = (cap as { reopensAt: Date }).reopensAt.getTime();
        expect(await capOf("a", new Date(lifts - 1))).toMatchObject({ capped: true, rejections: 3 });
        expect(await capOf("a", new Date(lifts + 1))).toEqual({ capped: false });
      });

      it("släpps av admins återöppning av kontot, och nya fällda räknas igen", async () => {
        seedUser({ diamonds: 100, free_generation_available: false });
        await approvedVersion("a");
        for (const key of ["fix1", "fix2", "fix3"]) await failedAutofix("a", key);
        expect(await capOf("a")).toMatchObject({ capped: true });

        // None of them counts toward the block, so the block releases none;
        // the answer still says the version's cap was lifted (SM-206).
        expect(await billing.reopenQualityGateBuildBlock({ userId: USER, actorId: "admin-1" }))
          .toEqual({ released: 0, versionRepairCapsReleased: 1 });
        expect(breakdown("a")).toMatchObject({ qualityGateRepairStopsReleasedAt: expect.any(String) });
        expect(await capOf("a")).toEqual({ capped: false });

        await new Promise((resolve) => setTimeout(resolve, 2));
        for (const key of ["fix4", "fix5", "fix6"]) await failedAutofix("a", key);
        expect(await capOf("a")).toMatchObject({ capped: true, rejections: 3 });
      });

      it("läser inget tak för en version utan markör eller utan stopp", async () => {
        seedUser({ diamonds: 100 });
        expect(await capOf("missing")).toEqual({ capped: false });
        seedOrder("o");
        expect(await capOf("o")).toEqual({ capped: false });
      });
    });
  });

  // SM-198: a paid repair a verdict from outside its own request fails (the
  // watchdog, `/quality-gate`, a chain resumed under a new key, a deploy
  // repair aborting a hung row) costs 0 too: the verdict stops the version's
  // open repair, the request whose result is on the version now.
  describe("SM-198: ett utslag utan begärans nyckel fäller den öppna reparationen", () => {
    type OrderTx = { execute: (query: SQL) => Promise<unknown> };
    const inTx = (fn: (tx: OrderTx) => Promise<unknown>) =>
      (fake.db as { transaction: (fn: (tx: OrderTx) => Promise<unknown>) => Promise<unknown> }).transaction(fn);
    const twoRowsCharge = calculateCustomerCharge({ providerCostMicroUsd: 2 * COST_MICRO_USD, ...PRICING }).credits;
    /**
     * What `establishGenerationBilling`'s conflict branch writes when the
     * stream commits an autofix in place: the request becomes the open repair
     * (the SQL itself is proven in the Postgres lane).
     */
    const committedInPlace = (versionId: string, claimKey: string) => {
      const row = state.billings.get(versionId)!;
      row.price_breakdown = { ...(row.price_breakdown as Row), qualityGateOpenRepair: { claimKey } };
    };
    /** An approved order whose noted autofix `fix` overwrote it in place and was charged. */
    const notedAutofixOnApprovedOrder = async (versionId = "a") => {
      seedUser({ diamonds: 100 });
      seedOrder(versionId, { free_generation_eligible: false, claim_keys: ["base"], price_breakdown: { qualityGateOrder: "approved" } });
      await billing.noteOrdinaryRepairRequest({ versionId, chatId: CHAT, claimKey: "fix" });
      committedInPlace(versionId, "fix");
      repairUsage(versionId, "fix");
      await settle(versionId);
      expect(state.billings.get(versionId)).toMatchObject({ credits_charged: twoRowsCharge });
      gateRow(versionId, "failed");
    };
    const gaveBackTheRepair = (versionId = "a") => {
      expect(state.billings.get(versionId)).toMatchObject({ credits_charged: EXPECTED_CHARGE });
      expect(refunds()).toEqual([expect.objectContaining({ amount: twoRowsCharge - EXPECTED_CHARGE })]);
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
    };

    it("vakthunden (vårt fel, ingen begäran) fäller den noterade autofixen och stänger den", async () => {
      await notedAutofixOnApprovedOrder();
      // The settlement's rewrite of the breakdown keeps the open repair.
      expect(order.readQualityGateOpenRepair(breakdown("a"))).toEqual({ claimKey: "fix" });

      await billing.settleFailedOrder({ chatId: CHAT, versionId: "a", userId: USER, verdict: "our_fault", source: "stale_verification" });

      expect(billing.readQualityGateRepairStops(breakdown("a"))).toEqual([
        { claimKey: "fix", verdict: "our_fault", stoppedAt: expect.any(String) },
      ]);
      expect(breakdown("a")).toMatchObject({ qualityGateOrder: "approved" });
      expect(breakdown("a")).not.toHaveProperty("qualityGateOpenRepair");
      gaveBackTheRepair();
      // Our fault never counts toward the version's repair cap or the block.
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
    });

    it("/quality-gate:s utslag utan begäran fäller den öppna autofixen, en gång", async () => {
      await notedAutofixOnApprovedOrder();
      const routeSettle = () => billing.settleGenerationBillingAfterVerification({
        chatId: CHAT, versionId: "a", userId: USER, qualityGateVerdict: "rejected" });

      await Promise.all([routeSettle(), routeSettle()]);

      expect(billing.readQualityGateRepairStops(breakdown("a"))).toEqual([expect.objectContaining({ claimKey: "fix", verdict: "rejected" })]);
      gaveBackTheRepair();
    });

    it("en kedja som återupptagits under en ny nyckel fäller den öppna autofixen, inte den nya nyckeln", async () => {
      await notedAutofixOnApprovedOrder();

      await billing.settleGenerationBilling({ chatId: CHAT, versionId: "a", userId: USER, isTest: false,
        qualityGateVerdict: "rejected", repairRequest: { claimKey: "resumed-run" } });

      expect(billing.readQualityGateRepairStops(breakdown("a")).map((stop) => stop.claimKey)).toEqual(["fix"]);
      gaveBackTheRepair();
    });

    it("deployreparationens avbrott av en hängd rad fäller den betalda reparation som körde där", async () => {
      seedUser({ diamonds: 100 });
      seedOrder("a", { free_generation_eligible: false, claim_keys: ["base", "dep"], price_breakdown: { qualityGateOrder: "approved" } });
      // The deploy repair (or the repair route) marks its paid request under the lease.
      expect(await billing.markQualityGateOpenRepair({ chatId: CHAT, versionId: "a",
        repairRequest: { claimKey: "dep", ordinaryPaid: true } })).toEqual({ previous: null });
      repairUsage("a", "dep");
      await settle("a");
      gateRow("a", "failed");

      await billing.settleFailedOrder({ chatId: CHAT, versionId: "a", userId: USER, verdict: "our_fault", source: "build_error_repair_aborted" });

      expect(billing.readQualityGateRepairStops(breakdown("a"))).toEqual([expect.objectContaining({ claimKey: "dep", verdict: "our_fault" })]);
      gaveBackTheRepair();
    });

    it("en betald bokning på en stoppad version fälls av vakthunden som vårt fel, och räknas inte i spärren", async () => {
      seedUser({ diamonds: 100 });
      await stopped("v");
      await book("v", "r1");
      await book("v", "r2");
      expect(await book("v", "r3", true)).toBe("paid");
      committedInPlace("v", "r3");
      for (const key of ["r1", "r2", "r3"]) repairUsage("v", key);
      await settle("v");
      expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
      expect(order.readQualityGateOpenRepair(breakdown("v"))).toEqual({ claimKey: "r3" });

      await billing.settleFailedOrder({ chatId: CHAT, versionId: "v", userId: USER, verdict: "our_fault", source: "stale_verification" });

      expect(billing.readQualityGateRepairStops(breakdown("v"))).toEqual([
        expect.objectContaining({ claimKey: "r3", verdict: "our_fault", acceptedPaid: true }),
      ]);
      expect(user()).toMatchObject({ diamonds: 100 });
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
    });

    it("stoppar ingenting när den öppna reparationen är gratis, okänd för markören eller versionen inte är fälld", async () => {
      seedUser({ diamonds: 100 });
      seedOrder("a", { free_generation_eligible: false, claim_keys: ["base", "free-run"], price_breakdown: { qualityGateOrder: "approved" } });
      // A repair the route ran without the paid word (a free one) is marked without it.
      await billing.markQualityGateOpenRepair({ chatId: CHAT, versionId: "a", repairRequest: { claimKey: "free-run" } });
      gateRow("a", "failed");
      await billing.settleFailedOrder({ chatId: CHAT, versionId: "a", userId: USER, verdict: "rejected", source: "test" });
      // A request the stream committed but never noted as a repair (a retry of the build's own commit).
      committedInPlace("a", "base");
      await billing.settleFailedOrder({ chatId: CHAT, versionId: "a", userId: USER, verdict: "rejected", source: "test" });
      // A noted autofix whose version is not failed now.
      await billing.noteOrdinaryRepairRequest({ versionId: "a", chatId: CHAT, claimKey: "fix" });
      committedInPlace("a", "fix");
      gateRow("a", "verifying");
      await billing.settleFailedOrder({ chatId: CHAT, versionId: "a", userId: USER, verdict: "rejected", source: "test" });

      expect(breakdown("a")).not.toHaveProperty("qualityGateRepairStops");
      expect(refunds()).toEqual([]);
    });

    it("en öppen beställning fälls som förut, och stoppet stänger den öppna reparationen", async () => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("o", { claim_keys: ["base"] });
      await billing.noteOrdinaryRepairRequest({ versionId: "o", chatId: CHAT, claimKey: "fix" });
      committedInPlace("o", "fix");
      await stopped("o");

      expect(breakdown("o")).toMatchObject({ qualityGateOrder: "stopped", qualityGateStop: "rejected" });
      expect(breakdown("o")).not.toHaveProperty("qualityGateOpenRepair");
      expect(breakdown("o")).not.toHaveProperty("qualityGateRepairStops");
    });

    it("ett godkännande och kundens egen ändring stänger den öppna reparationen, också på en beställning som inte är öppen", async () => {
      await notedAutofixOnApprovedOrder("a");
      gateRow("a", "passed", "promoted");
      await inTx((tx) => order.markQualityGateOrderApproved(tx, "a", new Date()));
      expect(breakdown("a")).not.toHaveProperty("qualityGateOpenRepair");
      expect(breakdown("a")).toMatchObject({ qualityGateOrder: "approved" });

      seedOrder("b", { free_generation_eligible: false, claim_keys: ["base"], price_breakdown: { qualityGateOrder: "approved" } });
      await billing.noteOrdinaryRepairRequest({ versionId: "b", chatId: CHAT, claimKey: "fix" });
      committedInPlace("b", "fix");
      await inTx((tx) => order.markQualityGateOrderEdited(tx, "b", new Date()));
      // The approved order stays approved; only the open repair is closed.
      expect(breakdown("b")).toMatchObject({ qualityGateOrder: "approved" });
      expect(breakdown("b")).not.toHaveProperty("qualityGateEditedAt");
      expect(breakdown("b")).not.toHaveProperty("qualityGateOpenRepair");

      // A later verdict on either finds no open repair.
      for (const versionId of ["a", "b"]) {
        gateRow(versionId, "failed");
        await billing.settleFailedOrder({ chatId: CHAT, versionId, userId: USER, verdict: "rejected", source: "test" });
        expect(breakdown(versionId)).not.toHaveProperty("qualityGateRepairStops");
      }
    });

    it("nästa reparation som skriver versionen ersätter den öppna, så den tidigare fälls inte i dess ställe", async () => {
      await notedAutofixOnApprovedOrder();
      await billing.markQualityGateOpenRepair({ chatId: CHAT, versionId: "a", repairRequest: { claimKey: "free-run" } });

      await billing.settleFailedOrder({ chatId: CHAT, versionId: "a", userId: USER, verdict: "rejected", source: "test" });

      expect(breakdown("a")).not.toHaveProperty("qualityGateRepairStops");
      expect(order.readQualityGateOpenRepair(breakdown("a"))).toEqual({ claimKey: "free-run" });
    });

    it("ett namngivet stopp av en annan begäran lämnar den öppna reparationen kvar", async () => {
      await notedAutofixOnApprovedOrder();
      await billing.noteOrdinaryRepairRequest({ versionId: "a", chatId: CHAT, claimKey: "cut" });
      // SM-180: our provider cut another autofix short; it names itself.
      await billing.recordOurFaultRepairInterruption({ chatId: CHAT, versionId: "a", claimKey: "cut" });

      expect(billing.readQualityGateRepairStops(breakdown("a")).map((stop) => stop.claimKey)).toEqual(["cut"]);
      expect(order.readQualityGateOpenRepair(breakdown("a"))).toEqual({ claimKey: "fix" });
    });

    it("markerar aldrig en markör i en annan chatt eller en kampanjplats", async () => {
      seedOrder("c", { campaign_entitlement_id: "ent_1", campaign_phase: "first" });
      seedOrder("d");
      expect(await billing.markQualityGateOpenRepair({ chatId: CHAT, versionId: "c", repairRequest: { claimKey: "k" } })).toBeNull();
      expect(await billing.markQualityGateOpenRepair({ chatId: "other", versionId: "d", repairRequest: { claimKey: "k" } })).toBeNull();
      expect(await billing.markQualityGateOpenRepair({ chatId: CHAT, versionId: "missing", repairRequest: { claimKey: "k" } })).toBeNull();
      expect(breakdown("c")).not.toHaveProperty("qualityGateOpenRepair");
      expect(breakdown("d")).not.toHaveProperty("qualityGateOpenRepair");
    });

    // Point 5 of the review of #2246: a route that marked itself open and then
    // wrote nothing must not keep the place of the paid autofix whose code is
    // still on the version.
    describe("punkt 5: platsen går tillbaka när reparationen inte skrev något", () => {
      it("markeringen svarar med den reparation den ersatte, och återställningen ger platsen tillbaka", async () => {
        await notedAutofixOnApprovedOrder();
        const marked = await billing.markQualityGateOpenRepair({ chatId: CHAT, versionId: "a",
          repairRequest: { claimKey: "route", ordinaryPaid: true } });
        expect(marked).toEqual({ previous: { claimKey: "fix" } });

        expect(await billing.restoreQualityGateOpenRepair({ chatId: CHAT, versionId: "a", claimKey: "route",
          previous: marked!.previous })).toBe(true);
        expect(order.readQualityGateOpenRepair(breakdown("a"))).toEqual({ claimKey: "fix" });

        // A later verdict that names no request stops the autofix again.
        await billing.settleFailedOrder({ chatId: CHAT, versionId: "a", userId: USER, verdict: "rejected", source: "test" });
        expect(billing.readQualityGateRepairStops(breakdown("a")).map((stop) => stop.claimKey)).toEqual(["fix"]);
        gaveBackTheRepair();
      });

      it("återställer också efter rutens eget stopp av sin begäran", async () => {
        await notedAutofixOnApprovedOrder();
        // The route's preflight put its key on the marker.
        const row = state.billings.get("a")!;
        row.claim_keys = [...(row.claim_keys as string[]), "route"];
        const marked = await billing.markQualityGateOpenRepair({ chatId: CHAT, versionId: "a",
          repairRequest: { claimKey: "route", ordinaryPaid: true } });
        await billing.recordOurFaultRepairInterruption({ chatId: CHAT, versionId: "a", claimKey: "route", ordinaryPaid: true });
        expect(breakdown("a")).not.toHaveProperty("qualityGateOpenRepair");

        expect(await billing.restoreQualityGateOpenRepair({ chatId: CHAT, versionId: "a", claimKey: "route",
          previous: marked!.previous })).toBe(true);
        expect(order.readQualityGateOpenRepair(breakdown("a"))).toEqual({ claimKey: "fix" });
      });

      it("tar bort sin egen plats när det inte fanns någon före", async () => {
        seedOrder("a", { free_generation_eligible: false, claim_keys: ["base"], price_breakdown: { qualityGateOrder: "approved" } });
        const marked = await billing.markQualityGateOpenRepair({ chatId: CHAT, versionId: "a", repairRequest: { claimKey: "route" } });
        expect(marked).toEqual({ previous: null });

        expect(await billing.restoreQualityGateOpenRepair({ chatId: CHAT, versionId: "a", claimKey: "route",
          previous: null })).toBe(true);
        expect(breakdown("a")).not.toHaveProperty("qualityGateOpenRepair");
      });

      it("lämnar platsen orörd efter ett godkännande eller en nyare reparation", async () => {
        await notedAutofixOnApprovedOrder();
        const marked = await billing.markQualityGateOpenRepair({ chatId: CHAT, versionId: "a", repairRequest: { claimKey: "route" } });
        await billing.markQualityGateOpenRepair({ chatId: CHAT, versionId: "a", repairRequest: { claimKey: "newer" } });
        expect(await billing.restoreQualityGateOpenRepair({ chatId: CHAT, versionId: "a", claimKey: "route",
          previous: marked!.previous })).toBe(false);
        expect(order.readQualityGateOpenRepair(breakdown("a"))).toEqual({ claimKey: "newer" });

        gateRow("a", "passed", "promoted");
        await inTx((tx) => order.markQualityGateOrderApproved(tx, "a", new Date()));
        expect(await billing.restoreQualityGateOpenRepair({ chatId: CHAT, versionId: "a", claimKey: "newer",
          previous: { claimKey: "fix" } })).toBe(false);
        expect(breakdown("a")).not.toHaveProperty("qualityGateOpenRepair");
      });

      it("återställer inte en tidigare reparation som redan är fälld", async () => {
        await notedAutofixOnApprovedOrder();
        await billing.settleFailedOrder({ chatId: CHAT, versionId: "a", userId: USER, verdict: "rejected", source: "test" });
        expect(billing.readQualityGateRepairStops(breakdown("a")).map((stop) => stop.claimKey)).toEqual(["fix"]);
        await billing.markQualityGateOpenRepair({ chatId: CHAT, versionId: "a", repairRequest: { claimKey: "route" } });

        expect(await billing.restoreQualityGateOpenRepair({ chatId: CHAT, versionId: "a", claimKey: "route",
          previous: { claimKey: "fix" } })).toBe(true);
        expect(breakdown("a")).not.toHaveProperty("qualityGateOpenRepair");
      });
    });

    // Points 1 and 4 of the review of #2246: a route's paid request that our
    // fault ended (its time budget, its lease, the fixer's provider) is stopped
    // as `our_fault` and settled at once.
    it("en betald begäran som vårt fel avbröt fälls som vårt fel och avräknas direkt", async () => {
      seedUser({ diamonds: 100 });
      seedOrder("a", { free_generation_eligible: false, claim_keys: ["base", "dep"], price_breakdown: { qualityGateOrder: "approved" } });
      repairUsage("a", "dep");
      await settle("a");
      expect(state.billings.get("a")).toMatchObject({ credits_charged: twoRowsCharge });
      // The row went back to `pending`: no verdict, the version is not failed.
      gateRow("a", "pending");
      // No caller names the account: settlement resolves it from the chat.
      state.chatOwner = USER;

      expect(await billing.settleRepairInterruptedByOurFault({ chatId: CHAT, versionId: "a",
        repairRequest: { claimKey: "dep", ordinaryPaid: true }, source: "build_error_repair_interrupted" })).toBe(true);

      expect(billing.readQualityGateRepairStops(breakdown("a"))).toEqual([expect.objectContaining({ claimKey: "dep", verdict: "our_fault" })]);
      gaveBackTheRepair();
      expect(await billing.getQualityGateBuildBlock(USER)).toEqual({ blocked: false });
      // Once: a second call stops nothing.
      expect(await billing.settleRepairInterruptedByOurFault({ chatId: CHAT, versionId: "a",
        repairRequest: { claimKey: "dep", ordinaryPaid: true }, source: "build_error_repair_interrupted" })).toBe(false);
    });

    it("en gratis begäran har inget att ge tillbaka", async () => {
      seedUser({ diamonds: 100 });
      seedOrder("a", { free_generation_eligible: false, claim_keys: ["base", "free-run"], price_breakdown: { qualityGateOrder: "approved" } });

      expect(await billing.settleRepairInterruptedByOurFault({ chatId: CHAT, versionId: "a",
        repairRequest: { claimKey: "free-run" }, source: "repair_route_provider_fault" })).toBe(false);
      expect(breakdown("a")).not.toHaveProperty("qualityGateRepairStops");
    });

    // P1 and P2 on the final review of #2246: the repair route ends a paid
    // booking that our failure cut short (a crash, an unreachable verify lane,
    // the fixer's provider, our install tooling) the way the deploy repair
    // does: the stop first, the booking back after. Here the route's two calls
    // run against the real booking, stop and settlement.
    describe("reparationsruttens eget fel på en betald bokning (P1, P2)", () => {
      const paidThirdRepair = async () => {
        seedUser({ diamonds: 100 });
        await stopped("v");
        await book("v", "r1");
        await book("v", "r2");
        expect(await book("v", "r3", true)).toBe("paid");
        for (const key of ["r1", "r2", "r3"]) repairUsage("v", key);
        // No caller names the account: settlement resolves it from the chat.
        state.chatOwner = USER;
      };
      const stopAsOurFault = () => billing.settleRepairInterruptedByOurFault({ chatId: CHAT, versionId: "v",
        repairRequest: { claimKey: "r3", ordinaryPaid: true }, source: "repair_route_crash" });
      const giveBack = () => billing.releaseStreamInterruptionRepair({ versionId: "v", claimKey: "r3", includePaid: true });

      it("utan rättningen (bara gratisbokningen tillbaka) debiteras den", async () => {
        await paidThirdRepair();
        await billing.releaseStreamInterruptionRepair({ versionId: "v", claimKey: "r3" });
        await settle("v");
        expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
      });

      it("stoppet först och bokningen sedan: kostar 0, journalförs som vårt fel en gång och räknas inte i taket", async () => {
        await paidThirdRepair();
        expect(await stopAsOurFault()).toBe(true);
        await giveBack();
        await settle("v");

        expect(billing.readQualityGateRepairStops(breakdown("v"))).toEqual([
          expect.objectContaining({ claimKey: "r3", verdict: "our_fault", acceptedPaid: true }),
        ]);
        expect(billing.readStreamInterruptionRepairs(breakdown("v")).paid).toEqual([]);
        expect(user()).toMatchObject({ diamonds: 100 });
        expect(state.transactions.filter((row) => row.type === "generation_usage")).toEqual([]);
        expect(await billing.getQualityGateVersionRepairCap({ versionId: "v", chatId: CHAT })).toEqual({ capped: false });
        // G10: once.
        expect(await stopAsOurFault()).toBe(false);
      });

      it("bokningen först (ordningen före P1): stoppet hittar ingen betald bokning och skrivs inte", async () => {
        await paidThirdRepair();
        await giveBack();
        expect(await stopAsOurFault()).toBe(false);
        expect(breakdown("v")).not.toHaveProperty("qualityGateRepairStops");
      });
    });
  });

  // R3: the catch-up's «never throws» covers its own read too.
  it("låter ikappkörningen svara 0 utan att kasta när kontots utslag inte går att läsa (R3)", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const down = vi.spyOn(fake.db as { select: () => unknown }, "select").mockImplementation(() => {
      throw new Error("connection terminated unexpectedly");
    });
    await expect(billing.settlePendingQualityGateStops(USER)).resolves.toBe(0);
    down.mockRestore();
    expect(errors).toHaveBeenCalledWith(
      "[generation-billing] Unsettled quality-gate stops unreadable:",
      "connection terminated unexpectedly",
    );
    errors.mockRestore();
  });
});

// SM-170: a failed call that consumed tokens is our provider cost only, also a
// response cut at the length cap: the customer's price stays what it was (the
// coordinator's decision on findings F1, F2 and F4 of #2235).
describe("SM-170: misslyckade anrop med tokens", () => {
  const charge = (providerCostMicroUsd: number) => calculateCustomerCharge({ providerCostMicroUsd, ...PRICING });
  const gateRow = (versionId: string, verification_state: string, release_state = "draft") =>
    state.versions.set(versionId, { id: versionId, chat_id: CHAT, verification_state, release_state });
  /** The version's own call, failed with this code after it consumed its tokens. */
  const failMainCall = (versionId: string, errorCode: string) =>
    Object.assign(state.usage.find((row) => row.id === `usage_${versionId}`)!, { ok: false, error_code: errorCode });
  /** One more call on the version, failed with this code after it consumed its tokens. */
  const failedCall = (versionId: string, errorCode: string) =>
    state.usage.push({
      ...state.usage.find((row) => row.id === `usage_${versionId}`)!,
      id: `usage_${versionId}_${errorCode}`,
      ok: false,
      error_code: errorCode,
    });

  it("debiterar inte ett avkortat steg i en godkänd version men räknar det i vår kostnad", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("v1");
    failedCall("v1", "output_truncated");
    gateRow("v1", "passed");

    expect(await settle("v1")).toMatchObject({
      status: "charged",
      creditsCharged: EXPECTED_CHARGE,
      providerCostMicroUsd: 2 * COST_MICRO_USD,
    });
    expect(state.billings.get("v1")).toMatchObject({
      provider_cost_microusd: 2 * COST_MICRO_USD,
      provider_cost_ore: charge(2 * COST_MICRO_USD).providerCostOre,
      billable_ore: charge(COST_MICRO_USD).billableOre,
    });
  });

  it("debiterar inte en återställd version vars enda steg klipptes, men räknar steget i vår kostnad", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    // Finalize's marker for a recovered version that was not our fault: no waiver.
    seedVersion("cut", { free_generation_eligible: false });
    failMainCall("cut", "output_truncated");

    expect(await settle("cut")).toMatchObject({
      status: "zero_cost",
      creditsCharged: 0,
      providerCostMicroUsd: COST_MICRO_USD,
    });
    expect(user()).toMatchObject({ diamonds: 100 });
    expect(state.billings.get("cut")?.price_breakdown).toMatchObject({
      calls: [expect.objectContaining({ usageId: "usage_cut", errorCode: "output_truncated", customerBillable: false })],
    });
  });

  it("lämnar ett strömfel med usage i en återställd version efter vårt fel gratis, men räknar det i vår kostnad", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("recovered", { free_generation_eligible: false, price_breakdown: { streamInterruptionWaived: true } });
    failMainCall("recovered", "provider_stream_error");

    expect(await settle("recovered")).toMatchObject({
      status: billing.STREAM_INTERRUPTED_UNBILLED_STATUS,
      creditsCharged: 0,
      providerCostMicroUsd: COST_MICRO_USD,
    });
    expect(state.billings.get("recovered")).toMatchObject({
      provider_cost_microusd: COST_MICRO_USD,
      provider_cost_ore: charge(COST_MICRO_USD).providerCostOre,
    });
    expect(user()).toMatchObject({ diamonds: 100 });
  });

  it("låter ett leverantörsfel i en version som sedan gick klart stå utanför kundens pris men inte utanför vår kostnad", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("v1");
    failedCall("v1", "provider_stream_error");
    gateRow("v1", "passed");

    expect(await settle("v1")).toMatchObject({
      status: "charged",
      creditsCharged: EXPECTED_CHARGE,
      providerCostMicroUsd: 2 * COST_MICRO_USD,
    });
    expect(state.billings.get("v1")).toMatchObject({
      provider_cost_ore: charge(2 * COST_MICRO_USD).providerCostOre,
      billable_ore: charge(COST_MICRO_USD).billableOre,
      price_breakdown: expect.objectContaining({
        calls: expect.arrayContaining([
          expect.objectContaining({ usageId: "usage_v1_provider_stream_error", errorCode: "provider_stream_error", customerBillable: false }),
        ]),
      }),
    });
  });

  it.each(["rejected", "our_fault"] as const)(
    "lämnar en slutligt stoppad beställning (%s) på 0 och räknar dess misslyckade anrop i vår kostnad",
    async (verdict) => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1");
      failedCall("v1", verdict === "rejected" ? "output_truncated" : "provider_stream_error");
      gateRow("v1", "failed");

      expect(
        await billing.settleGenerationBilling({ chatId: CHAT, versionId: "v1", userId: USER, isTest: false, qualityGateVerdict: verdict }),
      ).toMatchObject({ creditsCharged: 0, providerCostMicroUsd: 2 * COST_MICRO_USD });
      expect(state.billings.get("v1")).toMatchObject({
        credits_charged: 0,
        provider_cost_microusd: 2 * COST_MICRO_USD,
        provider_cost_ore: charge(2 * COST_MICRO_USD).providerCostOre,
      });
      expect(user()).toMatchObject({ diamonds: 100 });
    },
  );

  /** A repair request's model call on the version, under its claim key. */
  const repairCall = (versionId: string, claimKey: string, failed?: { errorCode: string }) =>
    state.usage.push({
      ...state.usage.find((row) => row.id === `usage_${versionId}`)!,
      id: `usage_${versionId}_${claimKey}${failed ? `_${failed.errorCode}` : ""}`,
      phase: "repair",
      meta: { claimKey },
      ...(failed && { ok: false, error_code: failed.errorCode }),
    });

  it("lämnar ett misslyckat anrop utanför kundens pris också när en stoppad reparation räknas bort", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("a", { free_generation_eligible: false, claim_keys: ["rep"], price_breakdown: { qualityGateOrder: "approved" } });
    failedCall("a", "provider_stream_error");
    repairCall("a", "rep");
    await settle("a");
    expect(state.billings.get("a")).toMatchObject({ credits_charged: charge(2 * COST_MICRO_USD).credits });
    gateRow("a", "failed");

    await billing.settleFailedOrder({
      chatId: CHAT, versionId: "a", userId: USER, verdict: "rejected", source: "test",
      repairRequest: { claimKey: "rep", ordinaryPaid: true },
    });

    // Left after the stopped request: the version's own call and our failed one.
    expect(state.billings.get("a")).toMatchObject({
      credits_charged: EXPECTED_CHARGE,
      provider_cost_microusd: 3 * COST_MICRO_USD,
    });
    expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
  });

  it("debiterar en betald reparation på en version med undantag utan dess misslyckade anrop", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("recovered", { free_generation_eligible: false, price_breakdown: { streamInterruptionWaived: true } });
    const book = (claimKey: string, acceptPaid?: boolean) =>
      billing.bookStreamInterruptionRepair({ versionId: "recovered", chatId: CHAT, claimKey, ...(acceptPaid && { acceptPaid }) });
    await book("r1");
    await book("r2");
    expect(await book("r3", true)).toBe("paid");
    for (const key of ["r1", "r2", "r3"]) repairCall("recovered", key);
    repairCall("recovered", "r3", { errorCode: "provider_stream_error" });

    expect(await settle("recovered")).toMatchObject({
      status: "charged",
      creditsCharged: EXPECTED_CHARGE,
      providerCostMicroUsd: 5 * COST_MICRO_USD,
    });
    expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
  });

  it("räknar ett misslyckat anrop utan tokens som förut: ingen kostnad, ingen ofullständig usage", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("v1");
    state.usage.push({
      id: "usage_v1_tokenless",
      version_id: "v1",
      chat_id: CHAT,
      user_id: USER,
      phase: "codegen",
      model: "h25-test-model",
      input_tokens: null,
      cached_input_tokens: null,
      cache_write_tokens: null,
      output_tokens: null,
      reasoning_tokens: null,
      cost_microusd: null,
      cost_breakdown: null,
      ok: false,
      error_code: "provider_aborted",
      created_at: new Date("2026-12-07T10:01:00.000Z"),
    });
    expect(await settle("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE, providerCostMicroUsd: COST_MICRO_USD });
  });
});

// Findings F1, F2 and F4 of the review of #2235: every row of the reviewer's
// before/after table, locked on the customer's price BEFORE SM-170 and on our
// own cost AFTER it (the coordinator's decision: the customer's price stays
// unchanged, a failed call with tokens is our cost only). Unit: one call costs
// COST_MICRO_USD and EXPECTED_CHARGE credits.
describe("Granskningen av #2235: kundens pris som före, vår kostnad som efter", () => {
  const charge = (providerCostMicroUsd: number) => calculateCustomerCharge({ providerCostMicroUsd, ...PRICING });
  const gateRow = (versionId: string, verification_state: string, release_state = "draft") =>
    state.versions.set(versionId, { id: versionId, chat_id: CHAT, verification_state, release_state });
  const base = (versionId: string) => state.usage.find((row) => row.id === `usage_${versionId}`)!;
  const failMain = (versionId: string, errorCode: string) => Object.assign(base(versionId), { ok: false, error_code: errorCode });
  const extra = (versionId: string, id: string, overrides: Row = {}) =>
    state.usage.push({ ...base(versionId), id: `usage_${versionId}_${id}`, ...overrides });
  const cut = { ok: false, error_code: "output_truncated" };
  const marker = (versionId: string) => state.billings.get(versionId)!;
  const ownCost = (calls: number) => ({
    provider_cost_microusd: calls * COST_MICRO_USD,
    provider_cost_ore: charge(calls * COST_MICRO_USD).providerCostOre,
  });

  it("T1: en godkänd version med ett avklippt anrop kostar kunden ett anrop, också efter tre avräkningar", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("v1");
    extra("v1", "cut", cut);
    gateRow("v1", "passed", "promoted");
    for (let run = 0; run < 3; run += 1) await settle("v1");

    expect(marker("v1")).toMatchObject({
      status: "charged",
      credits_charged: EXPECTED_CHARGE,
      billable_ore: charge(COST_MICRO_USD).billableOre,
      ...ownCost(2),
    });
    expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
  });

  it("T2: en återställd version vars huvudsteg klipptes kostar 0 utan gratisplats", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("cut", { free_generation_eligible: false, price_breakdown: { qualityGateOrder: "recovered" } });
    failMain("cut", "output_truncated");
    gateRow("cut", "failed");
    await settle("cut");

    expect(marker("cut")).toMatchObject({ status: "zero_cost", credits_charged: 0, billable_ore: 0, ...ownCost(1) });
    expect(user()).toMatchObject({ diamonds: 100 });
  });

  it("T3: samma version med gratisplats kvar tar platsen som förut och kostar 0", async () => {
    seedUser({ diamonds: 100, free_generation_available: true });
    seedVersion("cut", { price_breakdown: { qualityGateOrder: "recovered" } });
    failMain("cut", "output_truncated");
    gateRow("cut", "failed");
    await settle("cut");

    expect(marker("cut")).toMatchObject({
      status: "free_generation",
      credits_charged: 0,
      free_generation_applied: true,
      ...ownCost(1),
    });
  });

  it("T4: en autofix på plats som klipps på en avräknad version lägger inget till kundens pris", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("a", { free_generation_eligible: false, claim_keys: ["base"], price_breakdown: { qualityGateOrder: "approved" } });
    gateRow("a", "passed", "promoted");
    await settle("a");
    await billing.noteOrdinaryRepairRequest({ versionId: "a", chatId: CHAT, claimKey: "fix1" });
    extra("a", "fix1_cut", { ...cut, meta: { claimKey: "fix1" } });
    await settle("a");
    expect(marker("a")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE, ...ownCost(2) });

    gateRow("a", "failed");
    await billing.settleFailedOrder({
      chatId: CHAT, versionId: "a", userId: USER, verdict: "rejected", source: "test", repairRequest: { claimKey: "fix1" },
    });
    expect(marker("a")).toMatchObject({ credits_charged: EXPECTED_CHARGE, ...ownCost(2) });
    expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
  });

  it("T5: en gammal markör med ett avklippt steg debiteras inget i efterhand vid nästa avräkning", async () => {
    seedUser({ diamonds: 100 - EXPECTED_CHARGE, free_generation_available: false });
    seedOrder("old", {
      free_generation_eligible: false,
      status: "charged",
      credits_charged: EXPECTED_CHARGE,
      llm_calls: 2,
      provider_cost_microusd: COST_MICRO_USD,
      price_breakdown: { qualityGateOrder: "approved" },
    });
    extra("old", "cut", { ...cut, created_at: new Date("2026-11-01T10:00:00.000Z") });
    gateRow("old", "passed", "promoted");

    expect(await settle("old")).toMatchObject({ creditsAddedThisRun: 0, creditsCharged: EXPECTED_CHARGE });
    expect(marker("old")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE, ...ownCost(2) });
    expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
  });

  it("T6: en version med undantag: en gratis och en betald reparation som klipps kostar båda 0", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("w", { free_generation_eligible: false, price_breakdown: { streamInterruptionWaived: true } });
    failMain("w", "provider_stream_error");
    const book = (claimKey: string, acceptPaid?: boolean) =>
      billing.bookStreamInterruptionRepair({ versionId: "w", chatId: CHAT, claimKey, ...(acceptPaid && { acceptPaid }) });
    await book("r1");
    extra("w", "r1_cut", { ...cut, meta: { claimKey: "r1" } });
    await settle("w");
    expect(marker("w")).toMatchObject({ status: billing.STREAM_INTERRUPTED_UNBILLED_STATUS, credits_charged: 0, ...ownCost(2) });

    await book("r2");
    expect(await book("r3", true)).toBe("paid");
    extra("w", "r3_cut", { ...cut, meta: { claimKey: "r3" } });
    await settle("w");
    expect(marker("w")).toMatchObject({ status: billing.STREAM_INTERRUPTED_UNBILLED_STATUS, credits_charged: 0, ...ownCost(3) });
    expect(user()).toMatchObject({ diamonds: 100 });
  });

  it.each(["rejected", "our_fault"] as const)("T7: en slutligt stoppad version (%s) kostar 0", async (verdict) => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("v1");
    extra("v1", "cut", cut);
    gateRow("v1", "failed");
    await billing.settleGenerationBilling({ chatId: CHAT, versionId: "v1", userId: USER, isTest: false, qualityGateVerdict: verdict });

    expect(marker("v1")).toMatchObject({ credits_charged: 0, billable_ore: charge(COST_MICRO_USD).billableOre, ...ownCost(2) });
    expect(user()).toMatchObject({ diamonds: 100 });
  });

  it("T8: gratisplats och testkonto kostar 0", async () => {
    seedUser({ diamonds: 100, free_generation_available: true });
    seedOrder("free");
    extra("free", "cut", cut);
    gateRow("free", "passed", "promoted");
    await settle("free");
    seedOrder("test");
    extra("test", "cut", cut);
    gateRow("test", "passed", "promoted");
    await billing.settleGenerationBilling({ chatId: CHAT, versionId: "test", userId: USER, isTest: true });

    expect(marker("free")).toMatchObject({ status: "free_generation", credits_charged: 0, ...ownCost(2) });
    expect(marker("test")).toMatchObject({ status: "test", credits_charged: 0, ...ownCost(2) });
    expect(user()).toMatchObject({ diamonds: 100 });
  });

  it("T9: ett avklippt anrop på en modell utan pris gör inte kundens pris ofullständigt", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const unpricedCut = { ...cut, model: "model-without-a-price", cost_microusd: null, pricing_version: null, cost_breakdown: null };
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("v1");
    extra("v1", "cut", unpricedCut);
    gateRow("v1", "passed", "promoted");
    await settle("v1");
    expect(marker("v1")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE, ...ownCost(1) });
    expect(marker("v1").price_breakdown).toMatchObject({ unpricedModels: [], ownCostUnpricedModels: ["model-without-a-price"] });
    expect(marker("v1").price_breakdown).not.toHaveProperty("unpricedAtPriceVersion");

    resetState();
    seedUser({ diamonds: 100 - EXPECTED_CHARGE, free_generation_available: false });
    seedOrder("old", {
      free_generation_eligible: false,
      status: "charged",
      credits_charged: EXPECTED_CHARGE,
      llm_calls: 2,
      price_breakdown: { qualityGateOrder: "approved" },
    });
    extra("old", "cut", unpricedCut);
    gateRow("old", "passed", "promoted");
    expect(await settle("old")).toMatchObject({ status: "charged", creditsAddedThisRun: 0, creditsCharged: EXPECTED_CHARGE });
    vi.mocked(console.error).mockRestore();
  });

  it.each(["provider_stream_error", "provider_stream_incomplete", "provider_aborted", "invalid_model_output", "opening_image_unused", null])(
    "T10: ett misslyckat anrop med tokens (%s) i en godkänd version lägger inget till kundens pris",
    async (errorCode) => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedOrder("v1");
      extra("v1", "x", { ok: false, error_code: errorCode });
      gateRow("v1", "passed", "promoted");
      await settle("v1");

      expect(marker("v1")).toMatchObject({ credits_charged: EXPECTED_CHARGE, ...ownCost(2) });
    },
  );
});

// SM-175: a model without a price is alarmed, and the reconciliation leaves the
// marker alone until new usage or a new price table.
describe("SM-175: en modell utan pris", () => {
  const unpricedCall = (versionId: string, overrides: Row = {}) =>
    Object.assign(state.usage.find((row) => row.id === `usage_${versionId}`)!, {
      model: "model-without-a-price",
      cost_microusd: null,
      pricing_version: null,
      cost_breakdown: null,
      ...overrides,
    });

  it("larmar och märker markören med pristabellens version när kundens pris bara väntar på ett pris", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("v1");
    unpricedCall("v1");

    expect(await settle("v1")).toMatchObject({ status: "unpriced", creditsCharged: 0, unpricedModels: ["model-without-a-price"] });
    expect(state.billings.get("v1")?.price_breakdown).toMatchObject({
      unpricedModels: ["model-without-a-price"],
      unpricedAtPriceVersion: billing.PRICE_TABLE_CONTENT_VERSION,
    });
    expect(errors).toHaveBeenCalledWith(
      "[generation-billing] Model without a price in config/ai_models/pricing.json:",
      expect.objectContaining({ versionId: "v1", chatId: CHAT, unpricedModels: ["model-without-a-price"], ownCostUnpricedModels: [] }),
    );
    errors.mockRestore();
  });

  // SM-211 (rest R1 on #2235): the alarm names the version the marker
  // carries, next to `MODEL_PRICE_VERSION`, so the log line and the marker match.
  it("SM-211: larmet loggar samma innehållsversion som markören bär", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("v1");
    unpricedCall("v1");

    try {
      await settle("v1");
      const carried = (state.billings.get("v1")?.price_breakdown as Row).unpricedAtPriceVersion;
      expect(carried).toBe(billing.PRICE_TABLE_CONTENT_VERSION);
      expect(errors).toHaveBeenCalledWith(
        "[generation-billing] Model without a price in config/ai_models/pricing.json:",
        expect.objectContaining({ priceVersion: MODEL_PRICE_VERSION, priceTableContentVersion: carried }),
      );
    } finally {
      errors.mockRestore();
    }
  });

  it("larmar för ett misslyckat anrop utan pris men låter kundens pris och markören vara", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("v1");
    state.usage.push({
      ...state.usage.find((row) => row.id === "usage_v1")!,
      id: "usage_v1_failed_unpriced",
      model: "model-without-a-price",
      cost_microusd: null,
      pricing_version: null,
      cost_breakdown: null,
      ok: false,
      error_code: "invalid_model_output",
    });

    expect(await settle("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE, unpricedModels: [] });
    const breakdown = state.billings.get("v1")?.price_breakdown as Row;
    expect(breakdown).toMatchObject({ unpricedModels: [], ownCostUnpricedModels: ["model-without-a-price"] });
    // The customer's price waits for nothing: its SM-175 mark stays off.
    expect(breakdown).not.toHaveProperty("unpricedAtPriceVersion");
    expect(errors).toHaveBeenCalledWith(
      "[generation-billing] Model without a price in config/ai_models/pricing.json:",
      expect.objectContaining({ unpricedModels: [], ownCostUnpricedModels: ["model-without-a-price"] }),
    );
    errors.mockRestore();
  });

  // SM-208 (fynd F6 on #2235): our own cost waits for the model's price, so
  // the marker carries the table's content version under its own key for the
  // reconciliation (`ownCostUnpricedAtPriceVersion`); a settlement at a table
  // that prices the model drops it with the models.
  it("SM-208: märker markören när bara vår egen kostnad väntar på ett pris, och tar bort märket när priset finns", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("v1");
    const failedCall = {
      ...state.usage.find((row) => row.id === "usage_v1")!,
      id: "usage_v1_failed_unpriced",
      model: "model-without-a-price",
      cost_microusd: null,
      pricing_version: null,
      cost_breakdown: null,
      ok: false,
      error_code: "invalid_model_output",
    };
    state.usage.push(failedCall);

    try {
      expect(await settle("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
      expect(state.billings.get("v1")?.price_breakdown).toMatchObject({
        ownCostUnpricedModels: ["model-without-a-price"],
        ownCostUnpricedAtPriceVersion: billing.PRICE_TABLE_CONTENT_VERSION,
      });

      // The table now prices the model (a model the real table prices): the
      // next settlement drops both keys, and the customer's price does not move.
      Object.assign(failedCall, { model: Object.keys(priceTable.models)[0]! });
      expect(await settle("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE, creditsAddedThisRun: 0 });
      const breakdown = state.billings.get("v1")?.price_breakdown as Row;
      expect(breakdown).not.toHaveProperty("ownCostUnpricedModels");
      expect(breakdown).not.toHaveProperty("ownCostUnpricedAtPriceVersion");
    } finally {
      errors.mockRestore();
    }
  });

  it("tar bort märket och larmar inte när priset finns", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedUser({ diamonds: 100, free_generation_available: false });
    // Settled while one model lacked its price; `schemaVersion:verifiedAt` (MODEL_PRICE_VERSION) did not change since.
    const { [Object.keys(priceTable.models)[0]!]: _added, ...modelsBefore } = priceTable.models as Record<string, unknown>;
    const olderTable = billing.priceTableContentVersion(modelsBefore);
    expect(olderTable).not.toBe(billing.PRICE_TABLE_CONTENT_VERSION);
    expect(`${priceTable.schemaVersion}:${priceTable.verifiedAt}`).toBe(MODEL_PRICE_VERSION);
    seedOrder("v1", { price_breakdown: { qualityGateOrder: "open", unpricedAtPriceVersion: olderTable } });

    expect(await settle("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
    expect(state.billings.get("v1")?.price_breakdown).not.toHaveProperty("unpricedAtPriceVersion");
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("märker inte en markör vars usage ännu är ofullständig", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("v1");
    unpricedCall("v1");
    state.usage.push({
      ...state.usage.find((row) => row.id === "usage_v1")!,
      id: "usage_v1_pending",
      model: "h25-test-model",
      input_tokens: null,
      cached_input_tokens: null,
      cache_write_tokens: null,
      output_tokens: null,
      reasoning_tokens: null,
      ok: true,
    });

    expect(await settle("v1")).toMatchObject({ status: "usage_incomplete" });
    expect(state.billings.get("v1")?.price_breakdown).not.toHaveProperty("unpricedAtPriceVersion");
    vi.mocked(console.error).mockRestore();
  });

  // Finding F7 on #2235: the mark follows the part the customer is charged
  // for, not the whole usage: a stopped request's unpriced call is our cost.
  it("tar bort märket när modellen utan pris bara finns i en stoppad reparations usage", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    seedUser({ diamonds: 100, free_generation_available: false });
    seedOrder("a", { free_generation_eligible: false, claim_keys: ["rep"], price_breakdown: { qualityGateOrder: "approved" } });
    state.usage.push({
      ...state.usage.find((row) => row.id === "usage_a")!,
      id: "usage_a_rep",
      phase: "repair",
      meta: { claimKey: "rep" },
      model: "model-without-a-price",
      cost_microusd: null,
      pricing_version: null,
      cost_breakdown: null,
    });
    await settle("a");
    expect(state.billings.get("a")).toMatchObject({ status: "unpriced" });
    expect(state.billings.get("a")?.price_breakdown).toHaveProperty("unpricedAtPriceVersion");
    state.versions.set("a", { id: "a", chat_id: CHAT, verification_state: "failed", release_state: "draft" });

    await billing.settleFailedOrder({
      chatId: CHAT, versionId: "a", userId: USER, verdict: "rejected", source: "test",
      repairRequest: { claimKey: "rep", ordinaryPaid: true },
    });

    expect(state.billings.get("a")).toMatchObject({ status: "charged", credits_charged: EXPECTED_CHARGE });
    expect(state.billings.get("a")?.price_breakdown).toMatchObject({ unpricedModels: ["model-without-a-price"] });
    expect(state.billings.get("a")?.price_breakdown).not.toHaveProperty("unpricedAtPriceVersion");
    vi.mocked(console.error).mockRestore();
  });
});
