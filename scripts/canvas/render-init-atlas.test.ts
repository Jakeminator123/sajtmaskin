// @vitest-environment node
import { existsSync } from "node:fs";
import { join } from "node:path";
import { load } from "cheerio";
import { describe, expect, it } from "vitest";
import { isStageId, stages, type StageId } from "../../src/app/demo/builder/canvas/stages";
import { stageEvidence } from "../../src/components/atlas/init-evidence";
import { buildInitSheet } from "../../src/lib/atlas/init-sheet";
import { atlasSourceRevision } from "../../src/lib/atlas/source-revision";
import { renderInitAtlas } from "./render-init-atlas";

describe("init-bladets export", () => {
  it("connects every node to its runtime owner and an existing test", () => {
    expect(isStageId(["brief"])).toBe(false);
    expect(isStageId("constructor")).toBe(false);
    for (const [id, stage] of Object.entries(stages)) {
      expect(isStageId(id)).toBe(true);
      for (const path of [stage.owner, stageEvidence[id as StageId].test]) {
        expect(existsSync(join(process.cwd(), path)), path).toBe(true);
      }
    }
  });

  it("embeds the registered starter images and keeps the live gallery paths intact", () => {
    const html = renderInitAtlas(process.cwd());
    const { scaffolds, dossiers, componentModules, policies } = buildInitSheet();
    expect(html).toContain("Samband och täckning");
    expect(html).toContain("Vad fick besökaren i de provade kundbyggena?");
    expect(html).toContain("Strandlinjens ateljé");
    expect(html).toContain("2026-11-30-initgenerering/prov/resultat.md");
    expect(html).toContain('href="/demo/builder?guide=rosa"');
    expect(html).toContain("Från kundens tre val till versionskontroll");
    const orderJson = load(html)('pre[aria-label="Exempel på byggval för tidsbokning"]').text();
    const choices = JSON.parse(orderJson);
    expect(choices).toMatchObject({
      buildTarget: "app",
      primaryDossierId: "calcom-booking",
      dossierIds: ["calcom-booking"],
      hero: { kind: "none" },
      style: "auto",
      tone: "auto",
    });
    expect(choices.excludedDossierIds).toContain("gallery-lightbox");
    expect(choices.variantId).toBeUndefined();
    expect(html).toContain(`/blob/${atlasSourceRevision(process.cwd())}/docs/plans/active/2026-11-30-initgenerering/prov/rosa-guiden.md`);
    expect(html).toContain("Ditt heroval");
    const { templateExamples, budgetExample } = buildInitSheet();
    expect(templateExamples[0].title).toMatch(/YoYo/i);
    expect(templateExamples[1].title).not.toBe("Task Manager");
    expect(templateExamples[2].title).toBeNull();
    for (const item of templateExamples) {
      expect(html).toContain(item.prompt);
      expect(html).toContain(item.reason);
    }
    expect(budgetExample).toMatchObject({
      full: ["intent"],
      truncated: ["brief"],
      dropped: ["inspiration"],
    });
    expect(html).toContain("truncatedBlockKeys");
    expect(html).toContain("Vilka av variantens stilråd följer med?");
    const example = buildInitSheet().portfolioPromptExample;
    expect(example?.block).toContain("dominant full-bleed project image");
    expect(example?.block).not.toMatch(/dark charcoal|occasional green accent/i);
    expect(html).toContain("X-Brief-Cache: hit");
    expect(policies.heavyWebsite).toBe("inspirational");
    expect(policies.heavyApp).toBe("structural");
    expect(html).toContain('aria-label="Kundprojektets paket och Fly-preview"');
    expect(html).toContain('data-package-choice="embla-carousel-react"');
    expect(html).toContain("lucide-react");
    expect(html).toContain("Komponentpaletten i byggprompten");
    expect(html).toContain("Helimport och mallinspiration");
    expect(html).toContain("Alla 3 mallar är avstängda efter granskning");
    expect(html).toContain("Jämför scaffoldlägen för");
    expect(html).toContain("Friare sidlayout");
    expect(html).toContain("Behåll grundstrukturen");
    expect(dossiers.find((d) => d.id === "vercel-analytics")).toMatchObject({
      requiresF3: false,
      mutedInDesign: true,
    });
    for (const entry of dossiers) expect(html).toContain('data-dossier="' + entry.id + '"');
    for (const { path } of componentModules) expect(html).toContain("<code>" + path + "</code>");
    expect(policies.verification).toContainEqual({ previewPolicy: "fidelity3", policy: "strict" });
    expect(html.match(/data:image\/webp;base64,/g)).toHaveLength(scaffolds.length);
    for (const scaffold of scaffolds) {
      expect(html).toContain('data-scaffold="' + scaffold.id + '"');
      expect(scaffold.preview?.imagePath).toBe("/demo/scaffold-previews/" + scaffold.id + ".webp");
      expect(scaffold.preview?.layout.map((view) => view.width)).toEqual([1120, 390]);
      for (const variant of scaffold.variants) {
        expect(html).toContain('data-variant="' + variant.id + '"');
      }
    }
  });
});
