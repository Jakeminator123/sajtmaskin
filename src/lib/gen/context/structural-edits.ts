import type { CustomerStructuralEdit } from "@/lib/builder/customer-intent";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import type { CodeFile } from "../parser";
import {
  buildStructuralSnapshot, isConfirmedMarkup, normalizeStructuralReference, readConfirmedMarkupImageSource,
  readConfirmedMarkupText, type StructuralElement, type StructuralOccurrence,
  type StructuralSnapshot,
} from "./structural-markup";

export interface DroppedElementWarning {
  file: string;
  droppedElements: StructuralElement[];
  previousElements: StructuralElement[];
}

const ACTION_WORDS = {
  remove: uWordRegex("ta bort|plocka bort|stryk|avlägsna|utelämna|remove|delete|drop|omit"),
  replace: uWordRegex("ersätt|byt ut|byt .+ (?:till|mot)|replace|swap|ta bort .+ och (?:visa|lägg in)|remove .+ and (?:show|add)"),
  move: uWordRegex("flytta|bryt ut|lyft ut|move|extract"),
};
const NEGATED_ACTION = uWordRegex("ta inte bort|byt inte|ersätt inte|flytta inte|" +
  "(?:utan att|aldrig|inte|not|never|don't|do not)\\s+(?:ta|byt|ersätt|flytta|remove|delete|drop|omit|replace|swap|move|extract)");
const INNER_CONTENT = uWordRegex(
  "(?:text(?:en)?|rubrik(?:en)?|titel(?:n)?|knapp(?:en)?|fält(?:et)?|etikett(?:en)?|label|heading|title|button|field|caption)" +
  "\\s+(?:på|i|under|ovanför|om|från|in|on|of|from|above)|" +
  "(?:videons|filmens|formulärets|canvasens)\\s+(?:text|rubrik|titel|knapp|fält|etikett)",
);
const ORDER_TARGET = {
  video: /(?:video|film|trailer|youtube|vimeo)/iu,
  form: /(?:formulär|\p{Zs}form(?:\P{L}|$))/iu,
  "visual-3d": /(?:3d|canvas|three|scen|modell)/iu,
  iframe: /iframe/iu,
  audio: /(?:audio|ljud|musikspelare)/iu,
  map: uWordRegex("kart(?:a|an)|map"),
  "svg-block": /(?:svg|illustration)/iu,
};
const GENERIC_INSTANCE = {
  video: /^(?:(?:the )?video|videon|filmen|film)$/,
  form: /^(?:(?:the )?form|formular(?:et)?)$/,
  "visual-3d": /^(?:(?:the )?(?:3d|canvas)|3d canvas(?:en)?)$/,
  iframe: /^iframe(?:n)?$/,
  audio: /^(?:audio|ljudet)$/,
  map: /^(?:karta(?:n)?|map)$/,
  "svg-block": /^(?:svg|illustration(?:en)?)$/,
};

function referenceMatches(value: string, reference: string): boolean {
  const clean = normalizeStructuralReference(value);
  return Boolean(reference) && (" " + clean + " ").includes(" " + reference + " ");
}

function instanceReferences(value: string): string[] {
  const text = normalizeStructuralReference(value);
  const stem = text.replace(/(?:video(?:n)?|film(?:en)?|formular(?:et)?|3d (?:scen(?:en)?|oppning(?:en)?))$/, "").trim();
  const opening = /^(?:3d )?(?:oppning(?:en|s)?|inledning(?:en|s)?)$/;
  const aliases = stem === "kontakt" ? ["contact"] : opening.test(text) || opening.test(stem) ? ["hero", "intro", "opening"] : [];
  return [...new Set([text, stem, ...aliases].filter(Boolean))];
}

function pageRoute(reference: string): string {
  const value = reference.trim().toLowerCase();
  if (value.startsWith("/")) return value.replace(/\/+$/, "") || "/";
  const clean = normalizeStructuralReference(reference);
  if (/^(startsida(?:n)?|homepage|home page|home|front page)$/.test(clean)) return "/";
  return "/" + clean.replace(/sida(?:n)?$| page$/, "").replace(/\s+/g, "-");
}

function kindMatches(element: StructuralOccurrence, kind: CustomerStructuralEdit["kind"]): boolean {
  if (kind === "video") {
    return element.kind === "video" || element.kind === "video-component" ||
      (element.kind === "iframe" && /youtube|youtu\.be|vimeo|video/i.test(
        [...element.markup.anchors, ...element.context.anchors].join(" "),
      ));
  }
  if (kind === "visual-3d") return ["r3f-canvas", "canvas", "rapier-physics"].includes(element.kind);
  return element.kind === kind;
}

