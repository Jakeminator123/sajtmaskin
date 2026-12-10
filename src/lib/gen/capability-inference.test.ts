import { describe, expect, it } from "vitest";
import {
  inferCapabilities,
  hasOnlyAuthenticationForms,
  buildCapabilityHints,
  explicitlyRequests3D,
  hasHeavyCapabilities,
} from "./capability-inference";
import { resolveDossierCapabilitiesFromInferredCapabilities } from "./capability-dossier-bridge";
import { F2_PAYMENT_MOCK_SURFACE } from "./f2-visitor-copy";

describe("inferCapabilities", () => {
  it("treats multiple page subjects as content without adding auth or app capabilities", () => {
    const capabilities = inferCapabilities("Build a website about CRM and a page about login");
    expect(capabilities.needsAuth).toBe(false);
    expect(capabilities.needsAppShell).toBe(false);
  });
  it.each([
    "Add a login form",
    "Build a sign-in form",
    "Add a password reset form and a login form",
    "Skapa ett inloggningsformulär",
    "Skapa ett formulär för inloggning",
    "Create a form to sign in",
    "Add a login page with a form",
    "Add a login page with a simple, accessible form",
    "Add a login page with a simple and accessible form",
    "Skapa en sida för inloggning med ett enkelt och tillgängligt formulär",
    "Add a login page, make the form accessible",
    "Add a login page, make its form accessible",
    "Skapa en inloggningssida med ett enkelt, tillgängligt formulär",
    "Build a sign-in screen that contains a standard form",
    "Lägg till en sida för inloggning med ett formulär",
  ])("recognizes authentication-only forms in %s", (prompt) => {
    expect(hasOnlyAuthenticationForms(prompt)).toBe(true);
  });

  it.each([
    "Build an app with login and a form that sends submissions to my email",
    "Build an app with login and add a form that sends submissions to my email",
    "Bygg en app med inloggning och skapa ett formulär som skickar svar till min e-post",
    "Build an app with login, then a form that sends submissions to my email",
    "Build an app with login, a form that sends submissions to my email",
    "Build an app with login, a separate form that sends submissions to my email",
    "Build an app with login, add a form that sends submissions to my email",
    "Build an app with login, add a simple, accessible form that sends submissions to my email",
    "Build an app with login, a simple, accessible form that sends submissions to my email",
    "Bygg en app med inloggning, lägg till ett enkelt, tillgängligt formulär som skickar svar till min e-post",
    "Build an app with login, create a form that sends submissions to my email",
    "Build an app with login, make a form that sends submissions to my email",
    "Bygg en app med inloggning, lägg till ett formulär som skickar svar till min e-post",
    "Bygg en app med inloggning, skapa ett formulär som skickar svar till min e-post",
    "Build an app with login then a form that sends submissions to my email",
    "Bygg en app med inloggning, sedan ett formulär som skickar svar till min e-post",
    "Add a login form and a survey form",
    "Skapa ett inloggningsformulär och ett separat formulär som skickar svar till min e-post",
    "Add a login form, a booking form and a contact form",
    "Create a survey",
  ])("keeps independent form requirements in %s", (prompt) => {
    expect(hasOnlyAuthenticationForms(prompt)).toBe(false);
  });

  it.each([
    "Bygg en sida utan reklam med en roterbar 3D-produkt.",
    "Build a page without ads with a rotatable 3D product.",
    "En sida utan annonser med WebGL.",
    "Build a page without clutter with a 3D scene.",
    "Bygg en sida utan inloggning med en roterbar 3D-produkt.",
    "Build a page without payments with a 3D scene.",
    "Bygg utan inloggning med Clerk och en 3D-produkt.",
    "Build without login with Clerk and a 3D product.",
    "Bygg utan inspelning med en 3D-produkt.",
    "Build without apple-pay with a 3D product.",
    "Build without an appendix with a 3D product.",
    "Ingen dashboard med en 3D-produkt.",
  ])("preserves an affirmative feature after an unrelated exclusion: %s", (prompt) => {
    expect(inferCapabilities(prompt).needs3D).toBe(true);
    expect(explicitlyRequests3D(prompt)).toBe(true);
  });

  it.each([
    "Inga 3D-effekter eller spel.",
    "Bygg utan spel med 3D och fysik.",
    "Build without games with 3D physics.",
  ])("keeps a negated feature and its modifiers excluded: %s", (prompt) => {
    const caps = inferCapabilities(prompt);
    expect(caps.needs3D).toBe(false);
    expect(caps.needsGame).toBe(false);
    expect(caps.needsPhysics).toBe(false);
  });

  it.each([
    "Bygg utan 3D med Matter.js.",
    "Ingen 3D med studsande 2D-objekt.",
    "No WebGL with Matter.js 2D physics.",
    "Bygg utan 3D med studsande kort.",
  ])("respects a 3D exclusion while keeping requested 2D physics: %s", (prompt) => {
    expect(inferCapabilities(prompt)).toMatchObject({
      needs3D: false,
      needsPhysics: false,
      needsPhysics2D: true,
    });
    expect(explicitlyRequests3D(prompt)).toBe(false);
  });

  it.each(["A glowing orb without Rapier.", "A glowing orb without GLTF assets."])(
    "does not treat an excluded physics engine or asset format as a 3D ban: %s",
    (prompt) => {
      expect(inferCapabilities(prompt).needs3D).toBe(true);
    },
  );

  it("detects app-like cinematic 3D website prompts in Swedish", () => {
    const caps = inferCapabilities(
      "Jag vill ha en hemsida som är mycket app-lik med en massa coola 3dsaker och filmisk neon-känsla.",
    );

    expect(caps.needs3D).toBe(true);
    expect(caps.needsMotion).toBe(true);
    expect(caps.needsAppShell).toBe(true);
    expect(caps.needsPremiumVisuals).toBe(true);
  });

  it("does not treat ordinary portfolio galleries as carousel capabilities", () => {
    const caps = inferCapabilities(
      "Jag vill ha en portfolio med bildgalleri och statistik-grafer.",
    );
    expect(caps.needsCarousel).toBe(false);
    expect(caps.needsCharts).toBe(true);
  });

  it("detects explicit carousel + charts from a mixed prompt", () => {
    const caps = inferCapabilities(
      "Jag vill ha en portfolio med karusell för bilder och statistik-grafer.",
    );
    expect(caps.needsCarousel).toBe(true);
    expect(caps.needsCharts).toBe(true);
  });

  it("detects forms + ecommerce, and a checkout form plans no contact form (H05)", () => {
    const caps = inferCapabilities("Build a webshop with a checkout form and product pages");
    expect(caps.needsEcommerce).toBe(true);
    expect(caps.needsPayments).toBe(true);
    expect(caps.needsForms).toBe(true);
    // H05: a checkout form is Stripe's, not the Resend contact form.
    expect(resolveDossierCapabilitiesFromInferredCapabilities(caps)).not.toContain("contact-form");
  });

  it.each([
    ["Build a website about a restaurant with a product gallery", false],
    ["Build a website about a salon with a product gallery", false],
    ["Build a website about a café with a product gallery", false],
    ["Build a website about a dentist with a product gallery", true],
    ["Build a website about a café with a product gallery and checkout", true],
    ["Build a website about a restaurant with a webshop and a product gallery", true],
  ] as const)("retains domain context for ecommerce in %s", (prompt, expected) => {
    expect(inferCapabilities(prompt).needsEcommerce).toBe(expected);
  });

  it.each([
    ["Hemsida för en rörmokare med ett offertformulär", true],
    ["Elfirma som vill ta emot en offertförfrågan via sajten", true],
    ["Kursanordnare med anmälningsformulär", true],
    ["Hemsida för en rörmokare i Göteborg med jour dygnet runt", false],
    ["Begär offert genom att ringa oss", false],
  ] as const)("detects Swedish quote and enquiry form compounds in %s", (prompt, expected) => {
    expect(inferCapabilities(prompt).needsForms).toBe(expected);
  });

  it.each([
    ["Hemsida för en frisör med ett formulär", false],
    ["Lägg till ett formulär längst ner", false],
    ["Add a form to the start page", false],
    ["A form with name and email fields", false],
    ["Bygg en sida med ett formulär där besökare kan skicka meddelanden", true],
    ["Hemsida för en rörmokare med ett kontaktformulär", true],
    ["Lägg kontaktformuläret längst ner", true],
    ["Snickare med ett förfrågningsformulär", true],
    ["A site with a contact form", true],
    ["A builder with a quote form", true],
  ] as const)("H05: every form keeps needsForms, only contact, quote, enquiry and message-sending forms pick contact-form in %s", (prompt, contactForm) => {
    const caps = inferCapabilities(prompt);
    // A generic form keeps the form hint and the heavy context as before H05.
    expect(caps.needsForms).toBe(true);
    expect(hasHeavyCapabilities(caps)).toBe(true);
    expect(buildCapabilityHints(caps)).toContain("react-hook-form + zod");
    expect(caps.needsContactForm).toBe(contactForm);
    expect(resolveDossierCapabilitiesFromInferredCapabilities(caps).includes("contact-form")).toBe(
      contactForm,
    );
  });

  it("detects calendar from Swedish 'almanacka' and implies needsForms", () => {
    const caps = inferCapabilities("Jag vill ha en almanacka på sidan där man kan se datum");
    expect(caps.needsCalendar).toBe(true);
    expect(caps.needsForms).toBe(true);
  });

  it("detects calendar from 'boka tid' prompt", () => {
    const caps = inferCapabilities("En sida där kunder kan boka tid för klippning");
    expect(caps.needsCalendar).toBe(true);
    expect(caps.needsForms).toBe(true);
  });

  it("detects theme toggle from 'dark mode' prompt", () => {
    const caps = inferCapabilities("I want a dark mode toggle on the site");
    expect(caps.needsThemeToggle).toBe(true);
  });

  it("detects theme toggle from Swedish 'mörkt tema'", () => {
    const caps = inferCapabilities("Lägg till en knapp för att byta mellan ljust och mörkt tema");
    expect(caps.needsThemeToggle).toBe(true);
  });

  it("detects playable game intent without forcing 3D for ordinary 2D games", () => {
    const caps = inferCapabilities("Bygg ett litet spel där man styr en orm och samlar poäng");
    expect(caps.needsGame).toBe(true);
    expect(caps.needsMotion).toBe(true);
    expect(caps.needs3D).toBe(false);
  });

  it.each([
    "En studio som gör ljud till film och spel.",
    "Build a website for a studio making audio for video games.",
    "Add game-inspired illustrations and game descriptions.",
    "Bygg ett Tetris-inspirerat bildgalleri.",
    "Build a Pong tournament landing page.",
    'Build a "Pong" tournament landing page.',
  ])("does not infer playability from subject matter in %s", (prompt) => {
    expect(inferCapabilities(prompt).needsGame).toBe(false);
  });

  it.each([
    "Build a playable Pong game on this page.",
    "Bygg ett spelbart Tetris-inspirerat spel där besökarna samlar symboler.",
    "Skapa ett svenskt minispel där besökaren letar stjärnor.",
    "Låt besökarna spela Pong på turneringssidan.",
  ])("retains an explicit game or visitor action in %s", (prompt) => {
    expect(inferCapabilities(prompt).needsGame).toBe(true);
  });

  it("detects Swedish compound game words such as platformerspel without forcing 3D", () => {
    const caps = inferCapabilities("Bygg ett platformerspel med pixelgrafik och poäng");
    expect(caps.needsGame).toBe(true);
    expect(caps.needsMotion).toBe(true);
    expect(caps.needs3D).toBe(false);
  });

  it("detects game + canvas/WebGL as interactive 3D/canvas work", () => {
    const caps = inferCapabilities("Bygg ett interaktivt canvas game med WebGL och poängräkning");
    expect(caps.needsGame).toBe(true);
    expect(caps.needs3D).toBe(true);
  });

  it("detects command search from 'cmd+k' prompt", () => {
    const caps = inferCapabilities("Add a cmd+k command palette for quick navigation");
    expect(caps.needsCommandSearch).toBe(true);
  });

  it("detects command search from Swedish 'sökpalett'", () => {
    const caps = inferCapabilities("Jag vill ha en sökpalett som öppnas med tangentbordsgenväg");
    expect(caps.needsCommandSearch).toBe(true);
  });

  it("capability-inference detects physics keywords", () => {
    const caps = inferCapabilities("en figur som åker omkring och studsar");
    expect(caps.needs3D).toBe(true);
    expect(caps.needsPhysics).toBe(true);
  });

  it("keeps hovering/floating vocabulary decorative unless physics is explicit", () => {
    const caps = inferCapabilities("a 3d chimp that hovers and floats");
    expect(caps.needs3D).toBe(true);
    expect(caps.needsPhysics).toBe(false);
  });

  it("does not flag physics for plain 3D corner art", () => {
    const caps = inferCapabilities("en 3d-bild i hörnet");
    expect(caps.needs3D).toBe(true);
    expect(caps.needsPhysics).toBe(false);
  });

  it("treats a plain floating coffee-cup follow-up as motion, not 3D", () => {
    const caps = inferCapabilities("Lägg till en svävande kaffekopp på förstasidan");
    expect(caps.needsMotion).toBe(true);
    expect(caps.needs3D).toBe(false);
    expect(caps.needsPhysics).toBe(false);
  });

  it("keeps explicit floating 3D/WebGL coffee-cup prompts on the 3D path", () => {
    const explicit3d = inferCapabilities("svävande 3D-kaffekopp som roterar");
    expect(explicit3d.needsMotion).toBe(true);
    expect(explicit3d.needs3D).toBe(true);

    const webgl = inferCapabilities("flygande kaffekopp i WebGL ovanför hero");
    expect(webgl.needsMotion).toBe(true);
    expect(webgl.needs3D).toBe(true);
  });

  it("suppresses backend/auth/payment capability flags when explicitly negated in a visual-only 3D follow-up", () => {
    const caps = inferCapabilities(
      "Lägg till en flygande 3D-anka. Lägg inte till backend, API-routes, auth, betalning eller externa tjänster.",
    );
    expect(caps.needs3D).toBe(true);
    expect(caps.needsMotion).toBe(true);
    expect(caps.needsAuth).toBe(false);
    expect(caps.needsPayments).toBe(false);
    expect(caps.needsDatabase).toBe(false);
    expect(caps.needsDataUI).toBe(false);
  });

  // ORDTRUBB 2026-12-10: the broad words db, sql, schema, migration, konto and
  // register are gone; the narrow auth and database words stay.
  it.each([
    ["Ett lugnt café där ljudnivån håller sig under 85 dB.", "needsDatabase"],
    ["Visa vårt schema för gymmet med pass varje vecka.", "needsDatabase"],
    ["Länka till vårt konto på Instagram i sidfoten.", "needsAuth"],
    ["Betala in avgiften till vårt bankkonto.", "needsAuth"],
    ["Vi står i Bolagsverkets register sedan 1998.", "needsAuth"],
    ["Berätta att vår migration till nya lokaler är klar i vår.", "needsDatabase"],
    ["Visa SQL som ett ämne på kurssidan.", "needsDatabase"],
  ] as const)("does not read a broad word in %s as %s", (prompt, key) => {
    expect(inferCapabilities(prompt)[key]).toBe(false);
  });

  it.each([
    ["Kunderna ska kunna logga in och se sina bokningar.", "needsAuth"],
    ["Besökare ska kunna registrera konto på sajten.", "needsAuth"],
    ["Besökare ska kunna registrera ett konto på sajten.", "needsAuth"],
    ["Besökare ska kunna skapa konto på sajten.", "needsAuth"],
    ["Besökare ska kunna skapa ett konto på sajten.", "needsAuth"],
    ["Lägg till en återställning av lösenord.", "needsAuth"],
    ["Spara alla beställningar i Postgres.", "needsDatabase"],
    ["Spara inskicken i en databas.", "needsDatabase"],
  ] as const)("keeps the narrow word in %s as %s", (prompt, key) => {
    expect(inferCapabilities(prompt)[key]).toBe(true);
  });

  it("suppresses needsEcommerce when ecommerce is explicitly negated", () => {
    const caps = inferCapabilities(
      "Bygg en storefront som visar produkter, men utan varukorg och utan checkout.",
    );
    expect(caps.needsEcommerce).toBe(false);
  });

  it("still infers needsEcommerce for a genuine webshop request", () => {
    const caps = inferCapabilities("Build a webshop with a cart and checkout");
    expect(caps.needsEcommerce).toBe(true);
  });

  it("does NOT treat an unrelated 'coffee shop' mention as an ecommerce negation", () => {
    // Bare `shop` is not an ecommerce negation term, so an unrelated mention in a
    // negation window must not suppress a genuine webshop request (Bugbot #338).
    const caps = inferCapabilities("Build a webshop with cart. No coffee shop vibes in the branding.");
    expect(caps.needsEcommerce).toBe(true);
  });

  it("detects scroll-parallax from English 'parallax scroll'", () => {
    const caps = inferCapabilities("a landing page with parallax scroll effects");
    expect(caps.needsParallax).toBe(true);
    expect(caps.needsMotion).toBe(true);
  });

  it("detects pointer-parallax from Swedish 'följer muspekaren'", () => {
    const caps = inferCapabilities("Hero-kort som följer muspekaren med parallax");
    expect(caps.needsParallax).toBe(true);
  });

  it("detects parallax from generic 'parallax' keyword in Swedish", () => {
    const caps = inferCapabilities("lägg till lite parallax på hjältesektionen");
    expect(caps.needsParallax).toBe(true);
  });

  it("does NOT flag needsParallax for plain motion words", () => {
    const caps = inferCapabilities("fade-in på alla sektioner när de scrolas in");
    expect(caps.needsMotion).toBe(true);
    expect(caps.needsParallax).toBe(false);
  });

  // ---- Phase 6: empirical phrasings the user wants to be reliable ----

  it("phrase 'parallax-header i glas' triggers needsParallax + needsPremiumVisuals", () => {
    const caps = inferCapabilities("Jag vill ha en parallax-header i glas");
    expect(caps.needsParallax).toBe(true);
    expect(caps.needsPremiumVisuals).toBe(true);
  });

  it("phrase 'mouse-parallax på hero-cardet' triggers needsParallax", () => {
    const caps = inferCapabilities("Lägg till mouse-parallax på hero-cardet");
    expect(caps.needsParallax).toBe(true);
  });

  it("phrase 'stripe-betalning som använder mina färger' triggers needsPayments", () => {
    const caps = inferCapabilities(
      "Jag vill ha en stripe-betalning som använder mina färger",
    );
    expect(caps.needsPayments).toBe(true);
  });

  it("Klarna and Swish trigger needsPayments", () => {
    expect(inferCapabilities("Lägg in Klarna-betalning på checkout").needsPayments).toBe(true);
    expect(inferCapabilities("Användaren ska kunna betala med Swish").needsPayments).toBe(true);
  });

  it("does NOT flag needsPayments for plain ecommerce wording without explicit payment provider", () => {
    const caps = inferCapabilities(
      "Visa produkter i en katalog utan onlinebetalning i MVP",
    );
    expect(caps.needsPayments).toBe(false);
  });

  // ---- P31 follow-up bug #3: generic 'betala med X' / 'köpa med X' ----

  it("'betala med kort' triggers needsPayments", () => {
    expect(inferCapabilities("Användaren ska kunna betala med kort").needsPayments).toBe(true);
    expect(inferCapabilities("Vi vill kunna betala med kreditkort på sidan").needsPayments).toBe(true);
  });

  it("'köpa med kort' / 'köp med stripe' triggers needsPayments", () => {
    expect(inferCapabilities("Det ska gå att köpa med kort").needsPayments).toBe(true);
    expect(inferCapabilities("Köp med stripe direkt på produktsidan").needsPayments).toBe(true);
  });

  it("does NOT trigger needsPayments on generic 'betala räkningen' style phrases", () => {
    expect(inferCapabilities("Påminn kunden om att betala räkningen").needsPayments).toBe(false);
    expect(inferCapabilities("Kostar att betala för parkering").needsPayments).toBe(false);
  });

  it("'kreditkort' alone (without provider) triggers needsPayments", () => {
    expect(inferCapabilities("Vi tar kreditkort på plats").needsPayments).toBe(true);
  });

  // ---- #475 split preserved after subscriptions park (etapp 2, 2026-08-06) ----

  it("does NOT route recurring vocabulary to needsPayments", () => {
    expect(
      inferCapabilities("Lägg till prenumerationsbetalning för medlemmar").needsPayments,
    ).toBe(false);
    expect(
      inferCapabilities("Add recurring billing for the premium plan").needsPayments,
    ).toBe(false);
    expect(
      inferCapabilities("Use Paddle for the membership billing").needsPayments,
    ).toBe(false);
    expect(
      inferCapabilities("En medlemskapssida med återkommande betalning").needsPayments,
    ).toBe(false);
  });

  it("keeps a one-off checkout as payments", () => {
    expect(inferCapabilities("Lägg in Stripe-checkout för engångsköp").needsPayments).toBe(true);
  });

  it.each([
    ["init", "Ta emot en engångsbetalning för kursen"],
    ["follow-up", "Lägg till en engångsbetalning på sidan"],
    ["English plural", "Accept one-off payments for workshop bookings"],
    ["Swedish plural", "Ta emot engångsbetalningar för kurser"],
  ])("recognizes explicit one-off payment intent with %s parity", (_mode, prompt) => {
    expect(inferCapabilities(prompt).needsPayments).toBe(true);
  });

  it("negation still clears needsPayments ('utan betalning')", () => {
    expect(
      inferCapabilities("En medlemssida med prenumerationer men utan betalning i MVP")
        .needsPayments,
    ).toBe(false);
  });
});

