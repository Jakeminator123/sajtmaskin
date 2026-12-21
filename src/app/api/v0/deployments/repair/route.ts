import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod/v4";
import { db } from "@/lib/db/client";
import { deployments } from "@/lib/db/schema";
import { withRateLimit } from "@/lib/rate-limit";
import { requireNotBot } from "@/lib/bot-protection";
import { getEngineVersionForChatByIdForRequest, getRequestUserId } from "@/lib/tenant";
import { runDeployBuildRepair, type DeployRepairStatus } from "@/lib/deploy/deploy-repair";
import { isDeployRepairForDeployment } from "@/lib/db/repair-files-payload";
import { FREE_GENERATION_ACCOUNT_PROMISE } from "@/lib/credits/pricing";
import { OUR_COST_GUARD_CODE, ourCostGuardMessage } from "@/lib/db/services/our-cost-guard";
import {
  getLlmUsageContext,
  runWithLlmUsageContext,
  safeUsageOwnerId,
  setLlmUsageContext,
} from "@/lib/observability/llm-usage";
import {
  prepareRepairBilling,
  releaseRepairBooking,
  type RepairBooking,
} from "@/lib/api/engine/chats/repair-billing-preflight";

export const runtime = "nodejs";
// Synkron repair-loop (LLM-pass + preview-host verify). Håll linje med den
// manuella engine-repair-route:n; `REPAIR_LOOP_BUDGET_MS` binder loopen strax
// under detta tak så leasen alltid hinner släppas före platform-kill.
export const maxDuration = 950;

// OBS: ingen `versionId` i kontraktet — repairen riktar ALLTID den version som
// deployment-raden pekar på (den som faktiskt failade på Vercel). Klientens
// aktiva version kan vara en nyare follow-up och får inte styra repairen.
// Okända fält (t.ex. ett gammalt klient-`versionId`) strippas av zod.
const requestSchema = z.object({
  chatId: z.string().min(1, "chatId is required").max(128),
  deploymentId: z.string().min(1, "deploymentId is required").max(128),
  /** As in the repair route: the caller agreed to pay for a repair past a waived version's free ones. */
  acceptPaidRepair: z.boolean().optional(),
});

/**
 * SM-199: a free booking goes back when the repair delivered nothing, as in
 * the repair route: it never started (another job holds the version, no
 * files, no quality gate, a newer version) or ended in our own failure (lost
 * lease, time budget, a crash, the fixer's provider). Samordnarens beslut
 * 2026-12-14: a repair that ran at our cost (no code error before the fixer,
 * or a check that could not decide) gives back a paid booking too. A loop that
 * ran on a code error and saved a repair, or could not fix the build, used its
 * slot.
 */
function deployRepairUsedItsBooking(result: {
  status: DeployRepairStatus;
  ourFault?: true;
  notCodeError?: true;
}): boolean {
  if (result.ourFault || result.notCodeError) return false;
  return result.status === "repair_available" || result.status === "failed";
}

/** The deploy repair ran at our cost: its booking goes back, also a paid one. */
function deployRepairRanAtOurCost(result: { ourFault?: true; notCodeError?: true }): boolean {
  return result.ourFault === true || result.notCodeError === true;
}

const NOT_CODE_ERROR_MESSAGE =
  "Felet finns inte i sajtens kod: vår byggkontroll bygger versionen som den är. Det var troligen ett tillfälligt fel hos värdtjänsten (register, nätverk eller kvot). Acceptera och publicera om. Reparationen kostade ingenting.";

