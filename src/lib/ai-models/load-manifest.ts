import { z } from "zod";
import rawManifest from "../../../config/ai_models/manifest.json";

const docLinkSchema = z.object({
  vendor: z.string(),
  title: z.string(),
  url: z.string().url(),
  /** What this doc describes: direct OpenAI/Anthropic APIs vs gateway proxy vs SDK. */
  appliesTo: z.enum(["direct_provider_api", "sdk_or_tooling"]).optional(),
});

const tokenBudgetSchema = z.object({
  envKey: z.string(),
  default: z.number(),
  min: z.number(),
  max: z.number(),
});

const intTimeoutSchema = z.object({
  envKey: z.string(),
  default: z.number(),
  min: z.number(),
  max: z.number(),
});

const numericEnvSettingSchema = z.object({
  envKey: z.string(),
  default: z.number(),
  min: z.number(),
  max: z.number(),
});

const _buildProfileIdSchema = z.enum(["premium", "pro", "max", "codex", "anthropic", "ultra", "ultra-opus", "super"]);
const _generationPhaseSchema = z.enum([
  "planner",
  "generator",
  "fixer",
  "verifier",
  "deploy-assistant",
]);
const reasoningEffortSchema = z.enum(["none", "low", "medium", "high", "xhigh", "max"]);
/** Same values as `OPENAI_SERVICE_TIERS` in `@/lib/openai/service-tier`. */
const serviceTierSchema = z.enum(["default", "auto", "flex", "priority"]);
const reasoningModeSchema = z.enum(["standard", "pro"]);

const buildProfilesSchema = z.object({
  defaults: z.object({
    premium: z.string(),
    pro: z.string(),
    max: z.string(),
    codex: z.string(),
    anthropic: z.string(),
    ultra: z.string(),
    "ultra-opus": z.string(),
    super: z.string(),
  }),
  envKeys: z.object({
    premium: z.string(),
    pro: z.string(),
    max: z.string(),
    codex: z.string(),
    anthropic: z.string(),
    ultra: z.string(),
    "ultra-opus": z.string(),
    super: z.string(),
  }),
});

const _qualityLevelSchema = z.enum(["light", "standard", "pro", "premium", "max"]);

const briefingSchema = z.object({
  defaults: z.object({
    assist: z.string(),
    requestModel: z.string(),
    serverAutoOpenAI: z.string(),
    serverAutoAnthropic: z.string(),
  }),
  envKeys: z.object({
    assist: z.string(),
    requestModel: z.string(),
    serverAutoOpenAI: z.string(),
    serverAutoAnthropic: z.string(),
  }),
  allowed: z.object({
    gatewayClassModels: z.array(z.string()),
    anthropicDirectModels: z.array(z.string()),
    // Unified view (union of gatewayClassModels + anthropicDirectModels).
    // Preferred accessor for new callers — see getPromptAssistAllowedFromManifest().
    models: z.array(z.string()).optional(),
  }),
  notes: z.string().optional(),
});

const phaseRoutingTierSchema = z.object({
  planner: z.string(),
  generator: z.string(),
  fixer: z.string(),
  verifier: z.string(),
  "deploy-assistant": z.string(),
});

const phaseThinkingSchema = z.object({
  thinking: z.boolean(),
  reasoningEffort: reasoningEffortSchema,
  reasoningMode: reasoningModeSchema.optional(),
});

const phaseThinkingTierSchema = z.object({
  planner: phaseThinkingSchema,
  generator: phaseThinkingSchema,
  fixer: phaseThinkingSchema,
  verifier: phaseThinkingSchema,
  "deploy-assistant": phaseThinkingSchema,
});

