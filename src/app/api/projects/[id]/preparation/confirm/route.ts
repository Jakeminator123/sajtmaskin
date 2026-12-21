/**
 * Confirms the build basis draft's current revision (byggunderlag, L2 PR A):
 * freezes it with the project's facts and the capacity report as an
 * immutable row. Creates no chat, message or build.
 */
import { NextRequest, NextResponse } from "next/server";
import { withRateLimit } from "@/lib/rate-limit";
import { preparationConfirmBodySchema } from "@/lib/builder/preparation/schema";
import { confirmPreparation } from "@/lib/db/services/build-preparation";
import { preparationError, readStrictBody, resolvePreparationOwner } from "../_route/owner";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  return withRateLimit(request, "build-preparation:confirm", async () => {
    try {
      const resolved = await resolvePreparationOwner(request, (await params).id);
      if ("response" in resolved) return resolved.response;
      const read = await readStrictBody(request, preparationConfirmBodySchema);
      if ("response" in read) return read.response;
      const result = await confirmPreparation(resolved.owner, read.body);
      if (result.ok) {
        return NextResponse.json({
          confirmed: { revision: result.revision, digest: result.digest, id: result.id },
          capacity: result.capacity,
        });
      }
      switch (result.reason) {
        case "stale":
          return preparationError(409, "preparation_stale", "Underlaget har ändrats sedan det lästes. Läs in det igen och bekräfta.", {
            current: result.current && { revision: result.current.revision, digest: result.current.digest },
          });
        case "empty_prompt":
          // N1: the start would refuse it with the same code; nothing was frozen, locked or charged.
          return preparationError(422, "preparation_empty_prompt",
            "Byggunderlaget saknar beställningstext. Skriv vad som ska byggas innan ni bekräftar.");
        case "capacity":
          return preparationError(422, "preparation_capacity", "Allt ryms inte i ett bygge. Se beskedet innan ni bekräftar.", {
            capacity: result.capacity,
          });
        case "facts_unreadable":
          return preparationError(503, "facts_unreadable", "Företagsuppgifterna kunde inte läsas just nu. Försök igen om en stund.");
        case "sources_unreadable":
          // Our failure (L4 PR E): nothing was frozen or locked, and nothing is charged.
          return preparationError(503, "preparation_sources_unreadable",
            "Skissens komponenter kunde inte hämtas just nu, så inget bekräftades. Försök igen om en stund.",
            { items: result.items });
        case "already_started":
          // G7: the revision builds, or was built, from its confirmation; a new one would carry no lock.
          return preparationError(409, "preparation_already_started",
            "Den här versionen av underlaget har redan börjat byggas. Ändra underlaget och bekräfta igen för ett nytt bygge.",
            { confirmation: { id: result.id }, ...(result.startedBy && { startedBy: result.startedBy }) });
        case "busy":
          // R1 on #2262, our failure: the draft row stayed locked; nothing moved, no lock is left, nothing is charged.
          return preparationError(503, "preparation_busy",
            "Underlaget används just nu av en annan förfrågan, så inget bekräftades. Försök igen om en stund.");
      }
    } catch (error) {
      console.error("[API/preparation] confirm failed:", error);
      return preparationError(500, "preparation_failed", "Byggunderlaget kunde inte bekräftas.");
    }
  });
}
