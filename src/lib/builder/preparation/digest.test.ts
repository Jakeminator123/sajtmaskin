// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { canonicalJson, preparationDigest } from "./digest";
import { preparationBasisSchema } from "./schema";
import type { PreparationBasisV1 } from "./types";

const basis: PreparationBasisV1 = {
  version: 1, entry: "builder", prompt: "En sajt för en frisör.",
  choices: { ...DEFAULT_INIT_BUILD_CHOICES, dossierIds: ["booking", "faq"] },
  theme: { designThemePreset: "ocean", themeColors: null },
  requirements: { goals: ["Fler bokningar"], tone: "Varm", include: [], exclude: [] },
  suggestions: [], factSuggestions: { registerAddress: null }, sketch: null,
};

/** The same object with its keys written in reverse order at every level. */
function reversedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reversedKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).reverse().map(([key, entry]) => [key, reversedKeys(entry)]));
  }
  return value;
}

// §5 prov 15, PR A's half (the sketch part is PR B's).
describe("the basis digest", () => {
  it("does not depend on key order", () => {
    const reordered = reversedKeys(basis);
    expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(basis));
    expect(canonicalJson(reordered)).toBe(canonicalJson(basis));
    expect(preparationDigest(reordered)).toBe(preparationDigest(basis));
  });

  it("changes with any content, array order included", () => {
    const digest = preparationDigest(basis);
    expect(preparationDigest({ ...basis, prompt: "En sajt för en barberare." })).not.toBe(digest);
    expect(preparationDigest({ ...basis, choices: { ...basis.choices, dossierIds: ["faq", "booking"] } })).not.toBe(digest);
    expect(preparationDigest({ ...basis, requirements: { ...basis.requirements, tone: null } })).not.toBe(digest);
  });

  it("is the same before and after the schema reads the basis back", () => {
    const stored = JSON.parse(JSON.stringify(basis));
    expect(preparationDigest(preparationBasisSchema.parse(stored))).toBe(preparationDigest(basis));
  });

  it("leaves out undefined keys like JSON does", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }));
  });
});

describe("the basis schema", () => {
  it.each([
    ["a server-owned brief", { ...basis, brief: {} }],
    ["server-owned sources", { ...basis, sources: [] }],
    ["an account", { ...basis, userId: "user-2" }],
    ["a sketch before PR B", { ...basis, sketch: { routes: [] } }],
    ["more than three pages", { ...basis, choices: { ...basis.choices, pageCount: 4 } }],
    ["a confirmed register address", { ...basis, factSuggestions: { registerAddress: {
      street: "Storgatan 1", postalCode: "21122", city: "Malmö", source: "register", status: "confirmed" } } }],
  ])("refuses %s", (_label, candidate) => {
    expect(preparationBasisSchema.safeParse(candidate).success).toBe(false);
  });
});
