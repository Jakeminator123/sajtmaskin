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
    // Parsningen gör om `\` till `/`: utan kontrollen före blev det `/builder/chat`.
    "/builder\\chat",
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

  // Köpsidan läser värdet, skickar det till checkout och läser det igen efter
  // Stripe. Det som godtas en gång ska därför godtas oförändrat nästa gång.
  it.each([
    "/builder",
    "/builder/",
    "/builder/.",
    "/builder?chatId=abc&project=p1#preview",
    "/builder?prompt=fris%C3%B6r%20i+G%C3%B6teborg",
    "/builder?q=åäö&x={CHECKOUT_SESSION_ID}",
    `/builder?q=${"ö".repeat(80)}`,
  ])("gives a value that passes unchanged the next time it is read: %s", (raw) => {
    const first = sanitizeBuilderReturnTo(raw);
    expect(first).not.toBeNull();
    expect(sanitizeBuilderReturnTo(first)).toBe(first);
  });

  it("rejects a path that grows past the limit when it is normalized", () => {
    // 211 tecken in, men varje «å» blir sex tecken (`%C3%A5`) i sökvägen.
    const raw = `/builder?q=${"å".repeat(200)}`;
    expect(raw.length).toBeLessThan(512);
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

  // Värdet får aldrig bli egna parametrar eller en egen platshållare i Stripes
  // adress: `&`, `#` och klamrar kodas, och bara vår egen `session_id` byts ut.
  it("keeps `&`, `#` and Stripe's placeholder inside the returnTo value", () => {
    const returnTo = "/builder?chatId=abc&success=false&session_id={CHECKOUT_SESSION_ID}#canceled=true";
    const { successUrl, cancelUrl } = buyCreditsCheckoutUrls("https://sajtmaskin.se", returnTo);

    expect(successUrl.split("{CHECKOUT_SESSION_ID}")).toHaveLength(2);
    expect(cancelUrl).not.toContain("{CHECKOUT_SESSION_ID}");
    for (const address of [successUrl, cancelUrl]) {
      const url = new URL(address);
      expect(url.hash).toBe("");
      expect(url.searchParams.getAll("returnTo")).toEqual([returnTo]);
      expect(url.searchParams.getAll("success")).toEqual(address === successUrl ? ["true"] : []);
      expect(url.searchParams.getAll("canceled")).toEqual(address === cancelUrl ? ["true"] : []);
      expect(sanitizeBuilderReturnTo(url.searchParams.get("returnTo"))).toBe(returnTo);
    }
    expect(new URL(successUrl).searchParams.getAll("session_id")).toEqual(["{CHECKOUT_SESSION_ID}"]);
  });

  it("leaves the addresses unchanged without a valid way back", () => {
    expect(buyCreditsCheckoutUrls("https://sajtmaskin.se", "https://evil.example")).toEqual({
      successUrl: "https://sajtmaskin.se/buy-credits?success=true&session_id={CHECKOUT_SESSION_ID}",
      cancelUrl: "https://sajtmaskin.se/buy-credits?canceled=true",
    });
  });
});
