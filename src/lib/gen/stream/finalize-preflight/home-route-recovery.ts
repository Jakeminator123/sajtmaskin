import { parseCodeProject, type CodeFile } from "@/lib/gen/parser";
import type { RoutePlan } from "@/lib/gen/route-plan";
import { findAppRouterRootFiles } from "@/lib/gen/route-plan/path-utils";
import { runLlmRepairGate, type RepairLedger } from "@/lib/gen/autofix/llm-repair-gate";
import { partitionGeneratedFilesForProtectedPaths } from "@/lib/gen/scaffolds/protected-paths";
import { devLogAppend } from "@/lib/logging/dev-log";
import { keepFilesHiddenFromModel, serializeProjectCandidateForVerifier } from "../finalize-merge";
import type { CanonicalModelId } from "@/lib/models/catalog";
import type { BuildSpec } from "@/lib/gen/build-spec";
import { normPath } from "./file-heuristics";
import { buildMissingHomeRouteIssue, findHomePageFile, resolveMissingHomeRoutePath } from "./home-route-analysis";

const HOME_ROUTE_RECOVERY_TIMEOUT_MS = 60_000;

function formatRoutePlanForHomeRecovery(routePlan: RoutePlan | null | undefined): string {
  if (!routePlan || routePlan.routes.length === 0) return "Route plan: unavailable";
  const routes = routePlan.routes
    .slice(0, 8)
    .map((route) => {
      const required = route.required ? "required" : "optional";
      return `${route.path} (${route.name}; ${required}) — ${route.intent}`;
    })
    .join("; ");
  return `Route plan: siteType=${routePlan.siteType}; routes=${routes}`;
}

function formatBuildSpecForHomeRecovery(buildSpec: BuildSpec | null | undefined): string {
  if (!buildSpec) return "Build spec: unavailable";
  return [
    `Build spec: intent=${buildSpec.buildIntent}`,
    `mode=${buildSpec.generationMode}`,
    `scaffoldId=${buildSpec.scaffoldId ?? "unknown"}`,
    `stylePack=${buildSpec.stylePack}`,
    `qualityTarget=${buildSpec.qualityTarget}`,
    `routePlanSummary=${buildSpec.routePlanSummary}`,
  ].join("; ");
}

function summarizeFilesForHomeRecovery(files: CodeFile[]): string {
  const paths = files.map((file) => normPath(file.path)).sort();
  const sample = paths.slice(0, 24).join(", ");
  return `Existing generated files (${paths.length}): ${sample}${paths.length > 24 ? ", ..." : ""}`;
}

export async function tryRecoverMissingHomeRoute(params: {
  chatId: string;
  resolvedTier?: CanonicalModelId;
  files: CodeFile[];
  originalPrompt?: string;
  buildSpec: BuildSpec | null | undefined;
  routePlan: RoutePlan | null | undefined;
  repairLedger?: RepairLedger;
  repairScopeId?: string;
}): Promise<
  | { files: CodeFile[]; recovered: false; attempted: false }
  | { files: CodeFile[]; recovered: boolean; attempted: true; path: string; message?: string }
> {
  const detectedHome = findHomePageFile(params.files);
  const path = detectedHome?.path ?? resolveMissingHomeRoutePath(params.files);
  const homeIssue = buildMissingHomeRouteIssue(detectedHome, params.files, path);
  if (!homeIssue || findAppRouterRootFiles(params.files, "page").length > 1) {
    return { files: params.files, recovered: false, attempted: false };
  }

  // FOTO N1: the fixer sees each binary file as one line and an env file as
  // its keys; its answer on one of those paths is no edit.
  const content = serializeProjectCandidateForVerifier(params.files);
  const errors = [
    `${path}:1:1 CRITICAL: ${homeIssue.message}`,
    `Create or replace only ${path} with a complete Next.js App Router page. Use its existing file extension and the syntax that it supports. Do not emit a second entry for the home route or add TypeScript syntax to a JavaScript file.`,
    "The recovered page must be a real branded startsida with hero, CTA, and relevant sections; never return an empty, trivial, placeholder, or skeleton-only page.",
    `Original prompt / brief: ${params.originalPrompt?.trim() || "unavailable"}`,
    formatBuildSpecForHomeRecovery(params.buildSpec),
    formatRoutePlanForHomeRecovery(params.routePlan),
    summarizeFilesForHomeRecovery(params.files),
  ];

  try {
    const repairGate = await runLlmRepairGate({
      content,
      errors,
      chatId: params.chatId,
      timeoutMs: HOME_ROUTE_RECOVERY_TIMEOUT_MS,
      requiredFiles: [path],
      resolvedTier: params.resolvedTier,
      scopeId: params.repairScopeId,
      phase: "home-route-recovery",
      ledger: params.repairLedger,
    });
    const repairResult = repairGate.result;
    if (!repairResult.success || typeof repairResult.fixedContent !== "string") {
      return {
        files: params.files,
        recovered: false,
        attempted: true,
        path,
        message:
          repairResult.missingFiles?.length
            ? `missing required files: ${repairResult.missingFiles.join(", ")}`
            : `repair gate did not return a successful ${path}`,
      };
    }

    const recoveredProject = keepFilesHiddenFromModel(
      params.files,
      parseCodeProject(repairResult.fixedContent).files,
    );
    const protectedPartition =
      partitionGeneratedFilesForProtectedPaths(recoveredProject);
    const recoveredFiles = protectedPartition.kept;
    if (protectedPartition.dropped.length > 0) {
      const droppedPaths = protectedPartition.dropped.map((file) => file.path);
      devLogAppend("in-progress", {
        type: "scaffold-protected-overwrite-blocked",
        chatId: params.chatId,
        branch: "home-route-recovery",
        droppedPaths,
      });
    }
    const homes = findAppRouterRootFiles(recoveredFiles, "page");
    if (homes.length !== 1 || normPath(homes[0]!.path) !== path) {
      return {
        files: params.files,
        recovered: false,
        attempted: true,
        path,
        message: `repair gate output did not keep ${path} as the sole home route`,
      };
    }

    return { files: recoveredFiles, recovered: true, attempted: true, path };
  } catch (error) {
    return {
      files: params.files,
      recovered: false,
      attempted: true,
      path,
      message: error instanceof Error ? error.message : "unknown home route recovery error",
    };
  }
}
