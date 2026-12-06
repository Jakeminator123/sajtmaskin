type FlatFile = { name: string; content?: string | null };

const HOME_PAGE_FILE_CANDIDATES = ["app/page.tsx", "src/app/page.tsx"] as const;

/**
 * Välj startsidans fil från versionens fillista.
 */
export function resolveHomePageFilePath(files: FlatFile[]): string | null {
  const names = new Set(files.map((f) => f.name));
  for (const candidate of HOME_PAGE_FILE_CANDIDATES) {
    if (names.has(candidate)) return candidate;
  }
  return null;
}
