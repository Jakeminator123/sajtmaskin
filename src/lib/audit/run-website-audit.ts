import { aliasRetiredModelId } from "@/lib/models/catalog";
import { generateText } from "ai";
import { createDirectModel } from "@/lib/builder/direct-model";
import {
  workloadOpenAIProviderOptions,
  workloadResponsesReasoning,
} from "@/lib/ai-models/workload-reasoning";
import OpenAI from "openai";
import { newOpenAIClient } from "@/lib/openai/client";
import { scrapeWebsite } from "@/lib/webscraper";
import {
  buildAuditPrompt,
  buildPublicAnalysPrompt,
  extractFirstJsonObject,
  parseJsonWithRepair,
} from "@/lib/audit-prompts";
import { FEATURES, SECRETS } from "@/lib/config";
import type { AuditMode, AuditResult, WebsiteContent } from "@/types/audit";
import { toResponsesModelId } from "@/app/api/audit/modules/schema";
import {
  omitAdvancedOnlyFields,
  resolveAuditRun,
  type AuditPromptKind,
} from "@/lib/audit/audit-tier";
import {
  USD_TO_SEK,
  createFallbackResult,
  validateAuditResult,
  estimateWordCountFromSiteContent,
  getPricingForModel,
  messageLooksLikeHttp5xx,
} from "@/app/api/audit/modules/analysis";

export type RunWebsiteAuditSuccess = {
  ok: true;
  result: AuditResult;
  usedFallback: boolean;
  usedModel: string;
};

export type RunWebsiteAuditFailure = {
  ok: false;
  status: number;
  error: string;
};

const SCORE_KEYS = [
  "seo",
  "technical_seo",
  "ux",
  "content",
  "performance",
  "accessibility",
  "security",
  "mobile",
] as const;

