/**
 * Integration env names and codegen contracts for the builder.
 *
 * Central registry for **models, workloads, and preview placeholders** lives under
 * `config/ai_models/` (`manifest.json` + `40-harmless-placeholders.env.txt`
 * + `41-tier3-stub-placeholders.env.txt`). Contract provider metadata now
 * comes from `config/ai_models/manifest.json` so dashboard + runtime can
 * stay in sync.
 */
import { getPreGenerationContractsConfigFromManifest } from "@/lib/ai-models/load-manifest";
import type { BuildIntent } from "@/lib/builder/build-intent";
import {
  hasNegatedAuthIntent,
  hasNegatedBackendIntent,
  hasNegatedPaymentIntent,
  isTermFullyNegated,
  isVisualOnlyFollowUpPrompt,
} from "@/lib/builder/prompt-negation";
import type { InferredCapabilities } from "../capability-inference";
import type {
  PlanContracts,
  PlanEnvVarContract,
  PlanIntegrationContract,
} from "../plan/schema";
import type { ProjectProviderEvidence } from "./project-provider-evidence";

type ContractDecisionKind = "database" | "auth" | "payment" | "integration" | "env";

export interface PreGenerationContractContext {
  contracts: PlanContracts;
  unresolvedDecisions: Array<{
    kind: ContractDecisionKind;
    reason: string;
  }>;
}

/** A provider within one capability, keyed like the manifest's provider rules. */
export interface ContractProviderChoice {
  capability: string;
  providerKey: string;
}

/**
 * The validated interpretation's part in the contracts (plan
 * docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord §5.9,
 * `integrationContracts = interpretation`, PR-5). With it, a provider becomes
 * a contract only when the interpretation chose it (a provider dossier, or a
 * grounded named reference under a selected capability); no rule pattern runs
 * on the brief's prose, and the data mode comes from the interpretation.
 * Negations in the customer's own words stay a stop-only safety net (D3).
 */
export interface ContractInterpretation {
  /** Capability ids the turn adds, changes or keeps. */
  selected: readonly string[];
  /** Grounded exclusions. */
  removed: readonly string[];
  /** Providers of the dossiers the interpretation chose. */
  providers: readonly ContractProviderChoice[];
  /** Providers the customer left by name ("byt från Clerk"). */
  vetoedProviders: readonly ContractProviderChoice[];
  /** Grounded names of technologies the customer named (the interpretation's references). */
  namedProviders: readonly string[];
  dataMode: "static" | "mocked" | "persisted" | null;
}

type ProviderRule = {
  kind: "database" | "auth" | "payment" | "integration";
  providerKey: string;
  dossierCapability?: string;
  methodOnly?: boolean;
  packageRoots?: string[];
  provider: string;
  name: string;
  envVars: string[];
  patterns: RegExp[];
  purposePatterns: RegExp[];
  status?: "chosen" | "unresolved" | "optional";
  reason: string;
};

const preGenerationContractsConfig = getPreGenerationContractsConfigFromManifest();

const PROVIDER_RULES: ProviderRule[] = preGenerationContractsConfig.providerRules.map(
  (rule) => ({
    kind: rule.kind,
    providerKey: rule.providerKey,
    dossierCapability: rule.dossierCapability,
    methodOnly: rule.methodOnly,
    packageRoots: rule.packageRoots,
    provider: rule.provider,
    name: rule.name,
    envVars: rule.envVars,
    patterns: rule.matchPatterns.map((pattern) => new RegExp(pattern, "i")),
    purposePatterns: (rule.purposePatterns ?? []).map(
      (pattern) => new RegExp(pattern, "i"),
    ),
    status: rule.status,
    reason: rule.reason,
  }),
);

const CONTRACT_DEFAULTS = preGenerationContractsConfig.defaults;

function capabilityForRule(rule: ProviderRule): string | undefined {
  return rule.methodOnly
    ? undefined
    : rule.dossierCapability ??
        (rule.kind === "payment" ? "payments" : rule.kind === "auth" ? "auth" : undefined);
}

type SupabasePairDecision = "positive" | "negative";

const SUPABASE_PATTERN = /\bsupabase\b/iu;
const AUTH_PURPOSE_PATTERN =
  /\b(?:auth|authentication|login|inloggning|sign[-\s]?in|logga\s+in)\b/iu;
const DATABASE_PURPOSE_PATTERN =
  /\b(?:database|databas|db|storage|lagring)\b/iu;

