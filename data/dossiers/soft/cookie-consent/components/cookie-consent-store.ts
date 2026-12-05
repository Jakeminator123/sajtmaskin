"use client";

import { useSyncExternalStore } from "react";

/**
 * Visitor consent, stored in this browser only (localStorage, no cookie, no
 * server call). Remembering the answer itself is strictly necessary and needs
 * no consent. Everything optional stays off until the visitor says yes.
 */

export type ConsentCategory = "analytics" | "marketing";

export type ConsentChoices = Record<ConsentCategory, boolean>;

export interface ConsentState {
  /** False until the visitor has answered the banner. */
  decided: boolean;
  choices: ConsentChoices;
  /** True while the banner is open, either unanswered or reopened from the footer. */
  open: boolean;
}

export const CONSENT_CATEGORIES: readonly ConsentCategory[] = ["analytics", "marketing"];

/** Bump the suffix when the categories or the purpose text change, so visitors are asked again. */
export const CONSENT_STORAGE_KEY = "cookie-consent:v1";

const DENIED: ConsentChoices = { analytics: false, marketing: false };
const SERVER_STATE: ConsentState = { decided: false, choices: DENIED, open: false };

const listeners = new Set<() => void>();
let reopened = false;
/** Holds the answer for this page view when the browser blocks storage. */
let memoryRaw: string | null = null;
let cachedKey: string | undefined;
let cachedState: ConsentState = SERVER_STATE;

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(CONSENT_STORAGE_KEY) ?? memoryRaw;
  } catch {
    return memoryRaw;
  }
}

function parseChoices(raw: string | null): ConsentChoices | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    const choices = (parsed as { choices?: Record<string, unknown> } | null)?.choices;
    if (!choices || typeof choices !== "object") return null;
    return { analytics: choices.analytics === true, marketing: choices.marketing === true };
  } catch {
    return null;
  }
}

/** Same object until the stored answer or the open flag changes (useSyncExternalStore needs a stable snapshot). */
function getSnapshot(): ConsentState {
  const raw = readRaw();
  const key = `${reopened ? "1" : "0"}:${raw ?? ""}`;
  if (key !== cachedKey) {
    const choices = parseChoices(raw);
    cachedKey = key;
    cachedState = {
      decided: choices !== null,
      choices: choices ?? DENIED,
      open: choices === null || reopened,
    };
  }
  return cachedState;
}

function getServerSnapshot(): ConsentState {
  return SERVER_STATE;
}

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === CONSENT_STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Store the visitor's answer and close the banner. */
export function saveConsent(choices: Partial<ConsentChoices>): void {
  const raw = JSON.stringify({
    decidedAt: new Date().toISOString(),
    choices: { analytics: choices.analytics === true, marketing: choices.marketing === true },
  });
  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, raw);
    memoryRaw = null;
  } catch {
    memoryRaw = raw;
  }
  reopened = false;
  emit();
}

/** Reopen the banner so the visitor can change or withdraw the answer. */
export function openConsentSettings(): void {
  reopened = true;
  emit();
}

/** Full state for the banner. On the server and before hydration nothing is decided and the banner is closed. */
export function useConsentState(): ConsentState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** True only after the visitor has said yes to the category. */
export function useConsent(category: ConsentCategory): boolean {
  return useConsentState().choices[category];
}
