"use client";

import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@/components/ai-elements/prompt-input";
import {
  FileUploadZone,
  filesToAttachments,
  filesToPromptText,
  MAX_UPLOAD_FILES,
  type FileUploadZoneHandle,
  type UploadedFile,
  type V0UserFileAttachment,
} from "@/components/media/file-upload-zone";
import { MediaDrawer } from "@/components/media/media-drawer";
import { VideoGenerationPanel } from "@/components/media/video-generation-panel";
import { resolveVideoGenerationIntent, type VideoGenerationIntent } from "@/lib/media/video-generation-intent";
import { BUILDER_VIDEO_DRAFT_EVENT, resumeVideoInsertion, type BuilderVideoDraft } from "@/lib/media/video-builder-action";
import { TextUploader } from "@/components/media/text-uploader";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  AlertCircle,
  ArrowUp,
  Bot,
  Clapperboard,
  Figma,
  FileText,
  Globe,
  Hammer,
  ImageIcon,
  Images,
  Layers,
  LayoutTemplate,
  Loader2,
  MousePointerClick,
  Paperclip,
  Plus,
  SearchX,
  SlidersHorizontal,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  classifyComposerIntent,
  isActionableSiteProposal,
  isBareProposalConfirmation,
  isImplicitProposalAcceptance,
  composerAllowsAgentBuild,
  describeComposerDecision,
  hasScopedComposerChangeRestriction,
  isAgentProposalReference,
  isReadOnlyComposerRequest,
  resolveComposerDecision,
  type ComposerAttachmentKind,
  type ComposerDecision,
  type ComposerMode,
  type ComposerRouteDescription,
  type ComposerRouteTone,
} from "@/lib/builder/composer-route";
import { cn } from "@/lib/utils";
import { resolveAgentProposalReference } from "@/lib/builder/composer-route-reference";
import { readActiveBuilderTarget } from "@/lib/openclaw/builder-target";
import { SourcePagePanel, type SourcePagePanelHandle } from "@/components/openclaw/SourcePagePanel";
import { carriedSourceImageAttachments, carriedSourceImageOf, carriedSourceImagesForAgentOrder, chosenCarriedSourceImageUrls, formatSelectedSourcePage, orderKeepsChosenPicture, sourceImageTextFilter, sourcePageHost, unselectedSourcePageUrl, type CarriedSourceImage, type SelectedSourcePage } from "@/lib/openclaw/source-page";
import { readTaskAttachmentIds } from "@/lib/openclaw/read-task-input";
import { appendProjectMediaLibraryScope } from "@/lib/media/project-media-library";
import { useOpenClawPowers } from "@/components/openclaw/useOpenClawPowers";
import { useSajtagent } from "./sajtagent/SajtagentProvider";
import { isBuilderWelcomeScope } from "@/lib/builder/studio-ui";
import { studioFirstBuildBrief } from "@/lib/openclaw/agent-history";
import { MAX_CHAT_MESSAGE_CHARS } from "@/lib/builder/prompt-limits";
import { appendAttachmentPrompt } from "@/lib/hooks/chat/helpers-attachments";
import { SajtagentAvatar } from "./sajtagent/SajtagentAvatar";
import { ComposerModeSwitch } from "./sajtagent/ComposerModeSwitch";
import type { AuditComposerToken } from "@/lib/builder/audit-handoff";
import { VoiceRecorder } from "@/components/forms/voice-recorder";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { type PromptSourceMeta } from "@/lib/builder/prompt-builder";
import type { SendMessageOutcome } from "@/lib/hooks/chat/types";
import { buildInspectPointsPrompt } from "@/lib/builder/focus-point-prompt";
// The engine reads these purposes as reference pictures, never as assets to embed.
import { FIGMA_REFERENCE_PURPOSE, INSPECT_POINT_PURPOSE_PREFIX } from "@/lib/gen/request-metadata";
import {
  FIGMA_PREVIEW_NOT_CONFIGURED,
  type FigmaPreviewResponse,
} from "@/lib/api/figma-preview-contract";
import {
  OPENCLAW_BUILDER_CHAT_TARGET,
  isOpenClawPreparedSend,
  resolveOpenClawPreparedPromptSource,
  type OpenClawPreparedPromptSource,
} from "@/lib/openclaw/prepared-prompt";
import { readOpenClawPowers, revokeOpenClawBuildConsent, useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { clearMissionAwaitingResult } from "@/lib/openclaw/agent-action-consent";
import { parseStopDirective } from "@/lib/openclaw/debug/armed-mandate";
import {
  INSPECT_CAPTURE_EVENT,
  type InspectCapturedElement,
  type InspectCaptureEventDetail,
} from "@/lib/builder/inspect-events";
import {
  builderDraftMatchesContext,
  clearPendingBuilderDraft,
  consumeMatchingPendingBuilderDraft,
  currentBuilderReturnTo,
  pendingInitDraftChoices,
  readPendingBuilderDraft,
  savePendingBuilderDraft,
  serializeAttachmentUrls,
} from "@/lib/builder/pending-builder-draft";
import { resetInitBuildChoices, restoreSubmittedInitBuildChoices } from "@/lib/builder/init-build-choices";
import { INIT_BRIEF_STATUS_EVENT, type InitBriefStatusDetail } from "@/lib/hooks/useInitBrief";
import { publishWelcomeComposer, type WelcomeStartOptions } from "@/lib/builder/welcome-composer-bridge";
import { resumePreparationSession, usePreparationAlinaShown } from "@/lib/builder/preparation/preparation-session";
import { filterBuildOrderSourceImages } from "@/lib/openclaw/agent-build-order";
import {
  FILL_CHAT_INPUT_EVENT,
  type FillChatInputDetail,
} from "@/lib/builder/fill-chat-input";
import { toast } from "sonner";
import type { ModelTier } from "@/lib/validations/chat-schemas";
import { MODEL_LABELS, canonicalizeModelId } from "@/lib/models/catalog";
import { ModelTierSlider } from "./ModelTierSlider";

const NO_CARRIED_SOURCE_IMAGES: CarriedSourceImage[] = [];

type MessageOptions = {
  attachments?: V0UserFileAttachment[];
  attachmentPrompt?: string;
  planMode?: boolean;
  promptSourceMeta?: PromptSourceMeta;
  /** OpenClaw prepared-prompt fast lane — see `prepared-prompt.ts`. */
  promptSource?: OpenClawPreparedPromptSource;
  /** Servern har tagit emot turen (`MessageOptions` i `hooks/chat/types.ts`). */
  onTurnAccepted?: () => void;
  /** L5b PR M: the first build starts from this confirmed revision of the build basis. */
  preparation?: { revision: number };
};

type InspectPointToken = {
  id: string;
  demoUrl: string;
  capturedUrl?: string;
  xPercent: number;
  yPercent: number;
  viewportWidth: number;
  viewportHeight: number;
  previewDataUrl?: string;
  uploading: boolean;
  uploadError?: string;
  fileId?: string;
  filename?: string;
  pointSummary?: string;
  element?: InspectCapturedElement;
  clip?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  source?: "worker" | "local";
};

type MediaUploadResponse = {
  success?: boolean;
  media?: {
    id?: string | number;
    url?: string;
    filename?: string;
    mimeType?: string;
    storageType?: string;
  };
  error?: string;
};

function dataUrlToFile(dataUrl: string, filename: string): File | null {
  const parts = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!parts) return null;
  const mimeType = parts[1];
  const base64 = parts[2];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new File([bytes], filename, { type: mimeType });
}

function getExtensionFromDataUrl(dataUrl?: string): string {
  if (!dataUrl) return "png";
  const mime = dataUrl.match(/^data:([^;]+);base64,/)?.[1] || "";
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  if (mime === "image/gif") return "gif";
  return "png";
}

interface ChatInterfaceProps {
  composerMode?: ComposerMode;
  /**
   * Byter läge (Auto · Fråga · Bygg) från lägesväljaren intill Skicka. Utan
   * den visas ingen väljare: läget ägs då av den som renderar komposern.
   */
  onComposerModeChange?: (mode: ComposerMode) => void;
  welcomeConversation?: boolean;
  queueUserBuild?: (chatId: string, text: string, options: MessageOptions) => boolean;
  onStopQueuedBuilds?: () => void;
  chatId: string | null;
  projectId?: string | null;
  initialPrompt?: string | null;
  auditHandoff?: AuditComposerToken | null;
  onCreateChat?: (message: string, options?: MessageOptions) => Promise<boolean | void>;
  onSendMessage?: (
    message: string,
    options?: MessageOptions,
  ) => Promise<SendMessageOutcome>;
  isFigmaInputOpen?: boolean;
  onFigmaInputOpenChange?: (open: boolean) => void;
  isBusy?: boolean;
  isPreparingPrompt?: boolean;
  mediaEnabled?: boolean;
  continuePlanMode?: boolean;
  builderAwaitingReply?: boolean;
  /**
   * P19 Steg 3 — basversions-indikator. When the active (selected) version
   * differs from the preferred usable version (`selectPreferredEngineVersion`),
   * the composer shows a badge explaining which base the next follow-up will
   * be sent against. `null` means the user is on the preferred version and no
   * badge is rendered. Never hide this when active is newer-but-rejected —
   * that warning is intentional (false-green if silenced).
   */
  followUpBaseInfo?: {
    baseLabel: string;
    preferredLabel: string;
    /** Active is older than preferred, vs newer/rejected (failed/superseded). */
    kind: "stale-selection" | "rejected-active";
  } | null;
  /**
   * Previewlägena som styrs härifrån: `Lägg till block` och
   * `Inspektera preview`. Lägena ägs av builderskalet (ömsesidigt uteslutande),
   * chatpanelen renderar bara knapparna. `null` = ingen preview att styra.
   */
  previewModes?: {
    composerOpen: boolean;
    onToggleComposer: () => void;
    composerDisabled?: boolean;
    inspectAvailable: boolean;
    inspectOpen: boolean;
    onToggleInspect: () => void;
    inspectDisabled?: boolean;
  } | null;
  selectedModelTier?: ModelTier;
  onSelectedModelTierChange?: (tier: ModelTier) => void;
  /**
   * SM-144: the new build's level when the customer chose it (`null` for the
   * default). The draft saved when the page is left keeps only this.
   */
  customerModelTier?: ModelTier | null;
  /**
   * SM-182: the server has answered and the chat has no saved version yet
   * (plan mode). The next build is then the first, and an unsent order and its
   * Byggval are kept on leaving like before the chat existed.
   */
  chatHasNoVersion?: boolean;
  /** SM-182: the chat has a version, so Byggval restored from its draft are dropped. */
  chatHasVersion?: boolean;
  /**
   * Alina har en egen yta (byggkubens Alina-sida). Komposern visar då ingen
   * egen Alina-knapp: två scener som var för sig läser upp samma svar vore två
   * betalda tal-jobb och två röster för samma samtal.
   */
  avatarElsewhere?: boolean;
  /**
   * Modellnivån har ett eget reglage (byggkubens Verktyg-sida). Komposerns
   * verktygsrad visar det då inte: samma val på två ställen bredvid varandra
   * är ett reglage för mycket.
   */
  modelTierElsewhere?: boolean;
  /**
   * Ett utskick från komposern har gått iväg: byggmotorn har fått turen, eller
   * Sajtagenten har tagit emot frågan. Byggkuben vrider då fram Svar.
   * Sajtagentens egna utskick till byggmotorn (bryggan) går inte hit.
   */
  onTurnSent?: () => void;
  /**
   * Ett utskick som `onTurnSent` redan meddelat avvisades innan servern skrev
   * ner det (`turnRecorded: false`), eller misslyckades: utkastet ligger kvar
   * i komposern. Byggkuben vrider då tillbaka till Chatt.
   */
  onTurnKept?: () => void;
}

const IMAGE_EXTENSION_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
};

function normalizeDesignUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.includes(".")) return `https://${trimmed}`;
  return trimmed;
}

function getImageAttachmentFromUrl(url: string): V0UserFileAttachment | null {
  if (!url) return null;
  const match = url.toLowerCase().match(/\.(png|jpe?g|webp|gif|svg)(?:\?|#|$)/);
  if (!match) return null;
  const ext = match[1];
  const mimeType = IMAGE_EXTENSION_MIME[ext];
  const normalizedExt = ext === "jpg" ? "jpeg" : ext;

  return {
    type: "user_file",
    url,
    filename: `reference.${normalizedExt}`,
    mimeType,
  };
}

function isFigmaUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return hostname === "figma.com" || hostname.endsWith(".figma.com");
  } catch {
    return false;
  }
}

/** Sekundära verktyg i raden som «Verktyg» fäller ut. 44 px höga på mobil. */
const COMPOSER_TOOL_BUTTON =
  "border-border/70 bg-background/80 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40 max-sm:h-11 max-sm:px-3";
