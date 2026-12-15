import { describe, expect, it } from "vitest";
import {
  assessCustomerRender, assessSketchRender, buildSketchRenderReceipt, createCustomerRenderPlan, createSketchRenderPlan,
  customerContactRegressed, observeCustomerRender, type SketchRenderObservation,
} from "./customer-render-evidence";
import type { SketchBuildReceiptV1 } from "./sketch-receipt";
import { readSketchRenderReceipt, sketchRenderReceiptPart } from "./sketch-render-receipt";
import { LEGACY_STOCK_PHOTO_FALLBACK, STOCK_PHOTO_FALLBACK } from "../post-process/priority-stock-photo";
import { resolveUserRequestForVersion } from "./version-customer-order";
import {
  collectSketchRenderObservation, customerRouteUrl, customerSiteRoute, provesCustomerControl,
} from "./customer-render-browser";

describe("evidence of a rendered customer change", () => {
  it("keeps a motion and a filter on their respective pages in a combined sentence", () => {
    const plan = createCustomerRenderPlan({ prompt:
      'Lägg till skimmer vid hover på prislänken på /priser och lägg till ett filter på /projekt och behåll sökrutan.',
    isFollowUp: true });
    expect(plan).toMatchObject({ motion: { route: "/priser", target: "price_anchor" }, controlRoute: "/projekt" });
    const shorthand = createCustomerRenderPlan({ prompt:
      'Lägg till skimmer vid hover på prislänken på /priser och ett filter på /projekt.', isFollowUp: true });
    expect(shorthand).toMatchObject({ motion: { route: "/priser" }, controlRoute: "/projekt" });
  });

  it("marks ambiguous route selection and unexercised named modes unverified", () => {
    const ambiguous = createCustomerRenderPlan({ prompt:
      'Lägg till skimmer vid hover på prislänken på /priser och /paket. Lägg till ett filter på /projekt och /galleri.',
    isFollowUp: true });
    expect(ambiguous).toMatchObject({ motionRouteUnverified: true, controlRouteUnverified: true });
    const plan = createCustomerRenderPlan({ prompt:
      'Ge loggan skimmer vid hover. Lägg till ett filter på /projekt. Valen ska heta Alla, Reparation och Restaurering.',
    isFollowUp: true });
    expect(plan).toMatchObject({ controlLabels: ["Alla", "Reparation", "Restaurering"], controlOtherModesRequested: true });
    expect(assessCustomerRender({ plan, observations: [], startRoute: "/", control: {
      route: "/projekt", label: "Reparation", pointer: "changed", keyboardReducedMotion: "changed",
    }, motion: { target: "brand", route: "/", hover: "observed", repeat: "unobserved", focus: "unobserved",
      reducedMotion: "unobserved", anchor: "unobserved" } })).toMatchObject({ status: "unverified", behaviors: [
        { kind: "motion", status: "passed" }, { kind: "control", status: "unverified" },
      ] });
  });

  it.each([
    "Lägg till ett filter på /projekt för Service och Reparation.",
    "Lägg till ett kategorifilter på /projekt med alternativen Service eller Reparation.",
    "Låt besökaren filtrera projekten efter Service och Reparation på /projekt.",
    "Lägg till ett filter. Filtervalen ska kallas Service och Reparation på /projekt.",
  ])("binds alternatives literally from %s", (order) => {
    const plan = createCustomerRenderPlan({ prompt: `Ge loggan skimmer vid hover. ${order}`, isFollowUp: true,
      requestedEvidence: ["Lägg till ett filter för Prylar och Delar.", order] });
    expect(plan).toMatchObject({ controlLabels: ["Service", "Reparation"], controlRoute: "/projekt", controlOtherModesRequested: true });
  });

  it("keeps missing alternatives or unrelated observations unverified", () => {
    for (const prompt of [
      "Lägg till ett filter på /projekt för att visa aktiva projekt.",
      'Lägg till ett filter på /projekt med "Reparation".',
    ]) {
      const plan = createCustomerRenderPlan({ prompt, isFollowUp: true });
      expect(plan.controlOptionsUnverified).toBe(prompt.includes("för att") ? true : undefined);
      const control = { route: "/projekt", label: "Visa arkiv", pointer: "changed", keyboardReducedMotion: "changed" } as const;
      expect(assessCustomerRender({ plan, observations: [], startRoute: "/", control })).toMatchObject({
        status: "unverified", control: { pointer: "unobserved", keyboardReducedMotion: "unobserved" },
      });
    }
  });

  it("finds old opening hours on the about page on both viewports", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Ändra öppettiderna från 9.00–16.00 till 08:00–15:30 överallt.",
      isFollowUp: true,
    });
    const observations = ["/", "/om"].flatMap((route) =>
      (["desktop", "mobile"] as const).map((viewport) => observeCustomerRender(plan, { route, viewport }, {
        text: route === "/" ? "Öppettider 08.00–15.30" : "Öppettider 9.00–16.00",
        mailLinks: [],
      })),
    );
    expect(assessCustomerRender({ plan, observations, startRoute: "/" })).toMatchObject({
      status: "mismatch",
      checks: expect.arrayContaining([
        { kind: "opening_hours", route: "/", viewport: "desktop", status: "present" },
        { kind: "opening_hours", route: "/om", viewport: "desktop", status: "missing" },
        { kind: "opening_hours", route: "/om", viewport: "mobile", status: "missing" },
      ]),
    });
  });

  it("keeps a previously attested route in scope even when the new page has no opening hours", () => {
    const plan = createCustomerRenderPlan({ prompt: "Byt öppettiderna till 09.00–16.00", isFollowUp: true });
    const observations = [observeCustomerRender(plan, { route: "/", viewport: "desktop" }, {
      text: "Öppettider 09:00-16:00", mailLinks: [],
    })];
    expect(assessCustomerRender({ plan, observations, startRoute: "/", before: {
      filesRevision: "prior-revision", routesWithOpeningHours: [{ route: "/om", viewport: "desktop" }],
    } })).toMatchObject({
      status: "unverified", beforeRevision: "prior-revision",
      checks: expect.arrayContaining([{ kind: "opening_hours", route: "/om", viewport: "desktop", status: "unobserved" }]),
    });
  });

  it("requires explicit routes even when a mobile observation is missing", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Sätt öppettider 08:00–15:30 på / och /om.",
      isFollowUp: true,
    });
    const observations = [observeCustomerRender(plan, { route: "/", viewport: "desktop" }, {
      text: "Öppettider 08:00–15:30", mailLinks: [],
    })];
    expect(assessCustomerRender({ plan, observations, startRoute: "/" })).toMatchObject({
      status: "unverified",
      checks: expect.arrayContaining([
        { kind: "opening_hours", route: "/om", viewport: "mobile", status: "unobserved" },
        { kind: "opening_hours", route: "/", viewport: "desktop", status: "present" },
      ]),
    });
  });

  it("recognizes preserved visible .example contact and rejects a fixer that deletes the footer's address", () => {
    const prompt = "Ändra hero. Behåll kontaktmejlen hej@tenn.example.";
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true });
    const observations = (["desktop", "mobile"] as const).map((viewport) => observeCustomerRender(
      plan, { route: "/kontakt", viewport }, { text: "Skriv till oss", mailLinks: ["hej@tenn.example"] },
    ));
    const footer = { path: "components/footer.tsx", content: '<a href="mailto:hej@tenn.example">Mejla</a>' };
    expect(assessCustomerRender({ plan, observations, startRoute: "/" }).status).toBe("passed");
    expect(customerContactRegressed(prompt, [footer], [{ ...footer, content: "<p>Ring oss</p>" }])).toBe(true);
    expect(customerContactRegressed("Byt kontaktmejlen hej@tenn.example", [footer], [])).toBe(false);
    expect(customerContactRegressed(prompt, [footer], [footer])).toBe(false);
    expect(JSON.stringify(assessCustomerRender({ plan, observations, startRoute: "/" }))).not.toContain("tenn.example");
  });

  it("uses the original customer order pinned to the generated version", () => {
    const messages = [
      { id: "user", role: "user", content: "Agentens omformulering", ui_parts: [
        { type: "sajtagent-build-order", originalCustomerPrompt: "Behåll kontakten exakt" },
      ] },
      { id: "version", role: "assistant", content: "Bygget är sparat" },
      { id: "later", role: "user", content: "Byt kontakten" },
    ];
    expect(resolveUserRequestForVersion({ messages, versionMessageId: "version", allowLatestFallback: false }))
      .toMatchObject({ text: "Behåll kontakten exakt", source: "version_message_id" });
    expect(resolveUserRequestForVersion({ messages, versionMessageId: "unknown", allowLatestFallback: false }).text)
      .toBe("");
  });

  it("checks prices and terse hours in the corresponding service and rejects stale values", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Ändra Pendlarservice från 690 kr till 790 kr och öppettiderna från tisdag–fredag 10–18 till tisdag–fredag 11–19.",
      isFollowUp: true,
    });
    const target = { route: "/", viewport: "desktop" } as const;
    expect(observeCustomerRender(plan, target, {
      text: "Pendlarservice 790 kr. Öppettider tisdag–fredag 11–19", mailLinks: [],
    }).present).toEqual([true, true]);
    expect(observeCustomerRender(plan, target, {
      text: "Pendlarservice 690 kr. Öppettider tisdag–fredag 10–18", mailLinks: [],
    }).present).toEqual([false, false]);
  });

  it("does not copy earlier opening-hours routes into a named service price", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Ändra priset för Baspaket från 500 kr till 650 kr.",
      isFollowUp: true,
      knownRoutes: ["/kontakt", "/priser"],
    });
    const observe = (priceText: string) => ["/kontakt", "/priser"].flatMap((route) =>
      (["desktop", "mobile"] as const).map((viewport) => observeCustomerRender(plan, { route, viewport }, {
        text: route === "/kontakt" ? "Öppettider måndag 11–19" : priceText, mailLinks: [],
      })),
    );
    const base = { plan, startRoute: "/", before: {
      filesRevision: "prior", routesWithOpeningHours: [{ route: "/kontakt", viewport: "desktop" as const }],
    } };
    expect(assessCustomerRender({ ...base, observations: observe("Baspaket 650 kr") })).toMatchObject({
      status: "passed", checks: [
        { kind: "price", route: "/priser", viewport: "desktop", status: "present" },
        { kind: "price", route: "/priser", viewport: "mobile", status: "present" },
      ],
    });
    expect(assessCustomerRender({ ...base, observations: observe("Baspaket 500 kr") }).status).toBe("mismatch");
    expect(assessCustomerRender({ ...base, observations: observe("Specialpaket 650 kr") }).status).toBe("unverified");
  });

  it.each([
    "Ändra öppettiderna på startsidan från 09–17 till 10–18. Behåll tiderna på /kontakt.",
    "Ändra öppettiderna på startsidan från 09–17 till 10–18 och behåll tiderna på /kontakt.",
  ])("keeps an explicit homepage change scoped to / and leaves /kontakt out of the change (%s)", (prompt) => {
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true, knownRoutes: ["/", "/kontakt"] });
    const check = (home: string, contact: string) => assessCustomerRender({
      plan, startRoute: "/", before: { filesRevision: "prior", routesWithOpeningHours: [{ route: "/kontakt", viewport: "desktop" }] },
      observations: ["/", "/kontakt"].flatMap((route) => (["desktop", "mobile"] as const).map((viewport) =>
        observeCustomerRender(plan, { route, viewport }, {
          text: "Öppettider " + (route === "/" ? home : contact), mailLinks: [],
        }))),
    });
    const correct = check("10–18", "09–17");
    expect(correct).toMatchObject({
      status: "unverified",
      checks: expect.arrayContaining([
        { kind: "opening_hours", route: "/", viewport: "desktop", status: "present" },
        { kind: "preserved_opening_hours", route: "/kontakt", viewport: "mobile", status: "unobserved" },
      ]),
    });
    expect(check("09–17", "10–18").status).toBe("mismatch");
  });

  it("checks explicitly preserved hours only against matching predecessor route and viewport evidence", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Ändra öppettiderna på startsidan från 09–17 till 10–18. Behåll tiderna på /kontakt.",
      isFollowUp: true,
    });
    const check = (contact: string, before?: Parameters<typeof assessCustomerRender>[0]["before"]) =>
      assessCustomerRender({
        plan, startRoute: "/", before,
        observations: ["/", "/kontakt"].flatMap((route) => (["desktop", "mobile"] as const).map((viewport) =>
          observeCustomerRender(plan, { route, viewport }, {
            text: "Öppettider " + (route === "/" ? "10–18" : contact), mailLinks: [],
          }))),
      });
    const previousCoverage = (["desktop", "mobile"] as const).map((viewport) => ({ route: "/kontakt", viewport }));
    const legacy = { filesRevision: "prior", routesWithOpeningHours: previousCoverage };
    const exact = {
      filesRevision: "prior",
      routesWithOpeningHours: previousCoverage.map((row) => ({ ...row, observedHours: [{ value: "09:00:17:00" }] })),
    };
    expect(check("09–17").status).toBe("unverified");
    expect(check("10–18", legacy).status).toBe("unverified");
    expect(check("09–17", legacy).status).toBe("unverified");
    expect(check("09–17", exact)).toMatchObject({
      status: "passed", beforeRevision: "prior",
      routesWithOpeningHours: expect.arrayContaining([
        { route: "/kontakt", viewport: "mobile", observedHours: [{ value: "09:00:17:00" }] },
      ]),
    });
    expect(check("10–18", exact)).toMatchObject({
      status: "mismatch",
      checks: expect.arrayContaining([
        { kind: "opening_hours", route: "/", viewport: "desktop", status: "present" },
        { kind: "preserved_opening_hours", route: "/kontakt", viewport: "mobile", status: "missing" },
      ]),
    });
    const desktopOnly = { ...exact, routesWithOpeningHours: exact.routesWithOpeningHours.slice(0, 1) };
    expect(check("09–17", desktopOnly).status).toBe("unverified");
  });

  it.each([
    "Ändra öppettiderna på startsidan från 09–17 till 10–18, men behåll tiderna på /kontakt",
    "Ändra öppettiderna på startsidan från 09–17 till 10–18 och behåll tiderna på /kontakt",
    "Ändra öppettiderna på startsidan från 09–17 till 10–18, och ändra inte tiderna på /kontakt",
    "Ändra öppettiderna på startsidan från 09–17 till 10–18, men låt tiderna på /kontakt vara oförändrade",
    "Ändra öppettiderna på startsidan från 09–17 till 10–18, behåll tiderna på /kontakt",
    "Change the opening hours on the home page from 09–17 to 10–18, but keep the hours on /kontakt",
    "Change the opening hours on the home page from 09–17 to 10–18 and leave the hours on /kontakt as they are",
    "Change the opening hours on the home page from 09–17 to 10–18, while the hours on /kontakt stay unchanged",
  ])("separates changed and preserved hours within a single sentence (%s)", (prompt) => {
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true });
    const check = (home: string, contact: string, useBefore = true) => assessCustomerRender({
      plan, startRoute: "/",
      before: useBefore ? {
        filesRevision: "prior",
        routesWithOpeningHours: ["/", "/kontakt"].flatMap((route) => (["desktop", "mobile"] as const).map((viewport) => ({
          route, viewport, observedHours: [{ value: "09:00:17:00" }],
        }))),
      } : undefined,
      observations: ["/", "/kontakt"].flatMap((route) => (["desktop", "mobile"] as const).map((viewport) =>
        observeCustomerRender(plan, { route, viewport }, {
          text: "Öppettider " + (route === "/" ? home : contact), mailLinks: [],
        }))),
    });
    expect(check("09–17", "09–17")).toMatchObject({
      status: "mismatch",
      checks: expect.arrayContaining([
        { kind: "opening_hours", route: "/", viewport: "desktop", status: "missing" },
        { kind: "preserved_opening_hours", route: "/kontakt", viewport: "mobile", status: "present" },
      ]),
    });
    expect(check("10–18", "09–17").status).toBe("passed");
    expect(check("10–18", "10–18")).toMatchObject({
      status: "mismatch",
      checks: expect.arrayContaining([
        { kind: "opening_hours", route: "/", viewport: "desktop", status: "present" },
        { kind: "preserved_opening_hours", route: "/kontakt", viewport: "mobile", status: "missing" },
      ]),
    });
    expect(check("10–18", "10–18", false)).toMatchObject({
      status: "unverified",
      checks: expect.arrayContaining([
        { kind: "opening_hours", route: "/", viewport: "desktop", status: "present" },
        { kind: "preserved_opening_hours", route: "/kontakt", viewport: "mobile", status: "unobserved" },
      ]),
    });
  });

  it("equates a preserved weekday range with matching individual day rows", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Behåll öppettiderna på /kontakt.", isFollowUp: true,
    });
    const collect = (text: string) => (["desktop", "mobile"] as const).map((viewport) =>
      observeCustomerRender(plan, { route: "/kontakt", viewport }, { text, mailLinks: [] }));
    const before = {
      filesRevision: "prior",
      routesWithOpeningHours: collect("Mån–ons 09–17 Tor 10–18"),
    };
    const assess = (text: string) => assessCustomerRender({ plan, startRoute: "/", before, observations: collect(text) });
    expect(assess("Mån 09–17 Tis 09–17 Ons 09–17 Tor 10–18").status).toBe("passed");
    expect(assess("Mån 09–17 Tis 10–18 Ons 09–17 Tor 10–18").status).toBe("mismatch");
  });

  it.each([
    "Ändra priset för Baspaket på /priser från 500 kr till 650 kr.",
    "Ändra priset på /priser för Baspaket från 500 kr till 650 kr.",
    "Ändra priset för Baspaket från 500 kr på /priser till 650 kr.",
    "Ändra priset för Baspaket från 500 kr till 650 kr på /priser.",
  ])("uses the routing qualifier as scope while matching the visible service name (%s)", (prompt) => {
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true });
    expect(plan.checks).toMatchObject([{ kind: "price", context: "Baspaket", routes: ["/priser"], value: "650" }]);
    const check = (price: number) => assessCustomerRender({
      plan, startRoute: "/", observations: ["/priser", "/kontakt"].flatMap((route) =>
        (["desktop", "mobile"] as const).map((viewport) => observeCustomerRender(plan, { route, viewport }, {
          text: "Baspaket " + (route === "/priser" ? price : 650) + " kr", mailLinks: [],
        }))),
    });
    expect(check(650).status).toBe("passed");
    expect(check(500).status).toBe("mismatch");
  });

  it("verifies the Linje & Eker price and hours independently on both explicit routes", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Ändra Pendlarservice från 690 kr till 790 kr och öppettiderna från tisdag–fredag 10–18 till tisdag–fredag 11–19 på / och /besok.",
      isFollowUp: true,
    });
    const observations = ["/", "/besok"].flatMap((route) => (["desktop", "mobile"] as const).map((viewport) =>
      observeCustomerRender(plan, { route, viewport }, {
        text: route === "/besok" ? "Pendlarservice 690 kr. Öppettider tisdag–fredag 11–19" : "Pendlarservice 790 kr. Öppettider tisdag–fredag 11–19",
        mailLinks: [],
      })));
    expect(assessCustomerRender({ plan, observations, startRoute: "/" })).toMatchObject({
      status: "mismatch",
      checks: expect.arrayContaining([
        { kind: "opening_hours", route: "/besok", viewport: "mobile", status: "present" },
        { kind: "price", route: "/besok", viewport: "mobile", status: "missing" },
        { kind: "price", route: "/", viewport: "desktop", status: "present" },
      ]),
    });
  });

  it.each([
    ["Ändra öppettiderna från 09–17 till 10–18 på både startsidan och /kontakt.", "/kontakt", undefined],
    ["Ändra öppettiderna från 09–17 till 10–18 på både /kontakt och startsidan.", "/kontakt", undefined],
    ["Change the opening hours from 09–17 to 10–18 on both the homepage and /kontakt.", "/kontakt", undefined],
    ["Change the opening hours from 09–17 to 10–18 on both /kontakt and the home page.", "/kontakt", undefined],
    ["Ändra öppettiderna från 09–17 till 10–18 på startsidan och kontaktsidan.", "/kontakt", ["/", "/kontakt"]],
    ["Ändra öppettiderna från 09–17 till 10–18 på kontaktsidan och startsidan.", "/kontakt", ["/", "/kontakt"]],
    ["Change the opening hours from 09–17 to 10–18 on the homepage and the contact page.", "/contact", ["/", "/contact"]],
  ] as const)("checks both named pages regardless of order (%s)", (prompt, contact, knownRoutes) => {
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true, knownRoutes });
    expect(plan.checks[0]?.routes).toEqual(["/", contact]);
    const assess = (home: string, secondary: string) => assessCustomerRender({
      plan, startRoute: "/",
      observations: ["/", contact].flatMap((route) => (["desktop", "mobile"] as const).map((viewport) =>
        observeCustomerRender(plan, { route, viewport }, {
          text: "Öppettider " + (route === "/" ? home : secondary), mailLinks: [],
        }))),
    });
    expect(assess("10–18", "10–18").status).toBe("passed");
    expect(assess("09–17", "10–18").status).toBe("mismatch");
    expect(assess("10–18", "09–17").status).toBe("mismatch");
  });

  it("keeps a named contact page unverified when its route cannot be resolved", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Ändra öppettiderna från 09–17 till 10–18 på startsidan och kontaktsidan.",
      isFollowUp: true, knownRoutes: ["/", "/om"],
    });
    const observations = (["desktop", "mobile"] as const).map((viewport) => observeCustomerRender(
      plan, { route: "/", viewport }, { text: "Öppettider 10–18", mailLinks: [] },
    ));
    expect(assessCustomerRender({ plan, observations, startRoute: "/" }).status).toBe("unverified");
  });

  it("removes the coordinated route qualifier from the visible price label", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Ändra priset för Baspaket på både /kontakt och startsidan från 500 kr till 650 kr.",
      isFollowUp: true,
    });
    expect(plan.checks).toMatchObject([{ kind: "price", context: "Baspaket", routes: ["/", "/kontakt"], value: "650" }]);
  });

  it("requests active probing only for an explicitly ordered safe control", () => {
    expect(createCustomerRenderPlan({ prompt: "Lägg till ett fungerande filter i prislistan.", isFollowUp: true }).controlRoute)
      .toBe("/");
    expect(createCustomerRenderPlan({ prompt: "Ändra färgtemat. Behåll de tre filtren.", isFollowUp: true }).controlRoute)
      .toBeUndefined();
  });

  it("scopes old and new hours to the ordered weekday", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Ändra öppettiderna för måndag från 09–17 till 10–18 på /kontakt.",
      isFollowUp: true,
    });
    const check = (text: string) => assessCustomerRender({
      plan, startRoute: "/", observations: (["desktop", "mobile"] as const).map((viewport) =>
        observeCustomerRender(plan, { route: "/kontakt", viewport }, { text, mailLinks: [] })),
    });
    expect(check("Måndag 10–18 Fredag 09–17").status).toBe("passed");
    expect(check("Måndag 09–17 Fredag 10–18").status).toBe("mismatch");
    expect(check("Fredag 10–18").status).toBe("unverified");
    expect(check("Öppettider 10–18 Fredag 09–17").status).toBe("unverified");
  });

  it("leaves two independent shifts in one clause unverified instead of blocking the correct render", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Ändra öppettiderna på /kontakt för måndag från 09–17 till 10–18 och fredag från 09–17 till 08–16.",
      isFollowUp: true,
    });
    const observations = (["desktop", "mobile"] as const).map((viewport) => observeCustomerRender(
      plan, { route: "/kontakt", viewport }, { text: "Öppettider Måndag 10–18 Fredag 08–16", mailLinks: [] },
    ));
    expect(assessCustomerRender({ plan, observations, startRoute: "/" })).toMatchObject({
      status: "unverified", checks: [],
    });
  });

  it("requires the whole ordered day group and accepts standard abbreviated labels", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Ändra öppettider från tisdag till fredag 10–18 till tisdag–fredag 11–19 på /.",
      isFollowUp: true,
    });
    const check = (text: string) => assessCustomerRender({
      plan, startRoute: "/", observations: (["desktop", "mobile"] as const).map((viewport) =>
        observeCustomerRender(plan, { route: "/", viewport }, { text, mailLinks: [] })),
    });
    expect(check("Mån. 10–18 Tis–fre: kl. 11–19").status).toBe("passed");
    expect(check("Tis–tor 11–19 Fre 10–18").status).toBe("mismatch");
    expect(check("Tis 11–19 Ons 11–19 Fre 11–19").status).toBe("unverified");
  });

  it("pins price and hours to their own routes in a compound request", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Ändra öppettiderna för måndag från 09–17 till 10–18 på /kontakt och priset för Baspaket från 500 kr till 650 kr på /priser.",
      isFollowUp: true,
    });
    expect(plan.checks.map(({ kind, routes }) => [kind, routes])).toEqual([
      ["opening_hours", ["/kontakt"]], ["price", ["/priser"]],
    ]);
    const observations = ["/priser", "/kontakt"].flatMap((route) => (["desktop", "mobile"] as const).map((viewport) =>
      observeCustomerRender(plan, { route, viewport }, {
        text: route === "/kontakt" ? "Mån 10–18" : "Baspaket 650 kr",
        mailLinks: [],
      })));
    expect(assessCustomerRender({ plan, observations, startRoute: "/" }).status).toBe("passed");
  });

  it("shares both known pages when the request explicitly names both pages together", () => {
    const plan = createCustomerRenderPlan({
      prompt: "Ändra Pendlarservice från 690 kr till 790 kr och öppettiderna från tisdag–fredag 10–18 till tisdag–fredag 11–19. Uppdatera båda uppgifterna på både startsidan och den separata sidan Besök.",
      isFollowUp: true,
      knownRoutes: ["/", "/besok"],
    });
    expect(plan.checks.map(({ kind, routes }) => [kind, routes])).toEqual([
      ["opening_hours", ["/", "/besok"]], ["price", ["/", "/besok"]],
    ]);
  });

  it("only credits a uniquely probed control in the same site route", () => {
    const evidence = { label: "Friluft", route: "/butik", pointer: "changed", keyboardReducedMotion: "changed" } as const;
    expect(provesCustomerControl(evidence, " Friluft ", "/butik")).toBe(true);
    expect(provesCustomerControl(evidence, "Friluft", "/")).toBe(false);
    expect(provesCustomerControl({ ...evidence, pointer: "no_change", keyboardReducedMotion: "unobserved" }, "Friluft", "/butik")).toBe(false);
    expect(customerRouteUrl("https://fly.example/site-id", "/om")).toBe("https://fly.example/site-id/om");
    expect(customerRouteUrl("https://fly.example/site-id", "//outside")).toBeNull();
    expect(customerSiteRoute("https://fly.example/site-id", "https://fly.example/site-identity")).toBeNull();
  });

  it.each(["/om-oss.html", "/v1.2/priser", "/_butik/återbruk/"])(
    "builds a preview URL for concrete design route %s", (route) => {
      const base = "https://fly.example/site-id/?old=1#heading";
      const target = customerRouteUrl(base, route);
      expect(target).toBe("https://fly.example/site-id" + encodeURI(route));
      expect(customerSiteRoute(base, target!)).toBe(route.replace(/\/$/, ""));
    },
  );

  it.each([
    "https://outside.test/om", "//outside.test/om", "/\\outside.test/om", "/safe/../outside", "/..",
    "/./om", "/safe/%2e%2e/outside", "/safe%2Foutside", "/om//oss", "/om?x=1", "/om#del",
    "/[slug]", "/docs/[...parts]",
  ])("rejects unsafe or non-concrete design route %s", (route) => {
    expect(customerRouteUrl("https://fly.example/site-id", route)).toBeNull();
  });
});

