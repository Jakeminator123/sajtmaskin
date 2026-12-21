import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const launchCaptureBrowserMock = vi.hoisted(() => vi.fn());
const applyCaptureRequestGateMock = vi.hoisted(() => vi.fn(async () => {}));
const detectAndPruneChromiumCoreDumpsMock = vi.hoisted(() =>
  vi.fn(() => ({ count: 0, totalMb: 0 })),
);
const getActivePreviewSessionAsyncMock = vi.hoisted(() => vi.fn());
const fetchPreviewHostReadinessVerdictMock = vi.hoisted(() => vi.fn());
const isLiveReviewEnabledMock = vi.hoisted(() => vi.fn(() => false));
const persistLiveReviewJpegMock = vi.hoisted(() =>
  vi.fn(async () => "https://blob.example/live-review.jpg"),
);
const probeCustomerControlMock = vi.hoisted(() => vi.fn());
const probeCustomerMotionMock = vi.hoisted(() => vi.fn());
const collectCustomerRenderObservationMock = vi.hoisted(() => vi.fn());
const collectSketchRenderObservationMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/capture/browser", () => ({
  launchCaptureBrowser: launchCaptureBrowserMock,
  applyCaptureRequestGate: applyCaptureRequestGateMock,
  detectAndPruneChromiumCoreDumps: detectAndPruneChromiumCoreDumpsMock,
}));
vi.mock("@/lib/gen/preview/session-store", () => ({
  getActivePreviewSessionAsync: getActivePreviewSessionAsyncMock,
}));
vi.mock("@/lib/gen/preview/preview-host-client", () => ({
  fetchPreviewHostReadinessVerdict: fetchPreviewHostReadinessVerdictMock,
}));
vi.mock("@/lib/gen/verify/live-review", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./live-review")>();
  return {
    ...actual,
    isLiveReviewEnabled: isLiveReviewEnabledMock,
    persistLiveReviewJpeg: persistLiveReviewJpegMock,
  };
});
vi.mock("./customer-render-browser", async (importOriginal) => ({
  ...await importOriginal<typeof import("./customer-render-browser")>(),
  probeCustomerControl: probeCustomerControlMock,
  collectCustomerRenderObservation: collectCustomerRenderObservationMock,
  collectSketchRenderObservation: collectSketchRenderObservationMock,
}));
vi.mock("./customer-render-motion", () => ({ probeCustomerMotion: probeCustomerMotionMock }));

import { createCustomerRenderPlan } from "./customer-render-evidence";
import {
  detectNextErrorOverlayInBrowser,
  evaluateBrowserRuntimeIssues,
  evaluateHydrationDomLoss,
  evaluateHydrationDomLossForViewports,
  evaluateProductDomSnapshot,
  evaluateRuntimeErrors,
  capturePostcheckJpeg,
  CRAWL_DEADLINE_MS,
  isAllowedProductPostcheckUrl,
  isMeaningfulCtaHref,
  hasHtmlFragmentTarget,
  isProductPostcheckAttestation,
  isHydrationConsoleError,
  extractServerCtaBaseline,
  isPreviewHostBootPage,
  isRenderFatalError,
  productPostcheckSkipReasonFromError,
  resolveCrawlDeadlineMs,
  runProductPostcheck,
  selectCrawlRoutes,
  shouldPersistPostcheckScreenshots,
  shouldIgnoreConsoleError,
  shouldIgnoreFailedRequest,
  shouldIgnoreHttpStatus,
  type BrowserRuntimeIssue,
  type ProductDomEvaluation,
  type ProductPostcheckWarning,
} from "./product-postcheck";

function codes(input: ProductPostcheckWarning[] | ProductDomEvaluation): string[] {
  const warnings = Array.isArray(input) ? input : input.warnings;
  return warnings.map((warning) => warning.code).sort();
}

describe("isProductPostcheckAttestation", () => {
  it("accepts a bound session tuple", () => {
    expect(
      isProductPostcheckAttestation({
        previewSessionId: "ps_n",
        lifecycleToken: "life_n",
        filesRevision: "rev_n",
      }),
    ).toBe(true);
    expect(
      isProductPostcheckAttestation({
        previewSessionId: "ps_legacy",
        lifecycleToken: null,
        filesRevision: "rev_legacy",
      }),
    ).toBe(true);
  });

  it("rejects unbound or incomplete receipts", () => {
    expect(
      isProductPostcheckAttestation({
        previewSessionId: "unbound",
        lifecycleToken: null,
        filesRevision: "rev_n",
      }),
    ).toBe(false);
    expect(
      isProductPostcheckAttestation({
        previewSessionId: "  unbound  ",
        lifecycleToken: null,
        filesRevision: "rev_n",
      }),
    ).toBe(false);
    expect(
      isProductPostcheckAttestation({
        previewSessionId: "",
        lifecycleToken: null,
        filesRevision: "rev_n",
      }),
    ).toBe(false);
    expect(
      isProductPostcheckAttestation({
        previewSessionId: "ps_n",
        lifecycleToken: null,
        filesRevision: "",
      }),
    ).toBe(false);
    expect(isProductPostcheckAttestation(null)).toBe(false);
  });
});

describe("isAllowedProductPostcheckUrl", () => {
  it("allows local dev and known Fly preview host", () => {
    expect(isAllowedProductPostcheckUrl("http://localhost:3000/demo")).toBe(true);
    expect(isAllowedProductPostcheckUrl("http://127.0.0.1:3000/demo")).toBe(true);
    expect(isAllowedProductPostcheckUrl("https://vm-fly-jakem.fly.dev/chat_1")).toBe(true);
  });

  it("allows the per-chat preview origin (M03) but no other label under its domain", () => {
    expect(
      isAllowedProductPostcheckUrl("https://p-0123456789abcdef0123.vm.sajtmaskin.com/chat_1"),
    ).toBe(true);
    expect(isAllowedProductPostcheckUrl("https://evil.vm.sajtmaskin.com/chat_1")).toBe(false);
  });

  it("rejects arbitrary external URLs", () => {
    expect(isAllowedProductPostcheckUrl("https://example.com")).toBe(false);
    expect(isAllowedProductPostcheckUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedProductPostcheckUrl("not a url")).toBe(false);
  });
});

describe("isMeaningfulCtaHref", () => {
  it("rejects empty, hash placeholders and javascript: URLs", () => {
    for (const href of ["", "   ", "#", "#0", "#!", "#/", "javascript:void(0)", "JavaScript:void(0)"]) {
      expect(isMeaningfulCtaHref(href), href).toBe(false);
    }
  });

  it("accepts real fragments, paths and http(s) targets", () => {
    for (const href of ["#kontakt", "#/about", "/om-oss", "https://example.com/x"]) {
      expect(isMeaningfulCtaHref(href), href).toBe(true);
    }
  });
});

describe("hasHtmlFragmentTarget", () => {
  it.each(["#top", "#TOP", "#Top", "#%74op"])("accepts the native document-top destination %s without an id", (href) => {
    const doc = document.implementation.createHTMLDocument();
    expect(hasHtmlFragmentTarget(href, doc)).toBe(true);
  });

  it("accepts exact ids, decoded ids and legacy named anchors while retaining real missing-target warnings", () => {
    const doc = document.implementation.createHTMLDocument();
    doc.body.innerHTML = '<section id="meny"></section><section id="vår meny"></section><a name="kontakt"></a><input name="not-an-anchor" />';
    for (const href of ["#meny", "#v%C3%A5r%20meny", "#kontakt"]) expect(hasHtmlFragmentTarget(href, doc), href).toBe(true);
    for (const href of ["#missing", "#not-an-anchor", "#top-missing", "#%ZZ"]) expect(hasHtmlFragmentTarget(href, doc), href).toBe(false);
  });

  it("runs the exact serialized helper used in the real browser probe", () => {
    const probe = new Function(`return (${hasHtmlFragmentTarget.toString()});`)() as typeof hasHtmlFragmentTarget;
    const doc = document.implementation.createHTMLDocument();
    expect(probe("#top", doc)).toBe(true);
    expect(probe("#missing", doc)).toBe(false);
  });
});

describe("evaluateProductDomSnapshot", () => {
  const deadCtaLink = {
    tag: "a" as const,
    text: "Kom igång",
    href: "#",
    disabled: false,
    ariaDisabled: false,
    ariaControls: null,
    ariaExpanded: null,
    type: null,
    inForm: false,
    formAction: null,
    demoOnly: false,
    hasReactHandler: false,
    reactPropsProbed: true,
    anchorWrapped: false,
    ariaHasPopup: null,
    onclickAttr: false,
  };
  const deadCtaButton = {
    ...deadCtaLink,
    tag: "button" as const,
    text: "Boka",
    href: null,
    type: "button",
  };

  it("reports broken anchors", () => {
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [{ href: "#missing", text: "Till sektion", targetExists: false }],
        images: [],
        ctas: [],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual(["broken_anchor"]);
    expect(evaluation.warnings[0]?.href).toBe("#missing");
    expect(evaluation.productBlocked).toBe(false);
  });

  it("reports broken images with naturalWidth 0", () => {
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [
          {
            src: "https://images.unsplash.com/broken.jpg",
            alt: "Porträtt",
            naturalWidth: 0,
            complete: true,
          },
        ],
        ctas: [],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual(["broken_image"]);
    expect(evaluation.warnings[0]?.src).toContain("broken.jpg");
    expect(evaluation.productBlocked).toBe(false);
  });

  it("reports CTA buttons and links without targets/actions", () => {
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [],
        ctas: [
          {
            tag: "a",
            text: "Kom igång",
            href: "#",
            disabled: false,
            ariaDisabled: false,
            ariaControls: null,
            ariaExpanded: null,
            type: null,
            inForm: false,
            formAction: null,
            demoOnly: false,
          },
          {
            tag: "button",
            text: "Boka nu",
            href: null,
            disabled: false,
            ariaDisabled: false,
            ariaControls: null,
            ariaExpanded: null,
            type: "button",
            inForm: false,
            formAction: null,
            demoOnly: false,
          },
        ],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual(["cta_no_handler", "cta_no_handler"]);
    expect(evaluation.productBlocked).toBe(false);
  });

  it("flags a dead <a href='#'> CTA even when the probe self-matched as wrapped", () => {
    // PR #1241 satte anchorWrapped via closest("a[href]"), som börjar på
    // elementet självt. Ett `<a href="#">` matchar → false-green.
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [],
        ctas: [
          {
            ...deadCtaLink,
            href: "#",
            text: "Kom igång",
            anchorWrapped: true,
          },
        ],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual(["cta_no_handler"]);
    expect(evaluation.warnings).toHaveLength(1);
    expect(evaluation.warnings[0]?.code).toBe("cta_no_handler");
  });

  it("flags a dead <a href='javascript:void(0)'> CTA without a handler", () => {
    // Näst vanligaste döda CTA:n efter `#`. Den navigerar ingenstans, och utan
    // onClick är den lika död — men den slapp igenom eftersom href varken var
    // tom eller exakt `#`.
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [],
        ctas: [
          {
            ...deadCtaLink,
            href: "javascript:void(0)",
            text: "Kom igång",
            anchorWrapped: true,
          },
        ],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual(["cta_no_handler"]);
  });

  it("does not flag javascript:void(0) when a real React handler is attached", () => {
    // Den legitima varianten: placeholder-href plus onClick. Falsklarmsfixen
    // från #1241 måste fortsätta rädda den.
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [],
        ctas: [
          {
            ...deadCtaLink,
            href: "javascript:void(0)",
            text: "Kom igång",
            hasReactHandler: true,
          },
        ],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual([]);
  });

  it("flags dead hash placeholders #0, #! and #/", () => {
    for (const href of ["#0", "#!", "#/"]) {
      const evaluation = evaluateProductDomSnapshot(
        {
          anchors: [],
          images: [],
          ctas: [
            {
              ...deadCtaLink,
              href,
              text: "Kom igång",
              anchorWrapped: true,
            },
          ],
          forms: [],
        },
        { status: "not_applicable" },
      );
      expect(codes(evaluation), href).toEqual(["cta_no_handler"]);
    }
  });

  it("does not flag a real fragment or path href", () => {
    for (const href of ["#kontakt", "/om-oss", "https://example.com"]) {
      const evaluation = evaluateProductDomSnapshot(
        {
          anchors: [],
          images: [],
          ctas: [
            {
              ...deadCtaLink,
              href,
              text: "Kom igång",
            },
          ],
          forms: [],
        },
        { status: "not_applicable" },
      );
      expect(codes(evaluation), href).toEqual([]);
    }
  });

  it("flags a dead <a href=''> CTA", () => {
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [],
        ctas: [
          {
            ...deadCtaLink,
            href: "",
            text: "Kontakta oss",
            anchorWrapped: true,
          },
        ],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual(["cta_no_handler"]);
  });

  it("does not flag a button wrapped in a real <a href='/kontakt'>", () => {
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [],
        ctas: [
          {
            ...deadCtaButton,
            text: "Boka",
            anchorWrapped: true,
          },
        ],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual([]);
  });

  it("does not flag a button with a __reactProps$ handler", () => {
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [],
        ctas: [
          {
            ...deadCtaButton,
            text: "Boka",
            hasReactHandler: true,
            reactPropsProbed: true,
          },
        ],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual([]);
  });

  it("does not flag a real <a href='/kontakt'>", () => {
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [],
        ctas: [
          {
            ...deadCtaLink,
            href: "/kontakt",
            text: "Kontakta oss",
            anchorWrapped: true,
          },
        ],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual([]);
  });

  it("accepts rendered handlers: React onClick, länk-wrap, aria-haspopup och onclick-attribut", () => {
    // OpenClaw-genomgång 2026-09-01 (chat 63d0992f): 7 fungerande knappar
    // flaggades som cta_no_handler för att attribut-heuristiken inte ser
    // React-handlers eller knappar som ligger i länkar.
    const base = {
      href: null,
      disabled: false,
      ariaDisabled: false,
      ariaControls: null,
      ariaExpanded: null,
      type: "button",
      inForm: false,
      formAction: null,
      demoOnly: false,
      reactPropsProbed: true,
    };
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [],
        ctas: [
          { ...base, tag: "button", text: "Spela", hasReactHandler: true },
          { ...base, tag: "button", text: "Läs mer", anchorWrapped: true },
          { ...base, tag: "button", text: "Meny", ariaHasPopup: "menu" },
          { ...base, tag: "button", text: "Boka", onclickAttr: true },
          { ...base, tag: "a", text: "Kom igång", href: "#", hasReactHandler: true },
        ],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual([]);
  });

  it("sätter selector, detection och confidence på cta_no_handler-fynd", () => {
    const dead = {
      tag: "button",
      text: "Boka nu",
      href: null,
      disabled: false,
      ariaDisabled: false,
      ariaControls: null,
      ariaExpanded: null,
      type: "button",
      inForm: false,
      formAction: null,
      demoOnly: false,
      selector: "button.cta-primary",
      hasReactHandler: false,
      anchorWrapped: false,
      ariaHasPopup: null,
      onclickAttr: false,
    };
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [],
        ctas: [
          { ...dead, reactPropsProbed: true },
          { ...dead, text: "Utforska", selector: "button.cta-alt", reactPropsProbed: false },
        ],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual(["cta_no_handler", "cta_no_handler"]);
    expect(evaluation.warnings[0]).toMatchObject({
      selector: "button.cta-primary",
      detection: "rendered-dom+react-props",
      confidence: "high",
    });
    expect(evaluation.warnings[1]).toMatchObject({
      selector: "button.cta-alt",
      detection: "rendered-dom",
      confidence: "medium",
    });
  });

  it("does not report a contact form that posts to /api/contact", () => {
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [],
        ctas: [],
        forms: [
          {
            id: "contact",
            action: "/api/contact",
            method: "post",
            hasSubmitControl: true,
            disabled: false,
            ariaDisabled: false,
            demoOnly: false,
            text: "Skicka meddelande",
          },
        ],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).not.toContain("fake_form");
    expect(evaluation.productBlocked).toBe(false);
  });

  it("reports fake forms", () => {
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [],
        images: [],
        ctas: [],
        forms: [
          {
            id: "contact",
            action: null,
            method: null,
            hasSubmitControl: true,
            disabled: false,
            ariaDisabled: false,
            demoOnly: false,
            text: "Kontakta oss",
          },
        ],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual(["fake_form"]);
    expect(evaluation.productBlocked).toBe(false);
  });

  it("reports mobile menu failure but ignores not_applicable", () => {
    const failed = evaluateProductDomSnapshot(
      { anchors: [], images: [], ctas: [], forms: [] },
      { status: "failed", reason: "hamburger_button_did_not_change_dom_or_aria" },
    );
    const skipped = evaluateProductDomSnapshot(
      { anchors: [], images: [], ctas: [], forms: [] },
      { status: "not_applicable" },
    );

    expect(codes(failed)).toEqual(["mobile_menu_failed"]);
    expect(failed.productBlocked).toBe(true);
    expect(skipped).toEqual({ warnings: [], productBlocked: false });
  });

  it("blocks when several internal anchors are broken", () => {
    const evaluation = evaluateProductDomSnapshot(
      {
        anchors: [
          { href: "#missing-a", text: "A", targetExists: false },
          { href: "#missing-b", text: "B", targetExists: false },
        ],
        images: [],
        ctas: [],
        forms: [],
      },
      { status: "not_applicable" },
    );

    expect(codes(evaluation)).toEqual(["broken_anchor", "broken_anchor"]);
    expect(evaluation.productBlocked).toBe(true);
  });
});

