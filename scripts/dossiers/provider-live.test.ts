// @vitest-environment node
// Blockens serverfiler körs som på servern; `test:workflow` väljer samma miljö.
import { readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  evaluateProviderLiveWorkflow,
  PROVIDER_LIVE_WORKFLOW,
} from "../workflow/check-contract.mjs";
import {
  ALL_PROVIDER_SECRET_NAMES,
  ANALYTICS_SCRIPT_MARKERS,
  assertStripeTestMode,
  blockingFailures,
  CALCOM_PROBE_LINK,
  configDistinctFromDemo,
  demoNotice,
  draftCommit,
  envForDossier,
  envWithoutSecrets,
  hasConfigCheck,
  KEYLESS_CONFIG_ENV,
  KEYLESS_PROBES,
  keylessChecks,
  keylessCleanEnv,
  keylessEnvNames,
  missingSecrets,
  normalizeCalLink,
  pageScriptPaths,
  pageStaysOnSite,
  PROVIDER_LIVE_DOSSIERS,
  PROVIDER_LIVE_SECRETS,
  provenLevels,
  showsEnvName,
  stripeSessionIdFromUrl,
  WRONG_KEY_ENV,
} from "./provider-live.mjs";

// Blockens serverfiler importerar paketet `server-only`, som bara den
// genererade sajten installerar.
vi.mock("server-only", () => ({}));

const ENV_SECRETS = [
  "STRIPE_SECRET_KEY",
  "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
  "STRIPE_TEST_PRICE_ID",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "CONTACT_EMAIL_TO",
  "NEXT_PUBLIC_CALCOM_LINK",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
];

const fullEnv = Object.fromEntries(ENV_SECRETS.map((name) => [name, `värde-${name}`]));

