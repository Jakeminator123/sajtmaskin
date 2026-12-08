import { describe, expect, it } from "vitest";
import { getCustomerCapabilityCatalog } from "@/lib/builder/customer-intent-capabilities";
import { buildAgentCapabilityCatalogPrompt } from "./capability-catalog-prompt";

describe("buildAgentCapabilityCatalogPrompt", () => {
  it("visar planerarens katalog utom rena uteslutningar", () => {
    const prompt = buildAgentCapabilityCatalogPrompt();
    for (const { id } of getCustomerCapabilityCatalog()) {
      if (id === "fabricated-testimonials") expect(prompt).not.toContain(`- ${id}:`);
      else expect(prompt).toContain(`- ${id}:`);
    }
    expect(prompt).toContain('"references":{"capabilities":["id"]}');
    expect(prompt).toContain("kundens uttryckliga bortval vinner");
    expect(prompt).toContain("3D och bokning kräver kundens egna ord; föreslå dem annars");
    expect(prompt.length).toBeLessThan(4_000);
  });
});
