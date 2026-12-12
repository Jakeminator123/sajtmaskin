import { dbConfigured } from "@/lib/db/client";
import {
  getQualityGateBuildBlock,
  QUALITY_GATE_BUILD_BLOCK_CODE,
  qualityGateBuildBlockMessage,
  type QualityGateBuildBlock,
} from "@/lib/db/services/generation-billing";

/**
 * D04, point B: the refusal of a new build start while the account's build
 * block holds. Status 403 with `limitReached` and the text in `error` is the
 * shape the builder already shows as the server's own words (the project
 * cap's refusal, `buildApiErrorMessage`), and it closes the order for good
 * (`isDefiniteBuildRejection`). Nothing has run and nothing is charged.
 */
export function qualityGateBuildBlockResponse(block: Extract<QualityGateBuildBlock, { blocked: true }>): Response {
  return Response.json(
    {
      success: false,
      error: qualityGateBuildBlockMessage(block.reopensAt),
      code: QUALITY_GATE_BUILD_BLOCK_CODE,
      limitReached: true,
      reopensAt: block.reopensAt.toISOString(),
    },
    { status: 403 },
  );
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