describe("provider-live: hemligheter och grindar", () => {
  it("täcker exakt de nio hemligheterna i miljön provider-live och de fyra blocken i grupp I", () => {
    expect([...ALL_PROVIDER_SECRET_NAMES].sort()).toEqual([...ENV_SECRETS].sort());
    expect(PROVIDER_LIVE_DOSSIERS).toEqual([
      "stripe-checkout",
      "resend-contact-form",
      "calcom-booking",
      "visitor-counter",
    ]);
    for (const [dossierId, fake] of Object.entries(WRONG_KEY_ENV)) {
      expect(PROVIDER_LIVE_DOSSIERS).toContain(dossierId);
      // Låg entropi: prefix plus nollor, så att ingen skanner tar dem för nycklar.
      for (const value of Object.values(fake)) expect(value).toMatch(/^[a-z_]*0{32}$/u);
    }
  });

  it("vägrar allt utom en Stripe-testnyckel utan att skriva ut värdet", () => {
    expect(() => assertStripeTestMode("sk_test_abc")).not.toThrow();
    for (const key of ["sk_live_hemlig", "rk_test_abc", "", undefined, " sk_test_abc"]) {
      let message = "";
      try {
        assertStripeTestMode(key);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain("sk_test_");
      expect(message).not.toContain("hemlig");
    }
  });

  it("ger varje block bara sina egna hemligheter och demoläget inga", () => {
    const clean = envWithoutSecrets({ ...fullEnv, PATH: "/bin" });
    expect(clean).toEqual({ PATH: "/bin" });
    for (const dossierId of PROVIDER_LIVE_DOSSIERS) {
      const scoped = envForDossier({ ...fullEnv, PATH: "/bin" }, dossierId);
      const secretKeys = Object.keys(scoped).filter((key) => key !== "PATH").sort();
      const expected: readonly string[] = (PROVIDER_LIVE_SECRETS as Record<string, readonly string[]>)[dossierId];
      expect(secretKeys).toEqual([...expected].sort());
    }
    expect(missingSecrets("visitor-counter", { UPSTASH_REDIS_REST_URL: "https://x", UPSTASH_REDIS_REST_TOKEN: " " }))
      .toEqual(["UPSTASH_REDIS_REST_TOKEN"]);
  });

  it("godtar exakt de Cal.com-länkar som blockets komponent godtar", () => {
    // Blockets egen funktion, transpilerad ur booking-calendar.tsx, är facit.
    const source = readFileSync("data/dossiers/hard/calcom-booking/components/booking-calendar.tsx", "utf8");
    const start = source.indexOf("function normalizeCalLink(");
    const end = source.indexOf("\n}\n", start);
    expect(start).toBeGreaterThan(-1);
    const js = ts.transpileModule(source.slice(start, end + 2), {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const blockNormalize = new Function(`${js}\nreturn normalizeCalLink;`)() as (value?: string) => string | null;
    for (const value of [
      "anna/30min",
      "/anna/30min/",
      "anna",
      "team/sales/intro",
      "https://cal.com/anna/30min",
      "//cal.com/anna",
      "cal.com/anna/30min",
      "anna/30min?x=1",
      "anna/../x",
      "your-name/30min",
      "a/b/c/d/e",
      "",
      "  anna/30min  ",
    ]) {
      expect(normalizeCalLink(value), value).toBe(blockNormalize(value));
    }
    expect(normalizeCalLink("https://cal.com/anna/30min")).toBeNull();
    expect(normalizeCalLink("anna/30min")).toBe("anna/30min");
  });

  it("läser Stripe-sessionen strikt", () => {
    expect(stripeSessionIdFromUrl("https://checkout.stripe.com/c/pay/cs_test_a1B2#fragment")).toBe("cs_test_a1B2");
    expect(stripeSessionIdFromUrl("https://checkout.stripe.com/c/pay/cs_live_a1B2")).toBeNull();
    expect(stripeSessionIdFromUrl("https://checkout.stripe.evil/c/pay/cs_test_a1B2")).toBeNull();
    expect(stripeSessionIdFromUrl(undefined)).toBeNull();
  });

  it("räknar en nivå bara när alla dess kontroller är gröna, och live kräver felnyckelprovet", () => {
    const ok = (mode: string) => ({ mode, name: mode, ok: true, detail: "", ...(mode === "wrong-key" ? { kind: "config" } : {}) });
    const bad = (mode: string) => ({ mode, name: mode, ok: false, detail: "", ...(mode === "wrong-key" ? { kind: "config" } : {}) });
    expect(provenLevels([ok("build"), ok("demo"), ok("live"), ok("wrong-key")])).toEqual(["build", "demo", "config", "live"]);
    // Det kontolösa provet: felnyckelprovet ensamt ger config, aldrig live.
    expect(provenLevels([ok("build"), ok("demo"), ok("wrong-key")])).toEqual(["build", "demo", "config"]);
    expect(provenLevels([ok("build"), ok("demo"), ok("wrong-key"), bad("wrong-key")])).toEqual(["build", "demo"]);
    expect(provenLevels([ok("build"), ok("demo"), ok("live"), bad("wrong-key")])).toEqual(["build", "demo"]);
    expect(provenLevels([ok("build"), ok("live"), bad("live")])).toEqual(["build"]);
    expect(provenLevels([bad("setup")])).toEqual([]);
    // Ett avbrutet prov bevisar inget, och live utan felnyckelprov räknas inte.
    expect(provenLevels([ok("build"), ok("live"), ok("wrong-key"), bad("setup")])).toEqual([]);
    expect(provenLevels([ok("build"), ok("live")])).toEqual(["build"]);
  });

  it("ger aldrig config när felnyckelläget bara hade sidans och läckans kontroller", () => {
    const ok = (mode: string, kind?: string) => ({ mode, name: mode, ok: true, detail: "", ...(kind ? { kind } : {}) });
    // Sidan svarade och inget läckte, men ingen konfigurationskontroll kördes.
    expect(provenLevels([ok("build"), ok("demo"), ok("wrong-key"), ok("wrong-key")])).toEqual(["build", "demo"]);
    expect(provenLevels([ok("build"), ok("demo"), ok("live"), ok("wrong-key")])).toEqual(["build", "demo"]);
    expect(provenLevels([ok("build"), ok("demo"), ok("wrong-key"), ok("wrong-key", "config")])).toEqual(["build", "demo", "config"]);
  });
});

type Manifest = { envVars?: Array<{ key: string; required?: boolean }>; verificationStatus?: string };
const HARD_ROOT = "data/dossiers/hard";
const hardManifests: Record<string, Manifest> = Object.fromEntries(
  readdirSync(HARD_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => [entry.name, JSON.parse(readFileSync(`${HARD_ROOT}/${entry.name}/manifest.json`, "utf8")) as Manifest]),
);
const fakeEnv = KEYLESS_CONFIG_ENV as Record<string, Record<string, string>>;
type ProbeCheck = { name: string; ok: (r: ProbeResponse) => boolean };
const probes = KEYLESS_PROBES as Record<string, {
  request?: { path: string; method?: string; body?: unknown };
  demo?: ProbeCheck;
  config?: ProbeCheck;
  page?: { scripts?: boolean; demo?: ProbeCheck; config?: ProbeCheck };
}>;
type ProbeResponse = { status: number; json: unknown; text: string; location: string | null; scripts?: string };

/** Blockets eget svar i samma form som CI-provet läser. */
async function asProbeResponse(res: Response): Promise<ProbeResponse> {
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text, location: res.headers.get("location") };
}

/** Blockets egen Cal.com-regel, transpilerad ur komponenten. */
function blockNormalizeCalLink(): (value?: string) => string | null {
  const source = readFileSync("data/dossiers/hard/calcom-booking/components/booking-calendar.tsx", "utf8");
  const start = source.indexOf("function normalizeCalLink(");
  const end = source.indexOf("\n}\n", start);
  const js = ts.transpileModule(source.slice(start, end + 2), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(`${js}\nreturn normalizeCalLink;`)() as (value?: string) => string | null;
}

describe("kontolöst läge: falska värden och väntade svar", () => {
  it("har ett prov för varje hårt block och falska värden för varje block med nycklar", () => {
    expect(Object.keys(probes).sort()).toEqual(Object.keys(hardManifests).sort());
    const withKeys = Object.entries(hardManifests).filter(([, manifest]) => (manifest.envVars ?? []).length > 0).map(([id]) => id);
    expect(Object.keys(fakeEnv).sort()).toEqual(withKeys.sort());
    for (const [id, values] of Object.entries(fakeEnv)) {
      const declared = (hardManifests[id].envVars ?? []).map((envVar) => envVar.key);
      const required = (hardManifests[id].envVars ?? []).filter((envVar) => envVar.required).map((envVar) => envVar.key);
      expect(declared, id).toEqual(expect.arrayContaining(Object.keys(values)));
      expect(Object.keys(values), id).toEqual(expect.arrayContaining(required));
      // Ett block med nycklar har ett konfigurationsprov som körs: routens
      // `config` kräver en `request`, annars sidans `config`.
      expect(hasConfigCheck(probes[id]), id).toBe(true);
    }
  });

  // Granskarens mutation (R1): en post med `config` men utan `request` gav
  // förut nivåerna build, demo och config utan att någon konfigurationskontroll kördes.
  it("kör en konfigurationskontroll för varje block med värden, och utan den blir det ingen config", () => {
    const answer = { status: 200, json: { ok: true }, text: "<main>sidan</main>", location: null };
    const base = "http://127.0.0.1:3420";
    const passed = [
      { mode: "build", name: "bygge", ok: true, detail: "" },
      { mode: "demo", name: "demo", ok: true, detail: "" },
    ];
    for (const id of Object.keys(fakeEnv)) {
      const spec = probes[id];
      const seen = { ...(spec.request ? { request: answer } : {}), page: answer };
      const checks = keylessChecks({ spec, mode: "wrong-key", seen, demoResponses: { request: answer, page: answer }, baseUrl: base });
      expect(checks.some((c: { kind?: string }) => c.kind === "config"), id).toBe(true);
    }
    const withoutRequest = { ...probes["postgres-drizzle"], request: undefined };
    expect(hasConfigCheck(withoutRequest)).toBe(false);
    const checks = keylessChecks({ spec: withoutRequest, mode: "wrong-key", seen: { page: answer }, baseUrl: base });
    expect(checks.every((c: { ok: boolean }) => c.ok)).toBe(true);
    expect(provenLevels([...passed, ...checks])).toEqual(["build", "demo"]);
  });

  it("använder bara värden som syns vara påhittade och aldrig når en riktig tjänst med en riktig nyckel", () => {
    const calLink = blockNormalizeCalLink();
    for (const [id, values] of Object.entries(fakeEnv)) {
      for (const [name, value] of Object.entries(values)) {
        const decoded = value.startsWith("pk_test_") ? Buffer.from(value.slice(8), "base64").toString("utf8") : "";
        const fake =
          /0{10,}/u.test(value) ||
          /@127\.0\.0\.1:9\/|^https?:\/\/127\.0\.0\.1:9$/u.test(value) ||
          /@example\.com>?$/u.test(value) ||
          decoded.endsWith(".invalid$") ||
          // Provets egen länk, som blocket godtar; utan webbläsare anropas inte Cal.com.
          (name === "NEXT_PUBLIC_CALCOM_LINK" && value === CALCOM_PROBE_LINK && calLink(value) === value);
        expect(fake, `${id} ${name}`).toBe(true);
        expect(value, `${id} ${name}`).not.toMatch(/placeholder|not[_-]?a?[_-]?real|dummy|changeme/iu);
      }
    }
  });

  it("tar bort varje env-namn som ett hårt block läser ur demolägets miljö", () => {
    const names = keylessEnvNames();
    for (const manifest of Object.values(hardManifests)) {
      for (const envVar of manifest.envVars ?? []) expect(names).toContain(envVar.key);
    }
    expect(names).toEqual(expect.arrayContaining(["KV_REST_API_URL", "KV_REST_API_TOKEN", ...ALL_PROVIDER_SECRET_NAMES]));
    const env = Object.fromEntries(names.map((name) => [name, "riktigt-värde"]));
    expect(keylessCleanEnv({ ...env, PATH: "/bin" })).toEqual({ PATH: "/bin" });
  });

  it("godtar en sida som svarar eller stannar på sajten, aldrig 5xx eller en omdirigering bort", () => {
    const base = "http://127.0.0.1:3420";
    const page = (status: number, location: string | null = null) => ({ status, json: null, text: "", location });
    expect(pageStaysOnSite(page(200), base)).toBe(true);
    expect(pageStaysOnSite(page(307, "/konto"), base)).toBe(true);
    expect(pageStaysOnSite(page(307, `${base}/`), base)).toBe(true);
    expect(pageStaysOnSite(page(307, "https://sajtmaskin-prov.clerk.invalid/v1/client/handshake"), base)).toBe(false);
    expect(pageStaysOnSite(page(500), base)).toBe(false);
    expect(pageStaysOnSite(page(404), base)).toBe(false);
  });

  it("stoppar CI för bygge och demoläge alltid, för konfigurationsprovet bara på ett godkänt block", () => {
    const check = (mode: string, ok: boolean) => ({ mode, name: mode, ok, detail: "" });
    const redConfig = [check("build", true), check("demo", true), check("wrong-key", false)];
    expect(blockingFailures(redConfig, "unverified")).toEqual([]);
    expect(blockingFailures(redConfig, "accepted")).toEqual([redConfig[2]]);
    for (const mode of ["build", "demo", "setup"]) {
      expect(blockingFailures([check(mode, false)], "unverified"), mode).toHaveLength(1);
    }
  });
});

/** Källtext i en komponent som kan nå besökaren: utan kommentarer och utan `process.env.X`. */
function visitorFacingSource(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|[^:"'`\w])\/\/.*$/gmu, "$1")
    .replace(/process\.env\.[A-Z0-9_]+/gu, "");
}

/**
 * Komponenter som ännu visar variabelnamn för besökaren, i halvkopplat läge
 * eller i Stripes demoruta. De väntar på ett beslut (live-posterna för Stripe
 * och Resend); listan får bara krympa, och en rättad fil måste lämna den.
 */
const PENDING_VISITOR_ENV_NAMES: Record<string, string[]> = {
  "mailchimp-newsletter/components/newsletter-form.tsx": ["MAILCHIMP_API_KEY", "MAILCHIMP_AUDIENCE_ID"],
  "resend-contact-form/components/contact-form.tsx": ["CONTACT_EMAIL_TO", "EMAIL_FROM", "RESEND_API_KEY"],
  "stripe-checkout/components/checkout-button.tsx": ["STRIPE_SECRET_KEY"],
};

describe("besökartext i hårda block: inga variabelnamn eller .env-filer", () => {
  const envNames = [...new Set(Object.values(hardManifests).flatMap((manifest) => (manifest.envVars ?? []).map((envVar) => envVar.key)))];

  it("ingen komponent visar ett variabelnamn eller en .env-fil för besökaren", () => {
    const shown: Record<string, string[]> = {};
    for (const id of Object.keys(hardManifests)) {
      const manifest = JSON.parse(readFileSync(`${HARD_ROOT}/${id}/manifest.json`, "utf8")) as { files?: Array<{ path: string }> };
      for (const { path } of manifest.files ?? []) {
        if (!path.endsWith(".tsx")) continue;
        const text = visitorFacingSource(readFileSync(`${HARD_ROOT}/${id}/${path}`, "utf8"));
        const names = envNames.filter((name) => text.includes(name));
        if (/(?<!\w)\.env\b/u.test(text)) names.push(".env");
        if (names.length > 0) shown[`${id}/${path}`] = names.sort();
      }
    }
    expect(shown).toEqual(PENDING_VISITOR_ENV_NAMES);
  });

  it("räknar ett variabelnamn i text eller attribut, men inte i en kommentar eller process.env", () => {
    const names = (source: string) => envNames.filter((name) => visitorFacingSource(source).includes(name));
    expect(names("<p>Koppla <code>NEXT_PUBLIC_CALCOM_LINK</code></p>")).toEqual(["NEXT_PUBLIC_CALCOM_LINK"]);
    expect(names('envKeys={["STRIPE_SECRET_KEY"]}')).toEqual(["STRIPE_SECRET_KEY"]);
    expect(names("const link = process.env.NEXT_PUBLIC_CALCOM_LINK;\n// NEXT_PUBLIC_CALCOM_LINK\n{/* CLERK_SECRET_KEY */}")).toEqual([]);
    expect(names('<a href="https://cal.com/x">NEXT_PUBLIC_CALCOM_LINK</a>')).toEqual(["NEXT_PUBLIC_CALCOM_LINK"]);
  });
});

describe("kontolöst läge: falska värden lämnar blockets demoläge", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("passerar varje blocks egen konfigurationsgrind, också Cal.com-länkens", async () => {
    const withEnv = (id: string) => {
      for (const [name, value] of Object.entries(fakeEnv[id])) vi.stubEnv(name, value);
    };
    withEnv("visitor-counter");
    const visits = await import("../../data/dossiers/hard/visitor-counter/components/lib/visits/config");
    expect(visits.getVisitStoreConfig()).toEqual({ url: "https://127.0.0.1:9", token: fakeEnv["visitor-counter"].UPSTASH_REDIS_REST_TOKEN });
    withEnv("vercel-blob-media");
    const media = await import("../../data/dossiers/hard/vercel-blob-media/components/lib/media-storage/config");
    expect(media.isMediaStorageConfigured()).toBe(true);
    withEnv("supabase-auth");
    const supabase = await import("../../data/dossiers/hard/supabase-auth/components/lib/supabase/config");
    expect(supabase.isSupabaseAuthConfigured()).toBe(true);
    const clerk = await import("../../data/dossiers/hard/clerk-auth/components/clerk-provider-shell");
    expect(clerk.isLikelyValidClerkPublishableKey(fakeEnv["clerk-auth"].NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY)).toBe(true);
    withEnv("postgres-drizzle");
    const db = await import("../../data/dossiers/hard/postgres-drizzle/components/lib/db/index");
    expect(db.isDbConfigured()).toBe(true);
    expect(blockNormalizeCalLink()(fakeEnv["calcom-booking"].NEXT_PUBLIC_CALCOM_LINK)).toBe(CALCOM_PROBE_LINK);
  });
});

describe("kontolöst läge: ett grönt konfigurationsprov visar att värdet lästes", () => {
  const html = (text: string, scripts?: string): ProbeResponse => ({ status: 200, json: null, text, location: null, scripts });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("godkänner ett konfigurationsprov bara när samma kontroll underkänner demolägets svar", () => {
    const always = { name: "alltid grön", ok: () => true };
    const strict = { name: "kräver värdet", ok: (r: ProbeResponse) => r.text.includes("värdet") };
    expect(configDistinctFromDemo(always, html("demo"))).toBe(false);
    expect(configDistinctFromDemo(strict, html("demo"))).toBe(true);
    expect(configDistinctFromDemo(strict, undefined)).toBe(false);
  });

  // Blockets riktiga komponent ritad som på servern, utan nätanrop. Grön bara
  // om blocket läser NEXT_PUBLIC_CALCOM_LINK och ritar inbäddningen för den.
  it("bokning (calcom-booking): den påhittade länken lämnar demoläget och syns i den ritade sidan", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("inget nätanrop i provet");
    }));
    const render = async (link: string) => {
      vi.resetModules();
      vi.stubEnv("NEXT_PUBLIC_CALCOM_LINK", link);
      const { BookingCalendar } = await import("../../data/dossiers/hard/calcom-booking/components/booking-calendar");
      return html(renderToString(createElement(BookingCalendar, { title: "Boka ett samtal", description: "Välj en tid som passar dig." })));
    };
    const page = probes["calcom-booking"].page!;
    const demo = await render("");
    const config = await render(fakeEnv["calcom-booking"].NEXT_PUBLIC_CALCOM_LINK);
    expect(page.demo!.ok(demo)).toBe(true);
    expect(page.config!.ok(config), config.text.slice(0, 300)).toBe(true);
    expect(page.demo!.ok(config)).toBe(false);
    expect(configDistinctFromDemo(page.config!, demo)).toBe(true);
    expect(config.text).toContain(`href="https://cal.com/${CALCOM_PROBE_LINK}"`);
    expect(fetch).not.toHaveBeenCalled();
    // Demoläget känns igen på markören, och besökaren ser inget variabelnamn.
    expect(demo.text).toContain(demoNotice("calcom-booking"));
    expect(showsEnvName(demo.text, "calcom-booking")).toBe(false);
    expect(page.demo!.ok({ ...demo, text: `${demo.text}<code>NEXT_PUBLIC_CALCOM_LINK</code>` })).toBe(false);
  });

  // Notisen ritad som på servern. Blockets `@/lib/supabase/config` finns bara i
  // den genererade sajten, så komponenten transpileras och grinden ersätts av
  // sitt svar (samma grepp som `blockNormalizeCalLink`).
  it("inloggning (supabase-auth): demonotisen bär markören, och med värden försvinner den", () => {
    const source = readFileSync("data/dossiers/hard/supabase-auth/components/supabase-auth-notice.tsx", "utf8");
    const js = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
    }).outputText;
    const render = (configured: boolean) => {
      const exports: Record<string, unknown> = {};
      const load = (id: string) => {
        if (id === "@/lib/supabase/config") return { isSupabaseAuthConfigured: () => configured };
        throw new Error(`oväntad import: ${id}`);
      };
      new Function("exports", "require", "React", js)(exports, load, { createElement });
      return html(`<main>${renderToString(createElement(exports.SupabaseAuthNotice as () => null))}</main>`);
    };
    const page = probes["supabase-auth"].page!;
    const demo = render(false);
    const config = render(true);
    expect(page.demo!.ok(demo), demo.text).toBe(true);
    expect(page.config!.ok(config)).toBe(true);
    expect(configDistinctFromDemo(page.config!, demo)).toBe(true);
    expect(showsEnvName(demo.text, "supabase-auth")).toBe(false);
    expect(page.demo!.ok({ ...demo, text: `${demo.text}NEXT_PUBLIC_SUPABASE_URL` })).toBe(false);
  });

  it("inloggning (clerk-auth): demobannern bär markören och nämner inga nycklar", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "");
    const { ClerkProviderShell } = await import("../../data/dossiers/hard/clerk-auth/components/clerk-provider-shell");
    const demo = html(renderToString(createElement(ClerkProviderShell, null, createElement("main", null, "sidan"))));
    const page = probes["clerk-auth"].page!;
    expect(page.demo!.ok(demo), demo.text).toBe(true);
    expect(configDistinctFromDemo(page.config!, demo)).toBe(true);
    expect(page.config!.ok(html("<main>sidan</main>"))).toBe(true);
    expect(page.demo!.ok({ ...demo, text: `${demo.text}CLERK_SECRET_KEY` })).toBe(false);
  });

  it("analys (vercel-analytics): kräver att sidans skript lägger in båda analysskripten", () => {
    const demo = probes["vercel-analytics"].page!.demo!;
    // Paketens egen kod, som bundlern lägger i sidans skript.
    const packages = [
      readFileSync("node_modules/@vercel/analytics/dist/react/index.mjs", "utf8"),
      readFileSync("node_modules/@vercel/speed-insights/dist/next/index.mjs", "utf8"),
    ].join("\n");
    for (const marker of ANALYTICS_SCRIPT_MARKERS) expect(packages).toContain(marker);
    expect(demo.ok(html("<main><h1>Välkommen</h1></main>"))).toBe(false);
    expect(demo.ok(html("<main><h1>Välkommen</h1></main>", ""))).toBe(false);
    expect(demo.ok(html("<main></main>", readFileSync("node_modules/@vercel/analytics/dist/react/index.mjs", "utf8")))).toBe(false);
    expect(demo.ok(html("<main><h1>Välkommen</h1></main>", packages))).toBe(true);
    expect(demo.ok({ ...html("", packages), status: 500 })).toBe(false);
  });

  it("hittar sidans Next-skript i skripttaggarna och i RSC-datat, utan dubbletter", () => {
    const page = [
      '<script src="/_next/static/chunks/webpack-1a2b.js" async=""></script>',
      '<script src="/_next/static/chunks/app/dossier-acceptance/page-9f8e.js" async=""></script>',
      'self.__next_f.push([1,"2:I[4567,[\\"177\\",\\"static/chunks/app/dossier-acceptance/page-9f8e.js\\",\\"88\\",\\"static/chunks/88-c0ffee.js\\"],\\"AnalyticsProviders\\"]"])',
      '<link rel="stylesheet" href="/_next/static/css/app.css">',
    ].join("\n");
    expect(pageScriptPaths(page)).toEqual([
      "/_next/static/chunks/88-c0ffee.js",
      "/_next/static/chunks/app/dossier-acceptance/page-9f8e.js",
      "/_next/static/chunks/webpack-1a2b.js",
    ]);
    expect(pageScriptPaths("<main>ingen skripttagg</main>")).toEqual([]);
  });

  it("knyter utkastet till PR:ens head, inte GitHubs tillfälliga merge-commit", () => {
    const head = "a".repeat(40);
    const merge = "b".repeat(40);
    const event = () => ({ pull_request: { head: { sha: head } } });
    expect(draftCommit({ GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: "event.json", GITHUB_SHA: merge }, event)).toBe(head);
    expect(draftCommit({ GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_EVENT_PATH: "event.json", GITHUB_SHA: merge }, event)).toBe(merge);
    expect(draftCommit({ GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: "event.json", GITHUB_SHA: merge }, () => {
      throw new Error("ingen fil");
    })).toBe(merge);
  });
});

