import { describe, expect, it } from "vitest";
import type { LibraryChatEvent, LibraryProposal } from "@/lib/alina-library/contract";
import type { LibrarySketch } from "@/lib/alina-library/sketch/model";
import { createEmptySketch } from "@/lib/alina-library/sketch/operations";
import {
  SKETCH_HISTORY_LIMIT,
  findProposal,
  initLabState,
  labReducer,
  projectContext,
  proposalGroups,
  type LabAction,
  type LabState,
} from "./lab-state";

function sketchAt(revision: number, name = "Salong"): LibrarySketch {
  return { ...createEmptySketch(name), revision };
}

function proposal(name: string, title = name): LibraryProposal {
  return {
    id: `@shadcn/${name}`,
    ref: { registry: "@shadcn", name },
    title,
    why: "Passar en lugn frisörsajt.",
    placement: "Startsidan, överst",
    adaptations: [],
    facts: {
      exists: true,
      type: "registry:block",
      description: null,
      fileCount: 2,
      files: ["a.tsx", "b.tsx"],
      dependencies: [],
      registryDependencies: [],
      license: "MIT",
      sourceUrl: null,
      compatibility: "candidate",
      compatibilityReasons: [],
    },
  };
}

function run(state: LabState, ...actions: LabAction[]): LabState {
  return actions.reduce(labReducer, state);
}

const ev = (questionId: string, event: LibraryChatEvent): LabAction => ({ type: "event", questionId, event });

describe("labReducer: the conversation", () => {
  it("turns a question and its events into messages, proposals, trace and usage", () => {
    const state = run(
      initLabState(sketchAt(0)),
      { type: "ask", questionId: "q1", text: "Hitta en hero", at: 1 },
      ev("q1", { type: "session", session: "ticket-1" }),
      ev("q1", { type: "round", round: 1 }),
      ev("q1", {
        type: "trace",
        event: { round: 1, tool: "search_items", args: { q: "hero" }, ok: true, ms: 120, bytes: 2048, truncated: false, summary: "12 träffar" },
      }),
      ev("q1", { type: "proposals", proposals: [proposal("hero-01"), proposal("hero-02")] }),
      ev("q1", { type: "proposals", proposals: [proposal("hero-02", "Hero två, bättre")] }),
      ev("q1", { type: "answer", text: "Här är två heros." }),
      ev("q1", {
        type: "done",
        usage: { lane: "balanced", rounds: 1, toolCalls: 1, promptTokens: 900, completionTokens: 120, ms: 2400 },
      }),
    );
    expect(state.session).toBe("ticket-1");
    expect(state.running).toBeNull();
    const [question] = state.questions;
    expect(question.status).toBe("done");
    expect(question.round).toBe(1);
    expect(question.trace).toHaveLength(1);
    expect(question.proposals.map((p) => p.title)).toEqual(["hero-01", "Hero två, bättre"]);
    expect(question.usage?.toolCalls).toBe(1);
    expect(state.messages.map((m) => [m.role, m.text])).toEqual([
      ["customer", "Hitta en hero"],
      ["alina", "Här är två heros."],
    ]);
    expect(findProposal(state, "q1", "@shadcn/hero-01")?.title).toBe("hero-01");
  });

  it("shows an error event as a notice and stops running", () => {
    const state = run(
      initLabState(sketchAt(0)),
      { type: "ask", questionId: "q1", text: "Hej", at: 1 },
      ev("q1", { type: "error", message: "Biblioteket svarar inte." }),
    );
    expect(state.running).toBeNull();
    expect(state.questions[0].status).toBe("error");
    expect(state.messages.at(-1)).toMatchObject({ role: "notice", tone: "error", text: "Biblioteket svarar inte." });
  });

  it("reports a stream that ends without done, and a stopped one, differently", () => {
    const cut = run(initLabState(sketchAt(0)), { type: "ask", questionId: "q1", text: "Hej", at: 1 }, {
      type: "end",
      questionId: "q1",
      reason: "finished",
    });
    expect(cut.questions[0].status).toBe("error");
    expect(cut.messages.at(-1)?.text).toMatch(/tog slut/);

    const stopped = run(initLabState(sketchAt(0)), { type: "ask", questionId: "q1", text: "Hej", at: 1 }, {
      type: "end",
      questionId: "q1",
      reason: "stopped",
    });
    expect(stopped.questions[0].status).toBe("stopped");
    expect(stopped.messages.at(-1)).toMatchObject({ tone: "info" });
    expect(stopped.running).toBeNull();
  });

  it("ends quietly after done, and drops events of a question that is no longer running", () => {
    const done = run(
      initLabState(sketchAt(0)),
      { type: "ask", questionId: "q1", text: "Hej", at: 1 },
      ev("q1", { type: "done", usage: { lane: "fast", rounds: 1, toolCalls: 0, promptTokens: 1, completionTokens: 1, ms: 1 } }),
      { type: "end", questionId: "q1", reason: "finished" },
      ev("q1", { type: "answer", text: "för sent" }),
    );
    expect(done.questions[0].status).toBe("done");
    expect(done.messages).toHaveLength(1);
  });

  it("starts a new conversation but keeps the sketch and its history", () => {
    const changed = sketchAt(1, "Ändrad");
    const state = run(
      initLabState(sketchAt(0)),
      { type: "ask", questionId: "q1", text: "Hej", at: 1 },
      ev("q1", { type: "session", session: "ticket" }),
      ev("q1", { type: "sketch", sketch: changed, label: "Lade till Hero" }),
      ev("q1", { type: "proposals", proposals: [proposal("hero-01")] }),
      { type: "new-conversation" },
    );
    expect(state.session).toBeNull();
    expect(state.messages).toEqual([]);
    expect(state.questions).toEqual([]);
    expect(proposalGroups(state)).toEqual([]);
    expect(state.sketch.present).toBe(changed);
    expect(state.sketch.past).toHaveLength(1);
  });
});

