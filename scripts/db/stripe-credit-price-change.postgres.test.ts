// @vitest-environment node
/**
 * Postgres-backat kontrakt för ett prisbyte som behåller antalet credits
 * (ägarens krav efter #2273): en checkout skapad före bytet ger rätt credits
 * efter bytet, exakt en gång, också när Stripe levererar webhooken igen.
 *
 * Så nära den verkliga vägen som går utan Stripe:
 * - Checkouten skapas av den riktiga `POST /api/stripe/checkout` (paket,
 *   belopp och metadata ur paketraden). Bara Stripes `checkout.sessions.create`
 *   är ersatt: den sparar parametrarna och svarar med ett sessions-id. Klientens
 *   HTTP-lager kastar, så inget anrop kan nå Stripe.
 * - Prisbytet görs i en attrapp av paketkatalogen (Mellanpaketet 360 kr blir
 *   380 kr, fortfarande 400 credits, och 360 läggs i `previousPrices`). Inga
 *   riktiga priser ändras.
 * - Händelsen signeras med Stripes eget testverktyg och tas emot av den riktiga
 *   `POST /api/stripe/webhook`, som verifierar signaturen med Stripes SDK.
 * - Krediteringen och dess idempotens är repots egna: läsningen på
 *   `stripe_session_id`, `createTransaction` med radlåset på kontot och det
 *   unika indexet `transactions_stripe_session_idx`, mot en riktig databas.
 *
 * Säkerhet: testet SKRIVER fixturrader och vägrar allt utom en dev-target via
 * `check-db-env-target.mjs`. Fotavtryck: ett konto och dess ledgerrader med ett
 * unikt körprefix, raderade i `afterAll`.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { config as loadEnvFile } from "dotenv";
import { drizzle } from "drizzle-orm/node-postgres";
import { NextRequest } from "next/server";
import { Pool } from "pg";
import type Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import * as schema from "../../src/lib/db/schema";
import {
  checkDbEnvTarget,
  loadDbTargets,
  resolveConfiguredDbUrl,
} from "./check-db-env-target.mjs";
import { resolveSslConfig } from "./db-ssl.mjs";

const state = vi.hoisted(() => ({
  db: null as unknown,
  user: null as null | { id: string; email: string; provider: string },
  createdSessions: [] as Array<{ id: string; params: Record<string, unknown> }>,
  /** Mellanpaketet i attrappkatalogen: dagens pris före bytet. */
  popular: { price: 360, previousPrices: [] as number[] },
}));

vi.mock("@/lib/db/client", () => ({
  get db() {
    return state.db;
  },
  dbConfigured: true,
}));

// Stripes riktiga SDK (signaturverifiering, fel, typer). Bara sessionsskapandet
// är ersatt, och HTTP-lagret kastar så att inget annat anrop kan gå ut.
vi.mock("stripe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("stripe")>();
  const offlineHttpClient = {
    getClientName: () => "offline-test",
    makeRequest: () => {
      throw new Error("Stripe network is disabled in this test");
    },
  };
  const OfflineStripe = new Proxy(actual.default, {
    construct(target, args) {
      const [key, config] = args as [string, Record<string, unknown> | undefined];
      const client: { checkout: { sessions: { create: unknown } } } = Reflect.construct(target, [
        key,
        { ...config, httpClient: offlineHttpClient },
      ]);
      client.checkout.sessions.create = async (params: Record<string, unknown>) => {
        const id = `cs_test_${globalThis.crypto.randomUUID().replace(/-/gu, "")}`;
        state.createdSessions.push({ id, params });
        return { id, object: "checkout.session", url: `https://checkout.stripe.test/${id}` };
      };
      return client;
    },
  });
  return { ...actual, default: OfflineStripe };
});