describe("buildCapabilityHints (pack-based)", () => {
  it("returns null for empty capabilities", () => {
    const caps = inferCapabilities("en enkel hemsida");
    expect(buildCapabilityHints(caps)).toBeNull();
  });

  it("suppresses motion hint when 3D is active", () => {
    const caps = inferCapabilities("3d animation site with particle effects");
    expect(caps.needs3D).toBe(true);
    expect(caps.needsMotion).toBe(true);
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("3D/WebGL");
    expect(hints).not.toContain("Motion/animation requested");
  });

  it("includes motion hint when 3D is not active and parallax is not requested", () => {
    const caps = inferCapabilities("a landing page with smooth fade-in transitions on scroll reveal");
    expect(caps.needsMotion).toBe(true);
    expect(caps.needs3D).toBe(false);
    expect(caps.needsParallax).toBe(false);
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("Motion/animation requested");
  });

  it("emits parallax-specific hint instead of generic motion when parallax is requested", () => {
    const caps = inferCapabilities("a landing page with parallax scroll effects");
    expect(caps.needsParallax).toBe(true);
    expect(caps.needsMotion).toBe(true);
    expect(caps.needs3D).toBe(false);
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("Parallax requested");
    // Taxonomy 2026-07-22: the parallax dossier pair was parked — the hint now
    // gives freehand guidance (framer-motion scroll transforms) instead of
    // pointing at dossier components.
    expect(hints).toContain("useScroll");
    expect(hints).toContain("useTransform");
    expect(hints).not.toContain("Motion/animation requested");
  });

  it("parallax hint covers pointer parallax and reduced-motion safety freehand", () => {
    const caps = inferCapabilities("Lägg till mouse-parallax på hero-kortet");
    expect(caps.needsParallax).toBe(true);
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("pointer/mouse parallax");
    expect(hints).toContain("motion-reduce:hidden");
    // The parked dossier components must NOT be referenced anymore.
    expect(hints).not.toContain("PointerParallaxLayer");
    expect(hints).not.toContain("ScrollParallaxLayer");
  });

  it("parallax + 3D produces both 3D and parallax hints", () => {
    const caps = inferCapabilities("3d hero with mouse-parallax that follows the cursor");
    expect(caps.needs3D).toBe(true);
    expect(caps.needsParallax).toBe(true);
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("3D/WebGL");
    expect(hints).toContain("Parallax requested");
  });

  it("payments hint mentions Stripe checkout dossier components and key enforcement", () => {
    const caps = inferCapabilities("Lägg in stripe-betalning för bokpaketen");
    expect(caps.needsPayments).toBe(true);
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("Payments requested");
    expect(hints).toContain("CheckoutButton");
    expect(hints).toContain("STRIPE_SECRET_KEY");
    expect(hints).toContain("warn-only");
  });

  it("F2 payments hint gives visitors the same neutral checkout text as the F2 contract (H02)", () => {
    const caps = inferCapabilities("Lägg in stripe-betalning för bokpaketen");
    expect(caps.needsPayments).toBe(true);
    const hints = buildCapabilityHints(caps, { lifecycleStage: "design" })!;
    expect(hints).toContain("Payments requested (F2 / design");
    expect(hints).toContain(F2_PAYMENT_MOCK_SURFACE);
    expect(hints).not.toContain("Bygg integrationer");
    expect(hints).not.toContain("(demo)");
    expect(hints).not.toContain("integrationsbygget");
    expect(hints).not.toContain("previewpanelen");
  });

  it("generates hints for previously uncovered capabilities", () => {
    const appShellCaps = inferCapabilities("Build a dashboard with sidebar navigation");
    expect(buildCapabilityHints(appShellCaps)).toContain("App shell");

    const dataUiCaps = inferCapabilities("A data table with sorting and pagination");
    expect(buildCapabilityHints(dataUiCaps)).toContain("Data table");

    const ecommerceCaps = inferCapabilities("An ecommerce storefront with a cart");
    expect(buildCapabilityHints(ecommerceCaps)).toContain("E-commerce");
  });

  it("calendar hint includes react-day-picker and Popover", () => {
    const caps = inferCapabilities("En kalender för att välja datum");
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("react-day-picker");
    expect(hints).toContain("Popover");
    expect(hints).toContain("Calendar");
  });

  it("forms hint includes Calendar reference when needsCalendar is also true", () => {
    const caps = inferCapabilities("Ett bokningsformulär med kalender för att välja datum");
    expect(caps.needsCalendar).toBe(true);
    expect(caps.needsForms).toBe(true);
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("DatePicker pattern");
  });

  it("forms hint does NOT mention Calendar when needsCalendar is false", () => {
    const caps = inferCapabilities("A contact form with name and email");
    expect(caps.needsForms).toBe(true);
    expect(caps.needsCalendar).toBe(false);
    const hints = buildCapabilityHints(caps)!;
    expect(hints).not.toContain("DatePicker");
  });

  it("command search hint includes cmdk and Dialog", () => {
    const caps = inferCapabilities("Add a cmd+k command palette");
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("cmdk");
    expect(hints).toContain("Dialog");
  });

  it("theme toggle hint includes next-themes and useTheme", () => {
    const caps = inferCapabilities("Dark mode toggle on the site");
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("next-themes");
    expect(hints).toContain("useTheme");
  });

  it("lets the app shell follow the user's task and keeps explicit chart requirements", () => {
    const caps = inferCapabilities("Build a dashboard with sidebar");
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("the user's primary task");
    expect(hints).toContain("a comparison view for alternatives, or an ordered collection for browsing when those serve the task");
    expect(hints).not.toContain("ChartContainer");

    const withChart = buildCapabilityHints(inferCapabilities("Build a dashboard with a line chart for monthly revenue."));
    expect(withChart).toContain("Charts/data visualization requested");
    expect(withChart).toContain("shadcn ChartContainer");
  });

  it("game hint ships the six-point playable contract", () => {
    const caps = inferCapabilities("Bygg ett litet spel med score och kontroller");
    const hints = buildCapabilityHints(caps)!;
    // The hint must surface the mental model from the interactive-game-loop
    // dossier verbatim so the codegen LLM sees identical phrasing in both
    // places. "state + loop + controls + collision + score + restart" is
    // the contract — downgrading any of these turns a game into a mockup.
    expect(hints).toContain("Game / playable mechanic requested");
    expect(hints).toContain("state");
    expect(hints).toContain("loop");
    expect(hints).toContain("controls");
    expect(hints).toContain("collision");
    expect(hints).toContain("restart");
    expect(hints).toContain("interactive-game-loop");
    expect(hints).toContain("\"use client\"");
  });

  it("ecommerce hint includes Drawer and Dialog guidance", () => {
    const caps = inferCapabilities("An ecommerce shop with product pages");
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("Drawer");
    expect(hints).toContain("Dialog");
    expect(hints).toContain("Carousel");
  });

  it("3D hint warns against the reduced-motion trap and points at motion-safe:", () => {
    const caps = inferCapabilities("3d animation site with particle effects");
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain(`motion-reduce` + `:hidden`);
    expect(hints).toContain("motion-safe:");
    expect(hints).toContain("Reduced-motion trap");
  });

  it("3D hint upgrades to rapier when physics keywords are present", () => {
    const caps = inferCapabilities("en figur som åker omkring och studsar");
    expect(caps.needsPhysics).toBe(true);
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("@react-three/rapier");
    expect(hints).toContain("Physics");
    expect(hints).toContain("RigidBody");
  });

  // matter-physics-2d (2026-09-02): an explicit 2D/DOM physics ask must never
  // escalate to the WebGL stack through the shared physics verbs.
  it("routes an explicit Matter.js / 2D physics ask to needsPhysics2D, not 3D", () => {
    for (const prompt of [
      "produktbilder som faller ner och staplas med Matter.js",
      "2D-fysik: kort som studsar och kan dras runt på startsidan",
      "physics-driven cards that fall and stack in the hero",
      "fysikdrivna etiketter som ramlar in när sidan laddas",
    ]) {
      const caps = inferCapabilities(prompt);
      expect(caps.needsPhysics2D, prompt).toBe(true);
      expect(caps.needsPhysics, prompt).toBe(false);
      expect(caps.needs3D, prompt).toBe(false);
      expect(caps.needsMotion, prompt).toBe(true);
      const hints = buildCapabilityHints(caps)!;
      expect(hints).toContain("2D / DOM physics requested");
      expect(hints).toContain("PhysicsStage");
      expect(hints).not.toContain("3D/WebGL detected");
      expect(hints).not.toContain("@react-three/rapier");
      expect(hints).not.toContain("Motion/animation requested");
    }
  });

  it("keeps the 3D path when a 2D physics ask also names the 3D stack", () => {
    const caps = inferCapabilities("kort som faller med Matter.js i en 3d-scen med rapier");
    expect(caps.needsPhysics2D).toBe(true);
    expect(caps.needsPhysics).toBe(true);
    expect(caps.needs3D).toBe(true);
  });

  it("does not flag needsPhysics2D for bare physics verbs, hover bounce or confetti", () => {
    for (const prompt of [
      "en figur som åker omkring och studsar",
      "knappar med bounce på hover",
      "konfetti när man skickar formuläret",
      "dra och släpp för att sortera listan",
    ]) {
      expect(inferCapabilities(prompt).needsPhysics2D, prompt).toBe(false);
    }
  });

  it("a Matter.js arcade game is a 2D game, not a WebGL one", () => {
    const caps = inferCapabilities("bygg ett litet arkadspel med Matter.js där bollar studsar");
    expect(caps.needsGame).toBe(true);
    expect(caps.needsPhysics2D).toBe(true);
    expect(caps.needs3D).toBe(false);
  });

  // scroll-story-orchestrator (2026-09-02): scrollytelling words alone no longer
  // count as parallax — otherwise the freehand parallax hint would compete with
  // the dossier's pinned-scene contract.
  it("does NOT flag needsParallax for scroll-driven / pinned-section scrollytelling wording", () => {
    for (const prompt of [
      "en scroll-driven story med pinned sections för varje kapitel",
      "scrollytelling med fastnålade scener",
    ]) {
      expect(inferCapabilities(prompt).needsParallax, prompt).toBe(false);
    }
    expect(inferCapabilities("sticky parallax i hero").needsParallax).toBe(true);
    expect(inferCapabilities("pinned parallax bakgrund").needsParallax).toBe(true);
  });

  // xyflow-spatial-canvas (2026-09-02): a bare `canvas` / `scene` is not a 3D
  // ask — a pannable node canvas, a Matter stage or a scroll scene must not
  // pull the WebGL stack in. 3D compounds still count.
  it("does NOT treat a bare canvas / scene as 3D, but keeps 3D compounds", () => {
    for (const prompt of [
      "en interaktiv canvas där man kan panorera och zooma mellan korten",
      "en oändlig arbetsyta med noder och minimap",
      "tre scener som byts när man scrollar",
    ]) {
      const caps = inferCapabilities(prompt);
      expect(caps.needs3D, prompt).toBe(false);
      expect(explicitlyRequests3D(prompt), prompt).toBe(false);
    }
    for (const prompt of ["en 3d-canvas i hero", "a webgl canvas with a rotating mesh", "en three.js-scen"]) {
      expect(inferCapabilities(prompt).needs3D, prompt).toBe(true);
      expect(explicitlyRequests3D(prompt), prompt).toBe(true);
    }
  });

  it("3D hint does not mention rapier for decorative hovering/floating motion", () => {
    const caps = inferCapabilities("lägg till en hovrande 3d-klocka som svävar i hero");
    expect(caps.needs3D).toBe(true);
    expect(caps.needsPhysics).toBe(false);
    const hints = buildCapabilityHints(caps)!;
    expect(hints).toContain("decorative 3D");
    expect(hints).not.toContain("@react-three/rapier");
    expect(hints).not.toContain("<Physics>");
    expect(hints).not.toContain("<RigidBody>");
  });
});

