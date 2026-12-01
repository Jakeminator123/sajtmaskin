import { describe, expect, it, vi } from "vitest";
import { buildAddDossierMessage } from "@/lib/builder/dossier-id-request";
import { completeProjectDependencies } from "../autofix/dep-completer";
import { getAllDossiers } from "../dossiers/registry";
import { buildCompleteProject } from "../export/project-scaffold";
import type { CodeFile } from "../parser";
import { getVariantsForScaffold } from "../scaffold-variants/registry";
import { resolveScaffoldOptionalDossiers } from "../scaffolds/optional-dossiers";
import { getAllScaffolds, getScaffoldById } from "../scaffolds/registry";
import { mergeGeneratedProjectFiles } from "../stream/finalize-merge";
import { resolveOrchestrationBase } from "./resolve-base";

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { ...actual, FEATURES: { ...actual.FEATURES, useDossierPipeline: true } };
});

const address = "Kungsgatan 1, Stockholm";
const hours = "Tisdag till lördag kl. 17–22";
const baseOrder = `Bygg en enkel svensk startsida för restaurang Kajbordet. Visa ${hours} och ${address} under Hitta hit.`;
const mapOrder = `${baseOrder} Lägg till en interaktiv karta där besökaren kan öppna en markör för restaurangen. Använd koordinaterna 59.3365, 18.0732 i detta prov.`;
const addressOnlyOrder = `${baseOrder} Håll öppettid och besöksadress som text.`;

async function resolveOrder(prompt: string, extra: Partial<Parameters<typeof resolveOrchestrationBase>[0]> = {}) {
  return resolveOrchestrationBase({
    prompt,
    originalCustomerPrompt: prompt,
    buildIntent: "website",
    generationMode: "init",
    scaffoldMode: "manual",
    scaffoldId: "landing-page",
    embeddingScaffoldMatch: false,
    ...extra,
  }, { includeRemoteUiRecipes: false });
}

const mapComponent = `<MapDisplay
  title="Hitta till Kajbordet"
  markers={[{ name: "Kajbordet", lat: 59.3365, lng: 18.0732, description: "${address}" }]}
/>`;

function assembleExport(base: Awaited<ReturnType<typeof resolveOrder>>, withMap: boolean) {
  // Fixed model output for the order. The regular finalizer supplies the complete
  // canonical dossier file and the export receives the finalized project files.
  const generatedFiles: CodeFile[] = [{
    path: "app/page.tsx", language: "tsx",
    content: `${withMap ? 'import { MapDisplay } from "@/components/map-display";' : ""}
export default function Page() {
  return <main><h1>Kajbordet</h1><section id="hitta-hit"><h2>Hitta hit</h2>
    <address>${address}</address><p>${hours}</p>
    ${withMap ? mapComponent : ""}
  </section></main>;
}`,
  }];
  const merge = mergeGeneratedProjectFiles({
    chatId: "restaurant-dossier-pilot",
    originalFilesJson: JSON.stringify(generatedFiles),
    generatedFiles,
    resolvedScaffold: base.resolvedScaffold,
    routePlan: base.routePlan,
    selectedDossiers: base.dossierSelection?.selected.map(({ entry }) => entry),
  });
  const finalized = completeProjectDependencies(JSON.parse(merge.filesJson) as CodeFile[]);
  const exported = buildCompleteProject(finalized.files);
  const pkg = JSON.parse(exported.find((file) => file.path === "package.json")!.content);
  return { finalized: finalized.files, exported, dependencies: pkg.dependencies as Record<string, string> };
}

