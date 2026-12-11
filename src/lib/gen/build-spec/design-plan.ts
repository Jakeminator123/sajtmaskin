import { createHash } from "node:crypto";
import { detectFollowUpCapabilities } from "@/lib/builder/follow-up-capability-detection";
import {
  compositionOptionsSchema,
  designRouteSchema,
  type CustomerDesignDecision,
  type DesignComposition,
  type DesignPlan,
  readOpeningPhotoQuery,
  type OpeningImagePlan,
} from "@/lib/builder/design-plan";
import type { InitBuildChoicesMeta } from "@/lib/builder/init-build-choices";
import type { DesignReferenceAsset } from "../system-prompt";
import { imagesRemovedFrom, projectBookingChannels, proposesBooking } from "./design-exclusions";

type PlanContents = Omit<DesignPlan, "revision">;
const DEFAULT_VISITOR_ACTION = "Guide visitors to the main requested content or action";

function sealDesignPlan(contents: PlanContents): DesignPlan {
  const revision = createHash("sha256").update(JSON.stringify(contents)).digest("hex");
  return { revision, ...contents };
}

export function withOpeningImageSelection(
  plan: DesignPlan | undefined,
  selected: OpeningImagePlan["selected"],
): DesignPlan | undefined {
  const opening = plan?.imagery?.opening;
  if (!plan || !opening || JSON.stringify(opening.selected) === JSON.stringify(selected)) return plan;
  const { revision: _revision, ...contents } = plan;
  return sealDesignPlan({ ...contents, imagery: { opening: { ...opening, selected } } });
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value.trim().slice(0, 240) || null : null;
}

function briefSections(brief: Record<string, unknown> | null): string[] {
  if (!Array.isArray(brief?.pages)) return [];
  const homepage = brief.pages.find((page) => page?.path === "/");
  if (!Array.isArray(homepage?.sections)) return [];
  return homepage.sections
    .map((section: { heading?: string; type?: string } | null) => text(section?.heading) ?? text(section?.type))
    .filter((name: string | null): name is string => name !== null)
    .slice(0, 14);
}

function fallbackCompositions(
  primaryAction: string,
  sections: string[],
  hasImage: boolean,
  buildIntent?: "website" | "app",
): DesignComposition[] {
  const sectionOrder = sections.length ? sections : ["Opening", "Main content", "Primary action"];
  const contentOrder = sections.length >= 2 ? [sections[1], sections[0], ...sections.slice(2)] : sectionOrder;
  const actionNeed = primaryAction === DEFAULT_VISITOR_ACTION ? {} : {
    sectionNeeds: [{ section: "Primary action", visitorTask: primaryAction, route: "/", query: primaryAction }],
  };
  const options: DesignComposition[] = [
    {
      direction: "type-led",
      opening: "Lead with the strongest customer headline, arranged across an editorial grid.",
      primaryAction,
      visualRole: hasImage
        ? "Use type scale and spacing to carry the opening. Use imagery below as supporting material when available."
        : "Use type scale and spacing to carry the opening.",
      mobile: "Read in a single column beginning with headline, supporting sentence and primary action.",
      sectionOrder,
      rhythm: "A spacious opening followed by tighter, quieter reading sections.",
      signature: null,
      ...actionNeed,
    },
    {
      direction: "content-led",
      opening: "Bring one concrete piece of supplied content into the opening beside the headline.",
      primaryAction,
      visualRole: "Use labels and alignment to make the actual offering or information the focus.",
      mobile: "Keep the headline and action together, then show the most important content in a short list.",
      sectionOrder: contentOrder,
      rhythm: "Lead with specific content, then slow down for context.",
      signature: null,
      ...actionNeed,
    },
  ];
  if (hasImage) options.unshift({
    direction: "image-led",
    opening: "Lead with the relevant customer or brief image and a short adjacent headline.",
    primaryAction,
    visualRole: "Give the image a clear subject and enough uninterrupted space to establish the atmosphere.",
    mobile: "Keep the headline and action readable in normal document flow with a subject-aware image crop.",
    sectionOrder,
    rhythm: "An expansive image followed by compact information blocks.",
    signature: null,
    ...actionNeed,
  });
  if (buildIntent === "app") {
    const workspace = sections[0] ?? "Main workspace";
    options.unshift({
      direction: "content-led",
      opening: "Start with the task the user came to complete. Put its necessary state, content and controls in the first viewport.",
      primaryAction,
      visualRole: "Let labels, alignment and useful data define the hierarchy. Give the primary action one accent.",
      mobile: "Show current state and the main action first. Stack supporting groups and keep data and controls readable.",
      sectionOrder: sections.length ? sections : [workspace],
      rhythm: "Keep repeated task controls consistent and group secondary information near the task it informs.",
      signature: null,
      sectionNeeds: [{
        section: workspace, visitorTask: primaryAction, route: "/",
        query: "task workspace with status and primary action", media: "none", density: "compact", mobile: "stack",
      }],
    });
  }
  return options;
}

