import type { ChatMessage } from "@/lib/builder/types";
import { recoverableBuildRequestId } from "@/lib/hooks/chat/build-request";

function getMessagesStorageKey(chatId: string): string {
  return `sajtmaskin:messages:${chatId}`;
}

export function loadPersistedMessages(chatId: string, projectId?: string | null): ChatMessage[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(getMessagesStorageKey(chatId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter(
        (m: unknown): m is Record<string, unknown> & {
          id: string;
          role: "user" | "assistant";
          content: string;
        } =>
          !!m &&
          typeof m === "object" &&
          typeof (m as { id?: unknown }).id === "string" &&
          ((m as { role?: unknown }).role === "user" ||
            (m as { role?: unknown }).role === "assistant") &&
          typeof (m as { content?: unknown }).content === "string",
      )
      .map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        createdAt: typeof m.createdAt === "string" ? m.createdAt : undefined,
        thinking: typeof m.thinking === "string" ? m.thinking : null,
        uiParts: Array.isArray(m.uiParts)
          ? m.uiParts.filter((part: unknown) => part && typeof part === "object")
          : undefined,
        isStreaming: false,
        ...(recoverableBuildRequestId(projectId, chatId, m) && { pendingBuildRequestId: m.pendingBuildRequestId }),
      })) as ChatMessage[];
  } catch {
    return [];
  }
}

export function persistMessages(chatId: string, messages: ChatMessage[], projectId?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    const pruned = messages.slice(-200).map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      createdAt: m.createdAt,
      thinking: m.thinking ?? null,
      uiParts: m.uiParts ?? undefined,
      ...(recoverableBuildRequestId(projectId, chatId, m) && { pendingBuildRequestId: m.pendingBuildRequestId }),
    }));
    localStorage.setItem(getMessagesStorageKey(chatId), JSON.stringify(pruned));
  } catch {
    // ignore storage errors
  }
}

export function clearPersistedMessages(chatId: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(getMessagesStorageKey(chatId));
  } catch {
    // ignore storage errors
  }
}
