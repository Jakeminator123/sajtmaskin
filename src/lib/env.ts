import { z } from "zod";
import { sanitizeEnvString } from "./env-affirmative";

function sanitizeProcessEnv(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    out[key] = sanitizeEnvString(value);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Schema – registry of the env vars the app reads and governs (kept in parity
// with config/env-policy.json by env-policy-parity.test.ts). Not exhaustive:
// vars named by `envKey` in config/ai_models/manifest.json (read via
// src/lib/gen/defaults.ts), NEXT_PUBLIC_* inlined at build, platform vars and
// a few raw `process.env` reads for per-call toggles live outside it.
// ---------------------------------------------------------------------------

export const serverSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  RENDER: z.string().optional(),
  NEXT_PHASE: z.string().optional(),
  VERCEL: z.string().optional(),
  VERCEL_ENV: z.string().optional(),
  VERCEL_BRANCH_URL: z.string().optional(),
  VERCEL_URL: z.string().optional(),

  // Database
  POSTGRES_URL: z.string().optional(),
  POSTGRES_URL_NON_POOLING: z.string().optional(),
  POSTGRES_POOL_MAX: z.string().optional(),
  POSTGRES_POOL_IDLE_TIMEOUT_MS: z.string().optional(),
  POSTGRES_CONNECT_TIMEOUT_MS: z.string().optional(),

  // Redis
  REDIS_URL: z.string().optional(),
  KV_URL: z.string().optional(),
  UPSTASH_REDIS_REST_URL: z.string().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional(),
  // Vercel Upstash integration uses these names instead
  KV_REST_API_URL: z.string().optional(),
  KV_REST_API_TOKEN: z.string().optional(),
  SAJTMASKIN_RATE_LIMIT_ALLOW_MEMORY_IN_PROD: z.string().optional(),
  SAJTMASKIN_TRUST_X_FORWARDED_FOR: z.string().optional(),

  // Storage
  DATA_DIR: z.string().optional(),
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  BLOB_CONTENT_KEY: z.string().optional(),
  BLOB_COLORS_KEY: z.string().optional(),
  STORAGE_BACKEND: z.enum(["fs", "json-blob"]).optional(),

  // Auth
  JWT_SECRET: z.string().optional(),

  // API keys
  ANTHROPIC_API_KEY: z.string().optional(),
  VERCEL_TOKEN: z.string().optional(),
  VERCEL_TEAM_ID: z.string().optional(),
  VERCEL_PROJECT_ID: z.string().optional(),
  VERCEL_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PRICE_STARTER: z.string().optional(),
  STRIPE_PRICE_POPULAR: z.string().optional(),
  STRIPE_PRICE_PRO: z.string().optional(),
  UNSPLASH_ACCESS_KEY: z.string().optional(),
  FIGMA_ACCESS_TOKEN: z.string().optional(),
  GOOGLE_API_KEY: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  BRAVE_API_KEY: z.string().optional(),
  LOOPIA_SE_RESELLER_TARIFF: z.string().optional(),
  DOMAIN_CONNECT_PRIVATE_KEY: z.string().optional(),
  DOMAIN_CONNECT_TRUSTED_ORIGINS: z.string().optional(),
  LOOPIA_API_USER: z.string().optional(),
  LOOPIA_API_PASSWORD: z.string().optional(),
  // Older local spelling of the same two Loopia values.
  LOOPIA_USER: z.string().optional(),
  LOOPIA_API: z.string().optional(),

  // OAuth – Google
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CLIENT_ID_DEV: z.string().optional(),
  GOOGLE_CLIENT_SECRET_DEV: z.string().optional(),
  GOOGLE_REDIRECT_URI: z.string().optional(),

  // OAuth – GitHub
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID_DEV: z.string().optional(),
  GITHUB_CLIENT_SECRET_DEV: z.string().optional(),
  GITHUB_REDIRECT_URI: z.string().optional(),
  /**
   * GitHub App owned by Sajtmaskin's sites organisation (planned backup of
   * published sites + repo hand-over). All four must be set for the feature to
   * exist; see `docs/runbooks/github-sites-org.md`.
   */
  GITHUB_APP_ID: z.string().optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),
  GITHUB_APP_INSTALLATION_ID: z.string().optional(),
  GITHUB_SITES_ORG: z.string().optional(),
  /**
   * Comma-separated exact first-party origins allowed as OAuth start / relay
   * destinations, in addition to `URLS.baseUrl` and the intended Vercel origin.
   * Wildcards are ignored. Unset = only those two built-in origins.
   */
  OAUTH_ALLOWED_ORIGINS: z.string().optional(),

  // Email
  EMAIL_FROM: z.string().default("Sajtmaskin <noreply@sajtmaskin.se>"),

  // Admin
  BACKOFFICE_PASSWORD: z.string().optional(),
  BACKOFFICE_SESSION_VERSION: z.string().optional(),
  ADMIN_EMAILS: z.string().optional(),
  ADMIN_CREDENTIALS: z.string().optional(),
  /** Dashboard ticket HMAC. Unset makes POST /api/admin/handoff always deny. */
  ADMIN_HANDOFF_SECRET: z.string().optional(),
  SUPERADMIN_EMAIL: z.string().optional(),
  SUPERADMIN_PASSWORD: z.string().optional(),
  SUPERADMIN_DIAMONDS: z.string().optional(),
  ENV_VAR_ENCRYPTION_KEY: z.string().optional(),
  GITHUB_TOKEN: z.string().optional(),

  // Test
  TEST_USER_EMAIL: z.string().optional(),
  TEST_USER_PASSWORD: z.string().optional(),
  KOSTNADSFRI_API_KEY: z.string().optional(),
  QUICK_KOSTNADSFRI: z.string().optional(),
  KOSTNADSFRI_PASSWORD_SEED: z.string().optional(),
  /** Profilfallback mot utskicksverktyget — av när secret saknas. */
  KOSTNADSFRI_LOOKUP_SECRET: z.string().optional(),
  KOSTNADSFRI_LOOKUP_URL: z.string().url().optional(),
  /** Kostnadsfria direktlänksbyggen per Stockholmsdygn (default 150, 0 = av). */
  KOSTNADSFRI_DAILY_FREE_BUILDS: z.string().optional(),

  // OpenClaw (Sajtagenten)
  OPENCLAW_GATEWAY_URL: z.string().optional(),
  ALINA_STUDIO_URL: z.string().optional(),
  ALINA_BRIDGE_TOKEN: z.string().optional(),
  /** H30: who gets Alina's hosted avatar (`admin` default, `accounts`, `campaign`
   * for the campaign mail link's greeting). Read in alina-audience.ts, also by src/proxy.ts. */
  ALINA_AVATAR_AUDIENCE: z.string().optional(),
  /** L5c PR N (owner decision 2026-12-14): who may ask Alina in the preparation
   * before the first build (`admin` default, `accounts`). Apart from the avatar's
   * audience. Read in src/lib/builder/preparation/preparation-alina-audience.ts. */
  ALINA_PREPARATION_AUDIENCE: z.string().optional(),
  /** H30: daily USD cap for one account's spoken replies (default 5, 0 = off). */
  ALINA_USER_DAILY_USD: z.string().optional(),
  /** H30: daily USD cap for all accounts' and campaign pages' spoken replies together (default 10, 0 = off). */
  ALINA_GLOBAL_DAILY_USD: z.string().optional(),
  /** H30 PR B: daily USD cap for one campaign mail page's spoken script (default 1, 0 = off). */
  ALINA_CAMPAIGN_PAGE_DAILY_USD: z.string().optional(),
  /** Alina's component library bridge: the full JSON-RPC URL ending in `/mcp`
   * (https, or http on loopback for the local bridge). Read in
   * src/lib/alina-library/library-client.server.ts; unset closes the library lab. */
  ALINA_LIBRARY_MCP_URL: z.string().optional(),
  /** Bearer key for ALINA_LIBRARY_MCP_URL. */
  ALINA_LIBRARY_TOKEN: z.string().optional(),
  OPENCLAW_GATEWAY_TOKEN: z.string().optional(),
  /** Server-owned fast/balanced/strong agent routing. Defaults off so Vercel
   * can be deployed before the Render gateway exposes all three agent ids. */
  OPENCLAW_MODEL_ROUTING_ENABLED: z.string().optional(),
  /** H04: Alina turns per day for all signed-out visitors together. Default
   * 1500; 0 stops guest chat. Read via OPENCLAW.guestDailyTurnCap. */
  OPENCLAW_GUEST_DAILY_TURN_CAP: z.string().optional(),
  /** OpenClaw debug-mode gate — the SINGLE flag for the read/diagnostics side
   * (full generated code, persisted findings, read-only Sajtmaskin repo-context).
   * Affirmative (1/true/yes/y/on) enables it in every environment, production
   * included (the former OC_DEBUG_ALLOW_PROD double-gate was removed 2026-07-31).
   * Does NOT authorize editing — that is OC_EDIT. Read via OPENCLAW.debugEnabled. */
  OC_DEBUG: z.string().optional(),
  /** Alias for OC_DEBUG (the user types "OC_DEBUGG=y"). Either key unlocks debug-mode. */
  OC_DEBUGG: z.string().optional(),
  /** OpenClaw edit gate — the flag for the acting/editing side: armed autonomy
   * (fill builder prompt + auto-send follow-ups) and the Mode B bug-hunt run
   * route. Edits always go through the ordinary builder pipeline (own-engine →
   * verify → preview), never directly against preview-host/Fly. Default off.
   * Read via OPENCLAW.editEnabled. */
  OC_EDIT: z.string().optional(),
  /** Read-only GitHub token (contents:read) used by the debug repo-context reader so
   * OpenClaw can understand where the Sajtmaskin platform itself is buggy. No write/PR scope. */
  OC_REPO_READ_TOKEN: z.string().optional(),
  /** owner/repo slug for the Sajtmaskin repo the debug repo-context reader fetches from. */
  OC_REPO_SLUG: z.string().optional(),
  /** Owner gate for the Mode B bug-hunt run route (sent via `x-oc-debug-token`).
   * The route is hard-disabled unless this is set AND matches. */
  OC_DEBUG_RUN_TOKEN: z.string().optional(),

  // AI – Direct OpenAI (Responses API)
  OPENAI_API_KEY: z.string().optional(),
  RUNWAY_API_KEY: z.string().optional(),
  /** Server-only organization Admin key. Used exclusively by the admin-gated
   *  Costs API reconciliation; never sent to the browser or generation path. */
  OPENAI_ADMIN_KEY: z.string().optional(),
  /** OpenAI service tier for every text call: default | auto | flex | priority.
   *  Unset or invalid → default. Owner: `src/lib/openai/service-tier.ts`. */
  OPENAI_SERVICE_TIER: z.string().optional(),
  /** Standard Webhooks-signeringssecret (whsec_…) för inkommande OpenAI
   *  plattforms-webhooks på POST /api/webhooks/openai (kvitton för
   *  background-/batch-jobb — inte pipelines synkrona anrop). */
  OPENAI_WEBHOOK: z.string().optional(),
  /** Opt-in kill switch for POST /api/drains/vercel. Must be exactly `"true"`;
   *  anything else (incl. unset) → 410 and no storage. Prevents a mis-pointed
   *  same-app Log Drain from accepting traffic just because a secret exists. */
  VERCEL_LOG_DRAIN_ENABLED: z.string().optional(),
  /** Signature Verification Secret för Vercel Log Drain → POST /api/drains/vercel.
   *  Even with this set, deliveries are rejected unless VERCEL_LOG_DRAIN_ENABLED=true.
   *  Missing secret → 410 (not 503) so a misconfigured drain stops retrying. */
  VERCEL_LOG_DRAIN_SECRET: z.string().optional(),
  VERCEL_OIDC_TOKEN: z.string().optional(),
  /** Fail fast when required generated template/scaffold artifacts are missing or empty outside test. */
  SAJTMASKIN_STRICT_GENERATED_ARTIFACTS: z.string().optional(),
  /** Fly (or other) preview-host service base URL — tier-2 runtime option. */
  SAJTMASKIN_PREVIEW_HOST_BASE_URL: z.string().optional(),
  /** Bearer token for preview-host HTTP API (`PREVIEW_HOST_API_KEY` on the host); required when preview-host runs outside local dev. */
  SAJTMASKIN_PREVIEW_HOST_API_KEY: z.string().optional(),
  /** Feature-gated branded standard URL rollout for generated public sites. */
  SAJTMASKIN_BRANDED_LIVE_URLS: z.string().optional(),
  /** A3 address/build/redirect contract request. Default off. When on, emit a 307 only after attested same-project alias + in-process HTTPS proof. Does not open A4. */
  SAJTMASKIN_CANONICAL_ADDRESS_CONTRACT: z.string().optional(),
  /** Exact reviewed project/version/content-revision pairs for the branded pilot. */
  SAJTMASKIN_BRANDED_PILOT_ALLOWLIST: z.string().optional(),
  /** Parent hostname for exact generated-site aliases, e.g. sites.sajtmaskin.se. */
  SAJTMASKIN_LIVE_SITE_DOMAIN: z.string().optional(),
  /** C2 customer-domain provider writes (link/verify/activate/unlink). Default off, on in Production since 2026-12-12; read-only inspection stays open. Read via `customerDomainWritesEnabled` in `src/lib/domains/customer-domain-flow.ts`. */
  SAJTMASKIN_CUSTOMER_DOMAIN_WRITES: z.string().optional(),
  /** Fast Edit Lane hot patch (server): when `"true"`, a quick edit pushes changed files into the live preview VM workspace without restarting Next dev. Read via `isPreviewPatchLaneEnabled` in `src/lib/gen/preview/preview-session.ts`. Default off. */
  SAJTMASKIN_PREVIEW_PATCH_LANE: z.string().optional(),
  /** Innehållsrevision steg 3: when `"true"`, verdict/receipt readers compare `files_revision` instead of trusting `versionId` (promote-guard, preview-ready receipt + cache, terminal status projection). Known mismatch only; unknown revision stays fail-open. Read via `isContentRevisionGateEnabled` in `src/lib/gen/verify/content-revision.ts`. Default off. */
  SAJTMASKIN_CONTENT_REVISION_GATE: z.string().optional(),
  /** In-app domain purchase: when `"true"`, a domain order may place a REAL registrar order and charge the customer's card. Default off — a Vercel token that exists for deploys must not by itself imply consent to spend money at the registrar. Read via `FEATURES.useDomainPurchase`. */
  SAJTMASKIN_DOMAIN_PURCHASE: z.string().optional(),
  /** Canonical server-side default for own-engine reasoning/thinking when the client omits an explicit toggle. */
  SAJTMASKIN_DEFAULT_THINKING: z.string().optional(),
  AI_BRIEF_MAX_TOKENS: z.string().optional(),
  SAJTMASKIN_ENGINE_MAX_OUTPUT_TOKENS: z.string().optional(),
  SAJTMASKIN_AUTOFIX_MAX_OUTPUT_TOKENS: z.string().optional(),
  SAJTMASKIN_LLM_FIXER_TIMEOUT_MS: z.string().optional(),
  SAJTMASKIN_LLM_FIXER_TIMEOUT_RETRY_MS: z.string().optional(),
  SAJTMASKIN_MATCH_FOLLOW_UP_INTENT: z.string().optional(),
  SAJTMASKIN_MATCH_CAPABILITY_DETECTION: z.string().optional(),
  SAJTMASKIN_MATCH_SCAFFOLD_SELECTION: z.string().optional(),
  SAJTMASKIN_MATCH_VARIANT_SELECTION: z.string().optional(),
  SAJTMASKIN_MATCH_DOMAIN_INFERENCE: z.string().optional(),
  SAJTMASKIN_MATCH_ROUTE_PLAN: z.string().optional(),
  SAJTMASKIN_MATCH_ALINA_TOOLS: z.string().optional(),
  SAJTMASKIN_MATCH_ALINA_CONTEXT_MODEL: z.string().optional(),
  SAJTMASKIN_MATCH_INTEGRATION_CONTRACTS: z.string().optional(),
  SAJTMASKIN_MATCH_AUDIT_CAPABILITIES: z.string().optional(),
  SAJTMASKIN_ASSIST_MAX_OUTPUT_TOKENS: z.string().optional(),
  SAJTMASKIN_MAX_PROMPT_HANDOFF_CHARS: z.string().optional(),
  SAJTMASKIN_VERIFIER_MAX_OUTPUT_TOKENS: z.string().optional(),
  SAJTMASKIN_VERIFIER_TIMEOUT_MS: z.string().optional(),
  SAJTMASKIN_VERIFIER_SNIPPET_CHARS_PER_FILE: z.string().optional(),
  SAJTMASKIN_STREAM_SAFETY_TIMEOUT_MS: z.string().optional(),
  SAJTMASKIN_ENGINE_ROUTE_MAX_DURATION_SECONDS: z.string().optional(),
  SAJTMASKIN_ASSIST_ROUTE_MAX_DURATION_SECONDS: z.string().optional(),

  // AI – Model overrides per tier (see src/lib/models/catalog.ts, src/lib/gen/defaults.ts)
  SAJTMASKIN_MODEL_PREMIUM: z.string().optional(),
  SAJTMASKIN_MODEL_PRO: z.string().optional(),
  SAJTMASKIN_MODEL_MAX: z.string().optional(),
  SAJTMASKIN_MODEL_CODEX: z.string().optional(),
  SAJTMASKIN_MODEL_ANTHROPIC: z.string().optional(),
  SAJTMASKIN_MODEL_ULTRA: z.string().optional(),
  SAJTMASKIN_MODEL_ULTRA_OPUS: z.string().optional(),
  SAJTMASKIN_MODEL_SUPER: z.string().optional(),
  SAJTMASKIN_ASSIST_MODEL: z.string().optional(),
  SAJTMASKIN_PROMPT_REWRITE_MODEL: z.string().optional(),
  SAJTMASKIN_VERIFIER_PASS: z.string().optional(),
  SAJTMASKIN_BRIEF_MODEL: z.string().optional(),
  SAJTMASKIN_AUTO_BRIEF_MODEL_OPENAI: z.string().optional(),
  SAJTMASKIN_AUTO_BRIEF_MODEL_ANTHROPIC: z.string().optional(),

  // Feature flags
  USE_RESPONSES_API: z.string().optional(),
  /** Dossier system v2: deterministic capability-driven selection from data/dossiers/{hard,soft}/ injected into prompt. Default is on unless explicitly set to false/0. See docs/contracts/dossier-system.md. */
  SAJTMASKIN_DOSSIER_PIPELINE: z.string().optional(),
  /** When true/1, init generations may plan multiple routes but only fully realize the primary route while extras become lightweight shells. */
  SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT: z.string().optional(),
  /** F2 Product Postcheck: server-side Playwright DOM checks for preview URLs. Default ON (emergency brake: set to false). Read via `FEATURES.f2ProductPostcheck`. */
  SAJTMASKIN_F2_PRODUCT_POSTCHECK: z.string().optional(),
  /** A7-2 (BUG-SWARM N#1): when affirmative, the cross-file import checker refuses to fabricate a silent null-render stub for a dossier-exposed import; the unresolved import degrades/blocks instead. Default off — flipping is a separate decision. */
  SAJTMASKIN_REFUSE_DOSSIER_STUBS: z.string().optional(),
  /** Etapp B1: AI-bild i öppningen när fotosökningen missar. Default off. Read via `FEATURES.aiOpeningImage`. */
  SAJTMASKIN_AI_OPENING_IMAGE: z.string().optional(),
  /** Kvaliteten för byggets automatiska AI-bild: `low` eller `medium` (default). Read via `AI_OPENING_IMAGE_SETTINGS.quality`. */
  SAJTMASKIN_AI_OPENING_IMAGE_QUALITY: z.string().optional(),
  /** Tak i kronor (vår kostnad, före påslag) för automatiska AI-bilder per sajt. Default 15. Read via `AI_OPENING_IMAGE_SETTINGS.budgetOre`. */
  SAJTMASKIN_AI_OPENING_IMAGE_BUDGET_SEK: z.string().optional(),
  /** Preview prewarm: default OFF. Requires preview-host base URL + API key (keyed lease HMAC); otherwise optional prewarm skips. Host ownership hides the skeleton/refuses WS, and the canonical subject cooldown survives boot failure. Deploy/verify host before app rollout or activation. Read via `FEATURES.previewPrewarm`. */
  SAJTMASKIN_PREVIEW_PREWARM: z.string().optional(),
  /** Static visual-QA heuristic on exportable files (no screenshot). Optional, default off. Read via `isVisualQAEnabled` in `src/lib/gen/verify/visual-qa.ts`. */
  SAJTMASKIN_VISUAL_QA: z.string().optional(),
  /** Live review critic after Product Postcheck (screenshots + structured multimodal verdict). Optional, default off. Read via `isLiveReviewEnabled` in `src/lib/gen/verify/live-review.ts`. */
  SAJTMASKIN_LIVE_REVIEW: z.string().optional(),
  /** Environment-wide override for the per-chat live_review grant. Optional, default off. Still requires SAJTMASKIN_LIVE_REVIEW and OC_EDIT. */
  SAJTMASKIN_LIVE_REVIEW_AUTO_GRANT: z.string().optional(),
  /** Exact comma-separated chat IDs for version-bound paired capture in Vercel Preview. Each chat also needs a saved live_review grant. */
  SAJTMASKIN_LIVE_REVIEW_PILOT_CHAT_IDS: z.string().optional(),
  /** Kill-switch for the automatic F2 design-preview quality gate (RenderGate) — the ~5-7s "verifying" post-check after a new version renders. Affirmative ("1"/"true") skips the F2 RenderGate in `runVersionQualityGateUnderLease` (server postcheck chain): no `verifying` spinner, no superseded mutation, and NO promotion — the version stays unverified/pending (a skipped gate must never read as `passed`). The chain instead runs one log-only background typecheck (`runBackgroundDesignTypecheck`) whose advisory row feeds the publish lock. Server-verify and repair gates are not covered by the flag. The explicit F3 integrations ReleaseGate is UNAFFECTED. Read via `isQualityGateDisabledByEnv` in `src/lib/gen/verify/preview-quality-gate.ts`. Default off. */
  SAJTMASKIN_DISABLE_QUALITY_GATE: z.string().optional(),
  /** Pre-VM `tsc --noEmit` against the warm scaffold cache. Default off; forced on for F3/integration generations. Read raw in `src/lib/gen/preview/warm-typecheck.ts` and `finalize-version/fast-path.ts`. */
  SAJTMASKIN_PRE_VM_TYPECHECK: z.string().optional(),
  /** Override directory for the warm typecheck/eslint cache (default `<tmpdir>/sajtmaskin/typecheck-cache`). Read raw in `warm-typecheck.ts`, `warm-eslint.ts`. */
  SAJTMASKIN_PRE_VM_TYPECHECK_CACHE_ROOT: z.string().optional(),
  /** Local, non-authoritative warm-cache ESLint diagnostics. Default off. Read raw in `src/lib/gen/preview/warm-eslint.ts`. */
  SAJTMASKIN_BLOCKING_ESLINT: z.string().optional(),
  /** Warning threshold for the warm-eslint diagnostics (code default 20). */
  SAJTMASKIN_BLOCKING_ESLINT_MAX_WARNINGS: z.string().optional(),
  /** Kill-switch for server-side Auto Brief on init; exactly `1` disables. Read raw in `src/lib/builder/server-auto-brief-policy.ts`. */
  SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF: z.string().optional(),
  /** Rollout valve: `1`/`true`/`on` downgrades unresolved local imports from error to warning. Default strict. Read raw in `src/lib/gen/validation/project-sanity.ts`. */
  SAJTMASKIN_SANITY_ALLOW_UNRESOLVED_IMPORT_WARNINGS: z.string().optional(),
  /** Exactly `1` makes the system-prompt assert throw on a blocker instead of only logging. Default off. Read raw in `src/lib/gen/system-prompt-assert.ts`. */
  SAJTMASKIN_STRICT_SYSTEM_PROMPT_ASSERT: z.string().optional(),
  /** Integer score threshold for BuildSpec contextPolicy heavy vs normal (code default 3). Read raw in `src/lib/gen/build-spec/policy-inference.ts`. */
  SAJTMASKIN_CONTEXT_POLICY_HEAVY_THRESHOLD: z.string().optional(),
  /** `0`/`false`/`off`/`disabled` skips scaffold keyword selection (intent baseline only). Default on. Read raw in `src/lib/gen/scaffolds/matcher.ts`. */
  SAJTMASKIN_SCAFFOLD_KEYWORD_MATCH: z.string().optional(),
  /** Float in (0, 2] weighting embedding vs keyword scaffold score (code default 0.65). Read raw in `matcher.ts`. */
  SAJTMASKIN_SCAFFOLD_EMBED_VS_KEYWORD_BIAS: z.string().optional(),
  /** Exactly `1` skips the pre-deploy auto-fix pass (body `skipAutoFix` does the same). Read raw in `src/app/api/v0/deployments/_route/pre-deploy-fix.ts`. */
  SAJTMASKIN_DEPLOY_DISABLE_AUTO_FIX: z.string().optional(),
  IMPLEMENT_UNDERSCORE_CLAW: z.string().optional(),
  CSP_ENFORCE: z.string().optional(),
  DB_SSL_REJECT_UNAUTHORIZED: z.string().optional(),
  /** PEM CA for the app's Postgres pool; supplying it requires strict TLS. */
  DB_SSL_CA_CERT: z.string().optional(),
  AUTH_DEBUG: z.string().optional(),
  DEBUG: z.string().optional(),
  SAJTMASKIN_DEV_LOG: z.string().optional(),
  GENERATIONSLOGG: z.string().optional(),
  SAJTMASKIN_PROMPT_DUMP: z.string().optional(),
  SAJTMASKIN_SHIM_PREVIEW_DISABLED: z.string().optional(),
  CRON_SECRET: z.string().optional(),
  /** Recovery route opt-in: only exactly 1 enables work; unset/0 stays off. Does not register cron. */
  SAJTMASKIN_POSTCHECKS_SCHEDULE_ENABLED: z.string().optional(),
  SAJTMASKIN_BUILDER_INSPECTOR: z.string().optional(),

  // Registry / remote component source (auth token for private registries)
  REGISTRY_AUTH_TOKEN: z.string().optional(),
  SHADCNBLOCKS_API_KEY: z.string().optional(),

  // Public (validated server-side; client sees them via Next.js inlining)
  NEXT_PUBLIC_APP_URL: z.string().default("http://localhost:3000"),
  NEXT_PUBLIC_BASE_URL: z.string().optional(),
  NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: z.string().optional(),
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: z.string().optional(),
  NEXT_PUBLIC_REGISTRY_BASE_URL: z.string().optional(),
  NEXT_PUBLIC_REGISTRY_STYLE: z.string().optional(),
  NEXT_PUBLIC_SAJTMASKIN_BUILDER_INSPECTOR: z.string().optional(),
  /** Client flag for the shadcn MessageScroller builder-chat scroll (streaming without jump, turn anchoring, preserved read position, scroll-to-bottom). Default ON; set `0`/`false` to fall back to the legacy simple scroll. Read via `isMessageScrollerEnabled` in `src/lib/builder/message-scroller-feature.ts`. */
  NEXT_PUBLIC_SAJTMASKIN_MESSAGE_SCROLLER: z.string().optional(),
  /** Fast Edit Lane (client): when affirmative, exact code-view/file-tree/inspector edits create an immutable minor version + hot-patch the preview instead of an in-place save. Read via `isQuickEditEnabled` in `src/lib/builder/engine-files-patch.ts`. Default off. */
  NEXT_PUBLIC_SAJTMASKIN_QUICK_EDIT: z.string().optional(),
  /** Inspector "bridge"-engine (instrumenterad preview + postMessage). Default AV — opt-in, reversibel. */
  NEXT_PUBLIC_SAJTMASKIN_INSPECT_BRIDGE: z.string().optional(),
  /** Comma-separated hostname suffixes for tier-2 preview URLs (e.g. `.fly.dev`) — iframe live detection. */
  NEXT_PUBLIC_SAJTMASKIN_TIER2_PREVIEW_HOST_SUFFIXES: z.string().optional(),
  /** Domain of per-chat preview origins (`p-<hex>.<domain>`, M03). Code default `vm.sajtmaskin.com`; set only to move to another domain. Read via `getPreviewOriginDomain` in `src/lib/gen/preview/preview-origin.ts`. */
  NEXT_PUBLIC_SAJTMASKIN_PREVIEW_ORIGIN_DOMAIN: z.string().optional(),
});

