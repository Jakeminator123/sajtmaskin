import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCommunityRegistryRequest,
  communityRegistryFetchHeaders,
  readRegistryItemSource,
  readRegistryItemSourceWithStatus,
  registryDescriptorForUrl,
  rewriteCommunityRegistryUrl,
} from "./community-registry-fetch";

const FAKE_KEY = "sk_test_fake_shadcnblocks_token";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("registryDescriptorForUrl", () => {
  it("maps a URL only to the descriptor that publishes on that host", () => {
    const ns = (url: string) => registryDescriptorForUrl(url)?.namespace;
    expect(ns("https://shadcnblocks.com/r/hero1.json")).toBe("@shadcnblocks");
    expect(ns("https://www.shadcnblocks.com/r/hero1.json")).toBe("@shadcnblocks");
    expect(ns("https://www.shadcnblocks.com/r/registry.json")).toBe("@shadcnblocks");
    expect(ns("https://oss.tailark.com/r/radix/mist-hero-section-1.json")).toBe("@tailark-oss");
    expect(ns("https://evil.shadcnblocks.com.example/r/hero1.json")).toBeUndefined();
    expect(ns("https://magicui.design/r/marquee")).toBeUndefined();
    expect(ns("https://ui.shadcn.com/r/styles/new-york/button.json")).toBeUndefined();
    expect(ns("not-a-url")).toBeUndefined();
  });
});

describe("rewriteCommunityRegistryUrl", () => {
  it("rewrites the apex host to www so Authorization survives the redirect", () => {
    expect(rewriteCommunityRegistryUrl("https://shadcnblocks.com/r/hero1.json")).toBe(
      "https://www.shadcnblocks.com/r/hero1.json",
    );
  });

  it("leaves www and other hosts unchanged", () => {
    expect(rewriteCommunityRegistryUrl("https://www.shadcnblocks.com/r/hero1.json")).toBe(
      "https://www.shadcnblocks.com/r/hero1.json",
    );
    expect(rewriteCommunityRegistryUrl("https://oss.tailark.com/r/radix/{name}.json")).toBe(
      "https://oss.tailark.com/r/radix/{name}.json",
    );
  });
});

describe("communityRegistryFetchHeaders", () => {
  it("sends Bearer only for shadcnblocks when the key is set", () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", FAKE_KEY);
    expect(communityRegistryFetchHeaders("https://www.shadcnblocks.com/r/hero1.json")).toEqual({
      Authorization: `Bearer ${FAKE_KEY}`,
    });
    expect(communityRegistryFetchHeaders("https://shadcnblocks.com/r/hero1.json")).toEqual({
      Authorization: `Bearer ${FAKE_KEY}`,
    });
  });

  it("sends nothing for other registries even when the key is set", () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", FAKE_KEY);
    expect(
      communityRegistryFetchHeaders("https://oss.tailark.com/r/radix/mist-hero-section-1.json"),
    ).toEqual({});
    expect(communityRegistryFetchHeaders("https://sajtmaskin.vercel.app/r/saas-hero.json")).toEqual({});
    expect(communityRegistryFetchHeaders("https://magicui.design/r/marquee")).toEqual({});
    expect(communityRegistryFetchHeaders("https://shadcnblocks.com.evil.example/r/hero1.json")).toEqual({});
    expect(
      communityRegistryFetchHeaders("https://ui.shadcn.com/r/styles/new-york/button.json"),
    ).toEqual({});
  });

  it("keeps unauthenticated fetches when the key is missing or blank", () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "");
    expect(communityRegistryFetchHeaders("https://www.shadcnblocks.com/r/hero1.json")).toEqual({});
    vi.unstubAllEnvs();
    expect(communityRegistryFetchHeaders("https://www.shadcnblocks.com/r/hero1.json")).toEqual({});
  });
});

