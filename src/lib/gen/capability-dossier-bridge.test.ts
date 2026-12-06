import { describe, expect, it } from "vitest";

import { inferCapabilities, type InferredCapabilities } from "./capability-inference";
import {
  INFERRED_CAPABILITY_DOSSIER_BRIDGE,
  resolveDossierCapabilitiesFromInferredCapabilities,
} from "./capability-dossier-bridge";
import { filterDossierCapabilitiesForPrompt } from "./orchestrate";

function capabilities(overrides: Partial<InferredCapabilities> = {}): InferredCapabilities {
  return {
    needsMotion: false,
    needs3D: false,
    needsPhysics: false,
    needsParallax: false,
    needsPayments: false,
    needsCharts: false,
    needsDatabase: false,
    needsAuth: false,
    needsAppShell: false,
    needsDataUI: false,
    needsForms: false,
    needsGame: false,
    needsEcommerce: false,
    needsCarousel: false,
    needsPremiumVisuals: false,
    needsCalendar: false,
    needsCommandSearch: false,
    needsThemeToggle: false,
    ...overrides,
  };
}

describe("resolveDossierCapabilitiesFromInferredCapabilities", () => {
  it("keeps form validation independent of contact delivery for auth forms", () => {
    const authForm = capabilities({ needsAuth: true, needsForms: true });
    expect(resolveDossierCapabilitiesFromInferredCapabilities(authForm, { formsAreAuthOnly: true }))
      .toEqual(["auth"]);
    expect(resolveDossierCapabilitiesFromInferredCapabilities(authForm, { formsAreAuthOnly: false }))
      .toEqual(["auth", "contact-form"]);
    expect(resolveDossierCapabilitiesFromInferredCapabilities(capabilities({ needsForms: true }), {
      formsAreAuthOnly: true,
    })).toEqual(["contact-form"]);
  });

  it("H05: bridges needsForms to contact-form only for a contact form", () => {
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(
        capabilities({ needsForms: true, needsContactForm: false }),
      ),
    ).toEqual([]);
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(
        capabilities({ needsForms: true, needsContactForm: true }),
      ),
    ).toEqual(["contact-form"]);
    // Older fixtures and stored capabilities without the signal keep the bridge.
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(capabilities({ needsForms: true })),
    ).toEqual(["contact-form"]);
  });

  it("returns no dossier capabilities when bridge flags are false", () => {
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(
        capabilities({
          needsMotion: true,
          needsCharts: true,
          needsEcommerce: true,
          needsPremiumVisuals: true,
          needsThemeToggle: true,
        }),
      ),
    ).toEqual([]);
  });

  it("bridges needsDatabase to the database dossier capability (no-brief init fallback)", () => {
    // Codex P1 (#445): a raw init prompt like "booking app that saves bookings
    // in Postgres" sets needsDatabase; without the bridge no database dossier
    // is ever selected when the Deep Brief is skipped/empty.
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(
        capabilities({ needsDatabase: true }),
      ),
    ).toEqual(["database"]);
  });

  it("preserves the existing capability-id output order", () => {
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(
        capabilities({
          needs3D: true,
          needsPhysics: true,
          needsPayments: true,
          needsAuth: true,
          needsForms: true,
          needsCarousel: true,
          needsCommandSearch: true,
          needsGame: true,
        }),
      ),
    ).toEqual([
      "visual-3d",
      "physics-3d",
      "payments",
      "auth",
      "contact-form",
      "carousel",
      "command-palette",
      "interactive-game",
    ]);
  });

  it("does NOT bridge needsParallax to any dossier capability (parked 2026-07-22)", () => {
    // Parallax is freehand guidance now — the flag still exists in
    // capability-inference but must not select a dossier.
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(
        capabilities({ needsParallax: true }),
      ),
    ).toEqual([]);
  });

  it("bridges needsGame to the interactive-game dossier capability", () => {
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(
        capabilities({ needsGame: true }),
      ),
    ).toEqual(["interactive-game"]);
  });

  it("bridges needsPayments to `payments` only (subscriptions left the bridge)", () => {
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(
        capabilities({ needsPayments: true }),
      ),
    ).toEqual(["payments"]);
  });

  it("lights up game + visual-3d + physics together for a physics-driven 3D game", () => {
    // "Bygg ett 3D-spel där bollar studsar" triggers all three flags so the
    // codegen LLM sees the game contract AND the ThreeCanvasShell verbatim
    // file AND the rapier physics guidance without competing instructions.
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(
        capabilities({
          needsGame: true,
          needs3D: true,
          needsPhysics: true,
        }),
      ),
    ).toEqual(["visual-3d", "physics-3d", "interactive-game"]);
  });

  it("bridges needsPhysics2D to the physics-2d dossier capability only (matter-physics-2d)", () => {
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(
        capabilities({ needsPhysics2D: true }),
      ),
    ).toEqual(["physics-2d"]);
  });

  it("keeps the declarative bridge table narrow", () => {
    expect(INFERRED_CAPABILITY_DOSSIER_BRIDGE.map((entry) => entry.flag)).toEqual([
      "needs3D",
      "needsPhysics",
      "needsPhysics2D",
      "needsPayments",
      "needsAuth",
      "needsDatabase",
      "needsForms",
      "needsCarousel",
      "needsCommandSearch",
      "needsGame",
    ]);
  });
});

