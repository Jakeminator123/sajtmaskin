#!/usr/bin/env node
/**
 * Sätter commit-statusen `buggranskning`: den gröna/röda knappen för extern
 * buggranskning före merge. Arbetsgång och regler: docs/buggranskning.md.
 *
 * Skriptet granskar ingenting själv. Det publicerar resultatet av en redan gjord
 * oberoende granskning mot exakt en commit-SHA via GitHub REST
 * (POST /repos/{owner}/{repo}/statuses/{sha}). Inga beroenden utöver Node.
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const STATUS_CONTEXT = "buggranskning";
export const STATUS_STATES = Object.freeze(["success", "failure", "pending"]);
export const DESCRIPTION_MAX_CHARS = 140;
export const REVIEWER_MAX_CHARS = 60;
export const DEFAULT_REPOSITORY = "Jakeminator123/sajtmaskin";
export const DEFAULT_API_BASE = "https://api.github.com";
/**
 * Minsta ålder på en PR innan den får grönt (pr-merge.mdc punkt 6, ägarbeslut
 * 2026-12-12): Grokbottens automatiska granskning ska hinna komma först.
 */
export const MIN_PR_AGE_MS = 3 * 60_000;
/** Så märker Grokbotten sina fynd i PR-kommentarer. */
export const GROKBOT_COMMENT_MARKER = "[SAJTMASKIN]";

const SHA_PATTERN = /^[0-9a-f]{40}$/u;
const PR_PATTERN = /^[1-9][0-9]{0,8}$/u;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const DEFAULT_SUMMARIES = Object.freeze({
  success: "inga blockerande fynd",
  pending: "granskning pågår",
});

export const USAGE = `Sätter commit-statusen "${STATUS_CONTEXT}" (docs/buggranskning.md).

  npm run review:status -- --pr <nr> --sha <granskad SHA> --state success --reviewer "<modell/agent>" [--summary "<text>"] [--url <länk>]
  npm run review:status -- --pr <nr> --state failure --reviewer "<modell/agent>" --summary "<största fyndet, fil:rad>"
  npm run review:status -- --pr <nr> --state pending [--summary "<text>"]

Flaggor:
  --pr <nr>          PR-nummer; hämtar PR:ens aktuella head-SHA
  --sha <sha>        full commit-SHA (40 tecken). Med --pr måste den vara PR:ens head
  --state <state>    success | failure | pending (success kräver --sha)
  --reviewer <namn>  granskaren (modell/agent); krävs för success och failure
  --summary <text>   kort sammanfattning; krävs för failure
  --url <länk>       valfri länk till granskningsrapporten (target_url)
  --repo <ägare/repo> standard: GITHUB_REPOSITORY eller ${DEFAULT_REPOSITORY}
  --dry-run          visar anropet utan att skriva något
  -h, --help         visar denna hjälp

Med --pr vägras success på en PR som är yngre än 3 min, och PR:ens
${GROKBOT_COMMENT_MARKER}-inlägg (Grokbottens fynd: kommentar, review eller kodrad) listas.
Varje fynd ska vara prövat mot koden före merge: rättat, eller avfärdat med
bevis. Att listan är tom är inget klartecken; läs också botens PR-<nr>.txt.

Token: GITHUB_TOKEN eller GH_TOKEN, annars \`gh auth token\`.`;

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

const OPTIONS = Object.freeze({
  pr: { type: "string" },
  sha: { type: "string" },
  state: { type: "string" },
  summary: { type: "string" },
  reviewer: { type: "string" },
  url: { type: "string" },
  repo: { type: "string" },
  "dry-run": { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
});

/** Slår ihop blanktecken och radbrytningar till ett mellanslag. */
function collapse(value) {
  return String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
}

function charLength(value) {
  return Array.from(value).length;
}

/**
 * Trunkerar till högst `max` tecken (kodpunkter) med avslutande ellips, så att
 * GitHubs gräns för statusbeskrivningen aldrig ger 422.
 *
 * @param {string} text
 * @param {number} [max]
 */
export function truncateDescription(text, max = DESCRIPTION_MAX_CHARS) {
  const normalized = collapse(text);
  const chars = Array.from(normalized);
  if (chars.length <= max) return normalized;
  return `${chars
    .slice(0, max - 1)
    .join("")
    .trimEnd()}…`;
}

/**
 * @param {{ state: string, reviewer?: string, summary?: string }} input
 */
export function buildDescription({ state, reviewer = "", summary = "" }) {
  const text = collapse(summary) || DEFAULT_SUMMARIES[state] || "";
  const who = collapse(reviewer);
  return truncateDescription(who ? `${who}: ${text}` : text);
}

function parsePrNumber(value) {
  const text = String(value).trim().replace(/^#/u, "");
  if (!PR_PATTERN.test(text)) throw new UsageError(`--pr måste vara ett PR-nummer (fick "${value}")`);
  return Number(text);
}

function parseSha(value) {
  const text = String(value).trim().toLowerCase();
  if (!SHA_PATTERN.test(text)) {
    throw new UsageError(`--sha måste vara en full commit-SHA med 40 hextecken (fick "${value}")`);
  }
  return text;
}

function parseTargetUrl(value) {
  const text = String(value).trim();
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new UsageError(`--url är ingen giltig URL (fick "${value}")`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new UsageError(`--url måste börja med https:// eller http:// (fick "${value}")`);
  }
  return url.href;
}

function parseRepository(value) {
  const text = String(value ?? "").trim();
  if (!REPOSITORY_PATTERN.test(text)) {
    throw new UsageError(`--repo måste ha formen ägare/repo (fick "${value}")`);
  }
  return text;
}

/**
 * @typedef {{
 *   help: false,
 *   pr: number | null,
 *   sha: string | null,
 *   state: "success" | "failure" | "pending",
 *   reviewer: string,
 *   summary: string,
 *   targetUrl: string | null,
 *   repository: string,
 *   dryRun: boolean,
 *   description: string,
 * }} StatusOptions
 */

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ help: true } | StatusOptions}
 */
