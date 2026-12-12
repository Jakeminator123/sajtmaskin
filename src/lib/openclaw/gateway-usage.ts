import { recordLlmUsage } from "@/lib/observability/llm-usage";
import { OPENCLAW_LANE_PRICE_MODELS, type OpenClawModelRoute } from "./model-routing";

/**
 * Alina's turns in `llm_usage` (H04). The gateway sends a trailing usage chunk
 * (`choices: []`) before `[DONE]` when the request asks for
 * `stream_options.include_usage`; OpenClaw 2026.10.34 does this in
 * `dist/openai-http-*.mjs`. A turn without that chunk (stopped, failed or cut
 * off) is still written, with lane and outcome, so turns per lane can be
 * counted even where tokens are missing.
 */

export type OpenClawStreamEnd = "done" | "closed" | "cancelled" | "error";

export interface OpenClawStreamObservation {
  usage: Record<string, unknown> | null;
  sawDone: boolean;
  sawError: boolean;
  end: OpenClawStreamEnd;
}

const MAX_PENDING_LINE_CHARS = 1_000_000;

/**
 * Pass the gateway's SSE bytes through unchanged while reading its usage chunk
 * and end marker. `onSettled` runs once: when the stream ends or fails, the
 * reader cancels it, or `signal` aborts (a disconnected client may stop pulling
 * without cancelling this stream).
 */
export function observeOpenClawGatewayStream(
  body: ReadableStream<Uint8Array>,
  onSettled: (observation: OpenClawStreamObservation) => void,
  signal?: AbortSignal,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let usage: Record<string, unknown> | null = null;
  let sawDone = false;
  let sawError = false;
  let settled = false;

  const readLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const payload = trimmed.slice(5).trim();
    if (payload === "[DONE]") {
      sawDone = true;
      return;
    }
    if (!payload.includes('"usage"') && !payload.includes('"error"')) return;
    try {
      const json = JSON.parse(payload) as { usage?: unknown; error?: unknown };
      if (json.usage && typeof json.usage === "object") {
        usage = json.usage as Record<string, unknown>;
      }
      if (json.error) sawError = true;
    } catch {
      // Not every data line is JSON; the client parser skips those too.
    }
  };
  const scan = (text: string) => {
    pending += text;
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) readLine(line);
    if (pending.length > MAX_PENDING_LINE_CHARS) pending = "";
  };
  const onAbort = () => settle("cancelled");
  const settle = (end: OpenClawStreamEnd) => {
    if (settled) return;
    settled = true;
    signal?.removeEventListener("abort", onAbort);
    onSettled({ usage, sawDone, sawError, end });
  };
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) {
          scan(decoder.decode());
          if (pending) readLine(pending);
          settle(sawDone ? "done" : "closed");
          controller.close();
          return;
        }
        scan(decoder.decode(value, { stream: true }));
        controller.enqueue(value);
      } catch (error) {
        settle("error");
        controller.error(error);
      }
    },
    async cancel(reason) {
      settle("cancelled");
      await reader.cancel(reason);
    },
  });
}

function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * The gateway's usage chunk leaves cache writes out of `prompt_tokens`.
 *
 * OpenClaw 2026.10.34 builds the chunk in `toOpenAiChatCompletionsUsage`
 * (`dist/usage-*.mjs`): `prompt_tokens = input + cacheRead`, with no
 * `cacheWrite`, while `total_tokens` keeps the provider's full total. Its
 * OpenAI Responses mapping (`@openclaw/ai`, `mapResponsesTerminalUsage`) puts
 * every cache-written prompt token in `cacheWrite`, so a turn whose context is
 * written to the cache reported a small fixed input (69 tokens in all 51 turns
 * of the 30 builds on 2026-12-09) although Alina read whole files.
 *
 * The missing part is `total_tokens - prompt_tokens - completion_tokens`. It is
 * added back to the input and named as cache writes, the convention
 * `normalizeUsage` and `calculateModelCost` share (input is the total, cache
 * reads and writes are parts of it). Usage that already accounts for its total,
 * or already names its cache writes, is returned unchanged.
 */
export function restoreGatewayCacheWrites(
  usage: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!usage) return null;
  const prompt = tokenCount(usage.prompt_tokens);
  const completion = tokenCount(usage.completion_tokens);
  const total = tokenCount(usage.total_tokens);
  if (prompt === null || completion === null || total === null) return usage;
  const missing = total - prompt - completion;
  if (missing <= 0) return usage;
  const details =
    usage.prompt_tokens_details && typeof usage.prompt_tokens_details === "object"
      ? (usage.prompt_tokens_details as Record<string, unknown>)
      : {};
  if (tokenCount(details.cache_write_tokens) !== null) return usage;
  return {
    ...usage,
    prompt_tokens: prompt + missing,
    prompt_tokens_details: { ...details, cache_write_tokens: missing },
  };
}

