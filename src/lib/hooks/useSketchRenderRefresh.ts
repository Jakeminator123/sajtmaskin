import { useEffect, useRef } from "react";
import type { ChatMessage } from "@/lib/builder/types";
import { readSketchBuildReceipt } from "@/lib/gen/verify/sketch-receipt";
import { readSketchRenderReceipt } from "@/lib/gen/verify/sketch-render-receipt";

/**
 * A sketch receipt in this tab still lacks its rendered check (Leverans 4 §5 B):
 * the server writes it after the turn ended, on the version's message.
 */
export function awaitsSketchRender(messages: readonly Pick<ChatMessage, "role" | "uiParts">[]): boolean {
  return messages.some((message) =>
    message.role === "assistant" && readSketchBuildReceipt(message.uiParts) !== null &&
    readSketchRenderReceipt(message.uiParts) === null);
}

/** Changes when a version row changes verification state, the moment after its postcheck was stored. */
export function versionsSettleKey(versions: readonly unknown[]): string {
  return versions.map((row) => {
    const version = (row ?? {}) as Record<string, unknown>;
    return `${String(version.id ?? version.versionId ?? "")}:${String(version.verificationState ?? "")}`;
  }).join("|");
}

/**
 * Reads the chat again once when a version settles while a sketch receipt
 * here waits for its rendered check, so the card can say what the page shows
 * without a reload. Never while a turn streams, never on the first render.
 */
export function useSketchRenderRefresh(params: {
  messages: readonly Pick<ChatMessage, "role" | "uiParts">[];
  versions: readonly unknown[];
  isStreaming: boolean;
  refresh: () => unknown;
}): void {
  const { messages, versions, isStreaming, refresh } = params;
  const waiting = awaitsSketchRender(messages);
  const key = versionsSettleKey(versions);
  const lastKey = useRef<string | null>(null);
  useEffect(() => {
    const previous = lastKey.current;
    lastKey.current = key;
    if (!waiting || isStreaming || previous === null || previous === key) return;
    void refresh();
  }, [key, waiting, isStreaming, refresh]);
}