export function parseCliArgs(argv, env = process.env) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: OPTIONS,
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    throw new UsageError(
      `ogiltigt argument: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (values.help === true) return { help: true };

  const rawState = collapse(values.state).toLowerCase();
  if (!STATUS_STATES.includes(rawState)) {
    throw new UsageError(
      `--state måste vara ${STATUS_STATES.join(" | ")} (fick "${values.state ?? ""}")`,
    );
  }
  const state = /** @type {"success" | "failure" | "pending"} */ (rawState);
  const pr = values.pr === undefined ? null : parsePrNumber(values.pr);
  const sha = values.sha === undefined ? null : parseSha(values.sha);
  if (pr === null && sha === null) {
    throw new UsageError("ange --pr <nummer> eller --sha <full commit-SHA>");
  }
  if (state === "success" && sha === null) {
    throw new UsageError(
      "success kräver --sha med exakt den granskade commit-SHA:n; med --pr kontrolleras att den fortfarande är PR:ens head",
    );
  }
  const reviewer = collapse(values.reviewer);
  if (state !== "pending" && !reviewer) {
    throw new UsageError(`${state} kräver --reviewer "<modell/agent>" som gjorde granskningen`);
  }
  if (charLength(reviewer) > REVIEWER_MAX_CHARS) {
    throw new UsageError(`--reviewer får vara högst ${REVIEWER_MAX_CHARS} tecken`);
  }
  const summary = collapse(values.summary);
  if (state === "failure" && !summary) {
    throw new UsageError("failure kräver --summary med största fyndet (gärna fil:rad)");
  }

  return {
    help: false,
    pr,
    sha,
    state,
    reviewer,
    summary,
    targetUrl: values.url === undefined ? null : parseTargetUrl(values.url),
    repository: parseRepository(values.repo ?? env.GITHUB_REPOSITORY ?? DEFAULT_REPOSITORY),
    dryRun: values["dry-run"] === true,
    description: buildDescription({ state, reviewer, summary }),
  };
}

/**
 * @param {{ state: string, description: string, targetUrl: string | null }} options
 */
export function buildStatusBody({ state, description, targetUrl }) {
  /** @type {{ state: string, context: string, description: string, target_url?: string }} */
  const body = { state, context: STATUS_CONTEXT, description };
  if (targetUrl) body.target_url = targetUrl;
  return body;
}

function defaultRunGh(args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15_000,
    windowsHide: true,
  });
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @param {(args: string[]) => string} [runGh]
 * @returns {{ token: string, source: string } | null}
 */
export function resolveToken(env = process.env, runGh = defaultRunGh) {
  for (const name of ["GITHUB_TOKEN", "GH_TOKEN"]) {
    const value = String(env[name] ?? "").trim();
    if (value) return { token: value, source: name };
  }
  try {
    const value = String(runGh(["auth", "token"]) ?? "").trim();
    if (value) return { token: value, source: "gh auth token" };
  } catch {
    // gh saknas eller är inte inloggat; anroparen ger ett tydligt fel.
  }
  return null;
}

function statusHint(status) {
  if (status === 401) return " (tokenen är ogiltig eller utgången; kör gh auth login)";
  if (status === 403 || status === 404) {
    return " (tokenen saknar skrivrätt till commit-statusar, eller fel repo/SHA)";
  }
  if (status === 422) return " (GitHub avvisade SHA:n eller fälten)";
  return "";
}

/**
 * @param {{
 *   fetchImpl: typeof fetch,
 *   apiBase: string,
 *   token?: string,
 *   method: "GET" | "POST",
 *   path: string,
 *   body?: unknown,
 * }} request
 */
async function githubRequest({ fetchImpl, apiBase, token, method, path, body }) {
  /** @type {Record<string, string>} */
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "sajtmaskin-review-status",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetchImpl(`${apiBase}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    throw new Error(
      `nätverksfel mot GitHub (${method} ${path}): ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const detail = typeof data?.message === "string" ? `: ${data.message}` : "";
    throw new Error(
      `GitHub svarade ${response.status} på ${method} ${path}${detail}${statusHint(response.status)}`,
    );
  }
  return data;
}

/**
 * Hämtar PR:ens head när --pr används och vägrar en granskad SHA som inte
 * längre är head: en ny push kräver en ny granskning.
 *
 * @param {{ pr: number | null, sha: string | null, repository: string }} options
 * @param {(method: "GET", path: string) => Promise<any>} request
 */
export async function resolveTargetSha(options, request) {
  if (options.pr === null) return { sha: /** @type {string} */ (options.sha), pr: null };
  const pull = await request("GET", `/repos/${options.repository}/pulls/${options.pr}`);
  const head = String(pull?.head?.sha ?? "").toLowerCase();
  if (!SHA_PATTERN.test(head)) {
    throw new Error(`PR #${options.pr}: GitHub returnerade ingen head-SHA`);
  }
  if (pull.state !== "open") {
    throw new Error(`PR #${options.pr} är ${pull.state ?? "okänd"}, inte öppen`);
  }
  if (options.sha !== null && options.sha !== head) {
    throw new Error(
      `PR #${options.pr} har head ${head}, inte den granskade ${options.sha}. En ny push kräver ny granskning.`,
    );
  }
  return {
    sha: head,
    pr: {
      number: options.pr,
      baseRef: String(pull.base?.ref ?? ""),
      url: String(pull.html_url ?? ""),
      createdAt: String(pull.created_at ?? ""),
    },
  };
}

