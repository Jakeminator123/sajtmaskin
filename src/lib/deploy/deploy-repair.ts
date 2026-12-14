/**
 * A3 — MANUELL deploy-repair ("Publicera om med fix").
 *
 * Speglar preview-VM:ens repair-loop till deploy-vägen, men enligt låst beslut
 * Ö3: repair körs BARA på uttryckligt knapptryck och auto-redeploya ALDRIG.
 * Detta modul-lager gör själva repair-anropet (bygg-loggkontext + återanvänd
 * `triggerBuildErrorRepair`); route:n (`/api/v0/deployments/repair`) äger
 * HTTP-/tenant-/idempotens-logiken.
 *
 * Utfallet blir en `repair_available`-version som användaren sedan accepterar
 * (`accept-repair`) och publicerar om MANUELLT. Här sker ingen promotion och
 * ingen redeploy.
 */
import { dbConfigured } from "@/lib/db/client";
import { REPAIR_LOOP_BUDGET_MS } from "@/lib/gen/defaults";
import { triggerBuildErrorRepair } from "@/lib/gen/verify/server-verify";
import { isQualityGateConfigured } from "@/lib/gen/verify/preview-quality-gate";
import { withRepairPhaseSignal } from "@/lib/gen/verify/repair-phase-signal";
import { getVercelDeploymentBuildLogText } from "@/lib/vercel/vercel-deploy";
import { DEPLOY_REPAIR_ORIGIN } from "@/lib/db/repair-files-payload";
import type { QualityGateRepairRequest } from "@/lib/db/services/generation-billing";
import type { OurCostGuardRefusal } from "@/lib/db/services/our-cost-guard";

export type DeployRepairStatus =
  /** En repair sparades och väntar på accept + manuell ompublicering. */
  | "repair_available"
  /** Loopen kördes men kunde inte lösa bygg-felet. */
  | "failed"
  /** En repair/verify-körning äger redan versionen (samtidig körning). */
  | "repairing"
  /** En nyare version finns — reparera den senaste i stället. */
  | "superseded"
  /** Kunde inte startas (kvalitetskontroll otillgänglig / DB ej konfigurerad). */
  | "unavailable"
  /**
   * PR E (`SM-223`): skyddet mot omtag på vår bekostnad stoppade fixern
   * (tre per version, tio per konto och dygn). Inget debiterades.
   */
  | "our_cost_guard";

export interface RunDeployBuildRepairResult {
  status: DeployRepairStatus;
  summary?: string | null;
  repairAvailableAt?: string | null;
  /** Rådsignal från `triggerBuildErrorRepair` — endast för loggning/debug. */
  skippedReason?: string;
  /**
   * SM-199: loopen kördes på vår bekostnad: vårt eget fel (en krasch, fixerns
   * leverantör) eller ett fel som loopen inte kunde visa ligger i koden innan
   * fixern körde (samordnarens beslut 2026-12-14). Bokningen lämnas tillbaka.
   */
  ourFault?: true;
  /**
   * Samordnarens beslut 2026-12-14: vår byggkontroll klarade versionens kod
   * som den var, så felet ligger inte i sajtens kod (värdtjänstens register,
   * nät, kvot eller en incident). Ingen fixer kördes.
   */
  notCodeError?: true;
  /** PR E: skyddets avslag, för svaret (status `our_cost_guard`). */
  ourCostGuard?: OurCostGuardRefusal;
}

export interface RunDeployBuildRepairParams {
  chatId: string;
  versionId: string;
  /** Intern `deployments.id` — stämplas i repair-kuvertet (SM-003). */
  deploymentId: string;
  /** Vercels deployment-id — används för best-effort byggloggshämtning. */
  vercelDeploymentId?: string | null;
  /** Feltext som redan finns (från deploy-error-loggen), fallback för kontext. */
  fallbackMessage: string;
  /**
   * SM-198/SM-199: route:ns begäran, efter dess kostnadskontroll (`ordinaryPaid`
   * när kreditgrinden släppte in den som betald). Loopens utslag namnger den,
   * och den är versionens öppna reparation medan loopen kör.
   */
  repairRequest?: QualityGateRepairRequest;
}

/**
 * Kör en repair mot `versionId` med den failade deployens bygg-fel som kontext.
 * Idempotens + tenant-guard hanteras av route:n; här förlitar vi oss dessutom
 * på `triggerBuildErrorRepair`s lease + `inflight`-dedup så samma version aldrig
 * repareras dubbelt parallellt.
 */
