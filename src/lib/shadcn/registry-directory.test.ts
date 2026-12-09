import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearRegistryDirectoryCache,
  getRegistryDirectory,
  parseRegistryDirectory,
  REGISTRY_DIRECTORY_URL,
  searchRegistryDirectory,
} from "./registry-directory";

/** Shape of `https://ui.shadcn.com/r/registries.json` entries (2026-12-09). */
function entry(name: string, description: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    homepage: `https://${name.slice(1)}.example`,
    url: `https://${name.slice(1)}.example/r/{name}.json`,
    description,
    health: { status: "healthy", hidden: false, score: 98 },
    ranking: { version: 1, score: 90, itemCount: 120 },
    ...overrides,
  };
}

const PAYLOAD = [
  entry("@magicui", "Animated components and text effects built with React and Motion.", { ranking: { score: 99, itemCount: 258 } }),
  entry("@motion-kit", "Animated text, cards and marquees.", { ranking: { score: 80, itemCount: 40 } }),
  entry("@shadcnblocks", "Marketing blocks for landing pages.", { health: { status: "degraded" }, ranking: { score: 75, itemCount: 6907 } }),
  entry("@down", "Animated everything.", { health: { status: "unavailable" } }),
  entry("@hidden", "Animated but hidden.", { health: { status: "healthy", hidden: true } }),
  entry("not-a-namespace", "Animated, but no @."),
  entry("@MagicUI", "Duplicate with other casing."),
  entry("@cards3d", "3D card effects.", { ranking: { score: 50, itemCount: "many" } }),
];

afterEach(() => {
  vi.unstubAllGlobals();
  clearRegistryDirectoryCache();
});

describe("parseRegistryDirectory", () => {
  it("keeps name, description, count, health and rank, and drops hidden, malformed and duplicate entries", () => {
    const { entries, totalItems } = parseRegistryDirectory(PAYLOAD);
    expect(entries.map((item) => item.name)).toEqual(["@magicui", "@motion-kit", "@shadcnblocks", "@down", "@cards3d"]);
    expect(entries[0]).toEqual({
      name: "@magicui",
      description: "Animated components and text effects built with React and Motion.",
      itemCount: 258,
      health: "healthy",
      rank: 99,
    });
    expect(entries.find((item) => item.name === "@cards3d")?.itemCount).toBeNull();
    expect(totalItems).toBe(258 + 40 + 6907 + 120);
  });

  it("never keeps an address, so nothing downstream can fetch one", () => {
    const serialized = JSON.stringify(parseRegistryDirectory(PAYLOAD));
    expect(serialized).not.toMatch(/https?:|\{name\}|homepage|url/u);
  });

  it("clips long descriptions to one line", () => {
    const [parsed] = parseRegistryDirectory([entry("@long", `Line one\nline two ${"x".repeat(400)}`)]).entries;
    expect(parsed.description).not.toContain("\n");
    expect(parsed.description.length).toBeLessThanOrEqual(300);
  });

  it.each([[{}], [[]], [[{ name: 7 }]], ["text"]])("throws on a payload that is not the directory (%#)", (payload) => {
    expect(() => parseRegistryDirectory(payload)).toThrow();
  });
});

describe("searchRegistryDirectory", () => {
  const { entries } = parseRegistryDirectory(PAYLOAD);
  const enabled = new Set(["@shadcn", "@shadcnblocks"]);

  it("ranks by the query's words, prefers healthy and better-ranked registries, and leaves out registries that are down", () => {
    const hits = searchRegistryDirectory(entries, "animated text", { limit: 5, enabled });
    expect(hits.map((hit) => hit.name)).toEqual(["@magicui", "@motion-kit"]);
    expect(hits.every((hit) => !hit.enabled)).toBe(true);
  });

  it("says which registries are switched on in Sajtmaskin", () => {
    const [hit] = searchRegistryDirectory(entries, "marketing blocks", { limit: 3, enabled });
    expect(hit).toMatchObject({ name: "@shadcnblocks", enabled: true, health: "degraded" });
  });

  it("finds the singular of an English plural and respects the limit", () => {
    expect(searchRegistryDirectory(entries, "3d cards", { limit: 1, enabled }).map((hit) => hit.name)).toEqual(["@cards3d"]);
    expect(searchRegistryDirectory(entries, "med och", { limit: 5, enabled })).toEqual([]);
  });
});

describe("getRegistryDirectory", () => {
  it("reads only the fixed directory address and caches the result", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(PAYLOAD), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const first = await getRegistryDirectory();
    const second = await getRegistryDirectory();
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(REGISTRY_DIRECTORY_URL, expect.anything());
    expect(REGISTRY_DIRECTORY_URL).toBe("https://ui.shadcn.com/r/registries.json");
  });

  it("throws when the directory cannot be read, and tries again next time", async () => {
    const fetchMock = vi.fn(async () => new Response("nope", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(getRegistryDirectory()).rejects.toThrow("HTTP 503");
    await expect(getRegistryDirectory()).rejects.toThrow("HTTP 503");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
