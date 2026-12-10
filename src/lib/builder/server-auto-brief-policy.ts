import type { PromptType } from "@/lib/builder/prompt-orchestration";

/**
 * Own deadline for init Auto Brief. Historical prod successes sit at
 * p95 ≈ 46 s / max ≈ 50 s; 8–15 s would abort almost every real brief.
 * Client Deep Brief (`PROMPT_ASSIST_TIMEOUT_MS` = 750 s) is left alone.
 */
export const SERVER_AUTO_BRIEF_TIMEOUT_MS = 70_000;

/**
 * Own deadline for the brief of the campaign's first build (the mail link,
 * `campaign-first-build-phase.ts`). That path has no client Deep Brief, so a
 * brief that runs out means a site built without one. With OpenAI's standard
 * tier (#2105, 2026-12-10) the campaign brief took 65–70 s, and 3 of 4 first
 * builds in DEV that day hit 70 s and were built without a brief; with Fast it
 * took a median 46 s, at most 56 s (DEV, 7–9 December). 150 s is about twice
 * the slow case, and leaves 800 s of the route's 950 s for the build itself.
 * Other callers keep `SERVER_AUTO_BRIEF_TIMEOUT_MS`.
 */
export const CAMPAIGN_FIRST_BUILD_BRIEF_TIMEOUT_MS = 150_000;

/** Combine the request abort with the Auto Brief budget. */
export function createServerAutoBriefSignal(
  parent?: AbortSignal,
  timeoutMs: number = SERVER_AUTO_BRIEF_TIMEOUT_MS,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!parent) return timeout;
  return AbortSignal.any([parent, timeout]);
}

/** Why a brief pass gave nothing: the customer's abort, the deadline, or anything else. */
export type ServerAutoBriefMissing = "aborted" | "timeout" | "error";

/**
 * Read after the pass returned `null`. `parent` is the request's own signal and
 * `signal` the one `createServerAutoBriefSignal` made from it; the customer's
 * abort wins, because it also aborts `signal`.
 */
export function serverAutoBriefMissing(parent: AbortSignal | undefined, signal: AbortSignal): ServerAutoBriefMissing {
  if (parent?.aborted) return "aborted";
  if (signal.aborted) return "timeout";
  return "error";
}

/**
 * Whether create-chat should run canonical server-side Deep Brief when the client
 * did not send `meta.brief`.
 */
export function shouldRunServerAutoBrief(params: {
  hasClientBrief: boolean;
  promptSourceTechnical: boolean;
  promptSourcePreservePayload: boolean;
  promptType: PromptType;
  orchestrationReason: string;
  prompt: string;
  buildIntent?: string | null;
}): boolean {
  if (process.env.SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF === "1") {
    return false;
  }
  if (params.hasClientBrief) return false;
  if (params.promptSourceTechnical || params.promptSourcePreservePayload) return false;
  if (params.promptType === "followup_general" || params.promptType === "followup_technical") {
    return false;
  }
  if (
    params.orchestrationReason === "technical_content_preserved" ||
    params.orchestrationReason === "preserve_registry_payload"
  ) {
    return false;
  }
  return true;
}
