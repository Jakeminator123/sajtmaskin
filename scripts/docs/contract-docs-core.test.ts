import { beforeAll, describe, expect, it } from "vitest";

import { OPENCLAW_POWER_IDS, OPENCLAW_POWER_META } from "../../src/lib/openclaw/powers";
import { parseDecisionRows, renderAlinaRegister } from "./alina-register";
import {
  buildGeneratedDocs,
  EXPECTED_GENERATED_DOC_PATHS,
  findContractDocDrift,
  GENERATED_DOC_FAMILIES,
  loadContractDocInputs,
} from "./contract-docs-core.mjs";

type ContractDocInputs = Awaited<ReturnType<typeof loadContractDocInputs>>;
type GeneratedDocs = Awaited<ReturnType<typeof buildGeneratedDocs>>;

function canChangeWorkingDirectory(): boolean {
  try {
    process.chdir(process.cwd());
    return true;
  } catch {
    return false;
  }
}

let inputs: ContractDocInputs;
let baselineDocs: GeneratedDocs;

// Builds every generated doc family once; this takes several seconds and hit
// the default 10 s hook timeout when the machine was busy.
beforeAll(async () => {
  inputs = await loadContractDocInputs();
  baselineDocs = await buildGeneratedDocs(inputs);
}, 60_000);

