import { describe, expect, it } from "vitest";
import { resolveHomePageFilePath } from "./home-page-path";

describe("resolveHomePageFilePath", () => {
  it("prefers app/page.tsx when present", () => {
    expect(
      resolveHomePageFilePath([{ name: "src/app/page.tsx" }, { name: "app/page.tsx" }]),
    ).toBe("app/page.tsx");
  });

  it("falls back to src/app/page.tsx", () => {
    expect(resolveHomePageFilePath([{ name: "src/app/page.tsx" }])).toBe("src/app/page.tsx");
  });

  it("returns null when no candidate exists", () => {
    expect(resolveHomePageFilePath([{ name: "app/layout.tsx" }])).toBeNull();
  });
});
