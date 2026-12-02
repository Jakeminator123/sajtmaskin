import { applyPreviewOnlyRules } from "@/lib/gen/suspense/default-rules";
import { resolveRuntimePlaceholderRoute } from "@/lib/gen/export/placeholder-route";
import { parsePackageJsonRecord } from "@/lib/gen/validation/package-tree-compat";
import type { CodeFile } from "./types";

const PREVIEW_STRIPPABLE_EXT_RE = /\.(?:[mc]?tsx?|[mc]?jsx?)$/i;
const PREVIEW_NEXT_CONFIG = {
  path: "next.config.mjs",
  content: "export default {};\n",
  language: "js",
};

/** Match Next's owned project configs, including its native TypeScript module. */
export function isPreviewNextConfigPath(path: string): boolean {
  return /^next\.config\.(mts|ts|mjs|js)$/.test(path);
}

export function resolveRuntimeNextConfig(files: readonly CodeFile[]): CodeFile | null {
  if (files.some((file) => isPreviewNextConfigPath(file.path))) return null;
  const packageFile = files.find((file) => file.path === "package.json");
  if (!packageFile) return null;
  const pkg = parsePackageJsonRecord(packageFile.content);
  const dependency = [pkg?.dependencies, pkg?.devDependencies, pkg?.optionalDependencies]
    .some((value) => {
      if (!value || typeof value !== "object") return false;
      const version = (value as Record<string, unknown>).next;
      return typeof version === "string" && version.trim() !== "";
    });
  return dependency ? PREVIEW_NEXT_CONFIG : null;
}

/** Append runtime-only files without making them part of the stored project. */
export function prepareVerbatimPreviewFiles(files: CodeFile[]): CodeFile[] {
  const placeholder = resolveRuntimePlaceholderRoute(files);
  const config = resolveRuntimeNextConfig(files);
  return [
    ...files,
    ...(placeholder ? [placeholder] : []),
    ...(config ? [config] : []),
  ];
}

/**
 * Neither preview lane can run `next/headers`, `next/og` or `server-only`: the
 * Fly host has no request scope for them and the same-origin shim has no module
 * for them at all. The copy each lane receives gets those imports commented out;
 * the saved artefact keeps them. Every path that ships generated files to a
 * preview must go through here — see `createPreviewOnlyRules`.
 */
export function applyPreviewOnlyRulesToFiles(files: CodeFile[]): CodeFile[] {
  return files.map((file) => {
    if (!PREVIEW_STRIPPABLE_EXT_RE.test(file.path)) return file;
    const content = applyPreviewOnlyRules(file.content);
    return content === file.content ? file : { ...file, content };
  });
}
