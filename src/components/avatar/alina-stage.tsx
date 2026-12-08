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
};

export function AlinaStage({
  reply, draft, userTurn, expression, interrupted, waitingForModel, maxHeight = "40dvh", onUnavailable,
  skipWelcome = false, speakInitialReply = false,
}: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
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
    if (userTurn) target?.postMessage({ type: "alina:question", turn: userTurn, expression }, location.origin);
  }, [ready, userTurn, reply, expression]);
  useEffect(() => {
    if (ready && userTurn && (interrupted || waitingForModel))
      frame.current?.contentWindow?.postMessage({
        type: interrupted ? "alina:cancel" : "alina:wait", turn: userTurn,
      }, location.origin);
  }, [ready, userTurn, interrupted, waitingForModel]);
  useEffect(() => {
    if (!ready || !reply || lastSent.current === reply.id) return;
    frame.current?.contentWindow?.postMessage(
      { type: "alina:reply", text: reply.text, summary: reply.summary, turn: userTurn, readyAt: Date.now() },
      location.origin,
    );
    lastSent.current = reply.id;
  }, [ready, reply, userTurn]);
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
