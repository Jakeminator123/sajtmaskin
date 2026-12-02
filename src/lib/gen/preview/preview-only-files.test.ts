import { describe, expect, it } from "vitest";
import type { CodeFile } from "../parser";
import { buildPreviewHtml } from "./build-preview-document";
import { applyPreviewOnlyRulesToFiles, prepareVerbatimPreviewFiles } from "./preview-only-files";

const PAGE_WITH_SERVER_IMPORT = [
  'import { headers } from "next/headers";',
  'import "server-only";',
  "",
  "export default function Page() {",
  "  return <main>Hej</main>;",
  "}",
  "",
].join("\n");

function file(path: string, content: string, language = "tsx"): CodeFile {
  return { path, content, language };
}

describe("applyPreviewOnlyRulesToFiles", () => {
  it("strippar serverimporter i previewkopian men rör inte originalet", () => {
    const files = [file("app/page.tsx", PAGE_WITH_SERVER_IMPORT)];

    const previewFiles = applyPreviewOnlyRulesToFiles(files);

    expect(files[0].content).toContain('import { headers } from "next/headers"');
    expect(previewFiles[0].content).toContain("(stripped for preview compatibility)");
    expect(previewFiles[0].content).not.toMatch(/^import \{ headers \}/m);
  });

  it("lämnar filer utan serverimporter identiska", () => {
    const files = [file("app/page.tsx", "export default function Page() {}\n")];
    expect(applyPreviewOnlyRulesToFiles(files)[0]).toBe(files[0]);
  });

  it("rör inte filer som inte transpileras", () => {
    const files = [file("app/globals.css", 'import "next/headers";\n', "css")];
    expect(applyPreviewOnlyRulesToFiles(files)[0]).toBe(files[0]);
  });
});

describe("buildPreviewHtml", () => {
  // F4: sparade filer behåller `next/headers` sedan regeluppsättningarna
  // delades. Shim-lanen har ingen modul för dem — utan egen strippning blir
  // bindningen odefinierad och sidan kraschar vid rendering. Detta låser att
  // lanen kör preview-reglerna själv, inte att den råkar få strippad indata.
  it("kör preview-reglerna på sidor som importerar next/headers", () => {
    const html = buildPreviewHtml([file("app/page.tsx", PAGE_WITH_SERVER_IMPORT)]);

    expect(html).toBeTruthy();
    expect(html).toContain("stripped for preview compatibility");
    expect(html).not.toMatch(/(^|\n)\s*import\s+\{\s*headers\s*\}\s+from/);
  });
});

describe("prepareVerbatimPreviewFiles", () => {
  const next = file("package.json", '{"dependencies":{"next":"16.4.6"}}', "json");

  it("adds a neutral config only to the Next runtime copy", () => {
    const stored = [next, file("app/page.jsx", "export default () => <main>Hej</main>", "jsx")];
    const runtime = prepareVerbatimPreviewFiles(stored);
    expect(stored.map(({ path }) => path)).toEqual(["package.json", "app/page.jsx"]);
    expect(runtime).toContainEqual(file("next.config.mjs", "export default {};\n", "js"));
  });

  it.each(["next.config.js", "next.config.mjs", "next.config.ts", "next.config.mts"])("keeps an authored %s byte for byte", (path) => {
    const config = file(path, [
      'const config = { basePath: "/owned",',
      '  async redirects() { return [{ source: "/start", destination: "/kontakt", permanent: false }]; },',
      '};',
      'export default config;',
      '',
    ].join("\n"), "js");
    const runtime = prepareVerbatimPreviewFiles([next, config]);
    expect(runtime.filter((file) => file.path.startsWith("next.config."))).toEqual([config]);
  });

  it("does not inject a Next config into a project without Next", () => {
    const runtime = prepareVerbatimPreviewFiles([file("package.json", '{"devDependencies":{"vite":"8"}}', "json")]);
    expect(runtime.some((file) => file.path.startsWith("next.config."))).toBe(false);
  });
});
