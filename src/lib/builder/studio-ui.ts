export type BuilderUi = "classic";
export type BuilderSearchParams = Record<string, string | string[] | undefined>;

export function explicitBuilderUi(value: string | null): BuilderUi | undefined {
  return value === "classic" ? value : undefined;
}

export function projectsHref(ui?: BuilderUi): string {
  return ui ? `/projects?ui=${ui}` : "/projects";
}

export function isBuilderWelcomeScope(scope: string): boolean {
  return scope === "/builder" || scope === "/builder::builder";
}

/** Keep project context and drop the retired preview switches from a bookmarked URL. */
export function classicBuilderHref(params: BuilderSearchParams | URLSearchParams): string {
  const query = new URLSearchParams();
  const entries = params instanceof URLSearchParams ? params.entries() : Object.entries(params);
  for (const [key, value] of entries) {
    if (key === "ui" || key === "demo" || value === undefined) continue;
    for (const item of [value].flat()) query.append(key, item);
  }
  return query.size ? `/builder?${query}` : "/builder";
}

/** Drop the old project/entry parameters while keeping an explicit UI choice. */
export function builderResetHref(
  search: Pick<URLSearchParams, "get">,
  restartedFrom?: string | null,
): string {
  const next = new URLSearchParams();
  const ui = explicitBuilderUi(search.get("ui"));
  if (ui) next.set("ui", ui);
  if (restartedFrom) next.set("restartedFrom", restartedFrom);
  const query = next.toString();
  return query ? `/builder?${query}` : "/builder";
}
