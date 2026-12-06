import { describe, expect, it } from "vitest";

import {
  allowedCurationModels,
  applyCuratorCapabilityChoice,
  assertCurationOutput,
  buildCurationChatRequest,
  curationAllocateArgs,
  curationCleanupArgs,
  curationEnvRule,
  curationEnvSchemaLine,
  curationTransactionArgs,
  CURATION_CLASS_RULE,
  CURATION_MAX_COMPLETION_TOKENS,
  CURATION_DEMO_DESCRIPTION_RULE,
  CURATION_WORKLOAD_ID,
  parseArgs,
  resolveCurationModel,
} from "./curate-from-reference";
import {
  getWorkloadDefaultModelFromManifest,
  getWorkloadFallbackModelsFromManifest,
} from "../../src/lib/ai-models/load-manifest";

/**
 * Fas D: the curation model comes from `config/ai_models/manifest.json`
 * (workload `backoffice_dossier_curation`), not from a literal in this script.
 * An unknown `--model=` must fail BEFORE the OpenAI call — a typo should cost
 * nothing instead of a ~30s request that 404s or runs the wrong model.
 */
const BASE_ARGV = [
  "node",
  "curate-from-reference.ts",
  "--reference=ai-fal-image-generator",
  "--class=hard",
  "--id=fal-image-generator",
];

describe("curation model resolution", () => {
  it("offers exactly the manifest's defaultModel + fallbackModels, in order", () => {
    const expected = [
      getWorkloadDefaultModelFromManifest(CURATION_WORKLOAD_ID),
      ...getWorkloadFallbackModelsFromManifest(CURATION_WORKLOAD_ID),
    ];
    expect(allowedCurationModels()).toEqual([...new Set(expected)]);
  });

  it("defaults to the manifest's defaultModel when --model is omitted", () => {
    expect(resolveCurationModel(undefined)).toBe(
      getWorkloadDefaultModelFromManifest(CURATION_WORKLOAD_ID),
    );
    expect(resolveCurationModel("")).toBe(
      getWorkloadDefaultModelFromManifest(CURATION_WORKLOAD_ID),
    );
    expect(parseArgs(BASE_ARGV).model).toBe(
      getWorkloadDefaultModelFromManifest(CURATION_WORKLOAD_ID),
    );
  });

  it.each(["gpt-6.1-sol", "openai/gpt-6.1-sol"])("upgrades saved Sol selection %s", (id) => {
    expect(resolveCurationModel(id)).toBe("gpt-6.2-sol");
  });

  it("accepts every id the manifest entry lists", () => {
    for (const id of allowedCurationModels()) {
      expect(resolveCurationModel(id)).toBe(id);
      expect(parseArgs([...BASE_ARGV, `--model=${id}`]).model).toBe(id);
    }
  });

  it("rejects an id the manifest entry does not list, naming the allowed set", () => {
    expect(() => resolveCurationModel("gpt-4o-mini")).toThrow(
      /not listed for workload "backoffice_dossier_curation"/,
    );
    expect(() => resolveCurationModel("gpt-4o")).toThrow(
      /not listed for workload "backoffice_dossier_curation"/,
    );
    expect(() => resolveCurationModel("gpt-4o-mini")).toThrow(
      new RegExp(allowedCurationModels().join(", ")),
    );
    expect(() => parseArgs([...BASE_ARGV, "--model=totally-made-up"])).toThrow(/Allowed:/);
  });

  it("no longer hardcodes the legacy gpt-4o / gpt-4o-mini ids", () => {
    expect(allowedCurationModels()).not.toContain("gpt-4o-mini");
    expect(allowedCurationModels()).not.toContain("gpt-4o");
  });

  it("does not offer a hidden Luna fallback when the manifest lists only Sol", () => {
    const fallbacks = getWorkloadFallbackModelsFromManifest(CURATION_WORKLOAD_ID);
    expect(fallbacks).not.toContain("gpt-6-luna");
    expect(allowedCurationModels()).not.toContain("gpt-6-luna");
    expect(allowedCurationModels()).toEqual(["gpt-6.2-sol"]);
  });

  it("rejects an unlisted model id before a chat request exists", () => {
    expect(allowedCurationModels()).not.toContain("gpt-6-luna");
    expect(() =>
      buildCurationChatRequest(
        {
          reference: "ai-fal-image-generator",
          class: "soft",
          id: "example-id",
          model: "gpt-6-luna",
        },
        [{ name: "README.md", body: "# ref" }],
      ),
    ).toThrow(/not listed for workload "backoffice_dossier_curation"/);
  });

  it("builds a Sol medium chat payload with a 32768 total output ceiling", () => {
    const model = resolveCurationModel(undefined);
    const payload = buildCurationChatRequest(
      {
        reference: "ai-fal-image-generator",
        class: "soft",
        id: "example-id",
        model,
      },
      [{ name: "README.md", body: "# ref" }],
    );
    expect(model).toBe("gpt-6.2-sol");
    expect(payload.model).toBe("gpt-6.2-sol");
    expect(payload.max_completion_tokens).toBe(CURATION_MAX_COMPLETION_TOKENS);
    expect(payload.max_completion_tokens).toBe(32_768);
    expect(payload.reasoning_effort).toBe("medium");
    expect(payload).not.toHaveProperty("temperature");
    expect(payload).not.toHaveProperty("max_tokens");
    expect(payload.response_format).toMatchObject({
      type: "json_schema",
      json_schema: { name: "DossierCuration", strict: false },
    });
    expect(payload.messages).toHaveLength(2);
  });

  it("still enforces the pre-existing argument rules", () => {
    expect(() => parseArgs(["node", "s.ts", "--class=hard", "--id=x"])).toThrow(
      /--reference=<id> is required/,
    );
    expect(() => parseArgs(["node", "s.ts", "--reference=r", "--id=x"])).toThrow(
      /--class=hard\|soft is required/,
    );
    expect(() =>
      parseArgs(["node", "s.ts", "--reference=r", "--class=soft", "--id=Not_Kebab"]),
    ).toThrow(/--id must be kebab-case/);
    expect(parseArgs([...BASE_ARGV, "--capability=content-hub"]).capability).toBe("content-hub");
    expect(() => parseArgs([...BASE_ARGV, "--capability=Not Valid"])).toThrow(
      /--capability must be kebab-case/,
    );
  });

  it("accepts --stage-only and rejects unknown flags", () => {
    expect(parseArgs([...BASE_ARGV, "--stage-only"]).stageOnly).toBe(true);
    expect(() => parseArgs([...BASE_ARGV, "--capabilty=content-hub"])).toThrow(
      /Unknown argument: --capabilty=content-hub/,
    );
  });
});