describe("productPostcheckSkipReasonFromError", () => {
  it("klassificerar Playwright/browser-fel som fail-open skip reasons", () => {
    expect(productPostcheckSkipReasonFromError(new Error("playwright is not installed"))).toBe(
      "playwright_unavailable",
    );
    expect(productPostcheckSkipReasonFromError(new Error("Timeout 30000ms exceeded"))).toBe("timeout");
    expect(productPostcheckSkipReasonFromError(new Error("page.goto: net::ERR_CONNECTION_REFUSED"))).toBe(
      "navigation_failed",
    );
    expect(productPostcheckSkipReasonFromError(new Error("unexpected"))).toBe("runtime_error");
    expect(productPostcheckSkipReasonFromError(new Error("page.screenshot: Timeout"))).toBe(
      "capture_failed",
    );
    expect(productPostcheckSkipReasonFromError(new Error("persistLiveReviewJpeg failed"))).toBe(
      "capture_failed",
    );
  });

  // Prod 2026-08-08 (flugfiske-sajten): tre körningar i rad loggades som
  // `playwright_unavailable` fastän Playwright startade — felet kom från
  // navigeringen mot Fly-previewen och nämner bara ordet "browser" i sin
  // egen text. Fel etikett = fel felsökning.
  it("klassificerar 'Target page, context or browser has been closed' som navigation_failed", () => {
    const err = new Error(
      "page.goto: Target page, context or browser has been closed\n" +
        "Call log:\n" +
        '  - navigating to "https://vm-fly-jakem.fly.dev/chat_1", waiting until "domcontentloaded"',
    );
    expect(productPostcheckSkipReasonFromError(err)).toBe("navigation_failed");
  });

  it("behåller playwright_unavailable för äkta launch-fel", () => {
    expect(
      productPostcheckSkipReasonFromError(
        new Error("browserType.launch: Executable doesn't exist at /ms-playwright/chromium/chrome"),
      ),
    ).toBe("playwright_unavailable");
    expect(
      productPostcheckSkipReasonFromError(new Error("Failed to launch the browser process")),
    ).toBe("playwright_unavailable");
  });

  it("klassificerar browser.newPage Target closed efter lyckad launch som browser_crashed", () => {
    // Egen orsak sedan SM-072: det här är det bevisade /tmp-svältfallet och
    // enda post-launch-döden vi kan kalla infrastruktur. Catch-all-
    // `runtime_error` får inte dela etikett med den.
    expect(
      productPostcheckSkipReasonFromError(
        new Error("browser.newPage: Target page, context or browser has been closed"),
      ),
    ).toBe("browser_crashed");
  });

  it("okänt fel förblir catch-all runtime_error", () => {
    expect(productPostcheckSkipReasonFromError(new Error("something unexpected"))).toBe(
      "runtime_error",
    );
    expect(productPostcheckSkipReasonFromError("not an error")).toBe("runtime_error");
  });
});

describe("isRenderFatalError", () => {
  it("matches React-tree-fatal crashes (white screen)", () => {
    expect(
      isRenderFatalError(
        "Error: Element type is invalid: expected a string ... but got: object",
      ),
    ).toBe(true);
    expect(isRenderFatalError("Minified React error #130")).toBe(true);
    expect(isRenderFatalError("Objects are not valid as a React child (found: object)")).toBe(true);
    expect(isRenderFatalError("Rendered fewer hooks than expected")).toBe(true);
  });

  it("does not match ambiguous/benign throws (no over-blocking)", () => {
    expect(isRenderFatalError("")).toBe(false);
    // Generic JS throws are intentionally NOT treated as render-fatal here —
    // they can be non-fatal/third-party. Catching that class safely needs a
    // robust render-health signal (tracked follow-up).
    expect(isRenderFatalError("TypeError: item.icon is not a function")).toBe(false);
    expect(
      isRenderFatalError("TypeError: Cannot read properties of undefined (reading 'map')"),
    ).toBe(false);
    expect(isRenderFatalError("Failed to load resource: 404")).toBe(false);
  });
});

describe("isPreviewHostBootPage", () => {
  it("detects the explicit host boot marker as the primary signal", () => {
    expect(
      isPreviewHostBootPage({
        title: "Startar preview",
        h1: "Sajten startar",
        bodyText: "Preview byggs och startas.",
        bootMarker: "starting",
      }),
    ).toBe(true);
    expect(
      isPreviewHostBootPage({
        title: "Jakob & Johan Stays",
        h1: "Hero",
        bodyText: "Handplockade.",
        bootMarker: "recovering",
      }),
    ).toBe(true);
  });

  it("detects the preview-host starting / recovering placeholder", () => {
    expect(
      isPreviewHostBootPage({
        title: "Startar preview",
        h1: "Startar preview",
        bodyText: "Preview-host bygger projektet och startar Next.js i bakgrunden.",
      }),
    ).toBe(true);
    expect(
      isPreviewHostBootPage({
        title: "Startar om preview",
        h1: "Startar om preview",
        bodyText: "Preview-runtimen startar om i bakgrunden. Sidan laddar om automatiskt.",
      }),
    ).toBe(true);
    expect(
      isPreviewHostBootPage({
        title: "Preview kunde inte starta",
        h1: "Preview kunde inte starta",
        bodyText: "Uppstarten misslyckades.",
      }),
    ).toBe(true);
  });

  it("detects Status: warm_project on the placeholder body", () => {
    expect(
      isPreviewHostBootPage({
        title: "Startar preview",
        h1: "Startar preview",
        bodyText:
          "Preview-host bygger projektet.\nChat: 8aeac552\nStatus: warm_project",
      }),
    ).toBe(true);
  });

  it("does not treat a real site heading as a boot page", () => {
    expect(
      isPreviewHostBootPage({
        title: "Jakob & Johan Stays",
        h1: "Exklusiva semesterbostäder",
        bodyText: "Handplockade premiumboenden i Palma.",
      }),
    ).toBe(false);
    expect(isPreviewHostBootPage({ title: "", h1: null, bodyText: "" })).toBe(false);
    expect(
      isPreviewHostBootPage({
        title: "Home",
        h1: null,
        bodyText: "",
      }),
    ).toBe(false);
  });
});

describe("evaluateRuntimeErrors (M#f2et — never green when the preview is dead)", () => {
  const elementTypeInvalid =
    "Error: Element type is invalid: expected a string (for built-in components) or a class/function (for composite components) but got: object. Check the render method of `IconMark`.";

  it("blocks on a render-fatal React crash (white screen)", () => {
    const result = evaluateRuntimeErrors([elementTypeInvalid]);
    expect(result.productBlocked).toBe(true);
    expect(codes(result)).toEqual(["runtime_crash"]);
  });

  it("does NOT block on benign / ambiguous uncaught errors when the page still rendered (F2 stays fast)", () => {
    const result = evaluateRuntimeErrors([
      "Failed to load resource: the server responded with 404",
      "TypeError: Cannot read properties of undefined (reading 'map')",
    ]);
    expect(result.productBlocked).toBe(false);
    expect(result.warnings).toEqual([]);
  });

  it("blocks when the Next.js error overlay is present, even for an ambiguous render crash (Codex #321 P1)", () => {
    // "Cannot read properties of undefined" during render is ambiguous on its
    // own, but if Next shows its error overlay the preview is dead → block.
    const result = evaluateRuntimeErrors(
      ["TypeError: Cannot read properties of undefined (reading 'map')"],
      { nextErrorOverlay: true },
    );
    expect(result.productBlocked).toBe(true);
    expect(codes(result)).toEqual(["runtime_crash"]);
  });

  it("blocks on the Next.js error overlay even with no captured pageerror", () => {
    const result = evaluateRuntimeErrors([], { nextErrorOverlay: true });
    expect(result.productBlocked).toBe(true);
    expect(codes(result)).toEqual(["runtime_crash"]);
  });

  it("returns a clean result when there were no runtime errors and no overlay", () => {
    expect(evaluateRuntimeErrors([])).toEqual({ warnings: [], productBlocked: false });
    expect(evaluateRuntimeErrors([], { nextErrorOverlay: false })).toEqual({
      warnings: [],
      productBlocked: false,
    });
  });

  it("dedupes repeated render-fatal messages and still blocks", () => {
    const result = evaluateRuntimeErrors([elementTypeInvalid, elementTypeInvalid, elementTypeInvalid]);
    expect(result.productBlocked).toBe(true);
    expect(result.warnings).toHaveLength(1);
  });
});

/**
 * Next 16.4 lägger insiktspanelen (säkerhetsnotisen) i samma dialogskal som
 * felöverlägget, dolt. Prodbygget 2026-11-20 flaggade därför varje rutt som
 * kraschad. Markupen nedan följer Next 16.4:s devtools: etiketten bär samma id
 * i båda fallen, insikten skiljs ut med `data-nextjs-vulnerability-label`.
 */
