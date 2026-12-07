import { STREAM_RESPONSE_TIMEOUT_MS, STREAM_SILENCE_TIMEOUT_MS } from "@/lib/gen/defaults";
import { BUILDER_STREAM_PING_INTERVAL_MS } from "@/lib/gen/stream/builder-stream-contract";

export const CREATE_CHAT_LOCK_KEY = "sajtmaskin:createChatLock";
export const CREATE_CHAT_LOCK_TTL_MS = 2 * 60 * 1000;
export { STREAM_RESPONSE_TIMEOUT_MS, STREAM_SILENCE_TIMEOUT_MS };
/**
 * After the page was hidden, offline or frozen, a live stream proves itself
 * within one ping (buffered events arrive at once). A silent one is then
 * given up instead of waiting out a full silence window again.
 */
export const STREAM_RESUME_GRACE_MS = BUILDER_STREAM_PING_INTERVAL_MS + 5_000;
/** A timer this late means the page's JavaScript was suspended, not that the stream died. */
export const STREAM_TIMER_LATE_MS = 5_000;
