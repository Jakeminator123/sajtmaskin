import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { getAiModelsManifest, getBriefingEnvKeysFromManifest } from "@/lib/ai-models/load-manifest";
import { AI_OPENING_IMAGE_ENV_KEYS } from "@/lib/config";
import { CONTROL_AREAS, CONTROL_MAP, CONTROL_VIEWS, getControlRow, isEditable, type ControlKind, type SourceRef } from "./control-map";

const ROOT = join(__dirname, "../../..");

const key = ({ file, symbol }: SourceRef) => `${file} · ${symbol}`;

const envKeyNames = (id: string) => getControlRow(id)?.envKeys?.map(({ key: name }) => name);

const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

interface CodeFile {
  /** Repo path with forward slashes. */
  path: string;
  /** Without comments: a path or a key named in a comment is neither a load nor a read. */
  code: string;
}

function withoutComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** Runtime code under src/: no tests and not the map itself, which names every target. */
function runtimeSources(dir = join(ROOT, "src")): CodeFile[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return path === join(ROOT, "src/lib/atlas") ? [] : runtimeSources(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [{ path: relative(ROOT, path).split(sep).join("/"), code: withoutComments(readFileSync(path, "utf8")) }];
  });
}

/** Quoted paths in the code, from the repo root: `@/x` is src/x, `./x` sits next to the file, `"config", "x"` joins to config/x. */
function quotedPaths({ path, code }: CodeFile): string[] {
  const single = [...code.matchAll(/["'`]([\w@./-]+)["'`]/g)].map(([, spec]) => spec);
  const joined = [...code.matchAll(/["'][\w.-]+["'](?:\s*,\s*["'][\w.-]+["'])+/g)].map(([run]) => run.replace(/["'\s]/g, "").split(",").join("/"));
  return [...single, ...joined].map((spec) => {
    if (spec.startsWith("@/")) return posix.normalize(`src/${spec.slice(2)}`);
    if (spec.startsWith(".")) return posix.normalize(posix.join(posix.dirname(path), spec));
    return posix.normalize(spec);
  });
}

/**
 * The runtime files that load a JSON file: those that name it (an import or a
 * path). When none does, those that name a folder above it outside src/, as
 * code that reads every file in a folder does (`"config", "scaffold-variants"`).
 */
function jsonLoaders(code: readonly CodeFile[], file: string): CodeFile[] {
  const named = code.filter((entry) => quotedPaths(entry).includes(file));
  if (named.length) return named;
  return code.filter((entry) =>
    quotedPaths(entry).some((folder) => !folder.startsWith("src/") && folder.split("/").length >= 2 && file.startsWith(`${folder}/`)),
  );
}

/** A read of a JSON key: `.key`, `?.key`, `["key"]` or the key as a string. A type member alone (`key: string`) is no read. */
function readsJsonKey(code: string, name: string): boolean {
  return new RegExp(`[.?]${name}\\b|["'\`]${name}["'\`]`).test(code);
}

/** Repo files matching a pattern where `*` stands for one path segment or part of one. */
function expandPattern(pattern: string): string[] {
  const walk = (dir: string, parts: readonly string[]): string[] => {
    const [part, ...rest] = parts;
    const name = new RegExp(`^${part.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`);
    const abs = join(ROOT, dir);
    if (!existsSync(abs)) return [];
    return readdirSync(abs, { withFileTypes: true })
      .filter((entry) => name.test(entry.name) && (rest.length ? entry.isDirectory() : entry.isFile()))
      .flatMap((entry) => {
        const path = dir ? `${dir}/${entry.name}` : entry.name;
        return rest.length ? walk(path, rest) : [path];
      });
  };
  return walk("", pattern.split("/"));
}

/** Where a key first sits in a JSON value, depth first. */
function jsonKeyPath(value: unknown, name: string, path: readonly string[] = []): string[] | null {
  if (!value || typeof value !== "object") return null;
  if (Object.hasOwn(value, name)) return [...path, name];
  for (const [child, inner] of Object.entries(value)) {
    const found = jsonKeyPath(inner, name, [...path, child]);
    if (found) return found;
  }
  return null;
}

function hasJsonPath(value: unknown, path: readonly string[]): boolean {
  let node = value;
  for (const name of path) {
    if (!node || typeof node !== "object" || !Object.hasOwn(node, name)) return false;
    node = (node as Record<string, unknown>)[name];
  }
  return true;
}

/**
 * Other files of the same kind as a target, which an order naming only the
 * target would keep the agent out of: the same file name in a neighbouring
 * folder that holds the same symbol, or, for a data key (`"key"` or `key:`),
 * a neighbouring file with the same extension that holds the key in the same place.
 */
function sameKindFiles({ file, symbol }: SourceRef): string[] {
  const parts = file.split("/");
  const holds = (path: string) => read(path).includes(symbol);
  const found = parts.slice(0, -1).flatMap((_, index) =>
    expandPattern(parts.map((part, at) => (at === index ? "*" : part)).join("/")).filter(holds),
  );
  if (/^"\w+"$/.test(symbol) && file.endsWith(".json")) {
    const keyPath = jsonKeyPath(JSON.parse(read(file)), symbol.slice(1, -1));
    const neighbours = expandPattern([...parts.slice(0, -1), "*.json"].join("/"));
    found.push(...neighbours.filter((path) => keyPath && hasJsonPath(JSON.parse(read(path)), keyPath)));
  } else if (/^\w+:$/.test(symbol)) {
    found.push(...expandPattern([...parts.slice(0, -1), `*${posix.extname(file)}`].join("/")).filter(holds));
  }
  return [...new Set(found)].filter((path) => path !== file && !/\.test\.tsx?$/.test(path));
}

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

  it("never points a change at a JSON key that the code loading that JSON file does not read", () => {
    // A key read only by code that never loads the file does not count: «notes» is read
    // elsewhere under src/, but not by the manifest's loader, so it is no target on J3.
    const code = runtimeSources();
    const unread = CONTROL_MAP.filter(isEditable).flatMap(({ id, sources }) =>
      sources
        .filter(({ file, symbol }) => file.endsWith(".json") && /^"\w+"$/.test(symbol))
        .filter(({ file, symbol }) => !jsonLoaders(code, file).some((loader) => readsJsonKey(loader.code, symbol.slice(1, -1))))
        .map((ref) => `${id}: ${key(ref)}`),
    );
    expect(unread).toEqual([]);
  });

  it("lets a row whose target is one file among several of the same kind reach the others, never a locked source", () => {
    const locked = new Set(
      CONTROL_MAP.filter((row) => row.kind === "låst").flatMap(({ sources, context = [] }) => [...sources, ...context].map(({ file }) => file)),
    );
    const problems = CONTROL_MAP.filter(isEditable).flatMap(({ id, sources, siblings }) => {
      const own = sources.map(({ file }) => file);
      const reached = siblings ? expandPattern(siblings.pattern) : [];
      const unreached = sources.flatMap(sameKindFiles).filter((path) => !own.includes(path) && !reached.includes(path));
      return [
        ...[...new Set(unreached)].map((path) => `${id}: ${path} is the same kind of file, but no siblings pattern reaches it`),
        ...(siblings && !own.some((path) => reached.includes(path)) ? [`${id}: ${siblings.pattern} misses the row's own target`] : []),
        ...(siblings && reached.every((path) => own.includes(path)) ? [`${id}: ${siblings.pattern} reaches no other file`] : []),
        ...reached.filter((path) => locked.has(path)).map((path) => `${id}: ${path} is a locked row's source`),
        ...(siblings && (!siblings.choose.trim() || !siblings.noun.trim()) ? [`${id}: siblings without a noun or a way to choose`] : []),
      ];
    });
    expect(problems).toEqual([]);
  });

  it("keeps the protective rules the third review found in A4, A5a, B9, D3, H3, H4 and M7", () => {
    const texts = (id: string) => getControlRow(id)?.mustKeep?.map(({ text }) => text) ?? [];
    expect(texts("A4")).toContain("Button and badge text must reach WCAG AA, 4.5:1");
    expect(texts("A5a")).toContain("Never present an invented review, reviewer, phone number or address as real.");
    expect(texts("B9")).toContain(
      "Do not introduce cart, checkout, product catalog, inventory, or payment-provider flows unless the user explicitly asks for online ordering.",
    );
    expect(texts("D3")).toContain("only with numbers supplied by the brief or verified sources");
    expect(texts("H3")).toContain("Never name or imply a specific person, brand, place or the company itself.");
    expect(texts("H4")).toContain("Add no `requestedCapabilities`, providers or packages because of this expansion.");
    expect(texts("M7")).toEqual(
      expect.arrayContaining(["Hitta ALDRIG på UI-ytor som inte uttryckligen finns i kontexten.", "Nämn aldrig intern infrastruktur eller leverantörer."]),
    );
  });

  it("keeps every must-keep text inside the row's own targets, where it still stands", () => {
    const wrong = CONTROL_MAP.flatMap(({ id, kind, sources, mustKeep = [] }) =>
      mustKeep
        .filter(({ file, text, why }) =>
          !isEditable({ kind }) ||
          !why.trim() ||
          !sources.some((ref) => ref.file === file) ||
          !read(file).includes(text),
        )
        .map(({ file, text }) => `${id}: ${file} · ${text}`),
    );
    expect(wrong).toEqual([]);
    // L6's catalogue carries the rule against invented facts itself: the reference and its own bans.
    expect(getControlRow("L6")?.mustKeep?.map(({ text }) => text)).toEqual(
      expect.arrayContaining(["${NO_INVENTION}", "Never invent"]),
    );
  });

  it("points B9 at the texts that drive its guidance", () => {
    const b9 = getControlRow("B9");
    expect(b9?.sources.every(({ file }) => file === "src/lib/gen/guidance-resolvers.ts")).toBe(true);
    expect(b9?.sources.map(({ symbol }) => symbol)).toEqual(
      expect.arrayContaining(["buildDomainStructureHints", "resolveMotionGuidance", "resolveQualityBarGuidance", "resolveSeasonalPaletteGuidance"]),
    );
  });

  it("never offers C1's rule for customer design decisions through H2", () => {
    // DESIGN_DECISION_GUIDANCE is sent only inside the customer-intent rules (C1, locked).
    const h2 = getControlRow("H2");
    expect(h2?.sources.map(({ symbol }) => symbol)).not.toContain("DESIGN_DECISION_GUIDANCE");
    expect(h2?.context?.map(({ symbol }) => symbol)).toContain("DESIGN_DECISION_GUIDANCE");
  });

  it("says K5's prompt only runs when the AI image is switched on", () => {
    const k5 = getControlRow("K5");
    expect(k5?.reason).toContain(AI_OPENING_IMAGE_ENV_KEYS.enabled);
    expect(k5?.context?.map(({ symbol }) => symbol)).toContain("createOpeningAiImageSession");
  });

  it("names the chat's fallback texts on L11 and keeps it view only", () => {
    const l11 = getControlRow("L11");
    expect(l11?.kind).toBe("visa");
    expect(l11?.sources.map(key)).toContain("src/components/openclaw/OpenClawChat.tsx · getKostnadsfriSurfaceContent");
    expect(l11?.reason).not.toMatch(/inga standardvärden/);
  });

  it("names the environment variables that outrank a default, from the code that reads them", () => {
    expect(envKeyNames("K4")).toEqual(Object.values(AI_OPENING_IMAGE_ENV_KEYS));
    expect(envKeyNames("J4")).toEqual(Object.values(getBriefingEnvKeysFromManifest()));
    expect(envKeyNames("J1")).toEqual(Object.values(getAiModelsManifest().buildProfiles.envKeys));
    const policy = readFileSync(join(ROOT, "config/env-policy.json"), "utf8");
    const unknown = CONTROL_MAP.flatMap(({ id, envKeys = [] }) =>
      envKeys.filter(({ key: name }) => !policy.includes(`"${name}"`)).map(({ key: name }) => `${id}: ${name}`),
    );
    expect(unknown).toEqual([]);
    // «Set» must not read as «decides everything»: every variable says what it reaches.
    const unscoped = CONTROL_MAP.flatMap(({ id, envKeys = [] }) =>
      envKeys.filter(({ scope }) => !scope?.trim()).map(({ key: name }) => `${id}: ${name}`),
    );
    expect(unscoped).toEqual([]);
  });

  it("lets J4 change the per-tier brief models, and says the builder's default never reads the assist variable", () => {
    const j4 = getControlRow("J4");
    // The server auto-brief takes perTierBriefing[tier].briefingModel before briefing.defaults.
    expect(getAiModelsManifest().perTierBriefing).toBeTruthy();
    expect(j4?.sources.map(key)).toEqual([
      'config/ai_models/manifest.json · "briefing"',
      'config/ai_models/manifest.json · "perTierBriefing"',
    ]);
    const assist = j4?.envKeys?.find(({ key: name }) => name === "SAJTMASKIN_ASSIST_MODEL");
    expect(assist?.scope).toMatch(/Når inte byggarens förval/);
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
