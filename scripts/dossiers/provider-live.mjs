#!/usr/bin/env node
/**
 * Liveprov av de fyra kopplade blocken i grupp I (H14 åtgärd 4 och 6):
 * `stripe-checkout`, `resend-contact-form`, `calcom-booking` och
 * `visitor-counter`, mot Sajtmaskins egna testkonton.
 *
 * Körs av `.github/workflows/provider-live.yml` (bara manuell start, miljön
 * `provider-live`) i tre steg:
 *
 * 1. `prepare`: materialiserar varje block som ett genererat kundprojekt (samma
 *    väg som den nyckellösa matrisen), installerar och bygger. Steget får inga
 *    hemligheter, eftersom paketens installationsskript kör här.
 * 2. `probe <block>`: ett steg per block, med bara det blockets hemligheter.
 *    Projektet startas med `next start` och provas genom sina egna API-routes:
 *    - demo: utan nycklar ska blocket svara med sitt ärliga demoläge;
 *    - live: testkontots nycklar, ett riktigt anrop till leverantören;
 *    - fel nyckel: en påhittad nyckel ska ge blockets lugna felsvar.
 *    Cal.com har ingen route i blocket; där provas länken mot cal.com.
 * 3. `report`: sammanfattning, förslag på bevisposter och rött om något prov
 *    saknas eller misslyckades. Ett prov som inte kördes räknas aldrig som
 *    grönt (docs/contracts/dossier-system.md).
 *
 * Säkerhet:
 * - Stripe-nyckeln måste börja med `sk_test_`; annars körs inget Stripe-prov.
 * - Inga svarskroppar, serverloggar eller nyckelvärden skrivs ut. Utskriften är
 *   kontrollnamn, ja/nej och HTTP-status; serverloggarna stannar på runnern.
 * - Provmejlet går bara till `CONTACT_EMAIL_TO` (routen skickar dit), och
 *   svarsadressen är samma adress, så ingen tredje adress berörs.
 * - Stripe-sessionen som provet skapar avslutas (`expire`) direkt.
 * - Bevisposten (`data/dossiers/_evidence/<id>.json`) checkas in för hand i en
 *   egen PR efter granskning; jobbet har bara läsrätt.
 *
 * Kontolöst läge (ägarbeslut 2026-12-10): `keyless <block> <projektmapp>` körs
 * av `.github/workflows/dossier-acceptance.yml` direkt efter matrisens bygge,
 * för alla hårda block och utan någon hemlighet eller GitHub-miljö. Blocket
 * provas i demoläge och med påhittade värden (`KEYLESS_CONFIG_ENV`), som ska ge
 * blockets lugna fel (Cal.com: inbäddningen med den påhittade länken). Samma
 * kontroll ska underkänna demolägets svar, så att ett grönt prov visar att
 * värdet lästes. Ett godkänt prov ger nivåerna `build`, `demo` och `config`;
 * liveprovet ovan är ett eget märke ovanpå.
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  computeDossierContentHashFromDir,
  manifestHasEnvVars,
  PROVIDER_LIVE_DOSSIERS,
  PROVIDER_LIVE_SECRETS,
} from "../../src/lib/gen/dossiers/verification-evidence.mjs";

// Samma sökvägsberäkning som check-contract.mjs: den globala URL:en är jsdoms i
// Vitests standardmiljö och ger ingen file-URL.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Blocken i fast ordning med de hemligheter varje provsteg får. Listan bor i
// verification-evidence.mjs, som `/admin/byggblock` också läser.
export { PROVIDER_LIVE_DOSSIERS, PROVIDER_LIVE_SECRETS };

/** Alla namn som aldrig får nå installation, bygge eller demoläget. */
export const ALL_PROVIDER_SECRET_NAMES = Object.freeze([
  ...new Set([...Object.values(PROVIDER_LIVE_SECRETS).flat(), "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"]),
]);

/**
 * Påhittade nycklar med rätt prefix, så att blocket når leverantören och nekas
 * där. Byggs av ett prefix och nollor, så att de inte liknar en riktig hemlighet.
 */
const fakeKey = (prefix) => `${prefix}${"0".repeat(32)}`;
export const WRONG_KEY_ENV = Object.freeze({
  "stripe-checkout": Object.freeze({ STRIPE_SECRET_KEY: fakeKey("sk_test_") }),
  "resend-contact-form": Object.freeze({ RESEND_API_KEY: fakeKey("re_") }),
  "visitor-counter": Object.freeze({ UPSTASH_REDIS_REST_TOKEN: fakeKey("") }),
});

const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

/** Stripe i testläge är ett krav, inte ett val. Värdet skrivs aldrig ut. */
export function assertStripeTestMode(key) {
  if (typeof key !== "string" || !key.startsWith("sk_test_")) {
    throw new Error("STRIPE_SECRET_KEY börjar inte med sk_test_; liveprovet körs bara mot Stripe i testläge.");
  }
}

/** Saknade hemligheter för ett block, i fast ordning. */
export function missingSecrets(dossierId, env) {
  return PROVIDER_LIVE_SECRETS[dossierId].filter((name) => !String(env[name] ?? "").trim());
}

/** Miljön utan någon av provets hemligheter. */
export function envWithoutSecrets(env) {
  const clean = { ...env };
  for (const name of ALL_PROVIDER_SECRET_NAMES) delete clean[name];
  return clean;
}

/** Den rena miljön plus bara det egna blockets hemligheter. */
export function envForDossier(env, dossierId) {
  const scoped = envWithoutSecrets(env);
  for (const name of PROVIDER_LIVE_SECRETS[dossierId]) scoped[name] = env[name];
  return scoped;
}

