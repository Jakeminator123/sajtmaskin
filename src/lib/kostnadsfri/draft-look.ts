/**
 * Utkastets utseenden (planen
 * `docs/plans/archived/2026-12-10-kostnadsfri-utkast-karta-och-redigering.md`,
 * rad 1): ett branschtemat utkast har sex utseenden, tre layouter gånger två
 * färgställningar (`look` i `quick-site-themed.ts`). Utkastet får sitt ur en
 * hash av namnet; på Alinas kub kan besökaren välja ett annat. Valet ritar om
 * utkastet på sidan, sparas med starten (`extra_data.quickStart.look`) och når
 * första bygget som referens (`campaign-first-build.ts`).
 *
 * Temat byts inte här: temat är branschen (rubriker, steg, sektioner, Alinas
 * fasta frågor och planens delar), inte ett utseende. De tre fotomallarna har
 * ett enda utseende och ingen väljare.
 *
 * Client-safe: plain data, no imports.
 */

/** Same as `QUICK_LOOK_COUNT` in `quick-site-themed.ts`; the test holds them together. */
export const DRAFT_LOOK_COUNT = 6;

export type DraftLookId = 0 | 1 | 2 | 3 | 4 | 5;

/**
 * The three photo templates' look, in the palette's order. The colours and the
 * heading font are the ones in `quick-site-styles.ts` (the test holds them together).
 */
const PHOTO_BEHIND = "a hero with a large photograph filling the frame behind the heading, darkened toward the text";
export const PHOTO_LOOK: Record<string, { label: string; palette: readonly string[]; headings: string; hero: string }> = {
  cafe: { label: "Kafé", palette: ["#fbf7ef", "#302b25", "#62594e", "#ded4c6", "#302b25", "#984b35", "#d8b889"], headings: "a classic book serif like Georgia (nearest web font: Lora), weight 400", hero: PHOTO_BEHIND },
  barber: { label: "Barbering & herrfrisering", palette: ["#faf8f4", "#26362e", "#526055", "#d4dbce", "#26362e", "#486354", "#ddd9c8"], headings: "a classic book serif like Georgia (nearest web font: Lora), weight 400", hero: "a hero with a large arched photograph beside the heading" },
  wilderness: { label: "Vildmarkshotell", palette: ["#f7f3ea", "#243028", "#505c53", "#d9d6c8", "#193826", "#244936", "#e0d2b6"], headings: "a humanist sans like Trebuchet MS (nearest web font: Source Sans 3), weight 600 (section headings 550)", hero: PHOTO_BEHIND },
};

/** The preview and first-build reference share the photo template's palette and framing. */
export function photoSketchTheme(template?: string) {
  if (!template || !Object.hasOwn(PHOTO_LOOK, template)) return undefined;
  const { palette, hero } = PHOTO_LOOK[template];
  return {
    background: palette[0], primary: palette[4], accent: palette[5],
    fontHeading: template === "wilderness" ? "Trebuchet MS" : "Georgia",
    placement: hero === PHOTO_BEHIND ? "cover" as const : "arch" as const,
  };
}

export type DraftLayout = {
  /** What the visitor reads under the small picture. */
  label: string;
  /** The picture's spoken name. */
  about: string;
  /** The hero in English, for the first build's design reference. Never customer text. */
  cue: string;
};

/** `look % 3`, in the order `quick-site-themed-styles.ts` draws them (`l0`, `l1`, `l2`). */
export const DRAFT_LAYOUTS: readonly [DraftLayout, DraftLayout, DraftLayout] = [
  { label: "Ljus", about: "ljus topp med en mörk ruta bredvid texten", cue: "a light hero with the text beside a dark panel" },
  { label: "Mörk", about: "mörk topp i temats djupa färg", cue: "a dark hero in the deep colour, the text beside a panel" },
  { label: "Bred", about: "stor rubrik över hela bredden med ett band under", cue: "a wide hero: one column with a large heading and a band below it" },
];

/** The draft's colours as the picker shows them: the page, the deep surface, the accent and the light accent. */
export type DraftLookColours = { paper: string; deep: string; accent: string; soft: string };

export type DraftLookOption = { look: DraftLookId; colours: DraftLookColours };

/**
 * What the proposal page needs to offer the looks and redraw the draft: the
 * stored draft and one option per look. Only for a themed draft.
 */
export type DraftLooks<Site = unknown> = { site: Site; options: readonly DraftLookOption[] };

export function draftLookLayout(look: DraftLookId): 0 | 1 | 2 {
  return (look % 3) as 0 | 1 | 2;
}

export function draftLookPalette(look: DraftLookId): 0 | 1 {
  return (Math.floor(look / 3) % 2) as 0 | 1;
}

/**
 * One option per look, from the theme's two palettes (paper, ink, muted, line,
 * deep, accent, light accent: `QuickPalette`). The server passes the theme's
 * palettes, so this file needs no theme registry.
 */
export function draftLookOptions(palettes: readonly [readonly string[], readonly string[]]): DraftLookOption[] {
  return Array.from({ length: DRAFT_LOOK_COUNT }, (_, index) => {
    const look = index as DraftLookId;
    const [paper, , , , deep, accent, soft] = palettes[draftLookPalette(look)];
    return { look, colours: { paper, deep, accent, soft } };
  });
}

/** A look id from the page or a stored start. Anything else is no choice. */
export function readDraftLook(value: unknown): DraftLookId | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < DRAFT_LOOK_COUNT
    ? (value as DraftLookId)
    : undefined;
}

/** Only a themed draft has a `look`; the photo templates have none. */
function ownLook(site: object): number | undefined {
  const look = (site as { look?: unknown }).look;
  return typeof look === "number" ? look : undefined;
}

/**
 * The visitor's look for this draft: one of the six and not the draft's own,
 * and only for a themed draft. Anything else is no choice, so a start without a
 * choice stays exactly as before.
 */
export function normalizeDraftLook(site: object, value: unknown): DraftLookId | undefined {
  const look = readDraftLook(value);
  const own = ownLook(site);
  return look !== undefined && own !== undefined && look !== own ? look : undefined;
}

/** The draft in the chosen look. Without a choice, or for a photo template, the draft itself. */
export function withDraftLook<Site extends object>(site: Site, look: DraftLookId | undefined): Site {
  return look !== undefined && ownLook(site) !== undefined ? { ...site, look } : site;
}
