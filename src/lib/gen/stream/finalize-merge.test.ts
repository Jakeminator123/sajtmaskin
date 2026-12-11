/**
 * OMTAG 1·05 — tests för scaffold-default-blockering av `app/page.tsx`.
 *
 * Innan fixen: om LLM skrev om `app/layout.tsx` men inte `app/page.tsx`,
 * persisterade mergen scaffold-defaultens page.tsx under användarens
 * layout. Resultat: "Nordic Future Summit"-innehåll under en ny brand.
 *
 * Efter fixen: scaffold-defaultens `app/page.tsx` EXCLUDERAS ur merge-basen.
 * Om LLM inte emittade sin egen page.tsx hamnar den inte i det slutliga
 * filesJson:t och finalize-version markerar versionen verification-blocked
 * via en ny preflight-issue i category `code_structure_failure`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";

import type { ScaffoldManifest } from "@/lib/gen/scaffolds";
import type { DossierEntry } from "@/lib/gen/dossiers";
import type { RoutePlan } from "@/lib/gen/route-plan";
import { parseCodeProject, serializeCodeProject } from "@/lib/gen/parser";
import { devLogAppend } from "@/lib/logging/dev-log";
import { nonTextFileView } from "@/lib/gen/context/file-context-builder";
import {
  keepFilesHiddenFromModel,
  mergeGeneratedProjectFiles,
  nonTextFilePaths,
  prepareGeneratedProjectCandidate,
  serializeProjectCandidateForVerifier,
  updateEmittedFilesAfterRepair,
  removeExplicitlyRemovedDossierFiles,
} from "./finalize-merge";

type CrossFileFix = {
  sourceFile: string;
  missingImport: string;
  stubFile: string;
};

const checkCrossFileImports = vi.hoisted(() =>
  vi.fn(
    (files: unknown): { files: unknown; fixes: CrossFileFix[] } => ({
      files,
      fixes: [],
    }),
  ),
);

vi.mock("@/lib/logging/dev-log", () => ({
  devLogAppend: vi.fn(),
  devLogFinalizeSite: vi.fn(),
}));
vi.mock("@/lib/utils/debug", () => ({
  warnLog: vi.fn(),
  debugLog: vi.fn(),
  infoLog: vi.fn(),
  errorLog: vi.fn(),
}));
vi.mock("@/lib/gen/autofix/rules/cross-file-import-checker", () => ({
  checkCrossFileImports,
}));
vi.mock("@/lib/db/chat-repository-pg", () => {
  throw new Error("Project candidate preparation must not load the DB repository");
});
vi.mock("@/lib/observability/metrics", () => ({
  incIngressEvent: vi.fn(),
}));

const getDossierFileContent = vi.hoisted(() =>
  vi.fn<(klass: string, id: string, relPath: string) => string | null>(() => null),
);
vi.mock("@/lib/gen/dossiers/registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gen/dossiers/registry")>();
  return {
    ...actual,
    getDossierFileContent: (...args: [string, string, string]) =>
      getDossierFileContent(...args),
  };
});

describe("removeExplicitlyRemovedDossierFiles portable identities", () => {
  function dossier(id: string, path: string): DossierEntry {
    return {
      id,
      class: "soft",
      label: id,
      capability: id,
      codeFidelity: "verbatim",
      complexity: "simple",
      defaultForCapability: false,
      summary: "Synthetic dossier used for portable removal identity tests.",
      files: [{ path, role: "shared" }],
      lastVerified: "2026-01-01",
    };
  }

  it("does not remove a case alias still owned by an active dossier", () => {
    const files = [{ path: "components/foo.ts", content: "kept", language: "ts" as const }];
    expect(
      removeExplicitlyRemovedDossierFiles({
        files,
        removedDossiers: [dossier("removed", "components/Foo.ts")],
        selectedDossiers: [dossier("active", "components/foo.ts")],
      }),
    ).toEqual({ files, removedPaths: [] });
  });

  it("matches removal case-insensitively but reports the actual normalized file path", () => {
    expect(
      removeExplicitlyRemovedDossierFiles({
        files: [{ path: "components/foo.ts", content: "removed", language: "ts" }],
        removedDossiers: [dossier("removed", "components/Foo.ts")],
        selectedDossiers: [],
      }),
    ).toEqual({ files: [], removedPaths: ["components/foo.ts"] });
  });

  it("keeps a shared path still claimed by a preserved existing dossier", () => {
    const files = [{ path: "components/shared.ts", content: "kept", language: "ts" as const }];
    expect(
      removeExplicitlyRemovedDossierFiles({
        files,
        removedDossiers: [dossier("removed", "components/shared.ts")],
        selectedDossiers: [],
        preservedDossiers: [dossier("preserved", "components/shared.ts")],
      }),
    ).toEqual({ files, removedPaths: [] });
  });
});

describe("existing dossier verbatim preservation", () => {
  const olderClerk = {
    id: "clerk-auth",
    class: "hard",
    capability: "auth",
    codeFidelity: "verbatim",
    files: [
      { path: "components/middleware.ts", role: "server", injectionMode: "verbatim" },
      {
        path: "components/lib/clerk/config.ts",
        role: "shared",
        injectionMode: "rewritable",
      },
    ],
  } as unknown as DossierEntry;

  beforeEach(() => {
    vi.clearAllMocks();
    checkCrossFileImports.mockReset();
    getDossierFileContent.mockImplementation((_klass, _id, path) =>
      path === "components/middleware.ts" ? "new catalog middleware" : null,
    );
    checkCrossFileImports.mockImplementation((files: unknown) => ({ files, fixes: [] }));
  });

  it("restores previous Clerk core before the first checker without seeding rewritable config", () => {
    checkCrossFileImports.mockImplementationOnce((files: unknown) => {
      expect(files).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: "middleware.ts", content: "older clerk middleware" }),
        ]),
      );
      expect(
        (files as Array<{ path: string }>).some((file) => file.path.includes("lib/clerk/config")),
      ).toBe(false);
      return { files, fixes: [] };
    });
    const result = prepareGeneratedProjectCandidate({
      chatId: "preserve-clerk",
      contentForVersion: serializeCodeProject([
        { path: "middleware.ts", content: "new catalog middleware", language: "ts" },
        { path: "app/page.tsx", content: "export default function Page(){}", language: "tsx" },
      ]),
      resolvedScaffold: null,
      previousFiles: [
        { path: "middleware.ts", content: "older clerk middleware", language: "ts" },
        { path: "app/page.tsx", content: "export default function Page(){}", language: "tsx" },
      ],
      selectedDossiers: [],
      preservedDossiers: [olderClerk],
    });
    expect(result.incompleteFiles).toBeUndefined();
    expect(checkCrossFileImports).toHaveBeenCalledTimes(1);
    const files = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    expect(files).toContainEqual(
      expect.objectContaining({ path: "middleware.ts", content: "older clerk middleware" }),
    );
    expect(files.some((file) => file.path.includes("lib/clerk/config"))).toBe(false);
  });

  it("fails closed when the first checker mutates preserved bytes", () => {
    checkCrossFileImports.mockImplementationOnce((files: unknown) => ({
      files: (files as Array<{ path: string; content: string; language: "ts" }>).map((file) =>
        file.path === "middleware.ts" ? { ...file, content: "fixer drift" } : file,
      ),
      fixes: [{ sourceFile: "middleware.ts", missingImport: "./x", stubFile: "x.ts" }],
    }));
    expect(() =>
      mergeGeneratedProjectFiles({
        chatId: "preserve-clerk-drift",
        originalFilesJson: "[]",
        generatedFiles: [],
        resolvedScaffold: null,
        previousFiles: [
          { path: "middleware.ts", content: "older clerk middleware", language: "ts" },
        ],
        selectedDossiers: [],
        preservedDossiers: [olderClerk],
      }),
    ).toThrow("preserved-verbatim-mutation");
  });
});

function makeScaffold(): ScaffoldManifest {
  return {
    id: "test-scaffold",
    label: "Test Scaffold",
    description: "test",
    version: "1.0.0",
    siteKind: "landing-page",
    features: [],
    promptHints: [],
    files: [
      {
        path: "app/page.tsx",
        content: "export default function Page() { return <div>Scaffold default</div>; }",
      },
      {
        path: "app/layout.tsx",
        content:
          "export default function Layout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }",
      },
      {
        path: "app/globals.css",
        content: "/* scaffold globals */",
      },
      {
        path: "tailwind.config.ts",
        content: "export default {};",
      },
    ],
  } as unknown as ScaffoldManifest;
}

