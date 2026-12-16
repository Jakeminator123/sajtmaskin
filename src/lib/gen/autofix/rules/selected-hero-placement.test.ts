import { describe, expect, it } from "vitest";
import { describeInitHero, type InitHeroChoice } from "@/lib/builder/init-build-choices";
import { fitMobileHeroPhotos, repairSelectedHeroPlacement } from "./selected-hero-placement";

const video = {
  kind: "video",
  url: "https://example.test/cafe.mp4",
  placement: "after-title",
} as const;
const split = "site-shell grid items-start gap-8 lg:grid-cols-[0.88fr_1.12fr] lg:gap-12";
const section = `<section data-sajtmaskin-hero="">
  <div className="${split}">
    <div className="flex flex-col items-start"><h1 className="mt-5 lg:mt-6">Kafé Linnea</h1><a href="#meny">Se menyn</a></div>
    <figure className="min-w-0 border p-2 sm:p-2.5 lg:mt-11"><video data-sajtmaskin-hero-media="" className="block aspect-video w-full" controls playsInline><source src="${video.url}" type="video/mp4"/></video><figcaption>En film från kaféet</figcaption></figure>
  </div>
</section>`;
const page = (hero = section, path = "app/page.tsx") => ({
  path,
  language: "tsx",
  content: `export default function Page(){return <main>${hero}<section className="grid lg:grid-cols-2">Meny</section></main>}`,
});

describe("mobile hero framing", () => {
  const css = { path: "src/app/globals.css", language: "css", content: "@import 'tailwindcss';" };
  it.each(["data-sajtmaskin-hero-media", 'data-stock-photo-role="hero"', 'data-stock-photo-crop="hero:customer-upload"'])(
    "sizes a marked opening by the actual photo on narrow screens (%s)", (marker) => {
      const source = page(`<figure data-stock-photo-frame><Image ${marker} fill src="/view.jpg" alt="Vy"/></figure>`);
      const files = fitMobileHeroPhotos([css, source]);
      expect(files[1]).toBe(source);
      expect(files[0].content).toContain("@media (max-width: 767px)");
      expect(files[0].content).toContain("object-fit: contain !important");
      expect(fitMobileHeroPhotos(files)).toBe(files);
    },
  );
  it.each([
    'import Photo from "next/image"; export default () => <Photo data-sajtmaskin-hero-media src="/room.jpg" fill />',
    'export default () => <figure data-sajtmaskin-hero-media><HeroPhoto /></figure>',
  ])("recognizes an image alias or a component split from its marker", (content) => {
    const files = fitMobileHeroPhotos([css, { ...page(), content }]);
    expect(files[0].content).toContain("object-fit: contain !important");
  });

  it("covers the marker on an ancestor through an intermediate image wrapper", () => {
    const source = page('<figure data-sajtmaskin-hero-media><div><Image fill className="object-cover" src="/room.jpg" alt="Rum"/></div></figure>');
    const result = fitMobileHeroPhotos([css, source]);
    expect(result[0].content).toContain("[data-sajtmaskin-hero-media] img {");
    expect(result[0].content).toContain(":is(div, span, picture):has(img)");
  });

  it("leaves unmarked images, gallery photos and video alone", () => {
    for (const source of [page(), page('<img src="/test.jpg" data-stock-photo-role="gallery-lead" />')]) {
      const files = [css, source];
      expect(fitMobileHeroPhotos(files)).toBe(files);
    }
  });
});

describe("explicit hero media placement", () => {
  it.each(["before-title", "after-title"] as const)(
    "stacks the real responsive grid in %s reading order",
    (placement) => {
      const files = [page(), page(section, "app/om/page.tsx")];
      const choice = { ...video, placement };
      const result = repairSelectedHeroPlacement(files, choice);
      expect(result[0].content).toContain(
        split.replace("lg:grid-cols-[0.88fr_1.12fr]", "lg:grid-cols-1"),
      );
      expect(result[0].content.indexOf("<video") < result[0].content.indexOf("<h1")).toBe(
        placement === "before-title",
      );
      expect(result[0].content).toContain('<source src="' + video.url + '" type="video/mp4"/>');
      expect(result[0].content).toContain(
        '<section className="grid lg:grid-cols-2">Meny</section>',
      );
      expect(result[0].content).toContain('<a href="#meny">Se menyn</a>');
      expect(result[1]).toBe(files[1]);
      expect(repairSelectedHeroPlacement(result, choice)).toBe(result);
      expect(describeInitHero(choice)).toContain("vertical column at every breakpoint");
    },
  );

  it.each([
    ["flex gap-4", "flex gap-4 flex-col"],
    ["flex flex-col md:flex-row lg:flex-row-reverse", "flex flex-col md:flex-col lg:flex-col"],
    ["sm:flex", "sm:flex flex-col"],
  ])("corrects the static flex layout %s", (classes, stacked) => {
    const files = [page(section.replace(split, classes))];
    const result = repairSelectedHeroPlacement(files, video);
    expect(result[0].content).toContain('className="' + stacked + '"');
    expect(repairSelectedHeroPlacement(result, video)).toBe(result);
  });

  it("applies the same rule to an explicitly selected image", () => {
    const source = section.replace(
      /<video [\s\S]*?<\/video>/,
      '<img data-sajtmaskin-hero-media src="https://example.test/photo.jpg" alt="Kaféet"/>',
    );
    const result = repairSelectedHeroPlacement([page(source)], {
      kind: "image",
      url: "https://example.test/photo.jpg",
      placement: "before-title",
    });
    expect(result[0].content.indexOf("<img")).toBeLessThan(result[0].content.indexOf("<h1"));
    expect(result[0].content).toContain("lg:grid-cols-1");
  });

  it.each([
    ["free composition", undefined, section],
    ["text-only request", { kind: "none" }, section],
    ["other media type", { kind: "image", url: video.url, placement: "before-title" }, section],
    ["missing root marker", video, section.replace('data-sajtmaskin-hero=""', "")],
    [
      "single capped track",
      video,
      section.replace("lg:grid-cols-[0.88fr_1.12fr]", "lg:grid-cols-[minmax(0,52rem)]"),
    ],
    ["missing media marker", video, section.replace('data-sajtmaskin-hero-media=""', "")],
    ["dynamic layout", video, section.replace('className="' + split + '"', "className={layout}")],
    [
      "conditional child",
      video,
      section.replace("<figure ", "{visible && <figure ").replace("</figure>", "</figure>}"),
    ],
    ["another layout block", video, section.replace("</figure>", "</figure><aside>Pris</aside>")],
    [
      "absolute media",
      video,
      section.replace('className="block aspect-video', 'className="absolute block aspect-video'),
    ],
    [
      "child grid placement",
      video,
      section.replace("min-w-0 border", "lg:col-start-2 min-w-0 border"),
    ],
  ] as const)("preserves %s byte for byte", (_name, choice, source) => {
    const files = [page(source)];
    expect(repairSelectedHeroPlacement(files, choice as InitHeroChoice | undefined)).toBe(files);
  });
});
