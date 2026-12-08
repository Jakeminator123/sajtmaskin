#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyReceipt,
  findReusableReceipt,
  formatReceipt,
  readTestedCommit,
  RECEIPT_TITLE,
} from "./ci-receipt.mjs";
import { collectImpact, loadWorkflowInputs, parseGitNameStatus } from "./path-impact.mjs";
import { verifiedPushBaseline } from "./push-baseline.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Ägarbeslut 2026-12-08 (docs/decisions/README.md): den tunga sviten är opt-in
// på preview. Diffen kan aldrig slå PÅ tung CI, bara stänga av delar av den
// (docs-genvägen, slask, preview-host). Ytorna nedan styr CI, dependencies,
// data-/control-plane eller fristående verifieringslanes; träffar rapporteras
// som notice så att författaren kan sätta etiketten `ci-tung`.
export const HIGH_RISK_GROUPS = Object.freeze([
  "agent",
  "controlPlane",
  "backoffice",
  "database",
  "dependencies",
  "ci",
  "previewHost",
  "observability",
  "e2e",
]);

// Docs-genvägen kör exakt dessa impact-kommandon i quality-contracts och hoppar
// över även standardkontrollerna (typecheck, lint, build, schema-drift). Allt
// annat kräver minst standardprofilen, även om den redigerbara path-policyn
// också råkar matcha filändelsen som dokumentation.
export const SAFE_DOCS_COMMANDS = Object.freeze([
  "workflow:contract",
  "test:discovery:check",
  "docs:check",
  "docs:links",
  "docs:test",
  "plans:history:check",
  "check:terms:contract",
]);

const SAFE_DOCS_COMMAND_SET = new Set(SAFE_DOCS_COMMANDS);
const SAFE_DOCS_EXTENSION = /\.(?:md|mdx)$/iu;

function nonEmpty(values) {
  return Array.isArray(values) && values.length > 0;
}

function isAllowlistedDocsPath(path) {
  return path === "README.md" || (path.startsWith("docs/") && SAFE_DOCS_EXTENSION.test(path));
}

function collectSafeDocsBlockers({ impact, files, docs, highRisk }) {
  const blockers = [];
  if (highRisk) blockers.push("high-risk");
  if (!files.every((path) => docs.has(path))) blockers.push("not-exclusively-docs-group");
  if (!files.every(isAllowlistedDocsPath)) blockers.push("outside-safe-docs-allowlist");

  const nonDocsGroups = Object.entries(impact?.groups ?? {})
    .filter(([group, paths]) => group !== "docs" && nonEmpty(paths))
    .map(([group]) => group);
  for (const group of nonDocsGroups) blockers.push(`non-docs-group:${group}`);

  if (nonEmpty(impact?.backofficePages)) blockers.push("backoffice-page");
  if (nonEmpty(impact?.authorities)) blockers.push("authority");
  if (nonEmpty(impact?.manualValidators)) blockers.push("manual-validator");

  const commands = new Set(impact?.commands ?? []);
  for (const command of commands) {
    if (!SAFE_DOCS_COMMAND_SET.has(command)) blockers.push(`extra-command:${command}`);
  }
  for (const command of SAFE_DOCS_COMMANDS) {
    if (!commands.has(command)) blockers.push(`missing-light-command:${command}`);
  }
  return [...new Set(blockers)];
}

/** Opt-in label: a preview PR with this label runs the heavy profile. */
export const HEAVY_CI_LABEL = "ci-tung";

// Slask är kladdyta. En diff som bara rör den kan inte motivera tung CI, men
// standardkontrollerna körs ändå (typecheck/lint/build ser hela trädet).
export const SCRATCH_PREFIX = "slask/";

export function isScratchPath(path) {
  return String(path ?? "").startsWith(SCRATCH_PREFIX);
}

/** @param {unknown} labels */
export function parseCiLabels(labels) {
  if (typeof labels === "string") {
    const trimmed = labels.trim();
    if (!trimmed) return [];
    try {
      return parseCiLabels(JSON.parse(trimmed));
    } catch {
      return [];
    }
  }
  if (!Array.isArray(labels)) return [];
  return [...new Set(labels.map((entry) => {
    if (typeof entry === "string") return entry.trim();
    if (entry && typeof entry === "object" && typeof entry.name === "string") return entry.name.trim();
    return "";
  }).filter(Boolean))];
}

/** Preview PRs only: the opt-in label is the one way to request heavy CI. */
export function wantsHeavyCi({ eventName, labels }) {
  return String(eventName ?? "").trim() === "pull_request" &&
    parseCiLabels(labels).includes(HEAVY_CI_LABEL);
}

