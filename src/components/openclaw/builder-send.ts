/**
 * Skicka en order från ett agentkort till buildern genom bryggan
 * (`builder-bridge.ts`): samma inlindade `sendMessage` som Skicka-knappen.
 * Delas av agentkorten i `OpenClawMessage.tsx` och av komponentförslagen.
 */
import { filterBuildOrderSourceImages, type AgentBuildOrder } from "@/lib/openclaw/agent-build-order";
import { getBuilderBridge, waitForBuilderSend } from "@/lib/openclaw/builder-bridge";
import type { OpenClawBuilderTarget } from "@/lib/openclaw/builder-target";
import { readOpenClawPowers, useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { OPENCLAW_BUILDER_CHAT_TARGET, resolveOpenClawPreparedPromptSource } from "@/lib/openclaw/prepared-prompt";
import { carriedSourceImageAttachments, carriedSourceImagesForAgentOrder, chosenCarriedSourceImageUrls, sourceImageTextFilter } from "@/lib/openclaw/source-page";
import type { SendMessageOutcome } from "@/lib/hooks/chat/types";
import { BUILD_CONTINUES_AFTER_LEAVING } from "@/lib/builder/chat-collapse-status";
import { UNCONFIRMED_REGISTER_ADDRESS_MESSAGE, UNCONFIRMED_REGISTER_ADDRESS_REASON } from "@/lib/hooks/chat/build-request";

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
      // Same words as the builder's toast, from the guard's one source.
      if (outcome.reason === UNCONFIRMED_REGISTER_ADDRESS_REASON) return UNCONFIRMED_REGISTER_ADDRESS_MESSAGE;
      return `Buildern tog inte emot bygget (${outcome.reason}).`;
    case "aborted":
      // H24: the builder letting go (chat switch, Hem, a closed builder) does
      // not stop a build it has taken; only Avbryt or a server stop does.
      if (accepted && outcome.by === "client" && !outcome.stoppedByCustomer) return BUILD_CONTINUES_AFTER_LEAVING;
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
    /**
     * `false` for an order that installs a chosen catalog block: a picture the
     * customer saved from a read page waits for an ordinary build instead.
     */
    carrySourceImages?: boolean;
    sourceImageUrls?: readonly string[];
  } = {},
): Promise<{ ok: true; outcome: SendMessageOutcome } | { ok: false; error: string }> {
  const { preparedFill, scopeKey } = useOpenClawStore.getState();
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
  // Pictures the customer saved from a read page ride along as attachments:
  // the agent's order is text, and the engine can only embed what it is handed.
  // An order about something else gets none, and the pictures keep waiting.
  // A picture the customer ticked «Använd i nästa bygge» counts as chosen.
  const waiting = useOpenClawStore.getState().carriedSourceImages;
  const carried = options.carrySourceImages === false
    ? [] : carriedSourceImagesForAgentOrder(
      [options.buildOrder?.originalCustomerPrompt, text].filter(Boolean).join("\n"),
      waiting,
      [...(options.sourceImageUrls ?? []), ...chosenCarriedSourceImageUrls(waiting)],
    );
  const attachments = carriedSourceImageAttachments(carried);
  const filter = sourceImageTextFilter(waiting, carried, options.sourceImageUrls);
  const message = filter.filterText(text);
  const buildOrder = filterBuildOrderSourceImages(options.buildOrder, filter);
  const promptSource = resolveOpenClawPreparedPromptSource({
    editEnabled: readOpenClawPowers().any,
    preparedFill: { target: OPENCLAW_BUILDER_CHAT_TARGET, value: text },
    message,
    hasAttachments: attachments.length > 0,
  });
  const onTurnAccepted = attachments.length > 0 || options.onAccepted ? () => {
    // The builder has the turn: the pictures are delivered and wait no longer.
    useOpenClawStore.getState().dropCarriedSourceImages(carried.map((image) => image.url));
    options.onAccepted?.();
  } : undefined;
  try {
    // Den registrerade buildern är redan verifierad mot förslagets version.
    // Låt den vanliga sendMessage-vägen sätta bas + latest-known så dess
    // befintliga stale-base-grind fortsätter gälla.
    options.onDispatch?.();
    // Every send from here is Alina's text (her cards and proposals), so it
    // carries `agentAuthored` also when pictures drop `promptSource` and no
    // order resolved (B9: the register-address guard must see the turn).
    const outcome = await liveBridge.sendMessage(message, {
      agentAuthored: true,
      ...(promptSource && { promptSource }),
      ...(buildOrder && { buildOrder }),
      ...(attachments.length > 0 && { attachments }),
      ...(onTurnAccepted && { onTurnAccepted }),
    });
    return { ok: true, outcome };
  } catch {
    return {
      ok: false,
      error: "Utskicket till buildern misslyckades. Förslaget har inte markerats som startat.",
    };
  } finally {
    const live = useOpenClawStore.getState();
    if (preparedFill?.target === OPENCLAW_BUILDER_CHAT_TARGET && preparedFill.value === text &&
        live.scopeKey === scopeKey && live.preparedFill === preparedFill) live.setPreparedFill(null);
  }
}
