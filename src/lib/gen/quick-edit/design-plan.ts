import type { CodeFile } from "../parser";
import { buildStructuralSnapshot, readConfirmedMarkupText } from "../context/structural-markup";
import { reviseSavedPrimaryAction } from "../build-spec/design-plan";
import type { DesignPlan } from "@/lib/builder/design-plan";

type SnapshotCache = NonNullable<Parameters<typeof buildStructuralSnapshot>[1]>;

/** Match mounted homepage controls at the same component, position and opening tag. */
function homeActions(files: CodeFile[], cache: SnapshotCache) {
  const sources = new Map(files.map(file => [file.path, file.content]));
  const result = new Map<string, string>();
  const contexts = buildStructuralSnapshot(files, cache).contextsByRoute.get("/") ?? [];
  for (const context of contexts) {
    let index = 0;
    for (const node of context.markup) {
      if (!["a", "button", "Link", "Button"].includes(node.tag)) continue;
      const label = readConfirmedMarkupText(context, node).trim();
      const opening = sources.get(context.path)?.slice(node.start, node.end).trimStart().split(">", 1)[0];
      const key = JSON.stringify([context.chain, context.exportName, index++, opening]);
      if (label) result.set(key, label);
    }
  }
  return { controls: result, paths: new Set(contexts.map(context => context.path)) };
}

export function quickEditDesignPlanProjection(before: CodeFile[], after: CodeFile[], changedPaths: string[]) {
  if (!changedPaths.some(path => /\.[jt]sx?$/iu.test(path))) return undefined;
  const cache: SnapshotCache = new Map();
  const { controls: original, paths: originalPaths } = homeActions(before, cache);
  const editedHomeFiles = before.filter(file => originalPaths.has(file.path) && changedPaths.includes(file.path));
  if (!editedHomeFiles.length && !original.size) return undefined;
  const { controls: edited, paths: nextPaths } = homeActions(after, cache);
  const homeAfter = after.filter(file => nextPaths.has(file.path));
  const surviving = new Set(edited.values());
  const removedCounts = new Map<string, number>();
  for (const label of original.values()) removedCounts.set(label, (removedCounts.get(label) ?? 0) + 1);
  for (const label of edited.values()) removedCounts.set(label, (removedCounts.get(label) ?? 0) - 1);
  const replacements = new Map<string, Set<string | null>>();
  for (const [key, label] of original) {
    if (edited.get(key) === label || (removedCounts.get(label) ?? 0) <= 0) continue;
    const matches = replacements.get(label) ?? new Set<string | null>();
    // A surviving duplicate cannot identify which control the plan meant.
    // In that case the saved page, rather than a guessed label, is authoritative.
    matches.add(!surviving.has(label) && original.size === edited.size ? edited.get(key) ?? null : null);
    replacements.set(label, matches);
  }
  if (!replacements.size && !editedHomeFiles.length) return undefined;
  return (plan: DesignPlan) => {
    const old = plan.primaryAction;
    if (!old) return plan;
    const matches = replacements.get(old);
    if (!matches) {
      // Some labels come from a data object the static JSX reader cannot resolve.
      // If the edited home source loses that literal, leave its replacement to the saved files.
      const erased = editedHomeFiles.some(file => file.content.includes(old)) &&
        !homeAfter.some(file => file.content.includes(old));
      return erased ? reviseSavedPrimaryAction(plan, null) : plan;
    }
    const [label] = matches;
    return reviseSavedPrimaryAction(plan, matches.size === 1 && label && label.length <= 240 ? label : null);
  };
}
