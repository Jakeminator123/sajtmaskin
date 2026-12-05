import { describe, expect, it } from "vitest";
import { fixFontImport } from "./font-import-fixer";

const BASELINE_LAYOUT = `import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: "Min webbplats",
  description: "Byggd med Next.js och Tailwind CSS",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="sv" className="dark" suppressHydrationWarning>
      <body className={\`\${inter.variable} antialiased\`}>{children}</body>
    </html>
  );
}
`;

const BASELINE_LAYOUT_BARE_VARIABLE = `import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="sv" suppressHydrationWarning>
      <body className={inter.variable}>{children}</body>
    </html>
  );
}
`;

describe("fixFontImport — variant font materialization", () => {
  const editorialVariant = { scaffoldId: "landing-page", variantId: "editorial-lux" };

  it("uses the chosen look on a scaffold baseline and preserves it on a later pass", () => {
    const result = fixFontImport(BASELINE_LAYOUT, "app/layout.tsx", {
      ...editorialVariant, lookFontPair: { heading: "Playfair Display", body: "Inter" },
    });
    expect(result.code).toContain('import { Playfair_Display, Inter } from "next/font/google"');
    expect(fixFontImport(result.code, "app/layout.tsx", editorialVariant).code).toBe(result.code);
  });

  it("preserves an explicitly chosen all-Inter look across later variant passes", () => {
    const result = fixFontImport(BASELINE_LAYOUT, "app/layout.tsx", {
      lookFontPair: { heading: "Inter", body: "Inter" },
    });
    expect(result.code).toContain("const fontSans = Inter(");
    expect(fixFontImport(result.code, "app/layout.tsx", editorialVariant).code).toBe(result.code);
  });

  it("leaves customer-directed typography and layouts with custom font uses intact", () => {
    expect(fixFontImport(BASELINE_LAYOUT, "app/layout.tsx", {
      ...editorialVariant, lookFontPair: null,
    }).code).toBe(BASELINE_LAYOUT);
    const customLayout = BASELINE_LAYOUT.replace("inter.variable", "inter.className");
    expect(fixFontImport(customLayout, "app/layout.tsx", editorialVariant).code).toBe(customLayout);
  });

  it("materializes editorial-lux pair (Cormorant_Garamond + Raleway) into baseline layout", () => {
    const result = fixFontImport(BASELINE_LAYOUT, "app/layout.tsx", {
      scaffoldId: "landing-page",
      variantId: "editorial-lux",
    });
    expect(result.fixed).toBe(true);
    expect(result.code).toContain(
      'import { Cormorant_Garamond, Raleway } from "next/font/google";',
    );
    expect(result.code).toContain(
      'const fontDisplay = Cormorant_Garamond({ subsets: ["latin"], variable: "--font-display", display: "swap" });',
    );
    expect(result.code).toContain(
      'const fontSans = Raleway({ subsets: ["latin"], variable: "--font-sans", display: "swap" });',
    );
    expect(result.code).toContain(
      "${fontDisplay.variable} ${fontSans.variable} antialiased",
    );
    expect(result.code).not.toMatch(/\bInter\b/);
    expect(result.code).not.toMatch(/\binter\.variable\b/);
    expect(
      result.fixes.some((fix) => fix.fixer === "variant-font-materializer"),
    ).toBe(true);
  });

  it("rewrites bare className={inter.variable} to template-literal pair when materializing", () => {
    const result = fixFontImport(
      BASELINE_LAYOUT_BARE_VARIABLE,
      "app/layout.tsx",
      { scaffoldId: "landing-page", variantId: "editorial-lux" },
    );
    expect(result.fixed).toBe(true);
    expect(result.code).toContain(
      "className={`${fontDisplay.variable} ${fontSans.variable}`}",
    );
    expect(result.code).not.toContain("className={inter.variable}");
  });

  it("materializes corporate-grid pair onto distinct CSS variables when both fonts share a category", () => {
    const result = fixFontImport(BASELINE_LAYOUT, "app/layout.tsx", {
      scaffoldId: "landing-page",
      variantId: "corporate-grid",
    });
    expect(result.fixed).toBe(true);
    expect(result.code).toContain(
      'import { Manrope, Inter } from "next/font/google";',
    );
    expect(result.code).toContain(
      'const fontDisplay = Manrope({ subsets: ["latin"], variable: "--font-display", display: "swap" });',
    );
    expect(result.code).toContain(
      'const fontSans = Inter({ subsets: ["latin"], variable: "--font-sans", display: "swap" });',
    );
    expect(result.code).not.toMatch(/\binter\.variable\b/);
  });

  it("materializes the registered starter-neutral Geist pair in the baseline layout", () => {
    const result = fixFontImport(BASELINE_LAYOUT, "app/layout.tsx", {
      scaffoldId: "base-nextjs",
      variantId: "starter-neutral",
    });
    expect(result.fixed).toBe(true);
    expect(result.code).toContain('import { Geist } from "next/font/google";');
    expect(result.code).toContain('const fontSans = Geist(');
    expect(result.code).toContain('${fontSans.variable} antialiased');
  });

  it("preserves Geist already used by a generated layout", () => {
    const layout = BASELINE_LAYOUT.replaceAll("Inter", "Geist").replaceAll("inter", "geist");
    const result = fixFontImport(layout, "app/layout.tsx");
    expect(result.fixed).toBe(false);
    expect(result.code).toBe(layout);
  });

  it("continues to apply the preview fallback for Geist Mono", () => {
    const layout = BASELINE_LAYOUT.replaceAll("Inter", "Geist_Mono");
    const result = fixFontImport(layout, "app/layout.tsx");
    expect(result.code).toContain('import { JetBrains_Mono } from "next/font/google";');
    expect(result.code).toContain('const inter = JetBrains_Mono(');
  });

  it("is a no-op when variantId is unknown", () => {
    const result = fixFontImport(BASELINE_LAYOUT, "app/layout.tsx", {
      scaffoldId: "landing-page",
      variantId: "this-variant-does-not-exist",
    });
    expect(result.fixed).toBe(false);
    expect(result.code).toBe(BASELINE_LAYOUT);
  });

  it("is a no-op when variantId/scaffoldId are absent", () => {
    const result = fixFontImport(BASELINE_LAYOUT, "app/layout.tsx");
    expect(result.fixed).toBe(false);
    expect(result.code).toBe(BASELINE_LAYOUT);
  });

  it("is a no-op when layout does not match the baseline Inter pattern", () => {
    const layoutAlreadyShaped = `import { Cormorant_Garamond, Raleway } from "next/font/google";

const fontDisplay = Cormorant_Garamond({ subsets: ["latin"], variable: "--font-display" });
const fontSans = Raleway({ subsets: ["latin"], variable: "--font-sans" });

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="sv">
      <body className={\`\${fontDisplay.variable} \${fontSans.variable}\`}>{children}</body>
    </html>
  );
}
`;
    const result = fixFontImport(layoutAlreadyShaped, "app/layout.tsx", {
      scaffoldId: "landing-page",
      variantId: "editorial-lux",
    });
    // No materialization triggered — layout is not the baseline. The
    // existing import-augmentation path may still emit a fix, but the
    // const block must not be rewritten.
    expect(result.code).not.toContain('const inter = Inter');
    expect(result.code).toContain("const fontDisplay = Cormorant_Garamond");
  });

  it("does not run on non-layout files", () => {
    const result = fixFontImport(BASELINE_LAYOUT, "app/page.tsx", {
      scaffoldId: "landing-page",
      variantId: "editorial-lux",
    });
    expect(result.fixed).toBe(false);
    expect(result.code).toBe(BASELINE_LAYOUT);
  });
});
