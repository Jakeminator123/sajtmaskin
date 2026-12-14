import type { prepareCredits } from "@/lib/credits/server";
import type { QualityGateStopVerdict, SettlementResult } from "@/lib/db/services/generation-billing";
import type { UnbilledOrderKind } from "@/lib/db/services/unbilled-order-block";
import { isQuickBuilderCampaignPhase } from "@/lib/kostnadsfri/quick-builder-campaign";

type CreditCheck = Awaited<ReturnType<typeof prepareCredits>> & { ok: true };

export type GenerationChargeTarget = {
  chatId: string;
  versionId: string;
  campaignGenerationEligible?: boolean;
  /**
   * A partial version from a stream our provider or infrastructure
   * interrupted, never a customer stop (ägarbeslut 2026-12-12): recovered
   * after the stream broke, or saved after the provider's stream stopped
   * before its final event. Its marker takes no free version and charges
   * nothing (`generation-billing.ts`); a quick campaign slot's marker keeps
   * its campaign rules and is marked instead, so the attempt never counts as
   * the customer's failed one.
   */
  interruptedByOurFault?: boolean;
  /**
   * F07 (N2 on #2230): the stream saved and failed a partial version after a
   * stop that was not our fault (Avbryt, a client that left, a cut answer, an
   * unknown error). It is charged as before, and its marker closes the order
   * as `recovered` so no later verdict gives the charge back. Ignored with
   * {@link interruptedByOurFault}.
   */
  recoveredAfterStreamAbort?: boolean;
  /**
   * F07: finalize already failed the version for good (preflight hard errors,
   * `runner.ts`), so the order has no delivered version. Recorded on the
   * marker right after it is written, before the usage is attached; the
   * settlement then charges 0 and takes no free version (D04, point A).
   */
  qualityGateVerdict?: QualityGateStopVerdict;
};

/**
 * Besked till kunden när ett levererat bygge gick klart under noll (E3
 * 2026-12-06). Skickas i `done` som `creditNotice`; klienten visar `message`.
 */
export type CreditSettlementNotice = {
  /** Saldot efter avräkningen, alltid negativt här. */
  balance: number;
  /** Credits som skrevs av eftersom saldot nådde övertrasseringsgränsen. */
  writtenOffCredits: number;
  message: string;
};

export type GenerationChargeHooks = {
  /**
   * Får avräkningens besked när saldot blivit negativt. Anropas högst en gång,
   * före `done`; ett fel i mottagaren fäller aldrig bygget.
   */
  onSettlementNotice?: (notice: CreditSettlementNotice) => void;
  /**
   * Säger om den här avräkningen skrev undantaget för en version som vårt fel
   * bröt (ägarbeslut 2026-12-12): `true` bara när markören skapades nu med
   * undantaget, aldrig för en befintlig markör eller en kampanjmarkör.
   * Anropas en gång när markören finns.
   */
  onStreamInterruptionWaiver?: (written: boolean) => void;
};

/** Beskedet som kunden ser i strömmen, eller null när saldot inte gått under noll. */
export function buildCreditSettlementNotice(
  result: Pick<SettlementResult, "balanceAfter" | "creditsAddedThisRun" | "creditsWrittenOff">,
): CreditSettlementNotice | null {
  const balance = result.balanceAfter;
  if (balance === null || balance >= 0) return null;
  const writtenOffCredits = Math.max(0, result.creditsWrittenOff);
  const message =
    writtenOffCredits > 0
      ? `Bygget kostade mer än saldot räckte till. Saldot är nu ${balance} credits och ${writtenOffCredits} credits har skrivits av. Fyll på innan nästa bygge.`
      : `Bygget kostade ${result.creditsAddedThisRun} credits. Saldot är nu ${balance} credits. Fyll på innan nästa bygge.`;
  return { balance, writtenOffCredits, message };
}

