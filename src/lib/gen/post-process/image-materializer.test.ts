import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/config", () => ({
  SECRETS: {
    unsplashAccessKey: "test-unsplash-key",
  },
  FEATURES: {
    useUnsplash: true,
  },
}));

import { materializeImages } from "./image-materializer";

const originalFetch = global.fetch;

describe("materializeImages", () => {
  beforeEach(() => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/search/photos")) {
        const query = new URL(url).searchParams.get("query") ?? "unknown";
        return new Response(
          JSON.stringify({
            results: [
              {
                urls: {
                  raw: `https://images.unsplash.com/${encodeURIComponent(query)}`,
                },
                links: {
                  download_location: `https://api.unsplash.com/photos/${encodeURIComponent(query)}/download`,
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    global.fetch = originalFetch;
  });

  it("keeps malformed placeholder encoding without aborting post-processing", async () => {
    const content = '<img src="/placeholder.svg?width=800&height=600&text=bad%ZZquery" />';

    const result = await materializeImages(content);

    expect(result).toMatchObject({ content, replacedCount: 0, skippedCount: 0 });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("searches for the literal stock-photo subject in a new site's code", async () => {
    const content =
      '<img src="/placeholder.svg?width=1440&height=900&text=brown%20bear%20cubs" alt="Brunbjörnsungar" />';

    const result = await materializeImages(content);

    expect(result).toMatchObject({ replacedCount: 1, searchHitCount: 1, fallbackCount: 0 });
    expect(result.content).toContain("https://images.unsplash.com/brown%20bear%20cubs");
    expect(vi.mocked(global.fetch).mock.calls.map(([url]) => String(url))).toContain(
      "https://api.unsplash.com/search/photos?query=brown%20bear%20cubs&per_page=1&orientation=landscape",
    );
  });

  it("leaves ordinary direct photos, user media and authored illustrations in place", async () => {
    const content = [
      '<img src="https://images.unsplash.com/photo-1530595467537-0b5996c41f2d" />',
      '<img src="https://example.com/our-photo.jpg" />',
      '<img src="/images/bear-illustration.svg" />',
    ].join("\n");

    expect(await materializeImages(content)).toMatchObject({
      content,
      replacedCount: 0,
      searchHitCount: 0,
      fallbackCount: 0,
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("replaces the local URL by position while preserving external URLs, CSS and JSX", async () => {
    const local = "/placeholder.svg?width=320&height=200&text=oak";
    const external = "https://cdn.example" + local;
    const code = (image: string) => [
      '<img src="' + external + '" />',
      '<img src="//cdn.example' + local + '" />',
      '<img src="https://cdn.example/redirect?next=' + local + '" />',
      '.hero{background:url(' + image + ');color:red}.next{display:grid}',
      '.alt{background:URL(  ' + image + '  ) center/cover}',
      "<Image src={'" + image + "'} alt='Eken' />",
      "<Image src={`" + image + "`} />",
    ].join("\n");
    const result = await materializeImages(code(local), { maxReplacements: 4 });

    expect(result.content).toBe(code("https://images.unsplash.com/oak?w=320&h=200&fit=crop&q=80"));
    expect(result.searchHitCount).toBe(4);
  });

  it("falls back to bounded dimensions for invalid placeholder sizes", async () => {
    const content =
      '<img src="/placeholder.svg?width=999999&height=-2&text=bounded+image" />';

    const result = await materializeImages(content);

    expect(result.content).toContain("?w=800&h=600&fit=crop&q=80");
  });

  it("limits how many placeholders are materialized per run", async () => {
    const content = [
      '<img src="/placeholder.svg?width=800&height=600&text=first+image" />',
      '<img src="/placeholder.svg?width=800&height=600&text=second+image" />',
      '<img src="/placeholder.svg?width=800&height=600&text=third+image" />',
    ].join("\n");

    const result = await materializeImages(content, { maxReplacements: 2 });

    expect(result.replacedCount).toBe(2);
    expect(result.skippedCount).toBe(1);
    expect(result.content).toContain("https://images.unsplash.com/first%20image");
    expect(result.content).toContain("https://images.unsplash.com/second%20image");
    expect(result.content).toContain('/placeholder.svg?width=800&height=600&text=third+image');
  });

  it("dedupes identical placeholders so only one search request is needed", async () => {
    const content = [
      '<img src="/placeholder.svg?width=800&height=600&text=hero+image" />',
      '<img src="/placeholder.svg?width=800&height=600&text=hero+image" />',
    ].join("\n");

    const result = await materializeImages(content, { maxReplacements: 2 });

    expect(result.replacedCount).toBe(2);
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    const searchCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes("/search/photos"),
    );
    expect(searchCalls).toHaveLength(1);
  });

  it("processes each selected placeholder exactly once under concurrent resolution", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/search/photos")) {
        const query = new URL(url).searchParams.get("query") ?? "unknown";
        const delayMs =
          query === "first image" ? 30 : query === "second image" ? 5 : 15;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return new Response(
          JSON.stringify({
            results: [
              {
                urls: {
                  raw: `https://images.unsplash.com/${encodeURIComponent(query)}`,
                },
                links: {
                  download_location: `https://api.unsplash.com/photos/${encodeURIComponent(query)}/download`,
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const content = [
      '<img src="/placeholder.svg?width=800&height=600&text=first+image" />',
      '<img src="/placeholder.svg?width=800&height=600&text=second+image" />',
      '<img src="/placeholder.svg?width=800&height=600&text=third+image" />',
    ].join("\n");

    const result = await materializeImages(content, { maxReplacements: 3 });

    expect(result.replacedCount).toBe(3);
    expect(result.skippedCount).toBe(0);
    expect(result.content).toContain("https://images.unsplash.com/first%20image");
    expect(result.content).toContain("https://images.unsplash.com/second%20image");
    expect(result.content).toContain("https://images.unsplash.com/third%20image");

    const searchCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes("/search/photos"),
    );
    expect(searchCalls).toHaveLength(3);
  });

  it("uses fallback image and reports reason on 401 (invalid key)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Unauthorized", { status: 401 })),
    );

    const content =
      '<img src="/placeholder.svg?width=800&height=600&text=hero+banner" />';

    const result = await materializeImages(content, { maxReplacements: 1 });

    expect(result.replacedCount).toBe(1);
    expect(result).toMatchObject({ searchHitCount: 0, fallbackCount: 1 });
    expect(result.content).toContain("images.unsplash.com/photo-");
    expect(result.content).not.toContain("placeholder.svg");
  });

  it("uses fallback image and reports reason on 429 (rate limited)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Too Many Requests", { status: 429 })),
    );

    const content =
      '<img src="/placeholder.svg?width=400&height=400&text=product+shot" />';

    const result = await materializeImages(content, { maxReplacements: 1 });

    expect(result.replacedCount).toBe(1);
    expect(result.content).toContain("images.unsplash.com/photo-");
    expect(result.content).not.toContain("placeholder.svg");
  });

  it("uses fallback image on network error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("Network failure");
      }),
    );

    const content =
      '<img src="/placeholder.svg?width=800&height=600&text=landscape+photo" />';

    const result = await materializeImages(content, { maxReplacements: 1 });

    expect(result.replacedCount).toBe(1);
    expect(result.content).toContain("images.unsplash.com/photo-");
    expect(result.content).not.toContain("placeholder.svg");
  });

  it("rejects untrusted image and tracking URLs from the provider response", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/search/photos")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                urls: { raw: "https://evil.example/stolen-image" },
                links: { download_location: "https://evil.example/steal-key" },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await materializeImages(
      '<img src="/placeholder.svg?width=800&height=600&text=hero+banner" />',
      { maxReplacements: 1 },
    );

    expect(result.content).not.toContain("evil.example");
    expect(result.content).toContain("images.unsplash.com/photo-");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("evil.example"))).toBe(false);
  });

  it("does not forward the Unsplash key to an untrusted tracking URL", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/search/photos")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                urls: { raw: "https://images.unsplash.com/photo-safe" },
                links: { download_location: "https://evil.example/steal-key" },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await materializeImages(
      '<img src="/placeholder.svg?width=800&height=600&text=hero+banner" />',
      { maxReplacements: 1 },
    );

    expect(result.content).toContain("https://images.unsplash.com/photo-safe");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("evil.example"))).toBe(false);
  });
});
