/**
 * One customer question in the library lab: Alina's rounds against the
 * gateway with client-supplied tools, the tool calls executed by the app.
 *
 * Round 1 sends the system prompt (only in a new conversation) and the
 * question. Every later round sends ONLY the tool results: the gateway keeps
 * the transcript under the conversation's `user` key, so re-sending history
 * would duplicate it. Every tool call gets a result, because the gateway needs
 * one per call. `LIBRARY_LIMITS` caps rounds and tool calls; at a cap the
 * outstanding calls get a "not run" result with a short notice and the next
 * round asks for the final answer (`tool_choice: "none"`).
 */
import {
  LIBRARY_LIMITS,
  type LibraryTurnEvent,
  type LibraryLane,
  type LibraryUsage,
} from "./contract";
import { LibraryClientError } from "./library-client.server";
import {
  LIBRARY_LANE_MODELS,
  postLibraryGatewayTurn,
  type LibraryGatewayMessage,
  type LibraryToolCall,
} from "./library-gateway.server";
import { buildLibraryQuestionMessage, buildLibrarySystemPrompt } from "./library-prompt";
import {
  LIBRARY_USAGE_WORKLOAD,
  PREPARATION_USAGE_WORKLOAD,
  libraryRoundTokens,
  recordLibraryUsageRound,
} from "./library-usage.server";
import type { LibraryFunctionTool, LibraryToolProvider, LibraryToolResult } from "./tool-provider";

const TOOL_CONCURRENCY = 4;
const TRACE_ARGS_MAX_CHARS = 4_000;

export const LIBRARY_BUDGET_NOTICE =
  "[Gräns] Uppslagen för den här frågan är slut. Svara kunden nu utifrån det du redan har, utan fler verktygsanrop.";
const NOT_RUN = { error: "Inte utfört: uppslagen för den här frågan är slut." };
const EMPTY_ANSWER = "Jag har inget mer att lägga till just nu. Fråga gärna igen.";
const UNFINISHED_ANSWER = "Jag hann inte bli klar med uppslagen. Fråga gärna igen, lite smalare.";
const FAILED_ANSWER = "Något gick fel i uppslagen. Försök igen.";
const ABORTED_ANSWER = "Frågan avbröts.";

export interface RunLibraryTurnInput {
  question: string;
  project?: string | null;
  lane: LibraryLane;
  /** The gateway conversation key (`alina-<hash>`). */
  sessionUser: string;
  /** True for the first question of a conversation: only then is the system prompt sent. */
  isNewSession: boolean;
  providers: LibraryToolProvider[];
  signal: AbortSignal;
  emit: (event: LibraryTurnEvent) => void;
  userName?: string | null;
  /** The admin who asked, for the usage journal. */
  userId?: string | null;
  /** True when the sketch tools are offered this question. */
  sketchTools?: boolean;
  /**
   * Where the question comes from. Default: the admin lab. `preparation`: a
   * customer's own project before the first build (L5c PR N): its own cost
   * workload with the project in the row, and a reminder that Alina only
   * proposes there.
   */
  surface?: LibraryTurnSurface;
}

export type LibraryTurnSurface =
  | { kind: "lab" }
  | { kind: "preparation"; projectId: string; preparationRevision: number | null };

export type LibraryTurnOutcome = { ok: true; usage: LibraryUsage } | { ok: false; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return JSON.stringify({ error: "Resultatet gick inte att läsa." });
  }
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function mapJson(value: Json, visit: (value: Json, key: string | null) => Json, key: string | null = null): Json {
  const mapped = visit(value, key);
  if (Array.isArray(mapped)) return mapped.map((entry) => mapJson(entry, visit, null));
  if (mapped && typeof mapped === "object") {
    return Object.fromEntries(Object.entries(mapped).map(([childKey, child]) => [childKey, mapJson(child, visit, childKey)]));
  }
  return mapped;
}

function trimFileContents(value: Json, cap: number): Json {
  return mapJson(value, (node, key) =>
    key === "content" && typeof node === "string" && node.length > cap
      ? `${node.slice(0, cap)}\n… [avkortat: ${cap} av ${node.length} tecken]`
      : node);
}

function trimArrays(value: Json, keep: number): Json {
  return mapJson(value, (node) =>
    Array.isArray(node) && node.length > keep
      ? [...node.slice(0, keep), `[avkortat: ${keep} av ${node.length} poster visas]`]
      : node);
}

function trimStrings(value: Json, cap: number): Json {
  return mapJson(value, (node) => (typeof node === "string" && node.length > cap ? `${node.slice(0, cap)}…` : node));
}