describe("negated and mixed capability clauses", () => {
  const c01 =
    "Skapa en exklusiv informationssida för en privat pokerlounge. Beskriv spelkvällar, regler och anmälan. Ingen spelmotor och inget spel om pengar. Mörk grön, svart och guld; använd den syntetiska porträttreferensen.";
  const c03 =
    "Skapa en editorial portfolio med stora fotografier, asymmetrisk typografi och tydliga projektberättelser. Ingen dashboard och ingen 3D.";
  const c05 =
    "Lägg in en lekfull 2D-yta med några dragbara objekt som studsar. Använd ingen Three.js eller WebGL-scen.";
  const c06 =
    "Visa en dekorativ roterbar 3D-produkt på en vanlig presentationssida, utan fysik, spel, konto eller dashboard.";

  it.each([
    "Rotate the cards without 3D.",
    "Rotate the cards. No 3D.",
    "Create floating ornaments without an object.",
    "Create a perspective layout, no card.",
  ])("does not treat a pattern spanning a negated token as 3D: %s", (prompt) => {
    expect(inferCapabilities(prompt).needs3D).toBe(false);
    expect(explicitlyRequests3D(prompt)).toBe(false);
  });

  it.each([
    "Build a 3D hero. Rotate the cards without 3D.",
    "Create a floating object. No other object.",
    "No floating ornaments. Create a floating object.",
    "Create a perspective card. No other card.",
  ])("keeps a separate wholly positive 3D match: %s", (prompt) => {
    expect(inferCapabilities(prompt).needs3D).toBe(true);
    expect(explicitlyRequests3D(prompt)).toBe(true);
  });

  it("keeps C01–C06 on the requested capability flags", () => {
    expect(inferCapabilities(c01).needsGame).toBe(false);
    const portfolio = inferCapabilities(c03);
    expect(portfolio.needs3D).toBe(false);
    expect(portfolio.needsAppShell).toBe(false);
    expect(explicitlyRequests3D(c03)).toBe(false);
    expect(inferCapabilities(c05)).toMatchObject({
      needsPhysics2D: true,
      needs3D: false,
      needsPhysics: false,
    });
    expect(inferCapabilities(c06)).toMatchObject({
      needs3D: true,
      needsPhysics: false,
      needsGame: false,
      needsAuth: false,
      needsAppShell: false,
    });
  });

  it("respects English negation and mixed-positive clauses", () => {
    const decorative = "Build a 3D product. No physics or game.";
    expect(inferCapabilities(decorative)).toMatchObject({
      needs3D: true,
      needsPhysics: false,
      needsGame: false,
    });
    expect(explicitlyRequests3D(decorative)).toBe(true);
    const game = "No 3D, but build a playable game.";
    expect(inferCapabilities(game)).toMatchObject({ needs3D: false, needsGame: true });
    expect(explicitlyRequests3D(game)).toBe(false);
    const product = "No dashboard, but add a 3D product.";
    expect(inferCapabilities(product)).toMatchObject({ needsAppShell: false, needs3D: true });
    expect(explicitlyRequests3D(product)).toBe(true);
  });

  it("does not infer 2D physics from bare 2D or a fully negated 2D clause", () => {
    expect(inferCapabilities("Rita en enkel 2D-karta.").needsPhysics2D).toBe(false);
    expect(inferCapabilities("Ingen 2D och inga studsande objekt.").needsPhysics2D).toBe(false);
  });

  it("keeps positive 2D physics together with explicit 3D in a later clause", () => {
    const prompt = "Lägg in en 2D-yta med objekt som studsar. Visa också en 3D-produkt.";
    expect(inferCapabilities(prompt)).toMatchObject({ needsPhysics2D: true, needs3D: true });
    expect(explicitlyRequests3D(prompt)).toBe(true);
  });

  it("does not join a 2D map to physics requested in a separate comma-imperative clause", () => {
    for (const prompt of [
      "Bygg en 2D-karta, skapa en separat 3D-scen med fysik.",
      "Build a 2D map, create a separate 3D scene with physics.",
      "Bygg en 3D-scen med fysik, skapa en separat 2D-karta.",
    ]) {
      expect(inferCapabilities(prompt), prompt).toMatchObject({
        needsPhysics2D: false,
        needs3D: true,
      });
    }
    expect(inferCapabilities("Bygg en 2D-yta, med objekt som studsar.")).toMatchObject({
      needsPhysics2D: true,
      needs3D: false,
      needsPhysics: false,
    });
  });
});