export type ServerEnv = z.infer<typeof serverSchema>;

const BUILD_PHASES = new Set(["phase-production-build", "phase-export"]);

/**
 * Production may only run live Stripe keys. Preview/development stay on test.
 * Scoped to Vercel `VERCEL_ENV=production` on purpose — `NODE_ENV=production`
 * is also set during local/`next build` and CI, where test keys are correct.
 * Skipped during Next's production-build phase so a failed refine cannot trip
 * the empty-env fallback (that would strip inlined NEXT_PUBLIC_* values).
 * Unset keys are allowed — checkout is optional until the secret is present.
 */
export function stripeProductionKeyIssues(env: {
  VERCEL_ENV?: string;
  NEXT_PHASE?: string;
  STRIPE_SECRET_KEY?: string;
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?: string;
}): string[] {
  if (env.NEXT_PHASE && BUILD_PHASES.has(env.NEXT_PHASE)) return [];
  if (env.VERCEL_ENV !== "production") return [];

  const issues: string[] = [];
  const secret = env.STRIPE_SECRET_KEY?.trim();
  if (secret && !secret.startsWith("sk_live_")) {
    issues.push("STRIPE_SECRET_KEY must start with sk_live_ when VERCEL_ENV=production");
  }
  const publishable = env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim();
  if (publishable && !publishable.startsWith("pk_live_")) {
    issues.push(
      "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY must start with pk_live_ when VERCEL_ENV=production",
    );
  }
  return issues;
}

