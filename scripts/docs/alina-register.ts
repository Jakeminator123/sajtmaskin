/**
 * Alinas register: what Alina (the site agent, `sajtagenten`/OpenClaw in code)
 * can do, for whom, when, what she may not do, what it costs, what controls it
 * and which owner decision is behind it. `contract-docs-core.mjs` renders it to
 * `docs/generated/alina.generated.md`; `npm run docs:check` fails when the
 * committed file drifts from the code.
 *
 * What the code owns is read from the code: the action union, the powers and
 * their defaults, the mission budget and lookup caps, rate limits, model
 * routing (computed by calling the router), the voice audience, the env schema
 * and env policy, and the decisions register. The Swedish explanations below
 * are typed against those identities, so a new action, power or env key fails
 * typecheck (or the generator) until it is described here. Decisions are
 * referenced by date and area and checked against `docs/decisions/README.md`;
 * their text is never copied.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AGENT_MISSION_ACTION_BUDGET,
  AGENT_MISSION_RESULT_TTL_MS,
} from "../../src/lib/openclaw/agent-action-consent";
import { resolveOpenClawChatModelRoute } from "../../src/lib/openclaw/chat-model-route";
import { PREPARATION_ALINA_ACCOUNT_DAY_CAP } from "../../src/lib/openclaw/chat-quota";
import {
  COMPONENT_PROPOSAL_MAX_ITEMS,
} from "../../src/lib/openclaw/component-proposal";
import { COMPONENT_SEARCH_MAX_QUERIES } from "../../src/lib/openclaw/component-search";
import { REGISTRY_DIRECTORY_MAX_QUERIES } from "../../src/lib/openclaw/registry-directory-search";
import { MAX_FOLLOWUP_COUNT } from "../../src/lib/openclaw/debug/armed-mandate";
import { PAGE_VIEW_MAX_IMAGES, PAGE_VIEW_PART_MAX_HEIGHT } from "../../src/lib/openclaw/page-view";
import {
  OPENCLAW_CHAT_MAX_CONTENT_CHARS,
  OPENCLAW_CHAT_MAX_MESSAGES,
  OPENCLAW_GUEST_MAX_CONTENT_CHARS,
  OPENCLAW_GUEST_MAX_MESSAGES,
} from "../../src/lib/openclaw/message-validation";
import {
  ALINA_INIT_ROUTE,
  OPENCLAW_LANE_PRICE_MODELS,
  type OpenClawModelLane,
  type OpenClawModelRoute,
} from "../../src/lib/openclaw/model-routing";
import {
  OPENCLAW_BUILDER_DEFAULT_POWERS,
  OPENCLAW_POWER_IDS,
  OPENCLAW_POWER_META,
  type OpenClawPowerId,
} from "../../src/lib/openclaw/powers";
import { OPENCLAW_QUICK_EDIT_MAX_OPS } from "../../src/lib/openclaw/quick-edit-action";
import {
  CODE_SEARCH_MAX_HITS,
  READ_FILES_MAX_PATHS,
  READ_FILES_MAX_ROUNDS,
} from "../../src/lib/openclaw/read-files";
import type { OpenClawAction } from "../../src/lib/openclaw/text-field-actions";
import {
  CHECK_DOMAIN_MAX_DOMAINS,
  WEB_LOOKUP_MAX_PER_QUESTION,
} from "../../src/lib/openclaw/web-lookup";
import { alinaAudienceAdmits, parseAlinaAudience } from "../../src/lib/avatar/alina-audience";
import {
  ALINA_SPEECH_DEFAULT_CAMPAIGN_USD,
  ALINA_SPEECH_DEFAULT_GLOBAL_USD,
  ALINA_SPEECH_DEFAULT_USER_USD,
  ALINA_SPEECH_MAX_CHARS,
} from "../../src/lib/avatar/alina-speech-budget";
import {
  ALINA_BUILD_ANSWER_MAX,
  ALINA_BUILD_GOAL_PROMPT,
  ALINA_BUILD_QUESTION_MAX,
  ALINA_BUILD_TIP_MAX,
} from "../../src/lib/kostnadsfri/alina-build-guide";
import { ALINA_BUILD_GUIDE_VOICE_MS } from "../../src/lib/kostnadsfri/alina-build-voice";
import { ALINA_PLAN_KEYS } from "../../src/lib/kostnadsfri/alina-plan";
import { ALINA_FREE_TEXT_MAX, ALINA_MAX_QUESTIONS } from "../../src/lib/kostnadsfri/alina-questions";
import { ALINA_STYLES } from "../../src/lib/kostnadsfri/alina-style";
import type { ServerEnv } from "../../src/lib/env";
import { RATE_LIMITS } from "../../src/lib/rate-limit";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DECISIONS_PATH = "docs/decisions/README.md";

// ---------------------------------------------------------------------------
// Identities the register must cover (typed against the code)
// ---------------------------------------------------------------------------

type ActionType = OpenClawAction["type"];

/** Alina's app env keys: the schema's ALINA_/OC_/OPENCLAW_ keys plus the three gates that switch her surfaces. */
type AlinaEnvKey =
  | Extract<keyof ServerEnv, `ALINA_${string}` | `OC_${string}` | `OPENCLAW_${string}`>
  | "IMPLEMENT_UNDERSCORE_CLAW"
  | "SAJTMASKIN_LIVE_REVIEW"
  | "SAJTMASKIN_LIVE_REVIEW_AUTO_GRANT";

/** Env-policy keys with these prefixes must all be described here (checked when the register is built). */
const ENV_POLICY_PREFIX = /^(?:ALINA|OC|OPENCLAW)_/u;

/** «Datum · Område» exactly as the row stands in the decisions register. */
type DecisionKey = string;

interface Limits {
  missionBudget: number;
  missionResultMinutes: number;
  readRounds: number;
  readFilesPerRound: number;
  codeSearchHits: number;
  componentQueries: number;
  directoryQueries: number;
  proposalItems: number;
  webPerQuestion: number;
  webSearchPerHour: number;
  domainNames: number;
  quickEditOps: number;
  followups: number;
}

interface ToolEntry {
  group: "Läsa och söka i sajten" | "Söka på webben" | "Föreslå" | "Agera";
  what: string;
  /** Power that lets the action run without a card. `null`: needs no power. */
  power: OpenClawPowerId | null;
  /** When it runs without the customer clicking. Use `{power}` for the power's label. */
  direct: string;
  cost: string;
  limit?: (limits: Limits) => string;
  sources: string[];
  decisions: DecisionKey[];
  /** The code cites an owner decision that has no row in the decisions register. */
  missingDecision?: string;
}

// ---------------------------------------------------------------------------
// Swedish explanations
// ---------------------------------------------------------------------------

const DECISION = {
  enChatt: "2026-10-22 · En chatt (Sajtagenten)",
  orkestrator: "2026-11-20 · Sajtagenten / orkestrator",
  ocEdit: "2026-11-21 · Sajtagenten / `OC_EDIT`",
  ageraGrind: "2026-08-11 · OpenClaw agera-grind",
  mandat: "2026-08-14 · OpenClaw-mandat",
  liveReview: "2026-08-27 · Live review",
  routing: "2026-11-11 · Chatt / routing",
  gaster: "2026-12-06 · utloggade besökare får chatta med Alina inom ett kostnadstak",
  rost: "2026-12-07 · Alina / talande avatar för kunder med kostnadstak (H30)",
  rostMejl: "2026-12-07 · Alina / talande hälsning på mejllänken (H30 PR B)",
  publiken: "2026-12-08 · Alina / publiken och de gamla avatarvariablerna",
  manadstak: "2026-12-07 · Alina / månadstak 200 USD",
  scenStandard: "2026-12-09 · Alina / videoavataren som standard i byggkubens chatt",
  direktlank: "2026-12-07 · Kostnadsfri / direktlänken till Alina (D1–D6, D8)",
  forstaBygget: "2026-12-08 · Kostnadsfri / första bygget är en riktig första generering",
  kub: "2026-12-09 · Kostnadsfri / Alinas kub på förslagssidan",
  rad: "2026-12-09 · Kostnadsfri / Alinas råd medan första bygget pågår",
  fragor: "2026-12-09 · Kostnadsfri / Alinas frågor om affären medan första bygget pågår",
  tolkning: "2026-12-08 · Byggmotorn / tolkning i stället för ordmatchning",
  webbUppslag: "2026-12-08 · Alina / webbsökning, sidläsning och domänkoll (B1, B5)",
  katalogval: "2026-12-08 · Alina / katalogval i bygget (B3)",
  blockkalla: "2026-12-08 · Alina / blockkälla och block som förlaga (B4)",
  modellval: "2026-12-07 · Alina / modellval per tur (H23)",
} as const satisfies Record<string, DecisionKey>;

