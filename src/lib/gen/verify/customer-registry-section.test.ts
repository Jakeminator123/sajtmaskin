import type { Page } from "playwright-core";
import { createElement, type ComponentType } from "react";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SaasHero } from "@/lib/sajtmaskin-registry/blocks/saas-hero";
import { PricingSection } from "@/lib/sajtmaskin-registry/blocks/pricing-section";
import { FaqAccordion } from "@/lib/sajtmaskin-registry/blocks/faq-accordion";
import { describe, expect, it } from "vitest";
import { verifyAcceptedRegistrySource } from "@/lib/gen/orchestrate/source-receipt";
import { rebindVersionRegistrySourceParts } from "@/lib/gen/context/version-registry-source";
import { registryChoiceCustomerOrder, type AcceptedRegistryChoice } from "@/lib/openclaw/registry-choice";
import { resolveAcceptedRegistryBlock } from "@/lib/openclaw/registry-choice.server";
import { prepareRegistrySection, digestRegistryContent, registryLinkContent } from "@/lib/sajtmaskin-registry/customer-section";
import { readRegistryInstallation } from "@/lib/sajtmaskin-registry/installation";
import { collectCustomerRenderObservation } from "./customer-render-browser";
import { assessCustomerRender, createCustomerRenderPlan, readAcceptedRegistryRenderTarget } from "./customer-render-evidence";

const choice = {
  itemId: "@sajtmaskin/restaurant-menu-tabs", route: "/meny", section: "Meny",
  versionId: "base", filesRevision: "a".repeat(32), planRevision: "b".repeat(64),
} satisfies AcceptedRegistryChoice;
const pageFile = { path: "app/meny/page.tsx", language: "tsx", content:
  'export default function Page(){return <main><section id="meny"><h2>Meny</h2><h3>Middag</h3>' +
  '<p>Rostad aubergine</p><p>199 kr</p></section><footer>Öppet hela sommaren</footer></main>}' };
const block = resolveAcceptedRegistryBlock(choice, { ...choice, routes: [choice.route] }, [pageFile])!;
const resultFileRevision = "c".repeat(32);
const menuDraft = 'import { RestaurantMenuTabs } from "@/components/blocks/restaurant-menu-tabs";' +
  'export default function Page(){return <RestaurantMenuTabs title="Meny" categories={[{id:"middag", title:"Middag", dishes:[{id:"aubergine", name:"Rostad aubergine", price:"199 kr"}]}]} />}';
const preparedMenu = prepareRegistrySection(block, pageFile.content, menuDraft)!;
const mountedMenuPage = { ...pageFile, content: preparedMenu.content };
const manifest = { path: "package.json", content: '{"dependencies":{"radix-ui":"1.8.1"}}' };
const sourceReceipt = verifyAcceptedRegistrySource(block, [mountedMenuPage, ...block.files, manifest], choice.planRevision, preparedMenu);
const storePart = { type: "version-accepted-registry-source", versionId: "result", filesRevision: resultFileRevision, ...sourceReceipt };
const readInput = {
  uiParts: [storePart], versionId: "result", filesRevision: resultFileRevision, planRevision: choice.planRevision,
  filesJson: JSON.stringify([mountedMenuPage, ...block.files]),
};
const menuTarget = { itemId: choice.itemId, route: choice.route, contentDigests: [digestRegistryContent("Rostad aubergine")] };

