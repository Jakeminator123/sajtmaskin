/**
 * PR-5 (plan docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord §4.2
 * rows 23–24, `integrationContracts = interpretation`): provider contracts and
 * the data mode come from the validated interpretation. No rule pattern runs
 * on the brief's prose; the customer's own no stays a stop-only safety net.
 */
import { describe, expect, it } from "vitest";
import { inferCapabilities, type InferredCapabilities } from "../capability-inference";
import {
  inferPreGenerationContracts,
  type ContractInterpretation,
} from "./pre-generation-contracts";

const none = (): ContractInterpretation => ({
  selected: [], removed: [], providers: [], vetoedProviders: [], namedProviders: [], dataMode: null,
});

const flags = (overrides: Partial<InferredCapabilities> = {}): InferredCapabilities => ({
  ...inferCapabilities(""),
  ...overrides,
});

const chosen = (ctx: ReturnType<typeof inferPreGenerationContracts>) =>
  ctx.contracts.integrations
    .filter(({ status }) => status === "chosen")
    .map(({ dossierCapability, providerKey }) => `${dossierCapability ?? "-"}:${providerKey}`)
    .sort();

describe("provider contracts from the interpretation", () => {
  it("F8: the chosen sibling replaces the project's provider and the vetoed one never returns", () => {
    const prompt = "Byt från Clerk till Supabase för inloggningen.";
    const ctx = inferPreGenerationContracts({
      prompt,
      buildIntent: "website",
      capabilities: flags({ needsAuth: true }),
      projectProviderEvidence: [{ kind: "auth", providerKey: "clerk", dossierCapability: "auth", packageRoot: "@clerk/nextjs" }],
      inheritedIntegrations: [{
        kind: "auth", providerKey: "clerk", dossierCapability: "auth", selectionSource: "explicit",
        provider: "Clerk", name: "Clerk", reason: "", status: "chosen", envVars: [],
      }],
      interpretation: {
        ...none(),
        selected: ["auth"],
        providers: [{ capability: "auth", providerKey: "supabase" }],
        vetoedProviders: [{ capability: "auth", providerKey: "clerk" }],
        namedProviders: ["Clerk", "Supabase"],
      },
    });
    expect(chosen(ctx)).toEqual(["auth:supabase"]);
    expect(ctx.contracts.integrations.some(({ providerKey }) => providerKey === "clerk")).toBe(false);
  });

  it("gives no payment contract for checkout words the interpretation did not select (N2, brief prose)", () => {
    const prompt = "Gå till kassan och betala i butiken, vi har ingen webbshop.";
    const brief = { mustHave: ["Stripe checkout för onlinebetalning"], oneSentencePitch: "Spara kunddata i en portal" };
    const ctx = inferPreGenerationContracts({
      prompt, buildIntent: "website", brief, capabilities: flags(), interpretation: none(),
    });
    expect(ctx.contracts.integrations).toEqual([]);
    expect(ctx.contracts.dataMode).toBe("none");
  });

  it("keeps a grounded named provider without a dossier under a selected capability (Swish)", () => {
    const ctx = inferPreGenerationContracts({
      prompt: "Kunderna ska kunna betala med Swish.",
      buildIntent: "website",
      capabilities: flags({ needsPayments: true }),
      interpretation: { ...none(), selected: ["payments"], namedProviders: ["Swish"] },
    });
    const payments = ctx.contracts.integrations.filter(({ dossierCapability }) => dossierCapability === "payments");
    expect(payments).toEqual([expect.objectContaining({ provider: "Swish", status: "unresolved" })]);
    expect(ctx.contracts.paymentProvider).toBeUndefined();
  });

  it("ignores a named provider when its capability is not selected", () => {
    const ctx = inferPreGenerationContracts({
      prompt: "Vi använde Stripe på förra sajten, nu ska vi bara visa menyn.",
      buildIntent: "website",
      capabilities: flags(),
      interpretation: { ...none(), namedProviders: ["Stripe"] },
    });
    expect(chosen(ctx)).toEqual([]);
  });

  it("keeps the customer's own no as a stop-only safety net (D3)", () => {
    const ctx = inferPreGenerationContracts({
      prompt: "Build login, but do not use Clerk",
      buildIntent: "website",
      capabilities: flags({ needsAuth: true }),
      interpretation: { ...none(), selected: ["auth"] },
    });
    expect(chosen(ctx)).toEqual([]);
    expect(ctx.contracts.integrations).toEqual([
      expect.objectContaining({ dossierCapability: "auth", status: "unresolved" }),
    ]);
  });

  it.each([
    ["a chosen provider dossier", { providers: [{ capability: "auth", providerKey: "clerk" }] }],
    ["a named reference", { namedProviders: ["Clerk"] }],
  ])("lets the customer's no stop %s (Codex P2 on #2073)", (_name, claimed) => {
    const ctx = inferPreGenerationContracts({
      prompt: "Build login, but do not use Clerk",
      buildIntent: "website",
      capabilities: flags({ needsAuth: true }),
      interpretation: { ...none(), selected: ["auth"], ...claimed },
    });
    expect(chosen(ctx)).toEqual([]);
    expect(ctx.contracts.integrations).toEqual([
      expect.objectContaining({ dossierCapability: "auth", status: "unresolved" }),
    ]);
    expect(ctx.contracts.envVars.some(({ key }) => key.includes("CLERK"))).toBe(false);
  });

  it("lets a negated reference stay negative even though its quote names it (Swish, inte Stripe)", () => {
    const ctx = inferPreGenerationContracts({
      prompt: "Kunderna ska betala med Swish, inte Stripe.",
      buildIntent: "website",
      capabilities: flags({ needsPayments: true }),
      interpretation: { ...none(), selected: ["payments"], namedProviders: ["Swish", "Stripe"] },
    });
    expect(ctx.contracts.integrations.some(({ providerKey }) => providerKey === "stripe")).toBe(false);
    expect(ctx.contracts.envVars.some(({ key }) => key.includes("STRIPE"))).toBe(false);
    expect(ctx.contracts.integrations).toContainEqual(expect.objectContaining({ provider: "Swish" }));
  });

  it("keeps a Supabase no scoped to its capability under a chosen provider", () => {
    const ctx = inferPreGenerationContracts({
      prompt: "Use Supabase for the database. Do not use Supabase auth.",
      buildIntent: "website",
      capabilities: flags({ needsAuth: true, needsDatabase: true }),
      interpretation: {
        ...none(),
        selected: ["auth", "database"],
        providers: [{ capability: "auth", providerKey: "supabase" }, { capability: "database", providerKey: "supabase" }],
        dataMode: "persisted",
      },
    });
    expect(chosen(ctx)).toEqual(["database:supabase"]);
  });
});

