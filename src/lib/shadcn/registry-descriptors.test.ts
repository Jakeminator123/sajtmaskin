import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  REGISTRY_DESCRIPTORS,
  SHADCN_CLI_VERSION,
  browsableRegistryNamespaces,
  buildShadcnAddCommand,
  canHydrateRegistrySource,
  classifyRegistryEnvironment,
  getAvailableRegistryDescriptor,
  getRegistryDescriptor,
  isRegistryAvailable,
  registryDescriptorsFor,
  requiresPreviewOnly,
  type RegistrySurface,
} from "./registry-descriptors";

const componentsJson = JSON.parse(
  readFileSync(path.join(process.cwd(), "components.json"), "utf8"),
) as { registries?: Record<string, string> };

describe("registry descriptors", () => {
  it("keeps components.json (shadcn CLI/MCP copy) identical to the descriptor URLs", () => {
    expect(componentsJson.registries).toEqual(
      Object.fromEntries(REGISTRY_DESCRIPTORS.map(({ namespace, url }) => [namespace, url])),
    );
  });

  it("pins the add-command CLI version to the dev MCP wrapper's version", () => {
    const wrapper = readFileSync(path.join(process.cwd(), "scripts", "cursor", "shadcn-mcp.cjs"), "utf8");
    expect(wrapper).toContain(`"shadcn@${SHADCN_CLI_VERSION}"`);
    // The command is copied by customers: a bump is a decision, made here too.
    expect(buildShadcnAddCommand("@shadcn", "login-03")).toBe("npx shadcn@4.23.1 add login-03");
    expect(buildShadcnAddCommand("@shadcn", "login-03")).toBe(`npx shadcn@${SHADCN_CLI_VERSION} add login-03`);
    expect(buildShadcnAddCommand("@tailark-oss", "mist-faqs-1"))
      .toBe(`npx shadcn@${SHADCN_CLI_VERSION} add @tailark-oss/mist-faqs-1`);
  });

  it("describes the decided market sources and drops @magicui", () => {
    expect(REGISTRY_DESCRIPTORS.map(({ namespace }) => namespace)).toEqual([
      "@shadcnblocks", "@tailark-oss", "@sajtmaskin", "@klarhimmel", "@weinc",
    ]);
    expect(browsableRegistryNamespaces()).toEqual(["@shadcnblocks"]);
    expect(registryDescriptorsFor("propose", "preview").map(({ namespace }) => namespace)).toEqual([
      "@shadcnblocks", "@tailark-oss", "@sajtmaskin", "@klarhimmel", "@weinc",
    ]);
    const own = REGISTRY_DESCRIPTORS.find(({ namespace }) => namespace === "@sajtmaskin");
    expect(own).toMatchObject({ source: "in-process", install: "verified" });
  });

  it("answers the client hydration question per namespace", () => {
    expect(canHydrateRegistrySource("@shadcn")).toBe(true);
    expect(canHydrateRegistrySource("@shadcnblocks")).toBe(true);
    expect(canHydrateRegistrySource("@tailark-oss")).toBe(true);
    expect(canHydrateRegistrySource("@sajtmaskin")).toBe(true);
    expect(canHydrateRegistrySource("@magicui")).toBe(false);
  });

  it("declares a key only for shadcnblocks, with a no-key public list", () => {
    const keyed = REGISTRY_DESCRIPTORS.filter(({ auth }) => auth);
    expect(keyed.map(({ namespace }) => namespace)).toEqual(["@shadcnblocks"]);
    expect(keyed[0]?.publicItems?.length).toBeGreaterThan(0);
  });

  it("documents maxPerGeneration as not applied while no runtime code reads it", () => {
    const src = path.join(process.cwd(), "src");
    const readers = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/u.test(file) && !/\.test\.tsx?$/u.test(file))
      .filter((file) => readFileSync(path.join(src, file), "utf8").includes("maxPerGeneration"))
      .map((file) => file.replaceAll("\\", "/"));
    // Only the descriptor type declares the field; a reader that caps a build must update the contract too.
    expect(readers).toEqual(["lib/shadcn/registry-descriptors.ts"]);
    const contract = readFileSync(path.join(process.cwd(), "docs", "contracts", "component-library.md"), "utf8");
    expect(contract).not.toMatch(/applied by the ranker/u);
    expect(contract).toContain("`maxPerGeneration` is not applied");
  });

  describe("licence marking and the preview-only gate", () => {
    const PREVIEW_ONLY = ["@klarhimmel", "@weinc"];
    const SURFACES: RegistrySurface[] = ["browse", "propose", "resolver", "insert"];

    it("marks the licence of both new registries and keeps them out of production", () => {
      expect(getRegistryDescriptor("@klarhimmel")).toMatchObject({
        license: { id: "unknown", status: "unverified" },
        availability: "preview-only",
        maxPerGeneration: 2,
      });
      expect(getRegistryDescriptor("@weinc")).toMatchObject({
        license: { id: "MIT", status: "claimed" },
        availability: "preview-only",
        maxPerGeneration: 2,
      });
    });

    it("exposes no preview-only registry on any surface in production", () => {
      for (const surface of SURFACES) {
        const production = registryDescriptorsFor(surface, "production").map(({ namespace }) => namespace);
        for (const namespace of PREVIEW_ONLY) expect(production, surface).not.toContain(namespace);
      }
      expect(registryDescriptorsFor("resolver", "production").map(({ namespace }) => namespace)).toEqual([
        "@shadcnblocks", "@tailark-oss", "@sajtmaskin",
      ]);
      for (const namespace of PREVIEW_ONLY) {
        expect(getAvailableRegistryDescriptor(namespace, "production")).toBeUndefined();
        expect(getAvailableRegistryDescriptor(namespace, "preview")?.namespace).toBe(namespace);
        expect(getAvailableRegistryDescriptor(namespace, "development")?.namespace).toBe(namespace);
      }
      // Unrestricted registries are unaffected by the environment.
      expect(getAvailableRegistryDescriptor("@sajtmaskin", "production")?.namespace).toBe("@sajtmaskin");
    });

    it("classifies the deployment and fails closed without a Vercel signal", () => {
      expect(classifyRegistryEnvironment("production", "production")).toBe("production");
      expect(classifyRegistryEnvironment("preview", "production")).toBe("preview");
      expect(classifyRegistryEnvironment(" Preview ", "production")).toBe("preview");
      expect(classifyRegistryEnvironment("development", "development")).toBe("development");
      // `next start` outside Vercel, or the browser bundle: production.
      expect(classifyRegistryEnvironment(undefined, "production")).toBe("production");
      expect(classifyRegistryEnvironment("", "production")).toBe("production");
      expect(classifyRegistryEnvironment("staging", "production")).toBe("production");
      expect(classifyRegistryEnvironment(undefined, "development")).toBe("development");
      expect(classifyRegistryEnvironment(undefined, "test")).toBe("development");
    });

    /** The invariant `validate` enforces at load: such a licence can never be `all`. */
    it("requires preview-only for unverified and Commons Clause licences", () => {
      expect(requiresPreviewOnly({ id: "unknown", status: "unverified" })).toBe(true);
      expect(requiresPreviewOnly({ id: "MIT", status: "verified", restriction: "commons-clause" })).toBe(true);
      expect(requiresPreviewOnly({ id: "MIT", status: "claimed" })).toBe(false);
      expect(requiresPreviewOnly({ id: "MIT", status: "verified" })).toBe(false);
      expect(requiresPreviewOnly(undefined)).toBe(false);
      for (const descriptor of REGISTRY_DESCRIPTORS) {
        if (requiresPreviewOnly(descriptor.license)) {
          expect(descriptor.availability, descriptor.namespace).toBe("preview-only");
          expect(isRegistryAvailable(descriptor, "production"), descriptor.namespace).toBe(false);
        }
      }
    });

    it("keeps new registries out of Bläddra and seeded for offline ranking", () => {
      for (const namespace of PREVIEW_ONLY) {
        const descriptor = getRegistryDescriptor(namespace)!;
        expect(descriptor.surfaces).not.toContain("browse");
        expect(Object.keys(descriptor.sectionMappings).length).toBeGreaterThan(0);
        expect(descriptor.source).toBe("http");
        expect(descriptor.auth).toBeUndefined();
      }
    });
  });
});
