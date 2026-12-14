/**
 * Message protocol between the admin page (`LibraryPreviewFrame`) and the
 * sandboxed preview shell served by `GET /api/alina-library/preview-shell`.
 *
 * The shell is a static, data-free document in `<iframe sandbox="allow-scripts">`
 * (opaque origin). The parent hands it the registry item's source by
 * `postMessage` once the shell says it is ready. Both sides check
 * `event.source` (the opaque origin makes `event.origin` the string "null").
 *
 * Client-safe: constants, types and pure helpers only.
 */
import type { LibraryItemSource } from "../contract";

export const ALINA_PREVIEW_SHELL_PATH = "/api/alina-library/preview-shell";

export const PREVIEW_MESSAGE = {
  /** Shell → parent: the runtime is listening; send the payload. */
  ready: "sm-preview-ready",
  /** Parent → shell: the item source plus the first look (tokens, dark, effects). */
  load: "sm-preview-load",
  /** Parent → shell: new look without new source. */
  update: "sm-preview-update",
  /** Shell → parent: loading / ready / error, with the content height. */
  status: "sm-preview-status",
} as const;

export type PreviewState = "loading" | "ready" | "error";

export interface PreviewEffects {
  /** False stops CSS animations/transitions and motion-library animations. */
  motion?: boolean;
  /** False freezes scroll-linked values (`useScroll`) in motion/framer-motion. */
  parallax?: boolean;
}

export interface PreviewLook {
  /** CSS custom properties set on `:root`, e.g. `{"--primary": "oklch(0.6 0.2 250)"}`. */
  tokens: Record<string, string>;
  dark: boolean;
  effects: PreviewEffects;
}

/** The part of `LibraryItemSource` the shell needs. */
export interface PreviewSourcePayload {
  files: { path: string; content: string; type: string | null }[];
  dependencyFiles: { item: string; path: string; content: string }[];
  npm: string[];
}

export interface PreviewLoadMessage extends PreviewLook {
  type: typeof PREVIEW_MESSAGE.load;
  source: PreviewSourcePayload;
}

export interface PreviewUpdateMessage extends PreviewLook {
  type: typeof PREVIEW_MESSAGE.update;
}

export interface PreviewStatusMessage {
  type: typeof PREVIEW_MESSAGE.status;
  state: PreviewState;
  message?: string;
  height?: number;
}

export const PREVIEW_MIN_HEIGHT = 240;
export const PREVIEW_MAX_HEIGHT = 900;

export function clampPreviewHeight(height: number | null | undefined): number {
  if (typeof height !== "number" || !Number.isFinite(height)) return PREVIEW_MIN_HEIGHT;
  return Math.min(PREVIEW_MAX_HEIGHT, Math.max(PREVIEW_MIN_HEIGHT, Math.round(height)));
}

const TOKEN_NAME = /^--[A-Za-z0-9_-]{1,64}$/;

/** Keeps only well-formed custom properties with short string values. */
export function sanitizePreviewTokens(tokens: Record<string, string> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!tokens || typeof tokens !== "object") return out;
  for (const [name, value] of Object.entries(tokens)) {
    if (!TOKEN_NAME.test(name) || typeof value !== "string" || value.length > 400) continue;
    out[name] = value;
  }
  return out;
}

export function buildPreviewLook(input: {
  tokens?: Record<string, string>;
  dark?: boolean;
  effects?: PreviewEffects;
}): PreviewLook {
  return {
    tokens: sanitizePreviewTokens(input.tokens),
    dark: input.dark === true,
    effects: {
      motion: input.effects?.motion !== false,
      parallax: input.effects?.parallax !== false,
    },
  };
}

export function buildPreviewLoadMessage(source: LibraryItemSource, look: PreviewLook): PreviewLoadMessage {
  return {
    type: PREVIEW_MESSAGE.load,
    source: {
      files: source.files.map((file) => ({ path: file.path, content: file.content, type: file.type })),
      dependencyFiles: source.dependencyFiles.map((file) => ({
        item: file.item,
        path: file.path,
        content: file.content,
      })),
      npm: [...source.npm],
    },
    ...look,
  };
}

export function isPreviewStatusMessage(data: unknown): data is PreviewStatusMessage {
  if (!data || typeof data !== "object") return false;
  const record = data as Record<string, unknown>;
  return (
    record.type === PREVIEW_MESSAGE.status &&
    (record.state === "loading" || record.state === "ready" || record.state === "error")
  );
}