const TOOLS = {
  read_files: {
    group: "Läsa och söka i sajten",
    what: "Läser filer i sajtens aktiva version och svarar med koden framför sig. Stora filer läses i delar.",
    power: null,
    direct: "Alltid. Läsning kräver ingen befogenhet.",
    cost: "Ingen för kunden",
    limit: (l) => `${l.readFilesPerRound} filer per runda, ${l.readRounds} rundor per fråga`,
    sources: ["src/lib/openclaw/read-files.ts"],
    decisions: [],
  },
  search_code: {
    group: "Läsa och söka i sajten",
    what: "Söker text i samma filer som `read_files`.",
    power: null,
    direct: "Alltid.",
    cost: "Ingen för kunden",
    limit: (l) => `${l.codeSearchHits} träffar, delar rundtaket med \`read_files\``,
    sources: ["src/lib/openclaw/read-files.ts"],
    decisions: [],
  },
  search_components: {
    group: "Läsa och söka i sajten",
    what: "Söker byggblock i de påslagna registren, utan modellanrop. Kan begränsas till vissa register (`registries`).",
    power: null,
    direct: "Alltid.",
    cost: "Ingen för kunden",
    limit: (l) => `${l.componentQueries} sökfraser per runda, delar rundtaket`,
    sources: ["src/lib/openclaw/component-search.ts", "src/lib/openclaw/component-proposal-prompt.ts"],
    decisions: [],
  },
  search_registries: {
    group: "Läsa och söka i sajten",
    what:
      "Söker i shadcn:s katalog över andras register (fast adress, cachad på servern, utan modellanrop) och ser vilka som är påslagna. " +
      "Ger namn och beskrivning, ingen kod; beskrivningarna märks som extern text.",
    power: null,
    direct: "Alltid. Ett svar efter turen blir ett kort i stället för en direkt åtgärd.",
    cost: "Ingen för kunden",
    limit: (l) => `${l.directoryQueries} sökfraser per runda, delar rundtaket`,
    sources: ["src/lib/openclaw/registry-directory-search.ts", "src/lib/shadcn/registry-directory.ts"],
    decisions: [],
  },
  view_component: {
    group: "Läsa och söka i sajten",
    what: "Läser källan till ett byggblock så att hon kan anpassa det. Licensierade block visar bara uppbyggnaden.",
    power: null,
    direct: "Alltid.",
    cost: "Ingen för kunden",
    limit: () => "Delar rundtaket",
    sources: ["src/lib/openclaw/component-source.ts"],
    decisions: [DECISION.blockkalla],
  },
  view_page: {
    group: "Läsa och söka i sajten",
    what:
      "Ser en sida i kundens sajt som bild: hela sidan, dator eller mobil. Inspektörens bildtagning fotograferar förhandsvisningen av den aktiva versionen; " +
      "en färsk bild av första skärmen från efterkontrollen används först. Sidan måste finnas i versionens filer. Säger värden att förhandsvisningen inte är redo, " +
      "eller visar den sin platshållare, får hon beskedet i stället för en bild.",
    power: null,
    direct: "Alltid för inloggad ägare i egen chatt, inte i röstspåret.",
    cost: "Ingen för kunden; Sajtmaskin betalar läsuppdragets modellanrop med bilderna",
    limit: () => `${PAGE_VIEW_MAX_IMAGES} bilder per sida, högst ${PAGE_VIEW_PART_MAX_HEIGHT} px per del, ` +
      `${RATE_LIMITS["openclaw:page-view"].maxRequests} sidbildsturer per timme (eget tak), delar rundtaket och avslutar rundan`,
    sources: ["src/lib/openclaw/page-view.ts", "src/lib/openclaw/page-view.server.ts", "src/app/api/inspector-capture/route.ts"],
    decisions: [],
  },
  search_web: {
    group: "Söka på webben",
    what: "Gör en webbsökning med bara sökfrasen och får en sammanfattning med källor. Texten märks som extern.",
    power: null,
    direct: "Alltid för inloggad ägare i egen chatt.",
    cost: "Sajtmaskin betalar en OpenAI-sökning",
    limit: (l) => `${l.webPerQuestion} webbuppslag per fråga, ${l.webSearchPerHour} sökningar per timme`,
    sources: ["src/lib/openclaw/web-lookup.ts", "src/lib/openclaw/agent-web-search.server.ts"],
    decisions: [DECISION.webbUppslag],
  },
  read_source_page: {
    group: "Söka på webben",
    what: "Läser en publik webbsida. Texten märks som extern.",
    power: null,
    direct: "Direkt bara när kunden själv skrivit exakt den adressen, eller när det är projektets egen domän. Annars ett kort: **Läs sidan** eller **Hoppa över**.",
    cost: "Ingen för kunden",
    limit: (l) => `Delar taket på ${l.webPerQuestion} webbuppslag per fråga`,
    sources: ["src/lib/openclaw/web-lookup.ts", "src/app/api/engine/chats/[chatId]/agent-lookup/route.ts"],
    decisions: [DECISION.webbUppslag],
  },
  check_domain: {
    group: "Söka på webben",
    what: "Kollar om domännamn är lediga. «Ledigt» sägs bara med verifierat besked.",
    power: null,
    direct: "Alltid för inloggad ägare. Köp och koppling gör kunden i byggaren.",
    cost: "Ingen för kunden",
    limit: (l) => `${l.domainNames} namn per koll`,
    sources: ["src/lib/openclaw/web-lookup.ts"],
    decisions: [DECISION.webbUppslag],
  },
  propose_components: {
    group: "Föreslå",
    what: "Visar förslag på riktiga byggblock. Kunden kan anpassa, välja plats eller avstå.",
    power: null,
    direct: "Visas alltid. Bara kundens val blir en byggorder.",
    cost: "Ingen förrän kunden väljer; då som ett vanligt bygge",
    limit: (l) => `1–${l.proposalItems} block per förslag`,
    sources: ["src/lib/openclaw/component-proposal.ts"],
    decisions: [],
  },
  propose_video_generation: {
    group: "Föreslå",
    what: "Öppnar **Skapa media** med hennes förslag på video, pris och startbild.",
    power: null,
    direct: "Aldrig. Kunden beställer och godkänner priset i panelen.",
    cost: "Priset visas och godkänns av kunden",
    sources: ["src/lib/openclaw/video-proposal.ts"],
    decisions: [],
  },
  propose_image_generation: {
    group: "Föreslå",
    what: "Öppnar **Skapa media**, fliken Bild, ifylld med hennes förslag på bild och format.",
    power: null,
    direct: "Aldrig. Kunden ser priset och beställer i formuläret.",
    cost: "Priset visas och godkänns av kunden",
    sources: ["src/lib/openclaw/image-proposal.ts"],
    decisions: [],
  },
  fill_text_field: {
    group: "Föreslå",
    what: "Fyller komposern med en föreslagen text.",
    power: "armed_autonomy",
    direct: "Skickas bara under ett armerat mandat («gör 3 follow-ups») med {power}. Annars ett kort.",
    cost: "Som när kunden skickar",
    limit: (l) => `Mandat: högst ${l.followups} utskick`,
    sources: ["src/lib/openclaw/text-field-actions.ts", "src/lib/openclaw/debug/armed-mandate.ts"],
    decisions: [DECISION.ageraGrind],
  },
  start_bug_hunt: {
    group: "Agera",
    what: "Bekräftar ett mandat som kunden själv armerat, till exempel «gör 3 follow-ups och buggranska».",
    power: "armed_autonomy",
    direct: "När {power} är på.",
    cost: "Varje bygge i mandatet som vanligt",
    limit: (l) => `Högst ${l.followups} utskick`,
    sources: ["src/lib/openclaw/debug/armed-mandate.ts"],
    decisions: [DECISION.ageraGrind],
  },
  start_build: {
    group: "Agera",
    what: "Startar ett bygge genom samma väg som Skicka. Kan bära hennes katalogval och högst två byggblock.",
    power: "armed_autonomy",
    direct: "När {power} är på och kundens meddelande ger medgivande. Annars ett kort.",
    cost: "Credits som när kunden trycker Skicka",
    limit: (l) => `${l.missionBudget} automatiska åtgärder per uppdrag`,
    sources: ["src/lib/openclaw/agent-build-order.ts", "src/lib/openclaw/builder-bridge.ts"],
    decisions: [DECISION.enChatt, DECISION.orkestrator, DECISION.katalogval, DECISION.blockkalla],
  },
  request_repair: {
    group: "Agera",
    what: "Startar den vanliga reparationen av aktiva versionen. Bara på den senaste versionen.",
    power: "armed_autonomy",
    direct: "När {power} är på och kundens meddelande ger medgivande. Annars ett kort.",
    cost: "Som en vanlig reparation",
    limit: (l) => `${l.missionBudget} automatiska åtgärder per uppdrag`,
    sources: ["src/lib/openclaw/text-field-actions.ts", "src/lib/openclaw/post-build-repair.ts"],
    decisions: [DECISION.orkestrator, DECISION.mandat],
  },
  apply_quick_edit: {
    group: "Agera",
    what: "Gör exakta småändringar i filerna. Varje ändring blir en egen version.",
    power: "quick_edit",
    direct: "När {power} är på och kundens meddelande ger medgivande. Annars ett kort.",
    cost: "Som när kunden gör ändringen själv",
    limit: (l) => `${l.quickEditOps} filoperationer per ändring`,
    sources: ["src/lib/openclaw/quick-edit-action.ts"],
    decisions: [DECISION.orkestrator, DECISION.mandat],
  },
} satisfies Record<ActionType, ToolEntry>;

