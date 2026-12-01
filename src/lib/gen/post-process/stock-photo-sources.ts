import { parseCodeProject, replaceCodeProjectFileContent, type CodeFile } from "@/lib/gen/parser";
import { collectJsxImageSources, type ImageLiteralSpan, type ImageSourceSpan } from "@/lib/utils/image-jsx-sources";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import { readStockPhotoRole, STOCK_PHOTO_FALLBACK } from "./priority-stock-photo";
import { trustedUnsplashUrl } from "./unsplash-stock-photos";

type LiteralEdit = { span: ImageLiteralSpan; value?: string };
const JSX_FILE = /\.[jt]sx?$/i;

function rewrite(content: string, edits: LiteralEdit[]): string {
  for (const { span, value } of edits.sort((a, b) => b.span.start - a.span.start)) {
    const literal = value === undefined ? "" : JSON.stringify(value);
    const insertion = span.attributeQuote ? `{${literal}}` : literal;
    content = content.slice(0, span.start) + insertion + content.slice(span.end);
  }
  return content;
}

function editJsx(
  content: string,
  editsFor: (file: { name: string; content: string }, refs: ImageSourceSpan[]) => LiteralEdit[],
): string {
  if (!/<(?:img|Image)\b/.test(content)) return content;
  const project = parseCodeProject(content);
  function edited(name: string, source: string) {
    const file = { name, content: source };
    return rewrite(source, editsFor(file, collectJsxImageSources(file, { includeStockSlots: true })));
  }
  if (!project.files.length) return edited("source.tsx", content);
  for (const file of project.files) {
    if (!JSX_FILE.test(file.path) || !/<(?:img|Image)\b/.test(file.content)) continue;
    const next = edited(file.path, file.content);
    if (next !== file.content) content = replaceCodeProjectFileContent(content, file, next);
  }
  return content;
}

export function markDirectPriorityStockPhotos(
  content: string,
  previousFiles: readonly CodeFile[] = [],
  originalPrompt = "",
) {
  if (!content.includes("images.unsplash.com")) return content;
  const previous = new Map(previousFiles.map((file) => [file.path, file.content]));
  return editJsx(content, ({ name }, refs) => refs.flatMap((ref) => {
    const stock = ref.stockSlot;
    if (!stock) return [];
    const role = readStockPhotoRole(stock.role) ??
      (stock.priority && !/(?:\blogo\b|\bemblem\b|\bordmärke\b)/i.test(ref.alt) ? "hero" : undefined);
    const direct = trustedUnsplashUrl(ref.url, "images.unsplash.com");
    // Supplied links and the matching saved slot bypass the stock-photo adapter.
    if (!role || !direct?.pathname.startsWith("/photo-") || originalPrompt.includes(ref.url) ||
        previous.get(name)?.includes(ref.url)) return [];
    const params = new URLSearchParams({
      role,
      source: direct.href,
      text: stock.subject ?? ref.alt,
      width: String(stock.width ?? direct.searchParams.get("w") ?? ""),
      height: String(stock.height ?? direct.searchParams.get("h") ?? ""),
      avoid: stock.avoid ?? "",
    });
    return [{ span: ref, value: `/placeholder.svg?${params}` }];
  }));
}

export function applyStockPhotoFallback(content: string) {
  if (!content.includes(STOCK_PHOTO_FALLBACK)) return content;
  return editJsx(content, (_file, refs) => refs.flatMap((ref): LiteralEdit[] => {
    if (ref.url !== STOCK_PHOTO_FALLBACK) return [];
    if (ref.stockSlot?.fallbackFrame) return [{ span: ref.stockSlot.fallbackFrame }];
    return ref.stockSlot?.altSpan ? [{ span: ref.stockSlot.altSpan, value: "" }] : [];
  }));
}

const IMAGE_ACTION = uWordRegex("byt(?:a)?|ersätt(?:a)?|ändra|uppdatera|ta bort|lägg till|välj|replace|swap|change|update|remove|add|choose|use");
const IMAGE_TARGET = uWordRegex("bild(?:en|er|erna)?|foto(?:t|n|na)?|hero(?:n|bild(?:en)?)?|images?|pictures?|photos?|gallery|galleri|logo|logga(?:n)?");

/** Reuse the saved picture and alt in a matching JSX slot during a copy edit. */
export function preserveCopyEditPhotos(
  content: string,
  previousFiles: readonly CodeFile[],
  originalPrompt = "",
) {
  const imageOrder = originalPrompt.split(/[.!?;\n]|\b(?:och|samt|and)\b/iu)
    .some((clause) => IMAGE_ACTION.test(clause) && IMAGE_TARGET.test(clause));
  if (imageOrder || !previousFiles.length) return content;
  const previous = new Map(previousFiles.map((file) => [file.path, file.content]));
  return editJsx(content, ({ name }, next) => {
    const base = previous.get(name);
    if (!base || !/<(?:img|Image)\b/.test(base)) return [];
    const before = collectJsxImageSources({ name, content: base }, { includeStockSlots: true })
      .filter((ref) => ref.stockSlot);
    const nextSlots = next.filter((item) => item.stockSlot);
    const edits: LiteralEdit[] = [];
    for (const ref of nextSlots) {
      const bySource = before.filter(({ url }) => url === ref.url);
      const byAlt = ref.alt ? before.filter(({ alt }) => alt === ref.alt) : [];
      const byRole = before.filter((item) => {
        const role = ref.stockSlot?.role;
        if (role) return role === item.stockSlot?.role;
        return ref.stockSlot?.priority && item.stockSlot?.priority;
      });
      const singleton = nextSlots.length === 1 ? before : [];
      const saved = [bySource, byAlt, byRole, singleton].find((candidates) => candidates.length === 1)?.[0];
      if (!saved) continue;
      if (ref.url !== saved.url) edits.push({ span: ref, value: saved.url });
      if (ref.stockSlot?.altSpan && ref.alt !== saved.alt) {
        edits.push({ span: ref.stockSlot.altSpan, value: saved.alt });
      }
    }
    return edits;
  });
}
