import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildRegistryCacheKey,
  clearRegistryMemoryCache,
  setRegistryMemoryCache,
} from "@/lib/shadcn/registry-memory-cache";
import { getRegistryDescriptor } from "@/lib/shadcn/registry-descriptors";
import type { InferredCapabilities } from "../capability-inference";
import {
  _clearShadcnRecipeSearchStateForTests,
  buildRecipeSearchIntents,
  detectSectionTypes,
  fetchOfficialIndexForResolver,
} from "./shadcn-recipe-search";

function caps(overrides: Partial<InferredCapabilities> = {}): InferredCapabilities {
  return {
    needsMotion: false,
    needs3D: false,
    needsPhysics: false,
    needsParallax: false,
    needsPayments: false,
    needsCharts: false,
    needsDatabase: false,
    needsAuth: false,
    needsAppShell: false,
    needsDataUI: false,
    needsForms: false,
    needsGame: false,
    needsEcommerce: false,
    needsCarousel: false,
    needsPremiumVisuals: false,
    needsCalendar: false,
    needsCommandSearch: false,
    needsThemeToggle: false,
    ...overrides,
  };
}

describe("buildRecipeSearchIntents", () => {
  it("maps capability signals to concept queries with legacy-tier priorities", () => {
    const intents = buildRecipeSearchIntents(
      caps({ needsAuth: true, needsCharts: true }),
      "bygg en medlemssida",
    );
    const byQuery = new Map(intents.map((intent) => [intent.query, intent]));
    expect(byQuery.get("login")?.priority).toBe(96);
    expect(byQuery.get("signup")?.priority).toBe(80);
    expect(byQuery.get("area chart interactive")?.priority).toBe(90);
    expect(byQuery.get("bar chart")?.priority).toBe(80);
  });

  it("detects Swedish prompt keywords as high-priority intents", () => {
    const intents = buildRecipeSearchIntents(caps(), "bygg en kontrollpanel för admin");
    const dashboard = intents.find((intent) => intent.query === "dashboard");
    expect(dashboard?.priority).toBe(98);
  });

  it("keeps item prices out of billing UI in recipe search", () => {
    const order = "Skapa en liten svensk webbplats åt Tallkorn, ett kvartersbageri. Visa veckans fyra bröd med pris, öppettider tisdag–lördag 07–15 och adressen Provgränd 4. Använd benvit bakgrund och mörkgröna rubriker. Låt en tydlig menyknapp hoppa till bröden på samma sida. Undvik omdömen och påhittade siffror.";
    const withAmount = "Visa varje produkt med pris och namn. Rågbröd 58 kr.";
    for (const prompt of [order, withAmount]) {
      expect(detectSectionTypes(prompt)).not.toContain("pricing");
      expect(buildRecipeSearchIntents(caps(), prompt).map((intent) => intent.query)).not.toContain("tabs");
    }
    const both = withAmount + " Lägg också till en prissektion för våra abonnemang.";
    expect(detectSectionTypes(both)).toContain("pricing");
    expect(buildRecipeSearchIntents(caps(), both).map((intent) => intent.query)).toContain("tabs");
  });

  it("adds marketing section queries from the prompt", () => {
    const intents = buildRecipeSearchIntents(caps(), "en hero med pricing och faq");
    const queries = intents.map((intent) => intent.query);
    expect(queries).toContain("hero");
    expect(queries).toContain("pricing");
    expect(queries).toContain("faq");
  });

  it("returns no intents when nothing is detected", () => {
    expect(buildRecipeSearchIntents(caps(), "gör något fint")).toEqual([]);
  });

  it("is deterministic for the same input", () => {
    const a = buildRecipeSearchIntents(caps({ needsAuth: true }), "bygg login");
    const b = buildRecipeSearchIntents(caps({ needsAuth: true }), "bygg login");
    expect(a).toEqual(b);
  });
});

describe("detectSectionTypes", () => {
  it("covers every @tailark-oss community section key used in the seed", () => {
    const probes: Array<{ prompt: string; section: string }> = [
      { prompt: "hero banner", section: "hero" },
      { prompt: "feature cards", section: "features" },
      { prompt: "pricing paket", section: "pricing" },
      { prompt: "call to action", section: "cta" },
      { prompt: "faq frågor", section: "faq" },
      { prompt: "footer sidfot", section: "footer" },
      { prompt: "testimonial omdöme", section: "testimonials" },
      { prompt: "kontaktformulär", section: "contact" },
      { prompt: "team medarbetare", section: "team" },
      { prompt: "stats kpi", section: "stats" },
      { prompt: "kundloggor trusted by", section: "logo-cloud" },
      { prompt: "integrationer connectors", section: "integrations" },
      { prompt: "content section textblock", section: "content" },
    ];
    for (const { prompt, section } of probes) {
      expect(detectSectionTypes(prompt), prompt).toContain(section);
    }
  });

  it("does not read a cookie or campaign banner as a hero", () => {
    expect(detectSectionTypes("Lägg till en cookie-banner")).not.toContain("hero");
    expect(detectSectionTypes("En kampanjbanner högst upp")).not.toContain("hero");
    expect(detectSectionTypes("hero banner")).toContain("hero");
  });

  it("detects an about section from phrases, not from the bare word", () => {
    expect(detectSectionTypes("En sida med Om oss och kontakt")).toContain("about");
    expect(detectSectionTypes("Add an About us page")).toContain("about");
    expect(detectSectionTypes("a site about dogs")).not.toContain("about");
    expect(detectSectionTypes("Skriv om texten på startsidan")).not.toContain("about");
  });

  it("covers every @shadcnblocks section key in the seed, so no seeded pool is unreachable", () => {
    const seed = getRegistryDescriptor("@shadcnblocks");
    const sectionKeys = Object.keys(seed?.sectionMappings ?? {});
    expect(sectionKeys.length).toBeGreaterThan(0);
    const promptBySection: Record<string, string> = {
      hero: "hero",
      "before-after": "före och efter",
      timeline: "tidslinje",
      "cookie-banner": "cookie-banner",
      cart: "varukorg",
      features: "feature",
      pricing: "pricing",
      testimonials: "testimonial",
      cta: "call to action",
      faq: "faq",
      footer: "footer",
      navbar: "navbar",
      contact: "kontakt",
      about: "om oss",
      stats: "statistik",
      team: "teamet",
      "logo-cloud": "kundloggor",
      integrations: "integrationer",
    };
    for (const key of sectionKeys) {
      const prompt = promptBySection[key];
      expect(prompt, `no probe for seeded section "${key}"`).toBeDefined();
      expect(detectSectionTypes(prompt!), key).toContain(key);
    }
  });
});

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
