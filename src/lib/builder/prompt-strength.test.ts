import { describe, expect, it } from "vitest";
import { isShortBriefInput, SHORT_BRIEF_MAX_WORDS } from "./prompt-strength";

describe("short initial orders eligible for a content scope decision", () => {
  it.each([
    "Rörmokare Lasse",
    "Rörmokare Lasse, bara namn och telefonnummer",
    "Bygg en ensidesportfolio med exakt två sektioner: presentation och kontakt.",
    "Just a phone number and a name",
  ])("lets the same brief model read the scope of %j", (prompt) => {
    expect(isShortBriefInput(prompt)).toBe(true);
  });

  it("uses only the size of the input for eligibility", () => {
    const atLimit = Array.from({ length: SHORT_BRIEF_MAX_WORDS }, (_, i) => `detalj${i}`).join(" ");
    expect(isShortBriefInput(atLimit)).toBe(true);
    expect(isShortBriefInput(atLimit + " ytterligare")).toBe(false);
    expect(isShortBriefInput("  \n ")).toBe(false);
  });
});
