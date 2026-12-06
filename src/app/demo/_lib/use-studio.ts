"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { classifyComposerIntent } from "@/lib/builder/composer-route";
import type { StudioPageOutline } from "@/lib/builder/studio-page-outline";
import { demoCallOrder, demoProposalIntent, type DemoProposal } from "./alina-call";
import {
  EXAMPLE_PROMPTS,
  FIRST_BUILD_STEPS,
  FOLLOW_UP_STEPS,
  applyFollowUp,
  createInitialVersion,
  visibleSections,
  type BuildStep,
  type SectionId,
  type SiteVersion,
  type ThemeKey,
} from "./mock-data";
import type { DemoAlinaRun } from "./alina-request";
import type { StudioEngine } from "./engine";
import { choicesFor, type SketchDecision } from "./studio-order";

export type Device = "desktop" | "tablet" | "mobile";
export type CanvasView = "preview" | "code";
export type ComposerMode = "auto" | "ask" | "build";
export type SiteType = "auto" | "site" | "app";

export type ChatMessage =
  | {
      id: string;
      role: "user";
      text: string;
      target: SectionId | null;
      /** «queued»: väntar på pågående bygge. «dropped»: bygget avbröts innan det skickades. */
      status?: "queued" | "dropped";
    }
  | { id: string; role: "build"; versionId: string; first: boolean; cancelled?: boolean }
  | { id: string; role: "assistant"; text: string; versionId: string | null; changed: SectionId[]; fromAlina?: boolean; demoProposal?: DemoProposal };

export type PendingBuild = {
  version: SiteVersion;
  steps: BuildStep[];
  stepIndex: number;
  runId: string;
  startedAt: number;
  stepStartedAt: number;
  first: boolean;
  target: SectionId | null;
  previousProjectName: string;
  projectNameEdited: boolean;
};

export type StudioState = {
  projectName: string;
  messages: ChatMessage[];
  versions: SiteVersion[];
  activeVersionId: string | null;
  pending: PendingBuild | null;
  /** Antal sektioner som hunnit «materialiseras» under första bygget. */
  revealed: number;
  device: Device;
  view: CanvasView;
  inspect: boolean;
  selectedSection: SectionId | null;
  compare: boolean;
  preferredTheme: ThemeKey | "auto";
  siteType: SiteType;
  composerMode: ComposerMode;
  /** Samma oskickade text följer med mellan panel, kub, fokus och mobilvy. */
  composerDraft: string;
  answeringHeadline: boolean;
  lastBuildMs: Record<string, number>;
  /** Senast byggda versionen, medan dess ändringar lyser upp i canvasen. */
  freshVersionId: string | null;
  /** Ändringar som skickats under ett bygge; körs i tur och ordning efteråt. */
  queue: { messageId: string; prompt: string; target: SectionId | null }[];
};

export type DemoPreferences = Pick<StudioState, "siteType" | "preferredTheme">;

type BuildCursor = Pick<PendingBuild, "runId" | "stepIndex">;

type Action =
  | { type: "pageOutline"; versionId: string; createdAt: number; idea: string; outline: StudioPageOutline }
  | { type: "askInPlan"; text: string }
  | { type: "decision"; decision: SketchDecision; at: number }
  | { type: "restoreSketch"; version: SiteVersion; target: SiteType }
  | { type: "start"; prompt: string; preferences: DemoPreferences; at: number }
  | { type: "submit"; prompt: string; target: SectionId | null; at: number; confirmed?: boolean; headline?: boolean }
  | { type: "callReply"; question: string; answer: string; proposal?: DemoProposal }
  | (BuildCursor & { type: "advance"; at: number })
  | (BuildCursor & { type: "reveal" })
  | { type: "set"; patch: Partial<StudioState> }
  | { type: "selectVersion"; id: string }
  | { type: "cancel" }
  | { type: "reset" };

export const INITIAL_STUDIO_STATE: StudioState = {
  projectName: "Namnlöst projekt",
  messages: [],
  versions: [],
  activeVersionId: null,
  pending: null,
  revealed: 0,
  device: "desktop",
  view: "preview",
  inspect: false,
  selectedSection: null,
  compare: false,
  preferredTheme: "auto",
  siteType: "auto",
  composerMode: "auto",
  composerDraft: "",
  answeringHeadline: false,
  lastBuildMs: {},
  freshVersionId: null,
  queue: [],
};

