export {
  writeCreateChatLock,
  clearCreateChatLock,
  getActiveCreateChatLock,
  updateCreateChatLockChatId,
} from "./helpers-create-chat-lock";
export { hashString, buildCreateChatKey } from "./helpers-create-chat-key";

export { mergeStreamingText } from "./helpers-streaming-text";

export {
  initStreamStats,
  recordStreamText,
  recordStreamParts,
  finalizeStreamStats,
} from "./helpers-stream-stats";

export { appendAttachmentPrompt } from "./helpers-attachments";

export {
  coerceUiParts,
  mergeUiParts,
  appendToolPartToMessage,
} from "./helpers-ui-parts";

export {
  coerceIntegrationSignals,
  integrationSignalToToolPart,
} from "./helpers-integrations";

export {
  resolveDeepBriefModelInfoFields,
  resolveDeepBriefVisibilityFields,
  buildModelInfoSteps,
  appendModelInfoPart,
  buildPromptStrategySteps,
  appendPromptStrategyPart,
} from "./helpers-model-info";

export {
  buildApiErrorMessage,
  BuildCancelledError,
  CREATE_CHAT_CONNECTION_BROKEN_MESSAGE,
  GENERATION_IN_PROGRESS_MESSAGE,
  isBrokenStream,
  isBuildCancelled,
  isNetworkError,
  isAbortLikeError,
  isClientInitiatedAbort,
  isInsufficientCreditsRefusal,
  isSajtmaskinAuthRequired,
  isStreamStalled,
  StreamStalledError,
  buildStreamErrorMessage,
} from "./helpers-errors";

export { buildAutoFixPrompt } from "./helpers-autofix-prompt";
