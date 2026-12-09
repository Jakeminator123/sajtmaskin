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
import AtlasLayout from "../atlas/layout";
import AlinaPathPage from "../atlas/alina/page";
import { AlinaPathView } from "@/components/atlas/alina-path-sheet";
import CanvasBookmark from "./builder/canvas/page";
import DemoPage from "./page";

const access = vi.hoisted(() => ({ hosted: vi.fn(), admin: vi.fn(), text: vi.fn() }));
vi.mock("@/lib/openclaw/alina-rosa-availability", () => ({ isRosaAlinaTextAvailable: access.text }));
vi.mock("@/lib/avatar/alina-hosted", () => ({ hostedAlina: access.hosted }));
vi.mock("@/lib/auth/admin", () => ({ getAdminUserForPage: access.admin }));
vi.mock("@/lib/auth/auth", () => ({ getCurrentUserFromCookies: async () => null }));
vi.mock("next/navigation", () => ({
  notFound() { throw new Error("404"); },
  redirect(url: string) { throw new Error(url); },
}));
vi.mock("../builder/BuilderPageClient", () => ({ BuilderPageClient: () => null }));
vi.mock("./_components/demo-start", () => ({ DemoStart: () => null }));
vi.mock("./_components/demo-workspace", () => ({ DemoWorkspace: () => null }));
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe("ingångar till byggaren och demon", () => {
  it("öppnar den fristående atlasen från gamla länkar och bevarar ett inloggningskvitto", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    await expect(DemoBuilderPage({ searchParams: Promise.resolve({ guide: "rosa" }) }))
      .rejects.toThrow("/atlas/mall");
    await expect(DemoBuilderPage({ searchParams: Promise.resolve({ guide: "rosa", resume: "a&b" }) }))
      .rejects.toThrow("/atlas/mall?resume=a%26b");
    await expect(CanvasBookmark({ searchParams: Promise.resolve({ steg: "dossiers" }) })).rejects.toThrow("/atlas?steg=dossiers");
    expect((await DemoBuilderPage({ searchParams: Promise.resolve({ guide: "annan" }) })).type).toBe(DemoWorkspace);
    expect(access.admin).not.toHaveBeenCalled();
  });
  it("räknar fram Alinas väg på servern ur adressens val och faller tillbaka på exemplet", async () => {
    const chosen = await AlinaPathPage({ searchParams: Promise.resolve({ tema: "mat", stil: ["minimal", "bold"] }) });
    const view = chosen.props.children;
    expect(view.type).toBe(AlinaPathView);
    expect(view.props.sheet.choice).toEqual({ theme: "mat", action: "boka", style: "minimal" });
    const fallback = await AlinaPathPage({ searchParams: Promise.resolve({ tema: "<b>", atgard: "x" }) });
    expect(fallback.props.children.props.sheet.choice).toEqual({ theme: "bygg", action: "offert" });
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
    expect((await DemoLayout({ children: workspace })).type).toBe(DemoSession);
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
    await expect(DemoLayout({ children: DemoPage() })).rejects.toThrow("404");
    expect(() => AtlasLayout({ children: "Mall" })).toThrow("404");
    await expect(DemoBuilderPage({ searchParams: Promise.resolve({ guide: "rosa" }) })).rejects.toThrow("404");
    const workspace = await DemoBuilderPage();
    await expect(DemoLayout({ children: workspace })).rejects.toThrow("404");
    expect(oldLabRedirect(new NextRequest("https://example.com/builder-lab?demo=1")).status).toBe(404);
    expect((await BuilderPage({ searchParams: Promise.resolve({ ui: "classic" }) })).type).toBe(BuilderPageClient);
  });

  it("öppnar den klassiska byggaren när användaren börjar om", () => {
    expect(builderResetHref(new URLSearchParams("ui=studio&project=old"))).toBe("/builder");
    expect(builderResetHref(new URLSearchParams("ui=classic"), "a/b")).toBe("/builder?ui=classic&restartedFrom=a%2Fb");
    expect(builderResetHref(new URLSearchParams("project=old"))).toBe("/builder");
  });
});
