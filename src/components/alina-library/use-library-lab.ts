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
  basisWithSketch,
  browserStorage,
  labStorageKeys,
  projectSketchStore,
  readStoredLane,
  readStoredProject,
  readStoredSketch,
  writeStoredLane,
  writeStoredProject,
  writeStoredSketch,
  type ProjectBasis,
  type ProjectSketchStore,
} from "./lab-storage";
import { SKETCH_LOCKED_TEXT } from "./lab-text";
import { describeStreamError, type LibraryTransport } from "./library-stream";

export type ApplyResult =
  | { ok: true; sketch: LibrarySketch; addedId: string | null }
  | { ok: false; reason: string; needs: SketchPhase | null };

/** A sketch change from Alina that was not applied, because the basis moved on after her question was asked. */
export interface AlinaSketchProposal {
  sketch: LibrarySketch;
  label: string;
  /** The basis revision her question was asked from. */
  baseRevision: number | null;
}

/**
 * Where the sketch is kept. `browser`: this browser only (no project).
 * `project`: the project's build basis on the server, saved from the revision
 * the lab last saw.
 */
export interface ProjectSketchState {
  mode: "browser" | "project";
  /** `stale`: the basis was saved from elsewhere; nothing is saved until `resolveStale`. */
  status: "loading" | "ready" | "saving" | "stale" | "error";
  /** The server revision the lab last read or saved; null before the project's first draft. */
  revision: number | null;
  message: string | null;
  proposal: AlinaSketchProposal | null;
}

/** Customer changes are saved after this pause; Alina's in the same way. */
export const PROJECT_SKETCH_SAVE_DEBOUNCE_MS = 600;

const LATE_ALINA_TEXT =
  "Skissen hade ändrats sedan frågan ställdes, så Alinas ändring är inte tillämpad. Den ligger som förslag ovanför skissen.";

