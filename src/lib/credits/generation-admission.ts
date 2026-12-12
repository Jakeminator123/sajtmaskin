import { prepareCredits, type PreparedCredits } from "./server";
import { dbConfigured } from "@/lib/db/client";
import {
  getQualityGateBuildBlock,
  QUALITY_GATE_BUILD_BLOCK_CODE,
  qualityGateBuildBlockMessage,
  settlePendingQualityGateStops,
  type QualityGateBuildBlock,
} from "@/lib/db/services/generation-billing";
import {
  acquireUserGenerationLock,
  chatGenerationLockFailureResponse,
  releaseChatGenerationLock,
  type ChatGenerationLock,
} from "@/lib/gen/stream/generation-lock";
import { generationAbortSignal } from "@/lib/gen/stream/generation-work";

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

/** The block, read fail-open: a read error never stops a build start (the agent's choice). */
async function readQualityGateBuildBlock(userId: string): Promise<QualityGateBuildBlock> {
  if (!dbConfigured) return { blocked: false };
  try {
    return await getQualityGateBuildBlock(userId);
  } catch (error) {
    console.error("[credits] Quality-gate build block unreadable; admitting the build:", error);
    return { blocked: false };
  }
}

/**
 * Preliminary eligibility identifies the authenticated account. The durable
 * account lease then serializes every create/follow-up and eligibility is read
 * AGAIN under that lease, before any provider or prewarm work is started.
 * This is concurrency admission, not an actual-provider-cost reservation.
 *
 * Admission is given up when the build's own signal has fired. A build with
 * an order id runs on when its customer leaves (H24), so a tab closed in the
 * moment before admission must not drop the order; a build without one still
 * stops with its client.
 *
 * `admission.qualityGateBuildBlock`: the caller starts a new build order (not
 * a repair the server verified, not the plan dialog). It is then refused while the account's
 * quality-gate build block holds (D04, point B), read under the lease so two
 * starts see the same count. Test accounts and a campaign benefit are never
 * blocked: campaign paths keep their own rules.
 */
export async function prepareGenerationCredits(
  req: Request,
  action: "prompt.create" | "prompt.refine",
  context: Parameters<typeof prepareCredits>[2],
  options: Parameters<typeof prepareCredits>[3],
  admission: { qualityGateBuildBlock?: boolean } = {},
): Promise<
  | (PreparedCredits & { ok: true; generationLock: ChatGenerationLock })
  | (PreparedCredits & { ok: false })
> {
  const preliminary = await prepareCredits(req, action, context, options);
  if (!preliminary.ok) return preliminary;
  const stopped = generationAbortSignal(req);
  if (stopped.aborted) {
    return { ok: false, cost: preliminary.cost, response: new Response(null, { status: 499 }) };
  }
  const lease = await acquireUserGenerationLock(preliminary.user.id);
  if (lease.status !== "acquired") {
    return {
      ok: false,
      cost: preliminary.cost,
      response: chatGenerationLockFailureResponse(lease.status, { scope: "user" }),
    };
  }
  let admitted = false;
  try {
    // D04, point D (fynd F5a on #2210): a refund whose settlement never
    // finished is made now, before the balance is read again. Never blocks the start.
    if (dbConfigured && !preliminary.isTest) {
      await settlePendingQualityGateStops(preliminary.user.id).catch((error: unknown) =>
        console.error("[credits] Quality-gate stop catch-up failed; starting the build:", error));
    }
    const current = await prepareCredits(req, action, context, options);
    if (!current.ok) return current;
    if (stopped.aborted) {
      return { ok: false, cost: current.cost, response: new Response(null, { status: 499 }) };
    }
    if (current.user.id !== preliminary.user.id) {
      return {
        ok: false,
        cost: current.cost,
        response: chatGenerationLockFailureResponse("unavailable"),
      };
    }
    if (admission.qualityGateBuildBlock && !current.isTest && !current.campaignBenefit) {
      const block = await readQualityGateBuildBlock(current.user.id);
      if (block.blocked) return { ok: false, cost: current.cost, response: qualityGateBuildBlockResponse(block) };
    }
    admitted = true;
    return { ...current, generationLock: lease.lock };
  } finally {
    if (!admitted) await releaseChatGenerationLock(lease.lock);
  }
}