/**
 * A tool result as the text handed back to the model, at most `maxChars`.
 * Long file contents go first, then long lists, then long strings; a clear
 * `[avkortat: …]` note ends a shortened result.
 */
export function truncateToolResult(value: unknown, maxChars: number): { text: string; truncated: boolean } {
  const full = safeStringify(value);
  if (full.length <= maxChars) return { text: full, truncated: false };
  const note =
    `\n[avkortat: svaret var ${full.length} tecken och har kortats till högst ${maxChars}. ` +
    "Långa filinnehåll och listor är förkortade; be om färre poster eller läs en post i taget.]";
  const budget = Math.max(0, maxChars - note.length);
  const original = JSON.parse(full) as Json;
  const fits = (candidate: Json) => {
    const text = JSON.stringify(candidate);
    return text.length <= budget ? text : null;
  };
  let last: Json = original;
  for (const cap of [4_000, 2_000, 1_000, 400, 120]) {
    last = trimFileContents(original, cap);
    const text = fits(last);
    if (text) return { text: text + note, truncated: true };
  }
  const contentsTrimmed = last;
  for (const keep of [20, 10, 5, 3, 1]) {
    last = trimArrays(contentsTrimmed, keep);
    const text = fits(last);
    if (text) return { text: text + note, truncated: true };
  }
  const arraysTrimmed = last;
  for (const cap of [500, 200, 80]) {
    last = trimStrings(arraysTrimmed, cap);
    const text = fits(last);
    if (text) return { text: text + note, truncated: true };
  }
  return { text: JSON.stringify(last).slice(0, budget) + note, truncated: true };
}

function parseArguments(raw: string): Record<string, unknown> | null {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function traceArgs(parsed: Record<string, unknown> | null, raw: string): unknown {
  const text = parsed ? safeStringify(parsed) : raw;
  if (text.length <= TRACE_ARGS_MAX_CHARS) return parsed ?? raw;
  return { truncated: true, preview: text.slice(0, TRACE_ARGS_MAX_CHARS) };
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof LibraryClientError && error.kind === "aborted");
}

async function collectTools(providers: LibraryToolProvider[], signal: AbortSignal) {
  const tools: LibraryFunctionTool[] = [];
  const owners = new Map<string, LibraryToolProvider>();
  const listed = await Promise.allSettled(providers.map((provider) => provider.tools()));
  listed.forEach((result, index) => {
    const provider = providers[index];
    if (result.status === "rejected") {
      if (isAbort(result.reason, signal)) throw result.reason;
      console.warn(`[alina-library/loop] provider ${provider.id} offered no tools:`, result.reason instanceof Error ? result.reason.message : "unknown");
      return;
    }
    for (const tool of result.value) {
      if (owners.has(tool.function.name)) {
        console.warn(`[alina-library/loop] duplicate tool ${tool.function.name} from ${provider.id} skipped`);
        continue;
      }
      owners.set(tool.function.name, provider);
      tools.push(tool);
    }
  });
  return { tools, owners };
}

