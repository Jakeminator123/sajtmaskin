import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript";
import { collectRequiredUiComponents } from "@/lib/gen/export/project-scaffold-ui-reader";
import type { CodeFile } from "@/lib/gen/parser";
import { validateFilePath } from "@/lib/gen/security/path-validator";
import { REGISTRY_CHOICES, type RegistryChoiceId } from "@/lib/openclaw/registry-choice";
import { buildRegistryItem } from "./registry";

const REGISTRY_EXPORTS = {
  "@sajtmaskin/restaurant-menu-list": "RestaurantMenuList",
  "@sajtmaskin/restaurant-menu-tabs": "RestaurantMenuTabs",
  "@sajtmaskin/saas-hero": "SaasHero",
  "@sajtmaskin/pricing-section": "PricingSection",
  "@sajtmaskin/faq-accordion": "FaqAccordion",
} satisfies Record<RegistryChoiceId, string>;

const UI_DIRECTORY = "components/blocks/registry-ui";
const ALLOWED_PRIMITIVES = new Set(["accordion", "badge", "button", "card"]);
const ALLOWED_PACKAGES = new Set(["class-variance-authority", "clsx", "lucide-react", "radix-ui", "tailwind-merge"]);
const BLOCK_FILE = /^components\/blocks\/[a-z][a-z0-9-]*\.(?:tsx|module\.css)$/;

// SHA-256 fingerprints of the complete shipped menu file sets at e31b625,
// before the blocks accepted an id. Legacy receipts do not store file digests.
const legacyMenuDigests = new Map<string, Record<string, string>>([
  ["components/blocks/restaurant-menu-list.tsx", {
    "components/blocks/restaurant-menu-list.tsx": "c9e533525139af2d3c8f8859740e8da696c3bdbc202cb79841b0a20d197399d2",
  }],
  ["components/blocks/restaurant-menu-tabs.tsx", {
    "components/blocks/restaurant-menu-tabs.tsx": "3ece5f16cdc999ee7335fc32514580dd9a71aa039c394c8e824871a7fd660280",
    "components/blocks/restaurant-menu-dish.tsx": "27516e32287cd12810b31f7b4a20ccb52b94785e0c7c0d132e035f989bfd8f3f",
    "components/blocks/restaurant-menu-tabs.module.css": "6589700431529ca37066ed5c5de5b060aac20f0ad8e93ae0c9c3f6bb1f7cae4b",
  }],
]);

function installationFileDigest(content: string) {
  return createHash("sha256").update(content.replace(/\r\n/g, "\n").trim()).digest("hex");
}

