import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getBriefingDefaultsFromManifest,
  getBriefingEnvKeysFromManifest,
  getWorkloadDefaultModelFromManifest,
} from "@/lib/ai-models/load-manifest";
import type { RegistryIndexItem } from "@/lib/shadcn/registry-service";
import type { ShadcnRegistryItem } from "@/lib/shadcn/registry-types";

const generateObject = vi.hoisted(() => vi.fn());
const createDirectModel = vi.hoisted(() => vi.fn((modelId: string) => ({ modelId })));
const recordLlmUsage = vi.hoisted(() => vi.fn());

vi.mock("ai", () => ({ generateObject }));
vi.mock("@/lib/builder/direct-model", () => ({ createDirectModel }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage }));

import {
  buildAddCommand,
  describeComponents,
  fallbackQueriesFromDescription,
  generateQueriesWithLlm,
  heuristicRankCandidates,
  makeDefaultFetchItem,
  matchCommunityItems,
  matchOfficialIndex,
  mergeCommunityRegistries,
  OFFICIAL_REGISTRY,
  QUERY_LLM_TIMEOUT_MS,
  RANK_LLM_TIMEOUT_MS,
  rankCandidatesWithLlm,
  simplifyQueries,
  simplifyQuery,
  withDescribeModelFailover,
  withTimeout,
  type CommunityRegistryDescriptor,
  type DescribeCandidate,
  type DescribeDeps,
} from "@/lib/shadcn/describe";

const QUERY_WORKLOAD = "shadcn_describe_queries";
const RANK_WORKLOAD = "shadcn_describe_ranking";

function clearAutoBriefEnv() {
  const keys = getBriefingEnvKeysFromManifest();
  vi.stubEnv(keys.serverAutoOpenAI, "");
  vi.stubEnv(keys.serverAutoAnthropic, "");
}

function sampleCandidates(): DescribeCandidate[] {
  return [
    {
      name: "pricing-table",
      registry: OFFICIAL_REGISTRY,
      description: "A pricing table",
      addCommand: "npx shadcn@latest add pricing-table",
    },
    {
      name: "table",
      registry: OFFICIAL_REGISTRY,
      description: "A data table",
      addCommand: "npx shadcn@latest add table",
    },
  ];
}

// ---------------------------------------------------------------------------
// Query generation (deterministic fallback)
// ---------------------------------------------------------------------------

describe("fallbackQueriesFromDescription", () => {
  it("extracts lowercase keyword queries and drops Swedish/English stopwords", () => {
    const queries = fallbackQueriesFromDescription(
      "En stapelbar med tre staplar som mäter försäljning",
    );
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.length).toBeLessThanOrEqual(3);
    // stopwords must never appear as a standalone query
    expect(queries).not.toContain("en");
    expect(queries).not.toContain("med");
    expect(queries).not.toContain("som");
    // everything is lowercase
    for (const q of queries) expect(q).toBe(q.toLowerCase());
    // the most specific keyword is surfaced
    expect(queries.some((q) => q.includes("försäljning"))).toBe(true);
  });

  it("returns 1-3 de-duplicated queries", () => {
    const queries = fallbackQueriesFromDescription("login login login form dialog");
    expect(queries.length).toBeGreaterThanOrEqual(1);
    expect(queries.length).toBeLessThanOrEqual(3);
    expect(new Set(queries).size).toBe(queries.length);
  });

  it("returns an empty array for an empty description", () => {
    expect(fallbackQueriesFromDescription("   ")).toEqual([]);
  });

  it("falls back to the raw text when there are no content tokens", () => {
    // Only stopwords -> no content tokens -> raw lowercase text.
    expect(fallbackQueriesFromDescription("en och med")).toEqual(["en och med"]);
  });
});

// ---------------------------------------------------------------------------
// No-results fallback (query simplification)
// ---------------------------------------------------------------------------

