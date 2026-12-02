import type { Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { formatCustomerContactOrderForPrompt, readCustomerContactOrder } from "@/lib/builder/customer-contact-order";
import { collectCustomerRenderObservation } from "./customer-render-browser";
import {
  assessCustomerRender, createCustomerRenderPlan, customerContactRegressed,
  observeCustomerRender, requiredContactLiterals,
} from "./customer-render-evidence";

const address = "verkstad@tennochton.example";
const tennInit = 'Bygg hela svenska startsidan för fiktiva Tenn & Ton, en liten verkstad i Malmö för analog ljudutrustning. Ge sajten ett eget redaktionellt uttryck inspirerat av restaurerade mätinstrument: varm elfenbensvit, mörkt kaffe, kopparaccent, monospaced detaljetiketter och tydlig typografi. En sida. Använd exakt en synlig huvudrubrik med texten "Ge din förstärkare ett andra liv". Ordmärket ska vara "Tenn & Ton". Menyn ska bestå av Tjänster, Så funkar det och Kontakt med ankare till faktiska sektioner. Knappen "Se hur vi jobbar" ska rulla till Så funkar det. Visa fakta i sina sektioner: felsökning från 399 kr, normalt besked inom 7–10 arbetsdagar, och kontakt via verkstad@tennochton.example. Visa en liten egen illustration av analog signal eller mätare om det hjälper designen. Håll allt på svenska och fungerande från mobil till desktop. Skapa inget formulär eller bokningssystem.';

describe("explicit public telephone number", () => {
  const phone = "+1 202 555 0147";
  const next = "+1 202 555 0199";
  const order = "Visa telefon " + phone + " som klickbar kontaktuppgift.";

  it("uses only the explicitly assigned number in ordinary display and replacement wording", () => {
    expect(requiredContactLiterals("Använd telefonnumret " + phone + ".")).toEqual([phone]);
    expect(requiredContactLiterals("Ring oss på " + phone + ".")).toEqual([phone]);
    expect(requiredContactLiterals("Visa telefon " + phone + " och ordernummer 123456789.")).toEqual([phone]);
    expect(requiredContactLiterals("Byt telefonnumret från " + phone + " till " + next + ".")).toEqual([next]);
    expect(requiredContactLiterals("Byt telefonnumret från " + phone + " till " + next + " med en diskret ikon.")).toEqual([next]);
  });

  it("binds a later telephone role to its own number", () => {
    expect(requiredContactLiterals("Använd +1 202 555 0147 som klickbart telefonnummer på kontaktsidan.")).toEqual([phone]);
    expect(requiredContactLiterals("Use " + phone + " as our public phone number and show order 123456789.")).toEqual([phone]);
    expect(requiredContactLiterals("Byt från " + phone + " till " + next + " som vårt nya telefonnummer.")).toEqual([next]);
  });

  it.each([
    "Ändra telefonnumret, nuvarande: " + phone,
    "Byt telefonnumret: " + phone + " är det gamla numret.",
    "Visa telefonnumret " + phone + ", men ta bort telefon +12025550147.",
    "Visa telefonnumret " + phone + " bara i JSON-LD.",
    "Lägg inte till telefon " + phone,
    "Använd inte telefonnumret " + phone,
    "Använd inte " + phone + " som klickbart telefonnummer.",
    "Använd " + phone + " som exempel på ett telefonnummer.",
    "Ersätt kontaktformuläret med bara e-post och inget telefonnummer " + phone,
    "På referenssajten står telefon " + phone + ".",
    "Visa ordernummer 123456789 och behåll övriga kontaktuppgifter.",
  ])("excludes old, negative and ungrounded values (%s)", (prompt) => {
    expect(requiredContactLiterals(prompt)).toEqual([]);
  });

  it("protects the existing correct phone link while allowing a broken destination to be repaired", () => {
    const correct = { path: "app/page.jsx", content: `<a href="tel:+12025550147">${phone}</a>` };
    const wrong = { ...correct, content: correct.content.replace("+12025550147", "+12025550199") };
    const differentlyFormatted = { ...correct, content: correct.content.replace("+12025550147", "+1-202-555-0147") };
    expect(customerContactRegressed(order, [correct], [wrong])).toBe(true);
    expect(customerContactRegressed(order, [wrong], [correct])).toBe(false);
    expect(customerContactRegressed(order, [correct], [differentlyFormatted])).toBe(false);
    expect(customerContactRegressed(order, [correct], [])).toBe(true);
    expect(customerContactRegressed("Ändra rubriken.", [correct], [])).toBe(false);
  });

  it.each([
    ["app/page.jsx", '<a href="tel:+12025550147">Rätt nummer</a>',
      `<a data-href="tel:+12025550147" href="tel:+12025550199">${phone}</a>`],
    ["app/page.tsx", "<Link href={`tel:+12025550147`}>Rätt nummer</Link>",
      `<Link data-href="tel:+12025550147" href={'tel:+12025550199'}>${phone}</Link>`],
    ["app/page.js", "<a href={'tel:+12025550147'}>Rätt nummer</a>",
      `<a title={'href="tel:+12025550147"'} href={'tel:+12025550199'}>${phone}</a>`],
    ["public/contact.html", "<a HREF=tel:+12025550147>Rätt nummer</a>",
      `<!-- <a href="tel:+12025550147">Gammal mall</a> --><a data-href="tel:+12025550147" href="tel:+12025550199">${phone}</a>`],
  ])("claims only a real static href for %s", (path, working, deceptive) => {
    const correct = { path, content: working.replace("Rätt nummer", phone) };
    const wrong = { path, content: deceptive };
    expect(customerContactRegressed(order, [correct], [wrong])).toBe(true);
    expect(customerContactRegressed(order, [wrong], [correct])).toBe(false);
    expect(customerContactRegressed(order, [wrong], [{
      ...wrong, content: `<a href="tel:+12025550199">${phone}</a>`,
    }])).toBe(false);
  });
});

describe("explicit public contact address", () => {
  it("uses the exact Tenn & Ton init order for the prompt and the rendered checklist", () => {
    const prompt = formatCustomerContactOrderForPrompt(tennInit, ["kontakt via " + address]);
    expect(prompt).toContain("Show " + JSON.stringify(address));
    expect(prompt).toContain("mailto");
    expect(prompt).toContain("normal visitor view");

    const plan = createCustomerRenderPlan({ prompt: tennInit, knownRoutes: ["/"], isFollowUp: false });
    expect(plan.checks).toContainEqual({ kind: "requested_contact", value: address, routes: [], requireMailto: true });
    expect(assessCustomerRender({ plan, observations: [], startRoute: "/" }).status).toBe("unverified");
  });

  it("checks the displayed address on a replacement and releases the previous protection", () => {
    const next = "service@tennochton.example";
    const prompt = "Byt kontaktmejlen på /kontakt från " + address + " till " + next + " som klickbar e-postadress.";
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true, preserveEvidence: [address] });
    expect(plan.checks).toContainEqual({ kind: "requested_contact", value: next, routes: ["/kontakt"], requireMailto: true });
    expect(plan.checks.some((check) => check.value === address)).toBe(false);
    expect(requiredContactLiterals(prompt)).toEqual([next]);
    const current = [{ path: "components/footer.tsx", content: next }];
    expect(customerContactRegressed(prompt, current, [])).toBe(true);
    expect(customerContactRegressed(prompt, [{ path: "components/footer.tsx", content: address }], current)).toBe(false);
  });

  it.each([
    "Byt kontaktmejlen",
    "Ändra e-postadressen",
  ])("tracks the address after a colon through render and repair (%s)", (directive) => {
    const next = "hej@firman.se";
    const prompt = directive + ": " + next;
    expect(readCustomerContactOrder(prompt).visible).toMatchObject([{ address: next }]);
    expect(formatCustomerContactOrderForPrompt(prompt)).toContain('Show "' + next + '"');
    expect(requiredContactLiterals(prompt)).toEqual([next]);

    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true, knownRoutes: ["/"] });
    expect(plan.checks).toContainEqual({ kind: "requested_contact", value: next, routes: [], requireMailto: false });
    const observations = (["desktop", "mobile"] as const).map((viewport) => observeCustomerRender(
      plan, { route: "/", viewport }, { text: "Kontakta oss på " + address, mailLinks: [] },
    ));
    expect(assessCustomerRender({ plan, observations, startRoute: "/" }).status).toBe("mismatch");
  });

  it.each([
    "Byt kontaktmejlen från: " + address,
    "Ändra e-postadressen, nuvarande: " + address,
    "Byt kontaktmejlen: " + address + " är den gamla adressen.",
    "Byt kontaktmejlen: info@firman.se fungerar inte längre",
    "Ändra e-postadressen: info@firman.se ska ersättas.",
    "Byt kontaktmejlen: " + address + ", använd inte den.",
    "Byt kontaktmejlen, fel adress: " + address,
    "Ändra inte e-postadressen: " + address,
    "Byt e-postadressen: " + address + " eller hej@firman.se",
  ])("leaves an old or ambiguous address out of the replacement requirements (%s)", (prompt) => {
    expect(readCustomerContactOrder(prompt).visible).toEqual([]);
    expect(requiredContactLiterals(prompt)).toEqual([]);
  });

  it("supports a colon value with a contact route and clickability in the instruction", () => {
    const prompt = "Ändra den klickbara e-postadressen på /kontakt: mailto:hej@firman.se.";
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true, knownRoutes: ["/", "/kontakt"] });
    expect(plan.checks).toContainEqual({
      kind: "requested_contact", value: "hej@firman.se", routes: ["/kontakt"], requireMailto: true,
    });
  });

  it.each([
    "Visa e-postadressen " + address + ", men ta bort " + address + ".",
    "Visa e-postadressen " + address + ", men visa bara mail i JSON-LD.",
    "Visa e-postadressen " + address + " bara i JSON-LD.",
  "Visa e-postadressen " + address + ". Enbart i JSON-LD.",
  ])("honors an explicit removal or metadata-only order (%s)", (prompt) => {
    expect(formatCustomerContactOrderForPrompt(prompt)).toBeUndefined();
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true, preserveEvidence: [address] });
    expect(plan.checks.some((check) => check.value === address)).toBe(false);
    expect(customerContactRegressed(prompt, [{ path: "components/footer.tsx", content: address }], [])).toBe(false);
  });

  it("does not promote external references, notifications or ungrounded quote text into page content", () => {
    const prompt = "På referenssajten står kontakt via kontakt@referensen.example. Skicka en intern notis till drift@example.com. Vi nämnde " + address + " i mötesanteckningarna.";
    const order = readCustomerContactOrder(prompt, ["kontakt via kontakt@referensen.example", "Visa e-postadressen madeup@example.com"]);
    expect(order.visible).toEqual([]);
    expect(formatCustomerContactOrderForPrompt(prompt)).toBeUndefined();
  });

  it("treats words inside an ordered domain as address data", () => {
    expect(readCustomerContactOrder("Visa kontakt via sender@reference.example.").visible).toMatchObject([
      { address: "sender@reference.example" },
    ]);
  });

  it.each([
    ["Visa kontakt via " + address + " på kontaktsidan.", ["/", "/kontakt"], ["/kontakt"]],
    ["Visa kontakt via " + address + " på startsidan och kontaktsidan.", ["/", "/kontakt"], ["/", "/kontakt"]],
    ["Show contact via " + address + " on both the contact page and the homepage.", ["/", "/contact"], ["/", "/contact"]],
    ["On the contact page, show contact via " + address + ".", ["/", "/contact"], ["/contact"]],
    ["Visa kontakt via " + address + " på /contact.", ["/", "/kontakt", "/contact"], ["/contact"]],
  ] as const)("pins an expressly named contact page to its own route (%s)", (prompt, knownRoutes, expectedRoutes) => {
    const plan = createCustomerRenderPlan({ prompt, isFollowUp: true, knownRoutes });
    const check = (withContact: boolean, readContact = true) => assessCustomerRender({
      plan, startRoute: "/",
      observations: knownRoutes.filter((route) => readContact || route === "/").flatMap((route) =>
        (["desktop", "mobile"] as const).map((viewport) => observeCustomerRender(plan, { route, viewport }, {
          text: route === "/" || withContact ? "Tenn & Ton " + address : "Tenn & Ton",
          mailLinks: route === "/" || withContact ? [address] : [],
          visiblyLinkedAddresses: route === "/" || withContact ? [address] : [],
        }))),
    });
    expect(check(false).status).toBe("mismatch");
    expect(check(true).status).toBe("passed");
    expect(check(false, false).status).toBe("unverified");
    expect(plan.checks[0]?.routes).toEqual(expectedRoutes);
  });

  it.each([["/"], ["/", "/kontakt", "/contact"]])("leaves an unresolved contact page unverified (%s)", (...knownRoutes) => {
    const plan = createCustomerRenderPlan({
      prompt: "Visa kontakt via " + address + " på kontaktsidan.",
      knownRoutes, isFollowUp: false,
    });
    const observations = knownRoutes.flatMap((route) => (["desktop", "mobile"] as const).map((viewport) =>
      observeCustomerRender(plan, { route, viewport }, {
        text: "Tenn & Ton " + address, mailLinks: [address], visiblyLinkedAddresses: [address],
      })));
    expect(assessCustomerRender({ plan, observations, startRoute: "/" }).status).toBe("unverified");
  });

  it("treats Kontakt as a section on a one-page site", () => {
    const plan = createCustomerRenderPlan({
      prompt: "En sida. Visa kontakt via " + address + " i sektionen Kontakt (#kontakt).",
      knownRoutes: ["/"], isFollowUp: false,
    });
    const observations = (["desktop", "mobile"] as const).map((viewport) => observeCustomerRender(
      plan, { route: "/", viewport }, { text: "Tenn & Ton " + address, mailLinks: [address], visiblyLinkedAddresses: [address] },
    ));
    expect(assessCustomerRender({ plan, observations, startRoute: "/" }).status).toBe("passed");
  });

  it("uses visible address text in the same usable mailto link, excluding metadata and hidden markup", async () => {
    const plan = createCustomerRenderPlan({ prompt: tennInit, isFollowUp: false, knownRoutes: ["/"] });
    const url = "https://preview.example/test-chat";
    const page = { url: () => url, evaluate: async (run: () => unknown) => run() } as unknown as Page;
    const rects = () => [new DOMRect(10, 10, 170, 20)];
    const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
    const elementRects = Object.getOwnPropertyDescriptor(Element.prototype, "getClientRects");
    Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: rects });
    Object.defineProperty(Element.prototype, "getClientRects", { configurable: true, value: rects });
    const result = async (fixture: string, heading = "Ge din förstärkare ett andra liv", renderedHeading?: string) => {
      document.body.innerHTML = '<main style="visibility:visible"><h1 style="visibility:visible">' + heading + '</h1>' + fixture + '</main>';
      if (renderedHeading) {
        Object.defineProperty(document.querySelector("h1")!, "innerText", { value: renderedHeading });
      }
      const observations = await Promise.all((["desktop", "mobile"] as const).map((viewport) => collectCustomerRenderObservation({
        page, plan, previewUrl: url, expectedRoute: "/", viewport, hasErrorOverlay: () => false,
      })));
      return assessCustomerRender({ plan, observations: observations.flatMap((row) => row ? [row] : []), startRoute: "/" }).status;
    };
    try {
      expect(await result('<script type="application/ld+json">{"email":"' + address + '"}</script>')).toBe("mismatch");
      expect(await result('<div style="display:none"><a href="mailto:' + address + '">' + address + '</a></div>')).toBe("mismatch");
      expect(await result('<p style="visibility:visible">' + address + '</p><a style="visibility:visible" href="mailto:' + address + '">Mejla</a>')).toBe("mismatch");
      expect(await result('<p style="visibility:visible">' + address + '</p><a style="visibility:visible" href="mailto:' + address + '">annan-' + address + '</a>')).toBe("mismatch");
      expect(await result('<a style="visibility:visible" href="mailto:' + address.replace("@", "%40") + '"><span style="visibility:visible">' + address + '</span></a>')).toBe("passed");
      const mail = '<a style="visibility:visible" href="mailto:' + address + '">' + address + '</a>';
      expect(await result(mail, 'Ge din<br>förstärkare<br><em>ett andra liv</em>',
        "Ge din\nförstärkare\nett andra liv")).toBe("passed");
      expect(await result(mail, '<span style="display:block">Ge din förstärkare</span><em>ett andra liv</em>',
        "Ge din förstärkare\nett andra liv")).toBe("passed");
      expect(await result(mail, '<span style="display:block">Ge din förstärkare</span><em>ett andra liv igen</em>',
        "Ge din förstärkare\nett andra liv igen")).toBe("mismatch");
    } finally {
      if (rangeRects) Object.defineProperty(Range.prototype, "getClientRects", rangeRects);
      else Reflect.deleteProperty(Range.prototype, "getClientRects");
      if (elementRects) Object.defineProperty(Element.prototype, "getClientRects", elementRects);
      else Reflect.deleteProperty(Element.prototype, "getClientRects");
      document.body.innerHTML = "";
    }
  });
});
