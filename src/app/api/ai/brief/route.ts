import { NextResponse } from "next/server";
import { FREE_GENERATION_ACCOUNT_PROMISE } from "@/lib/credits/pricing";
import { requireNotBot } from "@/lib/bot-protection";
import { withRateLimit } from "@/lib/rate-limit";
import { getAppProjectByIdForRequest, getRequestUserId } from "@/lib/tenant";
import { debugLog, errorLog } from "@/lib/utils/debug";
import { isProviderOutputSchemaRejected } from "@/lib/providers/own-engine/provider-error-messages";
import { devLogAppend } from "@/lib/logging/dev-log";
import { flushPendingUsageWrites, getLlmUsageContext, runWithLlmUsageContext, setLlmUsageContext } from "@/lib/observability/llm-usage";
import { normalizeAssistModel } from "@/lib/builder/prompt-assist";
import { splitStudioPageCopy } from "@/lib/builder/studio-page-outline";
import {
  buildBriefTrace,
  briefRequestSchema,
  briefExpansionCacheExtras,
  briefStarterCacheExtras,
  generateSiteBriefObject,
  validateBriefModelForHttp,
} from "@/lib/builder/site-brief-generation";
import {
  briefBuildChoicesCacheExtras,
  type BriefBuildChoicesInput,
} from "@/lib/builder/brief-build-choices";
import { formatBriefBuildChoicesForPrompt } from "@/lib/builder/brief-build-choices-format";
import {
  buildVariantHintsForBrief,
  formatDesignVariantChoices,
  prepareInitDesignChoices,
} from "@/lib/gen/scaffold-variants/variant-hints";
import { matchScaffold, scaffoldForExplicitIntent } from "@/lib/gen/scaffolds/matcher";
import { getScaffoldById } from "@/lib/gen/scaffolds/registry";
import { shouldRequestBriefStarter } from "@/lib/gen/scaffolds/starter";
import {
  buildBriefCacheKey,
  readBriefCache,
  writeBriefCache,
} from "@/lib/api/ai/brief-cache";
import { omitBriefReasoningSummary } from "@/lib/builder/deep-brief-visibility";
import { FEATURES } from "@/lib/config";
import { incBriefCache } from "@/lib/observability/metrics";
import { hasRecordedBriefUsageClaim } from "@/lib/db/services/llm-usage";
import { briefBusinessFactsCacheExtras } from "@/lib/builder/brief-business-facts";
import { loadBusinessFactsForProject } from "@/lib/projects/business-facts-loader";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";
import { getCurrentUser } from "@/lib/auth/auth";
import { accountBuildBlockResponse, readBriefQualityGateBuildBlock } from "@/lib/credits/brief-build-block";
import { checkProjectCapForFirstChat } from "@/lib/projects/project-cap";
import {
  isPaidProjectTier,
  projectLimitResponseBody,
  type ProjectLimitDenial,
} from "@/lib/projects/project-limit";

export const runtime = "nodejs";
export const maxDuration = 750;

type CachedBriefPayload = {
  brief: Record<string, unknown>;
  briefQuality: "full" | "server-auto";
  provider: "openai" | "anthropic";
  /** Absent on `brief:v1:` entries written before reasoning was persisted. */
  reasoningSummary?: string | null;
};

function briefResponseBody(
  brief: Record<string, unknown>,
  reasoningSummary: string | null | undefined,
): Record<string, unknown> {
  const clean = omitBriefReasoningSummary(brief) ?? brief;
  if (typeof reasoningSummary === "string" && reasoningSummary.trim()) {
    return { ...clean, reasoningSummary: reasoningSummary.trim() };
  }
  return clean;
}

function buildBriefHeaders(
  payload: CachedBriefPayload,
  cacheState: "hit" | "miss" | "skip",
  trace: ReturnType<typeof buildBriefTrace>,
): Record<string, string> {
  const usageClaimKey = cacheState !== "hit" ? getLlmUsageContext().claimKey : null;
  return {
    "Cache-Control": "no-store",
    "X-Provider": payload.provider === "anthropic" ? "anthropic" : "openai",
    "X-Key-Source":
      payload.provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY",
    "X-Brief-Quality": payload.briefQuality,
    "X-Brief-Cache": cacheState,
    "X-Brief-Trace-Id": trace.traceId,
    "X-Brief-Prompt-Hash": trace.promptHash,
    "X-Brief-Source": trace.source,
    // A cache hit incurs no new call and must not reuse another request's receipt.
    ...(usageClaimKey
      ? { "X-Brief-Usage-Claim-Key": usageClaimKey }
      : {}),
  };
}

