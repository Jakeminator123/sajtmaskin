#!/usr/bin/env node
/**
 * Databashälsa — read-only diagnostics för backofficen.
 *
 * Producerar en JSON-rapport till stdout med:
 *   - target            (host/port/db, redacted för säkerhet)
 *   - connection        (latency_ms + ok)
 *   - tables[]          (för varje förväntad tabell):
 *       name, exists, row_count_estimate, row_count_exact,
 *       has_pk, indexes[], missing_indexes[], missing_columns[], latency_ms
 *   - connections       (pg_stat_activity: total (hela instansen) + this_database,
 *                        usable_connections, headroom — serversidans utrymme
 *                        inför A3-poolbeslutet; best-effort, fäller aldrig `ok`)
 *   - missing_indexes[] (förväntade men ej skapade — viktigt!)
 *   - missing_columns[] (smal lista runtimekritiska additiva kolumner)
 *   - extra_indexes[]   (finns i DB men inte deklarerade i schema.ts)
 *   - summary           (counts + samlad latens)
 *
 * Används av backoffice/pages/database_health.py via subprocess.
 *
 * Säkerhet: ENBART SELECT/EXPLAIN. Ingen mutation. Säker att köra mot prod.
 *
 * Användning:
 *   node scripts/db/db-health-check.mjs [--snapshot]
 *
 * --snapshot lägger till en rad i data/observability/db-health-snapshots.ndjson
 * (för historik/grafer i backofficen).
 */
import { Pool } from "pg";
import { config } from "dotenv";
import { mkdir, appendFile } from "fs/promises";
import { dirname, join } from "path";
import { normalizeEnvUrl, warnIfProdLikeReadTarget } from "./db-target-guard.mjs";
import { connectionStringForPg, resolveSslConfig } from "./db-ssl.mjs";
import { findMissingIndexes, parseIndexDefinition } from "./db-health-indexes.mjs";

config({ path: ".env.local" });

const SNAPSHOT_FLAG = process.argv.includes("--snapshot");
const SNAPSHOT_PATH = join(process.cwd(), "data/observability/db-health-snapshots.ndjson");

// Förväntade tabeller — synkad med src/lib/db/schema.ts. Om en tabell läggs
// till i schemat, lägg till den här också så hälsokollen ser den.
const EXPECTED_TABLES = [
  // Legacy v0 / projekt
  "projects",
  "chats",
  "versions",
  "version_error_logs",
  "deployments",
  // App-tabeller
  "app_projects",
  "prompt_handoffs",
  "prompt_logs",
  "project_data",
  "project_files",
  "images",
  "media_library",
  "video_generation_jobs",
  // Användare & integrations
  "users",
  "password_reset_tokens",
  "user_integrations",
  "transactions",
  "wizard_runs",
  "template_init_operations",
  "guest_usage",
  "company_profiles",
  "template_cache",
  "registry_cache",
  // Analytics
  "page_views",
  "user_audits",
  // Kostnadsfri
  "kostnadsfri_pages",
  "kostnadsfri_mail_events",
  "kostnadsfri_mail_feedback",
  "kostnadsfri_mailbox_checks",
  "kostnadsfri_campaign_entitlements",
  "kostnadsfri_funnel_events",
  "kostnadsfri_mail_suppressions",
  // Engine (own-engine codegen)
  "engine_chats",
  "engine_messages",
  "engine_versions",
  "engine_generation_logs",
  "engine_version_error_logs",
  "engine_version_jobs",
  "generation_telemetry",
  "version_comments",
  "version_approvals",
  // OpenClaw debug-mode bug-hunt findings (OC_DEBUG)
  "oc_debug_findings",
  "live_review_grants",
  "live_review_runs",
  // Sajtagentens beständiga historik i buildern (plan 2026-10-22)
  "agent_messages",
  "product_postcheck_runs",
  // Tokenförbrukning per LLM-anrop
  "llm_usage",
  // Usage-baserad generationskostnad + operatörsinställningar
  "generation_billing_settings",
  "generation_billings",
  // Operatörsstyrt domänpåslag + fasta creditpriser (singleton)
  "pricing_settings",
  // Domains
  "domain_orders",
  // D1: abonnemang per publicerad sajt och per Stripe-läge (schema only)
  "billing_customers",
  "site_subscriptions",
  "subscription_credit_grants",
  "billing_jobs",
];

