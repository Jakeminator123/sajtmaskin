/**
 * The OpenAI service tier every text call is sent on.
 *
 * A request without `service_tier` is processed on the OpenAI project's own
 * setting (`auto`). That setting is outside the code: it has run on Fast, and
 * Fast costs twice the standard price. Since 2026-12-11 `llm_usage.cost_microusd`
 * and the customer markup follow the tier the response reports, so the tier
 * sets the customer's price too. So the app always says which tier it wants.
 *
 * The tier comes from, in order: `OPENAI_SERVICE_TIER` when it holds a valid
 * value (an override for every call, everywhere), the workload's `serviceTier`
 * in `config/ai_models/manifest.json` when the process runs on a Vercel
 * preview or production deployment, then `default`. So locally (`next dev`,
 * scripts, eval, a Development env file pulled from Vercel) every call goes
 * on the standard tier unless `OPENAI_SERVICE_TIER` says otherwise (owner
 * decision 2026-12-11: Fast only on preview and production). Values:
 * `default` (standard), `auto` (the project setting), `flex` or `priority`
 * (Fast, about twice the standard price). Anything else counts as missing.
 *
 * The fetch wrapper below knows no workload, so it adds the env tier (or
 * `default`). A call that belongs to a manifest workload sets its own tier
 * through `@/lib/ai-models/workload-reasoning`, and the wrapper keeps it.
 *
 * Both SDKs get the tier through one fetch wrapper: the AI SDK provider in
 * `createProviderLanguageModel` (`@/lib/gen/models`) and the raw OpenAI
 * client in `@/lib/openai/client`. It touches only JSON POST bodies for
 * Responses and Chat Completions; embeddings and audio have no tier. A
 * `service_tier` the caller set itself is kept.
 */

export const OPENAI_SERVICE_TIERS = ["default", "auto", "flex", "priority"] as const;
export type OpenAIServiceTier = (typeof OPENAI_SERVICE_TIERS)[number];

export const DEFAULT_OPENAI_SERVICE_TIER: OpenAIServiceTier = "default";

export function parseOpenAIServiceTier(value: unknown): OpenAIServiceTier | null {
  if (typeof value !== "string") return null;
  const raw = value.trim().toLowerCase();
  return (OPENAI_SERVICE_TIERS as readonly string[]).includes(raw)
    ? (raw as OpenAIServiceTier)
    : null;
}

/**
 * True on Vercel's preview and production deployments, read from `VERCEL_ENV`
 * like `readDeploymentStamp`. False without it, and for `development` (a
 * Development env file pulled from Vercel carries `VERCEL_ENV=development`).
 */
export function isVercelPreviewOrProduction(env: Record<string, string | undefined>): boolean {
  const vercelEnv = env.VERCEL_ENV?.trim().toLowerCase();
  return vercelEnv === "preview" || vercelEnv === "production";
}

/**
 * The tier to send: a valid `OPENAI_SERVICE_TIER` wins, then `workloadTier`
 * (the manifest's `serviceTier` for the call's workload) on a Vercel preview
 * or production deployment, then `default`.
 */
export function resolveOpenAIServiceTier(
  env: Record<string, string | undefined> = process.env,
  workloadTier?: string | null,
): OpenAIServiceTier {
  return (
    parseOpenAIServiceTier(env.OPENAI_SERVICE_TIER) ??
    (isVercelPreviewOrProduction(env) ? parseOpenAIServiceTier(workloadTier) : null) ??
    DEFAULT_OPENAI_SERVICE_TIER
  );
}

const TIERED_PATH_RE = /\/(?:responses|chat\/completions)$/;

function requestPath(input: string | URL | Request): string | null {
  if (typeof input !== "string" && !(input instanceof URL)) return null;
  try {
    return new URL(String(input)).pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** The JSON body with `service_tier` added, or null when it should go as is. */
export function withServiceTierInBody(
  body: string,
  tier: OpenAIServiceTier = resolveOpenAIServiceTier(),
): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  if ("service_tier" in parsed && (parsed as { service_tier?: unknown }).service_tier != null) {
    return null;
  }
  return JSON.stringify({ ...parsed, service_tier: tier });
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Wraps a fetch so POSTs to `/responses` and `/chat/completions` carry the
 * service tier. Pass it as `fetch` to `createOpenAI` or `new OpenAI`.
 */
export function withOpenAIServiceTier(baseFetch?: FetchLike): FetchLike {
  return (input, init) => {
    const doFetch = baseFetch ?? globalThis.fetch;
    const path = requestPath(input);
    if (
      !init ||
      typeof init.body !== "string" ||
      (init.method ?? "GET").toUpperCase() !== "POST" ||
      !path ||
      !TIERED_PATH_RE.test(path)
    ) {
      return doFetch(input, init);
    }
    const body = withServiceTierInBody(init.body);
    return doFetch(input, body === null ? init : { ...init, body });
  };
}
