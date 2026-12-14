"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { LibraryProposal } from "@/lib/alina-library/contract";
import type { SketchPart, SketchPhase } from "@/lib/alina-library/sketch/model";
import { detectSourceEffects, suggestPartKind } from "@/lib/alina-library/sketch/effects";
import { sketchRouteSections } from "@/lib/alina-library/sketch/operations";
import { sketchBuildReadiness, sketchPhaseStatus } from "@/lib/alina-library/sketch/sequence";
import { cn } from "@/lib/utils";
import { ChatColumn } from "./ChatColumn";
import { DirectivePanel } from "./DirectivePanel";
import { browserStorage, labStorageKeys, readStoredFlag, writeStoredFlag, type ProjectSketchStore } from "./lab-storage";
import { findProposal, proposalGroups } from "./lab-state";
import { askAboutPartPrefix } from "./lab-text";
import {
  createCachedItemLoader,
  fetchLibraryItem,
  fetchLibraryStatus,
  type LibraryItemLoader,
  type LibraryStatusLoader,
} from "./library-api";
import { fetchLibraryChat, type LibraryTransport } from "./library-stream";
import { PartOverlay, type OverlaySubject } from "./PartOverlay";
import { buildAddPartOps, defaultPlacement, effectsAreSiteScoped, guessKindFromFacts } from "./placement";
import { ProposalsColumn, proposalTarget } from "./ProposalsColumn";
import { SketchBoard } from "./SketchBoard";
import { StatusStrip, type LabTab } from "./StatusStrip";
import { StylePanel } from "./StylePanel";
import { TraceDrawer } from "./TraceDrawer";
import { ItemLoaderContext } from "./use-item-source";
import { useLibraryLab, type LibraryLabController } from "./use-library-lab";
import { useLibraryStatus } from "./use-library-status";
import { WholeSketchView } from "./WholeSketchView";

export interface LibraryLabProps {
  /** The admin's first name, for Alina's greeting. */
  firstName?: string | null;
  /** Sends a question and yields Alina's events. Defaults to the real endpoint. */
  transport?: LibraryTransport;
  /** Fetches one item's source. Defaults to the real endpoint. */
  loadItem?: LibraryItemLoader;
  /** Reads the library status. Defaults to the real endpoint. */
  loadStatus?: LibraryStatusLoader;
  /** Prefix for what the browser remembers; a test surface uses its own so it never touches the real sketch. */
  storageNamespace?: string;
  /** The project whose build basis keeps the sketch (`?projekt=`); without one it stays in this browser. */
  projectId?: string | null;
  /** Reads and saves the project's basis. Defaults to the preparation routes. */
  projectStore?: ProjectSketchStore;
}

const PROJECT_STATUS_TEXT = {
  loading: "Läser projektets skiss …",
  ready: "Sparad på projektet",
  saving: "Sparar på projektet …",
  stale: "Inte sparad",
  error: "Inte sparad",
} as const;

/**
 * Where the sketch is kept when a project is chosen, and the two choices the
 * lab never makes by itself: a stale save, and Alina's late change.
 */
function ProjectSketchBar({ lab }: { lab: LibraryLabController }) {
  const { projectSketch: sync, state } = lab;
  if (sync.mode !== "project") return null;
  const revision = sync.revision === null ? "" : ` · version ${sync.revision}`;
  return (
    <div role="status" className="text-muted-foreground mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span>
        {sync.status === "ready" && sync.revision === null ? "Inget sparat på projektet än" : PROJECT_STATUS_TEXT[sync.status]}
        {revision}
      </span>
      {sync.message ? <span className="text-foreground">{sync.message}</span> : null}
      {sync.status === "stale" ? (
        <span className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => lab.resolveStale("server")}>
            Läs in den sparade
          </Button>
          <Button size="sm" variant="outline" onClick={() => lab.resolveStale("mine")}>
            Spara min över
          </Button>
        </span>
      ) : null}
      {sync.proposal ? (
        <span className="flex items-center gap-2">
          <span className="text-foreground">Alinas förslag: {sync.proposal.label}</span>
          <Button size="sm" variant="outline" disabled={state.running !== null} onClick={lab.applyAlinaProposal}>
            Använd förslaget
          </Button>
          <Button size="sm" variant="ghost" onClick={lab.dismissAlinaProposal}>
            Släng
          </Button>
        </span>
      ) : null}
    </div>
  );
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/**
 * Alina's library and the sketch board (`/admin/alina-bibliotek`): chat on the
 * left, the sketch in the middle, Alina's proposals on the right. Transport,
 * item loader and status loader are injectable, so the same surface runs
 * against canned data in tests and on the dev lab page.
 */
