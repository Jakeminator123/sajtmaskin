import { isFirstBuildReference, isSocialMessage } from "@/lib/builder/composer-route";
import type { OpenClawMessage } from "./openclaw-store";

/** Callers supply the visible conversation from the current welcome scope. */
export function prepareFirstBuildBrief(
  order: string,
  messages: readonly Pick<OpenClawMessage, "role" | "content">[],
): string | null {
  if (!isFirstBuildReference(order)) return order;
  const hasIdea = messages.some(({ role, content }) =>
    role === "user" && !isSocialMessage(content) && !isFirstBuildReference(content),
  );
  if (!hasIdea || !messages.some((message) => message.role === "assistant")) return null;
  const conversation = messages.map((message) => (message.role === "user" ? "Användaren" : "Sajtagenten") + ": " + message.content).join("\n\n");
  return order + "\n\nSamtalet om den här sajten före första bygget:\n" + conversation;
}
