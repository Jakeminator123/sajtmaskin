import { createHash } from "node:crypto";
import { parseSiteEffectsModule, SITE_EFFECTS_PATH } from "@/lib/alina-library/sketch/markers";
import { extractHrefsFromFiles } from "@/lib/gen/verify/href-route-cross-check";
import { scopeOnePageDelivery } from "@/lib/gen/route-plan/one-page-delivery";
import { isExplicitOnePagePlan } from "@/lib/gen/route-plan/route-plan-types";
import type { ScaffoldManifest } from "@/lib/gen/scaffolds";
import type { CustomerStructuralEdit } from "@/lib/builder/customer-intent";
import { isUnderRoutePath, resolveScaffoldRouteDelivery } from "@/lib/gen/scaffolds/route-delivery";
import { checkCrossFileImports } from "@/lib/gen/autofix/rules/cross-file-import-checker";
import { fixTypeOnlyModuleDefaultImports } from "@/lib/gen/autofix/rules/type-only-module-default-import-fixer";
import { parseCodeProject, serializeCodeProject, type CodeFile } from "@/lib/gen/parser";
import { isEnvArtifactPath } from "@/lib/integrations/stub-env-filter";
import { mergeVersionFilesWithWarnings, type MergeResult } from "@/lib/gen/version-file-merge";
import { buildStructuralSnapshot } from "@/lib/gen/context/structural-markup";
import { isNonTextContentFile, nonTextFileView } from "@/lib/gen/context/file-context-builder";
import { devLogAppend } from "@/lib/logging/dev-log";
import { warnLog } from "@/lib/utils/debug";
import { deriveFollowUpStateFromInputs } from "@/lib/gen/follow-up-predicate";
import type { DossierEntry } from "@/lib/gen/dossiers/types";
import {
  applyDossierCanonicalPathPolicy,
  applyDossierVerbatimPolicy,
  assertCompatibleDossierOutputClaims,
  assertPreservedDossierVerbatimFiles,
  capturePreservedDossierVerbatimSnapshot,
  restorePreservedDossierVerbatimFiles,
} from "@/lib/gen/dossiers/verbatim-policy";
import {
  dossierOutputPathIdentity,
  mapDossierPathToOutput,
  normalizeDossierProjectPath,
} from "@/lib/gen/dossiers/output-path";
import { partitionGeneratedFilesForProtectedPaths } from "@/lib/gen/scaffolds/protected-paths";
import { syncNavItemsFromRoutePlan } from "@/lib/gen/scaffolds/sync-nav-from-route-plan";
import {
  extractAppRoutePathsFromFilePaths,
  findSupersededScaffoldRoutes,
  type RoutePlan,
} from "@/lib/gen/route-plan";

interface ImportFix {
  file: string;
  addedImport: string;
  component: string;
}

function checkScaffoldImports(
  files: CodeFile[],
  scaffold: ScaffoldManifest,
): { files: CodeFile[]; fixes: ImportFix[] } {
  const layoutFile = files.find(
    (f) => f.path === "app/layout.tsx" || f.path === "src/app/layout.tsx",
  );
  if (!layoutFile) return { files, fixes: [] };

  const scaffoldComponents = scaffold.files
    .filter((f) => f.path.startsWith("components/"))
    .map((f) => {
      const exportMatch = f.content.match(
        /export\s+(?:default\s+)?function\s+(\w+)/,
      );
      if (!exportMatch) return null;
      return {
        name: exportMatch[1],
        importPath: `@/${f.path.replace(/\.tsx$/, "")}`,
      };
    })
    .filter(Boolean) as Array<{ name: string; importPath: string }>;

  const fixes: ImportFix[] = [];
  let layoutContent = layoutFile.content;

  for (const comp of scaffoldComponents) {
    const jsxRe = new RegExp(`<${comp.name}[\\s/>]`);
    const isReferenced = jsxRe.test(layoutContent);
    const importRe = new RegExp(
      `import\\s+(?:(?:\\{[^}]*\\b${comp.name}\\b[^}]*\\})|(?:${comp.name}))\\s+from\\s+`,
    );
    const isImported = importRe.test(layoutContent);

    if (isReferenced && !isImported) {
      const importLine = `import { ${comp.name} } from "${comp.importPath}";\n`;
      layoutContent = importLine + layoutContent;
      fixes.push({
        file: layoutFile.path,
        addedImport: importLine.trim(),
        component: comp.name,
      });
    }
  }

  if (fixes.length === 0) return { files, fixes };

  const updatedFiles = files.map((f) =>
    f.path === layoutFile.path ? { ...f, content: layoutContent } : f,
  );

  return { files: updatedFiles, fixes };
}