describe("detectNextErrorOverlayInBrowser", () => {
  const securityInsight =
    '<div data-nextjs-dialog role="dialog">' +
    '<span id="nextjs__container_errors_label" class="nextjs__container_errors_label nextjs__container_errors_label_instant" data-nextjs-vulnerability-label>Security Insight</span>' +
    '<div data-nextjs-vulnerability-insight><p>Next.js 16.4.2 is affected by a known security vulnerability.</p></div>' +
    "</div>";
  const errorOverlay = (label: string) =>
    '<div data-nextjs-dialog-overlay><div data-nextjs-dialog role="dialog">' +
    `<span id="nextjs__container_errors_label" class="nextjs__container_errors_label ">${label}</span>` +
    '<h2 id="nextjs__container_errors_desc" class="nextjs__container_errors_desc">Cannot read properties of undefined</h2>' +
    "</div></div>";

  function mountPortal(html: string, shownSelectors: string[] = []): void {
    const portal = document.createElement("nextjs-portal");
    document.body.appendChild(portal);
    const shadow = portal.attachShadow({ mode: "open" });
    shadow.innerHTML = html;
    // jsdom has no layout: every box is 0×0 unless a test says it is shown.
    for (const selector of shownSelectors) {
      for (const element of Array.from(shadow.querySelectorAll(selector))) {
        element.getBoundingClientRect = () =>
          ({ x: 0, y: 0, top: 0, left: 0, right: 640, bottom: 480, width: 640, height: 480 }) as DOMRect;
      }
    }
  }

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("larmar inte på den dolda säkerhetsnotisen (läget i prod 2026-11-20)", () => {
    mountPortal(
      `${securityInsight}<div data-nextjs-dialog-overlay style="display:none">No issues · Insights 1/1 · Next.js 16.4.2 (stale) · Webpack</div>`,
    );
    expect(detectNextErrorOverlayInBrowser()).toBe(false);
  });

  it("larmar inte när en markör har storlek men är display:none eller visibility:hidden", () => {
    mountPortal(
      `<div data-nextjs-dialog style="display:none">x</div><div data-nextjs-error-overlay style="visibility:hidden">y</div>`,
      ["[data-nextjs-dialog]", "[data-nextjs-error-overlay]"],
    );
    expect(detectNextErrorOverlayInBrowser()).toBe(false);
  });

  it("larmar inte när insiktspanelen är öppen och syns", () => {
    mountPortal(securityInsight, ["[data-nextjs-dialog]", "#nextjs__container_errors_label"]);
    expect(detectNextErrorOverlayInBrowser()).toBe(false);
  });

  it.each(["Runtime Error", "Build Error"])("larmar på ett synligt felöverlägg (%s)", (label) => {
    mountPortal(errorOverlay(label), [
      "[data-nextjs-dialog-overlay]",
      "[data-nextjs-dialog]",
      "#nextjs__container_errors_label",
    ]);
    expect(detectNextErrorOverlayInBrowser()).toBe(true);
  });

  it("larmar på ett synligt felöverlägg även när en dold insikt ligger bredvid", () => {
    mountPortal(`${securityInsight}${errorOverlay("Runtime Error")}`, [
      "[data-nextjs-dialog-overlay]",
      "[data-nextjs-dialog-overlay] [data-nextjs-dialog]",
      "[data-nextjs-dialog-overlay] #nextjs__container_errors_label",
    ]);
    expect(detectNextErrorOverlayInBrowser()).toBe(true);
  });

  it("larmar på en synlig dialog utan etikett och utan insiktsinnehåll", () => {
    mountPortal("<div data-nextjs-dialog>Unhandled Runtime Error</div>", ["[data-nextjs-dialog]"]);
    expect(detectNextErrorOverlayInBrowser()).toBe(true);
  });

  it("svarar nej utan nextjs-portal", () => {
    expect(detectNextErrorOverlayInBrowser()).toBe(false);
  });
});

/**
 * Postchecken importerade tidigare `playwright` rakt av. Den är en
 * devDependency vars Chromium aldrig installeras på Vercel, så launchen kastade
 * i prod → `playwright_unavailable` → `skipped: true, productBlocked: false`.
 * Kontrollen rapporterade alltså tyst grönt utan att någonsin ha kört. Samma
 * fälla som `@/lib/capture/browser` skapades för att stänga för miniatyrer och
 * inspector-capture; detta test låser att postchecken använder den startpunkten.
 */