function isScopedEvent({ eventName, ref, baseRef }) {
  const event = String(eventName ?? "").trim();
  return (event === "pull_request" && baseRef !== "master") ||
    (event === "push" && ref === "refs/heads/preview");
}

/**
 * Decide which CI profile is safe for one already-classified diff.
 *
 * Three profiles. `docs` (safe Markdown only) runs contracts and receipts.
 * `standard` (run_heavy=false) adds quality-core (typecheck, lint, Postgres
 * contracts, stability, preflight), production build and schema drift. `heavy`
 * adds the four test shards, project persistence, Backoffice tests and
 * dead-code. Heavy runs on: push to master, workflow_dispatch, the weekly
 * schedule, every PR targeting master (promote), and a preview PR carrying the
 * `ci-tung` label (`labeled` restarts the run). Preview pushes and every other
 * preview PR run standard. A docs-only or slask-only diff never runs heavy,
 * even with the label. The diff never turns heavy on; high-risk surfaces are
 * reported for the author to decide.
 *
 * @param {{
 *   eventName?: string,
 *   ref?: string,
 *   baseRef?: string,
 *   impact?: object,
 *   labels?: unknown,
 * }} input
 */
export function decideCiScope({
  eventName,
  ref = "",
  baseRef = "",
  impact,
  labels = [],
}) {
  const event = String(eventName ?? "").trim();
  const scopedEvent = isScopedEvent({ eventName: event, ref, baseRef });
  const files = impact?.files ?? [];
  const docs = new Set(impact?.groups?.docs ?? []);
  const highRiskReasons = [];

  if (files.length === 0) highRiskReasons.push("empty-diff");
  if (nonEmpty(impact?.protectedFiles)) highRiskReasons.push("protected");
  if (nonEmpty(impact?.unclassifiedFiles)) highRiskReasons.push("unclassified");
  if ((impact?.authorities ?? []).some((entry) => entry.ciStatus === "hard")) {
    highRiskReasons.push("hard-authority");
  }
  for (const group of HIGH_RISK_GROUPS) {
    if (nonEmpty(impact?.groups?.[group])) highRiskReasons.push(group);
  }

  const highRisk = highRiskReasons.length > 0;
  const scratchOnly = scopedEvent && files.length > 0 && files.every(isScratchPath);
  const runPreviewHost =
    !scopedEvent ||
    (!scratchOnly && (
      files.length === 0 ||
      nonEmpty(impact?.unclassifiedFiles) ||
      nonEmpty(impact?.groups?.previewHost) ||
      nonEmpty(impact?.groups?.ci) ||
      nonEmpty(impact?.groups?.dependencies)
    ));
  const safeDocsBlockers = collectSafeDocsBlockers({ impact, files, docs, highRisk });
  const safeDocsOnly = scopedEvent && files.length > 0 && safeDocsBlockers.length === 0;

  let runHeavy = true;
  let reason = `trusted-${event || "unknown"}-full`;
  if (scopedEvent) {
    runHeavy = false;
    if (safeDocsOnly) {
      reason = "safe-docs-only";
    } else if (scratchOnly) {
      reason = "slask-only";
    } else if (wantsHeavyCi({ eventName: event, labels })) {
      runHeavy = true;
      reason = "ci-tung-label";
    } else {
      reason = event === "push" ? "preview-push-standard" : "pr-standard";
    }
  }

  return {
    runHeavy,
    safeDocsOnly,
    highRisk,
    runPreviewHost,
    reason,
    files,
    highRiskReasons,
    safeDocsBlockers,
  };
}

// PRs compare against the merge base; pushes compare the exact previous tip.
// A new/recreated branch or non-fast-forward push is not a provable shortcut.
export function changedFilesForEvent({
  eventName,
  baseSha,
  headSha,
  cwd = REPO_ROOT,
  gitCommand = spawnSync,
}) {
  const validSha = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu;
  if (![baseSha, headSha].every((sha) => validSha.test(String(sha ?? "")) && !/^0+$/u.test(sha))) {
    throw new Error("changed-file scope requires valid nonzero base and head SHAs");
  }
  if (eventName !== "pull_request" && eventName !== "push") {
    throw new Error("changed-file scope only supports PR and push events");
  }
  const options = { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, shell: false };
  if (eventName === "push") {
    const ancestor = gitCommand("git", ["merge-base", "--is-ancestor", baseSha, headSha], options);
    if (ancestor.error) throw ancestor.error;
    if (ancestor.status !== 0) throw new Error("push base is missing or not an ancestor of head");
  }

  const result = gitCommand(
    "git",
    [
      "diff",
      "--name-status",
      "-z",
      "--diff-filter=ACDMRTUXB",
      `${baseSha}${eventName === "push" ? ".." : "..."}${headSha}`,
    ],
    options,
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || "git diff failed").trim());
  }
  return parseGitNameStatus(result.stdout);
}

