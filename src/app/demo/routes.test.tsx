import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { builderResetHref } from "@/lib/builder/studio-ui";
import BuilderPage from "../builder/page";
import { BuilderPageClient } from "../builder/BuilderPageClient";
import { GET as oldLabRedirect } from "../builder-lab/route";
import { DemoStart } from "./_components/demo-start";
import { DemoWorkspace } from "./_components/demo-workspace";
import { DemoSession } from "./_components/demo-session";
import DemoBuilderPage from "./builder/page";
import DemoLayout from "./layout";
import DemoPage from "./page";

const access = vi.hoisted(() => ({ hosted: vi.fn(), admin: vi.fn(), text: vi.fn() }));
vi.mock("@/lib/openclaw/alina-rosa-availability", () => ({ isRosaAlinaTextAvailable: access.text }));
vi.mock("@/lib/avatar/alina-hosted", () => ({ hostedAlina: access.hosted }));
vi.mock("@/lib/auth/admin", () => ({ getAdminUserForPage: access.admin }));
vi.mock("next/navigation", () => ({
  notFound() { throw new Error("404"); },
  redirect(url: string) { throw new Error(url); },
}));
vi.mock("../builder/BuilderPageClient", () => ({ BuilderPageClient: () => null }));
vi.mock("./_components/demo-start", () => ({ DemoStart: () => null }));
vi.mock("./_components/demo-workspace", () => ({ DemoWorkspace: () => null }));
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe("ingångar till byggaren och demon", () => {
  it.each([
    [true, true, "available"], [true, false, "guest"], [false, true, "offline"],
  ] as const)("väljer rosa textråd oberoende av talstudio: gateway=%s admin=%s", async (configured, admin, expected) => {
    vi.stubEnv("VERCEL_ENV", "preview");
    access.hosted.mockReturnValue(null);
    access.text.mockReturnValue(configured);
    access.admin.mockResolvedValue({ ok: admin });
    const page = await DemoBuilderPage({ searchParams: Promise.resolve({ guide: "rosa" }) });
    expect(page.props.liveAlina).toBe(false);
    expect(page.props.adviceAccess).toBe(expected);
    expect(access.admin).toHaveBeenCalledTimes(configured ? 1 : 0);
  });
  it("öppnar rosa guidning i samma byggare endast för guide=rosa", async () => {
    for (const [guide, expected] of [["rosa", true], ["annan", false], [undefined, false]] as const) {
      const page = await DemoBuilderPage({ searchParams: Promise.resolve({ guide }) });
      expect(page.type).toBe(DemoWorkspace);
      expect(page.props.guided).toBe(expected);
    }
  });
  it.each([
    ["preview", true, true, true],
    ["preview", true, false, false],
    ["preview", false, true, false],
    ["production", true, true, false],
  ] as const)("väljer Alinas samtal vid %s, talserver=%s, admin=%s", async (env, hosted, admin, expected) => {
    vi.stubEnv("VERCEL_ENV", env);
    access.hosted.mockReturnValue(hosted);
    access.admin.mockResolvedValue({ ok: admin });
    expect((await DemoBuilderPage()).props.liveAlina).toBe(expected);
    expect(access.admin).toHaveBeenCalledTimes(hosted && env !== "production" ? 1 : 0);
  });
  it("öppnar start och arbetsyta på var sin demoadress samt riktiga projekt i /builder", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(DemoPage().type).toBe(DemoStart);
    const workspace = await DemoBuilderPage();
    expect(workspace.type).toBe(DemoWorkspace);
    expect(DemoLayout({ children: workspace }).type).toBe(DemoSession);
    const page = await BuilderPage({ searchParams: Promise.resolve({ project: "min-sajt" }) });
    expect(page.type).toBe(BuilderPageClient);
  });

  it.each([
    ["", "/demo"],
    ["?demo=1&project=min-sajt", "/demo"],
    ["?project=min+sajt&ui=studio&tag=a&tag=b", "/builder?project=min+sajt&tag=a&tag=b"],
    ["?chatId=min%2Fchatt", "/builder?chatId=min%2Fchatt"],
  ])("leder gamla bokmärken till rätt yta", (query, destination) => {
    vi.stubEnv("VERCEL_ENV", "preview");
    const request = new NextRequest(`https://preview.example/builder-lab${query}`);
    expect(() => oldLabRedirect(request)).toThrow(new Error(destination));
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
    expect(() => DemoLayout({ children: DemoPage() })).toThrow("404");
    const workspace = await DemoBuilderPage();
    expect(() => DemoLayout({ children: workspace })).toThrow("404");
    expect(oldLabRedirect(new NextRequest("https://example.com/builder-lab?demo=1")).status).toBe(404);
    expect((await BuilderPage({ searchParams: Promise.resolve({ ui: "classic" }) })).type).toBe(BuilderPageClient);
  });

  it("öppnar den klassiska byggaren när användaren börjar om", () => {
    expect(builderResetHref(new URLSearchParams("ui=studio&project=old"))).toBe("/builder");
    expect(builderResetHref(new URLSearchParams("ui=classic"), "a/b")).toBe("/builder?ui=classic&restartedFrom=a%2Fb");
    expect(builderResetHref(new URLSearchParams("project=old"))).toBe("/builder");
  });
});
