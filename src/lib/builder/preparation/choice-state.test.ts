import { describe, expect, it } from "vitest";

import { resolveChoiceStates } from "./choice-state";

const catalog = [
  { id: "contact-form", capability: "forms", requiresF3: false, deferredInDesign: false },
  { id: "booking-calendar", capability: "booking", requiresF3: false, deferredInDesign: false },
  { id: "cal-booking", capability: "booking", requiresF3: true, deferredInDesign: true },
  { id: "newsletter", capability: "newsletter", requiresF3: false, deferredInDesign: false },
  { id: "gallery-lightbox", capability: "gallery", requiresF3: false, deferredInDesign: false },
  { id: "stripe-checkout", capability: "payments", requiresF3: true, deferredInDesign: true },
];

function byId(states: ReturnType<typeof resolveChoiceStates>) {
  return Object.fromEntries(states.map((state) => [state.id, state]));
}

describe("resolveChoiceStates before the build", () => {
  const states = byId(resolveChoiceStates({
    phase: "before-build",
    catalog,
    choices: {
      dossierIds: ["booking-calendar", "contact-form", "cal-booking"],
      // A stale order also excludes a block that is now selected: the selection wins.
      excludedDossierIds: ["newsletter", "contact-form"],
      primaryDossierId: "booking-calendar",
    },
    suggestedDossierIds: ["gallery-lightbox", "contact-form"],
  }));

  it("gives available, suggested, selected, excluded and deferred", () => {
    expect(states["stripe-checkout"]).toMatchObject({ available: true, selected: false, deferred: true, requiresAccount: true, display: "deferred" });
    expect(states["gallery-lightbox"]).toMatchObject({ suggested: true, selected: false, display: "suggested" });
    expect(states["booking-calendar"]).toMatchObject({ selected: true, primary: true, display: "selected" });
    expect(states["contact-form"]).toMatchObject({ selected: true, excluded: false, suggested: true, display: "selected" });
    expect(states.newsletter).toMatchObject({ selected: false, excluded: true, display: "excluded" });
    expect(states["cal-booking"]).toMatchObject({ selected: true, deferred: true, display: "planned" });
  });

  it("knows nothing about the version before the build", () => {
    for (const state of Object.values(states)) {
      expect(state).toMatchObject({ codeAdded: false, mounted: false, configured: false });
    }
  });

  it("lists the alternatives for the same capability", () => {
    expect(states["booking-calendar"].alternatives).toEqual(["cal-booking"]);
    expect(states.newsletter.alternatives).toEqual([]);
  });

  it("keeps a primary only when it is selected, and defaults to plain availability", () => {
    const plain = byId(resolveChoiceStates({
      phase: "before-build",
      catalog,
      choices: { primaryDossierId: "newsletter" },
      deferredDossierIds: ["gallery-lightbox"],
    }));
    expect(plain.newsletter).toMatchObject({ primary: false, display: "available" });
    expect(plain["gallery-lightbox"]).toMatchObject({ deferred: true, requiresAccount: false, display: "deferred" });
  });
});

describe("resolveChoiceStates after the build", () => {
  const wired = (id: string, capability: string, status: "planned" | "self-contained" | "built-demo" | "built-live", envVars: { hasRealValue: boolean }[] = [], configured = envVars.length === 0) => ({
    id, capability, requiresF3: false, status, configured,
    envVars: envVars.map((env, index) => ({ key: `KEY_${index}`, required: true, enforcement: "build" as const, purpose: "", placeholderCovered: false, ...env })),
  });

  it("reads code added and configured from the overview, and mounted only from a receipt", () => {
    const states = byId(resolveChoiceStates({
      phase: "after-build",
      catalog,
      overview: [
        wired("contact-form", "forms", "self-contained"),
        wired("booking-calendar", "booking", "built-demo", [{ hasRealValue: false }], false),
        wired("stripe-checkout", "payments", "built-live", [{ hasRealValue: true }], true),
        wired("newsletter", "newsletter", "planned", [{ hasRealValue: false }], false),
        wired("retired-block", "legacy", "built-demo"),
      ],
      mountedDossierIds: ["booking-calendar"],
      suggestedDossierIds: ["gallery-lightbox"],
    }));
    // A keyless block is never «configured externally», even though the overview calls it configured.
    expect(states["contact-form"]).toMatchObject({ selected: true, codeAdded: true, configured: false, display: "code-added" });
    expect(states["booking-calendar"]).toMatchObject({ codeAdded: true, mounted: true, configured: false, display: "mounted" });
    expect(states["stripe-checkout"]).toMatchObject({ codeAdded: true, configured: true, display: "configured" });
    expect(states.newsletter).toMatchObject({ selected: true, codeAdded: false, display: "planned" });
    expect(states["gallery-lightbox"]).toMatchObject({ selected: false, suggested: true, display: "suggested" });
    // A wired block the catalog no longer lists stays visible.
    expect(states["retired-block"]).toMatchObject({ available: false, selected: true, codeAdded: true });
  });
});
