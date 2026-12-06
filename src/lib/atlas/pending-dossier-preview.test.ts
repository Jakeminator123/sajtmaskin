// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { resolveOrchestrationBase } from "../gen/orchestrate/resolve-base";
import { previewPendingDossiers } from "./pending-dossier-preview";

vi.mock("@/lib/config", async (importOriginal) => {
  const config = await importOriginal<typeof import("@/lib/config")>();
  return { ...config, FEATURES: { ...config.FEATURES, useDossierPipeline: true } };
});

describe("previewPendingDossiers", () => {
  it("behåller explicit Supabase för auth, använder kontaktförmågans Resend och läser DB-kontraktet", async () => {
    const prompt = "Bygg en sida med Supabase-inloggning, databas och kontaktformulär.";
    const base = await resolveOrchestrationBase(
      {
        prompt,
        rawPrompt: prompt,
        generationMode: "init",
        buildIntent: "website",
        lifecycleStage: "design",
        requestedDossierCapabilities: ["auth", "database", "contact-form"],
        embeddingScaffoldMatch: false,
      },
      { includeRemoteUiRecipes: false },
    );

    expect(base.mutedDossierIds).toContain("supabase-auth");
    expect(base.mutedDossierIds).not.toContain("resend-contact-form");
    expect(
      previewPendingDossiers(base)
        ?.map(({ id }) => id)
        .sort(),
    ).toEqual(["postgres-drizzle", "resend-contact-form", "supabase-auth"]);
    expect(previewPendingDossiers({ ...base, dossierSelection: null })).toBeNull();
  });
});
