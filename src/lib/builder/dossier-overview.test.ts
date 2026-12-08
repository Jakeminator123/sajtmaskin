import { describe, expect, it } from "vitest";
import {
  DOSSIER_CUSTOMER_LEVEL,
  describeDossierStatus,
  describeDossierVerification,
  describeEnvKeyValueState,
  labelForDossierOverviewStatus,
  selectedDossiersFromOverview,
  type DossierOverviewEntry,
} from "./dossier-overview";
import { detectIntegrationsFromVersionFiles } from "@/lib/gen/detect-integrations";

describe("describeEnvKeyValueState", () => {
  it("treats a stored real value as filled regardless of enforcement", () => {
    const state = describeEnvKeyValueState({
      enforcement: "build",
      hasRealValue: true,
      placeholderCovered: false,
    });
    expect(state.label).toBe("Ifylld");
    expect(state.tone).toBe("success");
  });

  it("flags a build-enforced key without a value as a hard requirement", () => {
    const state = describeEnvKeyValueState({
      enforcement: "build",
      hasRealValue: false,
      placeholderCovered: false,
    });
    expect(state.label).toBe("Lägg till före bygge");
    expect(state.tone).toBe("warning");
  });

  it("prioritizes the build requirement over placeholder coverage (no false green)", () => {
    // A build key that happens to be placeholder-covered must still read as a
    // requirement — otherwise the panel would look satisfied while the F3 gate
    // treats the same key as missing.
    const state = describeEnvKeyValueState({
      enforcement: "build",
      hasRealValue: false,
      placeholderCovered: true,
    });
    expect(state.label).toBe("Lägg till före bygge");
    expect(state.tone).toBe("warning");
  });

  // Owner decision 2026-07-13 (PR 1): a feature-runtime key without a real
  // value is "add for live", NOT a muted auto-placeholder note — the demo
  // fallback is what actually runs, and placeholder coverage only keeps the
  // preview booting. The attention surface depends on this being a warning.
  it("flags a feature-runtime key without a value as 'add for live' even when placeholder-covered", () => {
    const state = describeEnvKeyValueState({
      enforcement: "feature-runtime",
      hasRealValue: false,
      placeholderCovered: true,
    });
    expect(state.label).toBe("Lägg till för att gå live");
    expect(state.tone).toBe("warning");
  });

  it("marks a placeholder-covered warn-only key as auto-handled in F2", () => {
    const state = describeEnvKeyValueState({
      enforcement: "warn-only",
      hasRealValue: false,
      placeholderCovered: true,
    });
    expect(state.label).toBe("Demo-värde används");
    expect(state.tone).toBe("muted");
  });

  it("marks an uncovered optional key as optional", () => {
    const state = describeEnvKeyValueState({
      enforcement: "warn-only",
      hasRealValue: false,
      placeholderCovered: false,
    });
    expect(state.label).toBe("Valfri");
    expect(state.tone).toBe("muted");
  });
});

describe("describeDossierStatus", () => {
  it("uses human labels without claiming provider live acceptance", () => {
    const demo = describeDossierStatus("built-demo", "design");
    expect(demo.label).toBe("Demo");
    expect(demo.tone).toBe("warning");

    const configured = describeDossierStatus("built-live", "integrations");
    expect(configured.label).toBe("Live");
    expect(configured.hint).toContain("Konfigurerad");
    expect(configured.hint).toContain("inte liveverifierat");
    expect(configured.tone).toBe("success");

    const included = describeDossierStatus("self-contained", "design", "soft");
    expect(included.label).toBe("Ingår direkt");
    expect(included.hint).toContain("verifieras separat");
  });

  it("labels a build-key-blocked dossier as blocked in both stages", () => {
    expect(describeDossierStatus("blocked-build", "design").label).toBe(
      "Nyckel krävs",
    );
    expect(describeDossierStatus("blocked-build", "integrations").label).toBe(
      "Nyckel krävs",
    );
  });

  it("labels planned per stage", () => {
    expect(describeDossierStatus("planned", "design").label).toBe("Planerad");
    expect(describeDossierStatus("planned", "integrations").label).toBe("Planerad");
  });
});

describe("DOSSIER_CUSTOMER_LEVEL", () => {
  it("maps the six internal outcomes to Ingår direkt / Planerad / Demo / Live + an explicit blocked level", () => {
    expect(DOSSIER_CUSTOMER_LEVEL).toEqual({
      "instruction-selected": "included",
      "self-contained": "included",
      planned: "planned",
      "blocked-build": "blocked",
      "built-demo": "demo",
      "built-live": "live",
    });
    const labelByLevel = new Map<string, Set<string>>();
    for (const [status, level] of Object.entries(DOSSIER_CUSTOMER_LEVEL)) {
      const label = describeDossierStatus(status as keyof typeof DOSSIER_CUSTOMER_LEVEL, "design", "soft").label;
      labelByLevel.set(level, (labelByLevel.get(level) ?? new Set()).add(label));
    }
    expect(Object.fromEntries([...labelByLevel].map(([level, labels]) => [level, [...labels]]))).toEqual({
      included: ["Ingår direkt"],
      planned: ["Planerad"],
      blocked: ["Nyckel krävs"],
      demo: ["Demo"],
      live: ["Live"],
    });
  });
});

