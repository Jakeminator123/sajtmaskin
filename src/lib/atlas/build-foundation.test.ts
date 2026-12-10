import { describe, expect, it } from "vitest";
import {
  PAGE_FILE_PATH_PATTERN,
  routeFromPageFile,
  toBuildFoundationRow,
  type StoredBuildFoundation,
} from "./build-foundation";

const full: StoredBuildFoundation = {
  chatId: "chat_full",
  chatCreatedAt: "2026-12-09T18:00:00.000Z",
  projectName: "Bageriet AB",
  kostnadsfri: false,
  telemetry: {
    createdAt: "2026-12-09T18:04:00.000Z",
    scaffoldId: "landing-page",
    variantId: "warm-local",
    buildIntent: "website",
    buildSpec: { generationMode: "init", scaffoldId: "landing-page", stylePack: "brand-led" },
    selectedDossierIds: ["calcom-booking"],
    interpretationFallback: null,
  },
  firstPromptLog: { modelTier: "premium", buildMethod: "freeform", designTheme: "look-sera" },
  snapshotModelTier: "ultra",
  routePlan: {
    siteType: "brochure",
    routes: [
      { path: "/", name: "Hem", intent: "home", required: true },
      { path: "/om", name: "Om", intent: "about", required: false },
      { path: "/kontakt", name: "Kontakt", intent: "contact", required: false },
    ],
  },
  pagePaths: ["app/page.tsx", "app/om/page.tsx", "app/kontakt/page.tsx"],
};

describe("toBuildFoundationRow", () => {
  it("maps a complete build", () => {
    const row = toBuildFoundationRow(full);
    expect(row).toEqual({
      chatId: "chat_full",
      createdAt: "2026-12-09T18:00:00.000Z",
      company: "Bageriet AB",
      scaffoldId: "landing-page",
      variantId: "warm-local",
      look: "Redaktionell & elegant",
      target: "Hemsida",
      plannedRoutes: ["/", "/om", "/kontakt"],
      builtRoutes: ["/", "/kontakt", "/om"],
      missingRoutes: [],
      pagesDiffer: false,
      blocks: ["calcom-booking"],
      blocksFallback: null,
      modelTier: { label: "Hög", latestOnly: false },
      entry: "Fri text",
    });
  });

  it("shows missing values for a build without BuildSpec or telemetry", () => {
    const row = toBuildFoundationRow({
      chatId: "chat_old",
      chatCreatedAt: "2026-06-22T10:00:00.000Z",
      projectName: null,
      kostnadsfri: false,
      telemetry: null,
      firstPromptLog: null,
      snapshotModelTier: null,
      routePlan: null,
      pagePaths: null,
    });
    expect(row).toMatchObject({
      company: null,
      scaffoldId: null,
      variantId: null,
      look: null,
      target: null,
      plannedRoutes: null,
      builtRoutes: null,
      missingRoutes: [],
      pagesDiffer: false,
      blocks: null,
      blocksFallback: null,
      modelTier: null,
      entry: null,
    });
  });

  it("does not read a missing block list as «none» on rows older than the field", () => {
    const old = toBuildFoundationRow({
      ...full,
      telemetry: { ...full.telemetry!, createdAt: "2026-05-01T00:00:00.000Z", buildSpec: null, selectedDossierIds: null },
    });
    expect(old.blocks).toBeNull();
    const recent = toBuildFoundationRow({ ...full, telemetry: { ...full.telemetry!, selectedDossierIds: null } });
    expect(recent.blocks).toEqual([]);
  });

  // Plan 2026-12-08 §5.6, D2: why the build selected no functions from the text.
  it.each([
    ["timeout", "tidsgränsen"],
    ["error", "ett fel"],
    ["unparsed", "ett oläsbart svar"],
  ])("names the safe default's reason %s in plain words", (reason, words) => {
    const row = toBuildFoundationRow({
      ...full, telemetry: { ...full.telemetry!, selectedDossierIds: null, interpretationFallback: { reason } },
    });
    expect(row.blocks).toEqual([]);
    expect(row.blocksFallback).toBe(`Säker standard: tolkningen svarade inte (${words}), inga funktioner valdes ur texten`);
  });

  it("shows no reason without the key or with a malformed one", () => {
    expect(toBuildFoundationRow(full).blocksFallback).toBeNull();
    for (const interpretationFallback of ["timeout", { reason: 7 }, []]) {
      expect(toBuildFoundationRow({ ...full, telemetry: { ...full.telemetry!, interpretationFallback } }).blocksFallback).toBeNull();
    }
  });

  it("flags a build whose planned and built page counts differ", () => {
    const row = toBuildFoundationRow({ ...full, pagePaths: ["app/page.tsx"] });
    expect(row.plannedRoutes).toHaveLength(3);
    expect(row.builtRoutes).toEqual(["/"]);
    expect(row.pagesDiffer).toBe(true);
    expect(row.missingRoutes).toEqual(["/om", "/kontakt"]);
  });

  it("marks a campaign build and falls back to the latest tier, labelled as such", () => {
    const row = toBuildFoundationRow({
      ...full,
      kostnadsfri: true,
      firstPromptLog: { modelTier: null, buildMethod: null, designTheme: "off" },
    });
    expect(row.entry).toBe("Kostnadsfri");
    expect(row.look).toBe("Ingen");
    expect(row.modelTier).toEqual({ label: "Extra hög · Astra", latestOnly: true });
    expect(toBuildFoundationRow({ ...full, firstPromptLog: { ...full.firstPromptLog!, designTheme: "violet" } }).look)
      .toBe("Färgtema violet");
  });

  it("reads a stored prompt log without a look as Auto, but not before the field existed", () => {
    const auto = { ...full, firstPromptLog: { ...full.firstPromptLog!, designTheme: null } };
    expect(toBuildFoundationRow(auto).look).toBe("Auto");
    expect(toBuildFoundationRow({ ...auto, chatCreatedAt: "2026-03-01T00:00:00.000Z" }).look).toBeNull();
    expect(toBuildFoundationRow({ ...full, firstPromptLog: null }).look).toBeNull();
  });

  it("reads hemsida/app from the explicit build choice when telemetry has no intent", () => {
    const row = toBuildFoundationRow({
      ...full,
      telemetry: { ...full.telemetry!, buildIntent: null, buildSpec: { initBuildChoices: { buildIntent: "app" } } },
    });
    expect(row.target).toBe("App");
  });
});

describe("page files", () => {
  it("turns page files into routes, ignoring route groups", () => {
    expect(routeFromPageFile("app/page.tsx")).toBe("/");
    expect(routeFromPageFile("app/(site)/om/page.tsx")).toBe("/om");
    expect(routeFromPageFile("src/app/blogg/[slug]/page.tsx")).toBe("/blogg/[slug]");
  });

  it("the stored-files pattern finds page paths but not page-like content", () => {
    const filesJson = JSON.stringify([
      { path: "app/page.tsx", content: 'const x = {"path":"app/fake/page.tsx"}' },
      { path: "app/om/page.tsx", content: "" },
      { path: "components/page-elements.tsx", content: "" },
      { path: "app/layout.tsx", content: "" },
    ]);
    const found = [...filesJson.matchAll(new RegExp(PAGE_FILE_PATH_PATTERN, "g"))].map((match) => match[1]);
    expect(found).toEqual(["app/page.tsx", "app/om/page.tsx"]);
  });
});
