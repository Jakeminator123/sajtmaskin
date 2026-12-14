#!/usr/bin/env node
import Ajv2020 from "ajv/dist/2020.js";
import yaml from "js-yaml";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  dirname as posixDirname,
  join as posixJoin,
  normalize as posixNormalize,
} from "node:path/posix";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { PROVIDER_LIVE_SECRETS } from "../dossiers/provider-live.mjs";
import { SAFE_DOCS_COMMANDS } from "./ci-scope.mjs";
import { PATH_GROUP_FLOORS } from "./path-impact.mjs";
import {
  REQUIRED_CHECK_OWNERS,
  MASTER_ONLY_REQUIRED_CHECK_OWNERS,
  REQUIRED_CHECK_WORKFLOW,
  requiredCheckOwnerSpec,
} from "./required-check-owners.mjs";

export { requiredCheckOwnerSpec };

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** @param {{ name: string, source: string }[]} workflows */
export function evaluateRetiredApiReviewWorkflows(workflows) {
  return workflows
    .filter(
      ({ name, source }) =>
        name === "pr-ai-review.yml" || /scripts\/pr-review\/(?:run|receipt)\.mjs/u.test(source),
    )
    .map(
      ({ name }) =>
        `${name}: automatic API PR review is retired; do not duplicate local/external review`,
    );
}

/** Structural wiring only; real Git fixtures test the receipt and ref decisions. */
export function evaluateHotfixDeliveryContract(hookSource, packageScripts) {
  const errors = [];
  if (packageScripts?.["hotfix:prepare"] !== "node scripts/workflow/hotfix-push.mjs --prepare" ||
      packageScripts?.["hotfix:push"] !== "node scripts/workflow/hotfix-push.mjs")
    errors.push("hotfix delivery must use the explicit prepare/push receipt wrapper");
  const inspect = hookSource.indexOf('node scripts/workflow/hotfix-push.mjs --hook "$PUSH_REMOTE" "$PUSH_URL" "$hotfix_updates"');
  const count = hookSource.indexOf('if [ "$push_update_count" -ne 1 ]');
  const clean = hookSource.indexOf("git status --porcelain --untracked-files=normal");
  const ciSkip = hookSource.indexOf("GITHUB_ACTIONS");
  const ownerSkip = hookSource.indexOf('SAJTMASKIN_SKIP_VERIFY_HOOKS" = "1"');
  if (inspect < 0 || count < 0 || clean < 0 || ciSkip < 0 || ownerSkip < 0 || count > inspect || clean > inspect ||
      inspect > ciSkip || inspect > ownerSkip || !hookSource.includes("SAJTMASKIN_HOTFIX_RECEIPT+x") ||
      !hookSource.includes("while read -r local_ref local_sha remote_ref remote_sha extra_field; do") ||
      !hookSource.includes("npm run verify:pr -- --plan"))
    errors.push("hotfix receipt must inspect all refs after clean HEAD and before CI/skip; ordinary preview planning must remain");
  return errors;
}

// Avsiktlig konstitutionell duplicering. Den redigerbara policyn får lägga till
// skydd, men får inte kunna sänka sin egen verifiering och sedan godkänna sig
// själv. Att ändra golvet kräver därför en synlig kod- och teständring under
// scripts/workflow/.
export const POLICY_FLOORS = Object.freeze({
  // 2026-12-12: 103 ID pensionerades när bugglistan bantades till visade fel
  // (102 rader ur den gamla listan och SM-172). Samma dag SM-171, SM-173 och
  // SM-174, rättade av #2202, SM-156 (projekttaket före briefen), SM-144
  // (byggvalen över inloggning), SM-177 (slutligt stoppad version kostar 0) och
  // SM-180 (en autofix som vårt fel bröt debiteras inte). 2026-12-13 SM-200
  // (internt tak per version för reparationer som fälls till kostnad 0),
  // SM-184 (fasen openclaw och shadow bär egenkostnadens märkning själv),
  // SM-170 (misslyckade anrop med tokens är vår kostnad), SM-175 (en modell
  // utan pris larmar och stoppar avstämningens upprepning) och SM-209 (taket
  // för order utan version, F07 steg 5). Samma dag SM-182 och SM-183 (#2238),
  // SM-185, SM-186 och SM-189 (#2239), SM-187 och SM-188 (#2240). 2026-12-14
  // SM-201 och SM-215 (serverns kvitto för systemstartad autofix) och SM-214
  // (tak på tio för slut utan version som kunden kan upprepa), sedan SM-198
  // och SM-199 (reparationsvägarna, #2246), sedan SM-224 (vårt installfel ger
  // `our_fault` i kedjan och /quality-gate, betalresterna), sedan SM-149
  // (flikens projektnamn) och SM-166 (inloggningar efter lösenordsbyte) i
  // genomgången av svärmrapporten, sedan SM-228 (en publicering i taget per
  // version, betalfelen), sedan SM-196 (en avbruten reparation på plats
  // stänger inte versionens beställning), SM-208 och SM-211 (vår egen kostnad
  // utan pris i avstämningen och larmet) och SM-221 (Postgres-fall för
  // ruttens öppna reparation) i betaljournalen, sedan SM-216–SM-219, SM-225
  // och SM-230 i blockerarnas restomgång, sedan SM-202, SM-204 och SM-226
  // (betalreparationen; SM-195 rättades där bara delvis),
  // sedan SM-232 (snabbändringens källkvitto), sedan SM-212 (inte
  // tillämplig), SM-223 (skyddet mot omtag på vår bekostnad) och SM-231
  // (kundens avbrutna reparation debiteras) i PR E, sedan SM-194 (godtagen
  // som den är) och SM-195 (409 för ett tomt reparationsanrop) på
  // ägarbeslutet samma dag.
  retiredBugIdsSha256: "b36cf65ce7b39a15499fb652c04cc995f21e60f534a0d33e80025a3062d82cad",
  // Canonical required PR-head checks and the workflow that may publish them.
  // GitHubs live ruleset is mergeägare; denna karta hindrar namnspoofing.
  requiredCheckOwners: REQUIRED_CHECK_OWNERS,
  requiredChecks: Object.freeze([...Object.keys(REQUIRED_CHECK_OWNERS)]),
  dependabotAutoMerge: Object.freeze({
    allowedFiles: Object.freeze(["package-lock.json", "package.json"]),
    allowedPackages: Object.freeze([
      "@radix-ui/*",
      "ajv",
      "date-fns",
      "dotenv",
      "nanoid",
      "prettier",
      "swr",
      "tailwind-merge",
      "zustand",
    ]),
  }),
  ownerReviewPathPrefixes: [
    ".cursor/rules/pr-merge.mdc",
    ".github/workflows/",
    "scripts/ci/",
    "scripts/workflow/check-contract.mjs",
    "scripts/workflow/required-check-owners.mjs",
    "scripts/workflow/ci-scope.mjs",
    "scripts/workflow/ci-receipt.mjs",
    "scripts/workflow/path-impact.mjs",
    "scripts/workflow/hotfix-push.mjs",
    "scripts/dev/install-git-hooks.mjs",
    "config/agent-workflow.json",
    "config/control-plane/policy-registry.json",
    "config/control-plane/schema-registry.json",
    "config/backoffice/domain-map.json",
  ],
  review: {
    requiredCheckWorkflow: REQUIRED_CHECK_WORKFLOW,
    qualifyingCheckPatterns: ["trusted-pr-ai-review"],
    securityVetoCheckPatterns: ["gitguardian"],
    deploymentCheckNames: ["Vercel"],
  },
  verificationProfiles: {
    always: ["workflow:contract", "test:discovery:check"],
    docs: ["docs:check", "docs:links", "docs:test"],
    controlPlane: ["control-plane:check"],
    agent: ["check:agent-context"],
    runtime: ["typecheck", "test:ci", "lint"],
    backoffice: ["backoffice:test"],
    database: ["db:schema-drift", "db:blob-sync-unit"],
    dependencies: ["baseline-deps:verify", "baseline-deps:tree"],
    ci: ["typecheck", "test:ci"],
    previewHost: ["preview-host:verify"],
    bugBacklog: ["check:bug-backlog", "canvas:check"],
    observability: ["observability:test"],
    e2e: ["test:e2e:contract"],
    full: ["lint", "knip:files"],
  },
  pathGroups: PATH_GROUP_FLOORS,
  protectedPaths: [
    ".github/**",
    "package.json",
    "package-lock.json",
    ".node-version",
    "AGENTS.md",
    ".agents/skills/**",
    ".codex/**",
    ".cursor/rules/**",
    ".cursor/hooks/**",
    ".cursor/hooks.json",
    ".cursor/**",
    "config/agent-workflow.json",
    "docs/schemas/**",
    "docs/decisions/**",
    "src/app/api/**",
    "src/lib/api/**",
    "src/lib/auth/**",
    "src/lib/db/**",
    "src/lib/gen/**",
    "src/lib/models/**",
    "src/lib/providers/**",
    "src/lib/integrations/**",
    "scripts/db/**",
    "drizzle/**",
    "config/env-policy.json",
    "**/migrations/**",
  ],
  branchPrefixExemptActors: ["dependabot[bot]"],
  immutableRemoteBranchPatterns: ["*BRA*", "rescue/*"],
  protectedBranchPatterns: [
    "master",
    "main",
    "preview",
    "*BRA*",
    "rescue/*",
    "dependabot/*",
    "archive/*",
  ],
});

function read(root, path) {
  return readFileSync(resolve(root, path), "utf8");
}

function json(root, path) {
  return JSON.parse(read(root, path));
}

const TRUSTED_CONTROLLER_ENTRIES = Object.freeze([
  "scripts/ci/dependabot-automerge.mjs",
]);

function normalizeRepoRelative(value) {
  return posixNormalize(String(value ?? "").replaceAll("\\", "/")).replace(/^\.\//u, "");
}

function stripJsComments(source) {
  return String(source ?? "")
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|[^:\\])\/\/.*$/gmu, "$1");
}

/** Static ESM specifiers only — no package resolution. */
export function collectEsmSpecifiers(source) {
  const text = stripJsComments(source);
  const specifiers = [];
  const seen = new Set();
  const remember = (spec) => {
    if (!spec || seen.has(spec)) return;
    seen.add(spec);
    specifiers.push(spec);
  };
  const fromRe =
    /(?:^|[\n;])\s*(?:import|export)(?:\s+type)?\s+(?:[\w*{}\s,\n]|\sas\s)+from\s+["']([^"']+)["']/gu;
  const sideEffectRe = /(?:^|[\n;])\s*import\s+["']([^"']+)["']/gu;
  const dynamicRe = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/gu;
  let match;
  while ((match = fromRe.exec(text))) remember(match[1]);
  while ((match = sideEffectRe.exec(text))) remember(match[1]);
  while ((match = dynamicRe.exec(text))) remember(match[1]);
  return specifiers;
}

/**
 * Fail-closed: every import reachable from a CI trust-root entry must be
 * `node:*` or a relative file. Bare package specifiers (ajv, js-yaml, …)
 * break the trusted Dependabot controller, which runs without `npm install`.
 *
 * @param {Record<string, string | null | undefined>} fileSources
 * @param {readonly string[]} entryRelPaths
 */
export function evaluateDependencyFreeImportGraph(fileSources, entryRelPaths) {
  const errors = [];
  const visited = new Set();
  const queue = entryRelPaths.map((path) => normalizeRepoRelative(path));
  while (queue.length > 0) {
    const rel = queue.shift();
    if (!rel || visited.has(rel)) continue;
    visited.add(rel);
    const source = fileSources?.[rel];
    if (typeof source !== "string") {
      errors.push(`trusted controller import graph missing file: ${rel}`);
      continue;
    }
    for (const spec of collectEsmSpecifiers(source)) {
      if (spec.startsWith("node:")) continue;
      if (spec.startsWith("./") || spec.startsWith("../")) {
        queue.push(normalizeRepoRelative(posixJoin(posixDirname(rel), spec)));
        continue;
      }
      errors.push(`${rel} imports non-node package '${spec}'`);
    }
  }
  return errors;
}

export function loadTrustedControllerImportGraph(root = REPO_ROOT) {
  const fileSources = /** @type {Record<string, string | null>} */ ({});
  const queue = [...TRUSTED_CONTROLLER_ENTRIES];
  const seen = new Set();
  while (queue.length > 0) {
    const rel = normalizeRepoRelative(queue.shift());
    if (!rel || seen.has(rel)) continue;
    seen.add(rel);
    const abs = resolve(root, rel);
    if (!existsSync(abs)) {
      fileSources[rel] = null;
      continue;
    }
    const source = readFileSync(abs, "utf8");
    fileSources[rel] = source;
    for (const spec of collectEsmSpecifiers(source)) {
      if (spec.startsWith("./") || spec.startsWith("../")) {
        queue.push(posixJoin(posixDirname(rel), spec));
      }
    }
  }
  return fileSources;
}

