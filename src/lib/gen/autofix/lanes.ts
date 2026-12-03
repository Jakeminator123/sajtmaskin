/**
 * Lane contracts for all fixer surfaces.
 *
 * These contracts describe where a fixer lane runs, what it receives, and
 * what it is allowed to mutate. `FixEntry.lane` should always map to one of
 * these contracts so telemetry can be filtered by lane.
 */

export type FixLane =
  | "mechanical"
  | "static_gate"
  | "llm_repair"
  | "stream_suspense"
  | "post_merge"
  | "server_repair";

export interface FixLaneContract {
  trigger: string;
  input: string;
  output: string;
  mutates: string;
}

const FIXER_DEFAULT_LANE: Record<string, FixLane> = {
  "llm-syntax-fixer": "llm_repair",
  "llm-verifier-fixer": "llm_repair",
  "llm-server-repair": "server_repair",
  "verifier-pass": "static_gate",
  "syntax-validator": "static_gate",
  "jsx-checker": "static_gate",
  "dep-completer": "static_gate",
  "dep-version-validator": "static_gate",
  "type-only-module-default-import-fixer": "post_merge",
};

export function resolveFixLane(params: {
  fixer: string;
  lane?: FixLane;
  fallbackLane: FixLane;
}): FixLane {
  return params.lane ?? FIXER_DEFAULT_LANE[params.fixer] ?? params.fallbackLane;
}
