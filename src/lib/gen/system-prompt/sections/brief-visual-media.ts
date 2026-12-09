/**
 * Consolidated sections:
 * - brief.ts
 * - visual-and-guidance.ts
 * - imagery-media-seo.ts
 *
 * Grouped during OMTAG-03 style refactor — no behavior change.
 */

import type { BuildIntent } from "@/lib/builder/build-intent";
import { SHADCN_STYLES, type DesignLook } from "@/lib/builder/design-looks";
import type { ThemeColors, ThemePalette } from "@/lib/builder/theme-presets";
import { hasNegatedPaymentIntent, isTermFullyNegated } from "@/lib/builder/prompt-negation";
import { detectLiteralCustomerExclusions } from "../../orchestrate/customer-intent";
import { resolveGuidanceBlocks, type ColorPalette } from "../../guidance-resolvers";
import { proposesBooking } from "../../build-spec/design-exclusions";
import type { Brief, DesignReferenceAsset, MediaCatalogItem } from "../types";
import type { ShadcnUiRecipe } from "../../data/shadcn-ui-recipes";
import { UI_RECIPE_EXCERPT_LIMITS } from "../../data/shadcn-ui-recipe-limits";
import { resolveGoogleFontImportName } from "../../data/google-font-registry";

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => str(x)).filter(Boolean) : [];
}

export function renderBriefBlocks(brief: Brief | null | undefined): string[] {
  if (!brief) return [];

  const parts: string[] = [];

  // ── Project Context (from brief) ────────────────────────────────────────
  const title = str(brief.projectTitle) || str(brief.siteName) || "Website";
  const brand = str(brief.brandName);
  const pitch = str(brief.oneSentencePitch) || str(brief.tagline);
  const audience = str(brief.targetAudience);
  const cta = str(brief.primaryCallToAction);
  const tone = strList(brief.toneAndVoice);

  const ctxLines: string[] = [
    `## Project Context`,
    "",
    `- **Title:** ${title}`,
  ];
  if (brand) ctxLines.push(`- **Brand:** ${brand}`);
  if (pitch) ctxLines.push(`- **Pitch:** ${pitch}`);
  if (audience) ctxLines.push(`- **Audience:** ${audience}`);
  if (cta) ctxLines.push(`- **Primary CTA:** ${cta}`);
  if (tone.length) ctxLines.push(`- **Tone:** ${tone.join(", ")}`);
  ctxLines.push("");

  parts.push(...ctxLines);

  // Pages & Sections — only when the brief carries section-level detail
  // that goes beyond what Route Plan already provides (path + name + intent).
  const pages = Array.isArray(brief.pages) ? brief.pages : [];
  const pagesWithSections = pages.filter(
    (p) => Array.isArray(p?.sections) && p.sections.length > 0,
  );
  if (pagesWithSections.length > 0) {
    parts.push("## Pages & Sections", "");
    for (const p of pagesWithSections.slice(0, 10)) {
      const name = str(p?.name) || "Page";
      const path = str(p?.path) || "/";
      const purpose = str(p?.purpose);
      parts.push(`- **${name}** (\`${path}\`)${purpose ? ` — ${purpose}` : ""}`);
      const sections = Array.isArray(p?.sections) ? p.sections : [];
      for (const s of sections.slice(0, 14)) {
        const type = str(s?.type) || "section";
        const heading = str(s?.heading);
        const bullets = strList(s?.bullets).slice(0, 8);
        const bulletText = bullets.length > 0 ? `: ${bullets.join("; ")}` : "";
        parts.push(`  - ${type}${heading ? ` — ${heading}` : ""}${bulletText}`);
      }
    }
    parts.push("");
  }

  // A short order whose content the brief filled in by trade convention. The
  // sections above are then assumptions, never customer facts. Kept inside the
  // Pages & Sections block (no heading of its own) so the budget pass can never
  // keep the plan and drop the caveat.
  if (brief.expansion?.applied === true && pagesWithSections.length > 0) {
    const assumptions = (Array.isArray(brief.expansion.assumptions) ? brief.expansion.assumptions : [])
      .map((item) => str(item?.text))
      .filter(Boolean)
      .slice(0, 8);
    parts.push(
      "**Planning assumptions:** The customer's order was short, so this section plan was filled in from what visitors of this kind of business conventionally need. Build every planned section with specific, useful copy that is true for the trade in general. The plan is an assumption, not a customer fact: never present an invented name, address, phone number, e-mail, price, opening hour, year, certification, customer count or review as real. Omit missing customer facts and contact links without confirmed destinations. Build the useful parts of the section from confirmed content.",
      ...assumptions.map((text) => `- Assumed: ${text}`),
      "",
    );
  }

  // Must-have / avoid
  const mustHave = strList(brief.mustHave).slice(0, 10);
  const avoid = strList(brief.avoid).slice(0, 8);
  if (mustHave.length > 0) {
    parts.push("## Must Have", "", ...mustHave.map((m) => `- ${m}`), "");
  }
  if (avoid.length > 0) {
    parts.push("## Avoid", "", ...avoid.map((a) => `- ${a}`), "");
  }

  // UX & UI notes from brief
  const uiComponents = strList(brief.uiNotes?.components).slice(0, 16);
  const uiInteractions = strList(brief.uiNotes?.interactions).slice(0, 16);
  const uiAccessibility = strList(brief.uiNotes?.accessibility).slice(0, 16);
  if (uiComponents.length > 0 || uiInteractions.length > 0 || uiAccessibility.length > 0) {
    parts.push("## UX & UI Notes", "");
    if (uiComponents.length > 0) {
      parts.push("**Components:**", ...uiComponents.map((c) => `- ${c}`), "");
    }
    if (uiInteractions.length > 0) {
      parts.push("**Interactions:**", ...uiInteractions.map((i) => `- ${i}`), "");
    }
    if (uiAccessibility.length > 0) {
      parts.push("**Accessibility:**", ...uiAccessibility.map((a) => `- ${a}`), "");
    }
  }

  return parts;
}

