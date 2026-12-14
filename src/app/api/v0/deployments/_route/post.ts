import { after, NextResponse } from "next/server";
import { withRateLimit } from "@/lib/rate-limit";
import { FEATURES } from "@/lib/config";
import { backupPublishedVersion } from "@/lib/github/sites-backup";
import { waitForVercelDeploymentReady } from "@/lib/vercel/wait-for-deployment-ready";
import {
  createDeploymentRecord,
  getLatestReadyDeploymentIdentityForChat,
  resolveCanonicalVercelProjectForDomain,
  updateDeploymentStatus,
} from "@/lib/deployment";
import { materializeImagesInTextFiles, type ImageAssetStrategy } from "@/lib/images/image-assets";
import {
  createVercelDeployment,
  checkVercelProjectDomain,
  buildGeneratedVercelProjectName,
  ensureVercelProject,
  mapVercelReadyStateToStatus,
  sanitizeVercelProjectName,
  syncEnvVarsToVercelProject,
  toVercelFilesFromTextFiles,
} from "@/lib/vercel/vercel-deploy";
import { getAppProjectByIdForRequest, getEngineVersionForChatByIdForRequest } from "@/lib/tenant";
import { requireNotBot } from "@/lib/bot-protection";
import { devLogAppend } from "@/lib/logging/dev-log";
import { prepareCredits } from "@/lib/credits/server";
import { InsufficientCreditsError } from "@/lib/db/services/transactions";
import { getVersionFilesSnapshot } from "@/lib/gen/version-manager";
import { logDeployError } from "@/lib/deploy/deploy-error-log";
import { DeploymentInProgressError } from "@/lib/deploy/deployment-in-progress";
import { recordDeployResultForVersion } from "@/lib/db/services/generation-telemetry";
import {
  resolveDeployReleaseGate,
  resolveDeployTypecheckAdvisoryGate,
} from "@/lib/db/engine-version-lifecycle";
import {
  createEngineVersionErrorLogs,
  getEngineVersionErrorLogs,
} from "@/lib/db/services/version-errors";
import { resolveLatestGateAdvisoryChecks } from "@/lib/gen/verify/gate-failure-summary";
import { buildDeployReadiness } from "@/lib/deploy/deploy-readiness";
import { resolvePackageTreePublishGate } from "@/lib/deploy/package-tree-publish-gate";
import {
  resolveProjectEnv,
  resolveEnvRequirementsFromVersionFiles,
} from "@/lib/projects/project-env-resolver";
import { resolveSelectedDossiersWithVersionPresence } from "@/lib/gen/dossiers/version-presence";
import {
  clearProjectCustomDomainVerification,
  getProjectData,
  saveProjectData,
  setProjectVercelLink,
} from "@/lib/db/services/projects";
import { readSeoPreferencesFromMeta } from "@/lib/projects/preferences-schema";
import { readBusinessFactsForDeploy } from "@/lib/projects/business-facts-schema";
import { applyBusinessFactsToFiles } from "@/lib/projects/business-facts-module";
import { chatUsesVerbatimRepo } from "@/lib/gen/export/build-exportable-project";
import { buildPortalStatusMetaPatch } from "@/lib/projects/portal-status";
import { resolveDeploySeoOptions } from "../resolve-seo";
import { runSeoPublishPass } from "@/lib/seo";
import { resolveSeoCopyModelId, toSeoReportPayload } from "../seo-publish";
import { isGeneratedEnvLocalPath } from "@/lib/gen/export/strip-env-local-for-zip";
import { buildEnvDegradationWarnings } from "../env-degradation-warnings";
import {
  isGitPreviewVercelHost,
  normalizeDomainHostname,
  persistableDeploymentUrl,
  resolveLiveUrl,
  selectCurrentProductionIdentityUrl,
} from "@/lib/live-site-url";
import { proveCanonicalHttps } from "@/lib/deploy/canonical-https-proof";
import {
  applyCanonicalHostRedirect,
  applyCanonicalMetadataToFiles,
  isCanonicalAddressContractEnabled,
  prepareCanonicalAddressContract,
  shouldProbeCanonicalHttps,
} from "@/lib/deploy/canonical-site-address";
import {
  collectBrandedPilotCapabilitySignals,
  resolveBrandedPilotArtifactReview,
  resolveBrandedPilotRuntimeActivation,
} from "@/lib/branded-pilot-eligibility";
import { createDeploymentSchema } from "./schema";
import { classifyDeployError } from "./error-mapping";
import { runPreDeployFixPipeline, shouldSkipPreDeployAutoFix } from "./pre-deploy-fix";

/** Ledgernyckeln för en publicerings debitering och dess återbetalning. */
function deployCreditIdempotencyKey(deploymentId: string): string {
  return `deploy:${deploymentId}`;
}

export const DEPLOY_CREDIT_REFUND_FAILED_CATEGORY = "deploy:credit-refund-failed";
const DEPLOY_REFUND_ATTEMPTS = 2;

/**
 * G1/G10 (bugglistan F-11): en publicering som aldrig nådde Vercel debiteras
 * inte. Återbetalningen bär debiteringens nyckel, så ett andra försök efter ett
 * tillfälligt fel ger samma rad, aldrig en dubbel återbetalning. Tidigare
 * loggades ett fel bara med `console.error` och försvann.
 *
 * Faller båda försöken: larm med fast tagg och en loggrad på versionen
 * (backoffice och `/logg`). Spåret för manuell rättning är ledgerraden med
 * nyckeln `deploy:<deploymentId>` som saknar en återbetalningsrad med samma
 * nyckel, och deploy-raden i `error`.
 */
async function refundDeployCredits(
  creditCheck: { refund: () => Promise<void>; cost?: number; user?: { id: string } },
  context: { chatId: string; versionId: string; deploymentId: string },
): Promise<boolean> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= DEPLOY_REFUND_ATTEMPTS; attempt += 1) {
    try {
      await creditCheck.refund();
      return true;
    } catch (refundErr) {
      lastError = refundErr;
    }
  }
  const idempotencyKey = deployCreditIdempotencyKey(context.deploymentId);
  const credits = creditCheck.cost ?? null;
  console.error(
    "[credits] deploy_refund_failed",
    { deploymentId: context.deploymentId, chatId: context.chatId, credits, idempotencyKey },
    lastError,
  );
  try {
    await createEngineVersionErrorLogs(
      [
        {
          chatId: context.chatId,
          versionId: context.versionId,
          level: "error",
          category: DEPLOY_CREDIT_REFUND_FAILED_CATEGORY,
          message: `Publiceringen misslyckades och ${credits ?? "okänt antal"} credits kunde inte återbetalas automatiskt. Återbetala för hand.`,
          meta: {
            deploymentId: context.deploymentId,
            userId: creditCheck.user?.id ?? null,
            credits,
            idempotencyKey,
          },
        },
      ],
      { lockTimeoutMs: 2_000 },
    );
  } catch (logErr) {
    console.error("[credits] deploy_refund_failed: version log not written", logErr);
  }
  return false;
}