const phaseRoutingSchema = z.object({
  defaultByTier: z.object({
    premium: phaseRoutingTierSchema,
    pro: phaseRoutingTierSchema,
    max: phaseRoutingTierSchema,
    codex: phaseRoutingTierSchema,
    anthropic: phaseRoutingTierSchema,
    ultra: phaseRoutingTierSchema,
    "ultra-opus": phaseRoutingTierSchema,
    super: phaseRoutingTierSchema,
  }),
  thinkingByTier: z
    .object({
      premium: phaseThinkingTierSchema,
      pro: phaseThinkingTierSchema,
      max: phaseThinkingTierSchema,
      codex: phaseThinkingTierSchema,
      anthropic: phaseThinkingTierSchema,
      ultra: phaseThinkingTierSchema,
      "ultra-opus": phaseThinkingTierSchema,
      super: phaseThinkingTierSchema,
    })
    .optional(),
  notes: z.string().optional(),
});

const repairPoliciesSchema = z.object({
  deterministicAutofixPasses: z.number().int().positive(),
  syntaxFixPasses: z.number().int().positive(),
  manualRepairRouteLlmPasses: z.number().int().positive(),
  serverRepairPasses: z.number().int().positive(),
  repairAcceptTimeoutMinutes: z.number().int().min(1).max(120),
  partialFileRepairMaxAttempts: z.number().int().min(1).max(3),
});

const qualityGateCheckSchema = z.enum(["typecheck", "build", "lint"]);

const qualityGateTiersSchema = z.object({
  designPreview: z.array(qualityGateCheckSchema).min(1),
  integrationsBuild: z.array(qualityGateCheckSchema).min(1),
});

const promptOrchestrationSchema = z.object({
  hardCaps: z.object({
    maxChatMessageChars: numericEnvSettingSchema,
    warnChatMessageChars: numericEnvSettingSchema,
    maxChatSystemChars: numericEnvSettingSchema,
    warnChatSystemChars: numericEnvSettingSchema,
    maxPromptHandoffChars: numericEnvSettingSchema,
    maxAiBriefPromptChars: numericEnvSettingSchema,
  }),
  softTargets: z.object({
    freeformChars: numericEnvSettingSchema,
    wizardChars: numericEnvSettingSchema,
    auditChars: numericEnvSettingSchema,
    templateChars: numericEnvSettingSchema,
    followupChars: numericEnvSettingSchema,
    technicalChars: numericEnvSettingSchema,
    appChars: numericEnvSettingSchema,
  }),
  phaseThresholds: z.object({
    defaultChars: numericEnvSettingSchema,
    auditChars: numericEnvSettingSchema,
  }),
});

const postGenerationPassesSchema = z.object({
  verifierMaxOutputTokens: tokenBudgetSchema,
  verifierTimeoutMs: intTimeoutSchema,
  verifierSnippetCharsPerFile: numericEnvSettingSchema,
});

const contractProviderRuleSchema = z.object({
  kind: z.enum(["database", "auth", "payment", "integration"]),
  providerKey: z.string(),
  dossierCapability: z.string().optional(),
  methodOnly: z.boolean().optional(),
  packageRoots: z.array(z.string()).optional(),
  provider: z.string(),
  name: z.string(),
  envVars: z.array(z.string()),
  matchPatterns: z.array(z.string()),
  purposePatterns: z.array(z.string()).optional(),
  status: z.enum(["chosen", "unresolved", "optional"]).optional(),
  reason: z.string(),
});

const preGenerationContractsConfigSchema = z.object({
  defaults: z.object({
    fallbackDatabaseProvider: z.string(),
    fallbackAuthProvider: z.string(),
    fallbackPaymentProvider: z.string(),
  }),
  providerRules: z.array(contractProviderRuleSchema),
});

const workloadSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  invocation: z.string(),
  provider: z.string(),
  codeEntry: z.array(z.string()),
  authEnv: z.array(z.string()),
  defaultModel: z.string().optional(),
  fallbackModels: z.array(z.string()).optional(),
  /**
   * Subset of `defaultModel` + `fallbackModels` that may receive images. A
   * workload without this key has no vision path; callers must then send text
   * only. Declared here so the field is a contract instead of a convention —
   * Zod strips unknown keys, so an undeclared field would vanish for TS callers
   * while Python read it, and the two surfaces would drift silently.
   */
  visionModels: z.array(z.string()).optional(),
  /** Requested OpenAI effort; see {@link getWorkloadReasoningEffortFromManifest}. */
  reasoningEffort: reasoningEffortSchema.optional(),
  /**
   * OpenAI service tier for the workload's calls; missing = `default`.
   * `OPENAI_SERVICE_TIER` overrides it. See {@link getWorkloadServiceTierFromManifest}.
   */
  serviceTier: serviceTierSchema.optional(),
  envOverrides: z.record(z.string(), z.string()).optional(),
  tokenBudget: tokenBudgetSchema.optional(),
  notes: z.string().optional(),
  anthropicModelIdNormalization: z.string().optional(),
  docLinks: z.array(docLinkSchema).optional(),
});

const embeddingEntrySchema = z.object({
  model: z.string(),
  dimensions: z.number().optional(),
  codeEntry: z.array(z.string()).optional(),
});

/**
 * Backoffice 2.0 fas 6 — matching strategy switch.
 *
 * `keyword`   = deterministic regex/keyword matching (today's default for
 *               intent + capability + domain inference).
 * `embedding` = precomputed embedding + cosine similarity (today's default
 *               for scaffold + variant selection).
 * `small-llm` = manifest-gated small-LLM classifier (workloads.match_classifier)
 *               with fail-safe fallback to the deterministic result.
 * `shadow`    = today's path still decides; the structured interpretation is
 *               computed next to it and the difference is logged
 *               (`[interpretation] diff`). Plan: docs/plans/active/
 *               2026-12-08-tolkning-i-stallet-for-ord §5.9.
 * `interpretation` = the validated interpretation decides; without one the
 *               point keeps a safe default that never reads words.
 *
 * A point honours `shadow`/`interpretation` only once code for it is wired
 * ({@link INTERPRETATION_MODES_WIRED}); until then both resolve to keyword.
 */
const matchStrategyEnum = z.enum(["keyword", "embedding", "small-llm", "shadow", "interpretation"]);
export type MatchStrategy = z.infer<typeof matchStrategyEnum>;

/** Matching points that can be routed via {@link getMatchStrategy}. */
export const MATCH_POINTS = [
  "followUpIntent",
  "capabilityDetection",
  "scaffoldSelection",
  "variantSelection",
  "domainInference",
  "routePlan",
  "alinaTools",
  "alinaContextModel",
  "integrationContracts",
  "auditCapabilities",
] as const;
export type MatchPoint = (typeof MATCH_POINTS)[number];

const matchingSchema = z.object({
  followUpIntent: matchStrategyEnum.optional(),
  capabilityDetection: matchStrategyEnum.optional(),
  scaffoldSelection: matchStrategyEnum.optional(),
  variantSelection: matchStrategyEnum.optional(),
  domainInference: matchStrategyEnum.optional(),
  routePlan: matchStrategyEnum.optional(),
  alinaTools: matchStrategyEnum.optional(),
  alinaContextModel: matchStrategyEnum.optional(),
  integrationContracts: matchStrategyEnum.optional(),
  auditCapabilities: matchStrategyEnum.optional(),
  notes: z.string().optional(),
});

const generatedSiteIntegrationPlaceholdersSchema = z.object({
  harmlessEnvFragmentFile: z.string(),
  tier3StubEnvFragmentFile: z.string(),
  preGenerationContractsEntry: z.string().optional(),
  notes: z.string().optional(),
});

/** Runtime-wired per-tier briefing model overrides. */
function tierKeyedSchema<T extends z.ZodTypeAny>(inner: T) {
  return z.object({
    premium: inner,
    pro: inner,
    max: inner,
    codex: inner,
    anthropic: inner,
    ultra: inner,
    "ultra-opus": inner,
    super: inner,
  });
}

const perTierBriefingEntrySchema = z.object({
  briefingModel: z.string(),
});

const perTierBriefingSchema = tierKeyedSchema(perTierBriefingEntrySchema);

