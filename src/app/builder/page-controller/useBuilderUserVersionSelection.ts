"use client";

import { useCallback, useState } from "react";
import type { UserVersionSelection } from "@/lib/hooks/chat/build-request";

/** A manual picker event is scoped independently from automatic version state. */
export function useBuilderUserVersionSelection(chatId: string | null, projectId: string | null) {
  const [picked, setPicked] = useState<{ chatId: string; projectId: string | null; selection: UserVersionSelection } | null>(null);
  const onUserVersionSelect = useCallback((versionId: string) => {
    if (!chatId || !versionId.trim()) return;
    setPicked({ chatId, projectId, selection: { id: crypto.randomUUID(), versionId } });
  }, [chatId, projectId]);
  return {
    userVersionSelection: picked?.chatId === chatId && picked.projectId === projectId ? picked.selection : undefined,
    onUserVersionSelect,
  };
}
