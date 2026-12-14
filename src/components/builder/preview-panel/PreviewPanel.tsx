"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { buildFileTree } from "@/lib/builder/file-tree";
import { isBuilderInspectorEnabled } from "@/lib/builder/inspector-feature";
import {
  INSPECT_BRIDGE_QUERY_PARAM,
  isInspectBridgeEnabled,
} from "@/lib/builder/inspect-bridge-feature";
import { reportPreviewClientError } from "@/lib/builder/preview-client-error-report";
import type { PlacementSelectEventDetail } from "@/lib/builder/inspect-events";
import { resolveHomePageFilePath } from "@/lib/builder/home-page-path";
import type {
  ShadcnInsertSelection,
  ShadcnPlacementPickResult,
} from "@/lib/builder/shadcn-insert";
import type { FileNode } from "@/lib/builder/types";
import { buildJsxElementRegistry, type RegistryMatch } from "@/lib/builder/jsx-element-registry";
import { PreviewPanelEmptyState } from "./PreviewPanelEmptyState";
import { closePreparationSession } from "@/lib/builder/preparation/preparation-session";
import { PreviewPanelSurface } from "./runtime/PreviewPanelSurface";
import { describeGenerationPill } from "./runtime/PreviewGenerationOverlay";
import { describePreviewVersionIndicator } from "./runtime/preview-version-indicator";
import type { PreviewDevice } from "./runtime/preview-device";
import {
  PREVIEW_STARTING_RESTART_HINT_MS,
  useStalledFlag,
} from "./runtime/useStalledFlag";
import {
  clearPreviewVisibleVersion,
  setPreviewVisibleVersion,
} from "@/lib/builder/preview-visible-version";
import type { PreviewIssuePayload } from "./runtime/iframe-diagnostics";
import { fetchChatVersionFilesJson } from "./code/chat-version-files-fetch";
import { usePreviewHeartbeat } from "./runtime/usePreviewHeartbeat";
import { usePreviewIframe } from "./runtime/usePreviewIframe";
import { usePreviewRouteBridge } from "./runtime/usePreviewRouteBridge";
import { usePreviewPanelCodeDrafts } from "./code/usePreviewPanelCodeDrafts";
import { usePreviewPanelInspectCapture } from "./inspect/usePreviewPanelInspectCapture";
import {
  isInspectorMapIdentityReady,
  usePreviewPanelInspectMapPlacement,
} from "./inspect/usePreviewPanelInspectMapPlacement";
import {
  bridgePickLocation,
  usePreviewInspectBridge,
  type BridgePick,
  type BridgeRect,
  type BridgeRegion,
} from "./inspect/usePreviewInspectBridge";
import { classifyInspectedElement } from "@/lib/builder/inspect-element-actions";
import { flattenSourceFiles, judgeElementRepetition } from "@/lib/builder/element-repetition";
import { usePreviewPanelCodeFiles } from "./code/usePreviewPanelCodeFiles";
import { usePreviewPanelPreviewRoutes } from "./pages/usePreviewPanelPreviewRoutes";
import { publishPreviewPageNavigator } from "./pages/preview-page-navigator";
import { publishPreviewPlacementPicker } from "./composer/preview-placement-picker";
import { usePreviewPanelComposerActions } from "./composer/usePreviewPanelComposerActions";
import { usePreviewPanelPageActions } from "./pages/usePreviewPanelPageActions";
import { usePreviewPanelInspectorActions } from "./inspect/usePreviewPanelInspectorActions";
import type {
  InspectEngine,
  PreviewPanelProps,
} from "./preview-panel-types";
import type {
  InspectMenuState,
  InspectRegionState,
} from "./inspect/preview-panel-inspect-types";
import { usePreviewSurfaceMode } from "./usePreviewSurfaceMode";
import {
  buildExternalRoutePreviewUrl,
  buildOwnEngineRoutePreviewUrl,
  extractTier2AppRoute,
} from "./pages/preview-route-helpers";
import { findFileNodeByPath } from "./code/code-file-tree-utils";
import { useIntegrationStatus } from "@/lib/hooks/useIntegrationStatus";
import { isCompatibilityShimPreviewUrl } from "@/lib/gen/preview/legacy/compatibility-shim";
import { isTier2LivePreviewUrl } from "@/lib/gen/preview/preview-url-classifier";
import { describePreviewDiagnosticCode, previewRunbookLinesForCode } from "@/lib/gen/preview/diagnostics";

// Host-only query mirrored by preview-host/src/runtime/preview-proxy.js. It is
// added only to the embedded tier-2 URL and stripped before generated app code.
const PREVIEW_VIEWER_QUERY_PARAM = "__sm_viewer";
const PREVIEW_REFRESH_QUERY_PARAM = "__sm_refresh";

/**
 * Preview panel facade. Own-engine/tier-2 preview surface that composes
 * composer-, page- and inspector-actions plus the surface/overlays module.
 * Public export surface is unchanged (`export function PreviewPanel`).
 */
