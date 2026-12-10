// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_PROMPT } from "./example";
import { inspectInit } from "./inspect-init";
import { POST } from "./plan/route";

vi.mock("@/lib/config", async (importOriginal) => {
  const config = await importOriginal<typeof import("@/lib/config")>();
  return { ...config, FEATURES: { ...config.FEATURES, useDossierPipeline: true } };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("init-canvasens lokala provplan", () => {
  it("använder grundfiler, mallreferenser och F2-urval utan nätanrop", async () => {
    const network = vi.fn(() => {
      throw new Error("Oväntat nätanrop");
    });
    vi.stubGlobal("fetch", network);
    const plan = await inspectInit({ prompt: EXAMPLE_PROMPT, example: true });
    expect(plan.briefSource).toBe("example");
    expect(plan.scaffold?.files).toContain("app/page.tsx");
    // Ägarbeslut 2026-12-10: the first build is the start page; the brief's
    // other pages are saved as suggestions, as in the real build.
    expect(plan.routes.routes.map((r) => r.path)).toEqual(["/"]);
    expect(plan.routes.suggestedPages?.map((p) => p.path)).toContain("/kontakt");
    expect(plan.dossiers.selected.some((d) => d.id === "gallery-lightbox")).toBe(true);
    expect(plan.dossiers.deferred).toContain("contact-form");
    expect(plan.reference?.id).toBeTruthy();
    expect(plan.variant?.templates).toContain(plan.reference?.id);
    expect(network).not.toHaveBeenCalled();
  });

  it("förklarar ett avstående även när varianten har aktiva mallar", async () => {
    const plan = await inspectInit({
      prompt: "Marsvinsskötsel för dvärguppfödare",
      scaffoldId: "landing-page",
      variantId: "bold-startup",
    });
    expect(plan.variant?.templates.length).toBeGreaterThan(0);
    expect(plan.reference).toBeNull();
    expect(plan.templateDecision).toMatchObject({
      status: "abstained",
      reason: expect.stringContaining("positiv träff"),
    });
  });

  it("läser briefens sidrubriker och räknar om beroende val för en manuellt vald scaffold", async () => {
    const brief = {
      pages: [
        {
          name: "Ateljé",
          path: "/atelje",
          purpose: "Visa studion",
          sections: [{ type: "hero", heading: "I ateljén", bullets: ["En video från studion"] }],
        },
      ],
    };
    const plan = await inspectInit({ prompt: EXAMPLE_PROMPT, brief, scaffoldId: "ecommerce" });
    expect(plan.briefSource).toBe("imported");
    expect(plan.brief?.pages?.[0].sections[0].heading).toBe("I ateljén");
    expect(plan.scaffold?.id).toBe("ecommerce");
    expect(plan.scaffold?.files).toContain("app/cart/page.tsx");
    // The shop's product list comes on top of the one-page default; the brief's page is a suggestion.
    expect(plan.routes.routes.map(({ path }) => path)).toEqual(["/", "/products"]);
    expect(plan.routes.suggestedPages?.some(({ path }) => path === "/atelje")).toBe(true);
    const chosen = plan.variantOptions.find((v) => v.id !== plan.variant?.id)!;
    const changed = await inspectInit({
      prompt: EXAMPLE_PROMPT,
      brief,
      scaffoldId: "ecommerce",
      variantId: chosen.id,
    });
    expect(changed.variant?.id).toBe(chosen.id);
    await expect(
      inspectInit({ prompt: EXAMPLE_PROMPT, scaffoldId: "blog", variantId: chosen.id }),
    ).rejects.toThrow("annan scaffold");
  });

  it("håller exempelbriefen borta från egna promptar och hanterar en tom inspirationsgren", async () => {
    const p = await inspectInit({
      prompt: "Min enkla testsida",
      example: true,
      scaffoldId: "projekt-bas-app",
    });
    expect(p.briefSource).toBe("none");
    expect(p.brief).toBeNull();
    expect(p.reference).toBeNull();
    expect(p.addendum).toBeNull();
    expect(p.templateDecision).toMatchObject({
      status: "skipped",
      templateId: null,
      reason: expect.stringContaining("Scaffold Av"),
    });
    await expect(
      inspectInit({ prompt: "Min enkla testsida", brief: { pages: "inte en lista" } }),
    ).rejects.toThrow("brief.pages");
  });

  it("går från flera begärda byggblock till valda och uppskjutna utan att ändra beställningen", async () => {
    const prompt = "Skapa en sida för ateljén";
    const plan = await inspectInit({
      prompt,
      scaffoldId: "portfolio",
      dossierIds: ["gallery-lightbox", "resend-contact-form", "gallery-lightbox"],
    });
    expect(plan.prompt).toBe(prompt);
    expect(plan.dossiers.requestedIds).toEqual(["gallery-lightbox", "resend-contact-form"]);
    expect(plan.dossiers.selected.map((d) => d.id)).toContain("gallery-lightbox");
    expect(plan.dossiers.selected.map((d) => d.id)).not.toContain("resend-contact-form");
    expect(plan.dossiers.deferred).toContain("contact-form");
    // An explicitly requested provider stays pinned while the capability is deferred.
    expect(plan.dossiers.deferredIds).toContain("resend-contact-form");
    expect(plan.dossiers.pendingForEmptyVersion?.map((d) => d.id)).toContain("resend-contact-form");
    const genericPlan = await inspectInit({
      prompt: "Bygg en kontaktsida för ateljén med ett kontaktformulär.",
      scaffoldId: "portfolio",
    });
    expect(genericPlan.dossiers.deferred).toContain("contact-form");
    expect(genericPlan.dossiers.deferredIds).not.toContain("resend-contact-form");
    const providerChoice = await inspectInit({ prompt, dossierIds: ["supabase-auth"] });
    expect(providerChoice.dossiers.requestedIds).toEqual(["supabase-auth"]);
    expect(providerChoice.dossiers.deferred).toContain("database");
    expect(providerChoice.dossiers.pendingForEmptyVersion?.map((d) => d.id)).toEqual(
      expect.arrayContaining(["supabase-auth", "postgres-drizzle"]),
    );
    expect(providerChoice.dossiers.deferred).toContain("auth");
    expect(providerChoice.dossiers.deferredIds).toContain("supabase-auth");
    expect(plan.scaffold?.id).toBe("portfolio");
    await expect(inspectInit({ prompt, dossierIds: ["okant-byggblock"] })).rejects.toThrow(
      "Okänt byggblock",
    );
  });

  it("visar scaffold och verifiering utan att hämta komponenter i provplanen", async () => {
    const network = vi.fn(() => {
      throw Error("Fjärrhämtning i lokalt prov");
    });
    vi.stubGlobal("fetch", network);
    const plan = await inspectInit({
      prompt: "Bygg en portfolio med en modal",
      scaffoldId: "portfolio",
    });
    expect(plan.scaffold?.serializeMode).toBe("structural");
    expect(plan.buildSpec.verificationPolicy).toBe("standard");
    expect(network).not.toHaveBeenCalled();
  });

  it("kan visa en förenklad Network-brief med tomma sektioner och färre stilord", async () => {
    const plan = await inspectInit({
      prompt: "Skapa en ateljésajt",
      brief: {
        projectTitle: "Ateljé",
        oneSentencePitch: "Hantverk i lera",
        pages: [{ name: "Start", path: "/", sections: [] }],
      },
    });
    expect(plan.briefSource).toBe("imported");
    expect(plan.brief?.pages?.[0].sections).toEqual([]);
  });

  it("returnerar importerat underlag som JSON utan cache via planens HTTP-ingång", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    const brief = { projectTitle: "Ateljé" };
    const request = new Request("http://localhost/demo/builder/canvas/plan", {
      method: "POST",
      body: JSON.stringify({ prompt: "Skapa en ateljésajt", brief }),
    });

    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({
      prompt: "Skapa en ateljésajt",
      briefSource: "imported",
      brief,
    });
  });

  it("returnerar ett användarfel för en ogiltig prompt via planens HTTP-ingång", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    const request = new Request("http://localhost/demo/builder/canvas/plan", {
      method: "POST",
      body: JSON.stringify({ prompt: "abc" }),
    });

    const response = await POST(request);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining("prompt"),
    });
  });

  it("stänger även planens egen HTTP-ingång i produktion", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const response = await POST(
      new Request("http://localhost/demo/builder/canvas/plan", { method: "POST", body: "{}" }),
    );
    expect(response.status).toBe(404);
  });
});
