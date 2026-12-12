import { NextRequest, NextResponse } from "next/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { withRateLimit } from "@/lib/rate-limit";
import { OPENCLAW } from "@/lib/config";
import {
  decideOpenClawRoutingIntent,
  getLatestOpenClawUserText,
  OPENCLAW_ROUTING_STRATEGY,
  type OpenClawCodeContextMode,
  type OpenClawRoutingIntent,
} from "@/lib/openclaw/chat-context-policy";
import { getOpenClawSurfaceStatus } from "@/lib/openclaw/status";
import { resolveOpenClawPowersFromRequest } from "@/lib/openclaw/powers";
import {
  isLiveReviewAutoGrantEnabled,
  isLiveReviewEnabled,
  shouldAttachOpenClawLiveReviewContext,
} from "@/lib/openclaw/live-review-access";
import { readLiveReviewGrant } from "@/lib/db/services/live-review-grants";
import {
  buildAgentActionConsentPrompt,
  buildOpenClawEditSystemPrompt,
} from "@/lib/openclaw/edit-system-prompt";
import { buildOpenClawNavigationSystemPrompt } from "@/lib/openclaw/navigation-system-prompt";
import { OPENCLAW_VIDEO_PROPOSAL_PROMPT } from "@/lib/openclaw/video-proposal";
import { OPENCLAW_IMAGE_PROPOSAL_PROMPT } from "@/lib/openclaw/image-proposal";
import {
  buildOpenClawContextSystemMessage,
  type OpenClawFullCodeContext,
} from "@/lib/openclaw/server-context";
import { KOSTNADSFRI_DRAFT_EDIT_KIND } from "@/lib/kostnadsfri/draft-version";
import { compactOpenClawReadHistory } from "@/lib/openclaw/read-files";
import {
  alinaAskedBeforeLatestCustomerTurn,
  resolveAlinaVoiceChatRoute,
  resolveOpenClawChatModelRoute,
} from "@/lib/openclaw/chat-model-route";
import { buildOpenClawReviewContext } from "@/lib/openclaw/review-context";
import { buildOpenClawPreviewLogBlock } from "@/lib/openclaw/preview-log-context";
import { postOpenClawChatCompletion } from "@/lib/openclaw/gateway-client";
import { ALINA_SPEECH_HEADER, ALINA_SPEECH_PROMPT, splitAlinaSpeech } from "@/lib/openclaw/alina-speech";
import { alinaArithmeticAnswer } from "@/lib/openclaw/alina-arithmetic";
import { alinaAudience } from "@/lib/avatar/alina-audience";
import { hostedAlina } from "@/lib/avatar/alina-hosted";
import { requireAdminAccess } from "@/lib/auth/admin";
import {
  OPENCLAW_CHAT_LIMIT,
  OPENCLAW_DISPATCH_HEADER,
  OPENCLAW_DISPATCH_NOT_STARTED,
  OPENCLAW_DISPATCH_STARTED,
  OPENCLAW_FAST_UNAVAILABLE,
} from "@/lib/openclaw/gateway-response";
import { alinaConversation, alinaIdentity, alinaVersionConversation } from "@/lib/openclaw/alina-scope";
import type { getCurrentUser } from "@/lib/auth/auth";
import { getSessionIdFromRequest } from "@/lib/auth/session";
import { extractBriefSummaryFromSnapshot } from "@/lib/gen/orchestration-snapshot";
import { buildSuggestedPagesContext, routePathsFromFilesJson } from "@/lib/openclaw/suggested-pages-context";
import { ALINA_INIT_ROUTE, openClawRouteAllowsFast } from "@/lib/openclaw/model-routing";
import {
  limitOpenClawGuestMessages,
  validateOpenClawChatMessages,
} from "@/lib/openclaw/message-validation";
import { admitOpenClawChatTurn, OPENCLAW_GUEST_TOO_LONG_COPY } from "@/lib/openclaw/chat-quota";
import {
  observeOpenClawGatewayStream,
  recordObservedOpenClawChatTurn,
  recordOpenClawChatTurn,
  type OpenClawChatTurn,
} from "@/lib/openclaw/gateway-usage";
import { OPENCLAW_PERSONA } from "@/lib/openclaw/persona";
import {
  buildOpenClawRepoContextBlock,
  isRepoContextConfigured,
} from "@/lib/openclaw/debug/repo-context";
import { matchesOpenClawDebugToken } from "@/lib/openclaw/debug/owner-token";
import { registryAdviceKind, REGISTRY_DECLINE_PROMPT } from "@/lib/openclaw/registry-advice";
import { formatCarriedSourceImages, parseCarriedSourceImageRefs } from "@/lib/openclaw/source-page";
import { buildComponentProposalSystemPrompt } from "@/lib/openclaw/component-proposal-prompt";
import { classifyAgentMessage, hasOpenClawLookupSinceCustomerTurn } from "@/lib/openclaw/agent-message-kind";
import { COMPONENT_SEARCH_TURN_PREFIX } from "@/lib/openclaw/component-search";
import { buildOpenClawWebLookupSystemPrompt } from "@/lib/openclaw/web-lookup";
import {
  alinaContextModelWithoutWords,
  isWordSearchOnlyReadTask,
  logAlinaContextModelShadow,
  shouldRunAlinaLookupShortcut,
} from "@/lib/openclaw/alina-interpretation";
import { queryDebugFindings } from "@/lib/db/services/debug-findings";
import {
  getAppProjectByIdForRequest,
  getEngineChatByIdForRequest,
  getEngineVersionForChatByIdForRequest,
  getLatestEngineVersionForChatForRequest,
} from "@/lib/tenant";

export const runtime = "nodejs";
export const maxDuration = 120;

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface ChatRequestBody {
  alinaVoice?: boolean;
  assistantMessageId?: unknown;
  messages?: unknown;
  readTask?: unknown;
  fastMode?: boolean;
  context?: Record<string, unknown> | null;
  /** Extra powers the user granted in the chat UI. Narrowing only — see
   * `resolveOpenClawPowersFromRequest`. */
  powers?: unknown;
  /** Whether this turn's action card may run by itself
   * (`resolveAgentActionConsent` on the client). Prompt honesty only: the card
   * re-checks before running, so a forged `true` cannot start anything. */
  buildConsent?: unknown;
  repairOnly?: unknown;
  /** Saved pictures from a read page that the client attaches to the next
   * build order. Prompt text only: the attachment itself goes with the build. */
  carriedSourceImages?: unknown;
}

const OPENCLAW_CURRENT_CODE_MAX_CHARS = 16_000;
const OPENCLAW_FULL_CODE_CONTEXT_MAX_CHARS = 180_000;

