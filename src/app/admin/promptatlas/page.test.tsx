import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PROMPT_ATLAS_SCENARIO } from "@/lib/atlas/prompt-atlas";
import PromptAtlasPage from "./page";

async function render(params: Record<string, string>) {
  return renderToStaticMarkup(await PromptAtlasPage({ searchParams: Promise.resolve(params) }));
}

describe("/admin/promptatlas", () => {
  it("renders the static core, the live dynamic sections and the decision chains", async () => {
    const html = await render({ scaffold: "landing-page", variant: "hero-fullbleed-bg", look: "look-sera" });
    expect(html).toContain("config/prompt-core/00-core-contract.md");
    expect(html).toContain("## Scaffold Variant (this generation)");
    expect(html).toContain("## Locked Look");
    expect(html).toContain("Integrationer: vem bestämmer");
    expect(html).toContain("Herobild");
    expect(html).toMatch(/<option value="hero-fullbleed-bg"[^>]*selected=""/);
  });

  it("says which production scenario it renders", async () => {
    const html = await render({});
    expect(html).toContain(PROMPT_ATLAS_SCENARIO.label);
    expect(html).toContain(`buildIntent: ${PROMPT_ATLAS_SCENARIO.buildIntent}`);
    expect(html).toContain(`scaffoldMode: ${PROMPT_ATLAS_SCENARIO.scaffoldMode}`);
  });
});
