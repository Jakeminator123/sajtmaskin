import { describe, expect, it, vi } from "vitest";
import { buildAddDossierMessage } from "@/lib/builder/dossier-id-request";
import { detectFollowUpCapabilities } from "@/lib/builder/follow-up-capability-detection";
import { buildDossierAcceptanceProject } from "../dossiers/acceptance-project";
import { applyBaselinePackageJsonMerge, buildCompleteProject } from "../export/project-scaffold";
import { buildFollowUpContract } from "../orchestration-snapshot";
import type { CodeFile } from "../parser";
import { getVariantsForScaffold } from "../scaffold-variants/registry";
import { resolveScaffoldOptionalDossiers } from "../scaffolds/optional-dossiers";
import { getScaffoldById } from "../scaffolds/registry";
import type { ScaffoldId } from "../scaffolds/types";
import { mergeGeneratedProjectFiles } from "../stream/finalize-merge";
import { resolveOrchestrationBase } from "./resolve-base";

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { ...actual, FEATURES: { ...actual.FEATURES, useDossierPipeline: true } };
});

const cases = [
  ["app-shell", "app", "record-csv-export", "Bygg en app med en orderkö. Låt användaren exportera den visade tabellen som CSV."],
  ["auth-pages", "app", "password-requirements", "Bygg en registreringssida. Visa lösenordskraven bredvid registreringsfältet."],
  ["dashboard", "app", "record-csv-export", "Bygg en instrumentpanel. Lägg till CSV-export för de filtrerade raderna."],
  ["ecommerce", "website", "product-comparison", "Bygg en butik för väskor. Besökaren ska kunna jämföra två produkter ur katalogen."],
  ["projekt-bas-app", "app", "local-text-draft", "Bygg ett enkelt verktyg för anteckningar. Spara användarens utkast i webbläsaren."],
] as const satisfies readonly (readonly [ScaffoldId, "app" | "website", string, string])[];

const groundedCases = [
  ["dashboard", "app", "record-csv-export", "Ge mig en knapp för att få de markerade raderna i CSV-format.", "export the selected rows to a CSV download"],
  ["auth-pages", "app", "password-requirements", "Säg till under registreringsfältet när minsta tillåtna antal tecken är uppnått.", "show live password requirements under the signup input"],
  ["ecommerce", "website", "product-comparison", "Ställ den röda och den blå väskans mått sida vid sida.", "let shoppers compare catalog product dimensions side by side"],
  ["projekt-bas-app", "app", "local-text-draft", "Låt anteckningen ligga kvar så att jag kan fortsätta skriva efter en omladdning på samma enhet.", "save the draft in this browser to continue after reloading"],
] as const satisfies readonly (readonly [ScaffoldId, "app" | "website", string, string, string])[];

function groundedIntent(capability: string, description: string, evidence: string) {
  return {
    subject: null, requested: [{ capability, description, evidence }], excluded: [], preserve: [], references: [],
  };
}

function mountedPage(id: string): CodeFile {
  const page = buildDossierAcceptanceProject(id).files.find((file) => file.path === "app/dossier-acceptance/page.tsx");
  if (!page) throw new Error("Missing mounted acceptance page for " + id);
  return page;
}

function dependencies(files: readonly CodeFile[]): Record<string, string> {
  const pkg = files.find((file) => file.path === "package.json");
  if (!pkg) throw new Error("Missing package.json");
  return JSON.parse(pkg.content).dependencies;
}

async function resolveOrder(
  scaffoldId: ScaffoldId,
  buildIntent: "app" | "website",
  prompt: string,
  extra: Partial<Parameters<typeof resolveOrchestrationBase>[0]> = {},
) {
  return resolveOrchestrationBase({
    prompt,
    originalCustomerPrompt: prompt,
    buildIntent,
    generationMode: "init",
    scaffoldMode: scaffoldId === "projekt-bas-app" ? "off" : "manual",
    scaffoldId,
    requestedDossierCapabilities: detectFollowUpCapabilities(prompt, { mode: "init" }).capabilityIds,
    embeddingScaffoldMatch: false,
    ...extra,
  }, { includeRemoteUiRecipes: false });
}

function finalizeOrder(
  order: Awaited<ReturnType<typeof resolveOrder>>,
  generatedPage: string,
  previousFiles?: CodeFile[],
) {
  const generatedFiles: CodeFile[] = [{ path: "app/page.tsx", language: "tsx", content: generatedPage }];
  const merged = mergeGeneratedProjectFiles({
    chatId: "optional-app-build",
    originalFilesJson: JSON.stringify(generatedFiles),
    generatedFiles,
    previousFiles,
    resolvedScaffold: order.resolvedScaffold,
    routePlan: order.routePlan,
    selectedDossiers: order.dossierSelection?.selected.map(({ entry }) => entry),
  });
  const saved = applyBaselinePackageJsonMerge(JSON.parse(merged.filesJson) as CodeFile[]);
  return { saved, exported: buildCompleteProject(saved) };
}

