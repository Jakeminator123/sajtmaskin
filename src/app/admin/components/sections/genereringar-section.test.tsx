import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SERVED_TIER_UNKNOWN, ServedTierCost } from "./genereringar-section";

// Driftkartan 2026-12-10: the page showed only the standard price, so a Fast
// build looked half as expensive as it was.
describe("ServedTierCost", () => {
  it("shows our cost at the served tier when a call recorded it", () => {
    const html = renderToStaticMarkup(
      <ServedTierCost row={{ servedTier: { costMicroUsd: 2_990_000, costOre: 3_140, uncertainCalls: 0 } }} />,
    );
    expect(html).toContain("Serverad nivå:");
    expect(html).toMatch(/31,40\s*kr/);
    expect(html).not.toContain(SERVED_TIER_UNKNOWN);
    expect(html).not.toContain("okänd nivå");
  });

  it("names the calls counted at standard because their tier is unknown", () => {
    const html = renderToStaticMarkup(
      <ServedTierCost row={{ servedTier: { costMicroUsd: 2_990_000, costOre: 3_140, uncertainCalls: 2 } }} />,
    );
    expect(html).toContain("2 anrop med okänd nivå räknade på standard");
  });

  it("says «nivå okänd» when no call recorded the tier", () => {
    const html = renderToStaticMarkup(<ServedTierCost row={{ servedTier: null }} />);
    expect(html).toContain(`Serverad nivå: ${SERVED_TIER_UNKNOWN}`);
  });
});
