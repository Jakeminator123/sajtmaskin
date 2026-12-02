import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { verifyAcceptedRegistrySource } from "@/lib/gen/orchestrate/source-receipt";
import { rebindVersionRegistrySourceParts } from "@/lib/gen/context/version-registry-source";
import { registryChoiceCustomerOrder, type AcceptedRegistryChoice } from "@/lib/openclaw/registry-choice";
import { resolveAcceptedRegistryBlock } from "@/lib/openclaw/registry-choice.server";
import { collectCustomerRenderObservation } from "./customer-render-browser";
import { assessCustomerRender, createCustomerRenderPlan, readAcceptedRegistryRenderTarget } from "./customer-render-evidence";

const choice = {
  itemId: "@sajtmaskin/restaurant-menu-tabs", route: "/meny", section: "Meny",
  versionId: "base", filesRevision: "a".repeat(32), planRevision: "b".repeat(64),
} satisfies AcceptedRegistryChoice;
const pageFile = { path: "app/meny/page.tsx", language: "tsx", content: "" };
const block = resolveAcceptedRegistryBlock(choice, { ...choice, routes: [choice.route] }, [pageFile])!;
const resultFileRevision = "c".repeat(32);
const emptyMenuPage = {
  ...pageFile,
  content: 'import { RestaurantMenuTabs } from "@/components/blocks/restaurant-menu-tabs";' +
    'export default function Page(){return <RestaurantMenuTabs title="Meny" categories={[]} />}',
};
const manifest = { path: "package.json", content: '{"dependencies":{"radix-ui":"1.8.1"}}' };
const sourceReceipt = verifyAcceptedRegistrySource(block, [emptyMenuPage, ...block.files, manifest], choice.planRevision);
const storePart = { type: "version-accepted-registry-source", versionId: "result", filesRevision: resultFileRevision, ...sourceReceipt };
const readInput = {
  uiParts: [storePart], versionId: "result", filesRevision: resultFileRevision, planRevision: choice.planRevision,
};

describe("visible source-verified menu", () => {
  it("binds the source-only receipt to the exact result version, file revision and plan", () => {
    expect(sourceReceipt).toMatchObject({ resultFile: pageFile.path, renderVerification: "pending" });
    expect(readAcceptedRegistryRenderTarget(readInput)).toEqual({ itemId: choice.itemId, route: choice.route });
    expect(readAcceptedRegistryRenderTarget({ ...readInput, filesRevision: "d".repeat(32) })).toBeNull();
    expect(readAcceptedRegistryRenderTarget({ ...readInput, planRevision: "e".repeat(64) })).toBeNull();
    expect(readAcceptedRegistryRenderTarget({ ...readInput, versionId: choice.versionId })).toBeUndefined();
  });

  it("rechecks the same menu after repair without giving stale data a valid binding", () => {
    const filesRevision = "f".repeat(32);
    const rebind = (uiParts: unknown) =>
      rebindVersionRegistrySourceParts(uiParts, readInput.versionId, readInput.filesRevision, filesRevision);
    const repairedInput = { ...readInput, filesRevision };
    expect(readAcceptedRegistryRenderTarget({ ...repairedInput, uiParts: rebind([storePart]) }))
      .toEqual({ itemId: choice.itemId, route: choice.route });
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
    expect(plan.checks).toContainEqual({ kind: "accepted_registry_section", value: choice.itemId, routes: [choice.route] });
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
    const receipt = async (desktop: string, mobile?: string) => {
      const observations = [];
      for (const [viewport, html] of [["desktop", desktop], ["mobile", mobile]] as const) {
        if (html === undefined) continue;
        // Empty categories return null, leaving unrelated site chrome visible.
        document.body.innerHTML = '<main style="visibility:visible"><h1 style="visibility:visible">Kajbordet</h1>' + html + '</main>';
        const row = await collectCustomerRenderObservation({
          page, previewUrl: base, expectedRoute: choice.route, viewport, plan, hasErrorOverlay: () => false,
        });
        if (row) observations.push(row);
      }
      return assessCustomerRender({ plan, observations, startRoute: "/" });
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
    } finally {
      if (rangeRects) Object.defineProperty(Range.prototype, "getClientRects", rangeRects);
      else Reflect.deleteProperty(Range.prototype, "getClientRects");
      if (elementRects) Object.defineProperty(Element.prototype, "getClientRects", elementRects);
      else Reflect.deleteProperty(Element.prototype, "getClientRects");
      document.body.innerHTML = "";
    }
  });
});
