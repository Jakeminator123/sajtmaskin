/**
 * «Byggets grundval» (`/admin/grundval`): what a build chose at the start,
 * read from rows the pipeline already writes. No new storage.
 *
 * Sources per field (the query lives in `@/lib/db/services/admin-build-foundation`):
 * - scaffold, variant, hemsida/app, byggblock: the chat's FIRST
 *   `generation_telemetry` row (the init generation).
 * - säker standard (D2): `meta.interpretationFallback` on that row.
 * - miljö och commit: `meta.deployment` on that row (`readDeploymentStamp`).
 * - briefens utfall (kampanj): `meta.campaignBrief` on the campaign build's
 *   `follow_up` prompt log (#2166).
 * - planned pages: `routePlan` on that version's `preflight:summary` log.
 * - built pages: `page.*` files in that version's `files_json`.
 * - look, modellnivå, ingång: the chat's first `prompt_logs` row (`create_chat`,
 *   or for a campaign the `follow_up` its first build writes); a campaign
 *   build is recognised by its entitlement or its `kostnadsfri_draft` version.
 *
 * Everything not stored stays `null` and renders as «saknas». Nothing is inferred.
 */
import { getDesignLook } from "@/lib/builder/design-looks";
import { canonicalizeModelId, MODEL_LABELS } from "@/lib/models/catalog";

/** One chat as the query returns it. Raw JSON stays `unknown` until read here. */
export interface StoredBuildFoundation {
  chatId: string;
  chatCreatedAt: string;
  projectName: string | null;
  /** A campaign entitlement or a `kostnadsfri_draft` version points at this chat. */
  kostnadsfri: boolean;
  /** The chat's first generation_telemetry row, or null when none was written. */
  telemetry: {
    createdAt: string;
    scaffoldId: string | null;
    variantId: string | null;
    buildIntent: string | null;
    /** `meta.buildSpec` (subset persisted by `persist-telemetry.ts`). */
    buildSpec: unknown;
    /** `meta.selectedDossierIds`; the key is only written when something was chosen. */
    selectedDossierIds: unknown;
    /** `meta.interpretationFallback` (`{ reason }`); written only when the safe default applied (D2). */
    interpretationFallback: unknown;
    /** `meta.deployment` (`{ env, commit? }`); written since this field arrived. */
    deployment: unknown;
  } | null;
  /** `meta.campaignBrief` of the chat's first `follow_up` log that has one (#2166). */
  campaignBrief: unknown;
  /** The chat's first prompt log; retention keeps 200 per owner, so old ones are gone. */
  firstPromptLog: {
    modelTier: string | null;
    buildMethod: string | null;
    designTheme: string | null;
  } | null;
  /** `engine_chats.orchestration_snapshot.modelTier`: the latest round, not the start. */
  snapshotModelTier: string | null;
  /** `meta.routePlan` of the first version's preflight summary. */
  routePlan: unknown;
  /** Page file paths in the first version; null when the version is missing. */
  pagePaths: string[] | null;
}

export type BuildTarget = "Hemsida" | "App" | "Mall";

export interface BuildFoundationRow {
  chatId: string;
  createdAt: string;
  company: string | null;
  scaffoldId: string | null;
  variantId: string | null;
  look: string | null;
  target: BuildTarget | null;
  plannedRoutes: string[] | null;
  builtRoutes: string[] | null;
  /** Planned routes that have no page file in the first version. */
  missingRoutes: string[];
  /** Both counts are known and differ. */
  pagesDiffer: boolean;
  /** `null` = not recorded, `[]` = recorded as none. */
  blocks: string[] | null;
  /** Why the build's functions fell to the safe default, in plain words; `null` when they did not. */
  blocksFallback: string | null;
  modelTier: { label: string; latestOnly: boolean } | null;
  entry: string | null;
  /** «preview · c335dd252», «local»; `null` when the build did not record it. */
  deployment: string | null;
  /** Campaign builds only: whether the brief came, or why not and after how long. */
  campaignBrief: { text: string; missing: boolean } | null;
}