interface StructuralTarget {
  edit: CustomerStructuralEdit;
  element: StructuralOccurrence;
  route: string;
}

function nearestSection(element: StructuralOccurrence): readonly string[] {
  return element.markup.section.length ? element.markup.section : element.context.section;
}

function resolveTarget(before: StructuralSnapshot, edit: CustomerStructuralEdit): StructuralTarget | null {
  const { action, evidence, instance, kind } = edit;
  if (!ACTION_WORDS[action].test(evidence) || NEGATED_ACTION.test(evidence) ||
      INNER_CONTENT.test(evidence) || !ORDER_TARGET[kind].test(evidence)) {
    return null;
  }
  const routeScope = edit.route ? pageRoute(edit.route) : null;
  const selectors = instance ? instanceReferences(instance) : [];
  const matches = before.occurrences.filter((element) => {
    if (!kindMatches(element, kind) || !element.route || (routeScope && element.route !== routeScope)) {
      return false;
    }
    const anchors = [...element.markup.anchors, ...element.markup.scopes, ...element.context.anchors,
      ...element.context.scopes, element.route];
    return !selectors.length || GENERIC_INSTANCE[kind].test(selectors[0]) ||
      selectors.some((selector) => anchors.some((anchor) => referenceMatches(anchor, selector)));
  });
  const primary = matches.filter(({ kind: actual }) => actual !== "rapier-physics");
  const targets = primary.length ? primary : matches;
  if (targets.length !== 1) return null;
  const element = targets[0];
  return { edit, element, route: element.route! };
}

function scopeMatches(a: readonly string[], b: readonly string[]): boolean {
  const normalized = new Set(a.map(normalizeStructuralReference).filter(Boolean));
  return b.some((word) => normalized.has(normalizeStructuralReference(word)));
}

function sameInstance(a: StructuralOccurrence, b: StructuralOccurrence): boolean {
  return a.kind === b.kind && a.markup.fingerprint === b.markup.fingerprint;
}

function sameInvocation(a: StructuralOccurrence, b: StructuralOccurrence): boolean {
  const keys = a.context.invocationKeys;
  return keys.length === b.context.invocationKeys.length &&
    keys.every((key, index) => key === b.context.invocationKeys[index]);
}

function sameFileLocation(a: StructuralOccurrence, b: StructuralOccurrence): boolean {
  return a.context.path === b.context.path && a.kind === b.kind && a.route === b.route;
}

function sameSectionInvocation(a: StructuralOccurrence, b: StructuralOccurrence): boolean {
  return sameInvocation(a, b) && scopeMatches(nearestSection(a), nearestSection(b));
}

function matchingDestination(
  before: StructuralOccurrence,
  after: StructuralOccurrence,
  destination?: string | null,
): boolean {
  if (!sameInstance(before, after) || before.route !== after.route || !after.route) return false;
  const needsConfirmedRender = destination !== undefined || isConfirmedMarkup(before.context, before.markup);
  if (needsConfirmedRender && !isConfirmedMarkup(after.context, after.markup)) return false;
  const from = before.context.path;
  const to = after.context.path;
  if (!destination) {
    if (from === to) return false;
    if (after.context.chain.includes(from)) return true;
    // Implicit refactors can inline or move across siblings if both instances
    // are confirmed on the same route.
    return destination === undefined && isConfirmedMarkup(before.context, before.markup) &&
      isConfirmedMarkup(after.context, after.markup);
  }
  const reference = normalizeStructuralReference(destination);
  if (/^(?:(?:en|egen|separat|a|separate) )*(?:underkomponent|subcomponent|child component|komponent|component)$/.test(reference)) {
    return from !== to && after.context.chain.includes(from);
  }
  if (from !== to && referenceMatches(to, reference)) return true;
  return nearestSection(after).some((scope) => referenceMatches(scope, reference)) &&
    !nearestSection(before).some((scope) => referenceMatches(scope, reference));
}

const EMAIL = /[\w.%+-]+@[\w.-]+\.[a-z]{2,}/giu;
const PHONE = /(?:\+?\d[\s().-]*){7,15}/gu;
const STILL_IMAGE = uWordRegex("stillbild|foto(?:grafi)?|bild|photo|image");

