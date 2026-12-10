import { FOCUS_POINT_MARKER, stripFocusPointAppendix } from "@/lib/builder/focus-point-prompt";
import { escapeRegexLiteral, uWordRegex } from "@/lib/utils/unicode-word-boundary";
import type { CodeFile } from "../parser";
import {
  buildStructuralSnapshot, isConfirmedMarkup, readConfirmedMarkupText, type StructuralSnapshot,
} from "./structural-markup";

type ProjectFile = Pick<CodeFile, "path" | "content">;

export type FocusedIllustration = { anchor?: string; path?: string; text?: string; interactionRequested: boolean };

const EDIT = uWordRegex("gör om|ändra|byt|lägg till|rita om|redigera|replace|edit|change|update|make|redraw");
const INTERACTION = uWordRegex("interaktiv\\p{L}*|interactive|interact|hover|parallax|zoom\\p{L}*");
const SVG_SELECTOR = /(?:^|[\s>+~])svg(?=[\s>+~.:#\[]|$)/i;
const SELECTOR = /^\s*(?:-\s*)?CSS-selector:\s*([^\r\n]+)$/gim;

/** Bind a DOM selection only through a literal ID on the mounted source chain. */
export function readFocusedIllustration(prompt: string): FocusedIllustration | undefined {
  const marker = prompt.indexOf(FOCUS_POINT_MARKER);
  const request = stripFocusPointAppendix(prompt);
  if (marker < 0 || !EDIT.test(request)) return;
  const selectors = Array.from(prompt.slice(marker).matchAll(SELECTOR), ([, selector]) => selector.trim());
  const svgSelectors = selectors.filter((selector) => SVG_SELECTOR.test(selector));
  if (!svgSelectors.length) return;
  const anchors = [...new Set(svgSelectors.flatMap((selector) => /(?:^|[\s>+~])#([a-z][\w-]{0,100})(?=[\s>+~.:\[]|$)/i.exec(selector)?.[1] ?? []))];
  const paths = Array.from(prompt.slice(marker).matchAll(/^\s*(?:-\s*)?Källfil:\s*((?:[\w@.()-]+\/)+[\w.-]+\.[jt]sx)(?::\d+| \(osäker rad: en av raderna [\d, ]+\))?\s*$/gim), ([, path]) => path);
  const requestedText = /(?:står|stå|read|say|text|(?:titel(?:n)?|rubrik(?:en)?|tryck(?:et)?|title|heading)\b[^.\n]{0,80}?\b(?:till|to))\s+["“”«'’]([^"“”»'’\n]{1,100})["“”»'’]/iu.exec(request)?.[1]?.trim();
  return {
    ...(anchors.length === 1 && svgSelectors.length === 1 && { anchor: anchors[0] }),
    ...(paths.length === 1 && svgSelectors.length === 1 && selectors.length === 1 && { path: paths[0] }),
    ...(requestedText && { text: requestedText }),
    interactionRequested: INTERACTION.test(request),
  };
}

export function findFocusedIllustration(snapshot: StructuralSnapshot, focus: FocusedIllustration) {
  const { anchor, path } = focus;
  if (!anchor && !path) return;
  const matches = [...snapshot.contextsByRoute.entries()].flatMap(([route, contexts]) => contexts.flatMap((context) =>
    context.markup.flatMap((markup) => markup.tag === "svg" && isConfirmedMarkup(context, markup) &&
      (!path || context.chain.includes(path)) &&
      (!anchor || markup.domId === anchor || markup.ancestorIds.includes(anchor) || context.ancestorIds.includes(anchor))
      ? [{ route, context, markup }] : [])));
  if (matches.length === 1) return matches[0];
}

const normalizeText = (text: string) => text.normalize("NFC").replace(/\s+/gu, " ").trim();
type MountedSvg = Pick<NonNullable<ReturnType<typeof findFocusedIllustration>>, "context" | "markup">;

function svgText(target: MountedSvg): string {
  return normalizeText(target.context.markup.filter((item) => item.tag === "text" &&
    item.start > target.markup.start && item.end < target.markup.end)
    .map((item) => readConfirmedMarkupText(target.context, item)).join(" "));
}

export function sameIllustrationSource(a: MountedSvg, b: MountedSvg): boolean {
  return a.markup.svgSource === b.markup.svgSource && svgText(a) === svgText(b);
}

export function focusedIllustrationTextMatches(target: MountedSvg, focus: FocusedIllustration) {
  return !focus.text || uWordRegex(escapeRegexLiteral(normalizeText(focus.text)), "u").test(svgText(target));
}

/** Count delivery from the finalized route, never from an emitted helper alone. */
export function assessFocusedIllustration(
  focus: FocusedIllustration,
  previousFiles: readonly ProjectFile[],
  finalFiles: readonly ProjectFile[],
): "unverified" | "unchanged" | "updated" | "interaction_unverified" {
  if (!focus.text) return "unverified";
  const before = findFocusedIllustration(buildStructuralSnapshot(previousFiles), focus);
  const after = findFocusedIllustration(buildStructuralSnapshot(finalFiles), focus);
  if (!before || !after || before.route !== after.route) return "unverified";
  if (sameIllustrationSource(before, after)) return "unchanged";
  if (!focusedIllustrationTextMatches(after, focus)) return "unverified";
  // Source edits do not prove a title or a visual change. An existing phrase
  // only counts as a replacement if the new visible text is exactly that phrase.
  const beforeText = svgText(before);
  const afterText = svgText(after);
  if (beforeText === afterText || (focusedIllustrationTextMatches(before, focus) && afterText !== normalizeText(focus.text))) {
    return "unverified";
  }
  return focus.interactionRequested ? "interaction_unverified" : "updated";
}
