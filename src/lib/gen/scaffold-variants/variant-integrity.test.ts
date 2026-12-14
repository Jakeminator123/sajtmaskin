/**
 * Variant-integritet (2026-07-22): blockerar halvfärdiga scaffold-variants.
 *
 * En variant är "i spel" först när den (1) har kuraterade signaturePatterns,
 * (2) finns i variant-embeddings-indexet, (3) bara pekar på riktiga v0-mallar
 * i Blob-manifestet, och (4) inte krockar med default-konventionen. Backoffice
 * (Scaffold Wizard / Lifecycle) kör samma efter-steg via knappar — det här
 * testet är den hårda grinden så inget halvfärdigt kan landa i master.
 *
 * Körs via `npm run scaffolds:validate` (och därmed devtest/CI).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { getScaffoldIds } from "@/lib/gen/scaffolds/registry";
import { SCAFFOLD_OFF_BASELINE_ID } from "@/lib/gen/scaffolds/types";
import { getDesignLook } from "@/lib/builder/design-looks";
import {
  WCAG_AA_NORMAL_TEXT,
  contrastRatio,
  parseCssColor,
} from "@/lib/gen/autofix/rules/color-contrast";
import { computeExtractorSha256 } from "./extractor-fingerprint";
import { getVariantById } from "./registry";
import { variantEmbeddingTextSha256, type VariantEmbeddingSource } from "./variant-embedding-text";
import { parseVariantTemplateAddendaRegistry } from "./variant-template-addendum";
import { validateVariantTemplateReferences } from "./variant-template-reference-integrity";

const ROOT = process.cwd();
const VARIANTS_ROOT = path.join(ROOT, "config", "scaffold-variants");
const EMBEDDINGS_PATH = path.join(VARIANTS_ROOT, "_index", "variant-embeddings.json");
const BLOB_MANIFEST_PATH = path.join(
  ROOT,
  "src",
  "lib",
  "templates",
  "template-blob-manifest.json",
);
const TEMPLATE_ADDENDA_PATH = path.join(ROOT, "config", "variant-template-addenda.json");

type RawVariant = {
  id?: string;
  scaffoldId?: string;
  lookId?: string;
  colorMode?: string;
  themeTokens?: Record<string, string>;
  default?: boolean;
  sourceTemplateIds?: string[];
  signaturePatterns?: {
    layouts?: string[];
    motifs?: string[];
    antiPatterns?: string[];
  };
};

function loadVariantFiles(): Array<{ relPath: string; variant: RawVariant }> {
  const out: Array<{ relPath: string; variant: RawVariant }> = [];
  for (const scaffoldEntry of fs.readdirSync(VARIANTS_ROOT, { withFileTypes: true })) {
    if (!scaffoldEntry.isDirectory() || scaffoldEntry.name.startsWith("_")) continue;
    const dir = path.join(VARIANTS_ROOT, scaffoldEntry.name);
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".json")) continue;
      const relPath = `${scaffoldEntry.name}/${file}`;
      const variant = JSON.parse(
        fs.readFileSync(path.join(dir, file), "utf-8"),
      ) as RawVariant;
      out.push({ relPath, variant });
    }
  }
  return out;
}

const variantFiles = loadVariantFiles();

/**
 * Scaffold: Av never resolves template inspiration
 * (`shouldResolveVariantTemplateInspiration`), so provenance on its variants
 * is dead config. Every other variant must cite selectable templates.
 */
const inspirationVariantFiles = variantFiles.filter(
  ({ variant }) => variant.scaffoldId !== SCAFFOLD_OFF_BASELINE_ID,
);

function collectDefaultVariantIds(
  scaffoldIds: readonly string[],
  files: Array<{ variant: RawVariant }>,
): Map<string, string[]> {
  const defaultsByScaffold = new Map(
    scaffoldIds.map((scaffoldId) => [scaffoldId, [] as string[]]),
  );
  for (const { variant } of files) {
    const scaffoldId = String(variant.scaffoldId ?? "");
    const list = defaultsByScaffold.get(scaffoldId) ?? [];
    if (variant.default === true) list.push(String(variant.id ?? ""));
    defaultsByScaffold.set(scaffoldId, list);
  }
  return defaultsByScaffold;
}

