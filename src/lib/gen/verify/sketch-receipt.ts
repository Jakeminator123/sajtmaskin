/**
 * The sketch receipt (L4 PR G): what a version built from a confirmed sketch
 * carries of the sketch's promise, saved on the version's assistant message
 * as a `uiParts` entry (`SKETCH_RECEIPT_PART_TYPE`) by the finalize runner,
 * read by the builder's receipt card. Types and a defensive reader only:
 * client-safe. The check itself is `sketch-parts.ts`.
 */

export const SKETCH_RECEIPT_PART_TYPE = "sketch-build-receipt";

/** Which marker the built files carry for a part (Leverans 4 §5 A). */
export type SketchPartStatic = "marked" | "item_only" | "unmarked";

/**
 * Whether the part is used where the sketch put it. "Used" means a file with
 * the part's marker is reached from the page's own file through its imports
 * (the page and its layouts), not only that a file exists.
 * - `on_page`: on the sketch's page (or, for a site-wide part, on any page);
 * - `other_page`: used, but only on another page;
 * - `file_only`: the marker is in a file no page reaches;
 * - `missing`: no marker anywhere;
 * - `deferred`: not built in this build (`deferredBecause`);
 * - `unverified`: the check could not run.
 */
export type SketchPartUse = "on_page" | "other_page" | "file_only" | "missing" | "deferred" | "unverified";

/**
 * - `switchable`: gated by `effectEnabled("<part>", "<effect>")` from `lib/site-effects`;
 * - `ungated`: the effect's code is there without the gate;
 * - `not_switchable`: an effect the switch cannot reach (page transitions, smooth scroll, 3D);
 * - `unverified`: a dynamic gate or a failed check; `missing`: not found; `deferred`: its part is not built now.
 */
export type SketchEffectStatus = "switchable" | "ungated" | "not_switchable" | "unverified" | "missing" | "deferred";

/**
 * A clicked function's components: all used on a page, only some (`partial`),
 * files no page reaches, absent, or not certain (`unverified`).
 */
export type SketchFunctionUse = "used" | "partial" | "file_only" | "missing" | "unverified";

export type SketchPartDeferralReason = "connection" | "later-page" | "deselected" | "unknown-function";

export type SketchReceiptPart = {
  content?: "gallery" | "contact";
  id: string;
  kind: string;
  /** The sketch's own label for the part (the customer's or Alina's words). */
  title: string;
  route: string;
  item: string | null;
  static: SketchPartStatic;
  use: SketchPartUse;
  deferredBecause: SketchPartDeferralReason | null;
  /** The clicked function this part builds, when it is one: the rendered check's evidence for that function (§5 B). */
  dossierId?: string;
  /** Reserved for the rendered check in product-postcheck (§5 B); not set by the static check. */
  render?: "present" | "present_hidden" | "present_empty" | "present_placeholder" | "missing" | "deferred" | "unverified";
};

export type SketchReceiptEffect = {
  part: string;
  effect: string;
  enabled: boolean;
  status: SketchEffectStatus;
  /** A gated file also honours reduced motion (`useReducedMotion`, `prefers-reduced-motion`, `matchMedia`). */
  reducedMotion: boolean;
};

export type SketchReceiptFunction = {
  /** The dossier id. */
  id: string;
  /** The dossier's Swedish label. */
  label: string;
  use: SketchFunctionUse;
  /** The component files checked, so a repair can check them again (`refreshSketchReceiptPart`). Never shown. */
  paths?: string[];
};

/**
 * N4 on #2263: which files the receipt checked. Stamped by the version writer,
 * so it names the saved version and its `files_revision` (md5 of `files_json`).
 * `partsDigest` is SHA-256 over every file but the effect list
 * (`lib/site-effects.ts`, `sketchPartsBasisText`): the parts' and effects'
 * outcomes depend only on those files, so a version where only the effect list
 * changed (the effect switch) is still described by the receipt.
 */
export type SketchReceiptBasis = { versionId: string; filesRevision: string; partsDigest: string };

export interface SketchBuildReceiptV1 {
  v: 1;
  preparation: { id: string; revision: number; digest: string };
  /** Missing on a receipt written before N4: its files are unknown, so it is never shown as current. */
  basis?: SketchReceiptBasis;
  /** False when the check failed: every row is then `unverified` (never a stopped build). */
  checked: boolean;
  parts: SketchReceiptPart[];
  effects: SketchReceiptEffect[];
  functions: SketchReceiptFunction[];
  pinned: { path: string; digest: string; restored: boolean }[];
  sourcesDigest: string | null;
}

export type SketchReceiptPartEntry = SketchBuildReceiptV1 & { type: typeof SKETCH_RECEIPT_PART_TYPE };

