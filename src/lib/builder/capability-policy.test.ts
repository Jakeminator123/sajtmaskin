/**
 * `config/capability-policy.json`: strict schema, one entry per catalog id,
 * R3 against the manifests, and the renderer. Plan
 * docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord §5.4 (PR-2).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";
import { buildCustomerIntentGuidance } from "./customer-intent";
import {
  formatCustomerCapabilityCatalog,
  formatCustomerCapabilityPolicyCatalog,
  getCapabilityManifestFacts,
  getCapabilityPolicy,
  getCustomerCapabilityCatalog,
} from "./customer-intent-capabilities";

const REPO_ROOT = join(__dirname, "..", "..", "..");
const loadJson = (relPath: string): unknown => JSON.parse(readFileSync(join(REPO_ROOT, relPath), "utf8"));

describe("capability policy", () => {
  const policy = getCapabilityPolicy();
  const catalogIds = getCustomerCapabilityCatalog().map(({ id }) => id);

  it("the committed policy is schema-valid", () => {
    const validate = new Ajv2020({ allErrors: true, strict: false })
      .compile(loadJson("docs/schemas/strict/capability-policy.schema.json") as object);
    expect(validate(loadJson("config/capability-policy.json")), JSON.stringify(validate.errors, null, 2)).toBe(true);
  });

  it("has exactly one entry per catalog id, so a new capability without policy fails here", () => {
    const policyIds = Object.keys(policy.capabilities);
    expect(catalogIds.filter((id) => !policyIds.includes(id))).toEqual([]);
    expect(policyIds.filter((id) => !catalogIds.includes(id))).toEqual([]);
  });

  it("keeps R1–R7 and refers only to declared rules", () => {
    const ruleIds = policy.projectRules.map(({ id }) => id);
    expect(ruleIds.map((id) => id.split("-")[0])).toEqual(["R1", "R2", "R3", "R4", "R5", "R6", "R7"]);
    const unknown = Object.entries(policy.capabilities)
      .flatMap(([id, { rules }]) => rules.filter((rule) => !ruleIds.includes(rule)).map((rule) => `${id}:${rule}`));
    expect(unknown).toEqual([]);
  });

  it("R3: every capability with a hard dossier requires an explicit ask", () => {
    const hard = catalogIds.filter((id) => getCapabilityManifestFacts(id).dossierClass !== null &&
      getCapabilityManifestFacts(id).dossierClass !== "soft");
    expect(hard.length).toBeGreaterThan(0);
    expect(hard.filter((id) => !policy.capabilities[id]?.requiresExplicitAsk)).toEqual([]);
  });

  it("R4: the map's whenToUse asks for the customer's own ask and names no content section", () => {
    const r4 = policy.projectRules.find(({ id }) => id.startsWith("R4"));
    expect(r4?.text).toContain("hitta hit");
    const map = policy.capabilities["map-display"];
    expect(map?.rules).toContain(r4?.id);
    expect(map?.whenToUse).toBe("En karta med markörer som kunden ber om (butiker, lokal).");
    expect(map?.whenToUse).not.toMatch(/hitta\s+hit/i);
  });

  it("derives class, keys and sibling providers from the manifests", () => {
    const auth = getCapabilityManifestFacts("auth");
    expect(auth.dossierClass).toBe("hard");
    expect(auth.providers[0]).toMatchObject({ dossierId: "clerk-auth", isDefault: true });
    expect(auth.providers.map(({ dossierId }) => dossierId)).toContain("supabase-auth");
    expect(getCapabilityManifestFacts("carousel")).toMatchObject({ dossierClass: "soft", f2Muted: false });
    expect(getCapabilityManifestFacts("ecommerce")).toEqual({ dossierClass: null, f2Muted: false, providers: [] });
  });

  it("renders the rules once and one policy line per id", () => {
    const rendered = formatCustomerCapabilityPolicyCatalog();
    const lines = rendered.split("\n");
    expect(lines.filter((line) => line.startsWith("- R1: "))).toHaveLength(1);
    for (const id of catalogIds) {
      expect(lines.filter((line) => line.startsWith(`- ${id}: `)), id).toHaveLength(1);
    }
    const auth = lines.find((line) => line.startsWith("- auth: "));
    expect(auth).toContain("clerk-auth (standard, 2 nycklar)");
    expect(auth).toContain("kräver uttrycklig beställning");
    expect(lines.find((line) => line.startsWith("- visual-3d: "))).toContain("kan föreslås");
  });

  it("keyword: the default guidance keeps the short catalog and no policy text", () => {
    const guidance = buildCustomerIntentGuidance();
    expect(guidance).toBe(buildCustomerIntentGuidance({ catalog: "ids" }));
    expect(guidance.endsWith(formatCustomerCapabilityCatalog())).toBe(true);
    expect(guidance).not.toContain("CAPABILITY RULES");
    expect(guidance).not.toContain("kräver uttrycklig beställning");
    expect(buildCustomerIntentGuidance({ catalog: "policy" }).endsWith(formatCustomerCapabilityPolicyCatalog())).toBe(true);
  });
});
