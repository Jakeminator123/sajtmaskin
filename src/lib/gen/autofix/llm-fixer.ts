import { streamText } from "ai";

import { AUTOFIX_MAX_OUTPUT_TOKENS, LLM_FIXER_TIMEOUT_MS } from "../defaults";
import type { ReasoningEffort, ReasoningMode } from "../engine";
import { buildAnthropicProviderOptions } from "../engine";
import { getOpenAIModel, isAnthropicModel } from "../models";
import { findUnclosedCodeProjectFile, parseCodeProject, serializeCodeProject, type CodeFile } from "../parser";
import { detectTruncationSign } from "./file-completeness";
import {
  FIXER_SYSTEM_PROMPT,
  buildFixerUserPrompt,
  type RecurringFailurePattern,
} from "./fixer-prompt";
import { workloadOpenAIServiceTierOption } from "@/lib/ai-models/workload-reasoning";
import { resolveOwnEngineModelId, canonicalModelIdToOwnModelId } from "@/lib/models/catalog";
import {
  clampOpenAIReasoningEffort,
  resolveOpenAIReasoningEffort,
} from "@/lib/models/openai-capabilities";
import { devLogAppend } from "@/lib/logging/dev-log";
import { recordLlmUsage } from "@/lib/observability/llm-usage";
import { classifyProviderError, isOurFault } from "@/lib/providers/own-engine/provider-error-messages";

export interface FixerResult {
  fixedContent: string;
  fixedFiles: string[];
  missingFiles: string[];
  /**
   * Files that the LLM returned but with strong signals of truncation /
   * partial output (length shrink > 50%, ellipsis-tail, unbalanced braces).
   * These are excluded from the merge to avoid corrupting the project.
   * Same class of bug as the historic "ButtonProps" + "missing }" cases.
   */
  incompleteFiles: Array<{ path: string; reason: string }>;
  partial: boolean;
  success: boolean;
  /**
   * True om körningen avbröts via AbortSignal/timeout. Skiljs från andra
   * fel så att anroparen kan eskalera direkt till repair-loop istället
   * för att vänta på server-verify.
   */
  aborted?: boolean;
  /**
   * The call failed at the provider or in our infrastructure (`isOurFault`:
   * our account, quota, capacity, a 5xx, the network or the database), not on
   * the model's answer. The repair that ran it is our cost (SM-199 follow-up).
   */
  providerFault?: true;
  durationMs: number;
}

/** ~150 tok/s — a 110k output budget cannot finish inside LLM_FIXER_TIMEOUT_MS. */
const FIXER_OUTPUT_TOKENS_PER_SEC = 150;
const ERROR_MESSAGE_MAX_CHARS = 300;
const ERROR_CLASS_MAX_CHARS = 48;

export function fixerFeasibleMaxOutputTokens(requested?: number): number {
  const requestedTokens = requested ?? AUTOFIX_MAX_OUTPUT_TOKENS;
  const feasible = Math.max(
    4_096,
    Math.floor((LLM_FIXER_TIMEOUT_MS / 1000) * FIXER_OUTPUT_TOKENS_PER_SEC),
  );
  return Math.min(requestedTokens, feasible);
}

function errorClassName(err: unknown): string {
  const name =
    err && typeof err === "object" && "name" in err && typeof err.name === "string"
      ? err.name.trim()
      : "";
  const cleaned = name.replace(/[^A-Za-z0-9_]/g, "").slice(0, ERROR_CLASS_MAX_CHARS);
  return cleaned || "Error";
}

export function sanitizeFixerErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/(sk-|key-|Bearer\s+)[A-Za-z0-9_\-]+/gi, "$1[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, ERROR_MESSAGE_MAX_CHARS);
}

/**
 * AI SDK wraps AbortError in NoOutputGeneratedError / APICallError. The outer
 * name is then not AbortError and the outer message is often "No output
 * generated..." — walking the cause chain is what distinguishes a timeout
 * abort (`llm_fixer_aborted`) from a provider 400 (`llm_fixer_failed`).
 */
