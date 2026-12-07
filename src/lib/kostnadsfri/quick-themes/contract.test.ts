import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "cheerio";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { buildQuickBuilderFiles } from "../quick-builder-files";
import { isQuickSite, renderQuickSiteHtml } from "../quick-site";
import { prepareThemedQuickSite, quickBrandName, type ThemedQuickSite } from "../quick-site-themed";
import { html } from "./html";
import { QUICK_THEME_REGISTRY, QUICK_THEMES, type QuickTheme } from "./registry";
import type { QuickThemeSlots } from "./types";

/**
 * Kontraktet varje tema i registret måste hålla, oavsett vad temats fil gör.
 * Ett nytt tema eller en ny del i ett tema behöver ingen egen rad här.
 */

const THEMES_DIR = join(__dirname, "themes");
const HOSTILE = `<script>alert(1)</script> "citat" & 'apostrof' {1+1} <!-- x --> style="x" onload=x javascript:x`;
const TITLES = ["Snickeri", "Platsbyggd inredning", "Försäljning av byggmaterial", "Renovering av kök och badrum med eget hantverkslag",
  "VVS", "Takarbeten", "Målning", "Golvläggning", "Kakelsättning", "Plåtslageri", "Murning", "Tapetsering"];

function baseSite(themeId: QuickTheme["id"]): ThemedQuickSite {
  const site = prepareThemedQuickSite({
    companyName: "Exempelbolaget i Norr AB", industry: "Övrigt", registeredOffice: "Umeå", orgNumber: "559123-4567", registeredAt: "2015-03-01",
    businessDescription: "Bolaget ska bedriva snickeri, platsbyggd inredning och försäljning av byggmaterial.",
  })!;
  return { ...site, template: themeId, category: QUICK_THEMES[themeId].label };
}

function fixtures(theme: QuickTheme): Array<[string, ThemedQuickSite]> {
  const base = baseSite(theme.id);
  const offerings = (count: number) => TITLES.slice(0, count).map((title, index) => ({ title, description: index % 2 ? "" : `Om ${title.toLocaleLowerCase("sv-SE")}.` }));
  const list: Array<[string, ThemedQuickSite]> = [
    ...[1, 2, 5, 6, 12].map((count): [string, ThemedQuickSite] => [`${count} erbjudanden`, { ...base, offerings: offerings(count) }]),
    ["utan ort och org.nr", { ...base, place: undefined, orgNumber: undefined, founded: undefined }],
    ["fientlig text", { ...base, companyName: `${HOSTILE} AB`, heading: HOSTILE, introduction: HOSTILE, about: HOSTILE, category: "Bygg <b>&</b>", place: "<i>Umeå</i>",
      offerings: [{ title: HOSTILE, description: HOSTILE }] }],
    ["långt namn", { ...base, companyName: "Testsnickeriet Bygg- och Inredningsentreprenader i Uppland Aktiebolag", offerings: offerings(3) }],
    ["snabbredigerad rubrik", { ...base, heading: "En egen rubrik\nPå två rader" }],
    ["okänd variant", { ...base, variant: "finns-inte-langre" }],
  ];
  for (const variant of theme.variants ?? []) list.push([`variant ${variant.id}`, { ...base, variant: variant.id }]);
  return list;
}

const ALLOWED_TAGS = new Set(["html", "head", "meta", "link", "title", "style", "body", "a", "span", "header", "nav", "main", "section", "div",
  "p", "h1", "h2", "h3", "h4", "em", "strong", "br", "ol", "ul", "li", "dl", "dt", "dd", "footer", "small", "b", "i", "figure", "figcaption",
  "blockquote", "details", "summary", "table", "thead", "tbody", "tr", "th", "td", "hr", "abbr", "time", "address", "mark", "s", "sup", "sub",
  // Inline-SVG för hjältebilder, med attribut som heter likadant i JSX.
  "svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon"]);
const ALLOWED_ATTRIBUTES = /^(?:class|id|href|role|open|lang|charset|name|content|http-equiv|rel|datetime|aria-[a-z]+|viewBox|d|cx|cy|r|rx|ry|x|y|x1|x2|y1|y2|width|height|points|fill|stroke|transform|focusable)$/u;

