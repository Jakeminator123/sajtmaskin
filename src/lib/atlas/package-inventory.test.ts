// @vitest-environment node
import { describe, expect, it } from "vitest";
import flyGuestManifest from "../../../preview-host/guest/warm/package.json";
import { buildCompleteProject } from "../gen/export/project-scaffold";
import { buildPackageInventory } from "./package-inventory";

describe("atlas package inventory", () => {
  it("preserves each owner's direct runtime and dev pins", () => {
    const assembled = buildCompleteProject([]).find(({ path }) => path === "package.json")!;
    const projectManifest = JSON.parse(assembled.content);
    const { project, flyGuest } = buildPackageInventory();

    for (const [inventory, manifest] of [
      [project, projectManifest],
      [flyGuest, flyGuestManifest],
    ] as const) {
      expect(
        Object.fromEntries(inventory.runtime.map(({ name, version }) => [name, version])),
      ).toEqual(manifest.dependencies);
      expect(Object.fromEntries(inventory.dev.map(({ name, version }) => [name, version]))).toEqual(
        manifest.devDependencies,
      );
    }
  });
});
