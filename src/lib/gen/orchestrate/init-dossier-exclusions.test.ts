import { describe, expect, it, vi } from "vitest";
import { parseChatRequestMeta } from "@/lib/api/engine/chats/parse-chat-request-meta";
import { briefBuildChoicesCacheExtras, briefBuildChoicesFromMeta } from "@/lib/builder/brief-build-choices";
import { formatBriefBuildChoicesForPrompt } from "@/lib/builder/brief-build-choices-format";
import { buildCreateChatKey } from "@/lib/hooks/chat/helpers-create-chat-key";
import { selectDossiersForRequest } from "../dossiers/select";
import { inferCapabilities } from "../capability-inference";
import { inferPreGenerationContracts } from "../contract/pre-generation-contracts";
import { filterRemovedCapabilitiesFromContracts } from "../capability-removal";
import { resolveInitDossierExclusions } from "../dossiers/init-exclusions";
import { restoreGuidedInit } from "@/lib/api/engine/chats/restore-guided-init";
import { detectFollowUpCapabilities } from "@/lib/builder/follow-up-capability-detection";
import { guidedBuildChoicesSchema } from "@/lib/builder/guided-build-choices";
import { buildInitBuildChoicesMeta, DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { renderGenerationProfileBlock } from "../system-prompt/sections/session-contracts";
import { buildRoutePlan } from "../route-plan";
import { resolveOrchestrationBase } from "./resolve-base";

vi.mock("@/lib/config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config")>();
  return { ...actual, FEATURES: { ...actual.FEATURES, useDossierPipeline: true } };
});

const gallery = "gallery-lightbox";
const booking = "calcom-booking";
const prompt = "Bygg en startsida med klickbara bilder i ett galleri och bokning.";
const picked = { ...DEFAULT_INIT_BUILD_CHOICES, primaryDossierId: booking, dossierIds: [booking] };

function resolve(excludedDossierIds?: string[], lifecycleStage: "design" | "integrations" = "design") {
  const choices = { ...picked, ...(excludedDossierIds && { excludedDossierIds }) };
  const { initBuildChoices } = parseChatRequestMeta(buildInitBuildChoicesMeta(choices));
  return resolveOrchestrationBase({
    prompt, rawPrompt: prompt, generationMode: "init", buildIntent: "website",
    scaffoldMode: "off", embeddingScaffoldMatch: false, initBuildChoices,
    lifecycleStage, brief: {
      requestedCapabilities: [gallery, "booking"],
      pages: [{ path: "/", sections: [{ type: "hero" }, { type: "gallery" }] }, { name: "Galleri" }, { path: "/contact" }],
    },
    requestedDossierCapabilities: detectFollowUpCapabilities(prompt, { mode: "init" }).capabilityIds,
  }, { includeRemoteUiRecipes: false });
}

