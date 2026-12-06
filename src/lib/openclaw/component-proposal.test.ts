import { describe, expect, it, vi } from "vitest";
import {
  acceptedRegistryReferenceSchema,
  COMPONENT_CUSTOMIZATION_MAX_CHARS,
  componentProposalSchema,
  effectiveInstallMode,
  normalizeComponentCustomization,
  parseProposeComponentsAction,
  registryReferenceCustomerOrder,
} from "./component-proposal";
import {
  resolveComponentProposal,
  type ComponentCatalog,
  type ComponentCatalogItem,
} from "./component-proposal.server";
import { verifyRegistryAdviceReceipt } from "./registry-advice-receipt.server";
import { acceptedRegistryChoiceSchema, registryChoiceCustomerOrder } from "./registry-choice";
import { hasVerifiedRegistryChoice } from "./registry-choice.server";
import { parseOpenClawMessage } from "./text-field-actions";

const KEY = "test-signing-key";
const VERSION = { id: "version_1", filesRevision: "a".repeat(32) };

function catalogOf(items: ComponentCatalogItem[], search: ComponentCatalogItem[] = []): ComponentCatalog {
  return {
    read: vi.fn(async (id: string) => items.find((item) => item.id === id) ?? null),
    search: vi.fn(async () => search),
  };
}

const OWN_PRICING: ComponentCatalogItem = { id: "@sajtmaskin/pricing-section", title: "Pricing Section" };
const PRO_PRICING: ComponentCatalogItem = {
  id: "@shadcnblocks/pricing3", title: "Pricing 3", description: "Three tiers", imageUrl: "https://img.test/pricing3.png",
};

function resolve(overrides: Partial<Parameters<typeof resolveComponentProposal>[0]> = {}) {
  const action = parseProposeComponentsAction({
    type: "propose_components", need: "En prislista med tre nivåer", section: "Priser",
  })!;
  return resolveComponentProposal({
    chatId: "chat_1",
    proposalId: "assistant_1",
    version: VERSION,
    action,
    customerRequest: "Kan du visa några sätt att visa våra priser?",
    catalog: catalogOf([OWN_PRICING], [PRO_PRICING]),
    signingKey: KEY,
    verifiedInstallAvailable: true,
    ...overrides,
  });
}

describe("propose_components action", () => {
  it("parses a complete block and keeps the customer's need", () => {
    const action = parseProposeComponentsAction({
      type: "propose_components",
      need: "  Meny med sex rätter  ",
      section: "Meny",
      route: "/meny",
      placement: { mode: "replace", anchor: "Meny" },
      candidates: [{ id: "@sajtmaskin/restaurant-menu-list", reason: "Tydlig på mobil" }],
      queries: ["restaurant menu", "restaurant menu"],
    });
    expect(action).toEqual({
      type: "propose_components",
      need: "Meny med sex rätter",
      section: "Meny",
      route: "/meny",
      placement: { mode: "replace", anchor: "Meny" },
      candidates: [{ id: "@sajtmaskin/restaurant-menu-list", reason: "Tydlig på mobil" }],
      queries: ["restaurant menu"],
    });
  });

  it("drops what it cannot trust instead of rejecting the whole proposal", () => {
    const action = parseProposeComponentsAction({
      type: "propose_components",
      need: "Omdömen från kunder",
      section: "Kundröster",
      route: "../etc/passwd",
      placement: { mode: "somewhere" },
      label: "okänd nyckel",
      candidates: [
        { id: "@evil/block" },
        { id: "@shadcnblocks/testimonial4" },
        { id: "@shadcnblocks/testimonial4" },
        "not-an-object",
      ],
      queries: ["x", 42, "testimonials grid"],
    });
    expect(action).toMatchObject({
      section: "Annat",
      route: "/",
      candidates: [{ id: "@shadcnblocks/testimonial4" }],
      queries: ["testimonials grid"],
    });
    expect(action?.placement).toBeUndefined();
  });

  it("requires the need in plain words", () => {
    expect(parseProposeComponentsAction({ type: "propose_components", section: "Hero" })).toBeNull();
    expect(parseProposeComponentsAction({ type: "propose_components", need: "x", section: "Hero" })).toBeNull();
  });

  it("is read from an agent reply and a malformed block gives a Swedish reason", () => {
    const ok = parseOpenClawMessage(
      'Jag tar fram några alternativ.\n<openclaw-action>{"type":"propose_components","need":"En FAQ","section":"FAQ"}</openclaw-action>',
    );
    expect(ok.visibleContent).toBe("Jag tar fram några alternativ.");
    expect(ok.action).toMatchObject({ type: "propose_components", section: "FAQ", route: "/" });

    const bad = parseOpenClawMessage('<openclaw-action>{"type":"propose_components"}</openclaw-action>');
    expect(bad.action).toBeNull();
    expect(bad.actionError).toMatch(/Komponentförslaget/u);
  });
});