export interface MergeGeneratedProjectFilesParams {
  chatId: string;
  originalFilesJson: string;
  generatedFiles: CodeFile[];
  /** Actual source emissions; assembled files and unchanged repair echoes are not emissions. */
  emittedFiles?: CodeFile[];
  resolvedScaffold: ScaffoldManifest | null;
  previousFiles?: CodeFile[];
  /** Explicit edits grounded in this customer turn. */
  structuralEdits?: readonly CustomerStructuralEdit[];
  focusedIllustration?: import("../context/focused-illustration").FocusedIllustration;
  /**
   * Dossiers active for this generation. When provided, verbatim-mode files
   * are restored to their canonical on-disk content after merge if the LLM
   * drifted or omitted them.
   * Primary runtime path gets these from explicit orchestration meta
   * `selectedDossierIds`; legacy/eval paths may still pass [].
   */
  selectedDossiers?: DossierEntry[];
  /** Proven existing dossiers whose actual previous verbatim bytes stay frozen. */
  preservedDossiers?: DossierEntry[];
  /** File-evidenced dossiers explicitly removed by this follow-up. */
  removedDossiers?: DossierEntry[];
  /**
   * Init-only: rewrite dashboard `navItems` from this plan when the sidebar
   * still has the scaffold `{ label, href, icon }` form. Ignored on follow-up.
   */
  routePlan?: RoutePlan | null;
  /**
   * FOTO: the campaign draft's photo files, made on the server from the stored
   * draft. Init only (ignored with `previousFiles`): they join the merged
   * files and win over a file the model wrote at the same path.
   */
  campaignDraftPhotos?: readonly CodeFile[];
  /**
   * L4 PR F: files the version must carry exactly as given (the sketch's
   * `lib/site-effects.ts`). Init only; with `previousFiles` the pins are the
   * base's own (`resolvePinnedFiles`). See `enforcePinnedFiles`.
   */
  pinnedFiles?: readonly PinnedFile[];
}

/** A file the version carries as given, whatever a model or a later writer did to it. */
export type PinnedFile = { path: string; content: string };

/** What happened to a pinned file: its sha256, and whether a model or a writer changed it and it was put back. */
export type PinnedFileOutcome = { path: string; digest: string; restored: boolean };

const pinPath = (path: string) => path.replace(/\\/g, "/").replace(/^\.\//, "");

/**
 * The files this finalize pins. A first build pins what it was given (the
 * sketch build's `pinnedFiles`). A follow-up pins the base's own
 * `lib/site-effects.ts` when it is in the shape Sajtmaskin writes
 * (`parseSiteEffectsModule`), like the base's binary files: a model that
 * rewrites it gives way to the base's bytes. Only the effects switch (PR H)
 * changes it, through its own version.
 */
export function resolvePinnedFiles(params: { previousFiles?: readonly CodeFile[]; pinnedFiles?: readonly PinnedFile[] }): PinnedFile[] {
  if (params.previousFiles?.length) {
    const base = params.previousFiles.find((file) => pinPath(file.path) === SITE_EFFECTS_PATH);
    return base && parseSiteEffectsModule(base.content) ? [{ path: SITE_EFFECTS_PATH, content: base.content }] : [];
  }
  return (params.pinnedFiles ?? []).map((file) => ({ path: pinPath(file.path), content: file.content }));
}

/**
 * Puts every pinned file back as given: in place where the files have it,
 * appended where they do not. `restored` is true for a pin whose bytes were
 * missing or different. Pure.
 */
export function enforcePinnedFiles(files: readonly CodeFile[], pins: readonly PinnedFile[]): {
  files: CodeFile[];
  outcomes: PinnedFileOutcome[];
} {
  if (!pins.length) return { files: [...files], outcomes: [] };
  const byPath = new Map(pins.map((pin) => [pin.path, pin]));
  const seen = new Set<string>();
  const restored = new Set<string>();
  const kept: CodeFile[] = [];
  for (const file of files) {
    const pin = byPath.get(pinPath(file.path));
    if (!pin) {
      kept.push(file);
      continue;
    }
    // One file per pinned path: a second copy (another spelling of the path) is dropped.
    if (seen.has(pin.path)) {
      restored.add(pin.path);
      continue;
    }
    seen.add(pin.path);
    if (file.content !== pin.content || file.path !== pin.path) restored.add(pin.path);
    kept.push({ path: pin.path, content: pin.content, language: file.language || "ts" });
  }
  for (const pin of pins) {
    if (seen.has(pin.path)) continue;
    restored.add(pin.path);
    kept.push({ path: pin.path, content: pin.content, language: "ts" });
  }
  return {
    files: kept,
    outcomes: pins.map((pin) => ({ path: pin.path, digest: sha256Hex(pin.content), restored: restored.has(pin.path) })),
  };
}

/** One outcome per path; `restored` once any pass restored it. */
export function mergePinnedOutcomes(...lists: readonly (readonly PinnedFileOutcome[] | undefined)[]): PinnedFileOutcome[] {
  const merged = new Map<string, PinnedFileOutcome>();
  for (const outcome of lists.flatMap((list) => list ?? [])) {
    const earlier = merged.get(outcome.path);
    merged.set(outcome.path, earlier ? { ...outcome, restored: earlier.restored || outcome.restored } : outcome);
  }
  return [...merged.values()];
}

const sha256Hex = (content: string) => createHash("sha256").update(content).digest("hex");

export interface MergeGeneratedProjectFilesResult {
  filesJson: string;
  /** L4 PR F: the pinned files (`resolvePinnedFiles`), absent when there are none. */
  pinnedFiles?: PinnedFileOutcome[];
  /** A tentative candidate with these findings must be repaired before it can be saved. */
  incompleteFiles?: MergeResult["incompleteFiles"];
  /** Retained for the finalized generation output contract. */
  rejectedShrinks: Array<{ file: string; previousSize: number; newSize: number }>;
  /**
   * Files reverted by the structural-elements guard (Element Preservation Guard).
   * Kept separate from `rejectedShrinks` because the user-facing reason is different:
   * the new file dropped a high-value element (`<video>`, `<canvas>`, `<form>`,
   * R3F `<Canvas>`, Rapier `<Physics>`, video/media component, section landmark).
   * Without surfacing this, follow-ups like "byt hero till intro" silently fail.
   */
  rejectedStructural: Array<{
    file: string;
    droppedElements: Array<{ kind: string; label: string }>;
  }>;
  /**
   * Files whose scaffold-default content was BLOCKED from silently persisting
   * because they belong to the "must be LLM-emitted" path set — primarily
   * `app/page.tsx` (and `src/app/page.tsx`). When this list is non-empty AND
   * the LLM did not emit its own version, the merge result is missing that
   * path and callers should treat the version as verification-blocked.
   *
   * This is the OMTAG fas 1·05 rotorsaksfix for the "Nordic Future Summit"
   * bug class: scaffold-default page.tsx leaking into a user's brand layout.
   *
   * Each entry lists the offending path and whether the LLM emitted its own
   * replacement (`emittedByLlm: true` → merge result still contains a
   * content, it's just the LLM's; `false` → file is absent in merged output).
   */
  scaffoldDefaultsBlocked: Array<{ path: string; emittedByLlm: boolean }>;
  /**
   * Essential LLM-only files that are MISSING from the merged output.
   * Derived from `scaffoldDefaultsBlocked` where `emittedByLlm === false`.
   * Callers (finalize-version → preflight) should mark the version as
   * verification-blocked so the user sees the error instead of a half-baked
   * site assembled from scaffold defaults.
   */
  missingEmittedEssentials: string[];
  /**
   * Imports the LLM made to local files that did not exist in the merged
   * file set. `cross-file-import-checker` auto-stubbed each of them so the
   * build doesn't die — but the stubs render `null`, meaning the user sees
   * a hollow shell where the real component should have been. When an obvious
   * sibling exists, the checker may instead rewrite the import path and set
   * `rewireTarget`.
   *
   * Plan-02 / STATUS-02: not an `error` — the build IS shippable; just
   * incomplete relative to what the LLM intended.
   */
  crossFileStubs: Array<{
    sourceFile: string;
    missingImport: string;
    stubFile: string;
    rewireTarget?: string;
    rewireImportSpec?: string;
    /** Present when the missing import matches a dossier exposes entry. */
    dossierId?: string;
    capability?: string;
  }>;
}

/** Shared preparation for production, partial-file retries and offline eval. */
export function prepareGeneratedProjectCandidate({
  contentForVersion,
  ...mergeInput
}: Omit<MergeGeneratedProjectFilesParams, "originalFilesJson" | "generatedFiles"> & {
  contentForVersion: string;
}): MergeGeneratedProjectFilesResult & { generatedFiles: CodeFile[] } {
  const parsedFiles = parseCodeProject(contentForVersion).files;
  const generatedFiles = parsedFiles.map((file) => ({
    ...file,
    language: file.language || "tsx",
  }));
  return {
    ...mergeGeneratedProjectFiles({
      ...mergeInput,
      originalFilesJson: JSON.stringify(parsedFiles),
      generatedFiles,
    }),
    generatedFiles,
  };
}

/** Preserve source provenance when a repair works on the assembled project. */
export function updateEmittedFilesAfterRepair(
  emittedFiles: CodeFile[],
  candidateFiles: CodeFile[],
  repairedFiles: CodeFile[],
  source: "llm" | "mechanical",
): CodeFile[] {
  const emitted = new Map(emittedFiles.map((file) => [file.path, file]));
  const candidate = new Map(candidateFiles.map((file) => [file.path, file]));
  for (const file of repairedFiles) {
    if (isEnvArtifactPath(file.path)) continue;
    if (emitted.has(file.path) || (source === "llm" && candidate.get(file.path)?.content !== file.content)) {
      emitted.set(file.path, file);
    }
  }
  return [...emitted.values()];
}

/**
 * The paths of the binary files a model is shown one line for (FOTO F1). A
 * repair's echo on one of them is no edit: callers drop it and keep the file.
 */
export function nonTextFilePaths(files: readonly CodeFile[]): ReadonlySet<string> {
  return new Set(files.filter(isNonTextContentFile).map(({ path }) => path));
}

/**
 * Env requirements may be judged, but stored values must never reach a model.
 * Nor do a binary file's bytes (FOTO F1): one line with its path, type and size.
 */
export function serializeProjectCandidateForVerifier(files: CodeFile[]): string {
  return serializeCodeProject(files.map((file) => isNonTextContentFile(file)
    ? { ...file, content: nonTextFileView(file) }
    : !isEnvArtifactPath(file.path) ? file : {
    ...file,
    content: file.content.split(/\r?\n/).flatMap((line) => {
      const key = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1];
      return key ? [`${key}=`] : [];
    }).join("\n"),
  }));
}

