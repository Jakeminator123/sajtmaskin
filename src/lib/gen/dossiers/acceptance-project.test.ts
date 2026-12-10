import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isBuiltinPackage,
  parseManifestDependencySpec,
  resolveExportableVersion,
} from "@/lib/gen/autofix/dep-completer";
import { getBaselinePackagePins } from "@/lib/gen/export/project-scaffold";
import { getAllDossiers, getDossierFileContent } from "./registry";
import * as registry from "./registry";
import { mapDossierPathToOutput } from "./output-path";
import { ACCEPTANCE_MOUNT_PATH, buildDossierAcceptanceProject } from "./acceptance-project";
import {
  ACCEPTANCE_MOUNT_BY_DOSSIER_ID,
  ACCEPTANCE_UNMOUNTED_DOSSIERS,
} from "./acceptance-mounts";
import type { DossierEntry } from "./types";

function mockAcceptanceDossier(paths: string[], id = "synthetic-acceptance"): void {
  const dossier: DossierEntry = {
    class: "soft",
    id,
    label: "Synthetic acceptance",
    capability: "synthetic-acceptance",
    codeFidelity: "rewritable",
    complexity: "simple",
    defaultForCapability: false,
    summary: "Synthetic dossier for acceptance path-conflict tests.",
    files: paths.map((path) => ({ path, role: "shared" as const })),
    lastVerified: "2026-01-01",
  };
  vi.spyOn(registry, "getDossierById").mockReturnValue(dossier);
  vi.spyOn(registry, "getDossierFileContent").mockImplementation(
    (_class, _id, path) => `export const source = ${JSON.stringify(path)};`,
  );
}

