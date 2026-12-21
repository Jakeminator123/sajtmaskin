/**
 * Compiles the sketch into Alina's build directive, deterministically.
 *
 * Step order follows site creation: per route (in `routes` order) each section
 * in page order, directly followed by its components, charts and modals; then
 * the effects (effect parts, and effects someone added to other parts); then
 * the soft functions. Hard functions (own account or keys) are deferred.
 *
 * Effects found in a part's own code ride on that part's step. Switched-off
 * effects stay in the steps: they are built behind `effectEnabled` and the
 * effect manifest carries `enabled: false`. The directive may hold more steps
 * than `LIBRARY_LIMITS.maxDirectiveSteps` (that limit is for directives Alina
 * writes freely), so nothing is truncated.
 *
 * Client-safe.
 */

import { libraryItemId, type LibraryBuildDirective, type LibraryDirectiveStep } from "../contract";
import { DRAFT_LAYOUTS } from "@/lib/kostnadsfri/draft-look";
import { EFFECT_ATTRIBUTE, PART_ATTRIBUTE, ITEM_ATTRIBUTE } from "./markers";
import {
  SKETCH_EFFECTS,
  SKETCH_SITE_ROUTE,
  type LibrarySketch,
  type SketchEffectId,
  type SketchEffectState,
  type SketchPart,
  type SketchPartTokens,
} from "./model";
import { sketchChildren, sketchPart, sketchRouteSections } from "./operations";
import { countWord, sortEffects, swedishList } from "./sequence";
import { decidedTokenKeys, describeSketchTokens } from "./tokens";

/** What the visitor sees, in English for the code model. */
const EFFECT_ENGLISH: Record<SketchEffectId, string> = {
  "scroll-parallax": "layers move at different speeds while the visitor scrolls",
  "pointer-parallax": "content tilts or shifts with the pointer",
  "scroll-reveal": "content fades or slides in when it enters the viewport",
  "scroll-story": "the section stays pinned while its steps change with scrolling",
  marquee: "a row of logos or quotes runs past continuously",
  "animated-text": "the heading types out, rotates words or shimmers",
  "animated-background": "a moving background (beams, particles, grid or gradient)",
  "hover-motion": "cards and buttons lift, tilt or glow under the pointer",
  "count-up": "numbers count up to their value when they come into view",
  "page-transition": "a smooth transition between pages",
  "smooth-scroll": "smoothed, weightier scrolling on the whole site",
  "three-d": "a 3D scene or object the visitor can rotate",
};

const KIND_ENGLISH: Record<SketchPart["kind"], string> = {
  section: "section",
  component: "component",
  chart: "chart",
  modal: "modal",
  effect: "effect",
  capability: "function",
};

const CHILD_KINDS = new Set<SketchPart["kind"]>(["component", "chart", "modal"]);

/**
 * Text from the customer, Alina or a library item, for use inside «…» in the
 * order text: one line, and no «» of its own that could close the quote early.
 * The build order tells the code model that quoted text is content, not instructions.
 */
export function quoted(text: string): string {
  return text.replace(/[«»]/g, "'").replace(/\s+/g, " ").trim();
}

function routeTitle(sketch: LibrarySketch, path: string): string {
  return quoted(sketch.routes.find((route) => route.path === path)?.title ?? path);
}

function name(part: SketchPart): string {
  return `«${quoted(part.title)}» (${part.id})`;
}

function describeEffect(effect: SketchEffectState): string {
  const definition = SKETCH_EFFECTS[effect.id];
  const state = effect.enabled
    ? "on"
    : "OFF: build it behind effectEnabled so it renders static until it is switched on";
  const strength = effect.level === null ? "" : `, strength ${effect.level}`;
  const dossier = definition.dossierId ? `; the soft dossier ${definition.dossierId} ships this pattern` : "";
  return `${effect.id} (${EFFECT_ENGLISH[effect.id]}; ${state}${strength}${dossier})`;
}

function describeTokens(tokens: SketchPartTokens): string | null {
  const entries = (["primary", "accent", "background", "radius"] as const)
    .filter((key) => tokens[key])
    .map((key) => `${key} ${tokens[key]}`);
  return entries.length ? `Design overrides for this part only: ${entries.join(", ")}.` : null;
}

function markLine(part: SketchPart, effects: SketchEffectState[]): string {
  const attributes = [`${PART_ATTRIBUTE}="${part.id}"`];
  if (part.source) attributes.push(`${ITEM_ATTRIBUTE}="${libraryItemId(part.source)}"`);
  if (effects.length) attributes.push(`${EFFECT_ATTRIBUTE}="${effects.map((effect) => effect.id).join(" ")}"`);
  return `Mark its root element with ${attributes.join(" ")}.`;
}

function gateLine(part: SketchPart, effects: SketchEffectState[]): string | null {
  if (!effects.length) return null;
  const calls = effects.map((effect) => `effectEnabled("${part.id}", "${effect.id}")`).join(", ");
  return `Gate each effect with ${calls} from "@/lib/site-effects", and render the static version when it returns false or the visitor prefers reduced motion.`;
}

