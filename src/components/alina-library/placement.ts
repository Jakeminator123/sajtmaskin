/**
 * Pure helpers that turn the lab's choices into sketch operations: where a
 * proposal lands by default, which token overrides a part keeps, and which
 * `after` value moves a part one step. No React, no sketch logic of its own:
 * the ordering rules stay in `@/lib/alina-library/sketch/operations`.
 */

import type { LibraryItemFacts, LibraryItemRef, LibraryProposal } from "@/lib/alina-library/contract";
import type {
  SketchEffectState,
  SketchOp,
  SketchPart,
  SketchPartKind,
  SketchPartTokens,
  SketchPosition,
  SketchTokens,
} from "@/lib/alina-library/sketch/model";
import { SKETCH_EFFECTS, SKETCH_LIMITS, SKETCH_PART_KINDS, SKETCH_SITE_ROUTE } from "@/lib/alina-library/sketch/model";

/** The parent choice "a new section made for this part": the section is added first, in the same step. */
export const NEW_SECTION = "__new__";

/**
 * A first guess at the kind before the source has arrived (quick add, card
 * label). `suggestPartKind` replaces it as soon as the real source is known.
 */
export function guessKindFromFacts(ref: LibraryItemRef, facts: LibraryItemFacts | null): SketchPartKind {
  const name = ref.name.toLowerCase();
  const type = (facts?.type ?? "").toLowerCase();
  if (/chart|graph|diagram/.test(name)) return "chart";
  if (/dialog|modal|drawer|sheet|popover/.test(name)) return "modal";
  if (type.includes("block") || /hero|footer|header|pricing|testimonial|feature|section|cta|faq|contact/.test(name)) {
    return "section";
  }
  if (/parallax|marquee|reveal|particles|beams|aurora|spotlight|meteors|ripple/.test(name)) return "effect";
  return "component";
}

/** Kinds that sit inside a section rather than on the page. */
export function kindNeedsSection(kind: SketchPartKind): boolean {
  return kind === "component" || kind === "chart" || kind === "modal";
}

/** Kinds that may belong to the whole site instead of one section. */
export function kindMayBeSiteWide(kind: SketchPartKind): boolean {
  return kind === "effect" || kind === "capability";
}

/**
 * Kinds offered when a library proposal is placed. A function (capability)
 * needs an id that only Alina can give, so it is not one of them.
 */
export const PROPOSAL_PART_KINDS: readonly SketchPartKind[] = SKETCH_PART_KINDS.filter((kind) => kind !== "capability");

/**
 * True when the sequence rules accept the part on a page outside the
 * sections: only a function. Components, charts and modals need a section,
 * and an effect goes in a section or on the whole site.
 */
export function mayStandOutsideSections(kind: SketchPartKind): boolean {
  return kind === "capability";
}

/**
 * Where the sequence rules accept a new part: on a page (in a section), on
 * the whole site, or both. An effect follows its effects: one that works on a
 * section needs a section, one for the whole site goes on the whole site. An
 * effect part that mixes the two is refused by the rules in either place; both
 * are offered so the refusal can say why, and another kind can be chosen.
 */
export function placementRoutes(
  kind: SketchPartKind,
  effects: readonly Pick<SketchEffectState, "id">[],
): { pages: boolean; site: boolean } {
  if (kind === "capability") return { pages: true, site: true };
  if (kind !== "effect") return { pages: true, site: false };
  const scopes = new Set(effects.map((effect) => SKETCH_EFFECTS[effect.id].scope));
  if (scopes.has("site") && !scopes.has("section")) return { pages: false, site: true };
  if (scopes.has("section") && !scopes.has("site")) return { pages: true, site: false };
  return { pages: true, site: true };
}

/** The section whose title the placement text mentions, longest title first. */
export function matchSection(text: string | null, sections: SketchPart[]): SketchPart | null {
  if (!text) return null;
  const haystack = text.toLocaleLowerCase("sv-SE");
  const byLength = [...sections].sort((a, b) => b.title.length - a.title.length);
  return byLength.find((s) => s.title.trim() && haystack.includes(s.title.toLocaleLowerCase("sv-SE"))) ?? null;
}

export interface PlacementChoice {
  kind: SketchPartKind;
  /** Page path, or `*` for the whole site. */
  route: string;
  /** The section the part sits in, or `NEW_SECTION`; null for a section or a site-wide part. */
  parentId: string | null;
  /** Position among its siblings. */
  after: SketchPosition;
}

