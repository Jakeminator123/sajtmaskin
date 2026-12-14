import { randomUUID } from "node:crypto";

import { prepareCredits, type PreparedCredits } from "./server";
import { accountBuildBlockResponse, readAccountBuildBlock, readOurCostBuildBlock } from "./quality-gate-build-block";
import { dbConfigured } from "@/lib/db/client";
import { getLlmUsageContext } from "@/lib/observability/llm-usage";
import { settlePendingQualityGateStops } from "@/lib/db/services/generation-billing";
import {
  acquireUserGenerationLock,
  chatGenerationLockFailureResponse,
  releaseChatGenerationLock,
  type ChatGenerationLock,
} from "@/lib/gen/stream/generation-lock";
import { generationAbortSignal } from "@/lib/gen/stream/generation-work";

export { qualityGateBuildBlockResponse } from "./quality-gate-build-block";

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
 * quality-gate build block holds (D04, point B) or the cap on orders that
 * ended without a version at cost 0 holds (F07 step 5), read under the lease
 * so two starts see the same count. Test accounts and a campaign benefit are
 * never blocked: campaign paths keep their own rules.
 *
 * `admission.ourCostBuildBlock` (B1 on #2290, the coordinator's choice (a)):
 * the caller starts a build (first build or follow-up), not a paid repair the
 * customer accepted. It is then refused with 409 `our_cost_retry_limit` while
 * the guard on our cost holds for the account's stops on our install tooling
 * (`admitOurCostBuildStart`), after the caps and under the same lease.
 */
export async function prepareGenerationCredits(
  req: Request,
  action: "prompt.create" | "prompt.refine",
  context: Parameters<typeof prepareCredits>[2],
  options: Parameters<typeof prepareCredits>[3],
  admission: { qualityGateBuildBlock?: boolean; ourCostBuildBlock?: boolean } = {},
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
      const block = await readAccountBuildBlock(current.user.id);
      if (block) return { ok: false, cost: current.cost, response: accountBuildBlockResponse(block) };
    }
    if (admission.ourCostBuildBlock && !current.isTest && !current.campaignBenefit) {
      const refused = await readOurCostBuildBlock({
        userId: current.user.id,
        chatId: options?.campaignChatId ?? null,
        runKey: getLlmUsageContext().claimKey ?? `build-start:${randomUUID()}`,
      });
      if (refused) return { ok: false, cost: current.cost, response: refused };
    }
    admitted = true;
    return { ...current, generationLock: lease.lock };
  } finally {
    if (!admitted) await releaseChatGenerationLock(lease.lock);
  }
}