const HEADING = /(?<!\p{L})(?:rubrik\p{L}*|headings?|headlines?|h[1-6])(?!\p{L})/iu;
const BODY = /(?<!\p{L})(?:brödtext\p{L}*|löptext\p{L}*|body(?:\s+(?:copy|text))?)(?!\p{L})/iu;
const SHELL_SECTION = /(?<!\p{L})(?:sidfot\p{L}*|sidhuvud\p{L}*|footer|header|navbar)(?!\p{L})/iu;
const PAIRED_ROLES = new RegExp(
  `(?:(?:både|both)\\s+)?(?:${HEADING.source}\\s*(?:och|and|&)\\s*${BODY.source}|${BODY.source}\\s*(?:och|and|&)\\s*${HEADING.source})`, "iu",
);

function typographyRole(wording: string) {
  const heading = HEADING.test(wording);
  const body = BODY.test(wording);
  return heading && body ? "both" : heading ? "heading" : body ? "body" : null;
}

function retainFontRole(combined: CustomerDesignDecision, role: "heading" | "body"): CustomerDesignDecision {
  const target = role === "heading" ? HEADING : BODY;
  for (const wording of [combined.description, combined.evidence]) {
    // Shared value ("Garamond för både rubriker och brödtext"), or two
    // independent clauses ("Garamond for headings and Lora for body text").
    const shared = wording.replace(PAIRED_ROLES, pair => pair.match(target)![0]);
    if (shared.length <= 240 && typographyRole(shared) === role) return { ...combined, description: shared };
    const clause = wording.split(/[,;]|\s+(?:och|and)\s+/iu).find(part => typographyRole(part) === role);
    if (clause && clause.trim().length <= 240) return { ...combined, description: clause.trim() };
  }
  return { ...combined, description: `Keep the base version's ${role} font.` };
}

function compositionRequest(evidence: string) {
  const clauses = evidence.split(/[,;.!?]|\s+(?:men|but|och|and)\s+(?=(?:behåll|keep|preserve|ändra|byt|change|gör|make)\s)/iu);
  return clauses.map(clause => clause.trim()).find(clause => clause && !/^(?:behåll|keep|preserve|rör inte)\s/iu.test(clause)) ?? evidence;
}

function changesHomeComposition(decision: CustomerDesignDecision) {
  if (decision.aspect !== "composition" || decision.action !== "change" || !decision.direction ||
      (decision.route && decision.route !== "/")) return false;
  if (decision.section) return /^(?:(?:startsidans|sidans|the|homepage)\s+)?(?:öppning(?:en)?|opening|hero(?:[- ]?(?:section|sektion(?:en)?))?)$/iu.test(decision.section);
  // An absent provider field alone does not grant a page-wide redesign.
  // The actual quote must support changing the whole page or its opening
  // when the customer has explicitly restricted the order.
  const quote = compositionRequest(decision.evidence);
  if (SHELL_SECTION.test(quote)) return false;
  return !/(?<!\p{L})(?:bara|endast|enbart|only|just)(?!\p{L})/iu.test(quote) ||
    /(?:öppning\p{L}*|\b(?:opening|hero)\b|hela (?:startsidan|sidan|sajten)|(?:whole|entire) (?:home\s?page|page|site))/iu.test(quote);
}