const NON_PRODUCTION_VERCEL_ENVS = new Set(["preview", "development"]);

/**
 * F-05: live Stripe keys on Vercel preview or development would take real
 * payments and register real domains (`resolveServerBillingMode`) from a
 * branch deploy, against a database shared with dev. Returns the env keys
 * that must be refused. Keyed to `VERCEL_ENV`, so CI or a local run without
 * it, and any run without Stripe keys, is untouched. A `.env.local` pulled
 * from Vercel carries `VERCEL_ENV=development` and is covered on purpose.
 */
export function stripeLiveKeysOutsideProduction(env: {
  VERCEL_ENV?: string;
  STRIPE_SECRET_KEY?: string;
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?: string;
}): Array<"STRIPE_SECRET_KEY" | "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"> {
  if (!NON_PRODUCTION_VERCEL_ENVS.has(env.VERCEL_ENV ?? "")) return [];
  const refused: Array<"STRIPE_SECRET_KEY" | "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"> = [];
  if (env.STRIPE_SECRET_KEY?.trim().startsWith("sk_live_")) refused.push("STRIPE_SECRET_KEY");
  if (env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim().startsWith("pk_live_")) {
    refused.push("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY");
  }
  return refused;
}

/**
 * F-25: TEST_USER_EMAIL/TEST_USER_PASSWORD are `local_only` in
 * config/env-policy.json. The address is an admin with free builds and an
 * env-managed login, so on Vercel preview and production it is dropped
 * instead of granting that. Vercel "development" is what a pulled
 * `.env.local` carries, so local runs keep it. The proxy mirrors this in
 * `isAdminEmailEdge`, which reads process.env directly.
 */
