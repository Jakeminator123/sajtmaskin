"use client";

import { useEffect, useRef, useState } from "react";
import type { AlinaExpression } from "@/lib/avatar/alina-expression";

type Props = {
  reply: { id: string; text: string; summary: boolean } | null;
  draft: string;
  userTurn?: string;
  expression?: AlinaExpression;
  interrupted?: boolean;
  waitingForModel?: boolean;
  /** Tallest the scene may be (CSS length); the width follows its format. */
  maxHeight?: string;
  /** The scene cannot speak (cap, talserver error): the parent goes back to text (H30). */
  onUnavailable?: () => void;
  /** The scene skips its own welcome and entrance (`greet=0`): the parent says the first line (H30 PR B). */
  skipWelcome?: boolean;
  /** Say the reply that is there at mount. By default it stays silent, as in the builder and chat panel. */
  speakInitialReply?: boolean;
  /**
   * The scene is speaking or preparing a reply (`alina:busy`). False again when
   * it unmounts. The builder cube waits for false before it moves the scene.
   */
  onBusyChange?: (busy: boolean) => void;
  /** Whether replies become speech. Default `on`; see `AlinaSpeech`. */
  speech?: AlinaSpeech;
};

/**
 * `on`: each new reply is said (a paid speech job). `finish`: what she is
 * saying is finished, nothing new starts (the scene is out of sight in the
 * builder cube). `off`: she stops and says nothing (voice switched off, scene
 * hidden). A reply that arrives while not `on` is never said later.
 */
export type AlinaSpeech = "on" | "finish" | "off";

export function AlinaStage({
  reply, draft, userTurn, expression, interrupted, waitingForModel, maxHeight = "40dvh", onUnavailable,
  skipWelcome = false, speakInitialReply = false, onBusyChange, speech = "on",
}: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const busyChange = useRef(onBusyChange);
  useEffect(() => {
    busyChange.current = onBusyChange;
  });
  useEffect(() => () => busyChange.current?.(false), []);
  const [ready, setReady] = useState(false);
  const [ratio, setRatio] = useState(16 / 9);
  const silentAtMount = reply && !speakInitialReply;
  const lastSent = useRef(silentAtMount ? reply.id : "");
  const initialTurn = useRef(speakInitialReply ? undefined : userTurn);
  const lastTurn = useRef(silentAtMount ? userTurn : undefined);
  const lastDraft = useRef(draft);
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === "alina:ready") setReady(true);
      if (event.data?.type === "alina:unavailable") onUnavailable?.();
      if (event.data?.type === "alina:busy") busyChange.current?.(event.data.busy === true);
      if (event.data?.type === "alina:format") {
        setRatio(
          event.data.format === "portrait" ? 3 / 4 : event.data.format === "square" ? 1 : 16 / 9,
        );
      }
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [onUnavailable]);
  useEffect(() => {
    if (!ready) return;
    if (draft && draft !== lastDraft.current)
      frame.current?.contentWindow?.postMessage({ type: "alina:activity" }, location.origin);
    lastDraft.current = draft;
  }, [draft, ready]);
  useEffect(() => {
    if (!ready || lastTurn.current === userTurn) return;
    // Opening a previous question is passive. If an in-flight answer arrives
    // after mount, establish its turn just before forwarding the new reply.
    if (userTurn && !lastTurn.current && userTurn === initialTurn.current && !reply) return;
    const target = frame.current?.contentWindow;
    if (lastTurn.current) target?.postMessage({ type: "alina:cancel", turn: lastTurn.current }, location.origin);
    lastTurn.current = userTurn;
    if (userTurn && speech === "on") target?.postMessage({ type: "alina:question", turn: userTurn, expression }, location.origin);
  }, [ready, userTurn, reply, expression, speech]);
  useEffect(() => {
    if (ready && userTurn && (interrupted || (waitingForModel && speech === "on")))
      frame.current?.contentWindow?.postMessage({
        type: interrupted ? "alina:cancel" : "alina:wait", turn: userTurn,
      }, location.origin);
  }, [ready, userTurn, interrupted, waitingForModel, speech]);
  useEffect(() => {
    if (!ready || !reply || lastSent.current === reply.id) return;
    // Not `on`: the reply stays text and is never said later. A waiting line
    // for its question stops. `on`: she counts as busy from this moment; the
    // scene confirms or clears it (`alina:busy`), so a face switch in between
    // cannot cut the reply.
    if (speech === "on") busyChange.current?.(true);
    frame.current?.contentWindow?.postMessage(
      speech === "on"
        ? { type: "alina:reply", text: reply.text, summary: reply.summary, turn: userTurn, readyAt: Date.now() }
        : { type: "alina:cancel", turn: userTurn },
      location.origin,
    );
    lastSent.current = reply.id;
  }, [ready, reply, userTurn, speech]);
  useEffect(() => {
    // Voice off or scene hidden: she stops at once.
    if (ready && speech === "off" && lastTurn.current)
      frame.current?.contentWindow?.postMessage({ type: "alina:cancel", turn: lastTurn.current }, location.origin);
  }, [ready, speech]);
  return (
    <div className="shrink-0 px-1">
      <iframe
        ref={frame}
        title="Alina i studion"
        src={"/video/alina/presenter-v2/SCEN/index.html?embed=1" + (skipWelcome ? "&greet=0" : "")}
        allow="autoplay"
        style={{
          colorScheme: "dark",
          aspectRatio: ratio,
          width: `min(100%, calc(${maxHeight} * ${ratio}))`,
        }}
        className="mx-auto block border-0"
      />
    </div>
  );
}
