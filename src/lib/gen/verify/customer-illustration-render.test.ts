import { chromium } from "playwright-core";
import { describe, expect, it } from "vitest";
import { FOCUS_POINT_MARKER } from "@/lib/builder/focus-point-prompt";
import { collectCustomerRenderObservation, customerFocusRoute } from "./customer-render-browser";
import { assessCustomerRender, createCustomerRenderPlan } from "./customer-render-evidence";

const previewUrl = "https://preview.example.test/12345678-4321-4abc-8012-bbbbbbbbbbbb";
const route = "/utstallning";
const captureUrl = previewUrl + route;
const selector = "#exhibit-waves > figure > svg > path";
const title = "Ny våg";

function order(request: string, markerSelector = selector, finalUrl = captureUrl) {
  return `${request}

${FOCUS_POINT_MARKER}
Källa: ${previewUrl}
- Punkt 1: x=40%, y=25%, viewport=1000x800
  - Slutlig capture-URL: ${finalUrl}
  - DOM-träff: <path>
  - CSS-selector: ${markerSelector}`;
}

function planFor(prompt: string) {
  return createCustomerRenderPlan({ prompt, isFollowUp: true,
    resolveFocusRoute: (url) => customerFocusRoute(previewUrl, url) });
}

describe("render receipt for a marked illustration", () => {
  it("uses the marked subpage and keeps unobserved replacement and interaction separate from measured text", () => {
    const plan = planFor(order(`Gör om omslaget så det står "${title}" istället och gör det interaktivt.`));
    expect(plan.focusedIllustration).toMatchObject({
      route, target: { anchor: "exhibit-waves", selector, text: title }, replacement: true, interaction: true,
    });
    const observations = (["desktop", "mobile"] as const).map((viewport) => ({
      route, viewport, openingHours: false, present: [], illustration: { requestedPresent: true, previousPresent: false },
    }));
    const receipt = assessCustomerRender({ plan, observations, startRoute: "/" });
    expect(receipt.status).toBe("unverified");
    expect(receipt.behaviors).toEqual([
      { kind: "illustration_text", route, status: "passed" },
      { kind: "illustration_replacement", route, status: "unverified" },
      { kind: "illustration_interaction", route, status: "unverified" },
    ]);
  });

  it("rejects foreign paths, unpinned routes, and multiple marked points", () => {
    const request = `Ändra illustrationen så det står "${title}".`;
    const foreign = planFor(order(request, selector, "https://other.example.test/utstallning"));
    expect(foreign.focusedIllustration?.route).toBeNull();
    const unpinned = createCustomerRenderPlan({ prompt: order(request), isFollowUp: true });
    expect(unpinned.focusedIllustration?.route).toBeNull();
    const multiple = planFor(order(request) + "\n- Punkt 2: x=12%, y=15%, viewport=1000x800\n  - CSS-selector: #different > svg");
    expect(multiple.focusedIllustration?.target).toBeUndefined();
    for (const plan of [foreign, unpinned, multiple]) {
      expect(assessCustomerRender({ plan, observations: [], startRoute: "/" }).status).toBe("unverified");
    }
  });

  it("keeps a separate logo hover request out of the illustration interaction", () => {
    const plan = planFor(order(`Ändra illustrationen så det står "${title}". Ge loggan skimmer vid hover.`));
    expect(plan.motion?.target).toBe("brand");
    expect(plan.focusedIllustration).toMatchObject({ interaction: false, target: { text: title } });
  });

  it("uses the second quoted value as the new SVG text in a replacement", () => {
    const plan = planFor(order(`Ändra text "Gammal våg" till "${title}".`));
    expect(plan.focusedIllustration).toMatchObject({
      replacement: true, target: { text: title, previousText: "Gammal våg" },
    });
  });

  it.each(["#exhibit-waves > svg", "#exhibit-waves"])(
    "uses annotated SVG selector %s when the old leaf selector cannot identify an SVG", (selector) => {
    const annotation = JSON.stringify({ selector, name: null, text: null, sourcePath: null });
    const plan = planFor(order(`Ändra så det står "${title}".`, "#outline") + "\n  - SVG-träff: " + annotation);
    expect(plan.focusedIllustration?.target).toMatchObject({
      selector, anchor: "exhibit-waves", text: title,
    });
  });
});

