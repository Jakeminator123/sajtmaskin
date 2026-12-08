import { describe, expect, it } from "vitest";

import { getPreGenerationContractsConfigFromManifest } from "../../src/lib/ai-models/load-manifest";
import { detectProjectProviderEvidence } from "../../src/lib/gen/contract/project-provider-evidence";
import { resolveExistingDossierCorePlan } from "../../src/lib/gen/contract/provider-compatibility";
import { resolveDossierFilePath } from "../../src/lib/gen/dossiers/output-path";
import { getAllDossiers, getDossierFileContent } from "../../src/lib/gen/dossiers/registry";
import { defaultInjectionMode, type DossierEntry } from "../../src/lib/gen/dossiers/types";
import {
  checkUnprovenProviderCores,
  findUnprovenProviderCores,
  lockedFileFingerprint,
  type UnprovenCoreRow,
} from "./unproven-provider-cores";

const rules = getPreGenerationContractsConfigFromManifest().providerRules;

function verbatimPaths(entry: DossierEntry): string[] {
  return (entry.files ?? [])
    .filter((file) => defaultInjectionMode(file, entry) === "verbatim")
    .map((file) => file.path);
}

function toRow(entry: DossierEntry): UnprovenCoreRow {
  return {
    id: entry.id,
    class: entry.class,
    capability: entry.capability,
    providers: entry.providers ?? [],
    dependencies: entry.dependencies ?? [],
    verbatimFiles: verbatimPaths(entry),
  };
}

const catalog = getAllDossiers();
const rows = catalog.map(toRow);
const readCatalogFile = (id: string, path: string) => {
  const entry = catalog.find((candidate) => candidate.id === id);
  return entry ? getDossierFileContent(entry.class, entry.id, path) : null;
};

describe("locked files of connected blocks without package evidence (D16)", () => {
  it("finds the two blocks that call their provider with fetch", () => {
    expect(findUnprovenProviderCores(rows, rules)).toEqual(["mailchimp-newsletter", "visitor-counter"]);
  });

  it("agrees with the runtime: only those blocks hold a site whose locked files are older", () => {
    // A site built from an earlier catalog: every locked file differs from
    // today's, the rest is current, and package.json has the block's packages.
    const unproven = new Set(findUnprovenProviderCores(rows, rules));
    for (const entry of catalog.filter((candidate) => verbatimPaths(candidate).length > 0)) {
      const locked = new Set(verbatimPaths(entry));
      const files = [
        ...(entry.files ?? []).map((file) => ({
          path: resolveDossierFilePath(file.path).outputPath,
          content: `${getDossierFileContent(entry.class, entry.id, file.path) ?? ""}${
            locked.has(file.path) ? "\n// earlier catalog bytes\n" : ""
          }`,
        })),
        {
          path: "package.json",
          content: JSON.stringify({
            dependencies: Object.fromEntries((entry.dependencies ?? []).map((name) => [name, "*"])),
          }),
        },
      ];
      const plan = resolveExistingDossierCorePlan({
        contracts: [],
        projectFiles: files,
        projectProviderEvidence: detectProjectProviderEvidence(files, rules),
      });
      expect({ id: entry.id, held: plan.migrationRequired }).toEqual({
        id: entry.id,
        held: unproven.has(entry.id),
      });
    }
  });

  it("passes for the catalog as it is", () => {
    expect(checkUnprovenProviderCores({ rows, rules, readFile: readCatalogFile })).toEqual([]);
  });

  it("stops a changed locked file and says what it does to existing sites", () => {
    const errors = checkUnprovenProviderCores({
      rows,
      rules,
      readFile: (id, path) =>
        id === "visitor-counter" && path === "components/api/visits/route.ts"
          ? `${readCatalogFile(id, path)}\n// fix\n`
          : readCatalogFile(id, path),
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("visitor-counter: låst fil components/api/visits/route.ts har ändrats");
    expect(errors[0]).toContain("integration_migration_required");
    expect(errors[0]).toContain("§ Låsta filer i block utan paketbevis");
  });

  it("ignores line endings", () => {
    expect(lockedFileFingerprint("a\r\nb\r\n")).toBe(lockedFileFingerprint("a\nb\n"));
  });

  it("asks for fingerprints when a block joins the set and drops stale ones", () => {
    const newRow: UnprovenCoreRow = {
      id: "fetch-only",
      class: "hard",
      capability: "newsletter-subscribe",
      providers: ["mailchimp"],
      dependencies: [],
      verbatimFiles: ["components/api/x/route.ts"],
    };
    const errors = checkUnprovenProviderCores({
      rows: [newRow],
      rules,
      readFile: () => "export {};\n",
      fingerprints: { gone: { "a.ts": "0" } },
    });
    expect(errors).toEqual([
      expect.stringContaining("fetch-only: kopplat block utan paketbevis saknar fingeravtryck"),
      expect.stringContaining("gone: har fingeravtryck men är inte längre"),
    ]);
  });

  it("leaves a block alone once a package rule can prove its provider", () => {
    const proven: UnprovenCoreRow = {
      id: "stripe-like",
      class: "hard",
      capability: "payments",
      providers: ["stripe"],
      dependencies: ["stripe"],
      verbatimFiles: ["components/api/checkout-session/route.ts"],
    };
    expect(findUnprovenProviderCores([proven], rules)).toEqual([]);
  });
});