describe("scaffold-variant integrity", () => {
  it("finds at least one variant (sanity)", () => {
    expect(variantFiles.length).toBeGreaterThan(0);
  });

  /**
   * `lookId` (2026-12-03): en variant får ärva tokens från ett look. Grinden
   * kräver att looket finns, att variantens egna tokens överlever ordagrant,
   * att resultatet är en komplett palett, och att varje textpar klarar WCAG AA
   * — annars kan ett ärvt `primaryForeground` hamna på variantens egen
   * `primary` och ge oläsliga knappar.
   */
  it("every lookId resolves to a look and yields a complete, readable palette", () => {
    const withLook = variantFiles.filter(({ variant }) => variant.lookId !== undefined);
    expect(withLook.length, "minst en variant ska använda lookId, annars är grinden tom").toBeGreaterThan(0);
    const problems: string[] = [];
    for (const { relPath, variant } of withLook) {
      const look = getDesignLook(variant.lookId);
      if (!look) {
        problems.push(`${relPath}: okänt lookId ${variant.lookId}`);
        continue;
      }
      const loaded = getVariantById(variant.scaffoldId as never, String(variant.id));
      const tokens = loaded?.themeTokens;
      if (!loaded || !tokens) {
        problems.push(`${relPath}: laddades inte ur registret`);
        continue;
      }
      expect(loaded.lookId).toBe(look.id);
      for (const [key, value] of Object.entries(variant.themeTokens ?? {})) {
        if (tokens[key as keyof typeof tokens] !== value) problems.push(`${relPath}: egen token ${key} skrevs över`);
      }
      const required = [
        "background", "foreground", "card", "cardForeground", "primary", "primaryForeground",
        "secondary", "secondaryForeground", "muted", "mutedForeground", "accent",
        "accentForeground", "border", "ring", "radius",
      ] as const;
      for (const key of required) {
        if (!tokens[key]) problems.push(`${relPath}: saknar ${key} efter arv`);
      }
      for (const [text, surface] of [
        ["foreground", "background"], ["cardForeground", "card"],
        ["primaryForeground", "primary"], ["secondaryForeground", "secondary"],
        ["accentForeground", "accent"], ["mutedForeground", "background"],
        ["mutedForeground", "card"], ["mutedForeground", "muted"],
      ] as const) {
        const a = parseCssColor(tokens[text] ?? "");
        const b = parseCssColor(tokens[surface] ?? "");
        if (!a || !b) {
          problems.push(`${relPath}: ${text}/${surface} går inte att tolka`);
          continue;
        }
        const ratio = contrastRatio(a, b);
        if (ratio < WCAG_AA_NORMAL_TEXT) {
          problems.push(`${relPath}: ${text} på ${surface} = ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("a variant without lookId keeps exactly its own theme tokens", () => {
    const plain = variantFiles.filter(({ variant }) => variant.lookId === undefined);
    expect(plain.length).toBeGreaterThan(30);
    for (const { relPath, variant } of plain) {
      const loaded = getVariantById(variant.scaffoldId as never, String(variant.id));
      expect(loaded?.lookId, relPath).toBeUndefined();
      expect(loaded?.themeTokens ?? {}, relPath).toEqual(variant.themeTokens ?? {});
    }
  });

  it("every sourceTemplateIds entry resolves to a real v0-mall in the Blob manifest", () => {
    const manifest = JSON.parse(fs.readFileSync(BLOB_MANIFEST_PATH, "utf-8")) as {
      templates?: Array<{ id?: string }>;
    };
    const blobIds = new Set(
      (manifest.templates ?? []).map((t) => String(t.id ?? "")).filter(Boolean),
    );
    const dead: string[] = [];
    for (const { relPath, variant } of variantFiles) {
      for (const id of variant.sourceTemplateIds ?? []) {
        if (!blobIds.has(id)) dead.push(`${relPath}: ${id}`);
      }
    }
    expect(dead, "dead sourceTemplateIds — use Blob ids from template-blob-manifest.json").toEqual(
      [],
    );
  });

  /**
   * A category the runtime can never select (`components`, `design-systems`,
   * plain `ai`, …) is dead config: it costs an addendum entry and reads like a
   * curated candidate while contributing nothing. The 2026-07-22 one-shot
   * remap left four such ids behind; this guard stops any writer — Backoffice,
   * a script or a hand edit — from reintroducing them.
   */
  it("no sourceTemplateIds entry points to a category the runtime can never select", () => {
    const dead = variantFiles.flatMap(({ relPath, variant }) =>
      validateVariantTemplateReferences(variant.sourceTemplateIds ?? []).issues
        .filter((issue) => issue.code === "never-selectable-template")
        .map((issue) => `${relPath}: ${issue.templateId}`),
    );
    expect(dead, "never-selectable sourceTemplateIds — remove them, they are dead config").toEqual(
      [],
    );
  });

  it("every inspiration variant resolves a selectable template or is deliberately curated off", () => {
    const unresolved: string[] = [];
    const curatedOff: string[] = [];
    for (const { relPath, variant } of inspirationVariantFiles) {
      const result = validateVariantTemplateReferences(variant.sourceTemplateIds ?? []);
      if (result.issues.some((issue) => issue.code === "no-runtime-selectable-template")) {
        unresolved.push(relPath);
      } else if (result.selectedTemplateId === null) {
        curatedOff.push(relPath);
      }
    }

    expect(unresolved, "variants without runtime-selectable template inspiration").toEqual([]);
    // Every eligible candidate disabled ⇒ runtime sends no template
    // inspiration. That is a curator decision (K1), so it is listed explicitly:
    // adding a variant here must be a conscious choice, not an accident.
    expect(curatedOff.sort(), "variants whose inspiration is curated off").toEqual([
      "base-nextjs/starter-neutral.json",
    ]);
  });

  it("uses the same runtime-selectability and addendum decision for save-time checks", () => {
    // Curator-disabled candidates are not selectable, but a variant that cites
    // only disabled templates is curated off — not broken.
    expect(validateVariantTemplateReferences(["8Y9E0cStKrW"])).toEqual({
      selectedTemplateId: null,
      disabledCandidateIds: ["8Y9E0cStKrW"],
      issues: [],
    });

    // A usable candidate always wins over a disabled one, in any order.
    expect(validateVariantTemplateReferences(["8Y9E0cStKrW", "zoQPxUaTqvE"])).toMatchObject({
      selectedTemplateId: "zoQPxUaTqvE",
      disabledCandidateIds: ["8Y9E0cStKrW"],
      issues: [],
    });

    const neverSelectable = validateVariantTemplateReferences(["0NFF1rjZrz5"]);
    expect(neverSelectable.selectedTemplateId).toBeNull();
    expect(neverSelectable.issues).toEqual([
      expect.objectContaining({ code: "never-selectable-template", templateId: "0NFF1rjZrz5" }),
      expect.objectContaining({ code: "no-runtime-selectable-template" }),
    ]);

    expect(validateVariantTemplateReferences(["not-a-blob-id"]).issues).toEqual([
      expect.objectContaining({ code: "unknown-template", templateId: "not-a-blob-id" }),
      expect.objectContaining({ code: "no-runtime-selectable-template" }),
    ]);
  });

  it("every referenced template has a current or explicitly disabled addendum", () => {
    const missingOrStale = variantFiles.flatMap(({ relPath, variant }) =>
      validateVariantTemplateReferences(variant.sourceTemplateIds ?? []).issues
        .filter((issue) => issue.code.endsWith("addendum"))
        .map((issue) => `${relPath}: ${issue.detail}`),
    );

    expect(
      missingOrStale.sort(),
      "variant template addenda must cover every cited Blob id; run npm run templates:addenda -- --write",
    ).toEqual([]);
  });

  it("carries no addendum entry that no variant cites", () => {
    // `templates:addenda --write` preserves existing entries, so a removed
    // sourceTemplateId leaves its excerpts behind unless pruned by hand.
    const addenda = parseVariantTemplateAddendaRegistry(
      JSON.parse(fs.readFileSync(TEMPLATE_ADDENDA_PATH, "utf-8")) as unknown,
    );
    const cited = new Set(variantFiles.flatMap(({ variant }) => variant.sourceTemplateIds ?? []));
    const orphaned = addenda.templates
      .map((entry) => entry.templateId)
      .filter((templateId) => !cited.has(templateId));
    expect(orphaned, "addenda entries without any citing variant").toEqual([]);
  });

  /**
   * The registry was bound only to the archive SHA, so it could not tell that
   * the *extractor* had changed. `npm run templates:addenda -- --check` is not
   * wired into CI, which made the test suite the only place this can be caught:
   * without this assertion, tightening an extraction rule left the old excerpts
   * shipping to the LLM with every check green.
   */
  it("every generated addendum was produced by the current extractor", () => {
    const addenda = parseVariantTemplateAddendaRegistry(
      JSON.parse(fs.readFileSync(TEMPLATE_ADDENDA_PATH, "utf-8")) as unknown,
    );
    const expected = computeExtractorSha256(ROOT);
    const outdated = addenda.templates
      .filter(
        (entry) => entry.reviewStatus === "generated" && entry.extractorSha256 !== expected,
      )
      .map((entry) => entry.templateId);

    expect(
      outdated,
      "the extractor changed since these excerpts were extracted; run npm run templates:addenda -- --write",
    ).toEqual([]);
  });

  /**
   * H08: an addendum that runtime picks without any prompt context reaches every
   * init of that variant. Basehub, analytics, env reads and database SDKs are a
   * foreign backend that the model may copy into a site that cannot resolve
   * them. `reviewed` is a human curator verdict and is outside this gate.
   */
  it("no default-picked generated addendum carries backend imports", () => {
    const addenda = parseVariantTemplateAddendaRegistry(
      JSON.parse(fs.readFileSync(TEMPLATE_ADDENDA_PATH, "utf-8")) as unknown,
    );
    const byId = new Map(addenda.templates.map((entry) => [entry.templateId, entry] as const));
    const backend = /\bbasehub\b|@vercel\/analytics|\bprocess\.env\b|supabase/i;
    const leaks = inspirationVariantFiles.flatMap(({ relPath, variant }) => {
      const templateId = validateVariantTemplateReferences(variant.sourceTemplateIds ?? []).selectedTemplateId;
      const entry = templateId ? byId.get(templateId) : undefined;
      if (entry?.reviewStatus !== "generated") return [];
      return entry.structuralReferences
        .filter((reference) => backend.test(reference.excerpt))
        .map((reference) => `${relPath}: ${templateId} ${reference.path}`);
    });

    expect(
      leaks,
      "default-picked generated excerpts with backend code: a curator reviews them, or set the entry to disabled",
    ).toEqual([]);
  });

  it("every variant has curated signaturePatterns (no half-finished variants)", () => {
    const missing: string[] = [];
    for (const { relPath, variant } of variantFiles) {
      const sp = variant.signaturePatterns;
      const ok =
        sp &&
        (sp.layouts?.length ?? 0) >= 3 &&
        (sp.motifs?.length ?? 0) >= 2 &&
        (sp.antiPatterns?.length ?? 0) >= 2;
      if (!ok) missing.push(relPath);
    }
    expect(
      missing,
      "variants missing signaturePatterns — run: npm run scaffolds:variant-patterns -- --only=<id>",
    ).toEqual([]);
  });

  it("variant-embeddings index matches the variant set exactly (no stale/missing entries)", () => {
    // Git-ignorerad artefakt som `npm run embeddings:ensure` hämtar (CI kör den
    // före sviten). Saknas den ska testet falla, inte räknas som godkänt.
    if (!fs.existsSync(EMBEDDINGS_PATH)) {
      throw new Error(`${EMBEDDINGS_PATH} saknas: kör npm run embeddings:ensure`);
    }
    const embeddings = JSON.parse(fs.readFileSync(EMBEDDINGS_PATH, "utf-8")) as {
      embeddings?: Array<{ id?: string; scaffoldId?: string }>;
    };
    const indexed = new Set(
      (embeddings.embeddings ?? []).map((e) => `${e.scaffoldId}/${e.id}`),
    );
    const actual = new Set(
      variantFiles.map(({ variant }) => `${variant.scaffoldId}/${variant.id}`),
    );
    const missing = [...actual].filter((key) => !indexed.has(key));
    const stale = [...indexed].filter((key) => !actual.has(key));
    expect(
      missing,
      "variants missing from embeddings index — run: npm run scaffolds:variant-embeddings",
    ).toEqual([]);
    expect(
      stale,
      "stale embeddings entries for deleted variants — run: npm run scaffolds:variant-embeddings",
    ).toEqual([]);
  });

  /**
   * H08: the test above compares ids only, so 5 of 41 vectors stayed in use
   * after their variant text changed. Each entry carries `textSha256` of the
   * embedded text since H08. Entries from older artifacts have none; they are
   * reported as not checked and leave this test skipped, never passed.
   */
  it("every variant embedding was made from the variant's current text", (context) => {
    if (!fs.existsSync(EMBEDDINGS_PATH)) {
      console.warn(`[not checked] ${EMBEDDINGS_PATH} missing — run: npm run embeddings:sync`);
      context.skip("variant embeddings index missing");
    }
    const index = JSON.parse(fs.readFileSync(EMBEDDINGS_PATH, "utf-8")) as {
      embeddings?: Array<{ id?: string; scaffoldId?: string; textSha256?: string }>;
    };
    const byKey = new Map((index.embeddings ?? []).map((entry) => [`${entry.scaffoldId}/${entry.id}`, entry]));
    const stale: string[] = [];
    const unchecked: string[] = [];
    for (const { variant } of variantFiles) {
      const key = `${variant.scaffoldId}/${variant.id}`;
      const entry = byKey.get(key);
      // A missing entry is reported by the id-set test above.
      if (!entry) continue;
      if (!entry.textSha256) {
        unchecked.push(key);
      } else if (entry.textSha256 !== variantEmbeddingTextSha256(variant as VariantEmbeddingSource)) {
        stale.push(key);
      }
    }

    expect(
      stale,
      "variants changed after their embedding was made — the owner runs: npm run scaffolds:variant-embeddings -- --require-blob",
    ).toEqual([]);
    if (unchecked.length > 0) {
      console.warn(
        `[not checked] ${unchecked.length} variant embeddings have no textSha256 (made before H08); ` +
          `the owner runs: npm run scaffolds:variant-embeddings -- --require-blob. ${unchecked.join(", ")}`,
      );
      context.skip(`${unchecked.length} variant embeddings not checked: no textSha256`);
    }
  });

  it("each scaffold has exactly one default variant", () => {
    const defaultsByScaffold = collectDefaultVariantIds(getScaffoldIds(), variantFiles);
    // "At most one" left the zero-default case green, and a scaffold with no
    // default silently falls back to the first alphabetically sorted variant in
    // `getDefaultVariantForScaffold` — a design direction chosen by filename.
    const wrong = [...defaultsByScaffold.entries()].filter(([, ids]) => ids.length !== 1);
    expect(wrong, "convention: exactly one default variant per scaffold").toEqual([]);
  });

  it("seeds canonical scaffolds so a zero-variant family fails exact-one-default", () => {
    const defaultsByScaffold = collectDefaultVariantIds(["empty-scaffold"], []);
    const wrong = [...defaultsByScaffold.entries()].filter(([, ids]) => ids.length !== 1);

    expect(wrong).toEqual([["empty-scaffold", []]]);
  });

  it("every inspiration variant declares at least one sourceTemplateId", () => {
    // The dead-id check above iterates the array, so an EMPTY array passed
    // silently — a variant with no provenance at all was never flagged.
    const withoutSource = inspirationVariantFiles
      .filter(({ variant }) => (variant.sourceTemplateIds ?? []).length === 0)
      .map(({ relPath }) => relPath);
    expect(
      withoutSource,
      "variants must cite the v0-mall(ar) they were derived from",
    ).toEqual([]);
  });

  it("Scaffold: Av variants carry no template provenance", () => {
    // `finalize-prompts.ts` never resolves inspiration for the off-baseline
    // scaffold, so any id here is dead config that only looks curated.
    const withSource = variantFiles
      .filter(
        ({ variant }) =>
          variant.scaffoldId === SCAFFOLD_OFF_BASELINE_ID &&
          (variant.sourceTemplateIds ?? []).length > 0,
      )
      .map(({ relPath }) => relPath);
    expect(withSource, "Scaffold: Av never resolves template inspiration").toEqual([]);
  });
});
