#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyReceipt,
  findMergedPreviewPullRequest,
  findReusableReceipt,
  formatReceipt,
  readTestedCommit,
  RECEIPT_TITLE,
} from "./ci-receipt.mjs";
import { collectImpact, loadWorkflowInputs, parseGitNameStatus } from "./path-impact.mjs";
import { verifiedPushBaseline } from "./push-baseline.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Vanlig klassificerad runtime får vänta på full CI tills en draft märks ready;
// control-plane-registret är inte en komplett owner-map, så saknad registerowner
// är information och inte i sig högrisk. Dessa ytor är däremot för riskfyllda
// för lätta kvitton på en klar PR (varje ny head kör full CI): de styr CI,
// dependencies, data-/control-plane eller fristående verifieringslanes.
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

// Den lätta profilen kör exakt dessa impact-kommandon i quality-contracts.
// Allt annat kräver full CI, även om den redigerbara path-policyn också råkar
// matcha filändelsen som dokumentation.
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

function booleanValue(value) {
  return value === true || String(value).trim().toLowerCase() === "true";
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
export const FULL_CI_LABEL = "run-full-ci";
export const DEPENDABOT_LOGIN = "dependabot[bot]";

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

// En klar (icke-draft) PR är mergebar direkt. När en av dessa händelser ger den
// en ny head med högriskdiff får lätta kvitton inte ersätta full CI.
const READY_HEAD_ACTIONS = new Set(["opened", "synchronize", "reopened"]);

function wantsExplicitPrFull({ eventAction, labels, prUser, isDraft }) {
  if (eventAction === "ready_for_review") return true;
  if (parseCiLabels(labels).includes(FULL_CI_LABEL)) return true;
  return String(prUser ?? "").trim() === DEPENDABOT_LOGIN && !isDraft;
}

/**
 * Decide which CI profile is safe for one already-classified diff.
 *
 * Preview PRs default to the light profile (contracts + required-check receipts):
 * drafts at any risk, and non-draft heads without a high-risk reason. Heavy CI —
 * full tests, e2e, production build — runs on: push to master; push to preview
 * (staging gate, one run per merge); workflow_dispatch; PRs targeting master;
 * the `ready_for_review` event; the `run-full-ci` label; non-draft Dependabot
 * PRs; and `opened`/`synchronize`/`reopened` on a non-draft PR whose diff has a
 * high-risk reason (`non-draft-high-risk:*`). Safe docs stay light. An
 * unprovable empty diff stays fail-closed. Master stays full.
 *
 * @param {{
 *   eventName?: string,
 *   eventAction?: string,
 *   isDraft?: boolean,
 *   ref?: string,
 *   baseRef?: string,
 *   impact?: object,
 *   labels?: unknown,
 *   prUser?: string,
 * }} input
 */
export function decideCiScope({
  eventName,
  eventAction = "",
  isDraft = false,
  ref = "",
  baseRef = "",
  impact,
  labels = [],
  prUser = "",
}) {
  const event = String(eventName ?? "").trim();
  const action = String(eventAction ?? "").trim();
  const scopedEvent =
    (event === "pull_request" && baseRef !== "master") ||
    (event === "push" && ref === "refs/heads/preview");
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
  const runPreviewHost =
    !scopedEvent ||
    files.length === 0 ||
    nonEmpty(impact?.unclassifiedFiles) ||
    nonEmpty(impact?.groups?.previewHost) ||
    nonEmpty(impact?.groups?.ci) ||
    nonEmpty(impact?.groups?.dependencies);
  const safeDocsBlockers = collectSafeDocsBlockers({ impact, files, docs, highRisk });
  const safeDocsOnly = scopedEvent && files.length > 0 && safeDocsBlockers.length === 0;

  const effectiveDraft =
    action === "ready_for_review"
      ? false
      : action === "converted_to_draft"
        ? true
        : booleanValue(isDraft);
  const explicitPrFull = event === "pull_request" && wantsExplicitPrFull({
    eventAction: action,
    labels,
    prUser,
    isDraft: effectiveDraft,
  });
  const readyHighRiskHead =
    event === "pull_request" && highRisk && !effectiveDraft && READY_HEAD_ACTIONS.has(action);

  let runHeavy = true;
  let reason = `trusted-${event || "unknown"}-full`;
  if (scopedEvent) {
    if (safeDocsOnly) {
      runHeavy = false;
      reason = "safe-docs-only";
    } else if (event === "push") {
      reason = highRisk ? `high-risk:${highRiskReasons.join(",")}` : "preview-runtime";
    } else if (files.length === 0) {
      reason = `high-risk:${highRiskReasons.join(",")}`;
    } else if (explicitPrFull) {
      reason = highRisk ? `high-risk:${highRiskReasons.join(",")}` : "ready-runtime";
    } else if (readyHighRiskHead) {
      reason = `non-draft-high-risk:${highRiskReasons.join(",")}`;
    } else {
      runHeavy = false;
      reason = effectiveDraft ? "draft-low-risk" : "pr-light";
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
 * Resolve a workflow event into a CI decision. Classification errors never
 * become a shortcut: they return the heavy profile and keep required checks
 * alive. A syntax/startup error in this file still makes the workflow jobs use
 * their own `scope.result/output` fallback to heavy.
 *
 * @param {{
 *   eventName?: string,
 *   eventAction?: string,
 *   isDraft?: boolean,
 *   ref?: string,
 *   baseRef?: string,
 *   labels?: unknown,
 *   prUser?: string,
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
  eventAction = "",
  isDraft = false,
  ref = "",
  baseRef = "",
  labels = [],
  prUser = "",
  baselineVerified = false,
  baseSha,
  headSha,
  cwd = REPO_ROOT,
  gitCommand = spawnSync,
  inputs,
}) {
  const event = String(eventName ?? "").trim();
  if (
    (event !== "pull_request" && !(event === "push" && ref === "refs/heads/preview" && baselineVerified)) ||
    (event === "pull_request" && baseRef === "master")
  ) {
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
        eventAction,
        isDraft,
        ref,
        baseRef,
        impact,
        labels,
        prUser,
      }),
      classificationError: null,
    };
  } catch (error) {
    return {
      runHeavy: true,
      safeDocsOnly: false,
      highRisk: true,
      runPreviewHost: true,
      reason: "classification-error",
      files: [],
      highRiskReasons: ["classification-error"],
      safeDocsBlockers: ["classification-error"],
      classificationError: error instanceof Error ? error.message : String(error),
    };
  }
}

const RECEIPT_ACTIONS = new Set(["ready_for_review", "reopened"]);

/**
 * Återanvänd ett grönt fullt kvitto i stället för att köra samma träd igen:
 * - ready_for_review/reopened mot preview: samma head, bas och testade träd.
 * - push till preview: tipets träd är identiskt med det träd som en grön full
 *   PR-körning testade för den PR vars merge skapade tipet.
 * Master, lätta beslut och allt som inte kan bevisas behåller beslutet.
 *
 * @param {{
 *   decision: any,
 *   eventName: string,
 *   eventAction?: string,
 *   ref?: string,
 *   baseRef?: string,
 *   tested?: { tree: string, base?: string | null, head?: string | null } | null,
 *   prHeadSha?: string,
 *   pushSha?: string,
 *   api?: Record<string, unknown>,
 * }} input
 */
export async function resolveReceiptReuse({
  decision,
  eventName,
  eventAction = "",
  ref = "",
  baseRef = "",
  tested = null,
  prHeadSha = "",
  pushSha = "",
  api = {},
}) {
  const keep = (detail) => ({ decision, detail });
  if (!decision?.runHeavy || decision.classificationError || !tested?.tree) return keep("not-eligible");

  if (eventName === "pull_request") {
    if (baseRef === "master" || !RECEIPT_ACTIONS.has(String(eventAction)) ||
        !tested.head || tested.head !== prHeadSha) {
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

  if (eventName === "push" && ref === "refs/heads/preview") {
    const pr = await findMergedPreviewPullRequest({ ...api, sha: pushSha });
    if (!pr) return keep("no-merged-preview-pr");
    const { reuse, detail } = await findReusableReceipt({ ...api, headSha: pr.headSha, tree: tested.tree });
    return reuse
      ? { decision: applyReceipt(decision, reuse), detail: `${detail}:pr-${pr.number}` }
      : keep(`${detail}:pr-${pr.number}`);
  }
  return keep("not-eligible");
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
    eventAction: process.env.SAJTMASKIN_PR_ACTION,
    isDraft: process.env.SAJTMASKIN_PR_DRAFT,
    labels: process.env.SAJTMASKIN_PR_LABELS,
    prUser: process.env.SAJTMASKIN_PR_USER,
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
  const tested = isPullRequest || (eventName === "push" && ref === "refs/heads/preview")
    ? readTestedCommit({ sha: process.env.GITHUB_SHA, merge: isPullRequest, cwd: REPO_ROOT })
    : null;
  const { decision, detail } = await resolveReceiptReuse({
    decision: classified,
    eventName,
    eventAction: process.env.SAJTMASKIN_PR_ACTION,
    ref,
    baseRef: process.env.GITHUB_BASE_REF,
    tested,
    prHeadSha: process.env.SAJTMASKIN_PR_HEAD_SHA,
    pushSha: process.env.GITHUB_SHA,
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

  if (decision.classificationError) {
    console.warn(
      "::warning title=CI scope fell back to full::Changed-file classification failed; full CI will run.",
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