export function installationPathKey(path: string) {
  return path.toLowerCase().replace(/^src\//, "").replace(/\.[tj]sx?$/, "");
}

function matchesMenuFileSet(
  expected: Readonly<Record<string, string>>, files: ReadonlyMap<string, string>, installed?: readonly string[],
): boolean {
  const known = Object.entries(expected);
  if (installed && installed.length !== known.length) return false;
  if (!known.every(([path, digest]) => {
    const content = files.get(path);
    return (!installed || installed.includes(path)) && content !== undefined && installationFileDigest(content) === digest;
  })) return false;

  // An extra file resolving to the same module can shadow the known source.
  const modules = new Set(known.map(([path]) => installationPathKey(path)));
  return [...files.keys()].every((path) => Object.hasOwn(expected, path) || !modules.has(installationPathKey(path)));
}

export function matchesCurrentMenuInstallation(
  expected: readonly CodeFile[], files: ReadonlyMap<string, string>, installed: readonly string[],
): boolean {
  const digests = Object.fromEntries(expected.map(({ path, content }) => [path, installationFileDigest(content)]));
  return matchesMenuFileSet(digests, files, installed);
}

export function matchesKnownLegacyMenuInstallation(
  entryPath: string, files: ReadonlyMap<string, string>, installed?: readonly string[],
): boolean {
  const historical = legacyMenuDigests.get(entryPath);
  return historical !== undefined && matchesMenuFileSet(historical, files, installed);
}

function installedFile(path: string, content: string): CodeFile {
  return { path, content: content.replace(/\r\n/g, "\n"), language: path.split(".").at(-1)! };
}

function resolveDependencies(files: CodeFile[], registryDependencies: string[]): CodeFile[] | null {
  if (!registryDependencies.length) return files;
  if (registryDependencies.some((name) => !ALLOWED_PRIMITIVES.has(name))) return null;

  // Copy the same React-safe UI sources the engine uses, under a path that
  // cannot replace the customer's existing components/ui or lib/utils.
  const primitives = collectRequiredUiComponents(files);
  if (primitives.length !== new Set(registryDependencies).size ||
      primitives.some(({ filename }) => !registryDependencies.includes(filename.slice(0, -4)))) return null;
  const utilsPath = join(/* turbopackIgnore: true */ process.cwd(), "src", "lib", "utils.ts");
  const utils = readFileSync(/* turbopackIgnore: true */ utilsPath, "utf8");
  const remapImports = (content: string, prefix: string) => content
    .replace(/(["'])@\/components\/ui\/([a-z-]+)\1/g, `$1${prefix}$2$1`)
    .replace(/(["'])@\/lib\/utils\1/g, `$1${prefix}utils$1`);
  return [
    ...files.map(({ path, content }) => installedFile(path, remapImports(content, "./registry-ui/"))),
    ...primitives.map(({ filename, content }) => installedFile(`${UI_DIRECTORY}/${filename}`, remapImports(content, "./"))),
    installedFile(`${UI_DIRECTORY}/utils.ts`, utils),
  ];
}

function resolvePackages(files: readonly CodeFile[], declared: readonly string[]): string[] | null {
  const paths = new Set(files.map(({ path }) => path));
  if (paths.size !== files.length || files.some(({ path }) => !validateFilePath(path).valid)) return null;
  const packages = new Set(declared);
  for (const { path, content } of files) {
    if (path.endsWith(".css")) continue;
    for (const { fileName: imported } of ts.preProcessFile(content, true).importedFiles) {
      if (imported.startsWith("@/") || imported.startsWith(".")) {
        const dependency = imported.startsWith("@/") ? imported.slice(2) : posix.join(posix.dirname(path), imported);
        if (![dependency, `${dependency}.tsx`, `${dependency}.ts`].some((candidate) => paths.has(candidate))) return null;
      } else if (imported !== "react") {
        packages.add(imported);
      }
    }
  }
  return [...packages].every((name) => ALLOWED_PACKAGES.has(name)) ? [...packages].sort() : null;
}

export function readRegistryInstallation(itemId: string) {
  if (!Object.hasOwn(REGISTRY_EXPORTS, itemId)) return null;
  const id = itemId as RegistryChoiceId;
  const name = id.slice("@sajtmaskin/".length);
  try {
    const item = buildRegistryItem(name);
    if (!item?.files?.length || item.css || item.cssVars) return null;
    const blockFiles: CodeFile[] = [];
    for (const { target, content } of item.files) {
      if (!target || !BLOCK_FILE.test(target) || !content?.trim()) return null;
      blockFiles.push(installedFile(target, content));
    }
    const entryPath = `components/blocks/${name}.tsx`;
    const entryExport = REGISTRY_EXPORTS[id];
    const entry = blockFiles.find(({ path }) => path === entryPath);
    if (!entry || !entry.content.includes(`export function ${entryExport}(`)) return null;

    const files = resolveDependencies(blockFiles, item.registryDependencies ?? []);
    const packages = files && resolvePackages(files, item.dependencies ?? []);
    if (!files || !packages) return null;
    const { section, dataProps } = REGISTRY_CHOICES[id];
    const sourceRevision = createHash("sha256")
      .update(JSON.stringify([id, section, dataProps, entryPath, entryExport, files, packages]))
      .digest("hex");
    return { files, packages, entryPath, entryExport, sourceRevision, dataProps };
  } catch {
    return null;
  }
}