export type CommitCreditsOnceOptions = {
  /** Exact receipt from the separate client brief request, not a session/time heuristic. */
  briefUsageClaimKey?: string | null;
  /**
   * Targetless work such as plan mode has no version ledger to settle later.
   * Recheck the locked balance at commit time and reject a raced overdraft
   * before the stream emits `done`.
   */
  rejectIfNegativeFixedCommit?: boolean;
  /**
   * The build order's receipt id (H20). A turn that ends without a version
   * and is still charged (a question to the customer, a run the customer
   * stopped, plan mode) charges the fixed price; any other build that ends
   * without a version costs 0 and never comes here (F07,
   * `generation-stream.ts`). The fixed-price row has no version to be found by. With
   * the order's id as its idempotency key, a receipt whose invocation died
   * after the charge is seen as charged (build-request.ts) and is not built
   * again, and the same order can never be charged the fixed price twice.
   */
  fixedChargeKey?: string | null;
};

/**
 * F07 step 5: the stream's report of an accepted order that ended without a
 * version at cost 0 (`onUnbilledWithoutVersion`), written as one row toward
 * the account's cap named by `kind` (`unbilled-order-block.ts`: the five, or
 * the cap of its own for endings that are not counted, `SM-214`). `counts`:
 * the caller starts an order the account's build block refuses (a new build
 * start, or a paid repair the customer explicitly accepted), the same starts
 * and exceptions as the quality-gate block: never the plan dialog, a free
 * repair, a system autofix the server verified of a version whose order is
 * still open (`SM-201`), or a post-build repair the server verified. A test
 * account and a campaign benefit cost 0 for their own reasons and are never
 * blocked, so they are not counted. `systemStarted`: a system autofix the
 * server verified (`system-autofix.ts`); the customer did not start it, so
 * it never counts toward the five, only toward the cap of its own (`SM-215`),
 * also when the block does not refuse it (an open order): the server's
 * protection against a repeating model cost at 0 (`SM-214`).
 * Keyed on the run (the request's usage claim key), so one run counts once.
 * Never throws: a failed write is logged as an error and the cap misses that
 * order (fail-open).
 */
export function createUnbilledOrderRecorder(
  creditCheck: Pick<CreditCheck, "user" | "isTest" | "campaignBenefit">,
  input: {
    counts: boolean;
    systemStarted?: boolean;
    chatId: string;
    projectId: string | null;
    buildRequestId?: string | null;
  },
): ((reason: string, kind: UnbilledOrderKind) => Promise<void>) | undefined {
  if ((!input.counts && !input.systemStarted) || creditCheck.isTest || creditCheck.campaignBenefit) return undefined;
  const userId = creditCheck.user.id;
  const fallbackRunKey = `run:${crypto.randomUUID()}`;
  return async (reason: string, reportedKind: UnbilledOrderKind) => {
    const kind: UnbilledOrderKind = input.systemStarted ? "uncounted" : reportedKind;
    try {
      const { dbConfigured } = await import("@/lib/db/client");
      if (!dbConfigured) return;
      const { getLlmUsageContext } = await import("@/lib/observability/llm-usage");
      const { recordUnbilledOrder } = await import("@/lib/db/services/unbilled-order-block");
      await recordUnbilledOrder({
        userId,
        projectId: input.projectId,
        chatId: input.chatId,
        runKey: getLlmUsageContext().claimKey ?? fallbackRunKey,
        reason,
        buildRequestId: input.buildRequestId ?? null,
        kind,
      });
    } catch (error) {
      console.error("[generation-billing] Could not count the unbilled order (F07 step 5); the cap misses it:", error);
    }
  };
}

/**
 * Wraps a credit check's commit function so it can only fire once.
 * Both the create-chat and follow-up handlers use this exact pattern.
 */
