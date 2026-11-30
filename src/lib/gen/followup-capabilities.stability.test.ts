import { describe, expect, it } from "vitest";

import { getInstructionOnlyCapabilities } from "./dossiers";
import {
  enforceFollowUpCapabilityFloor,
  filterDossierCapabilitiesForPrompt,
} from "./orchestrate";

/**
 * Grandmaster Område 5 — 5-5: capabilities can-only-grow.
 *
 * Källa: docs/plans/avklarat/grandmaster/aktiviteter/5-5-capabilities-can-only-grow.md
 *
 * Invariant som låses: en follow-up får ALDRIG tyst tappa en capability som
 * basversionen redan etablerat. `FollowUpContract.capabilities` (snapshotens
 * `requestedCapabilities`) är ett GOLV (floor) som union:as tillbaka EFTER
 * `filterDossierCapabilitiesForPrompt` — så en etablerad bas-capability (t.ex.
 * en init-`contact-form`) aldrig kan filtreras bort bara för att detta
 * follow-up-meddelande inte nämner den. Golv, inte tak: nya capabilities flödar
 * fortfarande igenom; init är en no-op.
 *
 * Till skillnad från scaffold/variant/route är golvet INTE undantaget på
 * clear-redesign — en omdesign får inte tyst tappa en betald integration.
 *
 * Tre uttalade undantag, alla testade nedan:
 *  - F2-mute: integrationer parkeras i designläget och återkommer i F3.
 *  - Uttrycklig borttagning (Bugg B): användaren bad om det.
 *  - Bara instruktioner: en förmåga vars alla byggblock saknar filer,
 *    env-nycklar och beroenden har inget eget som kan tappas. Golvet
 *    återställer den inte; annars följer instruktionerna med i varje senare
 *    uppföljning (prodchatt 92c84c88, 2026-11-28..30).
 */

describe("5-5 capabilities can-only-grow — enforceFollowUpCapabilityFloor (unit)", () => {
  it("restores a base capability this follow-up message never mentions", () => {
    const decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      resolvedCapabilities: ["hero"],
      contractCapabilities: ["contact-form", "stripe-checkout"],
    });
    expect(decision.floorApplied).toBe(true);
    expect(decision.capabilities).toEqual(["hero", "contact-form", "stripe-checkout"]);
    expect(decision.restoredCapabilities).toEqual(["contact-form", "stripe-checkout"]);
  });

  it("grows the union when the follow-up adds a new capability (floor ∪ new)", () => {
    const decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      // `newsletter` is newly requested this turn; the floor is already covered.
      resolvedCapabilities: ["contact-form", "newsletter"],
      contractCapabilities: ["contact-form"],
    });
    expect(decision.capabilities).toEqual(["contact-form", "newsletter"]);
    expect(decision.floorApplied).toBe(false);
    expect(decision.restoredCapabilities).toEqual([]);
  });

  it("keeps a contract capability absent from a fresh brief/caller (drop-väg: empty resolved)", () => {
    const decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      resolvedCapabilities: [],
      contractCapabilities: ["contact-form"],
    });
    expect(decision.capabilities).toEqual(["contact-form"]);
    expect(decision.floorApplied).toBe(true);
  });

  it("applies the floor on clear-redesign too (a redesign must not drop a paid integration)", () => {
    // clear-redesign is still resolvedMode:"followUp"; the floor is NOT exempt
    // here (unlike scaffold/variant/route). can-only-grow holds across redesign.
    const decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      resolvedCapabilities: ["hero"],
      contractCapabilities: ["stripe-checkout"],
    });
    expect(decision.capabilities).toContain("stripe-checkout");
    expect(decision.floorApplied).toBe(true);
  });

  it("is a no-op on init (no contract floor)", () => {
    const decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "init",
      resolvedCapabilities: ["hero", "carousel"],
      contractCapabilities: [],
    });
    expect(decision.capabilities).toEqual(["hero", "carousel"]);
    expect(decision.floorApplied).toBe(false);
  });

  it("is a no-op for a follow-up with an empty contract floor (neutral-path parity)", () => {
    const decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      resolvedCapabilities: ["hero"],
      contractCapabilities: [],
    });
    expect(decision.capabilities).toEqual(["hero"]);
    expect(decision.floorApplied).toBe(false);
  });

  it("normalizes (trim + lowercase + dedup) and is duplicate-safe", () => {
    const decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      resolvedCapabilities: ["Contact-Form"],
      contractCapabilities: [" CONTACT-FORM ", "stripe-checkout", "stripe-checkout"],
    });
    expect(decision.capabilities).toEqual(["contact-form", "stripe-checkout"]);
    expect(decision.restoredCapabilities).toEqual(["stripe-checkout"]);
    expect(decision.floorApplied).toBe(true);
  });

  it("shrinks the floor when the follow-up explicitly removes an integration (Bugg B)", () => {
    const decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      resolvedCapabilities: ["hero"],
      contractCapabilities: ["payments", "hero"],
      removedCapabilities: ["payments"],
    });
    expect(decision.capabilities).toEqual(["hero"]);
    expect(decision.restoredCapabilities).toEqual([]);
    expect(decision.floorApplied).toBe(false);
  });
});