describe("guided init dossier exclusions", () => {
  it("honors an explicit deselection over a positive original prompt and deep brief", async () => {
    const before = await resolve();
    const after = await resolve([gallery]);
    expect(before.dossierSelection?.byCapability[gallery]).toEqual([gallery]);
    expect(after.dossierSelection?.byCapability[gallery]).toBeUndefined();
    expect(after.effectiveBrief?.requestedCapabilities).toEqual(["booking"]);
    // The first build is one page (ägarbeslut 2026-12-10): the kept contact page
    // is a suggestion and a home page section; the deselected gallery is neither.
    expect(after.effectiveBrief?.pages).toEqual([{ path: "/", sections: [
      { type: "hero" },
      expect.objectContaining({ type: "custom", heading: "Kontakt" }),
    ] }]);
    expect(before.routePlan.suggestedPages?.map(({ path }) => path)).toContain("/galleri");
    expect(after.routePlan.routes.map((route) => route.path)).toEqual(["/"]);
    expect(after.routePlan.suggestedPages?.map(({ path }) => path)).toEqual(["/contact"]);
    expect(after.buildSpec.initBuildChoices).toMatchObject({ dossierIds: [booking], excludedDossierIds: [gallery] });
    expect(renderGenerationProfileBlock(after.buildSpec).join("\n")).toContain(gallery);
    expect(after.dossierSelection?.byCapability.booking).toEqual([booking]);
  });

  it("drops dedicated cached booking and gallery pages while preserving independent page content", async () => {
    const embed = { type: "custom", heading: "Boka tid", bullets: ["Välj tid i Cal.com-kalendern"] };
    const photoGrid = { type: "gallery", heading: "Bildgalleri" };
    const contact = { type: "contact", heading: "Ring oss", bullets: ["Ring receptionen om din bokning"] };
    const story = { type: "about", heading: "Berättelsen bakom projektet" };
    const pages = [
      { path: "/", name: "Hem" },
      { path: "/boka-tid", name: "Boka tid", purpose: "Boka tid via Cal.com", sections: [embed] },
      { path: "/bildgalleri", name: "Bildgalleri", purpose: "Se vårt galleri", sections: [photoGrid] },
      { path: "/portfolio", name: "Portfolio", sections: [story, photoGrid] },
      { path: "/kontakt", name: "Kontakt", sections: [contact, embed] },
    ];
    // Section scoping across several pages: a chosen count of four keeps the
    // per-round ceiling instead of the first build's default of one page.
    const run = (excludedDossierIds?: string[], sourcePages = pages) => resolveOrchestrationBase({
      prompt: "Visa öppettiderna.", generationMode: "init", buildIntent: "website", scaffoldMode: "off", pageCountHint: 4,
      embeddingScaffoldMatch: false, initBuildChoices: excludedDossierIds ? { excludedDossierIds } : undefined,
      brief: { pages: sourcePages },
    }, { includeRemoteUiRecipes: false });
    const scoped = await run([booking, gallery]);
    expect(scoped.routePlan.routes.map(({ path }) => path)).toEqual(["/", "/portfolio", "/kontakt"]);
    expect(scoped.effectiveBrief?.pages).toEqual([pages[0], { ...pages[3], sections: [story] }, { ...pages[4], sections: [contact] }]);
    const legacy = await run();
    expect(legacy.effectiveBrief?.pages).toEqual(pages);
    const mixedPage = { ...pages[1], purpose: "Bokning och kontakt", sections: [contact, embed] };
    const bookingOnly = { ...pages[1], path: "/kundtider", sections: [embed, { type: "footer", heading: "Sidfot" }] };
    const mixed = await run([booking], [pages[0], mixedPage, bookingOnly]);
    expect(mixed.effectiveBrief?.pages).toEqual([pages[0], { ...mixedPage, name: "Ring oss", sections: [contact] }]);
    expect(mixed.routePlan.routes.map(({ path, name }) => [path, name])).toEqual([["/", "Hem"], ["/boka-tid", "Ring oss"]]);
    const allowed = await run(undefined, [pages[0], mixedPage, bookingOnly]);
    expect(allowed.effectiveBrief?.pages).toEqual([pages[0], mixedPage, bookingOnly]);
  });

  it("keeps a removed feature-only custom route out of the plan even when the original prompt names it", async () => {
    const grid = { type: "gallery", heading: "Bildgalleri" };
    const pages = [
      { path: "/", name: "Hem", sections: [grid] },
      { path: "/ljusarkiv", name: "Ljusarkiv", purpose: "Klickbara bilder i en lightbox", sections: [grid] },
      { path: "/fotogalleri", name: "Fotogalleri", sections: [grid, { type: "footer", heading: "Sidfot" }] },
      { path: "/praktiskt", purpose: "Adress och öppettider" },
      { path: "/besok", purpose: "Vägbeskrivning till ateljén", sections: [grid] },
    ];
    const namedPrompt = 'Skapa en sida kallad "Ljusarkiv".';
    expect(buildRoutePlan({ prompt: namedPrompt, buildIntent: "website", generationMode: "init", resolvedScaffold: null })
      .routes.map(({ path }) => path)).toContain("/ljusarkiv");
    const base = await resolveOrchestrationBase({
      prompt: namedPrompt, generationMode: "init", buildIntent: "website",
      scaffoldMode: "off", embeddingScaffoldMatch: false, initBuildChoices: { excludedDossierIds: [gallery] },
      brief: { pages },
    }, { includeRemoteUiRecipes: false });
    expect(base.effectiveBrief?.pages).toEqual([
      { ...pages[0], sections: [] }, pages[3], { ...pages[4], sections: [] },
    ]);
    expect(base.routePlan.routes.map(({ path }) => path)).toEqual(["/", "/praktiskt", "/besok"]);
  });

  it("separates excluded choices in the brief and chat keys without changing legacy defaults", () => {
    const without = briefBuildChoicesFromMeta(buildInitBuildChoicesMeta(picked));
    const withExclusion = briefBuildChoicesFromMeta(buildInitBuildChoicesMeta({ ...picked, excludedDossierIds: [gallery] }));
    expect(briefBuildChoicesCacheExtras(withExclusion)).toMatchObject({ excludedDossierIds: gallery });
    expect(briefBuildChoicesCacheExtras(without)).not.toHaveProperty("excludedDossierIds");
    expect(formatBriefBuildChoicesForPrompt(withExclusion)).toContain("deselected");
    expect(formatBriefBuildChoicesForPrompt(without)).not.toContain("deselected");
    const key = (fields: { excludedDossierIds?: string[] }) => buildCreateChatKey(prompt, {}, "model", false, undefined, fields);
    expect(key(withExclusion)).not.toEqual(key(without));
    expect(key({ excludedDossierIds: [] })).toEqual(key({}));
  });

  it("leaves F3 and sibling providers available", async () => {
    const f3 = await resolve([gallery], "integrations");
    expect(f3.dossierSelection?.byCapability[gallery]).toEqual([gallery]);
    expect(renderGenerationProfileBlock(f3.buildSpec).join("\n")).not.toContain("deselected");
    const excluded = resolveInitDossierExclusions({ excludedDossierIds: ["supabase-auth"] });
    expect(excluded.capabilities).not.toContain("auth");
    expect(excluded.excludesIntegration("auth", "supabase")).toBe(true);
    expect(excluded.excludesIntegration("auth", "clerk")).toBe(false);
    expect(excluded.excludesIntegration("database", "supabase")).toBe(false);
    const providerPrompt = "Use Supabase Auth for login and Supabase as database";
    const contracts = inferPreGenerationContracts({
      prompt: providerPrompt, buildIntent: "app", capabilities: inferCapabilities(providerPrompt),
    });
    expect(contracts.contracts.authProvider).toBeTruthy();
    const filtered = filterRemovedCapabilitiesFromContracts(contracts, [], excluded.excludesIntegration);
    expect(filtered.contracts.authProvider).toBeUndefined();
    expect(filtered.contracts.databaseProvider).toBeTruthy();
    expect(filtered.contracts.integrations.some((item) => item.kind === "database")).toBe(true);
    const siblings = selectDossiersForRequest({ requestedCapabilities: ["auth"], excludedDossierIds: excluded.ids,
      promptText: "Supabase auth", pinnedDossierIds: ["clerk-auth"] });
    expect(siblings.byCapability.auth).toEqual(["clerk-auth"]);
  });

  it("accepts deselections on the saved guided order and clears a stale exclusion upon reselection", () => {
    const saved = guidedBuildChoicesSchema.parse({ ...picked, excludedDossierIds: [gallery, gallery, booking] });
    expect(saved.excludedDossierIds).toEqual([gallery]);
    const reselected = guidedBuildChoicesSchema.parse({ ...saved, dossierIds: [booking, gallery] });
    expect(reselected.excludedDossierIds).toBeUndefined();
    const raw = { dossierIds: [gallery, booking] };
    const restored = restoreGuidedInit(saved, raw, parseChatRequestMeta(raw), undefined);
    expect(restored.parsedMeta.initBuildChoices?.excludedDossierIds).toBeUndefined();
    const later = { excludedDossierIds: [gallery] };
    const deselected = restoreGuidedInit(reselected, later, parseChatRequestMeta(later), undefined);
    expect(deselected.parsedMeta.initBuildChoices).toMatchObject({ dossierIds: [booking], excludedDossierIds: [gallery] });
  });
});