describe("runProductPostcheck browser-startpunkt", () => {
  function fakePage(results: unknown[]) {
    let call = 0;
    return {
      on: vi.fn(),
      goto: vi.fn(async () => {}),
      reload: vi.fn(async () => {}),
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async (_delayMs?: number) => {}),
      evaluate: vi.fn(async (pageFunction?: unknown) => {
        if (
          typeof pageFunction === "function" &&
          pageFunction.name === "captureHydrationCtaLabelsInBrowser"
        ) {
          return [];
        }
        return results[call++];
      }),
      close: vi.fn(async () => {}),
    };
  }

  const previewSession = {
    previewSessionId: "ps_1",
    lifecycleToken: "life_1",
    previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
    versionId: "v1",
    filesRevision: "rev_1",
    createdAt: 1,
    lastUsedAt: 1,
  };

  function readinessVerdict(
    state: "starting" | "ready" | "failed",
    overrides: { httpReady?: boolean | null; running?: boolean } = {},
  ): {
    running: boolean;
    versionId: string;
    readinessState: "starting" | "ready" | "failed";
    httpReady: boolean | null;
    readinessError: string | null;
    regeneratedLockfile: null;
  } {
    return {
      running: overrides.running ?? state !== "failed",
      versionId: "v1",
      readinessState: state,
      httpReady: overrides.httpReady === undefined ? state === "ready" : overrides.httpReady,
      readinessError: null,
      regeneratedLockfile: null,
    };
  }

  const bootPageProbe = {
    title: "Startar preview",
    h1: "Sajten startar",
    bodyText: "Preview byggs och startas.",
    bootMarker: "starting",
  };

  const liveBootProbe = {
    title: "Jakob & Johan Stays",
    h1: "Exklusiva semesterbostäder",
    bodyText: "Handplockade premiumboenden i Palma.",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    detectAndPruneChromiumCoreDumpsMock.mockReturnValue({ count: 0, totalMb: 0 });
    isLiveReviewEnabledMock.mockReturnValue(false);
    getActivePreviewSessionAsyncMock.mockResolvedValue(null);
    fetchPreviewHostReadinessVerdictMock.mockResolvedValue(null);
    applyCaptureRequestGateMock.mockResolvedValue(undefined);
    const desktop = fakePage([
      liveBootProbe,
      { anchors: [], images: [], ctas: [], forms: [] },
      false,
    ]);
    const mobile = fakePage([{ status: "not_applicable" }, false]);
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });
  });

  it("startar Chromium via den delade, prod-dugliga startpunkten", async () => {
    const result = await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
    });

    expect(launchCaptureBrowserMock).toHaveBeenCalledTimes(1);
    expect(result.skipped).toBe(false);
    expect(result.skippedReason).toBeNull();
  });

  // Leverans 4 §5 B: the sketch's parts on desktop and mobile, reported and never blocking.
  const sketchRenderPlan = {
    parts: [{ id: "p1", route: "/", item: null }, { id: "p3", route: "/galleri", item: null }],
    routes: ["/", "/galleri"],
  };

  it("reads each sketch page on desktop and mobile and reports a missing part without a warning or a block", async () => {
    const desktop = fakePage([liveBootProbe, { anchors: [], images: [], ctas: [], forms: [] }, false, []]);
    const mobile = fakePage([{ status: "not_applicable" }, false]);
    for (const page of [desktop, mobile]) page.goto.mockImplementation(async () => ({ ok: () => true, text: async () => "" }) as never);
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn().mockResolvedValueOnce(desktop).mockResolvedValueOnce(mobile),
      close: vi.fn(async () => {}),
    });
    collectSketchRenderObservationMock.mockImplementation(async ({ expectedRoute, viewport }) => ({
      route: expectedRoute, viewport, parts: expectedRoute === "/" ? { p1: "shown" } : {}, items: {},
      links: expectedRoute === "/" ? ["/galleri"] : [],
    }));
    const result = await runProductPostcheck({ previewUrl: previewSession.previewUrl, chatId: "chat_1", versionId: "v1",
      sketchRenderPlan });

    const reads = collectSketchRenderObservationMock.mock.calls.map(([input]) => `${input.expectedRoute}:${input.viewport}`);
    expect(reads.sort()).toEqual(["/:desktop", "/:mobile", "/galleri:desktop", "/galleri:mobile"]);
    expect(desktop.goto).toHaveBeenCalledWith("https://vm-fly-jakem.fly.dev/chat_1/galleri", expect.anything());
    expect(result.sketchRender).toEqual([
      { id: "p1", render: "present", desktop: "present", mobile: "present", reachable: true },
      { id: "p3", render: "missing", desktop: "missing", mobile: "missing", reachable: true },
    ]);
    expect(result.productBlocked).toBe(false);
    expect(result.warnings.filter(({ code }) => code.startsWith("customer_order"))).toEqual([]);
  });

  it("leaves no sketch result and blocks nothing when the browser cannot start", async () => {
    launchCaptureBrowserMock.mockRejectedValue(new Error("browserType.launch: Executable doesn't exist"));
    const result = await runProductPostcheck({ previewUrl: previewSession.previewUrl, chatId: "chat_1", versionId: "v1",
      sketchRenderPlan });

    expect(result).toMatchObject({ skipped: true, skippedReason: "playwright_unavailable", productBlocked: false });
    expect(result.sketchRender).toBeUndefined();
    expect(collectSketchRenderObservationMock).not.toHaveBeenCalled();
  });

  it.each([
    ["changed", "changed", "unverified"],
    ["unobserved", "unobserved", "unverified"],
  ] as const)("binder kontrollbevis %s/%s till orderns kontroll i produktkvittot", async (pointer, keyboardReducedMotion, status) => {
    const snapshot = {
      anchors: [], images: [], forms: [],
      ctas: ["Efter service", "Före service", "Annat filter"].map((text) => ({ text, tag: "button" })),
    };
    const desktop = fakePage([liveBootProbe, snapshot, false, []]);
    const mobile = fakePage([{ status: "not_applicable" }, false]);
    mobile.goto.mockImplementation(async () => ({ ok: () => true, text: async () => "" }) as never);
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn().mockResolvedValueOnce(desktop).mockResolvedValueOnce(mobile),
      close: vi.fn(async () => {}),
    });
    collectCustomerRenderObservationMock.mockImplementation(async ({ expectedRoute, viewport }) =>
      ({ route: expectedRoute, viewport, openingHours: false, present: [1] }));
    probeCustomerControlMock.mockResolvedValueOnce({ route: "/", label: "Efter service", pointer, keyboardReducedMotion,
      ...(pointer === "changed" && { handlerLabels: ["Före service", "Efter service"] }) });
    const prompt = 'Lägg till två kontroller "Före service" och "Efter service" som byter kurva. Behåll kontakt via verkstad@tennochton.example.';
    const result = await runProductPostcheck({ previewUrl: previewSession.previewUrl, chatId: "chat_1", versionId: "v1",
      customerRenderPlan: createCustomerRenderPlan({ prompt, isFollowUp: true, knownRoutes: ["/"] }) });

    expect(probeCustomerControlMock).toHaveBeenCalledWith(expect.objectContaining({
      route: "/", labels: ["Före service", "Efter service"], result: "svg_curve",
    }));
    expect(result.customerRender).toMatchObject({ status, control: { pointer, keyboardReducedMotion } });
    const warnedLabels = result.warnings.filter(({ code }) => code === "cta_no_handler").map(({ text }) => text);
    expect(warnedLabels).toContain("Annat filter");
    expect(warnedLabels.includes("Efter service")).toBe(pointer !== "changed");
    expect(warnedLabels.includes("Före service")).toBe(pointer !== "changed");
  });

  it.each([
    [null, "unverified"], ["no_change", "mismatch"], ["changed", "passed"],
  ] as const)("keeps both ordinary customer behavior results when control evidence is %s", async (pointer, status) => {
    collectCustomerRenderObservationMock.mockResolvedValue(null);
    probeCustomerMotionMock.mockResolvedValueOnce({ route: "/", target: "brand", hover: "observed" });
    probeCustomerControlMock.mockResolvedValueOnce(pointer && { route: "/", label: "Reparation", pointer,
      keyboardReducedMotion: "changed" });
    const prompt = 'Ge loggan skimmer vid hover. Lägg till ett filter med "Reparation".';
    const result = await runProductPostcheck({ previewUrl: previewSession.previewUrl, chatId: "chat_1", versionId: "v1",
      customerRenderPlan: createCustomerRenderPlan({ prompt, isFollowUp: true }) });

    expect(probeCustomerMotionMock).toHaveBeenCalledTimes(1);
    expect(probeCustomerControlMock).toHaveBeenCalledTimes(1);
    expect(result.customerRender).toMatchObject({ status, behaviors: [
      { kind: "motion", route: "/", status: "passed" }, { kind: "control", route: "/", status },
    ] });
    expect(result.productBlocked).toBe(status === "mismatch");
    expect(result.warnings.find(({ detection }) => detection === "control")?.code).toBe(
      status === "mismatch" ? "customer_order_mismatch" : status === "unverified" ? "customer_order_unverified" : undefined);
  });

  it("probes only the named project filters and rejects evidence from another control", async () => {
    const prompt = "Ge loggan skimmer vid hover. Lägg till ett filter på /projekt för Service och Reparation.";
    collectCustomerRenderObservationMock.mockResolvedValue(null);
    probeCustomerMotionMock.mockResolvedValueOnce({ route: "/", target: "brand", hover: "observed" });
    probeCustomerControlMock.mockResolvedValueOnce({ route: "/projekt", label: "Sortering", pointer: "changed", keyboardReducedMotion: "changed" });
    const result = await runProductPostcheck({ previewUrl: previewSession.previewUrl, chatId: "chat_1", versionId: "v1",
      customerRenderPlan: createCustomerRenderPlan({ prompt, isFollowUp: true }) });

    expect(probeCustomerControlMock).toHaveBeenCalledWith(expect.objectContaining({ route: "/projekt", labels: ["Service", "Reparation"] }));
    expect(result.customerRender).toMatchObject({ status: "unverified", control: { pointer: "unobserved" }, behaviors: [
      { kind: "motion", status: "passed" }, { kind: "control", route: "/projekt", status: "unverified" },
    ] });
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: "customer_order_unverified", detection: "control" }));
  });

  it.each(["no_change", "unobserved", "changed"] as const)(
    "reruns pilot mobile controls without a new screenshot capture (%s)",
    async (mobilePointer) => {
      const desktop = fakePage([liveBootProbe, { anchors: [], images: [], forms: [], ctas: [] }, false, []]);
      const mobile = fakePage([{ status: "not_applicable" }, false]);
      mobile.goto.mockImplementation(async () => ({ ok: () => true, text: async () => "" }) as never);
      launchCaptureBrowserMock.mockResolvedValue({
        newPage: vi.fn().mockResolvedValueOnce(desktop).mockResolvedValueOnce(mobile),
        close: vi.fn(async () => {}),
      });
      collectCustomerRenderObservationMock.mockImplementation(async ({ expectedRoute, viewport }) =>
        ({ route: expectedRoute, viewport, openingHours: false, present: [1] }));
      probeCustomerControlMock.mockResolvedValueOnce({
        route: "/", label: "Efter service", pointer: "changed", keyboardReducedMotion: "changed",
      }).mockResolvedValueOnce({
        route: "/", label: "Efter service", pointer: mobilePointer, keyboardReducedMotion: "changed",
      });
      const prompt = 'Lägg till en kontroll "Efter service" som byter kurva. Behåll kontakt via verkstad@tennochton.example.';
      const result = await runProductPostcheck({ previewUrl: previewSession.previewUrl, chatId: "chat_1", versionId: "v1",
        captureEnabled: false, liveReviewAllowed: true, liveReviewPilotRoute: "/",
        customerRenderPlan: createCustomerRenderPlan({ prompt, isFollowUp: true, knownRoutes: ["/"] }) });

      expect(probeCustomerControlMock).toHaveBeenNthCalledWith(1, expect.objectContaining({ viewport: { width: 1280, height: 900 } }));
      expect(probeCustomerControlMock).toHaveBeenNthCalledWith(2, expect.objectContaining({ viewport: { width: 375, height: 667 }, touch: true }));
      expect(result).toMatchObject({
        customerRender: { status: "passed" }, screenshots: null,
        pilotFunctionStatus: { no_change: "mismatch", unobserved: "unverified", changed: "passed" }[mobilePointer],
      });
    },
  );

  it.each([
    { scenario: "sen hydrering", startup: "hydrate", clicks: 2, blocked: false },
    { scenario: "networkidle före färdig dokumentladdning", startup: "earlyIdle", clicks: 2, blocked: false },
    { scenario: "fortsatt trasig meny", startup: "broken", clicks: 2, blocked: true },
    { scenario: "etikettbyte och öppning efter 280 ms", startup: "delayed", clicks: 1, blocked: false },
    { scenario: "modal meny öppnas i portal och döljer headern", startup: "modal", clicks: 1, blocked: false },
    { scenario: "meny redo vid första klicket", startup: "healthy", clicks: 1, blocked: false },
    { scenario: "orelaterad klocktext", startup: "noise", clicks: 2, blocked: true },
    { scenario: "expanderad knapp med fortsatt dold panel", startup: "hidden", clicks: 1, blocked: true },
    { scenario: "annan panel öppnas", startup: "wrongPanel", clicks: 1, blocked: true },
    { scenario: "ersättningsknapp tar över under väntan", startup: "replacement", clicks: 1, blocked: true },
    { scenario: "navigation i samma header utan aria-controls", startup: "unlinked", clicks: 1, blocked: false },
  ])("kontrollerar mobilmeny vid $scenario", async ({ startup, clicks, blocked }) => {
    const header = document.createElement("header");
    header.innerHTML = '<button hidden>Meny</button><button aria-expanded="false" aria-label="Öppna meny" aria-controls="mobile-nav"></button>' +
      '<nav id="mobile-nav" hidden><a href="/om">Om oss</a></nav><nav id="other-nav" hidden></nav><span></span>';
    document.body.appendChild(header);
    const [hiddenTrigger, trigger] = header.querySelectorAll("button");
    const panel = header.querySelector<HTMLElement>("#mobile-nav")!;
    const other = header.querySelector<HTMLElement>("#other-nav")!;
    const clock = header.querySelector("span")!;
    for (const element of header.querySelectorAll("*")) {
      element.checkVisibility = () => !element.closest("[hidden]");
      element.getBoundingClientRect = () => DOMRect.fromRect({ width: 80, height: 30 });
    }
    if (startup === "unlinked") trigger.removeAttribute("aria-controls");
    const openMenu = () => {
      trigger.setAttribute("aria-expanded", "true");
      trigger.setAttribute("aria-label", "Stäng");
      panel.hidden = false;
    };
    const click = vi.spyOn(trigger, "click");
    const hiddenClick = vi.spyOn(hiddenTrigger, "click");
    const desktop = fakePage([liveBootProbe, { anchors: [], images: [], ctas: [], forms: [] }, false]);
    const mobile = fakePage([]);
    mobile.evaluate.mockImplementation(async (pageFunction?: unknown, arg?: unknown) => {
      if (typeof pageFunction !== "function" || pageFunction.name !== "probeMobileMenuInBrowser") return false;
      vi.useFakeTimers();
      let ready: DocumentReadyState = startup === "earlyIdle" ? "loading" : "complete";
      const readyState = vi.spyOn(document, "readyState", "get").mockImplementation(() => ready);
      try {
        if (startup === "hydrate" || startup === "earlyIdle") {
          window.setTimeout(() => { ready = "complete"; }, startup === "earlyIdle" ? 1_200 : 0);
          window.setTimeout(() => trigger.addEventListener("click", openMenu), startup === "earlyIdle" ? 1_500 : 280);
        } else {
          trigger.addEventListener("click", () => {
            if (startup === "healthy" || startup === "unlinked") openMenu();
            if (startup === "modal") {
              document.body.appendChild(panel);
              header.setAttribute("aria-hidden", "true");
              openMenu();
            }
            if (startup === "delayed") window.setTimeout(openMenu, 280);
            if (startup === "noise") clock.textContent += "1";
            if (startup === "hidden" || startup === "wrongPanel") {
              trigger.setAttribute("aria-expanded", "true");
              if (startup === "wrongPanel") other.hidden = false;
            }
            if (startup === "replacement") {
              openMenu();
              trigger.replaceWith(trigger.cloneNode(true));
            }
          });
        }
        const result = pageFunction(arg);
        await vi.advanceTimersByTimeAsync(10_000);
        return await result;
      } finally {
        readyState.mockRestore();
        vi.useRealTimers();
      }
    });
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn().mockResolvedValueOnce(desktop).mockResolvedValueOnce(mobile),
      close: vi.fn(async () => {}),
    });

    try {
      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });
      expect(result.skipped).toBe(false);
      expect(result.productBlocked).toBe(blocked);
      expect(codes(result)).toEqual(blocked ? ["mobile_menu_failed"] : []);
      expect(click).toHaveBeenCalledTimes(clicks);
      expect(hiddenClick).not.toHaveBeenCalled();
    } finally {
      panel.remove();
      header.remove();
    }
  });

  it.each([
    { name: "öppnar", wasOpen: false, hasLinks: true, delayed: false, blocked: false },
    { name: "stänger", wasOpen: true, hasLinks: true, delayed: false, blocked: false },
    { name: "saknar länkar", wasOpen: false, hasLinks: false, delayed: false, blocked: true },
    { name: "öppen utan länkar", wasOpen: true, hasLinks: false, delayed: false, blocked: true },
    { name: "animerar in länkar", wasOpen: false, hasLinks: true, delayed: true, blocked: false },
    { name: "täcks av ett annat element", wasOpen: false, hasLinks: true, delayed: false, blocked: true, covered: true },
  ])("verifierar första klicket på en inbyggd meny som $name", async ({ wasOpen, hasLinks, delayed, blocked, covered }) => {
    const header = document.createElement("header");
    header.innerHTML = `<details><summary>Meny</summary><nav>${hasLinks ? '<a href="#kontakt">Kontakt</a>' : ""}</nav></details>`;
    document.body.appendChild(header);
    const trigger = header.querySelector("summary")!;
    const details = header.querySelector("details")!;
    details.open = wasOpen;
    const originalHitTest = document.elementFromPoint;
    document.elementFromPoint = () => covered ? header : trigger;
    let animationComplete = !delayed;
    if (delayed) trigger.addEventListener("click", () => window.setTimeout(() => { animationComplete = true; }, 100));
    const click = vi.spyOn(trigger, "click");
    for (const element of header.querySelectorAll("*")) {
      element.checkVisibility = () => element === trigger || (details.open && animationComplete);
      element.getBoundingClientRect = () => DOMRect.fromRect({ width: 80, height: 30 });
    }
    const mobile = fakePage([]);
    mobile.evaluate.mockImplementation(async (pageFunction?: unknown, arg?: unknown) =>
      typeof pageFunction === "function" && pageFunction.name === "probeMobileMenuInBrowser"
        ? pageFunction(arg) : false);
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn().mockResolvedValueOnce(fakePage([liveBootProbe, { anchors: [], images: [], ctas: [], forms: [] }, false])).mockResolvedValueOnce(mobile),
      close: vi.fn(async () => {}),
    });
    try {
      const result = await runProductPostcheck({ previewUrl: "https://vm-fly-jakem.fly.dev/chat_1", chatId: "chat_1", versionId: "v1" });
      expect(click).toHaveBeenCalledTimes(covered ? 0 : 1);
      expect(details.open).toBe(covered ? wasOpen : !wasOpen);
      expect(result.productBlocked).toBe(blocked);
    } finally {
      document.elementFromPoint = originalHitTest;
      header.remove();
    }
  });

  it("ytar en Chromium-core-dump under körningen som warning, inte bakom passed", async () => {
    // Preview 2026-09-08 (chat 4a2aa301): v1 loggade passed + live review pass
    // medan core.chromium.29 skrevs i samma lambda. Utan warning försvinner
    // kraschen bakom product_postcheck.summary passed.
    detectAndPruneChromiumCoreDumpsMock.mockReturnValue({ count: 1, totalMb: 385 });

    const result = await runProductPostcheck({
      previewUrl: "http://127.0.0.1:3000/chat_1",
      chatId: "chat_1",
      versionId: "v1",
    });

    expect(detectAndPruneChromiumCoreDumpsMock).toHaveBeenCalledWith(
      "product-postcheck",
      expect.objectContaining({
        captureRunId: expect.any(String),
        chatId: "chat_1",
        versionId: "v1",
        phase: "dump_detection",
      }),
    );
    expect(result.skipped).toBe(false);
    expect(result.productBlocked).toBe(false);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "browser_crashed",
          message: "Chromium core dump detected (385 MB) during product-postcheck",
        }),
      ]),
    );
    expect(result.warningCount).toBe(result.warnings.length);
  });

  it("measures the home hero on both existing pages and retains desktop evidence if mobile navigation fails", async () => {
    const previewUrl = previewSession.previewUrl;
    const textOnly = { hero: "marked", visibleHeading: { width: 300, height: 40 }, media: [], otherMedia: false, pageUrl: previewUrl, viewportWidth: 1280 };
    const hasMedia = { ...textOnly, otherMedia: true };
    for (const failsNavigation of [false, true]) {
      const desktop = fakePage([liveBootProbe, { anchors: [], images: [], ctas: [], forms: [] }, failsNavigation ? hasMedia : textOnly, false]);
      const mobile = fakePage([{ ...hasMedia, viewportWidth: 375 }, { status: "not_applicable" }, false]);
      if (failsNavigation) mobile.goto.mockRejectedValueOnce(new Error("page.goto: navigation failed"));
      const newPage = vi.fn().mockResolvedValueOnce(desktop).mockResolvedValueOnce(mobile);
      launchCaptureBrowserMock.mockResolvedValue({ newPage, close: vi.fn() });
      const result = await runProductPostcheck({ previewUrl, chatId: "chat_1", versionId: "v1", heroChoice: { kind: "none" } });
      expect(newPage).toHaveBeenCalledTimes(2);
      expect(result.heroMediaCheck).toMatchObject({
        status: "mismatch", source: "responsive-browser",
        viewports: { desktop: { status: failsNavigation ? "mismatch" : "verified" }, mobile: { status: failsNavigation ? "unverified" : "mismatch" } },
      });
    }
  });

  it("loggar close-fel med körnings-ID men fortsätter hela städningen utan att blockera produkten", async () => {
    const desktop = fakePage([
      liveBootProbe,
      { anchors: [], images: [], ctas: [], forms: [] },
      false,
    ]);
    const mobile = fakePage([{ status: "not_applicable" }, false]);
    mobile.close.mockRejectedValueOnce(new Error("mobile context close failed"));
    const browserClose = vi.fn(async () => {});
    let nextPage = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => [desktop, mobile][nextPage++]),
      close: browserClose,
    });
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const result = await runProductPostcheck({
        previewUrl: "http://127.0.0.1:3000/chat_1",
        chatId: "chat_1",
        versionId: "v1",
        verificationRunId: "verify-1",
      });
      expect(result.skipped).toBe(false);
      expect(result.productBlocked).toBe(false);
      expect(desktop.close).toHaveBeenCalledOnce();
      expect(browserClose).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledWith(
        "[product-postcheck] capture lifecycle",
        expect.objectContaining({
          phase: "mobile.close",
          event: "close_error",
          message: "mobile context close failed",
          captureRunId: expect.any(String),
          verificationRunId: "verify-1",
          chatId: "chat_1",
          versionId: "v1",
        }),
      );
    } finally {
      log.mockRestore();
    }
  });

  it("synliggör browserfrånkoppling vid mobile.close även när Playwright inte kastar", async () => {
    const desktop = fakePage([
      liveBootProbe,
      { anchors: [], images: [], ctas: [], forms: [] },
      false,
    ]);
    const mobile = fakePage([{ status: "not_applicable" }, false]);
    let connected = true;
    let disconnected!: () => void;
    mobile.close.mockImplementationOnce(async () => {
      connected = false;
      disconnected();
    });
    let nextPage = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => [desktop, mobile][nextPage++]),
      close: vi.fn(async () => {}),
      isConnected: () => connected,
      version: () => "149.0.7827.0",
      on: vi.fn((_event: string, listener: () => void) => {
        disconnected = listener;
      }),
    });
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    try {
      const result = await runProductPostcheck({
        previewUrl: "http://127.0.0.1:3000/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });
      expect(result.productBlocked).toBe(false);
      expect(log).toHaveBeenCalledWith(
        "[product-postcheck] capture lifecycle",
        expect.objectContaining({
          phase: "mobile.close",
          event: "browser_disconnected",
          expectedDuringBrowserClose: false,
          browserConnected: false,
          browserVersion: "149.0.7827.0",
        }),
      );
      expect(log).toHaveBeenCalledWith(
        "[product-postcheck] capture lifecycle",
        expect.objectContaining({
          phase: "mobile.close",
          event: "after_close",
          browserConnected: false,
        }),
      );
    } finally {
      log.mockRestore();
    }
  });

  it("lägger SSRF-grinden på båda viewporterna", async () => {
    await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
    });

    expect(applyCaptureRequestGateMock).toHaveBeenCalledTimes(2);
  });

  it("sätter inte productBlocked när hosten inte är redo och sidan är boot-placeholder", async () => {
    let nowMs = 1_000;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    getActivePreviewSessionAsyncMock.mockResolvedValue(previewSession);
    fetchPreviewHostReadinessVerdictMock.mockResolvedValue(readinessVerdict("starting"));
    const desktop = fakePage(Array.from({ length: 20 }, () => bootPageProbe));
    desktop.waitForTimeout.mockImplementation(async () => {
      nowMs = 40_000;
    });
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => desktop),
      close: vi.fn(async () => {}),
    });

    try {
      const result = await runProductPostcheck({
        previewUrl: "http://127.0.0.1:3000/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });

      expect(result.productBlocked).toBe(false);
      expect(result.skipped).toBe(false);
      expect(result.warnings.map((w) => w.code)).toEqual(["preview_boot_page"]);
      expect(desktop.reload).not.toHaveBeenCalled();
    } finally {
      dateNow.mockRestore();
    }
  });

  it("blockerar med preview_boot_page när hosten är redo men sidan är fortfarande boot-placeholder", async () => {
    getActivePreviewSessionAsyncMock.mockResolvedValue(previewSession);
    fetchPreviewHostReadinessVerdictMock.mockResolvedValue(readinessVerdict("ready"));
    const desktop = fakePage([bootPageProbe, bootPageProbe]);
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => desktop),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "http://127.0.0.1:3000/chat_1",
      chatId: "chat_1",
      versionId: "v1",
      previewSessionId: "ps_1",
      lifecycleToken: "life_1",
      filesRevision: "rev_1",
    });

    expect(result.productBlocked).toBe(true);
    expect(result.skipped).toBe(false);
    expect(result.warnings.map((w) => w.code)).toEqual(["preview_boot_page"]);
    expect(result.warnings[0]?.message).toContain("Preview-host");
    expect(desktop.reload).toHaveBeenCalled();
    expect(applyCaptureRequestGateMock).toHaveBeenCalledTimes(1);
    expect(fetchPreviewHostReadinessVerdictMock).toHaveBeenCalledWith("ps_1", {
      expectedVersionId: "v1",
      expectedLifecycleToken: "life_1",
    });
  });

  it("blockerar med preview_boot_page när hosten är failed och sidan är boot-placeholder", async () => {
    getActivePreviewSessionAsyncMock.mockResolvedValue({
      ...previewSession,
      lifecycleToken: null,
    });
    fetchPreviewHostReadinessVerdictMock.mockResolvedValue(readinessVerdict("failed"));
    const desktop = fakePage([bootPageProbe, bootPageProbe]);
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => desktop),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "http://127.0.0.1:3000/chat_1",
      chatId: "chat_1",
      versionId: "v1",
      previewSessionId: "ps_1",
      lifecycleToken: null,
      filesRevision: "rev_1",
    });

    expect(result.productBlocked).toBe(true);
    expect(result.skipped).toBe(false);
    expect(result.warnings.map((w) => w.code)).toEqual(["preview_boot_page"]);
    expect(desktop.reload).not.toHaveBeenCalled();
    expect(fetchPreviewHostReadinessVerdictMock).toHaveBeenCalledWith("ps_1", {
      expectedVersionId: "v1",
      expectedLifecycleToken: null,
    });
  });

  it("klassar tomt/misslyckat svar som preview_probe_unreadable utan att skylla på preview-hosten", async () => {
    let nowMs = 1_000;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    getActivePreviewSessionAsyncMock.mockResolvedValue(previewSession);
    fetchPreviewHostReadinessVerdictMock.mockResolvedValue(readinessVerdict("starting"));
    const emptyProbe = { title: "", h1: null, bodyText: "" };
    const desktop = fakePage(Array.from({ length: 20 }, () => emptyProbe));
    desktop.waitForTimeout.mockImplementation(async () => {
      nowMs = 40_000;
    });
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => desktop),
      close: vi.fn(async () => {}),
    });

    try {
      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });

      expect(result.productBlocked).toBe(false);
      expect(result.skipped).toBe(false);
      expect(result.warnings.map((w) => w.code)).toEqual(["preview_probe_unreadable"]);
      expect(result.warnings[0]?.message).not.toMatch(
        /preview-host|Preview-host|startsidan|Startar preview|Fly/i,
      );
    } finally {
      dateNow.mockRestore();
    }
  });

  it("blockerar inte när runtimen blir klar efter den gamla 20s-budgeten om readiness säger ready", async () => {
    let nowMs = 1_000;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    getActivePreviewSessionAsyncMock.mockResolvedValue(previewSession);
    fetchPreviewHostReadinessVerdictMock
      .mockResolvedValueOnce(readinessVerdict("starting"))
      .mockResolvedValue(readinessVerdict("ready"));
    const desktop = fakePage([
      bootPageProbe,
      liveBootProbe,
      { anchors: [], images: [], ctas: [], forms: [] },
      false,
    ]);
    desktop.waitForTimeout.mockImplementation(async (delayMs?: number) => {
      nowMs += delayMs ?? 0;
      if (nowMs < 22_000) nowMs = 22_000;
    });
    const mobile = fakePage([{ status: "not_applicable" }, false]);
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    try {
      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });

      expect(nowMs).toBeGreaterThanOrEqual(22_000);
      expect(result.productBlocked).toBe(false);
      expect(result.skipped).toBe(false);
      expect(result.warnings.map((w) => w.code)).not.toContain("preview_boot_page");
      expect(desktop.reload).toHaveBeenCalled();
    } finally {
      dateNow.mockRestore();
    }
  });

  it("klassar inte httpReady:false som redo bara för att readinessState är ready", async () => {
    let nowMs = 1_000;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    getActivePreviewSessionAsyncMock.mockResolvedValue(previewSession);
    fetchPreviewHostReadinessVerdictMock.mockResolvedValue(
      readinessVerdict("ready", { httpReady: false, running: false }),
    );
    const desktop = fakePage([bootPageProbe, bootPageProbe]);
    desktop.waitForTimeout.mockImplementation(async () => {
      nowMs = 40_000;
    });
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => desktop),
      close: vi.fn(async () => {}),
    });

    try {
      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });

      expect(result.productBlocked).toBe(false);
      expect(result.warnings.map((w) => w.code)).toEqual(["preview_boot_page"]);
      expect(desktop.reload).not.toHaveBeenCalled();
    } finally {
      dateNow.mockRestore();
    }
  });

  it("läser om sidan efter readiness-poll så en boot-placeholder under väntan påverkar beslutet", async () => {
    let nowMs = 1_000;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    getActivePreviewSessionAsyncMock.mockResolvedValue(previewSession);
    fetchPreviewHostReadinessVerdictMock.mockResolvedValue(readinessVerdict("starting"));
    const emptyProbe = { title: "", h1: null, bodyText: "" };
    const desktop = fakePage([emptyProbe, bootPageProbe]);
    desktop.waitForTimeout.mockImplementation(async () => {
      nowMs = 40_000;
    });
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => desktop),
      close: vi.fn(async () => {}),
    });

    try {
      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });

      expect(result.productBlocked).toBe(false);
      expect(result.warnings.map((w) => w.code)).toEqual(["preview_boot_page"]);
      expect(desktop.evaluate).toHaveBeenCalledTimes(2);
      expect(desktop.reload).not.toHaveBeenCalled();
    } finally {
      dateNow.mockRestore();
    }
  });

  it("försöker igen när första /status-hämtningen misslyckas och tar det lyckade ready-verdiktet", async () => {
    let nowMs = 1_000;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    getActivePreviewSessionAsyncMock.mockResolvedValue(previewSession);
    fetchPreviewHostReadinessVerdictMock
      .mockResolvedValueOnce(null)
      .mockResolvedValue(readinessVerdict("ready"));
    const desktop = fakePage([
      bootPageProbe,
      liveBootProbe,
      { anchors: [], images: [], ctas: [], forms: [] },
      false,
    ]);
    desktop.waitForTimeout.mockImplementation(async (delayMs?: number) => {
      nowMs += delayMs ?? 0;
    });
    const mobile = fakePage([{ status: "not_applicable" }, false]);
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    try {
      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });

      expect(fetchPreviewHostReadinessVerdictMock).toHaveBeenCalledTimes(2);
      expect(result.productBlocked).toBe(false);
      expect(result.skipped).toBe(false);
      expect(result.warnings.map((w) => w.code)).not.toContain("preview_probe_unreadable");
      expect(desktop.reload).toHaveBeenCalled();
    } finally {
      dateNow.mockRestore();
    }
  });

  it("faller tillbaka på HTML-poll som preview_probe_unreadable när /status misslyckas hela vägen till deadline", async () => {
    let nowMs = 1_000;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    getActivePreviewSessionAsyncMock.mockResolvedValue(previewSession);
    fetchPreviewHostReadinessVerdictMock.mockResolvedValue(null);
    const desktop = fakePage([bootPageProbe, bootPageProbe]);
    desktop.waitForTimeout.mockImplementation(async () => {
      nowMs = 40_000;
    });
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => desktop),
      close: vi.fn(async () => {}),
    });

    try {
      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });

      expect(fetchPreviewHostReadinessVerdictMock).toHaveBeenCalled();
      expect(result.productBlocked).toBe(false);
      expect(result.warnings.map((w) => w.code)).toEqual(["preview_probe_unreadable"]);
      expect(result.warnings[0]?.message).not.toMatch(
        /preview-host|Preview-host|startsidan|Startar preview|Fly/i,
      );
    } finally {
      dateNow.mockRestore();
    }
  });

  it("skyller inte på preview-hosten när readiness saknas och HTML-poll lämnar en startsida", async () => {
    const desktop = fakePage(Array.from({ length: 20 }, () => bootPageProbe));
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => desktop),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
    });

    expect(result.productBlocked).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.warnings.map((w) => w.code)).toEqual(["preview_probe_unreadable"]);
    expect(result.warnings[0]?.message).not.toMatch(
      /preview-host|Preview-host|startsidan|Startar preview|Fly/i,
    );
    expect(applyCaptureRequestGateMock).toHaveBeenCalledTimes(1);
  });

  it("väntar igenom en övergående boot-sida innan produktkontrollen fortsätter", async () => {
    const desktop = fakePage([
      bootPageProbe,
      liveBootProbe,
      liveBootProbe,
      { anchors: [], images: [], ctas: [], forms: [] },
      false,
    ]);
    const mobile = fakePage([{ status: "not_applicable" }, false]);
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
    });

    expect(result.productBlocked).toBe(false);
    expect(result.skipped).toBe(false);
    expect(result.warnings.map((w) => w.code)).not.toContain("preview_boot_page");
    expect(desktop.reload).toHaveBeenCalledTimes(1);
    expect(applyCaptureRequestGateMock).toHaveBeenCalledTimes(2);
  });

  it("börjar boot-retryn vid första probe även efter långsam navigation", async () => {
    let nowMs = 1_000;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    const desktop = fakePage([
      bootPageProbe,
      liveBootProbe,
      { anchors: [], images: [], ctas: [], forms: [] },
      false,
    ]);
    desktop.goto.mockImplementation(async () => {
      nowMs += 20_000;
    });
    desktop.waitForTimeout.mockImplementation(async (delayMs?: number) => {
      nowMs += delayMs ?? 0;
    });
    const mobile = fakePage([{ status: "not_applicable" }, false]);
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    try {
      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });

      expect(result.productBlocked).toBe(false);
      expect(result.warnings.map((w) => w.code)).not.toContain("preview_boot_page");
    } finally {
      dateNow.mockRestore();
    }
  });

  it("fortsätter polla när första evaluate misslyckas (null) innan boot syns", async () => {
    const desktop = fakePage([
      null, // meta-refresh / transient evaluate failure — must not fail-open
      bootPageProbe,
      liveBootProbe,
      liveBootProbe,
      { anchors: [], images: [], ctas: [], forms: [] },
      false,
    ]);
    const mobile = fakePage([{ status: "not_applicable" }, false]);
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
    });

    expect(desktop.waitForTimeout).toHaveBeenCalled();
    expect(result.productBlocked).toBe(false);
    expect(result.warnings.map((w) => w.code)).not.toContain("preview_boot_page");
  });

  it("klassar evaluate-miss som preview_probe_unreadable, inte preview_boot_page", async () => {
    let nowMs = 1_000;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    const desktop = fakePage(Array.from({ length: 20 }, () => null));
    desktop.waitForTimeout.mockImplementation(async (delayMs?: number) => {
      nowMs += delayMs ?? 0;
    });
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => desktop),
      close: vi.fn(async () => {}),
    });

    try {
      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });

      expect(result.productBlocked).toBe(false);
      expect(result.warnings.map((w) => w.code)).toEqual(["preview_probe_unreadable"]);
      expect(result.warnings[0]?.message).not.toMatch(
        /preview-host|Preview-host|startsidan|Startar preview|Fly/i,
      );
      expect(desktop.waitForTimeout).toHaveBeenCalled();
    } finally {
      dateNow.mockRestore();
    }
  });

  it("väntar igenom titled-but-empty body (partiell Next-kompilering)", async () => {
    const titledEmpty = { title: "Home", h1: null, bodyText: "" };
    const desktop = fakePage([
      titledEmpty,
      liveBootProbe,
      liveBootProbe,
      { anchors: [], images: [], ctas: [], forms: [] },
      false,
    ]);
    const mobile = fakePage([{ status: "not_applicable" }, false]);
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
    });

    expect(result.productBlocked).toBe(false);
    expect(result.warnings.map((w) => w.code)).not.toContain("preview_boot_page");
  });

  it("klassar titled-but-empty vid deadline som oläsbart, inte startsida", async () => {
    let nowMs = 1_000;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    const titledEmpty = { title: "Home", h1: null, bodyText: "" };
    const desktop = fakePage(Array.from({ length: 20 }, () => titledEmpty));
    desktop.waitForTimeout.mockImplementation(async (delayMs?: number) => {
      nowMs += delayMs ?? 0;
    });
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => desktop),
      close: vi.fn(async () => {}),
    });

    try {
      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });

      expect(result.productBlocked).toBe(false);
      expect(result.warnings.map((w) => w.code)).toEqual(["preview_probe_unreadable"]);
      expect(
        isPreviewHostBootPage({ title: "Home", h1: null, bodyText: "" }),
      ).toBe(false);
    } finally {
      dateNow.mockRestore();
    }
  });

  it("rapporterar en kraschad undersida utan att blockera versionen", async () => {
    const desktop = fakePage([
      liveBootProbe,
      { anchors: [], images: [], ctas: [], forms: [] },
      false, // startsidans overlay — previewen lever
      ["/chat_1/om-oss"], // länkar att crawla
      true, // undersidans overlay — kraschad
    ]);
    const mobile = fakePage([{ status: "not_applicable" }, false]);
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
    });

    // Startsidan lever → versionen får inte blockeras av en undersida.
    expect(result.productBlocked).toBe(false);
    expect(result.routesChecked).toBe(2);
    expect(result.warnings.some((w) => w.route === "/chat_1/om-oss")).toBe(true);
  });

  /**
   * Crawlen navigerar bort desktop-sidan från startsidan. `catch`-blockets
   * overlay-omprövning får därför inte längre lita på att `page` beskriver
   * startsidan — annars kan en död startsida läsas som grön, och en kraschad
   * undersida kan blockera fast happy-pathen bara varnar för den.
   */
  describe("overlay-omprövning efter att crawlen flyttat desktop-sidan", () => {
    function browserWhereMobileFails(desktopResults: unknown[]) {
      const desktop = fakePage(desktopResults);
      let call = 0;
      return {
        newPage: vi.fn(async () => {
          call += 1;
          if (call === 1) return desktop;
          throw new Error("mobile viewport failed");
        }),
        close: vi.fn(async () => {}),
      };
    }

    it("blockerar fortfarande när STARTSIDAN var död", async () => {
      launchCaptureBrowserMock.mockResolvedValue(
        browserWhereMobileFails([
          liveBootProbe,
          { anchors: [], images: [], ctas: [], forms: [] },
          true, // startsidan visade felöverlägget
          ["/chat_1/om-oss"],
          false,
        ]),
      );

      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });

      expect(result.productBlocked).toBe(true);
      expect(result.skipped).toBe(false);
    });

    it("blockerar inte när bara en UNDERSIDA var död", async () => {
      launchCaptureBrowserMock.mockResolvedValue(
        browserWhereMobileFails([
          liveBootProbe,
          { anchors: [], images: [], ctas: [], forms: [] },
          false, // startsidan var frisk
          ["/chat_1/om-oss"],
          true, // undersidan kraschade
        ]),
      );

      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
      });

      expect(result.productBlocked).toBe(false);
    });
  });
});

