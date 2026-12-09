import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { format } from "prettier";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const GENERATED_DIR = "docs/generated";
const GENERATOR_PATH = "scripts/docs/generate-contract-docs.mjs";

let runtimeBindingsPromise;

function isSameResolvedPath(left, right) {
  return resolve(left).toLowerCase() === resolve(right).toLowerCase();
}

/**
 * Registry modules resolve `data/dossiers` from `process.cwd()`. Import them
 * from the repo root when we can. Linked worktrees force Vitest onto a thread
 * pool, where `process.chdir` throws even if the target is already cwd.
 */
function restoreAfterRepoRootImport() {
  const previousCwd = process.cwd();
  if (isSameResolvedPath(previousCwd, REPO_ROOT)) {
    return () => {};
  }
  try {
    process.chdir(REPO_ROOT);
  } catch (error) {
    if (error && error.code === "ERR_WORKER_UNSUPPORTED_OPERATION") {
      return () => {};
    }
    throw error;
  }
  return () => {
    try {
      process.chdir(previousCwd);
    } catch (error) {
      if (error && error.code !== "ERR_WORKER_UNSUPPORTED_OPERATION") {
        throw error;
      }
    }
  };
}

async function loadRuntimeBindings() {
  if (!runtimeBindingsPromise) {
    const restoreCwd = restoreAfterRepoRootImport();
    runtimeBindingsPromise = Promise.all([
      import("../../src/lib/gen/dossiers/registry.ts"),
      import("../../src/lib/gen/dossiers/types.ts"),
      import("../../src/lib/gen/scaffolds/registry.ts"),
      import("../../src/lib/gen/scaffold-variants/registry.ts"),
      import("../../src/lib/ai-models/load-manifest.ts"),
      import("../../src/lib/builder/dossier-groups.ts"),
      import("../../src/lib/gen/dossiers/f2-mute.ts"),
      import("./alina-register.ts"),
    ]).then(
      ([
        dossierRegistryModule,
        dossierTypesModule,
        scaffoldRegistryModule,
        variantRegistryModule,
        aiModelsRuntimeModule,
        dossierGroupsModule,
        f2MuteModule,
        alinaRegisterModule,
      ]) => {
        const dossierRegistry = dossierRegistryModule.default ?? dossierRegistryModule;
        const dossierTypes = dossierTypesModule.default ?? dossierTypesModule;
        const scaffoldRegistry = scaffoldRegistryModule.default ?? scaffoldRegistryModule;
        const variantRegistry = variantRegistryModule.default ?? variantRegistryModule;
        const aiModelsRuntime = aiModelsRuntimeModule.default ?? aiModelsRuntimeModule;
        const dossierGroups = dossierGroupsModule.default ?? dossierGroupsModule;
        const f2Mute = f2MuteModule.default ?? f2MuteModule;
        const alinaRegister = alinaRegisterModule.default ?? alinaRegisterModule;
        return {
          loadAlinaRegisterInputs: alinaRegister.loadAlinaRegisterInputs,
          renderAlinaRegister: alinaRegister.renderAlinaRegister,
          getAllDossiers: dossierRegistry.getAllDossiers,
          dossierRequiresF3: dossierTypes.dossierRequiresF3,
          getAllScaffolds: scaffoldRegistry.getAllScaffolds,
          getScaffoldIds: scaffoldRegistry.getScaffoldIds,
          getVariantsForScaffold: variantRegistry.getVariantsForScaffold,
          getAiModelsManifest: aiModelsRuntime.getAiModelsManifest,
          resolveDossierGroup: dossierGroups.resolveDossierGroup,
          getF2MutedIntegrationCapabilities: f2Mute.getF2MutedIntegrationCapabilities,
        };
      },
    );
    try {
      return await runtimeBindingsPromise;
    } finally {
      restoreCwd();
    }
  }
  return runtimeBindingsPromise;
}

export const CONTRACT_DOC_COVERAGE = Object.freeze({
  qualityGateTiers: {
    source: "config/ai_models/manifest.json#qualityGateTiers",
    output: "docs/generated/policies.generated.md",
  },
  envPolicy: {
    source: "config/env-policy.json",
    output: "docs/generated/policies.generated.md",
  },
  strictSchemas: {
    source: "docs/schemas/strict/*.schema.json",
    output: "docs/generated/schemas.generated.md",
  },
});

