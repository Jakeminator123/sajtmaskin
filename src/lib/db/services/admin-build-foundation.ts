import { sql, type SQL } from "drizzle-orm";
import { PAGE_FILE_PATH_PATTERN, type StoredBuildFoundation } from "@/lib/atlas/build-foundation";
import { db } from "@/lib/db/client";
import { assertDbConfigured } from "./shared";

/**
 * Read side of «Byggets grundval» (`/admin/grundval`). Only SELECT, no
 * migration: every value comes from rows the pipeline already writes (see
 * `@/lib/atlas/build-foundation`). No user, e-mail or prompt text is selected;
 * the project name is the only free text.
 */

export const BUILD_FOUNDATION_PAGE_SIZE = 25;

/** Chat ids are nanoid/uuid-like; anything else is not looked up. */
export function normalizeChatIdQuery(value: unknown): string | null {
  const id = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9_-]{4,100}$/.test(id) ? id : null;
}

type Rows = Array<Record<string, unknown>>;

function rowsOf(result: unknown): Rows {
  return (result as { rows?: Rows }).rows ?? [];
}

function toIso(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function selectFoundations(where: SQL, limit: number, offset: number): SQL {
  return sql`
    SELECT
      c.id AS chat_id,
      c.created_at AS chat_created_at,
      c.orchestration_snapshot->>'modelTier' AS snapshot_model_tier,
      p.name AS project_name,
      (
        EXISTS (SELECT 1 FROM kostnadsfri_campaign_entitlements e WHERE e.initial_chat_id = c.id)
        OR EXISTS (SELECT 1 FROM engine_versions d WHERE d.chat_id = c.id AND d.edit_kind = 'kostnadsfri_draft')
      ) AS kostnadsfri,
      t.created_at AS telemetry_created_at,
      t.scaffold_id,
      t.variant_id,
      t.build_intent,
      t.meta->'buildSpec' AS build_spec,
      t.meta->'selectedDossierIds' AS selected_dossier_ids,
      t.meta->'interpretationFallback' AS interpretation_fallback,
      t.meta->'deployment' AS deployment,
      cb.campaign_brief,
      pl.model_tier AS prompt_model_tier,
      pl.build_method AS prompt_build_method,
      -- Same order as extractDesignThemePresetFromMeta: designTheme wins.
      coalesce(nullif(btrim(pl.meta->>'designTheme'), ''), pl.meta->>'designThemePreset') AS prompt_design_theme,
      (pl.id IS NOT NULL) AS has_prompt_log,
      rp.route_plan,
      pages.page_paths
    FROM engine_chats c
    LEFT JOIN app_projects p ON p.id = c.project_id
    LEFT JOIN LATERAL (
      SELECT gt.created_at, gt.version_id, gt.scaffold_id, gt.variant_id, gt.build_intent, gt.meta
      FROM generation_telemetry gt
      WHERE gt.chat_id = c.id
      ORDER BY gt.created_at ASC
      LIMIT 1
    ) t ON true
    LEFT JOIN LATERAL (
      SELECT l.id, l.model_tier, l.build_method, l.meta
      FROM prompt_logs l
      WHERE l.chat_id = c.id
      ORDER BY l.created_at ASC
      LIMIT 1
    ) pl ON true
    -- The campaign's first build saves its brief outcome on its follow_up log
    -- (#2166). Read it from that row, not from whichever log came first.
    LEFT JOIN LATERAL (
      SELECT l.meta->'campaignBrief' AS campaign_brief
      FROM prompt_logs l
      WHERE l.chat_id = c.id AND l.event = 'follow_up' AND l.meta->'campaignBrief' IS NOT NULL
      ORDER BY l.created_at ASC
      LIMIT 1
    ) cb ON true
    LEFT JOIN LATERAL (
      SELECT el.meta->'routePlan' AS route_plan
      FROM engine_version_error_logs el
      WHERE el.version_id = t.version_id AND el.category = 'preflight:summary'
      ORDER BY el.created_at ASC
      LIMIT 1
    ) rp ON true
    LEFT JOIN LATERAL (
      SELECT ARRAY(
        SELECT DISTINCT m[1] FROM regexp_matches(v.files_json, ${PAGE_FILE_PATH_PATTERN}, 'g') AS m
      ) AS page_paths
      FROM engine_versions v
      WHERE v.id = t.version_id
    ) pages ON true
    WHERE ${where}
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT ${limit} OFFSET ${offset}
  `;
}

function toStored(row: Record<string, unknown>): StoredBuildFoundation {
  return {
    chatId: String(row.chat_id),
    chatCreatedAt: toIso(row.chat_created_at),
    projectName: str(row.project_name),
    kostnadsfri: row.kostnadsfri === true,
    telemetry:
      row.telemetry_created_at === null || row.telemetry_created_at === undefined
        ? null
        : {
            createdAt: toIso(row.telemetry_created_at),
            scaffoldId: str(row.scaffold_id),
            variantId: str(row.variant_id),
            buildIntent: str(row.build_intent),
            buildSpec: row.build_spec ?? null,
            selectedDossierIds: row.selected_dossier_ids ?? null,
            interpretationFallback: row.interpretation_fallback ?? null,
            deployment: row.deployment ?? null,
          },
    campaignBrief: row.campaign_brief ?? null,
    firstPromptLog: row.has_prompt_log
      ? {
          modelTier: str(row.prompt_model_tier),
          buildMethod: str(row.prompt_build_method),
          designTheme: str(row.prompt_design_theme),
        }
      : null,
    snapshotModelTier: str(row.snapshot_model_tier),
    routePlan: row.route_plan ?? null,
    pagePaths: Array.isArray(row.page_paths) ? row.page_paths.filter((p): p is string => typeof p === "string") : null,
  };
}

/** Newest builds first. `hasMore` comes from fetching one extra row. */
export async function listBuildFoundations(
  page: number,
): Promise<{ rows: StoredBuildFoundation[]; hasMore: boolean }> {
  assertDbConfigured();
  const safePage = Number.isInteger(page) && page > 0 ? page : 1;
  const result = await db.execute(
    selectFoundations(sql`true`, BUILD_FOUNDATION_PAGE_SIZE + 1, (safePage - 1) * BUILD_FOUNDATION_PAGE_SIZE),
  );
  const rows = rowsOf(result).map(toStored);
  return { rows: rows.slice(0, BUILD_FOUNDATION_PAGE_SIZE), hasMore: rows.length > BUILD_FOUNDATION_PAGE_SIZE };
}

export async function getBuildFoundation(chatId: string): Promise<StoredBuildFoundation | null> {
  assertDbConfigured();
  const result = await db.execute(selectFoundations(sql`c.id = ${chatId}`, 1, 0));
  const row = rowsOf(result)[0];
  return row ? toStored(row) : null;
}
