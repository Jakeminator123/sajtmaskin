import { parseCssColor, relativeLuminance } from "../gen/autofix/rules/color-contrast";
import { parseImports } from "../gen/preview/import-parser";
import { resolveScaffoldSerializeMode } from "../gen/scaffolds/serialize";
import { SCAFFOLD_OFF_BASELINE_ID, type ScaffoldManifest } from "../gen/scaffolds/types";

type StarterTone = "light" | "dark" | "unknown";
const UI_PREFIX = "@/components/ui/";

function backgroundTone(background: string | null): StarterTone {
  const color = background ? parseCssColor(background) : null;
  if (!color || color.alpha !== 1) return "unknown";
  // At this luminance, black and white have the same WCAG contrast ratio.
  return relativeLuminance(color) >= Math.sqrt(0.05 * 1.05) - 0.05 ? "light" : "dark";
}

/** Describe the starter files used for the offline images. */
export function getStarterFacts(scaffold: Pick<ScaffoldManifest, "id" | "files">) {
  const stylesheet = scaffold.files.find((file) => file.path === "app/globals.css")?.content ?? "";
  const css = stylesheet.replace(/\/\*[\s\S]*?\*\//g, "");
  const tokens = new Map<string, string>();
  for (const block of css.matchAll(/@theme\b[^{]*\{([^}]*)\}/g)) {
    for (const match of block[1].matchAll(
      /--color-(background|foreground|primary)\s*:\s*([^;}]+)/g,
    )) {
      tokens.set(match[1], match[2].trim());
    }
  }
  const background = tokens.get("background") ?? null;
  const components = new Set<string>();
  for (const file of scaffold.files) {
    if (!file.path.endsWith(".tsx")) continue;
    for (const { source } of parseImports(file.content)) {
      if (source.startsWith(UI_PREFIX)) components.add(source.slice(UI_PREFIX.length));
    }
  }
  return {
    palette: {
      background,
      foreground: tokens.get("foreground") ?? null,
      primary: tokens.get("primary") ?? null,
      tone: backgroundTone(background),
    },
    components: [...components].sort(),
    manualMode: resolveScaffoldSerializeMode({
      scaffoldId: scaffold.id,
      scaffoldMode: scaffold.id === SCAFFOLD_OFF_BASELINE_ID ? "off" : "manual",
      contextPolicy: "normal",
      generationMode: "init",
    }),
  };
}