const PART_USES: readonly SketchPartUse[] = ["on_page", "other_page", "file_only", "missing", "deferred", "unverified"];
const PART_STATICS: readonly SketchPartStatic[] = ["marked", "item_only", "unmarked"];
const EFFECT_STATUSES: readonly SketchEffectStatus[] = ["switchable", "ungated", "not_switchable", "unverified", "missing", "deferred"];
const FUNCTION_USES: readonly SketchFunctionUse[] = ["used", "partial", "file_only", "missing", "unverified"];
const DEFERRALS: readonly SketchPartDeferralReason[] = ["connection", "later-page", "deselected", "unknown-function"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | null =>
  typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;

function readPart(value: unknown): SketchReceiptPart | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  const use = oneOf(value.use, PART_USES);
  const statik = oneOf(value.static, PART_STATICS);
  if (!id || !use || !statik) return null;
  const dossierId = text(value.dossierId);
  return {
    id,
    kind: text(value.kind) ?? "section",
    title: text(value.title) ?? id,
    route: text(value.route) ?? "/",
    item: text(value.item),
    static: statik,
    use,
    deferredBecause: oneOf(value.deferredBecause, DEFERRALS),
    ...(dossierId && { dossierId }),
    ...(value.content === "gallery" || value.content === "contact" ? { content: value.content } : {}),
  };
}

function readEffect(value: unknown): SketchReceiptEffect | null {
  if (!isRecord(value)) return null;
  const part = text(value.part);
  const effect = text(value.effect);
  const status = oneOf(value.status, EFFECT_STATUSES);
  if (!part || !effect || !status) return null;
  return { part, effect, enabled: value.enabled !== false, status, reducedMotion: value.reducedMotion === true };
}

function readFunction(value: unknown): SketchReceiptFunction | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  const use = oneOf(value.use, FUNCTION_USES);
  if (!id || !use) return null;
  const paths = Array.isArray(value.paths) ? value.paths.filter((path): path is string => typeof path === "string") : [];
  return { id, label: text(value.label) ?? id, use, ...(paths.length && { paths }) };
}

function list<T>(value: unknown, read: (item: unknown) => T | null): T[] {
  return Array.isArray(value) ? value.flatMap((item) => {
    const row = read(item);
    return row ? [row] : [];
  }) : [];
}

const EFFECT_LIST_PATHS = new Set(["lib/site-effects.ts", "src/lib/site-effects.ts"]);

/**
 * The text `partsDigest` hashes: every file but the effect list, sorted by
 * path. The server (version writer) and the builder (receipt card) hash the
 * same text, so the two digests compare.
 */
export function sketchPartsBasisText(files: readonly { path: string; content: string }[]): string {
  const rows = files
    .map((file) => [file.path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, ""), file.content] as const)
    .filter(([path]) => !EFFECT_LIST_PATHS.has(path))
    .sort(([a, aContent], [b, bContent]) => (a < b ? -1 : a > b ? 1 : aContent < bContent ? -1 : aContent > bContent ? 1 : 0));
  return JSON.stringify(rows);
}

/** The receipt as a stored message part (`uiParts`), tagged with its type. */
export function sketchReceiptPart(receipt: SketchBuildReceiptV1): SketchReceiptPartEntry & Record<string, unknown> {
  return { type: SKETCH_RECEIPT_PART_TYPE, ...receipt };
}

/**
 * The sketch receipt among a message's `uiParts`, or null when it has none
 * or it is not in the shape the runner writes. Unknown rows are dropped, never thrown on.
 */
export function readSketchBuildReceipt(uiParts: unknown): SketchBuildReceiptV1 | null {
  if (!Array.isArray(uiParts)) return null;
  const raw = [...uiParts].reverse().find((part) => isRecord(part) && part.type === SKETCH_RECEIPT_PART_TYPE);
  if (!isRecord(raw) || raw.v !== 1 || !isRecord(raw.preparation)) return null;
  const { id, revision, digest } = raw.preparation;
  if (typeof id !== "string" || typeof revision !== "number" || typeof digest !== "string") return null;
  const basis = isRecord(raw.basis) && typeof raw.basis.versionId === "string" && typeof raw.basis.filesRevision === "string"
    && typeof raw.basis.partsDigest === "string" && raw.basis.versionId && raw.basis.filesRevision && raw.basis.partsDigest
    ? { versionId: raw.basis.versionId, filesRevision: raw.basis.filesRevision, partsDigest: raw.basis.partsDigest }
    : null;
  return {
    v: 1,
    preparation: { id, revision, digest },
    ...(basis && { basis }),
    checked: raw.checked !== false,
    parts: list(raw.parts, readPart),
    effects: list(raw.effects, readEffect),
    functions: list(raw.functions, readFunction),
    pinned: list(raw.pinned, (item) => isRecord(item) && typeof item.path === "string" && typeof item.digest === "string"
      ? { path: item.path, digest: item.digest, restored: item.restored === true } : null),
    sourcesDigest: text(raw.sourcesDigest),
  };
}
