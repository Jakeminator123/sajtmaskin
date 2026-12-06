import type { Page } from "playwright-core";
import { describe, expect, it, vi } from "vitest";
import { collectCustomerRenderObservation } from "./customer-render-browser";
import {
  assessCustomerRender, createCustomerRenderPlan, observeCustomerRender,
} from "./customer-render-evidence";

const oldHeading = "Ge din förstärkare ett andra liv";
const newHeading = "När ljudet får nytt liv";
const email = "verkstad@tennochton.example";
const tennF1 = 'Byt exakt den synliga huvudrubriken från "Ge din förstärkare ett andra liv" till "När ljudet får nytt liv". Ändra bara den synliga huvudrubriken. Behåll allt annat.';
const tennF2 = 'Förädla bara startsidans öppningssektion till en modern, redaktionell tolkning av en restaurerad analog mätpanel. Låt rubrik och text stå till vänster och en egen signalillustration stå till höger på desktop. Stapla naturligt på mobil. Lägg i signalillustrationen två tydliga kontroller "Före service" och "Efter service" som faktiskt byter kurva och läsbart statusläge med mus och tangentbord. Använd befintlig kod, SVG och CSS utan nya npm-beroenden. Sätt den synliga huvudrubriken exakt till "När ljudet får nytt liv" i samma öppningssektion eftersom förra ändringen inte sparades. Behåll ordmärket Tenn & Ton, menyn och ankaren, "Se hur vi jobbar", 399 kr, 7–10 arbetsdagar och verkstad@tennochton.example. Lämna övriga sektioners innehåll och form orörda.';
const namedFacts = 'Sätt den synliga huvudrubriken exakt till "När ljudet får nytt liv". Behåll priset för Felsökning på 399 kr och behåll besked inom 7–10 arbetsdagar och verkstad@tennochton.example.';
const viewports = ["desktop", "mobile"] as const;

function assess(prompt: string, input: { headings?: string[]; factBlocks?: string[]; textComplete?: boolean }) {
  const plan = createCustomerRenderPlan({ prompt, isFollowUp: true, knownRoutes: ["/"] });
  const observations = viewports.map((viewport) => observeCustomerRender(plan, { route: "/", viewport }, {
    text: [newHeading, ...(input.factBlocks ?? []), email].join(" "),
    mailLinks: [email],
    primaryHeadings: input.headings,
    factBlocks: input.factBlocks,
    textComplete: input.textComplete,
  }));
  return assessCustomerRender({ plan, observations, startRoute: "/" });
}