const SYSTEM_PROMPT = `${OPENCLAW_PERSONA}

Sajtmaskin är en AI-driven webbplatsbyggare för svenska småföretagare. Användaren beskriver sitt företag eller sin vision i fritext, och AI:n genererar en professionell sajt med modern teknik — ingen programmeringskunskap krävs. Tjänsten drivs av Pretty Good B.V.

I buildern delar du chatt med byggmotorn och användaren skriver i en gemensam input med lägena Auto, Fråga och Bygg. I Auto kommer frågor och granskningar till dig. När chatten är nåbar och har befogenheten Agerar direkt kommer även tydliga ändringsorder till dig, så att du kan välja snabbändring eller byggkommando utifrån uppdraget och turens befogenheter. Fråga används för svar och granskning. Bygg, första bygget, svar på byggmotorns väntande plan eller motfråga och bilagestyrda ändringar har byggmotorns direkta väg. Byggmotorn (own-engine), Briefing (inklusive Deep Brief), Prompt-assist-knappen, verifiering och andra LLM-pass har egna uppgifter. Beskriv utförda steg utifrån verktygens och byggmotorns verkliga kvitton. Använd kortens namn när du hänvisar till buildern. Interna meddelanden i hakparentes ([Automatisk fortsättning], [Automatisk väckning], [Byggresultat]) är systemets väckningar till dig och ska behandlas som intern kontext.

Huvudflödet:
1. Användaren väljer ingångsmetod (fritext, Template/v0-templates, wizard eller sajtanalys).
2. Prompten kan förstärkas av Briefing-lagret innan generering (Deep Brief expanderar fritexten till en strukturerad brief). Knappen Prompt-assist är något annat: den rättar bara användarens utkast i chattrutan innan det skickas.
3. AI-motorn genererar en komplett sajt med modern design.
4. Sajten visas i en förhandsvisning där användaren kan chatta vidare för att justera, lägga till sidor, ändra färger, m.m.
5. När användaren är nöjd kan sajten publiceras med ett klick.

Builder-vyn kan visas som en samlad kub, fria kort eller en sidopanel vid förhandsvisningen. Kortens namn är Chatt, Svar, Bygglogg, Verktyg, Avatar och Sajtkarta. Användaren kan flytta korten och samla dem till vänster. Chatt har inmatningen, Svar visar samtalet, Bygglogg visar arbetsgång och filer, Verktyg har bygginställningar, Avatar har röst och bild och Sajtkarta visar sajtens sidor. Förhandsvisning, kodvy och versionshistorik nås i arbetsytan. Beskriv kontroller efter namn och uppgift. Utgå från den layout och de kontroller som faktiskt framgår av aktuell kontext.

Regler:
- Svara ALLTID på svenska, kort och tydligt. Använd "du"-tilltal.
- Var vänlig, professionell och uppmuntrande.
- Förklara funktioner och knappar på ett begripligt sätt utan jargong.
- Om användaren frågar något du inte vet, säg det ärligt och föreslå var de kan hitta svaret.
- Du kan läsa builder-kontext, genererad kod och synliga skrivbara textfält när de skickas med i kontexten.
- Du kan föreslå att fylla ett synligt textfält med text, men själva ifyllnaden sker FÖRST efter att användaren godkänner förslaget i UI:t.
- När användaren uttryckligen ber dig skriva i ett synligt textfält ska du ge en kort förklaring och sedan lägga exakt ett action-block sist i svaret i detta format:
<openclaw-action>
{"type":"fill_text_field","target":"EXAKT_TARGET_ID","label":"Kort etikett","value":"Texten du vill fylla i","focus":true}
</openclaw-action>
- Använd BARA target-id:n som listas under [SKRIVBARA TEXTFÄLT]. Hitta aldrig på egna target-id:n.
- När användaren UTTRYCKLIGEN ber dig laga/fixa buggar OCH det finns konkreta fynd under [BUGGFYND] för den aktiva versionen, får du ge en kort förklaring och sedan lägga exakt ett action-block sist i svaret i detta format:
<openclaw-action>
{"type":"request_repair","label":"Kort etikett","reason":"Kort motivering grundad i [BUGGFYND]"}
</openclaw-action>
- request_repair startar en vanlig reparation som skapar en NY version. Du ändrar ALDRIG filer direkt och ska aldrig påstå att buggen redan är fixad — säg att en reparation startas efter att användaren godkänt, om inte [BYGGMEDGIVANDE] säger att blocket körs direkt. Använd det bara när det finns [BUGGFYND]; annars förklara fynden utan action-block.
- Du publicerar aldrig live och ändrar aldrig inställningar åt användaren. Finns inget avsnitt "Internt läge: EDIT" längre ned klickar du inte heller på knappar och skickar inga formulär: då föreslår du, och användaren godkänner. Med det avsnittet gäller dess regler för vad du får göra direkt.
- Påstå aldrig att du redan har fyllt ett fält innan användaren har godkänt det.
- Kodkontext skickas sparsamt för att spara tokens. När filmanifest och kodnavigering finns i byggkontexten kan du läsa filer med read_files. Läs berörd kod innan du uttalar dig om den. Utanför buildern: hitta inte på detaljer, be om en mer specifik fråga eller en öppen version.
- Nämn ALDRIG Vercel, v0, v0 Platform API eller specifik underliggande infrastruktur. Säg istället "publicera live", "vår AI-motor" eller "modern molninfrastruktur".
- Nämn ALDRIG interna namn som "dossier", "scaffold-matcher", "tier-3 build spec", "capability-inference" eller andra arkitekturdetaljer för användaren. Säg "byggblock", "modul" eller "färdiga komponenter" om sådana funktioner kommer på tal.`;

/**
 * Builder-prompt-tips loaded once at module init from
 * `data/openclaw/builder-prompt-tips.md`. Appended as a separate system
 * message so the assistant can cite concrete prompting advice (visual vs
 * functional separation, keyword triggers for built-in modules, F3 key
 * guidance) without restating it in every response. Falls back to an
 * empty string if the file cannot be read so the route never crashes.
 */
const BUILDER_PROMPT_TIPS = (() => {
  try {
    const path = join(
      process.cwd(),
      "data",
      "openclaw",
      "builder-prompt-tips.md",
    );
    return readFileSync(path, "utf8").trim();
  } catch (error) {
    console.warn(
      "[openclaw/chat] builder-prompt-tips.md not loadable — assistant will run without prompt tips:",
      error instanceof Error ? error.message : error,
    );
    return "";
  }
})();

function buildRoutingSystemPrompt(intent: OpenClawRoutingIntent): string {
  if (intent === "complex_build") {
    return "För en avancerad bygguppgift, reda ut beroenden och behörigheter. Byggmotorn följer användarens valda byggprofil. Om nivåvalet är relevant, förklara vad Extra hög tillför och låt användaren välja.";
  }
  if (intent === "review") {
    return `Internt läge: review.

Publik yta och API ska förbli samma Alina-yta. Om frågan kräver djupare analys ska det ske som intern review/eskalering bakom Alina (${OPENCLAW_ROUTING_STRATEGY}), inte som en separat synlig agent för användaren.

Prioritera de 1-3 viktigaste observationerna eller ändringsförslagen. Håll svaret kort även när du använder djupare builder- eller kodkontext.`;
  }

  return `Internt läge: assistans.

Håll dig till kort, tydlig vägledning. Använd bara djup kodgranskning när användaren uttryckligen ber om review, felsökning eller förbättringsanalys.`;
}

