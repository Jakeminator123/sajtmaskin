import ts from "typescript";
import type { CodeFile } from "../parser";
import { createTsxSourceFile, isGuardablePath } from "../autofix/rules/import-binding-ast";

/**
 * Identifies high-value UI elements in JSX/TSX source code.
 * Used by merge guards to detect accidental element loss during follow-ups,
 * and by file-context-builder to give the LLM a structural inventory of
 * files it cannot see in full.
 */

export interface StructuralElement {
  /** e.g. "video", "canvas", "iframe", "form", "map", "svg-block" */
  kind: string;
  /** Human-readable label for prompt injection */
  label: string;
}

export interface FileStructuralInventory {
  path: string;
  elements: StructuralElement[];
}

export interface DroppedElementWarning {
  file: string;
  droppedElements: StructuralElement[];
  /** All elements that existed in the previous version */
  previousElements: StructuralElement[];
}

const JSX_ELEMENT_KINDS: ReadonlyArray<StructuralElement & { tag: string }> = [
  { tag: "video", kind: "video", label: "<video> element" },
  { tag: "iframe", kind: "iframe", label: "<iframe> embed" },
  { tag: "canvas", kind: "canvas", label: "<canvas> element" },
  { tag: "audio", kind: "audio", label: "<audio> element" },
  { tag: "map", kind: "map", label: "<map> element" },
  { tag: "object", kind: "object", label: "<object> embed" },
  { tag: "embed", kind: "embed", label: "<embed> element" },
  { tag: "form", kind: "form", label: "form" },
  { tag: "Canvas", kind: "r3f-canvas", label: "React Three Fiber <Canvas>" },
  { tag: "Physics", kind: "rapier-physics", label: "Rapier <Physics>" },
];

const VIDEO_COMPONENTS = [
  "VideoPlayer", "VideoSection", "VideoEmbed", "VideoPlaceholder",
  "MediaPlayer", "HeroVideo", "VideoHero", "PlayerOverlay", "PlayButton",
];

