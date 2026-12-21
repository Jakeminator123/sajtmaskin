import envPolicy from "../config/env-policy.json";

/**
 * Miljövariabler som standardsviten (`vitest.config.ts`) tömmer innan varje
 * testfil laddas.
 *
 * Skälet: skalet en utvecklare eller agent kör i har ofta produktens nycklar
 * och flaggor laddade (`vercel env run`, en exporterad `.env.local`). Då når
 * testerna en riktig Redis i stället för minnesvägen, får en annan modell än
 * katalogens förval och hoppar över eller godkänner kontroller som borde ha
 * körts. CI kör utan dem, så samma test kunde vara grönt där och rött lokalt,
 * eller tvärtom.
 *
 * Listan är det koden läser: varje nyckel `config/env-policy.json` styr (den
 * håller `serverSchema` i `src/lib/env.ts` under uppsikt via
 * `env-policy-parity.test.ts`), plus det som läses direkt ur `process.env`
 * utanför policyn. `hermetic-env.test.ts` kräver att schemat och
 * databasnamnen alltid finns med.
 *
 * Ett test som behöver en variabel sätter den själv (`vi.stubEnv` eller
 * `process.env.X = ...`); setupfilen körs före testfilen, aldrig mellan tester.
 */

/** Läses direkt ur `process.env` men saknas i `config/env-policy.json`. */
export const ENV_READ_OUTSIDE_POLICY = [
  // `src/lib/db/env.ts` (`DB_ENV_VARS`): databasens reservnamn.
  "STORAGE_POSTGRES_URL",
  "STORAGE_POSTGRES_URL_NON_POOLING",
  "DATABASE_URL",
  // I `serverSchema` men inte i policyn.
  "SAJTMASKIN_ASSIST_MAX_OUTPUT_TOKENS",
  "NEXT_PUBLIC_SAJTMASKIN_BUILDER_INSPECTOR",
  // Klient- och byggläsningar.
  "NEXT_PUBLIC_AUTOFIX_MAX_PER_CHAT",
  "NEXT_PUBLIC_AUTOFIX_MAX_PER_REASON",
  "NEXT_PUBLIC_PREVIEW_HIBERNATE_DELAY_MS",
  "NEXT_PUBLIC_VERCEL_ENV",
  "EMBEDDINGS_BLOB_PREFIX",
  "SAJTMASKIN_DEV_LOG_STDOUT",
  "SAJTMASKIN_PREVIEW_BASE_PATH",
] as const;

/**
 * Behålls: Node och Vitest behöver `NODE_ENV`. Testernas egna opt-in
 * (`SAJTMASKIN_TEST_CHROMIUM_PATH`, `SAJTMASKIN_LIVE_TESTS`) och CI:s egna
 * variabler finns inte i policyn och rörs därför aldrig.
 */
const KEPT_KEYS = new Set(["NODE_ENV"]);

type EnvPolicy = {
  rules: Array<{ key: string }>;
  extraKnownKeys: string[];
  runtimeOnlyKeys: string[];
  knownEmptyOk: string[];
};

function policyKeys(policy: EnvPolicy): string[] {
  return [
    ...policy.rules.map((rule) => rule.key),
    ...policy.extraKnownKeys,
    ...policy.runtimeOnlyKeys,
    ...policy.knownEmptyOk,
  ];
}

export const HERMETIC_ENV_KEYS: readonly string[] = [
  ...new Set([...policyKeys(envPolicy as EnvPolicy), ...ENV_READ_OUTSIDE_POLICY]),
]
  .filter((key) => !KEPT_KEYS.has(key))
  .sort();

/** Tar bort varje nyckel i {@link HERMETIC_ENV_KEYS} ur `env`. */
export function clearHermeticEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const key of HERMETIC_ENV_KEYS) {
    delete env[key];
  }
}
