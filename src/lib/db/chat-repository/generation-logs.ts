import { db } from "../client";
import { engineGenerationLogs } from "../schema";
import { eq } from "drizzle-orm";
import type { GenerationLog } from "./types";
import { uuid, toRow } from "./internal";

/**
 * Prefix of `error_message` on the failed row of a turn that failed because
 * of us, not the customer (`isOurFault` in `provider-error-messages.ts`,
 * written once per turn by `generation-stream.ts`). The campaign's free-build
 * guard (`kostnadsfri-free-build-guard.ts`) leaves those turns out of the
 * three failed attempts and out of the day's cap (Jakobs beslut 2026-12-10).
 */
export const OUR_FAULT_LOG_PREFIX = "[our fault] ";

export async function logGeneration(
  chatId: string,
  model: string,
  tokens: { prompt?: number; completion?: number },
  durationMs: number,
  success: boolean,
  error?: string,
): Promise<GenerationLog> {
  const id = uuid();
  await db.insert(engineGenerationLogs).values({
    id,
    chatId,
    model,
    promptTokens: tokens.prompt ?? null,
    completionTokens: tokens.completion ?? null,
    durationMs,
    success,
    errorMessage: error ?? null,
  });
  const rows = await db
    .select()
    .from(engineGenerationLogs)
    .where(eq(engineGenerationLogs.id, id))
    .limit(1);
  return toRow(rows[0]) as unknown as GenerationLog;
}
