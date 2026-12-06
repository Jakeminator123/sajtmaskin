import { load } from "cheerio";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { buildQuickBuilderFiles } from "./quick-builder-files";
import { prepareQuickSite, renderQuickSiteHtml } from "./quick-site";

describe("editable invitation source", () => {
  it.each([
    ["A&M Café AB", "Kafé med kaffe och bakverk", "Restaurang/Café"],
    [
      "Melvins Barbershop AB",
      "Barbering och herrfrisering med klippning och rakning",
      "Frisör/Skönhet",
    ],
    ["Jakobs Vildmarkshotell", "Fiktivt boende i svensk vildmark", "Hotell/Boende"],
  ])(
    "keeps the same photos and exposes editable JSX and CSS for %s",
    (companyName, businessDescription, industry) => {
      const site = prepareQuickSite({ companyName, businessDescription, industry })!;
      const canonical = load(renderQuickSiteHtml(site));
      const files = buildQuickBuilderFiles(site);
      const source = files.find((file) => file.path === "app/page.tsx")!.content;
      expect(source).toContain("<h1");
      expect(source).toContain("className=");
      expect(source).not.toMatch(/iframe|dangerouslySetInnerHTML|data:image/);
      expect(files.find((file) => file.path === "app/globals.css")?.content).toBe(
        canonical("head style").text(),
      );
      canonical("body img").each((index, image) => {
        const file = files.find((file) => file.path === `public/bilder/foto-${index + 1}.webp`);
        const original = canonical(image).attr("src")!.split(",")[1];
        expect(file?.content === `base64:${original}`).toBe(true);
        expect(source).toContain(`/bilder/foto-${index + 1}.webp`);
      });
      expect(
        ts.transpileModule(source, {
          compilerOptions: { jsx: ts.JsxEmit.ReactJSX },
          reportDiagnostics: true,
        }).diagnostics,
      ).toHaveLength(0);
    },
  );

  it("gör ett branschtemat förslag till redigerbar JSX med temats klasser och färger", () => {
    const site = prepareQuickSite({
      companyName: "Norrlands Snickeri & Inredning AB",
      industry: "Snickeri/Inredning",
      businessDescription: "Bolaget ska bedriva snickeriverksamhet, platsbyggd inredning samt därmed förenlig verksamhet.",
      registeredOffice: "Umeå",
    })!;
    expect(site.template).toBe("bygg");
    const canonical = load(renderQuickSiteHtml(site));
    const files = buildQuickBuilderFiles(site);
    const page = files.find((file) => file.path === "app/page.tsx")!.content;
    const layout = files.find((file) => file.path === "app/layout.tsx")!.content;
    expect(layout).toContain(`className=${JSON.stringify(canonical("body").attr("class"))}`);
    expect(page).toContain("Snickeriverksamhet");
    expect(page).not.toMatch(/\sclass=|style=|dangerouslySetInnerHTML/);
    expect(files.some((file) => file.path.startsWith("public/bilder/"))).toBe(false);
    expect(files.find((file) => file.path === "app/globals.css")?.content).toBe(canonical("head style").text());
    for (const source of [page, layout]) {
      expect(
        ts.transpileModule(source, {
          compilerOptions: { jsx: ts.JsxEmit.ReactJSX },
          reportDiagnostics: true,
        }).diagnostics,
      ).toHaveLength(0);
    }
  });

  it("preserves braces and markup-like company content as literal JSX text", () => {
    const site = prepareQuickSite({
      companyName: "Jakobs Vildmarkshotell",
      industry: "Hotell/Boende",
      businessDescription: "Fiktivt boende i svensk vildmark",
    })!;
    site.heading = "Hej {1+1} <script>";
    const page = buildQuickBuilderFiles(site).find((file) => file.path === "app/page.tsx")!.content;
    expect(page).toContain("&#123;1+1&#125;");
    expect(page).not.toContain("<script>");
  });
});
