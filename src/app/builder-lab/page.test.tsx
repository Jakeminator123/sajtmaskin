import { afterEach, describe, expect, it, vi } from "vitest";
import { builderResetHref, type BuilderSearchParams } from "@/lib/builder/studio-ui";
import BuilderPage from "../builder/page";
import { BuilderPageClient } from "../builder/BuilderPageClient";
import DemoPage from "../demo/page";
import { BuilderLab } from "./_components/builder-lab";
import BuilderLabPage from "./page";

vi.mock("next/navigation", () => ({
  notFound() { throw new Error("404"); },
  redirect(url: string) { throw new Error(url); },
}));
vi.mock("../builder/BuilderPageClient", () => ({ BuilderPageClient: () => null }));
vi.mock("./_components/builder-lab", () => ({ BuilderLab: () => null }));
afterEach(() => vi.unstubAllEnvs());

describe("ingångar till byggaren och demon", () => {
  it("visar originalets simulerade vyer på /demo och klassiska byggaren på /builder", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(DemoPage().type).toBe(BuilderLab);
    const page = await BuilderPage({ searchParams: Promise.resolve({ project: "min-sajt" }) });
    expect(page.type).toBe(BuilderPageClient);
  });

  it.each<[BuilderSearchParams, string]>([
    [{}, "/demo"],
    [{ demo: "1", project: "min-sajt" }, "/demo"],
    [{ project: "min sajt", ui: "studio", tag: ["a", "b"] }, "/builder?project=min+sajt&tag=a&tag=b"],
    [{ chatId: "min/chatt" }, "/builder?chatId=min%2Fchatt"],
  ])("leder gamla labblänkar till rätt yta", async (params, destination) => {
    vi.stubEnv("VERCEL_ENV", "preview");
    await expect(BuilderLabPage({ searchParams: Promise.resolve(params) })).rejects.toThrow(new Error(destination));
  });

  it.each(["preview", "production"])("behåller projekt och chatt i ett Studio-bokmärke på %s", async (env) => {
    vi.stubEnv("VERCEL_ENV", env);
    await expect(BuilderPage({
      searchParams: Promise.resolve({ project: "min + sajt", ui: ["studio", "studio"], chatId: "a/b", tag: ["x", "y"] }),
    })).rejects.toThrow(new Error("/builder?project=min+%2B+sajt&chatId=a%2Fb&tag=x&tag=y"));
    await expect(BuilderPage({ searchParams: Promise.resolve({ ui: "studio" }) })).rejects.toThrow(new Error("/builder"));
  });

  it("håller demon och den gamla labbadressen stängda i produktion", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    expect(DemoPage).toThrow("404");
    await expect(BuilderLabPage({ searchParams: Promise.resolve({ demo: "1" }) })).rejects.toThrow("404");
    expect((await BuilderPage({ searchParams: Promise.resolve({ ui: "classic" }) })).type).toBe(BuilderPageClient);
  });

  it("öppnar den klassiska byggaren när användaren börjar om", () => {
    expect(builderResetHref(new URLSearchParams("ui=studio&project=old"))).toBe("/builder");
    expect(builderResetHref(new URLSearchParams("ui=classic"), "a/b")).toBe("/builder?ui=classic&restartedFrom=a%2Fb");
    expect(builderResetHref(new URLSearchParams("project=old"))).toBe("/builder");
  });
});