describe("labelForDossierOverviewStatus", () => {
  it("reuses describeDossierStatus words for each overview status", () => {
    expect(describeDossierStatus("instruction-selected", "design")).toMatchObject({
      label: "Ingår direkt",
      tone: "neutral",
    });
    const statuses = [
      "instruction-selected",
      "self-contained",
      "planned",
      "blocked-build",
      "built-demo",
      "built-live",
    ] as const;
    for (const status of statuses) {
      expect(labelForDossierOverviewStatus(status, "design")).toBe(
        describeDossierStatus(status, "design").label,
      );
    }
  });

  it("leaves non-overview tool-event copy unchanged", () => {
    expect(labelForDossierOverviewStatus("Kräver konfiguration")).toBe(
      "Kräver konfiguration",
    );
  });
});

// F3 env-panel parity: the panel scopes detection to the chat's selected
// dossiers so a matching dossier's per-key enforcement flows through and an
// UNMATCHED integration downgrades to warn-only (instead of build-blocking).
describe("selectedDossiersFromOverview", () => {
  function overviewEntry(
    overrides: Partial<DossierOverviewEntry> = {},
  ): DossierOverviewEntry {
    return {
      id: "resend-contact-form",
      label: "Resend Contact Form",
      class: "hard",
      capability: "contact-form",
      summary: "Contact form via Resend.",
      complexity: "medium",
      requiresF3: true,
      configured: false,
      dependencies: ["resend"],
      envVars: [
        {
          key: "RESEND_API_KEY",
          required: true,
          enforcement: "feature-runtime",
          purpose: "Resend API auth.",
          hasRealValue: false,
          placeholderCovered: false,
        },
      ],
      status: "planned",
      missingKeys: [],
      missingLiveKeys: ["RESEND_API_KEY"],
      lastVerified: "2026-04-20",
      ...overrides,
    };
  }

  it("carries per-key enforcement into the detector so a matched integration keeps warn/feature-runtime", () => {
    const selected = selectedDossiersFromOverview([overviewEntry()]);
    expect(selected[0].entry.envVars).toEqual([
      {
        key: "RESEND_API_KEY",
        required: true,
        purpose: "Resend API auth.",
        enforcement: "feature-runtime",
      },
    ]);

    const detected = detectIntegrationsFromVersionFiles(
      [
        {
          name: "app/api/contact/route.ts",
          content: "import { Resend } from 'resend';\nconst k = process.env.RESEND_API_KEY;",
        },
      ],
      { selectedDossiers: selected, lifecycleStage: "integrations" },
    );
    const resend = detected.find((d) => d.provider === "resend" || d.key === "resend");
    expect(resend?.envEnforcement?.RESEND_API_KEY).toBe("feature-runtime");
  });

  it("downgrades an UNMATCHED integration's keys to warn-only when a scoped (non-matching) dossier set is provided", () => {
    // A stripe reference with NO stripe dossier selected must not become a
    // build blocker in the panel (mirrors the readiness route).
    const selected = selectedDossiersFromOverview([overviewEntry()]);
    const detected = detectIntegrationsFromVersionFiles(
      [
        {
          name: "app/pricing/page.tsx",
          content: "const key = process.env.STRIPE_SECRET_KEY;",
        },
      ],
      { selectedDossiers: selected, lifecycleStage: "integrations" },
    );
    const stripe = detected.find((d) => d.key === "stripe" || d.provider === "stripe");
    expect(stripe?.envEnforcement?.STRIPE_SECRET_KEY).toBe("warn-only");
  });
});

// H13 (helhetsgranskningen 2026-12-06): an unverified wired dossier gets an
// extra "Obekräftad koppling" badge in Byggblock. Display only.
describe("describeDossierVerification", () => {
  it("H13: labels an unverified wired dossier 'Obekräftad koppling'", () => {
    const hard = describeDossierVerification({ class: "hard", verificationStatus: "unverified" });
    expect(hard).toMatchObject({ label: "Obekräftad koppling", tone: "warning" });
    expect(hard?.hint).toContain("inte provad hela vägen");
  });

  // A standalone block has no coupling to an outside service, so the badge
  // would only repeat itself on every row (all catalog dossiers are
  // unverified today).
  it("shows nothing for a standalone block, whatever its catalog status", () => {
    expect(describeDossierVerification({ class: "soft", verificationStatus: "unverified" })).toBeNull();
    expect(describeDossierVerification({ class: "soft", verificationStatus: "accepted" })).toBeNull();
  });

  it("H13: shows nothing for an accepted dossier or an older payload without the field", () => {
    expect(describeDossierVerification({ class: "hard", verificationStatus: "accepted" })).toBeNull();
    // A wired dossier is the only case that reaches the status check, so the
    // missing field has to be asked about it.
    expect(describeDossierVerification({ class: "hard" })).toBeNull();
    expect(describeDossierVerification({ class: "soft" })).toBeNull();
  });
});