let idCounter = 0;
const nextId = (prefix: string) => `${prefix}-${++idCounter}`;

const ASK_REPLY =
  "Börja med startbilden. Vad vill du att en besökare ska kunna göra där? Du kan prova en ändring genom att beskriva den i chatten.";

/** The café fixture is also available as an explicit example from the start page. */
export function createExampleWorkspace(): StudioState {
  return workspaceForSketch(createInitialVersion(EXAMPLE_PROMPTS[0].prompt, "auto", 0, "default"));
}

function workspaceForSketch(version: SiteVersion): StudioState {
  return {
    ...INITIAL_STUDIO_STATE,
    projectName: version.content.brand,
    versions: [version],
    activeVersionId: version.id,
    revealed: visibleSections(version.content).length,
    messages: [{
      id: "demo-example",
      role: "assistant",
      text: `Här är exempelsajten ${version.content.brand}. Beskriv en ändring för att prova byggaren.`,
      versionId: version.id,
      changed: [],
    }],
  };
}

function matchesPending(pending: PendingBuild | null, cursor: BuildCursor): pending is PendingBuild {
  return pending !== null && pending.runId === cursor.runId && pending.stepIndex === cursor.stepIndex;
}

/** Startar ett bygge från `base` (eller ett första bygge) och lägger byggkortet i chatten. */
function startBuild(
  state: StudioState,
  prompt: string,
  target: SectionId | null,
  at: number,
  base: SiteVersion | null,
  headline = false,
): StudioState {
  const first = !base;
  const nextNumber = state.versions.reduce((max, v) => Math.max(max, v.number), 0) + 1;
  const version = base
    ? applyFollowUp(base, prompt, target, nextNumber, headline)
    : createInitialVersion(prompt, state.preferredTheme, at);
  const runId = nextId("m");
  return {
    ...state,
    projectName: first ? version.content.brand : state.projectName,
    answeringHeadline: false,
    messages: [...state.messages, { id: runId, role: "build", versionId: version.id, first }],
    pending: {
      version,
      steps: first ? FIRST_BUILD_STEPS : FOLLOW_UP_STEPS,
      stepIndex: 0,
      runId,
      startedAt: at,
      stepStartedAt: at,
      first,
      target,
      previousProjectName: state.projectName,
      projectNameEdited: false,
    },
    revealed: first ? 0 : state.revealed,
    inspect: false,
    selectedSection: null,
    compare: false,
    view: "preview",
  };
}

