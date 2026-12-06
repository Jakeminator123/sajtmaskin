import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BusinessFactsInput } from "@/lib/projects/business-facts-schema";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError } }));

import { WIZARD_BUSINESS_FACTS_SAVE_FAILED, saveWizardBusinessFacts } from "./save-wizard-business-facts";

const FACTS: BusinessFactsInput = {
  hours: { mode: "unspecified", week: null },
  contact: { phone: "070-123 45 67", email: null, orgNumber: null, address: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("saveWizardBusinessFacts (H15)", () => {
  it("saves on the portal's Företagsuppgifter path for the new project", async () => {
    const fetchMock = vi.fn(async () => Response.json({ success: true, preferences: { business: { ...FACTS, lastSetAt: "x" } } }));
    vi.stubGlobal("fetch", fetchMock);

    await saveWizardBusinessFacts("proj_1", FACTS);

    expect(fetchMock).toHaveBeenCalledWith("/api/projects/proj_1/preferences", expect.objectContaining({
      method: "PATCH", body: JSON.stringify({ business: FACTS }),
    }));
    expect(toastError).not.toHaveBeenCalled();
  });

  it("sends nothing when the customer left every field empty", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await saveWizardBusinessFacts("proj_1", null);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["a server refusal", async () => Response.json({ success: false, error: "Project not found" }, { status: 404 })],
    ["a network error", async () => { throw new TypeError("Failed to fetch"); }],
  ])("never stops the order on %s, and tells the customer where to add the facts", async (_label, respond) => {
    vi.stubGlobal("fetch", vi.fn(respond));

    await expect(saveWizardBusinessFacts("proj_1", FACTS)).resolves.toBeUndefined();

    expect(toastError).toHaveBeenCalledWith(WIZARD_BUSINESS_FACTS_SAVE_FAILED, expect.any(Object));
    expect(WIZARD_BUSINESS_FACTS_SAVE_FAILED).toContain("Företagsuppgifter");
  });
});