// Förväntade index — synkad med src/lib/db/schema.ts + scripts/db/db-init.mjs
// + scripts/db/add-performance-indexes.mjs. Varje index har namn + kolumner;
// `db-health-check` rapporterar "missing" först när NEITHER namnet existerar
// NOR ett annat index täcker exakt samma kolumner (covering-aware).
const EXPECTED_INDEXES_WITH_COLUMNS = {
  // add-kostnadsfri-mail-events.sql. Utan dessa blev en DB som saknar båda
  // indexen false-green (missing=[]) och en korrekt migrerad DB rapporterade
  // dem som extra (Codex P2).
  kostnadsfri_mail_events: [
    { name: "idx_kostnadsfri_mail_events_slug_created", columns: ["slug", "created_at"] },
    { name: "idx_kostnadsfri_mail_events_flow_id", columns: ["flow_id"] },
  ],
  // add-kostnadsfri-funnel-events.sql: trattloggens fönsterläsning och mejl-id.
  kostnadsfri_funnel_events: [
    { name: "idx_kostnadsfri_funnel_events_created", columns: ["created_at"] },
    { name: "idx_kostnadsfri_funnel_events_message_created", columns: ["message_id", "created_at"] },
  ],
  engine_messages: [
    { name: "idx_engine_messages_chat_created", columns: ["chat_id", "created_at"] },
  ],
  engine_versions: [
    { name: "engine_versions_chat_version_unique", columns: ["chat_id", "version_number"] },
    { name: "idx_engine_versions_chat_created", columns: ["chat_id", "created_at"] },
  ],
  engine_generation_logs: [
    { name: "idx_engine_generation_logs_chat_created", columns: ["chat_id", "created_at"] },
  ],
  generation_telemetry: [
    { name: "idx_gen_telemetry_chat", columns: ["chat_id"] },
    { name: "idx_gen_telemetry_version", columns: ["version_id"] },
    { name: "idx_gen_telemetry_created", columns: ["created_at"] },
  ],
  llm_usage: [
    { name: "idx_llm_usage_chat", columns: ["chat_id"] },
    { name: "idx_llm_usage_version", columns: ["version_id"] },
    { name: "idx_llm_usage_user_created", columns: ["user_id", "created_at"] },
    { name: "idx_llm_usage_created", columns: ["created_at"] },
  ],
  generation_billings: [
    { name: "generation_billings_version_unique", columns: ["version_id"] },
    {
      name: "generation_billings_campaign_slot_unique",
      columns: ["campaign_entitlement_id", "campaign_phase"],
      unique: true,
      partial: true,
    },
    { name: "idx_generation_billings_chat", columns: ["chat_id"] },
    { name: "idx_generation_billings_user_created", columns: ["user_id", "created_at"] },
    { name: "idx_generation_billings_created", columns: ["created_at"] },
  ],
  version_comments: [
    { name: "idx_version_comments_version", columns: ["version_id"] },
    { name: "idx_version_comments_chat", columns: ["chat_id"] },
  ],
  version_approvals: [
    { name: "idx_version_approvals_version", columns: ["version_id"] },
    { name: "idx_version_approvals_chat", columns: ["chat_id"] },
  ],
  chats: [{ name: "idx_chats_project", columns: ["project_id"] }],
  versions: [
    { name: "idx_versions_chat_id", columns: ["chat_id"] },
    // 2026-04-24: synkad med schema.ts (`idx_versions_chat_v0_version_unique`).
    // Tidigare hette det `versions_chat_version_idx` här men det finns inte
    // i någon runtime-källa.
    {
      name: "idx_versions_chat_v0_version_unique",
      columns: ["chat_id", "v0_version_id"],
    },
  ],
  version_error_logs: [
    { name: "idx_version_error_logs_chat_id", columns: ["chat_id"] },
    { name: "idx_version_error_logs_version_id", columns: ["version_id"] },
  ],
  engine_version_error_logs: [
    { name: "idx_engine_version_error_logs_chat_id", columns: ["chat_id"] },
    { name: "idx_engine_version_error_logs_version_id", columns: ["version_id"] },
  ],
  // OpenClaw debug-mode bug-hunt findings — synkad med
  // src/lib/db/migrations/add-oc-debug-findings.sql. Utan dessa rapporterar
  // db-health-check dem som `extra_indexes` på en ren migrerad DB (Codex P2).
  oc_debug_findings: [
    { name: "idx_oc_debug_findings_run_id", columns: ["run_id"] },
    { name: "idx_oc_debug_findings_version_id", columns: ["version_id"] },
    { name: "idx_oc_debug_findings_created_at", columns: ["created_at"] },
  ],
  live_review_runs: [
    { name: "live_review_runs_version_revision_unique", columns: ["version_id", "files_revision"] },
    { name: "idx_live_review_runs_chat_id", columns: ["chat_id"] },
    { name: "idx_live_review_runs_expires_at", columns: ["expires_at"] },
  ],
  product_postcheck_runs: [
    {
      name: "product_postcheck_runs_claim_unique",
      columns: [
        "version_id",
        "files_revision",
        "preview_session",
        "lifecycle_token",
        "mutation_revision",
      ],
      unique: true,
    },
    { name: "idx_product_postcheck_runs_chat_id", columns: ["chat_id"] },
    { name: "idx_product_postcheck_runs_expires_at", columns: ["expires_at"] },
  ],
  // Codex P3: declare the lease indexes so migrated DBs don't report them as
  // `extra_indexes`. Both are required by the acquire path: the partial unique
  // index enforces one active lease per version_id; the plain index speeds the
  // per-version lease/precheck lookups.
  //
  // Codex P2 (distinguish the unique partial lock): both indexes cover
  // version_id, so a column-only match would let the plain index "alias" the
  // partial UNIQUE one — hiding a broken migration where `acquireVersionLease`'s
  // `ON CONFLICT (version_id) WHERE status='running'` upsert would silently fail.
  // `unique`/`partial` force the cover candidate to share those properties.
  engine_version_jobs: [
    {
      name: "engine_version_jobs_active_uq",
      columns: ["version_id"],
      unique: true,
      partial: true,
    },
    { name: "idx_engine_version_jobs_version", columns: ["version_id"] },
  ],
  deployments: [
    { name: "idx_deployments_chat_id", columns: ["chat_id"] },
    { name: "idx_deployments_project", columns: ["project_id"] },
    { name: "idx_deployments_version", columns: ["version_id"] },
    { name: "idx_deployments_vercel_deployment_id", columns: ["vercel_deployment_id"] },
  ],
  app_projects: [
    { name: "idx_app_projects_user_id", columns: ["user_id"] },
    { name: "idx_app_projects_session_id", columns: ["session_id"] },
    {
      name: "app_projects_published_slug_unique",
      columns: ["published_slug"],
      unique: true,
      partial: true,
    },
    {
      name: "app_projects_custom_domain_unique",
      columns: ["custom_domain"],
      unique: true,
      partial: true,
    },
    {
      name: "app_projects_branded_domain_unique",
      columns: ["branded_domain"],
      unique: true,
      partial: true,
    },
  ],
  prompt_handoffs: [
    { name: "idx_prompt_handoffs_created_at", columns: ["created_at"] },
    { name: "idx_prompt_handoffs_consumed_at", columns: ["consumed_at"] },
    { name: "idx_prompt_handoffs_user", columns: ["user_id"] },
  ],
  prompt_logs: [
    { name: "idx_prompt_logs_created_at", columns: ["created_at"] },
    { name: "idx_prompt_logs_chat", columns: ["chat_id"] },
    { name: "idx_prompt_logs_user_created", columns: ["user_id", "created_at"] },
  ],
  project_files: [{ name: "idx_project_files_project", columns: ["project_id"] }],
  images: [{ name: "idx_images_project", columns: ["project_id"] }],
  video_generation_jobs: [
    { name: "video_generation_jobs_user_request_unique", columns: ["user_id", "request_id"], unique: true },
    { name: "idx_video_generation_jobs_owner_project", columns: ["user_id", "project_id", "created_at"] },
    { name: "idx_video_generation_jobs_active_user", columns: ["user_id"], partial: true },
    { name: "idx_video_generation_jobs_active_due", columns: ["next_check_at"], partial: true },
  ],
  media_library: [
    { name: "idx_media_library_user_id", columns: ["user_id"] },
    { name: "idx_media_library_project_id", columns: ["project_id"] },
    { name: "idx_media_library_user_created", columns: ["user_id", "created_at"] },
  ],
  users: [{ name: "users_email_idx", columns: ["email"] }],
  user_integrations: [
    {
      name: "user_integrations_owner_project_type_idx",
      columns: ["user_id", "project_id", "integration_type"],
    },
    { name: "idx_user_integrations_user_id", columns: ["user_id"] },
    { name: "idx_user_integrations_project_id", columns: ["project_id"] },
  ],
  transactions: [
    { name: "transactions_stripe_session_idx", columns: ["stripe_session_id"] },
    { name: "idx_transactions_user_id", columns: ["user_id"] },
    { name: "idx_transactions_user_created", columns: ["user_id", "created_at"] },
  ],
  wizard_runs: [
    { name: "idx_wizard_runs_user_id", columns: ["user_id"] },
    { name: "wizard_runs_user_active_idx", columns: ["user_id"] },
  ],
  guest_usage: [{ name: "guest_usage_session_idx", columns: ["session_id"] }],
  company_profiles: [{ name: "idx_company_profiles_project", columns: ["project_id"] }],
  template_cache: [
    { name: "template_cache_template_user_idx", columns: ["template_id", "user_id"] },
  ],
  registry_cache: [
    {
      name: "registry_cache_source_style_idx",
      columns: ["base_url", "style", "source"],
    },
  ],
  page_views: [
    { name: "idx_page_views_created_at", columns: ["created_at"] },
    { name: "idx_page_views_path", columns: ["path"] },
  ],
  user_audits: [
    { name: "idx_user_audits_user_id", columns: ["user_id"] },
    { name: "idx_user_audits_user_created", columns: ["user_id", "created_at"] },
  ],
  domain_orders: [
    { name: "idx_domain_orders_project", columns: ["project_id"] },
    { name: "idx_domain_orders_order", columns: ["order_id"] },
  ],
  // D1: de namngivna UNIQUE-constraintsen bär hela garantin (ett pågående
  // abonnemang per sajt och läge, en extern identitet per läge, en grant per
  // period), så de deklareras här och inte bara som "extra index".
  billing_customers: [
    { name: "billing_customers_user_mode_unique", columns: ["user_id", "billing_mode"] },
    {
      name: "billing_customers_stripe_customer_unique",
      columns: ["billing_mode", "stripe_customer_id"],
    },
    // Måltupeln för abonnemangets kundlänk: utan den kan ägare och läge inte
    // ärvas av en främmande nyckel.
    {
      name: "billing_customers_id_user_mode_unique",
      columns: ["id", "user_id", "billing_mode"],
    },
    { name: "idx_billing_customers_user", columns: ["user_id"] },
  ],
  site_subscriptions: [
    { name: "site_subscriptions_open_claim_unique", columns: ["open_claim_key"] },
    {
      name: "site_subscriptions_stripe_subscription_unique",
      columns: ["billing_mode", "stripe_subscription_id"],
    },
    {
      name: "site_subscriptions_checkout_session_unique",
      columns: ["billing_mode", "stripe_checkout_session_id"],
    },
    // Måltupler för grants och jobb: läge respektive ägare ärvs av barnen.
    { name: "site_subscriptions_id_mode_unique", columns: ["id", "billing_mode"] },
    { name: "site_subscriptions_id_user_unique", columns: ["id", "user_id"] },
    { name: "idx_site_subscriptions_user", columns: ["user_id", "created_at"] },
    { name: "idx_site_subscriptions_project", columns: ["project_id"] },
    {
      name: "idx_site_subscriptions_mode_lifecycle",
      columns: ["billing_mode", "lifecycle_state"],
    },
    { name: "idx_site_subscriptions_period_end", columns: ["current_period_end"] },
    { name: "idx_site_subscriptions_grace_until", columns: ["grace_until"] },
  ],
  subscription_credit_grants: [
    {
      name: "subscription_credit_grants_transaction_unique",
      columns: ["transaction_id"],
    },
    {
      name: "subscription_credit_grants_period_unique",
      columns: ["billing_mode", "subscription_id", "period_id"],
    },
    {
      name: "idx_subscription_credit_grants_subscription",
      columns: ["subscription_id", "created_at"],
    },
    { name: "idx_subscription_credit_grants_user", columns: ["user_id", "created_at"] },
  ],
  billing_jobs: [
    { name: "billing_jobs_open_unique", columns: ["open_job_key"] },
    { name: "idx_billing_jobs_runnable", columns: ["status", "run_after"] },
    { name: "idx_billing_jobs_subscription", columns: ["subscription_id"] },
  ],
};