export function renderBriefLockedDesignValuesBlock(params: {
  brief: Brief | null | undefined;
  themeOverride: ThemeColors | null | undefined;
  paletteSuggested?: boolean;
  typographySuggested?: boolean;
}): string[] {
  const { brief, themeOverride, paletteSuggested = false, typographySuggested = false } = params;
  if (!brief) return [];

  const styleKeywords = strList(brief.visualDirection?.styleKeywords).slice(0, 10);
  const tone = strList(brief.toneAndVoice).slice(0, 8);
  const qualityBar = str(brief.qualityBar);
  const motionLevel = str(brief.motionLevel);
  const palette = brief.visualDirection?.colorPalette;
  const typography = brief.visualDirection?.typography;
  const domainProfile = str(brief.domainProfile);
  const avoid = strList(brief.avoid).slice(0, 5);
  const hasThemeOverride = Boolean(
    themeOverride?.primary || themeOverride?.secondary || themeOverride?.accent,
  );

  const hasBriefDesignSignal =
    styleKeywords.length > 0 ||
    tone.length > 0 ||
    qualityBar ||
    motionLevel ||
    palette?.primary ||
    palette?.secondary ||
    palette?.accent ||
    palette?.background ||
    palette?.text ||
    typography?.headings ||
    typography?.body ||
    domainProfile ||
    avoid.length > 0;

  if (!hasBriefDesignSignal) return [];

  const parts: string[] = [
    "## Brief-Locked Design Values",
    "",
    "Follow explicit customer choices and user-locked theme tokens. Treat values labelled as suggestions as optional guidance alongside the scaffold variant.",
  ];

  if (hasThemeOverride) {
    parts.push("- **User-locked theme tokens:** present; they override this block for exact color token values.");
  }
  if (styleKeywords.length > 0) parts.push(`- **Visual direction:** ${styleKeywords.join(", ")}`);
  if (tone.length > 0) parts.push(`- **Tone:** ${tone.join(", ")}`);
  if (qualityBar) parts.push(`- **Quality bar:** ${qualityBar}`);
  if (motionLevel) parts.push(`- **Motion level:** ${motionLevel}`);
  if (palette) {
    const paletteParts = [
      palette.primary ? `primary ${palette.primary}` : null,
      palette.secondary ? `secondary ${palette.secondary}` : null,
      palette.accent ? `accent ${palette.accent}` : null,
      palette.background ? `background ${palette.background}` : null,
      palette.text ? `text ${palette.text}` : null,
    ].filter(Boolean);
    if (paletteParts.length > 0) parts.push(`- **Palette${paletteSuggested ? " suggestion" : ""}:** ${paletteParts.join(", ")}`);
  }
  if (typography?.headings || typography?.body) {
    parts.push(`- **Typography${typographySuggested ? " suggestion" : ""}:** headings ${typography.headings || "system"}, body ${typography.body || "system"}`);
  }
  if (domainProfile) parts.push(`- **Domain profile:** ${domainProfile}`);
  // General requirements belong to the required Must Have section (priority
  // 88). Duplicating them here would promote arbitrary brief text to the
  // design-lock tier and let it consume the budget before runtime contracts.
  if (avoid.length > 0) parts.push(`- **Avoid:** ${avoid.join("; ")}`);

  parts.push(
    "- **Rule:** Keep the customer's explicit theme, font choices and accepted composition when applying variant cues.",
    "- **Rule:** If the variant says dark/corporate/minimal but the brief says warm/editorial/lively/premium, follow the brief.",
    "",
  );
  return parts;
}

