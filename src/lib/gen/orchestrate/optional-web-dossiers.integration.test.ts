import { describe, expect, it, vi } from "vitest";
import { buildAddDossierMessage } from "@/lib/builder/dossier-id-request";
import { detectFollowUpCapabilities } from "@/lib/builder/follow-up-capability-detection";
import { completeProjectDependencies } from "../autofix/dep-completer";
import { buildCapabilityHints } from "../capability-inference";
import { buildCompleteProject } from "../export/project-scaffold";
import type { CodeFile } from "../parser";
import { getVariantsForScaffold } from "../scaffold-variants/registry";
import { resolveScaffoldOptionalDossiers } from "../scaffolds/optional-dossiers";
import { getScaffoldById } from "../scaffolds/registry";
import { mergeGeneratedProjectFiles } from "../stream/finalize-merge";
import { resolveOrchestrationBase } from "./resolve-base";

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { ...actual, FEATURES: { ...actual.FEATURES, useDossierPipeline: true } };
});

const newChoices = [
  ["landing-page", "content-comparison", "Jämför två verkstadstjänster."],
  ["saas-landing", "content-comparison", "Jämför Start och Team."],
  ["portfolio", "content-comparison", "Jämför ett arbetsprovs skiss och slutresultat."],
  ["blog", "reading-progress", "Visa var läsaren befinner sig i artikeln."],
  ["base-nextjs", "content-comparison", "Jämför två konfigurationer."],
] as const;

async function resolveOrder(
  scaffoldId: string,
  prompt: string,
  extra: Partial<Parameters<typeof resolveOrchestrationBase>[0]> = {},
) {
  const detected = detectFollowUpCapabilities(prompt, { mode: extra.generationMode ?? "init" });
  return resolveOrchestrationBase({
    prompt,
    originalCustomerPrompt: prompt,
    buildIntent: "website",
    generationMode: "init",
    scaffoldMode: "manual",
    scaffoldId,
    requestedDossierCapabilities: detected.capabilityIds,
    requestedCapabilityTiers: detected.tierByCapability,
    embeddingScaffoldMatch: false,
    ...extra,
  }, { includeRemoteUiRecipes: false });
}

const comparison = [
  'import { ContentComparison } from "@/components/content-comparison";',
  'export default function Page() {',
  '  return <main><ContentComparison label="Jämförelse" options={["Start", "Team"]}',
  '    rows={[{ label: "Arbetsytor", values: ["En", "Tre"] }]} /></main>;',
  '}',
].join("\n");

const article = [
  'import { ReadingProgress } from "@/components/reading-progress";',
  'export default function Page() {',
  '  return <main><ReadingProgress articleId="artikeln" /><article id="artikeln">',
  '    <h1>Att restaurera ett piano</h1><p>Bevara originalet när det går.</p>',
  '  </article></main>;',
  '}',
].join("\n");

// A version saved before the playable-piano dossier was removed (H14, ägarbeslut D2).
const legacyPianoFile: CodeFile = {
  path: "components/playable-piano.tsx",
  language: "tsx",
  content: '"use client";\nexport function PlayablePiano() {\n  return <section aria-label="Spelbart piano" />;\n}\n',
};
const legacyPianoPage = [
  'import { PlayablePiano } from "@/components/playable-piano";',
  'export default function Page() { return <main><h1>Gnalten</h1><PlayablePiano /></main>; }',
].join("\n");

const flyingObject = [
  '"use client";',
  'import { Float } from "@react-three/drei";',
  'import { ThreeCanvasShell } from "@/components/three-canvas-shell";',
  'function ObjectInFlight() {',
  '  return <Float speed={2}><mesh><octahedronGeometry args={[0.8]} /><meshNormalMaterial /></mesh></Float>;',
  '}',
  'export default function Page() {',
  '  return <main><h1>Gnalten</h1>',
  '    <ThreeCanvasShell className="h-52" ariaLabel="Svävande kristall"',
  '      fallback={<div className="grid h-full place-items-center"><span aria-hidden="true" className="size-20 rotate-45 bg-violet-500" /></div>}>',
  '      <ObjectInFlight />',
  '    </ThreeCanvasShell>',
  '  </main>;',
  '}',
].join("\n");

const plainPage = 'export default function Page() { return <main><h1>Vår verkstad</h1></main>; }';
const threePackages = ["three", "@react-three/fiber", "@react-three/drei"];
const newWebCapabilities = ["content-comparison", "reading-progress"];

