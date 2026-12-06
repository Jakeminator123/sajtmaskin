import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  describeDossierClass,
  describeDossierDesignNextStep,
  describeF3Requirement,
} from "./dossier-axes";

describe("dossier-axes", () => {
  it("requires a demoDescription on every hard dossier that declares keys", () => {
    const hardDir = join(process.cwd(), "data", "dossiers", "hard");
    for (const id of readdirSync(hardDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
      .map((entry) => entry.name)) {
      const manifest = JSON.parse(readFileSync(join(hardDir, id, "manifest.json"), "utf8")) as {
        envVars?: unknown[];
        demoDescription?: string;
        mock?: unknown;
      };
      expect({ id, legacyMock: manifest.mock }).toEqual({ id, legacyMock: undefined });
      if ((manifest.envVars ?? []).length > 0) {
        expect({ id, ok: (manifest.demoDescription ?? "").trim().length >= 20 }).toEqual({
          id,
          ok: true,
        });
      }
    }
  });

  it("gives the Design next step from the real requirement, never the class", () => {
    expect(describeDossierDesignNextStep({ requiresF3: false, deferredInDesign: false }, "design")).toBeNull();
    expect(describeDossierDesignNextStep({ requiresF3: true, deferredInDesign: true }, "design")).toMatch(
      /I Design visas en demo/,
    );
    expect(describeDossierDesignNextStep({ requiresF3: false, deferredInDesign: true }, "design")).toMatch(
      /Läggs in först/,
    );
    expect(describeDossierDesignNextStep({ requiresF3: true, deferredInDesign: true }, "integrations")).toBeNull();
  });

  it("uses the user-facing Kopplad/Fristående wording, never hård/mjuk", () => {
    expect(describeDossierClass("hard").label).toBe("Kopplad");
    expect(describeDossierClass("soft").label).toBe("Fristående");
    for (const dossierClass of ["hard", "soft"] as const) {
      expect(describeDossierClass(dossierClass).hint.toLowerCase()).not.toContain("hård");
      expect(describeDossierClass(dossierClass).hint.toLowerCase()).not.toContain("mjuk");
    }
  });

  it("does not equate Kopplad with keys, F2 insertion or F3", () => {
    const analyticsPath = join(
      process.cwd(),
      "data",
      "dossiers",
      "hard",
      "vercel-analytics",
      "manifest.json",
    );
    const analytics = JSON.parse(readFileSync(analyticsPath, "utf8")) as {
      envVars?: unknown[];
      providers?: unknown[];
    };
    expect(analytics.providers?.length).toBeGreaterThan(0);
    expect(analytics.envVars).toEqual([]);

    const hardHint = describeDossierClass("hard").hint;
    expect(hardHint).toMatch(/provider|runtime-kontrakt/i);
    expect(hardHint).not.toMatch(/kräver.{0,30}nyck/i);
    expect(hardHint).not.toMatch(/alltid.{0,30}(in|F2)/i);
    expect(hardHint).toContain("avgörs separat");

    const softHint = describeDossierClass("soft").hint;
    const mapSourcePath = join(
      process.cwd(),
      "data",
      "dossiers",
      "soft",
      "maplibre-map",
      "components",
      "map-display.tsx",
    );
    expect(readFileSync(mapSourcePath, "utf8")).toMatch(/https:\/\//);
    expect(softHint).toMatch(/ingen deklarerad extern provider/i);
    expect(softHint).toMatch(/publika nyckelfria resurser/i);
    expect(softHint).not.toMatch(/bara npm/i);
  });

  it("names the F3 step for a dossier that requires it, and says so plainly when it does not", () => {
    expect(describeF3Requirement(true).label).toBe("Kräver integrationsbygge");
    expect(describeF3Requirement(true).hint).toContain("Bygg integrationer");
    expect(describeF3Requirement(false).label).not.toBe(describeF3Requirement(true).label);
    expect(describeF3Requirement(true).label).not.toMatch(/F[23]/);
  });
});
