import { afterEach, describe, expect, it, vi } from "vitest";
import { builderResetHref, resolveBuilderUi } from "@/lib/builder/studio-ui";
import BuilderLabPage from "./page";

vi.mock("next/navigation", () => ({
  notFound() {
    throw new Error("404");
  },
  redirect(url: string) {
    throw new Error(url);
  },
}));
vi.mock("./_components/builder-lab", () => ({ BuilderLab: () => null }));
afterEach(() => vi.unstubAllEnvs());

describe("studio route", () => {
  it("carries project and repeated query values to the real builder", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    await expect(
      BuilderLabPage({
        searchParams: Promise.resolve({ project: "mine", tag: ["a", "b"], ui: "classic" }),
      }),
    ).rejects.toThrow("/builder?project=mine&tag=a&tag=b&ui=studio");
  });
  it("resets the project without losing an explicit builder choice", () => {
    expect(builderResetHref(new URLSearchParams("ui=studio&project=old"))).toBe(
      "/builder?ui=studio",
    );
    expect(builderResetHref(new URLSearchParams("ui=classic"), "a/b")).toBe(
      "/builder?ui=classic&restartedFrom=a%2Fb",
    );
    expect(builderResetHref(new URLSearchParams("project=old"))).toBe("/builder");
  });
  it("keeps the demo opt-in and the lab closed in production", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(await BuilderLabPage({ searchParams: Promise.resolve({ demo: "1" }) })).toBeTruthy();
    vi.stubEnv("VERCEL_ENV", "production");
    await expect(BuilderLabPage({ searchParams: Promise.resolve({ demo: "1" }) })).rejects.toThrow(
      "404",
    );
    expect(resolveBuilderUi("studio", false)).toBe("classic");
    expect(resolveBuilderUi(null, true)).toBe("classic");
    expect(resolveBuilderUi("studio", true)).toBe("studio");
    expect(resolveBuilderUi(null, false, "studio")).toBe("studio");
    expect(resolveBuilderUi("classic", false, "studio")).toBe("classic");
  });
});
