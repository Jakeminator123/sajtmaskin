"use client";

import { create } from "zustand";
import type { AlinaBuildGuide } from "./alina-build-guide";

/**
 * Alinas råd i byggaren under det första kampanjbygget. `useQuickStartFollowup`
 * visar guiden när bygget skickas och säger till när turen är över; kortet
 * (`AlinaBuildGuideCard`) läser den. Bara i minnet: en omladdning under bygget
 * tar bort råden, och bygget går vidare som vanligt.
 */
export type AlinaBuildGuideState = {
  chatId: string;
  /** Utkastversionen bygget utgår från. En nyare version betyder att bygget blev klart. */
  baseVersionId: string;
  guide: AlinaBuildGuide;
  phase: "building" | "finished";
};

export const useAlinaBuildGuideStore = create<{ current: AlinaBuildGuideState | null }>(() => ({ current: null }));

export function showAlinaBuildGuide(next: Omit<AlinaBuildGuideState, "phase">): void {
  useAlinaBuildGuideStore.setState({ current: { ...next, phase: "building" } });
}

/** Turen är över. Om en ny version kom avgör kortet, som ser byggarens senaste version. */
export function finishAlinaBuildGuide(chatId: string): void {
  const { current } = useAlinaBuildGuideStore.getState();
  if (current?.chatId === chatId) useAlinaBuildGuideStore.setState({ current: { ...current, phase: "finished" } });
}

/** Utan `chatId` tas guiden bort oavsett chatt. */
export function clearAlinaBuildGuide(chatId?: string): void {
  const { current } = useAlinaBuildGuideStore.getState();
  if (current && (chatId === undefined || current.chatId === chatId)) useAlinaBuildGuideStore.setState({ current: null });
}

/**
 * Kunden startar en egen tur efter det första bygget. Kortet talade om det
 * bygget, så det tas bort. Under själva bygget (`building`) rörs det inte.
 */
export function dismissFinishedAlinaBuildGuide(chatId: string | null): AlinaBuildGuideState | null {
  const { current } = useAlinaBuildGuideStore.getState();
  if (current?.phase !== "finished" || (chatId !== null && current.chatId !== chatId)) return null;
  useAlinaBuildGuideStore.setState({ current: null });
  return current;
}

/** Turen nekades innan något skrivits: kortet kommer tillbaka som det var. */
export function restoreAlinaBuildGuide(shown: AlinaBuildGuideState): void {
  if (!useAlinaBuildGuideStore.getState().current) useAlinaBuildGuideStore.setState({ current: shown });
}
