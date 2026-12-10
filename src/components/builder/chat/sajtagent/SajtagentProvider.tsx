"use client";

/**
 * Sajtagentens hem i buildern (plan 2026-10-22 «En chatt», etapp E1).
 *
 * Äger det den flytande panelen ägde förut — `useOpenClawChat`, den armerade
 * continuation-slingan, health-flaggorna (OC_DEBUG/OC_EDIT) och befogenhets-
 * hydreringen — och lägger till det som bara den gemensamma chatten behöver:
 * beständig historik per chatt (E5) och «nästa steg» efter ett bygge (E6).
 *
 * Komposern och meddelandelistan läser `useSajtagent()`; utan provider
 * (tester, andra ytor) får de `null` och beter sig som förut.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ArmedMandate } from "@/lib/openclaw/debug/armed-mandate";
import type { KostnadsfriCampaignScriptState } from "@/lib/kostnadsfri/agent-campaign-script";
import {
  readOpenClawPowers,
  useOpenClawStore,
  type OpenClawMessage,
} from "@/lib/openclaw/openclaw-store";
import {
  bindMissionResultVersion,
  peekMissionContinuation,
  takeMissionContinuation,
} from "@/lib/openclaw/agent-action-consent";
import { hydrateAgentHistory, persistAgentMessages } from "@/lib/openclaw/agent-history";
import { hydrateOpenClawPowersForChat } from "@/lib/openclaw/persist-openclaw-powers";
import {
  buildPostBuildDigestPrompt,
  canConsiderPostBuildRepair,
  decidePostBuildDigest,
  describePostBuildOutcome,
  isTerminalPostBuildStatus,
} from "@/lib/openclaw/post-build-digest";
import { checkPostBuildRepairTarget } from "@/lib/openclaw/post-build-repair";
import { mapVersionStatusToDisplay } from "@/lib/builder/version-status-display";
import { useVersionStatus } from "@/lib/hooks/chat/useVersionStatus";
import type { VersionStatus } from "@/lib/logging/event-bus-types";
import { BUILDER_VERSION_SAVED_EVENT, type BuilderVersionSavedDetail } from "@/lib/builder/builder-version-saved-event";
import { useOpenClawChat, type OpenClawSendOptions } from "@/components/openclaw/useOpenClawChat";
import { useOpenClawArmedContinuation } from "@/components/openclaw/useOpenClawArmedContinuation";
import { parseOpenClawMessage, type OpenClawReadFilesAction } from "@/lib/openclaw/text-field-actions";
import {
  buildCodeSearchTurn,
  buildCodeSearchUnavailableTurn,
  buildReadFilesLimitTurn,
  buildReadFilesTurn,
  READ_FILES_MAX_ROUNDS,
  readFileRequestsFor,
  searchCodeInFiles,
  selectRequestedFiles,
  type ReadableFile,
} from "@/lib/openclaw/read-files";
import { classifyAgentMessage } from "@/lib/openclaw/agent-message-kind";
import { buildPageViewLimitTurn, buildPageViewTurn, requestPageViewTask, type PageViewTask } from "@/lib/openclaw/page-view";
import { buildComponentSearchLimitTurn, buildComponentSearchUnavailableTurn } from "@/lib/openclaw/component-search";
import {
  buildRegistryDirectoryLimitTurn,
  buildRegistryDirectoryUnavailableTurn,
} from "@/lib/openclaw/registry-directory-search";
import {
  requestComponentSearchTurn,
  requestComponentSourceTurn,
  requestRegistryDirectoryTurn,
} from "@/components/openclaw/component-proposal-actions";
import {
  WEB_LOOKUP_MAX_PER_QUESTION,
  buildSourcePageDeclinedTurn,
  buildWebLookupLimitTurn,
  buildWebLookupUnavailableTurn,
  isPaidWebLookup,
  isSourcePageMentionedByCustomer,
  isWebLookupActionType,
  type OpenClawWebLookupAction,
} from "@/lib/openclaw/web-lookup";
import {
  isSourcePageApprovalPending,
  markSourcePageApprovalPending,
  onSourcePageDecision,
  requestWebLookupTurn,
} from "@/components/openclaw/web-lookup-client";
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import { isOpenClawSurfaceEnabledOnPage } from "@/lib/openclaw/surface-flag";

export interface SajtagentContextValue {
  /** Sajtagentens yta är aktiverad för den här deployen (health). */
  available: boolean;
  /** Configured but temporarily unavailable is different from a disabled surface. */
  configured?: boolean;
  /**
   * `pending`: nothing is known yet. It is the state of the server HTML and the
   * first render, and it lasts until the first health answer (or until the page
   * says there is no surface). Then nobody may say Alina is missing or silent.
   */
  healthStatus?: "pending" | "disabled" | "checking" | "ready" | "unavailable";
  /**
   * Fråga health en gång till när agenten räknats som otillgänglig. De
   * automatiska försöken är få med flit (ingen bakgrundspollning); det här är
   * användarens «försök igen» och gör ingenting medan en koll redan pågår.
   */
  recheckHealth?: () => void;
  /**
   * Den öppna chattens sparade agenthistorik har lästs in (eller kunde inte
   * läsas). Innan dess vet tidslinjen inte om agenten redan har pratat här.
   */
  historyReady?: boolean;
  fastMode?: { enabled: boolean; setEnabled: (enabled: boolean) => void };
  messages: OpenClawMessage[];
  isStreaming: boolean;
  send: (text: string, options?: OpenClawSendOptions) => Promise<void>;
  stop: () => void;
  clearConversation: () => void;
  armedMandate: ArmedMandate | null;
  campaignScript: KostnadsfriCampaignScriptState | null;
}

