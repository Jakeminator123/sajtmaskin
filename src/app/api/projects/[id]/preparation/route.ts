/**
 * The build basis draft for one project (byggunderlag, L2 PR A).
 *
 * `GET` reads the draft and the project's confirmed facts (a mail customer's
 * project without a draft gets its prefill first, PR O); `PUT` saves the
 * next revision from the revision the writer last saw. Nothing here creates
 * a chat, a message or a build; the start from a confirmed revision is the
 * create stream's (PR C). The confirmation is `./confirm`.
 */
import { NextRequest, NextResponse } from "next/server";
import { withRateLimit } from "@/lib/rate-limit";
import { preparationSaveBodySchema } from "@/lib/builder/preparation/schema";
import {
  readPreparationDraft,
  readPreparationFacts,
  savePreparationDraft,
  type PreparationOwner,
} from "@/lib/db/services/build-preparation";
import { prefillPreparationFromQuickStart } from "@/lib/db/services/build-preparation-prefill";
import { preparationAlinaAvailable } from "./_route/alina-access";
import { preparationError, readStrictBody, resolvePreparationOwner } from "./_route/owner";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * Leverans 5 PR O: a project without a draft whose company answered on the
 * mail's proposal page gets those answers as its first draft (`by: "prefill"`),
 * the first time the customer comes here. Only ever the first draft. A failed
 * prefill is logged and the preparation opens empty, as before.
 */
async function prefillOnce(owner: PreparationOwner) {
  try {
    return await prefillPreparationFromQuickStart(owner);
  } catch (error) {
    console.warn("[API/preparation] Prefill from the mail start failed", owner.projectId, error);
    return null;
  }
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  return withRateLimit(request, "build-preparation:get", async () => {
    try {
      const resolved = await resolvePreparationOwner(request, (await params).id);
      if ("response" in resolved) return resolved.response;
      const draft = (await readPreparationDraft(resolved.owner)) ?? (await prefillOnce(resolved.owner));
      let facts;
      try {
        facts = await readPreparationFacts(resolved.owner);
      } catch (error) {
        console.warn("[API/preparation] Facts unreadable", resolved.owner.projectId, error);
        return preparationError(503, "facts_unreadable", "Företagsuppgifterna kunde inte läsas just nu. Försök igen om en stund.");
      }
      return NextResponse.json({
        draft: draft && {
          revision: draft.revision,
          digest: draft.digest,
          basis: draft.basis,
          updatedBy: draft.updatedBy,
          confirmed: draft.confirmed,
        },
        facts,
        // L5c PR N: whether this account can ask Alina here. Configuration only, no call to her.
        alina: { available: preparationAlinaAvailable(resolved.user) },
      });
    } catch (error) {
      console.error("[API/preparation] GET failed:", error);
      return preparationError(500, "preparation_failed", "Byggunderlaget kunde inte läsas.");
    }
  });
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  return withRateLimit(request, "build-preparation:save", async () => {
    try {
      const resolved = await resolvePreparationOwner(request, (await params).id);
      if ("response" in resolved) return resolved.response;
      const read = await readStrictBody(request, preparationSaveBodySchema);
      if ("response" in read) return read.response;
      const saved = await savePreparationDraft(resolved.owner, read.body);
      if (saved.ok) return NextResponse.json({ revision: saved.revision, digest: saved.digest });
      return preparationError(409, "preparation_stale", "Underlaget har ändrats sedan det lästes. Läs in det igen.", {
        current: saved.current && { revision: saved.current.revision, digest: saved.current.digest, basis: saved.current.basis },
      });
    } catch (error) {
      console.error("[API/preparation] PUT failed:", error);
      return preparationError(500, "preparation_failed", "Byggunderlaget kunde inte sparas.");
    }
  });
}
