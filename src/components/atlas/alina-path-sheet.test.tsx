// @vitest-environment node
import { load } from "cheerio";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildAlinaPathSheet } from "@/lib/atlas/alina-path";
import { AlinaPathView } from "./alina-path-sheet";

function render(input?: Parameters<typeof buildAlinaPathSheet>[0]) {
  return load(renderToStaticMarkup(createElement(AlinaPathView, { sheet: buildAlinaPathSheet(input) })));
}

describe("AlinaPathView", () => {
  it("shows eight numbered steps under one heading, each with its status and source links", () => {
    const $ = render();
    expect($("h1").length).toBe(1);
    expect($("h1").text()).toBe("Alinas väg till byggaren");
    const steps = $("section.vag-step");
    expect(steps.length).toBe(8);
    steps.each((index, element) => {
      const step = $(element);
      expect(step.attr("id")).toBe(`steg-${index + 1}`);
      expect(step.find("h2").first().text()).toMatch(new RegExp(`^${index + 1} `));
      expect(step.find(".vag-stephead .vag-mark").text()).toMatch(/^(Läst ur koden nu|Beskrivet, inte körbart här)$/);
      expect(step.find(".vag-sources a[href^='https://github.com/']").length).toBeGreaterThan(1);
    });
    expect($("a[href='/atlas']").length).toBeGreaterThan(0);
    expect($("a[href='/admin/kostnadsfri']").length).toBe(1);
    expect($(".vag-heading a[href$='/docs/generated/alina.generated.md']").length).toBe(1);
  });

  it("labels every scrollable text block and keeps it reachable by keyboard", () => {
    const $ = render({ style: "warm" });
    const blocks = $("pre");
    expect(blocks.length).toBe(3);
    blocks.each((_index, element) => {
      const block = $(element);
      expect(block.attr("tabindex")).toBe("0");
      expect($(`#${block.attr("aria-labelledby")}`).text().length).toBeGreaterThan(0);
    });
    expect($("pre").text()).toContain("Stil: Varm & lokal");
  });

  it("marks exactly one chosen chip per choice", () => {
    const $ = render({ theme: "transport", variant: "taxi" });
    $(".vag-chipgroup").each((_index, element) => {
      expect($(element).find("[aria-current='true']").length).toBe(1);
    });
    expect($(".vag-chipgroup [aria-current='true']").map((_index, element) => $(element).text()).get()).toContain("taxi");
  });
});
