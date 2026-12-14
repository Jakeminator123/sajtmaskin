"use client";

import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import type { DomainSearchResult } from "@/lib/builder/domain-types";
import type { ChatReadiness } from "@/lib/chat-readiness";
import type { ImageAssetStrategy } from "@/lib/images/image-assets";
import type { SeoReportPayload } from "@/app/api/v0/deployments/seo-publish";
import { saveProjectData, updateProject } from "@/lib/projects/project-client";
import { useCallback, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { toast } from "sonner";
import { dispatchAutoFixEvent } from "@/lib/hooks/chat/auto-fix-events";
import { persistVersionErrorLogs as persistVersionErrorLogsShared } from "@/lib/hooks/chat/post-checks";
import type { VersionErrorLogPayload } from "@/lib/hooks/chat/types";
import { readPreviewUrl } from "@/lib/api/preview-url-contract";
import { debugLog } from "@/lib/utils/debug";
import { noteGoogleAdsConversion } from "@/lib/ads/fire-google-ads-conversion";
import { REPAIR_ABORTED_TOAST } from "@/lib/gen/verify/repair-abort-copy";
import { isDefaultProjectName } from "@/lib/builder/project-name-suggestion";
import { fetchRetryingVersionBusy } from "@/lib/builder/fetch-retrying-version-busy";
import {
  markPendingCreatedVersion,
  type PendingCreatedVersionRef,
} from "./page-controller/useBuilderVersionSelectionSync";

type Args = {
  selectedVersionIdRef: MutableRefObject<string | null>;
  latestVersionIdRef: MutableRefObject<string | null>;
  /**
   * Fresh-version grace for the id a stream `done` selects. See
   * `markPendingCreatedVersion` — without it the version-selection guard clears
   * the selection before `/versions` contains the new row.
   */
  pendingCreatedVersionRef?: PendingCreatedVersionRef;
  chatId: string | null;
  activeVersionId: string | null;
  /** In-session deployment id (the one whose SSE status the header reflects). */
  activeDeploymentId: string | null;
  deployReadiness: ChatReadiness | null;
  isDeploying: boolean;
  isMediaEnabled: boolean;
  enableBlobMedia: boolean;
  domainQuery: string;
  deployNameInput: string;
  isDeployNameSaving: boolean;
  appProjectId: string | null;
  appProjectName: string | null;
  /** Hosting project name hydrated from the deployments API — reused so an
   * ompublicering keeps the same name (→ same hosting project + stable URL). */
  hydratedProjectName: string | null;
  applyInstructionsOnce: boolean;
  pendingInstructionsRef: MutableRefObject<string | null>;
  pendingInstructionsOnceRef: MutableRefObject<boolean | null>;
  setSelectedVersionId: Dispatch<SetStateAction<string | null>>;
  setIsDeploying: Dispatch<SetStateAction<boolean>>;
  setDomainManagerOpen: Dispatch<SetStateAction<boolean>>;
  /** Receives the SEO publish report so the shell can show what changed. */
  setSeoReport: Dispatch<SetStateAction<SeoReportPayload | null>>;
  setLastDeployVercelProjectId: Dispatch<SetStateAction<string | null>>;
  setActiveDeploymentId: Dispatch<SetStateAction<string | null>>;
  setDomainResults: Dispatch<SetStateAction<DomainSearchResult[] | null>>;
  setIsDomainSearching: Dispatch<SetStateAction<boolean>>;
  setDeployNameDialogOpen: Dispatch<SetStateAction<boolean>>;
  setDeployNameError: Dispatch<SetStateAction<string | null>>;
  setDeployNameInput: Dispatch<SetStateAction<string>>;
  setIsDeployNameSaving: Dispatch<SetStateAction<boolean>>;
  setPendingProjectName: Dispatch<SetStateAction<string | null>>;
  setAppProjectName: Dispatch<SetStateAction<string | null>>;
  setCustomInstructions: Dispatch<SetStateAction<string>>;
  setApplyInstructionsOnce: Dispatch<SetStateAction<boolean>>;
  /** Prompt-derived name; `hostingFallback` is used when the prompt gives none. */
  resolveSuggestedProjectName: (hostingFallback?: string | null) => string;
  mutateChat: () => void;
  mutateVersions: () => void;
  validateCss: (chatId: string, versionId: string) => Promise<{
    issues: Array<{ fileName: string; issues: Array<{ severity: string }> }>;
    fixed?: boolean;
    verdictKept?: boolean;
    previewUrl?: string | null;
  } | null>;
};

export function useBuilderDeployActions({
  selectedVersionIdRef,
  latestVersionIdRef,
  pendingCreatedVersionRef,
  chatId,
  activeVersionId,
  activeDeploymentId,
  deployReadiness,
  isDeploying,
  isMediaEnabled,
  enableBlobMedia,
  domainQuery,
  deployNameInput,
  isDeployNameSaving,
  appProjectId,
  appProjectName,
  hydratedProjectName,
  applyInstructionsOnce,
  pendingInstructionsRef,
  pendingInstructionsOnceRef,
  setSelectedVersionId,
  setIsDeploying,
  setDomainManagerOpen,
  setSeoReport,
  setLastDeployVercelProjectId,
  setActiveDeploymentId,
  setDomainResults,
  setIsDomainSearching,
  setDeployNameDialogOpen,
  setDeployNameError,
  setDeployNameInput,
  setIsDeployNameSaving,
  setPendingProjectName,
  setAppProjectName,
  setCustomInstructions,
  setApplyInstructionsOnce,
  resolveSuggestedProjectName,
  mutateChat,
  mutateVersions,
  validateCss,
}: Args) {
  const handleOpenDeployDialog = useCallback(() => {
    setDeployNameError(null);
    // Prefill with the project's own name (what the user sees in the portal).
    // A re-publish keeps its hosting project and address regardless: the
    // deploy route resolves a known Vercel project by id, not by this name.
    // The builder's placeholder ("Namnlöst projekt") is not a name: suggest
    // one from the prompt instead, and the hosting name only as a last resort.
    const ownName = appProjectName?.trim() ?? "";
    setDeployNameInput(
      ownName && !isDefaultProjectName(ownName)
        ? ownName
        : resolveSuggestedProjectName(hydratedProjectName),
    );
    setDeployNameDialogOpen(true);
  }, [appProjectName, hydratedProjectName, resolveSuggestedProjectName, setDeployNameError, setDeployNameInput, setDeployNameDialogOpen]);

  const handleDomainSearch = useCallback(async () => {
    if (!domainQuery.trim()) return;
    setIsDomainSearching(true);
    setDomainResults(null);
    try {
      const res = await fetch("/api/domains/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: domainQuery.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Search failed");
      setDomainResults(data.results ?? []);
    } catch {
      toast.error("Kunde inte söka domäner");
    } finally {
      setIsDomainSearching(false);
    }
  }, [domainQuery, setDomainResults, setIsDomainSearching]);

  /**
   * Positionsargument-wrapper runt den delade skrivaren. Detta var tidigare en
   * egen `fetch` mot samma route som inte ens läste `res.ok` — så routens
   * medvetna `503 row_contention` blev ett tyst tappat kvitto här, och
   * spår B:s retry hade bara täckt hälften av skrivarna.
   */
  const persistVersionErrorLogs = useCallback(
    async (
      errChatId: string,
      versionId: string,
      logs: VersionErrorLogPayload[],
    ) => {
      const stored = await persistVersionErrorLogsShared({
        chatId: errChatId,
        versionId,
        logs,
      });
      if (!stored) {
        debugLog("builder", "Failed to persist version error logs", {
          chatId: errChatId,
          versionId,
          logCount: logs.length,
        });
      }
    },
    [],
  );

  const deployActiveVersionToVercel = useCallback(
    async (
      target: "production" | "preview" = "production",
      projectName?: string,
      seo?: { optIn: boolean; siteUrl: string },
    ) => {
      if (!chatId) {
        toast.error("Ingen chatt vald");
        return;
      }
      if (!activeVersionId) {
        toast.error("Ingen version vald");
        return;
      }
      if (deployReadiness && !deployReadiness.canDeploy) {
        const firstBlocker = deployReadiness.blockers[0];
        toast.error(firstBlocker?.detail || firstBlocker?.title || "Versionen är inte redo att publicera.");
        return;
      }
      if (isDeploying) return;

      setIsDeploying(true);
      let resolvedStrategy: ImageAssetStrategy = enableBlobMedia && isMediaEnabled ? "blob" : "external";
      try {
        const wantsBlob = enableBlobMedia;
        resolvedStrategy = wantsBlob && isMediaEnabled ? "blob" : "external";
        if (wantsBlob && !isMediaEnabled) {
          toast.error("Blob storage saknas – deploy körs med externa bild-URL:er.");
        }

        // NOTE (#486 Fix B, do NOT "fix" this to send `siteUrl: null`): this
        // body feeds the deploy route's `resolveDeploySeoOptions`, where an
        // explicit `null` means "opt out of SEO for this single deploy" —
        // a different contract than the PATCH-preferences clear-fallback fix
        // below. Omitting the key here correctly falls through to the
        // persisted/canonical URL for this one deploy.
        const seoPayload =
          seo && seo.optIn
            ? {
                seo: {
                  optIn: true as const,
                  ...(seo.siteUrl.trim()
                    ? { siteUrl: seo.siteUrl.trim() }
                    : {}),
                },
              }
            : seo
              ? { seo: { optIn: false as const } }
              : {};

        const response = await fetch("/api/v0/deployments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chatId,
            versionId: activeVersionId,
            projectId: appProjectId,
            target,
            imageStrategy: resolvedStrategy,
            ...(projectName?.trim() ? { projectName: projectName.trim() } : {}),
            ...seoPayload,
          }),
        });

        const data = (await response.json().catch(() => ({}))) as {
          error?: string;
          message?: string;
          code?: string;
          url?: string;
          vercelProjectId?: string;
          id?: string;
          deployReadiness?: { missingEnv?: string[]; warnings?: string[] };
          fixesApplied?: string[];
          preDeployWarnings?: string[];
          /** Per-key env-degradation warnings (placeholder / feature-runtime). */
          envWarnings?: Array<{
            key?: string;
            integration?: string;
            reason?: string;
            message?: string;
          }>;
          /** Env-var sync-to-hosting failures — publish still succeeded. */
          envSyncWarnings?: string[];
          /** Branded/custom-domain provisioning warnings — publish still succeeded. */
          domainWarnings?: string[];
          /** The exact keys the 409 gate blocked on (R1: buildBlockingKeys). */
          buildBlockingKeys?: string[];
        };
        if (!response.ok) {
          const base =
            data?.error || data?.message || `Deploy failed (HTTP ${response.status})`;
          // Föredra gatens egen lista (`buildBlockingKeys`) — det är exakt de
          // nycklar 409:an blockade på. `missingEnv` kan avvika från den
          // (bugbot medium på #461); behålls bara som fallback för äldre svar.
          const blockedKeys =
            data?.code === "DEPLOY_MISSING_ENV" &&
            Array.isArray(data.buildBlockingKeys) &&
            data.buildBlockingKeys.length > 0
              ? data.buildBlockingKeys
              : null;
          const missing =
            blockedKeys ??
            (data?.code === "DEPLOY_MISSING_ENV" &&
            Array.isArray(data.deployReadiness?.missingEnv) &&
            data.deployReadiness.missingEnv.length > 0
              ? data.deployReadiness.missingEnv
              : null);
          if (chatId && activeVersionId && response.status === 409 && data?.code === "DEPLOY_MISSING_ENV") {
            void persistVersionErrorLogs(chatId, activeVersionId, [
              {
                level: "error",
                category: "deploy",
                message: base,
                meta: {
                  code: data.code,
                  missingEnv: missing ?? [],
                  preDeployWarnings: data.preDeployWarnings ?? [],
                  fixesApplied: data.fixesApplied ?? [],
                },
              },
            ]);
          }
          // Ö2 (ägarbeslut 2026-08-11): panelen "Projektets miljövariabler"
          // togs bort 2026-07-22 — nycklar bor i Byggblock-popovern i previewen.
          const hint = missing
            ? ` Saknas: ${missing.join(", ")}. Lägg till dem under Byggblock i previewen.`
            : "";
          throw new Error(`${base}${hint}`);
        }

        const rawUrl = typeof data?.url === "string" ? data.url : null;
        const url = rawUrl ? (rawUrl.startsWith("http") ? rawUrl : `https://${rawUrl}`) : null;
        const deployVercelProjectId =
          typeof data?.vercelProjectId === "string" ? data.vercelProjectId : null;
        const returnedDeploymentId = typeof data?.id === "string" ? data.id : null;

        if (deployVercelProjectId) {
          setLastDeployVercelProjectId(deployVercelProjectId);
        }
        if (returnedDeploymentId) {
          setActiveDeploymentId(returnedDeploymentId);
        }

        toast.success(url ? "Publicering startad (bygget pågår...)" : "Publicering startad");
        if (url) {
          toast(`Live-adress: ${url}`, {
            duration: 15000,
            action: deployVercelProjectId
              ? {
                  label: "Koppla domän",
                  onClick: () => setDomainManagerOpen(true),
                }
              : undefined,
          });
        }

        // R3 (Codex #443): the deploy succeeds but the response can carry
        // non-blocking warnings that previously never reached the user (only
        // the success toast showed). Surface them so the user knows an
        // integration is running on placeholder data or that env vars didn't
        // sync for future rebuilds. Aggregated into at most two warning toasts
        // to avoid spamming one per key.
        const envWarningMessages = Array.isArray(data?.envWarnings)
          ? data.envWarnings
              .map((w) => (typeof w?.message === "string" ? w.message.trim() : ""))
              .filter((m) => m.length > 0)
          : [];
        if (envWarningMessages.length > 0) {
          toast.warning(
            envWarningMessages.length === 1
              ? envWarningMessages[0]
              : `${envWarningMessages.length} miljövariabler behöver uppmärksamhet:\n${envWarningMessages.join("\n")}`,
            { duration: 12000 },
          );
        }

        const envSyncWarnings = Array.isArray(data?.envSyncWarnings)
          ? data.envSyncWarnings.filter(
              (w): w is string => typeof w === "string" && w.trim().length > 0,
            )
          : [];
        if (envSyncWarnings.length > 0) {
          // Ö2 (ägarbeslut 2026-08-11): panelen "Projektets miljövariabler"
          // togs bort 2026-07-22 — nycklar bor i Byggblock-popovern i previewen.
          toast.warning(
            "Vissa miljövariabler kunde inte sparas hos hosting-leverantören för framtida ombyggen. Publiceringen lyckades – men byggs sajten om utanför Sajtmaskin kan du behöva spara om dina integrationer under Byggblock i previewen.",
            { duration: 12000 },
          );
        }
        // SEO publish report. Shown when it has something to say: we changed
        // files, real defects survived, or the pass itself failed. A site that
        // was already in order (or only carries advisory nits) stays silent —
        // a dialog saying "we found nothing" every time would train people to
        // dismiss it without reading. But staying silent on findings the user
        // asked us to look for, or on a crashed pass, is the opposite error:
        // they opted in and would be told nothing at all.
        const seoReport = (data as { seoReport?: SeoReportPayload | null })?.seoReport ?? null;
        if (
          seoReport &&
          (seoReport.improvementCount > 0 ||
            seoReport.remainingBlockingCount > 0 ||
            seoReport.copyPassSkippedReason === "seo_pass_error")
        ) {
          setSeoReport(seoReport);
        }

        const domainWarnings = Array.isArray(data?.domainWarnings)
          ? data.domainWarnings.filter(
              (warning): warning is string =>
                typeof warning === "string" && warning.trim().length > 0,
            )
          : [];
        if (domainWarnings.length > 0) {
          toast.warning(domainWarnings.join("\n"), { duration: 12000 });
        }
      } catch (error) {
        console.error("Deploy error:", error);
        if (chatId && activeVersionId) {
          void persistVersionErrorLogs(chatId, activeVersionId, [
            {
              level: "error",
              category: "deploy",
              message: error instanceof Error ? error.message : "Publicering misslyckades",
              meta: {
                target,
                projectName: projectName?.trim() || null,
                imageStrategy: resolvedStrategy,
              },
            },
          ]);
        }
        toast.error(error instanceof Error ? error.message : "Publicering misslyckades");
      } finally {
        setIsDeploying(false);
      }
    },
    [chatId, activeVersionId, deployReadiness, isDeploying, isMediaEnabled, enableBlobMedia, appProjectId, setIsDeploying, setLastDeployVercelProjectId, setActiveDeploymentId, setDomainManagerOpen, setSeoReport, persistVersionErrorLogs],
  );

  const handleConfirmDeploy = useCallback(async (
    payload?: { seo?: { optIn: boolean; siteUrl: string } },
  ) => {
    if (isDeploying || isDeployNameSaving) return;
    const rawName = deployNameInput.trim();
    const nextName = rawName || resolveSuggestedProjectName(hydratedProjectName);
    if (!nextName.trim()) {
      setDeployNameError("Ange ett projektnamn.");
      return;
    }
    setDeployNameDialogOpen(false);
    setPendingProjectName(nextName);

    if (appProjectId && nextName.trim() !== (appProjectName ?? "").trim()) {
      setIsDeployNameSaving(true);
      try {
        const updated = await updateProject(appProjectId, { name: nextName.trim() });
        setAppProjectName(updated.name);
      } catch (error) {
        debugLog("builder", "Failed to update project name", error);
        toast.error("Kunde inte uppdatera projektnamn.");
      } finally {
        setIsDeployNameSaving(false);
      }
    }

    // Persist SEO preferences before deploying. Best-effort in general — the
    // body override still wins on the server side via `resolveDeploySeoOptions`
    // — EXCEPT for the clear-fallback case (#519 P2, Codex review round 2):
    // the deploy body OMITS `siteUrl` when it's blank (see
    // `deployActiveVersionToVercel` above), so a failed clear-PATCH would
    // leave the OLD persisted URL in place and the deploy would silently
    // publish it as stale robots/sitemap/canonical metadata. Setting a real
    // URL has no such gap (the deploy body always carries the new value), so
    // that case stays best-effort.
    if (appProjectId && payload?.seo) {
      // #486 Fix B: an omitted `siteUrl` is a true PATCH no-op on the server
      // (`mergeSeoPatch` in `preferences/route.ts` keeps the persisted value)
      // — a blank field could never clear a previously saved override. Send
      // an explicit `null` instead, which the schema/route already support,
      // so the user can actually clear the SEO-fallback URL.
      const trimmedSiteUrl = payload.seo.siteUrl.trim();
      const seoPatch = payload.seo.optIn
        ? {
            optIn: true as const,
            siteUrl: trimmedSiteUrl || null,
          }
        : { optIn: false as const };
      const isClearingSiteUrl = payload.seo.optIn && !trimmedSiteUrl;
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(appProjectId)}/preferences`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ seo: seoPatch }),
        });
        if (!res.ok && isClearingSiteUrl) {
          toast.error(
            "Kunde inte rensa den sparade SEO-adressen. Publicering avbruten — försök igen.",
          );
          return;
        }
      } catch (error) {
        debugLog("builder", "Failed to persist SEO preferences", error);
        if (isClearingSiteUrl) {
          toast.error(
            "Kunde inte rensa den sparade SEO-adressen. Publicering avbruten — försök igen.",
          );
          return;
        }
      }
    }

    await deployActiveVersionToVercel("production", nextName, payload?.seo);
  }, [
    isDeploying,
    isDeployNameSaving,
    deployNameInput,
    resolveSuggestedProjectName,
    hydratedProjectName,
    appProjectId,
    appProjectName,
    deployActiveVersionToVercel,
    setDeployNameError,
    setDeployNameDialogOpen,
    setPendingProjectName,
    setIsDeployNameSaving,
    setAppProjectName,
  ]);

  // A3: "Publicera om med fix" — MANUELL deploy-repair. Anropas när en
  // publicering gått till `error` (asynkront Vercel-build-fel). Kör en repair
  // mot den failade versionen och guidar användaren att acceptera + publicera
  // om. Redeployar ALDRIG automatiskt (Ö3).
  const [isRepublishRepairing, setIsRepublishRepairing] = useState(false);
  const republishWithFix = useCallback(async () => {
    if (!chatId) {
      toast.error("Ingen chatt vald");
      return;
    }
    if (!activeDeploymentId) {
      toast.error("Ingen failad publicering att reparera.");
      return;
    }
    if (isRepublishRepairing) return;
    setIsRepublishRepairing(true);
    try {
      // Ingen versionId skickas: servern reparerar den version som
      // deployment-raden pekar på (den som failade), inte klientens aktiva —
      // efter en follow-up/reload kan de skilja sig (bugbot high, #456).
      const res = await fetch("/api/v0/deployments/repair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId,
          deploymentId: activeDeploymentId,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        status?: string;
        message?: string;
        error?: string;
      };
      if (res.status === 504) {
        toast.error(REPAIR_ABORTED_TOAST);
        mutateVersions();
        mutateChat();
        return;
      }
      if (!res.ok && res.status !== 409) {
        throw new Error(data.message || data.error || `Reparation misslyckades (HTTP ${res.status})`);
      }
      if (data.status === "repair_available") {
        toast.success(
          data.message ||
            "En fix är klar. Granska och acceptera reparationen, publicera sedan om.",
          { duration: 12000 },
        );
        // Uppdatera versionslistan/-status så repair_available syns direkt.
        mutateVersions();
        mutateChat();
      } else if (data.status === "repairing") {
        toast(data.message || "En reparation körs redan. Försök igen strax.");
      } else {
        // SM-199: the repair's cost check answers 409 with `error` (the
        // version's repair cap, a waived version's free repairs used).
        toast.error(
          data.message ||
            data.error ||
            "Reparationen kunde inte åtgärda bygget. Försök igen eller redigera manuellt.",
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      toast.error(
        /504|timed out|Failed to fetch/i.test(message)
          ? REPAIR_ABORTED_TOAST
          : message || "Reparation misslyckades",
      );
      mutateVersions();
      mutateChat();
    } finally {
      setIsRepublishRepairing(false);
    }
  }, [chatId, activeDeploymentId, isRepublishRepairing, mutateVersions, mutateChat]);

  const triggerAutoFix = useCallback((payload: {
    chatId: string;
    versionId: string;
    reasons: string[];
    meta?: Record<string, unknown>;
  }) => {
    dispatchAutoFixEvent(payload);
  }, []);

  const handleGenerationComplete = useCallback(
    async (data: {
      chatId: string;
      versionId?: string;
      previewUrl?: string;
      onlySelectVersionIfWasLatest?: boolean;
    }) => {
      const normalized = pendingInstructionsRef.current?.trim() || "";
      const shouldApplyOnce = pendingInstructionsOnceRef.current ?? applyInstructionsOnce;
      if (data.versionId) {
        noteGoogleAdsConversion("first_generation");
        if (data.onlySelectVersionIfWasLatest) {
          const sel = selectedVersionIdRef.current;
          const latest = latestVersionIdRef.current;
          const wasOnLatest = !sel || sel === latest;
          if (wasOnLatest) {
            markPendingCreatedVersion(pendingCreatedVersionRef, data.versionId);
            setSelectedVersionId(data.versionId);
          }
        } else {
          // The `/versions` refetch (`mutateVersions()` in the done handler) is
          // still in flight: mark the id as ours FIRST so the selection guard
          // keeps it instead of bouncing to the stale latest for a second.
          markPendingCreatedVersion(pendingCreatedVersionRef, data.versionId);
          setSelectedVersionId(data.versionId);
        }
      }
      if (data.chatId) {
        if (normalized && !shouldApplyOnce) {
          try {
            localStorage.setItem(`sajtmaskin:chatInstructions:${data.chatId}`, normalized);
          } catch {
            /* ignore */
          }
          setCustomInstructions(normalized);
        }
        pendingInstructionsRef.current = null;
        pendingInstructionsOnceRef.current = null;
        try {
          const onceKey = `sajtmaskin:chatInstructionsOnce:${data.chatId}`;
          if (shouldApplyOnce) {
            localStorage.removeItem(onceKey);
          } else if (applyInstructionsOnce) {
            localStorage.setItem(onceKey, "true");
          } else {
            localStorage.removeItem(onceKey);
          }
        } catch {
          /* ignore */
        }
      }
      if (shouldApplyOnce && normalized) {
        setCustomInstructions("");
        setApplyInstructionsOnce(false);
        if (data.chatId) {
          try {
            localStorage.removeItem(`sajtmaskin:chatInstructions:${data.chatId}`);
          } catch {
            /* ignore */
          }
        }
        toast.success("Instruktioner användes för versionen och rensades.");
      }
      if (data.chatId && data.versionId) {
        const { chatId: completedChatId, versionId } = data;
        validateCss(completedChatId, versionId)
          .then((result) => {
            if (!result) return;
            const errorCount = result.issues.reduce(
              (sum, file) => sum + file.issues.filter((i) => i.severity === "error").length,
              0,
            );
            const warningCount = result.issues.reduce(
              (sum, file) => sum + file.issues.filter((i) => i.severity === "warning").length,
              0,
            );
            if (errorCount > 0 || warningCount > 0) {
              void persistVersionErrorLogs(completedChatId, versionId, [
                {
                  level: errorCount > 0 ? "error" : "warning",
                  category: "css",
                  message: errorCount > 0 ? "CSS errors detected after validation." : "CSS warnings detected after validation.",
                  meta: {
                    errorCount,
                    warningCount,
                    fixed: Boolean(result.fixed),
                    previewUrl: result.previewUrl ?? null,
                    files: result.issues.map((f) => ({ fileName: f.fileName, issueCount: f.issues.length })),
                  },
                },
              ]);
            }
            // verdictKept: a repair offer (or supersede) is pending on this
            // version, so no AI autofix generation is started for it.
            if (errorCount > 0 && !result.fixed && !result.verdictKept) {
              triggerAutoFix({
                chatId: completedChatId,
                versionId,
                reasons: ["css errors"],
                meta: { errorCount, warningCount },
              });
            }
          })
          .catch((err) => {
            debugLog("builder", "CSS validation failed", err);
            void persistVersionErrorLogs(completedChatId, versionId, [
              {
                level: "error",
                category: "css",
                message: "CSS validation failed.",
                meta: { error: err instanceof Error ? err.message : String(err) },
              },
            ]);
          });
        // A verify/repair holding the version lock answers a retryable 409:
        // retry (bounded) instead of silently skipping the clean-up.
        fetchRetryingVersionBusy(`${engineChatBaseUrl(completedChatId)}/normalize-text`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ versionId, autoFix: true }),
        })
          .then(async (res) => {
            const payload = (await res.json().catch(() => null)) as {
              normalized?: boolean;
              changed?: boolean;
              changedFiles?: number;
              replacements?: number;
              fixed?: boolean;
              previewUrl?: string | null;
              error?: string;
            } | null;
            if (!res.ok) throw new Error(payload?.error || "Unicode normalization failed");
            // Only a written clean-up is "normalized"; a pending repair offer
            // keeps the escapes (verdictKept) and nothing was saved.
            if (payload?.changed && payload.fixed) {
              void persistVersionErrorLogs(completedChatId, versionId, [
                {
                  level: "info",
                  category: "unicode",
                  message: "Unicode escapes normalized.",
                  meta: {
                    changedFiles: payload.changedFiles ?? 0,
                    replacements: payload.replacements ?? 0,
                    fixed: Boolean(payload.fixed),
                    previewUrl: payload.previewUrl ?? null,
                  },
                },
              ]);
            }
          })
          .catch((err) => {
            debugLog("builder", "Unicode normalization failed", err);
            void persistVersionErrorLogs(completedChatId, versionId, [
              {
                level: "warning",
                category: "unicode",
                message: "Unicode normalization failed.",
                meta: { error: err instanceof Error ? err.message : String(err) },
              },
            ]);
          });
        const donePreview = readPreviewUrl(data);
        if (!donePreview) {
          setTimeout(() => {
            mutateChat();
            mutateVersions();
          }, 4000);
        }
      }
      if (appProjectId && data.chatId) {
        const persistedPreview = readPreviewUrl(data);
        saveProjectData(appProjectId, {
          chatId: data.chatId,
          ...(persistedPreview ? { previewUrl: persistedPreview } : {}),
        }).catch((error) => {
          debugLog("builder", "Failed to save project chat mapping", error);
        });
      }
    },
    [
      applyInstructionsOnce,
      validateCss,
      appProjectId,
      mutateChat,
      mutateVersions,
      persistVersionErrorLogs,
      triggerAutoFix,
      pendingInstructionsRef,
      pendingInstructionsOnceRef,
      setSelectedVersionId,
      setCustomInstructions,
      setApplyInstructionsOnce,
      selectedVersionIdRef,
      latestVersionIdRef,
      pendingCreatedVersionRef,
    ],
  );

  const fetchHealthFeatures = useCallback(async (signal?: AbortSignal) => {
    const res = await fetch("/api/health", { signal });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      features?: { vercelBlob?: boolean; imageGenerations?: boolean };
      featureReasons?: {
        vercelBlob?: string | null;
        imageGenerations?: string | null;
      };
    } | null;
    return {
      blobEnabled: Boolean(data?.features?.vercelBlob),
      /** Own-engine: OPENAI_API_KEY — prompt image-generation instructions. */
      imageGenerationsEnabled: Boolean(data?.features?.imageGenerations),
      reasons: data?.featureReasons ?? {},
    };
  }, []);

  return {
    handleOpenDeployDialog,
    handleDomainSearch,
    deployActiveVersionToVercel,
    handleConfirmDeploy,
    republishWithFix,
    isRepublishRepairing,
    handleGenerationComplete,
    fetchHealthFeatures,
    persistVersionErrorLogs,
    triggerAutoFix,
  };
}
