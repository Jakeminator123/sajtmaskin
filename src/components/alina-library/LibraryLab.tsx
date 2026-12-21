"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { LibraryPreviewFrame } from "./LibraryPreviewFrame";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { LibraryProposal } from "@/lib/alina-library/contract";
import { cn } from "@/lib/utils";
import { ChatColumn } from "./ChatColumn";
import { DirectivePanel } from "./DirectivePanel";
import { browserStorage, labStorageKeys, readStoredFlag, writeStoredFlag } from "./lab-storage";
import { proposalGroups } from "./lab-state";
import {
  createCachedItemLoader,
  fetchLibraryItem,
  fetchLibraryStatus,
  type LibraryItemLoader,
  type LibraryStatusLoader,
} from "./library-api";
import { fetchLibraryChat, type LibraryTransport } from "./library-stream";
import { ProposalsColumn } from "./ProposalsColumn";
import { StatusStrip, type LabTab } from "./StatusStrip";
import { TraceDrawer } from "./TraceDrawer";
import { ItemLoaderContext, useItemSource } from "./use-item-source";
import { useLibraryLab } from "./use-library-lab";
import { useLibraryStatus } from "./use-library-status";

export interface LibraryLabProps {
  /** The admin's first name, for Alina's greeting. */
  firstName?: string | null;
  /** Sends a question and yields Alina's events. Defaults to the real endpoint. */
  transport?: LibraryTransport;
  /** Fetches one item's source. Defaults to the real endpoint. */
  loadItem?: LibraryItemLoader;
  /** Reads the library status. Defaults to the real endpoint. */
  loadStatus?: LibraryStatusLoader;
  storageNamespace?: string;
  registries: { namespace: string; licence: string; customer: boolean }[];
}

function BlockPreview({ proposal, onClose }: { proposal: LibraryProposal; onClose(): void }) {
  const item = useItemSource(proposal.ref);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-5xl">
        <DialogTitle>{proposal.title}</DialogTitle>
        <DialogDescription>{proposal.ref.registry}/{proposal.ref.name}</DialogDescription>
        {item.state === "ready" ? (
          <LibraryPreviewFrame source={item.source} />
        ) : item.state === "error" ? (
          <p role="alert">{item.message}</p>
        ) : (
          <p role="status">Hämtar byggblocket …</p>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function LibraryLab({
  firstName = null,
  transport = fetchLibraryChat,
  loadItem = fetchLibraryItem,
  loadStatus = fetchLibraryStatus,
  storageNamespace,
  registries,
}: LibraryLabProps) {
  const [customerCatalogue, setCustomerCatalogue] = useState(true);
  const lab = useLibraryLab({ transport, storageNamespace, customerCatalogue });
  const { state } = lab;
  const status = useLibraryStatus(loadStatus);
  const itemLoader = useMemo(() => createCachedItemLoader(loadItem), [loadItem]);
  const keys = useMemo(() => labStorageKeys(storageNamespace), [storageNamespace]);

  const [draft, setDraft] = useState("");
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<LibraryProposal | null>(null);
  const [tab, setTab] = useState<LabTab>("chat");
  const [traceOn, setTraceOn] = useState(false);
  const [wide, setWide] = useState(false);
  const [height, setHeight] = useState<number | null>(null);
  const [traceFocus, setTraceFocus] = useState<string | null>(null);
  const [focusQuestion, setFocusQuestion] = useState<{ id: string; nonce: number } | null>(null);
  const groups = useMemo(() => proposalGroups(state), [state]);
  const proposalCount = groups.reduce((count, group) => count + group.proposals.length, 0);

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
          <div className="border-border bg-background grid min-h-0 flex-1 grid-cols-1 overflow-hidden rounded-xl border @3xl:grid-cols-[minmax(290px,330px)_minmax(0,1fr)]">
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
              onShowDirective={() => lab.setPanel("directive")}
              onShowTrace={(id) => {
                setTraceFocus(id);
                lab.setPanel("trace");
              }}
            />
            <ProposalsColumn
              className={cn(tab === "proposals" ? "flex" : "hidden", "@3xl:flex")}
              groups={groups}
              running={state.running !== null}
              focusQuestion={focusQuestion}
              onOpen={setPreview}
              registries={registries}
              customerCatalogue={customerCatalogue}
              onCustomerCatalogue={setCustomerCatalogue}
              hasQuestions={state.questions.length > 0}
            />
          </div>
        </div>
        {preview && <BlockPreview proposal={preview} onClose={() => setPreview(null)} />}
        <DirectivePanel
          open={state.panel === "directive"}
          onOpenChange={(open) => lab.setPanel(open ? "directive" : null)}
          directive={state.alinaDirective?.directive ?? null}
        />
        <TraceDrawer
          open={state.panel === "trace"}
          onOpenChange={(open) => lab.setPanel(open ? "trace" : null)}
          questions={state.questions}
          focusId={traceFocus}
        />
      </ItemLoaderContext.Provider>
    </TooltipProvider>
  );
}
