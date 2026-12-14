/**
 * State of the library lab as one pure reducer: the conversation with Alina
 * (messages, questions with their proposals and trace), the session ticket,
 * the lane, the project text, the sketch with undo/redo, and which overlay or
 * panel is open.
 *
 * The sketch logic itself (`applySketchOp`) runs in the hook; the reducer only
 * receives finished sketches, so Alina's `sketch` events and the customer's
 * own changes land on the same undo stack.
 */

import type {
  LibraryBuildDirective,
  LibraryChatEvent,
  LibraryLane,
  LibraryProposal,
  LibraryTraceEvent,
  LibraryUsage,
} from "@/lib/alina-library/contract";
import type { LibrarySketch, SketchPhase } from "@/lib/alina-library/sketch/model";

/** Undo steps kept per session. */
export const SKETCH_HISTORY_LIMIT = 50;

export type QuestionStatus = "running" | "done" | "error" | "stopped";

export interface LabQuestion {
  id: string;
  text: string;
  askedAt: number;
  status: QuestionStatus;
  /** Latest gateway round reported. */
  round: number;
  trace: LibraryTraceEvent[];
  proposals: LibraryProposal[];
  usage: LibraryUsage | null;
  /** Labels of the sketch changes Alina made while answering. */
  sketchChanges: string[];
  /** Alina wrote a build directive in this answer. */
  wroteDirective: boolean;
  error: string | null;
}

export interface LabMessage {
  id: string;
  questionId: string;
  role: "customer" | "alina" | "notice";
  text: string;
  tone?: "info" | "error";
}

export interface SketchHistoryEntry {
  /** The sketch as it was before the change. */
  sketch: LibrarySketch;
  /** What the change did, e.g. "Lade till Prislista under Hero". */
  label: string;
  by: "alina" | "customer";
}

export interface LabSketchState {
  present: LibrarySketch;
  past: SketchHistoryEntry[];
  future: SketchHistoryEntry[];
}

export type LabOverlay =
  | { kind: "proposal"; questionId: string; proposalId: string }
  | { kind: "part"; partId: string }
  | null;

export type LabPanel = "whole" | "directive" | "style" | "trace" | null;

/** A refused sketch operation, shown next to the control that asked for it. */
export interface LabOpError {
  /** Which control: `part:p3`, `route:add`, `proposal:<q>:<id>`, `overlay` … */
  target: string;
  reason: string;
  needs: SketchPhase | null;
}

export interface LabState {
  session: string | null;
  lane: LibraryLane;
  project: { name: string; text: string };
  messages: LabMessage[];
  /** Oldest first. */
  questions: LabQuestion[];
  /** Id of the question Alina is answering right now. */
  running: string | null;
  sketch: LabSketchState;
  overlay: LabOverlay;
  panel: LabPanel;
  /** The latest directive Alina wrote herself. */
  alinaDirective: { directive: LibraryBuildDirective; questionId: string } | null;
  opError: LabOpError | null;
  /** Part that just landed on the sketch: it gets one short highlight. */
  highlight: string | null;
}

export type LabAction =
  | { type: "ask"; questionId: string; text: string; at: number }
  | { type: "event"; questionId: string; event: LibraryChatEvent }
  | { type: "notice"; questionId: string; text: string; tone: "info" | "error" }
  | { type: "end"; questionId: string; reason: "finished" | "stopped" | "failed"; message?: string }
  | { type: "new-conversation" }
  | { type: "lane"; lane: LibraryLane }
  | { type: "project"; project: Partial<LabState["project"]> }
  | { type: "sketch/commit"; sketch: LibrarySketch; label: string; by: "alina" | "customer"; highlight?: string | null }
  | { type: "sketch/load"; sketch: LibrarySketch }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "overlay"; overlay: LabOverlay }
  | { type: "panel"; panel: LabPanel }
  | { type: "op-error"; error: LabOpError | null }
  | { type: "highlight-done"; partId: string };

export function initLabState(sketch: LibrarySketch, overrides: Partial<Pick<LabState, "lane" | "project">> = {}): LabState {
  return {
    session: null,
    lane: overrides.lane ?? "balanced",
    project: overrides.project ?? { name: "", text: "" },
    messages: [],
    questions: [],
    running: null,
    sketch: { present: sketch, past: [], future: [] },
    overlay: null,
    panel: null,
    alinaDirective: null,
    opError: null,
    highlight: null,
  };
}

