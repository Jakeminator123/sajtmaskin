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
  it("normalises case, spacing, punctuation and diacritics only", () => {
    expect(normalizeAddressProbe("  KAFÉGATAN\t1, ")).toBe("kafegatan 1");
    expect(normalizeAddressProbe("Kafégatan1")).toBe("kafegatan 1");
    expect(normalizeAddressProbe("Kafégatan 1")).toBe("kafegatan 1");
  });

  it("matches the street as whole words", () => {
    expect(textMentionsStreet("Besök oss på Kafégatan 1, Göteborg", "Kafégatan 1")).toBe(true);
    expect(textMentionsStreet("Besök oss på Kafégatan 12", "Kafégatan 1")).toBe(false);
    expect(textMentionsStreet("Besök oss på Lilla Kafégatan 1", "Kafégatan 1")).toBe(true);
    expect(textMentionsStreet("Kafégatan", "Kafégatan")).toBe(false);
  });

  it("compares the confirmed street exactly after normalisation", () => {
    expect(sameStreet("Kafégatan 1", "kafegatan  1")).toBe(true);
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

  it("passes a confirmed street and fails open", async () => {
    expect(await turnHasUnconfirmedRegisterStreet({
      text: "Kafégatan 1", readRegisterStreet: async () => ADDRESS.street, readConfirmed: async () => ADDRESS,
    })).toBe(false);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await turnHasUnconfirmedRegisterStreet({
      text: "Kafégatan 1", readRegisterStreet: async () => { throw new Error("down"); }, readConfirmed: async () => null,
    })).toBe(false);
    warn.mockRestore();
  });
});
