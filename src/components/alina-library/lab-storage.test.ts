import { describe, expect, it } from "vitest";
import { parseSketch } from "@/lib/alina-library/sketch/schema";
import { COMPILE_SKETCH } from "@/lib/alina-library/sketch/test-helpers";
import { migrateStoredSketch, readStoredSketch, writeStoredSketch } from "./lab-storage";

const KEY = "test:skiss";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, String(value)),
  };
}

/** COMPILE_SKETCH as an earlier version of the lab could save it: effects on the hard payment function (p10). */
function legacySketch(): unknown {
  const sketch = structuredClone(COMPILE_SKETCH);
  const payment = sketch.parts.find((part) => part.id === "p10");
  if (!payment?.hard) throw new Error("p10 should be the hard payment function");
  payment.effects = [{ id: "scroll-reveal", enabled: true, level: null, origin: "added" }];
  return sketch;
}

describe("lab storage", () => {
  it("round-trips a current sketch unchanged", () => {
    const storage = memoryStorage();
    writeStoredSketch(storage, KEY, COMPILE_SKETCH);
    expect(readStoredSketch(storage, KEY)).toEqual(parseSketch(COMPILE_SKETCH));
  });

  it("migrates a sketch saved with effects on a hard function instead of dropping it", () => {
    const legacy = legacySketch();
    // The current rules alone refuse it.
    expect(parseSketch(legacy)).toBeNull();

    const storage = memoryStorage();
    storage.setItem(KEY, JSON.stringify(legacy));
    const sketch = readStoredSketch(storage, KEY);

    expect(sketch).not.toBeNull();
    expect(sketch?.parts).toHaveLength(COMPILE_SKETCH.parts.length);
    expect(sketch?.parts.find((part) => part.id === "p10")?.effects).toEqual([]);
    // Every other part keeps its effects, and the name and log survive.
    expect(sketch?.parts.find((part) => part.id === "p7")?.effects).toEqual(
      COMPILE_SKETCH.parts.find((part) => part.id === "p7")?.effects,
    );
    expect(sketch?.name).toBe(COMPILE_SKETCH.name);
    expect(sketch?.log).toEqual(COMPILE_SKETCH.log);
    // The migrated sketch is written back, so the next visit reads it directly.
    expect(parseSketch(JSON.parse(storage.getItem(KEY) ?? "null"))).toEqual(sketch);
  });

  it("leaves other input alone and still drops a sketch that is broken for another reason", () => {
    expect(migrateStoredSketch(null)).toBeNull();
    expect(migrateStoredSketch("x")).toBe("x");
    const current = structuredClone(COMPILE_SKETCH);
    expect(migrateStoredSketch(current)).toBe(current);

    const storage = memoryStorage();
    const broken = legacySketch() as { routes: unknown[] };
    broken.routes = [];
    storage.setItem(KEY, JSON.stringify(broken));
    expect(readStoredSketch(storage, KEY)).toBeNull();
    expect(storage.getItem(KEY)).toBeNull();
  });
});
