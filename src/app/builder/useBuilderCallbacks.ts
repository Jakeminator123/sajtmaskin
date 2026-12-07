"use client";

import { builderResetHref } from "@/lib/builder/studio-ui";
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { toast } from "sonner";
import { resolveInboundPreviewUrl } from "@/lib/api/preview-url-contract";
import { isCompatibilityShimPreviewUrl } from "@/lib/gen/preview/legacy/compatibility-shim";
import {
  isTier2LivePreviewUrl,
  normalizePreviewUrl,
} from "@/lib/gen/preview/preview-url-classifier";
import type { MessageOptions, SendMessageOutcome } from "@/lib/hooks/chat/types";
import {
  previewHandoffKey,
  rememberAppliedPreviewHandoffKey,
} from "./builder-page-preview-helpers";

export type VersionLike = {
  versionId?: string | null;
  id?: string | null;
  previewUrl?: string | null;
  demoUrl?: string | null;
  /** Own-engine list uses `false`; legacy mapped V0 DB rows use `true`. */
  canPin?: boolean;
  versionNumber?: number | null;
  releaseState?: string | null;
  verificationState?: string | null;
};

function isOwnEngineVersionRow(v: VersionLike | undefined): boolean {
  if (!v) return false;
  if (v.canPin === true) return false;
  if (v.canPin === false) return true;
  return (
    typeof v.versionNumber === "number" ||
    Boolean(v.releaseState) ||
    Boolean(v.verificationState)
  );
}

function pickEngineIframeUrl(match: VersionLike, explicitDemo?: string | null): string | null {
  const fromPreview = normalizePreviewUrl(match.previewUrl);
  if (fromPreview && isTier2LivePreviewUrl(fromPreview)) {
    return fromPreview;
  }
  const explicit = normalizePreviewUrl(explicitDemo);
  if (explicit && !isCompatibilityShimPreviewUrl(explicit) && isTier2LivePreviewUrl(explicit)) {
    return explicit;
  }
  return null;
}

type UseBuilderCallbacksArgs = {
  chatId: string | null;
  currentPreviewUrl: string | null;
  sendMessage: (
    message: string,
    options?: MessageOptions,
  ) => Promise<SendMessageOutcome>;
  effectiveVersionsList: VersionLike[];
  bumpPreviewRefreshToken: () => void;
  lastPreviewHandoffKeyRef?: MutableRefObject<string | null>;
  appliedPreviewHandoffKeysRef?: MutableRefObject<Set<string>>;
  setCurrentPreviewUrl: Dispatch<SetStateAction<string | null>>;
  setSelectedVersionId: Dispatch<SetStateAction<string | null>>;
  onUserVersionSelect?: (versionId: string) => void;
  setIsVersionPanelCollapsed: Dispatch<SetStateAction<boolean>>;
};

