/**
 * AI-curate a single dossier from a template-reference repo.
 *
 * Usage:
 *   npx tsx scripts/dossiers/curate-from-reference.ts \
 *     --reference=ai-fal-image-generator \
 *     --class=hard \
 *     --id=fal-image-generator
 *
 * Reads (sibling folder OUTSIDE the checkout — see TEMPLATE_REFS_ROOT below):
 *   - ../_template_refs/dossier-references/repos/<reference>/  (cloned repo)
 *   - ../_template_refs/dossier-references/_metadata/<...>.json  (optional GitHub stars / pushed-at)
 *
 * Writes (draft, must be hand-reviewed):
 *   - data/dossiers/<class>/<id>/manifest.json
 *   - data/dossiers/<class>/<id>/instructions.md
 *
 * Behavior:
 *   - Reads README.md, package.json, .env.example, and a sample of source files.
 *   - Calls the model from `config/ai_models/manifest.json`
 *     (`backoffice_dossier_curation`) with a structured prompt to produce a v2
 *     manifest. `--model=<id>` picks another id from the same entry; an id the
 *     entry does not list is rejected BEFORE the network call.
 *   - Writes a draft. Will refuse to overwrite an existing dossier unless --force.
 *
 * Cost/latency depend on the picked model. The old hardcoded `gpt-4o-mini` ran
 * ~$0.01-0.05 and ~10-30s per dossier; the manifest default is now a reasoning
 * model, so expect a higher cost and a longer run (the backoffice caller allows
 * up to 300s).
 *
 * NOTE: This is the only CURATION script; validation/index/freshness/acceptance
 * tooling lives beside it in `scripts/dossiers/` (see package.json `dossiers:*`).
 * The legacy 16-script pipeline was archived 2026-04-20 to
 * archive/dossiers-legacy-2026-04-20/scripts/.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import OpenAI from "openai";

import {
  getWorkloadDefaultModelFromManifest,
  getWorkloadFallbackModelsFromManifest,
} from "../../src/lib/ai-models/load-manifest";
import { workloadChatReasoningEffort } from "../../src/lib/ai-models/workload-reasoning";
import { getTemperatureConfig } from "../../src/lib/builder/direct-model";
import { validateDossierManifest } from "../../src/lib/gen/dossiers/validate-manifest";

const REPO_ROOT = resolve(process.cwd());
/**
 * Referensklonerna ligger UTANFÖR checkouten. De är ~2 GB och bär en egen
 * tsconfig.json per klon, vilket får TypeScript att starta ett inferred project
 * per mapp och svälla tsserver. Syskonmapp bredvid
 * `_template_refs/shadcn-io-mirror/`, samma konvention som mirror-auditen.
 * Samma rot hårdkodas i backoffice/pages/dossiers_lib/constants.py — ändra båda.
 */
const TEMPLATE_REFS_ROOT = resolve(REPO_ROOT, "..", "_template_refs", "dossier-references");
const REFERENCES_ROOT = join(TEMPLATE_REFS_ROOT, "repos");
const METADATA_ROOT = join(TEMPLATE_REFS_ROOT, "_metadata");
const DOSSIERS_ROOT = join(REPO_ROOT, "data", "dossiers");

/** Manifest entry that owns this script's model choice (Fas D). */
export const CURATION_WORKLOAD_ID = "backoffice_dossier_curation";

/**
 * Total output ceiling for one curation call (reasoning + manifest +
 * instructions). A cap, not measured spend.
 */
export const CURATION_MAX_COMPLETION_TOKENS = 32_768;

/** Shared class truth embedded in the curation prompt; exported for parity tests. */
export const CURATION_CLASS_RULE =
  "hard = declares an external provider/service or integration-runtime coupling; " +
  "soft = no declared integration provider/secret. Public keyless resources are allowed " +
  "for soft dossiers and do not by themselves make a dossier hard.";

/** Mock truth embedded in the curation prompt; key-neutral for hard dossiers without env. */
export const CURATION_MOCK_RULE =
  'declare how the VISUAL surface works in F2/preview WITHOUT live configuration — "canned" ' +
  '(server route returns a believable fabricated response), "seed" (data layer falls back ' +
  'to shipped seed data), "success" (mutation endpoints return a fake success + demo notice), ' +
  '"visual" (the interactive surface renders but actions show an honest demo notice), or ' +
  '"none" (no meaningful demo surface; a discreet config banner is shown or the feature ' +
  "self-disables).";