/**
 * The write-back of a repair that saw `serializeProjectCandidateForVerifier`
 * (FOTO N1): a binary file was one line and an env file its keys, so the
 * answer on one of their paths is no edit. The project's own file stays, byte
 * for byte; every other answered file goes through.
 */
export function keepFilesHiddenFromModel(project: readonly CodeFile[], answered: readonly CodeFile[]): CodeFile[] {
  const hidden = new Map(project
    .filter((file) => isNonTextContentFile(file) || isEnvArtifactPath(file.path))
    .map((file) => [file.path, file]));
  return answered.map((file) => hidden.get(file.path) ?? file);
}

function normalizeDossierPath(path: string): string {
  return normalizeDossierProjectPath(path);
}

function dossierPathOwnershipIdentity(path: string): string {
  return dossierOutputPathIdentity(normalizeDossierPath(path));
}

export function removeExplicitlyRemovedDossierFiles(params: {
  files: CodeFile[];
  removedDossiers: readonly DossierEntry[];
  selectedDossiers: readonly DossierEntry[];
  preservedDossiers?: readonly DossierEntry[];
}): { files: CodeFile[]; removedPaths: string[] } {
  const activePaths = new Set(
    [...params.selectedDossiers, ...(params.preservedDossiers ?? [])].flatMap((dossier) =>
      (dossier.files ?? []).map((file) =>
        dossierPathOwnershipIdentity(mapDossierPathToOutput(file.path)),
      ),
    ),
  );
  const removablePaths = new Set(
    params.removedDossiers.flatMap((dossier) =>
      (dossier.files ?? [])
        .map((file) =>
          dossierPathOwnershipIdentity(mapDossierPathToOutput(file.path)),
        )
        .filter((path) => !activePaths.has(path)),
    ),
  );
  if (removablePaths.size === 0) {
    return { files: params.files, removedPaths: [] };
  }
  const removedPaths: string[] = [];
  const files = params.files.filter((file) => {
    const path = normalizeDossierPath(file.path);
    if (!removablePaths.has(dossierOutputPathIdentity(path))) return true;
    removedPaths.push(path);
    return false;
  });
  return { files, removedPaths: removedPaths.sort() };
}