describe("5-5 undantag — förmågor som bara är instruktioner hålls inte vid liv av golvet", () => {
  it("pekar ut dem ur byggblockens egna kontrakt, inte ur en lista", () => {
    const instructionOnly = getInstructionOnlyCapabilities();
    expect(instructionOnly.has("interactive-game")).toBe(true);
    expect(instructionOnly.has("video-embed")).toBe(true);
    // En fil, en env-nyckel eller ett beroende räcker för att golvet ska
    // fortsätta skydda förmågan.
    expect(instructionOnly.has("gallery-lightbox")).toBe(false); // en fil
    expect(instructionOnly.has("physics-3d")).toBe(false); // bara ett beroende
    expect(instructionOnly.has("payments")).toBe(false);
    expect(instructionOnly.has("contact-form")).toBe(false);
  });

  it("återställer inte spelförmågan på en uppföljning som inte handlar om spel", () => {
    // Prodchatt 92c84c88: en slogan med ordet "game" satte förmågan, och fem
    // senare uppföljningar om knappar och språkväljare fick spelinstruktioner.
    const decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      resolvedCapabilities: [],
      contractCapabilities: ["interactive-game"],
      previewPolicy: "fidelity2",
    });
    expect(decision.capabilities).toEqual([]);
    expect(decision.restoredCapabilities).toEqual([]);
    expect(decision.floorApplied).toBe(false);
  });

  it("släpper den i båda lägena — den parkeras inte som en F2-mutad integration", () => {
    for (const previewPolicy of ["fidelity2", "fidelity3", undefined] as const) {
      const decision = enforceFollowUpCapabilityFloor({
        resolvedMode: "followUp",
        resolvedCapabilities: ["hero"],
        contractCapabilities: ["Interactive-Game", "video-embed"],
        previewPolicy,
      });
      expect(decision.capabilities).toEqual(["hero"]);
    }
  });

  it("låter den som faktiskt ber om ett spel få det", () => {
    const decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      resolvedCapabilities: ["interactive-game"],
      contractCapabilities: ["interactive-game"],
    });
    expect(decision.capabilities).toEqual(["interactive-game"]);
  });

  it("fortsätter återställa etablerade förmågor bredvid", () => {
    const decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      resolvedCapabilities: [],
      contractCapabilities: ["interactive-game", "gallery-lightbox", "payments"],
    });
    expect(decision.capabilities).toEqual(["gallery-lightbox", "payments"]);
    expect(decision.restoredCapabilities).toEqual(["gallery-lightbox", "payments"]);
    expect(decision.floorApplied).toBe(true);
  });
});

describe("5-5 capabilities can-only-grow — filter + floor (proves the bug fix deterministically)", () => {
  it("parks a base contact-form in F2 (integration-mute) and restores it in F3", () => {
    // contact-form (resend) is an F3 integration via the server-file rule in
    // `dossierRequiresF3`: the F2 filter drops it regardless of prompt wording,
    // and the floor must NOT re-inject it into an F2 follow-up (it stays
    // parked in the contract). Lifting the project to F3 restores it — so
    // can-only-grow still holds across the lifecycle.
    const filtered = filterDossierCapabilitiesForPrompt({
      capabilities: ["contact-form"],
      prompt: "Byt knappfärgen till blå.",
      previewPolicy: "fidelity2",
    });
    expect(filtered).not.toContain("contact-form"); // proves the filter drops it

    const f2Decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      resolvedCapabilities: filtered,
      contractCapabilities: ["contact-form"],
      previewPolicy: "fidelity2",
    });
    expect(f2Decision.capabilities).not.toContain("contact-form"); // parked in F2
    expect(f2Decision.floorApplied).toBe(false);

    const f3Decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      resolvedCapabilities: [],
      contractCapabilities: ["contact-form"],
      previewPolicy: "fidelity3",
    });
    expect(f3Decision.capabilities).toContain("contact-form"); // restored in F3
    expect(f3Decision.floorApplied).toBe(true);
  });

  it("restores an F3-only base integration the F2 filter strips on a neutral follow-up", () => {
    const filtered = filterDossierCapabilitiesForPrompt({
      capabilities: ["payments"],
      prompt: "Gör hero-rubriken större.",
      previewPolicy: "fidelity2",
    });
    expect(filtered).not.toContain("payments");

    const decision = enforceFollowUpCapabilityFloor({
      resolvedMode: "followUp",
      resolvedCapabilities: filtered,
      contractCapabilities: ["payments"],
    });
    expect(decision.capabilities).toContain("payments");
    expect(decision.floorApplied).toBe(true);
  });
});