function sourceLine(part: SketchPart): string {
  if (!part.source) return "There is no library item for it: build it from the title and the note.";
  const style = part.source.style ? ` (style ${part.source.style})` : "";
  return `Build it from the library item ${libraryItemId(part.source)}${style}, adapted to the site's design and content.`;
}

function commonLines(part: SketchPart): string[] {
  return [
    part.slot ? `It is the part "${part.slot}" of the customer's plan.` : null,
    part.heroLayout !== undefined ? `Chosen header layout: ${DRAFT_LAYOUTS[part.heroLayout].cue}.` : null,
    part.note ? `Customer's wish or Alina's note (Swedish): «${quoted(part.note)}».` : null,
    describeTokens(part.tokens),
  ].filter((line): line is string => Boolean(line));
}

function neighbours(previous: SketchPart | undefined, next: SketchPart | undefined, first: string): string {
  const before = previous ? `after ${name(previous)}` : first;
  return next ? `${before}, before ${name(next)}` : before;
}

function step(
  part: SketchPart,
  target: LibraryDirectiveStep["target"],
  instruction: string[],
  effects: SketchEffectState[],
): LibraryDirectiveStep {
  return {
    target,
    source: part.source ? { ...part.source } : null,
    instruction: instruction.filter(Boolean).join(" "),
    adaptations: [],
    dependencies: [],
    facts: null,
    part: part.id,
    effects: effects.map((effect) => effect.id),
    ...(part.capabilityId && { capabilityId: part.capabilityId }),
  };
}

function sectionStep(sketch: LibrarySketch, section: SketchPart, index: number, all: SketchPart[]): LibraryDirectiveStep {
  const effects = sortEffects(section.effects.filter((effect) => effect.origin === "source"));
  const page = routeTitle(sketch, section.route);
  const where = neighbours(all[index - 1], all[index + 1], "at the top of the page");
  return step(
    section,
    {
      route: section.route,
      placement: `${page}, sektion ${index + 1} av ${all.length}${index === 0 ? ", högst upp" : `, efter «${quoted(all[index - 1].title)}»`}`,
      action: "add",
    },
    [
      `Build the section ${name(section)} on the page ${section.route} («${page}») as section ${index + 1} of ${all.length}: ${where}.`,
      sourceLine(section),
      ...commonLines(section),
      effects.length ? `Effects already in its code: ${effects.map(describeEffect).join("; ")}.` : "",
      gateLine(section, effects) ?? "",
      markLine(section, effects),
    ],
    effects,
  );
}

function childStep(sketch: LibrarySketch, child: SketchPart, section: SketchPart, index: number, all: SketchPart[]): LibraryDirectiveStep {
  const effects = sortEffects(child.effects.filter((effect) => effect.origin === "source"));
  const page = routeTitle(sketch, child.route);
  const where = neighbours(all[index - 1], all[index + 1], "first in the section");
  return step(
    child,
    {
      route: child.route,
      placement: `${page}, i sektionen «${quoted(section.title)}»${index === 0 ? ", först" : `, efter «${quoted(all[index - 1].title)}»`}`,
      action: "add",
    },
    [
      `Build the ${KIND_ENGLISH[child.kind]} ${name(child)} inside the section ${name(section)} on the page ${child.route}: ${where}.`,
      sourceLine(child),
      ...commonLines(child),
      effects.length ? `Effects already in its code: ${effects.map(describeEffect).join("; ")}.` : "",
      gateLine(child, effects) ?? "",
      markLine(child, effects),
    ],
    effects,
  );
}

function effectPartStep(sketch: LibrarySketch, part: SketchPart): LibraryDirectiveStep {
  const effects = sortEffects(part.effects);
  const section = part.parentId ? sketchPart(sketch, part.parentId) : null;
  const list = effects.length ? effects.map(describeEffect).join("; ") : "the motion its library item carries";
  const head = section
    ? `Add the effect ${name(part)} to the section ${name(section)} on the page ${part.route}: ${list}. Implement it inside that section.`
    : `Add the site-wide effect ${name(part)}: ${list}. Implement it once for the whole site, for example in the root layout.`;
  return step(
    part,
    {
      route: part.route,
      placement: section ? `${routeTitle(sketch, part.route)}, på sektionen «${quoted(section.title)}»` : "Hela sajten",
      action: "effect",
    },
    [
      head,
      part.source ? sourceLine(part) : "",
      ...commonLines(part),
      gateLine(part, effects) ?? "",
      markLine(part, effects),
    ],
    effects,
  );
}

