import { NextResponse } from "next/server";
import {
  appendGenerationBillingClaimKey,
  bookStreamInterruptionRepair,
  establishGenerationBilling,
  getGenerationBillingMarkerPolicy,
  getQualityGateVersionRepairCap,
  isGenerationBillingMarkerFreeForRepair,
  isRepairBookedOnWaivedVersion,
  type QualityGateVersionRepairCap,
  releaseStreamInterruptionRepair,
  STREAM_INTERRUPTION_REPAIR_CAP_SV,
} from "@/lib/db/services/generation-billing";
import {
  paidRepairBuildBlockRefusal,
  qualityGateVersionRepairCapResponse,
} from "@/lib/credits/quality-gate-build-block";
import { prepareCredits } from "@/lib/credits/server";
import { resolveRepairTierPlan } from "@/lib/models/repair-tier";
import {
  streamInterruptionRepairCapResponse,
  withStreamInterruptionRepairCapNotice,
} from "./waived-version-repair";

/** A repair booked on a waived version, by its request key (ägarbeslut 2026-12-12). */
export type RepairBooking = { claimKey: string; paid: boolean };

export type RepairBillingPreflight =
  | { ok: false; response: Response }
  | {
      ok: true;
      /** The booking to give back when the repair delivered nothing (the caller says when). */
      booking: RepairBooking | null;
      /** The notice for a paid repair past the free ones, for the caller's answer. */
      notice: string | null;
      /**
       * The request key when the credit gate let it in as a paid repair (F07
       * step 2, R2): the caller names it to a verdict with `ordinaryPaid`, and
       * marks it as the version's open repair under its lease (SM-198).
       */
      paidClaimKey: string | null;
    };

/**
 * Gives a booking back. A paid one only with `includePaid`: the credit gate
 * or the build block refused it, or the repair never ran.
 */
export async function releaseRepairBooking(
  versionId: string,
  booking: RepairBooking | null,
  options: { includePaid?: boolean } = {},
): Promise<void> {
  if (!booking || (booking.paid && !options.includePaid)) return;
  await releaseStreamInterruptionRepair({
    versionId,
    claimKey: booking.claimKey,
    ...(booking.paid && { includePaid: true }),
  }).catch((err) => {
    console.warn("[repair] Could not give back the repair booking:", err);
  });
}

/**
 * The billing preflight of a manual repair (the repair route, and since
 * SM-199 the deploy repair, «Publicera om med fix»), before any lease or model
 * call: the version's repair cap (SM-200), a booking on a waived version (two
 * free repairs, then paid only with the customer's yes), the credit gate with
 * the fixer's start requirement (`repair-tier.ts`), the account's build block
 * for a paid booking (F5 on #2231: an ordinary repair of the version runs),
 * and the request key on the marker, so the repair's usage is settled on the
 * version. A markerless version gets a non-free post-processing marker. Any
 * refusal gives its booking back and answers before work starts; a failure
 * answers 503, because untracked work is never started.
 *
 * `verificationState` (the repair route): a version without a marker, or with
 * a free one, must be failed or carry a repair, so the repair never races the
 * finalize that writes the marker. The deploy repair leaves it out: its
 * version was published, so finalize is done.
 */
