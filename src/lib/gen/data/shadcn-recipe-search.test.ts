import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildRegistryCacheKey,
  clearRegistryMemoryCache,
  setRegistryMemoryCache,
} from "@/lib/shadcn/registry-memory-cache";
import {
  _clearShadcnRecipeSearchStateForTests,
  fetchOfficialIndexForResolver,
} from "./shadcn-recipe-search";

describe("fetchOfficialIndexForResolver", () => {
  const mockFetch = vi.fn();

  beforeEach(() => {
    _clearShadcnRecipeSearchStateForTests();
    clearRegistryMemoryCache();
    mockFetch.mockReset();
    vi.stubGlobal("fetch", mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the index items on success", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ items: [{ name: "login-01", type: "registry:block" }] }),
    });
    const items = await fetchOfficialIndexForResolver();
    expect(items).toHaveLength(1);
    expect(items?.[0]?.name).toBe("login-01");
  });

  it("returns null on network failure and negatively caches the failure", async () => {
    mockFetch.mockRejectedValue(new Error("offline"));
    await expect(fetchOfficialIndexForResolver()).resolves.toBeNull();
    const callsAfterFirst = mockFetch.mock.calls.length;
    // Second call within the failure TTL must NOT re-fetch.
    await expect(fetchOfficialIndexForResolver()).resolves.toBeNull();
    expect(mockFetch.mock.calls.length).toBe(callsAfterFirst);
  });

  it("returns null for an empty/invalid index payload", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ items: [] }) });
    await expect(fetchOfficialIndexForResolver()).resolves.toBeNull();
  });

  it("recovers within the failure TTL when the shared memory cache is warmed", async () => {
    mockFetch.mockRejectedValue(new Error("offline"));
    await expect(fetchOfficialIndexForResolver()).resolves.toBeNull();
    const callsAfterFailure = mockFetch.mock.calls.length;

    // Another consumer (or an abandoned-but-successful fetch) warms the shared
    // registry-service cache while the negative TTL is still active.
    setRegistryMemoryCache(buildRegistryCacheKey("index", { source: "official" }), {
      items: [{ name: "login-01", type: "registry:block" }],
    });

    const items = await fetchOfficialIndexForResolver();
    expect(items?.[0]?.name).toBe("login-01");
    // Served from the shared cache — no new network call.
    expect(mockFetch.mock.calls.length).toBe(callsAfterFailure);
  });

  it("absorbs a late rejection from a fetch abandoned by the timeout", async () => {
    vi.useFakeTimers();
    try {
      let rejectLate: ((err: Error) => void) | undefined;
      mockFetch.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            rejectLate = reject;
          }),
      );
      const resultPromise = fetchOfficialIndexForResolver();
      await vi.advanceTimersByTimeAsync(3_500);
      await expect(resultPromise).resolves.toBeNull();
      // The abandoned fetch rejects AFTER the timeout — must not produce an
      // unhandled promise rejection (vitest fails the test run on those).
      rejectLate?.(new Error("late upstream failure"));
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
