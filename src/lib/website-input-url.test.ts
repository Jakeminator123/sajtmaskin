import { describe, expect, it } from "vitest";
import { normalizeWebsiteInputUrl, parseWebsiteInputUrl } from "./website-input-url";

describe("normalizeWebsiteInputUrl", () => {
  it.each([
    ["Workershotel.se", "https://workershotel.se/"],
    ["workershotel.se", "https://workershotel.se/"],
    ["www.workershotel.se", "https://www.workershotel.se/"],
    ["https://workershotel.se", "https://workershotel.se/"],
    [" HTTPS://Workershotel.se ", "https://workershotel.se/"],
    [" HTTP://Workershotel.se ", "http://workershotel.se/"],
    [" workershotel.se ", "https://workershotel.se/"],
    ["workershotel.se:8443/Rooms", "https://workershotel.se:8443/Rooms"],
    ["localhost:3000/path", "https://localhost:3000/path"],
    [
      " Workershotel.se/Rooms/?ref=partner&b=2&a=1#details ",
      "https://workershotel.se/Rooms/?ref=partner&b=2&a=1#details",
    ],
  ])("normalizes %s without losing path or query", (input, expected) => {
    expect(normalizeWebsiteInputUrl(input)).toBe(expected);
  });

  it.each([
    "file:///etc/passwd",
    "FILE:///etc/passwd",
    "ftp://workershotel.se",
    "javascript:alert(1)",
    "javascript:1234",
    "data:text/plain,hello",
  ])("rejects explicit unsupported scheme: %s", (input) => {
    expect(() => normalizeWebsiteInputUrl(input)).toThrow(/http:\/\/ och https:\/\//);
  });

  it.each(["", "   ", "not a url", "https://", "https://user:secret@workershotel.se"])(
    "rejects invalid or credential-bearing input: %s",
    (input) => {
      expect(() => normalizeWebsiteInputUrl(input)).toThrow();
    },
  );
});

describe("parseWebsiteInputUrl", () => {
  it.each([
    ["aftonbladet.se", "https://aftonbladet.se/"],
    ["www.aftonbladet.se", "https://www.aftonbladet.se/"],
    ["AFTONBLADET.SE/nyheter", "https://aftonbladet.se/nyheter"],
    ["https://aftonbladet.se", "https://aftonbladet.se/"],
  ])("returns %s as %s", (input, expected) => {
    expect(parseWebsiteInputUrl(input)?.href).toBe(expected);
  });

  it.each([
    "ftp://aftonbladet.se",
    "javascript:alert(1)",
    "user:pw@aftonbladet.se",
    "https://user:pw@aftonbladet.se",
    "",
    "inte en adress",
  ])("returns null instead of throwing for %s", (input) => {
    expect(parseWebsiteInputUrl(input)).toBeNull();
  });

  it("returns null for non-strings and over-long input", () => {
    expect(parseWebsiteInputUrl(undefined)).toBeNull();
    expect(parseWebsiteInputUrl(42)).toBeNull();
    expect(parseWebsiteInputUrl(`aftonbladet.se/${"a".repeat(2_048)}`)).toBeNull();
  });
});