const POWER_DECISIONS = {
  armed_autonomy: [DECISION.enChatt, DECISION.ageraGrind, DECISION.ocEdit],
  quick_edit: [DECISION.enChatt, DECISION.ageraGrind, DECISION.ocEdit],
  live_review: [DECISION.enChatt, DECISION.liveReview],
} satisfies Record<OpenClawPowerId, DecisionKey[]>;

interface SurfaceEntry {
  surface: string;
  who: string;
  what: string;
  sources: string[];
  decisions: DecisionKey[];
}

const SURFACES: SurfaceEntry[] = [
  {
    surface: "Byggarens chatt",
    who: "Inloggad ägare av chatten",
    what: "Samtalar, läser sajtens kod, använder verktygen nedan och bygger när befogenheterna tillåter.",
    sources: ["src/app/api/openclaw/chat/route.ts", "src/components/builder/chat/sajtagent/SajtagentProvider.tsx"],
    decisions: [DECISION.enChatt, DECISION.orkestrator],
  },
  {
    surface: "Bubblan på startsidan och andra sidor utanför byggaren",
    who: "Alla, även utloggade",
    what: "Bara samtal: inga filer och inga byggen. Utloggade får den lätta modellen och ett dygnstak.",
    sources: ["src/components/openclaw/OpenClawChat.tsx", "src/lib/openclaw/chat-quota.ts"],
    decisions: [DECISION.gaster],
  },
  {
    surface: "Förslagssidan på kampanjmejlets länk (`/kostnadsfri/<slug>`)",
    who: "Besökaren från mejlet, utan inloggning",
    what: "Vid en ledig byggstart visas företagets skiss direkt. Alina ställer branschfrågor enligt manus. Kunden ändrar rubriker, innehåll, färger och rörelse före första bygget. Skissen uppdateras lokalt. Modellen får svar och val vid byggstart.",
    sources: ["src/lib/kostnadsfri/alina-questions.ts", "src/components/kostnadsfri/alina-cube.tsx", "src/components/kostnadsfri/MailSketch.tsx", "src/lib/kostnadsfri/mail-sketch.ts"],
    decisions: [DECISION.direktlank, DECISION.kub, DECISION.forstaBygget],
  },
  {
    surface: "Rådkortet i byggaren medan första bygget pågår",
    who: "Kampanjkunden",
    what: "Råd om affären och korta frågor om affären, en i taget: vad sajten ska hjälpa till med först och sedan högst fyra till. Svaren stannar i webbläsaren och blir ett förslag som kunden skickar själv när första versionen är klar. Fast manus, inget modellanrop.",
    sources: ["src/lib/kostnadsfri/alina-build-guide.ts", "src/components/kostnadsfri/alina-build-guide-card.tsx"],
    decisions: [DECISION.rad, DECISION.fragor],
  },
  {
    surface: "Scenen med röst och bild",
    who: "Se «Röst och bild» nedan",
    what: "Läser upp hennes färdiga svar. Ingen egen chatt och inget eget modellval. I byggkuben står hon överst på Chatt-sidan från början och kunden fäller ned henne; att hon syns startar inget tal och kostar inget. Rösten är av tills kunden slår på den, och hon talar bara där hon syns.",
    sources: [
      "src/lib/avatar/alina-audience.ts",
      "src/app/api/alina/[...path]/route.ts",
      "src/app/builder/builder-shell-content/cube-surface.tsx",
    ],
    decisions: [DECISION.rost, DECISION.rostMejl, DECISION.publiken, DECISION.scenStandard],
  },
  {
    surface: "Labbet `/rosa`",
    who: "Bara admin",
    what: "Provchatt och karta. Går till hennes egen agent (se «Modell»).",
    sources: ["src/app/rosa/page.tsx", "src/app/api/demo/alina/chat/route.ts"],
    decisions: [],
  },
  {
    surface: "Registerlabbet `/admin/alina-bibliotek`",
    who: "Bara admin",
    what: "Söker i biblioteken, visar enskilda byggblock och granskar licenser och förslag. Admin kan prova kundens licensfilter i katalogen. Projektets skiss redigeras i byggaren.",
    sources: [
      "src/app/admin/alina-bibliotek/page.tsx",
      "src/app/api/admin/alina-library/chat/route.ts",
      "src/lib/alina-library/library-loop.server.ts",
    ],
    decisions: [],
  },
  {
    surface: "Förberedelsen före första bygget (byggaren, «Förbered med Alina»)",
    who: "Inloggad ägare av projektet, inom `ALINA_PREPARATION_AUDIENCE` (admin alltid, alla konton med `accounts`; skild från avatarens publik)",
    what: "Ett urval av registerlabbets verktyg utan byggdirektiv samt projektchattens webbsökning och sidläsning. Högst två webbuppslag per fråga. En adress i kundens fråga kan läsas direkt, andra kräver kundens godkännande. Alina kan föreslå upp till sex bilder från en läst sida med `suggest_source_photos`. Kunden väljer och godkänner vilka bilder som kopieras till projektets mediebibliotek och följer med till bygget. Förhandsvisningen visar pixelmått och låter kunden växla storlek när fler filer finns. Kunden kan välja en godkänd bild som huvudbild utan att ändra galleriordningen. Officiell shadcn-kod med verifierat MIT-underlag från MCP kan användas som förlaga för en vald komponent. Hennes kort blir förslag under kraven och skissändringar blir förslag som kunden själv tillämpar. Utan skiss i utkastet kan hon föreslå en första skiss från startsidan `/`. Register vars licens är märkt men inte verifierad (`license` i `config/community-registries.json`) söks inte och läggs inte på skissen här. Kontexten byggs på servern ur kundens eget underlag. Bara krav och val följer med till bygget, inte samtalet.",
    sources: [
      "src/app/api/projects/[id]/preparation/alina/route.ts",
      "src/lib/alina-library/providers/preparation-web.server.ts",
      "src/components/builder/preparation/PrepSourcePhotos.tsx",
      "src/components/builder/preparation/PrepAlinaColumn.tsx",
    ],
    decisions: [],
  },
  {
    surface: "`/demo` och `/demo/builder`",
    who: "Alla",
    what: "Ingen Alina. Demon har en egen simulerad samtalsbild.",
    sources: ["src/app/demo/README.md"],
    decisions: [],
  },
];