function getSupabasePairDecisions(
  source: string,
  options: { allowImplicitProvider?: boolean } = {},
): Map<string, SupabasePairDecision> {
  const decisions = new Map<string, SupabasePairDecision>();
  const segments = source
    .split(/[;,!?.\n]+|\b(?:but|men)\b/iu)
    .map((segment) => segment.trim())
    .filter(Boolean);
  for (const segment of segments) {
    const hasProvider = SUPABASE_PATTERN.test(segment);
    if (!hasProvider && !options.allowImplicitProvider) continue;
    const providerDecision: SupabasePairDecision =
      hasProvider && isTermFullyNegated(segment, SUPABASE_PATTERN)
        ? "negative"
        : "positive";
    const hasAuthCue = AUTH_PURPOSE_PATTERN.test(segment);
    const hasDatabaseCue = DATABASE_PURPOSE_PATTERN.test(segment);
    if (hasAuthCue) {
      decisions.set(
        "auth",
        isTermFullyNegated(segment, AUTH_PURPOSE_PATTERN)
          ? "negative"
          : providerDecision,
      );
    }
    if (hasDatabaseCue) {
      decisions.set(
        "database",
        isTermFullyNegated(segment, DATABASE_PURPOSE_PATTERN)
          ? "negative"
          : providerDecision,
      );
    }
    if (!hasAuthCue && !hasDatabaseCue) {
      if (!hasProvider) continue;
      if (providerDecision === "negative") {
        decisions.set("auth", providerDecision);
        decisions.set("database", providerDecision);
      } else {
        decisions.set("database", providerDecision);
      }
    }
  }
  return decisions;
}

type ProviderSwitchResolution = {
  sourceRules: ProviderRule[];
  targetRules: ProviderRule[];
  removedCapabilities: string[];
};

function positivePatternMatch(pattern: RegExp, source: string): boolean {
  return pattern.test(source) && !isTermFullyNegated(source, pattern);
}

function providerKeysMentionedIn(source: string): Set<string> {
  return new Set(
    PROVIDER_RULES.filter((rule) =>
      rule.patterns.some((pattern) => positivePatternMatch(pattern, source)),
    ).map((rule) => rule.providerKey),
  );
}

function rulesForSwitchSegment(
  source: string,
  fallbackProviderKeys: ReadonlySet<string> = new Set(),
): ProviderRule[] {
  const explicitProviderKeys = providerKeysMentionedIn(source);
  const providerKeys =
    explicitProviderKeys.size > 0 ? explicitProviderKeys : fallbackProviderKeys;
  if (providerKeys.size === 0) return [];
  const supabasePairDecisions = getSupabasePairDecisions(source, {
    allowImplicitProvider:
      explicitProviderKeys.size === 0 &&
      fallbackProviderKeys.size === 1 &&
      fallbackProviderKeys.has("supabase"),
  });

  return PROVIDER_RULES.filter((rule) => {
    if (!providerKeys.has(rule.providerKey)) return false;
    const capability = capabilityForRule(rule);
    if (
      rule.providerKey === "supabase" &&
      (capability === "auth" || capability === "database")
    ) {
      return supabasePairDecisions.get(capability) === "positive";
    }
    if (rule.purposePatterns.length > 0) {
      return rule.purposePatterns.some((pattern) => positivePatternMatch(pattern, source));
    }
    return rule.patterns.some((pattern) => positivePatternMatch(pattern, source));
  });
}

function resolveProviderSwitch(source: string): ProviderSwitchResolution | null {
  const fromToMatch = source.match(
    /(?:\bfrom\b|\bfrån\b)([\s\S]{1,100}?)\b(?:to|till)\b([\s\S]{1,100})/iu,
  );
  const insteadOfMatch = fromToMatch
    ? null
    : source.match(
        /([\s\S]{1,100}?)\b(?:instead\s+of|i\s+stället\s+för|istället\s+för)\b([^;.!?\n]{1,100})/iu,
      );
  const rawSourceSegment =
    (fromToMatch ? fromToMatch[1] : insteadOfMatch?.[2])?.trim() ?? "";
  const sourceSegment = insteadOfMatch
    ? (rawSourceSegment.split(/\b(?:and\s+keep|och\s+behåll)\b/iu)[0]?.trim() ?? "")
    : rawSourceSegment;
  const targetSegment =
    (fromToMatch ? fromToMatch[2] : insteadOfMatch?.[1])?.trim() ?? "";
  if (!sourceSegment || !targetSegment) return null;

  const sourceRules = rulesForSwitchSegment(sourceSegment);
  const sourceProviderKeys = new Set(sourceRules.map((rule) => rule.providerKey));
  const targetRules = rulesForSwitchSegment(targetSegment, sourceProviderKeys);
  if (sourceRules.length === 0 || targetRules.length === 0) return null;

  const targetCapabilities = new Set(
    targetRules.map(capabilityForRule).filter((value): value is string => Boolean(value)),
  );
  const removedCapabilities = Array.from(
    new Set(
      sourceRules
        .map(capabilityForRule)
        .filter(
          (value): value is string => Boolean(value && !targetCapabilities.has(value)),
        ),
    ),
  );
  return { sourceRules, targetRules, removedCapabilities };
}

export function resolveProviderSwitchRemovedCapabilities(source: string): string[] {
  return resolveProviderSwitch(source)?.removedCapabilities ?? [];
}

function findProviderRule(
  provider: string,
  kind?: ProviderRule["kind"],
): ProviderRule | undefined {
  return PROVIDER_RULES.find(
    (rule) => rule.provider === provider && (!kind || rule.kind === kind),
  );
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((entry) => asString(entry)).filter(Boolean)
    : [];
}