describe("shouldPersistPostcheckScreenshots", () => {
  it("skippar upload på follow-up utan sensor", () => {
    expect(
      shouldPersistPostcheckScreenshots({
        captureEnabled: true,
        liveReviewAllowed: true,
        versionNumber: 2,
        warnings: [],
      }),
    ).toBe(false);
  });

  it("behåller upload på v1 och på follow-up med sensor när åtkomst finns", () => {
    expect(
      shouldPersistPostcheckScreenshots({
        captureEnabled: true,
        liveReviewAllowed: true,
        versionNumber: 1,
        warnings: [],
      }),
    ).toBe(true);
    expect(
      shouldPersistPostcheckScreenshots({
        captureEnabled: true,
        liveReviewAllowed: true,
        versionNumber: 2,
        warnings: [{ code: "broken_image", message: "Bilden laddade inte" }],
      }),
    ).toBe(true);
  });

  it("skippar upload vid flag_off och grant_off även om capture är på", () => {
    expect(
      shouldPersistPostcheckScreenshots({
        captureEnabled: true,
        liveReviewAllowed: false,
        versionNumber: 1,
        warnings: [],
      }),
    ).toBe(false);
    expect(
      shouldPersistPostcheckScreenshots({
        captureEnabled: true,
        liveReviewAllowed: false,
        versionNumber: 2,
        warnings: [{ code: "broken_image", message: "Bilden laddade inte" }],
      }),
    ).toBe(false);
  });

  it("skippar upload när capture är av", () => {
    expect(
      shouldPersistPostcheckScreenshots({
        captureEnabled: false,
        liveReviewAllowed: true,
        versionNumber: 1,
        warnings: [],
      }),
    ).toBe(false);
  });
});

