/**
 * Bridge between the chat composer and the welcome panel ("Sidans utseende")
 * before the first build.
 *
 * The welcome panel needs two things it cannot reach through props without
 * threading them through `PreviewPanel` and the shell: the user's current
 * description (for the local palette suggestion) and a way to start the first
 * build from the panel. The composer publishes both; the panel only reads.
 *
 * Fail-safe by design: when nothing is published (no composer mounted, a chat
 * already exists, sending is not possible right now) the snapshot is empty,
 * the panel shows the neutral suggestion and "write in the chat" — never a
 * start button that does nothing.
 *
 * A module singleton is enough: the builder is a singleton page, the same
 * reasoning as the Byggval store in `init-build-choices.ts`.
 */

import { useSyncExternalStore } from "react";

export interface WelcomeStartOptions {
  /**
   * L5b PR M: build from this confirmed revision of the project's build basis
   * (`meta.preparation`). Without it the start is «Bygg direkt», today's path.
   */
  preparation?: { revision: number };
}

export interface WelcomeComposerSnapshot {
  /** The composer's current text. Empty when a chat already exists. */
  draft: string;
  /**
   * Starts the first build exactly like the composer's send action, routed as
   * a build. `null` while sending is not possible (empty, uploading, busy).
   */
  start: ((options?: WelcomeStartOptions) => void) | null;
  /** Explicit free-text build click when the composer's arrow would ask a question or read a URL. */
  startDirect?: (() => void) | null;
  /**
   * L5b PR M: starts the first build from a confirmed preparation. The server
   * builds only from the frozen basis, so the chat text's own routing (a web
   * address, a video order, a question to Alina) does not hold it back.
   * `null` while sending is not possible at all (empty, uploading, busy).
   */
  startPrepared?: ((options: Required<WelcomeStartOptions>) => void) | null;
  /**
   * The level the start sends, as the builder names it (`MODEL_LABELS`: Låg,
   * Mellan, Hög …). The preparation's confirm bar shows it. `null` when unknown.
   */
  tierLabel?: string | null;
}

const EMPTY_SNAPSHOT: WelcomeComposerSnapshot = Object.freeze({ draft: "", start: null });

let snapshot: WelcomeComposerSnapshot = EMPTY_SNAPSHOT;
const listeners = new Set<() => void>();

/**
 * Called by the composer (owner: chat) whenever its text or ability to send
 * changes. Pass `null` on unmount or once a chat exists.
 */
export function publishWelcomeComposer(next: WelcomeComposerSnapshot | null): void {
  const draft = next?.draft ?? "";
  const start = next?.start ?? null;
  const startPrepared = next?.startPrepared ?? null;
  const startDirect = next?.startDirect ?? null;
  const filled = Boolean(draft || start || startPrepared || startDirect);
  const tierLabel = filled ? next?.tierLabel ?? null : null;
  if (draft === snapshot.draft && start === snapshot.start && startPrepared === (snapshot.startPrepared ?? null) &&
      startDirect === (snapshot.startDirect ?? null) && tierLabel === (snapshot.tierLabel ?? null)) return;
  snapshot = filled ? { draft, start, startPrepared, ...(startDirect && { startDirect }), ...(tierLabel && { tierLabel }) } : EMPTY_SNAPSHOT;
  for (const listener of listeners) listener();
}

export function getWelcomeComposerSnapshot(): WelcomeComposerSnapshot {
  return snapshot;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getServerSnapshot(): WelcomeComposerSnapshot {
  return EMPTY_SNAPSHOT;
}

/** Read side for the welcome panel. Re-renders when the composer publishes. */
export function useWelcomeComposer(): WelcomeComposerSnapshot {
  return useSyncExternalStore(subscribe, getWelcomeComposerSnapshot, getServerSnapshot);
}

// ─────────────────────────────────────────────────────────────────────────
// Första bygget från välkomstläget
//
// När ett chatt-id dyker upp efter en tom start måste
// `useBuilderGenerationPreferences` veta om chatten SKAPADES här (behåll
// "Sidans utseende", det är valet bygget skickades med) eller HYDRERADES för
// ett befintligt projekt via `?project=` (Auto, annars låses välkomstvalet på
// en gammal sajts uppföljningar). Välkomstytan är det enda stället som ser ett
// bygge starta innan någon chatt finns, så den sätter markeringen och hooken
// förbrukar den. Hydrering laddar aldrig utan chatt, så den sätter ingen.
// ─────────────────────────────────────────────────────────────────────────

let firstBuildStartedFromWelcome = false;

/** Welcome surface: a build is running and no chat exists yet. */
export function noteFirstBuildFromWelcome(): void {
  firstBuildStartedFromWelcome = true;
}

/** Welcome surface: the welcome state shows again, so nothing is being created. */
export function clearFirstBuildFromWelcome(): void {
  firstBuildStartedFromWelcome = false;
}

/** Preferences hook: read once when the first chat id appears. */
export function consumeFirstBuildFromWelcome(): boolean {
  const started = firstBuildStartedFromWelcome;
  firstBuildStartedFromWelcome = false;
  return started;
}
