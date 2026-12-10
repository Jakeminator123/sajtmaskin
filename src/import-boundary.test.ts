// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Kod under `src/` hamnar i Vercels serverfunktioner; `scripts/` är verktyg för
 * CI och terminalen. En import därifrån drar in skriptens filsystemsläsning
 * (`process.cwd()`, `tmpdir()`) i bundlern, och Turbopack spårar då in hela
 * repot i funktionen. #2145 gjorde så: startsidans funktionsgrupp växte från
 * 33 MB till 106 MB på staging. Delad logik bor under `src/lib/` och skripten
 * importerar den därifrån, aldrig tvärtom. Tester får läsa skripten.
 */
const ROOT = resolve(__dirname, "..");
const SRC = join(ROOT, "src");
const SCRIPTS = join(ROOT, "scripts");

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
// Mallfiler som kopieras in i kundens projekt, inte Sajtmaskins egen kod.
const SCAFFOLD_FILES = /^lib[\\/]gen[\\/]scaffolds[\\/][^\\/]+[\\/]files[\\/]/;
const SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bexport\s+\*\s+from\s*)["']([^"']+)["']/g;

function productionSourceFiles(): string[] {
  return readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !SCAFFOLD_FILES.test(relative(SRC, file)));
}

/** Specifierare i en fil som pekar in i `scripts/`, med `@/` som i tsconfig. */
function scriptImports(file: string, text: string): string[] {
  const hits: string[] = [];
  for (const [, specifier] of text.matchAll(SPECIFIER)) {
    let target: string | null = null;
    if (specifier.startsWith("@/")) target = join(SRC, specifier.slice(2));
    else if (specifier.startsWith(".")) target = resolve(dirname(file), specifier);
    if (target && (target === SCRIPTS || target.startsWith(SCRIPTS + sep))) hits.push(specifier);
  }
  return hits;
}

describe("src importerar inget under scripts/", () => {
  it("hittar importer i alla former, så att kontrollen inte är grön av fel skäl", () => {
    const file = join(SRC, "lib", "atlas", "building-blocks.ts");
    const text = [
      'import { a } from "@/../scripts/dossiers/check-verification-freshness.mjs";',
      'import "../../../scripts/side-effect.mjs";',
      'export * from "../../../scripts/dossiers/provider-live.mjs";',
      'const lazy = await import("@/../scripts/dossiers/list-acceptance-matrix.mjs");',
      'const old = require("../../../scripts/db/migration-order.mjs");',
      'import { b } from "@/lib/gen/dossiers/verification-evidence.mjs";',
      'import { c } from "./scripts/local";',
    ].join("\n");
    expect(scriptImports(file, text)).toEqual([
      "@/../scripts/dossiers/check-verification-freshness.mjs",
      "../../../scripts/side-effect.mjs",
      "../../../scripts/dossiers/provider-live.mjs",
      "@/../scripts/dossiers/list-acceptance-matrix.mjs",
      "../../../scripts/db/migration-order.mjs",
    ]);
  });

  it("ingen fil under src/ utom tester importerar från scripts/", () => {
    const files = productionSourceFiles();
    expect(files.length).toBeGreaterThan(500);
    const offenders = files.flatMap((file) =>
      scriptImports(file, readFileSync(file, "utf8")).map(
        (specifier) => `${relative(ROOT, file).replaceAll(sep, "/")} -> ${specifier}`,
      ),
    );
    expect(offenders).toEqual([]);
  });
});
