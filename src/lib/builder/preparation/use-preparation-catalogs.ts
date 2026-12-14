"use client";

/**
 * The two static catalogs the preparation panel reads (L5b PR M): the
 * building blocks (`GET /api/dossiers/catalog`) and the variants, cards and
 * deterministic suggestions (`GET /api/builder/init-catalog`). Neither calls a
 * model; both are static per deployment, so each URL is read once per page
 * and kept. A failed read is kept too until «Försök igen» (no retry loop).
 */
import { useCallback, useEffect, useState } from "react";
import type { DossierCatalogResponse } from "@/lib/builder/dossier-catalog";
import type { SiteTypeChoice } from "@/lib/builder/init-build-choices";
import type { CustomerInitCatalogResponse } from "./customer-init-catalog";

type Entry = { data: unknown; error: string | null; loading: boolean };

const cache = new Map<string, Entry>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

/** Starts one read per URL; a kept answer or error is not read again. */
function load(url: string): void {
  if (cache.has(url)) return;
  const entry: Entry = { data: null, error: null, loading: true };
  cache.set(url, entry);
  notify();
  void (async () => {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      entry.data = await response.json();
    } catch (error) {
      entry.error = error instanceof Error ? `Kunde inte hämta katalogen: ${error.message}` : "Kunde inte hämta katalogen.";
    } finally {
      entry.loading = false;
      notify();
    }
  })();
}

/** Tests: forget every read. */
export function resetPreparationCatalogsForTests(): void {
  cache.clear();
}

export const DOSSIER_CATALOG_URL = "/api/dossiers/catalog";

export function initCatalogUrl(siteType: SiteTypeChoice, variantId?: string): string {
  if (siteType === "auto") return "/api/builder/init-catalog";
  const params = new URLSearchParams({ siteType });
  if (variantId) params.set("variantId", variantId);
  return `/api/builder/init-catalog?${params.toString()}`;
}

export interface PreparationCatalogs {
  dossiers: DossierCatalogResponse | null;
  init: CustomerInitCatalogResponse | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

/** Reads only while `enabled` (the panel is open). */
export function usePreparationCatalogs(enabled: boolean, siteType: SiteTypeChoice, variantId?: string): PreparationCatalogs {
  const [, setTick] = useState(0);
  const [attempt, setAttempt] = useState(0);
  // The variants and cards are the same in every answer: keep showing the
  // last one while a new suggestion query loads.
  const [lastInit, setLastInit] = useState<CustomerInitCatalogResponse | null>(null);
  const initUrl = initCatalogUrl(siteType, variantId);

  useEffect(() => {
    const listener = () => setTick((tick) => tick + 1);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    load(DOSSIER_CATALOG_URL);
    load(initUrl);
  }, [enabled, initUrl, attempt]);

  const dossiers = enabled ? cache.get(DOSSIER_CATALOG_URL) : undefined;
  const init = enabled ? cache.get(initUrl) : undefined;
  const initData = (init?.data as CustomerInitCatalogResponse | null | undefined) ?? null;

  // Derived state, set during render (React's pattern for «adjust on change»).
  if (initData && initData !== lastInit) setLastInit(initData);

  const retry = useCallback(() => {
    for (const url of [DOSSIER_CATALOG_URL, initUrl]) {
      if (cache.get(url)?.error) cache.delete(url);
    }
    setAttempt((count) => count + 1);
  }, [initUrl]);

  return {
    dossiers: (dossiers?.data as DossierCatalogResponse | null | undefined) ?? null,
    init: initData ?? lastInit,
    loading: Boolean(dossiers?.loading || init?.loading),
    error: dossiers?.error ?? init?.error ?? null,
    retry,
  };
}