function makeDossier(
  id: string,
  capability: string,
  paths: string[],
): DossierEntry {
  return {
    id,
    capability,
    files: paths.map((path) => ({
      path,
      role: "shared",
      injectionMode: "rewritable",
    })),
  } as unknown as DossierEntry;
}

describe("shared project candidate preparation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getDossierFileContent.mockReturnValue(null);
  });

  it("does not count an assembled scaffold page or unchanged repair echo as a model emission", () => {
    const scaffold = makeScaffold();
    const candidateFiles = scaffold.files.map((file) => ({ ...file, language: "tsx" }));
    const emittedFiles = [candidateFiles.find((file) => file.path === "app/layout.tsx")!];
    const echoed = updateEmittedFilesAfterRepair(emittedFiles, candidateFiles, candidateFiles, "llm");
    expect(echoed).toEqual(emittedFiles);
    const result = prepareGeneratedProjectCandidate({
      chatId: "candidate-provenance",
      contentForVersion: serializeCodeProject(candidateFiles),
      emittedFiles: echoed,
      resolvedScaffold: scaffold,
    });
    expect(result.missingEmittedEssentials).toEqual(["app/page.tsx"]);
    expect(JSON.parse(result.filesJson).some((file: { path: string }) => file.path === "app/page.tsx")).toBe(false);
  });

  it("distinguishes a real model repair from a mechanical mutation of an assembled file", () => {
    const scaffold = makeScaffold();
    const candidateFiles = scaffold.files.map((file) => ({ ...file, language: "tsx" }));
    const repairedFiles = candidateFiles.map((file) => file.path === "app/page.tsx"
      ? { ...file, content: "export default function Page(){ return <h1>Actually authored repair</h1>; }" }
      : file);
    expect(updateEmittedFilesAfterRepair([], candidateFiles, repairedFiles, "mechanical")).toEqual([]);
    const emittedFiles = updateEmittedFilesAfterRepair([], candidateFiles, repairedFiles, "llm");
    expect(emittedFiles.map((file) => file.path)).toEqual(["app/page.tsx"]);
    const result = prepareGeneratedProjectCandidate({
      chatId: "candidate-authored-repair", resolvedScaffold: scaffold,
      contentForVersion: serializeCodeProject(repairedFiles), emittedFiles,
    });
    expect(result.missingEmittedEssentials).toEqual([]);
    expect(JSON.parse(result.filesJson).find((file: { path: string }) => file.path === "app/page.tsx")?.content).toContain("Actually authored repair");
  });

  it("projects env requirements without stored values, comments or multiline secrets", () => {
    const files = [
      { path: "nested/.env.production", language: "env", content: '# fixture-secret-comment\nexport PRIVATE_TOKEN="fixture-secret-value"\nMULTILINE="fixture-secret-first\nfixture-secret-last"\nPUBLIC_URL=https://fixture-secret-url.invalid' },
      { path: "app/page.tsx", language: "tsx", content: "export default function Page(){ return <h1>Kept</h1>; }" },
    ];
    const serialized = serializeProjectCandidateForVerifier(files);
    expect(serialized).toContain("PRIVATE_TOKEN=\nMULTILINE=\nPUBLIC_URL=");
    expect(parseCodeProject(serialized).files).toContainEqual(files[1]);
    expect(serializeProjectCandidateForVerifier(files)).not.toContain("fixture-secret");
    expect(files[0]?.content).toContain("fixture-secret-value");
  });

  // FOTO: the campaign draft's photo files join a first build's version, the
  // draft version's own bytes, after every merge branch.
  describe("the campaign draft's photos", () => {
    const photos = [
      { path: "public/bilder/foto-1.webp", language: "binary", content: "base64:UklGRmhlcm8=" },
      { path: "public/bilder/foto-2.webp", language: "binary", content: "base64:UklGRm9mZmVy" },
    ];
    const page = { path: "app/page.tsx", language: "tsx", content: 'export default function Page(){ return <main><img src="/bilder/foto-1.webp" alt="Kaffe" /><img src="/bilder/foto-2.webp" alt="Bakverk" /></main>; }' };
    const filesOf = (filesJson: string) => JSON.parse(filesJson) as Array<{ path: string; language: string; content: string }>;

    it("carries them in a first build on a scaffold, and they win over a file the model wrote at their path", () => {
      const forged = { path: "public/bilder/foto-1.webp", language: "binary", content: "base64:QU5OQU4=" };
      const result = prepareGeneratedProjectCandidate({
        chatId: "draft-photos", resolvedScaffold: makeScaffold(),
        contentForVersion: serializeCodeProject([page, forged]), campaignDraftPhotos: photos,
      });
      const files = filesOf(result.filesJson);
      for (const photo of photos) expect(files.filter((file) => file.path === photo.path)).toEqual([photo]);
      expect(files.find((file) => file.path === "app/layout.tsx")).toBeDefined();
      expect(result.missingEmittedEssentials).toEqual([]);
    });

    it("carries them without a scaffold, also where the merge would hand back the model's own files", () => {
      const result = prepareGeneratedProjectCandidate({
        chatId: "draft-photos-no-scaffold", resolvedScaffold: null,
        contentForVersion: serializeCodeProject([page]), campaignDraftPhotos: photos,
      });
      expect(filesOf(result.filesJson)).toEqual([page, ...photos]);
    });

    it("leaves a follow-up on its base: the base already has its photos, and a swapped one stays swapped", () => {
      const swapped = { path: "public/bilder/foto-1.webp", language: "binary", content: "base64:Q1VTVE9NRVI=" };
      const result = prepareGeneratedProjectCandidate({
        chatId: "draft-photos-follow-up", resolvedScaffold: makeScaffold(),
        previousFiles: [page, swapped, photos[1]!],
        contentForVersion: serializeCodeProject([page]), campaignDraftPhotos: photos,
      });
      const files = filesOf(result.filesJson);
      expect(files.find((file) => file.path === swapped.path)).toEqual(swapped);
      expect(files.filter((file) => file.path === swapped.path)).toHaveLength(1);
    });

    it("leaves every other build as before", () => {
      const params = { chatId: "no-draft-photos", resolvedScaffold: makeScaffold(), contentForVersion: serializeCodeProject([page]) };
      const before = prepareGeneratedProjectCandidate(params);
      expect(prepareGeneratedProjectCandidate({ ...params, campaignDraftPhotos: [] }).filesJson).toBe(before.filesJson);
      expect(filesOf(before.filesJson).some((file) => file.path.startsWith("public/bilder/"))).toBe(false);
    });

    it("shows a model their paths only, never their bytes", () => {
      const view = serializeProjectCandidateForVerifier([page, ...photos]);
      expect(view).not.toContain("UklGR");
      expect(parseCodeProject(view).files).toEqual([page, ...photos.map((photo) => ({ ...photo, content: nonTextFileView(photo) }))]);
      expect(nonTextFileView(photos[0]!)).toBe("[binary file public/bilder/foto-1.webp: webp, 8 bytes; left out here and kept as it is]");
    });

  // FOTO F1 (samordnarbeslut 2026-12-11): no model sees a binary file's bytes
  // in any turn, so none rewrites one: the base's bytes stay in a follow-up.
  describe("binary files in a follow-up", () => {
    const font = { path: "public/fonts/brand.woff2", language: "binary", content: "base64:d09GMgABAAAA" };
    const logo = { path: "public/logo.png", language: "png", content: "iVBORw0KGgo-raw" };

    it("one line each in a model's view, whatever marks them binary: the language, the base64 prefix or the path", () => {
      const view = serializeProjectCandidateForVerifier([page, font, logo]);
      expect(view).not.toContain("d09GM");
      expect(view).not.toContain("iVBORw0KGgo");
      expect(view).toContain("[binary file public/fonts/brand.woff2: woff2, 9 bytes; left out here and kept as it is]");
      expect(view).toContain("[binary file public/logo.png: png, 15 bytes; left out here and kept as it is]");
      // A view of a view stays the same line.
      expect(nonTextFileView({ path: font.path, content: nonTextFileView(font) })).toBe(nonTextFileView(font));
      expect(nonTextFilePaths([page, font, logo])).toEqual(new Set([font.path, logo.path]));
    });

    it.each([
      ["the campaign's photos", photos],
      ["an imported site's font and logo", [font, logo]],
    ])("keeps %s byte for byte where the model wrote text on their paths", (_name, binaries) => {
      const written = binaries.map((binary) => ({ path: binary.path, language: "svg", content: "<svg>rewritten</svg>" }));
      const result = prepareGeneratedProjectCandidate({
        chatId: "binary-follow-up", resolvedScaffold: null,
        previousFiles: [page, ...binaries],
        contentForVersion: serializeCodeProject([{ ...page, content: page.content.replace("Kaffe", "Kaffe och bakverk") }, ...written]),
      });
      const files = filesOf(result.filesJson);
      for (const binary of binaries) expect(files.filter((file) => file.path === binary.path)).toEqual([binary]);
      expect(files.find((file) => file.path === page.path)?.content).toContain("Kaffe och bakverk");
    });

    it("leaves a follow-up without a rewrite as the merge made it", () => {
      const params = {
        chatId: "binary-follow-up-untouched", resolvedScaffold: null,
        previousFiles: [page, font], contentForVersion: serializeCodeProject([{ ...page, content: page.content.replace("Kaffe", "Te") }]),
      };
      const result = prepareGeneratedProjectCandidate(params);
      expect(filesOf(result.filesJson).find((file) => file.path === font.path)).toEqual(font);
      expect(prepareGeneratedProjectCandidate({ ...params, previousFiles: [page] }).filesJson)
        .toBe(JSON.stringify(filesOf(result.filesJson).filter((file) => file.path !== font.path)));
    });

    // FOTO N1: the write-back of a whole-project repair (merged syntax, the
    // home route) that saw `serializeProjectCandidateForVerifier`.
    it("keeps every file the model saw as a line or as keys, and takes its other answers", () => {
      const env = { path: "config/.env.production", language: "env", content: "PRIVATE_TOKEN=fixture-secret-value" };
      const project = [page, ...photos, font, logo, env];
      const shown = serializeProjectCandidateForVerifier(project);
      expect(shown).not.toContain("fixture-secret-value");
      // The env file as its keys, whether or not the parser keeps its path.
      const echoed = parseCodeProject(shown).files.filter((file) => file.path !== env.path);
      const answered = [...echoed, { ...env, content: "PRIVATE_TOKEN=" }].map((file) =>
        file.path === page.path ? { ...file, content: page.content.replace("Kaffe", "Kaffe och bakverk") }
          : file.path === photos[0]!.path ? { ...file, content: "<svg>rewritten</svg>" }
            : file);
      const added = { path: "components/menu.tsx", language: "tsx", content: "export const Menu = () => null;" };
      const kept = keepFilesHiddenFromModel(project, [...answered, added]);
      for (const binary of [...photos, font, logo, env]) expect(kept.filter((file) => file.path === binary.path)).toEqual([binary]);
      expect(kept.find((file) => file.path === page.path)?.content).toContain("Kaffe och bakverk");
      expect(kept).toContainEqual(added);
    });
  });
  });

  it("preserves a scaffold-less imported base and unions dependencies without mutating inputs", () => {
    const previousFiles = [
      { path: "app/page.tsx", content: "export default function Page(){ return <h1>Imported</h1>; }", language: "tsx" },
      { path: "lib/imported.ts", content: "export const imported = true;", language: "ts" },
      { path: "package.json", content: JSON.stringify({ dependencies: { react: "19", next: "16" }, scripts: { build: "next build" } }), language: "json" },
    ];
    const previousSnapshot = structuredClone(previousFiles);
    const generatedFiles = [
      { path: "app/page.tsx", content: "export default function Page(){ return <h1>Updated imported site</h1>; }", language: "tsx" },
      { path: "package.json", content: JSON.stringify({ dependencies: { three: "1" } }), language: "json" },
    ];
    const result = prepareGeneratedProjectCandidate({
      chatId: "candidate-imported",
      contentForVersion: serializeCodeProject(generatedFiles),
      previousFiles,
      resolvedScaffold: null,
      selectedDossiers: [],
    });
    const mergedFiles = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    expect(result.generatedFiles).toEqual(generatedFiles);
    expect(mergedFiles).toContainEqual(previousFiles[1]);
    expect(mergedFiles.find((file) => file.path === "app/page.tsx")?.content).toContain("Updated imported site");
    expect(JSON.parse(mergedFiles.find((file) => file.path === "package.json")!.content)).toEqual({
      dependencies: { react: "19", next: "16", three: "1" },
      scripts: { build: "next build" },
    });
    expect(result.missingEmittedEssentials).toEqual([]);
    expect(previousFiles).toEqual(previousSnapshot);
  });

  it("keeps parsed emissions separate from protected-path filtering without a scaffold or base", () => {
    const generatedFiles = [
      { path: "app/page.tsx", content: "export default function Page(){ return <h1>Standalone</h1>; }", language: "tsx" },
      { path: "app/api/placeholder/route.ts", content: "export function GET(){ return new Response('broken'); }", language: "ts" },
    ];
    const result = prepareGeneratedProjectCandidate({
      chatId: "candidate-standalone",
      contentForVersion: serializeCodeProject(generatedFiles),
      resolvedScaffold: null,
      selectedDossiers: [],
    });
    expect(result.generatedFiles).toEqual(generatedFiles);
    expect(JSON.parse(result.filesJson)).toEqual([generatedFiles[0]]);
  });

  it.each(["rewritable", "verbatim"] as const)(
    "applies canonical %s dossier policy to parsed files without a scaffold",
    (mode) => {
      const content = mode === "verbatim" ? "canonical bytes" : "model-owned content";
      getDossierFileContent.mockReturnValue("canonical bytes");
      const selected = {
        ...makeDossier("candidate-dossier", "candidate", ["components/Foo.ts"]),
        class: "soft",
        codeFidelity: mode,
        files: [{ path: "components/Foo.ts", role: "shared", injectionMode: mode }],
      } as DossierEntry;
      const result = prepareGeneratedProjectCandidate({
        chatId: `candidate-dossier-${mode}`,
        contentForVersion: serializeCodeProject([
          { path: "components/foo.ts", content: "model-owned content", language: "ts" },
        ]),
        resolvedScaffold: null,
        selectedDossiers: [selected],
      });
      expect(JSON.parse(result.filesJson)).toEqual([
        { path: "components/Foo.ts", content, language: "ts" },
      ]);
    },
  );
});