const PRIMARY_ACTION = /(?:huvud(?:knapp|handling)\p{L}*|(?:primär\p{L}*|primary|main)[\s-]+(?:knapp\p{L}*|cta|button|action))/iu;
const ACTION_LABEL_CHANGE = /^\s*(?:(?:text|etikett|label|copy)\s+)?(?:(?:från|from)\s+([^.!?;]{1,160}?)\s+)?(?:till\s+|to\s+|(?:ska|skall|should)\s+(?:heta|lyda|say|read)\s+|:\s*)(.+)/iu;

function requestedPrimaryAction(decisions: readonly CustomerDesignDecision[], candidate: string | null, previous: string | null) {
  for (const decision of [...decisions].reverse()) {
    if (decision.action !== "change" || decision.aspect !== "section" || (decision.route && decision.route !== "/") ||
      SHELL_SECTION.test(decision.section ?? "")) continue;
    const main = PRIMARY_ACTION.exec(decision.evidence);
    if (!main) continue;
    const change = decision.evidence.slice(main.index + main[0].length).match(ACTION_LABEL_CHANGE);
    const target = change?.[2].trim();
    if (!target) continue;
    const quoted = target.match(/^[“”"«']([^“”"»']+)[“”"»']/u)?.[1];
    if (quoted) return text(quoted);
    if (candidate && target.toLowerCase().startsWith(candidate.toLowerCase()) &&
      /^(?:[.!?,;]|$)/u.test(target.slice(candidate.length).trimStart())) return candidate;
    const from = change?.[1]?.replace(/^[“”"«']|[“”"»']$/gu, "").trim();
    if (previous && from?.toLowerCase() === previous.toLowerCase()) {
      const label = target.split(/[.!?,;](?=\s|$)|\s+(?:och|and)\s+(?=(?:behåll|keep|ändra|change)\s)/iu)[0].trim();
      if (label && label.length <= 80) return label;
    }
  }
  return null;
}

export function reviseSavedPrimaryAction(plan: DesignPlan, label: string | null): DesignPlan {
  const { revision: _revision, ...contents } = plan;
  return sealDesignPlan({
    ...contents,
    origin: "customer",
    primaryAction: label,
    composition: plan.composition && { ...plan.composition, primaryAction: label ?? "Keep the action in the saved page, if any." },
    sectionDecisions: plan.sectionDecisions.filter(decision =>
      requestedPrimaryAction([decision], plan.primaryAction, null) !== plan.primaryAction),
  });
}

function mergeDecisions(
  prior: readonly CustomerDesignDecision[],
  current: readonly CustomerDesignDecision[],
): CustomerDesignDecision[] {
  const decisions = new Map<string, CustomerDesignDecision>();
  for (const supplied of [...prior, ...current]) {
    const quotedSection = supplied.aspect === "composition" && !supplied.section && compositionRequest(supplied.evidence).match(SHELL_SECTION)?.[0];
    const decision = quotedSection ? { ...supplied, section: quotedSection } : supplied;
    const scope = [decision.aspect, decision.route, decision.section?.toLowerCase()];
    const role = decision.aspect === "typography" ? typographyRole(decision.description) ?? typographyRole(decision.evidence) : null;
    if (role === "heading" || role === "body") {
      const jointKey = JSON.stringify([...scope, "both"]);
      const joint = decisions.get(jointKey);
      if (joint) {
        decisions.delete(jointKey);
        const remaining = role === "heading" ? "body" : "heading";
        decisions.set(JSON.stringify([...scope, remaining]), retainFontRole(joint, remaining));
      }
    }
    if (decision.aspect === "typography" && decision.action === "change" &&
        (role === "both" || (!role && /(?:hela (?:sajten|webbplatsen|sidan)|all (?:text|type)|site[- ]wide)/iu.test(decision.evidence)))) {
      for (const previousRole of ["heading", "body", "both"]) decisions.delete(JSON.stringify([...scope, previousRole]));
    }
    const key = JSON.stringify([...scope, role]);
    const previous = decisions.get(key);
    if (previous?.action === "remove" && decision.action === "preserve") continue;
    decisions.delete(key);
    decisions.set(key, decision);
  }
  return [...decisions.values()].slice(-12);
}

type CompositionConstraints = {
  decisions: readonly CustomerDesignDecision[];
  exclusions: readonly string[];
  imageExcluded: boolean;
};

function excludedSection(section: string, route: string | null | undefined, decisions: readonly CustomerDesignDecision[]) {
  return decisions.some((decision) => decision.aspect === "section" && decision.action === "remove" &&
    (decision.route === null || decision.route === (route ?? "/")) &&
    decision.section?.toLowerCase() === section.toLowerCase());
}

function proposesExcludedCapability(copy: string, exclusions: readonly string[]) {
  const otherExclusions = exclusions.filter((id) => id !== "booking");
  return (exclusions.includes("booking") && proposesBooking(copy)) ||
    (otherExclusions.length > 0 && detectFollowUpCapabilities(copy, { mode: "init" }).capabilityIds
      .some((id) => otherExclusions.includes(id)));
}

function projectComposition(option: DesignComposition, fallback: DesignComposition, constraints: CompositionConstraints): DesignComposition {
  const { decisions, exclusions, imageExcluded } = constraints;
  const excludeBooking = exclusions.includes("booking");
  const allowed = (copy: string) => !proposesExcludedCapability(copy, exclusions);
  const project = (copy: string) => excludeBooking ? projectBookingChannels(copy) : copy;
  const result = { ...option };
  for (const field of ["opening", "primaryAction", "visualRole", "mobile", "rhythm"] as const) {
    const copy = project(option[field]);
    result[field] = allowed(copy) ? copy : fallback[field];
  }
  for (const field of ["signature", "motif", "typographicContrast", "paletteRoles"] as const) {
    if (typeof option[field] !== "string") continue;
    const copy = project(option[field]);
    result[field] = allowed(copy) ? copy : null;
  }
  if (result.typographicContrast && decisions.some(({ aspect }) => aspect === "typography")) result.typographicContrast = null;
  if (result.paletteRoles && decisions.some(({ aspect }) => aspect === "palette")) result.paletteRoles = null;
  const sections = option.sectionOrder.filter((section) => allowed(section) && !excludedSection(section, "/", decisions));
  result.sectionOrder = sections.length ? sections : fallback.sectionOrder;
  if (option.sectionNeeds) {
    result.sectionNeeds = option.sectionNeeds.flatMap((need) => {
      if (excludedSection(need.section, need.route, decisions)) return [];
      const needsPhoto = need.material === "photo" || (!need.material && need.media && need.media !== "none");
      const route = need.route ?? "/";
      const opening = /^(?:hero|opening|öppning(?:en)?|första skärmen)(?:\b|$)/iu.test(need.section);
      const imageryChoice = needsPhoto && decisions.findLast((decision) => decision.aspect === "imagery" &&
        decision.action !== "preserve" && (decision.route === null || decision.route === route) &&
        (!decision.section || decision.section.toLowerCase() === need.section.toLowerCase()));
      if (needsPhoto && ((imageryChoice && imageryChoice.action === "remove") || (imageExcluded && opening && route === "/"))) return [];
      const projected = { ...need, section: project(need.section), visitorTask: project(need.visitorTask), query: project(need.query) };
      if (need.interaction) projected.interaction = project(need.interaction);
      return [projected.section, projected.visitorTask, projected.query, projected.interaction]
        .every((copy) => !copy || allowed(copy)) ? [projected] : [];
    });
  }
  return result;
}

export function resolveBuildDesignPlan(input: {
  brief: Record<string, unknown> | null;
  priorPlan?: DesignPlan | null;
  decisions: readonly CustomerDesignDecision[];
  excludedCapabilities: string[];
  initChoices?: InitBuildChoicesMeta;
  assets?: DesignReferenceAsset[];
  routes: string[];
  mode: "init" | "followUp";
  considerCompositions: boolean;
  buildIntent?: "website" | "app";
  clearRedesign?: boolean;
}): DesignPlan | undefined {
  const prior = input.priorPlan;
  const exclusions = [...new Set(input.excludedCapabilities)]
    .filter((capability) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(capability))
    .sort()
    .slice(0, 64);
  const excludeBooking = exclusions.includes("booking");
  const merged = mergeDecisions(prior?.sectionDecisions ?? [], input.decisions)
    .filter((decision) => !excludeBooking || decision.action === "remove" || !proposesBooking(decision.description));
  const heroImageDecision = merged.findLast((decision) => decision.aspect === "imagery" &&
    decision.action !== "preserve" && (!decision.route || decision.route === "/") &&
    !!decision.section && /^(?:(?:startsidans|sidans|the|homepage)\s+)?(?:öppning(?:en)?|opening|huvudbild(?:en)?|hero(?:[- ]?(?:section|sektion(?:en)?|bild(?:en)?))?)$/iu.test(decision.section));
  const imageExcluded = input.initChoices?.heroChoice?.kind === "none" ||
    input.initChoices?.heroChoice?.kind === "video" || heroImageDecision?.action === "remove" || imagesRemovedFrom(merged, "/");
  const choice = input.initChoices?.heroChoice;
  const siteImagesRemoved = imagesRemovedFrom(merged, null);
  const decisions = imageExcluded
    ? merged.filter(decision => !(decision.direction === "image-led" && changesHomeComposition(decision)))
    : merged;
  const routes = input.routes.flatMap((route) => {
    const parsed = designRouteSchema.safeParse(route);
    return parsed.success ? [parsed.data] : [];
  }).slice(0, 10);
  const compositionChange = decisions.findLast((decision) => changesHomeComposition(decision) && input.decisions.includes(decision));
  const direction = compositionChange?.direction ?? decisions.findLast(changesHomeComposition)?.direction;

  const usable = (value: string | null) => {
    if (!value) return value;
    const copy = excludeBooking ? projectBookingChannels(value) : value;
    return proposesExcludedCapability(copy, exclusions) ? null : copy;
  };
  const constraints = { decisions, exclusions, imageExcluded };
  const inherit = input.mode === "followUp" && !input.considerCompositions && !input.clearRedesign;
  const alternatives = compositionOptionsSchema.safeParse(input.brief?.designCompositions);
  const provided = input.considerCompositions && alternatives.success ? alternatives.data : [];
  const optionAction = provided.map((option) => usable(option.primaryAction)).find((candidate) => candidate !== null);
  const briefAction = usable(text(input.brief?.primaryCallToAction));
  const orderedAction = usable(requestedPrimaryAction(input.decisions, briefAction, prior?.primaryAction ?? null));
  const primaryAction = orderedAction ?? (inherit && prior ? usable(prior.primaryAction) :
    briefAction ?? usable(prior?.primaryAction ?? null) ?? optionAction ?? null);
  const action = primaryAction ?? DEFAULT_VISITOR_ACTION;
  if (inherit) {
    const saved = prior?.composition;
    const sections = (saved?.sectionOrder ?? []).filter((section) =>
      !proposesExcludedCapability(section, exclusions) && !excludedSection(section, "/", decisions));
    const alternatives = fallbackCompositions(action, sections, !imageExcluded, input.buildIntent);
    const replaceImageOpening = imageExcluded && saved?.direction === "image-led";
    const targetDirection = direction ?? (replaceImageOpening ? "type-led" : saved?.direction);
    const fallback = alternatives.find((option) => option.direction === targetDirection);
    const inherited = replaceImageOpening ? fallback : saved;
    const composition = fallback && compositionChange
      ? { ...fallback, opening: compositionChange.description, sectionOrder: sections.length ? sections : fallback.sectionOrder }
      : inherited && fallback ? projectComposition({ ...inherited, primaryAction: primaryAction ?? inherited.primaryAction }, fallback, constraints) : null;
    const savedAssets = prior?.assets ?? [];
    const assets = siteImagesRemoved ? savedAssets.filter(asset => asset.kind === "figma") : savedAssets;
    const changedImage = input.decisions.some((decision) => decision === heroImageDecision && decision.action === "change");
    const imagery = imageExcluded ? undefined : choice?.kind === "image" || changedImage ? {
      opening: openingImagePlan(
        text(heroImageDecision?.description),
        choice?.kind === "image" ? { source: "customer-choice", url: choice.url } : undefined,
      ),
    } : prior?.imagery;
    if (prior && !input.decisions.length && primaryAction === prior.primaryAction && assets.length === savedAssets.length &&
        imagery === prior.imagery &&
        JSON.stringify(composition) === JSON.stringify(prior.composition) &&
        JSON.stringify(decisions) === JSON.stringify(prior.sectionDecisions) &&
        JSON.stringify(exclusions) === JSON.stringify(prior.excludedCapabilities)) return prior;
    return sealDesignPlan({
      origin: input.decisions.some(({ action }) => action === "change") ? "customer" : prior?.origin ?? "version",
      composition,
      sectionDecisions: decisions,
      excludedCapabilities: exclusions,
      site: prior?.site ?? null,
      primaryAction,
      routes,
      assets,
      ...(imagery && { imagery }),
    });
  }
  if (!input.considerCompositions && !input.brief && !prior && !decisions.length && !exclusions.length) return undefined;

  const customerAssets = (input.assets ?? []).slice(0, 6);
  const imagery = input.brief?.imagery as {
    needsImages?: unknown; suggestedSubjects?: unknown[]; openingPhotoQuery?: unknown;
  } | null | undefined;
  const subjects = Array.isArray(imagery?.suggestedSubjects) && imagery.needsImages === true
    ? imagery.suggestedSubjects.map(text).filter((value): value is string => value !== null).slice(0, 6)
    : [];
  const briefPhotoQuery = imagery?.needsImages === true ? readOpeningPhotoQuery(imagery.openingPhotoQuery) : null;
  const assets = [
    ...customerAssets.flatMap(({ kind, label, url, purpose }) => {
      const name = text(label);
      const intendedUse = text(purpose);
      return name ? [{ kind, label: name, ...(url && { url }), ...(intendedUse && { purpose: intendedUse }) }] : [];
    }),
  ];
  const availableAssets = assets.length ? assets : (prior?.assets ?? []).filter(({ kind }) => kind !== "brief");
  const effectiveAssets = siteImagesRemoved ? availableAssets.filter(asset => asset.kind === "figma") : availableAssets;
  const uploads = effectiveAssets.filter(({ kind, url }) => kind === "image" && !!url);
  const homeUploads = uploads.filter(({ purpose, label, url }) =>
    /^(?:homepage[- ]hero|home[- ]hero|hero:\/|startsidans (?:hero|huvudbild))$/iu.test(purpose ?? "") ||
    (heroImageDecision?.action === "change" &&
      [url, label].some((identifier) => identifier && heroImageDecision.evidence.includes(identifier))));
  const requestedSubject = text(heroImageDecision?.description) ?? subjects[0] ?? null;
  const hasImage = homeUploads.length > 0 || choice?.kind === "image";
  const wantsImage = hasImage || !!requestedSubject || direction === "image-led";
  const sections = briefSections(input.brief).filter((section) =>
    !proposesExcludedCapability(section, exclusions) && !excludedSection(section, "/", decisions));
  const fallback = fallbackCompositions(action, sections, wantsImage && !imageExcluded, input.buildIntent);
  const typeOpening = fallback.find((option) => option.direction === "type-led")!;
  const pendingOpening = fallback.find((option) => option.direction === "image-led");
  if (pendingOpening && !hasImage) {
    pendingOpening.opening = typeOpening.opening;
    pendingOpening.visualRole = PENDING_OPENING_VISUAL_ROLE;
  }
  const unique = new Map<DesignComposition["direction"], DesignComposition>();
  for (const option of [...provided, ...fallback]) {
    if ((imageExcluded || !wantsImage) && option.direction === "image-led") continue;
    const baseline = fallback.find((item) => item.direction === option.direction) ?? fallback[0];
    if (!unique.has(option.direction)) unique.set(option.direction, projectComposition({ ...option, primaryAction: action }, baseline, constraints));
  }
  const explicitDirection = input.initChoices?.heroChoice?.kind === "image"
    ? "image-led"
    : direction === "image-led" && imageExcluded ? null : direction;
  const selected = explicitDirection ? unique.get(explicitDirection) : unique.values().next().value;
  const imageUrl = choice?.kind === "image" ? choice.url : homeUploads.length === 1 ? homeUploads[0].url : undefined;
  const customerPhoto = imageUrl && selected?.direction === "image-led"
    ? { source: choice?.kind === "image" ? "customer-choice" as const : "customer-upload" as const, url: imageUrl }
    : undefined;
  // The brief's English search serves a stock search for its requested
  // subject only, never a customer's own photo.
  const searchQuery = requestedSubject && !customerPhoto ? briefPhotoQuery : null;
  const opening = imageExcluded ? undefined : openingImagePlan(requestedSubject, customerPhoto, searchQuery);
  return sealDesignPlan({
    origin: explicitDirection || decisions.some(({ action }) => action === "change") ? "customer" : "model",
    composition: input.considerCompositions ? selected ?? null : null,
    sectionDecisions: decisions,
    excludedCapabilities: exclusions,
    site: text(input.brief?.brandName) ?? text(input.brief?.projectTitle) ?? prior?.site ?? null,
    primaryAction,
    routes,
    assets: effectiveAssets,
    ...(opening && { imagery: { opening } }),
  });
}

function openingImagePlan(
  requestedSubject: string | null,
  photo?: Pick<NonNullable<OpeningImagePlan["selected"]>, "source" | "url">,
  searchQuery?: string | null,
): OpeningImagePlan {
  return {
    route: "/",
    section: "hero",
    requestedSubject,
    ...(searchQuery && { searchQuery }),
    selected: photo ? {
      ...photo,
      desktop: { width: 1440, height: 900, position: "center" },
      mobile: { width: 375, height: 500, position: "center" },
    } : null,
    fallback: "graphic",
  };
}

/** The opening's photo slot when the build's AI image starts with the code (`OPENING_PHOTO_SLOT_INSTRUCTION`). */
export const OPENING_PHOTO_SLOT_URL = "/placeholder.svg?role=hero&width=1440&height=900&mobileWidth=375&mobileHeight=500";
/**
 * AIBILDSPILL: replaces the graphic fallback line when the build's opening
 * image is ordered with the code generation (`plansOpeningImagePrefetch`).
 * Without a slot the image was made and thrown away (`opening_image_unused`).
 * The prefetch starts only when the system prompt carries this exact text.
 */
export const OPENING_PHOTO_SLOT_INSTRUCTION = `The opening's requestedSubject gets a photo after generation, so the opening has a photo slot instead of its graphic fallback. Put exactly one image with the literal src "${OPENING_PHOTO_SLOT_URL}" in a sibling <figure data-stock-photo-frame> next to or behind the homepage heading, keep the photo box landscape, and draw no illustration or SVG artwork in its place. The server fills the slot with that subject, or replaces it with a quiet panel when no image is available.`;
/** An image-led fallback composition's role while its opening photo is not yet chosen. */
const PENDING_OPENING_VISUAL_ROLE = "A photo may lead after the requested subject is matched and the source is available. Use a graphic opening with the same headline and action if no match is available.";
/** The photo slot's composition role, in place of `PENDING_OPENING_VISUAL_ROLE`'s graphic opening. */
const OPENING_PHOTO_SLOT_VISUAL_ROLE = "The requested subject's photo leads the opening from its photo slot, beside the same headline and action.";
/**
 * FOTO: the campaign's first build when the draft has photographs. The draft's
 * hero photograph is a file in the project and the opening's bound source,
 * so the plan names it in place of the graphic fallback.
 */
export const DRAFT_OPENING_PHOTO_INSTRUCTION = "The opening's photograph is the draft's hero photograph, an image file in this project: use the src and alt that the first build's context gives for the hero as the opening's bound source, beside or behind the homepage heading, in place of the opening's requestedSubject and its graphic or typographic fallback. Draw no illustration or SVG artwork in its place.";
/** The draft photo's composition role, in place of `PENDING_OPENING_VISUAL_ROLE`'s graphic opening. */
const DRAFT_OPENING_PHOTO_VISUAL_ROLE = "The draft's hero photograph leads the opening, beside or behind the same headline and action.";

export function formatVersionDesignPlan(
  plan: DesignPlan | undefined,
  input: {
    inherit: boolean;
    currentDecisions: readonly CustomerDesignDecision[];
    /** The build's AI image fills the opening (`plansOpeningImagePrefetch`). Absent: the prompt as before. */
    openingPhotoSlot?: boolean;
    /**
     * The campaign draft's hero photograph fills the opening (FOTO). Wins over
     * `openingPhotoSlot`, which the caller then leaves off. Absent: the prompt as before.
     */
    draftOpeningPhoto?: boolean;
  },
): string | undefined {
  if (!plan) return undefined;
  const { sectionDecisions, ...design } = plan;
  // The stock-photo search is the image phase's input, not a codegen instruction.
  if (design.imagery?.opening.searchQuery) {
    const { searchQuery: _searchQuery, ...opening } = design.imagery.opening;
    design.imagery = { ...design.imagery, opening };
  }
  // The company's own opening picture comes first: then the plan binds that one, as before.
  const draftPhoto = input.draftOpeningPhoto === true && !input.inherit && !plan.imagery?.opening.selected;
  const photoSlot = !draftPhoto && input.openingPhotoSlot === true && !!plan.imagery?.opening.requestedSubject;
  // The slot replaces the pending composition's graphic opening too, so the plan does not contradict it.
  if ((photoSlot || draftPhoto) && design.composition?.visualRole === PENDING_OPENING_VISUAL_ROLE) {
    design.composition = {
      ...design.composition,
      visualRole: draftPhoto ? DRAFT_OPENING_PHOTO_VISUAL_ROLE : OPENING_PHOTO_SLOT_VISUAL_ROLE,
    };
  }
  // The saved evidence is the original quote. It can cover two roles even
  // after one was superseded. Only active instructions belong in codegen.
  const instruction = ({ evidence: _evidence, ...active }: CustomerDesignDecision) => active;
  return [
    "## Version-bound design plan",
    input.inherit
      ? "The base version's rendered design and files govern every area outside this customer's order. Keep their typography, palette, media, composition and section order. Use the existing page and stylesheet as the source, including for versions without a recorded composition."
      : "Explicit customer choices and the locked theme take priority. Preserve supplied facts, route and integration contracts, and the same main action across screen sizes.",
    ...(!input.inherit && plan.composition ? [
      "Use the selected composition for layout and visual treatment where the customer leaves choices open. Automatic scaffold variant cues and brief styling suggestions support that composition.",
      "Where the composition leaves treatment open, choose a focal motif, heading and body contrast, and background, text and accent roles suited to the first viewport and the visitor's task.",
      "Treat sectionNeeds as scoped design guidance. Use supplied content and available assets, size for text and touch, and support keyboard use and reduced motion. A local React component may use CSS, SVG illustrations, 2D Canvas or Web Audio when the task benefits. Keep browser APIs in a client component and start audio on user action. Follow existing component and dependency contracts.",
    ] : []),
    ...(draftPhoto ? [DRAFT_OPENING_PHOTO_INSTRUCTION]
      : photoSlot ? [OPENING_PHOTO_SLOT_INSTRUCTION]
      : !input.inherit && plan.imagery ? [
        "An imagery requestedSubject is an asset need. Use selected as the bound source when present. If the opening has no selected source, use its graphic or typographic fallback.",
      ] : []),
    "Keep every exclusion in this plan out of the site unless the customer explicitly asks to restore it.",
    JSON.stringify({ ...design, sectionDecisions: sectionDecisions.map(instruction), currentDecisions: sectionDecisions.filter((stored) =>
      input.currentDecisions.some((decision) => stored.evidence === decision.evidence && stored.description === decision.description &&
        stored.aspect === decision.aspect && stored.route === decision.route)).map(instruction) }, null, 2),
  ].join("\n");
}
