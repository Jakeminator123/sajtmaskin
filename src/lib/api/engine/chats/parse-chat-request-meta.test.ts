import { describe, expect, it } from "vitest";
import { parseChatRequestMeta } from "./parse-chat-request-meta";
import { orchestratePromptMessage } from "@/lib/builder/prompt-orchestration";
import { ORCHESTRATION_SOFT_TARGET_APP_CHARS } from "@/lib/builder/prompt-limits";

describe("effective request build intent before briefing and generation", () => {
  it("binds an explicit build or a valid legacy agent order while leaving an unmarked request unclassified", () => {
    const buildOrder = {
      originalCustomerPrompt: "Vad gick snett?",
      agentCustomerTurnId: "customer",
      agentActionId: "action",
    };
    expect(parseChatRequestMeta({ engineOperation: "build" }).engineOperation).toBe("build");
    expect(parseChatRequestMeta({ buildOrder }).engineOperation).toBe("build");
    expect(parseChatRequestMeta({ buildOrder, planMode: true }).engineOperation).toBeUndefined();
    expect(parseChatRequestMeta({ buildOrder: {} }).engineOperation).toBeUndefined();
    expect(parseChatRequestMeta({}).engineOperation).toBeUndefined();
  });

  // Leverans 4 §4 (PR I): the route answers 422 on `buildOrderRejection`; nothing is cut.
  it("reports an agent order over a cap as a rejection, never as a cut order", () => {
    const base = { originalCustomerPrompt: "Tre block", agentCustomerTurnId: "customer", agentActionId: "action" };
    const parsed = parseChatRequestMeta({
      buildOrder: { ...base, references: { components: ["@shadcn/a", "@shadcn/b", "@shadcn/c"], capabilities: ["a1", "b1", "c1", "d1", "e1", "f1", "g1"] } },
    });
    expect(parsed.buildOrderRejection).toEqual({ reason: "agent_order_capacity", overflow: { components: 3, capabilities: 7 } });
    expect(parsed.buildOrder).toBeUndefined();
    expect(parsed.originalCustomerPrompt).toBeUndefined();
    const atCap = parseChatRequestMeta({ buildOrder: { ...base, references: { components: ["@shadcn/a", "@shadcn/b"] } } });
    expect(atCap.buildOrderRejection).toBeUndefined();
    expect(atCap.buildOrder?.references).toEqual({ components: ["@shadcn/a", "@shadcn/b"] });
  });

  it.each(["dashboard", "app-shell"])(
    "manual %s reaches early prompt strategy as app",
    (scaffoldId) => {
      const parsed = parseChatRequestMeta({
        buildMethod: " FREEFORM ",
        buildIntent: " WEBSITE ",
        buildIntentExplicit: true,
        scaffoldMode: "manual",
        scaffoldId,
      });
      expect(parsed.buildMethod).toBe("freeform");
      expect(parsed.buildIntent).toBe("app");
      expect(parsed.buildIntentExplicit).toBe(true);
      const prompt = orchestratePromptMessage({
        message: "Bygg en intern arbetsyta",
        buildMethod: parsed.buildMethod,
        buildIntent: parsed.buildIntent,
        isFirstPrompt: true,
        attachmentsCount: 0,
      });
      expect(prompt.strategyMeta.budgetTarget).toBe(ORCHESTRATION_SOFT_TARGET_APP_CHARS);
    },
  );

  it.each([
    ["category", "template"],
    ["audit", "website"],
    ["kostnadsfri", "website"],
  ])(
    "%s retains its existing method override even with manual dashboard",
    (buildMethod, expected) => {
      expect(
        parseChatRequestMeta({
          buildMethod,
          buildIntent: "app",
          scaffoldMode: "manual",
          scaffoldId: "dashboard",
        }).buildIntent,
      ).toBe(expected);
    },
  );

  it.each([
    { scaffoldMode: "auto", scaffoldId: "dashboard" },
    { scaffoldMode: "off", scaffoldId: "app-shell" },
    { scaffoldMode: "manual", scaffoldId: "projekt-bas-app" },
    { scaffoldMode: "manual", scaffoldId: "landing-page" },
  ])("does not promote website for $scaffoldMode/$scaffoldId", (selection) => {
    expect(
      parseChatRequestMeta({ buildIntent: "website", buildMethod: "freeform", ...selection })
        .buildIntent,
    ).toBe("website");
  });

  it("keeps default and unrelated metadata boundaries intact", () => {
    const parsed = parseChatRequestMeta({
      buildIntent: "bogus",
      buildMethod: "fritext",
      lifecycleStage: "integrations",
      parentVersionId: " parent ",
      promptHandoffId: " handoff ",
      promptSourcePreservePayload: true,
    });
    expect(parsed.buildIntent).toBe("website");
    expect(parsed.buildMethod).toBeNull();
    expect(parsed.lifecycleStage).toBe("integrations");
    expect(parsed.parentVersionId).toBe("parent");
    expect(parsed.promptHandoffId).toBe("handoff");
    expect(parsed.promptSourcePreservePayload).toBe(true);
  });
});

describe("server-only campaign fields in request meta (SKISSGOLV, M27)", () => {
  it("never takes the campaign's first-build flag, the draft's lead or the page topics from the client", () => {
    const parsed = parseChatRequestMeta({
      buildIntent: "website",
      engineOperation: "build",
      campaignFirstBuild: true,
      campaignDraftLead: { image: null },
      pageTopics: [{ path: "/tjanster", name: "Tjänster", summary: "x", anchor: "tjanster" }],
    });
    expect(parsed.engineOperation).toBe("build");
    // Only the campaign's first-build phase sets these, on the server.
    expect("campaignFirstBuild" in parsed).toBe(false);
    expect("campaignDraftLead" in parsed).toBe(false);
    expect("pageTopics" in parsed).toBe(false);
  });
});

describe("a start from a confirmed revision (L2 PR C)", () => {
  it("reads the revision, and nothing from a malformed or absent one", () => {
    expect(parseChatRequestMeta({ preparation: { revision: 4 } }).preparation).toEqual({ revision: 4 });
    for (const preparation of [undefined, null, {}, { revision: 0 }, { revision: 2.5 }, { revision: "4" }]) {
      expect("preparation" in parseChatRequestMeta({ preparation }), JSON.stringify(preparation)).toBe(false);
    }
    expect("preparation" in parseChatRequestMeta({ engineOperation: "build" })).toBe(false);
  });
});

describe("legacy palette payload in request meta", () => {
  it("ignores meta.palette from older clients instead of failing or exposing it", () => {
    const parsed = parseChatRequestMeta({
      buildIntent: "website",
      palette: { selections: [{ id: "dialog", label: "Dialog", source: "shadcn-component" }] },
    });
    expect(parsed.buildIntent).toBe("website");
    expect("palette" in parsed).toBe(false);
  });
});