describe("visible source-verified menu", () => {
  it("binds the source-only receipt to the exact result version, file revision and plan", () => {
    expect(sourceReceipt).toMatchObject({ resultFile: pageFile.path, renderVerification: "pending" });
    expect(readAcceptedRegistryRenderTarget(readInput)).toEqual(menuTarget);
    expect(readAcceptedRegistryRenderTarget({ ...readInput, filesRevision: "d".repeat(32) })).toBeNull();
    expect(readAcceptedRegistryRenderTarget({ ...readInput, planRevision: "e".repeat(64) })).toBeNull();
    expect(readAcceptedRegistryRenderTarget({ ...readInput, versionId: choice.versionId })).toBeUndefined();
    expect(readAcceptedRegistryRenderTarget({ ...readInput, filesJson: JSON.stringify([pageFile]) })).toBeNull();
  });

  it("rechecks the same menu after repair without giving stale data a valid binding", () => {
    const filesRevision = "f".repeat(32);
    const rebind = (uiParts: unknown) =>
      rebindVersionRegistrySourceParts(uiParts, readInput.versionId, readInput.filesRevision, filesRevision);
    const repairedInput = { ...readInput, filesRevision };
    expect(readAcceptedRegistryRenderTarget({ ...repairedInput, uiParts: rebind([storePart]) }))
      .toEqual(menuTarget);
    expect(readAcceptedRegistryRenderTarget({ ...repairedInput, uiParts: rebind([{ ...storePart, filesRevision }]) }))
      .toBeNull();
    expect(readAcceptedRegistryRenderTarget({ ...repairedInput, uiParts: rebind([storePart, storePart]) }))
      .toBeNull();
    expect(readAcceptedRegistryRenderTarget({ ...repairedInput, uiParts: rebind([{ ...storePart, versionId: "other" }]) }))
      .toBeUndefined();
  });

  it("separates a source-installed null render from a visible menu on both widths", async () => {
    const plan = createCustomerRenderPlan({
      prompt: registryChoiceCustomerOrder(choice), isFollowUp: true,
      acceptedRegistrySection: readAcceptedRegistryRenderTarget(readInput) ?? undefined,
    });
    expect(plan.checks).toContainEqual({ kind: "accepted_registry_section", value: choice.itemId, routes: [choice.route],
      registryContentDigests: menuTarget.contentDigests });
    const base = "https://preview.example/chat";
    const page = { url: () => base + choice.route, evaluate: async (run: () => unknown) => run() } as unknown as Page;
    const rects = () => [new DOMRect(10, 10, 170, 20)];
    const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
    const elementRects = Object.getOwnPropertyDescriptor(Element.prototype, "getClientRects");
    Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: rects });
    Object.defineProperty(Element.prototype, "getClientRects", { configurable: true, value: rects });
    const menuHtml = (id: string, dishStyle = "visibility:visible") =>
      `<section style="visibility:visible" data-sajtmaskin-registry-menu="${id}">
        <p data-sajtmaskin-menu-dish-name style="${dishStyle}">Rostad aubergine</p>
      </section>`;
    const receipt = async (desktop: string, mobile?: string, renderPlan = plan) => {
      const observations = [];
      for (const [viewport, html] of [["desktop", desktop], ["mobile", mobile]] as const) {
        if (html === undefined) continue;
        // Empty categories return null, leaving unrelated site chrome visible.
        document.body.innerHTML = '<main style="visibility:visible"><h1 style="visibility:visible">Kajbordet</h1>' + html + '</main>';
        const row = await collectCustomerRenderObservation({
          page, previewUrl: base, expectedRoute: choice.route, viewport, plan: renderPlan, hasErrorOverlay: () => false,
        });
        if (row) observations.push(row);
      }
      return assessCustomerRender({ plan: renderPlan, observations, startRoute: "/" });
    };
    try {
      const visible = menuHtml(choice.itemId);
      expect(await receipt("", "")).toMatchObject({ status: "mismatch" });
      expect(await receipt(visible, menuHtml(choice.itemId, "display:none"))).toMatchObject({
        status: "mismatch", checks: expect.arrayContaining([expect.objectContaining({ viewport: "mobile", status: "missing" })]),
      });
      expect(await receipt(menuHtml("@sajtmaskin/restaurant-menu-list"), visible)).toMatchObject({ status: "mismatch" });
      expect(await receipt(visible)).toMatchObject({ status: "unverified" });
      expect(await receipt(visible, visible)).toMatchObject({ status: "passed" });
      const sectionId = "@sajtmaskin/pricing-section";
      const matchingPlan: typeof plan = {
        ...plan, checks: [{ kind: "accepted_registry_section", value: sectionId, routes: [choice.route],
          registryContentDigests: [
            digestRegistryContent("199 kr per månad"),
            digestRegistryContent(registryLinkContent("Välj & boka", "/boka?ref=abc&source=pris")),
          ] }],
      };
      const pricingHtml = `<section style="visibility:visible" data-sajtmaskin-registry-section="${sectionId}">
        <h2 style="visibility:visible">Abonnemang</h2>
        <p data-sajtmaskin-registry-content style="visibility:visible">199 kr per månad</p>
        <a data-sajtmaskin-registry-link style="visibility:visible" href="/boka?ref=abc&amp;source=pris">Välj &amp; boka</a>
      </section>`;
      expect(await receipt(pricingHtml, pricingHtml, matchingPlan)).toMatchObject({ status: "passed" });
      expect(await receipt(pricingHtml, pricingHtml.replace("199 kr per månad", "999 kr per månad"), matchingPlan))
        .toMatchObject({ status: "mismatch" });
      expect(await receipt(pricingHtml, pricingHtml.replace("&amp;source", "&amp;amp;source"), matchingPlan))
        .toMatchObject({ status: "mismatch" });
      expect(await receipt(pricingHtml, pricingHtml.replace('style="visibility:visible" href', 'aria-disabled="true" style="visibility:visible" href'), matchingPlan))
        .toMatchObject({ status: "mismatch" });
    } finally {
      if (rangeRects) Object.defineProperty(Range.prototype, "getClientRects", rangeRects);
      else Reflect.deleteProperty(Range.prototype, "getClientRects");
      if (elementRects) Object.defineProperty(Element.prototype, "getClientRects", elementRects);
      else Reflect.deleteProperty(Element.prototype, "getClientRects");
      document.body.innerHTML = "";
    }
  });
});