export function studioReducer(state: StudioState, action: Action): StudioState {
  switch (action.type) {
    case "pageOutline": {
      const version = state.pending?.first ? state.pending.version : state.versions.find((v) => v.id === state.activeVersionId);
      if (!version || version.id !== action.versionId || version.createdAt !== action.createdAt) return state;
      const choices = choicesFor(version);
      if (choices.idea !== action.idea || choices.pageOutline) return state;
      const enriched = { ...version, sketchChoices: { ...choices, pageOutline: action.outline } };
      return state.pending?.first ? { ...state, pending: { ...state.pending, version: enriched } }
        : { ...state, versions: state.versions.map((v) => v === version ? enriched : v) };
    }
    case "askInPlan":
      return { ...state, messages: [...state.messages, { id: nextId("m"), role: "user", text: action.text, target: null }] };
    case "restoreSketch":
      return { ...workspaceForSketch(action.version), siteType: action.target,
        messages: [{ id: nextId("m"), role: "assistant", text: "Din skiss finns kvar. Vill du justera något innan vi bygger?", versionId: action.version.id, changed: [] }] };
    case "decision": {
      const base = state.versions.find((v) => v.id === state.activeVersionId);
      if (!base || state.pending) return state;
      const number = Math.max(...state.versions.map((v) => v.number)) + 1;
      const decision = action.decision;
      const prior = choicesFor(base);
      const sketchChoices = { ...prior };
      let text: string;
      if ("design" in decision) {
        sketchChoices.design = decision.design;
        text = `Använd ${decision.design.headingFont} i rubrikerna`;
      } else if ("scaffold" in decision) {
        sketchChoices.scaffold = decision.scaffold;
        if (prior.design?.scaffoldId !== decision.scaffold.id) sketchChoices.design = undefined;
        text = decision.scaffold.label;
      } else if ("feature" in decision) {
        const features = (prior.features ?? []).filter((f) => f.id !== decision.feature.id);
        sketchChoices.features = [...features, decision.feature];
        if (["supabase-auth", "clerk-auth"].includes(decision.feature.id)) sketchChoices.access = "account";
        text = `Ta med ${decision.feature.label}`;
      } else {
        sketchChoices.access = decision.access;
        if (decision.access === "open") sketchChoices.features = prior.features?.filter((f) => !["supabase-auth", "clerk-auth"].includes(f.id));
        text = decision.access === "account" ? "Besökaren behöver logga in" : "Besökaren får delta utan konto";
      }
      const version: SiteVersion = {
        ...base, id: `v${number}`, parentId: base.id, number, createdAt: action.at,
        sketchChoices, changed: "feature" in decision || "scaffold" in decision ? [] : ["hero"], summary: text,
      };
      return {
        ...state, versions: [...state.versions, version], activeVersionId: version.id, freshVersionId: version.id,
        answeringHeadline: false, compare: false, selectedSection: null, view: "preview",
        messages: [...state.messages, { id: nextId("m"), role: "user", text, target: null }],
      };
    }
    case "callReply":
      return {
        ...state,
        messages: [
          ...state.messages,
          { id: nextId("m"), role: "user", text: action.question, target: null },
          { id: nextId("m"), role: "assistant", text: action.answer, versionId: null, changed: [], fromAlina: true, demoProposal: action.proposal },
        ],
      };
    case "start":
      return studioReducer({ ...INITIAL_STUDIO_STATE, ...action.preferences }, {
        type: "submit", prompt: action.prompt, target: null, at: action.at,
      });
    case "submit": {
      const headline = Boolean(action.headline && state.answeringHeadline && !state.pending);
      const intent = action.confirmed || headline ? null : demoProposalIntent(action.prompt);
      const followsCall = intent && state.messages.some((message) => message.role === "assistant" && message.fromAlina);
      const order = followsCall ? demoCallOrder(state, action.prompt, intent) : null;
      const buildPrompt = order?.instruction ?? action.prompt;
      const active = state.versions.find((v) => v.id === state.activeVersionId) ?? null;
      const messageId = nextId("m");

      const asksForReply = state.composerMode === "ask" || (followsCall && !order?.instruction) ||
        (!headline && !action.confirmed && !order?.instruction && state.composerMode === "auto" && Boolean(active || state.pending) &&
          classifyComposerIntent(action.prompt) === "agent");
      // Avgör avsikten när meddelandet skickas. Bara bygguppdrag går i kön,
      // så ett senare lägesbyte kan inte göra en fråga till en ändring.
      if (asksForReply) {
        return {
          ...state,
          selectedSection: null,
          inspect: false,
          messages: [
            ...state.messages,
            { id: messageId, role: "user", text: action.prompt, target: action.target },
            { id: nextId("m"), role: "assistant", text: order?.clarify ? "Vilken ändring vill du prova i den här versionen?" : ASK_REPLY, versionId: null, changed: [] },
          ],
        };
      }

      // Under ett bygge: lägg ändringen i kö i stället för att spärra rutan.
      if (state.pending) {
        return {
          ...state,
          messages: [
            ...state.messages,
            {
              id: messageId,
              role: "user",
              text: action.prompt,
              target: action.target,
              status: "queued",
            },
          ],
          queue: [...state.queue, { messageId, prompt: buildPrompt, target: action.target }],
        };
      }

      return startBuild(
        {
          ...state,
          messages: [
            ...state.messages,
            { id: messageId, role: "user", text: action.prompt, target: action.target },
          ],
        },
        buildPrompt,
        action.target,
        action.at,
        active,
        headline,
      );
    }
    case "advance": {
      const pending = state.pending;
      if (!matchesPending(pending, action)) return state;
      const elapsed = Math.max(0, action.at - pending.startedAt);
      const stepIndex = pending.stepIndex + 1;
      const nextStep = pending.steps[stepIndex];
      if (nextStep) {
        return {
          ...state,
          pending: {
            ...pending,
            stepIndex,
            stepStartedAt: action.at,
          },
        };
      }
      const { version } = pending;
      const finished: StudioState = {
        ...state,
        pending: null,
        revealed: visibleSections(version.content).length,
        versions: [...state.versions, version],
        activeVersionId: version.id,
        freshVersionId: pending.first ? null : version.id,
        answeringHeadline: false,
        lastBuildMs: { ...state.lastBuildMs, [version.id]: elapsed },
        messages: [
          ...state.messages,
          {
            id: nextId("m"),
            role: "assistant",
            text: pending.first ? `Här är första skissen för ${version.content.brand}.` : version.summary,
            versionId: version.id,
            changed: pending.first ? [] : version.changed,
          },
        ],
      };
      const [next, ...rest] = state.queue;
      if (!next) return finished;
      // Nästa köade ändring startar direkt från versionen som just blev klar.
      return startBuild(
        {
          ...finished,
          queue: rest,
          messages: finished.messages.map((message) =>
            message.id === next.messageId && message.role === "user"
              ? { ...message, status: undefined }
              : message,
          ),
        },
        next.prompt,
        next.target,
        action.at,
        version,
      );
    }
    case "cancel": {
      if (!state.pending) return state;
      const dropped = new Set(state.queue.map((item) => item.messageId));
      const pendingId = state.pending.runId;
      return {
        ...state,
        pending: null,
        queue: [],
        revealed: state.pending.first ? 0 : state.revealed,
        // Återställ det automatiska namnet, men behåll användarens namnändring.
        projectName:
          state.pending.first && !state.pending.projectNameEdited
            ? state.pending.previousProjectName
            : state.projectName,
        messages: [
          ...state.messages.map((message): ChatMessage => {
            if (dropped.has(message.id) && message.role === "user") {
              return { ...message, status: "dropped" };
            }
            if (message.role === "build" && message.id === pendingId) {
              return { ...message, cancelled: true };
            }
            return message;
          }),
          {
            id: nextId("m"),
            role: "assistant",
            text:
              dropped.size > 0
                ? "Bygget avbröts. Inget ändrades, och köade ändringar skickades inte."
                : "Bygget avbröts. Inget ändrades.",
            versionId: null,
            changed: [],
          },
        ],
      };
    }
    case "reveal": {
      const pending = state.pending;
      if (!matchesPending(pending, action) || !pending.first || pending.steps[pending.stepIndex]?.id !== "build") {
        return state;
      }
      const revealed = Math.min(state.revealed + 1, visibleSections(pending.version.content).length);
      return revealed === state.revealed ? state : { ...state, revealed };
    }
    case "set":
      return {
        ...state,
        ...action.patch,
        ...(state.pending?.first &&
        action.patch.projectName !== undefined &&
        action.patch.projectName !== state.projectName
          ? { pending: { ...state.pending, projectNameEdited: true } }
          : {}),
      };
    case "selectVersion":
      if (state.pending) return state;
      return { ...state, activeVersionId: action.id, answeringHeadline: false, compare: false, selectedSection: null };
    case "reset":
      return INITIAL_STUDIO_STATE;
    default:
      return state;
  }
}

