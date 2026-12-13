import { dbConfigured } from "@/lib/db/client";
import {
  getQualityGateBuildBlock,
  QUALITY_GATE_BUILD_BLOCK_CODE,
  QUALITY_GATE_VERSION_REPAIR_CAP_CODE,
  qualityGateBuildBlockMessage,
  qualityGateVersionRepairCapMessage,
  type QualityGateBuildBlock,
  type QualityGateVersionRepairCap,
} from "@/lib/db/services/generation-billing";

/**
 * D04, point B: the refusal of a new build start while the account's build
 * block holds. Status 403 with `limitReached` and the text in `error` is the
 * shape the builder already shows as the server's own words (the project
 * cap's refusal, `buildApiErrorMessage`), and it closes the order for good
 * (`isDefiniteBuildRejection`). Nothing has run and nothing is charged.
 * The text promises a repair only while a stopped version still has a free
 * one (fynd F4 on #2231); `freeRepairsLeft` overrides the block's own reading.
 */
export function qualityGateBuildBlockResponse(
  block: Extract<QualityGateBuildBlock, { blocked: true }>,
  options: { freeRepairsLeft?: boolean } = {},
): Response {
  const freeRepairsLeft = options.freeRepairsLeft ?? block.freeRepairsLeft ?? false;
  return Response.json(
    {
      success: false,
      error: qualityGateBuildBlockMessage(block.reopensAt, { freeRepairsLeft }),
      code: QUALITY_GATE_BUILD_BLOCK_CODE,
      limitReached: true,
      reopensAt: block.reopensAt.toISOString(),
    },
    { status: 403 },
  );
}

/**
 * SM-200: the refusal of a repair of a version whose repair cap holds, in the
 * build block's shape (403, `limitReached`, the text in `error`), so the
 * builder shows the server's words and never retries it. Nothing has run and
 * nothing is charged; the account is not blocked.
 */
export function qualityGateVersionRepairCapResponse(
  cap: Extract<QualityGateVersionRepairCap, { capped: true }>,
): Response {
  return Response.json(
    {
      success: false,
      error: qualityGateVersionRepairCapMessage(cap.reopensAt),
      code: QUALITY_GATE_VERSION_REPAIR_CAP_CODE,
      limitReached: true,
      reopensAt: cap.reopensAt.toISOString(),
    },
    { status: 403 },
  );
}

/**
 * F07 step 2 (the coordinator's reading of points B and C, 2026-12-12, not the
 * owner's words): a paid repair the customer explicitly accepted is a new
 * order, so while the account's build block holds, the repair route refuses
 * it before any model call with the build start's answer. A free repair, a
 * repair of an open order and an ordinary repair never ask (the coordinator's
 * decision on fynd F5, #2231). Test accounts and a campaign benefit are never
 * blocked, and an unreadable block lets it run. The text says that paid
 * repairs are paused, never that this one can run (fynd F4).
 */
export async function paidRepairBuildBlockRefusal(credits: {
  user: { id: string };
  isTest: boolean;
  campaignBenefit?: unknown;
}): Promise<Response | null> {
  if (credits.isTest || credits.campaignBenefit) return null;
  const block = await readQualityGateBuildBlock(credits.user.id);
  return block.blocked ? qualityGateBuildBlockResponse(block, { freeRepairsLeft: false }) : null;
}

/**
 * The block, read fail-open: a read error never stops a build start (the
 * agent's choice). Shared by the build start (`prepareGenerationCredits`)
 * and the Deep Brief (`brief-build-block.ts`, F07 step 2).
 */
export async function readQualityGateBuildBlock(userId: string): Promise<QualityGateBuildBlock> {
  if (!dbConfigured) return { blocked: false };
  try {
    return await getQualityGateBuildBlock(userId);
  } catch (error) {
    console.error("[credits] Quality-gate build block unreadable; admitting the build:", error);
    return { blocked: false };
  }
}
