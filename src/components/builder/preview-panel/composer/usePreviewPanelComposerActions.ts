"use client";

import { useEffect, useRef, type MutableRefObject } from "react";

/**
 * FEL-2: chain rapid composer actions off the version each one creates, so a
 * second composer action fired before the parent re-renders builds on the
 * first instead of forking from the stale `versionId` prop (mirrors the code
 * view's baseVersionRef in usePreviewPanelCodeFiles). Re-synced when the
 * selected version prop changes.
 */
export function usePreviewPanelComposerActions({
  versionId,
}: {
  versionId: string | null | undefined;
}): { composerBaseVersionRef: MutableRefObject<string | null> } {
  const composerBaseVersionRef = useRef<string | null>(versionId ?? null);
  useEffect(() => {
    composerBaseVersionRef.current = versionId ?? null;
  }, [versionId]);

  return { composerBaseVersionRef };
}
