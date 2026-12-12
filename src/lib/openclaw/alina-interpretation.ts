/**
 * PR-10 i ordvalsplanen (docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord,
 * §4.4 rad 56–63 och §5.9): Alinas verktyg och kontext/modell utan ord.
 *
 * Två punkter i växeln `matching` (`getInterpretationMode`):
 *
 * - `alinaTools` (rad 56 och 58). Kundens ordgenvägar för webbsökning
 *   (klientens `readTask.search`, satt av `isExplicitOpenClawWebSearch`) och
 *   domänråd (`isDomainQuestion`). `keyword`: som i dag. `shadow`: som i dag,
 *   och `[interpretation] diff` loggar att genvägen gick före Alinas eget val.
 *   `interpretation`: genvägen körs inte när Alina har verktyget själv
 *   (`search_web`, `check_domain`); hon väljer då uppslaget. Där hon saknar
 *   verktyget (röstspåret, bubblan utanför byggaren, en chatt utan version)
 *   ligger genvägen kvar, så ingen förmåga försvinner.
 * - `alinaContextModel` (rad 60, 61 och 63). Bara `shadow`: kodkontext,
 *   granskningsblock, modellspår och röstspårets projektfakta räknas också
 *   fram ur strukturerade signaler, och skillnaden loggas. Dagens val gäller
 *   alltid. Modellvalet (ägarbeslut H23) byts sist (D10), inte här.
 *
 * Utanför PR-10: rad 57 (sidläsningens verb öppnar bara en väljare i
 * klienten; läsningen kräver kundens klick), rad 59 (granskning live saknar
 * eget verktyg, `review_site`), rad 62 (en jämförelse kräver turtypen ur
 * tolkningen, PR-6/PR-9). Loggen bär bara id:n, aldrig kundens text.
 */
import {
  getInterpretationMode,
  type InterpretationMode,
  type MatchPoint,
} from "@/lib/ai-models/load-manifest";
import {
  logInterpretationShadowDiff,
  type InterpretationDiff,
} from "@/lib/gen/orchestrate/interpretation-shadow";
import {
  decideOpenClawCodeContextModeWithoutWords,
  getLatestOpenClawUserText,
  type OpenClawChatMessageLike,
  type OpenClawCodeContextMode,
} from "./chat-context-policy";
import { resolveOpenClawChatModelRouteFromSignals } from "./chat-model-route";
import { resolveAlinaVoiceRoute, type OpenClawModelLane } from "./model-routing";

export interface AlinaInterpretationDeps {
  mode?: (point: MatchPoint) => InterpretationMode;
  log?: (message: string, payload: InterpretationDiff) => void;
}

function shadowLog(deps: AlinaInterpretationDeps) {
  return { mode: () => "shadow" as const, ...(deps.log ? { log: deps.log } : {}) };
}

/** Ordgenvägar som Alina har ett eget verktyg för (rad 56 och 58). */
export type AlinaLookupShortcut = "search_web" | "check_domain";

/**
 * Ska kundens ordgenväg köras? `alinaHasTool` anropas bara utanför `keyword`,
 * så dagens väg kostar ingenting extra. Ett fel där behåller genvägen.
 */
export async function shouldRunAlinaLookupShortcut(
  shortcut: AlinaLookupShortcut,
  alinaHasTool: () => boolean | Promise<boolean>,
  deps: AlinaInterpretationDeps = {},
): Promise<boolean> {
  const mode = (deps.mode ?? getInterpretationMode)("alinaTools");
  if (mode === "keyword") return true;
  let hasTool = false;
  try {
    hasTool = await alinaHasTool();
  } catch {
    hasTool = false;
  }
  if (mode === "shadow") {
    logInterpretationShadowDiff(
      { point: "alinaTools", source: "agent", keyword: [shortcut], interpretation: hasTool ? [] : [shortcut] },
      shadowLog(deps),
    );
    return true;
  }
  return !hasTool;
}

/**
 * I byggarens chatt kommer `readTask.search` bara från klientens ordgenväg
 * (`resolveOpenClawReadTask`). Bilagor, en vald sidkälla och granskningen
 * live besvaras av läsuppgiften, som bara söker när `search` är satt och
 * aldrig når Alina. Genvägen kan därför bara lämnas åt henne när sökningen
 * är hela läsuppgiften.
 */
export function isWordSearchOnlyReadTask(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null) return false;
  const task = raw as { search?: unknown; attachmentIds?: unknown; source?: unknown; reviewCurrentSite?: unknown };
  return (
    task.search === true &&
    !(Array.isArray(task.attachmentIds) && task.attachmentIds.length > 0) &&
    task.source === undefined &&
    task.reviewCurrentSite !== true
  );
}

