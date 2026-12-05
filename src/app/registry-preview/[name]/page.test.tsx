// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
);
vi.mock("next/navigation", () => ({ notFound }));

import RegistryPreviewPage, { metadata } from "./page";

describe("/registry-preview/[name]", () => {
  it("indexeras inte", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("renderar exakt ett känt block utan app-chrome", async () => {
    const element = await RegistryPreviewPage({ params: Promise.resolve({ name: "pricing-section" }) });
    const html = renderToString(element);
    expect(html).toContain('data-sajtmaskin-registry-section="@sajtmaskin/pricing-section"');
    expect(html.match(/data-sajtmaskin-registry-section=/g)).toHaveLength(1);
    expect(html).toContain("Välj det paket som passar er");
  });

  // Iframen i BlockPreview kör utan skript, så rotlayoutens <noscript>-ruta
  // ritas om ingen regel gömmer den. Testet låser de tre delarna som måste
  // hänga ihop: sidans markör, regeln och att rutan ligger direkt under body.
  it("gömmer rotlayoutens noscript-ruta i den skriptlösa iframen", async () => {
    const element = await RegistryPreviewPage({ params: Promise.resolve({ name: "pricing-section" }) });
    expect(renderToString(element)).toMatch(/<main[^>]*\sdata-registry-preview(="[^"]*")?[\s>]/);

    const globalsCss = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(globalsCss).toMatch(
      /body:has\(\[data-registry-preview\]\)\s*>\s*noscript\s*\{\s*display:\s*none;\s*\}/,
    );

    const rootLayout = readFileSync(join(process.cwd(), "src/app/layout.tsx"), "utf8");
    expect(rootLayout).toMatch(/<body[^>]*>\s*<noscript>/);
    expect(rootLayout.match(/<noscript>/g)).toHaveLength(1);
  });

  it("ger notFound för okänt namn", async () => {
    await expect(
      RegistryPreviewPage({ params: Promise.resolve({ name: "finns-inte" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalledTimes(1);
  });
});
