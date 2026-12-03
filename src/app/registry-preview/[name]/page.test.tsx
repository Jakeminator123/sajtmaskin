// @vitest-environment node
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
);
vi.mock("next/navigation", () => ({ notFound }));

import RegistryPreviewPage, { metadata } from "./page";

describe("/registry-preview/[name]", () => {
  it("indexeras inte", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("renderar exakt ett känt block utan app-chrome", async () => {
    const element = await RegistryPreviewPage({ params: Promise.resolve({ name: "pricing-section" }) });
    const html = renderToString(element);
    expect(html).toContain('data-sajtmaskin-registry-section="@sajtmaskin/pricing-section"');
    expect(html.match(/data-sajtmaskin-registry-section=/g)).toHaveLength(1);
    expect(html).toContain("Välj det paket som passar er");
  });

  it("ger notFound för okänt namn", async () => {
    await expect(
      RegistryPreviewPage({ params: Promise.resolve({ name: "finns-inte" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalledTimes(1);
  });
});
