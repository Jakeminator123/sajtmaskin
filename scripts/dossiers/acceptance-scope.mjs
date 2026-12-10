#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { changedFilesForEvent, HEAVY_CI_LABEL, wantsHeavyCi } from "../workflow/ci-scope.mjs";
import { pathMatchesPattern } from "../workflow/path-impact.mjs";
import { DOSSIER_ACCEPTANCE_PATHS } from "./acceptance-paths.mjs";
import { acceptanceCatalog } from "./list-acceptance-matrix.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function matchesAcceptanceContract(path) {
  return DOSSIER_ACCEPTANCE_PATHS.some((pattern) => pathMatchesPattern(path, pattern));
}

/** Each acceptance project reads one dossier. Shared scaffold/export/UI inputs
 * (including their transitive consumers) always select the full catalog. A
 * removed/renamed/file-less/unknown dossier cannot prove a smaller matrix. */
export function selectAffectedDossiers(paths, catalog) {
  const all = catalog.map(entry => entry.id);
  const selected = new Set();
  for (const path of paths) {
    // Dependency completion consults every manifest when resolving npm ranges.
    // A manifest can therefore affect consumers outside its own dossier.
    if (path.endsWith("/manifest.json")) return { dossiers: all, matrixMode: "full" };
    const match = /^data\/dossiers\/(hard|soft)\/([a-z0-9][a-z0-9-]*)\//.exec(path);
    if (!match || !catalog.some(entry => entry.class === match[1] && entry.id === match[2])) {
      return { dossiers: all, matrixMode: "full" };
    }
    selected.add(match[2]);
  }
  return selected.size ? { dossiers: [...selected].sort(), matrixMode: "affected" }
    : { dossiers: all, matrixMode: "full" };
}

/** More edited dossiers than this in one Preview PR are left to promote. */
export const DOSSIER_EDIT_CAP = 8;

const DOSSIER_DIR_RE = /^data\/dossiers\/(hard|soft)\/([a-z0-9][a-z0-9-]*)\//;

/**
 * Ägarbeslut 2026-12-10: a Preview PR that edits a dossier proves that dossier
 * in its own PR, without a label. Only paths inside one dossier's own
 * directory count, and a manifest selects just its own dossier (promote still
 * builds the full catalog). A dossier that is not in the acceptance catalog
 * (deleted, or without files) has nothing to build and is left out.
 *
 * @returns {string[]} sorted ids of the edited catalog dossiers
 */
export function selectEditedDossiers(paths, catalog) {
  const edited = new Set();
  for (const path of paths) {
    const match = DOSSIER_DIR_RE.exec(path);
    if (match && catalog.some(entry => entry.class === match[1] && entry.id === match[2])) edited.add(match[2]);
  }
  return [...edited].sort();
}

/**
 * Decide whether this event must run the expensive dossier matrix.
 *
 * PRs to master (promote) and every scheduled/manual run build the complete
 * catalog. A Preview PR with the opt-in `ci-tung` label builds the dossiers
 * its diff affects (full catalog if the diff cannot be proven). A Preview PR
 * without the label that edits at most `DOSSIER_EDIT_CAP` dossiers builds
 * exactly those (`dossier-edit-affected`); shared inputs in the same diff are
 * still left to promote. Other Preview PRs and every Preview push never run
 * it; they only report which dossiers their diff touches (`deferredDossiers`).
 *
 * @param {{
 *   eventName?: string,
 *   ref?: string,
 *   baseRef?: string,
 *   labels?: unknown,
 *   baseSha?: string,
 *   headSha?: string,
 *   cwd?: string,
 *   gitCommand?: (...args: unknown[]) => { status?: number, stdout?: string, stderr?: string, error?: Error },
 * }} [input]
 */
