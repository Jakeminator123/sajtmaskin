import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/config", () => ({
  SECRETS: { unsplashAccessKey: "test-unsplash-key" },
  FEATURES: { useUnsplash: true },
}));

import type { OpeningImagePlan } from "@/lib/builder/design-plan";
import { OPENING_PHOTO_SLOT_URL } from "@/lib/gen/build-spec/design-plan";
import { openingImageFormat, type OpeningAiImage } from "./ai-opening-image";
import { materializeImages } from "./image-materializer";
import { STOCK_PHOTO_FALLBACK } from "./priority-stock-photo";
import { bindPriorityPhotoCrops, materializedOpeningImage } from "./stock-photo-sources";

// Etapp B1: an AI image replaces the striped fallback only in the opening's
// photo slot, only after the search found nothing.
const aiUrl = "https://x.public.blob.vercel-storage.com/builds/projects/chat/ai-images/oppning-abc.webp";
const opening = (requestedSubject = "Bilverkstad med verktygsvagn"): OpeningImagePlan => ({
  route: "/", section: "hero", requestedSubject, selected: null, fallback: "graphic",
});
const slot = `<img src="/placeholder.svg?role=hero&width=1440&height=900&mobileWidth=375&mobileHeight=500&text=verkstad&avoid=people" alt="" />`;
const photo = (slug: string, alt_description: string) => ({
  urls: { raw: `https://images.unsplash.com/photo-${slug}?ixid=sample` }, alt_description, width: 3000, height: 2200,
  user: { name: "Anna Olsson", links: { html: "https://unsplash.com/@anna" } },
});

