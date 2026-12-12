"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import type { LibraryChatRequest, LibraryLane } from "@/lib/alina-library/contract";
import { LIBRARY_LIMITS } from "@/lib/alina-library/contract";
import type { LibrarySketch, SketchOp, SketchPhase } from "@/lib/alina-library/sketch/model";
import { applySketchOp, createEmptySketch } from "@/lib/alina-library/sketch/operations";
import { parseSketch } from "@/lib/alina-library/sketch/schema";
import {
  initLabState,
  labReducer,
  projectContext,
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
import { describeStreamError, type LibraryTransport } from "./library-stream";

export type ApplyResult =
  | { ok: true; sketch: LibrarySketch; addedId: string | null }
  | { ok: false; reason: string; needs: SketchPhase | null };

export interface LibraryLabController {
  state: LabState;
  /** The sketch as of now, also between renders (after an await). */
  current(): LibrarySketch;
  ask(question: string): void;
  stop(): void;
  newConversation(): void;
  setLane(lane: LibraryLane): void;
  setProject(project: Partial<LabState["project"]>): void;
  /**
   * Runs the operations in order as the customer and commits them as one undo
   * step. When one is refused nothing changes and the reason is shown next to
   * `target`.
   */
  apply(ops: SketchOp[], target: string): ApplyResult;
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

  const stateRef = useRef(state);
  const presentRef = useRef(state.sketch.present);
  const abortRef = useRef<AbortController | null>(null);
  const loadedRef = useRef(false);

  useEffect(() => {
    stateRef.current = state;
    presentRef.current = state.sketch.present;
  }, [state]);

  // Restore what this browser remembers, once, after the first paint (the
  // server render cannot know it, so reading it earlier would mismatch).
  useEffect(() => {
    const storage = browserStorage();
    const sketch = readStoredSketch(storage, keys.sketch);
    if (sketch) {
      presentRef.current = sketch;
      dispatch({ type: "sketch/load", sketch });
    }
    const lane = readStoredLane(storage, keys.lane);
    if (lane) dispatch({ type: "lane", lane });
    const project = readStoredProject(storage, keys.project);
    if (project) dispatch({ type: "project", project });
    loadedRef.current = true;
  }, [keys]);

  useEffect(() => {
    if (loadedRef.current) writeStoredSketch(browserStorage(), keys.sketch, state.sketch.present);
  }, [keys, state.sketch.present]);

  useEffect(() => {
    if (loadedRef.current) writeStoredLane(browserStorage(), keys.lane, state.lane);
  }, [keys, state.lane]);

  useEffect(() => {
    if (!loadedRef.current) return;
    const timer = window.setTimeout(() => writeStoredProject(browserStorage(), keys.project, state.project), 400);
    return () => window.clearTimeout(timer);
  }, [keys, state.project]);

  // Stop a running answer when the lab goes away.
  useEffect(() => () => abortRef.current?.abort(), []);

  const ask = useCallback(
    (raw: string) => {
      const text = raw.trim().slice(0, LIBRARY_LIMITS.maxQuestionChars);
      if (!text || stateRef.current.running || abortRef.current) return;
      questionCounter += 1;
      const questionId = `q${Date.now().toString(36)}-${questionCounter}`;
      const current = stateRef.current;
      const project = projectContext(current.project);
      const request: LibraryChatRequest = {
        question: text,
        lane: current.lane,
        sketch: presentRef.current,
        ...(current.session ? { session: current.session } : {}),
        ...(project ? { project } : {}),
      };
      const controller = new AbortController();
      abortRef.current = controller;
      dispatch({ type: "ask", questionId, text, at: Date.now() });

      void (async () => {
        try {
          for await (const event of transport(request, controller.signal)) {
            if (controller.signal.aborted) break;
            if (event.type === "sketch") {
              const sketch = parseSketch(event.sketch);
              if (!sketch) {
                dispatch({
                  type: "notice",
                  questionId,
                  tone: "error",
                  text: "Alina skickade en skiss som inte gick att läsa. Skissen är oförändrad.",
                });
                continue;
              }
              dispatch({ type: "event", questionId, event: { ...event, sketch } });
              continue;
            }
            dispatch({ type: "event", questionId, event });
          }
          dispatch({ type: "end", questionId, reason: controller.signal.aborted ? "stopped" : "finished" });
        } catch (error) {
          dispatch({
            type: "end",
            questionId,
            reason: controller.signal.aborted ? "stopped" : "failed",
            message: describeStreamError(error),
          });
        } finally {
          if (abortRef.current === controller) abortRef.current = null;
        }
      })();
    },
    [transport],
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const newConversation = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    dispatch({ type: "new-conversation" });
  }, []);

  const apply = useCallback((ops: SketchOp[], target: string): ApplyResult => {
    let working = presentRef.current;
    const labels: string[] = [];
    let addedId: string | null = null;
    for (const op of ops) {
      const before = new Set(working.parts.map((p) => p.id));
      const result = applySketchOp(working, op, "customer");
      if (!result.ok) {
        dispatch({ type: "op-error", error: { target, reason: result.reason, needs: result.needs } });
        return { ok: false, reason: result.reason, needs: result.needs };
      }
      if (op.op === "add_part") addedId = result.sketch.parts.find((p) => !before.has(p.id))?.id ?? addedId;
      working = result.sketch;
      if (result.label) labels.push(result.label);
    }
    if (working === presentRef.current) return { ok: true, sketch: working, addedId };
    presentRef.current = working;
    dispatch({
      type: "sketch/commit",
      sketch: working,
      label: labels.join(", ") || "Ändrade skissen",
      by: "customer",
      highlight: addedId,
    });
    return { ok: true, sketch: working, addedId };
  }, []);

  const clearSketch = useCallback(() => {
    const name = stateRef.current.project.name.trim() || presentRef.current.name || undefined;
    const sketch = createEmptySketch(name);
    presentRef.current = sketch;
    dispatch({ type: "sketch/commit", sketch, label: "Tömde skissen", by: "customer" });
  }, []);

  const current = useCallback(() => presentRef.current, []);

  return {
    state,
    current,
    ask,
    stop,
    newConversation,
    setLane: useCallback((lane: LibraryLane) => dispatch({ type: "lane", lane }), []),
    setProject: useCallback((project: Partial<LabState["project"]>) => dispatch({ type: "project", project }), []),
    apply,
    undo: useCallback(() => dispatch({ type: "undo" }), []),
    redo: useCallback(() => dispatch({ type: "redo" }), []),
    clearSketch,
    openOverlay: useCallback((overlay: LabOverlay) => dispatch({ type: "overlay", overlay }), []),
    setPanel: useCallback((panel: LabPanel) => dispatch({ type: "panel", panel }), []),
    clearOpError: useCallback(() => dispatch({ type: "op-error", error: null }), []),
    highlightDone: useCallback((partId: string) => dispatch({ type: "highlight-done", partId }), []),
  };
}
