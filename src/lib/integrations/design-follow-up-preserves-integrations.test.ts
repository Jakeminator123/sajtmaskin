/**
 * Design follow-up on a saved integration version (Fable del 4, P0).
 *
 * An ordinary follow-up after "Bygg integrationer" runs in Design on purpose.
 * It must not strip the SDK imports, server files or dependencies that the
 * integration build already wired — without forcing a new integration build
 * for a heading change. The guard and the Design prompt both read the
 * built modules from the base version's files.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runAutoFix } from "@/lib/gen/autofix/pipeline-steps/run-auto-fix";
import { parseCodeProject, serializeCodeProject, type CodeFile } from "@/lib/gen/parser";
import { renderF2ContractBlock } from "@/lib/gen/system-prompt/sections/session-contracts";
import { collectBuiltTier3SdkModules } from "./tier3-sdk-deny";

function dossierFile(dossier: string, source: string): string {
  return readFileSync(join(process.cwd(), "data", "dossiers", "hard", dossier, source), "utf8");
}

const LAYOUT = (heading: string) => `import type { ReactNode } from "react";
import { ClerkProvider } from "@clerk/nextjs";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="sv">
      <body>
        <ClerkProvider>
          <header><h1>${heading}</h1></header>
          {children}
        </ClerkProvider>
      </body>
    </html>
  );
}
`;

const PACKAGE_JSON = JSON.stringify(
  {
    name: "kundsajt",
    private: true,
    dependencies: { next: "16.0.0", react: "19.0.0", stripe: "^18.0.0", "@clerk/nextjs": "^6.0.0" },
  },
  null,
  2,
);

/** A saved integration version: Stripe server route + Clerk wiring in a rewritable layout. */
function savedIntegrationVersion(): CodeFile[] {
  return [
    { path: "package.json", language: "json", content: PACKAGE_JSON },
    { path: "app/layout.tsx", language: "tsx", content: LAYOUT("Välkommen") },
    {
      path: "app/api/checkout-session/route.ts",
      language: "ts",
      content: dossierFile("stripe-checkout", "components/api/checkout-session/route.ts"),
    },
    {
      path: "middleware.ts",
      language: "ts",
      content: dossierFile("clerk-auth", "components/middleware.ts"),
    },
  ];
}

function byPath(files: CodeFile[]): Map<string, string> {
  return new Map(files.map((file) => [file.path, file.content]));
}

describe("design follow-up on a saved integration version", () => {
  const base = savedIntegrationVersion();
  const built = collectBuiltTier3SdkModules(base);

  it("reads the built SDK modules from the base version's files", () => {
    expect(built).toEqual(["@clerk/nextjs", "stripe"]);
    expect(collectBuiltTier3SdkModules([{ path: "app/page.tsx", content: 'import x from "react";' }])).toEqual([]);
  });

  it("keeps SDK imports when the model rewrites a heading in a rewritable integration file", async () => {
    const modelOutput = serializeCodeProject([
      { path: "app/layout.tsx", language: "tsx", content: LAYOUT("Boka din tid idag") },
    ]);
    const result = await runAutoFix(modelOutput, {
      previewPolicy: "fidelity2",
      builtSdkModules: built,
    });
    const layout = byPath(parseCodeProject(result.fixedContent).files).get("app/layout.tsx") ?? "";
    expect(layout).toContain('import { ClerkProvider } from "@clerk/nextjs";');
    expect(layout).toContain("Boka din tid idag");
    expect(result.fixes.some((fix) => fix.fixer === "tier3-sdk-guard-fixer")).toBe(false);
  });

  it("keeps server files, SDK imports and dependencies on the merged-project autofix path", async () => {
    const merged = base.map((file) =>
      file.path === "app/layout.tsx" ? { ...file, content: LAYOUT("Boka din tid idag") } : file,
    );
    const result = await runAutoFix(serializeCodeProject(merged), {
      previewPolicy: "fidelity2",
      builtSdkModules: built,
    });
    const files = byPath(parseCodeProject(result.fixedContent).files);
    expect(files.get("app/api/checkout-session/route.ts")).toContain('import Stripe from "stripe";');
    expect(files.get("middleware.ts")).toContain('from "@clerk/nextjs/server"');
    expect(files.get("app/layout.tsx")).toContain('from "@clerk/nextjs"');
    const pkg = JSON.parse(files.get("package.json") ?? "{}") as {
      dependencies?: Record<string, string>;
    };
    expect(pkg.dependencies).toMatchObject({ stripe: "^18.0.0", "@clerk/nextjs": "^6.0.0" });
  });

  it("still strips an SDK the integration build never wired", async () => {
    const modelOutput = serializeCodeProject([
      {
        path: "app/page.tsx",
        language: "tsx",
        content: 'import { Resend } from "resend";\n\nexport default function Page() {\n  return <h1>Hej</h1>;\n}\n',
      },
    ]);
    const result = await runAutoFix(modelOutput, { previewPolicy: "fidelity2", builtSdkModules: built });
    const page = byPath(parseCodeProject(result.fixedContent).files).get("app/page.tsx") ?? "";
    expect(page).not.toContain('from "resend"');
  });

  it("tells the model in Design to keep the built integrations instead of banning them", () => {
    const block = renderF2ContractBlock(null, [], built).join("\n");
    expect(block).toContain("`@clerk/nextjs`");
    expect(block).toMatch(/already built/i);
    const plain = renderF2ContractBlock(null, []).join("\n");
    expect(plain).not.toMatch(/already built/i);
  });
});