export async function prepareRepairBilling(
  req: Request,
  input: {
    chatId: string;
    /** The internal version id. */
    versionId: string;
    chat: Parameters<typeof resolveRepairTierPlan>[0];
    claimKey: string | null | undefined;
    acceptPaidRepair: boolean;
    verificationState?: string;
  },
): Promise<RepairBillingPreflight> {
  const { chatId, versionId, claimKey } = input;
  let booking: RepairBooking | null = null;
  try {
    const billingMarker = await getGenerationBillingMarkerPolicy(versionId);
    const markerIsFree = billingMarker ? isGenerationBillingMarkerFreeForRepair(billingMarker) : false;
    if (input.verificationState !== undefined) {
      const repairableState = ["failed", "repair_available"].includes(input.verificationState);
      if ((!billingMarker || markerIsFree) && !repairableState) {
        return {
          ok: false,
          response: NextResponse.json(
            {
              error: "Versionen är inte redo för en separat reparation ännu.",
              code: "generation_not_finalized",
              retryable: true,
            },
            { status: 409 },
          ),
        };
      }
    }
    // SM-200 (the coordinator's decision 2026-12-13 under policy B): past
    // three repairs of this version stopped at cost 0 in the last 24 hours,
    // a repair that is not one of its free ones is refused before any model
    // call. Read before the booking, so a capped version is never booked
    // as a paid repair. A markerless version has no stops.
    const versionCap: QualityGateVersionRepairCap = billingMarker
      ? await getQualityGateVersionRepairCap({ versionId, chatId })
      : { capped: false };
    // Ägarbeslut 2026-12-12 («ja 2»): a version waived after our fault
    // gets two free repairs, counted with the autofix stream's repairs of
    // the same version. One booking under the marker's lock answers free
    // or paid, and that answer is used. Any other free marker stays free.
    // D04: a version the quality gate finally stopped is booked the same way.
    const booked =
      billingMarker && isRepairBookedOnWaivedVersion(billingMarker)
        ? await bookStreamInterruptionRepair({
            versionId,
            chatId,
            claimKey,
            acceptPaid: input.acceptPaidRepair && !versionCap.capped,
          })
        : null;
    // Past the free ones without the caller's yes: refused before any
    // work, with the cap's answer when no paid repair could run either.
    if (booked === "cap_reached") {
      return {
        ok: false,
        response: versionCap.capped
          ? qualityGateVersionRepairCapResponse(versionCap)
          : streamInterruptionRepairCapResponse(),
      };
    }
    const repairBooking = booked === "free" || booked === "paid" ? booked : null;
    // A booking that found no waiver under the marker's lock (the marker
    // changed after the policy read) leaves the repair an ordinary paid one.
    const freeRepair = repairBooking === null ? markerIsFree && booked !== "not_waived" : repairBooking === "free";
    if (versionCap.capped && !freeRepair) return { ok: false, response: qualityGateVersionRepairCapResponse(versionCap) };
    if (repairBooking && claimKey) booking = { claimKey, paid: repairBooking === "paid" };
    const notice = repairBooking === "paid" ? STREAM_INTERRUPTION_REPAIR_CAP_SV : null;
    let paidClaimKey: string | null = null;
    if (!billingMarker || !freeRepair) {
      const creditCheck = await prepareCredits(
        req,
        "prompt.refine",
        // Startkravet följer modellen fixern kör (`repair-tier.ts`).
        { modelId: resolveRepairTierPlan(input.chat).preflightTier },
        { allowFreeGeneration: false },
      );
      if (!creditCheck.ok) {
        // The paid repair never runs: its booking goes back.
        await releaseRepairBooking(versionId, booking, { includePaid: true });
        return {
          ok: false,
          response: notice ? await withStreamInterruptionRepairCapNotice(creditCheck.response) : creditCheck.response,
        };
      }
      // F07 step 2: a paid repair the customer explicitly accepted is a new
      // order, refused while the account's build block holds, before any
      // model call. An ordinary repair of the version (its order open or
      // not) is the original order's repair and runs (the coordinator's
      // decision on fynd F5, #2231); a free repair never comes here.
      const blockRefusal = repairBooking === "paid" ? await paidRepairBuildBlockRefusal(creditCheck) : null;
      if (blockRefusal) {
        await releaseRepairBooking(versionId, booking, { includePaid: true });
        return { ok: false, response: blockRefusal };
      }
      if (!billingMarker) {
        await establishGenerationBilling({
          chatId,
          versionId,
          userId: creditCheck.user.id,
          isTest: creditCheck.isTest,
          claimKey,
          freeGenerationEligible: false,
          usageStartsAtNow: true,
        });
      } else if (repairBooking !== "paid") {
        // A paid booking already carries the request key.
        await appendGenerationBillingClaimKey({ versionId, claimKey });
      }
      paidClaimKey = claimKey ?? null;
    } else if (repairBooking === null) {
      // The original generation remains free even when a failed version is
      // repaired, but persist its request key so late usage is recoverable.
      await appendGenerationBillingClaimKey({ versionId, claimKey });
    }
    return { ok: true, booking, notice, paidClaimKey };
  } catch (error) {
    await releaseRepairBooking(versionId, booking, { includePaid: true });
    console.error("[repair] Billing preflight unavailable; refusing untracked LLM work:", error);
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Kostnadskontrollen kunde inte slutföras. Försök igen om en stund.",
          code: "billing_preflight_unavailable",
          retryable: true,
        },
        { status: 503 },
      ),
    };
  }
}
