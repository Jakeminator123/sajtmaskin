"use client";

import { AnimatePresence, LayoutGroup, MotionConfig, motion, useDragControls } from "framer-motion";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { GuidedBuildLoginRequired, startGuidedBuild } from "@/lib/builder/guided-build-handoff";
import { consumeGuideAfterLogin, guideOrder, saveGuideForLogin, type RosaAdviceAccess } from "../_lib/rosa-guide";
import { RosaGuidance } from "./rosa-guidance";
import { useGuideVideo } from "./use-guide-video";
import { useCallback, useEffect, useRef, useState } from "react";
import { LG_UP_MEDIA_QUERY, useMediaQuery } from "@/lib/hooks/use-media-query";
import type { SectionId } from "../_lib/mock-data";
import { AgentCall } from "./agent-call";
import dynamic from "next/dynamic";
import { BuildCube } from "./build-cube";
import { Canvas, siteSlug } from "./canvas";
import { ChatDock, Composer } from "./chat-dock";
import { CommandPalette } from "./command-palette";
import { useDemoWorkspace } from "./demo-session";
import { PublishDialog } from "./publish-dialog";
import { TopBar, type LayoutMode } from "./top-bar";

function isTypingTarget(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

const LiveAlinaCall = dynamic(() => import("./demo-alina-call").then((module) => module.DemoAlinaCall));

const LoginPrompt = dynamic(() => import("@/components/auth/require-auth-modal").then((module) => module.RequireAuthModal));

export function DemoWorkspace({ liveAlina = false, guided = false, adviceAccess = "offline" }: { liveAlina?: boolean; guided?: boolean; adviceAccess?: RosaAdviceAccess }) {
  const Call = liveAlina ? LiveAlinaCall : AgentCall;
  const router = useRouter();
  const studio = useDemoWorkspace();
  const { state, set, activeVersion } = studio;
  const isDesktop = useMediaQuery(LG_UP_MEDIA_QUERY, true);
  const draft = guided ? studio.guideDraft : null;
  const first = state.versions[0] ?? state.pending?.version;
  const [building, setBuilding] = useState(false);
  const [buildError, setBuildError] = useState("");
  const [loginReturn, setLoginReturn] = useState("");
  const inFlight = useRef(false);
  const resumeToken = useRef<string | undefined>(undefined);
  const restored = useRef(false);
  const rememberGuide = useCallback((prompt: string, current: NonNullable<typeof draft>) => {
    const saved = saveGuideForLogin(prompt, current, resumeToken.current);
    const token = new URL(saved, window.location.origin).searchParams.get("resume");
    if (token && token !== resumeToken.current) {
      resumeToken.current = token;
      window.history.replaceState({ ...window.history.state, rosaGuideId: token }, "", window.location.href);
    }
  }, []);
  useEffect(() => {
    if (!guided || restored.current) return;
    restored.current = true;
    const address = new URL(window.location.href);
    const token = address.searchParams.get("resume") ?? window.history.state?.rosaGuideId;
    if (!token) {
      if (first && draft) rememberGuide(first.prompt, draft);
      return;
    }
    const cached = consumeGuideAfterLogin(token, address.origin);
    if (cached) {
      resumeToken.current = token;
      saveGuideForLogin(cached.prompt, cached.draft, token);
      studio.restoreGuide(cached.prompt, cached.draft);
    }
    address.searchParams.delete("resume");
    window.history.replaceState({ ...window.history.state, rosaGuideId: cached ? token : undefined }, "", address);
  }, [guided, studio, first, draft, rememberGuide]);
  function changeGuide(patch: Partial<NonNullable<typeof draft>>) {
    if (!draft || !first) return;
    studio.patchGuide(patch);
    rememberGuide(first.prompt, { ...draft, ...patch });
    set({ view: "preview", compare: false, inspect: false, selectedSection: null });
  }
  const video = useGuideVideo(studio.alinaRun, draft, changeGuide);
  async function buildCustomerSite() {
    if (!first || !draft || video.blocked || inFlight.current) return;
    inFlight.current = true; setBuilding(true); setBuildError("");
    try {
      router.push(await startGuidedBuild(guideOrder(first.prompt, draft)));
    } catch (error) {
      if (error instanceof GuidedBuildLoginRequired) setLoginReturn(saveGuideForLogin(first.prompt, draft));
      else setBuildError(error instanceof Error ? error.message : "Det gick inte att öppna byggaren. Dina val finns kvar.");
      inFlight.current = false;
      setBuilding(false);
    }
  }
  const guideCard = draft && first && <RosaGuidance draft={draft} prompt={first.prompt} brand={first.content.brand}
    adviceAccess={adviceAccess} onChange={changeGuide} video={video} building={building} buildError={buildError} onBuild={() => void buildCustomerSite()} />;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishSession, setPublishSession] = useState(0);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("panel");
  const [callOpen, setCallOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ id: SectionId; n: number } | null>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const cubeDrag = useDragControls();
  const callDrag = useDragControls();

  const canPublish = Boolean(activeVersion) && !state.pending;
  const openPublish = useCallback(() => {
    if (!canPublish) return;
    setPublishSession((n) => n + 1);
    setPublishOpen(true);
  }, [canPublish]);
  const exit = useCallback(() => {
    setPublishOpen(false);
    setCallOpen(false);
    router.push("/demo");
  }, [router]);
  const focusSection = useCallback(
    (id: SectionId) => {
      set({ view: "preview", compare: false });
      setFocusRequest((previous) => ({ id, n: (previous?.n ?? 0) + 1 }));
    },
    [set],
  );
  const toggleCall = useCallback(() => setCallOpen((open) => !open), []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (event.key === "Escape" && (state.inspect || state.compare || state.selectedSection)) {
        set({ inspect: false, compare: false, selectedSection: null });
        return;
      }
      if (isTypingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      if (paletteOpen || publishOpen) return;
      const key = event.key.toLowerCase();
      if (key === "e" && activeVersion && !state.pending) {
        set({ inspect: !state.inspect, view: "preview", compare: false, selectedSection: null });
      } else if (key === "1") set({ device: "desktop" });
      else if (key === "2") set({ device: "tablet" });
      else if (key === "3") set({ device: "mobile" });
      else if (key === "c" && activeVersion)
        set({ view: state.view === "code" ? "preview" : "code", inspect: false });
      else if (key === "p") openPublish();
      else if (key === "v") toggleCall();
      else if (key === "b" && isDesktop)
        setLayoutMode((mode) => (mode === "cube" ? "panel" : "cube"));
      else if (key === "f" && isDesktop)
        setLayoutMode((mode) => (mode === "focus" ? "panel" : "focus"));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    state.inspect,
    state.compare,
    state.selectedSection,
    state.pending,
    state.view,
    paletteOpen,
    publishOpen,
    activeVersion,
    isDesktop,
    set,
    openPublish,
    toggleCall,
  ]);

  const mode: LayoutMode = isDesktop ? layoutMode : "panel";

  return (
    <MotionConfig reducedMotion="user">
      <div className={`lab-root relative h-dvh w-full overflow-hidden${guided ? " border-2 border-[#a35679]" : ""}`}>
        <LayoutGroup>
          <div className="absolute inset-0 flex flex-col overflow-hidden">
            <div className="lab-aurora pointer-events-none absolute inset-0" aria-hidden />
            <div className="lab-noise pointer-events-none absolute inset-0" aria-hidden />
            <TopBar
              studio={studio}
              guidingInit={Boolean(draft && state.pending?.first)}
              isDesktop={isDesktop}
              layoutMode={mode}
              onLayoutModeChange={setLayoutMode}
              callOpen={callOpen}
              onToggleCall={toggleCall}
              onOpenPalette={() => setPaletteOpen(true)}
              onPublish={openPublish}
              onExit={exit}
            />
            <div
              ref={workspaceRef}
              className="relative flex min-h-0 flex-1 px-2 pb-2 max-lg:pb-[7.5rem] sm:px-3 sm:pb-3"
            >
              <AnimatePresence initial={false}>
                {isDesktop && mode === "panel" ? (
                  <ChatDock
                    key="dock"
                    studio={studio}
                    variant="side"
                    guide={guideCard}
                    onFocusSection={focusSection}
                    onStartCall={() => setCallOpen(true)}
                  />
                ) : null}
              </AnimatePresence>
              <Canvas studio={studio} isDesktop={isDesktop} focusRequest={focusRequest} guide={draft ? { draft, onPlacement: (placement) => {
                if (draft.hero.kind !== "none") changeGuide({ placementFrom: "customer", hero: { ...draft.hero, placement } });
              } } : undefined} />

              <AnimatePresence>
                {mode === "cube" ? (
                  <BuildCube
                    key="cube"
                    studio={studio}
                    onExit={() => setLayoutMode("panel")}
                    onFocusSection={focusSection}
                    onStartCall={() => setCallOpen(true)}
                    callOpen={callOpen}
                    constraintsRef={workspaceRef}
                    dragControls={cubeDrag}
                  />
                ) : null}
                {mode === "focus" ? (
                  // Fokusläge: bara sajten och en flytande inmatning (samma
                  // komposer som glider ut ur panelen).
                  <motion.div
                    key="floating-composer"
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 20 }}
                    className="absolute bottom-3 left-5 z-30 w-[380px] drop-shadow-[0_30px_60px_rgba(0,0,0,0.7)]"
                  >
                    <Composer studio={studio} compact />
                  </motion.div>
                ) : null}
                {callOpen ? (
                  <Call
                    {...(guided && liveAlina ? { surface: "rosa" as const } : {})}
                    key={liveAlina ? (state.versions[0]?.createdAt ?? state.pending?.version.createdAt ?? "empty") : "call"}
                    studio={studio}
                    onClose={() => setCallOpen(false)}
                    constraintsRef={workspaceRef}
                    dragControls={callDrag}
                  />
                ) : null}
              </AnimatePresence>
            </div>
            {!isDesktop ? (
              <ChatDock
                studio={studio}
                variant="sheet"
                guide={guideCard}
                onFocusSection={focusSection}
                onStartCall={() => setCallOpen(true)}
              />
            ) : null}
          </div>
        </LayoutGroup>

        <CommandPalette
          studio={studio}
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          onPublish={openPublish}
          onExit={exit}
          layoutMode={mode}
          onLayoutModeChange={setLayoutMode}
          callOpen={callOpen}
          onToggleCall={toggleCall}
          isDesktop={isDesktop}
        />
        {loginReturn && createPortal(<LoginPrompt isOpen reason="generation" returnTo={loginReturn} onClose={() => setLoginReturn("")} />, document.body)}
        <PublishDialog
          key={publishSession}
          open={publishOpen}
          onOpenChange={setPublishOpen}
          version={activeVersion}
          slug={siteSlug(activeVersion?.content.brand ?? state.projectName)}
        />
      </div>
    </MotionConfig>
  );
}
