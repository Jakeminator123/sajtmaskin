import { describe, expect, it } from "vitest";
import {
  campaignRegisterEventPath,
  isReservedCampaignRegisterPath,
  parseCampaignRegisterEventPath,
} from "./campaign-register-events";

describe("registreringens steg i page_views", () => {
  it("skriver och läser tillbaka varje steg och åtgärd", () => {
    for (const stage of ["visad", "klar", "aterupptagen"] as const) {
      for (const intent of ["download", "github", "publish"] as const) {
        const path = campaignRegisterEventPath(stage, intent);
        expect(isReservedCampaignRegisterPath(path)).toBe(true);
        expect(parseCampaignRegisterEventPath(path)).toEqual({ stage, intent });
      }
    }
    expect(campaignRegisterEventPath("aterupptagen", "publish")).toBe(
      "/registrering-kampanj/aterupptagen/publicera",
    );
    expect(parseCampaignRegisterEventPath("/registrering-kampanj/klar")).toEqual({ stage: "klar", intent: null });
  });

  it("läser inget som inte är ett känt steg", () => {
    for (const path of [
      "/registrering-kampanj",
      "/registrering-kampanj/okand/ladda-ner",
      "/registrering-kampanj/visad/betala",
      "/registrering-kampanj/visad/ladda-ner/extra",
      "/kostnadsfri/bolag/alina",
      "registrering-kampanj/visad/ladda-ner",
    ]) {
      expect(parseCampaignRegisterEventPath(path)).toBeNull();
    }
  });
});