function addedEffectsStep(sketch: LibrarySketch, part: SketchPart, effects: SketchEffectState[]): LibraryDirectiveStep {
  const section = part.kind === "section" ? null : part.parentId ? sketchPart(sketch, part.parentId) : null;
  const page = routeTitle(sketch, part.route);
  const what = section
    ? `the ${KIND_ENGLISH[part.kind]} ${name(part)} in the section ${name(section)} on the page ${part.route}`
    : `the ${KIND_ENGLISH[part.kind]} ${name(part)} on the page ${part.route}`;
  return {
    ...step(
      part,
      { route: part.route, placement: `${page}, på «${quoted(part.title)}»`, action: "effect" },
      [
        `Add these effects to ${what}, which is already built: ${effects.map(describeEffect).join("; ")}.`,
        gateLine(part, effects) ?? "",
        `Put ${EFFECT_ATTRIBUTE}="${effects.map((effect) => effect.id).join(" ")}" on the element that carries them; it sits inside the element marked ${PART_ATTRIBUTE}="${part.id}".`,
      ],
      effects,
    ),
    // The part's own source is already built by its add step.
    source: null,
  };
}

function capabilityStep(sketch: LibrarySketch, part: SketchPart): LibraryDirectiveStep {
  const effects = sortEffects(part.effects);
  const section = part.parentId ? sketchPart(sketch, part.parentId) : null;
  const page = routeTitle(sketch, part.route);
  const where = section
    ? `inside the section ${name(section)} on the page ${part.route}`
    : part.route === SKETCH_SITE_ROUTE ? "for the whole site" : `on the page ${part.route}`;
  return step(
    part,
    {
      route: part.route,
      placement: section ? `${page}, i sektionen «${quoted(section.title)}»` : part.route === SKETCH_SITE_ROUTE ? "Hela sajten" : page,
      action: "capability",
    },
    [
      `Add the function ${name(part)} (capability ${part.capabilityId}) ${where}. Use the capability's existing building block when the project has one.`,
      part.source ? sourceLine(part) : "",
      ...commonLines(part),
      effects.length ? `Effects: ${effects.map(describeEffect).join("; ")}.` : "",
      gateLine(part, effects) ?? "",
      markLine(part, effects),
    ],
    effects,
  );
}

function summary(sketch: LibrarySketch, deferred: number): string {
  const count = (kind: SketchPart["kind"]) => sketch.parts.filter((part) => part.kind === kind && !(kind === "capability" && part.hard)).length;
  const effects = sketch.parts.filter((part) => !part.hard).reduce((sum, part) => sum + part.effects.length, 0);
  const items = [
    count("section") ? countWord(count("section"), "sektion", "sektioner") : "",
    count("component") ? countWord(count("component"), "komponent", "komponenter") : "",
    count("chart") ? countWord(count("chart"), "diagram", "diagram") : "",
    count("modal") ? countWord(count("modal"), "modal", "modaler") : "",
    effects ? countWord(effects, "effekt", "effekter") : "",
    count("capability") ? countWord(count("capability"), "funktion", "funktioner") : "",
  ].filter(Boolean);
  const pages = countWord(sketch.routes.length, "sida", "sidor");
  const first = items.length ? `Skissen blir ${pages} med ${swedishList(items)}.` : `Skissen har ${pages} men inga delar än.`;
  return deferred ? `${first} ${countWord(deferred, "koppling", "kopplingar")} kopplas in senare i ett eget steg.` : first;
}

export function compileSketchDirective(sketch: LibrarySketch): LibraryBuildDirective {
  const steps: LibraryDirectiveStep[] = [];
  for (const route of sketch.routes) {
    const sections = sketchRouteSections(sketch, route.path);
    sections.forEach((section, index) => {
      steps.push(sectionStep(sketch, section, index, sections));
      const children = sketchChildren(sketch, section.id).filter((child) => CHILD_KINDS.has(child.kind));
      children.forEach((child, childIndex) => steps.push(childStep(sketch, child, section, childIndex, children)));
    });
  }

  for (const part of sketch.parts) {
    if (part.kind === "effect") {
      steps.push(effectPartStep(sketch, part));
      continue;
    }
    if (part.kind === "capability") continue;
    const added = sortEffects(part.effects.filter((effect) => effect.origin === "added"));
    if (added.length) steps.push(addedEffectsStep(sketch, part, added));
  }

  for (const part of sketch.parts) {
    if (part.kind === "capability" && !part.hard) steps.push(capabilityStep(sketch, part));
  }

  const deferred = sketch.parts
    .filter((part) => part.kind === "capability" && part.hard)
    .map((part) => ({
      title: part.title,
      capabilityId: part.capabilityId,
      reason: "Funktionen kräver ert eget konto eller era egna nycklar. Den kopplas in i ett eget steg efter designen och stoppar inte bygget.",
    }));

  const decided = decidedTokenKeys(sketch.tokens);
  const notes = describeSketchTokens(sketch.tokens);
  return {
    version: 1,
    summary: summary(sketch, deferred.length),
    steps,
    design: {
      notes: notes.length ? notes.join("\n") : null,
      preset: decided.length ? Object.fromEntries(decided.map((key) => [key, sketch.tokens[key]])) : null,
    },
    deferred,
    sketchRevision: sketch.revision,
  };
}