describe("simplifyQuery / simplifyQueries", () => {
  it("reduces a sentence to its single most specific keyword", () => {
    const simplified = simplifyQuery("a pricing table with three tiers");
    expect(simplified).toBe("pricing");
    expect(simplified.split(" ")).toHaveLength(1);
  });

  it("returns an empty string when the query has no content token", () => {
    expect(simplifyQuery("a the of")).toBe("");
  });

  it("keeps a simplified query only when it is new, else derives from description", () => {
    // "login form" simplifies to "login" which IS new vs the original query set.
    expect(simplifyQueries(["login form"], "login form")).toEqual(["login"]);
  });

  it("falls back to description keywords when simplification adds nothing new", () => {
    // A single-token query simplifies to itself (not new) -> description fallback.
    const out = simplifyQueries(["zzzznomatch"], "login form please");
    expect(out).not.toEqual(["zzzznomatch"]);
    expect(out.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// LLM steps degrade to the deterministic heuristic without a provider key.
// This is the same fallback the per-call abort timeout relies on, so a slow or
// unavailable provider yields a fast heuristic answer instead of a 504.
// ---------------------------------------------------------------------------

describe("LLM steps fall back to the heuristic without a provider key", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("generateQueriesWithLlm returns deterministic queries when no key is set", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const description = "a pricing table with three tiers";
    await expect(generateQueriesWithLlm(description)).resolves.toEqual(
      fallbackQueriesFromDescription(description),
    );
  });

  it("rankCandidatesWithLlm returns heuristic ranking when no key is set", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const candidates: DescribeCandidate[] = [
      {
        name: "pricing-table",
        registry: OFFICIAL_REGISTRY,
        description: "A pricing table",
        addCommand: "npx shadcn@latest add pricing-table",
      },
      {
        name: "table",
        registry: OFFICIAL_REGISTRY,
        description: "A data table",
        addCommand: "npx shadcn@latest add table",
      },
    ];
    const result = await rankCandidatesWithLlm(
      "a pricing table with three tiers",
      candidates,
      2,
    );
    expect(result.ranking).toBe("heuristic");
    expect(result.candidates[0]?.name).toBe("pricing-table");
  });
});

describe("LLM provider failover", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("tries Anthropic when the preferred OpenAI attempt fails", async () => {
    clearAutoBriefEnv();
    vi.stubEnv("OPENAI_API_KEY", "openai-test-key");
    vi.stubEnv("ANTHROPIC_API_KEY", "anthropic-test-key");
    const attemptedModels: string[] = [];

    const result = await withDescribeModelFailover(
      "query generation",
      5_000,
      async (model) => {
        attemptedModels.push(model);
        if (attemptedModels.length === 1) throw new Error("429 rate limited");
        return "anthropic-result";
      },
    );

    expect(result).toBe("anthropic-result");
    expect(attemptedModels).toEqual([
      getWorkloadDefaultModelFromManifest(QUERY_WORKLOAD),
      getBriefingDefaultsFromManifest().serverAutoAnthropic,
    ]);
  });

  it("returns null only after every configured provider fails", async () => {
    clearAutoBriefEnv();
    vi.stubEnv("OPENAI_API_KEY", "openai-test-key");
    vi.stubEnv("ANTHROPIC_API_KEY", "anthropic-test-key");
    const attemptedModels: string[] = [];

    const result = await withDescribeModelFailover(
      "ranking",
      5_000,
      async (model) => {
        attemptedModels.push(model);
        throw new Error("provider unavailable");
      },
    );

    expect(result).toBeNull();
    expect(attemptedModels).toEqual([
      getWorkloadDefaultModelFromManifest(RANK_WORKLOAD),
      getBriefingDefaultsFromManifest().serverAutoAnthropic,
    ]);
  });

  it("shares one deadline so the second provider does not get a fresh full budget", async () => {
    clearAutoBriefEnv();
    vi.stubEnv("OPENAI_API_KEY", "openai-test-key");
    vi.stubEnv("ANTHROPIC_API_KEY", "anthropic-test-key");
    let now = 1_000_000;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => now);
    const seen: number[] = [];
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      seen.push(ms);
      return new AbortController().signal;
    });
    try {
      const result = await withDescribeModelFailover("query generation", 1_000, async () => {
        if (seen.length === 1) {
          now += 600;
          throw new Error("429");
        }
        return "anthropic-ok";
      });
      expect(result).toBe("anthropic-ok");
      expect(seen).toEqual([1_000, 400]);
    } finally {
      dateNow.mockRestore();
      timeout.mockRestore();
    }
  });
});

