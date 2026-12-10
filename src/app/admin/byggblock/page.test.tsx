import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildBuildingBlockAtlas } from "@/lib/atlas/building-blocks";
import BuildingBlocksPage from "./page";

async function render(params: Record<string, string> = {}) {
  return renderToStaticMarkup(await BuildingBlocksPage({ searchParams: Promise.resolve(params) }));
}

function shownIds(html: string): string[] {
  return [...html.matchAll(/data-block="([^"]+)"/g)].map(([, id]) => id);
}

describe("/admin/byggblock", () => {
  const atlas = buildBuildingBlockAtlas();

  it("visar varje block med status, val, samband och provkommando", async () => {
    const html = await render();
    expect(shownIds(html).sort()).toEqual(atlas.blocks.map((block) => block.id).sort());
    expect(html).toContain("Hårda byggblock: kopplade till en tjänst");
    expect(html).toContain("Mjuka byggblock: fristående");
    expect(html).toContain("Inte bekräftat");
    expect(html).toContain("Så väljs det");
    expect(html).toContain("Utesluter (samma förmåga, ett block per bygge)");
    expect(html).toContain("Räcker inte ensamt");
    expect(html).toContain("Provet använder blocket på en riktig sida, i demoläge.");
    expect(html).not.toContain("Saknar provsida");
    // Utan ordväg sägs att förmågan, inte blocket, kommer från modellen eller ett klick.
    expect(html).toContain("Ingen ordlista, ordflagga, scaffold eller Alina leder till förmågan.");
    expect(html).not.toContain("Blocket kommer bara från");
    expect(html).toContain("npm run dossiers:acceptance:materialize -- --id=calcom-booking --out=");
    expect(html).toContain("npm run dossiers:check-freshness");
  });

  it("filtrerar på hårt eller mjukt och på status", async () => {
    const hard = shownIds(await render({ klass: "hard" }));
    expect(hard.sort()).toEqual(atlas.blocks.filter((block) => block.kind === "hard").map((block) => block.id).sort());
    const unverified = shownIds(await render({ status: "unverified" }));
    expect(unverified.sort()).toEqual(
      atlas.blocks.filter((block) => block.proof.state === "unverified").map((block) => block.id).sort(),
    );
    expect(await render({ klass: "hard", status: "finns-inte" })).toContain("Inga byggblock matchar urvalet.");
  });
});