const RESPONSES_TOTAL_BUDGET_MS = 270_000;
const RESPONSES_MAX_ATTEMPTS = 2;
const PERMANENT_QUOTA_CODES = new Set(["insufficient_quota", "billing_hard_limit_reached"]);
const TRANSIENT_NETWORK_CODES = new Set([
  "ECONNABORTED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

type ResponsesErrorShape = {
  status?: number;
  code?: string;
  name?: string;
  message?: string;
  headers?: Headers | Record<string, string | undefined>;
  error?: { code?: string };
  cause?: { code?: string; name?: string; message?: string };
};

type ResponsesLifecycle = "completed" | "transient" | "permanent" | "uncertain";
type ResponsesAttemptOutcome =
  | "completed"
  | "empty_output"
  | "timeout"
  | "transient_error"
  | "permanent_error"
  | "transient_status"
  | "rejected_status";

/** Content-free terminal evidence, shared with the opt-in canonical eval lane. */
export interface AuditResponsesAttemptReceipt {
  attemptIndex: number;
  candidateCount: number;
  workloadId: string;
  model: string;
  reasoningEffort: string | null;
  attemptBudgetMs: number;
  remainingTotalBudgetMs: number;
  elapsedMs: number;
  totalElapsedMs: number;
  scrapeElapsedMs: number;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  outputTextChars: number | null;
  webSearchCalls: number | null;
  outcome: ResponsesAttemptOutcome;
  signalReason: string | null;
  errorClass: string | null;
  errorCode: string | null;
  httpStatus: number | null;
  responseStatus: string | null;
  responseLifecycle: ResponsesLifecycle | null;
  incompleteReason: string | null;
}

/** Internal measurement seam. Route callers keep the default production path. */
export interface WebsiteAuditRunOptions {
  frozenWebsiteContent?: WebsiteContent;
  responsesTextVerbosity?: "low";
  onResponsesAttempt?: (receipt: AuditResponsesAttemptReceipt) => void;
  logger?: Pick<Console, "info" | "warn" | "error">;
}

function abortSignalReasonName(signal: AbortSignal | undefined): string | null {
  if (!signal?.aborted) return null;
  const reason = signal.reason as { name?: unknown } | null | undefined;
  return typeof reason?.name === "string" ? reason.name : "AbortSignal";
}

function responsesErrorClass(error: unknown): string {
  if (!error || typeof error !== "object") return typeof error;
  const constructorName = (error as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof constructorName === "string" && constructorName ? constructorName : "Error";
}

function classifyResponsesLifecycle(response: OpenAI.Responses.Response): ResponsesLifecycle {
  if (response.status === "completed") {
    return response.error === null && response.incomplete_details === null
      ? "completed"
      : "uncertain";
  }

  if (response.status === "failed") {
    const code = response.error?.code;
    return code === "server_error" || code === "rate_limit_exceeded"
      ? "transient"
      : "permanent";
  }

  if (response.status === "incomplete") {
    return response.incomplete_details?.reason === "max_output_tokens"
      ? "transient"
      : "permanent";
  }

  return "uncertain";
}

function responsesErrorCode(error: unknown): string {
  const candidate = error as ResponsesErrorShape;
  return candidate.code || candidate.error?.code || candidate.cause?.code || "";
}

function isOwnedResponsesTimeout(signal: AbortSignal | undefined): boolean {
  if (!signal?.aborted) return false;
  const reason = signal.reason as { name?: unknown } | null | undefined;
  return reason?.name === "TimeoutError";
}

function isTransientResponsesError(error: unknown, attemptSignal?: AbortSignal): boolean {
  const candidate = error as ResponsesErrorShape;
  const code = responsesErrorCode(error);
  if (code === "model_not_found") return true;
  if (PERMANENT_QUOTA_CODES.has(code)) return false;

  const status = candidate.status;
  if (status === 408 || status === 429 || (typeof status === "number" && status >= 500)) {
    return true;
  }
  if (typeof status === "number" && status >= 400 && status < 500) return false;

  const name = candidate.name || candidate.cause?.name || "";
  const message = `${candidate.message || ""} ${candidate.cause?.message || ""}`;
  if (error instanceof OpenAI.APIUserAbortError || name === "AbortError") {
    return isOwnedResponsesTimeout(attemptSignal);
  }
  if (error instanceof OpenAI.APIConnectionError) return true;
  return (
    name === "APIConnectionError" ||
    name === "APIConnectionTimeoutError" ||
    TRANSIENT_NETWORK_CODES.has(code) ||
    /timed?\s*out|timeout|connection reset|socket hang up|fetch failed/i.test(message)
  );
}

function retryAfterMs(error: unknown, nowMs: number): number | null {
  const headers = (error as ResponsesErrorShape).headers;
  let value: string | null | undefined;
  if (headers instanceof Headers) {
    value = headers.get("retry-after");
  } else if (headers) {
    const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === "retry-after");
    value = entry?.[1];
  }
  if (!value) return null;

  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1_000);
  const retryAt = Date.parse(value);
  if (!Number.isFinite(retryAt)) return null;
  return Math.max(0, retryAt - nowMs);
}

async function waitForRetry(delayMs: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
}

function scrapeErrorStatus(errorMessage: string): number {
  if (errorMessage.includes("403") || errorMessage.includes("Forbidden")) return 403;
  if (errorMessage.includes("401") || errorMessage.includes("Unauthorized")) return 401;
  if (errorMessage.includes("404") || errorMessage.includes("Not Found")) return 404;
  if (errorMessage.includes("Timeout")) return 408;
  if (errorMessage.includes("Serverfel") || messageLooksLikeHttp5xx(errorMessage)) return 502;
  return 400;
}

function scrapeErrorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Kunde inte hämta hemsidan. Kontrollera URL:en och försök igen.";
}

/**
 * Shared scrape → LLM → AuditResult pipeline.
 * Product audit (`/api/audit`) and public `/analys` share this; credits and
 * guest quotas stay in the route handlers.
 */