/**
 * A3 — "Publicera om med fix".
 *
 * MANUELL endpoint som repair-knappen anropar när en publicering gått till
 * `error` (asynkront Vercel-build-fel). Kör en repair mot den failade versionens
 * filer med bygg-felstexten som kontext och sparar en `repair_available`-version
 * som användaren sedan accepterar + publicerar om MANUELLT.
 *
 * Låst beslut Ö3: promota ALDRIG, redeploya ALDRIG. Idempotent per
 * `deploymentId` + deploy-repair-origin — inte per versionsglobal
 * `repair_available`.
 *
 * SM-199: fixerns modellanrop är en reparation som alla andra. Rutten kör
 * reparationsruttens kostnadskontroll (`prepareRepairBilling`: versionens tak,
 * bokning på en avskriven version, kreditgrinden med fixerns startkrav och
 * kontots spärr för en betald bokning) innan loopen startar, och loopens usage
 * står på versionen under den här begärans nyckel, så den avräknas som
 * reparationsruttens. Ett utslag i loopen namnger begäran (R2, SM-198).
 * Samordnarens beslut 2026-12-14: regeln gäller bara ett kodfel. Loopen bygger
 * versionen oförändrad med vår kontroll innan fixern körs; går den igenom är
 * felet inte sajtens kod och inget bokas eller debiteras. Kan kontrollen inte
 * avgöra det, eller fallerar fixerns leverantör, körs reparationen på vår
 * bekostnad.
 */