export async function POST(req: Request) {
  return withRateLimit(req, "deployment:create", async () => {
    try {
      const botError = requireNotBot(req);
      if (botError) return botError;

      const body = await req.json().catch(() => ({}));
      const validationResult = createDeploymentSchema.safeParse(body);
      if (!validationResult.success) {
        return NextResponse.json(
          { error: "Validation failed", details: validationResult.error.issues },
          { status: 400 },
        );
      }

      const {
        chatId,
        versionId,
        projectName,
        target,
        imageStrategy,
        projectId,
        precheckOnly,
        skipAutoFix,
        seo: bodySeo,
      } = validationResult.data;
      const skipPreDeployAutoFix = shouldSkipPreDeployAutoFix(skipAutoFix);
      const resolvedImageStrategy: ImageAssetStrategy =
        imageStrategy ?? (process.env.BLOB_READ_WRITE_TOKEN ? "blob" : "external");
      const deployTarget = target === "preview" ? "preview" : "production";

      let creditCheck: Awaited<ReturnType<typeof prepareCredits>> | null = null;
      if (!precheckOnly) {
        const prepared = await prepareCredits(
          req,
          deployTarget === "preview" ? "deploy.preview" : "deploy.production",
          { target: deployTarget },
        );
        if (!prepared.ok) {
          return prepared.response;
        }
        creditCheck = prepared;
      }

      // Tenant-scoped resolution: the version AND its engine chat must belong to
      // the caller's own app-project. `getEngineVersionForChatByIdForRequest`
      // resolves the version, confirms it belongs to `chatId`, and confirms the
      // chat's `app_projects` row is owned by the requester (via the same guard
      // as GET/link/verify) — otherwise it returns null. This closes the
      // orphan-chat hole: previously an attacker who knew a valid
      // `chatId`+`versionId` for a chat with `project_id = null` could publish
      // that (another tenant's) version under their OWN body `projectId`,
      // because only the body project was tenant-checked. The chat/version were
      // fetched with the unscoped `getChat`/`getVersionById`.
      const scoped = await getEngineVersionForChatByIdForRequest(req, chatId, versionId);
      if (!scoped) {
        // Generic 404 for "no such version", "version not in chat", orphan chat
        // and cross-tenant alike — never reveal whether the resource exists for
        // another tenant.
        return NextResponse.json({ error: "Version not found" }, { status: 404 });
      }
      const { chat: engineChat, version: engineVersion } = scoped;
      // Publicera-lås (Ö1): hård ReleaseGate för F3/integrations — endast
      // bevisat gröna versioner (`verification_state === "passed"` eller
      // `release_state === "promoted"`) får publiceras. F2/design behåller
      // det mjuka beteendet: bara `failed` blockerar. Preview påverkas inte —
      // detta är publish-vägen. `precheckOnly` rapporterar F3-gate-status i
      // svaret (`releaseGate`) i stället för att kasta, men `failed` ger
      // alltid 409 precis som tidigare.
      const releaseGate = resolveDeployReleaseGate(engineVersion);
      if (!releaseGate.allowed && (releaseGate.code === "DEPLOY_VERSION_FAILED" || !precheckOnly)) {
        return NextResponse.json(
          {
            error: releaseGate.message,
            code: releaseGate.code,
          },
          { status: 409 },
        );
      }
      // Publicera-lås för F2-advisory (2026-09-11): en designversion som
      // promotades med typecheck-varningar renderar i previewn men fäller
      // Vercels `next build`. Samma logg-projektion som readiness-routen läser
      // (`resolveLatestGateAdvisoryChecks`), så `canDeploy` och 409:an aldrig
      // säger olika. `precheckOnly` rapporterar i `typecheckGate` i stället för
      // att kasta, precis som `releaseGate`.
      //
      // Fail-closed (review #1329): grinden vilar på just den här loggen. Om
      // läsningen kastar får vi inte anta «inga varningar» och publicera —
      // en tom lista är exakt det som öppnar grinden. Bubbla upp som 503 så
      // klienten kan försöka igen; credits är ännu inte reserverade och
      // Vercel har inte anropats.
      let versionErrorLogs: Awaited<ReturnType<typeof getEngineVersionErrorLogs>>;
      try {
        versionErrorLogs = await getEngineVersionErrorLogs(versionId);
      } catch (logsErr) {
        console.error("[deploy] Failed to read version error logs for typecheck gate:", logsErr);
        return NextResponse.json(
          {
            error:
              "Kunde inte läsa versionens verifieringslogg; publiceringen stoppades för säkerhets skull. Försök igen om en stund.",
            code: "DEPLOY_GATE_LOGS_UNAVAILABLE",
          },
          { status: 503 },
        );
      }
      const typecheckGate = resolveDeployTypecheckAdvisoryGate({
        version: engineVersion,
        latestGateAdvisoryChecks: resolveLatestGateAdvisoryChecks(versionErrorLogs, {
          currentFilesRevision: engineVersion.files_revision ?? null,
        }),
      });
      if (!typecheckGate.allowed && !precheckOnly) {
        return NextResponse.json(
          {
            error: typecheckGate.message,
            code: typecheckGate.code,
          },
          { status: 409 },
        );
      }
      // The engine chat is tenant-guarded, so its `project_id` is an owned
      // app_projects id. A body `projectId` may only *confirm* that project —
      // it can never redirect the publish to a different (or foreign) project.
      const engineProjectId =
        typeof engineChat.project_id === "string" ? engineChat.project_id.trim() : "";
      if (!engineProjectId) {
        return NextResponse.json({ error: "Chat is not linked to a project" }, { status: 403 });
      }
      const requestedProjectId = projectId?.trim() || null;
      if (requestedProjectId && requestedProjectId !== engineProjectId) {
        return NextResponse.json(
          { error: "Project does not match chat ownership" },
          { status: 409 },
        );
      }
      // Defense-in-depth: re-confirm ownership of the resolved app-project and
      // fetch its persisted Vercel link (used for project-name reuse below).
      const ownedProject = await getAppProjectByIdForRequest(req, engineProjectId);
      if (!ownedProject) {
        return NextResponse.json(
          {
            error:
              "Project not found or access denied. Open the project again from the dashboard (session may have changed).",
            code: "DEPLOY_PROJECT_ACCESS",
          },
          { status: 403 },
        );
      }
      // Canonical Vercel project id + linked domain for this chat (BB#deploy4
      // + #519 P1/bugbot round 3): ONE call, so the domain the lock reports
      // (`linkedDomain`) and the project id it (and the deploy target below)
      // resolve to (`existingVercelProjectId`) can never diverge again — the
      // project-id priority MIRRORS whichever domain source actually won
      // (verified app_projects custom/branded domain → the generic
      // latest-deployment/app_projects-cache order; the legacy
      // `deployments.domain` row → that row's OWN id). See
      // `resolveCanonicalVercelProjectForDomain` in `deployment.ts` for the
      // full priority contract shared with the GET recheck below.
      const canonicalDomainProject = await resolveCanonicalVercelProjectForDomain(
        chatId,
        ownedProject,
      );
      const existingVercelProjectId = canonicalDomainProject.projectId;
      // Publicera-lås (Ö2 / A2): en kopplad custom-domän sitter på Vercel-
      // PROJEKTET (namn-baserat), inte på en enskild deployment. Om användaren
      // publicerar om med ett NYTT projectName skulle vi rikta mot ett annat
      // Vercel-projekt och lämna domänen kvar (orphan) på det gamla → domänen
      // pekar på gammal sajt. Därför: så länge en domän är kopplad för chatten
      // är projektnamnet LÅST. `precheckOnly` rapporterar låset i
      // `projectNameLock` i stället för att kasta (samma mönster som A1:s
      // `releaseGate`).
      const linkedDomain = canonicalDomainProject.domain;
      // Mirror the actual deployment target exactly. Once a provider project
      // is already known — either the persisted name cache OR the canonical
      // id above — a body `projectName` can NEVER retarget hosting:
      // `ensureVercelProject` below always resolves by id when one is known,
      // ignoring the requested name entirely. Legacy rows with no known
      // project at all derive the same collision-safe fallback name as the
      // deploy path, where the requested name genuinely determines the
      // brand-new project that gets created.
      const currentVercelProjectName = sanitizeVercelProjectName(
        (typeof ownedProject.vercel_project_name === "string"
          ? ownedProject.vercel_project_name.trim()
          : "") ||
          buildGeneratedVercelProjectName(
            ownedProject.name || `sajtmaskin-${chatId}`,
            engineProjectId,
          ),
      );
      // Bugbot (#519): trim the name cache — a whitespace-only
      // `vercel_project_name` must NOT count as a known project, or the lock
      // would compare two identical generated fallbacks (never locking) while
      // the deploy below targets a generated-name project the linked domain
      // may not be attached to. Matches the trim `currentVercelProjectName`
      // already applies.
      const hasKnownVercelProject = Boolean(
        (typeof ownedProject.vercel_project_name === "string" &&
          ownedProject.vercel_project_name.trim()) ||
        existingVercelProjectId,
      );
      const requestedVercelProjectName =
        typeof projectName === "string" && projectName.trim().length > 0
          ? hasKnownVercelProject
            ? currentVercelProjectName
            : buildGeneratedVercelProjectName(projectName, engineProjectId)
          : null;
      const projectNameLocked = Boolean(
        linkedDomain &&
        requestedVercelProjectName &&
        requestedVercelProjectName !== currentVercelProjectName,
      );
      const projectNameLock = {
        locked: projectNameLocked,
        domain: linkedDomain,
        currentProjectName: currentVercelProjectName,
        requestedProjectName: requestedVercelProjectName,
      };
      if (projectNameLocked && !precheckOnly) {
        return NextResponse.json(
          {
            error:
              `Projektnamnet är låst så länge domänen "${linkedDomain}" är kopplad. ` +
              `Publicera med samma namn ("${currentVercelProjectName}") eller koppla bort domänen först — ` +
              "ett nytt projektnamn skulle skapa ett nytt hosting-projekt och lämna domänen kvar på det gamla.",
            code: "DEPLOY_DOMAIN_LOCKED_PROJECT_NAME",
            projectNameLock,
          },
          { status: 409 },
        );
      }

      // One DB snapshot binds the A2 review inventory to the stored source
      // bytes. This is deliberately NOT final provider-artifact proof: autofix,
      // SEO and image materialization still run below, so runtime activation
      // remains closed until A4 can attest the final transformed files.
      const versionFilesSnapshot = await getVersionFilesSnapshot(versionId);
      const codeFiles = versionFilesSnapshot?.files ?? null;
      if (!versionFilesSnapshot || !codeFiles || codeFiles.length === 0) {
        return NextResponse.json({ error: "No files found for this version" }, { status: 404 });
      }
      // H01: publicera exakt den revision som grindades. ReleaseGate ovan
      // bedömde raden från `getEngineVersionForChatByIdForRequest`; filerna
      // kommer från en andra läsning. En in-place-sparning däremellan byter
      // `files_revision` på SAMMA versionId och nollställer verifieringen, så
      // utan jämförelsen skulle Vercel få innehåll som grinden aldrig såg (och
      // krediterna dras). Samma mönster som previewn (`ensure-version-preview`).
      // Grinden körs om på snapshotens egna livscykelfält, som kommer från
      // samma rad som filerna. Den skarpa vägen svarar 409 före debitering och
      // Vercel-anrop; `precheckOnly` rapporterar som för `releaseGate` ovan.
      const publishedFilesRevision = versionFilesSnapshot.filesRevision;
      if (!precheckOnly && publishedFilesRevision !== (engineVersion.files_revision ?? null)) {
        return NextResponse.json(
          {
            error:
              "Versionen ändrades medan publiceringen förbereddes, så den stämmer inte längre med det som godkändes. Inget publicerades och inga credits drogs. Försök igen.",
            code: "DEPLOY_VERSION_CHANGED",
            retryable: true,
          },
          { status: 409 },
        );
      }
      const snapshotReleaseGate = resolveDeployReleaseGate({
        lifecycleStage: versionFilesSnapshot.lifecycleStage,
        verificationState: versionFilesSnapshot.verificationState,
        releaseState: versionFilesSnapshot.releaseState,
      });
      if (
        !snapshotReleaseGate.allowed &&
        (snapshotReleaseGate.code === "DEPLOY_VERSION_FAILED" || !precheckOnly)
      ) {
        return NextResponse.json(
          {
            error: snapshotReleaseGate.message,
            code: snapshotReleaseGate.code,
          },
          { status: 409 },
        );
      }

      const selectedDossiers = resolveSelectedDossiersWithVersionPresence({
        snapshot: engineChat.orchestration_snapshot,
        versionFiles: codeFiles,
      });
      const brandedPilotReview = resolveBrandedPilotArtifactReview({
        projectId: engineProjectId,
        versionId,
        filesRevision: versionFilesSnapshot?.filesRevision,
        capabilities: collectBrandedPilotCapabilitySignals({
          snapshot: engineChat.orchestration_snapshot,
          selectedDossiers,
        }),
      });
      const brandedActivation = resolveBrandedPilotRuntimeActivation(brandedPilotReview);
      const hasExistingBrandedAlias = Boolean(ownedProject.branded_domain?.trim());
      const brandedPilotGate = {
        review: brandedPilotReview,
        activation: brandedActivation,
        existingAlias: hasExistingBrandedAlias,
        blocked: hasExistingBrandedAlias,
      };
      if (brandedPilotGate.blocked && !precheckOnly) {
        return NextResponse.json(
          {
            error:
              "Projektets befintliga Sajtmaskin-adress kräver A4:s säkra aktiveringsflöde innan sajten kan publiceras om. Den nuvarande publicerade versionen ligger kvar.",
            code: "DEPLOY_BRANDED_ALIAS_REPUBLISH_BLOCKED",
            brandedPilotGate,
          },
          { status: 409 },
        );
      }

      // The generated placeholder `.env.local` (injected for the shared
      // verify/quality-gate lane, see `strip-env-local-for-zip.ts`) must never
      // ship to Vercel: it can shadow the real values configured on the
      // project. The ZIP/download export already strips it at its boundary;
      // this is the same strip applied at the deploy-file-assembly boundary.
      // `env.example` is intentionally kept — Next.js never reads it.
      const textFiles = codeFiles
        .filter((f) => !isGeneratedEnvLocalPath(f.path))
        .map((f) => ({ name: f.path, content: f.content }));

      const projectEnv = await resolveProjectEnv(engineProjectId ?? null);

      // Read persisted SEO preferences from `project_data.meta.seo`. Body
      // override (parsed above as `bodySeo`) wins over persisted preferences;
      // canonical project URL wins over both at apply time. Guarded so that a
      // missing project_data row doesn't fail the deploy.
      let projectDataLoadFailed = false;
      const persistedProjectData = await getProjectData(engineProjectId).catch((loadErr) => {
        projectDataLoadFailed = true;
        console.warn("[deploy] Could not read project_data; SEO/business facts fall back:", loadErr);
        return null;
      });
      const persistedMeta =
        (persistedProjectData?.meta as Record<string, unknown> | null | undefined) ?? null;
      const persistedSeo = readSeoPreferencesFromMeta(persistedMeta);
      // Företagsuppgifter: rewritten into `lib/business-facts.ts` below so a
      // portal edit + "Publicera om" reaches the live site without regeneration.
      // `null` = unknown (read failed or namespace malformed) → the module is
      // left exactly as the version has it, never emptied.
      const persistedBusinessFacts = projectDataLoadFailed
        ? null
        : readBusinessFactsForDeploy(persistedMeta ?? {});

      const {
        files: fixedFiles,
        fixesApplied,
        warnings,
        invalidFiles,
      } = runPreDeployFixPipeline(textFiles, skipPreDeployAutoFix);
      const packageTreeGate = resolvePackageTreePublishGate({
        files: fixedFiles.map((file) => ({ path: file.name, content: file.content })),
        latestGateAdvisoryChecks: resolveLatestGateAdvisoryChecks(versionErrorLogs, { currentFilesRevision: publishedFilesRevision }),
        errorLogs: versionErrorLogs,
        // H01: revisionen för exakt de filer som kontrolleras här.
        filesRevision: publishedFilesRevision,
      });
      if (!packageTreeGate.allowed) {
        if (!warnings.includes(packageTreeGate.message)) {
          warnings.push(packageTreeGate.message);
        }
        if (!precheckOnly) {
          return NextResponse.json(
            {
              error: packageTreeGate.message,
              code: packageTreeGate.code,
              fixesApplied,
              preDeployWarnings: warnings,
            },
            { status: 409 },
          );
        }
      }
      // Align with the readiness route (`readiness/route.ts`): pass the
      // version's ACTUAL lifecycle stage + selected dossiers so deploy counts
      // env requirements the same way readiness does. Without this, deploy
      // always evaluated F2 (`design`) env logic — for an F3 (`integrations`)
      // project that meant tier-3 placeholder-covered keys were silently
      // treated as "covered" instead of counted toward the real requirement,
      // so deploy and readiness could disagree on the same version.
      const lifecycleStage =
        typeof engineVersion.lifecycle_stage === "string"
          ? engineVersion.lifecycle_stage
          : "design";
      const envGateActive = lifecycleStage === "integrations";
      // Ägarbeslut 2026-07-22: placeholders alltid tillåtna i F3 (opt-in-
      // flaggan `allowPlaceholdersInF3` är borttagen — demoläge är default).
      const allowPlaceholdersInF3 = envGateActive;
      // One owner (review round 2): snapshot ∪ version-presence — parity with
      // the readiness route's set is real now (both call the shared resolver),
      // not just claimed. `codeFiles` was already loaded above (single read).
      const envRequirements = resolveEnvRequirementsFromVersionFiles(
        fixedFiles.map((f) => ({ path: f.name, content: f.content })),
        projectEnv,
        {
          lifecycleStage: envGateActive ? "integrations" : "design",
          allowPlaceholdersInF3,
          selectedDossiers,
        },
      );
      // The deploy gate hard-blocks on `buildBlockingKeys` (see the 409 below),
      // the SAME list the F3 readiness gate uses
      // (`app/api/engine/chats/[chatId]/readiness/route.ts`). Keys covered by
      // harmless/tier-3 stub placeholders (`placeholderCoveredKeys`) are
      // surfaced as warnings instead — Vercel gets whatever the user has
      // stored, and the rest can be filled in later.
      const placeholderCoveredWarnings =
        envRequirements.placeholderCoveredKeys.length > 0
          ? [
              `Miljövariabler täckta av platshållare (deployas utan riktiga värden tills du fyller i dem): ${envRequirements.placeholderCoveredKeys.join(", ")}`,
            ]
          : [];
      const deployReadiness = buildDeployReadiness({
        missingEnvKeys: envRequirements.missingEnvKeys,
        preDeployWarnings: [...warnings, ...placeholderCoveredWarnings],
        invalidFilePaths: invalidFiles,
        packageTreeAllowed: packageTreeGate.allowed,
      });
      // Structured, per-key warning for the UI (product decision: NEVER a
      // hard block — demo sites with an info sign must stay publishable).
      // Covers `placeholderCoveredKeys` (fake/tier-3 data) and
      // `featureRuntimeKeys` (component shows a config banner at runtime).
      // Build-blocking keys are intentionally excluded — those hard-block
      // below via `DEPLOY_MISSING_ENV` (`buildBlockingKeys`).
      const envWarnings = buildEnvDegradationWarnings({
        placeholderCoveredKeys: envRequirements.placeholderCoveredKeys,
        featureRuntimeKeys: envRequirements.featureRuntimeKeys,
        detectedIntegrations: envRequirements.detectedIntegrations,
      });

      if (precheckOnly) {
        return NextResponse.json({
          precheckOnly: true,
          chatId,
          versionId,
          projectId: engineProjectId,
          deployReadiness,
          // Publicera-låsets status (Ö1): en skarp deploy av samma version
          // skulle 409:a när `allowed` är false — precheck rapporterar i
          // stället så UI:t kan visa blockern tillsammans med env-status.
          releaseGate,
          // F2-advisory-lås (2026-09-11): en skarp deploy skulle 409:a
          // `DEPLOY_TYPECHECK_ADVISORY` — precheck rapporterar i stället.
          typecheckGate,
          // Projektnamn-lås (Ö2 / A2): en skarp deploy med ett nytt projectName
          // skulle 409:a (`DEPLOY_DOMAIN_LOCKED_PROJECT_NAME`) när en domän är
          // kopplad — precheck rapporterar i stället så UI:t kan varna innan
          // användaren försöker byta namn.
          projectNameLock,
          brandedPilotGate,
          packageTreeGate,
          fixesApplied,
          preDeployWarnings: warnings,
          envWarnings,
          fileCount: fixedFiles.length,
        });
      }

      // R1 (Codex #443): the env gate is lifecycle-stage-dependent, mirroring
      // the readiness route (`app/api/engine/chats/[chatId]/readiness/route.ts`):
      //
      // - F3 (`integrations`): block on `buildBlockingKeys` — the SAME list the
      //   F3 readiness gate uses. `missingEnvKeys` also contains
      //   `feature-runtime`/`warn-only` keys (e.g. Resend `EMAIL_FROM`) that
      //   only degrade a single feature at runtime — blocking on those made
      //   deploy 409 while readiness said `canDeploy:true` (UI/API mismatch).
      // - F2 (`design`): block on `designDeployBlockingKeys` — the truly
      //   absent (`missingEnvKeys`) subset with `build` enforcement. The raw
      //   `missingEnvKeys` backstop also contained `feature-runtime`/
      //   `warn-only` keys (M#li2: Resend `EMAIL_FROM`/`CONTACT_EMAIL_TO`
      //   409'd a demo publish that readiness said was deployable). NOTE:
      //   `buildBlockingKeys` is still wrong for F2 — in design it also
      //   contains tier-3-placeholder-covered keys (allowPlaceholdersInF3 is
      //   always false there), so gating F2 on it would block demo publishes
      //   that must stay publishable (env-flow-f2-mute; bugbot high på #461).
      //
      // `missingEnvKeys` is still surfaced in `deployReadiness` for
      // observability in both stages.
      const envBlockingKeys = envGateActive
        ? envRequirements.buildBlockingKeys
        : envRequirements.designDeployBlockingKeys;
      if (envBlockingKeys.length > 0) {
        return NextResponse.json(
          {
            error:
              "Saknade miljövariabler måste konfigureras på projektet innan deploy (samma krav som i publiceringskollen).",
            code: "DEPLOY_MISSING_ENV",
            deployReadiness,
            buildBlockingKeys: envBlockingKeys,
            fixesApplied,
            preDeployWarnings: warnings,
          },
          { status: 409 },
        );
      }

      devLogAppend("latest", {
        type: "site.deploy.start",
        requestedChatId: chatId,
        requestedVersionId: versionId,
        source: "engine-postgres",
        target: deployTarget,
        imageStrategy: resolvedImageStrategy,
      });

      // SM-228 (G10): en publicering i taget per version. Raden skapas under ett
      // lås per version, och pågår redan en publicering av versionen nekas
      // anropet här, före debiteringen och Vercel-anropet. Gäller också två
      // flikar och en egen API-klient; inget hänger på vad klienten skickar.
      let deploymentId: string;
      try {
        deploymentId = await createDeploymentRecord({
          chatId,
          versionId,
        });
      } catch (claimErr) {
        if (claimErr instanceof DeploymentInProgressError) {
          console.info("[deploy] publish already in progress", {
            chatId,
            versionId,
            inProgressDeploymentId: claimErr.deploymentId,
          });
          return NextResponse.json(
            {
              error:
                "En publicering av den här versionen pågår redan. Vänta tills den är klar och försök sedan igen. Inga credits drogs för det här försöket.",
              code: "DEPLOY_ALREADY_IN_PROGRESS",
              inProgressDeploymentId: claimErr.deploymentId,
              retryable: true,
            },
            { status: 409 },
          );
        }
        throw claimErr;
      }

      // Pengaväg: track whether the credit debit landed so we can refund it if
      // the (irreversible) Vercel deploy fails after we charged. `deploymentDelivered`
      // flips true the moment Vercel accepts the deploy — after that a later error
      // (e.g. status/telemetry write) must NOT refund, or the user keeps a live
      // deploy AND their credits back.
      let creditCharged = false;
      let deploymentDelivered = false;

      try {
        // Charge before any external project/domain provisioning. Project and
        // alias creation are real provider-side resources too; an aborted
        // request must not create them for free. Any failure before Vercel
        // accepts the deployment is refunded by the catch block below.
        if (creditCheck) {
          try {
            // F-11: debiteringen nycklas på deploy-raden. Återbetalningen
            // återanvänder nyckeln, så den kan bara ske en gång (G10), och
            // ledgerraden pekar ut deployen vid en manuell rättning.
            await creditCheck.commit({
              rejectIfNegative: true,
              idempotencyKey: deployCreditIdempotencyKey(deploymentId),
            });
            creditCharged = true;
          } catch (chargeErr) {
            try {
              await updateDeploymentStatus(deploymentId, "error");
            } catch (statusErr) {
              console.error("[deploy] Failed to mark deployment as error:", statusErr);
            }
            if (chargeErr instanceof InsufficientCreditsError) {
              return NextResponse.json(
                {
                  error: `Du behöver ${chargeErr.required} credits för att publicera. Du har ${chargeErr.available}.`,
                  code: "DEPLOY_INSUFFICIENT_CREDITS",
                  insufficientCredits: true,
                  required: chargeErr.required,
                  current: chargeErr.available,
                },
                { status: 402 },
              );
            }
            console.error("[credits] Failed to charge deploy (pre-deploy):", chargeErr);
            return NextResponse.json(
              {
                error: "Kunde inte reservera credits för publicering. Försök igen.",
                code: "DEPLOY_CREDIT_CHARGE_FAILED",
              },
              { status: 402 },
            );
          }
        }

        // Reuse the SAME Vercel project across re-publishes: `existingVercelProjectId`
        // (BB#deploy4, resolved once above from the same source the domain
        // resolver uses) wins whenever a project is already known —
        // `ensureVercelProject` below resolves by that id and ignores the name
        // in that case. The generated fallback name only matters for a
        // genuinely first-ever deploy (no known project at all), where the
        // body name determines the brand-new project that gets created.
        const vercelProjectName = hasKnownVercelProject
          ? currentVercelProjectName
          : sanitizeVercelProjectName(
              buildGeneratedVercelProjectName(
                projectName || ownedProject.name || `sajtmaskin-${chatId}`,
                engineProjectId,
              ),
            );
        const currentCustomDomain = ownedProject.custom_domain?.trim() || null;
        let currentCustomDomainVerifiedAt = ownedProject.custom_domain_verified_at ?? null;
        let customDomainProviderStatus: "verified" | "invalid" | "unknown" = "verified";
        if (currentCustomDomain && currentCustomDomainVerifiedAt && existingVercelProjectId) {
          const customDomainValid = await checkVercelProjectDomain(
            existingVercelProjectId,
            currentCustomDomain,
          );
          if (customDomainValid === false) {
            await clearProjectCustomDomainVerification(engineProjectId, currentCustomDomain);
            currentCustomDomainVerifiedAt = null;
            customDomainProviderStatus = "invalid";
          } else if (customDomainValid === null) {
            customDomainProviderStatus = "unknown";
          }
        }
        // A2 is review/preparation only. A4 must bind the final transformed
        // artifact to a READY provider deployment before reserving or attaching
        // a branded alias. Provider/custom deploys without an existing alias
        // continue normally through this explicit non-branded identity.
        const publishedIdentity = {
          publishedSlug: ownedProject.published_slug?.trim() || null,
          brandedDomain: null,
          brandedDomainVerifiedAt: null,
          customDomain: currentCustomDomain,
          customDomainVerifiedAt: currentCustomDomainVerifiedAt,
        };
        const ensuredProject = await ensureVercelProject(
          vercelProjectName,
          existingVercelProjectId,
        );
        const verifiedLiveUrl = resolveLiveUrl({
          projectId: engineProjectId,
          versionId,
          brandedDomain: publishedIdentity.brandedDomain,
          brandedDomainVerifiedAt: publishedIdentity.brandedDomainVerifiedAt,
          customDomain: publishedIdentity.customDomain,
          customDomainVerifiedAt: publishedIdentity.customDomainVerifiedAt,
        });
        const featureRequested = isCanonicalAddressContractEnabled();
        const attestedProviderHost =
          ensuredProject.productionAliasStatus === "attested"
            ? ensuredProject.productionProviderAlias
            : null;
        const verifiedCustomerHosts = [
          currentCustomDomain && currentCustomDomainVerifiedAt ? currentCustomDomain : null,
          ownedProject.branded_domain?.trim() && ownedProject.branded_domain_verified_at
            ? ownedProject.branded_domain.trim()
            : null,
        ];
        const lastWorkingIdentityOptions = {
          vercelProjectId: ensuredProject.id,
          attestedProductionHost: attestedProviderHost,
          verifiedCustomerHosts,
          allowLastWorkingProvider: ensuredProject.productionAliasStatus === "unknown",
        };
        const lastWorkingSameProject = await getLatestReadyDeploymentIdentityForChat(
          chatId,
          lastWorkingIdentityOptions,
        ).catch(() => null);
        let httpsProof = null;
        if (customDomainProviderStatus === "invalid") {
          httpsProof = {
            status: "not_ready" as const,
            verdict: "invalid" as const,
            reason: "provider_invalid" as const,
          };
        } else if (
          customDomainProviderStatus === "unknown" &&
          shouldProbeCanonicalHttps({
            featureRequested,
            target: deployTarget,
            verifiedLiveUrl,
            attestedProviderHost,
          })
        ) {
          httpsProof = {
            status: "not_ready" as const,
            verdict: "unknown" as const,
            reason: "provider_unknown" as const,
          };
        } else if (
          shouldProbeCanonicalHttps({
            featureRequested,
            target: deployTarget,
            verifiedLiveUrl,
            attestedProviderHost,
          })
        ) {
          httpsProof = await proveCanonicalHttps({
            candidate: verifiedLiveUrl ?? "",
            projectId: engineProjectId,
            vercelProjectId: ensuredProject.id,
            providerStatus: "verified",
          });
        }
        const canonicalAddress = prepareCanonicalAddressContract({
          featureRequested,
          projectId: engineProjectId,
          vercelProjectId: ensuredProject.id,
          target: deployTarget,
          verifiedLiveUrl,
          verifiedProviderDomain: attestedProviderHost,
          verifiedCustomerHosts,
          providerAliasStatus: ensuredProject.productionAliasStatus,
          lastWorkingCanonicalUrl: lastWorkingSameProject
            ? selectCurrentProductionIdentityUrl(lastWorkingSameProject, lastWorkingIdentityOptions)
            : null,
          lastWorkingProviderHost: normalizeDomainHostname(
            lastWorkingSameProject?.providerUrl ?? null,
          ),
          httpsProof,
          configuredEnv: projectEnv.configuredMap,
        });
        const domainWarnings: string[] = [...canonicalAddress.warnings];
        const policyUrl = canonicalAddress.contract.canonicalUrl;
        const resolvedSeoOptions = resolveDeploySeoOptions(bodySeo, persistedSeo, policyUrl);
        const envVarsForDeploy = canonicalAddress.envVars;
        if (fixesApplied.length > 0) {
          console.info("[deploy] applied fixes:", fixesApplied);
        }
        if (warnings.length > 0) {
          console.warn("[deploy] pre-deploy warnings:", warnings.slice(0, 5));
        }

        devLogAppend("latest", {
          type: "site.deploy.precheck",
          chatId,
          versionId,
          deploymentId,
          fixesApplied,
          warnings,
          fileCount: fixedFiles.length,
          deployReadiness,
        });

        // PR-B: apply project-specific SEO (robots/sitemap/opengraph +
        // layout metadata) when the user opted in via Bygg-dialog or
        // persisted preferences. Runs after pre-deploy auto-fix so SEO
        // files participate in image-asset materialization below, but
        // before the Vercel call so the deploy gets the enriched files.
        // No-op when `resolvedSeoOptions` is null → deploy-files identical
        // to today.
        //
        // The pass audits the files first and lets the findings decide what to
        // change, so the report we return describes real edits rather than the
        // fact that an injector ran. `runSeoPublishPass` never throws — a
        // failure ships the files untouched, because SEO must not be able to
        // block a publish.
        const seoPass =
          resolvedSeoOptions && resolvedSeoOptions.siteUrl
            ? await runSeoPublishPass(fixedFiles, {
                siteUrl: resolvedSeoOptions.siteUrl,
                brand: resolvedSeoOptions.brand ?? undefined,
                copyModelId: resolveSeoCopyModelId(),
              })
            : null;
        const seoApplyResult = seoPass
          ? {
              applied: seoPass.report.improvements.length > 0,
              files: seoPass.files,
              source: "override" as const,
              siteUrl: resolvedSeoOptions?.siteUrl ?? null,
              injected: seoPass.report.improvements
                .filter((i) => i.change.startsWith("Lade till"))
                .map((i) => i.file),
              enriched: seoPass.report.improvements
                .filter((i) => !i.change.startsWith("Lade till"))
                .map((i) => i.file),
            }
          : {
              applied: false as const,
              files: fixedFiles,
              source: "explicit-noop" as const,
              siteUrl: null,
              injected: [] as string[],
              enriched: [] as string[],
            };
        if (seoPass) {
          console.info("[deploy] SEO pass", {
            siteUrl: seoApplyResult.siteUrl,
            scoreBefore: seoPass.report.before.score,
            scoreAfter: seoPass.report.after.score,
            improvements: seoPass.report.improvements.length,
            remaining: seoPass.report.remaining.length,
          });
          devLogAppend("latest", {
            type: "site.deploy.seo-applied",
            chatId,
            versionId,
            deploymentId,
            siteUrl: seoApplyResult.siteUrl,
            source: seoApplyResult.source,
            injected: seoApplyResult.injected,
            enriched: seoApplyResult.enriched,
            scoreBefore: seoPass.report.before.score,
            scoreAfter: seoPass.report.after.score,
          });
        }
        // Only rewrites a marked `lib/business-facts.ts` the version already
        // has; a site that never imported the module deploys byte-identical,
        // and unknown facts (read failure) leave the module untouched.
        const businessFactsApply = persistedBusinessFacts
          ? applyBusinessFactsToFiles(seoPass ? seoPass.files : fixedFiles, persistedBusinessFacts)
          : { files: seoPass ? seoPass.files : fixedFiles, applied: false, skipped: [] as string[] };
        if (businessFactsApply.applied) {
          console.info("[deploy] business facts module rewritten from project settings");
        }
        if (businessFactsApply.skipped.length > 0) {
          console.warn(
            "[deploy] business facts module left untouched (marker missing):",
            businessFactsApply.skipped,
          );
        }
        const metadataFiles = applyCanonicalMetadataToFiles(businessFactsApply.files, policyUrl);
        const policyHost = canonicalAddress.contract.canonicalHost;
        const providerHostForNoindex = attestedProviderHost;
        const canonicalHostRedirect = applyCanonicalHostRedirect(
          metadataFiles.files,
          canonicalAddress.hostRedirectCandidate,
          {
            projectId: engineProjectId,
            vercelProjectId: ensuredProject.id,
            target: deployTarget,
          },
          {
            primaryHost: policyHost,
            noindexHost:
              deployTarget === "production" &&
              providerHostForNoindex &&
              policyHost &&
              providerHostForNoindex !== policyHost &&
              !isGitPreviewVercelHost(policyHost)
                ? providerHostForNoindex
                : null,
            previewNoindex: deployTarget === "preview",
          },
        );
        domainWarnings.push(...canonicalHostRedirect.warnings);
        const filesForDeploy = canonicalHostRedirect.files;
        const canonicalAddressGate = {
          requested: canonicalAddress.contract.requested,
          enabled: canonicalAddress.contract.enabled,
          reason: canonicalAddress.contract.activationReason,
          redirectApplied: canonicalHostRedirect.applied,
          noindexApplied: canonicalHostRedirect.noindexApplied,
          pendingAddress: canonicalAddress.contract.pendingAddress,
        };

        const blobToken = process.env.BLOB_READ_WRITE_TOKEN;
        const imageAssets = await materializeImagesInTextFiles({
          files: filesForDeploy,
          strategy: resolvedImageStrategy,
          blobToken,
          namespace: { chatId, versionId },
        });

        if (imageAssets.warnings.length > 0) {
          console.info("[deploy] image assets warnings:", imageAssets.warnings.slice(0, 5));
        }

        // SEO/image transforms use text-file projections. Reattach persisted
        // language at the outbound boundary so a binary with a text-shaped
        // path is not mistaken for source after those projections.
        const sourceLanguages = new Map(codeFiles.map((file) => [file.path, file.language]));
        const vercelFiles = toVercelFilesFromTextFiles(imageAssets.files.map((file) => ({
          ...file,
          language: sourceLanguages.get(file.name),
        })));
        // The exact text files Vercel gets — the backup and the portal's
        // "does this site carry the business-facts module?" answer both derive
        // from this snapshot, never from a re-read that could race a portal edit.
        // Built before the Vercel call so it sits under the normal refund path.
        const publishedFiles = imageAssets.files.map((file) => ({
          path: file.name,
          content: file.content,
        }));

        const created = await createVercelDeployment({
          projectName: ensuredProject.name,
          target: deployTarget,
          files: vercelFiles,
          envVars: envVarsForDeploy,
        });
        // Vercel accepted the deploy — it's now live/irreversible, so a later
        // failure below must not refund the charge.
        deploymentDelivered = true;

        // Portal status: SEO audit of the files Vercel just took and whether the
        // live site supports portal-driven Företagsuppgifter. Everything after
        // delivery is best effort — the portal reading "unknown" is a smaller
        // failure than a publish error for a status write, so the computation
        // sits inside the try as well.
        try {
          const portalMetaPatch = buildPortalStatusMetaPatch({
            seoReport: seoPass?.report ?? null,
            seoSiteUrl: seoApplyResult.siteUrl,
            versionId,
            deployTarget,
            publishedFiles,
            // Only production writes portal status; skip the DB read otherwise.
            importedRepo: deployTarget === "production" ? await chatUsesVerbatimRepo(chatId) : false,
            now: new Date().toISOString(),
            // Entries are per version; carry earlier ones forward so a failed
            // newer build never hides the live version's status.
            existingMeta: persistedMeta,
          });
          // The patch replaces the per-version namespace, so it is only safe when
          // the existing entries were actually read; a failed read would wipe them.
          if (!projectDataLoadFailed && Object.keys(portalMetaPatch).length > 0) {
            await saveProjectData({ project_id: engineProjectId, meta_patch: portalMetaPatch });
          }
        } catch (portalStatusErr) {
          console.warn("[deploy] Failed to persist portal status:", portalStatusErr);
        }

        // Code backup to Sajtmaskin's GitHub org. Runs after the response is
        // sent and can only ever log — a backup must not slow or fail a publish.
        // Gets the published snapshot, so the repo matches what went live even
        // if the customer edits facts between publish and backup. Production
        // only, and only once Vercel reports READY: "accepted" is not "live",
        // and a failed build must never be recorded as the site's backup.
        const acceptedVercelDeploymentId = created.vercelDeploymentId;
        if (
          FEATURES.useGitHubSitesOrg &&
          deployTarget === "production" &&
          acceptedVercelDeploymentId
        ) {
          const backupInput = {
            projectId: engineProjectId,
            chatId,
            versionId,
            deploymentId,
            userId: ownedProject.user_id ?? null,
            publishedFiles,
          };
          after(async () => {
            try {
              // Logged first: if the function is stopped mid-wait, this line is
              // the trace that a backup was pending for this deployment.
              console.info("[deploy] GitHub backup waiting for READY", { deploymentId });
              const outcome = await waitForVercelDeploymentReady(acceptedVercelDeploymentId);
              if (outcome !== "ready") {
                console.info("[deploy] GitHub backup skipped: deployment not READY", {
                  deploymentId,
                  outcome,
                });
                return;
              }
              const backup = await backupPublishedVersion(backupInput);
              if (backup) {
                console.info("[deploy] GitHub backup committed", {
                  repo: backup.repo,
                  commitSha: backup.commitSha,
                });
              }
            } catch (backupErr) {
              console.warn("[deploy] GitHub backup failed (non-blocking):", backupErr);
            }
          });
        }
        const effectiveProjectId =
          created.vercelProjectId ?? ensuredProject?.id ?? ownedProject.vercel_project_id ?? null;

        // Refresh with the deployment response in case the provider canonicalized
        // project metadata. This remains best-effort after delivery.
        try {
          await setProjectVercelLink(engineProjectId, {
            vercelProjectId: effectiveProjectId,
            vercelProjectName: ensuredProject?.name ?? vercelProjectName,
          });
        } catch (linkErr) {
          console.warn("[deploy] Kunde inte spara Vercel-projektkoppling:", linkErr);
        }

        const liveUrl = persistableDeploymentUrl({
          policyUrl,
          candidateUrl: created.url,
        });

        // `syncEnvVarsToVercelProject` upserts env vars on the Vercel PROJECT
        // so a later redeploy triggered outside Sajtmaskin (dashboard restart,
        // git push) still has them — THIS deploy already received the same
        // values inline via `createVercelDeployment`'s `envVars` above, so a
        // sync failure never affects what just went live. Runs after
        // `createVercelDeployment` on purpose: a first-time publish has no
        // `vercelProjectId` to sync to until Vercel creates the project as
        // part of that call. Best-effort — surfaced as a warning (not just a
        // server log) so the caller can tell the user their integrations may
        // need re-saving after a dashboard-triggered rebuild.
        const envSyncWarnings: string[] = [];
        if (effectiveProjectId) {
          const envSync = await syncEnvVarsToVercelProject(effectiveProjectId, envVarsForDeploy);
          if (envSync.errors.length > 0) {
            console.warn("[deploy] env var project sync errors:", envSync.errors);
            envSyncWarnings.push(
              `Miljövariabler kunde inte sparas på hosting-projektet (gäller framtida ombyggen utanför Sajtmaskin): ${envSync.errors.join(", ")}`,
            );
          }
        }

        const mapped = mapVercelReadyStateToStatus(created.readyState);
        const initialWrite = await updateDeploymentStatus(deploymentId, mapped.status, {
          vercelDeploymentId: created.vercelDeploymentId,
          vercelProjectId: effectiveProjectId ?? undefined,
          providerUrl: created.url ?? undefined,
          url: liveUrl,
          inspectorUrl: created.inspectorUrl ?? undefined,
        });
        // BB#deploy2: den som VINNER den atomiska övergången till `error` äger
        // loggen. Normalt är det webhook/SSE-poll, men vid ett synkront
        // Vercel-ERROR direkt i create-svaret kan denna initiala statusskrivning
        // vinna — utan logg här skulle build-felet aldrig nå DB/RAG/bus
        // (webhook/poll får transitionedToError=false efteråt).
        if (initialWrite.transitionedToError) {
          await logDeployError({
            chatId,
            versionId,
            deploymentId,
            vercelDeploymentId: created.vercelDeploymentId,
            inspectorUrl: created.inspectorUrl ?? null,
            message: "Hosting-bygget misslyckades direkt vid publiceringen.",
            source: "refresh",
          }).catch(() => {});
        }

        // Fas 0 telemetri-hygien: stämpla deploy-utfallet på versionens
        // senaste telemetri-rad. Best-effort — får aldrig fälla deploy.
        await recordDeployResultForVersion(versionId, `${deployTarget}:${mapped.status}`);

        devLogAppend("latest", {
          type: "site.deploy.done",
          chatId,
          versionId,
          // H01: källrevisionen som grindades och skickades (före deploy-
          // transformerna). Säger vad som gick live även när versionId ändrats
          // in-place efteråt.
          filesRevision: publishedFilesRevision,
          deploymentId,
          source: "engine-postgres",
          status: mapped.status,
          readyState: created.readyState,
          projectId: engineProjectId,
          brandedPilotGate,
          canonicalAddressGate,
          envVarCount: Object.keys(envVarsForDeploy).length,
          url: liveUrl,
          providerUrl: created.url ?? null,
          inspectorUrl: created.inspectorUrl ?? null,
        });

        return NextResponse.json({
          id: deploymentId,
          chatId,
          versionId,
          filesRevision: publishedFilesRevision,
          status: mapped.status,
          vercelDeploymentId: created.vercelDeploymentId,
          vercelProjectId: effectiveProjectId,
          url: liveUrl,
          providerUrl: created.url,
          brandedDomain: null,
          inspectorUrl: created.inspectorUrl,
          readyState: created.readyState,
          projectId: engineProjectId,
          brandedPilotGate,
          canonicalAddressGate,
          envVarCount: Object.keys(envVarsForDeploy).length,
          fixesApplied,
          preDeployWarnings: warnings,
          envWarnings,
          domainWarnings,
          envSyncWarnings,
          deployReadiness,
          imageStrategyRequested: imageStrategy ?? null,
          imageStrategyUsed: imageAssets.strategyUsed,
          imageAssetsSummary: imageAssets.summary,
          imageAssetsWarnings: imageAssets.warnings,
          seo: seoApplyResult.applied
            ? {
                applied: true,
                siteUrl: seoApplyResult.siteUrl,
                source: seoApplyResult.source,
                injected: seoApplyResult.injected,
                enriched: seoApplyResult.enriched,
              }
            : { applied: false },
          // The full audit → improve → re-audit story, so the UI can show what
          // was reviewed and what actually changed rather than a bare boolean.
          seoReport: seoPass ? toSeoReportPayload(seoPass.report) : null,
          businessFacts: { applied: businessFactsApply.applied },
        });
      } catch (deployErr) {
        // Pengaväg: vi debiterade före Vercel-anropet — refundera BARA om
        // leveransen aldrig blev live (annars behåller användaren en live deploy
        // och får krediterna tillbaka). Refunden körs FÖRE alla best-effort
        // status-/telemetri-skrivningar (Codex P1): om en sådan skrivning
        // kastar får den aldrig hoppa över refunden — då vore användaren
        // debiterad för en deploy som aldrig nådde Vercel.
        if (creditCharged && !deploymentDelivered && creditCheck) {
          await refundDeployCredits(creditCheck, { chatId, versionId, deploymentId });
        }
        // Best-effort status-skrivning — får varken maskera deploy-felet
        // eller (ovan) blockera refunden.
        try {
          await updateDeploymentStatus(deploymentId, "error");
        } catch (statusErr) {
          console.error("[deploy] Failed to mark deployment as error:", statusErr);
        }
        // Fas 0 telemetri-hygien: registrera deploy-fel på versionens
        // telemetri-rad innan felet bubblar upp (best-effort, sväljer internt).
        await recordDeployResultForVersion(versionId, `${deployTarget}:error`);
        throw deployErr;
      }
    } catch (err) {
      console.error("Deployment error:", err);
      const classified = classifyDeployError(err);
      devLogAppend("latest", {
        type: "site.deploy.error",
        message: classified.message,
        source: classified.source,
      });
      return NextResponse.json(
        { error: classified.message, source: classified.source },
        { status: 500 },
      );
    }
  });
}