describe("capturePostcheckJpeg", () => {
  it("retry:ar en gång och returnerar buffern när andra försöket lyckas", async () => {
    const page = {
      screenshot: vi
        .fn()
        .mockRejectedValueOnce(new Error("page.screenshot: Target page, context or browser has been closed"))
        .mockResolvedValueOnce(Buffer.from("desk-ok")),
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      capturePostcheckJpeg(page as never, { attempts: 2, viewport: "desktop", versionId: "v1" }),
    ).resolves.toEqual(Buffer.from("desk-ok"));
    expect(page.screenshot).toHaveBeenCalledTimes(2);
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("returnerar null efter slutförsök utan att kasta — inget postcheck-fynd", async () => {
    const page = {
      screenshot: vi.fn().mockRejectedValue(new Error("page.screenshot: Timeout")),
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      capturePostcheckJpeg(page as never, { attempts: 2, viewport: "desktop", versionId: "v1" }),
    ).resolves.toBeNull();
    expect(page.screenshot).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalledWith(
      "[product-postcheck] JPEG capture failed",
      expect.objectContaining({ viewport: "desktop", attempts: 2, versionId: "v1" }),
    );
    warnSpy.mockRestore();
  });
});

describe("runProductPostcheck screenshot best-effort", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    detectAndPruneChromiumCoreDumpsMock.mockReturnValue({ count: 0, totalMb: 0 });
    isLiveReviewEnabledMock.mockReturnValue(true);
    persistLiveReviewJpegMock.mockResolvedValue("https://blob.example/live-review.jpg");
    getActivePreviewSessionAsyncMock.mockResolvedValue(null);
    fetchPreviewHostReadinessVerdictMock.mockResolvedValue(null);
    applyCaptureRequestGateMock.mockResolvedValue(undefined);
  });

  function pageWithScreenshot(
    results: unknown[],
    screenshotImpl: () => Promise<Buffer>,
  ) {
    let call = 0;
    return {
      on: vi.fn(),
      goto: vi.fn(async () => {}),
      reload: vi.fn(async () => {}),
      waitForLoadState: vi.fn(async () => {}),
      waitForTimeout: vi.fn(async () => {}),
      evaluate: vi.fn(async (pageFunction?: unknown) => {
        if (
          typeof pageFunction === "function" &&
          pageFunction.name === "captureHydrationCtaLabelsInBrowser"
        ) {
          return [];
        }
        return results[call++];
      }),
      screenshot: vi.fn(screenshotImpl),
      close: vi.fn(async () => {}),
    };
  }

  it("en misslyckad bild fäller inte postchecken och blir inte ett fynd", async () => {
    const desktop = pageWithScreenshot(
      [
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
        { anchors: [], images: [], ctas: [], forms: [] },
        false,
        [],
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
      ],
      async () => {
        throw new Error("page.screenshot: Target page, context or browser has been closed");
      },
    );
    const mobile = pageWithScreenshot([{ status: "not_applicable" }, false], async () => {
      throw new Error("screenshot failed");
    });
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
      captureEnabled: true,
    });

    expect(result.skipped).toBe(false);
    expect(result.ok).toBe(true);
    expect(result.warnings.map((warning) => warning.code)).not.toContain("console_error");
    expect(result.warnings.some((warning) => /screenshot|skärmbild/i.test(warning.message))).toBe(
      false,
    );
    expect(persistLiveReviewJpegMock).not.toHaveBeenCalled();
    expect(result.screenshots).toBeNull();
  });

  it("persisterar desktop- och mobil-JPEG när skotten lyckas", async () => {
    persistLiveReviewJpegMock
      .mockResolvedValueOnce("https://blob.example/desktop.jpg")
      .mockResolvedValueOnce("https://blob.example/mobile.jpg");
    const desktop = pageWithScreenshot(
      [
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
        { anchors: [], images: [], ctas: [], forms: [] },
        false,
        [],
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
      ],
      async () => Buffer.from("desk"),
    );
    const mobile = pageWithScreenshot([{ status: "not_applicable" }, false], async () =>
      Buffer.from("mob"),
    );
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
      versionNumber: 1,
      captureEnabled: true,
      liveReviewAllowed: true,
    });

    expect(result.skipped).toBe(false);
    expect(persistLiveReviewJpegMock).toHaveBeenCalledTimes(2);
    expect(result.screenshots).toEqual({
      desktopUrl: "https://blob.example/desktop.jpg",
      mobileUrl: "https://blob.example/mobile.jpg",
    });
  });

  it("återhämtar desktop efter ett misslyckat första skott", async () => {
    persistLiveReviewJpegMock
      .mockResolvedValueOnce("https://blob.example/desktop.jpg")
      .mockResolvedValueOnce("https://blob.example/mobile.jpg");
    let desktopShots = 0;
    const desktop = pageWithScreenshot(
      [
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
        { anchors: [], images: [], ctas: [], forms: [] },
        false,
        [],
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
      ],
      async () => {
        desktopShots += 1;
        if (desktopShots === 1) {
          throw new Error("page.screenshot: Target page, context or browser has been closed");
        }
        return Buffer.from("desk");
      },
    );
    const mobile = pageWithScreenshot([{ status: "not_applicable" }, false], async () =>
      Buffer.from("mob"),
    );
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "http://127.0.0.1:3000/chat_1",
      chatId: "chat_1",
      versionId: "v1",
      versionNumber: 1,
      captureEnabled: true,
      liveReviewAllowed: true,
    });

    expect(desktopShots).toBe(2);
    expect(result.skipped).toBe(false);
    expect(result.warnings.some((warning) => /screenshot|skärmbild/i.test(warning.message))).toBe(
      false,
    );
    expect(result.screenshots).toEqual({
      desktopUrl: "https://blob.example/desktop.jpg",
      mobileUrl: "https://blob.example/mobile.jpg",
    });
  });

  it("varnar när desktop saknas men lämnar mobil och blockerar inte", async () => {
    persistLiveReviewJpegMock.mockResolvedValueOnce("https://blob.example/mobile.jpg");
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const desktop = pageWithScreenshot(
      [
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
        { anchors: [], images: [], ctas: [], forms: [] },
        false,
        [],
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
      ],
      async () => {
        throw new Error("page.screenshot: Target page, context or browser has been closed");
      },
    );
    const mobile = pageWithScreenshot([{ status: "not_applicable" }, false], async () =>
      Buffer.from("mob"),
    );
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "http://127.0.0.1:3000/chat_1",
      chatId: "chat_1",
      versionId: "v1",
      versionNumber: 1,
      captureEnabled: true,
      liveReviewAllowed: true,
    });

    expect(desktop.screenshot).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(true);
    expect(result.productBlocked).toBe(false);
    expect(result.warnings.some((warning) => /screenshot|skärmbild/i.test(warning.message))).toBe(
      false,
    );
    expect(result.screenshots).toEqual({
      desktopUrl: null,
      mobileUrl: "https://blob.example/mobile.jpg",
    });
    expect(warnSpy.mock.calls.some((call) => String(call[0]).includes("desktop screenshot missing"))).toBe(
      true,
    );
    expect(warnSpy.mock.calls.some((call) => String(call[0]).includes("desktopUrl missing"))).toBe(
      true,
    );
    warnSpy.mockRestore();
  });

  it("skjuter med caret:'initial' — default caret:'hide' muterar inputs och fabricerar hydration-krasch", async () => {
    // Prod chat 660bfe4b v1 (2026-08-31): Playwrights default caret-gömning
    // satte inline `caret-color: transparent` på varje formulärfält medan React
    // hydrerade → hydration mismatch → Next-overlay → runtime_crash på en frisk
    // sajt. caret:"initial" är kontraktet som stänger den klassen.
    const desktop = pageWithScreenshot(
      [
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
        { anchors: [], images: [], ctas: [], forms: [] },
        false,
        [],
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
      ],
      async () => Buffer.from("desk"),
    );
    const mobile = pageWithScreenshot([{ status: "not_applicable" }, false], async () =>
      Buffer.from("mob"),
    );
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
      captureEnabled: true,
    });

    const screenshotCalls = [
      ...desktop.screenshot.mock.calls,
      ...mobile.screenshot.mock.calls,
    ] as unknown[][];
    expect(screenshotCalls.length).toBeGreaterThan(0);
    for (const call of screenshotCalls) {
      expect(call[0]).toMatchObject({ caret: "initial" });
    }
  });

  it("persisterar inte N-skärmbilder när samma version har ersatts av N+1", async () => {
    const desktop = pageWithScreenshot(
      [
        { title: "N", h1: "Hero", bodyText: "Revision N" },
        { anchors: [], images: [], ctas: [], forms: [] },
        false,
        [],
        { title: "N", h1: "Hero", bodyText: "Revision N" },
      ],
      async () => Buffer.from("desk-n"),
    );
    const mobile = pageWithScreenshot(
      [{ status: "not_applicable" }, false],
      async () => Buffer.from("mobile-n"),
    );
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });
    getActivePreviewSessionAsyncMock
      .mockResolvedValueOnce({
        previewSessionId: "ps_n",
        lifecycleToken: "life_n",
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        versionId: "v1",
        filesRevision: "rev_n",
      })
      .mockResolvedValue({
        previewSessionId: "ps_n_plus_1",
        lifecycleToken: "life_n_plus_1",
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        versionId: "v1",
        filesRevision: "rev_n_plus_1",
      });

    const result = await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
      captureEnabled: true,
      previewSessionId: "ps_n",
      lifecycleToken: "life_n",
      filesRevision: "rev_n",
    });

    expect(result).toEqual(
      expect.objectContaining({
        skipped: true,
        skippedReason: "preview_superseded",
        productBlocked: false,
      }),
    );
    expect(result.screenshots).toBeUndefined();
    expect(persistLiveReviewJpegMock).not.toHaveBeenCalled();
  });

  it("fence:ar explicit legacy-null så en tokenövergång sker före JPEG-persistens", async () => {
    const desktop = pageWithScreenshot(
      [
        { title: "Legacy", h1: "Hero", bodyText: "Revision N" },
        { anchors: [], images: [], ctas: [], forms: [] },
        false,
        [],
        { title: "Legacy", h1: "Hero", bodyText: "Revision N" },
      ],
      async () => Buffer.from("legacy-desktop"),
    );
    const mobile = pageWithScreenshot(
      [{ status: "not_applicable" }, false],
      async () => Buffer.from("legacy-mobile"),
    );
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });
    getActivePreviewSessionAsyncMock
      .mockResolvedValueOnce({
        previewSessionId: "ps_shared",
        lifecycleToken: null,
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        versionId: "v1",
        filesRevision: "rev_n",
      })
      .mockResolvedValue({
        previewSessionId: "ps_shared",
        lifecycleToken: "life_n_plus_1",
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        versionId: "v1",
        filesRevision: "rev_n",
      });

    const result = await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
      captureEnabled: true,
      previewSessionId: "ps_shared",
      lifecycleToken: null,
      filesRevision: "rev_n",
    });

    expect(result.skippedReason).toBe("preview_superseded");
    expect(persistLiveReviewJpegMock).not.toHaveBeenCalled();
  });

  it("laddar inte upp live-review-JPEG vid flag_off eller grant_off", async () => {
    persistLiveReviewJpegMock
      .mockResolvedValueOnce("https://blob.example/desktop.jpg")
      .mockResolvedValueOnce("https://blob.example/mobile.jpg");
    const desktop = pageWithScreenshot(
      [
        { title: "Init", h1: "Hero", bodyText: "Åtkomst av." },
        { anchors: [], images: [], ctas: [], forms: [] },
        false,
        [],
        { title: "Init", h1: "Hero", bodyText: "Åtkomst av." },
      ],
      async () => Buffer.from("desk"),
    );
    const mobile = pageWithScreenshot([{ status: "not_applicable" }, false], async () =>
      Buffer.from("mob"),
    );
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "http://127.0.0.1:3000/chat_1",
      chatId: "chat_1",
      versionId: "v1",
      versionNumber: 1,
      captureEnabled: true,
      liveReviewAllowed: false,
    });

    expect(result.skipped).toBe(false);
    expect(persistLiveReviewJpegMock).not.toHaveBeenCalled();
    expect(result.screenshots).toBeNull();
  });

  it("laddar inte upp live-review-JPEG på follow-up utan sensor (followup_no_sensor)", async () => {
    // Preview 2026-09-08 (chat 4a2aa301): v2/v3 laddade upp blobbar och
    // raderade dem sedan vid followup_no_sensor, men meta.screenshots
    // pekade kvar på de raderade URL:erna.
    persistLiveReviewJpegMock
      .mockResolvedValueOnce("https://blob.example/desktop.jpg")
      .mockResolvedValueOnce("https://blob.example/mobile.jpg");
    const desktop = pageWithScreenshot(
      [
        { title: "Follow-up", h1: "Hero", bodyText: "Ingen sensor." },
        { anchors: [], images: [], ctas: [], forms: [] },
        false,
        [],
        { title: "Follow-up", h1: "Hero", bodyText: "Ingen sensor." },
      ],
      async () => Buffer.from("desk"),
    );
    const mobile = pageWithScreenshot([{ status: "not_applicable" }, false], async () =>
      Buffer.from("mob"),
    );
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "http://127.0.0.1:3000/chat_1",
      chatId: "chat_1",
      versionId: "v2",
      versionNumber: 2,
      captureEnabled: true,
      liveReviewAllowed: true,
    });

    expect(result.skipped).toBe(false);
    expect(persistLiveReviewJpegMock).not.toHaveBeenCalled();
    expect(result.screenshots).toBeNull();
  });

  it("laddar upp live-review-JPEG på follow-up när en sensor slagit", async () => {
    persistLiveReviewJpegMock
      .mockResolvedValueOnce("https://blob.example/desktop.jpg")
      .mockResolvedValueOnce("https://blob.example/mobile.jpg");
    const desktop = pageWithScreenshot(
      [
        { title: "Follow-up", h1: "Hero", bodyText: "Trasig bild." },
        {
          anchors: [],
          images: [{ src: "broken.jpg", alt: "x", naturalWidth: 0, complete: true }],
          ctas: [],
          forms: [],
        },
        false,
        [],
        { title: "Follow-up", h1: "Hero", bodyText: "Trasig bild." },
      ],
      async () => Buffer.from("desk"),
    );
    const mobile = pageWithScreenshot([{ status: "not_applicable" }, false], async () =>
      Buffer.from("mob"),
    );
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "http://127.0.0.1:3000/chat_1",
      chatId: "chat_1",
      versionId: "v2",
      versionNumber: 2,
      captureEnabled: true,
      liveReviewAllowed: true,
    });

    expect(result.warnings.some((warning) => warning.code === "broken_image")).toBe(true);
    expect(persistLiveReviewJpegMock).toHaveBeenCalledTimes(2);
    expect(result.screenshots).toEqual({
      desktopUrl: "https://blob.example/desktop.jpg",
      mobileUrl: "https://blob.example/mobile.jpg",
    });
  });

  it("env-flaggan ensam räcker inte för capture", async () => {
    isLiveReviewEnabledMock.mockReturnValue(true);
    const desktop = pageWithScreenshot(
      [
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
        { anchors: [], images: [], ctas: [], forms: [] },
        false,
        [],
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
      ],
      async () => Buffer.from("desk"),
    );
    const mobile = pageWithScreenshot([{ status: "not_applicable" }, false], async () =>
      Buffer.from("mob"),
    );
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    const result = await runProductPostcheck({
      previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
      chatId: "chat_1",
      versionId: "v1",
    });

    expect(persistLiveReviewJpegMock).not.toHaveBeenCalled();
    expect(result.screenshots).toBeNull();
  });

  it("förlänger crawl-deadlinen med exakt capture-tid", () => {
    expect(resolveCrawlDeadlineMs(CRAWL_DEADLINE_MS, 0)).toBe(CRAWL_DEADLINE_MS);
    expect(resolveCrawlDeadlineMs(CRAWL_DEADLINE_MS, 15_000)).toBe(CRAWL_DEADLINE_MS + 15_000);
    expect(resolveCrawlDeadlineMs(CRAWL_DEADLINE_MS, -4)).toBe(CRAWL_DEADLINE_MS);
  });

  it("låter crawlen fortsätta efter ett långsamt desktop-skott", async () => {
    let nowMs = 0;
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
    const desktop = pageWithScreenshot(
      [
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
        { anchors: [], images: [], ctas: [], forms: [] },
        false,
        { title: "Jakob & Johan Stays", h1: "Hero", bodyText: "Handplockade." },
        ["/chat_1/om-oss"],
        false,
      ],
      async () => {
        nowMs += CRAWL_DEADLINE_MS + 1_000;
        return Buffer.from("desk");
      },
    );
    const mobile = pageWithScreenshot([{ status: "not_applicable" }, false], async () =>
      Buffer.from("mob"),
    );
    const pages = [desktop, mobile];
    let index = 0;
    launchCaptureBrowserMock.mockResolvedValue({
      newPage: vi.fn(async () => pages[index++]),
      close: vi.fn(async () => {}),
    });

    try {
      const result = await runProductPostcheck({
        previewUrl: "https://vm-fly-jakem.fly.dev/chat_1",
        chatId: "chat_1",
        versionId: "v1",
        captureEnabled: true,
      });
      expect(result.skipped).toBe(false);
      expect(result.routesChecked).toBe(2);
    } finally {
      dateNow.mockRestore();
    }
  });
});