/** Runda ikonknappar i komposerns huvudrad. 44 px på mobil. */
const COMPOSER_ICON_BUTTON =
  "border-border/70 bg-background/70 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex size-8 shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40 max-sm:size-11";
/** Rader i «Lägg till»-menyn: ikon, namn och en kort förklaring. */
const ATTACH_MENU_ITEM = "items-start gap-2.5 py-2 max-sm:min-h-11 [&_svg]:mt-0.5";

const ROUTE_TONE_STYLE: Record<ComposerRouteTone, { icon: LucideIcon; text: string; iconClass: string }> = {
  neutral: { icon: Sparkles, text: "text-muted-foreground", iconClass: "text-muted-foreground" },
  agent: { icon: Bot, text: "text-foreground", iconClass: "text-brand-teal" },
  build: { icon: Hammer, text: "text-foreground", iconClass: "text-primary" },
  blocked: { icon: AlertCircle, text: "text-amber-600 dark:text-amber-300", iconClass: "" },
};

export function ChatInterface({
  chatId,
  composerMode = "auto",
  onComposerModeChange,
  welcomeConversation = false,
  queueUserBuild,
  onStopQueuedBuilds,
  projectId,
  initialPrompt,
  auditHandoff = null,
  onCreateChat,
  onSendMessage,
  isFigmaInputOpen: controlledFigmaInputOpen,
  onFigmaInputOpenChange,
  isBusy,
  isPreparingPrompt = false,
  mediaEnabled = false,
  continuePlanMode = false,
  builderAwaitingReply = false,
  followUpBaseInfo,
  previewModes,
  selectedModelTier,
  onSelectedModelTierChange,
  customerModelTier = null,
  chatHasNoVersion = false,
  chatHasVersion = false,
  avatarElsewhere = false,
  modelTierElsewhere = false,
  onTurnSent,
  onTurnKept,
}: ChatInterfaceProps) {
  const [input, setInput] = useState("");
  const latestInput = useRef(input);
  latestInput.current = input;
  const [clarification, setClarification] = useState<{ chatId: string | null; text: string; question: string } | null>(null);
  const [promptAssistBusy, setPromptAssistBusy] = useState(false);
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [selectedSource, setSelectedSource] = useState<{ chatId: typeof chatId; source: SelectedSourcePage; imageId?: string }>();
  const sourceSelection = selectedSource?.chatId === chatId ? selectedSource : undefined;
  const sourcePagePanel = useRef<SourcePagePanelHandle>(null);
  const fileUploadZone = useRef<FileUploadZoneHandle>(null);
  const figmaInputId = useId();
  // Menyn lämnar annars tillbaka fokus till sin knapp när den stängs. Ett val
  // som öppnar ett fält (webbsidan, Figma-länken) ska få fokus i stället.
  const attachMenuFocus = useRef<"source" | "figma" | null>(null);
  // Sparade bilder från en inläst sida som väntar på nästa bygge i den här chatten.
  const carriedSourceImages = useOpenClawStore((state) =>
    chatId && state.scopeKey.endsWith(`::${chatId}`) ? state.carriedSourceImages : NO_CARRIED_SOURCE_IMAGES);
  const [isMediaDrawerOpen, setIsMediaDrawerOpen] = useState(false);
  const videoScope = JSON.stringify([chatId, projectId]);
  const composerScope = useMemo(() => ({ key: videoScope }), [videoScope]);
  const [sendingScope, setSendingScope] = useState<typeof composerScope | null>(null);
  const isSending = sendingScope === composerScope;
  // Frågan till Sajtagenten syns i tidslinjen direkt, men utkastet ligger kvar
  // tills agenten tagit emot den (annars går en fråga som aldrig kom fram
  // förlorad). Under den väntan ska texten inte se oskickad ut.
  const [agentDispatchScope, setAgentDispatchScope] = useState<typeof composerScope | null>(null);
  const agentDispatchPending = agentDispatchScope === composerScope;
  const activeComposerScopeRef = useRef(composerScope);
  activeComposerScopeRef.current = composerScope;
  const [preparedVideoScope, setPreparedVideoScope] = useState<string>();
  // The video instruction is editable after handoff. Reset its whole composer
  // draft on a scope change so an edited copy cannot travel with the attachment.
  if (preparedVideoScope && preparedVideoScope !== videoScope) {
    setPreparedVideoScope(undefined);
    setInput("");
    setFiles([]);
  }
  const [videoDraft, setVideoDraft] = useState<{ scope: string; id: string; intent: VideoGenerationIntent }>();
  const activeVideoDraft = videoDraft?.scope === videoScope ? videoDraft : undefined;
  if (videoDraft && !activeVideoDraft) setVideoDraft(undefined);
  useEffect(() => {
    if (!projectId || !chatId) return;
    const controller = new AbortController();
    const prepareDraft = (event: Event) => {
      const command = (event as CustomEvent<BuilderVideoDraft>).detail;
      if (controller.signal.aborted || activeComposerScopeRef.current !== composerScope ||
          command?.chatId !== chatId || command.projectId !== projectId) return;
      event.preventDefault();
      setPreparedVideoScope(composerScope.key);
      setFiles((current) => current.some((file) => file.url === command.media.url)
        ? current
        : [...current, {
          id: `media-${command.media.id}`,
          url: command.media.url,
          filename: command.media.filename,
          mimeType: command.media.mimeType,
          status: "success",
          isPublicUrl: true,
          size: 0,
        }]);
      setInput((current) => current.includes(command.prompt) ? current
        : [current, command.prompt].filter(Boolean).join("\n\n"));
      toast.success("Videon är bifogad i utkastet. Skicka i Bygg när du vill infoga den.");
    };
    window.addEventListener(BUILDER_VIDEO_DRAFT_EVENT, prepareDraft);
    void resumeVideoInsertion({ chatId, projectId }, controller.signal).catch((reason: unknown) => {
      if (!controller.signal.aborted) toast.error(reason instanceof Error ? reason.message : "Kunde inte förbereda byggutkastet.");
    });
    return () => {
      controller.abort();
      window.removeEventListener(BUILDER_VIDEO_DRAFT_EVENT, prepareDraft);
    };
  }, [chatId, projectId, composerScope]);
  const [figmaUrl, setFigmaUrl] = useState("");
  const [internalFigmaInputOpen, setInternalFigmaInputOpen] = useState(false);
  const [isTextUploaderOpen, setIsTextUploaderOpen] = useState(false);
  const [figmaPreviewUrl, setFigmaPreviewUrl] = useState<string | null>(null);
  const [figmaPreviewName, setFigmaPreviewName] = useState<string | null>(null);
  const [figmaPreviewError, setFigmaPreviewError] = useState<string | null>(null);
  const [figmaPreviewLoading, setFigmaPreviewLoading] = useState(false);
  /** Server has no Figma token — expected state, not an error the user can fix. */
  const [figmaPreviewUnavailable, setFigmaPreviewUnavailable] = useState(false);
  const [inspectPoints, setInspectPoints] = useState<InspectPointToken[]>([]);
  // A scope instance changes even for A → B → A. Each point also gets its own
  // owner so removal/replacement cannot be undone by a late upload response.
  const inspectCaptures = useMemo(() => ({ scope: composerScope, owners: new Map<string, object>() }), [composerScope]);
  const clearInspectPoints = useCallback(() => {
    if (activeComposerScopeRef.current !== inspectCaptures.scope) return;
    inspectCaptures.owners.clear();
    setInspectPoints([]);
  }, [inspectCaptures]);
  useEffect(() => () => { inspectCaptures.owners.clear(); }, [inspectCaptures]);
  const isFigmaInputOpen = controlledFigmaInputOpen ?? internalFigmaInputOpen;
  const setFigmaInputOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === "function" ? next(isFigmaInputOpen) : next;
      if (onFigmaInputOpenChange) {
        onFigmaInputOpenChange(resolved);
        return;
      }
      setInternalFigmaInputOpen(resolved);
    },
    [isFigmaInputOpen, onFigmaInputOpenChange],
  );

  const hasUploading = files.some((file) => file.status === "uploading");
  const failedUpload = files.find((file) => file.status === "error");
  const hasSuccessFiles = files.some((file) => file.status === "success");

  // En chatt (plan 2026-10-22): samma input når både byggmotorn och
  // Sajtagenten. Agenten finns bara med en provider (buildern) och en
  // befintlig chatt; utan den är allt som förut.
  const agent = useSajtagent();
  const welcomeScope = useOpenClawStore((state) => isBuilderWelcomeScope(state.scopeKey));
  const welcomeHasTurns = useOpenClawStore((state) => !chatId && welcomeConversation && isBuilderWelcomeScope(state.scopeKey) &&
    state.messages.some((message) => message.role === "user" && message.kind !== "internal"));
  const agentAvailable = Boolean(agent?.available && (chatId || (welcomeConversation && welcomeScope)));
  const agentConfigured = Boolean(agent?.configured ?? agent?.available);
  const agentPending = agent?.healthStatus === "pending";
  const agentStreaming = Boolean(agent?.isStreaming);
  // Oklar text går till agenten bara när den själv kan starta bygget
  // (`start_build` kräver armerad autonomi); annars är byggmotorn närmast.
  const agentPowers = useOpenClawPowers();
  const agentCanBuild = agentPowers.armedAutonomy;
  const routeLabelId = useId();
  const toolsRowId = useId();
  // Sekundära verktyg (Plan, Förbättra texten, block, röst, modell) ligger i
  // EN rad bakom «Verktyg» (UX-granskningen 2026-11-11, C2). Raden döljs men
  // avmonteras inte, så en pågående röstinspelning eller ett modellval
  // överlever att den fälls ihop. Allt som lägger till underlag (filer,
  // mediebiblioteket, text eller PDF, en webbsida, Figma) bor bakom plusknappen
  // (H29).
  const [toolsOpen, setToolsOpen] = useState(false);
  const previewModeActive = Boolean(previewModes?.composerOpen);
  // En röstinspelning i den hopfällda raden får inte pågå osynligt
  // (granskningen av #1747). Inspelaren byter nyckel per chatt.
  const [voiceRecording, setVoiceRecording] = useState<{ chatId: string | null; on: boolean }>(
    () => ({ chatId, on: false }),
  );
  const isRecordingVoice = voiceRecording.chatId === chatId && voiceRecording.on;
  const handleRecordingChange = useCallback(
    (on: boolean) => setVoiceRecording({ chatId, on }),
    [chatId],
  );
  const hiddenToolActive = !toolsOpen && (previewModeActive || isRecordingVoice);
  // When block editing opens, keep its control visible in the tool row.
  useEffect(() => {
    if (previewModeActive) setToolsOpen(true);
  }, [previewModeActive]);

  // Medan ett bygge pågår är byggmotorn låst, men en fråga till Sajtagenten
  // («vad händer nu?») ska fortfarande gå att ställa. Inputen hålls därför
  // öppen när agenten finns; byggvägen spärras i handleSubmit i stället.
  const builderLocked = Boolean(isBusy);
  const inputDisabled = isSending || promptAssistBusy || (builderLocked && !agentConfigured && !queueUserBuild);
  const submitDisabled = inputDisabled || hasUploading;
  const showPreparingPrompt = Boolean(isPreparingPrompt);

  // N4/A2: Deep Brief-statusen ("Skapar brief...", "Brief klar...") kommer
  // som ett window-event från useInitBrief.ts — den körs innan chatten (och
  // därmed AgentLogCard) ens finns, så den kan inte gå via chat-state/props.
  // Faller tillbaka till den generiska texten nedan om inget event hunnit
  // komma (t.ex. prompt-assist av).
  const [initBriefStatus, setInitBriefStatus] = useState<string | null>(null);
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<InitBriefStatusDetail>).detail;
      setInitBriefStatus(typeof detail?.status === "string" ? detail.status : null);
    };
    window.addEventListener(INIT_BRIEF_STATUS_EVENT, handler as EventListener);
    return () => window.removeEventListener(INIT_BRIEF_STATUS_EVENT, handler as EventListener);
  }, []);
  useEffect(() => {
    const handler = (event: Event) => {
      const text = (event as CustomEvent<FillChatInputDetail>).detail?.text;
      if (typeof text === "string" && text.trim()) setInput(text);
    };
    window.addEventListener(FILL_CHAT_INPUT_EVENT, handler as EventListener);
    return () => window.removeEventListener(FILL_CHAT_INPUT_EVENT, handler as EventListener);
  }, []);
  useEffect(() => {
    if (!isPreparingPrompt) setInitBriefStatus(null);
  }, [isPreparingPrompt]);

  const handleInputChange = (value: string) => {
    setInput(value);
    if (!value.trim()) {
      const state = useOpenClawStore.getState();
      if (state.preparedFill?.target === OPENCLAW_BUILDER_CHAT_TARGET) state.setPreparedFill(null);
    }
  };

  const prefilledPromptRef = useRef<string | null>(null);
  const lastChatIdRef = useRef<string | null>(chatId);
  const lastInspectScopeRef = useRef(composerScope);
  const restoredOauthDraftRef = useRef(false);
  useEffect(() => {
    if (chatId) return;
    if (auditHandoff) return;
    if (!initialPrompt) return;
    if (prefilledPromptRef.current === initialPrompt) return;
    if (input.trim()) return;
    setInput(initialPrompt);
    prefilledPromptRef.current = initialPrompt;
  }, [chatId, initialPrompt, input, auditHandoff]);

  // SM-144: the newest values for the restore below and the save on leaving.
  // `sendInFlight`: from the click until the order is accepted or turned away;
  // the box still holds the sent text, which must not come back as a draft.
  const sendInFlight = isSending || Boolean(isPreparingPrompt);
  const draftContextRef = useRef({ chatId, files, customerModelTier, onSelectedModelTierChange, sendInFlight, chatHasNoVersion, chatHasVersion });
  draftContextRef.current = { chatId, files, customerModelTier, onSelectedModelTierChange, sendInFlight, chatHasNoVersion, chatHasVersion };
  // SM-183: a gate draft holds the order as sent (Figma link, blocks), so it
  // stands for the box only while the box says exactly what the GATED send's
  // box said. `sentBox` is the last send from the box and the draft that stood
  // before it; once a newer draft shows that send was gated, it moves to
  // `gatedBox` with that draft. A send turned away without a gate writes no
  // draft and leaves `gatedBox` as it was.
  const sentBoxRef = useRef<{ text: string; draftBefore: string | null } | null>(null);
  const gatedBoxRef = useRef<{ text: string; draft: string } | null>(null);
  const settleSentBox = (): string | null => {
    const current = readPendingBuilderDraft();
    const key = current ? `${current.savedAt}:${current.text}` : null;
    const sent = sentBoxRef.current;
    if (sent && key && key !== sent.draftBefore) {
      gatedBoxRef.current = { text: sent.text, draft: key };
      sentBoxRef.current = null;
    }
    return key;
  };
  const rememberSentBox = (text: string) => {
    sentBoxRef.current = { text, draftBefore: settleSentBox() };
  };
  /** The chat whose draft brought its Byggval back on this page (SM-182). */
  const restoredChoicesChatRef = useRef<string | null>(null);
  /** SM-217: the chat whose draft this page took out of storage on load. */
  const restoredDraftChatRef = useRef<string | null>(null);

  useEffect(() => {
    if (restoredOauthDraftRef.current) return;
    restoredOauthDraftRef.current = true;
    const draft = consumeMatchingPendingBuilderDraft(currentBuilderReturnTo());
    if (!draft) return;
    restoredDraftChatRef.current = draftContextRef.current.chatId;
    // SM-144: the first build's choices come back with the text. They stay the
    // customer's, so the new-build default does not overwrite them, and a
    // choice made on this page before the restore wins. SM-182: a draft from a
    // chat matched on its id in `returnTo`; its choices come back at once, so
    // a send while the chat loads carries them, and are dropped again (effect
    // below) if the chat turns out to have its version or the page leaves it.
    if (draft.initBuildChoices &&
        restoreSubmittedInitBuildChoices(draft.initBuildChoices, { asCustomerChoice: true })) {
      restoredChoicesChatRef.current = draftContextRef.current.chatId;
    }
    // An existing chat keeps its own level (`chat-generation-settings`).
    if (!draftContextRef.current.chatId && draft.modelTier) {
      draftContextRef.current.onSelectedModelTierChange?.(draft.modelTier);
    }
    // L5b PR M: the guest asked to prepare the build; the panel opens again
    // and its first save resends the id kept over the sign-in.
    if (!draftContextRef.current.chatId && draft.preparationOpen && draft.preparationSaveId) {
      resumePreparationSession(draft.preparationSaveId);
    }
    setInput(draft.text);
    if (draft.attachmentUrls.length > 0) {
      setFiles(
        draft.attachmentUrls.map((url, index) => ({
          id: `oauth-restored-${index}`,
          url,
          filename: url.split("/").pop()?.split("?")[0] || "bilaga",
          mimeType: "application/octet-stream",
          size: 0,
          status: "success" as const,
          isPublicUrl: true,
        })),
      );
    }
  }, []);

  // SM-182: Byggval a chat's draft brought back belong to that chat's first
  // build. They go when the chat turns out to have its version, or when the
  // page moves to another chat or a new one.
  useEffect(() => {
    const restoredFor = restoredChoicesChatRef.current;
    if (!restoredFor) return;
    if (restoredFor === chatId && !chatHasVersion) return;
    restoredChoicesChatRef.current = null;
    resetInitBuildChoices();
  }, [chatId, chatHasVersion]);

  // SM-144: a first-build order not yet sent survives a reload or leaving the
  // page. The draft is the same one a login keeps, consumed once on return; it
  // only refills the composer and never sends anything by itself.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const pageLoadedAt = Date.now();
    const saveOnLeave = () => {
      const {
        chatId: currentChatId, files: currentFiles, customerModelTier: tier, sendInFlight,
        chatHasNoVersion: firstBuildPending, chatHasVersion: hasVersion,
      } = draftContextRef.current;
      // A sent order is not a draft: its receipt (`build-request.ts`) owns the
      // reconnect, and its text in the box would be ready to send twice.
      // SM-182: a chat without a version (plan mode) still waits for its first
      // build, so its unsent order is kept like before the chat existed.
      // SM-217: a draft this page restored for this chat left storage on load;
      // while the chat's version state is still unknown it is kept again.
      const restoredHere = Boolean(currentChatId) && restoredDraftChatRef.current === currentChatId && !hasVersion;
      if ((currentChatId && !firstBuildPending && !restoredHere) || sendInFlight) return;
      const text = latestInput.current.trim();
      // A draft this page wrote at the login or credits gate: the order as
      // sent, with its Figma link and blocks. Keep it, with today's choices.
      const existing = readPendingBuilderDraft();
      const ownDraft = existing && existing.savedAt >= pageLoadedAt ? existing : null;
      // A draft this page wrote for another chat (switched without a reload)
      // is that chat's order: never overwrite it with this chat's text.
      if (ownDraft && !builderDraftMatchesContext(ownDraft.returnTo, currentBuilderReturnTo())) return;
      const gateDraft = ownDraft;
      // L5b PR M: a guest's open preparation goes with the draft whatever
      // the box says, so the panel opens again after the sign-in.
      const preparation = gateDraft?.preparationOpen && gateDraft.preparationSaveId
        ? { preparationOpen: true as const, preparationSaveId: gateDraft.preparationSaveId } : null;
      if (!text) {
        // An emptied box withdraws this page's own draft, but not the preparation.
        if (gateDraft && preparation) {
          savePendingBuilderDraft({ text: "", returnTo: gateDraft.returnTo, ...pendingInitDraftChoices(tier), ...preparation });
        } else if (gateDraft) clearPendingBuilderDraft();
        return;
      }
      const boxAttachmentUrls = serializeAttachmentUrls(currentFiles.filter((file) => file.status === "success"));
      if (gateDraft) {
        // SM-183: the gate's text stands only for an unchanged box (equal to
        // it, or to the box text of the gated send that wrote this draft); an
        // edited box, also a shortened one, is saved as written, with the
        // gate's attachments and any the box gained since.
        const gateKey = settleSentBox();
        const gated = gatedBoxRef.current;
        const standsForBox = gated !== null && gated.draft === gateKey && gated.text === text;
        const unchanged = gateDraft.text === text || standsForBox;
        const saved = savePendingBuilderDraft({
          text: unchanged ? gateDraft.text : text,
          returnTo: gateDraft.returnTo,
          attachmentUrls: unchanged
            ? gateDraft.attachmentUrls
            : [...new Set([...gateDraft.attachmentUrls, ...boxAttachmentUrls])],
          ...pendingInitDraftChoices(tier),
          ...(preparation ?? {}),
        });
        // The page can come back from the back/forward cache: the rewritten
        // gate draft still stands for the same box text.
        if (saved && standsForBox) gatedBoxRef.current = { text, draft: `${saved.savedAt}:${saved.text}` };
        return;
      }
      savePendingBuilderDraft({
        text,
        attachmentUrls: boxAttachmentUrls,
        ...pendingInitDraftChoices(tier),
      });
    };
    window.addEventListener("pagehide", saveOnLeave);
    return () => window.removeEventListener("pagehide", saveOnLeave);
  }, []);

  useEffect(() => {
    const prevChatId = lastChatIdRef.current;
    if (!prevChatId && chatId) {
      setInput("");
      setFiles([]);
      setFigmaUrl("");
      setFigmaInputOpen(false);
      clearInspectPoints();
    } else if (lastInspectScopeRef.current !== composerScope) {
      // Markerade punkter pekar på element i den chattens förhandsvisning.
      // I en annan chatt eller ett annat projekt skulle de följa med nästa byggprompt
      // och peka på en sajt de inte hör till.
      inspectCaptures.owners.clear();
      setInspectPoints((points) => {
        const attached = new Set(points.map((point) => point.fileId).filter(Boolean));
        if (attached.size > 0) setFiles((files) => files.filter((file) => !attached.has(file.id)));
        return [];
      });
    }
    lastChatIdRef.current = chatId;
    lastInspectScopeRef.current = composerScope;
  }, [chatId, composerScope, inspectCaptures, clearInspectPoints, setFigmaInputOpen]);

  const normalizedFigmaUrl = useMemo(() => normalizeDesignUrl(figmaUrl), [figmaUrl]);

  useEffect(() => {
    if (!normalizedFigmaUrl || !isFigmaUrl(normalizedFigmaUrl)) {
      setFigmaPreviewUrl(null);
      setFigmaPreviewName(null);
      setFigmaPreviewError(null);
      setFigmaPreviewLoading(false);
      setFigmaPreviewUnavailable(false);
      return;
    }

    let isActive = true;
    const controller = new AbortController();
    const debounceId = window.setTimeout(async () => {
      setFigmaPreviewLoading(true);
      setFigmaPreviewError(null);
      setFigmaPreviewUnavailable(false);

      try {
        const response = await fetch("/api/figma/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: normalizedFigmaUrl }),
          signal: controller.signal,
        });

        const data = (await response.json().catch(() => ({}))) as FigmaPreviewResponse;
        if (!response.ok) {
          if (data?.code === FIGMA_PREVIEW_NOT_CONFIGURED) {
            if (!isActive) return;
            setFigmaPreviewUrl(null);
            setFigmaPreviewName(null);
            setFigmaPreviewUnavailable(true);
            return;
          }
          const message =
            (data && typeof data === "object" && data.error) ||
            `Förhandsbilden kunde inte hämtas (HTTP ${response.status})`;
          throw new Error(String(message));
        }

        const imageUrl = typeof data?.imageUrl === "string" ? data.imageUrl : "";
        if (!imageUrl) {
          throw new Error("Ingen Figma-preview tillgänglig");
        }

        if (!isActive) return;
        setFigmaPreviewUrl(imageUrl);
        setFigmaPreviewName(typeof data?.fileName === "string" ? data.fileName : null);
      } catch (error) {
        if (!isActive) return;
        if (error instanceof Error && error.name === "AbortError") return;
        setFigmaPreviewUrl(null);
        setFigmaPreviewName(null);
        setFigmaPreviewError(error instanceof Error ? error.message : "Kunde inte hämta preview");
      } finally {
        if (isActive) setFigmaPreviewLoading(false);
      }
    }, 500);

    return () => {
      isActive = false;
      window.clearTimeout(debounceId);
      controller.abort();
    };
  }, [normalizedFigmaUrl]);

  const uploadInspectPreview = useCallback(async (previewDataUrl: string, filename: string) => {
    const file = dataUrlToFile(previewDataUrl, filename);
    if (!file) {
      throw new Error("Ogiltig preview-bild");
    }

    const formData = new FormData();
    formData.append("file", file);
    formData.append("description", "Inspector point preview");
    appendProjectMediaLibraryScope(formData, projectId);
    const response = await fetch("/api/media/upload", {
      method: "POST",
      body: formData,
    });
    const result = (await response.json().catch(() => null)) as MediaUploadResponse | null;

    if (!response.ok || !result?.success || !result.media?.url) {
      throw new Error(result?.error || "Kunde inte ladda upp inspector-bild");
    }

    return { media: result.media, file };
  }, [projectId]);

  const handleRemoveInspectPoint = useCallback((pointId: string) => {
    if (activeComposerScopeRef.current !== inspectCaptures.scope) return;
    inspectCaptures.owners.delete(pointId);
    setInspectPoints((prevPoints) => {
      if (activeComposerScopeRef.current !== inspectCaptures.scope) return prevPoints;
      const target = prevPoints.find((point) => point.id === pointId);
      if (target?.fileId) {
        setFiles((prevFiles) => activeComposerScopeRef.current !== inspectCaptures.scope
          ? prevFiles : prevFiles.filter((file) => file.id !== target.fileId));
      }
      return prevPoints.filter((point) => point.id !== pointId);
    });
  }, [inspectCaptures]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<InspectCaptureEventDetail>).detail;
      if (!detail?.id || !detail.demoUrl || activeComposerScopeRef.current !== composerScope) return;

      const pointId = detail.id;
      const owner = {};
      inspectCaptures.owners.delete(pointId);
      inspectCaptures.owners.set(pointId, owner);
      while (inspectCaptures.owners.size > 8) {
        inspectCaptures.owners.delete(inspectCaptures.owners.keys().next().value!);
      }
      const requestIsCurrent = () => activeComposerScopeRef.current === inspectCaptures.scope &&
        inspectCaptures.owners.get(pointId) === owner;
      const fileName = `inspect-${Math.round(detail.xPercent)}-${Math.round(detail.yPercent)}.${getExtensionFromDataUrl(detail.previewDataUrl)}`;

      setInspectPoints((prevPoints) => {
        if (!requestIsCurrent()) return prevPoints;
        const kept = prevPoints.filter((point) => point.id !== pointId && inspectCaptures.owners.has(point.id));
        const removedFiles = new Set(prevPoints
          .filter((point) => !kept.includes(point)).map((point) => point.fileId).filter(Boolean));
        if (removedFiles.size) {
          setFiles((current) => !requestIsCurrent() ? current : current.filter((file) =>
            !removedFiles.has(file.id) || kept.some((point) => point.fileId === file.id)));
        }
        const nextPoint: InspectPointToken = {
          id: pointId,
          demoUrl: detail.demoUrl,
          capturedUrl: detail.capturedUrl,
          xPercent: detail.xPercent,
          yPercent: detail.yPercent,
          viewportWidth: detail.viewportWidth,
          viewportHeight: detail.viewportHeight,
          previewDataUrl: detail.previewDataUrl,
          pointSummary: detail.pointSummary,
          element: detail.element,
          clip: detail.clip,
          source: detail.source,
          uploading: Boolean(detail.previewDataUrl),
          uploadError: detail.error,
        };
        return [nextPoint, ...kept];
      });

      if (detail.error) {
        toast.error("Punkt tillagd utan preview-bild.");
        return;
      }
      const previewDataUrl = detail.previewDataUrl;
      if (!previewDataUrl) return;

      void (async () => {
        try {
          const { media, file } = await uploadInspectPreview(previewDataUrl, fileName);
          if (!requestIsCurrent()) return;
          const uploadedId = String(media.id || `inspect-upload-${Date.now()}`);
          const uploadedFile: UploadedFile = {
            id: uploadedId,
            url: media.url || "",
            filename: file.name,
            mimeType: media.mimeType || file.type || "image/jpeg",
            size: file.size,
            status: "success",
            purpose: `${INSPECT_POINT_PURPOSE_PREFIX} x=${detail.xPercent.toFixed(1)} y=${detail.yPercent.toFixed(1)}${
              detail.element?.nearestHeading ? ` heading=${detail.element.nearestHeading}` : ""
            }`,
            isPublicUrl:
              media.storageType === "blob" || (media.url || "").includes("blob.vercel-storage.com"),
          };

          setFiles((prevFiles) => {
            if (!requestIsCurrent()) return prevFiles;
            if (
              prevFiles.some((entry) => entry.id === uploadedId) ||
              prevFiles.some((entry) => entry.url === uploadedFile.url)
            ) {
              return prevFiles;
            }
            return [uploadedFile, ...prevFiles];
          });

          setInspectPoints((prevPoints) =>
            !requestIsCurrent() ? prevPoints : prevPoints.map((point) =>
              point.id === pointId
                ? {
                    ...point,
                    uploading: false,
                    uploadError: undefined,
                    fileId: uploadedId,
                    filename: uploadedFile.filename,
                  }
                : point,
            ),
          );
        } catch (error) {
          if (!requestIsCurrent()) return;
          const message = error instanceof Error ? error.message : "Kunde inte ladda upp punktbild";
          setInspectPoints((prevPoints) =>
            !requestIsCurrent() ? prevPoints : prevPoints.map((point) =>
              point.id === pointId
                ? {
                    ...point,
                    uploading: false,
                    uploadError: message,
                  }
                : point,
            ),
          );
          toast.error("Punkt tillagd utan bilaga (uppladdning misslyckades).");
        }
      })();
    };

    window.addEventListener(INSPECT_CAPTURE_EVENT, handler as EventListener);
    return () => window.removeEventListener(INSPECT_CAPTURE_EVENT, handler as EventListener);
  }, [uploadInspectPreview, composerScope, inspectCaptures]);

  // (Prompt-prefill-lyssnaren togs bort 2026-07-31: Byggval-reglagen går
  // strukturerat via INIT_BUILD_CHOICES_EVENT → useCreateChat och skriver
  // aldrig i chattens input; exempel-chipsen försvann med #673.)

  const handlePlanRequest = async () => {
    if (inputDisabled) return;
    const current = input.trim();
    if (!current) {
      toast.error("Skriv en kort beskrivning innan du skapar en plan.");
      return;
    }

    rememberSentBox(current);
    await sendMessagePayload(current, { clearDraft: false, planMode: true });
  };

  const handlePromptAssist = async () => {
    if (inputDisabled || promptAssistBusy) return;
    const current = input.trim();
    if (!current) {
      toast.error("Skriv något att rätta först.");
      return;
    }

    setPromptAssistBusy(true);
    try {
      const response = await fetch("/api/ai/prompt-assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ draft: current }),
      });
      const payload = (await response.json().catch(() => null)) as { text?: unknown } | null;
      if (activeComposerScopeRef.current !== composerScope) return;
      if (!response.ok || typeof payload?.text !== "string" || !payload.text.trim()) {
        toast.error("Kunde inte rätta utkastet. Försök igen.");
        return;
      }
      const rewritten = payload.text.trim();
      setInput((prev) => (prev.trim() === current ? rewritten : prev));
    } catch {
      toast.error("Kunde inte rätta utkastet. Försök igen.");
    } finally {
      setPromptAssistBusy(false);
    }
  };

  const resolveFigmaAttachment = async (
    figmaLink: string,
  ): Promise<V0UserFileAttachment | null> => {
    if (!figmaLink) return null;
    const directImage = getImageAttachmentFromUrl(figmaLink);
    if (directImage) return directImage;
    if (!isFigmaUrl(figmaLink)) return null;

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 6000);
    try {
      const response = await fetch("/api/figma/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: figmaLink }),
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const data = await response.json().catch(() => null);
      const imageUrl = typeof data?.imageUrl === "string" ? data.imageUrl : "";
      if (!imageUrl) return null;

      const fileNameRaw = typeof data?.fileName === "string" ? data.fileName : "";
      const safeFileName =
        fileNameRaw
          .replace(/[^a-z0-9-_]+/gi, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 40) || "figma-preview";

      return {
        type: "user_file",
        url: imageUrl,
        filename: `${safeFileName}.png`,
        mimeType: "image/png",
        purpose: FIGMA_REFERENCE_PURPOSE,
      };
    } catch {
      return null;
    } finally {
      window.clearTimeout(timeout);
    }
  };

  const buildMessagePayload = async (baseMessage: string, carrySourceImages: boolean) => {
    const prepared = useOpenClawStore.getState().preparedFill;
    const fill = prepared?.target === OPENCLAW_BUILDER_CHAT_TARGET ? prepared : null;
    const order = [fill?.buildOrder?.originalCustomerPrompt, baseMessage].filter(Boolean).join("\n");
    const source = sourceSelection?.source;
    const direct = carriedSourceImageOf(source);
    const known = direct ? [...carriedSourceImages, direct] : carriedSourceImages;
    // A waiting picture goes along only when the customer ticked it. Otherwise
    // the agent's action or this composer's own source choice names the picture.
    const imageUrls = [
      ...(fill ? (fill.sourceImageUrls ?? []) : direct ? [direct.url] : []),
      ...chosenCarriedSourceImageUrls(carriedSourceImages),
    ];
    const picks = carrySourceImages ? carriedSourceImagesForAgentOrder(order, known, imageUrls) : [];
    const filter = sourceImageTextFilter(known, picks, fill?.sourceImageUrls);
    const { filterText } = filter;
    const includeDirect = direct ? picks.includes(direct) : carrySourceImages && !fill && orderKeepsChosenPicture(order, source?.image);
    const sourceForPrompt = source?.image && !includeDirect ? { ...source, image: undefined } : source;
    const includedFiles = files.filter((file) => !sourceSelection?.imageId || file.id !== sourceSelection.imageId || includeDirect);
    const figmaLink = normalizedFigmaUrl;
    const inspectPointsPrompt = buildInspectPointsPrompt(inspectPoints);
    const contextBlocks = [
      figmaLink ? `Use this Figma design as a reference: ${figmaLink}` : "",
      inspectPointsPrompt,
      sourceForPrompt ? formatSelectedSourcePage(sourceForPrompt) : "",
    ].filter(Boolean);
    const finalMessage = filterText(contextBlocks.length
      ? `${baseMessage}\n\n${contextBlocks.join("\n\n")}`
      : baseMessage);
    const ownAttachments = hasSuccessFiles ? filesToAttachments(includedFiles) : [];
    const carriedAttachments = carriedSourceImageAttachments(picks)
      .filter((carried) => !ownAttachments.some((attachment) => attachment.url === carried.url));
    const fileAttachments = [...ownAttachments, ...carriedAttachments];
    const figmaAttachment = await resolveFigmaAttachment(figmaLink);
    const attachments =
      figmaAttachment &&
      !fileAttachments.some((attachment) => attachment.url === figmaAttachment.url)
        ? [...fileAttachments, figmaAttachment]
        : fileAttachments;
    const finalAttachments = attachments.length ? attachments : undefined;
    const attachmentPrompt = hasSuccessFiles ? filterText(filesToPromptText(includedFiles)) : "";

    const buildOrder = filterBuildOrderSourceImages(fill?.buildOrder, filter);
    return { finalMessage, finalAttachments, attachmentPrompt, buildOrder, carriedUrls: picks.map((image) => image.url) };
  };

  const sendMessagePayload = async (
    baseMessage: string,
    options: { clearDraft?: boolean; planMode?: boolean; promptSourceMeta?: PromptSourceMeta; userBuild?: boolean; mayQueue?: boolean; versionId?: string; agentAuthored?: boolean; preparation?: { revision: number } } = {},
  ) => {
    // Inputen hålls öppen under ett bygge för Sajtagentens skull; byggvägen
    // (plan, textuppladdning, vanligt utskick) väntar tills turen är klar.
    if (builderLocked && !options.mayQueue) {
      toast("Ett bygge pågår. Vänta tills det är klart.");
      return;
    }
    setSendingScope(composerScope);
    try {
      // The prepared start builds from the confirmed basis, never from the welcome conversation.
      const firstStudioBuild = !chatId && welcomeConversation && !options.preparation;
      const instruction = firstStudioBuild ? studioFirstBuildBrief(baseMessage) : baseMessage;
      if (instruction === null) {
        setClarification({ chatId, text: baseMessage.trim(), question: "Vilken sajt vill du bygga? Beskriv det du vill ha med i första versionen." });
        return;
      }
      const payload = await buildMessagePayload(instruction, !options.planMode);
      if (activeComposerScopeRef.current !== composerScope || !payload.finalMessage.trim()) return;
      if (firstStudioBuild && appendAttachmentPrompt(payload.finalMessage, payload.attachmentPrompt, payload.finalAttachments).length > MAX_CHAT_MESSAGE_CHARS) {
        setClarification({ chatId, text: baseMessage.trim(), question: "Beställningen och underlagen är för långa tillsammans. Skriv en kortare byggbeställning eller ta bort en bilaga." });
        return;
      }
      if (options.versionId) {
        const target = readActiveBuilderTarget();
        if (!target || target.chatId !== chatId || target.versionId !== options.versionId) {
          toast("Versionen har bytts. Be om ett förslag för den nya versionen.");
          return;
        }
      }
      // OpenClaw prepared-prompt fast lane: tag a follow-up send whose FINAL
      // message is exactly what OpenClaw filled into this composer (a power
      // granted, no user edits, no appended Figma/inspect blocks or
      // attachments). Init sends never tag — the lane only skips the follow-up
      // delta-brief.
      const openClawState = useOpenClawStore.getState();
      const preparedSource = resolveOpenClawPreparedPromptSource({
        editEnabled: readOpenClawPowers().any,
        preparedFill: openClawState.preparedFill,
        message: payload.finalMessage,
        hasAttachments: Boolean(payload.finalAttachments?.length),
        attachmentPrompt: payload.attachmentPrompt,
      });
      // B9: the composer still holds exactly Alina's fill, so the text is hers
      // even when pictures, an inspect point or a Figma link drop the
      // fast-lane tag above. The register-address guard reads this; a
      // customer edit to the text drops it.
      const fillValue = openClawState.preparedFill?.target === OPENCLAW_BUILDER_CHAT_TARGET
        ? openClawState.preparedFill.value.trim() : "";
      const agentAuthored = options.agentAuthored === true ||
        (Boolean(fillValue) && baseMessage.trim() === fillValue);
      const msgOpts: MessageOptions = {
        attachments: payload.finalAttachments,
        attachmentPrompt: payload.attachmentPrompt,
        planMode: options.planMode,
        promptSourceMeta: options.promptSourceMeta,
        promptSource: chatId ? preparedSource ?? undefined : undefined,
        ...(preparedSource && payload.buildOrder && { buildOrder: payload.buildOrder }),
        ...(agentAuthored && { agentAuthored: true }),
        ...(options.preparation && !chatId && { preparation: options.preparation }),
      };
      const queued = chatId && options.mayQueue && !preparedSource &&
        queueUserBuild?.(chatId, payload.finalMessage, msgOpts);
      if (!queued && builderLocked) {
        toast("Byggkön kunde inte ta emot ändringen. Din text finns kvar.");
        return;
      }
      if (options.userBuild && !queued) clearMissionAwaitingResult();
      // Utkastet släpps en gång: antingen när servern tagit emot turen, eller
      // (för vägar utan det beskedet) när utskicket är klart.
      let draftReleased = false;
      const releaseDraft = () => {
        if (draftReleased) return;
        draftReleased = true;
        // The order went through, so no gate draft stands for the box (SM-183).
        sentBoxRef.current = null;
        gatedBoxRef.current = null;
        // The fill was consumed by THIS send (tagged or not) — drop the marker
        // unconditionally so a later send can't inherit it. Deliberately outside
        // the clearDraft-branch (Bugbot): plan-läge skickar med clearDraft:false,
        // och markören fick inte överleva dit — ett senare codegen-utskick med
        // samma text ska ta normalvägen, inte ärva taggen.
        if (openClawState.preparedFill && useOpenClawStore.getState().preparedFill === openClawState.preparedFill) {
          useOpenClawStore.getState().setPreparedFill(null);
        }
        // Bygget har tagit emot de sparade bilderna: de väntar inte längre.
        if (payload.carriedUrls.length) useOpenClawStore.getState().dropCarriedSourceImages(payload.carriedUrls);
        if (activeComposerScopeRef.current !== composerScope) return;
        if (options.clearDraft !== false) {
          setPreparedVideoScope(undefined);
          // Rutan är låst från utskicket till hit, så det som står i den är
          // det som skickades.
          setInput("");
          setFiles([]);
          setSelectedSource(undefined);
          setFigmaUrl("");
          setFigmaInputOpen(false);
          clearInspectPoints();
        }
        // Bygget tar minuter. Rutan ska vara fri under tiden, så att en fråga
        // till Sajtagenten går att ställa medan byggmotorn arbetar.
        setSendingScope((current) => current === composerScope ? null : current);
      };
      if (queued) {
        onTurnSent?.();
      } else if (!chatId) {
        if (!onCreateChat) return;
        // A prepared start: once the server took it, the box no longer holds an
        // unsent change (it read «Ändring – skickas» for the whole build). Only
        // the text goes; the box stays locked until the create has settled. A
        // refused start never gets here, so its text stays.
        const clearAcceptedText = () => {
          if (activeComposerScopeRef.current === composerScope) setInput("");
        };
        const created = await onCreateChat(
          payload.finalMessage,
          options.preparation ? { ...msgOpts, onTurnAccepted: clearAcceptedText } : msgOpts,
        );
        if (created === false || activeComposerScopeRef.current !== composerScope) return;
      } else {
        if (!onSendMessage) return;
        // Före svaret: `onSendMessage` löser först när hela bygget är klart.
        onTurnSent?.();
        let outcome: Awaited<ReturnType<typeof onSendMessage>>;
        try {
          outcome = await onSendMessage(payload.finalMessage, { ...msgOpts, onTurnAccepted: releaseDraft });
        } catch (error) {
          if (activeComposerScopeRef.current === composerScope && !draftReleased) onTurnKept?.();
          throw error;
        }
        // Utfallskontraktet (BB#shadcn-lane1): en avvisad tur som servern INTE
        // skrev ner (`turnRecorded: false` — 409 stale base, 412 tier-3-env)
        // finns bara här, så utkastet inklusive bilagor, Figma-länk och
        // inspect-punkter måste ligga kvar. Förut rensades allt eftersom
        // sändvägen resolvade utan kast. Skrev servern ner turen ligger prompten
        // i tråden i stället och utkastet rensas — annars finns den på två
        // ställen och ett omsänd kan dubblera turen (bugbot på #610).
        if (activeComposerScopeRef.current !== composerScope) return;
        if (outcome.status === "rejected" && !outcome.turnRecorded) {
          onTurnKept?.();
          return;
        }
      }
      releaseDraft();
    } finally {
      setSendingScope((current) => current === composerScope ? null : current);
    }
  };

  const hasComposerAttachments =
    hasSuccessFiles || Boolean(normalizedFigmaUrl) || inspectPoints.length > 0;
  const canQueueUserBuild = Boolean(queueUserBuild && chatId && composerMode !== "agent" &&
    !builderAwaitingReply && !continuePlanMode && !sourceSelection && !inspectPoints.length);
  const agentAttachmentIds = readTaskAttachmentIds(files);
  // En markerad punkt bär selektor, text och källfil som text (#2151), så en
  // punkt från inspektörsbron, som aldrig har någon bild, når Alina utan bild.
  // Spärren står kvar för en bild som laddas upp eller inte kom fram (#1937):
  // frågan skulle annars tyst gå utan bilden kunden valde att skicka.
  const inspectPointsReadable = inspectPoints.every((point) => !point.uploading && !point.uploadError &&
    (!point.fileId || files.some((file) => file.id === point.fileId && file.status === "success")));
  const hasAgentReadableAttachments = (agentAttachmentIds.length > 0 || inspectPoints.length > 0) &&
    agentAttachmentIds.length <= 3 &&
    agentAttachmentIds.length === files.filter((file) => file.status === "success").length &&
    !normalizedFigmaUrl && inspectPointsReadable;
  const pendingBuilderQuestion = builderAwaitingReply || continuePlanMode;
  const canAnswerBuilderExplicitly = (text: string) => Boolean(
    chatId && composerMode === "auto" && pendingBuilderQuestion && text.trim() &&
    !sourceSelection && !isReadOnlyComposerRequest(text)
  );
  const resolveRelevantProposal = (text: string) => {
    if (!isAgentProposalReference(text) && !isBareProposalConfirmation(text)) return null;
    const proposal = proposalFor(text);
    // A yes can simply be part of the chat. Escalate only if there is actual advice.
    return proposal.kind === "resolved" || proposal.hasActionableAlternatives || isAgentProposalReference(text)
      ? proposal : null;
  };

  const resolveDecisionFor = (text: string): ComposerDecision => {
    // Prepared build instructions keep their route; a field marker cannot
    // override a question, explicit read-only request or unresolved reference.
    if (
      composerMode !== "agent" &&
      classifyComposerIntent(text) !== "agent" &&
      !isReadOnlyComposerRequest(text) &&
      !isAgentProposalReference(text) &&
      isOpenClawPreparedSend({
        preparedFill: useOpenClawStore.getState().preparedFill,
        message: text,
      })
    ) {
      return { route: "build" };
    }
    const implicit = isImplicitProposalAcceptance(text) || isBareProposalConfirmation(text);
    const proposal = composerMode === "auto" && pendingBuilderQuestion && implicit ? resolveRelevantProposal(text) : null;
    const decision = resolveComposerDecision({
      mode: composerMode,
      text,
      hasChat: Boolean(chatId),
      welcomeConversation,
      welcomeHasTurns,
      hasAttachments: hasComposerAttachments,
      hasAgentReadableAttachments,
      agentAvailable,
      agentConfigured,
      agentCanBuild,
      builderAwaitingReply: pendingBuilderQuestion && !sourceSelection,
      hasCompetingProposal: proposal?.kind === "resolved" || proposal?.hasActionableAlternatives,
    });
    if (builderLocked && canQueueUserBuild && decision.route === "agent" &&
      !sourceSelection && composerAllowsAgentBuild({ mode: composerMode, text })) {
      return { route: "build" };
    }
    return decision;
  };
  const composerAttachmentKinds: ComposerAttachmentKind[] = [
    ...(hasSuccessFiles ? (["file"] as const) : []),
    ...(normalizedFigmaUrl ? (["figma"] as const) : []),
    ...(inspectPoints.length > 0 ? (["inspect"] as const) : []),
  ];
  const proposalFor = (text: string) => {
    const target = readActiveBuilderTarget();
    return resolveAgentProposalReference({
      text, messages: useOpenClawStore.getState().messages, target: target?.chatId === chatId ? target : null,
    });
  };
  const acceptsProposalDirectly = Boolean(welcomeConversation && composerMode === "auto" && !agentCanBuild &&
    onSendMessage && !hasComposerAttachments && !sourceSelection);
  const describeDecision = (decision: ComposerDecision, emptyDraft = false, text = ""): ComposerRouteDescription => {
    // Nothing is known about Alina yet (server HTML, first render, first health
    // check): no block and no «finns inte här», which the return visit showed for
    // about 3 s (MATBYGGE 2026-12-10). A send still follows the decision.
    if (agentPending && decision.route === "blocked" &&
        (decision.blockReason === "agent-not-configured" || decision.blockReason === "agent-unavailable")) {
      return {
        tone: "neutral",
        label: "Fråga – Alina ansluter…",
        hint: "Frågor går till Alina när hon har anslutit.",
      };
    }
    const proposal = decision.route === "agent" && !decision.clarifyBuilderOrProposal ? resolveRelevantProposal(text) : null;
    const proposalInstruction = proposal?.kind === "resolved" ? proposal.reference.instruction : undefined;
    const buildsProposal = acceptsProposalDirectly && Boolean(proposalInstruction && isActionableSiteProposal(proposalInstruction));
    return describeComposerDecision(buildsProposal ? { route: "build" } : decision, {
      mode: composerMode,
      hasChat: Boolean(chatId),
      builderLocked,
      canQueue: canQueueUserBuild && !buildsProposal,
      emptyDraft,
      attachmentKinds: composerAttachmentKinds,
      // Samma regel som utskicket sätter `allowBuild` med: etiketten lovar
      // «ändrar inget» bara när agenten faktiskt inte får agera på texten.
      // En tur med läsbar bilaga går ut som läsuppdrag utan byggmedgivande.
      agentCanAct: Boolean(chatId) && !sourceSelection && !hasAgentReadableAttachments &&
        agentPowers.any && composerAllowsAgentBuild({ mode: composerMode, text, proposalInstruction }),
    });
  };

  // Frågan som går i stället för tom text, bara mot Alina. Bygg-läget har ingen:
  // en tom ändring säger inget om vad som ska ändras.
  const emptyDraftQuestion = composerMode === "agent" || (composerMode === "auto" && chatId)
    ? sourceSelection ? "Vad visar den valda källan?"
      : hasAgentReadableAttachments ? agentAttachmentIds.length > 0 ? "Vad visar mina bilagor?" : "Vad är det jag har markerat?"
      : ""
    : "";
  // Skicka med tom ruta går bara när standardfrågan når Alina. Förut stoppade
  // rutan all tom text, så frågan ovan nåddes aldrig (staging 2026-12-10).
  const allowEmptySubmit = Boolean(auditHandoff && !chatId) ||
    (Boolean(emptyDraftQuestion) && resolveDecisionFor(emptyDraftQuestion).route === "agent");

  const handleSubmit = async ({ text, replyToBuilder = false, preparation }: {
    text: string; replyToBuilder?: boolean; preparation?: { revision: number };
  }) => {
    if (submitDisabled || activeComposerScopeRef.current !== composerScope) return;
    if (replyToBuilder && (text !== input || !canAnswerBuilderExplicitly(text))) return;
    // L5b PR M: the server builds a confirmed preparation only from its frozen
    // basis, so the text's own routing (video, web page, Alina) does not apply.
    if (preparation && !chatId) {
      if (!text.trim()) return;
      rememberSentBox(text.trim());
      await sendMessagePayload(text.trim(), { userBuild: true, mayQueue: canQueueUserBuild, preparation });
      return;
    }
    const trimmed = text.trim() || emptyDraftQuestion;
    const video = !replyToBuilder && resolveVideoGenerationIntent(trimmed, files);
    if (video) {
      if (activeVideoDraft) {
        toast("Stäng den öppna videobeställningen innan du påbörjar en ny.");
        return;
      }
      setVideoDraft({ scope: videoScope, id: crypto.randomUUID(), intent: video });
      setInput((current) => current.trim() === trimmed ? "" : current);
      return;
    }
    const directSource = unselectedSourcePageUrl(trimmed, sourceSelection?.source);
    if (directSource) {
      revokeOpenClawBuildConsent();
      // Läsaren öppnas ovanför verktygen så valet av text/bild syns.
      sourcePagePanel.current?.read(directSource);
      return;
    }
    const hasAuditToken = Boolean(auditHandoff && !chatId);
    if (!trimmed && !hasSuccessFiles && !hasAuditToken) return;

    const restrictBuild = !chatId || composerMode === "agent" || Boolean(sourceSelection) ||
      hasAgentReadableAttachments || isReadOnlyComposerRequest(trimmed);
    const decision: ComposerDecision = replyToBuilder
      ? { route: "build", answersBuilder: true } : resolveDecisionFor(trimmed);
    const route = decision.route;
    const proposal = route === "agent" && !decision.clarifyBuilderOrProposal ? resolveRelevantProposal(trimmed) : null;
    const proposalReference = proposal?.kind === "resolved" ? proposal.reference : undefined;
    const allowBuild = !restrictBuild && composerAllowsAgentBuild({
      mode: composerMode, text: trimmed, proposalInstruction: proposalReference?.instruction,
    });
    if (parseStopDirective(trimmed)) onStopQueuedBuilds?.();
    // Ett skrivet stopp återkallar oavsett läge och mottagare: i Bygg-läget når
    // texten aldrig agenten, och under ett pågående bygge skickas den inte alls.
    // Varje mening räknas («Det blev fel. Sluta!»): en falsk träff avslutar bara
    // autonomin, vilket är den säkra riktningen. Routningen läser snävare.
    if (
      (route !== "build" && !allowBuild) ||
      hasScopedComposerChangeRestriction(trimmed) ||
      parseStopDirective(trimmed)
    ) {
      revokeOpenClawBuildConsent();
    }
    if (decision.clarifyBuilderOrProposal) {
      setClarification({ chatId, text: trimmed,
        question: "Menar du frågan från byggmotorn eller Alinas förslag? Välj Svara på byggfrågan eller skriv vilken punkt du vill genomföra.",
      });
      return;
    }
    if (route === "blocked") {
      // Samma text som etiketten vid Skicka: vad som hände och vad man kan göra.
      toast(`${describeDecision(decision).hint} Din text finns kvar.`);
      // «Försök igen om en stund» ska gå att göra: fråga health på nytt, så
      // nästa klick på Skicka når agenten om den har kommit tillbaka.
      if (decision.blockReason === "agent-unavailable") agent?.recheckHealth?.();
      return;
    }
    if (trimmed && agent && route === "agent") {
      if (!chatId && (!welcomeConversation || !isBuilderWelcomeScope(useOpenClawStore.getState().scopeKey))) return;
      if (failedUpload) {
        toast.error(failedUpload.error || "Bilagan kunde inte laddas upp.");
        return;
      }
      if (agentStreaming) {
        toast("Alina svarar fortfarande — vänta en stund.");
        return;
      }
      if (proposal?.kind === "clarify") {
        setClarification({ chatId, text: trimmed, question: proposal.message });
        return;
      }
      if (proposalReference && acceptsProposalDirectly && allowBuild) {
        // B9: the message is Alina's point, not the customer's words; the
        // reference grammar lets no free customer text through with it.
        // SM-183: a gate draft of that instruction stands for the box's reply.
        rememberSentBox(trimmed);
        await sendMessagePayload(proposalReference.instruction, {
          userBuild: true, versionId: proposalReference.builderTarget.versionId, agentAuthored: true,
        });
        return;
      }
      setAgentDispatchScope(composerScope);
      const settleAgentDispatch = () =>
        setAgentDispatchScope((current) => current === composerScope ? null : current);
      const dispatchedFill = useOpenClawStore.getState().preparedFill;
      void agent.send(trimmed, {
        allowBuild,
        ...(!chatId ? { allowArming: false } : {}),
        restrictBuild,
        readTask: sourceSelection || hasAgentReadableAttachments ? {
          ...(sourceSelection ? { source: sourceSelection.source } : {}),
          ...(hasAgentReadableAttachments && agentAttachmentIds.length > 0 ? { attachmentIds: agentAttachmentIds } : {}),
          // Samma uppgifter om markeringen som byggmotorn får, utan bildens pixlar.
          ...(inspectPoints.length > 0 ? {
            focusPoints: inspectPoints.map(({ demoUrl, capturedUrl, xPercent, yPercent, viewportWidth,
              viewportHeight, pointSummary, element, clip, source }) => ({
              demoUrl, capturedUrl, xPercent, yPercent, viewportWidth, viewportHeight, pointSummary, element, clip, source,
            })),
          } : {}),
        } : undefined,
        proposalReference,
        // Rutan töms först när turen tas emot, så ett 429 kan säga att allt ligger kvar.
        keepsDraftUntilAccepted: true,
        onDispatchAccepted: () => {
          settleAgentDispatch();
          if (activeComposerScopeRef.current === composerScope) {
            const state = useOpenClawStore.getState();
            if (state.preparedFill === dispatchedFill && latestInput.current.trim() === trimmed) {
              if (dispatchedFill?.target === OPENCLAW_BUILDER_CHAT_TARGET) state.setPreparedFill(null);
              setInput((current) => current.trim() === trimmed ? "" : current);
            }
            if (hasAgentReadableAttachments) {
              setFiles([]);
              clearInspectPoints();
            }
            setSelectedSource((current) => current === sourceSelection ? undefined : current);
            onTurnSent?.();
          }
        },
      }).catch(() => toast("Alina kunde inte ta emot frågan. Din text finns kvar."))
        // Aldrig mottagen (eller klar): utkastet är ett vanligt utkast igen.
        .finally(settleAgentDispatch);
      return;
    }
    if (route !== "build") return;
    if (builderLocked && !canQueueUserBuild) {
      toast("Ett bygge pågår. Vänta tills det är klart, eller ställ en fråga till Alina.");
      return;
    }
    // Det här är användarens eget bygge. En reparation som agenten begärde men
    // som aldrig kom igång har kvar sin väntan; utan det här släppet kunde
    // sammanfattningen efter användarens bygge föra agentens uppdrag vidare.
    const baseMessage =
      trimmed ||
      (hasAuditToken
        ? initialPrompt ||
          (auditHandoff?.domain
            ? `Bygg en förbättrad sajt för ${auditHandoff.domain}`
            : "Bygg en förbättrad sajt utifrån audit")
        : "Use the attached files as visual references for the design.");
    rememberSentBox(trimmed);
    await sendMessagePayload(baseMessage, {
      userBuild: true,
      mayQueue: canQueueUserBuild,
      planMode: continuePlanMode || undefined,
    });
  };

  const handleTextContentReady = async (content: string, filename: string) => {
    const trimmedContent = content.trim();
    if (!trimmedContent) return;
    if (composerMode === "agent" || inputDisabled || builderLocked || activeComposerScopeRef.current !== composerScope) return;
    const baseMessage = `Use the following content from "${filename}" as source text:\n\n${trimmedContent}`;
    await sendMessagePayload(baseMessage, { userBuild: true });
  };

  const handleMediaSelect = (item: {
    id: string;
    url: string;
    filename?: string;
    mimeType?: string;
  }) => {
    setFiles((prev) => {
      if (prev.some((f) => f.url === item.url || f.id === item.id)) {
        return prev;
      }
      return [
        {
          id: item.id,
          url: item.url,
          filename: item.filename || item.url.split("/").pop() || "media",
          mimeType: item.mimeType || "application/octet-stream",
          size: 0,
          status: "success",
          isPublicUrl: true,
        },
        ...prev,
      ];
    });
  };

  const currentDecision = resolveDecisionFor(input.trim());
  const routeDescription = resolveVideoGenerationIntent(input, files)
    ? {
        tone: "agent" as const,
        label: "Skapa video",
        hint: "Välj modell och godkänn priset för videon. En startbild är valfri.",
      }
    : unselectedSourcePageUrl(input, sourceSelection?.source)
    ? { tone: "agent" as const, label: "Läser en webbsida", hint: "Välj det textstycke eller den bild du vill använda." }
    // Utkastet ligger kvar tills byggmotorn tagit emot turen. Under tiden är det
    // ändringen som skickas, inte en ny som väntar på bygget den själv startade.
    : isSending && currentDecision.route === "build"
    ? { tone: "build" as const, label: "Ändring – skickas", hint: "Byggmotorn tar emot ändringen. Rutan töms när den är mottagen." }
    : describeDecision(currentDecision, !input.trim() && !hasComposerAttachments, input.trim());
  // Agenten föll bort (kallstart, omstart): ge en synlig väg att försöka igen
  // i stället för ett besked som bara går att följa genom att ladda om sidan.
  const canRetryAgent = Boolean(input.trim()) && routeDescription.tone === "blocked" &&
    currentDecision.blockReason === "agent-unavailable" && Boolean(agent?.recheckHealth);
  const agentRechecking = agent?.healthStatus === "checking";
  const routeStyle = ROUTE_TONE_STYLE[routeDescription.tone];
  const RouteIcon = routeStyle.icon;

  // Välkomstpanelen (paket F, `welcome-composer-bridge.ts`) visar ett förslag
  // utifrån utkastet och «Skapa första utkastet». Knappen finns bara när
  // Skicka skulle bygga, och den gör exakt samma utskick som Skicka.
  // L5b PR M: «Bekräfta och bygg» starts the same way, from the confirmed revision.
  const welcomeStartRef = useRef<(options?: WelcomeStartOptions) => void>(() => {});
  useEffect(() => {
    welcomeStartRef.current = (options) => void handleSubmit({
      text: input,
      ...(options?.preparation && { preparation: options.preparation }),
    });
  });
  const startFromWelcome = useCallback((options?: WelcomeStartOptions) => welcomeStartRef.current(options), []);
  const welcomeCanStartPrepared = !chatId && !submitDisabled && Boolean(input.trim());
  const welcomeCanStart = welcomeCanStartPrepared && routeDescription.tone === "build";
  // Only an explicit «Bygg direkt» on Fri text may choose a first build instead of
  // the arrow's source reader / question. No URL, hydration or agent can trigger it.
  const canChooseDirect = welcomeCanStartPrepared && !welcomeCanStart && !builderLocked &&
    !parseStopDirective(input.trim()) && !resolveVideoGenerationIntent(input, files);
  const directRef = useRef<() => void>(() => {});
  useEffect(() => {
    directRef.current = () => {
      if (!canChooseDirect || activeComposerScopeRef.current !== composerScope) return;
      rememberSentBox(input.trim());
      void sendMessagePayload(input.trim(), { userBuild: true, planMode: continuePlanMode || undefined });
    };
  });
  const chooseDirect = useCallback(() => directRef.current(), []);
  // The level the start sends (`useCreateChat`: the same canonical tier and label).
  const welcomeTierLabel = selectedModelTier ? MODEL_LABELS[canonicalizeModelId(selectedModelTier) ?? "max"] : null;
  useEffect(() => {
    publishWelcomeComposer(chatId ? null : {
      draft: input,
      start: welcomeCanStart ? startFromWelcome : null,
      startDirect: canChooseDirect ? chooseDirect : null,
      startPrepared: welcomeCanStartPrepared ? startFromWelcome : null,
      tierLabel: welcomeTierLabel,
    });
  }, [chatId, input, welcomeCanStart, welcomeCanStartPrepared, startFromWelcome, welcomeTierLabel, canChooseDirect, chooseDirect]);
  useEffect(() => () => publishWelcomeComposer(null), []);
  // L5c PR N: while the preparation shows Alina's column, her dialogue lives there (one interview, not two).
  const preparationAlinaShown = usePreparationAlinaShown();

  return (
    <div className="border-border bg-background border-t px-3 pt-3 pb-2.5">
      {agentAvailable && !avatarElsewhere ? <SajtagentAvatar key={chatId} /> : null}
      {!chatId && preparationAlinaShown ? (
        <p role="note" data-testid="prep-alina-hint" className="text-muted-foreground mb-2 px-1 text-xs">
          Alina hjälper dig i förberedelsen till höger
        </p>
      ) : null}
      {clarification && clarification.chatId === chatId && clarification.text === input.trim() && (
        <p role="status" className="px-4 py-2 text-sm">{clarification.question}</p>
      )}
      {canAnswerBuilderExplicitly(input) && currentDecision.route !== "build" && (
        <Button type="button" variant="outline" size="sm" className="mb-2"
          disabled={submitDisabled || builderLocked}
          onClick={() => void handleSubmit({ text: input, replyToBuilder: true })}>
          Svara på byggfrågan
        </Button>
      )}
      {followUpBaseInfo && (
        // P19 Steg 3 — basversions-indikator. The composer sends the next
        // follow-up against the currently active version (see
        // `useSendMessage.ts` — `engineBaseVersionId` is populated from
        // `activeVersionId`). Surface that so the user never assumes they
        // are on the preferred usable base. Uses amber since this is an
        // "attention" state, not an error state.
        <div
          role="status"
          aria-live="polite"
          data-testid="followup-base-badge"
          className="mb-2 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200"
        >
          <Layers className="mt-0.5 size-3.5 shrink-0 text-amber-300" aria-hidden="true" />
          {followUpBaseInfo.kind === "rejected-active" ? (
            <p>
              Du redigerar <span className="font-semibold">{followUpBaseInfo.baseLabel}</span>, som inte
              gick att bygga. Nästa meddelande bygger på {followUpBaseInfo.baseLabel} — växla till{" "}
              <span className="font-semibold">{followUpBaseInfo.preferredLabel}</span> om du vill utgå
              från den senaste som fungerade.
            </p>
          ) : (
            <p>
              Du redigerar <span className="font-semibold">{followUpBaseInfo.baseLabel}</span>. Det finns
              en nyare fungerande version (
              <span className="font-semibold">{followUpBaseInfo.preferredLabel}</span>
              ). Nästa meddelande bygger på {followUpBaseInfo.baseLabel} — växla om du vill utgå
              därifrån.
            </p>
          )}
        </div>
      )}
      <PromptInput
        value={input}
        onChange={handleInputChange}
        onSubmit={handleSubmit}
        disabled={inputDisabled}
        allowEmptySubmit={allowEmptySubmit}
        className="border-border/80 bg-card/60 focus-within:border-brand-blue/50 focus-within:ring-brand-blue/10 rounded-[1.25rem] border shadow-[0_8px_30px_-18px_rgba(0,0,0,0.35)] transition-[border-color,box-shadow] focus-within:ring-2"
      >
        {(isFigmaInputOpen || figmaUrl.trim()) && (
          <div className="space-y-2 px-3 pb-2">
            <div className="flex items-center gap-2">
              <Input
                id={figmaInputId}
                aria-label="Figma-länk"
                value={figmaUrl}
                onChange={(event) => setFigmaUrl(event.target.value)}
                placeholder="Figma-länk (delningslänk)"
                autoComplete="url"
                disabled={inputDisabled}
                className="h-8 min-w-0 flex-1"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8"
                onClick={() => {
                  setFigmaUrl("");
                  setFigmaInputOpen(false);
                }}
                disabled={inputDisabled}
              >
                Rensa
              </Button>
            </div>
            {figmaPreviewLoading && (
              <div className="text-muted-foreground text-xs">Hämtar Figma-preview...</div>
            )}
            {figmaPreviewError && <div className="text-xs text-red-500">{figmaPreviewError}</div>}
            {figmaPreviewUnavailable && (
              <div className="text-muted-foreground text-[11px]">
                Förhandsbild är inte aktiverad. Länken skickas ändå med som designreferens.
              </div>
            )}
            {figmaPreviewUrl && (
              <div className="border-border bg-muted/30 flex items-center gap-3 rounded-md border p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={figmaPreviewUrl}
                  alt={figmaPreviewName || "Förhandsbild från Figma"}
                  className="h-14 w-20 rounded-sm object-cover"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-muted-foreground text-xs">Förhandsbild från Figma</p>
                  {figmaPreviewName && (
                    <p className="text-foreground truncate text-xs">{figmaPreviewName}</p>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => window.open(figmaPreviewUrl, "_blank", "noopener,noreferrer")}
                >
                  Öppna
                </Button>
              </div>
            )}
          </div>
        )}
        {!chatId && auditHandoff && (
          <div className="flex flex-wrap items-center gap-2 px-3 pb-2">
            <div
              className="border-border bg-muted text-foreground inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-[11px] font-medium"
              title={auditHandoff.domain ? `Audit: ${auditHandoff.domain}` : "Audit"}
            >
              <Globe className="size-3.5" aria-hidden="true" />
              <span>{auditHandoff.domain || "Audit"}</span>
            </div>
          </div>
        )}
        {inspectPoints.length > 0 && (
          <div className="space-y-1 px-3 pb-2">
            <div className="text-muted-foreground text-[11px]">Markerade punkter från preview</div>
            <div className="flex flex-wrap items-center gap-2">
              {inspectPoints.map((point, index) => (
                <div key={point.id} className="group relative">
                  <button
                    type="button"
                    className="border-border bg-muted text-foreground hover:bg-accent inline-flex h-7 min-w-7 items-center justify-center rounded-full border px-2 text-[11px] font-semibold"
                    title={`Punkt ${index + 1}: x ${point.xPercent.toFixed(1)}% y ${point.yPercent.toFixed(1)}%`}
                  >
                    {index + 1}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemoveInspectPoint(point.id)}
                    className="absolute -top-1 -right-1 rounded-full bg-zinc-900 p-0.5 text-zinc-400 opacity-0 transition-opacity group-hover:opacity-100 hover:text-white"
                    title="Ta bort punkt"
                  >
                    <X className="size-3" />
                  </button>
                  <div className="border-border bg-popover text-popover-foreground pointer-events-none absolute bottom-9 left-0 z-30 hidden w-56 rounded-md border p-2 shadow-lg group-hover:block">
                    <div className="text-xs font-medium">Punkt {index + 1}</div>
                    <div className="text-muted-foreground text-[11px]">
                      x {point.xPercent.toFixed(1)}% • y {point.yPercent.toFixed(1)}%
                    </div>
                    {point.pointSummary && (
                      <div className="text-muted-foreground mt-1 line-clamp-3 text-[11px]">
                        {point.pointSummary}
                      </div>
                    )}
                    {point.element?.nearestHeading && (
                      <div className="text-muted-foreground mt-1 text-[11px]">
                        Rubrik: {point.element.nearestHeading}
                      </div>
                    )}
                    {point.element?.selector && (
                      <div className="mt-1 line-clamp-2 font-mono text-[10px] text-zinc-400">
                        {point.element.selector}
                      </div>
                    )}
                    {point.capturedUrl && point.capturedUrl !== point.demoUrl && (
                      <div className="text-muted-foreground mt-1 line-clamp-2 text-[10px]">
                        URL: {point.capturedUrl}
                      </div>
                    )}
                    {point.previewDataUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={point.previewDataUrl}
                        alt={`Förhandsbild, punkt ${index + 1}`}
                        className="mt-1 h-24 w-full rounded object-cover"
                      />
                    )}
                    {point.uploading && (
                      <div className="text-muted-foreground mt-1 text-[11px]">
                        Laddar upp punktbild...
                      </div>
                    )}
                    {point.uploadError && (
                      <div className="mt-1 text-[11px] text-red-500">{point.uploadError}</div>
                    )}
                    {!point.uploading && !point.uploadError && (
                      <div className="text-muted-foreground mt-1 text-[11px]">
                        Lägger med koordinater{point.filename ? ` + ${point.filename}` : ""} i nästa
                        meddelande.
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
        <PromptInputBody className="flex-col items-stretch gap-2 px-3.5 pt-3 pb-1">
          {sourceSelection && (
            <div className="border-border/70 bg-muted/40 flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs">
              <Globe className="text-muted-foreground size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate" title={sourceSelection.source.url}>
                Vald källa {sourceSelection.source.url}
              </span>
              <button type="button" className="text-muted-foreground hover:text-foreground shrink-0 underline underline-offset-2" onClick={() => {
                if (sourceSelection.imageId) setFiles((current) => current.filter((file) => file.id !== sourceSelection.imageId));
                setSelectedSource(undefined);
              }}>Ta bort källan</button>
            </div>
          )}
          {carriedSourceImages.map((image) => (
            <div key={image.url} className="border-border/70 bg-muted/40 flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs">
              <ImageIcon className="text-muted-foreground size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate" title={image.alt || image.originalUrl}>
                Sparad bild från {sourcePageHost(image.pageUrl)}{image.chosenForBuild ? " följer med nästa bygge" : ""}
              </span>
              <label className="text-muted-foreground hover:text-foreground flex shrink-0 items-center gap-1">
                <input type="checkbox" checked={Boolean(image.chosenForBuild)}
                  onChange={(event) => useOpenClawStore.getState().chooseCarriedSourceImage(image.url, event.target.checked)} />
                Använd i nästa bygge
              </label>
              <a className="text-muted-foreground hover:text-foreground shrink-0 underline underline-offset-2"
                href={image.url} target="_blank" rel="noopener noreferrer">Visa</a>
              <button type="button" className="text-muted-foreground hover:text-foreground shrink-0 underline underline-offset-2"
                onClick={() => useOpenClawStore.getState().dropCarriedSourceImages([image.url])}>Ta bort bilden</button>
            </div>
          ))}
          <PromptInputTextarea
            data-openclaw-text-target="builder.chat.primary"
            data-openclaw-text-label="Builderns huvudprompt"
            placeholder={
              chatId
                ? agentAvailable
                  ? "Fråga eller beskriv en ändring…"
                  : "Beskriv en ändring…"
                : "Beskriv vad du vill bygga…"
            }
            aria-label={chatId ? "Skriv en uppdatering" : "Beskriv vad du vill bygga"}
            autoComplete="off"
            disabled={inputDisabled}
            minRows={2}
            maxRows={8}
            aria-busy={agentDispatchPending || undefined}
            className={cn(
              "text-foreground placeholder:text-muted-foreground/70 border-0 px-0.5 py-0.5 text-[15px] leading-6 shadow-none transition-opacity focus-visible:ring-0",
              agentDispatchPending && "opacity-50",
            )}
          />
        </PromptInputBody>
        <PromptInputFooter className="flex-col items-stretch gap-2 border-t-0 px-2.5 pt-1 pb-2.5">
          {showPreparingPrompt && (
            <div className="text-muted-foreground flex items-center gap-2 px-1 text-xs">
              <Loader2 className="size-3.5 animate-spin" />
              {initBriefStatus ?? "Förbereder prompt..."}
            </div>
          )}
          {/* Underlag som håller på att väljas: en webbsida att läsa. Syns bara
              medan den är öppen; plusknappens meny öppnar den. */}
          <SourcePagePanel
            ref={sourcePagePanel}
            // Egen nyckel: röstinspelaren byter också nyckel per chatt.
            key={`source:${chatId ?? "new-chat"}`}
            variant="composer"
            chatId={chatId}
            projectId={projectId}
            disabled={inputDisabled || hasUploading}
            importImage={mediaEnabled}
            onUse={(source, image) => {
              if (sourceSelection?.imageId) setFiles((current) => current.filter((file) => file.id !== sourceSelection.imageId));
              // En ny kopia av samma bild ersätter den som väntar, så bygget inte får bilden två gånger.
              if (source.image?.saved) {
                useOpenClawStore.getState().dropCarriedSourceImages(
                  carriedSourceImages.filter((carried) => carried.originalUrl === source.image?.url).map((carried) => carried.url),
                );
              }
              setSelectedSource({ chatId, source, imageId: image?.id });
              if (image) handleMediaSelect(image);
            }}
          />
          <div
            id={toolsRowId}
            role="group"
            aria-label="Fler verktyg"
            hidden={!toolsOpen}
            className={cn(
              "border-border/60 bg-muted/30 flex-wrap items-center gap-1.5 rounded-xl border p-1.5",
              toolsOpen ? "flex" : "hidden",
            )}
            data-testid="composer-tools"
          >
            {/* "Avancerat"-popovern togs bort 2026-07-31; sedan 2026-11-11
                ligger Plan och de andra sekundära verktygen i den här raden,
                som «Verktyg» fäller ut. Underlag (filer, media, text/PDF,
                webbsida, Figma) ligger sedan H29 bakom plusknappen. */}
            <button
              type="button"
              onClick={() => void handlePlanRequest()}
              disabled={inputDisabled || builderLocked || !input.trim()}
              className={COMPOSER_TOOL_BUTTON}
              title="Gör en plan eller PRD innan kod"
            >
              <FileText className="size-3" />
              Plan
            </button>
            <button
              type="button"
              onClick={() => void handlePromptAssist()}
              disabled={inputDisabled || promptAssistBusy || !input.trim()}
              className={COMPOSER_TOOL_BUTTON}
              title="Rätta och strukturera utkastet utan att skicka"
            >
              {promptAssistBusy ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Sparkles className="size-3" />
              )}
              Förbättra texten
            </button>
            {previewModes ? (
              <button
                type="button"
                onClick={previewModes.onToggleComposer}
                disabled={previewModes.composerDisabled}
                aria-pressed={previewModes.composerOpen}
                aria-label={previewModes.composerOpen ? "Stäng block" : "Lägg till block"}
                title="Lägg till färdiga block och innehåll i previewen"
                className={cn(
                  COMPOSER_TOOL_BUTTON,
                  // Av/på bärs av färg och aria-pressed; öppet läge byter också
                  // ikon så läget syns på en skärmdump.
                  previewModes.composerOpen &&
                    "border-violet-500/60 bg-violet-500/15 text-violet-950 hover:bg-violet-500/20 dark:bg-violet-900/50 dark:text-violet-100",
                )}
              >
                {previewModes.composerOpen ? (
                  <X className="size-3" aria-hidden="true" />
                ) : (
                  <LayoutTemplate className="size-3" aria-hidden="true" />
                )}
                Block
              </button>
            ) : null}
            <VoiceRecorder
              key={chatId ?? "new-chat"}
              compact
              disabled={inputDisabled}
              onRecordingChange={handleRecordingChange}
              onTranscript={(text) => setInput((prev) => (prev ? `${prev} ${text}` : text))}
            />
            {selectedModelTier && onSelectedModelTierChange && !modelTierElsewhere ? (
              <ModelTierSlider
                value={selectedModelTier}
                onChange={onSelectedModelTierChange}
                disabled={inputDisabled}
              />
            ) : null}
          </div>
          {/* En rad: lägg till, markera, verktyg, läge och Skicka. Allt sekundärt
              ligger bakom plusknappen och «Verktyg», så raden håller på 390 px. */}
          <div className="flex flex-wrap items-center gap-1.5 max-sm:gap-1">
            <PromptInputTools className="flex-wrap items-center gap-1.5 max-sm:gap-1">
              {mediaEnabled && (
                <FileUploadZone
                  ref={fileUploadZone}
                  projectId={projectId ?? null}
                  files={files}
                  onFilesChange={(nextFiles) => {
                    if (activeComposerScopeRef.current === composerScope) setFiles(nextFiles);
                  }}
                  disabled={inputDisabled}
                  compact
                  iconOnly
                  hideAddButton
                />
              )}
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    disabled={inputDisabled}
                    aria-label="Lägg till underlag"
                    title={mediaEnabled
                      ? "Lägg till filer, något ur mediebiblioteket, text eller PDF, en webbsida eller en Figma-länk, eller skapa media"
                      : "Lägg till en webbsida eller en Figma-länk"}
                    className={cn(COMPOSER_ICON_BUTTON, "data-[state=open]:border-primary/50 data-[state=open]:bg-primary/10 data-[state=open]:text-foreground")}
                  >
                    <Plus className="size-4" aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  side="top"
                  align="start"
                  className="w-72 max-w-[calc(100vw-2rem)]"
                  onCloseAutoFocus={(event) => {
                    const target = attachMenuFocus.current;
                    attachMenuFocus.current = null;
                    if (!target) return;
                    event.preventDefault();
                    if (target === "figma") requestAnimationFrame(() => document.getElementById(figmaInputId)?.focus());
                  }}
                >
                  <DropdownMenuLabel className="text-muted-foreground text-[11px] font-medium">
                    Lägg till underlag
                  </DropdownMenuLabel>
                  {mediaEnabled ? (
                    <>
                      <DropdownMenuItem
                        className={ATTACH_MENU_ITEM}
                        disabled={files.length >= MAX_UPLOAD_FILES}
                        onSelect={() => fileUploadZone.current?.openPicker()}
                      >
                        <Paperclip aria-hidden="true" />
                        <span className="grid">
                          Ladda upp filer
                          <span className="text-muted-foreground text-[11px]">
                            {files.length >= MAX_UPLOAD_FILES
                              ? `Högst ${MAX_UPLOAD_FILES} bilagor åt gången`
                              : "Bild, video, PDF eller text, högst 4 MB"}
                          </span>
                        </span>
                      </DropdownMenuItem>
                      <DropdownMenuItem className={ATTACH_MENU_ITEM} onSelect={() => setIsMediaDrawerOpen(true)}>
                        <Images aria-hidden="true" />
                        <span className="grid">
                          Från mediebiblioteket
                          <span className="text-muted-foreground text-[11px]">Bilder och videor du redan har laddat upp</span>
                        </span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className={ATTACH_MENU_ITEM}
                        disabled={builderLocked || composerMode === "agent"}
                        onSelect={() => setIsTextUploaderOpen(true)}
                      >
                        <FileText aria-hidden="true" />
                        <span className="grid">
                          Text eller PDF till bygget
                          <span className="text-muted-foreground text-[11px]">
                            {composerMode === "agent"
                              ? "Byt till Auto eller Bygg för att bygga med texten"
                              : builderLocked
                                ? "Går när bygget som pågår är klart"
                                : "Texten blir underlag för ett nytt bygge"}
                          </span>
                        </span>
                      </DropdownMenuItem>
                    </>
                  ) : null}
                  <DropdownMenuItem
                    className={ATTACH_MENU_ITEM}
                    disabled={hasUploading}
                    onSelect={() => {
                      attachMenuFocus.current = "source";
                      sourcePagePanel.current?.open();
                    }}
                  >
                    <Globe aria-hidden="true" />
                    <span className="grid">
                      Läs en webbsida
                      <span className="text-muted-foreground text-[11px]">Hämta ett textstycke eller en bild från en adress</span>
                    </span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className={ATTACH_MENU_ITEM}
                    onSelect={() => {
                      attachMenuFocus.current = "figma";
                      setFigmaInputOpen(true);
                    }}
                  >
                    <Figma aria-hidden="true" />
                    <span className="grid">
                      Figma-länk
                      <span className="text-muted-foreground text-[11px]">En design att bygga efter</span>
                    </span>
                  </DropdownMenuItem>
                  {/* H29 B: video och bild på ett ställe. Priset visas och
                      godkänns i panelen före beställningen, som förut. */}
                  {mediaEnabled && (projectId || chatId) ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className={ATTACH_MENU_ITEM}
                        disabled={Boolean(activeVideoDraft)}
                        onSelect={() =>
                          setVideoDraft({ scope: videoScope, id: crypto.randomUUID(), intent: { prompt: "", insert: false } })
                        }
                      >
                        <Clapperboard aria-hidden="true" />
                        <span className="grid">
                          Skapa media
                          <span className="text-muted-foreground text-[11px]">
                            {activeVideoDraft ? "Skapa media är redan öppen nedanför" : "Video eller bild till sajten, med pris före beställning"}
                          </span>
                        </span>
                      </DropdownMenuItem>
                    </>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
              {previewModes?.inspectAvailable ? (
                <button
                  type="button"
                  onClick={previewModes.onToggleInspect}
                  disabled={previewModes.inspectDisabled}
                  aria-pressed={previewModes.inspectOpen}
                  aria-label={
                    previewModes.inspectOpen ? "Sluta markera element" : "Markera element"
                  }
                  title="Klicka på något i previewen för att ändra text, byta bild, ta bort det eller skicka det till chatten"
                  className={cn(
                    COMPOSER_ICON_BUTTON,
                    previewModes.inspectOpen &&
                      "border-emerald-600/70 bg-emerald-500/15 text-emerald-950 hover:bg-emerald-500/20 dark:border-emerald-400/60 dark:bg-emerald-900/60 dark:text-emerald-100",
                  )}
                >
                  {previewModes.inspectOpen ? (
                    <SearchX className="size-4" aria-hidden="true" />
                  ) : (
                    <MousePointerClick className="size-4" aria-hidden="true" />
                  )}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setToolsOpen((open) => !open)}
                aria-expanded={toolsOpen}
                aria-controls={toolsRowId}
                title={
                  isRecordingVoice && !toolsOpen
                    ? "Röstinspelning pågår"
                    : previewModeActive && !toolsOpen
                      ? "Ett verktyg är på i förhandsvisningen"
                      : modelTierElsewhere || !selectedModelTier
                        ? "Verktyg: plan, förbättra texten, block och röst"
                        : "Verktyg: plan, förbättra texten, block, röst och modell"
                }
                className={cn(
                  COMPOSER_ICON_BUTTON,
                  "relative",
                  // Öppet läge i builderns tonade aktiva stil (samma som
                  // lägesväljaren), inte temats gröna accent.
                  toolsOpen && "border-primary/50 bg-primary/10 text-foreground hover:bg-primary/15",
                )}
              >
                <SlidersHorizontal className="size-4" aria-hidden="true" />
                {/* Namnet bärs av text, så «Röstinspelning pågår» nedan läses med. */}
                <span className="sr-only">Verktyg</span>
                {hiddenToolActive ? (
                  <span
                    className={cn(
                      "absolute -top-0.5 -right-0.5 size-2 rounded-full",
                      isRecordingVoice ? "bg-red-500 motion-safe:animate-pulse" : "bg-primary",
                    )}
                    aria-hidden="true"
                    data-testid="composer-tools-active-dot"
                  />
                ) : null}
                {isRecordingVoice && !toolsOpen ? (
                  <span className="sr-only">Röstinspelning pågår</span>
                ) : null}
              </button>
              {onComposerModeChange && (chatId || agentConfigured) ? (
                <ComposerModeSwitch
                  value={composerMode}
                  onChange={onComposerModeChange}
                  agentConfigured={agentConfigured}
                  buildLocked={builderLocked}
                />
              ) : null}
            </PromptInputTools>
            {/* Ett blockerat utskick ska se avstängt ut. Enter i textrutan
                ger fortfarande beskedet om vad man kan göra. */}
            <PromptInputSubmit
              className="focus-visible:ring-brand-blue/50 focus-visible:ring-offset-background ml-auto inline-flex size-9 shrink-0 items-center justify-center rounded-full p-0 shadow-sm focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none max-sm:size-11"
              data-openclaw-send-target="builder.chat.primary"
              aria-label="Skicka"
              aria-describedby={routeLabelId}
              disabled={submitDisabled || routeDescription.tone === "blocked" ||
                Boolean(failedUpload && routeDescription.tone === "agent")}
            >
              {isSending || agentDispatchPending
                ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                : <ArrowUp className="size-4" aria-hidden="true" />}
            </PromptInputSubmit>
          </div>
        </PromptInputFooter>
      </PromptInput>

      {/* Under rutan: vad Skicka gör just nu. Etiketten läser samma beslut som
          utskicket i handleSubmit (UX-07), och lägesväljaren ovanför ändrar det. */}
      <div className="mt-1.5 flex flex-wrap items-start justify-between gap-x-3 gap-y-1 px-1.5">
        <div
          id={routeLabelId}
          className={cn("flex min-w-0 flex-col gap-0.5 text-[11.5px] leading-4", routeStyle.text)}
          data-testid="composer-route-hint"
          data-route-tone={routeDescription.tone}
          aria-live="polite"
          aria-atomic="true"
          title={routeDescription.hint}
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <RouteIcon className={cn("size-3.5 shrink-0", routeStyle.iconClass)} aria-hidden="true" />
            {routeDescription.label}
          </span>
          {routeDescription.tone === "blocked" ? (
            <span className="text-muted-foreground font-normal">{routeDescription.hint}</span>
          ) : (
            <span className="sr-only">{routeDescription.hint}</span>
          )}
          {canRetryAgent ? (
            <button
              type="button"
              onClick={() => agent?.recheckHealth?.()}
              disabled={agentRechecking}
              className="border-border/70 text-foreground hover:bg-muted focus-visible:ring-ring mt-0.5 inline-flex h-6 w-fit items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:opacity-60"
            >
              {agentRechecking ? (
                <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : null}
              {agentRechecking ? "Kontrollerar…" : "Försök igen"}
            </button>
          ) : null}
        </div>
        {agentStreaming && agent ? (
          <div
            className="text-muted-foreground ml-auto inline-flex shrink-0 items-center gap-2 text-[11.5px] leading-4"
            data-testid="composer-agent-streaming"
            aria-live="polite"
          >
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              Alina svarar…
            </span>
            <button
              type="button"
              onClick={agent.stop}
              className="border-border/70 text-foreground hover:bg-muted focus-visible:ring-ring inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none"
              aria-label="Stoppa Alina"
            >
              <Square className="size-2.5" aria-hidden="true" />
              Stoppa
            </button>
          </div>
        ) : routeDescription.tone !== "blocked" ? (
          <span className="text-muted-foreground/70 ml-auto hidden shrink-0 text-[11px] leading-4 sm:inline" aria-hidden="true">
            Enter skickar
          </span>
        ) : null}
      </div>

      {activeVideoDraft && (
        <VideoGenerationPanel key={activeVideoDraft.id} projectId={projectId ?? undefined} chatId={chatId}
          requestId={activeVideoDraft.id} intent={activeVideoDraft.intent} onClose={() => setVideoDraft(undefined)} />
      )}

      {mediaEnabled && (
        <MediaDrawer
          isOpen={isMediaDrawerOpen}
          projectId={projectId ?? undefined}
          onClose={() => setIsMediaDrawerOpen(false)}
          onFileSelect={handleMediaSelect}
        />
      )}

      {mediaEnabled && (
        <TextUploader
          isOpen={isTextUploaderOpen}
          projectId={projectId}
          onClose={() => setIsTextUploaderOpen(false)}
          onContentReady={handleTextContentReady}
          disabled={inputDisabled || builderLocked || composerMode === "agent"}
        />
      )}
    </div>
  );
}
