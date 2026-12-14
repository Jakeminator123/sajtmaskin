/**
 * Parity with code the sketch must not import at runtime (client-safe files
 * may not pull in `src/lib/kostnadsfri` or the dossier registry). Read-only
 * imports, tests only.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getCustomerCapabilityCatalog } from "@/lib/builder/customer-intent-capabilities";
import { getDossierById } from "@/lib/gen/dossiers/registry";
import { alinaPlanPartHint, type AlinaPlanPartId } from "@/lib/kostnadsfri/alina-plan";
import { PART_ZONE } from "@/lib/kostnadsfri/draft-floor";
import { SKETCH_EFFECTS } from "./model";
import { SKETCH_SLOTS } from "./sequence";

// Compile-time half: every slot the sketch accepts is an `AlinaPlanPartId`.
const typedSlots: readonly AlinaPlanPartId[] = SKETCH_SLOTS;

describe("sketch slots and Alina's plan", () => {
  it("accepts exactly the plan's part ids", () => {
    // alina-plan.ts exports no runtime list of ids; PART_ZONE (draft-floor.ts) is the runtime
    // record keyed by every AlinaPlanPartId, and alinaPlanPartHint covers its whole catalogue.
    expect([...typedSlots].sort()).toEqual(Object.keys(PART_ZONE).sort());
    for (const slot of typedSlots) expect(alinaPlanPartHint(slot).length).toBeGreaterThan(20);
  });
});

describe("sketch effects and the capability catalogue", () => {
  const catalogue = new Set(getCustomerCapabilityCatalog().map((entry) => entry.id));
  const effects = Object.values(SKETCH_EFFECTS);

  it.each(effects.filter((effect) => effect.capabilityId).map((effect) => [effect.id, effect.capabilityId!]))(
    "%s maps to the catalogue id %s",
    (_effect, capabilityId) => {
      expect(catalogue.has(capabilityId)).toBe(true);
    },
  );

  it.each(effects.filter((effect) => effect.dossierId).map((effect) => [effect.id, effect.dossierId!]))(
    "%s names the soft dossier %s",
    (_effect, dossierId) => {
      expect(getDossierById(dossierId)?.class).toBe("soft");
      expect(existsSync(join(process.cwd(), "data", "dossiers", "soft", dossierId, "manifest.json"))).toBe(true);
    },
  );

  it("covers the four catalogue ids the effects lean on", () => {
    const used = new Set(effects.map((effect) => effect.capabilityId).filter(Boolean));
    expect([...used].sort()).toEqual(["motion", "pointer-parallax", "scroll-parallax", "scroll-story"]);
  });
});