describe("OMTAG 1·05 — scaffold-default blocking for app/page.tsx", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("flags missingEmittedEssentials when LLM skipped app/page.tsx on init", () => {
    const scaffold = makeScaffold();
    const generatedFiles = [
      {
        path: "app/layout.tsx",
        content:
          "export default function Layout({ children }: { children: React.ReactNode }) { return <html lang='sv'><body className='bg-stone-950'>{children}</body></html>; }",
        language: "tsx",
      },
    ];

    const result = prepareGeneratedProjectCandidate({
      chatId: "c1",
      contentForVersion: serializeCodeProject(generatedFiles),
      resolvedScaffold: scaffold,
      previousFiles: undefined,
    });

    expect(result.scaffoldDefaultsBlocked).toEqual([
      { path: "app/page.tsx", emittedByLlm: false },
    ]);
    expect(result.missingEmittedEssentials).toEqual(["app/page.tsx"]);

    // Final merged files should NOT contain a page.tsx (scaffold-default was blocked).
    const mergedFiles = JSON.parse(result.filesJson) as Array<{ path: string }>;
    const paths = new Set(mergedFiles.map((f) => f.path));
    expect(paths.has("app/page.tsx")).toBe(false);
    expect(paths.has("app/layout.tsx")).toBe(true);
    expect(paths.has("app/globals.css")).toBe(true);
    expect(paths.has("tailwind.config.ts")).toBe(true);
  });

  it("accepts LLM-emitted app/page.tsx and does not flag it as missing", () => {
    const scaffold = makeScaffold();
    const generatedFiles = [
      {
        path: "app/page.tsx",
        content: "export default function Page() { return <h1>Brand site for Pulseframe</h1>; }",
        language: "tsx",
      },
    ];

    const result = prepareGeneratedProjectCandidate({
      chatId: "c2",
      contentForVersion: serializeCodeProject(generatedFiles),
      resolvedScaffold: scaffold,
      previousFiles: undefined,
    });

    expect(result.scaffoldDefaultsBlocked).toEqual([
      { path: "app/page.tsx", emittedByLlm: true },
    ]);
    expect(result.missingEmittedEssentials).toEqual([]);

    const mergedFiles = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    const page = mergedFiles.find((f) => f.path === "app/page.tsx");
    expect(page).toBeDefined();
    expect(page!.content).toContain("Pulseframe");
    expect(page!.content).not.toContain("Scaffold default");
  });

  it("does not engage scaffold-default-block on follow-up merges", () => {
    // Follow-up path: previousFiles drives the merge base, scaffold isn't used.
    const scaffold = makeScaffold();
    const previousFiles = [
      {
        path: "app/page.tsx",
        content: "export default function Page() { return <h1>Prior version</h1>; }",
        language: "tsx",
      },
    ];
    const generatedFiles = [
      {
        path: "app/page.tsx",
        content: "export default function Page() { return <h1>New version</h1>; }",
        language: "tsx",
      },
    ];

    const result = prepareGeneratedProjectCandidate({
      chatId: "c3",
      contentForVersion: serializeCodeProject(generatedFiles),
      resolvedScaffold: scaffold,
      previousFiles,
    });

    expect(result.scaffoldDefaultsBlocked).toEqual([]);
    expect(result.missingEmittedEssentials).toEqual([]);

    const mergedFiles = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    const page = mergedFiles.find((f) => f.path === "app/page.tsx");
    expect(page).toBeDefined();
    expect(page!.content).toContain("New version");
  });

  it("keeps `app/layout.tsx` as a legitimate scaffold default (not blacklisted)", () => {
    // Layout is NOT in the blacklist — LLMs skip it often and the scaffold's
    // layout is usually the right choice. This test pins that decision so a
    // future expansion of LLM_ONLY_PATHS doesn't regress it silently.
    const scaffold = makeScaffold();
    const generatedFiles = [
      {
        path: "app/page.tsx",
        content: "export default function Page() { return <h1>Pulseframe</h1>; }",
        language: "tsx",
      },
    ];

    const result = mergeGeneratedProjectFiles({
      chatId: "c4",
      originalFilesJson: "[]",
      generatedFiles,
      resolvedScaffold: scaffold,
      previousFiles: undefined,
    });

    const mergedFiles = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    const layout = mergedFiles.find((f) => f.path === "app/layout.tsx");
    expect(layout).toBeDefined();
    expect(layout!.content).toContain("html");
  });
});