describe("kontolöst läge: blockets lugna fel med falsk nyckel, utan nätanrop", () => {
  const providerAnswer = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const post = (path: string, body: unknown) =>
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost" },
      body: JSON.stringify(body),
    });

  /** Bara blockets falska värden; alla andra blocknamn är tomma, som i CI. */
  function useFakeEnv(id: string) {
    for (const name of keylessEnvNames()) vi.stubEnv(name, "");
    for (const [name, value] of Object.entries(fakeEnv[id])) vi.stubEnv(name, value);
  }

  /** Blockets svar mot tabellen som CI använder: lugnt fel, inte demo, inget falskt värde i svaret. */
  function expectCalmError(id: string, res: ProbeResponse) {
    expect(probes[id].config!.ok(res), `${id}: ${res.status} ${res.text.slice(0, 200)}`).toBe(true);
    expect(probes[id].demo!.ok(res), id).toBe(false);
    for (const [name, value] of Object.entries(fakeEnv[id])) {
      if (!name.startsWith("NEXT_PUBLIC_")) expect(res.text, `${id} ${name}`).not.toContain(value);
    }
  }

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.doUnmock("stripe");
    vi.resetModules();
  });

  it("betalning (stripe-checkout): nyckeln når SDK:n och avvisningen blir 500 checkout-failed", async () => {
    useFakeEnv("stripe-checkout");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const keys: string[] = [];
    // Stripes SDK går inte genom fetch; den byts ut så att inget anrop lämnar testet.
    vi.doMock("stripe", () => ({
      default: class {
        constructor(key: string) {
          keys.push(key);
        }
        checkout = {
          sessions: {
            create: async () => {
              throw Object.assign(new Error("Invalid API Key provided: sk_test_****0000"), { type: "StripeAuthenticationError", statusCode: 401 });
            },
          },
        };
      },
    }));
    const { POST } = await import("../../data/dossiers/hard/stripe-checkout/components/api/checkout-session/route");
    const res = await asProbeResponse(await POST(post("/api/checkout-session", probes["stripe-checkout"].request!.body)));
    expect(keys).toEqual([fakeEnv["stripe-checkout"].STRIPE_SECRET_KEY]);
    expectCalmError("stripe-checkout", res);
  });

  it.each([
    ["resend-contact-form", "api.resend.com", "/api/contact", { statusCode: 401, name: "validation_error", message: "API key is invalid" }],
    ["mailchimp-newsletter", "us1.api.mailchimp.com", "/api/newsletter-subscribe", { title: "API Key Invalid", detail: "Your API key may be invalid." }],
  ])("e-post (%s): leverantören nekar nyckeln och blocket svarar lugnt", async (id, host, path, rejection) => {
    useFakeEnv(id);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      calls.push(new URL(String(input instanceof Request ? input.url : input)).host);
      return providerAnswer(401, rejection);
    }));
    const route = id === "resend-contact-form"
      ? await import("../../data/dossiers/hard/resend-contact-form/components/api/contact/route")
      : await import("../../data/dossiers/hard/mailchimp-newsletter/components/api/newsletter-subscribe/route");
    const res = await asProbeResponse(await route.POST(post(path, probes[id].request!.body) as never));
    expect(calls).toEqual([host]);
    expectCalmError(id, res);
  });

  it("AI (openai-chat): OpenAI nekar nyckeln och chatten får en fast felrad utan leverantörens text", async () => {
    useFakeEnv("openai-chat");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      calls.push(new URL(String(input instanceof Request ? input.url : input)).host);
      return providerAnswer(401, {
        error: { message: "Incorrect API key provided: sk-0000****0000.", type: "invalid_request_error", code: "invalid_api_key" },
      });
    }));
    const { POST } = await import("../../data/dossiers/hard/openai-chat/components/api/chat/route");
    const res = await asProbeResponse(await POST(post("/api/chat", probes["openai-chat"].request!.body)));
    expect(calls).toEqual(["api.openai.com"]);
    expectCalmError("openai-chat", res);
  });

  // Routen importerar `@/lib/visits/...`, som bara den genererade sajten har;
  // här provas serverdelen som routen fångar till 502 visits-read-failed.
  // Routen själv provas av CI-steget på den byggda sajten.
  it("statistik (visitor-counter): falsk adress och nyckel ger ett fel som routen fångar, utan nyckeln i texten", async () => {
    useFakeEnv("visitor-counter");
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      calls.push(new URL(String(input instanceof Request ? input.url : input)).host);
      throw new TypeError("fetch failed");
    }));
    const { readVisitStats } = await import("../../data/dossiers/hard/visitor-counter/components/lib/visits/server");
    const error = await readVisitStats().then(() => null, (reason: unknown) => reason);
    expect(calls).toEqual(["127.0.0.1:9"]);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain(fakeEnv["visitor-counter"].UPSTASH_REDIS_REST_TOKEN);
    const routeSource = readFileSync("data/dossiers/hard/visitor-counter/components/api/visits/route.ts", "utf8");
    expect(routeSource).toContain('{ ok: false, error: "visits-read-failed" }, { status: 502 }');
  });
});