/**
 * `meta.selectedDossierIds` arrived with #361 (merged to preview 2026-07-02).
 * Rows from before that day can lack the key even when blocks were chosen;
 * a two-week margin covers the promote to production.
 */
export const BLOCKS_RECORDED_FROM = "2026-07-16T00:00:00.000Z";

/**
 * The prompt log carries `meta.designTheme` since e5004848f (2026-03-11); a
 * two-week margin covers the promote. Older logs without it stay «saknas».
 */
export const LOOK_RECORDED_FROM = "2026-03-25T00:00:00.000Z";

/** Page files under `app/` (optionally `src/app/`), as written in `files_json`. */
export const PAGE_FILE_PATH_PATTERN = '"path"\\s*:\\s*"((?:src/)?app/(?:[^"]*/)?page\\.(?:tsx|jsx|ts|js))"';

const TARGET_LABEL: Record<string, BuildTarget> = { website: "Hemsida", app: "App", template: "Mall" };

const ENTRY_LABEL: Record<string, string> = {
  kostnadsfri: "Kostnadsfri",
  freeform: "Fri text",
  "free-text": "Fri text",
  prompt: "Fri text",
  wizard: "Guide",
  category: "Kategori",
  audit: "Granskning",
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** `app/(site)/om/page.tsx` → `/om`; `app/page.tsx` → `/`. */
export function routeFromPageFile(filePath: string): string {
  const segments = filePath
    .replace(/^src\//, "")
    .replace(/^app\//, "")
    .split("/")
    .slice(0, -1)
    .filter((segment) => !/^\(.*\)$/.test(segment) && !segment.startsWith("@"));
  return `/${segments.join("/")}`;
}

function normalizeRoute(route: string): string {
  const trimmed = route.trim().replace(/\/+$/, "");
  return trimmed.startsWith("/") ? trimmed || "/" : `/${trimmed}`;
}

function readPlannedRoutes(routePlan: unknown): string[] | null {
  const routes = record(routePlan)?.routes;
  if (!Array.isArray(routes)) return null;
  const paths = routes.map((route) => text(record(route)?.path)).filter((path): path is string => Boolean(path));
  return [...new Set(paths.map(normalizeRoute))];
}

function readBlocks(telemetry: StoredBuildFoundation["telemetry"]): string[] | null {
  if (!telemetry) return null;
  const ids = telemetry.selectedDossierIds;
  if (Array.isArray(ids)) return ids.filter((id): id is string => typeof id === "string");
  if (ids === undefined || ids === null) {
    return Date.parse(telemetry.createdAt) >= Date.parse(BLOCKS_RECORDED_FROM) ? [] : null;
  }
  return null;
}

const FALLBACK_REASON_LABEL: Record<string, string> = {
  timeout: "tidsgränsen",
  error: "ett fel",
  unparsed: "ett oläsbart svar",
};

/**
 * Plan 2026-12-08 §5.6, D2: the interpretation did not answer, so the build
 * selected no functions of its own (only clicks). Written since this PR; an
 * older row without the key says nothing either way.
 */
function readBlocksFallback(telemetry: StoredBuildFoundation["telemetry"]): string | null {
  const reason = text(record(telemetry?.interpretationFallback)?.reason);
  if (!reason) return null;
  return `Säker standard: tolkningen svarade inte (${FALLBACK_REASON_LABEL[reason] ?? reason}), inga funktioner valdes ur texten`;
}

const DEPLOYMENT_ENVS = new Set(["production", "preview", "local"]);

/** Only the stamp's own two fields, and only in the shape it is written in. */
function readDeployment(telemetry: StoredBuildFoundation["telemetry"]): string | null {
  const stamp = record(telemetry?.deployment);
  const env = text(stamp?.env);
  if (!env || !DEPLOYMENT_ENVS.has(env)) return null;
  const commit = text(stamp?.commit);
  return commit && /^[0-9a-f]{7,40}$/.test(commit) ? `${env} · ${commit}` : env;
}

const BRIEF_MISSING_LABEL: Record<string, string> = {
  timeout: "tidsgränsen",
  aborted: "kunden avbröt",
  error: "ett fel",
};

function seconds(value: unknown): string | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? `${Math.round(value / 1000)} s` : null;
}

/**
 * #2166: the campaign's first build runs a brief under its own deadline and
 * saves the outcome. Shown for campaign builds only; one from before #2166
 * has no outcome and says «saknas».
 */
function readCampaignBrief(row: StoredBuildFoundation): BuildFoundationRow["campaignBrief"] {
  if (!row.kostnadsfri) return null;
  const outcome = record(row.campaignBrief);
  if (!outcome || typeof outcome.applied !== "boolean") return { text: "Brief: saknas", missing: true };
  const took = seconds(outcome.durationMs);
  if (outcome.applied) return { text: took ? `Brief använd (${took})` : "Brief använd", missing: false };
  const reason = text(outcome.missing);
  const limit = seconds(outcome.limitMs);
  const why = reason ? (BRIEF_MISSING_LABEL[reason] ?? reason) : "okänd orsak";
  const when = [took && `efter ${took}`, limit && `gräns ${limit}`].filter(Boolean).join(", ");
  return { text: `Brief uteblev: ${why}${when ? ` (${when})` : ""}`, missing: true };
}

function readLook(row: StoredBuildFoundation): string | null {
  const log = row.firstPromptLog;
  const value = text(log?.designTheme);
  if (!value) {
    // The builder writes `designTheme` only when a look or color was picked
    // (useCreateChat/useSendMessage), and the campaign's first build never
    // sends one. A stored log without the key therefore means Auto.
    return log && Date.parse(row.chatCreatedAt) >= Date.parse(LOOK_RECORDED_FROM) ? "Auto" : null;
  }
  if (value.toLowerCase() === "off") return "Ingen";
  // A color cluster (`violet`, `green`) is not a look; name it as what it is.
  return getDesignLook(value)?.label ?? `Färgtema ${value}`;
}

function readModelTier(row: StoredBuildFoundation): BuildFoundationRow["modelTier"] {
  const start = canonicalizeModelId(row.firstPromptLog?.modelTier);
  if (start) return { label: MODEL_LABELS[start], latestOnly: false };
  const latest = canonicalizeModelId(row.snapshotModelTier);
  return latest ? { label: MODEL_LABELS[latest], latestOnly: true } : null;
}

function readEntry(row: StoredBuildFoundation): string | null {
  if (row.kostnadsfri) return ENTRY_LABEL.kostnadsfri;
  const method = text(row.firstPromptLog?.buildMethod);
  return method ? (ENTRY_LABEL[method] ?? method) : null;
}

export function toBuildFoundationRow(row: StoredBuildFoundation): BuildFoundationRow {
  const telemetry = row.telemetry;
  const buildSpec = record(telemetry?.buildSpec);
  const initChoices = record(buildSpec?.initBuildChoices);
  const intent = text(telemetry?.buildIntent) ?? text(initChoices?.buildIntent);
  const plannedRoutes = readPlannedRoutes(row.routePlan);
  const builtRoutes = row.pagePaths ? [...new Set(row.pagePaths.map(routeFromPageFile))].sort() : null;
  const built = new Set(builtRoutes ?? []);
  return {
    chatId: row.chatId,
    createdAt: row.chatCreatedAt,
    company: text(row.projectName),
    scaffoldId: text(telemetry?.scaffoldId) ?? text(buildSpec?.scaffoldId),
    variantId: text(telemetry?.variantId),
    look: readLook(row),
    target: intent ? (TARGET_LABEL[intent] ?? null) : null,
    plannedRoutes,
    builtRoutes,
    missingRoutes: plannedRoutes && builtRoutes ? plannedRoutes.filter((route) => !built.has(route)) : [],
    pagesDiffer: plannedRoutes !== null && builtRoutes !== null && plannedRoutes.length !== builtRoutes.length,
    blocks: readBlocks(telemetry),
    blocksFallback: readBlocksFallback(telemetry),
    modelTier: readModelTier(row),
    entry: readEntry(row),
    deployment: readDeployment(telemetry),
    campaignBrief: readCampaignBrief(row),
  };
}
