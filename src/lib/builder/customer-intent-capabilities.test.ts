import { describe, expect, it } from "vitest";
import { getAllDossiers } from "@/lib/gen/dossiers/registry";
import { buildCustomerIntentGuidance } from "./customer-intent";
import { formatCustomerCapabilityCatalog, getCustomerCapabilityCatalog } from "./customer-intent-capabilities";
import { CAPABILITY_VOCABULARY } from "./follow-up-capability-vocabulary";

describe("customer capability catalog", () => {
  const guidance = buildCustomerIntentGuidance();
  const listed = (id: string) => guidance.includes(`\n- ${id}: `);

  it("shows the LLM every dossier capability in the pool", () => {
    const missing = [...new Set(getAllDossiers().map(({ capability }) => capability))].filter((id) => !listed(id));
    expect(missing).toEqual([]);
    for (const id of ["record-csv-export", "password-requirements", "product-comparison", "local-text-draft",
      "content-comparison", "reading-progress", "playable-piano", "interactive-game", "video-embed", "theme-toggle"]) {
      expect(listed(id), id).toBe(true);
    }
  });

  it("covers every vocabulary capability and keeps the semantic ids without a dossier", () => {
    expect(CAPABILITY_VOCABULARY.map(({ capability }) => capability).filter((id) => !listed(id))).toEqual([]);
    for (const id of ["ecommerce", "testimonials-section", "fabricated-testimonials", "scroll-parallax", "pointer-parallax", "motion"]) {
      expect(listed(id), id).toBe(true);
    }
  });

  it("renders one short line per id and keeps the verbatim grounding rule", () => {
    const catalog = getCustomerCapabilityCatalog();
    expect(new Set(catalog.map(({ id }) => id)).size).toBe(catalog.length);
    for (const line of formatCustomerCapabilityCatalog().split("\n").slice(1)) {
      expect(line.length).toBeLessThan(90);
    }
    expect(guidance).toContain("smallest complete verbatim quote from the ORIGINAL CUSTOMER ORDER");
    expect(guidance).toContain("fabricated-testimonials");
  });
});
