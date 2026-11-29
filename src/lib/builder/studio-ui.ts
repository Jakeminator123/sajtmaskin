export type BuilderUi = "classic" | "studio";

// Release switch for the ordinary /builder entry. Preview also supports explicit opt-in.
export const DEFAULT_BUILDER_UI: BuilderUi = "classic";

export function resolveBuilderUi(
  requested: string | null,
  preview: boolean,
  defaultUi = DEFAULT_BUILDER_UI,
): BuilderUi {
  if (requested === "classic") return "classic";
  return requested === "studio" && preview ? "studio" : defaultUi;
}

/** Drop the old project/entry parameters while keeping an explicit UI choice. */
export function builderResetHref(
  search: Pick<URLSearchParams, "get">,
  restartedFrom?: string | null,
): string {
  const next = new URLSearchParams();
  const ui = search.get("ui");
  if (ui === "studio" || ui === "classic") next.set("ui", ui);
  if (restartedFrom) next.set("restartedFrom", restartedFrom);
  const query = next.toString();
  return query ? `/builder?${query}` : "/builder";
}
