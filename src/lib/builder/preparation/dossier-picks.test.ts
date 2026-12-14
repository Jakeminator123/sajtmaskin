import { describe, expect, it } from "vitest";
import { DEFAULT_INIT_BUILD_CHOICES, MAX_INIT_DOSSIER_IDS, type InitBuildChoices } from "@/lib/builder/init-build-choices";
import { toggleDossierExclusion, toggleDossierPick, toggleDossierPrimary } from "./dossier-picks";

const base: InitBuildChoices = { ...DEFAULT_INIT_BUILD_CHOICES, style: "warm" };

describe("dossier picks before the first build (L5b PR M)", () => {
  it("picks and unpicks a block and keeps the other choices", () => {
    const picked = toggleDossierPick(base, "contact-form");
    expect(picked).toMatchObject({ style: "warm", dossierIds: ["contact-form"] });
    const unpicked = toggleDossierPick(picked, "contact-form");
    expect(unpicked).not.toHaveProperty("dossierIds");
    expect(unpicked.style).toBe("warm");
  });

  it("keeps one block per capability: a pick replaces its alternatives without excluding them", () => {
    const stripe = toggleDossierPick(base, "stripe-checkout");
    const klarna = toggleDossierPick(stripe, "klarna-checkout", ["stripe-checkout"]);
    expect(klarna.dossierIds).toEqual(["klarna-checkout"]);
    expect(klarna).not.toHaveProperty("excludedDossierIds");
  });

  it("lets a pick undo an exclusion, and an exclusion undo a pick and its main button", () => {
    const excluded = toggleDossierExclusion(base, "newsletter");
    expect(excluded.excludedDossierIds).toEqual(["newsletter"]);
    const pickedAgain = toggleDossierPick(excluded, "newsletter");
    expect(pickedAgain).toMatchObject({ dossierIds: ["newsletter"] });
    expect(pickedAgain).not.toHaveProperty("excludedDossierIds");

    const primary = toggleDossierPrimary(pickedAgain, "newsletter");
    expect(primary.primaryDossierId).toBe("newsletter");
    const out = toggleDossierExclusion(primary, "newsletter");
    expect(out).toMatchObject({ excludedDossierIds: ["newsletter"] });
    expect(out).not.toHaveProperty("dossierIds");
    expect(out).not.toHaveProperty("primaryDossierId");

    expect(toggleDossierExclusion(out, "newsletter")).not.toHaveProperty("excludedDossierIds");
  });

  it("points the main button only at a picked block, and a second press clears it", () => {
    expect(toggleDossierPrimary(base, "booking")).toBe(base);
    const picked = toggleDossierPick(base, "booking");
    const primary = toggleDossierPrimary(picked, "booking");
    expect(primary.primaryDossierId).toBe("booking");
    expect(toggleDossierPrimary(primary, "booking")).not.toHaveProperty("primaryDossierId");
  });

  it("adds nothing past the store's limit", () => {
    let choices = base;
    for (let index = 0; index < MAX_INIT_DOSSIER_IDS; index += 1) choices = toggleDossierPick(choices, `block-${index}`);
    expect(choices.dossierIds).toHaveLength(MAX_INIT_DOSSIER_IDS);
    expect(toggleDossierPick(choices, "one-more")).toBe(choices);
  });
});
