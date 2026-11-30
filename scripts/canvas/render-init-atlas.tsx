import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { InitAtlasSheet } from "../../src/components/atlas/init-atlas-sheet";
import { AtlasSourceProvider } from "../../src/components/atlas/source-link";
import { atlasSourceRevision } from "../../src/lib/atlas/source-revision";
import { EXAMPLE_BRIEF, EXAMPLE_PROMPT } from "../../src/app/demo/builder/canvas/example";
import { buildScaffoldModeComparison } from "../../src/lib/atlas/scaffold-mode-comparison";
import { inferCapabilities } from "../../src/lib/gen/capability-inference";
import { buildRoutePlan } from "../../src/lib/gen/route-plan";
import { getScaffoldById } from "../../src/lib/gen/scaffolds/registry";
import { buildInitSheet } from "../../src/lib/atlas/init-sheet";

export function renderInitAtlas(root: string) {
  const sheet = buildInitSheet();
  for (const scaffold of sheet.scaffolds) {
    const preview = scaffold.preview;
    if (!preview) continue;
    if (preview.imagePath !== "/demo/scaffold-previews/" + preview.id + ".webp") {
      throw new Error("Ogiltig bildsökväg för " + preview.id);
    }
    const image = readFileSync(join(root, "public", preview.imagePath));
    // Keep the imported JSON reusable across multiple exports in the same process.
    scaffold.preview = {
      ...preview,
      imagePath: "data:image/webp;base64," + image.toString("base64"),
    };
  }
  const portfolio = getScaffoldById("portfolio");
  const exampleModes =
    portfolio &&
    buildScaffoldModeComparison(portfolio, {
      generationMode: "init",
      contextPolicy: "normal",
      actualMode: null,
      capabilities: inferCapabilities(EXAMPLE_PROMPT),
      routePlan: buildRoutePlan({
        prompt: EXAMPLE_PROMPT,
        brief: EXAMPLE_BRIEF,
        resolvedScaffold: portfolio,
        generationMode: "init",
        buildIntent: "website",
      }),
      comparisonBudgetChars: 10_000,
    });
  return renderToStaticMarkup(
    <AtlasSourceProvider revision={atlasSourceRevision(root)}>
      <InitAtlasSheet sheet={sheet} exampleModes={exampleModes} />
    </AtlasSourceProvider>,
  );
}