interface ForbiddenEntry {
  rule: string;
  how: string;
  sources: string[];
  decisions: DecisionKey[];
  /** The code cites an owner decision that has no row in the decisions register. */
  missingDecision?: string;
}

const FORBIDDEN: ForbiddenEntry[] = [
  {
    rule: "Skriva i sajtens filer på egen hand",
    how: "Varje ändring går genom byggarens vanliga väg eller snabbändringen, med samma creditgrind och versionsbindning som när kunden gör den.",
    sources: ["src/lib/openclaw/builder-bridge.ts", "src/lib/openclaw/quick-edit-action.ts"],
    decisions: [DECISION.mandat],
  },
  {
    rule: "Agera på en fråga, i läget Fråga, på «ändra inget» eller efter «stopp»",
    how: "Medgivandet prövas per meddelande. Fråga och stopp återkallar det.",
    sources: ["src/lib/openclaw/agent-action-consent.ts", "src/lib/builder/composer-route.ts"],
    decisions: [DECISION.routing, DECISION.orkestrator],
  },
  {
    rule: "Göra fler automatiska åtgärder än uppdraget medger",
    how: "Högst {missionBudget} per kundmeddelande och högst en per besvarad tur. Därefter blir nästa åtgärd ett kort.",
    sources: ["src/lib/openclaw/agent-action-consent.ts"],
    decisions: [DECISION.orkestrator],
  },
  {
    rule: "Låta text från webben starta något",
    how: "Ett svar som följer på en webbsökning eller läst sida blir alltid ett kort. Webbtexten rensas ur samtalet vid nästa fråga.",
    sources: ["src/lib/openclaw/agent-action-consent.ts", "src/lib/openclaw/web-lookup.ts"],
    decisions: [DECISION.webbUppslag],
  },
  {
    rule: "Ta block eller kod ur ett register som inte är påslaget",
    how:
      "Servern hämtar bara ur registren i `config/community-registries.json` och läser katalogen från en fast adress. Ett id utanför listan avvisas. " +
      "Katalogens beskrivningar är extern text, och ett svar som följer på dem blir alltid ett kort.",
    sources: [
      "src/lib/openclaw/registry-item-id.ts",
      "src/lib/shadcn/registry-directory.ts",
      "src/lib/openclaw/agent-message-kind.ts",
    ],
    decisions: [],
  },
  {
    rule: "Läsa en främmande webbadress utan kundens ja",
    how: "Bara en adress kunden själv skrivit, eller projektets egen domän. Annars ett kort.",
    sources: ["src/lib/openclaw/web-lookup.ts"],
    decisions: [DECISION.webbUppslag],
  },
  {
    rule: "Köra något igen efter en omladdning",
    how: "Inget ur historiken körs av sig självt. Ett förslag kunden inte godkänt går att godkänna med knappen bara när dess version fortfarande är den senaste och servern prövar basen igen; annars säger kortet att det gällde en äldre version.",
    sources: [
      "src/components/openclaw/OpenClawMessage.tsx",
      "src/lib/openclaw/agent-history.ts",
      "src/lib/openclaw/historic-proposal.ts",
    ],
    decisions: [DECISION.enChatt],
  },
  {
    rule: "Lägga till 3D eller bokning i ett bygge utan kundens egna ord",
    how: "Hennes katalogval prövas mot katalogen; kundens bortval vinner.",
    sources: ["src/lib/gen/orchestrate/customer-intent.ts"],
    decisions: [DECISION.katalogval],
  },
  {
    rule: "Beställa video, köpa domän eller dra credits utanför byggarens vanliga väg",
    how: "Video och bild beställs och godkänns av kunden i panelen. Domänköp sker i byggaren.",
    sources: ["src/lib/openclaw/video-proposal.ts", "src/lib/openclaw/image-proposal.ts", "src/lib/openclaw/web-lookup.ts"],
    decisions: [],
  },
  {
    rule: "Visa sajtens kod för en utloggad besökare",
    how: "Koden läses bara för inloggad ägare av chatten.",
    sources: ["src/lib/openclaw/server-context.ts"],
    decisions: [DECISION.gaster],
  },
  {
    rule: "Välja modell själv",
    how: "Servern väljer modell per tur. Klienten kan inte välja modell eller agent.",
    sources: ["src/lib/openclaw/model-routing.ts"],
    decisions: [DECISION.modellval],
  },
  {
    rule: "Ta med kontaktpersonens namn i bygget",
    how: "Förnamnet finns bara i hälsningen på förslagssidan, aldrig i förslaget eller byggprompten.",
    sources: ["src/lib/kostnadsfri/alina-questions.ts"],
    decisions: [DECISION.rostMejl],
  },
];

interface EnvEntry {
  controls: string;
  unset: string;
  decisions: DecisionKey[];
}

const ENV = {
  OPENCLAW_GATEWAY_URL: {
    controls: "Adressen till Alinas gateway på Render.",
    unset: "Ingen Alina.",
    decisions: [],
  },
  OPENCLAW_GATEWAY_TOKEN: {
    controls: "Nyckeln till gatewayn.",
    unset: "Ingen Alina.",
    decisions: [],
  },
  IMPLEMENT_UNDERSCORE_CLAW: {
    controls: "Slår på Alinas yta (bubblan och byggarens agent), tillsammans med gatewayns adress och nyckel.",
    unset: "Ingen Alina-yta.",
    decisions: [],
  },
  OC_EDIT: {
    controls: "Tillåter att Alina agerar: bygga, reparera, snabbändra. Befogenheterna i chatten krävs också.",
    unset: "Hon ger bara råd och förslag.",
    decisions: [DECISION.ocEdit, DECISION.ageraGrind],
  },
  OPENCLAW_MODEL_ROUTING_ENABLED: {
    controls: "Modellval per tur (se «Modell»).",
    unset: "Alla inloggade turer får den starka modellen.",
    decisions: [],
  },
  OPENCLAW_GUEST_DAILY_TURN_CAP: {
    controls: "Turer per dygn för alla utloggade tillsammans.",
    unset: "1 500. Värdet 0 stänger gästchatten.",
    decisions: [DECISION.gaster],
  },
  SAJTMASKIN_LIVE_REVIEW: {
    controls: "Live-granskningen av färdig sajt. Krävs för befogenheten «Granskar sajten live».",
    unset: "Av.",
    decisions: [DECISION.liveReview],
  },
  SAJTMASKIN_LIVE_REVIEW_AUTO_GRANT: {
    controls: "Ger live-granskningen till alla chattar, även utan sparad befogenhet.",
    unset: "Bara chattar med befogenheten.",
    decisions: [DECISION.liveReview],
  },
  ALINA_STUDIO_URL: {
    controls: "Adressen till talservern för röst och bild.",
    unset: "Ingen röst; hon svarar i text.",
    decisions: [DECISION.rost],
  },
  ALINA_BRIDGE_TOKEN: {
    controls: "Nyckeln till talservern.",
    unset: "Ingen röst; hon svarar i text.",
    decisions: [DECISION.rost],
  },
  ALINA_LIBRARY_MCP_URL: {
    controls: "Adressen till bryggan framför registerbiblioteket som hon slår upp i från adminlabbet.",
    unset: "Inget registerlabb.",
    decisions: [],
  },
  ALINA_LIBRARY_TOKEN: {
    controls: "Nyckeln till registerbibliotekets brygga.",
    unset: "Inget registerlabb.",
    decisions: [],
  },
  ALINA_AVATAR_AUDIENCE: {
    controls: "Vem som får röst och bild (se «Röst och bild»). Öppnar inte förberedelsens Alina.",
    unset: "Bara admin.",
    decisions: [DECISION.rost, DECISION.rostMejl, DECISION.publiken],
  },
  ALINA_PREPARATION_AUDIENCE: {
    controls: "Vem som får fråga Alina i förberedelsen före första bygget: kolumnen och rutten. Öppnar inte röst och bild.",
    unset: "Bara admin. Ett okänt värde håller stängt.",
    decisions: [],
  },
  ALINA_USER_DAILY_USD: {
    controls: "Rösttak per konto och dygn.",
    unset: "{userUsd} USD. Värdet 0 stänger.",
    decisions: [DECISION.rost],
  },
  ALINA_GLOBAL_DAILY_USD: {
    controls: "Rösttak för alla konton och kampanjsidor tillsammans per dygn.",
    unset: "{globalUsd} USD. Värdet 0 stänger.",
    decisions: [DECISION.rost],
  },
  ALINA_CAMPAIGN_PAGE_DAILY_USD: {
    controls: "Rösttak per kampanjsida och dygn.",
    unset: "{campaignUsd} USD. Värdet 0 stänger.",
    decisions: [DECISION.rostMejl],
  },
  OC_DEBUG: {
    controls: "Felsökningsläge: hela koden, fynd och tidslinje i varje tur, även i produktion.",
    unset: "Av.",
    decisions: [],
  },
  OC_DEBUGG: {
    controls: "Samma som `OC_DEBUG`.",
    unset: "Av.",
    decisions: [],
  },
  OC_DEBUG_RUN_TOKEN: {
    controls: "Operatörens nyckel för buggjaktskörningen (Mode B).",
    unset: "Körningen är avstängd.",
    decisions: [],
  },
  OC_REPO_READ_TOKEN: {
    controls: "Läsnyckel till Sajtmaskins egen källkod i felsökningsläget.",
    unset: "Ingen källkod.",
    decisions: [],
  },
  OC_REPO_SLUG: {
    controls: "Vilket repo felsökningsläget läser.",
    unset: "Ingen källkod.",
    decisions: [],
  },
} satisfies Record<AlinaEnvKey, EnvEntry>;