export function useBuilderCallbacks({
  chatId,
  currentPreviewUrl,
  sendMessage,
  effectiveVersionsList,
  bumpPreviewRefreshToken,
  lastPreviewHandoffKeyRef,
  appliedPreviewHandoffKeysRef,
  setCurrentPreviewUrl,
  setSelectedVersionId,
  onUserVersionSelect,
  setIsVersionPanelCollapsed,
}: UseBuilderCallbacksArgs) {
  const handleFixPreview = useCallback(async () => {
    if (!chatId) {
      toast.error("Ingen chat att reparera ännu.");
      return;
    }
    const prompt = currentPreviewUrl
      ? "Preview verkar vara fel eller laddar inte. Fixa versionen och returnera en fungerande VM-preview (previewUrl). Behåll layouten om möjligt. Om du använder Dialog, säkerställ att DialogTitle och DialogDescription finns (sr-only ok) eller att aria-describedby är korrekt."
      : "VM-preview saknas eller laddar inte. Regenerera eller starta om preview för senaste versionen. Om du använder Dialog, säkerställ att DialogTitle och DialogDescription finns (sr-only ok) eller att aria-describedby är korrekt.";
    // Samma diskriminator som auto-repair-sends (useAutoFix): den här canned
    // reparations-texten är maskin-genererad och får inte tolkas som
    // användarintention. Utan markören intent-klassades texten ("starta om…")
    // som en vanlig follow-up och kunde trigga klargörande frågor i stället
    // för en reparation (prod chat 785c8d7a, 2026-07-30: repair-knappen i en
    // versionslös audit-chat gav inga byggen). Teknisk källa ⇒ servern hoppar
    // över intent-/klargörande-klassning och bevarar prompten ordagrant.
    await sendMessage(prompt, {
      promptSourceMeta: {
        sourceKind: "autofix",
        isTechnical: true,
        preservePayload: true,
      },
    });
  }, [chatId, currentPreviewUrl, sendMessage]);

  // P0 stream-abort recovery (2026-04-26). When the chat is versionless +
  // aborted, the only valid action is "restart generation" — the dead
  // chatId carries no version, no scaffold-lock, and any followup against
  // it would trigger variant_lock_fallback (priorVariantId:null). Sending
  // the user back to the start screen with `?restartedFrom=<chatId>`
  // gives a clean blank entry that cannot mistakenly send `followup_general`
  // into the dead chatId. The query param itself is currently unused on the
  // server side — `restartedFromChatId` lineage stamping is an intentional
  // future enhancement and is out of scope for the P0 UX fix.
  const handleRestartGeneration = useCallback(() => {
    if (typeof window === "undefined") return;
    window.location.href = builderResetHref(new URLSearchParams(window.location.search), chatId);
  }, [chatId]);

  const handleVersionSelect = useCallback(
    (versionId: string, demoUrl?: string) => {
      setSelectedVersionId(versionId);
      const match = effectiveVersionsList.find(
        (version) => version.versionId === versionId || version.id === versionId,
      );
      // Every caller is the customer's own choice in the version history. A
      // restored version arrives here with the id the server just created,
      // before the list has it: it is as deliberate as a click on a row, and
      // the next send must not reuse an order made for another base (H20).
      onUserVersionSelect?.(versionId);

      if (isOwnEngineVersionRow(match)) {
        const next = pickEngineIframeUrl(match!, demoUrl);
        if (next) {
          setCurrentPreviewUrl(next);
          bumpPreviewRefreshToken();
          const key = previewHandoffKey(versionId, next);
          if (lastPreviewHandoffKeyRef && key) {
            lastPreviewHandoffKeyRef.current = key;
          }
          rememberAppliedPreviewHandoffKey(appliedPreviewHandoffKeysRef?.current, key);
          return;
        }
        setCurrentPreviewUrl(null);
        bumpPreviewRefreshToken();
        return;
      }

      const explicit = normalizePreviewUrl(demoUrl);
      if (explicit) {
        setCurrentPreviewUrl(explicit);
        bumpPreviewRefreshToken();
        const key = previewHandoffKey(versionId, explicit);
        if (lastPreviewHandoffKeyRef && key) {
          lastPreviewHandoffKeyRef.current = key;
        }
        rememberAppliedPreviewHandoffKey(appliedPreviewHandoffKeysRef?.current, key);
        return;
      }
      const legacy = normalizePreviewUrl(
        resolveInboundPreviewUrl({
          previewUrl: match?.previewUrl,
          demoUrl: match?.demoUrl,
        }),
      );
      if (legacy) {
        setCurrentPreviewUrl(legacy);
        bumpPreviewRefreshToken();
        const key = previewHandoffKey(versionId, legacy);
        if (lastPreviewHandoffKeyRef && key) {
          lastPreviewHandoffKeyRef.current = key;
        }
        rememberAppliedPreviewHandoffKey(appliedPreviewHandoffKeysRef?.current, key);
      }
    },
    [
      effectiveVersionsList,
      bumpPreviewRefreshToken,
      lastPreviewHandoffKeyRef,
      appliedPreviewHandoffKeysRef,
      setCurrentPreviewUrl,
      setSelectedVersionId,
      onUserVersionSelect,
    ],
  );

  const handleToggleVersionPanel = useCallback(() => {
    setIsVersionPanelCollapsed((prev) => !prev);
  }, [setIsVersionPanelCollapsed]);

  return {
    handleFixPreview,
    handleRestartGeneration,
    handleVersionSelect,
    handleToggleVersionPanel,
  };
}
