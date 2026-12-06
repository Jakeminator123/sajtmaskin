import { describe, expect, it } from "vitest";
import {
  addCarriedSourceImage,
  carriedSourceImageAttachments,
  carriedSourceImageOf,
  carriedSourceImageRefs,
  carriedSourceImagesForAgentOrder,
  chosenCarriedSourceImageUrls,
  formatCarriedSourceImages,
  hostedMediaUrl,
  parseCarriedSourceImageRefs,
  formatSelectedSourcePage,
  isExplicitOpenClawWebSearch,
  orderExcludesPictures,
  orderKeepsChosenPicture,
  requestedSourcePageUrl,
  sourcePageHost,
  unselectedSourcePageUrl,
  type CarriedSourceImage,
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

describe("a picture saved from a read page", () => {
  const saved = { url: "https://store.public.blob.vercel-storage.com/kallbild.jpg", filename: "kallbild.jpg", mimeType: "image/jpeg" };
  const source = {
    url: "https://www.dg97.se/",
    passage: "",
    image: { url: "https://www.dg97.se/logga.jpg", alt: "DG97 - Kontorshotell", saved },
  };
  const carried: CarriedSourceImage = {
    ...saved, pageUrl: "https://www.dg97.se/", originalUrl: "https://www.dg97.se/logga.jpg", alt: "DG97 - Kontorshotell",
  };

  it("names the saved copy as the address to embed, not the original", () => {
    const text = formatSelectedSourcePage(source);
    expect(JSON.parse(text.split("\n")[1])).toMatchObject({
      originalImage: "https://www.dg97.se/logga.jpg", savedImage: saved.url,
    });
    expect(text).toContain("använd den sparade kopians exakta URL, inte originalImage");
  });

  it("says nothing about a saved copy when the picture was only described", () => {
    const text = formatSelectedSourcePage({ ...source, image: { url: source.image.url, alt: source.image.alt } });
    expect(text.split("\n")).toHaveLength(2);
    expect(text).not.toContain("savedImage");
  });

  it("carries only a picture that was saved", () => {
    expect(carriedSourceImageOf(source)).toEqual(carried);
    expect(carriedSourceImageOf({ ...source, image: { url: source.image.url } })).toBeNull();
    expect(carriedSourceImageOf({ url: source.url, passage: "Text" })).toBeNull();
    expect(carriedSourceImageOf(undefined)).toBeNull();
  });

  it("keeps the newest three and replaces an older copy of the same original", () => {
    const copy = (n: number, originalUrl = `https://www.dg97.se/${n}.jpg`): CarriedSourceImage =>
      ({ ...carried, url: `https://store.public.blob.vercel-storage.com/${n}.jpg`, originalUrl });
    const four = [1, 2, 3, 4].reduce<CarriedSourceImage[]>((all, n) => addCarriedSourceImage(all, copy(n)), []);
    expect(four.map((image) => image.url)).toEqual([2, 3, 4].map((n) => copy(n).url));
    const again = addCarriedSourceImage(four, copy(9, copy(3).originalUrl));
    expect(again.map((image) => image.url)).toEqual([copy(2).url, copy(4).url, copy(9).url]);
  });

  it("hands the build the exact saved address and leaves the page's own alt text out", () => {
    expect(carriedSourceImageAttachments([carried])).toEqual([{
      type: "user_file", url: saved.url, filename: "kallbild.jpg", mimeType: "image/jpeg",
      purpose: "bild som kunden valde från https://www.dg97.se/",
    }]);
  });

  it("tells the agent that the picture follows the next build, without any text written by the page", () => {
    expect(formatCarriedSourceImages([])).toBe("");
    const refs = carriedSourceImageRefs([carried]);
    expect(refs).toEqual([{ url: saved.url, fromPage: "https://www.dg97.se/" }]);
    const text = formatCarriedSourceImages(refs);
    expect(text).toContain("be inte kunden ladda upp dem igen");
    expect(JSON.parse(text.split("\n")[2])).toEqual(refs);
    expect(text).not.toContain("Kontorshotell");
  });

  it("accepts only saved copies on the media host from a public page, at most three", () => {
    const ref = { url: saved.url, fromPage: "https://www.dg97.se/" };
    expect(parseCarriedSourceImageRefs([ref, ref, ref, ref])).toHaveLength(3);
    expect(parseCarriedSourceImageRefs([
      { ...ref, url: "https://evil.example/kallbild.jpg" },
      { ...ref, url: "http://store.public.blob.vercel-storage.com/kallbild.jpg" },
      { ...ref, url: "https://user:pw@store.public.blob.vercel-storage.com/kallbild.jpg" },
      { ...ref, fromPage: "javascript:alert(1)" },
      { ...ref, fromPage: "https://user:pw@www.dg97.se/" },
      { url: saved.url },
      null,
      "text",
    ])).toEqual([]);
    expect(parseCarriedSourceImageRefs("inte en lista")).toEqual([]);
    expect(hostedMediaUrl(saved.url)).toBe(saved.url);
    expect(hostedMediaUrl(null)).toBeNull();
  });

  it.each([
    "Bygg ett kontaktkort utan bilder.",
    "Gör sidan bildfri.",
    "Inga foton på startsidan, tack.",
    "Använd inte några bilder i sidfoten.",
    "A contact card without any images.",
    "No photos on the page.",
  ])("reads «%s» as an order for no pictures", (order) => {
    expect(orderExcludesPictures(order)).toBe(true);
  });

  it.each([
    "Lägg in loggan i sidhuvudet.",
    "Byt färg på knappen till blå.",
    "Lägg till en utbildningssida.",
    "Byt bild i heron.",
  ])("does not read «%s» as an order for no pictures", (order) => {
    expect(orderExcludesPictures(order)).toBe(false);
  });

  it("uses explicit selections from the queue and respects an image-free order", () => {
    const other: CarriedSourceImage = {
      ...carried, url: "https://store.public.blob.vercel-storage.com/reception.jpg", originalUrl: "https://www.dg97.se/reception.jpg",
    };
    const waiting = [carried, other];
    expect(carriedSourceImagesForAgentOrder("Använd den i sidhuvudet.", waiting, [other.url])).toEqual([other]);
    expect(carriedSourceImagesForAgentOrder("Visa den, utan andra bilder.", waiting, [other.url])).toEqual([other]);
    expect(carriedSourceImagesForAgentOrder("Visa den utan några andra bilder.", waiting, [other.url])).toEqual([other]);
    expect(carriedSourceImagesForAgentOrder("Use this without any other images.", waiting, [other.url])).toEqual([other]);
    expect(carriedSourceImagesForAgentOrder(`Ta bort bilden ${other.url}.`, waiting, [])).toEqual([]);
    expect(carriedSourceImagesForAgentOrder("Nämn logotypen.", waiting, undefined)).toEqual([]);
    expect(carriedSourceImagesForAgentOrder(`Gör om ${other.url}, nu utan bilder.`, waiting, [other.url])).toEqual([]);
    expect(carriedSourceImagesForAgentOrder("Visa den här.", [carried], [other.url])).toEqual([]);
  });

  const logo: CarriedSourceImage = { ...carried, kind: "logo" };
  const photo: CarriedSourceImage = {
    ...carried, url: "https://store.public.blob.vercel-storage.com/hero.jpg", originalUrl: "https://www.dg97.se/hero.jpg", alt: "Receptionen",
  };

  it("carries the read page's logo mark with the saved copy (H10)", () => {
    expect(carriedSourceImageOf({ ...source, image: { ...source.image, kind: "logo" } })).toEqual(logo);
  });

  it.each([
    "Lägg in loggan i sidhuvudet men inga foton.",
    "Inga foton, bara loggan i sidhuvudet.",
    "Inga foton men loggan ska med.",
    "Glöm inte loggan, inga fotografier.",
    "Behåll vår logga, inga foton.",
    "Ha med loggan men inga foton.",
    "Använd loggan i sidhuvudet, inga foton.",
    "Add the logo to the header, no photos.",
    "Keep the logo but no photos.",
    "Use our logo in the header, no photos.",
  ])("keeps the chosen logo for «%s» (H10)", (order) => {
    expect(orderKeepsChosenPicture(order, logo)).toBe(true);
    expect(carriedSourceImagesForAgentOrder(order, [logo], [logo.url])).toEqual([logo]);
  });

  it.each([
    "Lägg in loggan i sidhuvudet men inga foton.",
    "Add the logo to the header, no photos.",
  ])("lets only the logo through when «%s» bans photos (H10)", (order) => {
    // The ban on photos holds for each picture, also a ticked photo next to the logo.
    expect(carriedSourceImagesForAgentOrder(order, [logo, photo], [logo.url, photo.url])).toEqual([logo]);
    expect(carriedSourceImagesForAgentOrder(order, [photo], [photo.url])).toEqual([]);
    expect(orderKeepsChosenPicture(order, photo)).toBe(false);
    // A picture without the page's logo mark counts as a photo.
    expect(carriedSourceImagesForAgentOrder(order, [carried], [carried.url])).toEqual([]);
    expect(orderKeepsChosenPicture(order, undefined)).toBe(false);
  });

  it("lets every chosen picture through an order without a picture ban (H10)", () => {
    expect(orderKeepsChosenPicture("Lägg in bilderna på startsidan.", photo)).toBe(true);
    expect(carriedSourceImagesForAgentOrder("Lägg in bilderna på startsidan.", [logo, photo], [logo.url, photo.url]))
      .toEqual([logo, photo]);
  });

  it.each([
    "Lägg in loggan men inga bilder.",
    "Gör sidan bildfri, loggan också.",
    "Lägg inte in loggan, inga foton.",
    "Inga foton eller loggor.",
    "Inga foton på startsidan.",
    `Gör om sidan utan foton. Den gamla filen var https://www.dg97.se/logga.jpg.`,
    // A mention is not a wish (H10 review).
    "Ta bort loggan, inga foton.",
    "Byt ut loggan mot text, inga foton.",
    "Skippa loggan och inga foton.",
    "Loggan ska inte vara med, inga foton.",
    "Använd inte loggan, inga foton.",
    "Ta bort bara loggan, inga foton.",
    "Inga foton, loggan ska bort.",
    "Inga foton och loggan räcker inte.",
    "Remove the logo, no photos.",
    "Replace the logo with text, no photos.",
    "Skip the logo and no photos.",
    "The logo should not be included, no photos.",
    "Don't use the logo, no photos.",
    "Keep the logo out, no photos.",
  ])("drops the chosen logo for «%s» (H10)", (order) => {
    expect(orderKeepsChosenPicture(order, logo)).toBe(false);
    expect(carriedSourceImagesForAgentOrder(order, [logo, photo], [logo.url, photo.url])).toEqual([]);
  });

  it("lists only the waiting pictures the customer ticked (H10)", () => {
    const ticked = { ...carried, url: "https://store.public.blob.vercel-storage.com/ticked.jpg", chosenForBuild: true };
    expect(chosenCarriedSourceImageUrls([carried, ticked])).toEqual([ticked.url]);
  });

  it("shows the short host name of the page", () => {
    expect(sourcePageHost("https://www.dg97.se/kontor")).toBe("dg97.se");
    expect(sourcePageHost("inte en adress")).toBe("inte en adress");
  });
});