/**
 * Vägrar grönt på en PR som är yngre än MIN_PR_AGE_MS. Okänd skapandetid är
 * ett fel, inte ett godkännande.
 *
 * @param {{ number: number, createdAt: string }} pr
 * @param {number} nowMs
 */
export function assertPrOldEnough(pr, nowMs) {
  const createdMs = Date.parse(pr.createdAt);
  if (Number.isNaN(createdMs)) {
    throw new Error(
      `PR #${pr.number}: GitHub returnerade ingen skapandetid, så PR:ens ålder kan inte kontrolleras`,
    );
  }
  const waitMs = createdMs + MIN_PR_AGE_MS - nowMs;
  if (waitMs > 0) {
    const ageSeconds = Math.max(0, Math.floor((nowMs - createdMs) / 1000));
    throw new Error(
      `PR #${pr.number} skapades för ${ageSeconds} s sedan. Vänta ${Math.ceil(waitMs / 1000)} s till: ` +
        "ingen PR får grönt förrän 3 min efter att den skapades, så att Grokbottens granskning hinner komma (pr-merge.mdc punkt 6).",
    );
  }
}

const LIST_PAGE_SIZE = 100;
const LIST_MAX_PAGES = 10;

/**
 * Läser en GitHub-lista sida för sida. Listorna nedan går inte att sortera med
 * nyast först, så alla sidor läses, upp till LIST_MAX_PAGES.
 *
 * @param {(method: "GET", path: string) => Promise<any>} request
 * @param {string} path
 * @returns {Promise<{ items: any[], truncated: boolean }>}
 */
async function listAllPages(request, path) {
  const items = [];
  for (let page = 1; page <= LIST_MAX_PAGES; page += 1) {
    const batch = await request("GET", `${path}?per_page=${LIST_PAGE_SIZE}&page=${page}`);
    if (!Array.isArray(batch)) throw new Error(`GitHub returnerade ingen lista för ${path}`);
    items.push(...batch);
    if (batch.length < LIST_PAGE_SIZE) return { items, truncated: false };
  }
  return { items, truncated: true };
}

/**
 * Länkar till PR:ens inlägg med Grokbottens märke. Boten skriver ibland en
 * vanlig PR-kommentar, ibland en review med kommentarer på kodrader, så alla
 * tre ställena läses. Skriptet listar bara; den som granskar bedömer fynden.
 *
 * @param {{ pr: number, repository: string }} options
 * @param {(method: "GET", path: string) => Promise<any>} request
 * @returns {Promise<{ urls: string[], truncated: boolean }>}
 */