describe("filterDossierCapabilitiesForPrompt", () => {
  it("keeps portfolio contact/gallery UI free of hard delivery and carousel dossiers in F2", () => {
    expect(
      filterDossierCapabilitiesForPrompt({
        capabilities: ["contact-form", "carousel"],
        prompt: "Create a portfolio website for a photographer with a gallery grid, about section, and contact form",
        stage: "design",
      }),
    ).toEqual([]);
  });

  it("keeps explicit carousel requests in F2, but contact-form (email delivery) is strictly F3", () => {
    // Email delivery is an F3 integration: even an explicit "sends email with
    // Resend" prompt must not inject the resend dossier into F2 (its verbatim
    // server route imports `resend`, which the F2 SDK deny-list strips —
    // shipping a broken /api/contact). F2 renders the form as a visual mockup.
    expect(
      filterDossierCapabilitiesForPrompt({
        capabilities: ["contact-form", "carousel"],
        prompt: "Create a contact form that sends email with Resend and an Embla carousel",
        stage: "design",
      }),
    ).toEqual(["carousel"]);
  });

  it("keeps contact-form in F3 (integrations)", () => {
    expect(
      filterDossierCapabilitiesForPrompt({
        capabilities: ["contact-form"],
        prompt: "Bygg integrationer",
        stage: "integrations",
      }),
    ).toEqual(["contact-form"]);
  });

  it("drops LLM-suggested visual-3d on a cinematic/immersive prompt with no 3D words", () => {
    expect(
      filterDossierCapabilitiesForPrompt({
        capabilities: ["visual-3d"],
        prompt:
          "A cinematic western cinema premiere landing page that feels immersive, dramatic, and moody",
        stage: "design",
      }),
    ).toEqual([]);
  });

  it("keeps visual-3d when the prompt explicitly asks for 3D/WebGL", () => {
    expect(
      filterDossierCapabilitiesForPrompt({
        capabilities: ["visual-3d"],
        prompt: "Build a hero with a rotating 3D model using WebGL / three.js",
        stage: "design",
      }),
    ).toEqual(["visual-3d"]);
  });
});

describe("inferCapabilities → dossier bridge", () => {
  it("drops game, 3D physics, and auth, and keeps physics-2d on C05 only", () => {
    const c01 =
      "Skapa en exklusiv informationssida för en privat pokerlounge. Beskriv spelkvällar, regler och anmälan. Ingen spelmotor och inget spel om pengar. Mörk grön, svart och guld; använd den syntetiska porträttreferensen.";
    const c03 =
      "Skapa en editorial portfolio med stora fotografier, asymmetrisk typografi och tydliga projektberättelser. Ingen dashboard och ingen 3D.";
    const c05 =
      "Lägg in en lekfull 2D-yta med några dragbara objekt som studsar. Använd ingen Three.js eller WebGL-scen.";
    const c06 =
      "Visa en dekorativ roterbar 3D-produkt på en vanlig presentationssida, utan fysik, spel, konto eller dashboard.";

    for (const prompt of [c01, c03, c06]) {
      const dossiers = resolveDossierCapabilitiesFromInferredCapabilities(
        inferCapabilities(prompt),
      );
      expect(dossiers, prompt).not.toContain("interactive-game");
      expect(dossiers, prompt).not.toContain("physics-3d");
      expect(dossiers, prompt).not.toContain("auth");
      expect(dossiers, prompt).not.toContain("physics-2d");
    }
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(inferCapabilities(c06)),
    ).toContain("visual-3d");
    expect(
      resolveDossierCapabilitiesFromInferredCapabilities(inferCapabilities(c05)),
    ).toEqual(["physics-2d"]);
  });
});