export function useStudio() {
  const [state, dispatch] = useReducer(studioReducer, INITIAL_STUDIO_STATE);
  const alinaRun = useRef<DemoAlinaRun>({});
  const { pending } = state;

  const { runId, stepIndex, stepStartedAt } = pending ?? {};
  const step = pending?.steps[pending.stepIndex];

  useEffect(() => {
    if (!runId || stepIndex === undefined || stepStartedAt === undefined || !step) {
      return;
    }
    const delay = Math.max(0, stepStartedAt + step.ms - Date.now());
    const timer = window.setTimeout(
      () => dispatch({ type: "advance", runId, stepIndex, at: Date.now() }),
      delay,
    );
    return () => window.clearTimeout(timer);
  }, [runId, stepIndex, stepStartedAt, step]);

  // Under första byggets «Bygger sektioner» materialiseras sektionerna en i taget.
  const isBuildStep = Boolean(pending?.first && step?.id === "build");
  const sectionCount = pending ? visibleSections(pending.version.content).length : 0;
  useEffect(() => {
    if (!runId || stepIndex === undefined || !isBuildStep || !step) return;
    const every = Math.max(240, Math.floor(step.ms / (sectionCount + 1)));
    const timer = window.setInterval(() => dispatch({ type: "reveal", runId, stepIndex }), every);
    return () => window.clearInterval(timer);
  }, [isBuildStep, runId, step, stepIndex, sectionCount]);

  // Glöden runt ändrade sektioner visas en gång, direkt efter bygget.
  useEffect(() => {
    if (!state.freshVersionId) return;
    const timer = window.setTimeout(
      () => dispatch({ type: "set", patch: { freshVersionId: null } }),
      2600,
    );
    return () => window.clearTimeout(timer);
  }, [state.freshVersionId]);

  const activeVersion = useMemo(
    () => state.versions.find((v) => v.id === state.activeVersionId) ?? null,
    [state.versions, state.activeVersionId],
  );
  // «Föregående» är versionen den byggdes från, inte bara numret före.
  const previousVersion = useMemo(() => {
    if (!activeVersion?.parentId) return null;
    return state.versions.find((v) => v.id === activeVersion.parentId) ?? null;
  }, [state.versions, activeVersion]);
  const latestVersion = state.versions.at(-1) ?? null;

  const submit = useCallback((prompt: string, target: SectionId | null = null, confirmed = false) => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    dispatch({ type: "submit", prompt: trimmed, target, at: Date.now(), confirmed });
  }, []);
  const recordCallReply = useCallback((question: string, answer: string, proposal?: DemoProposal) => {
    dispatch({ type: "callReply", question, answer, proposal });
  }, []);
  const set = useCallback((patch: Partial<StudioState>) => dispatch({ type: "set", patch }), []);
  const choose = useCallback((decision: SketchDecision) => dispatch({ type: "decision", decision, at: Date.now() }), []);
  const applyOutline = useCallback((versionId: string, createdAt: number, idea: string, outline: StudioPageOutline) =>
    dispatch({ type: "pageOutline", versionId, createdAt, idea, outline }), []);
  const askInPlan = useCallback((text: string) => dispatch({ type: "askInPlan", text }), []);
  const restoreSketch = useCallback((version: SiteVersion, target: SiteType) => dispatch({ type: "restoreSketch", version, target }), []);
  const selectVersion = useCallback((id: string) => dispatch({ type: "selectVersion", id }), []);
  const reset = useCallback(() => { alinaRun.current = {}; dispatch({ type: "reset" }); }, []);
  const cancel = useCallback(() => dispatch({ type: "cancel" }), []);
  const answerHeadline = useCallback((text: string) => {
    const prompt = text.trim();
    if (prompt) dispatch({ type: "submit", prompt, target: "hero", headline: true, at: Date.now() });
  }, []);
  const startProject = useCallback((prompt: string, preferences: DemoPreferences) => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    alinaRun.current = {};
    dispatch({ type: "start", prompt: trimmed, preferences, at: Date.now() });
  }, []);

  // Demomotorn följer kontraktet i `engine.ts`. En adapter mot
  // den riktiga buildern ska ge exakt samma form.
  const engine = useMemo(
    () =>
      ({
        projectName: state.projectName,
        messages: state.messages,
        versions: state.versions.map(({ id, number, parentId, summary, changed, createdAt }) => ({
          id,
          number,
          parentId,
          summary,
          changed,
          createdAt,
        })),
        activeVersionId: state.activeVersionId,
        latestVersionId: state.versions.at(-1)?.id ?? null,
        build: pending
          ? {
              versionNumber: pending.version.number,
              first: pending.first,
              stepLabels: pending.steps.map((step) => step.label),
              stepIndex: pending.stepIndex,
              startedAt: pending.startedAt,
            }
          : null,
        queued: state.queue.length,
        submit,
        cancel,
        selectVersion,
        reset,
      }) satisfies StudioEngine,
    [
      state.projectName,
      state.messages,
      state.versions,
      state.activeVersionId,
      state.queue.length,
      pending,
      submit,
      cancel,
      selectVersion,
      reset,
    ],
  );

  const progress = pending
    ? Math.round(
        (pending.steps.slice(0, pending.stepIndex).reduce((sum, s) => sum + s.ms, 0) /
          pending.steps.reduce((sum, s) => sum + s.ms, 0)) *
          100,
      )
    : 100;

  return {
    engine,
    alinaRun,
    startProject,
    answerHeadline,
    state,
    activeVersion,
    previousVersion,
    latestVersion,
    recordCallReply,
    choose,
    applyOutline,
    askInPlan,
    restoreSketch,
    progress,
    submit,
    set,
    selectVersion,
    reset,
    cancel,
  };
}

export type Studio = ReturnType<typeof useStudio>;