/** Class-aware env truth embedded in the curation prompt. */
export function curationEnvRule(klass: "hard" | "soft"): string {
  return klass === "soft"
    ? "envVars: OMIT the property for soft dossiers; they must not declare external configuration or secrets."
    : "envVars: include only keys that come from the .env.example AND are actually used in the source code. Skip placeholders.";
}

/** Class-aware manifest example fragment used by the actual curation prompt. */
export function curationEnvSchemaLine(klass: "hard" | "soft"): string {
  return klass === "hard"
    ? '  "envVars": [{"key":"FOO","required":true,"purpose":"<concrete reason>","setupUrl":"<official provider URL when known>"}],\n'
    : "";
}

interface Args {
  reference: string;
  class: "hard" | "soft";
  id: string;
  force: boolean;
  /** When true, write the sibling stage and print STAGE_PATH=… — do not publish. */
  stageOnly: boolean;
  model: string;
  capability?: string;
}

/** Machine-readable marker for Backoffice `_run_curate` stage-only mode. */
export const CURATE_STAGE_PATH_PREFIX = "STAGE_PATH=";

/**
 * Apply a curator-chosen capability onto an LLM draft.
 * Always clears `defaultForCapability` so a picked capability cannot land as a
 * duplicate Standardval; the curator promotes defaults later in Redigera.
 */
export function applyCuratorCapabilityChoice<
  T extends { capability?: string; defaultForCapability?: boolean },
>(manifest: T, capability: string): T {
  const trimmed = capability.trim();
  if (
    !trimmed ||
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(trimmed) ||
    trimmed.length < 2 ||
    trimmed.length > 60
  ) {
    throw new Error(`--capability must be kebab-case with 2-60 characters`);
  }
  return {
    ...manifest,
    capability: trimmed,
    defaultForCapability: false,
  };
}

/**
 * Model ids this script accepts: the workload's `defaultModel` first, then its
 * `fallbackModels`. The manifest owns the choice — no hardcoded id here.
 */
export function allowedCurationModels(): readonly string[] {
  const preferred = getWorkloadDefaultModelFromManifest(CURATION_WORKLOAD_ID);
  const fallbacks = getWorkloadFallbackModelsFromManifest(CURATION_WORKLOAD_ID);
  const ordered = [...(preferred ? [preferred] : []), ...fallbacks].filter(
    (id) => id.trim().length > 0,
  );
  return [...new Set(ordered)];
}

/**
 * Resolve `--model=<id>` against the manifest entry. An unknown id fails here —
 * before the OpenAI call — so a typo costs nothing instead of a ~30s request
 * that either 404s on the model or, worse, silently runs on the wrong one.
 */
export function resolveCurationModel(requested: string | undefined): string {
  const allowed = allowedCurationModels();
  if (allowed.length === 0) {
    throw new Error(
      `config/ai_models/manifest.json has no models for workload "${CURATION_WORKLOAD_ID}" — ` +
        "add a defaultModel there instead of hardcoding one here.",
    );
  }
  const input = (requested ?? "").trim();
  const wanted = /^(?:openai\/)?gpt-6\.1-sol$/.test(input) ? "gpt-6.2-sol" : input;
  if (!wanted) return allowed[0];
  if (!allowed.includes(wanted)) {
    throw new Error(
      `--model=${wanted} is not listed for workload "${CURATION_WORKLOAD_ID}" in ` +
        `config/ai_models/manifest.json. Allowed: ${allowed.join(", ")}`,
    );
  }
  return wanted;
}

