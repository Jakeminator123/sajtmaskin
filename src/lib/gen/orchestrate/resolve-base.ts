/**
 * `resolveOrchestrationBase` — scaffold, route plan, contracts, BuildSpec and
 * dossier selection without building the full system prompt. Moved verbatim
 * from `src/lib/gen/orchestrate.ts` (structural split, no behavior change).
 */
import { readCustomerIntentForPrompt, readCustomerIntentPerClaim } from "@/lib/builder/customer-intent";
import { explicitlyRequestsPlayableGame } from "@/lib/builder/playable-game-intent";
import { resolveBuildDesignPlan } from "../build-spec/design-plan";
import { imagesRemovedFrom, projectDesignBrief } from "../build-spec/design-exclusions";
import {
  detectLiteralCustomerExclusions,
  isGlobalVideoExclusion,
  plannerRequestsNewUi,
  readGlobalVideoExclusion,
  resolveCustomerCapabilityId,
  resolveAgentCapabilityCandidates,
  resolveCustomerIntentSignals,
  resolveInterpretationSignals,
  resolveKeywordCapabilityCandidates,
  resolveScopedStructuralCapabilities,
  suppressCustomerCapabilityFlags,
} from "./customer-intent";
import { detectRequestedDossierIds } from "@/lib/builder/dossier-id-request";
import { detectCapabilityRemoval } from "@/lib/builder/follow-up-capability-removal";
import { getExcludedFeatureRoutePaths } from "../route-plan/route-patterns";
import { hasExplicitOnePageWebsite, scopeExcludedFeaturePages, scopeOnePageBrief } from "../route-plan/planning-helpers";
import { scopeBriefToPlannedPages } from "../route-plan/page-suggestions";
import { resolveInitDossierExclusions } from "../dossiers/init-exclusions";
import { isCapabilityNegated } from "@/lib/builder/prompt-negation";
import {
  resolveBuildIntentForMethod,
  resolveBuildIntentWithScaffold,
  type BuildIntent,
} from "@/lib/builder/build-intent";
import { buildScaffoldQueryContext } from "./scaffold-query-context";
import type { ScaffoldManifest } from "../scaffolds/types";
import { SCAFFOLD_OFF_BASELINE_ID } from "../scaffolds/types";
import {
  getScaffoldById,
  matchScaffoldAuto,
  scaffoldForExplicitIntent,
  scaffoldForIntent,
  type ScaffoldSelectionMeta,
} from "../scaffolds";
import { logStarterShadow, planStarter, starterSelectionMeta } from "../scaffolds/starter";
import {
  resolveScaffoldSerializeMode,
  serializeScaffoldForPrompt,
} from "../scaffolds/serialize";
import {
  explicitlyRequests3D,
  inferCapabilities,
  hasOnlyAuthenticationForms,
  buildCapabilityHints,
} from "../capability-inference";
import {
  buildCapabilityRemovalHint,
  filterRemovedCapabilitiesFromBriefSummary,
  filterRemovedCapabilitiesFromContracts,
  filterProvidersForRemovedCapabilities,
  suppressRemovedInferredCapabilities,
} from "../capability-removal";
import { resolveDossierCapabilitiesFromInferredCapabilities } from "../capability-dossier-bridge";
import { detectFollowUpCapabilities, excludesImageGallery } from "@/lib/builder/follow-up-capability-detection";
import { CAPABILITY_VOCABULARY, ordersHostedBooking } from "@/lib/builder/follow-up-capability-vocabulary";
import { collectExplicitRouteRemovals, normalizeRoutePath, planRoutesWithShadow } from "../route-plan";
import type { PlannedRoute } from "../route-plan";
import {
  inferPreGenerationContracts,
  resolveProviderSwitchRemovedCapabilities,
  type ContractInterpretation,
  type PreGenerationContractContext,
} from "../contract/pre-generation-contracts";
import { buildDossierIntegrationPlan } from "../contract/provider-compatibility";
import { detectProjectProviderEvidence } from "../contract/project-provider-evidence";
import { getInterpretationMode, getPreGenerationContractsConfigFromManifest } from "@/lib/ai-models/load-manifest";
import {
  contractInterpretationFromDecision,
  logCapabilityInterpretationShadow,
  logInterpretationDecision,
  selectedInterpretationIds,
  validateInterpretation,
} from "./interpretation";
import { logInterpretationShadowDiff } from "./interpretation-shadow";
import { buildOrchestrationContract } from "../orchestration-contract";
import { deriveBuildSpec } from "../build-spec";
import { isTargetedRepairPrompt } from "../build-spec/prompt-patterns";
import { estimateCharsForTokens } from "../tokens";
import { FEATURES } from "@/lib/config";
import { resolveExplicitDesignVariant } from "../scaffold-variants/matcher";
import { canonicalDesignRequest } from "../scaffold-variants/variant-hints";
import {
  dossierIsInstructionOnly,
  getDossierById,
  getInstructionOnlyCapabilities,
  isExplicitDossierChoice,
  normalizeCapabilityId,
  resolveCapabilitiesPresentInVersion,
  resolveDossiersPresentInVersion,
  selectDossiersForRequest,
  type DossierSelectionResult,
} from "../dossiers";
import { getModelContextWindowTokens } from "@/lib/models/context-window";
import { deriveFollowUpStateFromInputs } from "../follow-up-predicate";
import { isImageRequestAttachment, isVideoRequestAttachment } from "../request-metadata";
import {
  inheritQualityTargetFromPriorVersion,
  resolveBuildIntentPromotion,
} from "./policy-helpers";
import { filterDossierCapabilitiesForPromptWithMutes } from "./capability-prompt-filter";
import { isThreeDCapability, resolveFollowUp3DRequest, THREE_D_CAPABILITIES } from "./follow-up-3d";
import {
  detectFollowUpRouteDrift,
  emitFollowUpFreezeDrift,
  enforceFollowUpCapabilityFloor,
  enforceFollowUpRouteFreeze,
  enforceFollowUpScaffoldFreeze,
  resolveFollowUpFrozenBuildIntent,
  scopeF3DossierCapabilities,
} from "./follow-up-freeze";
import type { OrchestrationBase, OrchestrationInput } from "./types";

/**
 * Human-readable name for a route restored by the clamp. Mirrors the inline
 * `routeNameFromPath` in `route-plan-builder.ts` so a restored route reads the
 * same as one `buildRoutePlan` would have preserved itself.
 */
function routeNameForRestoredPath(path: string, buildIntent: BuildIntent): string {
  if (path === "/") return buildIntent === "app" ? "Dashboard" : "Home";
  const label = path
    .replace(/^\/+/, "")
    .split("/")
    .filter(Boolean)
    .map((segment) => segment.replace(/[-_]/g, " "))
    .join(" ")
    .trim();
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : "Route";
}

/** Contract entries for the `integrationContracts` shadow diff: manifest keys only, never customer text. */
function contractShadowEntries({ contracts }: PreGenerationContractContext): string[] {
  return [
    ...contracts.integrations.map((integration) =>
      `${integration.dossierCapability ?? integration.kind ?? "integration"}:${integration.providerKey ?? "unresolved"}`),
    `data-mode:${contracts.dataMode}`,
  ];
}

/**
 * Resolve scaffold, route plan, and contracts without building the full system prompt.
 * Use before a pre-generation contract gate so clarification does not pay for STATIC_CORE.
 */