// Leverans 4 §5 B, contract test row 8: observation fixtures, no browser.
describe("sketch parts in the rendered page", () => {
  const RECEIPT: SketchBuildReceiptV1 = {
    v: 1,
    preparation: { id: "prep:1", revision: 2, digest: "d".repeat(64) },
    checked: true,
    parts: [
      { id: "p1", kind: "section", title: "Hero", route: "/", item: null, static: "marked", use: "on_page", deferredBecause: null },
      { id: "p2", kind: "section", title: "Meny", route: "/meny/", item: "@sajtmaskin/menu", static: "item_only", use: "on_page", deferredBecause: null },
      { id: "p3", kind: "capability", title: "Bildgalleri", route: "/galleri", item: null, static: "marked", use: "on_page",
        deferredBecause: null, dossierId: "gallery-lightbox" },
      { id: "p4", kind: "component", title: "Bokningsruta", route: "*", item: null, static: "marked", use: "on_page", deferredBecause: null },
      { id: "p5", kind: "section", title: "Team", route: "/om-oss", item: null, static: "unmarked", use: "deferred", deferredBecause: "later-page" },
      { id: "p6", kind: "capability", title: "Betalning", route: "*", item: null, static: "unmarked", use: "deferred", deferredBecause: "connection" },
    ],
    effects: [],
    functions: [
      { id: "gallery-lightbox", label: "Bildgalleri med lightbox", use: "used" },
      { id: "faq-accordion", label: "Vanliga frågor", use: "file_only" },
      { id: "calcom-booking", label: "Bokning", use: "used" },
    ],
    pinned: [],
    sourcesDigest: null,
  };
  const seen = (
    route: string, viewport: SketchRenderObservation["viewport"],
    parts: SketchRenderObservation["parts"], extra: Partial<SketchRenderObservation> = {},
  ): SketchRenderObservation => ({ route, viewport, parts, items: {}, links: [], ...extra });

  it("looks for every built part on its own page, and a site-wide one on the start page", () => {
    expect(createSketchRenderPlan(RECEIPT)).toEqual({
      parts: [
        { id: "p1", route: "/", item: null },
        { id: "p2", route: "/meny", item: "@sajtmaskin/menu" },
        // The clicked gallery is not delivered by its frame alone (pilot 2).
        { id: "p3", route: "/galleri", item: null, content: "images" },
        { id: "p4", route: "/", item: null },
      ],
      routes: ["/", "/meny", "/galleri"],
    });
    expect(createSketchRenderPlan(null)).toBeUndefined();
    expect(createSketchRenderPlan({ ...RECEIPT, parts: RECEIPT.parts.filter(({ use }) => use === "deferred") })).toBeUndefined();
  });

  it("gives present, present_hidden or missing per part from desktop and mobile", () => {
    const plan = createSketchRenderPlan(RECEIPT)!;
    const result = assessSketchRender({ plan, observations: [
      seen("/", "desktop", { p1: "shown", p4: "hidden" }, { links: ["/meny", "/galleri"] }),
      seen("/", "mobile", { p1: "shown", p4: "hidden" }),
      seen("/meny", "desktop", {}, { items: { "@sajtmaskin/menu": "shown" } }),
      seen("/meny", "mobile", {}, { items: { "@sajtmaskin/menu": "shown" } }),
      seen("/galleri", "desktop", {}),
      seen("/galleri", "mobile", {}),
    ] });
    expect(result).toEqual([
      { id: "p1", render: "present", desktop: "present", mobile: "present", reachable: true },
      // The item stands in for a part whose code lost its own marker (contract risk 2).
      { id: "p2", render: "present", desktop: "present", mobile: "present", reachable: true },
      { id: "p3", render: "missing", desktop: "missing", mobile: "missing", reachable: true },
      // In the page but not laid out: a closed dialog.
      { id: "p4", render: "present_hidden", desktop: "present_hidden", mobile: "present_hidden", reachable: true },
    ]);
  });

  it("does not count a part shown on desktop only as on the page", () => {
    const plan = createSketchRenderPlan(RECEIPT)!;
    const [p1] = assessSketchRender({ plan, observations: [
      seen("/", "desktop", { p1: "shown" }), seen("/", "mobile", {}),
    ] });
    expect(p1).toEqual({ id: "p1", render: "present_hidden", desktop: "present", mobile: "missing", reachable: true });
  });

  it("does not count a part on a page the start page does not link to as on the page", () => {
    const plan = createSketchRenderPlan(RECEIPT)!;
    const result = assessSketchRender({ plan, observations: [
      seen("/", "desktop", { p1: "shown", p4: "shown" }, { links: ["/meny/"] }),
      seen("/galleri", "desktop", { p3: "shown" }),
      seen("/galleri", "mobile", { p3: "shown" }),
    ] });
    expect(result.find(({ id }) => id === "p3")).toEqual(
      { id: "p3", render: "present_hidden", desktop: "present", mobile: "present", reachable: false });
    // A trailing slash in a link is the same page.
    expect(result.find(({ id }) => id === "p2")).toMatchObject({ reachable: true, render: "unverified" });
  });

  it("leaves a page the browser did not read unverified, never missing", () => {
    const plan = createSketchRenderPlan(RECEIPT)!;
    const result = assessSketchRender({ plan, observations: [] });
    expect(result.every(({ render, reachable }) => render === "unverified" && (reachable === null || reachable === true))).toBe(true);
    expect(result.find(({ id }) => id === "p3")?.reachable).toBeNull();
  });

  // B2 on #2281 (R1 on #2263): the browser keeps one answer per library item.
  it("never lets one library item stand in for two parts, nor for a part the code check was not sure of", () => {
    const receipt: SketchBuildReceiptV1 = { ...RECEIPT, functions: [], parts: [
      // Two parts from the same item, no part markers: the code check could not tell them apart.
      { id: "p1", kind: "section", title: "Tjänster", route: "/", item: "@sajtmaskin/card", static: "item_only", use: "unverified", deferredBecause: null },
      { id: "p2", kind: "section", title: "Priser", route: "/", item: "@sajtmaskin/card", static: "item_only", use: "unverified", deferredBecause: null },
      // Its own item, but the code check was not sure of its page.
      { id: "p3", kind: "section", title: "Meny", route: "/", item: "@sajtmaskin/menu", static: "item_only", use: "unverified", deferredBecause: null },
    ] };
    const plan = createSketchRenderPlan(receipt)!;
    expect(plan.parts.map(({ id, item }) => [id, item])).toEqual([["p1", null], ["p2", null], ["p3", null]]);
    // Only one of the two card parts is built: the page has the item once.
    const items = { "@sajtmaskin/card": "shown", "@sajtmaskin/menu": "shown" } as const;
    const result = assessSketchRender({ plan, observations: [
      seen("/", "desktop", {}, { items }), seen("/", "mobile", {}, { items }),
    ] });
    expect(result.map(({ id, render }) => [id, render])).toEqual([["p1", "unverified"], ["p2", "unverified"], ["p3", "unverified"]]);
    // A part's own marker still answers for it.
    const own = assessSketchRender({ plan, observations: [seen("/", "desktop", { p2: "shown" }), seen("/", "mobile", { p2: "shown" })] });
    expect(own.find(({ id }) => id === "p2")?.render).toBe("present");
  });

  it("makes a clicked function that is only a file missing, and gives a function needing the customer's account its own flag", () => {
    const parts = assessSketchRender({ plan: createSketchRenderPlan(RECEIPT)!, observations: [
      seen("/", "desktop", { p1: "shown", p4: "shown" }, { links: ["/galleri", "/meny"] }),
      seen("/", "mobile", { p1: "shown", p4: "shown" }),
      seen("/galleri", "desktop", { p3: "shown" }),
      seen("/galleri", "mobile", { p3: "shown" }),
    ] });
    const receipt = buildSketchRenderReceipt({
      versionId: "v1", filesRevision: "rev1", receipt: RECEIPT, parts,
      needsSetup: (id) => id === "calcom-booking",
    });
    expect(receipt).toMatchObject({ v: 1, versionId: "v1", filesRevision: "rev1", checked: true, reason: null });
    expect(receipt.functions).toEqual([
      // Its own sketch part was seen: the function's rendered evidence.
      { id: "gallery-lightbox", render: "present", needsSetup: false },
      // The file exists but no page uses it: no rendered page can show it.
      { id: "faq-accordion", render: "missing", needsSetup: false },
      // No part of its own to look for: never delivered on the code's word alone.
      { id: "calcom-booking", render: "unverified", needsSetup: true },
    ]);
  });

  // Pilot 2 (2026-12-14): the gallery section showed «Inga bilder har publicerats ännu» and the card said «Finns på sidan».
  it("never calls a clicked gallery without images present: the part and its function are present_empty", () => {
    const plan = createSketchRenderPlan(RECEIPT)!;
    const observe = (empty: string[]) => assessSketchRender({ plan, observations: [
      seen("/", "desktop", { p1: "shown", p4: "shown" }, { links: ["/galleri", "/meny"] }),
      seen("/", "mobile", { p1: "shown", p4: "shown" }),
      seen("/galleri", "desktop", { p3: "shown" }, { empty }),
      seen("/galleri", "mobile", { p3: "shown" }, { empty }),
    ] });
    const emptyParts = observe(["p3"]);
    expect(emptyParts.find(({ id }) => id === "p3")).toEqual(
      { id: "p3", render: "present_empty", desktop: "present_empty", mobile: "present_empty", reachable: true });
    const receipt = buildSketchRenderReceipt({ versionId: "v1", filesRevision: "rev1", receipt: RECEIPT, parts: emptyParts, needsSetup: () => false });
    expect(receipt.functions.find(({ id }) => id === "gallery-lightbox")?.render).toBe("present_empty");
    // Empty on one viewport only is still not delivered.
    const oneEmpty = assessSketchRender({ plan, observations: [
      seen("/", "desktop", {}, { links: ["/galleri"] }),
      seen("/galleri", "desktop", { p3: "shown" }), seen("/galleri", "mobile", { p3: "shown" }, { empty: ["p3"] }),
    ] });
    expect(oneEmpty.find(({ id }) => id === "p3")?.render).toBe("present_empty");
    // With images it is present; a part without a content need is never empty.
    expect(observe([]).find(({ id }) => id === "p3")?.render).toBe("present");
    const p1 = assessSketchRender({ plan, observations: [seen("/", "desktop", { p1: "shown" }, { empty: ["p1"] }), seen("/", "mobile", { p1: "shown" }, { empty: ["p1"] })] });
    expect(p1.find(({ id }) => id === "p1")?.render).toBe("present");
  });

  it("checks note-only galleries and contact methods on the marked part or its unique fallback", async () => {
    const receipt = { ...RECEIPT, parts: [
      { ...RECEIPT.parts[0], content: "gallery" as const },
      { ...RECEIPT.parts[1], route: "/", content: "contact" as const },
    ] };
    const plan = createSketchRenderPlan(receipt)!;
    expect(plan.parts.map((target) => target.content)).toEqual(["gallery", "contact"]);
    const rects = Element.prototype.getClientRects;
    Element.prototype.getClientRects = () => [{ width: 10, height: 10 }] as unknown as DOMRectList;
    const page = { url: () => "https://fly.example/site-id", evaluate: async (fn: (arg?: unknown) => unknown, arg?: unknown) => fn(arg) };
    const inspect = () => collectSketchRenderObservation({
      page: page as never, previewUrl: "https://fly.example/site-id", expectedRoute: "/", viewport: "desktop",
      hasErrorOverlay: () => false, plan,
    });
    try {
      document.body.innerHTML = `
        <section data-sajtmaskin-part="p1"><h2>Galleri</h2><img src="/x" style="display:none"></section>
        <section data-sajtmaskin-item="@sajtmaskin/menu"><a href="https://example.org/">Hör av dig</a></section>`;
      expect((await inspect())?.empty).toEqual(["p1", "p2"]);
      document.querySelector("[data-sajtmaskin-item]")!.innerHTML =
        '<form><input type="email"><button>Prenumerera</button></form>';
      expect((await inspect())?.empty).toEqual(["p1", "p2"]);
      document.querySelector("form")!.innerHTML = "<textarea></textarea><button>Skicka fråga</button>";
      expect((await inspect())?.empty).toEqual(["p1"]);
      document.body.innerHTML = `
        <section data-sajtmaskin-part="p1"><img src="/a"><img src="/b"></section>
        <section data-sajtmaskin-item="@sajtmaskin/menu"><a href="mailto:hej@example.org">Skriv</a></section>`;
      expect((await inspect())?.empty).toEqual([]);
    } finally {
      Element.prototype.getClientRects = rects;
      document.body.innerHTML = "";
    }
  });

  it.each([STOCK_PHOTO_FALLBACK, LEGACY_STOCK_PHOTO_FALLBACK])("flags mixed or all-placeholder galleries without flagging other SVGs", async (graphic) => {
    const rects = Element.prototype.getClientRects;
    Element.prototype.getClientRects = () => [{ width: 10, height: 10 }] as unknown as DOMRectList;
    const page = { url: () => "https://fly.example/site-id", evaluate: async (fn: (arg?: unknown) => unknown, arg?: unknown) => fn(arg) };
    try {
      document.body.innerHTML = `
        <section data-sajtmaskin-part="p1"><img src="data:image/svg+xml,%3Csvg%2F%3E"><img src="/a.jpg">
          <div style="display:none" data-stock-photo-fallback="graphic"></div></section>
        <section data-sajtmaskin-item="@sajtmaskin/menu"><img src="/a.jpg"><img src="/b.jpg"></section>
        <section data-sajtmaskin-item="@sajtmaskin/menu"><img src="${graphic}"><img src="${graphic}"></section>
        <section data-sajtmaskin-part="p3"><button><img src="/b.jpg"></button></section>
        <section data-sajtmaskin-part="p4"><img src="/a.jpg"><img src="/b.jpg">
          <div aria-hidden="true" data-stock-photo-fallback="graphic"></div></section>
        <div data-sajtmaskin-part="p5" aria-hidden="true" data-stock-photo-fallback="graphic"></div>
        <section data-sajtmaskin-part="p3"><button><img src="/a.jpg"></button><button><img src="${graphic}"></button></section>`;
      const observation = await collectSketchRenderObservation({
        page: page as never, previewUrl: "https://fly.example/site-id", expectedRoute: "/", viewport: "desktop",
        hasErrorOverlay: () => false,
        plan: { routes: ["/"], parts: [
          { id: "p1", route: "/", item: null, content: "gallery" },
          { id: "p2", route: "/", item: "@sajtmaskin/menu", content: "gallery" },
          { id: "p3", route: "/", item: null, content: "images" },
          { id: "p4", route: "/", item: null, content: "gallery" },
          { id: "p5", route: "/", item: null, content: "images" },
        ] },
      });
      expect(observation?.placeholders).toEqual(["p2", "p3", "p4", "p5"]);
      expect(observation?.empty).toEqual([]);
      const parts = assessSketchRender({ plan: createSketchRenderPlan(RECEIPT)!, observations: [
        seen("/", "desktop", {}, { links: ["/galleri"] }), seen("/galleri", "desktop", { p3: "shown" }),
        seen("/galleri", "mobile", { p3: "shown" }, { placeholders: observation?.placeholders }),
      ] });
      const receipt = buildSketchRenderReceipt({ versionId: "v1", filesRevision: "rev1", receipt: RECEIPT, parts, needsSetup: () => false });
      const saved = readSketchRenderReceipt([sketchRenderReceiptPart(receipt)]);
      expect(saved?.parts.find((p) => p.id === "p3")?.render).toBe("present_placeholder");
      expect(saved?.functions.find((fn) => fn.id === "gallery-lightbox")?.render).toBe("present_placeholder");
    } finally {
      Element.prototype.getClientRects = rects;
      document.body.innerHTML = "";
    }
  });

  it("reads a gallery part as empty when no image sits in a laid-out button or link", async () => {
    document.body.innerHTML = `
      <section data-sajtmaskin-part="p2"><h2>Tidigare arbeten</h2><p>Inga bilder har publicerats ännu.</p></section>
      <section data-sajtmaskin-part="p3"><img src="/a.jpg" alt="Bara en bild"></section>
      <section data-sajtmaskin-part="p4"><ul><li><button type="button"><img src="/placeholder.svg?text=studio" alt="Studio"></button></li></ul></section>
      <section data-sajtmaskin-part="p5"><p>Ingen bild, inget behov</p></section>`;
    const rects = Element.prototype.getClientRects;
    Element.prototype.getClientRects = function () {
      return [{ width: 10, height: 10 }] as unknown as DOMRectList;
    };
    try {
      const page = { url: () => "https://fly.example/site-id", evaluate: async (fn: (arg?: unknown) => unknown, arg?: unknown) => fn(arg) };
      const observation = await collectSketchRenderObservation({
        page: page as never, previewUrl: "https://fly.example/site-id", expectedRoute: "/", viewport: "desktop",
        hasErrorOverlay: () => false,
        plan: { routes: ["/"], parts: [
          { id: "p2", route: "/", item: null, content: "images" }, { id: "p3", route: "/", item: null, content: "images" },
          { id: "p4", route: "/", item: null, content: "images" }, { id: "p5", route: "/", item: null },
        ] },
      });
      expect(observation?.parts).toEqual({ p2: "shown", p3: "shown", p4: "shown", p5: "shown" });
      // A text-only frame and an image nobody can open are empty; a thumbnail button is the gallery.
      expect(observation?.empty).toEqual(["p2", "p3"]);
    } finally {
      Element.prototype.getClientRects = rects;
      document.body.innerHTML = "";
    }
  });

  it("says the check did not run when the browser did not read the site, and still never delivers a file-only function", () => {
    const receipt = buildSketchRenderReceipt({
      versionId: "v1", filesRevision: "rev1", receipt: RECEIPT, parts: null, reason: "playwright_unavailable",
      needsSetup: () => false,
    });
    expect(receipt).toMatchObject({ checked: false, reason: "playwright_unavailable" });
    expect(receipt.parts.map(({ id, render }) => [id, render])).toEqual([
      ["p1", "unverified"], ["p2", "unverified"], ["p3", "unverified"], ["p4", "unverified"],
    ]);
    expect(receipt.functions.map(({ id, render }) => [id, render])).toEqual([
      ["gallery-lightbox", "unverified"], ["faq-accordion", "missing"], ["calcom-booking", "unverified"],
    ]);
  });

  it("reads markers in a page: laid out, in the page but not laid out, absent, and the item only on an unmarked tag", async () => {
    document.body.innerHTML = `
      <nav><a href="https://fly.example/site-id/meny">Meny</a><a href="https://other.example/x">Ut</a>
        <a href="https://fly.example/site-id/#kontakt">Kontakt</a></nav>
      <section data-sajtmaskin-part="p1"><h2>Hero</h2></section>
      <div style="display: none"><section data-sajtmaskin-part="p4">Bokning</section></div>
      <section data-sajtmaskin-item="@sajtmaskin/menu" data-sajtmaskin-part="p9">Annan del</section>
      <section data-sajtmaskin-item="@sajtmaskin/menu">Meny</section>
      <div style="display: contents" data-sajtmaskin-part="p6"><p>Innehåll</p></div>`;
    // jsdom has no layout: every element gets a box, so display/visibility alone decide.
    const rects = Element.prototype.getClientRects;
    Element.prototype.getClientRects = function () {
      return [{ width: 10, height: 10 }] as unknown as DOMRectList;
    };
    try {
      const page = { url: () => "https://fly.example/site-id", evaluate: async (fn: (arg?: unknown) => unknown, arg?: unknown) => fn(arg) };
      const observation = await collectSketchRenderObservation({
        page: page as never, previewUrl: "https://fly.example/site-id", expectedRoute: "/", viewport: "mobile",
        hasErrorOverlay: () => false,
        plan: { routes: ["/"], parts: [
          { id: "p1", route: "/", item: null }, { id: "p4", route: "/", item: null },
          { id: "p5", route: "/", item: null }, { id: "p2", route: "/", item: "@sajtmaskin/menu" },
          { id: "p6", route: "/", item: null }, { id: "p7", route: "/om", item: null },
        ] },
      });
      expect(observation).toEqual({
        route: "/", viewport: "mobile",
        parts: { p1: "shown", p4: "hidden", p6: "shown" },
        items: { "@sajtmaskin/menu": "shown" },
        links: ["/meny", "/"],
        empty: [],
      });
      // Another page, or the error overlay, is never read as this route.
      expect(await collectSketchRenderObservation({ page: page as never, previewUrl: "https://fly.example/site-id",
        expectedRoute: "/om", viewport: "desktop", hasErrorOverlay: () => false,
        plan: { routes: ["/om"], parts: [{ id: "p7", route: "/om", item: null }] } })).toBeNull();
      expect(await collectSketchRenderObservation({ page: page as never, previewUrl: "https://fly.example/site-id",
        expectedRoute: "/", viewport: "desktop", hasErrorOverlay: () => true,
        plan: { routes: ["/"], parts: [{ id: "p1", route: "/", item: null }] } })).toBeNull();
    } finally {
      Element.prototype.getClientRects = rects;
      document.body.innerHTML = "";
    }
  });

  it("never turns a missing sketch part into a customer-order mismatch", () => {
    const plan = createCustomerRenderPlan({ prompt: "Bygg en sajt för ett kafé.", isFollowUp: false });
    const before = assessCustomerRender({ plan, observations: [], startRoute: "/" });
    assessSketchRender({ plan: createSketchRenderPlan(RECEIPT)!, observations: [seen("/", "desktop", {})] });
    expect(assessCustomerRender({ plan, observations: [], startRoute: "/" })).toEqual(before);
    expect(plan.checks.some(({ kind }) => (kind as string) === "sketch_part")).toBe(false);
  });
});