// Runtimekritiska additiva kolumner som inte får försvinna bara för att
// tabellen och dess index fortfarande finns. Håll listan smal: full live
// dev↔prod-kolumnparitet ägs av check-schema-parity.mjs.
const EXPECTED_REQUIRED_COLUMNS = {
  video_generation_jobs: [
    "id", "user_id", "project_id", "request_id", "source_media_id", "source_url",
    "prompt", "model", "status", "credits", "provider_cost_ore", "billable_ore",
    "provider_task_id", "result_media_id", "error", "lease_id", "lease_until",
    "next_check_at", "poll_failures", "created_at",
  ],
  generation_billings: [
    "claim_keys",
    "free_generation_eligible",
    "usage_started_at",
    "campaign_entitlement_id",
    "campaign_phase",
    "campaign_free_applied",
  ],
};

const ENABLE_EXACT_COUNT = process.argv.includes("--exact-count");

function redactConnectionString(connStr) {
  try {
    const url = new URL(connStr);
    return `${url.protocol}//${url.username}:***@${url.host}${url.pathname}`;
  } catch {
    return "(invalid URL)";
  }
}

const connectionString = normalizeEnvUrl(
  process.env.POSTGRES_URL ||
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.STORAGE_POSTGRES_URL ||
    process.env.STORAGE_POSTGRES_URL_NON_POOLING ||
    process.env.DATABASE_URL,
);

