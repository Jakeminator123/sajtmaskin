import type { StyleChoice } from "@/lib/builder/init-build-choices";

/**
 * The style side of Alina's cube on the proposal page: the builder's own style
 * choices («Byggval Stil», `init-build-choices.ts`), offered next to «Som
 * utkastet». A chosen style reaches the first build the same way the builder's
 * own choice does: as `styleChoiceHint`, which picks the design variant, and as
 * a rule in the build's context (`campaign-first-build.ts`). No choice means
 * the draft's look leads.
 *
 * The ids and labels are the builder's; `alina-style.test.ts` holds them
 * together. They stand here as plain data so the proposal page does not load
 * the builder's store.
 *
 * Client-safe: plain data, a type-only import.
 */

export type AlinaStyleId = Exclude<StyleChoice, "auto">;

export type AlinaStyle = {
  id: AlinaStyleId;
  /** What the company reads on the chip: the builder's own label. */
  label: string;
  /** One short line under the chip's name. */
  about: string;
  /** The direction in English, for the rule in the build's context. Never customer text. */
  cue: string;
};

export const ALINA_STYLES: readonly AlinaStyle[] = [
  { id: "warm", label: "Varm & lokal", about: "Mjuk, nära och personlig", cue: "warm and local: soft, friendly, personal" },
  { id: "corporate", label: "Affärsmässig", about: "Stram och trygg", cue: "businesslike: structured, calm, trustworthy" },
  { id: "bold", label: "Uttrycksfull", about: "Stora rubriker, starka färger", cue: "expressive: large headings, strong contrast, energy" },
  { id: "editorial", label: "Redaktionell", about: "Elegant, som ett magasin", cue: "editorial: elegant typography, magazine-like rhythm" },
  { id: "minimal", label: "Minimalistisk", about: "Få färger, mycket luft", cue: "minimal: few colours, generous white space, typography first" },
];

export const ALINA_STYLE_ID_PATTERN = /^[a-z]{1,16}$/;

/** The style behind an id from the page or a stored start. Anything else is no choice. */
export function readAlinaStyle(value: unknown): AlinaStyle | undefined {
  return typeof value === "string" ? ALINA_STYLES.find((style) => style.id === value) : undefined;
}
