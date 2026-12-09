"use client";

import { create } from "zustand";
import {
  readAlinaBuildAnswers,
  readAlinaBuildGuide,
  type AlinaBuildAnswers,
  type AlinaBuildGuide,
} from "./alina-build-guide";

/**
 * Alinas råd och frågor i byggaren under det första kampanjbygget.
 * `useQuickStartFollowup` visar guiden när bygget skickas och säger till när
 * turen är över; kortet (`AlinaBuildGuideCard`) läser den och sparar kundens
 * svar här.
 *
 * Svaren är kundens egna ord om sitt företag och stannar i webbläsaren tills
 * kunden själv skickar förslaget: lagret speglas i `sessionStorage` (bara den
 * här fliken, borta när fliken stängs), så att en omladdning under bygget inte
 * tappar guiden eller svaren. Inget här skickas till servern, till analys eller
 * till Alinas röst.
 */
export type AlinaBuildGuideState = {
  chatId: string;
  /** Utkastversionen bygget utgår från. En nyare version betyder att bygget blev klart. */
  baseVersionId: string;
  guide: AlinaBuildGuide;
  phase: "building" | "finished";
  answers: AlinaBuildAnswers;
  /**
   * När kortet visades. Kopian i fliken räknar sin ålder härifrån; svar och
   * omladdningar förlänger den inte.
   */
  shownAt: number;
  /**
   * Läst tillbaka efter en omladdning: ingen i den här sidladdningen följer
   * turen, så en nyare version än utkastet räknas som det färdiga bygget.
   */
  restored?: true;
};

export const ALINA_BUILD_GUIDE_SESSION_KEY = "sajtmaskin:alina-build-guide:v1";
/** Visad för längre sedan än så läses inte tillbaka: första bygget tar minuter, inte timmar. */
export const ALINA_BUILD_GUIDE_SESSION_MAX_AGE_MS = 2 * 60 * 60 * 1000;

const EMPTY_ANSWERS: AlinaBuildAnswers = { questions: {}, step: 0 };

export const useAlinaBuildGuideStore = create<{ current: AlinaBuildGuideState | null }>(() => ({ current: null }));

function sessionStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

// The browser copy follows the store: a cleared guide (sent, closed, ended by
// the customer's own turn) leaves nothing behind.
useAlinaBuildGuideStore.subscribe(({ current }) => {
  const storage = sessionStore();
  if (!storage) return;
  try {
    if (!current) storage.removeItem(ALINA_BUILD_GUIDE_SESSION_KEY);
    else {
      const { restored: _restored, ...saved } = current;
      storage.setItem(ALINA_BUILD_GUIDE_SESSION_KEY, JSON.stringify(saved));
    }
  } catch {
    // Full or blocked storage: the card still works for this page load.
  }
});

export function showAlinaBuildGuide(
  next: Omit<AlinaBuildGuideState, "phase" | "answers" | "shownAt" | "restored">,
  now = Date.now(),
): void {
  useAlinaBuildGuideStore.setState({ current: { ...next, phase: "building", answers: EMPTY_ANSWERS, shownAt: now } });
}

/** Turen är över. Om en ny version kom avgör kortet, som ser byggarens senaste version. */
export function finishAlinaBuildGuide(chatId: string): void {
  const { current } = useAlinaBuildGuideStore.getState();
  if (current?.chatId === chatId) useAlinaBuildGuideStore.setState({ current: { ...current, phase: "finished" } });
}

/** Kundens svar på kortet. Bara för guiden i `chatId`. */
export function updateAlinaBuildAnswers(chatId: string, update: (answers: AlinaBuildAnswers) => AlinaBuildAnswers): void {
  const { current } = useAlinaBuildGuideStore.getState();
  if (current?.chatId === chatId) useAlinaBuildGuideStore.setState({ current: { ...current, answers: update(current.answers) } });
}

/** Utan `chatId` tas guiden bort oavsett chatt. */
export function clearAlinaBuildGuide(chatId?: string): void {
  const { current } = useAlinaBuildGuideStore.getState();
  if (current && (chatId === undefined || current.chatId === chatId)) useAlinaBuildGuideStore.setState({ current: null });
}

/**
 * Kunden startar en egen tur efter det första bygget. Kortet talade om det
 * bygget, så det tas bort. Under själva bygget (`building`) rörs det inte; en
 * återläst guide räknas som klar när byggaren har en nyare version.
 */
export function dismissFinishedAlinaBuildGuide(
  chatId: string | null,
  latestVersionId?: string | null,
): AlinaBuildGuideState | null {
  const { current } = useAlinaBuildGuideStore.getState();
  if (!current || (chatId !== null && current.chatId !== chatId)) return null;
  const done = current.phase === "finished" ||
    Boolean(current.restored && latestVersionId && latestVersionId !== current.baseVersionId);
  if (!done) return null;
  useAlinaBuildGuideStore.setState({ current: null });
  return current;
}

/** Turen nekades innan något skrivits: kortet kommer tillbaka som det var, med svaren. */
export function restoreAlinaBuildGuide(shown: AlinaBuildGuideState): void {
  if (!useAlinaBuildGuideStore.getState().current) useAlinaBuildGuideStore.setState({ current: shown });
}

/**
 * Efter en omladdning: guiden och svaren för `chatId` ur fliken, om lagret är
 * tomt och kopian är hel och färsk. Allt oväntat tas bort och ger ingenting.
 */
export function restoreAlinaBuildGuideFromSession(chatId: string | null, now = Date.now()): void {
  const storage = sessionStore();
  if (!storage || !chatId || useAlinaBuildGuideStore.getState().current) return;
  let raw: string | null = null;
  try {
    raw = storage.getItem(ALINA_BUILD_GUIDE_SESSION_KEY);
  } catch {
    return;
  }
  if (!raw) return;
  const restored = readSavedGuide(raw, now);
  if (!restored) {
    try {
      storage.removeItem(ALINA_BUILD_GUIDE_SESSION_KEY);
    } catch {
      // nothing to do
    }
    return;
  }
  // Another chat's guide stays for that chat.
  if (restored.chatId !== chatId) return;
  useAlinaBuildGuideStore.setState({ current: restored });
}

function readSavedGuide(raw: string, now: number): AlinaBuildGuideState | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const saved = value as Record<string, unknown>;
  const { chatId, baseVersionId, phase, shownAt } = saved;
  if (typeof shownAt !== "number" || !Number.isFinite(shownAt)) return null;
  if (now - shownAt < 0 || now - shownAt > ALINA_BUILD_GUIDE_SESSION_MAX_AGE_MS) return null;
  if (typeof chatId !== "string" || !chatId || typeof baseVersionId !== "string" || !baseVersionId) return null;
  if (phase !== "building" && phase !== "finished") return null;
  const guide = readAlinaBuildGuide(saved.guide);
  const answers = guide ? readAlinaBuildAnswers(guide, saved.answers) : null;
  if (!guide || !answers) return null;
  return { chatId, baseVersionId, guide, phase, answers, shownAt, restored: true };
}