function replacementPresent(target: StructuralTarget, before: StructuralSnapshot, after: StructuralSnapshot): boolean {
  const { element, route } = target;
  const request = target.edit.destination!;
  const scope = nearestSection(element);
  const itemsInScope = (snapshot: StructuralSnapshot) => (snapshot.contextsByRoute.get(route) ?? [])
    .flatMap((context) => context.markup.filter((item) => {
      if (!isConfirmedMarkup(context, item)) return false;
      if (scope.length) return scopeMatches([...item.regions, ...context.regions], scope);
      return context.chain.includes(element.context.path) && !item.section.length && !context.section.length;
    }).map((item) => ({
      imageSource: readConfirmedMarkupImageSource(context, item),
      text: readConfirmedMarkupText(context, item),
    })));
  const original = itemsInScope(before);
  const candidate = itemsInScope(after);
  type Item = (typeof candidate)[number];
  // Compare evidence at the old location. Contacts and images that were
  // already elsewhere in the page cannot fulfil the replacement.
  function addedEvidence(values: (item: Item) => string[]): string[] {
    const remaining = new Map<string, number>();
    for (const value of original.flatMap(values)) remaining.set(value, (remaining.get(value) ?? 0) + 1);
    return candidate.flatMap(values).filter((value) => {
      const count = remaining.get(value) ?? 0;
      if (!count) return true;
      remaining.set(value, count - 1);
      return false;
    });
  }
  const emails = request.match(EMAIL) ?? [];
  const phones = (request.match(PHONE) ?? []).map((phone) => phone.replace(/\D/g, ""));
  const expectEmail = emails.length > 0 || /(?:e-post|mejl|email|mailadress|mail address)/iu.test(request);
  const expectPhone = phones.length > 0 || /(?:telefon|phone)/iu.test(request);
  if (expectEmail || expectPhone) {
    const visibleEmail = addedEvidence(({ text }) => (text.match(EMAIL) ?? []).map((email) => email.toLowerCase()));
    const visiblePhone = addedEvidence(({ text }) => (text.match(PHONE) ?? []).map((phone) => phone.replace(/\D/g, "")));
    return (!expectEmail || (emails.length ? emails.every((email) => visibleEmail.includes(email.toLowerCase())) : visibleEmail.length > 0)) &&
      (!expectPhone || (phones.length ? phones.every((phone) => visiblePhone.includes(phone)) : visiblePhone.length > 0));
  }
  if (STILL_IMAGE.test(request)) {
    return addedEvidence(({ imageSource }) => imageSource ? [imageSource] : []).length > 0;
  }
  const reference = normalizeStructuralReference(request);
  return addedEvidence(({ text }) => referenceMatches(text, reference) ? [reference] : []).length > 0;
}

type ProjectFile = Pick<CodeFile, "path" | "content">;

function containsMarkup(parent: StructuralOccurrence["markup"], child: StructuralOccurrence["markup"]): boolean {
  return parent.start < child.start && parent.end > child.end;
}

function physicsBelongsToScene(canvas: StructuralOccurrence, physics: StructuralOccurrence): boolean {
  if (canvas.context === physics.context) {
    return containsMarkup(canvas.markup, physics.markup) || containsMarkup(physics.markup, canvas.markup);
  }
  for (let edge = physics.context.incoming; edge; edge = edge.context.incoming) {
    if (edge.context === canvas.context) return containsMarkup(canvas.markup, edge.markup);
  }
  return false;
}