/** The order's project when the caller owns it; `null` when none; `"failed"` when the lookup threw. */
type OwnedProjectLookup = { id: string } | null | "failed";

async function findOwnedProject(req: Request, projectId: string | undefined): Promise<OwnedProjectLookup> {
  if (!projectId) return null;
  try {
    const project = await getAppProjectByIdForRequest(req, projectId);
    return project ? { id: project.id } : null;
  } catch (error) {
    console.warn("[API/ai/brief] Could not look up the order's project", error);
    return "failed";
  }
}

/**
 * H15: Företagsuppgifter for the order's project, read only after the caller
 * is shown to own it. A missing, unknown or foreign id gives no facts, and a
 * failed lookup never stops the brief.
 */
async function loadOwnedBusinessFacts(project: OwnedProjectLookup): Promise<BusinessFactsPersisted | null> {
  if (!project || project === "failed") return null;
  try {
    return await loadBusinessFactsForProject(project.id);
  } catch (error) {
    console.warn("[API/ai/brief] Could not read business facts for the project", error);
    return null;
  }
}

type BriefUser = Awaited<ReturnType<typeof getCurrentUser>>;

/** The signed-in account for the brief's checks; a failed read lets the brief run. */
async function readBriefUser(req: Request): Promise<BriefUser> {
  try {
    return await getCurrentUser(req);
  } catch (error) {
    console.warn("[API/ai/brief] Could not read the account for the brief's checks", error);
    return null;
  }
}

/**
 * SM-156: the client's Deep Brief is the first step of a chat's first build.
 * When the project cap would refuse that build, refuse here, before any paid
 * model call. Same rule as the build start (`checkProjectCapForFirstChat`): a
 * project that already has a chat always passes, an empty placeholder is
 * tested against the cap, and no owned project counts as a new one. A failed
 * lookup lets the brief run; the build start checks again under lock.
 */
async function briefProjectCapDenial(
  user: BriefUser,
  project: OwnedProjectLookup,
): Promise<ProjectLimitDenial | null> {
  if (project === "failed") return null;
  try {
    if (!user) return null;
    const check = await checkProjectCapForFirstChat(project?.id ?? null, {
      userId: user.id,
      sessionId: null,
      isPaidUser: isPaidProjectTier(user),
    });
    return check.allowed ? null : check;
  } catch (error) {
    console.warn("[API/ai/brief] Could not check the project cap", error);
    return null;
  }
}

/**
 * F07 step 2 (D04, point B): the Deep Brief is a build's first model call, so
 * the account's build block (the quality gate's, or since F07 step 5 the cap
 * on orders without a version) refuses it here like the build start does
 * (`prepareGenerationCredits`), with the same 403
 * (`readBriefQualityGateBuildBlock` has the exceptions). A failed account
 * read or project lookup lets the brief run, like the project cap above.
 */
async function briefQualityGateBuildBlock(user: BriefUser, project: OwnedProjectLookup) {
  if (!user || project === "failed") return null;
  return readBriefQualityGateBuildBlock({ user, projectId: project?.id ?? null });
}

