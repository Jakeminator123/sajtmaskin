import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  createDefaultRules,
  createPreviewOnlyRules,
  applyPreviewOnlyRules,
} from "./default-rules";
import { SuspenseLineProcessor } from "@/lib/gen/stream/sse-parser";
import { runAutoFix } from "@/lib/gen/autofix/pipeline";
import { runProjectSanityChecks } from "@/lib/gen/validation/project-sanity";
import { parseCodeProject, type CodeFile } from "@/lib/gen/parser";

const STRIP_MARKER = "(stripped for preview compatibility)";

function streamThrough(source: string, scope: "canonical" | "preview"): string {
  const processor = new SuspenseLineProcessor(createDefaultRules(scope), {
    urlMap: { hero_1: "https://cdn.example.com/hero.png" },
  });
  return processor.process(source) + processor.flush();
}

const SERVER_FILE = [
  `import { cookies } from "next/headers";`,
  `import { ImageResponse } from "next/og";`,
  `export default function Page() {`,
  `  return <img src="/ai/hero-shot.png" class="rounded" />;`,
  `}`,
  `const url = "{{hero_1}}";`,
].join("\n");

describe("suspense rule scopes", () => {
  it("keeps forbidden server imports intact in the canonical (saved) output", () => {
    const saved = streamThrough(SERVER_FILE, "canonical");
    expect(saved).toContain(`import { cookies } from "next/headers";`);
    expect(saved).toContain(`import { ImageResponse } from "next/og";`);
    expect(saved).not.toContain(STRIP_MARKER);
    expect(saved).not.toContain("not available in preview");
  });

  it("keeps canonical repairs in the saved output", () => {
    const saved = streamThrough(SERVER_FILE, "canonical");
    expect(saved).toContain("https://cdn.example.com/hero.png");
    expect(saved).toContain(`className="rounded"`);
    expect(saved).toContain("/placeholder.svg?height=400&width=600&text=hero%2Bshot");
    expect(saved).not.toContain(`src="/ai/hero-shot.png"`);
  });

  it("strips forbidden server imports in the preview scope", () => {
    const preview = streamThrough(SERVER_FILE, "preview");
    expect(preview).toContain(`// import { cookies } from "next/headers"; ${STRIP_MARKER}`);
    expect(preview).toContain("// next/og not available in preview");
    expect(preview).toContain("https://cdn.example.com/hero.png");
    expect(preview).toContain(`className="rounded"`);
  });

  it("applies preview-only rules to already-saved content", () => {
    const saved = streamThrough(SERVER_FILE, "canonical");
    const preview = applyPreviewOnlyRules(saved);
    expect(preview).toContain(STRIP_MARKER);
    expect(preview).toContain("// next/og not available in preview");
    expect(preview).toContain("https://cdn.example.com/hero.png");
  });

  it("declares every rule in exactly one scope", () => {
    const canonicalNames = createDefaultRules("canonical").map((r) => r.name);
    const previewOnlyNames = createPreviewOnlyRules().map((r) => r.name);
    const allNames = createDefaultRules("preview").map((r) => r.name);
    expect(previewOnlyNames).toEqual(["next-og-strip", "forbidden-import-strip"]);
    expect(canonicalNames.some((n) => previewOnlyNames.includes(n))).toBe(false);
    expect(new Set(allNames).size).toBe(allNames.length);
    expect(allNames).toEqual([...canonicalNames, ...previewOnlyNames]);
  });

  it("saved output with next/headers passes project-sanity", () => {
    const saved = streamThrough(SERVER_FILE, "canonical");
    const files: CodeFile[] = [
      { path: "app/page.tsx", content: saved, language: "tsx" } as CodeFile,
      {
        path: "package.json",
        content: JSON.stringify({ name: "site", dependencies: { next: "15.0.0" } }),
        language: "json",
      } as CodeFile,
    ];
    const result = runProjectSanityChecks(files);
    expect(
      result.issues.filter(
        (i) => i.category === "code_structure_failure" && i.severity === "error",
      ),
    ).toEqual([]);
  });

  it("project-sanity still rejects a stripped preview import in saved files", () => {
    const files: CodeFile[] = [
      {
        path: "app/page.tsx",
        content: `// import { cookies } from "next/headers"; ${STRIP_MARKER}\nexport default function Page() { return <div />; }\n`,
        language: "tsx",
      } as CodeFile,
      {
        path: "package.json",
        content: JSON.stringify({ name: "site", dependencies: { next: "15.0.0" } }),
        language: "json",
      } as CodeFile,
    ];
    const result = runProjectSanityChecks(files);
    expect(
      result.issues.some((i) => i.message.includes("Preview-only stripped import")),
    ).toBe(true);
  });
});

/** Streams in uneven chunks, so lines arrive split as they do over SSE. */
function streamInChunks(source: string, chunk = 97): string {
  const processor = new SuspenseLineProcessor(createDefaultRules(), {});
  let out = "";
  for (let i = 0; i < source.length; i += chunk) out += processor.process(source.slice(i, i + chunk));
  return out + processor.flush();
}

const fileOf = (content: string, path: string) =>
  parseCodeProject(content).files.find((file) => file.path === path)?.content ?? "";

const fence = (path: string, body: string) => `\`\`\`tsx file="${path}"\n${body}\n\`\`\``;

