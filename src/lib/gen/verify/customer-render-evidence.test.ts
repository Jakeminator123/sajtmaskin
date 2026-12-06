import { describe, expect, it } from "vitest";
import {
  assessCustomerRender, createCustomerRenderPlan, customerContactRegressed, observeCustomerRender,
} from "./customer-render-evidence";
import { resolveUserRequestForVersion } from "./version-customer-order";
import { customerRouteUrl, customerSiteRoute, provesCustomerControl } from "./customer-render-browser";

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