export async function runWebsiteAudit(input: {
  normalizedUrl: string;
  auditMode: AuditMode;
  promptKind: AuditPromptKind;
  requestId: string;
  requestStartTime: number;
}, options: WebsiteAuditRunOptions = {}): Promise<RunWebsiteAuditSuccess | RunWebsiteAuditFailure> {
  const logger = options.logger ?? console;
  const { normalizedUrl, promptKind, requestId, requestStartTime } = input;
  const run = resolveAuditRun({ promptKind, auditMode: input.auditMode });
  const resolvedAuditMode = run.mode;
  // Two configured aliases can route to the same paid provider model.
  const modelCandidates = [...new Map(run.modelCandidates.map((id) => [
    toResponsesModelId(id), aliasRetiredModelId(id),
  ])).values()];
  const primaryModel = aliasRetiredModelId(run.primaryModel);
  const allowWebSearch = run.allowWebSearch;
  if (options.responsesTextVerbosity && (promptKind !== "product" || resolvedAuditMode !== "advanced")) {
    throw new Error("Audit verbosity experiments require product/advanced mode.");
  }
  if (options.responsesTextVerbosity && !FEATURES.useResponsesApi) {
    throw new Error("Audit verbosity experiments require the Responses API.");
  }

  logger.info(`[${requestId}] Scraping website...`);
  const scrapeStartedAt = Date.now();
  let scrapeElapsedMs: number;
  let websiteContent: WebsiteContent;
  try {
    websiteContent = options.frozenWebsiteContent ?? await scrapeWebsite(normalizedUrl, {
      maxPages: run.maxPages,
      ...(options.logger ? { logger } : {}),
    });
    scrapeElapsedMs = options.frozenWebsiteContent ? 0 : Math.max(0, Date.now() - scrapeStartedAt);
    logger.info(`[${requestId}] Scraping completed:`, {
      title: websiteContent.title?.substring(0, 50),
      wordCount: websiteContent.wordCount,
      headingsCount: websiteContent.headings.length,
      pagesSampled: websiteContent.sampledUrls?.length || 1,
    });
  } catch (error) {
    logger.error(`[${requestId}] Scraping failed:`, error);
    const errorMessage = scrapeErrorMessage(error);
    return { ok: false, status: scrapeErrorStatus(errorMessage), error: errorMessage };
  }

  const isJsRendered = websiteContent.wordCount < 50;
  const prompt =
    promptKind === "public"
      ? buildPublicAnalysPrompt(websiteContent, normalizedUrl)
      : buildAuditPrompt(websiteContent, normalizedUrl, {
          auditMode: resolvedAuditMode,
          schemaKind: run.schemaKind,
          maxPages: run.maxPages,
          improvementTarget: run.improvementTarget,
        });
  const promptMessages = prompt.map((message) => ({
    role: message.role,
    content: message.content.map((part) => part.text).join("\n"),
  }));

  let auditResult: Partial<AuditResult> = {};
  let usedFallback = false;
  let webSearchCallCount = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let usedModel: string = modelCandidates[0] ?? primaryModel;
  let responsesCostUSD: number | null = null;

  if (FEATURES.useResponsesApi) {
    responsesCostUSD = 0;
    const openai = newOpenAIClient({ apiKey: SECRETS.openaiApiKey, maxRetries: 0 });

    const tools: OpenAI.Responses.Tool[] = allowWebSearch
      ? [{ type: "web_search_preview" as const, search_context_size: "low" as const }]
      : [];

    const promptContent = promptMessages
      .map((m) => `${m.role === "system" ? "[System]\n" : ""}${m.content}`)
      .join("\n\n");

    const responsesDeadline = requestStartTime + RESPONSES_TOTAL_BUDGET_MS;
    const candidates = modelCandidates.slice(0, RESPONSES_MAX_ATTEMPTS);
    let selectedResponse: OpenAI.Responses.Response | null = null;
    let lastTransientError: unknown = null;

    for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex += 1) {
      const candidateModel = candidates[candidateIndex];
      const remainingMs = responsesDeadline - Date.now();
      if (remainingMs <= 0) break;

      // A valid long-running response may need the whole route budget.
      // Fallbacks only use time left after an earlier attempt returns or fails;
      // every candidate remains bound to the same original request deadline.
      const attemptBudgetMs = remainingMs;
      const responsesModel = toResponsesModelId(candidateModel);
      const reasoningOptions = workloadResponsesReasoning(run.workloadId, responsesModel);
      const attemptStartedAt = Date.now();
      const attemptReceipt = (
        outcome: ResponsesAttemptOutcome,
        details?: {
          error?: unknown;
          responseStatus?: string | null;
          incompleteReason?: string | null;
          response?: OpenAI.Responses.Response;
        },
      ) => {
        const error = details?.error;
        const errorShape = error as ResponsesErrorShape | undefined;
        const response = details?.response;
        const usage = response?.usage;
        // Content-free terminal receipt: never attach URL, prompt, response
        // text, headers, customer data, secrets or the raw error object.
        const receipt: AuditResponsesAttemptReceipt = {
          attemptIndex: candidateIndex + 1,
          candidateCount: candidates.length,
          workloadId: run.workloadId,
          model: responsesModel,
          reasoningEffort: reasoningOptions.reasoning?.effort ?? null,
          attemptBudgetMs,
          remainingTotalBudgetMs: Math.max(0, responsesDeadline - attemptStartedAt),
          elapsedMs: Math.max(0, Date.now() - attemptStartedAt),
          totalElapsedMs: Math.max(0, Date.now() - requestStartTime),
          scrapeElapsedMs,
          inputTokens: usage?.input_tokens ?? null,
          cachedInputTokens: usage?.input_tokens_details?.cached_tokens ?? null,
          outputTokens: usage?.output_tokens ?? null,
          reasoningTokens: usage?.output_tokens_details?.reasoning_tokens ?? null,
          outputTextChars: response?.output_text?.length ?? null,
          webSearchCalls: response
            ? response.output.filter((item) => item.type === "web_search_call").length
            : null,
          outcome,
          signalReason: abortSignalReasonName(attemptSignal),
          errorClass: error === undefined ? null : responsesErrorClass(error),
          errorCode: error === undefined ? response?.error?.code ?? null : responsesErrorCode(error) || null,
          httpStatus:
            typeof errorShape?.status === "number" ? errorShape.status : null,
          responseStatus: details?.responseStatus ?? null,
          responseLifecycle: response ? classifyResponsesLifecycle(response) : null,
          incompleteReason: details?.incompleteReason ?? null,
        };
        logger.info(`[${requestId}] Audit Responses attempt receipt`, receipt);
        options.onResponsesAttempt?.(receipt);
      };
      logger.info(
        `[${requestId}] Calling Responses API (${responsesModel}, web_search=${allowWebSearch}, prompt=${promptKind}, mode=${resolvedAuditMode}, pages=${run.maxPages})`,
      );

      const attemptSignal = AbortSignal.timeout(attemptBudgetMs);
      let response: OpenAI.Responses.Response;
      try {
        response = await openai.responses.create(
          {
            model: responsesModel,
            ...reasoningOptions,
            input: [{ role: "user", content: promptContent }],
            tools: tools.length > 0 ? tools : undefined,
            text: {
              ...(options.responsesTextVerbosity ? { verbosity: options.responsesTextVerbosity } : {}),
              format: {
                type: "json_schema",
                name: "website_audit",
                schema: run.schema,
                strict: true,
              },
            },
            store: false,
          },
          {
            maxRetries: 0,
            timeout: attemptBudgetMs,
            signal: attemptSignal,
          },
        );
      } catch (error) {
        const transient = isTransientResponsesError(error, attemptSignal);
        attemptReceipt(
          isOwnedResponsesTimeout(attemptSignal)
            ? "timeout"
            : transient
              ? "transient_error"
              : "permanent_error",
          { error },
        );
        if (!transient) throw error;
        lastTransientError = error;
        logger.warn(
          `[${requestId}] Transient Responses failure for ${candidateModel}; see attempt receipt`,
        );

        if (candidateIndex + 1 >= candidates.length) break;
        const delayMs = retryAfterMs(error, Date.now());
        if (delayMs !== null) {
          const remainingAfterFailure = responsesDeadline - Date.now();
          if (delayMs >= remainingAfterFailure) break;
          await waitForRetry(delayMs);
        }
        continue;
      }

      const responseInputTokens = response.usage?.input_tokens ?? 0;
      const responseOutputTokens = response.usage?.output_tokens ?? 0;
      inputTokens += responseInputTokens;
      outputTokens += responseOutputTokens;
      webSearchCallCount += response.output.filter(
        (item) => item.type === "web_search_call",
      ).length;
      const candidatePricing = getPricingForModel(candidateModel);
      responsesCostUSD +=
        (responseInputTokens * candidatePricing.input +
          responseOutputTokens * candidatePricing.output) /
        1_000_000;

      const lifecycle = classifyResponsesLifecycle(response);
      if (lifecycle !== "completed") {
        const lifecycleEvidence = {
          status: response.status,
          errorCode: response.error?.code,
          incompleteReason: response.incomplete_details?.reason,
        };
        attemptReceipt(
          lifecycle === "transient" ? "transient_status" : "rejected_status",
          {
            responseStatus: response.status,
            incompleteReason: response.incomplete_details?.reason ?? null,
            response,
          },
        );

        if (lifecycle === "transient") {
          lastTransientError = lifecycleEvidence;
          logger.warn(
            `[${requestId}] Transient Responses status from ${candidateModel}, trying next candidate`,
            lifecycleEvidence,
          );
          continue;
        }

        logger.error(
          `[${requestId}] Responses status from ${candidateModel} is not safe to accept or retry`,
          lifecycleEvidence,
        );
        return {
          ok: false,
          status: 502,
          error: "AI-tjänsten kunde inte slutföra analysen.",
        };
      }

      if (!response.output_text || response.output_text.trim().length === 0) {
        attemptReceipt("empty_output", { responseStatus: response.status, response });
        logger.warn(`[${requestId}] Empty response from ${candidateModel}, trying next candidate`);
        continue;
      }

      attemptReceipt("completed", { responseStatus: response.status, response });
      selectedResponse = response;
      usedModel = candidateModel;
      break;
    }

    if (!selectedResponse) {
      logger.error(`[${requestId}] All Responses candidates failed`, lastTransientError);
      return {
        ok: false,
        status: 502,
        error: "Auditens modellkedja kunde inte generera ett svar.",
      };
    }

    const apiDuration = Date.now() - requestStartTime;
    logger.info(
      `[${requestId}] Responses API completed in ${apiDuration}ms (web_searches=${webSearchCallCount})`,
    );

    try {
      auditResult = JSON.parse(selectedResponse.output_text);
      logger.info(`[${requestId}] Structured output parsed successfully`);
    } catch (parseErr) {
      logger.error(`[${requestId}] Structured output parse failed (unexpected):`, parseErr);
      auditResult = createFallbackResult(websiteContent, normalizedUrl, resolvedAuditMode, {
        schemaKind: run.schemaKind,
      });
      usedFallback = true;
    }
  } else {
    let aiResult: Awaited<ReturnType<typeof generateText>> | null = null;
    let lastFallbackError: unknown = null;
    for (const candidateModel of modelCandidates) {
      usedModel = candidateModel;
      logger.info(`[${requestId}] Calling fallback model (${usedModel})`);
      try {
        const candidateResult = await generateText({
          model: createDirectModel(usedModel),
          messages: promptMessages,
          maxOutputTokens: 16000,
          ...workloadOpenAIProviderOptions(run.workloadId, usedModel),
        });
        const candidateText = candidateResult.text || "";
        if (candidateText.trim().length === 0) {
          logger.warn(`[${requestId}] Empty response from ${usedModel}, trying next fallback`);
          continue;
        }
        aiResult = candidateResult;
        break;
      } catch (fallbackError) {
        lastFallbackError = fallbackError;
        logger.warn(`[${requestId}] Fallback model call failed for ${usedModel}:`, fallbackError);
      }
    }

    if (!aiResult) {
      logger.error(`[${requestId}] All configured audit fallback models failed`, lastFallbackError);
      return {
        ok: false,
        status: 502,
        error: "Auditens fallback-kedja kunde inte generera ett svar.",
      };
    }

    const apiDuration = Date.now() - requestStartTime;
    logger.info(`[${requestId}] Fallback chain completed in ${apiDuration}ms using ${usedModel}`);

    const usage = aiResult.usage ?? {};
    inputTokens =
      (usage as { inputTokens?: number }).inputTokens ??
      (usage as { promptTokens?: number }).promptTokens ??
      0;
    outputTokens =
      (usage as { outputTokens?: number }).outputTokens ??
      (usage as { completionTokens?: number }).completionTokens ??
      0;

    const outputText = aiResult.text || "";

    if (!outputText || outputText.trim().length === 0) {
      logger.error(`[${requestId}] Empty response from API`);
      return { ok: false, status: 500, error: "Tom respons från AI. Försök igen." };
    }

    let cleanedOutput = outputText.trim();

    const jsonBlockMatch = cleanedOutput.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    if (jsonBlockMatch) {
      cleanedOutput = jsonBlockMatch[1].trim();
      logger.info(`[${requestId}] Removed markdown code block wrapper`);
    }

    const firstBrace = cleanedOutput.indexOf("{");
    const lastBrace = cleanedOutput.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      const beforeJson = cleanedOutput.substring(0, firstBrace).trim();
      const afterJson = cleanedOutput.substring(lastBrace + 1).trim();
      if (beforeJson || afterJson) {
        cleanedOutput = cleanedOutput.substring(firstBrace, lastBrace + 1);
        logger.info(`[${requestId}] Trimmed text before/after JSON`);
      }
    }

    const parseResult = parseJsonWithRepair(cleanedOutput);

    if (parseResult.success && parseResult.data) {
      auditResult = parseResult.data;
      logger.info(`[${requestId}] JSON parse succeeded`);
    } else {
      logger.info(
        `[${requestId}] Direct parse failed, trying extraction:`,
        parseResult.error || "unknown",
      );
      const jsonString = extractFirstJsonObject(outputText);
      if (!jsonString) {
        logger.error(
          `[${requestId}] Could not find JSON in response. Full output (first 2000 chars):`,
          outputText.substring(0, 2000),
        );
        auditResult = createFallbackResult(websiteContent, normalizedUrl, resolvedAuditMode, {
        schemaKind: run.schemaKind,
      });
        usedFallback = true;
      } else {
        const extractParseResult = parseJsonWithRepair(jsonString);
        if (extractParseResult.success && extractParseResult.data) {
          auditResult = extractParseResult.data;
          logger.info(`[${requestId}] Extracted JSON parse succeeded`);
        } else {
          logger.error(
            `[${requestId}] Failed to parse extracted JSON:`,
            extractParseResult.error,
          );
          auditResult = createFallbackResult(websiteContent, normalizedUrl, resolvedAuditMode, {
        schemaKind: run.schemaKind,
      });
          usedFallback = true;
        }
      }
    }
  }

  const auditObj = auditResult as Record<string, unknown>;
  const auditObjKeys = Object.keys(auditObj || {});
  const isScoreOnly =
    auditObjKeys.length > 0 &&
    auditObjKeys.every((k) => SCORE_KEYS.includes(k as (typeof SCORE_KEYS)[number]) && typeof auditObj[k] === "number");

  if (isScoreOnly) {
    logger.warn(
      `[${requestId}] Parsed JSON is score-only. Wrapping into fallback audit result. Keys: ${auditObjKeys.join(
        ", ",
      )}`,
    );
    const fallback = createFallbackResult(websiteContent, normalizedUrl, resolvedAuditMode, {
        schemaKind: run.schemaKind,
      }) as {
      audit_scores: Record<string, number>;
      [key: string]: unknown;
    };
    fallback.audit_scores = {
      ...fallback.audit_scores,
      ...(auditObj as Record<string, number>),
    };
    auditResult = fallback;
    usedFallback = true;
  }

  const possibleNestedKeys = ["result", "audit", "data", "response", "audit_result"];
  for (const key of possibleNestedKeys) {
    const nested = (auditResult as Record<string, unknown>)?.[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const nestedObj = nested as Record<string, unknown>;
      if (
        nestedObj.company ||
        nestedObj.audit_scores ||
        nestedObj.improvements ||
        nestedObj.strengths
      ) {
        logger.info(`[${requestId}] Found nested audit result under key "${key}"`);
        auditResult = nested;
        break;
      }
    }
  }

  if (!validateAuditResult(auditResult)) {
    const ar = auditResult as Record<string, unknown>;
    logger.error(`[${requestId}] Invalid audit result. Has fields:`, Object.keys(ar || {}));

    if (auditResult && typeof auditResult === "object" && Object.keys(ar).length > 0) {
      logger.info(
        `[${requestId}] Returning partial result despite validation failure (${Object.keys(ar).length} keys)`,
      );
    } else {
      auditResult = createFallbackResult(websiteContent, normalizedUrl, resolvedAuditMode, {
        schemaKind: run.schemaKind,
      });
    }
  }

  if (run.schemaKind === "core") {
    auditResult = omitAdvancedOnlyFields(auditResult as Record<string, unknown>);
  }

  const pricing = getPricingForModel(usedModel);
  const costUSD =
    responsesCostUSD ?? (inputTokens * pricing.input + outputTokens * pricing.output) / 1_000_000;
  const costSEK = costUSD * USD_TO_SEK;
  logger.info(
    `[${requestId}] Audit cost summary: mode=${resolvedAuditMode}, prompt=${promptKind}, pages=${
      run.maxPages
    }, web_search=${allowWebSearch}, web_search_calls=${webSearchCallCount}, tokens=${
      inputTokens + outputTokens
    }, usd=${costUSD.toFixed(4)}, sek=${costSEK.toFixed(2)}, model=${usedModel || "unknown"}`,
  );

  const domain = new URL(normalizedUrl).hostname;
  const estimatedWordCount = estimateWordCountFromSiteContent(auditResult.site_content);
  const useEstimatedWordCount =
    estimatedWordCount > 0 &&
    (isJsRendered || websiteContent.wordCount < 50 || webSearchCallCount > 0);
  const aggregatedWordCount = useEstimatedWordCount
    ? Math.max(websiteContent.wordCount, estimatedWordCount)
    : websiteContent.wordCount;
  const wordCountSource = useEstimatedWordCount ? "ai_estimate" : "scraper";

  const scrapeSummaryNotes: string[] = [
    useEstimatedWordCount
      ? `Scraper: ${websiteContent.sampledUrls?.length || 1} sida(or), ${
          websiteContent.wordCount
        } ord. AI-estimerat innehåll: ${aggregatedWordCount} ord. ${
          websiteContent.headings.length
        } rubriker.`
      : `Scraper: ${
          websiteContent.sampledUrls?.length || 1
        } sida(or), ${aggregatedWordCount} ord (agg), ${websiteContent.headings.length} rubriker.`,
    isJsRendered
      ? "Indikation: sidan verkar JavaScript-renderad (scraper kan missa text)."
      : "Indikation: sidan verkar server-renderad (scraper fångar normalt text bra).",
    `Web search: ${webSearchCallCount > 0 ? "användes" : "användes inte"}.`,
    `Begränsningar: scraper hämtar max ${run.maxPages} sidor och aggregerar max ~2000 ord.`,
  ];
  if (usedFallback) {
    scrapeSummaryNotes.push(
      "Obs: AI-resultatet kunde inte valideras fullt ut och rapporten innehåller fallback-bedömningar.",
    );
  }

  const result: AuditResult = {
    ...auditResult,
    audit_mode: resolvedAuditMode,
    audit_type: "website_audit",
    domain,
    timestamp: new Date().toISOString(),
    cost: {
      tokens: inputTokens + outputTokens,
      sek: parseFloat(costSEK.toFixed(2)),
      usd: parseFloat(costUSD.toFixed(4)),
    },
    scrape_summary: {
      sampled_urls: websiteContent.sampledUrls?.length
        ? websiteContent.sampledUrls
        : [websiteContent.url],
      pages_sampled: websiteContent.sampledUrls?.length || 1,
      aggregated_word_count: aggregatedWordCount,
      word_count_source: wordCountSource,
      headings_count: websiteContent.headings.length,
      images_count: websiteContent.images,
      images: websiteContent.imageCandidates,
      response_time_ms: websiteContent.responseTime,
      is_js_rendered: isJsRendered,
      web_search_calls: webSearchCallCount,
      notes: scrapeSummaryNotes,
    },
  };

  return { ok: true, result, usedFallback, usedModel };
}

export function mapWebsiteAuditException(error: unknown): RunWebsiteAuditFailure {
  const err = error as { message?: string; status?: number; code?: string };
  let errorMessage = "Ett fel uppstod vid analysen. Försök igen senare.";

  if (
    err.status === 401 ||
    err.message?.includes("OPENAI_API_KEY") ||
    err.message?.includes("ANTHROPIC_API_KEY")
  ) {
    errorMessage =
      "AI-provider saknas eller är felkonfigurerad (OPENAI_API_KEY / ANTHROPIC_API_KEY).";
  } else if (err.status === 429) {
    errorMessage = "För många förfrågningar. Vänta en stund och försök igen.";
  } else if (err.message?.includes("timeout")) {
    errorMessage = "Analysen tog för lång tid. Försök med en enklare sida.";
  } else if (err.message?.includes("ENOTFOUND")) {
    errorMessage = "Kunde inte nå webbplatsen. Kontrollera URL:en.";
  }

  let status = 500;
  if (typeof err.status === "number" && err.status >= 400 && err.status < 600 && err.status !== 401) {
    status = err.status;
  }

  return { ok: false, status, error: errorMessage };
}
