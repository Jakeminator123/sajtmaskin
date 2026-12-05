import { describe, expect, it } from "vitest";
import {
  isExplicitOpenClawWebSearch,
  requestedSourcePageUrl,
  unselectedSourcePageUrl,
} from "./source-page";

describe("requestedSourcePageUrl", () => {
  it.each([
    ["läs aftonbladet.se", "https://aftonbladet.se/"],
    ["Läs www.aftonbladet.se", "https://www.aftonbladet.se/"],
    ["läs AFTONBLADET.SE/nyheter", "https://aftonbladet.se/nyheter"],
    ["läs https://aftonbladet.se", "https://aftonbladet.se/"],
    ["Kan du gå till aftonbladet.se?", "https://aftonbladet.se/"],
    ["kolla sajtmaskin.se.", "https://sajtmaskin.se/"],
    ["Öppna blogg.exempel.se/inlagg?id=2, tack", "https://blogg.exempel.se/inlagg?id=2"],
    ["hämta räksmörgås.se", "https://xn--rksmrgs-5wao1o.se/"],
    ["läs t.ex. aftonbladet.se", "https://aftonbladet.se/"],
    ["Kolla på bokadirekt.se, tack!", "https://bokadirekt.se/"],
    ["Läs artikeln på https://exempel.se/nytt", "https://exempel.se/nytt"],
    ["besök http://exempel.se/om-oss", "http://exempel.se/om-oss"],
    // The port belongs to the address; dropping it would read another origin.
    ["läs exempel.se:8443/priser", "https://exempel.se:8443/priser"],
  ])("%s → %s", (text, expected) => {
    expect(requestedSourcePageUrl(text)).toBe(expected);
  });

  it.each([
    // No read verb first: prose that mentions a domain is not a command.
    "vi heter sajtmaskin.se",
    "Läs mer-knappen ska länka till bokadirekt.se",
    "Kolla att footern visar mittforetag.se",
    "Kolla exempel.se och bygg en startsida",
    "Vår sajt aftonbladet.se ska läsas av fler",
    "sajtmaskin.se",
    // Dotted words that are not addresses.
    "läs t.ex. texten igen",
    "läs m.fl. stycken",
    "kolla s.k. hjältebild",
    "öppna page.tsx",
    "läs app/page.tsx",
    "kolla globals.css",
    "öppna logo.ai",
    "läs about.me",
    "kolla do.it",
    "läs README.md",
    "läs package.json",
    // An e-mail address is not a page.
    "läs mejlet från info@firma.se",
    // More than one address: the request is ambiguous.
    "läs aftonbladet.se och dn.se",
    "läs https://aftonbladet.se och dn.se",
    // Not fetchable or not public-looking.
    "läs ftp://aftonbladet.se",
    "läs https://user:pw@aftonbladet.se",
    "läs https://localhost",
    // A web search is its own command.
    "sök på webben efter aftonbladet.se",
  ])("gives no address for: %s", (text) => {
    expect(requestedSourcePageUrl(text)).toBeUndefined();
  });

  it("does not ask again for the page that is already selected", () => {
    const selected = { url: "https://www.aftonbladet.se/", requestedUrl: "https://aftonbladet.se/", passage: "x" };
    expect(unselectedSourcePageUrl("läs aftonbladet.se", selected)).toBeUndefined();
    expect(unselectedSourcePageUrl("läs dn.se", selected)).toBe("https://dn.se/");
  });
});

describe("isExplicitOpenClawWebSearch", () => {
  it("still recognizes a search with or without an address", () => {
    expect(isExplicitOpenClawWebSearch("sök på webben efter frisörer i Lund")).toBe(true);
    expect(isExplicitOpenClawWebSearch("googla aftonbladet.se")).toBe(true);
    expect(isExplicitOpenClawWebSearch("läs aftonbladet.se")).toBe(false);
  });
});
