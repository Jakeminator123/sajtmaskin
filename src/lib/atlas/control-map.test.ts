import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getAiModelsManifest, getBriefingEnvKeysFromManifest } from "@/lib/ai-models/load-manifest";
import { AI_OPENING_IMAGE_ENV_KEYS } from "@/lib/config";
import { CONTROL_AREAS, CONTROL_MAP, CONTROL_VIEWS, getControlRow, isEditable, type ControlKind, type SourceRef } from "./control-map";

const ROOT = join(__dirname, "../../..");

const key = ({ file, symbol }: SourceRef) => `${file} · ${symbol}`;

describe("control map (/admin/atlas)", () => {
  it("has 113 rows with unique ids", () => {
    const ids = CONTROL_MAP.map(({ id }) => id);
    expect(ids).toHaveLength(113);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("pins the count per kind, so moving a row between kinds is deliberate", () => {
    const count = (kind: ControlKind) => CONTROL_MAP.filter((row) => row.kind === kind).length;
    // Inventory 2026-12-10: 33 editable / 35 locked / 45 view only. C2, J1 and J2 carry
    // risk 4 and are locked here, because an editable row never has risk 4–5. L11 is
    // view only: its value lives in the database and the dispatch tool writes it.
    expect({
      "reglage-senare": count("reglage-senare"),
      pr: count("pr"),
      låst: count("låst"),
      visa: count("visa"),
    }).toEqual({ "reglage-senare": 12, pr: 17, låst: 38, visa: 46 });
    expect(CONTROL_MAP.filter(isEditable)).toHaveLength(29);
  });

  it("points every source and context at a file that still contains its symbol", () => {
    const stale = CONTROL_MAP.flatMap(({ id, sources, context = [] }) => {
      expect(sources.length, `${id} has no source`).toBeGreaterThan(0);
      return [...sources, ...context]
        .filter(({ file, symbol }) => {
          try {
            return !readFileSync(join(ROOT, file), "utf8").includes(symbol);
          } catch {
            return true;
          }
        })
        .map((ref) => `${id}: ${key(ref)}`);
    });
    expect(stale).toEqual([]);
  });

  it("never makes a locked row's source a change target, and every editable row has a target", () => {
    const locked = new Set(
      CONTROL_MAP.filter((row) => row.kind === "låst").flatMap(({ sources, context = [] }) => [...sources, ...context].map(key)),
    );
    const editable = CONTROL_MAP.filter(isEditable);
    expect(editable.filter(({ sources }) => sources.length === 0).map(({ id }) => id)).toEqual([]);
    const lockedTargets = editable.flatMap(({ id, sources }) =>
      sources.filter((ref) => locked.has(key(ref))).map((ref) => `${id}: ${key(ref)}`),
    );
    expect(lockedTargets).toEqual([]);
    // The rule against invented facts sits on the locked first-build row and is only read from L6.
    expect(getControlRow("L6")?.context?.map(key)).toContain("src/lib/kostnadsfri/alina-plan.ts · NO_INVENTION");
  });

  it("names the environment variables that outrank a default, from the code that reads them", () => {
    expect(getControlRow("K4")?.envKeys).toEqual(Object.values(AI_OPENING_IMAGE_ENV_KEYS));
    expect(getControlRow("J4")?.envKeys).toEqual(Object.values(getBriefingEnvKeysFromManifest()));
    expect(getControlRow("J1")?.envKeys).toEqual(Object.values(getAiModelsManifest().buildProfiles.envKeys));
    const policy = readFileSync(join(ROOT, "config/env-policy.json"), "utf8");
    const unknown = CONTROL_MAP.flatMap(({ id, envKeys = [] }) =>
      envKeys.filter((envKey) => !policy.includes(`"${envKey}"`)).map((envKey) => `${id}: ${envKey}`),
    );
    expect(unknown).toEqual([]);
  });

  it("never offers a row with risk 4–5 for change", () => {
    const risky = CONTROL_MAP.filter((row) => isEditable(row) && row.risk >= 4).map(({ id }) => id);
    expect(risky).toEqual([]);
  });

  it("gives every row a reason, and every guard exists as a file", () => {
    expect(CONTROL_MAP.filter((row) => !row.reason.trim()).map(({ id }) => id)).toEqual([]);
    const missing = CONTROL_MAP.flatMap(({ id, guards = [] }) =>
      guards.filter((guard) => !existsSync(join(ROOT, guard))).map((guard) => `${id}: ${guard}`),
    );
    expect(missing).toEqual([]);
  });

  it("uses known areas and views only", () => {
    for (const row of CONTROL_MAP) {
      expect(CONTROL_AREAS[row.area], row.id).toBeTruthy();
      expect(row.id.startsWith(row.area), row.id).toBe(true);
      if (row.view) expect(existsSync(join(ROOT, "src/app", CONTROL_VIEWS[row.view].href, "page.tsx")), row.id).toBe(true);
    }
  });
});
