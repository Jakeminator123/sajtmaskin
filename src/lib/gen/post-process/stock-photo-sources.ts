import { parseCodeProject, replaceCodeProjectFileContent, type CodeFile } from "@/lib/gen/parser";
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
) {
  const choices = explicitStockPhotoChoices(originalPrompt);
  if (!content.includes("images.unsplash.com") && !choices.length) return content;
  const previous = new Map(previousFiles.map((file) => [file.path, file.content]));
  return editJsx(content, ({ name }, refs) => {
    let savedUrls: ReadonlySet<string> | undefined;
    return refs.flatMap((ref) => {
      const stock = ref.stockSlot;
      if (!stock) return [];
      const role = readStockPhotoRole(stock.role) ??
        (stock.priority && !/(?:\blogo\b|\bemblem\b|\bordmärke\b)/i.test(ref.alt) ? "hero" : undefined);
      const direct = trustedUnsplashUrl(ref.url, "images.unsplash.com");
      const referencedIds = readExplicitUnsplashPhotoIds(ref.url);
      const explicit = choices.find(({ id, role: target }) => (!role || !target || role === target) &&
        (ref.url === id || direct?.pathname === `/photo-${id}` || referencedIds.includes(id)));
      if (explicit) {
        const params = new URLSearchParams({ role: explicit.role ?? role ?? "gallery-lead", preferred: explicit.id });
        return [{ span: ref, value: `/placeholder.svg?${params}` }];
      }
      if (role && choices.some((choice) => choice.role === role) && ref.url.startsWith("/placeholder.svg?")) {
        const params = new URLSearchParams(ref.url.slice("/placeholder.svg?".length));
        if (params.get("role") === role) return [];
        params.set("role", role);
        return [{ span: ref, value: `/placeholder.svg?${params}` }];
      }
      // Supplied links and the matching saved slot bypass the stock-photo adapter.
      if (!role || !direct?.pathname.startsWith("/photo-") || originalPrompt.includes(ref.url) ||
          (savedUrls ??= savedPhotoUrls(name, previous.get(name))).has(ref.url)) return [];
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

export function applyStockPhotoFallback(content: string) {
  if (!content.includes(STOCK_PHOTO_FALLBACK)) return content;
  return editJsx(content, (file, refs) => refs.flatMap((ref): LiteralEdit[] => {
    if (ref.url !== STOCK_PHOTO_FALLBACK) return [];
    const frame = ref.stockSlot?.fallbackFrame;
    if (frame) {
      // figcaption is only valid inside figure. Keep authored content and its
      // attributes in standalone markup after removing the photo frame.
      const raw = frame.captions.map(({ start, end }) => file.content.slice(start, end)
        .replace(/^<figcaption\b/, "<div").replace(/<\/figcaption(?=\s*>$)/, "</div")).join("");
      return [{ span: frame, raw }];
    }
    return ref.stockSlot?.altSpan ? [{ span: ref.stockSlot.altSpan, value: "" }] : [];
  }));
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
