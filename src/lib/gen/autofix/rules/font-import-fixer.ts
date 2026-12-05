import type { AutoFixContext, AutoFixEntry } from "../pipeline";
import {
  GOOGLE_FONT_IMPORT_NAMES,
  resolveGoogleFontImportName,
} from "@/lib/gen/data/google-font-registry";
import { getVariantById } from "@/lib/gen/scaffold-variants/registry";
import type { ScaffoldId } from "@/lib/gen/scaffolds/types";

const FONT_USAGE_RE = /\bconst\s+\w+\s*=\s*(\w+)\s*\(\s*\{/g;
const FONT_IMPORT_RE = /import\s+\{[^}]*\}\s+from\s+["']next\/font\/google["']/;

// TODO(#4): Retain the historical mono fallback until Geist Mono has
// been verified under the preview basePath.
const PREVIEW_FONT_REPLACEMENTS: Record<string, string> = {
  Geist_Mono: "JetBrains_Mono",
};

export type VariantFontContext = Pick<AutoFixContext, "scaffoldId" | "variantId" | "lookFontPair">;

interface ResolvedFontPair {
  heading: string;
  body: string;
  source: "look" | "variant";
}

function applyPreviewFontReplacement(name: string): string {
  return PREVIEW_FONT_REPLACEMENTS[name] ?? name;
}

/**
 * A chosen look supplies its own pair. An explicit customer font skips
 * substitution. Without a look, use the variant's first registered pair.
 */
function resolveFontPair(
  context: VariantFontContext | undefined,
): ResolvedFontPair | null {
  let pair = context?.lookFontPair;
  if (pair === undefined && context?.scaffoldId && context.variantId) {
    pair = getVariantById(context.scaffoldId as ScaffoldId, context.variantId)?.fontPairings?.[0];
  }
  if (!pair) return null;
  const heading = resolveGoogleFontImportName(pair.heading);
  const body = resolveGoogleFontImportName(pair.body);
  if (!heading || !body) return null;
  return {
    heading: applyPreviewFontReplacement(heading),
    body: applyPreviewFontReplacement(body),
    source: context?.lookFontPair ? "look" : "variant",
  };
}

function applyPreviewFontReplacements(
  code: string,
  filePath: string,
): { code: string; fixes: AutoFixEntry[] } {
  let next = code;
  const fixes: AutoFixEntry[] = [];
  for (const [from, to] of Object.entries(PREVIEW_FONT_REPLACEMENTS)) {
    const wordRe = new RegExp(`\\b${from}\\b`, "g");
    if (!wordRe.test(next)) continue;
    next = next.replace(new RegExp(`\\b${from}\\b`, "g"), to);
    fixes.push({
      fixer: "font-import-fixer",
      description: `Replaced ${from} with ${to} (preview mono fallback, see TODO #4)`,
      file: filePath,
    });
  }
  return { code: next, fixes };
}

const BASELINE_INTER_IMPORT_RE = /import\s+\{\s*Inter\s*\}\s+from\s+["']next\/font\/google["'];?/;
const BASELINE_INTER_CONST_RE =
  /const\s+inter\s*=\s*Inter\s*\(\s*\{[^}]*\}\s*\)\s*;?/;
const BODY_INTER_VARIABLE_BARE_RE = /className=\{inter\.variable\}/g;
const BODY_INTER_VARIABLE_TEMPLATE_RE = /\$\{inter\.variable\}/g;

/**
 * One-shot materialization of the selected look or variant fonts into a
 * baseline scaffold layout that ships a single `Inter` font (the
 * convention used by every scaffold under `src/lib/gen/scaffolds/`).
 *
 * Conservative by design — only triggers on the recognised baseline
 * pattern. If the LLM (or a previous pass) already swapped the imports
 * the function is a no-op so we never clobber user-shaped layouts.
 *
 * Heading variable is `--font-display` and body variable is `--font-sans`
 * regardless of the font category. Two same-category fonts (e.g.
 * `Manrope` + `Inter` for `corporate-grid`) therefore live on distinct
 * CSS variables and can be referenced separately in scaffold CSS.
 */
function materializeFontPair(
  code: string,
  filePath: string,
  pair: ResolvedFontPair,
): { code: string; fixed: boolean; fixes: AutoFixEntry[] } {
  // An explicit Inter look must survive later variant passes. Give it the same
  // stable fontSans declaration as other chosen fonts.
  if (pair.source === "variant" && pair.heading === "Inter" && pair.body === "Inter") {
    return { code, fixed: false, fixes: [] };
  }
  if (
    !BASELINE_INTER_IMPORT_RE.test(code) ||
    !BASELINE_INTER_CONST_RE.test(code)
  ) {
    return { code, fixed: false, fixes: [] };
  }

  const samePair = pair.heading === pair.body;
  const importNames = samePair ? [pair.body] : [pair.heading, pair.body];
  const importLine = `import { ${importNames.join(", ")} } from "next/font/google";`;

  const constBlock = samePair
    ? `const fontSans = ${pair.body}({ subsets: ["latin"], variable: "--font-sans", display: "swap" });`
    : [
        `const fontDisplay = ${pair.heading}({ subsets: ["latin"], variable: "--font-display", display: "swap" });`,
        `const fontSans = ${pair.body}({ subsets: ["latin"], variable: "--font-sans", display: "swap" });`,
      ].join("\n");

  const bareBodyReplacement = samePair
    ? "className={fontSans.variable}"
    : "className={`${fontDisplay.variable} ${fontSans.variable}`}";
  const templateBodyReplacement = samePair
    ? "${fontSans.variable}"
    : "${fontDisplay.variable} ${fontSans.variable}";

  let next = code;
  next = next.replace(BASELINE_INTER_IMPORT_RE, importLine);
  next = next.replace(BASELINE_INTER_CONST_RE, constBlock);
  next = next.replace(BODY_INTER_VARIABLE_BARE_RE, bareBodyReplacement);
  next = next.replace(BODY_INTER_VARIABLE_TEMPLATE_RE, templateBodyReplacement);

  if (next === code || /\binter\s*\./.test(next)) {
    return { code, fixed: false, fixes: [] };
  }

  const description = samePair
    ? `Materialized ${pair.source} font (${pair.body}) into ${filePath}`
    : `Materialized ${pair.source} font pair (heading=${pair.heading}, body=${pair.body}) into ${filePath}`;

  return {
    code: next,
    fixed: true,
    fixes: [
      {
        fixer: `${pair.source}-font-materializer`,
        description,
        file: filePath,
      },
    ],
  };
}

export function fixFontImport(
  code: string,
  filePath: string,
  variantContext?: VariantFontContext,
): { code: string; fixed: boolean; fixes: AutoFixEntry[] } {
  if (!filePath.includes("layout")) {
    return { code, fixed: false, fixes: [] };
  }

  let workingCode = code;
  const aggregatedFixes: AutoFixEntry[] = [];

  const pair = resolveFontPair(variantContext);
  if (pair) {
    const materialized = materializeFontPair(
      workingCode,
      filePath,
      pair,
    );
    if (materialized.fixed) {
      workingCode = materialized.code;
      aggregatedFixes.push(...materialized.fixes);
    }
  }

  // Apply the mono fallback to references in custom layouts too.
  const replaced = applyPreviewFontReplacements(workingCode, filePath);
  workingCode = replaced.code;
  aggregatedFixes.push(...replaced.fixes);

  const usedFonts = new Set<string>();
  for (const match of workingCode.matchAll(FONT_USAGE_RE)) {
    const fontName = match[1];
    if (GOOGLE_FONT_IMPORT_NAMES.has(fontName)) {
      usedFonts.add(fontName);
    }
  }

  if (usedFonts.size === 0) {
    if (aggregatedFixes.length > 0) {
      return { code: workingCode, fixed: true, fixes: aggregatedFixes };
    }
    return { code, fixed: false, fixes: [] };
  }

  if (FONT_IMPORT_RE.test(workingCode)) {
    const importMatch = workingCode.match(
      /import\s+\{([^}]*)\}\s+from\s+["']next\/font\/google["']/,
    );
    if (importMatch) {
      const imported = new Set(
        importMatch[1].split(",").map((s) => s.trim()).filter(Boolean),
      );
      const missing = [...usedFonts].filter((f) => !imported.has(f));
      if (missing.length === 0) {
        if (aggregatedFixes.length > 0) {
          return { code: workingCode, fixed: true, fixes: aggregatedFixes };
        }
        return { code, fixed: false, fixes: [] };
      }
      const allImports = [...imported, ...missing].join(", ");
      const newImport = `import { ${allImports} } from "next/font/google"`;
      const fixedCode = workingCode.replace(
        /import\s+\{[^}]*\}\s+from\s+["']next\/font\/google["']/,
        newImport,
      );
      return {
        code: fixedCode,
        fixed: true,
        fixes: [
          ...aggregatedFixes,
          ...missing.map((f) => ({
            fixer: "font-import-fixer",
            description: `Added ${f} to next/font/google import`,
            file: filePath,
          })),
        ],
      };
    }
  }

  if (aggregatedFixes.length > 0 && FONT_IMPORT_RE.test(workingCode)) {
    return { code: workingCode, fixed: true, fixes: aggregatedFixes };
  }

  const fontList = [...usedFonts].join(", ");
  const importLine = `import { ${fontList} } from "next/font/google";\n`;
  const fixedCode = importLine + workingCode;

  return {
    code: fixedCode,
    fixed: true,
    fixes: [
      ...aggregatedFixes,
      {
        fixer: "font-import-fixer",
        description: `Added missing next/font/google import for: ${fontList}`,
        file: filePath,
      },
    ],
  };
}