describe("visible exact headings and explicitly retained facts", () => {
  it.each([
    { headings: [newHeading], expected: "passed", observed: "present" },
    { headings: [oldHeading], expected: "mismatch", observed: "missing" },
    { headings: [], expected: "mismatch", observed: "missing" },
    { headings: [newHeading, oldHeading], expected: "unverified", observed: "unobserved" },
    { headings: undefined, expected: "unverified", observed: "unobserved" },
  ])("assesses the exact Tenn F1 using H1 evidence $headings", ({ headings, expected, observed }) => {
    const result = assess(tennF1, { headings });
    expect(result.status).toBe(expected);
    expect(result.checks).toEqual(viewports.map((viewport) => ({
      kind: "requested_h1", route: "/", viewport, status: observed,
    })));
  });

  it("fails exact Tenn F2 if the heading is in prose and the price is changed despite correct email", () => {
    const result = assess(tennF2, {
      headings: [oldHeading], factBlocks: ["Felsökning från 999 kr", "Besked inom 7–10 arbetsdagar"],
    });
    expect(result.status).toBe("mismatch");
    for (const viewport of viewports) {
      expect(result.checks).toEqual(expect.arrayContaining([
        { kind: "requested_h1", route: "/", viewport, status: "missing" },
        { kind: "preserved_price", route: "/", viewport, status: "missing" },
        { kind: "preserved_lead_time", route: "/", viewport, status: "unobserved" },
        { kind: "preserved_contact", route: "/", viewport, status: "present" },
      ]));
    }
  });

  it("keeps literal matches unverified for the original Tenn F2 when their semantic roles are not named", () => {
    const result = assess(tennF2, {
      headings: [newHeading], factBlocks: ["Presentkort 399 kr", "Transport inom 7–10 arbetsdagar"],
    });
    expect(result.status).toBe("unverified");
    expect(result.checks.map(({ kind, status }) => [kind, status])).toEqual(expect.arrayContaining([
      ["requested_h1", "present"], ["preserved_price", "unobserved"], ["preserved_lead_time", "unobserved"],
    ]));
  });

  it("finds the wrong lead time even when the exact H1, price and email are present", () => {
    const result = assess(tennF2, {
      headings: [newHeading], factBlocks: ["Felsökning 399 kr", "Besked inom 12–14 arbetsdagar"],
    });
    expect(result.status).toBe("mismatch");
    expect(result.checks).toEqual(expect.arrayContaining(viewports.map((viewport) => ({
      kind: "preserved_lead_time", route: "/", viewport, status: "missing",
    }))));
  });

  it.each([
    { blocks: ["Felsökning 399,00 kr", "Besked inom 7 till 10 arbetsdagar"], expected: "passed", observed: "present" },
    {
      blocks: ["Felsökning 999 kr", "Rabatt 399 kr", "Besked inom 12–14 arbetsdagar", "Leverans inom 7–10 arbetsdagar"],
      expected: "mismatch", observed: "missing",
    },
  ])("binds a named fact to the measured block with status $expected", ({ blocks, expected, observed }) => {
    const result = assess(namedFacts, { headings: [newHeading], factBlocks: blocks });
    expect(result.status).toBe(expected);
    expect(result.checks.filter(({ kind }) => kind === "preserved_price" || kind === "preserved_lead_time")
      .map(({ status }) => status)).toEqual(Array(4).fill(observed));
  });

  it("collects text from a visible H1 instead of a matching ARIA label or focusable paragraph", async () => {
    const plan = createCustomerRenderPlan({ prompt: tennF1, isFollowUp: true, knownRoutes: ["/"] });
    const url = "https://preview.example/test-chat";
    const page = { url: () => url, evaluate: async (run: () => unknown) => run() } as unknown as Page;
    const rects = () => [new DOMRect(10, 10, 170, 20)];
    const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
    Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: rects });
    const visibleBounds = vi.spyOn(Element.prototype, "getClientRects")
      .mockImplementation(() => rects() as unknown as DOMRectList);
    const assessDom = async (markup: string) => {
      document.body.innerHTML = '<main style="visibility:visible">' + markup + "</main>";
      document.querySelector("p")?.focus();
      const observations = await Promise.all(viewports.map((viewport) => collectCustomerRenderObservation({
        page, plan, previewUrl: url, expectedRoute: "/", viewport, hasErrorOverlay: () => false,
      })));
      return assessCustomerRender({
        plan, observations: observations.flatMap((row) => row ? [row] : []), startRoute: "/",
      }).status;
    };
    try {
      expect(await assessDom('<h1 style="visibility:visible"><span style="visibility:visible">När ljudet </span><em style="visibility:visible">får nytt liv</em></h1>'))
        .toBe("passed");
      expect(await assessDom(
        '<h1 style="visibility:visible" aria-label="' + newHeading + '">' + oldHeading + '</h1>' +
        '<p style="visibility:visible" role="heading" aria-level="1" tabindex="0">' + newHeading + '</p>',
      )).toBe("mismatch");
      expect(document.activeElement?.tagName).toBe("P");
    } finally {
      if (rangeRects) Object.defineProperty(Range.prototype, "getClientRects", rangeRects);
      else Reflect.deleteProperty(Range.prototype, "getClientRects");
      visibleBounds.mockRestore();
      document.body.innerHTML = "";
    }
  });

  it("cannot call omitted collection a missing fact", () => {
    expect(assess(tennF2, { headings: [], factBlocks: [], textComplete: false }).status).toBe("unverified");
  });
});
