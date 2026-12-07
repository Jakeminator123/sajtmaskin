"use client";

/**
 * Full logg i buildern: modellens resonemang, arbetsloggen, råtexten och
 * builderns egna körordrar (reparationsprompten, integrationsbyggets start,
 * Alinas byggorder). Bara admin kan slå på den, och bara med en dold gest:
 * fem snabba tryck på byggkubens Bygglogg-flik, eller på «Visa detaljer» i ett
 * byggkort i den vanliga chatten. Valet sparas per webbläsare.
 *
 * Gesten ändrar bara vad klienten visar av data den redan har. Servern skickar
 * samma sak som förut till alla; för den som inte är admin gör gesten
 * ingenting, och ett sparat val gäller inte för ett konto som inte är admin.
 *
 * Lagringen följer `builder-cube-preference.ts`: `useSyncExternalStore` ger
 * servern och första klientrenderingen `false`, och två flikar följer
 * varandra via `storage`-händelsen.
 */

import { useCallback, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useAuthStore } from "@/lib/auth/auth-store";

export const FULL_BUILD_LOG_STORAGE_KEY = "sajtmaskin:builder:full-log";
/** Antal tryck i följd som slår om valet. */
export const FULL_BUILD_LOG_TAPS = 5;
/** Alla tryck ska rymmas inom det här fönstret (ms). */
export const FULL_BUILD_LOG_WINDOW_MS = 2000;

const listeners = new Set<() => void>();
let memoryValue: boolean | null = null;

function readStored(): boolean {
  if (memoryValue !== null) return memoryValue;
  try {
    return window.localStorage.getItem(FULL_BUILD_LOG_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

function writeStored(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(FULL_BUILD_LOG_STORAGE_KEY, "1");
    else window.localStorage.removeItem(FULL_BUILD_LOG_STORAGE_KEY);
    memoryValue = null;
  } catch {
    memoryValue = on;
  }
  for (const listener of listeners) listener();
}

function useIsAdmin(): boolean {
  return useAuthStore((state) => state.user?.isAdmin === true);
}

/** Sant bara för admin som har slagit på full logg i den här webbläsaren. */
export function useFullBuildLog(): boolean {
  const isAdmin = useIsAdmin();
  const stored = useSyncExternalStore(subscribe, readStored, () => false);
  return isAdmin && stored;
}

/**
 * Tryckhanteraren för gesten, eller `undefined` för den som inte är admin
 * (då räknas inga tryck alls). Var femte snabba tryck slår om valet och
 * säger det med en toast.
 */
export function useFullBuildLogGesture(): (() => void) | undefined {
  const isAdmin = useIsAdmin();
  const taps = useRef<number[]>([]);
  const onTap = useCallback(() => {
    const now = Date.now();
    const recent = [...taps.current, now].filter((at) => now - at <= FULL_BUILD_LOG_WINDOW_MS);
    if (recent.length < FULL_BUILD_LOG_TAPS) {
      taps.current = recent;
      return;
    }
    taps.current = [];
    const next = !readStored();
    writeStored(next);
    toast(next ? "Full logg på" : "Full logg av", {
      id: "full-build-log",
      description: next
        ? "Resonemang, arbetslogg och körordrar visas i den här webbläsaren."
        : "Byggloggen visar det kunden ser.",
    });
  }, []);
  return isAdmin ? onTap : undefined;
}

/** Minnesvärdet överlever mellan tester — nollställ per test. */
export function resetFullBuildLogForTests(): void {
  memoryValue = null;
  try {
    window.localStorage.removeItem(FULL_BUILD_LOG_STORAGE_KEY);
  } catch {
    // ingen lagring i den här miljön
  }
  for (const listener of listeners) listener();
}

/** Testhjälp: slå på eller av utan gest. */
export function setFullBuildLogForTests(on: boolean): void {
  writeStored(on);
}