/** Sample customer turns for the model table. The router decides; nothing here picks a lane. */
interface RouteSample {
  turn: string;
  text: string;
  canAct?: boolean;
  buildConsent?: boolean;
  repairOnly?: boolean;
  hasAttachment?: boolean;
  codeContextMode?: "manifest";
  guest?: boolean;
}

const ROUTE_SAMPLES: RouteSample[] = [
  { turn: "Hälsning", text: "Hej!", canAct: true },
  { turn: "Vanlig fråga", text: "Vad kostar en egen domän?", canAct: true },
  { turn: "Fråga om sajten, med filöversikt", text: "Var ligger kontaktsidan?", canAct: true, codeContextMode: "manifest" },
  { turn: "Ändringsorder, befogenheter på", text: "Byt rubriken till Välkommen", canAct: true, buildConsent: true },
  { turn: "Ändringsorder, befogenheter av", text: "Byt rubriken till Välkommen" },
  { turn: "Ändringsönskemål", text: "Rubriken borde vara större", canAct: true },
  { turn: "Granskning", text: "Granska designen på sajten", canAct: true },
  { turn: "Felrapport", text: "Kontaktformuläret fungerar inte", canAct: true },
  { turn: "Inklistrad kod", text: "Vad gör const total = pris * antal?", canAct: true },
  { turn: "Bild med i turen", text: "Här är vår logga", canAct: true, hasAttachment: true },
  { turn: "Reparation efter hennes eget bygge", text: "Försök igen", canAct: true, repairOnly: true },
  { turn: "Utloggad besökare", text: "Granska designen på sajten", guest: true },
];

const LANE_LABEL: Record<OpenClawModelLane, string> = {
  fast: "Lätt",
  balanced: "Mellan",
  strong: "Stark",
};

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export interface DecisionRow {
  key: DecisionKey;
  date: string;
  area: string;
  /** Area and bold lead, used only to find rows about Alina. Never rendered. */
  matchText: string;
}

export interface AlinaRegisterInputs {
  decisions: DecisionRow[];
  envPolicy: { rules?: Array<{ key: string; classification?: string }> };
}

function compactCell(value: string): string {
  return value.replaceAll("\\|", "¦").replace(/\s+/gu, " ").trim();
}

/** Table rows (`| date | area | decision | source |`) and dated `###` sections of the decisions register. */
export function parseDecisionRows(markdown: string): DecisionRow[] {
  const rows: DecisionRow[] = [];
  for (const line of markdown.split(/\r?\n/u)) {
    const heading = /^###\s+(\d{4}-\d{2}-\d{2}):\s*(.+?)\s*$/u.exec(line);
    if (heading) {
      const [, date, area] = heading;
      rows.push({ key: `${date} · ${area}`, date, area, matchText: area });
      continue;
    }
    if (!/^\|\s*\d{4}-\d{2}-\d{2}\s*\|/u.test(line)) continue;
    const cells = line.split(/(?<!\\)\|/u).slice(1, -1).map(compactCell);
    const [date, area, decision = ""] = cells;
    if (!date || !area) continue;
    const lead = /^\*\*(.+?)\*\*/u.exec(decision)?.[1] ?? "";
    rows.push({ key: `${date} · ${area}`, date, area, matchText: `${area} ${lead}` });
  }
  return rows;
}

export function loadAlinaRegisterInputs(): AlinaRegisterInputs {
  return {
    decisions: parseDecisionRows(readFileSync(resolve(REPO_ROOT, DECISIONS_PATH), "utf8")),
    envPolicy: JSON.parse(readFileSync(resolve(REPO_ROOT, "config/env-policy.json"), "utf8")),
  };
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const ALINA_DECISION_PATTERN = /\b(?:Alinas?|Sajtagent\w*|OpenClaw\w*)\b|`OC_EDIT`/u;

function code(value: string): string {
  return `\`${value.replaceAll("`", "\\`")}\``;
}

function cell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\s+/gu, " ").trim();
}

function sourceLink(path: string): string {
  if (!existsSync(resolve(REPO_ROOT, path))) {
    throw new Error(`Alinas register links a missing file: ${path}`);
  }
  const name = path.split("/").at(-1) ?? path;
  const href = `../../${path}`.replaceAll(" ", "%20").replaceAll("[", "%5B").replaceAll("]", "%5D");
  return `[${code(name)}](${href})`;
}

function sourceLinks(paths: readonly string[]): string {
  return paths.length > 0 ? paths.map(sourceLink).join(", ") : "—";
}

function lanePhrase(route: OpenClawModelRoute): string {
  return `${LANE_LABEL[route.lane]} (${code(OPENCLAW_LANE_PRICE_MODELS[route.lane])})`;
}

function formatNumber(value: number): string {
  return value.toLocaleString("sv-SE").replaceAll("\u00a0", " ");
}

function limitsFromCode(): Limits {
  const webSearch = RATE_LIMITS["openclaw:agent-web-search"];
  if (!webSearch || webSearch.windowMs !== 60 * 60 * 1000) {
    throw new Error("Alinas register expects an hourly openclaw:agent-web-search rate limit.");
  }
  return {
    missionBudget: AGENT_MISSION_ACTION_BUDGET,
    missionResultMinutes: AGENT_MISSION_RESULT_TTL_MS / 60_000,
    readRounds: READ_FILES_MAX_ROUNDS,
    readFilesPerRound: READ_FILES_MAX_PATHS,
    codeSearchHits: CODE_SEARCH_MAX_HITS,
    componentQueries: COMPONENT_SEARCH_MAX_QUERIES,
    directoryQueries: REGISTRY_DIRECTORY_MAX_QUERIES,
    proposalItems: COMPONENT_PROPOSAL_MAX_ITEMS,
    webPerQuestion: WEB_LOOKUP_MAX_PER_QUESTION,
    webSearchPerHour: webSearch.maxRequests,
    domainNames: CHECK_DOMAIN_MAX_DOMAINS,
    quickEditOps: OPENCLAW_QUICK_EDIT_MAX_OPS,
    followups: MAX_FOLLOWUP_COUNT,
  };
}

function rateLimit(bucket: string): { maxRequests: number; windowMs: number } {
  const entry = RATE_LIMITS[bucket];
  if (!entry) throw new Error(`Alinas register expects the rate limit ${bucket}.`);
  return entry;
}

function perWindow(bucket: string): string {
  const { maxRequests, windowMs } = rateLimit(bucket);
  const window =
    windowMs === 60_000 ? "minut" : windowMs === 3_600_000 ? "timme" : windowMs === 86_400_000 ? "dygn" : `${windowMs} ms`;
  return `${formatNumber(maxRequests)} per ${window}`;
}

class DecisionIndex {
  private readonly rows: Map<DecisionKey, DecisionRow>;
  readonly referencedBy = new Map<DecisionKey, Set<string>>();

