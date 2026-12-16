// @vitest-environment node
import { expect, it } from "vitest";
import { buildSketch } from "@/lib/alina-library/sketch/test-helpers";
import { parseSketch } from "@/lib/alina-library/sketch/schema";
import { DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { initialSketch, suggestSectionBlocks } from "./sketch-sections";
import { readSourceSeeds, resolveSketchSources } from "./sources.server";
import { getAllDossiers } from "@/lib/gen/dossiers/registry";
import { planSketchBuild, sketchDossierLookup, sketchDossierResolver } from "./sketch-build-plan";
import { acceptanceFrozen } from "./__fixtures__/sketch-acceptance";

it("uses the chosen palette, a real bundled reference and a free gallery slot", async () => {
  const base = initialSketch({ choices: { ...DEFAULT_INIT_BUILD_CHOICES, colorMode: "dark" },
    theme: { designThemePreset: "blue", themeColors: null } });
  expect(parseSketch(base)?.tokens).toMatchObject({ mode: "dark", primary: expect.any(String) });
  const original = buildSketch([
    { op: "add_part", kind: "section", title: "Kontorshotell i Vasastan" },
    { op: "add_part", kind: "section", title: "Lediga kontorsrum", effects: [{ id: "scroll-reveal" }] },
    { op: "add_part", kind: "section", title: "Det här ingår" },
    { op: "add_part", kind: "section", title: "Bildgalleri" },
    { op: "add_part", kind: "section", title: "Läge och boka visning" },
  ]);
  const sketch = suggestSectionBlocks(original);
  expect(sketch.parts[3].source).toBeNull();
  expect(suggestSectionBlocks(original, sketch)).toBe(original);
  const result = await resolveSketchSources(sketch, AbortSignal.timeout(10_000), { env: "preview" });
  expect(result).toMatchObject({ ok: true, sources: { items: [
    { item: "@sajtmaskin/saas-hero", use: "reference", provider: "catalogue" },
  ] } });
  if (!result.ok || !result.sources) throw new Error("Missing source");
  const read = await readSourceSeeds(result.sources, AbortSignal.timeout(10_000), { env: "preview" });
  if (!read.ok) throw new Error(read.reason);
  const frozen = acceptanceFrozen();
  const entries = getAllDossiers();
  const plan = planSketchBuild({ ...frozen, basis: { ...frozen.basis, sketch,
    choices: { ...DEFAULT_INIT_BUILD_CHOICES, dossierIds: ["gallery-lightbox"] } } },
    { dossierFor: sketchDossierResolver(entries), dossierById: sketchDossierLookup(entries), sourceSeeds: read.seeds });
  expect(plan?.sourceSeeds).toContain("SaasHero");
  expect(plan?.choices.dossierIds).toEqual(["gallery-lightbox", "motion-reveal"]);
  expect(plan?.expect.parts).toHaveLength(5);
  expect(plan?.expect.parts[3].dossierId).toBe("gallery-lightbox");
  expect(plan?.orderText).toContain("shadcn Card and Button");
}, 15_000);