export function LibraryLab({
  firstName = null,
  transport = fetchLibraryChat,
  loadItem = fetchLibraryItem,
  loadStatus = fetchLibraryStatus,
  storageNamespace,
  projectId = null,
  projectStore,
}: LibraryLabProps) {
  const lab = useLibraryLab({ transport, storageNamespace, projectId, projectStore });
  const { state } = lab;
  const status = useLibraryStatus(loadStatus);
  const itemLoader = useMemo(() => createCachedItemLoader(loadItem), [loadItem]);
  const keys = useMemo(() => labStorageKeys(storageNamespace), [storageNamespace]);

  const [draft, setDraft] = useState("");
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [activeRoute, setActiveRoute] = useState("/");
  const [tab, setTab] = useState<LabTab>("sketch");
  const [traceOn, setTraceOn] = useState(false);
  const [wide, setWide] = useState(false);
  const [height, setHeight] = useState<number | null>(null);
  const [traceFocus, setTraceFocus] = useState<string | null>(null);
  const [focusQuestion, setFocusQuestion] = useState<{ id: string; nonce: number } | null>(null);
  const [flash, setFlash] = useState<{ phase: SketchPhase; nonce: number } | null>(null);
  const [directiveOrigin, setDirectiveOrigin] = useState<"sketch" | "alina">("sketch");

  const sketch = state.sketch.present;
  const phases = useMemo(() => sketchPhaseStatus(sketch), [sketch]);
  const readiness = useMemo(() => sketchBuildReadiness(sketch), [sketch]);
  const groups = useMemo(() => proposalGroups(state), [state]);
  const proposalCount = groups.reduce((n, g) => n + g.proposals.length, 0);
  const onSketch = useMemo(
    () => new Set(sketch.parts.flatMap((p) => (p.source ? [`${p.source.registry}/${p.source.name}`] : []))),
    [sketch],
  );
  const route = sketch.routes.some((r) => r.path === activeRoute) ? activeRoute : "/";

  // View choices this browser remembers.
  useEffect(() => {
    const storage = browserStorage();
    const trace = readStoredFlag(storage, keys.trace);
    const isWide = readStoredFlag(storage, keys.wide);
    const id = window.requestAnimationFrame(() => {
      setTraceOn(trace);
      setWide(isWide);
    });
    return () => window.cancelAnimationFrame(id);
  }, [keys]);

  // Fill the window below the admin header, so only the columns scroll.
  useEffect(() => {
    if (wide) return;
    let frame = 0;
    const measure = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const el = rootRef.current;
        if (!el) return;
        const top = el.getBoundingClientRect().top + window.scrollY;
        setHeight(Math.max(560, Math.floor(window.innerHeight - top - 20)));
      });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", measure);
    };
  }, [wide]);

  const setTrace = (on: boolean) => {
    setTraceOn(on);
    writeStoredFlag(browserStorage(), keys.trace, on);
  };
  const setWideMode = (on: boolean) => {
    setWide(on);
    writeStoredFlag(browserStorage(), keys.wide, on);
  };

  const { undo, redo } = lab;
  // While Alina answers, the sketch is hers: every control that changes it waits.
  const locked = state.running !== null;
  // Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z undo and redo sketch changes, outside text fields and dialogs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || isTyping(e.target)) return;
      if (locked || document.querySelector("[role=dialog],[role=alertdialog]")) return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, locked]);

  const { openOverlay, setPanel } = lab;
  const jump = useCallback(
    (phase: SketchPhase) => {
      if (phase === "style") {
        openOverlay(null);
        setPanel("style");
        return;
      }
      openOverlay(null);
      setTab("sketch");
      setFlash({ phase, nonce: Date.now() });
    },
    [openOverlay, setPanel],
  );

  const askAbout = (part: SketchPart) => {
    setDraft(askAboutPartPrefix(part.title, part.id));
    setTab("chat");
    window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };

  const quickAdd = async (questionId: string, proposal: LibraryProposal): Promise<boolean> => {
    let source = null;
    try {
      source = await itemLoader.load(proposal.ref);
    } catch {
      source = null;
    }
    const current = lab.current();
    const kind = source ? suggestPartKind(source) : guessKindFromFacts(proposal.ref, proposal.facts);
    const effects = source ? detectSourceEffects(source) : [];
    const choice = defaultPlacement({
      kind,
      placementText: proposal.placement,
      activeRoute: route,
      sections: sketchRouteSections(current, route),
      siteScoped: effectsAreSiteScoped(effects),
    });
    const ops = buildAddPartOps({
      proposal,
      choice,
      effects,
      tokens: {},
      site: current.tokens,
      nextPartNumber: current.nextPartNumber,
    });
    return lab.apply(ops, proposalTarget(questionId, proposal.id)).ok;
  };

  const overlaySubject: OverlaySubject | null = useMemo(() => {
    const o = state.overlay;
    if (!o) return null;
    if (o.kind === "part") return { kind: "part", partId: o.partId };
    const proposal = findProposal(state, o.questionId, o.proposalId);
    return proposal ? { kind: "proposal", questionId: o.questionId, proposal } : null;
  }, [state]);

  const traceQuestionsOpen = state.panel === "trace";

  return (
    <TooltipProvider delayDuration={300}>
      <ItemLoaderContext.Provider value={itemLoader}>
        <div
          ref={rootRef}
          className={cn(
            "@container flex min-h-0 flex-col",
            wide && "bg-background fixed inset-0 z-40 p-3 pt-3",
          )}
          style={wide ? undefined : { height: height ?? "calc(100dvh - 11rem)" }}
        >
          <StatusStrip
            status={status}
            lane={state.lane}
            onLane={lab.setLane}
            traceOn={traceOn}
            onTrace={setTrace}
            onOpenTrace={() => {
              setTraceFocus(null);
              lab.setPanel("trace");
            }}
            canReset={state.questions.length > 0}
            onNewConversation={() => {
              lab.newConversation();
              setDraft("");
            }}
            wide={wide}
            onWide={setWideMode}
            tab={tab}
            onTab={setTab}
            proposalCount={proposalCount}
          />
          <ProjectSketchBar lab={lab} />
          <div className="border-border bg-background grid min-h-0 flex-1 grid-cols-1 overflow-hidden rounded-xl border @3xl:grid-cols-[minmax(290px,330px)_minmax(0,1fr)] @6xl:grid-cols-[minmax(320px,360px)_minmax(0,1fr)_minmax(340px,380px)]">
            <ChatColumn
              className={cn(tab === "chat" ? "flex" : "hidden", "border-border/70 @3xl:flex @3xl:border-r")}
              state={state}
              firstName={firstName}
              traceOn={traceOn}
              draft={draft}
              onDraftChange={setDraft}
              composerRef={composerRef}
              onAsk={lab.ask}
              onStop={lab.stop}
              onProjectChange={lab.setProject}
              onShowProposals={(id) => {
                setTab("proposals");
                setFocusQuestion({ id, nonce: Date.now() });
              }}
              onShowDirective={() => {
                setDirectiveOrigin("alina");
                lab.setPanel("directive");
              }}
              onShowTrace={(id) => {
                setTraceFocus(id);
                lab.setPanel("trace");
              }}
            />
            <SketchBoard
              className={cn(
                tab === "sketch" ? "flex" : "hidden",
                tab !== "proposals" && "@3xl:flex",
                "@6xl:flex",
              )}
              sketch={sketch}
              locked={locked}
              phases={phases}
              readiness={readiness}
              activeRoute={route}
              onActiveRoute={setActiveRoute}
              past={state.sketch.past}
              future={state.sketch.future}
              onUndo={lab.undo}
              onRedo={lab.redo}
              apply={lab.apply}
              opError={state.opError}
              highlight={state.highlight}
              onHighlightDone={lab.highlightDone}
              onOpenPart={(partId) => lab.openOverlay({ kind: "part", partId })}
              onAskAbout={askAbout}
              onOpenStyle={() => lab.setPanel("style")}
              onOpenWhole={() => lab.setPanel("whole")}
              onOpenDirective={() => {
                setDirectiveOrigin("sketch");
                lab.setPanel("directive");
              }}
              onClear={lab.clearSketch}
              onJump={jump}
              flash={flash}
            />
            <ProposalsColumn
              className={cn(tab === "proposals" ? "flex" : "hidden", "border-border/70 @6xl:flex @6xl:border-l")}
              groups={groups}
              running={locked}
              onSketch={onSketch}
              opError={state.opError}
              focusQuestion={focusQuestion}
              onOpen={(questionId, proposal) =>
                lab.openOverlay({ kind: "proposal", questionId, proposalId: proposal.id })
              }
              onQuickAdd={quickAdd}
              onJump={jump}
            />
          </div>
        </div>

        <PartOverlay
          subject={overlaySubject}
          sketch={sketch}
          locked={locked}
          activeRoute={route}
          apply={lab.apply}
          opError={state.opError}
          onJump={jump}
          onClose={() => lab.openOverlay(null)}
          onAdded={(_partId, addedRoute) => {
            lab.openOverlay(null);
            setActiveRoute(addedRoute);
            setTab("sketch");
          }}
        />
        <StylePanel
          open={state.panel === "style"}
          onOpenChange={(open) => lab.setPanel(open ? "style" : null)}
          sketch={sketch}
          locked={locked}
          apply={lab.apply}
          opError={state.opError}
          onJump={jump}
        />
        <WholeSketchView
          open={state.panel === "whole"}
          onOpenChange={(open) => lab.setPanel(open ? "whole" : null)}
          sketch={sketch}
          route={route}
          onRoute={setActiveRoute}
        />
        <DirectivePanel
          open={state.panel === "directive"}
          onOpenChange={(open) => lab.setPanel(open ? "directive" : null)}
          sketch={sketch}
          alinaDirective={state.alinaDirective?.directive ?? null}
          initialOrigin={directiveOrigin}
          apply={lab.apply}
          locked={locked}
        />
        <TraceDrawer
          open={traceQuestionsOpen}
          onOpenChange={(open) => lab.setPanel(open ? "trace" : null)}
          questions={state.questions}
          focusId={traceFocus}
        />
      </ItemLoaderContext.Provider>
    </TooltipProvider>
  );
}
