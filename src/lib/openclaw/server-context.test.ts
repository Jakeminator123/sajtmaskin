import { describe, it, expect, vi, beforeEach } from "vitest";

// resolveFileContext fetches generated files via version-manager. Mock it so the
// test can assert WHETHER files are fetched (i.e. whether the ownership gate let
// the read through) without a DB.
const getVersionFiles = vi.fn(async () => [
  { path: "app/page.tsx", content: "export default function Page(){return null;}", language: "tsx" },
]);
const getLatestVersionFiles = vi.fn(async () => [
  { path: "app/page.tsx", content: "export default function Page(){return null;}", language: "tsx" },
]);
vi.mock("@/lib/gen/version-manager", () => ({
  getVersionFiles: (...args: unknown[]) => getVersionFiles(...(args as [])),
  getLatestVersionFiles: (...args: unknown[]) => getLatestVersionFiles(...(args as [])),
}));

import {
  buildOpenClawContextSystemMessage,
  type OpenClawOwnershipVerifier,
} from "./server-context";

const debugContext = {
  page: "builder",
  chatId: "forged-or-owned-chat",
  activeVersionId: "forged-or-owned-version",
};
const reviewMessages = [{ role: "user", content: "granska koden i projektet" }];

beforeEach(() => {
  getVersionFiles.mockClear();
  getLatestVersionFiles.mockClear();
});

describe("buildOpenClawContextSystemMessage ownership gate (Codex P1)", () => {
  it("does NOT fetch generated files when no verifier is provided (fail closed)", async () => {
    const { content } = await buildOpenClawContextSystemMessage({
      messages: reviewMessages,
      context: debugContext,
      debug: true,
    });
    expect(content).not.toContain("[GENERERADE FILER");
    expect(content).not.toContain("[FILMANIFEST");
    expect(getVersionFiles).not.toHaveBeenCalled();
    expect(getLatestVersionFiles).not.toHaveBeenCalled();
  });

  it("does NOT fetch generated files for a forged/unowned id", async () => {
    const verifyOwnership: OpenClawOwnershipVerifier = vi.fn(async () => null);
    const { content } = await buildOpenClawContextSystemMessage({
      messages: reviewMessages,
      context: debugContext,
      debug: true,
      verifyOwnership,
    });
    expect(verifyOwnership).toHaveBeenCalledWith(
      "forged-or-owned-chat",
      "forged-or-owned-version",
    );
    expect(content).not.toContain("[GENERERADE FILER");
    expect(content).not.toContain("[FILMANIFEST");
    expect(getVersionFiles).not.toHaveBeenCalled();
  });

  it("fetches generated files only for the ownership-verified ids", async () => {
    const verifyOwnership: OpenClawOwnershipVerifier = vi.fn(async () => ({
      chatId: "owned-chat",
      versionId: "owned-version",
    }));
    const { content } = await buildOpenClawContextSystemMessage({
      messages: reviewMessages,
      context: debugContext,
      debug: true,
      verifyOwnership,
    });
    expect(content).toContain("[GENERERADE FILER");
    expect(content).toContain("app/page.tsx");
    // Read uses the VERIFIED version id, not the client-supplied one.
    expect(getVersionFiles).toHaveBeenCalledWith("owned-version");
  });
});

describe("H11: filmanifestet är fullständigt och prioriterat", () => {
  it("listar sidor och importerade komponenter först, alla sökvägar, och säger visar X av N", async () => {
    const page = [
      'import { Hero } from "@/components/hero";',
      'import ContactSection from "../components/contact-section";',
      "export default function Page() { return <Hero />; }",
    ].join("\n");
    const baseline = [
      "package.json", "next-env.d.ts", "tsconfig.json", "next.config.ts", "app/api/placeholder/route.ts",
      "postcss.config.mjs", "eslint.config.mjs", "app/globals.css", "app/robots.ts", "app/sitemap.ts",
      "lib/utils.ts", "lib/hooks/use-mobile.ts", "hooks/use-mobile.ts", "hooks/use-reduced-motion.ts", ".gitignore",
      "components/ui/button.tsx", "components/ui/card.tsx",
    ];
    // Lagrad ordning: basfilerna först, som i en version där sidan kom sist.
    getVersionFiles.mockResolvedValueOnce([
      ...baseline.map((path) => ({ path, content: "x", language: "text" })),
      { path: "components/site-footer.tsx", content: "footer", language: "tsx" },
      { path: "app/layout.tsx", content: "layout", language: "tsx" },
      { path: "components/contact-section.tsx", content: "contact", language: "tsx" },
      { path: "components/hero.tsx", content: "hero", language: "tsx" },
      { path: "app/page.tsx", content: page, language: "tsx" },
    ]);
    const { content } = await buildOpenClawContextSystemMessage({
      messages: [{ role: "user", content: "kan du ändra telefonnumret?" }],
      context: { page: "builder", chatId: "owned-chat", activeVersionId: "owned-version" },
      navigate: true,
      verifyOwnership: vi.fn(async () => ({ chatId: "owned-chat", versionId: "owned-version" })),
    });
    const manifest = /\[FILMANIFEST — visar (\d+) av (\d+) filer, viktigast först\]\n([\s\S]*?)\n\[\/FILMANIFEST\]/.exec(content);
    expect(manifest).not.toBeNull();
    expect(manifest![1]).toBe("22");
    expect(manifest![2]).toBe("22");
    const lines = manifest![3].split("\n");
    expect(lines.slice(0, 4).map((line) => line.trim().split(" ")[0])).toEqual([
      "app/page.tsx",
      "app/layout.tsx",
      "components/contact-section.tsx",
      "components/hero.tsx",
    ]);
    // Taket på 16 med storlek; resten kompakt, basfiler som tsconfig sist.
    expect(lines.filter((line) => /\(\w+, \d+b\)$/.test(line))).toHaveLength(16);
    expect(lines.at(-1)).toMatch(/^ {2}Övriga sökvägar \(utan storlek\): .*tsconfig\.json/);
    for (const path of baseline) expect(manifest![3]).toContain(path);
  });
});
