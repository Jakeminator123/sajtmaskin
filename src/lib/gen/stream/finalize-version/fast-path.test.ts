import { beforeEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import { renderSiteEffectsModule, SITE_EFFECTS_PATH } from "@/lib/alina-library/sketch/markers";
import { COMPILE_SKETCH } from "@/lib/alina-library/sketch/test-helpers";
import { parseCodeProject, serializeCodeProject, type CodeFile } from "@/lib/gen/parser";
import type { ScaffoldManifest } from "@/lib/gen/scaffolds";
import { getDossierById, getDossierFileContent } from "@/lib/gen/dossiers/registry";
import type { DossierEntry } from "@/lib/gen/dossiers/types";
import { deriveBuildSpec } from "@/lib/gen/build-spec";
import { collectJsxImageSources } from "@/lib/utils/image-jsx-sources";
import { buildUnsplashUrl } from "@/lib/gen/post-process/unsplash-stock-photos";
import { getBaselinePackagePins } from "@/lib/gen/export/project-scaffold";
import { runFinalizeFastPath } from "./fast-path";
import { resolveFinalizePathPolicy } from "./policy";
import { serializeProjectCandidateForVerifier } from "../finalize-merge";
import * as projectSanity from "@/lib/gen/validation/project-sanity";
import * as finalizePreflight from "../finalize-preflight";
import * as imagePhase from "./image-phase";
import * as preflightPhase from "./preflight-phase";

const runVerifierPass = vi.hoisted(() => vi.fn());
const runLlmRepairGate = vi.hoisted(() => vi.fn());
const importedRepo = vi.hoisted(() => vi.fn());
const knownImageReplacements = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/client", () => ({ db: {}, dbConfigured: false }));
vi.mock("@/lib/db/chat-repository-pg", () => ({
  chatHasImportedRepoVersion: importedRepo,
  getKnownBrokenImageReplacements: knownImageReplacements,
  getChatOrchestrationSnapshot: vi.fn(async () => null),
  getChat: vi.fn(async () => null),
  getVersionById: vi.fn(async () => null),
}));
vi.mock("@/lib/gen/verify/verifier-pass", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/gen/verify/verifier-pass")>(),
  runVerifierPass,
  isVerifierPassEnabled: () => true,
}));
vi.mock("@/lib/gen/autofix/llm-repair-gate", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/gen/autofix/llm-repair-gate")>(),
  runLlmRepairGate,
}));
vi.mock("@/lib/gen/autofix/llm-fixer", () => ({
  runLlmFixer: vi.fn(() => { throw new Error("Unexpected live fixer in offline test"); }),
}));
vi.mock("@/lib/gen/autofix/validate-and-fix", () => ({
  validateAndFix: vi.fn(async (content: string) => ({
    content, status: "passed", fixerUsed: false, llmFixCount: 0,
    errorsBefore: 0, errorsAfter: 0, tsc: null,
  })),
}));
vi.mock("@/lib/gen/retry/validate-syntax", () => ({
  validateGeneratedCode: vi.fn(async () => ({ valid: true, errors: [] })),
}));
vi.mock("@/lib/config", async (importOriginal) => {
  const config = await importOriginal<typeof import("@/lib/config")>();
  return {
    ...config,
    FEATURES: { ...config.FEATURES, useUnsplash: true },
    SECRETS: { ...config.SECRETS, unsplashAccessKey: "offline-fixture" },
  };
});
vi.mock("@/lib/gen/preview/build-preview-document", () => ({
  buildPreviewHtml: vi.fn(async () => "<html><body>Offline preview</body></html>"),
}));
vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn() }));
vi.mock("@/lib/logging/error-log-rag", () => ({ appendErrorLogEvent: vi.fn() }));

const file = (path: string, content: string, language = "tsx"): CodeFile => ({ path, content, language });
/** How a model is shown a binary file (`nonTextFileView`). */
const BINARY_LINE = "[binary file ";
const page = file("app/page.tsx", `import { getTitle } from "@/lib/base";
export default function Page(){ return <main><section><h1>{getTitle()}</h1><p>A complete, original candidate with useful explanatory content and a visible call to action for visitors.</p><a href="/contact">Contact our team for a conversation</a></section></main>; }`);
const layout = file("app/layout.tsx", `export const metadata = { title: "Candidate fixture", description: "Offline candidate integration fixture" };
export default function Layout({ children }: { children: React.ReactNode }){ return <html lang="sv"><body>{children}</body></html>; }`);
const base = file("lib/base.ts", 'export function getTitle(){ return "A complete candidate"; }', "ts");
const globals = file("app/globals.css", "@import 'tailwindcss';", "css");
const pkg = file("package.json", JSON.stringify({
  name: "candidate", dependencies: { next: "14.2.0", react: "18.3.1", "react-dom": "18.3.1", sonner: "^2.0.0" },
  scripts: { dev: "next dev", build: "next build" },
}), "json");
const env = file(".env.production", "PRIVATE_TOKEN=fixture-private-token\nPUBLIC_URL=https://fixture-private-url.invalid", "env");

function scaffold(): ScaffoldManifest {
  return {
    id: "candidate-fixture", label: "Candidate", description: "Offline", version: "1",
    siteKind: "landing-page", features: [], promptHints: [],
    files: [layout, globals, base, file("app/page.tsx", "export default function Page(){ return <h1>Unclaimed scaffold brand</h1>; }")],
  } as unknown as ScaffoldManifest;
}

function params(mode: "init" | "followup" | "imported") {
  return {
    chatId: `candidate-${mode}`, model: "offline", resolvedTier: "max" as const,
    resolvedScaffold: mode === "init" ? scaffold() : null,
    previousFiles: mode === "init" ? undefined : [page, layout, globals, base, pkg, env],
    previousSelectedDossierEnvKeys: [],
    contentForVersion: serializeCodeProject([page]),
    finalizePath: { runDeepPath: true, reason: "default" } as const,
    repairPassIndex: 0, alreadyMechanicallyFixed: true,
    willRunQualityGate: false, qualityGateChecksIncludesTypecheck: false,
    repairScopeId: `candidate-${mode}`,
  };
}

beforeEach(() => {
  runVerifierPass.mockReset().mockResolvedValue({ blocking: [], quality: [], llmAvailability: "completed" });
  runLlmRepairGate.mockReset().mockImplementation(() => { throw new Error("Unexpected repair in offline fixture"); });
  importedRepo.mockReset().mockResolvedValue(false);
  knownImageReplacements.mockReset().mockResolvedValue({});
});

const motionPage = file("app/page.tsx", [
  '"use client";',
  'import { motion } from "framer-motion";',
  page.content.replace("<main>", '<motion.main initial={{ opacity: 0 }} animate={{ opacity: 1 }}>').replace("</main>", "</motion.main>"),
].join("\n"));
const packageManifest = (outcome: Awaited<ReturnType<typeof runFinalizeFastPath>>) => {
  const files = JSON.parse(outcome.filesJson) as CodeFile[];
  const manifest = files.find((item) => item.path === "package.json")!;
  return {
    files, manifest,
    parsed: JSON.parse(manifest.content) as { dependencies: Record<string, string>; devDependencies: Record<string, string> },
  };
};

describe("package declarations in ordinary F2 finalization", () => {
  it("uses the dependency resolver for a selected dossier in a new project with no manifest", async () => {
    const dossier = getDossierById("cmdk-command-palette")!;
    const path = "components/command-palette.tsx";
    const commandPalette = file(path, getDossierFileContent(dossier.class, dossier.id, path)!);
    const result = await runFinalizeFastPath({
      ...params("init"),
      selectedDossiers: [dossier],
      contentForVersion: serializeCodeProject([page, commandPalette]),
    });
    const candidate = packageManifest(result);
    expect(candidate.files.find((item) => item.path === path)?.content).toContain('from "cmdk"');
    // cmdk is a baseline package: its exact pin wins over the allowlist range.
    expect(candidate.parsed.dependencies.cmdk).toBe(getBaselinePackagePins().cmdk);
  });

  it.each([
    { label: "no manifest", manifest: null, explicit: false },
    { label: "invalid JSON", manifest: "{", explicit: false },
    {
      label: "explicit runtime and dev declarations",
      explicit: true,
      manifest: JSON.stringify({
        dependencies: { "matter-js": "0.20.0" },
        devDependencies: { "@types/matter-js": "~0.20.1" },
      }),
    },
  ])("assembles selected dossier dependencies with $label", async ({ manifest, explicit }) => {
    const matter = getDossierById("matter-physics-2d")!;
    const rapier = getDossierById("three-fiber-physics")!;
    const matterFiles = (matter.files ?? []).map(({ path }) =>
      file(path, getDossierFileContent(matter.class, matter.id, path)!, path.endsWith(".ts") ? "ts" : "tsx"),
    );
    const matterPage = file(page.path, `import { PhysicsStage } from "@/components/physics-stage";
${page.content.replace("</main>", '<PhysicsStage ariaLabel="Physics" items={[{ id: "sample", children: "Sample" }]} /></main>')}`);
    const result = await runFinalizeFastPath({
      ...params("init"),
      selectedDossiers: [matter, rapier],
      contentForVersion: serializeCodeProject([
        matterPage,
        ...matterFiles,
        ...(manifest === null ? [] : [file("package.json", manifest, "json")]),
      ]),
    });
    const { parsed } = packageManifest(result);
    expect(parsed.dependencies["@react-three/rapier"]).toBeUndefined();
    if (explicit) {
      expect(parsed.dependencies["matter-js"]).toBe("0.20.0");
      expect(parsed.devDependencies["@types/matter-js"]).toBe("~0.20.1");
      expect(parsed.dependencies["@types/matter-js"]).toBeUndefined();
    } else {
      expect(parsed.dependencies["matter-js"]).toBe("^0.20");
      expect(parsed.dependencies["@types/matter-js"]).toBe("^0.20");
    }
  });

  it("keeps the existing manifest byte-for-byte when a Motion follow-up emits only the page", async () => {
    const initial = packageManifest(await runFinalizeFastPath(params("init")));
    expect(initial.parsed.dependencies["framer-motion"]).toBe(getBaselinePackagePins()["framer-motion"]);
    const result = await runFinalizeFastPath({
      ...params("followup"),
      originalPrompt: "Om paketet redan finns, animera innehållet. Installera inga npm-paket och behåll resten.",
      previousFiles: initial.files,
      contentForVersion: serializeCodeProject([motionPage]),
    });
    const updated = packageManifest(result);
    expect(updated.files.find((item) => item.path === motionPage.path)?.content).toContain('from "framer-motion"');
    expect(updated.manifest.content).toBe(initial.manifest.content);
  });

  it("honors an explicit Motion spec change and still completes a missing known import", async () => {
    const initial = packageManifest(await runFinalizeFastPath(params("init")));
    const explicitManifest = file("package.json", JSON.stringify({
      ...initial.parsed,
      dependencies: { ...initial.parsed.dependencies, "framer-motion": "~12.38.0" },
    }), "json");
    const withAdditionalImport = file(motionPage.path, motionPage.content.replace(
      'import { motion } from "framer-motion";',
      'import { motion } from "framer-motion";\nimport { hashKey } from "@tanstack/react-query";',
    ).replace("<h1>{getTitle()}</h1>", '<h1 id={hashKey(["main"])}>{getTitle()}</h1>'));
    const result = await runFinalizeFastPath({
      ...params("followup"),
      originalPrompt: "Använd ~12.38.0 för framer-motion och lägg till TanStack Query.",
      previousFiles: initial.files,
      contentForVersion: serializeCodeProject([withAdditionalImport, explicitManifest]),
    });
    expect(packageManifest(result).parsed.dependencies).toMatchObject({
      "framer-motion": "~12.38.0",
      "@tanstack/react-query": "^5",
    });
  });

  it("keeps a declared dev spec in its own section when code starts importing the package", async () => {
    const initial = await runFinalizeFastPath({
      ...params("init"),
      contentForVersion: serializeCodeProject([
        page,
        file("package.json", JSON.stringify({ devDependencies: { "@tanstack/react-query": "5.90.10" } }), "json"),
      ]),
    });
    const previous = packageManifest(initial);
    const withImport = file(page.path,
      'import { hashKey } from "@tanstack/react-query";\n' +
      page.content.replace("<h1>{getTitle()}</h1>", '<h1 id={hashKey(["main"])}>{getTitle()}</h1>'),
    );
    const result = await runFinalizeFastPath({
      ...params("followup"), previousFiles: previous.files,
      contentForVersion: serializeCodeProject([withImport]),
    });
    const updated = packageManifest(result);
    expect(updated.parsed.devDependencies["@tanstack/react-query"]).toBe("5.90.10");
    expect(updated.parsed.dependencies).not.toHaveProperty("@tanstack/react-query");
    expect(updated.manifest.content).toBe(previous.manifest.content);
  });
});