export async function POST(req: Request) {
  return withRateLimit(req, "ai:brief", async () =>
    runWithLlmUsageContext({}, async () => {
    try {
      const botError = requireNotBot(req);
      if (botError) return botError;

      // Same auth gate as other paid LLM routes: this endpoint runs full LLM
      // generation against paid provider keys, so anonymous and guest
      // sessions must not be able to consume it. Discovered in Wave 5
      // security audit (2026-04-24).
      const userId = await getRequestUserId(req);
      if (!userId || userId.startsWith("guest:")) {
        return NextResponse.json(
          {
            success: false,
            error:
              `Skapa ett konto eller logga in för att generera. ${FREE_GENERATION_ACCOUNT_PROMISE}`,
            code: "auth_required",
            requiresAuth: true,
          },
          { status: 401 },
        );
      }
      // Klient-triggad Deep Brief är en egen request: utan eget scope skulle
      // brief-anropets tokenrad sakna ägare.
      setLlmUsageContext({ userId });

      const body = await req.json().catch(() => null);
      const parsed = briefRequestSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Validation failed", details: parsed.error.issues },
          { status: 400 },
        );
      }

      const project = await findOwnedProject(req, parsed.data.projectId);
      const briefUser = await readBriefUser(req);
      const projectCapDenial = await briefProjectCapDenial(briefUser, project);
      if (projectCapDenial) {
        return NextResponse.json(projectLimitResponseBody(projectCapDenial), { status: 403 });
      }
      const buildBlock = await briefQualityGateBuildBlock(briefUser, project);
      if (buildBlock) return accountBuildBlockResponse(buildBlock);

      const {
        prompt: submittedPrompt,
        provider,
        model,
        temperature,
        imageGenerations,
        maxTokens,
        source,
        buildIntent,
        scaffoldId,
        heroChoice, variantId, dossierIds, excludedDossierIds, primaryDossierId,
        pageCountHint,
        styleChoiceHint,
        styleKeywordsHint,
        toneKeywordsHint,
        colorModeHint,
        complexityHint,
        designThemePreset,
        themeColors,
        attachedDocument,
      } = parsed.data;
      const prompt = splitStudioPageCopy(submittedPrompt)?.customerPrompt ?? submittedPrompt;
      // H09: same rule as the server auto-brief. The attached document holds
      // the content a short order leaves open, so the brief must not fill it in.
      const expansionInput = attachedDocument ? { allowExpansion: false } : {};
      const normalizedModel = normalizeAssistModel(model);
      const briefSource = source?.trim() || "unspecified_client";
      const buildChoices: BriefBuildChoicesInput = {
        buildIntent,
        scaffoldId,
        heroChoice, variantId, dossierIds, excludedDossierIds, primaryDossierId,
        pageCountHint,
        styleChoiceHint,
        styleKeywordsHint,
        toneKeywordsHint,
        colorModeHint,
        complexityHint,
        designThemePreset,
        themeColors,
      };
      const scaffoldMatch = scaffoldId ? getScaffoldById(scaffoldId) : matchScaffold(prompt, buildIntent);
      const scaffold = buildIntent ? scaffoldForExplicitIntent(scaffoldMatch, buildIntent) : scaffoldMatch;
      // PR-7: the brief chooses the starter only when Auto chooses it (no scaffold click).
      const requestStarter = shouldRequestBriefStarter({ scaffoldId, buildIntent });
      const { pinned, candidates } = prepareInitDesignChoices(scaffold, prompt, buildChoices, { starterRequested: requestStarter });
      const businessFacts = await loadOwnedBusinessFacts(project);
      const designVariantOptions = pinned ? [pinned.id] : candidates.map(({ id }) => id);
      const buildChoicesExtras = {
        ...briefBuildChoicesCacheExtras(buildChoices),
        ...briefExpansionCacheExtras({ prompt, ...expansionInput }),
        ...briefStarterCacheExtras(requestStarter),
        ...(attachedDocument && { attachedDocument: "true" }),
        ...(designVariantOptions.length > 0 && { designVariantOptions: JSON.stringify(designVariantOptions) }),
        // The cache is keyed by prompt, not by account: facts must be part of
        // the key so one project's brief is never replayed for another.
        ...briefBusinessFactsCacheExtras(businessFacts),
      };
      const buildChoicesText = formatBriefBuildChoicesForPrompt(buildChoices, buildVariantHintsForBrief(scaffold, pinned, prompt));
      const buildChoicesHints = [
        buildChoicesText,
        formatDesignVariantChoices(candidates),
      ].filter(Boolean).join("\n\n") || undefined;
      const trace = buildBriefTrace({
        source: briefSource,
        prompt,
        modelId: normalizedModel,
        imageGenerations,
        temperature,
        maxTokens,
        extraHashFields: buildChoicesExtras,
      });

      const validationError = validateBriefModelForHttp(normalizedModel, provider);
      if (validationError) {
        return NextResponse.json(validationError.body, { status: validationError.status });
      }

      debugLog("brief", `start ${normalizedModel} (${prompt.length} chars, images=${imageGenerations})`);

      const cacheKey = buildBriefCacheKey({
        chatId: null,
        prompt,
        modelId: normalizedModel,
        extraInputsForHash: {
          imageGenerations,
          temperature: typeof temperature === "number" ? temperature : null,
          maxTokens: typeof maxTokens === "number" ? maxTokens : null,
          ...buildChoicesExtras,
        },
      });

      if (FEATURES.useRedisCache) {
        const cached = await readBriefCache(cacheKey);
        if (cached && cached.json && typeof cached.json === "object") {
          const payload = cached.json as CachedBriefPayload;
          if (
            payload.brief &&
            typeof payload.brief === "object" &&
            (payload.briefQuality === "full" || payload.briefQuality === "server-auto") &&
            (payload.provider === "openai" || payload.provider === "anthropic")
          ) {
            incBriefCache("hit");
            devLogAppend("latest", {
              type: "brief-cache.hit",
              chatId: cacheKey.chatId,
              modelId: cacheKey.modelId,
              source: trace.source,
              traceId: trace.traceId,
              promptHash: trace.promptHash,
            });
            return NextResponse.json(
              briefResponseBody(payload.brief, payload.reasoningSummary),
              {
                headers: buildBriefHeaders(payload, "hit", trace),
              },
            );
          }
        }
      } else {
        incBriefCache("skip");
      }

      try {
        const result = await generateSiteBriefObject({
          prompt,
          normalizedModel,
          imageGenerations,
          temperature,
          maxTokens,
          businessFacts,
          source: briefSource,
          variantHints: buildChoicesHints,
          extraHashFields: buildChoicesExtras,
          ...expansionInput,
          ...(requestStarter && { requestStarter: true, starterVariantHints: buildChoicesText }),
        });
        if (!result) {
          return NextResponse.json(
            {
              error: "AI kunde inte generera brief. Försök igen eller förenkla prompten.",
              details: "Model output could not be parsed against the brief schema.",
              suggestion: "Prova att korta ner eller förtydliga din beskrivning.",
            },
            { status: 422 },
          );
        }
        const { brief, provider: briefProvider, reasoningSummary } = result;
        // `/api/ai/brief` is always triggered explicitly by the client (via
        // useInitBrief), so the output quality is always "full". The
        // alternative "server-auto" value is reserved for implicit briefs
        // generated server-side inside create-chat when the client did not
        // ship a brief. We do not read usedSimplified here — the cache
        // consumer treats both schema variants as a "full" brief.
        const briefQuality: "full" | "server-auto" = "full";
        const payload: CachedBriefPayload = {
          brief: omitBriefReasoningSummary(brief) ?? brief,
          briefQuality,
          provider: briefProvider,
          ...(reasoningSummary ? { reasoningSummary } : {}),
        };

        const cacheState = FEATURES.useRedisCache ? "miss" : "skip";
        // The next request can start immediately; its exact receipt must already
        // exist before it can be attached to the version's billing marker.
        await flushPendingUsageWrites();
        let usageRecorded = false;
        try {
          const claimKey = getLlmUsageContext().claimKey;
          usageRecorded = Boolean(claimKey && await hasRecordedBriefUsageClaim(userId, claimKey));
        } catch { /* Return a visible failure, never a fabricated receipt. */ }
        if (!usageRecorded) {
          return NextResponse.json({
            error: "Briefens kostnadskvitto kunde inte sparas. Sajtbygget har inte startats.",
            code: "brief_usage_unavailable",
          }, { status: 503 });
        }
        if (FEATURES.useRedisCache) {
          incBriefCache("miss");
          devLogAppend("latest", {
            type: "brief-cache.miss",
            chatId: cacheKey.chatId,
            modelId: cacheKey.modelId,
            source: result.trace.source,
            traceId: result.trace.traceId,
            promptHash: result.trace.promptHash,
          });
          // A failed receipt confirmation must not become a successful cache hit.
          await writeBriefCache(cacheKey, payload);
        }
        return NextResponse.json(briefResponseBody(brief, reasoningSummary), {
          headers: buildBriefHeaders(payload, cacheState, result.trace),
        });
      } catch (briefErr) {
        errorLog("AI", "AI brief generation failed", briefErr);
        if (isProviderOutputSchemaRejected(briefErr)) {
          return NextResponse.json({
            code: "brief_schema_unavailable",
            error: "Sajtmaskins briefsteg är tillfälligt otillgängligt.",
          }, { status: 500 });
        }
        return NextResponse.json(
          {
            error: "AI kunde inte generera brief. Försök igen eller förenkla prompten.",
            details: "Modellen kunde inte skapa en giltig brief.",
            suggestion: "Prova att korta ner eller förtydliga din beskrivning.",
          },
          { status: 422 },
        );
      }
    } catch (err) {
      errorLog("AI", "AI brief error", err);
      devLogAppend("latest", {
        type: "assist.brief.error",
        message: err instanceof Error ? err.message : "Unknown error",
      });
      return NextResponse.json(
        { error: "Kunde inte generera brief" },
        { status: 500 },
      );
    }
    }),
  );
}