  constructor(rows: readonly DecisionRow[]) {
    this.rows = new Map(rows.map((row) => [row.key, row]));
  }

  ref(keys: readonly DecisionKey[], section: string, missing?: string): string {
    const parts = keys.map((key) => {
      if (!this.rows.has(key)) {
        throw new Error(`Alinas register cites a decision that is not in ${DECISIONS_PATH}: «${key}»`);
      }
      const sections = this.referencedBy.get(key) ?? new Set<string>();
      sections.add(section);
      this.referencedBy.set(key, sections);
      return `[${key}](../decisions/README.md)`;
    });
    if (missing) parts.push(`Ingen rad i beslutsregistret (koden hänvisar till ${missing})`);
    return parts.length > 0 ? parts.join("<br>") : "—";
  }

  aboutAlina(): DecisionRow[] {
    return [...this.rows.values()]
      .filter((row) => this.referencedBy.has(row.key) || ALINA_DECISION_PATTERN.test(row.matchText))
      .sort((left, right) => right.date.localeCompare(left.date) || left.area.localeCompare(right.area, "sv-SE"));
  }
}

function envClassification(envPolicy: AlinaRegisterInputs["envPolicy"]): Map<string, string> {
  const rules = envPolicy.rules ?? [];
  const described = new Set(Object.keys(ENV));
  const undescribed = rules
    .map((rule) => rule.key)
    .filter((key) => ENV_POLICY_PREFIX.test(key) && !described.has(key))
    .sort();
  if (undescribed.length > 0) {
    throw new Error(
      `Alinas register does not describe these env-policy keys: ${undescribed.join(", ")}. Add them to ENV in scripts/docs/alina-register.ts.`,
    );
  }
  return new Map(rules.map((rule) => [rule.key, rule.classification ?? "—"]));
}

function renderTools(limits: Limits, decisions: DecisionIndex): string[] {
  const groups = new Map<ToolEntry["group"], Array<[ActionType, ToolEntry]>>();
  for (const [id, entry] of Object.entries(TOOLS) as Array<[ActionType, ToolEntry]>) {
    const list = groups.get(entry.group) ?? [];
    list.push([id, entry]);
    groups.set(entry.group, list);
  }
  const lines: string[] = [];
  for (const [group, entries] of groups) {
    lines.push(`### ${group}`, "", "| Verktyg | Vad hon gör | Körs utan klick när | Kostar | Tak | Källa | Beslut |", "|---|---|---|---|---|---|---|");
    for (const [id, entry] of entries) {
      const direct = entry.power
        ? entry.direct.replace("{power}", `**${OPENCLAW_POWER_META[entry.power].label}**`)
        : entry.direct;
      lines.push(
        `| ${code(id)} | ${cell(entry.what)} | ${cell(direct)} | ${cell(entry.cost)} | ${cell(entry.limit?.(limits) ?? "—")} | ${sourceLinks(entry.sources)} | ${decisions.ref(entry.decisions, "Verktyg", entry.missingDecision)} |`,
      );
    }
    lines.push("");
  }
  return lines;
}

function renderPowers(decisions: DecisionIndex): string[] {
  const defaults = new Set<OpenClawPowerId>(OPENCLAW_BUILDER_DEFAULT_POWERS);
  const toolsByPower = new Map<OpenClawPowerId, string[]>();
  for (const [id, entry] of Object.entries(TOOLS) as Array<[ActionType, ToolEntry]>) {
    if (!entry.power) continue;
    toolsByPower.set(entry.power, [...(toolsByPower.get(entry.power) ?? []), id]);
  }
  return [
    "| Befogenhet | Vad den ger | På i en ny chatt | Verktyg som behöver den | Beslut |",
    "|---|---|---|---|---|",
    ...OPENCLAW_POWER_IDS.map((id) => {
      const meta = OPENCLAW_POWER_META[id];
      const tools = toolsByPower.get(id) ?? [];
      return `| **${cell(meta.label)}** (${code(id)}) | ${cell(meta.description)} | ${defaults.has(id) ? "Ja" : "Nej"} | ${
        tools.length > 0 ? tools.map(code).join(", ") : "—"
      } | ${decisions.ref(POWER_DECISIONS[id], "Befogenheter")} |`;
    }),
  ];
}

function renderLimits(limits: Limits): string[] {
  const guestDay = rateLimit("openclaw:chat:guest-day");
  const accountDay = rateLimit("openclaw:chat:account-day");
  const rows: Array<[string, string, string]> = [
    ["Automatiska åtgärder per kundmeddelande (uppdrag)", formatNumber(limits.missionBudget), "src/lib/openclaw/agent-action-consent.ts"],
    ["Väntan på byggresultat innan uppdraget släpps", `${formatNumber(limits.missionResultMinutes)} minuter`, "src/lib/openclaw/agent-action-consent.ts"],
    ["Läsrundor per fråga (filer, kod, register och webb tillsammans)", formatNumber(limits.readRounds), "src/lib/openclaw/read-files.ts"],
    ["Webbuppslag per fråga", formatNumber(limits.webPerQuestion), "src/lib/openclaw/web-lookup.ts"],
    ["Hennes webbsökningar per konto", perWindow("openclaw:agent-web-search"), "src/lib/rate-limit.ts"],
    ["Utskick i ett armerat mandat", `högst ${formatNumber(limits.followups)}`, "src/lib/openclaw/debug/armed-mandate.ts"],
    ["Chattens turer per inloggat konto", `${formatNumber(accountDay.maxRequests)} per dygn`, "src/lib/rate-limit.ts"],
    ["Chattens turer per utloggad besökare (IP)", `${formatNumber(guestDay.maxRequests)} per dygn`, "src/lib/rate-limit.ts"],
    ["Chattens turer per minut", perWindow("openclaw:chat"), "src/lib/rate-limit.ts"],
    ["Frågor i förberedelsen per projekt (utöver kontots dygnstak; stängt vid lagringsfel)", `${formatNumber(rateLimit("alina:preparation:project-day").maxRequests)} per dygn`, "src/lib/rate-limit.ts"],
    ["Frågor i förberedelsen per konto (utöver kontots dygnstak; stängt vid lagringsfel)", `${formatNumber(PREPARATION_ALINA_ACCOUNT_DAY_CAP)} per dygn`, "src/lib/openclaw/chat-quota.ts"],
    ["Meddelanden i historiken som skickas med", `inloggad ${formatNumber(OPENCLAW_CHAT_MAX_MESSAGES)}, utloggad ${formatNumber(OPENCLAW_GUEST_MAX_MESSAGES)}`, "src/lib/openclaw/message-validation.ts"],
    ["Tecken per meddelande", `inloggad ${formatNumber(OPENCLAW_CHAT_MAX_CONTENT_CHARS)}, utloggad ${formatNumber(OPENCLAW_GUEST_MAX_CONTENT_CHARS)}`, "src/lib/openclaw/message-validation.ts"],
  ];
  return [
    "| Tak | Värde | Källa |",
    "|---|---|---|",
    ...rows.map(([label, value, source]) => `| ${cell(label)} | ${cell(value)} | ${sourceLink(source)} |`),
    "",
    `Utloggade delar dessutom ett dygnstak (\`OPENCLAW_GUEST_DAILY_TURN_CAP\`, se «Flaggor»). Hela sajtens kod skickas med automatiskt bara när en inloggad ägares version är liten (\`OPENCLAW_SMALL_SITE_FULL_CODE_*\` i ${sourceLink("src/lib/openclaw/server-context.ts")}).`,
  ];
}