function pushHistory(state: LabSketchState, next: LibrarySketch, label: string, by: "alina" | "customer"): LabSketchState {
  const past = [...state.past, { sketch: state.present, label, by }];
  return {
    present: next,
    past: past.length > SKETCH_HISTORY_LIMIT ? past.slice(past.length - SKETCH_HISTORY_LIMIT) : past,
    future: [],
  };
}

/** The state with a new sketch; a part overlay whose part is no longer on the sketch closes. */
function withSketch(state: LabState, sketch: LabSketchState): LabState {
  const overlay = state.overlay;
  const gone = overlay?.kind === "part" && !sketch.present.parts.some((p) => p.id === overlay.partId);
  return { ...state, sketch, overlay: gone ? null : overlay };
}

function updateQuestion(state: LabState, id: string, patch: (q: LabQuestion) => LabQuestion): LabState {
  return { ...state, questions: state.questions.map((q) => (q.id === id ? patch(q) : q)) };
}

let messageCounter = 0;
function messageId(): string {
  messageCounter += 1;
  return `m${messageCounter}`;
}

/** Proposals of one answer, newest batch merged in; the same `@registry/name` is replaced, not doubled. */
function mergeProposals(current: LibraryProposal[], incoming: LibraryProposal[]): LibraryProposal[] {
  const byId = new Map(current.map((p) => [p.id, p]));
  for (const proposal of incoming) byId.set(proposal.id, proposal);
  return [...byId.values()];
}

function applyEvent(state: LabState, questionId: string, event: LibraryChatEvent): LabState {
  // Events of a question that is no longer being answered (stopped, or a new
  // conversation started) are dropped.
  if (state.running !== questionId) return state;
  switch (event.type) {
    case "session":
      // null: the server says this conversation cannot be continued.
      return { ...state, session: event.session };
    case "round":
      return updateQuestion(state, questionId, (q) => ({ ...q, round: Math.max(q.round, event.round) }));
    case "trace":
      return updateQuestion(state, questionId, (q) => ({
        ...q,
        round: Math.max(q.round, event.event.round),
        trace: [...q.trace, event.event],
      }));
    case "proposals":
      return updateQuestion(state, questionId, (q) => ({ ...q, proposals: mergeProposals(q.proposals, event.proposals) }));
    case "directive":
      return {
        ...updateQuestion(state, questionId, (q) => ({ ...q, wroteDirective: true })),
        alinaDirective: { directive: event.directive, questionId },
      };
    case "sketch": {
      const next = updateQuestion(state, questionId, (q) => ({ ...q, sketchChanges: [...q.sketchChanges, event.label] }));
      return { ...withSketch(next, pushHistory(state.sketch, event.sketch, event.label, "alina")), opError: null };
    }
    case "answer": {
      const text = event.text.trim();
      if (!text) return state;
      const existing = state.messages.findIndex((m) => m.questionId === questionId && m.role === "alina");
      if (existing === -1) {
        return { ...state, messages: [...state.messages, { id: messageId(), questionId, role: "alina", text }] };
      }
      const messages = state.messages.map((m, i) => (i === existing ? { ...m, text: `${m.text}\n\n${text}` } : m));
      return { ...state, messages };
    }
    case "done":
      return {
        ...updateQuestion(state, questionId, (q) => ({ ...q, status: "done", usage: event.usage })),
        running: null,
      };
    case "error":
      // A turn that did not end cleanly may leave the gateway's transcript broken: the next question starts anew.
      return {
        ...updateQuestion(state, questionId, (q) => ({ ...q, status: "error", error: event.message })),
        messages: [...state.messages, { id: messageId(), questionId, role: "notice", text: event.message, tone: "error" }],
        running: null,
        session: null,
      };
    default:
      return state;
  }
}