/**
 * A scoped event whose diff cannot be proven keeps its policy profile but
 * loses every diff shortcut: no docs lane, no slask exemption, preview-host on.
 * Only the label can make it heavy, exactly as with a proven diff.
 */
function unprovenScopedDecision({ event, labels, reason, classificationError = null }) {
  const runHeavy = wantsHeavyCi({ eventName: event, labels });
  return {
    runHeavy,
    safeDocsOnly: false,
    highRisk: true,
    runPreviewHost: true,
    reason: runHeavy ? `ci-tung-label:${reason}` : reason,
    files: [],
    highRiskReasons: [reason],
    safeDocsBlockers: [reason],
    classificationError,
  };
}

/**
 * Resolve a workflow event into a CI decision. Classification errors never
 * become a shortcut: they keep the event's policy profile (heavy for trusted
 * events and labeled PRs, standard otherwise) and disable every diff-based
 * reduction. A syntax/startup error in this file still makes the workflow jobs
 * use their own `scope.result/output` fallback to heavy.
 *
 * @param {{
 *   eventName?: string,
 *   ref?: string,
 *   baseRef?: string,
 *   labels?: unknown,
 *   baselineVerified?: boolean,
 *   baseSha?: string,
 *   headSha?: string,
 *   cwd?: string,
 *   gitCommand?: Function,
 *   inputs?: object,
 * }} input
 */
export function resolveCiScope({
  eventName,
  ref = "",
  baseRef = "",
  labels = [],
  baselineVerified = false,
  baseSha,
  headSha,
  cwd = REPO_ROOT,
  gitCommand = spawnSync,
  inputs,
}) {
  const event = String(eventName ?? "").trim();
  if (!isScopedEvent({ eventName: event, ref, baseRef })) {
    return {
      runHeavy: true,
      safeDocsOnly: false,
      highRisk: true,
      runPreviewHost: true,
      reason: `trusted-${event || "unknown"}-full`,
      files: [],
      highRiskReasons: ["trusted-event"],
      safeDocsBlockers: ["trusted-event"],
      classificationError: null,
    };
  }
  // A preview push diff is trustworthy only after the previous exact tip passed.
  if (event === "push" && !baselineVerified) {
    return unprovenScopedDecision({ event, labels, reason: "unverified-push-baseline" });
  }

  try {
    const changedFiles = changedFilesForEvent({
      eventName: event,
      baseSha,
      headSha,
      cwd,
      gitCommand,
    });
    const impact = collectImpact({
      ...(inputs ?? loadWorkflowInputs(cwd)),
      changedFiles,
    });
    return {
      ...decideCiScope({
        eventName: event,
        ref,
        baseRef,
        impact,
        labels,
      }),
      classificationError: null,
    };
  } catch (error) {
    return unprovenScopedDecision({
      event,
      labels,
      reason: "classification-error",
      classificationError: error instanceof Error ? error.message : String(error),
    });
  }
}

// Händelser utan ny head. `labeled` ingår: en annan etikett på en PR som redan
// bär `ci-tung` startar om körningen, och samma gröna tunga träd ska då inte
// köras igen.
const RECEIPT_ACTIONS = new Set(["ready_for_review", "reopened", "labeled"]);

/**
 * Återanvänd ett grönt fullt kvitto i stället för att köra samma träd igen:
 * ready_for_review/reopened/labeled mot preview med samma head, bas och testade
 * träd. Master, standardbeslut och allt som inte kan bevisas behåller beslutet.
 *
 * @param {{
 *   decision: any,
 *   eventName: string,
 *   eventAction?: string,
 *   baseRef?: string,
 *   tested?: { tree: string, base?: string | null, head?: string | null } | null,
 *   prHeadSha?: string,
 *   api?: Record<string, unknown>,
 * }} input
 */