/**
 * Paths whose content may NEVER come from scaffold defaults. If the LLM
 * doesn't emit these, the merge result omits them and the version is
 * marked verification-blocked — rather than silently serving a scaffold
 * page.tsx under a user-specific layout.tsx ("Nordic Future Summit"-class).
 *
 * `app/layout.tsx` is intentionally NOT in this set — LLMs frequently skip
 * layout edits and the scaffold's layout is usually the right choice.
 * Config files (`tailwind.config.*`, `next.config.*`, `package.json`,
 * `tsconfig.json`, `app/globals.css`) also stay available as scaffold
 * defaults since LLMs emit them inconsistently and they rarely cause
 * brand-leak bugs.
 */

const LLM_ONLY_PATHS: ReadonlySet<string> = new Set([
  "app/page.tsx",
  "src/app/page.tsx",
]);

function isLlmOnlyPath(path: string): boolean {
  return LLM_ONLY_PATHS.has(path.replace(/\\/g, "/"));
}


function applyNavPlanSync(
  files: CodeFile[],
  routePlan: RoutePlan | null | undefined,
  chatId: string,
  isFollowUp: boolean,
  scaffold: ScaffoldManifest | null,
): { files: CodeFile[]; changed: boolean } {
  if (!routePlan || isFollowUp || isExplicitOnePagePlan(routePlan)) return { files, changed: false };
  const result = syncNavItemsFromRoutePlan({ files, routePlan, isFollowUp, scaffold });
  if (result.changedPaths.length > 0) {
    devLogAppend("in-progress", {
      type: "scaffold-nav-plan-sync",
      chatId,
      changedPaths: result.changedPaths,
    });
  }
  return { files: result.files, changed: result.changedPaths.length > 0 };
}

/**
 * SCAFFOLD_PROTECTED_PATHS — counterpart of `LLM_ONLY_PATHS`.
 *
 * Source of truth + partition helper now live in
 * `@/lib/gen/scaffolds/protected-paths`. See that module for context on
 * why the set is shared with server-verify and the manual repair route.
 */

/**
 * FOTO: a campaign first build's version carries the draft's photo files, the
 * same bytes as the draft's version. Added after every merge branch, so no
 * scaffold, model or repair file can take their place.
 * FOTO F1: no model sees a binary file's bytes, so none rewrites one. A
 * follow-up merges on its base, which keeps its binary files (the draft's
 * photos, an imported repo's images and fonts); a file a model wrote on one of
 * their paths gives way to the base's own bytes.
 *
 * L4 PR F: pinned files (`resolvePinnedFiles`) join a first build's generated
 * files before the merge, in place of the model's own version, so the import
 * checks see them and stub nothing; after every merge branch they are put back
 * as given (`enforcePinnedFiles`). Nothing throws on a pinned file.
 */
export function mergeGeneratedProjectFiles(params: MergeGeneratedProjectFilesParams): MergeGeneratedProjectFilesResult {
  const pins = resolvePinnedFiles(params);
  if (!pins.length) return mergeWithFixedFiles(params);
  const firstBuild = !params.previousFiles?.length;
  // The model's own version, or its absence, before the pin takes its place.
  const emitted = enforcePinnedFiles(params.generatedFiles, pins);
  const result = mergeWithFixedFiles(firstBuild ? { ...params, generatedFiles: emitted.files } : params);
  const enforced = enforcePinnedFiles(JSON.parse(result.filesJson) as CodeFile[], pins);
  const outcomes = firstBuild ? mergePinnedOutcomes(emitted.outcomes, enforced.outcomes) : enforced.outcomes;
  const restored = outcomes.filter((outcome) => outcome.restored).map(({ path }) => path);
  if (restored.length) devLogAppend("in-progress", { type: "pinned-file-restored", chatId: params.chatId, paths: restored });
  return {
    ...result,
    filesJson: enforced.outcomes.some((outcome) => outcome.restored) ? JSON.stringify(enforced.files) : result.filesJson,
    pinnedFiles: outcomes,
  };
}

function mergeWithFixedFiles(params: MergeGeneratedProjectFilesParams): MergeGeneratedProjectFilesResult {
  const result = mergeProjectFiles(params);
  if (params.previousFiles?.length) {
    const originals = new Map(params.previousFiles.filter(isNonTextContentFile).map((file) => [file.path, file]));
    if (originals.size === 0) return result;
    const merged = JSON.parse(result.filesJson) as CodeFile[];
    const kept = merged.map((file) => {
      const original = originals.get(file.path);
      return original && original.content !== file.content ? original : file;
    });
    const restored = kept.filter((file, index) => file !== merged[index]).map(({ path }) => path);
    if (restored.length === 0) return result;
    devLogAppend("in-progress", { type: "binary-overwrite-blocked", chatId: params.chatId, paths: restored });
    return { ...result, filesJson: JSON.stringify(kept) };
  }
  const photos = params.campaignDraftPhotos ?? [];
  if (photos.length === 0) return result;
  const photoPaths = new Set(photos.map(({ path }) => path));
  const merged = (JSON.parse(result.filesJson) as CodeFile[])
    .filter((file) => !photoPaths.has(file.path.replace(/\\/g, "/")));
  return { ...result, filesJson: JSON.stringify([...merged, ...photos]) };
}