describe("keyless dossier acceptance project", () => {
  afterEach(() => vi.restoreAllMocks());

  it("materializes every file-shipping dossier (hard + soft) with exact files and deterministic dependencies", () => {
    const fileShippingDossiers = getAllDossiers().filter(
      (dossier) => (dossier.files ?? []).length > 0,
    );
    expect(fileShippingDossiers.length).toBeGreaterThan(0);
    expect(
      fileShippingDossiers.some((dossier) => dossier.class === "soft"),
      "soft dossiers with files must be covered — maplibre-map's broken verbatim import rotted unnoticed under the former hard-only matrix",
    ).toBe(true);

    const baselinePins = getBaselinePackagePins();
    for (const dossier of fileShippingDossiers) {
      const project = buildDossierAcceptanceProject(dossier.id);
      const byPath = new Map(project.files.map((file) => [file.path, file.content]));
      expect(byPath.has("package.json"), dossier.id).toBe(true);
      if (project.scaffoldId === "landing-page") {
        for (const component of ["badge", "button", "card", "separator"]) {
          expect(
            byPath.has(`components/ui/${component}.tsx`),
            `${dossier.id}: landing-page scaffold needs ${component}`,
          ).toBe(true);
        }
      }
      expect(byPath.get(".env.local"), `${dossier.id} must use preview placeholders`).toContain(
        "placeholder .env.local for local development (not production secrets)",
      );

      for (const declared of dossier.files ?? []) {
        const outputPath = mapDossierPathToOutput(declared.path);
        expect(byPath.get(outputPath), `${dossier.id}/${outputPath}`).toBe(
          getDossierFileContent(dossier.class, dossier.id, declared.path),
        );
      }

      const packageJson = JSON.parse(byPath.get("package.json")!) as {
        dependencies?: Record<string, string>;
      };
      for (const raw of dossier.dependencies ?? []) {
        const { pkg } = parseManifestDependencySpec(raw);
        if (!pkg || isBuiltinPackage(pkg)) continue;
        // Baslinjens exakta pin vinner (warm-lagret kräver byte-lika
        // package.json); övriga paket får exportens deterministiska intervall.
        expect(packageJson.dependencies?.[pkg], `${dossier.id}: ${pkg}`).toBe(
          baselinePins[pkg] ?? resolveExportableVersion(pkg),
        );
      }
    }
  });

  it("mounts every file-shipping dossier on the acceptance page, or names why not", () => {
    const fileShipping = getAllDossiers()
      .filter((dossier) => (dossier.files ?? []).length > 0)
      .map((dossier) => dossier.id)
      .sort();
    const mounted = Object.keys(ACCEPTANCE_MOUNT_BY_DOSSIER_ID);
    const unmounted = Object.keys(ACCEPTANCE_UNMOUNTED_DOSSIERS);

    expect(
      fileShipping.filter((id) => !mounted.includes(id) && !unmounted.includes(id)),
      "file-shipping dossier without an acceptance page: add it to acceptance-mounts.ts",
    ).toEqual([]);
    expect(mounted.filter((id) => unmounted.includes(id)), "mounted and unmounted").toEqual([]);
    expect(
      [...mounted, ...unmounted].filter((id) => !fileShipping.includes(id)),
      "stale entry for a dossier that no longer ships files",
    ).toEqual([]);
    for (const [id, reason] of Object.entries(ACCEPTANCE_UNMOUNTED_DOSSIERS)) {
      expect(reason.trim().length, `${id}: unmounted without a reason`).toBeGreaterThan(20);
    }
  });

  it.each(Object.keys(ACCEPTANCE_MOUNT_BY_DOSSIER_ID))(
    "mount page for %s imports the dossier's own files and only materialized modules",
    (dossierId) => {
      const dossier = getAllDossiers().find((entry) => entry.id === dossierId)!;
      const project = buildDossierAcceptanceProject(dossierId);
      const paths = new Set(project.files.map((file) => file.path));
      const page = project.files.find((file) => file.path === ACCEPTANCE_MOUNT_PATH);
      expect(page?.content, `${dossierId}: mount page`).toBe(
        ACCEPTANCE_MOUNT_BY_DOSSIER_ID[dossierId],
      );
      expect(page!.content).toMatch(/export default function \w+/);

      const aliasImports = [...page!.content.matchAll(/from "@\/([^"]+)"/g)].map((m) => m[1]);
      const resolved = aliasImports.map((specifier) =>
        ["ts", "tsx"].map((ext) => `${specifier}.${ext}`).find((path) => paths.has(path)),
      );
      expect(
        aliasImports.filter((_, index) => resolved[index] === undefined),
        `${dossierId}: mount imports a module the project does not contain`,
      ).toEqual([]);
      const dossierOutputs = new Set(
        (dossier.files ?? []).map((file) => mapDossierPathToOutput(file.path)),
      );
      expect(
        resolved.some((path) => path !== undefined && dossierOutputs.has(path)),
        `${dossierId}: mount must use at least one file the dossier ships`,
      ).toBe(true);
    },
  );

  it.each([
    {
      dossierId: "stripe-checkout",
      scaffoldId: "ecommerce",
      sentinel: "app/product/[id]/page.tsx",
      mountImport: 'from "@/components/checkout-button"',
      mountRender: '<CheckoutButton priceId="" />',
      exportPath: "components/checkout-button.tsx",
      exportDeclaration: "export function CheckoutButton",
    },
    {
      dossierId: "postgres-drizzle",
      scaffoldId: "dashboard",
      sentinel: "app/users/page.tsx",
      mountImport: 'from "@/lib/db/seed-data"',
      mountRender: "seedData.length",
      exportPath: "lib/db/seed-data.ts",
      exportDeclaration: "export const seedData",
    },
    {
      dossierId: "mailchimp-newsletter",
      scaffoldId: "blog",
      sentinel: "app/blog/[slug]/page.tsx",
      mountImport: 'from "@/components/newsletter-form"',
      mountRender: "<NewsletterForm />",
      exportPath: "components/newsletter-form.tsx",
      exportDeclaration: "export function NewsletterForm",
    },
  ] as const)(
    "mounts $dossierId in the existing $scaffoldId fixture without provider calls",
    ({
      dossierId,
      scaffoldId,
      sentinel,
      mountImport,
      mountRender,
      exportPath,
      exportDeclaration,
    }) => {
      const project = buildDossierAcceptanceProject(dossierId);
      const byPath = new Map(project.files.map((file) => [file.path, file.content]));

      expect(project.scaffoldId).toBe(scaffoldId);
      expect(byPath.has(sentinel)).toBe(true);
      expect(byPath.get("app/dossier-acceptance/page.tsx")).toContain(mountImport);
      expect(byPath.get("app/dossier-acceptance/page.tsx")).toContain(mountRender);
      expect(byPath.get(exportPath)).toContain(exportDeclaration);
    },
  );

  it("rejects file-less dossiers because there is nothing to build", () => {
    const fileless = getAllDossiers().find((dossier) => (dossier.files ?? []).length === 0);
    expect(fileless, "expected at least one instructions-only dossier in the pool").toBeDefined();
    expect(() => buildDossierAcceptanceProject(fileless!.id)).toThrow(
      /requires a dossier with declared files/,
    );
  });

  it("allows an exact literal scaffold overlay", () => {
    mockAcceptanceDossier(["app/page.tsx"]);
    const project = buildDossierAcceptanceProject("synthetic-acceptance");
    expect(project.files.find((file) => file.path === "app/page.tsx")?.content).toContain(
      '"app/page.tsx"',
    );
  });

  it("rejects a portable scaffold alias before overwriting it", () => {
    mockAcceptanceDossier(["app/Page.tsx"]);
    expect(() => buildDossierAcceptanceProject("synthetic-acceptance")).toThrow(
      "acceptance-output-conflict",
    );
  });

  it.each(["components", "components/site-header.tsx/child.ts"])(
    "rejects scaffold file/directory conflict %s",
    (path) => {
      mockAcceptanceDossier([path]);
      expect(() => buildDossierAcceptanceProject("synthetic-acceptance")).toThrow(
        "acceptance-output-conflict",
      );
    },
  );

  it("rejects a file/directory conflict with an already materialized dossier file", () => {
    mockAcceptanceDossier(["components/cache", "components/cache/item.ts"]);
    expect(() => buildDossierAcceptanceProject("synthetic-acceptance")).toThrow(
      "acceptance-output-conflict",
    );
  });

  it.each([
    ["app/dossier-acceptance/page.tsx", "acceptance-harness-conflict"],
    ["app/Dossier-Acceptance/page.tsx", "acceptance-harness-conflict"],
    ["app/dossier-acceptance", "acceptance-output-conflict"],
    ["app/dossier-acceptance/page.tsx/child.ts", "acceptance-output-conflict"],
  ])("rejects harness collision %s", (path, reason) => {
    mockAcceptanceDossier([path], "stripe-checkout");
    expect(() => buildDossierAcceptanceProject("stripe-checkout")).toThrow(reason);
  });

  it("allows a scaffold prefix sibling without a slash boundary", () => {
    mockAcceptanceDossier(["components/site-header.tsx-extra"]);
    expect(() => buildDossierAcceptanceProject("synthetic-acceptance")).not.toThrow();
  });

  it("materializes openai-chat with the AI SDK ranges used by the warm typecheck", () => {
    const project = buildDossierAcceptanceProject("openai-chat");
    const packageFile = project.files.find((file) => file.path === "package.json");
    expect(packageFile).toBeDefined();
    const chatRoute = project.files.find((file) => file.path === "app/api/chat/route.ts");
    expect(chatRoute?.content).toContain("await convertToModelMessages(messages)");

    const generated = JSON.parse(packageFile!.content) as {
      dependencies?: Record<string, string>;
    };
    const platform = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const warmCacheDependencies = {
      ...(platform.dependencies ?? {}),
      ...(platform.devDependencies ?? {}),
    };

    for (const dependency of ["ai", "@ai-sdk/openai", "@ai-sdk/react"] as const) {
      expect(
        generated.dependencies?.[dependency],
        `${dependency}: generated VM range must match the platform declaration behind the warm-cache node_modules`,
      ).toBe(warmCacheDependencies[dependency]);
    }
    expect(generated.dependencies?.ai).not.toMatch(/^\^?7(?:\.|$)/);
  });

  it("materializes Clerk route policy beside the verbatim root middleware", () => {
    const project = buildDossierAcceptanceProject("clerk-auth");
    const middleware = project.files.find((file) => file.path === "middleware.ts");
    const policy = project.files.find((file) => file.path === "lib/clerk/protected-routes.ts");

    expect(middleware?.content).toContain('from "./lib/clerk/protected-routes"');
    expect(policy?.content).toContain("export const protectedRoutes");
  });

  it("keeps the MapLibre v6 worker URL before map construction", () => {
    const project = buildDossierAcceptanceProject("maplibre-map");
    const mapDisplay = project.files.find((file) => file.path === "components/map-display.tsx");
    expect(mapDisplay).toBeDefined();

    const workerSetup = mapDisplay!.content.indexOf("maplibregl.setWorkerUrl(");
    const mapConstruction = mapDisplay!.content.indexOf("new maplibregl.Map(");
    expect(workerSetup).toBeGreaterThan(-1);
    expect(mapConstruction).toBeGreaterThan(workerSetup);
    expect(mapDisplay!.content).toContain("maplibre-gl-worker.mjs");
  });
});
