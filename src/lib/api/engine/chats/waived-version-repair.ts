import { NextResponse } from "next/server";
import { dbConfigured } from "@/lib/db/client";
import {
  bookStreamInterruptionRepair,
  releaseStreamInterruptionRepair,
  STREAM_INTERRUPTION_REPAIR_CAP_CODE,
  STREAM_INTERRUPTION_REPAIR_CAP_SV,
  STREAM_INTERRUPTION_REPAIR_OFFER_SV,
} from "@/lib/db/services/generation-billing";
import type { GenerationChargeTarget } from "./credits-handler";

/**
 * Ägarbeslut 2026-12-12 («ja 2»): a version waived after our fault gets two
 * free repairs. The cap counts every repair of the version, whatever started
 * it (samordnarens beslut; the agent's implementation): the manual repair
 * route and the autofix stream that the Fixa button, Alina's
 * `request_repair` and the automatic autofix all send. Past the free ones a
 * repair runs only as an ordinary paid repair the customer agreed to, after
 * the refusal below told them so before anything ran.
 */
export function streamInterruptionRepairCapResponse(): Response {
  return NextResponse.json(
    {
      error: STREAM_INTERRUPTION_REPAIR_OFFER_SV,
      code: STREAM_INTERRUPTION_REPAIR_CAP_CODE,
      reason: STREAM_INTERRUPTION_REPAIR_CAP_CODE,
      notice: STREAM_INTERRUPTION_REPAIR_CAP_SV,
      paidRepairOffer: true,
    },
    { status: 409 },
  );
}

/** The credit gate's refusal of a paid repair, opened with why it is not free. */
export async function withStreamInterruptionRepairCapNotice(response: Response): Promise<Response> {
  const body = (await response.clone().json().catch(() => null)) as Record<string, unknown> | null;
  const error = typeof body?.error === "string" && body.error.trim()
    ? `${STREAM_INTERRUPTION_REPAIR_CAP_SV} ${body.error}`
    : STREAM_INTERRUPTION_REPAIR_CAP_SV;
  return NextResponse.json(
    { ...body, error, notice: STREAM_INTERRUPTION_REPAIR_CAP_SV },
    { status: response.status },
  );
}

/** One autofix request's booking on a waived version. */
export type WaivedVersionRepair = {
  versionId: string;
  paid: boolean;
  /**
   * The stream's charge, watched: a charge for this version means the repair
   * wrote it. A version saved after our provider or infrastructure cut the
   * stream gives the booking back first, so that repair is neither counted
   * nor charged.
   */
  wrapCommit<Rest extends unknown[]>(
    commit: (target?: GenerationChargeTarget, ...rest: Rest) => Promise<void>,
  ): (target?: GenerationChargeTarget, ...rest: Rest) => Promise<void>;
  /**
   * The stream ended the turn without a version because our provider or
   * infrastructure failed (`recordOurFault` in `generation-stream.ts`).
   */
  noteOurFault(): void;
  /**
   * After the request's work ended. A repair that wrote the version keeps
   * its booking; a paid one that did not gives it back. A free booking goes
   * back only when the run never started or our fault stopped it. A free
   * repair that ended without a version for any other reason (Avbryt, a
   * question, an empty or truncated answer) used its slot, so at most two
   * turns per version skip the start requirement (samordnarens beslut
   * 2026-12-12).
   */
  finish(outcome: { started: boolean }): Promise<void>;
};

export type WaivedVersionRepairBooking =
  | { kind: "none" }
  | { kind: "refused"; response: Response }
  | { kind: "booked"; repair: WaivedVersionRepair };

/**
 * Books an autofix on the version it overwrites. `none` leaves every other
 * version on its old path, without a cap. `refused` is answered before any
 * work: past the free ones without the customer's yes (`acceptPaid`), or when
 * the booking cannot be written (untracked work is never started).
 */
export async function bookWaivedVersionRepair(input: {
  chatId: string;
  versionId: string;
  claimKey: string | null | undefined;
  acceptPaid: boolean;
}): Promise<WaivedVersionRepairBooking> {
  if (!dbConfigured) return { kind: "none" };
  let booking: Awaited<ReturnType<typeof bookStreamInterruptionRepair>>;
  try {
    booking = await bookStreamInterruptionRepair({
      versionId: input.versionId,
      chatId: input.chatId,
      claimKey: input.claimKey,
      acceptPaid: input.acceptPaid,
    });
  } catch (error) {
    console.error("[autofix] Repair booking unavailable; refusing untracked work:", error);
    return {
      kind: "refused",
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
  if (booking === "not_waived") return { kind: "none" };
  if (booking === "cap_reached") return { kind: "refused", response: streamInterruptionRepairCapResponse() };

  const { versionId } = input;
  const claimKey = input.claimKey ?? null;
  const paid = booking === "paid";
  let wroteVersion = false;
  let ourFault = false;
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    await releaseStreamInterruptionRepair({ versionId, claimKey, includePaid: true }).catch((error) => {
      console.warn("[autofix] Could not give back the repair booking:", error);
    });
  };
  return {
    kind: "booked",
    repair: {
      versionId,
      paid,
      wrapCommit: (commit) => async (target, ...rest) => {
        if (target?.versionId === versionId) {
          if (target.interruptedByOurFault) await release();
          else wroteVersion = true;
        }
        return commit(target, ...rest);
      },
      noteOurFault: () => {
        ourFault = true;
      },
      finish: async ({ started }) => {
        if (wroteVersion) return;
        if (paid || !started || ourFault) await release();
      },
    },
  };
}