function mergeProjectFiles({
  chatId,
  originalFilesJson,
  generatedFiles: rawGeneratedFiles,
  emittedFiles,
  resolvedScaffold,
  previousFiles,
  structuralEdits,
  focusedIllustration,
  selectedDossiers,
  preservedDossiers,
  removedDossiers,
  routePlan,
}: MergeGeneratedProjectFilesParams): MergeGeneratedProjectFilesResult {
  const emittedPaths = new Set((emittedFiles ?? rawGeneratedFiles).map((file) => file.path.replace(/\\/g, "/")));
  const candidateFiles = emittedFiles && resolvedScaffold && !previousFiles?.length
    ? rawGeneratedFiles.filter((file) => !isLlmOnlyPath(file.path) || emittedPaths.has(file.path.replace(/\\/g, "/")))
    : rawGeneratedFiles;
  // B05: ids of the dossiers selected for THIS generation. Threaded into
  // checkCrossFileImports so the refuseDossierStubs gate only fires for an
  // unresolved import owned by a selected dossier (not any registry-wide match).
  const removedDossierIds = new Set(
    (removedDossiers ?? []).map((dossier) => dossier.id),
  );
  const effectivePreservedDossiers = (preservedDossiers ?? []).filter(
    (dossier) => !removedDossierIds.has(dossier.id),
  );
  const selectedDossierIds = Array.from(
    new Set([
      ...(selectedDossiers ?? []).map((dossier) => dossier.id),
      ...effectivePreservedDossiers.map((dossier) => dossier.id),
    ]),
  );

  // SCAFFOLD_PROTECTED_PATHS: drop LLM emissions targeting paths that must
  // come from the scaffold default. This guard runs BEFORE merge so both the
  // init branch (scaffold-base wins) and the follow-up branch (previousFiles
  // wins) keep the canonical version. See note on `SCAFFOLD_PROTECTED_PATHS`.
  const protectedPartition =
    partitionGeneratedFilesForProtectedPaths(candidateFiles);
  if (protectedPartition.dropped.length > 0) {
    const droppedPaths = protectedPartition.dropped.map((f) => f.path);
    warnLog(
      "engine",
      "Scaffold-protected paths emitted by LLM — dropping LLM versions to keep scaffold/previous default",
      { chatId, droppedPaths },
    );
    devLogAppend("in-progress", {
      type: "scaffold-protected-overwrite-blocked",
      chatId,
      droppedPaths,
    });
  }
  const generatedFiles = protectedPartition.kept;

  // OMTAG Fas 2·A / E2: unified follow-up predicate. We only need the
  // `hasMergeablePrevious` answer here — whether there are files to merge
  // against — but routing through the shared module keeps the semantics in
  // lock-step with orchestrate + stream-post.
  const { hasMergeablePrevious } = deriveFollowUpStateFromInputs({
    persistedScaffoldId: resolvedScaffold?.id ?? null,
    previousFilesCount: previousFiles?.length ?? 0,
  });

  if (hasMergeablePrevious) {
    const preservedVerbatim = capturePreservedDossierVerbatimSnapshot({
      previousFiles: previousFiles!,
      preservedDossiers: effectivePreservedDossiers,
    });
    // Frozen paths will keep their previous bytes. Ignore rewrites of their
    // exact paths, but leave aliases for the dossier collision checks to reject.
    const preservedPaths = new Set([...preservedVerbatim.byIdentity.values()].map(({ path }) => path));
    const followUpFiles = generatedFiles.filter(({ path }) => !preservedPaths.has(path));
    const mergeResult = mergeVersionFilesWithWarnings(previousFiles!, followUpFiles, {
      checkCompleteness: true,
      rejectDroppedStructuralElements: true,
      ...(structuralEdits?.length ? { structuralEdits } : {}),
      ...(focusedIllustration && { focusedIllustration }),
    });
    if (mergeResult.warnings.length > 0) {
      devLogAppend("in-progress", {
        type: "merge-warnings",
        chatId,
        warnings: mergeResult.warnings,
      });
    }
    assertCompatibleDossierOutputClaims({
      files: mergeResult.files,
      selectedDossiers: selectedDossiers ?? [],
      preservedVerbatim,
    });
    if (mergeResult.incompleteFiles?.length) {
      // Supply the complete proposal as repair context. Policy, stubs and other
      // transforms run only once a genuinely complete candidate is available.
      return {
        filesJson: JSON.stringify(mergeResult.files),
        incompleteFiles: mergeResult.incompleteFiles,
        rejectedShrinks: [],
        rejectedStructural: [],
        scaffoldDefaultsBlocked: [],
        missingEmittedEssentials: [],
        crossFileStubs: [],
      };
    }
    const canonicalInstall = applyDossierVerbatimPolicy({
      llmFiles: mergeResult.files,
      selectedDossiers: selectedDossiers ?? [],
      preservedVerbatim,
      chatId,
      followUp: true,
    });
    const preservedPrepass = restorePreservedDossierVerbatimFiles({
      files: canonicalInstall.files,
      snapshot: preservedVerbatim,
    });
    const mergedFiles = preservedPrepass.files;
    const rejectedStructural = mergeResult.warnings
      .filter((w) => w.type === "structural-elements-dropped")
      .map((w) => ({
        file: w.file,
        droppedElements: w.droppedElements ?? [],
      }));
    if (rejectedStructural.length > 0) {
      // Element Preservation Guard fired: log loud so the silent
      // "byt hero till intro" follow-up bug is observable server-side too.
      // Same payload is bubbled to the client via SSE `done.rejectedStructural`.
      warnLog("engine", "Element Preservation Guard reverted follow-up file(s)", {
        chatId,
        rejectedStructural,
      });
    }

    const crossFileResult = checkCrossFileImports(mergedFiles, selectedDossierIds);
    assertPreservedDossierVerbatimFiles({
      files: crossFileResult.files,
      snapshot: preservedVerbatim,
    });
    let finalFiles = crossFileResult.files;
    if (crossFileResult.fixes.length > 0) {
      devLogAppend("in-progress", {
        type: "cross-file-import-checker",
        chatId,
        fixes: crossFileResult.fixes,
      });
    }

    // Post cross-file: drop default imports that resolve to modules which
    // only `export type X` (TS1361 / missing-default-export). See
    // `type-only-module-default-import-fixer.ts` header for the empirical
    // showcase-gallery.tsx case.
    const typeOnlyModuleResult = fixTypeOnlyModuleDefaultImports(finalFiles);
    if (typeOnlyModuleResult.fixes.length > 0) {
      finalFiles = typeOnlyModuleResult.files;
      devLogAppend("in-progress", {
        type: "type-only-module-default-import-fixer",
        chatId,
        fixes: typeOnlyModuleResult.fixes,
      });
    }
    assertPreservedDossierVerbatimFiles({ files: finalFiles, snapshot: preservedVerbatim });

    if (resolvedScaffold) {
      const importResult = checkScaffoldImports(finalFiles, resolvedScaffold);
      finalFiles = importResult.files;
      if (importResult.fixes.length > 0) {
        devLogAppend("in-progress", {
          type: "scaffold-import-checker",
          chatId,
          fixes: importResult.fixes,
        });
      }
    }
    assertPreservedDossierVerbatimFiles({ files: finalFiles, snapshot: preservedVerbatim });

    const verbatimResult1 = applyDossierVerbatimPolicy({
      llmFiles: finalFiles,
      selectedDossiers: selectedDossiers ?? [],
      preservedVerbatim,
      chatId,
      followUp: true,
    });
    // Merge metadata can still carry a whole-dossier removal for a scoped
    // edit. Keep the entire dossier if a rendered route still uses its files.
    const removableDossiers = removedDossiers ?? [];
    const pathsStillRendered = structuralEdits?.length && removableDossiers.length
      ? new Set(Array.from(buildStructuralSnapshot(verbatimResult1.files).contextsByRoute.values())
        .flatMap((contexts) => contexts.map(({ path }) => dossierPathOwnershipIdentity(path))))
      : null;
    const unmountedDossiers = pathsStillRendered
      ? removableDossiers.filter((dossier) => !(dossier.files ?? []).some((file) =>
        pathsStillRendered.has(dossierPathOwnershipIdentity(mapDossierPathToOutput(file.path)))))
      : removableDossiers;
    const removalResult = removeExplicitlyRemovedDossierFiles({
      files: verbatimResult1.files,
      removedDossiers: unmountedDossiers,
      selectedDossiers: selectedDossiers ?? [],
      preservedDossiers: effectivePreservedDossiers,
    });
    if (removalResult.removedPaths.length > 0) {
      devLogAppend("in-progress", {
        type: "dossier-files-removed",
        chatId,
        removedDossierIds: unmountedDossiers.map((dossier) => dossier.id),
        removedPaths: removalResult.removedPaths,
      });
    }
    // The first import pass ran while the old dossier files still existed.
    // Re-run after explicit deletion so any importer the model forgot to edit
    // is rewired/stubbed and surfaced as degraded instead of shipping a
    // dangling module import.
    const postRemovalCrossFileResult =
      removalResult.removedPaths.length > 0
        ? checkCrossFileImports(removalResult.files, selectedDossierIds)
        : { files: removalResult.files, fixes: [] };
    assertPreservedDossierVerbatimFiles({
      files: postRemovalCrossFileResult.files,
      snapshot: preservedVerbatim,
    });
    if (postRemovalCrossFileResult.fixes.length > 0) {
      devLogAppend("in-progress", {
        type: "post-removal-cross-file-import-checker",
        chatId,
        fixes: postRemovalCrossFileResult.fixes,
      });
    }
    const finalDossierResult =
      removalResult.removedPaths.length > 0
        ? applyDossierVerbatimPolicy({
            llmFiles: postRemovalCrossFileResult.files,
            selectedDossiers: selectedDossiers ?? [],
            preservedVerbatim,
            followUp: true,
          })
        : { files: postRemovalCrossFileResult.files, restored: [] };
    const postRemovalVerbatimDrift = finalDossierResult.restored.filter(
      (event) => event.reason === "verbatim_content_drift",
    );
    if (postRemovalVerbatimDrift.length > 0) {
      throw new Error(
        `[dossiers] post-removal-verbatim-mutation: cross-file repair mutated canonical bytes for ${postRemovalVerbatimDrift
          .map((event) => `${event.dossierId}:${event.path}`)
          .join(", ")}`,
      );
    }
    assertPreservedDossierVerbatimFiles({
      files: finalDossierResult.files,
      snapshot: preservedVerbatim,
    });

    return {
      filesJson: JSON.stringify(finalDossierResult.files),
      rejectedShrinks: [],
      rejectedStructural,
      scaffoldDefaultsBlocked: [],
      missingEmittedEssentials: [],
      crossFileStubs: [
        ...crossFileResult.fixes,
        ...postRemovalCrossFileResult.fixes,
      ],
    };
  }

  if (resolvedScaffold) {
    // OMTAG 1·05: partition scaffold files into "safe to use as default"
    // (config, layout, globals.css, components, …) and "must be emitted by
    // the LLM" (app/page.tsx specifically). We build the merge base only
    // from the safe set; the LLM-only set is tracked separately so the
    // caller knows when the LLM forgot to emit an essential file.
    const llmOnlyScaffoldPaths: string[] = [];
    // Drop scaffold pages whose locale-alternate the model already emitted
    // (scaffold `/blog` vs generated `/blogg`, or the reverse). Keeping both
    // leaves the scaffold's copy in the project with nothing linking to it.
    const supersededRoutes = findSupersededScaffoldRoutes(
      extractAppRoutePathsFromFilePaths((emittedFiles ?? generatedFiles).map((file) => file.path)),
      extractAppRoutePathsFromFilePaths(resolvedScaffold.files.map((file) => file.path)),
    );
    const supersededScaffoldPaths: string[] = [];
    // SM-048: third scaffoldBase filter — the route plan decides which of
    // the scaffold's ROUTE files materialize. Composes with (not replaces)
    // the two filters above. See `resolveScaffoldRouteDelivery` for the
    // delivery semantics and the fail-open rules.
    //
    // KNOWN LIMIT (deliberate, not fixed here): a narrower plan in a
    // FOLLOW-UP does not remove route files that already live in
    // `previousFiles` — the follow-up branch returns early on
    // `hasMergeablePrevious` and never reaches this init-only code.
    const routeDelivery = resolveScaffoldRouteDelivery(
      resolvedScaffold.routeContract,
      routePlan,
    );
    // A linked scaffold page may hold the requested content when the model
    // deliberately reuses it. Give the same preservation guard a chance to
    // inspect it before dropping a contractual scaffold route.
    const linkedOnePageRoutes = isExplicitOnePagePlan(routePlan)
      ? extractHrefsFromFiles(generatedFiles)
      : [];
    const planFilteredScaffoldDrops: Array<{
      path: string;
      routePath: string;
      category: string;
    }> = [];
    const scaffoldBase = resolvedScaffold.files
      .filter((file) => {
        if (isLlmOnlyPath(file.path)) {
          llmOnlyScaffoldPaths.push(file.path);
          return false;
        }
        if (isUnderRoutePath(file.path, supersededRoutes)) {
          supersededScaffoldPaths.push(file.path);
          return false;
        }
        const drop = routeDelivery?.classifyDrop(file.path);
        if (drop && !linkedOnePageRoutes.some(({ basePath, isDynamic }) =>
          drop.routePath === basePath || (isDynamic && drop.routePath.startsWith(basePath + "/")))) {
          planFilteredScaffoldDrops.push({ path: file.path, ...drop });
          return false;
        }
        return true;
      })
      .map((file) => ({
        path: file.path,
        content: file.content,
        language: "tsx" as const,
      }));
    if (supersededScaffoldPaths.length > 0) {
      devLogAppend("in-progress", {
        type: "scaffold-locale-superseded",
        chatId,
        supersededRoutes,
        droppedPaths: supersededScaffoldPaths,
      });
    }
    if (planFilteredScaffoldDrops.length > 0) {
      devLogAppend("in-progress", {
        type: "scaffold-route-plan-filtered",
        chatId,
        scaffold: resolvedScaffold.id,
        plannedRoutes: routeDelivery?.plannedRoutePaths ?? [],
        dropped: planFilteredScaffoldDrops,
      });
    }

    const mergeResult = mergeVersionFilesWithWarnings(scaffoldBase, generatedFiles);
    const mergedFiles = scopeOnePageDelivery(mergeResult.files, routePlan);
    if (mergeResult.warnings.length > 0) {
      devLogAppend("in-progress", {
        type: "merge-warnings",
        chatId,
        warnings: mergeResult.warnings,
      });
    }

    // Which LLM-only paths did the generator actually emit? (Used both for
    // observability logging and for the missingEmittedEssentials signal.)
    const scaffoldDefaultsBlocked = llmOnlyScaffoldPaths.map((path) => ({
      path,
      emittedByLlm: emittedPaths.has(path.replace(/\\/g, "/")),
    }));
    const missingEmittedEssentials = scaffoldDefaultsBlocked
      .filter((b) => !b.emittedByLlm)
      .map((b) => b.path);
    if (missingEmittedEssentials.length > 0) {
      // Loud server-side signal: caller (finalize-version → preflight)
      // should mark the version verification-blocked. Client sees it via
      // the downstream SSE preflight payload.
      warnLog(
        "engine",
        "LLM did not emit essential file(s); scaffold default was blocked from persisting",
        { chatId, missingEmittedEssentials, scaffold: resolvedScaffold.id },
      );
      devLogAppend("in-progress", {
        type: "scaffold-default-blocked",
        chatId,
        scaffold: resolvedScaffold.id,
        missingEmittedEssentials,
      });
    }

    const canonicalPathResult = applyDossierCanonicalPathPolicy({
      llmFiles: mergedFiles,
      selectedDossiers: selectedDossiers ?? [],
    });
    const crossFileResult = checkCrossFileImports(canonicalPathResult.files, selectedDossierIds);
    let afterCrossFile = crossFileResult.files;
    if (crossFileResult.fixes.length > 0) {
      devLogAppend("in-progress", {
        type: "cross-file-import-checker",
        chatId,
        fixes: crossFileResult.fixes,
      });
    }

    const typeOnlyModuleResult = fixTypeOnlyModuleDefaultImports(afterCrossFile);
    if (typeOnlyModuleResult.fixes.length > 0) {
      afterCrossFile = typeOnlyModuleResult.files;
      devLogAppend("in-progress", {
        type: "type-only-module-default-import-fixer",
        chatId,
        fixes: typeOnlyModuleResult.fixes,
      });
    }

    const importResult = checkScaffoldImports(afterCrossFile, resolvedScaffold);
    if (importResult.fixes.length > 0) {
      devLogAppend("in-progress", {
        type: "scaffold-import-checker",
        chatId,
        fixes: importResult.fixes,
      });
    }

    // Nav-sync before verbatim: a dossier mapped onto the sidebar path
    // must win. Syncing after restore would rewrite protected bytes.
    const navSyncedInit = applyNavPlanSync(
      importResult.files,
      routePlan,
      chatId,
      false,
      resolvedScaffold,
    );
    const verbatimResult2 = applyDossierVerbatimPolicy({
      llmFiles: navSyncedInit.files,
      selectedDossiers: selectedDossiers ?? [],
      chatId,
    });

    return {
      filesJson: JSON.stringify(verbatimResult2.files),
      rejectedShrinks: [],
      rejectedStructural: [],
      scaffoldDefaultsBlocked,
      missingEmittedEssentials,
      crossFileStubs: crossFileResult.fixes,
    };
  }

  const scopedGeneratedFiles = scopeOnePageDelivery(generatedFiles, routePlan);
  const canonicalPathResult = applyDossierCanonicalPathPolicy({
    llmFiles: scopedGeneratedFiles,
    selectedDossiers: selectedDossiers ?? [],
  });
  const crossFileResult = checkCrossFileImports(canonicalPathResult.files, selectedDossierIds);
  let crossFileFiles = crossFileResult.files;
  if (crossFileResult.fixes.length > 0) {
    devLogAppend("in-progress", {
      type: "cross-file-import-checker",
      chatId,
      fixes: crossFileResult.fixes,
    });
  }
  const typeOnlyModuleResult = fixTypeOnlyModuleDefaultImports(crossFileFiles);
  if (typeOnlyModuleResult.fixes.length > 0) {
    crossFileFiles = typeOnlyModuleResult.files;
    devLogAppend("in-progress", {
      type: "type-only-module-default-import-fixer",
      chatId,
      fixes: typeOnlyModuleResult.fixes,
    });
  }
  if (scopedGeneratedFiles !== generatedFiles || crossFileResult.fixes.length > 0 || typeOnlyModuleResult.fixes.length > 0) {
    // No scaffold → no `navSurface` → nav-sync is a deliberate no-op here;
    // the manifest owns the nav surface (SM-051 bug class).
    const navSyncedNoScaffold = applyNavPlanSync(
      crossFileFiles,
      routePlan,
      chatId,
      false,
      null,
    );
    const verbatimResult3 = applyDossierVerbatimPolicy({
      llmFiles: navSyncedNoScaffold.files,
      selectedDossiers: selectedDossiers ?? [],
      chatId,
    });
    return {
      filesJson: JSON.stringify(verbatimResult3.files),
      rejectedShrinks: [],
      rejectedStructural: [],
      scaffoldDefaultsBlocked: [],
      missingEmittedEssentials: [],
      crossFileStubs: crossFileResult.fixes,
    };
  }

  // No merges or fixes — still apply verbatim policy on the raw generated files.
  // The top-of-function SCAFFOLD_PROTECTED_PATHS filter operates on
  // `generatedFiles`, but this fallback branch reads `originalFilesJson`
  // directly. Without re-applying the filter here, an LLM emission that
  // landed in `originalFilesJson` (e.g. a partial-file-repair snapshot,
  // legacy no-scaffold callsite) could bypass the guard and ship broken
  // utility content. Filter again to keep the invariant.
  const parsedOriginal: CodeFile[] = JSON.parse(originalFilesJson);
  const originalPartition =
    partitionGeneratedFilesForProtectedPaths(parsedOriginal);
  if (originalPartition.dropped.length > 0) {
    const droppedPaths = originalPartition.dropped.map((f) => f.path);
    warnLog(
      "engine",
      "Scaffold-protected paths in originalFilesJson fallback — dropping LLM versions",
      { chatId, droppedPaths },
    );
    devLogAppend("in-progress", {
      type: "scaffold-protected-overwrite-blocked",
      chatId,
      droppedPaths,
      branch: "no-merge-no-fixes-fallback",
    });
  }
  const safeOriginal = originalPartition.kept;
  const navSyncedFallback = applyNavPlanSync(
    safeOriginal,
    routePlan,
    chatId,
    false,
    null,
  );
  const verbatimResult4 = applyDossierVerbatimPolicy({
    llmFiles: navSyncedFallback.files,
    selectedDossiers: selectedDossiers ?? [],
    chatId,
  });
  const hasFilteredOriginal = originalPartition.dropped.length > 0;
  return {
    filesJson:
      verbatimResult4.changed || hasFilteredOriginal || navSyncedFallback.changed
        ? JSON.stringify(verbatimResult4.files)
        : originalFilesJson,
    rejectedShrinks: [],
    rejectedStructural: [],
    scaffoldDefaultsBlocked: [],
    missingEmittedEssentials: [],
    crossFileStubs: crossFileResult.fixes,
  };
}