export function createCommitCreditsOnce(
  creditCheck: CreditCheck,
  options: CommitCreditsOnceOptions = {},
) {
  let charged = false;
  return async (target?: GenerationChargeTarget, hooks: GenerationChargeHooks = {}) => {
    if (target && isQuickBuilderCampaignPhase(creditCheck.campaignBenefit?.phase) && !target.campaignGenerationEligible) {
      throw new Error("Versionen blev inte klar för förhandsvisning. Ingen gratistur har förbrukats.");
    }
    if (charged) return;
    charged = true;
    if (target) {
      const { attachVersionToPendingUsageAsync, getLlmUsageContext } =
        await import("@/lib/observability/llm-usage");
      const billingService = await import("@/lib/db/services/generation-billing");
      const { establishGenerationBilling, reattributeGenerationBillingUsage, settleGenerationBilling } =
        billingService;
      const claimKey = getLlmUsageContext().claimKey;
      const briefClaimKey = options.briefUsageClaimKey?.trim();

      // Finalize owns the first durable completion marker. It is the only
      // billing write that must succeed before the client may see `done`.
      // Attribution and settlement may degrade to the persisted admin retry.
      let markerError: unknown = null;
      let waiverWritten = false;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          const marker = await establishGenerationBilling({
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
            // Extra hög och Super får aldrig någon av kontots gratisversioner (H03, H19,
            // H25), även om avräkningen annars hade gett versionen en ledig plats.
            ...(creditCheck.campaignProject || creditCheck.freeGenerationTierAllowed === false
              ? { freeGenerationEligible: false }
              : {}),
            ...(target.interruptedByOurFault ? { interruptedByOurFault: true } : {}),
            ...(target.recoveredAfterStreamAbort && !target.interruptedByOurFault
              ? { recoveredAfterStreamAbort: true }
              : {}),
          });
          // A retry whose earlier attempt wrote the row but lost the answer
          // meets that row and reads false: such a version goes uncounted.
          waiverWritten ||= marker?.streamInterruptionWaived === true;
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
      // F07: never throws; a refused or failed record leaves the marker as it is.
      // Read from the module only here, on the one path that records a verdict.
      // F07 step 2 (R2): a paid autofix in place (a paid booking on a waived
      // version, or an ordinary one the stream noted on the marker) is its
      // own order; when the version's order can no longer be stopped, the
      // verdict stops this request instead.
      if (target.qualityGateVerdict && !target.interruptedByOurFault) {
        await billingService.recordQualityGateStopWithRetries({
          chatId: target.chatId,
          versionId: target.versionId,
          verdict: target.qualityGateVerdict,
          ...(claimKey && { repairRequest: { claimKey } }),
        });
      }
      // SM-180 (F07 step 2): an ordinary autofix in place that our fault cut
      // short found the version's marker, so no waiver was written. The
      // request the stream noted is our cost on its own, and the rest of the
      // version is charged as before. Never throws.
      if (target.interruptedByOurFault && !waiverWritten && claimKey) {
        await billingService.recordOurFaultRepairInterruption({
          chatId: target.chatId,
          versionId: target.versionId,
          claimKey,
        });
      }
      if (target.interruptedByOurFault && hooks.onStreamInterruptionWaiver) {
        try {
          hooks.onStreamInterruptionWaiver(waiverWritten);
        } catch (hookError) {
          console.error("[generation-billing] Kunde inte rapportera undantaget:", hookError);
        }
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
      let settlement: SettlementResult | null = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          settlement = await settleGenerationBilling({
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
      // Beskedet är information, inte en del av debiteringen: inget här får
      // fälla eller fördröja ett bygge som redan är sparat och avräknat.
      if (settlement && hooks.onSettlementNotice) {
        try {
          const notice = buildCreditSettlementNotice(settlement);
          if (notice) hooks.onSettlementNotice(notice);
        } catch (noticeError) {
          console.error("[generation-billing] Kunde inte skicka saldobeskedet:", noticeError);
        }
      }
      return;
    }

    // Fasta drag får aldrig ge minussaldo (H03). Planläget nekas före `done`;
    // annat redan levererat arbete loggas i stället för att övertrassera.
    const fixedChargeKey = options.fixedChargeKey?.trim();
    const fixedCharge = { rejectIfNegative: true, ...(fixedChargeKey && { idempotencyKey: fixedChargeKey }) };
    if (options.rejectIfNegativeFixedCommit) {
      await creditCheck.commit(fixedCharge);
    } else {
      try {
        await creditCheck.commit(fixedCharge);
      } catch (error) {
        console.error("[credits] Failed to charge:", error);
      }
    }
  };
}
