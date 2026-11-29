import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { InitAtlasSheet } from "../../src/components/atlas/init-atlas-sheet";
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
  return renderToStaticMarkup(<InitAtlasSheet sheet={sheet} />);
}