function assessStructuralChanges(
  before: StructuralSnapshot,
  after: StructuralSnapshot,
  edits: readonly CustomerStructuralEdit[],
): { dropped: StructuralOccurrence[]; unresolved: number } {
  const targets = edits.map((edit) => resolveTarget(before, edit));
  const completed = new Set<StructuralTarget>();
  const matched = new Set<StructuralOccurrence>();
  const stillPresent = new Set<StructuralOccurrence>();

  for (const old of before.occurrences) {
    const matchingPath = after.occurrences.filter((next) =>
      sameFileLocation(old, next) && !matched.has(next));
    const peers = before.occurrences.filter((other) => sameFileLocation(old, other));
    const target = targets.find((entry) => entry?.element === old);
    const inPlace = matchingPath.find((next) => sameInstance(old, next) &&
      (peers.filter((peer) => sameInstance(peer, old)).length === 1 ||
        (sameInvocation(old, next) && (!nearestSection(old).length ||
          scopeMatches(nearestSection(old), nearestSection(next))))));
    if (!inPlace || (target?.edit.action === "move" &&
        matchingDestination(old, inPlace, target.edit.destination))) continue;
    matched.add(inPlace);
    stillPresent.add(old);
  }

  // Match exact instances first so a changed source cannot claim another
  // unchanged video. A content edit in a shared file needs a unique location.
  for (const old of before.occurrences) {
    if (stillPresent.has(old) || targets.some((entry) => entry?.element === old)) continue;
    const peers = before.occurrences.filter((peer) => sameFileLocation(old, peer));
    const matchingPath = after.occurrences.filter((next) => sameFileLocation(old, next) && !matched.has(next));
    const matchingSection = matchingPath.filter((next) => sameSectionInvocation(old, next));
    const replacement = peers.length === 1 && matchingPath.length === 1 ? matchingPath[0] :
      matchingSection.length === 1 && peers.filter((peer) => sameSectionInvocation(old, peer)).length === 1
        ? matchingSection[0] : undefined;
    if (!replacement) continue;
    matched.add(replacement);
    stillPresent.add(old);
  }

  const dropped: StructuralOccurrence[] = [];
  for (const old of before.occurrences) {
    if (stillPresent.has(old)) continue;
    const target = targets.find((entry) => entry?.element === old);
    if (target?.edit.action === "move" || !target) {
      const moved = after.occurrences.find((next) => !matched.has(next) &&
        matchingDestination(old, next, target?.edit.destination));
      if (moved) {
        matched.add(moved);
        if (target) completed.add(target);
        continue;
      }
    }
    if (target?.edit.action === "remove" || (target?.edit.action === "replace" &&
        replacementPresent(target, before, after))) {
      // The exact instance still appearing elsewhere on this route is
      // relocation. Keep its receipt pending for a remove or replace order.
      const survives = after.occurrences.some((next) => !matched.has(next) && sameInstance(old, next) &&
        next.route === target.route);
      if (!survives) {
        completed.add(target);
        continue;
      }
    }
    dropped.push(old);
  }
  // A verified scene removal or replacement may remove its own physics.
  const belongsToCompletedScene = (element: StructuralOccurrence) => element.kind === "rapier-physics" &&
    [...completed].some(({ edit, element: canvas }) => edit.kind === "visual-3d" &&
      edit.action !== "move" && physicsBelongsToScene(canvas, element));
  return { dropped: dropped.filter((element) => !belongsToCompletedScene(element)), unresolved: edits.length - completed.size };
}

/** A named move needs equivalent JSX on the same route and a real render edge. */
export function detectDroppedElements(
  previousFiles: readonly ProjectFile[],
  newFiles: readonly ProjectFile[],
  edits: readonly CustomerStructuralEdit[] = [],
): DroppedElementWarning[] {
  const previous = new Map(previousFiles.map((file) => [file.path, file]));
  const emitted = new Map(newFiles.filter((file) => file.content !== previous.get(file.path)?.content)
    .map((file) => [file.path, file]));
  if (!emitted.size) return [];
  const cache = new Map();
  const before = buildStructuralSnapshot(previousFiles, cache);
  const rejected = new Map<string, StructuralElement[]>();
  for (;;) {
    const merged = new Map(previous);
    for (const [path, file] of emitted) merged.set(path, file);
    const after = buildStructuralSnapshot([...merged.values()], cache);
    const { dropped } = assessStructuralChanges(before, after, edits);
    const failed = new Map<string, StructuralElement[]>();
    for (const { context, kind, label } of dropped) {
      // An omitted component file can still disappear when its JSX invocation
      // is removed. Revert the changed ancestor that lost that render edge.
      const source = [...context.chain].reverse().find((path) => emitted.has(path));
      if (source) {
        const elements = failed.get(source) ?? [];
        elements.push({ kind, label });
        failed.set(source, elements);
      }
    }
    if (!failed.size) break;
    for (const [path, elements] of failed) {
      emitted.delete(path);
      rejected.set(path, elements);
    }
  }
  return [...rejected].map(([file, droppedElements]) => ({
    file,
    droppedElements,
    previousElements: before.occurrences.filter(({ context }) => context.path === file).map(({ kind, label }) => ({ kind, label })),
  }));
}

export function countUnfulfilledStructuralEdits(
  previousFiles: readonly ProjectFile[],
  finalFiles: readonly ProjectFile[],
  edits: readonly CustomerStructuralEdit[],
): number {
  if (!edits.length) return 0;
  const cache = new Map();
  return assessStructuralChanges(buildStructuralSnapshot(previousFiles, cache), buildStructuralSnapshot(finalFiles, cache), edits).unresolved;
}
