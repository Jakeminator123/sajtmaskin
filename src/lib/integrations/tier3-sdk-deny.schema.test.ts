/**
 * Strict-schema validator for `config/integrations/tier3-sdk-deny.json`.
 *
 * Closes the control-plane gap where this runtime-wired, backoffice-editable
 * policy had `validator: null` (Plan B #7). The committed deny-list must stay
 * structurally valid so the runtime loader (`src/lib/integrations/tier3-sdk-deny.ts`)
 * and the F2 design-stage prompt block never break, and an obviously-broken
 * edit (empty category, non-string module, duplicate module) is caught here in
 * `test:ci` instead of at generation time.
 *
 * The schema mirrors the runtime parser's structural contract; the
 * cross-category module-uniqueness invariant (which JSON Schema cannot express)
 * is asserted separately below to match `parseDenyJson`'s duplicate guard.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(__dirname, "..", "..", "..");

function loadJson(relPath: string): unknown {
  return JSON.parse(readFileSync(join(REPO_ROOT, relPath), "utf8"));
}

const schema = loadJson("docs/schemas/strict/tier3-sdk-deny.schema.json") as object;
const denyList = loadJson("config/integrations/tier3-sdk-deny.json") as {
  categories: { label: string; modules: string[] }[];
};

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validate = ajv.compile(schema);

function fmt(errors: unknown): string {
  return JSON.stringify(errors, null, 2);
}

describe("tier3-sdk-deny.schema.json", () => {
  it("the committed deny-list is schema-valid", () => {
    const ok = validate(denyList);
    expect(ok, fmt(validate.errors)).toBe(true);
  });

  it("every module specifier is unique across all categories (trimmed, mirrors runtime)", () => {
    // Mirrors parseDenyJson()'s duplicate guard in tier3-sdk-deny.ts, which
    // JSON Schema cannot express across array items. The runtime trims before
    // the duplicate check, so we compare trimmed values here too.
    const seen = new Map<string, string>();
    const dupes: string[] = [];
    for (const category of denyList.categories) {
      for (const mod of category.modules) {
        const key = mod.trim();
        if (seen.has(key)) {
          dupes.push(`${key} (in "${seen.get(key)}" and "${category.label}")`);
        } else {
          seen.set(key, category.label);
        }
      }
    }
    expect(dupes, `duplicate modules across categories:\n${dupes.join("\n")}`).toEqual([]);
  });

  it("rejects a whitespace-padded module specifier", () => {
    // The runtime loader trims before its empty/duplicate checks, so a padded
    // value must be rejected at schema-validation time too (Codex P2).
    expect(validate({ categories: [{ label: "Payments", modules: ["  stripe  "] }] })).toBe(false);
    expect(validate({ categories: [{ label: "Payments", modules: ["   "] }] })).toBe(false);
  });

  it("rejects a whitespace-padded category label", () => {
    expect(validate({ categories: [{ label: " Payments ", modules: ["stripe"] }] })).toBe(false);
  });

  it("rejects an empty categories array", () => {
    expect(validate({ categories: [] })).toBe(false);
  });

  it("rejects a category with no modules", () => {
    expect(validate({ categories: [{ label: "Payments", modules: [] }] })).toBe(false);
  });

  it("rejects a category missing its label", () => {
    expect(validate({ categories: [{ modules: ["stripe"] }] })).toBe(false);
  });

  it("rejects a non-string module specifier", () => {
    expect(validate({ categories: [{ label: "Payments", modules: [123] }] })).toBe(false);
  });

  it("rejects an unknown top-level field", () => {
    expect(
      validate({ categories: [{ label: "Payments", modules: ["stripe"] }], extra: true }),
    ).toBe(false);
  });
});

describe("Design deny-list: one source for the design/integration boundary", () => {
  it("denies every runtime package of an integration-step hard dossier in Design", async () => {
    const { getAllDossiers } = await import("@/lib/gen/dossiers/registry");
    const { getF2MutedIntegrationCapabilities } = await import("@/lib/gen/dossiers/f2-mute");
    const { DERIVED_NOT_DENIED, isTier3SdkModule } = await import("./tier3-sdk-deny");
    const { fixTier3SdkImports } = await import("@/lib/gen/autofix/rules/tier3-sdk-guard-fixer");
    const muted = getF2MutedIntegrationCapabilities();
    const integrationStep = getAllDossiers().filter(
      (dossier) => dossier.class === "hard" && muted.has(dossier.capability),
    );
    expect(integrationStep.length).toBeGreaterThan(5);
    const missing: string[] = [];
    for (const dossier of integrationStep) {
      for (const pkg of dossier.dependencies ?? []) {
        if (pkg.startsWith("@types/") || pkg in DERIVED_NOT_DENIED) continue;
        if (!isTier3SdkModule(pkg)) missing.push(`${dossier.id}: ${pkg}`);
        const stripped = fixTier3SdkImports(`import x from "${pkg}";\nexport const y = x;\n`);
        if (!stripped.removedModules.includes(pkg)) missing.push(`${dossier.id}: ${pkg} (guard)`);
      }
    }
    expect(missing).toEqual([]);
    // The report's three missing packages are now covered.
    for (const pkg of ["@ai-sdk/openai", "drizzle-orm", "pg"]) expect(isTier3SdkModule(pkg)).toBe(true);
  });

  it("keeps directly available blocks usable in Design (calcom-booking is Kopplad but not denied)", async () => {
    const { getDossierById } = await import("@/lib/gen/dossiers/registry");
    const { isTier3SdkModule } = await import("./tier3-sdk-deny");
    for (const pkg of getDossierById("calcom-booking")?.dependencies ?? []) {
      expect({ pkg, denied: isTier3SdkModule(pkg) }).toEqual({ pkg, denied: false });
    }
  });

  it("keeps dossier-less providers on the rest list and never repeats a derived package there", async () => {
    const { getAllDossiers } = await import("@/lib/gen/dossiers/registry");
    const { deriveIntegrationStepSdkModules, isTier3SdkModule } = await import("./tier3-sdk-deny");
    const derived = new Set(deriveIntegrationStepSdkModules(getAllDossiers()));
    const repeated = denyList.categories.flatMap((category) =>
      category.modules.filter((mod) => derived.has(mod)),
    );
    expect(repeated).toEqual([]);
    for (const pkg of ["@sentry/nextjs", "next-sanity", "algoliasearch", "@auth0/nextjs-auth0"]) {
      expect(isTier3SdkModule(pkg)).toBe(true);
    }
  });
});