describe("labReducer: undo and redo", () => {
  it("puts Alina's sketch changes on the same stack as the customer's", () => {
    const s0 = sketchAt(0);
    const s1 = sketchAt(1);
    const s2 = sketchAt(2);
    let state = run(
      initLabState(s0),
      { type: "sketch/commit", sketch: s1, label: "Lade till sidan Priser", by: "customer" },
      { type: "ask", questionId: "q1", text: "Lägg en hero", at: 1 },
      ev("q1", { type: "sketch", sketch: s2, label: "Lade till Hero" }),
    );
    expect(state.sketch.present).toBe(s2);
    expect(state.sketch.past.map((e) => [e.label, e.by])).toEqual([
      ["Lade till sidan Priser", "customer"],
      ["Lade till Hero", "alina"],
    ]);
    expect(state.questions[0].sketchChanges).toEqual(["Lade till Hero"]);

    state = run(state, { type: "undo" });
    expect(state.sketch.present).toBe(s1);
    expect(state.sketch.future[0]).toMatchObject({ label: "Lade till Hero", by: "alina", sketch: s2 });

    state = run(state, { type: "redo" });
    expect(state.sketch.present).toBe(s2);
    expect(state.sketch.future).toEqual([]);

    state = run(state, { type: "undo" }, { type: "undo" });
    expect(state.sketch.present).toBe(s0);
    // A new change after undo drops what could have been redone.
    const s3 = sketchAt(3);
    state = run(state, { type: "sketch/commit", sketch: s3, label: "Bytte namn", by: "customer" });
    expect(state.sketch.future).toEqual([]);
    expect(run(state, { type: "redo" })).toBe(state);
  });

  it("keeps at most the history limit", () => {
    let state = initLabState(sketchAt(0));
    for (let i = 1; i <= SKETCH_HISTORY_LIMIT + 5; i += 1) {
      state = labReducer(state, { type: "sketch/commit", sketch: sketchAt(i), label: `Steg ${i}`, by: "customer" });
    }
    expect(state.sketch.past).toHaveLength(SKETCH_HISTORY_LIMIT);
    expect(state.sketch.past[0].label).toBe("Steg 6");
  });

  it("clears a refusal on the next change and highlights an added part once", () => {
    let state = run(initLabState(sketchAt(0)), {
      type: "op-error",
      error: { target: "section:add", reason: "Lägg först till en sektion.", needs: "sections" },
    });
    expect(state.opError?.needs).toBe("sections");
    state = run(state, { type: "sketch/commit", sketch: sketchAt(1), label: "Lade till Hero", by: "customer", highlight: "p1" });
    expect(state.opError).toBeNull();
    expect(state.highlight).toBe("p1");
    expect(run(state, { type: "highlight-done", partId: "p9" }).highlight).toBe("p1");
    expect(run(state, { type: "highlight-done", partId: "p1" }).highlight).toBeNull();
  });
});

describe("helpers", () => {
  it("groups proposals by question, newest first", () => {
    const state = run(
      initLabState(sketchAt(0)),
      { type: "ask", questionId: "q1", text: "Första", at: 1 },
      ev("q1", { type: "proposals", proposals: [proposal("a")] }),
      ev("q1", { type: "done", usage: { lane: "fast", rounds: 1, toolCalls: 0, promptTokens: 0, completionTokens: 0, ms: 1 } }),
      { type: "ask", questionId: "q2", text: "Andra", at: 2 },
      ev("q2", { type: "done", usage: { lane: "fast", rounds: 1, toolCalls: 0, promptTokens: 0, completionTokens: 0, ms: 1 } }),
      { type: "ask", questionId: "q3", text: "Tredje", at: 3 },
      ev("q3", { type: "proposals", proposals: [proposal("b")] }),
    );
    expect(proposalGroups(state).map((q) => q.id)).toEqual(["q3", "q1"]);
  });

  it("joins the project name and text for Alina", () => {
    expect(projectContext({ name: "  ", text: "" })).toBeUndefined();
    expect(projectContext({ name: "Salong Lugn", text: "Frisör i Malmö." })).toBe("Projekt: Salong Lugn\n\nFrisör i Malmö.");
  });
});