export interface OpenClawChatTurn {
  route: OpenClawModelRoute;
  /** The signed-in `users.id`, or `guest:<sessionId>` (the tenant layer's form) for a guest with a session. */
  userId: string | null;
  guest: boolean;
  /** True only when the turn went to the gateway's Fast route, which the gateway confirms before streaming. */
  fastMode: boolean;
  startedAt: number;
  /** H23: how much of the site's code the turn carried (`small_site_full` = the whole code, automatically; otherwise the code context mode). */
  codeContext?: string;
  /**
   * K2 (SM-171): what the route verified the turn belongs to. `chatId` and
   * `projectId` come from the ownership-checked builder chat; `sessionId` is
   * the visitor's session cookie id.
   */
  sessionId?: string | null;
  chatId?: string | null;
  projectId?: string | null;
  /**
   * The open version. Written to `meta.versionId`, never to the `version_id`
   * column: generation billing charges every `llm_usage` row with the
   * version's id (`buildGenerationQuote`), and Alina's turns are free for the
   * customer.
   */
  versionId?: string | null;
  /** Alina's gateway conversation key (the hashed `user` field), when the turn sent one. */
  conversationId?: string | null;
  /**
   * A turn on the builder's voice track (`alinaVoice`), written as
   * `meta.voice`. Since 2026-12-12 a voice turn can run on any lane, so the
   * agent id alone no longer tells voice from text.
   */
  voice?: boolean;
  /** Set by the first record; later calls for the same turn are no-ops. */
  recorded?: boolean;
  /**
   * F30: what the call was for, when it is not a chat turn with Alina
   * (`openclaw_tips`, `openclaw_demo_chat`, `openclaw_demo_advice`).
   * Default `openclaw_chat`.
   */
  workload?: string;
}

/**
 * K6 (SM-174): the tier a turn ran on, for `recordLlmUsage({ serviceTier })`.
 *
 * A turn on the Fast route asked OpenAI for `priority`, and the gateway
 * confirms that route (`x-sajtmaskin-fast-mode: 1`) before the app streams the
 * answer. The standard route sends the tier set on Render
 * (`OPENAI_SERVICE_TIER`, `infra/openclaw/generate-config.mjs`), which the app
 * cannot see, and the gateway's usage chunk names no tier, so that turn stays
 * unknown rather than being guessed as standard.
 */
export function openClawTurnServiceTier(turn: Pick<OpenClawChatTurn, "fastMode">): string | null {
  return turn.fastMode ? "priority" : null;
}

/**
 * One `llm_usage` row per Alina turn; the first outcome recorded wins.
 * `model` is the gateway agent the app chose (`openclaw:<agent>`); the provider
 * model behind each lane is set on the Render service. H23: the tokens are
 * priced as the lane's default model (`OPENCLAW_LANE_PRICE_MODELS`), so the
 * row carries a cost, and `meta.routeReason` names the rule that chose the
 * lane. A Fast turn is priced at Fast (`openClawTurnServiceTier`); the row
 * carries the turn's chat, session and owner (guests as `guest:<sessionId>`).
 * The row is our own cost only: it has no `version_id`, so no generation
 * billing reads it. Recording never throws into the turn: a failure is logged
 * and the answer streams on.
 */
export function recordOpenClawChatTurn(
  turn: OpenClawChatTurn,
  result: {
    ok: boolean;
    errorCode?: string | null;
    observation?: OpenClawStreamObservation;
    /** The usage of a non-streamed answer (`stream: false`), read from its JSON. */
    usage?: Record<string, unknown> | null;
  },
): void {
  if (turn.recorded) return;
  turn.recorded = true;
  try {
    const observation = result.observation;
    const usage = observation?.usage ?? result.usage ?? null;
    const priceModel = OPENCLAW_LANE_PRICE_MODELS[turn.route.lane];
    const gatewayTotal = tokenCount(usage?.total_tokens);
    const serviceTier = openClawTurnServiceTier(turn);
    recordLlmUsage({
      phase: "openclaw",
      workload: turn.workload ?? "openclaw_chat",
      model: turn.route.model,
      priceModel,
      usage: restoreGatewayCacheWrites(usage) ?? undefined,
      retainWithoutTokens: true,
      // F30: our own cost, marked like the shadow rows (`meta.customerBillable`,
      // `meta.costStatus: "unknown"` without tokens or price; no `version_id`).
      customerBillable: false,
      userId: turn.userId,
      // No `versionId`: see `OpenClawChatTurn.versionId`.
      chatId: turn.chatId ?? null,
      sessionId: turn.sessionId ?? null,
      serviceTier,
      durationMs: Date.now() - turn.startedAt,
      ok: result.ok,
      errorCode: result.errorCode ?? null,
      meta: {
        lane: turn.route.lane,
        agentId: turn.route.agentId,
        routeReason: turn.route.reason,
        priceModel,
        guest: turn.guest,
        fastMode: turn.fastMode,
        ...(serviceTier && { serviceTierSource: "fast_route" }),
        ...(turn.projectId && { projectId: turn.projectId }),
        ...(turn.versionId && { versionId: turn.versionId }),
        ...(turn.conversationId && { conversationId: turn.conversationId }),
        ...(turn.voice && { voice: true }),
        usageReported: Boolean(usage),
        // The gateway's own total, kept so the restored input can be checked.
        ...(gatewayTotal !== null && { gatewayTotalTokens: gatewayTotal }),
        ...(turn.codeContext && { codeContext: turn.codeContext }),
        ...(observation && { streamEnd: observation.end }),
      },
    });
  } catch (error) {
    console.warn(
      "[openclaw/usage] Kunde inte logga Alinas tur:",
      error instanceof Error ? error.message : error,
    );
  }
}

/** The `usage` object of a non-streamed gateway answer, if it has one. */
export function gatewayJsonUsage(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== "object") return null;
  const usage = (payload as { usage?: unknown }).usage;
  return usage && typeof usage === "object" && !Array.isArray(usage) ? (usage as Record<string, unknown>) : null;
}

/** Record a streamed turn once its observation settles. */
export function recordObservedOpenClawChatTurn(
  turn: OpenClawChatTurn,
  observation: OpenClawStreamObservation,
  aborted: boolean,
): void {
  const failed = observation.sawError || (observation.end === "error" && !aborted);
  recordOpenClawChatTurn(turn, {
    ok: !failed,
    errorCode: observation.sawError ? "gateway_error" : failed ? "stream_error" : null,
    observation,
  });
}