export async function resolveReceiptReuse({
  decision,
  eventName,
  eventAction = "",
  baseRef = "",
  tested = null,
  prHeadSha = "",
  api = {},
}) {
  const keep = (detail) => ({ decision, detail });
  if (!decision?.runHeavy || decision.classificationError || !tested?.tree) return keep("not-eligible");
  if (eventName !== "pull_request" || baseRef === "master" ||
      !RECEIPT_ACTIONS.has(String(eventAction)) || !tested.head || tested.head !== prHeadSha) {
    return keep("not-eligible");
  }
  const { reuse, detail } = await findReusableReceipt({
    ...api,
    headSha: tested.head,
    base: tested.base,
    tree: tested.tree,
  });
  return reuse ? { decision: applyReceipt(decision, reuse), detail } : keep(detail);
}

/** Kvittoprofil för den här körningen; bara `heavy` kan återanvändas senare. */
export function receiptProfile(decision) {
  if (decision.receiptReused) return "reused";
  return decision.runHeavy ? "heavy" : "light";
}

function writeOutput(path, key, value) {
  appendFileSync(path, `${key}=${String(value)}\n`, "utf8");
}

async function main() {
  const eventName = process.env.GITHUB_EVENT_NAME;
  const ref = process.env.GITHUB_REF;
  const baselineVerified = eventName === "push" &&
    ref === "refs/heads/preview" &&
    await verifiedPushBaseline({ workflow: "ci.yml" });
  const classified = resolveCiScope({
    baselineVerified,
    eventName,
    labels: process.env.SAJTMASKIN_PR_LABELS,
    ref: process.env.GITHUB_REF,
    baseRef: process.env.GITHUB_BASE_REF,
    baseSha:
      process.env.GITHUB_EVENT_NAME === "push"
        ? process.env.SAJTMASKIN_PUSH_BASE_SHA
        : process.env.SAJTMASKIN_PR_BASE_SHA,
    headSha:
      process.env.GITHUB_EVENT_NAME === "push"
        ? process.env.GITHUB_SHA
        : process.env.SAJTMASKIN_PR_HEAD_SHA,
  });

  const isPullRequest = eventName === "pull_request";
  const tested = isPullRequest
    ? readTestedCommit({ sha: process.env.GITHUB_SHA, merge: true, cwd: REPO_ROOT })
    : null;
  const { decision, detail } = await resolveReceiptReuse({
    decision: classified,
    eventName,
    eventAction: process.env.SAJTMASKIN_PR_ACTION,
    baseRef: process.env.GITHUB_BASE_REF,
    tested,
    prHeadSha: process.env.SAJTMASKIN_PR_HEAD_SHA,
  });
  if (detail !== "not-eligible") console.log(`[ci-receipt] ${detail.replace(/[\r\n]+/gu, " ")}`);

  // Kvittot skrivs bara när merge-committens head är exakt PR:ens head.
  if (isPullRequest && tested?.head && tested.head === process.env.SAJTMASKIN_PR_HEAD_SHA) {
    const receipt = formatReceipt({
      head: tested.head,
      base: tested.base,
      tree: tested.tree,
      profile: receiptProfile(decision),
      previewHost: decision.runPreviewHost,
    });
    console.log(`::notice title=${RECEIPT_TITLE}::${receipt}`);
  }

  // Information, inte en grind: högrisk slår aldrig på tung CI av sig själv.
  if (isPullRequest && !decision.runHeavy && decision.highRisk && !decision.classificationError &&
      decision.reason !== "slask-only" && !decision.receiptReused) {
    const surfaces = decision.highRiskReasons.join(",").replace(/[\r\n]+/gu, " ");
    console.log(
      `::notice title=Tung CI är opt-in::Diffen rör ${surfaces}. Standardprofilen körs; ` +
        `sätt etiketten ${HEAVY_CI_LABEL} för hela testsviten före merge.`,
    );
  }

  if (decision.classificationError) {
    console.warn(
      "::warning title=CI scope could not prove the diff::Changed-file classification failed; " +
        "no docs, slask or preview-host shortcut is used.",
    );
    console.warn(
      `[ci-scope] classification detail: ${decision.classificationError.replace(/[\r\n]+/gu, " ")}`,
    );
  }

  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    writeOutput(outputPath, "run_heavy", decision.runHeavy);
    writeOutput(outputPath, "safe_docs_only", decision.safeDocsOnly);
    writeOutput(outputPath, "run_preview_host", decision.runPreviewHost);
    writeOutput(outputPath, "high_risk", decision.highRisk);
    writeOutput(outputPath, "reason", decision.reason);
  }

  console.log(
    `[ci-scope] heavy=${decision.runHeavy} docs-only=${decision.safeDocsOnly} ` +
      `high-risk=${decision.highRisk} reason=${decision.reason} files=${decision.files.length}`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