export function parseArgs(argv: string[]): Args {
  const args: Partial<Args> = { force: false, stageOnly: false };
  let requestedModel: string | undefined;
  for (const a of argv.slice(2)) {
    if (a === "--force") args.force = true;
    else if (a === "--stage-only") args.stageOnly = true;
    else if (a.startsWith("--reference=")) args.reference = a.slice("--reference=".length);
    else if (a.startsWith("--class=")) {
      const v = a.slice("--class=".length);
      if (v !== "hard" && v !== "soft")
        throw new Error(`--class must be 'hard' or 'soft' (got: ${v})`);
      args.class = v;
    } else if (a.startsWith("--id=")) args.id = a.slice("--id=".length);
    else if (a.startsWith("--capability=")) args.capability = a.slice("--capability=".length);
    else if (a.startsWith("--model=")) requestedModel = a.slice("--model=".length);
    else {
      // Fail closed: silent ignore previously discarded Backoffice `--capability`
      // and would hide typos like `--capabilty=…`.
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (!args.reference) throw new Error("--reference=<id> is required");
  if (!args.class) throw new Error("--class=hard|soft is required");
  if (!args.id) throw new Error("--id=<dossier-id> is required");
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(args.id)) {
    throw new Error(`--id must be kebab-case (got: ${args.id})`);
  }
  if (args.capability) {
    // Validate via the shared enforcer so CLI and post-LLM patch stay aligned.
    applyCuratorCapabilityChoice({ capability: "placeholder" }, args.capability);
  }
  args.model = resolveCurationModel(requestedModel);
  return args as Args;
}

function readIfExists(path: string, maxChars = 8_000): string | null {
  if (!existsSync(path)) return null;
  try {
    const text = readFileSync(path, "utf-8");
    return text.length > maxChars ? text.slice(0, maxChars) + "\n…[truncated]" : text;
  } catch {
    return null;
  }
}

function listSourceFiles(refDir: string, maxFiles = 6): string[] {
  const candidates: string[] = [];
  function walk(dir: string, depth: number) {
    if (depth > 4 || candidates.length >= maxFiles * 4) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      if (e.name === "node_modules" || e.name === "out" || e.name === ".next") continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (/\.(tsx?|jsx?|css|json)$/.test(e.name) && e.name !== "package-lock.json") {
        candidates.push(full);
      }
    }
  }
  walk(refDir, 0);
  return candidates
    .sort((a, b) => {
      const score = (p: string) =>
        (p.includes("/api/") ? 100 : 0) +
        (p.endsWith("route.ts") ? 50 : 0) +
        (/components\//.test(p) ? 20 : 0) +
        (/lib\//.test(p) ? 10 : 0);
      return score(b) - score(a);
    })
    .slice(0, maxFiles);
}

function readMetadata(referenceId: string): string | null {
  if (!existsSync(METADATA_ROOT)) return null;
  const metaFiles = readdirSync(METADATA_ROOT).filter(
    (f) =>
      f.includes(
        referenceId.replace(
          /^(ai|auth|cms|database|payments|realtime|ui-content|ui-marketing)-/,
          "",
        ),
      ) && f.endsWith(".github.json"),
  );
  if (metaFiles.length === 0) return null;
  return readIfExists(join(METADATA_ROOT, metaFiles[0]), 2_000);
}

interface DraftManifest {
  id: string;
  label: string;
  capability: string;
  providers?: string[];
  codeFidelity: "verbatim" | "rewritable";
  complexity: "simple" | "medium" | "advanced";
  defaultForCapability: boolean;
  mock?: "canned" | "seed" | "success" | "visual" | "none";
  summary: string;
  envVars?: { key: string; required: boolean; purpose: string; setupUrl?: string }[];
  configInputs?: {
    id: string;
    label: string;
    target: "component-prop" | "code-config";
    binding: string;
    purpose: string;
  }[];
  providerSetup?: {
    id: string;
    title: string;
    instruction: string;
    setupUrl?: string;
    references?: { envVarKeys?: string[]; configInputIds?: string[] };
  }[];
  dependencies?: string[];
  files?: {
    path: string;
    role: "client" | "server" | "shared";
    injectionMode?: "verbatim" | "rewritable";
  }[];
  exposes?: {
    name: string;
    type: "component" | "function" | "hook" | "constant";
    import: string;
  }[];
  lastVerified: string;
  verificationStatus?: "accepted" | "unverified";
  sourceRepoUrl?: string;
  notes?: string;
}

interface CurationOutput {
  manifest: DraftManifest;
  instructions: string;
}

export function curationTransactionArgs(stage: string, args: Args): string[] {
  return [
    join(REPO_ROOT, "scripts", "dev", "run-python.mjs"),
    join(REPO_ROOT, "scripts", "dossiers", "transaction_adapter.py"),
    "curate",
    `--stage=${stage}`,
    `--class=${args.class}`,
    `--id=${args.id}`,
    ...(args.force ? ["--force"] : []),
  ];
}

function runTransactionAdapter(args: string[]): string {
  const result = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || "Dossier transaction failed").trim());
  }
  return result.stdout.trim();
}