/**
 * Default placement for a proposal: the active page; for a section after the
 * section the placement text names ("under Hero") or last; for a part inside a
 * section, the named section, or the last one when no place was given. When
 * the place names no section on the page ("i en egen omdömessektion"), or the
 * page has no section yet, the part gets a new section of its own
 * (`NEW_SECTION`), so the order "section first" holds without a dead end and
 * nothing lands in a section it was not meant for. A function on a page without
 * sections, and a part whose effects all belong to the whole site, go on the
 * whole site.
 */
export function defaultPlacement(input: {
  kind: SketchPartKind;
  placementText: string | null;
  activeRoute: string;
  sections: SketchPart[];
  /** True when every effect the part carries belongs to the whole site (smooth scroll, page transitions). */
  siteScoped?: boolean;
}): PlacementChoice {
  const { kind, placementText, sections } = input;
  const route = input.activeRoute === SKETCH_SITE_ROUTE ? "/" : input.activeRoute;
  const matched = matchSection(placementText, sections);
  const top = placementText ? /överst|högst upp|först|början/i.test(placementText) : false;
  if (kind === "section") {
    return { kind, route, parentId: null, after: top ? "start" : (matched?.id ?? "end") };
  }
  if (kindMayBeSiteWide(kind)) {
    const siteWide =
      !matched &&
      (input.siteScoped === true ||
        (kind === "capability" && sections.length === 0) ||
        /hela sajten|alla sidor|överallt/i.test(placementText ?? ""));
    if (siteWide) return { kind, route: SKETCH_SITE_ROUTE, parentId: null, after: "end" };
  }
  const unplaced = placementText?.trim() ? NEW_SECTION : (sections.at(-1)?.id ?? NEW_SECTION);
  return { kind, route, parentId: matched?.id ?? unplaced, after: "end" };
}

/** True when the part carries effects and all of them belong to the whole site. */
export function effectsAreSiteScoped(effects: readonly Pick<SketchEffectState, "id">[]): boolean {
  return effects.length > 0 && effects.every((effect) => SKETCH_EFFECTS[effect.id].scope === "site");
}

function sameColor(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
}

/** Only the token choices that differ from the site: everything else keeps following the site. */
export function tokenOverrides(site: SketchTokens, chosen: SketchPartTokens): SketchPartTokens {
  const out: SketchPartTokens = {};
  if (chosen.primary && !sameColor(chosen.primary, site.primary)) out.primary = chosen.primary;
  if (chosen.accent && !sameColor(chosen.accent, site.accent)) out.accent = chosen.accent;
  if (chosen.background && !sameColor(chosen.background, site.background)) out.background = chosen.background;
  if (chosen.radius && chosen.radius !== site.radius) out.radius = chosen.radius;
  return out;
}

export function hasTokenOverrides(tokens: SketchPartTokens | null | undefined): boolean {
  return Boolean(tokens && (tokens.primary || tokens.accent || tokens.background || tokens.radius));
}

/** Alina's placement and adaptation text, as the part's note. */
export function proposalNote(proposal: Pick<LibraryProposal, "placement" | "adaptations">): string | null {
  const parts: string[] = [];
  if (proposal.placement?.trim()) parts.push(proposal.placement.trim().replace(/\.$/, ""));
  const adaptations = proposal.adaptations.map((a) => a.trim().replace(/\.$/, "")).filter(Boolean);
  if (adaptations.length) parts.push(`Anpassa: ${adaptations.join(", ")}`);
  const note = parts.join(". ");
  return note ? `${note}.`.slice(0, SKETCH_LIMITS.noteChars) : null;
}

/** The single `add_part` operation for "Lägg in på skissen". */
export function buildAddPartOp(input: {
  proposal: Pick<LibraryProposal, "ref" | "title" | "placement" | "adaptations">;
  choice: PlacementChoice;
  effects: SketchEffectState[];
  tokens: SketchPartTokens;
  site: SketchTokens;
}): Extract<SketchOp, { op: "add_part" }> {
  const { proposal, choice } = input;
  const siteWide = choice.route === SKETCH_SITE_ROUTE;
  const tokens = tokenOverrides(input.site, input.tokens);
  return {
    op: "add_part",
    kind: choice.kind,
    title: proposal.title.trim().slice(0, SKETCH_LIMITS.titleChars) || proposal.ref.name,
    route: choice.route,
    parentId: choice.kind === "section" || siteWide ? null : choice.parentId,
    source: proposal.ref,
    effects: input.effects.map((e) => ({ id: e.id, enabled: e.enabled, level: e.level, origin: e.origin })),
    ...(Object.keys(tokens).length ? { tokens } : {}),
    note: proposalNote(proposal),
    after: choice.after,
  };
}

