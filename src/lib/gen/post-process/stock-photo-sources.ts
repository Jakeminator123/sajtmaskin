import { parseCodeProject, replaceCodeProjectFileContent, type CodeFile } from "@/lib/gen/parser";
import { buildStructuralSnapshot, isConfirmedMarkup } from "@/lib/gen/context/structural-markup";
import ts from "typescript";
import { createTsxSourceFile } from "@/lib/gen/autofix/rules/import-binding-ast";
import type { OpeningImagePlan } from "@/lib/builder/design-plan";
import { fixNextImageImport } from "@/lib/gen/autofix/common-import-fixer";
import {
  collectJsxImageSources,
  type ImageLiteralSpan,
  type ImageResolvedAttribute,
  type ImageSlotContainer,
  type ImageSourceSpan,
  type StockPhotoCreditSpan,
} from "@/lib/utils/image-jsx-sources";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import {
  explicitStockPhotoChoices, readStockPhotoRole, requestedStockPhotoRoles, stockPhotoOrderClauses, STOCK_PHOTO_FALLBACK,
} from "./priority-stock-photo";
import { readExplicitUnsplashPhotoIds, trustedUnsplashUrl } from "./unsplash-stock-photos";
import type { StockPhotoCredit } from "./verified-stock-photos";
import type { PriorityPhotoBinding } from "./image-materializer";
import { homepagePhotoFiles, homepagePhotoScope } from "./homepage-photo-scope";
import {
  abutsHeading, findJsxNode, firstViewHasOwnVisual, headingIntroGap, INSERTED_OPENING_ATTRIBUTE, insertedOpeningFrame,
  isChildless, jsxAttributeValue, jsxTag, openingHeadingContainer, opensTextBlock,
} from "./opening-placement";

type LiteralEdit = { span: ImageLiteralSpan; value?: ImageResolvedAttribute["value"]; raw?: string };
type StockSlot = NonNullable<ImageSourceSpan["stockSlot"]>;
const JSX_FILE = /\.[jt]sx?$/i;

function rewrite(content: string, edits: LiteralEdit[]): string {
  for (const { span, value, raw } of edits.sort((a, b) => b.span.start - a.span.start)) {
    const literal = value === undefined ? "" : JSON.stringify(value);
    const insertion = raw ?? (span.attributeQuote ? `{${literal}}` : literal);
    content = content.slice(0, span.start) + insertion + content.slice(span.end);
  }
  return content;
}

function editJsx(
  content: string,
  editsFor: (
    file: { name: string; content: string },
    refs: ImageSourceSpan[],
    containers: ImageSlotContainer[],
    credits: StockPhotoCreditSpan[],
  ) => LiteralEdit[] | string,
  { includeContainers = false, includeCredits = false } = {},
): string {
  const includesImageMarkup = (source: string) => /<(?:img|Image)\b/.test(source) ||
    (includeCredits && source.includes("data-stock-photo-credit"));
  if (!includeContainers && !includesImageMarkup(content)) return content;
  const project = parseCodeProject(content);
  function edited(name: string, source: string) {
    const file = { name, content: source };
    const containers: ImageSlotContainer[] = [];
    const credits: StockPhotoCreditSpan[] = [];
    const refs = collectJsxImageSources(file, {
      includeStockSlots: true,
      containers: includeContainers ? containers : undefined,
      stockCredits: includeCredits ? credits : undefined,
    });
    const edits = editsFor(file, refs, containers, credits);
    return typeof edits === "string" ? edits : rewrite(source, edits);
  }
  if (!project.files.length) return edited("source.tsx", content);
  for (const file of project.files) {
    if (!JSX_FILE.test(file.path) || (!includeContainers && !includesImageMarkup(file.content))) continue;
    const next = edited(file.path, file.content);
    if (next !== file.content) content = replaceCodeProjectFileContent(content, file, next);
  }
  return content;
}

function savedPhotoUrls(name: string, content: string | undefined) {
  if (!content || !/<(?:img|Image)\b/.test(content)) return new Set<string>();
  const refs = collectJsxImageSources({ name, content });
  return new Set(refs.filter((ref) => !ref.legacyScalar).map((ref) => ref.url));
}

