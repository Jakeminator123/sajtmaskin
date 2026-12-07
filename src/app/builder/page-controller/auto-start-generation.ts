import type { BuildMethod } from "@/lib/builder/build-intent";
import { QUICK_START_ID_PATTERN } from "@/lib/kostnadsfri/quick-start";

/**
 * Auto-start only the packaged kostnadsfri handoff (`promptId`).
 * A raw `?prompt=` query is attacker-controlled on a top-level GET
 * (SameSite=Lax sends the session cookie) and must not spend credits.
 */
export function canAutoStartKostnadsfriGeneration(input: {
  isAuthenticated: boolean;
  templateId: string | null;
  buildMethod: BuildMethod | null;
  resolvedPrompt: string | null;
  chatId: string | null;
  /** `promptId` from the first hydration, not the live URL after `router.replace`. */
  handoffPromptId: string | null;
  /** Raw `?prompt=` from the first hydration. */
  promptParam: string | null;
}): boolean {
  if (!input.isAuthenticated) return false;
  if (input.templateId) return false;
  if (input.buildMethod !== "kostnadsfri") return false;
  if (!input.resolvedPrompt?.trim()) return false;
  if (input.chatId) return false;
  if (!input.handoffPromptId?.trim()) return false;
  if (input.promptParam?.trim()) return false;
  return true;
}

/**
 * Auto-start the first follow-up of a kostnadsfri quick proposal (Alina start,
 * 2026-12-07). The builder opens the seeded marker chat with
 * `?project&chatId&quickStart=<uuid>`.
 *
 * The same CSRF reasoning as above holds: the quick start id in the URL is an
 * opaque one-time reference, and the prompt never travels in the URL. The
 * builder trades the id for the prompt with an authenticated same-origin POST
 * (`/api/kostnadsfri/quick-start`). The server releases it once, only to the
 * signed-in campaign owner of that project and only while the chat still stands
 * on its seeded first version, so a forged link cannot spend anything for
 * another account. Only the first hydration's id and chat count; a raw
 * `?prompt=` or a template entry never qualifies.
 */
export function canAutoStartQuickFollowup(input: {
  isAuthenticated: boolean;
  /** `quickStart` from the first hydration, not the live URL. */
  quickStartId: string | null;
  /** `chatId` query parameter from the first hydration. */
  hydrationChatId: string | null;
  chatId: string | null;
  appProjectId: string | null;
  latestVersionId: string | null;
  isStreaming: boolean;
  templateId: string | null;
  /** Raw `?prompt=` from the first hydration. */
  promptParam: string | null;
}): boolean {
  if (!input.isAuthenticated) return false;
  if (!input.quickStartId || !QUICK_START_ID_PATTERN.test(input.quickStartId)) return false;
  if (!input.hydrationChatId || input.chatId !== input.hydrationChatId) return false;
  if (!input.appProjectId) return false;
  if (!input.latestVersionId) return false;
  if (input.isStreaming) return false;
  if (input.templateId) return false;
  if (input.promptParam?.trim()) return false;
  return true;
}
