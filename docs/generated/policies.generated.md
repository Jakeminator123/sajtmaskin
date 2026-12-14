> **GENERATED FILE — DO NOT EDIT MANUALLY**
>
> Source: `config/control-plane/schema-registry.json`
> Source: `config/control-plane/policy-registry.json`
> Source: `config/ai_models/manifest.json#qualityGateTiers`
> Source: `config/env-policy.json`
> Source: `data/dossiers/{hard,soft}/*/manifest.json#envVars`
> Generator: `scripts/docs/generate-contract-docs.mjs`

<!-- source-fingerprint: config/ai_models/manifest.json#qualityGateTiers sha256:35ec9a07b2bbf971 -->
<!-- source-fingerprint: config/env-policy.json sha256:e2179ec6d6c44368 -->
<!-- source-fingerprint: data/dossiers/{hard,soft}/*/manifest.json#env-policy sha256:362037f9dbc3de92 -->
<!-- source-fingerprint: config/control-plane/*-registry.json sha256:b6ccfdbe3d93ffd8 -->

# Policies

## Quality-gate tiers

| Lane                | Phase               | Ordered checks        |
| ------------------- | ------------------- | --------------------- |
| `designPreview`     | `designläge`        | `typecheck`           |
| `integrationsBuild` | `integrationsbygge` | `typecheck` → `build` |

Structured result enums from the preview contract: `$.contracts.PreviewHostVerifyResponse.properties.results.items.properties.failureKind.enum`: `code`, `tooling`, `null`.

## Environment policy

Only key names and policy metadata are emitted. Values and secret-like note text are excluded; notes participate only in the source fingerprint.

| Key                                                  | Classification         | Recommended targets                    | Empty allowed | Runtime-only |
| ---------------------------------------------------- | ---------------------- | -------------------------------------- | ------------- | ------------ |
| `ADMIN_CREDENTIALS`                                  | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `ADMIN_EMAILS`                                       | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `ADMIN_HANDOFF_SECRET`                               | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `ALINA_AVATAR_AUDIENCE`                              | `optional_runtime`     | `preview`, `production`                | No            | No           |
| `ALINA_BRIDGE_TOKEN`                                 | `optional_runtime`     | `preview`, `production`                | No            | No           |
| `ALINA_CAMPAIGN_PAGE_DAILY_USD`                      | `optional_runtime`     | `preview`, `production`                | No            | No           |
| `ALINA_GLOBAL_DAILY_USD`                             | `optional_runtime`     | `preview`, `production`                | No            | No           |
| `ALINA_LIBRARY_MCP_URL`                              | `optional_runtime`     | `development`, `preview`               | No            | No           |
| `ALINA_LIBRARY_TOKEN`                                | `optional_runtime`     | `development`, `preview`               | No            | No           |
| `ALINA_PREPARATION_AUDIENCE`                         | `optional_runtime`     | `preview`                              | No            | No           |
| `ALINA_STUDIO_URL`                                   | `optional_runtime`     | `preview`, `production`                | No            | No           |
| `ALINA_USER_DAILY_USD`                               | `optional_runtime`     | `preview`, `production`                | No            | No           |
| `AUTH_DEBUG`                                         | `local_only`           | —                                      | Yes           | No           |
| `BACKOFFICE_PASSWORD`                                | `environment_specific` | `preview`, `production`                | Yes           | No           |
| `BACKOFFICE_SESSION_VERSION`                         | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `BLOB_COLORS_KEY`                                    | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `BLOB_CONTENT_KEY`                                   | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `BLOB_READ_WRITE_TOKEN`                              | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `CONTACT_EMAIL_TO`                                   | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `CSP_ENFORCE`                                        | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `DATA_DIR`                                           | `local_only`           | —                                      | Yes           | No           |
| `DB_SSL_CA_CERT`                                     | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `DB_SSL_REJECT_UNAUTHORIZED`                         | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `DEBUG`                                              | `local_only`           | —                                      | Yes           | No           |
| `DID_API_KEY`                                        | `local_only`           | —                                      | No            | No           |
| `DOMAIN_CONNECT_PRIVATE_KEY`                         | `optional_runtime`     | `preview`, `production`                | Yes           | No           |
| `DOMAIN_CONNECT_TRUSTED_ORIGINS`                     | `optional_runtime`     | `preview`, `production`                | Yes           | No           |
| `EMAIL_FROM`                                         | `optional_runtime`     | `development`, `preview`, `production` | No            | Yes          |
| `ENV_VAR_ENCRYPTION_KEY`                             | `shared_runtime`       | `development`, `preview`, `production` | No            | No           |
| `FIGMA_ACCESS_TOKEN`                                 | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `GENERATIONSLOGG`                                    | `local_only`           | —                                      | No            | Yes          |
| `GITHUB_APP_ID`                                      | `optional_runtime`     | `preview`, `production`                | Yes           | No           |
| `GITHUB_APP_INSTALLATION_ID`                         | `optional_runtime`     | `preview`, `production`                | Yes           | No           |
| `GITHUB_APP_PRIVATE_KEY`                             | `optional_runtime`     | `preview`, `production`                | Yes           | No           |
| `GITHUB_CLIENT_ID`                                   | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `GITHUB_CLIENT_ID_DEV`                               | `optional_runtime`     | `development`                          | Yes           | No           |
| `GITHUB_CLIENT_SECRET_DEV`                           | `optional_runtime`     | `development`                          | Yes           | No           |
| `GITHUB_REDIRECT_URI`                                | `optional_runtime`     | —                                      | Yes           | No           |
| `GITHUB_SITES_ORG`                                   | `optional_runtime`     | `preview`, `production`                | Yes           | No           |
| `GITHUB_TOKEN`                                       | `local_only`           | —                                      | No            | No           |
| `GOOGLE_CLIENT_ID`                                   | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `GOOGLE_CLIENT_ID_DEV`                               | `optional_runtime`     | `development`                          | Yes           | No           |
| `GOOGLE_CLIENT_SECRET_DEV`                           | `optional_runtime`     | `development`                          | Yes           | No           |
| `GOOGLE_REDIRECT_URI`                                | `optional_runtime`     | —                                      | Yes           | No           |
| `IMPLEMENT_UNDERSCORE_CLAW`                          | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `JWT_SECRET`                                         | `shared_runtime`       | `development`, `preview`, `production` | No            | No           |
| `KOSTNADSFRI_DAILY_FREE_BUILDS`                      | `optional_runtime`     | `preview`, `production`                | No            | No           |
| `KV_URL`                                             | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `LOOPIA_API`                                         | `optional_runtime`     | —                                      | Yes           | No           |
| `LOOPIA_API_PASSWORD`                                | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `LOOPIA_API_USER`                                    | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `LOOPIA_SE_RESELLER_TARIFF`                          | `optional_runtime`     | `preview`, `production`                | Yes           | No           |
| `LOOPIA_USER`                                        | `optional_runtime`     | —                                      | Yes           | No           |
| `MAX_GEN_LOGS`                                       | `local_only`           | —                                      | No            | No           |
| `NEXT_PHASE`                                         | `vercel_managed`       | —                                      | No            | Yes          |
| `NEXT_PUBLIC_APP_URL`                                | `environment_specific` | `preview`, `production`                | No            | No           |
| `NEXT_PUBLIC_BASE_URL`                               | `environment_specific` | `preview`, `production`                | No            | No           |
| `NEXT_PUBLIC_GOOGLE_ADS_ACCOUNT_CREATED_LABEL`       | `optional_runtime`     | `production`                           | Yes           | No           |
| `NEXT_PUBLIC_GOOGLE_ADS_BUILDER_START_LABEL`         | `optional_runtime`     | `production`                           | Yes           | No           |
| `NEXT_PUBLIC_GOOGLE_ADS_ENABLED`                     | `optional_runtime`     | `preview`                              | Yes           | No           |
| `NEXT_PUBLIC_GOOGLE_ADS_FIRST_GENERATION_LABEL`      | `optional_runtime`     | `production`                           | Yes           | No           |
| `NEXT_PUBLIC_GOOGLE_ADS_ID`                          | `optional_runtime`     | `production`                           | Yes           | No           |
| `NEXT_PUBLIC_OPENAI_ADS_ENABLED`                     | `optional_runtime`     | `preview`                              | Yes           | No           |
| `NEXT_PUBLIC_OPENAI_ADS_PIXEL_ID`                    | `optional_runtime`     | `production`                           | Yes           | No           |
| `NEXT_PUBLIC_SAJTMASKIN_PREVIEW_ORIGIN_DOMAIN`       | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `NEXT_PUBLIC_SAJTMASKIN_TIER2_PREVIEW_HOST_SUFFIXES` | `environment_specific` | `development`, `preview`, `production` | Yes           | No           |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`                 | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `NODE_ENV`                                           | `vercel_managed`       | —                                      | No            | Yes          |
| `OAUTH_ALLOWED_ORIGINS`                              | `environment_specific` | `preview`, `production`                | Yes           | No           |
| `OC_DEBUG`                                           | `optional_runtime`     | `development`, `preview`               | No            | No           |
| `OC_DEBUG_RUN_TOKEN`                                 | `optional_runtime`     | `development`, `preview`               | No            | No           |
| `OC_DEBUGG`                                          | `optional_runtime`     | `development`, `preview`               | No            | No           |
| `OC_EDIT`                                            | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `OC_REPO_READ_TOKEN`                                 | `optional_runtime`     | `development`, `preview`               | No            | No           |
| `OC_REPO_SLUG`                                       | `optional_runtime`     | `development`, `preview`               | No            | No           |
| `OPENAI_ADMIN_KEY`                                   | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `OPENAI_API_KEY`                                     | `shared_runtime`       | `development`, `preview`, `production` | No            | No           |
| `OPENAI_SERVICE_TIER`                                | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `OPENAI_WEBHOOK`                                     | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `OPENCLAW_GATEWAY_TOKEN`                             | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `OPENCLAW_GATEWAY_URL`                               | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `OPENCLAW_GUEST_DAILY_TURN_CAP`                      | `optional_runtime`     | `preview`, `production`                | No            | No           |
| `OPENCLAW_MODEL_ROUTING_ENABLED`                     | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `PIPELINE_TEST_ACCOUNT_EMAIL`                        | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `PIPELINE_TEST_ACCOUNT_PASSWORD`                     | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `POSTGRES_CONNECT_TIMEOUT_MS`                        | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `POSTGRES_POOL_IDLE_TIMEOUT_MS`                      | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `POSTGRES_POOL_MAX`                                  | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `POSTGRES_URL`                                       | `shared_runtime`       | `development`, `preview`, `production` | No            | No           |
| `POSTGRES_URL_NON_POOLING`                           | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `QUICK_KOSTNADSFRI`                                  | `optional_runtime`     | `preview`, `production`                | No            | No           |
| `REDIS_URL`                                          | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `RENDER`                                             | `local_only`           | —                                      | No            | Yes          |
| `RESEND_API_KEY`                                     | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `RUNWAY_API_KEY`                                     | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_AI_OPENING_IMAGE`                        | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_AI_OPENING_IMAGE_BUDGET_SEK`             | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_AI_OPENING_IMAGE_QUALITY`                | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_ASSIST_MODEL`                            | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_AUTO_REPAIR_BUILD_ERROR`                 | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_BLOCKING_ESLINT`                         | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_BLOCKING_ESLINT_MAX_WARNINGS`            | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_BRANDED_LIVE_URLS`                       | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_BRANDED_PILOT_ALLOWLIST`                 | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_CANONICAL_ADDRESS_CONTRACT`              | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_CONTENT_REVISION_GATE`                   | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_CONTEXT_POLICY_HEAVY_THRESHOLD`          | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_CUSTOMER_DOMAIN_WRITES`                  | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_DEFAULT_THINKING`                        | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_DEFER_EXTRA_ROUTES_ON_INIT`              | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_DEPLOY_DISABLE_AUTO_FIX`                 | `optional_runtime`     | —                                      | No            | No           |
| `SAJTMASKIN_DEV_LOG`                                 | `local_only`           | —                                      | No            | Yes          |
| `SAJTMASKIN_DISABLE_QUALITY_GATE`                    | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF`               | `environment_specific` | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_DOMAIN_PURCHASE`                         | `optional_runtime`     | `production`                           | Yes           | No           |
| `SAJTMASKIN_DOSSIER_PIPELINE`                        | `environment_specific` | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_F2_PRODUCT_POSTCHECK`                    | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_LIVE_REVIEW`                             | `environment_specific` | `preview`, `production`                | No            | Yes          |
| `SAJTMASKIN_LIVE_REVIEW_AUTO_GRANT`                  | `environment_specific` | `preview`, `production`                | No            | Yes          |
| `SAJTMASKIN_LIVE_REVIEW_PILOT_CHAT_IDS`              | `environment_specific` | `preview`                              | No            | Yes          |
| `SAJTMASKIN_LIVE_SITE_DOMAIN`                        | `environment_specific` | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_LLM_FIXER_TIMEOUT_MS`                    | `environment_specific` | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_LLM_FIXER_TIMEOUT_RETRY_MS`              | `environment_specific` | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_MATCH_ALINA_CONTEXT_MODEL`               | `environment_specific` | `preview`                              | Yes           | No           |
| `SAJTMASKIN_MATCH_ALINA_TOOLS`                       | `environment_specific` | `preview`                              | Yes           | No           |
| `SAJTMASKIN_MATCH_AUDIT_CAPABILITIES`                | `environment_specific` | `preview`                              | Yes           | No           |
| `SAJTMASKIN_MATCH_CAPABILITY_DETECTION`              | `environment_specific` | `preview`                              | Yes           | No           |
| `SAJTMASKIN_MATCH_DOMAIN_INFERENCE`                  | `environment_specific` | `preview`                              | Yes           | No           |
| `SAJTMASKIN_MATCH_FOLLOW_UP_INTENT`                  | `environment_specific` | `preview`                              | Yes           | No           |
| `SAJTMASKIN_MATCH_INTEGRATION_CONTRACTS`             | `environment_specific` | `preview`                              | Yes           | No           |
| `SAJTMASKIN_MATCH_ROUTE_PLAN`                        | `environment_specific` | `preview`                              | Yes           | No           |
| `SAJTMASKIN_MATCH_SCAFFOLD_SELECTION`                | `environment_specific` | `preview`                              | Yes           | No           |
| `SAJTMASKIN_MATCH_VARIANT_SELECTION`                 | `environment_specific` | `preview`                              | Yes           | No           |
| `SAJTMASKIN_MAX_AI_BRIEF_PROMPT_CHARS`               | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_MAX_PROMPT_HANDOFF_CHARS`                | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_MAX_SYSTEM_LENGTH`                       | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_METRICS_TOKEN`                           | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_MODEL_ANTHROPIC`                         | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_MODEL_CODEX`                             | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_MODEL_MAX`                               | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_MODEL_PREMIUM`                           | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_MODEL_PRO`                               | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_MODEL_SUPER`                             | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_MODEL_ULTRA`                             | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_MODEL_ULTRA_OPUS`                        | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_PHASE_FORCE_AUDIT_CHARS`                 | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_PHASE_FORCE_CHARS`                       | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_POSTCHECKS_SCHEDULE_ENABLED`             | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_PRE_VM_TYPECHECK`                        | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_PRE_VM_TYPECHECK_CACHE_ROOT`             | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_PREVIEW_HOST_API_KEY`                    | `environment_specific` | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_PREVIEW_HOST_BASE_URL`                   | `environment_specific` | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_PREVIEW_PREWARM`                         | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_PROMPT_DUMP`                             | `local_only`           | —                                      | No            | No           |
| `SAJTMASKIN_PROMPT_REWRITE_MODEL`                    | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_RATE_LIMIT_ALLOW_MEMORY_IN_PROD`         | `optional_runtime`     | —                                      | Yes           | No           |
| `SAJTMASKIN_REFUSE_DOSSIER_STUBS`                    | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_SANITY_ALLOW_UNRESOLVED_IMPORT_WARNINGS` | `optional_runtime`     | —                                      | Yes           | No           |
| `SAJTMASKIN_SCAFFOLD_EMBED_VS_KEYWORD_BIAS`          | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_SCAFFOLD_KEYWORD_MATCH`                  | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_SHIM_PREVIEW_DISABLED`                   | `optional_runtime`     | `preview`, `production`                | No            | No           |
| `SAJTMASKIN_SOFT_TARGET_APP_CHARS`                   | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_SOFT_TARGET_AUDIT_CHARS`                 | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_SOFT_TARGET_FOLLOWUP_CHARS`              | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_SOFT_TARGET_FREEFORM_CHARS`              | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_SOFT_TARGET_TECHNICAL_CHARS`             | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_SOFT_TARGET_TEMPLATE_CHARS`              | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_SOFT_TARGET_WIZARD_CHARS`                | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_STRICT_GENERATED_ARTIFACTS`              | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `SAJTMASKIN_STRICT_SYSTEM_PROMPT_ASSERT`             | `optional_runtime`     | —                                      | No            | No           |
| `SAJTMASKIN_TRUST_X_FORWARDED_FOR`                   | `optional_runtime`     | —                                      | No            | No           |
| `SAJTMASKIN_VERIFIER_MAX_OUTPUT_TOKENS`              | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_VERIFIER_PASS`                           | `environment_specific` | `development`, `preview`, `production` | No            | No           |
| `SAJTMASKIN_VERIFIER_SNIPPET_CHARS_PER_FILE`         | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_VERIFIER_TIMEOUT_MS`                     | `environment_specific` | `production`                           | No            | No           |
| `SAJTMASKIN_VISUAL_QA`                               | `environment_specific` | `preview`, `production`                | No            | Yes          |
| `SAJTMASKIN_WARN_SYSTEM_LENGTH`                      | `environment_specific` | `production`                           | No            | No           |
| `STORAGE_BACKEND`                                    | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `STRIPE_PRICE_POPULAR`                               | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `STRIPE_PRICE_PRO`                                   | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `STRIPE_PRICE_STARTER`                               | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `STRIPE_SECRET_KEY`                                  | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `STRIPE_WEBHOOK_SECRET`                              | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SUPERADMIN_DIAMONDS`                                | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `SUPERADMIN_EMAIL`                                   | `optional_runtime`     | `development`, `preview`, `production` | Yes           | No           |
| `TEST_USER_EMAIL`                                    | `local_only`           | —                                      | Yes           | No           |
| `TEST_USER_PASSWORD`                                 | `local_only`           | —                                      | Yes           | No           |
| `UNSPLASH_ACCESS_KEY`                                | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `UPSTASH_REDIS_REST_TOKEN`                           | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `UPSTASH_REDIS_REST_URL`                             | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `USE_RESPONSES_API`                                  | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `VERCEL_BRANCH_URL`                                  | `vercel_managed`       | —                                      | Yes           | No           |
| `VERCEL_LOG_DRAIN_ENABLED`                           | `optional_runtime`     | `production`                           | No            | No           |
| `VERCEL_LOG_DRAIN_SECRET`                            | `optional_runtime`     | `production`                           | No            | No           |
| `VERCEL_OIDC_TOKEN`                                  | `environment_specific` | `development`                          | No            | No           |
| `VERCEL_PROJECT_ID`                                  | `shared_runtime`       | `development`, `preview`, `production` | No            | No           |
| `VERCEL_TEAM_ID`                                     | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |
| `VERCEL_TOKEN`                                       | `shared_runtime`       | `development`, `preview`, `production` | No            | No           |
| `VERCEL_TOKEN_FULL`                                  | `local_only`           | —                                      | No            | No           |
| `VERCEL_WEBHOOK_SECRET`                              | `optional_runtime`     | `development`, `preview`, `production` | No            | No           |

## Dossier environment enforcement

| Dossier                | Capability             | Key                                  | Required | Enforcement       | Key-less description |
| ---------------------- | ---------------------- | ------------------------------------ | -------- | ----------------- | -------------------- |
| `calcom-booking`       | `booking`              | `NEXT_PUBLIC_CALCOM_LINK`            | Yes      | `feature-runtime` | Yes                  |
| `clerk-auth`           | `auth`                 | `CLERK_SECRET_KEY`                   | Yes      | `feature-runtime` | Yes                  |
| `clerk-auth`           | `auth`                 | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`  | Yes      | `feature-runtime` | Yes                  |
| `clerk-auth`           | `auth`                 | `NEXT_PUBLIC_CLERK_SIGN_IN_URL`      | No       | `warn-only`       | Yes                  |
| `clerk-auth`           | `auth`                 | `NEXT_PUBLIC_CLERK_SIGN_UP_URL`      | No       | `warn-only`       | Yes                  |
| `mailchimp-newsletter` | `newsletter-subscribe` | `MAILCHIMP_API_KEY`                  | Yes      | `feature-runtime` | Yes                  |
| `mailchimp-newsletter` | `newsletter-subscribe` | `MAILCHIMP_AUDIENCE_ID`              | Yes      | `feature-runtime` | Yes                  |
| `mailchimp-newsletter` | `newsletter-subscribe` | `MAILCHIMP_DC`                       | No       | `warn-only`       | Yes                  |
| `openai-chat`          | `ai-chat`              | `OPENAI_API_KEY`                     | Yes      | `feature-runtime` | Yes                  |
| `postgres-drizzle`     | `database`             | `DATABASE_URL`                       | Yes      | `feature-runtime` | Yes                  |
| `resend-contact-form`  | `contact-form`         | `CONTACT_EMAIL_TO`                   | Yes      | `feature-runtime` | Yes                  |
| `resend-contact-form`  | `contact-form`         | `EMAIL_FROM`                         | Yes      | `feature-runtime` | Yes                  |
| `resend-contact-form`  | `contact-form`         | `RESEND_API_KEY`                     | Yes      | `feature-runtime` | Yes                  |
| `stripe-checkout`      | `payments`             | `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | No       | `warn-only`       | Yes                  |
| `stripe-checkout`      | `payments`             | `STRIPE_SECRET_KEY`                  | Yes      | `feature-runtime` | Yes                  |
| `supabase-auth`        | `auth`                 | `NEXT_PUBLIC_SUPABASE_ANON_KEY`      | Yes      | `feature-runtime` | Yes                  |
| `supabase-auth`        | `auth`                 | `NEXT_PUBLIC_SUPABASE_URL`           | Yes      | `feature-runtime` | Yes                  |
| `vercel-blob-media`    | `media-storage`        | `BLOB_READ_WRITE_TOKEN`              | Yes      | `feature-runtime` | Yes                  |
| `visitor-counter`      | `analytics`            | `UPSTASH_REDIS_REST_TOKEN`           | Yes      | `feature-runtime` | Yes                  |
| `visitor-counter`      | `analytics`            | `UPSTASH_REDIS_REST_URL`             | Yes      | `feature-runtime` | Yes                  |

## Control-plane registry

This index contains 66 control-plane entries. It is a map to canonical owners, not a runtime policy layer.

| ID                                            | Type                | Canonical source                                                  | Validator                  | CI status | Runtime status  | Runtime enforced |
| --------------------------------------------- | ------------------- | ----------------------------------------------------------------- | -------------------------- | --------- | --------------- | ---------------- |
| `agent-context-policy`                        | `rule`              | `AGENTS.md`                                                       | `check:agent-context`      | `hard`    | `n/a`           | No               |
| `agent-workflow-policy`                       | `rule`              | `config/agent-workflow.json`                                      | `workflow:contract`        | `hard`    | `n/a`           | No               |
| `ai-model-pricing`                            | `policy`            | `config/ai_models/pricing.json`                                   | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `backoffice-domain-map`                       | `rule`              | `config/backoffice/domain-map.json`                               | `test:ci`                  | `hard`    | `n/a`           | No               |
| `build-spec-policy-inference`                 | `policy`            | `src/lib/gen/build-spec/policy-inference.ts`                      | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `capability-policy`                           | `policy`            | `config/capability-policy.json`                                   | `test:ci`                  | `hard`    | `declared-only` | No               |
| `community-registries`                        | `policy`            | `config/community-registries.json`                                | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `db-targets`                                  | `policy`            | `config/db-targets.json`                                          | `db:check-target`          | `hard`    | `n/a`           | No               |
| `dependabot-automerge-policy`                 | `rule`              | `config/dependabot-automerge.json`                                | `workflow:contract`        | `hard`    | `n/a`           | No               |
| `domain-pricing`                              | `policy`            | `config/domain-pricing.json`                                      | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `domain-rules`                                | `policy`            | `config/domain-rules.json`                                        | `backoffice:test`          | `hard`    | `wired`         | Yes              |
| `dossier-verbatim-policy`                     | `policy`            | `src/lib/gen/dossiers/verbatim-policy.ts`                         | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `dossier-verification-policy`                 | `policy`            | `config/dossier-verification-policy.json`                         | `dossiers:check-freshness` | `hard`    | `n/a`           | No               |
| `embeddings-blob-manifest-runtime`            | `runtime-authority` | `src/lib/gen/embeddings/embeddings-storage.ts`                    | `embeddings:ensure`        | `hard`    | `wired`         | Yes              |
| `env-policy`                                  | `policy`            | `config/env-policy.json`                                          | `env:audit`                | `manual`  | `declared-only` | No               |
| `finalize-version-policy`                     | `policy`            | `src/lib/gen/stream/finalize-version/policy.ts`                   | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `generated-site-placeholders`                 | `policy`            | `config/ai_models/40-harmless-placeholders.env.txt`               | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `generated-site-tier3-stub-placeholders`      | `policy`            | `config/ai_models/41-tier3-stub-placeholders.env.txt`             | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `local-development`                           | `policy`            | `config/local-development.json`                                   | `test:ci`                  | `hard`    | `n/a`           | No               |
| `manifest-per-tier-briefing`                  | `policy`            | `config/ai_models/manifest.json#perTierBriefing`                  | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `manifest-pre-generation-contracts`           | `policy`            | `config/ai_models/manifest.json#preGenerationContracts`           | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `manifest-quality-gate-tiers`                 | `policy`            | `config/ai_models/manifest.json#qualityGateTiers`                 | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `manifest-repair-policies`                    | `policy`            | `config/ai_models/manifest.json#repairPolicies`                   | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `naming-dictionary`                           | `policy`            | `config/naming-dictionary.json`                                   | `check:terms:contract`     | `hard`    | `n/a`           | No               |
| `openclaw-builder-prompt-tips`                | `policy`            | `data/openclaw/builder-prompt-tips.md`                            | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `openclaw-chat-context-policy`                | `policy`            | `src/lib/openclaw/chat-context-policy.ts`                         | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `orchestration-policy-helpers`                | `policy`            | `src/lib/gen/orchestrate/policy-helpers.ts`                       | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `placeholder-harmless`                        | `policy`            | `src/lib/integrations/placeholder-harmless.ts`                    | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `prompt-heuristic-tokens`                     | `policy`            | `config/prompt-heuristic-tokens.json`                             | `backoffice:test`          | `hard`    | `wired`         | Yes              |
| `server-auto-brief-policy`                    | `policy`            | `src/lib/builder/server-auto-brief-policy.ts`                     | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `server-repair-policy`                        | `policy`            | `src/lib/gen/verify/server-repair-policy.ts`                      | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `tier3-sdk-deny`                              | `policy`            | `config/integrations/tier3-sdk-deny.json`                         | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `variant-template-addenda-runtime`            | `runtime-authority` | `src/lib/gen/scaffold-variants/variant-template-addendum.ts`      | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `agent-workflow-schema`                       | `schema`            | `docs/schemas/strict/agent-workflow.schema.json`                  | `workflow:contract`        | `hard`    | `n/a`           | No               |
| `ai-models-manifest`                          | `schema`            | `config/ai_models/manifest.json`                                  | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `ai-models-manifest-jsonschema`               | `schema`            | `config/ai_models/manifest.schema.json`                           | —                          | `none`    | `n/a`           | No               |
| `backoffice-domain-map-schema`                | `schema`            | `docs/schemas/strict/backoffice-domain-map.schema.json`           | `test:ci`                  | `hard`    | `n/a`           | No               |
| `capability-policy-schema`                    | `schema`            | `docs/schemas/strict/capability-policy.schema.json`               | `test:ci`                  | `hard`    | `n/a`           | No               |
| `chat-request-schemas`                        | `runtime-authority` | `src/lib/validations/chat-schemas.ts`                             | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `control-plane-registry-schema`               | `schema`            | `docs/schemas/strict/control-plane-registry.schema.json`          | `control-plane:check`      | `hard`    | `n/a`           | No               |
| `db-health-report-schema`                     | `schema`            | `docs/schemas/strict/db-health-check-report.schema.json`          | `test:ci`                  | `hard`    | `declared-only` | No               |
| `db-performance-audit-line-schema`            | `schema`            | `docs/schemas/strict/db-perf-indexes-audit-line.schema.json`      | `test:ci`                  | `hard`    | `declared-only` | No               |
| `db-schema`                                   | `runtime-authority` | `src/lib/db/schema.ts`                                            | `db:schema-drift`          | `hard`    | `wired`         | Yes              |
| `domain-rules-schema`                         | `schema`            | `docs/schemas/strict/domain-rules.schema.json`                    | `backoffice:test`          | `hard`    | `n/a`           | No               |
| `dossier-manifest-schema`                     | `schema`            | `docs/schemas/strict/dossier.schema.json`                         | `dossiers:validate-all`    | `hard`    | `wired`         | Yes              |
| `dossier-stub-created-schema`                 | `schema`            | `docs/schemas/strict/dossier-stub-created.schema.json`            | `docs:test`                | `hard`    | `declared-only` | No               |
| `dossier-verbatim-restored-telemetry-schema`  | `schema`            | `docs/schemas/strict/dossier-verbatim-restored.schema.json`       | `test:ci`                  | `hard`    | `declared-only` | No               |
| `embeddings-blob-manifest-schema`             | `schema`            | `docs/schemas/strict/embeddings-blob-manifest.schema.json`        | `test:ci`                  | `hard`    | `n/a`           | No               |
| `env-policy-schema`                           | `schema`            | `docs/schemas/strict/env-policy.schema.json`                      | `test:ci`                  | `hard`    | `n/a`           | No               |
| `env-server-schema`                           | `runtime-authority` | `src/lib/env.ts`                                                  | `typecheck`                | `hard`    | `wired`         | Yes              |
| `image-replaced-with-placeholder-schema`      | `schema`            | `docs/schemas/strict/image-replaced-with-placeholder.schema.json` | `docs:test`                | `hard`    | `declared-only` | No               |
| `integration-manifest-schema`                 | `runtime-authority` | `src/lib/integrations/integration-manifest.ts`                    | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `llm-fixer-aborted-telemetry-schema`          | `schema`            | `docs/schemas/strict/llm-fixer-aborted.schema.json`               | `test:ci`                  | `hard`    | `declared-only` | No               |
| `llm-fixer-partial-response-telemetry-schema` | `schema`            | `docs/schemas/strict/llm-fixer-partial-response.schema.json`      | `test:ci`                  | `hard`    | `declared-only` | No               |
| `llm-repair-gate-deduped-telemetry-schema`    | `schema`            | `docs/schemas/strict/llm-repair-gate-deduped.schema.json`         | `docs:test`                | `hard`    | `declared-only` | No               |
| `plan-artifact-schema`                        | `runtime-authority` | `src/lib/gen/plan/schema.ts`                                      | `test:ci`                  | `hard`    | `wired`         | Yes              |
| `preview-session-contract-spec`               | `schema`            | `docs/schemas/strict/preview-session-contract.schema.json`        | `docs:test`                | `hard`    | `n/a`           | No               |
| `product-postcheck-telemetry-schema`          | `schema`            | `docs/schemas/strict/product-postcheck.schema.json`               | `test:ci`                  | `hard`    | `declared-only` | No               |
| `prompt-heuristic-tokens-schema`              | `schema`            | `docs/schemas/strict/prompt-heuristic-tokens.schema.json`         | `backoffice:test`          | `hard`    | `n/a`           | No               |
| `redis-health-report-schema`                  | `schema`            | `docs/schemas/strict/redis-health-check-report.schema.json`       | `test:ci`                  | `hard`    | `declared-only` | No               |
| `scaffold-manifests`                          | `runtime-authority` | `src/lib/gen/scaffolds/*/manifest.ts`                             | `scaffolds:validate`       | `hard`    | `wired`         | Yes              |
| `scaffold-variant-schema`                     | `schema`            | `docs/schemas/strict/scaffold-variant.schema.json`                | `backoffice:test`          | `hard`    | `n/a`           | No               |
| `site-aborted-telemetry-schema`               | `schema`            | `docs/schemas/strict/site-aborted.schema.json`                    | `test:ci`                  | `hard`    | `declared-only` | No               |
| `site-done-telemetry-schema`                  | `schema`            | `docs/schemas/strict/site-done-telemetry.schema.json`             | `test:ci`                  | `hard`    | `declared-only` | No               |
| `tier3-sdk-deny-schema`                       | `schema`            | `docs/schemas/strict/tier3-sdk-deny.schema.json`                  | `test:ci`                  | `hard`    | `n/a`           | No               |
| `variant-template-addenda-schema`             | `schema`            | `docs/schemas/strict/variant-template-addenda.schema.json`        | `test:ci`                  | `hard`    | `n/a`           | No               |