function getPromptCorpus(prompt: string, brief?: Record<string, unknown> | null): string {
  const pages = Array.isArray(brief?.pages)
    ? brief.pages
        .map((page) => {
          if (!page || typeof page !== "object") return "";
          const entry = page as Record<string, unknown>;
          return [
            asString(entry.name),
            asString(entry.path),
            asString(entry.purpose),
          ].filter(Boolean).join(" ");
        })
        .filter(Boolean)
    : [];
  return [
    prompt,
    asString(brief?.projectTitle),
    asString(brief?.brandName),
    asString(brief?.oneSentencePitch),
    asString(brief?.tagline),
    asString(brief?.targetAudience),
    ...asStringArray(brief?.mustHave),
    ...asStringArray(brief?.avoid),
    ...pages,
  ]
    .filter(Boolean)
    .join("\n");
}

function pushEnvVars(target: PlanEnvVarContract[], nextVars: string[], reason: string, required = true): void {
  for (const key of nextVars) {
    if (!key) continue;
    const existing = target.find((entry) => entry.key === key);
    if (existing) {
      if (required) {
        existing.required = true;
        if (reason) existing.reason = reason;
      }
      continue;
    }
    target.push({ key, reason, required });
  }
}

function pushIntegration(target: PlanIntegrationContract[], nextIntegration: PlanIntegrationContract): void {
  const existing = target.find(
    (entry) => {
      const sameCapability =
        entry.dossierCapability?.toLowerCase() ===
        nextIntegration.dossierCapability?.toLowerCase();
      if (entry.providerKey && nextIntegration.providerKey) {
        return (
          entry.providerKey.toLowerCase() === nextIntegration.providerKey.toLowerCase() &&
          entry.kind === nextIntegration.kind &&
          sameCapability
        );
      }
      return (
        entry.provider.toLowerCase() === nextIntegration.provider.toLowerCase() && sameCapability
      );
    },
  );
  if (existing) return;
  target.push(nextIntegration);
}

function mentionsDataPersistence(corpus: string, capabilities: InferredCapabilities): boolean {
  // Do not treat `needsEcommerce` alone as persistence — storefront prompts often
  // lack real DB intent; database defaults belong on explicit persistence signals.
  if (capabilities.needsDatabase) return true;
  if (/\b(database|databas|save|persist|storage|crm|member area|portal)\b/i.test(corpus)) return true;
  if (/\b(booking|calendar|submission|submissions|konto)\b/i.test(corpus)) {
    const hasExplicitBackendIntent = /\b(database|databas|backend|server|api route|persist|save to|store in)\b/i.test(corpus);
    const mentionsMock = /\b(mock|mocked|demo|placeholder|utan backend|no backend|ingen riktig backend)\b/i.test(corpus);
    if (mentionsMock || !hasExplicitBackendIntent) return false;
    return true;
  }
  return false;
}

function mentionsMockData(corpus: string): boolean {
  return /\b(mock|mocked|demo data|placeholder data|static data|utan backend|no backend)\b/i.test(corpus);
}

function inferDataMode(
  buildIntent: BuildIntent,
  corpus: string,
  capabilities: InferredCapabilities,
): PlanContracts["dataMode"] {
  const wantsPersistence = mentionsDataPersistence(corpus, capabilities);
  const wantsMock = mentionsMockData(corpus);
  if (wantsPersistence && wantsMock) return "mixed";
  if (wantsPersistence) return "persisted";
  if (wantsMock) return "mocked";
  if (buildIntent === "app") return "mocked";
  return "none";
}

/**
 * `dataMode` from the interpretation; the validator lets `persisted` through
 * only with a selected database. A database the project already has (a chosen
 * inherited database contract, or the project's own provider evidence) keeps
 * `persisted`: a neutral follow-up does not drop it, and only a grounded
 * removal (suppressBackend) does. Today's path reads it from the brief's words.
 */
function interpretedDataMode(
  buildIntent: BuildIntent,
  interpretation: ContractInterpretation,
  capabilities: InferredCapabilities,
  projectHasDatabase: boolean,
): PlanContracts["dataMode"] {
  if (interpretation.dataMode === "persisted" || capabilities.needsDatabase || projectHasDatabase) return "persisted";
  if (interpretation.dataMode === "mocked") return "mocked";
  if (interpretation.dataMode === "static") return "none";
  return buildIntent === "app" ? "mocked" : "none";
}

/**
 * Infer pre-generation contracts from prompt, brief, and capabilities.
 *
 * **Invariant (preview-first):** `unresolvedDecisions` is always returned empty
 * for the default flow. Registry-aligned provider defaults are applied when no
 * explicit provider decision exists, while explicit unresolved intent remains
 * unresolved. First generation never blocks on missing env.
 */