/**
 * Samma regler som `normalizeCalLink` i blockets `booking-calendar.tsx`: ett
 * värde som komponenten avvisar (full adress, platshållare, fel tecken) lämnar
 * kundens kalender i demoläge och ska därför ge ett rött prov, inte lagas här.
 * `anna/30min` och `/anna/30min/` blir `anna/30min`; annat blir null.
 */
export function normalizeCalLink(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (/^(?:https?:)?\/\//iu.test(raw)) return null;
  const normalized = raw.replace(/^\/+|\/+$/gu, "");
  if (
    !normalized ||
    /placeholder|preview_not_real|dummy|changeme|your[_-]/iu.test(normalized) ||
    /[?#:%\s]/u.test(normalized)
  ) {
    return null;
  }
  const segments = normalized.split("/");
  if (segments.length > 4) return null;
  if (/^(?:www\.|app\.)?cal\.com$/iu.test(segments[0] ?? "")) return null;
  if (
    segments.some(
      (segment) =>
        segment === "." || segment === ".." || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u.test(segment),
    )
  ) {
    return null;
  }
  return segments.join("/");
}

/** Sessionens id ur Stripes hostade checkout-adress, eller null. */
export function stripeSessionIdFromUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? ""));
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "checkout.stripe.com") return null;
  return /(cs_test_[A-Za-z0-9]+)/u.exec(url.pathname)?.[1] ?? null;
}

/**
 * Nivåerna ett block bevisade: ett läge räknas bara när det hade minst en
 * kontroll och alla var gröna. Ett avbrutet prov (`setup`-fel) bevisar ingen
 * nivå. Ett grönt felnyckelprov (`wrong-key`) ger `config` bara om minst en
 * av dess kontroller är en konfigurationskontroll (`kind: "config"`): att
 * sidan svarar och att inget läcker bevisar inte att värdet prövades. Live
 * kräver att även felnyckelprovet kördes och var grönt. Cal.com-blocket har
 * ingen route med demoläge.
 */
export function provenLevels(checks) {
  if (checks.some((c) => c.mode === "setup" && !c.ok)) return [];
  const passed = (mode) => {
    const inMode = checks.filter((c) => c.mode === mode);
    return inMode.length > 0 && inMode.every((c) => c.ok);
  };
  const configProven = passed("wrong-key") && checks.some((c) => c.mode === "wrong-key" && c.kind === "config");
  const levels = [];
  if (passed("build")) levels.push("build");
  if (passed("demo")) levels.push("demo");
  if (configProven) levels.push("config");
  if (passed("live") && configProven) levels.push("live");
  return levels;
}

// ---------- kontolöst prov: falska värden och väntade svar ----------

/** En stängd port på runnern själv: inget svarar där, och inget lämnar maskinen. */
const CLOSED_LOCAL_HOST = "127.0.0.1:9";
const zeros = (length) => "0".repeat(length);

/**
 * Påhittade värden per hårt block för konfigurationsprovet utan konto. Varje
 * värde har rätt form, så att blocket lämnar demoläget och går sin riktiga
 * kodväg, men inget är en riktig nyckel: nycklar är prefix plus nollor, och
 * adresser pekar på en stängd port på runnern eller på reserverade namn
 * (`example.com`, `.invalid`). Den leverantör som ändå nås nekar nyckeln.
 * Cal.com-länken är välformad och godtas av blocket, som då ritar
 * inbäddningen med en reservlänk till just den länken; utan webbläsare görs
 * inget anrop till Cal.com. `vercel-analytics` har inga nycklar och saknas
 * med avsikt.
 */
export const CALCOM_PROBE_LINK = "sajtmaskin-prov/30min";