/**
 * Byggval "Färg": the chosen cluster's full surface palette, locked.
 *
 * Rendered as its own block rather than folded into Visual Identity because it
 * has to outrank a different source than that block does. Visual Identity locks
 * three brand colors; the scaffold variant meanwhile ships a complete
 * `themeTokens` set labelled "variant defaults", which is what previously
 * decided background, card and muted. Without an explicit supersede the user
 * could pick Tegelröd and still get the variant's neutral grey shell.
 */
export function renderLockedColorPaletteBlock(
  palette: ThemePalette | null | undefined,
  clusterLabel: string | null | undefined,
  options?: { hasLook?: boolean },
): string[] {
  if (!palette) return [];

  // Tailwind v4 `@theme inline` names color tokens `--color-*`, which is what
  // every scaffold's `app/globals.css` actually ships. Emitting the bare
  // `--background` form this block used to print would leave `bg-background` and
  // `text-foreground` unmapped, so a "locked" palette could silently not apply.
  const entries: Array<[string, string]> = [
    ["--color-background", palette.background],
    ["--color-foreground", palette.foreground],
    ["--color-card", palette.card],
    ["--color-card-foreground", palette.cardForeground],
    ["--color-primary", palette.primary],
    ["--color-primary-foreground", palette.primaryForeground],
    ["--color-secondary", palette.secondary],
    ["--color-secondary-foreground", palette.secondaryForeground],
    ["--color-muted", palette.muted],
    ["--color-muted-foreground", palette.mutedForeground],
    ["--color-accent", palette.accent],
    ["--color-accent-foreground", palette.accentForeground],
    ["--color-border", palette.border],
    ["--color-ring", palette.ring],
  ];

  return [
    "## Locked Color Palette",
    "",
    `The user picked this palette explicitly${clusterLabel ? ` (${clusterLabel})` : ""}. It is the highest color authority in this generation and **supersedes the Scaffold Variant theme tokens**.`,
    "",
    "- **Emit exactly these values in `app/globals.css` inside `@theme inline`:**",
    ...entries.map(([token, value]) => `  - ${token}: ${value}`),
    "",
    "- Keep the `--color-` prefix exactly as written: that is the Tailwind v4 form the scaffold uses, and it is what makes `bg-background`, `text-foreground` and `border-border` resolve.",
    "- Derive any additional shade from these values (e.g. `color-mix(in oklab, var(--color-primary) 12%, transparent)`) instead of introducing an unrelated hue.",
    options?.hasLook
      ? "- This block governs color only. Radius, typography and spacing come from the Locked Look block below; the variant keeps its layout and signature motifs."
      : "- Keep the variant's radius, typography, spacing rhythm and signature motifs — this block governs color only.",
    "- Do not fall back to a neutral grey surface: `--color-background` and `--color-card` above are the surface.",
    "",
  ];
}

/**
 * Byggval look (`look-*`) — the geometry and typography half of the choice whose
 * colors `renderLockedColorPaletteBlock` locks.
 *
 * A look is a shadcn style translated to tokens and directives. It never swaps
 * the component source: the project keeps its installed `components/ui/*`, so
 * the block says so explicitly rather than letting the model "apply Sera" by
 * rewriting primitives.
 *
 * `fonts` is `null` when the customer named a typeface in the prompt — their
 * wording outranks the look's pair, while radius and style still apply.
 */
