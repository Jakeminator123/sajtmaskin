import { NextResponse } from "next/server";
import { dbConfigured } from "@/lib/db/client";
import {
  bookStreamInterruptionRepair,
  getQualityGateVersionRepairCap,
  isQualityGateOrderOpen,
  noteOrdinaryRepairRequest,
  QUALITY_GATE_BUILD_BLOCK_CODE,
  qualityGateBuildBlockMessage,
  type QualityGateVersionRepairCap,
  releaseStreamInterruptionRepair,
  STREAM_INTERRUPTION_REPAIR_CAP_CODE,
  STREAM_INTERRUPTION_REPAIR_CAP_SV,
  STREAM_INTERRUPTION_REPAIR_OFFER_SV,
} from "@/lib/db/services/generation-billing";
import {
  UNBILLED_ORDER_BUILD_BLOCK_CODE,
  REPEATED_ORDER_BUILD_BLOCK_CODE,
} from "@/lib/db/services/unbilled-order-block";
import { readRestoreGroupVersionIds } from "@/lib/db/services/restore-lineage";
import { qualityGateVersionRepairCapResponse } from "@/lib/credits/quality-gate-build-block";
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

/**
 * The credit gate's refusal of a paid repair, opened with why it is not free.
 * The build block's refusal keeps the build start's own words (F07 step 2),
 * in the variant that says paid repairs are paused: this one is refused, so
 * the text never promises that it can run (fynd F4 on #2231). The cap on
 * orders without a version (F07 step 5) always says so, and keeps its words.
 */
export async function withStreamInterruptionRepairCapNotice(response: Response): Promise<Response> {
  const body = (await response.clone().json().catch(() => null)) as Record<string, unknown> | null;
  if (body?.code === UNBILLED_ORDER_BUILD_BLOCK_CODE || body?.code === REPEATED_ORDER_BUILD_BLOCK_CODE) return response;
  if (body?.code === QUALITY_GATE_BUILD_BLOCK_CODE) {
    const reopensAt = typeof body.reopensAt === "string" ? new Date(body.reopensAt) : null;
    if (!reopensAt || !Number.isFinite(reopensAt.getTime())) return response;
    return NextResponse.json(
      { ...body, error: qualityGateBuildBlockMessage(reopensAt, { freeRepairsLeft: false }) },
      { status: response.status },
    );
  }
  const error = typeof body?.error === "string" && body.error.trim()
    ? `${STREAM_INTERRUPTION_REPAIR_CAP_SV} ${body.error}`
    : STREAM_INTERRUPTION_REPAIR_CAP_SV;
  return NextResponse.json(
    { ...body, error, notice: STREAM_INTERRUPTION_REPAIR_CAP_SV },
    { status: response.status },
  );
}

/**
 * SM-200, SM-202 and SM-232: the version's repair cap, for every entry that
 * runs a repair (the repair route, the deploy repair and the autofix stream).
 * A restore or a quick edit copies a version into a new one without a marker,
 * so the cap counts the stops of the version's whole restore group
 * (`restore-lineage.ts`): a restore (or rollback) or quick edit never resets
 * it, and a markerless copy reads it too. A markerless version outside any
 * group has no stops and is not read.
 * Throws on a database error; the callers refuse untracked work.
 */
export async function readVersionRepairCap(input: {
  chatId: string;
  versionId: string;
  hasMarker: boolean;
}): Promise<QualityGateVersionRepairCap> {
  const group = await readRestoreGroupVersionIds({ chatId: input.chatId, versionId: input.versionId });
  const shared = group.some((id) => id !== input.versionId);
  if (!input.hasMarker && !shared) return { capped: false };
  return getQualityGateVersionRepairCap({
    versionId: input.versionId,
    chatId: input.chatId,
    ...(shared && { restoreGroupVersionIds: group }),
  });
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
   * The turn ended without a version because our provider or infrastructure
   * failed: the stream's `recordOurFault` (`generation-stream.ts`), or an
   * error of ours the handler caught before the stream took over.
   */
  noteOurFault(): void;
  /**
   * After the request's work ended. A repair that wrote the version keeps
   * its booking; a paid one that did not gives it back. A free booking goes
   * back only when the turn was refused before the credit gate let it in
   * (`admitted: false`: no model work can have run) or our fault stopped it.
   * Once admitted, a free turn that ended without a version for any other
   * reason (an answer to a question, Avbryt, a client that left, an empty or
   * truncated answer, an error that is not ours) used its slot, so at most
   * two turns per version skip the start requirement (samordnarens beslut
   * 2026-12-12, granskningsfynd F1 på #2201).
   */
  finish(outcome: { admitted: boolean }): Promise<void>;
};