function transactionAdapterBase(): string[] {
  return [
    join(REPO_ROOT, "scripts", "dev", "run-python.mjs"),
    join(REPO_ROOT, "scripts", "dossiers", "transaction_adapter.py"),
  ];
}

export function curationAllocateArgs(targetId: string): string[] {
  return [...transactionAdapterBase(), "allocate", `--id=${targetId}`];
}

export function curationCleanupArgs(stage: string): string[] {
  return [...transactionAdapterBase(), "cleanup", `--stage=${stage}`];
}

function allocateCurationStage(targetId: string): string {
  return runTransactionAdapter(curationAllocateArgs(targetId));
}

function cleanupCurationStage(stage: string): void {
  runTransactionAdapter(curationCleanupArgs(stage));
}

function commitCurationStage(stage: string, args: Args): void {
  const output = runTransactionAdapter(curationTransactionArgs(stage, args));
  if (output) console.log(`[curate] ${output}`);
}

/**
 * Curation-output guard: same AJV validator as registry-runtime + CI + backoffice.
 *
 * Fas 2·D — single source of truth. Replaces the previous handwritten
 * `assertManifestShape` which mirrored (and drifted from) the canonical
 * `docs/schemas/strict/dossier.schema.json`. Now both paths converge on
 * `validateDossierManifest`.
 *
 * We force `manifest.id` to `expectedId` BEFORE validation so the LLM's
 * occasional id-typos don't cause rejection (caller already sets this again
 * after curation — we do it here so the `id` regex + match check pass).
 */
export function assertCurationOutput(
  value: unknown,
  expectedId: string,
  klass: "hard" | "soft",
): asserts value is CurationOutput {
  if (!value || typeof value !== "object") {
    throw new Error("LLM response is not a JSON object");
  }
  const root = value as Record<string, unknown>;
  if (typeof root.instructions !== "string" || root.instructions.trim().length === 0) {
    throw new Error("LLM response is missing `instructions` (non-empty string)");
  }
  if (!root.manifest || typeof root.manifest !== "object") {
    throw new Error("LLM response is missing `manifest` object");
  }
  // Coerce id before validation so the caller's --id argument wins over the
  // LLM's guess and the kebab-case regex check passes consistently.
  (root.manifest as Record<string, unknown>).id = expectedId;
  // AI curation creates a draft, never acceptance evidence. A human may flip
  // this only after the dossier acceptance checklist has been completed.
  (root.manifest as Record<string, unknown>).verificationStatus = "unverified";
  const result = validateDossierManifest(root.manifest, { expectedId, class: klass });
  if (!result.valid) {
    throw new Error(`LLM manifest failed schema validation:\n  - ${result.errors.join("\n  - ")}`);
  }
}

/**
 * Raw Chat Completions body. An id outside the manifest allow-list throws here,
 * before any client call. Callers that already resolved `--model` pass that id
 * through unchanged.
 */