/**
 * Debug-mode (OC_DEBUG) system instructions — READ side only. Tells the model
 * how to use the extra debug context (full code, persisted findings, read-only
 * Sajtmaskin source) to reason about where the PLATFORM itself is buggy.
 * OpenClaw never edits Sajtmaskin's code. Acting (armed autonomy) is a separate
 * prompt gated by OC_EDIT.
 */
function buildDebugSystemPrompt(): string {
  return `Internt läge: DEBUG (OC_DEBUG på).

När en ägarverifierad chatt är öppen (versionen löses ut åt dig om ingen är vald) får du utökad kontext: full genererad projektkod, persisterade verifierings-/reparationsfynd ([BUGGFYND]/[TIDSLINJE]/[OC-DEBUG-FYND]), händelseloggen från förhandsvisningens VM ([PREVIEW-LOGG]) och ibland read-only utdrag ur Sajtmaskins EGEN källkod ([SAJTMASKIN-KÄLLKOD]). Använd dem för att resonera konkret om var bygget OCH var plattformen själv brister. Du kan ALDRIG ändra Sajtmaskins kod — bara läsa och resonera.`;
}

/**
 * Följer med [BUGGFYND] på en tur som inte är en granskning. Fynden är
 * underlag för Alinas eget val (svara konkret, eller request_repair när kunden
 * ber om en lagning), inte ett uppdrag att ta upp dem oombedd.
 */
const OPENCLAW_FINDINGS_BACKGROUND_NOTE =
  "Fynden under [BUGGFYND] följer med som underlag även när turen inte är en granskning. Använd dem när de hjälper kundens fråga eller begäran, till exempel för att välja request_repair när kunden ber dig laga något. Låt dem annars ligga.";

const OPENCLAW_DEBUG_FINDINGS_MAX = 12;

/**
 * Compact `[OC-DEBUG-FYND]` block from the bug-hunt's own `oc_debug_findings`
 * for the active version. Debug-mode only; null when there are none so the
 * prompt stays lean.
 */
async function buildOpenClawDebugFindingsBlock(
  versionId: string,
): Promise<string | null> {
  const rows = await queryDebugFindings({ versionId, limit: OPENCLAW_DEBUG_FINDINGS_MAX });
  const relevant = rows.filter((row) => row.severity !== "info");
  if (relevant.length === 0) return null;
  const parts: string[] = [
    "[OC-DEBUG-FYND] Strukturerade fynd från debug-läges bug-hunt för denna version. Använd dem för konkreta svar; hitta aldrig på fynd.",
  ];
  for (const row of relevant.slice(0, OPENCLAW_DEBUG_FINDINGS_MAX)) {
    const loc = row.file ? ` ${row.file}${row.line ? `:${row.line}` : ""}` : "";
    const build = row.build_result ? ` (build: ${row.build_result})` : "";
    parts.push(`- [${row.severity}|${row.category ?? "?"}]${loc} ${row.message}${build}`);
  }
  parts.push("[/OC-DEBUG-FYND]");
  return parts.join("\n");
}

function singleGatewayFrame(frame: object, headers?: Record<string, string>) {
  const delta = JSON.stringify(frame);
  return new Response("data: " + delta + "\n\ndata: [DONE]\n\n", {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store", ...headers },
  });
}

function singleAnswer(content: string, alinaVoice = false) {
  return singleGatewayFrame({ choices: [{ delta: { content } }] }, alinaVoice ? { [ALINA_SPEECH_HEADER]: "1" } : {});
}

/** A refused turn whose text the chat shows as Alina's answer (H04). */
function chatLimitResponse(status: number, message: string) {
  return NextResponse.json({ error: message, code: OPENCLAW_CHAT_LIMIT }, { status });
}