export const aiModelsManifestSchema = z.object({
  schemaVersion: z.number().int().positive(),
  title: z.string().optional(),
  description: z.string().optional(),
  /** Short note: primary vendor docs here target direct provider API calls. */
  documentationDirectApiNote: z.string().optional(),
  docLinks: z.array(docLinkSchema).optional(),
  buildProfiles: buildProfilesSchema,
  qualityToOwnEngineModel: z
    .object({
      light: z.string(),
      standard: z.string(),
      pro: z.string(),
      premium: z.string(),
      max: z.string(),
    })
    .optional(),
  briefing: briefingSchema,
  phaseRouting: phaseRoutingSchema,
  repairPolicies: repairPoliciesSchema,
  qualityGateTiers: qualityGateTiersSchema,
  perTierBriefing: perTierBriefingSchema.optional(),
  promptOrchestration: promptOrchestrationSchema,
  postGenerationPasses: postGenerationPassesSchema,
  preGenerationContracts: preGenerationContractsConfigSchema,
  tokenBudgets: z.object({
    engineMaxOutputTokens: tokenBudgetSchema,
    autofixMaxOutputTokens: tokenBudgetSchema,
    assistMaxOutputTokens: tokenBudgetSchema,
  }),
  routeTimeouts: z.object({
    engineRouteMaxDurationSeconds: intTimeoutSchema,
    assistRouteMaxDurationSeconds: intTimeoutSchema,
    streamSafetyTimeoutMs: intTimeoutSchema,
    verifyRepairRouteMaxDurationSeconds: intTimeoutSchema,
  }),
  embeddingModels: z.record(z.string(), embeddingEntrySchema).optional(),
  // Backoffice 2.0 fas 6 — optional per matching-point strategy switch.
  // Omitting it (or any point) keeps the current-default method, so the
  // switch is a no-op until a point is explicitly set to a new strategy.
  matching: matchingSchema.optional(),
  generatedSiteIntegrationPlaceholders: generatedSiteIntegrationPlaceholdersSchema.optional(),
  workloads: z.array(workloadSchema),
});

export type AiModelsManifest = z.infer<typeof aiModelsManifestSchema>;
export type BuildProfileId = z.infer<typeof _buildProfileIdSchema>;
export type QualityLevelFromManifest = z.infer<typeof _qualityLevelSchema>;
export type GenerationPhaseFromManifest = z.infer<typeof _generationPhaseSchema>;
export type ReasoningEffortFromManifest = z.infer<typeof reasoningEffortSchema>;
export type ServiceTierFromManifest = z.infer<typeof serviceTierSchema>;
export type ReasoningModeFromManifest = z.infer<typeof reasoningModeSchema>;
export type PhaseRoutingTierFromManifest = z.infer<typeof phaseRoutingTierSchema>;
export type PhaseThinkingConfigFromManifest = z.infer<typeof phaseThinkingSchema>;
export type PhaseThinkingTierFromManifest = z.infer<typeof phaseThinkingTierSchema>;
export type RepairPoliciesFromManifest = z.infer<typeof repairPoliciesSchema>;
export type QualityGateTiersFromManifest = z.infer<typeof qualityGateTiersSchema>;
export type PromptOrchestrationFromManifest = z.infer<typeof promptOrchestrationSchema>;
export type PostGenerationPassesFromManifest = z.infer<typeof postGenerationPassesSchema>;
export type ContractProviderRuleFromManifest = z.infer<typeof contractProviderRuleSchema>;
export type PreGenerationContractsConfigFromManifest = z.infer<
  typeof preGenerationContractsConfigSchema
>;
export type PerTierBriefingFromManifest = z.infer<typeof perTierBriefingSchema>;

function parseManifest(): AiModelsManifest {
  const parsed = aiModelsManifestSchema.safeParse(rawManifest);
  if (!parsed.success) {
    const detail = parsed.error.flatten();
    throw new Error(
      `[sajtmaskin] Invalid config/ai_models/manifest.json: ${JSON.stringify(detail)}`,
    );
  }
  return parsed.data;
}