// Regression (2026-07-31): the blog scaffold ships `app/blog/**`, the Swedish
// route plan settles on `/blogg`, and the model emits `app/blogg/**`. Both used
// to land in the project, so the finished site had `/blog` and `/blog/[slug]`
// with no navigation pointing at them.
describe("locale-superseded scaffold routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeBlogScaffold(): ScaffoldManifest {
    const scaffold = makeScaffold();
    return {
      ...scaffold,
      files: [
        ...scaffold.files,
        { path: "app/blog/page.tsx", content: "export default function Blog() { return <div>Blog</div>; }" },
        {
          path: "app/blog/[slug]/page.tsx",
          content: "export default function Post() { return <article>Post</article>; }",
        },
      ],
    } as unknown as ScaffoldManifest;
  }

  it("drops the scaffold's /blog when the model emitted /blogg", () => {
    const result = mergeGeneratedProjectFiles({
      chatId: "c-locale-1",
      originalFilesJson: "[]",
      generatedFiles: [
        { path: "app/page.tsx", content: "export default function Page() { return <h1>Hem</h1>; }", language: "tsx" },
        { path: "app/blogg/page.tsx", content: "export default function Blogg() { return <h1>Blogg</h1>; }", language: "tsx" },
        {
          path: "app/blogg/[slug]/page.tsx",
          content: "export default function Inlagg() { return <article>Inlägg</article>; }",
          language: "tsx",
        },
      ],
      resolvedScaffold: makeBlogScaffold(),
      previousFiles: undefined,
    });

    const paths = new Set((JSON.parse(result.filesJson) as Array<{ path: string }>).map((f) => f.path));
    expect(paths.has("app/blogg/page.tsx")).toBe(true);
    expect(paths.has("app/blog/page.tsx")).toBe(false);
    expect(paths.has("app/blog/[slug]/page.tsx")).toBe(false);
  });

  // Rewritten for SM-048: this test used to pin that the scaffold's /blog
  // ALWAYS survived when the model emitted no locale alternate — the exact
  // behavior that shipped a six-page site for a one-page prompt (prod chat
  // 90624ed9). Without a route plan the plan filter is fail-open, so the
  // no-plan variant of the old expectation still holds; the plan-driven
  // drops are locked in the "SM-048 route-plan file filter" describe below.
  it("keeps the scaffold's /blog when there is no route plan (fail-open) and no Swedish alternate", () => {
    const result = mergeGeneratedProjectFiles({
      chatId: "c-locale-2",
      originalFilesJson: "[]",
      generatedFiles: [
        { path: "app/page.tsx", content: "export default function Page() { return <h1>Hem</h1>; }", language: "tsx" },
      ],
      resolvedScaffold: makeBlogScaffold(),
      previousFiles: undefined,
    });

    const paths = new Set((JSON.parse(result.filesJson) as Array<{ path: string }>).map((f) => f.path));
    expect(paths.has("app/blog/page.tsx")).toBe(true);
    expect(paths.has("app/blog/[slug]/page.tsx")).toBe(true);
  });

  // The mirror direction, exercised through the real merge rather than the
  // helper alone. While the merge asked for superseded routes with a hardcoded
  // `"sv"`, this case reported nothing and the orphaned `/kontakt` survived.
  it("drops a Swedish scaffold route when the model emitted the English one", () => {
    const scaffold = makeScaffold();
    const result = mergeGeneratedProjectFiles({
      chatId: "c-locale-3",
      originalFilesJson: "[]",
      generatedFiles: [
        { path: "app/page.tsx", content: "export default function Page() { return <h1>Home</h1>; }", language: "tsx" },
        {
          path: "app/contact/page.tsx",
          content: "export default function Contact() { return <h1>Contact</h1>; }",
          language: "tsx",
        },
      ],
      resolvedScaffold: {
        ...scaffold,
        files: [
          ...scaffold.files,
          {
            path: "app/kontakt/page.tsx",
            content: "export default function Kontakt() { return <h1>Kontakt</h1>; }",
          },
        ],
      } as unknown as ScaffoldManifest,
      previousFiles: undefined,
    });

    const paths = new Set((JSON.parse(result.filesJson) as Array<{ path: string }>).map((f) => f.path));
    expect(paths.has("app/contact/page.tsx")).toBe(true);
    expect(paths.has("app/kontakt/page.tsx")).toBe(false);
  });
});

/**
 * SM-048 — the route plan decides which of the scaffold's ROUTE files are
 * materialized on init. Prod evidence (chat 90624ed9): the prompt said the
 * site consists of a single page, the plan was ["/"], the model wrote 10
 * files — and the version still got 32, including app/blog/[slug]/page.tsx.
 * These tests pin the delivery semantics per contract category, the
 * all-or-nothing auth group, the fail-open rules, and that SHARED files
 * (layout, globals, components/**, app/api/**) are never dropped.
 */
