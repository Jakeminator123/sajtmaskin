import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CONTROL_AREAS, CONTROL_MAP, CONTROL_VIEWS, isEditable, type ControlKind } from "./control-map";

const ROOT = join(__dirname, "../../..");

describe("control map (/admin/atlas)", () => {
  it("has 113 rows with unique ids", () => {
    const ids = CONTROL_MAP.map(({ id }) => id);
    expect(ids).toHaveLength(113);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("pins the count per kind, so moving a row between kinds is deliberate", () => {
    const count = (kind: ControlKind) => CONTROL_MAP.filter((row) => row.kind === kind).length;
    // Inventory 2026-12-10: 33 editable / 35 locked / 45 view only. C2, J1 and J2 carry
    // risk 4 and are locked here, because an editable row never has risk 4–5.
    expect({
      "reglage-senare": count("reglage-senare"),
      pr: count("pr"),
      låst: count("låst"),
      visa: count("visa"),
    }).toEqual({ "reglage-senare": 13, pr: 17, låst: 38, visa: 45 });
    expect(CONTROL_MAP.filter(isEditable)).toHaveLength(30);
  });

  it("points every source at a file that still contains its symbol", () => {
    const stale = CONTROL_MAP.flatMap(({ id, sources }) => {
      expect(sources.length, `${id} has no source`).toBeGreaterThan(0);
      return sources
        .filter(({ file, symbol }) => {
          try {
            return !readFileSync(join(ROOT, file), "utf8").includes(symbol);
          } catch {
            return true;
          }
        })
        .map(({ file, symbol }) => `${id}: ${file} · ${symbol}`);
    });
    expect(stale).toEqual([]);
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