export async function POST(req: Request) {
  // A request of its own, so the fixer's usage rows get this request's key.
  return withRateLimit(req, "deployment:repair", () => runWithLlmUsageContext({}, async () => {
    let booking: RepairBooking | null = null;
    let bookedVersionId: string | null = null;
    const releaseUnusedBooking = async (options: { includePaid?: boolean } = {}) => {
      if (booking && bookedVersionId) await releaseRepairBooking(bookedVersionId, booking, options);
      booking = null;
    };
    try {
      const botError = requireNotBot(req);
      if (botError) return botError;

      const body = await req.json().catch(() => ({}));
      const parsed = requestSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Validation failed", details: parsed.error.issues },
          { status: 400 },
        );
      }
      const { chatId, deploymentId, acceptPaidRepair } = parsed.data;
      const usageOwnerId = await safeUsageOwnerId(() => getRequestUserId(req));
      if (!usageOwnerId || usageOwnerId.startsWith("guest:")) {
        return NextResponse.json(
          {
            success: false,
            error: `Skapa ett konto eller logga in för att fortsätta bygga. ${FREE_GENERATION_ACCOUNT_PROMISE}`,
            requiresAuth: true,
          },
          { status: 401 },
        );
      }

      // Deployment-raden är källan till VILKEN version som failade. Klientens
      // aktiva version kan ha hunnit bli en nyare follow-up (särskilt efter
      // reload-hydreringen av `activeDeploymentId`) — att kräva att den matchar
      // gjorde "Publicera om med fix" till en 404-no-op (bugbot high, #456).
      const rows = await db
        .select()
        .from(deployments)
        .where(eq(deployments.id, deploymentId))
        .limit(1);
      const deployment = rows[0];
      if (!deployment || !deployment.versionId) {
        return NextResponse.json({ error: "Deployment not found" }, { status: 404 });
      }
      const versionId = deployment.versionId;

      // Tenant-guard: den deployade versionen OCH dess engine-chat måste ägas
      // av anroparen, och deployment-raden måste tillhöra exakt den chatten.
      // Generic 404 för främmande/felmatchade id:n — avslöja aldrig existens.
      const scoped = await getEngineVersionForChatByIdForRequest(req, chatId, versionId);
      if (!scoped || deployment.chatId !== scoped.chat.id) {
        return NextResponse.json({ error: "Deployment not found" }, { status: 404 });
      }
      // The fixer's usage belongs to the version, as the repair route's does.
      setLlmUsageContext({ chatId, versionId, userId: usageOwnerId });

      // Repair är bara meningsfullt för en FAILAD publicering.
      if (deployment.status !== "error") {
        return NextResponse.json(
          {
            error:
              "Den här publiceringen har inte failat, så det finns inget att reparera.",
            code: "DEPLOY_NOT_FAILED",
            status: deployment.status ?? null,
          },
          { status: 409 },
        );
      }

      // Idempotens (SM-003): bara no-op när den pending repairen faktiskt
      // producerades för DENNA failade deployment. Versionsglobal
      // `repair_available` från preview/verify (eller en annan deploy) är inte
      // bevis. Distributed lease + `inflight` täcker samtidig dubbelkörning.
      if (
        scoped.version.verification_state === "repair_available" &&
        isDeployRepairForDeployment(scoped.version.repaired_files_json, deploymentId)
      ) {
        return NextResponse.json({
          status: "repair_available",
          alreadyAvailable: true,
          versionId,
          summary: scoped.version.verification_summary ?? null,
          message:
            "En fix finns redan sparad. Granska och acceptera reparationen, publicera sedan om.",
        });
      }

      // SM-199: the repair route's billing preflight, before any lease or
      // model call. The version was published, so it is finalized.
      const claimKey = getLlmUsageContext().claimKey;
      const preflight = await prepareRepairBilling(req, {
        chatId,
        versionId,
        chat: scoped.chat,
        claimKey,
        acceptPaidRepair: acceptPaidRepair === true,
      });
      if (!preflight.ok) return preflight.response;
      booking = preflight.booking;
      bookedVersionId = versionId;
      const respond = (body: Record<string, unknown>, init?: ResponseInit) =>
        NextResponse.json(preflight.notice ? { ...body, notice: preflight.notice } : body, init);

      const inspectorNote = deployment.inspectorUrl
        ? ` Byggdetaljer: ${deployment.inspectorUrl}`
        : "";
      const fallbackMessage =
        `Hosting-bygget misslyckades för den publicerade versionen (deployment ${deploymentId}).${inspectorNote}`;

      const result = await runDeployBuildRepair({
        chatId,
        versionId,
        deploymentId,
        vercelDeploymentId: deployment.vercelDeploymentId,
        fallbackMessage,
        // R2 / SM-198: the loop's verdict names this request, and it is the
        // version's open repair while the loop runs.
        ...(claimKey && {
          repairRequest: { claimKey, ...(preflight.paidClaimKey && { ordinaryPaid: true }) },
        }),
      });
      if (!deployRepairUsedItsBooking(result)) {
        await releaseUnusedBooking({ includePaid: deployRepairRanAtOurCost(result) });
      }

      switch (result.status) {
        case "repair_available":
          return respond({
            status: "repair_available",
            versionId,
            summary: result.summary ?? null,
            repairAvailableAt: result.repairAvailableAt ?? null,
            ...(result.notCodeError && { notCodeError: true }),
            message: result.notCodeError
              ? NOT_CODE_ERROR_MESSAGE
              : "En fix är klar. Granska och acceptera reparationen, publicera sedan om.",
          });
        case "repairing":
          return respond(
            {
              status: "repairing",
              code: "REPAIR_IN_PROGRESS",
              message: "En reparation körs redan för den här versionen. Försök igen strax.",
            },
            { status: 409 },
          );
        case "superseded":
          return respond(
            {
              status: "superseded",
              code: "NEWER_VERSION_EXISTS",
              message:
                "En nyare version finns. Reparera och publicera om den senaste versionen i stället.",
            },
            { status: 409 },
          );
        case "our_cost_guard":
          // PR E (`SM-223`): the guard on our cost refused the fixer; the
          // booking went back above, and nothing was charged.
          return respond(
            {
              status: "our_cost_guard",
              code: OUR_COST_GUARD_CODE,
              versionId,
              retryable: false,
              ...(result.ourCostGuard && { reopensAt: result.ourCostGuard.reopensAt.toISOString() }),
              message: result.ourCostGuard
                ? ourCostGuardMessage(result.ourCostGuard)
                : "Felet ligger hos oss och inget har debiterats.",
            },
            { status: 409 },
          );
        case "unavailable":
          return respond(
            {
              status: "unavailable",
              code: "REPAIR_UNAVAILABLE",
              message:
                "Automatisk reparation är inte tillgänglig just nu. Försök igen senare eller redigera filen manuellt.",
            },
            { status: 503 },
          );
        case "failed":
        default:
          return respond({
            status: "failed",
            versionId,
            message:
              "Reparationen kunde inte åtgärda bygget. Försök igen eller redigera filen manuellt och publicera om.",
          });
      }
    } catch (err) {
      await releaseUnusedBooking();
      console.error("[deploy-repair] Error:", err);
      return NextResponse.json({ error: "Deploy repair failed" }, { status: 500 });
    }
  }));
}