if (!connectionString) {
  // BUG-FIX 2026-04-24 (review-agent): tidigare console.error gjorde att
  // backoffice (som läser stdout via subprocess.run) bara såg tomt svar
  // och tappade konfig-fail-grenens schema. Skicka JSON till stdout så
  // database_health.py kan rendera felet meningsfullt.
  console.log(JSON.stringify({ ok: false, error: "Missing database connection URL." }));
  process.exit(1);
}

const inspection = warnIfProdLikeReadTarget({ commandName: "db:health" });

// db-ssl.mjs äger tolkningen: `sslmode=disable` betyder ingen TLS (lokal
// Postgres), annars verifierat TLS om det inte uttryckligen slås av.
const pool = new Pool({
  connectionString: connectionStringForPg(connectionString),
  ssl: resolveSslConfig(connectionString),
  max: 2,
  connectionTimeoutMillis: 10_000,
});

async function timed(fn) {
  const t0 = Date.now();
  try {
    const result = await fn();
    return { result, latency_ms: Date.now() - t0, error: null };
  } catch (err) {
    return { result: null, latency_ms: Date.now() - t0, error: err.message };
  }
}

/**
 * Serversidans anslutningsutrymme — hälften av A3-mätningen.
 *
 * Den andra hälften (mättnad i appens egen `pg.Pool`) syns bara i appens loggar,
 * se `src/lib/db/pool-stats.ts`. Denna siffra svarar på den motsatta frågan:
 * finns det utrymme att alls höja `POSTGRES_POOL_MAX`, eller ligger vi nära
 * taket så att fler instanser × högre max skulle ge `EMAXCONNSESSION` i stället?
 *
 * Best-effort: fel här får aldrig fälla `out.ok` — det är en diagnostik, inte
 * ett hälsokrav.
 *
 * `state` är NULL för andra rollers sessioner om rollen saknar
 * `pg_read_all_stats`, så `state_hidden` redovisas separat i stället för att
 * tysta en partiell siffra som om den vore hel.
 */
