/**
 * PR-4: the interpretation's quote rule (S3 from the review of #2040) and the
 * per-claim reader used on matching.capabilityDetection = `interpretation`.
 */
import { describe, expect, it } from "vitest";
import { validateInterpretation } from "@/lib/gen/orchestrate/interpretation";
import { isGroundedCustomerQuote, readCustomerIntentForPrompt, readCustomerIntentPerClaim } from "./customer-intent";

const order = "Vi säljer kartonger. Lägg till en karta på kontaktsidan och boka tid online, tack!";

describe("isGroundedCustomerQuote", () => {
  it.each([
    ["en karta", true],
    ["Lägg till en karta på kontaktsidan", true],
    ["boka tid online, tack!", true],
    ["karta", true],
    ["b", false],
    ["ka", false],
    ["kart", false],
    ["artonger", false],
    ["karta på kontakt", false],
    ["lägg till en karta", false],
    ["en karta med vägbeskrivning", false],
    ["  en karta  ", true],
  ])("%j → %s", (quote, grounded) => {
    expect(isGroundedCustomerQuote(quote, order)).toBe(grounded);
  });

  it("compares NFC forms and accepts a later whole-word occurrence", () => {
    const decomposed = "Lägg till en karta".normalize("NFD");
    expect(isGroundedCustomerQuote(decomposed, order)).toBe(true);
    expect(isGroundedCustomerQuote("karta", "kartan, sedan en karta")).toBe(true);
  });

  it("counts letters and digits, so punctuation cannot pad a fragment", () => {
    expect(isGroundedCustomerQuote("3D", "Vi vill ha 3D")).toBe(false);
    expect(isGroundedCustomerQuote("ha 3D", "Vi vill ha 3D")).toBe(true);
    expect(isGroundedCustomerQuote("!!", "Hej!!")).toBe(false);
  });
});

describe("readCustomerIntentPerClaim", () => {
  const intent = {
    subject: { description: "Packaging shop", evidence: "Vi säljer kartonger" },
    requested: [
      { capability: "map-display", description: "Map", evidence: "Lägg till en karta" },
      { capability: "booking", description: "Booking", evidence: "boka en tid" },
    ],
    excluded: [{ capability: "contact-form", description: "No form", evidence: "inget formulär" }],
    preserve: [],
    references: [],
  };

  it("drops each ungrounded claim instead of the whole object", () => {
    expect(readCustomerIntentForPrompt(intent, order)).toBeNull();
    const result = readCustomerIntentPerClaim(intent, order);
    expect(result?.subject).toEqual(intent.subject);
    expect(result?.requested.map(({ capability }) => capability)).toEqual(["map-display"]);
    expect(result?.excluded).toEqual([]);
  });

  it("returns null only for an unparsable value or an empty order", () => {
    expect(readCustomerIntentPerClaim({ nonsense: true }, order)).toBeNull();
    expect(readCustomerIntentPerClaim(intent, "  ")).toBeNull();
  });
});

describe("validateInterpretation: provider vetoes (F8)", () => {
  const prompt = "Byt från Clerk till Supabase för inloggningen.";
  const base = {
    subject: null, preserve: [], references: [], suggestions: [], turn: null, dataMode: null,
  };

  it("a named provider in excluded vetoes that sibling, not the capability", () => {
    const result = validateInterpretation({
      candidate: {
        ...base,
        requested: [{ capability: "auth", description: "a", evidence: "Supabase för inloggningen", operation: "modify", provider: "supabase-auth", reason: "" }],
        excluded: [{ capability: "clerk-auth", description: "b", evidence: "Byt från Clerk" }],
      },
      originalCustomerPrompt: prompt, presentCapabilities: ["auth"], source: "intent",
    });
    expect(result).toMatchObject({ modify: ["auth"], remove: [], providers: { auth: "supabase-auth" }, vetoedProviders: ["clerk-auth"] });
  });

  it("a claim naming the sibling as its capability carries the provider", () => {
    const result = validateInterpretation({
      candidate: {
        ...base,
        requested: [{ capability: "supabase-auth", description: "a", evidence: "Supabase för inloggningen" }],
        excluded: [],
      },
      originalCustomerPrompt: prompt, source: "intent",
    });
    expect(result).toMatchObject({ add: ["auth"], providers: { auth: "supabase-auth" } });
  });

  it("a vetoed provider is never pinned", () => {
    const result = validateInterpretation({
      candidate: {
        ...base,
        requested: [{ capability: "auth", description: "a", evidence: "för inloggningen", operation: "add", provider: "clerk-auth", reason: "" }],
        excluded: [{ capability: "clerk-auth", description: "b", evidence: "Byt från Clerk" }],
      },
      originalCustomerPrompt: prompt, source: "intent",
    });
    expect(result).toMatchObject({ add: ["auth"], providers: {}, vetoedProviders: ["clerk-auth"] });
  });
});

describe("validateInterpretation: dataMode and proposed suggestions (PR-5)", () => {
  const base = {
    subject: null, excluded: [], preserve: [], references: [], suggestions: [], turn: null,
  };

  it("lets persisted stand only with a selected database", () => {
    const prompt = "Spara alla bokningar i en databas.";
    const without = validateInterpretation({
      candidate: { ...base, requested: [], dataMode: "persisted" }, originalCustomerPrompt: prompt, source: "brief",
    });
    expect(without).toMatchObject({ dataMode: null, dropped: ["data-mode:ungrounded"] });
    const withDatabase = validateInterpretation({
      candidate: {
        ...base, dataMode: "persisted",
        requested: [{ capability: "database", description: "a", evidence: "Spara alla bokningar i en databas" }],
      },
      originalCustomerPrompt: prompt, source: "brief",
    });
    expect(withDatabase).toMatchObject({ add: ["database"], dataMode: "persisted", dropped: [] });
    const mocked = validateInterpretation({
      candidate: { ...base, requested: [], dataMode: "mocked" }, originalCustomerPrompt: prompt, source: "brief",
    });
    expect(mocked.dataMode).toBe("mocked");
  });

  it("turns proposed capabilities into suggestions only, also on the safe default", () => {
    const proposed = ["contact-form", "booking", "map-display"];
    const fallback = validateInterpretation({
      candidate: null, originalCustomerPrompt: "Bygg en förbättrad sajt för exempel.se", source: "fallback",
      suggestedCapabilities: proposed,
    });
    expect(fallback).toMatchObject({ source: "fallback", add: [], suggestions: ["booking", "map-display"] });
    const interpreted = validateInterpretation({
      candidate: { ...base, requested: [], dataMode: null }, originalCustomerPrompt: "Bygg en förbättrad sajt för exempel.se",
      source: "brief", suggestedCapabilities: proposed,
    });
    expect(interpreted).toMatchObject({ add: [], suggestions: ["booking", "map-display"] });
  });
});
