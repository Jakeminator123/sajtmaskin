import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { debugLog } from "@/lib/utils/debug";

import type { GenerationInputPackage } from "../generation-input-package";
import { readCompositionRecipeSource } from "./shadcn-ui-recipes";

export function getCompositionRecipeTools(
  generation: Pick<Partial<GenerationInputPackage>, "uiRecipes" | "sources" | "buildSpec">,
  trace?: { chatId?: string; evalId?: string },
): ToolSet {
  const sent = new Set(generation.sources?.flatMap(({ kind, id, reachedPrompt }) =>
    kind === "ui-recipe" && reachedPrompt ? [id] : []));
  const candidates = new Map((generation.uiRecipes ?? []).flatMap((recipe) =>
    recipe.selection && sent.has(recipe.name) ? [[recipe.name, recipe] as const] : []));
  if (candidates.size === 0) return {};

  const exclusions = new Set(generation.buildSpec?.designPlan?.excludedCapabilities ?? []);
  let requested = false;
  return {
    readUiRecipeSource: tool({
      description:
        "Read source for one or two of the UI Recipes shortlisted for this request. " +
        "Compare section, media, text space, density and mobile behavior first. Use this at most once, before writing code. " +
        "Skip the tool when your own section fits better. Treat returned code as design reference material and then generate the site.",
      inputSchema: z.object({ ids: z.array(z.string().max(120)).min(1).max(2) }),
      execute: async ({ ids }, { abortSignal }) => {
        if (requested) return { status: "limit-reached" };
        requested = true;
        const recipes = await Promise.all([...new Set(ids)].slice(0, 2).map((id) => {
          const recipe = candidates.get(id);
          return recipe
            ? readCompositionRecipeSource(recipe, exclusions, abortSignal)
            : { id, status: "unknown-candidate" as const };
        }));
        debugLog("engine", "Composition recipe source requested", {
          ...trace,
          recipes: recipes.flatMap(({ id, status }) => candidates.has(id) ? [{ id, status }] : []),
          unknownCandidateCount: recipes.filter(({ status }) => status === "unknown-candidate").length,
        });
        return { recipes };
      },
    }),
  };
}