export interface LibraryLabController {
  state: LabState;
  /** Where the sketch is kept and how its saving goes. */
  projectSketch: ProjectSketchState;
  /** Uses Alina's late change as the customer's own (saved on top of the current revision). */
  applyAlinaProposal(): void;
  dismissAlinaProposal(): void;
  /** After a stale save: `server` loads the saved sketch, `mine` saves this one on top of it. */
  resolveStale(keep: "server" | "mine"): void;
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

export interface UseLibraryLabOptions {
  transport: LibraryTransport;
  storageNamespace?: string;
  /** The project whose build basis holds the sketch; without one the sketch stays in this browser. */
  projectId?: string | null;
  /** Reads and saves the project's basis. Defaults to the preparation routes. */
  projectStore?: ProjectSketchStore;
  saveDebounceMs?: number;
}

/** The sync with the project's basis, for one project id. Mutable: read between renders and after awaits. */
interface ProjectSync {
  projectId: string;
  /** The server's revision as last read or saved; null before the first draft. */
  server: ProjectBasis | null;
  /** The sketch as last read or saved. Null until the first read succeeded: nothing is saved before that. */
  saved: LibrarySketch | null;
  status: ProjectSketchState["status"];
  /** Who made the change that waits for its save. */
  author: "customer" | "alina";
  lastAlinaLabel: string;
  inflight: Promise<void> | null;
  timer: number | null;
  /** The running question: the revision it was asked from, and that revision as this lab's own saves moved it. */
  turn: { questionId: string; base: number | null; chain: number | null; noticed: boolean } | null;
  stale: ProjectBasis | null;
  proposal: AlinaSketchProposal | null;
  /**
   * The save that has not had an ok or stale answer yet: the same content
   * from the same revision is resent with the same id, so a lost answer to a
   * save that went through is replayed by the server, not refused as stale.
   */
  pending: { sketch: LibrarySketch; baseRevision: number | null; by: "customer" | "alina"; saveId: string } | null;
  /** An Alina change is on the board but not saved yet. */
  unsavedAlina: boolean;
}

const PROJECT_LOAD_ERROR = "Projektets skiss kunde inte läsas. Inget sparas förrän den gått att läsa.";
const STALE_TEXT = "Skissen har sparats från annat håll sedan du läste den. Läs in den sparade, eller spara din över den.";

/** True when Alina's change was made from the revision the lab still stands on. */
function freshAlinaChange(sync: ProjectSync, questionId: string, baseRevision: number | null): boolean {
  const turn = sync.turn;
  return Boolean(
    turn &&
      // While a save is stale nothing on the board can be saved: Alina's change waits as a proposal.
      sync.status !== "stale" &&
      turn.questionId === questionId &&
      turn.base === baseRevision &&
      (sync.server?.revision ?? null) === turn.chain,
  );
}

/** Wires the reducer to the transport, the sketch logic and where the sketch is kept. */
export function useLibraryLab(options: UseLibraryLabOptions): LibraryLabController {
  const { transport } = options;
  const projectId = options.projectId?.trim() || null;
  const store = options.projectStore ?? projectSketchStore;
  const debounceMs = options.saveDebounceMs ?? PROJECT_SKETCH_SAVE_DEBOUNCE_MS;
  const keys = useMemo(() => labStorageKeys(options.storageNamespace), [options.storageNamespace]);
  const [state, dispatch] = useReducer(labReducer, undefined, () => initLabState(createEmptySketch()));
  const [projectSketch, setProjectSketch] = useState<ProjectSketchState>(() => ({
    mode: projectId ? "project" : "browser",
    status: projectId ? "loading" : "ready",
    revision: null,
    message: null,
    proposal: null,
  }));

  // The reducer state as of the latest action, advanced in the same call as the
  // dispatch (the reducer is pure). Code that runs between renders, after an
  // await or right after Alina's sketch arrived, never reads a stale sketch or
  // a stale turn. Every action goes through `send` so the two never part.
  const stateRef = useRef(state);
  const abortRef = useRef<AbortController | null>(null);
  const syncRef = useRef<ProjectSync | null>(null);
  // Which storage keys have been read back. State, not a ref: the writes below
  // wait for the render that already holds what was read, so they never write
  // the empty start sketch over the stored one (a ref let that happen in the
  // same commit, and a Strict Mode re-run then read the empty sketch back).
  const [restored, setRestored] = useState<typeof keys | null>(null);
  const loaded = restored === keys;

  const send = useCallback((action: LabAction) => {
    const before = stateRef.current.sketch.present;
    stateRef.current = labReducer(stateRef.current, action);
    dispatch(action);
    const sync = syncRef.current;
    // A load is what the server (or storage) already holds; every other change waits for its save.
    if (sync && action.type !== "sketch/load" && stateRef.current.sketch.present !== before) {
      sync.author = action.type === "event" || (action.type === "sketch/commit" && action.by === "alina") ? "alina" : "customer";
      if (sync.author === "alina") sync.unsavedAlina = true;
    }
  }, []);

  const publish = useCallback((sync: ProjectSync, patch: Partial<ProjectSketchState>) => {
    if (syncRef.current !== sync) return;
    setProjectSketch((previous) => ({
      ...previous,
      status: sync.status,
      revision: sync.server?.revision ?? null,
      proposal: sync.proposal,
      ...patch,
    }));
  }, []);

  /** Puts the server's revision on the board: what it holds is then what is saved. */
  const adoptServer = useCallback(
    (sync: ProjectSync, current: ProjectBasis | null) => {
      sync.server = current;
      const sketch = current?.basis.sketch ? parseSketch(current.basis.sketch) : null;
      send({ type: "sketch/load", sketch: sketch ?? createEmptySketch(stateRef.current.sketch.present.name || undefined) });
      sync.saved = stateRef.current.sketch.present;
    },
    [send],
  );

  const scheduleRef = useRef<(sync: ProjectSync) => void>(() => {});

  /**
   * Saves the waiting change now, one request at a time, from the revision the
   * lab last saw. A stale answer never overwrites: the customer's own change
   * waits for `resolveStale`; Alina's becomes a proposal and the saved sketch
   * comes back. `leaving`: the lab is closing, and the waiting change is still
   * sent (after the save in flight) even though nothing is shown any more.
   */
  const flush = useCallback(
    async (sync: ProjectSync, options: { leaving?: boolean } = {}): Promise<void> => {
      if (sync.timer !== null) {
        window.clearTimeout(sync.timer);
        sync.timer = null;
      }
      while (sync.inflight) await sync.inflight;
      if ((!options.leaving && syncRef.current !== sync) || sync.saved === null || sync.status === "stale") return;
      const sketch = stateRef.current.sketch.present;
      if (sketch === sync.saved) return;
      const by = sync.author;
      const baseRevision = sync.server?.revision ?? null;
      const basis = basisWithSketch(sync.server?.basis ?? null, sketch);
      const same = sync.pending;
      const saveId = same && same.sketch === sketch && same.baseRevision === baseRevision && same.by === by
        ? same.saveId
        : globalThis.crypto.randomUUID();
      sync.pending = { sketch, baseRevision, by, saveId };
      sync.status = "saving";
      publish(sync, {});
      const run = (async () => {
        const result = await store.save(sync.projectId, { baseRevision, saveId, by, basis });
        // The bookkeeping is kept also after leaving, so a last waiting change is sent from the right revision.
        if (result.ok) {
          sync.pending = null;
          sync.server = { revision: result.revision, basis };
          sync.saved = sketch;
          if (stateRef.current.sketch.present === sketch) sync.unsavedAlina = false;
          if (sync.turn && sync.turn.chain === baseRevision) sync.turn.chain = result.revision;
          sync.status = "ready";
          publish(sync, { message: null });
          return;
        }
        if (result.reason === "error") {
          // The same content is resent with the same id.
          sync.status = "error";
          publish(sync, { message: result.message });
          return;
        }
        sync.pending = null;
        if (by === "alina") {
          sync.proposal = { sketch, label: sync.lastAlinaLabel || "Alinas ändring", baseRevision };
          sync.unsavedAlina = false;
          if (syncRef.current === sync) adoptServer(sync, result.current);
          sync.status = "ready";
          publish(sync, { message: LATE_ALINA_TEXT });
          return;
        }
        sync.stale = result.current;
        sync.status = "stale";
        publish(sync, { message: STALE_TEXT });
      })();
      sync.inflight = run;
      try {
        await run;
      } finally {
        if (sync.inflight === run) sync.inflight = null;
      }
      // A change made while the save ran goes out after it. (The status was set by the save that just ended.)
      const after = sync.status as ProjectSketchState["status"];
      if (syncRef.current === sync && after === "ready" && stateRef.current.sketch.present !== sync.saved) {
        scheduleRef.current(sync);
      }
    },
    [store, publish, adoptServer],
  );

  const schedule = useCallback(
    (sync: ProjectSync) => {
      if (sync.timer !== null) window.clearTimeout(sync.timer);
      sync.timer = window.setTimeout(() => {
        sync.timer = null;
        void flush(sync);
      }, debounceMs);
    },
    [flush, debounceMs],
  );
  useEffect(() => {
    scheduleRef.current = schedule;
  }, [schedule]);

  // Restore what this browser remembers, once, after the first paint (the
  // server render cannot know it, so reading it earlier would mismatch). With
  // a project, the sketch comes from the project instead.
  useEffect(() => {
    const storage = browserStorage();
    if (!projectId) {
      const sketch = readStoredSketch(storage, keys.sketch);
      if (sketch) send({ type: "sketch/load", sketch });
    }
    const lane = readStoredLane(storage, keys.lane);
    if (lane) send({ type: "lane", lane });
    const project = readStoredProject(storage, keys.project);
    if (project) send({ type: "project", project });
    setRestored(keys);
  }, [keys, send, projectId]);

  // Read the project's basis; until that succeeds nothing is saved, so a failed read never overwrites.
  useEffect(() => {
    if (!projectId) {
      syncRef.current = null;
      setProjectSketch({ mode: "browser", status: "ready", revision: null, message: null, proposal: null });
      return;
    }
    const sync: ProjectSync = {
      projectId,
      server: null,
      saved: null,
      status: "loading",
      author: "customer",
      lastAlinaLabel: "",
      inflight: null,
      timer: null,
      turn: null,
      stale: null,
      proposal: null,
      pending: null,
      unsavedAlina: false,
    };
    syncRef.current = sync;
    setProjectSketch({ mode: "project", status: "loading", revision: null, message: null, proposal: null });
    void store.read(projectId).then((result) => {
      if (syncRef.current !== sync) return;
      if (!result.ok) {
        sync.status = "error";
        publish(sync, { message: result.message || PROJECT_LOAD_ERROR });
        return;
      }
      adoptServer(sync, result.draft);
      sync.status = "ready";
      publish(sync, { message: null });
    });
    return () => {
      // Leaving: a waiting change is still sent, also one made while a save was in flight.
      if (sync.saved !== null && stateRef.current.sketch.present !== sync.saved) void flush(sync, { leaving: true });
      else if (sync.timer !== null) window.clearTimeout(sync.timer);
      if (syncRef.current === sync) syncRef.current = null;
    };
  }, [projectId, store, publish, adoptServer, flush]);

  useEffect(() => {
    if (loaded && !projectId) writeStoredSketch(browserStorage(), keys.sketch, state.sketch.present);
  }, [loaded, keys, state.sketch.present, projectId]);

  useEffect(() => {
    const sync = syncRef.current;
    if (!sync || sync.saved === null || sync.status === "stale" || sync.status === "loading") return;
    if (state.sketch.present !== sync.saved) schedule(sync);
  }, [state.sketch.present, schedule]);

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
      const sync = syncRef.current;
      // While the project's sketch is being read, Alina would work on a sketch that is about to be replaced.
      if (!text || current.running || sync?.status === "loading") return false;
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
          let sent = request;
          if (sync) {
            // The customer's waiting change is saved first, so the question is asked from the revision it made.
            await flush(sync);
            const base = sync.server?.revision ?? null;
            sync.turn = { questionId, base, chain: base, noticed: false };
            sent = { ...request, baseRevision: base };
          }
          for await (const event of transport(sent, controller.signal)) {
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
              if (sync && syncRef.current === sync) {
                if (!freshAlinaChange(sync, questionId, event.baseRevision ?? null)) {
                  // Made from an older revision: shown as a proposal, never applied by itself.
                  sync.proposal = { sketch, label: event.label, baseRevision: event.baseRevision ?? null };
                  publish(sync, {});
                  if (sync.turn && !sync.turn.noticed) {
                    sync.turn.noticed = true;
                    send({ type: "notice", questionId, tone: "info", text: LATE_ALINA_TEXT });
                  }
                  continue;
                }
                sync.lastAlinaLabel = event.label;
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
          if (sync?.turn?.questionId === questionId) sync.turn = null;
        }
      })();
      return true;
    },
    [transport, send, flush, publish],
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

  const applyAlinaProposal = useCallback(() => {
    const sync = syncRef.current;
    const proposal = sync?.proposal;
    if (!sync || !proposal || stateRef.current.running) return;
    sync.proposal = null;
    send({ type: "sketch/commit", sketch: proposal.sketch, label: `Använde Alinas förslag: ${proposal.label}`, by: "customer" });
    publish(sync, { message: null });
  }, [send, publish]);

  const dismissAlinaProposal = useCallback(() => {
    const sync = syncRef.current;
    if (!sync?.proposal) return;
    sync.proposal = null;
    publish(sync, { message: null });
  }, [publish]);

  const resolveStale = useCallback(
    (keep: "server" | "mine") => {
      const sync = syncRef.current;
      if (!sync || sync.status !== "stale") return;
      const server = sync.stale;
      sync.stale = null;
      if (keep === "server" && sync.unsavedAlina) {
        // Alina's change on the board was never saved: it is kept as a proposal, not dropped with the rest.
        sync.proposal = {
          sketch: stateRef.current.sketch.present,
          label: sync.lastAlinaLabel || "Alinas ändring",
          baseRevision: sync.server?.revision ?? null,
        };
        sync.unsavedAlina = false;
      }
      if (keep === "server") adoptServer(sync, server);
      else sync.server = server;
      sync.status = "ready";
      publish(sync, { message: null });
      if (keep === "mine") void flush(sync);
    },
    [adoptServer, publish, flush],
  );

  return {
    state,
    projectSketch,
    applyAlinaProposal,
    dismissAlinaProposal,
    resolveStale,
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
