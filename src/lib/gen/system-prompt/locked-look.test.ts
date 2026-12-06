import { describe, expect, it } from "vitest";

import { DESIGN_LOOKS, DESIGN_LOOK_IDS, SHADCN_STYLES } from "@/lib/builder/design-looks";
import { formatBriefBuildChoicesForPrompt } from "@/lib/builder/brief-build-choices-format";
import { applyBriefTypography } from "@/lib/builder/brief-build-choices";
import { getVariantById } from "@/lib/gen/scaffold-variants";
import { buildDynamicContext } from "./build-dynamic-context";
import { splitContextIntoBudgetBlocks } from "./budget";
import { customerDirectedTypography, projectInitVariant } from "./init-variant";
import { renderLockedColorPaletteBlock, renderLockedLookBlock } from "./sections/brief-visual-media";
import { renderScaffoldVariantBlock } from "./sections/scaffold-stack";

const sera = DESIGN_LOOKS["look-sera"];

function warmLocal() {
  const variant = getVariantById("landing-page", "warm-local");
  if (!variant) throw new Error("warm-local not registered");
  return variant;
}

describe("renderLockedLookBlock", () => {
  it("renders nothing without a look", () => {
    expect(renderLockedLookBlock(null, null)).toEqual([]);
    expect(renderLockedLookBlock(undefined, sera.fonts)).toEqual([]);
  });

  /** The plan's acceptance case: Sera + stone + Playfair/Inter → radius and font tokens. */
  it("emits radius, font imports and the style's directives for Sera", () => {
    expect(renderLockedLookBlock(sera, sera.fonts)).toEqual([
      "## Locked Look",
      "",
      'The user picked the look "Redaktionell & elegant" explicitly: shadcn style **Sera** on the **stone** base color. It **supersedes the Scaffold Variant\'s radius and font pairings**. The variant still owns layout, section order and signature motifs; where a motif names a radius or typeface, this block wins.',
      "",
      "- **Radius:** emit `--radius: 0rem` in `app/globals.css` and derive every corner from it (`rounded-lg`, `rounded-md`, `rounded-sm`), not from hardcoded pixel radii.",
      '- **Typography:** headings Playfair Display, body Inter — `import { Playfair_Display, Inter } from "next/font/google"` in `app/layout.tsx`, heading on `--font-display`, body on `--font-sans`. Use the heading face for h1–h3 only.',
      `- **Density:** ${SHADCN_STYLES.sera.density}`,
      `- **Surfaces:** ${SHADCN_STYLES.sera.surfaces}`,
      `- **Type scale:** ${SHADCN_STYLES.sera.typeScale}`,
      "- Express the style through these tokens and utility classes. Keep the installed `components/ui/*` primitives as they are — do not rewrite or re-install them to match the style name.",
      "",
    ]);
    // shadcn's own description of Sera (changelog 2026-04): square corners,
    // underlined controls, uppercase tracking.
    expect(SHADCN_STYLES.sera.surfaces).toMatch(/rounded-none/);
    expect(SHADCN_STYLES.sera.surfaces).toMatch(/underlined/);
    expect(SHADCN_STYLES.sera.typeScale).toMatch(/uppercase tracking-widest/);
  });

  it("imports a shared family once", () => {
    const vega = DESIGN_LOOKS["look-vega"];
    const text = renderLockedLookBlock(vega, vega.fonts).join("\n");
    expect(text).toContain('`import { Inter } from "next/font/google"`');
    expect(text).not.toContain("--font-display");
  });

  it("drops only the typography line when the customer named a typeface", () => {
    const text = renderLockedLookBlock(sera, null).join("\n");
    expect(text).not.toContain("**Typography:**");
    expect(text).not.toContain("next/font/google");
    expect(text).toContain("--radius: 0rem");
    expect(text).toContain("**Density:**");
  });

  it("renders every look with a resolvable next/font import", () => {
    for (const id of DESIGN_LOOK_IDS) {
      const look = DESIGN_LOOKS[id];
      const text = renderLockedLookBlock(look, look.fonts).join("\n");
      expect(text, id).toContain(`--radius: ${look.radius}`);
      expect(text, id).toContain(SHADCN_STYLES[look.style].density);
      expect(text, id).toMatch(/`import \{ [A-Z][A-Za-z0-9_]*(?:, [A-Z][A-Za-z0-9_]*)? \} from "next\/font\/google"`/);
    }
  });

  it("is budgeted as a required block so pruning cannot split the look", () => {
    const blocks = splitContextIntoBudgetBlocks(renderLockedLookBlock(sera, sera.fonts).join("\n"));
    const block = blocks.find((entry) => entry.title === "Locked Look");
    expect(block).toBeDefined();
    expect(block!.required).toBe(true);
  });
});

