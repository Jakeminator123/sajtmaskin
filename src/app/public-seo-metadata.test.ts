import { describe, expect, it } from "vitest";
import { PUBLIC_CANONICAL_ORIGIN } from "@/lib/public-canonical-url";
import { metadata as faqMetadata } from "./faq/layout";
import { metadata as builderMetadata } from "./builder/layout";
import { metadata as projectsMetadata } from "./projects/layout";
import { metadata as auditsMetadata } from "./audits/layout";
import { metadata as buyCreditsMetadata } from "./buy-credits/layout";
import { metadata as kontoMetadata } from "./konto/layout";
import { metadata as homeMetadata } from "./page";
import { metadata as omMetadata } from "./om/page";
import { metadata as priserMetadata } from "./priser/page";
import { metadata as templatesMetadata } from "./templates/page";
import { metadata as termsMetadata } from "./terms/page";
import { metadata as privacyMetadata } from "./privacy/page";
import { metadata as bloggMetadata } from "./blogg/page";
import { metadata as exempelMetadata } from "./exempel/page";
import { generateMetadata as generateCategoryMetadata } from "./category/[type]/layout";

const NOINDEX = { index: false, follow: false };

describe("public and private SEO metadata", () => {
  it("gives the homepage a self canonical on sajtmaskin.se", () => {
    expect(homeMetadata.alternates).toEqual({
      canonical: PUBLIC_CANONICAL_ORIGIN,
    });
  });

  it("gives public information pages a self canonical on sajtmaskin.se", () => {
    expect(omMetadata.alternates).toEqual({
      canonical: `${PUBLIC_CANONICAL_ORIGIN}/om`,
    });
    expect(faqMetadata.alternates).toEqual({
      canonical: `${PUBLIC_CANONICAL_ORIGIN}/faq`,
    });
    expect(faqMetadata.alternates?.canonical).not.toBe(`${PUBLIC_CANONICAL_ORIGIN}/`);
    expect(priserMetadata.alternates).toEqual({
      canonical: `${PUBLIC_CANONICAL_ORIGIN}/priser`,
    });
    expect(templatesMetadata.title).toBe("Hemsidemallar 2026 – utan prenumeration");
    expect(String(templatesMetadata.description).length).toBeGreaterThanOrEqual(140);
    expect(String(templatesMetadata.description).length).toBeLessThanOrEqual(155);
    expect(String(templatesMetadata.title).length + " | Sajtmaskin".length).toBeLessThanOrEqual(60);
    expect(templatesMetadata.openGraph).toEqual(
      expect.objectContaining({
        title: templatesMetadata.title,
        description: templatesMetadata.description,
        url: `${PUBLIC_CANONICAL_ORIGIN}/templates`,
      }),
    );
    expect(templatesMetadata.twitter).toEqual(
      expect.objectContaining({
        title: templatesMetadata.title,
        description: templatesMetadata.description,
      }),
    );
    expect(templatesMetadata.alternates).toEqual({
      canonical: `${PUBLIC_CANONICAL_ORIGIN}/templates`,
    });
  });

  // Bing Webmaster Tools (2026-11-21) flagged descriptions under about 100 characters as too
  // short. Search engines cut them off after roughly 160.
  it("keeps public meta descriptions long enough to be useful and short enough to show", () => {
    const pages = {
      "/om": omMetadata,
      "/terms": termsMetadata,
      "/privacy": privacyMetadata,
      "/templates": templatesMetadata,
      "/priser": priserMetadata,
      "/blogg": bloggMetadata,
      "/exempel": exempelMetadata,
    };
    for (const [path, metadata] of Object.entries(pages)) {
      const length = String(metadata.description ?? "").length;
      expect(length, `${path} description is ${length} characters`).toBeGreaterThanOrEqual(110);
      expect(length, `${path} description is ${length} characters`).toBeLessThanOrEqual(160);
    }
  });

  it("marks app-internal surfaces noindex", () => {
    expect(builderMetadata.robots).toEqual(NOINDEX);
    expect(projectsMetadata.robots).toEqual(NOINDEX);
    expect(auditsMetadata.robots).toEqual(NOINDEX);
    expect(buyCreditsMetadata.robots).toEqual(NOINDEX);
    expect(kontoMetadata.robots).toEqual(NOINDEX);
  });

  it("gives category pages their own canonical, not the homepage", async () => {
    const metadata = await generateCategoryMetadata({
      params: Promise.resolve({ type: "ai" }),
    });
    expect(metadata.alternates).toEqual({
      canonical: `${PUBLIC_CANONICAL_ORIGIN}/category/ai`,
    });
    expect(metadata.title).toBe("AI");
    expect(metadata.robots).toEqual(expect.objectContaining({ index: false }));
  });
});
