import { describe, expect, it, vi } from "vitest";
import {
  collectTurnText,
  normalizeAddressProbe,
  sameStreet,
  textMentionsStreet,
  turnHasUnconfirmedRegisterStreet,
} from "./register-address-guard";

const ADDRESS = { street: "Kafégatan 1", postalCode: "411 01", city: "Göteborg" };

describe("register address guard", () => {
  it("normalises case, spacing and punctuation, and keeps å, ä, ö and é", () => {
    expect(normalizeAddressProbe("  KAFÉGATAN\t1, ")).toBe("kafégatan 1");
    expect(normalizeAddressProbe("Kafégatan1")).toBe("kafégatan 1");
    expect(normalizeAddressProbe("Kafégatan 1")).toBe("kafégatan 1");
    expect(normalizeAddressProbe("Ån 2")).toBe("ån 2");
  });

  it("matches the street as whole words", () => {
    expect(textMentionsStreet("Besök oss på Kafégatan 1, Göteborg", "Kafégatan 1")).toBe(true);
    expect(textMentionsStreet("Besök oss på KAFÉGATAN 1", "Kafégatan 1")).toBe(true);
    expect(textMentionsStreet("Besök oss på Kafégatan 12", "Kafégatan 1")).toBe(false);
    expect(textMentionsStreet("Kafégatan", "Kafégatan")).toBe(false);
  });

  // Finding 4 on 0ab75dabb: stripping diacritics made «Ån 2» match «an 2-kolumners».
  it("does not take a street with å, ä or ö for the same letters without them", () => {
    expect(textMentionsStreet("Lägg korten i an 2-kolumners rutnät", "Ån 2")).toBe(false);
    expect(textMentionsStreet("Vi ligger vid Ån 2", "Ån 2")).toBe(true);
    expect(textMentionsStreet("Besök Kafegatan 1", "Kafégatan 1")).toBe(false);
  });

  it("compares the confirmed street exactly after normalisation", () => {
    expect(sameStreet("Kafégatan 1", "kafégatan  1")).toBe(true);
    expect(sameStreet("Kafégatan 1", "Kafégatan 12")).toBe(false);
    expect(sameStreet("Kafégatan 1", null)).toBe(false);
  });

  it("collects every string of the turn", () => {
    expect(collectTurnText(["hej", null, { buildOrder: { text: "Kafégatan 1" }, n: 2 }])).toEqual(["hej", "Kafégatan 1"]);
  });

  it("reads Företagsuppgifter only when the register street is in the text", async () => {
    const readConfirmed = vi.fn(async () => null);
    const check = (text: string) =>
      turnHasUnconfirmedRegisterStreet({ text, readRegisterStreet: async () => ADDRESS.street, readConfirmed });
    expect(await check("Storgatan 5")).toBe(false);
    expect(readConfirmed).not.toHaveBeenCalled();
    expect(await check("Kafégatan 1")).toBe(true);
    expect(readConfirmed).toHaveBeenCalledTimes(1);
  });

  it("lets the street through when the customer wrote it in the same order", async () => {
    const readConfirmed = vi.fn(async () => null);
    expect(await turnHasUnconfirmedRegisterStreet({
      text: "Lägg Kafégatan 1 i sidfoten", customerText: "vår adress är kafégatan 1",
      readRegisterStreet: async () => ADDRESS.street, readConfirmed,
    })).toBe(false);
    expect(readConfirmed).not.toHaveBeenCalled();
  });

  it("passes a confirmed street, and lets the turn through with a log line when a read fails", async () => {
    expect(await turnHasUnconfirmedRegisterStreet({
      text: "Kafégatan 1", readRegisterStreet: async () => ADDRESS.street, readConfirmed: async () => ADDRESS,
    })).toBe(false);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const failing of ["register", "facts"]) {
      expect(await turnHasUnconfirmedRegisterStreet({
        text: "Kafégatan 1",
        readRegisterStreet: async () => { if (failing === "register") throw new Error("down"); return ADDRESS.street; },
        readConfirmed: async () => { throw new Error("down"); },
      })).toBe(false);
    }
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