export function evaluateTrustedControllerImportGraph(root = REPO_ROOT) {
  return evaluateDependencyFreeImportGraph(
    loadTrustedControllerImportGraph(root),
    TRUSTED_CONTROLLER_ENTRIES,
  );
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function workflowJob(source, name) {
  const marker = new RegExp(`^  ${escapeRegExp(name)}:\\s*$`, "m");
  const start = source.search(marker);
  if (start < 0) return null;
  const remainder = source.slice(start);
  const firstLineEnd = remainder.indexOf("\n");
  if (firstLineEnd < 0) return remainder;
  const nextJobOffset = remainder.slice(firstLineEnd + 1).search(/^  [a-zA-Z0-9_-]+:\s*$/m);
  const end = nextJobOffset < 0 ? remainder.length : firstLineEnd + 1 + nextJobOffset;
  return remainder.slice(0, end);
}

function workflowEvents(document) {
  const trigger = document?.on;
  if (typeof trigger === "string") return new Set([trigger]);
  if (Array.isArray(trigger)) return new Set(trigger.map(String));
  if (trigger && typeof trigger === "object") return new Set(Object.keys(trigger));
  return new Set();
}

function grantsWrite(permission, capabilities = null) {
  if (typeof permission === "string") return permission.toLowerCase() === "write-all";
  if (!permission || typeof permission !== "object") return false;
  return Object.entries(permission).some(
    ([capability, value]) =>
      (!capabilities || capabilities.includes(capability)) &&
      typeof value === "string" && value.toLowerCase() === "write",
  );
}

export function evaluateTrustedControllerPermissions(source) {
  let document;
  try {
    document = yaml.load(source);
  } catch {
    return ["trusted controller permissions must be valid YAML"];
  }
  const errors = [];
  if (document?.permissions === undefined || document?.permissions === null) {
    errors.push("trusted controller must declare explicit permissions");
  }
  const expected = { contents: "read", "pull-requests": "read" };
  if (!isDeepStrictEqual(document?.permissions, expected)) {
    errors.push("Dependabot controller GITHUB_TOKEN permissions must be exactly contents/pull-requests read");
  }
  for (const [jobName, job] of Object.entries(document?.jobs ?? {})) {
    if (job?.permissions !== undefined) {
      errors.push(`trusted controller job ${jobName} must not override workflow permissions`);
    }
  }
  return errors;
}

/** Check action inputs, never comments or unrelated steps that contain the same text. */
export function evaluateWorkflowCheckouts(source, { label = "workflow", trustedDefaultBranch = false } = {}) {
  let document;
  try {
    document = yaml.load(source);
  } catch {
    return [`${label} checkout configuration must be valid YAML`];
  }
  const errors = [];
  let checkoutCount = 0;
  for (const [jobName, job] of Object.entries(document?.jobs ?? {})) {
    if (!Array.isArray(job?.steps)) continue;
    for (const step of job.steps) {
      if (typeof step?.uses !== "string" || !/^actions\/checkout@/iu.test(step.uses)) continue;
      checkoutCount += 1;
      const location = `${label} job ${jobName} checkout`;
      const inputs = step.with;
      // Action inputs may be quoted strings or YAML booleans.
      if (inputs?.["persist-credentials"] !== false && inputs?.["persist-credentials"] !== "false") {
        errors.push(`${location} must disable persisted GitHub credentials`);
      }
      if (
        trustedDefaultBranch &&
        (typeof inputs?.ref !== "string" ||
          !/^\$\{\{\s*github\.event\.repository\.default_branch\s*\}\}$/u.test(inputs.ref.trim()))
      ) {
        errors.push(`${location} must use the trusted default branch`);
      }
    }
  }
  if (checkoutCount === 0) errors.push(`${label} must contain a checkout step`);
  return errors;
}

export function evaluatePrHeadWorkflowPermissions(workflowSources) {
  const errors = [];
  for (const workflow of workflowSources) {
    let document;
    try {
      document = yaml.load(workflow.source);
    } catch (error) {
      errors.push(
        `${workflow.name} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    if (!workflowEvents(document).has("pull_request")) continue;
    if (document?.permissions === undefined) {
      errors.push(
        `${workflow.name} pull_request workflow must declare explicit read-only permissions`,
      );
      continue;
    }
    if (grantsWrite(document.permissions)) {
      errors.push(
        `${workflow.name} runs PR-head workflow code and must not receive write permissions`,
      );
    }
    for (const [jobName, job] of Object.entries(document.jobs ?? {})) {
      if (grantsWrite(job?.permissions)) {
        errors.push(
          `${workflow.name} job ${jobName} runs PR-head workflow code and must not receive write permissions`,
        );
      }
    }
  }
  return errors;
}

/**
 * CI-kvitton (ci-receipt.mjs) litar på notice-annotationer på scope-jobbet.
 * Inget workflow får därför kunna skriva check runs/annotationer i repot.
 */
export function evaluateCheckWriteGrants(workflowSources) {
  const errors = [];
  for (const workflow of workflowSources) {
    let document;
    try {
      document = yaml.load(workflow.source);
    } catch {
      continue;
    }
    const grants = [
      ["workflow", document?.permissions],
      ...Object.entries(document?.jobs ?? {}).map(([jobName, job]) => [`job ${jobName}`, job?.permissions]),
    ];
    for (const [label, permission] of grants) {
      if (grantsWrite(permission, ["checks"])) {
        errors.push(`${workflow.name} ${label} must not grant checks: write (CI receipts trust annotations)`);
      }
    }
  }
  return errors;
}

// pull_request_target får skrivtoken även på fork-PR:er; varje lyssnare måste
// ha ett eget granskat kontrakt i den här filen.
const TRUSTED_PULL_REQUEST_TARGET_WORKFLOWS = Object.freeze([
  "dependabot-automerge.yml",
  "pr-base-guard.yml",
]);

export function evaluatePullRequestTargetWorkflows(workflowSources) {
  const errors = [];
  for (const workflow of workflowSources) {
    let document;
    try {
      document = yaml.load(workflow.source);
    } catch {
      continue;
    }
    if (
      workflowEvents(document).has("pull_request_target") &&
      !TRUSTED_PULL_REQUEST_TARGET_WORKFLOWS.includes(workflow.name)
    ) {
      errors.push(
        `${workflow.name} may not use pull_request_target outside the reviewed trusted controllers`,
      );
    }
  }
  return errors;
}

const PR_BASE_GUARD_IF =
  "github.event.changes.base != null && github.event.pull_request.state == 'open'";
const PR_BASE_GUARD_CONCURRENCY = "pr-base-guard-${{ github.event.pull_request.number }}";

/**
 * Basbytesvakten har skrivtoken på obetrodda PR-events. Den får bara läsa
 * eventets basfält via env och anropa gh: ingen checkout, inga actions eller
 * containrar, inga uttryck i run-skript och ingen PR-head-referens.
 */
export function evaluatePrBaseGuardWorkflow(source) {
  if (typeof source !== "string") return ["PR base guard workflow pr-base-guard.yml is missing"];
  let document;
  try {
    document = yaml.load(source);
  } catch (error) {
    return [
      `PR base guard is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }
  const errors = [];
  if (!isDeepStrictEqual(document?.on, { pull_request_target: { types: ["edited"] } })) {
    errors.push("PR base guard must trigger only on unfiltered pull_request_target edited");
  }
  if (!isDeepStrictEqual(document?.permissions, { contents: "write", "pull-requests": "write" })) {
    errors.push("PR base guard GITHUB_TOKEN must be exactly contents write and pull-requests write");
  }
  if (document?.concurrency !== undefined) {
    errors.push("PR base guard concurrency must stay on the job so ordinary edits cannot replace it");
  }
  const jobs = Object.entries(document?.jobs ?? {});
  if (jobs.length !== 1) errors.push("PR base guard must contain exactly one job");
  for (const [jobName, job] of jobs) {
    const label = `PR base guard job ${jobName}`;
    if (!hasExactExpression(job?.if, PR_BASE_GUARD_IF)) {
      errors.push(`${label} must run only on an open PR base change`);
    }
    if (job?.permissions !== undefined) {
      errors.push(`${label} must not override workflow permissions`);
    }
    if (
      !hasExactExpression(job?.concurrency?.group, PR_BASE_GUARD_CONCURRENCY) ||
      job?.concurrency?.["cancel-in-progress"] !== false
    ) {
      errors.push(`${label} must serialize per PR without cancelling a running guard`);
    }
    const steps = job?.steps ?? [];
    if (
      job?.uses !== undefined ||
      job?.container !== undefined ||
      job?.services !== undefined ||
      steps.some((step) => step?.uses !== undefined)
    ) {
      errors.push(`${label} must not checkout, call actions or run containers`);
    }
    if (steps.some((step) => String(step?.run ?? "").includes("${{"))) {
      errors.push(`${label} must pass event data to run scripts only through env`);
    }
    if (
      Object.hasOwn(job ?? {}, "continue-on-error") ||
      steps.some((step) => Object.hasOwn(step ?? {}, "continue-on-error"))
    ) {
      errors.push(`${label} must fail visibly when the draft conversion fails`);
    }
    if (
      !steps.some(
        (step) =>
          hasExactExpression(step?.env?.GH_TOKEN, "${{ github.token }}") &&
          String(step?.run ?? "").includes('gh pr ready --undo "$PR_NUMBER" --repo "$REPO"') &&
          String(step?.run ?? "").includes('gh pr comment "$PR_NUMBER" --repo "$REPO"'),
      )
    ) {
      errors.push(`${label} must convert the PR to draft and comment with the job token`);
    }
  }
  if (
    /github\.event\.pull_request\.head|github\.head_ref|\bsecrets\s*(?:\.|\[)/u.test(
      JSON.stringify(document ?? null),
    )
  ) {
    errors.push("PR base guard must not reference the PR head or repository secrets");
  }
  return errors;
}

// Only the master-only receipt may switch between two closed literal names.
// Ordinary acceptance uses a static name and never starts on metadata edits.
const DOSSIER_CHECK_NAME = "dossier-acceptance";
const DOSSIER_AGGREGATE_IF = "${{ !cancelled() }}";
const DOSSIER_CONCURRENCY_GROUP = "dossier-acceptance-${{ github.event.pull_request.number || github.run_id }}";
const DOSSIER_CANCEL = "${{ github.event_name == 'pull_request' }}";

const DOSSIER_MASTER_EVENT = "github.event_name == 'pull_request' && github.event.pull_request.base.ref == 'master'";
const DOSSIER_MASTER_NAME = "${{ (" + DOSSIER_MASTER_EVENT + ") && 'dossier-acceptance-master' || 'dossier-master-not-applicable' }}";
const DOSSIER_MASTER_IF = "${{ always() && (" + DOSSIER_MASTER_EVENT + ") }}";

function ownerWorkflowForRequiredCheck(check, policy = POLICY_FLOORS) {
  return requiredCheckOwnerSpec(check, policy).file;
}

export function evaluateReservedWorkflowCheckNames(workflowSources, policy = POLICY_FLOORS) {
  const errors = [];
  const coreNames = new Set(
    (policy.requiredChecks ?? [])
      .map((name) => String(name).trim().toLowerCase())
      .filter(Boolean),
  );
  const reservedNames = new Set([...coreNames, ...Object.keys(MASTER_ONLY_REQUIRED_CHECK_OWNERS)]);
  const reviewPatterns = (policy.review?.qualifyingCheckPatterns ?? [])
    .map((pattern) => String(pattern).trim().toLowerCase())
    .filter(Boolean);
  const canonicalCoreCounts = new Map([...reservedNames].map((name) => [name, 0]));
  for (const workflow of workflowSources) {
    let document;
    try {
      document = yaml.load(workflow.source);
    } catch {
      continue;
    }
    for (const [jobId, job] of Object.entries(document?.jobs ?? {})) {
      const publishedName = String(job?.name ?? jobId).trim();
      const closedMasterName = workflow.name === "dossier-acceptance.yml" && jobId === "dossier-acceptance-master" &&
        hasExactExpression(publishedName, DOSSIER_MASTER_NAME);
      if (publishedName.includes("${{") && !closedMasterName) {
        errors.push(
          `${workflow.name} job ${jobId} has a dynamic check name that cannot be proven non-reserved`,
        );
      }
      const publishedNames = new Set(closedMasterName ? ["dossier-acceptance-master", "dossier-master-not-applicable"] : [publishedName.toLowerCase()]);
      const identities = new Set([String(jobId).trim().toLowerCase(), ...publishedNames]);
      for (const identity of identities) {
        if (reservedNames.has(identity)) {
          const owner = ownerWorkflowForRequiredCheck(identity, policy);
          if (workflow.name !== owner) {
            errors.push(
              `${workflow.name} job ${jobId} may not use canonical CI identity ${identity}`,
            );
          } else if (publishedNames.has(identity)) {
            canonicalCoreCounts.set(identity, (canonicalCoreCounts.get(identity) ?? 0) + 1);
          }
        }
        const reviewPattern = reviewPatterns.find((pattern) => identity.includes(pattern));
        if (reviewPattern) {
          errors.push(
            `${workflow.name} job ${jobId} may not impersonate review evidence pattern ${reviewPattern}`,
          );
        }
      }
    }
  }
  for (const [name, count] of canonicalCoreCounts) {
    if (count !== 1) {
      const owner = ownerWorkflowForRequiredCheck(name, policy);
      errors.push(
        `${owner || "canonical CI workflow"} must publish ${name} exactly once (found ${count})`,
      );
    }
  }
  return errors;
}

export function evaluateRetiredBugIdFloor(source) {
  const ledgerBlock =
    /const RETIRED_ID_LEDGER = Object\.freeze\(\[([\s\S]*?)\]\);/u.exec(source)?.[1] ?? "";
  const retiredIds = [...ledgerBlock.matchAll(/"(SM-\d{3})"/gu)].map((match) => match[1]);
  const digest = createHash("sha256").update(retiredIds.join("\n")).digest("hex");
  return digest === POLICY_FLOORS.retiredBugIdsSha256
    ? []
    : ["immutable retired bug-ID floor changed — historical SM ids must never become reusable"];
}

function values(value) {
  if (Array.isArray(value)) return value.map(String);
  if (value === undefined || value === null) return [];
  return [String(value)];
}

function includesEvery(actual, required) {
  const available = new Set(values(actual));
  return required.every((value) => available.has(value));
}

function normalizedExpression(value) {
  return String(value ?? "")
    .trim()
    .replace(/\s+/gu, " ");
}

function hasExactExpression(actual, expected) {
  return normalizedExpression(actual) === normalizedExpression(expected);
}

const TRUSTED_MASTER_PUSH_OR_DISPATCH =
  "${{ github.ref == 'refs/heads/master' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') }}";
/** Trusted delivery pushes check PROD compatibility; runtime Preview targets DEV. */
const TRUSTED_PROD_DB_PUSH_OR_DISPATCH =
  "${{ (github.ref == 'refs/heads/master' || github.ref == 'refs/heads/preview') && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') }}";
const REJECT_NON_MASTER_DISPATCH =
  "${{ github.event_name == 'workflow_dispatch' && github.ref != 'refs/heads/master' }}";
const CREDENTIALS_PRESENT = "steps.creds.outputs.present == 'true'";
const TRUSTED_MASTER_CREDENTIALS_PRESENT =
  "${{ steps.creds.outputs.present == 'true' && github.ref == 'refs/heads/master' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') }}";
const TRUSTED_SCHEDULE_OR_MASTER_DISPATCH =
  "${{ github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master') }}";
// Oberoende golv: ci-scope får inte krympa sin egen allowlist och sedan använda
// samma krympta lista som bevis för att light-lanen täcker allt den lovar.
const SAFE_DOCS_COMMAND_FLOOR = Object.freeze([
  "workflow:contract",
  "test:discovery:check",
  "docs:check",
  "docs:links",
  "docs:test",
  "plans:history:check",
  "check:terms:contract",
]);
const DB_BLOB_PR_PATH_FLOOR = Object.freeze([
  ".github/workflows/db-blob-sync-check.yml",
  "requirements.dbtest.txt",
  "scripts/db/**/*.py",
]);
const E2E_CONTRACT_SCRIPT = "playwright test -c playwright.deploy-smoke.config.ts --list";
const TEST_DISCOVERY_SCRIPT = "node scripts/workflow/test-discovery.mjs";
// Explicit allowlist: every current `*.stability.test.*` is deterministic
// (no network/DB/wall-clock). A new file must be added here — there is no
// silent warn-only path — so C2 cannot regress by exclusion.
export const BLOCKING_STABILITY_TESTS = Object.freeze([
  "src/lib/builder/aao-invariant.stability.test.ts",
  "src/lib/builder/status-resolver-single-writer.stability.test.ts",
  "src/lib/gen/autofix/rules/refuse-dossier-stubs.stability.test.ts",
  "src/lib/gen/followup-capabilities.stability.test.ts",
  "src/lib/gen/followup-freeze.stability.test.ts",
  "src/lib/logging/false-green-projection.stability.test.ts",
]);
export const BLOCKING_STABILITY_SCRIPT = `vitest run -c vitest.stability.config.ts ${BLOCKING_STABILITY_TESTS.join(" ")}`;

function hasExactStringSet(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false;
  const values = new Set(actual.map(String));
  return values.size === actual.length && expected.every((value) => values.has(value));
}

const DOSSIER_ACCEPTANCE_MATRIX_IF =
  "${{ !cancelled() && needs.scope.result == 'success' && needs.scope.outputs.run_matrix == 'true' }}";
const DOSSIER_ACCEPTANCE_BUILD_IF = "${{ !cancelled() && needs.discover.result == 'success' }}";

function hasLocalDossierScope(document, scope) {
  // Dossier preview decisions do not consume previous-run evidence. The
  // classifier needs checkout data only; keep Actions/API credentials out.
  return isDeepStrictEqual(document?.permissions, { contents: "read" }) &&
    (scope?.permissions === undefined || isDeepStrictEqual(scope.permissions, { contents: "read" })) &&
    !scope?.env?.GITHUB_TOKEN && !scope?.env?.GH_TOKEN &&
    !scope?.steps?.some((step) => step.env?.GITHUB_TOKEN || step.env?.GH_TOKEN);
}

// CI:s scope läser även kvittoannotationer (checks) och mergad PR (pull-requests).
// Fortfarande enbart läsrätt; inget annat får läggas till.
function hasCiReceiptReader(scope) {
  return isDeepStrictEqual(scope?.permissions, {
    contents: "read",
    actions: "read",
    checks: "read",
    "pull-requests": "read",
  }) &&
    scope.steps?.some((step) =>
      hasExactExpression(step.env?.GITHUB_TOKEN, "${{ github.token }}"));
}

// Tunga jobb får aldrig hamna på 1-vCPU-runnern: slim väljs bara vid ett lyckat,
// uttryckligt lätt scopebeslut (`output` har värdet `skipValue`).
function lightRunnerExpression(output, skipValue = "false") {
  return `\${{ (needs.scope.result == 'success' && needs.scope.outputs.${output} == '${skipValue}') && 'ubuntu-slim' || 'ubuntu-latest' }}`;
}

function hasHeavySafeRunner(job, output, skipValue = "false") {
  const runner = job?.["runs-on"];
  return runner === "ubuntu-latest" || hasExactExpression(runner, lightRunnerExpression(output, skipValue));
}

// Profilgrindar (ägarbeslut 2026-12-08). Standard körs på allt utom en bevisad
// docs-diff; tung bara när scope uttryckligen begär den. Saknat scope = båda.
const CI_STANDARD_JOB_IF =
  "${{ !cancelled() && (needs.scope.result != 'success' || needs.scope.outputs.safe_docs_only != 'true') }}";
const CI_HEAVY_JOB_IF =
  "${{ !cancelled() && (needs.scope.result != 'success' || needs.scope.outputs.run_heavy != 'false') }}";

/** Högst en schemalagd körning per vecka: en cron med fast veckodag. */
function isAtMostWeeklySchedule(schedule) {
  if (schedule === undefined) return true;
  if (!Array.isArray(schedule) || schedule.length !== 1) return false;
  const fields = String(schedule[0]?.cron ?? "").trim().split(/\s+/u);
  return fields.length === 5 &&
    /^\d{1,2}$/u.test(fields[0]) && /^\d{1,2}$/u.test(fields[1]) &&
    fields[2] === "*" && fields[3] === "*" && /^[0-6]$/u.test(fields[4]);
}

export function evaluateDossierAcceptanceWorkflow(source) {
  const errors = [];
  let document;
  try {
    document = yaml.load(source);
  } catch (error) {
    return [
      `dossier-acceptance is not valid YAML: ${
        error instanceof Error ? error.message : String(error)
      }`,
    ];
  }

  const pullRequest = document?.on?.pull_request;
  if (pullRequest === undefined) {
    errors.push("dossier-acceptance must run on every pull_request");
  } else if (pullRequest && typeof pullRequest === "object" && pullRequest.paths) {
    errors.push("dossier-acceptance must not path-filter the pull_request trigger");
  }
  if (!hasExactStringSet(document?.on?.push?.branches, ["preview"]) ||
      document?.on?.push?.paths || document?.on?.push?.["paths-ignore"]) {
    errors.push("dossier-acceptance must run on every preview push");
  }
  const requiredTypes = [
    "opened",
    "synchronize",
    "reopened",
    "ready_for_review",
    "labeled",
  ];
  if (
    !hasExactStringSet(pullRequest?.types, requiredTypes)
  ) {
    errors.push("dossier-acceptance must run only on new heads/readiness and the ci-tung label, never metadata edits");
  }
  if (values(pullRequest?.types).includes("converted_to_draft")) {
    errors.push("dossier-acceptance must not restart unchanged work on converted_to_draft");
  }

  const scope = document?.jobs?.scope;
  if (scope?.if !== undefined ||
      !hasExactExpression(document?.concurrency?.group, DOSSIER_CONCURRENCY_GROUP) ||
      !hasExactExpression(document?.concurrency?.["cancel-in-progress"], DOSSIER_CANCEL)) {
    errors.push("dossier scope must always classify; only PR runs may replace stale runs");
  }
  const dossierTimeouts = Object.freeze({
    scope: 10,
    discover: 25,
    "verification-evidence": 20,
    "dependency-registry": 20,
    "keyless-production-build": 25,
    "dossier-acceptance": 5,
    "dossier-acceptance-master": 2,
  });
  for (const [jobName, timeout] of Object.entries(dossierTimeouts)) {
    if (document?.jobs?.[jobName]?.["timeout-minutes"] !== timeout) {
      errors.push(`dossier ${jobName} must set timeout-minutes: ${timeout}`);
    }
  }
  if (document?.jobs?.scope?.["runs-on"] !== "ubuntu-slim" ||
      document?.jobs?.["dossier-acceptance"]?.["runs-on"] !== "ubuntu-slim") {
    errors.push("dossier scope and aggregate receipts must use ubuntu-slim");
  }
  if (
    !scope ||
    !scope.outputs?.run_matrix ||
    !hasLocalDossierScope(document, scope) ||
    !scope.steps?.some((step) => step.run === "node scripts/dossiers/acceptance-scope.mjs") ||
    !scope.steps?.some((step) =>
      hasExactExpression(step.env?.SAJTMASKIN_PUSH_BASE_SHA, "${{ github.event.before }}"),
    ) ||
    !scope.steps?.some((step) =>
      hasExactExpression(step.env?.SAJTMASKIN_PR_LABELS, "${{ toJSON(github.event.pull_request.labels.*.name) }}"),
    )
  ) {
    errors.push("dossier-acceptance scope must publish fail-closed run_matrix from the PR base and labels");
  }

  for (const jobName of ["discover", "dependency-registry"]) {
    const job = document?.jobs?.[jobName];
    if (
      !values(job?.needs).includes("scope") ||
      !hasExactExpression(job?.if, DOSSIER_ACCEPTANCE_MATRIX_IF)
    ) {
      errors.push(
        `${jobName} may run the expensive dossier matrix only after a successful in-scope decision`,
      );
    }
  }

  const scopeBase = scope?.steps?.find(step => step.run === "node scripts/dossiers/acceptance-scope.mjs");
  const matrixEnv = document?.jobs?.discover?.steps?.find(step => step.id === "matrix")?.env;
  if (!hasExactExpression(scopeBase?.env?.SAJTMASKIN_PR_BASE_REF, "${{ github.event.pull_request.base.ref }}") ||
      !hasExactExpression(matrixEnv?.ACCEPTANCE_REQUIRE_FULL, "${{ github.event_name == 'pull_request' && github.event.pull_request.base.ref != 'preview' }}")) {
    errors.push("dossier promotion must independently require the full catalog using the PR base");
  }

  const keyless = document?.jobs?.["keyless-production-build"];
  if (
    !includesEvery(keyless?.needs, ["scope", "discover"]) ||
    !hasExactExpression(keyless?.if, DOSSIER_ACCEPTANCE_BUILD_IF)
  ) {
    errors.push("keyless-production-build may run only after a successful in-scope discover job");
  }

  if (
    !hasExactExpression(
      document?.jobs?.["verification-evidence"]?.if,
      "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'",
    )
  ) {
    errors.push("verification-evidence must only run on schedule/workflow_dispatch, not PR/push");
  }

  const aggregate = document?.jobs?.["dossier-acceptance"];
  const aggregateStep = aggregate?.steps?.find(step => step.name === "Aggregate required dossier-acceptance result");
  if (!hasExactExpression(aggregateStep?.env?.BASE_REF, "${{ github.event.pull_request.base.ref }}") ||
      !hasExactExpression(aggregateStep?.env?.MATRIX_MODE, "${{ needs.scope.outputs.matrix_mode }}")) {
    errors.push("dossier aggregate must enforce the promotion base and matrix mode");
  }
  const aggregateNeeds = [
    "scope",
    "discover",
    "verification-evidence",
    "dependency-registry",
    "keyless-production-build",
  ];
  if (!includesEvery(aggregate?.needs, aggregateNeeds)) {
    errors.push(
      "dossier-acceptance must aggregate scope, discover, evidence, registry and keyless builds",
    );
  }
  if (!hasExactExpression(aggregate?.name, DOSSIER_CHECK_NAME) ||
      !hasExactExpression(aggregate?.if, DOSSIER_AGGREGATE_IF)) {
    errors.push(
      "dossier-acceptance must keep a static identity and report failed/skipped dependencies without surviving cancellation",
    );
  }

  const master = document?.jobs?.["dossier-acceptance-master"];
  const masterStep = master?.steps?.find(step => step.run === "node scripts/dossiers/check-master-acceptance.mjs");
  const masterEnv = {
    SCOPE_RESULT: "${{ needs.scope.result }}",
    MATRIX_MODE: "${{ needs.scope.outputs.matrix_mode }}",
    RUN_MATRIX: "${{ needs.scope.outputs.run_matrix }}",
    DISCOVER_RESULT: "${{ needs.discover.result }}",
    REGISTRY_RESULT: "${{ needs.dependency-registry.result }}",
    BUILD_RESULT: "${{ needs.keyless-production-build.result }}",
    ACCEPTANCE_RESULT: "${{ needs.dossier-acceptance.result }}",
  };
  if (!hasExactExpression(master?.name, DOSSIER_MASTER_NAME) ||
      !hasExactExpression(master?.if, DOSSIER_MASTER_IF) ||
      !hasExactStringSet(master?.needs, ["scope", "discover", "dependency-registry", "keyless-production-build", "dossier-acceptance"]) ||
      master?.["timeout-minutes"] !== 2 ||
      !masterStep ||
      Object.entries(masterEnv).some(([key, value]) => !hasExactExpression(masterStep.env?.[key], value))) {
    errors.push("master-only dossier check must use a distinct conditional identity and require all successful full-matrix receipts, even after cancellation");
  }

  return errors;
}

/**
 * CI scoping is allowed only inside the workflow. Required job identities must
 * still finish with success, while missing scope output always selects heavy.
 */
export function evaluateCiScopeWorkflow(source, packageScripts) {
  const errors = [];
  let document;
  try {
    document = yaml.load(source);
  } catch (error) {
    return [`CI is not valid YAML: ${error instanceof Error ? error.message : String(error)}`];
  }

  const pullRequest = document?.on?.pull_request;
  const requiredTypes = [
    "opened",
    "synchronize",
    "reopened",
    "ready_for_review",
    "labeled",
  ];
  if (!hasExactStringSet(pullRequest?.types, requiredTypes)) {
    errors.push("CI must run on new heads, ready_for_review after a base change and labeled for the ci-tung opt-in, nothing else");
  }
  if (values(pullRequest?.types).includes("converted_to_draft")) {
    errors.push("CI must not restart unchanged work on converted_to_draft");
  }
  if (!isAtMostWeeklySchedule(document?.on?.schedule)) {
    errors.push("CI may schedule at most one heavy run per week (one cron with a fixed weekday)");
  }
  if (
    document?.on?.push?.["paths-ignore"] !== undefined ||
    document?.on?.pull_request?.["paths-ignore"] !== undefined ||
    document?.on?.push?.paths !== undefined ||
    document?.on?.pull_request?.paths !== undefined
  ) {
    errors.push("CI must not path-filter at workflow level; required checks need published light receipts");
  }

  if (!hasExactExpression(document?.concurrency?.group, "ci-${{ github.event.pull_request.number || github.run_id }}")) {
    errors.push("CI concurrency must supersede stale PR heads and retain every trusted observation");
  }
  if (
    !hasExactExpression(
      document?.concurrency?.["cancel-in-progress"],
      "${{ github.event_name == 'pull_request' }}",
    )
  ) {
    errors.push("CI may cancel stale PR runs but must let trusted observations finish");
  }

  const scope = document?.jobs?.scope;
  if (
    !scope ||
    !hasExactExpression(scope.outputs?.run_heavy, "${{ steps.classify.outputs.run_heavy }}") ||
    !hasCiReceiptReader(scope) ||
    !hasExactExpression(
      scope.outputs?.safe_docs_only,
      "${{ steps.classify.outputs.safe_docs_only }}",
    ) ||
    !hasExactExpression(
      scope.outputs?.run_preview_host,
      "${{ steps.classify.outputs.run_preview_host }}",
    ) ||
    !hasExactExpression(scope.outputs?.high_risk, "${{ steps.classify.outputs.high_risk }}") ||
    !hasExactExpression(scope.outputs?.reason, "${{ steps.classify.outputs.reason }}") ||
    !scope.steps?.some((step) => step.run === "node scripts/workflow/ci-scope.mjs") ||
    !scope.steps?.some((step) =>
      hasExactExpression(step.env?.SAJTMASKIN_PR_ACTION, "${{ github.event.action }}"),
    ) ||
    !scope.steps?.some((step) =>
      hasExactExpression(
        step.env?.SAJTMASKIN_PR_LABELS,
        "${{ toJSON(github.event.pull_request.labels.*.name) }}",
      ),
    ) ||
    !scope.steps?.some((step) =>
      hasExactExpression(step.env?.SAJTMASKIN_PUSH_BASE_SHA, "${{ github.event.before }}"),
    )
  ) {
    errors.push("CI scope job must publish fail-closed profile, event-action and label outputs");
  }

  const qualityCore = document?.jobs?.["quality-core"];
  if (
    !values(qualityCore?.needs).includes("scope") ||
    !hasExactExpression(qualityCore?.if, CI_STANDARD_JOB_IF)
  ) {
    errors.push("quality-core may skip only on an explicit successful docs-only scope");
  }
  for (const command of ["npm run typecheck", "npm run lint"]) {
    const coreSteps = qualityCore?.steps?.filter((step) => step.run === command) ?? [];
    if (coreSteps.length !== 1 || coreSteps[0].if !== undefined ||
        coreSteps[0]["continue-on-error"] !== undefined) {
      errors.push(`quality-core must own exactly one unconditional blocking ${command}`);
    }
  }
  const qualityTests = document?.jobs?.["quality-tests"];
  const shardCommand = "npm run test:ci -- --shard=${{ matrix.shard }}/4";
  const shardStep = qualityTests?.steps?.find((step) => step.run === shardCommand);
  if (
    !values(qualityTests?.needs).includes("scope") ||
    !hasExactExpression(qualityTests?.if, CI_HEAVY_JOB_IF) ||
    !hasExactStringSet(qualityTests?.strategy?.matrix?.shard, ["1", "2", "3", "4"]) ||
    qualityTests?.strategy?.matrix?.include !== undefined ||
    qualityTests?.strategy?.matrix?.exclude !== undefined ||
    qualityTests?.strategy?.["fail-fast"] !== false ||
    qualityTests?.strategy?.["max-parallel"] !== 4 ||
    qualityTests?.["continue-on-error"] !== undefined ||
    !shardStep ||
    shardStep.if !== undefined ||
    shardStep["continue-on-error"] !== undefined ||
    packageScripts?.["test:ci"] !== "vitest run"
  ) {
    errors.push("quality-tests must run all four blocking native Vitest shards on heavy scope");
  }
  if (packageScripts?.["test:workflow"] !== "vitest run scripts/workflow scripts/dev/install-git-hooks.test.ts scripts/dossiers/dossier-acceptance-workflow.test.ts scripts/dossiers/provider-live.test.ts --environment node --maxWorkers=4 --bail=1") {
    errors.push("test:workflow must execute the complete targeted Node workflow lane with four workers");
  }
  if (qualityCore?.steps?.some((step) => step.run === "npm run test:ci")) {
    errors.push("quality-core must not duplicate the complete sharded test suite");
  }
  const e2eContract = qualityCore?.steps?.find((step) => step.run === "npm run test:e2e:contract");
  if (
    !e2eContract ||
    Object.hasOwn(e2eContract, "continue-on-error") ||
    e2eContract.if !== undefined
  ) {
    errors.push("heavy quality-core must block unconditionally on Playwright E2E discovery");
  }
  if (packageScripts?.["test:e2e:contract"] !== E2E_CONTRACT_SCRIPT) {
    errors.push("test:e2e:contract must retain its exact Playwright discovery command");
  }
  if (packageScripts?.["test:discovery:check"] !== TEST_DISCOVERY_SCRIPT) {
    errors.push("test:discovery:check must execute the canonical discovery guard");
  }

  const persistence = document?.jobs?.["quality-project-persistence"];
  const persistenceRun = persistence?.steps?.find((step) => step.run === "npm run test:e2e:project-persistence");
  if (
    !values(persistence?.needs).includes("scope") ||
    !hasExactExpression(persistence?.if, CI_HEAVY_JOB_IF) ||
    persistence?.["runs-on"] !== "ubuntu-24.04" ||
    persistence?.["continue-on-error"] !== undefined ||
    persistence?.services !== undefined ||
    persistence?.permissions !== undefined ||
    JSON.stringify(persistence ?? {}).includes("secrets.") ||
    !persistenceRun || persistenceRun.if !== undefined ||
    persistenceRun["continue-on-error"] !== undefined ||
    !persistence?.steps?.some((step) => step.run === "npm ci") ||
    packageScripts?.["test:e2e:project-persistence"] !== "node scripts/e2e/run-project-persistence.mjs" ||
    packageScripts?.["test:e2e:project-persistence:list"] !== "playwright test -c playwright.project-persistence.config.ts --list"
  ) {
    errors.push("heavy project-persistence must run the real isolated CI launcher, without shared services, secrets or permission changes");
  }

  const blockingStabilityOwners = Object.entries(document?.jobs ?? {}).flatMap(
    ([jobName, job]) => (job?.steps ?? [])
      .filter((step) => step.run === "npm run test:stability:blocking")
      .map((step) => ({ jobName, step })),
  );
  const blockingStability = blockingStabilityOwners[0]?.step;
  if (
    blockingStabilityOwners.length !== 1 ||
    blockingStabilityOwners[0]?.jobName !== "quality-core" ||
    !blockingStability ||
    Object.hasOwn(blockingStability, "continue-on-error") ||
    !hasExactExpression(blockingStability.if, "${{ !cancelled() }}")
  ) {
    errors.push("heavy quality-core must be the single blocking owner of deterministic stability contracts");
  }
  if (packageScripts?.["test:stability:blocking"] !== BLOCKING_STABILITY_SCRIPT) {
    errors.push("test:stability:blocking must run the explicit deterministic stability subset");
  }
  if (document?.jobs?.stability !== undefined || Object.values(document?.jobs ?? {}).some(
    (job) => job?.steps?.some((step) => step.run === "npm run test:stability"),
  )) {
    errors.push("CI must not duplicate the fully covered blocking stability lane");
  }

  const qualityContracts = document?.jobs?.["quality-contracts"];
  if (
    !values(qualityContracts?.needs).includes("scope") ||
    !hasExactExpression(qualityContracts?.if, "${{ !cancelled() }}")
  ) {
    errors.push("quality-contracts must run after every non-cancelled scope result");
  }
  // quality-core owns typecheck/lint in every non-docs profile; a second copy
  // here would only add minutes. Heavy/fallback owns the light-only checks
  // below through the complete suite and preflight; the complementary light
  // lane must remain blocking, never silently omitted.
  const lightOnly =
    "${{ !cancelled() && needs.scope.result == 'success' && needs.scope.outputs.run_heavy == 'false' }}";
  for (const command of [
    "npm run embeddings:ensure",
    "npm run typecheck",
    "npm run lint",
  ]) {
    if (qualityContracts?.steps?.some((step) => step.run === command)) {
      errors.push(`quality-contracts must not duplicate quality-core's ${command}`);
    }
  }
  // quality-core's preflight owns the route check outside the docs shortcut.
  const docsOnly =
    "${{ !cancelled() && needs.scope.result == 'success' && needs.scope.outputs.safe_docs_only == 'true' }}";
  for (const [command, condition] of [
    ["npm run test:workflow", lightOnly],
    ["npm run route-timeouts:check", docsOnly],
    ["npm run scaffolds:validate", lightOnly],
  ]) {
    const steps = qualityContracts?.steps?.filter((step) => step.run === command) ?? [];
    if (
      steps.length !== 1 ||
      !hasExactExpression(steps[0].if, condition) ||
      steps[0]["continue-on-error"] !== undefined ||
      qualityContracts?.["continue-on-error"] !== undefined
    ) {
      errors.push(`quality-contracts must run exactly one blocking light-only ${command}`);
    }
  }
  const heavyOnly =
    "${{ !cancelled() && (needs.scope.result != 'success' || needs.scope.outputs.run_heavy != 'false') }}";
  const scaffoldChecks = qualityContracts?.steps?.filter(
    (step) => step.run === "npm run scaffolds:client-list:check",
  ) ?? [];
  if (
    scaffoldChecks.length !== 1 || !hasExactExpression(scaffoldChecks[0].if, heavyOnly) ||
    scaffoldChecks[0]["continue-on-error"] !== undefined ||
    packageScripts?.["scaffolds:client-list:check"] !== "node --import tsx scripts/scaffolds/generate-client-list.ts --check"
  ) {
    errors.push("heavy/fallback contracts must retain exactly one blocking scaffold client-list validator");
  }
  for (const jobName of ["quality-core", "quality-tests"]) {
    const jobSteps = document?.jobs?.[jobName]?.steps ?? [];
    const steps = jobSteps.filter(
      (step) => step.run === "npm run embeddings:ensure",
    );
    const consumerIndex = jobSteps.findIndex((step) => step.run === (
      jobName === "quality-core" ? "npm run typecheck" : "npm run test:ci -- --shard=${{ matrix.shard }}/4"
    ));
    if (
      steps.length !== 1 || steps[0].if !== undefined || steps[0]["continue-on-error"] !== undefined ||
      consumerIndex < 0 || jobSteps.indexOf(steps[0]) >= consumerIndex
    ) {
      errors.push(`${jobName} must retain blocking embeddings materialization before tests`);
    }
  }
  const advisoryTerms = qualityContracts?.steps?.filter(
    (step) => step.run === "npm run check:terms",
  ) ?? [];
  if (
    advisoryTerms.length !== 1 || !hasExactExpression(advisoryTerms[0].if, "${{ !cancelled() }}") ||
    advisoryTerms[0]["continue-on-error"] !== true
  ) {
    errors.push("quality-contracts must preserve exactly one nonblocking advisory terminology scan");
  }
  const preflight = qualityCore?.steps?.filter((step) => step.run === "npm run preflight:common") ?? [];
  if (
    preflight.length !== 1 ||
    !hasExactExpression(preflight[0].if, "${{ !cancelled() }}") ||
    preflight[0]["continue-on-error"] !== undefined ||
    qualityCore?.["continue-on-error"] !== undefined ||
    !String(packageScripts?.["preflight:common"] ?? "").split(/\s*&&\s*/u).includes("npm run route-timeouts:check") ||
    !String(packageScripts?.prebuild ?? "").split(/\s*&&\s*/u).includes("npm run preflight:common") ||
    packageScripts?.["route-timeouts:check"] !== "node scripts/ai-models/sync-route-timeouts.mjs --check"
  ) {
    errors.push("heavy quality-core and Vercel prebuild must retain the blocking preflight route check");
  }
  if (
    SAFE_DOCS_COMMANDS.length !== SAFE_DOCS_COMMAND_FLOOR.length ||
    !SAFE_DOCS_COMMAND_FLOOR.every((command) => SAFE_DOCS_COMMANDS.includes(command))
  ) {
    errors.push("safe docs command allowlist changed below its independent security floor");
  }
  for (const command of SAFE_DOCS_COMMAND_FLOOR) {
    const step = qualityContracts?.steps?.find(
      (candidate) => candidate.run === `npm run ${command}`,
    );
    const expectedCondition =
      command === "docs:test"
        ? "${{ !cancelled() && needs.scope.result == 'success' && needs.scope.outputs.safe_docs_only == 'true' }}"
        : "${{ !cancelled() }}";
    if (!step || !hasExactExpression(step.if, expectedCondition)) {
      errors.push(`light docs scope requires guarded quality-contract coverage for ${command}`);
    }
  }

  // Required checks publish success on every profile. Standard jobs (build,
  // schema-drift) skip their work only on a proven docs diff; heavy jobs
  // (backoffice-tests, dead-code) only on an explicit non-heavy decision.
  const profileJobs = [
    {
      jobs: ["build", "schema-drift"],
      envName: "RUN_STANDARD",
      fallback: "${{ needs.scope.result != 'success' || needs.scope.outputs.safe_docs_only != 'true' }}",
      runner: ["safe_docs_only", "true"],
      receipt: "Report docs-only CI scope",
      profile: "docs-only",
    },
    {
      jobs: ["backoffice-tests", "dead-code"],
      envName: "RUN_HEAVY",
      fallback: "${{ needs.scope.result != 'success' || needs.scope.outputs.run_heavy != 'false' }}",
      runner: ["run_heavy", "false"],
      receipt: "Report light CI scope",
      profile: "light",
    },
  ];
  for (const { jobs, envName, fallback, runner, receipt, profile } of profileJobs) {
    for (const jobName of jobs) {
      const job = document?.jobs?.[jobName];
      if (!job || !values(job.needs).includes("scope")) {
        errors.push(`${jobName} must consume the shared CI scope`);
        continue;
      }
      if (!hasExactExpression(job.if, "${{ !cancelled() }}")) {
        errors.push(`${jobName} must still publish a successful required check on ${profile} scope`);
      }
      if (!hasExactExpression(job.env?.[envName], fallback)) {
        errors.push(`${jobName} must fall back to running when CI scope is missing or failed`);
      }
      if (!hasHeavySafeRunner(job, ...runner)) {
        errors.push(`${jobName} may use ubuntu-slim only for an explicit successful ${profile} scope`);
      }
      const report = job.steps?.find((step) => step.name === receipt);
      if (!hasExactExpression(report?.if, `\${{ env.${envName} == 'false' }}`)) {
        errors.push(`${jobName} must run an explicit successful ${profile}-scope receipt`);
      }
      const unguarded = (job.steps ?? []).filter(
        (step) =>
          step.name !== receipt &&
          !hasExactExpression(step.if, `\${{ env.${envName} == 'true' }}`),
      );
      if (unguarded.length > 0) {
        errors.push(`${jobName} has work steps outside the shared scope guard`);
      }
      if (job["continue-on-error"] !== undefined ||
          (job.steps ?? []).some((step) => step["continue-on-error"] !== undefined)) {
        errors.push(`${jobName} is a required gate and must not allow failure`);
      }
    }
  }

  const qualityNeeds = [
    "scope",
    "quality-core",
    "quality-tests",
    "quality-contracts",
    "quality-project-persistence",
    "preview-host-guards",
    "dead-code",
  ];
  if (!includesEvery(document?.jobs?.quality?.needs, qualityNeeds)) {
    errors.push("quality must aggregate scope, core, all test shards, contracts, project-persistence, preview-host and dead-code");
  }
  const aggregate = document?.jobs?.quality?.steps?.find(
    (step) => step.name === "Aggregate required quality result",
  );
  const aggregateBindings = {
    SCOPE_RESULT: "${{ needs.scope.result }}",
    RUN_HEAVY: "${{ needs.scope.outputs.run_heavy }}",
    SAFE_DOCS_ONLY: "${{ needs.scope.outputs.safe_docs_only }}",
    CORE_RESULT: "${{ needs['quality-core'].result }}",
    TESTS_RESULT: "${{ needs['quality-tests'].result }}",
    PERSISTENCE_RESULT: "${{ needs['quality-project-persistence'].result }}",
    CONTRACTS_RESULT: "${{ needs['quality-contracts'].result }}",
    PREVIEW_HOST_RESULT: "${{ needs['preview-host-guards'].result }}",
    DEAD_CODE_RESULT: "${{ needs['dead-code'].result }}",
  };
  for (const [name, expression] of Object.entries(aggregateBindings)) {
    if (!hasExactExpression(aggregate?.env?.[name], expression)) {
      errors.push(`quality must bind ${name} to ${expression}`);
    }
  }
  if (!hasExactExpression(document?.jobs?.quality?.if, "${{ !cancelled() }}")) {
    errors.push(
      "quality must publish after failed/skipped dependencies without surviving cancellation",
    );
  }

  const ciJobTimeouts = Object.freeze({
    scope: 10,
    "quality-core": 40,
    "quality-tests": 40,
    "quality-contracts": 25,
    "quality-project-persistence": 15,
    quality: 5,
    build: 30,
    "backoffice-tests": 25,
    "schema-drift": 20,
    "preview-host-guards": 15,
    "dead-code": 20,
    "prod-migrations-applied": 15,
    "db-schema-parity": 15,
  });
  for (const [jobName, timeout] of Object.entries(ciJobTimeouts)) {
    if (document?.jobs?.[jobName]?.["timeout-minutes"] !== timeout) {
      errors.push(`${jobName} must set timeout-minutes: ${timeout}`);
    }
  }

  const previewHost = document?.jobs?.["preview-host-guards"];
  const previewHostFallback =
    "${{ needs.scope.result != 'success' || needs.scope.outputs.run_preview_host != 'false' }}";
  if (
    !values(previewHost?.needs).includes("scope") ||
    !hasExactExpression(previewHost?.if, "${{ !cancelled() }}") ||
    !hasExactExpression(previewHost?.env?.RUN_PREVIEW_HOST, previewHostFallback)
  ) {
    errors.push("preview-host must consume the shared fail-closed CI scope");
  }
  if (!hasHeavySafeRunner(previewHost, "run_preview_host")) {
    errors.push("preview-host-guards may use ubuntu-slim only for an explicit successful skip");
  }
  for (const jobName of ["quality-core", "quality-tests", "quality-contracts"]) {
    if (String(document?.jobs?.[jobName]?.["runs-on"] ?? "").includes("slim")) {
      errors.push(`${jobName} runs heavy work and must not use ubuntu-slim`);
    }
  }
  const previewHostReceipt = previewHost?.steps?.find(
    (step) => step.name === "Report skipped preview-host scope",
  );
  if (!hasExactExpression(previewHostReceipt?.if, "${{ env.RUN_PREVIEW_HOST == 'false' }}")) {
    errors.push("preview-host must publish an explicit successful skip receipt");
  }
  const unguardedPreviewHost = (previewHost?.steps ?? []).filter(
    (step) =>
      step.name !== "Report skipped preview-host scope" &&
      !hasExactExpression(step.if, "${{ env.RUN_PREVIEW_HOST == 'true' }}"),
  );
  if (unguardedPreviewHost.length > 0) {
    errors.push("preview-host has test or setup steps outside the shared scope guard");
  }

  const deadCode = document?.jobs?.["dead-code"];
  const advisoryKnip = deadCode?.steps?.find((step) => step.run === "npm run knip || true");
  const orphanGate = deadCode?.steps?.find((step) => step.run === "npm run knip:files");
  if (!advisoryKnip || !orphanGate || Object.hasOwn(orphanGate, "continue-on-error")) {
    errors.push("heavy dead-code must retain advisory knip and a blocking orphan-file gate");
  }

  if (document?.jobs?.["prod-migrations-apply"] !== undefined) {
    errors.push("CI must not contain an automatic prod-migrations-apply job");
  }

  for (const jobName of ["prod-migrations-applied", "db-schema-parity"]) {
    if (!hasExactExpression(document?.jobs?.[jobName]?.if, TRUSTED_PROD_DB_PUSH_OR_DISPATCH)) {
      errors.push(
        `${jobName} may receive live credentials only on trusted master or preview events`,
      );
    }
    if (document?.jobs?.[jobName]?.needs !== undefined) {
      errors.push(`${jobName} must remain an independent read-only observation job`);
    }
  }

  const prodLedger = document?.jobs?.["prod-migrations-applied"];
  errors.push(
    ...evaluateReadOnlyLiveDbJob({
      job: prodLedger,
      label: "prod migration ledger",
      credentialNames: ["POSTGRES_URL_PROD"],
      expectedSteps: [
        {
          run: "node scripts/db/check-db-env-target.mjs --expect=prod",
          env: { POSTGRES_URL: "${{ secrets.POSTGRES_URL_PROD }}" },
        },
        {
          run: "node scripts/db/check-migrations-applied.mjs",
          env: {
            POSTGRES_URL: "${{ secrets.POSTGRES_URL_PROD }}",
            DB_SSL_REJECT_UNAUTHORIZED: "false",
          },
        },
      ],
    }),
  );

  const parity = document?.jobs?.["db-schema-parity"];
  errors.push(
    ...evaluateReadOnlyLiveDbJob({
      job: parity,
      label: "CI schema parity",
      credentialNames: ["POSTGRES_URL_DEV", "POSTGRES_URL_PROD"],
      expectedSteps: [
        {
          run: "node scripts/db/check-db-env-target.mjs --expect=dev",
          env: { POSTGRES_URL: "${{ secrets.POSTGRES_URL_DEV }}" },
        },
        {
          run: "node scripts/db/check-db-env-target.mjs --expect=prod",
          env: { POSTGRES_URL: "${{ secrets.POSTGRES_URL_PROD }}" },
        },
        {
          run: "npm run db:schema-parity -- --require",
          env: {
            POSTGRES_URL_DEV: "${{ secrets.POSTGRES_URL_DEV }}",
            POSTGRES_URL_PROD: "${{ secrets.POSTGRES_URL_PROD }}",
          },
        },
      ],
    }),
  );

  for (const [jobName, job] of Object.entries(document?.jobs ?? {})) {
    if (
      containsLiveDbSecretExpression(job) &&
      !["prod-migrations-applied", "db-schema-parity"].includes(jobName)
    ) {
      errors.push(`live DB secrets must stay inside the two read-only CI jobs, found ${jobName}`);
    }
    if (containsSecretExpression(job) && containsForbiddenLiveDbWrite(job)) {
      errors.push(`${jobName} must not combine repo secrets with a live DB write command`);
    }
  }

  return errors;
}

function containsSecretExpression(value) {
  return /\bsecrets\s*(?:\.|\[)/u.test(JSON.stringify(value ?? null));
}

function containsLiveDbSecretExpression(value) {
  return /POSTGRES_URL(?:_DEV|_PROD)?[^}]*\bsecrets\s*(?:\.|\[)/iu.test(
    JSON.stringify(value ?? null),
  );
}

function containsForbiddenLiveDbWrite(value) {
  const serialized = JSON.stringify(value ?? null);
  if (/DB_ALLOW_PROD_LIKE_WRITE/iu.test(serialized)) return true;

  for (const step of value?.steps ?? []) {
    for (const line of String(step?.run ?? "").split(/\r?\n/u)) {
      const command = line.trim().toLowerCase();
      if (/scripts[\\/]db[\\/](?:run-migrations(?:\.ts)?|migrate-prod(?:\.mjs)?)\b/u.test(command)) {
        return true;
      }
      if (/\bnpm\s+run\s+db:migrate(?::prod)?(?:\s|$|--)/u.test(command)) return true;
      if (/\bnpm\s+run\s+db:init(?:\s|$|--)/u.test(command)) return true;
      if (/\bnpm\s+run\s+db:ensure\b/u.test(command) && !/--check-only\b/u.test(command)) {
        return true;
      }
      if (/\bnpm\s+run\s+db:perf/u.test(command)) return true;
      if (/\bnpm\s+run\s+db:push(?:\s|$|--)/u.test(command)) return true;
    }
  }
  return false;
}

function hasExactEnv(actual, expected) {
  const actualEntries = Object.entries(actual ?? {}).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const expectedEntries = Object.entries(expected ?? {}).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return JSON.stringify(actualEntries) === JSON.stringify(expectedEntries);
}

function isFailClosedCredentialDetector(step, credentialNames, expectedIf) {
  if (
    step?.id !== "creds" ||
    Object.hasOwn(step ?? {}, "continue-on-error") ||
    (expectedIf === undefined
      ? step?.if !== undefined
      : !hasExactExpression(step?.if, expectedIf)) ||
    !hasExactEnv(
      step?.env,
      Object.fromEntries(credentialNames.map((name) => [name, `\${{ secrets.${name} }}`])),
    )
  ) {
    return false;
  }

  const lines = String(step.run ?? "")
    .trim()
    .split(/\r?\n/u)
    .map((line) => line.trim());
  const presentCondition = credentialNames.map((name) => `[ -n "$${name}" ]`).join(" && ");
  return (
    lines.length === 9 &&
    lines[0] === `if ${presentCondition}; then` &&
    lines[1] === 'echo "present=true" >> "$GITHUB_OUTPUT"' &&
    lines[2] === 'elif [ "${{ github.repository }}" = "Jakeminator123/sajtmaskin" ]; then' &&
    lines[3]?.startsWith('echo "::error::') &&
    lines[3]?.endsWith('"') &&
    lines[4] === "exit 1" &&
    lines[5] === "else" &&
    lines[6] === 'echo "present=false" >> "$GITHUB_OUTPUT"' &&
    lines[7]?.startsWith('echo "::warning::') &&
    lines[7]?.endsWith('"') &&
    lines[8] === "fi"
  );
}

function evaluateReadOnlyLiveDbJob({ job, label, credentialNames, expectedSteps, credentialIf }) {
  const errors = [];
  if (!job) return [`${label} job is missing`];
  if (Object.hasOwn(job, "continue-on-error")) {
    errors.push(`${label} must remain blocking`);
  }
  if (containsSecretExpression({ ...job, steps: [] })) {
    errors.push(`${label} secrets must stay on individually guarded steps`);
  }
  if (containsForbiddenLiveDbWrite(job)) {
    errors.push(`${label} must remain read-only`);
  }

  const steps = job.steps ?? [];
  const checkout = steps.find((step) => step.uses === "actions/checkout@v7");
  if (!checkout || checkout?.with?.["persist-credentials"] !== false) {
    errors.push(`${label} must checkout without persisted credentials`);
  }

  const detector = steps.find((step) => step.id === "creds");
  if (!isFailClosedCredentialDetector(detector, credentialNames, credentialIf)) {
    errors.push(`${label} must hard-fail missing credentials on the main repository`);
  }

  let previousIndex = steps.indexOf(detector);
  const expectedSecretSteps = new Set(detector ? [detector] : []);
  for (const expected of expectedSteps) {
    const index = steps.findIndex((step) => step.run === expected.run);
    const step = steps[index];
    if (
      index <= previousIndex ||
      !hasExactExpression(step?.if, CREDENTIALS_PRESENT) ||
      Object.hasOwn(step ?? {}, "continue-on-error") ||
      !hasExactEnv(step?.env, expected.env)
    ) {
      errors.push(`${label} must run '${expected.run}' as an ordered blocking read-only step`);
    }
    if (step) expectedSecretSteps.add(step);
    previousIndex = index;
  }

  const actualSecretSteps = steps.filter(containsSecretExpression);
  if (
    actualSecretSteps.length !== expectedSecretSteps.size ||
    actualSecretSteps.some((step) => !expectedSecretSteps.has(step))
  ) {
    errors.push(`${label} may expose secrets only to its credential guard and allowlisted reads`);
  }
  return errors;
}

function hasFailingManualRefRejection(document) {
  const job = document?.jobs?.["reject-untrusted-manual-ref"];
  const rejectingStep = job?.steps?.find(
    (step) =>
      step.name === "Reject secret-bearing dispatch outside master" &&
      String(step.run ?? "")
        .trim()
        .endsWith("exit 1") &&
      step["continue-on-error"] === undefined,
  );
  return (
    hasExactExpression(job?.if, REJECT_NON_MASTER_DISPATCH) &&
    job?.["continue-on-error"] === undefined &&
    Boolean(rejectingStep) &&
    !containsSecretExpression(job)
  );
}

/**
 * Repo secrets may never be evaluated by code checked out from a manually
 * selected feature ref. The explicit rejection job makes that misuse red;
 * exact job/step guards keep the secret-bearing paths closed independently.
 */
export function evaluateSecretWorkflowDispatches(dbBlobSource, dbParitySource) {
  const errors = [];
  const workflows = [];
  for (const [name, source] of [
    ["db-blob-sync-check.yml", dbBlobSource],
    ["db-schema-parity.yml", dbParitySource],
  ]) {
    try {
      workflows.push([name, yaml.load(source)]);
    } catch (error) {
      errors.push(
        `${name} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (errors.length > 0) return errors;

  const documents = Object.fromEntries(workflows);
  const blob = documents["db-blob-sync-check.yml"];
  const parity = documents["db-schema-parity.yml"];
  for (const [name, document] of workflows) {
    const workflowLevel = { ...(document ?? {}), jobs: {} };
    if (containsSecretExpression(workflowLevel)) {
      errors.push(`${name} may not expose repo secrets at workflow level`);
    }
    if (!hasFailingManualRefRejection(document)) {
      errors.push(`${name} must fail visibly before a non-master manual dispatch can run`);
    }
  }

  const blobEvents = blob?.on;
  if (
    !hasExactStringSet(blobEvents?.pull_request?.branches, ["preview", "master"]) ||
    !hasExactStringSet(blobEvents?.pull_request?.paths, DB_BLOB_PR_PATH_FLOOR) ||
    blobEvents?.pull_request?.["paths-ignore"] !== undefined
  ) {
    errors.push("DB/Blob PR trigger must cover preview/master with the exact input path allowlist");
  }
  if (
    !hasExactStringSet(blobEvents?.push?.branches, ["master"]) ||
    blobEvents?.push?.paths !== undefined ||
    blobEvents?.push?.["paths-ignore"] !== undefined ||
    !Object.hasOwn(blobEvents ?? {}, "workflow_dispatch")
  ) {
    errors.push("DB/Blob live verification must remain unfiltered on master and dispatch");
  }

  const blobJob = blob?.jobs?.["db-blob-sync"];
  const trustedBlobJob =
    "${{ github.event_name == 'pull_request' || (github.ref == 'refs/heads/master' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch')) }}";
  if (!hasExactExpression(blobJob?.if, trustedBlobJob)) {
    errors.push("DB/Blob job must exclude non-master manual refs before checkout");
  }
  if (blobJob?.["timeout-minutes"] !== 20 ||
      blob?.jobs?.["reject-untrusted-manual-ref"]?.["timeout-minutes"] !== 5) {
    errors.push("DB/Blob jobs must set job timeouts");
  }
  if (Object.hasOwn(blobJob ?? {}, "continue-on-error")) {
    errors.push("DB/Blob verification job must remain blocking on relevant events");
  }
  if (containsSecretExpression({ ...blobJob, steps: [] })) {
    errors.push("DB/Blob secrets must stay on an individually master-guarded step");
  }
  const blobInstall = blobJob?.steps?.find(
    (step) =>
      step.run === "python -m pip install --disable-pip-version-check -r requirements.dbtest.txt",
  );
  const blobUnit = blobJob?.steps?.find(
    (step) =>
      step["working-directory"] === "scripts/db" &&
      step.run === "python -m unittest test_pydatabastest -v",
  );
  const blobPrSmoke = blobJob?.steps?.find(
    (step) =>
      step.run === "python scripts/db/pydatabastest.py --ci" &&
      hasExactExpression(step.if, "${{ github.event_name == 'pull_request' }}"),
  );
  if (
    !blobInstall ||
    blobInstall.if !== undefined ||
    Object.hasOwn(blobInstall, "continue-on-error") ||
    !blobUnit ||
    blobUnit.if !== undefined ||
    Object.hasOwn(blobUnit, "continue-on-error") ||
    !blobPrSmoke ||
    Object.hasOwn(blobPrSmoke, "continue-on-error") ||
    containsSecretExpression(blobPrSmoke)
  ) {
    errors.push("DB/Blob PR smoke must execute every allowlisted Python input without secrets");
  }
  const blobDetector = blobJob?.steps?.find((step) => step.id === "creds");
  const blobLive = blobJob?.steps?.find(
    (step) =>
      step.run === "python scripts/db/pydatabastest.py --ci" && containsSecretExpression(step),
  );
  if (
    !isFailClosedCredentialDetector(
      blobDetector,
      ["POSTGRES_URL_DEV", "POSTGRES_URL_PROD", "BLOB_READ_WRITE_TOKEN"],
      TRUSTED_MASTER_PUSH_OR_DISPATCH,
    )
  ) {
    errors.push(
      "DB/Blob live verification must hard-fail missing credentials on the main repository",
    );
  }
  if (
    !blobLive ||
    !hasExactExpression(blobLive.if, TRUSTED_MASTER_CREDENTIALS_PRESENT) ||
    Object.hasOwn(blobLive, "continue-on-error") ||
    !hasExactEnv(blobLive.env, {
      POSTGRES_URL_DEV: "${{ secrets.POSTGRES_URL_DEV }}",
      POSTGRES_URL_PROD: "${{ secrets.POSTGRES_URL_PROD }}",
      BLOB_READ_WRITE_TOKEN: "${{ secrets.BLOB_READ_WRITE_TOKEN }}",
      DB_SSL_REJECT_UNAUTHORIZED: "false",
    })
  ) {
    errors.push("DB/Blob live verification must be an exact blocking read-only guarded step");
  }
  let blobSecretSteps = 0;
  for (const [jobName, job] of Object.entries(blob?.jobs ?? {})) {
    if (jobName !== "db-blob-sync" && containsSecretExpression(job)) {
      errors.push("DB/Blob secrets must stay inside the guarded DB/Blob job");
    }
    for (const step of job?.steps ?? []) {
      if (!containsSecretExpression(step)) continue;
      blobSecretSteps += 1;
      if (jobName !== "db-blob-sync" || ![blobDetector, blobLive].includes(step)) {
        errors.push(
          "DB/Blob secrets may only reach the credential guard and exact live read-only gate",
        );
      }
    }
  }
  if (blobSecretSteps !== 2) {
    errors.push("DB/Blob workflow must retain exactly two guarded secret-bearing steps");
  }

  const parityEvents = parity?.on;
  if (
    !Array.isArray(parityEvents?.schedule) ||
    !Object.hasOwn(parityEvents ?? {}, "workflow_dispatch")
  ) {
    errors.push("schema-parity workflow must retain both schedule and manual dispatch triggers");
  }
  if (
    !hasExactExpression(parity?.concurrency?.group, "db-schema-parity-scheduled") ||
    parity?.concurrency?.["cancel-in-progress"] !== true
  ) {
    errors.push("scheduled schema parity must cancel overlapping runs");
  }
  const parityJob = parity?.jobs?.["db-schema-parity-scheduled"];
  if (!hasExactExpression(parityJob?.if, TRUSTED_SCHEDULE_OR_MASTER_DISPATCH)) {
    errors.push("scheduled schema parity must allow cron but exclude non-master manual refs");
  }
  if (parityJob?.["timeout-minutes"] !== 20 ||
      parity?.jobs?.["reject-untrusted-manual-ref"]?.["timeout-minutes"] !== 5) {
    errors.push("scheduled schema parity must set job timeouts");
  }
  const parityCheckout = parityJob?.steps?.find((step) => step.uses === "actions/checkout@v7");
  if (
    parityCheckout?.with?.ref !== "master" ||
    parityCheckout?.with?.["persist-credentials"] !== false
  ) {
    errors.push("scheduled schema parity must checkout exact master without persisted credentials");
  }
  errors.push(
    ...evaluateReadOnlyLiveDbJob({
      job: parityJob,
      label: "scheduled schema parity",
      credentialNames: ["POSTGRES_URL_DEV", "POSTGRES_URL_PROD"],
      expectedSteps: [
        {
          run: "npm run db:schema-parity -- --require",
          env: {
            POSTGRES_URL_DEV: "${{ secrets.POSTGRES_URL_DEV }}",
            POSTGRES_URL_PROD: "${{ secrets.POSTGRES_URL_PROD }}",
          },
        },
      ],
    }),
  );
  let paritySecretSteps = 0;
  for (const [jobName, job] of Object.entries(parity?.jobs ?? {})) {
    if (!containsSecretExpression(job)) continue;
    paritySecretSteps += (job.steps ?? []).filter(containsSecretExpression).length;
    if (jobName !== "db-schema-parity-scheduled") {
      errors.push("schema-parity secrets must stay inside the master-guarded job");
    }
    if (containsForbiddenLiveDbWrite(job)) {
      errors.push("scheduled schema parity must not contain live DB write commands");
    }
  }
  if (paritySecretSteps !== 2) {
    errors.push("schema-parity workflow must retain its exact credential guard and live read");
  }

  return errors;
}

export const PROVIDER_LIVE_WORKFLOW = "provider-live.yml";
export const PROVIDER_LIVE_ENVIRONMENT = "provider-live";
const PROVIDER_LIVE_TRUSTED_REF =
  "${{ github.ref == 'refs/heads/preview' || github.ref == 'refs/heads/master' }}";
const PROVIDER_LIVE_REJECT_REF =
  "${{ github.ref != 'refs/heads/preview' && github.ref != 'refs/heads/master' }}";
const PROVIDER_LIVE_PROBE_IF = "${{ !cancelled() && steps.prepare.outcome == 'success' }}";

function environmentName(job) {
  const environment = job?.environment;
  if (typeof environment === "string") return environment;
  if (environment && typeof environment === "object") return String(environment.name ?? "");
  return "";
}

/**
 * Liveprovet med leverantörernas testnycklar (H14). Hemligheter i miljön
 * `provider-live` får bara nås av en manuell körning från preview eller master,
 * med läsrätt, efter Stripe-testlägesgrinden, och varje provsteg bara med sitt
 * eget blocks hemligheter (`PROVIDER_LIVE_SECRETS`). Installation och bygge får
 * inga hemligheter. Inget annat arbetsflöde får använda miljön.
 *
 * @param {{ name: string, source: string }[]} workflowSources
 * @param {Readonly<Record<string, readonly string[]>>} secretsByDossier
 */
export function evaluateProviderLiveWorkflow(workflowSources, secretsByDossier) {
  const errors = [];
  for (const workflow of workflowSources) {
    if (workflow.name === PROVIDER_LIVE_WORKFLOW) continue;
    let document;
    try {
      document = yaml.load(workflow.source);
    } catch {
      continue;
    }
    for (const [jobName, job] of Object.entries(document?.jobs ?? {})) {
      if (environmentName(job) === PROVIDER_LIVE_ENVIRONMENT) {
        errors.push(`${workflow.name} job ${jobName} may not use the provider-live environment`);
      }
    }
  }

  const source = workflowSources.find(({ name }) => name === PROVIDER_LIVE_WORKFLOW)?.source;
  if (source === undefined) return errors;
  let document;
  try {
    document = yaml.load(source);
  } catch (error) {
    return [...errors, `${PROVIDER_LIVE_WORKFLOW} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`];
  }

  if (!isDeepStrictEqual(document?.on, { workflow_dispatch: {} })) {
    errors.push("provider-live may only start by manual workflow_dispatch without inputs");
  }
  if (!isDeepStrictEqual(document?.permissions, { contents: "read" })) {
    errors.push("provider-live workflow permissions must be exactly contents: read");
  }
  if (containsSecretExpression({ ...(document ?? {}), jobs: {} })) {
    errors.push("provider-live may not expose secrets at workflow level");
  }
  const jobNames = Object.keys(document?.jobs ?? {}).sort();
  if (!isDeepStrictEqual(jobNames, ["provider-live", "reject-untrusted-manual-ref"])) {
    errors.push("provider-live must have exactly the reject job and the provider-live job");
  }

  const reject = document?.jobs?.["reject-untrusted-manual-ref"];
  const rejectRuns = (reject?.steps ?? []).map((step) => String(step?.run ?? "").trim());
  if (
    !hasExactExpression(reject?.if, PROVIDER_LIVE_REJECT_REF) ||
    environmentName(reject) !== "" ||
    containsSecretExpression(reject) ||
    !rejectRuns.some((run) => run.endsWith("exit 1"))
  ) {
    errors.push("provider-live must fail visibly before a dispatch outside preview/master reaches secrets");
  }

  const job = document?.jobs?.["provider-live"];
  if (
    !hasExactExpression(job?.if, PROVIDER_LIVE_TRUSTED_REF) ||
    environmentName(job) !== PROVIDER_LIVE_ENVIRONMENT ||
    !isDeepStrictEqual(job?.permissions, { contents: "read" }) ||
    typeof job?.["timeout-minutes"] !== "number" ||
    Object.hasOwn(job ?? {}, "continue-on-error") ||
    containsSecretExpression({ ...(job ?? {}), steps: [] })
  ) {
    errors.push("provider-live job must be ref-guarded, read-only, time-limited and use the provider-live environment without job-level secrets");
  }

  const steps = job?.steps ?? [];
  const guard = steps[0];
  const guardRun = String(guard?.run ?? "");
  if (
    !hasExactEnv(guard?.env, { STRIPE_SECRET_KEY: "${{ secrets.STRIPE_SECRET_KEY }}" }) ||
    guard?.if !== undefined ||
    Object.hasOwn(guard ?? {}, "continue-on-error") ||
    !guardRun.includes("sk_test_*)") ||
    !guardRun.includes("exit 1")
  ) {
    errors.push("provider-live must refuse a non-test Stripe key in its first step");
  }

  for (const step of steps) {
    if (String(step?.uses ?? "").startsWith("actions/checkout@") && step?.with?.["persist-credentials"] !== false) {
      errors.push("provider-live checkout must set persist-credentials: false");
    }
  }

  const probes = new Map();
  for (const [dossierId, names] of Object.entries(secretsByDossier)) {
    const probe = steps.find(
      (step) => String(step?.run ?? "").trim() === `node scripts/dossiers/provider-live.mjs probe ${dossierId}`,
    );
    probes.set(probe, dossierId);
    if (
      !probe ||
      !hasExactExpression(probe.if, PROVIDER_LIVE_PROBE_IF) ||
      Object.hasOwn(probe, "continue-on-error") ||
      !hasExactEnv(probe.env, Object.fromEntries(names.map((name) => [name, `\${{ secrets.${name} }}`])))
    ) {
      errors.push(`provider-live probe for ${dossierId} must run after prepare with exactly its own secrets`);
    }
  }
  for (const step of steps) {
    if (step === guard || probes.has(step) || !containsSecretExpression(step)) continue;
    errors.push(`provider-live step "${step?.name ?? step?.run ?? "?"}" may not read secrets`);
  }
  const prepare = steps.find((step) => step?.id === "prepare");
  if (String(prepare?.run ?? "").trim() !== "node scripts/dossiers/provider-live.mjs prepare") {
    errors.push("provider-live must build the blocks in a secretless prepare step");
  }
  const reportStep = steps.find(
    (step) => String(step?.run ?? "").trim() === "node scripts/dossiers/provider-live.mjs report",
  );
  if (!reportStep || !hasExactExpression(reportStep.if, "${{ always() }}")) {
    errors.push("provider-live must always report, so a skipped probe is red");
  }
  return errors;
}

export function evaluatePolicyFloors(policy) {
  const errors = [];
  const requireValues = (label, actual, floor) => {
    const values = new Set(Array.isArray(actual) ? actual : []);
    for (const required of floor) {
      if (!values.has(required)) errors.push(`${label} security floor missing: ${required}`);
    }
  };

  requireValues("requiredChecks", policy.requiredChecks, POLICY_FLOORS.requiredChecks);
  const ownerFile = (owner) =>
    typeof owner === "string"
      ? owner
      : String(owner?.path ?? "")
          .split("/")
          .at(-1);
  for (const [check, floorOwner] of Object.entries(POLICY_FLOORS.requiredCheckOwners)) {
    if (ownerFile(policy.requiredCheckOwners?.[check]) !== ownerFile(floorOwner)) {
      errors.push(`requiredCheckOwners security floor missing: ${check}=${ownerFile(floorOwner)}`);
    }
  }
  requireValues(
    "ownerReviewPathPrefixes",
    policy.ownerReviewPathPrefixes,
    POLICY_FLOORS.ownerReviewPathPrefixes,
  );
  if (
    policy.review?.requiredCheckWorkflow?.path !==
      POLICY_FLOORS.review.requiredCheckWorkflow.path ||
    policy.review?.requiredCheckWorkflow?.event !== POLICY_FLOORS.review.requiredCheckWorkflow.event
  ) {
    errors.push("review.requiredCheckWorkflow security floor changed");
  }
  requireValues(
    "review.qualifyingCheckPatterns",
    policy.review?.qualifyingCheckPatterns,
    POLICY_FLOORS.review.qualifyingCheckPatterns,
  );
  requireValues(
    "review.securityVetoCheckPatterns",
    policy.review?.securityVetoCheckPatterns,
    POLICY_FLOORS.review.securityVetoCheckPatterns,
  );
  requireValues(
    "review.deploymentCheckNames",
    policy.review?.deploymentCheckNames,
    POLICY_FLOORS.review.deploymentCheckNames,
  );
  const qualifyingPatterns = new Set(
    (policy.review?.qualifyingCheckPatterns ?? []).map((pattern) => pattern.toLowerCase()),
  );
  for (const vetoPattern of policy.review?.securityVetoCheckPatterns ?? []) {
    if (qualifyingPatterns.has(vetoPattern.toLowerCase())) {
      errors.push(`security veto pattern must not qualify as review receipt: ${vetoPattern}`);
    }
  }
  for (const [profile, floor] of Object.entries(POLICY_FLOORS.verificationProfiles)) {
    requireValues(`verificationProfiles.${profile}`, policy.verificationProfiles?.[profile], floor);
  }
  for (const [group, floor] of Object.entries(POLICY_FLOORS.pathGroups)) {
    requireValues(`pathGroups.${group}`, policy.pathGroups?.[group], floor);
  }
  requireValues("protectedPaths", policy.protectedPaths, POLICY_FLOORS.protectedPaths);
  requireValues(
    "immutableRemoteBranchPatterns",
    policy.immutableRemoteBranchPatterns,
    POLICY_FLOORS.immutableRemoteBranchPatterns,
  );
  requireValues(
    "protectedBranchPatterns",
    policy.protectedBranchPatterns,
    POLICY_FLOORS.protectedBranchPatterns,
  );

  const allowedExemptActors = new Set(
    POLICY_FLOORS.branchPrefixExemptActors.map((actor) => actor.toLowerCase()),
  );
  for (const actor of policy.branchPrefixExemptActors ?? []) {
    if (!allowedExemptActors.has(String(actor).toLowerCase())) {
      errors.push(`branchPrefixExemptActors contains non-approved actor: ${actor}`);
    }
  }
  return errors;
}

/** @param {any} policy @param {Record<string, string | undefined>} [env] */
export function evaluateCiBranch(policy, env = process.env) {
  const event = (env.GITHUB_EVENT_NAME ?? "").trim();
  if (env.GITHUB_ACTIONS !== "true" || !["pull_request", "pull_request_target"].includes(event)) {
    return null;
  }

  const prefixes = policy.allowedBranchPrefixes ?? [];
  if (prefixes.length === 0) return null;

  const actor = (env.GITHUB_ACTOR ?? "").trim().toLowerCase();
  const exemptActors = new Set(
    (policy.branchPrefixExemptActors ?? []).map((login) => login.toLowerCase()),
  );
  if (actor && exemptActors.has(actor)) return null;

  const base = (env.GITHUB_BASE_REF ?? "").trim();
  if (base && base !== policy.trunk) return null;

  const branch = (env.GITHUB_HEAD_REF ?? "").trim();
  if (!branch) return "CI branch policy saknar GITHUB_HEAD_REF för pull request";
  if (!prefixes.some((prefix) => branch.startsWith(prefix))) {
    return `PR-branch \"${branch}\" saknar tillåtet prefix (${prefixes.join(", ")})`;
  }
  return null;
}

export function evaluateWorkflowContract(root = REPO_ROOT, env = process.env) {
  const errors = [];
  const policy = json(root, "config/agent-workflow.json");
  const schema = json(root, "docs/schemas/strict/agent-workflow.schema.json");
  const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema);
  if (!validate(policy)) {
    for (const error of validate.errors ?? []) {
      errors.push(`agent-workflow schema: ${error.instancePath || "/"} ${error.message}`);
    }
  }
  errors.push(...evaluatePolicyFloors(policy));
  for (const check of policy.requiredChecks ?? []) {
    if (!policy.requiredCheckOwners?.[check]) {
      errors.push(`required check ${check} missing requiredCheckOwners entry`);
    }
  }
  for (const [check, owner] of Object.entries(policy.requiredCheckOwners ?? {})) {
    if (!(policy.requiredChecks ?? []).includes(check)) {
      errors.push(`requiredCheckOwners has unused check ${check}`);
    }
    const file =
      typeof owner === "string"
        ? owner
        : String(owner?.path ?? "")
            .split("/")
            .at(-1);
    if (!file || !existsSync(resolve(root, ".github/workflows", file))) {
      errors.push(`requiredCheckOwners ${check} points at missing workflow ${file}`);
    }
  }
  if (typeof policy.directMaster?.allowed !== "boolean") {
    errors.push("directMaster.allowed must be a boolean");
  }
  const ciBranchError = evaluateCiBranch(policy, env);
  if (ciBranchError) errors.push(ciBranchError);

  const pkg = json(root, "package.json");
  const commands = new Set(Object.values(policy.verificationProfiles).flat());
  for (const command of commands) {
    if (!pkg.scripts?.[command])
      errors.push(`verification command missing in package.json: ${command}`);
  }
  const schemas = json(root, "config/control-plane/schema-registry.json").entries;
  const policies = json(root, "config/control-plane/policy-registry.json").entries;
  if (!schemas.some((entry) => entry.id === "agent-workflow-schema")) {
    errors.push("control-plane missing agent-workflow-schema");
  }
  for (const id of ["agent-context-policy", "agent-workflow-policy"]) {
    if (!policies.some((entry) => entry.id === id)) errors.push(`control-plane missing ${id}`);
  }

  const backlogValidator = read(root, "scripts/dev/check-bug-backlog.mjs");
  errors.push(...evaluateRetiredBugIdFloor(backlogValidator));

  // Historical reviews live in GitHub/Git, not a second executable reviewer.
  const retiredReviewer = resolve(root, "scripts/pr-review");
  if (existsSync(retiredReviewer) && readdirSync(retiredReviewer).some((name) => /\.(?:mjs|ts)$/u.test(name)))
    errors.push("retired API reviewer source must not return; use independent Buggpass");
  if (json(root, "config/ai_models/manifest.json").workloads.some((item) => item.id === "github_pr_reviewer"))
    errors.push("retired github_pr_reviewer workload must not remain in the active model manifest");

  const workflowSources = readdirSync(resolve(root, ".github/workflows"))
    .filter((name) => /\.ya?ml$/u.test(name))
    .map((name) => ({ name, source: read(root, `.github/workflows/${name}`) }));
  errors.push(...evaluateRetiredApiReviewWorkflows(workflowSources));
  errors.push(...evaluateReservedWorkflowCheckNames(workflowSources, policy));
  errors.push(...evaluatePrHeadWorkflowPermissions(workflowSources));
  errors.push(...evaluateCheckWriteGrants(workflowSources));
  errors.push(...evaluatePullRequestTargetWorkflows(workflowSources));
  errors.push(
    ...evaluatePrBaseGuardWorkflow(
      workflowSources.find(({ name }) => name === "pr-base-guard.yml")?.source,
    ),
  );
  for (const workflow of workflowSources) {
    let events = new Set();
    try {
      events = workflowEvents(yaml.load(workflow.source));
    } catch {
      continue;
    }
    if (events.has("pull_request_review") || events.has("pull_request_review_comment")) {
      errors.push(
        `${workflow.name} must not run PR-head code from review events`,
      );
    }
  }
  const dependabotWorkflow =
    workflowSources.find(({ name }) => name === "dependabot-automerge.yml")?.source ?? "";
  const dependabotDisarmIndex = dependabotWorkflow.indexOf(
    "Disarm previous request before validating a new head",
  );
  const dependabotValidateIndex = dependabotWorkflow.indexOf(
    "Validate patch contents without executing PR code",
  );
  const dependabotPolicy = json(root, "config/dependabot-automerge.json");
  if (
    dependabotPolicy.schemaVersion !== 1 ||
    dependabotPolicy.baseBranch !== policy.deliveryBranch ||
    !isDeepStrictEqual(
      [...(dependabotPolicy.allowedFiles ?? [])].sort(),
      [...POLICY_FLOORS.dependabotAutoMerge.allowedFiles].sort(),
    ) ||
    !isDeepStrictEqual(
      [...(dependabotPolicy.allowedPackages ?? [])].sort(),
      [...POLICY_FLOORS.dependabotAutoMerge.allowedPackages].sort(),
    )
  ) {
    errors.push("Dependabot auto-merge policy differs from the reviewed allowlist floor");
  }
  let dependabotEvents = new Set();
  try {
    dependabotEvents = workflowEvents(yaml.load(dependabotWorkflow));
  } catch {
    // Den generella YAML-valideringen ovan rapporterar det exakta parse-felet.
  }
  if (
    !dependabotEvents.has("pull_request_target") ||
    !dependabotEvents.has("workflow_run") ||
    dependabotEvents.size !== 2 ||
    dependabotEvents.has("pull_request") ||
    !dependabotWorkflow.includes("auto_merge_enabled") ||
    !dependabotWorkflow.includes("node scripts/ci/dependabot-automerge.mjs") ||
    !dependabotWorkflow.includes("secrets.DEPENDABOT_AUTOMERGE_TOKEN") ||
    dependabotWorkflow.includes("secrets.GITHUB_TOKEN") ||
    !dependabotWorkflow.includes(
      "DEPENDABOT_AUTOMERGE_TOKEN saknas; controllern skriver inget.",
    ) ||
    !dependabotWorkflow.includes("github.event.action == 'synchronize'") ||
    !dependabotWorkflow.includes("github.actor != 'dependabot[bot]'") ||
    !dependabotWorkflow.includes("workflows: [CI]") ||
    !dependabotWorkflow.includes("queue: max") ||
    !dependabotWorkflow.includes("cancel-in-progress: false") ||
    !dependabotWorkflow.includes("github.event.workflow_run.conclusion == 'success'") ||
    !dependabotWorkflow.includes("listPullRequestsAssociatedWithCommit") ||
    !dependabotWorkflow.includes("pr.head.sha === expectedHead") ||
    !dependabotWorkflow.includes('"$current_base" != "$BASE_SHA"') ||
    dependabotDisarmIndex < 0 ||
    dependabotValidateIndex < 0 ||
    dependabotDisarmIndex > dependabotValidateIndex ||
    !dependabotWorkflow.includes("gh pr merge \"$PR_URL\" --auto --merge --match-head-commit \"$HEAD_SHA\"") ||
    !dependabotWorkflow.includes("gh pr merge \"$PR_URL\" --disable-auto") ||
    !dependabotWorkflow.includes("if: always()") ||
    !dependabotWorkflow.includes("steps.auth.outputs.available == 'true'") ||
    !dependabotWorkflow.includes("steps.validate.outcome == 'success'") ||
    dependabotWorkflow.includes("gh label create") ||
    dependabotWorkflow.includes("gh pr edit") ||
    !dependabotWorkflow.includes("github.event.pull_request.user.login == 'dependabot[bot]'") ||
    !dependabotWorkflow.includes(
      "github.event.pull_request.head.repo.full_name == github.repository",
    )
  ) {
    errors.push(
      "Dependabot auto-merge must run trusted default-branch code, validate content and use native auto-merge",
    );
  }
  // Grenfiltret sparar ett jobb per CI-körning men förutsätter Dependabots
  // standardgrennamn (`dependabot/<ekosystem>/...`).
  if (
    !dependabotWorkflow.includes("startsWith(github.event.workflow_run.head_branch, 'dependabot/')") ||
    read(root, ".github/dependabot.yml").includes("pull-request-branch-name")
  ) {
    errors.push(
      "Dependabot controller must skip non-Dependabot CI runs and keep Dependabot's default branch names",
    );
  }
  errors.push(...evaluateTrustedControllerImportGraph(root));
  errors.push(...evaluateTrustedControllerPermissions(dependabotWorkflow));
  errors.push(...evaluateWorkflowCheckouts(dependabotWorkflow, {
    label: "Dependabot controller",
    trustedDefaultBranch: true,
  }));
  const codeowners = read(root, ".github/CODEOWNERS");
  if (!codeowners.includes("/config/control-plane/schema-registry.json @Jakeminator123")) {
    errors.push("CODEOWNERS must cover the owner-reviewed control-plane schema registry");
  }

  const ci = read(root, ".github/workflows/ci.yml");
  const dbBlobSync = read(root, ".github/workflows/db-blob-sync-check.yml");
  const dbSchemaParity = read(root, ".github/workflows/db-schema-parity.yml");
  const dossierAcceptance = read(root, ".github/workflows/dossier-acceptance.yml");
  errors.push(...evaluateCiScopeWorkflow(ci, pkg.scripts));
  errors.push(...evaluateDossierAcceptanceWorkflow(dossierAcceptance));
  errors.push(...evaluateSecretWorkflowDispatches(dbBlobSync, dbSchemaParity));
  errors.push(...evaluateProviderLiveWorkflow(workflowSources, PROVIDER_LIVE_SECRETS));
  if (!ci.includes("workflow_dispatch: {}") || !dbBlobSync.includes("workflow_dispatch: {}")) {
    errors.push("post-merge CI and DB/blob verification must remain workflow-dispatchable");
  }
  if (!/^permissions:\s*\n\s+contents:\s+read\s*\n\s+pull-requests:\s+read\s*$/mu.test(ci)) {
    errors.push("PR-head CI must have only read access to contents and pull requests");
  }
  errors.push(...evaluateWorkflowCheckouts(ci, { label: "PR-head CI" }));
  const allWorkflowJobs = `${ci}\n${dossierAcceptance}`;
  for (const check of policy.requiredChecks) {
    if (!new RegExp(`^  ${escapeRegExp(check)}:`, "m").test(allWorkflowJobs)) {
      errors.push(`required check has no workflow job: ${check}`);
    }
  }
  for (const job of ["quality-core", "quality-contracts", "quality"]) {
    if (!new RegExp(`^  ${job}:`, "m").test(ci)) errors.push(`CI missing ${job} job`);
  }
  const deadCodeJob = workflowJob(ci, "dead-code");
  if (!deadCodeJob) errors.push("CI missing dead-code job");
  const previewHostJob = workflowJob(ci, "preview-host-guards");
  if (
    !previewHostJob ||
    !/working-directory: preview-host[\s\S]*?run: npm ci --no-audit --no-fund/.test(
      previewHostJob,
    ) ||
    !String(pkg.scripts?.["preview-host:verify"] ?? "").startsWith("npm --prefix preview-host ci ")
  ) {
    errors.push("preview-host verification must use its tracked lockfile through npm ci");
  }

  const gitRule = read(root, ".cursor/rules/git.mdc");
  if (!gitRule.includes("config/agent-workflow.json")) {
    errors.push("git.mdc must route workflow values to config/agent-workflow.json");
  }
  if (!/force-push/i.test(gitRule)) errors.push("git.mdc must explicitly forbid force-push");
  const mergeRule = read(root, ".cursor/rules/pr-merge.mdc");
  if (!mergeRule.includes("config/agent-workflow.json")) {
    errors.push("pr-merge.mdc must route canonical checks to config/agent-workflow.json");
  }
  const agentEntry = read(root, "AGENTS.md");
  const workflowRule = read(root, ".cursor/rules/workflow.mdc");
  const prWorkflow = read(root, ".agents/skills/pr-workflow/SKILL.md");
  for (const [name, source] of [
    ["AGENTS.md", agentEntry],
    ["pr-workflow skill", prWorkflow],
    ["workflow.mdc", workflowRule],
  ]) {
    if (
      !source.includes("npm run verify:pr -- --plan") ||
      !/(?:GitHub Actions|\bCI\b)/u.test(source) ||
      !/rikt(?:ade kontroller|at)/iu.test(source)
    ) {
      errors.push(`${name} must assign local planning/targeted checks and full verification to CI`);
    }
    if (/`npm run verify:pr` före push|efter ny head-SHA:\s*kör lokal verifiering/iu.test(source)) {
      errors.push(`${name} must not require a bare full local verify:pr run for every push or SHA`);
    }
  }
  if (!mergeRule.includes("required GitHub-checks") || /Kör `npm run verify:pr`/u.test(mergeRule)) {
    errors.push(
      "pr-merge.mdc must use current-head GitHub checks instead of a bare local full run",
    );
  }

  const hooks = json(root, ".cursor/hooks.json");
  const beforeShell = hooks.hooks?.beforeShellExecution ?? [];
  const commitGuard = beforeShell.find((hook) => /commit-guard\.mjs$/.test(hook.command));
  if (!commitGuard || commitGuard.failClosed !== true) {
    errors.push("Cursor commit guard must use shared impact logic and fail closed");
  }
  const worktreeGuard = beforeShell.find((hook) => /worktree-force-guard\.mjs$/.test(hook.command));
  if (!worktreeGuard || worktreeGuard.failClosed !== true) {
    errors.push("Cursor worktree removal guard must fail closed");
  }
  // `.cursor/mcp.json` left `.cursorignore` on an owner decision (2026-09-11)
  // that rests on this hook existing: it denies a Read only when the file
  // actually carries a secret-shaped field. Remove the hook and the file is
  // readable unconditionally — the decision's premise is gone. Pin it here.
  // It must stay fail-OPEN: it runs on every Read, and a crash that blocked
  // every file in the editor would be far worse than the leak it prevents.
  const beforeRead = hooks.hooks?.beforeReadFile ?? [];
  const mcpReadGuard = beforeRead.find((hook) => /mcp-secret-read-guard\.mjs$/.test(hook.command));
  if (!mcpReadGuard || mcpReadGuard.matcher !== "Read") {
    errors.push("Cursor beforeReadFile must run mcp-secret-read-guard.mjs with matcher Read");
  } else if (mcpReadGuard.failClosed === true) {
    errors.push("mcp-secret-read-guard must fail open — it runs on every Read");
  }
  if (!existsSync(resolve(root, ".github/pull_request_template.md"))) {
    errors.push("missing pull request template");
  } else {
    const template = read(root, ".github/pull_request_template.md");
    if (!template.includes("npm run verify:pr -- --plan")) {
      errors.push("pull request template must require the local verify:pr plan");
    }
    if (/^- \[ \] `npm run verify:pr`\s*$/mu.test(template)) {
      errors.push("pull request template must not require a bare full local verify:pr run");
    }
    if (!template.includes("Körda riktade kontroller")) {
      errors.push("pull request template must record targeted local checks");
    }
    if (!template.includes("aktuell head-SHA")) {
      errors.push("pull request template must require GitHub checks for the current head SHA");
    }
  }
  const hookInstaller = read(root, "scripts/dev/install-git-hooks.mjs");
  errors.push(...evaluateHotfixDeliveryContract(hookInstaller, pkg.scripts));
  if (
    !hookInstaller.includes('"pre-push"') ||
    !hookInstaller.includes("npm run verify:pr -- --plan")
  ) {
    errors.push("managed git hooks must install the fail-closed verify:pr --plan pre-push gate");
  }
  if (commitGuard?.matcher === ".*" || worktreeGuard?.matcher === ".*") {
    errors.push("Cursor shell guards must not match every command");
  }
  if (!String(pkg.scripts?.["backoffice:test"] ?? "").includes("assert-git-checkout-unchanged")) {
    errors.push("backoffice:test must wrap the suite in the checkout-isolation guard");
  }
  if (!hookInstaller.includes("refs/heads/*BRA*|refs/heads/rescue/*")) {
    errors.push("managed pre-push must reject every update to immutable backup branches");
  }
  if (
    !hookInstaller.includes("git status --porcelain --untracked-files=normal") ||
    !hookInstaller.includes("existingVersion > desiredVersion") ||
    !hookInstaller.includes("SAJTMASKIN_PROVEN_REMOTE_DELETE_SHA")
  ) {
    errors.push(
      "managed pre-push must bind clean HEAD, block hook downgrades and proof-gate remote delete",
    );
  }
  if (!prWorkflow.includes("npm run hooks:install")) {
    errors.push("canonical PR workflow must install the managed local hooks");
  }
  if (
    !prWorkflow.includes("rapporteras som `FRI`") ||
    prWorkflow.indexOf("npm run tidy`") > prWorkflow.indexOf("npm run worktree:remove")
  ) {
    errors.push("canonical cleanup must require tidy FRI proof before worktree removal");
  }
  const worktreeWrapper = read(root, "scripts/cursor/worktree.mjs");
  if (
    !worktreeWrapper.includes("classifyRemovalLifecycle") ||
    !worktreeWrapper.includes("lifecycle.openHeads.has(branch)") ||
    !worktreeWrapper.includes("SAJTMASKIN_DISCARD_REASON")
  ) {
    errors.push("worktree removal wrapper must recompute PR/merge lifecycle fail-closed");
  }
  if (
    !worktreeWrapper.includes('const source = join(mainWorktree, ".cursor", "mcp.json.example")') ||
    worktreeWrapper.includes('const live = join(mainWorktree, ".cursor", "mcp.json")')
  ) {
    errors.push("worktree setup must seed MCP only from the tracked public example");
  }
  const worktreeIncludeEntries = read(root, ".worktreeinclude")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  const sensitiveWorktreeIncludes = worktreeIncludeEntries.filter((entry) =>
    /(^|[\\/])\.env($|[.\\/])|(^|[\\/])mcp\.json$|secret|credential|token/iu.test(entry),
  );
  if (sensitiveWorktreeIncludes.length > 0) {
    errors.push(
      `.worktreeinclude must not copy machine-local secrets: ${sensitiveWorktreeIncludes.join(", ")}`,
    );
  }
  const codexConfig = read(root, ".codex/config.toml");
  // Preserve the owner's project approval policy. It does not promise a prompt
  // before every command; host-managed session policy may override these defaults.
  if (!/^approval_policy\s*=\s*"on-request"\s*$/mu.test(codexConfig)) {
    errors.push('project Codex must keep approval_policy = "on-request" as the human gate');
  }
  // The other two are the owner's to choose, so pinning a value here would just
  // go stale. What must not drift is the pair: a permission the config grants
  // and the README still describes as something safer. That is the failure this
  // check caught in practice, so assert coherence instead of a fixed value.
  const codexReadme = read(root, ".codex/README.md");
  for (const key of ["sandbox_mode", "web_search"]) {
    const declared = new RegExp(`^${key}\\s*=\\s*"([^"]+)"\\s*$`, "mu").exec(codexConfig)?.[1];
    if (!declared) {
      errors.push(`.codex/config.toml must declare ${key} explicitly`);
      continue;
    }
    if (!codexReadme.includes(`${key} = "${declared}"`)) {
      errors.push(
        `.codex/README.md must document ${key} = "${declared}" from .codex/config.toml in the same change`,
      );
    }
  }
  const tidySource = read(root, "scripts/dev/tidy.mjs");
  if (!tidySource.includes("config/agent-workflow.json") || tidySource.includes("SKYDDADE = [")) {
    errors.push("tidy protected branch patterns must come from central workflow policy");
  }
  const gitignore = read(root, ".gitignore");
  if (!gitignore.includes("!.agents/skills/pr-workflow/**")) {
    errors.push(".gitignore must publish the canonical pr-workflow skill to fresh clones");
  }
  if (!gitignore.split(/\r?\n/u).includes(".cursor/worktrees/")) {
    errors.push(".gitignore must ignore nested Cursor worktrees under .cursor/");
  }
  if (!read(root, ".cursorignore").split(/\r?\n/u).includes(".cursor/worktrees/")) {
    errors.push(".cursorignore must block reads of nested .cursor/worktrees");
  }

  return { errors, policy };
}

function main() {
  const { errors, policy } = evaluateWorkflowContract();
  if (errors.length > 0) {
    for (const error of errors) console.error(`[workflow-contract] ${error}`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `[workflow-contract] OK — trunk=${policy.trunk}, checks=${policy.requiredChecks.join(",")}`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

