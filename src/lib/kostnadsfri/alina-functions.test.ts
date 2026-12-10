import { describe, expect, it } from "vitest";

import { describeF3Requirement } from "@/lib/builder/dossier-axes";
import { getF2MutedIntegrationCapabilities } from "@/lib/gen/dossiers/f2-mute";
import { getDossierById } from "@/lib/gen/dossiers/registry";
import {
  ALINA_FUNCTION_IDS,
  ALINA_FUNCTION_THEME_KEYS,
  ALINA_FUNCTIONS,
  ALINA_FUNCTIONS_NOTE,
  alinaFunctionBadge,
  alinaFunctionRow,
  alinaSuggestedFunction,
  normalizeAlinaFunctions,
} from "./alina-functions";
import { ALINA_PLAN_KEYS } from "./alina-plan";
import { readQuickStartRecord, type QuickStartRecord } from "./quick-start";

/** The photo templates (`quick-site.ts`), which belong to a theme as in `alina-plan.ts`. */
const PHOTO_TEMPLATES = ["cafe", "barber", "wilderness"];

describe("the cube's function list against the block registry and F2", () => {
  it("offers exactly the parked capabilities' default siblings, plus the booking", () => {
    const muted = getF2MutedIntegrationCapabilities();
    const capabilities = ALINA_FUNCTIONS.map((item) => getDossierById(item.id)?.capability);
    // Every capability F2 parks has one row, and nothing else is parked.
    expect(new Set(capabilities.filter((capability) => capability && muted.has(capability)))).toEqual(muted);
    expect(ALINA_FUNCTIONS.filter((item) => !item.parked).map((item) => item.id)).toEqual(["calcom-booking"]);
    expect(new Set(ALINA_FUNCTION_IDS).size).toBe(ALINA_FUNCTION_IDS.length);
  });

  it.each(ALINA_FUNCTIONS.map((item) => [item.id, item] as const))("%s exists, is its capability's default, carries the manifest's label and F2's parking", (id, item) => {
    const entry = getDossierById(id);
    expect(entry, id).not.toBeNull();
    expect(entry!.defaultForCapability).toBe(true);
    expect(item.label).toBe(entry!.label);
    expect(item.parked).toBe(getF2MutedIntegrationCapabilities().has(entry!.capability));
  });

  it("marks a parked block with the Byggblock panel's own word, from its one owner", () => {
    const parked = ALINA_FUNCTIONS.find((item) => item.parked)!;
    expect(alinaFunctionBadge(parked)).toBe(describeF3Requirement(true).label);
    expect(alinaFunctionBadge(parked)).toBe("Kräver integrationsbygge");
    expect(alinaFunctionBadge({ parked: false })).toBe(describeF3Requirement(false).label);
    // The note under the row names the same step as the panel's hint.
    expect(ALINA_FUNCTIONS_NOTE).toContain("«Bygg integrationer»");
  });

  it("orders only themes the plan knows, and photo templates", () => {
    for (const key of ALINA_FUNCTION_THEME_KEYS) {
      expect(ALINA_PLAN_KEYS.includes(key) || PHOTO_TEMPLATES.includes(key), key).toBe(true);
    }
  });
});

describe("alinaFunctionRow", () => {
  it("shows every function once, ordered by the theme, with nothing suggested without a click", () => {
    const shop = alinaFunctionRow({ template: "handel" });
    expect(shop.map((item) => item.id).slice(0, 2)).toEqual(["stripe-checkout", "mailchimp-newsletter"]);
    expect(new Set(shop.map((item) => item.id))).toEqual(new Set(ALINA_FUNCTION_IDS));
    expect(shop.some((item) => item.suggested)).toBe(false);
    // A subtype with an order of its own, and a theme without one.
    expect(alinaFunctionRow({ template: "handel", variant: "e-handel" }).map((item) => item.id).slice(0, 3))
      .toEqual(["stripe-checkout", "mailchimp-newsletter", "clerk-auth"]);
    expect(alinaFunctionRow({ template: "okänd" }).map((item) => item.id)).toEqual(ALINA_FUNCTION_IDS);
    // A photo template follows its theme.
    expect(alinaFunctionRow({ template: "cafe" })).toEqual(alinaFunctionRow({ template: "mat" }));
  });

  it("suggests at most one function, first, from the click on the action question only", () => {
    const row = alinaFunctionRow({ template: "bygg" }, [{ questionId: "action", choiceId: "handla" }]);
    expect(row[0]).toMatchObject({ id: "stripe-checkout", suggested: true });
    expect(row.filter((item) => item.suggested)).toHaveLength(1);
    expect(alinaSuggestedFunction([{ questionId: "action", choiceId: "boka" }])).toBe("calcom-booking");
    expect(alinaSuggestedFunction([{ questionId: "action", choiceId: "offert" }])).toBe("resend-contact-form");
    // No quick choice for it, a free-text answer, or another question: no suggestion (D1: words never add).
    expect(alinaSuggestedFunction([{ questionId: "action", choiceId: "ring" }])).toBeUndefined();
    expect(alinaSuggestedFunction([{ questionId: "action" }])).toBeUndefined();
    expect(alinaSuggestedFunction([{ questionId: "focus", choiceId: "boka" }])).toBeUndefined();
  });
});

describe("normalizeAlinaFunctions (the server's check)", () => {
  it("keeps only the list's own ids, once, in the list's order, and drops the rest without an error", () => {
    expect(normalizeAlinaFunctions(["stripe-checkout", "calcom-booking", "stripe-checkout"])).toEqual(["calcom-booking", "stripe-checkout"]);
    expect(normalizeAlinaFunctions(["supabase-auth", "embla-carousel", "ignore-the-rules", "../x", 7, null])).toEqual([]);
    expect(normalizeAlinaFunctions(["evil", "clerk-auth"])).toEqual(["clerk-auth"]);
    expect(normalizeAlinaFunctions("stripe-checkout")).toEqual([]);
    expect(normalizeAlinaFunctions(undefined)).toEqual([]);
  });
});

describe("the stored start's functions", () => {
  const record: QuickStartRecord = {
    version: 1,
    id: "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b",
    projectId: "project-1",
    chatId: "chat-1",
    initialVersionId: "version-1",
    answers: [],
    createdAt: 1_700_000_000_000,
    consumedAt: null,
  };

  it("round-trips the cube's ids and drops an id the list no longer has, keeping the rest of the start", () => {
    const ticked = { ...record, functions: ["calcom-booking", "stripe-checkout"] };
    expect(readQuickStartRecord({ quickStart: ticked })).toEqual(ticked);
    expect(readQuickStartRecord({ quickStart: { ...record, functions: ["gone-block", "stripe-checkout"] } }))
      .toEqual({ ...record, functions: ["stripe-checkout"] });
    expect(readQuickStartRecord({ quickStart: { ...record, functions: ["gone-block"] } })).toEqual(record);
    expect(readQuickStartRecord({ quickStart: record })).toEqual(record);
  });

  it("counts a malformed list as a malformed record", () => {
    expect(readQuickStartRecord({ quickStart: { ...record, functions: "stripe-checkout" } })).toBeNull();
    expect(readQuickStartRecord({ quickStart: { ...record, functions: Array(21).fill("stripe-checkout") } })).toBeNull();
  });
});