describe("dataMode from the interpretation", () => {
  it("reads persistence from the decision, not from words like portal or save", () => {
    const prompt = "Länka till vår portal på en annan sajt från menyn.";
    const keyword = inferPreGenerationContracts({ prompt, buildIntent: "website", capabilities: inferCapabilities(prompt) });
    const interpreted = inferPreGenerationContracts({
      prompt, buildIntent: "website", capabilities: flags(), interpretation: none(),
    });
    expect(keyword.contracts.dataMode).toBe("persisted");
    expect(interpreted.contracts.dataMode).toBe("none");
    expect(interpreted.contracts.integrations).toEqual([]);
  });

  it("gives the database default with a selected database", () => {
    const ctx = inferPreGenerationContracts({
      prompt: "Spara bokningarna i en databas.",
      buildIntent: "website",
      capabilities: flags({ needsDatabase: true }),
      interpretation: { ...none(), selected: ["database"], dataMode: "persisted" },
    });
    expect(ctx.contracts.dataMode).toBe("persisted");
    expect(chosen(ctx)).toEqual(["database:postgres"]);
  });

  it.each([
    ["an inherited database contract", {
      inheritedIntegrations: [{
        kind: "database" as const, providerKey: "postgres", dossierCapability: "database", selectionSource: "explicit" as const,
        provider: "Postgres", name: "Postgres", reason: "", status: "chosen" as const, envVars: [],
      }],
    }],
    ["the project's own database evidence", {
      projectProviderEvidence: [{ kind: "database" as const, providerKey: "postgres", dossierCapability: "database", packageRoot: "drizzle-orm" }],
    }],
  ])("keeps persisted on a neutral follow-up with %s, and a grounded removal still drops it", (_name, project) => {
    const run = (interpretation: ContractInterpretation, buildIntent: "website" | "app") =>
      inferPreGenerationContracts({
        prompt: "Gör rubriken större.", buildIntent, capabilities: flags(), interpretation, ...project,
      }).contracts.dataMode;
    expect(run(none(), "website")).toBe("persisted");
    expect(run({ ...none(), dataMode: "static" }, "app")).toBe("persisted");
    expect(run({ ...none(), removed: ["database"] }, "website")).toBe("none");
  });

  it("maps static and mocked, and falls back by build intent", () => {
    const run = (dataMode: ContractInterpretation["dataMode"], buildIntent: "website" | "app") =>
      inferPreGenerationContracts({
        prompt: "En enkel sajt.", buildIntent, capabilities: flags(), interpretation: { ...none(), dataMode },
      }).contracts.dataMode;
    expect(run("static", "app")).toBe("none");
    expect(run("mocked", "website")).toBe("mocked");
    expect(run(null, "app")).toBe("mocked");
    expect(run(null, "website")).toBe("none");
  });
});
