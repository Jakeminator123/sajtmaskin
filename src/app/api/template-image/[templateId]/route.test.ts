import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/templates/template-data", () => ({
  getTemplateById: (id: string) =>
    id === "missing_image"
      ? {
          id,
          title: "Missing image",
          slug: "missing-image",
          imageFilename: "missing.png",
          previewImageUrl: `/api/template-image/${id}`,
          category: "website-templates",
        }
      : null,
}));

import { GET } from "./route";

describe("GET /api/template-image/[templateId]", () => {
  // F-29: platshållaren cachas inte, så den riktiga bilden syns så fort den
  // finns i stället för efter upp till ett dygn i CDN och webbläsare.
  it("returns an uncached SVG fallback instead of 404 when the local thumbnail is missing", async () => {
    const response = await GET(
      new Request("https://example.com/api/template-image/missing_image") as never,
      { params: Promise.resolve({ templateId: "missing_image" }) },
    );
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("image/svg+xml");
    expect(response.headers.get("x-template-image-fallback")).toBe("1");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toContain("missing_image");
  });

  it("still rejects invalid template ids", async () => {
    const response = await GET(
      new Request("https://example.com/api/template-image/../bad") as never,
      { params: Promise.resolve({ templateId: "../bad" }) },
    );

    expect(response.status).toBe(400);
  });

  it("rejects an oversized template id before template lookup", async () => {
    const response = await GET(
      new Request("https://example.com/api/template-image/oversized") as never,
      { params: Promise.resolve({ templateId: "x".repeat(129) }) },
    );

    expect(response.status).toBe(400);
  });
});