describe("duplicate-import-fix", () => {
  const toastImport = `import { toast } from "sonner";`;

  it("keeps an import line that an earlier file in the stream already had", () => {
    const stream = [
      fence("components/a.tsx", `${toastImport}\nexport const a = () => toast("a");`),
      fence("components/b.tsx", `${toastImport}\nexport const b = () => toast("b");`),
    ].join("\n\n");
    const out = streamInChunks(stream);
    expect(fileOf(out, "components/a.tsx")).toContain(toastImport);
    expect(fileOf(out, "components/b.tsx")).toContain(toastImport);
  });

  it("still drops an import line repeated inside one file", () => {
    const body = [toastImport, `import { useState } from "react";`, toastImport, "export const c = 1;"].join("\n");
    const out = fileOf(streamInChunks(fence("components/c.tsx", body)), "components/c.tsx");
    expect(out.split(toastImport)).toHaveLength(2);
    expect(out).toContain(`import { useState } from "react";`);
  });

  it("drops a repeat inside the second file after keeping its first copy", () => {
    const stream = [
      fence("components/a.tsx", `${toastImport}\nexport const a = 1;`),
      fence("components/b.tsx", `${toastImport}\n${toastImport}\nexport const b = 1;`),
    ].join("\n\n");
    const b = fileOf(streamInChunks(stream), "components/b.tsx");
    expect(b.split(toastImport)).toHaveLength(2);
  });

  it("leaves side-effect imports and other repeated lines alone", () => {
    const body = [
      `import "./globals.css";`,
      `import "./globals.css";`,
      "// samma rad",
      "// samma rad",
      `<p>Hälsning from oss</p>`,
      `<p>Hälsning from oss</p>`,
    ].join("\n");
    const out = fileOf(streamInChunks(fence("app/layout.tsx", body)), "app/layout.tsx");
    expect(out.split(`import "./globals.css";`)).toHaveLength(3);
    expect(out.split("// samma rad")).toHaveLength(3);
    expect(out.split("<p>Hälsning from oss</p>")).toHaveLength(3);
  });

  it("does not reset on backticks inside a line of the same file", () => {
    const body = [toastImport, "const md = \"```\";", toastImport, "export const e = md;"].join("\n");
    const out = fileOf(streamInChunks(fence("components/e.tsx", body)), "components/e.tsx");
    expect(out.split(toastImport)).toHaveLength(2);
  });

  it("resets on an indented file fence too", () => {
    const indented = (path: string, body: string) =>
      `  \`\`\`tsx file="${path}"\n${body}\n  \`\`\``;
    const stream = [
      indented("components/a.tsx", `${toastImport}\nexport const a = 1;`),
      indented("components/b.tsx", `${toastImport}\nexport const b = 1;`),
    ].join("\n\n");
    const out = streamInChunks(stream);
    expect(out.split(toastImport)).toHaveLength(3);
  });

  it("still splits a shadcn barrel import into its subpaths", () => {
    const body = `import { Button, Card } from "@/components/ui";\nexport const d = 1;`;
    const out = fileOf(streamInChunks(fence("components/d.tsx", body)), "components/d.tsx");
    expect(out).toContain(`from "@/components/ui/button"`);
    expect(out).toContain(`from "@/components/ui/card"`);
  });
});

// Kaféets första bygge (K2, K2b 2026-12-11, anonymiserat): två formulärfiler i samma
// ström med ordagrant lika importrader. Filkropparna är versionernas sparade filer;
// importhuvudena är rekonstruerade ur de tomma rader som den strömomfattande
// dubblettregeln lämnade (varje tom rad = en rad ur en tidigare fil).
describe("kafé first build: the contact form keeps its own imports", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("NETWORK_DISABLED_FOR_REGRESSION_TEST"); }));
  });
  afterEach(() => vi.unstubAllGlobals());

  const fixture = (name: string) =>
    readFileSync(resolve(process.cwd(), "src/lib/gen/suspense/__fixtures__", name), "utf8");

  const cases = [
    {
      name: "K2",
      stream: "kafe-k2-stream.txt",
      contact: "components/contact-section.tsx",
      fieldErrorImport: `import { ChoiceField, FieldError, FormConfirmation, fieldControl, focusField } from "@/components/form-fields";`,
    },
    {
      name: "K2b",
      stream: "kafe-k2b-stream.txt",
      contact: "components/contact-form.tsx",
      fieldErrorImport: `import { FieldError, PreviewNotice, usePreviewReady } from "@/components/preview-fields";`,
    },
  ];

  for (const c of cases) {
    it(`${c.name}: the stream keeps FormEvent, toast and the local FieldError`, () => {
      const contact = fileOf(streamInChunks(fixture(c.stream)), c.contact);
      expect(contact).toContain(`import type { FormEvent } from "react";`);
      expect(contact).toContain(`import { toast } from "sonner";`);
      expect(contact).toContain(c.fieldErrorImport);
    });

    it(`${c.name}: autofix does not bind FieldError to the shadcn field`, async () => {
      const result = await runAutoFix(streamInChunks(fixture(c.stream)), { stage: "design", scaffoldId: "landing-page" });
      const contact = fileOf(result.fixedContent, c.contact);
      expect(contact).not.toContain("@/components/ui/field");
      expect(contact).toContain(c.fieldErrorImport);
      expect(contact).toContain(`import { toast } from "sonner";`);
      expect(contact).toMatch(/import type \{ FormEvent \} from "react";/);
    });
  }
});