export async function runDeployBuildRepair(
  params: RunDeployBuildRepairParams,
): Promise<RunDeployBuildRepairResult> {
  const { chatId, versionId, deploymentId, vercelDeploymentId, fallbackMessage, repairRequest } = params;

  // Repair kräver DB + konfigurerad kvalitetskontroll (preview-host verify).
  // Skilj detta miljöfall från "redan igång" (inflight) så UI:t inte felaktigt
  // säger "reparation pågår" när gaten i själva verket saknas.
  if (!dbConfigured || !isQualityGateConfigured()) {
    return { status: "unavailable", skippedReason: "quality_gate_unconfigured" };
  }

  // Best-effort: hämta faktisk Vercel-byggloggtext (kort timeout, aldrig
  // blockerande). Faller tillbaka på den feltext som redan loggats.
  const logText = vercelDeploymentId
    ? await withRepairPhaseSignal(
        { chatId, versionId, phase: "build_log" },
        () =>
          getVercelDeploymentBuildLogText(vercelDeploymentId, { timeoutMs: 4000 }).catch(
            () => null,
          ),
      )
    : null;
  const message = logText && logText.trim().length > 0 ? logText.trim() : fallbackMessage;

  // Ref-wrapper: `onRepairAvailable` muteras inuti en closure, vilket TS inte
  // spårar på en rak `let` (skulle smalna till `null`/`never` efter await:en).
  // Att läsa en objekt-property ger dess deklarerade typ, så narrowing funkar.
  const repairPayloadRef: {
    current: {
      versionId: string;
      summary: string | null;
      repairAvailableAt: string | null;
    } | null;
  } = { current: null };

  // Bind loopen till route:ns maxDuration (endpointet är synkront).
  const repairDeadlineEpochMs = Date.now() + REPAIR_LOOP_BUDGET_MS;

  const outcome = await triggerBuildErrorRepair({
    chatId,
    versionId,
    buildError: {
      stage: "vercel-deploy",
      message,
      failureCode: null,
    },
    // Ö3: manuellt knapptryck — kringgå auto-repair-env-gaten. Detta redeployar
    // ALDRIG; det producerar bara en `repair_available`-version.
    force: true,
    repairDeadlineEpochMs,
    repairProvenance: {
      origin: DEPLOY_REPAIR_ORIGIN,
      deploymentId,
    },
    onRepairAvailable: (payload) => {
      repairPayloadRef.current = payload;
    },
    ...(repairRequest && { repairRequest }),
  });

  const ourCost = outcome.ourCost === true;
  if (outcome.ourCostGuard) {
    // PR E: no fixer ran; the run is ours and its booking goes back.
    return { status: "our_cost_guard", ourFault: true, ourCostGuard: outcome.ourCostGuard };
  }
  if (outcome.repairAvailable && repairPayloadRef.current) {
    return {
      status: "repair_available",
      summary: repairPayloadRef.current.summary,
      repairAvailableAt: repairPayloadRef.current.repairAvailableAt,
      ...(ourCost && { ourFault: true as const }),
      ...(outcome.codeCheck === "not_reproduced" && { notCodeError: true as const }),
    };
  }

  if (outcome.verification?.kind === "superseded") {
    return { status: "superseded", skippedReason: outcome.skippedReason ?? outcome.verification.cause };
  }
  if (
    outcome.verification?.kind === "stop" &&
    (outcome.verification.reason === "lease_lost" || outcome.verification.reason === "time_budget_exceeded")
  ) {
    // Our time budget or our lease: the loop's run is our cost.
    return { status: "unavailable", skippedReason: outcome.verification.reason, ourFault: true };
  }

  switch (outcome.skippedReason) {
    case "lease_busy":
    case "not_eligible":
      // Gate/DB är redan bekräftat konfigurerade ovan, så `not_eligible` betyder
      // här process-lokal inflight → en samtidig repair/verify äger versionen.
      return { status: "repairing", skippedReason: outcome.skippedReason };
    case "not_latest":
      return { status: "superseded", skippedReason: outcome.skippedReason };
    case "no_files":
    case "auto_repair_disabled":
    case "f3_readiness_hold":
      return { status: "unavailable", skippedReason: outcome.skippedReason };
    default:
      // Loopen kördes (started) men sparade ingen repair → kunde inte fixa.
      if (!outcome.started) return { status: "unavailable" };
      return ourCost || (outcome.verification?.kind === "stop" && outcome.verification.gateVerdict === "our_fault")
        ? { status: "failed", ourFault: true }
        : { status: "failed" };
  }
}
