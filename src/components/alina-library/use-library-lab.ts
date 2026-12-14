"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { LibraryChatRequest, LibraryLane } from "@/lib/alina-library/contract";
import { LIBRARY_LIMITS } from "@/lib/alina-library/contract";
import type { LibrarySketch, SketchOp, SketchPhase } from "@/lib/alina-library/sketch/model";
import { applySketchOp, createEmptySketch } from "@/lib/alina-library/sketch/operations";
import { parseSketch } from "@/lib/alina-library/sketch/schema";
import {
  initLabState,
  labReducer,
  projectContext,
  type LabAction,
  type LabOverlay,
  type LabPanel,
  type LabState,
} from "./lab-state";
import {
  browserStorage,
  labStorageKeys,
  readStoredLane,
  readStoredProject,
  readStoredSketch,
  writeStoredLane,
  writeStoredProject,
  writeStoredSketch,
} from "./lab-storage";
import { SKETCH_LOCKED_TEXT } from "./lab-text";
import { describeStreamError, type LibraryTransport } from "./library-stream";

export type ApplyResult =
  | { ok: true; sketch: LibrarySketch; addedId: string | null }
  | { ok: false; reason: string; needs: SketchPhase | null };

export interface LibraryLabController {
  state: LabState;
  /** The sketch as of now, also between renders (after an await). */
  current(): LibrarySketch;
  /** Starts a question. False when none was started: empty text, or Alina is still answering. */
  ask(question: string): boolean;
  /** Stops the running answer; the sketch can be changed again at once. */
  stop(): void;
  newConversation(): void;
  setLane(lane: LibraryLane): void;
  setProject(project: Partial<LabState["project"]>): void;
  /**
   * Runs the operations in order as the customer and commits them as one undo
   * step. When one is refused nothing changes and the reason is shown next to
   * `target`. While Alina answers, nothing is applied.
   */
  apply(ops: SketchOp[], target: string): ApplyResult;
  /** Undo and redo do nothing while Alina answers (the reducer refuses them). */
  undo(): void;
  redo(): void;
  /** "Töm skissen": a new empty sketch, undoable like any other change. */
  clearSketch(): void;
  openOverlay(overlay: LabOverlay): void;
  setPanel(panel: LabPanel): void;
  clearOpError(): void;
  highlightDone(partId: string): void;
}

let questionCounter = 0;

/** Wires the reducer to the transport, the sketch logic and browser storage. */
export function useLibraryLab(options: { transport: LibraryTransport; storageNamespace?: string }): LibraryLabController {
  const { transport } = options;
  const keys = useMemo(() => labStorageKeys(options.storageNamespace), [options.storageNamespace]);
  const [state, dispatch] = useReducer(labReducer, undefined, () => initLabState(createEmptySketch()));

  // The reducer state as of the latest action, advanced in the same call as the
  // dispatch (the reducer is pure). Code that runs between renders, after an
  // await or right after Alina's sketch arrived, never reads a stale sketch or
  // a stale turn. Every action goes through `send` so the two never part.
  const stateRef = useRef(state);
  const abortRef = useRef<AbortController | null>(null);
  // Which storage keys have been read back. State, not a ref: the writes below
  // wait for the render that already holds what was read, so they never write
  // the empty start sketch over the stored one (a ref let that happen in the
  // same commit, and a Strict Mode re-run then read the empty sketch back).
  const [restored, setRestored] = useState<typeof keys | null>(null);
  const loaded = restored === keys;

  const send = useCallback((action: LabAction) => {
    stateRef.current = labReducer(stateRef.current, action);
    dispatch(action);
  }, []);

  // Restore what this browser remembers, once, after the first paint (the
  // server render cannot know it, so reading it earlier would mismatch).
  useEffect(() => {
    const storage = browserStorage();
    const sketch = readStoredSketch(storage, keys.sketch);
    if (sketch) send({ type: "sketch/load", sketch });
    const lane = readStoredLane(storage, keys.lane);
    if (lane) send({ type: "lane", lane });
    const project = readStoredProject(storage, keys.project);
    if (project) send({ type: "project", project });
    setRestored(keys);
  }, [keys, send]);

  useEffect(() => {
    if (loaded) writeStoredSketch(browserStorage(), keys.sketch, state.sketch.present);
  }, [loaded, keys, state.sketch.present]);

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
        sketch: current.sketch.present,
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
            if (event.type === "sketch") {
              const sketch = parseSketch(event.sketch);
              if (!sketch) {
                send({
                  type: "notice",
                  questionId,
                  tone: "error",
                  text: "Alina skickade en skiss som inte gick att läsa. Skissen är oförändrad.",
                });
                continue;
              }
              send({ type: "event", questionId, event: { ...event, sketch } });
              continue;
            }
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
    [transport, send],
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

  const apply = useCallback(
    (ops: SketchOp[], target: string): ApplyResult => {
      const start = stateRef.current;
      if (start.running) {
        send({ type: "op-error", error: { target, reason: SKETCH_LOCKED_TEXT, needs: null } });
        return { ok: false, reason: SKETCH_LOCKED_TEXT, needs: null };
      }
      let working = start.sketch.present;
      const labels: string[] = [];
      let addedId: string | null = null;
      for (const op of ops) {
        const before = new Set(working.parts.map((p) => p.id));
        const result = applySketchOp(working, op, "customer");
        if (!result.ok) {
          send({ type: "op-error", error: { target, reason: result.reason, needs: result.needs } });
          return { ok: false, reason: result.reason, needs: result.needs };
        }
        if (op.op === "add_part") addedId = result.sketch.parts.find((p) => !before.has(p.id))?.id ?? addedId;
        working = result.sketch;
        if (result.label) labels.push(result.label);
      }
      if (working === start.sketch.present) return { ok: true, sketch: working, addedId };
      send({
        type: "sketch/commit",
        sketch: working,
        label: labels.join(", ") || "Ändrade skissen",
        by: "customer",
        highlight: addedId,
      });
      return { ok: true, sketch: working, addedId };
    },
    [send],
  );

  const clearSketch = useCallback(() => {
    const current = stateRef.current;
    const name = current.project.name.trim() || current.sketch.present.name || undefined;
    send({ type: "sketch/commit", sketch: createEmptySketch(name), label: "Tömde skissen", by: "customer" });
  }, [send]);

  const current = useCallback(() => stateRef.current.sketch.present, []);

  return {
    state,
    current,
    ask,
    stop,
    newConversation,
    setLane: useCallback((lane: LibraryLane) => send({ type: "lane", lane }), [send]),
    setProject: useCallback((project: Partial<LabState["project"]>) => send({ type: "project", project }), [send]),
    apply,
    undo: useCallback(() => send({ type: "undo" }), [send]),
    redo: useCallback(() => send({ type: "redo" }), [send]),
    clearSketch,
    openOverlay: useCallback((overlay: LabOverlay) => send({ type: "overlay", overlay }), [send]),
    setPanel: useCallback((panel: LabPanel) => send({ type: "panel", panel }), [send]),
    clearOpError: useCallback(() => send({ type: "op-error", error: null }), [send]),
    highlightDone: useCallback((partId: string) => send({ type: "highlight-done", partId }), [send]),
  };
}