async function getConnectionStats() {
  const probe = await timed(() =>
    pool.query(
      // `total` är AVSIKTLIGT hela instansen, inte bara vår databas:
      // `max_connections` är ett servertak, så andra databaser och
      // bakgrundsprocesser (NULL `datname`) äter av samma budget. Filtrerar man
      // bort dem blir `headroom` för generöst — och det är just den riktning som
      // gör skada, eftersom siffran används för att avgöra om
      // `POSTGRES_POOL_MAX` kan höjas.
      `SELECT
         count(*)::int                                                   AS total,
         count(*) FILTER (WHERE datname = current_database())::int        AS this_database,
         count(*) FILTER (WHERE state = 'active')::int                    AS active,
         count(*) FILTER (WHERE state = 'idle')::int                      AS idle,
         count(*) FILTER (WHERE state IS NULL)::int                       AS state_hidden,
         current_setting('max_connections')::int                          AS max_connections,
         current_setting('superuser_reserved_connections')::int           AS superuser_reserved
       FROM pg_stat_activity`,
    ),
  );
  if (probe.error) {
    return { ok: false, error: probe.error, latency_ms: probe.latency_ms };
  }
  const row = probe.result.rows[0] ?? {};
  const total = row.total ?? 0;
  const max = row.max_connections ?? 0;
  const reserved = row.superuser_reserved ?? 0;
  // Reserverade slots kan appen inte använda, så de räknas bort. Konservativt
  // med flit: bättre att rapportera för lite utrymme än för mycket.
  const usable = max > 0 ? Math.max(max - reserved, 0) : 0;
  return {
    ok: true,
    error: null,
    latency_ms: probe.latency_ms,
    total,
    this_database: row.this_database ?? 0,
    active: row.active ?? 0,
    idle: row.idle ?? 0,
    state_hidden: row.state_hidden ?? 0,
    max_connections: max,
    superuser_reserved: reserved,
    usable_connections: usable,
    headroom: usable > 0 ? usable - total : null,
    used_pct: usable > 0 ? Math.round((total / usable) * 1000) / 10 : null,
  };
}