describe("registry section mounting with customer data", () => {
  const original = '"use client";\nexport default function Page() { return <main><p>Behåll supporten.</p>' +
    '<section id="priser"><h2>Abonnemang</h2><article><h3>Bas</h3><p>199 kr</p></article>' +
    '<article><h3>Team</h3><p>249 kr</p></article></section><p>Behåll fotnoten.</p></main>; }';
  const priceFile = { path: "app/page.tsx", content: original, language: "tsx" };
  const priceChoice = { ...choice, itemId: "@sajtmaskin/pricing-section", section: "Priser", route: "/" } as const;
  const priceBase = { ...priceChoice, routes: ["/"] };
  // Resolve from the actual registered source revision.
  const priceBlock = resolveAcceptedRegistryBlock({ ...priceChoice, sourceRevision: readRegistryInstallation(priceChoice.itemId)!.sourceRevision },
    priceBase, [priceFile])!;
  const proposed = (title: string, a: string, b: string) =>
    `import { PricingSection } from "${priceBlock.entryImport}"; export default () => <main>` +
    `<PricingSection title=${JSON.stringify(title)} tiers={[{name:"Bas",price:"${a}"},{name:"Team",price:"${b}"}]} />` +
    "<p>Tappade den gamla kringtexten.</p></main>;";

  it("rejects demo data and reversed customer price pairs", () => {
    expect(prepareRegistrySection(priceBlock, original, proposed("Demo", "999 kr", "749 kr"))).toBeNull();
    expect(prepareRegistrySection(priceBlock, original, proposed("Abonnemang", "249 kr", "199 kr"))).toBeNull();
  });

  it.each([
    { oldHref: '"/boka?ref=abc&amp;source=pris"', href: "/boka?ref=abc&source=pris", key: "source" },
    { oldHref: '{"/boka?ref=abc&amp;source=pris"}', href: "/boka?ref=abc&amp;source=pris", key: "amp;source" },
  ])("preserves the React-rendered URL and label from href=$oldHref", ({ oldHref, href, key }) => {
    const label = "Välj årsplan & boka";
    const original = 'export default () => <main><section id="priser"><h2>Tj&auml;nster &amp; priser</h2><h3>Bas</h3>' +
      `<p>199 kr</p><a href=${oldHref}>Välj &#xE5;rsplan &amp; boka</a></section></main>;`;
    const proposed = `import { PricingSection } from "${priceBlock.entryImport}"; export default () =>` +
      `<PricingSection title="Tj&auml;nster &amp; priser" tiers={[${JSON.stringify({name:"Bas",price:"199 kr",action:{label,href}})}]} />;`;
    const prepared = prepareRegistrySection(priceBlock, original, proposed)!;
    expect(prepared.visible).toEqual(["199 kr", registryLinkContent(label, href)]);
    expect(prepareRegistrySection(priceBlock, original, proposed.replace("ref=abc", "ref=ändrad"))).toBeNull();

    function compilePage(source: string): ComponentType {
      const { outputText } = ts.transpileModule(source, { fileName: "page.tsx", compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext,
      } });
      const exports: { default?: ComponentType } = {};
      // Execute only the two fixed test pages, with a closed set of local modules.
      new Function("require", "exports", outputText)((name: string) => {
        if (name === "react/jsx-runtime") return jsxRuntime;
        if (name === priceBlock.entryImport) return { PricingSection };
        throw new Error(`Unexpected fixture import ${name}`);
      }, exports);
      return exports.default!;
    }
    const renderedLinks = [original, prepared.content].map((source) => {
      const view = render(createElement(compilePage(source)));
      try {
        expect(screen.getByRole("heading", { name: "Tjänster & priser" })).toBeDefined();
        const raw = screen.getByRole("link", { name: label }).getAttribute("href");
        return { raw, params: Object.fromEntries(new URL(raw!, "https://example.test").searchParams) };
      } finally {
        view.unmount();
      }
    });
    expect(renderedLinks).toEqual([
      { raw: href, params: { ref: "abc", [key]: "pris" } },
      { raw: href, params: { ref: "abc", [key]: "pris" } },
    ]);
  });

  it("retains the exact surroundings and verifies the final mounted page", () => {
    const prepared = prepareRegistrySection(priceBlock, original, proposed("Abonnemang", "199 kr", "249 kr"))!;
    expect(prepared.content).toContain('<main><p>Behåll supporten.</p><CustomerRegistryBlock');
    expect(prepared.content).toContain('<p>Behåll fotnoten.</p></main>');
    expect(prepared.content).not.toContain('Tappade den gamla kringtexten.');
    expect(prepared.content).toContain('id={"priser"}');
    const dependencies = { path: "package.json", content: JSON.stringify({ dependencies:
      Object.fromEntries(priceBlock.packages.map((name) => [name, "1.0.0"])) }) };
    const final = [{ ...priceFile, content: prepared.content }, ...priceBlock.files, dependencies];
    expect(verifyAcceptedRegistrySource(priceBlock, final, priceChoice.planRevision, prepared, "d".repeat(64)))
      .toMatchObject({ contentDigests: [digestRegistryContent("199 kr"), digestRegistryContent("249 kr")], resultPlanRevision: "d".repeat(64) });
    expect(verifyAcceptedRegistrySource(priceBlock, [{ ...final[0]!, content: prepared.content.replace("Behåll supporten.", "Ändrad.") },
      ...final.slice(1)], priceChoice.planRevision, prepared)).toBeNull();
  });
});

