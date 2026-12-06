"use client";

import { AnimatePresence, LayoutGroup, MotionConfig, motion, useDragControls } from "framer-motion";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { LG_UP_MEDIA_QUERY, useMediaQuery } from "@/lib/hooks/use-media-query";
import type { SectionId } from "../_lib/mock-data";
import { AgentCall } from "./agent-call";
import dynamic from "next/dynamic";
import { BuildCube } from "./build-cube";
import { Canvas } from "./canvas";
import { ChatDock, Composer } from "./chat-dock";
import { CommandPalette } from "./command-palette";
import { useDemoOwner, useDemoWorkspace } from "./demo-session";
import { GuidedBuildLoginRequired, startGuidedBuild } from "@/lib/builder/guided-build-handoff";
import { useAuthStore } from "@/lib/auth/auth-store";
import { deliveryDraftKey, sketchOrder, studioDraftKey, studioLoginDraftKey } from "../_lib/studio-order";
import { clearSketch, readSketch, saveSketch } from "../_lib/studio-storage";
import { StudioPlanning } from "./studio-planning";
import { toast } from "sonner";
import { TopBar, type LayoutMode } from "./top-bar";

function isTypingTarget(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

const LiveAlinaCall = dynamic(() => import("./demo-alina-call").then((module) => module.DemoAlinaCall));
const RequireAuthModal = dynamic(() => import("@/components/auth/require-auth-modal").then((m) => m.RequireAuthModal));

export function DemoWorkspace({ liveAlina = false, liveAdvice = false }: { liveAlina?: boolean; liveAdvice?: boolean }) {
  const Call = liveAlina ? LiveAlinaCall : AgentCall;
  const router = useRouter();
  const studio = useDemoWorkspace();
  const draftOwner = useDemoOwner();
  const draftKey = studioDraftKey(draftOwner);
  const { state, set, activeVersion } = studio;
  const isDesktop = useMediaQuery(LG_UP_MEDIA_QUERY, true);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const submitting = useRef(false);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("panel");
  const [startWithCards, setStartWithCards] = useState(false);
  const [callOpen, setCallOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ id: SectionId; n: number } | null>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const cubeDrag = useDragControls();
  const callDrag = useDragControls();

  const restore = studio.restoreSketch;
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    if (activeVersion || state.pending || state.messages.length) return;
    const pendingLogin = draftOwner ? readSketch(studioLoginDraftKey) : null;
    const previous = pendingLogin ?? readSketch(draftKey);
    if (pendingLogin) {
      saveSketch(draftKey, pendingLogin.version, pendingLogin.target);
      clearSketch(studioLoginDraftKey);
      clearSketch(studioDraftKey(null));
    }
    if (previous) restore(previous.version, previous.target);
  }, [activeVersion, draftKey, draftOwner, restore, state.messages.length, state.pending]);
  useEffect(() => {
    if (activeVersion) saveSketch(draftKey, activeVersion, state.siteType);
  }, [activeVersion, draftKey, state.siteType]);
  const openPublish = useCallback(async () => {
    if (!activeVersion || state.pending || submitting.current) return;
    submitting.current = true;
    setSending(true);
    try {
      if (!useAuthStore.getState().isInitialized) await useAuthStore.getState().fetchUser();
      const sameOwner = () => (useAuthStore.getState().user?.id ?? null) === draftOwner;
      if (!sameOwner()) return;
      if (!draftOwner) throw new GuidedBuildLoginRequired();
      const href = await startGuidedBuild(sketchOrder(activeVersion, state.siteType));
      if (!sameOwner()) return;
      const url = new URL(href, window.location.origin);
      const project = url.searchParams.get("project");
      if (!project) throw new Error("Beställningen saknar ett projekt.");
      saveSketch(deliveryDraftKey(project, draftOwner), activeVersion, state.siteType);
      router.push("/demo/builder" + url.search);
    } catch (error) {
      if (error instanceof GuidedBuildLoginRequired) {
        if (!draftOwner && !useAuthStore.getState().user) saveSketch(studioLoginDraftKey, activeVersion, state.siteType);
        setLoginOpen(true);
      }
      else toast.error(error instanceof Error ? error.message : "Beställningen kunde inte sparas.");
    } finally { submitting.current = false; setSending(false); }
  }, [activeVersion, draftOwner, router, state.pending, state.siteType]);
  const exit = useCallback(() => {
    setLoginOpen(false);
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
      if (paletteOpen || loginOpen || sending) return;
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
    loginOpen, sending,
    activeVersion,
    isDesktop,
    set,
    openPublish,
    toggleCall,
  ]);

  const mode: LayoutMode = isDesktop ? layoutMode : "panel";

  return (
    <StudioPlanning studio={studio} live={liveAdvice}><MotionConfig reducedMotion="user">
      <div className="lab-root relative h-dvh w-full overflow-hidden">
        <LayoutGroup>
          <div className="absolute inset-0 flex flex-col overflow-hidden">
            <div className="lab-aurora pointer-events-none absolute inset-0" aria-hidden />
            <div className="lab-noise pointer-events-none absolute inset-0" aria-hidden />
            <TopBar
              studio={studio}
              isDesktop={isDesktop}
              layoutMode={mode}
              onLayoutModeChange={(next) => { setStartWithCards(false); setLayoutMode(next); }}
              callOpen={callOpen}
              onToggleCall={toggleCall}
              onOpenPalette={() => setPaletteOpen(true)}
              onPublish={openPublish}
              sending={sending}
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
                    onOpenCards={() => { setStartWithCards(true); setLayoutMode("cube"); }}
                    onFocusSection={focusSection}
                    onStartCall={() => setCallOpen(true)}
                  />
                ) : null}
              </AnimatePresence>
              <Canvas studio={studio} isDesktop={isDesktop} focusRequest={focusRequest} />

              <AnimatePresence>
                {mode === "cube" ? (
                  <BuildCube
                    key="cube"
                    startWithCards={startWithCards}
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
          {loginOpen && <RequireAuthModal isOpen reason="builder" returnTo="/demo/builder" onClose={() => {
            if (!useAuthStore.getState().user) clearSketch(studioLoginDraftKey);
            setLoginOpen(false);
          }} />}
      </div>
    </MotionConfig></StudioPlanning>
  );
}
