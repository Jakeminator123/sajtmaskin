/**
 * The welcome's preparation session (L5b PR M): whether the panel is open,
 * the guest's save id kept over the sign-in, and the server's refusal of a
 * prepared start.
 *
 * A module singleton like `welcome-composer-bridge.ts`: the welcome unmounts
 * while the first build is being created (`externalLoading`) and mounts again
 * when the start is refused, so the panel's open state and the refusal must
 * outlive it. The builder is a singleton page.
 *
 * Scoped to a project: a session opened for project A is closed for B. A guest
 * has no project yet, so the guest's session (`projectId: null`) belongs to
 * whichever project the builder creates after the sign-in.
 */
import { useSyncExternalStore } from "react";

/** The server's answer to a start from a confirmed revision (L2 PR C, #2251). */
export type PreparationStartRefusal = {
  /** `preparation_<reason>` from the build route, `preparation_not_found` for 404. */
  reason: string;
  message: string;
  /** The build order (`x-build-request-id`) that holds the confirmation, if the server named it. */
  startedBy: string | null;
  /** The project's chat the builder found for an already started build. */
  chatId: string | null;
  /** The builder's address of that chat («Öppna bygget»). */
  chatHref: string | null;
  /** The server's `items`: for `preparation_sketch_rejected` the plan's own lines in the customer's words. */
  items?: string[];
};

export type PreparationSession = {
  projectId: string | null;
  open: boolean;
  /** One live sketch click. Never inferred from a URL, a saved prompt or a reopened panel. */
  sketchRequested?: boolean;
  /** The guest's first save id (`PendingBuilderDraft.preparationSaveId`). */
  resumeSaveId: string | null;
  refusal: PreparationStartRefusal | null;
  /**
   * The customer pressed «Bekräfta och bygg» and the start was handed to the
   * composer. The hook stops reading and saving (`enabled` false) until the
   * server refuses the start or the panel comes back without a chat.
   */
  starting: boolean;
};

const CLOSED: PreparationSession = Object.freeze({
  projectId: null,
  open: false,
  resumeSaveId: null,
  refusal: null,
  starting: false,
});

let session: PreparationSession = CLOSED;
const listeners = new Set<() => void>();

function set(next: PreparationSession): void {
  session = next;
  for (const listener of listeners) listener();
}

/** Opens the panel for this project (`null`: the guest's, before any project). */
export function openPreparationSession(
  projectId: string | null, options: { resumeSaveId?: string | null; sketchRequested?: boolean } = {},
): void {
  set({
    projectId,
    open: true,
    ...(options.sketchRequested && { sketchRequested: true }),
    resumeSaveId: options.resumeSaveId ?? (session.projectId === projectId ? session.resumeSaveId : null),
    refusal: null,
    starting: false,
  });
}

export function closePreparationSession(): void {
  if (session !== CLOSED) set(CLOSED);
}

/** The guest came back from the sign-in with an open preparation (ChatInterface's restore). */
export function resumePreparationSession(saveId: string): void {
  if (session.open && session.resumeSaveId === saveId) return;
  set({ projectId: null, open: true, resumeSaveId: saveId, refusal: null, starting: false });
}

/** Consume before the first await. Re-renders, Strict Mode and refused build starts must not ask twice. */
export function takeSketchRequest(projectId: string): boolean {
  if (!session.sketchRequested || !session.open || session.projectId !== projectId || session.starting) return false;
  set({ ...session, sketchRequested: false });
  return true;
}

/**
 * The welcome learned the project: a guest's session becomes this project's.
 * A session of another project closes.
 */
export function claimPreparationSession(projectId: string | null): void {
  if (!projectId || !session.open || session.projectId === projectId) return;
  if (session.projectId === null) set({ ...session, projectId });
  else set(CLOSED);
}

/** `useCreateChat`: the server refused a prepared start. The panel opens again with it. */
export function reportPreparationStartRefusal(refusal: PreparationStartRefusal): void {
  set({ ...session, open: true, refusal, starting: false });
}

export function clearPreparationStartRefusal(): void {
  if (session.refusal) set({ ...session, refusal: null });
}

/** «Bekräfta och bygg» handed the start to the composer. */
export function markPreparationStarting(): void {
  if (session.open && !session.starting) set({ ...session, refusal: null, starting: true });
}

/** The start ended without a chat and without the server's refusal (payment, sign-in, network). */
export function clearPreparationStarting(): void {
  if (session.starting) set({ ...session, starting: false });
}

export function getPreparationSession(): PreparationSession {
  return session;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getServerSnapshot(): PreparationSession {
  return CLOSED;
}

export function usePreparationSession(): PreparationSession {
  return useSyncExternalStore(subscribe, getPreparationSession, getServerSnapshot);
}

/**
 * Alina's column is on screen in the open panel (L5c PR N): the composer then
 * points there instead of starting a second conversation (contract §4, «en
 * intervju, inte två»). Set by the panel while it shows the column.
 */
let alinaShown = false;
const alinaListeners = new Set<() => void>();

export function setPreparationAlinaShown(shown: boolean): void {
  if (alinaShown === shown) return;
  alinaShown = shown;
  for (const listener of alinaListeners) listener();
}

export function getPreparationAlinaShown(): boolean {
  return alinaShown;
}

export function usePreparationAlinaShown(): boolean {
  return useSyncExternalStore(
    (listener) => {
      alinaListeners.add(listener);
      return () => {
        alinaListeners.delete(listener);
      };
    },
    getPreparationAlinaShown,
    () => false,
  );
}