describe("SM-048 route-plan file filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getDossierFileContent.mockImplementation(() => null);
  });

  const BLOG_SITE_HEADER = readFileSync(
    join(__dirname, "../scaffolds/blog/files/components/site-header.tsx"),
    "utf8",
  );

  function planOf(paths: string[]): RoutePlan {
    return {
      provenance: { primarySource: "prompt", sources: ["prompt"] },
      siteType: paths.length === 1 ? "one-page" : "brochure",
      reason: "test",
      routes: paths.map((path) => ({
        path,
        name: path === "/" ? "Hem" : path.slice(1),
        intent: "test",
        required: true,
      })),
    };
  }

  function page(path: string): { path: string; content: string } {
    return { path, content: `export default function P(){ return <div>${path}</div>; }` };
  }

  function blogRouteScaffold(): ScaffoldManifest {
    const base = makeScaffold();
    return {
      ...base,
      id: "blog",
      navSurface: "components/site-header.tsx",
      routeContract: {
        requiredRoutes: [
          {
            path: "/blog",
            name: "Blog",
            planIntent: "Keep an editorial route.",
            requiredOnlyForBuildIntents: ["website", "template"],
          },
        ],
        optionalRoutes: [],
        declaredRoutePaths: [],
        dynamicRoutePatterns: ["/blog/[slug]"],
      },
      files: [
        ...base.files,
        page("app/blog/page.tsx"),
        page("app/blog/[slug]/page.tsx"),
        { path: "components/site-header.tsx", content: BLOG_SITE_HEADER },
        { path: "components/blog-card.tsx", content: "export function BlogCard(){ return null; }" },
      ],
    } as unknown as ScaffoldManifest;
  }

  function ecommerceRouteScaffold(): ScaffoldManifest {
    const base = makeScaffold();
    return {
      ...base,
      id: "ecommerce",
      navSurface: "components/site-header.tsx",
      routeContract: {
        requiredRoutes: [
          { path: "/products", name: "Products", planIntent: "Catalog." },
        ],
        optionalRoutes: [],
        declaredRoutePaths: ["/cart", "/categories", "/om"],
        dynamicRoutePatterns: ["/category/[slug]", "/product/[id]"],
        deliveryGroups: [
          ["/products", "/product/[id]"],
          ["/categories", "/category/[slug]"],
        ],
      },
      files: [
        ...base.files,
        page("app/products/page.tsx"),
        page("app/categories/page.tsx"),
        page("app/om/page.tsx"),
        page("app/category/[slug]/page.tsx"),
        page("app/product/[id]/page.tsx"),
        { path: "app/api/health/route.ts", content: "export function GET(){ return new Response('ok'); }" },
        { path: "components/cart-drawer.tsx", content: "export function CartDrawer(){ return null; }" },
        { path: "components/site-header.tsx", content: "export function SiteHeader(){ return null; }" },
        { path: "components/site-footer.tsx", content: "export function SiteFooter(){ return null; }" },
      ],
    } as unknown as ScaffoldManifest;
  }

  function authRouteScaffold(): ScaffoldManifest {
    const base = makeScaffold();
    return {
      ...base,
      id: "auth-pages",
      routeContract: {
        requiredRoutes: [
          { path: "/login", name: "Login", planIntent: "Auth entry." },
        ],
        optionalRoutes: [
          { path: "/signup", name: "Signup", planIntent: "Registration." },
        ],
        declaredRoutePaths: ["/forgot-password"],
        dynamicRoutePatterns: [],
        deliveryGroups: [["/login", "/signup", "/forgot-password"]],
      },
      files: [
        ...base.files,
        page("app/login/page.tsx"),
        page("app/signup/page.tsx"),
        page("app/forgot-password/page.tsx"),
      ],
    } as unknown as ScaffoldManifest;
  }

  function mergedPaths(result: { filesJson: string }): Set<string> {
    return new Set(
      (JSON.parse(result.filesJson) as Array<{ path: string }>).map((f) => f.path),
    );
  }

  const HOME_ONLY_GENERATED = [
    {
      path: "app/page.tsx",
      content: "export default function Page() { return <h1>Hem</h1>; }",
      language: "tsx" as const,
    },
  ];

  it("plan ['/'] + blog: drops app/blog/page.tsx AND app/blog/[slug]/page.tsx, keeps layout/globals/components", () => {
    const result = mergeGeneratedProjectFiles({
      chatId: "c-sm048-blog-one-page",
      originalFilesJson: "[]",
      generatedFiles: HOME_ONLY_GENERATED,
      resolvedScaffold: blogRouteScaffold(),
      previousFiles: undefined,
      routePlan: planOf(["/"]),
    });

    const paths = mergedPaths(result);
    expect(paths.has("app/blog/page.tsx")).toBe(false);
    expect(paths.has("app/blog/[slug]/page.tsx")).toBe(false);
    // SHARED files are never dropped.
    expect(paths.has("app/layout.tsx")).toBe(true);
    expect(paths.has("app/globals.css")).toBe(true);
    expect(paths.has("components/site-header.tsx")).toBe(true);
    expect(paths.has("components/blog-card.tsx")).toBe(true);
    expect(paths.has("tailwind.config.ts")).toBe(true);

    // Observability: the drop is logged with its owning route + category.
    const logCalls = vi.mocked(devLogAppend).mock.calls;
    const filterLog = logCalls.find(
      ([, payload]) =>
        (payload as { type?: string }).type === "scaffold-route-plan-filtered",
    );
    expect(filterLog).toBeDefined();
    const payload = filterLog![1] as {
      plannedRoutes: string[];
      dropped: Array<{ path: string; routePath: string; category: string }>;
    };
    expect(payload.plannedRoutes).toEqual(["/"]);
    expect(payload.dropped).toEqual(
      expect.arrayContaining([
        { path: "app/blog/page.tsx", routePath: "/blog", category: "required" },
        {
          path: "app/blog/[slug]/page.tsx",
          routePath: "/blog/[slug]",
          category: "dynamic",
        },
      ]),
    );
  });

  it("plan ['/'] + blog: nav-sync removes the header's /blog link but keeps '/'", () => {
    const result = mergeGeneratedProjectFiles({
      chatId: "c-sm048-blog-nav",
      originalFilesJson: "[]",
      generatedFiles: HOME_ONLY_GENERATED,
      resolvedScaffold: blogRouteScaffold(),
      previousFiles: undefined,
      routePlan: planOf(["/"]),
    });

    const merged = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    const header = merged.find((f) => f.path === "components/site-header.tsx");
    expect(header).toBeDefined();
    expect(header!.content).not.toContain('href: "/blog"');
    expect(header!.content).toContain('href: "/"');
  });

  it("plan ['/', '/blog']: keeps both blog files and the header link", () => {
    const result = mergeGeneratedProjectFiles({
      chatId: "c-sm048-blog-planned",
      originalFilesJson: "[]",
      generatedFiles: HOME_ONLY_GENERATED,
      resolvedScaffold: blogRouteScaffold(),
      previousFiles: undefined,
      routePlan: planOf(["/", "/blog"]),
    });

    const paths = mergedPaths(result);
    expect(paths.has("app/blog/page.tsx")).toBe(true);
    expect(paths.has("app/blog/[slug]/page.tsx")).toBe(true);
    const merged = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    const header = merged.find((f) => f.path === "components/site-header.tsx");
    expect(header!.content).toContain('href: "/blog"');
  });

  it("plan ['/'] + ecommerce: drops /products, /categories, /om and both dynamic templates, keeps cart-drawer/header/footer/api", () => {
    const result = mergeGeneratedProjectFiles({
      chatId: "c-sm048-ecom-one-page",
      originalFilesJson: "[]",
      generatedFiles: HOME_ONLY_GENERATED,
      resolvedScaffold: ecommerceRouteScaffold(),
      previousFiles: undefined,
      routePlan: planOf(["/"]),
    });

    const paths = mergedPaths(result);
    expect(paths.has("app/products/page.tsx")).toBe(false);
    expect(paths.has("app/categories/page.tsx")).toBe(false);
    expect(paths.has("app/om/page.tsx")).toBe(false);
    expect(paths.has("app/category/[slug]/page.tsx")).toBe(false);
    expect(paths.has("app/product/[id]/page.tsx")).toBe(false);
    // SHARED files are never dropped — components/**, app/api/**, layout, globals.
    expect(paths.has("components/cart-drawer.tsx")).toBe(true);
    expect(paths.has("components/site-header.tsx")).toBe(true);
    expect(paths.has("components/site-footer.tsx")).toBe(true);
    expect(paths.has("app/api/health/route.ts")).toBe(true);
    expect(paths.has("app/layout.tsx")).toBe(true);
    expect(paths.has("app/globals.css")).toBe(true);
  });

  it("delivery group: a planned /products carries /product/[id] but not the /categories group", () => {
    const result = mergeGeneratedProjectFiles({
      chatId: "c-sm048-ecom-group",
      originalFilesJson: "[]",
      generatedFiles: HOME_ONLY_GENERATED,
      resolvedScaffold: ecommerceRouteScaffold(),
      previousFiles: undefined,
      routePlan: planOf(["/", "/products"]),
    });

    const paths = mergedPaths(result);
    expect(paths.has("app/products/page.tsx")).toBe(true);
    expect(paths.has("app/product/[id]/page.tsx")).toBe(true);
    expect(paths.has("app/categories/page.tsx")).toBe(false);
    expect(paths.has("app/category/[slug]/page.tsx")).toBe(false);
    expect(paths.has("app/om/page.tsx")).toBe(false);
  });

  it("auth group is all-or-nothing: one planned auth route delivers all three pages", () => {
    const result = mergeGeneratedProjectFiles({
      chatId: "c-sm048-auth-planned",
      originalFilesJson: "[]",
      generatedFiles: HOME_ONLY_GENERATED,
      resolvedScaffold: authRouteScaffold(),
      previousFiles: undefined,
      routePlan: planOf(["/", "/login"]),
    });

    const paths = mergedPaths(result);
    expect(paths.has("app/login/page.tsx")).toBe(true);
    expect(paths.has("app/signup/page.tsx")).toBe(true);
    expect(paths.has("app/forgot-password/page.tsx")).toBe(true);
  });

  it("auth group is all-or-nothing: no planned auth route drops all three pages", () => {
    const result = mergeGeneratedProjectFiles({
      chatId: "c-sm048-auth-dropped",
      originalFilesJson: "[]",
      generatedFiles: HOME_ONLY_GENERATED,
      resolvedScaffold: authRouteScaffold(),
      previousFiles: undefined,
      routePlan: planOf(["/"]),
    });

    const paths = mergedPaths(result);
    expect(paths.has("app/login/page.tsx")).toBe(false);
    expect(paths.has("app/signup/page.tsx")).toBe(false);
    expect(paths.has("app/forgot-password/page.tsx")).toBe(false);
    expect(paths.has("app/layout.tsx")).toBe(true);
  });

  it("fail-open: a scaffold without a routeContract keeps every file even under a one-page plan", () => {
    const scaffold = blogRouteScaffold();
    delete (scaffold as { routeContract?: unknown }).routeContract;
    const result = mergeGeneratedProjectFiles({
      chatId: "c-sm048-fail-open",
      originalFilesJson: "[]",
      generatedFiles: HOME_ONLY_GENERATED,
      resolvedScaffold: scaffold,
      previousFiles: undefined,
      routePlan: planOf(["/"]),
    });

    const paths = mergedPaths(result);
    expect(paths.has("app/blog/page.tsx")).toBe(true);
    expect(paths.has("app/blog/[slug]/page.tsx")).toBe(true);
  });

  it("composes with the locale-superseded filter: /blogg plan + emitted /blogg drops the scaffold /blog subtree", () => {
    const result = mergeGeneratedProjectFiles({
      chatId: "c-sm048-locale-compose",
      originalFilesJson: "[]",
      generatedFiles: [
        ...HOME_ONLY_GENERATED,
        { path: "app/blogg/page.tsx", content: "export default function Blogg(){ return <h1>Blogg</h1>; }", language: "tsx" },
        { path: "app/blogg/[slug]/page.tsx", content: "export default function Inlagg(){ return <article>Inlägg</article>; }", language: "tsx" },
      ],
      resolvedScaffold: blogRouteScaffold(),
      previousFiles: undefined,
      routePlan: planOf(["/", "/blogg"]),
    });

    const paths = mergedPaths(result);
    expect(paths.has("app/blogg/page.tsx")).toBe(true);
    expect(paths.has("app/blogg/[slug]/page.tsx")).toBe(true);
    expect(paths.has("app/blog/page.tsx")).toBe(false);
    expect(paths.has("app/blog/[slug]/page.tsx")).toBe(false);
  });
});