function renderModel(decisions: DecisionIndex): string[] {
  const rows = ROUTE_SAMPLES.map((sample) => {
    const input = {
      guest: sample.guest === true,
      messages: [{ role: "user" as const, content: sample.text }],
      codeContextMode: sample.codeContextMode,
      canAct: sample.canAct === true,
      buildConsent: sample.buildConsent === true,
      repairOnly: sample.repairOnly === true,
      hasAttachment: sample.hasAttachment === true,
    };
    const on = resolveOpenClawChatModelRoute({ ...input, enabled: true });
    const off = resolveOpenClawChatModelRoute({ ...input, enabled: false });
    return `| ${cell(sample.turn)} | ${cell(`«${sample.text}»`)} | ${lanePhrase(on)} · ${code(on.reason)} | ${lanePhrase(off)} · ${code(off.reason)} |`;
  });
  return [
    "Servern väljer modell för varje tur. Kunden och klienten kan inte välja. Tabellen är räknad nu med samma funktion som chatten använder (`resolveOpenClawChatModelRoute`). Exempeltexterna är bara exempel; regeln läser hela turen.",
    "",
    "| Turen | Exempel | Modellval på (`OPENCLAW_MODEL_ROUTING_ENABLED`) | Modellval av |",
    "|---|---|---|---|",
    ...rows,
    "",
    `Modellnamnen är gatewayns standard och prisgrund i \`llm_usage\`. Render kan byta dem med \`OPENCLAW_MODEL_*\` (${sourceLink("infra/openclaw/generate-config.mjs")}). Röstspåret i byggaren har regeln som golv (\`resolveAlinaVoiceChatRoute\`, ägarbeslut 2026-12-12): starka turer, frågor om problem och turer med öppna fynd går till hennes egen agent ${code(ALINA_INIT_ROUTE.agentId)} (${LANE_LABEL[ALINA_INIT_ROUTE.lane].toLowerCase()}), bara hälsning, tack, medhåll och beröm till snabbspåret (efter hennes fråga bara hälsning och tack) och övrigt till minst mellanspåret. Labbet \`/rosa\` går alltid till ${code(ALINA_INIT_ROUTE.agentId)}. Webbsökning och lästurer med bild går direkt till OpenAI via arbetsflödet \`openclaw_source_answer\` i modellmanifestet (${sourceLink("config/ai_models/manifest.json")}).`,
    "",
    `Hon eskalerar inte själv i dag: den starka modellen väljs av regeln ovan. Modellvalet per tur: ${decisions.ref([DECISION.modellval], "Modell")}. Att regeln byts mot strukturerade signaler och att hon eskalerar själv är D10 i ordvalsplanen och görs sist: ${decisions.ref([DECISION.tolkning], "Modell")}. Utloggade: ${decisions.ref([DECISION.gaster], "Modell")}.`,
  ];
}

function renderVoice(decisions: DecisionIndex): string[] {
  const values = ["", "accounts", "campaign", "accounts,campaign"];
  const yes = (value: boolean) => (value ? "Ja" : "Nej");
  const rows = values.map((value) => {
    const audience = parseAlinaAudience(value);
    return `| ${value ? code(value) : "Inget värde"} | ${yes(alinaAudienceAdmits(audience, { signedIn: true, admin: true }))} | ${yes(
      alinaAudienceAdmits(audience, { signedIn: true, admin: false }),
    )} | ${yes(alinaAudienceAdmits(audience, { signedIn: false, admin: false }))} | ${audience.campaign ? "Ja, sidans eget manus och rådkortets frågor i första bygget" : "Nej"} |`;
  });
  return [
    "Röst och bild kräver att talservern är konfigurerad (`ALINA_STUDIO_URL`, `ALINA_BRIDGE_TOKEN`). Vem som får den styrs av `ALINA_AVATAR_AUDIENCE`. Tabellen är räknad med samma funktion som servern använder.",
    "",
    "| `ALINA_AVATAR_AUDIENCE` | Admin | Inloggat konto | Utloggad | Besökaren på kampanjmejlets länk |",
    "|---|---|---|---|---|",
    ...rows,
    "",
    "| Rösttak | Standard | Källa |",
    "|---|---|---|",
    `| Per konto och dygn (\`ALINA_USER_DAILY_USD\`) | ${formatNumber(ALINA_SPEECH_DEFAULT_USER_USD)} USD | ${sourceLink("src/lib/avatar/alina-speech-budget.ts")} |`,
    `| Alla tillsammans per dygn (\`ALINA_GLOBAL_DAILY_USD\`) | ${formatNumber(ALINA_SPEECH_DEFAULT_GLOBAL_USD)} USD | ${sourceLink("src/lib/avatar/alina-speech-budget.ts")} |`,
    `| Per kampanjsida och dygn (\`ALINA_CAMPAIGN_PAGE_DAILY_USD\`) | ${formatNumber(ALINA_SPEECH_DEFAULT_CAMPAIGN_USD)} USD | ${sourceLink("src/lib/avatar/alina-speech-budget.ts")} |`,
    `| Tecken per uppläst svar | ${formatNumber(ALINA_SPEECH_MAX_CHARS)} | ${sourceLink("src/lib/avatar/alina-speech-budget.ts")} |`,
    `| Talserverns nödbroms per månad (\`ALINA_MONTHLY_STOP_USD\`, sätts på RunPod) | Se beslutet | ${sourceLink("infra/alina/README.md")} |`,
    "",
    `Når ett tak svarar hon i text. Beslut: ${decisions.ref([DECISION.rost, DECISION.rostMejl, DECISION.publiken, DECISION.manadstak], "Röst och bild")}.`,
  ];
}

function renderCampaign(decisions: DecisionIndex): string[] {
  const rows: Array<[string, string, string]> = [
    ["Frågor på förslagssidan", `högst ${formatNumber(ALINA_MAX_QUESTIONS)}`, "src/lib/kostnadsfri/alina-questions.ts"],
    ["Tecken i ett fritextsvar", formatNumber(ALINA_FREE_TEXT_MAX), "src/lib/kostnadsfri/alina-questions.ts"],
    ["Stilar att välja (utöver «Som utkastet»)", ALINA_STYLES.map((style) => style.label).join(", "), "src/lib/kostnadsfri/alina-style.ts"],
    ["Branscher och varianter med egen plan", formatNumber(ALINA_PLAN_KEYS.length), "src/lib/kostnadsfri/alina-plan.ts"],
    ["Råd på rådkortet", `högst ${formatNumber(ALINA_BUILD_TIP_MAX)}`, "src/lib/kostnadsfri/alina-build-guide.ts"],
    ["Rådkortets första fråga", `«${ALINA_BUILD_GOAL_PROMPT}»`, "src/lib/kostnadsfri/alina-build-guide.ts"],
    ["Följdfrågor på rådkortet, efter den första", `högst ${formatNumber(ALINA_BUILD_QUESTION_MAX)}`, "src/lib/kostnadsfri/alina-build-guide.ts"],
    ["Tecken i ett eget svar på rådkortet (stannar i webbläsaren)", formatNumber(ALINA_BUILD_ANSWER_MAX), "src/lib/kostnadsfri/alina-build-guide.ts"],
    [
      "Rådkortets frågor med röst: kampanjlänkens pass efter byggstarten",
      `högst ${formatNumber(ALINA_BUILD_GUIDE_VOICE_MS / 3_600_000)} timmar`,
      "src/lib/kostnadsfri/alina-build-voice.ts",
    ],
  ];
  return [
    "Allt på förslagssidan och rådkortet är fast manus per bransch: inget modellanrop och ingen kostnad. Hälsningen säger kontaktens förnamn bara när `campaign` finns i `ALINA_AVATAR_AUDIENCE`.",
    "",
    "| Vad | Värde | Källa |",
    "|---|---|---|",
    ...rows.map(([label, value, source]) => `| ${cell(label)} | ${cell(value)} | ${sourceLink(source)} |`),
    "",
    `Beslut: ${decisions.ref([DECISION.direktlank, DECISION.kub, DECISION.rad, DECISION.fragor, DECISION.forstaBygget, DECISION.rostMejl], "Kampanjsidan")}. Vägen steg för steg, räknad ur koden: kartan \`/atlas/alina\`.`,
  ];
}