describe("the palette block next to a look", () => {
  it("hands radius and typography to the look block instead of the variant", () => {
    const withLook = renderLockedColorPaletteBlock(sera.light, sera.label, { hasLook: true }).join("\n");
    expect(withLook).toMatch(/come from the Locked Look block below/);
    expect(withLook).not.toMatch(/keep the variant's radius, typography/i);
  });

  /** "Auto"/plain color must read exactly as before the look existed. */
  it("is unchanged for a plain color choice", () => {
    expect(renderLockedColorPaletteBlock(sera.light, "x")).toEqual(
      renderLockedColorPaletteBlock(sera.light, "x", { hasLook: false }),
    );
    expect(renderLockedColorPaletteBlock(sera.light, "x").join("\n")).toMatch(
      /keep the variant's radius, typography/i,
    );
  });
});

describe("projectInitVariant with a look", () => {
  it("replaces the variant's font pairings and radius, and keeps its layout", () => {
    const variant = warmLocal();
    const projected = projectInitVariant(variant, { intent: "website", designLook: sera, lockedColorPalette: sera.light });
    expect(projected.fontPairings).toEqual([sera.fonts]);
    expect(projected.themeTokens?.radius).toBe("0rem");
    expect(projected.themeTokens?.background).toBe(sera.light.background);
    expect(projected.signaturePatterns?.layouts.length).toBeGreaterThan(0);
    const block = renderScaffoldVariantBlock(projected).join("\n");
    expect(block).toContain("Playfair Display + Inter");
    expect(block).toContain("--radius: 0rem");
    expect(block).not.toContain(variant.fontPairings[0]!.heading);
  });

  it("still sets the radius when the brief's surfaces carry the colors", () => {
    const variant = warmLocal();
    const projected = projectInitVariant(variant, { intent: "website", designLook: sera });
    expect(projected.themeTokens?.radius).toBe("0rem");
    expect(projected.themeTokens?.background).toBe(variant.themeTokens?.background);
  });

  it("lets a typeface named in the prompt outrank the look's pair", () => {
    const options = { intent: "website" as const, designLook: sera, userPrompt: "Använd typsnittet Roboto i rubrikerna" };
    expect(customerDirectedTypography(options)).toBe(true);
    const projected = projectInitVariant(warmLocal(), options);
    expect(projected.fontPairings).toEqual([]);
    expect(projected.themeTokens?.radius).toBe("0rem");
  });

  it("drops photo cues only when the customer removed imagery from the whole site", () => {
    const variant = warmLocal();
    const cues = (projected: typeof variant) => [
      ...projected.promptHints, ...(projected.signaturePatterns?.layouts ?? []), ...(projected.signaturePatterns?.motifs ?? []),
    ];
    const photo = /\b(?:photos?|photography|images?)\b/i;
    const withPlan = (route: "/besok" | null, section: string | null = null) => projectInitVariant(variant, {
      intent: "website",
      buildSpec: { designPlan: { excludedCapabilities: [], sectionDecisions: [{
        action: "remove", aspect: "imagery", route, section, direction: null,
        description: "Inga bilder", evidence: "inga bilder",
      }] } },
    } as unknown as Parameters<typeof projectInitVariant>[1]);
    const untouched = cues(projectInitVariant(variant, { intent: "website" }));
    const photoCues = untouched.filter((line) => photo.test(line));
    expect(photoCues.length).toBeGreaterThan(0);
    const fallback = cues(projectInitVariant(variant, { intent: "website", userPrompt: "Rörmokare Lasse, inga bilder." }));
    for (const cue of photoCues) {
      expect(fallback).toContain(`Only if the customer allows imagery and suitable assets are available: ${cue}`);
    }
    expect(cues(withPlan(null))).toEqual(untouched.filter((line) => !photoCues.includes(line)));
    // A cue that rules a photograph out supports the image-free order.
    const notebook = getVariantById("blog", "field-notebook");
    if (!notebook) throw new Error("field-notebook not registered");
    const noHeroImage = notebook.signaturePatterns?.layouts.find((line) => /no featured-hero image/i.test(line));
    expect(noHeroImage).toBeDefined();
    const imageFreeNotebook = projectInitVariant(notebook, {
      intent: "website",
      buildSpec: { designPlan: { excludedCapabilities: [], sectionDecisions: [{
        action: "remove", aspect: "imagery", route: null, section: null, direction: null,
        description: "Inga bilder", evidence: "inga bilder",
      }] } },
    } as unknown as Parameters<typeof projectInitVariant>[1]);
    expect(imageFreeNotebook.signaturePatterns?.layouts).toContain(noHeroImage);
    expect(cues(withPlan("/besok"))).toEqual(untouched);
    expect(cues(withPlan(null, "sidfoten"))).toEqual(untouched);
  });

  it("leaves a variant untouched when no look is picked", () => {
    const variant = warmLocal();
    expect(projectInitVariant(variant, { intent: "website", designLook: null })).toEqual(
      projectInitVariant(variant, { intent: "website" }),
    );
    expect(projectInitVariant(variant, { intent: "website" }).themeTokens?.radius).toBe(
      variant.themeTokens?.radius,
    );
  });
});

describe("buildDynamicContext with a look", () => {
  const base = {
    intent: "website" as const,
    generationMode: "init" as const,
    userPrompt: "En hemsida för en liten vinbar i Malmö",
  };

  it("places the look between the palette and the variant block", () => {
    const { context } = buildDynamicContext({
      ...base,
      designThemePreset: "look-sera",
      lockedColorPalette: sera.light,
      lockedColorPaletteLabel: sera.label,
      designLook: sera,
    });
    const palette = context.indexOf("## Locked Color Palette");
    const look = context.indexOf("## Locked Look");
    expect(palette).toBeGreaterThan(-1);
    expect(look).toBeGreaterThan(palette);
    expect(context).toContain("- **Internal theme preset:** look-sera");
    expect(context).toContain("Playfair_Display, Inter");
    const variant = context.indexOf("## Scaffold Variant");
    if (variant > -1) expect(variant).toBeGreaterThan(look);
  });

  /** Golden guard: Auto (no look) must not gain or change a single character. */
  it("renders exactly the same prompt on Auto as without the field", () => {
    const without = buildDynamicContext(base).context;
    expect(buildDynamicContext({ ...base, designLook: null }).context).toBe(without);
    expect(without).not.toContain("Locked Look");
  });

  it("omits the font line but keeps the look when the prompt names a typeface", () => {
    const { context } = buildDynamicContext({
      ...base,
      userPrompt: "En hemsida för en vinbar. Använd typsnittet Lato.",
      designLook: sera,
    });
    expect(context).toContain("## Locked Look");
    expect(context).not.toContain("Playfair_Display");
  });
});

describe("the look in the Deep Brief", () => {
  it("states style, fonts and radius as Byggval constraints", () => {
    const text = formatBriefBuildChoicesForPrompt({ designThemePreset: "look-sera", colorModeHint: "light" })!;
    expect(text).toContain("- Look: Redaktionell & elegant (shadcn style Sera, base color stone)");
    expect(text).toContain("- Typography: headings Playfair Display, body Inter");
    expect(text).toContain("- Corner radius: 0rem.");
    expect(text).toContain(`- Brand colors: primary ${sera.colors.primary}`);
    expect(text).toContain(`- Surface colors: background ${sera.light.background}, text ${sera.light.foreground}`);
  });

  it("adds no look lines for a plain color or Auto", () => {
    expect(formatBriefBuildChoicesForPrompt({ designThemePreset: "blue", colorModeHint: "light" })).not.toContain("- Look:");
    expect(formatBriefBuildChoicesForPrompt({ designThemePreset: "off" }) ?? "").not.toContain("- Look:");
  });

  it("overrides the variant hints' pairings so the brief sees one font pair", () => {
    const text = formatBriefBuildChoicesForPrompt({
      designThemePreset: "look-sera",
      colorModeHint: "light",
      scaffoldId: "landing-page",
      variantId: "warm-local",
    })!;
    expect(text).toContain("Playfair Display");
    expect(text).not.toContain("DM Serif Display");
  });

  it("projects the pair into the brief's typography", () => {
    expect(applyBriefTypography({ visualDirection: { styleKeywords: ["warm"], typography: { headings: "Lora" } } }, sera.fonts)).toEqual({
      visualDirection: { styleKeywords: ["warm"], typography: { headings: "Playfair Display", body: "Inter" } },
    });
    const brief = { visualDirection: {} };
    expect(applyBriefTypography(brief, null)).toBe(brief);
    expect(applyBriefTypography(null, sera.fonts)).toBeNull();
  });
});
