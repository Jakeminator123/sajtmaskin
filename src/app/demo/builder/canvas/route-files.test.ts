// @vitest-environment node
import { describe, expect, it } from "vitest";
import { projectRouteFiles } from "./route-files";

describe("route files in the local init plan", () => {
  it("projects exact files, dynamic patterns and proposed new pages", () => {
    const paths = [
      "/",
      "/blog",
      "/blog/:article",
      "/blog/nyhet",
      "/docs",
      "/docs/guide/steg",
      "/kontakt",
    ];
    const files = [
      "src/app/(marketing)/page.tsx",
      "src/app/(editorial)/blog/page.tsx",
      "src/app/(editorial)/blog/[slug]/page.tsx",
      "src/app/docs/[[...path]]/page.tsx",
    ];
    expect(
      projectRouteFiles(
        paths.map((path) => ({ path })),
        files.map((path) => ({ path })),
      ),
    ).toEqual({
      "/": { source: "scaffold", path: "src/app/(marketing)/page.tsx" },
      "/blog": { source: "scaffold", path: "src/app/(editorial)/blog/page.tsx" },
      "/blog/:article": { source: "scaffold", path: "src/app/(editorial)/blog/[slug]/page.tsx" },
      "/blog/nyhet": { source: "scaffold", path: "src/app/(editorial)/blog/[slug]/page.tsx" },
      "/docs": { source: "scaffold", path: "src/app/docs/[[...path]]/page.tsx" },
      "/docs/guide/steg": { source: "scaffold", path: "src/app/docs/[[...path]]/page.tsx" },
      "/kontakt": { source: "suggested", path: "app/kontakt/page.tsx" },
    });
  });

  it("shows potential ambiguities and filters out non-page entries", () => {
    const files = [
      "app/(main)/butik/page.tsx",
      "app/(catalog)/butik/page.jsx",
      "app/nytt/homepage.tsx",
      "app/@modal/page.tsx",
      "app/(.)om/page.tsx",
      "app/_private/page.tsx",
    ];
    const routes = ["/butik", "/nytt", "/", "/om", "/_private"];
    const result = projectRouteFiles(
      routes.map((path) => ({ path })),
      files.map((path) => ({ path })),
    );
    expect(result["/butik"]).toEqual({
      source: "ambiguous",
      paths: ["app/(main)/butik/page.tsx", "app/(catalog)/butik/page.jsx"],
    });
    for (const path of routes.slice(1)) expect(result[path].source).toBe("suggested");
  });
});