export async function runLibraryTurn(input: RunLibraryTurnInput): Promise<LibraryTurnOutcome> {
  const started = Date.now();
  const { signal, emit } = input;
  const usage: LibraryUsage = {
    lane: input.lane,
    rounds: 0,
    toolCalls: 0,
    promptTokens: 0,
    completionTokens: 0,
    ms: 0,
  };
  const fail = (message: string): LibraryTurnOutcome => {
    emit({ type: "error", message });
    return { ok: false, message };
  };
  const finish = (text: string): LibraryTurnOutcome => {
    emit({ type: "answer", text });
    usage.ms = Date.now() - started;
    emit({ type: "done", usage: { ...usage } });
    return { ok: true, usage: { ...usage } };
  };

  try {
    const { tools, owners } = await collectTools(input.providers, signal);

    const executeCall = async (call: LibraryToolCall, round: number): Promise<string> => {
      const callStarted = Date.now();
      const parsed = parseArguments(call.arguments);
      const provider = owners.get(call.name);
      let result: LibraryToolResult;
      if (!parsed) {
        result = {
          ok: false,
          value: { error: "Argumenten var inte ett giltigt JSON-objekt. Skicka argumenten som ett JSON-objekt." },
          summary: "Ogiltiga argument",
        };
      } else if (!provider) {
        result = {
          ok: false,
          value: { error: `Okänt verktyg: ${call.name}. Använd bara verktygen du har fått.` },
          summary: `Okänt verktyg ${call.name}`,
        };
      } else {
        try {
          result = await provider.run(call.name, parsed, { signal, emit });
        } catch (error) {
          if (isAbort(error, signal)) throw error;
          console.warn(`[alina-library/loop] ${call.name} failed:`, error instanceof Error ? error.message : "unknown");
          result = { ok: false, value: { error: "Uppslaget misslyckades." }, summary: "Fel: uppslaget misslyckades" };
        }
      }
      const full = safeStringify(result.value);
      const { text, truncated } = truncateToolResult(result.value, LIBRARY_LIMITS.maxToolResultChars);
      emit({
        type: "trace",
        event: {
          round,
          tool: call.name,
          args: traceArgs(parsed, call.arguments),
          ok: result.ok,
          ms: Date.now() - callStarted,
          bytes: new TextEncoder().encode(full).byteLength,
          truncated,
          summary: result.summary,
        },
      });
      return text;
    };

    const preparation = input.surface?.kind === "preparation" ? input.surface : null;
    const roundUsage = preparation
      ? {
          workload: PREPARATION_USAGE_WORKLOAD,
          projectId: preparation.projectId,
          preparationRevision: preparation.preparationRevision,
        }
      : { workload: LIBRARY_USAGE_WORKLOAD };
    let messages: LibraryGatewayMessage[] = [
      ...(input.isNewSession
        ? [{ role: "system" as const, content: buildLibrarySystemPrompt({ userName: input.userName, preparation: Boolean(preparation) }) }]
        : []),
      {
        role: "user",
        content: buildLibraryQuestionMessage({
          question: input.question,
          project: input.project,
          sketchTools: input.sketchTools,
          preparation: Boolean(preparation),
        }),
      },
    ];
    let forced = false;

    for (let round = 1; ; round += 1) {
      emit({ type: "round", round });
      const result = await postLibraryGatewayTurn({
        lane: input.lane,
        sessionUser: input.sessionUser,
        messages,
        tools,
        toolChoice: forced ? "none" : "auto",
        signal,
      });
      usage.rounds = round;
      recordLibraryUsageRound({
        lane: input.lane,
        model: LIBRARY_LANE_MODELS[input.lane],
        usage: result.ok ? result.usage : null,
        durationMs: result.ms,
        ok: result.ok,
        errorCode: result.ok ? null : result.error,
        userId: input.userId ?? null,
        conversationId: input.sessionUser,
        round,
        toolCalls: result.ok ? result.toolCalls.length : 0,
        ...roundUsage,
      });
      if (!result.ok) return fail(result.message);
      const tokens = libraryRoundTokens(result.usage);
      usage.promptTokens += tokens.prompt;
      usage.completionTokens += tokens.completion;

      const calls = result.toolCalls;
      if (calls.length === 0) return finish(result.text.trim() || EMPTY_ANSWER);
      if (forced && round >= LIBRARY_LIMITS.maxRounds) {
        // The model kept calling tools after the final round; nothing more may be sent.
        // The gateway's transcript now ends in calls without results, so the conversation ends here.
        console.warn(`[alina-library/loop] ${calls.length} tool calls after the last round were left unanswered`);
        emit({ type: "session", session: null });
        return finish(result.text.trim() || UNFINISHED_ANSWER);
      }

      const budget = forced ? 0 : Math.max(0, LIBRARY_LIMITS.maxToolCalls - usage.toolCalls);
      const runnable = calls.slice(0, budget);
      const contents = await mapLimited(runnable, TOOL_CONCURRENCY, (call) => executeCall(call, round));
      usage.toolCalls += runnable.length;
      const skipped = calls.length - runnable.length;

      forced =
        forced ||
        skipped > 0 ||
        usage.toolCalls >= LIBRARY_LIMITS.maxToolCalls ||
        round + 1 >= LIBRARY_LIMITS.maxRounds;
      messages = calls.map((call, index) => ({
        role: "tool" as const,
        tool_call_id: call.id,
        content: index < runnable.length ? contents[index] : JSON.stringify(NOT_RUN),
      }));
      if (forced) {
        const last = messages[messages.length - 1];
        if (last.role === "tool") last.content = `${last.content}\n${LIBRARY_BUDGET_NOTICE}`;
      }
    }
  } catch (error) {
    if (isAbort(error, signal)) return fail(ABORTED_ANSWER);
    console.error("[alina-library/loop] turn failed:", error instanceof Error ? error.message : "unknown");
    return fail(FAILED_ANSWER);
  }
}
