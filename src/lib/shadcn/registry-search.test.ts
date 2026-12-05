import { describe, expect, it } from "vitest";

import {
  loadSeededCommunityRegistries,
  matchCommunityItems,
  SECTION_SEARCH_TERMS,
  SMALL_BUSINESS_SECTION_TERMS,
  toCommunitySearchRegistries,
} from "./registry-search";
import { getRegistryDescriptor, seededGroupsFor } from "./registry-descriptors";

/**
 * Network-free ranking on the committed seed (`config/community-registries.json`).
 * Every hit must belong to the queried section; a section query must never
 * fall back to alphabetic order over the whole registry (about1, about4, …).
 */
const registries = loadSeededCommunityRegistries();

function groupsOf(registry: string, name: string): string[] {
  const descriptor = getRegistryDescriptor(registry);
  return descriptor ? seededGroupsFor(descriptor, name) : [];
}

function topGroups(query: string, max = 8): string[][] {
  return matchCommunityItems(registries, [query], max).map(({ registry, name }) => groupsOf(registry, name));
}

describe("matchCommunityItems on the real seed", () => {
  /** Plan acceptance for the two small-business registries (B4-T2). */
  it("ranks a @weinc block first for a bakery menu", () => {
    const hits = matchCommunityItems(registries, ["bageri meny"], 8);
    expect(hits[0]).toMatchObject({ registry: "@weinc", name: "chalkboard-cafe-menu-where-a-felt-eraser-wipes-the-prices-and-chalk-writes-new-ones" });
    // The other menu blocks still rank; the bakery wording only breaks the tie.
    expect(hits.map(({ name }) => name)).toEqual(expect.arrayContaining(["restaurant-menu-list"]));
  });

  it("ranks a @klarhimmel block first for booking a hairdresser appointment", () => {
    const hits = matchCommunityItems(registries, ["boka tid frisör"], 8);
    expect(hits[0]).toMatchObject({ registry: "@klarhimmel", name: "contact-booking" });
  });

  it("ranks @klarhimmel galleries for a gallery query", () => {
    const names = matchCommunityItems(registries, ["bildgalleri"], 8).map(({ registry, name }) => `${registry}/${name}`);
    expect(names).toEqual(expect.arrayContaining(["@klarhimmel/gallery-grid", "@klarhimmel/gallery-masonry"]));
  });

  it("loads the describe registries from the descriptors", () => {
    expect(registries.map(({ namespace }) => namespace)).toEqual([
      "@shadcnblocks", "@tailark-oss", "@sajtmaskin", "@klarhimmel", "@weinc",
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
    ["recensioner", "testimonials"],
    ["öppettider", "contact"],
    ["hitta hit", "contact"],
    ["logotyper", "logo-cloud"],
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

  it.each([
    ["tidslinje", "timeline3"],
    ["cookie-banner", "cookie-banner2"],
    ["tjänster", "services4"],
    ["kundrecensioner", "reviews5"],
    ["så funkar det", "timeline3"],
    ["varukorg", "shopping-cart1"],
    ["boka samtal", "book-a-call1"],
    ["nyhetsbrev", "newsletter2"],
  ])("%s finds the index item of that section group", (query, expected) => {
    const search = toCommunitySearchRegistries([
      { registry: "@shadcnblocks", name: "timeline3", groups: ["timeline"] },
      { registry: "@shadcnblocks", name: "cookie-banner2", groups: ["cookie-banner"] },
      { registry: "@shadcnblocks", name: "services4", groups: ["features"] },
      { registry: "@shadcnblocks", name: "reviews5", groups: ["testimonials"] },
      { registry: "@shadcnblocks", name: "shopping-cart1", groups: ["cart"] },
      { registry: "@shadcnblocks", name: "book-a-call1", groups: ["book-a-call"] },
      { registry: "@shadcnblocks", name: "newsletter2", groups: ["newsletter"] },
      { registry: "@shadcnblocks", name: "about9", groups: ["about"] },
    ]);

    expect(matchCommunityItems(search, [query], 8)[0]?.name).toBe(expected);
  });

  // The build ranker names a prompt-derived need after the group key and
  // looks the key up again; a key outside its own terms finds nothing.
  it("keeps every shared section key among its own terms", () => {
    for (const [group, terms] of Object.entries(SMALL_BUSINESS_SECTION_TERMS)) {
      expect(terms, group).toContain(group);
    }
  });

  // A prompt keeps four needs; a word in two groups would spend two of them.
  it("shares no word between two section groups", () => {
    const owners = new Map<string, string[]>();
    for (const [group, terms] of Object.entries(SECTION_SEARCH_TERMS)) {
      for (const term of terms) owners.set(term, [...(owners.get(term) ?? []), group]);
    }
    const shared = [...owners].filter(([, groups]) => groups.length > 1);
    // `banner` as an opening is older than the campaign banner group.
    expect(shared).toEqual([["banner", ["banner", "hero"]]]);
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
