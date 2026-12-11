import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { load } from "cheerio";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

vi.mock("@/lib/config", () => ({
  SECRETS: {
    unsplashAccessKey: "test-unsplash-key",
  },
  FEATURES: {
    useUnsplash: true,
  },
}));

import { materializeImages } from "./image-materializer";
import { searchUnsplash } from "./unsplash-stock-photos";
import { STOCK_PHOTO_FALLBACK } from "./priority-stock-photo";
import { applyStockPhotoFallback, bindPriorityPhotoCrops, ensureRequestedOpeningPhoto, materializedOpeningImage } from "./stock-photo-sources";
import { homepagePhotoScope } from "./homepage-photo-scope";
import { addGalleryPhotoCredits } from "./gallery-photo-literals";
import { applyKnownImageReplacementsToContent } from "@/lib/utils/image-validator";
import { parseCodeProject, serializeCodeProject, type CodeFile } from "@/lib/gen/parser";
import { deriveBuildSpec } from "@/lib/gen/build-spec";
import { resolveBuildDesignPlan } from "@/lib/gen/build-spec/design-plan";
import { applyMaterializedPhotoCredits, runDeepImageMaterialization } from "@/lib/gen/stream/finalize-version/image-phase";
import { markDirectPriorityStockPhotos } from "./stock-photo-sources";
import type { OpeningImagePlan } from "@/lib/builder/design-plan";

function renderJsx(markup: string) {
  const code = ts.transpileModule(`const view = (${markup});`, { compilerOptions: { jsx: ts.JsxEmit.React } }).outputText;
  return renderToStaticMarkup(new Function("React", `${code}\nreturn view;`)(React));
}

const originalFetch = global.fetch;