export const GENERATED_DOC_FAMILIES = Object.freeze({
  capabilities: {
    sources: [
      "data/dossiers/{hard,soft}/*/manifest.json#capability",
      "src/lib/gen/dossiers/types.ts#dossierRequiresF3",
      "src/lib/builder/dossier-groups.ts#resolveDossierGroup",
      "src/lib/gen/dossiers/f2-mute.ts#getF2MutedIntegrationCapabilities",
    ],
    output: "docs/generated/capabilities.generated.md",
  },
  dossiers: {
    sources: [
      "data/dossiers/{hard,soft}/*/manifest.json",
      "src/lib/gen/dossiers/registry.ts",
      "src/lib/builder/dossier-groups.ts#resolveDossierGroup",
      "src/lib/gen/dossiers/f2-mute.ts#getF2MutedIntegrationCapabilities",
    ],
    output: "docs/generated/dossiers.generated.md",
  },
  scaffolds: {
    sources: ["src/lib/gen/scaffolds/registry.ts", "src/lib/gen/scaffolds/*/manifest.ts"],
    output: "docs/generated/scaffolds.generated.md",
  },
  variants: {
    sources: [
      "src/lib/gen/scaffold-variants/registry.ts",
      "config/scaffold-variants/<scaffold>/<variant>.json",
    ],
    output: "docs/generated/variants.generated.md",
  },
  models: {
    sources: [
      "config/ai_models/manifest.json",
      "src/lib/ai-models/load-manifest.ts#getAiModelsManifest",
      "src/**/*.{ts,tsx}#resolvePhaseModel-literals",
    ],
    output: "docs/generated/models.generated.md",
  },
  policies: {
    sources: [
      "config/control-plane/*-registry.json",
      "config/ai_models/manifest.json#qualityGateTiers",
      "config/env-policy.json",
      "data/dossiers/{hard,soft}/*/manifest.json#envVars",
    ],
    output: "docs/generated/policies.generated.md",
  },
  schemas: {
    sources: ["docs/schemas/strict/*.schema.json"],
    output: "docs/generated/schemas.generated.md",
  },
  alina: {
    sources: [
      "src/lib/openclaw/text-field-actions.ts#OpenClawAction",
      "src/lib/openclaw/powers.ts",
      "src/lib/openclaw/chat-model-route.ts#resolveOpenClawChatModelRoute",
      "src/lib/rate-limit.ts#RATE_LIMITS",
      "src/lib/avatar/alina-audience.ts",
      "src/lib/env.ts#ServerEnv",
      "config/env-policy.json",
      "docs/decisions/README.md",
      "scripts/docs/alina-register.ts",
    ],
    output: "docs/generated/alina.generated.md",
  },
});

export const EXPECTED_GENERATED_DOC_PATHS = Object.freeze(
  Object.values(GENERATED_DOC_FAMILIES)
    .map((entry) => entry.output)
    .sort(compareText),
);

function compareText(left, right) {
  return left.localeCompare(right, "en");
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => compareText(left, right))
      .map(([key, nested]) => [key, stableValue(nested)]),
  );
}

function fingerprint(value) {
  return createHash("sha256")
    .update(JSON.stringify(stableValue(value)))
    .digest("hex")
    .slice(0, 16);
}

function fingerprintComment(source, projection) {
  return `<!-- source-fingerprint: ${source} sha256:${fingerprint(projection)} -->`;
}

function code(value) {
  return `\`${String(value).replaceAll("`", "\\`")}\``;
}

function list(values) {
  return values.length > 0 ? values.map(code).join(", ") : "—";
}

function yesNo(value) {
  return value ? "Yes" : "No";
}

function toPosixRepoPath(absolutePath) {
  return absolutePath
    .slice(REPO_ROOT.length)
    .replaceAll("\\", "/")
    .replace(/^\//, "");
}

const PHASE_RESOLVER_REPO_PATH = "src/lib/models/phase-routing.ts";
const PHASE_CALL_RE = /resolvePhase(?:Model|Thinking)\(\s*[^,]+,\s*["']([^"']+)["']/g;

async function listProductionSourceFiles(srcRoot) {
  const files = [];

  async function walk(dir) {
    const entries = (await readdir(dir, { withFileTypes: true })).toSorted((left, right) =>
      compareText(left.name, right.name),
    );
    for (const entry of entries) {
      const fullPath = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry.name)) continue;
      if (/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) continue;
      files.push(fullPath);
    }
  }

  await walk(srcRoot);
  return files.sort(compareText);
}

export async function collectPhaseCallersFromSource(srcRoot = resolve(REPO_ROOT, "src")) {
  const callers = {};
  for (const file of await listProductionSourceFiles(srcRoot)) {
    const repoPath = toPosixRepoPath(file);
    if (repoPath === PHASE_RESOLVER_REPO_PATH) continue;
    const text = await readFile(file, "utf8");
    PHASE_CALL_RE.lastIndex = 0;
    let match;
    while ((match = PHASE_CALL_RE.exec(text))) {
      const phase = match[1];
      const files = callers[phase] ?? [];
      if (!files.includes(repoPath)) files.push(repoPath);
      callers[phase] = files;
    }
  }
  return Object.fromEntries(
    Object.entries(callers)
      .sort(([left], [right]) => compareText(left, right))
      .map(([phase, files]) => [phase, [...files].sort(compareText)]),
  );
}

