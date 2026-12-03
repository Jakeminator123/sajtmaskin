/**
 * F2 SDK guard — strip imports of tier-3 backend SDKs from F2 ("design")
 * generations. F2 is meant to iterate visually with mocks; importing
 * Stripe/Supabase/Clerk/etc. in F2 just bloats output and confuses
 * users (the buttons appear to do something but the SDK is inert).
 *
 * Activated whenever the autofix context's `previewPolicy` is anything other
 * than `"fidelity3"` — including absent/undefined, which we treat as F2 so
 * legacy callers without an explicit buildSpec still get the guard.
 * In F3 ("bygg integrationer") this fixer is a no-op so the LLM output
 * passes through verbatim.
 *
 * Categorised as `mechanical` so it shows up in the deterministic-fix
 * telemetry alongside other autofix steps.
 *
 * The deny-list is merged by `src/lib/integrations/tier3-sdk-deny.ts`: the
 * integration-step hard dossiers' `dependencies` plus the rest list in
 * `config/integrations/tier3-sdk-deny.json`. The same loader
 * also feeds the `## Generation Stage: F2 / Design (HARD CONTRACT)` block in
 * `system-prompt.ts`, so the LLM instruction and this mechanical strip can
 * never drift apart.
 */

import {
  listTier3SdkModules as loaderListTier3SdkModules,
  tier3SdkModuleFor,
} from "@/lib/integrations/tier3-sdk-deny";
import ts from "typescript";
import { createTsxSourceFile } from "./import-binding-ast";

/**
 * Names of the tier-3 SDK modules. Re-exported so Core Rules and prompt
 * blocks can be generated from the same source.
 */
export function listTier3SdkModules(): readonly string[] {
  return loaderListTier3SdkModules();
}

export interface Tier3SdkGuardResult {
  code: string;
  removedModules: string[];
}

/**
 * Remove top-level `import …from "<tier-3 sdk>"` statements. Leaves
 * any other code alone — call sites that depended on the import will
 * still fail typecheck, which is intentional: the LLM should not have
 * emitted them in F2 in the first place, and the guard surfaces that
 * via the next pass (jsx-checker / tsc) rather than silently masking it.
 */
export function fixTier3SdkImports(
  code: string,
  /**
   * Deny-list entries the base version already imports (a built integration,
   * `collectBuiltTier3SdkModules`). Their imports stay so a Design follow-up
   * on an integration version keeps the wiring.
   */
  builtModules?: ReadonlySet<string>,
): Tier3SdkGuardResult {
  const removed: string[] = [];
  const sourceFile = createTsxSourceFile("generated.tsx", code);
  const ranges: Array<{ start: number; end: number }> = [];

  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const moduleSpecifier = statement.moduleSpecifier.text;
    const denied = tier3SdkModuleFor(moduleSpecifier);
    if (!denied || builtModules?.has(denied)) continue;
    removed.push(moduleSpecifier);
    ranges.push({ start: statement.getStart(sourceFile), end: statement.end });
  }

  if (removed.length === 0) {
    return { code, removedModules: [] };
  }
  let result = code;
  for (const range of ranges.reverse()) {
    result = result.slice(0, range.start) + result.slice(range.end);
  }
  return { code: result, removedModules: removed };
}
