// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import * as variants from "../gen/scaffold-variants/registry";
import { selectVariantTemplateReference } from "../gen/scaffold-variants/template-inspiration";
import { resolveVariantTemplateAddendum } from "../gen/scaffold-variants/variant-template-addendum";
import { getAllScaffolds } from "../gen/scaffolds/registry";
import { buildInitCatalog } from "./init-catalog";
import { getStarterFacts } from "./scaffold-facts";

describe("init catalog", () => {
  it("projects manifest files and each variant's configured source order", () => {
    const catalog = buildInitCatalog();
    const scaffolds = getAllScaffolds();
    expect(catalog.scaffolds.map(({ id }) => id)).toEqual(scaffolds.map(({ id }) => id));

    for (const [index, scaffold] of scaffolds.entries()) {
      const row = catalog.scaffolds[index];
      expect(row.files).toEqual(scaffold.files.map(({ path }) => path));
      expect(
        row.variants.map(({ id, templates }) => [id, templates.map((item) => item.id)]),
      ).toEqual(
        variants
          .getVariantsForScaffold(scaffold.id)
          .map(({ id, sourceTemplateIds }) => [id, sourceTemplateIds ?? []]),
      );
    }
  });

  it("keeps the starter palette and direct UI imports separate from its variant design", () => {
    const { scaffolds } = buildInitCatalog();
    const landing = scaffolds.find(({ id }) => id === "landing-page")!;
    expect(landing.palette.tone).toBe("light");
    expect(landing.components).toEqual(["badge", "button", "card", "separator"]);
    expect(landing.manualMode).toBe("inspirational");
    const asymmetric = landing.variants.find(({ id }) => id === "asymmetric-stack")!;
    const owner = variants.getVariantById(landing.id, asymmetric.id)!;
    expect(asymmetric).toMatchObject({
      colorMode: owner.colorMode,
      themeTokens: owner.themeTokens,
      fontPairings: owner.fontPairings,
      layouts: owner.signaturePatterns!.layouts,
      motifs: owner.signaturePatterns!.motifs,
    });
    expect(asymmetric.themeTokens!.primary).not.toBe(landing.palette.primary);
    expect(asymmetric.templates[0]).toMatchObject({
      addendum: "hit",
      reviewStatus: "generated",
      reviewNotes: null,
    });
    expect(scaffolds.find(({ id }) => id === "dashboard")).toMatchObject({
      palette: { tone: "dark" },
      manualMode: "structural",
    });
    expect(scaffolds.find(({ id }) => id === "projekt-bas-app")?.manualMode).toBe("inspirational");
  });

  it("leaves unresolved colors unknown and only lists imports in starter TSX", () => {
    const result = getStarterFacts({
      id: "landing-page",
      files: [
        { path: "app/globals.css", content: "@theme { --color-background: var(--surface); }" },
        { path: "app/page.tsx", content: 'const help = "@/components/ui/dialog";' },
        { path: "README.md", content: 'import { Button } from "@/components/ui/button";' },
      ],
    });
    expect(result.palette).toEqual({
      background: "var(--surface)",
      foreground: null,
      primary: null,
      tone: "unknown",
    });
    expect(result.components).toEqual([]);
  });

  it("distinguishes primary, fallback, curated-off and empty branches", () => {
    const { scaffolds } = buildInitCatalog();
    const app = scaffolds.find(({ id }) => id === "app-shell")!;
    const aegis = app.variants.find(({ id }) => id === "quantum-aegis")!;
    const reviewed = aegis.templates.find(({ id }) => id === "h4nibkqysVJ")!;
    expect(reviewed).toMatchObject({
      title: "AEGIS-Ω",
      category: "ai",
      reviewStatus: "reviewed",
      reviewNotes: expect.stringContaining("quantum-aegis"),
      eligibility: "eligible",
      availability: "preview-fit",
      addendum: "hit",
    });
    expect(reviewed.still).toMatch(/^https:\/\//);
    expect(reviewed.paths.length).toBeGreaterThan(0);
    expect(reviewed.paths).toEqual(
      resolveVariantTemplateAddendum(reviewed.id).structuralReferences?.map(({ path }) => path),
    );

    const immersive = app.variants.find(({ id }) => id === "immersive-dark")!;
    expect(immersive.templates.find(({ id }) => id === "b7GDYVxuoGC")).toMatchObject({
      availability: "preview-fallback",
      eligibility: "eligible",
      addendum: "hit",
    });
    const base = scaffolds.find(({ id }) => id === "base-nextjs")!;
    const neutral = base.variants.find(({ id }) => id === "starter-neutral")!;
    expect(neutral.templates.length).toBeGreaterThan(0);
    for (const candidate of neutral.templates) {
      expect(candidate).toMatchObject({
        availability: "disabled",
        eligibility: "eligible",
        addendum: "disabled",
        reviewStatus: "disabled",
        reviewNotes: expect.any(String),
        paths: [],
      });
    }
    expect(
      selectVariantTemplateReference({ sourceTemplateIds: neutral.templates.map(({ id }) => id) }),
    ).toBeNull();
    const off = scaffolds.find(({ id }) => id === "projekt-bas-app")!;
    expect(off.variants.length).toBeGreaterThan(0);
    expect(off.variants.flatMap(({ templates }) => templates)).toEqual([]);
  });

  it("retains unknown and disallowed configured ids without making them available", () => {
    const scaffoldId = "landing-page";
    const realGetVariants = variants.getVariantsForScaffold;
    const [variant] = realGetVariants(scaffoldId);
    const readVariants = vi.spyOn(variants, "getVariantsForScaffold");
    readVariants.mockImplementation((id) =>
      id === scaffoldId
        ? [{ ...variant, sourceTemplateIds: ["not-a-blob-id", "0NFF1rjZrz5"] }]
        : realGetVariants(id),
    );

    try {
      const row = buildInitCatalog().scaffolds.find(({ id }) => id === scaffoldId)!;
      const [unknown, disallowed] = row.variants[0].templates;
      expect(unknown).toEqual({
        id: "not-a-blob-id",
        title: null,
        category: null,
        still: null,
        eligibility: "unknown-template",
        availability: "ineligible",
        addendum: "missing",
        reviewStatus: null,
        reviewNotes: null,
        paths: [],
      });
      expect(disallowed).toMatchObject({
        id: "0NFF1rjZrz5",
        eligibility: "never-selectable",
        availability: "ineligible",
      });
      expect(disallowed.title).toBeTruthy();
    } finally {
      readVariants.mockRestore();
    }
  });
});
