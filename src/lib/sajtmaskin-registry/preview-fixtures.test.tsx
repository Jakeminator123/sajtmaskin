// @vitest-environment node
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { listRegistryItemNames } from "./registry";
import { renderSajtmaskinPreviewFixture, SAJTMASKIN_PREVIEW_FIXTURES } from "./preview-fixtures";
import { sajtmaskinPreviewFrameUrl } from "./preview-url";

describe("@sajtmaskin preview fixtures", () => {
  const names = listRegistryItemNames();

  it("har en fixtur för varje registry-item och inga föräldralösa", () => {
    expect(Object.keys(SAJTMASKIN_PREVIEW_FIXTURES).sort()).toEqual([...names].sort());
  });

  it.each(names)("%s renderar på servern med sin registry-markör", (name) => {
    const element = renderSajtmaskinPreviewFixture(name);
    expect(element).not.toBeNull();
    const html = renderToString(element!);
    expect(html).toContain(`@sajtmaskin/${name}`);
    expect(html.length).toBeGreaterThan(500);
  });

  it("returnerar null för okänt eller ärvt namn", () => {
    expect(renderSajtmaskinPreviewFixture("finns-inte")).toBeNull();
    expect(renderSajtmaskinPreviewFixture("toString")).toBeNull();
  });
});

describe("sajtmaskinPreviewFrameUrl", () => {
  it("pekar på same-origin-routen och tål @sajtmaskin-prefix", () => {
    expect(sajtmaskinPreviewFrameUrl("faq-accordion")).toBe("/registry-preview/faq-accordion");
    expect(sajtmaskinPreviewFrameUrl("@sajtmaskin/saas-hero")).toBe("/registry-preview/saas-hero");
    expect(sajtmaskinPreviewFrameUrl("a b")).toBe("/registry-preview/a%20b");
  });
});
