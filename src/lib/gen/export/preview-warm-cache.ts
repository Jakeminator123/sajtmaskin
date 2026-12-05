/**
 * Packages the preview guest image puts in its npm cache on top of the
 * baseline (`preview-host/guest/warm/cache-packages.json`).
 *
 * A project that is the baseline plus dossier packages starts from the warm
 * baseline `node_modules` and installs only the delta. With the delta's
 * tarballs already in the image's cache that install needs no network.
 *
 * The list is every dependency a dossier manifest declares that is not in the
 * baseline, with the range the export path would pin (manifest pin first, then
 * `KNOWN_PACKAGES`). It is generated, never hand-edited:
 * `npm run preview-warm:write` / `npm run preview-warm:check`.
 */
import { parseManifestDependencySpec, resolveExportableVersion } from "@/lib/gen/autofix/dep-completer";
import { getAllDossiers } from "@/lib/gen/dossiers/registry";

import { baselinePackageJsonContent } from "./project-scaffold";

export interface PreviewWarmCacheFile {
  generatedBy: string;
  packages: Record<string, string>;
}

function baselinePackageNames(): Set<string> {
  const baseline = JSON.parse(baselinePackageJsonContent()) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  return new Set([...Object.keys(baseline.dependencies ?? {}), ...Object.keys(baseline.devDependencies ?? {})]);
}

/** Dossier packages outside the baseline, sorted by name, with their export range. */
export function buildPreviewWarmCachePackages(): Record<string, string> {
  const baseline = baselinePackageNames();
  const packages = new Map<string, string>();
  for (const dossier of getAllDossiers()) {
    for (const raw of dossier.dependencies ?? []) {
      const { pkg, version } = parseManifestDependencySpec(raw);
      if (!pkg || baseline.has(pkg)) continue;
      const range = version ?? resolveExportableVersion(pkg);
      if (!range) {
        throw new Error(
          `Dossier "${dossier.id}" depends on "${pkg}" without a version in the manifest or KNOWN_PACKAGES.`,
        );
      }
      packages.set(pkg, range);
    }
  }
  return Object.fromEntries([...packages].sort(([a], [b]) => a.localeCompare(b, "en")));
}

/** Exact bytes of `preview-host/guest/warm/cache-packages.json`. */
export function previewWarmCacheFileContent(): string {
  const file: PreviewWarmCacheFile = {
    generatedBy: "npm run preview-warm:write",
    packages: buildPreviewWarmCachePackages(),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}