export function renderLockedLookBlock(
  look: DesignLook | null | undefined,
  fonts: DesignLook["fonts"] | null,
): string[] {
  if (!look) return [];
  const style = SHADCN_STYLES[look.style];
  const lines: string[] = [
    "## Locked Look",
    "",
    `The user picked the look "${look.label}" explicitly: shadcn style **${style.label}** on the **${look.baseColor}** base color. It **supersedes the Scaffold Variant's radius and font pairings**. The variant still owns layout, section order and signature motifs; where a motif names a radius or typeface, this block wins.`,
    "",
    `- **Radius:** emit \`--radius: ${look.radius}\` in \`app/globals.css\` and derive every corner from it (\`rounded-lg\`, \`rounded-md\`, \`rounded-sm\`), not from hardcoded pixel radii.`,
  ];
  if (fonts) {
    const heading = resolveGoogleFontImportName(fonts.heading) ?? fonts.heading;
    const body = resolveGoogleFontImportName(fonts.body) ?? fonts.body;
    lines.push(
      heading === body
        ? `- **Typography:** ${fonts.body} for headings and body — \`import { ${body} } from "next/font/google"\` in \`app/layout.tsx\`, exposed as \`--font-sans\`.`
        : `- **Typography:** headings ${fonts.heading}, body ${fonts.body} — \`import { ${heading}, ${body} } from "next/font/google"\` in \`app/layout.tsx\`, heading on \`--font-display\`, body on \`--font-sans\`. Use the heading face for h1–h3 only.`,
    );
  }
  lines.push(
    `- **Density:** ${style.density}`,
    `- **Surfaces:** ${style.surfaces}`,
    `- **Type scale:** ${style.typeScale}`,
    "- Express the style through these tokens and utility classes. Keep the installed `components/ui/*` primitives as they are — do not rewrite or re-install them to match the style name.",
    "",
  );
  return lines;
}

export function renderVisualIdentityBlock(params: {
  themeOverride: ThemeColors | null | undefined;
  brief: Brief | null | undefined;
  designThemePreset: string | null | undefined;
}): string[] {
  const { themeOverride, brief, designThemePreset } = params;
  const hasTheme = themeOverride && (themeOverride.primary || themeOverride.secondary || themeOverride.accent);
  const briefPalette = brief?.visualDirection?.colorPalette;
  const typography = brief?.visualDirection?.typography;
  const themePresetLabel = str(designThemePreset);

  if (!themePresetLabel && !hasTheme && !briefPalette && !typography) return [];

  const parts: string[] = ["## Visual Identity", ""];

  if (themePresetLabel) {
    parts.push(`- **Internal theme preset:** ${themePresetLabel}`);
  }

  if (hasTheme) {
    parts.push("- **Theme tokens (locked — use exactly these values):**");
    if (themeOverride!.primary) parts.push(`  - --primary: ${themeOverride!.primary}`);
    if (themeOverride!.secondary) parts.push(`  - --secondary: ${themeOverride!.secondary}`);
    if (themeOverride!.accent) parts.push(`  - --accent: ${themeOverride!.accent}`);
    parts.push("- Apply these colors via Tailwind's semantic classes (`bg-primary`, `text-primary-foreground`, etc.).");
  } else if (briefPalette?.primary) {
    parts.push(`- **Color palette:** primary ${briefPalette.primary}${briefPalette.secondary ? `, secondary ${briefPalette.secondary}` : ""}${briefPalette.accent ? `, accent ${briefPalette.accent}` : ""}`);
  }

  if (typography?.headings || typography?.body) {
    parts.push(`- **Typography:** headings ${typography.headings || "system"}, body ${typography.body || "system"}`);
  }

  parts.push("");
  return parts;
}

export function renderDesignReferencesBlock(
  designReferences: DesignReferenceAsset[] | undefined,
): string[] {
  if (!designReferences || designReferences.length === 0) return [];
  const parts: string[] = [
    "## Design References",
    "",
    "- Use attached design references as visual direction, not as an excuse to produce a flat screenshot clone.",
    "- Read references in this order: (1) structure and hierarchy, (2) spacing rhythm and alignment, (3) component vocabulary, (4) finishing details such as texture, glow, shadows, and gradients.",
    "- Preserve the strongest layout ideas from the references, but still produce clean React/Tailwind code with reusable sections and accessible markup.",
  ];
  for (const reference of designReferences.slice(0, 6)) {
    const note = reference.note ? ` — ${reference.note}` : "";
    parts.push(`- **${reference.kind === "figma" ? "Figma" : "Image"} reference:** ${reference.label}${note}`);
  }
  parts.push("");
  return parts;
}