let cached: AiModelsManifest | null = null;

const DEFAULT_PHASE_THINKING_BY_TIER: Record<BuildProfileId, PhaseThinkingTierFromManifest> = {
  premium: {
    planner: { thinking: true, reasoningEffort: "xhigh", reasoningMode: "standard" },
    generator: { thinking: true, reasoningEffort: "xhigh", reasoningMode: "standard" },
    fixer: { thinking: false, reasoningEffort: "high" },
    verifier: { thinking: false, reasoningEffort: "medium" },
    "deploy-assistant": { thinking: false, reasoningEffort: "medium" },
  },
  pro: {
    planner: { thinking: true, reasoningEffort: "high", reasoningMode: "standard" },
    generator: { thinking: true, reasoningEffort: "high", reasoningMode: "standard" },
    fixer: { thinking: false, reasoningEffort: "medium" },
    verifier: { thinking: false, reasoningEffort: "medium" },
    "deploy-assistant": { thinking: false, reasoningEffort: "medium" },
  },
  max: {
    planner: { thinking: true, reasoningEffort: "xhigh", reasoningMode: "standard" },
    generator: { thinking: true, reasoningEffort: "xhigh", reasoningMode: "standard" },
    fixer: { thinking: false, reasoningEffort: "medium" },
    verifier: { thinking: false, reasoningEffort: "medium" },
    "deploy-assistant": { thinking: false, reasoningEffort: "medium" },
  },
  codex: {
    planner: { thinking: true, reasoningEffort: "xhigh", reasoningMode: "standard" },
    generator: { thinking: true, reasoningEffort: "xhigh", reasoningMode: "standard" },
    fixer: { thinking: false, reasoningEffort: "medium" },
    verifier: { thinking: false, reasoningEffort: "medium" },
    "deploy-assistant": { thinking: false, reasoningEffort: "medium" },
  },
  anthropic: {
    planner: { thinking: true, reasoningEffort: "high" },
    generator: { thinking: true, reasoningEffort: "high" },
    fixer: { thinking: false, reasoningEffort: "medium" },
    verifier: { thinking: false, reasoningEffort: "medium" },
    "deploy-assistant": { thinking: false, reasoningEffort: "medium" },
  },
  ultra: {
    planner: { thinking: true, reasoningEffort: "xhigh", reasoningMode: "standard" },
    generator: { thinking: true, reasoningEffort: "xhigh", reasoningMode: "standard" },
    fixer: { thinking: true, reasoningEffort: "high" },
    verifier: { thinking: true, reasoningEffort: "high" },
    "deploy-assistant": { thinking: false, reasoningEffort: "medium" },
  },
  "ultra-opus": {
    planner: { thinking: true, reasoningEffort: "xhigh" },
    generator: { thinking: true, reasoningEffort: "xhigh" },
    fixer: { thinking: true, reasoningEffort: "high" },
    verifier: { thinking: true, reasoningEffort: "high" },
    "deploy-assistant": { thinking: false, reasoningEffort: "medium" },
  },
  super: {
    planner: { thinking: true, reasoningEffort: "high" },
    generator: { thinking: true, reasoningEffort: "high" },
    fixer: { thinking: true, reasoningEffort: "high" },
    verifier: { thinking: true, reasoningEffort: "high" },
    "deploy-assistant": { thinking: false, reasoningEffort: "medium" },
  },
};

/** Validated manifest (throws at first access if JSON is invalid). */
export function getAiModelsManifest(): AiModelsManifest {
  if (!cached) cached = parseManifest();
  return cached;
}

export function getBuildProfileDefaultOwnEngineModel(profile: BuildProfileId): string {
  return getAiModelsManifest().buildProfiles.defaults[profile];
}

export function getDefaultMaxTierOwnEngineModel(): string {
  return getBuildProfileDefaultOwnEngineModel("max");
}

