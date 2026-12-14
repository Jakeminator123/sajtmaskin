import type { LibraryChatEvent } from "./contract";

/**
 * A function tool as the OpenClaw gateway's chat completions endpoint takes it
 * (the OpenAI "function" tool shape).
 */
export interface LibraryFunctionTool {
  type: "function";
  function: {
    name: string;
    description: string;
    /** JSON Schema of the arguments object. */
    parameters: Record<string, unknown>;
  };
}

export interface LibraryToolContext {
  signal: AbortSignal;
  /** Sends an event to the lab while the turn is running (proposals, directive, sketch). */
  emit(event: LibraryChatEvent): void;
}

export interface LibraryToolResult {
  ok: boolean;
  /** JSON-serialisable value handed back to the model. The loop truncates it. */
  value: unknown;
  /** One readable Swedish line for the trace, e.g. "12 träffar i @magicui". */
  summary: string;
}

/**
 * One source of tools for Alina's library turn. The loop asks every provider
 * for its tools, offers the union to the gateway and routes each call back to
 * the provider that owns the name. Tool names must be unique across providers.
 */
export interface LibraryToolProvider {
  id: string;
  tools(): Promise<LibraryFunctionTool[]>;
  run(
    name: string,
    args: Record<string, unknown>,
    context: LibraryToolContext,
  ): Promise<LibraryToolResult>;
}
