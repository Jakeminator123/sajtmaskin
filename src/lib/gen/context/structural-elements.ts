import type { CodeFile } from "../parser";
import { extractMarkup, isAutofixStubContent, type StructuralElement } from "./structural-markup";

export { detectDroppedElements, type DroppedElementWarning } from "./structural-edits";
export { isAutofixStubContent, type StructuralElement } from "./structural-markup";

/** Structural inventory used to summarize previous files in follow-up prompts. */
export interface FileStructuralInventory {
  path: string;
  elements: StructuralElement[];
}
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

export function extractStructuralElements(content: string, filePath = "component.tsx"): StructuralElement[] {
  if (isAutofixStubContent(content)) return [];

  const elements = extractMarkup(filePath, content).flatMap(({ element }) => element ? [element] : []);
  const found = [...new Map(elements.map((element) => [element.kind, element])).values()];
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
