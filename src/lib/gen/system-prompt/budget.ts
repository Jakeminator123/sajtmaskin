/**
 * Dynamic-context block budgeting: split the rendered context into
 * priority-ranked `## heading` blocks so the token-budget pass
 * (`buildBudgetedSystemPrompt`) knows which sections are required and which
 * can be dropped when the budget is tight.
 *
 * Split out of `system-prompt.ts` (OMTAG-03 wave-rest) — no behavior change.
 */

import { estimateTokens } from "../tokens";
import type { DynamicContextBlock } from "./types";

export const DEFAULT_DYNAMIC_CONTEXT_BUDGET_TOKENS = 30_000;

const CONTEXT_BLOCK_PRIORITY_RULES: Array<{
  match: RegExp;
  priority: number;
  required?: boolean;
}> = [
  { match: /^generation mode:/i, priority: 100, required: true },
  // Verbatim repo-import contract — dropping it under a tight budget would
  // silently reintroduce the "normalize the template toward the scaffold
  // stack" failure mode this block exists to prevent.
  { match: /^imported template project/i, priority: 99, required: true },
  { match: /^generation stage:/i, priority: 96, required: true },
  { match: /^custom instructions/i, priority: 100, required: true },
  { match: /^build intent:/i, priority: 95, required: true },
  { match: /^brief-locked design values$/i, priority: 94, required: true },
  // Byggval "Färg". Same tier as brief-locked values and `required` for the same
  // reason the variant block is: dropping it returns the build to the variant's
  // own palette while telemetry still reports the user's chosen cluster. The
  // block is ~20 short lines, so the truncation risk that keeps other small
  // sections non-required does not apply here.
  { match: /^locked color palette$/i, priority: 94, required: true },
  // Byggval look: the radius/typography/style half of the same explicit choice.
  // Required for the same reason — dropping it would keep the look's colors but
  // return geometry and fonts to the variant, a mix the user never picked.
  { match: /^locked look$/i, priority: 94, required: true },
  { match: /^generation profile$/i, priority: 92, required: true },
  { match: /^file surface budget$/i, priority: 91, required: true },
  // The variant block carries the locked design direction (tokens, signature
  // patterns, antiPatterns). At priority 91 without `required` it was still
  // DROPPED outright under a tight budget — `buildBudgetedSystemPrompt` only
  // truncates required blocks — which silently returned the generation to a
  // style-less default while telemetry still reported the picked variant.
  { match: /^scaffold variant \(this generation\)$/i, priority: 91, required: true },
  { match: /^variant template inspiration$/i, priority: 84 },
  // Brief "Must Have" is explicit user intent and the ownership block is what
  // keeps two dossiers from emitting the same surface. Both used to fall through
  // to the default (priority 60, prunable), i.e. they were among the FIRST
  // blocks dropped when the budget got tight.
  { match: /^must have$/i, priority: 88, required: true },
  // Owner-verified opening hours/contact + the `lib/business-facts.ts` contract.
  // Dropping it under a tight budget would let the model invent hours — the
  // exact failure the block exists to prevent — and skip the module import that
  // makes portal edits reach the live site without a regeneration. Priority sits
  // below scaffold/route plan/dossier files (90–92): on a first generation the
  // block carries the module source (~1.9k tokens), and it must never be the
  // reason those structural blocks get truncated.
  { match: /^business facts/i, priority: 89, required: true },
  { match: /^capability surface ownership/i, priority: 87, required: true },
  { match: /^design priority$/i, priority: 89, required: true },
  { match: /^scaffold$/i, priority: 90, required: true },
  { match: /^scaffold:\s/i, priority: 90, required: true },
  { match: /^layout & theme files/i, priority: 85 },
  { match: /^import reference/i, priority: 75 },
  { match: /^route plan$/i, priority: 90, required: true },
  // Follow-up route-drift guard (existing pages + no-duplicate contract).
  // Short block; high priority but not `required` — required blocks get
  // truncated instead of dropped, and a truncated route list would be worse
  // than no list (the model could read absence of a route as license to
  // recreate it). Follows the pattern of other small non-required sections.
  { match: /^existing route pages/i, priority: 88 },
  { match: /^scaffold-default files$/i, priority: 90, required: true },
  // Render-determinism (hydration) rule: dropping it under a tight budget
  // silently reintroduces the nondeterministic-render pattern the advisory
  // detector keeps flagging (same rationale as the AI SDK contract block).
  { match: /^render determinism/i, priority: 88, required: true },
  { match: /^required imports checklist$/i, priority: 83 },
  // Nordlunden A1: short import/route-default contract. Dropping it under a
  // compact follow-up budget reintroduces the 164-autofix waste this block
  // exists to prevent. Same required treatment as render-determinism.
  { match: /^app router module contract$/i, priority: 84, required: true },
  { match: /^your toolkit$/i, priority: 85, required: true },
  { match: /^available dossiers$/i, priority: 87 },
  // Leverans 4: where each function the customer chose is rendered. Explicit
  // customer intent like Must Have; at the default (60, prunable) a tight
  // budget would drop it first and the clicked function stays an unused file.
  { match: /^confirmed functions to mount$/i, priority: 88, required: true },
  { match: /^selected dossier instructions$/i, priority: 84 },
  // AI-SDK v4-drift guardrail (Task 5a): only rendered when an AI dossier
  // (`ai-chat` / openai-chat) is selected, and then it MUST survive budget
  // pruning — dropping it under a tight budget silently reintroduces the
  // CoreMessage/maxSteps/textDelta build breaks it exists to prevent.
  { match: /^ai sdk version contract/i, priority: 88, required: true },
  { match: /^dossier files to emit verbatim$/i, priority: 92, required: true },
  // H13: the contract lines that replace server/shared file bodies on a
  // follow-up. Same tier as the verbatim block: without them the model wires
  // the client against a route it cannot see.
  { match: /^dossier files installed automatically$/i, priority: 92, required: true },
  { match: /^tier-3 integration build plan$/i, priority: 93, required: true },
  { match: /^pre-generation contracts$/i, priority: 90, required: true },
  { match: /^project context$/i, priority: 88, required: true },
  { match: /^pages & sections$/i, priority: 82 },
  { match: /^media catalog$/i, priority: 80 },
  { match: /^visual identity$/i, priority: 78 },
  { match: /^design references$/i, priority: 72 },
  { match: /^ui recipes$/i, priority: 80 },
  { match: /^component references$/i, priority: 80 },
  { match: /^critical scaffold files$/i, priority: 86, required: true },
  { match: /^scaffold file tree$/i, priority: 84, required: true },
  { match: /^scaffold research priorities$/i, priority: 70 },
  { match: /^domain inference$/i, priority: 77 },
  { match: /^structure hints$/i, priority: 76 },
  { match: /^contract.*backend.*hints$/i, priority: 75 },
  { match: /^coding direction$/i, priority: 76 },
  { match: /^color system$/i, priority: 73 },
  { match: /^art direction/i, priority: 73 },
  { match: /^typography/i, priority: 72 },
  { match: /^visual polish$/i, priority: 71 },
  { match: /^charts$/i, priority: 65 },
  { match: /^interaction.+motion$/i, priority: 68 },
  { match: /^quality bar$/i, priority: 74 },
  { match: /^component palette$/i, priority: 72 },
  { match: /^spec file$/i, priority: 78 },
  { match: /^current project files$/i, priority: 80 },
  { match: /^imagery/i, priority: 66 },
  { match: /^seo$/i, priority: 62 },
];