describe("contract docs source coverage", () => {
  it("declares and renders exactly the eight generated families", () => {
    const declared = Object.values(GENERATED_DOC_FAMILIES)
      .map((entry) => entry.output)
      .sort();

    expect(declared).toEqual(EXPECTED_GENERATED_DOC_PATHS);
    expect([...baselineDocs.keys()].sort()).toEqual(EXPECTED_GENERATED_DOC_PATHS);
  });

  it("changes capability output when dossier capability ownership changes", async () => {
    const dossiers = structuredClone(inputs.dossiers);
    const dossier = dossiers[0];
    if (!dossier) throw new Error("expected at least one dossier");
    dossier.capability = `${dossier.capability}-changed`;

    const changed = await buildGeneratedDocs({ dossiers });

    expect(changed.get(GENERATED_DOC_FAMILIES.capabilities.output)).not.toBe(
      baselineDocs.get(GENERATED_DOC_FAMILIES.capabilities.output),
    );
  });

  it("changes dossier output when a dossier manifest field changes", async () => {
    const dossiers = structuredClone(inputs.dossiers);
    const dossier = dossiers[0];
    if (!dossier) throw new Error("expected at least one dossier");
    dossier.label = `${dossier.label} changed`;

    const changed = await buildGeneratedDocs({ dossiers });

    expect(changed.get(GENERATED_DOC_FAMILIES.dossiers.output)).not.toBe(
      baselineDocs.get(GENERATED_DOC_FAMILIES.dossiers.output),
    );
  });

  it("projects explicit dossier verification status", () => {
    const generated = baselineDocs.get(GENERATED_DOC_FAMILIES.dossiers.output);
    const calcomRow = generated
      ?.split("\n")
      .find((line: string) => line.includes("| `calcom-booking` "));

    // Read the expected values from the manifest: acceptance runs move them
    // (calcom-booking became `accepted` in #2157), so a date here goes stale.
    type DossierVerification = { id: string; verificationStatus?: string; lastVerified?: string };
    const calcom = (inputs.dossiers as DossierVerification[]).find(
      (dossier) => dossier.id === "calcom-booking",
    );
    if (!calcom?.lastVerified) throw new Error("expected calcom-booking with lastVerified");
    const status = calcom.verificationStatus ?? "unverified";
    const pattern = new RegExp(
      String.raw`\|\s*\x60${status}\x60\s*\|\s*\x60${calcom.lastVerified}\x60\s*\|`,
      "u",
    );

    expect(generated).toContain("| Verification status | Last verified |");
    expect(calcomRow).toMatch(pattern);
  });

  // The env table read a manifest field that no longer exists and printed
  // `none` for every dossier, while the drift check stayed green.
  it("projects demoDescription into the dossier env policy table", async () => {
    const envRows = (docs: GeneratedDocs) =>
      (docs.get(GENERATED_DOC_FAMILIES.policies.output) ?? "")
        .split("## Dossier environment enforcement")[1]
        ?.split("\n")
        .filter((line: string) => /^\| `/u.test(line)) ?? [];
    type DossierInput = { id: string; demoDescription?: string; envVars?: unknown[] };
    const described = (inputs.dossiers as DossierInput[]).find(
      (dossier) => dossier.demoDescription && dossier.envVars?.length,
    );
    if (!described) throw new Error("expected a dossier with env keys and demoDescription");
    const rowsFor = (docs: GeneratedDocs) =>
      envRows(docs).filter((line: string) => line.startsWith(`| \`${described.id}\` `));

    expect(rowsFor(baselineDocs).length).toBeGreaterThan(0);
    for (const row of rowsFor(baselineDocs)) expect(row).toMatch(/\|\s*Yes\s*\|$/u);

    const dossiers = structuredClone(inputs.dossiers) as DossierInput[];
    delete dossiers.find((dossier) => dossier.id === described.id)!.demoDescription;
    const changed = await buildGeneratedDocs({ dossiers });
    for (const row of rowsFor(changed)) expect(row).toMatch(/\|\s*No\s*\|$/u);
  });

  it("changes scaffold output when a scaffold manifest field changes", async () => {
    const scaffolds = structuredClone(inputs.scaffolds);
    const scaffold = scaffolds[0];
    if (!scaffold) throw new Error("expected at least one scaffold");
    scaffold.label = `${scaffold.label} changed`;

    const changed = await buildGeneratedDocs({ scaffolds });

    expect(changed.get(GENERATED_DOC_FAMILIES.scaffolds.output)).not.toBe(
      baselineDocs.get(GENERATED_DOC_FAMILIES.scaffolds.output),
    );
  });

  it("changes variant output when a variant source field changes", async () => {
    const variants = structuredClone(inputs.variants);
    const variant = variants[0];
    if (!variant) throw new Error("expected at least one variant");
    variant.label = `${variant.label} changed`;

    const changed = await buildGeneratedDocs({ variants });

    expect(changed.get(GENERATED_DOC_FAMILIES.variants.output)).not.toBe(
      baselineDocs.get(GENERATED_DOC_FAMILIES.variants.output),
    );
  });

  it("changes variant output when a hidden runtime-consumed field changes", async () => {
    const variants = structuredClone(inputs.variants);
    const variant = variants[0];
    if (!variant) throw new Error("expected at least one variant");
    variant.promptHints = [...variant.promptHints, "hidden field changed"];

    const changed = await buildGeneratedDocs({ variants });

    expect(changed.get(GENERATED_DOC_FAMILIES.variants.output)).not.toBe(
      baselineDocs.get(GENERATED_DOC_FAMILIES.variants.output),
    );
  });

  it("changes model output when a model manifest field changes", async () => {
    const modelManifest = structuredClone(inputs.modelManifest);
    const [profile] = Object.keys(modelManifest.buildProfiles.defaults);
    if (!profile) throw new Error("expected at least one model profile");
    modelManifest.buildProfiles.defaults[profile] =
      `${modelManifest.buildProfiles.defaults[profile]}-changed`;

    const changed = await buildGeneratedDocs({ modelManifest });

    expect(changed.get(GENERATED_DOC_FAMILIES.models.output)).not.toBe(
      baselineDocs.get(GENERATED_DOC_FAMILIES.models.output),
    );
  });

  it("changes model output when a hidden manifest policy changes", async () => {
    const modelManifest = structuredClone(inputs.modelManifest);
    modelManifest.repairPolicies.serverRepairPasses += 1;

    const changed = await buildGeneratedDocs({ modelManifest });

    expect(changed.get(GENERATED_DOC_FAMILIES.models.output)).not.toBe(
      baselineDocs.get(GENERATED_DOC_FAMILIES.models.output),
    );
  });

  it("changes model output when phase routing changes", async () => {
    const modelManifest = structuredClone(inputs.modelManifest);
    modelManifest.phaseRouting.defaultByTier.premium.fixer = "changed-fixer-model";

    const changed = await buildGeneratedDocs({ modelManifest });

    expect(changed.get(GENERATED_DOC_FAMILIES.models.output)).not.toBe(
      baselineDocs.get(GENERATED_DOC_FAMILIES.models.output),
    );
    expect(changed.get(GENERATED_DOC_FAMILIES.models.output)).toContain("changed-fixer-model");
  });

  it("changes model output when briefing defaults change", async () => {
    const modelManifest = structuredClone(inputs.modelManifest);
    modelManifest.briefing.defaults.requestModel = "changed-brief-model";

    const changed = await buildGeneratedDocs({ modelManifest });

    expect(changed.get(GENERATED_DOC_FAMILIES.models.output)).not.toBe(
      baselineDocs.get(GENERATED_DOC_FAMILIES.models.output),
    );
    expect(changed.get(GENERATED_DOC_FAMILIES.models.output)).toContain("changed-brief-model");
  });

  it("changes model output when a phase caller appears", async () => {
    const phaseCallers = structuredClone(inputs.phaseCallers);
    phaseCallers["deploy-assistant"] = ["src/lib/fake-deploy-assistant.ts"];

    const changed = await buildGeneratedDocs({ phaseCallers });
    const models = changed.get(GENERATED_DOC_FAMILIES.models.output);

    expect(models).not.toBe(baselineDocs.get(GENERATED_DOC_FAMILIES.models.output));
    expect(models).toContain("src/lib/fake-deploy-assistant.ts");
  });

  it("projects production phase callers from resolvePhaseModel literals", () => {
    const models = baselineDocs.get(GENERATED_DOC_FAMILIES.models.output);
    const deployRow = models
      ?.split("\n")
      .find((line: string) => line.startsWith("| `deploy-assistant`"));
    const generatorRow = models
      ?.split("\n")
      .find((line: string) => line.startsWith("| `generator`"));

    expect(models).toContain("## Phase routing");
    expect(models).toContain("## Briefing");
    expect(deployRow).toMatch(/\| No\s*\|$/);
    expect(generatorRow).toContain("Yes (");
    expect(generatorRow).toContain("src/lib/api/engine/chats/create-chat-stream-post.ts");
    expect(generatorRow).not.toContain("phase-routing.ts");
    expect(deployRow).not.toContain("phase-routing.ts");
    expect(models).not.toContain("phase-routing.test.ts");
  });

  it("changes policy output when qualityGateTiers changes", async () => {
    const modelManifest = structuredClone(inputs.modelManifest);
    modelManifest.qualityGateTiers.integrationsBuild = [
      ...modelManifest.qualityGateTiers.integrationsBuild,
    ].reverse();

    const changed = await buildGeneratedDocs({ modelManifest });

    expect(changed.get("docs/generated/policies.generated.md")).not.toBe(
      baselineDocs.get("docs/generated/policies.generated.md"),
    );
  });

  it("changes policy output when a relevant env-policy field changes", async () => {
    const envPolicy = structuredClone(inputs.envPolicy);
    envPolicy.rules[0].notes = `${envPolicy.rules[0].notes ?? ""} changed`;

    const changed = await buildGeneratedDocs({ envPolicy });

    expect(changed.get("docs/generated/policies.generated.md")).not.toBe(
      baselineDocs.get("docs/generated/policies.generated.md"),
    );
  });

  it("changes policy output when extraKnownKeys changes", async () => {
    const envPolicy = structuredClone(inputs.envPolicy);
    envPolicy.extraKnownKeys = [...envPolicy.extraKnownKeys, "DOCS_DRIFT_TEST_KEY"];

    const changed = await buildGeneratedDocs({ envPolicy });

    expect(changed.get(GENERATED_DOC_FAMILIES.policies.output)).not.toBe(
      baselineDocs.get(GENERATED_DOC_FAMILIES.policies.output),
    );
  });

  it("changes schema output when preview-session schema changes", async () => {
    const strictSchemas = structuredClone(inputs.strictSchemas);
    const previewSchema = strictSchemas.find(
      (entry) => entry.path === "docs/schemas/strict/preview-session-contract.schema.json",
    );
    if (!previewSchema) throw new Error("preview-session schema missing");
    previewSchema.schema.title = `${previewSchema.schema.title} changed`;

    const changed = await buildGeneratedDocs({ strictSchemas });

    expect(changed.get("docs/generated/schemas.generated.md")).not.toBe(
      baselineDocs.get("docs/generated/schemas.generated.md"),
    );
  });

  it("uses only exact control-plane declarations for schema validator attribution", async () => {
    const controlPlaneEntries = structuredClone(inputs.controlPlaneEntries);
    const exact = controlPlaneEntries.find(
      (entry) => entry.sourceOfTruth === "docs/schemas/strict/scaffold-variant.schema.json",
    );
    if (!exact) throw new Error("expected exact schema entry");
    exact.validator = "exact-validator";

    const changed = await buildGeneratedDocs({ controlPlaneEntries });
    const schemaRows = changed.get(GENERATED_DOC_FAMILIES.schemas.output)?.split("\n");
    const schemaRow = schemaRows?.find((line: string) =>
      line.startsWith("| `scaffold-variant.schema.json`"),
    );
    const forwardDeclarationRow = schemaRows?.find((line: string) =>
      line.startsWith("| `dossier-stub-created.schema.json`"),
    );

    expect(schemaRow).toContain("exact-validator");
    expect(forwardDeclarationRow).toContain("docs:test");
  });

  it("does not claim test:ci for forward declarations or non-schema contracts", () => {
    const schemaRows = baselineDocs.get(GENERATED_DOC_FAMILIES.schemas.output)?.split("\n");

    for (const path of [
      "docs/schemas/strict/dossier-stub-created.schema.json",
      "docs/schemas/strict/image-replaced-with-placeholder.schema.json",
      "docs/schemas/strict/preview-session-contract.schema.json",
    ]) {
      const row = schemaRows?.find((line: string) => line.includes(`\`${path}\``));
      expect(row, `missing generated schema row for ${path}`).toBeDefined();
      expect(row).not.toContain("`test:ci`");
    }
  });

  it("reports stale committed output", async () => {
    const expectedDocs = new Map([["docs/generated/example.generated.md", "expected"]]);
    const drift = await findContractDocDrift({
      expectedDocs,
      readCommitted: async () => "stale",
      listCommitted: async () => ["docs/generated/example.generated.md"],
    });

    expect(drift).toEqual([
      {
        path: "docs/generated/example.generated.md",
        reason: "out of date",
      },
    ]);
  });

  it("reports missing committed output", async () => {
    const expectedDocs = new Map([["docs/generated/example.generated.md", "expected"]]);
    const missing = Object.assign(new Error("missing"), { code: "ENOENT" });
    const drift = await findContractDocDrift({
      expectedDocs,
      readCommitted: async () => {
        throw missing;
      },
      listCommitted: async () => [],
    });

    expect(drift).toEqual([
      {
        path: "docs/generated/example.generated.md",
        reason: "missing",
      },
    ]);
  });

  it("reports unexpected orphan generated output", async () => {
    const expectedDocs = new Map([["docs/generated/example.generated.md", "expected"]]);
    const drift = await findContractDocDrift({
      expectedDocs,
      readCommitted: async () => "expected",
      listCommitted: async () => [
        "docs/generated/example.generated.md",
        "docs/generated/orphan.generated.md",
      ],
    });

    expect(drift).toEqual([
      {
        path: "docs/generated/orphan.generated.md",
        reason: "unexpected",
      },
    ]);
  });

  it.skipIf(!canChangeWorkingDirectory())(
    "loads repository-owned inputs independently of the caller cwd",
    async () => {
    const previousCwd = process.cwd();
    process.chdir("scripts/docs");
    try {
      const nestedInputs = await loadContractDocInputs();
      expect(nestedInputs.dossiers.length).toBe(inputs.dossiers.length);
      expect(nestedInputs.variants.length).toBe(inputs.variants.length);
      expect(nestedInputs.strictSchemas.length).toBe(inputs.strictSchemas.length);
    } finally {
      process.chdir(previousCwd);
    }
  });

  it("projects Alina's powers from powers.ts and her decisions from the decisions register", () => {
    const register = baselineDocs.get(GENERATED_DOC_FAMILIES.alina.output) ?? "";

    for (const id of OPENCLAW_POWER_IDS) {
      expect(register).toContain(`**${OPENCLAW_POWER_META[id].label}** (\`${id}\`)`);
    }
    expect(register).toMatch(/\|\s*2026-11-20\s*\|\s*Sajtagenten \/ orkestrator\s*\|/u);
  });

  it("refuses an Alina register that cites a decision the decisions register no longer has", () => {
    const decisions = inputs.alinaRegister.decisions.filter(
      (row: { key: string }) => row.key !== "2026-11-20 · Sajtagenten / orkestrator",
    );

    expect(() =>
      renderAlinaRegister({ ...inputs.alinaRegister, decisions }, GENERATED_DOC_FAMILIES.alina.sources),
    ).toThrow(/cites a decision that is not in docs\/decisions\/README\.md/u);
  });

  it("refuses an Alina env-policy key that the register does not describe", () => {
    const envPolicy = structuredClone(inputs.alinaRegister.envPolicy);
    envPolicy.rules = [...(envPolicy.rules ?? []), { key: "ALINA_NEW_SWITCH", classification: "optional_runtime" }];

    expect(() =>
      renderAlinaRegister({ ...inputs.alinaRegister, envPolicy }, GENERATED_DOC_FAMILIES.alina.sources),
    ).toThrow(/does not describe these env-policy keys: ALINA_NEW_SWITCH/u);
  });

  it("lists a new decision row about Alina without being told to", () => {
    const decisions = [
      ...inputs.alinaRegister.decisions,
      ...parseDecisionRows("| 2026-12-31 | Alina / ett nytt beslut | **Alina gör något nytt.** | x |"),
    ];

    const changed = renderAlinaRegister({ ...inputs.alinaRegister, decisions }, GENERATED_DOC_FAMILIES.alina.sources);

    expect(changed).toContain("| 2026-12-31 | Alina / ett nytt beslut | Nämner Alina |");
  });

  it("matches committed output and regenerates deterministically", async () => {
    const secondBuild = await buildGeneratedDocs(inputs);

    expect([...secondBuild]).toEqual([...baselineDocs]);
    expect(await findContractDocDrift()).toEqual([]);
  });
});