export function renderGuidanceBlocks(params: {
  userPrompt: string | undefined;
  intent: BuildIntent;
  brief: Brief | null | undefined;
  themeOverride: ThemeColors | null | undefined;
  toneKeywords: string[];
  styleKeywords: string[];
  excludedCapabilities?: readonly string[];
  storefrontSelected?: boolean;
  /** `false` on follow-ups; see `GuidanceBlocksInput.firstBuild`. */
  firstBuild?: boolean;
}): string[] {
  const { userPrompt, intent, brief, themeOverride, toneKeywords, styleKeywords } = params;
  // ── Guidance blocks (domain, motion, quality bar) ────────────────────────
  // Level 3 (INFERRED): guidance-resolvers provide deterministic heuristics.
  // Level 4 (DEFAULT): directive file text is used when resolvers have no signal.
  if (!userPrompt) return [];

  const excludedCapabilities = new Set([
    ...params.excludedCapabilities ?? [],
    ...detectLiteralCustomerExclusions(userPrompt),
    ...(hasNegatedPaymentIntent(userPrompt) ? ["payments"] : []),
  ]);

  const briefPalette = brief?.visualDirection?.colorPalette;
  const briefPaletteForGuidance: ColorPalette = briefPalette
    ? {
        primary: briefPalette.primary,
        secondary: briefPalette.secondary,
        accent: briefPalette.accent,
        background: briefPalette.background,
        text: briefPalette.text,
      }
    : {};
  const guidance = resolveGuidanceBlocks({
    userPrompt,
    buildIntent: intent,
    tone: toneKeywords,
    styleKeywords,
    briefPalette: briefPaletteForGuidance,
    themeOverride,
    topicSignal: [
      str(brief?.projectTitle),
      str(brief?.brandName),
      str(brief?.oneSentencePitch),
      userPrompt,
    ]
      .filter(Boolean)
      .join(" "),
    briefDomainProfile: str(brief?.domainProfile) || undefined,
    storefrontSelected: params.storefrontSelected,
    excludedCapabilities: [...excludedCapabilities],
    briefMotionLevel: brief?.motionLevel,
    briefQualityBar: brief?.qualityBar,
    briefSeasonalHints: brief?.seasonalHints?.filter(Boolean),
    firstBuild: params.firstBuild,
  });

  const parts: string[] = [];

  if (guidance.domainProfile !== "general") {
    const domainSource = params.storefrontSelected && guidance.domainProfile === "ecommerce" ? "from site choice"
      : brief?.domainProfile === guidance.domainProfile ? "from brief" : "inferred from prompt keywords";
    parts.push(
      "## Domain Inference",
      "",
      `- Domain profile (${domainSource}): **${guidance.domainProfile}**.`,
      "",
    );
  }
  const isPositive = (hint: string, terms: RegExp) => terms.test(hint) && !isTermFullyNegated(hint, terms);
  const keepHint = (hint: string) =>
    (!excludedCapabilities.has("booking") || !proposesBooking(hint)) &&
    (!excludedCapabilities.has("contact-form") || !isPositive(hint, /\bcontact forms?\b/i)) &&
    (!excludedCapabilities.has("ecommerce") || !isPositive(hint, /\b(?:storefront|online store|cart|checkout)\b/i)) &&
    (!excludedCapabilities.has("payments") || !isPositive(hint, /\b(?:checkout|stripe|payments?|payment.providers?)\b/i));
  const structure = guidance.domainStructureHints.filter(keepHint);
  const contracts = guidance.domainContractHints.filter(keepHint);
  if (structure.length > 0) {
    parts.push(
      "## Structure Hints",
      "",
      ...structure.map((h) => `- ${h}`),
      "",
    );
  }
  if (contracts.length > 0) {
    parts.push(
      "## Contract & Backend Hints",
      "",
      ...contracts.map((h) => `- ${h}`),
      "",
    );
  }
  parts.push(
    "## Interaction & Motion",
    "",
    ...guidance.motionGuidance.map((g) => `- ${g}`),
    "",
  );
  parts.push(
    "## Quality Bar",
    "",
    ...guidance.qualityBarGuidance.map((g) => `- ${g}`),
    "",
  );
  if (guidance.seasonalPaletteGuidance.length > 0) {
    parts.push(...guidance.seasonalPaletteGuidance.map((g) => `- ${g}`));
  }

  // ── Visual-design + content-voice live in static core ─────────────────
  // These were directive files (`config/prompt-directives/01-visual-design.md`
  // + `10-content-voice.md`) injected per-request via the now-removed
  // directive cascade. They never varied per request, so they are static
  // core fragments today (`config/prompt-core/03-visual-design.md` +
  // `04-coding-direction.md`) and load through `static-core-loader.ts`
  // alongside the behavioral and component contracts. Per-request signal
  // (brief, scaffold variant, guidance resolvers above) overrides them
  // through the `## Design Priority` hierarchy emitted earlier in the
  // dynamic context.

  return parts;
}