export function isLocalOnlyTestUserIgnored(env: { VERCEL_ENV?: string }): boolean {
  const vercelEnv = env.VERCEL_ENV?.trim().toLowerCase();
  return vercelEnv === "preview" || vercelEnv === "production";
}

// ---------------------------------------------------------------------------
// Lazy-validated singleton
// ---------------------------------------------------------------------------

let _cached: ServerEnv | null = null;

export function getServerEnv(): ServerEnv {
  if (_cached) return _cached;

  const result = serverSchema.safeParse(sanitizeProcessEnv());

  if (!result.success) {
    const phase = process.env.NEXT_PHASE;
    if (phase === "phase-production-build" || phase === "phase-export") {
      _cached = serverSchema.parse({});
      return _cached;
    }
    console.error("[env] ❌ Validation failed:");
    for (const issue of result.error.issues) {
      console.error(`  ${issue.path.join(".")}: ${issue.message}`);
    }
    throw new Error("Invalid server environment variables");
  }

  const stripeIssues = stripeProductionKeyIssues(result.data);
  if (
    (result.data.NODE_ENV === "production" || result.data.VERCEL_ENV === "production") &&
    !BUILD_PHASES.has(result.data.NEXT_PHASE ?? "") &&
    !result.data.JWT_SECRET
  ) {
    throw new Error("JWT_SECRET is required in production");
  }
  if (stripeIssues.length > 0) {
    console.error("[env] ❌ Validation failed:");
    for (const issue of stripeIssues) {
      console.error(`  ${issue}`);
    }
    throw new Error("Invalid server environment variables");
  }

  // The live key is dropped instead of failing the whole deploy: config.ts
  // reads this at import, so a throw would take every route on preview down
  // for a payments setting. Without the key, checkout reports "not
  // configured" and nothing is charged.
  for (const key of stripeLiveKeysOutsideProduction(result.data)) {
    console.error(
      `[env] ${key} is a live Stripe key on VERCEL_ENV=${result.data.VERCEL_ENV}; ignored. Use a test key outside production.`,
    );
    result.data[key] = undefined;
  }

  if (
    isLocalOnlyTestUserIgnored(result.data) &&
    (result.data.TEST_USER_EMAIL || result.data.TEST_USER_PASSWORD)
  ) {
    console.warn(
      `[env] TEST_USER_EMAIL/TEST_USER_PASSWORD are local-only; ignored on VERCEL_ENV=${result.data.VERCEL_ENV}.`,
    );
    result.data.TEST_USER_EMAIL = undefined;
    result.data.TEST_USER_PASSWORD = undefined;
  }

  _cached = result.data;
  return _cached;
}

/**
 * Test-only: reset the cached parsed env so `vi.stubEnv()` changes take
 * effect on the next `getServerEnv()` call. Production code must never
 * call this — it is a deliberate escape hatch for unit tests that mutate
 * `process.env` after the singleton has already been computed.
 */
export function resetServerEnvCacheForTests(): void {
  _cached = null;
}