export function labReducer(state: LabState, action: LabAction): LabState {
  switch (action.type) {
    case "ask": {
      const question: LabQuestion = {
        id: action.questionId,
        text: action.text,
        askedAt: action.at,
        status: "running",
        round: 0,
        trace: [],
        proposals: [],
        usage: null,
        sketchChanges: [],
        wroteDirective: false,
        error: null,
      };
      return {
        ...state,
        questions: [...state.questions, question],
        messages: [...state.messages, { id: messageId(), questionId: action.questionId, role: "customer", text: action.text }],
        running: action.questionId,
      };
    }
    case "event":
      return applyEvent(state, action.questionId, action.event);
    case "notice":
      if (!state.questions.some((q) => q.id === action.questionId)) return state;
      return {
        ...state,
        messages: [
          ...state.messages,
          { id: messageId(), questionId: action.questionId, role: "notice", text: action.text, tone: action.tone },
        ],
      };
    case "end": {
      const question = state.questions.find((q) => q.id === action.questionId);
      if (!question || question.status !== "running") {
        return state.running === action.questionId ? { ...state, running: null } : state;
      }
      const status: QuestionStatus = action.reason === "stopped" ? "stopped" : "error";
      const text =
        action.reason === "stopped"
          ? "Du stoppade svaret. Det Alina hann hitta ligger kvar."
          : action.reason === "failed"
            ? (action.message ?? "Något gick fel när Alina svarade.")
            : "Svaret tog slut innan Alina var klar. Fråga igen.";
      return {
        ...updateQuestion(state, action.questionId, (q) => ({ ...q, status, error: status === "error" ? text : null })),
        messages: [
          ...state.messages,
          {
            id: messageId(),
            questionId: action.questionId,
            role: "notice",
            text,
            tone: action.reason === "stopped" ? "info" : "error",
          },
        ],
        running: state.running === action.questionId ? null : state.running,
        // Stopped, failed or cut short: the conversation is not continued.
        session: null,
      };
    }
    case "new-conversation":
      return {
        ...state,
        session: null,
        messages: [],
        questions: [],
        running: null,
        alinaDirective: null,
        overlay: state.overlay?.kind === "proposal" ? null : state.overlay,
        panel: state.panel === "trace" ? null : state.panel,
      };
    case "lane":
      return { ...state, lane: action.lane };
    case "project":
      return { ...state, project: { ...state.project, ...action.project } };
    case "sketch/commit":
      // Turn-taking: while Alina answers she works on the sketch she was sent, so the customer's changes wait.
      if (state.running && action.by === "customer") return state;
      return {
        ...withSketch(state, pushHistory(state.sketch, action.sketch, action.label, action.by)),
        opError: null,
        highlight: action.highlight ?? state.highlight,
      };
    case "sketch/load":
      return withSketch(state, { present: action.sketch, past: [], future: [] });
    case "undo": {
      const entry = state.sketch.past.at(-1);
      if (!entry || state.running) return state;
      return {
        ...withSketch(state, {
          present: entry.sketch,
          past: state.sketch.past.slice(0, -1),
          future: [{ sketch: state.sketch.present, label: entry.label, by: entry.by }, ...state.sketch.future],
        }),
        opError: null,
      };
    }
    case "redo": {
      const entry = state.sketch.future[0];
      if (!entry || state.running) return state;
      return {
        ...withSketch(state, {
          present: entry.sketch,
          past: [...state.sketch.past, { sketch: state.sketch.present, label: entry.label, by: entry.by }],
          future: state.sketch.future.slice(1),
        }),
        opError: null,
      };
    }
    case "overlay":
      return { ...state, overlay: action.overlay, opError: action.overlay ? state.opError : null };
    case "panel":
      return { ...state, panel: action.panel };
    case "op-error":
      return { ...state, opError: action.error };
    case "highlight-done":
      return state.highlight === action.partId ? { ...state, highlight: null } : state;
    default:
      return state;
  }
}

/** Questions that brought proposals, newest first: the proposals column. */
export function proposalGroups(state: Pick<LabState, "questions">): LabQuestion[] {
  return state.questions.filter((q) => q.proposals.length > 0).slice().reverse();
}

export function findProposal(
  state: Pick<LabState, "questions">,
  questionId: string,
  proposalId: string,
): LibraryProposal | null {
  return state.questions.find((q) => q.id === questionId)?.proposals.find((p) => p.id === proposalId) ?? null;
}

/** The project text Alina gets: name and description, within her limit. */
export function projectContext(project: LabState["project"]): string | undefined {
  const name = project.name.trim();
  const text = project.text.trim();
  const joined = [name ? `Projekt: ${name}` : "", text].filter(Boolean).join("\n\n");
  return joined ? joined.slice(0, 4_000) : undefined;
}
