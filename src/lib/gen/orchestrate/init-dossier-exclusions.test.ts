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
    expect(after.effectiveBrief?.pages).toEqual([{ path: "/", sections: [{ type: "hero" }] }, { path: "/contact" }]);
    expect(before.routePlan.routes.map((route) => route.path)).toContain("/galleri");
    expect(after.routePlan.routes.map((route) => route.path)).toEqual(["/", "/contact"]);
    expect(after.buildSpec.initBuildChoices).toMatchObject({ dossierIds: [booking], excludedDossierIds: [gallery] });
    expect(renderGenerationProfileBlock(after.buildSpec).join("\n")).toContain(gallery);
    expect(after.dossierSelection?.byCapability.booking).toEqual([booking]);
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
