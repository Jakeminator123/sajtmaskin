import { getAllDossiers, resolveDossierProvider } from "@/lib/gen/dossiers/registry";
import type { DossierEntry } from "@/lib/gen/dossiers/types";

export type IntegrationRuntime = "browser" | "server" | "edge" | "deploy";

export type IntegrationCategory =
  "analytics" | "payments" | "auth" | "data" | "cms" | "email" | "storage" | "other";

export type IntegrationDefinition = {
  key: string;
  name: string;
  category: IntegrationCategory;
  envVars: string[];
  setupGuide: string;
  runtime: IntegrationRuntime;
  optional: boolean;
  provider?: string;
};

const integrationRegistryBase: IntegrationDefinition[] = [
  {
    key: "supabase",
    name: "Supabase",
    category: "data",
    envVars: ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"],
    setupGuide:
      "Skapa ett projekt på supabase.com. Kopiera Project URL och anon/public key från Settings > API.",
    runtime: "server",
    optional: false,
    provider: "supabase",
  },
  {
    key: "stripe",
    name: "Stripe",
    category: "payments",
    envVars: ["STRIPE_SECRET_KEY", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"],
    setupGuide:
      "Logga in på dashboard.stripe.com. Kopiera nycklar från Developers > API keys. Använd test-nycklar under utveckling.",
    runtime: "server",
    optional: false,
    provider: "stripe",
  },
  {
    key: "clerk",
    name: "Clerk",
    category: "auth",
    envVars: ["CLERK_SECRET_KEY", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY"],
    setupGuide:
      "Skapa en applikation på clerk.com. Kopiera Secret key och Publishable key från API Keys.",
    runtime: "server",
    optional: false,
    provider: "clerk",
  },
  {
    key: "next-auth",
    name: "NextAuth / Auth.js",
    category: "auth",
    envVars: ["AUTH_SECRET", "NEXTAUTH_URL"],
    setupGuide:
      "Generera AUTH_SECRET med: npx auth secret. Sätt NEXTAUTH_URL till din site-URL (t.ex. http://localhost:3000).",
    runtime: "server",
    optional: false,
    provider: "next-auth",
  },
  {
    key: "auth0",
    name: "Auth0",
    category: "auth",
    envVars: [
      "AUTH0_SECRET",
      "AUTH0_BASE_URL",
      "AUTH0_ISSUER_BASE_URL",
      "AUTH0_CLIENT_ID",
      "AUTH0_CLIENT_SECRET",
    ],
    setupGuide: "Skapa en Regular Web Application i Auth0 och konfigurera URL:er och nycklar.",
    runtime: "server",
    optional: false,
    provider: "auth0",
  },
  {
    key: "google",
    name: "Google APIs",
    category: "other",
    envVars: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    setupGuide: "Skapa OAuth-klient i Google Cloud Console > APIs & Services > Credentials.",
    runtime: "server",
    optional: false,
    provider: "google",
  },
  {
    key: "google-analytics",
    name: "Google Analytics 4",
    category: "analytics",
    envVars: ["NEXT_PUBLIC_GA_ID"],
    setupGuide:
      "Skapa en GA4 property i Google Analytics och sätt measurement ID som NEXT_PUBLIC_GA_ID.",
    runtime: "browser",
    optional: false,
    provider: "google-analytics",
  },
  {
    key: "gtm",
    name: "Google Tag Manager",
    category: "analytics",
    envVars: ["NEXT_PUBLIC_GTM_ID"],
    setupGuide: "Skapa en GTM-container och sätt container-ID som NEXT_PUBLIC_GTM_ID.",
    runtime: "browser",
    optional: false,
    provider: "gtm",
  },
  {
    key: "vercel-analytics",
    name: "Besöksstatistik",
    category: "analytics",
    envVars: [],
    setupGuide:
      "Aktivera besöksstatistik i hosting-projektet och behåll Analytics-komponenten i layouten.",
    runtime: "browser",
    optional: true,
    provider: "vercel-analytics",
  },
  {
    key: "plausible",
    name: "Plausible",
    category: "analytics",
    envVars: ["NEXT_PUBLIC_PLAUSIBLE_DOMAIN"],
    setupGuide: "Skapa sajt i Plausible och sätt domänen som NEXT_PUBLIC_PLAUSIBLE_DOMAIN.",
    runtime: "browser",
    optional: false,
    provider: "plausible",
  },
  {
    key: "posthog",
    name: "PostHog",
    category: "analytics",
    envVars: ["NEXT_PUBLIC_POSTHOG_KEY", "NEXT_PUBLIC_POSTHOG_HOST"],
    setupGuide:
      "Skapa project i PostHog och sätt API key + host i NEXT_PUBLIC_POSTHOG_KEY och NEXT_PUBLIC_POSTHOG_HOST.",
    runtime: "browser",
    optional: false,
    provider: "posthog",
  },
  {
    key: "vercel-kv",
    name: "Vercel KV",
    category: "data",
    envVars: ["KV_REST_API_URL", "KV_REST_API_TOKEN"],
    setupGuide:
      "Lägg till KV Store i ditt Vercel-projekt via Storage-fliken. Variabler skapas automatiskt.",
    runtime: "edge",
    optional: false,
    provider: "vercel-kv",
  },
  {
    key: "mongodb",
    name: "MongoDB",
    category: "data",
    envVars: ["MONGODB_URI"],
    setupGuide:
      "Skapa ett MongoDB Atlas-kluster (eller annan host). Kopiera anslutningssträngen och sätt MONGODB_URI i Vercel. Använd nätverksåtkomst (IP allowlist eller VPC) enligt leverantörens rekommendation.",
    runtime: "server",
    optional: false,
    provider: "mongodb",
  },
  {
    key: "sanity",
    name: "Sanity",
    category: "cms",
    envVars: ["NEXT_PUBLIC_SANITY_PROJECT_ID", "NEXT_PUBLIC_SANITY_DATASET", "SANITY_API_TOKEN"],
    setupGuide:
      "Skapa projekt på sanity.io. Under Project settings: kopiera Project ID och dataset (t.ex. production). Skapa token med läsbehörighet under API > Tokens och sätt SANITY_API_TOKEN för server/preview.",
    runtime: "server",
    optional: false,
    provider: "sanity",
  },
  {
    key: "contentful",
    name: "Contentful",
    category: "cms",
    envVars: ["CONTENTFUL_SPACE_ID", "CONTENTFUL_ACCESS_TOKEN"],
    setupGuide:
      "Skapa space i Contentful. Under Settings > API keys: skapa Content Delivery API-nyckel. Sätt CONTENTFUL_SPACE_ID och CONTENTFUL_ACCESS_TOKEN (lösenordet för CDA-nyckeln).",
    runtime: "server",
    optional: false,
    provider: "contentful",
  },
  {
    key: "storyblok",
    name: "Storyblok",
    category: "cms",
    envVars: ["NEXT_PUBLIC_STORYBLOK_ACCESS_TOKEN"],
    setupGuide:
      "Skapa space i Storyblok. Under Settings > Access: kopiera Preview eller Public token till NEXT_PUBLIC_STORYBLOK_ACCESS_TOKEN (använd public token för publicerat innehåll i frontend).",
    runtime: "browser",
    optional: false,
    provider: "storyblok",
  },
  {
    key: "resend",
    name: "Resend",
    category: "email",
    envVars: ["RESEND_API_KEY"],
    setupGuide:
      "Skapa konto på resend.com. Skapa en API-nyckel under API Keys. Verifiera din domän för produktion.",
    runtime: "server",
    optional: false,
    provider: "resend",
  },
  {
    key: "openai",
    name: "OpenAI",
    category: "other",
    envVars: ["OPENAI_API_KEY"],
    setupGuide: "Hämta din API-nyckel från platform.openai.com/api-keys.",
    runtime: "server",
    optional: false,
    provider: "openai",
  },
  {
    key: "algolia",
    name: "Algolia",
    category: "other",
    envVars: ["NEXT_PUBLIC_ALGOLIA_APPLICATION_ID", "NEXT_PUBLIC_ALGOLIA_SEARCH_API_KEY"],
    setupGuide:
      "Skapa applikation i Algolia Dashboard. Under API Keys: kopiera Application ID och Search-Only API Key till NEXT_PUBLIC_ALGOLIA_APPLICATION_ID respektive NEXT_PUBLIC_ALGOLIA_SEARCH_API_KEY. Admin API Key (indexering) hålls server-side och ska inte exponeras som NEXT_PUBLIC.",
    runtime: "browser",
    optional: false,
    provider: "algolia",
  },
  {
    key: "meilisearch",
    name: "Meilisearch",
    category: "other",
    envVars: ["NEXT_PUBLIC_MEILISEARCH_HOST", "NEXT_PUBLIC_MEILISEARCH_SEARCH_API_KEY"],
    setupGuide:
      "Kör Meilisearch (cloud eller egen instans). Kopiera API-URL och en **search-only** API-nyckel till NEXT_PUBLIC_MEILISEARCH_HOST respektive NEXT_PUBLIC_MEILISEARCH_SEARCH_API_KEY. Master-nyckel ska inte ligga i NEXT_PUBLIC.",
    runtime: "browser",
    optional: false,
    provider: "meilisearch",
  },
  {
    key: "typesense",
    name: "Typesense",
    category: "other",
    envVars: ["NEXT_PUBLIC_TYPESENSE_HOST", "NEXT_PUBLIC_TYPESENSE_SEARCH_ONLY_API_KEY"],
    setupGuide:
      "Skapa kluster i Typesense Cloud (eller kör egen server). Använd **search-only**-nyckel i klienten: sätt NEXT_PUBLIC_TYPESENSE_HOST (t.ex. https://xxx.a1.typesense.net) och NEXT_PUBLIC_TYPESENSE_SEARCH_ONLY_API_KEY. Admin-nyckel för indexering hålls server-side (TYPESENSE_API_KEY) och ska inte ligga i NEXT_PUBLIC.",
    runtime: "browser",
    optional: false,
    provider: "typesense",
  },
  {
    key: "elasticsearch",
    name: "Elasticsearch",
    category: "other",
    envVars: ["NEXT_PUBLIC_ELASTICSEARCH_NODE_URL", "NEXT_PUBLIC_ELASTICSEARCH_SEARCH_API_KEY"],
    setupGuide:
      "Använd Elastic Cloud eller egen Elasticsearch/OpenSearch-nod. För klient-sök: sätt NEXT_PUBLIC_ELASTICSEARCH_NODE_URL (t.ex. https://my-deployment.es.region.cloud.es.io) och en **begränsad** API-nyckel med endast läs/sök till NEXT_PUBLIC_ELASTICSEARCH_SEARCH_API_KEY. Full admin-nyckel och indexering hör hemma server-side (ELASTICSEARCH_API_KEY / ELASTICSEARCH_NODE_URL) och ska inte exponeras som NEXT_PUBLIC.",
    runtime: "browser",
    optional: false,
    provider: "elasticsearch",
  },
  {
    key: "sentry",
    name: "Sentry",
    category: "other",
    envVars: ["SENTRY_DSN"],
    setupGuide:
      "Skapa projekt på sentry.io (Next.js). Kopiera DSN under Settings > Projects > [projekt] > Client Keys och sätt SENTRY_DSN i Vercel.",
    runtime: "server",
    optional: false,
    provider: "sentry",
  },
  {
    key: "upstash",
    name: "Upstash",
    category: "data",
    envVars: ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
    setupGuide: "Skapa en Redis-databas på console.upstash.com. Kopiera REST URL och REST Token.",
    runtime: "edge",
    optional: false,
    provider: "upstash",
  },
  {
    key: "prisma",
    name: "Prisma",
    category: "data",
    envVars: ["DATABASE_URL"],
    setupGuide:
      "Välj en databasleverantör, sätt DATABASE_URL och initiera samt generera sedan Prisma-klienten för databasen.",
    runtime: "server",
    optional: false,
    provider: "prisma",
  },
  {
    key: "vercel-blob",
    name: "Vercel Blob",
    category: "storage",
    envVars: ["BLOB_READ_WRITE_TOKEN"],
    setupGuide:
      "Lägg till Blob Store i ditt Vercel-projekt via Storage-fliken. Token skapas automatiskt.",
    runtime: "deploy",
    optional: false,
    provider: "vercel-blob",
  },
];

function manifestSetupGuide(
  definition: IntegrationDefinition,
  envVars: ReadonlyArray<{
    key: string;
    purpose: string;
    setupUrl?: string;
  }>,
): string {
  const guide = envVars
    .map((env) => `${env.key}: ${env.purpose}${env.setupUrl ? ` (${env.setupUrl})` : ""}`)
    .join(" ");
  return guide || definition.setupGuide;
}

/**
 * Memo keyed on the dossier list's identity. `getAllDossiers()` returns the
 * SAME array reference while its mtime signature holds, so a changed
 * reference is exactly the signal that a manifest was edited. Without this,
 * reading `.envVars` inside a loop over the registry would re-stat every
 * dossier manifest once per definition.
 */
let _projectionCache: {
  dossiers: readonly DossierEntry[];
  byProvider: Map<string, DossierEntry | null>;
} | null = null;

/** The dossier that uniquely owns `provider`, or null when none/ambiguous. */
function uniqueDossierForProvider(provider: string): DossierEntry | null {
  const dossiers = getAllDossiers();
  if (_projectionCache?.dossiers !== dossiers) {
    _projectionCache = { dossiers, byProvider: new Map() };
  }
  const cached = _projectionCache.byProvider.get(provider);
  if (cached !== undefined) return cached;
  const resolution = resolveDossierProvider(provider, dossiers);
  const owner = resolution.status === "unique" ? resolution.dossiers[0] : null;
  _projectionCache.byProvider.set(provider, owner);
  return owner;
}

/**
 * Provider metadata projected from an exact dossier when manifest ownership
 * is unique. Dossierless and ambiguous providers keep their generic registry
 * contract until an exact capability/dossier is selected.
 *
 * The projection is LAZY on purpose: computing it at module scope froze the
 * registry at import time, so the dossier registry's mtime cache never
 * reached it — a manifest edited in backoffice or during dev hot reload kept
 * serving the stale env keys until the process restarted.
 */
export const integrationRegistry: IntegrationDefinition[] = integrationRegistryBase.map(
  (definition) => {
    const provider = definition.provider ?? definition.key;
    return {
      ...definition,
      get envVars(): string[] {
        const dossier = uniqueDossierForProvider(provider);
        if (!dossier) return definition.envVars;
        return (dossier.envVars ?? []).map((env) => env.key);
      },
      get setupGuide(): string {
        const dossier = uniqueDossierForProvider(provider);
        if (!dossier) return definition.setupGuide;
        return manifestSetupGuide(definition, dossier.envVars ?? []);
      },
    };
  },
);

/** Lookup by `IntegrationDefinition.key` (matches manifest `key` and detection `key`). */
export const integrationRegistryByKey = new Map(
  integrationRegistry.map((d) => [d.key, d] as const),
);
