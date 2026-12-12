import { parseEnvFlag } from "@/lib/env-affirmative";
import type {
  OpenClawCodeContextMode,
  OpenClawRoutingIntent,
} from "./chat-context-policy";

export type OpenClawModelLane = "fast" | "balanced" | "strong";
export type OpenClawSurface = "chat" | "did" | "tips";

/**
 * H23: what the customer's turn asks of Alina (`decideOpenClawTurnNeed`).
 * `change` is a build, repair or quick-edit order; `review` an explicit review
 * or a bug hunt; `code` pasted code to analyze; `attachment` a turn with
 * pictures that ride along to the next build; `simple` everything else.
 */
export type OpenClawTurnNeed = "change" | "repair" | "review" | "code" | "attachment" | "simple";

export interface OpenClawModelRoute {
  lane: OpenClawModelLane;
  agentId: "alina-init" | "sajtagenten" | "sajtagenten-balanced" | "sajtagenten-fast";
  model: "openclaw:alina-init" | "openclaw:sajtagenten" | "openclaw:sajtagenten-balanced" | "openclaw:sajtagenten-fast";
  reason: string;
}

export const ALINA_INIT_ROUTE: OpenClawModelRoute = {
  lane: "strong",
  agentId: "alina-init",
  model: "openclaw:alina-init",
  reason: "alina_profile",
};

export const OPENCLAW_STRONG_ROUTE: OpenClawModelRoute = {
  lane: "strong",
  agentId: "sajtagenten",
  model: "openclaw:sajtagenten",
  reason: "strong_default",
};

/**
 * H23: the provider model behind each lane by default
 * (`infra/openclaw/generate-config.mjs`, locked by a parity test). The app
 * cannot see Render's `OPENCLAW_MODEL_*` overrides, so an Alina turn's cost in
 * `llm_usage` is priced against these and is an estimate when Render differs.
 */
export const OPENCLAW_LANE_PRICE_MODELS: Readonly<Record<OpenClawModelLane, string>> = {
  strong: "gpt-6.2-astra",
  balanced: "gpt-6.2-sol",
  fast: "gpt-6.2-sol",
};

const ROUTES: Record<OpenClawModelLane, Omit<OpenClawModelRoute, "reason">> = {
  fast: {
    lane: "fast",
    agentId: "sajtagenten-fast",
    model: "openclaw:sajtagenten-fast",
  },
  balanced: {
    lane: "balanced",
    agentId: "sajtagenten-balanced",
    model: "openclaw:sajtagenten-balanced",
  },
  strong: {
    lane: "strong",
    agentId: "sajtagenten",
    model: "openclaw:sajtagenten",
  },
};

function route(lane: OpenClawModelLane, reason: string): OpenClawModelRoute {
  return { ...ROUTES[lane], reason };
}

/**
 * Signed-out visitors always get the light lane (H04, owner decision
 * 2026-12-06), whatever the question and whether routing is on. Review, debug
 * and the stronger lanes need a signed-in account.
 */
export const OPENCLAW_GUEST_ROUTE: OpenClawModelRoute = route("fast", "guest");

/**
 * The balanced-lane reason that is a short question with only the file list.
 * Not `light_context`: that turn carries the page's code (#2112 F1).
 */
const FAST_BALANCED_REASONS: ReadonlySet<string> = new Set(["manifest_context"]);

/**
 * OpenAI Fast (the chat's opt-in, `/v1/chat/completions/fast`) is for
 * questions and small talk (Jakob 2026-12-10; the coordinator's option B after
 * #2109 F1). Allowed on the light lane and on a balanced turn that only
 * carries the file manifest, which is every short question in a chat with a
 * version. Never on the strong lane (build, change with powers, repair,
 * review, bug hunt, debug, pasted code, «read the code»), on the voice track
 * (the chat route never sends a voice turn on Fast), while routing is off, when code rides along (the page's excerpt on
 * `light_context`, or the whole code: a small site's code is attached
 * automatically), on a round with a lookup (files, web, register, domain,
 * block source) or on a turn with an attachment, with or without powers
 * (#2112 F2). Only the tier changes: the route and its model stay as chosen.
 * Fast costs about twice the standard price.
 */
export function openClawRouteAllowsFast(
  route: OpenClawModelRoute,
  turn: { fullCode: boolean; lookup: boolean; attachment: boolean },
): boolean {
  if (turn.fullCode || turn.lookup || turn.attachment) return false;
  return route.lane === "fast" || (route.lane === "balanced" && FAST_BALANCED_REASONS.has(route.reason));
}

const LANE_RANK: Readonly<Record<OpenClawModelLane, number>> = { fast: 0, balanced: 1, strong: 2 };

