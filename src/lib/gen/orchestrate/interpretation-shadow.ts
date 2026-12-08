/**
 * Shadow log for the matching switch's `shadow` mode (plan
 * docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord §5.9 and §7 S).
 *
 * In `shadow` today's path still decides. The caller computes what the
 * validated interpretation would have chosen and passes both id lists here;
 * the difference goes to the server log as `[interpretation] diff`. The log
 * carries catalog ids only, never customer text, so it is safe in production
 * logs and cheap to aggregate (≥ 30 builds per point before `interpretation`).
 */
import {
  getInterpretationMode,
  type InterpretationMode,
  type MatchPoint,
} from "@/lib/ai-models/load-manifest";

/** Where the interpretation came from (§5.5 `source`). */
export type InterpretationSource = "brief" | "intent" | "agent" | "fallback";

export type InterpretationDiff = {
  point: MatchPoint;
  source: InterpretationSource;
  /** Chosen today but not by the interpretation. */
  keywordOnly: string[];
  /** Chosen by the interpretation but not today. */
  interpretationOnly: string[];
  agreed: string[];
  same: boolean;
  /** Claims the validator dropped, as `<id>:<reason>`. */
  dropped: string[];
};

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

export function diffInterpretationIds(
  keyword: Iterable<string>,
  interpretation: Iterable<string>,
): Pick<InterpretationDiff, "keywordOnly" | "interpretationOnly" | "agreed" | "same"> {
  const today = new Set(keyword);
  const interpreted = new Set(interpretation);
  const keywordOnly = sortedUnique([...today].filter((id) => !interpreted.has(id)));
  const interpretationOnly = sortedUnique([...interpreted].filter((id) => !today.has(id)));
  const agreed = sortedUnique([...today].filter((id) => interpreted.has(id)));
  return {
    keywordOnly,
    interpretationOnly,
    agreed,
    same: keywordOnly.length === 0 && interpretationOnly.length === 0,
  };
}

/**
 * Log the diff when the point runs in `shadow`; otherwise do nothing and
 * return `null`. Pure apart from the injected logger and mode reader.
 */
export function logInterpretationShadowDiff(
  input: {
    point: MatchPoint;
    source: InterpretationSource;
    keyword: Iterable<string>;
    interpretation: Iterable<string>;
    dropped?: Iterable<string>;
  },
  deps: {
    mode?: (point: MatchPoint) => InterpretationMode;
    log?: (message: string, payload: InterpretationDiff) => void;
  } = {},
): InterpretationDiff | null {
  const mode = (deps.mode ?? getInterpretationMode)(input.point);
  if (mode !== "shadow") return null;
  const diff: InterpretationDiff = {
    point: input.point,
    source: input.source,
    ...diffInterpretationIds(input.keyword, input.interpretation),
    dropped: sortedUnique(input.dropped ?? []),
  };
  (deps.log ?? console.info)("[interpretation] diff", diff);
  return diff;
}
