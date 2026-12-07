import { describe, expect, it } from "vitest";
import { getDossierById } from "@/lib/gen/dossiers/registry";
import type { SelectedDossier } from "@/lib/gen/dossiers/types";
import {
  DEMO_FORM_PUBLISH_CONFIRM,
  OPEN_ROUTES_PUBLISH_CONFIRM,
  buildDemoFormPublishNotice,
  buildFeatureRuntimePublishNotices,
  buildPlannedIntegrationsPublishNotice,
} from "./publish-notices";

function selected(id: string): SelectedDossier {
  const entry = getDossierById(id);
  if (!entry) throw new Error(`dossier ${id} missing from registry`);
  return { entry, reason: "capability-match", configured: false };
}

describe("publish notices (H02)", () => {
  it("asks the owner to confirm before publishing a demo form", () => {
    expect(buildDemoFormPublishNotice([], [])).toBeNull();
    const notice = buildDemoFormPublishNotice(["app/offert/page.tsx:12:9"], []);
    expect(notice).toMatchObject({
      id: "demo-form",
      severity: "warning",
      category: "advisory",
      publish: { confirmLabel: DEMO_FORM_PUBLISH_CONFIRM },
    });
    expect(notice?.detail).toContain("inget mejlas till dig");
  });

  it("names Bygg integrationer for a demo form only when a contact-form dossier is planned (H18)", () => {
    const location = ["app/offert/page.tsx:12:9"];
    const withoutDossier = buildDemoFormPublishNotice(location, [selected("clerk-auth")]);
    expect(withoutDossier?.detail).not.toContain("Bygg integrationer");
    expect(withoutDossier?.detail).toContain("Be i chatten att formuläret byts mot din telefon och e-post.");

    const withDossier = buildDemoFormPublishNotice(location, [selected("resend-contact-form")]);
    expect(withDossier?.detail).toContain("Koppla e-post med Bygg integrationer");
  });

  it("names ordered integrations the version does not contain", () => {
    expect(buildPlannedIntegrationsPublishNotice([])).toBeNull();
    const notice = buildPlannedIntegrationsPublishNotice([selected("resend-contact-form")]);
    expect(notice?.title).toBe("Beställd funktion är inte inkopplad: Kontaktformulär — Resend.");
    expect(notice?.publish).toEqual({});
  });

  it("describes each dossier with its own demo text and confirms Clerk's open pages", () => {
    const resend = selected("resend-contact-form");
    const clerk = selected("clerk-auth");
    const notices = buildFeatureRuntimePublishNotices({
      featureRuntimeKeys: ["RESEND_API_KEY", "EMAIL_FROM", "CLERK_SECRET_KEY", "CUSTOM_KEY"],
      selectedDossiers: [resend, clerk],
    });

    expect(notices.map((notice) => notice.id)).toEqual([
      "feature-runtime-env-resend-contact-form",
      "feature-runtime-env-clerk-auth",
      "feature-runtime-env",
    ]);
    const [resendNotice, clerkNotice, rest] = notices;
    expect(resendNotice.detail).toContain(resend.entry.demoDescription!);
    expect(resendNotice.envKeys).toEqual(["RESEND_API_KEY", "EMAIL_FROM"]);
    expect(resendNotice.publish).toEqual({});
    expect(clerkNotice.detail).toContain("Skyddade sidor blir öppna för alla");
    expect(clerkNotice.publish).toEqual({ confirmLabel: OPEN_ROUTES_PUBLISH_CONFIRM });
    expect(OPEN_ROUTES_PUBLISH_CONFIRM).toContain("skyddade sidor blir öppna");
    expect(rest.envKeys).toEqual(["CUSTOM_KEY"]);
    expect(rest.detail).not.toContain("ber om nycklar när någon aktiverar");
  });
});
