/**
 * F3 trigger — "Bygg integrationer".
 *
 * Validates that the user has supplied real values for every tier-3 env
 * key required by the design version, and (when ready) returns the
 * payload the client uses to POST the regular `/stream` endpoint with
 * `meta.lifecycleStage: "integrations"` and `meta.parentVersionId`
 * pointing at the F2 version we forked from.
 *
 * Responses:
 *  - `200 OK` with the normal F3 stream metadata when at least one planned
 *    integration dossier still needs to be wired (or a detected integration
 *    has a real build requirement).
 *  - `200 OK` with `action: "deterministic_release"` when no planned dossier
 *    remains to be installed and the already-present integration code needs no
 *    real build key. This route then forks a new F3 row from the exact F2 files,
 *    and the client runs ReleaseGate without a general F3 LLM round.
 *  - `412 Precondition Failed` with `{ ready: false, missingByIntegration }`
 *    — show the env form and have the user fill in the missing keys.
 *  - `404 Not Found` — chat or version not visible to caller.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getEngineChatByIdForRequest,
  getEngineVersionForChatByIdForRequest,
} from "@/lib/tenant";
import {
  createDraftVersion,
  appendF3ApprovedToSnapshot,
  getLatestVersion,
  getPreferredVersion,
  getVersionsByChat,
} from "@/lib/db/chat-repository-pg";
import { getVersionFiles } from "@/lib/gen/version-manager";
import { KOSTNADSFRI_DRAFT_EDIT_KIND, KOSTNADSFRI_DRAFT_NEEDS_BUILD } from "@/lib/kostnadsfri/draft-version";
import {
  getDossiersByCapability,
  resolvePendingIntegrationDossiers,
} from "@/lib/gen/dossiers";
import { resolveProviderContractDossierPlan } from "@/lib/gen/contract/provider-compatibility";
import {
  detectProjectProviderEvidence,
  projectProviderEvidenceMatchesContract,
} from "@/lib/gen/contract/project-provider-evidence";
import { readProviderContractsFromSnapshot } from "@/lib/gen/orchestration-snapshot";
import { getPreGenerationContractsConfigFromManifest } from "@/lib/ai-models/load-manifest";
import { integrationRegistryByKey } from "@/lib/integrations/registry";
import {
  checkTier3ReadinessForVersion,
} from "@/lib/gen/verify/tier3-readiness";
import { hasRequiredRealBuildKeys } from "@/lib/integrations/tier3-build-spec";
import { pendingMarketDataOrder } from "@/lib/gen/verify/market-data-order";
import { logTier3MissingEnvBlockedDetached } from "@/lib/integrations/log-tier3-missing-env";
import {
  chatGenerationLockFailureResponse,
  withChatWriteLock,
} from "@/lib/gen/stream/generation-lock";

export const runtime = "nodejs";

const requestSchema = z.object({
  versionId: z.string().min(1).optional(),
});

export async function POST(
  request: Request,
  ctx: { params: Promise<{ chatId: string }> },
) {
  try {
    const { chatId } = await ctx.params;
    const body = (await request.json().catch(() => ({}))) as unknown;
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const chat = await getEngineChatByIdForRequest(request, chatId);
    if (!chat) {
      return NextResponse.json({ error: "Chat not found" }, { status: 404 });
    }

    const requestedVersion = parsed.data.versionId
      ? await getEngineVersionForChatByIdForRequest(
          request,
          chat.id,
          parsed.data.versionId,
        )
      : null;
    if (parsed.data.versionId && !requestedVersion) {
      // Do not silently replace an explicit foreign/missing version id with
      // this chat's latest version. The deterministic ReleaseGate must stay
      // bound to the exact tenant-scoped F2 version the user selected.
      return NextResponse.json({ error: "Version not found for chat" }, { status: 404 });
    }
    const preferredVersion = await getPreferredVersion(chat.id);
    const latestVersion = preferredVersion ?? (await getLatestVersion(chat.id));
    if (
      requestedVersion?.version &&
      preferredVersion &&
      preferredVersion.chat_id === chat.id &&
      preferredVersion.lifecycle_stage !== "integrations" &&
      preferredVersion.id !== requestedVersion.version.id
    ) {
      return NextResponse.json(
        {
          ready: false,
          reason: "stale_design_version",
          requestedVersionId: requestedVersion.version.id,
          latestVersionId: preferredVersion.id,
          message:
            "En nyare designversion finns. Välj den senaste versionen innan du bygger integrationer.",
        },
        { status: 409 },
      );
    }

    const baseVersion = requestedVersion?.version ?? latestVersion;
    if (!baseVersion || baseVersion.chat_id !== chat.id) {
      return NextResponse.json(
        { error: "No design version found for this chat." },
        { status: 404 },
      );
    }

    if (baseVersion.edit_kind === KOSTNADSFRI_DRAFT_EDIT_KIND) {
      // Kampanjens utkast är en förlaga, aldrig en designversion att bygga integrationer på.
      return NextResponse.json(
        { ready: false, reason: KOSTNADSFRI_DRAFT_NEEDS_BUILD.error, message: KOSTNADSFRI_DRAFT_NEEDS_BUILD.message },
        { status: 409 },
      );
    }

    if (baseVersion.lifecycle_stage === "integrations") {
      return NextResponse.json(
        {
          ready: false,
          reason: "already_integrations",
          message:
            "Den här versionen är redan en integrationsversion. Välj designversionen att forka från.",
        },
        { status: 409 },
      );
    }

    const versionFiles = await getVersionFiles(baseVersion.id).catch(() => null);
    if (!versionFiles) {
      return NextResponse.json(
        {
          ready: false,
          reason: "version_files_unavailable",
          parentVersionId: baseVersion.id,
          message: "Kunde inte läsa versionens filer — kan inte avgöra integrationsarbetet.",
        },
        { status: 409 },
      );
    }
    const providerContracts = readProviderContractsFromSnapshot(
      chat.orchestration_snapshot as Record<string, unknown> | null,
    );
    const providerEvidence = detectProjectProviderEvidence(
      versionFiles,
      getPreGenerationContractsConfigFromManifest().providerRules,
    );
    const unresolvedProviderContract = providerContracts.find(
      (contract) =>
        contract.dossierCapability &&
        (contract.status === "unresolved" || !contract.providerKey),
    );
    if (unresolvedProviderContract) {
      return NextResponse.json(
        {
          ready: false,
          reason: "integration_contract_unresolved",
          capability: unresolvedProviderContract.dossierCapability,
          message: "Välj integrationsleverantör innan integrationsbygget startas.",
        },
        { status: 409 },
      );
    }

    const genericProviderKeys: string[] = [];
    for (const contract of providerContracts) {
      if (!contract.providerKey || !contract.dossierCapability || contract.status !== "chosen") {
        continue;
      }
      const compatibility = resolveProviderContractDossierPlan({
        contract,
        contracts: providerContracts,
        projectFiles: versionFiles,
        projectProviderEvidence: providerEvidence,
      });
      if (compatibility.decisions.some((decision) => decision.reasonCode === "owned-path-conflict")) {
        return NextResponse.json(
          {
            ready: false,
            reason: "integration_migration_required",
            capability: contract.dossierCapability,
            provider: contract.provider,
            message: "Befintlig serverkod måste migreras innan leverantörens byggblock kan installeras.",
          },
          { status: 409 },
        );
      }
      const incompatibleMethod = compatibility.decisions.find(
        (decision) => decision.reasonCode === "method-incompatible",
      );
      if (incompatibleMethod) {
        const delivered = providerEvidence.some(
          (evidence) =>
            !evidence.dossierCapability &&
            evidence.providerKey.toLowerCase() ===
              incompatibleMethod.providerKey?.toLowerCase(),
        );
        if (delivered) continue;
        return NextResponse.json(
          {
            ready: false,
            reason: "integration_migration_required",
            capability: contract.dossierCapability,
            provider: incompatibleMethod.providerKey,
            message:
              "Den valda integrationsmetoden saknar ännu verifierad projektkod och kan inte byteforkas som färdig.",
          },
          { status: 409 },
        );
      }
      if (compatibility.dossierSelection.selected.length > 0) continue;
      if (projectProviderEvidenceMatchesContract(providerEvidence, contract)) continue;
      if (!integrationRegistryByKey.has(contract.providerKey)) {
        return NextResponse.json(
          {
            ready: false,
            reason: "integration_contract_unresolved",
            capability: contract.dossierCapability,
            provider: contract.provider,
            message: "Den valda leverantören saknar ett säkert byggkontrakt.",
          },
          { status: 409 },
        );
      }
      genericProviderKeys.push(contract.providerKey);
    }
    const pendingDossiers = resolvePendingIntegrationDossiers({
      snapshot: chat.orchestration_snapshot as Record<string, unknown> | null,
      versionFiles,
    });
    const pendingDossierIds = pendingDossiers.map((selected) => selected.entry.id);

    // `checkTier3ReadinessForVersion` is the shared owner used by the stream
    // route as well. It resolves snapshot ∪ version-presence, Product
    // Postcheck, and per-key build enforcement once, so the F3 entry points
    // cannot disagree about selected Byggblock or build blockers.
    let gate: Awaited<ReturnType<typeof checkTier3ReadinessForVersion>>;
    try {
      gate = await checkTier3ReadinessForVersion({
        versionId: baseVersion.id,
        orchestrationSnapshot: chat.orchestration_snapshot,
        projectId: chat.project_id,
        preloadedFiles: versionFiles,
        pendingApprovedProviderKeys: genericProviderKeys,
        pendingApprovedDossierIds: pendingDossierIds,
      });
    } catch (error) {
      console.warn("[finalize-design] F3 readiness unavailable:", error);
      return NextResponse.json(
        {
          ready: false,
          reason: "version_files_unavailable",
          parentVersionId: baseVersion.id,
          message:
            "Kunde inte läsa versionens filer — kan inte avgöra om integrationsbygget är redo. Ladda om och försök igen.",
        },
        { status: 409 },
      );
    }

    if (
      !gate.ok &&
      (gate.reason === "product_postcheck_blocked" ||
        gate.reason === "product_postcheck_pending" ||
        gate.reason === "product_postcheck_indeterminate" ||
        gate.reason === "product_postcheck_superseded")
    ) {
      const retryable = gate.retryable === true;
      const message =
        gate.reason === "product_postcheck_blocked"
          ? "Integrationsbygget är spärrat av Product Postcheck. Åtgärda blockerande previewproblem i designläget innan du bygger integrationer."
          : gate.reason === "product_postcheck_superseded"
            ? "Produktkontrollen ersattes av en nyare preview — försök igen."
            : "Produktkontrollens dom saknas eller kunde inte läsas — försök igen.";
      return NextResponse.json(
        {
          ready: false,
          reason: gate.reason,
          parentVersionId: baseVersion.id,
          verdict: gate.verdict,
          retryable,
          message,
        },
        { status: 409 },
      );
    }

    if (!gate.ok && gate.reason === "version_files_unavailable") {
      return NextResponse.json(
        {
          ready: false,
          reason: "version_files_unavailable",
          parentVersionId: baseVersion.id,
          message:
            "Kunde inte läsa versionens filer — kan inte avgöra om integrationsbygget är redo. Ladda om och försök igen.",
        },
        { status: 409 },
      );
    }

    if (!gate.ok && gate.reason === "missing_env") {
      // R7: durable observation for /logg — best-effort, never blocks 412.
      logTier3MissingEnvBlockedDetached({
        chatId,
        versionId: baseVersion.id,
        projectId: chat.project_id ?? null,
        missingByIntegration: gate.readiness.missingByIntegration,
        source: "finalize-design",
      });
      return NextResponse.json(
        {
          ready: false,
          parentVersionId: baseVersion.id,
          projectId: chat.project_id,
          missingByIntegration: gate.readiness.missingByIntegration,
          requirements: gate.spec.requirements,
          message:
            "Tunga integrationer kräver riktiga env-variabler innan integrationsbygget kan köras.",
        },
        { status: 412 },
      );
    }

    if (!gate.ok) {
      return NextResponse.json(
        {
          ready: false,
          parentVersionId: baseVersion.id,
          message: "Kunde inte avgöra om integrationsbygget är redo. Ladda om och försök igen.",
        },
        { status: 409 },
      );
    }

    // A valid gate has a spec. A planned dossier always needs one LLM round so
    // its provider-specific files can be installed, independently of env-key
    // enforcement. Only when no dossier remains pending may an empty/no-build-
    // key spec use the byte-for-byte F3 fork below.
    const requirements = gate.spec.requirements;
    const hasPlannedProviders = pendingDossiers.length > 0 || genericProviderKeys.length > 0;
    if (hasPlannedProviders) {
      const pendingCapabilities = Array.from(
        new Set([
          ...pendingDossiers.map((selected) => selected.entry.capability),
          ...providerContracts
            .filter((contract) => contract.providerKey && genericProviderKeys.includes(contract.providerKey))
            .map((contract) => contract.dossierCapability)
            .filter((capability): capability is string => Boolean(capability)),
        ]),
      );
      // Godkännandet ERSÄTTER tidigare val för samma capability. Selektionen
      // tillåter bara ett syskon per capability, så ett kvarliggande
      // `clerk-auth` (godkänt förut, aldrig levererat) skulle mata
      // `dossierProviderHints` samtidigt som det nyvalda `supabase-auth` — och
      // vid dubbelträff föredrar `pickForCapability` defaulten, alltså byggs
      // fel provider. Peka ut syskonen så unionen får släppa dem.
      const approvedIds = new Set(pendingDossierIds);
      const supersededDossierIds = pendingCapabilities.flatMap((capability) =>
        getDossiersByCapability(capability)
          .map((sibling) => sibling.id)
          .filter((id) => !approvedIds.has(id)),
      );
      try {
        // A build running in this chat replaces the snapshot when it finishes
        // and would drop this approval: same gate and 409 as the F3 fork below.
        const persisted = await withChatWriteLock(chat.id, () => appendF3ApprovedToSnapshot(
          chat.id,
          pendingCapabilities,
          [...pendingDossierIds, ...genericProviderKeys],
          supersededDossierIds,
        ));
        if (persisted.status === "held") {
          return chatGenerationLockFailureResponse("held", { chatId: chat.id });
        }
        if (!persisted.value) throw new Error("approval snapshot was not updated");
      } catch (error) {
        console.warn("[finalize-design] planned dossier approval unavailable:", error);
        return NextResponse.json(
          {
            ready: false,
            reason: "f3_approval_unavailable",
            parentVersionId: baseVersion.id,
            message:
              "Kunde inte låsa de planerade byggblocken för F3. Försök igen.",
          },
          { status: 409 },
        );
      }

    }

    if (hasPlannedProviders || pendingMarketDataOrder(chat.messages ?? [], baseVersion, versionFiles, chat.quick_edit_version_ids)) {
      return NextResponse.json({
        ready: true,
        parentVersionId: baseVersion.id,
        requirements,
        plannedDossierIds: pendingDossierIds,
        plannedProviderKeys: genericProviderKeys,
        streamMeta: {
          lifecycleStage: "integrations",
          parentVersionId: baseVersion.id,
        },
      });
    }

    if (!hasRequiredRealBuildKeys(gate.spec)) {
      if (typeof baseVersion.files_json !== "string" || !baseVersion.files_json.trim()) {
        return NextResponse.json(
          {
            ready: false,
            reason: "version_files_unavailable",
            parentVersionId: baseVersion.id,
            message:
              "Kunde inte läsa versionens exakta filer — kan inte skapa integrationsversionen.",
          },
          { status: 409 },
        );
      }

      // Sequential retries reuse the exact same deterministic child. Comparing
      // the stored files_json guarantees this never mistakes a real LLM-built
      // F3 child for the exact-file fork.
      let f3Version: Awaited<ReturnType<typeof createDraftVersion>>;
      let existingFork: Awaited<
        ReturnType<typeof getVersionsByChat>
      >[number] | undefined;
      try {
        // The fork is the chat's newest version and ReleaseGate runs on it
        // next. A build running in this chat would save its own version after
        // it, from its old base: same gate and 409 as every writer that is not
        // a build, around the lookup and the fork together.
        const forked = await withChatWriteLock(chat.id, async () => {
          const exactForks = (await getVersionsByChat(chat.id)).filter(
            (version) =>
              version.lifecycle_stage === "integrations" &&
              version.parent_version_id === baseVersion.id &&
              version.files_json === baseVersion.files_json,
          );
          const reused =
            exactForks.find(
              (version) =>
                version.release_state === "promoted" &&
                version.verification_state === "passed",
            ) ?? exactForks[0];
          return {
            reused,
            version:
              reused ??
              (await createDraftVersion(
                chat.id,
                null,
                baseVersion.files_json,
                undefined,
                {
                  stage: "integrations",
                  parentVersionId: baseVersion.id,
                  // Copy the F2 base's persisted dossier env keys for consistency
                  // with the exact-file fork. Harmless on an F3 row: the mock-seed
                  // only runs for design-stage previews.
                  selectedDossierEnvKeys:
                    Array.isArray(baseVersion.selected_dossier_env_keys) &&
                    baseVersion.selected_dossier_env_keys.length > 0
                      ? baseVersion.selected_dossier_env_keys
                      : null,
                },
              )),
          };
        });
        if (forked.status === "held") {
          return chatGenerationLockFailureResponse("held", { chatId: chat.id });
        }
        existingFork = forked.value.reused;
        f3Version = forked.value.version;
      } catch (error) {
        console.warn("[finalize-design] deterministic F3 fork unavailable:", error);
        return NextResponse.json(
          {
            ready: false,
            reason: "f3_fork_unavailable",
            parentVersionId: baseVersion.id,
            message:
              "Kunde inte skapa integrationsversionen just nu. Försök igen.",
          },
          { status: 409 },
        );
      }
      const alreadyPromoted =
        f3Version.release_state === "promoted" &&
        f3Version.verification_state === "passed";

      return NextResponse.json({
        ready: true,
        action: "deterministic_release",
        parentVersionId: baseVersion.id,
        versionId: f3Version.id,
        lifecycleStage: "integrations",
        gateRequired: !alreadyPromoted,
        reused: Boolean(existingFork),
        releaseState: f3Version.release_state,
        verificationState: f3Version.verification_state,
        requirements,
        message:
          alreadyPromoted
            ? "Den exakta integrationsversionen är redan godkänd av ReleaseGate."
            : "Byggblocket behåller designversionens visuella fallback. ReleaseGate körs på en exakt integrationsversion utan LLM-generering.",
      });
    }

    return NextResponse.json({
      ready: true,
      parentVersionId: baseVersion.id,
      requirements,
      streamMeta: {
        lifecycleStage: "integrations",
        parentVersionId: baseVersion.id,
      },
    });
  } catch (err) {
    console.error("[finalize-design] Error:", err);
    return NextResponse.json({ error: "Failed to finalize design" }, { status: 500 });
  }
}