describe("LLM call options", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    generateObject.mockReset();
    createDirectModel.mockClear();
    recordLlmUsage.mockClear();
  });

  it("uses Sol low for queries and medium for ranking, both with an 8192 ceiling", async () => {
    clearAutoBriefEnv();
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    generateObject
      .mockResolvedValueOnce({
        object: { queries: ["pricing table"] },
        usage: { inputTokens: 2, outputTokens: 3 },
      })
      .mockResolvedValueOnce({
        object: { picks: [{ index: 0, reason: "matches pricing" }] },
        usage: { inputTokens: 4, outputTokens: 5 },
      });

    await expect(generateQueriesWithLlm("a pricing table")).resolves.toEqual(["pricing table"]);
    const ranked = await rankCandidatesWithLlm("a pricing table", sampleCandidates(), 2);

    expect(QUERY_LLM_TIMEOUT_MS).toBe(20_000);
    expect(RANK_LLM_TIMEOUT_MS).toBe(25_000);
    expect(createDirectModel).toHaveBeenNthCalledWith(
      1,
      getWorkloadDefaultModelFromManifest(QUERY_WORKLOAD),
    );
    expect(createDirectModel).toHaveBeenNthCalledWith(
      2,
      getWorkloadDefaultModelFromManifest(RANK_WORKLOAD),
    );
    expect(generateObject).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        maxRetries: 1,
        maxOutputTokens: 8192,
        providerOptions: { openai: { reasoningEffort: "low" } },
      }),
    );
    expect(generateObject).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        maxRetries: 1,
        maxOutputTokens: 8192,
        providerOptions: { openai: { reasoningEffort: "medium" } },
      }),
    );
    expect(ranked.ranking).toBe("llm");
    expect(ranked.candidates[0]?.name).toBe("pricing-table");
    expect(recordLlmUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "describe",
        workload: QUERY_WORKLOAD,
        model: "openai/gpt-6.2-sol",
        usage: { inputTokens: 2, outputTokens: 3 },
      }),
    );
    expect(recordLlmUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "describe",
        workload: RANK_WORKLOAD,
        usage: { inputTokens: 4, outputTokens: 5 },
      }),
    );
  });

  it("uses an explicit AUTO_BRIEF override and keeps the classic output cap", async () => {
    const keys = getBriefingEnvKeysFromManifest();
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv(keys.serverAutoOpenAI, "gpt-4o");
    generateObject.mockResolvedValue({
      object: { queries: ["login"] },
      usage: { inputTokens: 1, outputTokens: 1 },
    });

    await expect(generateQueriesWithLlm("login form")).resolves.toEqual(["login"]);
    expect(createDirectModel).toHaveBeenCalledWith("gpt-4o");
    const options = generateObject.mock.calls[0]?.[0] as { maxOutputTokens?: number; providerOptions?: unknown };
    expect(options.maxOutputTokens).toBe(512);
    expect(options.providerOptions).toBeUndefined();
  });

  it.each([
    ["gpt-4o-mini", "gpt-6.2-sol"],
    ["openai/gpt-4o-mini", "openai/gpt-6.2-sol"],
    ["gpt-4.1", "gpt-6.2-sol"],
    ["openai/gpt-4.1", "openai/gpt-6.2-sol"],
  ])("resolves retired override %s before both payload and usage decisions", async (requested, resolved) => {
    clearAutoBriefEnv();
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    vi.stubEnv(getBriefingEnvKeysFromManifest().serverAutoOpenAI, requested);
    generateObject
      .mockResolvedValueOnce({ object: { queries: ["pricing"] }, usage: {} })
      .mockResolvedValueOnce({ object: { picks: [{ index: 0, reason: "pricing" }] }, usage: {} });
    await expect(generateQueriesWithLlm("pricing table")).resolves.toEqual(["pricing"]);
    expect((await rankCandidatesWithLlm("pricing table", sampleCandidates(), 1)).ranking).toBe("llm");
    for (const [index, [options]] of generateObject.mock.calls.entries()) {
      expect(options).toMatchObject({
        model: { modelId: resolved }, maxOutputTokens: 8192,
        providerOptions: { openai: { reasoningEffort: index === 0 ? "low" : "medium" } },
      });
    }
    expect(recordLlmUsage).toHaveBeenCalledTimes(2);
    for (const [usage] of recordLlmUsage.mock.calls) expect(usage.model).toBe(resolved);
  });

  it("falls back to the heuristic when every provider call fails", async () => {
    clearAutoBriefEnv();
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("ANTHROPIC_API_KEY", "anthropic-test-key");
    generateObject.mockRejectedValue(new Error("429 rate limited"));
    const description = "a pricing table with three tiers";

    await expect(generateQueriesWithLlm(description)).resolves.toEqual(
      fallbackQueriesFromDescription(description),
    );
    const ranked = await rankCandidatesWithLlm(description, sampleCandidates(), 2);
    expect(ranked.ranking).toBe("heuristic");
    expect(ranked.candidates[0]?.name).toBe("pricing-table");
    expect(generateObject.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

// ---------------------------------------------------------------------------
// Search (fuzzy over provided registry data)
// ---------------------------------------------------------------------------

const OFFICIAL_INDEX: RegistryIndexItem[] = [
  { name: "login-03", type: "registry:block", description: "A login form with image" },
  { name: "chart-bar-default", type: "registry:block", description: "A bar chart" },
  { name: "dialog", type: "registry:ui", description: "A modal dialog" },
  { name: "table", type: "registry:ui", description: "A data table" },
];

describe("matchOfficialIndex", () => {
  it("returns matching items sorted by score", () => {
    const matches = matchOfficialIndex(OFFICIAL_INDEX, ["login"], 5);
    expect(matches[0]?.name).toBe("login-03");
    expect(matches[0]?.registry).toBe(OFFICIAL_REGISTRY);
    expect(matches.every((m) => m.score > 0)).toBe(true);
  });

  it("returns nothing when no item matches the queries", () => {
    expect(matchOfficialIndex(OFFICIAL_INDEX, ["zzzznomatch"], 5)).toEqual([]);
  });

  it("respects the max cap", () => {
    const matches = matchOfficialIndex(OFFICIAL_INDEX, ["a"], 1);
    expect(matches.length).toBeLessThanOrEqual(1);
  });
});

describe("matchCommunityItems", () => {
  const registries: CommunityRegistryDescriptor[] = [
    {
      namespace: "@tailark",
      urlTemplate: "https://tailark.com/r/{name}.json",
      description: "hero features pricing",
      itemNames: ["hero-section-1", "pricing-1"],
    },
  ];

  it("scores seeded item names + namespace description", () => {
    const matches = matchCommunityItems(registries, ["pricing"], 5);
    expect(matches.some((m) => m.name === "pricing-1")).toBe(true);
    expect(matches.every((m) => m.registry === "@tailark")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Outbound-call timeout bounding (official fetches degrade instead of hanging)
// ---------------------------------------------------------------------------

describe("withTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves the value when the promise beats the budget", async () => {
    await expect(withTimeout(Promise.resolve("ok"), 5_000, "fallback")).resolves.toBe(
      "ok",
    );
  });

  it("resolves the fallback when the promise exceeds the budget", async () => {
    vi.useFakeTimers();
    const never = new Promise<string>(() => {});
    const raced = withTimeout(never, 5_000, "fallback");
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(raced).resolves.toBe("fallback");
  });
});

// ---------------------------------------------------------------------------
// Default community item fetch validates the payload (parity with official)
// ---------------------------------------------------------------------------

describe("makeDefaultFetchItem community payload validation", () => {
  const registries: CommunityRegistryDescriptor[] = [
    {
      namespace: "@tailark",
      urlTemplate: "https://tailark.com/r/{name}.json",
      description: "hero",
      itemNames: ["hero-1"],
    },
  ];

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("drops a 200 response with an empty/non-usable body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })),
    );
    const fetchItem = makeDefaultFetchItem(registries);
    await expect(
      fetchItem({ registry: "@tailark", name: "hero-1" }),
    ).resolves.toBeNull();
  });

  it("keeps a 200 response with a usable registry item", async () => {
    const usable = {
      name: "hero-1",
      files: [{ path: "hero-1.tsx", content: "export default function () {}" }],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(usable), { status: 200 })),
    );
    const fetchItem = makeDefaultFetchItem(registries);
    await expect(
      fetchItem({ registry: "@tailark", name: "hero-1" }),
    ).resolves.toMatchObject({ name: "hero-1" });
  });

  it("drops a non-ok community response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 404 })),
    );
    const fetchItem = makeDefaultFetchItem(registries);
    await expect(
      fetchItem({ registry: "@tailark", name: "hero-1" }),
    ).resolves.toBeNull();
  });

  it("sends Bearer to www.shadcnblocks.com and not to other community hosts", async () => {
    vi.stubEnv("SHADCNBLOCKS_API_KEY", "sk_test_fake_shadcnblocks_token");
    const fetchMock = vi.fn(async (_input: unknown, _init?: RequestInit) => {
      const usable = {
        name: "hero1",
        files: [{ path: "hero1.tsx", content: "export default function () {}" }],
      };
      return new Response(JSON.stringify(usable), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const fetchItem = makeDefaultFetchItem([
      {
        namespace: "@shadcnblocks",
        urlTemplate: "https://shadcnblocks.com/r/{name}.json",
        description: "hero",
        itemNames: ["hero1"],
      },
      {
        namespace: "@magicui",
        urlTemplate: "https://magicui.design/r/{name}",
        description: "animation",
        itemNames: ["marquee"],
      },
    ]);

    await fetchItem({ registry: "@shadcnblocks", name: "hero1" });
    await fetchItem({ registry: "@magicui", name: "marquee" });

    const blocksCall = fetchMock.mock.calls[0];
    expect(String(blocksCall?.[0])).toBe("https://www.shadcnblocks.com/r/hero1.json");
    expect(blocksCall?.[1]?.headers).toMatchObject({
      Authorization: "Bearer sk_test_fake_shadcnblocks_token",
    });

    const magicCall = fetchMock.mock.calls[1];
    expect(String(magicCall?.[0])).toBe("https://magicui.design/r/marquee");
    expect(magicCall?.[1]?.headers).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Candidate assembly
// ---------------------------------------------------------------------------

describe("buildAddCommand", () => {
  it("builds an unqualified command for the built-in official registry", () => {
    expect(buildAddCommand(OFFICIAL_REGISTRY, "login-03")).toBe(
      "npx shadcn@latest add login-03",
    );
  });

  it("namespace-qualifies community registries", () => {
    expect(buildAddCommand("@tailark-oss", "mist-hero-section-1")).toBe(
      "npx shadcn@latest add @tailark-oss/mist-hero-section-1",
    );
  });
});

describe("mergeCommunityRegistries", () => {
  it("reads registry list from components.json and item names from the seed", () => {
    const merged = mergeCommunityRegistries(
      {
        "@tailark-oss": "https://oss.tailark.com/r/radix/{name}.json",
        "@magicui": "https://magicui.design/r/{name}",
      },
      [
        {
          namespace: "@tailark-oss",
          url: "https://oss.tailark.com/r/radix/{name}.json",
          sectionMappings: {
            hero: ["mist-hero-section-1"],
            pricing: ["mist-pricing-1"],
          },
        },
      ],
    );
    const tailark = merged.find((r) => r.namespace === "@tailark-oss");
    expect(tailark?.itemNames.sort()).toEqual(["mist-hero-section-1", "mist-pricing-1"]);
    // A namespace without a seed still appears (from components.json) with no items.
    expect(merged.find((r) => r.namespace === "@magicui")?.itemNames).toEqual([]);
  });

  it("drops registry URLs missing the mandatory {name} placeholder", () => {
    const merged = mergeCommunityRegistries({ "@bad": "https://x.com/registry.json" }, []);
    expect(merged).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Ranking (heuristic fallback)
// ---------------------------------------------------------------------------

describe("heuristicRankCandidates", () => {
  const candidates: DescribeCandidate[] = [
    {
      name: "login-03",
      registry: OFFICIAL_REGISTRY,
      description: "A login form with image",
      addCommand: "npx shadcn@latest add login-03",
    },
    {
      name: "table",
      registry: OFFICIAL_REGISTRY,
      description: "A data table",
      addCommand: "npx shadcn@latest add table",
    },
  ];

  it("orders by description token overlap and clamps to the limit", () => {
    const ranked = heuristicRankCandidates("I need a login form", candidates, 1);
    expect(ranked).toHaveLength(1);
    expect(ranked[0].name).toBe("login-03");
    expect(ranked[0].reason).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Orchestrator (dependency-injected, no network / no LLM)
// ---------------------------------------------------------------------------

function makeDeps(overrides: Partial<DescribeDeps>): Partial<DescribeDeps> {
  const item: ShadcnRegistryItem = {
    name: "login-03",
    description: "A login form with image",
    dependencies: ["lucide-react"],
    registryDependencies: ["button", "input"],
    files: [{ path: "login-03.tsx", content: "export default function () {}" }],
  };
  return {
    generateQueries: async () => ["login"],
    rankCandidates: async (description, candidates, limit) => ({
      candidates: heuristicRankCandidates(description, candidates, limit),
      ranking: "heuristic",
    }),
    fetchOfficialIndex: async () => OFFICIAL_INDEX,
    fetchItem: async ({ registry, name }) =>
      registry === OFFICIAL_REGISTRY && name === "login-03" ? item : null,
    communityRegistries: [],
    ...overrides,
  };
}

describe("describeComponents (orchestrator)", () => {
  it("returns hydrated, ranked candidates for the happy path", async () => {
    const result = await describeComponents(
      { description: "a login form", limit: 5 },
      makeDeps({}),
    );
    expect(result.ranking).toBe("heuristic");
    expect(result.usedFallbackQueries).toBe(false);
    expect(result.candidates.length).toBeGreaterThan(0);
    const login = result.candidates.find((c) => c.name === "login-03");
    expect(login).toBeDefined();
    expect(login?.addCommand).toBe("npx shadcn@latest add login-03");
    expect(login?.registryDependencies).toEqual(["button", "input"]);
    // official candidates get preview PNG URLs
    expect(login?.previewLight).toContain("login-03");
    expect(login?.previewDark).toContain("login-03");
  });

  it("retries with simplified queries when the first search returns no hits", async () => {
    const result = await describeComponents(
      { description: "login form please" },
      makeDeps({ generateQueries: async () => ["zzzznomatch"] }),
    );
    expect(result.usedFallbackQueries).toBe(true);
    expect(result.candidates.some((c) => c.name === "login-03")).toBe(true);
  });

  it("clamps limit to 1..10", async () => {
    const result = await describeComponents(
      { description: "a login form", limit: 999 },
      makeDeps({
        // Return many candidates so the clamp is observable.
        fetchOfficialIndex: async () =>
          Array.from({ length: 20 }, (_, i) => ({
            name: `login-${i}`,
            type: "registry:block",
            description: "A login form",
          })),
        fetchItem: async ({ name }) => ({ name }),
      }),
    );
    expect(result.candidates.length).toBeLessThanOrEqual(10);
  });

  it("forwards the requested style to official item hydration", async () => {
    const seenStyles: (string | undefined)[] = [];
    await describeComponents(
      { description: "a login form", style: "new-york-v4" },
      makeDeps({
        fetchItem: async ({ registry, name, style }) => {
          seenStyles.push(style);
          return registry === OFFICIAL_REGISTRY && name === "login-03"
            ? { name: "login-03" }
            : null;
        },
      }),
    );
    expect(seenStyles).toContain("new-york-v4");
  });

  it("drops community candidates whose item cannot be verified", async () => {
    const result = await describeComponents(
      { description: "hero section" },
      makeDeps({
        generateQueries: async () => ["hero"],
        fetchOfficialIndex: async () => [],
        communityRegistries: [
          {
            namespace: "@tailark",
            urlTemplate: "https://tailark.com/r/{name}.json",
            description: "hero features",
            itemNames: ["hero-section-1"],
          },
        ],
        // community hydrate fails -> candidate dropped
        fetchItem: async () => null,
      }),
    );
    expect(result.candidates).toEqual([]);
  });
});
