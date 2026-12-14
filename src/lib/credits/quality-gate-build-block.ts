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
import {
  getUnbilledOrderBuildBlock,
  UNBILLED_ORDER_BUILD_BLOCK_CODE,
  REPEATED_ORDER_BUILD_BLOCK_CODE,
  unbilledOrderBuildBlockMessage,
  repeatedOrderBuildBlockMessage,
  type UnbilledOrderBuildBlock,
} from "@/lib/db/services/unbilled-order-block";
import {
  admitOurCostBuildStart,
  OUR_COST_GUARD_CODE,
  ourCostGuardMessage,
  type OurCostGuardRefusal,
} from "@/lib/db/services/our-cost-guard";

/**
 * The account's build block from either cap: the quality gate's rejected
 * orders (D04, point B) or the orders that ended without a version at cost 0
 * (F07 step 5, `unbilled-order-block.ts`). The two are counted separately and
 * never added together; they refuse the same starts with the same 403 shape.
 */
export type AccountBuildBlock =
  | Extract<QualityGateBuildBlock, { blocked: true }>
  | Extract<UnbilledOrderBuildBlock, { blocked: true }>;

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
 * F07 step 5: the refusal of a start while either cap holds, in the build
 * block's shape. The unbilled-order cap of five, and the cap of ten for
 * endings the customer can repeat (`SM-214`), each have their own `code` and text; the
 * client keys on `limitReached` and shows `error`, so it needs no new surface.
 * `freeRepairsLeft` applies to the quality-gate text only: the unbilled-order
 * text always says that new builds and paid repairs wait.
 */
export function accountBuildBlockResponse(
  block: AccountBuildBlock,
  options: { freeRepairsLeft?: boolean } = {},
): Response {
  if ("kind" in block) {
    const ten = block.kind === "repeated_orders";
    return Response.json(
      {
        success: false,
        error: ten ? repeatedOrderBuildBlockMessage(block.reopensAt) : unbilledOrderBuildBlockMessage(block.reopensAt),
        code: ten ? REPEATED_ORDER_BUILD_BLOCK_CODE : UNBILLED_ORDER_BUILD_BLOCK_CODE,
        limitReached: true,
        reopensAt: block.reopensAt.toISOString(),
      },
      { status: 403 },
    );
  }
  return qualityGateBuildBlockResponse(block, options);
}

/**
 * B1 on #2290 (the coordinator's choice (a)): the guard on our cost refuses a
 * new build start after the account's stops on our install tooling. 409 with
 * the guard's code (also as `reason`, so the builder closes the order for good:
 * `isDefiniteBuildRejection`), `limitReached` and the text in `error`, so the
 * builder shows the server's words with no new surface. Nothing has run and
 * nothing is charged.
 */
export function ourCostBuildBlockResponse(refusal: OurCostGuardRefusal): Response {
  return Response.json(
    {
      success: false,
      error: ourCostGuardMessage(refusal),
      code: OUR_COST_GUARD_CODE,
      reason: OUR_COST_GUARD_CODE,
      limitReached: true,
      retryable: false,
      reopensAt: refusal.reopensAt.toISOString(),
    },
    { status: 409 },
  );
}

/**
 * B1 on #2290: the guard's build-start refusal, as a response, or null. Asked
 * only for a build start (never a paid repair, an edit or a quick edit); a
 * test account and a campaign benefit are never refused, as for the caps.
 */
export async function readOurCostBuildBlock(input: {
  userId: string;
  chatId: string | null;
  runKey: string;
}): Promise<Response | null> {
  if (!dbConfigured) return null;
  const refusal = await admitOurCostBuildStart(input);
  return refusal ? ourCostBuildBlockResponse(refusal) : null;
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
 * repairs are paused, never that this one can run (fynd F4). F07 step 5: the
 * unbilled-order cap refuses it the same way.
 */
export async function paidRepairBuildBlockRefusal(credits: {
  user: { id: string };
  isTest: boolean;
  campaignBenefit?: unknown;
}): Promise<Response | null> {
  if (credits.isTest || credits.campaignBenefit) return null;
  const block = await readAccountBuildBlock(credits.user.id);
  return block ? accountBuildBlockResponse(block, { freeRepairsLeft: false }) : null;
}

/**
 * The account's block from either cap, each read fail-open: a read error
 * never stops a build start (the agent's choice). The quality-gate block is
 * read first and wins when both hold. Shared by the build start
 * (`prepareGenerationCredits`), the Deep Brief (`brief-build-block.ts`) and
 * the explicitly paid repair (`paidRepairBuildBlockRefusal`).
 */
export async function readAccountBuildBlock(userId: string): Promise<AccountBuildBlock | null> {
  const quality = await readQualityGateBuildBlock(userId);
  if (quality.blocked) return quality;
  const unbilled = await readUnbilledOrderBuildBlock(userId);
  return unbilled.blocked ? unbilled : null;
}

/** The quality-gate block, read fail-open. */
export async function readQualityGateBuildBlock(userId: string): Promise<QualityGateBuildBlock> {
  if (!dbConfigured) return { blocked: false };
  try {
    return await getQualityGateBuildBlock(userId);
  } catch (error) {
    console.error("[credits] Quality-gate build block unreadable; admitting the build:", error);
    return { blocked: false };
  }
}

/** F07 step 5: the unbilled-order cap, read fail-open like the quality-gate block. */
export async function readUnbilledOrderBuildBlock(userId: string): Promise<UnbilledOrderBuildBlock> {
  if (!dbConfigured) return { blocked: false };
  try {
    return await getUnbilledOrderBuildBlock(userId);
  } catch (error) {
    console.error("[credits] Unbilled-order build block unreadable; admitting the build:", error);
    return { blocked: false };
  }
}