describe("buildCommunityRegistryRequest", () => {
  it("rewrites apex to www and attaches Bearer", () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", FAKE_KEY);
    const { url, init } = buildCommunityRegistryRequest(
      "https://shadcnblocks.com/r/pricing1.json",
      { signal: AbortSignal.timeout(1_000) },
    );
    expect(url).toBe("https://www.shadcnblocks.com/r/pricing1.json");
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${FAKE_KEY}` });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("does not invent headers for non-shadcnblocks URLs", () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", FAKE_KEY);
    const { url, init } = buildCommunityRegistryRequest("https://magicui.design/r/marquee");
    expect(url).toBe("https://magicui.design/r/marquee");
    expect(init.headers).toBeUndefined();
  });
});

/**
 * Licence gate at the one place every registry item is fetched. In production
 * a preview-only registry (unverified or Commons Clause licence) must behave
 * exactly like an unknown registry: no request leaves the server.
 */
describe("readRegistryItemSource — preview-only registries", () => {
  const item = { name: "contact-booking", type: "registry:block", files: [{ path: "contact-booking.tsx", content: "export {}" }] };

  function stubFetch() {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(item), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("never fetches @klarhimmel or @weinc in production", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const fetchMock = stubFetch();
    expect(await readRegistryItemSource("@klarhimmel", "contact-booking")).toBeNull();
    expect(await readRegistryItemSource("@weinc", "chalkboard-cafe-menu-where-a-felt-eraser-wipes-the-prices-and-chalk-writes-new-ones")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed in a production build without a Vercel signal", async () => {
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("NEXT_PUBLIC_VERCEL_ENV", "");
    vi.stubEnv("NODE_ENV", "production");
    const fetchMock = stubFetch();
    expect(await readRegistryItemSource("@klarhimmel", "contact-booking")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches from the registry's own host, without any key, in preview", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("SHADCNBLOCKS_API_KEY", FAKE_KEY);
    const fetchMock = stubFetch();
    await readRegistryItemSource("@klarhimmel", "contact-booking");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit | undefined];
    expect(String(url)).toBe("https://ui.klarhimmel.com/r/contact-booking.json");
    expect(JSON.stringify(init?.headers ?? {})).not.toContain(FAKE_KEY);
  });

  // Rest 3 on #2256: a 404 is the registry's lasting answer; no answer or another status is not.
  it("tells a 404 from a registry that did not answer, and keeps readRegistryItemSource as before", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    const answers: (() => Promise<Response>)[] = [
      async () => new Response("not found", { status: 404 }),
      async () => new Response("gone", { status: 410 }),
      async () => new Response("oops", { status: 500 }),
      async () => {
        throw new TypeError("fetch failed");
      },
      async () => new Response(JSON.stringify(item), { status: 200 }),
    ];
    const fetchMock = vi.fn(() => answers.shift()!());
    vi.stubGlobal("fetch", fetchMock);
    const status = async () => (await readRegistryItemSourceWithStatus("@klarhimmel", "contact-booking")).status;
    expect([await status(), await status(), await status(), await status(), await status()])
      .toEqual(["not-found", "not-found", "unreadable", "unreadable", "ok"]);
    answers.push(async () => new Response("not found", { status: 404 }));
    expect(await readRegistryItemSource("@klarhimmel", "contact-booking")).toBeNull();
    expect(await readRegistryItemSourceWithStatus("@sajtmaskin", "does-not-exist")).toEqual({ status: "not-found" });
  });

  it("maps the new hosts only to their own descriptors", () => {
    expect(registryDescriptorForUrl("https://ui.klarhimmel.com/r/registry.json")?.namespace).toBe("@klarhimmel");
    expect(registryDescriptorForUrl("https://we.inc/r/chalkboard-cafe-menu-where-a-felt-eraser-wipes-the-prices-and-chalk-writes-new-ones.json")?.namespace).toBe("@weinc");
    expect(registryDescriptorForUrl("https://klarhimmel.com/r/x.json")).toBeUndefined();
    expect(registryDescriptorForUrl("https://evil.we.inc.example/r/x.json")).toBeUndefined();
  });
});
