import type { prepareCredits } from "@/lib/credits/server";
import { isQuickBuilderCampaignPhase } from "@/lib/kostnadsfri/quick-builder-campaign";

type CreditCheck = Awaited<ReturnType<typeof prepareCredits>> & { ok: true };

export type GenerationChargeTarget = {
  chatId: string;
  versionId: string;
  campaignGenerationEligible?: boolean;
};

export type CommitCreditsOnceOptions = {
  /** Exact receipt from the separate client brief request, not a session/time heuristic. */
  briefUsageClaimKey?: string | null;
  /**
   * Targetless work such as plan mode has no version ledger to settle later.
   * Recheck the locked balance at commit time and reject a raced overdraft
   * before the stream emits `done`.
   */
  rejectIfNegativeFixedCommit?: boolean;
};

/**
 * Wraps a credit check's commit function so it can only fire once.
 * Both the create-chat and follow-up handlers use this exact pattern.
 */
export function createCommitCreditsOnce(
  creditCheck: CreditCheck,
  options: CommitCreditsOnceOptions = {},
) {
  let charged = false;
  return async (target?: GenerationChargeTarget) => {
    if (target && isQuickBuilderCampaignPhase(creditCheck.campaignBenefit?.phase) && !target.campaignGenerationEligible) {
      throw new Error("Versionen blev inte klar för förhandsvisning. Ingen gratistur har förbrukats.");
    }
    if (charged) return;
    charged = true;
    if (target) {
      const { attachVersionToPendingUsageAsync, getLlmUsageContext } =
        await import("@/lib/observability/llm-usage");
      const { establishGenerationBilling, reattributeGenerationBillingUsage, settleGenerationBilling } =
        await import("@/lib/db/services/generation-billing");
      const claimKey = getLlmUsageContext().claimKey;
      const briefClaimKey = options.briefUsageClaimKey?.trim();

      // Finalize owns the first durable completion marker. It is the only
      // billing write that must succeed before the client may see `done`.
      // Attribution and settlement may degrade to the persisted admin retry.
      let markerError: unknown = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          await establishGenerationBilling({
            chatId: target.chatId,
            versionId: target.versionId,
            userId: creditCheck.user.id,
            isTest: creditCheck.isTest,
            claimKey,
            ...(briefClaimKey ? { claimKeys: [briefClaimKey] } : {}),
            ...(creditCheck.campaignBenefit
              ? {
                  campaignEntitlementId: creditCheck.campaignBenefit.entitlementId,
                  campaignPhase: creditCheck.campaignBenefit.phase,
                }
              : {}),
            // Hög och Extra hög får aldrig kontots gratisgenerering (H03), även
            // om avräkningen annars hade gett den till första versionen.
            ...(creditCheck.campaignProject || creditCheck.freeGenerationTierAllowed === false
              ? { freeGenerationEligible: false }
              : {}),
          });
          markerError = null;
          break;
        } catch (error) {
          markerError = error;
        }
      }
      if (markerError) {
        console.error("[generation-billing] Kunde inte spara completion-markören:", markerError);
        throw markerError;
      }

      try {
        await attachVersionToPendingUsageAsync(target.chatId, target.versionId, claimKey);
        if (briefClaimKey) {
          await reattributeGenerationBillingUsage({
            chatId: target.chatId,
            versionId: target.versionId,
            claimKeys: [claimKey, briefClaimKey],
          });
        }
      } catch (attachmentError) {
        // Do not settle a partial snapshot. The pending marker retains the
        // claim key so admin reconciliation can retry exact attribution.
        console.error("[generation-billing] Kunde inte efterstämpla usage:", attachmentError);
        return;
      }

      let settlementError: unknown = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          await settleGenerationBilling({
            chatId: target.chatId,
            versionId: target.versionId,
            userId: creditCheck.user.id,
            isTest: creditCheck.isTest,
          });
          settlementError = null;
          break;
        } catch (error) {
          // Otillräckligt saldo är inget fel här längre: avräkningen drar
          // saldot till högst 10 credits under noll och skriver av resten
          // (ägarbeslut E3 2026-12-06). Kvar är tillfälliga fel som admin kan
          // stämma av i efterhand.
          settlementError = error;
        }
      }
      if (settlementError) {
        console.error(
          "[generation-billing] Kunde inte debitera completion-markören:",
          settlementError,
        );
      }
      return;
    }

    // Fasta drag får aldrig ge minussaldo (H03). Planläget nekas före `done`;
    // annat redan levererat arbete loggas i stället för att övertrassera.
    if (options.rejectIfNegativeFixedCommit) {
      await creditCheck.commit({ rejectIfNegative: true });
    } else {
      try {
        await creditCheck.commit({ rejectIfNegative: true });
      } catch (error) {
        console.error("[credits] Failed to charge:", error);
      }
    }
  };
}
