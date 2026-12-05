import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  REGISTRY_DESCRIPTORS,
  SHADCN_CLI_VERSION,
  browsableRegistryNamespaces,
  buildShadcnAddCommand,
  canHydrateRegistrySource,
  registryDescriptorsFor,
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
      "@shadcnblocks", "@tailark-oss", "@sajtmaskin",
    ]);
    expect(browsableRegistryNamespaces()).toEqual(["@shadcnblocks"]);
    expect(registryDescriptorsFor("propose").map(({ namespace }) => namespace)).toEqual([
      "@shadcnblocks", "@tailark-oss", "@sajtmaskin",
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
});