export type WaivedVersionRepairBooking =
  /**
   * `openOrder`: the version's own build order still waits for its verdict,
   * so the autofix repairs that order and the build block never refuses it
   * (the coordinator's decision on fynd F5, #2231).
   */
  | { kind: "none"; openOrder?: boolean }
  | { kind: "refused"; response: Response }
  | { kind: "booked"; repair: WaivedVersionRepair };

/**
 * Books an autofix on the version it overwrites. `none` leaves every other
 * version on its old path, without a cap; on an ordinary version the request
 * is noted on the marker first (F07 step 2, R2: `noteOrdinaryRepairRequest`),
 * so a final verdict on its result costs the customer 0 for it, and the
 * answer says whether the version's order is still open. `refused` is
 * answered before any work: past the free ones without the customer's yes
 * (`acceptPaid`), while the version's repair cap holds and the repair is not
 * one of its free ones (SM-200), or when the cap, the booking or the note
 * cannot be read or written (untracked work is never started).
 */
export async function bookWaivedVersionRepair(input: {
  chatId: string;
  versionId: string;
  claimKey: string | null | undefined;
  acceptPaid: boolean;
}): Promise<WaivedVersionRepairBooking> {
  if (!dbConfigured) return { kind: "none" };
  let booking: Awaited<ReturnType<typeof bookStreamInterruptionRepair>>;
  let openOrder = false;
  let versionCap: QualityGateVersionRepairCap = { capped: false };
  try {
    // SM-200: read before the booking, so a capped version is never booked
    // as a paid repair; one of its free repairs still runs.
    versionCap = await readVersionRepairCap({ versionId: input.versionId, chatId: input.chatId, hasMarker: true });
    booking = await bookStreamInterruptionRepair({
      versionId: input.versionId,
      chatId: input.chatId,
      claimKey: input.claimKey,
      acceptPaid: input.acceptPaid && !versionCap.capped,
    });
    if (booking === "not_waived" && !versionCap.capped) {
      await noteOrdinaryRepairRequest({ versionId: input.versionId, chatId: input.chatId, claimKey: input.claimKey });
      openOrder = await isQualityGateOrderOpen({ versionId: input.versionId, chatId: input.chatId });
    }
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
  // SM-200: refused before any model call; this request booked and noted nothing new.
  if (versionCap.capped && booking !== "free") {
    return { kind: "refused", response: qualityGateVersionRepairCapResponse(versionCap) };
  }
  if (booking === "not_waived") return { kind: "none", openOrder };
  if (booking === "cap_reached") return { kind: "refused", response: streamInterruptionRepairCapResponse() };

  const { versionId } = input;
  const claimKey = input.claimKey ?? null;
  return {
    kind: "booked",
    repair: trackWaivedVersionRepair({
      versionId,
      paid: booking === "paid",
      release: () =>
        releaseStreamInterruptionRepair({ versionId, claimKey, includePaid: true }).catch((error) => {
          console.warn("[autofix] Could not give back the repair booking:", error);
        }),
    }),
  };
}

/**
 * One booking's bookkeeping during its request, apart from the database:
 * `release` gives the booking back, at most once. Exported so the stream's
 * tests can run the real rule on a booking ledger of their own.
 */
export function trackWaivedVersionRepair(input: {
  versionId: string;
  paid: boolean;
  release: () => Promise<void>;
}): WaivedVersionRepair {
  const { versionId, paid } = input;
  let wroteVersion = false;
  let ourFault = false;
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    await input.release();
  };
  return {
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
    finish: async ({ admitted }) => {
      if (wroteVersion) return;
      if (paid || !admitted || ourFault) await release();
    },
  };
}