describe("resolveComponentProposal", () => {
  it("keeps the agent's reasoned choices without filling the proposal with unrelated defaults", async () => {
    const action = parseProposeComponentsAction({
      type: "propose_components", need: "Prislista", section: "Priser",
      candidates: [{ id: "@shadcnblocks/pricing3", reason: "Tre nivåer sida vid sida" }],
    })!;
    const tailark: ComponentCatalogItem = { id: "@tailark-oss/pricing-1", title: "Pricing one" };
    const catalog = catalogOf([OWN_PRICING, PRO_PRICING], [PRO_PRICING, tailark]);
    const result = await resolve({ action, catalog });
    expect(catalog.search).not.toHaveBeenCalled();
    expect(result.ok && result.proposal.items.map((item) => item.id)).toEqual([
      "@shadcnblocks/pricing3",
    ]);
    expect(result.ok && result.proposal.items[0]).toMatchObject({
      reason: "Tre nivåer sida vid sida",
      installMode: "reference",
      preview: { kind: "image", url: "https://img.test/pricing3.png" },
    });
  });

  it("returns no match when none of the named choices can be read", async () => {
    const action = parseProposeComponentsAction({
      type: "propose_components", need: "Prislista", section: "Priser", candidates: [{ id: PRO_PRICING.id }],
    })!;
    const catalog = catalogOf([OWN_PRICING], [OWN_PRICING]);
    expect(await resolve({ action, catalog })).toEqual({ ok: false, reason: "no_match" });
    expect(catalog.search).not.toHaveBeenCalled();
  });

  it("marks an own block as a verified installation with a live preview frame", async () => {
    const result = await resolve();
    if (!result.ok) throw new Error("expected a proposal");
    const own = result.proposal.items.find((item) => item.id === OWN_PRICING.id);
    expect(own).toMatchObject({
      installMode: "verified",
      preview: { kind: "frame", url: "/registry-preview/pricing-section" },
    });
    expect(own?.sourceRevision).toMatch(/^[a-f0-9]{64}$/u);
    expect(componentProposalSchema.safeParse(result.proposal).success).toBe(true);
  });

  it("signs a receipt that the existing verified build lane accepts, and only for this chat", async () => {
    const customerRequest = "Kan du visa några sätt att visa våra priser?";
    const result = await resolve({ customerRequest });
    if (!result.ok || !result.proposal.receipt) throw new Error("expected a signed proposal");
    const { proposal } = result;
    const own = proposal.items.find((item) => item.installMode === "verified")!;
    const registryChoice = acceptedRegistryChoiceSchema.parse({
      versionId: proposal.versionId,
      filesRevision: proposal.filesRevision,
      planRevision: "b".repeat(64),
      itemId: own.id,
      route: proposal.route,
      section: "Priser",
      sourceRevision: own.sourceRevision,
    });
    const order = {
      originalCustomerPrompt: registryChoiceCustomerOrder(registryChoice),
      agentCustomerTurnId: "turn_1",
      agentActionId: proposal.proposalId,
      registryChoice,
      registryAdviceReceipt: proposal.receipt,
      registryCustomerRequest: customerRequest,
    };
    expect(hasVerifiedRegistryChoice("chat_1", order, KEY)).toBe(true);
    expect(hasVerifiedRegistryChoice("chat_2", order, KEY)).toBe(false);
    expect(hasVerifiedRegistryChoice("chat_1", { ...order, registryCustomerRequest: "Något annat" }, KEY)).toBe(false);
    const { receipt } = proposal;
    if (!receipt) throw new Error("Förslaget saknar kvitto.");
    expect(verifyRegistryAdviceReceipt(
      { ...receipt, itemIds: [...receipt.itemIds, "@shadcn/login-01"] },
      { chatId: "chat_1", assistantMessageId: proposal.proposalId }, KEY,
    )).toBe(false);
  });

  it("offers only the reference path when nothing can be signed or installed exactly", async () => {
    for (const overrides of [
      { signingKey: "" },
      { verifiedInstallAvailable: false },
      { version: { id: "version_1", filesRevision: null } },
    ]) {
      const result = await resolve(overrides);
      if (!result.ok) throw new Error("expected a proposal");
      expect(result.proposal.items.every((item) => item.installMode === "reference")).toBe(true);
      expect(result.proposal.items.every((item) => item.sourceRevision === undefined)).toBe(true);
    }
    const unsigned = await resolve({ signingKey: "" });
    expect(unsigned.ok && unsigned.proposal.receipt).toBeUndefined();
  });

  it("caps the proposal at four unique items and survives a failing catalog", async () => {
    const many = Array.from({ length: 9 }, (_, index) => ({ id: `@shadcnblocks/pricing${index}`, title: `Pricing ${index}` }));
    const result = await resolve({ catalog: catalogOf([], [...many, many[0]]) });
    expect(result.ok && result.proposal.items).toHaveLength(4);

    const broken: ComponentCatalog = {
      read: async () => { throw new Error("registry down"); },
      search: async () => { throw new Error("registry down"); },
    };
    expect(await resolve({ catalog: broken })).toEqual({ ok: false, reason: "no_match" });
  });

  it("binds placement and route into the signature", async () => {
    const base = parseProposeComponentsAction({ type: "propose_components", need: "Prislista", section: "Priser" })!;
    const first = await resolve({ action: base });
    const moved = await resolve({ action: { ...base, route: "/priser" } });
    if (!first.ok || !moved.ok) throw new Error("expected proposals");
    expect(first.proposal.receipt?.signature).not.toBe(moved.proposal.receipt?.signature);
  });
});