export function buildCurationChatRequest(
  args: Pick<Args, "reference" | "class" | "id" | "model">,
  sources: { name: string; body: string }[],
  today = new Date().toISOString().slice(0, 10),
): {
  model: string;
  messages: { role: "system" | "user"; content: string }[];
  response_format: {
    type: "json_schema";
    json_schema: { name: string; strict: false; schema: Record<string, unknown> };
  };
  max_completion_tokens: number;
  temperature?: number;
  reasoning_effort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
} {
  const model = resolveCurationModel(args.model);
  const sourcesBlock = sources.map((s) => `### ${s.name}\n\`\`\`\n${s.body}\n\`\`\``).join("\n\n");

  const system = `You are curating a dossier (a reusable building block) for a website-generation pipeline. Read the provided template repo and produce:

1. A JSON manifest matching this exact schema:
{
  "id": "<kebab-case>",
  "label": "<short human label>",
  "capability": "<single kebab-case capability the dossier delivers, e.g. 'payments', 'auth', 'ai-chat', 'image-gen', 'pricing-section', 'visual-3d'>",
${args.class === "hard" ? '  "providers": ["<canonical kebab-case provider id, e.g. stripe or openai>"],\n' : ""}  "codeFidelity": "verbatim" | "rewritable",
  "complexity": "simple" | "medium" | "advanced",
  "defaultForCapability": false,
  "mock": "canned" | "seed" | "success" | "visual" | "none",
  "summary": "<1-3 sentences: what it does + when to use it>",
${curationEnvSchemaLine(args.class)}  "dependencies": ["..."],
${
  args.class === "hard"
    ? '  "configInputs": [{"id":"price-id","label":"Price id","target":"component-prop|code-config","binding":"priceId","purpose":"non-env project code value"}],\n  "providerSetup": [{"id":"create-price","title":"Create a price","instruction":"ordered provider-side instruction","references":{"envVarKeys":["EXISTING_ENV_KEY"],"configInputIds":["price-id"]}}],\n'
    : ""
}  "files": [{"path":"components/<...>","role":"client|server|shared","injectionMode":"verbatim|rewritable"}],
  "exposes": [{"name":"X","type":"component","import":"@/components/x"}],
  "lastVerified": "${today}",
  "verificationStatus": "unverified",
  "sourceRepoUrl": "<url if known>"
}

Rules:
- providerSetup.setupUrl: include only an exact official HTTPS URL confirmed by the source; omit unknown URLs and placeholders.
- Class is "${args.class}" (already decided): ${CURATION_CLASS_RULE}
- providers: REQUIRED and non-empty for hard dossiers; list the canonical external provider identities implemented by the shipped code. OMIT the property entirely for soft dossiers. Never copy a legacy or guessed provider label without confirming it from the source SDK/API.
- codeFidelity: "verbatim" for integration glue (auth callbacks, webhooks, SDK init, api-routes); "rewritable" for UI components.
- ${curationEnvRule(args.class)}
- configInputs (hard only): optional NON-ENV project code values such as a price id passed via a component prop or exported code config. Never duplicate envVars and never add required, enforcement, configured, status, completed or default values.
- providerSetup (hard only): optional ordered provider-side instructions. References must name existing envVars.key/configInputs.id values. Guidance only — never claim that a step is complete or accepted. OMIT both metadata fields for soft dossiers.
- mock (hard dossiers): ${CURATION_MOCK_RULE} CI requires EVERY hard dossier to have mock != "none" unless the capability is on the documented exception list, so prefer a real mock mode. Omit for soft dossiers.
- files: list only files that should be injected into the user's project. Strip the upstream's "src/" prefix; output paths should start with "components/".
- summary: write it for an LLM that needs to decide *when* to use this dossier. No marketing language.

2. An instructions.md body with these exact sections:
# When to use
# How to integrate
# UX rules
# Avoid
# Verification

Each section: short, concrete bullets. Scaffold-agnostic. No "if you use scaffold X" copy.`;

  const user = `Curate a dossier from this reference repo.

Reference id: ${args.reference}
Target class: ${args.class}
Target dossier id: ${args.id}

Source material:

${sourcesBlock}`;

  return {
    model,
    messages: [
      { role: "system" as const, content: system },
      { role: "user" as const, content: user },
    ],
    response_format: {
      type: "json_schema" as const,
      json_schema: {
        name: "DossierCuration",
        // strict mode requires every property to be in `required`, which would
        // force the LLM to emit empty arrays for `envVars`/`dependencies`/`files`/
        // `exposes` even on soft provider-free dossiers — and that contradicts
        // `docs/schemas/strict/dossier.schema.json` (the canonical schema), where
        // those fields are optional. We mirror the strict schema's required-set
        // here and run a post-call sanity check (`assertManifestShape`) instead.
        strict: false,
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["manifest", "instructions"],
          properties: {
            manifest: {
              type: "object",
              additionalProperties: false,
              required: [
                "id",
                "label",
                "capability",
                "codeFidelity",
                "complexity",
                "summary",
                "lastVerified",
                ...(args.class === "hard" ? ["providers"] : []),
              ],
              properties: {
                id: { type: "string" },
                label: { type: "string" },
                capability: { type: "string" },
                providers: {
                  type: "array",
                  minItems: 1,
                  uniqueItems: true,
                  items: { type: "string", pattern: "^[a-z0-9]+(-[a-z0-9]+)*$" },
                },
                codeFidelity: { type: "string", enum: ["verbatim", "rewritable"] },
                complexity: { type: "string", enum: ["simple", "medium", "advanced"] },
                defaultForCapability: { type: "boolean" },
                mock: {
                  type: "string",
                  enum: ["canned", "seed", "success", "visual", "none"],
                },
                summary: { type: "string" },
                envVars: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["key", "required", "purpose"],
                    properties: {
                      key: { type: "string" },
                      required: { type: "boolean" },
                      purpose: { type: "string" },
                      setupUrl: { type: "string" },
                    },
                  },
                },
                configInputs: {
                  type: "array",
                  maxItems: 8,
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["id", "label", "target", "binding", "purpose"],
                    properties: {
                      id: { type: "string" },
                      label: { type: "string" },
                      target: { type: "string", enum: ["component-prop", "code-config"] },
                      binding: { type: "string" },
                      purpose: { type: "string" },
                    },
                  },
                },
                providerSetup: {
                  type: "array",
                  maxItems: 8,
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["id", "title", "instruction"],
                    properties: {
                      id: { type: "string" },
                      title: { type: "string" },
                      instruction: { type: "string" },
                      setupUrl: { type: "string", maxLength: 2048, pattern: "^https://" },
                      references: {
                        type: "object",
                        additionalProperties: false,
                        properties: {
                          envVarKeys: { type: "array", items: { type: "string" } },
                          configInputIds: { type: "array", items: { type: "string" } },
                        },
                      },
                    },
                  },
                },
                dependencies: { type: "array", items: { type: "string" } },
                files: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["path", "role"],
                    properties: {
                      path: { type: "string" },
                      role: { type: "string", enum: ["client", "server", "shared"] },
                      injectionMode: { type: "string", enum: ["verbatim", "rewritable"] },
                    },
                  },
                },
                exposes: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["name", "type", "import"],
                    properties: {
                      name: { type: "string" },
                      type: { type: "string", enum: ["component", "function", "hook", "constant"] },
                      import: { type: "string" },
                    },
                  },
                },
                lastVerified: { type: "string" },
                verificationStatus: { type: "string", enum: ["unverified"] },
                sourceRepoUrl: { type: "string" },
              },
            },
            instructions: { type: "string" },
          },
        },
      },
    },
    // Reasoning models (gpt-5 and later, o-series) reject a custom temperature
    // with a HTTP 400, so the rule lives with its canonical owner instead of a
    // fourth copy: getTemperatureConfig returns {} for those ids and
    // {temperature} for classic ones. The manifest default is a reasoning id.
    max_completion_tokens: CURATION_MAX_COMPLETION_TOKENS,
    ...getTemperatureConfig(model, 0.2),
    ...workloadChatReasoningEffort(CURATION_WORKLOAD_ID, model),
  };
}

