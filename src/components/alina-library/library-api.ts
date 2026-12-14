/**
 * Item and status loaders for the library lab. Injectable, so the dev lab and
 * the tests can run without the real endpoints.
 */

import type { LibraryItemRef, LibraryItemSource, LibraryStatus } from "@/lib/alina-library/contract";
import { LibraryStreamError, readErrorMessage } from "./library-stream";

export const LIBRARY_ITEM_ENDPOINT = "/api/admin/alina-library/item";
export const LIBRARY_STATUS_ENDPOINT = "/api/admin/alina-library/status";

export type LibraryItemLoader = (ref: LibraryItemRef, signal?: AbortSignal) => Promise<LibraryItemSource>;
export type LibraryStatusLoader = (signal?: AbortSignal) => Promise<LibraryStatus>;

export function itemCacheKey(ref: LibraryItemRef): string {
  return `${ref.registry}/${ref.name}${ref.style ? `?style=${ref.style}` : ""}`;
}

export const fetchLibraryItem: LibraryItemLoader = async (ref, signal) => {
  const params = new URLSearchParams({ registry: ref.registry, name: ref.name });
  if (ref.style) params.set("style", ref.style);
  const response = await fetch(`${LIBRARY_ITEM_ENDPOINT}?${params.toString()}`, { cache: "no-store", signal });
  if (response.status === 404) {
    throw new LibraryStreamError(
      (await readErrorMessage(response)) || "Byggblocket finns inte i biblioteket.",
      404,
    );
  }
  if (!response.ok) throw new LibraryStreamError(await readErrorMessage(response), response.status);
  return (await response.json()) as LibraryItemSource;
};

export const fetchLibraryStatus: LibraryStatusLoader = async (signal) => {
  const response = await fetch(LIBRARY_STATUS_ENDPOINT, { cache: "no-store", signal });
  if (!response.ok) throw new LibraryStreamError(await readErrorMessage(response), response.status);
  return (await response.json()) as LibraryStatus;
};

export interface CachedItemLoader {
  load(ref: LibraryItemRef): Promise<LibraryItemSource>;
  /** The source when it has already arrived. */
  peek(ref: LibraryItemRef): LibraryItemSource | undefined;
}

/**
 * Keeps each item's source in memory for the session: opening the same
 * proposal twice, or the whole-sketch view, does not fetch it again. A failed
 * load is forgotten so the next attempt retries.
 */
export function createCachedItemLoader(loader: LibraryItemLoader): CachedItemLoader {
  const pending = new Map<string, Promise<LibraryItemSource>>();
  const ready = new Map<string, LibraryItemSource>();
  return {
    load(ref) {
      const key = itemCacheKey(ref);
      const known = pending.get(key);
      if (known) return known;
      const promise = loader(ref).then(
        (source) => {
          ready.set(key, source);
          return source;
        },
        (error: unknown) => {
          pending.delete(key);
          throw error;
        },
      );
      pending.set(key, promise);
      return promise;
    },
    peek(ref) {
      return ready.get(itemCacheKey(ref));
    },
  };
}