async function getTableInfo(name) {
  const exists = await pool.query(
    `SELECT 1 FROM information_schema.tables WHERE table_name = $1 AND table_schema = 'public' LIMIT 1`,
    [name],
  );
  if (exists.rows.length === 0) {
    return { name, exists: false };
  }

  const columnRows = await pool.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_name = $1 AND table_schema = 'public'`,
    [name],
  );
  const columns = columnRows.rows.map((row) => row.column_name);
  const expectedColumns = EXPECTED_REQUIRED_COLUMNS[name] || [];
  const missingColumns = expectedColumns.filter((column) => !columns.includes(column));

  const idxRows = await pool.query(
    `SELECT indexname FROM pg_indexes WHERE tablename = $1 AND schemaname = 'public' ORDER BY indexname`,
    [name],
  );
  const indexes = idxRows.rows.map((r) => r.indexname);

  // Hämta faktiska kolumner per index via pg_get_indexdef. Robustare än
  // att joina pg_index/pg_attribute (slipper int2vector-quirks).
  const idxDefRows = await pool.query(
    `SELECT indexname, indexdef FROM pg_indexes
     WHERE tablename = $1 AND schemaname = 'public'`,
    [name],
  );
  const indexMeta = new Map();
  for (const r of idxDefRows.rows) {
    const meta = parseIndexDefinition(r.indexdef);
    if (meta) indexMeta.set(r.indexname, meta);
  }

  const pkRows = await pool.query(
    `SELECT 1 FROM information_schema.table_constraints
     WHERE table_name = $1 AND constraint_type = 'PRIMARY KEY' LIMIT 1`,
    [name],
  );
  const has_pk = pkRows.rows.length > 0;

  // Snabb estimate via pg_class.reltuples (ej låsande, snabb även på stora tabeller)
  const estRows = await pool.query(
    `SELECT reltuples::bigint AS estimate FROM pg_class WHERE relname = $1 AND relkind = 'r' LIMIT 1`,
    [name],
  );
  const row_count_estimate = Number(estRows.rows[0]?.estimate ?? 0);

  let row_count_exact = null;
  let exact_count_latency_ms = null;
  if (ENABLE_EXACT_COUNT) {
    const t = await timed(() => pool.query(`SELECT COUNT(*)::bigint AS n FROM ${name}`));
    row_count_exact = t.error ? null : Number(t.result.rows[0].n);
    exact_count_latency_ms = t.latency_ms;
  }

  // Test queryable: gör en SELECT 1 LIMIT 1 (ska gå snabbt)
  const probe = await timed(() => pool.query(`SELECT 1 FROM ${name} LIMIT 1`));

  // Hitta saknade index. Ett index räknas som "närvarande" om antingen
  // (a) namnet finns, eller (b) ett annat index täcker EXAKT samma
  // kolumner i samma ordning (covering). Det senare hindrar falska
  // "missing"-larm när tidigare migrations skapat samma index med
  // alternativt namn.
  const expected = EXPECTED_INDEXES_WITH_COLUMNS[name] || [];
  const { missing, aliasedFor } = findMissingIndexes(expected, indexes, indexMeta);

  return {
    name,
    exists: true,
    has_pk,
    indexes,
    expected_indexes: expected.map((e) => e.name),
    missing_indexes: missing,
    expected_columns: expectedColumns,
    missing_columns: missingColumns,
    aliased_indexes: aliasedFor, // {expected_name: actual_alias_in_db}
    row_count_estimate,
    row_count_exact,
    exact_count_latency_ms,
    probe_latency_ms: probe.latency_ms,
    probe_error: probe.error,
  };
}

async function run() {
  const startedAt = new Date().toISOString();
  const connTest = await timed(() => pool.query(`SELECT 1 AS ok`));

  if (connTest.error) {
    const out = {
      ok: false,
      timestamp: startedAt,
      target: redactConnectionString(connectionString),
      connection: { ok: false, latency_ms: connTest.latency_ms, error: connTest.error },
      tables: [],
    };
    console.log(JSON.stringify(out));
    await pool.end();
    process.exit(1);
  }

  const connectionStats = await getConnectionStats();

  const tables = [];
  const allMissingIndexes = [];
  const allMissingColumns = [];

  for (const name of EXPECTED_TABLES) {
    const info = await getTableInfo(name);
    tables.push(info);
    if (info.exists && info.missing_indexes && info.missing_indexes.length > 0) {
      for (const idxName of info.missing_indexes) {
        allMissingIndexes.push({ table: name, index: idxName });
      }
    }
    if (info.exists && info.missing_columns && info.missing_columns.length > 0) {
      for (const column of info.missing_columns) {
        allMissingColumns.push({ table: name, column });
      }
    }
  }

  // Hitta extra index i DB:n som INTE deklarerats i schema.ts/perf-script
  // (kan tyda på drift eller manuell index-skapelse)
  const allDeclared = new Set();
  for (const idxs of Object.values(EXPECTED_INDEXES_WITH_COLUMNS)) {
    for (const i of idxs) allDeclared.add(i.name);
  }
  // PK-index har Postgres-genererade namn (foo_pkey) — exkludera dem.
  // _key-suffix kommer från UNIQUE-constraints (autonames) — också benigna.
  const extraRows = await pool.query(
    `SELECT tablename, indexname FROM pg_indexes
     WHERE schemaname = 'public'
       AND indexname NOT LIKE '%_pkey'
       AND indexname NOT LIKE '%_key'
       AND tablename = ANY($1::text[])
     ORDER BY tablename, indexname`,
    [EXPECTED_TABLES],
  );
  // Samla även in alla indexnamn som finns "aliased for" — alltså ett annat
  // namn än det förväntade men som täcker exakt samma kolumner. Dessa SKA
  // INTE rapporteras som "extra" (de uppfyller en förväntad funktion).
  const aliasedSet = new Set();
  for (const t of tables) {
    if (!t.aliased_indexes) continue;
    for (const aliasName of Object.values(t.aliased_indexes)) {
      aliasedSet.add(aliasName);
    }
  }
  const extraIndexes = extraRows.rows
    .filter((r) => !allDeclared.has(r.indexname) && !aliasedSet.has(r.indexname))
    .map((r) => ({ table: r.tablename, index: r.indexname }));

  const totalRows = tables
    .filter((t) => t.exists)
    .reduce((sum, t) => sum + (t.row_count_estimate || 0), 0);

  const totalTablesMissing = tables.filter((t) => !t.exists).length;
  const tableProbeFailures = tables.filter((t) => t.exists && t.probe_error).length;

  const out = {
    // BUG-FIX 2026-04-24: tidigare ignorerades saknade tabeller helt — `ok`
    // kunde vara `true` även när hälften av tabellerna saknades. Nu räknas
    // saknade tabeller OCH probe-fel (kunde inte göra SELECT 1 LIMIT 1) som
    // hälsoproblem. Index-saknande är fortsatt en del av `ok` för att
    // backoffice-knappen "Applicera index" ska göras synligt aktuell.
    ok:
      connTest.error === null &&
      totalTablesMissing === 0 &&
      tableProbeFailures === 0 &&
      allMissingIndexes.length === 0 &&
      allMissingColumns.length === 0,
    timestamp: startedAt,
    target: redactConnectionString(connectionString),
    is_prod_like: inspection.isProdLike,
    connection: { ok: true, latency_ms: connTest.latency_ms, error: null },
    connections: connectionStats,
    summary: {
      total_tables_expected: EXPECTED_TABLES.length,
      total_tables_present: tables.filter((t) => t.exists).length,
      total_tables_missing: totalTablesMissing,
      total_table_probe_failures: tableProbeFailures,
      total_rows_estimate: totalRows,
      total_indexes_missing: allMissingIndexes.length,
      total_indexes_extra: extraIndexes.length,
      total_required_columns_missing: allMissingColumns.length,
    },
    tables,
    missing_indexes: allMissingIndexes,
    missing_columns: allMissingColumns,
    extra_indexes: extraIndexes,
  };

  if (SNAPSHOT_FLAG) {
    try {
      await mkdir(dirname(SNAPSHOT_PATH), { recursive: true });
      const snapshot = {
        timestamp: out.timestamp,
        connection_latency_ms: out.connection.latency_ms,
        total_rows_estimate: out.summary.total_rows_estimate,
        total_tables_present: out.summary.total_tables_present,
        total_indexes_missing: out.summary.total_indexes_missing,
        per_table: tables
          .filter((t) => t.exists)
          .map((t) => ({
            name: t.name,
            row_count_estimate: t.row_count_estimate,
            probe_latency_ms: t.probe_latency_ms,
          })),
      };
      await appendFile(SNAPSHOT_PATH, JSON.stringify(snapshot) + "\n");
    } catch (err) {
      // Non-fatal — snapshot är best-effort
      out.snapshot_error = err.message;
    }
  }

  console.log(JSON.stringify(out));
  await pool.end();
  // Exit-kod speglar `out.ok` så CI-pipelines / cron-jobb / health-monitorer
  // kan upptäcka när något är fel (saknat index, connection error, etc).
  // Backoffice-sidan parser stdout oavsett exit-kod så denna ändring
  // bryter inte database_health.py. För användning där exit alltid ska
  // vara 0 (t.ex. info-only logging), kör med `|| true` i shell.
  process.exit(out.ok ? 0 : 1);
}

run().catch(async (err) => {
  // BUG-FIX 2026-04-24: stdout (inte stderr) så backoffice ser fatal-payload.
  // Speglar fatalErrorReport-grenen i strict schema (kräver stack).
  console.log(JSON.stringify({ ok: false, error: err.message, stack: err.stack }));
  try {
    await pool.end();
  } catch {}
  process.exit(1);
});