function normalizeContextBlockKey(title: string, index: number): string {
  const normalized = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return normalized || `context_block_${index + 1}`;
}

function resolveContextBlockPriority(title: string): { priority: number; required: boolean } {
  for (const rule of CONTEXT_BLOCK_PRIORITY_RULES) {
    if (rule.match.test(title)) {
      return {
        priority: rule.priority,
        required: Boolean(rule.required),
      };
    }
  }
  return { priority: 60, required: false };
}

export function splitContextIntoBudgetBlocks(context: string | readonly string[]): DynamicContextBlock[] {
  // Production passes renderer fragments. A heading inside an interpolated
  // field stays in its owning fragment and cannot acquire a new priority.
  // The string form remains for callers that supply trusted Markdown.
  const fragments = typeof context === "string" ? context.split("\n") : context;

  const blocks: Array<{ title: string; content: string }> = [];
  let currentTitle = "preamble";
  let currentLines: string[] = [];

  const flush = () => {
    const content = currentLines.join("\n").trim();
    if (!content) return;
    blocks.push({ title: currentTitle, content });
  };

  for (const line of fragments) {
    const headingMatch = /^##[^\S\n]+([^\n]+)(?:\n|$)/.exec(line);
    if (headingMatch) {
      flush();
      currentTitle = headingMatch[1].trim();
      currentLines = [line];
      continue;
    }
    currentLines.push(line);
  }
  flush();

  const duplicateCounts = new Map<string, number>();

  return blocks.map((block, index) => {
    const { priority, required } = resolveContextBlockPriority(block.title);
    const baseKey = normalizeContextBlockKey(block.title, index);
    const seen = duplicateCounts.get(baseKey) ?? 0;
    duplicateCounts.set(baseKey, seen + 1);
    const key = seen === 0 ? baseKey : `${baseKey}_${seen + 1}`;
    return {
      key,
      text: block.content,
      title: block.title,
      priority,
      required,
      estimatedTokens: estimateTokens(block.content),
    };
  });
}