export function isFixerAbortError(err: unknown, abortSignal?: AbortSignal): boolean {
  if (abortSignal?.aborted) return true;
  let current: unknown = err;
  const seen = new Set<unknown>();
  for (
    let depth = 0;
    depth < 6 && current && typeof current === "object" && !seen.has(current);
    depth++
  ) {
    seen.add(current);
    const name = "name" in current && typeof current.name === "string" ? current.name : "";
    const message = "message" in current && typeof current.message === "string" ? current.message : "";
    if (name === "AbortError" || name === "TimeoutError") return true;
    if (current instanceof DOMException && current.name === "AbortError") return true;
    if (/aborted|aborterror|bodystreambuffer was aborted/i.test(`${name} ${message}`)) {
      return true;
    }
    current = "cause" in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return false;
}

type JsonValue = null | string | number | boolean | JsonObject | JsonValue[];
type JsonObject = { [key: string]: JsonValue | undefined };
type ProviderOptionsRecord = Record<string, JsonObject>;

export type LlmFixerWorkload = "autofix_llm" | "server_verify_repair_llm";

const DEFAULT_FIXER_MODEL = canonicalModelIdToOwnModelId("pro");
export async function runLlmFixer(
  content: string,
  errors: string[],
  options?: {
    model?: string;
    thinking?: boolean;
    reasoningEffort?: ReasoningEffort;
    reasoningMode?: ReasoningMode;
    maxTokens?: number;
    requiredFiles?: string[];
    abortSignal?: AbortSignal;
    // Återkommande felmönster från tidigare runs i samma chat-session.
    // Läses typiskt via `readRecurringPatternsForChat(chatId)` i
    // `@/lib/logging/generation-log-writer`. Vi använder dem för att be
    // LLM:en att INTE upprepa fixar som redan misslyckats N gånger.
    recurringPatterns?: RecurringFailurePattern[];
    /**
     * Manifest workload whose `serviceTier` the call is sent on. Finalize's
     * repair lanes use `autofix_llm`; the server repair loop passes
     * `server_verify_repair_llm` (`llm-repair-gate.ts`).
     */
    workload?: LlmFixerWorkload;
  },
): Promise<FixerResult> {
  const start = performance.now();

  // Hoistat så catch-vägen kan läsa usage: ett avbrutet eller timeat fixer-anrop
  // har ändå förbrukat tokens, och det är just de körningarna som är dyrast.
  let streamResult: ReturnType<typeof streamText> | null = null;
  let usageRecorded = false;
  let resolvedModelIdForUsage: string | null = null;
  try {
    const userPrompt = buildFixerUserPrompt(content, errors, {
      requiredFiles: options?.requiredFiles,
      recurringPatterns: options?.recurringPatterns,
    });
    const resolvedModelId = resolveOwnEngineModelId(options?.model ?? DEFAULT_FIXER_MODEL);
    const model = getOpenAIModel(resolvedModelId);
    const resolvedThinking = Boolean(options?.thinking);
    let providerOptions: ProviderOptionsRecord | undefined;
    if (isAnthropicModel(resolvedModelId)) {
      // Same pattern as engine.ts: always send an explicit effort.
      providerOptions = buildAnthropicProviderOptions({
        modelId: resolvedModelId,
        thinking: resolvedThinking,
        effort: options?.reasoningEffort ?? "medium",
      });
    } else if (resolvedThinking) {
      providerOptions = {
        openai: {
          reasoningEffort: clampOpenAIReasoningEffort(
            resolvedModelId,
            options?.reasoningEffort ?? "medium",
          ),
          ...(options?.reasoningMode ? { reasoningMode: options.reasoningMode } : {}),
        },
      };
    } else {
      // Registered models go through the Responses API, where an omitted
      // reasoningEffort defaults to medium and quietly re-enables thinking
      // despite thinking:false in the phase manifest. Honor the manifest's
      // EXPLICIT effort (ägarbeslut 2026-09-01: fixern ska få resonera) and
      // fall back to the model's lowest effort only when it was left unset —
      // `none` on GPT-5.6/GPT-6 Luna, `low` on GPT-6.1 Sol.
      const effort = resolveOpenAIReasoningEffort(resolvedModelId, options?.reasoningEffort);
      if (effort) {
        providerOptions = { openai: { reasoningEffort: effort } };
      }
    }
    if (!isAnthropicModel(resolvedModelId)) {
      const serviceTier = workloadOpenAIServiceTierOption(options?.workload ?? "autofix_llm");
      if (serviceTier.serviceTier) {
        providerOptions = { ...providerOptions, openai: { ...providerOptions?.openai, ...serviceTier } };
      }
    }

    resolvedModelIdForUsage = resolvedModelId;
    const result = streamText({
      model,
      system: FIXER_SYSTEM_PROMPT,
      messages: [{ role: "user", content: userPrompt }],
      maxOutputTokens: fixerFeasibleMaxOutputTokens(options?.maxTokens),
      abortSignal: options?.abortSignal,
      ...(providerOptions ? { providerOptions } : {}),
    });
    streamResult = result;

    const fixedText = await result.text;
    // RepairGate kastade tidigare sin usage — den kunde vara en stor del av en
    // körnings kostnad utan att synas någonstans.
    recordLlmUsage({
      phase: "fixer",
      model: resolvedModelId,
      usage: await Promise.resolve(result.usage).catch(() => null),
      providerMetadata: await Promise.resolve(result.providerMetadata).catch(() => null),
      durationMs: Math.round(performance.now() - start),
    });
    usageRecorded = true;
    const fixedProject = parseCodeProject(fixedText);
    const unclosedFile = findUnclosedCodeProjectFile(fixedText);

    if (fixedProject.files.length === 0 && !unclosedFile) {
      return {
        fixedContent: content,
        fixedFiles: [],
        missingFiles: [],
        incompleteFiles: [],
        partial: false,
        success: false,
        aborted: false,
        durationMs: performance.now() - start,
      };
    }

    // A repair may legitimately omit files that need no change. An explicitly
    // incomplete response cannot be applied, since its edits may depend on one another.
    const incomplete: FixerResult["incompleteFiles"] = fixedProject.files.flatMap((file) => {
      const reason = detectTruncationSign(file);
      return reason ? [{ path: file.path, reason }] : [];
    });
    if (unclosedFile) incomplete.push({ path: unclosedFile, reason: "unclosed_file_fence" });
    const acceptedFixedFiles = incomplete.length > 0 ? [] : fixedProject.files;

    if (incomplete.length > 0) {
      console.warn(
        "[llm-fixer] discarded repair response with incomplete files:",
        incomplete.map((i) => `${i.path} (${i.reason})`).join(", "),
      );
      devLogAppend("in-progress", {
        type: "llm_fixer_partial_response",
        excludedFiles: incomplete,
        totalFixedFilesAttempted: fixedProject.files.length,
      });
    }

    const mergedContent = mergeFixedFiles(content, acceptedFixedFiles);
    const fixedPaths = [...new Set(acceptedFixedFiles.map((f) => f.path.trim()).filter(Boolean))];
    const requiredFiles = [
      ...new Set((options?.requiredFiles ?? []).map((f) => f.trim()).filter(Boolean)),
    ];
    const fixedPathSet = new Set(fixedPaths);
    const missingFiles =
      requiredFiles.length === 0
        ? []
        : requiredFiles.filter((filePath) => !fixedPathSet.has(filePath));
    const allRequiredFilesAddressed = requiredFiles.length === 0 || missingFiles.length === 0;
    // partial = either some required files weren't addressed, or some
    // returned files were rejected as incomplete.
    const partial = (fixedPaths.length > 0 && !allRequiredFilesAddressed) || incomplete.length > 0;
    // success requires all required files AND no incomplete-file rejections.
    const success = fixedPaths.length > 0 && allRequiredFilesAddressed && incomplete.length === 0;

    return {
      fixedContent: mergedContent,
      fixedFiles: fixedPaths,
      missingFiles,
      incompleteFiles: incomplete,
      partial,
      success,
      aborted: false,
      durationMs: performance.now() - start,
    };
  } catch (err) {
    const isAbort = isFixerAbortError(err, options?.abortSignal);
    const errorClass = errorClassName(err);
    const shortMessage = sanitizeFixerErrorMessage(err);
    // No error_message column on llm_usage — persist class on error_code so
    // /logg can see the cause without a migration. Message goes in meta.
    const errorCode = isAbort ? "llm_fixer_aborted" : `llm_fixer_failed:${errorClass}`;
    if (!usageRecorded) {
      // Avbrott/timeout/providerfel: strömmen hann kosta tokens även om ingen
      // text kom ut. Utan den här raden underrapporteras precis de körningar
      // där reparationen föll.
      recordLlmUsage({
        phase: "fixer",
        model: resolvedModelIdForUsage,
        usage: streamResult ? await Promise.resolve(streamResult.usage).catch(() => null) : null,
        providerMetadata: streamResult
          ? await Promise.resolve(streamResult.providerMetadata).catch(() => null)
          : null,
        durationMs: Math.round(performance.now() - start),
        ok: false,
        errorCode,
        errorMessage: shortMessage,
        meta: { errorClass },
      });
      usageRecorded = true;
    }
    if (isAbort) {
      console.error(`[llm-fixer] aborted (AbortSignal/timeout): ${errorClass}: ${shortMessage}`);
      const inputFiles = parseCodeProject(content).files;
      devLogAppend("in-progress", {
        type: "llm_fixer_aborted",
        durationMs: performance.now() - start,
        errorsCount: errors.length,
        requiredFilesCount: options?.requiredFiles?.length ?? 0,
        inputFileCount: inputFiles.length,
        inputCharLength: content.length,
        promptCharLength: errors.join("\n").length,
      });
    } else {
      console.error(`[llm-fixer] failed: ${errorClass}: ${shortMessage}`);
    }
    // An abort is our own deadline or the caller's; only a failed call says
    // whether the provider or our infrastructure was at fault.
    const providerFault = !isAbort && isOurFault(err, classifyProviderError(err));
    return {
      fixedContent: content,
      fixedFiles: [],
      missingFiles: [],
      incompleteFiles: [],
      partial: false,
      success: false,
      aborted: isAbort,
      ...(providerFault && { providerFault: true as const }),
      durationMs: performance.now() - start,
    };
  }
}

function mergeFixedFiles(originalContent: string, fixedFiles: CodeFile[]): string {
  const originalProject = parseCodeProject(originalContent);
  if (originalProject.files.length === 0) {
    return fixedFiles.length > 0 ? serializeCodeProject(fixedFiles) : originalContent;
  }

  const fixedByPath = new Map(
    fixedFiles
      .map((file) => ({ ...file, path: file.path.trim() }))
      .filter((file) => file.path.length > 0)
      .map((file) => [file.path, file]),
  );

  const mergedFiles: CodeFile[] = [];
  for (const orig of originalProject.files) {
    const replacement = fixedByPath.get(orig.path);
    if (!replacement) {
      mergedFiles.push(orig);
      continue;
    }
    mergedFiles.push({
      ...orig,
      ...replacement,
      path: orig.path,
      language: replacement.language || orig.language,
    });
    fixedByPath.delete(orig.path);
  }

  for (const remaining of fixedByPath.values()) {
    mergedFiles.push(remaining);
  }

  return serializeCodeProject(mergedFiles);
}
