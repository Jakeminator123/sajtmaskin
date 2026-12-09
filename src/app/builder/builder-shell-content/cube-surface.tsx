"use client";

/**
 * Byggkuben i buildern: chattpanelens innehåll som sex sidor i en flyttbar
 * panel över förhandsvisningen, eller utfällda som sex kort.
 *
 * | Sida | Innehåll | Ägare |
 * |---|---|---|
 * | Chatt | Alinas scen överst när hon finns (går att fälla ned; rösten av tills kunden slår på den), komposern och det senaste svaret | `SajtagentAvatar` (scen), `ChatInterface` (utlopp), `latest-reply.ts` |
 * | Svar | Den gemensamma tidslinjen | `MessageList` (utlopp) |
 * | Bygglogg | F3-ytorna, senaste byggets läge, filer och (full logg) arbetslogg | F3-ytorna (utlopp), `CubeBuildLogFace` |
 * | Verktyg | Befogenheter, modellnivå och byggval | `CubeToolsFace` |
 * | Alina | Alina med röst och bild (id `avatar`); komposern under scenen när hon finns, och scenen går att fälla ihop | `SajtagentAvatar` (scen), `ChatInterface` (utlopp) |
 * | Sajtkarta | Sajtens sidor; ett klick visar sidan | `CubeSitemapFace` |
 *
 * Komposern, tidslinjen och F3-ytorna är samma instanser som i chattpanelen:
 * skalet renderar dem en gång och kuben visar dem genom utlopp
 * (`relocation.tsx`). Ett layoutbyte avmonterar därför ingenting — utkast,
 * bilagor och pågående uppladdningar ligger kvar.
 *
 * Ytan äger bara kubens egna val: vilken sida som står fram, hur många svar
 * som inte har visats, om Alinas scen visas och om hennes röst är på (sparat
 * med layouten).
 */

import { useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import {
  ArrowRight,
  Bot,
  ChevronDown,
  ChevronUp,
  FolderTree,
  Loader2,
  MessageSquare,
  PenLine,
  ScrollText,
  SlidersHorizontal,
  TriangleAlert,
  Video,
  VideoOff,
} from "lucide-react";
import { BuilderCube, type CubeFaceSpec } from "@/components/builder/cube/BuilderCube";
import { useCubeLayout } from "@/components/builder/cube/cube-layout-storage";
import type { CubeFaceId } from "@/components/builder/cube/cube-model";
import { CubeBuildLogFace, type BuildLogPreview } from "@/components/builder/cube/faces/CubeBuildLogFace";
import { CubeSitemapFace } from "@/components/builder/cube/faces/CubeSitemapFace";
import { CubeToolsFace } from "@/components/builder/cube/faces/CubeToolsFace";
import { CubeSheetOutlet, useCubeSheetState } from "@/components/builder/cube/cube-sheet";
import { latestConversationReply, type LatestReply } from "@/components/builder/cube/latest-reply";
import { RelocationOutlet, type RelocationSlot } from "@/components/builder/cube/relocation";
import {
  AlinaVoiceButton,
  SajtagentAvatar,
  type SajtagentAvatarCube,
} from "@/components/builder/chat/sajtagent/SajtagentAvatar";
import { useSajtagent } from "@/components/builder/chat/sajtagent/SajtagentProvider";
import type { AlinaSpeech } from "@/components/avatar/alina-stage";
import {
  countIncomingConversationMessages,
  countVisibleConversationMessages,
} from "@/components/builder/chat/conversation-count";
import { useAlinaAvatarEnabled } from "@/lib/avatar/use-alina-config";
import { BUILD_CONTINUES_WHEN_LEFT } from "@/lib/builder/chat-collapse-status";
import { useFullBuildLogGesture } from "@/lib/builder/full-build-log";
import type { BuilderViewModel } from "../useBuilderPageController";

/** Utloppen för det innehåll som skalet äger och kuben bara visar. */
export interface BuilderCubeSlots {
  composer: RelocationSlot;
  timeline: RelocationSlot;
  /** F3-ytorna (nycklar som saknas, integrationsbyggets läge). */
  notices: RelocationSlot;
}

export interface BuilderCubeSurfaceProps {
  vm: BuilderViewModel;
  slots: BuilderCubeSlots;
  openBuildLogRef?: Ref<(messageId: string) => void>;
  preview?: BuildLogPreview;
  /** Ett bygge pågår eller builderns interaktion är låst. */
  locked: boolean;
  /**
   * Status som måste synas där man skriver: samma text som raden över den
   * nedfällda chatten bär (`resolveChatCollapseStatusText`).
   */
  statusText: string | null;
  /** F3 väntar på användaren (nycklar eller «Fortsätt integrationsbygget»). */
  noticesPending: boolean;
  /**
   * Räknare för komposerns egna utskick (`ChatInterface.onTurnSent`). Den
   * vrider fram Svar; Sajtagentens utskick till byggmotorn räknas inte.
   */
  composerTurns: number;
  /**
   * Räknare för komposerns utskick som avvisades innan de skrevs ner
   * (`ChatInterface.onTurnKept`). Utkastet ligger kvar, så kuben vrider
   * tillbaka till Chatt.
   */
  composerTurnsKept: number;
  /** Använd hela chattytan med flikar, utan flyttbara kort. */
  embedded?: boolean;
  conversationTogether?: boolean;
  /** Det omgivande skalets chattflik är synlig. */
  visible?: boolean;
  onShowPreview?: () => void;
  onExit: () => void;
}

/** Där fokus landar efter ett byte mellan panel och kub, i den ordningen. */
const FOCUS_AFTER_SWITCH = [
  // Komposern: i kuben på Chatt-sidan, i panelen där den står.
  'textarea[data-openclaw-text-target="builder.chat.primary"]',
  // Kubens valda flik, när Chatt-sidan inte står fram.
  '[role="tab"][aria-selected="true"]',
  // Kortlägets fält, när Chatt-kortet är nedfällt.
  '[role="toolbar"][aria-label="Kort"] button',
  // Sidopanelens kubknapp, om inmatningen är spärrad just nu.
  'button[aria-label="Öppna byggkuben"]',
] as const;

/**
 * Flyttar fokus efter ett byte mellan chattpanelen och byggkuben, till det
 * första i `FOCUS_AFTER_SWITCH` som tar emot fokus. Ett dolt eller inaktivt
 * element tar inte emot fokus, och då prövas nästa.
 */
export function focusAfterLayoutSwitch(root: ParentNode): void {
  for (const selector of FOCUS_AFTER_SWITCH) {
    const element = root.querySelector<HTMLElement>(selector);
    if (!element) continue;
    element.focus({ preventScroll: true });
    if (element.ownerDocument.activeElement === element) return;
  }
}

/** Hur länge «Skriv ett nytt meddelande» väntar på att Chatt-sidan vridits fram. */
const COMPOSER_FOCUS_WAIT_MS = 1500;

/** Längst tid Alinas scen får tala klart innan den flyttar till sidan kunden bytt till. */
export const ALINA_FINISH_MAX_MS = 90_000;

/**
 * Det senaste svaret som ett kort ovanför komposern (Chatt-sidan, och Alinas
 * sida när scenen är ihopfälld). Ett tryck visar Svar.
 */
function LatestReplyCard({ reply, unread, onOpen }: { reply: LatestReply; unread: number; onOpen: () => void }) {
  const previewId = useId();
  const from = reply.from === "agent" ? "Alina" : "Sajtmaskin";
  return (
    <div className="flex flex-1 flex-col justify-end px-4 pt-4 pb-2">
      <button
        type="button"
        onClick={onOpen}
        data-testid="cube-latest-reply"
        data-unread={unread > 0 ? "" : undefined}
        aria-label={`Läs hela svaret från ${from}${unread > 0 ? `, ${unreadLabel(unread)}` : ""}`}
        aria-describedby={previewId}
        className="group border-border/70 bg-muted/25 hover:bg-muted/50 hover:border-border focus-visible:ring-ring data-unread:border-primary/40 data-unread:bg-primary/5 w-full rounded-xl border p-3 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none"
      >
        <span className="flex items-center gap-2 text-xs">
          <span className="bg-primary/10 text-primary flex size-6 shrink-0 items-center justify-center rounded-full">
            <Bot className="size-3.5" aria-hidden="true" />
          </span>
          <span className="text-foreground font-medium">{from}</span>
          {unread > 0 ? (
            <span className="bg-primary text-primary-foreground rounded-full px-1.5 py-0.5 text-[10px] leading-none font-semibold">
              {unreadLabel(unread)}
            </span>
          ) : (
            <span className="text-muted-foreground">Senaste svaret</span>
          )}
        </span>
        <span id={previewId} className="text-foreground/85 mt-2 line-clamp-4 block text-[13px] leading-5 wrap-break-word">
          {reply.text}
        </span>
        <span className="text-primary mt-2 inline-flex items-center gap-1 text-xs font-medium">
          Läs hela svaret
          <ArrowRight className="size-3 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden="true" />
        </span>
      </button>
    </div>
  );
}

/**
 * Olästa rader, som flikens märke räknar dem: svar och Alinas egna utskick.
 * Därför «nytt»/«nya» och inte «svar».
 */
function unreadLabel(unread: number): string {
  return unread === 1 ? "1 nytt" : `${unread} nya`;
}

export function BuilderCubeSurface({
  vm,
  slots,
  openBuildLogRef,
  preview,
  locked,
  statusText,
  noticesPending,
  composerTurns,
  composerTurnsKept,
  embedded = false,
  conversationTogether = false,
  visible = true,
  onShowPreview,
  onExit,
}: BuilderCubeSurfaceProps) {
  const { layout, setLayout, resetLayout, hydrated } = useCubeLayout();
  const cardsMode = !embedded && layout.mode === "cards";
  // Ett bygge som redan pågår när kuben visas (en ny chatts första bygge, en
  // omladdning mitt i ett bygge) börjar på svaren, där det syns.
  const [activeFace, setActiveFace] = useState<CubeFaceId>(() =>
    vm.isAnyStreaming ? "answers" : "chat",
  );
  const agent = useSajtagent();

  // Alinas scen står överst på Chatt-sidan från början, i den yta som annars
  // är tom (ägarbeslut 2026-12-09); kunden fäller ned den. Valet sparas med
  // layouten och gäller hela kuben. Bara den som har scenen i dag
  // (`/api/alina/config`) får ytan; för alla andra är sidan som förut.
  const alinaConfigured = useAlinaAvatarEnabled();
  // H30: kan scenen inte tala (tak, talserverfel) svarar kuben i text resten
  // av besöket, på båda sidorna.
  const [alinaStopped, setAlinaStopped] = useState(false);
  const alinaReady = alinaConfigured && Boolean(agent?.available) && !alinaStopped;
  const alinaShown = layout.alina === "shown";
  // Rösten kräver kundens eget val (koordinatorns tolkning 2026-12-09): ett
  // uppläst svar är ett betalt taljobb och ljud. Av som standard; scenen syns
  // ändå och svaren står som text i kortet under henne.
  const alinaVoice = layout.alinaVoice;
  // Före hydreringen är valet okänt: en nedfälld scen ska inte hinna laddas.
  const alinaOnChat = hydrated && alinaReady && !cardsMode && !conversationTogether;
  const alinaTalksOnChat = alinaOnChat && alinaShown && alinaVoice;

  // Samma räkning som chattens «N meddelanden», utom agentens hydrerade
  // historik: den laddas efter monteringen och är inte nya svar.
  const agentMessages = agent?.messages;
  // `messageCount` avgör när historiken har laddats; `incomingCount` är det
  // som kan vara oläst: det som kommit till kunden. Det kunden själv skrev är
  // aldrig «nytt», inte heller när utskicket inte vrider kuben (Alinas sida).
  const { messageCount, incomingCount } = useMemo(() => {
    const live = (agentMessages ?? []).filter((message) => !message.hydrated);
    return {
      messageCount: countVisibleConversationMessages(vm.messages, live),
      incomingCount: countIncomingConversationMessages(vm.messages, live),
    };
  }, [vm.messages, agentMessages]);

  // Det användaren skickar från komposern vrider fram svaren: frågan och
  // svaret hamnar på Svar-sidan, inte där man skrev. Inget annat vrider —
  // varken ett svar som kommer senare eller Sajtagentens egna utskick till
  // byggmotorn; de får inte ta inmatningen från den som redan skriver nästa
  // meddelande. De räknas som olästa. I kortläget syns båda, så där rörs inget.
  // Står Alina överst på Chatt stannar kuben där, som på hennes egen sida: hon
  // läser upp svaret och kortet visar det.
  // Tillståndet justeras under rendering (inte i en effekt), som i
  // `FloatingCollapsedChatInput`: ett nytt värde ger rätt sida i samma bild.
  const [trackedTurns, setTrackedTurns] = useState(composerTurns);
  if (trackedTurns !== composerTurns) {
    setTrackedTurns(composerTurns);
    if (
      !conversationTogether && composerTurns > trackedTurns && !cardsMode && activeFace === "chat" &&
      !alinaTalksOnChat
    ) {
      setActiveFace("answers");
    }
  }
  // Avvisades utskicket innan det skrevs ner ligger utkastet kvar under Chatt:
  // dit vrids kuben tillbaka, om den fortfarande står på Svar.
  const [trackedKept, setTrackedKept] = useState(composerTurnsKept);
  if (trackedKept !== composerTurnsKept) {
    setTrackedKept(composerTurnsKept);
    if (!conversationTogether && composerTurnsKept > trackedKept && !cardsMode && activeFace === "answers") {
      setActiveFace("chat");
    }
  }
  // Chatt-sidan visar det senaste svaret i stället för en tom vägvisning, så
  // den som skriver ser vad som kom utan att vrida kuben.
  const latestReply = useMemo(
    () => latestConversationReply(vm.messages, agentMessages ?? []),
    [vm.messages, agentMessages],
  );
  const latestReplyId = latestReply?.id ?? null;
  const [trackedCount, setTrackedCount] = useState(messageCount);
  const [seenCount, setSeenCount] = useState(incomingCount);
  // Svaret som stod sist när Svar senast visades. Kortet märker bara ett svar
  // som «nytt» när det är svaret på kortet som är oläst, inte när en annan rad
  // (Alinas byggorder, ett bygge som pågår) har kommit sedan dess.
  const [seenReplyId, setSeenReplyId] = useState(latestReplyId);
  if (trackedCount !== messageCount) {
    setTrackedCount(messageCount);
    // En öppnad chatt laddar sin historik efter monteringen. Den är inget
    // oläst.
    if (trackedCount === 0) {
      setSeenCount(incomingCount);
      setSeenReplyId(latestReplyId);
    }
  }
  const inlineConversation = conversationTogether && !cardsMode;
  const timelineInChat = inlineConversation && activeFace !== "answers";
  const composerInHistory = inlineConversation && activeFace === "answers";
  // Alinas sida får komposern under scenen när hon finns här, så kunden ser
  // henne medan hen skriver. Komposern har bara ett utlopp åt gången: Chatt
  // släpper den så länge Alina står fram. Komposern visar ingen egen scen i
  // kuben (`avatarElsewhere`).
  const composerOnAlina =
    !cardsMode && activeFace === "avatar" && alinaConfigured && Boolean(agent?.available);
  const [alinaFolded, setAlinaFolded] = useState(false);
  const alinaStageId = useId();
  const alinaChatSceneId = useId();

  // Kubens enda scen: två scener skulle läsa upp varje svar två gånger, och
  // betala för det två gånger. Den står där kunden senast såg henne, på Chatt
  // eller på Alinas sida; andra sidor flyttar den inte, så att byta mellan
  // Chatt och Svar startar inte om henne. Som kort har Alina sitt eget kort.
  // Talar hon när kunden byter mellan Chatt och Alinas sida flyttar scenen
  // först när hon talat klart: en flytt laddar om scenen, och ett avbrutet
  // svar läses aldrig upp igen. Sidan hon ska till säger det under tiden.
  const [alinaLastFace, setAlinaLastFace] = useState<"chat" | "avatar">(
    activeFace === "avatar" ? "avatar" : "chat",
  );
  if ((activeFace === "chat" || activeFace === "avatar") && activeFace !== alinaLastFace) {
    setAlinaLastFace(activeFace);
  }
  const [alinaBusy, setAlinaBusy] = useState(false);
  const [alinaHostFace, setAlinaHostFace] = useState(alinaLastFace);
  if (!alinaBusy && alinaHostFace !== alinaLastFace) setAlinaHostFace(alinaLastFace);
  // Ett tal som aldrig rapporteras klart (talserver som hänger) håller inte
  // kvar scenen för alltid.
  useEffect(() => {
    if (!alinaBusy || alinaHostFace === alinaLastFace) return;
    const timer = setTimeout(() => setAlinaBusy(false), ALINA_FINISH_MAX_MS);
    return () => clearTimeout(timer);
  }, [alinaBusy, alinaHostFace, alinaLastFace]);
  const alinaHost: "chat" | "avatar" | null = cardsMode
    ? layout.folded.includes("avatar") ? null : "avatar"
    : alinaHostFace === "avatar" ? "avatar" : alinaOnChat ? "chat" : null;
  const setAlinaShown = useCallback(
    (shown: boolean) => setLayout((current) => ({ ...current, alina: shown ? "shown" : "folded" })),
    [setLayout],
  );
  const setAlinaVoice = useCallback(
    (on: boolean) => setLayout((current) => ({ ...current, alinaVoice: on })),
    [setLayout],
  );
  const stopAlina = useCallback(() => setAlinaStopped(true), []);
  // Tal bara där hon syns. Rösten av, kuben dold (mobilens flik
  // Förhandsvisning) eller scenen hopfälld på hennes sida («Fäll ihop Alina»,
  // monterad men dold): hon tystnar. Står scenen på en sida kunden vridit bort
  // från talar hon klart men börjar inget nytt svar.
  const alinaHiddenOnFace = composerOnAlina && alinaFolded;
  const alinaSpeech = (where: "chat" | "avatar"): AlinaSpeech =>
    !alinaVoice || !visible || (where === "avatar" && alinaHiddenOnFace)
      ? "off"
      : cardsMode || activeFace === where
        ? "on"
        : "finish";
  const alinaChatSpeech = alinaSpeech("chat");
  const alinaFaceSpeech = alinaSpeech("avatar");
  // Samma villkor utan rösten: scenen syns för kunden (byggguidens porträtt).
  const alinaSeen = (where: "chat" | "avatar"): boolean =>
    visible && !(where === "avatar" && alinaHiddenOnFace) && (cardsMode || activeFace === where);
  const alinaChatSeen = alinaSeen("chat");
  const alinaFaceSeen = alinaSeen("avatar");
  const alinaChatCube = useMemo<SajtagentAvatarCube>(
    () => ({
      shown: alinaShown,
      onShownChange: setAlinaShown,
      host: alinaHost === "chat",
      busy: alinaBusy,
      onBusyChange: setAlinaBusy,
      voice: alinaVoice,
      onVoiceChange: setAlinaVoice,
      speech: alinaChatSpeech,
      seen: alinaChatSeen,
      stopped: alinaStopped,
      onUnavailable: stopAlina,
    }),
    [
      alinaShown,
      setAlinaShown,
      alinaHost,
      alinaBusy,
      alinaVoice,
      setAlinaVoice,
      alinaChatSpeech,
      alinaChatSeen,
      alinaStopped,
      stopAlina,
    ],
  );
  const alinaFaceCube = useMemo<SajtagentAvatarCube>(
    () => ({ ...alinaChatCube, host: alinaHost === "avatar", speech: alinaFaceSpeech, seen: alinaFaceSeen }),
    [alinaChatCube, alinaHost, alinaFaceSpeech, alinaFaceSeen],
  );
  const answersVisible = visible &&
    (cardsMode ? !layout.folded.includes("answers") : activeFace === "answers" || (inlineConversation && activeFace === "chat"));
  if (answersVisible && seenCount !== incomingCount) setSeenCount(incomingCount);
  // Utan något oläst är svaret på kortet läst, också när det byts av historik
  // som laddas sent.
  if ((answersVisible || incomingCount === seenCount) && seenReplyId !== latestReplyId) {
    setSeenReplyId(latestReplyId);
  }
  const unread = answersVisible ? 0 : Math.max(0, incomingCount - seenCount);
  const unreadOnCard = latestReplyId !== seenReplyId ? unread : 0;

  // Visar en sida oavsett läge: kuben vrids dit; i kortläget fälls kortet ut
  // och lyfts överst.
  const revealFace = useCallback(
    (face: CubeFaceId) => {
      setLayout((current) => {
        if (embedded || current.mode !== "cards") return current;
        const folded = current.folded.includes(face)
          ? current.folded.filter((id) => id !== face)
          : current.folded;
        const order =
          current.order.at(-1) === face
            ? current.order
            : [...current.order.filter((id) => id !== face), face];
        return folded === current.folded && order === current.order
          ? current
          : { ...current, folded, order };
      });
      setActiveFace(face);
    },
    [embedded, setLayout],
  );
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);
  const logContainer = useRef<HTMLDivElement>(null);
  const openBuildLog = useCallback((messageId: string | null) => {
    setSelectedLogId(messageId);
    revealFace("buildlog");
    requestAnimationFrame(() => {
      const panel = logContainer.current?.closest<HTMLElement>("[data-cube-face]");
      if (!panel) return;
      // The cube face is inert during the turn animation. Its dock tab is already usable.
      const tabId = panel.getAttribute("aria-labelledby");
      const target = panel.hasAttribute("inert") && tabId ? document.getElementById(tabId) : panel;
      target?.focus({ preventScroll: true });
    });
  }, [revealFace]);
  const showBuildLog = useCallback(() => openBuildLog(null), [openBuildLog]);
  useImperativeHandle(openBuildLogRef, () => openBuildLog, [openBuildLog]);
  const fullLogGesture = useFullBuildLogGesture();
  // En egen sida (förslagsytan) ligger över sidan som står fram. Ett byte av
  // sida stänger den, så en flik alltid visar det den heter.
  const { active: sheetActive, dismiss: dismissSheet } = useCubeSheetState();
  const changeFace = useCallback((face: CubeFaceId) => {
    if (sheetActive) dismissSheet();
    setActiveFace(face);
  }, [sheetActive, dismissSheet]);
  const showAnswers = useCallback(() => changeFace("answers"), [changeFace]);

  // «Skriv ett nytt meddelande» på Svar-sidan vrider fram Chatt och lägger
  // markören i komposern när sidan går att nå (efter vridningen).
  const chatFaceRef = useRef<HTMLDivElement>(null);
  const composerFocusFrame = useRef<number | null>(null);
  useEffect(() => () => {
    if (composerFocusFrame.current !== null) cancelAnimationFrame(composerFocusFrame.current);
  }, []);
  const writeNewMessage = useCallback(() => {
    changeFace("chat");
    if (composerFocusFrame.current !== null) cancelAnimationFrame(composerFocusFrame.current);
    const started = performance.now();
    const tryFocus = () => {
      composerFocusFrame.current = null;
      const root = chatFaceRef.current;
      const field =
        root?.querySelector<HTMLTextAreaElement>('textarea[data-openclaw-text-target="builder.chat.primary"]') ??
        root?.querySelector<HTMLTextAreaElement>("textarea");
      if (field && !field.disabled && !field.closest("[inert]")) {
        field.focus({ preventScroll: true });
        return;
      }
      if (performance.now() - started < COMPOSER_FOCUS_WAIT_MS) {
        composerFocusFrame.current = requestAnimationFrame(tryFocus);
      }
    };
    composerFocusFrame.current = requestAnimationFrame(tryFocus);
  }, [changeFace]);

  // Ett svar som kommer medan en annan sida än Chatt och Svar står fram får
  // en knapp över sidan. Chatt-sidan visar själv det senaste svaret, och på
  // Alinas sida med komposern läser hon upp det (ihopfälld: kortet visar det).
  const newReplyPill =
    unread > 0 && !cardsMode && !sheetActive && activeFace !== "chat" && activeFace !== "answers" &&
    !composerOnAlina;
  const answersLabel = inlineConversation ? "Historik" : "Svar";

  const isStreaming = vm.isAnyStreaming;
  const composerStatus = isStreaming ? "Bygger …" : statusText;
  const sitemapVisible = visible &&
    (cardsMode ? !layout.folded.includes("sitemap") : activeFace === "sitemap");

  // Statusen står där man skriver (`statusText`): på Chatt, och under Alina
  // när komposern står där.
  const composerStatusRow = useMemo(() => composerStatus ? (
    <div
      className="border-border/60 bg-muted/30 text-muted-foreground mx-4 mb-2 flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
      role="status"
      data-testid="cube-composer-status"
    >
      {isStreaming ? (
        <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
      ) : (
        <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
      )}
      {isStreaming ? (
        <span className="min-w-0 flex-1">
          <span className="text-foreground/90 block truncate">{composerStatus}</span>
          <span className="block" data-testid="build-continues-note">{BUILD_CONTINUES_WHEN_LEFT}</span>
        </span>
      ) : (
        <span className="text-foreground/90 min-w-0 flex-1 truncate">{composerStatus}</span>
      )}
      <button
        type="button"
        onClick={showBuildLog}
        className="hover:text-foreground focus-visible:ring-ring shrink-0 rounded-sm underline underline-offset-2 focus-visible:ring-2 focus-visible:outline-none"
      >
        Visa bygglogg
      </button>
    </div>
  ) : null, [composerStatus, isStreaming, showBuildLog]);

  const faces = useMemo<Record<CubeFaceId, CubeFaceSpec>>(
    () => ({
      chat: {
        label: "Chatt",
        icon: <MessageSquare />,
        content: (
          // Ytan ovanför komposern växer (`flex-1`) i stället för att
          // komposern slutjusteras: innehåll som svämmar över uppåt i en
          // slutjusterad flexbox går inte att rulla till.
          <div ref={chatFaceRef} className="flex h-full min-h-0 flex-col overflow-y-auto">
            {alinaOnChat ? (
              <>
                {/* Samma knapp på samma ställe fäller ned och fäller upp.
                    Rösten är ett eget val, av tills kunden slår på den. */}
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 px-3 pt-2">
                  {alinaShown ? (
                    <AlinaVoiceButton on={alinaVoice} onChange={setAlinaVoice} className="max-sm:h-11 max-sm:px-3" />
                  ) : null}
                  <button
                    type="button"
                    aria-expanded={alinaShown}
                    aria-controls={alinaChatSceneId}
                    onClick={() => setAlinaShown(!alinaShown)}
                    data-testid="cube-chat-alina-toggle"
                    className="text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:ring-ring inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none max-sm:h-11 max-sm:px-3"
                  >
                    {alinaShown ? (
                      <VideoOff className="size-3.5" aria-hidden="true" />
                    ) : (
                      <Video className="size-3.5" aria-hidden="true" />
                    )}
                    {alinaShown ? "Fäll ned Alina" : "Visa Alina"}
                  </button>
                </div>
                {/* Ett tak på höjden (en tredjedel av sidan, högst 13rem) och
                    en remsa som minst: senaste svaret och komposern trycks
                    aldrig undan, scenen krymper först. */}
                <div
                  id={alinaChatSceneId}
                  hidden={!alinaShown}
                  data-testid="cube-chat-alina"
                  className={
                    alinaShown
                      ? "min-h-18 shrink grow-0 basis-[min(13rem,34%)] px-3 pt-1 [container-type:size]"
                      : undefined
                  }
                >
                  {alinaShown ? <SajtagentAvatar variant="top" cube={alinaChatCube} /> : null}
                </div>
              </>
            ) : null}
            {timelineInChat ? (
              <RelocationOutlet slot={slots.timeline} className="relative min-h-0 flex-1 overflow-hidden" />
            ) : !cardsMode && !inlineConversation && latestReply ? (
              <LatestReplyCard reply={latestReply} unread={unreadOnCard} onOpen={showAnswers} />
            ) : !cardsMode && !inlineConversation ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-4 text-center">
                <span className="bg-primary/10 text-primary flex size-10 items-center justify-center rounded-full">
                  <MessageSquare className="size-5" aria-hidden="true" />
                </span>
                <p className="text-foreground text-sm font-medium">Vad vill du göra med sajten?</p>
                <p className="text-muted-foreground max-w-64 text-xs leading-5">
                  Ställ en fråga eller beskriv en ändring. Svaret visas under Svar.
                </p>
              </div>
            ) : (
              // Som kort står svaren bredvid; då behövs ingen vägvisning.
              <div className="flex-1" />
            )}
            <div>
              {composerOnAlina ? null : composerStatusRow}
              {!composerInHistory && !composerOnAlina && <RelocationOutlet slot={slots.composer} />}
            </div>
          </div>
        ),
      },
      answers: {
        label: answersLabel,
        icon: <Bot />,
        badge: unread > 0 ? unread : undefined,
        content: (
          <div className="flex h-full min-h-0 flex-col">
            {!timelineInChat && <RelocationOutlet
              slot={slots.timeline}
              className="relative min-h-0 flex-1 overflow-hidden"
            />}
            {composerInHistory ? (
              <RelocationOutlet slot={slots.composer} />
            ) : !cardsMode && !inlineConversation ? (
              // Ser ut som komposerns textruta: ett tryck vrider fram Chatt med
              // markören i komposern. Utkastet ligger kvar där.
              <div className="border-border/60 shrink-0 border-t px-3 py-2.5">
                <button
                  type="button"
                  onClick={writeNewMessage}
                  data-testid="cube-write-new"
                  className="border-border/70 bg-background/80 text-muted-foreground hover:border-primary/40 hover:text-foreground focus-visible:ring-ring flex h-10 w-full items-center gap-2 rounded-xl border px-3 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:outline-none max-sm:h-11"
                >
                  <span className="min-w-0 flex-1 truncate">Skriv ett nytt meddelande</span>
                  <PenLine className="size-4 shrink-0" aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </div>
        ),
      },
      buildlog: {
        label: "Bygglogg",
        icon: <ScrollText />,
        badge: isStreaming || statusText || noticesPending ? "dot" : undefined,
        // Adminens dolda gest (fem snabba tryck) slår på full logg; för alla
        // andra är den `undefined`.
        onTabPress: fullLogGesture,
        content: (
          <div className="flex h-full min-h-0 flex-col">
            {/* F3-ytorna bär sina egna marginaler; tomt utlopp tar ingen plats. */}
            <RelocationOutlet slot={slots.notices} className="max-h-1/2 shrink-0 overflow-y-auto" />
            <div ref={logContainer} className="min-h-0 flex-1">
              <CubeBuildLogFace
                messages={vm.messages}
                isStreaming={isStreaming}
                selectedMessageId={selectedLogId}
                preview={preview}
                onShowLatest={showBuildLog}
              />
            </div>
          </div>
        ),
      },
      tools: {
        label: "Verktyg",
        icon: <SlidersHorizontal />,
        content: (
          <CubeToolsFace
            selectedModelTier={vm.selectedModelTier}
            onSelectedModelTierChange={vm.setSelectedModelTier}
            digestEnabled={vm.tipsEnabled}
            onDigestEnabledChange={vm.setTipsEnabled}
            enableThinking={vm.enableThinking}
            onEnableThinkingChange={vm.setEnableThinking}
            enableImageGenerations={vm.enableImageGenerations}
            onEnableImageGenerationsChange={vm.setEnableImageGenerations}
            imageGenerationsSupported={vm.isImageGenerationsSupported}
            locked={locked}
            agentConfigured={Boolean(agent?.configured ?? agent?.available)}
          />
        ),
      },
      avatar: {
        label: "Alina",
        icon: <Video />,
        content: (
          // Rullar som Chatt-sidan: komposern växer med verktygsraden,
          // webbsidan och «Skapa media», och sidan klipper annars bort Skicka
          // och beställningsknappen.
          <div className="flex h-full min-h-0 flex-col overflow-y-auto" data-testid="cube-alina-face">
            {/* Alltid första barnet: scenen monteras aldrig om när komposern
                kommer eller går, och ihopfälld är den dold men igång. */}
            <div id={alinaStageId} hidden={alinaHiddenOnFace} className="min-h-0 flex-1">
              <SajtagentAvatar variant="stage" composerBelow={composerOnAlina} cube={alinaFaceCube} />
            </div>
            {composerOnAlina ? (
              <>
                {alinaFolded ? (
                  latestReply ? (
                    <LatestReplyCard reply={latestReply} unread={unreadOnCard} onOpen={showAnswers} />
                  ) : (
                    <div className="flex-1" />
                  )
                ) : null}
                {composerStatusRow}
                <div className="border-border/60 flex shrink-0 justify-center border-t px-3 pt-1">
                  <button
                    type="button"
                    aria-expanded={!alinaFolded}
                    aria-controls={alinaStageId}
                    onClick={() => setAlinaFolded((folded) => !folded)}
                    data-testid="cube-alina-fold"
                    className="text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:ring-ring inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none max-sm:h-11 max-sm:px-3"
                  >
                    {alinaFolded ? (
                      <ChevronDown className="size-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronUp className="size-3.5" aria-hidden="true" />
                    )}
                    {alinaFolded ? "Fäll ut Alina" : "Fäll ihop Alina"}
                  </button>
                </div>
                <RelocationOutlet slot={slots.composer} />
              </>
            ) : null}
          </div>
        ),
      },
      sitemap: {
        label: "Sajtkarta",
        icon: <FolderTree />,
        content: (
          <CubeSitemapFace
            chatId={vm.chatId}
            versionId={vm.activeVersionId}
            previewUrl={vm.currentPreviewUrl}
            refreshToken={vm.previewRefreshToken}
            visible={sitemapVisible}
            onNavigate={onShowPreview}
          />
        ),
      },
    }),
    [
      agent?.available,
      agent?.configured,
      composerStatusRow,
      fullLogGesture,
      inlineConversation,
      timelineInChat,
      composerInHistory,
      isStreaming,
      cardsMode,
      locked,
      noticesPending,
      onShowPreview,
      selectedLogId,
      preview,
      showBuildLog,
      showAnswers,
      writeNewMessage,
      latestReply,
      answersLabel,
      composerOnAlina,
      alinaFolded,
      alinaHiddenOnFace,
      alinaStageId,
      alinaOnChat,
      alinaShown,
      alinaChatSceneId,
      setAlinaShown,
      alinaVoice,
      setAlinaVoice,
      alinaChatCube,
      alinaFaceCube,
      sitemapVisible,
      slots.composer,
      slots.notices,
      slots.timeline,
      statusText,
      unread,
      unreadOnCard,
      vm.activeVersionId,
      vm.chatId,
      vm.currentPreviewUrl,
      vm.enableImageGenerations,
      vm.enableThinking,
      vm.isImageGenerationsSupported,
      vm.messages,
      vm.previewRefreshToken,
      vm.selectedModelTier,
      vm.setEnableImageGenerations,
      vm.setEnableThinking,
      vm.setSelectedModelTier,
      vm.setTipsEnabled,
      vm.tipsEnabled,
    ],
  );

  return (
    <BuilderCube
      label="Byggkuben"
      faces={faces}
      activeFace={activeFace}
      onActiveFaceChange={changeFace}
      overlay={
        <>
          <CubeSheetOutlet />
          {/* Läses upp när ett svar kommer bakom en annan sida. */}
          <div role="status" className="absolute inset-x-0 bottom-3 flex justify-center px-3">
            {newReplyPill ? (
              <button
                type="button"
                onClick={showAnswers}
                data-testid="cube-new-reply"
                className="bg-primary text-primary-foreground hover:bg-primary-hover focus-visible:ring-ring pointer-events-auto inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium shadow-lg shadow-black/30 transition-colors focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none max-sm:h-11 max-sm:px-4"
              >
                <Bot className="size-3.5" aria-hidden="true" />
                {unreadLabel(unread)} i {answersLabel}
                <ArrowRight className="size-3" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </>
      }
      overlayActive={sheetActive}
      position={{ x: layout.cube.x, y: layout.cube.y }}
      onPositionChange={(position) => setLayout((l) => ({ ...l, cube: { ...l.cube, ...position } }))}
      size={{ width: layout.cube.width, height: layout.cube.height }}
      onSizeChange={(size) => setLayout((l) => ({ ...l, cube: { ...l.cube, ...size } }))}
      mode={layout.mode}
      embedded={embedded}
      onModeChange={(mode) => setLayout((l) => ({ ...l, mode }))}
      cards={{ rects: layout.cards, folded: layout.folded, order: layout.order }}
      onCardsChange={(cards) =>
        setLayout((l) => ({ ...l, cards: cards.rects, folded: cards.folded, order: cards.order }))
      }
      onResetLayout={resetLayout}
      onExit={onExit}
    />
  );
}