const executablePath = process.env.SAJTMASKIN_TEST_CHROMIUM_PATH;
it.skipIf(!executablePath)("reads actual SVG text and fails closed on wrong text or ambiguous targets in Chromium", async () => {
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage();
    const plan = planFor(order(`Byt titeln från "Gammal våg" till "${title}".`));
    const renderPage = async (body: string, activePlan = plan) => {
      await page.unrouteAll();
      await page.route(captureUrl, (target) => target.fulfill({ contentType: "text/html; charset=utf-8", body }));
      await page.goto(captureUrl);
      const read = async (viewport: "desktop" | "mobile") => {
        await page.setViewportSize({ width: viewport === "desktop" ? 1024 : 390, height: 768 });
        return collectCustomerRenderObservation({
          page, previewUrl, expectedRoute: route, viewport, plan: activePlan, hasErrorOverlay: () => false,
        });
      };
      const observations = [await read("desktop"), await read("mobile")].filter((row) => row !== null);
      return assessCustomerRender({ plan: activePlan, observations, startRoute: "/" });
    };
    const render = (svgText: string, extra = "", wrapper = "figure", activePlan = plan) => renderPage(`
        <main><p>${title}</p><div id="gallery"></div></main>
        <script>
          const entries = [{ slug: "waves" }, { slug: "cliffs" }];
          for (const { slug } of entries) {
            const node = document.createElement("article");
            node.id = ["exhibit", slug].join("-");
            node.innerHTML = slug === "waves" ? ${JSON.stringify(
              `<${wrapper}><svg id="own-svg" aria-hidden="true" width="300" height="90" xmlns="http://www.w3.org/2000/svg"><path d="M1 1L2 2"/>${svgText}</svg></${wrapper}>${extra}`,
            )} : '<svg width="300" height="90"><text x="12" y="25">${title}</text></svg>';
            document.querySelector("#gallery").append(node);
          }
        </script>`, activePlan);
    const validText = '<text x="12" y="25">Ny <tspan>våg</tspan></text>';
    expect((await render(validText)).status).toBe("passed");
    expect((await render(validText, "", "section")).status).toBe("unverified");
    const annotatedOrder = order(`Ändra så det står "${title}".`, "#outline");
    const ownSvg = planFor(annotatedOrder + '\n  - SVG-träff: {"selector":"#own-svg"}');
    expect((await render(validText, "", "section", ownSvg)).status).toBe("passed");
    const stale = '<text x="12" y="45">Gammal våg</text>';
    expect((await render(validText + stale)).behaviors?.map(({ status }) => status)).toEqual(["passed", "mismatch"]);
    expect((await render(stale)).behaviors?.map(({ status }) => status)).toEqual(["mismatch", "mismatch"]);
    expect((await render(stale + '<text fill="transparent" x="12" y="25">Ny våg</text>')).status).toBe("mismatch");
    const hiddenText = '<text x="12" y="25">Ny <tspan style="display:none">våg</tspan></text>';
    expect((await render(hiddenText + '<defs>' + validText + '</defs><title>Ny våg</title>')).status).toBe("mismatch");
    expect((await render(validText, '<div id="exhibit-waves"></div>')).status).toBe("unverified");
    expect((await render(validText, '<svg width="100" height="60"></svg>', "section")).status).toBe("unverified");

    const indexedSvg = "#gallery > svg:nth-of-type(1)";
    const indexedOrder = order(`Ändra så det står "${title}".`, indexedSvg + " > path");
    const oldMarker = planFor(indexedOrder);
    const newMarker = planFor(indexedOrder + '\n  - SVG-träff: ' + JSON.stringify({ selector: indexedSvg }));
    const cover = (text: string) => `<svg width="300" height="90"><path d="M1 1L2 2"/>${text}</svg>`;
    const neighbor = cover(validText);
    for (const activePlan of [oldMarker, newMarker]) {
      for (const remaining of [neighbor, neighbor + cover(stale)]) {
        const receipt = await renderPage(`<main><p>Galleri</p><div id="gallery">${remaining}</div></main>`, activePlan);
        expect(receipt.behaviors).toEqual([{ kind: "illustration_text", route, status: "unverified" }]);
      }
    }
  } finally {
    await browser.close();
  }
}, 20_000);