describe("explicit dossier removal", () => {
  beforeEach(() => {
    checkCrossFileImports.mockClear();
  });

  it("deletes file-evidenced dossier files while keeping unrelated files", () => {
    const stripe = makeDossier("stripe-checkout", "payments", [
      "components/checkout-button.tsx",
      "components/api/checkout-session/route.ts",
      "components/integration-config-notice.tsx",
    ]);
    const previousFiles = [
      {
        path: "app/page.tsx",
        content: "export default function Page(){ return <main />; }",
        language: "tsx",
      },
      {
        path: "components/checkout-button.tsx",
        content: "export function CheckoutButton(){ return null; }",
        language: "tsx",
      },
      {
        path: "app/api/checkout-session/route.ts",
        content: "export async function POST(){ return new Response(); }",
        language: "ts",
      },
      {
        path: "components/integration-config-notice.tsx",
        content: "export function IntegrationConfigNotice(){ return null; }",
        language: "tsx",
      },
    ];

    const result = prepareGeneratedProjectCandidate({
      chatId: "remove-stripe",
      contentForVersion: serializeCodeProject([previousFiles[0]]),
      resolvedScaffold: null,
      previousFiles,
      selectedDossiers: [],
      removedDossiers: [stripe],
    });
    const paths = (JSON.parse(result.filesJson) as Array<{ path: string }>).map(
      (file) => file.path,
    );

    expect(paths).toEqual(["app/page.tsx"]);
  });

  it("runs cross-file repair again after removal and surfaces its degradation", () => {
    const stripe = makeDossier("stripe-checkout", "payments", [
      "components/checkout-button.tsx",
    ]);
    const page = {
      path: "app/page.tsx",
      content:
        'import { CheckoutButton } from "@/components/checkout-button"; export default function Page(){ return <CheckoutButton />; }',
      language: "tsx",
    };
    const checkout = {
      path: "components/checkout-button.tsx",
      content: "export function CheckoutButton(){ return null; }",
      language: "tsx",
    };
    const stub = {
      path: "components/checkout-button.tsx",
      content: "export function CheckoutButton(){ return null; }",
      language: "tsx",
    };
    const fix = {
      sourceFile: "app/page.tsx",
      missingImport: "@/components/checkout-button",
      stubFile: "components/checkout-button.tsx",
    };
    checkCrossFileImports
      .mockImplementationOnce((files: unknown) => ({ files, fixes: [] }))
      .mockImplementationOnce((files: unknown) => ({
        files: [...(files as typeof page[]), stub],
        fixes: [fix],
      }));

    const result = mergeGeneratedProjectFiles({
      chatId: "remove-stripe-import",
      originalFilesJson: JSON.stringify([page]),
      generatedFiles: [page],
      resolvedScaffold: null,
      previousFiles: [page, checkout],
      selectedDossiers: [],
      removedDossiers: [stripe],
    });

    expect(checkCrossFileImports).toHaveBeenCalledTimes(2);
    expect(result.crossFileStubs).toContainEqual(fix);
    expect(
      (JSON.parse(result.filesJson) as Array<{ path: string }>).map(
        (file) => file.path,
      ),
    ).toContain("components/checkout-button.tsx");
  });

  it("preserves a shared path still owned by an active dossier", () => {
    const removed = makeDossier("stripe-checkout", "payments", [
      "components/checkout-button.tsx",
      "components/integration-config-notice.tsx",
    ]);
    const active = makeDossier("resend-contact-form", "contact-form", [
      "components/integration-config-notice.tsx",
    ]);
    const previousFiles = [
      {
        path: "components/checkout-button.tsx",
        content: "export function CheckoutButton(){ return null; }",
        language: "tsx",
      },
      {
        path: "components/integration-config-notice.tsx",
        content: "export function IntegrationConfigNotice(){ return null; }",
        language: "tsx",
      },
    ];

    const result = mergeGeneratedProjectFiles({
      chatId: "remove-shared",
      originalFilesJson: "[]",
      generatedFiles: [],
      resolvedScaffold: null,
      previousFiles,
      selectedDossiers: [active],
      removedDossiers: [removed],
    });
    const paths = (JSON.parse(result.filesJson) as Array<{ path: string }>).map(
      (file) => file.path,
    );

    expect(paths).toEqual(["components/integration-config-notice.tsx"]);
  });

  it("fails closed when the real post-removal checker rewrites restored verbatim bytes", async () => {
    const actual = await vi.importActual<
      typeof import("@/lib/gen/autofix/rules/cross-file-import-checker")
    >("@/lib/gen/autofix/rules/cross-file-import-checker");
    const canonical = [
      'import { Panel } from "@/components/panel";',
      "export function Owner() { return <Panel />; }",
    ].join("\n");
    const active = {
      id: "active-verbatim",
      class: "soft",
      capability: "active-verbatim",
      codeFidelity: "verbatim",
      files: [
        {
          path: "components/owner.tsx",
          role: "client",
          injectionMode: "verbatim",
        },
      ],
    } as unknown as DossierEntry;
    const removed = makeDossier("removed-unrelated", "removed-unrelated", [
      "components/unrelated.tsx",
    ]);
    const previousFiles = [
      {
        path: "components/owner.tsx",
        content: "export function Owner() { return null; }",
        language: "tsx",
      },
      {
        path: "components/panel-component.tsx",
        content: "export function Panel() { return <section />; }",
        language: "tsx",
      },
      {
        path: "components/unrelated.tsx",
        content: "export function Unrelated() { return null; }",
        language: "tsx",
      },
    ];
    getDossierFileContent.mockImplementation((_klass, id, relPath) =>
      id === "active-verbatim" && relPath === "components/owner.tsx" ? canonical : null,
    );
    checkCrossFileImports
      .mockImplementationOnce((files: unknown) => ({ files, fixes: [] }))
      .mockImplementationOnce((files: unknown) =>
        actual.checkCrossFileImports(
          files as Parameters<typeof actual.checkCrossFileImports>[0],
        ),
      );

    try {
      expect(() =>
        mergeGeneratedProjectFiles({
          chatId: "post-removal-verbatim-rewrite",
          originalFilesJson: JSON.stringify(previousFiles),
          generatedFiles: previousFiles,
          resolvedScaffold: null,
          previousFiles,
          selectedDossiers: [active],
          removedDossiers: [removed],
        }),
      ).toThrow("post-removal-verbatim-mutation");
    } finally {
      getDossierFileContent.mockReset();
      getDossierFileContent.mockReturnValue(null);
    }
  });
});