describe("customer data in the registry components", () => {
  it("renders the accepted hero, price cards and expandable FAQ with their supplied content", () => {
    try {
      render(createElement("main", null,
        createElement(SaasHero, {
          title: "Nästa station", primaryAction: { label: "Boka plats", href: "/boka" },
        }),
        createElement(PricingSection, {
          title: "Abonnemang", tiers: [{ name: "Bas", price: "230 kr per månad" }],
        }),
        createElement(FaqAccordion, {
          title: "Hjälp", items: [{ question: "Hur når jag er?", answer: "Ring 010-123 44 00." }],
        }),
      ));
      expect(screen.getByRole("heading", { name: "Nästa station", level: 1 })
        .closest("[data-sajtmaskin-registry-section]")?.getAttribute("data-sajtmaskin-registry-section")).toBe("@sajtmaskin/saas-hero");
      expect(screen.getByRole("link", { name: "Boka plats" }).getAttribute("href")).toBe("/boka");
      expect(screen.getByText("230 kr per månad").closest("#pricing")).not.toBeNull();
      const question = screen.getByRole("button", { name: "Hur når jag er?" });
      expect(question.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(question);
      expect(question.getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByText("Ring 010-123 44 00.").closest("#faq")).not.toBeNull();
    } finally {
      cleanup();
    }
  });
});
