/**
 * Alina's one-time start in the build route: a turn that carries the start
 * (`meta.quickStartId`, sent by `useQuickStartFollowup`) is admitted once per
 * start (`admitQuickStartTurn`), under the chat's build lock and before the
 * credit gate. A refused turn gets this answer: the client neither rebuilds it
 * on a newer base nor offers «Försök igen» (`useSendMessage`).
 */
import { NextResponse } from "next/server";
import {
  QUICK_START_NOT_FOUND_MESSAGE,
  QUICK_START_TAKEN_MESSAGE,
  QUICK_START_TAKEN_REASON,
} from "@/lib/kostnadsfri/quick-start";

/** 409 `quick_start_taken`, before the customer's turn is written and before anything is charged. */
export function quickStartTurnRefused(admission: "taken" | "not_found"): Response {
  return NextResponse.json(
    {
      error: QUICK_START_TAKEN_REASON,
      reason: QUICK_START_TAKEN_REASON,
      message: admission === "taken" ? QUICK_START_TAKEN_MESSAGE : QUICK_START_NOT_FOUND_MESSAGE,
    },
    { status: 409 },
  );
}