describe("materializeImages", () => {
  beforeEach(() => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/search/photos")) {
        const query = new URL(url).searchParams.get("query") ?? "unknown";
        return new Response(
          JSON.stringify({
            results: [
              {
                urls: {
                  raw: `https://images.unsplash.com/${encodeURIComponent(query)}`,
                },
                links: {
                  download_location: `https://api.unsplash.com/photos/${encodeURIComponent(query)}/download`,
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    global.fetch = originalFetch;
  });

  it("keeps malformed placeholder encoding without aborting post-processing", async () => {
    const content = '<img src="/placeholder.svg?width=800&height=600&text=bad%ZZquery" />';

    const result = await materializeImages(content);

    expect(result).toMatchObject({ content, replacedCount: 0, skippedCount: 0 });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("searches for the literal stock-photo subject in a new site's code", async () => {
    const content =
      '<img src="/placeholder.svg?width=1440&height=900&text=brown%20bear%20cubs" alt="Brunbjörnsungar" />';

    const result = await materializeImages(content);

    expect(result).toMatchObject({ replacedCount: 1, searchHitCount: 1, fallbackCount: 0 });
    expect(result.content).toContain("https://images.unsplash.com/brown%20bear%20cubs");
    expect(vi.mocked(global.fetch).mock.calls.map(([url]) => String(url))).toContain(
      "https://api.unsplash.com/search/photos?query=brown%20bear%20cubs&per_page=1&orientation=landscape",
    );
  });

  it("leaves ordinary direct photos, user media and authored illustrations in place", async () => {
    const content = [
      '<img src="https://images.unsplash.com/photo-1530595467537-0b5996c41f2d" />',
      '<img src="https://example.com/our-photo.jpg" />',
      '<img src="/images/bear-illustration.svg" />',
    ].join("\n");

    expect(await materializeImages(content)).toMatchObject({
      content,
      replacedCount: 0,
      searchHitCount: 0,
      fallbackCount: 0,
    });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("replaces the local URL by position while preserving external URLs, CSS and JSX", async () => {
    const local = "/placeholder.svg?width=320&height=200&text=oak";
    const external = "https://cdn.example" + local;
    const code = (image: string) => [
      '<img src="' + external + '" />',
      '<img src="//cdn.example' + local + '" />',
      '<img src="https://cdn.example/redirect?next=' + local + '" />',
      '.hero{background:url(' + image + ');color:red}.next{display:grid}',
      '.alt{background:URL(  ' + image + '  ) center/cover}',
      "<Image src={'" + image + "'} alt='Eken' />",
      "<Image src={`" + image + "`} />",
    ].join("\n");
    const result = await materializeImages(code(local), { maxReplacements: 4 });

    expect(result.content).toBe(code("https://images.unsplash.com/oak?w=320&h=200&fit=crop&q=80"));
    expect(result.searchHitCount).toBe(4);
  });

  it("falls back to bounded dimensions for invalid placeholder sizes", async () => {
    const content =
      '<img src="/placeholder.svg?width=999999&height=-2&text=bounded+image" />';

    const result = await materializeImages(content);

    expect(result.content).toContain("?w=800&h=600&fit=crop&q=80");
  });

  it("limits how many placeholders are materialized per run", async () => {
    const content = [
      '<img src="/placeholder.svg?width=800&height=600&text=first+image" />',
      '<img src="/placeholder.svg?width=800&height=600&text=second+image" />',
      '<img src="/placeholder.svg?width=800&height=600&text=third+image" />',
    ].join("\n");

    const result = await materializeImages(content, { maxReplacements: 2 });

    expect(result.replacedCount).toBe(2);
    expect(result.skippedCount).toBe(1);
    expect(result.content).toContain("https://images.unsplash.com/first%20image");
    expect(result.content).toContain("https://images.unsplash.com/second%20image");
    expect(result.content).toContain('/placeholder.svg?width=800&height=600&text=third+image');
  });

  it("dedupes identical placeholders so only one search request is needed", async () => {
    const content = [
      '<img src="/placeholder.svg?width=800&height=600&text=hero+image" />',
      '<img src="/placeholder.svg?width=800&height=600&text=hero+image" />',
    ].join("\n");

    const result = await materializeImages(content, { maxReplacements: 2 });

    expect(result.replacedCount).toBe(2);
    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    const searchCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes("/search/photos"),
    );
    expect(searchCalls).toHaveLength(1);
  });

  it("processes each selected placeholder exactly once under concurrent resolution", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/search/photos")) {
        const query = new URL(url).searchParams.get("query") ?? "unknown";
        const delayMs =
          query === "first image" ? 30 : query === "second image" ? 5 : 15;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return new Response(
          JSON.stringify({
            results: [
              {
                urls: {
                  raw: `https://images.unsplash.com/${encodeURIComponent(query)}`,
                },
                links: {
                  download_location: `https://api.unsplash.com/photos/${encodeURIComponent(query)}/download`,
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const content = [
      '<img src="/placeholder.svg?width=800&height=600&text=first+image" />',
      '<img src="/placeholder.svg?width=800&height=600&text=second+image" />',
      '<img src="/placeholder.svg?width=800&height=600&text=third+image" />',
    ].join("\n");

    const result = await materializeImages(content, { maxReplacements: 3 });

    expect(result.replacedCount).toBe(3);
    expect(result.skippedCount).toBe(0);
    expect(result.content).toContain("https://images.unsplash.com/first%20image");
    expect(result.content).toContain("https://images.unsplash.com/second%20image");
    expect(result.content).toContain("https://images.unsplash.com/third%20image");

    const searchCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes("/search/photos"),
    );
    expect(searchCalls).toHaveLength(3);
  });

  it("uses fallback image and reports reason on 401 (invalid key)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Unauthorized", { status: 401 })),
    );

    const content =
      '<img src="/placeholder.svg?width=800&height=600&text=hero+banner" />';

    const result = await materializeImages(content, { maxReplacements: 1 });

    expect(result.replacedCount).toBe(1);
    expect(result).toMatchObject({ searchHitCount: 0, fallbackCount: 1 });
    expect(result.content).toContain("images.unsplash.com/photo-");
    expect(result.content).not.toContain("placeholder.svg");
  });

  it("uses fallback image and reports reason on 429 (rate limited)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Too Many Requests", { status: 429 })),
    );

    const content =
      '<img src="/placeholder.svg?width=400&height=400&text=product+shot" />';

    const result = await materializeImages(content, { maxReplacements: 1 });

    expect(result.replacedCount).toBe(1);
    expect(result.content).toContain("images.unsplash.com/photo-");
    expect(result.content).not.toContain("placeholder.svg");
  });

  it.each([
    ["0", "rate_limited"],
    ["12", "invalid_key_or_unauthorized"],
  ])("reads the remaining quota when a photo search returns 403 (%s left)", async (remaining, failReason) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, {
      status: 403, headers: { "x-ratelimit-remaining": remaining },
    })));
    await expect(searchUnsplash("seedlings", "test-key", "landscape")).resolves.toEqual({ photos: [], failReason });
  });

  it("preserves explicitly typed audio and video descriptors in a mixed media archive", async () => {
    const fetchPhoto = vi.fn();
    vi.stubGlobal("fetch", fetchPhoto);
    const content = serializeCodeProject([{
      path: "app/page.tsx", language: "tsx",
      content: [
        "const clips = [",
        '  { type: "audio", src: "/placeholder.svg?text=oral+history", caption: "Intervjun" },',
        '  { mediaType: "video/mp4", src: "/placeholder.svg?text=workshop+film", caption: "Besöket" },',
        "];",
        "export default function Page(){return <audio controls src={clips[0].src} />}",
      ].join("\n"),
    }]);
    const result = await materializeImages(content);
    expect(result.content).toBe(content);
    expect(fetchPhoto).not.toHaveBeenCalled();
  });

  it("uses fallback image on network error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("Network failure");
      }),
    );

    const content =
      '<img src="/placeholder.svg?width=800&height=600&text=landscape+photo" />';

    const result = await materializeImages(content, { maxReplacements: 1 });

    expect(result.replacedCount).toBe(1);
    expect(result.content).toContain("images.unsplash.com/photo-");
    expect(result.content).not.toContain("placeholder.svg");
  });

  it("rejects untrusted image and tracking URLs from the provider response", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/search/photos")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                urls: { raw: "https://evil.example/stolen-image" },
                links: { download_location: "https://evil.example/steal-key" },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await materializeImages(
      '<img src="/placeholder.svg?width=800&height=600&text=hero+banner" />',
      { maxReplacements: 1 },
    );

    expect(result.content).not.toContain("evil.example");
    expect(result.content).toContain("images.unsplash.com/photo-");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("evil.example"))).toBe(false);
  });

  it("does not forward the Unsplash key to an untrusted tracking URL", async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("/search/photos")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                urls: { raw: "https://images.unsplash.com/photo-safe" },
                links: { download_location: "https://evil.example/steal-key" },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await materializeImages(
      '<img src="/placeholder.svg?width=800&height=600&text=hero+banner" />',
      { maxReplacements: 1 },
    );

    expect(result.content).toContain("https://images.unsplash.com/photo-safe");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("evil.example"))).toBe(false);
  });

  const heroPhoto = "/placeholder.svg?role=hero&width=1440&height=900&mobileWidth=375&mobileHeight=500&text=choir+rehearsal+room&avoid=concert+audience+stage+performance";
  const photo = (slug: string, alt_description: string, width = 3000, height = 2200) => ({
    urls: { raw: `https://images.unsplash.com/photo-${slug}?ixid=sample` },
    alt_description, width, height,
    user: { name: "Anna Olsson", links: { html: "https://unsplash.com/@anna" } },
  });

  it("compares the preferred ID, setting and feasible mobile crops before selecting a hero", async () => {
    const fetchMock = vi.fn(async (input: string | URL, options?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === "/photos/preferred-id") {
        return Response.json(photo("audience", "Concert audience at a choir rehearsal event"));
      }
      if (url.pathname === "/search/photos") {
        return Response.json({ results: [
          photo("audience", "Concert audience at a choir rehearsal event"),
          photo("panorama", "Choir rehearsal room", 9000, 900),
          photo("rehearsal", "Choir rehearsal in a small rehearsal room"),
        ]});
      }
      expect(options?.headers).toEqual({ Range: "bytes=0-63" });
      return new Response(Uint8Array.of(0xff, 0xd8, 0xff, ...Array(9).fill(0)), {
        headers: { "content-type": "image/jpeg" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const input = `<img src="${heroPhoto}&preferred=preferred-id" alt="Körrepetition" />`;
    const result = await materializeImages(input);
    expect(result).toMatchObject({ searchHitCount: 1, fallbackCount: 0 });
    expect(result.content).toContain("photo-rehearsal?ixid=sample&w=1440&fit=max&q=80");
    const calls = fetchMock.mock.calls.map(([url]) => new URL(url).pathname);
    expect(calls).toEqual(["/photos/preferred-id", "/search/photos", "/photo-rehearsal"]);
  });

  it.each(["no results", "broken source"] as const)("uses local fallback for %s", async (scenario) => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      if (String(input).includes("/search/photos")) {
        return Response.json({ results: scenario === "no results" ? [] : [
          photo("broken", "Choir rehearsal in a small room"),
        ]});
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const result = await materializeImages(`<img src="${heroPhoto}" alt="Körrepetition" />`);
    expect(result).toMatchObject({ searchHitCount: 0, fallbackCount: 1 });
    expect(result.content).toContain(STOCK_PHOTO_FALLBACK);
    expect(result.content).not.toContain("images.unsplash.com");
    expect(result.resolvedUrls.size).toBe(0);
    const markup = renderJsx(applyStockPhotoFallback(`<section><h1>Vår kör</h1><a href="/kontakt">Kontakta oss</a>${result.content}</section>`));
    expect(markup).toContain('<div aria-hidden="true" data-stock-photo-fallback="graphic"');
    expect(markup).toContain("min-height:clamp(10rem, 26vw, 23rem)");
    expect(markup).toContain("background-color:color-mix(in srgb, currentColor 6%, transparent)");
    expect(markup).not.toContain("192724");
    expect(markup).not.toContain("data:image/svg+xml");
    expect(markup).toContain('<h1>Vår kör</h1><a href="/kontakt">Kontakta oss</a>');
    expect(markup).not.toContain("<img");
  });

  // Build V1 2026-12-11: "table tennis" in avoid struck every tennis photo and the
  // slot got the empty panel. The padel photo ranks first unless avoid strikes it.
  it("keeps the tennis photo when a tennis slot avoids table tennis", async () => {
    const v1Slot = "/placeholder.svg?role=gallery-lead&width=620&height=320&mobileWidth=390&mobileHeight=160&text=close-up%20of%20a%20tennis%20racket%20and%20tennis%20balls%20beside%20a%20white%20tennis%20court%20line%20in%20natural%20daylight&avoid=padel%20badminton%20table%20tennis";
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => new URL(input).hostname === "api.unsplash.com"
      ? Response.json({ results: [
        photo("padel", "close-up of a padel racket and tennis balls beside a white tennis court line in natural daylight"),
        photo("tennis", "close-up of a tennis racket and tennis balls beside a white tennis court line in natural daylight"),
      ]})
      : new Response(Uint8Array.of(0xff, 0xd8, 0xff, ...Array(9).fill(0)), { headers: { "content-type": "image/jpeg" } })));
    const result = await materializeImages(`<figure data-stock-photo-frame><Image src="${v1Slot}" alt="Tennisracket" /></figure>`);
    expect(result).toMatchObject({ searchHitCount: 1, fallbackCount: 0 });
    expect(result.content).toContain("photo-tennis");
    expect(result.content).not.toContain("photo-padel");

    const named = vi.fn(async (input: string | URL) => new URL(input).hostname === "api.unsplash.com"
      ? Response.json(photo("chosen", "a tennis racket on a hard court"))
      : new Response(Uint8Array.of(0xff, 0xd8, 0xff, ...Array(9).fill(0)), { headers: { "content-type": "image/jpeg" } }));
    vi.stubGlobal("fetch", named);
    const chosen = await materializeImages(`<figure data-stock-photo-frame><Image src="${v1Slot}&preferred=abcdef123" alt="Tennisracket" /></figure>`,
      { originalPrompt: "Använd unsplash id abcdef123 i galleriet" });
    expect(named.mock.calls.map(([url]) => new URL(url).pathname)).toContain("/photos/abcdef123");
    expect(chosen.content).toContain("photo-chosen");
  });

  it("uses the chosen customer image in the rendered picture on both screen sizes", async () => {
    const customer = "https://example.com/kundfoto.jpg";
    const opening = {
      route: "/" as const, section: "hero" as const, requestedSubject: "repetition", fallback: "graphic" as const,
      selected: { source: "customer-upload" as const, url: customer,
        desktop: { width: 1440, height: 900, position: "center" as const },
        mobile: { width: 375, height: 500, position: "center" as const } },
    };
    const input = `<picture><source media="(max-width: 767px)" srcSet="https://example.com/other-photo.jpg" /><img alt="Körrepetition" src="${heroPhoto}" /></picture>`;
    const result = await materializeImages(input, { openingImage: opening });
    const content = bindPriorityPhotoCrops(result.content, result.priorityPhotos ?? []);
    const markup = renderJsx(content);
    expect(markup).toContain(`src="${customer}"`);
    expect(markup).toContain(`srcSet="${customer}"`);
    expect(markup).toContain("aspect-ratio:1440/900");
    expect(markup).toContain("@media(max-width:767px)");
    expect(markup).toContain("aspect-ratio:375/500");
    expect(markup).not.toContain("other-photo");
    expect(global.fetch).not.toHaveBeenCalled();
    expect(materializedOpeningImage([{ path: "app/page.tsx", content }], opening)).toEqual(opening.selected);

    const broken = applyKnownImageReplacementsToContent(content, { [customer]: "/api/placeholder?w=1200&h=800" });
    const recovered = renderJsx(broken.content);
    expect(recovered).toContain('data-stock-photo-fallback="graphic"');
    expect(recovered).not.toContain("placeholder");
    expect(recovered).not.toContain("<picture");
    expect(materializedOpeningImage([{ path: "app/page.tsx", content: broken.content }], opening)).toBeNull();
  });

  it("binds the home-only component while keeping the project hero and shared header separate", async () => {
    const home = "https://example.com/home.jpg";
    const logo = "https://example.com/logo.jpg";
    const ownProject = "https://example.com/project.jpg";
    const opening = {
      route: "/" as const, section: "hero" as const, requestedSubject: "repetition", fallback: "graphic" as const,
      selected: { source: "customer-choice" as const, url: home,
        desktop: { width: 1440, height: 900, position: "center" as const },
        mobile: { width: 375, height: 500, position: "center" as const } },
    };
    const file = (path: string, content: string): CodeFile => ({ path, content, language: "tsx" });
    const files = [
      file("app/page.tsx", 'import { Opening } from "@/components/opening"; export default () => <Opening />'),
      file("app/layout.tsx", 'import { Header } from "@/components/header"; export default ({children}) => <><Header />{children}</>'),
      file("components/opening.tsx", `export const Opening = () => <img src="${heroPhoto}" data-stock-photo-role="hero" />`),
      file("components/header.tsx", `export const Header = () => <img src="${logo}" data-stock-photo-role="hero" alt="Logotyp" />`),
      file("app/projekt/page.tsx", `export default () => <><img src="${ownProject}" data-stock-photo-role="hero" /><img src="/placeholder.svg?role=hero&text=wood+workshop" /></>`),
    ];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) =>
      new URL(input).hostname === "api.unsplash.com" ? Response.json({ results: [photo("workshop", "wood workshop")] })
        : new Response(Uint8Array.of(0xff, 0xd8, 0xff, ...Array(9).fill(0)), { headers: { "content-type": "image/jpeg" } })));
    const candidate = markDirectPriorityStockPhotos(serializeCodeProject(files), [], "", opening);
    const result = await materializeImages(candidate, { openingImage: opening });
    const final = parseCodeProject(bindPriorityPhotoCrops(result.content, result.priorityPhotos ?? [])).files;
    expect(final.find(({ path }) => path === "components/opening.tsx")?.content).toContain(home);
    expect(final.find(({ path }) => path === "components/header.tsx")?.content).toEqual(files[3].content);
    const project = final.find(({ path }) => path === "app/projekt/page.tsx")?.content;
    expect(project).toContain("photo-workshop");
    expect(project).toContain(ownProject);
    expect(project).not.toContain(home);
    expect(materializedOpeningImage(final, opening)).toEqual(opening.selected);
  });

  it.each(["missing photo", "other motif"])("searches the planned subject before the fallback for %s", async (scenario) => {
    const opening = {
      route: "/" as const, section: "hero" as const, requestedSubject: "wood workshop", fallback: "graphic" as const, selected: null,
    };
    const heading = "<h1>Verkstaden</h1><a href='/kontakt'>Kontakta oss</a>";
    const alternate = scenario === "other motif" ? '<img src="/placeholder.svg?role=hero&text=concert" alt="Konsert" />' : "";
    const page = `export default () => <section>${heading}${alternate}</section>`;
    const candidate = serializeCodeProject([{ path: "app/page.tsx", language: "tsx", content: page }]);
    const fetchMock = vi.fn(async (_input: string | URL) => Response.json({ results: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const scope = homepagePhotoScope(candidate);
    const result = await materializeImages(ensureRequestedOpeningPhoto(candidate, opening, scope), { openingImage: opening });
    const final = parseCodeProject(applyStockPhotoFallback(result.content)).files[0].content;
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).searchParams.get("query"))).toEqual(["wood workshop"]);
    expect(final).toContain("<h1>Verkstaden</h1>");
    expect(final).toContain("<a href='/kontakt'>Kontakta oss</a>");
    expect(final).not.toContain("Konsert");
    if (scenario === "other motif") {
      // The model's own slot keeps the layout's photo area as a quiet panel.
      expect(final).toContain('data-stock-photo-fallback="graphic"');
    } else {
      // The opening this phase inserted leaves no trace without a photo.
      expect(final).toBe(page);
    }
  });

  it.each(["copy edit", "fresh build", "current photo order", "photo order with a mounted hero",
    "photo order with an unused hero import", "photo order with an unused hero export"] as const)(
    "materializes only a new opening requested by the %s",
    async (scenario) => {
      const file = (path: string, content: string): CodeFile => ({ path, content, language: "tsx" });
      const page = file("app/page.tsx", `export default () => <section><h1>Ny rubrik</h1></section>`);
      const mounted = { ...page, content: 'import { HeroPhoto } from "@/components/hero-photo"; export default () => <section><h1>Ny rubrik</h1><HeroPhoto /></section>' };
      const savedHero = file("components/hero-photo.tsx", 'export const HeroPhoto = () => <img data-sajtmaskin-hero-media src="https://example.com/approved.jpg" alt="Godkänt foto" />; export const StoryLead = () => <p>Redaktionens innehåll</p>;');
      const shell = file("app/layout.tsx", 'export default function Layout({ children }: { children: React.ReactNode }) { return <html><body><header><img src="https://example.com/workshop-brand.jpg" alt="Verkstaden" fetchPriority="high" /></header>{children}</body></html>; }');
      const imageOrder = "Använd en ny herobild med en träverkstad.";
      const base = { brief: { imagery: { needsImages: true, suggestedSubjects: ["wood workshop"] } },
        decisions: [], excludedCapabilities: [], routes: ["/"], considerCompositions: true };
      const priorPlan = resolveBuildDesignPlan({ ...base, mode: "init" })!;
      expect(priorPlan.composition?.direction).toBe("image-led");
      const explicit = scenario.includes("photo order");
      const generationMode = scenario === "fresh build" ? "init" : "followUp";
      const originalPrompt = explicit ? imageOrder : scenario === "copy edit" ? "Ändra rubriken till Ny rubrik." : "Bygg en webbplats med ett foto av en träverkstad.";
      const designPlan = generationMode === "init" ? priorPlan : resolveBuildDesignPlan({
        ...base, mode: "followUp", priorPlan, considerCompositions: false,
        decisions: explicit ? [{
          action: "change", aspect: "imagery", route: "/", section: "hero", direction: null,
          description: "wood workshop", evidence: imageOrder,
        }] : [],
      });
      const buildSpec = { ...deriveBuildSpec({
        prompt: originalPrompt, buildIntent: "website", generationMode, resolvedScaffold: null,
        routePlan: {
          provenance: { primarySource: "prompt", sources: ["prompt"] },
          siteType: "one-page", reason: "fixture",
          routes: [{ path: "/", name: "Home", intent: "Landing page", required: true }],
        },
        preGenerationContracts: {
          contracts: { dataMode: "none", integrations: [], envVars: [] },
          unresolvedDecisions: [],
        },
      }), designPlan };
      const fetchMock = vi.fn(async (input: string | URL) =>
        new URL(input).hostname === "api.unsplash.com" ? Response.json({ results: [photo("workshop", "wood workshop")] })
          : new Response(Uint8Array.of(0xff, 0xd8, 0xff, ...Array(9).fill(0)), { headers: { "content-type": "image/jpeg" } }));
      vi.stubGlobal("fetch", fetchMock);
      const keepMounted = scenario === "copy edit" || scenario === "photo order with a mounted hero";
      const generated = keepMounted ? mounted
        : scenario === "photo order with an unused hero import" ? { ...mounted, content: mounted.content.replace("<HeroPhoto />", "") }
        : scenario === "photo order with an unused hero export" ? { ...mounted, content: mounted.content.replaceAll("HeroPhoto", "StoryLead") }
        : page;
      const content = serializeCodeProject([generated]);
      const result = await runDeepImageMaterialization({
        content, buildSpec, originalPrompt, maxReplacements: 3,
        previousFiles: generationMode === "followUp" ? [shell, mounted, savedHero] : undefined,
      });
      if (keepMounted) {
        expect(result.content).toBe(content);
        expect(fetchMock).not.toHaveBeenCalled();
      } else {
        expect(result.content).toContain("/photo-workshop");
        expect(result.content.match(/<img\b/g)).toHaveLength(1);
        expect(fetchMock.mock.calls.filter(([url]) => new URL(url).pathname === "/search/photos")).toHaveLength(1);
      }
    },
  );

  it("recognizes an exact customer photo already marked by the homepage hero contract", () => {
    const url = "https://example.com/chosen-photo.jpg";
    const opening = {
      route: "/" as const, section: "hero" as const, requestedSubject: null, fallback: "graphic" as const,
      selected: { source: "customer-choice" as const, url,
        desktop: { width: 1440, height: 900, position: "center" as const },
        mobile: { width: 375, height: 500, position: "center" as const } },
    };
    const files = [{ path: "app/page.tsx", language: "tsx", content:
      `export default () => <section data-sajtmaskin-hero><h1>Titel</h1><figure data-sajtmaskin-hero-media><img src="${url}" alt="Vald bild" /></figure></section>` }];
    const project = serializeCodeProject(files);
    expect(markDirectPriorityStockPhotos(project, [], "", opening)).toBe(project);
    expect(materializedOpeningImage(files, opening)).toEqual(opening.selected);
  });

  it("binds a matching credited gallery image and keeps customer and fallback frames distinct", async () => {
    const source = `
const photos = [
  { src: "/placeholder.svg?text=white+flowers+vase&width=1000&height=620", alt: "Vita blommor", caption: "Blommorna står i en vas." },
  { src: "https://example.com/kundfoto.jpg", alt: "Kundens foto", caption: "Kundens bildtext." },
  { src: "/placeholder.svg?text=young+seedlings+terracotta+pots+potting+bench", alt: "Småplantor", caption: "Småplantor i krukor." },
  { src: "/placeholder.svg?text=frost+covered+dried+flower+stems+winter+garden", alt: "Frostig stjälk", caption: "Frost på torra stjälkar." },
  { src: "/placeholder.svg?text=budget+limit", alt: "Bild utanför budget", caption: "Utanför budget." },
];
const frame = 0;
const view = <figure><img src={photos[frame].src} alt={photos[frame].alt} /><figcaption>{photos[frame].caption}</figcaption></figure>;
`;
    const fetchMock = vi.fn(async (value: string | URL) => {
      const request = new URL(value);
      if (request.hostname === "api.unsplash.com") {
        const query = request.searchParams.get("query") ?? "";
        return Response.json({ results: [query.includes("flowers")
          ? photo("vase", "white flowers in a glass vase")
          : query.includes("frost") ? photo("frost", "a black and white photo of frost on dried stems")
            : photo("watering-can", "a yellow watering can sits on grass")] });
      }
      return new Response(Uint8Array.of(0xff, 0xd8, 0xff, ...Array(9).fill(0)), { headers: { "content-type": "image/jpeg" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const input = serializeCodeProject([{ path: "app/page.tsx", content: source, language: "tsx" }]);
    const outcome = await materializeImages(input, { maxReplacements: 3 });
    const credited = addGalleryPhotoCredits(outcome.content, outcome.galleryCredits, outcome.galleryFallbacks);
    const result = parseCodeProject(credited).files[0].content;
    const renderFrame = (frame: number) => {
      const generated = ts.transpileModule(result.replace("const frame = 0;", `const frame = ${frame};`), {
        compilerOptions: { jsx: ts.JsxEmit.React },
      }).outputText;
      return renderToStaticMarkup(new Function("React", `${generated}\nreturn view;`)(React));
    };
    expect(outcome).toMatchObject({ searchHitCount: 2, fallbackCount: 2, skippedCount: 1 });
    expect(renderFrame(0)).toContain("Anna Olsson");
    expect(renderFrame(0)).toContain("https://unsplash.com/@anna");
    expect(renderFrame(0)).toContain("Blommorna står i en vas.");
    expect(renderFrame(1)).toContain("https://example.com/kundfoto.jpg");
    expect(renderFrame(1)).toContain("Kundens bildtext.");
    expect(renderFrame(1)).not.toContain("Anna Olsson");
    expect(renderFrame(2)).toContain("data:image/svg+xml");
    expect(renderFrame(2)).toContain("Småplantor i krukor.");
    expect(renderFrame(2)).toContain('alt=""');
    expect(renderFrame(2)).toContain('role="status">Illustration');
    expect(renderFrame(3)).toContain("/photo-frost");
    expect(renderFrame(3)).toContain("Frost på torra stjälkar.");
    expect(renderFrame(4)).toContain("data:image/svg+xml");
    expect(fetchMock.mock.calls.some(([value]) => new URL(value).pathname === "/photo-watering-can")).toBe(false);
    expect(fetchMock.mock.calls.some(([value]) => new URL(value).searchParams.get("query")?.includes("budget"))).toBe(false);
    expect(addGalleryPhotoCredits(credited, outcome.galleryCredits, outcome.galleryFallbacks)).toBe(credited);
  });

  it("merges later gallery attribution, adds a new slot, and keeps list keys and unrelated images", () => {
    const first = "https://images.unsplash.com/photo-first";
    const later = "https://images.unsplash.com/photo-later";
    const third = "https://images.unsplash.com/photo-third";
    const customer = "https://example.com/kund.jpg";
    const credit = (name: string) => ({ name, profile: `https://unsplash.com/@${name.toLowerCase()}` });
    const source = `"use client";
const photos = [{ src: "${first}", caption: "Första" }, { src: "${customer}", caption: "Kundens" }];
const profile = { src: "https://example.com/avatar.jpg" };
const view = <section>{photos.map((photo) => <img key={photo.src} src={photo.src} alt={photo.caption} />)}<img src={profile.src} className="avatar" /></section>;`;
    const input = serializeCodeProject([{ path: "app/page.tsx", content: source, language: "tsx" }]);
    const firstTurn = addGalleryPhotoCredits(input, new Map([[first, credit("Anna")]]));
    const nextTurn = firstTurn.replace('const profile =',
      `const additional = [{src: "${third}", caption: "Tredje"}];\nconst profile =`)
      .replace('caption: "Kundens" }]', `caption: "Kundens" }, { src: "${later}", caption: "Andra" }]`)
      .replace("</section>", "{additional.map((item) => <img key={item.src} src={item.src} alt={item.caption} />)}</section>");
    const incoming = new Map([[later, credit("Bertil")], [third, credit("Cilla")]]);
    const result = addGalleryPhotoCredits(nextTurn, incoming);
    const file = parseCodeProject(result).files[0].content;
    expect(file).toContain('<img src={profile.src} className="avatar" />');
    expect(file).toContain('<SajtmaskinGalleryFragment key={photo.src}>');
    expect(file).toContain('key={item.src}');
    expect(file).toMatch(/^"use client";\r?\nimport \{ Fragment as SajtmaskinGalleryFragment \}/);
    expect(file.match(/data-sajtmaskin-gallery-photo-credit/g)).toHaveLength(2);
    const javascript = ts.transpileModule(file, {
      compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const view = new Function("React", "require", "exports", `${javascript}\nreturn view;`)(React, () => React, {});
    expect(view.props.children[0].map((node: { key: string }) => node.key)).toEqual([first, customer, later]);
    const markup = renderToStaticMarkup(view);
    for (const author of ["Anna", "Bertil", "Cilla"]) expect(markup).toContain(`>${author}</a>`);
    expect(markup).toContain(customer);
    expect(addGalleryPhotoCredits(result, incoming)).toBe(result);
  });

  it("keeps attribution outside a linked image in a filtered keyed gallery", () => {
    const url = "https://images.unsplash.com/photo-linked";
    const source = `const photos = [{ src: "${url}", caption: "Kundens bildtext" }];
const view = <section>{photos.filter(Boolean).map(credit => <a key={credit.src} href={credit.src} data-gallery-open><span>Visa bild</span><img src={credit.src} alt={credit.caption} /></a>)}</section>;`;
    const input = serializeCodeProject([{ path: "app/page.tsx", content: source, language: "tsx" }]);
    const credits = new Map([[url, { name: "Anna Olsson", profile: "https://unsplash.com/@anna" }]]);
    const output = addGalleryPhotoCredits(input, credits);
    const file = parseCodeProject(output).files[0].content;
    const javascript = ts.transpileModule(file, {
      compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const view = new Function("React", "require", "exports", `${javascript}\nreturn view;`)(React, () => React, {});
    expect(view.props.children[0].key).toBe(url);
    const markup = renderToStaticMarkup(view);
    const html = load(markup);
    const link = html("[data-gallery-open]");
    const credit = html("[data-sajtmaskin-gallery-photo-credit]");
    expect(link.attr("href")).toBe(url);
    expect(link.find("img").attr("alt")).toBe("Kundens bildtext");
    expect(link.find("span").text()).toBe("Visa bild");
    expect(credit.prev().is("[data-gallery-open]")).toBe(true);
    expect(credit.parents("a, button").length).toBe(0);
    expect(credit.find("a").map((_index, anchor) => html(anchor).text()).get()).toEqual(["Anna Olsson", "Unsplash"]);
    expect(addGalleryPhotoCredits(output, credits)).toBe(output);
  });

  it("keeps authored control content intact when lifting the credit would cross a callback scope", () => {
    const url = "https://images.unsplash.com/photo-section";
    const source = `const photos = [{ src: "${url}", caption: "Kundens bildtext" }];
const view = <a href="/gallery">{photos.filter(Boolean).map(photo => <img key={photo.src} src={photo.src} alt={photo.caption} />)}</a>;`;
    const input = serializeCodeProject([{ path: "app/page.tsx", content: source, language: "tsx" }]);
    const credits = new Map([[url, { name: "Anna Olsson", profile: "https://unsplash.com/@anna" }]]);
    expect(addGalleryPhotoCredits(input, credits)).toBe(input);
  });

  it("uses the provider alt for gallery ranking and can select a matching photo beyond the first three", async () => {
    const fetchMock = vi.fn(async (value: string | URL) => {
      const request = new URL(value);
      if (request.hostname === "api.unsplash.com") {
        expect(request.searchParams.get("query")).toBe("hands holding dark potting soil");
        expect(request.searchParams.get("per_page")).toBe("10");
        return Response.json({ results: [
          { ...photo("marketing", "yellow watering can"), description: "hands holding dark potting soil" },
          ...Array.from({ length: 5 }, (_, i) => photo(`irrelevant-${i}`, "a bank of clouds")),
          photo("soil", "hands holding dark soil"),
        ]});
      }
      expect(request.pathname).toBe("/photo-soil");
      return new Response(Uint8Array.of(0xff, 0xd8, 0xff, ...Array(9).fill(0)), { headers: { "content-type": "image/jpeg" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const input = 'const photos = [{ src: "/placeholder.svg?text=close+up+hands+holding+dark+potting+soil", caption: "Jord i händerna" }];';
    const result = await materializeImages(input);
    expect(result.content).toContain("/photo-soil");
    expect(fetchMock.mock.calls.filter(([url]) => new URL(url).pathname === "/search/photos")).toHaveLength(1);
  });

  it("prioritizes the opening ahead of secondary photos and caps provider calls per build", async () => {
    const input = [
      '<img src="/placeholder.svg?text=secondary" />',
      `<img src="${heroPhoto}" />`,
      `<img src="${heroPhoto.replace("role=hero", "role=gallery-lead")}&mood=warm" />`,
      `<img src="${heroPhoto}&mood=dramatic" />`,
    ].join("\n");
    const result = await materializeImages(input, { maxReplacements: 2 });
    expect(result).toMatchObject({ skippedCount: 1, fallbackCount: 3 });
    expect(vi.mocked(global.fetch).mock.calls.filter(([url]) => String(url).includes("/search/photos"))).toHaveLength(2);
  });
});

// Campaign builds 2026-12-09: the brief asked for an opening photo, the model drew
// its own illustration, and the image phase still put a dark box under the h1.
describe("opening image in the first view", () => {
  const subject = "wood workshop";
  const file = (path: string, content: string): CodeFile => ({ path, content, language: "tsx" });
  const photo = (slug: string, alt_description: string) => ({
    urls: { raw: `https://images.unsplash.com/photo-${slug}?ixid=sample` }, alt_description, width: 3000, height: 2200,
    user: { name: "Anna Olsson", links: { html: "https://unsplash.com/@anna" } },
  });
  const stubSearch = (results: unknown[]) => {
    const fetchMock = vi.fn(async (input: string | URL) => new URL(input).hostname === "api.unsplash.com"
      ? Response.json({ results })
      : new Response(Uint8Array.of(0xff, 0xd8, 0xff, ...Array(9).fill(0)), { headers: { "content-type": "image/jpeg" } }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const imageLedBuild = (generationMode: "init" | "followUp", prompt: string, selected: OpeningImagePlan["selected"] = null) => {
    const base = { brief: { imagery: { needsImages: true, suggestedSubjects: [subject] } },
      decisions: [], excludedCapabilities: [], routes: ["/"], considerCompositions: true };
    const initPlan = resolveBuildDesignPlan({ ...base, mode: "init" })!;
    const plan = generationMode === "init" ? initPlan
      : resolveBuildDesignPlan({ ...base, mode: "followUp", priorPlan: initPlan, considerCompositions: false })!;
    expect(plan.composition?.direction).toBe("image-led");
    expect(plan.imagery?.opening.requestedSubject).toBe(subject);
    const buildSpec = deriveBuildSpec({
      prompt, buildIntent: "website", generationMode, resolvedScaffold: null,
      routePlan: {
        provenance: { primarySource: "prompt", sources: ["prompt"] }, siteType: "one-page", reason: "fixture",
        routes: [{ path: "/", name: "Home", intent: "Landing page", required: true }],
      },
      preGenerationContracts: { contracts: { dataMode: "none", integrations: [], envVars: [] }, unresolvedDecisions: [] },
    });
    return { ...buildSpec, designPlan: { ...plan, imagery: { opening: { ...plan.imagery!.opening, selected } } } };
  };
  // Mirrors finalize fast-path phase 2 and the credit pass that always follows it.
  async function finalizeImages(files: CodeFile[], buildSpec: ReturnType<typeof imageLedBuild>, previousFiles?: CodeFile[], originalPrompt = "Bygg en sajt.") {
    const content = serializeCodeProject(files);
    const result = await runDeepImageMaterialization({ content, buildSpec, previousFiles, originalPrompt, maxReplacements: 3 });
    const final = applyMaterializedPhotoCredits(result.replacedCount > 0 ? result.content : content, result);
    return new Map(parseCodeProject(final).files.map(({ path, content: text }) => [path, text]));
  }
  const hero = (inner: string, imports = "") => `${imports}
export default function HomePage() {
  return (
    <>
      <section id="startsida" aria-labelledby="hero-heading">
        <div className="grid lg:grid-cols-2">
          <div className="pb-1">
            <span className="badge"><span aria-hidden="true" className="size-1.5 rounded-full" />Lokalt och nära</span>
            <h1 id="hero-heading">Trädfällning i Västervik.</h1>
            <p>Vi hjälper dig med trädfällning och skötsel av skog och mark.</p>
            <a href="#offert">Be om en offert</a>
          </div>
          ${inner}
        </div>
      </section>
      <section id="tjanster"><h2>Våra tjänster</h2><p>Trädfällning och beskärning.</p></section>
    </>
  );
}`;
  const illustration = file("components/woodland-print.tsx", `export function WoodlandPrint() {
  return (
    <figure className="relative isolate overflow-hidden rounded-[18px]">
      <svg viewBox="0 0 840 500" role="img" aria-labelledby="woodland-title" className="block aspect-[1.56] h-auto w-full">
        <title id="woodland-title">Skog vid en sjö</title>
        <path d="M0 0h840v500H0z" fill="#e9ecdf" />
      </svg>
      <figcaption>Illustrationsbild</figcaption>
    </figure>
  );
}`);
  const illustratedPage = file("app/page.tsx", hero("<WoodlandPrint />", 'import { WoodlandPrint } from "@/components/woodland-print";'));
  const legacyGraphic = `<div aria-hidden="true" data-stock-photo-fallback="graphic" style={{minHeight:"clamp(10rem, 26vw, 23rem)", width:"100%", backgroundColor:"#192724", backgroundImage:${JSON.stringify(`url("${STOCK_PHOTO_FALLBACK}")`)}, backgroundPosition:"center", backgroundSize:"cover"}} />`;
  // Tailwind scans this file: an arbitrary class written out whole would become
  // a real CSS rule in the app build, so the fixtures assemble it.
  const arbitrary = (utility: string, value: string) => [utility, "-[", value, "]"].join("");

  it("keeps the site's own illustration as the opening and inserts no photo", async () => {
    const fetchMock = stubSearch([photo("workshop", "wood workshop")]);
    const final = await finalizeImages([illustratedPage, illustration], imageLedBuild("init", "Bygg en sajt."));
    expect(final.get("app/page.tsx")).toBe(illustratedPage.content);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("removes an inserted opening that found no photo instead of drawing a box", async () => {
    stubSearch([]);
    const page = file("app/page.tsx", hero(""));
    const final = await finalizeImages([page], imageLedBuild("init", "Bygg en sajt."));
    expect(final.get("app/page.tsx")).toBe(page.content);
  });

  it("places a found photo when the first view only has a logo, icons and a background pattern", async () => {
    stubSearch([photo("workshop", "wood workshop")]);
    const pattern = `<svg aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 h-full w-full"><defs><pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M0 40V0h40" fill="none" stroke="currentColor" /></pattern></defs><rect width="100%" height="100%" fill="url(#grid)" /><rect width="100%" height="100%" fill="url(#grid)" opacity=".5" /></svg>`;
    const extras = `<div>${pattern}<img src="/logo.svg" alt="Träd för Tjust logotyp" className="h-10 w-auto" /><svg aria-hidden="true" className="size-4"><path d="M5 12h14" /></svg></div>`;
    const final = (await finalizeImages([file("app/page.tsx", hero(extras))], imageLedBuild("init", "Bygg en sajt."))).get("app/page.tsx")!;
    expect(final).toMatch(/<\/h1><figure data-stock-photo-frame data-stock-photo-inserted>(?:(?!<\/figure>)[\s\S])*<img src=\{"https:\/\/images\.unsplash\.com\/photo-workshop/);
    expect(final).toContain("<p>Vi hjälper dig med trädfällning");
    expect(final).not.toContain("data-stock-photo-fallback");
  });

  const woodlandImport = 'import { WoodlandPrint } from "@/components/woodland-print";';
  const flatMain = (subtitle: string) => `${woodlandImport}
export default function HomePage() {
  return (
    <main>
      <div className="hero">
        <h1 id="hero-heading">Trädfällning i Västervik.</h1>${subtitle}
        <p>Vi hjälper dig med trädfällning och skötsel av skog och mark.</p>
      </div>
      <WoodlandPrint />
      <h2>Våra tjänster</h2>
      <p>Trädfällning och beskärning.</p>
    </main>
  );
}`;
  it.each([
    ["a hero photo beside a subtitle h2 in the text column", false,
      hero('<img src="/hero.jpg" alt="Skog vid sjön" className="w-full rounded-xl" />').replace("</h1>", "</h1>\n            <h2>Sedan 1985</h2>")],
    ["an illustration beside the heading in main, before the next h2", false, flatMain("")],
    ["an illustration in main when the heading has a subtitle h2", false, flatMain("\n        <h2>Sedan 1985</h2>")],
    ["a background photo with a full URL on the section", false,
      hero("").replace('<section id="startsida"', `<section className="${arbitrary("bg", "url('https://images.unsplash.com/photo-1500')")} bg-cover" id="startsida"`)],
    ["a toned-down photo behind the text", false,
      hero('<img src="/hero.jpg" alt="" className="absolute inset-0 -z-10 h-full w-full object-cover opacity-30" />')],
    ["a logo-sized image without the word logo", true,
      hero('<img src="https://example.com/a1b2.png" alt="Träd för Tjust" className="h-10 w-auto" />')],
    ["an icon from next/image", true, hero('<Image src="/check.svg" alt="" width={20} height={20} />', 'import Image from "next/image";')],
    ["a square icon with an aspect ratio", true, hero('<img src="/check.svg" alt="" className="size-6 aspect-square" />')],
    ["an emoji marked as an image", true, hero('<p><span role="img" aria-label="Plats">📍</span> Västervik</p>')],
    ["a hidden grid pattern drawn as a background", true,
      hero(`<div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 ${arbitrary("bg", "url('/grid.svg')")} opacity-60" />`)],
  ] as const)("first view with %s: inserts a photo = %s", async (_label, expected, page) => {
    const fetchMock = stubSearch([photo("workshop", "wood workshop")]);
    const final = (await finalizeImages([file("app/page.tsx", page), illustration], imageLedBuild("init", "Bygg en sajt."))).get("app/page.tsx")!;
    if (expected) {
      expect(final).toContain("data-stock-photo-inserted");
      expect(final).toContain("photo-workshop");
    } else {
      expect(final).toBe(page);
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it("places the customer's chosen photo even next to an illustration", async () => {
    const fetchMock = stubSearch([]);
    const chosen = "https://example.com/kundens-foto.jpg";
    const selected = { source: "customer-choice" as const, url: chosen,
      desktop: { width: 1440, height: 900, position: "center" as const }, mobile: { width: 375, height: 500, position: "center" as const } };
    const final = (await finalizeImages([illustratedPage, illustration], imageLedBuild("init", "Bygg en sajt.", selected))).get("app/page.tsx")!;
    expect(final).toContain(`src={${JSON.stringify(chosen)}}`);
    expect(final).toContain("<WoodlandPrint />");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["text column", "photo column"] as const)("treats the model's own photo slot without a photo in the %s", async (place) => {
    stubSearch([]);
    const slot = '<figure data-stock-photo-frame><img src="/placeholder.svg?role=hero&text=moving+boxes" alt="Flyttkartonger" /></figure>';
    const page = place === "photo column"
      ? hero(`<div className="relative">${slot}<a href="#boka">Börja med en bokningsförfrågan</a></div>`)
      : hero("").replace("</h1>", `</h1><div className="mt-6">${slot}</div>`);
    const final = (await finalizeImages([file("app/page.tsx", page)], imageLedBuild("init", "Bygg en sajt."))).get("app/page.tsx")!;
    expect(final).not.toContain("<img");
    expect(final).not.toContain("192724");
    if (place === "text column") {
      // Never between the heading and the intro.
      expect(final).toBe(hero(""));
    } else {
      expect(final.match(/data-stock-photo-fallback="graphic"/g)).toHaveLength(1);
      expect(final).toContain('backgroundColor:"color-mix(in srgb, currentColor 6%, transparent)"');
      expect(final).toContain("Börja med en bokningsförfrågan");
    }
  });

  it.each(["own illustration", "text only"] as const)("does not grow a saved box under the heading in a follow-up with %s", async (variant) => {
    const fetchMock = stubSearch([]);
    const inner = variant === "own illustration" ? "<WoodlandPrint />" : "";
    const imports = variant === "own illustration" ? 'import { WoodlandPrint } from "@/components/woodland-print";' : "";
    const saved = file("app/page.tsx", hero(inner, imports).replace("</h1>", `</h1>${legacyGraphic}`));
    const emitted = file("app/page.tsx", saved.content.replace("<p>Trädfällning och beskärning.</p>", "<p>Trädfällning och beskärning.</p><h3>Vanliga frågor</h3>"));
    const final = (await finalizeImages([emitted], imageLedBuild("followUp", "Lägg till en sektion med vanliga frågor om trädfällning."),
      [saved, illustration], "Lägg till en sektion med vanliga frågor om trädfällning.")).get("app/page.tsx")!;
    expect(final).not.toContain("data-stock-photo-fallback");
    expect(final).toContain("<h3>Vanliga frågor</h3>");
    expect(final).toContain("</h1>\n            <p>Vi hjälper dig");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Build 25 v3: the follow-up moved the heading and carried the old box along
  // in its own Tailwind markup to where the heading stood.
  it.each(["intro block", "photo column"] as const)("settles a model's own copy of the old box in the %s", async (place) => {
    const fetchMock = stubSearch([]);
    const copy = `<div\n              aria-hidden="true"\n              data-stock-photo-fallback="graphic"\n              className="min-h-[clamp(10rem,26vw,23rem)] w-full ${arbitrary("bg", "#192724")} ${arbitrary("bg", `url('${STOCK_PHOTO_FALLBACK}')`)} bg-cover bg-center"\n            />`;
    const opening = '<span className="badge"><span aria-hidden="true" className="size-1.5 rounded-full" />Lokalt och nära</span>\n            <h1 id="hero-heading">Trädfällning i Västervik.</h1>';
    const page = place === "intro block"
      ? hero("<WoodlandPrint />", 'import { WoodlandPrint } from "@/components/woodland-print";')
        .replace(opening, copy)
        .replace('<section id="startsida" aria-labelledby="hero-heading">', `<section id="startsida" aria-labelledby="hero-heading">\n            ${opening}`)
      : hero(`<div className="relative">${copy}</div>`);
    expect(page).toContain(copy);
    const final = (await finalizeImages([file("app/page.tsx", page), illustration], imageLedBuild("followUp", "Flytta upp rubriken."),
      [file("app/page.tsx", page), illustration], "Flytta upp rubriken.")).get("app/page.tsx")!;
    expect(final).not.toContain("192724");
    expect(fetchMock).not.toHaveBeenCalled();
    if (place === "intro block") {
      expect(final).not.toContain("data-stock-photo-fallback");
      expect(final).toMatch(/<div className="pb-1">\s*<p>Vi hjälper dig/);
      expect(final).toContain("<WoodlandPrint />");
    } else {
      expect(final).toContain('<div className="relative"><div aria-hidden="true" data-stock-photo-fallback="graphic" style={{minHeight:"clamp(10rem, 26vw, 23rem)", width:"100%", backgroundColor:"color-mix(in srgb, currentColor 6%, transparent)"');
    }
  });

  it("keeps a saved box in the photo column as one quiet panel in a follow-up", async () => {
    const fetchMock = stubSearch([]);
    const saved = file("app/page.tsx", hero(`<div className="relative">${legacyGraphic}</div>`));
    const final = (await finalizeImages([saved], imageLedBuild("followUp", "Lägg till en sektion med vanliga frågor."),
      [saved], "Lägg till en sektion med vanliga frågor.")).get("app/page.tsx")!;
    expect(final.match(/data-stock-photo-fallback="graphic"/g)).toHaveLength(1);
    expect(final).not.toContain("192724");
    expect(final).toContain('<div className="relative"><div aria-hidden="true" data-stock-photo-fallback="graphic"');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("removes a saved box under the heading when the customer's photo goes in on a follow-up", async () => {
    stubSearch([]);
    const chosen = "https://example.com/kundens-foto.jpg";
    const selected = { source: "customer-upload" as const, url: chosen,
      desktop: { width: 1440, height: 900, position: "center" as const }, mobile: { width: 375, height: 500, position: "center" as const } };
    const saved = file("app/page.tsx", hero("").replace("</h1>", `</h1>${legacyGraphic}`));
    const final = (await finalizeImages([saved], imageLedBuild("followUp", "Använd min bild.", selected), [saved], "Använd min bild.")).get("app/page.tsx")!;
    expect(final).toContain(`src={${JSON.stringify(chosen)}}`);
    expect(final).not.toContain("data-stock-photo-fallback");
    expect(final).toMatch(/<\/figure>\s*<p>Vi hjälper dig/);
  });

  it("keeps the captions of the model's own photo slot between the heading and the intro", () => {
    const page = `export default () => <section><h1>Rubrik</h1><figure data-stock-photo-frame><img src=${JSON.stringify(STOCK_PHOTO_FALLBACK)} alt="Verkstad" data-stock-photo-role="hero" /><figcaption>Vår verkstad sedan 1985</figcaption></figure><p>Intro</p></section>`;
    expect(applyStockPhotoFallback(page)).toBe("export default () => <section><h1>Rubrik</h1><div>Vår verkstad sedan 1985</div><p>Intro</p></section>");
  });

  it("removes an older saved box with captions between the heading and the intro", () => {
    const saved = `export default () => <section><h1>Rubrik</h1><>${legacyGraphic}<div>Vår verkstad</div></><p>Intro</p></section>`;
    expect(applyMaterializedPhotoCredits(saved)).toBe("export default () => <section><h1>Rubrik</h1><><div>Vår verkstad</div></><p>Intro</p></section>");
  });

  it("keeps a gallery's lead slot under a subpage heading as a quiet panel", () => {
    const page = `export default () => <section><h1>Galleri</h1><figure data-stock-photo-frame><img src=${JSON.stringify(STOCK_PHOTO_FALLBACK)} alt="Skog" data-stock-photo-role="gallery-lead" /></figure><ul className="grid"><li>Bild 1</li></ul></section>`;
    const final = applyStockPhotoFallback(page);
    expect(final).toContain('<h1>Galleri</h1><div aria-hidden="true" data-stock-photo-fallback="graphic"');
    expect(final).toContain("color-mix(in srgb, currentColor 6%, transparent)");
  });
});

// Owner decision 2026-12-09: the brief's model writes the opening's English
// stock-photo search (`imagery.openingPhotoQuery`); no hand-written word list.
describe("the brief's English search for the opening", () => {
  const opening = (requestedSubject: string, searchQuery?: string): OpeningImagePlan => ({
    route: "/", section: "hero", requestedSubject, selected: null, fallback: "graphic",
    ...(searchQuery && { searchQuery }),
  });
  const slot = `<img src="/placeholder.svg?role=hero&width=1440&height=900&mobileWidth=375&mobileHeight=500&text=placeholder" alt="" />`;
  const photo = (slug: string, alt_description: string) => ({
    urls: { raw: `https://images.unsplash.com/photo-${slug}?ixid=sample` }, alt_description, width: 3000, height: 2200,
    user: { name: "Anna Olsson", links: { html: "https://unsplash.com/@anna" } },
  });
  const stub = (results: (query: string) => unknown[]) => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = new URL(input);
      if (url.hostname === "api.unsplash.com") {
        return url.pathname === "/search/photos"
          ? Response.json({ results: results(url.searchParams.get("query") ?? "") })
          : Response.json(photo("customer-id", "Kundens egen bild"));
      }
      return new Response(Uint8Array.of(0xff, 0xd8, 0xff, ...Array(9).fill(0)), { headers: { "content-type": "image/jpeg" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };
  const searches = (fetchMock: ReturnType<typeof stub>) => fetchMock.mock.calls
    .map(([url]) => new URL(url)).filter((url) => url.pathname === "/search/photos")
    .map((url) => url.searchParams.get("query"));
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("searches the English query after the Swedish subject finds nothing", async () => {
    const fetchMock = stub((query) => query.startsWith("cup") ? [photo("coffee", "cup of coffee on a wooden table")] : []);
    const result = await materializeImages(slot, {
      openingImage: opening("Kaffe på ett bord i morgonljus", "cup of coffee on wooden table"),
    });
    expect(result).toMatchObject({ searchHitCount: 1, fallbackCount: 0 });
    expect(result.content).toContain("photo-coffee");
    expect(result.queries).toEqual(["cup coffee wooden table"]);
    expect(searches(fetchMock)).toEqual(["bord morgonljus", "cup coffee wooden table"]);
  });

  it("keeps today's single search without a query", async () => {
    const fetchMock = stub(() => [photo("coffee", "cup of coffee on a wooden table")]);
    const result = await materializeImages(slot, { openingImage: opening("Kaffe på ett bord i morgonljus") });
    expect(result).toMatchObject({ searchHitCount: 0, fallbackCount: 1 });
    expect(result.content).toContain(STOCK_PHOTO_FALLBACK);
    expect(searches(fetchMock)).toEqual(["bord morgonljus"]);
  });

  it("keeps the subject's own photo when its search already matches", async () => {
    const fetchMock = stub((query) => query.includes("dawn") ? [photo("other", "harbor at dawn")] : [photo("own", "harbor boats")]);
    const result = await materializeImages(slot, { openingImage: opening("harbor boats", "harbor at dawn") });
    expect(result.content).toContain("photo-own");
    expect(searches(fetchMock)).toEqual(["harbor boats"]);
  });

  it("keeps the requested subject's exclusions on the English search", async () => {
    stub((query) => query.startsWith("harbor") ? [
      photo("people", "people walking along the harbor at dawn"),
      photo("empty", "empty harbor at dawn"),
    ] : []);
    const result = await materializeImages(slot, { openingImage: opening("Hamnen i gryningen, utan människor", "harbor at dawn") });
    expect(result.content).toContain("photo-empty");
    expect(result.content).not.toContain("photo-people");
  });

  // Mergvakten PR #2187, F1: the subject's own "no …" strikes word for word, also
  // when the English query names the excluded word.
  it("keeps the requested subject's exclusions word for word on a query that names them", async () => {
    stub((query) => query.includes("boat") ? [
      photo("boats", "boats in the harbor at dawn"),
      photo("quiet", "quiet harbor at dawn"),
    ] : []);
    const result = await materializeImages(slot, { openingImage: opening("Harbor at dawn, no boats please", "harbor boats at dawn") });
    expect(result.content).toContain("photo-quiet");
    expect(result.content).not.toContain("photo-boats");
  });

  it("never searches the query for the customer's own photo", async () => {
    const fetchMock = stub(() => [photo("coffee", "cup of coffee on a wooden table")]);
    const customer = "https://example.com/kundfoto.jpg";
    const result = await materializeImages(slot, {
      openingImage: {
        ...opening("Kaffe på ett bord", "cup of coffee on wooden table"),
        selected: { source: "customer-upload", url: customer,
          desktop: { width: 1440, height: 900, position: "center" }, mobile: { width: 375, height: 500, position: "center" } },
      },
    });
    expect(result.content).toContain(customer);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never replaces an excluded Unsplash id the customer named with the query's photo", async () => {
    const fetchMock = stub(() => [photo("coffee", "cup of coffee on a wooden table")]);
    const result = await materializeImages(slot, {
      originalPrompt: "Använd unsplash id abcdef123 som hero, utan kundens egen bild",
      openingImage: opening("Kaffe på ett bord", "cup of coffee on wooden table"),
    });
    expect(result.content).not.toContain("photo-coffee");
    expect(searches(fetchMock)).toEqual([]);
  });

  it("carries the brief's search from the design plan through the finalize image phase", async () => {
    const fetchMock = stub((query) => query.startsWith("coffee") ? [photo("coffee", "coffee cup on a table")] : []);
    const plan = resolveBuildDesignPlan({
      brief: { imagery: { needsImages: true, suggestedSubjects: ["Kaffe på ett bord i morgonljus"], openingPhotoQuery: "coffee cup" } },
      decisions: [], excludedCapabilities: [], routes: ["/"], mode: "init", considerCompositions: true,
    })!;
    expect(plan.composition?.direction).toBe("image-led");
    const buildSpec = {
      ...deriveBuildSpec({
        prompt: "Bygg en sajt för vårt kafé.", buildIntent: "website", generationMode: "init", resolvedScaffold: null,
        routePlan: {
          provenance: { primarySource: "prompt", sources: ["prompt"] }, siteType: "one-page", reason: "fixture",
          routes: [{ path: "/", name: "Home", intent: "Landing page", required: true }],
        },
        preGenerationContracts: { contracts: { dataMode: "none", integrations: [], envVars: [] }, unresolvedDecisions: [] },
      }),
      designPlan: plan,
    };
    const content = serializeCodeProject([{ path: "app/page.tsx", language: "tsx",
      content: `export default function HomePage() {\n  return <section><h1>Kaffe</h1>${slot}</section>;\n}` }]);
    const result = await runDeepImageMaterialization({ content, buildSpec, originalPrompt: "Bygg en sajt för vårt kafé.", maxReplacements: 3 });
    expect(result.content).toContain("photo-coffee");
    expect(searches(fetchMock).at(-1)).toBe("coffee cup");
  });

  it("keeps the verified photo the requested subject reaches", async () => {
    const fetchMock = stub((query) => query.startsWith("choir") ? [photo("stock-choir", "choir singing in a church")] : []);
    const result = await materializeImages(slot, {
      originalPrompt: "Bygg en sajt för vår kör med ett foto från en repetition.",
      openingImage: opening("Körsångare under en repetition", "choir singing in church"),
    });
    expect(result.content).toContain("upload.wikimedia.org");
    expect(result.content).not.toContain("photo-stock-choir");
    expect(searches(fetchMock)).toEqual(["under repetition"]);
  });

  it("keeps the requested subject's exclusions on the verified photo of the English query", async () => {
    stub(() => []);
    const result = await materializeImages(slot, {
      originalPrompt: "Bygg en sajt för vår kör med ett foto från en repetition.",
      openingImage: opening("Körsångare under en repetition, inga noter tack", "choir singing in church"),
    });
    expect(result.content).not.toContain("upload.wikimedia.org");
    expect(result.content).toContain(STOCK_PHOTO_FALLBACK);
  });
});
