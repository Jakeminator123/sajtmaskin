import { describe, expect, it } from "vitest";
import {
  buyCreditsCheckoutUrls,
  buyCreditsHref,
  sanitizeBuilderReturnTo,
} from "./buy-credits-return";

describe("sanitizeBuilderReturnTo", () => {
  it.each([
    ["/builder", "/builder"],
    ["/builder?chatId=abc&project=p1", "/builder?chatId=abc&project=p1"],
    ["/builder?chatId=abc#preview", "/builder?chatId=abc#preview"],
    ["/builder/", "/builder/"],
  ])("keeps the builder path %s", (raw, expected) => {
    expect(sanitizeBuilderReturnTo(raw)).toBe(expected);
  });

  it.each([
    // Annan värd eller schema.
    "//evil.example/builder",
    "/builder//evil.example",
    "/builder?next=//evil.example",
    "https://evil.example/builder",
    "javascript:alert(1)",
    "/\\evil.example",
    "/builder\\..\\admin",
    // Inte byggaren.
    "/",
    "/admin",
    "/builderx",
    "/builder:evil",
    "builder",
    "/buy-credits",
    // Ut ur /builder efter normalisering.
    "/builder/../admin",
    "/builder/%2e%2e/admin",
    "/builder/.%2E/admin",
    // Kontrolltecken och blanksteg.
    "/builder\n/evil",
    "/builder\r",
    "/builder\t",
    "/builder\u0000",
    "/builder\u007f",
    "/builder\u0085",
    "/builder ",
    "/builder ?x=1",
    // Fel typ eller för långt.
    "",
    `/builder?x=${"a".repeat(600)}`,
  ])("rejects %j", (raw) => {
    expect(sanitizeBuilderReturnTo(raw)).toBeNull();
  });

  it.each([null, undefined, 42, {}, ["/builder"]])("rejects a non-string %j", (raw) => {
    expect(sanitizeBuilderReturnTo(raw)).toBeNull();
  });
});

describe("buyCreditsHref", () => {
  it("adds a valid way back to the builder and drops everything else", () => {
    expect(buyCreditsHref("/builder?chatId=abc&project=p1")).toBe(
      "/buy-credits?returnTo=%2Fbuilder%3FchatId%3Dabc%26project%3Dp1",
    );
    expect(buyCreditsHref("//evil.example")).toBe("/buy-credits");
    expect(buyCreditsHref(undefined)).toBe("/buy-credits");
  });
});

describe("buyCreditsCheckoutUrls", () => {
  it("carries the way back through Stripe's success and cancel addresses", () => {
    const urls = buyCreditsCheckoutUrls("https://sajtmaskin.se", "/builder?chatId=abc");
    expect(urls).toEqual({
      successUrl:
        "https://sajtmaskin.se/buy-credits?success=true&session_id={CHECKOUT_SESSION_ID}&returnTo=%2Fbuilder%3FchatId%3Dabc",
      cancelUrl: "https://sajtmaskin.se/buy-credits?canceled=true&returnTo=%2Fbuilder%3FchatId%3Dabc",
    });
    // Läst tillbaka på köpsidan valideras värdet igen och blir samma sökväg.
    const back = new URL(urls.cancelUrl).searchParams.get("returnTo");
    expect(sanitizeBuilderReturnTo(back)).toBe("/builder?chatId=abc");
  });

  it("leaves the addresses unchanged without a valid way back", () => {
    expect(buyCreditsCheckoutUrls("https://sajtmaskin.se", "https://evil.example")).toEqual({
      successUrl: "https://sajtmaskin.se/buy-credits?success=true&session_id={CHECKOUT_SESSION_ID}",
      cancelUrl: "https://sajtmaskin.se/buy-credits?canceled=true",
    });
  });
});
