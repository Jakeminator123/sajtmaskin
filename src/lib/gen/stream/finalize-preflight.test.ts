import { beforeEach, describe, expect, it, vi } from "vitest";

const runAutoFix = vi.hoisted(() => vi.fn());
const buildPreviewHtml = vi.hoisted(() => vi.fn());
const buildCompleteProject = vi.hoisted(() => vi.fn());
const repairGeneratedFiles = vi.hoisted(() => vi.fn());
const runProjectSanityChecks = vi.hoisted(() => vi.fn());
const parseFilesFromContent = vi.hoisted(() => vi.fn());
const validateGeneratedCode = vi.hoisted(() => vi.fn());
const runLlmFixer = vi.hoisted(() => vi.fn());
const runLlmRepairGate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/gen/autofix/pipeline", () => ({
  runAutoFix,
}));

vi.mock("@/lib/gen/preview/build-preview-document", () => ({
  buildPreviewHtml,
}));

vi.mock("@/lib/gen/export/project-scaffold", () => ({
  buildCompleteProject,
}));

vi.mock("@/lib/gen/autofix/repair-generated-files", () => ({
  repairGeneratedFiles,
}));

vi.mock("@/lib/gen/validation/project-sanity", () => ({
  runProjectSanityChecks,
}));

vi.mock("@/lib/gen/version-manager", () => ({
  parseFilesFromContent,
}));

vi.mock("@/lib/gen/retry/validate-syntax", () => ({
  validateGeneratedCode,
}));

vi.mock("@/lib/gen/autofix/llm-fixer", () => ({
  runLlmFixer,
}));

vi.mock("@/lib/gen/autofix/llm-repair-gate", () => ({
  runLlmRepairGate,
  RepairLedger: class {
    begin() {
      return { allowed: true, record: { key: "test-ledger-key" } };
    }
    complete() {}
    markError() {}
    clear() {}
  },
}));

vi.mock("@/lib/gen/post-process/image-materializer", () => ({
  materializeImages: vi.fn(),
}));

vi.mock("@/lib/gen/export/project-scaffold-ui-reader", () => ({
  collectRequiredUiComponents: vi.fn().mockReturnValue([]),
}));

vi.mock("@/lib/logging/dev-log", () => ({
  devLogAppend: vi.fn(),
}));

import { runFinalizePreflight } from "./finalize-preflight";
import { parseCodeProject, serializeCodeProject, type CodeFile } from "@/lib/gen/parser";
import { nonTextFileView } from "@/lib/gen/context/file-context-builder";
import { quickDraftPhotos } from "@/lib/kostnadsfri/quick-builder-files";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";

/** The café photo draft's two photographs, as the campaign's first build carries them. */
const CAFE_PHOTOS: CodeFile[] = quickDraftPhotos(prepareQuickSite({
  companyName: "A&M Café AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk.",
})!).map(({ file }) => file);

/** Characters of the photos' base64 found in `text`, counted in blocks of 64. */
function photoBase64CharsIn(text: string): number {
  let found = 0;
  for (const photo of CAFE_PHOTOS) {
    const base64 = photo.content.slice("base64:".length);
    for (let at = 0; at + 64 <= base64.length; at += 64) if (text.includes(base64.slice(at, at + 64))) found += 64;
  }
  return found;
}

/** A spelled repair: every file as the gate showed it, these paths answered with this text. */
function answerOn(content: string, answers: Record<string, string>, added: CodeFile[] = []): string {
  const files = parseCodeProject(content).files.map((file) =>
    file.path in answers ? { ...file, content: answers[file.path]! } : file);
  return serializeCodeProject([...files, ...added]);
}

/**
 * Plan 11 / open-question #5: the new home-route hard gate (>200 chars
 * rendered) is intentionally above tiny placeholders. Existing tests
 * that just verify preflight wiring use this richer fixture so the
 * gate does not fire as a side effect of unrelated assertions.
 */
const RICH_PAGE_CONTENT = `
import { Hero } from "@/components/hero";
import { Features } from "@/components/features";

export default function Page() {
  return (
    <main>
      <Hero
        title="Welcome to Acme"
        subtitle="We build delightful tools for delightful teams."
      />
      <section>
        <h2>Why teams pick Acme</h2>
        <p>
          Modern infrastructure, careful onboarding, and a support team
          that actually picks up the phone. We pair every plan with a
          dedicated success manager so you are never on your own.
        </p>
      </section>
      <Features
        items={[
          { title: "Scalable", body: "From two-person beta to global rollout." },
          { title: "Reliable", body: "99.99% uptime backed by a real SLA." },
          { title: "Friendly", body: "Docs, examples, and humans available." },
        ]}
      />
    </main>
  );
}
`.trim();

/** A filled link whose token pair (`primary` / `primary-foreground`) is unreadable. */
const CTA_BUTTON = `export function Cta() {
  return <a href="/boka" className="bg-primary text-primary-foreground px-4">Boka</a>;
}
`;