export function getQualityToOwnEngineModels(): Record<QualityLevelFromManifest, string> {
  const m = getAiModelsManifest();
  const q = m.qualityToOwnEngineModel;
  if (!q) {
    throw new Error("[sajtmaskin] manifest.json missing qualityToOwnEngineModel");
  }
  return q;
}

export function getPromptAssistAllowedFromManifest(): {
  gatewayClassModels: readonly string[];
  anthropicDirectModels: readonly string[];
  /**
   * Unified allow-list (gateway-class + anthropic-direct) with provider implicit in the id prefix.
   * Falls back to the concatenation of the two legacy arrays when the manifest omits `models`,
   * so consumers can safely rely on this field regardless of manifest revision.
   */
  models: readonly string[];
} {
  const a = getAiModelsManifest().briefing.allowed;
  const models = a.models ?? [...a.gatewayClassModels, ...a.anthropicDirectModels];
  return {
    gatewayClassModels: a.gatewayClassModels,
    anthropicDirectModels: a.anthropicDirectModels,
    models,
  };
}

export function getBriefingDefaultsFromManifest(): z.infer<typeof briefingSchema>["defaults"] {
  const briefing = getAiModelsManifest().briefing;
  if (!briefing) {
    throw new Error("[sajtmaskin] manifest.json missing briefing defaults");
  }
  return briefing.defaults;
}

export function getBriefingEnvKeysFromManifest(): z.infer<typeof briefingSchema>["envKeys"] {
  const briefing = getAiModelsManifest().briefing;
  if (!briefing) {
    throw new Error("[sajtmaskin] manifest.json missing briefing envKeys");
  }
  return briefing.envKeys;
}

export function getPhaseRoutingFromManifest(): Record<
  BuildProfileId,
  PhaseRoutingTierFromManifest
> {
  const phaseRouting = getAiModelsManifest().phaseRouting;
  if (!phaseRouting) {
    throw new Error("[sajtmaskin] manifest.json missing phaseRouting");
  }
  return phaseRouting.defaultByTier;
}

export function getPhaseThinkingFromManifest(): Record<
  BuildProfileId,
  PhaseThinkingTierFromManifest
> {
  const phaseRouting = getAiModelsManifest().phaseRouting;
  if (!phaseRouting) {
    throw new Error("[sajtmaskin] manifest.json missing phaseRouting");
  }
  return phaseRouting.thinkingByTier ?? DEFAULT_PHASE_THINKING_BY_TIER;
}

export function getRepairPoliciesFromManifest(): RepairPoliciesFromManifest {
  const repairPolicies = getAiModelsManifest().repairPolicies;
  return repairPolicies;
}

export function getQualityGateTiersFromManifest(): QualityGateTiersFromManifest {
  return getAiModelsManifest().qualityGateTiers;
}

export function getPromptOrchestrationFromManifest(): PromptOrchestrationFromManifest {
  return getAiModelsManifest().promptOrchestration;
}

export function getPostGenerationPassesFromManifest(): PostGenerationPassesFromManifest {
  return getAiModelsManifest().postGenerationPasses;
}

export function getPreGenerationContractsConfigFromManifest(): PreGenerationContractsConfigFromManifest {
  return getAiModelsManifest().preGenerationContracts;
}

function getWorkloadByIdFromManifest(
  workloadId: string,
): AiModelsManifest["workloads"][number] | undefined {
  return getAiModelsManifest().workloads.find((workload) => workload.id === workloadId);
}

export function getWorkloadDefaultModelFromManifest(workloadId: string): string | undefined {
  return getWorkloadByIdFromManifest(workloadId)?.defaultModel;
}

export function getWorkloadFallbackModelsFromManifest(workloadId: string): readonly string[] {
  return getWorkloadByIdFromManifest(workloadId)?.fallbackModels ?? [];
}

/**
 * Requested OpenAI reasoning effort for a workload. Raw value: callers must
 * clamp it per model (`clampOpenAIReasoningEffort`) because one workload can
 * fall back across models with different effort ranges.
 */
export function getWorkloadReasoningEffortFromManifest(
  workloadId: string,
): ReasoningEffortFromManifest | undefined {
  return getWorkloadByIdFromManifest(workloadId)?.reasoningEffort;
}