/**
 * Röstspåret i byggaren (`alinaVoice`). Ägarbeslut 2026-12-12: frågor om
 * problem och kod får den dyra modellen, vardagligt tal ska gå snabbt.
 * `chatRoute` är textchattens spår för samma tur och är golvet: rösten hamnar
 * aldrig lägre, utom småprat. I den ordningen:
 *
 * 1. textchattens starka spår, eller ett problem (problemord eller öppna fynd,
 *    `turn.problem`): Alinas egen profil `alina-init`, som har
 *    byggvägledningen och samtalsminnet;
 * 2. småprat (hälsning, tack, medhåll, beröm, `turn.smallTalk`) utan kod,
 *    uppslag eller bilaga (`openClawRouteAllowsFast`): snabbspåret;
 * 3. allt annat: textchattens spår, men minst mellanspåret, så en fråga som
 *    inte är småprat aldrig går snabbt.
 *
 * Klassningen (`turn.problem`, `turn.smallTalk`) görs i
 * `resolveAlinaVoiceChatRoute`. Personan och talformatet kommer från appens
 * systemprompt i varje tur, så Alina låter likadant på alla spår.
 */
export function resolveAlinaVoiceRoute(
  chatRoute: OpenClawModelRoute,
  turn: { fullCode: boolean; lookup: boolean; attachment: boolean; problem: boolean; smallTalk: boolean },
): OpenClawModelRoute {
  if (chatRoute.lane === "strong") return { ...ALINA_INIT_ROUTE, reason: chatRoute.reason };
  if (turn.problem) return { ...ALINA_INIT_ROUTE, reason: "voice_problem" };
  if (turn.smallTalk && openClawRouteAllowsFast(chatRoute, turn)) return route("fast", "voice_small_talk");
  if (LANE_RANK[chatRoute.lane] < LANE_RANK.balanced) return route("balanced", "voice_not_small_talk");
  return chatRoute;
}

/** Spårens ordning, lägst först (för röstspårets golv och dess test). */
export function openClawLaneRank(lane: OpenClawModelLane): number {
  return LANE_RANK[lane];
}

let warnedUnknownRoutingFlag = false;

/**
 * H23: `OPENCLAW_MODEL_ROUTING_ENABLED`. Only an on-value (1, true, yes, on;
 * any case) turns routing on. Missing or off keeps routing off, which sends
 * every signed-in turn to the strong lane, as before. A value that is neither
 * also counts as off, and the server says so once per process, without the
 * value.
 */
export function resolveOpenClawModelRoutingFlag(
  raw: string | undefined,
  warn: (message: string) => void = console.warn,
): boolean {
  const flag = parseEnvFlag(raw);
  if (flag === "unknown" && !warnedUnknownRoutingFlag) {
    warnedUnknownRoutingFlag = true;
    warn(
      "[openclaw/model-routing] OPENCLAW_MODEL_ROUTING_ENABLED har ett okänt värde och räknas som av: " +
        "alla inloggade Alina-turer går till den starka modellen. Använd true eller false.",
    );
  }
  return flag === "on";
}

/** Only for tests: the next unknown value warns again. */
export function resetOpenClawModelRoutingFlagWarning(): void {
  warnedUnknownRoutingFlag = false;
}

/**
 * Server-owned routing. Clients can describe their request/context but never
 * choose a provider model or OpenClaw agent directly.
 *
 * H23 (owner decision 2026-12-07): the strong lane is for turns that will
 * probably change the site or need a deep look (build, repair, quick edit,
 * bug hunt, explicit review, an attachment or code to analyze). Powers that
 * are on do not by themselves pick it: a simple question from an owner goes
 * to a lighter lane.
 */
export function resolveOpenClawModelRoute(input: {
  enabled: boolean;
  surface: OpenClawSurface;
  routingIntent: OpenClawRoutingIntent;
  codeContextMode?: OpenClawCodeContextMode;
  debug?: boolean;
  /** H23: what the customer's turn asks for. */
  turnNeed?: OpenClawTurnNeed;
  /** H23: an edit power is on, so a change order can be carried out this turn. */
  canAct?: boolean;
}): OpenClawModelRoute {
  if (!input.enabled) return route("strong", "routing_disabled");
  if (input.routingIntent === "greeting") return route("fast", "greeting");
  if (input.routingIntent === "complex_build") return route("strong", "complex_build");
  if (input.debug) return route("strong", "debug");
  if (input.routingIntent === "review" || input.turnNeed === "review") return route("strong", "review");
  if (input.turnNeed === "repair") return route("strong", "repair");
  if (input.turnNeed === "change" && input.canAct) return route("strong", "change_request");
  if (input.turnNeed === "code") return route("strong", "code_to_analyze");
  if (input.turnNeed === "attachment") return route("strong", "attachment");
  if (input.codeContextMode === "full") return route("strong", "full_context");
  if (input.surface === "tips") return route("fast", "tips");
  if (input.codeContextMode === "manifest" || input.codeContextMode === "light") {
    return route("balanced", `${input.codeContextMode}_context`);
  }
  return route("fast", "ordinary_question");
}