describe("reference order text", () => {
  it("names the block, the page and the placement", () => {
    expect(registryReferenceCustomerOrder({
      itemId: "@shadcnblocks/pricing3", title: "Pricing 3", section: "Priser", route: "/priser",
      placement: { mode: "after", anchor: "Tjänster" },
    })).toBe(
      'Lägg in blocket "Pricing 3" som priser på /priser, direkt efter sektionen ”Tjänster”. ' +
      "Använd blocket som förlaga: behåll sajtens typografi, palett och befintliga fakta, och lämna resten av sidan orörd.",
    );
  });
});

describe("customization", () => {
  it("flattens the agent's draft to one line the order text can quote", async () => {
    const action = parseProposeComponentsAction({
      type: "propose_components", need: "En graf", section: "Annat",
      customization: '  Tre staplar\n i "blått", gult och vitt  ',
    })!;
    const result = await resolve({ action });
    if (!result.ok) throw new Error("expected a proposal");
    expect(result.proposal.customization).toBe("Tre staplar i 'blått', gult och vitt");
    expect(componentProposalSchema.safeParse(result.proposal).success).toBe(true);
  });

  it.each([[""], ["   "], [7], [null], ["x".repeat(2_001)]])("leaves it out when the agent sent nothing usable (%#)", async (customization) => {
    const action = parseProposeComponentsAction({ type: "propose_components", need: "En graf", section: "Annat", customization })!;
    const result = await resolve({ action });
    if (!result.ok) throw new Error("expected a proposal");
    expect("customization" in result.proposal).toBe(false);
  });

  it("clips a long customization and never signs it: the customer may rewrite it before choosing", async () => {
    const base = parseProposeComponentsAction({ type: "propose_components", need: "Prislista", section: "Priser" })!;
    const plain = await resolve({ action: base });
    const customized = await resolve({ action: { ...base, customization: "y".repeat(900) } });
    if (!plain.ok || !customized.ok) throw new Error("expected proposals");
    expect(customized.proposal.customization).toHaveLength(COMPONENT_CUSTOMIZATION_MAX_CHARS);
    expect(customized.proposal.receipt?.signature).toBe(plain.proposal.receipt?.signature);
  });

  it("puts the customer's words in the reference order", () => {
    const reference = {
      itemId: "@shadcn/chart-bar-default", title: "Chart Bar Default", section: "Annat", route: "/",
      customization: "Tre staplar i blått, gult och vitt",
    } as const;
    expect(acceptedRegistryReferenceSchema.safeParse(reference).success).toBe(true);
    expect(registryReferenceCustomerOrder(reference)).toBe(
      'Lägg in blocket "Chart Bar Default" på /, där den passar bäst på sidan. ' +
      'Anpassa blocket så här: "Tre staplar i blått, gult och vitt". ' +
      "Använd blocket som förlaga: behåll sajtens typografi, palett och befintliga fakta, och lämna resten av sidan orörd.",
    );
  });

  it.each([['Bryt "citatet"'], ["två\nrader"], [" inledande blank"], [""], ["z".repeat(301)]])(
    "rejects an accepted reference whose customization is not normalized (%#)",
    (customization) => {
      expect(acceptedRegistryReferenceSchema.safeParse({
        itemId: "@shadcn/chart-bar-default", title: "Chart", section: "Annat", route: "/", customization,
      }).success).toBe(false);
      expect(normalizeComponentCustomization(customization) === customization).toBe(false);
    },
  );
});