function stubSearch(results: unknown[]) {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    const url = new URL(input);
    if (url.hostname === "api.unsplash.com") return Response.json({ results });
    return new Response(Uint8Array.of(0xff, 0xd8, 0xff, ...Array(9).fill(0)), { headers: { "content-type": "image/jpeg" } });
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AI image for the opening when the photo search misses", () => {
  it("uses the AI image like a found photo: same slot, crop binding and saved plan choice", async () => {
    stubSearch([]);
    const aiOpeningImage = vi.fn<OpeningAiImage>(async () => ({ url: aiUrl, query: "Bilverkstad med verktygsvagn" }));
    const plan = opening();
    const result = await materializeImages(slot, { openingImage: plan, aiOpeningImage });

    expect(aiOpeningImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      subject: "Bilverkstad med verktygsvagn", width: 1440, height: 900,
    }));
    expect(aiOpeningImage.mock.calls[0][0].avoid).toContain("people");
    expect(result.content).toContain(aiUrl);
    expect(result.content).not.toContain(STOCK_PHOTO_FALLBACK);
    expect(result).toMatchObject({ searchHitCount: 1, fallbackCount: 0 });
    expect(result.resolvedUrls.has(aiUrl)).toBe(true);
    expect(result.credits.size).toBe(0);
    expect(result.priorityPhotos).toEqual([expect.objectContaining({ source: "ai-generated", url: aiUrl, opening: true })]);

    const content = bindPriorityPhotoCrops(result.content, result.priorityPhotos ?? []);
    expect(content).toContain('data-stock-photo-crop="hero:ai-generated:1440:900:375:500"');
    expect(materializedOpeningImage([{ path: "app/page.tsx", content }], plan)).toEqual({
      source: "ai-generated", url: aiUrl,
      desktop: { width: 1440, height: 900, position: "center" },
      mobile: { width: 375, height: 500, position: "center" },
    });
  });

  it("keeps a found photo and never asks for an AI image", async () => {
    stubSearch([photo("garage", "harbor boats")]);
    const aiOpeningImage = vi.fn<OpeningAiImage>(async () => ({ url: aiUrl, query: "x" }));
    const plain = slot.replace("&avoid=people", "");
    const result = await materializeImages(plain, { openingImage: opening("harbor boats"), aiOpeningImage });
    expect(result.content).toContain("photo-garage");
    expect(aiOpeningImage).not.toHaveBeenCalled();
  });

  it("keeps the striped fallback when no AI image comes back", async () => {
    stubSearch([]);
    const aiOpeningImage = vi.fn<OpeningAiImage>(async () => null);
    const result = await materializeImages(slot, { openingImage: opening(), aiOpeningImage });
    expect(aiOpeningImage).toHaveBeenCalledOnce();
    expect(result.content).toContain(STOCK_PHOTO_FALLBACK);
    expect(result).toMatchObject({ searchHitCount: 0, fallbackCount: 1 });
  });

  it("never replaces the customer's own photo", async () => {
    stubSearch([]);
    const aiOpeningImage = vi.fn<OpeningAiImage>(async () => ({ url: aiUrl, query: "x" }));
    const customer = "https://example.com/kundfoto.jpg";
    const result = await materializeImages(slot, {
      openingImage: { ...opening(), selected: { source: "customer-upload", url: customer,
        desktop: { width: 1440, height: 900, position: "center" }, mobile: { width: 375, height: 500, position: "center" } } },
      aiOpeningImage,
    });
    expect(result.content).toContain(customer);
    expect(aiOpeningImage).not.toHaveBeenCalled();
  });

  it("never replaces an Unsplash id the customer named, even when that photo is gone", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = new URL(input);
      if (url.hostname === "api.unsplash.com" && url.pathname.startsWith("/photos/")) return new Response("{}", { status: 404 });
      if (url.hostname === "api.unsplash.com") return Response.json({ results: [] });
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const aiOpeningImage = vi.fn<OpeningAiImage>(async () => ({ url: aiUrl, query: "x" }));
    const result = await materializeImages(slot.replace("&avoid=people", "&preferred=Kx7pQ2mZ9aB"), {
      openingImage: opening(),
      originalPrompt: "Använd unsplash id Kx7pQ2mZ9aB som hero bild.",
      aiOpeningImage,
    });
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).pathname)).toContain("/photos/Kx7pQ2mZ9aB");
    expect(aiOpeningImage).not.toHaveBeenCalled();
    expect(result.content).not.toContain(aiUrl);
  });

  describe("a subject a stock photo cannot give (BILD 2)", () => {
    const drawn = "Tecknad hamn med båtar";

    it("asks for the AI image before the search, in the drawn style", async () => {
      stubSearch([photo("harbor", "harbor boats")]);
      const aiOpeningImage = vi.fn<OpeningAiImage>(async () => ({ url: aiUrl, query: drawn }));
      const result = await materializeImages(slot, { openingImage: opening(drawn), aiOpeningImage });
      expect(aiOpeningImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        subject: drawn, style: "illustrated", reason: "preferred",
      }));
      expect(result.content).toContain(aiUrl);
      expect(result.content).not.toContain("photo-harbor");
      expect(vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url)).hostname)).not.toContain("api.unsplash.com");
    });

    it("keeps the found photo when no AI image comes back, and asks only once", async () => {
      stubSearch([photo("harbor", "illustrated harbor boats")]);
      const aiOpeningImage = vi.fn<OpeningAiImage>(async () => null);
      const plan = opening("illustrated harbor boats");
      const result = await materializeImages(slot.replace("&avoid=people", ""), { openingImage: plan, aiOpeningImage });
      expect(aiOpeningImage).toHaveBeenCalledOnce();
      expect(result.content).toContain("photo-harbor");
    });

    it("does not ask a second time when the preferred image failed and the search misses too", async () => {
      stubSearch([]);
      const aiOpeningImage = vi.fn<OpeningAiImage>(async () => null);
      const result = await materializeImages(slot, { openingImage: opening(drawn), aiOpeningImage });
      expect(aiOpeningImage).toHaveBeenCalledOnce();
      expect(result.content).toContain(STOCK_PHOTO_FALLBACK);
    });

    it("waits for the search when the subject is an ordinary photo", async () => {
      stubSearch([]);
      const aiOpeningImage = vi.fn<OpeningAiImage>(async () => ({ url: aiUrl, query: "x" }));
      await materializeImages(slot, { openingImage: opening(), aiOpeningImage });
      expect(aiOpeningImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ style: "photo", reason: "missing-photo" }));
    });

    it("never replaces the customer's own photo", async () => {
      stubSearch([]);
      const aiOpeningImage = vi.fn<OpeningAiImage>(async () => ({ url: aiUrl, query: "x" }));
      const customer = "https://example.com/kundfoto.jpg";
      const result = await materializeImages(slot, {
        openingImage: { ...opening(drawn), selected: { source: "customer-upload", url: customer,
          desktop: { width: 1440, height: 900, position: "center" }, mobile: { width: 375, height: 500, position: "center" } } },
        aiOpeningImage,
      });
      expect(result.content).toContain(customer);
      expect(aiOpeningImage).not.toHaveBeenCalled();
    });

    it("never replaces an Unsplash id the customer named", async () => {
      stubSearch([]);
      const aiOpeningImage = vi.fn<OpeningAiImage>(async () => ({ url: aiUrl, query: "x" }));
      await materializeImages(slot.replace("&avoid=people", "&preferred=Kx7pQ2mZ9aB"), {
        openingImage: opening(drawn),
        originalPrompt: "Använd unsplash id Kx7pQ2mZ9aB som hero bild.",
        aiOpeningImage,
      });
      expect(aiOpeningImage).not.toHaveBeenCalled();
    });
  });

  it.each([["an ordinary subject", undefined], ["a drawn subject", "Tecknad hamn med båtar"]] as const)(
    "never replaces a photo the code names by a trusted source URL, for %s",
    async (_label, subject) => {
      stubSearch([]);
      const aiOpeningImage = vi.fn<OpeningAiImage>(async () => ({ url: aiUrl, query: "x" }));
      const source = encodeURIComponent("https://images.unsplash.com/photo-chosen?ixid=sample");
      await materializeImages(slot.replace("&avoid=people", `&source=${source}`), {
        openingImage: opening(subject), aiOpeningImage,
      });
      expect(aiOpeningImage).not.toHaveBeenCalled();
    },
  );

  // AIBILDSPILL: the slot the prompt asks for when the image starts with the
  // code must ask for the very image the prefetch planned (subject, style,
  // reason and format: `sameImage`), so finalize takes it and it is used.
  it.each([
    ["as written", ""],
    ["with the model's own words", "&text=dining%20room"],
  ])("asks for the prefetched image from the announced slot, %s", async (_label, extra) => {
    stubSearch([]);
    const aiOpeningImage = vi.fn<OpeningAiImage>(async () => ({ url: aiUrl, query: "x" }));
    const announced = `<figure data-stock-photo-frame><img src="${OPENING_PHOTO_SLOT_URL}${extra}" alt="" /></figure>`;
    const result = await materializeImages(announced, { openingImage: opening(), aiOpeningImage });
    expect(aiOpeningImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      subject: "Bilverkstad med verktygsvagn", width: 1440, height: 900, style: "photo", reason: "missing-photo",
    }));
    expect(openingImageFormat(1440, 900)).toBe("landscape");
    expect(result.content).toContain(aiUrl);
  });

  it("does nothing for a hero slot outside the opening", async () => {
    stubSearch([]);
    const aiOpeningImage = vi.fn<OpeningAiImage>(async () => ({ url: aiUrl, query: "x" }));
    const result = await materializeImages(slot, { aiOpeningImage });
    expect(aiOpeningImage).not.toHaveBeenCalled();
    expect(result.content).not.toContain(aiUrl);
  });
});