/**
 * SCAFFOLD_PROTECTED_PATHS — counterpart to LLM_ONLY_PATHS.
 *
 * Locks the canonical scaffold version of pure-utility files (no brand/copy
 * content) so an LLM emission of the same path is dropped before merge. The
 * flagship case is `app/api/placeholder/route.ts`: the scaffold ships a
 * correct SVG generator, but LLMs frequently regenerate the file with JSX
 * syntax (`<svg style="...">` inside a `.ts` file), producing
 * `Expected ">" but found "style"` syntax errors that block tier-2 readiness.
 *
 * In the 2026-04-27 baseline-after-revert eval this single path explained
 * 6 of 13 failing prompts. Keeping the scaffold version is the deterministic
 * fix.
 */
describe("SCAFFOLD_PROTECTED_PATHS — scaffold-default lock for utility files", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const SCAFFOLD_PLACEHOLDER_CONTENT =
    'import { NextRequest } from "next/server";\nexport async function GET(_req: NextRequest) {\n  return new Response("<svg/>", { headers: { "Content-Type": "image/svg+xml" } });\n}\n';

  // Faux LLM emission with JSX inside a .ts file — what we observed
  // breaking the eval for 6 prompts on 2026-04-27.
  const BROKEN_LLM_PLACEHOLDER_CONTENT =
    'import { NextRequest } from "next/server";\n\nexport async function GET(req: NextRequest) {\n  return (\n    <svg style="background:black">\n      <rect />\n    </svg>\n  );\n}\n';

  function makeScaffoldWithPlaceholderRoute(): ScaffoldManifest {
    const base = makeScaffold();
    return {
      ...base,
      files: [
        ...base.files,
        {
          path: "app/api/placeholder/route.ts",
          content: SCAFFOLD_PLACEHOLDER_CONTENT,
        },
      ],
    } as ScaffoldManifest;
  }

  it("drops LLM emission of scaffold-protected path on init merge so scaffold default persists", () => {
    const scaffold = makeScaffoldWithPlaceholderRoute();
    const generatedFiles = [
      {
        path: "app/page.tsx",
        content: "export default function Page() { return <h1>Brand</h1>; }",
        language: "tsx",
      },
      {
        path: "app/api/placeholder/route.ts",
        content: BROKEN_LLM_PLACEHOLDER_CONTENT,
        language: "tsx",
      },
    ];

    const result = mergeGeneratedProjectFiles({
      chatId: "c-protected-1",
      originalFilesJson: "[]",
      generatedFiles,
      resolvedScaffold: scaffold,
      previousFiles: undefined,
    });

    const mergedFiles = JSON.parse(result.filesJson) as Array<{
      path: string;
      content: string;
    }>;
    const placeholder = mergedFiles.find(
      (f) => f.path === "app/api/placeholder/route.ts",
    );
    expect(placeholder).toBeDefined();
    expect(placeholder!.content).toBe(SCAFFOLD_PLACEHOLDER_CONTENT);
    expect(placeholder!.content).not.toContain('style="background:black"');
  });

  it("drops LLM emission of scaffold-protected path on follow-up merge so previous version persists", () => {
    const scaffold = makeScaffoldWithPlaceholderRoute();
    const previousFiles = [
      {
        path: "app/page.tsx",
        content: "export default function Page() { return <h1>Prior</h1>; }",
        language: "tsx",
      },
      {
        path: "app/api/placeholder/route.ts",
        content: SCAFFOLD_PLACEHOLDER_CONTENT,
        language: "tsx",
      },
    ];
    const generatedFiles = [
      {
        path: "app/page.tsx",
        content: "export default function Page() { return <h1>New</h1>; }",
        language: "tsx",
      },
      {
        path: "app/api/placeholder/route.ts",
        content: BROKEN_LLM_PLACEHOLDER_CONTENT,
        language: "tsx",
      },
    ];

    const result = mergeGeneratedProjectFiles({
      chatId: "c-protected-2",
      originalFilesJson: JSON.stringify(previousFiles),
      generatedFiles,
      resolvedScaffold: scaffold,
      previousFiles,
    });

    const mergedFiles = JSON.parse(result.filesJson) as Array<{
      path: string;
      content: string;
    }>;
    const placeholder = mergedFiles.find(
      (f) => f.path === "app/api/placeholder/route.ts",
    );
    expect(placeholder).toBeDefined();
    expect(placeholder!.content).toBe(SCAFFOLD_PLACEHOLDER_CONTENT);
    const page = mergedFiles.find((f) => f.path === "app/page.tsx");
    expect(page!.content).toContain("New");
  });

  it("drops scaffold-protected paths from the no-scaffold/no-merge fallback branch", () => {
    // Edge case: when there is no scaffold, no follow-up base, and no
    // cross-file/type-only fixes, mergeGeneratedProjectFiles falls through
    // to a branch that reads `originalFilesJson` directly. Before fix:
    // SCAFFOLD_PROTECTED_PATHS filter was only applied to `generatedFiles`,
    // so a protected path embedded in `originalFilesJson` would slip past.
    const originalFiles = [
      {
        path: "app/page.tsx",
        content: "export default function Page() { return <h1>x</h1>; }",
        language: "tsx",
      },
      {
        path: "app/api/placeholder/route.ts",
        content: BROKEN_LLM_PLACEHOLDER_CONTENT,
        language: "tsx",
      },
    ];

    const result = mergeGeneratedProjectFiles({
      chatId: "c-protected-fallback",
      originalFilesJson: JSON.stringify(originalFiles),
      generatedFiles: [],
      resolvedScaffold: null,
      previousFiles: undefined,
    });

    const mergedFiles = JSON.parse(result.filesJson) as Array<{ path: string }>;
    const placeholder = mergedFiles.find(
      (f) => f.path === "app/api/placeholder/route.ts",
    );
    expect(placeholder).toBeUndefined();
    expect(mergedFiles.find((f) => f.path === "app/page.tsx")).toBeDefined();
  });

  it("does not affect non-protected paths", () => {
    const scaffold = makeScaffoldWithPlaceholderRoute();
    const generatedFiles = [
      {
        path: "app/page.tsx",
        content: "export default function Page() { return <h1>Brand</h1>; }",
        language: "tsx",
      },
      {
        path: "app/layout.tsx",
        content:
          "export default function Layout({ children }: { children: React.ReactNode }) { return <html lang='sv'><body className='bg-stone-950'>{children}</body></html>; }",
        language: "tsx",
      },
    ];

    const result = mergeGeneratedProjectFiles({
      chatId: "c-protected-3",
      originalFilesJson: "[]",
      generatedFiles,
      resolvedScaffold: scaffold,
      previousFiles: undefined,
    });

    const mergedFiles = JSON.parse(result.filesJson) as Array<{
      path: string;
      content: string;
    }>;
    const layout = mergedFiles.find((f) => f.path === "app/layout.tsx");
    expect(layout!.content).toContain("bg-stone-950");
  });
});

