import { describe, expect, it } from "vitest";

import {
  loadDescribeCommunityRegistries,
  matchCommunityItems,
  toCommunitySearchRegistries,
} from "./registry-search";
import { getRegistryDescriptor, seededGroupsFor } from "./registry-descriptors";

/**
 * Network-free ranking on the committed seed (`config/community-registries.json`).
 * Every hit must belong to the queried section; a section query must never
 * fall back to alphabetic order over the whole registry (about1, about4, …).
 */
const registries = loadDescribeCommunityRegistries();

function groupsOf(registry: string, name: string): string[] {
  const descriptor = getRegistryDescriptor(registry);
  return descriptor ? seededGroupsFor(descriptor, name) : [];
}

function topGroups(query: string, max = 8): string[][] {
  return matchCommunityItems(registries, [query], max).map(({ registry, name }) => groupsOf(registry, name));
}

describe("matchCommunityItems on the real seed", () => {
  it("loads the describe registries from the descriptors", () => {
    expect(registries.map(({ namespace }) => namespace)).toEqual([
      "@shadcnblocks", "@tailark-oss", "@sajtmaskin",
    ]);
    expect(registries.every(({ items }) => items && items.length > 0)).toBe(true);
  });

  it.each([
    ["pricing", "pricing"],
    ["prislista", "pricing"],
    ["vanliga frågor", "faq"],
    ["meny", "menu"],
    ["hero", "hero"],
    ["omdömen", "testimonials"],
  ])("%s ranks only %s items", (query, group) => {
    const groups = topGroups(query);
    expect(groups.length).toBeGreaterThan(0);
    for (const itemGroups of groups) expect(itemGroups).toContain(group);
  });

  it("ranks pricing blocks before unrelated sections", () => {
    const hits = matchCommunityItems(registries, ["pricing"], 40);
    const names = hits.map(({ name }) => name);
    // Every seeded pricing block (5 + 2 + 1) and nothing else.
    expect(hits).toHaveLength(8);
    expect(names).toEqual(expect.arrayContaining(["pricing1", "pricing5", "mist-pricing-1", "pricing-section"]));
    expect(names).not.toContain("about1");
    expect(names).not.toContain("contact1");
  });

  it("returns nothing for a query without a relevant item", () => {
    expect(matchCommunityItems(registries, ["kvantdator"], 8)).toEqual([]);
  });

  it("ranks index items on their own category and description", () => {
    const search = toCommunitySearchRegistries([
      { registry: "@shadcnblocks", name: "about9", groups: ["about"], description: "Company story" },
      { registry: "@shadcnblocks", name: "pricing42", groups: ["pricing"], description: "Three plans" },
    ]);
    expect(matchCommunityItems(search, ["prislista"], 8).map(({ name }) => name)).toEqual(["pricing42"]);
  });
});