export function decideAcceptanceScope({
  eventName,
  ref = "",
  baseRef = "",
  labels = [],
  baseSha,
  headSha,
  cwd = REPO_ROOT,
  gitCommand,
} = {}) {
  const event = String(eventName ?? "").trim();
  // A corrupt catalog is a failed classifier, never a green empty matrix.
  const catalog = acceptanceCatalog(cwd);
  const full = { dossiers: catalog.map(entry => entry.id), matrixMode: "full" };
  // Production and an absent/unknown target must build the complete current
  // catalog before merge. This is the promote gate.
  if (event === "pull_request" && baseRef !== "preview") {
    return { ...full, runMatrix: true, reason: "non-preview-pr-full", files: [], matched: [], classificationError: null };
  }
  // Ägarbeslut 2026-10-22 (docs/decisions/README.md): the matrix — one isolated
  // install + typecheck + production build per dossier — was the single
  // largest GitHub Actions cost, and it ran on every Preview PR head and every
  // Preview push. It now runs only where code heads for production (PRs to
  // master, i.e. promote) plus the weekly schedule and manual runs. Preview
  // PRs and pushes still classify the diff so the log names what the promote
  // run will cover. A Preview push never turns the matrix on. A Preview PR
  // does with the explicit `ci-tung` label (2026-12-08), or when it edits at
  // most `DOSSIER_EDIT_CAP` dossiers (2026-12-10, below).
  if ((event === "pull_request" && baseRef === "preview") || (event === "push" && ref === "refs/heads/preview")) {
    let files = [];
    let matched = [];
    let classificationError = null;
    try {
      files = changedFilesForEvent({ eventName: event, baseSha, headSha, cwd, gitCommand });
      matched = files.filter((path) => matchesAcceptanceContract(path));
    } catch (error) {
      classificationError = error instanceof Error ? error.message : String(error);
    }
    const wouldSelect = matched.length > 0
      ? selectAffectedDossiers(matched, catalog)
      : { dossiers: [], matrixMode: "none" };
    // Ägarbeslut 2026-12-08: `ci-tung` is the explicit opt-in for heavy work on
    // a Preview PR. It builds what the diff affects; an unprovable diff builds
    // the full catalog, and a diff outside the contract builds nothing.
    if (wantsHeavyCi({ eventName: event, labels })) {
      if (classificationError) {
        return { ...full, runMatrix: true, reason: `${HEAVY_CI_LABEL}-unproven-full`, files, matched, classificationError };
      }
      return wouldSelect.dossiers.length > 0
        ? { ...wouldSelect, runMatrix: true, reason: `${HEAVY_CI_LABEL}-affected`, files, matched, classificationError }
        : { dossiers: [], matrixMode: "none", runMatrix: false, reason: `${HEAVY_CI_LABEL}-no-acceptance-paths`, files, matched, classificationError };
    }
    // Ägarbeslut 2026-12-10: «om vi till exempel editerar en dossier så ska det
    // testas. Men i de flesta fall, och till preview-branchen när saker pushas
    // eller mergas, ska de inte testas.» Pushes never get here.
    const edited = event === "pull_request" && !classificationError
      ? selectEditedDossiers(files, catalog)
      : [];
    if (edited.length > 0 && edited.length <= DOSSIER_EDIT_CAP) {
      return {
        dossiers: edited,
        matrixMode: "affected",
        runMatrix: true,
        reason: "dossier-edit-affected",
        files,
        matched,
        // Shared materializer inputs in the same diff are not proven here.
        deferredDossiers: wouldSelect.dossiers.filter(id => !edited.includes(id)),
        classificationError,
      };
    }
    return {
      dossiers: [],
      matrixMode: "none",
      runMatrix: false,
      reason: "deferred-to-promote",
      files,
      matched,
      deferredDossiers: wouldSelect.dossiers,
      ...(edited.length > DOSSIER_EDIT_CAP ? { editedOverCap: edited.length } : {}),
      classificationError,
    };
  }
  return {
    ...full,
    runMatrix: true,
    reason: `trusted-${event || "unknown"}-full`,
    files: [],
    matched: [],
    classificationError: null,
  };
}

function writeOutput(path, key, value) {
  appendFileSync(path, `${key}=${String(value)}\n`, "utf8");
}

async function main() {
  const decision = decideAcceptanceScope({
    eventName: process.env.GITHUB_EVENT_NAME,
    ref: process.env.GITHUB_REF,
    baseRef: process.env.SAJTMASKIN_PR_BASE_REF,
    labels: process.env.SAJTMASKIN_PR_LABELS,
    baseSha:
      process.env.GITHUB_EVENT_NAME === "push"
        ? process.env.SAJTMASKIN_PUSH_BASE_SHA
        : process.env.SAJTMASKIN_PR_BASE_SHA,
    headSha:
      process.env.GITHUB_EVENT_NAME === "push"
        ? process.env.GITHUB_SHA
        : process.env.SAJTMASKIN_PR_HEAD_SHA,
  });

  if (decision.classificationError) {
    console.warn(
      decision.runMatrix
        ? "::warning title=Dossier acceptance fell back to full matrix::Changed-file classification failed; the matrix will run."
        : "::warning title=Dossier acceptance classification failed::The matrix is deferred to promote either way; only the informational diff summary is missing.",
    );
    console.warn(
      `[acceptance-scope] classification detail: ${decision.classificationError.replace(/[\r\n]+/gu, " ")}`,
    );
  }

  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    writeOutput(outputPath, "run_matrix", decision.runMatrix);
    writeOutput(outputPath, "reason", decision.reason);
    writeOutput(outputPath, "dossiers", JSON.stringify(decision.dossiers));
    writeOutput(outputPath, "matrix_mode", decision.matrixMode);
  }

  if (decision.editedOverCap) {
    console.log(
      `::notice title=Dossier edits left to promote::${decision.editedOverCap} edited dossiers exceed the cap of ${DOSSIER_EDIT_CAP}; promote builds them.`,
    );
  }
  console.log(
    `[acceptance-scope] matrix=${decision.runMatrix} reason=${decision.reason} ` +
      `files=${decision.files.length} matched=${decision.matched.length} selected=${decision.dossiers.length} mode=${decision.matrixMode}` +
      (decision.reason === "deferred-to-promote" || decision.reason === "dossier-edit-affected"
        ? ` deferred=${decision.deferredDossiers.length ? decision.deferredDossiers.join(",") : "none"}`
        : ""),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
