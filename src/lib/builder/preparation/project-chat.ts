/**
 * The project's chat (`project-restore` reads the same route), or null. Never
 * throws. L5b PR M: a build already started from the basis is offered as a
 * link to this chat, both when the start and when the confirmation says so.
 */
export async function readProjectChatId(projectId: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/chat`, { signal });
    if (!response.ok) return null;
    const data = (await response.json()) as { chatId?: unknown };
    return typeof data.chatId === "string" && data.chatId.trim() ? data.chatId : null;
  } catch {
    return null;
  }
}