vi.mock("@/lib/billing/credit-packages", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/credit-packages")>();
  const packages = actual.CREDIT_PACKAGES.map((pkg) =>
    pkg.id !== "popular"
      ? pkg
      : {
          ...pkg,
          get price() {
            return state.popular.price;
          },
          get previousPrices() {
            return state.popular.previousPrices;
          },
        },
  );
  return {
    ...actual,
    CREDIT_PACKAGES: packages,
    getCreditPackageById: (id: string) => {
      const canonical = actual.resolveCreditPackageId(id);
      return packages.find((pkg) => pkg.id === canonical);
    },
  };
});

vi.mock("@/lib/auth/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/auth")>()),
  getCurrentUser: async () => state.user,
}));

vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  withRateLimit: (_req: Request, _bucket: string, handler: () => Promise<Response>) => handler(),
}));

if (existsSync(".env.local")) loadEnvFile({ path: ".env.local", override: false, quiet: true });

function resolveDevDbUrl(): { url: string | null; reason: string } {
  const resolved = resolveConfiguredDbUrl(process.env);
  if (!resolved) return { url: null, reason: "ingen databas-URL i env" };
  const verdict = checkDbEnvTarget({
    expect: "dev",
    urlValue: resolved.value,
    targets: loadDbTargets(),
  });
  return verdict.ok
    ? { url: resolved.value, reason: verdict.message }
    : { url: null, reason: verdict.message };
}

const target = resolveDevDbUrl();
const requireDb = process.env.REQUIRE_POSTGRES_TESTS?.trim() === "1";

if (!target.url) {
  const message =
    `[stripe-credit-price-change.postgres] ingen användbar dev-databas: ${target.reason}. ` +
    "Kör med en dev-POSTGRES_URL (t.ex. ur .env.local) eller CI:s tillfälliga Postgres.";
  if (requireDb) {
    throw new Error(
      `${message} REQUIRE_POSTGRES_TESTS=1 är satt, så ett hopp räknas som fel ` +
        "(annars hade grinden blivit grön utan att krediteringen körts mot en databas).",
    );
  }
  console.warn(`${message} SKIPPAS.`);
}

/** Bara testets egen signeringsnyckel; inget riktigt konto. */
const WEBHOOK_SECRET = "whsec_offline_price_change_test";
const PACKAGE_CREDITS = 400;
const OLD_PRICE_ORE = 36_000;