const BUILD_DIGEST_RETRY_MS = 3_000;
const BUILD_DIGEST_ATTEMPTS = 3;
const BUILD_REPAIR_CHECKS = 5;

type RepairStatusObservation = Pick<VersionStatus, "postBuildRepairPending">;
type RepairWait = "pending" | "retryable-error";

type QueuedBuildDigest = {
  receipt: BuilderVersionSavedDetail;
  /**
   * Builderns sista rad när versionen sparades: byggets eget kort. Resultatet
   * hör hemma efter det, inte vid agentens åtgärd som startade bygget.
   */
  anchor: { messageId: string | null | undefined; index: number | undefined };
  scopeKey: string | null;
  customerTurnId: string | null;
  builderStreamNumber: number;
  status: string | null;
  attempts: number;
  repairChecks: number;
  repairObservation?: RepairStatusObservation;
  repairWait?: RepairWait;
  retryAt: number;
};

function digestKey({ chatId, versionId, outcomeId }: BuilderVersionSavedDetail) {
  return outcomeId ? `${chatId}:${versionId}:${outcomeId}` : `${chatId}:${versionId}`;
}

function latestCustomerTurnId(messages: readonly OpenClawMessage[]) {
  return messages.findLast((message) => message.role === "user" && classifyAgentMessage(message) === "chat")?.id ?? null;
}

function ObserveSavedVersion({
  receipt,
  onStatus,
}: {
  receipt: BuilderVersionSavedDetail;
  onStatus: (key: string, status: string) => void;
}) {
  const { identity, status } = useVersionStatus({ chatId: receipt.chatId, versionId: receipt.versionId });
  useEffect(() => {
    if (identity?.chatId !== receipt.chatId || identity.versionId !== receipt.versionId || !status) return;
    // The preview mapper groups this terminal phase with an in-progress retry.
    const token = status.phase === "superseded" ? "superseded" : mapVersionStatusToDisplay(status, { isLatest: false }).status;
    if (token === "superseded" || isTerminalPostBuildStatus(token)) onStatus(digestKey(receipt), token);
  }, [identity, onStatus, receipt, status]);
  return null;
}

const SajtagentContext = createContext<SajtagentContextValue | null>(null);

export function useSajtagent(): SajtagentContextValue | null {
  return useContext(SajtagentContext);
}

export interface SajtagentProviderProps {
  chatId: string | null;
  lastBuilderMessageId?: string | null;
  builderMessageCount?: number;
  activeVersionId: string | null;
  activeVersionStatus: string | null;
  activeVersionRepairObservation?: RepairStatusObservation;
  activeVersionIsLatest: boolean;
  isAnyStreaming: boolean;
  /** Inställningen «Sajtagenten kommenterar efter bygget» (f.d. tips). */
  digestEnabled: boolean;
  children: ReactNode;
}

type HealthResponse = {
  status?: string;
  readiness?: string;
  surfaceEnabled?: boolean;
  debugEnabled?: boolean;
  editEnabled?: boolean;
  fastModeSupported?: boolean;
} | null;