export function markDirectPriorityStockPhotos(
  content: string,
  previousFiles: readonly CodeFile[] = [],
  originalPrompt = "",
  openingImage?: OpeningImagePlan,
  homepageFiles = homepagePhotoScope(content, previousFiles),
  customerPhotoUrls: ReadonlySet<string> = new Set(),
) {
  const choices = explicitStockPhotoChoices(originalPrompt);
  const approved = openingImage?.selected;
  const newCustomerPhoto = approved && (approved.source === "customer-choice" || approved.source === "customer-upload");
  if (!content.includes("images.unsplash.com") && !content.includes("/placeholder.svg?") && !choices.length &&
      !newCustomerPhoto && !openingImage?.requestedSubject) return content;
  const previous = new Map(previousFiles.map((file) => [file.path, file.content]));
  return editJsx(content, ({ name }, refs) => {
    const isHome = !homepageFiles || homepageFiles.has(name.replace(/\\/g, "/"));
    let savedUrls: ReadonlySet<string> | undefined;
    return refs.flatMap((ref) => {
      const stock = ref.stockSlot;
      if (!stock) return [];
      const role = readStockPhotoRole(stock.role) ??
        ((stock.heroMedia || stock.priority) && !/(?:\blogo\b|\blogotyp\b|\bemblem\b|\bordmärke\b)/i.test(ref.alt) ? "hero" : undefined);
      const direct = trustedUnsplashUrl(ref.url, "images.unsplash.com");
      const referencedIds = readExplicitUnsplashPhotoIds(ref.url);
      const explicit = choices.find(({ id, role: target }) => (!role || !target || role === target) &&
        ((role !== "hero" && target !== "hero") || isHome) &&
        (ref.url === id || direct?.pathname === `/photo-${id}` || referencedIds.includes(id)));
      if (explicit) {
        const params = new URLSearchParams({ role: explicit.role ?? role ?? "gallery-lead", preferred: explicit.id });
        return [{ span: ref, value: `/placeholder.svg?${params}` }];
      }
      if (isHome && stock.heroMedia && ref.url === approved?.url) return [];
      if (isHome && newCustomerPhoto && role === "hero" && !stock.crop && !ref.url.startsWith("/placeholder.svg?")) {
        const params = new URLSearchParams({
          role,
          width: String(stock.width ?? approved.desktop.width), height: String(stock.height ?? approved.desktop.height),
          mobileWidth: String(approved.mobile.width), mobileHeight: String(approved.mobile.height),
        });
        return [{ span: ref, value: `/placeholder.svg?${params}` }];
      }
      const preservesPhoto = () => originalPrompt.includes(ref.url) || customerPhotoUrls.has(ref.url) ||
        (savedUrls ??= savedPhotoUrls(name, previous.get(name))).has(ref.url);
      if (isHome && role === "hero" && openingImage?.requestedSubject && !stock.crop &&
          !ref.url.startsWith("/placeholder.svg?") && !preservesPhoto()) {
        const params = new URLSearchParams({
          role, text: openingImage.requestedSubject, avoid: stock.avoid ?? "",
          width: String(stock.width ?? ""), height: String(stock.height ?? ""),
        });
        return [{ span: ref, value: `/placeholder.svg?${params}` }];
      }
      if (role && ref.url.startsWith("/placeholder.svg?") &&
          (readStockPhotoRole(stock.role) || (isHome && (openingImage || choices.some((choice) => choice.role === role))))) {
        const params = new URLSearchParams(ref.url.slice("/placeholder.svg?".length));
        if (params.get("role") === role) return [];
        params.set("role", role);
        return [{ span: ref, value: `/placeholder.svg?${params}` }];
      }
      // Supplied links and the matching saved slot bypass the stock-photo adapter.
      if (!role || !direct?.pathname.startsWith("/photo-") || preservesPhoto()) return [];
      const params = new URLSearchParams({
        role,
        source: direct.href,
        text: stock.subject ?? ref.alt,
        width: String(stock.width ?? direct.searchParams.get("w") ?? ""),
        height: String(stock.height ?? direct.searchParams.get("h") ?? ""),
        avoid: stock.avoid ?? "",
      });
      return [{ span: ref, value: `/placeholder.svg?${params}` }];
    });
  });
}

/** An explicit opening request can still be placed if the model only wrote
 * the text. Insert at the single unambiguous heading owned by the homepage,
 * unless that first view already shows its own image or illustration. A
 * photo the customer chose or uploaded is placed either way. */