describe("valbara funktioner för app- och handelsscaffolds", () => {
  it.each(cases)("%s offers its new function in every registered variant", async (scaffoldId, intent, id, prompt) => {
    const scaffold = getScaffoldById(scaffoldId)!;
    const variants = getVariantsForScaffold(scaffoldId);
    expect(variants.length).toBeGreaterThan(0);
    for (const variant of [undefined, ...variants]) {
      expect(resolveScaffoldOptionalDossiers(scaffold, variant).map((entry) => entry.id)).toContain(id);
    }
    const order = await resolveOrder(scaffoldId, intent, prompt);
    expect(order.resolvedScaffold?.id).toBe(scaffoldId);
    expect(order.dossierSelection?.byCapability[id]).toEqual([id]);

    const result = finalizeOrder(order, mountedPage(id).content);
    for (const files of [result.saved, result.exported]) {
      expect(files.find((file) => file.path === `components/${id}.tsx`)).toBeDefined();
      expect(files.find((file) => file.path === "app/page.tsx")?.content).toContain(`@/components/${id}`);
      expect(dependencies(files)["csv-stringify"]).toBe(id === "record-csv-export" ? "^6.9.0" : undefined);
    }
  });

  describe.each(["init", "followUp"] as const)("grounded customer intent during %s", (generationMode) => {
    it.each(groundedCases)("selects the explicitly requested %s capability without a keyword match", async (scaffoldId, intent, id, prompt, description) => {
      expect(detectFollowUpCapabilities(prompt, { mode: generationMode }).capabilityIds).not.toContain(id);
      const order = await resolveOrder(scaffoldId, intent, prompt, {
        generationMode,
        customerIntent: groundedIntent(id, description, prompt),
      });
      expect(order.dossierSelection?.byCapability[id]).toEqual([id]);
      const { saved, exported } = finalizeOrder(order, mountedPage(id).content);
      expect(saved.some((file) => file.path === `components/${id}.tsx`)).toBe(true);
      expect(exported.some((file) => file.path === `components/${id}.tsx`)).toBe(true);
      if (id === "record-csv-export") expect(dependencies(exported)["csv-stringify"]).toBe("^6.9.0");
    });

    it.each(groundedCases)("ignores earlier intent and a speculative brief for %s", async (scaffoldId, intent, id, oldPrompt, description) => {
      const currentPrompt = "Uppdatera bara den synliga rubriken till Översikt.";
      const order = await resolveOrder(scaffoldId, intent, currentPrompt, {
        generationMode,
        customerIntent: groundedIntent(id, description, oldPrompt),
        brief: { requestedCapabilities: [id] },
        requestedDossierCapabilities: [id],
        followUpContract: buildFollowUpContract({ snapshot: { requestedCapabilities: [id] }, persistedScaffoldId: scaffoldId }),
      });
      expect(order.dossierSelection?.byCapability[id]).toBeUndefined();
      const { saved, exported } = finalizeOrder(order, 'export default function Page() { return <main><h1>Översikt</h1></main>; }');
      for (const files of [saved, exported]) {
        expect(files.some((file) => file.path === `components/${id}.tsx`)).toBe(false);
        expect(dependencies(files)["csv-stringify"]).toBeUndefined();
      }
    });
  });

  it.each(groundedCases)("preserves the already delivered %s component in a neutral follow-up", async (scaffoldId, intent, id, prompt, description) => {
    const generated = mountedPage(id).content;
    const init = await resolveOrder(scaffoldId, intent, prompt, { customerIntent: groundedIntent(id, description, prompt) });
    const before = finalizeOrder(init, generated).saved;
    const blockPath = `components/${id}.tsx`;
    const previousBlock = before.find((file) => file.path === blockPath);
    expect(previousBlock).toBeDefined();

    const update = await resolveOrder(scaffoldId, intent, "Byt bara rubriken till Befintlig tjänst.", {
      generationMode: "followUp",
      previousFiles: before,
      previousFilePaths: before.map((file) => file.path),
      followUpContract: buildFollowUpContract({ snapshot: { requestedCapabilities: [id] }, persistedScaffoldId: scaffoldId }),
    });
    expect(update.dossierSelection?.byCapability[id]).toEqual([id]);
    const revised = generated.replace(/<h1>[^<]+<\/h1>/, "<h1>Befintlig tjänst</h1>");
    const { saved, exported } = finalizeOrder(update, revised, before);
    expect(saved.find((file) => file.path === blockPath)?.content).toBe(previousBlock?.content);
    expect(exported.find((file) => file.path === "app/page.tsx")?.content).toContain("<h1>Befintlig tjänst</h1>");
    if (id === "record-csv-export") expect(dependencies(exported)["csv-stringify"]).toBe("^6.9.0");
  });

  it("accepts the existing Byggblock order without relying on prompt wording", async () => {
    const order = buildAddDossierMessage({ id: "record-csv-export", label: "Rapportfil" });
    const base = await resolveOrder("dashboard", "app", order);
    expect(base.dossierSelection?.byCapability["record-csv-export"]).toEqual(["record-csv-export"]);
  });

  it("keeps CSV code and package out of a dashboard ordered with a table only", async () => {
    const order = await resolveOrder("dashboard", "app", "Bygg en instrumentpanel. Visa bara mina senaste ordrar som en tabell, utan CSV-export.", {
      brief: { requestedCapabilities: ["record-csv-export"] },
      requestedDossierCapabilities: ["record-csv-export"],
    });
    expect(order.dossierSelection?.byCapability["record-csv-export"]).toBeUndefined();
    const result = finalizeOrder(order, 'export default function Page() { return <main><h1>Senaste ordrar</h1></main>; }');
    for (const files of [result.saved, result.exported]) {
      expect(files.some((file) => file.path === "components/record-csv-export.tsx")).toBe(false);
      expect(dependencies(files)["csv-stringify"]).toBeUndefined();
    }
  });
});