export function renderImageryBlock(params: {
  brief: Brief | null | undefined;
  styleKeywords: string[];
}): string[] {
  const { brief, styleKeywords } = params;
  // ── Imagery (brief-specific only) ──────────────────────────────────────
  // Exclude imagery.styleKeywords that already appear in visualDirection.styleKeywords
  // (those already feed Scaffold Variant selection). Keep only concrete image subjects/notes.
  if (!brief?.imagery) return [];
  const visualKwSet = new Set(styleKeywords.map((k) => k.toLowerCase()));
  const imgStyleKw = strList(brief.imagery.styleKeywords).filter(
    (k) => !visualKwSet.has(k.toLowerCase()),
  );
  const imgNotes = [
    ...imgStyleKw,
    ...strList(brief.imagery.suggestedSubjects),
    ...strList(brief.imagery.styleNotes),
  ].filter(Boolean);
  if (imgNotes.length === 0) return [];
  return ["## Imagery (from brief)", "", ...imgNotes.map((n) => `- ${n}`), ""];
}

export function renderMediaCatalogBlock(
  mediaCatalog: MediaCatalogItem[] | undefined,
): string[] {
  if (!mediaCatalog || mediaCatalog.length === 0) return [];
  const parts: string[] = [
    "## Media Catalog",
    "",
    "Use the following media assets by their alias. The aliases will be expanded to full URLs during post-processing.",
    "",
  ];
  for (const item of mediaCatalog.slice(0, 30)) {
    const altText = item.alt ? ` (${item.alt})` : "";
    parts.push(`- \`{{${item.alias}}}\`${altText}`);
  }
  parts.push("");
  return parts;
}

function summarizeImports(code: string): string[] {
  const imports = code
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("import "))
    .slice(0, 8);
  return imports.length > 0 ? imports : [];
}

function summarizeExports(code: string): string[] {
  return Array.from(
    new Set(
      Array.from(
        code.matchAll(/\bexport\s+(?:default\s+)?(?:function|const|class)\s+([A-Za-z_$][\w$]*)/g),
        (match) => match[1],
      ),
    ),
  ).slice(0, 8);
}

function excerptCode(code: string): string {
  const { maxImportLines, maxBodyLines, maxLineChars, maxChars } = UI_RECIPE_EXCERPT_LIMITS;
  const lines = code.split("\n");
  const clipLine = (line: string) =>
    line.length > maxLineChars ? `${line.slice(0, maxLineChars)} // ... line truncated` : line;
  const importLines = lines
    .filter((line) => line.trim().startsWith("import "))
    .slice(0, maxImportLines)
    .map(clipLine);
  const bodyLines = lines
    .filter((line) => !line.trim().startsWith("import "))
    .slice(0, maxBodyLines)
    .map(clipLine);
  const excerpt = [...importLines, "", ...bodyLines].join("\n").trim();
  return excerpt.length > maxChars ? `${excerpt.slice(0, maxChars)}\n// ... truncated` : excerpt;
}