describe("runFinalizePreflight", () => {
  function withMinimalBaseline(files: unknown): unknown {
    const arr = Array.isArray(files) ? [...files] : [];
    const typed = arr as Array<{ path: string; content: string; language?: string }>;
    const paths = new Set(typed.map((file) => file.path));
    const appRoot = typed.some(({ path }) => path.startsWith("src/app/")) &&
      !typed.some(({ path }) => path.startsWith("app/")) ? "src/app" : "app";

    if (!paths.has("package.json")) {
      typed.push({
        path: "package.json",
        content: JSON.stringify(
          {
            dependencies: {
              next: "16.2.3",
              react: "19.2.4",
              "react-dom": "19.2.4",
            },
            devDependencies: {
              typescript: "5.9.3",
            },
            scripts: {
              dev: "next dev",
              build: "next build",
            },
          },
          null,
          2,
        ),
        language: "json",
      });
    }

    if (!paths.has("app/layout.tsx") && !paths.has("src/app/layout.tsx")) {
      typed.push({
        path: `${appRoot}/layout.tsx`,
        content:
          "export default function RootLayout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }",
        language: "tsx",
      });
    }

    if (!paths.has("app/globals.css") && !paths.has("src/app/globals.css")) {
      typed.push({
        path: `${appRoot}/globals.css`,
        content: "@theme inline { --color-background: 0 0% 100%; }",
        language: "css",
      });
    }

    if (!paths.has("next-env.d.ts")) {
      typed.push({
        path: "next-env.d.ts",
        content: '/// <reference types="next" />\n/// <reference types="next/image-types/global" />\n',
        language: "ts",
      });
    }

    return typed;
  }

  beforeEach(() => {
    runAutoFix.mockReset();
    buildPreviewHtml.mockReset();
    buildCompleteProject.mockReset();
    repairGeneratedFiles.mockReset();
    runProjectSanityChecks.mockReset();
    parseFilesFromContent.mockReset();
    validateGeneratedCode.mockReset();
    runLlmFixer.mockReset();
    runLlmRepairGate.mockReset();

    repairGeneratedFiles.mockImplementation((files: unknown) => ({ files, fixes: [] }));
    buildCompleteProject.mockImplementation((files: unknown) => withMinimalBaseline(files));
    runProjectSanityChecks.mockReturnValue({ valid: true, issues: [] });
    validateGeneratedCode.mockResolvedValue({ valid: true, errors: [] });
    runLlmFixer.mockResolvedValue({ success: false });
    runLlmRepairGate.mockResolvedValue({ result: { success: false }, fixerModel: "gpt-5.4" });
    runAutoFix.mockResolvedValue({ fixedContent: "", fixes: [], warnings: [], dependencies: [] });
  });

  it("saves the mobile photo rule in the same CSS as preview and skips imported projects", async () => {
    const source = `export default function Page(){return <main><section data-sajtmaskin-hero>
      <h1>Konferensrum</h1><figure data-stock-photo-frame className="relative aspect-[4/5]">
      <img data-sajtmaskin-hero-media src="/room.jpg" alt="Rum" className="absolute object-cover" /></figure>
      </section><section><p>${"Välkommen till vår lokal. ".repeat(15)}</p></section></main>}`;
    buildPreviewHtml.mockReturnValue("<html>preview</html>");
    for (const [importedRepoMode, ownCss] of [[false, true], [false, false], [true, true]]) {
      const result = await runFinalizePreflight({
        chatId: "chat-photo", model: "test", importedRepoMode,
        filesJson: JSON.stringify([
          { path: "app/page.tsx", content: source, language: "tsx" },
          ...(ownCss ? [{ path: "app/globals.css", content: "body { margin: 0 }", language: "css" }] : []),
        ]),
      });
      const css = result.finalizedFilesForPreview.find(file => file.path === "app/globals.css")!;
      expect(css.content.includes("sajtmaskin:mobile-hero-photo")).toBe(!importedRepoMode);
      expect(JSON.parse(result.filesJson)).toContainEqual(expect.objectContaining({ path: css.path, content: css.content }));
    }
  });

  it("persists and previews the same stacked hero when the build spec carries a customer choice", async () => {
    const source = `export default function Page() {
      return <main>
        <section data-sajtmaskin-hero>
          <div className="grid lg:grid-cols-2">
            <h1>Välkommen till vårt kvarterskafé</h1>
            <video data-sajtmaskin-hero-media src="https://example.test/cafe.mp4" controls />
          </div>
        </section>
        <section><h2>Från disken</h2><p>${"Kardemummabullar och kaffe. ".repeat(12)}</p></section>
      </main>
    }`;
    buildPreviewHtml.mockReturnValue("<html>preview</html>");
    const result = await runFinalizePreflight({
      chatId: "chat-hero",
      model: "test",
      filesJson: JSON.stringify([{ path: "app/page.tsx", content: source, language: "tsx" }]),
      buildSpec: {
        initBuildChoices: {
          heroChoice: { kind: "video", placement: "before-title", url: "https://example.test/cafe.mp4" },
        },
      } as NonNullable<Parameters<typeof runFinalizePreflight>[0]["buildSpec"]>,
    });
    const home = result.finalizedFilesForPreview.find(file => file.path === "app/page.tsx")!.content;
    expect(home).toContain('className="grid lg:grid-cols-1"');
    expect(home.indexOf("<video")).toBeLessThan(home.indexOf("<h1"));
    expect(JSON.parse(result.filesJson)).toContainEqual(expect.objectContaining({ path: "app/page.tsx", content: home }));
    expect(result.postMergeFixes).toContainEqual(expect.objectContaining({ fixer: "selected-hero-placement", file: "app/page.tsx" }));
  });

  it("threads project env scope and selected dependencies into scaffold completion", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const projectEnvLocalOptions = {
      lifecycleStage: "design" as const,
      selectedDossierEnvKeys: ["STRIPE_SECRET_KEY"],
    };
    const selectedDossierDependencies = { stripe: "^20" };

    await runFinalizePreflight({
      chatId: "chat_env_scope",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        {
          path: "src/app/page.tsx",
          content: RICH_PAGE_CONTENT,
          language: "tsx",
        },
      ]),
      projectEnvLocalOptions,
      selectedDossierDependencies,
    });

    expect(buildCompleteProject).toHaveBeenCalledWith(
      expect.any(Array),
      expect.any(Array),
      projectEnvLocalOptions,
      selectedDossierDependencies,
    );
  });

  it("marks preview as blocked when no renderable page can be built", async () => {
    buildPreviewHtml.mockReturnValue(null);

    const result = await runFinalizePreflight({
      chatId: "chat_1",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        {
          path: "src/app/page.tsx",
          content: RICH_PAGE_CONTENT,
          language: "tsx",
        },
      ]),
    });

    expect(result.previewBlockingReason).toBe(
      "Automatic preflight could not build a renderable own-engine preview entrypoint.",
    );
    expect(result.preflightIssues).toContainEqual({
      file: "preview",
      severity: "error",
      message: "Automatic preflight could not build a renderable own-engine preview entrypoint.",
      category: "shim_preview_failure",
    });
    expect(result.previewStart.canStartPreview).toBe(true);
    expect(result.previewStart.primaryPreviewTarget).toBe("preview");
  });

  it("preserves the thrown preview preparation error in the blocking reason", async () => {
    buildPreviewHtml.mockImplementation(() => {
      throw new Error("kaboom");
    });

    const result = await runFinalizePreflight({
      chatId: "chat_1",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        {
          path: "src/app/page.tsx",
          content: RICH_PAGE_CONTENT,
          language: "tsx",
        },
      ]),
    });

    expect(result.previewBlockingReason).toBe(
      "Automatic preflight failed while preparing preview: kaboom",
    );
    expect(result.preflightIssues).toContainEqual({
      file: "preview",
      severity: "error",
      message: "Automatic preflight failed while preparing preview: kaboom",
      category: "shim_preview_failure",
    });
    expect(result.previewStart.canStartPreview).toBe(true);
  });

  it("sets a preview blocking reason when project sanity reports critical code issues", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    runProjectSanityChecks.mockReturnValue({
      valid: false,
      issues: [
        {
          file: "src/app/page.tsx",
          severity: "error",
          message: "Missing required export",
        },
      ],
    });

    const result = await runFinalizePreflight({
      chatId: "chat_1",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        {
          path: "src/app/page.tsx",
          content: RICH_PAGE_CONTENT,
          language: "tsx",
        },
      ]),
    });

    expect(result.previewBlockingReason).toBe(
      "Automatic preflight blocked preview: src/app/page.tsx: Missing required export",
    );
    expect(result.preflightIssues).toContainEqual({
      file: "src/app/page.tsx",
      severity: "error",
      message: "Missing required export",
      category: "code_structure_failure",
    });
    expect(result.previewStart.canStartPreview).toBe(false);
    expect(result.previewStart.primaryPreviewTarget).toBe("none");
  });

  it("sets a preview blocking reason for merged syntax errors", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    validateGeneratedCode
      .mockResolvedValueOnce({
        valid: false,
        errors: [
          {
            file: "components/flying-can-scene.tsx",
            line: 24,
            column: 0,
            message: 'Unexpected "}"',
          },
        ],
      })
      .mockResolvedValueOnce({
        valid: false,
        errors: [
          {
            file: "components/flying-can-scene.tsx",
            line: 24,
            column: 0,
            message: 'Unexpected "}"',
          },
        ],
      });

    const result = await runFinalizePreflight({
      chatId: "chat_syntax",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        {
          path: "app/page.tsx",
          content: RICH_PAGE_CONTENT,
          language: "tsx",
        },
        {
          path: "components/flying-can-scene.tsx",
          content: "export function FlyingCanScene() {\n  return <div />;\n}\n}",
          language: "tsx",
        },
      ]),
    });

    expect(result.previewBlockingReason).toBe(
      'Automatic preflight blocked preview: components/flying-can-scene.tsx: Merged syntax error line 24:0 — Unexpected "}"',
    );
    expect(result.previewStart.canStartPreview).toBe(false);
  });

  it("threads importedRepoMode into merged-syntax runAutoFix as verbatimRepo", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    validateGeneratedCode
      .mockResolvedValueOnce({
        valid: false,
        errors: [
          {
            file: "components/flying-can-scene.tsx",
            line: 24,
            column: 0,
            message: 'Unexpected "}"',
          },
        ],
      })
      .mockResolvedValueOnce({
        valid: false,
        errors: [
          {
            file: "components/flying-can-scene.tsx",
            line: 24,
            column: 0,
            message: 'Unexpected "}"',
          },
        ],
      });
    const mergedContent = serializeCodeProject([
      { path: "app/page.tsx", content: RICH_PAGE_CONTENT, language: "tsx" },
      {
        path: "components/flying-can-scene.tsx",
        content: "export function FlyingCanScene() {\n  return <div />;\n}\n}",
        language: "tsx",
      },
    ]);
    runAutoFix.mockResolvedValueOnce({
      fixedContent: mergedContent,
      fixes: [],
      warnings: [],
      dependencies: [],
    });

    await runFinalizePreflight({
      chatId: "chat_imported_merged_syntax",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        { path: "app/page.tsx", content: RICH_PAGE_CONTENT, language: "tsx" },
        {
          path: "components/flying-can-scene.tsx",
          content: "export function FlyingCanScene() {\n  return <div />;\n}\n}",
          language: "tsx",
        },
      ]),
      importedRepoMode: true,
    });

    expect(runAutoFix).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ verbatimRepo: true }),
    );
  });

  it("escalates merged syntax to LLM once when mechanical pass is a no-op", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const repairedContent = serializeCodeProject([
      {
        path: "app/page.tsx",
        content: RICH_PAGE_CONTENT,
        language: "tsx",
      },
      {
        path: "components/flying-can-scene.tsx",
        content: "export function FlyingCanScene() {\n  return <div />;\n}\n",
        language: "tsx",
      },
    ]);
    validateGeneratedCode
      .mockResolvedValueOnce({
        valid: false,
        errors: [
          {
            file: "components/flying-can-scene.tsx",
            line: 24,
            column: 0,
            message: 'Unexpected "}"',
          },
        ],
      })
      .mockResolvedValueOnce({
        valid: false,
        errors: [
          {
            file: "components/flying-can-scene.tsx",
            line: 24,
            column: 0,
            message: 'Unexpected "}"',
          },
        ],
      })
      .mockResolvedValueOnce({ valid: true, errors: [] });
    runAutoFix.mockResolvedValueOnce({
      fixedContent: "invalid merged content",
      fixes: [],
      warnings: [],
      dependencies: [],
    });
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        success: true,
        partial: false,
        fixedContent: repairedContent,
      },
      fixerModel: "gpt-5.4",
    });

    const result = await runFinalizePreflight({
      chatId: "chat_merge_escalation",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        {
          path: "app/page.tsx",
          content: RICH_PAGE_CONTENT,
          language: "tsx",
        },
        {
          path: "components/flying-can-scene.tsx",
          content: "export function FlyingCanScene() {\n  return <div />;\n}\n}",
          language: "tsx",
        },
      ]),
    });

    expect(runLlmRepairGate).toHaveBeenCalledTimes(1);
    expect(result.previewBlockingReason).toBeNull();
    expect(result.previewStart.canStartPreview).toBe(true);
  });

  it("preserves explicit sanity categories instead of falling back to message heuristics", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    runProjectSanityChecks.mockReturnValue({
      valid: false,
      issues: [
        {
          file: "package.json",
          severity: "error",
          message: "Install validation failed",
          category: "dependency_install_failure",
        },
      ],
    });

    const result = await runFinalizePreflight({
      chatId: "chat_1",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        {
          path: "src/app/page.tsx",
          content: "export default function Page() { return <div>Hello</div>; }",
          language: "tsx",
        },
      ]),
    });

    expect(result.preflightIssues).toContainEqual({
      file: "package.json",
      severity: "error",
      message: "Install validation failed",
      category: "dependency_install_failure",
    });
    expect(result.previewStart.canStartPreview).toBe(false);
    expect(result.previewStart.hasCriticalInstallRisk).toBe(true);
  });

  it.each([
    ["src/app/page.tsx", "src/app/about/page.tsx"],
    ["src/app/page.jsx", "src/app/about/page.jsx"],
  ])("backfills a missing deferred route beside %s in the project language", async (homePath, shellPath) => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");

    const result = await runFinalizePreflight({
      chatId: "chat_1",
      model: "gpt-5.4",
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "page-addition",
        scaffoldId: "ecommerce",
        routePlanSummary: "prompt:brochure:/,/about",
        stylePack: "commerce",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["ecommerce"],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 28_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
        routeRealization: {
          mode: "primary-full-with-shells",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: ["/about"],
        },
      },
      routePlan: {
        provenance: { primarySource: "prompt", sources: ["prompt"] },
        siteType: "brochure",
        reason: "test",
        routes: [
          { path: "/", name: "Home", intent: "Primary landing page", required: true },
          { path: "/about", name: "About", intent: "Tell the company story", required: false },
        ],
      },
      filesJson: JSON.stringify([
        {
          path: homePath,
          content: "export default function Page() { return <div>Hello</div>; }",
          language: homePath.split(".").at(-1),
        },
      ]),
    });

    const finalFiles = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    expect(finalFiles.filter((file) => /\/about\/page\./.test(file.path)).map(({ path }) => path)).toEqual([shellPath]);
    expect(
      finalFiles.find((file) => file.path === shellPath)?.content,
    ).toContain("Skapa sida");
    expect(result.preflightIssues.some((issue) => issue.message.includes("/about"))).toBe(false);
  });

  it.each(["js", "jsx", "ts", "tsx"])("keeps a real deferred-route %s file on its existing path", async (extension) => {
    // P7 (fix/autofix-fidelity-guards): when the model already emitted a real,
    // content-rich page for a deferred route, the shell pass must preserve it
    // verbatim instead of silently replacing it with a generic placeholder.
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");

    const realAbout = [
      'import { TeamGrid } from "@/components/team-grid";',
      "export default function AboutPage() {",
      "  return (",
      "    <main>",
      "      <h1>Om oss på Acme</h1>",
      "      <p>Vi är ett litet team som bygger verktyg för svenska företag sedan 2018, med fokus på kvalitet och nära support.</p>",
      "      <TeamGrid />",
      "    </main>",
      "  );",
      "}",
    ].join("\n");

    const result = await runFinalizePreflight({
      chatId: "chat_1",
      model: "gpt-5.4",
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "page-addition",
        scaffoldId: "ecommerce",
        routePlanSummary: "prompt:brochure:/,/about",
        stylePack: "commerce",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["ecommerce"],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 28_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
        routeRealization: {
          mode: "primary-full-with-shells",
          primaryRoutePath: "/",
          fullRoutePaths: ["/"],
          shellRoutePaths: ["/about"],
        },
      },
      routePlan: {
        provenance: { primarySource: "prompt", sources: ["prompt"] },
        siteType: "brochure",
        reason: "test",
        routes: [
          { path: "/", name: "Home", intent: "Primary landing page", required: true },
          { path: "/about", name: "About", intent: "Tell the company story", required: false },
        ],
      },
      filesJson: JSON.stringify([
        {
          path: "src/app/page.tsx",
          content: RICH_PAGE_CONTENT,
          language: "tsx",
        },
        {
          path: `src/app/(public)/about/page.${extension}`,
          content: realAbout,
          language: extension,
        },
      ]),
    });

    const finalFiles = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    const aboutFiles = finalFiles.filter((file) => /\/about\/page\./.test(file.path));
    expect(aboutFiles).toHaveLength(1);
    const [about] = aboutFiles;
    expect(about?.path).toBe(`src/app/(public)/about/page.${extension}`);
    expect(about?.content).toContain("Om oss på Acme");
    expect(about?.content).not.toContain("Skapa sida");
  });

  // Plan 11 / open-question #5 regression suite ──────────────────────────
  // Three regression tests that pin the new home-route hard gate +
  // count-parity invariant in `finalize-preflight.ts`.

  it("plan-11 bug 1: blocks persist when the LLM omits app/page.tsx entirely", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    // Override `withMinimalBaseline` for this test so the assembled
    // project does NOT contain a home route — emulating the Run A / B
    // failure where LLM_ONLY_PATHS stripped the scaffold default and
    // the LLM never emitted a replacement.
    buildCompleteProject.mockImplementation((files: unknown) => {
      const arr = Array.isArray(files) ? [...files] : [];
      const typed = arr as Array<{ path: string; content: string; language?: string }>;
      const filtered = typed.filter(
        (f) => f.path !== "app/page.tsx" && f.path !== "src/app/page.tsx",
      );
      // Add minimal baseline (package.json/layout/css) so only page.tsx is missing.
      filtered.push({
        path: "package.json",
        content: JSON.stringify({
          dependencies: { next: "16.2.3", react: "19.2.4", "react-dom": "19.2.4" },
        }),
        language: "json",
      });
      filtered.push({
        path: "app/layout.tsx",
        content:
          "export default function RootLayout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }",
        language: "tsx",
      });
      return filtered;
    });

    const result = await runFinalizePreflight({
      chatId: "chat_missing_home",
      model: "gpt-5.4",
      // Pass at least one unrelated file so the JSON parses cleanly.
      filesJson: JSON.stringify([
        {
          path: "app/about/page.tsx",
          content: RICH_PAGE_CONTENT,
          language: "tsx",
        },
      ]),
    });

    const homeIssue = result.preflightIssues.find(
      (i) => i.file === "app/page.tsx" && i.severity === "error",
    );
    expect(homeIssue).toBeDefined();
    expect(homeIssue?.message).toMatch(/Required home route is missing/);
    expect(result.previewStart.canStartPreview).toBe(false);
    expect(result.previewStart.hasCriticalCodeFailure).toBe(true);
  });

  it.each([
    "app/page.js", "app/page.jsx", "app/page.ts", "app/page.tsx",
    "src/app/page.js", "src/app/page.jsx", "src/app/page.ts", "src/app/page.tsx",
    "app/(publik)/page.jsx", "src/app/(publik)/(index)/page.js",
  ])("keeps the existing %s without requesting a second home page", async (path) => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const root = path.slice(0, path.lastIndexOf("/"));
    const page = {
      path,
      content: path.endsWith(".ts")
        ? `import { createElement as h } from "react";
          export default function Page() {
            return h("main", null, h("h1", null, "Kajateljén"),
              h("p", null, "${"En sommarkväll vid kajen, med utsikt över hamnen. ".repeat(5)}"),
              h("section", null, h("h2", null, "Kontakt"),
                h("a", { href: "tel:+12025550147" }, "Telefon"),
                h("a", { href: "mailto:atelje@example.org" }, "Mejl")));
          }`
        : RICH_PAGE_CONTENT.replace(
        "</main>",
        '<section><h2>Kontakt</h2><a href="tel:+12025550147">Telefon</a><a href="mailto:atelje@example.org">Mejl</a></section></main>',
      ),
      language: path.split(".").at(-1),
    };
    const previousFiles = [
      { ...page, content: page.content.replace("mailto:atelje@example.org", "mailto:gamla@example.org") },
      { path: root + "/layout.jsx", content: "export default function Layout({ children }) { return <html><body>{children}</body></html>; }", language: "jsx" },
      { path: root + "/kontakt/page.jsx", content: "export default function Contact() { return <main>Kontakt</main>; }", language: "jsx" },
      { path: "package.json", content: '{"dependencies":{"next":"16.2.3","react":"19.2.4","react-dom":"19.2.4"}}', language: "json" },
    ];
    const files = [page, ...previousFiles.slice(1)];
    const result = await runFinalizePreflight({
      chatId: "imported-contact-edit",
      model: "test",
      importedRepoMode: true,
      previousFiles,
      filesJson: JSON.stringify(files),
    });

    expect(runLlmRepairGate).not.toHaveBeenCalled();
    expect(runAutoFix).not.toHaveBeenCalled();
    expect(JSON.parse(result.filesJson)).toEqual(files);
    expect(result.preflightIssues.some((issue) => issue.category === "code_structure_failure")).toBe(false);
  });

  it("drops a newly emitted identical home alias without deleting an existing or distinct file", async () => {
    const existing = { path: "app/page.jsx", content: RICH_PAGE_CONTENT, language: "jsx" };
    const updated = { ...existing, content: RICH_PAGE_CONTENT.replace("Acme", "Kajateljén") };
    const oldAlias = { ...existing, path: "app/page.ts", language: "ts" };
    const newAlias = { ...updated, path: "app/page.tsx", language: "tsx" };
    const distinct = { ...updated, path: "app/page.js", content: RICH_PAGE_CONTENT + "\n// Distinct code", language: "js" };
    const run = (files: typeof existing[], previousFiles: typeof existing[]) => runFinalizePreflight({
      chatId: "imported-home-alias",
      model: "test",
      importedRepoMode: true,
      previousFiles,
      filesJson: JSON.stringify(files),
    });

    const cleaned = await run([updated, newAlias, distinct], [existing]);
    expect(JSON.parse(cleaned.filesJson)).toEqual([updated, distinct]);
    expect(cleaned.previewStart.canStartPreview).toBe(false);
    expect(cleaned.preflightIssues).toContainEqual(expect.objectContaining({
      message: expect.stringContaining("Multiple files define the home route /"),
    }));
    const preserved = await run([updated, oldAlias], [existing, oldAlias]);
    expect(JSON.parse(preserved.filesJson)).toEqual([updated, oldAlias]);
    expect(runLlmRepairGate).not.toHaveBeenCalled();
  });

  it("keeps the original JavaScript home when recovery returns TypeScript syntax", async () => {
    const existing = { path: "src/app/page.js", content: "export default function Page() { return <main />; }", language: "js" };
    const invalid = { ...existing, content: RICH_PAGE_CONTENT.replace("function Page()", "function Page(): React.ReactNode") };
    validateGeneratedCode.mockResolvedValueOnce({ valid: true, errors: [] });
    validateGeneratedCode.mockResolvedValueOnce({
      valid: false,
      errors: [{ file: existing.path, line: 1, column: 10, message: "Expected JavaScript" }],
    });
    runLlmRepairGate.mockResolvedValueOnce({
      result: { success: true, fixedContent: serializeCodeProject([invalid]) },
    });
    const result = await runFinalizePreflight({
      chatId: "wrong-language-home-recovery",
      model: "test",
      importedRepoMode: true,
      filesJson: JSON.stringify([existing]),
    });

    expect(runLlmRepairGate).toHaveBeenCalledWith(
      expect.objectContaining({ requiredFiles: ["src/app/page.js"] }),
    );
    expect(JSON.parse(result.filesJson)).toEqual([existing]);
    expect(result.preflightIssues).toContainEqual(
      expect.objectContaining({ file: existing.path, message: expect.stringContaining("syntax error") }),
    );
    expect(result.previewStart.canStartPreview).toBe(false);
  });

  it("P2: recovers a missing app/page.tsx with a targeted home-route repair", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    buildCompleteProject.mockImplementation((files: unknown) => withMinimalBaseline(files));

    const recoveredHome = RICH_PAGE_CONTENT.replace("Welcome to Acme", "Welcome to Cartwell");
    runLlmRepairGate.mockResolvedValueOnce({
      result: {
        success: true,
        partial: false,
        fixedContent: serializeCodeProject([
          {
            path: "app/products/page.tsx",
            content: "export default function Products() { return <main>Products</main>; }",
            language: "tsx",
          },
          {
            path: "app/page.tsx",
            content: recoveredHome,
            language: "tsx",
          },
        ]),
        fixedFiles: ["app/page.tsx"],
        missingFiles: [],
        incompleteFiles: [],
      },
      fixerModel: "gpt-5.4",
    });

    const result = await runFinalizePreflight({
      chatId: "chat_p2_ecommerce_missing_home",
      model: "gpt-5.4",
      originalPrompt: "Build an ecommerce storefront for Cartwell",
      buildSpec: {
        buildIntent: "website",
        generationMode: "init",
        changeScope: "page-addition",
        scaffoldId: "ecommerce",
        routePlanSummary: "prompt:storefront:/,/products",
        stylePack: "commerce",
        qualityTarget: "standard",
        stage: "design",
        verificationPolicy: "standard",
        contextPolicy: "normal",
        referenceCategories: ["ecommerce"],
        forbiddenPatterns: [],
        tokenBudgets: {
          scaffoldChars: 28_000,
          refsChars: 24_000,
          systemContextChars: 96_000,
        },
      },
      routePlan: {
        provenance: { primarySource: "prompt", sources: ["prompt"] },
        siteType: "brochure",
        reason: "test",
        routes: [
          { path: "/", name: "Home", intent: "Storefront landing page", required: true },
          { path: "/products", name: "Products", intent: "Product catalog", required: false },
        ],
      },
      filesJson: JSON.stringify([
        {
          path: "app/products/page.tsx",
          content: "export default function Products() { return <main>Products</main>; }",
          language: "tsx",
        },
      ]),
    });

    const persisted = JSON.parse(result.filesJson) as Array<{ path: string; content: string }>;
    expect(runLlmRepairGate).toHaveBeenCalledWith(
      expect.objectContaining({
        chatId: "chat_p2_ecommerce_missing_home",
        requiredFiles: ["app/page.tsx"],
      }),
    );
    expect(persisted.find((file) => file.path === "app/page.tsx")?.content).toContain(
      "Welcome to Cartwell",
    );
    expect(
      result.preflightIssues.some((issue) => /Required home route is missing/i.test(issue.message)),
    ).toBe(false);
    expect(result.previewStart.canStartPreview).toBe(true);
  });

  // FOTO N1: the two whole-project repairs here used to get the photos' base64
  // and to take the model's text on a photo's path as the photo.
  describe("binary files in the whole-project repairs (FOTO N1)", () => {
    const photoText = "export default function NotAPhoto() { return null; }";

    it("merged syntax: the fixer sees one line per photo, and the photos keep their bytes", async () => {
      buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
      const scene = "components/scene.tsx";
      const brokenError = { file: scene, line: 3, column: 0, message: 'Unexpected "}"' };
      validateGeneratedCode
        .mockResolvedValueOnce({ valid: false, errors: [brokenError] })
        .mockResolvedValueOnce({ valid: false, errors: [brokenError] })
        .mockResolvedValueOnce({ valid: true, errors: [] });
      runAutoFix.mockImplementationOnce(async (content: string) => ({
        fixedContent: content, fixes: [], warnings: [], dependencies: [],
      }));
      let gateContent = "";
      runLlmRepairGate.mockImplementationOnce(async ({ content }: { content: string }) => {
        gateContent = content;
        return {
          result: {
            success: true,
            partial: false,
            fixedContent: answerOn(content, {
              [scene]: "export function Scene() {\n  return <div />;\n}\n",
              [CAFE_PHOTOS[0]!.path]: photoText,
            }),
          },
          fixerModel: "gpt-5.4",
        };
      });

      const result = await runFinalizePreflight({
        chatId: "foto-n1-merged-syntax",
        model: "gpt-5.4",
        filesJson: JSON.stringify([
          { path: "app/page.tsx", content: RICH_PAGE_CONTENT, language: "tsx" },
          { path: scene, content: "export function Scene() {\n  return <div />;\n}\n}", language: "tsx" },
          ...CAFE_PHOTOS,
        ]),
      });

      expect(runLlmRepairGate).toHaveBeenCalledTimes(1);
      expect(photoBase64CharsIn(gateContent)).toBe(0);
      expect(gateContent).not.toContain("base64:");
      for (const photo of CAFE_PHOTOS) expect(gateContent).toContain(nonTextFileView(photo));
      const persisted = JSON.parse(result.filesJson) as CodeFile[];
      for (const photo of CAFE_PHOTOS) {
        expect(persisted.filter((file) => file.path === photo.path)).toEqual([photo]);
      }
      expect(persisted.find((file) => file.path === scene)?.content).not.toMatch(/\}\s*\}\s*$/);
    });

    it("home route: the fixer sees one line per photo, and the photos keep their bytes", async () => {
      buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
      let gateContent = "";
      let gateErrors: string[] = [];
      runLlmRepairGate.mockImplementationOnce(async ({ content, errors }: { content: string; errors: string[] }) => {
        gateContent = content;
        gateErrors = errors;
        return {
          result: {
            success: true,
            partial: false,
            fixedContent: answerOn(content, { [CAFE_PHOTOS[1]!.path]: photoText }, [
              { path: "app/page.tsx", content: RICH_PAGE_CONTENT, language: "tsx" },
            ]),
            fixedFiles: ["app/page.tsx", CAFE_PHOTOS[1]!.path],
            missingFiles: [],
            incompleteFiles: [],
          },
          fixerModel: "gpt-5.4",
        };
      });

      const result = await runFinalizePreflight({
        chatId: "foto-n1-home-route",
        model: "gpt-5.4",
        filesJson: JSON.stringify([
          { path: "app/meny/page.tsx", content: "export default function Meny() { return <main>Meny</main>; }", language: "tsx" },
          ...CAFE_PHOTOS,
        ]),
      });

      expect(runLlmRepairGate).toHaveBeenCalledWith(expect.objectContaining({ requiredFiles: ["app/page.tsx"] }));
      expect(photoBase64CharsIn(gateContent + gateErrors.join("\n"))).toBe(0);
      expect(gateContent).not.toContain("base64:");
      for (const photo of CAFE_PHOTOS) expect(gateContent).toContain(nonTextFileView(photo));
      const persisted = JSON.parse(result.filesJson) as CodeFile[];
      for (const photo of CAFE_PHOTOS) {
        expect(persisted.filter((file) => file.path === photo.path)).toEqual([photo]);
      }
      expect(persisted.find((file) => file.path === "app/page.tsx")?.content).toContain("Welcome to Acme");
    });
  });

  it("plan-11 bug 1: blocks persist when home route content is trivial (empty <main>)", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const trivialPage =
      "export default function Page() { return <main></main>; }";

    const result = await runFinalizePreflight({
      chatId: "chat_trivial_home",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        {
          path: "app/page.tsx",
          content: trivialPage,
          language: "tsx",
        },
      ]),
    });

    const trivialIssue = result.preflightIssues.find(
      (i) => i.file === "app/page.tsx" && /trivial content/i.test(i.message),
    );
    expect(trivialIssue).toBeDefined();
    expect(trivialIssue?.severity).toBe("error");
    expect(result.previewStart.canStartPreview).toBe(false);
  });

  it("imported-repo mode: STILL blocks a trivial/blank home route (render-safety gate is universal)", async () => {
    // Bugbot guard: importedRepoMode must NOT bypass the home-route render-safety
    // gate — a follow-up that drops the page or breaks a delegated component must
    // still block, never ship a blank site. Only project-sanity (scaffold
    // contract) is relaxed for imported repos.
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const trivialPage = "export default function Page() { return <main></main>; }";

    const result = await runFinalizePreflight({
      chatId: "chat_imported_trivial",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        { path: "app/page.tsx", content: trivialPage, language: "tsx" },
      ]),
      importedRepoMode: true,
    });

    const trivialIssue = result.preflightIssues.find(
      (i) => i.file === "app/page.tsx" && /trivial content/i.test(i.message),
    );
    expect(trivialIssue).toBeDefined();
    expect(trivialIssue?.severity).toBe("error");
    expect(result.previewStart.canStartPreview).toBe(false);
  });

  it("imported-repo mode: downgrades project-sanity errors to warnings (VM validates verbatim repos)", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    runProjectSanityChecks.mockReturnValue({
      valid: false,
      issues: [
        {
          file: "src/app/page.tsx",
          severity: "error",
          message: "Missing required export",
          category: "code_structure_failure",
        },
      ],
    });

    // Imported repos are persisted VERBATIM (no scaffold assembly), so the
    // fixture must carry the repo's own package.json — just like the real
    // follow-up merge does (previousFiles = whole imported repo).
    const result = await runFinalizePreflight({
      chatId: "chat_imported_sanity",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        { path: "app/page.tsx", content: RICH_PAGE_CONTENT, language: "tsx" },
        {
          path: "package.json",
          content: JSON.stringify({
            dependencies: { next: "14.2.3", react: "18.3.1", "react-dom": "18.3.1" },
            scripts: { dev: "next dev" },
          }),
          language: "json",
        },
      ]),
      importedRepoMode: true,
      selectedDossierDependencies: { "@types/matter-js": "^0.20" },
    });

    const sanityIssue = result.preflightIssues.find(
      (i) => i.message === "Missing required export",
    );
    expect(sanityIssue?.severity).toBe("warning");
    expect(result.previewStart.canStartPreview).toBe(true);
    // Verbatim rule: no scaffold assembly ran, and the template's own
    // dependency pins survived untouched (no baseline force-pins).
    expect(buildCompleteProject).not.toHaveBeenCalled();
    expect(repairGeneratedFiles).not.toHaveBeenCalled();
    const persistedPkg = (JSON.parse(result.filesJson) as Array<{ path: string; content: string }>)
      .find((f) => f.path === "package.json");
    expect(persistedPkg).toBeDefined();
    expect(JSON.parse(persistedPkg!.content).dependencies).toEqual({
      next: "14.2.3", react: "18.3.1", "react-dom": "18.3.1",
    });
  });

  it("imported-repo mode: pins a missing known dependency into the template's own package.json", async () => {
    // Regression (prod chat 0d52e5c9, 2026-07-31): a follow-up added
    // `@clerk/nextjs` imports without emitting package.json. Verbatim mode
    // skipped every dependency merge, the preview host's fingerprint
    // (package.json + lockfiles) stayed unchanged, install was skipped and
    // the runtime 500:ade on the missing module. Imported-repo finalize must
    // pin missing KNOWN packages while leaving the template's declared
    // versions untouched.
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    runProjectSanityChecks.mockReturnValue({ valid: true, issues: [] });

    const result = await runFinalizePreflight({
      chatId: "chat_imported_missing_dep",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        { path: "app/page.tsx", content: RICH_PAGE_CONTENT, language: "tsx" },
        {
          path: "middleware.ts",
          content:
            'import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";\n' +
            "export default clerkMiddleware();\n",
          language: "ts",
        },
        {
          path: "package.json",
          content: JSON.stringify({
            dependencies: { next: "14.2.3", react: "18.3.1", "react-dom": "18.3.1" },
            scripts: { dev: "next dev" },
          }),
          language: "json",
        },
      ]),
      importedRepoMode: true,
    });

    const persistedPkg = (JSON.parse(result.filesJson) as Array<{ path: string; content: string }>)
      .find((f) => f.path === "package.json");
    expect(persistedPkg).toBeDefined();
    const parsedPkg = JSON.parse(persistedPkg!.content) as {
      dependencies: Record<string, string>;
    };
    // The missing import got pinned — package.json content changes, so the
    // preview host's dependency fingerprint changes and install re-runs.
    expect(parsedPkg.dependencies["@clerk/nextjs"]).toMatch(/^\^?\d/);
    // Template's own pins stay verbatim.
    expect(parsedPkg.dependencies.next).toBe("14.2.3");
    expect(parsedPkg.dependencies.react).toBe("18.3.1");
    // The pin is reported as a non-blocking informational issue.
    const pinIssue = result.preflightIssues.find(
      (i) => i.file === "package.json" && /Pinned 1 missing dependency/.test(i.message),
    );
    expect(pinIssue?.severity).toBe("warning");
    expect(result.previewStart.canStartPreview).toBe(true);
    // Still no scaffold assembly in verbatim mode.
    expect(buildCompleteProject).not.toHaveBeenCalled();
  });

  it("degeneracy cap never stubs base-identical inherited content (prod chat 4d6b5546)", async () => {
    // Regression: an imported v0-template carried a large file that the
    // degeneracy DETECTION flagged on the first follow-up, and the cap then
    // stubbed it in the persisted version — silent destruction of inherited
    // template content. `previousFiles` must thread through to the cap so
    // byte-identical inherited files are protected, while this round's own
    // oversized output is still stubbed.
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const inheritedBig = {
      path: "data/catalog.ts",
      content: `export const catalog = "${"x".repeat(900_000)}";`,
      language: "ts",
    };
    const generatedBloat = {
      path: "components/generated-bloat.tsx",
      content: "y".repeat(800_000),
      language: "tsx",
    };

    const result = await runFinalizePreflight({
      chatId: "chat_degen_inherited",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        { path: "app/page.tsx", content: RICH_PAGE_CONTENT, language: "tsx" },
        {
          path: "package.json",
          content: JSON.stringify({
            dependencies: { next: "14.2.3", react: "18.3.1", "react-dom": "18.3.1" },
            scripts: { dev: "next dev" },
          }),
          language: "json",
        },
        inheritedBig,
        generatedBloat,
      ]),
      importedRepoMode: true,
      previousFiles: [{ path: inheritedBig.path, content: inheritedBig.content }],
    });

    const persisted = JSON.parse(result.filesJson) as Array<{
      path: string;
      content: string;
    }>;
    // Inherited content survives byte-identically.
    expect(persisted.find((f) => f.path === inheritedBig.path)!.content).toBe(
      inheritedBig.content,
    );
    // This round's own bloat is still stubbed.
    expect(
      persisted.find((f) => f.path === generatedBloat.path)!.content.length,
    ).toBeLessThan(200);
    // Detection still blocks the version — the cap only prevents destruction.
    expect(
      result.preflightIssues.some((i) =>
        i.message.startsWith("Degenerate output blocked"),
      ),
    ).toBe(true);
    expect(result.previewStart.canStartPreview).toBe(false);
  });

  it("does not flag a composed home route that delegates to a real local component", async () => {
    // Regression: prod chat bb918df9 (version 103e60b5) shipped a thin
    // `app/page.tsx` that delegated its whole body to `<PalmaGuide />`.
    // The old isolated char-count measured ≈26 chars and blocked preview,
    // forcing a manual "Fixa projekt". The composed measure must count the
    // imported-and-rendered local component so the real site passes.
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const thinComposedHome = [
      'import { PalmaGuide } from "@/components/palma-guide";',
      "",
      "export default function Page() {",
      "  return (",
      "    <>",
      "      <PalmaGuide />",
      "    </>",
      "  );",
      "}",
    ].join("\n");
    const richComponent = [
      "export function PalmaGuide() {",
      "  return (",
      "    <main>",
      "      <section>",
      "        <h1>Ölbodar i Palma – guide till cervecerías och ölstopp</h1>",
      "        <p>",
      "          Upptäck lokala ölbodar i Palma de Mallorca med tips om områden,",
      "          stämning, bästa tider, klassiska cervecerías, craft beer-ställen",
      "          och tapasvänliga stopp för en enkel och minnesvärd kvällsrunda.",
      "        </p>",
      "        <button>Boka bord</button>",
      "      </section>",
      "    </main>",
      "  );",
      "}",
    ].join("\n");

    const result = await runFinalizePreflight({
      chatId: "chat_composed_home",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        { path: "app/page.tsx", content: thinComposedHome, language: "tsx" },
        { path: "components/palma-guide.tsx", content: richComponent, language: "tsx" },
      ]),
    });

    const trivialIssue = result.preflightIssues.find(
      (i) => i.file === "app/page.tsx" && /trivial content/i.test(i.message),
    );
    expect(trivialIssue).toBeUndefined();
    expect(result.previewStart.canStartPreview).toBe(true);
  });

  it("still blocks a thin home route when its delegated component is absent", async () => {
    // Safety net: a page that delegates to a component which is NOT in the
    // file set has no resolvable content and would render nothing, so the
    // trivial-content gate must still fire.
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const thinHomeMissingComponent = [
      'import { GhostGuide } from "@/components/ghost-guide";',
      "",
      "export default function Page() {",
      "  return <GhostGuide />;",
      "}",
    ].join("\n");

    const result = await runFinalizePreflight({
      chatId: "chat_missing_component_home",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        { path: "app/page.tsx", content: thinHomeMissingComponent, language: "tsx" },
      ]),
    });

    const trivialIssue = result.preflightIssues.find(
      (i) => i.file === "app/page.tsx" && /trivial content/i.test(i.message),
    );
    expect(trivialIssue).toBeDefined();
    expect(result.previewStart.canStartPreview).toBe(false);
  });

  it("counts only the rendered export body, not unrelated module-level data (Codex P2)", async () => {
    // The composed measure must not be inflated by a large unused
    // module-level export/data array. A page that renders <Hero /> where
    // Hero itself is an empty <main /> must still be blocked even if the
    // module also ships a big DATA array.
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const thinHome = [
      'import { Hero } from "@/components/hero";',
      "",
      "export default function Page() {",
      "  return <Hero />;",
      "}",
    ].join("\n");
    const bigData = Array.from(
      { length: 40 },
      (_, i) => `  { id: ${i}, label: "Item number ${i} with descriptive padding text for length" },`,
    ).join("\n");
    const emptyHeroWithBigData = [
      "export const DATA = [",
      bigData,
      "];",
      "",
      "export function Hero() {",
      "  return <main />;",
      "}",
    ].join("\n");

    const result = await runFinalizePreflight({
      chatId: "chat_empty_hero_big_data",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        { path: "app/page.tsx", content: thinHome, language: "tsx" },
        { path: "components/hero.tsx", content: emptyHeroWithBigData, language: "tsx" },
      ]),
    });

    const trivialIssue = result.preflightIssues.find(
      (i) => i.file === "app/page.tsx" && /trivial content/i.test(i.message),
    );
    expect(trivialIssue).toBeDefined();
    expect(result.previewStart.canStartPreview).toBe(false);
  });

  it("does not count ~/ imports the generated project cannot resolve (Codex P2)", async () => {
    // The generated tsconfig only configures `@/*`, so a `~/`-imported
    // component is unresolvable at build/preview. Its content must not
    // satisfy the gate, otherwise a thin home persists but fails at runtime.
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const thinHome = [
      'import { TildeGuide } from "~/components/tilde-guide";',
      "",
      "export default function Page() {",
      "  return <TildeGuide />;",
      "}",
    ].join("\n");
    const richComponent = [
      "export function TildeGuide() {",
      "  return (",
      "    <main>",
      "      <h1>Massor av riktigt innehåll här som annars skulle räknas</h1>",
      `      <p>${"verkligt synligt innehåll ".repeat(20)}</p>`,
      "    </main>",
      "  );",
      "}",
    ].join("\n");

    const result = await runFinalizePreflight({
      chatId: "chat_tilde_home",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        { path: "app/page.tsx", content: thinHome, language: "tsx" },
        { path: "components/tilde-guide.tsx", content: richComponent, language: "tsx" },
      ]),
    });

    const trivialIssue = result.preflightIssues.find(
      (i) => i.file === "app/page.tsx" && /trivial content/i.test(i.message),
    );
    expect(trivialIssue).toBeDefined();
    expect(result.previewStart.canStartPreview).toBe(false);
  });

  it("does not count an unbalanced/malformed component body (Bugbot)", async () => {
    // If the delegated component's body never closes its brace, the balance
    // matcher must fail closed (not span to EOF), so trailing module data
    // cannot inflate the measure and slip a thin home past the gate.
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const thinHome = [
      'import { Hero } from "@/components/hero";',
      "",
      "export default function Page() {",
      "  return <Hero />;",
      "}",
    ].join("\n");
    const bigData = Array.from(
      { length: 40 },
      (_, i) => `  "Item number ${i} with descriptive padding text for length",`,
    ).join("\n");
    // Hero's function body is missing its closing brace; a large data array
    // follows at module scope.
    const malformed = [
      "export function Hero() {",
      "  return <main />;",
      "",
      "export const DATA = [",
      bigData,
      "];",
    ].join("\n");

    const result = await runFinalizePreflight({
      chatId: "chat_unbalanced_hero",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        { path: "app/page.tsx", content: thinHome, language: "tsx" },
        { path: "components/hero.tsx", content: malformed, language: "tsx" },
      ]),
    });

    const trivialIssue = result.preflightIssues.find(
      (i) => i.file === "app/page.tsx" && /trivial content/i.test(i.message),
    );
    expect(trivialIssue).toBeDefined();
    expect(result.previewStart.canStartPreview).toBe(false);
  });

  it("plan-11 bug 1: emits count-parity error when buildCompleteProject mutates the array length silently", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    // Assemble a "drift" scenario: input has 1 file, the assembled
    // result has 5 (baseline files added). The current implementation
    // already keeps these in sync via `nextFilesJson = JSON.stringify(...)`,
    // so this test guards the invariant: count parity holds, and no
    // parity error is emitted in the happy path.
    const result = await runFinalizePreflight({
      chatId: "chat_count_parity",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        {
          path: "app/page.tsx",
          content: RICH_PAGE_CONTENT,
          language: "tsx",
        },
      ]),
    });

    const persistedFiles = JSON.parse(result.filesJson) as Array<{ path: string }>;
    expect(persistedFiles.length).toBe(result.preflightFileCount);
    const parityIssue = result.preflightIssues.find((i) =>
      /count parity invariant/i.test(i.message),
    );
    expect(parityIssue).toBeUndefined();
  });

  // SM-135, advisory: the check runs once per new version on the final files,
  // reports nearly invisible labels and changes nothing.
  it("reports an unreadable button label as an advisory finding and changes no file", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const result = await runFinalizePreflight({
      chatId: "chat_contrast",
      model: "gpt-5.4",
      filesJson: JSON.stringify([
        { path: "app/page.tsx", content: RICH_PAGE_CONTENT, language: "tsx" },
        { path: "components/cta.tsx", content: CTA_BUTTON, language: "tsx" },
        { path: "app/globals.css", content: "@import \"tailwindcss\";\n@theme inline {\n  --color-background: oklch(0.98 0.01 85);\n  --color-foreground: oklch(0.22 0.03 60);\n  --color-primary: oklch(0.35 0.07 150);\n  --color-primary-foreground: oklch(0.24 0.03 60);\n}\n", language: "css" },
      ]),
    });
    const globals = (JSON.parse(result.filesJson) as Array<{ path: string; content: string }>).find(
      (file) => file.path === "app/globals.css",
    );
    const cta = (JSON.parse(result.filesJson) as Array<{ path: string; content: string }>).find(
      (file) => file.path === "components/cta.tsx",
    );
    expect(globals?.content).toContain("--color-primary-foreground: oklch(0.24 0.03 60);");
    expect(cta?.content).toBe(CTA_BUTTON);
    expect(result.buttonContrastFindings).toEqual([
      expect.objectContaining({ file: "components/cta.tsx", line: 2, tag: "a", background: "bg-primary", text: "text-primary-foreground" }),
    ]);
    expect(result.postMergeFixes).toEqual([]);
  });

  it("imported-repo mode: does not check button labels", async () => {
    buildPreviewHtml.mockReturnValue("<html><body>preview</body></html>");
    const result = await runFinalizePreflight({
      chatId: "chat_contrast_imported",
      model: "gpt-5.4",
      importedRepoMode: true,
      filesJson: JSON.stringify([
        { path: "app/page.tsx", content: RICH_PAGE_CONTENT, language: "tsx" },
        { path: "components/cta.tsx", content: CTA_BUTTON, language: "tsx" },
        { path: "app/globals.css", content: "@import \"tailwindcss\";\n@theme inline {\n  --color-background: oklch(0.98 0.01 85);\n  --color-foreground: oklch(0.22 0.03 60);\n  --color-primary: oklch(0.35 0.07 150);\n  --color-primary-foreground: oklch(0.24 0.03 60);\n}\n", language: "css" },
        { path: "package.json", content: "{}", language: "json" },
      ]),
    });
    expect(result.filesJson).toContain("bg-primary text-primary-foreground px-4");
    expect(result.buttonContrastFindings).toEqual([]);
  });
});