describe("curator capability enforcement", () => {
  it("does not misclassify public keyless resources as provider integrations", () => {
    expect(CURATION_CLASS_RULE).toContain("no declared integration provider/secret");
    expect(CURATION_CLASS_RULE).toContain("Public keyless resources are allowed");
    expect(CURATION_CLASS_RULE).not.toMatch(/soft = self-contained\.?$/i);
  });

  it("describes mock behavior without inventing an env key", () => {
    expect(CURATION_DEMO_DESCRIPTION_RULE).toContain("WITHOUT live configuration");
    expect(CURATION_DEMO_DESCRIPTION_RULE).not.toMatch(/without a real key/i);
  });

  it("omits envVars for soft curation and scopes hard envVars to used source keys", () => {
    expect(curationEnvRule("soft")).toContain("OMIT the property");
    expect(curationEnvRule("soft")).toContain("must not declare external configuration");
    expect(curationEnvRule("hard")).toContain("actually used in the source code");
    expect(curationEnvSchemaLine("soft")).toBe("");
    expect(curationEnvSchemaLine("hard")).toContain('"envVars"');
  });

  it("overwrites capability and refuses defaultForCapability when curator chose one", () => {
    const patched = applyCuratorCapabilityChoice(
      { capability: "llm-guess", defaultForCapability: true },
      "content-hub",
    );
    expect(patched.capability).toBe("content-hub");
    expect(patched.defaultForCapability).toBe(false);
  });

  it("rejects an invalid curator capability before any write", () => {
    expect(() =>
      applyCuratorCapabilityChoice({ capability: "cms", defaultForCapability: false }, "Not Valid"),
    ).toThrow(/--capability must be kebab-case/);
  });

  it("accepts hard-only non-env code inputs and ordered provider setup guidance", () => {
    const value = {
      manifest: {
        id: "wrong-id",
        label: "Example checkout",
        capability: "payments",
        providers: ["example"],
        codeFidelity: "rewritable",
        complexity: "simple",
        summary: "A provider checkout fixture used to validate curation metadata output.",
        lastVerified: "2026-10-04",
        envVars: [
          {
            key: "EXAMPLE_SECRET",
            required: true,
            purpose: "Authenticates server-side requests to the example checkout provider.",
          },
        ],
        configInputs: [
          {
            id: "price-id",
            label: "Price id",
            target: "component-prop",
            binding: "priceId",
            purpose: "Selects which provider price the project checkout should purchase.",
          },
        ],
        providerSetup: [
          {
            id: "create-price",
            title: "Create a checkout price",
            instruction: "Create a price in the provider dashboard and bind its id in code.",
            references: {
              envVarKeys: ["EXAMPLE_SECRET"],
              configInputIds: ["price-id"],
            },
          },
        ],
      },
      instructions: "# When to use\n- Use it.\n# How to integrate\n- Wire it.\n# Avoid\n- Avoid drift.",
    };

    expect(() => assertCurationOutput(value, "example-checkout", "hard")).not.toThrow();
    expect(value.manifest.id).toBe("example-checkout");
    expect((value.manifest as Record<string, unknown>).verificationStatus).toBe("unverified");
  });
});

describe("curation transaction owner", () => {
  it("routes direct CLI commits through the Python transaction adapter", () => {
    const parsed = parseArgs([...BASE_ARGV, "--force"]);
    const args = curationTransactionArgs("C:/repo/data/backoffice/staging/dossiers/_stage", parsed);
    expect(args.some((arg) => arg.endsWith("transaction_adapter.py"))).toBe(true);
    expect(args).toContain("curate");
    expect(args).toContain("--force");
    expect(curationAllocateArgs("fal-image-generator")).toContain("allocate");
    expect(curationCleanupArgs("C:/repo/data/backoffice/staging/dossiers/_stage")).toContain(
      "cleanup",
    );
  });
});