/** Heading followed by one fragment group per recipe, in resolver order. */
export function renderUiRecipeGroups(uiRecipes: ShadcnUiRecipe[]): string[][] {
  if (uiRecipes.length === 0) return [];
  const shortlist = uiRecipes.filter(({ selection }) => selection);
  if (shortlist.length === uiRecipes.length) {
    const heading = [
      "## UI Recipes",
      "",
      "Optional reference candidates for the selected composition. Compare their section fit, media, text space, density and mobile behavior. Unknown attributes still need judgment.",
      "Use readUiRecipeSource once, for one or two candidate IDs, if a reference will improve the implementation. Otherwise build the section directly. Adapt any source to the project and use only media allowed and available in the customer order.",
      "",
    ];
    return [heading, ...shortlist.map(({ name, title, description, selection }) => [
      `### ${name}`,
      `- Section: ${selection!.section}${selection!.route ? ` (${selection!.route})` : ""}.`,
      `- ${[title !== name ? title : null, description].filter(Boolean).join(" — ").replace(/\s+/gu, " ").slice(0, 360)}`,
      ...(selection!.toolkit ? [`- Existing shadcn primitive at @/components/ui/${name}.`] : []),
      `- Media: ${selection!.media === "slot" ? "caller-supplied content" : selection!.media ?? "unknown"}${selection!.kind ? ` (${selection!.kind})` : ""}; text space: ${selection!.textSpace ?? "unknown"}; density: ${selection!.density ?? "unknown"}; mobile: ${selection!.mobile ?? "unknown"}; preview: ${selection!.previewUrl ?? "unverified"}.`,
      ...(selection!.avoidImages ? ["- Use an image-free section for this request."] : []),
      "",
    ])];
  }
  const heading = [
    "## UI Recipes",
    "",
    "Curated shadcn registry patterns for this request. Use them with `## Your Toolkit`: adapt the UX and imports to the generated project, but do not blindly paste entire blocks when a smaller composition is enough.",
    "",
  ];

  const recipeGroups = uiRecipes.map((recipe) => {
    const deps = recipe.dependencies?.length ? recipe.dependencies.join(", ") : "";
    const registryDeps = recipe.registryDependencies?.length
      ? recipe.registryDependencies.join(", ")
      : "";
    const description = recipe.description ? ` — ${recipe.description}` : "";
    const parts = [
      `### ${recipe.title || recipe.name} (\`${recipe.name}\`)`,
      "",
      `- Source: ${recipe.source}; type: ${recipe.itemType}; reason: ${recipe.reason}.${description}`,
    ];
    if (registryDeps) parts.push(`- Registry dependencies: ${registryDeps}.`);
    if (deps) parts.push(`- npm dependencies if used: ${deps}.`);

    const files = recipe.files.slice(0, 2);
    if (files.length > 0) {
      parts.push("- Useful file/API patterns:");
      for (const file of files) {
        const imports = summarizeImports(file.content);
        const exports = summarizeExports(file.content);
        const target = file.target ? ` → ${file.target}` : "";
        parts.push(`  - \`${file.path}\`${target}`);
        if (imports.length > 0) {
          parts.push(...imports.slice(0, 5).map((line) => `    - \`${line}\``));
        }
        if (exports.length > 0) {
          parts.push(`    - exports: ${exports.map((name) => `\`${name}\``).join(", ")}`);
        }
      }
      const primary = files[0];
      if (primary) {
        const fence = primary.path.endsWith(".json") ? "json" : primary.path.endsWith(".ts") ? "ts" : "tsx";
        parts.push("", `\`\`\`${fence} file="${primary.target || primary.path}"`);
        parts.push(excerptCode(primary.content));
        parts.push("```", "");
      }
    }
    return parts;
  });

  return [heading, ...recipeGroups];
}

export function renderSeoBlock(brief: Brief | null | undefined): string[] {
  if (!brief?.seo) return [];
  const seoTitle = str(brief.seo.titleTemplate);
  const seoDesc = str(brief.seo.metaDescription);
  const seoKw = strList(brief.seo.keywords);
  if (!seoTitle && !seoDesc && seoKw.length === 0) return [];
  const parts: string[] = ["## SEO", ""];
  if (seoTitle) parts.push(`- **Title template:** ${seoTitle}`);
  if (seoDesc) parts.push(`- **Meta description:** ${seoDesc}`);
  if (seoKw.length > 0) parts.push(`- **Keywords:** ${seoKw.join(", ")}`);
  parts.push("");
  return parts;
}
