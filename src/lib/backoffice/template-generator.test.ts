import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ContentManifest } from "./content-extractor";
import { generateBackofficeFiles } from "./template-generator";

const emptyManifest: ContentManifest = {
  version: "1",
  siteType: "website",
  extractedAt: "2026-08-05T00:00:00.000Z",
  content: [],
  products: [],
  colors: {
    primary: "#000000",
    secondary: "#111111",
    accent: "#222222",
    background: "#ffffff",
    text: "#333333",
  },
  metadata: {
    hasContactForm: false,
    hasNewsletter: false,
    hasProducts: false,
    pageCount: 1,
  },
};

const populatedManifest: ContentManifest = {
  version: "2",
  siteType: "website",
  extractedAt: "2026-08-05T00:00:00.000Z",
  content: [
    {
      id: "hero-title",
      type: "text",
      value: "Hej världen",
      context: "hero",
    },
    {
      id: "hero-image",
      type: "image",
      value: "/hero.jpg",
      context: "hero",
    },
  ],
  products: [
    {
      id: "p1",
      name: "Ångbåt",
      description: "Demo",
      price: "123 kr",
      image: "/boat.jpg",
      category: "Båtar",
    },
  ],
  colors: {
    primary: "#00ffaa",
    secondary: "#112233",
    accent: "#ff00aa",
    background: "#020617",
    text: "#f8fafc",
  },
  metadata: {
    title: "Paritet",
    hasContactForm: true,
    hasNewsletter: true,
    hasProducts: true,
    pageCount: 3,
  },
};

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

describe("generateBackofficeFiles", () => {
  it("keeps the generated file contract stable", () => {
    const generated = generateBackofficeFiles(populatedManifest, "säker-lösenfras");

    expect(generated.files.map((file) => file.path)).toEqual([
      "app/backoffice/page.tsx",
      "app/backoffice/layout.tsx",
      "app/backoffice/dashboard/page.tsx",
      "app/backoffice/content/page.tsx",
      "app/backoffice/images/page.tsx",
      "app/backoffice/colors/page.tsx",
      "app/api/backoffice/auth/route.ts",
      "app/api/backoffice/_lib/storage.ts",
      "app/api/backoffice/content/route.ts",
      "app/api/backoffice/colors/route.ts",
      "data/manifest.json",
    ]);
    expect(generated.envExample).toContain("BACKOFFICE_PASSWORD=säker-lösenfras");
    expect(generated.setupInstructions).toContain("lösenordet är redan satt");
    const authRoute = generated.files.find(
      (file) => file.path === "app/api/backoffice/auth/route.ts",
    )?.content;
    expect(authRoute).toContain("const MAX_TRACKED_IPS = 10_000;");
    expect(authRoute).toContain('typeof (body as { password?: unknown }).password !== "string"');
  });

  it("only links and calls routes that the generator itself creates (F-22)", () => {
    for (const manifest of [emptyManifest, populatedManifest]) {
      const generated = generateBackofficeFiles(manifest, "säker-lösenfras");
      const paths = new Set(generated.files.map((file) => file.path));
      const pages = generated.files.filter((file) => file.path.endsWith("page.tsx"));

      const pageTargets = new Set<string>();
      const apiTargets = new Set<string>();
      for (const page of pages) {
        for (const match of page.content.matchAll(/(?:href[:=]\s*|router\.push\()"(\/backoffice[^"]*)"/g)) {
          pageTargets.add(match[1]);
        }
        for (const match of page.content.matchAll(/fetch\("(\/api\/backoffice\/[^"]+)"/g)) {
          apiTargets.add(match[1]);
        }
      }

      expect(pageTargets.size).toBeGreaterThan(0);
      expect(apiTargets.size).toBeGreaterThan(0);
      for (const target of pageTargets) {
        expect(paths, `länk ${target} saknar genererad sida`).toContain(
          `app${target}/page.tsx`,
        );
      }
      for (const target of apiTargets) {
        expect(paths, `anrop ${target} saknar genererad rutt`).toContain(
          `app${target}/route.ts`,
        );
      }

      const dashboard = generated.files.find(
        (file) => file.path === "app/backoffice/dashboard/page.tsx",
      )?.content;
      expect(dashboard).not.toContain("/backoffice/products");
      expect(dashboard).not.toContain("/backoffice/settings");

      const imagesPage = generated.files.find(
        (file) => file.path === "app/backoffice/images/page.tsx",
      )?.content;
      expect(imagesPage).not.toContain("/api/backoffice/upload");
      expect(imagesPage).toContain('fetch("/api/backoffice/content", {\n        method: "PUT"');

      expect(generated.envExample).not.toMatch(/CLOUDINARY|AWS_S3/);
      expect(generated.setupInstructions).not.toContain("Produkter");
    }
  });

  it("matches the pre-split master output byte for byte", () => {
    const cases = [
      generateBackofficeFiles(emptyManifest),
      generateBackofficeFiles(emptyManifest, "säker-lösenfras"),
      generateBackofficeFiles(populatedManifest),
      generateBackofficeFiles(populatedManifest, "säker-lösenfras"),
    ];

    // Golden hashes for the complete generated artifact.
    // Change them only together with an intentional generator behavior change.
    // Senast ändrade av F-22: inga menyval eller anrop till rutter som inte genereras.
    expect(cases.map(digest)).toEqual([
      "06ef8c7578579ee1a04280a4e72911c352a35412d28ec8a2e5681d5bd719cfbd",
      "8fa7ab77e80b8c3d6fecaaa1ad9cf40abe87b8512e2db5755d3b8306d939cbd1",
      "e4ed44f93a1727da49aa0f55779ce4b1372f2b17f9f79a1893d33f38ef12503f",
      "6d31edcd0246569b9b8cc0757cff1a98cae9a672f97c78ceb205cef6a85aaf93",
    ]);
  });
});