async function callLLM(
  args: Args,
  sources: { name: string; body: string }[],
): Promise<CurationOutput> {
  const apiKey = (process.env.OPENAI_API_KEY ?? "").trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY is missing");
  const openai = new OpenAI({ apiKey });
  const response = await openai.chat.completions.create({
    ...buildCurationChatRequest(args, sources),
  });

  const content = response.choices[0]?.message?.content;
  if (!content) throw new Error("Empty response from OpenAI");
  const parsed: unknown = JSON.parse(content);
  assertCurationOutput(parsed, args.id, args.class);
  return parsed;
}

async function main() {
  const args = parseArgs(process.argv);

  // Path-traversal guard on --reference. The script is local-only but CI/cron
  // could pass user input; reject anything that escapes dossier-references/repos/.
  // Enstaka katalognamn (`/` och `\` avvisas nedan) — konservativ
  // substring-avvisning kan inte tappa legitima referenser.
  if (
    args.reference.includes("..") || // traversal-substring-allow
    args.reference.includes("/") ||
    args.reference.includes("\\")
  ) {
    throw new Error(
      `--reference must be a single directory name (no path segments). Got: ${args.reference}`,
    );
  }
  const refDir = resolve(REFERENCES_ROOT, args.reference);
  const sep = process.platform === "win32" ? "\\" : "/";
  if (!refDir.startsWith(REFERENCES_ROOT + sep)) {
    throw new Error(`--reference resolves outside dossier-references: ${refDir}`);
  }
  if (!existsSync(refDir)) {
    throw new Error(`Reference repo not found: ${refDir}`);
  }
  const targetDir = join(DOSSIERS_ROOT, args.class, args.id);
  if (existsSync(join(targetDir, "manifest.json")) && !args.force) {
    throw new Error(`Dossier already exists: ${targetDir}\nUse --force to overwrite.`);
  }

  const sources: { name: string; body: string }[] = [];
  for (const candidate of [
    "README.md",
    "readme.md",
    "package.json",
    ".env.example",
    "components.json",
  ]) {
    const body = readIfExists(join(refDir, candidate));
    if (body) sources.push({ name: candidate, body });
  }
  for (const path of listSourceFiles(refDir)) {
    const body = readIfExists(path);
    if (body)
      sources.push({ name: path.replace(refDir + "\\", "").replace(refDir + "/", ""), body });
  }
  const meta = readMetadata(args.reference);
  if (meta) sources.push({ name: "_metadata.github.json", body: meta });

  if (sources.length === 0) {
    throw new Error(`No readable source files found in ${refDir}`);
  }

  console.log(`[curate] reference=${args.reference} class=${args.class} id=${args.id}`);
  console.log(`[curate] sources: ${sources.length} file(s) sampled`);
  console.log(`[curate] model=${args.model} (workload ${CURATION_WORKLOAD_ID})`);
  console.log(`[curate] calling OpenAI…`);

  const t0 = Date.now();
  const output = await callLLM(args, sources);
  const elapsed = Math.round((Date.now() - t0) / 1000);
  console.log(`[curate] ✓ LLM responded in ${elapsed}s`);

  // Sanity-check: enforce the id/class the user asked for.
  output.manifest.id = args.id;
  // AI drafts never enter as Standardval. When the curator also picked a
  // capability, that choice wins over the LLM guess.
  output.manifest.defaultForCapability = false;
  if (args.capability) {
    output.manifest = applyCuratorCapabilityChoice(output.manifest, args.capability);
  }
  if (!output.manifest.lastVerified)
    output.manifest.lastVerified = new Date().toISOString().slice(0, 10);

  const manifestToWrite = {
    $schema: "../../../../docs/schemas/strict/dossier.schema.json",
    ...output.manifest,
  };
  const stagedDir = allocateCurationStage(args.id);
  try {
    writeFileSync(
      join(stagedDir, "manifest.json"),
      JSON.stringify(manifestToWrite, null, 2) + "\n",
      "utf-8",
    );
    writeFileSync(join(stagedDir, "instructions.md"), output.instructions, "utf-8");
    if (args.stageOnly) {
      // Backoffice owns the locked publish + capability override in-process.
      console.log(`${CURATE_STAGE_PATH_PREFIX}${stagedDir}`);
      console.log(`[curate] stage-only — skipped live publish`);
      return;
    }
    commitCurationStage(stagedDir, args);
  } catch (error) {
    try {
      cleanupCurationStage(stagedDir);
    } catch (cleanupError) {
      console.warn(
        `[curate] stage cleanup also failed: ${cleanupError instanceof Error ? cleanupError.message : cleanupError}`,
      );
    }
    throw error;
  }

  console.log(`[curate] wrote ${join(targetDir, "manifest.json")}`);
  console.log(`[curate] wrote ${join(targetDir, "instructions.md")}`);
  console.log(`[curate] DONE — review the draft and edit before relying on it.`);
}

// Only run when invoked directly, so the regression test can import
// parseArgs/resolveCurationModel without starting a curation run. Same
// URL-string comparison as check-sdk-versions.mjs (robust across Windows
// backslash/drive-letter differences).
function isInvokedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
}

if (isInvokedDirectly()) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