// FOTO F2: in the campaign's first build the draft's opening leads. A hero
// placeholder the code wrote on the start page gets no stock photo and no AI
// image; placeholders further down are filled as before.
describe("the campaign draft's opening (FOTO F2)", () => {
  const fence = (path: string, body: string) => `\`\`\`tsx file="${path}"\n${body}\n\`\`\``;
  const hero = `<img src="/placeholder.svg?role=hero&width=1440&height=900&mobileWidth=375&mobileHeight=500&text=harbor%20boats" alt="" />`;
  const lower = `<img src="/placeholder.svg?width=800&height=600&text=fresh%20pastries%20on%20a%20bakery%20counter" alt="" />`;
  const lead = `<img src="/placeholder.svg?role=gallery-lead&width=800&height=600&text=boats%20in%20a%20harbor" alt="" />`;
  const start = fence("app/page.tsx", `export default function Page(){ return <main><section>${hero}</section><section>${lower}</section><section>${lead}</section></main>; }`);
  const about = fence("app/om-oss/page.tsx", `export default function About(){ return <main><section>${hero}</section></main>; }`);
  const homepageFiles = new Set(["app/page.tsx"]);
  const searchedFor = () => vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url)))
    .filter((url) => url.hostname === "api.unsplash.com").map((url) => url.searchParams.get("query") ?? "");

  it.each([
    ["with the opening plan", { openingImage: opening(), homepageFiles }],
    ["without it", {}],
  ] as const)("keeps the start page's hero off Unsplash and fills the lower one, %s", async (_label, extra) => {
    stubSearch([photo("garage", "harbor boats")]);
    const aiOpeningImage = vi.fn<OpeningAiImage>(async () => ({ url: aiUrl, query: "x" }));
    const result = await materializeImages(start, { ...extra, aiOpeningImage, draftOpening: true });
    const [hero, rest, further] = result.content.split("</section>");
    expect(hero).toContain(STOCK_PHOTO_FALLBACK);
    expect(hero).not.toContain("images.unsplash.com");
    expect(rest).toContain("images.unsplash.com/photo-garage");
    expect(further).toContain("images.unsplash.com/photo-garage");
    expect(aiOpeningImage).not.toHaveBeenCalled();
    expect(searchedFor().some((query) => /^harbor boats/i.test(query))).toBe(false);
    expect((result.priorityPhotos ?? []).map(({ role }) => role)).toEqual(["gallery-lead"]);
  });

  it("fills the same hero from Unsplash in every other build", async () => {
    stubSearch([photo("garage", "harbor boats")]);
    const result = await materializeImages(start, { homepageFiles });
    expect(result.content.split("</section>")[0]).toContain("images.unsplash.com/photo-garage");
  });

  it("still puts the company's own photo in the opening", async () => {
    stubSearch([photo("garage", "harbor boats")]);
    const customer = "https://example.com/kundfoto.jpg";
    const result = await materializeImages(start, { homepageFiles, draftOpening: true,
      openingImage: { ...opening(), selected: { source: "customer-upload", url: customer,
        desktop: { width: 1440, height: 900, position: "center" }, mobile: { width: 375, height: 500, position: "center" } } } });
    expect(result.content.split("</section>")[0]).toContain(customer);
  });

  it("fills a hero on another page as before", async () => {
    stubSearch([photo("garage", "harbor boats")]);
    const result = await materializeImages(`${start}\n\n${about}`, { homepageFiles, draftOpening: true });
    const [home, other] = result.content.split('file="app/om-oss/page.tsx"');
    expect(home.split("</section>")[0]).toContain(STOCK_PHOTO_FALLBACK);
    expect(other).toContain("images.unsplash.com/photo-garage");
  });
});
