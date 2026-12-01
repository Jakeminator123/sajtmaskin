import { describe, expect, it } from "vitest";
import {
  assessCustomerRender, createCustomerRenderPlan, customerContactRegressed, observeCustomerRender,
} from "./customer-render-evidence";
import { resolveUserRequestForVersion } from "./version-customer-order";
import { customerRouteUrl, customerSiteRoute, provesCustomerControl } from "./customer-render-browser";

describe("evidence of a rendered customer change", () => {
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

  it("only credits a uniquely probed control in the same site route", () => {
    const evidence = { label: "Friluft", route: "/butik", pointer: "changed", keyboardReducedMotion: "changed" } as const;
    expect(provesCustomerControl(evidence, " Friluft ", "/butik")).toBe(true);
    expect(provesCustomerControl(evidence, "Friluft", "/")).toBe(false);
    expect(provesCustomerControl({ ...evidence, pointer: "no_change", keyboardReducedMotion: "unobserved" }, "Friluft", "/butik")).toBe(false);
    expect(customerRouteUrl("https://fly.example/site-id", "/om")).toBe("https://fly.example/site-id/om");
    expect(customerRouteUrl("https://fly.example/site-id", "//outside")).toBeNull();
    expect(customerSiteRoute("https://fly.example/site-id", "https://fly.example/site-identity")).toBeNull();
  });
});

