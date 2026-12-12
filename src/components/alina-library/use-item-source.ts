"use client";

import { createContext, useContext, useEffect, useState } from "react";
import type { LibraryItemRef, LibraryItemSource } from "@/lib/alina-library/contract";
import type { CachedItemLoader } from "./library-api";
import { describeStreamError } from "./library-stream";

export const ItemLoaderContext = createContext<CachedItemLoader | null>(null);

export function useItemLoader(): CachedItemLoader {
  const loader = useContext(ItemLoaderContext);
  if (!loader) throw new Error("useItemLoader must be used inside <ItemLoaderContext.Provider>");
  return loader;
}

export type ItemSourceState =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "ready"; source: LibraryItemSource }
  | { state: "error"; message: string };

/**
 * The real source of one library item, fetched once per session and shared by
 * the overlay and the whole-sketch view. `ref` null (or `enabled` false) waits.
 */
export function useItemSource(ref: LibraryItemRef | null, enabled = true): ItemSourceState {
  const loader = useItemLoader();
  const registry = ref?.registry ?? null;
  const name = ref?.name ?? null;
  const style = ref?.style;
  const key = registry && name ? `${registry}/${name}/${style ?? ""}` : null;
  const cached = ref ? loader.peek(ref) : undefined;
  const [result, setResult] = useState<{ key: string; value: ItemSourceState } | null>(null);

  // Keyed on the item's identity, so a new ref object for the same item does not refetch.
  useEffect(() => {
    if (!registry || !name || !key || !enabled) return;
    const item: LibraryItemRef = style ? { registry, name, style } : { registry, name };
    if (loader.peek(item)) return;
    let live = true;
    loader.load(item).then(
      (source) => {
        if (live) setResult({ key, value: { state: "ready", source } });
      },
      (error: unknown) => {
        if (live) setResult({ key, value: { state: "error", message: describeStreamError(error) } });
      },
    );
    return () => {
      live = false;
    };
  }, [registry, name, style, key, enabled, loader]);

  if (!ref) return { state: "idle" };
  if (cached) return { state: "ready", source: cached };
  if (result?.key === key) return result.value;
  return enabled ? { state: "loading" } : { state: "idle" };
}