/** Ett val av kontext och modell för en tur, som id:n i skuggloggen. */
export interface AlinaContextModelChoice {
  lane: OpenClawModelLane;
  codeContext: OpenClawCodeContextMode;
  /** Tidslinjen och live-granskningen följer med (`shouldAttachOpenClawLiveReviewContext`). */
  reviewBlock: boolean;
  /** Röstspårets projektfakta (rad 63); utelämnas utanför röstspåret. */
  voiceFacts?: boolean;
}

function choiceIds(choice: AlinaContextModelChoice): string[] {
  return [
    `lane:${choice.lane}`,
    `context:${choice.codeContext}`,
    ...(choice.reviewBlock ? ["review-block"] : []),
    ...(choice.voiceFacts ? ["voice-facts"] : []),
  ];
}

/** Signalerna en tur har utan att läsa kundens ord. */
export interface AlinaTurnSignals {
  messages: readonly OpenClawChatMessageLike[];
  context?: { page?: unknown; chatId?: unknown; currentCode?: unknown } | null;
  /** Debug för modellspåret, som i chat-routen. */
  debug: boolean;
  /** Ägarverifierad debug, edit och navigering för kodkontexten, som i chat-routen. */
  contextDebug: boolean;
  edit: boolean;
  navigate: boolean;
  guest: boolean;
  routingEnabled: boolean;
  canAct: boolean;
  armedAutonomy: boolean;
  buildConsent: boolean;
  repairOnly: boolean;
  hasAttachment: boolean;
  hasOpenFindings: boolean;
  /** Granskningsblocket utan ord: debug eller ett live-granskningsmedgivande. */
  reviewBlock: boolean;
  /** Röstspåret har en ägarverifierad version; faktan följer då alltid med. */
  voiceFactsEligible?: boolean;
  /**
   * Röstspåret: samma spårregel som i chat-routen (`resolveAlinaVoiceRoute`,
   * ägarbeslut 2026-12-12), med turens kod, uppslag och bilaga. Problem är
   * här bara öppna fynd; småprat kräver ord och räknas aldrig.
   */
  voiceTurn?: { fullCode: boolean; lookup: boolean; attachment: boolean };
}

/** Vad strukturerade signaler ensamma hade valt (rad 60, 61 och 63). */
export function alinaContextModelWithoutWords(signals: AlinaTurnSignals): AlinaContextModelChoice {
  const codeContext = decideOpenClawCodeContextModeWithoutWords({
    hasCustomerText: getLatestOpenClawUserText([...signals.messages]) !== "",
    page: signals.context?.page,
    chatId: signals.context?.chatId,
    currentCode: signals.context?.currentCode,
    debug: signals.contextDebug,
    edit: signals.edit,
    navigate: signals.navigate,
  });
  const chatRoute = resolveOpenClawChatModelRouteFromSignals({
    enabled: signals.routingEnabled,
    guest: signals.guest,
    messages: signals.messages,
    codeContextMode: codeContext,
    debug: signals.debug,
    canAct: signals.canAct,
    armedAutonomy: signals.armedAutonomy,
    buildConsent: signals.buildConsent,
    repairOnly: signals.repairOnly,
    hasAttachment: signals.hasAttachment,
    hasOpenFindings: signals.hasOpenFindings,
  });
  // Utan ord känns varken problemord eller småprat igen: bara öppna fynd.
  const lane = (signals.voiceTurn
    ? resolveAlinaVoiceRoute(chatRoute, { ...signals.voiceTurn, problem: signals.hasOpenFindings, smallTalk: false })
    : chatRoute).lane;
  return {
    lane,
    codeContext,
    reviewBlock: signals.reviewBlock,
    ...(signals.voiceFactsEligible !== undefined ? { voiceFacts: signals.voiceFactsEligible } : {}),
  };
}

/**
 * Rad 60, 61 och 63 i `shadow`: dagens val gäller, och skillnaden mot valet
 * utan ord loggas. `choices` anropas bara i `shadow`; ett fel där når aldrig
 * turen.
 */
export function logAlinaContextModelShadow(
  choices: () => { keyword: AlinaContextModelChoice; wordless: AlinaContextModelChoice },
  deps: AlinaInterpretationDeps = {},
): InterpretationDiff | null {
  const mode = (deps.mode ?? getInterpretationMode)("alinaContextModel");
  if (mode !== "shadow") return null;
  try {
    const { keyword, wordless } = choices();
    return logInterpretationShadowDiff(
      { point: "alinaContextModel", source: "fallback", keyword: choiceIds(keyword), interpretation: choiceIds(wordless) },
      shadowLog(deps),
    );
  } catch {
    return null;
  }
}