const SECTION_LANDMARK_RE =
  /(?:className|class)=["'][^"']*?\b(hero|about|contact|gallery|pricing|testimonial|team|faq|feature|service|portfolio|cta|footer|header|banner|showcase|menu|reservation|booking|video|media|player)\b/gi;

/**
 * Play-control heuristic. The leading boundary is load-bearing: the previous
 * pattern only anchored the END of the word, so `display` (which literally
 * ends in `play`) matched. Every file containing `display: flex` or
 * `Inter({ display: "swap" })` was therefore inventoried as holding a "play
 * button / video placeholder UI", and the Element Preservation Guard reverted
 * any follow-up that rewrote such a file without re-introducing the phantom
 * element. Boundaries are unicode-aware per `unicode-regex.mdc`.
 */
const PLAY_BUTTON_RE =
  /(?<![\p{L}\p{N}_])(?:play|playback|play_circle|play-button|playcircle|playicon|playbutton)(?![\p{L}\p{N}_])|[▶⏵]/iu;

/**
 * True when a file is an auto-generated placeholder from the cross-file import
 * checker (`autofix/rules/cross-file-import-checker.ts`).
 *
 * Such a file has no content worth preserving — it exists only until the model
 * emits the real component. Treating it as structurally significant inverts
 * the guard's purpose: because the stub body carries inline styles, it used to
 * register as a structural element and then BLOCKED the real implementation
 * from replacing it, permanently freezing the placeholder into the site.
 */
export function isAutofixStubContent(content: string): boolean {
  return /autofix-stub:|data-autofix-stub/.test(content);
}

/** Count actual JSX tags, never examples in strings, comments or markup text. */
function extractMarkupElements(content: string, filePath: string): StructuralElement[] {
  if (!content.includes("<") || !isGuardablePath(filePath) || isAutofixStubContent(content)) {
    return [];
  }
  // Next.js supports JSX in .js source as well as .jsx.
  const source = createTsxSourceFile(/\.js$/i.test(filePath) ? `${filePath}x` : filePath, content);
  const tags = new Set<string>();
  let largeSvg = false;

  const visit = (node: ts.Node): void => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName)
    ) {
      const tag = node.tagName.text;
      tags.add(tag);
      if (tag === "svg" && ts.isJsxOpeningElement(node) && ts.isJsxElement(node.parent)) {
        const closingStart = node.parent.closingElement.getStart(source);
        largeSvg ||= closingStart - node.tagName.end > 200;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  const elements = JSX_ELEMENT_KINDS.filter(({ tag }) => tags.has(tag)).map(({ kind, label }) => ({ kind, label }));
  if (VIDEO_COMPONENTS.some((tag) => tags.has(tag))) {
    elements.push({ kind: "video-component", label: "video/media component" });
  }
  if (largeSvg) elements.push({ kind: "svg-block", label: "inline SVG illustration" });
  return elements;
}

export function extractStructuralElements(content: string, filePath = "component.tsx"): StructuralElement[] {
  if (isAutofixStubContent(content)) return [];

  const found = extractMarkupElements(content, filePath);
  const seen = new Set(found.map((element) => element.kind));
  const add = (kind: string, label: string) => {
    if (seen.has(kind)) return;
    seen.add(kind);
    found.push({ kind, label });
  };

  if (
    !seen.has("video") &&
    !seen.has("video-component") &&
    PLAY_BUTTON_RE.test(content)
  ) {
    add("play-button-ui", "play button / video placeholder UI");
  }

  const sectionMatches = new Set<string>();
  for (const m of content.matchAll(SECTION_LANDMARK_RE)) {
    sectionMatches.add(m[1].toLowerCase());
  }
  for (const section of sectionMatches) {
    add(`section-${section}`, `"${section}" section`);
  }

  return found;
}

export function buildFileStructuralInventory(
  files: CodeFile[],
): FileStructuralInventory[] {
  const result: FileStructuralInventory[] = [];
  for (const file of files) {
    if (!file.path.match(/\.(tsx|jsx|ts|js|css)$/)) continue;
    const elements = extractStructuralElements(file.content, file.path);
    if (elements.length > 0) {
      result.push({ path: file.path, elements });
    }
  }
  return result;
}

/**
 * Finds elements that one response really removed from the project.
 *
 * `newFiles` is everything the response emitted; `previousFiles` is the
 * project before it. Two rules keep the answer honest:
 *
 * - Only JSX elements count. Class names, identifiers and example text are inventory hints.
 * - The response is judged as a whole. A kind that leaves one emitted file and
 *   arrives in another (a form moved from the page into its own component) was
 *   moved, not dropped. A kind is reported only when fewer emitted files hold
 *   it after the response than before. Each pass removes rejected files
 *   from the count, since their replacements will never reach the snapshot.
 *
 * Files the response did not emit are kept as-is by the merge and never appear.
 */
export function detectDroppedElements(
  previousFiles: CodeFile[],
  newFiles: CodeFile[],
): DroppedElementWarning[] {
  const previousByPath = new Map(previousFiles.map((f) => [f.path, f]));
  const emitted = new Map(newFiles.map((f) => [f.path, f]));

  const filesHoldingKindBefore = new Map<string, number>();
  const filesHoldingKindAfter = new Map<string, number>();
  const perFile: Array<{
    path: string;
    previousElements: StructuralElement[];
    nextKinds: Set<string>;
  }> = [];

  for (const [path, next] of emitted) {
    const previous = previousByPath.get(path);
    if (previous?.content === next.content) continue;
    const previousElements = previous ? extractMarkupElements(previous.content, path) : [];
    const nextKinds = new Set(extractMarkupElements(next.content, path).map((e) => e.kind));
    for (const element of previousElements) {
      filesHoldingKindBefore.set(element.kind, (filesHoldingKindBefore.get(element.kind) ?? 0) + 1);
    }
    for (const kind of nextKinds) {
      filesHoldingKindAfter.set(kind, (filesHoldingKindAfter.get(kind) ?? 0) + 1);
    }
    perFile.push({ path, previousElements, nextKinds });
  }

  const warnings: DroppedElementWarning[] = [];
  const rejectedPaths = new Set<string>();
  for (;;) {
    const warningCountBeforePass = warnings.length;
    for (const { path, previousElements, nextKinds } of perFile) {
      if (rejectedPaths.has(path)) continue;
      const dropped = previousElements.filter(
        (e) =>
          !nextKinds.has(e.kind) &&
          (filesHoldingKindAfter.get(e.kind) ?? 0) < (filesHoldingKindBefore.get(e.kind) ?? 0),
      );
      if (dropped.length > 0) warnings.push({ file: path, droppedElements: dropped, previousElements });
    }
    if (warnings.length === warningCountBeforePass) return warnings;

    const rejectedThisPass = new Set(warnings.slice(warningCountBeforePass).map(({ file }) => file));
    for (const { path, previousElements, nextKinds } of perFile) {
      if (!rejectedThisPass.has(path)) continue;
      rejectedPaths.add(path);
      // A rejected replacement keeps its previous bytes. Remove that path's
      // before/after contribution from subsequent comparisons.
      for (const { kind } of previousElements) {
        filesHoldingKindBefore.set(kind, (filesHoldingKindBefore.get(kind) ?? 0) - 1);
      }
      for (const kind of nextKinds) {
        filesHoldingKindAfter.set(kind, (filesHoldingKindAfter.get(kind) ?? 0) - 1);
      }
    }
  }
}

/**
 * Renders a compact structural inventory for injection into the follow-up
 * editing prompt. Only includes files with notable elements beyond basic
 * JSX sections.
 */
export function renderStructuralInventoryForPrompt(
  inventories: FileStructuralInventory[],
): string {
  if (inventories.length === 0) return "";

  const lines = [
    "## Structural Element Inventory (preserve unless explicitly asked to remove)",
    "",
    "The current project contains these notable UI elements. If you emit a file that previously contained any of these elements, you MUST keep them unless the user explicitly asked to remove them.",
    "",
  ];

  for (const inv of inventories) {
    const labels = inv.elements.map((e) => e.label).join(", ");
    lines.push(`- **${inv.path}**: ${labels}`);
  }

  return lines.join("\n");
}
