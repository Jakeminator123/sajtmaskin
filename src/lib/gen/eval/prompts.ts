import type { DomainProfile } from "@/lib/builder/domain-inference";

/**
 * H08: the business profile, design direction and template a domain prompt
 * must get. Without these the eval stayed green whatever profile, variant and
 * template the order received.
 */
export interface EvalDesignExpectation {
  domainProfile: DomainProfile;
  /** Must be among the Deep Brief variant candidates for the matched scaffold. */
  variantCandidate: string;
  /** Allowed template decisions for `variantCandidate`: a template id or "abstained". */
  templateDecisions: readonly string[];
}

export interface EvalPrompt {
  id: string;
  prompt: string;
  intent: "website" | "template" | "app";
  expected: {
    minFiles: number;
    maxFiles: number;
    requiredFiles: string[];
    requiredImports: string[];
    shouldCompile: boolean;
    design?: EvalDesignExpectation;
  };
}

export const EVAL_PROMPTS: EvalPrompt[] = [
  {
    id: "coffee-shop",
    prompt:
      "Create a landing page for a Swedish coffee shop called Kaffekoppen with a hero section, menu, and contact info",
    intent: "website",
    expected: {
      minFiles: 1,
      maxFiles: 8,
      requiredFiles: ["app/page.tsx"],
      requiredImports: [],
      shouldCompile: true,
    },
  },
  {
    id: "dashboard",
    prompt:
      "Build a dashboard with user statistics cards, a sidebar navigation, and a data table showing recent orders",
    intent: "app",
    expected: {
      minFiles: 2,
      maxFiles: 12,
      requiredFiles: ["app/page.tsx"],
      requiredImports: ["@/components/ui/card"],
      shouldCompile: true,
    },
  },
  {
    id: "editorial-workspace",
    prompt:
      "Bygg en svenskspråkig dashboard för redaktionen på blommagasinet Stjälk. Visa nästa nummer av magasinet och två reportage: Vinterljus har status Korrektur och Jord under naglarna har status Bildval. Redaktören ska kunna filtrera på status, öppna ett reportage och bläddra mellan två fotografier med varsin bildtext. Det ska gå att se och byta den valda bilden även på telefon. Du väljer uttryck och teknik.",
    intent: "app",
    expected: {
      minFiles: 1,
      maxFiles: 18,
      requiredFiles: ["app/page.tsx"],
      requiredImports: [],
      shouldCompile: true,
    },
  },
  {
    id: "portfolio",
    prompt:
      "Create a portfolio website for a photographer with a gallery grid, about section, and contact form",
    intent: "website",
    expected: {
      minFiles: 1,
      maxFiles: 8,
      requiredFiles: ["app/page.tsx"],
      requiredImports: [],
      shouldCompile: true,
    },
  },
  {
    id: "blog",
    prompt:
      "Build a blog homepage with a featured post hero, recent posts grid, and category sidebar",
    intent: "website",
    expected: {
      minFiles: 1,
      maxFiles: 10,
      requiredFiles: ["app/page.tsx"],
      requiredImports: ["@/components/ui/card"],
      shouldCompile: true,
    },
  },
  {
    id: "pricing",
    prompt:
      "Create a SaaS pricing page with three tier cards (Free, Pro, Enterprise), feature comparison, and FAQ accordion",
    intent: "website",
    expected: {
      minFiles: 1,
      maxFiles: 6,
      requiredFiles: ["app/page.tsx"],
      requiredImports: ["@/components/ui/card"],
      shouldCompile: true,
    },
  },
  {
    id: "auth",
    prompt:
      "Build a login page with email/password form, social login buttons, and a registration link",
    intent: "app",
    expected: {
      minFiles: 1,
      maxFiles: 5,
      requiredFiles: ["app/page.tsx"],
      requiredImports: [
        "@/components/ui/input",
        "@/components/ui/button",
      ],
      shouldCompile: true,
    },
  },
  {
    id: "ecommerce",
    prompt:
      "Create a product listing page with filter sidebar, product cards with images and prices, and a shopping cart icon",
    intent: "app",
    expected: {
      minFiles: 1,
      maxFiles: 10,
      requiredFiles: ["app/page.tsx"],
      requiredImports: ["@/components/ui/card"],
      shouldCompile: true,
    },
  },
  {
    id: "restaurant",
    prompt:
      "Build a restaurant website with a hero image, menu sections divided by category, opening hours, and reservation form",
    intent: "website",
    expected: {
      minFiles: 1,
      maxFiles: 8,
      requiredFiles: ["app/page.tsx"],
      requiredImports: ["@/components/ui/button"],
      shouldCompile: true,
    },
  },
  {
    id: "agency",
    prompt:
      "Create a digital agency landing page with services grid, team section, client logos, and a contact form",
    intent: "website",
    expected: {
      minFiles: 1,
      maxFiles: 8,
      requiredFiles: ["app/page.tsx"],
      requiredImports: [],
      shouldCompile: true,
    },
  },
  {
    id: "settings",
    prompt:
      "Build a settings page with tabs for Profile, Notifications, Security, and Billing with forms in each tab",
    intent: "app",
    expected: {
      minFiles: 1,
      maxFiles: 6,
      requiredFiles: ["app/page.tsx"],
      requiredImports: ["@/components/ui/tabs"],
      shouldCompile: true,
    },
  },
  {
    id: "booking-service",
    prompt:
      "Create a booking website for a dental clinic with service selection, date/time picker, and confirmation flow",
    intent: "website",
    expected: {
      minFiles: 1,
      maxFiles: 10,
      requiredFiles: ["app/page.tsx"],
      requiredImports: ["@/components/ui/button"],
      shouldCompile: true,
    },
  },
  {
    id: "multi-page-brochure",
    prompt:
      "Build a multi-page brochure site for a law firm with Home, About, Practice Areas, Team, and Contact pages using app router",
    intent: "website",
    expected: {
      minFiles: 4,
      maxFiles: 15,
      requiredFiles: ["app/page.tsx", "app/layout.tsx"],
      requiredImports: [],
      shouldCompile: true,
    },
  },
  {
    id: "saas-dashboard",
    prompt:
      "Create a SaaS analytics dashboard with sidebar navigation, chart widgets, data tables, and a settings page",
    intent: "app",
    expected: {
      minFiles: 3,
      maxFiles: 15,
      requiredFiles: ["app/page.tsx", "app/layout.tsx"],
      requiredImports: ["@/components/ui/card"],
      shouldCompile: true,
    },
  },
  {
    id: "content-heavy-blog",
    prompt:
      "Build a content-heavy blog with MDX support, category pages, author profiles, and search functionality",
    intent: "website",
    expected: {
      minFiles: 3,
      maxFiles: 15,
      requiredFiles: ["app/page.tsx"],
      requiredImports: [],
      shouldCompile: true,
    },
  },
  {
    id: "consultant-landing",
    prompt:
      "Create a one-page consultant website with hero, services, testimonials, pricing, FAQ, and contact form in Swedish",
    intent: "website",
    expected: {
      minFiles: 1,
      maxFiles: 8,
      requiredFiles: ["app/page.tsx"],
      requiredImports: ["@/components/ui/button"],
      shouldCompile: true,
    },
  },
  {
    // Multi-page brochure test that is NOT a law firm — guards against
    // `multi-page-brochure` being overfit to that one domain. Broker
    // hero + listings + team + market-insight + contact exercises the
    // route plan + scaffold pages without triggering ecommerce.
    id: "realtor-multipage",
    prompt:
      "Bygg en fyrsidig sajt för en mäklarfirma i Malmö: startsida, objekt till salu, om mäklarna, och kontakt. Skarp, förtroendeingivande stil.",
    intent: "website",
    expected: {
      minFiles: 3,
      maxFiles: 15,
      requiredFiles: ["app/page.tsx", "app/layout.tsx"],
      requiredImports: [],
      shouldCompile: true,
    },
  },
  {
    // Hospitality/service multi-page that is NOT a restaurant or hotel —
    // verifies the hospitality-ecommerce-veto still holds for daycare
    // domain and the route plan produces distinct pages (tjänster, priser,
    // personal, kontakt) instead of collapsing to a single landing.
    id: "dog-daycare",
    prompt:
      "Bygg en fyrsidig sajt för ett hunddagis i Stockholm. Sidorna ska vara startsida, tjänster och priser, vårt team, och kontakt med bokningsformulär. Varm och trygg ton.",
    intent: "website",
    expected: {
      minFiles: 3,
      maxFiles: 15,
      requiredFiles: ["app/page.tsx", "app/layout.tsx"],
      requiredImports: [],
      shouldCompile: true,
    },
  },
  {
    // Flagship integration test for the game-capability chain merged in
    // `feat(capabilities): add interactive-game dossier + full signal
    // routing` (83466fbd2). Arcade shop = marketing + playable mini-game
    // + Klarna checkout simultaneously. Exercises:
    //  - `needsGame` → `interactive-game-loop` dossier (state + loop +
    //    controls + collision + score + restart)
    //  - `needsPayments` → `stripe-checkout` / Klarna dossier
    //  - scaffold-matcher must NOT drop to `landing-page` despite the
    //    marketing hero — the playable mechanic on the homepage wins.
    id: "arcade-with-klarna",
    prompt:
      "Bygg en sajt för tv-spelshallen Pixelkällaren i Göteborg. Startsidan ska ha ett spelbart mini-game (Snake) med poängräknare. Sidan ska också sälja klippkort med Klarna-checkout. Retrocomputer-estetik med neon.",
    intent: "website",
    expected: {
      minFiles: 2,
      maxFiles: 12,
      requiredFiles: ["app/page.tsx"],
      requiredImports: [],
      shouldCompile: true,
    },
  },
  {
    // Everyday local trade: no 3D, no storefront. Exercises the `trades`
    // domain profile (phone-first CTA, services, service area, trust
    // signals) and the compound-word form detection ("offertformulär").
    id: "plumber-local-trade",
    prompt:
      "Hemsida för rörmokaren Västkustens Rör i Göteborg med jour dygnet runt. Visa tjänster, serviceområde, omdömen och ett offertformulär.",
    intent: "website",
    expected: {
      minFiles: 1,
      maxFiles: 12,
      requiredFiles: ["app/page.tsx"],
      requiredImports: [],
      shouldCompile: true,
      // No inspiration, or warm-local's reviewed default; never a food truck.
      design: {
        domainProfile: "trades",
        variantCandidate: "warm-local",
        templateDecisions: ["abstained", "iBPsMqPGRTZ"],
      },
    },
  },
  {
    // Publication, not a personal blog: exercises the `publishing` domain
    // profile (lead story, category sections, article route) and the blog
    // scaffold match for Swedish compounds ("nyhetsmagasin", "artiklar").
    id: "news-magazine",
    prompt:
      "Nyhetsmagasin om teknik med artiklar och kategorier. Förstasidan ska ha en huvudnyhet, senaste nytt och ett nyhetsbrev.",
    intent: "website",
    expected: {
      minFiles: 3,
      maxFiles: 16,
      requiredFiles: ["app/page.tsx"],
      requiredImports: [],
      shouldCompile: true,
      // No inspiration, or one of editorial-serif's own sources (rwandan-media,
      // Ai Blog, Stillpoint Studio); never a catalog template outside the variant.
      design: {
        domainProfile: "publishing",
        variantCandidate: "editorial-serif",
        templateDecisions: ["abstained", "1FuIGdkaNxS", "1fwaS3xF7MM", "XOMN4texeRO"],
      },
    },
  },
];