export function inferPreGenerationContracts(params: {
  prompt: string;
  buildIntent: BuildIntent;
  brief?: Record<string, unknown> | null;
  capabilities: InferredCapabilities;
  inheritedIntegrations?: readonly PlanIntegrationContract[];
  projectProviderEvidence?: readonly ProjectProviderEvidence[];
  /** `integrationContracts = interpretation`: provider decisions come from here, not from patterns. */
  interpretation?: ContractInterpretation | null;
}): PreGenerationContractContext {
  const {
    prompt,
    buildIntent,
    brief = null,
    capabilities,
    inheritedIntegrations = [],
    projectProviderEvidence = [],
  } = params;
  const interpreted = params.interpretation ?? null;
  const selectedCapabilities = new Set(interpreted?.selected ?? []);
  const corpus = getPromptCorpus(prompt, brief);
  const briefCorpus = getPromptCorpus("", brief);
  // On `interpretation` a switch is a provider choice plus a provider veto, not a from/to pattern.
  const promptSwitchResolution = interpreted ? null : resolveProviderSwitch(prompt);
  const switchRemovedCapabilities = new Set([
    ...(promptSwitchResolution?.removedCapabilities ?? []),
    ...(interpreted?.removed ?? []),
  ]);
  const visualOnly = isVisualOnlyFollowUpPrompt(corpus);
  const suppressAuth =
    visualOnly || hasNegatedAuthIntent(corpus) || switchRemovedCapabilities.has("auth");
  const suppressPayment =
    visualOnly ||
    hasNegatedPaymentIntent(corpus) ||
    switchRemovedCapabilities.has("payments");
  const suppressBackend =
    visualOnly ||
    hasNegatedBackendIntent(corpus) ||
    switchRemovedCapabilities.has("database");
  const effectiveCapabilities: InferredCapabilities = {
    ...capabilities,
    needsAuth: suppressAuth ? false : capabilities.needsAuth,
    needsPayments: suppressPayment ? false : capabilities.needsPayments,
    needsDatabase: suppressBackend ? false : capabilities.needsDatabase,
    needsDataUI: suppressBackend ? false : capabilities.needsDataUI,
  };
  const integrations: PlanIntegrationContract[] = [];
  const envVars: PlanEnvVarContract[] = [];
  const unresolvedDecisions: PreGenerationContractContext["unresolvedDecisions"] = [];
  const projectHasDatabase =
    inheritedIntegrations.some((contract) =>
      contract.status === "chosen" &&
      (contract.dossierCapability ?? (contract.kind === "database" ? "database" : undefined)) === "database") ||
    projectProviderEvidence.some((evidence) => evidence.dossierCapability === "database");

  const contracts: PlanContracts = {
    dataMode: suppressBackend
      ? "none"
      : interpreted
        ? interpretedDataMode(buildIntent, interpreted, effectiveCapabilities, projectHasDatabase)
        : inferDataMode(buildIntent, corpus, effectiveCapabilities),
    integrations,
    envVars,
  };

  const promptSupabaseDecisions = getSupabasePairDecisions(prompt);
  const briefSupabaseDecisions = getSupabasePairDecisions(briefCorpus);
  const isSupabasePairRule = (rule: ProviderRule): boolean =>
    rule.providerKey === "supabase" &&
    (capabilityForRule(rule) === "auth" || capabilityForRule(rule) === "database");
  type RuleDecision = "positive" | "negative";
  const isMethodRule = (rule: ProviderRule): boolean =>
    Boolean(rule.methodOnly) ||
    (!capabilityForRule(rule) && rule.kind === "database");
  const ruleScope = (rule: ProviderRule): string => {
    const capability = capabilityForRule(rule);
    if (capability) return `capability:${capability}`;
    if (isMethodRule(rule)) return `method:${rule.kind}`;
    return `provider:${rule.providerKey}`;
  };
  const ruleForContract = (
    contract: PlanIntegrationContract,
  ): ProviderRule | undefined =>
    contract.providerKey
      ? PROVIDER_RULES.find((rule) => {
          if (
            rule.providerKey !== contract.providerKey ||
            (contract.kind && rule.kind !== contract.kind)
          ) {
            return false;
          }
          const capability = capabilityForRule(rule);
          return contract.dossierCapability
            ? capability === contract.dossierCapability
            : !capability;
        })
      : undefined;
  const contractScope = (contract: PlanIntegrationContract): string => {
    if (contract.dossierCapability) {
      return `capability:${contract.dossierCapability}`;
    }
    const rule = ruleForContract(contract);
    if (rule) return ruleScope(rule);
    return `provider:${contract.providerKey ?? contract.provider}`;
  };
  const ruleDecisionInSource = (
    rule: ProviderRule,
    source: string,
    supabaseDecisions: ReadonlyMap<string, SupabasePairDecision>,
  ): RuleDecision | undefined => {
    if (isSupabasePairRule(rule)) {
      return supabaseDecisions.get(capabilityForRule(rule)!);
    }
    const matching = rule.patterns.filter((pattern) => pattern.test(source));
    if (matching.length === 0) return undefined;
    const matchingPurposes = rule.purposePatterns.filter((pattern) => pattern.test(source));
    const providerIsNegated = matching.every((pattern) => isTermFullyNegated(source, pattern));
    const purposeIsNegated =
      matchingPurposes.length > 0 &&
      matchingPurposes.every((pattern) => isTermFullyNegated(source, pattern));
    return providerIsNegated || purposeIsNegated
      ? "negative"
      : "positive";
  };
  const isChoice = (rule: ProviderRule, choice: ContractProviderChoice): boolean =>
    rule.providerKey === choice.providerKey && capabilityForRule(rule) === choice.capability;
  const capabilitiesWithChoice = new Set(interpreted?.providers.map(({ capability }) => capability));
  // Order: the customer's own no first (D3: it only stops, so neither the
  // model's provider nor a named reference brings back what the customer ruled
  // out in words; Codex P2 on #2073), then a chosen provider dossier, then a
  // provider veto, then a grounded named reference under a selected capability
  // without a chosen dossier (Swish, Google Analytics, Prisma …).
  const interpretedRuleDecision = (
    interpretation: ContractInterpretation,
    rule: ProviderRule,
  ): RuleDecision | undefined => {
    if (ruleDecisionInSource(rule, prompt, promptSupabaseDecisions) === "negative") return "negative";
    if (interpretation.providers.some((choice) => isChoice(rule, choice))) return "positive";
    if (interpretation.vetoedProviders.some((choice) => isChoice(rule, choice))) return "negative";
    const capability = capabilityForRule(rule);
    const named = interpretation.namedProviders.some((name) =>
      rule.patterns.some((pattern) => positivePatternMatch(pattern, name)));
    if (named && (!capability || (selectedCapabilities.has(capability) && !capabilitiesWithChoice.has(capability)))) {
      return "positive";
    }
    return undefined;
  };
  const promptRuleDecisions = new Map(
    PROVIDER_RULES.map((rule) => [
      rule,
      interpreted
        ? interpretedRuleDecision(interpreted, rule)
        : ruleDecisionInSource(rule, prompt, promptSupabaseDecisions),
    ] as const),
  );
  // Never from the brief's prose on `interpretation` (plan §4.2 row 23).
  const briefRuleDecisions = new Map(
    PROVIDER_RULES.map((rule) => [
      rule,
      interpreted ? undefined : ruleDecisionInSource(rule, briefCorpus, briefSupabaseDecisions),
    ] as const),
  );
  const promptDecisionScopes = new Set(
    PROVIDER_RULES.filter((rule) => promptRuleDecisions.get(rule)).map(ruleScope),
  );
  const inheritedExplicitScopes = new Set(
    inheritedIntegrations
      .filter((integration) => integration.selectionSource === "explicit")
      .map(contractScope),
  );
  const decisionForRule = (rule: ProviderRule): RuleDecision | undefined =>
    promptDecisionScopes.has(ruleScope(rule))
      ? promptRuleDecisions.get(rule)
      : inheritedExplicitScopes.has(ruleScope(rule))
        ? undefined
        : briefRuleDecisions.get(rule);
  const matchedPositiveRules = PROVIDER_RULES.filter(
    (rule) => decisionForRule(rule) === "positive",
  );
  const briefSwitchResolution =
    !interpreted && promptDecisionScopes.size === 0 ? resolveProviderSwitch(briefCorpus) : null;
  const activeSwitchResolution = promptSwitchResolution ?? briefSwitchResolution;
  const capabilityPatternForRule = (rule: ProviderRule): RegExp | null => {
    const capability = capabilityForRule(rule);
    if (!capability) return null;
    const source = capability
      .split("-")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("[\\s-]+");
    return new RegExp(`\\b${source}\\b`, "iu");
  };
  const sourceForRule = (rule: ProviderRule): string =>
    promptDecisionScopes.has(ruleScope(rule)) ? prompt : briefCorpus;
  const hasPositiveCapabilityMention = (
    rule: ProviderRule,
    source: string,
  ): boolean => {
    if (interpreted) {
      const capability = capabilityForRule(rule);
      return Boolean(capability && selectedCapabilities.has(capability));
    }
    const patterns =
      rule.purposePatterns.length > 0
        ? rule.purposePatterns
        : [capabilityPatternForRule(rule)].filter(
            (pattern): pattern is RegExp => Boolean(pattern),
          );
    return patterns.some(
      (pattern) => pattern.test(source) && !isTermFullyNegated(source, pattern),
    );
  };
  const targetPurposeRules = activeSwitchResolution?.targetRules ?? [];
  const positiveCandidates = Array.from(
    new Set([...matchedPositiveRules, ...targetPurposeRules]),
  );
  const targetRules = activeSwitchResolution?.targetRules ?? [];
  const targetScopes = new Set(targetRules.map(ruleScope));
  const targetProviderKeys = new Set(targetRules.map((rule) => rule.providerKey));
  const sourceRules = activeSwitchResolution?.sourceRules ?? [];
  const sourceCapabilities = new Set(
    sourceRules
      .map(capabilityForRule)
      .filter((value): value is string => Boolean(value)),
  );
  const promptReplacedSourceScopes = new Set(
    (promptSwitchResolution?.sourceRules ?? [])
      .filter(
        (sourceRule) =>
          !promptSwitchResolution?.targetRules.some(
            (targetRule) =>
              targetRule.providerKey === sourceRule.providerKey &&
              ruleScope(targetRule) === ruleScope(sourceRule),
          ),
      )
      .map(ruleScope),
  );
  const unresolvedProviderRules = positiveCandidates.filter(
    (rule) => rule.status === "unresolved" && capabilityForRule(rule),
  );
  const positiveRules = positiveCandidates.filter((rule) => {
    const capability = capabilityForRule(rule);
    if (sourceRules.includes(rule) && !targetRules.includes(rule)) {
      return false;
    }
    if (capability && sourceCapabilities.has(capability)) {
      return targetRules.includes(rule);
    }
    if (
      targetProviderKeys.has(rule.providerKey) &&
      !targetRules.includes(rule)
    ) {
      return false;
    }
    if (
      rule.status !== "unresolved" &&
      unresolvedProviderRules.some(
        (unresolved) => unresolved.providerKey === rule.providerKey,
      ) &&
      !hasPositiveCapabilityMention(rule, sourceForRule(rule))
    ) {
      return false;
    }
    if (targetScopes.has(ruleScope(rule))) return targetRules.includes(rule);
    return true;
  });
  const promptPositiveScopes = new Set(
    positiveRules
      .filter((rule) => promptRuleDecisions.get(rule) === "positive")
      .map(ruleScope),
  );
  const negatedRules = PROVIDER_RULES.filter(
    (rule) => decisionForRule(rule) === "negative",
  );

  const integrationForRule = (
    rule: ProviderRule,
    selectionSource?: NonNullable<PlanIntegrationContract["selectionSource"]>,
  ): PlanIntegrationContract => {
    const status = rule.status ?? "chosen";
    return {
      kind: rule.kind,
      ...(status === "unresolved" ? {} : { providerKey: rule.providerKey }),
      dossierCapability: capabilityForRule(rule),
      ...(selectionSource ? { selectionSource } : {}),
      provider: rule.provider,
      name: rule.name,
      reason: rule.reason,
      status,
      ...(status === "unresolved" ? {} : { envVars: rule.envVars }),
    };
  };
  const capabilityHasContract = (capability: string): boolean =>
    integrations.some((entry) => entry.dossierCapability === capability);
  const applyTopLevelProvider = (integration: PlanIntegrationContract): void => {
    if (integration.status !== "chosen") return;
    if (integration.dossierCapability === "database") {
      contracts.databaseProvider = integration.name || integration.provider;
    }
    if (integration.dossierCapability === "auth") {
      contracts.authProvider = integration.name || integration.provider;
    }
    if (integration.dossierCapability === "payments") {
      contracts.paymentProvider = integration.name || integration.provider;
    }
  };
  const resolveLegacyIntegrations = (
    inherited: PlanIntegrationContract,
  ): PlanIntegrationContract[] => {
    if (inherited.status !== "chosen") return [];
    if (
      inherited.selectionSource === "legacy-preserved" &&
      inherited.providerKey &&
      inherited.dossierCapability
    ) {
      return [{ ...inherited }];
    }
    if (inherited.selectionSource) return [];
    if (inherited.providerKey && inherited.dossierCapability) {
      return [{ ...inherited, selectionSource: "legacy-preserved" }];
    }
    const label = `${inherited.provider} ${inherited.name}`.trim();
    const compact = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, "");
    const compactLabels = new Set(
      [inherited.provider, inherited.name].map(compact).filter(Boolean),
    );
    const specificMatches = PROVIDER_RULES.filter(
      (rule) =>
        rule.status !== "unresolved" &&
        compact(rule.name) !== compact(rule.provider) &&
        compactLabels.has(compact(rule.name)),
    );
    if (specificMatches.length === 1) {
      const [rule] = specificMatches;
      return [
        {
          ...integrationForRule(rule, "legacy-preserved"),
          reason: inherited.reason || `Preserved unambiguous legacy choice ${rule.name}.`,
        },
      ];
    }
    const directlyMatchedProviderKeys = new Set(
      PROVIDER_RULES.filter(
        (rule) =>
          rule.status !== "unresolved" &&
          (compactLabels.has(compact(rule.providerKey)) ||
            compactLabels.has(compact(rule.provider)) ||
            compactLabels.has(compact(rule.name)) ||
            rule.patterns.some((pattern) => pattern.test(label))),
      ).map((rule) => rule.providerKey),
    );
    if (directlyMatchedProviderKeys.size !== 1) return [];
    const matches = PROVIDER_RULES.filter(
      (rule) =>
        rule.status !== "unresolved" &&
        directlyMatchedProviderKeys.has(rule.providerKey),
    );
    const unique = new Map(
      matches.map((rule) => [`${rule.providerKey}:${capabilityForRule(rule)}`, rule]),
    );
    if (unique.size === 1) {
      const [rule] = unique.values();
      return [
        {
          ...integrationForRule(rule, "legacy-preserved"),
          reason: inherited.reason || `Preserved unambiguous legacy choice ${rule.name}.`,
        },
      ];
    }
    const requestedCapabilities = new Set<string>();
    if (capabilities.needsAuth) requestedCapabilities.add("auth");
    if (capabilities.needsDatabase) requestedCapabilities.add("database");
    if (capabilities.needsPayments) requestedCapabilities.add("payments");
    return Array.from(unique.values())
      .filter((rule) => {
        const capability = capabilityForRule(rule);
        return Boolean(capability && requestedCapabilities.has(capability));
      })
      .map((rule) => {
        const capability = capabilityForRule(rule)!;
        return {
          kind: rule.kind,
          dossierCapability: capability,
          provider: `${capability} provider not selected`,
          name: `${capability} provider not selected`,
          reason: `${inherited.provider} is ambiguous across multiple capabilities; choose the intended provider.`,
          status: "unresolved" as const,
        };
      });
  };
  const isContractNegated = (contract: PlanIntegrationContract): boolean =>
    Boolean(
      contract.providerKey &&
        negatedRules.some((rule) => {
          if (rule.providerKey !== contract.providerKey) return false;
          const ruleCapability = capabilityForRule(rule);
          if (contract.dossierCapability) {
            return ruleCapability === contract.dossierCapability;
          }
          return !ruleCapability && (!contract.kind || rule.kind === contract.kind);
        }),
    );
  const unresolvedAfterNegation = (
    inherited: PlanIntegrationContract,
  ): PlanIntegrationContract => ({
    kind: inherited.kind,
    dossierCapability: inherited.dossierCapability,
    selectionSource: "explicit",
    provider: `${inherited.kind ?? inherited.dossierCapability ?? "Integration"} provider not selected`,
    name: `${inherited.kind ?? inherited.dossierCapability ?? "Integration"} provider not selected`,
    reason: `${inherited.provider} was explicitly rejected; choose another provider.`,
    status: "unresolved",
  });

  // Current positive choices own their capability and replace inherited state.
  const currentRules = positiveRules.filter((rule) => !capabilityForRule(rule));
  const positiveByCapability = new Map<string, ProviderRule[]>();
  for (const rule of positiveRules) {
    const capability = capabilityForRule(rule);
    if (!capability) continue;
    const bucket = positiveByCapability.get(capability) ?? [];
    bucket.push(rule);
    positiveByCapability.set(capability, bucket);
  }
  for (const [capability, rules] of positiveByCapability) {
    const providerKeys = new Set(rules.map((rule) => rule.providerKey));
    if (providerKeys.size > 1) {
      integrations.push({
        dossierCapability: capability,
        selectionSource: "explicit",
        provider: `${capability} provider not selected`,
        name: `${capability} provider not selected`,
        reason: "The prompt names multiple providers; choose the intended provider.",
        status: "unresolved",
      });
      continue;
    }
    currentRules.push(rules[0]);
  }
  for (const rule of currentRules) {
    const capability = capabilityForRule(rule);
    const integration = integrationForRule(rule, "explicit");
    pushIntegration(integrations, integration);

    if (integration.status === "chosen" && rule.kind === "database" && capability === "database" && !contracts.databaseProvider) {
      contracts.databaseProvider = rule.provider;
    }
    if (integration.status === "chosen" && rule.kind === "auth" && !contracts.authProvider) {
      contracts.authProvider = rule.provider;
    }
    if (integration.status === "chosen" && rule.kind === "payment" && !contracts.paymentProvider) {
      contracts.paymentProvider = rule.provider;
    }

    // Inferred keyword matches are preview-first: never mark env as blocking — the
    // merged `.env.local` placeholders cover both layers
    // (`40-harmless-placeholders.env.txt` + `41-tier3-stub-placeholders.env.txt`).
    if (integration.status === "chosen") {
      pushEnvVars(envVars, rule.envVars, rule.reason, false);
    }
  }

  // Explicit/unresolved snapshot choices survive neutral follow-ups unless
  // this round replaced or negated that provider/capability. Older chosen
  // contracts without provenance are held until after current project proof,
  // then preserved only when their provider/capability is unambiguous.
  const legacyCandidates: PlanIntegrationContract[] = [];
  for (const inherited of inheritedIntegrations) {
    if (inherited.dossierCapability && interpreted?.removed.includes(inherited.dossierCapability)) {
      continue;
    }
    if (
      promptSwitchResolution &&
      (Boolean(
        inherited.dossierCapability &&
          promptSwitchResolution.removedCapabilities.includes(
            inherited.dossierCapability,
          ),
      ) || promptReplacedSourceScopes.has(contractScope(inherited)))
    ) {
      continue;
    }
    if (promptPositiveScopes.has(contractScope(inherited))) continue;
    if (inherited.selectionSource === "explicit") {
      const capability = inherited.dossierCapability;
      if (capability && capabilityHasContract(capability)) continue;
      const projected = isContractNegated(inherited)
        ? unresolvedAfterNegation(inherited)
        : { ...inherited };
      integrations.push(projected);
      if (projected.status === "chosen") {
        pushEnvVars(envVars, projected.envVars ?? [], projected.reason, false);
        applyTopLevelProvider(projected);
      }
      continue;
    }
    if (inherited.status === "unresolved") {
      const capability = inherited.dossierCapability;
      if (
        capability &&
        negatedRules.some((rule) => capabilityForRule(rule) === capability)
      ) {
        continue;
      }
      legacyCandidates.push({ ...inherited });
      continue;
    }
    for (const legacy of resolveLegacyIntegrations(inherited)) {
      const capability = legacy.dossierCapability;
      if (capability && capabilityHasContract(capability)) continue;
      if (isContractNegated(legacy)) {
        integrations.push(unresolvedAfterNegation(legacy));
      } else {
        legacyCandidates.push(legacy);
      }
    }
  }

  const evidenceByCapability = new Map<string, ProjectProviderEvidence[]>();
  for (const evidence of projectProviderEvidence) {
    if (!evidence.dossierCapability) {
      const rule = PROVIDER_RULES.find(
        (candidate) => candidate.providerKey === evidence.providerKey && !capabilityForRule(candidate),
      );
      if (rule) {
        const integration = {
          ...integrationForRule(rule),
          reason: `Existing project dependency and runtime import prove ${rule.name}.`,
        };
        if (!isContractNegated(integration)) {
          pushIntegration(integrations, integration);
        }
      }
      continue;
    }
    const capability = evidence.dossierCapability.toLowerCase();
    const rule = PROVIDER_RULES.find(
      (candidate) =>
        candidate.providerKey === evidence.providerKey &&
        capabilityForRule(candidate) === capability,
    );
    if (rule && isContractNegated(integrationForRule(rule))) continue;
    const bucket = evidenceByCapability.get(capability) ?? [];
    bucket.push(evidence);
    evidenceByCapability.set(capability, bucket);
  }
  for (const [capability, evidence] of evidenceByCapability) {
    if (capabilityHasContract(capability)) continue;
    const providerKeys = Array.from(new Set(evidence.map((item) => item.providerKey)));
    if (providerKeys.length > 1) {
      integrations.push({
        dossierCapability: capability,
        provider: `${capability} provider not selected`,
        name: `${capability} provider not selected`,
        reason: "The project contains runtime proof for multiple providers; choose the intended provider.",
        status: "unresolved",
      });
      continue;
    }
    const rule = PROVIDER_RULES.find(
      (candidate) =>
        candidate.providerKey === providerKeys[0] && capabilityForRule(candidate) === capability,
    );
    if (!rule) continue;
    pushIntegration(integrations, {
      ...integrationForRule(rule),
      reason: `Existing project dependency and runtime import prove ${rule.name}.`,
    });
  }

  for (const legacy of legacyCandidates) {
    const capability = legacy.dossierCapability;
    if (capability && capabilityHasContract(capability)) continue;
    pushIntegration(integrations, legacy);
    pushEnvVars(envVars, legacy.envVars ?? [], legacy.reason, false);
    applyTopLevelProvider(legacy);
  }

  const addDefault = (capability: string, provider: string, kind: ProviderRule["kind"]): void => {
    if (capabilityHasContract(capability)) return;
    if (negatedRules.some((rule) => capabilityForRule(rule) === capability)) {
      integrations.push({
        kind,
        dossierCapability: capability,
        selectionSource: "explicit",
        provider: `${kind} provider not selected`,
        name: `${kind} provider not selected`,
        reason: "The previously proposed provider was rejected; choose an alternative.",
        status: "unresolved",
      });
      return;
    }
    const rule = findProviderRule(provider, kind);
    if (!rule) return;
    const integration = integrationForRule(rule, "dossier-default");
    integrations.push(integration);
    pushEnvVars(envVars, rule.envVars, rule.reason, false);
    if (kind === "database") contracts.databaseProvider = rule.name;
    if (kind === "auth") contracts.authProvider = rule.name;
    if (kind === "payment") contracts.paymentProvider = rule.name;
  };

  if (
    (effectiveCapabilities.needsAuth ||
      (capabilities.needsAuth &&
        negatedRules.some((rule) => capabilityForRule(rule) === "auth"))) &&
    (!suppressAuth || negatedRules.some((rule) => capabilityForRule(rule) === "auth"))
  ) {
    addDefault("auth", CONTRACT_DEFAULTS.fallbackAuthProvider, "auth");
  }

  if (
    (effectiveCapabilities.needsPayments ||
      (capabilities.needsPayments &&
        negatedRules.some((rule) => capabilityForRule(rule) === "payments"))) &&
    (!suppressPayment || negatedRules.some((rule) => capabilityForRule(rule) === "payments"))
  ) {
    addDefault("payments", CONTRACT_DEFAULTS.fallbackPaymentProvider, "payment");
  }

  const wantsPersistence = interpreted
    ? contracts.dataMode === "persisted"
    : mentionsDataPersistence(corpus, effectiveCapabilities);
  if (
    (wantsPersistence ||
      (capabilities.needsDatabase &&
        negatedRules.some((rule) => capabilityForRule(rule) === "database"))) &&
    (!suppressBackend || negatedRules.some((rule) => capabilityForRule(rule) === "database"))
  ) {
    addDefault("database", CONTRACT_DEFAULTS.fallbackDatabaseProvider, "database");
  }

  // Vague "integration" hints no longer block the stream — codegen stubs or uses placeholders.
  // (Previously `oauth` in this regex caused spurious blocking modals.)

  // Preview is the first delivery target: keep env requirements visible in
  // `contracts.envVars`, but never stop first generation on missing keys. Placeholder
  // `.env.local` + project env UI handles the handoff to production-grade config later.

  return {
    contracts,
    unresolvedDecisions,
  };
}