export function PreviewPanel({
  studioDevice,
  chatId,
  mediaProjectId,
  versionId,
  designTheme,
  onDesignThemeChange,
  themeLocked = false,
  previewUrl,
  onNavigatePreviewUrl,
  isLoading: externalLoading = false,
  isGenerating = false,
  onFixPreview,
  versionlessAborted = false,
  chatHasNoVersion = false,
  onRestartGeneration,
  templateInitError = null,
  onRetryTemplateInit,
  hasPrefilledPrompt = false,
  isOpeningChat = false,
  preparationEntry = null,
  refreshToken,
  onFilesSaved,
  imageGenerationsEnabled = true,
  imageGenerationsSupported = true,
  isBlobConfigured = false,
  awaitingInput = false,
  awaitingInputQuestion = null,
  awaitingInputOptions = [],
  awaitingPlanApproval = false,
  previewBuildError = null,
  previewProdBuild = null,
  previewPending = false,
  activePreviewSessionId = null,
  activePreviewLifecycleToken,
  previewLifecycle,
  activeVersionStatus = null,
  activeVersionSummary = null,
  activeVersionPromotedAt = null,
  activeVersionIsLatest = true,
  activeVersionNumber = null,
  activeVersionRepairPassIndex = 0,
  versionMismatchPayload = null,
  onPreviewSessionSuspect,
  onPreviewSessionRotated,
  onForcePreviewResync,
  placementMode = false,
  pendingPlacementItem = null,
  onPlacementComplete,
  onShadcnItemInsert,
  lifecycleStage = null,
  surface: surfaceProp,
}: PreviewPanelProps) {
  const inspectorEnabled = isBuilderInspectorEnabled();
  const canShowCode = Boolean(chatId && versionId);
  // Lägena ägs normalt av builderskalet (kontrollerna sitter i chatpanelen och
  // headern). Den lokala ägaren finns kvar för isolerad rendering av panelen.
  const localSurface = usePreviewSurfaceMode({ previewUrl, canShowCode, inspectorEnabled });
  const surface = surfaceProp ?? localSurface;
  const {
    composerMode,
    setComposerMode,
    inspectMode,
    setInspectMode,
    viewMode,
    setViewMode,
    runViewSwitch,
  } = surface;
  const isCodeView = viewMode !== "preview";
  const {
    files,
    setFiles,
    selectedPath,
    setSelectedPath,
    filesLoading,
    filesError,
    saveSelectedFileContent,
  } = usePreviewPanelCodeFiles({
    isCodeView,
    chatId,
    versionId,
    refreshToken,
    onFilesSaved,
  });
  const { previewRoutes, previewRoutesLoading } = usePreviewPanelPreviewRoutes(
    chatId,
    versionId,
    refreshToken,
  );
  const selectedFile = useMemo(() => {
    if (!selectedPath) return null;
    return findFileNodeByPath(files, selectedPath);
  }, [files, selectedPath]);

  const codeDrafts = usePreviewPanelCodeDrafts({ selectedFile, saveSelectedFileContent, draftScope: chatId });

  const [selectedRegistryId, setSelectedRegistryId] = useState<string | null>(null);
  const [selectedRegistryLine, setSelectedRegistryLine] = useState<number | null>(null);
  const { integrationStatus, integrationError } = useIntegrationStatus(previewUrl);
  const bridgeEnabled = inspectorEnabled && isInspectBridgeEnabled();
  const [inspectEngine, setInspectEngine] = useState<InspectEngine>(
    bridgeEnabled ? "bridge" : "map",
  );
  // Bara en automatisk nedfällning får återhämtas. Ett manuellt motorval (map/
  // ai/playwright i inspektorpanelen) ska inte ryckas tillbaka av ett sent `ready`.
  const autoFellBackFromBridgeRef = useRef(false);
  const selectInspectEngine = useCallback(
    (engine: InspectEngine) => {
      // Ett klick på den redan valda motorn är inget val — hade det räknats
      // skulle en felklick på Map släcka återhämtningen och lämna inspektorn
      // död i prod, där kartan är 503.
      if (engine !== inspectEngine) autoFellBackFromBridgeRef.current = false;
      setInspectEngine(engine);
    },
    [inspectEngine],
  );
  // Klick-väg från Bläddra/Beskriv: aktivera befintligt placeringsläge (overlay +
  // toast) i stället för att skicka utan ankare. Shell-ägda placementMode-props
  // förblir externa; detta är den lokala pickern som kopplar Add-panelen.
  const [shadcnPlacementPickItem, setShadcnPlacementPickItem] = useState<{
    title: string;
    description?: string | null;
  } | null>(null);
  const shadcnPlacementPickResolverRef = useRef<
    ((value: ShadcnPlacementPickResult) => void) | null
  >(null);
  const [inspectStatus, setInspectStatus] = useState<string | null>(null);
  const [lastCodeMatch, setLastCodeMatch] = useState<RegistryMatch | null>(null);
  const [inspectMenu, setInspectMenu] = useState<InspectMenuState | null>(null);
  const [inspectRegion, setInspectRegion] = useState<InspectRegionState | null>(null);
  const [regionImagePending, setRegionImagePending] = useState(false);
  const [inspectEditBusy, setInspectEditBusy] = useState(false);
  const [inspectEditError, setInspectEditError] = useState<string | null>(null);
  // Synkron spärr: `inspectEditBusy` hinner inte uppdateras innan ett andra
  // klick i samma tick, och två parallella snabbändringar skulle grena
  // versionshistoriken.
  const inspectEditInFlightRef = useRef(false);
  const [lastAiCostDisplay, setLastAiCostDisplay] = useState<string | null>(null);
  const [totalAiCostUsd, setTotalAiCostUsd] = useState(0);
  const codeScrollRef = useRef<HTMLDivElement | null>(null);
  const elementRegistryRef = useRef<ReturnType<typeof buildJsxElementRegistry>>([]);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  // F1-shim telemetry sink. The legacy compatibility-shim path is no longer
  // minted by the API, but `usePreviewIframe` still references this callback
  // inside `if (isOwnEnginePreview)` guards for type compatibility.
  const reportOwnEngineRenderFailure = useCallback((_payload: PreviewIssuePayload) => {}, []);

  const buildPreviewSrc = useCallback((url: string, token?: number) => {
    let src = url;
    if (token) {
      const separator = src.includes("?") ? "&" : "?";
      // Tier-2 cache busting is host metadata, not generated-app input. Keep
      // the legacy `t` contract only for the compatibility renderer; the
      // preview host strips its reserved name before SSR and browser bootstrap.
      const refreshParam = isTier2LivePreviewUrl(url)
        ? PREVIEW_REFRESH_QUERY_PARAM
        : "t";
      src = `${src}${separator}${refreshParam}=${token}`;
    }
    return src;
  }, []);

  // Bridge-opt-in decorator: appends `?inspect=1` for own-engine/tier-2 previews
  // when the bridge flag is on. Shared by the rendered previewSrc AND the
  // imperative iframe.src writes (refresh / route-nav) so the bridge script keeps
  // getting injected after a reload instead of silently dropping out of bridge mode.
  const withInspectParam = useCallback(
    (src: string, url: string | null) => {
      if (!bridgeEnabled || !url) return src;
      if (!isCompatibilityShimPreviewUrl(url) && !isTier2LivePreviewUrl(url)) return src;
      const separator = src.includes("?") ? "&" : "?";
      return `${src}${separator}${INSPECT_BRIDGE_QUERY_PARAM}=1`;
    },
    [bridgeEnabled],
  );

  const isOwnEnginePreview = useMemo(() => {
    if (!previewUrl) return false;
    return isCompatibilityShimPreviewUrl(previewUrl);
  }, [previewUrl]);

  const {
    iframeLoading,
    setIframeLoading,
    iframeError,
    setIframeError,
    iframeErrorMessage,
    setIframeErrorMessage,
    iframeDiagnosticCode,
    setIframeDiagnosticCode,
    tier2ReadyGaveUp,
    clearPreviewReadyTimer,
    handleIframeLoad,
    reloadControlledPreview,
  } = usePreviewIframe({
    previewUrl,
    refreshToken,
    chatId,
    versionId,
    activePreviewSessionId,
    activePreviewLifecycleToken,
    isOwnEnginePreview,
    onPreviewSessionSuspect,
    onPreviewSessionRotated,
    reportOwnEngineRenderFailure,
    iframeRef,
  });
  const hasVersionMismatch = Boolean(versionMismatchPayload);
  // Dator/Mobil (V-20, 2026-11-11). Bara en bredd på ramen: samma iframe,
  // ingen omladdning och ingen ny session.
  const [previewDevice, setPreviewDevice] = useState<PreviewDevice>("desktop");
  // Counts iframe loads so a route report from a replaced document expires.
  const [frameLoadCount, setFrameLoadCount] = useState(0);
  const handleFrameLoad = useCallback(() => {
    setFrameLoadCount((count) => count + 1);
    handleIframeLoad();
  }, [handleIframeLoad]);
  // Kartan och request-payloaden måste ha samma sanning: `!session` är bara
  // compat-shim/own-engine. En tier-2-preview utan hydrerad tuple får inte
  // passera — annars går en tom identitet iväg och routen 400:ar staleIdentity.
  const hasHydratedLifecycle = isInspectorMapIdentityReady({
    previewUrl,
    chatId,
    versionId,
    previewSessionId: activePreviewSessionId,
    lifecycleToken: activePreviewLifecycleToken,
  });
  const previewIdentityCurrent = Boolean(
    previewUrl && !iframeError && !hasVersionMismatch && hasHydratedLifecycle,
  );

  const fetchFilesForRegistry = useCallback(async () => {
    if (!chatId || !versionId || files.length > 0) return;
    try {
      const { response, data } = await fetchChatVersionFilesJson(chatId, versionId);
      if (!response.ok) return;
      const flatFiles = Array.isArray(data?.files)
        ? data.files.map((f) => ({
            name: f.name,
            content: f.content ?? "",
            locked: f.locked,
          }))
        : [];
      if (flatFiles.length > 0) {
        setFiles(buildFileTree(flatFiles));
      }
    } catch {
      /* best-effort */
    }
  }, [chatId, versionId, files.length, setFiles]);

  useEffect(() => {
    if (placementMode) setComposerMode(false);
  }, [placementMode, setComposerMode]);

  useEffect(() => {
    if (isCodeView) setComposerMode(false);
  }, [isCodeView, setComposerMode]);

  const resolveShadcnPlacementPick = useCallback((value: ShadcnPlacementPickResult) => {
    const resolve = shadcnPlacementPickResolverRef.current;
    if (!resolve) return;
    shadcnPlacementPickResolverRef.current = null;
    setShadcnPlacementPickItem(null);
    resolve(value);
  }, []);

  // Chatt-/versionsbyte medan placeringsvalet pågår: avbryt HELT (ingen
  // insättning). Utan detta kunde ett val som startade i en chatt fullföljas
  // mot den nya aktiva chatten, eller lämna insertingRef låst (bugbot-fynd).
  // Första hydreringen är inget byte: placeringsläget kräver bara `previewUrl`,
  // som kan finnas innan versionslistan laddat, så en abort när `versionId` går
  // från tomt till sitt första värde hade tyst svalt ett val användaren redan
  // startat. Bara ett skifte FRÅN ett satt id räknas därför som byte.
  const placementScopeRef = useRef({ chatId, versionId });
  useEffect(() => {
    const previous = placementScopeRef.current;
    placementScopeRef.current = { chatId, versionId };
    const chatSwitched = Boolean(previous.chatId) && previous.chatId !== chatId;
    const versionSwitched = Boolean(previous.versionId) && previous.versionId !== versionId;
    if (!chatSwitched && !versionSwitched) return;
    /* eslint-disable react-hooks/set-state-in-effect -- abort stale placement pick when chat/version switches mid-pick */
    resolveShadcnPlacementPick("aborted");
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [chatId, versionId, resolveShadcnPlacementPick]);

  const handlePickShadcnPlacement = useCallback(
    (selection: ShadcnInsertSelection) => {
      // Utan inspector/preview kan overlayn inte visas — behåll dagens default.
      if (!inspectorEnabled || !previewUrl) {
        return Promise.resolve(null);
      }
      if (shadcnPlacementPickResolverRef.current) {
        // Ett nytt val ersätter ett pågående — det gamla får aldrig insättas.
        shadcnPlacementPickResolverRef.current("aborted");
        shadcnPlacementPickResolverRef.current = null;
      }
      return new Promise<ShadcnPlacementPickResult>((resolve) => {
        shadcnPlacementPickResolverRef.current = resolve;
        setShadcnPlacementPickItem({
          title: selection.title?.trim() || selection.name,
          description: selection.description ?? null,
        });
      });
    },
    [inspectorEnabled, previewUrl],
  );

  // Förslagsytan (Alinas kort, plusknappens Föreslå) ligger utanför panelen
  // och ber om samma placeringsläge via den publicerade pickern. Publiceras
  // bara när läget går att visa, så ytan inte erbjuder en knapp utan verkan.
  useEffect(() => {
    if (!inspectorEnabled || !previewUrl) return;
    return publishPreviewPlacementPicker(({ title }) =>
      handlePickShadcnPlacement({ name: title, registry: "", title, origin: "browse" }));
  }, [inspectorEnabled, previewUrl, handlePickShadcnPlacement]);

  const handlePlacementCompleteMerged = useCallback(
    (detail: PlacementSelectEventDetail) => {
      onPlacementComplete?.(detail);
      if (!shadcnPlacementPickResolverRef.current) return;
      resolveShadcnPlacementPick({
        placement: detail.placement,
        placementLabel: detail.placementLabel,
        anchorSectionLabel: detail.anchorSection?.label,
      });
    },
    [onPlacementComplete, resolveShadcnPlacementPick],
  );

  // Esc / klick utanför overlay → avbryt HELT (ingen insättning). Klick på
  // fryst chrome (disablad panel, tabbar) är inte "sätt in längst ner" —
  // bugbot-fynd: null här startade en oavsiktlig generation. Default-insättning
  // utan ankare finns kvar bara när overlayn inte kan visas alls (pickern
  // resolvar null direkt i handlePickShadcnPlacement).
  useEffect(() => {
    if (!shadcnPlacementPickItem) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      resolveShadcnPlacementPick("aborted");
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('[data-testid="placement-overlay"]')) return;
      // Radix håller dialog-overlay/content monterad under exit-animationen
      // (`data-state="closed"`). Bläddra stänger den med flit innan
      // placeringsläget startar — ett klick på den uttonande ytan är inte
      // "klick utanför", det är rest från stängningen.
      if (
        target.closest(
          '[data-slot="dialog-overlay"][data-state="closed"], [data-slot="dialog-content"][data-state="closed"]',
        )
      ) {
        return;
      }
      resolveShadcnPlacementPick("aborted");
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [shadcnPlacementPickItem, resolveShadcnPlacementPick]);

  useEffect(() => {
    return () => {
      if (!shadcnPlacementPickResolverRef.current) return;
      // Unmount = användaren lämnade ytan — avbryt utan insättning
      // (bugbot-fynd: `null` här startade en oavsiktlig generation).
      shadcnPlacementPickResolverRef.current("aborted");
      shadcnPlacementPickResolverRef.current = null;
    };
  }, []);

  const effectivePlacementMode = Boolean(placementMode || shadcnPlacementPickItem);
  const effectivePendingPlacementItem = pendingPlacementItem ?? shadcnPlacementPickItem;

  // Startsida för kodbaserad sektionszon-fallback (placering utan bridge-zoner).
  const homePageCode = useMemo(() => {
    const flat: Array<{ name: string; content: string }> = [];
    const walk = (nodes: FileNode[]) => {
      for (const node of nodes) {
        if (node.type === "file" && node.content) {
          flat.push({ name: node.path, content: node.content });
        }
        if (node.children?.length) walk(node.children);
      }
    };
    walk(files);
    const path = resolveHomePageFilePath(flat);
    if (!path) return null;
    return flat.find((f) => f.name === path)?.content ?? null;
  }, [files]);

  useEffect(() => {
    if (!composerMode && !effectivePlacementMode) return;
    void fetchFilesForRegistry();
  }, [composerMode, effectivePlacementMode, fetchFilesForRegistry]);

  const {
    elementMap,
    elementMapLoading,
    inspectorUnavailable,
    hoveredMapElement,
    setHoveredMapElement,
    hoveredPlacement,
    setHoveredPlacement,
    handleToggleInspect,
    sectionZones,
    applyBridgeSectionCandidates,
    handlePlacementMouseMove,
    handlePlacementClick,
    handleInspectMouseMove,
  } = usePreviewPanelInspectMapPlacement({
    inspectorEnabled,
    chatId,
    previewUrl,
    versionId,
    previewSessionId: activePreviewSessionId,
    lifecycleToken: activePreviewLifecycleToken,
    identityReady: previewIdentityCurrent,
    placementMode: effectivePlacementMode,
    composerMode,
    inspectMode,
    setInspectMode,
    iframeLoading,
    externalLoading,
    iframeRef,
    fetchFilesForRegistry,
    setInspectStatus,
    setLastCodeMatch,
    onPlacementComplete: handlePlacementCompleteMerged,
    inspectEngine,
    homePageCode,
  });

  const flatFilesForAi = useMemo(() => {
    const result: Array<{ name: string; content: string }> = [];
    const walk = (nodes: FileNode[]) => {
      for (const node of nodes) {
        if (node.type === "file" && node.content)
          result.push({ name: node.path, content: node.content });
        if (node.children?.length) walk(node.children);
      }
    };
    walk(files);
    return result;
  }, [files]);

  const { isCapturePending, inspectPulse, handleCaptureClick } = usePreviewPanelInspectCapture({
    inspectorEnabled,
    previewUrl,
    inspectMode,
    iframeLoading,
    externalLoading,
    inspectEngine,
    hoveredMapElement,
    chatId,
    versionId,
    previewSessionId: activePreviewSessionId,
    lifecycleToken: activePreviewLifecycleToken,
    identityReady: previewIdentityCurrent,
    onPreviewIdentityStale: onPreviewSessionSuspect,
    flatFilesForAi,
    elementRegistryRef,
    setFiles,
    setInspectStatus,
    setLastCodeMatch,
    setLastAiCostDisplay,
    setTotalAiCostUsd,
  });

  // Klick i inspect-läge öppnar elementmenyn i stället för att direkt skicka en
  // punkt till chatten. Klassificeringen (vad som går att göra) körs mot den
  // inlästa filen — refen håller den färsk utan att göra handlern instabil.
  const filesRef = useRef(files);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);

  const showMatchInCode = useCallback(
    (match: RegistryMatch) => {
      setInspectMode(false);
      runViewSwitch(() => {
        setViewMode("registry");
        setSelectedRegistryId(match.item.id);
        setSelectedRegistryLine(match.item.lineNumber);
        setSelectedPath(match.item.filePath);
      });
    },
    [
      setInspectMode,
      runViewSwitch,
      setViewMode,
      setSelectedRegistryId,
      setSelectedRegistryLine,
      setSelectedPath,
    ],
  );

  const handleBridgePick = useCallback((pick: BridgePick) => {
    const location = bridgePickLocation(pick);
    const fileContent = location
      ? (findFileNodeByPath(filesRef.current, location.filePath)?.content ?? null)
      : null;
    const actions = classifyInspectedElement({
      element: {
        tag: pick.element.tag,
        ownText: pick.element.ownText ?? null,
        text: pick.element.text ?? null,
        src: pick.element.src ?? null,
        childElementCount: pick.element.childElementCount ?? 0,
      },
      location,
      fileContent,
      // Ritar källelementet fler element än det kunden klickade på? Källan
      // och sidans räkning (bryggans `twins`) avgör tillsammans.
      repetitionAt: (index) =>
        judgeElementRepetition({
          files: flattenSourceFiles(filesRef.current),
          registry: elementRegistryRef.current,
          filePath: location?.filePath ?? "",
          index,
          element: { tag: pick.element.tag, className: pick.element.className, twins: pick.element.twins },
        }),
    });
    setInspectRegion(null);
    setInspectEditError(null);
    setInspectMenu({
      pick,
      actions,
      point: pick.click,
      rect: pick.rect,
      bounds: { width: pick.viewport.w, height: pick.viewport.h },
      mode: "menu",
    });
  }, []);

  const handleBridgeRect = useCallback((rect: BridgeRect) => {
    setInspectMenu((current) => (current ? { ...current, rect } : current));
  }, []);

  const handleBridgeRegion = useCallback((region: BridgeRegion) => {
    setInspectMenu(null);
    setInspectRegion({
      point: { x: region.rect.x + region.rect.width, y: region.rect.y + region.rect.height },
      bounds: { width: region.viewport.w, height: region.viewport.h },
      region,
    });
  }, []);

  const handleBridgeClientError = useCallback(
    (payload: unknown) => {
      reportPreviewClientError(chatId, versionId, payload, activeVersionPromotedAt);
    },
    [activeVersionPromotedAt, chatId, versionId],
  );

  usePreviewInspectBridge({
    enabled: bridgeEnabled,
    active: inspectEngine === "bridge" && previewIdentityCurrent,
    inspectMode,
    previewUrl,
    versionId,
    previewSessionId: activePreviewSessionId,
    lifecycleToken: activePreviewLifecycleToken,
    identityCurrent: previewIdentityCurrent,
    iframeRef,
    elementRegistryRef,
    fetchFilesForRegistry,
    setInspectStatus,
    setLastCodeMatch,
    onPick: handleBridgePick,
    onRect: handleBridgeRect,
    onRegion: handleBridgeRegion,
    onClientError: handleBridgeClientError,
    // A-fix (#164/#197): bron annonserade aldrig `ready` → previewn saknar
    // injektionen. Växla till kartmotorn i stället för en inert inspektor.
    onBridgeUnavailable: () => {
      autoFellBackFromBridgeRef.current = true;
      setInspectEngine("map");
    },
    // Kommer `ready` sent (VM:en bootade klart och iframen laddades om) tas
    // sessionen tillbaka till bron i stället för att sitta fast i en död karta.
    onBridgeReady: () => {
      if (!autoFellBackFromBridgeRef.current) return;
      autoFellBackFromBridgeRef.current = false;
      setInspectEngine("bridge");
      setInspectStatus("Inspektera: klicka på ett element i previewn.");
    },
    // Placement/composer behöver sektionsankare i prod (ingen Playwright-map).
    // effectivePlacementMode: även klick-pickerns lokala placeringsläge
    // (Bläddra/Beskriv) ska trigga zon-hämtning, inte bara shell-propen.
    requestSections:
      bridgeEnabled &&
      inspectEngine === "bridge" &&
      previewIdentityCurrent &&
      (effectivePlacementMode || composerMode),
    onSections: applyBridgeSectionCandidates,
  });

  // Menyn hör till inspect-läget: lämnar man läget (eller previewen byts) ska
  // ingen meny bli kvar svävande över en yta den inte längre beskriver.
  useEffect(() => {
    if (inspectMode) return;
    /* eslint-disable react-hooks/set-state-in-effect -- drop floating inspect UI when leaving inspect mode */
    setInspectMenu(null);
    setInspectRegion(null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [inspectMode]);
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- drop floating inspect UI when preview identity or code view changes */
    setInspectMenu(null);
    setInspectRegion(null);
    setLastCodeMatch(null);
    setInspectStatus(null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [
    chatId,
    previewUrl,
    versionId,
    activePreviewSessionId,
    activePreviewLifecycleToken,
    frameLoadCount,
    hasVersionMismatch,
    isCodeView,
  ]);

  const iframeRunbookLines = useMemo(
    () => (iframeError ? previewRunbookLinesForCode(iframeDiagnosticCode) : []),
    [iframeError, iframeDiagnosticCode],
  );

  const showElementRegistry = viewMode === "registry";

  // Kodvyn visar filer, inte registerträffar. Vy-bytet ägs av headerns
  // Kod-meny, så valet nollställs här i stället för i menyn.
  useEffect(() => {
    if (viewMode !== "code") return;
    /* eslint-disable react-hooks/set-state-in-effect -- clear registry selection when switching to code view */
    setSelectedRegistryId(null);
    setSelectedRegistryLine(null);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [viewMode]);

  const { composerBaseVersionRef } = usePreviewPanelComposerActions({ versionId });

  const elementRegistry = useMemo(() => buildJsxElementRegistry(files), [files]);
  // Sync ref to latest registry without mutating during render — async inspect callbacks read this.
  useEffect(() => {
    elementRegistryRef.current = elementRegistry;
  }, [elementRegistry]);

  useEffect(() => {
    if (!showElementRegistry || selectedRegistryLine === null) return;
    const container = codeScrollRef.current;
    if (!container) return;
    const approxLineHeight = 18;
    container.scrollTo({
      top: Math.max(0, (selectedRegistryLine - 4) * approxLineHeight),
      behavior: "smooth",
    });
  }, [showElementRegistry, selectedRegistryLine, selectedPath]);

  const handleOpenInNewTab = () => {
    if (previewUrl) window.open(previewUrl, "_blank", "noopener,noreferrer");
  };

  const { pageOpBusy, handleAddPage, handleRemovePage } = usePreviewPanelPageActions({
    chatId,
    versionId,
    onFilesSaved,
  });

  const {
    handleInspectSaveText,
    handleInspectReplaceImage,
    handleInspectDeleteElement,
    handleInspectSendPoint,
    handleInspectShowInCode,
    handleInspectRegionSendPoints,
    handleInspectRegionSendImage,
    inspectMenuActions,
    inspectEditorRect,
    handleShowLastCodeMatch,
  } = usePreviewPanelInspectorActions({
    chatId,
    versionId,
    previewUrl,
    previewSessionId: activePreviewSessionId,
    lifecycleToken: activePreviewLifecycleToken,
    identityReady: previewIdentityCurrent,
    frameLoadCount,
    onPreviewIdentityStale: onPreviewSessionSuspect,
    isBlobConfigured,
    inspectMenu,
    setInspectMenu,
    inspectRegion,
    setInspectRegion,
    setInspectMode,
    setFiles,
    composerBaseVersionRef,
    onFilesSaved,
    showMatchInCode,
    lastCodeMatch,
    runViewSwitch,
    setViewMode,
    setSelectedRegistryId,
    setSelectedRegistryLine,
    setSelectedPath,
    regionImagePending,
    setRegionImagePending,
    setInspectEditBusy,
    setInspectEditError,
    inspectEditInFlightRef,
  });

  const blobStatus = useMemo(
    () => integrationStatus?.items.find((item) => item.id === "vercel-blob") || null,
    [integrationStatus],
  );
  const isTier2LivePreview = useMemo(() => {
    if (!previewUrl) return false;
    return isTier2LivePreviewUrl(previewUrl);
  }, [previewUrl]);

  const previewViewerId = usePreviewHeartbeat({
    chatId,
    versionId,
    previewUrl,
    activePreviewSessionId,
    activePreviewLifecycleToken,
    previewLifecycle,
    isGenerating,
    onSessionSuspect: onPreviewSessionSuspect,
  });

  const observedPreviewRoute = usePreviewRouteBridge({
    previewUrl,
    versionId,
    activePreviewSessionId,
    viewerId: previewViewerId,
    iframeRef,
    lifecycleToken: activePreviewLifecycleToken ?? null,
    frameLoadCount,
  });
  const versionIndicator = useMemo(
    () =>
      describePreviewVersionIndicator({
        hasVersion: Boolean(versionId),
        versionNumber: activeVersionNumber,
        previewLifecycle,
        previewPending,
        iframeLoading,
        iframeError,
        // Session- and version-bound report from the rendered site itself.
        siteDocumentObserved: observedPreviewRoute !== null,
        readyTimedOut: iframeDiagnosticCode === "preview_ready_timeout",
        readyGaveUp: tier2ReadyGaveUp,
        hasBuildError: Boolean(previewBuildError && previewBuildError.severity !== "info"),
        hasVersionMismatch,
      }),
    [
      versionId,
      activeVersionNumber,
      previewLifecycle,
      previewPending,
      iframeLoading,
      iframeError,
      observedPreviewRoute,
      iframeDiagnosticCode,
      tier2ReadyGaveUp,
      previewBuildError,
      hasVersionMismatch,
    ],
  );
  // Publish the same truth for surfaces outside the panel (chat feedback).
  const versionIndicatorTone = versionIndicator?.tone ?? null;
  useEffect(() => {
    if (!chatId || !versionId) {
      clearPreviewVisibleVersion();
      return;
    }
    setPreviewVisibleVersion({
      chatId,
      versionId,
      state: versionIndicatorTone === "live" ? "showing" : "starting",
    });
  }, [chatId, versionId, versionIndicatorTone]);
  useEffect(() => () => clearPreviewVisibleVersion(chatId), [chatId]);
  // A boot that hangs used to leave "startar" up for minutes with no way out.
  // After a while, offer the existing forced restart, calmly.
  const [restartRequests, setRestartRequests] = useState(0);
  const startingTooLong = useStalledFlag(
    versionIndicatorTone === "pending",
    `${chatId ?? ""}:${versionId ?? ""}:${restartRequests}`,
    PREVIEW_STARTING_RESTART_HINT_MS,
  );
  // POLLTAK: när självläkningen gett upp står "startade inte" i stället för
  // "startar"; samma omstartsknapp erbjuds då direkt.
  const offerStalledRestart =
    startingTooLong || (tier2ReadyGaveUp && versionIndicatorTone === "attention");
  const handleRestartStalledPreview = useCallback(() => {
    setRestartRequests((count) => count + 1);
    onForcePreviewResync?.();
  }, [onForcePreviewResync]);
  const activePreviewRoute = useMemo(() => {
    if (observedPreviewRoute) return observedPreviewRoute;
    if (!previewUrl) return null;
    try {
      if (isOwnEnginePreview) {
        const current = new URL(previewUrl, window.location.origin);
        return current.searchParams.get("route") || "/";
      }
      const current = new URL(previewUrl, window.location.origin);
      return extractTier2AppRoute(current.pathname);
    } catch {
      return null;
    }
  }, [observedPreviewRoute, previewUrl, isOwnEnginePreview]);

  const handleNavigateRoute = useCallback(
    (route: string) => {
      if (!previewUrl) return;
      // The route bridge is the live browser truth. Selecting that already
      // active SPA route is always a no-op, even when the controlled src still
      // points at the route from before the in-frame navigation.
      if (!isOwnEnginePreview && observedPreviewRoute === route) return;
      const nextUrl = isOwnEnginePreview
        ? buildOwnEngineRoutePreviewUrl(previewUrl, route)
        : buildExternalRoutePreviewUrl(previewUrl, route);
      if (!nextUrl) return;
      if (nextUrl === previewUrl) {
        // The controlled URL can still differ from the iframe's live URL after
        // an in-frame SPA transition. Selecting the controlled route again
        // must therefore reload its existing, fully decorated src exactly once
        // (including viewer/inspect metadata) instead of becoming a React
        // state no-op. When the bridge already reports this route, no reload is
        // needed.
        if (!observedPreviewRoute) return;
        reloadControlledPreview();
        return;
      }
      // Single reload owner: the parent updates `previewUrl`, whose prop
      // change rewrites the iframe src (one load). The previous imperative
      // `iframe.src = …` here raced that prop-driven write and double-loaded
      // the preview on every page-tab click.
      onNavigatePreviewUrl?.(nextUrl);
      setIframeError(false);
      setIframeErrorMessage(null);
    },
    [
      previewUrl,
      isOwnEnginePreview,
      observedPreviewRoute,
      onNavigatePreviewUrl,
      reloadControlledPreview,
      setIframeError,
      setIframeErrorMessage,
    ],
  );

  // Byggkubens sajtkarta byter sida genom samma väg som sidflikarna, och
  // markerar sidan iframen faktiskt visar (`preview-page-navigator.ts`).
  // Funktionen som publiceras är stabil och läser den senaste hanteraren, så
  // en ny publicering sker bara när sidan byts — inte vid varje rendering,
  // där hanteraren får ny identitet.
  const navigateRouteRef = useRef(handleNavigateRoute);
  useLayoutEffect(() => {
    navigateRouteRef.current = handleNavigateRoute;
  });
  const navigateRouteStable = useCallback((route: string) => navigateRouteRef.current(route), []);
  useEffect(
    () =>
      publishPreviewPageNavigator({
        activeRoute: activePreviewRoute,
        navigate: navigateRouteStable,
      }),
    [activePreviewRoute, navigateRouteStable],
  );

  const handleIframeError = useCallback(() => {
    clearPreviewReadyTimer();
    setIframeLoading(false);
    setIframeError(true);
    setIframeDiagnosticCode("preview_transport_error");
    setIframeErrorMessage(describePreviewDiagnosticCode("preview_transport_error"));
    if (isTier2LivePreview) {
      onPreviewSessionSuspect?.();
    }
    if (isOwnEnginePreview) {
      reportOwnEngineRenderFailure({
        message: "Preview iframe failed to load.",
        kind: "transport",
        code: "preview_transport_error",
        stage: "iframe",
        source: "preview-iframe",
      });
    }
  }, [
    clearPreviewReadyTimer,
    isOwnEnginePreview,
    isTier2LivePreview,
    onPreviewSessionSuspect,
    reportOwnEngineRenderFailure,
    setIframeLoading,
    setIframeError,
    setIframeDiagnosticCode,
    setIframeErrorMessage,
  ]);

  const isV0Preview = Boolean(
    previewUrl && !isOwnEnginePreview && previewUrl.includes("vusercontent.net"),
  );
  /** +/- page controls: own-engine/tier-2 design versions only (F3 declines quick-edit). */
  const canManagePages = Boolean(
    chatId && versionId && !isV0Preview && lifecycleStage !== "integrations",
  );
  const isLoading = externalLoading || iframeLoading;
  const previewSrc = useMemo(() => {
    if (!previewUrl) return "";
    // The viewer id is created after hydration. PreviewPanelFrame does not
    // mount an iframe for an empty src, so no synthetic about:blank load can
    // complete the real preview's loading/timer lifecycle prematurely.
    if (isTier2LivePreview && !previewViewerId) return "";
    const src = withInspectParam(buildPreviewSrc(previewUrl, refreshToken), previewUrl);
    if (!isTier2LivePreview || !previewViewerId) return src;
    const separator = src.includes("?") ? "&" : "?";
    return `${src}${separator}${PREVIEW_VIEWER_QUERY_PARAM}=${encodeURIComponent(previewViewerId)}`;
  }, [
    previewUrl,
    refreshToken,
    buildPreviewSrc,
    withInspectParam,
    isTier2LivePreview,
    previewViewerId,
  ]);
  const showBlobWarning = Boolean(
    previewUrl && !isOwnEnginePreview && blobStatus && !blobStatus.enabled,
  );
  const showExternalWarning = Boolean(previewUrl && isV0Preview);
  const showImagesDisabledWarning = Boolean(previewUrl && !imageGenerationsEnabled);
  const showImagesUnsupportedWarning = Boolean(
    previewUrl && imageGenerationsEnabled && !imageGenerationsSupported,
  );
  const showBlobConfigWarning = Boolean(previewUrl && imageGenerationsEnabled && !isBlobConfigured);
  /** Tier 2: one user-facing strip for media/env limits — no env-var name dump (`llm-pipeline.md`). */
  const showPreviewUnifiedStrip = Boolean(
    !isCodeView &&
      previewUrl &&
      !isOwnEnginePreview &&
      isTier2LivePreview &&
      (showBlobWarning ||
        showBlobConfigWarning ||
        integrationError ||
        showImagesDisabledWarning ||
        showImagesUnsupportedWarning),
  );
  // Inspect/placement controls sit above the iframe. The overlay may stay
  // mounted to preserve the selected mode while loading, but its component
  // disables pointer events until usePreviewIframe reports ready. Any iframe
  // error removes the higher-z inspector entirely so it cannot cover the
  // actionable error overlay.
  const previewCanHostInspector = previewIdentityCurrent;
  const showPlacementOverlay =
    inspectorEnabled && effectivePlacementMode && previewCanHostInspector;
  // Bridge-engine renderar INTE den täckande overlayn — preview-iframen måste
  // få mus-eventen själv (det injicerade scriptet ritar highlight + postar pick).
  const showInspectOverlay =
    inspectorEnabled &&
    inspectMode &&
    previewCanHostInspector &&
    !showPlacementOverlay &&
    inspectEngine !== "bridge";
  const shouldRenderInspectorDev = inspectorEnabled && (showPlacementOverlay || showInspectOverlay);

  // L5b PR M: the welcome's preparation runs on the builder's project.
  const preparationSignedIn = preparationEntry?.signedIn ?? false;
  const requestPreparationSignIn = preparationEntry?.onRequestSignIn;
  const hasPreparationEntry = preparationEntry !== null;
  const welcomePreparation = useMemo(
    () =>
      hasPreparationEntry && requestPreparationSignIn
        ? { projectId: mediaProjectId ?? null, signedIn: preparationSignedIn, onRequestSignIn: requestPreparationSignIn }
        : null,
    [hasPreparationEntry, mediaProjectId, preparationSignedIn, requestPreparationSignIn],
  );
  // A chat exists: the first build started (or the builder opened one), so the preparation is over.
  useEffect(() => {
    if (chatId) closePreparationSession();
  }, [chatId]);

  if (!previewUrl && !isCodeView) {
    return (
      <PreviewPanelEmptyState
        chatId={chatId}
        versionId={versionId}
        designTheme={designTheme}
        onDesignThemeChange={onDesignThemeChange}
        themeLocked={themeLocked}
        versionlessAborted={versionlessAborted}
        chatHasNoVersion={chatHasNoVersion}
        onRestartGeneration={onRestartGeneration}
        templateInitError={templateInitError}
        onRetryTemplateInit={onRetryTemplateInit}
        hasPrefilledPrompt={hasPrefilledPrompt}
        openingChat={isOpeningChat}
        preparation={welcomePreparation}
        externalLoading={externalLoading}
        awaitingInput={awaitingInput}
        awaitingInputQuestion={awaitingInputQuestion}
        awaitingInputOptions={awaitingInputOptions}
        awaitingPlanApproval={awaitingPlanApproval}
        previewPending={previewPending}
        previewBuildError={previewBuildError}
        previewLifecycle={previewLifecycle}
        activeVersionStatus={activeVersionStatus}
        activeVersionSummary={activeVersionSummary}
        activeVersionIsLatest={activeVersionIsLatest}
        activeVersionRepairPassIndex={activeVersionRepairPassIndex}
        onFixPreview={onFixPreview}
        isGenerating={isGenerating}
      />
    );
  }

  return (
    <PreviewPanelSurface
      mediaProjectId={mediaProjectId}
      previewUrl={previewUrl}
      isOwnEnginePreview={isOwnEnginePreview}
      isTier2LivePreview={isTier2LivePreview}
      previewBuildError={previewBuildError}
      previewProdBuild={previewProdBuild}
      versionIndicator={versionIndicator}
      previewDevice={studioDevice ?? previewDevice}
      onPreviewDeviceChange={studioDevice ? undefined : setPreviewDevice}
      onRestartStalledPreview={
        offerStalledRestart && onForcePreviewResync ? handleRestartStalledPreview : undefined
      }
      iframeError={iframeError}
      iframeErrorMessage={iframeErrorMessage}
      isCodeView={isCodeView}
      previewRoutesLoading={previewRoutesLoading}
      previewRoutes={previewRoutes}
      activePreviewRoute={activePreviewRoute}
      handleNavigateRoute={handleNavigateRoute}
      canManagePages={canManagePages}
      pageOpBusy={pageOpBusy}
      onAddPage={handleAddPage}
      onRemovePage={handleRemovePage}
      showPreviewUnifiedStrip={showPreviewUnifiedStrip}
      showBlobWarning={showBlobWarning}
      showBlobConfigWarning={showBlobConfigWarning}
      integrationError={integrationError}
      showImagesDisabledWarning={showImagesDisabledWarning}
      showImagesUnsupportedWarning={showImagesUnsupportedWarning}
      showExternalWarning={showExternalWarning}
      showElementRegistry={showElementRegistry}
      elementRegistry={elementRegistry}
      selectedRegistryId={selectedRegistryId}
      filesLoading={filesLoading}
      filesError={filesError}
      setSelectedRegistryId={setSelectedRegistryId}
      setSelectedRegistryLine={setSelectedRegistryLine}
      setSelectedPath={setSelectedPath}
      files={files}
      selectedPath={selectedPath}
      codeScrollRef={codeScrollRef}
      selectedFile={selectedFile}
      codeDrafts={codeDrafts}
      selectedRegistryLine={selectedRegistryLine}
      composerMode={composerMode}
      placementMode={effectivePlacementMode}
      onShadcnItemInsert={onShadcnItemInsert}
      onPickPlacement={onShadcnItemInsert ? handlePickShadcnPlacement : undefined}
      isLoading={isLoading}
      iframeDiagnosticCode={iframeDiagnosticCode}
      iframeRunbookLines={iframeRunbookLines}
      handleOpenInNewTab={handleOpenInNewTab}
      onFixPreview={onFixPreview}
      previewSrc={previewSrc}
      iframeRef={iframeRef}
      handleIframeLoad={handleFrameLoad}
      handleIframeError={handleIframeError}
      isGenerating={isGenerating}
      generationLabel={describeGenerationPill({
        versionNumber: activeVersionNumber,
        status: activeVersionStatus,
        repairPassIndex: activeVersionRepairPassIndex,
      })}
      versionId={versionId}
      // Samma bevis som versionsraden: "Visar version N" och inget annat.
      versionOnScreen={versionIndicator?.tone === "live"}
      versionMismatchPayload={versionMismatchPayload}
      onForcePreviewResync={onForcePreviewResync}
      onPreviewSessionSuspect={onPreviewSessionSuspect}
      iframeLoading={iframeLoading}
      externalLoading={externalLoading}
      hoveredPlacement={hoveredPlacement}
      setHoveredPlacement={setHoveredPlacement}
      handlePlacementMouseMove={handlePlacementMouseMove}
      shouldRenderInspectorDev={shouldRenderInspectorDev}
      showPlacementOverlay={showPlacementOverlay}
      showInspectOverlay={showInspectOverlay}
      handlePlacementClick={handlePlacementClick}
      pendingPlacementItem={effectivePendingPlacementItem}
      elementMapLoading={elementMapLoading}
      sectionZonesCount={sectionZones.length}
      isCapturePending={isCapturePending}
      handleCaptureClick={handleCaptureClick}
      handleInspectMouseMove={handleInspectMouseMove}
      setHoveredMapElement={setHoveredMapElement}
      inspectEngine={inspectEngine}
      hoveredMapElement={hoveredMapElement}
      inspectPulse={inspectPulse}
      setInspectEngine={selectInspectEngine}
      inspectorUnavailable={inspectorUnavailable}
      elementMapCount={elementMap.length}
      totalAiCostUsd={totalAiCostUsd}
      lastAiCostDisplay={lastAiCostDisplay}
      inspectStatus={inspectStatus}
      lastCodeMatch={lastCodeMatch}
      handleShowLastCodeMatch={handleShowLastCodeMatch}
      handleToggleInspect={handleToggleInspect}
      inspectMenu={inspectMenu}
      inspectMenuActions={inspectMenuActions}
      inspectEditBusy={inspectEditBusy}
      handleInspectDeleteElement={handleInspectDeleteElement}
      handleInspectSendPoint={handleInspectSendPoint}
      handleInspectShowInCode={handleInspectShowInCode}
      setInspectMenu={setInspectMenu}
      inspectEditorRect={inspectEditorRect}
      inspectEditError={inspectEditError}
      handleInspectSaveText={handleInspectSaveText}
      inspectRegion={inspectRegion}
      handleInspectRegionSendPoints={handleInspectRegionSendPoints}
      inspectorEnabled={inspectorEnabled}
      handleInspectRegionSendImage={handleInspectRegionSendImage}
      regionImagePending={regionImagePending}
      setInspectRegion={setInspectRegion}
      handleInspectReplaceImage={handleInspectReplaceImage}
      elementMap={elementMap}
    />
  );
}