/**
 * OpenAI service tier the manifest asks for on a workload, or `undefined` when
 * it declares none (the call then runs on `default`). Raw value: resolve it
 * with `resolveWorkloadServiceTier` so `OPENAI_SERVICE_TIER` can override it.
 */
export function getWorkloadServiceTierFromManifest(
  workloadId: string,
): ServiceTierFromManifest | undefined {
  return getWorkloadByIdFromManifest(workloadId)?.serviceTier;
}

/**
 * Default matching strategy per point = the method used today. Keeping these
 * here (and not requiring the manifest to declare them) guarantees that the
 * matchStrategy switch is a strict no-op until a point is explicitly set to a
 * different strategy in `config/ai_models/manifest.json` `matching`.
 */
const MATCH_STRATEGY_DEFAULTS: Record<MatchPoint, MatchStrategy> = {
  followUpIntent: "keyword",
  capabilityDetection: "keyword",
  scaffoldSelection: "embedding",
  variantSelection: "embedding",
  domainInference: "keyword",
  routePlan: "keyword",
  alinaTools: "keyword",
  alinaContextModel: "keyword",
  integrationContracts: "keyword",
  auditCapabilities: "keyword",
};

/**
 * Deployment-scoped override per matching point: `SAJTMASKIN_MATCH_<POINT>`
 * (`followUpIntent` → `SAJTMASKIN_MATCH_FOLLOW_UP_INTENT`).
 *
 * The manifest is one file shared by every environment and reaches production
 * at the next promote, so it cannot express "shadow on staging only". The env
 * key lets one Vercel environment trial a strategy while the manifest (and
 * therefore production) stays on its default.
 */
export function matchStrategyEnvKey(point: MatchPoint): string {
  return `SAJTMASKIN_MATCH_${point.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}`;
}

export const MATCH_FOLLOW_UP_INTENT_ENV_KEY = matchStrategyEnvKey("followUpIntent");

/**
 * Env values each point accepts. A value without a wired path for the point
 * (for example `embedding` for `followUpIntent`) would only be a confusing
 * spelling of the default, so it is not accepted. A point with an empty list
 * is manifest-only; each env key is registered in `config/env-policy.json`
 * and `src/lib/env.ts` in the same change that adds values here.
 */
const MATCH_ENV_STRATEGIES: Record<MatchPoint, readonly MatchStrategy[]> = {
  followUpIntent: ["keyword", "small-llm"],
  // PR-3 wired the shadow diff; PR-4 lets the validated interpretation decide.
  capabilityDetection: ["keyword", "shadow", "interpretation"],
  // PR-7: the brief's `starter` and `domainProfile` (scaffolds/starter.ts,
  // domain-interpretation.ts). `embedding`/`keyword` name today's path.
  scaffoldSelection: ["embedding", "shadow", "interpretation"],
  variantSelection: ["embedding", "shadow", "interpretation"],
  domainInference: ["keyword", "shadow", "interpretation"],
  // PR-8: pages and quality from the first-build brief (route-plan/route-interpretation.ts).
  routePlan: ["keyword", "shadow", "interpretation"],
  // PR-10: Alina's lookup shortcuts and the wordless context/model shadow
  // (src/lib/openclaw/alina-interpretation.ts). The model choice (H23) only
  // gets the shadow (D10).
  alinaTools: ["keyword", "shadow", "interpretation"],
  alinaContextModel: ["keyword", "shadow"],
  // PR-5: provider contracts and dataMode, and the site analysis's capability seeds.
  integrationContracts: ["keyword", "shadow", "interpretation"],
  auditCapabilities: ["keyword", "shadow", "interpretation"],
};

/**
 * Read on every call (no module-level cache) so a changed value applies to a
 * warm serverless instance and tests can set it per case. Unset, empty or
 * unrecognised values return `null`: a typo must leave the manifest in charge
 * rather than silently pick a strategy nobody asked for.
 *
 * Parsed inline on purpose. This module is part of the dossier materializer's
 * import closure, which the acceptance workflow watches file by file
 * (`dossier-acceptance-workflow.test.ts`); pulling in a shared env helper for
 * one trim would widen that contract.
 */