function finalize(
  base: Awaited<ReturnType<typeof resolveOrder>>,
  page: string,
  previousFiles?: CodeFile[],
) {
  const generatedFiles: CodeFile[] = [{ path: "app/page.tsx", language: "tsx", content: page }];
  const merge = mergeGeneratedProjectFiles({
    chatId: "web-scaffold-block-probe",
    originalFilesJson: JSON.stringify(generatedFiles),
    generatedFiles,
    previousFiles,
    resolvedScaffold: base.resolvedScaffold,
    routePlan: base.routePlan,
    selectedDossiers: base.dossierSelection?.selected.map(({ entry }) => entry),
  });
  const result = completeProjectDependencies(JSON.parse(merge.filesJson) as CodeFile[]);
  const exported = buildCompleteProject(result.files);
  const pkg = JSON.parse(exported.find((file) => file.path === "package.json")!.content);
  return {
    exported,
    dependencies: pkg.dependencies as Record<string, string>,
  };
}

describe("valbara funktioner för webbscaffolds", () => {
  it.each(newChoices)("%s and its variants expose %s for %s", (id, dossierId) => {
    const scaffold = getScaffoldById(id)!;
    const variants = getVariantsForScaffold(id);
    expect(variants.length).toBeGreaterThan(0);
    for (const owner of [null, ...variants]) {
      const match = resolveScaffoldOptionalDossiers(scaffold, owner)
        .find((entry) => entry.id === dossierId);
      expect(match, owner?.id ?? id).toBeDefined();
    }
  });

  it.each(newChoices)("%s finalizes and exports the new Byggblock choice %s", async (id, dossierId, intent) => {
    const order = buildAddDossierMessage({ id: dossierId, label: intent });
    const base = await resolveOrder(id, order);
    expect(base.dossierSelection?.byCapability[dossierId]).toEqual([dossierId]);
    const result = finalize(base, dossierId === "reading-progress" ? article : comparison);
    expect(result.exported.some((file) => file.path === "components/" + dossierId + ".tsx")).toBe(true);
    for (const name of threePackages) expect(result.dependencies[name]).toBeUndefined();
  });

  it("uses the same new catalog capabilities from freeform", async () => {
    const compareOrder = "Bygg en sajt med en jämförelsematris för Start och Team.";
    const readingOrder = "Bygg ett bloggexempel med läsförlopp i artikeln.";
    const comparisonBase = await resolveOrder("saas-landing", compareOrder);
    const blog = await resolveOrder("blog", readingOrder);
    expect(comparisonBase.dossierSelection?.byCapability["content-comparison"]).toEqual(["content-comparison"]);
    expect(blog.dossierSelection?.byCapability["reading-progress"]).toEqual(["reading-progress"]);
  });

  it("builds the reconstructed Gnalten order with the 3D shell and leaves the piano to generated code (H14)", async () => {
    const order = "Bygg en upplevelsesajt för Gnalten med ett spelbart piano och ett flygande, tredimensionellt objekt. Låt besökaren spela piano direkt på sidan. Ge utformningen, rörelsen och kompositionen ett eget konstnärligt uttryck.";
    const base = await resolveOrder("landing-page", order);
    expect(base.dossierSelection?.byCapability["visual-3d"]).toEqual(["three-fiber-canvas"]);
    expect(base.dossierSelection?.byCapability["playable-piano"]).toBeUndefined();
    expect(base.dossierSelection?.byCapability["interactive-game"]).toBeUndefined();
    const result = finalize(base, flyingObject);
    expect(result.exported.map(({ path }) => path)).toContain("components/three-canvas-shell.tsx");
    expect(result.exported.map(({ path }) => path)).not.toContain("components/playable-piano.tsx");
    expect(result.dependencies).toMatchObject({
      "three": "0.185.1",
      "@react-three/fiber": "9.8.2",
      "@react-three/drei": "10.7.9",
    });
  });

  const savedScene = "components/scen.jsx";
  const importedFiles: CodeFile[] = [
    { path: "app/page.jsx", content: plainPage, language: "jsx" },
    { path: savedScene, content: 'export const draw = (canvas) => canvas.getContext("2d");', language: "jsx" },
    { path: "package.json", content: '{"dependencies":{"next":"16.4.6","react":"19.2.4","react-dom":"19.2.4"}}', language: "json" },
  ];
  const inheritedVisualChoices = ["visual-3d", "physics-3d"];
  const inheritedVisualContract = {
    baseVersionId: "imported", snapshotBrief: null, scaffoldId: null, variantId: null,
    routePlan: { existingRoutePaths: ["/"], existingShellRoutePaths: [] },
    capabilities: inheritedVisualChoices, qualityTarget: null, previewSessionId: null,
  };

  it.each([
    "Ersätt bara kontaktformuläret med två klickbara kontaktuppgifter. Behåll arkivfilmen, 3D-scenen och huvudrubriken precis som de är.",
    "Lägg till en prisrad under 3D-scenen och behåll hela scenen.",
    "Byt rubriken till 3D för nybörjare och visa nya kontaktuppgifter.",
    "Ändra priset men lägg inte till en ny 3D-scen.",
    "Behåll den rörliga 3D-scenen och lägg till telefonnumret.",
    "Fix the opening hours next to the 3D scene, and keep the existing scene.",
    "Ersätt 3D-scenen med en statisk bild på startsidan.",
    "Ändra inte bilden till en interaktiv 3D-scen.",
    "Ändra 3D-scenens färg till blått.",
    "Change the hero image for the existing 3D scene.",
    "Lägg till en knapp för att pausa den befintliga 3D-scenen.",
    "Add a heading and a button to switch between the existing canvas and a 3D model.",
  ])("does not add 3D tooling to a local imported follow-up (%s)", async (order) => {
    const base = await resolveOrder("landing-page", order, {
      generationMode: "followUp", importedRepoMode: true,
      previousFiles: importedFiles, previousFilesCount: importedFiles.length,
      previousFilePaths: importedFiles.map(({ path }) => path),
      brief: { requestedCapabilities: inheritedVisualChoices }, followUpContract: inheritedVisualContract,
    });
    expect(base.resolvedScaffold).toBeNull();
    expect(base.dossierRequestedCapabilities).not.toContain("visual-3d");
    expect(base.dossierRequestedCapabilities).not.toContain("physics-3d");
    expect(base.removedCapabilities).not.toContain("visual-3d");
    expect(base.capabilities).toMatchObject({ needs3D: false, needsPhysics: false, needsMotion: false });
    expect(base.capabilityHints ?? "").not.toContain("3D/WebGL detected");
    expect(base.capabilityHints ?? "").not.toContain("framer-motion");
    const result = finalize(base, plainPage, importedFiles);
    expect(result.exported.find(({ path }) => path === savedScene)).toEqual(importedFiles[1]);
    expect(result.exported.map(({ path }) => path)).not.toContain("components/three-canvas-shell.tsx");
    for (const name of threePackages) expect(result.dependencies[name]).toBeUndefined();
  });

  it("keeps preservation evidence and drops a semantic 3D request quoting the same unchanged scene", async () => {
    const preserve = "Behåll 3D-scenen.";
    const order = "Lägg till nya kontaktuppgifter. " + preserve;
    const base = await resolveOrder("landing-page", order, {
      generationMode: "followUp", importedRepoMode: true, previousFiles: importedFiles,
      customerIntent: {
        subject: null, requested: [{ capability: "visual-3d", description: "Add a 3D scene", evidence: "3D-scenen" }],
        excluded: [], preserve: [{ description: "Keep the existing scene", evidence: preserve }], references: [],
      },
      capabilityModifyHint: { capabilityIds: ["visual-3d"], references: ["3D-scenen"] },
    });
    expect(base.customerIntent?.requested).toEqual([]);
    expect(base.customerIntent?.preserve).toHaveLength(1);
    expect(base.capabilityModifyHint?.capabilityIds).toEqual([]);
    expect(base.dossierRequestedCapabilities).not.toContain("visual-3d");
  });

  it("grounds an independently ordered new 3D object without changing the existing scene", async () => {
    const newRequest = "Lägg till en vridbar modell av instrumentet";
    const order = "Behåll den gamla 3D-scenen och " + newRequest.toLowerCase() + ".";
    const base = await resolveOrder("landing-page", order, {
      generationMode: "followUp", importedRepoMode: true, previousFiles: importedFiles,
      customerIntent: { subject: null, excluded: [], preserve: [], references: [], requested: [
        { capability: "visual-3d", description: "Replace the old scene", evidence: "den gamla 3D-scenen" },
        { capability: "visual-3d", description: "Add a rotatable instrument model", evidence: newRequest.toLowerCase() },
      ] },
    });
    expect(base.customerIntent?.requested.map(({ description }) => description)).toEqual(["Add a rotatable instrument model"]);
    expect(base.dossierSelection?.byCapability["visual-3d"]).toEqual(["three-fiber-canvas"]);
  });

  it.each([
    "Lägg till en ny 3D-scen bredvid formuläret.",
    "Behåll bilden och lägg till ett tredimensionellt objekt.",
    "Byt ut arkivbilden mot en roterbar 3D-modell.",
    "Implement an interactive WebGL scene alongside the existing photo.",
    "En 3D-scen",
    "Lägg till en rubrik och en roterbar 3D-modell på startsidan.",
    "Lägg till en rubrik ovanför menyn och en roterbar 3D-modell på startsidan.",
    "Add a label, a rotatable 3D model and a button to pause its motion.",
    buildAddDossierMessage({ id: "three-fiber-canvas", label: "3D-scen (Three.js)" }),
  ])("stages a genuinely ordered new 3D implementation during follow-up (%s)", async (order) => {
    const base = await resolveOrder("landing-page", order, {
      generationMode: "followUp", importedRepoMode: true, previousFiles: importedFiles,
      followUpContract: inheritedVisualContract,
    });
    expect(base.dossierSelection?.byCapability["visual-3d"]).toEqual(["three-fiber-canvas"]);
    expect(base.dossierSelection?.byCapability["physics-3d"]).toBeUndefined();
    expect(base.capabilities.needs3D).toBe(true);
  });

  it.each([
    "Ändra bilden till en interaktiv 3D-scen",
    "Change the hero image to an interactive 3D scene",
  ])("uses an explicitly ordered 3D replacement with and without structured intent (%s)", async (order) => {
    const request = { capability: "visual-3d", description: "Replace the hero image with an interactive 3D scene", evidence: order };
    for (const customerIntent of [undefined, {
      subject: null, requested: [request], excluded: [], preserve: [], references: [],
    }]) {
      const base = await resolveOrder("landing-page", order, {
        generationMode: "followUp", previousFiles: importedFiles, customerIntent,
      });
      expect(base.dossierSelection?.byCapability["visual-3d"]).toEqual(["three-fiber-canvas"]);
      expect(base.capabilities.needs3D).toBe(true);
      if (customerIntent) expect(base.customerIntent?.requested).toEqual([request]);
    }
  });

  it("supports an explicit physics extension of an existing 3D scene", async () => {
    const base = await resolveOrder("landing-page", "Bygg ut 3D-scenen med verkliga kollisioner och gravitation.", {
      generationMode: "followUp", previousFiles: importedFiles,
    });
    expect(base.dossierSelection?.byCapability["visual-3d"]).toEqual(["three-fiber-canvas"]);
    expect(base.dossierSelection?.byCapability["physics-3d"]).toEqual(["three-fiber-physics"]);
  });

  it("keeps an ordinary canvas game out of the 3D stack", async () => {
    const base = await resolveOrder("landing-page", "Lägg till ett spel i en canvas.", {
      generationMode: "followUp", previousFiles: importedFiles,
    });
    expect(base.dossierSelection?.byCapability["interactive-game"]).toEqual(["interactive-game-loop"]);
    expect(base.dossierSelection?.byCapability["visual-3d"]).toBeUndefined();
  });

  it("retains the saved shell for a local edit and removes only a globally rejected capability", async () => {
    const files = finalize(await resolveOrder("landing-page", "Skapa en riktig 3D-scen."), flyingObject).exported;
    const existing = { generationMode: "followUp" as const, previousFiles: files,
      previousFilePaths: files.map(({ path }) => path), followUpContract: inheritedVisualContract };
    const shell = files.find(({ path }) => path === "components/three-canvas-shell.tsx");
    expect(shell).toBeDefined();
    const local = await resolveOrder("landing-page", "Justera avståndet runt 3D-scenen. Behåll den i övrigt.", existing);
    expect(local.dossierSelection?.byCapability["visual-3d"]).toBeUndefined();
    expect(local.removedDossierIds).toEqual([]);
    expect(finalize(local, flyingObject, files).exported.find(({ path }) => path === shell?.path)).toEqual(shell);
    const scopedRemoval = await resolveOrder("landing-page", "Ta bort all 3D från startsidan.", existing);
    expect(scopedRemoval.removedDossierIds).toEqual([]);
    expect(scopedRemoval.dossierSelection?.byCapability["visual-3d"]).toBeUndefined();
    const removal = await resolveOrder("landing-page", "Ta bort allt 3D från webbplatsen.", existing);
    expect(removal.removedCapabilities).toEqual(expect.arrayContaining(inheritedVisualChoices));
    expect(removal.removedDossierIds).toContain("three-fiber-canvas");
    expect(removal.dossierSelection?.byCapability["visual-3d"]).toBeUndefined();
  });

  it.each(["init", "followUp"] as const)("uses grounded customer intent during %s without a keyword", async (generationMode) => {
    const evidence = "Visa Standard och Plus sida vid sida";
    const prompt = evidence + " så kunden kan granska vad som ingår.";
    expect(detectFollowUpCapabilities(prompt, { mode: generationMode }).capabilityIds)
      .not.toContain("content-comparison");

    const base = await resolveOrder("landing-page", prompt, {
      generationMode,
      customerIntent: {
        subject: null,
        requested: [{ capability: "content-comparison", description: "Compare two options side by side", evidence }],
        excluded: [],
        preserve: [],
        references: [],
      },
    });
    expect(base.dossierSelection?.byCapability["content-comparison"]).toEqual(["content-comparison"]);
  });

  it("omits unasked web files even if a stale brief suggests them", async () => {
    const base = await resolveOrder("landing-page", "Gör en vanlig verkstadssida med adress och öppettider.", {
      brief: { requestedCapabilities: newWebCapabilities },
    });
    expect(base.effectiveBrief?.requestedCapabilities).toEqual([]);
    expect(base.dossierRequestedCapabilities).toEqual([]);
    const result = finalize(base, plainPage);
    for (const id of newWebCapabilities) {
      expect(base.dossierSelection?.byCapability[id]).toBeUndefined();
      expect(result.exported.map(({ path }) => path)).not.toContain("components/" + id + ".tsx");
    }
  });

  it("keeps a delivered web file during a neutral follow-up without restoring phantom choices", async () => {
    const delivered = buildAddDossierMessage({ id: "content-comparison", label: "Jämförelse" });
    const previousFiles = finalize(await resolveOrder("landing-page", delivered), comparison).exported;
    const savedComparison = previousFiles.find(({ path }) => path === "components/content-comparison.tsx");
    expect(savedComparison).toBeDefined();
    const base = await resolveOrder("landing-page", "Byt rubrik.", {
      generationMode: "followUp",
      persistedScaffoldId: "landing-page",
      previousFilesCount: previousFiles.length,
      previousFilePaths: previousFiles.map(({ path }) => path),
      brief: { requestedCapabilities: newWebCapabilities },
      followUpContract: {
        baseVersionId: "base",
        snapshotBrief: null,
        scaffoldId: "landing-page",
        variantId: null,
        routePlan: { existingRoutePaths: ["/"], existingShellRoutePaths: [] },
        capabilities: newWebCapabilities,
        qualityTarget: null,
        previewSessionId: null,
      },
    });
    expect(base.dossierSelection?.byCapability["content-comparison"]).toBeTruthy();
    expect(base.dossierSelection?.byCapability["reading-progress"]).toBeUndefined();
    const result = finalize(base, comparison.replace("Start", "Bas"), previousFiles);
    expect(result.exported.find(({ path }) => path === savedComparison?.path)?.content).toBe(savedComparison?.content);
  });

  it("keeps a saved playable-piano file as an ordinary project file after the dossier was removed (H14)", async () => {
    const saved = [
      ...finalize(await resolveOrder("landing-page", "Gör en enkel sida."), legacyPianoPage).exported
        .filter(({ path }) => path !== legacyPianoFile.path),
      legacyPianoFile,
    ];
    const base = await resolveOrder("landing-page", "Byt rubrik.", {
      generationMode: "followUp",
      persistedScaffoldId: "landing-page",
      previousFilesCount: saved.length,
      previousFilePaths: saved.map(({ path }) => path),
      brief: { requestedCapabilities: ["playable-piano"] },
      followUpContract: {
        baseVersionId: "base",
        snapshotBrief: null,
        scaffoldId: "landing-page",
        variantId: null,
        routePlan: { existingRoutePaths: ["/"], existingShellRoutePaths: [] },
        capabilities: ["playable-piano"],
        qualityTarget: null,
        previewSessionId: null,
      },
    });
    expect(base.dossierSelection?.byCapability["playable-piano"]).toBeUndefined();
    const result = finalize(base, legacyPianoPage.replace("Gnalten", "Fasett"), saved);
    expect(result.exported.find(({ path }) => path === legacyPianoFile.path)?.content).toBe(legacyPianoFile.content);
  });

  it.each([
    "Bygg en svensk webbplats där besökaren kan spela på piano.",
    "Build a website with a playable piano.",
    "Build a playable grand piano with keys that visitors can press.",
    "Give visitors a playable upright piano.",
    "Bygg ett spelbart elektriskt piano.",
    "Låt besökaren spela på en flygel.",
    "Låt mig spela på ett digitalt piano direkt på sidan.",
    "Bygg en webbplats där man kan spela digitalt piano.",
  ])("omits game guidance, 3D and a catalog block from a piano-only order (%s)", async (prompt) => {
    const base = await resolveOrder("landing-page", prompt);
    expect(base.capabilities.needsGame).toBe(false);
    expect(base.dossierSelection?.byCapability["interactive-game"]).toBeUndefined();
    expect(base.dossierSelection?.byCapability["playable-piano"]).toBeUndefined();
    expect(buildCapabilityHints(base.capabilities) ?? "").not.toContain("Game / playable mechanic requested");
    const result = finalize(base, plainPage);
    expect(result.exported.some(({ path }) => path === "components/playable-piano.tsx")).toBe(false);
    for (const name of threePackages) expect(result.dependencies[name]).toBeUndefined();
  });

  it("ignores an old catalog pick of the removed playable-piano (H14)", async () => {
    const order = buildAddDossierMessage({ id: "playable-piano", label: "Instrument" });
    const base = await resolveOrder("landing-page", order);
    expect(base.dossierSelection?.byCapability["playable-piano"]).toBeUndefined();
    expect(finalize(base, plainPage).exported.map(({ path }) => path)).not.toContain("components/playable-piano.tsx");
  });

  it.each(["init", "followUp"] as const)("keeps digital-piano sales copy free of the piano during %s", async (generationMode) => {
    const order = "Vi säljer digitalt piano till nybörjare som vill lära sig spela piano. Lägg till text om sortimentet.";
    const base = await resolveOrder("ecommerce", order, {
      generationMode,
      brief: { requestedCapabilities: ["playable-piano"] },
      capabilitiesPrompt: "Visa ett spelbart digitalt piano.",
    });

    expect(detectFollowUpCapabilities(order, { mode: generationMode }).capabilityIds).not.toContain("playable-piano");
    expect(base.dossierSelection?.byCapability["playable-piano"]).toBeUndefined();
    expect(finalize(base, plainPage).exported.map(({ path }) => path)).not.toContain("components/playable-piano.tsx");
  });

  it("keeps a separately requested game beside a playable piano", async () => {
    const base = await resolveOrder("landing-page", "Build a playable grand piano and a separate arcade game.");
    expect(base.capabilities.needsGame).toBe(true);
    expect(base.dossierSelection?.byCapability["interactive-game"]).toEqual(["interactive-game-loop"]);
  });

  it("keeps a game about pianos without adding an instrument the visitor can play", async () => {
    const base = await resolveOrder("landing-page", "Build a playable arcade game about grand pianos.");
    expect(base.dossierSelection?.byCapability["interactive-game"]).toEqual(["interactive-game-loop"]);
    expect(base.dossierSelection?.byCapability["playable-piano"]).toBeUndefined();
  });

  it("does not inject an inherited suggestion or its packages into a plain order", async () => {
    const base = await resolveOrder("landing-page", "Bygg en enkel svensk webbplats för en fiktiv verkstad. Skriv adress och öppettider som text.");
    const result = finalize(base, plainPage);
    const paths = result.exported.map(({ path }) => path);
    for (const id of ["content-comparison", "reading-progress", "playable-piano", "three-canvas-shell"]) {
      expect(paths).not.toContain("components/" + id + ".tsx");
    }
    for (const name of [...threePackages, "maplibre-gl"]) expect(result.dependencies[name]).toBeUndefined();
  });
});
