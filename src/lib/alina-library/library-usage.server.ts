/**
 * One `llm_usage` row per gateway round of a library turn, as Sajtmaskin's own
 * cost. Follows `recordOpenClawChatTurn` (lane price model, restored cache
 * writes, `retainWithoutTokens`), but the row belongs to no customer project:
 * no chat, no `version_id` (generation billing charges rows by version) and no
 * claim key. Fire-and-forget: recording never fails the turn.
 */
import { recordLlmUsage } from "@/lib/observability/llm-usage";
import { restoreGatewayCacheWrites } from "@/lib/openclaw/gateway-usage";
import type { LibraryLane } from "./contract";

export const LIBRARY_USAGE_WORKLOAD = "alina_library_lab";

/**
 * The provider model each lane is priced as. Mirrors
 * `OPENCLAW_LANE_PRICE_MODELS` in `src/lib/openclaw/model-routing.ts` (the
 * defaults in `infra/openclaw/generate-config.mjs`); keep them in step.
 */
export const LIBRARY_LANE_PRICE_MODELS: Readonly<Record<LibraryLane, string>> = {
  strong: "gpt-6.2-astra",
  balanced: "gpt-6.2-sol",
  fast: "gpt-6.2-sol",
};

export interface LibraryUsageRound {
  lane: LibraryLane;
  /** The gateway agent (`openclaw:<agent>`). */
  model: string;
  usage: Record<string, unknown> | null;
  durationMs: number;
  ok: boolean;
  errorCode?: string | null;
  /** The admin who asked, for attribution only. */
  userId: string | null;
  conversationId: string;
  round: number;
  toolCalls: number;
}

function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Prompt and completion tokens of one round, with the gateway's cache writes restored. */
export function libraryRoundTokens(usage: Record<string, unknown> | null): { prompt: number; completion: number } {
  const restored = restoreGatewayCacheWrites(usage);
  return {
    prompt: tokenCount(restored?.prompt_tokens) ?? 0,
    completion: tokenCount(restored?.completion_tokens) ?? 0,
  };
}

export function recordLibraryUsageRound(round: LibraryUsageRound): void {
  try {
    const priceModel = LIBRARY_LANE_PRICE_MODELS[round.lane];
    const gatewayTotal = tokenCount(round.usage?.total_tokens);
    recordLlmUsage({
      phase: "openclaw",
      workload: LIBRARY_USAGE_WORKLOAD,
      model: round.model,
      priceModel,
      usage: restoreGatewayCacheWrites(round.usage) ?? undefined,
      retainWithoutTokens: true,
      userId: round.userId,
      chatId: null,
      versionId: null,
      sessionId: null,
      durationMs: round.durationMs,
      ok: round.ok,
      errorCode: round.errorCode ?? null,
      meta: {
        surface: LIBRARY_USAGE_WORKLOAD,
        ownCost: true,
        lane: round.lane,
        priceModel,
        round: round.round,
        toolCalls: round.toolCalls,
        conversationId: round.conversationId,
        usageReported: Boolean(round.usage),
        ...(gatewayTotal !== null && { gatewayTotalTokens: gatewayTotal }),
      },
    });
  } catch (error) {
    console.warn(
      "[alina-library/usage] Kunde inte logga rundan:",
      error instanceof Error ? error.message : error,
    );
  }
}