describe("no-scaffold fallback dossier path persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getDossierFileContent.mockReturnValue(null);
  });

  function selectedPathDossier(mode: "rewritable" | "verbatim"): DossierEntry {
    return {
      id: `fallback-${mode}`,
      class: "soft",
      capability: `fallback-${mode}`,
      codeFidelity: mode,
      files: [
        {
          path: "components/Foo.ts",
          role: "shared",
          injectionMode: mode,
        },
      ],
    } as unknown as DossierEntry;
  }

  it.each(["rewritable", "verbatim"] as const)(
    "persists a canonicalized %s dossier path when content is unchanged",
    (mode) => {
      const content = mode === "rewritable" ? "LLM-owned content" : "canonical bytes";
      getDossierFileContent.mockReturnValue(
        mode === "rewritable" ? "canonical seed" : content,
      );
      const originalFiles = [
        { path: "components/foo.ts", content, language: "ts" as const },
      ];

      const result = mergeGeneratedProjectFiles({
        chatId: `c-fallback-${mode}`,
        originalFilesJson: JSON.stringify(originalFiles),
        generatedFiles: [],
        resolvedScaffold: null,
        previousFiles: undefined,
        selectedDossiers: [selectedPathDossier(mode)],
      });

      expect(JSON.parse(result.filesJson)).toEqual([
        { path: "components/Foo.ts", content, language: "ts" },
      ]);
    },
  );

  it("returns the original serialized fallback unchanged when policy makes no change", () => {
    const originalFilesJson = '[ { "path": "app/page.tsx", "content": "ok", "language": "tsx" } ]';
    const result = mergeGeneratedProjectFiles({
      chatId: "c-fallback-no-change",
      originalFilesJson,
      generatedFiles: [],
      resolvedScaffold: null,
      previousFiles: undefined,
      selectedDossiers: [],
    });
    expect(result.filesJson).toBe(originalFilesJson);
  });

  it("persists import rewrites that follow a canonicalized dossier path", () => {
    getDossierFileContent.mockReturnValue("canonical seed");
    const originalFiles = [
      {
        path: "components/DB-config-notice.tsx",
        content: "LLM-owned notice",
        language: "tsx" as const,
      },
      {
        path: "app/page.tsx",
        content:
          'import { Notice } from "@/components/DB-config-notice";\nexport default Notice;',
        language: "tsx" as const,
      },
    ];
    const dossier = {
      ...selectedPathDossier("rewritable"),
      files: [
        {
          path: "components/db-config-notice.tsx",
          role: "client",
          injectionMode: "rewritable",
        },
      ],
    } as DossierEntry;
    const result = mergeGeneratedProjectFiles({
      chatId: "c-fallback-import-rename",
      originalFilesJson: JSON.stringify(originalFiles),
      generatedFiles: [],
      resolvedScaffold: null,
      previousFiles: undefined,
      selectedDossiers: [dossier],
    });
    const files = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    expect(files.find((file) => file.path === "components/db-config-notice.tsx")).toBeDefined();
    expect(files.find((file) => file.path === "app/page.tsx")?.content).toContain(
      'from "@/components/db-config-notice"',
    );
  });

  it("canonicalizes dossier paths before the cross-file checker can create a case-alias stub", () => {
    getDossierFileContent.mockReturnValue("canonical seed");
    const dossier = {
      ...selectedPathDossier("rewritable"),
      files: [
        {
          path: "components/db-config-notice.tsx",
          role: "client",
          injectionMode: "rewritable",
        },
      ],
    } as DossierEntry;
    const result = mergeGeneratedProjectFiles({
      chatId: "c-precheck-import-rename",
      originalFilesJson: "[]",
      generatedFiles: [
        {
          path: "components/DB-config-notice.tsx",
          content: "export const Notice = () => null;",
          language: "tsx",
        },
        {
          path: "app/page.tsx",
          content:
            'import { Notice } from "@/components/db-config-notice";\nexport default Notice;',
          language: "tsx",
        },
      ],
      resolvedScaffold: null,
      previousFiles: undefined,
      selectedDossiers: [dossier],
    });
    const files = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    expect(result.crossFileStubs).toEqual([]);
    expect(
      files.filter((file) => file.path.toLowerCase() === "components/db-config-notice.tsx"),
    ).toHaveLength(1);
    expect(files.find((file) => file.path === "components/db-config-notice.tsx")).toBeDefined();
  });
});

const DASHBOARD_SIDEBAR = readFileSync(
  join(__dirname, "../scaffolds/dashboard/files/components/dashboard-sidebar.tsx"),
  "utf8",
);

function offertlyftetPlan(): RoutePlan {
  return {
    provenance: { primarySource: "prompt", sources: ["prompt", "scaffold"] },
    siteType: "app-shell",
    reason: "test",
    routes: [
      { path: "/", name: "Hem", intent: "Landing", required: true },
      { path: "/logga-in", name: "Logga in", intent: "Auth", required: true },
      { path: "/dashboard", name: "Översikt", intent: "App home", required: true },
    ],
  };
}

function dashboardScaffold(): ScaffoldManifest {
  return {
    id: "dashboard",
    label: "Dashboard",
    description: "test",
    version: "1.0.0",
    siteKind: "app",
    features: [],
    promptHints: [],
    navSurface: "components/dashboard-sidebar.tsx",
    files: [
      {
        path: "app/page.tsx",
        content: "export default function Page() { return <div>Home</div>; }",
      },
      {
        path: "app/layout.tsx",
        content:
          "export default function Layout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }",
      },
      {
        path: "components/dashboard-sidebar.tsx",
        content: DASHBOARD_SIDEBAR,
      },
    ],
  } as unknown as ScaffoldManifest;
}

describe("dashboard navItems sync from route plan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getDossierFileContent.mockImplementation(() => null);
  });

  it("rewrites scaffold sidebar on init to the planned routes", () => {
    const result = mergeGeneratedProjectFiles({
      chatId: "c-nav-init",
      originalFilesJson: "[]",
      generatedFiles: [
        {
          path: "app/page.tsx",
          content: "export default function Page() { return <h1>Offertlyftet</h1>; }",
          language: "tsx",
        },
      ],
      resolvedScaffold: dashboardScaffold(),
      previousFiles: undefined,
      routePlan: offertlyftetPlan(),
    });

    const merged = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    const sidebar = merged.find((f) => f.path === "components/dashboard-sidebar.tsx");
    expect(sidebar).toBeDefined();
    const hrefs = [...sidebar!.content.matchAll(/href:\s*["'](\/[^"']*)["']/g)].map((m) => m[1]);
    expect(hrefs).toEqual(["/", "/logga-in", "/dashboard"]);
    expect(sidebar!.content).not.toContain("/users");
  });

  it("does not rewrite a follow-up sidebar (freeze)", () => {
    const previousSidebar = DASHBOARD_SIDEBAR.replace(
      `{ label: "Användare", href: "/users", icon: Users },`,
      "",
    );
    const result = mergeGeneratedProjectFiles({
      chatId: "c-nav-follow-up",
      originalFilesJson: "[]",
      generatedFiles: [
        {
          path: "app/page.tsx",
          content: "export default function Page() { return <h1>Tweak</h1>; }",
          language: "tsx",
        },
      ],
      resolvedScaffold: dashboardScaffold(),
      previousFiles: [
        {
          path: "app/page.tsx",
          content: "export default function Page() { return <h1>Prior</h1>; }",
          language: "tsx",
        },
        {
          path: "components/dashboard-sidebar.tsx",
          content: previousSidebar,
          language: "tsx",
        },
      ],
      routePlan: offertlyftetPlan(),
    });

    const merged = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    const sidebar = merged.find((f) => f.path === "components/dashboard-sidebar.tsx");
    expect(sidebar!.content).toBe(previousSidebar);
    expect(sidebar!.content).not.toContain("/logga-in");
  });

  it("keeps a verbatim-restored sidebar byte-identical when nav-sync is active", () => {
    const canonical = [
      `"use client";`,
      `import { LayoutDashboard } from "lucide-react";`,
      ``,
      `const navItems = [`,
      `  { label: "Hem", href: "/", icon: LayoutDashboard },`,
      `];`,
      ``,
      `export function DashboardSidebar() {`,
      `  return <aside data-canonical="verbatim-nav">Hem</aside>;`,
      `}`,
    ].join("\n");
    getDossierFileContent.mockImplementation((_klass, _id, relPath) =>
      relPath === "components/dashboard-sidebar.tsx" ? canonical : null,
    );

    const result = mergeGeneratedProjectFiles({
      chatId: "c-nav-verbatim",
      originalFilesJson: "[]",
      generatedFiles: [
        {
          path: "app/page.tsx",
          content: "export default function Page() { return <h1>Offertlyftet</h1>; }",
          language: "tsx",
        },
      ],
      resolvedScaffold: dashboardScaffold(),
      previousFiles: undefined,
      routePlan: offertlyftetPlan(),
      selectedDossiers: [
        {
          id: "nav-verbatim-test",
          class: "soft",
          capability: "navigation",
          codeFidelity: "verbatim",
          files: [
            {
              path: "components/dashboard-sidebar.tsx",
              role: "client",
              injectionMode: "verbatim",
            },
          ],
        } as unknown as DossierEntry,
      ],
    });

    const merged = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    const sidebar = merged.find((f) => f.path === "components/dashboard-sidebar.tsx");
    expect(sidebar?.content).toBe(canonical);
  });
});