describe("effectiveInstallMode", () => {
  const verified = { installMode: "verified" } as const;
  const replace = { placement: { mode: "replace" } } as const;

  it("keeps an exact installation only for an unnamed replacement the customer left as it was", () => {
    expect(effectiveInstallMode(verified, replace, undefined)).toBe("verified");
    expect(effectiveInstallMode(verified, replace, { placement: replace.placement })).toBe("verified");
    // Kunden valde själv "i stället för den befintliga sektionen".
    expect(effectiveInstallMode(verified, {}, { placement: { mode: "replace" } })).toBe("verified");
    expect(effectiveInstallMode(verified, { placement: { mode: "after", anchor: "Hero" } }, { placement: { mode: "replace" } }))
      .toBe("verified");
  });

  it("never turns an automatic placement into a section replacement", () => {
    // "Där den passar bäst" är inte en order om att ta bort något.
    expect(effectiveInstallMode(verified, {}, undefined)).toBe("reference");
    expect(effectiveInstallMode(verified, {}, { placement: undefined, customization: undefined })).toBe("reference");
    expect(effectiveInstallMode(verified, replace, { placement: undefined })).toBe("reference");
  });

  it("never replaces another section than the one the customer or the agent named", () => {
    // Den exakta installationen tar inte emot något sektionsnamn; den byter ut
    // sidans motsvarande sektion, som kan vara en annan än den namngivna.
    const named = { placement: { mode: "replace", anchor: "Priser" } } as const;
    expect(effectiveInstallMode(verified, named, undefined)).toBe("reference");
    expect(effectiveInstallMode(verified, named, { placement: named.placement })).toBe("reference");
    expect(effectiveInstallMode(verified, replace, { placement: { mode: "replace", anchor: "Omdömen" } })).toBe("reference");
  });

  it("never installs exactly where the block would be added, even when the placement is untouched", () => {
    for (const placement of [{ mode: "after", anchor: "Hero" }, { mode: "after" }, { mode: "top" }, { mode: "bottom" }] as const) {
      expect(effectiveInstallMode(verified, { placement }, undefined)).toBe("reference");
      expect(effectiveInstallMode(verified, { placement }, { placement })).toBe("reference");
    }
  });

  it("does not count the agent's untouched draft as the customer's change", () => {
    const drafted = { ...replace, customization: "Tre nivåer" } as const;
    expect(effectiveInstallMode(verified, drafted, undefined)).toBe("verified");
    expect(effectiveInstallMode(verified, drafted, { placement: replace.placement, customization: "Tre nivåer" })).toBe("verified");
    expect(effectiveInstallMode(verified, drafted, { placement: replace.placement, customization: "Fyra nivåer" })).toBe("reference");
    expect(effectiveInstallMode(verified, drafted, { placement: replace.placement, customization: undefined })).toBe("reference");
  });

  it("rebuilds an own block as a reference once it is customized, and never upgrades a reference", () => {
    expect(effectiveInstallMode(verified, replace, { placement: replace.placement, customization: "Tre nivåer" })).toBe("reference");
    expect(effectiveInstallMode({ installMode: "reference" }, replace, { placement: replace.placement })).toBe("reference");
  });
});

describe("proposal registry IDs", () => {
  it.each(["preview", "production"] as const)("uses the registries available in %s", async (environment) => {
    vi.stubEnv("VERCEL_ENV", environment);
    vi.resetModules();
    try {
      const { COMPONENT_PROPOSAL_NAMESPACES, componentIdSchema, componentNamespaceOf } =
        await import("./registry-item-id");
      const core = ["@sajtmaskin", "@shadcn", "@shadcnblocks", "@tailark-oss"];
      const previewOnly = ["@klarhimmel", "@weinc"];
      const allowed = environment === "preview" ? [...core, ...previewOnly] : core;
      expect(COMPONENT_PROPOSAL_NAMESPACES).toEqual(allowed.sort());
      for (const namespace of [...core, ...previewOnly, "@unknown"]) {
        const id = `${namespace}/hero`;
        expect(componentIdSchema.safeParse(id).success).toBe(allowed.includes(namespace));
        expect(componentNamespaceOf(id)).toBe(allowed.includes(namespace) ? namespace : null);
      }
      expect(componentIdSchema.safeParse(`@shadcn/${"a".repeat(201)}`).success).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