describe("optional scaffold dossiers", () => {
  it("only references registered dossier IDs across all scaffold and variant owners", () => {
    const ids = new Set(getAllDossiers().map(({ id }) => id));
    for (const scaffold of getAllScaffolds()) {
      const ownedVariants = getVariantsForScaffold(scaffold.id);
      for (const owner of [scaffold, ...ownedVariants]) {
        const choices = owner.optionalDossierIds ?? [];
        expect(new Set(choices).size, owner.id).toBe(choices.length);
        for (const id of choices) expect(ids.has(id), owner.id + " / " + id).toBe(true);
      }
    }
  });

  it("inherits the scaffold pick and deduplicates variant picks", () => {
    const scaffold = getScaffoldById("landing-page")!;
    const variant = getVariantsForScaffold(scaffold.id)[0]!;
    expect(resolveScaffoldOptionalDossiers(scaffold, variant).map(({ id }) => id)).toContain("maplibre-map");
    const inherited = resolveScaffoldOptionalDossiers(scaffold).map(({ id }) => id);
    const extra = { ...variant, optionalDossierIds: ["maplibre-map", "gallery-lightbox"] };
    expect(resolveScaffoldOptionalDossiers(scaffold, extra).map(({ id }) => id))
      .toEqual([...inherited, "gallery-lightbox"]);
    expect(resolveScaffoldOptionalDossiers(scaffold, { ...extra, scaffoldId: "blog" }).map(({ id }) => id))
      .toEqual(inherited);
  });

  it("delivers the map only for the explicit Swedish map order", async () => {
    const mapBase = await resolveOrder(mapOrder);
    expect(mapBase.dossierSelection?.byCapability["map-display"]).toEqual(["maplibre-map"]);
    const positive = assembleExport(mapBase, true);
    expect(positive.finalized.map((file) => file.path)).toContain("components/map-display.tsx");
    expect(positive.exported.find((file) => file.path === "app/page.tsx")?.content).toContain(mapComponent);
    expect(positive.dependencies["maplibre-gl"]).toBe("^6");

    const textBase = await resolveOrder(addressOnlyOrder, {
      brief: { requestedCapabilities: ["map-display", "visual-3d"] },
      requestedDossierCapabilities: ["map-display"],
      capabilitiesPrompt: mapOrder,
    });
    expect(textBase.dossierSelection?.byCapability["map-display"]).toBeUndefined();
    expect(textBase.dossierSelection?.byCapability["visual-3d"]).toBeUndefined();
    expect(textBase.dossierRequestedCapabilities).toEqual([]);
    expect(textBase.effectiveBrief?.requestedCapabilities).toEqual([]);
    const negative = assembleExport(textBase, false);
    expect(negative.finalized.map((file) => file.path)).not.toContain("components/map-display.tsx");
    expect(negative.exported.find((file) => file.path === "app/page.tsx")?.content).toContain(address);
    expect(negative.dependencies["maplibre-gl"]).toBeUndefined();
    expect(negative.dependencies.three).toBeUndefined();
    expect(negative.dependencies["@react-three/fiber"]).toBeUndefined();
  });

  it.each(["raw order", "picked dossier"])(
    "keeps explicitly ordered visual 3D independent of the map choice (%s)", async (source) => {
      const base = await resolveOrder(source === "raw order"
        ? addressOnlyOrder + " Lägg till ett svävande 3D-objekt i WebGL i öppningen."
        : addressOnlyOrder, {
        brief: { requestedCapabilities: ["map-display", "visual-3d"] },
        ...(source === "picked dossier" ? { initBuildChoices: { dossierIds: ["three-fiber-canvas"] } } : {}),
      });
      expect(base.dossierSelection?.byCapability["visual-3d"]).toEqual(["three-fiber-canvas"]);
      expect(base.dossierSelection?.byCapability["map-display"]).toBeUndefined();
      expect(base.effectiveBrief?.requestedCapabilities).toEqual(["visual-3d"]);
      const exported = assembleExport(base, false);
      expect(exported.dependencies.three).toBeDefined();
      expect(exported.dependencies["maplibre-gl"]).toBeUndefined();
    },
  );

  it.each(["init", "followUp"] as const)("uses grounded marker requests during %s without a map keyword", async (generationMode) => {
    const evidence = "zooma och klicka på en markör för restaurangen";
    const prompt = "Visa var vi finns så besökaren kan " + evidence + ".";
    const base = await resolveOrder(prompt, {
      generationMode,
      customerIntent: {
        subject: null,
        requested: [{ capability: "map-display", description: "Interactive location marker", evidence }],
        excluded: [],
        preserve: [],
        references: [],
      },
    });
    expect(base.dossierSelection?.byCapability["map-display"]).toEqual(["maplibre-map"]);
    expect(assembleExport(base, true).dependencies["maplibre-gl"]).toBe("^6");
  });

  it("does not revive a stale brief capability when final filtering returns an empty list", async () => {
    const base = await resolveOrder(addressOnlyOrder, {
      brief: { requestedCapabilities: ["carousel"] },
    });
    expect(base.dossierRequestedCapabilities).toEqual([]);
    expect(base.dossierSelection?.selected).toEqual([]);
  });

  it("keeps the existing explicit Byggblock route usable without map keywords", async () => {
    const order = buildAddDossierMessage({ id: "maplibre-map", label: "Hitta oss" });
    const base = await resolveOrder(order);
    expect(base.dossierSelection?.byCapability["map-display"]).toEqual(["maplibre-map"]);
  });
});