/**
 * NFT tappar Chromium-binären för varje serverless-funktion som saknar egen
 * spårningspost, och funktionen dör då vid browser-launch med grönt bygge
 * (Codex P1 på #729). Enhetstester som mockar `executablePath` kan inte fånga
 * det — därför granskas konfigurationen direkt.
 */
describe("outputFileTracingIncludes för browser-routes", () => {
  const routesThatLaunchChromium = [
    "/api/projects/*/thumbnail",
    "/api/inspector-capture",
    "/api/inspector-element-map",
    "/api/engine/chats/*/product-postcheck",
    // runVersionPostchecks kör produktkontrollen inne i genererings- och cron-funktionerna.
    "/api/engine/chats/stream",
    "/api/engine/chats/*/stream",
    "/api/engine/postchecks",
  ];

  it("ger varje Chromium-route en egen spårningspost", () => {
    const config = readFileSync(path.join(process.cwd(), "next.config.ts"), "utf8");
    for (const route of routesThatLaunchChromium) {
      const start = config.indexOf(`"${route}": [`);
      expect(start, route).toBeGreaterThan(-1);
      const entry = config.slice(start, config.indexOf("]", start));
      expect(entry, route).toContain("./node_modules/playwright-core/browsers.json");
      expect(entry, route).toContain("./node_modules/@sparticuz/chromium/bin/**");
    }
  });

  it("spårar registerblockens filpaket in i följdorderns separata funktion", () => {
    const config = readFileSync(path.join(process.cwd(), "next.config.ts"), "utf8");
    const start = config.indexOf('"/api/engine/chats/*/stream": [');
    expect(start).toBeGreaterThan(-1);
    expect(config.slice(start, config.indexOf("]", start))).toContain("./src/lib/sajtmaskin-registry/blocks/**");
  });
});

describe("shouldIgnoreConsoleError", () => {
  it("ignorerar Next-dev / React-devtools-brus och tom text", () => {
    expect(shouldIgnoreConsoleError("")).toBe(true);
    expect(shouldIgnoreConsoleError("   ")).toBe(true);
    expect(shouldIgnoreConsoleError("Download the React DevTools for a better development experience")).toBe(true);
    expect(shouldIgnoreConsoleError("[Fast Refresh] rebuilding")).toBe(true);
    expect(shouldIgnoreConsoleError("[HMR] connected")).toBe(true);
    expect(shouldIgnoreConsoleError("webpack-hmr disconnected")).toBe(true);
    expect(shouldIgnoreConsoleError("WebSocket to /_next/hmr failed")).toBe(true);
    expect(shouldIgnoreConsoleError("turbopack-hmr disconnected")).toBe(true);
  });

  it("släpper igenom riktiga console-fel", () => {
    expect(shouldIgnoreConsoleError("TypeError: x is not a function")).toBe(false);
    expect(shouldIgnoreConsoleError("Failed to load resource")).toBe(false);
  });

  it("släpper igenom den härledda script-tag-varningen (den filtreras villkorat i evaluateBrowserRuntimeIssues)", () => {
    expect(
      shouldIgnoreConsoleError(
        "Encountered a script tag while rendering React component. Scripts cannot be rendered as React children.",
      ),
    ).toBe(false);
    expect(
      shouldIgnoreConsoleError("ENCOUNTERED A SCRIPT TAG WHILE RENDERING REACT COMPONENT"),
    ).toBe(false);
    expect(
      shouldIgnoreConsoleError(
        "Hydration failed because the server rendered HTML didn't match the client.",
      ),
    ).toBe(false);
  });
});

