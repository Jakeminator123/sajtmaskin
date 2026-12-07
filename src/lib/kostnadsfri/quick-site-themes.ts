/**
 * Snabbspårets teman: tretton branschteman som täcker utskicksverktygets
 * branschregister (JakobScrape `schemas/branscher.json`, 53 etiketter), och det
 * neutrala temat `original` för företag utan igenkänd bransch.
 *
 * Varje tema är en egen fil i `quick-themes/themes/` och en rad i
 * `quick-themes/registry.ts`; den här filen är den publika ytan. Tema-id:na är
 * desamma som mejlens visuella teman, så ett företag möter samma känsla i
 * mejlet och på förslaget. Etiketten kommer som fritext i `industry` och
 * sorteras med temanas nyckelord i registrets ordning.
 */

import { QUICK_THEME_REGISTRY, QUICK_THEMES, type QuickTheme, type QuickThemeId } from "./quick-themes/registry";

export { QUICK_THEME_IDS, QUICK_THEMES, QUICK_THEME_REGISTRY, isQuickThemeId } from "./quick-themes/registry";
export type { QuickTheme, QuickThemeId } from "./quick-themes/registry";

/** Systemtypsnitten har olika naturlig vikt; temat anger den med typsnittet. */
export function quickDisplayWeight(theme: QuickTheme): number {
  return theme.display.weight;
}

function plain(text: string): string {
  return text.toLocaleLowerCase("sv-SE").normalize("NFKD").replace(/\p{M}/gu, "").trim();
}

/** `null` när etiketten saknas, är «Övrigt» eller inte känns igen. */
export function quickThemeForIndustry(industry: string | null | undefined): QuickThemeId | null {
  const label = plain(industry ?? "");
  if (!label || label === "ovrigt") return null;
  for (const theme of QUICK_THEME_REGISTRY) if (theme.match?.test(label)) return theme.id;
  return null;
}

/** Etiketten «IT – Webb/Utveckling» visas som «IT · Webb & utveckling». */
export function quickCategoryLabel(industry: string | null | undefined, theme: QuickThemeId): string {
  const label = (industry ?? "").replace(/\s+/g, " ").trim();
  if (!label || label.length > 60 || !/^[\p{L}\p{N} .&/–-]+$/u.test(label) || plain(label) === "ovrigt") {
    return QUICK_THEMES[theme].label;
  }
  return label.split(/\s+[–-]\s+/).map((group, groupIndex) => {
    const parts = group.split("/").map((part) => part.trim()).filter(Boolean);
    const words = parts.map((part, index) => {
      const keep = index === 0 || /^\p{Lu}{2,}/u.test(part);
      return keep ? part : part.charAt(0).toLocaleLowerCase("sv-SE") + part.slice(1);
    });
    const joined = words.length > 1 ? `${words.slice(0, -1).join(", ")} & ${words.at(-1)}` : (words[0] ?? "");
    return groupIndex === 0 ? joined : joined.charAt(0).toLocaleUpperCase("sv-SE") + joined.slice(1);
  }).filter(Boolean).join(" · ");
}

/** Etikettens delar som reservutbud: «Snickeri/Inredning» ger två rader. */
export function quickLabelParts(industry: string | null | undefined): string[] {
  const label = (industry ?? "").replace(/\s+/g, " ").trim();
  if (!label || label.length > 60 || !/^[\p{L}\p{N} .&/–-]+$/u.test(label) || plain(label) === "ovrigt") return [];
  const groups = label.split(/\s+[–-]\s+/);
  const specific = groups.at(-1) ?? "";
  const parts = specific.split("/").map((part) => part.trim()).filter((part) => part.length > 1);
  // «Handel – Detalj» säger mer som «Detalj» tillsammans med huvudordet.
  if (groups.length > 1 && parts.length === 1) return [`${groups[0]} · ${parts[0]}`];
  return parts.slice(0, 4);
}