describe.skipIf(!target.url)("prisbyte med samma antal credits mot riktig Postgres", () => {
  const run = randomUUID().replace(/-/gu, "").slice(0, 12);
  const userId = `pricechange_${run}_user`;
  const startBalance = 100;
  let pool: Pool;
  let checkout: typeof import("../../src/app/api/stripe/checkout/route");
  let webhook: typeof import("../../src/app/api/stripe/webhook/route");
  let StripeSdk: typeof import("stripe").default;

  async function balance(): Promise<number> {
    const { rows } = await pool.query<{ diamonds: number }>("select diamonds from users where id = $1", [userId]);
    return rows[0]!.diamonds;
  }

  async function purchaseRows(sessionId: string) {
    const { rows } = await pool.query<{ type: string; amount: number; description: string; balance_after: number }>(
      "select type, amount, description, balance_after from transactions where user_id = $1 and stripe_session_id = $2",
      [userId, sessionId],
    );
    return rows;
  }

  /** Byggarens köp: den riktiga checkout-rutten, medan paketet kostar 360 kr. */
  async function checkoutBeforePriceChange(): Promise<{ id: string; params: Record<string, unknown> }> {
    state.popular = { price: 360, previousPrices: [] };
    const res = await checkout.POST(
      new NextRequest("http://localhost/api/stripe/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ packageId: "popular" }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; sessionId: string };
    expect(body.success).toBe(true);
    const created = state.createdSessions.find((session) => session.id === body.sessionId);
    if (!created) throw new Error("checkout did not create a session");
    return created;
  }

  /** Prisbytet: 380 kr, fortfarande 400 credits, 360 kr som tidigare pris. */
  function changePrice() {
    state.popular = { price: 380, previousPrices: [360] };
  }

  /** Stripes `checkout.session.completed` för en betald session, ur parametrarna checkouten skickade. */
  function completedEvent(eventId: string, created: { id: string; params: Record<string, unknown> }) {
    const params = created.params as unknown as Stripe.Checkout.SessionCreateParams;
    const line = params.line_items![0] as {
      price_data: { currency: string; unit_amount: number };
      quantity: number;
    };
    const amount = line.price_data.unit_amount * line.quantity;
    return {
      id: eventId,
      object: "event",
      type: "checkout.session.completed",
      created: Math.floor(Date.now() / 1000),
      livemode: true,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
      data: {
        object: {
          id: created.id,
          object: "checkout.session",
          mode: params.mode,
          status: "complete",
          payment_status: "paid",
          livemode: true,
          currency: line.price_data.currency,
          amount_subtotal: amount,
          amount_total: amount,
          currency_conversion: null,
          payment_intent: `pi_test_${created.id.slice(8)}`,
          customer_email: params.customer_email ?? null,
          metadata: params.metadata,
        },
      },
    };
  }

  /** En leverans: Stripe signerar varje försök på nytt, med ny tidsstämpel. */
  async function deliver(event: ReturnType<typeof completedEvent>) {
    const payload = JSON.stringify(event);
    const signature = StripeSdk.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    const res = await webhook.POST(
      new NextRequest("http://localhost/api/stripe/webhook", {
        method: "POST",
        headers: { "content-type": "application/json", "stripe-signature": signature },
        body: payload,
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  /** Antal anslutningar som direkt eller via en annan väntande står bakom `pid`s lås. */
  async function waitingBehind(pid: number): Promise<number> {
    const { rows } = await pool.query<{ n: number }>(
      `with recursive waiting(pid) as (
         select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))
         union
         select a.pid from pg_stat_activity a join waiting w on w.pid = any(pg_blocking_pids(a.pid))
       )
       select count(*)::int as n from waiting`,
      [pid],
    );
    return rows[0]!.n;
  }

  beforeAll(async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_offline_price_change");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
    // Utan konfigurerat Stripe-pris: checkouten bär paketets belopp själv (`price_data`).
    for (const key of ["STRIPE_PRICE_STARTER", "STRIPE_PRICE_POPULAR", "STRIPE_PRICE_PRO"]) {
      vi.stubEnv(key, "");
    }
    // Två leveranser som väntar på kontots radlås, låshållaren och läsningar.
    pool = new Pool({ connectionString: target.url!, ssl: resolveSslConfig(target.url!), max: 8 });
    state.db = drizzle(pool, { schema });
    await pool.query(
      `insert into users (id, email, name, provider, diamonds, email_verified)
       values ($1, $2, 'Prisbyte', 'email', $3, true)`,
      [userId, `stripe-credit-price-change-${run}@example.invalid`, startBalance],
    );
    state.user = { id: userId, email: `stripe-credit-price-change-${run}@example.invalid`, provider: "email" };
    StripeSdk = (await import("stripe")).default;
    checkout = await import("../../src/app/api/stripe/checkout/route");
    webhook = await import("../../src/app/api/stripe/webhook/route");
    // Först efter importen: miljön läses och sparas när konfigurationen laddas,
    // och en testnyckel i produktion nekas där. Webhooken läser läget per
    // anrop och kräver då en skarp session, som i produktion.
    vi.stubEnv("VERCEL_ENV", "production");
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (!pool) return;
    await pool.query("delete from transactions where user_id = $1", [userId]).catch(() => null);
    await pool.query("delete from users where id = $1", [userId]).catch(() => null);
    await pool.end().catch(() => null);
  }, 60_000);

  it("en checkout skapad före bytet krediteras paketets credits efter bytet, en gång, också vid återleverans", async () => {
    const before = await balance();

    // 1. Checkouten skapas medan paketet kostar 360 kr.
    const created = await checkoutBeforePriceChange();
    const line = (created.params.line_items as Array<{ price_data: { unit_amount: number; currency: string } }>)[0]!;
    expect(line.price_data).toMatchObject({ unit_amount: OLD_PRICE_ORE, currency: "sek" });
    expect(created.params.metadata).toEqual({
      userId,
      packageId: "popular",
      diamonds: String(PACKAGE_CREDITS),
    });

    // 2. Priset byts med samma antal credits; det gamla priset står kvar som tidigare pris.
    changePrice();

    // 3. Stripe levererar den gamla checkoutens händelse efter bytet.
    const event = completedEvent(`evt_${run}_first`, created);
    expect(await deliver(event)).toEqual({ status: 200, body: { received: true } });
    expect(await balance()).toBe(before + PACKAGE_CREDITS);
    expect(await purchaseRows(created.id)).toEqual([
      {
        type: "purchase",
        amount: PACKAGE_CREDITS,
        description: "Köp: popular",
        balance_after: before + PACKAGE_CREDITS,
      },
    ]);

    // Köpbekräftelsen i byggaren ser köpet.
    const confirmation = await checkout.GET(
      new NextRequest(`http://localhost/api/stripe/checkout?session_id=${created.id}`),
    );
    expect(await confirmation.json()).toMatchObject({ success: true, credited: true, packageId: "popular" });

    // 4. Samma händelse levereras igen (Stripes omförsök): 200, inga fler credits.
    expect(await deliver(event)).toEqual({ status: 200, body: { received: true } });
    // 5. En ny händelse för samma betalning (till exempel en ny endpoint eller
    //    en omsändning): samma svar, inga fler credits.
    expect(await deliver(completedEvent(`evt_${run}_resent`, created))).toEqual({
      status: 200,
      body: { received: true },
    });

    expect(await balance()).toBe(before + PACKAGE_CREDITS);
    expect(await purchaseRows(created.id)).toHaveLength(1);
  }, 60_000);

  it("två samtidiga leveranser av samma händelse: en kreditering och inget felsvar", async () => {
    const created = await checkoutBeforePriceChange();
    changePrice();
    const event = completedEvent(`evt_${run}_race`, created);
    const before = await balance();

    // Håll kontots rad låst så att båda leveranserna hinner förbi läsningen på
    // sessionen och väntar på `createTransaction`s radlås. Då når den andra
    // garanterat det unika indexet efter att den första har skrivit.
    const holder = await pool.connect();
    let deliveries: Array<Promise<Awaited<ReturnType<typeof deliver>>>> = [];
    try {
      await holder.query("begin");
      await holder.query("select id from users where id = $1 for update", [userId]);
      const { rows } = await holder.query<{ pid: number }>("select pg_backend_pid() as pid");
      const holderPid = rows[0]!.pid;
      deliveries = [deliver(event), deliver(event)];
      const deadline = Date.now() + 30_000;
      while ((await waitingBehind(holderPid)) < 2) {
        if (Date.now() > deadline) throw new Error("both deliveries never reached the account lock");
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      await holder.query("commit").catch(() => null);
      holder.release();
    }
    const results = await Promise.all(deliveries);

    // Före rättningen fick den andra 500 «Failed to add diamonds» och Stripe
    // försökte igen: Drizzle lindar Postgres-felet, och rutten läste bara det
    // yttersta felet. Inga dubbla credits, men en misslyckad leverans i onödan.
    expect(results).toEqual([
      { status: 200, body: { received: true } },
      { status: 200, body: { received: true } },
    ]);
    expect(await balance()).toBe(before + PACKAGE_CREDITS);
    expect(await purchaseRows(created.id)).toHaveLength(1);

    // Ett senare omförsök av samma händelse ändrar ingenting.
    expect(await deliver(event)).toEqual({ status: 200, body: { received: true } });
    expect(await balance()).toBe(before + PACKAGE_CREDITS);
  }, 60_000);
});
