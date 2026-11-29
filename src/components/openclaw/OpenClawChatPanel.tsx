"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefCallback,
} from "react";
import {
  Bot,
  Expand,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Send,
  Square,
  Trash2,
  Video,
  VideoOff,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  formatAdviceRemaining,
  KOSTNADSFRI_FOLLOWUP_CONTINUE_LABEL,
  KOSTNADSFRI_FOLLOWUP_SKIP_ACK,
  KOSTNADSFRI_FOLLOWUP_SKIP_HINT,
  KOSTNADSFRI_FOLLOWUP_SKIP_ID,
  KOSTNADSFRI_FOLLOWUP_SKIP_LABEL,
  KOSTNADSFRI_HANDOFF_INTRO_ID,
} from "@/lib/kostnadsfri/agent-campaign-script";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import type { UploadedFile } from "@/components/media/file-upload-zone";
import { ReadTaskAttachments } from "./ReadTaskAttachments";
import { VideoGenerationPanel } from "@/components/media/video-generation-panel";
import { resolveVideoGenerationIntent, type VideoGenerationIntent } from "@/lib/media/video-generation-intent";
import { replaceImportedSourceImage, SourcePagePanel, type SourcePagePanelHandle } from "./SourcePagePanel";
import { unselectedSourcePageUrl, type SelectedSourcePage } from "@/lib/openclaw/source-page";
import { readTaskAttachmentIds } from "@/lib/openclaw/read-task-input";
import { parseOpenClawMessage } from "@/lib/openclaw/text-field-actions";
import {
  DID_AVATAR_AVAILABLE,
  useDidAvatar,
  truncateForSpeech,
  type DidConnectionState,
} from "@/lib/openclaw/use-did-avatar";
import { useOpenClawChat } from "./useOpenClawChat";
import { AlinaStage } from "@/components/avatar/alina-stage";
import { requestedAlinaExpression } from "@/lib/avatar/alina-expression";
import { alinaSpeechVersion } from "@/lib/openclaw/alina-speech";
import { useOpenClawArmedContinuation } from "./useOpenClawArmedContinuation";
import { OpenClawMessage } from "./OpenClawMessage";
import { OpenClawPowersControl } from "./OpenClawPowersControl";
import { describeMandate, isMandateActive } from "@/lib/openclaw/debug/armed-mandate";

interface ReadTaskDraft {
  scope: string;
  generation: number;
  files: UploadedFile[];
  source?: SelectedSourcePage;
  imageId?: string;
}

export interface OpenClawChatPanelContent {
  badgeLabel: string;
  assistantLabel: string;
  idleStatus: string;
  emptyTitle: string;
  emptyBody: string;
  inputPlaceholder: string;
}

export const DEFAULT_OPENCLAW_CHAT_PANEL_CONTENT: OpenClawChatPanelContent = {
  badgeLabel: "AI-assistent",
  assistantLabel: "Sajtagenten",
  idleStatus: "Guidar, förklarar och visar möjligheter",
  emptyTitle: "Hej! Jag är Sajtagenten.",
  emptyBody: "Fråga om din sajt, funktionerna eller vad som är smartast att göra härnäst.",
  inputPlaceholder: "Fråga Sajtagenten...",
};

// Web Speech API constructor type (sv-SE recognition)
type SpeechRecognitionCtor = new () => {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: null | (() => void);
  onresult: null | ((event: unknown) => void);
  onerror: null | ((event: unknown) => void);
  onend: null | (() => void);
  start: () => void;
  stop: () => void;
  abort: () => void;
};

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const target = window as Window & {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return target.SpeechRecognition ?? target.webkitSpeechRecognition ?? null;
}

const DRAG_STORAGE_KEY = "sajtmaskin:openclaw-panel-offset";

function readStoredOffset(): { x: number; y: number } {
  if (typeof window === "undefined") return { x: 0, y: 0 };
  try {
    const raw = sessionStorage.getItem(DRAG_STORAGE_KEY);
    if (!raw) return { x: 0, y: 0 };
    const parsed = JSON.parse(raw) as { x?: number; y?: number };
    return {
      x: typeof parsed.x === "number" ? parsed.x : 0,
      y: typeof parsed.y === "number" ? parsed.y : 0,
    };
  } catch {
    return { x: 0, y: 0 };
  }
}

/**
 * Portrait stage above the transcript. D-ID's presenter is a person, not a
 * 16:9 landscape strip, and the campaign greeting tells the visitor to write
 * «i chatten under min skärmbild».
 */