export async function listGrokbotFindings(options, request) {
  const base = `/repos/${options.repository}`;
  const sources = [
    `${base}/issues/${options.pr}/comments`,
    `${base}/pulls/${options.pr}/reviews`,
    `${base}/pulls/${options.pr}/comments`,
  ];
  /** @type {string[]} */
  const urls = [];
  let truncated = false;
  for (const path of sources) {
    const result = await listAllPages(request, path);
    truncated = truncated || result.truncated;
    for (const item of result.items) {
      if (String(item?.body ?? "").includes(GROKBOT_COMMENT_MARKER)) {
        urls.push(String(item?.html_url ?? ""));
      }
    }
  }
  return { urls, truncated };
}

/**
 * @param {string[]} argv
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   fetchImpl?: typeof fetch,
 *   runGh?: (args: string[]) => string,
 *   log?: (message: string) => void,
 *   now?: () => number,
 * }} [deps]
 */
export async function run(argv, deps = {}) {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const runGh = deps.runGh ?? defaultRunGh;
  const log = deps.log ?? console.log;
  const now = deps.now ?? Date.now;

  const options = parseCliArgs(argv, env);
  if (options.help) {
    log(USAGE);
    return { posted: false, help: true };
  }

  // Ren dry-run mot en angiven SHA rör varken token eller nätverk.
  const needsNetwork = !options.dryRun || options.pr !== null;
  const auth = needsNetwork ? resolveToken(env, runGh) : null;
  if (!auth && !options.dryRun) {
    throw new UsageError(
      "ingen GitHub-token: sätt GITHUB_TOKEN eller GH_TOKEN, eller logga in med gh auth login",
    );
  }
  const apiBase = String(env.GITHUB_API_URL || DEFAULT_API_BASE).replace(/\/+$/u, "");
  /** @type {(method: "GET" | "POST", path: string, body?: unknown) => Promise<any>} */
  const request = (method, path, body) =>
    githubRequest({ fetchImpl, apiBase, token: auth?.token, method, path, body });

  const target = await resolveTargetSha(options, request);
  const body = buildStatusBody(options);
  const endpoint = `/repos/${options.repository}/statuses/${target.sha}`;
  if (target.pr) {
    log(`PR #${target.pr.number} mot ${target.pr.baseRef || "?"}: head ${target.sha}`);
    if (options.state === "success") {
      assertPrOldEnough(target.pr, now());
      const reportFile = `grok-buggranskning\\PR-${target.pr.number}.txt`;
      /** @type {{ urls: string[], truncated: boolean } | null} */
      let findings = null;
      try {
        findings = await listGrokbotFindings(
          { pr: target.pr.number, repository: options.repository },
          request,
        );
      } catch (error) {
        log(
          `Kunde inte läsa PR:ens kommentarer och reviews (${error instanceof Error ? error.message : String(error)}). ` +
            `Läs själv efter ${GROKBOT_COMMENT_MARKER} på PR:n och i ${reportFile} före merge.`,
        );
      }
      if (findings && findings.urls.length > 0) {
        log(
          `${findings.urls.length} ${GROKBOT_COMMENT_MARKER}-inlägg från Grokbotten (kommentar, review eller kodrad). ` +
            "Varje fynd är en misstanke som ska vara prövad mot koden före merge: rättad, eller avfärdad med bevis i PR:en.",
        );
        for (const url of findings.urls) log(`  ${url}`);
      } else if (findings) {
        log(
          `Inga ${GROKBOT_COMMENT_MARKER}-inlägg hittade på PR:n än. Det är inget klartecken: ` +
            `boten kan vara på väg. Läs också ${reportFile} före merge.`,
        );
      }
      if (findings?.truncated) {
        log(
          `PR:n har fler än ${LIST_PAGE_SIZE * LIST_MAX_PAGES} inlägg i någon lista; de senare är inte lästa. Läs dem för hand.`,
        );
      }
    }
  } else if (options.state === "success") {
    log(
      "Tips: lägg till --pr <nr> så kontrolleras att SHA:n fortfarande är PR:ens head, att PR:n är minst 3 min gammal och om Grokbotten lämnat fynd.",
    );
  }

  if (options.dryRun) {
    log(`[dry-run] POST ${apiBase}${endpoint}`);
    log(JSON.stringify(body, null, 2));
    return { posted: false, help: false, sha: target.sha, body };
  }

  await request("POST", endpoint, body);
  log(
    `${STATUS_CONTEXT}=${body.state} satt på ${options.repository}@${target.sha} (token: ${auth?.source})`,
  );
  log(`Beskrivning: ${body.description}`);
  return { posted: true, help: false, sha: target.sha, body };
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (import.meta.url === invokedPath) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(`[review:status] ${error instanceof Error ? error.message : String(error)}`);
    if (error instanceof UsageError) console.error("Hjälp: npm run review:status -- --help");
    process.exitCode = error instanceof UsageError ? 2 : 1;
  });
}