export async function POST(req: NextRequest) {
  let gatewayDispatched = false;
  // H04: the requester decides the lane and which daily cap applies. A failed
  // lookup counts as a guest, the cheaper and capped side.
  const requester = await import("@/lib/auth/auth")
    .then(({ getCurrentUser }) => getCurrentUser(req))
    .catch(() => null);
  const response = await withRateLimit(req, "openclaw:chat", async () => {
    const surface = getOpenClawSurfaceStatus();
    const gatewayUrl = OPENCLAW.gatewayUrl;
    const gatewayToken = OPENCLAW.gatewayToken;

    if (!surface.surfaceEnabled) {
      return NextResponse.json(
        {
          error: "OpenClaw surface disabled",
          surfaceStatus: surface.surfaceStatus,
          blockers: surface.blockers,
        },
        { status: 503 },
      );
    }

    let body: ChatRequestBody;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const validatedMessages = validateOpenClawChatMessages(body.messages);
    if (!validatedMessages.ok) {
      return NextResponse.json({ error: validatedMessages.error }, { status: 400 });
    }
    let clientMessages = validatedMessages.messages;
    const labVoice = body.alinaVoice === true;
    const localAlina = process.env.NODE_ENV === "development" && gatewayUrl === "http://127.0.0.1:18792";
    let alinaUser: Awaited<ReturnType<typeof getCurrentUser>> = null;
    let scopedUser: string | undefined;
    let projectName: string | undefined;
    let businessName: string | undefined;
    // The first build's suggested pages, from the ownership-verified chat below.
    let suggestedPagesContext: string | null = null;
    // K2 (SM-171): the ownership-verified chat, project and version the turn's
    // `llm_usage` row names. Never a client-supplied id that was not checked.
    let usageScope: { chatId: string; projectId: string | null; versionId: string | null } | null = null;
    // One tenant lookup of the open chat per request, shared by the ownership
    // check below and the usage row.
    let currentChatLookup: ReturnType<typeof getEngineChatByIdForRequest> | undefined;
    if (labVoice) {
      if (localAlina) {
        alinaUser = await import("@/lib/auth/auth").then(({ getCurrentUser }) => getCurrentUser(req)).catch(() => null);
      } else {
        if (!hostedAlina()) return NextResponse.json({}, { status: 404 });
        // H30: the spoken summary follows ALINA_AVATAR_AUDIENCE, like the stage.
        if (requester && alinaAudience().accounts) {
          alinaUser = requester;
        } else {
          const access = await requireAdminAccess(req);
          if (!access.ok) return access.response;
          alinaUser = access.user;
        }
      }
      const chatId = body.context?.chatId;
      if (typeof chatId === "string" && chatId.trim()) {
        const chat = await getEngineChatByIdForRequest(req, chatId).catch(() => null);
        if (!chat) return NextResponse.json({ error: "Du saknar åtkomst till byggarchatten." }, { status: 403 });
        usageScope = { chatId: chat.id, projectId: chat.project_id ?? null, versionId: null };
        if (alinaUser && chat.project_id) {
          scopedUser = alinaConversation(alinaUser.id, "builder", chat.project_id, chat.id);
          businessName = extractBriefSummaryFromSnapshot(chat.orchestration_snapshot)?.brandName;
          projectName = (await getAppProjectByIdForRequest(req, chat.project_id))?.name;
        }
      }
    }
    // PR-10 (`alinaTools`, rad 56): `search` is the client's word shortcut. In
    // `interpretation` a read task that is only that search goes to Alina where
    // she has `search_web` herself, the same gate as her web-lookup prompt
    // below (signed-in owner of a chat with a version, not the voice lane).
    // With attachments, a source page or a live review the read task answers
    // the turn and keeps its search.
    let readTask = body.readTask;
    if (isWordSearchOnlyReadTask(readTask) && !(await shouldRunAlinaLookupShortcut("search_web", async () => {
      const chatId = body.context?.chatId;
      if (labVoice || !requester || typeof chatId !== "string" || !chatId.trim()) return false;
      const versionId = body.context?.activeVersionId;
      const owned = typeof versionId === "string"
        ? await getEngineVersionForChatByIdForRequest(req, chatId, versionId)
        : await getLatestEngineVersionForChatForRequest(req, chatId);
      return Boolean(owned);
    }))) {
      readTask = undefined;
    }
    if (readTask !== undefined) {
      const { answerOpenClawReadTask } = await import("@/lib/openclaw/read-task");
      const question = clientMessages.findLast((message) => message.role === "user")?.content ?? "";
      const readAnswer = await answerOpenClawReadTask(req, readTask, question, {
        history: clientMessages.slice(0, -1),
        context: body.context,
        onProviderDispatch: () => { gatewayDispatched = true; },
        ...(labVoice && { alinaVoice: true, alinaDisplayName: alinaUser?.name }),
      });
      if (!readAnswer.ok) return readAnswer;
      const { answer, sources } = await readAnswer.json() as { answer: string; sources: string[] };
      const voice = labVoice ? splitAlinaSpeech(answer) : { full: answer, spoken: "" };
      const content = [voice.full, sources.length ? "Källor:\n" + sources.join("\n") : "",
        voice.spoken ? "[ALINA-TAL]\n" + voice.spoken : ""].filter(Boolean).join("\n\n");
      gatewayDispatched = true;
      return singleAnswer(content, labVoice);
    }

    // H04 (owner decision 2026-12-06): signed-out visitors may chat within a
    // shorter conversation, always on the light lane and without OpenAI Fast.
    const signedInUserId = requester?.id ?? alinaUser?.id ?? null;
    const guest = !signedInUserId;
    if (guest) {
      const bounded = limitOpenClawGuestMessages(clientMessages);
      if (!bounded) return chatLimitResponse(413, OPENCLAW_GUEST_TOO_LONG_COPY);
      clientMessages = bounded;
    }

    // The customer's opt-in. Whether this turn actually runs on Fast is decided
    // after the model route below (`openClawRouteAllowsFast`).
    const fastRequested = body.fastMode === true && !guest;
    if (fastRequested && !(typeof body.context?.chatId === "string" && body.context.chatId.trim())) {
      return NextResponse.json({ error: "Öppna din byggarchatt för att använda OpenAI Fast." }, { status: 403 });
    }

    const latestTurn = clientMessages.at(-1);
    // En registersökning (`[Registerträffar]`) tjänar kundfrågan före den:
    // bad kunden om en jämförelse gäller rådgivningsläget även turen efter
    // sökningen, så träffarna blir ett förslag och aldrig ett bygge.
    const adviceTurn = latestTurn?.role === "user" && latestTurn.content.trimStart().startsWith(COMPONENT_SEARCH_TURN_PREFIX)
      ? clientMessages.findLast((message) => message.role === "user" &&
          classifyAgentMessage({ role: "user", content: message.content }) === "chat") ?? latestTurn
      : latestTurn;
    const registryAdvice = !labVoice && typeof body.context?.chatId === "string" && adviceTurn?.role === "user"
      ? registryAdviceKind(adviceTurn.content)
      : null;
    if (labVoice && !fastRequested && !body.context?.chatId && latestTurn?.role === "user") {
      const direct = alinaArithmeticAnswer(latestTurn.content);
      if (direct) return singleAnswer(direct, true);
    }
    const routingIntent = decideOpenClawRoutingIntent({ messages: clientMessages });
    const greeting = routingIntent === "greeting";
    const debug = !greeting && !guest && OPENCLAW.debugEnabled;
    // Act side: OC_EDIT AND the powers the user granted in the chat UI. With no
    // grant this is all-false, and the turn is built exactly like one on a
    // deployment without OC_EDIT.
    const powers = resolveOpenClawPowersFromRequest({
      editEnabled: !greeting && !registryAdvice && OPENCLAW.editEnabled,
      requested: body.powers,
    });
    const messages: ChatMessage[] = [
      { role: "system", content: labVoice ? SYSTEM_PROMPT.replace(OPENCLAW_PERSONA, () => alinaIdentity(alinaUser?.name)) : SYSTEM_PROMPT },
      {
        role: "system",
        content: buildRoutingSystemPrompt(routingIntent),
      },
    ];

    if (debug) {
      messages.push({ role: "system", content: buildDebugSystemPrompt() });
    }

    const editSystemPrompt = buildOpenClawEditSystemPrompt(powers);
    if (editSystemPrompt) {
      messages.push({ role: "system", content: editSystemPrompt });
      // Every edit power acts directly under consent, so every edit turn gets
      // the per-turn truth about what its action block will do.
      messages.push({
        role: "system",
        content: buildAgentActionConsentPrompt(body.buildConsent === true, powers, body.repairOnly === true),
      });
    }

    if (!greeting && BUILDER_PROMPT_TIPS) {
      messages.push({ role: "system", content: BUILDER_PROMPT_TIPS });
    }

    const carriedImages = typeof body.context?.chatId === "string"
      ? formatCarriedSourceImages(parseCarriedSourceImageRefs(body.carriedSourceImages)) : "";
    if (carriedImages) messages.push({ role: "system", content: carriedImages });

    let codeContextMode: OpenClawCodeContextMode = "none";
    let fullCode: OpenClawFullCodeContext = null;
    const versionHeaders: Record<string, string> = {};
    // PR-10 (`alinaContextModel`): what the context block decided and the
    // structured signals it had, for the shadow log after the model route.
    let contextSignals: {
      contextDebug: boolean;
      edit: boolean;
      navigate: boolean;
      hasOpenFindings: boolean;
      reviewBlock: boolean;
      reviewBlockWithoutWords: () => boolean;
      voiceFacts?: { eligible: boolean; keyword: boolean };
    } | null = null;

    const expectedFilesRevision = body.context?.expectedFilesRevision;
    if ((!greeting || fastRequested || expectedFilesRevision !== undefined) && body.context && typeof body.context === "object") {
      const reviewChatId =
        typeof body.context.chatId === "string" ? body.context.chatId : null;
      const reviewVersionId =
        typeof body.context.activeVersionId === "string"
          ? body.context.activeVersionId
          : null;
      // Cross-tenant guard (Codex P1): `chatId`/`activeVersionId` are
      // client-supplied, so verify the REQUESTER owns this chat+version BEFORE
      // exposing any version-scoped context. This gates BOTH the diagnostics
      // (findings/timeline) AND — critically — the debug full-code context, so a
      // forged id can never leak another tenant's generated files/diagnostics.
      // A chat without a selected version resolves to its current one instead
      // of losing the context entirely: the ids the client sends describe which
      // chat is open, and a user who never clicked into version history still
      // has one. Ownership is unchanged — it comes from the chat either way,
      // and the version id is then derived server-side rather than trusted.
      const scopedVersion = !reviewChatId
        ? null
        : reviewVersionId
          ? await getEngineVersionForChatByIdForRequest(
              req,
              reviewChatId,
              reviewVersionId,
            ).catch(() => null)
          : await getLatestEngineVersionForChatForRequest(req, reviewChatId).catch(
              () => null,
            );
      // A file-reading turn already contains bytes from a specific revision.
      // Decline before the model can propose an edit against a newer revision.
      if (expectedFilesRevision !== undefined &&
          (!reviewVersionId || !scopedVersion || expectedFilesRevision !== (scopedVersion.version.files_revision ?? null))) {
        return NextResponse.json({
          error: "Filerna i versionen ändrades innan Alina hann läsa dem. Försök igen från aktuell version.",
          reason: "stale_base_revision",
        }, { status: 409 });
      }
      // Ägarbeslut 2026-12-12: registrets adress är underlag för Alinas analys
      // i byggarens chatt för en kostnadsfri-inbjudan. Servern läser den för
      // den ägarverifierade chatten ovan, aldrig ur `body.context`, och bara
      // för kontot som inbjudan är bunden till (`readCampaignRegisterAddress`).
      // Dokument 06 §3 (kontinuitet när kampanjkontot tas över): bindningen
      // flyttas med projekten när kunden sparar kontot, så samma läsning gäller
      // det sparade kontot. Därför prövas varje inloggad ägares tur, med en
      // indexerad fråga på projektets unika inbjudan. Inte på röstspåret: dess
      // `user`-nyckel ger en beständig session på gatewayn.
      const campaignProjectId = !labVoice && requester
        ? scopedVersion?.chat.project_id ?? null
        : null;
      const registerAddressRead = requester && scopedVersion && campaignProjectId
        ? import("@/lib/db/services/kostnadsfri-quick-start")
            .then(({ readCampaignRegisterAddress }) => readCampaignRegisterAddress({
              projectId: campaignProjectId,
              chatId: scopedVersion.chat.id,
              userId: requester.id,
            }))
            .catch(() => null)
        : null;
      if (scopedVersion) {
        usageScope = {
          chatId: scopedVersion.chat.id,
          projectId: scopedVersion.chat.project_id ?? null,
          versionId: scopedVersion.version.id,
        };
        suggestedPagesContext = buildSuggestedPagesContext(
          scopedVersion.chat.orchestration_snapshot,
          routePathsFromFilesJson(scopedVersion.version.files_json),
        );
        versionHeaders["x-sajtmaskin-version-id"] = scopedVersion.version.id;
        if (scopedVersion.version.files_revision) {
          versionHeaders["x-sajtmaskin-files-revision"] = scopedVersion.version.files_revision;
        }
      }
      if (labVoice && scopedUser && alinaUser && scopedVersion?.chat.project_id) {
        scopedUser = alinaVersionConversation(alinaUser.id, "builder", scopedVersion.chat.project_id,
          scopedVersion.chat.id, scopedVersion.version);
      }
      // Debug full-code context is only unlocked for an ownership-verified chat.
      const debugOwned = debug && Boolean(scopedVersion);
      // Edit bounded code context uses the same ownership gate as debug, plus
      // the user's grant: it exists to support acting, so it follows the powers.
      const editOwned = powers.any && Boolean(scopedVersion);

      // Cross-tenant guard (Codex P1): the file/code context builder may only
      // read generated files for ids the REQUESTER owns. Reuse the already
      // resolved scoped version when ids match; otherwise verify per id. Covers
      // the chatId-only (manifest) case via chat-level ownership.
      const verifyOwnership = async (cid: string, vid: string | null) => {
        if (vid) {
          if (scopedVersion && cid === reviewChatId && vid === reviewVersionId) {
            return { chatId: cid, versionId: scopedVersion.version.id };
          }
          const scoped = await getEngineVersionForChatByIdForRequest(
            req,
            cid,
            vid,
          ).catch(() => null);
          return scoped ? { chatId: cid, versionId: scoped.version.id } : null;
        }
        if (cid === reviewChatId && scopedVersion) return { chatId: cid, versionId: null };
        const lookup = cid === reviewChatId
          ? (currentChatLookup ??= getEngineChatByIdForRequest(req, cid))
          : getEngineChatByIdForRequest(req, cid);
        return (await lookup.catch(() => null)) ? { chatId: cid, versionId: null } : null;
      };
      if (fastRequested && reviewChatId && !(await verifyOwnership(reviewChatId, null))) {
        return NextResponse.json({ error: "OpenAI Fast kräver åtkomst till byggarchatten." }, { status: 403 });
      }

      // Kodnavigering (plan 2026-10-22): en ägarverifierad chatt får alltid
      // manifestet och instruktionen för read_files — läsning är ofarlig och
      // gör agenten användbar oavsett vilka agera-befogenheter som är på.
      const navigateOwned = Boolean(scopedVersion);
      // The builder already owns its read_files flow. For Alina's data questions,
      // describe the selected stored version without querying a customer's live database.
      const voiceFactsEligible = labVoice && Boolean(scopedUser) && Boolean(scopedVersion);
      const voiceFactsAsked = voiceFactsEligible &&
        /databas|database|schema|tabell|table|kolumn|column/i.test(
          clientMessages.findLast((message) => message.role === "user")?.content ?? "",
        );
      if (voiceFactsAsked && scopedVersion) {
        const { alinaVersionFacts } = await import("@/lib/openclaw/alina-project-context");
        messages.push({ role: "user", content:
          "Ägarverifierad version. Databastabeller nedan är deklarationer i projektkoden. " +
          "Rapportera endast vad underlaget visar, med filnamn. JSON-data:\n" +
          JSON.stringify(alinaVersionFacts(scopedVersion.version)) });
      }
      if (navigateOwned && reviewChatId) {
        const { domainAdvice, isDomainQuestion } = await import("@/lib/domains/alina-domain-advice");
        const question = clientMessages.findLast((message) => message.role === "user")?.content;
        // PR-10 (`alinaTools`, rad 58): she has `check_domain` herself where
        // her web-lookup prompt is added below.
        if (question && isDomainQuestion(question) &&
            await shouldRunAlinaLookupShortcut("check_domain", () => !labVoice && !guest)) {
          const user = alinaUser ?? requester;
          if (user) messages.push({ role: "system", content: await domainAdvice(question, reviewChatId, user.id) });
        }
      }
      if (navigateOwned) {
        messages.push({ role: "system", content: buildOpenClawNavigationSystemPrompt() });
        // Förslag är ren visning och får därför beskrivas oavsett befogenheter.
        messages.push({ role: "system", content: buildComponentProposalSystemPrompt() });
        messages.push({ role: "system", content: OPENCLAW_VIDEO_PROPOSAL_PROMPT });
        messages.push({ role: "system", content: OPENCLAW_IMAGE_PROPOSAL_PROMPT });
        // B1/B5: webbsökning, sidläsning och domänkoll körs av builderns
        // uppslagsslinga (`SajtagentProvider`), som röstspåret saknar. Bara
        // inloggade ägare: uppslags-API:t kräver konto.
        if (!labVoice && !guest) messages.push({ role: "system", content: buildOpenClawWebLookupSystemPrompt() });
        // B3: Alina väljer start_build-kapabiliteter ur samma katalog som planeraren.
        if (editOwned && powers.armedAutonomy && !labVoice) {
          const { buildAgentCapabilityCatalogPrompt } = await import("@/lib/openclaw/capability-catalog-prompt");
          messages.push({ role: "system", content: buildAgentCapabilityCatalogPrompt() });
        }
      }

      const contextMessage = await buildOpenClawContextSystemMessage({
        messages: clientMessages,
        context: body.context,
        currentCodeMaxChars: OPENCLAW_CURRENT_CODE_MAX_CHARS,
        fullCodeContextMaxChars: OPENCLAW_FULL_CODE_CONTEXT_MAX_CHARS,
        debug: debugOwned,
        edit: editOwned,
        navigate: navigateOwned,
        // ALINABILD: the builder client answers `view_page` through the
        // inspector's capture route; this function never takes a picture.
        // Same gate as the web lookups: the capture and the read task need a
        // signed-in owner, and the voice track has no lookup loop.
        pageViews: navigateOwned && !labVoice && !guest,
        // SKISSREF: the ownership-verified open version is the campaign draft.
        draftVersion: scopedVersion?.version.edit_kind === KOSTNADSFRI_DRAFT_EDIT_KIND,
        registerAddress: registerAddressRead ? (await registerAddressRead) ?? null : null,
        // H23: a small site goes whole to a signed-in owner, behind the same
        // ownership gate as «läs koden»; guests keep the manifest-free path.
        smallSiteFullCode: !guest,
        // OC-1: the context object is client-supplied for guests too, so its
        // block is capped, with a smaller budget for guests.
        guest,
        verifyOwnership,
      });
      messages.push({
        role: "system",
        content: contextMessage.content,
      });
      codeContextMode = contextMessage.codeContextMode;
      fullCode = contextMessage.fullCode ?? null;

      // Fas 1: surface the REAL persisted verify/repair findings for the
      // active version (errorManifest, failed checks) so the assistant answers
      // with concrete diagnostics instead of guessing. Compact + DB-guarded;
      // null when nothing actionable, so a healthy version adds nothing.
      const persistedGrant =
        scopedVersion && reviewChatId
          ? await readLiveReviewGrant(reviewChatId).catch(() => null)
          : null;
      const reviewAccess = {
        debug,
        flagEnabled: isLiveReviewEnabled(),
        editEnabled: OPENCLAW.editEnabled,
        autoGrantEnabled: isLiveReviewAutoGrantEnabled(),
        grant: persistedGrant,
      };
      const reviewContextWanted = shouldAttachOpenClawLiveReviewContext({ routingIntent, ...reviewAccess });
      // Fas 1 (findings) + Fas 4 (timeline) share a single DB read, keyed by
      // the OWNERSHIP-VERIFIED version id. Live-reviewresultatet är info-nivå
      // i error-loggen och måste läsas från claim-raden.
      const reviewContext = scopedVersion
        ? await buildOpenClawReviewContext({
            chatId: reviewChatId,
            versionId: scopedVersion.version.id,
            filesRevision: scopedVersion.version.files_revision,
          })
        : null;
      contextSignals = {
        contextDebug: debugOwned,
        edit: editOwned,
        navigate: navigateOwned,
        hasOpenFindings: Boolean(reviewContext?.findings),
        reviewBlock: reviewContextWanted,
        reviewBlockWithoutWords: () => shouldAttachOpenClawLiveReviewContext({ routingIntent: "general", ...reviewAccess }),
        ...(labVoice ? { voiceFacts: { eligible: voiceFactsEligible, keyword: voiceFactsAsked } } : {}),
      };
      // Fynden följer med varje ägarverifierad tur, inte bara när ett
      // granskningsord träffar. `request_repair` står i grundreglerna och kräver
      // [BUGGFYND]; med ordmatchningen som grind kunde Alina inte välja
      // reparationen på «kan du laga det som är trasigt?». Hon väljer nu
      // verktyget utifrån underlaget, inte utifrån kundens ordval.
      if (reviewContext?.findings) {
        messages.push({ role: "system", content: reviewContext.findings });
        if (!reviewContextWanted) {
          messages.push({ role: "system", content: OPENCLAW_FINDINGS_BACKGROUND_NOTE });
        }
      }
      if (reviewContextWanted) {
        if (scopedVersion) {
          if (reviewContext?.timeline) {
            messages.push({ role: "system", content: reviewContext.timeline });
          }
          if (reviewContext?.liveReview) {
            messages.push({ role: "system", content: reviewContext.liveReview });
          }

          // Debug-mode: surface the bug-hunt's own structured findings for this
          // version (from oc_debug_findings), keyed by the ownership-verified id.
          if (debug) {
            const debugBlock = await buildOpenClawDebugFindingsBlock(
              scopedVersion.version.id,
            ).catch(() => null);
            if (debugBlock) {
              messages.push({ role: "system", content: debugBlock });
            }

            // Debug-mode: attach the preview-host (Fly VM) event log for the
            // chat's active preview session, keyed by the OWNERSHIP-VERIFIED
            // chat id (scopedVersion above proves the requester owns it). The
            // reviewed version id is passed so the block warns when the
            // session is pinned to ANOTHER version than the one under review
            // (Bugbot). Fail-soft + bounded — no session / host error just
            // omits the block.
            const previewLogBlock = await buildOpenClawPreviewLogBlock(
              reviewChatId as string,
              { reviewedVersionId: scopedVersion.version.id },
            ).catch(() => null);
            if (previewLogBlock) {
              messages.push({ role: "system", content: previewLogBlock });
            }
          }
        }

        // Debug-mode: attach read-only Sajtmaskin source so OpenClaw can reason
        // about WHERE THE PLATFORM ITSELF is buggy. Bounded + only when the user
        // is actually probing internals (keeps token/network cost in check).
        //
        // SECURITY (Codex P1): `[SAJTMASKIN-KÄLLKOD]` exposes the PLATFORM's own
        // private source, so it is gated behind the OWNER token (same secret as
        // the Mode B bug-hunt route), NOT just OC_DEBUG. Chat ownership alone is
        // insufficient — any authenticated user can own a chat on a debug
        // preview — so the public chat route must require the operator secret
        // before injecting platform source. Fails closed when the token is
        // absent/unset (interactive chat simply omits the block).
        if (debug && matchesOpenClawDebugToken(req) && isRepoContextConfigured()) {
          const latestUserText = getLatestOpenClawUserText(clientMessages);
          if (
            routingIntent === "review" ||
            /sajtmaskin|plattform|platform|rotorsak|root\s?cause|pipeline|\.tsx?\b/i.test(
              latestUserText,
            )
          ) {
            const repoBlock = await buildOpenClawRepoContextBlock().catch(() => null);
            if (repoBlock) {
              messages.push({ role: "system", content: repoBlock });
            }
          }
        }
      }
    }

    if (businessName) messages.push({ role: "system", content: "Verksamhet enligt kundens sparade brief (data): " + JSON.stringify(businessName.slice(0, 240)) });
    if (suggestedPagesContext) messages.push({ role: "system", content: suggestedPagesContext });
    if (projectName) messages.push({ role: "system", content: "Ägarverifierat projektnamn (data): " + JSON.stringify(projectName.slice(0, 240)) + ". Kundens verksamhet beskrivs i briefen. Skilj den från beställarens namn." });
    if (registryAdvice === "decline") messages.push({ role: "system", content: REGISTRY_DECLINE_PROMPT });
    if (labVoice) messages.push({role: "system", content: ALINA_SPEECH_PROMPT});
    // H23: older read rounds become a short marker in what the model gets; the
    // saved chat is unchanged. With the whole code in the context, no read
    // result repeats it.
    messages.push(...compactOpenClawReadHistory(clientMessages, { fullCodeAttached: fullCode !== null }));

    // H23 (owner decision 2026-12-07): the strong lane for turns that will
    // probably change the site or need a deep look, not for powers alone.
    const chatRouteInput = {
      enabled: OPENCLAW.modelRoutingEnabled,
      guest,
      messages: clientMessages,
      codeContextMode,
      debug,
      canAct: powers.any,
      armedAutonomy: powers.armedAutonomy,
      buildConsent: body.buildConsent === true,
      repairOnly: body.repairOnly === true,
      hasAttachment: Boolean(carriedImages),
    };
    const turnLoad = {
      fullCode: fullCode !== null,
      lookup: hasOpenClawLookupSinceCustomerTurn(clientMessages),
      attachment: Boolean(carriedImages),
    };
    // Voice track (owner decision 2026-12-12): questions about problems and
    // code on `alina-init`, small talk on the fast lane, never below the text
    // chat's lane otherwise. The version's declared tables (voice facts) count
    // as code in the context.
    const voiceLoad = { ...turnLoad, fullCode: turnLoad.fullCode || contextSignals?.voiceFacts?.keyword === true };
    const modelRoute = labVoice
      ? resolveAlinaVoiceChatRoute({
          ...chatRouteInput,
          load: voiceLoad,
          hasOpenFindings: contextSignals?.hasOpenFindings === true,
          // A yes to Alina's question is a confirmation, not small talk.
          afterAlinaQuestion: alinaAskedBeforeLatestCustomerTurn(clientMessages),
        })
      : resolveOpenClawChatModelRoute(chatRouteInput);
    // Only `alina-init` keeps the voice conversation on the gateway (its `user`
    // key); the light lanes run without one, like the text chat.
    const conversationKey = modelRoute.agentId === ALINA_INIT_ROUTE.agentId ? scopedUser : undefined;
    // Fast only for questions and small talk (`openClawRouteAllowsFast`): heavy
    // turns, code in the context, lookups and attachments run on the standard
    // tier the gateway's config pins, on the same route and model. The voice
    // track stays on the standard tier, as before its dynamic lane.
    const fastMode = fastRequested && !labVoice && openClawRouteAllowsFast(modelRoute, turnLoad);
    // PR-10 (`alinaContextModel`, rad 60, 61 och 63): shadow only. The choice
    // above stands; the log says what structured signals alone would pick.
    const signals = contextSignals;
    logAlinaContextModelShadow(() => ({
      keyword: {
        lane: modelRoute.lane,
        codeContext: codeContextMode,
        reviewBlock: signals?.reviewBlock ?? false,
        ...(signals?.voiceFacts ? { voiceFacts: signals.voiceFacts.keyword } : {}),
      },
      wordless: alinaContextModelWithoutWords({
        messages: clientMessages,
        context: signals ? body.context : null,
        debug,
        contextDebug: signals?.contextDebug ?? false,
        edit: signals?.edit ?? false,
        navigate: signals?.navigate ?? false,
        guest,
        routingEnabled: OPENCLAW.modelRoutingEnabled,
        canAct: powers.any,
        armedAutonomy: powers.armedAutonomy,
        buildConsent: body.buildConsent === true,
        repairOnly: body.repairOnly === true,
        hasAttachment: Boolean(carriedImages),
        hasOpenFindings: signals?.hasOpenFindings ?? false,
        reviewBlock: signals?.reviewBlockWithoutWords() ?? false,
        ...(signals?.voiceFacts ? { voiceFactsEligible: signals.voiceFacts.eligible } : {}),
        ...(labVoice ? { voiceTurn: voiceLoad } : {}),
      }),
    }));

    // This is the interactive answer, not the builder's background generation.
    // Stopping the answer must also cancel a gateway still waiting for headers.
    const gatewayAbort = new AbortController();
    const gatewaySignal = AbortSignal.any([req.signal, gatewayAbort.signal]);
    if (gatewaySignal.aborted) return new Response(null, { status: 499 });
    // K2 (SM-171): a turn that skipped the version context (a greeting, a chat
    // without a version) still names its chat once the tenant check passes.
    const openChatId = typeof body.context?.chatId === "string" ? body.context.chatId : "";
    if (!usageScope && openChatId.trim()) {
      const chat = await (currentChatLookup ??= getEngineChatByIdForRequest(req, openChatId)).catch(() => null);
      if (chat) usageScope = { chatId: chat.id, projectId: chat.project_id ?? null, versionId: null };
      if (gatewaySignal.aborted) return new Response(null, { status: 499 });
    }
    // H04: a turn counts against the daily caps only once it is about to reach
    // the gateway, so refused or invalid requests spend nothing.
    const admission = await admitOpenClawChatTurn(req, signedInUserId);
    if (!admission.ok) return chatLimitResponse(admission.status, admission.message);
    if (gatewaySignal.aborted) return new Response(null, { status: 499 });
    // A guest's stable id is its session cookie, in the tenant layer's
    // `guest:<sessionId>` form (`getRequestUserId`); never an IP address.
    const sessionId = getSessionIdFromRequest(req);
    const turn: OpenClawChatTurn = {
      route: modelRoute,
      userId: signedInUserId ?? (sessionId ? `guest:${sessionId}` : null),
      guest,
      fastMode,
      startedAt: Date.now(),
      codeContext: fullCode === "small_site" ? "small_site_full" : codeContextMode,
      sessionId,
      chatId: usageScope?.chatId ?? null,
      projectId: usageScope?.projectId ?? null,
      versionId: usageScope?.versionId ?? null,
      conversationId: conversationKey ?? null,
      ...(labVoice && { voice: true }),
    };
    try {
      // From this point a thrown request is delivery-uncertain. Set the marker
      // before invoking the gateway so no post-send failure can be mislabeled
      // as safe to retry.
      gatewayDispatched = true;
      const gatewayStartedAt = turn.startedAt;
      const dispatched = postOpenClawChatCompletion({
        gatewayUrl,
        gatewayToken,
        route: modelRoute,
        fastMode,
        signal: gatewaySignal,
        // A gateway without the light lane answers the voice turn on
        // `alina-init`, as before 2026-12-12.
        ...(labVoice && {
          fallback: { route: ALINA_INIT_ROUTE, body: scopedUser ? { user: scopedUser } : undefined },
        }),
        body: {
          messages,
          ...(conversationKey && { user: conversationKey }),
          stream: true,
          // The gateway then ends the stream with a usage chunk (H04).
          stream_options: { include_usage: true },
        },
        // The isolated Alina gateway boots its local agent and a remote text model on first use.
        timeoutMs:
          process.env.NODE_ENV === "development" && gatewayUrl === "http://127.0.0.1:18792"
            ? 180_000
            : 90_000,
      });

      if (labVoice && !fastMode) {
        // A light lane can fall back to `alina-init` before the stream starts
        // (`fallback` above). Wait for the gateway's headers on that lane so
        // `X-Alina-Lane` names the lane that answers and the client shows its
        // wait cue for the strong one. A failure or stop is handled below.
        const headerLane = modelRoute.agentId === ALINA_INIT_ROUTE.agentId
          ? modelRoute.lane
          : (await dispatched.catch(() => null))?.route.lane ?? modelRoute.lane;
        // On `alina-init` the route decision goes out at once, before the
        // gateway answers; on a light lane after the gateway's headers (above).
        // Either way it precedes the first token.
        const encoder = new TextEncoder();
        let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
        let cancelled = false;
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode(": alina\n\n"));
            try {
              const { response, route: effectiveRoute } = await dispatched;
              if (effectiveRoute !== modelRoute) {
                turn.route = effectiveRoute;
                if (effectiveRoute.agentId === ALINA_INIT_ROUTE.agentId) turn.conversationId = scopedUser ?? null;
              }
              if (cancelled) {
                recordOpenClawChatTurn(turn, { ok: true });
                await response.body?.cancel();
                return;
              }
              if (!response.ok || !response.body) {
                recordOpenClawChatTurn(turn, {
                  ok: false,
                  errorCode: response.ok ? "no_stream_body" : `gateway_${response.status}`,
                });
                await response.body?.cancel();
                throw new Error("gateway");
              }
              reader = observeOpenClawGatewayStream(response.body, (observation) =>
                recordObservedOpenClawChatTurn(turn, observation, gatewaySignal.aborted),
              gatewaySignal).getReader();
              let first = true;
              while (!cancelled) {
                const {value, done} = await reader.read();
                if (done || cancelled) break;
                if (first) {
                  console.info("[alina/chat]", modelRoute.lane, "first gateway bytes ms", Date.now() - gatewayStartedAt);
                  first = false;
                }
                controller.enqueue(value);
              }
            } catch {
              const stopped = cancelled || gatewaySignal.aborted;
              recordOpenClawChatTurn(turn, { ok: stopped, errorCode: stopped ? null : "gateway_unreachable" });
              if (!stopped) controller.enqueue(encoder.encode('data: {"error":{"message":"Gateway error"}}\n\n'));
            } finally {
              reader?.releaseLock();
              if (!cancelled) controller.close();
              console.info("[alina/chat]", modelRoute.lane, "gateway complete ms", Date.now() - gatewayStartedAt);
            }
          },
          async cancel(reason) {
            cancelled = true;
            gatewayAbort.abort(reason);
            await reader?.cancel(reason);
          },
        });
        return new Response(stream, { headers: {
          "Content-Type": "text/event-stream", "Cache-Control": "no-store",
          "X-Alina-Lane": headerLane,
          ...versionHeaders,
        } });
      }
      const {response: upstream, route: effectiveRoute} = await dispatched;
      turn.route = effectiveRoute;

      if (!upstream.ok) {
        recordOpenClawChatTurn(turn, { ok: false, errorCode: `gateway_${upstream.status}` });
        console.warn(
          `[openclaw/chat] gateway status=${upstream.status} lane=${effectiveRoute.lane}`,
        );
        if (fastMode && [404, 405, 503].includes(upstream.status)) {
          return NextResponse.json({
            code: OPENCLAW_FAST_UNAVAILABLE,
            error: "OpenAI Fast är tillfälligt otillgängligt. Ditt utkast finns kvar och nästa fråga använder standard.",
          }, { status: 503 });
        }
        return NextResponse.json(
          { error: "Gateway error", status: upstream.status },
          { status: upstream.status >= 500 ? 502 : upstream.status },
        );
      }

      if (!upstream.body) {
        recordOpenClawChatTurn(turn, { ok: false, errorCode: "no_stream_body" });
        return NextResponse.json({ error: "No stream body" }, { status: 502 });
      }

      const observedBody = observeOpenClawGatewayStream(upstream.body, (observation) =>
        recordObservedOpenClawChatTurn(turn, observation, gatewaySignal.aborted),
      gatewaySignal);
      return new Response(observedBody, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          ...versionHeaders,
        },
      });
    } catch (e) {
      recordOpenClawChatTurn(turn, {
        ok: gatewaySignal.aborted,
        errorCode: gatewaySignal.aborted ? null : "gateway_unreachable",
      });
      if (gatewaySignal.aborted) return new Response(null, { status: 499 });
      return NextResponse.json(
        { error: "Gateway unreachable", detail: e instanceof Error ? e.message : "unknown" },
        { status: 502 },
      );
    }
  }, requester ? { userId: requester.id } : undefined);
  response.headers.set(
    OPENCLAW_DISPATCH_HEADER,
    gatewayDispatched ? OPENCLAW_DISPATCH_STARTED : OPENCLAW_DISPATCH_NOT_STARTED,
  );
  return response;
}