function OpenClawAvatarStage({
  isTakeover,
  avatarExpanded,
  showLiveAvatar,
  connectionState,
  releaseBlocked,
  videoRef,
  onToggleExpanded,
  onReconnect,
  onTextOnly,
}: {
  isTakeover: boolean;
  avatarExpanded: boolean;
  showLiveAvatar: boolean;
  connectionState: DidConnectionState;
  releaseBlocked: boolean;
  videoRef: RefCallback<HTMLVideoElement>;
  onToggleExpanded: () => void;
  onReconnect: () => void;
  onTextOnly: () => void;
}) {
  const isError = connectionState === "error";
  const statusText = releaseBlocked
    ? "Avataranslutningen pausades"
    : isError ? "Avataren kunde inte ansluta" : "Startar avataren...";
  const helpText = releaseBlocked
    ? "Använd textchatten. Ladda om sidan senare för ett nytt försök."
    : "Textchatten fungerar under tiden.";
  // Takeover without a ready stream must stay a compact status row. The
  // portrait 4:5 box is only for live video; reserving ~46dvh while
  // connecting or in error crowds the transcript on short viewports.
  if (isTakeover && !showLiveAvatar) {
    return (
      <div
        data-testid="openclaw-avatar-stage"
        data-avatar-stage="compact"
        className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 bg-white/[0.035] px-4 py-2.5"
        aria-live="polite"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={cn(
              "h-2.5 w-2.5 shrink-0 rounded-full",
              isError ? "bg-amber-400" : "animate-pulse bg-cyan-300",
            )}
          />
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-100">
              {statusText}
            </p>
            <p className="truncate text-[10px] text-slate-400">
              {helpText}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          {isError && !releaseBlocked ? (
            <button
              type="button"
              onClick={onReconnect}
              className="rounded-full border border-white/10 px-2.5 py-1.5 text-[10px] font-medium text-slate-100 transition-colors hover:bg-white/10"
            >
              Försök igen
            </button>
          ) : null}
          <button
            type="button"
            onClick={onTextOnly}
            className="rounded-full px-2.5 py-1.5 text-[10px] text-slate-400 transition-colors hover:bg-white/5 hover:text-white"
          >
            Endast text
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="openclaw-avatar-stage"
      data-avatar-stage="portrait"
      className={cn(
        "flex shrink-0 justify-center border-b border-white/10 bg-slate-950/40",
        isTakeover ? "px-4 py-4" : "p-3",
      )}
    >
      <div
        className={cn(
          "relative overflow-hidden rounded-xl border border-white/10 bg-black/60 shadow-lg shadow-black/20",
          "aspect-4/5 w-auto",
          isTakeover
            ? "h-[min(400px,46dvh)] max-w-[min(320px,70vw)]"
            : avatarExpanded
              ? "h-[min(240px,32dvh)] max-w-[200px]"
              : "h-[min(180px,28dvh)] max-w-[148px]",
        )}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={connectionState !== "speaking"}
          data-testid="openclaw-avatar-video"
          className={cn(
            "h-full w-full object-cover object-top",
            showLiveAvatar ? "opacity-100" : "opacity-0",
          )}
        />
        {showLiveAvatar && connectionState === "speaking" ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-linear-to-r from-cyan-400 via-purple-400 to-cyan-400 opacity-80" />
        ) : null}
        {showLiveAvatar && !isTakeover ? (
          <button
            type="button"
            onClick={onToggleExpanded}
            className="absolute top-2 right-2 rounded-md bg-black/55 p-1 text-slate-200 transition-colors hover:bg-black/75 hover:text-white"
            aria-label={avatarExpanded ? "Förminska panel" : "Förstora panel"}
            title={avatarExpanded ? "Förminska panel" : "Förstora panel"}
          >
            {avatarExpanded ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
          </button>
        ) : null}
        {!showLiveAvatar ? (
          <div
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/80 px-4 text-center"
            aria-live="polite"
          >
            <span
              className={cn(
                "h-2.5 w-2.5 rounded-full",
                isError ? "bg-amber-400" : "animate-pulse bg-cyan-300",
              )}
            />
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-100">
                {statusText}
              </p>
              <p className="mt-1 text-[10px] text-slate-400">
                {helpText}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {isError && !releaseBlocked ? (
                <button
                  type="button"
                  onClick={onReconnect}
                  className="rounded-full border border-white/10 px-2.5 py-1.5 text-[10px] font-medium text-slate-100 transition-colors hover:bg-white/10"
                >
                  Försök igen
                </button>
              ) : null}
              <button
                type="button"
                onClick={onTextOnly}
                className="rounded-full px-2.5 py-1.5 text-[10px] text-slate-400 transition-colors hover:bg-white/5 hover:text-white"
              >
                Endast text
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function OpenClawChatPanel({
  onClose,
  content = DEFAULT_OPENCLAW_CHAT_PANEL_CONTENT,
  isOpen = true,
  powersAvailable = false,
  localAlina = false,
}: {
  onClose: () => void;
  content?: OpenClawChatPanelContent;
  isOpen?: boolean;
  /** True only on surfaces where extra powers can act (the builder). Landing
   * and kostnadsfri have no builder target, so a grant there could only
   * produce failure cards — the control is not rendered at all. */
  powersAvailable?: boolean;
  localAlina?: boolean;
}) {
  const { messages, isStreaming, send, stop, clearConversation } = useOpenClawChat();
  // Closes the armed-autonomy loop: an auto-send registers a watch and this
  // resumes OpenClaw once the builder turn it started is done. The panel stays
  // mounted while collapsed, so a running mandate survives a closed chat.
  useOpenClawArmedContinuation(send);
  const {
    avatarMode,
    setAvatarMode,
    setDebugEnabled,
    setEditEnabled,
    armedMandate,
    panelPresentation,
    setPanelPresentation,
    campaignScript,
    skipCampaignFollowups,
    continueCampaignFollowups,
    addMessage,
  } = useOpenClawStore();
  const isTakeover = panelPresentation === "takeover";
  const avatar = useDidAvatar({ enabled: avatarMode && isOpen && !localAlina });
  const [input, setInput] = useState("");
  const sourceScope = useOpenClawStore((state) => state.scopeKey);
  const scopeRevision = useOpenClawStore((state) => state.scopeRevision);
  const isCurrentScope = useCallback(() => {
    const current = useOpenClawStore.getState();
    return current.scopeKey === sourceScope && current.scopeRevision === scopeRevision;
  }, [sourceScope, scopeRevision]);
  const [readDraft, setReadDraft] = useState<ReadTaskDraft>(() => ({
    scope: sourceScope, generation: scopeRevision, files: [],
  }));
  if (readDraft.scope !== sourceScope || readDraft.generation !== scopeRevision) {
    setReadDraft({ scope: sourceScope, generation: scopeRevision, files: [] });
  }
  const { files: sourceFiles, source, generation } = readDraft;
  // A picker, upload or dispatch from an earlier visit may finish after a chat switch.
  const updateReadDraft = useCallback((update: (current: ReadTaskDraft) => ReadTaskDraft) => {
    if (isCurrentScope()) {
      setReadDraft((current) => current.generation === generation ? update(current) : current);
    }
  }, [generation, isCurrentScope]);
  const sourcePagePanel = useRef<SourcePagePanelHandle>(null);
  const builderContext = typeof window === "undefined" ? undefined : window.__SITEMASKIN_CONTEXT;
  const sourceChatId = builderContext?.page === "builder" && typeof builderContext.chatId === "string"
    ? builderContext.chatId : undefined;
  const sourceProjectId = !sourceChatId && builderContext?.page === "builder" && typeof builderContext.projectId === "string"
    ? builderContext.projectId : undefined;
  const [videoDraft, setVideoDraft] = useState<{ scope: string; id: string; intent: VideoGenerationIntent }>();
  const videoScope = JSON.stringify([scopeRevision, sourceScope, sourceProjectId, sourceChatId]);
  const activeVideoDraft = videoDraft?.scope === videoScope ? videoDraft : undefined;
  if (videoDraft && !activeVideoDraft) setVideoDraft(undefined);
  const [avatarExpanded, setAvatarExpanded] = useState(false);
  const [listening, setListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [speechSupported, setSpeechSupported] = useState(false);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const panelRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollContentRef = useRef<HTMLDivElement>(null);
  // True while the user is at (or near) the bottom of the chat. Streaming
  // growth only auto-scrolls while pinned, so scrolling up to read is never
  // yanked back down mid-stream.
  const pinnedToBottomRef = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const prevStreamingRef = useRef(isStreaming);
  const recognitionRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; offsetX: number; offsetY: number } | null>(
    null,
  );
  const liveDragOffsetRef = useRef(dragOffset);

  useEffect(() => {
    const storedOffset = readStoredOffset();
    liveDragOffsetRef.current = storedOffset;
    /* eslint-disable react-hooks/set-state-in-effect -- client-only hydrate from sessionStorage/SpeechRecognition; SSR stays at 0,0/false */
    setDragOffset(storedOffset);
    setSpeechSupported(getSpeechRecognitionCtor() !== null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  // React äger inte `transform` under själva dragningen. Då kan en orelaterad
  // re-render (streaming/avatarstatus) inte skriva tillbaka den senast
  // committade state-positionen ovanpå den live-position som ligger i refen.
  // Takeover nollställer bara DOM-transformen — sessionStorage-offseten lämnas
  // orörd så bubblan kan återgå till samma plats.
  useEffect(() => {
    if (!panelRef.current) return;
    if (isTakeover) {
      panelRef.current.style.transform = "translate3d(0px, 0px, 0)";
      return;
    }
    panelRef.current.style.transform =
      `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)`;
  }, [dragOffset, isTakeover]);

  useEffect(() => {
    if (!isOpen || !isTakeover) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.defaultPrevented) return;
        const target = event.target;
        if (target instanceof Element) {
          const ownerDialog = target.closest('[role="dialog"]');
          if (ownerDialog && ownerDialog !== panelRef.current) return;
        }
        event.preventDefault();
        setPanelPresentation("bubble");
        return;
      }

      if (event.key !== "Tab" || event.defaultPrevented) return;
      const panel = panelRef.current;
      if (!panel) return;
      const target = event.target;
      if (target instanceof Element) {
        const ownerDialog = target.closest('[role="dialog"]');
        if (ownerDialog && ownerDialog !== panel) return;
      }
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !panel.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !panel.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, isTakeover, setPanelPresentation]);

  // Learn the server OC_DEBUG state once so the armed-autonomy auto-send path is
  // gated client-side too (defense in depth). Best-effort: failure leaves debug
  // off, which means OpenClaw stays passive (fill-but-never-send).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/openclaw/health");
        const data = (await res.json().catch(() => null)) as {
          debugEnabled?: boolean;
          editEnabled?: boolean;
        } | null;
        if (!cancelled) {
          setDebugEnabled(data?.debugEnabled === true);
          setEditEnabled(data?.editEnabled === true);
        }
      } catch {
        if (!cancelled) {
          setDebugEnabled(false);
          setEditEnabled(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [setDebugEnabled, setEditEnabled]);

  // A brand-new message (sent or received) always re-pins and jumps to the
  // bottom; content GROWTH during streaming is handled by the ResizeObserver
  // below and respects the pinned state.
  useEffect(() => {
    pinnedToBottomRef.current = true;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  useEffect(() => {
    const content = scrollContentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!pinnedToBottomRef.current) return;
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  const handleChatScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  }, []);

  // Focus only when the panel is actually opened — the panel is mounted even in
  // collapsed state, and stealing focus on page load pulls keyboard users into
  // the chat before they've interacted with the page.
  useEffect(() => {
    if (isOpen) inputRef.current?.focus();
  }, [isOpen]);

  useEffect(() => {
    const wasStreaming = prevStreamingRef.current;
    prevStreamingRef.current = isStreaming;
    if (!wasStreaming || isStreaming) return;
    if (!avatarMode || localAlina) return;
    if (avatar.connectionState !== "connected") return;

    const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
    if (!lastAssistant?.content) return;
    const speechText = truncateForSpeech(lastAssistant.content);
    if (speechText) void avatar.speak(speechText);
  }, [isStreaming, avatarMode, avatar, messages, localAlina]);

  // Seeded campaign intro never goes through the streaming path, so the
  // greeting would otherwise stay silent even after the avatar connects.
  const greetedIntroRef = useRef(false);
  useEffect(() => {
    if (!avatarMode) greetedIntroRef.current = false;
  }, [avatarMode]);
  useEffect(() => {
    if (!isOpen || !avatarMode || localAlina) return;
    if (!avatar.avatarReady) return;
    if (avatar.connectionState !== "connected") return;
    if (greetedIntroRef.current) return;
    const intro = messages.find((message) => message.id === KOSTNADSFRI_HANDOFF_INTRO_ID);
    if (!intro?.content) return;
    const speechText = truncateForSpeech(intro.content);
    if (!speechText) return;
    greetedIntroRef.current = true;
    void avatar.speak(speechText);
  }, [isOpen, avatarMode, avatar, avatar.avatarReady, avatar.connectionState, messages, localAlina]);

  useEffect(() => () => {
    const recording = recognitionRef.current;
    recognitionRef.current = null;
    if (recording) {
      recording.abort();
      setListening(false);
      setInterimTranscript("");
    }
  }, [scopeRevision, sourceScope]);

  const sendQuestion = useCallback((text: string) => {
    if (!isCurrentScope()) return false;
    const video = resolveVideoGenerationIntent(text, sourceFiles);
    if (video && !isStreaming) {
      if (activeVideoDraft) return false;
      setVideoDraft({ scope: videoScope, id: crypto.randomUUID(), intent: video });
      return true;
    }
    const directSource = unselectedSourcePageUrl(text, source);
    if (directSource && !isStreaming) {
      sourcePagePanel.current?.read(directSource);
      return false;
    }
    const attachmentIds = readTaskAttachmentIds(sourceFiles);
    if (sourceFiles.some((file) => file.status !== "success") || attachmentIds.length > 3 ||
        attachmentIds.length !== sourceFiles.filter((file) => file.status === "success").length) return false;
    const question = text.trim() || (source ? "Vad visar den valda källan?"
      : attachmentIds.length ? "Vad visar mina bilagor?" : "");
    if (!question || isStreaming) return false;
    void send(question, attachmentIds.length || source ? {
      restrictBuild: true,
      readTask: { attachmentIds, source },
      onDispatchAccepted: () => {
        setReadDraft((current) => current === readDraft
          ? { scope: current.scope, generation: current.generation, files: [] }
          : current);
      },
    } : undefined);
    return true;
  }, [activeVideoDraft, isCurrentScope, isStreaming, readDraft, send, source, sourceFiles, videoScope]);
  const handleSend = useCallback(() => {
    if (sendQuestion(input)) setInput("");
  }, [input, sendQuestion]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const startListening = useCallback(() => {
    const SpeechRecognition = getSpeechRecognitionCtor();
    if (!SpeechRecognition || isStreaming) return;

    const previous = recognitionRef.current;
    recognitionRef.current = null;
    previous?.abort();
    const recognition = new SpeechRecognition();
    const isCurrentRecording = () => recognitionRef.current === recognition && isCurrentScope();
    recognition.lang = "sv-SE";
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    // Track the best transcript seen so a pause or manual stop still submits it.
    // Chrome frequently fires onend WITHOUT a trailing isFinal result when the
    // user stops talking, which previously dropped the whole utterance.
    let capturedTranscript = "";
    let submitted = false;
    const submitTranscript = (text: string) => {
      const trimmed = text.trim();
      if (submitted || !trimmed) return;
      submitted = true;
      sendQuestion(trimmed);
    };

    recognition.onstart = () => {
      if (isCurrentRecording()) setListening(true);
    };
    recognition.onresult = (event: unknown) => {
      if (!isCurrentRecording()) return;
      const ev = event as {
        results: Array<Array<{ transcript: string; isFinal?: boolean }>>;
      };
      let finalText = "";
      let interimText = "";
      for (let i = 0; i < ev.results.length; i++) {
        const alt = ev.results[i]?.[0];
        const chunk = alt?.transcript ?? "";
        if (alt?.isFinal) finalText += chunk;
        else interimText += chunk;
      }
      capturedTranscript = `${finalText} ${interimText}`.trim();
      setInterimTranscript(capturedTranscript);
      if (finalText.trim()) {
        submitTranscript(finalText);
        setInterimTranscript("");
      }
    };
    recognition.onerror = () => {
      if (isCurrentRecording()) setListening(false);
    };
    recognition.onend = () => {
      if (!isCurrentRecording()) return;
      setListening(false);
      // Fallback: no isFinal result flushed — submit whatever we captured.
      submitTranscript(capturedTranscript);
      setInterimTranscript("");
      recognitionRef.current = null;
    };

    recognitionRef.current = recognition;
    recognition.start();
  }, [isCurrentScope, isStreaming, sendQuestion]);

  const stopListening = useCallback(() => {
    // Graceful stop() (not abort) so the recognizer can flush its result;
    // onend then submits the captured transcript. Keep the interim text
    // visible until onend clears it so the user sees what will be sent.
    const recognition = recognitionRef.current;
    if (recognition?.stop) recognition.stop();
    else recognition?.abort?.();
    setListening(false);
  }, []);

  const handleHeaderPointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (panelPresentation === "takeover") return;
      // Ignore drags initiated on the action buttons (header right cluster)
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-no-drag]")) return;
      // Only primary button / touch
      if (e.button !== 0 && e.pointerType === "mouse") return;

      e.preventDefault();
      const currentOffset = liveDragOffsetRef.current;
      dragStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        offsetX: currentOffset.x,
        offsetY: currentOffset.y,
      };
      setIsDragging(true);
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    },
    [panelPresentation],
  );

  const handleHeaderPointerMove = useCallback((e: PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    if (!start) return;
    const next = {
      x: start.offsetX + (e.clientX - start.x),
      y: start.offsetY + (e.clientY - start.y),
    };
    liveDragOffsetRef.current = next;
    if (panelRef.current) {
      panelRef.current.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`;
    }
  }, []);

  const handleHeaderPointerUp = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    dragStartRef.current = null;
    setIsDragging(false);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    try {
      const current = liveDragOffsetRef.current;
      setDragOffset(current);
      sessionStorage.setItem(DRAG_STORAGE_KEY, JSON.stringify(current));
    } catch {
      /* ignore */
    }
  }, []);

  const resetPanelPosition = useCallback(() => {
    liveDragOffsetRef.current = { x: 0, y: 0 };
    setDragOffset({ x: 0, y: 0 });
    try {
      sessionStorage.removeItem(DRAG_STORAGE_KEY);
    } catch {
      /* ignore */
    }
  }, []);

  const avatarAvailable = localAlina || DID_AVATAR_AVAILABLE;
  const showAvatar = avatarMode && avatarAvailable;
  const latest = messages[messages.length - 1];
  const alinaUser = localAlina && showAvatar ? messages.findLast((message) => message.role === "user") : undefined;
  const spokenReply =
    localAlina && !isStreaming && latest?.role === "assistant" && latest.delivery === "complete"
      ? parseOpenClawMessage(latest.content).visibleContent.trim()
      : "";
  const alinaReply = spokenReply ? { id: latest.id, ...alinaSpeechVersion(spokenReply, latest.alinaSpoken) } : null;
  const showLiveAvatar = showAvatar && avatar.avatarReady;
  const panelWidthClass = avatarExpanded
    ? "w-[min(520px,calc(100vw-1rem))]"
    : "w-[min(380px,calc(100vw-1rem))]";
  const exitTakeover = useCallback(() => {
    setPanelPresentation("bubble");
  }, [setPanelPresentation]);
  const enterTakeover = useCallback(() => {
    setPanelPresentation("takeover");
  }, [setPanelPresentation]);
  const handleSkipFollowups = useCallback(() => {
    skipCampaignFollowups();
    if (useOpenClawStore.getState().messages.some((message) => message.id === KOSTNADSFRI_FOLLOWUP_SKIP_ID)) {
      return;
    }
    addMessage({
      id: KOSTNADSFRI_FOLLOWUP_SKIP_ID,
      role: "assistant",
      content: KOSTNADSFRI_FOLLOWUP_SKIP_ACK,
      timestamp: Date.now(),
    });
  }, [addMessage, skipCampaignFollowups]);
  const handleContinueFollowups = useCallback(() => {
    continueCampaignFollowups();
  }, [continueCampaignFollowups]);

  return (
    <div
      ref={panelRef}
      role={isOpen ? "dialog" : undefined}
      aria-modal={isTakeover ? true : undefined}
      aria-label={isOpen ? `${content.assistantLabel} chatt` : undefined}
      aria-hidden={!isOpen}
      inert={!isOpen}
      style={{
        transition: isDragging ? "none" : "transform 200ms ease-out",
      }}
      className={cn(
        "flex flex-col overflow-hidden rounded-[1.75rem] border border-cyan-400/20 bg-slate-950/[0.98] text-slate-50 shadow-2xl shadow-cyan-950/35",
        isTakeover
          ? "h-full w-full max-w-none"
          : cn(
              "h-[min(580px,calc(100dvh-4.5rem))] max-w-[calc(100vw-1rem)]",
              "transition-[width] duration-300 ease-out",
              panelWidthClass,
            ),
      )}
    >
      {/* Header — draggable in bubble only. Takeover pins the panel in place. */}
      <div
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={isTakeover ? undefined : handleHeaderPointerMove}
        onPointerUp={isTakeover ? undefined : handleHeaderPointerUp}
        onPointerCancel={isTakeover ? undefined : handleHeaderPointerUp}
        onDoubleClick={isTakeover ? undefined : resetPanelPosition}
        title={
          isTakeover
            ? undefined
            : "Dra för att flytta — dubbelklicka för att återställa position"
        }
        className={cn(
          "flex items-center justify-between gap-2 border-b border-white/10 bg-[radial-gradient(circle_at_top_left,rgba(34,211,238,0.2),transparent_40%),radial-gradient(circle_at_bottom_right,rgba(168,85,247,0.16),transparent_35%)] px-4 py-2.5 select-none",
          isTakeover ? null : "touch-none",
          isTakeover ? "cursor-default" : isDragging ? "cursor-grabbing" : "cursor-grab",
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-cyan-400/20 bg-white/5 text-cyan-200">
            <Bot className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm leading-tight font-semibold text-white">
              {content.assistantLabel}
            </p>
            <p
              className={cn(
                "truncate text-[10px]",
                isMandateActive(armedMandate) ? "text-fuchsia-300" : "text-slate-300",
              )}
            >
              {isMandateActive(armedMandate)
                ? describeMandate(armedMandate)
                : listening
                  ? "Lyssnar..."
                  : avatar.connectionState === "speaking"
                    ? "Pratar..."
                    : avatar.connectionState === "connecting"
                      ? "Ansluter avatar..."
                      : avatar.connectionState === "error"
                        ? "Avatar offline · textchatten fungerar"
                        : isStreaming
                          ? "Skriver..."
                          : content.idleStatus}
            </p>
          </div>
        </div>
        <div data-no-drag className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={isTakeover ? exitTakeover : enterTakeover}
            className="rounded-md p-1.5 text-slate-300 transition-colors hover:text-white"
            aria-pressed={isTakeover}
            aria-label={isTakeover ? "Tillbaka till bubbla" : "Visa över ytan"}
            title={isTakeover ? "Tillbaka till bubbla" : "Visa över ytan"}
          >
            {isTakeover ? <Minimize2 className="h-3.5 w-3.5" /> : <Expand className="h-3.5 w-3.5" />}
          </button>
          {showAvatar && !isTakeover ? (
            <button
              type="button"
              onClick={() => setAvatarExpanded((v) => !v)}
              className="rounded-md p-1.5 text-slate-300 transition-colors hover:text-white"
              aria-label={avatarExpanded ? "Förminska avatar" : "Förstora avatar"}
              title={avatarExpanded ? "Förminska avatar" : "Förstora avatar"}
            >
              {avatarExpanded ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>
          ) : null}
          {avatarAvailable ? (
            <button
              type="button"
              onClick={() => setAvatarMode(!avatarMode)}
              className={cn(
                "rounded-md p-1.5 transition-colors",
                avatarMode
                  ? "text-cyan-200 hover:text-cyan-100"
                  : "text-slate-300 hover:text-white",
              )}
              aria-label={avatarMode ? "Stäng av avatar" : "Aktivera avatar"}
            >
              {avatarMode ? (
                <VideoOff className="h-3.5 w-3.5" />
              ) : (
                <Video className="h-3.5 w-3.5" />
              )}
            </button>
          ) : null}
          {messages.length > 0 ? (
            <button
              type="button"
              onClick={clearConversation}
              className="rounded-md p-1.5 text-slate-300 transition-colors hover:text-white"
              aria-label="Rensa chatt"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-300 transition-colors hover:text-white"
            aria-label="Stäng"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {localAlina && showAvatar ? (
          isOpen ? (
            <AlinaStage
              reply={alinaReply}
              draft={input}
              interrupted={latest?.role === "assistant" && latest.delivery === "interrupted"}
              waitingForModel={isStreaming && latest?.alinaWait}
              userTurn={alinaUser?.id}
              expression={requestedAlinaExpression(alinaUser?.content)}
            />
          ) : null
        ) : showAvatar ? (
          <OpenClawAvatarStage
            isTakeover={isTakeover}
            avatarExpanded={avatarExpanded}
            showLiveAvatar={showLiveAvatar}
            connectionState={avatar.connectionState}
            releaseBlocked={avatar.releaseBlocked}
            videoRef={avatar.videoRef}
            onToggleExpanded={() => setAvatarExpanded((value) => !value)}
            onReconnect={() => void avatar.reconnect()}
            onTextOnly={() => setAvatarMode(false)}
          />
        ) : isTakeover ? (
          <div
            className="flex shrink-0 items-center gap-2.5 border-b border-white/10 bg-white/[0.035] px-4 py-3"
            aria-live="polite"
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-cyan-400/20 bg-cyan-400/10 text-cyan-200">
              <Bot className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-100">Textläge</p>
              <p className="truncate text-[10px] text-slate-400">
                Avataren är av. Chatten fungerar som vanligt.
              </p>
            </div>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col">
          <div
            ref={scrollRef}
            onScroll={handleChatScroll}
            className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
          >
            <div ref={scrollContentRef} className="flex min-h-full flex-col space-y-3">
              {messages.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 px-2 text-center text-sm text-slate-300">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-cyan-400/20 bg-cyan-400/10 shadow-[0_0_28px_rgba(34,211,238,0.08)]">
                    <Bot className="h-5 w-5 text-cyan-200" />
                  </div>
                  <div>
                    <p className="font-medium text-white">{content.emptyTitle}</p>
                    <p
                      className={cn(
                        "mx-auto mt-1.5 text-xs leading-5 text-slate-300/80",
                        isTakeover ? "max-w-md" : "max-w-[270px]",
                      )}
                    >
                      {content.emptyBody}
                    </p>
                  </div>
                  {avatarAvailable && !avatarMode ? (
                    <button
                      type="button"
                      onClick={() => setAvatarMode(true)}
                      className="mt-1 inline-flex items-center gap-2 rounded-full border border-cyan-400/20 bg-cyan-400/10 px-3 py-1.5 text-[11px] font-medium text-cyan-100 transition-colors hover:bg-cyan-400/15"
                    >
                      <Video className="h-3.5 w-3.5" />
                      Starta med avatar
                    </button>
                  ) : null}
                </div>
              ) : null}
              {messages.map((msg, index) => (
                <OpenClawMessage
                  key={msg.id}
                  msg={msg}
                  streaming={
                    isStreaming && index === messages.length - 1 && msg.role === "assistant"
                  }
                />
              ))}
              {listening && interimTranscript ? (
                <div className="flex w-full justify-end">
                  <div className="max-w-[85%] min-w-0 rounded-2xl rounded-br-md border border-cyan-400/40 bg-cyan-400/15 px-3.5 py-2.5 text-sm leading-relaxed text-cyan-100/90 italic">
                    {interimTranscript}
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          <div className="shrink-0 border-t border-white/10 bg-slate-950/60 px-3 pt-3 pb-2.5">
            {campaignScript ? (
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-300" data-testid="kampanj-radgivning-kvar">
                  {formatAdviceRemaining(campaignScript.remaining)}
                  {!campaignScript.followupsCompleted ? (
                    <span className="ml-1.5 text-slate-400">
                      · {KOSTNADSFRI_FOLLOWUP_SKIP_HINT}
                    </span>
                  ) : null}
                </p>
                {!campaignScript.followupsCompleted ? (
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleContinueFollowups}
                      className="rounded-full border border-cyan-400/30 bg-cyan-400/10 px-2.5 py-1 text-[11px] font-medium text-cyan-100 transition-colors hover:bg-cyan-400/15"
                    >
                      {KOSTNADSFRI_FOLLOWUP_CONTINUE_LABEL}
                    </button>
                    <button
                      type="button"
                      onClick={handleSkipFollowups}
                      className="rounded-full border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-100 transition-colors hover:bg-white/10"
                    >
                      {KOSTNADSFRI_FOLLOWUP_SKIP_LABEL}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {activeVideoDraft && (
              <VideoGenerationPanel key={activeVideoDraft.id} projectId={sourceProjectId} chatId={sourceChatId}
                requestId={activeVideoDraft.id} intent={activeVideoDraft.intent}
                onClose={() => setVideoDraft(undefined)} allowBuilderHandoff />
            )}
            <ReadTaskAttachments key={`attachments:${scopeRevision}:${sourceScope}`} chatId={sourceChatId} projectId={sourceProjectId}
              files={sourceFiles} disabled={isStreaming}
              onFilesChange={(files) => updateReadDraft((current) => ({ ...current, files }))} />
            <SourcePagePanel ref={sourcePagePanel} key={`page:${scopeRevision}:${sourceScope}`} disabled={isStreaming}
              chatId={sourceChatId} importImage={Boolean(sourceChatId)}
              onUse={(source, image) => {
                updateReadDraft((current) => ({
                  ...current,
                  files: replaceImportedSourceImage(current.files, current.imageId, image),
                  source, imageId: image?.id,
                }));
              }} />
            {source && (
              <div className="flex items-start gap-2 text-xs">
                <span className="min-w-0 flex-1 break-all">Vald källa {source.url}</span>
                <button type="button" className="underline" onClick={() => {
                  updateReadDraft((current) => ({
                    ...current,
                    files: replaceImportedSourceImage(current.files, current.imageId),
                    source: undefined, imageId: undefined,
                  }));
                }}>Ta bort källan</button>
              </div>
            )}
            <div className="min-w-0 rounded-2xl border border-white/15 bg-white/[0.045] p-2 shadow-sm transition-[border-color,box-shadow] focus-within:border-cyan-400/45 focus-within:ring-2 focus-within:ring-cyan-400/10">
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={listening ? "Lyssnar — prata på svenska..." : content.inputPlaceholder}
                aria-label={content.inputPlaceholder}
                rows={2}
                disabled={listening}
                className="block max-h-32 min-h-12 w-full min-w-0 resize-none bg-transparent px-1 py-1 text-sm leading-6 text-white outline-none placeholder:text-slate-400 disabled:opacity-60"
              />
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">{powersAvailable ? <OpenClawPowersControl /> : null}</div>
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  {speechSupported ? (
                    <button
                      type="button"
                      onClick={listening ? stopListening : startListening}
                      disabled={isStreaming}
                      className={cn(
                        "flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:ring-2 focus-visible:ring-cyan-400/50 focus-visible:outline-none",
                        listening
                          ? "bg-red-500/20 text-red-300 hover:bg-red-500/30"
                          : "text-slate-300 hover:bg-white/5 hover:text-white",
                        "disabled:opacity-30",
                      )}
                      aria-label={listening ? "Stoppa inspelning" : "Tala in meddelande"}
                      title={listening ? "Stoppa inspelning" : "Tala in (sv-SE)"}
                    >
                      {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                    </button>
                  ) : null}
                  {isStreaming ? (
                    <button
                      type="button"
                      onClick={stop}
                      className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-400/50 focus-visible:outline-none"
                      aria-label="Stoppa"
                    >
                      <Square className="h-4 w-4" />
                      <span>Stoppa</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSend}
                      disabled={(!input.trim() && !source && !readTaskAttachmentIds(sourceFiles).length) || listening ||
                        sourceFiles.some((file) => file.status !== "success")}
                      className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-cyan-300 px-2.5 text-xs font-semibold text-slate-950 shadow-sm transition-colors hover:bg-cyan-200 focus-visible:ring-2 focus-visible:ring-cyan-400/50 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-30"
                      aria-label="Skicka"
                    >
                      <Send className="h-4 w-4" />
                      <span>Skicka</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
            <p className="mt-1.5 px-1 text-[10px] leading-4 text-slate-400">
              Enter skickar · Skift + Enter för ny rad
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