function listManifestPhases(manifest) {
  const phases = new Set();
  for (const tierRouting of Object.values(manifest.phaseRouting?.defaultByTier ?? {})) {
    for (const phase of Object.keys(tierRouting)) phases.add(phase);
  }
  return [...phases].sort(compareText);
}

function listManifestTiers(manifest) {
  return Object.keys(manifest.phaseRouting?.defaultByTier ?? {}).sort(compareText);
}

function renderCallerCell(files) {
  return files.length > 0 ? `Yes (${list(files)})` : "No";
}

function generatedHeader(sources) {
  return [
    "> **GENERATED FILE — DO NOT EDIT MANUALLY**",
    ">",
    ...sources.map((source) => `> Source: ${code(source)}`),
    `> Generator: ${code(GENERATOR_PATH)}`,
    "",
  ].join("\n");
}

const QUALITY_GATE_PHASE_BY_LANE = Object.freeze({
  designPreview: "designläge",
  integrationsBuild: "integrationsbygge",
});

function collectEnums(value, path = "$", output = []) {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => collectEnums(entry, `${path}[${index}]`, output));
    return output;
  }
  if (!value || typeof value !== "object") return output;

  if (Array.isArray(value.enum)) {
    output.push({
      path: `${path}.enum`,
      values: value.enum.map((entry) => String(entry)),
    });
  }
  for (const [key, nested] of Object.entries(value)) {
    if (key === "enum") continue;
    collectEnums(nested, `${path}.${key}`, output);
  }
  return output;
}

function topLevelRequiredFields(schema) {
  if (Array.isArray(schema.required)) {
    return schema.required.map(String);
  }
  if (!schema.properties || typeof schema.properties !== "object") return [];
  return Object.entries(schema.properties)
    .filter(([, property]) => property?.required === true)
    .map(([key]) => key)
    .sort(compareText);
}

function schemaRuntimeOwners(schema) {
  const source = schema.sourceOfTruth;
  if (!source || typeof source !== "object") return [];
  return [
    ...(Array.isArray(source.types) ? source.types : []),
    ...(Array.isArray(source.runtime) ? source.runtime : []),
  ].map(String);
}

function envPolicyProjection(envPolicy) {
  const knownEmptyOk = new Set(envPolicy.knownEmptyOk ?? []);
  const runtimeOnly = new Set(envPolicy.runtimeOnlyKeys ?? []);
  return {
    extraKnownKeys: [...new Set(envPolicy.extraKnownKeys ?? [])].sort(compareText),
    knownEmptyOk: [...knownEmptyOk].sort(compareText),
    runtimeOnlyKeys: [...runtimeOnly].sort(compareText),
    rules: (envPolicy.rules ?? [])
      .map((rule) => ({
        key: rule.key,
        classification: rule.classification,
        recommendedVercelTargets: rule.recommendedVercelTargets ?? [],
        knownEmptyOk: knownEmptyOk.has(rule.key),
        runtimeOnly: runtimeOnly.has(rule.key),
        notes: rule.notes ?? null,
      }))
      .sort((left, right) => compareText(left.key, right.key)),
  };
}

