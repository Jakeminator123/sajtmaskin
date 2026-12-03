import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DossierCatalogEntry } from "@/lib/builder/dossier-catalog";
import { DossierCatalogStagingView } from "./DossierCatalogStagingView";

const stripeEntry: DossierCatalogEntry = {
  id: "stripe-checkout",
  label: "Stripe Checkout",
  capability: "payments",
  class: "hard",
  summary: "Stripe-baserad checkout.",
  envVarCount: 1,
  envVars: [{ key: "STRIPE_SECRET_KEY", required: true }],
  requiresF3: true,
  deferredInDesign: true,
  groupId: "commerce",
  groupLabel: "Betalning & handel",
};

function renderView(
  overrides: Partial<Parameters<typeof DossierCatalogStagingView>[0]> = {},
) {
  return render(
    <DossierCatalogStagingView
      entry={stripeEntry}
      stage="design"
      confirmed={false}
      catalogPickDisabled={false}
      projectId="proj_1"
      keyValues={{ STRIPE_SECRET_KEY: "sk_test" }}
      setKeyValues={vi.fn()}
      saving={false}
      saveError={null}
      saveConfirmation={false}
      onSaveKeys={vi.fn()}
      onConfirm={vi.fn()}
      onCancel={vi.fn()}
      {...overrides}
    />,
  );
}

describe("DossierCatalogStagingView", () => {
  it("disables Lägg till i sajten while a key is being saved", () => {
    renderView({ saving: true });
    expect(
      screen.getByRole("button", { name: "Lägg till i sajten" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Spara nyckel" }).hasAttribute("disabled")).toBe(
      true,
    );
  });

  it("disables Avbryt and confirm while the catalog request is in flight", () => {
    renderView({ confirming: true });
    expect(
      screen.getByRole("button", { name: "Lägg till i sajten" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Avbryt" }).hasAttribute("disabled")).toBe(true);
  });

  it("keeps confirm enabled when keys are filled and nothing is saving", () => {
    renderView();
    expect(
      screen.getByRole("button", { name: "Lägg till i sajten" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("labels required keys as required for live and explains cancel", () => {
    renderView();
    expect(screen.getByText("krävs för live")).toBeTruthy();
    expect(screen.queryByText("rekommenderad")).toBeNull();
    expect(screen.getByText(/Redan sparade nycklar ligger kvar/i)).toBeTruthy();
  });

  describe("next step in Design reads the real requirement, not the provider class", () => {
    const base: Pick<
      DossierCatalogEntry,
      "envVarCount" | "envVars" | "groupId" | "groupLabel" | "summary"
    > = { envVarCount: 0, envVars: [], groupId: "x", groupLabel: "X", summary: "x" };
    const calcom: DossierCatalogEntry = {
      ...base,
      id: "calcom-booking",
      label: "Cal.com-bokning",
      capability: "booking",
      class: "hard",
      requiresF3: false,
      deferredInDesign: false,
    };
    const gallery: DossierCatalogEntry = {
      ...base,
      id: "gallery-lightbox",
      label: "Bildgalleri",
      capability: "gallery-lightbox",
      class: "soft",
      requiresF3: false,
      deferredInDesign: false,
    };
    const analytics: DossierCatalogEntry = {
      ...base,
      id: "vercel-analytics",
      label: "Besöksstatistik",
      capability: "analytics",
      class: "hard",
      requiresF3: false,
      deferredInDesign: true,
    };

    it("a Kopplad block that lands directly (calcom-booking) gets no integration step", () => {
      renderView({ entry: calcom, keyValues: {} });
      expect(screen.queryByText(/Bygg integrationer/)).toBeNull();
    });

    it("a block with a real server build requirement points at Bygg integrationer", () => {
      renderView();
      expect(screen.getByText(/I Design visas en demo\. Kör "Bygg integrationer"/)).toBeTruthy();
    });

    it("a standalone block gets no integration step", () => {
      renderView({ entry: gallery, keyValues: {} });
      expect(screen.queryByText(/Bygg integrationer/)).toBeNull();
    });

    it("a block deferred in Design without server requirement says it lands in the integration step", () => {
      renderView({ entry: analytics, keyValues: {} });
      expect(screen.getByText(/Läggs in först när du kör "Bygg integrationer"/)).toBeTruthy();
      expect(screen.queryByText(/I Design visas en demo/)).toBeNull();
    });

    it("shows no next step in Integrationer", () => {
      renderView({ stage: "integrations" });
      expect(screen.queryByText(/Bygg integrationer/)).toBeNull();
    });
  });
});