function checkPage(page: string, label: string) {
  expect(page, label).not.toContain("<!--");
  expect(page, label).toContain(`content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"`);
  const $ = load(page);
  expect($("style").length, label).toBe(1);
  const css = $("style").text();
  expect(css, label).not.toMatch(/@import|@font-face|<\/|expression\(|javascript:|https?:/iu);
  for (const match of css.matchAll(/url\(\s*(['"]?)([^)'"]*)['"]?\s*\)/giu)) expect(match[2], label).toMatch(/^data:/u);
  // Bara kända taggar och attribut som fungerar oförändrade i JSX, aldrig tomma värden.
  $("*").each((_, element) => {
    const tag = (element as { name: string }).name;
    expect(ALLOWED_TAGS.has(tag), `${label}: <${tag}>`).toBe(true);
    for (const [name, value] of Object.entries((element as { attribs?: Record<string, string> }).attribs ?? {})) {
      expect(name, `${label}: ${name} på <${tag}>`).toMatch(ALLOWED_ATTRIBUTES);
      expect(value, `${label}: ${name} på <${tag}>`).not.toBe("");
      if (name === "href") expect(value, label).toMatch(/^#[a-z0-9-]+$|^data:,$/u);
      if (name !== "content") expect(value, label).not.toMatch(/javascript:|https?:|mailto:|tel:/iu);
    }
  });
  const ids = $("[id]").map((_, element) => $(element).attr("id")).get();
  expect(new Set(ids).size, `${label}: unika id`).toBe(ids.length);
  for (const target of $("a[href^='#']").map((_, element) => $(element).attr("href")!.slice(1)).get()) {
    expect(ids, `${label}: ankare #${target}`).toContain(target);
  }
  // Det mejlbilden fångar.
  expect($("body.themed").length, label).toBe(1);
  expect($("#rubrik").length, label).toBe(1);
  expect($(".hero .art").length, label).toBe(1);
  expect($(".wordmark").length, label).toBe(1);
  return $;
}

type CssBlock = { prelude: string; parents: string[]; body: string };

function cssBlocks(css: string): CssBlock[] {
  const blocks: CssBlock[] = [];
  const stack: string[] = [];
  let buffer = "";
  for (const char of css.replace(/\/\*[\s\S]*?\*\//gu, "")) {
    if (char === "{") { stack.push(buffer.trim()); buffer = ""; }
    else if (char === "}") { const prelude = stack.pop() ?? ""; blocks.push({ prelude, parents: [...stack], body: buffer.trim() }); buffer = ""; }
    else buffer += char;
  }
  expect(stack, "CSS har obalanserade klamrar").toHaveLength(0);
  return blocks;
}

function checkThemeCss(theme: QuickTheme) {
  if (!theme.css) return;
  const scope = new RegExp(`^\\.t-${theme.id}(?![\\w-])`, "u");
  for (const block of cssBlocks(theme.css)) {
    const label = `${theme.id}: «${block.prelude}»`;
    expect(block.body, label).not.toMatch(/@import|@font-face|expression\(|behavior\s*:|-moz-binding/iu);
    for (const match of block.body.matchAll(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/giu)) expect(match[2], label).toMatch(/^data:/u);
    if (block.prelude.startsWith("@keyframes")) {
      expect(block.prelude, label).toMatch(new RegExp(`^@keyframes ${theme.id}-[a-z0-9-]+$`, "u"));
      continue;
    }
    if (block.prelude.startsWith("@")) {
      expect(block.prelude, label).toMatch(/^@(?:media|supports|container)\b/u);
      continue;
    }
    if (block.parents.some((parent) => parent.startsWith("@keyframes"))) continue;
    for (const selector of block.prelude.split(",")) expect(selector.trim(), label).toMatch(scope);
    if (/(?:^|;)\s*animation(?:-name)?\s*:\s*(?!none)/iu.test(block.body)) {
      expect(block.parents.some((parent) => /prefers-reduced-motion:\s*no-preference/u.test(parent)), `${label}: rörelse bara vid prefers-reduced-motion: no-preference`).toBe(true);
    }
  }
}

function checkJsx(site: ThemedQuickSite, label: string) {
  const files = buildQuickBuilderFiles(site);
  for (const path of ["app/page.tsx", "app/layout.tsx"]) {
    const source = files.find((file) => file.path === path)!.content;
    expect(source, label).not.toMatch(/dangerouslySetInnerHTML|<[^>]*\s(?:class|style|for|tabindex)=/u);
    const { diagnostics } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX }, reportDiagnostics: true });
    expect(diagnostics, `${label}: ${path}`).toHaveLength(0);
  }
}

describe("temakontraktet", () => {
  it("har en fil per tema och temats id som filnamn", () => {
    const files = readdirSync(THEMES_DIR).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
    expect(files.map((file) => file.replace(/\.ts$/u, "")).sort()).toEqual(QUICK_THEME_REGISTRY.map((theme) => theme.id).sort());
    for (const file of files) {
      const source = readFileSync(join(THEMES_DIR, file), "utf-8");
      expect(source, file).toContain(`id: "${file.replace(/\.ts$/u, "")}"`);
      // Temafiler escapar allt via `html`; bara rendraren får lita på färdig markup.
      expect(source, file).not.toMatch(/trustedHtml|\.value\s*=|from "\.\.\/\.\.\/|from "node:|from "react/u);
    }
  });

  it.each(QUICK_THEME_REGISTRY.map((theme) => [theme.id, theme] as const))("%s håller kontraktet i alla utseenden", (_id, theme) => {
    checkThemeCss(theme);
    const ids = new Set<string>();
    for (const variant of theme.variants ?? []) {
      expect(variant.id).toMatch(/^[a-z0-9-]{1,32}$/u);
      expect(ids.has(variant.id), `${theme.id}: variant ${variant.id} finns två gånger`).toBe(false);
      ids.add(variant.id);
    }
    for (const [name, fixture] of fixtures(theme)) {
      for (let look = 0; look < 6; look += 1) {
        const site = JSON.parse(JSON.stringify({ ...fixture, look })) as ThemedQuickSite;
        const label = `${theme.id} · ${name} · look ${look}`;
        expect(isQuickSite(site), label).toBe(true);
        const page = renderQuickSiteHtml(site);
        const $ = checkPage(page, label);
        expect($("body").hasClass(`t-${theme.id}`), label).toBe(true);
        expect($("#rubrik").text().replace(/\s+/gu, ""), label).toBe(site.heading.replace(/\s+/gu, ""));
        expect($(".wordmark").text().toLocaleLowerCase("sv-SE"), label).toBe(quickBrandName(site.companyName).toLocaleLowerCase("sv-SE"));
        if (name === "fientlig text") expect(page, label).not.toContain("<script>alert");
        if (look === 0) checkJsx(site, label);
      }
    }
  });
});

describe("temadelarna kopplas in säkert", () => {
  const original = QUICK_THEMES.original as { slots?: QuickThemeSlots };
  const withSlots = (slots: QuickThemeSlots, run: () => void) => {
    const before = original.slots;
    original.slots = slots;
    try { run(); } finally { original.slots = before; }
  };
  const site = () => baseSite("original");

  it("ritar egna sektioner, hjältebild och kort på rätt plats och escapar texten", () => {
    withSlots({
      heroArt: (ctx) => html`<span class="egen-bild">${ctx.mark}</span>`,
      cards: (ctx) => html`${ctx.offerings.map((item) => html`<li class="w2"><h3>${item.title}</h3></li>`)}`,
      features: () => [
        { id: "galleri", placement: "after-offer", eyebrow: "Arbeten", title: "Så <b>ser</b> det ut", body: html`<p>${"<script>x</script>"}</p>` },
        { id: "galleri", placement: "after-about", eyebrow: "Dubblett", title: "Visas inte", body: html`<p>x</p>` },
        { id: "fragor", placement: "after-steps", eyebrow: "Frågor", title: "Vanliga frågor", body: html`<p>Svar</p>` },
      ],
      hideSteps: () => true,
    }, () => {
      const page = renderQuickSiteHtml(site());
      const $ = checkPage(page, "slots");
      expect($(".hero .art .egen-bild").length).toBe(1);
      expect($("section.feature").map((_, element) => $(element).attr("class")).get()).toEqual(["feature f-galleri", "feature f-fragor"]);
      expect($("#feature-galleri").text()).toBe("Så <b>ser</b> det ut");
      expect(page).not.toContain("<script>x");
      expect($("section.steps").length).toBe(0);
      expect($(".offer").next().is("section.f-galleri")).toBe(true);
    });
  });

  it("faller tillbaka på grundutförandet när en temadel kastar eller returnerar rå text", () => {
    withSlots({
      heroArt: () => { throw new Error("trasigt tema"); },
      cards: () => "<li>rå sträng</li>" as never,
      features: () => [{ id: "Ogiltigt id", placement: "after-offer", eyebrow: "", title: "x", body: html`` }],
      hideSteps: () => "ja" as never,
    }, () => {
      const page = renderQuickSiteHtml(site());
      const $ = checkPage(page, "trasiga slots");
      expect($(".hero .art .seal").length).toBe(1);
      expect(page).not.toContain("rå sträng");
      expect($("section.feature").length).toBe(0);
      expect($("section.steps").length).toBe(1);
    });
  });
});