export function SajtagentProvider({
  chatId,
  lastBuilderMessageId,
  builderMessageCount,
  activeVersionId,
  activeVersionStatus,
  activeVersionRepairObservation,
  activeVersionIsLatest,
  isAnyStreaming,
  digestEnabled,
  children,
}: SajtagentProviderProps) {
  const chat = useOpenClawChat();
  const setDebugEnabled = useOpenClawStore((s) => s.setDebugEnabled);
  const setEditEnabled = useOpenClawStore((s) => s.setEditEnabled);
  const editEnabled = useOpenClawStore((s) => s.editEnabled);
  const armedMandate = useOpenClawStore((s) => s.armedMandate);
  const campaignScript = useOpenClawStore((s) => s.campaignScript);
  const [available, setAvailable] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [fastModeSupported, setFastModeSupported] = useState(false);
  const [healthRevision, refreshHealth] = useState(0);
  const [fastChats, setFastChats] = useState<ReadonlySet<string>>(() => new Set());
  const fastModeReady = available && fastModeSupported;
  const updateFastChat = useCallback((id: string, enabled: boolean) => {
    setFastChats((previous) => {
      const next = new Set(previous);
      if (enabled) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const setFastMode = useCallback((enabled: boolean) => {
    if (chatId && fastModeReady) updateFastChat(chatId, enabled);
  }, [chatId, fastModeReady, updateFastChat]);
  const [healthStatus, setHealthStatus] = useState<NonNullable<SajtagentContextValue["healthStatus"]>>("pending");
  // De tre automatiska försöken tar slut inom några sekunder (kallstart,
  // gateway som startar om). Utan en väg tillbaka förblev agenten «svarar inte
  // just nu» tills sidan laddades om, trots att komposern säger «försök igen».
  // Skrivs där statusen sätts, inte i en effekt: «kollar» och nästa
  // «otillgänglig» kan hamna i samma rendering, och då skulle en effekt aldrig
  // se mellanläget och knappen sluta fungera.
  const healthStatusRef = useRef(healthStatus);
  const applyHealthStatus = useCallback((status: NonNullable<SajtagentContextValue["healthStatus"]>) => {
    healthStatusRef.current = status;
    setHealthStatus(status);
  }, []);
  const recheckHealth = useCallback(() => {
    if (healthStatusRef.current !== "unavailable") return;
    healthStatusRef.current = "checking";
    refreshHealth((previous) => previous + 1);
  }, []);
  useEffect(() => {
    // Tillbaka i fliken: en ny omgång om agenten föll bort medan man var borta.
    const onVisible = () => {
      if (document.visibilityState === "visible") recheckHealth();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [recheckHealth]);

  // Health: ytans aktivering + läs-/agera-grindarna. Samma best-effort som
  // panelen hade: ett misslyckat anrop lämnar agenten passiv. Anropet görs
  // bara när root-layouten säger att ytan finns (`surface-flag.ts`): en deploy
  // utan OpenClaw ska inte betala en enda extra request vid builderns start.
  useEffect(() => {
    let cancelled = false;
    if (!isOpenClawSurfaceEnabledOnPage()) {
      // No surface on this deploy: now it is known, after the first render.
      void Promise.resolve().then(() => {
        if (!cancelled) applyHealthStatus("disabled");
      });
      return () => {
        cancelled = true;
      };
    }
    let attempts = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    const checkHealth = async () => {
      // Match the server's initial render and let StrictMode cleanup cancel
      // the discarded effect before it can issue a duplicate health request.
      await Promise.resolve();
      if (cancelled) return;
      setConfigured(true);
      // The first check of a page load stays `pending` until it answers; a
      // user's «Försök igen» shows that it is checking.
      if (attempts === 0 && healthStatusRef.current !== "pending") applyHealthStatus("checking");
      attempts += 1;
      controller = new AbortController();
      timeoutTimer = setTimeout(() => controller?.abort(), 12_000);
      try {
        const res = await fetch("/api/openclaw/health", { signal: controller.signal });
        const data = (await res.json().catch(() => null)) as HealthResponse;
        if (cancelled) return;
        const ready = res.ok && data?.surfaceEnabled === true &&
          data.status === "ok" && data.readiness === "ready";
        setAvailable(ready);
        setFastModeSupported(ready && data?.fastModeSupported === true);
        applyHealthStatus(ready ? "ready" : "unavailable");
        setDebugEnabled(ready && data?.debugEnabled === true);
        setEditEnabled(ready && data?.editEnabled === true);
        if (!ready && attempts < 3) retryTimer = setTimeout(() => void checkHealth(), attempts * 1_000);
      } catch {
        if (cancelled) return;
        setAvailable(false);
        applyHealthStatus("unavailable");
        setDebugEnabled(false);
        setEditEnabled(false);
        if (attempts < 3) retryTimer = setTimeout(() => void checkHealth(), attempts * 1_000);
      } finally {
        clearTimeout(timeoutTimer);
      }
    };
    void checkHealth();
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      clearTimeout(timeoutTimer);
      controller?.abort();
    };
  }, [setDebugEnabled, setEditEnabled, healthRevision, applyHealthStatus]);

  // Beständig historik: fyll på storen när en chatt öppnas — först när ytan
  // bekräftats, så builderns egen laddning (projekt, versioner, filer) inte
  // konkurrerar med ett agentanrop som ändå inte används.
  //
  // Ordningsvakt mot scope-bytet: `OpenClawChat` (root-layouten) sätter
  // storens scope till `…::<chatId>` och tömmer minnet när builderns kontext
  // annonserar en ny chatt. Hydreringen får bara ske när scopen redan pekar på
  // den här chatten — annars kunde ett sent scope-byte radera det vi just
  // hämtade (Bugbot på #1670). Samma villkor gäller när svaret kommer.
  const chatIdRef = useRef(chatId);
  useEffect(() => {
    chatIdRef.current = chatId;
  }, [chatId]);
  const scopeKey = useOpenClawStore((s) => s.scopeKey);
  const scopeMatchesChat = Boolean(chatId && scopeKey.endsWith(`::${chatId}`));
  const [historyReadyFor, setHistoryReadyFor] = useState<string | null>(null);
  useEffect(() => {
    if (!chatId || !available || !scopeMatchesChat) return;
    let cancelled = false;
    void hydrateAgentHistory(
      chatId,
      () =>
        chatIdRef.current === chatId &&
        useOpenClawStore.getState().scopeKey.endsWith(`::${chatId}`),
    ).finally(() => {
      // Klart även när läsningen misslyckades: då finns ingen historik att vänta på.
      if (!cancelled) setHistoryReadyFor(chatId);
    });
    return () => {
      cancelled = true;
    };
  }, [chatId, available, scopeMatchesChat]);
  const historyReady = Boolean(chatId && historyReadyFor === chatId);

  // Befogenheter per chatt (default-på för en ny builderchatt, se
  // `persist-openclaw-powers.ts`). Samma ordningsvakt som historiken: scope-
  // bytet nollar även `powersOn`/`grantedPowers`, så hydreringen sker först
  // när scopen pekar på chatten, och om igen om scopen byts därefter
  // (`scopeKey` i deps). `editEnabled` blir bara sant efter en lyckad
  // health-koll, så inget anrop sker på en deploy utan ytan.
  useEffect(() => {
    if (!chatId || !editEnabled || !scopeMatchesChat) return;
    void hydrateOpenClawPowersForChat(chatId);
  }, [chatId, editEnabled, scopeMatchesChat, scopeKey]);

  // Transportägaren lämnar en snapshot vid avslut, stopp eller scope-byte.
  // Läs aldrig den levande storen i ett sent finally: då kan nästa svar redan
  // strömma, och dess halvfärdiga innehåll skulle låsas i den idempotenta DB:n.
  // Hela snapshoten ingår så tidigare okvitterade rader kan försöka igen.
  const chatSend = chat.send;
  const send = useCallback(
    async (text: string, options?: OpenClawSendOptions) => {
      const chatAtSend = chatIdRef.current;
      const fastMode = Boolean(fastModeReady && chatAtSend && fastChats.has(chatAtSend) && !options?.internal);
      await chatSend(text, {
        ...options,
        builderChatId: chatAtSend ?? undefined,
        builderAnchor: chatId === chatAtSend && typeof builderMessageCount === "number" &&
          (lastBuilderMessageId || builderMessageCount === 0)
          ? { messageId: lastBuilderMessageId ?? null, position: builderMessageCount }
          : undefined,
        fastMode,
        onFastModeUnavailable: fastMode && chatAtSend ? () => {
          updateFastChat(chatAtSend, false);
          setFastModeSupported(false);
          refreshHealth((previous) => previous + 1);
        } : undefined,
        onConversationSettled: (messages) => {
          if (chatAtSend) void persistAgentMessages(chatAtSend, messages);
          options?.onConversationSettled?.(messages);
        },
      });
    },
    [chatSend, chatId, lastBuilderMessageId, builderMessageCount, fastModeReady, fastChats, updateFastChat],
  );

  useOpenClawArmedContinuation(send);

  // Senaste `send` för effekter som inte ska startas om när den byter identitet.
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  // Kodnavigering: när agentens senaste svar ber om filer (`read_files`) hämtas
  // innehållet från filer-API:t (ägarverifierat) och skickas tillbaka som en
  // intern `[Filinnehåll]`-tur. Rundor räknas per användarfråga så en modell
  // som ber om fil efter fil inte kan loopa; hydrerade rader körs aldrig.
  // Registersökning (`search_components`) går samma väg med en
  // `[Registerträffar]`-tur och delar rundtaket, liksom registerkatalogen
  // (`search_registries`, `[Registerkatalog]`). Kodsökning (`search_code`,
  // H11) hämtar exakt samma filer som `read_files` (samma API, version och
  // revisionskontroll) och söker bara i dem.
  //
  // Bokföring: ett svar räknas som hanterat först när dess tur faktiskt
  // skickats (eller medvetet nekats), så en hämtning som avbryts av ett
  // chattbyte inte tystar frågan för gott. `inFlight` hindrar dubbla
  // hämtningar för samma svar medan den första pågår.
  const handledReadIdsRef = useRef<Set<string>>(new Set());
  const inFlightReadIdRef = useRef<string | null>(null);
  const [readSettled, bumpReadSettled] = useState(0);
  const readRoundsRef = useRef<{
    userMessageId: string | null; rounds: number; limitSent: boolean; webLookups: number;
  }>({
    userMessageId: null,
    rounds: 0,
    limitSent: false,
    webLookups: 0,
  });
  // B1: kundens val i kortet för en sidläsning som kunden inte själv pekat ut.
  const sourcePageDecisionsRef = useRef<Map<string, boolean>>(new Map());
  const [sourcePageDecisionTick, bumpSourcePageDecision] = useState(0);
  useEffect(() => onSourcePageDecision((messageId, approved) => {
    sourcePageDecisionsRef.current.set(messageId, approved);
    bumpSourcePageDecision((count) => count + 1);
  }), []);
  const activeVersionIdRef = useRef(activeVersionId);
  useEffect(() => {
    activeVersionIdRef.current = activeVersionId;
  }, [activeVersionId]);
  const agentStreaming = chat.isStreaming;
  const agentMessages = chat.messages;
  const latestCustomer = latestCustomerTurnId(agentMessages);
  // Nycklat på senaste radens id, inte på hela listan: strömchunkar till samma
  // svar ska inte starta om effekten, men en NY rad (användaren skrev igen)
  // avbryter en pågående hämtning — då gäller den nya frågan.
  const lastAgentMessageId = agentMessages[agentMessages.length - 1]?.id ?? null;
  const agentMessagesRef = useRef(agentMessages);
  useEffect(() => {
    agentMessagesRef.current = agentMessages;
  }, [agentMessages]);
  useEffect(() => {
    if (agentStreaming || !chatId || !scopeMatchesChat || !lastAgentMessageId) return;
    const agentMessagesNow = agentMessagesRef.current;
    const last = agentMessagesNow[agentMessagesNow.length - 1];
    if (!last || last.id !== lastAgentMessageId) return;
    if (last.role !== "assistant" || last.hydrated || last.delivery === "interrupted" ||
        last.delivery === "streaming") return;
    if (handledReadIdsRef.current.has(last.id) || inFlightReadIdRef.current === last.id) return;
    const action = parseOpenClawMessage(last.content).action;
    // Uppslagen delar bokföring och rundtak: filläsning, kodsökning,
    // registersökning, blockkälla (B4) och webb- och domänuppslag (B1, B5).
    const webAction: OpenClawWebLookupAction | null =
      action && isWebLookupActionType(action.type) ? action as OpenClawWebLookupAction : null;
    if (!action || (action.type !== "read_files" && action.type !== "search_code" &&
        action.type !== "search_components" && action.type !== "search_registries" &&
        action.type !== "view_component" && action.type !== "view_page" && !webAction)) return;
    const agentMessages = agentMessagesNow;

    // Rundräknare nollställs vid varje riktig användarfråga.
    let lastUserChatId: string | null = null;
    for (let index = agentMessages.length - 1; index >= 0; index -= 1) {
      const candidate = agentMessages[index];
      if (candidate.role === "user" && classifyAgentMessage(candidate) === "chat") {
        lastUserChatId = candidate.id;
        break;
      }
    }
    if (readRoundsRef.current.userMessageId !== lastUserChatId) {
      readRoundsRef.current = { userMessageId: lastUserChatId, rounds: 0, limitSent: false, webLookups: 0 };
    }
    const versionId = last.builderTarget?.versionId ?? activeVersionIdRef.current;
    if (!versionId || (last.builderTarget && last.builderTarget.chatId !== chatId)) return;
    const internalOptions: OpenClawSendOptions = {
      allowArming: false,
      countTowardCampaignQuota: false,
      internal: true,
      builderTarget: { chatId, versionId, filesRevision: last.builderTarget?.filesRevision },
      originatingTurnId: last.originatingTurnId ?? lastUserChatId ?? undefined,
    };
    // En sidläsning som kunden inte själv pekat ut väntar på kundens val i kortet.
    let sourcePageApproved = false;
    if (webAction?.type === "read_source_page") {
      const decision = sourcePageDecisionsRef.current.get(last.id);
      if (decision === undefined && isSourcePageApprovalPending(last.id)) return;
      if (decision === false) {
        handledReadIdsRef.current.add(last.id);
        void sendRef.current(buildSourcePageDeclinedTurn(webAction.url), internalOptions);
        return;
      }
      const customerTexts = agentMessages
        .filter((message) => message.role === "user" && classifyAgentMessage(message) === "chat" && !message.hydrated)
        .map((message) => message.content);
      sourcePageApproved = decision === true || isSourcePageMentionedByCustomer(webAction.url, customerTexts);
    }
    const paidWebLookupSpent = webAction !== null && isPaidWebLookup(webAction) &&
      readRoundsRef.current.webLookups >= WEB_LOOKUP_MAX_PER_QUESTION;
    if (readRoundsRef.current.rounds >= READ_FILES_MAX_ROUNDS || paidWebLookupSpent) {
      // Taket sägs en gång per fråga; därefter ignoreras fler läsförfrågningar
      // tills användaren skriver något nytt.
      handledReadIdsRef.current.add(last.id);
      if (!readRoundsRef.current.limitSent) {
        readRoundsRef.current.limitSent = true;
        void sendRef.current(
          webAction ? buildWebLookupLimitTurn(webAction.type)
            : action.type === "view_page" ? buildPageViewLimitTurn()
            : action.type === "search_registries" ? buildRegistryDirectoryLimitTurn()
              : action.type === "search_components" || action.type === "view_component"
                ? buildComponentSearchLimitTurn() : buildReadFilesLimitTurn(),
          internalOptions,
        );
      }
      return;
    }

    let cancelled = false;
    inFlightReadIdRef.current = last.id;
    void (async () => {
      let files: ReadableFile[] = [];
      let filesLoaded = false;
      let searchTurn: string | null = null;
      let pageView: PageViewTask | null = null;
      let awaitsApproval = false;
      try {
        if (action.type === "view_page") {
          // ALINABILD: bildtagningen sker i inspektörens Chromium-rutt, bilderna
          // följer med den interna turen som läsuppdrag. Ett fel blir ett besked.
          pageView = await requestPageViewTask(chatId, versionId, action);
        } else if (webAction) {
          const outcome = await requestWebLookupTurn(chatId, webAction, { approved: sourcePageApproved });
          if ("needsApproval" in outcome) awaitsApproval = true;
          else searchTurn = outcome.turn;
        } else if (action.type === "search_components") {
          // Registersökning: träffarna kommer ur förslagskatalogen (ägarverifierat).
          searchTurn = await requestComponentSearchTurn(chatId, action.queries, { registries: action.registries });
        } else if (action.type === "search_registries") {
          // shadcn-katalogen över register: bara metadata, fast adress på servern.
          searchTurn = await requestRegistryDirectoryTurn(chatId, action.queries);
        } else if (action.type === "view_component") {
          // B4: blockets källa, eller bara uppbyggnaden för ett licensierat block.
          searchTurn = await requestComponentSourceTurn(chatId, action.id);
        } else {
          const url = `${engineChatBaseUrl(chatId)}/files?versionId=${encodeURIComponent(versionId)}`;
          const res = await fetch(url);
          const data = (await res.json().catch(() => null)) as {
            files?: Array<{ name?: unknown; content?: unknown }>;
            versionId?: string;
            filesRevision?: string | null;
          } | null;
          const expectedRevision = last.builderTarget?.filesRevision;
          if (res.ok && Array.isArray(data?.files) && (!data.versionId || data.versionId === versionId) &&
              (expectedRevision === undefined || expectedRevision === data.filesRevision)) {
            internalOptions.builderTarget = { chatId, versionId, filesRevision: data.filesRevision };
            files = data.files
              .filter(
                (file): file is { name: string; content: string } =>
                  typeof file.name === "string" && typeof file.content === "string",
              )
              .map((file) => ({ name: file.name, content: file.content }));
            filesLoaded = true;
          }
        }
      } catch {
        // tomt → turen säger att inget kunde läsas (eller sökas)
      } finally {
        if (inFlightReadIdRef.current === last.id) {
          inFlightReadIdRef.current = null;
          // Byggkommentaren väntade på den här hämtningen. Avbryts den utan
          // att en tur skickas ändras inget annat som väcker kommentaren.
          bumpReadSettled((count) => count + 1);
        }
      }
      if (cancelled || chatIdRef.current !== chatId || !useOpenClawStore.getState().scopeKey.endsWith(`::${chatId}`)) return;
      if (awaitsApproval) {
        // Servern godkände inte adressen utan kunden: kortet frågar.
        markSourcePageApprovalPending(last.id);
        return;
      }
      const turn = pageView ? buildPageViewTurn(pageView)
        : webAction ? searchTurn ?? buildWebLookupUnavailableTurn(webAction.type)
        : action.type === "search_registries" ? searchTurn ?? buildRegistryDirectoryUnavailableTurn()
        : action.type === "search_components" || action.type === "view_component"
          ? searchTurn ?? buildComponentSearchUnavailableTurn()
          : action.type === "search_code"
            ? filesLoaded ? buildCodeSearchTurn(searchCodeInFiles(files, action)) : buildCodeSearchUnavailableTurn()
            : buildReadFilesTurn(selectRequestedFiles(files, readFileRequestsFor(action as OpenClawReadFilesAction)));
      // Hanterat och räknat först när turen faktiskt nått servern: ett utskick
      // som aldrig startade (agenten hann börja strömma igen) lämnar svaret
      // obehandlat så nästa effekt kan försöka om.
      void sendRef.current(turn, {
        ...internalOptions,
        ...(pageView ? { readTask: { pageView } } : {}),
        onDispatchOutcome: (outcome) => {
          if (outcome === "not-started") return;
          handledReadIdsRef.current.add(last.id);
          if (readRoundsRef.current.userMessageId === lastUserChatId) {
            readRoundsRef.current.rounds += 1;
            if (webAction && isPaidWebLookup(webAction)) readRoundsRef.current.webLookups += 1;
          }
        },
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [lastAgentMessageId, agentStreaming, chatId, scopeMatchesChat, sourcePageDecisionTick]);

  // Keep each persisted version until its exact result is accepted or displayed.
  const [queuedDigests, setQueuedDigests] = useState<ReadonlyMap<string, QueuedBuildDigest>>(() => new Map());
  const completedDigests = useRef(new Set<string>());
  const digestInFlight = useRef(false);
  const builderStream = useRef({
    chatId, isStreaming: isAnyStreaming, number: 0, activeVersionId, activeVersionIsLatest, activeVersionStatus,
  });
  useEffect(() => {
    const stream = builderStream.current;
    if (stream.chatId !== chatId || (!stream.isStreaming && isAnyStreaming)) stream.number += 1;
    stream.chatId = chatId;
    stream.isStreaming = isAnyStreaming;
    stream.activeVersionId = activeVersionId;
    stream.activeVersionIsLatest = activeVersionIsLatest;
    stream.activeVersionStatus = activeVersionStatus;
  }, [chatId, isAnyStreaming, activeVersionId, activeVersionIsLatest, activeVersionStatus]);
  // Senaste värden för lyssnaren nedan, som registreras en gång.
  const savedBuildContext = useRef({ lastBuilderMessageId, builderMessageCount, digestEnabled });
  useEffect(() => {
    savedBuildContext.current = { lastBuilderMessageId, builderMessageCount, digestEnabled };
  }, [lastBuilderMessageId, builderMessageCount, digestEnabled]);
  useEffect(() => {
    const onSaved = (event: Event) => {
      const receipt = (event as CustomEvent<BuilderVersionSavedDetail>).detail;
      if (!receipt?.versionId || !receipt.chatId) return;
      const key = digestKey(receipt);
      if (completedDigests.current.has(key)) return;
      const context = savedBuildContext.current;
      // Ett eget bygge med kommentaren avstängd ska aldrig rapporteras. Förut
      // köades det ändå, och när inställningen slogs på kom ett resultat för
      // varje tidigare bygge i sessionen på en gång.
      if (!receipt.actionId && !context.digestEnabled) return;
      const live = useOpenClawStore.getState();
      const scopeKey = live.scopeKey.endsWith(`::${receipt.chatId}`) ? live.scopeKey : null;
      if (scopeKey && receipt.actionId && receipt.turnId) {
        bindMissionResultVersion(receipt.turnId, scopeKey, receipt.actionId, receipt.versionId);
      }
      const entry: QueuedBuildDigest = {
        receipt, scopeKey,
        anchor: { messageId: context.lastBuilderMessageId, index: context.builderMessageCount },
        customerTurnId: receipt.turnId ?? (scopeKey ? latestCustomerTurnId(live.messages) : null),
        builderStreamNumber: builderStream.current.number,
        status: null, attempts: 0, repairChecks: 0, retryAt: 0,
      };
      setQueuedDigests((queue) => queue.has(key) ? queue : new Map(queue).set(key, entry));
    };
    window.addEventListener(BUILDER_VERSION_SAVED_EVENT, onSaved);
    return () => window.removeEventListener(BUILDER_VERSION_SAVED_EVENT, onSaved);
  }, []);

  const visibleDigests = useMemo(() => available && scopeMatchesChat
    ? [...queuedDigests.values()].filter(({ receipt }) => receipt.chatId === chatId && (digestEnabled || receipt.actionId))
    : [], [available, chatId, digestEnabled, queuedDigests, scopeMatchesChat]);
  const observeDigestStatus = useCallback((key: string, status: string) => {
    setQueuedDigests((queue) => {
      const entry = queue.get(key);
      return !entry || entry.status === status ? queue : new Map(queue).set(key, { ...entry, status });
    });
  }, []);

  useEffect(() => {
    if (isAnyStreaming || agentStreaming || digestInFlight.current) return;
    // Agenten hämtar filer för att svara på en fråga (effekten ovan körs
    // först). En byggkommentar här lade en ny rad sist, vilket avbröt
    // hämtningen: frågan blev aldrig besvarad. Kommentaren väntar på svaret.
    if (inFlightReadIdRef.current) return;
    const live = useOpenClawStore.getState();
    if (live.isStreaming || !chatId || !live.scopeKey.endsWith(`::${chatId}`)) return;
    const currentCustomer = latestCustomerTurnId(live.messages);
    let retryAt = Infinity;
    for (const entry of visibleDigests) {
      const { receipt } = entry;
      const key = digestKey(receipt);
      if (completedDigests.current.has(key)) continue;
      const isForeground = receipt.versionId === activeVersionId && activeVersionIsLatest;
      const status = isForeground ? activeVersionStatus : entry.status;
      if (status !== "superseded" && !isTerminalPostBuildStatus(status)) continue;
      const missionResult = {
        messages: live.messages, scopeKey: live.scopeKey,
        actionId: receipt.actionId, versionId: receipt.versionId,
      };
      const complete = () => {
        takeMissionContinuation(missionResult);
        completedDigests.current.add(key);
        setQueuedDigests((queue) => {
          const next = new Map(queue);
          next.delete(key);
          return next;
        });
      };
      // Nothing was built when the change was not applied: no repair of the base.
      const repairMission = isForeground && status !== "superseded" && !receipt.changeNotApplied &&
        canConsiderPostBuildRepair(status) && readOpenClawPowers().armedAutonomy
        ? peekMissionContinuation(missionResult)
        : null;
      const isCustomerTurnCurrent = entry.scopeKey === live.scopeKey && entry.customerTurnId === currentCustomer &&
        entry.builderStreamNumber === builderStream.current.number;
      const canDispatch = status !== "superseded" && isCustomerTurnCurrent &&
        entry.attempts < BUILD_DIGEST_ATTEMPTS && decidePostBuildDigest({
        next: { chatId, activeVersionId, versionStatus: activeVersionStatus, versionIsLatest: activeVersionIsLatest, isStreaming: isAnyStreaming },
        enabled: digestEnabled || Boolean(repairMission), agentStreaming,
        continuationActive: live.armedContinuation !== null, lastDigestVersionId: null,
        savedVersionId: receipt.versionId,
      }).kind === "digest";
      const reportOutcome = () => {
        const row: OpenClawMessage = {
          id: `build-outcome:${receipt.versionId}${receipt.outcomeId ? `:${receipt.outcomeId}` : ""}`,
          role: "assistant", kind: "chat", timestamp: Date.now(),
          content: describePostBuildOutcome(receipt.versionId, status, receipt.baseVersionId, receipt.changeNotApplied),
          builderTarget: { chatId, versionId: receipt.versionId },
          turnId: receipt.turnId,
          originatingTurnId: receipt.turnId,
          // Efter byggets egna rader. Förut ärvde raden ankaret från agentens
          // åtgärd och hamnade ovanför prompten och byggkortet den beskriver.
          anchorBuilderMessageId: entry.anchor.messageId ?? lastBuilderMessageId,
          anchorBuilderMessageIndex: entry.anchor.index ?? builderMessageCount,
        };
        useOpenClawStore.getState().addMessage(row);
        void persistAgentMessages(chatId, [row]);
        complete();
      };
      if (!canDispatch) {
        reportOutcome();
        continue;
      }
      // After the fast checks, use the existing version status poll. Real
      // verification waits for durable state to change. A transport failure
      // gets one retry on a new successful observation, even if the state holds.
      const repairObservation = activeVersionRepairObservation ?? entry.repairObservation;
      const durableChanged = repairObservation?.postBuildRepairPending !== entry.repairObservation?.postBuildRepairPending;
      const repairChecks = durableChanged ? 0 : entry.repairChecks;
      const retryTransport = entry.repairWait === "retryable-error" && repairObservation !== entry.repairObservation;
      if (repairMission && repairChecks >= BUILD_REPAIR_CHECKS && !retryTransport) continue;
      if (Date.now() < entry.retryAt) {
        retryAt = Math.min(retryAt, entry.retryAt);
        continue;
      }
      digestInFlight.current = true;
      let accepted = false;
      let repairWait: RepairWait | undefined;
      const settled = () => {
        digestInFlight.current = false;
        setQueuedDigests((queue) => {
          const pending = queue.get(key);
          if (accepted) return new Map(queue); // The next ready result can be sent now.
          return pending ? new Map(queue).set(key, {
            ...pending,
            attempts: pending.attempts + (repairWait ? 0 : 1),
            repairChecks: repairWait ? repairChecks + 1 : 0,
            repairObservation,
            repairWait,
            retryAt: Date.now() + BUILD_DIGEST_RETRY_MS,
          }) : queue;
        });
      };
      const dispatch = async () => {
        const checkedRepair = repairMission ? await checkPostBuildRepairTarget(chatId, receipt.versionId) : null;
        const current = useOpenClawStore.getState();
        const stream = builderStream.current;
        if (current.scopeKey !== live.scopeKey || stream.chatId !== chatId) return;
        if (stream.activeVersionId === receipt.versionId && stream.activeVersionIsLatest &&
            stream.activeVersionStatus !== status) {
          accepted = true; // Re-evaluate the queued receipt with its new status.
          return;
        }
        if (latestCustomerTurnId(current.messages) !== currentCustomer || stream.isStreaming ||
            stream.number !== entry.builderStreamNumber || stream.activeVersionId !== receipt.versionId ||
            !stream.activeVersionIsLatest) {
          accepted = true;
          reportOutcome();
          return;
        }
        const stillHasRepairConsent = readOpenClawPowers().armedAutonomy &&
          peekMissionContinuation({ ...missionResult, messages: current.messages });
        if ((checkedRepair?.kind === "pending" || checkedRepair?.kind === "retryable-error") && stillHasRepairConsent) {
          repairWait = checkedRepair.kind;
          return;
        }
        const repair = checkedRepair?.kind === "verified" && stillHasRepairConsent && receipt.actionId
          ? { ...checkedRepair.target, baseActionId: receipt.actionId }
          : null;
        if (!digestEnabled && !repair) {
          accepted = true;
          reportOutcome();
          return;
        }
        await sendRef.current(
          buildPostBuildDigestPrompt({ ...receipt, versionStatus: status, repairDiagnosis: repair?.diagnosis }),
          {
            allowArming: false, countTowardCampaignQuota: false, internal: true, hideUnacceptedResponse: true,
            builderTarget: { chatId, versionId: receipt.versionId, ...(repair && { filesRevision: repair.filesRevision }) },
            originatingTurnId: receipt.turnId,
            ...(repair && repairMission && { mission: { rootTurnId: repairMission.missionTurnId, repair } }),
            onDispatchAccepted: () => {
              if (useOpenClawStore.getState().scopeKey !== live.scopeKey) return;
              accepted = true;
              complete();
            },
          },
        );
      };
      void dispatch().then(settled, settled);
      return;
    }
    if (!Number.isFinite(retryAt)) return;
    const timer = setTimeout(() => setQueuedDigests((queue) => new Map(queue)), Math.max(0, retryAt - Date.now()));
    return () => clearTimeout(timer);
  }, [
    chatId, activeVersionId, activeVersionStatus, activeVersionRepairObservation, activeVersionIsLatest, isAnyStreaming,
    digestEnabled, agentStreaming, visibleDigests, latestCustomer, lastBuilderMessageId, builderMessageCount,
    readSettled,
  ]);

  const value = useMemo<SajtagentContextValue>(
    () => ({
      available,
      configured,
      healthStatus,
      recheckHealth,
      historyReady,
      fastMode: fastModeReady && chatId
        ? { enabled: fastChats.has(chatId), setEnabled: setFastMode }
        : undefined,
      messages: chat.messages,
      isStreaming: chat.isStreaming,
      send,
      stop: chat.stop,
      clearConversation: chat.clearConversation,
      armedMandate,
      campaignScript,
    }),
    [available, configured, healthStatus, recheckHealth, historyReady, chatId, fastModeReady, fastChats, setFastMode, chat.messages, chat.isStreaming, chat.stop, chat.clearConversation, send, armedMandate, campaignScript],
  );

  return (
    <SajtagentContext.Provider value={value}>
      {children}
      {visibleDigests.map((entry) => entry.receipt.versionId === activeVersionId && activeVersionIsLatest
        ? null
        : <ObserveSavedVersion key={digestKey(entry.receipt)} receipt={entry.receipt} onStatus={observeDigestStatus} />)}
    </SajtagentContext.Provider>
  );
}