function renderEnv(envPolicy: AlinaRegisterInputs["envPolicy"], decisions: DecisionIndex): string[] {
  const classes = envClassification(envPolicy);
  const defaults: Record<string, string> = {
    userUsd: formatNumber(ALINA_SPEECH_DEFAULT_USER_USD),
    globalUsd: formatNumber(ALINA_SPEECH_DEFAULT_GLOBAL_USD),
    campaignUsd: formatNumber(ALINA_SPEECH_DEFAULT_CAMPAIGN_USD),
  };
  const rows = (Object.entries(ENV) as Array<[AlinaEnvKey, EnvEntry]>).map(([key, entry]) => {
    const unset = entry.unset.replace(/\{(\w+)\}/gu, (_match, name: string) => {
      const value = defaults[name];
      if (value === undefined) throw new Error(`Unknown placeholder {${name}} in ENV.${key}`);
      return value;
    });
    return `| ${code(key)} | ${cell(entry.controls)} | ${cell(unset)} | ${code(classes.get(key) ?? "saknas i env-policy")} | ${decisions.ref(entry.decisions, "Flaggor")} |`;
  });
  return [
    "Värdena står i Vercel och läses aldrig hit. Kolumnen «Utan värde» säger vad koden gör när variabeln saknas. «Klass» kommer från `config/env-policy.json`. Detaljer per variabel: [ENV](../ENV.md).",
    "",
    "| Variabel | Vad den styr | Utan värde | Klass | Beslut |",
    "|---|---|---|---|---|",
    ...rows,
    "",
    `Utanför Vercel: gatewayns modeller (\`OPENCLAW_MODEL_*\`) sätts i Render och talserverns nödbroms i RunPod. Se ${sourceLink("docs/runbooks/openclaw-gateway.md")} och ${sourceLink("infra/alina/README.md")}.`,
  ];
}

function renderForbidden(limits: Limits, decisions: DecisionIndex): string[] {
  return [
    "Varje rad är en spärr som finns i koden i dag. Registret lägger inte till några egna. Där inget beslut står finns spärren bara i koden, utan rad i beslutsregistret.",
    "",
    "| Alina får inte | Så hindras det | Källa | Beslut |",
    "|---|---|---|---|",
    ...FORBIDDEN.map((entry) => {
      const decision =
        entry.decisions.length === 0 && !entry.missingDecision
          ? "Inget beslut, bara koden"
          : decisions.ref(entry.decisions, "Får inte", entry.missingDecision);
      return `| ${cell(entry.rule)} | ${cell(entry.how.replace("{missionBudget}", formatNumber(limits.missionBudget)))} | ${sourceLinks(entry.sources)} | ${decision} |`;
    }),
  ];
}

function renderCosts(decisions: DecisionIndex): string[] {
  const rows: Array<[string, string, string[], DecisionKey[]]> = [
    ["Samtalet med henne", "Kunden betalar inget: chatten drar inga credits. Sajtmaskin betalar modellen, och varje tur loggas i `llm_usage`.", ["src/lib/openclaw/gateway-usage.ts"], [DECISION.gaster]],
    ["Bygge, reparation eller snabbändring som hon startar", "Kunden, exakt som när kunden själv skickar.", ["src/lib/openclaw/builder-bridge.ts"], [DECISION.mandat]],
    ["Hennes webbsökning", "Sajtmaskin, inom taken nedan.", ["src/lib/openclaw/agent-web-search.server.ts"], []],
    ["Röst och bild", "Sajtmaskin, inom dygnstak och talserverns månadsbroms.", ["src/lib/avatar/alina-speech-budget.ts"], [DECISION.rost, DECISION.manadstak]],
    ["Förslagssidan och rådkortet", "Ingen: fast manus utan modellanrop.", ["src/lib/kostnadsfri/alina-questions.ts", "src/lib/kostnadsfri/alina-build-guide.ts"], [DECISION.direktlank]],
    ["Video", "Kunden, efter att ha sett och godkänt priset.", ["src/lib/openclaw/video-proposal.ts"], []],
    ["Bild i Skapa media", "Kunden, efter att ha sett och godkänt priset.", ["src/lib/openclaw/image-proposal.ts"], []],
  ];
  return [
    "| Vad | Vem betalar | Källa | Beslut |",
    "|---|---|---|---|",
    ...rows.map(([label, payer, sources, refs]) => `| ${cell(label)} | ${cell(payer)} | ${sourceLinks(sources)} | ${decisions.ref(refs, "Kostnad")} |`),
  ];
}

function renderSurfaces(decisions: DecisionIndex): string[] {
  return [
    "| Var | Vem möter henne | Vad hon gör där | Källa | Beslut |",
    "|---|---|---|---|---|",
    ...SURFACES.map(
      (entry) =>
        `| ${cell(entry.surface)} | ${cell(entry.who)} | ${cell(entry.what)} | ${sourceLinks(entry.sources)} | ${decisions.ref(entry.decisions, "Var Alina finns")} |`,
    ),
  ];
}

function renderDecisions(decisions: DecisionIndex): string[] {
  const rows = decisions.aboutAlina().map((row) => {
    const sections = [...(decisions.referencedBy.get(row.key) ?? [])];
    return `| ${row.date} | ${cell(row.area)} | ${sections.length > 0 ? sections.join(", ") : "Nämner Alina"} |`;
  });
  return [
    `Raderna i [beslutsregistret](../decisions/README.md) som registret hänvisar till, och alla andra rader vars område eller rubrik nämner Alina, Sajtagenten eller OpenClaw. Sök på datum och område i beslutsregistret; texten skrivs inte av här.`,
    "",
    "| Datum | Område | Används i |",
    "|---|---|---|",
    ...rows,
  ];
}

export function renderAlinaRegister(inputs: AlinaRegisterInputs, sources: readonly string[]): string {
  const limits = limitsFromCode();
  const decisions = new DecisionIndex(inputs.decisions);
  const toolCount = Object.keys(TOOLS).length;
  // Sections that cite decisions render before the decision list reads the references.
  const body = [
    "## Var Alina finns",
    "",
    ...renderSurfaces(decisions),
    "",
    "## Vad hon kan göra",
    "",
    `Hon har ${toolCount} verktyg. Alla finns bara i byggarens chatt, för inloggad ägare av chatten. Hon använder högst ett verktyg per svar. Ett verktyg som inte får köras direkt visas som ett kort med en knapp.`,
    "",
    `Listan är typen \`OpenClawAction\` i ${sourceLink("src/lib/openclaw/text-field-actions.ts")}. Ett nytt verktyg där ger typfel tills det har en rad i \`TOOLS\` i [\`alina-register.ts\`](../../scripts/docs/alina-register.ts); sedan skriver \`npm run docs:generate\` in det här.`,
    "",
    ...renderTools(limits, decisions),
    "## Befogenheter",
    "",
    `Sköldknappen i chatten har tre befogenheter. De gäller bara när \`OC_EDIT\` är på (${sourceLink("src/lib/openclaw/powers.ts")}). Kunden kan stänga av dem per chatt. Läsning är ingen befogenhet.`,
    "",
    ...renderPowers(decisions),
    "",
    "## Vad det kostar",
    "",
    ...renderCosts(decisions),
    "",
    "## Tak och gränser",
    "",
    ...renderLimits(limits),
    "",
    "## Vad hon inte får",
    "",
    ...renderForbidden(limits, decisions),
    "",
    "## Modell",
    "",
    ...renderModel(decisions),
    "",
    "## Röst och bild",
    "",
    ...renderVoice(decisions),
    "",
    "## Kampanjsidan",
    "",
    ...renderCampaign(decisions),
    "",
    "## Flaggor och miljövariabler",
    "",
    ...renderEnv(inputs.envPolicy, decisions),
    "",
  ];
  return [
    "> **GENERATED FILE — DO NOT EDIT MANUALLY**",
    ">",
    ...sources.map((source) => `> Source: ${code(source)}`),
    `> Generator: ${code("scripts/docs/generate-contract-docs.mjs")}`,
    "",
    "# Alinas register",
    "",
    "Alina är Sajtmaskins assistent. I koden heter hon `sajtagenten` (OpenClaw). Här står vad hon kan göra, för vem och när, vad hon inte får, vad det kostar, vad som styr det och vilket ägarbeslut som ligger bakom.",
    "",
    "Tabellerna läses ur koden. När koden ändras blir `npm run docs:check` rött tills registret skrivs om med `npm run docs:generate`. Förklaringarna står i [`alina-register.ts`](../../scripts/docs/alina-register.ts) och måste täcka varje verktyg, befogenhet och variabel. Besluten skrivs inte av; de länkas till [beslutsregistret](../decisions/README.md). Mer om hur hon arbetar i byggaren: [Alina i buildern](../concepts/sajtagenten.md).",
    "",
    ...body,
    "## Besluten",
    "",
    ...renderDecisions(decisions),
    "",
  ].join("\n");
}