function renderCapabilities(dossiers, dossierRequiresF3, resolveDossierGroup, f2MutedCapabilities) {
  const byCapability = new Map();
  for (const dossier of dossiers) {
    const entries = byCapability.get(dossier.capability) ?? [];
    entries.push(dossier);
    byCapability.set(dossier.capability, entries);
  }

  const rows = [...byCapability.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([capability, entries]) => {
      const sorted = entries.toSorted((left, right) => compareText(left.id, right.id));
      const defaultDossier = sorted.find((entry) => entry.defaultForCapability);
      const classes = [...new Set(sorted.map((entry) => entry.class))].sort(compareText);
      const f3Dossiers = sorted.filter(dossierRequiresF3).map((entry) => entry.id);
      const group = resolveDossierGroup(capability);
      const f2Disposition = f2MutedCapabilities.has(capability)
        ? "Planned (deferred)"
        : "Available";

      return `| ${code(group.id)} (${group.label}) | ${code(capability)} | ${f2Disposition} | ${list(sorted.map((entry) => entry.id))} | ${
        defaultDossier ? code(defaultDossier.id) : "—"
      } | ${list(classes)} | ${list(f3Dossiers)} |`;
    });

  return [
    generatedHeader([
      "data/dossiers/{hard,soft}/*/manifest.json",
      "src/lib/gen/dossiers/types.ts#dossierRequiresF3",
      "src/lib/builder/dossier-groups.ts#resolveDossierGroup",
      "src/lib/gen/dossiers/f2-mute.ts#getF2MutedIntegrationCapabilities",
    ]),
    fingerprintComment("validated dossier registry", dossiers),
    fingerprintComment(
      "src/lib/gen/dossiers/f2-mute.ts#getF2MutedIntegrationCapabilities",
      [...f2MutedCapabilities].sort(compareText),
    ),
    fingerprintComment(
      "src/lib/builder/dossier-groups.ts#resolveDossierGroup",
      [...byCapability.keys()]
        .sort(compareText)
        .map((capability) => ({ capability, group: resolveDossierGroup(capability) })),
    ),
    "",
    "# Capabilities",
    "",
    `This index contains ${byCapability.size} capabilities derived from ${dossiers.length} validated dossier manifests.`,
    "Capability is the selection key. Dossier groups are presentation only. Designläge disposition and the integrationsbygge/build-server contract are independent: Analytics is currently planned in designläge while having no build/server requirement.",
    "Canonical owners: dossier manifest `capability`; `resolveDossierGroup()` for presentation groups; `getF2MutedIntegrationCapabilities()` for designläge disposition; `dossierRequiresF3()` for the build/server contract.",
    "",
    "| Group | Capability | Designläge | Dossiers | Default dossier | Classes | Build/server-required dossiers |",
    "|---|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

function renderEnvVars(dossier) {
  return list(
    (dossier.envVars ?? []).map((envVar) => {
      const required = envVar.required ? "required" : "optional";
      const enforcement = envVar.enforcement ?? "build";
      return `${envVar.key} (${required}; ${enforcement})`;
    }),
  );
}

function renderFileRoles(dossier) {
  const counts = new Map();
  for (const file of dossier.files ?? []) {
    counts.set(file.role, (counts.get(file.role) ?? 0) + 1);
  }
  return (
    [...counts.entries()]
      .sort(([left], [right]) => compareText(left, right))
      .map(([role, count]) => `${role}: ${count}`)
      .join(", ") || "—"
  );
}

function renderDossiers(dossiers, dossierRequiresF3, resolveDossierGroup, f2MutedCapabilities) {
  const rows = dossiers
    .toSorted(
      (left, right) => compareText(left.class, right.class) || compareText(left.id, right.id),
    )
    .map(
      (dossier) =>
        `| ${code(resolveDossierGroup(dossier.capability).id)} | ${code(
          dossier.capability,
        )} | ${code(dossier.id)} | ${dossier.label.replaceAll("|", "\\|")} | ${code(
          dossier.class,
        )} | ${list(dossier.providers ?? [])} | ${
          f2MutedCapabilities.has(dossier.capability) ? "Planned (deferred)" : "Available"
        } | ${yesNo(Boolean(dossier.demoDescription))} | ${yesNo(
          dossierRequiresF3(dossier),
        )} | ${yesNo(dossier.defaultForCapability)} | ${renderEnvVars(dossier)} | ${list(
          dossier.dependencies ?? [],
        )} | ${renderFileRoles(dossier)} | ${code(
          dossier.verificationStatus ?? "unverified",
        )} | ${code(dossier.lastVerified)} |`,
    );

  return [
    generatedHeader([
      "data/dossiers/{hard,soft}/*/manifest.json",
      "docs/schemas/strict/dossier.schema.json",
      "src/lib/gen/dossiers/registry.ts",
      "src/lib/builder/dossier-groups.ts#resolveDossierGroup",
      "src/lib/gen/dossiers/f2-mute.ts#getF2MutedIntegrationCapabilities",
    ]),
    fingerprintComment("validated dossier registry", dossiers),
    fingerprintComment(
      "src/lib/gen/dossiers/f2-mute.ts#getF2MutedIntegrationCapabilities",
      [...f2MutedCapabilities].sort(compareText),
    ),
    "",
    "# Dossiers",
    "",
    `This catalog contains ${dossiers.length} manifests accepted by the runtime dossier registry.`,
    "Env values and instruction text are intentionally excluded. `Key-less description` says whether the manifest's `demoDescription` describes what the materialized dossier does without live configuration; it does not mean the dossier is injected during normal designläge.",
    "Canonical owners: dossier manifests; designläge disposition in `getF2MutedIntegrationCapabilities()`; build/server requirement in `dossierRequiresF3()`; presentation group in `resolveDossierGroup()`. Validator/schema mirror: runtime manifest validation and the strict dossier schema.",
    "",
    "| Group | Capability | ID | Label | Class | Providers | Designläge | Key-less description | Build/server requirement | Default | Env contract | Dependencies | File roles | Verification status | Last verified |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

function renderScaffolds(scaffolds) {
  const rows = scaffolds
    .toSorted((left, right) => compareText(left.id, right.id))
    .map(
      (scaffold) =>
        `| ${code(scaffold.id)} | ${scaffold.label.replaceAll("|", "\\|")} | ${
          scaffold.siteKind ? code(scaffold.siteKind) : "—"
        } | ${scaffold.complexity ? code(scaffold.complexity) : "—"} | ${list(
          scaffold.allowedBuildIntents,
        )} | ${list(scaffold.features ?? [])} | ${list(scaffold.optionalDossierIds ?? [])} | ${scaffold.files.length} |`,
    );

  return [
    generatedHeader(["src/lib/gen/scaffolds/registry.ts", "src/lib/gen/scaffolds/*/manifest.ts"]),
    "# Scaffolds",
    "",
    `This catalog contains ${scaffolds.length} runtime-registered scaffolds after registry defaults and research overrides are applied.`,
    "Scaffold file contents and prompt hints are intentionally excluded.",
    "Canonical owner: scaffold manifests registered by the runtime scaffold registry. The registry is the runtime consumer and validator boundary.",
    "",
    "| ID | Label | Site kind | Complexity | Build intents | Features | Optional dossiers | Runtime files |",
    "|---|---|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

function renderVariants(variants, scaffolds) {
  const choicesByScaffold = new Map(scaffolds.map((scaffold) => [scaffold.id, scaffold.optionalDossierIds ?? []]));
  const sortedVariants = variants.toSorted(
    (left, right) =>
      compareText(left.scaffoldId, right.scaffoldId) || compareText(left.id, right.id),
  );
  const rows = sortedVariants.map(
    (variant) =>
      `| ${code(variant.scaffoldId)} | ${code(variant.id)} | ${variant.label.replaceAll(
        "|",
        "\\|",
      )} | ${code(variant.colorMode)} | ${yesNo(variant.default)} | ${list(
        variant.fontPairings.map((pairing) => `${pairing.heading} / ${pairing.body}`),
      )} | ${variant.signatureMotif.replaceAll("|", "\\|")} | ${list([...new Set([...(choicesByScaffold.get(variant.scaffoldId) ?? []), ...(variant.optionalDossierIds ?? [])])])} |`,
  );

  return [
    generatedHeader([
      "src/lib/gen/scaffold-variants/registry.ts",
      "config/scaffold-variants/<scaffold>/<variant>.json",
    ]),
    fingerprintComment(
      "config/scaffold-variants/<scaffold>/<variant>.json#runtime-projection",
      sortedVariants,
    ),
    "",
    "# Scaffold variants",
    "",
    `This catalog contains ${sortedVariants.length} variants accepted by the runtime registry for ${scaffolds.length} registered scaffolds.`,
    "Canonical owner: variant JSON files. Runtime consumer/parser: scaffold-variant registry. Strict shape validator: backoffice:test.",
    "",
    "| Scaffold | Variant | Label | Color mode | Default | Font pairings | Signature motif | Optional dossiers (including inherited) |",
    "|---|---|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

function renderModels(manifest, phaseCallers = {}) {
  const profileRows = Object.keys(manifest.buildProfiles.defaults)
    .sort(compareText)
    .map(
      (profile) =>
        `| ${code(profile)} | ${code(manifest.buildProfiles.defaults[profile])} | ${code(
          manifest.buildProfiles.envKeys[profile],
        )} |`,
    );
  const qualityRows = Object.entries(manifest.qualityToOwnEngineModel)
    .sort(([left], [right]) => compareText(left, right))
    .map(([quality, model]) => `| ${code(quality)} | ${code(model)} |`);
  const briefingRows = Object.keys(manifest.briefing?.defaults ?? {})
    .sort(compareText)
    .map(
      (workload) =>
        `| ${code(workload)} | ${code(manifest.briefing.defaults[workload])} | ${code(
          manifest.briefing.envKeys[workload],
        )} |`,
    );
  const tiers = listManifestTiers(manifest);
  const phases = listManifestPhases(manifest);
  const phaseHeader = `| Phase | ${tiers.map(code).join(" | ")} | Runtime caller |`;
  const phaseDivider = `|${["", ...tiers, ""].map(() => "---").join("|")}|`;
  const phaseRows = phases.map((phase) => {
    const models = tiers.map((tier) => code(manifest.phaseRouting.defaultByTier[tier][phase]));
    return `| ${code(phase)} | ${models.join(" | ")} | ${renderCallerCell(phaseCallers[phase] ?? [])} |`;
  });

  return [
    generatedHeader([
      "config/ai_models/manifest.json",
      "src/lib/ai-models/load-manifest.ts#getAiModelsManifest",
      "src/**/*.{ts,tsx}#resolvePhaseModel-literals",
    ]),
    fingerprintComment("config/ai_models/manifest.json#full-manifest", manifest),
    fingerprintComment("config/ai_models/manifest.json#model-summary", {
      buildProfiles: manifest.buildProfiles,
      qualityToOwnEngineModel: manifest.qualityToOwnEngineModel,
      briefing: {
        defaults: manifest.briefing?.defaults ?? {},
        envKeys: manifest.briefing?.envKeys ?? {},
      },
      phaseRouting: manifest.phaseRouting?.defaultByTier ?? {},
    }),
    fingerprintComment("src/**/*.{ts,tsx}#resolvePhaseModel-literals", phaseCallers),
    "",
    "# Models",
    "",
    "The runtime Zod loader validates this data before it reaches this document. Environment overrides still win at runtime.",
    "Canonical owner: committed AI-model manifest. Validator/runtime consumer: `getAiModelsManifest()` and model-selection code.",
    "",
    "## Build profiles",
    "",
    "| Profile | Default model | Override env key |",
    "|---|---|---|",
    ...profileRows,
    "",
    "## Quality mapping",
    "",
    "| Quality | Own-engine model |",
    "|---|---|",
    ...qualityRows,
    "",
    "## Briefing",
    "",
    "The layer before the code generator. `assist` is the client's selectable Deep Brief model (default for the legacy wire field `promptAssistModel`). `requestModel` is the server default for `/api/ai/brief` when the caller sends none. They are not duplicates even when both resolve to the same model id. `serverAuto*` is the create-chat fallback when the client did not already send a brief.",
    "",
    "This is **not** the Prompt-assist button in the chat input — that one is the `prompt_rewrite` workload.",
    "",
    "| Workload | Default model | Override env key |",
    "|---|---|---|",
    ...briefingRows,
    "",
    "## Phase routing",
    "",
    "A runtime caller is a non-test `src/` call to `resolvePhaseModel` or `resolvePhaseThinking` with this phase as a string literal.",
    "`src/lib/models/phase-routing.ts` is excluded because it resolves and summarizes routing; it does not invoke a phase.",
    "",
    phaseHeader,
    phaseDivider,
    ...phaseRows,
    "",
  ].join("\n");
}

async function loadControlPlaneEntries() {
  const registryDir = resolve(REPO_ROOT, "config/control-plane");
  const files = (await readdir(registryDir))
    .filter((file) => file.endsWith("-registry.json"))
    .sort(compareText);
  const entries = [];

  for (const file of files) {
    const parsed = JSON.parse(await readFile(resolve(registryDir, file), "utf8"));
    if (!Array.isArray(parsed.entries)) {
      throw new Error(`config/control-plane/${file} has no entries array.`);
    }
    for (const entry of parsed.entries) {
      entries.push({ ...entry, registry: file });
    }
  }
  return entries;
}

async function loadEnvPolicy() {
  return JSON.parse(await readFile(resolve(REPO_ROOT, "config/env-policy.json"), "utf8"));
}

async function loadStrictSchemas() {
  const schemaDir = resolve(REPO_ROOT, "docs/schemas/strict");
  const files = (await readdir(schemaDir))
    .filter((file) => file.endsWith(".schema.json"))
    .sort(compareText);
  return Promise.all(
    files.map(async (file) => ({
      path: `docs/schemas/strict/${file}`,
      schema: JSON.parse(await readFile(resolve(schemaDir, file), "utf8")),
    })),
  );
}

function qualityGateProjection(manifest) {
  return Object.fromEntries(
    Object.entries(manifest.qualityGateTiers).map(([lane, checks]) => [lane, [...checks]]),
  );
}

function dossierEnvPolicyProjection(dossiers) {
  return dossiers
    .flatMap((dossier) =>
      (dossier.envVars ?? []).map((envVar) => ({
        dossierId: dossier.id,
        capability: dossier.capability,
        key: envVar.key,
        required: envVar.required,
        enforcement: envVar.enforcement ?? "build",
        hasDemoDescription: Boolean(dossier.demoDescription),
      })),
    )
    .sort(
      (left, right) =>
        compareText(left.dossierId, right.dossierId) || compareText(left.key, right.key),
    );
}

function renderPolicies(entries, envPolicy, dossiers, manifest, strictSchemas) {
  const registryRows = entries
    .toSorted(
      (left, right) => compareText(left.registry, right.registry) || compareText(left.id, right.id),
    )
    .map(
      (entry) =>
        `| ${code(entry.id)} | ${code(entry.type)} | ${code(entry.sourceOfTruth)} | ${
          entry.validator ? code(entry.validator) : "—"
        } | ${code(entry.ciStatus)} | ${code(entry.runtimeStatus)} | ${yesNo(
          entry.runtimeEnforced,
        )} |`,
    );
  const gateProjection = qualityGateProjection(manifest);
  const gateRows = Object.entries(gateProjection).map(
    ([lane, checks]) =>
      `| ${code(lane)} | ${code(QUALITY_GATE_PHASE_BY_LANE[lane] ?? "unmapped")} | ${checks
        .map(code)
        .join(" → ")} |`,
  );
  const envProjection = envPolicyProjection(envPolicy);
  const envRows = envProjection.rules.map(
    (rule) =>
      `| ${code(rule.key)} | ${code(rule.classification)} | ${list(
        rule.recommendedVercelTargets,
      )} | ${yesNo(rule.knownEmptyOk)} | ${yesNo(rule.runtimeOnly)} |`,
  );
  const dossierProjection = dossierEnvPolicyProjection(dossiers);
  const dossierRows = dossierProjection.map(
    (entry) =>
      `| ${code(entry.dossierId)} | ${code(entry.capability)} | ${code(entry.key)} | ${yesNo(
        entry.required,
      )} | ${code(entry.enforcement)} | ${yesNo(entry.hasDemoDescription)} |`,
  );
  const previewSchema = strictSchemas.find(
    (entry) => entry.path === "docs/schemas/strict/preview-session-contract.schema.json",
  )?.schema;
  const previewResultEnums = previewSchema
    ? collectEnums(previewSchema)
        .filter((entry) => /failureKind|advisory|warning|error/i.test(entry.path))
        .map((entry) => `${code(entry.path)}: ${list(entry.values)}`)
    : [];

  return [
    generatedHeader([
      "config/control-plane/schema-registry.json",
      "config/control-plane/policy-registry.json",
      "config/ai_models/manifest.json#qualityGateTiers",
      "config/env-policy.json",
      "data/dossiers/{hard,soft}/*/manifest.json#envVars",
    ]),
    fingerprintComment(CONTRACT_DOC_COVERAGE.qualityGateTiers.source, gateProjection),
    fingerprintComment(CONTRACT_DOC_COVERAGE.envPolicy.source, envProjection),
    fingerprintComment("data/dossiers/{hard,soft}/*/manifest.json#env-policy", dossierProjection),
    fingerprintComment("config/control-plane/*-registry.json", entries),
    "",
    "# Policies",
    "",
    "## Quality-gate tiers",
    "",
    "| Lane | Phase | Ordered checks |",
    "|---|---|---|",
    ...gateRows,
    "",
    previewResultEnums.length > 0
      ? `Structured result enums from the preview contract: ${previewResultEnums.join("; ")}.`
      : "Preview result enums are projected in `schemas.generated.md`; this policy index emits only owner-backed gate and policy metadata.",
    "",
    "## Environment policy",
    "",
    "Only key names and policy metadata are emitted. Values and secret-like note text are excluded; notes participate only in the source fingerprint.",
    "",
    "| Key | Classification | Recommended targets | Empty allowed | Runtime-only |",
    "|---|---|---|---|---|",
    ...envRows,
    "",
    "## Dossier environment enforcement",
    "",
    "| Dossier | Capability | Key | Required | Enforcement | Key-less description |",
    "|---|---|---|---|---|---|",
    ...dossierRows,
    "",
    "## Control-plane registry",
    "",
    `This index contains ${entries.length} control-plane entries. It is a map to canonical owners, not a runtime policy layer.`,
    "",
    "| ID | Type | Canonical source | Validator | CI status | Runtime status | Runtime enforced |",
    "|---|---|---|---|---|---|---|",
    ...registryRows,
    "",
  ].join("\n");
}

function schemaEnumSummary(schema) {
  const enums = collectEnums(schema);
  if (enums.length === 0) return "—";
  return enums.map((entry) => `${code(entry.path)}: ${list(entry.values)}`).join("<br>");
}

function schemaValidatorSummary(path, controlPlaneEntries) {
  // Per-schema validator attribution requires an exact control-plane owner.
  // Expanding a glob here would claim that every matching mirror is exercised
  // by the same command, including forward declarations and non-JSON-Schema
  // strict contracts.
  const validators = controlPlaneEntries
    .filter((entry) => entry.sourceOfTruth === path)
    .map((entry) => entry.validator)
    .filter(Boolean);
  return list([...new Set(validators)].sort(compareText));
}

function schemaOwnerSummary(schema) {
  const owners = schemaRuntimeOwners(schema);
  if (owners.length === 0) return "—";
  const visible = owners.slice(0, 4);
  const suffix = owners.length > visible.length ? `, +${owners.length - visible.length} more` : "";
  return `${list(visible)}${suffix}`;
}

function renderSchemas(strictSchemas, controlPlaneEntries) {
  const fingerprints = strictSchemas.map(({ path, schema }) => fingerprintComment(path, schema));
  const rows = strictSchemas.map(({ path, schema }) => {
    const id = schema.$id ?? schema.id ?? path.split("/").at(-1);
    return `| ${code(id)} | ${schema.title ? String(schema.title).replaceAll("|", "\\|") : "—"} | ${code(
      path,
    )} | ${list(topLevelRequiredFields(schema))} | ${schemaEnumSummary(
      schema,
    )} | ${schemaValidatorSummary(path, controlPlaneEntries)} | ${schemaOwnerSummary(schema)} |`;
  });

  return [
    generatedHeader(["docs/schemas/strict/*.schema.json"]),
    ...fingerprints,
    "",
    "# Strict schema overview",
    "",
    `This index summarizes ${strictSchemas.length} strict schemas without dumping their full JSON definitions.`,
    "",
    "These JSON schemas are strict machine-readable mirrors. The table separates mirror path, validator and any declared runtime/type owner.",
    "",
    "| Schema | Title | Strict schema path | Top-level required | Public enums | Validator | Declared runtime/type owners |",
    "|---|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

export async function loadContractDocInputs() {
  const {
    getAllDossiers,
    dossierRequiresF3,
    getAllScaffolds,
    getScaffoldIds,
    getVariantsForScaffold,
    getAiModelsManifest,
    resolveDossierGroup,
    getF2MutedIntegrationCapabilities,
    loadAlinaRegisterInputs,
    renderAlinaRegister,
  } = await loadRuntimeBindings();
  const scaffoldIds = getScaffoldIds();
  return {
    alinaRegister: loadAlinaRegisterInputs(),
    renderAlinaRegister,
    dossiers: getAllDossiers(),
    scaffolds: getAllScaffolds(),
    scaffoldIds,
    variants: scaffoldIds.flatMap((scaffoldId) => getVariantsForScaffold(scaffoldId)),
    modelManifest: getAiModelsManifest(),
    dossierRequiresF3,
    resolveDossierGroup,
    f2MutedCapabilities: getF2MutedIntegrationCapabilities(),
    controlPlaneEntries: await loadControlPlaneEntries(),
    envPolicy: await loadEnvPolicy(),
    strictSchemas: await loadStrictSchemas(),
    phaseCallers: await collectPhaseCallersFromSource(),
  };
}

export async function buildGeneratedDocs(overrides = {}) {
  const inputs = { ...(await loadContractDocInputs()), ...overrides };
  const {
    dossiers,
    scaffolds,
    variants,
    modelManifest,
    dossierRequiresF3,
    resolveDossierGroup,
    f2MutedCapabilities,
    controlPlaneEntries,
    envPolicy,
    strictSchemas,
    phaseCallers,
    alinaRegister,
    renderAlinaRegister,
  } = inputs;
  if (dossiers.length === 0) {
    throw new Error("The runtime dossier registry returned no validated dossiers.");
  }

  const rawDocs = new Map([
    [
      GENERATED_DOC_FAMILIES.capabilities.output,
      renderCapabilities(dossiers, dossierRequiresF3, resolveDossierGroup, f2MutedCapabilities),
    ],
    [
      GENERATED_DOC_FAMILIES.dossiers.output,
      renderDossiers(dossiers, dossierRequiresF3, resolveDossierGroup, f2MutedCapabilities),
    ],
    [GENERATED_DOC_FAMILIES.scaffolds.output, renderScaffolds(scaffolds)],
    [GENERATED_DOC_FAMILIES.variants.output, renderVariants(variants, scaffolds)],
    [GENERATED_DOC_FAMILIES.models.output, renderModels(modelManifest, phaseCallers)],
    [
      GENERATED_DOC_FAMILIES.policies.output,
      renderPolicies(controlPlaneEntries, envPolicy, dossiers, modelManifest, strictSchemas),
    ],
    [GENERATED_DOC_FAMILIES.schemas.output, renderSchemas(strictSchemas, controlPlaneEntries)],
    [
      GENERATED_DOC_FAMILIES.alina.output,
      renderAlinaRegister(alinaRegister, GENERATED_DOC_FAMILIES.alina.sources),
    ],
  ]);
  const docs = new Map();
  for (const [path, contents] of rawDocs) {
    docs.set(path, await format(contents, { parser: "markdown" }));
  }
  return docs;
}

export async function writeGeneratedDocs() {
  const docs = await buildGeneratedDocs();
  for (const [path, contents] of docs) {
    const absolutePath = resolve(REPO_ROOT, path);
    await mkdir(dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents, "utf8");
    console.log(`[docs:generate] wrote ${path}`);
  }
}

async function listCommittedGeneratedDocs() {
  try {
    return (await readdir(resolve(REPO_ROOT, GENERATED_DIR)))
      .filter((name) => name.endsWith(".generated.md"))
      .map((name) => `${GENERATED_DIR}/${name}`)
      .sort(compareText);
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") return [];
    throw error;
  }
}

export async function findContractDocDrift(options = {}) {
  const expectedDocs = options.expectedDocs ?? (await buildGeneratedDocs());
  const readCommitted =
    options.readCommitted ?? ((path) => readFile(resolve(REPO_ROOT, path), "utf8"));
  const listCommitted = options.listCommitted ?? listCommittedGeneratedDocs;
  const drift = [];

  for (const [path, expected] of expectedDocs) {
    let actual;
    try {
      actual = await readCommitted(path);
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") {
        drift.push({ path, reason: "missing" });
        continue;
      }
      throw error;
    }
    if (actual !== expected) drift.push({ path, reason: "out of date" });
  }
  const expectedPaths = new Set(expectedDocs.keys());
  for (const rawPath of await listCommitted()) {
    const path = rawPath.includes("/") ? rawPath : `${GENERATED_DIR}/${rawPath}`;
    if (path.endsWith(".generated.md") && !expectedPaths.has(path)) {
      drift.push({ path, reason: "unexpected" });
    }
  }
  return drift;
}