describe("the customer's «AI-bilder» switch (B1)", () => {
  it.each([false, undefined, true])("reaches the image step as %s, off unless it is on", async (imageGenerations) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const images = vi.spyOn(imagePhase, "runDeepImageMaterialization").mockRejectedValue(new Error("captured"));
    try {
      await runFinalizeFastPath({ ...params("init"), imageGenerations });
      expect(images).toHaveBeenCalledOnce();
      expect(images.mock.calls[0][0]).toMatchObject({ chatId: "candidate-init", imageGenerations: imageGenerations === true });
      expect(images.mock.calls[0][0]).not.toHaveProperty("openingAiImage");
    } finally {
      images.mockRestore();
      warn.mockRestore();
    }
  });

  it("hands the image step the build's prefetching creator (BILD 2 B)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const images = vi.spyOn(imagePhase, "runDeepImageMaterialization").mockRejectedValue(new Error("captured"));
    const openingAiImage = vi.fn();
    try {
      await runFinalizeFastPath({ ...params("init"), imageGenerations: true, openingAiImage });
      expect(images.mock.calls[0][0].openingAiImage).toBe(openingAiImage);
    } finally {
      images.mockRestore();
      warn.mockRestore();
    }
  });
});

describe("complete candidate before semantic verification", () => {
  const runaOriginalOrder = "Bygg en svensk landningssida för Runa Signal, en tjänst för små körer att planera repetitioner. Välj stilvariant bold-startup. Använd varmvit bakgrund, plommonfärgade rubriker och fotografier från repetitionsrum. Visa tre funktioner, en veckovy och en knapp ”Se veckovyn” som fungerar. Utelämna siffersektioner, kundloggor och påståenden om användarantal.";
  const runaPhoto =
    '<figure data-stock-photo-frame><div aria-hidden className="backdrop" /><img src="https://images.unsplash.com/photo-runa-stage" alt="Körrepetition i ett litet rum" fetchPriority="high" data-stock-photo-subject="choir rehearsal room" data-stock-photo-avoid="concert audience stage performance" className="object-right h-40" /></figure>';
  const linjePhoto =
    '<figure data-stock-photo-frame className="aspect-video"><img src="https://example.com/linje-approved.jpg" alt="Godkänt foto från Linjes verkstad" fetchPriority="high" className="object-left h-80" data-stock-photo-role="hero" /></figure>';
  const photographer = { name: "Anna Olsson", links: { html: "https://unsplash.com/@anna" } };
  const providerPhoto = (slug: string, subject: string) => ({
    urls: { raw: `https://images.unsplash.com/photo-${slug}?ixid=sample` },
    width: 3000,
    height: 2000,
    alt_description: subject,
    user: photographer,
  });
  const jpegHeader = Uint8Array.of(0xff, 0xd8, 0xff, ...Array(9).fill(0));
  const renderFixture = (picture: string, facts = "790 kr") => file(
    page.path,
    page.content.replace("</section>", `<p>${facts}</p>${picture}</section>`),
  );
  const resultPage = (outcome: Awaited<ReturnType<typeof runFinalizeFastPath>>) =>
    (JSON.parse(outcome.filesJson) as CodeFile[]).find((item) => item.path === page.path)!;
  const photoFollowUp = (originalPrompt: string, generated: CodeFile) => {
    const contentForVersion = serializeCodeProject([generated]);
    const buildSpec = deriveBuildSpec({
      prompt: originalPrompt,
      generationMode: "followUp",
      buildIntent: "website",
      resolvedScaffold: null,
      routePlan: {
        provenance: { primarySource: "prompt", sources: ["prompt"] },
        siteType: "one-page", reason: "fixture",
        routes: [{ path: "/", name: "Home", intent: "Landing page", required: true }],
      },
      preGenerationContracts: {
        contracts: { dataMode: "none", integrations: [], envVars: [] },
        unresolvedDecisions: [],
      },
    });
    return {
      originalPrompt, contentForVersion, buildSpec,
      finalizePath: resolveFinalizePathPolicy({
        buildSpec, originalPrompt, accumulatedContent: contentForVersion, repairPassIndex: 0,
      }),
    };
  };

  it.each(["matched", "zero", "broken", "invalid bytes", "missing credit"] as const)("persists Runa's primary image or a usable opening when the result is %s", async (scenario) => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const { hostname, pathname } = new URL(input);
      if (hostname === "upload.wikimedia.org") return new Response(null, { status: 404 });
      if (pathname === "/search/photos") {
        const rehearsal = {
          ...providerPhoto("runa-rehearsal", "Choir rehearsal in a small room"),
          user: scenario === "missing credit" ? undefined : photographer,
        };
        return Response.json({ results: scenario === "zero" ? [] : [
          providerPhoto("runa-stage", "Choir performing on a stage inside a rehearsal room"),
          rehearsal,
        ] });
      }
      return new Response(scenario === "invalid bytes" ? "no image bytes" : jpegHeader, {
        status: scenario === "broken" ? 404 : 200,
        headers: { "content-type": "image/jpeg" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const outcome = await runFinalizeFastPath({
        ...params("init"),
        originalPrompt: "Runa Signal för små körer. Visa hur ett lugnt repetitionsrum känns.",
        contentForVersion: serializeCodeProject([renderFixture(runaPhoto)]),
      });
      const { content, path } = resultPage(outcome);
      const [image] = collectJsxImageSources({ name: path, content });
      expect(content).toContain("<h1>");
      expect(content).toContain('href="/contact"');
      if (scenario === "matched") {
        expect(image).toMatchObject({
          url: "https://images.unsplash.com/photo-runa-rehearsal?ixid=sample&w=1440&fit=max&q=80",
          alt: "Körrepetition i ett litet rum",
        });
        expect(content).toContain("data-stock-photo-credit");
        expect(content).toContain("https://unsplash.com/@anna?utm_source=sajtmaskin&utm_medium=referral");
        expect(content).toContain("Anna Olsson");
      } else {
        expect(image).toBeUndefined();
        expect(content).not.toContain("data-stock-photo-frame");
      }
      expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).not.toContain("/photo-runa-stage");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { label: "Runa's exact original order", originalPrompt: runaOriginalOrder, expectsPhoto: true },
    { label: "an unrelated order", originalPrompt: "Bygg en svensk landningssida för en cykelverkstad.", expectsPhoto: false },
    { label: "an explicit provider", originalPrompt: runaOriginalOrder + " Välj bilder från Unsplash.", expectsPhoto: false },
    { label: "a verified source that now returns 404", originalPrompt: runaOriginalOrder, expectsPhoto: false, brokenSource: true },
    { label: "a request for a choir outside in a park", originalPrompt: "Visa en kör under repetition utomhus i en park.", subject: "outdoor choir rehearsal in a park", expectsPhoto: false },
    { label: "a slot that excludes the catalogue photo's setting", originalPrompt: "Visa en kör under repetition.", subject: "choir rehearsal", avoid: "church indoor", expectsPhoto: false },
    { label: "an explicit setting exclusion missing from a slot", originalPrompt: "Visa en kör under en repetition. Ingen kyrka eller inomhusbild.", subject: "choir rehearsal", expectsPhoto: false },
    { label: "an explicit people exclusion missing from a slot", originalPrompt: "Visa en körs repetitionsrum. Inga människor på bilderna.", subject: "choir rehearsal room", expectsPhoto: false },
    { label: "a Swedish adult exclusion for English catalogue metadata", originalPrompt: "Visa en kör under repetition i en kyrka, utan vuxna.", subject: "choir rehearsal room", expectsPhoto: false },
    { label: "a negated rehearsal subject missing from a slot", originalPrompt: "Visa lokalen. Ingen bild av en kör som repeterar.", subject: "choir rehearsal room", expectsPhoto: false },
    { label: "a request for indoor rehearsal without an outdoor photo", originalPrompt: "Visa en kör under en repetition, utan utomhusbild.", subject: "indoor choir rehearsal", expectsPhoto: true },
  ])("scopes the verified open photo to $label", async ({ originalPrompt, expectsPhoto, brokenSource, subject, avoid }) => {
    const fetchMock = vi.fn(async (input: string | URL, options?: RequestInit) => {
      const { hostname } = new URL(input);
      if (hostname === "api.unsplash.com") return Response.json({ results: [] });
      expect(hostname).toBe("upload.wikimedia.org");
      expect(options?.headers).toEqual({ Range: "bytes=0-63" });
      return brokenSource ? new Response(null, { status: 404 }) :
        new Response(jpegHeader, { headers: { "content-type": "image/jpeg" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      // The live builder generated both the Fly base path and a space before mood.
      let picture = '<figure data-stock-photo-frame><Image src={`${previewBasePath}/placeholder.svg?role=hero&width=608&height=456&mobileWidth=375&mobileHeight=281&text=small%20adult%20community%20choir%20singing%20from%20sheet%20music%20with%20a%20conductor%20in%20an%20everyday%20indoor%20rehearsal%20room&avoid=concert%20audience%20stage%20performance%20microphone%20recording%20studio& mood=warm%20natural%20window%20light%20documentary`} width={608} height={456} unoptimized alt="En liten kör sjunger tillsammans i ett repetitionsrum." /><figcaption>Från repetitionsrummet</figcaption></figure>';
      if (subject) picture = picture.replace(/&text=[^&]+/, `&text=${encodeURIComponent(subject)}`);
      if (avoid) picture = picture.replace(/&avoid=[^&]+/, `&avoid=${encodeURIComponent(avoid)}`);
      const generated = renderFixture(picture);
      generated.content = 'import Image from "next/image";\nconst previewBasePath = process.env.SAJTMASKIN_PREVIEW_BASE_PATH?.trim() || "";\n' + generated.content;
      const outcome = await runFinalizeFastPath({
        ...params("init"), originalPrompt,
        contentForVersion: serializeCodeProject([generated]),
      });
      const { content, path } = resultPage(outcome);
      const [photo] = collectJsxImageSources({ name: path, content });
      expect(content).toContain("<h1>");
      expect(content).toContain('href="/contact"');
      expect(content).not.toContain("/placeholder.svg");
      expect(content).not.toContain("${previewBasePath}");
      if (expectsPhoto) {
        expect(photo?.url).toMatch(/^https:\/\/upload\.wikimedia\.org\/.*Chor_St\._Martin_/);
        expect(content).toContain("Gerda Arendt");
        expect(content).toContain("https://creativecommons.org/publicdomain/zero/1.0/");
        expect(content).toMatch(/\bunoptimized(?=\s)/);
        expect(photo?.alt).toBe("En liten kör sjunger tillsammans i ett repetitionsrum.");
        expect(content.match(/<figcaption\b/g)).toHaveLength(1);
      } else {
        expect(photo).toBeUndefined();
        expect(content).not.toContain("data-stock-photo-frame");
        expect(content).toContain('data-stock-photo-fallback="graphic"');
      }
      expect(fetchMock.mock.calls.map(([url]) => new URL(url).hostname))
        .toEqual(expectsPhoto || brokenSource ? ["api.unsplash.com", "upload.wikimedia.org"] : ["api.unsplash.com"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the neutral hero after a customer's exact Unsplash ID fails", async () => {
    const fetchMock = vi.fn(async (_input: string | URL) => new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const picture = '<figure data-stock-photo-frame><img src="/placeholder.svg?role=hero&preferred=Dwu85P9SOIk&text=choir+rehearsal" alt="Kundens val" /></figure>';
      const outcome = await runFinalizeFastPath({
        ...params("init"),
        originalPrompt: runaOriginalOrder + " Använd Unsplash-ID Dwu85P9SOIk.",
        contentForVersion: serializeCodeProject([renderFixture(picture)]),
      });
      expect(resultPage(outcome).content).not.toContain("data-stock-photo-frame");
      expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/photos/Dwu85P9SOIk"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { label: "changed source and crop", picture: runaPhoto, originalPrompt: "Ändra priset till 790 kr och behåll bilden." },
    { label: "removed Next Image", picture: "", originalPrompt: "Ändra priset till 790 kr.", savedWithNextImage: true },
    {
      label: "changed only the crop",
      picture: linjePhoto.replace("object-left h-80", "object-right h-40"),
      originalPrompt: "Korrigera priset till 790 kr och ändra inte bilden.",
    },
  ])("preserves Linje's approved hero when a facts-only order emits a $label", async ({ picture, originalPrompt, savedWithNextImage }) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const previous = params("followup");
      const priorPage = renderFixture(savedWithNextImage
        ? linjePhoto.replace("<img ", '<Image width={1440} height={900} ')
        : linjePhoto, "690 kr");
      if (savedWithNextImage) priorPage.content = 'import Image from "next/image";\n' + priorPage.content;
      const changedPage = renderFixture(picture, "790 kr");
      const request = photoFollowUp(originalPrompt, changedPage);
      expect(request.buildSpec.changeScope).toBe("copy");
      const outcome = await runFinalizeFastPath({
        ...previous,
        ...request,
        previousFiles: previous.previousFiles!.map((item) => item.path === page.path ? priorPage : item),
      });
      const { content, path } = resultPage(outcome);
      expect(content).toContain("790 kr");
      expect(content).not.toContain("690 kr");
      expect(content).toContain('className="aspect-video"');
      expect(content).toContain('className="object-left h-80"');
      expect(content).not.toContain("object-right h-40");
      expect(content).toContain('data-stock-photo-role="hero"');
      if (savedWithNextImage) expect(content).toContain('import Image from "next/image"');
      expect(collectJsxImageSources({ name: path, content })[0]).toMatchObject({
        url: "https://example.com/linje-approved.jpg",
        alt: "Godkänt foto från Linjes verkstad",
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["changed", "omitted"])("keeps the edited price in the figure when its saved photo is %s", async (change) => {
    const url = "https://example.com/linje-approved.jpg";
    const credit = `<span data-stock-photo-credit="${url}">Foto: Linje</span>`;
    const saved = renderFixture(linjePhoto.replace("</figure>", `<figcaption>Pris: 690 kr</figcaption>${credit}</figure>`), "Villkor");
    const newCaption = saved.content.replace("690 kr", "790 kr").replace(credit, "");
    const emitted = change === "omitted" ? newCaption.replace(/<img\b[^>]*\/>/, "") :
      newCaption.replace("object-left h-80", "object-right h-40").replace("aspect-video", "aspect-square");
    const outcome = await runFinalizeFastPath({
      ...params("followup"),
      ...photoFollowUp("Ändra priset i figurens text till 790 kr.", file(page.path, emitted)),
      previousFiles: [saved],
    });
    const { content, path } = resultPage(outcome);
    expect(content).toContain("<figcaption>Pris: 790 kr</figcaption>");
    expect(content).not.toContain("690 kr");
    expect(content).toContain('className="aspect-video"');
    expect(content).toContain('className="object-left h-80"');
    expect(content).toContain("Foto: Linje");
    expect(content.match(/data-stock-photo-credit=/g)).toHaveLength(1);
    expect(collectJsxImageSources({ name: path, content })[0].url).toBe(url);
  });

  it.each([
    ["Ändra priset till 790 kr och sök en ny bild från Unsplash.", "hero"],
    ["Ändra priset till 790 kr och sök en ny bild till galleriet från Unsplash.", "gallery-lead"],
  ])("searches only the requested photo when saving %s", async (order, target) => {
    const roles = ["hero", "gallery-lead"];
    const picture = (role: string, url: string, crop: string) =>
      `<figure><img data-stock-photo-role="${role}" src="${url}" alt="${role}" className="${crop}" /></figure>`;
    const savedPhoto = (role: string) => `https://example.com/${role}.jpg`;
    const previous = renderFixture(roles.map(role => picture(role, savedPhoto(role), "object-left")
      .replace("</figure>", `<figcaption data-stock-photo-credit="${savedPhoto(role)}">Fotograf ${role}</figcaption></figure>`)).join(""), "690 kr");
    const emitted = renderFixture(roles.map(role =>
      `<figure><img src="/placeholder.svg?role=${role}&text=wood+workshop" alt="Nytt verkstadsfoto" className="object-right" /></figure>`).join(""));
    const request = photoFollowUp(order, emitted);
    expect(request.buildSpec.changeScope).toBe("copy");
    const fetchMock = vi.fn(async (input: string | URL) => {
      if (new URL(input).pathname === "/search/photos") return Response.json({ results: [providerPhoto("fresh", "wood workshop")] });
      return new Response(jpegHeader, { headers: { "content-type": "image/jpeg" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { content, path } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [previous] }));
      const refs = collectJsxImageSources({ name: path, content });
      for (const [index, role] of roles.entries()) {
        expect(refs[index].url).toContain(role === target ? "/photo-fresh" : savedPhoto(role));
        expect(content.includes(`Fotograf ${role}`)).toBe(role !== target);
      }
      expect(content).toContain("790 kr");
      expect(content).toContain('className="object-left"');
      expect(content).toContain("Anna Olsson");
      expect(content.match(/data-stock-photo-credit=/g)).toHaveLength(2);
      expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/search/photos", "/photo-fresh"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([["hero och galleri", true], ["hero och behåll galleriet", false]])(
    "materializes the explicitly coordinated photo search for %s", async (targets, searchGallery) => {
      const oldHero = "https://example.com/hero.jpg";
      const oldGallery = "https://example.com/gallery.jpg";
      const picture = (hero: string, gallery: string) =>
        `<figure><img data-stock-photo-role="hero" src="${hero}" alt="Hero" /></figure>` +
        `<figure><img data-stock-photo-role="gallery-lead" src="${gallery}" alt="Galleri" /></figure>`;
      const previous = renderFixture(picture(oldHero, oldGallery), "690 kr");
      const generated = renderFixture(picture(
        "/placeholder.svg?role=hero&text=wood+workshop",
        "/placeholder.svg?role=gallery-lead&text=cabinet+studio",
      ));
      const fetchMock = vi.fn(async (input: string | URL) => {
        const url = new URL(input);
        if (url.pathname !== "/search/photos") return new Response(jpegHeader, { headers: { "content-type": "image/jpeg" } });
        const subject = url.searchParams.get("query") ?? "";
        return Response.json({ results: [providerPhoto(subject.includes("cabinet") ? "found-gallery" : "found-hero", subject)] });
      });
      vi.stubGlobal("fetch", fetchMock);
      try {
        const request = photoFollowUp(`Behåll layouten. Ändra priset till 790 kr och sök nya bilder till ${targets}.`, generated);
        expect(request.buildSpec.changeScope).toBe("copy");
        const { path, content } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [previous] }));
        expect(collectJsxImageSources({ name: path, content }).map(({ url }) => new URL(url).pathname)).toEqual([
          "/photo-found-hero", searchGallery ? "/photo-found-gallery" : "/gallery.jpg",
        ]);
        expect(fetchMock.mock.calls.filter(([url]) => new URL(url).pathname === "/search/photos")).toHaveLength(searchGallery ? 2 : 1);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it.each([
    ["Ändra priset i hero till 790 kr.", false],
    ["Change the price in the hero to 790 kr.", false],
    ["Behåll layouten. Ändra text i hero till 790 kr.", false],
    ["Behåll layouten. Ändra priset till 790 kr och byt hero till https://example.com/new.jpg.", true],
    ["Behåll layouten. Ändra priset till 790 kr och använd en ny herobild från https://example.com/new.jpg.", true],
    ["Change the price to 790 kr and replace the hero image with https://example.com/new.jpg without changing the layout.", true],
    ["Ändra priset till 790 kr och byt herobilden till https://example.com/new.jpg utan att ändra layouten. Behåll layouten.", true],
    ["Keep the layout. Change the price to 790 kr without changing the hero image.", false],
  ])("separates a photo change from edits to hero text: %s", async (order, replacesPhoto) => {
    const saved = renderFixture(linjePhoto, "690 kr");
    const candidate = renderFixture(linjePhoto.replace("linje-approved.jpg", "new.jpg"));
    const request = photoFollowUp(order, candidate);
    const { content, path } = resultPage(await runFinalizeFastPath({
      ...params("followup"), ...request, previousFiles: [saved],
    }));
    expect(collectJsxImageSources({ name: path, content })[0]?.url).toBe(
      replacesPhoto ? "https://example.com/new.jpg" : "https://example.com/linje-approved.jpg",
    );
    expect(content).toContain("790 kr");
  });

  it("applies an explicit image replacement alongside a copy order and layout restriction", async () => {
    const saved = renderFixture(linjePhoto, "690 kr");
    const candidate = renderFixture(linjePhoto.replace("linje-approved.jpg", "new.jpg"));
    const order = "Change the price text to 790 kr and replace the hero image with https://example.com/new.jpg without changing the layout.";
    const request = photoFollowUp(order, candidate);
    expect(request.buildSpec.changeScope).toBe("copy");
    const { content, path } = resultPage(await runFinalizeFastPath({
      ...params("followup"), ...request, previousFiles: [saved],
    }));
    expect(collectJsxImageSources({ name: path, content })[0]?.url).toBe("https://example.com/new.jpg");
    expect(content).toContain("790 kr");
  });

  it.each([
    ['<figcaption className="text-sm">Pris: 790 kr</figcaption>', "Pris: 790 kr"],
    ['<figcaption><a href="/sizes">Se verkstadens mått</a></figcaption>', "Se verkstadens mått"],
    ['<figcaption data-stock-photo-caption>Från repetitionsrummet</figcaption>', ""],
    ['<figcaption data-stock-photo-credit="https://example.com/retired.jpg">Foto: Gammal källa</figcaption>', ""],
  ])("keeps authored figure text when a stock photo has no replacement: %s", async (caption, expectedCaption) => {
    const saved = renderFixture(linjePhoto, "690 kr");
    const candidate = renderFixture(
      `<figure data-stock-photo-frame><div aria-hidden className="backdrop" /><img src="/placeholder.svg?role=hero&text=wood+workshop" alt="Verkstaden" />${caption}</figure>`,
      "Aktuellt erbjudande",
    );
    const request = photoFollowUp("Behåll layouten. Ändra priset till 790 kr och sök en ny bild till hero.", candidate);
    const fetchMock = vi.fn(async () => Response.json({ results: [] }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { content, path } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [saved] }));
      expect(collectJsxImageSources({ name: path, content })).toEqual([]);
      expect(content).not.toContain("data-stock-photo-frame");
      expect(content).not.toContain("<figcaption");
      expect(content).not.toContain("className=\"backdrop\"");
      expect(content).not.toContain("Foto: Gammal källa");
      expect(content).not.toContain("Från repetitionsrummet");
      if (expectedCaption) expect(content).toContain(expectedCaption);
      if (expectedCaption.includes("mått")) expect(content).toContain('href="/sizes"');
      expect(content).toContain("Aktuellt erbjudande");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses the materialized Wikimedia photo as the base for the verifier repair", async () => {
    const old = renderFixture(linjePhoto, "690 kr");
    const placeholder = '<figure data-stock-photo-frame><img src="/placeholder.svg?role=hero&text=indoor+choir+rehearsal&avoid=concert+audience" fetchPriority="high" alt="Körrepetition i rummet" /></figure>';
    const request = photoFollowUp("Behåll layouten. Ändra priset till 790 kr och sök en ny bild till hero av en kör under repetition.", renderFixture(placeholder));
    const buildSpec = { ...request.buildSpec, stage: "integrations" as const, verificationPolicy: "standard" as const };
    const fetchMock = vi.fn(async (input: string | URL) => {
      const { hostname } = new URL(input);
      if (hostname === "api.unsplash.com") return Response.json({ results: [] });
      if (hostname === "registry.npmjs.org") return new Response(null, { status: 404 });
      return new Response(jpegHeader, { headers: { "content-type": "image/jpeg" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    runVerifierPass.mockResolvedValueOnce({
      blocking: [{ id: "semantic-fixture", detail: "Use more descriptive contact text." }], quality: [], llmAvailability: "completed",
    });
    runLlmRepairGate.mockImplementationOnce(async ({ content }) => {
      expect(content).toContain("https://upload.wikimedia.org/");
      return { result: { success: true, fixedContent: content.replace("Contact our team for a conversation", "Contact the choir"), partial: false }, fixerModel: "offline" };
    });
    try {
      const { content, path } = resultPage(await runFinalizeFastPath({
        ...params("followup"), ...request, buildSpec, previousFiles: [old, layout, base, globals, pkg],
      }));
      expect(runVerifierPass).toHaveBeenCalledTimes(2);
      const confirmedPage = parseCodeProject(String(runVerifierPass.mock.calls[1][0])).files.find((item) => item.path === path);
      expect(confirmedPage?.content).toContain("https://upload.wikimedia.org/");
      expect(content).toContain("Contact the choir");
      expect(content).toContain("790 kr");
      expect(content).toContain("Gerda Arendt");
      expect(collectJsxImageSources({ name: path, content })[0]?.url).toMatch(/^https:\/\/upload\.wikimedia\.org\//);
      const photoHosts = fetchMock.mock.calls.map(([url]) => new URL(url).hostname)
        .filter((host) => host !== "registry.npmjs.org");
      expect(photoHosts).toEqual(["api.unsplash.com", "upload.wikimedia.org"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps a known live image through an accepted semantic repair of the same file", async () => {
    const deadUrl = "https://example.com/old-hero.jpg";
    const liveUrl = "https://example.com/live-hero.jpg";
    const picture = (url: string) => `<img data-stock-photo-role="hero" src="${url}" alt="Verkstaden" />`;
    const previous = renderFixture(picture(deadUrl), "690 kr");
    const request = photoFollowUp("Ändra priset till 790 kr.", renderFixture(picture(deadUrl)));
    knownImageReplacements.mockResolvedValue({ [deadUrl]: liveUrl });
    runVerifierPass.mockResolvedValueOnce({
      blocking: [{ id: "semantic-fixture", detail: "Use more descriptive contact text." }], quality: [], llmAvailability: "completed",
    });
    runLlmRepairGate.mockImplementationOnce(async ({ content }) => {
      expect(content).toContain(liveUrl);
      return { result: { success: true, fixedContent: content.replace("Contact our team for a conversation", "Contact the workshop"), partial: false }, fixerModel: "offline" };
    });
    const buildSpec = { ...request.buildSpec, stage: "integrations" as const, verificationPolicy: "standard" as const };
    const finalizePath = resolveFinalizePathPolicy({
      buildSpec, originalPrompt: request.originalPrompt, repairPassIndex: 0,
    });
    const result = resultPage(await runFinalizeFastPath({
      ...params("followup"), ...request, buildSpec, finalizePath, previousFiles: [previous, layout, base, globals, pkg],
    }));
    expect(knownImageReplacements).toHaveBeenCalledTimes(1);
    expect(runVerifierPass).toHaveBeenCalledTimes(2);
    const confirmedPage = parseCodeProject(String(runVerifierPass.mock.calls[1][0])).files.find((item) => item.path === page.path);
    expect(confirmedPage?.content).toContain(liveUrl);
    expect(result.content).toContain("Contact the workshop");
    expect(result.content).toContain("790 kr");
    expect(result.content).toContain(liveUrl);
    expect(result.content).not.toContain(deadUrl);
  });

  it.each([
    ["byt", true], ["byt inte", false], ["ändra", true], ["ändra inte", false],
  ])("scopes a gallery search and a separate hero instruction: %s", async (action, replacesPhoto) => {
    const oldHero = "https://example.com/hero-saved.jpg";
    const newHero = "https://example.com/new.jpg";
    const order = "Behåll layouten. Ändra priset till 790 kr och sök en ny bild till galleriet och " + action + " hero till " + newHero;
    const picture = (hero: string, gallery: string, detail: string) =>
      `<figure><img data-stock-photo-role="hero" src="${hero}" alt="Hero" /></figure>` +
      `<figure><img data-stock-photo-role="gallery-lead" src="${gallery}" alt="Galleri" /></figure>` +
      `<figure><img src="${detail}" alt="Detalj" /></figure>`;
    const prior = renderFixture(picture(oldHero, "https://example.com/gallery.jpg", "https://example.com/detail.jpg"), "690 kr");
    const next = renderFixture(picture(newHero, "/placeholder.svg?role=gallery-lead&text=wood+workshop", "https://example.com/wrong.jpg"));
    const request = photoFollowUp(order, next);
    expect(request.buildSpec.changeScope).toBe("copy");
    const fetchMock = vi.fn(async (input: string | URL) =>
      new URL(input).pathname === "/search/photos"
        ? Response.json({ results: [providerPhoto("fresh-gallery", "wood workshop")] })
        : new Response(jpegHeader, { headers: { "content-type": "image/jpeg" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { content, path } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [prior] }));
      const photos = collectJsxImageSources({ name: path, content });
      expect(photos.map(photo => new URL(photo.url).pathname)).toEqual([
        new URL(replacesPhoto ? newHero : oldHero).pathname, "/photo-fresh-gallery", "/detail.jpg",
      ]);
      expect(content).toContain("790 kr");
      expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/search/photos", "/photo-fresh-gallery"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["both", "omitted preferred", "missing gallery", "leading comma role"])("honors two different exact Unsplash choices by role: %s", async (scenario) => {
    const heroId = "Dwu85P9SOIk";
    const galleryId = "gALLERYpH01";
    const originalPrompt = scenario === "leading comma role"
      ? `For the hero, use Unsplash ID ${heroId}. For the gallery, use Unsplash ID ${galleryId}.`
      : `Använd Unsplash-ID ${heroId} som herobild och https://unsplash.com/photos/cykel-${galleryId} i galleriet.`;
    const fetchMock = vi.fn(async (input: string | URL) => {
      const { pathname } = new URL(input);
      if (pathname === `/photos/${heroId}`) return Response.json(providerPhoto("my-hero", "Selected hero"));
      if (pathname === `/photos/${galleryId}`) return scenario === "missing gallery"
        ? new Response(null, { status: 404 }) : Response.json(providerPhoto("my-gallery", "Selected gallery"));
      if (pathname === "/search/photos") return Response.json({ results: [] });
      return new Response(jpegHeader, { headers: { "content-type": "image/jpeg" } });
    });
    const hasPreferred = scenario === "both" || scenario === "missing gallery";
    const picture = (role: string, id: string) =>
      `<figure data-stock-photo-frame><img src="/placeholder.svg?role=${role}&text=wood+workshop${hasPreferred ? `&preferred=${id}` : ""}" alt="${role}" /></figure>`;
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { content, path } = resultPage(await runFinalizeFastPath({
        ...params("init"), originalPrompt,
        contentForVersion: serializeCodeProject([renderFixture(picture("hero", heroId) + picture("gallery-lead", galleryId))]),
      }));
      const photos = collectJsxImageSources({ name: path, content });
      expect(photos.map(photo => [photo.alt, new URL(photo.url).pathname])).toEqual([
        ["hero", "/photo-my-hero"], ...(scenario === "missing gallery" ? [] : [["gallery-lead", "/photo-my-gallery"]]),
      ]);
      expect(content.match(/data-stock-photo-credit=/g)).toHaveLength(scenario === "missing gallery" ? 1 : 2);
      expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname).sort()).toEqual([
        `/photos/${heroId}`, `/photos/${galleryId}`, "/photo-my-hero",
        ...(scenario === "missing gallery" ? [] : ["/photo-my-gallery"]),
      ].sort());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["Använd Unsplash-ID Dwu85P9SOIk.", "/placeholder.svg?role=hero&preferred=Dwu85P9SOIk&text=choir+rehearsal"],
    ["Använd https://unsplash.com/photos/example-Dwu85P9SOIk.", "https://unsplash.com/photos/example-Dwu85P9SOIk"],
    ["Använd Unsplash-ID Dwu85P9SOIk som herobild.", "/placeholder.svg?role=hero&text=wood+workshop"],
  ])(
    "resolves the customer's exact API photo ID without a search for %s", async (originalPrompt, src) => {
      const fetchMock = vi.fn(async (input: string | URL) => {
        const { pathname } = new URL(input);
        if (pathname === "/photos/Dwu85P9SOIk") {
          return Response.json(providerPhoto("selected", "An image chosen by the customer"));
        }
        return new Response(jpegHeader, { headers: { "content-type": "image/jpeg" } });
      });
      vi.stubGlobal("fetch", fetchMock);
      try {
        const picture = `<figure data-stock-photo-frame><Image src="${src}" alt="Kundens val" width={1440} height={900} unoptimized={false} /></figure>`;
        const generated = renderFixture(picture);
        generated.content = 'import Image from "next/image";\n' + generated.content;
        const outcome = await runFinalizeFastPath({
          ...params("init"), originalPrompt,
          contentForVersion: serializeCodeProject([generated]),
        });
        const { content, path } = resultPage(outcome);
        expect(collectJsxImageSources({ name: path, content })[0]?.url).toContain("/photo-selected?ixid=sample");
        expect(content).toContain("Anna Olsson");
        expect(content).toMatch(/\bunoptimized(?=\s+|\/>)/u);
        expect(content).not.toContain("unoptimized={false}");
        expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
          "/photos/Dwu85P9SOIk", "/photo-selected",
        ]);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it.each([true, false])("cleans a saved dynamic gallery credit only when its image disappears: %s", async (hasImage) => {
    const picture = (showImage: boolean) =>
      '{photos.map(photo => <figure key={photo.src}>' +
      (showImage ? '<img src={photo.src} alt={photo.alt} />' : "") +
      '<figcaption data-stock-photo-credit="https://example.com/choir.jpg">Foto: Fotograf</figcaption></figure>)}';
    const gallery = (showImage: boolean, price: string) => {
      const candidate = renderFixture(picture(showImage), price);
      return { ...candidate, content: 'const photos = [{ src: "https://example.com/choir.jpg", alt: "Kör" }];\n' + candidate.content };
    };
    const request = photoFollowUp("Ändra priset till 790 kr.", gallery(hasImage, "790 kr"));
    const { content } = resultPage(await runFinalizeFastPath({
      ...params("followup"), ...request, previousFiles: [gallery(true, "690 kr")],
    }));
    expect(content).toContain("790 kr");
    expect(content.includes("Foto: Fotograf")).toBe(hasImage);
  });

  it("restores a dimensionless native photo when a facts-only edit emits Next Image", async () => {
    const saved = renderFixture(linjePhoto, "690 kr");
    const changed = renderFixture(linjePhoto.replace("<img ", "<Image width={1440} height={900} "));
    changed.content = 'import Image from "next/image";\n' + changed.content;
    const request = photoFollowUp("Ändra priset till 790 kr.", changed);
    const { path, content } = resultPage(await runFinalizeFastPath({
      ...params("followup"), ...request, previousFiles: [saved],
    }));
    const [image] = collectJsxImageSources({ name: path, content }, { includeStockSlots: true });
    expect(content).toContain("790 kr");
    expect(image.url).toBe("https://example.com/linje-approved.jpg");
    expect(image.alt).toBe("Godkänt foto från Linjes verkstad");
    expect(image.stockSlot?.tag).toBe("img");
    expect(content).toContain('className="object-left h-80"');
  });

  it.each(["caption link", "sibling link"])("keeps matched photo attribution in a figure with a %s", async (linked) => {
    const url = "https://images.unsplash.com/photo-owned?w=1000";
    const credit = `<span data-stock-photo-credit="${url}">Foto: Linje</span>`;
    const link = '<a href="/sizes">Mått</a>';
    const picture = `<figure><img data-stock-photo-role="hero" src="${url}" alt="Verkstaden" />${credit}${linked === "caption link" ? `<figcaption>${link}</figcaption>` : link}</figure>`;
    const request = photoFollowUp("Ändra priset till 790 kr.", renderFixture(picture));
    const { content, path } = resultPage(await runFinalizeFastPath({
      ...params("followup"), ...request, previousFiles: [renderFixture(picture, "690 kr")],
    }));
    const [image] = collectJsxImageSources({ name: path, content }, { includeStockSlots: true });
    expect(image.url).toBe(url);
    expect(image.stockSlot?.credit?.source).toBe(url);
    expect(content).toContain("Foto: Linje");
    expect(content).toContain(link);
    expect(content).toContain("790 kr");
  });

  it.each([true, false])("restores every saved source to its prior slot, with explicit roles: %s", async (hasRoles) => {
    const hero = { url: "https://example.com/hero.jpg", alt: "Huvudbild", crop: "object-left" };
    const gallery = { url: "https://example.com/gallery.jpg", alt: "Galleribild", crop: "object-right" };
    const picture = (slot: string, image: typeof hero, recolor = false) =>
      `<figure id="slot-${slot}" className="${recolor ? "bg-blue-100" : "bg-white"}"><img ${hasRoles ? `data-stock-photo-role="${slot}"` : ""} src="${image.url}" alt="${image.alt}" className="${image.crop}" /></figure>`;
    const prior = renderFixture(picture("hero", hero) + picture("gallery-lead", gallery), "690 kr");
    const candidate = renderFixture(picture("hero", gallery, true) + picture("gallery-lead", hero, true));
    const request = photoFollowUp("Ändra priset till 790 kr.", candidate);
    const { content, path } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [prior] }));
    const images = collectJsxImageSources({ name: path, content }, { includeStockSlots: true });
    expect(images.map(({ url, alt, stockSlot }) => [url, alt, stockSlot?.role])).toEqual([
      [hero.url, hero.alt, hasRoles ? "hero" : undefined],
      [gallery.url, gallery.alt, hasRoles ? "gallery-lead" : undefined],
    ]);
    expect(content).toContain("790 kr");
    expect(content).toMatch(/id="slot-hero"[^>]*><img[^>]*object-left/);
    expect(content).toMatch(/id="slot-gallery-lead"[^>]*><img[^>]*object-right/);
  });

  it.each(["kept picture", "lost picture", "added picture"])("preserves the full approved responsive media unit when the candidate %s", async (scenario) => {
    const savedImage = '<img src="https://example.com/hero-mobile.jpg" srcSet="https://example.com/hero-375.jpg 375w, https://example.com/hero-750.jpg 750w" sizes="100vw" alt="Godkänd verkstad" data-stock-photo-role="hero" />';
    const nextImage = '<img src="https://example.com/candidate-mobile.jpg" srcSet="https://example.com/candidate-375.jpg 375w" alt="Fel verkstad" data-stock-photo-role="hero" />';
    const savedPicture = `<picture><source media="(min-width: 768px)" srcSet="https://example.com/hero-desktop.jpg" />${savedImage}</picture>`;
    const nextPicture = `<picture><source media="(min-width: 768px)" srcSet="https://example.com/candidate-desktop.jpg" />${nextImage}</picture>`;
    const prior = renderFixture(scenario === "added picture" ? savedImage : savedPicture, "690 kr");
    const next = renderFixture(scenario === "lost picture" ? nextImage : nextPicture);
    const request = photoFollowUp("Ändra priset till 790 kr.", next);
    const { content, path } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [prior] }));
    const [image] = collectJsxImageSources({ name: path, content });
    expect(image.url).toBe("https://example.com/hero-mobile.jpg");
    expect(content).toContain("hero-375.jpg 375w, https://example.com/hero-750.jpg 750w");
    expect(content.includes("hero-desktop.jpg")).toBe(scenario !== "added picture");
    expect(content.includes("<picture>")).toBe(scenario !== "added picture");
    expect(content).not.toContain("candidate-");
    expect(content).toContain("790 kr");
  });

  it("pins the approved picture source when only its local string binding changes", async () => {
    const markup = '<picture><source media="(min-width: 768px)" srcSet={desktop} /><img src="https://example.com/hero-mobile.jpg" alt="Godkänd bild" data-stock-photo-role="hero" /></picture>';
    const saved = renderFixture(markup, "690 kr");
    saved.content = 'const desktop = "https://example.com/approved-1280.jpg 1280w, https://example.com/approved-2560.jpg 2560w";\n' + saved.content;
    const next = renderFixture(markup);
    next.content = 'const desktop = "https://example.com/candidate-1280.jpg 1280w";\n' + next.content;
    const request = photoFollowUp("Ändra priset till 790 kr.", next);
    const { content } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [saved] }));
    expect(content).toContain('srcSet={"https://example.com/approved-1280.jpg 1280w, https://example.com/approved-2560.jpg 2560w"}');
    expect(content).toContain("790 kr");
  });

  it.each(['"https://example.com/hero.jpg?token=valid&amp;expires=123"', '{"https://example.com/hero.jpg?token=valid&expires=123"}'])(
    "restores a signed photo URL with the same JSX runtime value: %s", async (src) => {
      const prior = renderFixture(`<img src=${src} alt="Verkstad &amp; ateljé" className="object-left" data-stock-photo-role="hero" />`, "690 kr");
      const candidate = renderFixture('<img src="https://example.com/candidate.jpg" alt="Fel bild" className="object-right" data-stock-photo-role="hero" />');
      const request = photoFollowUp("Ändra priset till 790 kr.", candidate);
      const { content } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [prior] }));
      const emitted = ts.transpileModule(content, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX } }).outputText;
      expect(emitted).toContain("https://example.com/hero.jpg?token=valid&expires=123");
      expect(emitted).toContain("Verkstad & atelj");
      expect(emitted).not.toContain("&amp;expires");
      expect(content).toContain("790 kr");
    },
  );

  it.each([["byt loggan", "wrong-hero.jpg"], ["byt loggan", "new-logo.svg"], ["byt inte loggan", "wrong-hero.jpg"]])(
    "scopes a logo update separately from the approved hero: %s (%s)", async (action, wrongHero) => {
    const previousLogo = "https://example.com/old-logo.svg";
    const nextLogo = "https://example.com/new-logo.svg";
    const logo = (url: string) => `<header><img src="${url}" alt="Linjes logotyp" /></header>`;
    const saved = renderFixture(logo(previousLogo) + linjePhoto, "690 kr");
    const changed = renderFixture(logo(nextLogo) + linjePhoto.replace("linje-approved.jpg", wrongHero));
    const request = photoFollowUp(`Ändra priset till 790 kr och ${action} till ${nextLogo}.`, changed);
    expect(request.buildSpec.changeScope).toBe("copy");
    const { content, path } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [saved] }));
    expect(collectJsxImageSources({ name: path, content }).map(({ url }) => url)).toEqual([
      action === "byt loggan" ? nextLogo : previousLogo, "https://example.com/linje-approved.jpg",
    ]);
    expect(content).toContain("790 kr");
  });

  it.each([true, false])("restores a missing hero without duplicating dynamic media already in its figure: %s", async (hasImage) => {
    const savedImage = '<img src="https://example.com/hero.jpg" alt="Godkänd verkstad" data-stock-photo-role="hero" />';
    const old = renderFixture(`<figure id="hero-figure">${savedImage}</figure>`, "690 kr");
    const candidate = renderFixture(`<figure id="hero-figure">${hasImage ? '<img src={photos[0].src} alt="Godkänd verkstad" />' : ""}</figure>`);
    candidate.content = 'const photos = [{ src: "https://example.com/hero.jpg" }];\n' + candidate.content;
    const request = photoFollowUp("Ändra priset till 790 kr.", candidate);
    const { content } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [old] }));
    expect(content.match(/<img\b/g)).toHaveLength(1);
    expect(content).toContain(hasImage ? 'src={photos[0].src}' : 'src="https://example.com/hero.jpg"');
    expect(content).toContain("790 kr");
  });

  it("writes one shared credit in a figure with a desktop and mobile instance of the same selected source", async () => {
    const url = buildUnsplashUrl("https://images.unsplash.com/photo-shared?ixid=sample", 1440);
    const img = (className: string) => `<img className="${className}" src="/placeholder.svg?role=hero&text=wood+workshop" alt="Verkstaden" />`;
    const picture = `<figure>${img("hidden md:block")}${img("md:hidden")}<figcaption data-stock-photo-credit="${url}">Foto: Gammalt</figcaption></figure>`;
    const fetchMock = vi.fn(async (input: string | URL) =>
      new URL(input).hostname === "api.unsplash.com" ? Response.json({ results: [providerPhoto("shared", "wood workshop")] })
        : new Response(jpegHeader, { headers: { "content-type": "image/jpeg" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { content, path } = resultPage(await runFinalizeFastPath({
        ...params("init"), contentForVersion: serializeCodeProject([renderFixture(picture)]),
      }));
      expect(collectJsxImageSources({ name: path, content }).map(({ url }) => url)).toEqual([url, url]);
      expect(content.match(/data-stock-photo-credit=/g)).toHaveLength(1);
      expect(content).toContain("Anna Olsson");
      const syntax = ts.transpileModule(content, { fileName: path, reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.ReactJSX } });
      expect(syntax.diagnostics?.map(({ code }) => code)).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reapplies the selected photo credit when an accepted init repair drops its markup", async () => {
    const picture = '<figure data-stock-photo-frame><img src="/placeholder.svg?role=hero&text=wood+workshop" alt="Verkstaden" /></figure>';
    const fetchMock = vi.fn(async (input: string | URL) => {
      const { hostname } = new URL(input);
      if (hostname === "api.unsplash.com") return Response.json({ results: [providerPhoto("init-credit", "wood workshop")] });
      if (hostname === "images.unsplash.com") return new Response(jpegHeader, { headers: { "content-type": "image/jpeg" } });
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    runVerifierPass.mockResolvedValueOnce({
      blocking: [{ id: "semantic-fixture", detail: "Use more descriptive contact text." }], quality: [], llmAvailability: "completed",
    });
    runLlmRepairGate.mockImplementationOnce(async ({ content }) => {
      expect(content).toContain("Anna Olsson");
      const fixedContent = content.replace(/<figcaption data-stock-photo-credit[\s\S]*?<\/figcaption>/, "")
        .replace("Contact our team for a conversation", "Contact the workshop");
      expect(fixedContent).not.toContain("Anna Olsson");
      return { result: { success: true, fixedContent, partial: false }, fixerModel: "offline" };
    });
    try {
      const { content, path } = resultPage(await runFinalizeFastPath({
        ...params("init"), contentForVersion: serializeCodeProject([renderFixture(picture)]),
      }));
      expect(runVerifierPass).toHaveBeenCalledTimes(2);
      const confirmed = parseCodeProject(String(runVerifierPass.mock.calls[1][0])).files.find((item) => item.path === path);
      expect(confirmed?.content).toContain("Anna Olsson");
      expect(content).toContain("Contact the workshop");
      expect(content).toContain("Anna Olsson");
      expect(content.match(/data-stock-photo-credit=/g)).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["image class", "image style", "picture class", "figure crop"])(
    "restores a statically bound crop without changing visible facts: %s", async (location) => {
      const frame = location === "figure crop";
      const picture = location === "picture class";
      const imageAttr = frame || picture ? "" : location === "image class" ? " className={crop}" : " style={position}";
      const media = `<img src="https://example.com/hero.jpg" alt="Godkänd bild" data-stock-photo-role="hero"${imageAttr} />`;
      const children = picture ? `<picture className={crop}>${media}</picture>` : media;
      const body = `<figure id="hero-stock"${frame ? " className={crop} style={position}" : ""}>${children}<figcaption>Aktuellt erbjudande</figcaption></figure>`;
      const existing = renderFixture(body, "690 kr");
      existing.content = 'const crop = "object-left h-80"; const position = {objectPosition: "left", height: 320};\n' + existing.content;
      const changed = renderFixture(body);
      changed.content = 'const crop = "object-right h-40"; const position = {objectPosition: "right", height: 160};\n' + changed.content;
      const request = photoFollowUp("Ändra priset till 790 kr.", changed);
      const { content } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [existing] }));
      if (location !== "image style") expect(content).toContain('className={"object-left h-80"}');
      if (location === "image style" || frame) expect(content).toContain('style={{"objectPosition":"left","height":320}}');
      expect(content).toContain("Aktuellt erbjudande");
      expect(content).toContain("790 kr");
      expect(content).not.toContain("690 kr");
    },
  );

  it.each(["sök", "sök inte"])("scopes a logo search to the actual logo: %s", async (action) => {
    const priorLogo = "https://example.com/linje-logo.svg";
    const logo = (src: string) => `<header><img src="${src}" alt="Linjes logotyp" /></header>`;
    const previous = renderFixture(logo(priorLogo) + linjePhoto, "690 kr");
    const candidate = renderFixture(
      logo("/placeholder.svg?text=wood+workshop+logo") + linjePhoto.replace("https://example.com/linje-approved.jpg", "/placeholder.svg?role=hero&text=wood+workshop"),
    );
    const request = photoFollowUp(`Ändra priset till 790 kr och ${action} en ny logga.`, candidate);
    expect(request.buildSpec.changeScope).toBe("copy");
    const fetchMock = vi.fn(async (input: string | URL) =>
      new URL(input).hostname === "api.unsplash.com" ? Response.json({ results: [providerPhoto("fresh-logo", "wood workshop logo")] })
        : new Response(jpegHeader, { headers: { "content-type": "image/jpeg" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { content, path } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [previous] }));
      const [logo, hero] = collectJsxImageSources({ name: path, content });
      expect(logo.url).toContain(action === "sök" ? "/photo-fresh-logo" : priorLogo);
      expect(hero.url).toBe("https://example.com/linje-approved.jpg");
      const queries = fetchMock.mock.calls.map(([url]) => new URL(url).searchParams.get("query")).filter(Boolean);
      expect(queries).toEqual(action === "sök" ? ["wood workshop logo"] : []);
      expect(content).toContain("790 kr");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["&", "&amp;", "&#x26;", "&#38;"])("honors the customer CDN URL when JSX contains %s", async (separator) => {
    const actualUrl = "https://images.unsplash.com/photo-customer?w=1440&h=900";
    const src = actualUrl.replace("&", separator);
    const photo = `<img src="${src}" alt="Verkstaden" data-stock-photo-role="hero" data-stock-photo-subject="wood workshop" />`;
    const fetchMock = vi.fn(async () => Response.json({ results: [] }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { content, path } = resultPage(await runFinalizeFastPath({
        ...params("init"), originalPrompt: `Använd ${actualUrl} som herobild.`,
        contentForVersion: serializeCodeProject([renderFixture(photo)]),
      }));
      const [image] = collectJsxImageSources({ name: path, content });
      expect(image?.url).toBe(actualUrl);
      const emitted = ts.transpileModule(content, { fileName: path, compilerOptions: { jsx: ts.JsxEmit.ReactJSX } }).outputText;
      expect(emitted).toContain(actualUrl);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["Ändra priset till 790 kr och byt huvudbilden till https://example.com/requested.jpg.", true],
    ["Ändra priset till 790 kr och byt inte huvudbilden till https://example.com/requested.jpg.", false],
    ["Change the price to 790 kr and replace the main image with https://example.com/requested.jpg.", true],
  ])("scopes main-photo aliases without unlocking the gallery: %s", async (order, replacesPhoto) => {
    const gallery = '<figure id="gallery"><img data-stock-photo-role="gallery-lead" src="https://example.com/approved-gallery.jpg" alt="Galleriet" /></figure>';
    const old = renderFixture(linjePhoto + gallery, "690 kr");
    const emitted = renderFixture(linjePhoto.replace("linje-approved.jpg", "requested.jpg") + gallery.replace("approved-gallery.jpg", "wrong.jpg"));
    const request = photoFollowUp(order, emitted);
    expect(request.buildSpec.changeScope).toBe("copy");
    const { content, path } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [old] }));
    const images = collectJsxImageSources({ name: path, content });
    expect(images.map(({ url }) => url)).toEqual([
      replacesPhoto ? "https://example.com/requested.jpg" : "https://example.com/linje-approved.jpg",
      "https://example.com/approved-gallery.jpg",
    ]);
    expect(content).toContain("790 kr");
  });

  it.each([["Byt bild", true], ["Byt bilden", true], ["Byt bilder", true], ["Byt bilderna", true], ["Byt inte bild", false]])(
    "honors the Swedish image noun in an exact-source order: %s", async (action, replacesPhoto) => {
      const requested = "https://example.com/egen-2.jpg";
      const old = renderFixture(linjePhoto, "690 kr");
      const candidate = renderFixture(linjePhoto.replace("https://example.com/linje-approved.jpg", requested), "590 kr");
      const request = photoFollowUp(`${action} till ${requested} och ändra priset till 590 kr.`, candidate);
      expect(request.buildSpec.changeScope).toBe("copy");
      const { content, path } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [old] }));
      expect(collectJsxImageSources({ name: path, content })[0]?.url).toBe(
        replacesPhoto ? requested : "https://example.com/linje-approved.jpg",
      );
      expect(content).toContain("590 kr");
    },
  );

  it("uses a stable JSX figure identifier bound to a local constant during a copy edit", async () => {
    const before = renderFixture(linjePhoto.replace("<figure", "<figure id={heroId}"), "690 kr");
    const next = renderFixture(linjePhoto.replace("<figure", "<figure id={heroId}").replace("linje-approved.jpg", "wrong-hero.jpg"));
    const localId = 'const heroId = "hero-figure";\n';
    before.content = localId + before.content;
    next.content = localId + next.content;
    const request = photoFollowUp("Ändra priset till 790 kr.", next);
    const { content, path } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [before] }));
    const [image] = collectJsxImageSources({ name: path, content });
    expect(image.url).toBe("https://example.com/linje-approved.jpg");
    expect(content).toContain("790 kr");
  });

  it("resolves a JSX credit source bound to a local constant after AST collection", async () => {
    const url = "https://example.com/linje-approved.jpg";
    const picture = linjePhoto.replace("</figure>", '<figcaption data-stock-photo-credit={credited}>Foto: Linje</figcaption></figure>');
    const old = renderFixture(picture, "690 kr");
    const changed = renderFixture(picture);
    old.content = `const credited = ${JSON.stringify(url)};\n` + old.content;
    changed.content = `const credited = ${JSON.stringify(url)};\n` + changed.content;
    const request = photoFollowUp("Ändra priset till 790 kr.", changed);
    const { content, path } = resultPage(await runFinalizeFastPath({ ...params("followup"), ...request, previousFiles: [old] }));
    const [image] = collectJsxImageSources({ name: path, content }, { includeStockSlots: true });
    expect(image.stockSlot?.credit?.source).toBe(url);
    expect(content).toContain("Foto: Linje");
    expect(content).toContain("790 kr");
  });

  it.each(["&", "&amp;", "&#x26;"])("preserves the saved CDN photo during a deep price edit with JSX %s", async (separator) => {
    const approved = "https://images.unsplash.com/photo-approved?w=1440&q=80";
    const photo = linjePhoto.replace("https://example.com/linje-approved.jpg", approved.replace("&", separator));
    const request = photoFollowUp("Ändra priset i hero till 790 kr.", renderFixture(photo));
    expect(request.buildSpec.changeScope).toBe("copy");
    expect(request.finalizePath.runDeepPath).toBe(true);
    const fetchMock = vi.fn(async () => Response.json({ results: [] }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { content, path } = resultPage(await runFinalizeFastPath({
        ...params("followup"), ...request, previousFiles: [renderFixture(photo, "690 kr")],
      }));
      expect(collectJsxImageSources({ name: path, content })[0]?.url).toBe(approved);
      expect(content).toContain("790 kr");
      expect(content).toContain(approved.replace("&", separator));
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("preserves an attached standalone credit through copy edits and clears it after a replacement or removal", async () => {
    const orderId = "Dwu85P9SOIk";
    const fetchMock = vi.fn(async (input: string | URL) => {
      const { pathname } = new URL(input);
      if (pathname === `/photos/${orderId}`) {
        return Response.json(providerPhoto("owned", "A workshop"));
      }
      expect(pathname).toBe("/photo-owned");
      return new Response(jpegHeader, { headers: { "content-type": "image/jpeg" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const standalone = '<img data-stock-photo-role="hero" src="/placeholder.svg?text=wood+workshop" alt="Verkstad" />';
      const initial = await runFinalizeFastPath({
        ...params("init"),
        originalPrompt: `Använd Unsplash-ID ${orderId} som herobild`,
        contentForVersion: serializeCodeProject([renderFixture(standalone, "690 kr")]),
      });
      const priorPage = resultPage(initial);
      const saved = collectJsxImageSources({ name: priorPage.path, content: priorPage.content })[0];
      expect(saved.url).toContain("/photo-owned");
      expect(priorPage.content).toContain("https://unsplash.com/@anna");
      expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
        `/photos/${orderId}`, "/photo-owned",
      ]);
      const previousFiles = JSON.parse(initial.filesJson) as CodeFile[];
      const withoutCredit = renderFixture(standalone.replace("/placeholder.svg?text=wood+workshop", saved.url));
      const copyEdit = await runFinalizeFastPath({
        ...params("followup"),
        ...photoFollowUp("Ändra priset till 790 kr", withoutCredit),
        previousFiles,
      });
      const copy = resultPage(copyEdit);
      expect(copy.content).toContain("790 kr");
      expect(collectJsxImageSources({ name: copy.path, content: copy.content })[0].url).toBe(saved.url);
      expect(copy.content.match(/data-stock-photo-credit=/g)).toHaveLength(1);
      expect(copy.content).toContain("https://unsplash.com/@anna");

      const newUrl = "https://example.com/new-customer-photo.jpg";
      const replacementMarkup = `<img data-stock-photo-role="hero" src="${newUrl}" alt="Ny verkstadsbild" />`;
      for (const [imageOrder, updated] of [
        [`Byt bilden till ${newUrl}`, copy.content.replace(/<img\b[^>]*\/>/, replacementMarkup)],
        ["Ta bort bilden", copy.content.replace(/<img\b[^>]*\/>/, "")],
        [`Byt bilden till ${newUrl}`, copy.content.replace(/<img\b[^>]*\/>/, "").replace("</section>", `<div>${replacementMarkup}</div></section>`)],
      ]) {
        const outcome = await runFinalizeFastPath({
          ...params("followup"),
          ...photoFollowUp(`Ändra priset till 790 kr och ${imageOrder}`, file(page.path, updated)),
          previousFiles,
        });
        const { path, content } = resultPage(outcome);
        expect(content).toContain("790 kr");
        expect(content).not.toContain("data-stock-photo-credit");
        expect(collectJsxImageSources({ name: path, content })[0]?.url)
          .toBe(imageOrder.startsWith("Byt") ? newUrl : undefined);
      }
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    {
      label: "explicit stock search",
      prompt: "Sök fram ett riktigt naturfoto av brunbjörnsungar från Unsplashs bildbibliotek.",
      image: "/placeholder.svg?width=1440&height=900&text=brown%20bear%20cubs",
      expected: "https://images.unsplash.com/photo-test-cubs?w=1440&h=900&fit=crop&q=80",
      searches: 1,
    },
    {
      label: "user-provided URL",
      prompt: "Skapa en sida om björnungar med mitt eget foto https://example.com/bear-cubs.jpg",
      image: "https://example.com/bear-cubs.jpg",
      expected: "https://example.com/bear-cubs.jpg",
      searches: 0,
    },
    {
      label: "user-selected direct Unsplash URL",
      prompt: "Det här är min valda bild https://images.unsplash.com/photo-bear-cubs",
      image: "https://images.unsplash.com/photo-bear-cubs",
      expected: "https://images.unsplash.com/photo-bear-cubs",
      searches: 0,
    },
  ])("finalizes an initial build with $label", async ({ prompt, image, expected, searches }) => {
    const fetchMock = vi.fn(async () =>
      Response.json({ results: [{ urls: { raw: "https://images.unsplash.com/photo-test-cubs" } }] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const onProgress = vi.fn();
      const generated = file(
        page.path,
        page.content.replace("</section>", `<img src="${image}" alt="Brunbjörnsungar" fetchPriority="high" /></section>`),
      );
      const outcome = await runFinalizeFastPath({
        ...params("init"),
        originalPrompt: prompt,
        contentForVersion: serializeCodeProject([generated]),
        onProgress,
      });
      const persisted = JSON.parse(outcome.filesJson) as CodeFile[];
      expect(persisted.find((item) => item.path === page.path)?.content).toContain(expected);
      expect(fetchMock).toHaveBeenCalledTimes(searches);
      expect(onProgress).toHaveBeenCalledWith("materialize_images", expect.objectContaining({
        phase: "done",
        searchHitCount: searches,
        fallbackCount: 0,
      }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(["init", "followup", "imported"] as const)("verifies the final %s project including base files and dependencies", async (mode) => {
    importedRepo.mockResolvedValue(mode === "imported");
    const outcome = await runFinalizeFastPath(params(mode));
    const persisted = JSON.parse(outcome.filesJson) as CodeFile[];
    const judged = parseCodeProject(String(runVerifierPass.mock.calls[0]?.[0])).files;
    expect(judged).toContainEqual(expect.objectContaining({ path: "lib/base.ts", content: base.content }));
    const judgedPkg = JSON.parse(judged.find((item) => item.path === "package.json")!.content);
    const persistedPkg = JSON.parse(persisted.find((item) => item.path === "package.json")!.content);
    expect(judgedPkg).toEqual(persistedPkg);
    expect(judgedPkg.dependencies.next).toBeDefined();
    if (mode === "imported") expect(judgedPkg.dependencies.next).toBe("14.2.0");
    expect(String(runVerifierPass.mock.calls[0]?.[0])).toBe(serializeProjectCandidateForVerifier(persisted));
    expect(String(runVerifierPass.mock.calls[0]?.[0])).not.toContain("fixture-private");
    expect(outcome.verifierBlockingFindings).toEqual([]);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });

  describe("H09 contact scan", () => {
    const footer = (contact: string) => file("components/site-footer.tsx",
      `export function SiteFooter(){ return <footer><a href="mailto:${contact}">${contact}</a></footer>; }`);
    // The real pass without model keys: only its deterministic checks run.
    const runScanOnly = async (run: () => ReturnType<typeof runFinalizeFastPath>) => {
      const actual = await vi.importActual<typeof import("@/lib/gen/verify/verifier-pass")>("@/lib/gen/verify/verifier-pass");
      runVerifierPass.mockImplementation(actual.runVerifierPass);
      vi.stubEnv("OPENAI_API_KEY", "");
      vi.stubEnv("ANTHROPIC_API_KEY", "");
      try {
        return await run();
      } finally {
        vi.unstubAllEnvs();
      }
    };
    const verifiedBuild = (generationMode: "init" | "followUp", originalPrompt: string) => ({
      originalPrompt,
      buildSpec: deriveBuildSpec({
        prompt: originalPrompt,
        generationMode,
        buildIntent: "website",
        resolvedScaffold: null,
        routePlan: {
          provenance: { primarySource: "prompt", sources: ["prompt"] },
          siteType: "one-page", reason: "fixture",
          routes: [{ path: "/", name: "Home", intent: "Landing page", required: true }],
        },
        preGenerationContracts: {
          contracts: { dataMode: "none", integrations: [], envVars: [] },
          unresolvedDecisions: [],
        },
      }),
      // Always verified, so the scan cannot pass by being skipped.
      finalizePath: { runDeepPath: true, reason: "high_quality_profile" } as const,
    });

    it("reports an invented contact detail in the first build", async () => {
      const outcome = await runScanOnly(() => runFinalizeFastPath({
        ...params("init"),
        ...verifiedBuild("init", "Bygg en sajt för Eriks Bygg, snickare i Uppsala."),
        contentForVersion: serializeCodeProject([page, footer("info@eriksbygg.se")]),
      }));
      expect(runVerifierPass.mock.calls[0]?.[1]).toHaveProperty("confirmedContactSources");
      expect(outcome.stepTelemetry.verifier).toMatchObject({
        contactFactFindings: [expect.objectContaining({ detail: expect.stringContaining('"info@eriksbygg.se"') })],
      });
    });

    describe("with Företagsuppgifter from the wizard (H15)", () => {
      // Saved before the build and never written into the order, so the
      // order alone does not confirm them.
      const businessFacts = {
        hours: { mode: "unspecified" as const, week: null },
        contact: {
          phone: "018-12 34 56", email: "info@eriksbygg.se", orgNumber: null,
          address: { street: "Storgatan 1", postalCode: "753 20", city: "Uppsala" },
        },
        lastSetAt: "2026-12-06T10:00:00.000Z",
      };
      const contactFooter = (extra = "") => file("components/site-footer.tsx",
        `export function SiteFooter(){ return <footer><a href="tel:018123456">018-12 34 56</a> <a href="mailto:info@eriksbygg.se">info@eriksbygg.se</a>${extra}</footer>; }`);
      const order = "Bygg en sajt för Eriks Bygg, snickare i Uppsala.";

      it("counts the customer's phone and e-mail as confirmed in the first build", async () => {
        const outcome = await runScanOnly(() => runFinalizeFastPath({
          ...params("init"),
          ...verifiedBuild("init", order),
          businessFacts,
          // No lib/business-facts.ts: the facts must count without the module.
          contentForVersion: serializeCodeProject([page, contactFooter()]),
        }));
        expect(runVerifierPass.mock.calls[0]?.[1]).toHaveProperty("confirmedContactSources");
        expect(outcome.stepTelemetry.verifier).not.toHaveProperty("contactFactFindings");
      });

      it("still reports a number that neither the order nor the Företagsuppgifter supplied", async () => {
        const outcome = await runScanOnly(() => runFinalizeFastPath({
          ...params("init"),
          ...verifiedBuild("init", order),
          businessFacts,
          contentForVersion: serializeCodeProject([page, contactFooter(' <a href="tel:0855512345">08-555 123 45</a>')]),
        }));
        const findings = (outcome.stepTelemetry.verifier?.contactFactFindings ?? []) as Array<{ detail: string }>;
        expect(findings).toHaveLength(1);
        // The scan names the first spelling in the file: the tel: target.
        expect(findings[0]?.detail).toContain('"0855512345"');
        expect(findings[0]?.detail).not.toContain("018123456");
        expect(findings[0]?.detail).not.toContain("info@eriksbygg.se");
      });
    });

    it("does not report the customer's details from an earlier turn in a follow-up", async () => {
      const followUp = params("followup");
      const outcome = await runScanOnly(() => runFinalizeFastPath({
        ...followUp,
        ...verifiedBuild("followUp", "Gör rubriken större på startsidan."),
        previousFiles: [...followUp.previousFiles!, footer("info@eriksbygg.se")],
      }));
      expect(runVerifierPass).toHaveBeenCalled();
      expect(runVerifierPass.mock.calls[0]?.[1]).not.toHaveProperty("confirmedContactSources");
      expect(outcome.stepTelemetry.verifier).not.toHaveProperty("contactFactFindings");
    });
  });

  it("reprepares an LLM repair and persists exactly its confirmed candidate without exposing env values", async () => {
    importedRepo.mockResolvedValue(true);
    runVerifierPass.mockResolvedValueOnce({
      blocking: [{ id: "semantic-fixture", detail: "lib/base.ts should say Repaired candidate." }], quality: [], llmAvailability: "completed",
    });
    runLlmRepairGate.mockImplementationOnce(async ({ content, ledger, scopeId }) => {
      expect(content).not.toContain("fixture-private");
      expect(ledger).toBeDefined();
      expect(scopeId).toBe("candidate-imported");
      return { result: { success: true, fixedContent: content.replace("A complete candidate", "Repaired candidate"), partial: false }, fixerModel: "offline" };
    });
    const outcome = await runFinalizeFastPath(params("imported"));
    const persisted = JSON.parse(outcome.filesJson) as CodeFile[];
    const confirmed = parseCodeProject(String(runVerifierPass.mock.calls[1]?.[0])).files;
    expect(String(runVerifierPass.mock.calls[1]?.[0])).toBe(serializeProjectCandidateForVerifier(persisted));
    expect(confirmed.find((item) => item.path === "lib/base.ts")?.content).toContain("Repaired candidate");
    expect(persisted.find((item) => item.path === "lib/base.ts")).toEqual(confirmed.find((item) => item.path === "lib/base.ts"));
    expect(persisted.find((item) => item.path === ".env.production")?.content).toContain("fixture-private-token");
    expect(String(runVerifierPass.mock.calls[1]?.[0])).not.toContain("fixture-private");
    expect(runVerifierPass).toHaveBeenCalledTimes(2);
    expect(importedRepo).toHaveBeenCalledTimes(1);
    expect(outcome.verifierBlockingFindings).toEqual([]);
  });

  // FOTO: a campaign first build's version carries the draft's photo files,
  // and the models in finalize see their paths only.
  describe("the campaign draft's photos", () => {
    const photos = [
      { path: "public/bilder/foto-1.webp", language: "binary", content: "base64:UklGRmhlcm8=" },
      { path: "public/bilder/foto-2.webp", language: "binary", content: "base64:UklGRm9mZmVy" },
    ];

    it("persists them in a first build, shows the verifier and its repair their paths only, and keeps them through the repair", async () => {
      const images = vi.spyOn(imagePhase, "runDeepImageMaterialization");
      const preflights = vi.spyOn(preflightPhase, "runPreflightPhase");
      runVerifierPass.mockResolvedValueOnce({
        blocking: [{ id: "semantic-fixture", detail: "lib/base.ts should say Repaired candidate." }], quality: [], llmAvailability: "completed",
      });
      runLlmRepairGate.mockImplementationOnce(async ({ content }) => {
        expect(content).not.toContain("UklGR");
        // The model echoes each photo's line with its repair: no edit of the photo.
        return { result: { success: true, fixedContent: content.replace("A complete candidate", "Repaired candidate"), partial: false }, fixerModel: "offline" };
      });
      try {
        const outcome = await runFinalizeFastPath({ ...params("init"), campaignFirstBuild: true, campaignDraftPhotos: photos });
        const persisted = JSON.parse(outcome.filesJson) as CodeFile[];
        for (const photo of photos) expect(persisted.filter((item) => item.path === photo.path)).toEqual([photo]);
        expect(persisted.find((item) => item.path === "lib/base.ts")?.content).toContain("Repaired candidate");
        expect(runVerifierPass).toHaveBeenCalledTimes(2);
        for (const [content] of runVerifierPass.mock.calls) {
          expect(String(content)).not.toContain("UklGR");
          expect(String(content)).toContain('file="public/bilder/foto-1.webp"');
        }
        expect(images.mock.calls[0]?.[0]).toMatchObject({ campaignDraftOpening: true });
        // The repair's echoed photo lines never become the candidate's photo files.
        expect(preflights).toHaveBeenCalledTimes(2);
        for (const [args] of preflights.mock.calls) expect(String(args.contentForVersion)).not.toContain(BINARY_LINE);
      } finally {
        images.mockRestore();
        preflights.mockRestore();
      }
    });

    it("shows the partial-file repair their paths only and keeps them through it", async () => {
      const sanity = vi.spyOn(projectSanity, "runProjectSanityChecks").mockReturnValueOnce({
        valid: false, unresolvedImportFallbackUsed: false,
        issues: [{ file: page.path, severity: "error", category: "code_structure_failure", message: "File excerpt instead of a complete file." }],
      });
      runLlmRepairGate.mockImplementationOnce(async ({ content, phase }) => {
        expect(phase).toBe("partial-file");
        expect(content).not.toContain("UklGR");
        // Its path, its type and its size («RIFFhero», 8 bytes).
        expect(content).toContain(`${BINARY_LINE}public/bilder/foto-1.webp: webp, 8 bytes;`);
        return { result: { success: true, fixedContent: content.replace("A complete, original candidate", "Complete repaired component"), partial: false }, fixerModel: "offline" };
      });
      try {
        const outcome = await runFinalizeFastPath({ ...params("init"), campaignFirstBuild: true, campaignDraftPhotos: photos });
        const persisted = JSON.parse(outcome.filesJson) as CodeFile[];
        expect(runLlmRepairGate).toHaveBeenCalledTimes(1);
        for (const photo of photos) expect(persisted.filter((item) => item.path === photo.path)).toEqual([photo]);
        expect(persisted.find((item) => item.path === page.path)?.content).toContain("Complete repaired component");
      } finally {
        sanity.mockRestore();
      }
    });

    // FOTO F1 (samordnarbeslut 2026-12-11): no model gets a binary file's
    // bytes, in any turn and any kind of build, and no model rewrites one.
    const imported = [
      file("public/fonts/brand.woff2", `base64:${"d09GMgABAAAAA".repeat(400)}`, "binary"),
      file("public/logo.png", `base64:${"iVBORw0KGgoAAAA".repeat(300)}`, "binary"),
    ];
    const rewriteBinaries = (content: string, binaries: readonly CodeFile[]) => serializeCodeProject(
      parseCodeProject(content).files.map((item) =>
        binaries.some(({ path }) => path === item.path) ? { ...item, content: "rewritten by the model" } : item));

    it.each([
      ["a follow-up on the campaign's site", "followup", photos],
      ["a follow-up on an imported site", "imported", imported],
    ] as const)("%s: the verifier and its repair get one line per binary file, and the files stay byte for byte", async (_name, mode, binaries) => {
      if (mode === "imported") importedRepo.mockResolvedValue(true);
      runVerifierPass.mockResolvedValueOnce({
        blocking: [{ id: "semantic-fixture", detail: "lib/base.ts should say Repaired candidate." }], quality: [], llmAvailability: "completed",
      });
      runLlmRepairGate.mockImplementationOnce(async ({ content }) => {
        expect(content).not.toContain("base64:");
        // The model answers with every file, its text on the binary files' lines too.
        return { result: { success: true, fixedContent: rewriteBinaries(content.replace("A complete candidate", "Repaired candidate"), binaries), partial: false }, fixerModel: "offline" };
      });
      const previousFiles = [...params(mode).previousFiles!, ...binaries];
      // The code generation writes text on a binary file's path as well.
      const outcome = await runFinalizeFastPath({
        ...params(mode), previousFiles,
        contentForVersion: serializeCodeProject([page, file(binaries[0]!.path, "<svg>a drawing</svg>", "svg")]),
      });
      const persisted = JSON.parse(outcome.filesJson) as CodeFile[];
      for (const binary of binaries) expect(persisted.filter((item) => item.path === binary.path)).toEqual([binary]);
      expect(persisted.find((item) => item.path === "lib/base.ts")?.content).toContain("Repaired candidate");
      expect(runVerifierPass).toHaveBeenCalledTimes(2);
      for (const [content] of runVerifierPass.mock.calls) {
        expect(String(content)).not.toContain("base64:");
        for (const binary of binaries) expect(String(content)).toContain(`${BINARY_LINE}${binary.path}: `);
      }
    });

    it("shows the repair of incomplete files one line per binary file, and its echo is no edit", async () => {
      runLlmRepairGate.mockImplementationOnce(async ({ content, phase }) => {
        expect(phase).toBe("partial-file");
        expect(content).not.toContain("base64:");
        for (const photo of photos) expect(content).toContain(`${BINARY_LINE}${photo.path}: webp, `);
        return {
          result: { success: true, fixedContent: rewriteBinaries(content.replace('"A complete candidate";', '"Repaired candidate"; }'), photos), partial: false },
          fixerModel: "offline",
        };
      });
      const outcome = await runFinalizeFastPath({
        ...params("followup"), previousFiles: [...params("followup").previousFiles!, ...photos],
        contentForVersion: serializeCodeProject([file("lib/base.ts", 'export function getTitle(){ return "A complete candidate";', "ts")]),
      });
      expect(runLlmRepairGate).toHaveBeenCalledTimes(1);
      const persisted = JSON.parse(outcome.filesJson) as CodeFile[];
      for (const photo of photos) expect(persisted.filter((item) => item.path === photo.path)).toEqual([photo]);
      // The turn changed the repaired file, not the photos.
      const changed = parseCodeProject(outcome.contentForVersion).files.map(({ path }) => path);
      expect(changed).toContain("lib/base.ts");
      for (const photo of photos) expect(changed).not.toContain(photo.path);
    });

    it("leaves a follow-up as before: no photos added, no campaign opening", async () => {
      const images = vi.spyOn(imagePhase, "runDeepImageMaterialization");
      try {
        const outcome = await runFinalizeFastPath({ ...params("followup"), campaignFirstBuild: true, campaignDraftPhotos: photos });
        expect((JSON.parse(outcome.filesJson) as CodeFile[]).some((item) => item.path.startsWith("public/bilder/"))).toBe(false);
        expect(images.mock.calls[0]?.[0]).not.toHaveProperty("campaignDraftOpening");
      } finally {
        images.mockRestore();
      }
    });
  });

  it.each(["worse", "unavailable", "new-build-blocker"] as const)(
    "keeps the previous candidate and its findings when a partial repair is %s",
    async (outcomeKind) => {
      const first = { id: "navigation-placeholder-actions", detail: "app/page.tsx links to an empty target" };
      const second = { id: "navigation-placeholder-actions", detail: "a second link has an empty target" };
      const brokenImport = { id: "import-name-collision", detail: "lib/base.ts contains a conflicting import" };
      const originalFindings = outcomeKind === "new-build-blocker"
        ? [first, second, { id: brokenImport.id, detail: "app/footer.tsx contains a different conflicting import" }]
        : [first];
      runVerifierPass
        .mockResolvedValueOnce({ blocking: originalFindings, quality: [], llmAvailability: "completed" })
        .mockResolvedValueOnce({
          blocking: outcomeKind === "worse" ? [first, brokenImport] : [brokenImport],
          quality: [],
          llmAvailability: outcomeKind === "unavailable" ? "unavailable" : "completed",
        });
      runLlmRepairGate.mockImplementationOnce(async ({ content }) => ({
        result: {
          success: false, partial: true, fixedFiles: ["lib/base.ts"], incompleteFiles: [],
          missingFiles: ["app/page.tsx"], fixedContent: content.replace("A complete candidate", "Unconfirmed repair"),
        },
        fixerModel: "offline",
      }));
      const result = await runFinalizeFastPath(params("followup"));
      const persisted = JSON.parse(result.filesJson) as CodeFile[];
      expect(String(runVerifierPass.mock.calls[1]?.[0])).toContain("Unconfirmed repair");
      expect(serializeProjectCandidateForVerifier(persisted)).toBe(runVerifierPass.mock.calls[0]?.[0]);
      expect(result.verifierBlockingFindings).toEqual(originalFindings);
      expect(result.contentForVersion).not.toContain("Unconfirmed repair");
    },
  );

  it("retains a renderable candidate when a clean semantic rerun fails the repaired preview preflight", async () => {
    const finding = { id: "semantic-fixture", detail: "lib/base.ts could improve its title" };
    runVerifierPass.mockResolvedValueOnce({ blocking: [finding], quality: [], llmAvailability: "completed" });
    runLlmRepairGate.mockImplementationOnce(async ({ content }) => ({
      result: { success: true, partial: false, fixedContent: content.replace("A complete candidate", "Unrenderable candidate") },
      fixerModel: "offline",
    }));
    const prepare = finalizePreflight.runFinalizePreflight;
    const preparation = vi.spyOn(finalizePreflight, "runFinalizePreflight").mockImplementation(async (input) => {
      const outcome = await prepare(input);
      return outcome.filesJson.includes("Unrenderable candidate")
        ? { ...outcome, previewBlockingReason: "Syntax error in repaired file" }
        : outcome;
    });
    try {
      const result = await runFinalizeFastPath(params("followup"));
      expect(result.filesJson).not.toContain("Unrenderable candidate");
      expect(result.verifierBlockingFindings).toEqual([finding]);
      expect(result.previewBlockingReason).toBeNull();
    } finally {
      preparation.mockRestore();
    }
  });

  it("keeps a guarded form in the receipt when an accepted repair changes a different file", async () => {
    const contactPage = file("app/contact/page.tsx", [
      "export default function Contact(){ return <main><h1>Contact</h1>",
      "<form><label>Email<input type='email' /></label><button>Send enquiry</button></form></main>; }",
    ].join("\n"));
    const incoming = params("followup");
    runVerifierPass.mockResolvedValueOnce({
      blocking: [{ id: "semantic-fixture", detail: "lib/base.ts should say Repaired candidate." }],
      quality: [], llmAvailability: "completed",
    });
    runLlmRepairGate.mockImplementationOnce(async ({ content }) => ({
      result: { success: true, partial: false, fixedContent: content.replace("A complete candidate", "Repaired candidate") },
      fixerModel: "offline",
    }));

    const result = await runFinalizeFastPath({
      ...incoming,
      previousFiles: [...incoming.previousFiles!, contactPage],
      contentForVersion: serializeCodeProject([file(contactPage.path,
        "export default function Contact(){ return <main><h1>Contact</h1><p>Call our team for an enquiry.</p></main>; }",
      )]),
    });
    const persisted = JSON.parse(result.filesJson) as CodeFile[];
    expect(persisted.find((entry) => entry.path === contactPage.path)?.content).toContain("<form>");
    expect(persisted.find((entry) => entry.path === "lib/base.ts")?.content).toContain("Repaired candidate");
    expect(result.rejectedStructural.map((warning) => warning.file)).toEqual([contactPage.path]);
  });

  it("invalidates the raw safe-only skip when project preparation changes the candidate", async () => {
    const outcome = await runFinalizeFastPath({
      ...params("init"),
      autoFixRisk: { safeFixCount: 1, riskyFixCount: 0, riskyFixerIds: [] },
    });
    expect(runVerifierPass).toHaveBeenCalledTimes(1);
    expect(String(runVerifierPass.mock.calls[0]?.[0])).toBe(
      serializeProjectCandidateForVerifier(JSON.parse(outcome.filesJson) as CodeFile[]),
    );
  });

  it("preserves original env bytes when partial-file repair echoes the redacted complete candidate", async () => {
    // Trigger the partial-file lane; its repair owner, merge and assembly are real.
    const sanity = vi.spyOn(projectSanity, "runProjectSanityChecks").mockReturnValueOnce({
      valid: false, unresolvedImportFallbackUsed: false,
      issues: [{ file: page.path, severity: "error", category: "code_structure_failure", message: "File excerpt instead of a complete file." }],
    });
    // An authoritative artifact created during preparation must not revert to
    // the older scaffold value when the repaired model view is parsed again.
    const preparedEnv = { ...env, content: env.content.replace("fixture-private-token", "fixture-private-prepared-token") };
    const prepare = finalizePreflight.runFinalizePreflight;
    const preparation = vi.spyOn(finalizePreflight, "runFinalizePreflight").mockImplementationOnce(async (input) => {
      const outcome = await prepare(input);
      return { ...outcome, filesJson: JSON.stringify((JSON.parse(outcome.filesJson) as CodeFile[]).map((item) =>
        item.path === env.path ? { ...item, content: preparedEnv.content } : item,
      )) };
    });
    runLlmRepairGate.mockImplementationOnce(async ({ content, phase }) => {
      expect(phase).toBe("partial-file");
      expect(content).toContain("PRIVATE_TOKEN=");
      expect(content).not.toContain("fixture-private");
      return { result: { success: true, fixedContent: content.replace("A complete, original candidate", "Complete repaired component"), partial: false }, fixerModel: "offline" };
    });
    const initScaffold = scaffold();
    try {
      const outcome = await runFinalizeFastPath({
        ...params("init"),
        resolvedScaffold: { ...initScaffold, files: [...initScaffold.files, env] },
      });
      const persisted = JSON.parse(outcome.filesJson) as CodeFile[];
      expect(runLlmRepairGate).toHaveBeenCalledTimes(1);
      expect(persisted.find((item) => item.path === env.path)?.content).toBe(preparedEnv.content);
      expect(persisted.find((item) => item.path === page.path)?.content).toContain("Complete repaired component");
      expect(String(runVerifierPass.mock.calls[0]?.[0])).not.toContain("fixture-private");
      expect(String(runVerifierPass.mock.calls[0]?.[0])).toBe(serializeProjectCandidateForVerifier(persisted));
    } finally {
      sanity.mockRestore();
      preparation.mockRestore();
    }
  });

  it("latches unknown import mode fail-closed instead of contaminating the manifest on repair", async () => {
    importedRepo.mockRejectedValueOnce(new Error("offline lookup failed"));
    const outcome = await runFinalizeFastPath(params("imported"));
    const persisted = JSON.parse(outcome.filesJson) as CodeFile[];
    expect(JSON.parse(persisted.find((item) => item.path === "package.json")!.content).dependencies.next).toBe("14.2.0");
    expect(importedRepo).toHaveBeenCalledTimes(1);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });

  it("does not reactivate a removed dossier echoed back by semantic repair", async () => {
    importedRepo.mockResolvedValue(true);
    const retired = file("components/retired.ts", "export const retired = true;", "ts");
    const removed = { id: "retired", class: "soft", capability: "retired", codeFidelity: "rewritable", files: [{ path: retired.path, role: "shared" }] } as unknown as DossierEntry;
    runVerifierPass.mockResolvedValueOnce({ blocking: [{ id: "semantic-fixture", detail: "Repair the title." }], quality: [], llmAvailability: "completed" });
    runLlmRepairGate.mockImplementationOnce(async ({ content }) => ({
      result: { success: true, fixedContent: `${content.replace("A complete candidate", "Repaired candidate")}\n\n${serializeCodeProject([retired])}`, partial: false }, fixerModel: "offline",
    }));
    const input = params("imported");
    const outcome = await runFinalizeFastPath({ ...input, previousFiles: [...input.previousFiles!, retired], removedDossiers: [removed] });
    expect((JSON.parse(outcome.filesJson) as CodeFile[]).some((item) => item.path === retired.path)).toBe(false);
    expect(String(runVerifierPass.mock.calls[1]?.[0])).not.toContain(retired.path);
    expect(outcome.verifierBlockingFindings).toEqual([]);
  });
});

// L4 PR F: the sketch build's `lib/site-effects.ts` through the whole finalize, its repairs included.
describe("the sketch build's pinned effect manifest", () => {
  const frozen = renderSiteEffectsModule(COMPILE_SKETCH);
  const pinnedFiles = [{ path: SITE_EFFECTS_PATH, content: frozen }];
  const effectsIn = (outcome: Awaited<ReturnType<typeof runFinalizeFastPath>>) =>
    (JSON.parse(outcome.filesJson) as CodeFile[]).filter((item) => item.path === SITE_EFFECTS_PATH).map((item) => item.content);

  it("persists the frozen bytes when the model omitted the file, and reports it restored", async () => {
    const outcome = await runFinalizeFastPath({ ...params("init"), pinnedFiles });
    expect(effectsIn(outcome)).toEqual([frozen]);
    expect(outcome.pinnedFiles).toEqual([expect.objectContaining({ path: SITE_EFFECTS_PATH, restored: true })]);
  });

  it("puts the frozen bytes back after a verifier repair rewrote them", async () => {
    runVerifierPass.mockResolvedValueOnce({
      blocking: [{ id: "semantic-fixture", detail: "lib/base.ts should say Repaired candidate." }], quality: [], llmAvailability: "completed",
    });
    runLlmRepairGate.mockImplementationOnce(async ({ content }) => ({
      result: { success: true, partial: false, fixedContent: content.replace("A complete candidate", "Repaired candidate")
        .replace('motion: "moderate"', 'motion: "off"') }, fixerModel: "offline",
    }));
    const outcome = await runFinalizeFastPath({ ...params("init"),
      contentForVersion: serializeCodeProject([page, file(SITE_EFFECTS_PATH, frozen, "ts")]), pinnedFiles });
    expect(runLlmRepairGate).toHaveBeenCalledTimes(1);
    // The repair saw the pinned file and rewrote it; the version still carries the frozen bytes.
    expect(String(runLlmRepairGate.mock.calls[0]![0].content)).toContain('motion: "moderate"');
    expect((JSON.parse(outcome.filesJson) as CodeFile[]).find((item) => item.path === "lib/base.ts")?.content).toContain("Repaired candidate");
    expect(effectsIn(outcome)).toEqual([frozen]);
    expect(outcome.pinnedFiles).toEqual([expect.objectContaining({ path: SITE_EFFECTS_PATH, restored: true })]);
  });

  it("pins nothing outside a sketch build", async () => {
    const outcome = await runFinalizeFastPath(params("init"));
    expect(effectsIn(outcome)).toEqual([]);
    expect(outcome.pinnedFiles).toBeUndefined();
  });
});
