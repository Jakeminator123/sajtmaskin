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
import { calculateCustomerCharge } from "@/lib/billing/model-cost";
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

const dialect = new PgDialect();
const state = {
  users: new Map<string, Row>(),
  /** generation_billings, nyckel version_id. */
  billings: new Map<string, Row>(),
  usage: [] as Row[],
  transactions: [] as Row[],
  /** engine_versions, nyckel id: bara kvalitetsgrindens läge (D04). */
  versions: new Map<string, Row>(),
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

  const lock = async (key: string) => {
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
    // The classic campaign's entitlement and chat; no test here grants one.
    if (table === "kostnadsfri_campaign_entitlements" || table === "engine_chats") return [];
    if (table === "generation_billings") {
      if (projection && "waived" in projection) {
        // D04: the account's other rejection waivers since the window start.
        const since = new Date(params[2] as string | Date).getTime();
        const waived = [...state.billings.keys()]
          .map((key) => view("generation_billings", key)!)
          .filter(
            (row) =>
              row.user_id === params[0] &&
              row.version_id !== params[1] &&
              new Date(row.created_at as string | Date).getTime() > since &&
              (row.price_breakdown as Row | null)?.qualityGateRejected === true,
          ).length;
        return [{ waived }];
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
      const row = view("generation_billings", String(params[0]));
      return row ? [project(row, projection)] : [];
    }
    throw new Error(`unexpected read from ${table}`);
  };

  const api = {
    select: (projection?: Record<string, unknown>) => ({
      from: (table: Table) => {
        const name = getTableName(table);
        return {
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
                const key = render(condition).params[0];
                state.trace.push(`lock:${name}:${txId}`);
                await lock(`${name}:${String(key)}`);
                return read(name, projection, condition);
              },
            };
            return { ...query, limit: () => query };
          },
        };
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
const waivedRepair = await import("@/lib/api/engine/chats/waived-version-repair");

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
  state.locks.clear();
  state.trace = [];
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

      it("lämnar vanliga versioner utan bokning och utan tak", async () => {
        seedUser({ diamonds: 100, free_generation_available: false });
        seedVersion("recovered");
        for (const key of ["a1", "a2", "a3"]) {
          expect(await autofix(key, "wrote")).toEqual({ kind: "none" });
        }
        expect(state.billings.get("recovered")?.price_breakdown).toBeNull();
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

// D04 (beslutsdokument 05, 2026-12-12; granskarens beslut på Jakobs
// uttryckliga delegation, antaget av Jakob samma dag): en version som den
// obligatoriska kvalitetsgrinden slutligt underkänner kostar 0 credits och tar
// ingen gratisversion. Leverantörskostnaden står kvar som vår egen kostnad.
describe("D04: en version som kvalitetsgrinden slutligt underkänner", () => {
  const REJECTED = billing.QUALITY_GATE_REJECTED_UNBILLED_STATUS;
  /** The verification owner's settlement after its run ended in a final stop. */
  const settleFinal = (versionId: string) =>
    billing.settleGenerationBilling({ chatId: CHAT, versionId, userId: USER, isTest: false, qualityGateFinalStop: true });
  const gateRow = (versionId: string, verification_state: string, release_state = "draft") =>
    state.versions.set(versionId, { id: versionId, chat_id: CHAT, verification_state, release_state });
  const refunds = () => state.transactions.filter((row) => row.type === "generation_usage_refund");
  const providerCost = calculateCustomerCharge({ providerCostMicroUsd: COST_MICRO_USD, ...PRICING });
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);

  it("ger tillbaka det som debiterades medan kontrollen pågick, och vår kostnad står kvar i usage och på markören", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("v1");
    gateRow("v1", "verifying");
    // Finalize settles while the check is still running: charged as today.
    expect(await settle("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
    const usageBefore = structuredClone(state.usage);

    gateRow("v1", "failed");
    expect(await settleFinal("v1")).toMatchObject({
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
      price_breakdown: expect.objectContaining({ qualityGateRejected: true }),
    });
    expect(state.transactions).toEqual([
      expect.objectContaining({ type: "generation_usage", amount: -EXPECTED_CHARGE }),
      expect.objectContaining({ type: "generation_usage_refund", amount: EXPECTED_CHARGE, balance_after: 100 }),
    ]);
    // The provider cost is journalled once, in llm_usage; settlement never writes it.
    expect(state.usage).toEqual(usageBefore);
  });

  it("släpper exakt en gång när utslaget kommer två gånger samtidigt och när versionen avräknas igen", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("v1");
    await settle("v1");
    gateRow("v1", "failed");

    await Promise.all([settleFinal("v1"), settleFinal("v1")]);
    await settleFinal("v1");
    // Later settlements without the final stop: late usage, reconciliation.
    await settle("v1");
    await billing.settleExistingGenerationBillingIfPresent({ chatId: CHAT, versionId: "v1", userId: USER });

    expect(refunds()).toHaveLength(1);
    expect(state.transactions).toHaveLength(2);
    expect(user()).toMatchObject({ diamonds: 100 });
    expect(state.billings.get("v1")).toMatchObject({ status: REJECTED, credits_charged: 0 });
  });

  it("ger tillbaka gratisversionen och öppnar flaggan igen när den stängdes av versionen", async () => {
    seedUser({ diamonds: 0 });
    for (const id of ["v1", "v2", "v3"]) seedVersion(id);
    for (const id of ["v1", "v2", "v3"]) await settle(id);
    expect(user()).toMatchObject({ free_generation_available: false, free_generation_claimed_version_id: "v3" });

    gateRow("v3", "failed");
    expect(await settleFinal("v3")).toMatchObject({
      status: REJECTED, creditsCharged: 0, balanceAfter: 0, freeGenerationApplied: false,
    });
    expect(user()).toMatchObject({ diamonds: 0, free_generation_available: true });
    expect(await remaining()).toBe(1);
    expect(state.transactions).toEqual([]);

    // The next finished version takes the third free version.
    seedVersion("v4");
    expect(await settle("v4")).toMatchObject({ status: "free_generation", freeGenerationApplied: true });
    expect(user()).toMatchObject({ free_generation_available: false, free_generation_claimed_version_id: "v4" });
    expect(freeRows().map((row) => row.version_id).sort()).toEqual(["v1", "v2", "v4"]);
  });

  it("öppnar flaggan också när en tidigare version underkänns efter att en senare tog sista platsen", async () => {
    seedUser({ diamonds: 0 });
    for (const id of ["v1", "v2", "v3"]) seedVersion(id);
    for (const id of ["v1", "v2", "v3"]) await settle(id);

    gateRow("v2", "failed");
    expect(await settleFinal("v2")).toMatchObject({ status: REJECTED, freeGenerationApplied: false });
    expect(user()).toMatchObject({ free_generation_available: true });
    expect(await remaining()).toBe(1);
  });

  it.each(["pending", "verifying", "repairing", "repair_available", "superseded"])(
    "debiterar som i dag när raden är %s, också med ett slutligt stopp (avstängd grind, ej konfigurerad, pågående)",
    async (verificationState) => {
      seedUser({ diamonds: 100, free_generation_available: false });
      seedVersion("v1");
      gateRow("v1", verificationState);
      expect(await settleFinal("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
      expect(state.billings.get("v1")?.price_breakdown).not.toHaveProperty("qualityGateRejected");
      expect(refunds()).toEqual([]);
    },
  );

  it("debiterar som i dag när versionsraden saknas", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("v1");
    expect(await settleFinal("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
  });

  it("debiterar som i dag när raden är failed men ingen ägare av verifieringen gav ett slutligt stopp", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("v1");
    gateRow("v1", "failed");
    expect(await settle("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
    expect(
      await billing.settleExistingGenerationBillingIfPresent({ chatId: CHAT, versionId: "v1", userId: USER }),
    ).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
    expect(state.billings.get("v1")?.price_breakdown).not.toHaveProperty("qualityGateRejected");
  });

  it("debiterar en godkänd version som i dag och undantar den aldrig senare", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("v1");
    gateRow("v1", "passed", "promoted");
    expect(await settleFinal("v1")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
    expect(state.billings.get("v1")?.price_breakdown).toMatchObject({ qualityGateApproved: true });

    // A later run on the delivered version ends red: it stays charged.
    gateRow("v1", "failed");
    expect(await settleFinal("v1")).toMatchObject({
      status: "charged", creditsCharged: EXPECTED_CHARGE, creditsRefundedThisRun: 0,
    });
    expect(state.transactions).toHaveLength(1);
  });

  it("låter undantaget falla när en reparation senare godkänns: versionen debiteras som en godkänd", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("v1");
    await settle("v1");
    gateRow("v1", "failed");
    await settleFinal("v1");
    expect(user()).toMatchObject({ diamonds: 100 });

    // The accepted repair approves the version (`accept-repair`).
    gateRow("v1", "passed", "promoted");
    await billing.settleGenerationBillingAfterVerification({ chatId: CHAT, versionId: "v1", userId: USER, ordinaryOnly: true });

    expect(state.billings.get("v1")).toMatchObject({
      status: "charged",
      credits_charged: EXPECTED_CHARGE,
      price_breakdown: expect.objectContaining({ qualityGateApproved: true }),
    });
    expect(state.billings.get("v1")?.price_breakdown).not.toHaveProperty("qualityGateRejected");
    expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
  });

  it("håller de gratis reparationerna gratis när den underkända versionen sedan godkänns", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("v1");
    gateRow("v1", "failed");
    await settleFinal("v1");
    for (const claimKey of ["r1", "r2"]) {
      expect(await billing.bookStreamInterruptionRepair({ versionId: "v1", chatId: CHAT, claimKey })).toBe("free");
      state.usage.push({
        ...state.usage.find((row) => row.version_id === "v1")!,
        id: `usage_repair_${claimKey}`,
        phase: "repair",
        meta: { claimKey },
      });
    }

    // The second free repair passes the gate: only the original build is charged.
    gateRow("v1", "passed", "promoted");
    expect(await settle("v1")).toMatchObject({
      status: "charged", creditsCharged: EXPECTED_CHARGE, providerCostMicroUsd: 3 * COST_MICRO_USD,
    });
    expect(state.billings.get("v1")?.price_breakdown).toMatchObject({
      qualityGateApproved: true,
      streamInterruptionRepairs: { free: ["r1", "r2"], paid: [] },
    });
    // Settling again keeps the free repairs out.
    expect(await settle("v1")).toMatchObject({ creditsCharged: EXPECTED_CHARGE, creditsAddedThisRun: 0 });
    expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
  });

  it("tar en ledig gratisversion när en underkänd version senare godkänns", async () => {
    seedUser({ diamonds: 0 });
    seedVersion("v1");
    await settle("v1");
    gateRow("v1", "failed");
    await settleFinal("v1");
    expect(await remaining()).toBe(3);

    gateRow("v1", "passed", "promoted");
    expect(await settle("v1")).toMatchObject({ status: "free_generation", freeGenerationApplied: true });
    expect(await remaining()).toBe(2);
    expect(state.transactions).toEqual([]);
  });

  it("undantar högst tre underkända versioner per konto och dygn, också när de avräknas samtidigt", async () => {
    expect(billing.QUALITY_GATE_REJECTION_WAIVERS_PER_DAY).toBe(3);
    seedUser({ diamonds: 100, free_generation_available: false });
    const ids = ["r1", "r2", "r3", "r4"];
    for (const id of ids) {
      seedVersion(id);
      gateRow(id, "failed");
    }

    const results = await Promise.all(ids.map((id) => settleFinal(id)));

    expect(results.filter((result) => result.status === REJECTED)).toHaveLength(3);
    expect(results.filter((result) => result.status === "charged")).toEqual([
      expect.objectContaining({ creditsCharged: EXPECTED_CHARGE }),
    ]);
    expect(user()).toMatchObject({ diamonds: 100 - EXPECTED_CHARGE });
  });

  it("räknar bara undantag från det senaste dygnet och undantar ingen markör äldre än ett dygn", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    for (const id of ["old1", "old2", "old3"]) {
      seedVersion(id, { created_at: hoursAgo(25), price_breakdown: { qualityGateRejected: true } });
    }
    seedVersion("fresh");
    gateRow("fresh", "failed");
    expect(await settleFinal("fresh")).toMatchObject({ status: REJECTED, creditsCharged: 0 });

    seedVersion("stale", { created_at: hoursAgo(25) });
    gateRow("stale", "failed");
    expect(await settleFinal("stale")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
  });

  it("lämnar kampanjens markörer, testkonton och en version som vårt fel bröt som förut", async () => {
    seedUser({ diamonds: 0 });
    // Quick builder slot: the campaign decides; no rejection waiver.
    seedVersion("quick", { free_generation_eligible: false, campaign_entitlement_id: "entitlement-1", campaign_phase: "quick_followup_1" });
    gateRow("quick", "failed");
    quickSlot.mockResolvedValue({ phase: null, outcome: "unapproved" });
    expect(await settleFinal("quick")).toMatchObject({ status: "campaign_verification_unapproved", creditsCharged: 0 });
    expect(state.billings.get("quick")?.price_breakdown).not.toHaveProperty("qualityGateRejected");

    // Classic campaign marker: settled exactly as without the final stop.
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("classic", { free_generation_eligible: false, campaign_entitlement_id: "entitlement-2", campaign_phase: "initial" });
    gateRow("classic", "failed");
    expect(await settleFinal("classic")).toMatchObject({ status: "charged", creditsCharged: EXPECTED_CHARGE });
    expect(state.billings.get("classic")?.price_breakdown).not.toHaveProperty("qualityGateRejected");

    // Test account.
    seedVersion("test");
    gateRow("test", "failed");
    expect(
      await billing.settleGenerationBilling({ chatId: CHAT, versionId: "test", userId: USER, isTest: true, qualityGateFinalStop: true }),
    ).toMatchObject({ status: "test", creditsCharged: 0 });
    expect(state.billings.get("test")?.price_breakdown).not.toHaveProperty("qualityGateRejected");

    // Stream waiver: keeps its own status.
    seedVersion("recovered", { free_generation_eligible: false, price_breakdown: { streamInterruptionWaived: true } });
    gateRow("recovered", "failed");
    expect(await settleFinal("recovered")).toMatchObject({ status: billing.STREAM_INTERRUPTED_UNBILLED_STATUS });
    expect(state.billings.get("recovered")?.price_breakdown).not.toHaveProperty("qualityGateRejected");
  });

  it("ger två gratis reparationer och debiterar en tredje betald på dess egen usage", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("v1");
    gateRow("v1", "failed");
    await settleFinal("v1");
    const book = (claimKey: string, acceptPaid?: boolean) =>
      billing.bookStreamInterruptionRepair({ versionId: "v1", chatId: CHAT, claimKey, ...(acceptPaid && { acceptPaid }) });

    expect(await book("r1")).toBe("free");
    expect(await book("r2")).toBe("free");
    expect(await book("r3")).toBe("cap_reached");
    expect(await book("r3", true)).toBe("paid");
    for (const claimKey of ["r1", "r2", "r3"]) {
      state.usage.push({
        ...state.usage.find((row) => row.version_id === "v1")!,
        id: `usage_repair_${claimKey}`,
        phase: "repair",
        meta: { claimKey },
      });
    }

    // The repairs failed too: the version stays rejected, the paid one is charged.
    expect(await settleFinal("v1")).toMatchObject({
      status: "charged", creditsCharged: EXPECTED_CHARGE, providerCostMicroUsd: 4 * COST_MICRO_USD,
    });
    expect(state.billings.get("v1")?.price_breakdown).toMatchObject({
      qualityGateRejected: true,
      streamInterruptionRepairs: { free: ["r1", "r2"], paid: ["r3"] },
    });
  });

  it("efter verifieringen: en vanlig markör avräknas, en klassisk kampanjmarkör lämnas orörd", async () => {
    seedUser({ diamonds: 100, free_generation_available: false });
    seedVersion("v1");
    await settle("v1");
    gateRow("v1", "failed");
    await billing.settleGenerationBillingAfterVerification({
      chatId: CHAT, versionId: "v1", userId: USER, qualityGateFinalStop: true,
    });
    expect(state.billings.get("v1")).toMatchObject({ status: REJECTED, credits_charged: 0 });

    seedVersion("classic", { free_generation_eligible: false, campaign_entitlement_id: "entitlement-2", campaign_phase: "initial" });
    await billing.settleGenerationBillingAfterVerification({ chatId: CHAT, versionId: "classic", userId: USER });
    expect(state.billings.get("classic")).toMatchObject({ status: "pending", credits_charged: 0 });
  });
});
