"use client";

import { motion, type DragControls } from "framer-motion";
import { GripHorizontal, Maximize2, Minimize2, PhoneOff, Send } from "lucide-react";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { AlinaStage } from "@/components/avatar/alina-stage";
import { requestedAlinaExpression, type AlinaExpression } from "@/lib/avatar/alina-expression";
import { VoiceRecorder } from "@/components/forms/voice-recorder";
import { alinaSpeechVersion } from "@/lib/openclaw/alina-speech";
import { decideOpenClawRoutingIntent } from "@/lib/openclaw/chat-context-policy";
import { OPENCLAW_CHAT_MAX_CONTENT_CHARS } from "@/lib/openclaw/message-validation";
import { currentDemoProposal, demoCallOrder, describeDemo } from "../_lib/alina-call";
import { requestDemoAlina } from "../_lib/alina-request";
import type { Studio } from "../_lib/use-studio";

type Props = {
  surface?: "rosa";
  studio: Studio;
  onClose: () => void;
  constraintsRef: RefObject<HTMLDivElement | null>;
  dragControls: DragControls;
};

export function DemoAlinaCall({ studio, onClose, constraintsRef, dragControls, surface }: Props) {
  const [draft, setDraft] = useState("");
  const [minimized, setMinimized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [considering, setConsidering] = useState(false);
  const [showFull, setShowFull] = useState(false);
  const [sources, setSources] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [turn, setTurn] = useState<{ id: string; expression?: AlinaExpression }>();
  const [reply, setReply] = useState<{ id: string; text: string; summary: boolean } | null>(null);
  const [caption, setCaption] = useState("");
  const request = useRef<AbortController | null>(null);
  const deliverTranscript = useRef<((input: string) => void) | null>(null);
  const { state } = studio;
  const proposal = currentDemoProposal(state);

  useLayoutEffect(() => () => { request.current?.abort(); }, []);
  useLayoutEffect(() => {
    deliverTranscript.current = (text) => {
      const spoken = text.trim();
      if (!spoken) return;
      if (request.current || draft.trim()) {
        setDraft((current) => [current.trimEnd(), spoken].filter(Boolean).join(" "));
      } else {
        void send(spoken);
      }
    };
    return () => { deliverTranscript.current = null; };
  });

  function speak(id: string, answer: string, spoken?: string) {
    setCaption(answer);
    setReply({ id, ...alinaSpeechVersion(answer, spoken) });
  }

  async function send(input: string) {
    const question = input.trim();
    if (!question || request.current) return;
    if (question.length > OPENCLAW_CHAT_MAX_CONTENT_CHARS) {
      setError("Meddelandet är för långt för ett samtal.");
      return;
    }
    const id = crypto.randomUUID();
    setError("");
    const expression = requestedAlinaExpression(question);
    setTurn({ id, expression });
    setReply(null);
    setShowFull(false);
    setSources([]);
    setDraft((current) => current.trim() === question ? "" : current);

    const order = expression ? null : demoCallOrder(state, question);
    if (order?.instruction) {
      studio.submit(order.instruction, state.selectedSection, true);
      speak(id, state.pending ? "Jag har lagt ändringen i demokön." : "Jag startar demobygget.");
      return;
    }
    if (order?.clarify) {
      const answer = "Vilken ändring vill du prova i den här versionen?";
      studio.recordCallReply(question, answer);
      speak(id, answer);
      return;
    }

    const run = studio.alinaRun.current;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    const history = state.messages.flatMap((message) =>
      message.role === "build" || (message.role === "user" && message.status === "dropped") ? [] :
        [{ role: message.role, content: message.text.slice(0, 800) }],
    ).slice(-8);
    const messages = [...history, { role: "user", content: question }];
    const intent = decideOpenClawRoutingIntent({ messages });
    setConsidering(intent === "review" || intent === "complex_build");
    try {
      const response = await requestDemoAlina("/api/demo/alina/chat", {
        workspace: describeDemo(studio), messages, surface,
      }, run, controller.signal);
      if (studio.alinaRun.current !== run || controller.signal.aborted) return;
      if (!response.ok) {
        const failure = await response.json().catch(() => ({}));
        if (controller.signal.aborted) return;
        setError(typeof failure.error === "string" ? failure.error : "Samtalet kunde inte slutföras. Försök igen.");
        setDraft((current) => current || question);
        return;
      }
      const result = await response.json();
      if (studio.alinaRun.current !== run || controller.signal.aborted) return;
      if (typeof result.answer !== "string" || !result.answer.trim()) throw new Error("answer");
      if (controller.signal.aborted) return;
      const suggestion = typeof result.proposal === "string" && result.proposal.trim()
        ? { instruction: result.proposal.trim(), versionId: state.activeVersionId, pendingSince: state.pending?.startedAt ?? null } : undefined;
      const links: string[] = Array.isArray(result.sources) ? result.sources.filter(
        (url: unknown) => typeof url === "string" && /^https?:\/\//i.test(url) && URL.canParse(url),
      ).slice(0, 6) : [];
      setSources(links);
      studio.recordCallReply(question, [result.answer, ...links].join("\n\n"), suggestion);
      speak(id, result.answer, typeof result.spoken === "string" ? result.spoken : undefined);
    } catch {
      if (!controller.signal.aborted) {
        setError("Samtalet kunde inte slutföras. Försök igen.");
        setDraft((current) => current || question);
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      request.current = null;
    }
  }

  return (
    <motion.section
      aria-label="Samtal med Alina"
      drag dragControls={dragControls} dragListener={false} dragMomentum={false} dragConstraints={constraintsRef}
      className="absolute top-3 right-3 z-40 max-h-[calc(100%-1.5rem)] max-w-[calc(100%-1.5rem)] overflow-auto rounded-2xl border border-white/15 bg-slate-900 text-slate-100 shadow-2xl"
    >
      <header className="flex items-center gap-2 px-3 py-2">
        <span className="flex flex-1 cursor-grab touch-none items-center gap-2 text-sm font-semibold" onPointerDown={(event) => dragControls.start(event)}>
          <GripHorizontal size={15} aria-hidden />Alina
        </span>
        <button type="button" aria-label={minimized ? "Visa Alina" : "Minimera samtalet"} className="rounded p-1.5 hover:bg-white/10" onClick={() => setMinimized(!minimized)}>
          {minimized ? <Maximize2 size={15} /> : <Minimize2 size={15} />}
        </button>
        <button type="button" aria-label="Avsluta samtalet" className="rounded p-1.5 text-rose-300 hover:bg-white/10" onClick={() => { request.current?.abort(); deliverTranscript.current = null; onClose(); }}>
          <PhoneOff size={16} />
        </button>
      </header>
      <div hidden={minimized} className="w-[min(21rem,calc(100vw-3rem))] max-w-full">
        <AlinaStage draft={draft} userTurn={turn?.id} expression={turn?.expression} reply={reply} waitingForModel={busy && considering} interrupted={Boolean(error)} />
        <div role="status" className="max-h-24 overflow-auto px-3 pt-1 text-sm">
          {error || (busy ? "Alina svarar…" : reply?.summary && !showFull ? reply.text : caption)}
        </div>
        {reply?.summary && !busy && !error && (
          <button type="button" aria-expanded={showFull} className="mx-3 mt-1 text-xs underline" onClick={() => setShowFull(!showFull)}>
            {showFull ? "Visa sammanfattningen" : "Läs hela svaret"}
          </button>
        )}
        {sources.length > 0 && (
          <ul aria-label="Källor" className="flex flex-wrap gap-x-3 px-3 text-xs">
            {sources.map((url) => <li key={url}><a className="underline" href={url} target="_blank" rel="noreferrer">{new URL(url).hostname}</a></li>)}
          </ul>
        )}
        {studio.activeVersion && !state.pending && !draft && !busy && !proposal && (
          <button type="button" className="mx-3 mt-2 rounded-full border border-white/20 px-3 py-1 text-xs"
            onClick={() => void send("Vilken liten ändring av dagens startbudskap passar min beställning? Ge mig ett konkret förslag att prova i demon.")}>
            Föreslå en liten ändring
          </button>
        )}
        {proposal && state.composerMode !== "ask" && !busy && (
          <button type="button" className="mx-3 mt-2 rounded-full border border-white/20 px-3 py-1 text-xs" onClick={() => void send("Bygg den")}>Bygg förslaget</button>
        )}
        <form className="flex items-center gap-2 p-3" onSubmit={(event) => { event.preventDefault(); void send(draft); }}>
          <VoiceRecorder compact language="sv" disabled={busy} onTranscript={(text) => deliverTranscript.current?.(text)} />
          <input aria-label="Skriv till Alina" placeholder="Skriv till Alina…" value={draft} onChange={(event) => setDraft(event.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black/20 px-2 py-2 text-sm" />
          <button type="submit" aria-label="Skicka till Alina" disabled={busy || !draft.trim()} className="rounded-lg bg-blue-600 p-2 disabled:opacity-40"><Send size={16} /></button>
        </form>
      </div>
    </motion.section>
  );
}
