/**
 * Skicka en order från ett agentkort till buildern genom bryggan
 * (`builder-bridge.ts`): samma inlindade `sendMessage` som Skicka-knappen.
 * Delas av agentkorten i `OpenClawMessage.tsx` och av komponentförslagen.
 */
import type { AgentBuildOrder } from "@/lib/openclaw/agent-build-order";
import { getBuilderBridge, waitForBuilderSend } from "@/lib/openclaw/builder-bridge";
import type { OpenClawBuilderTarget } from "@/lib/openclaw/builder-target";
import { readOpenClawPowers, useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { OPENCLAW_BUILDER_CHAT_TARGET, resolveOpenClawPreparedPromptSource } from "@/lib/openclaw/prepared-prompt";
import type { SendMessageOutcome } from "@/lib/hooks/chat/types";

/**
 * Swedish status for a builder send that did not run (`SendMessageOutcome`).
 * `accepted` = the builder had already taken the turn (`onTurnAccepted`), so an
 * abort or failure happened DURING the build, not before it.
 */
export function describeRejectedOutcome(outcome: SendMessageOutcome, accepted = false): string | null {
  switch (outcome.status) {
    case "started":
    case "settled":
      return null;
    case "rejected":
      return `Buildern tog inte emot bygget (${outcome.reason}).`;
    case "aborted":
      return accepted ? "Bygget avbröts." : "Bygget avbröts innan det startade.";
    case "failed":
      return accepted
        ? `Bygget misslyckades: ${outcome.message}`
        : `Bygget kunde inte startas: ${outcome.message}`;
  }
}

/**
 * Send `text` to the builder through the bridge: wait for a free builder,
 * tag the send as OpenClaw-prepared when the text passes the structure
 * check, and drop the fill marker once the send has been consumed. Shared by
 * the direct-build card and the manual «Skicka till buildern» button.
 */
export async function sendViaBuilderBridge(
  text: string,
  options: {
    isCancelled?: () => boolean;
    buildOrder?: AgentBuildOrder | null;
    expectedTarget?: OpenClawBuilderTarget | null;
    onDispatch?: () => void;
    /**
     * The builder has accepted the turn and started building. The promise
     * below resolves only when the whole build is over, so a card that says
     * «startat» must not wait for it.
     */
    onAccepted?: () => void;
  } = {},
): Promise<{ ok: true; outcome: SendMessageOutcome } | { ok: false; error: string }> {
  const wait = await waitForBuilderSend({
    isCancelled: options.isCancelled,
    expectedChatId: options.expectedTarget?.chatId,
    expectedVersionId: options.expectedTarget?.versionId,
  });
  if (!wait.ok) {
    return {
      ok: false,
      error:
        wait.reason === "busy"
          ? "Buildern är upptagen just nu — försök igen när bygget är klart."
          : wait.reason === "cancelled"
            ? "Sändningen avbröts."
            : wait.reason === "chat_changed"
              ? "Builderchatten har bytts. Gå tillbaka till chatten där förslaget skapades och försök igen."
              : wait.reason === "version_changed"
                ? "Builderversionen har bytts. Öppna versionen där förslaget skapades och försök igen."
                : "Hittar ingen builder att skicka till.",
    };
  }
  if (options.isCancelled?.()) return { ok: false, error: "Sändningen avbröts." };
  const liveBridge = getBuilderBridge();
  if (liveBridge !== wait.bridge) {
    return { ok: false, error: "Builderchatten har bytts. Förslaget skickades inte." };
  }
  if (options.expectedTarget && liveBridge.getChatId() !== options.expectedTarget.chatId) {
    return {
      ok: false,
      error:
        "Builderchatten har bytts. Gå tillbaka till chatten där förslaget skapades och försök igen.",
    };
  }
  if (
    options.expectedTarget &&
    liveBridge.getActiveVersionId() !== options.expectedTarget.versionId
  ) {
    return {
      ok: false,
      error: "Builderversionen har bytts. Öppna versionen där förslaget skapades och försök igen.",
    };
  }
  const promptSource = resolveOpenClawPreparedPromptSource({
    editEnabled: readOpenClawPowers().any,
    preparedFill: { target: OPENCLAW_BUILDER_CHAT_TARGET, value: text },
    message: text,
    hasAttachments: false,
  });
  try {
    // Den registrerade buildern är redan verifierad mot förslagets version.
    // Låt den vanliga sendMessage-vägen sätta bas + latest-known så dess
    // befintliga stale-base-grind fortsätter gälla.
    options.onDispatch?.();
    const outcome = await liveBridge.sendMessage(text, promptSource || options.buildOrder || options.onAccepted ? {
      ...(promptSource && { promptSource }),
      ...(options.buildOrder && { buildOrder: options.buildOrder }),
      ...(options.onAccepted && { onTurnAccepted: options.onAccepted }),
    } : undefined);
    return { ok: true, outcome };
  } catch {
    return {
      ok: false,
      error: "Utskicket till buildern misslyckades. Förslaget har inte markerats som startat.",
    };
  } finally {
    const live = useOpenClawStore.getState();
    if (live.preparedFill?.value === text) live.setPreparedFill(null);
  }
}