function readMatchStrategyOverride(point: MatchPoint): MatchStrategy | null {
  const allowed = MATCH_ENV_STRATEGIES[point];
  if (allowed.length === 0) return null;
  const raw = process.env[matchStrategyEnvKey(point)]?.trim().toLowerCase();
  return allowed.find((strategy) => strategy === raw) ?? null;
}

/**
 * Resolve the configured matching strategy for a point: the env override
 * ({@link matchStrategyEnvKey}) when the point accepts it, else the manifest,
 * else the current-default method.
 */
export function getMatchStrategy(point: MatchPoint): MatchStrategy {
  const override = readMatchStrategyOverride(point);
  if (override) return override;
  const configured = getAiModelsManifest().matching?.[point];
  return configured ?? MATCH_STRATEGY_DEFAULTS[point];
}

export type InterpretationMode = "keyword" | "shadow" | "interpretation";

/**
 * Which of `shadow`/`interpretation` each point has wired in code. PR-3 wired
 * `capabilityDetection: ["shadow"]` (v2 follow-up interpretation in
 * site-brief-generation.ts, shadow diff in resolve-base.ts); PR-4 adds
 * `interpretation` for it (the validated interpretation selects capabilities,
 * safe default without one). PR-7 wires the starter points (`starter` in the
 * first-build brief) and `domainInference` (the brief's `domainProfile`,
 * `motionLevel`, `seasonalHints`). PR-8 wires `routePlan` (the brief's
 * `pages` and `qualityBar` on the first build). PR-10 wires `alinaTools`
 * (shadow, interpretation) and `alinaContextModel` (shadow only). PR-5 wires
 * `integrationContracts` (provider contracts and `dataMode` from the
 * decision; it reads the decision that `capabilityDetection = interpretation`
 * makes and stays on today's path without one) and `auditCapabilities` (a
 * site analysis seeds no capability from its words; the seeds become
 * suggestions).
 */
const INTERPRETATION_MODES_WIRED: Record<MatchPoint, readonly InterpretationMode[]> = {
  followUpIntent: [],
  capabilityDetection: ["shadow", "interpretation"],
  scaffoldSelection: ["shadow", "interpretation"],
  variantSelection: ["shadow", "interpretation"],
  domainInference: ["shadow", "interpretation"],
  routePlan: ["shadow", "interpretation"],
  alinaTools: ["shadow", "interpretation"],
  alinaContextModel: ["shadow"],
  integrationContracts: ["shadow", "interpretation"],
  auditCapabilities: ["shadow", "interpretation"],
};

/**
 * The interpretation axis of the switch for one point. `keyword` means
 * today's path (whatever keyword/embedding/small-llm method the point uses);
 * a configured mode the point has not wired also resolves to `keyword`, so a
 * premature manifest edit cannot hand a decision to unfinished code.
 */
export function getInterpretationMode(point: MatchPoint): InterpretationMode {
  const strategy = getMatchStrategy(point);
  if (strategy !== "shadow" && strategy !== "interpretation") return "keyword";
  return INTERPRETATION_MODES_WIRED[point].includes(strategy) ? strategy : "keyword";
}

/**
 * Read-only accessor for the per-tier briefing override. Its optional shape
 * preserves the global briefing default as a compatibility fallback.
 */
export function getPerTierBriefingFromManifest(): PerTierBriefingFromManifest | undefined {
  return getAiModelsManifest().perTierBriefing;
}

/** Metadata for generated-site preview env placeholders (see config/ai_models/). */
export function getGeneratedSiteIntegrationPlaceholdersMeta():
  z.infer<typeof generatedSiteIntegrationPlaceholdersSchema> | undefined {
  return getAiModelsManifest().generatedSiteIntegrationPlaceholders;
}