describe("provider-live.yml: arbetsflödets kontrakt", () => {
  const source = readFileSync(`.github/workflows/${PROVIDER_LIVE_WORKFLOW}`, "utf8");
  const evaluate = (candidate: string, others: { name: string; source: string }[] = []) =>
    evaluateProviderLiveWorkflow([{ name: PROVIDER_LIVE_WORKFLOW, source: candidate }, ...others], PROVIDER_LIVE_SECRETS);
  const mutate = (from: string, to: string) => {
    expect(source).toContain(from);
    return source.replace(from, to);
  };

  it("godkänner arbetsflödet som det ligger i repot", () => {
    expect(evaluate(source)).toEqual([]);
  });

  it.each([
    ["en PR-händelse", "on:\n  workflow_dispatch: {}", "on:\n  workflow_dispatch: {}\n  pull_request: {}"],
    ["skrivrätt", "permissions:\n  contents: read\n\njobs:", "permissions:\n  contents: write\n\njobs:"],
    ["ingen miljö", "    environment: provider-live\n", ""],
    ["en gren utanför preview och master", "github.ref == 'refs/heads/preview' || github.ref == 'refs/heads/master' }}\n    runs-on", "true }}\n    runs-on"],
    ["ingen Stripe-testgrind", "sk_test_*)", "sk_*)"],
    ["hemligheter i bygget", "run: node scripts/dossiers/provider-live.mjs prepare", "env:\n          RESEND_API_KEY: ${{ secrets.RESEND_API_KEY }}\n        run: node scripts/dossiers/provider-live.mjs prepare"],
    ["fel blocks hemlighet", "          STRIPE_TEST_PRICE_ID: ${{ secrets.STRIPE_TEST_PRICE_ID }}\n", "          STRIPE_TEST_PRICE_ID: ${{ secrets.STRIPE_TEST_PRICE_ID }}\n          RESEND_API_KEY: ${{ secrets.RESEND_API_KEY }}\n"],
    ["en sparad git-token", "persist-credentials: false", "persist-credentials: true"],
    ["en rapport som kan hoppas över", "if: ${{ always() }}\n        run: node scripts/dossiers/provider-live.mjs report", "run: node scripts/dossiers/provider-live.mjs report"],
  ])("nekar %s", (_label, from, to) => {
    expect(evaluate(mutate(from, to)).length).toBeGreaterThan(0);
  });

  it("nekar ett annat arbetsflöde som använder miljön provider-live", () => {
    const other = "on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    environment:\n      name: provider-live\n    steps:\n      - run: echo hej\n";
    expect(evaluate(source, [{ name: "annat.yml", source: other }])).toEqual([
      "annat.yml job x may not use the provider-live environment",
    ]);
  });
});