export async function resolveOrchestrationBase(
  input: OrchestrationInput,
  { includeRemoteUiRecipes = true }: { includeRemoteUiRecipes?: boolean } = {},
): Promise<OrchestrationBase> {
  const {
    prompt,
    routePlanPrompt,
    buildSpecPrompt,
    buildIntent: requestedBuildIntent,
    scaffoldMode = "auto",
    scaffoldId = null,
    brief: inputBrief = null,
    persistedScaffoldId = null,
    embeddingScaffoldMatch = true,
    generationMode,
    promptStrategyMeta = null,
    ignorePersistedScaffoldForMatch = false,
    existingRoutePaths = [],
    existingShellRoutePaths = [],
    capabilities: providedCapabilities,
  } = input;

  // Imported repos (verbatim v0-template / ZIP imports) never get a scaffold:
  // the repo IS the project. Neutralize both the requested mode and any
  // persisted scaffold id (older follow-ups could pin one onto imported chats
  // via the auto-match + updateChatScaffoldId path).
  const importedRepoMode = input.importedRepoMode === true;
  const effectiveScaffoldMode = importedRepoMode ? "off" : scaffoldMode;
  const buildIntent = resolveBuildIntentForMethod(input.buildMethod, requestedBuildIntent);

  let resolvedScaffold: ScaffoldManifest | null = null;
  let scaffoldSelection: ScaffoldSelectionMeta = {
    selectedScaffold: null,
    selectionMethod: effectiveScaffoldMode === "off" ? "off" : "default",
    selectionConfidence: "low",
    topCandidates: [],
    keywordScores: {},
    embeddingAvailable: false,
    embeddingFailed: false,
    embeddingTopResult: null,
    semanticUnavailableReason: null,
    embeddingOverrideReason: null,
    briefContextApplied: false,
  };

  // QW-1: capability + prompt-driven shadcn-ref inference must run against
  // the raw user message, not the file-context-wrapped prompt. The wrapped
  // prompt carries previous file content on follow-ups and would otherwise
  // pin needsAuth/needsEcommerce to whatever the previous version imported.
  const intentSourcePrompt = input.originalCustomerPrompt ?? input.capabilitiesPrompt ?? input.rawPrompt ?? prompt;
  const textExclusions = detectLiteralCustomerExclusions(intentSourcePrompt);
  const globalVideoExclusion = readGlobalVideoExclusion(intentSourcePrompt);
  // PR-4: on `interpretation` a turn that skips the customer interpretation on
  // purpose keeps today's path (`interpretationExempt`, F1 on #2068). A site
  // analysis is exempt unless `auditCapabilities` is `interpretation` too
  // (create-chat-stream-post.ts).
  // L3 K: confirmed choices only runs the safe default in every mode, so the
  // clicks decide and words, claims and Alina's ids add nothing.
  const confirmedChoicesOnly = input.confirmedChoicesOnly === true;
  const interpreting = confirmedChoicesOnly || (!input.interpretationExempt &&
    getInterpretationMode("capabilityDetection") === "interpretation");
  const parsedIntent = interpreting
    ? readCustomerIntentPerClaim(input.customerIntent, intentSourcePrompt)
    : readCustomerIntentForPrompt(input.customerIntent, intentSourcePrompt);
  // OMTAG Fas 2·A / E2: a single predicate decides follow-up semantics.
  // When the caller passes an explicit `generationMode` (stream-post does),
  // respect it. Otherwise, fall back to the unified predicate using
  // `previousFilesCount` if known — or `persistedScaffoldId` as a best-effort
  // signal for legacy callers that omit both. This keeps orchestrate and
  // finalize-merge in agreement on the P26 edge case (scaffold pinned, no
  // files yet) instead of disagreeing via separate truthy-checks.
  const { isOrchestrationFollowUp } = deriveFollowUpStateFromInputs({
    persistedScaffoldId,
    previousFilesCount:
      input.previousFilesCount ?? (persistedScaffoldId ? 1 : 0),
  });
  const resolvedMode: "init" | "followUp" =
    generationMode ?? (isOrchestrationFollowUp ? "followUp" : "init");
  const rawCustomerDetection = detectFollowUpCapabilities(intentSourcePrompt, { mode: resolvedMode });
  const priorGlobalVideoExclusion = input.priorDesignPlan?.sectionDecisions?.find(isGlobalVideoExclusion);
  const initBuildChoices = resolvedMode === "init" && !input.importedRepoMode ? input.initBuildChoices : undefined;
  const explicitDossierIds = detectRequestedDossierIds(intentSourcePrompt);
  const clickedDossierIds = [...explicitDossierIds, ...(initBuildChoices?.dossierIds ?? [])];
  const catalogChoices = clickedDossierIds.flatMap((id) => getDossierById(id)?.capability ?? []);
  // L2 PR C: with confirmed choices a click beats a "no" in the free text (the
  // confirmed requirements included). Only the basis' own deselections
  // (`init-exclusions.ts`) remove a clicked block. Without the flag unchanged.
  const keptByClick = new Set(confirmedChoicesOnly ? catalogChoices.map(normalizeCapabilityId) : []);
  const literalCustomerExclusions = textExclusions.filter((id) => !keptByClick.has(id));
  const explicit3DChoice = catalogChoices.some(isThreeDCapability);
  // PR-4 (plan 2026-12-08 §5.1, D1): on `interpretation` the validated
  // interpretation is the only source of capability ids. Clicks win, every
  // claim needs a whole-word quote, and without an interpretation the safe
  // default (§5.6) adds nothing and removes nothing. Words never add.
  const interpretationDecision = interpreting
    ? validateInterpretation({
        candidate: confirmedChoicesOnly ? null : input.interpretationCandidate?.value ?? parsedIntent,
        source: confirmedChoicesOnly ? "fallback" : input.interpretationCandidate?.source ??
          (parsedIntent ? (inputBrief?.customerIntent ? "brief" : "intent") : "fallback"),
        originalCustomerPrompt: intentSourcePrompt,
        presentCapabilities: resolvedMode === "followUp"
          ? resolveCapabilitiesPresentInVersion(input.previousFilePaths ?? []) : [],
        // Dossier ids, so a clicked sibling also wins the provider (F2 on #2068).
        clickedCapabilities: clickedDossierIds,
        suggestedCapabilities: input.interpretationSuggestions,
      })
    : null;
  // D2: the safe default reaches the customer (a card in the turn summary) and
  // the build keeps why. The call's own failure wins; otherwise an unreadable
  // candidate, and no answer at all without a reported reason is an error.
  // Confirmed choices are not a failed interpretation: no card.
  const interpretationFallback: OrchestrationBase["interpretationFallback"] =
    !confirmedChoicesOnly && interpretationDecision?.source === "fallback"
      ? {
          reason: input.interpretationCandidate?.failure ??
            (interpretationDecision.dropped.includes("*:unparsed") ? "unparsed" : "error"),
        }
      : undefined;
  const interpretedIds = new Set(interpretationDecision ? selectedInterpretationIds(interpretationDecision) : []);
  const followUp3D = resolvedMode === "followUp" && !interpretationDecision ? resolveFollowUp3DRequest(
    intentSourcePrompt,
    (parsedIntent?.requested ?? []).flatMap(({ capability, evidence }) => {
      const id = resolveCustomerCapabilityId(capability);
      return id && isThreeDCapability(id) ? [{ capability: id, evidence: evidence.normalize("NFC") }] : [];
    }),
  ) : null;
  const requestedFollowUp3D = new Set(followUp3D?.requested);
  for (const capability of followUp3D ? catalogChoices : []) {
    if (isThreeDCapability(capability)) requestedFollowUp3D.add(capability);
  }
  // A follow-up scene needs a grounded 3D claim (or a click); the validator
  // already pairs physics with its renderer.
  const interpretedFollowUp = interpretationDecision !== null && resolvedMode === "followUp";
  for (const id of interpretedFollowUp ? interpretedIds : []) {
    if (isThreeDCapability(id)) requestedFollowUp3D.add(id);
  }
  if (requestedFollowUp3D.has("physics-3d")) requestedFollowUp3D.add("visual-3d");
  // The model's positive claims and references can quote the name of a scene
  // the user asked to keep. Preserve those existing elements in the prompt,
  // but do not relay the claim as an instruction to install a new stack.
  const orderedGame = catalogChoices.includes("interactive-game") || (interpretationDecision
    ? interpretedIds.has("interactive-game")
    : explicitlyRequestsPlayableGame(intentSourcePrompt));
  // On `interpretation` the order block carries exactly what was decided:
  // free-text requests (no catalog id) and the selected or kept capabilities.
  const keptOrSelected = new Set([...interpretedIds, ...(interpretationDecision?.keep ?? [])]);
  // L3 K: with confirmed choices the order carries no requests or references
  // read from the text; subject, design decisions, preserve and exclusions stay.
  const customerIntent = parsedIntent && interpretationDecision ? {
    ...parsedIntent,
    requested: confirmedChoicesOnly ? [] : parsedIntent.requested.filter(({ capability }) => {
      const id = resolveCustomerCapabilityId(capability);
      return !id || (keptOrSelected.has(id) && !literalCustomerExclusions.includes(id));
    }),
    ...(confirmedChoicesOnly && { references: [] }),
  } : parsedIntent ? {
    ...parsedIntent,
    requested: parsedIntent.requested.filter(({ capability, description, evidence }) => {
      const id = resolveCustomerCapabilityId(capability);
      if (id && literalCustomerExclusions.includes(id)) return false;
      if (id === "video-embed" && priorGlobalVideoExclusion &&
          !rawCustomerDetection.capabilityIds.includes("video-embed")) return false;
      if (!orderedGame && (id === "interactive-game" || explicitlyRequestsPlayableGame(description))) return false;
      return !id || !followUp3D || !isThreeDCapability(id) || followUp3D.groundedEvidence.has(evidence.normalize("NFC"));
    }),
    references: parsedIntent.references.filter(({ name }) =>
      !followUp3D || requestedFollowUp3D.size > 0 || !explicitlyRequests3D(name)),
  } : null;
  const scopedStructuralCapabilities = resolveScopedStructuralCapabilities(
    resolvedMode === "followUp" ? customerIntent : null,
  );
  // Owner decision 2026-12-03: an unambiguous vocabulary hit in the customer's
  // own words adds a capability the interpretation missed; the interpretation
  // keeps owning exclusions. Speculative, 3D and demo filters still apply below.
  // D1 (PR-4): on `interpretation` no vocabulary hit adds anything.
  const keywordCapabilityCandidates = customerIntent && !interpretationDecision
    ? resolveKeywordCapabilityCandidates(customerIntent, rawCustomerDetection, intentSourcePrompt)
        .filter((id) => !literalCustomerExclusions.includes(id) &&
          (id !== "interactive-game" || orderedGame) && (!followUp3D || !isThreeDCapability(id)))
    : [];
  // B3 (owner decision 2026-12-08): Alina's catalog choice in start_build
  // joins the same channel as the vocabulary hits, so the interpretation's
  // exclusions win and the F2 mute applies below. 3D always needs the
  // customer's own grounded words (known WebGL crashes), and a game needs an
  // ordered game. Without a grounded interpretation the choice is ignored.
  // On `interpretation` Alina's catalog ids are not a second channel: the
  // engine interprets her original customer order itself (logged as ignored).
  const agentCapabilityCandidates = customerIntent && !interpretationDecision
    ? resolveAgentCapabilityCandidates(input.agentCapabilityIds, { literalCustomerExclusions, orderedGame })
    : [];
  const semantic = interpretationDecision
    ? resolveInterpretationSignals(interpretationDecision, customerIntent, {
        scopedStructural: scopedStructuralCapabilities,
        literalExclusions: literalCustomerExclusions,
      })
    : customerIntent ? resolveCustomerIntentSignals({ ...customerIntent,
      excluded: customerIntent.excluded.filter(({ capability }) =>
        !scopedStructuralCapabilities.has(resolveCustomerCapabilityId(capability) ?? "")),
    }, [...keywordCapabilityCandidates, ...agentCapabilityCandidates]) : null;
  const agentAddedCapabilities = agentCapabilityCandidates.filter((id) => semantic?.keywordAddedIds.has(id));
  console.info("[orchestrate] capability_intent", {
    intent: interpretationDecision
      ? interpretationDecision.source === "fallback" ? "safe-default" : "interpretation"
      : semantic ? "llm" : "fallback",
    ...(confirmedChoicesOnly && { confirmedChoicesOnly }),
    ...(interpretationFallback && { fallbackReason: interpretationFallback.reason }),
    keywordAdded: semantic?.keywordAddedIds.size ?? 0,
    capabilitySources: interpretationDecision ? { interpretation: [...(semantic?.requestedIds ?? [])] } : semantic ? {
      llm: [...semantic.requestedIds],
      keyword: [...semantic.keywordAddedIds].filter((id) => !agentAddedCapabilities.includes(id)),
      agent: agentAddedCapabilities,
    } : { keyword: rawCustomerDetection.capabilityIds },
    ...(input.agentCapabilityIds?.length && (!semantic || interpretationDecision) && { agentIgnored: input.agentCapabilityIds }),
  });
  if (interpretationDecision) logInterpretationDecision(interpretationDecision);
  // Plan 2026-12-08 §5.9 (PR-3): in `shadow` the validated interpretation is
  // computed next to today's selection and only the id diff is logged. Today's
  // path keeps deciding; nothing below reads the result.
  if (getInterpretationMode("capabilityDetection") === "shadow") {
    logCapabilityInterpretationShadow({
      candidate: input.interpretationCandidate ??
        (parsedIntent ? { value: parsedIntent, source: inputBrief?.customerIntent ? "brief" : "intent" } : null),
      originalCustomerPrompt: intentSourcePrompt,
      presentCapabilities: resolvedMode === "followUp" ? resolveCapabilitiesPresentInVersion(input.previousFilePaths ?? []) : [],
      clickedCapabilities: clickedDossierIds,
      // Alina's catalog choice is its own channel, not a word hit; counting it
      // here made it read as a keyword-side disagreement (finding on #2040).
      keyword: [
        ...(semantic
          ? [...semantic.requestedIds, ...[...semantic.keywordAddedIds].filter((id) => !agentAddedCapabilities.includes(id))]
          : rawCustomerDetection.capabilityIds),
        ...catalogChoices,
      ],
    });
  }
  const featurePrompt = semantic?.searchPrompt ?? intentSourcePrompt;
  const inferredCapabilities = semantic?.capabilities ??
    ((!input.originalCustomerPrompt && providedCapabilities) || inferCapabilities(intentSourcePrompt));
  const excluded = resolveInitDossierExclusions(input.lifecycleStage === "integrations" ? undefined : initBuildChoices);
  const capabilityRemovalPrompt = input.originalCustomerPrompt ?? input.rawPrompt ?? intentSourcePrompt;
  const capabilityRemoval =
    resolvedMode === "followUp" && !semantic
      ? detectCapabilityRemoval(capabilityRemovalPrompt)
      : { removedCapabilities: [], readdedCapabilities: [], matchedKeywords: [] };
  const literalExclusions = [
    ...literalCustomerExclusions,
    ...(followUp3D?.removesAll3D && requestedFollowUp3D.size === 0 ? THREE_D_CAPABILITIES : []),
  ];
  const readdedCapabilities = (semantic ? [...semantic.requestedIds] : capabilityRemoval.readdedCapabilities)
    .filter((id) => !literalExclusions.includes(id));
  const activeGlobalVideoExclusion = globalVideoExclusion ??
    (readdedCapabilities.includes("video-embed") ? null : priorGlobalVideoExclusion);
  const instructionOnlyCapabilities = getInstructionOnlyCapabilities();
  // On `interpretation` a provider switch is a provider claim plus a provider
  // veto in the interpretation, not a from/to pattern in the words.
  const providerSwitchRemovedCapabilities =
    resolvedMode === "followUp" && !interpretationDecision
      ? resolveProviderSwitchRemovedCapabilities(capabilityRemovalPrompt)
      : [];
  const customerRemovedCapabilities = [
    ...capabilityRemoval.removedCapabilities,
    ...literalExclusions,
    ...(literalExclusions.includes("ecommerce") && !readdedCapabilities.includes("payments") && !inferredCapabilities.needsPayments ? ["payments"] : []),
    ...(semantic?.excludedIds ?? []),
  ].filter((capability) => !readdedCapabilities.includes(capability) && !keptByClick.has(capability) &&
    (!scopedStructuralCapabilities.has(capability) || (capability === "video-embed" && globalVideoExclusion)));
  const removedCapabilities = [...new Set([
    ...customerRemovedCapabilities,
    ...providerSwitchRemovedCapabilities,
  ])].filter((capability) => !readdedCapabilities.includes(capability));
  // Persist the current action separately from the durable veto. Instruction
  // dossiers are selected only on a fresh positive request and are branch-local.
  const inheritedRemovals = (input.priorDesignPlan?.excludedCapabilities ?? input.followUpContract?.removedCapabilities ?? [])
    .map(normalizeCapabilityId)
    .filter((capability) => !readdedCapabilities.includes(capability) &&
      (!instructionOnlyCapabilities.has(capability) || (capability === "video-embed" && priorGlobalVideoExclusion)));
  const activeRemovals = [...new Set([...removedCapabilities, ...inheritedRemovals])];
  // An address section may be titled “Hitta hit”. Only the original order, a
  // deliberate choice, or files from the prior version can authorize a map.
  const fileEvidenceCapabilities = resolveCapabilitiesPresentInVersion(input.previousFilePaths ?? []);
  const mapRequested = initBuildChoices?.dossierIds?.includes("maplibre-map") ||
    explicitDossierIds.includes("maplibre-map") ||
    (semantic
      ? semantic.requestedIds.has("map-display") || semantic.keywordAddedIds.has("map-display")
      : rawCustomerDetection.capabilityIds.includes("map-display"));
  const hasSavedMap = resolvedMode === "followUp" && fileEvidenceCapabilities.includes("map-display");
  // Which order-evidence capabilities this turn supports. On `interpretation`
  // that is the decision (plus clicks and the files), never a vocabulary hit;
  // `requiresOrderEvidence` is read as catalog metadata only.
  const supportedCustomerCapabilities = new Set([
    ...(interpretationDecision ? interpretationDecision.keep : rawCustomerDetection.capabilityIds),
    ...(semantic?.requestedIds ?? []),
    ...agentAddedCapabilities,
    ...catalogChoices,
    ...(resolvedMode === "followUp" ? fileEvidenceCapabilities : []),
  ]);
  const speculativeDossiers = CAPABILITY_VOCABULARY
    .filter(({ capability, requiresOrderEvidence }) =>
      requiresOrderEvidence && !supportedCustomerCapabilities.has(capability),
    )
    .map(({ capability }) => capability);
  if (!mapRequested && !hasSavedMap) speculativeDossiers.push("map-display");
  // Dokument 05 §3B (2026-12-12): in the campaign's first build the cube's
  // «Boka …» is a booking request, built as a form in demo mode (`alina-plan.ts`),
  // not an order for the hosted scheduler and its sample times. The scheduler
  // needs the customer's explicit provider order or a catalog choice (F17); every
  // other build keeps today's rule.
  if (input.campaignFirstBuild === true && resolvedMode === "init" &&
      !catalogChoices.includes("booking") && !ordersHostedBooking(intentSourcePrompt)) {
    speculativeDossiers.push("booking");
  }
  // An ungrounded exclusion is never added this turn; what the files carry stays.
  speculativeDossiers.push(...(interpretationDecision?.vetoed ?? [])
    .filter((id) => !(resolvedMode === "followUp" && fileEvidenceCapabilities.includes(id))));
  // The previous files already carry any delivered scene and its dependencies.
  // A floor or a model suggestion can describe it, but cannot select a new shell.
  if (followUp3D || interpretedFollowUp) {
    speculativeDossiers.push(...THREE_D_CAPABILITIES.filter((id) => !requestedFollowUp3D.has(id)));
  }
  const speculativeInit3D = resolvedMode === "init" && !explicit3DChoice &&
    !semantic?.requestedIds.has("visual-3d") && (interpretationDecision !== null || !explicitlyRequests3D(intentSourcePrompt))
    ? ["visual-3d", "physics-3d"]
    : [];
  // The provider contract resolver understands the source and target of a
  // switch. It needs the original relation to keep the target or leave it unresolved.
  const providerPrompt = providerSwitchRemovedCapabilities.length > 0
    ? capabilityRemovalPrompt
    : semantic ? featurePrompt : input.originalCustomerPrompt ?? input.contractsPrompt ?? prompt;
  const followUpFlags = followUp3D ? {
    ...inferredCapabilities,
    needs3D: requestedFollowUp3D.has("visual-3d"),
    needsPhysics: requestedFollowUp3D.has("physics-3d"),
    needsMotion: requestedFollowUp3D.has("visual-3d") || (inferredCapabilities.needs3D || inferredCapabilities.needsPhysics
      ? followUp3D.independentMotion || semantic?.requestedIds.has("motion") === true || inferredCapabilities.needsParallax ||
        inferredCapabilities.needsPhysics2D || inferredCapabilities.needsGame || inferredCapabilities.needsPremiumVisuals
      : inferredCapabilities.needsMotion),
  } : inferredCapabilities;
  const capabilities = suppressRemovedInferredCapabilities(
    suppressCustomerCapabilityFlags(followUpFlags, activeRemovals),
    [...activeRemovals, ...excluded.capabilities],
  );
  // A speculative init brief can contradict the original request. Apply the
  // exclusion before route planning, dossier fallback and prompt composition.
  const excludeBriefGallery = resolvedMode === "init" && input.lifecycleStage !== "integrations" &&
    !initBuildChoices?.dossierIds?.includes("gallery-lightbox") &&
    excludesImageGallery(capabilityRemovalPrompt);
  const speculativeCapabilityIds = semantic && Array.isArray(inputBrief?.requestedCapabilities)
    ? inputBrief.requestedCapabilities
        .flatMap((value: unknown) => typeof value === "string" ? resolveCustomerCapabilityId(value) ?? [] : [])
        .filter((id: string) => !semantic.requestedIds.has(id) && !semantic.keywordAddedIds.has(id) &&
          !input.followUpContract?.capabilities.includes(id))
    : [];
  const excludedFeatures = [
    ...excluded.capabilities,
    ...activeRemovals,
    ...speculativeCapabilityIds,
    ...speculativeDossiers,
    ...speculativeInit3D,
    ...(excludeBriefGallery ? ["gallery-lightbox"] : []),
  ];
  let scopedBrief = filterRemovedCapabilitiesFromBriefSummary(
    inputBrief,
    [
      ...activeRemovals,
      ...speculativeCapabilityIds,
      ...speculativeDossiers,
      ...speculativeInit3D,
      ...(resolvedMode === "followUp" ? instructionOnlyCapabilities : []),
      ...(excludeBriefGallery ? ["gallery-lightbox"] : []),
      ...excluded.signals,
    ],
  );
  // Structured customer intent is rendered once at higher priority as its
  // own order block. Keep it out of the speculative brief projection.
  if (scopedBrief && ("customerIntent" in scopedBrief || (semantic && Array.isArray(scopedBrief.requestedCapabilities)))) {
    scopedBrief = { ...scopedBrief };
    delete scopedBrief.customerIntent;
    if (semantic && Array.isArray(scopedBrief.requestedCapabilities)) {
      scopedBrief.requestedCapabilities = scopedBrief.requestedCapabilities
        .filter((value) => typeof value === "string" && (semantic.requestedIds.has(normalizeCapabilityId(value)) ||
          semantic.keywordAddedIds.has(normalizeCapabilityId(value))));
    }
  }
  const { brief: routeScopedBrief, excludedRoutePaths: excludedFeatureRoutePaths } = scopeExcludedFeaturePages(
    scopedBrief, getExcludedFeatureRoutePaths(excludedFeatures), excludedFeatures,
  );
  const scopedPageBrief = hasExplicitOnePageWebsite(intentSourcePrompt, buildIntent, resolvedMode)
    ? scopeOnePageBrief(routeScopedBrief) : routeScopedBrief;
  const brief = projectDesignBrief(scopedPageBrief, [...activeRemovals, ...excluded.capabilities], [
    ...(input.priorDesignPlan?.sectionDecisions ?? []), ...(customerIntent?.designDecisions ?? []),
  ]);
  const removedDossiers = resolveDossiersPresentInVersion(
    (input.previousFilePaths ?? []).map((path) => ({ path })),
    input.configuredEnvKeys,
  )
    .map((selected) => selected.entry)
    .filter((entry) =>
      removedCapabilities.includes(entry.capability.toLowerCase()),
    );
  const removedDossierIds = removedDossiers.map((entry) => entry.id);
  const isF3ApprovalRound =
    input.lifecycleStage === "integrations" &&
    (input.dossierProviderHints?.length ?? 0) > 0;
  const f3ApprovedCapabilities = Array.from(
    new Set([
      ...(input.followUpContract?.f3ApprovedCapabilities ?? []),
      ...(isF3ApprovalRound ? input.requestedDossierCapabilities ?? [] : []),
    ]),
  ).filter(
    (capability) =>
      !activeRemovals.includes(capability.trim().toLowerCase()),
  );
  const f3ApprovedProviders = filterProvidersForRemovedCapabilities(
    Array.from(
      new Set([
        ...(input.followUpContract?.f3ApprovedProviders ?? []),
        ...(isF3ApprovalRound ? input.dossierProviderHints ?? [] : []),
      ]),
    ),
    activeRemovals,
    input.followUpContract?.inheritedProviderContracts ?? [],
  );
  const capabilityRemovalHint = buildCapabilityRemovalHint(
    removedCapabilities,
    removedDossiers,
  );
  if (removedCapabilities.length > 0) {
    console.info("[orchestrate] followup_capability_removal", {
      chatId: input.chatId ?? null,
      removedCapabilities,
      removedDossierIds,
      matchedKeywords: capabilityRemoval.matchedKeywords,
    });
  }

  // P32 Fas A: `requestKind` carried on `OrchestrationInput` for *future*
  // branching in `deriveBuildSpec()`. Today it is logged at the call-site
  // (devLog `request.kind.classified`) and does **not** alter the pipeline —
  // see the parked plan `P32-request-type-taxonomy.md` in git history (Fas B
  // is the step that wires it into BuildSpec). Multiple audit-rounds have
  // flagged the apparent disconnect; keep the field + this explicit note until
  // Fas B lands so the intent of the dead-looking signal is documented in code.

  const effectivePersistedScaffoldId =
    importedRepoMode || ignorePersistedScaffoldForMatch ? null : persistedScaffoldId;
  const scaffoldQueryContext = buildScaffoldQueryContext(brief);
  // Builder "Scaffold: Av" → thin baseline on init (and after clear-redesign
  // unlock). Persisted/contract must win on normal follow-ups so Av in the
  // header does not rip out an established scaffold. Templates stay null.
  if (importedRepoMode) {
    resolvedScaffold = null;
  } else if (effectiveScaffoldMode === "manual" && scaffoldId) {
    resolvedScaffold = getScaffoldById(scaffoldId);
    scaffoldSelection = {
      ...scaffoldSelection,
      selectedScaffold: resolvedScaffold?.id ?? null,
      selectionMethod: "manual",
      selectionConfidence: resolvedScaffold ? "high" : "low",
      topCandidates: resolvedScaffold
        ? [{ id: resolvedScaffold.id, score: 1, source: "keyword" }]
        : [],
    };
  } else if (effectivePersistedScaffoldId) {
    resolvedScaffold = getScaffoldById(effectivePersistedScaffoldId);
    scaffoldSelection = {
      ...scaffoldSelection,
      selectedScaffold: resolvedScaffold?.id ?? effectivePersistedScaffoldId,
      selectionMethod: "persisted",
      selectionConfidence: resolvedScaffold ? "high" : "low",
      topCandidates: [{ id: effectivePersistedScaffoldId, score: 1, source: "keyword" }],
    };
  } else if (effectiveScaffoldMode === "off") {
    resolvedScaffold = buildIntent === "template" ? null : getScaffoldById(SCAFFOLD_OFF_BASELINE_ID);
    scaffoldSelection = {
      ...scaffoldSelection,
      selectedScaffold: resolvedScaffold?.id ?? null,
      selectionMethod: "off",
      selectionConfidence: resolvedScaffold ? "high" : "low",
      topCandidates: resolvedScaffold
        ? [{ id: resolvedScaffold.id, score: 1, source: "keyword" }]
        : [],
    };
  } else if (effectiveScaffoldMode === "auto") {
    // P26: scaffold matcher (embedding + keyword) must see the *raw* user
    // message, not the wrapped optimizedMessage. See `scaffoldMatchPrompt`
    // doc on `OrchestrationInput` for the full failure mode.
    const scaffoldMatcherPrompt = input.scaffoldMatchPrompt ?? prompt;
    // Plan 2026-12-08 PR-7: in `interpretation` the first-build brief's
    // validated `starter` decides; without one the matcher below is the
    // reserve and reads no keywords (`isScaffoldKeywordMatchDisabled`).
    // Only an explicit Hemsida/App choice binds the starter; otherwise the
    // website→app promotion below treats it like any other Auto pick.
    const starter = planStarter("scaffoldSelection", {
      brief: inputBrief,
      buildIntent: input.buildIntentExplicit === true ? buildIntent : null,
      firstBuild: resolvedMode === "init" && buildIntent !== "template",
    });
    const starterScaffold = starter.mode === "interpretation" ? starter.choice.scaffold : null;
    const autoSelection = starterScaffold
      ? { scaffold: starterScaffold, meta: starterSelectionMeta(starterScaffold) }
      : await matchScaffoldAuto(scaffoldMatcherPrompt, buildIntent, {
          useEmbeddings: embeddingScaffoldMatch,
          queryContext: scaffoldQueryContext,
          capabilities,
        });
    resolvedScaffold = autoSelection.scaffold;
    scaffoldSelection = autoSelection.meta;

    // An explicit Byggval Hemsida/App choice also binds the SCAFFOLD, not just the
    // intent — see `scaffoldForExplicitIntent` for why. The create-chat pre-match
    // applies the same helper, so the Deep Brief and codegen agree on which
    // scaffold survived.
    if (input.buildIntentExplicit === true && resolvedScaffold) {
      const intentSafeScaffold = scaffoldForExplicitIntent(resolvedScaffold, buildIntent);
      if (intentSafeScaffold?.id !== resolvedScaffold.id) {
        console.info("[scaffold] scaffold_rejected_for_explicit_intent", {
          chatId: input.chatId ?? null,
          buildIntent,
          rejectedScaffoldId: resolvedScaffold.id,
          fallbackScaffoldId: intentSafeScaffold?.id ?? null,
        });
        resolvedScaffold = intentSafeScaffold;
        scaffoldSelection = {
          ...scaffoldSelection,
          selectedScaffold: intentSafeScaffold?.id ?? null,
          selectionMethod: "default",
          selectionConfidence: "low",
          topCandidates: intentSafeScaffold
            ? [{ id: intentSafeScaffold.id, score: 0, source: "keyword" }]
            : [],
        };
      }
    }
    if (starter.mode === "shadow") {
      logStarterShadow({
        point: "scaffoldSelection",
        today: resolvedScaffold?.id,
        interpretation: starter.choice.scaffold?.id,
        briefHasStarter: starter.briefHasStarter,
        dropped: starter.choice.dropped,
      });
    }

    if (scaffoldSelection.semanticUnavailableReason) {
      console.info("[scaffold] scaffold_semantic_unavailable", {
        reason: scaffoldSelection.semanticUnavailableReason,
        fallbackScaffoldId: resolvedScaffold?.id ?? null,
        method: scaffoldSelection.selectionMethod,
      });

      // P26 (post-review note): tidigare hade vi här en fallback som
      // återgick till `persistedScaffoldId` när embedding föll. Reviewer
      // visade att den var död kod: vi når denna `auto`-gren bara när
      // `effectivePersistedScaffoldId` är falsy, dvs antingen finns inget
      // persisted-id eller `ignorePersistedScaffoldForMatch === true`. I
      // båda fallen kunde fallback-vilkoret aldrig sätts. Borttaget för
      // att undvika förvirring. Den ledande root-cause-fixen (A1: rå
      // message till embedding via `scaffoldMatchPrompt`) hindrar de
      // flesta embedding-fail i praktiken; om vi i framtiden vill täcka
      // unlock-fallet (clear-redesign + embedding-fail → fall tillbaka
      // ändå) ska det göras genom att lägga checken UTANFÖR auto-grenen,
      // efter scaffold-resolutionen, inte härinne.
    }

  }

  // ── 5-3 freeze-enforcement (scaffold) ──
  // Close the orchestrate manual-bypass: a neutral follow-up that sent
  // `scaffoldMode:"manual"` + a different scaffoldId must not swap away from
  // the frozen contract scaffold. clear-redesign (ignorePersistedScaffoldForMatch)
  // stays exempt. Behaviour-neutral when there is no drift.
  const scaffoldFreeze = enforceFollowUpScaffoldFreeze({
    resolvedMode,
    ignorePersistedScaffoldForMatch,
    // Imported repos: never let a contract scaffold id (possibly pinned by an
    // older buggy follow-up) resurrect a scaffold onto a verbatim repo.
    contractScaffoldId: importedRepoMode
      ? null
      : input.followUpContract?.scaffoldId ?? null,
    resolvedScaffoldId: resolvedScaffold?.id ?? null,
  });
  if (scaffoldFreeze.clamped && scaffoldFreeze.scaffoldId) {
    const frozenScaffold = getScaffoldById(scaffoldFreeze.scaffoldId);
    if (frozenScaffold) {
      const driftedFromScaffoldId = resolvedScaffold?.id ?? null;
      resolvedScaffold = frozenScaffold;
      scaffoldSelection = {
        ...scaffoldSelection,
        selectedScaffold: frozenScaffold.id,
        selectionMethod: "persisted",
        selectionConfidence: "high",
        topCandidates: [{ id: frozenScaffold.id, score: 1, source: "keyword" }],
      };
      emitFollowUpFreezeDrift("scaffold", {
        chatId: input.chatId ?? null,
        from: driftedFromScaffoldId,
        to: frozenScaffold.id,
        requestedScaffoldMode: scaffoldMode,
      });
    }
  }

  // P26 (OMTAG Fas 2·A guard): `build_intent_promoted` (website -> app) must
  // not fire on follow-ups when the user already has a persisted non-app
  // scaffold. A bug-fix prompt that happens to land on `app-shell` via
  // keyword fallback would otherwise permanently flip the entire project's
  // intent, route plan and BuildSpec policy. Pure helper below so the
  // decision is unit-testable in isolation.
  const intentPromotionDecision = resolveBuildIntentPromotion({
    buildIntent,
    scaffoldMode,
    resolvedScaffoldId: resolvedScaffold?.id ?? null,
    selectionConfidence: scaffoldSelection.selectionConfidence ?? null,
    resolvedMode,
    persistedScaffoldId,
    ignorePersistedScaffoldForMatch,
    buildIntentExplicit: input.buildIntentExplicit === true,
  });
  const intentPromotionBlockedForFollowUp =
    intentPromotionDecision.blockedForFollowUp;
  const promotionCandidate = intentPromotionDecision.promoted ? "app" : buildIntent;
  // Manual app selection has the existing Byggval exception, but entry-method
  // precedence must survive both manual and implicit auto promotion. Production
  // callers normalize before brief/prematch; direct calls use the same owner here.
  const frozenBuildIntent = resolveFollowUpFrozenBuildIntent({
    resolvedMode,
    ignorePersistedScaffoldForMatch,
    contractScaffoldId: importedRepoMode ? null : input.followUpContract?.scaffoldId ?? null,
    resolvedScaffoldId: resolvedScaffold?.id ?? null,
    contractBuildIntent: input.followUpContract?.buildIntent,
    allowedBuildIntents: resolvedScaffold?.allowedBuildIntents ?? [],
  });
  const effectiveBuildIntent = frozenBuildIntent ?? resolveBuildIntentWithScaffold(
    input.buildMethod,
    promotionCandidate,
    effectiveScaffoldMode,
    resolvedScaffold?.id,
  );
  const intentPromoted = intentPromotionDecision.promoted && effectiveBuildIntent === "app";
  const intentPromotedByManualScaffold =
    !intentPromoted && buildIntent === "website" && effectiveBuildIntent === "app";

  // Final server-side truth: manual ids, persisted ids, follow-up freeze and
  // auto selection all converge here, after website→app promotion has resolved
  // the effective intent. No downstream route/build-spec/serialization stage
  // may observe a scaffold whose manifest rejects that intent.
  const intentCompatibleScaffold = scaffoldForIntent(
    resolvedScaffold,
    effectiveBuildIntent,
  );
  if (intentCompatibleScaffold?.id !== resolvedScaffold?.id) {
    console.info("[scaffold] scaffold_rejected_for_effective_intent", {
      chatId: input.chatId ?? null,
      effectiveBuildIntent,
      rejectedScaffoldId: resolvedScaffold?.id ?? null,
      fallbackScaffoldId: intentCompatibleScaffold?.id ?? null,
      selectionMethod: scaffoldSelection.selectionMethod,
    });
    resolvedScaffold = intentCompatibleScaffold;
    scaffoldSelection = {
      ...scaffoldSelection,
      selectedScaffold: intentCompatibleScaffold?.id ?? null,
      selectionMethod: "default",
      selectionConfidence: "low",
      topCandidates: intentCompatibleScaffold
        ? [{ id: intentCompatibleScaffold.id, score: 0, source: "keyword" }]
        : [],
    };
  }

  if (intentPromotionBlockedForFollowUp) {
    console.info("[orchestrate] intent_promotion_blocked_followup", {
      chatId: input.chatId ?? null,
      from: buildIntent,
      wouldHaveBeen: "app",
      scaffoldId: resolvedScaffold?.id,
      persistedScaffoldId,
      reason: "Follow-up runs do not flip project intent away from persisted non-app scaffold",
    });
  }

  if (intentPromoted) {
    console.info("[orchestrate] build_intent_promoted", {
      from: buildIntent,
      to: effectiveBuildIntent,
      scaffoldId: resolvedScaffold?.id,
      scaffoldConfidence: scaffoldSelection.selectionConfidence,
      reason: "Auto-selected app scaffold implies app intent for route planning and downstream context",
    });
  }

  if (intentPromotedByManualScaffold) {
    console.info("[orchestrate] build_intent_promoted_by_manual_scaffold", {
      from: buildIntent,
      to: effectiveBuildIntent,
      scaffoldId: resolvedScaffold?.id,
      reason: "A manually pinned app scaffold overrides a conflicting website target",
    });
  }

  // Gate integration-heavy capability hints (payments/database) on the
  // lifecycle stage so F2 (design) stays mock-first and never instructs real
  // env keys / API routes — those belong to F3. `lifecycleStage` is the same
  // signal that drives `stage: "integrations"` below (F3 is opt-in via
  // the "Bygg integrationer" override only). See `.cursor/rules/env-flow-f2-mute.mdc`.
  const capabilityHints = [
    buildCapabilityHints(capabilities, {
      lifecycleStage:
        input.lifecycleStage === "integrations" ? "integrations" : "design",
    }),
    capabilityRemovalHint,
  ]
    .filter((hint): hint is string => Boolean(hint))
    .join("\n\n");

  // Locale resolution priority:
  //   1. Explicit `input.locale` (caller-overridable, e.g. CLI traces)
  //   2. `brief.locale` if the brief schema already carries one
  //   3. "sv" — every Sajtmaskin scaffold emits `<html lang="sv">`
  // Without this wiring, buildRoutePlan would silently fall back to its
  // own internal "sv" default and any future English brief would still
  // see `/blogg`/`/kontakt` survive the locale-alternate dedupe.
  const briefLocaleRaw = (brief as { locale?: unknown } | null | undefined)?.locale;
  const briefLocale =
    typeof briefLocaleRaw === "string" && briefLocaleRaw.trim().length > 0
      ? briefLocaleRaw.trim()
      : null;
  const resolvedLocale = input.locale ?? briefLocale ?? "sv";

  // Plan 2026-12-08 PR-8: `matching.routePlan` (first build) in route-interpretation.ts.
  // In `shadow` the interpreted plan feeds the build budget's shadow only.
  const { plan: routePlan, shadowPlan: shadowRoutePlan } = planRoutesWithShadow({
    prompt: routePlanPrompt ?? prompt,
    originalCustomerPrompt: intentSourcePrompt,
    excludedFeatureRoutePaths,
    buildIntent: effectiveBuildIntent,
    brief,
    resolvedScaffold,
    generationMode: resolvedMode,
    existingRoutePaths,
    locale: resolvedLocale,
    // Byggval (init controls): structured hint wins over prompt-text regex.
    pageCountHint: input.pageCountHint ?? null,
    // Ägarbeslut 2026-12-10: unset is the first build's default of one page.
    ...(input.firstBuildPageCount !== undefined && { firstBuildPageCount: input.firstBuildPageCount }),
    ...(input.pageTopics?.length && { pageTopics: input.pageTopics }),
    // SKISSGOLV2: the campaign's first build never gets the short teaser sections.
    ...(input.campaignFirstBuild === true && { campaignFirstBuild: true }),
  });

  // ── 5-6 freeze-enforcement (route) — HARD CLAMP + explicit route-removal ──
  // #168 (5-3) detected route drift but never restored it (signal-only). 5-6
  // closes that: a neutral follow-up's resolved plan must keep the contract's
  // frozen routes (existing + deferred-shell) — they are a *floor*. Any frozen
  // route SILENTLY dropped is restored; two exemptions keep intentional change
  // working: clear-redesign (`ignorePersistedScaffoldForMatch`) and EXPLICIT
  // route-removal (the canonical `collectExplicitRouteRemovals` signal — the
  // same one `buildRoutePlan` honors). Defensive: the whole clamp is wrapped so
  // a clamp/telemetry failure can NEVER throw and break generation. Drift
  // telemetry stays — drift is now both clamped AND logged.
  const contractExistingRoutePaths =
    input.followUpContract?.routePlan.existingRoutePaths ?? [];
  const contractShellRoutePaths =
    input.followUpContract?.routePlan.existingShellRoutePaths ?? [];
  const routeDrift = detectFollowUpRouteDrift({
    resolvedMode,
    ignorePersistedScaffoldForMatch,
    contractExistingRoutePaths,
    contractShellRoutePaths,
    resolvedRoutePaths: routePlan.routes.map((route) => route.path),
  });
  if (routeDrift.drifted) {
    emitFollowUpFreezeDrift("route", {
      chatId: input.chatId ?? null,
      droppedPaths: routeDrift.droppedPaths,
      droppedShellPaths: routeDrift.droppedShellPaths,
    });
  }
  try {
    if (
      resolvedMode === "followUp" &&
      !ignorePersistedScaffoldForMatch &&
      (contractExistingRoutePaths.length > 0 || contractShellRoutePaths.length > 0)
    ) {
      const frozenAllPaths = Array.from(
        new Set(
          [...contractExistingRoutePaths, ...contractShellRoutePaths].map((path) =>
            normalizeRoutePath(path),
          ),
        ),
      );
      // Canonical route-removal signal (owner: route-plan/planning-helpers).
      // Use the same route-planning prompt + intent buildRoutePlan used so the
      // clamp and the planner agree on what counts as an intentional removal.
      const currentFeatureExclusions = getExcludedFeatureRoutePaths([
        ...customerRemovedCapabilities,
      ]);
      const explicitRouteRemovals = [
        ...collectExplicitRouteRemovals(
          routePlanPrompt ?? prompt,
          effectiveBuildIntent,
          frozenAllPaths,
        ),
        ...[...excludedFeatureRoutePaths].filter((path) => currentFeatureExclusions.has(path)),
      ];
      const routeClamp = enforceFollowUpRouteFreeze({
        resolvedMode,
        ignorePersistedScaffoldForMatch,
        contractExistingRoutePaths,
        contractShellRoutePaths,
        resolvedRoutePaths: routePlan.routes.map((route) => route.path),
        explicitRouteRemovals,
      });
      if (routeClamp.clamped) {
        const existingPlanPaths = new Set(
          routePlan.routes.map((route) => normalizeRoutePath(route.path)),
        );
        for (const restorePath of routeClamp.restoredPaths) {
          if (existingPlanPaths.has(restorePath)) continue;
          const isRoot = restorePath === "/";
          const restoredRoute: PlannedRoute = {
            path: restorePath,
            name: routeNameForRestoredPath(restorePath, effectiveBuildIntent),
            intent: isRoot
              ? "Keep the root route as the primary entry point while applying follow-up changes."
              : `Preserve the existing ${restorePath} route — frozen by the follow-up contract; the user did not ask to remove it.`,
            required: isRoot,
          };
          routePlan.routes.push(restoredRoute);
          existingPlanPaths.add(restorePath);
        }
        emitFollowUpFreezeDrift("route", {
          chatId: input.chatId ?? null,
          clamped: true,
          restoredPaths: routeClamp.restoredPaths,
          restoredShellPaths: routeClamp.restoredShellPaths,
          allowedRemovalPaths: routeClamp.allowedRemovalPaths,
        });
      }
    }
  } catch (err) {
    // Defensive: a route-clamp/telemetry failure must NEVER break generation.
    console.warn(
      "[orchestrate] followup route-clamp failed — continuing without clamp:",
      err instanceof Error ? err.message : err,
    );
  }

  // (The third `retainedCapabilities` argument left 2026-08-06 with the
  // parked paddle-billing dossier — it only fed the subscriptions→payments
  // residue-sweep, which is gone.)
  const projectProviderEvidence = detectProjectProviderEvidence(
    input.previousFiles ?? [],
    getPreGenerationContractsConfigFromManifest().providerRules,
  );
  // PR-5 (`integrationContracts`): the contracts read the decision that
  // `capabilityDetection = interpretation` made; without a decision they keep
  // today's path. The prompt then serves only the stop-only safety net (D3),
  // so it is the customer's own order, not the claims' descriptions.
  // L3 K: confirmed choices read the decision in every mode, never the brief's prose.
  const contractsMode = confirmedChoicesOnly ? "interpretation" : getInterpretationMode("integrationContracts");
  const contractInterpretation = interpretationDecision && contractsMode !== "keyword"
    ? contractInterpretationFromDecision(interpretationDecision, (customerIntent?.references ?? []).map(({ name }) => name))
    : null;
  const inferContracts = (interpretation: ContractInterpretation | null) => filterRemovedCapabilitiesFromContracts(
    inferPreGenerationContracts({
      prompt: interpretation ? intentSourcePrompt : providerPrompt,
      buildIntent: effectiveBuildIntent,
      brief,
      capabilities,
      inheritedIntegrations: input.followUpContract?.inheritedProviderContracts,
      projectProviderEvidence,
      interpretation,
    }),
    [...customerRemovedCapabilities, ...inheritedRemovals],
    excluded.ids.size ? excluded.excludesIntegration : undefined,
  );
  const preGenerationContracts = inferContracts(contractsMode === "interpretation" ? contractInterpretation : null);
  if (contractsMode === "shadow" && contractInterpretation && interpretationDecision) {
    logInterpretationShadowDiff({
      point: "integrationContracts",
      source: interpretationDecision.source,
      keyword: contractShadowEntries(preGenerationContracts),
      interpretation: contractShadowEntries(inferContracts(contractInterpretation)),
    });
  }
  const clearRedesign = input.followUpIntent === "clear-redesign";
  const openInitialComposition = resolvedMode === "init" &&
    !initBuildChoices?.variantId && !initBuildChoices?.heroChoice;
  const explicitVariant = (openInitialComposition || clearRedesign) && !importedRepoMode
    ? resolveExplicitDesignVariant(
        canonicalDesignRequest(input, input.rawPrompt ?? ""),
        resolvedScaffold?.id,
      )
    : null;
  const recipeExclusions = new Set([
    ...activeRemovals, ...excluded.capabilities, ...(excludeBriefGallery ? ["gallery-lightbox"] : []),
  ]);
  const designPlan = !importedRepoMode && effectiveBuildIntent !== "template"
    ? resolveBuildDesignPlan({
        brief,
        priorPlan: input.priorDesignPlan && priorGlobalVideoExclusion && readdedCapabilities.includes("video-embed")
          ? { ...input.priorDesignPlan, sectionDecisions: input.priorDesignPlan.sectionDecisions.filter((decision) => !isGlobalVideoExclusion(decision)) }
          : input.priorDesignPlan,
        decisions: [...customerIntent?.designDecisions ?? [], ...activeGlobalVideoExclusion ? [activeGlobalVideoExclusion] : []],
        excludedCapabilities: [...recipeExclusions].sort(),
        initChoices: resolvedMode === "followUp" && input.confirmedHeroCorrection
          ? { heroChoice: input.confirmedHeroCorrection }
          : initBuildChoices,
        assets: input.designReferences,
        routes: routePlan.routes.map(({ path }) => path),
        mode: resolvedMode,
        buildIntent: effectiveBuildIntent,
        clearRedesign,
        considerCompositions: !explicitVariant && (openInitialComposition || clearRedesign),
      })
    : undefined;
  const deriveCurrentBuildSpec = () => ({
    ...inheritQualityTargetFromPriorVersion(
      input.chatId,
      deriveBuildSpec({
        initBuildChoices: resolvedMode === "followUp" && !input.importedRepoMode && input.confirmedHeroCorrection
          ? { heroChoice: input.confirmedHeroCorrection }
          : initBuildChoices,
        prompt: buildSpecPrompt ?? prompt,
        buildIntent: effectiveBuildIntent,
        generationMode: resolvedMode,
        resolvedScaffold,
        routePlan,
        shadowRoutePlan,
        preGenerationContracts,
        promptStrategyMeta,
        capabilities,
        brief,
        isFirstCodeGeneration: input.isFirstCodeGeneration,
        existingShellRoutePaths,
        scaffoldUnlockedForMatch: ignorePersistedScaffoldForMatch,
        stageOverride:
          input.lifecycleStage === "integrations" ? "integrations" : undefined,
        // Q5a (2026-04-21): scale token budgets based on the resolved
        // model's input context window. Was implemented in build-spec but
        // never wired — 1M-window models silently used 200k-baseline budgets.
        modelContextWindowTokens: getModelContextWindowTokens(input.engineModelId),
        // Byggval (init controls): strukturerat komplexitetsval → quality-golv
        // och context-bias in deriveBuildSpec.
        complexityHint: input.complexityHint ?? null,
      }),
      input.priorQualityTarget,
    ),
    ...(designPlan && { designPlan }),
  });
  let buildSpec = deriveCurrentBuildSpec();
  const repairIntentPrompt = input.rawPrompt ?? input.capabilitiesPrompt ?? prompt;
  const hasImages = !imagesRemovedFrom(designPlan?.sectionDecisions ?? [], null) && (
    Boolean(input.mediaCatalog?.length) ||
    input.requestAttachments?.some(isImageRequestAttachment) === true ||
    designPlan?.assets.some(({ kind, url }) => kind === "image" && Boolean(url)) === true
  );
  // Copy edits and small local-layout edits keep their existing sections. A follow-up
  // gets the catalog for a redesign, a new page or capability, or a new element the
  // planner's interpretation asks for (B6). The add-verb only decides without one.
  const followUpAddsUi = clearRedesign || (buildSpec.changeScope !== "copy" && buildSpec.changeScope !== "integration" && (
    buildSpec.changeScope === "redesign" || buildSpec.changeScope === "page-addition" ||
    input.followUpIntent === "capability-add" ||
    (interpretationDecision
      // Safe default without an interpretation: the catalog stays closed (§5.6).
      ? interpretationDecision.source !== "fallback" && semantic !== null && (
          interpretationDecision.turn?.addsUi === true ||
          (customerIntent
            ? plannerRequestsNewUi(customerIntent, semantic, { localLayout: buildSpec.changeScope === "local-layout" })
            : semantic.requestedIds.size > 0))
      : customerIntent && semantic
        ? plannerRequestsNewUi(customerIntent, semantic, { localLayout: buildSpec.changeScope === "local-layout" })
        : /(?:^|[^\p{L}])(?:lägg till|lägg in|infoga|add|insert|introduce)(?!\p{L})/iu.test(intentSourcePrompt))
  ));
  const canBrowseRecipes = includeRemoteUiRecipes && !importedRepoMode &&
    input.lifecycleStage !== "integrations" && effectiveBuildIntent !== "template" &&
    !isTargetedRepairPrompt(repairIntentPrompt) && (resolvedMode === "init" || followUpAddsUi);
  let contractsChangedAfterBuildSpec = false;

  // Deterministic dossier selection: brief.requestedCapabilities -> exact
  // dossier per capability. No embeddings, no fuzzy match, no caps. The
  // pipeline is gated by FEATURES.useDossierPipeline so it can be disabled
  // per environment if the dossier pool is unhealthy.
  let dossierSelection: DossierSelectionResult | null = null;
  let dossierIntegrationDecisions: OrchestrationBase["dossierIntegrationDecisions"] = [];
  let dossierRequestedCapabilities: string[] = [];
  let instructionDossierIds: string[] = [];
  let mutedCapabilities: string[] = [];
  let mutedDossierIds: string[] = [];
  if (FEATURES.useDossierPipeline) {
    try {
      const rawDossierPrompt = semantic
        ? featurePrompt
        : input.originalCustomerPrompt ?? input.rawPrompt ?? input.capabilitiesPrompt ?? input.prompt;
      // On `interpretation` a provider comes from the claim (pinned via
      // `semantic.referencedDossiers`) or a click, never from relevance words,
      // and a provider the customer left is not selected.
      const dossierProviderPrompt = interpretationDecision
        ? ""
        : providerSwitchRemovedCapabilities.length > 0 ? providerPrompt : rawDossierPrompt;
      const excludedDossierIds = interpretationDecision?.vetoedProviders.length
        ? new Set([...excluded.ids, ...interpretationDecision.vetoedProviders])
        : excluded.ids;
      const directDetection = rawDossierPrompt === intentSourcePrompt
        ? rawCustomerDetection
        : detectFollowUpCapabilities(rawDossierPrompt, { mode: resolvedMode });
      const explicitCapabilityIds = semantic
        ? [...semantic.requestedIds, ...semantic.keywordAddedIds]
        : directDetection.capabilityIds;
      // On `interpretation` the bridge flags mirror the selected ids, so the
      // claim's capability (auth vs contact-form) already tells the forms apart.
      const inferredCapabilityIds = resolveDossierCapabilitiesFromInferredCapabilities(capabilities, {
        formsAreAuthOnly: !interpretationDecision && !explicitCapabilityIds.includes("contact-form") &&
          hasOnlyAuthenticationForms(rawDossierPrompt),
      });
      const briefCapsRaw = (brief as { requestedCapabilities?: unknown } | null | undefined)
        ?.requestedCapabilities;
      const briefCapsArray = Array.isArray(briefCapsRaw)
        ? briefCapsRaw.filter((c): c is string => typeof c === "string")
        : [];
      // Plan 06 (2026-04-24): caller-provided ids from
      // `detectFollowUpCapabilities` cover the 13 dossier capabilities the
      // P26 inferred-capability bridge does not (contact-form, carousel,
      // testimonials-section, …). Order: brief → inferred → caller, with
      // dedup so the same capability doesn't double up downstream.
      const callerProvidedCapabilityIds = (input.requestedDossierCapabilities ?? [])
        .filter((c): c is string => typeof c === "string" && c.trim().length > 0)
        .map((c) => c.trim().toLowerCase());
      // A selected media-library video can arrive with a prompt like "use this".
      const attachmentCapabilityIds =
        input.requestAttachments?.some(isVideoRequestAttachment) &&
        (interpretationDecision
          ? !interpretationDecision.remove.includes("video-embed") && !interpretationDecision.vetoed.includes("video-embed")
          : !isCapabilityNegated(rawDossierPrompt, "video-embed"))
          ? ["video-embed"]
          : [];
      const pickedDossiers = (initBuildChoices?.dossierIds ?? [])
        .map((id) => getDossierById(id)).filter((entry) => entry !== null);
      const directlyRequestedDossiers = explicitDossierIds.flatMap((id) => getDossierById(id) ?? []);
      // The last pin per capability wins. On `interpretation` a click beats the
      // model's provider (§5.5, F2 on #2068); `keyword` keeps today's order.
      const clickedPins = [...pickedDossiers, ...directlyRequestedDossiers];
      const referencedPins = semantic?.referencedDossiers ?? [];
      const pinnedDossierIds = (interpretationDecision ? [...referencedPins, ...clickedPins] : [...clickedPins, ...referencedPins])
        .filter(({ capability }) => !activeRemovals.includes(normalizeCapabilityId(capability)))
        .map(({ id }) => id);
      const pickedCapabilities = clickedPins.map((entry) => entry.capability);
      // Physics uses the existing renderer dossier as its shell.
      if (pickedCapabilities.includes("physics-3d")) pickedCapabilities.push("visual-3d");
      const explicitInstructionCapabilities = new Set([
        ...(!semantic && (directDetection.referencesExistingCapability || input.capabilityModifyHint)
          ? []
          : explicitCapabilityIds),
        ...detectRequestedDossierIds(rawDossierPrompt).flatMap((id) => {
          const entry = getDossierById(id);
          return entry ? [entry.capability] : [];
        }),
        ...attachmentCapabilityIds,
        ...pickedCapabilities,
        ...readdedCapabilities,
        ...(initBuildChoices?.heroChoice?.kind === "video" ? ["video-embed"] : []),
      ].map(normalizeCapabilityId).filter((id) => instructionOnlyCapabilities.has(id)));
      const mergedCapsRaw = Array.from(
        new Set([
          ...(semantic ? explicitCapabilityIds : briefCapsArray.map((c) => c.toLowerCase())),
          ...inferredCapabilityIds,
          ...(!semantic || isF3ApprovalRound ? callerProvidedCapabilityIds : []),
          ...attachmentCapabilityIds,
          ...pickedCapabilities,
          ...requestedFollowUp3D,
          ...(mapRequested ? ["map-display"] : []),
          ...(initBuildChoices?.heroChoice?.kind === "video" ? ["video-embed"] : []),
          ...explicitInstructionCapabilities,
        ]),
      );
      const promptFilter = filterDossierCapabilitiesForPromptWithMutes({
        capabilities: mergedCapsRaw.filter((id) => {
          const capability = normalizeCapabilityId(id);
          return !activeRemovals.includes(capability) &&
            !speculativeDossiers.includes(capability) &&
            !excluded.signals.has(id) && !excluded.capabilities.includes(capability) &&
            (resolvedMode === "init" || !instructionOnlyCapabilities.has(capability) ||
              explicitInstructionCapabilities.has(capability));
        }),
        explicitCapabilities: [
          ...pickedCapabilities, ...(semantic?.requestedIds ?? []), ...(semantic?.keywordAddedIds ?? []), ...requestedFollowUp3D,
        ],
        plannerOwnsIntent: semantic !== null,
        presentCapabilities: resolvedMode === "followUp" ? fileEvidenceCapabilities : [],
        prompt: rawDossierPrompt,
        stage: buildSpec.stage,
      });
      const mergedCaps = promptFilter.capabilities;
      mutedCapabilities = promptFilter.mutedCapabilities;
      // F2 must defer the integration code, but it must not forget WHICH
      // provider-specific sibling the user selected. Resolve the muted subset
      // against the same raw prompt now and persist only its dossier ids; F3
      // can later use those ids as deterministic selection pins without ever
      // injecting the dossiers into F2.
      if (mutedCapabilities.length > 0) {
        // Bara VAL, aldrig defaults. Snapshot-mergen tolkar varje id här som
        // "användaren valde det här syskonet nu" och låter det ersätta ett
        // tidigare syskon för samma capability. En neutral uppföljning ("gör
        // rubriken större") bär ingen providerhint, men capability-floor:en
        // håller kvar `auth` — så en ofiltrerad selektion hade skickat
        // capability-defaulten `clerk-auth` och tyst skrivit över ett
        // tidigare valt `supabase-auth`. Ett utelämnat id är ofarligt: F3
        // faller tillbaka på `mutedCapabilities` och därmed på samma default.
        mutedDossierIds = selectDossiersForRequest({
          requestedCapabilities: mutedCapabilities,
          pinnedDossierIds,
          excludedDossierIds,
          disableBriefFallback: true,
          promptText: dossierProviderPrompt,
          configuredEnvKeys: input.configuredEnvKeys,
        })
          .selected.filter((selected) => isExplicitDossierChoice(selected.reason))
          .map((selected) => selected.entry.id);
      }
      // 5-5 capabilities can-only-grow: restore the FollowUpContract floor so a
      // base-version capability (e.g. an init contact-form) can never be
      // silently filtered away just because this follow-up message doesn't
      // mention it. Floor, not ceiling — new caps still flow; init is a no-op.
      const capabilityFloor = enforceFollowUpCapabilityFloor({
        resolvedMode,
        resolvedCapabilities: mergedCaps,
        contractCapabilities: input.followUpContract?.capabilities ?? [],
        // F2-mute: keep F3-only integrations parked (don't restore them into
        // the F2 dossier selection); they return when the project is in F3.
        stage: buildSpec.stage,
        removedCapabilities: [...activeRemovals, ...speculativeDossiers],
      });
      if (capabilityFloor.floorApplied) {
        emitFollowUpFreezeDrift("capabilities", {
          chatId: input.chatId ?? null,
          floorApplied: true,
          restoredCapabilities: capabilityFloor.restoredCapabilities,
        });
      }
      dossierRequestedCapabilities = capabilityFloor.capabilities;

      // F3 capability scope (Task 2 — capability-inflation fix). In the
      // integrations stage the F2 mute is lifted, so `filterDossierCapabilities
      // ForPrompt` + the can-only-grow floor restore EVERY capability the Deep
      // Brief ever nominated speculatively (analytics, auth, payments, …) —
      // turning a one-capability ask into an 8-dossier / ~40-env-key wall (prod
      // 2026-07-09). An F3 build should only wire integrations that are actually
      // wanted NOW: (a) capabilities the CURRENT message infers, (b) providers
      // the user explicitly APPROVED, and (c) integrations with real FILE
      // EVIDENCE in the parent/base version (already built — safe to keep). The
      // allowed set is alias-normalized and deduped via the same compatibility
      // helper as selection; no implicit companion capabilities are added.
      // brief/floor capabilities with no evidence, ask, or approval are
      // dropped. F2/design rounds are untouched (can-only-grow stays). See
      // docs/architecture/llm-pipeline.md.
      if (input.lifecycleStage === "integrations") {
        const inactiveCapabilities = new Set([...activeRemovals, ...speculativeDossiers]);
        const isRemovedCapability = (capability: string) =>
          inactiveCapabilities.has(normalizeCapabilityId(capability));
        const explicitCapabilities = [
          ...inferredCapabilityIds,
          ...(!semantic || isF3ApprovalRound ? callerProvidedCapabilityIds : []),
          ...(semantic?.requestedIds ?? []),
          ...requestedFollowUp3D,
          ...attachmentCapabilityIds,
          ...explicitInstructionCapabilities,
          // Durable approvals (review round 2, fix 5): capabilities the user
          // explicitly approved in an EARLIER F3 round, persisted on the
          // snapshot. Without these, approve → build-incomplete (no file
          // evidence yet) → the next round's scope drops the capability again.
          ...f3ApprovedCapabilities,
        ].filter((capability) => {
          const id = normalizeCapabilityId(capability);
          return !isRemovedCapability(id) &&
            (!instructionOnlyCapabilities.has(id) || explicitInstructionCapabilities.has(id));
        });
        const activeFileEvidenceCapabilities = fileEvidenceCapabilities.filter(
          (capability) => !isRemovedCapability(capability),
        );
        const f3Scope = scopeF3DossierCapabilities({
          capabilities: dossierRequestedCapabilities,
          explicitCapabilities,
          fileEvidenceCapabilities: activeFileEvidenceCapabilities,
        });
        if (f3Scope.dropped.length > 0) {
          console.info("[orchestrate] f3_capability_scope_dropped", {
            chatId: input.chatId ?? null,
            dropped: f3Scope.dropped,
            kept: f3Scope.capabilities,
            explicitCapabilities,
            fileEvidenceCapabilities: activeFileEvidenceCapabilities,
          });
        }
        // The scoped set is authoritative even when nothing was dropped:
        // durable approvals and version-presence can add an integration that
        // F2 intentionally omitted from the follow-up candidate floor.
        dossierRequestedCapabilities = f3Scope.capabilities;
      }
      // Same prompt surface as the F2 filter above, PLUS the approved-provider
      // hints from an F3 approval round: the raw approval text ("Godkänn")
      // has no provider keyword, so without the hints an approved supabase
      // auth build would silently receive the clerk-auth default under
      // `auth` (Codex P1 on PR #445 — same sibling-pin pattern).
      const providerHintText = (input.dossierProviderHints ?? [])
        .filter((hint): hint is string => typeof hint === "string" && hint.trim().length > 0)
        .join(" ");
      const dossierSelectionPromptText = [
        dossierProviderPrompt,
        providerHintText,
      ]
        .filter((part) => typeof part === "string" && part.trim().length > 0)
        .join("\n");
      dossierSelection = selectDossiersForRequest({
        brief,
        // `dossierRequestedCapabilities` is the canonical "exact ids passed into
        // selection" set: `capabilityFloor.capabilities`, then scoped down in F3
        // to (current-message ∪ approved ∪ file-evidence) so the build stops
        // restoring speculative brief/floor capabilities (Task 2). Identical to
        // the floor set on F2/design rounds.
        requestedCapabilities: dossierRequestedCapabilities,
        pinnedDossierIds,
        excludedDossierIds,
        // The brief has already been considered when building the resolved
        // list. Even an empty list is authoritative after filtering and scope.
        disableBriefFallback: true,
        // Lets sibling dossiers under one capability resolve on explicit
        // provider intent via manifest relevanceKeywords (e.g. "logga in med
        // supabase" → supabase-auth instead of the clerk-auth default).
        promptText: dossierSelectionPromptText,
        // Project-scoped `configured` signal (fix-isconfigured): use the
        // project's stored env keys, not the platform process.env.
        configuredEnvKeys: input.configuredEnvKeys,
      });
      const integrationPlan = buildDossierIntegrationPlan({
        contracts: preGenerationContracts.contracts,
        dossierSelection,
        projectFiles: input.previousFiles ?? [],
        projectProviderEvidence,
      });
      contractsChangedAfterBuildSpec =
        integrationPlan.contracts.integrations.length !==
        preGenerationContracts.contracts.integrations.length;
      preGenerationContracts.contracts = integrationPlan.contracts;
      dossierSelection = integrationPlan.dossierSelection;
      dossierIntegrationDecisions = integrationPlan.decisions;
      instructionDossierIds = dossierSelection.selected
        .filter(({ entry }) =>
          dossierIsInstructionOnly(entry) &&
          explicitInstructionCapabilities.has(normalizeCapabilityId(entry.capability)),
        )
        .map(({ entry }) => entry.id);
      if (dossierSelection.selected.length > 0) {
        console.info("[orchestrate] dossiers_selected", {
          count: dossierSelection.selected.length,
          poolSize: dossierSelection.poolSize,
          byCapability: dossierSelection.byCapability,
          inferredCapabilityBridge: inferredCapabilityIds,
          callerProvidedCapabilities: callerProvidedCapabilityIds,
          filteredCapabilities: mergedCapsRaw.filter((cap) => !mergedCaps.includes(cap)),
          requestedCapabilityTiers: input.requestedCapabilityTiers ?? null,
        });
      }
    } catch (err) {
      console.warn(
        "[orchestrate] dossier selection failed — continuing without dossiers:",
        err instanceof Error ? err.message : err,
      );
      dossierSelection = null;
    }
  }

  if (contractsChangedAfterBuildSpec) buildSpec = deriveCurrentBuildSpec();
  const orchestrationContract = buildOrchestrationContract({
    resolvedScaffold,
    routePlan,
    buildSpec,
  });
  let scaffoldContext: string | undefined;
  let resolvedSerializeMode: "inspirational" | "structural" | null = null;
  if (resolvedScaffold) {
    resolvedSerializeMode = resolveScaffoldSerializeMode({
      generationMode: resolvedMode,
      contextPolicy: buildSpec.contextPolicy,
      buildIntent: buildSpec.buildIntent,
      scaffoldMode: effectiveScaffoldMode,
      scaffoldId: resolvedScaffold.id,
      siteKind: resolvedScaffold.siteKind,
    });
    const scaffoldBudgetChars =
      buildSpec.tokenBudgets.scaffoldChars ??
      estimateCharsForTokens(buildSpec.tokenBudgets.scaffoldTokens ?? 6_250);
    const promptScaffoldBudgetChars =
      resolvedSerializeMode === "inspirational"
        ? Math.min(scaffoldBudgetChars, 10_000)
        : scaffoldBudgetChars;
    scaffoldContext = serializeScaffoldForPrompt(resolvedScaffold, resolvedSerializeMode, {
      generationMode: resolvedMode,
      maxChars: promptScaffoldBudgetChars,
      contextPolicy: buildSpec.contextPolicy,
      routePlan,
      capabilities,
    });
  }

  return {
    resolvedScaffold,
    scaffoldSelection,
    orchestrationContract,
    scaffoldContext,
    capabilityHints: capabilityHints || undefined,
    routePlan,
    preGenerationContracts,
    capabilities,
    // First build with suggested pages: the brief's left-out pages become short
    // home page sections, so the code generation does not build them as pages.
    effectiveBrief: brief && resolvedMode === "followUp" && designPlan
      ? { ...brief, primaryCallToAction: designPlan.primaryAction }
      : resolvedMode === "init" ? scopeBriefToPlannedPages(brief, routePlan) : brief,
    customerIntent,
    ...(interpretationDecision && { interpretationDecision }),
    ...(interpretationFallback && { interpretationFallback }),
    buildSpec,
    serializeMode: resolvedSerializeMode,
    uiRecipes: [],
    ...(canBrowseRecipes && { uiRecipeDiscovery: { hasImages, excludedCapabilities: [...recipeExclusions] } }),
    dossierRequestedCapabilities,
    instructionDossierIds,
    mutedCapabilities,
    mutedDossierIds,
    fileEvidenceCapabilities,
    removedCapabilities,
    readdedCapabilities,
    removedDossierIds,
    f3ApprovedCapabilities,
    f3ApprovedProviders,
    dossierSelection,
    dossierIntegrationDecisions,
    requestedCapabilityTiers: input.requestedCapabilityTiers,
    scaffoldVariantId: resolvedMode === "followUp" ? input.persistedVariantId ?? null : null,
    // On `interpretation` "change the existing X" is a grounded `modify`
    // claim with file evidence, not a word that names an existing capability.
    capabilityModifyHint: interpretationDecision
      ? interpretationDecision.modify.some((id) => !activeRemovals.includes(id))
        ? {
            capabilityIds: interpretationDecision.modify.filter((id) => !activeRemovals.includes(id)),
            references: input.capabilityModifyHint?.references ?? [],
          }
        : null
      : input.capabilityModifyHint
      ? {
          ...input.capabilityModifyHint,
          capabilityIds: input.capabilityModifyHint.capabilityIds.filter((id) =>
            !activeRemovals.includes(normalizeCapabilityId(id)) &&
            (!isThreeDCapability(normalizeCapabilityId(id)) || !followUp3D || followUp3D.editsExistingScene)),
        }
      : null,
  };
}
