"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { LibraryChatRequest, LibraryLane } from "@/lib/alina-library/contract";
import { LIBRARY_LIMITS } from "@/lib/alina-library/contract";
import type { LibrarySketch, SketchPhase } from "@/lib/alina-library/sketch/model";
import { createEmptySketch } from "@/lib/alina-library/sketch/operations";
import {
  initLabState,
  labReducer,
  projectContext,
  type LabAction,
  type LabPanel,
  type LabState,
} from "./lab-state";
import {
  browserStorage,
  labStorageKeys,
  readStoredLane,
  readStoredProject,
  writeStoredLane,
  writeStoredProject,
} from "./lab-storage";
import { describeStreamError, type LibraryTransport } from "./library-stream";

export type ApplyResult =
  | { ok: true; sketch: LibrarySketch; addedId: string | null }
  | { ok: false; reason: string; needs: SketchPhase | null };

let questionCounter = 0;

export function useLibraryLab(options: { transport: LibraryTransport; storageNamespace?: string; customerCatalogue?: boolean }) {
  const { transport, customerCatalogue } = options;
  const keys = useMemo(() => labStorageKeys(options.storageNamespace), [options.storageNamespace]);
  const [state, dispatch] = useReducer(labReducer, undefined, () => initLabState(createEmptySketch()));
  const stateRef = useRef(state);
  const abortRef = useRef<AbortController | null>(null);
  const [restored, setRestored] = useState<typeof keys | null>(null);
  const loaded = restored === keys;

  const send = useCallback((action: LabAction) => {
    stateRef.current = labReducer(stateRef.current, action);
    dispatch(action);
  }, []);

  useEffect(() => {
    const storage = browserStorage();
    const lane = readStoredLane(storage, keys.lane);
    if (lane) send({ type: "lane", lane });
    const project = readStoredProject(storage, keys.project);
    if (project) send({ type: "project", project });
    setRestored(keys);
  }, [keys, send]);

  useEffect(() => {
    if (loaded) writeStoredLane(browserStorage(), keys.lane, state.lane);
  }, [loaded, keys, state.lane]);

  useEffect(() => {
    if (!loaded) return;
    const timer = window.setTimeout(() => writeStoredProject(browserStorage(), keys.project, state.project), 400);
    return () => window.clearTimeout(timer);
  }, [loaded, keys, state.project]);

  // Stop a running answer when the lab goes away.
  useEffect(() => () => abortRef.current?.abort(), []);

  const ask = useCallback(
    (raw: string): boolean => {
      const text = raw.trim().slice(0, LIBRARY_LIMITS.maxQuestionChars);
      const current = stateRef.current;
      if (!text || current.running) return false;
      // The previous answer has ended (done or error) but its stream may still be closing: let it go.
      abortRef.current?.abort();
      questionCounter += 1;
      const questionId = `q${Date.now().toString(36)}-${questionCounter}`;
      const project = projectContext(current.project);
      const request: LibraryChatRequest = {
        question: text,
        lane: current.lane,
        customerCatalogue,
        ...(current.session ? { session: current.session } : {}),
        ...(project ? { project } : {}),
      };
      const controller = new AbortController();
      abortRef.current = controller;
      send({ type: "ask", questionId, text, at: Date.now() });

      void (async () => {
        try {
          for await (const event of transport(request, controller.signal)) {
            if (controller.signal.aborted) break;
            if (event.type === "sketch") continue;
            send({ type: "event", questionId, event });
          }
          send({ type: "end", questionId, reason: controller.signal.aborted ? "stopped" : "finished" });
        } catch (error) {
          send({
            type: "end",
            questionId,
            reason: controller.signal.aborted ? "stopped" : "failed",
            message: describeStreamError(error),
          });
        } finally {
          if (abortRef.current === controller) abortRef.current = null;
        }
      })();
      return true;
    },
    [transport, send, customerCatalogue],
  );

  const stop = useCallback(() => {
    const questionId = stateRef.current.running;
    abortRef.current?.abort();
    // End the turn now, also when the transport is slow to notice the abort; the stream's own end is then a no-op.
    if (questionId) send({ type: "end", questionId, reason: "stopped" });
  }, [send]);

  const newConversation = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    send({ type: "new-conversation" });
  }, [send]);

  return {
    state,
    ask,
    stop,
    newConversation,
    setLane: useCallback((lane: LibraryLane) => send({ type: "lane", lane }), [send]),
    setProject: useCallback((project: Partial<LabState["project"]>) => send({ type: "project", project }), [send]),
    setPanel: useCallback((panel: LabPanel) => send({ type: "panel", panel }), [send]),
  };
}
