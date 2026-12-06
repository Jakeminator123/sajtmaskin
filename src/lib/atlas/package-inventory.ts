import flyGuestManifest from "../../../preview-host/guest/warm/package.json";
import { mergePackageJsonWithBaseline } from "../gen/export/project-scaffold";

type PackageVersion = { name: string; version: string };

function listVersions(section: Record<string, string>): PackageVersion[] {
  return Object.entries(section)
    .map(([name, version]) => ({ name, version }))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
}

/** Project both build-time manifests on the server or in the HTML export CLI. */
export function buildPackageInventory() {
  // Own-engine previews use this merge too. Imported repos bring their own manifest.
  const projectManifest = mergePackageJsonWithBaseline({}, { dependencies: {} });

  return {
    project: {
      source: "src/lib/gen/export/project-scaffold.ts",
      runtime: listVersions(projectManifest.dependencies as Record<string, string>),
      dev: listVersions(projectManifest.devDependencies as Record<string, string>),
    },
    flyGuest: {
      source: "preview-host/guest/warm/package.json",
      runtime: listVersions(flyGuestManifest.dependencies),
      dev: listVersions(flyGuestManifest.devDependencies),
    },
  };
}

export type AtlasPackageInventory = ReturnType<typeof buildPackageInventory>;
