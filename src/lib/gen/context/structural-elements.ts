import type { CodeFile } from "../parser";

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

const JSX_MEDIA_ELEMENTS: ReadonlyArray<{
  pattern: RegExp;
  kind: string;
  label: string;
}> = [
  { pattern: /<video[\s>]/i, kind: "video", label: "<video> element" },
  { pattern: /<iframe[\s>]/i, kind: "iframe", label: "<iframe> embed" },
  { pattern: /<canvas[\s>]/i, kind: "canvas", label: "<canvas> element" },
  { pattern: /<audio[\s>]/i, kind: "audio", label: "<audio> element" },
  { pattern: /<map[\s>]/i, kind: "map", label: "<map> element" },
  { pattern: /<object[\s>]/i, kind: "object", label: "<object> embed" },
  { pattern: /<embed[\s>]/i, kind: "embed", label: "<embed> element" },
];

const JSX_INTERACTIVE_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  kind: string;
  label: string;
}> = [
  { pattern: /<form[\s>]/i, kind: "form", label: "form" },
  { pattern: /<Canvas[\s>]/, kind: "r3f-canvas", label: "React Three Fiber <Canvas>" },
  { pattern: /<Physics[\s>]/, kind: "rapier-physics", label: "Rapier <Physics>" },
];

const SECTION_LANDMARK_RE =
  /(?:className|class)=["'][^"']*?\b(hero|about|contact|gallery|pricing|testimonial|team|faq|feature|service|portfolio|cta|footer|header|banner|showcase|menu|reservation|booking|video|media|player)\b/gi;

const COMPONENT_MEDIA_RE =
  /(?:<(?:VideoPlayer|VideoSection|VideoEmbed|VideoPlaceholder|MediaPlayer|HeroVideo|VideoHero|PlayerOverlay|PlayButton)[\s>])/;

const SVG_BLOCK_RE = /<svg[\s>][\s\S]{200,}?<\/svg>/i;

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

/**
 * True for kinds that are inferred from a NAME (a word in a class attribute or
 * an identifier) instead of from a real element in the markup.
 *
 * Such a kind is a useful hint in the prompt inventory, but it is not evidence
 * that anything was removed: `className="hero-grid"` is a background pattern,
 * and a rewritten hero that carries `aria-labelledby="hero-title"` has no
 * "hero" class at all. Prod chat 92c84c88 (2026-11-26) lost a complete,
 * requested start page that way, twice. The merge guard must therefore never
 * reject a file on these kinds — see {@link detectDroppedElements}.
 */
export function isNameInferredStructuralKind(kind: string): boolean {
  return kind.startsWith("section-") || kind === "play-button-ui";
}

export function extractStructuralElements(content: string): StructuralElement[] {
  // An autofix stub is a placeholder, not content to protect. Reporting no
  // elements keeps it out of both the prompt inventory and the merge guard.
  if (isAutofixStubContent(content)) return [];

  const found: StructuralElement[] = [];
  const seen = new Set<string>();

  const add = (kind: string, label: string) => {
    if (seen.has(kind)) return;
    seen.add(kind);
    found.push({ kind, label });
  };

  for (const { pattern, kind, label } of JSX_MEDIA_ELEMENTS) {
    if (pattern.test(content)) add(kind, label);
  }

  for (const { pattern, kind, label } of JSX_INTERACTIVE_PATTERNS) {
    if (pattern.test(content)) add(kind, label);
  }

  if (COMPONENT_MEDIA_RE.test(content)) {
    add("video-component", "video/media component");
  }

  if (SVG_BLOCK_RE.test(content)) {
    add("svg-block", "inline SVG illustration");
  }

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
    const elements = extractStructuralElements(file.content);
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
 * - Only kinds backed by real markup count. Name-inferred kinds
 *   ({@link isNameInferredStructuralKind}) are never reported.
 * - The response is judged as a whole. A kind that leaves one emitted file and
 *   arrives in another (a form moved from the page into its own component) was
 *   moved, not dropped. A kind is reported only when fewer emitted files hold
 *   it after the response than before.
 *
 * Files the response did not emit are kept as-is by the merge and never appear.
 */
export function detectDroppedElements(
  previousFiles: CodeFile[],
  newFiles: CodeFile[],
): DroppedElementWarning[] {
  const previousByPath = new Map(previousFiles.map((f) => [f.path, f]));
  const emitted = new Map(newFiles.map((f) => [f.path, f]));

  const markupElements = (content: string | undefined): StructuralElement[] =>
    content === undefined
      ? []
      : extractStructuralElements(content).filter((e) => !isNameInferredStructuralKind(e.kind));

  const filesHoldingKindBefore = new Map<string, number>();
  const filesHoldingKindAfter = new Map<string, number>();
  const perFile: Array<{
    path: string;
    previousElements: StructuralElement[];
    nextKinds: Set<string>;
  }> = [];

  for (const [path, next] of emitted) {
    const previousElements = markupElements(previousByPath.get(path)?.content);
    const nextKinds = new Set(markupElements(next.content).map((e) => e.kind));
    for (const element of previousElements) {
      filesHoldingKindBefore.set(element.kind, (filesHoldingKindBefore.get(element.kind) ?? 0) + 1);
    }
    for (const kind of nextKinds) {
      filesHoldingKindAfter.set(kind, (filesHoldingKindAfter.get(kind) ?? 0) + 1);
    }
    perFile.push({ path, previousElements, nextKinds });
  }

  const warnings: DroppedElementWarning[] = [];
  for (const { path, previousElements, nextKinds } of perFile) {
    const dropped = previousElements.filter(
      (e) =>
        !nextKinds.has(e.kind) &&
        (filesHoldingKindAfter.get(e.kind) ?? 0) < (filesHoldingKindBefore.get(e.kind) ?? 0),
    );
    if (dropped.length > 0) {
      warnings.push({ file: path, droppedElements: dropped, previousElements });
    }
  }

  return warnings;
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