describe("shouldIgnoreFailedRequest", () => {
  it("ignorerar SSRF-grindens blockedbyclient och ERR_ABORTED", () => {
    expect(shouldIgnoreFailedRequest("https://evil.example/x", "blockedbyclient")).toBe(true);
    expect(shouldIgnoreFailedRequest("https://evil.example/x", "net::ERR_BLOCKED_BY_CLIENT")).toBe(true);
    expect(shouldIgnoreFailedRequest("https://cdn.example/a.js", "net::ERR_ABORTED")).toBe(true);
  });

  it("ignorerar HMR och source maps", () => {
    expect(shouldIgnoreFailedRequest("https://host/_next/webpack-hmr", "socket hang up")).toBe(true);
    expect(shouldIgnoreFailedRequest("https://host/app.js.map", "net::ERR_FAILED")).toBe(true);
  });

  // SM-062: Next 16.3 döpte om endpointen. En misslyckad HMR-handskakning är
  // brus — vanligt på Fly där edge-proxyn inte alltid klarar WS genom
  // chatId-prefixet — och får inte räknas som defekt i användarens sajt.
  it("ignorerar Next 16.3:s omdöpta HMR-sökväg och Turbopacks", () => {
    expect(shouldIgnoreFailedRequest("https://host/chat_1/_next/hmr?id=abc", "socket hang up")).toBe(
      true,
    );
    expect(shouldIgnoreFailedRequest("https://host/_next/turbopack-hmr", "net::ERR_FAILED")).toBe(
      true,
    );
  });

  it("låter en riktig rutt som bara innehåller hmr passera som fel", () => {
    expect(shouldIgnoreFailedRequest("https://host/hmr-dashboard", "net::ERR_FAILED")).toBe(false);
  });

  it("släpper igenom riktiga request-fel", () => {
    expect(shouldIgnoreFailedRequest("https://host/api/data", "net::ERR_FAILED")).toBe(false);
  });
});

describe("shouldIgnoreHttpStatus", () => {
  it("ignorerar favicon, maps, HMR och 4xx på /_next/", () => {
    expect(shouldIgnoreHttpStatus("https://host/favicon.ico", 404)).toBe(true);
    expect(shouldIgnoreHttpStatus("https://host/static/app.js.map", 404)).toBe(true);
    expect(shouldIgnoreHttpStatus("https://host/_next/webpack-hmr", 500)).toBe(true);
    expect(shouldIgnoreHttpStatus("https://host/_next/static/chunks/main.js", 404)).toBe(true);
  });

  it("ignorerar inte dokument-nivå 4xx/5xx eller 5xx utanför /_next/-4xx-regeln", () => {
    expect(shouldIgnoreHttpStatus("https://host/chat_1/about", 404)).toBe(false);
    expect(shouldIgnoreHttpStatus("https://host/chat_1", 500)).toBe(false);
    expect(shouldIgnoreHttpStatus("https://host/_next/static/chunks/main.js", 500)).toBe(false);
  });
});

describe("isHydrationConsoleError", () => {
  it("matchar React hydration-formuleringar", () => {
    expect(isHydrationConsoleError("Hydration failed because the initial UI does not match")).toBe(true);
    expect(isHydrationConsoleError("Error while hydrating")).toBe(true);
    expect(isHydrationConsoleError("A tree hydrated but some attributes of the server rendered HTML didn't match")).toBe(true);
    expect(isHydrationConsoleError("Text content did not match. Server: \"A\" Client: \"B\"")).toBe(true);
    expect(isHydrationConsoleError("Text content does not match server-rendered HTML")).toBe(true);
    expect(isHydrationConsoleError("Didn't match the client")).toBe(true);
    expect(isHydrationConsoleError("server-rendered HTML")).toBe(true);
  });

  it("matchar inte bare 'mismatch' eller orelaterade fel", () => {
    expect(isHydrationConsoleError("Type mismatch in props")).toBe(false);
    expect(isHydrationConsoleError("schema mismatch")).toBe(false);
    expect(isHydrationConsoleError("TypeError: x is not a function")).toBe(false);
  });
});

describe("hydration CTA DOM-loss gate", () => {
  const hydrationIssue: BrowserRuntimeIssue = {
    kind: "console",
    route: "/chat_1",
    message: "Hydration failed because the server rendered HTML didn't match the client.",
  };

  it("blocks when a server-rendered offer CTA disappears after hydration", () => {
    const baseline = extractServerCtaBaseline(`
      <html><body><main><section class="hero">
        <a href="#kontakt">Få en kostnadsfri offert</a>
      </section></main></body></html>
    `);

    const result = evaluateHydrationDomLoss(
      baseline,
      { hydrationCtaLabels: [] },
      [hydrationIssue],
      "/chat_1",
    );

    expect(baseline.labels).toEqual(["få en kostnadsfri offert"]);
    expect(result.productBlocked).toBe(true);
    expect(codes(result)).toEqual(["hydration_dom_loss"]);
    expect(result.warnings[0]?.text).toContain("kostnadsfri offert");
  });

  it("does not block a hydration warning when the server CTA remains in the DOM", () => {
    const baseline = extractServerCtaBaseline(
      "<main><button class='primary-action'>Boka möte</button></main>",
    );
    expect(
      evaluateHydrationDomLoss(
        baseline,
        { hydrationCtaLabels: ["Boka möte"] },
        [hydrationIssue],
        "/chat_1",
      ),
    ).toEqual({ warnings: [], productBlocked: false });
  });

  it("blocks when a server CTA is replaced even if the client count is unchanged", () => {
    const baseline = extractServerCtaBaseline(
      "<main><a class='primary-action'>Få offert</a></main>",
    );
    const result = evaluateHydrationDomLoss(
      baseline,
      { hydrationCtaLabels: ["Kontakta oss"] },
      [hydrationIssue],
      "/chat_1",
    );

    expect(result.productBlocked).toBe(true);
    expect(result.warnings[0]?.message).toContain("1 serverrenderad CTA");
    expect(result.warnings[0]?.text).toContain("få offert");
  });

  it("uses the mobile baseline and mobile hydration signal independently", () => {
    const result = evaluateHydrationDomLossForViewports({
      desktopBaseline: { labels: ["boka möte"] },
      desktopSnapshot: { hydrationCtaLabels: ["Boka möte"] },
      mobileBaseline: { labels: ["få offert"] },
      mobileSnapshot: { hydrationCtaLabels: [] },
      issues: [
        {
          ...hydrationIssue,
          viewport: "mobile",
        },
      ],
      startRoute: "/chat_1",
    });

    expect(result.productBlocked).toBe(true);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.message).toContain("(mobil)");
    expect(result.warnings[0]?.text).toContain("få offert");
  });

  it("does not infer DOM loss without a hydration signal on the start route", () => {
    const baseline = extractServerCtaBaseline(
      "<main><button class='primary-action'>Boka möte</button></main>",
    );
    expect(
      evaluateHydrationDomLoss(baseline, { hydrationCtaLabels: [] }, [], "/chat_1"),
    ).toEqual({ warnings: [], productBlocked: false });
  });
});

describe("evaluateBrowserRuntimeIssues (advisory-only)", () => {
  it("klassificerar hydration vs console vs request vs http och blockar aldrig", () => {
    const issues: BrowserRuntimeIssue[] = [
      { kind: "console", route: "/chat_1", message: "Hydration failed because UI mismatch" },
      { kind: "console", route: "/chat_1", message: "TypeError: boom" },
      {
        kind: "requestfailed",
        route: "/chat_1",
        message: "GET https://host/api/x: net::ERR_FAILED",
        url: "https://host/api/x",
      },
      {
        kind: "http",
        route: "/chat_1/about",
        message: "404 https://host/chat_1/about",
        url: "https://host/chat_1/about",
        status: 404,
      },
    ];
    const result = evaluateBrowserRuntimeIssues(issues);
    expect(result.productBlocked).toBe(false);
    expect(codes(result)).toEqual([
      "console_error",
      "http_error",
      "hydration_mismatch",
      "request_failed",
    ]);
    expect(result.warnings.every((w) => w.route)).toBe(true);
  });

  it("filtrerar brus och cappar till 3 per kod", () => {
    const issues: BrowserRuntimeIssue[] = [
      { kind: "console", route: "/", message: "Download the React DevTools" },
      {
        kind: "requestfailed",
        route: "/",
        message: "GET https://evil/x: blockedbyclient",
        url: "https://evil/x",
      },
      {
        kind: "http",
        route: "/",
        message: "404 https://host/favicon.ico",
        url: "https://host/favicon.ico",
        status: 404,
      },
      ...Array.from({ length: 5 }, (_, i) => ({
        kind: "console" as const,
        route: "/",
        message: `Real error ${i}`,
      })),
    ];
    const result = evaluateBrowserRuntimeIssues(issues);
    expect(result.productBlocked).toBe(false);
    expect(result.warnings).toHaveLength(3);
    expect(result.warnings.every((w) => w.code === "console_error")).toBe(true);
  });

  it("dedupar på code|route|message", () => {
    const issues: BrowserRuntimeIssue[] = [
      { kind: "console", route: "/a", message: "same" },
      { kind: "console", route: "/a", message: "same" },
      { kind: "console", route: "/b", message: "same" },
    ];
    const result = evaluateBrowserRuntimeIssues(issues);
    expect(result.warnings).toHaveLength(2);
  });

  it("släpper script-tag-varningen när ett hydreringsfel finns på samma route", () => {
    const result = evaluateBrowserRuntimeIssues([
      {
        kind: "console",
        route: "/",
        message:
          "Encountered a script tag while rendering React component. Scripts cannot be rendered as React children.",
      },
      {
        kind: "console",
        route: "/",
        message:
          "Hydration failed because the server rendered HTML didn't match the client.",
      },
      { kind: "console", route: "/", message: "TypeError: boom" },
    ]);
    expect(codes(result)).toEqual(["console_error", "hydration_mismatch"]);
    expect(result.warnings.some((w) => /script tag/i.test(w.message))).toBe(false);
    expect(result.warnings.some((w) => w.message.includes("TypeError: boom"))).toBe(true);
  });

  it("behåller script-tag-varningen på en route utan hydreringskrock", () => {
    const result = evaluateBrowserRuntimeIssues([
      {
        kind: "console",
        route: "/",
        message:
          "Hydration failed because the server rendered HTML didn't match the client.",
      },
      {
        kind: "console",
        route: "/",
        message:
          "Encountered a script tag while rendering React component. Scripts cannot be rendered as React children.",
      },
      {
        kind: "console",
        route: "/kontakt",
        message:
          "Encountered a script tag while rendering React component. Scripts cannot be rendered as React children.",
      },
    ]);
    expect(result.productBlocked).toBe(false);
    expect(codes(result)).toEqual(["console_error", "hydration_mismatch"]);
    const scriptWarnings = result.warnings.filter((w) => /script tag/i.test(w.message));
    expect(scriptWarnings).toHaveLength(1);
    expect(scriptWarnings[0]!.code).toBe("console_error");
    expect(scriptWarnings[0]!.route).toBe("/kontakt");
    expect(
      result.warnings.some((w) => w.route === "/" && /script tag/i.test(w.message)),
    ).toBe(false);
  });

  it("behåller script-tag-varningen när den är enda console-defekten", () => {
    const result = evaluateBrowserRuntimeIssues([
      {
        kind: "console",
        route: "/",
        message: "Encountered a script tag while rendering React component",
      },
    ]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]!.code).toBe("console_error");
    expect(result.warnings[0]!.message).toMatch(/script tag/i);
  });

  it("låter övriga ignore-mönster vara opåverkade", () => {
    const withHydration = evaluateBrowserRuntimeIssues([
      { kind: "console", route: "/", message: "Hydration failed because UI mismatch" },
      { kind: "console", route: "/", message: "Download the React DevTools for a better development experience" },
      { kind: "console", route: "/", message: "[Fast Refresh] rebuilding" },
      { kind: "console", route: "/", message: "[HMR] connected" },
      { kind: "console", route: "/", message: "webpack-hmr disconnected" },
    ]);
    expect(codes(withHydration)).toEqual(["hydration_mismatch"]);

    const withoutHydration = evaluateBrowserRuntimeIssues([
      { kind: "console", route: "/", message: "Download the React DevTools" },
      { kind: "console", route: "/", message: "[HMR] connected" },
      { kind: "console", route: "/", message: "TypeError: x is not a function" },
    ]);
    expect(codes(withoutHydration)).toEqual(["console_error"]);
    expect(withoutHydration.warnings[0]!.message).toContain("TypeError");
  });
});

describe("selectCrawlRoutes", () => {
  const start = "https://vm-fly-jakem.fly.dev/chat_1";

  it("behåller same-origin under pathname-prefix, droppar start/hash/externa, stabil ordning", () => {
    expect(
      selectCrawlRoutes(
        [
          "/chat_1/about",
          "#section",
          "https://evil.example/x",
          "/chat_1",
          "/chat_1/about?x=1",
          "/chat_1/pricing#top",
          "/chat_10/other",
          "https://vm-fly-jakem.fly.dev/chat_1/contact",
        ],
        start,
        5,
      ),
    ).toEqual([
      "https://vm-fly-jakem.fly.dev/chat_1/about",
      "https://vm-fly-jakem.fly.dev/chat_1/pricing",
      "https://vm-fly-jakem.fly.dev/chat_1/contact",
    ]);
  });

  it("crawlar även när previewen ligger i roten (lokal dev)", () => {
    // Prefixet är "/" här. Naiv prefix-matchning bygger "//" och matchar
    // ingenting alls, så crawlen blir tyst tom i lokal utveckling.
    expect(
      selectCrawlRoutes(["/om-oss", "/blogg"], "http://localhost:3000/", 5),
    ).toEqual(["http://localhost:3000/om-oss", "http://localhost:3000/blogg"]);
  });

  it("respekterar max och returnerar tom lista vid ogiltig start", () => {
    expect(
      selectCrawlRoutes(["/chat_1/a", "/chat_1/b", "/chat_1/c"], start, 2),
    ).toEqual([
      "https://vm-fly-jakem.fly.dev/chat_1/a",
      "https://vm-fly-jakem.fly.dev/chat_1/b",
    ]);
    expect(selectCrawlRoutes(["/chat_1/a"], "not-a-url", 5)).toEqual([]);
  });
});