export function ensureRequestedOpeningPhoto(
  content: string,
  openingImage: OpeningImagePlan | undefined,
  homepageFiles: ReadonlySet<string> | undefined,
  previousFiles: readonly CodeFile[] = [],
): string {
  if (!openingImage?.requestedSubject || !homepageFiles?.size) return content;
  const isHomeComponent = ({ path }: CodeFile) =>
    homepageFiles.has(path.replace(/\\/g, "/")) && /\.[jt]sx?$/.test(path);
  const projectFiles = parseCodeProject(content).files;
  const emitted = projectFiles.filter(isHomeComponent);
  if (!emitted.length) return content;
  const merged = new Map(
    [...previousFiles, ...projectFiles].map((file) => {
      const path = file.path.replace(/\\/g, "/");
      return [path, { ...file, path }];
    }),
  );
  // Resolve the JSX actually mounted on the homepage. Imports and other
  // exports in the same file cannot by themselves supply an opening image.
  const home = buildStructuralSnapshot([...merged.values()]).contextsByRoute.get("/") ?? [];
  const mountedByPath = new Map<string, Map<number, number>>();
  for (const context of home) {
    if (!homepageFiles.has(context.chain[0])) continue;
    const mounted = mountedByPath.get(context.path) ?? new Map<number, number>();
    for (const markup of context.markup) {
      if (isConfirmedMarkup(context, markup)) mounted.set(markup.end, (mounted.get(markup.end) ?? 0) + 1);
    }
    mountedByPath.set(context.path, mounted);
  }
  for (const [path, mounted] of mountedByPath) {
    const file = merged.get(path);
    if (!file || !mounted.size) continue;
    const refs = collectJsxImageSources({ name: file.path, content: file.content }, { includeStockSlots: true });
    if (refs.some(({ url, alt, stockSlot }) => {
      if (!stockSlot || !mounted.has(stockSlot.image.end)) return false;
      const priority = stockSlot.role === "hero" || stockSlot.heroMedia || stockSlot.priority ||
        stockSlot.crop?.startsWith("hero:") ||
        url.startsWith("/placeholder.svg?") && new URLSearchParams(url.slice("/placeholder.svg?".length)).get("role") === "hero";
      return priority && !/(?:\blogo\b|\blogotyp\b|\bemblem\b)/i.test(alt);
    })) return content;
  }
  const headings: Array<{ file: CodeFile; heading: ts.JsxElement; source: ts.SourceFile }> = [];
  for (const file of emitted) {
    const mounted = mountedByPath.get(file.path.replace(/\\/g, "/"));
    if (!mounted?.size) continue;
    const source = createTsxSourceFile(file.path, file.content);
    function visit(node: ts.Node) {
      if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === "h1" &&
          mounted?.get(node.end) === 1 &&
          (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
        headings.push({ file, heading: node, source });
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  if (headings.length !== 1) return content;
  const { file, heading, source } = headings[0];
  const customerPhoto = openingImage.selected?.source === "customer-choice" || openingImage.selected?.source === "customer-upload";
  if (!customerPhoto && firstViewHasOwnVisual({
    home, homepageFiles, files: merged, headingPath: file.path.replace(/\\/g, "/"),
    heading: { start: heading.getStart(source), end: heading.end },
    container: openingHeadingContainer(heading, source),
  })) return content;
  const { end } = heading;
  const params = new URLSearchParams({ role: "hero", text: openingImage.requestedSubject });
  // The requested subject is art direction for the search («Godkänt foto av …,
  // om företaget …»), not a description of the stock photo found. A mood photo
  // in an inserted frame is decorative.
  const alt = customerPhoto ? openingImage.requestedSubject : "";
  const markup = `<figure data-stock-photo-frame ${INSERTED_OPENING_ATTRIBUTE}><img src={${JSON.stringify(`/placeholder.svg?${params}`)}} alt={${JSON.stringify(alt)}} data-stock-photo-role="hero" /></figure>`;
  return replaceCodeProjectFileContent(content, file, file.content.slice(0, end) + markup + file.content.slice(end));
}

function isBoundPhotoSlot(slot: ImageSourceSpan["stockSlot"]) {
  return !!slot && (Boolean(readStockPhotoRole(slot.role)) || Boolean(slot.crop));
}

export function priorityPhotoUrls(file: { name: string; content: string }) {
  if (!/data-stock-photo-(?:crop|role)=/.test(file.content)) return [];
  return collectJsxImageSources(file, { includeStockSlots: true }).flatMap(({ url, stockSlot }) =>
    isBoundPhotoSlot(stockSlot) ? [url] : []);
}

// A quiet panel in the surrounding text color keeps the layout's photo area
// without a fixed dark color that ignores the site's palette.
const FALLBACK_GRAPHIC = `<div aria-hidden="true" data-stock-photo-fallback="graphic" style={{minHeight:"clamp(10rem, 26vw, 23rem)", width:"100%", backgroundColor:"color-mix(in srgb, currentColor 6%, transparent)", backgroundImage:"repeating-linear-gradient(135deg, color-mix(in srgb, currentColor 9%, transparent) 0 1px, transparent 1px 18px)"}} />`;
// Saved before 2026-12-09. Settled on the next finalize that emits the file.
const LEGACY_FALLBACK_GRAPHIC = `<div aria-hidden="true" data-stock-photo-fallback="graphic" style={{minHeight:"clamp(10rem, 26vw, 23rem)", width:"100%", backgroundColor:"#192724", backgroundImage:${JSON.stringify(`url("${STOCK_PHOTO_FALLBACK}")`)}, backgroundPosition:"center", backgroundSize:"cover"}} />`;
const withoutSpace = (value: string) => value.replace(/\s+/g, "");

/** Remove the node only where JSX children can lose it without changing syntax. */
function removableSpan(node: ts.Node | undefined, source: ts.SourceFile) {
  return node && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))
    ? { start: node.getStart(source), end: node.end } : undefined;
}

export function applyStockPhotoFallback(
  content: string,
  failedUrls?: ReadonlySet<string>,
  onReplaced?: (url: string) => void,
) {
  if (!content.includes(STOCK_PHOTO_FALLBACK) && (!failedUrls?.size || !/data-stock-photo-(?:crop|role)=/.test(content))) return content;
  return editJsx(content, (file, refs) => {
    const edits = new Map<number, LiteralEdit>();
    let source: ts.SourceFile | undefined;
    for (const { url, stockSlot } of refs) {
      if (!stockSlot || (url !== STOCK_PHOTO_FALLBACK && (!failedUrls?.has(url) || !isBoundPhotoSlot(stockSlot)))) continue;
      const { fallbackFrame, media } = stockSlot;
      const span = fallbackFrame ?? media;
      if (edits.has(span.start)) continue;
      onReplaced?.(url);
      // The title and action stay in the normal document flow. The replacement
      // needs no external image, Javascript, alt text or invented caption.
      const captions = fallbackFrame?.captions.map(({ start, end }) => file.content.slice(start, end)
        .replace(/^<figcaption\b/, "<div").replace(/<\/figcaption(?=\s*>$)/, "</div")).join("") ?? "";
      // An opening this phase inserted leaves no trace. A photo slot between
      // the heading and the intro keeps only its captions. Elsewhere the
      // layout keeps its area.
      source ??= createTsxSourceFile(file.name, file.content);
      const node = findJsxNode(source, span);
      const inserted = node && insertedOpeningFrame(node, source);
      const removed = node && removableSpan(inserted ?? headingIntroGap(node, source), source);
      if (removed) {
        edits.set(removed.start, { span: removed, raw: inserted ? "" : captions });
        continue;
      }
      edits.set(span.start, { span, raw: captions ? `<>${FALLBACK_GRAPHIC}${captions}</>` : FALLBACK_GRAPHIC });
    }
    return [...edits.values()];
  });
}

/** Saved fallback graphics: drop the ones between the heading and the intro,
 * and the old inserted openings right at `</h1>`, and give the remaining older
 * ones the current panel. A model that rebuilt the hero can carry the old dark
 * box along in its own markup to where the heading stood (campaign build 25);
 * that copy goes too when it opens a text block. */
export function settleOpeningFallbacks(content: string): string {
  if (!content.includes("data-stock-photo-fallback")) return content;
  const settle = (name: string, text: string) => {
    if (!text.includes("data-stock-photo-fallback")) return text;
    const source = createTsxSourceFile(name, text);
    const edits: LiteralEdit[] = [];
    function visit(node: ts.Node) {
      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) && jsxTag(node, source) === "div" &&
          jsxAttributeValue(node, "data-stock-photo-fallback") === "graphic") {
        if (!isChildless(node)) return;
        const markup = withoutSpace(node.getText(source));
        const current = markup === withoutSpace(FALLBACK_GRAPHIC);
        const legacy = markup === withoutSpace(LEGACY_FALLBACK_GRAPHIC);
        const darkCopy = !current && !legacy && markup.includes("192724");
        const residue = (legacy && abutsHeading(node, source)) || (darkCopy && opensTextBlock(node, source));
        const removed = removableSpan(headingIntroGap(node, source) ?? (residue ? node : undefined), source);
        if (removed) edits.push({ span: removed, raw: "" });
        else if (!current) edits.push({ span: { start: node.getStart(source), end: node.end }, raw: FALLBACK_GRAPHIC });
        return;
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    return rewrite(text, edits);
  };
  const project = parseCodeProject(content);
  if (!project.files.length) return settle("source.tsx", content);
  for (const file of project.files) {
    if (!JSX_FILE.test(file.path)) continue;
    const next = settle(file.path, file.content);
    if (next !== file.content) content = replaceCodeProjectFileContent(content, file, next);
  }
  return content;
}

// Keep the subject fixed across responsive layouts. Next's fill mode takes
// its dimensions from the enclosing photo frame when the frame is available.
export function bindPriorityPhotoCrops(
  content: string,
  bindings: PriorityPhotoBinding[],
  homepageFiles = homepagePhotoScope(content),
) {
  if (!bindings.length) return content;
  const byUrl = Map.groupBy(bindings, ({ url }) => url);
  return editJsx(content, ({ name, content: source }, refs) => {
    const path = name.replace(/\\/g, "/");
    const groups = new Map<number, { span: ImageLiteralSpan; isChild: boolean; styles: Set<string>; edits: Map<number, LiteralEdit> }>();
    for (const ref of refs) {
      const slot = ref.stockSlot;
      if (!slot || slot.crop) continue;
      const candidates = byUrl.get(ref.url)?.filter((item) =>
        (!item.file || item.file === path) && (!item.opening || !homepageFiles || homepageFiles.has(path)));
      const binding = candidates?.find(({ role }) => slot.role === role) ?? (candidates?.length === 1 ? candidates[0] : undefined);
      if (!binding || (slot.role && slot.role !== binding.role)) continue;
      const { width, height } = binding.desktop;
      const { width: mobileWidth, height: mobileHeight } = binding.mobile;
      const crop = [binding.role, binding.source, width, height, mobileWidth, mobileHeight].join(":");
      const selector = `[data-stock-photo-crop="${crop}"]`;
      const fill = slot.tag === "Image" && slot.fills;
      const box = fill ? (slot.fallbackFrame ? `[data-stock-photo-frame]:has(${selector})` : "") : selector;
      const cropStyle = `${selector}{object-fit:cover!important;object-position:center!important${fill ? "" : ";width:100%;height:auto"}}`;
      const boxStyle = box ? `${box}{aspect-ratio:${width}/${height}!important}@media(max-width:767px){${box}{aspect-ratio:${mobileWidth}/${mobileHeight}!important}}` : "";
      let group = groups.get(slot.media.start);
      if (!group) {
        group = { span: slot.media, isChild: slot.mediaIsChild, styles: new Set(), edits: new Map() };
        groups.set(slot.media.start, group);
      }
      group.styles.add(cropStyle + boxStyle);
      group.edits.set(slot.propsEnd, {
        span: { start: slot.propsEnd, end: slot.propsEnd },
        raw: ` data-stock-photo-crop=${JSON.stringify(crop)}${slot.tag === "Image" && !slot.unoptimized ? " unoptimized" : ""}`,
      });
      if (slot.unoptimized) group.edits.set(slot.unoptimized.start, { span: slot.unoptimized, raw: " unoptimized" });
      for (const span of slot.sourceSets) group.edits.set(span.start, { span, raw: `srcSet={${JSON.stringify(binding.url)}}` });
    }
    return [...groups.values()].map(({ span, isChild, styles, edits }) => {
      const markup = rewrite(source.slice(span.start, span.end), [...edits.values()].map((edit) => ({
        ...edit,
        span: { start: edit.span.start - span.start, end: edit.span.end - span.start },
      })));
      const styled = `${markup}<style data-stock-photo-crop-style>{${JSON.stringify([...styles].join(""))}}</style>`;
      return { span, raw: isChild ? styled : `<>${styled}</>` };
    });
  });
}

export function materializedOpeningImage(
  files: ReadonlyArray<{ path: string; content: string }>,
  opening?: OpeningImagePlan,
): OpeningImagePlan["selected"] {
  if (!opening) return null;
  const homepageFiles = homepagePhotoFiles(files);
  const selections = new Map<string, NonNullable<OpeningImagePlan["selected"]>>();
  for (const { path, content } of files) {
    if (!homepageFiles.has(path.replace(/\\/g, "/")) || !JSX_FILE.test(path) ||
        (!content.includes("data-stock-photo-crop") && !content.includes(opening.selected?.url ?? "\0"))) continue;
    const refs = collectJsxImageSources({ name: path, content }, { includeStockSlots: true });
    for (const { url, stockSlot } of refs) {
      const [role, source, width, height, mobileWidth, mobileHeight] = stockSlot?.crop?.split(":") ?? [];
      if (role === "hero" && (source === "customer-choice" || source === "customer-upload" || source === "unsplash" || source === "open-photo") &&
          /^https:\/\/[^\s<>"`\\]+$/u.test(url) && [width, height, mobileWidth, mobileHeight].every((n) => /^[1-9]\d{0,3}$/.test(n) && Number(n) <= 4096)) {
        selections.set(url, {
          source,
          url,
          desktop: { width: Number(width), height: Number(height), position: "center" },
          mobile: { width: Number(mobileWidth), height: Number(mobileHeight), position: "center" },
        });
      } else if (opening.selected?.url === url && (stockSlot?.role === "hero" || stockSlot?.heroMedia || stockSlot?.priority)) {
        selections.set(url, opening.selected);
      }
    }
  }
  return selections.size === 1 ? selections.values().next().value ?? null : null;
}

function creditMarkup(tag: "figcaption" | "span", source: string, credit: StockPhotoCredit): string {
  const linked = "profile" in credit
    ? `Foto: <a href={${JSON.stringify(credit.profile)}}>{${JSON.stringify(credit.name)}}</a> på <a href="https://unsplash.com/?utm_source=sajtmaskin&amp;utm_medium=referral">Unsplash</a>`
    : `Foto: <a href={${JSON.stringify(credit.source)}}>{${JSON.stringify(credit.name)}}</a> · <a href={${JSON.stringify(credit.licenseUrl)}}>{${JSON.stringify(credit.license)}}</a>`;
  const style = 'style={{ display: "block", position: "relative", zIndex: 1, background: "#111", color: "#fff", fontSize: "0.75rem", padding: "0.2rem 0.4rem" }}';
  return `<${tag} data-stock-photo-credit={${JSON.stringify(source)}} ${style}>${linked}</${tag}>`;
}

function placeCredit(slot: StockSlot, markup: (tag: StockPhotoCreditSpan["tag"]) => string): LiteralEdit[] {
  const { photo, creditAt, credit: existing } = slot;
  if (existing) return [{ span: existing, raw: markup(existing.tag) }];
  if (creditAt !== undefined) {
    return [{
      span: { start: creditAt, end: creditAt },
      raw: markup(slot.hasCaption ? "span" : "figcaption"),
    }];
  }
  return [
    { span: { start: photo.start, end: photo.start }, raw: "<>" },
    { span: { start: photo.end, end: photo.end }, raw: `${markup("span")}</>` },
  ];
}

export function addStockPhotoCredits(content: string, credits?: ReadonlyMap<string, StockPhotoCredit>) {
  const hasSavedCredits = content.includes("data-stock-photo-credit");
  if (!credits?.size && !hasSavedCredits) return content;
  return editJsx(content, (_file, refs, _containers, markers) => {
    const edits: LiteralEdit[] = [];
    const retainedMarkers = new Set<number>();
    const updatedMarkers = new Set<number>();
    for (const ref of refs) {
      const slot = ref.stockSlot;
      if (!slot) continue;
      const { propsEnd, credit: existing } = slot;
      const credit = credits?.get(ref.url);
      if (!credit) {
        if (existing && ref.url !== STOCK_PHOTO_FALLBACK && (!existing.source || existing.source === ref.url)) {
          retainedMarkers.add(existing.start);
        }
        continue;
      }
      if (slot.tag === "Image") {
        edits.push({
          span: slot.unoptimized ?? { start: propsEnd, end: propsEnd },
          raw: " unoptimized",
        });
      }
      if (existing) {
        retainedMarkers.add(existing.start);
        if (updatedMarkers.has(existing.start)) continue;
        updatedMarkers.add(existing.start);
      }
      edits.push(...placeCredit(slot, (tag) => creditMarkup(tag, ref.url, credit)));
    }
    for (const marker of markers) {
      if (!retainedMarkers.has(marker.start) && !marker.hasUnresolvedImage) edits.push({ span: marker });
    }
    return edits;
  }, { includeCredits: hasSavedCredits });
}

const SWEDISH_PHOTO_OBJECT = "bild(?:en|er|erna)?|foto(?:t|n|na)?";
const IMAGE_ACTION = uWordRegex(
  "(?:byt(?:a)?(?: ut)?|ersätt(?:a)?|ändra|uppdatera|ta bort|lägg till|välj|använd|återställ|replace|swap|change|update|remove|add|choose|use)\\s+" +
  "(?:(?:den|de|en|ett|nya?|befintliga|godkända|the|a|an|new|existing|approved)\\s+){0,3}" +
  `(?:${SWEDISH_PHOTO_OBJECT}|(?:hero|huvud)[ -]?bild(?:en)?|(?:hero|main|primary)[ -](?:image|photo|picture)|images?|pictures?|photos?|gallery|galleri(?:et)?|logo|logga(?:n)?|logotyp(?:en)?|unsplash|https(?=://))`,
);
const IMAGE_SLOT_SWAP = uWordRegex("(?:byt(?:a)?(?: ut)?|ersätt(?:a)?|replace|swap)\\s+(?:(?:the|den)\\s+)?(?:hero(?:n)?|galleri(?:et)?|gallery)\\s+(?:till|med|with|to)");
const IMAGE_SLOT_SOURCE_EDIT = uWordRegex("(?:ändra|uppdatera|change|update)\\s+(?:(?:the|den)\\s+)?(?:hero(?:n)?|galleri(?:et)?|gallery)\\s+(?:till|med|with|to)\\s+(?:https(?=://)|unsplash)");
const IMAGE_SEARCH = uWordRegex("sök|leta|hitta|search|find|look for");
const MULTIPLE_PHOTOS = uWordRegex("bilder|foton|photos|pictures|images");
const IMAGE_TARGET = uWordRegex(`${SWEDISH_PHOTO_OBJECT}|hero(?:n|bild(?:en)?)?|huvudbild(?:en|er|erna)?|images?|pictures?|photos?|gallery|galleri(?:et)?|logo|logga(?:n)?|logotyp(?:en)?|unsplash`);
const LOGO_TARGET = uWordRegex("logos?|logga(?:n)?|logotyp(?:en)?|wordmark|ordmärke(?:t)?|brandmark");

type PhotoRef = ImageSourceSpan & { stockSlot: StockSlot };

function isPhotoRef(ref: ImageSourceSpan): ref is PhotoRef {
  return Boolean(ref.stockSlot);
}

function photoRole(ref: PhotoRef) {
  const prefix = "/placeholder.svg?";
  const declaredRole = ref.url.startsWith(prefix)
    ? new URLSearchParams(ref.url.slice(prefix.length)).get("role") : undefined;
  return ref.stockSlot.role ?? declaredRole ??
    (LOGO_TARGET.test(ref.alt + " " + ref.url.split(/[?#]/, 1)[0]) ? "logo"
      : ref.stockSlot.priority ? "hero" : undefined);
}

function pinStaticMarkup(file: string, markup: ImageLiteralSpan, attributes: ImageResolvedAttribute[]) {
  // Keep the author's literal JSX attributes. In a JS expression, JSX entity
  // references cease to decode when React renders the attribute.
  const edits = attributes.filter(({ start, end, attributeQuote }) => !attributeQuote &&
    start >= markup.start && end <= markup.end).map(({ start, end, value }) => ({
    span: { start: start - markup.start, end: end - markup.start }, value,
  }));
  return rewrite(file.slice(markup.start, markup.end), edits);
}

function savedPicture(file: string, ref: PhotoRef, photo = ref.stockSlot.photo) {
  const { altSpan, staticMediaAttrs } = ref.stockSlot;
  const attributes = [{ ...ref, value: ref.url }, ...staticMediaAttrs];
  if (altSpan && ref.alt) attributes.push({ ...altSpan, value: ref.alt });
  return pinStaticMarkup(file, photo, attributes);
}

// A singular search applies to one proposed stock slot across the emitted
// project. A named gallery/hero wins; a generic search uses the unique
// candidate, or the main photo if several suggestions were generated.
function searchTargets(content: string, previous: Map<string, string>, orders: string[]) {
  const candidates: Array<{ key: string; role?: string }> = [];
  editJsx(content, ({ name }, refs) => {
    const savedUrls = savedPhotoUrls(name, previous.get(name));
    for (const ref of refs.filter(isPhotoRef)) {
      if (savedUrls.has(ref.url)) continue;
      const placeholder = ref.url.startsWith("/placeholder.svg?");
      if (!placeholder && !trustedUnsplashUrl(ref.url, "images.unsplash.com")) continue;
      candidates.push({ key: JSON.stringify([name, ref.start]), role: photoRole(ref) });
    }
    return [];
  });
  const targets = new Set<string>();
  for (const clause of orders) {
    const roles = LOGO_TARGET.test(clause) ? ["logo"] : requestedStockPhotoRoles(clause);
    for (const role of roles.length ? roles : [undefined]) {
      let matches = role ? candidates.filter((slot) => slot.role === role) : candidates;
      if (MULTIPLE_PHOTOS.test(clause)) {
        for (const slot of matches) targets.add(slot.key);
      } else {
        if (!role && matches.length > 1) matches = matches.filter((slot) => slot.role === "hero");
        if (matches.length === 1) targets.add(matches[0].key);
      }
    }
  }
  return targets;
}

/** Reuse the saved image, semantics and crop while keeping the surrounding copy edit. */
export function preserveCopyEditPhotos(
  content: string,
  previousFiles: readonly CodeFile[],
  originalPrompt = "",
) {
  if (!previousFiles.length) return content;
  const imageClauses = stockPhotoOrderClauses(originalPrompt).filter((clause) => IMAGE_TARGET.test(clause));
  const searches = imageClauses.filter((clause) => IMAGE_SEARCH.test(clause));
  const changes = imageClauses.filter((clause) =>
    !IMAGE_SEARCH.test(clause) &&
    (IMAGE_ACTION.test(clause) || IMAGE_SLOT_SWAP.test(clause) || IMAGE_SLOT_SOURCE_EDIT.test(clause)));
  const changeRoles = changes.map(requestedStockPhotoRoles);
  if (!searches.length && changes.some((clause, index) =>
    changeRoles[index].length === 0 && !LOGO_TARGET.test(clause))) return content;
  const targetedChanges = new Set<string>(changeRoles.flat());
  if (changes.some((clause) => LOGO_TARGET.test(clause))) targetedChanges.add("logo");
  const changesPhoto = (slot: PhotoRef) => {
    const role = photoRole(slot);
    return (role && targetedChanges.has(role)) ||
      (slot.url.startsWith("https://") && changes.some((clause, index) =>
        changeRoles[index].length === 0 && !LOGO_TARGET.test(clause) && clause.includes(slot.url)));
  };
  const previous = new Map(previousFiles.map((file) => [file.path, file.content]));
  const targets = searches.length ? searchTargets(content, previous, searches) : undefined;
  return editJsx(content, ({ name, content: candidate }, next, containers) => {
    const base = previous.get(name);
    if (!base || !/<(?:img|Image)\b/.test(base)) return [];
    const before = collectJsxImageSources({ name, content: base }, { includeStockSlots: true })
      .filter(isPhotoRef);
    const nextSlots = next.filter(isPhotoRef);
    const edits: LiteralEdit[] = [];
    const used = new Set<PhotoRef>();
    const restoredCreditSpans = new Set<number>();
    let restoredNextImage = false;
    for (const ref of nextSlots) {
      const available = before.filter((item) => !used.has(item));
      const role = photoRole(ref);
      const bySource = available.filter(({ url }) => url === ref.url);
      const byAlt = ref.alt ? available.filter(({ alt }) => alt === ref.alt) : [];
      const byRole = role ? available.filter((item) => photoRole(item) === role) : [];
      const frameKey = ref.stockSlot.frameCrop?.key ?? ref.stockSlot.containerKey;
      const byContainer = frameKey
        ? available.filter(({ stockSlot }) => (stockSlot.frameCrop?.key ?? stockSlot.containerKey) === frameKey)
        : [];
      const singleton = nextSlots.length === 1 ? available : [];
      const saved = [byRole, byContainer, bySource, byAlt, singleton]
        .find((candidates) => candidates.length === 1)?.[0];
      if (!saved) continue;
      used.add(saved);
      if (targets?.has(JSON.stringify([name, ref.start])) || changesPhoto(ref) || changesPhoto(saved)) continue;
      const currentPhoto = ref.stockSlot;
      const savedPhoto = saved.stockSlot;
      // The customer's native img can rely on CSS sizing; Next Image requires a
      // width/height pair or fill. Restore the original native element with its crop.
      if (currentPhoto.tag === savedPhoto.tag || savedPhoto.tag === "img" ||
          currentPhoto.media.start !== currentPhoto.image.start || savedPhoto.media.start !== savedPhoto.image.start ||
          savedPhoto.staticMediaAttrs.length > 0) {
        const approved = savedPicture(base, saved, savedPhoto.media);
        const proposed = savedPicture(candidate, ref, currentPhoto.media);
        if (approved !== proposed) {
          edits.push({ span: currentPhoto.media, raw: approved });
          if (currentPhoto.tag !== savedPhoto.tag && savedPhoto.tag === "Image" &&
              /\bimport\s+Image\s+from\s+["']next\/image["']/.test(base)) restoredNextImage = true;
        }
      } else {
        for (const span of currentPhoto.props) edits.push({ span });
        const props = savedPhoto.props.map(({ start, end }) => base.slice(start, end))
          .filter((prop) => !/^(?:src|alt)\s*=/.test(prop));
        const literal = (span: ImageLiteralSpan | undefined, value: string) => span?.attributeQuote
          ? base.slice(span.start, span.end)
          : `{${JSON.stringify(value)}}`;
        props.push(`src=${literal(saved, saved.url)}`, `alt=${literal(savedPhoto.altSpan, saved.alt)}`);
        edits.push({
          span: { start: currentPhoto.propsEnd, end: currentPhoto.propsEnd },
          raw: ` ${props.join(" ")}`,
        });
      }
      if (currentPhoto.frameCrop && savedPhoto.frameCrop) {
        const oldFrame = savedPhoto.frameCrop;
        const currentFrame = currentPhoto.frameCrop;
        const old = oldFrame.props.map((span) => pinStaticMarkup(base, span, oldFrame.staticAttrs)).join(" ");
        const current = currentFrame.props.map((span) => pinStaticMarkup(candidate, span, currentFrame.staticAttrs)).join(" ");
        if (current !== old) {
          for (const span of currentPhoto.frameCrop.props) edits.push({ span });
          const end = currentPhoto.frameCrop.propsEnd;
          edits.push({ span: { start: end, end }, raw: old ? ` ${old}` : "" });
        }
      }
      const currentCredit = currentPhoto.credit;
      if (savedPhoto.credit && (!currentCredit || !restoredCreditSpans.has(currentCredit.start))) {
        if (currentCredit) restoredCreditSpans.add(currentCredit.start);
        const credit = base.slice(savedPhoto.credit.start, savedPhoto.credit.end);
        edits.push(...placeCredit(currentPhoto, (tag) =>
          credit.replace(/^<(?:span|figcaption)\b/, `<${tag}`).replace(/<\/(?:span|figcaption)>$/, `</${tag}>`)));
      }
    }
    for (const ref of before) {
      const slot = ref.stockSlot;
      if (used.has(ref) || changesPhoto(ref) || (!slot.priority && slot.role !== "hero") || !slot.containerKey) continue;
      // The author may have kept the figure and changed the caption while
      // omitting its image. Put only the image and its credit back in that frame.
      const frames = containers.filter(({ key }) => key === slot.frameCrop?.key);
      const matching = frames.length === 1 ? frames : containers.filter(({ key }) => key === slot.containerKey);
      if (matching.length !== 1 || matching[0].hasUnresolvedImage) continue;
      if (slot.tag === "Image") {
        if (!/\bimport\s+Image\s+from\s+["']next\/image["']/.test(base)) continue;
        restoredNextImage = true;
      }
      const { end } = matching[0];
      const raw = frames.length === 1
        ? savedPicture(base, ref, slot.media) + (slot.credit ? base.slice(slot.credit.start, slot.credit.end) : "")
        : savedPicture(base, ref);
      edits.push({ span: { start: end, end }, raw });
    }
    return restoredNextImage ? fixNextImageImport(rewrite(candidate, edits)).code : edits;
  }, { includeContainers: true });
}