/**
 * The operations for "Lägg in på skissen": the part itself, after a new
 * section for it when that was chosen. `nextPartNumber` is the sketch's, so
 * the part can point at the section added one step before it.
 */
export function buildAddPartOps(
  input: Parameters<typeof buildAddPartOp>[0] & { nextPartNumber: number },
): SketchOp[] {
  const { choice, proposal } = input;
  if (choice.parentId !== NEW_SECTION) return [buildAddPartOp(input)];
  if (choice.kind === "section" || choice.route === SKETCH_SITE_ROUTE) {
    return [buildAddPartOp({ ...input, choice: { ...choice, parentId: null } })];
  }
  return [
    {
      op: "add_part",
      kind: "section",
      title: proposal.title.trim().slice(0, SKETCH_LIMITS.titleChars) || proposal.ref.name,
      route: choice.route,
      after: "end",
    },
    buildAddPartOp({ ...input, choice: { ...choice, parentId: `p${input.nextPartNumber}` } }),
  ];
}

/** `set_effect` operations for the switches that changed. */
export function effectToggleOps(
  partId: string,
  before: SketchEffectState[],
  after: SketchEffectState[],
): SketchOp[] {
  const was = new Map(before.map((e) => [e.id, e.enabled]));
  return after
    .filter((e) => was.has(e.id) && was.get(e.id) !== e.enabled)
    .map((e) => ({ op: "set_effect" as const, partId, effect: e.id, enabled: e.enabled }));
}

/**
 * The operations for "Spara ändringar" on a part: an `update_part` with only
 * the fields that really changed, then the effect switches that changed. An
 * `update_part` without changes is refused, and since a step is all or
 * nothing it would take the switches with it. Empty when nothing changed.
 * `part` and `site` are the part and the site's tokens as they were when the
 * drafts were taken: a field nobody touched in the overlay is then left to
 * whoever changed it on the sketch meanwhile.
 */
export function partEditOps(input: {
  part: SketchPart;
  site: SketchTokens;
  title: string;
  note: string;
  tokens: SketchPartTokens;
  effects: SketchEffectState[];
}): SketchOp[] {
  const { part } = input;
  const title = input.title.trim();
  const note = input.note.trim();
  const comparable = (tokens: SketchPartTokens) => {
    const overrides = tokenOverrides(input.site, tokens);
    return {
      primary: overrides.primary?.trim() ?? null,
      accent: overrides.accent?.trim() ?? null,
      radius: overrides.radius ?? null,
    };
  };
  // The drafts and the part as it was opened, reduced the same way: a part
  // colour equal to the site's counts as following the site on both sides, so
  // leaving it alone sends nothing (not a `null` over what Alina set meanwhile).
  const drafted = comparable(input.tokens);
  const opened = comparable(part.tokens);
  // Only the token fields the customer changed: `update_part` merges per field,
  // so one Alina set meanwhile on another field is kept.
  const tokens: SketchPartTokens = {};
  for (const key of ["primary", "accent", "radius"] as const) {
    if (drafted[key] !== opened[key]) Object.assign(tokens, { [key]: drafted[key] });
  }
  const fields = {
    ...(title && title !== part.title ? { title } : {}),
    ...(note !== (part.note ?? "") ? { note: note || null } : {}),
    ...(Object.keys(tokens).length ? { tokens } : {}),
  };
  return [
    ...(Object.keys(fields).length ? [{ op: "update_part" as const, id: part.id, ...fields }] : []),
    ...effectToggleOps(part.id, part.effects, input.effects),
  ];
}

/** The `after` value that moves `id` one step among its siblings; null at the edge. */
export function moveTarget(siblings: SketchPart[], id: string, direction: "up" | "down"): SketchPosition | null {
  const index = siblings.findIndex((p) => p.id === id);
  if (index === -1) return null;
  if (direction === "up") {
    if (index === 0) return null;
    return index === 1 ? "start" : siblings[index - 2].id;
  }
  if (index >= siblings.length - 1) return null;
  return siblings[index + 1].id;
}

/** "Om oss" → "/om-oss". */
export function slugifyRoute(title: string): string {
  const slug = title
    .trim()
    .toLocaleLowerCase("sv-SE")
    .replace(/[åä]/g, "a")
    .replace(/ö/g, "o")
    .replace(/é/g, "e")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `/${slug}`;
}
