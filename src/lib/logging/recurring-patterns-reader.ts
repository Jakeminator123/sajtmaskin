import fs from "node:fs";
import path from "node:path";
import type { RunFixPattern } from "./generation-log-writer/types";

const SITE_OBSERVABILITY_DIR = path.join(process.cwd(), "logs", "site-observability");
const SITE_LATEST_DIR = "latest";
const FIX_PATTERNS_FILE = "fix-patterns.json";

/**
 * The only reader of `logs/site-observability/<chatId>/latest/fix-patterns.json`
 * (written by `generation-log-writer/observability.ts`). Used by the fixer and
 * the follow-up system prompt to avoid repeating fixes that already failed.
 * Best-effort only: malformed/missing files or an empty chatId return [].
 */
export function readRecurringPatternsForChat(
  chatId: string | null | undefined,
): RunFixPattern[] {
  const trimmed = (chatId ?? "").trim();
  if (!trimmed || trimmed === "-") return [];
  try {
    const filePath = path.join(
      SITE_OBSERVABILITY_DIR,
      trimmed,
      SITE_LATEST_DIR,
      FIX_PATTERNS_FILE,
    );
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RunFixPattern =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as { pattern?: unknown }).pattern === "string" &&
        typeof (item as { occurrences?: unknown }).occurrences === "number",
    );
  } catch {
    return [];
  }
}