export const KEYLESS_CONFIG_ENV = Object.freeze({
  "stripe-checkout": Object.freeze({ STRIPE_SECRET_KEY: fakeKey("sk_test_") }),
  "resend-contact-form": Object.freeze({
    RESEND_API_KEY: fakeKey("re_"),
    EMAIL_FROM: "Sajtmaskin prov <prov@example.com>",
    CONTACT_EMAIL_TO: "prov@example.com",
  }),
  "visitor-counter": Object.freeze({
    UPSTASH_REDIS_REST_URL: `https://${CLOSED_LOCAL_HOST}`,
    UPSTASH_REDIS_REST_TOKEN: fakeKey(""),
  }),
  "calcom-booking": Object.freeze({ NEXT_PUBLIC_CALCOM_LINK: CALCOM_PROBE_LINK }),
  "openai-chat": Object.freeze({ OPENAI_API_KEY: fakeKey("sk-") }),
  "postgres-drizzle": Object.freeze({ DATABASE_URL: `postgres://prov:prov@${CLOSED_LOCAL_HOST}/prov?sslmode=disable` }),
  "vercel-blob-media": Object.freeze({ BLOB_READ_WRITE_TOKEN: `vercel_blob_rw_${zeros(16)}_${zeros(32)}` }),
  "mailchimp-newsletter": Object.freeze({ MAILCHIMP_API_KEY: `${zeros(32)}-us1`, MAILCHIMP_AUDIENCE_ID: zeros(10) }),
  "supabase-auth": Object.freeze({
    NEXT_PUBLIC_SUPABASE_URL: `http://${CLOSED_LOCAL_HOST}`,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: fakeKey(""),
  }),
  "clerk-auth": Object.freeze({
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from("sajtmaskin-prov.clerk.invalid$").toString("base64")}`,
    CLERK_SECRET_KEY: fakeKey("sk_test_"),
  }),
});

/** Monteringssidan som acceptance-mounts.ts skriver för varje block. */
export const ACCEPTANCE_PAGE_PATH = "/dossier-acceptance";
const SAFE_CHAT_ERROR = "The assistant could not answer. Try again.";
/** Skriptadresserna som `@vercel/analytics` och `@vercel/speed-insights` lägger in. */
export const ANALYTICS_SCRIPT_MARKERS = Object.freeze(["/_vercel/insights/script.js", "/_vercel/speed-insights/script.js"]);

const outcome = (name, ok) => Object.freeze({ name, ok });
/**
 * Markören som ett blocks demonotis bär på sidan. Provet känner igen
 * demoläget på den, inte på notisens text, så att besökaren läser klartext
 * utan variabelnamn; vad ägaren ska koppla står i byggarens panel.
 */
export const demoNotice = (dossierId) => `data-demo-notice="${dossierId}"`;
/** Om sidan visar något av blockets variabelnamn för besökaren. */
export const showsEnvName = (text, dossierId) =>
  Object.keys(KEYLESS_CONFIG_ENV[dossierId] ?? {}).some((name) => String(text).includes(name));
/** Demonotisen syns, och besökaren ser inget av blockets variabelnamn. */
const showsDemoNotice = (r, dossierId) => r.status === 200 && r.text.includes(demoNotice(dossierId)) && !showsEnvName(r.text, dossierId);
const isRedirect = (r) => r.status >= 300 && r.status < 400;
const redirectPath = (r) => {
  try {
    return new URL(String(r.location ?? ""), "http://sajt.invalid").pathname;
  } catch {
    return null;
  }
};

/**
 * Vad varje hårt block ska svara utan nyckel (`demo`) och med de falska
 * värdena (`config`: blockets lugna fel, eller för Cal.com inbäddningen med
 * den påhittade länken), genom blockets egen route (`request`) eller på
 * monteringssidan (`page`). Varje funktion får `{ status, json, text,
 * location }`, och `scripts` när sidans post har `scripts: true`, och avgör
 * bara utfallet. Varje `config` ska underkänna demolägets svar
 * (`configDistinctFromDemo`), annars bevisar den inte att värdet lästes.
 * Samma tabell används av CI-provet och av enhetstesterna, som matar den med
 * svar från blockens riktiga filer.
 */
export const KEYLESS_PROBES = Object.freeze({
  "stripe-checkout": {
    request: { path: "/api/checkout-session", method: "POST", body: { priceId: "price_sajtmaskinProv" } },
    demo: outcome("utan nyckel: 503 payments-not-configured", (r) => r.status === 503 && r.json?.error === "payments-not-configured"),
    config: outcome("falsk nyckel: 500 checkout-failed", (r) => r.status === 500 && r.json?.error === "checkout-failed"),
  },
  "resend-contact-form": {
    request: {
      path: "/api/contact",
      method: "POST",
      body: { name: "Sajtmaskin prov", email: "prov@example.com", subject: "Kontolöst prov", message: "Automatiskt prov utan konto.", elapsedMs: 10_000 },
    },
    demo: outcome("utan nyckel: ok med demo=true", (r) => r.status === 200 && r.json?.ok === true && r.json?.demo === true),
    config: outcome("falsk nyckel: 502 send-failed", (r) => r.status === 502 && r.json?.error === "send-failed"),
  },
  "visitor-counter": {
    request: { path: "/api/visits", method: "GET" },
    demo: outcome("utan nyckel: demo=true", (r) => r.status === 200 && r.json?.demo === true),
    config: outcome("falsk adress och nyckel: 502 visits-read-failed", (r) => r.status === 502 && r.json?.error === "visits-read-failed"),
  },
  "calcom-booking": {
    page: {
      demo: outcome("utan länk: demonotisen syns på sidan, utan variabelnamn", (r) => showsDemoNotice(r, "calcom-booking")),
      // Reservlänken till just den påhittade länken finns bara om blocket läste värdet.
      config: outcome(
        "påhittad länk: sidan lämnar demoläget och länkar till just den länken",
        (r) => r.status === 200 && !r.text.includes(demoNotice("calcom-booking")) && r.text.includes(`href="https://cal.com/${CALCOM_PROBE_LINK}"`),
      ),
    },
  },
  "openai-chat": {
    request: {
      path: "/api/chat",
      method: "POST",
      body: { messages: [{ id: "prov-1", role: "user", parts: [{ type: "text", text: "Hej" }] }] },
    },
    demo: outcome("utan nyckel: förberett demosvar strömmas", (r) => r.status === 200 && r.text.includes("demo-assistent")),
    config: outcome(
      "falsk nyckel: fast felrad, inget från leverantören",
      (r) =>
        !/incorrect api key|invalid_api_key|platform\.openai\.com/iu.test(r.text) &&
        ((r.status === 200 && r.text.includes(SAFE_CHAT_ERROR) && !r.text.includes("demo-assistent")) ||
          (r.status === 502 && r.json?.error === SAFE_CHAT_ERROR)),
    ),
  },
  "postgres-drizzle": {
    request: { path: "/api/health/db", method: "GET" },
    demo: outcome("utan adress: 503 ok=false", (r) => r.status === 503 && r.json?.ok === false),
    config: outcome("stängd databasadress: 500 med bara ok=false", (r) => r.status === 500 && JSON.stringify(r.json) === '{"ok":false}'),
  },
  "vercel-blob-media": {
    request: { path: "/api/media", method: "GET" },
    demo: outcome(
      "utan nyckel: exempelbilder med demo=true",
      (r) => r.status === 200 && r.json?.ok === true && r.json?.demo === true && Array.isArray(r.json?.items) && r.json.items.length > 0,
    ),
    config: outcome("falsk nyckel: 502 media-list-failed", (r) => r.status === 502 && r.json?.error === "media-list-failed"),
  },
  "mailchimp-newsletter": {
    request: { path: "/api/newsletter-subscribe", method: "POST", body: { email: "prov@example.com" } },
    demo: outcome("utan nyckel: ok med demo=true", (r) => r.status === 200 && r.json?.ok === true && r.json?.demo === true),
    config: outcome("falsk nyckel: 502 send-failed", (r) => r.status === 502 && r.json?.error === "send-failed"),
  },
  "supabase-auth": {
    request: { path: "/api/auth/callback?code=sajtmaskin-prov&next=/konto", method: "GET" },
    demo: outcome("utan nycklar: inloggningen hoppas över, vidare till /konto", (r) => isRedirect(r) && redirectPath(r) === "/konto"),
    config: outcome("falsk adress: inloggningen misslyckas lugnt, tillbaka till /", (r) => isRedirect(r) && redirectPath(r) === "/"),
    page: {
      demo: outcome("utan nycklar: demonotisen syns, utan variabelnamn", (r) => showsDemoNotice(r, "supabase-auth")),
      config: outcome("med falska nycklar: sidan svarar utan notis", (r) => r.status === 200 && !r.text.includes(demoNotice("supabase-auth"))),
    },
  },
  "clerk-auth": {
    page: {
      demo: outcome("utan nycklar: demonotisen för inloggning syns, utan variabelnamn", (r) => showsDemoNotice(r, "clerk-auth")),
      config: outcome("med falska nycklar: sidan svarar utan demonotis", (r) => r.status === 200 && !r.text.includes(demoNotice("clerk-auth"))),
    },
  },
  // Komponenterna lägger in skripten i webbläsaren, så serverns HTML har ingen
  // skripttagg för dem; provet läser i stället sidans egna Next-skript.
  "vercel-analytics": {
    page: {
      scripts: true,
      demo: outcome(
        "sidans skript lägger in Vercel Analytics och Speed Insights",
        (r) => r.status === 200 && ANALYTICS_SCRIPT_MARKERS.every((marker) => (r.scripts ?? "").includes(marker)),
      ),
    },
  },
});

/**
 * Ett konfigurationsprov bevisar att värdet lästes bara om samma kontroll
 * underkänner svaret i demoläget: annars kan det gröna svaret ha kommit
 * utan värdet.
 */
export function configDistinctFromDemo(config, demoResponse) {
  return Boolean(config && demoResponse) && !config.ok(demoResponse);
}

/** Next-skripten som en sida laddar, ur skripttaggarna och sidans RSC-data. */
export function pageScriptPaths(html) {
  const paths = new Set();
  for (const [, path] of String(html).matchAll(/(?:\/_next\/)?(static\/chunks\/[\w\-.~%[\]/]+?\.js)(?![\w.])/gu)) {
    paths.add(`/_next/${path}`);
  }
  return [...paths].sort();
}

/** Sidan svarar 2xx, eller skickar vidare inom samma sajt (aldrig 5xx eller bort). */
export function pageStaysOnSite(r, baseUrl) {
  if (r.status >= 200 && r.status < 300) return true;
  if (!isRedirect(r)) return false;
  try {
    return new URL(String(r.location ?? ""), baseUrl).origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
}

/** Alla env-namn som hårda block läser, så att demoläget aldrig får ett riktigt värde. */
export function keylessEnvNames(root = REPO_ROOT) {
  const names = new Set([...ALL_PROVIDER_SECRET_NAMES, "KV_REST_API_URL", "KV_REST_API_TOKEN"]);
  for (const values of Object.values(KEYLESS_CONFIG_ENV)) for (const name of Object.keys(values)) names.add(name);
  const hardRoot = join(root, "data", "dossiers", "hard");
  for (const entry of readdirSync(hardRoot, { withFileTypes: true })) {
    const manifestPath = join(hardRoot, entry.name, "manifest.json");
    if (!entry.isDirectory() || !existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    for (const envVar of Array.isArray(manifest.envVars) ? manifest.envVars : []) {
      if (typeof envVar?.key === "string") names.add(envVar.key);
    }
  }
  return [...names].sort();
}

/** Miljön utan något av de hårda blockens env-namn. */
export function keylessCleanEnv(env, root = REPO_ROOT) {
  const clean = { ...env };
  for (const name of keylessEnvNames(root)) delete clean[name];
  return clean;
}

/**
 * Vilka röda kontroller som stoppar CI. Bygget, demoläget och ett avbrutet
 * prov stoppar alltid: utan nyckel är demoläget vad varje kund får. Ett rött
 * konfigurationsprov stoppar bara ett block som redan är `accepted`; ett
 * `unverified` block förblir obekräftat (kundens märke «Obekräftad koppling»)
 * och får en varning med utkastet.
 */
export function blockingFailures(checks, verificationStatus) {
  return checks.filter((c) => !c.ok && (c.mode !== "wrong-key" || verificationStatus === "accepted"));
}

// ---------- körning ----------

function workRoot(env) {
  return resolve(env.PROVIDER_LIVE_ROOT || join(env.RUNNER_TEMP || tmpdir(), "provider-live"));
}

function resultPath(root, dossierId) {
  return join(root, `${dossierId}.result.json`);
}

function run(command, args, { cwd, env, label, shell = false }) {
  console.log(`> ${label}`);
  const result = spawnSync(command, args, { cwd, env, stdio: "inherit", shell });
  if (result.error || result.status !== 0) throw new Error(`${label} misslyckades`);
}

/** npm är en .cmd-fil på Windows och kräver skal där; argumenten är egna sökvägar. */
function runNpm(args, options) {
  return run("npm", args, { ...options, shell: process.platform === "win32" });
}

async function startServer({ projectRoot, env, port, logPath }) {
  const log = openSync(logPath, "a");
  const nextBin = join(projectRoot, "node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, [nextBin, "start", "-p", String(port)], {
    cwd: projectRoot,
    env: { ...env, PORT: String(port), NEXT_TELEMETRY_DISABLED: "1" },
    stdio: ["ignore", log, log],
    shell: false,
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && child.exitCode === null) {
    try {
      // Vilket svar som helst betyder att servern är uppe; en omdirigering
      // bort från sajten provas först i sidkontrollen.
      const res = await fetch(baseUrl, { redirect: "manual", signal: AbortSignal.timeout(2_000) });
      await res.arrayBuffer();
      return { baseUrl, stop: () => stopServer(child) };
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  await stopServer(child);
  throw new Error("servern startade inte (loggen stannar på runnern)");
}

function stopServer(child) {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise((resolveStop) => {
    child.once("exit", () => resolveStop());
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
  });
}

async function call(baseUrl, path, { method = "GET", body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "user-agent": BROWSER_UA,
      origin: baseUrl,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

function recorder(dossierId) {
  const checks = [];
  return {
    checks,
    check(mode, name, ok, detail = "", kind = undefined) {
      checks.push({ mode, name, ok: Boolean(ok), detail, ...(kind ? { kind } : {}) });
      console.log(`${ok ? "OK " : "FEL"} ${dossierId} [${mode}] ${name}${detail ? ` (${detail})` : ""}`);
    },
  };
}

// ---------- prov per block ----------

const ROUTE_PROBES = {
  async "stripe-checkout"({ baseUrl, mode, env, check }) {
    const res = await call(baseUrl, "/api/checkout-session", {
      method: "POST",
      body: { priceId: mode === "live" ? env.STRIPE_TEST_PRICE_ID : "price_sajtmaskinLiveprov" },
    });
    if (mode === "demo") {
      check(mode, "utan nyckel: 503 payments-not-configured", res.status === 503 && res.json?.error === "payments-not-configured", `HTTP ${res.status}`);
      return;
    }
    if (mode === "wrong-key") {
      check(mode, "fel nyckel: 500 checkout-failed", res.status === 500 && res.json?.error === "checkout-failed", `HTTP ${res.status}`);
      return;
    }
    const sessionId = stripeSessionIdFromUrl(res.json?.url);
    check(mode, "checkout-session skapad på checkout.stripe.com", res.status === 200 && Boolean(sessionId), `HTTP ${res.status}`);
    if (!sessionId) return;
    const headers = { authorization: `Bearer ${env.STRIPE_SECRET_KEY}` };
    const read = await fetch(`https://api.stripe.com/v1/checkout/sessions/${sessionId}`, {
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    const session = read.ok ? await read.json() : (await read.arrayBuffer(), null);
    check(mode, "sessionen är mode=payment och livemode=false", session?.mode === "payment" && session?.livemode === false, `HTTP ${read.status}`);
    const expire = await fetch(`https://api.stripe.com/v1/checkout/sessions/${sessionId}/expire`, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    await expire.arrayBuffer();
    check(mode, "provsessionen avslutad (expire)", expire.ok, `HTTP ${expire.status}`);
  },

  async "resend-contact-form"({ baseUrl, mode, env, check, runLabel }) {
    const res = await call(baseUrl, "/api/contact", {
      method: "POST",
      body: {
        name: "Sajtmaskin liveprov",
        // Svarsadressen är mottagaren själv; i demoläget finns ingen mottagare.
        email: env.CONTACT_EMAIL_TO || "liveprov@example.com",
        subject: `Sajtmaskin liveprov ${runLabel}`,
        message: `Automatiskt liveprov av blocket resend-contact-form (${runLabel}). Inget att göra.`,
        elapsedMs: 10_000,
      },
    });
    if (mode === "demo") {
      check(mode, "utan nyckel: ok med demo=true, inget utskick", res.status === 200 && res.json?.ok === true && res.json?.demo === true, `HTTP ${res.status}`);
    } else if (mode === "wrong-key") {
      check(mode, "fel nyckel: 502 send-failed", res.status === 502 && res.json?.error === "send-failed", `HTTP ${res.status}`);
    } else {
      check(mode, "provmejl skickat via Resend till CONTACT_EMAIL_TO", res.status === 200 && res.json?.ok === true && res.json?.demo !== true, `HTTP ${res.status}`);
    }
  },

  async "visitor-counter"({ baseUrl, mode, check }) {
    const before = await call(baseUrl, "/api/visits");
    if (mode === "wrong-key") {
      check(mode, "fel nyckel: 502 visits-read-failed", before.status === 502 && before.json?.error === "visits-read-failed", `HTTP ${before.status}`);
      return;
    }
    const demo = mode === "demo";
    check(mode, demo ? "utan nyckel: demo=true" : "läser Upstash: demo=false", before.status === 200 && before.json?.demo === demo, `HTTP ${before.status}`);
    const beacon = await call(baseUrl, "/api/visits", { method: "POST", body: { newVisitor: true } });
    check(mode, "besöket räknas (counted=true)", beacon.status === 200 && beacon.json?.counted === true, `HTTP ${beacon.status}`);
    const after = await call(baseUrl, "/api/visits");
    const viewsBefore = Number(before.json?.stats?.total?.views ?? Number.NaN);
    const viewsAfter = Number(after.json?.stats?.total?.views ?? Number.NaN);
    check(mode, demo ? "demoräknaren ökade" : "räknaren ökade i Upstash (INCR, GET)", after.status === 200 && Number.isFinite(viewsAfter) && viewsAfter >= viewsBefore + 1, `HTTP ${after.status}`);
  },
};

/** HTTP-status för en sida, eller felets namn; ett avbrutet anrop blir en röd kontroll. */
async function pageStatus(url) {
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
    await res.arrayBuffer();
    return { status: res.status, detail: `HTTP ${res.status}` };
  } catch (error) {
    return { status: null, detail: error instanceof Error ? error.name : "fel" };
  }
}

async function probeCalcom({ env, check }) {
  const link = normalizeCalLink(env.NEXT_PUBLIC_CALCOM_LINK);
  check("live", "NEXT_PUBLIC_CALCOM_LINK godtas av blocket (samma regler som komponenten)", Boolean(link));
  if (!link) return;
  const page = await pageStatus(`https://cal.com/${link}`);
  check("live", "Cal.com-händelsen finns (sidan svarar 200)", page.status === 200, page.detail);
  const missing = await pageStatus(`https://cal.com/${link}-sajtmaskin-finns-inte`);
  check("wrong-key", "påhittad händelse: Cal.com svarar 404", missing.status === 404, missing.detail);
}

// ---------- kommandon ----------

function prepare(env) {
  const root = workRoot(env);
  mkdirSync(root, { recursive: true });
  const cleanEnv = { ...envWithoutSecrets(env), NEXT_TELEMETRY_DISABLED: "1" };
  for (const dossierId of PROVIDER_LIVE_DOSSIERS) {
    const projectRoot = join(root, dossierId);
    if (existsSync(projectRoot)) throw new Error(`${projectRoot} finns redan; provet kräver en tom mapp`);
    run(process.execPath, [
      "--import", "tsx", "scripts/dossiers/materialize-acceptance-project.ts",
      `--id=${dossierId}`, `--out=${projectRoot}`,
    ], { cwd: REPO_ROOT, env: cleanEnv, label: `materialisera ${dossierId}` });
    runNpm(["--prefix", projectRoot, "install", "--no-audit", "--no-fund"], { cwd: REPO_ROOT, env: cleanEnv, label: `installera ${dossierId}` });
    runNpm(["--prefix", projectRoot, "run", "build"], { cwd: REPO_ROOT, env: cleanEnv, label: `bygga ${dossierId}` });
    writeFileSync(join(projectRoot, ".provider-live-built"), "ok\n");
  }
}

async function probe(dossierId, env) {
  if (!PROVIDER_LIVE_DOSSIERS.includes(dossierId)) throw new Error(`okänt block: ${dossierId}`);
  const root = workRoot(env);
  const { checks, check: record } = recorder(dossierId);
  // Liveprovets felnyckelkontroller är blockets svar på den påhittade nyckeln,
  // alltså konfigurationskontroller.
  const check = (mode, name, ok, detail = "") => record(mode, name, ok, detail, mode === "wrong-key" ? "config" : undefined);
  const runLabel = env.GITHUB_RUN_ID ? `körning ${env.GITHUB_RUN_ID}` : `lokal ${new Date().toISOString()}`;
  try {
    const missing = missingSecrets(dossierId, env);
    if (missing.length > 0) throw new Error(`hemligheter saknas i miljön provider-live: ${missing.join(", ")}`);
    if (dossierId === "stripe-checkout") assertStripeTestMode(env.STRIPE_SECRET_KEY);
    const projectRoot = join(root, dossierId);
    check("build", "projektet byggdes med next build", existsSync(join(projectRoot, ".provider-live-built")));

    if (dossierId === "calcom-booking") {
      await probeCalcom({ env, check });
    } else {
      const port = 3401 + PROVIDER_LIVE_DOSSIERS.indexOf(dossierId);
      const modes = [
        ["demo", envWithoutSecrets(env)],
        ["live", envForDossier(env, dossierId)],
        ["wrong-key", { ...envForDossier(env, dossierId), ...WRONG_KEY_ENV[dossierId] }],
      ];
      for (const [mode, serverEnv] of modes) {
        let server = null;
        try {
          server = await startServer({ projectRoot, env: serverEnv, port, logPath: join(root, `${dossierId}-${mode}.log`) });
          await ROUTE_PROBES[dossierId]({ baseUrl: server.baseUrl, mode, env, check, runLabel });
        } catch (error) {
          check(mode, "provet kördes klart", false, error instanceof Error ? error.message : "fel");
        } finally {
          await server?.stop();
        }
      }
    }
  } catch (error) {
    check("setup", "provet kunde startas", false, error instanceof Error ? error.message : "fel");
  }
  writeFileSync(resultPath(root, dossierId), `${JSON.stringify({ dossierId, checks }, null, 2)}\n`);
  if (checks.some((c) => !c.ok)) process.exitCode = 1;
}

function report(env) {
  const root = workRoot(env);
  const date = new Date().toISOString().slice(0, 10);
  const commit = draftCommit(env);
  const runUrl = env.GITHUB_RUN_ID
    ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : "lokal körning";
  const results = PROVIDER_LIVE_DOSSIERS.map((dossierId) => {
    const path = resultPath(root, dossierId);
    if (!existsSync(path)) {
      return { dossierId, checks: [{ mode: "setup", name: "provet kördes inte", ok: false, detail: "" }] };
    }
    return JSON.parse(readFileSync(path, "utf8"));
  });
  const evidenceDrafts = results.map(({ dossierId, checks }) => {
    const dir = join(REPO_ROOT, "data", "dossiers", "hard", dossierId);
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
    return {
      id: dossierId,
      date,
      commit,
      contentHash: computeDossierContentHashFromDir(dir, manifest),
      levels: provenLevels(checks),
      runUrl,
      notes: checks.map((c) => `${c.ok ? "ok" : "FEL"} ${c.mode}: ${c.name}`).join("; "),
    };
  });
  const output = env.PROVIDER_LIVE_RESULT || join(root, "provider-live-result.json");
  writeFileSync(output, `${JSON.stringify({ date, commit, runUrl, results, evidenceDrafts }, null, 2)}\n`);

  const summary = [
    "## Liveprov av kopplade block",
    "",
    "| Block | Läge | Kontroll | Utfall | Svar |",
    "|---|---|---|---|---|",
    ...results.flatMap(({ dossierId, checks }) =>
      checks.map((c) => `| ${dossierId} | ${c.mode} | ${c.name} | ${c.ok ? "ok" : "**FEL**"} | ${c.detail} |`),
    ),
    "",
    "| Block | Bevisade nivåer |",
    "|---|---|",
    ...evidenceDrafts.map((d) => `| ${d.id} | ${d.levels.join(", ") || "inga"} |`),
    "",
    "Förslag på bevisposter ligger i artefakten `provider-live-result`. De checkas in för hand efter granskning.",
  ].join("\n");
  console.log(summary);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary}\n`);

  const failed = results.flatMap(({ dossierId, checks }) =>
    checks.filter((c) => !c.ok).map((c) => `${dossierId} [${c.mode}] ${c.name}`),
  );
  if (failed.length > 0) {
    console.error(`::error::Liveprovet hade ${failed.length} röda kontroller: ${failed.join("; ")}`);
    process.exitCode = 1;
  }
}

// ---------- kontolöst prov: körning ----------

/** Ett anrop mot blocket utan att följa omdirigeringar; sidor hämtas som en webbläsare. */
async function probeHttp(baseUrl, { path, method = "GET", body, page = false }) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    redirect: "manual",
    headers: {
      "user-agent": BROWSER_UA,
      origin: baseUrl,
      ...(page ? { accept: "text/html", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text, location: res.headers.get("location") };
}

/** Texten i sidans egna Next-skript, hämtade från samma lokala server. */
async function pageScripts(baseUrl, html) {
  const texts = [];
  for (const path of pageScriptPaths(html).slice(0, 120)) {
    const res = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(30_000) });
    if (res.ok) texts.push(await res.text());
  }
  return texts.join("\n");
}

/**
 * Commiten som ett utkast gäller. I en PR-körning är `GITHUB_SHA` GitHubs
 * tillfälliga merge-commit, som inte finns på någon gren; då gäller PR:ens
 * head ur händelsefilen.
 */
export function draftCommit(env, readEvent = (path) => JSON.parse(readFileSync(path, "utf8"))) {
  if (env.GITHUB_EVENT_NAME === "pull_request" && env.GITHUB_EVENT_PATH) {
    try {
      const sha = readEvent(env.GITHUB_EVENT_PATH)?.pull_request?.head?.sha;
      if (typeof sha === "string" && /^[0-9a-f]{40}$/u.test(sha)) return sha;
    } catch {
      // Utan läsbar händelsefil gäller commiten som kördes.
    }
  }
  return env.GITHUB_SHA || spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).stdout.trim();
}

/** Falska värden som bara servern ser; de får aldrig synas i ett svar. */
function serverOnlyFakeValues(dossierId) {
  return Object.entries(KEYLESS_CONFIG_ENV[dossierId] ?? {})
    .filter(([name]) => !name.startsWith("NEXT_PUBLIC_"))
    .map(([, value]) => value);
}

/**
 * Om blockets post i `KEYLESS_PROBES` har en konfigurationskontroll som
 * provet faktiskt kör: routens `config` kräver en `request`, annars sidans.
 */
export function hasConfigCheck(spec) {
  return Boolean((spec?.request && spec?.config) || spec?.page?.config);
}

/**
 * Kontrollerna för ett läge av det kontolösa provet, ur svaren som läget
 * hämtade (`seen.request`, `seen.page`). Ren funktion. I felnyckelläget får
 * blockets egna kontroller och «värdet lästes» `kind: "config"`; bara de kan
 * ge nivån `config` (`provenLevels`).
 */
export function keylessChecks({ spec, mode, seen, demoResponses = {}, baseUrl, secrets = [] }) {
  const key = mode === "demo" ? "demo" : "config";
  const kind = mode === "wrong-key" ? "config" : undefined;
  const out = [];
  const add = (name, ok, detail = "", checkKind = undefined) =>
    out.push({ mode, name, ok: Boolean(ok), detail, ...(checkKind ? { kind: checkKind } : {}) });
  const readCheck = (config, target) => {
    if (mode !== "wrong-key" || !config) return;
    const demo = demoResponses[target];
    add(`${config.name}: demolägets svar underkänns av samma kontroll (värdet lästes)`, configDistinctFromDemo(config, demo), demo ? `demoläget: HTTP ${demo.status}` : "inget svar från demoläget", "config");
  };
  if (seen.request && spec.request && spec[key]) {
    add(spec[key].name, spec[key].ok(seen.request), `HTTP ${seen.request.status}`, kind);
    readCheck(spec.config, "request");
  }
  if (seen.page) {
    add(`${ACCEPTANCE_PAGE_PATH} svarar utan 5xx och stannar på sajten`, pageStaysOnSite(seen.page, baseUrl), `HTTP ${seen.page.status}`);
    if (spec.page?.[key]) {
      const detail = spec.page.scripts ? `HTTP ${seen.page.status}, ${pageScriptPaths(seen.page.text).length} skript lästa` : `HTTP ${seen.page.status}`;
      add(spec.page[key].name, spec.page[key].ok(seen.page), detail, kind);
      readCheck(spec.page.config, "page");
    }
  }
  if (mode === "wrong-key") {
    add("inget svar visar de falska nycklarna", Object.values(seen).every((r) => secrets.every((value) => !r.text.includes(value))));
  }
  return out;
}

/**
 * Ett läge av det kontolösa provet mot den byggda sajten. Returnerar svaren
 * (`request`, `page`) så att konfigurationsläget kan visa att samma kontroll
 * underkänner demolägets svar, alltså att värdet lästes.
 */
async function keylessMode({ dossierId, mode, projectRoot, serverEnv, root, check, demoResponses = {} }) {
  const spec = KEYLESS_PROBES[dossierId];
  const key = mode === "demo" ? "demo" : "config";
  const seen = {};
  let server = null;
  try {
    server = await startServer({ projectRoot, env: serverEnv, port: 3420, logPath: join(root, `${dossierId}-keyless-${mode}.log`) });
    if (spec.request && spec[key]) seen.request = await probeHttp(server.baseUrl, spec.request);
    const page = await probeHttp(server.baseUrl, { path: ACCEPTANCE_PAGE_PATH, page: true });
    if (spec.page?.scripts) page.scripts = await pageScripts(server.baseUrl, page.text);
    seen.page = page;
    const secrets = mode === "wrong-key" ? serverOnlyFakeValues(dossierId) : [];
    for (const c of keylessChecks({ spec, mode, seen, demoResponses, baseUrl: server.baseUrl, secrets })) {
      check(c.mode, c.name, c.ok, c.detail, c.kind);
    }
  } catch (error) {
    check(mode, "provet kördes klart", false, error instanceof Error ? error.message : "fel");
  } finally {
    await server?.stop();
  }
  return seen;
}

/**
 * Kontolöst prov av ett byggt block (matrisens projektmapp). Mjuka block har
 * inget att prova. Resultat och utkast till bevispost skrivs till
 * `PROVIDER_LIVE_RESULT`; ingen hemlighet läses, och nätanrop går bara med
 * påhittade värden.
 */
async function keyless(dossierId, projectRootArg, env) {
  const manifestPath = join(REPO_ROOT, "data", "dossiers", "hard", String(dossierId ?? ""), "manifest.json");
  if (!dossierId || !projectRootArg) throw new Error("Användning: provider-live.mjs keyless <block> <projektmapp>");
  if (!existsSync(manifestPath)) {
    console.log(`${dossierId}: inget hårt block, inget kontolöst prov`);
    return;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const projectRoot = resolve(projectRootArg);
  const root = workRoot(env);
  mkdirSync(root, { recursive: true });
  const { checks, check } = recorder(dossierId);
  const cleanEnv = { ...keylessCleanEnv(env), NEXT_TELEMETRY_DISABLED: "1" };
  try {
    if (!KEYLESS_PROBES[dossierId]) throw new Error("blocket saknar kontolöst prov i KEYLESS_PROBES");
    const fake = KEYLESS_CONFIG_ENV[dossierId];
    if (manifestHasEnvVars(manifest) !== Boolean(fake)) {
      throw new Error("KEYLESS_CONFIG_ENV stämmer inte med manifestets envVars");
    }
    if (fake && !hasConfigCheck(KEYLESS_PROBES[dossierId])) {
      throw new Error("blocket har värden men ingen konfigurationskontroll som körs i KEYLESS_PROBES");
    }
    check("build", "projektet byggdes med next build", existsSync(join(projectRoot, ".next", "BUILD_ID")));
    const demoResponses = await keylessMode({ dossierId, mode: "demo", projectRoot, serverEnv: cleanEnv, root, check });
    if (fake) {
      const configEnv = { ...cleanEnv, ...fake };
      let built = true;
      if (Object.keys(fake).some((name) => name.startsWith("NEXT_PUBLIC_"))) {
        // Publika värden bakas in i bygget, så provet bygger om med dem.
        try {
          runNpm(["--prefix", projectRoot, "run", "build"], { cwd: REPO_ROOT, env: configEnv, label: `bygga om ${dossierId} med falska publika värden` });
        } catch {
          built = false;
        }
        check("wrong-key", "projektet byggdes om med de falska publika värdena", built);
      }
      if (built) await keylessMode({ dossierId, mode: "wrong-key", projectRoot, serverEnv: configEnv, root, check, demoResponses });
    }
  } catch (error) {
    check("setup", "provet kunde startas", false, error instanceof Error ? error.message : "fel");
  }

  const date = new Date().toISOString().slice(0, 10);
  const commit = draftCommit(env);
  const runUrl = env.GITHUB_RUN_ID
    ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : "lokal körning";
  const evidenceDraft = {
    id: dossierId,
    date,
    commit,
    contentHash: computeDossierContentHashFromDir(dirname(manifestPath), manifest),
    levels: provenLevels(checks),
    runUrl,
    notes: `Kontolöst prov i dossier-acceptance med påhittade värden, ingen hemlighet. ${checks
      .map((c) => `${c.ok ? "ok" : "FEL"} ${c.mode}: ${c.name}`)
      .join("; ")}`,
  };
  const output = env.PROVIDER_LIVE_RESULT || join(root, `${dossierId}.keyless.json`);
  writeFileSync(output, `${JSON.stringify({ dossierId, mode: "keyless", checks, evidenceDraft }, null, 2)}\n`);

  const summary = [
    `## Kontolöst prov: ${dossierId}`,
    "",
    "| Läge | Kontroll | Utfall | Svar |",
    "|---|---|---|---|",
    ...checks.map((c) => `| ${c.mode} | ${c.name} | ${c.ok ? "ok" : "**FEL**"} | ${c.detail} |`),
    "",
    `Bevisade nivåer: ${evidenceDraft.levels.join(", ") || "inga"}. Utkastet till bevispost ligger i artefakten.`,
  ].join("\n");
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary}\n`);

  const failed = checks.filter((c) => !c.ok);
  const blocking = blockingFailures(checks, manifest.verificationStatus);
  for (const c of failed.filter((item) => !blocking.includes(item))) {
    console.log(`::warning title=${dossierId} är obekräftat::${c.mode}: ${c.name} gick inte igenom; blocket förblir unverified`);
  }
  if (blocking.length > 0) {
    console.error(`::error::${dossierId}: ${blocking.map((c) => `[${c.mode}] ${c.name}`).join("; ")}`);
    process.exitCode = 1;
  }
}

async function main(argv, env) {
  const [command, dossierId, projectRoot] = argv;
  if (command === "prepare") return prepare(env);
  if (command === "probe") return probe(dossierId, env);
  if (command === "report") return report(env);
  if (command === "keyless") return keyless(dossierId, projectRoot, env);
  throw new Error("Användning: provider-live.mjs prepare | probe <block> | report | keyless <block> <projektmapp>");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), process.env).catch((error) => {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
