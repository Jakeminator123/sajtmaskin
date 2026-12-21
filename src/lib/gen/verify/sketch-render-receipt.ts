/**
 * The rendered sketch receipt (Leverans 4 §5 B): what the product postcheck's
 * browser saw of each confirmed sketch part and clicked function on the built
 * site, on desktop and mobile. Saved beside the static sketch receipt
 * (`sketch-receipt.ts`) on the version's assistant message as its own
 * `uiParts` entry, bound to the version and the exact files the browser read.
 *
 * Report only: it never blocks, fails, repairs or bills a version. A part or
 * function counts as delivered only when this receipt saw it; without one (the
 * check has not run yet, or could not run) the card says so instead.
 *
 * Types, a defensive reader and the client's merge: client-safe. The
 * assessment is `customer-render-evidence.ts`, the browser read
 * `customer-render-browser.ts`.
 */

import { readSketchBuildReceipt } from "./sketch-receipt";

export const SKETCH_RENDER_PART_TYPE = "sketch-render-receipt";

/**
 * - `present`: an element with the part's marker takes up room on the page;
 * - `present_hidden`: it is in the page but not laid out (a closed dialog, a
 *   view-specific copy), shown on one viewport only, or its page is not linked
 *   from the start page;
 * - `present_empty`: it is laid out, but a part that must show content (a
 *   clicked gallery, `SketchRenderTarget.content`) has none: no image a
 *   visitor can open. Never delivered (pilot 2, 2026-12-14: an empty gallery read as present);
 * - `present_placeholder`: gallery slots still show the engine's fallback graphic;
 * - `missing`: not in the rendered page at all;
 * - `unverified`: the page was not read, or what it showed is no evidence:
 *   a part the visitor opens and has not opened, or one whose own marker is
 *   absent and that the code check could not tie to anything of its own.
 */
export type SketchRenderOutcome = "present" | "present_hidden" | "present_empty" | "present_placeholder" | "missing" | "unverified";

export type SketchRenderPartResult = {
  id: string;
  render: SketchRenderOutcome;
  desktop: SketchRenderOutcome;
  mobile: SketchRenderOutcome;
  /** The part's page is linked from the start page; null when the start page was not read. */
  reachable: boolean | null;
};

export type SketchRenderFunctionResult = {
  /** The dossier id, as in the static receipt. */
  id: string;
  render: SketchRenderOutcome;
  /**
   * The function needs the customer's own provider account (a hard dossier,
   * `DossierEntry.class`): reported in its own group, neither missing nor delivered.
   */
  needsSetup: boolean;
};

export interface SketchRenderReceiptV1 {
  v: 1;
  versionId: string;
  /** The version's `files_revision` the browser read. */
  filesRevision: string;
  /** False when the rendered check did not run (no browser, time limit, our own error): rows are then unverified. */
  checked: boolean;
  /** Why it did not run. Internal, never shown. */
  reason: string | null;
  parts: SketchRenderPartResult[];
  functions: SketchRenderFunctionResult[];
}

export type SketchRenderPartEntry = SketchRenderReceiptV1 & { type: typeof SKETCH_RENDER_PART_TYPE };

const OUTCOMES: readonly SketchRenderOutcome[] = ["present", "present_hidden", "present_empty", "present_placeholder", "missing", "unverified"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const outcome = (value: unknown): SketchRenderOutcome =>
  typeof value === "string" && (OUTCOMES as readonly string[]).includes(value) ? (value as SketchRenderOutcome) : "unverified";

function readPart(value: unknown): SketchRenderPartResult | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return null;
  return {
    id: value.id,
    render: outcome(value.render),
    desktop: outcome(value.desktop),
    mobile: outcome(value.mobile),
    reachable: typeof value.reachable === "boolean" ? value.reachable : null,
  };
}

function readFunction(value: unknown): SketchRenderFunctionResult | null {
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) return null;
  return { id: value.id, render: outcome(value.render), needsSetup: value.needsSetup === true };
}

function list<T>(value: unknown, read: (item: unknown) => T | null): T[] {
  return Array.isArray(value) ? value.flatMap((item) => {
    const row = read(item);
    return row ? [row] : [];
  }) : [];
}

/** The receipt as a stored message part (`uiParts`), tagged with its type. */
export function sketchRenderReceiptPart(receipt: SketchRenderReceiptV1): SketchRenderPartEntry & Record<string, unknown> {
  return { type: SKETCH_RENDER_PART_TYPE, ...receipt };
}

/**
 * The rendered receipt among a message's `uiParts`, or null when it has none
 * or it is not in the shape the postcheck writes. Unknown outcomes read as
 * `unverified`, never as seen.
 */
export function readSketchRenderReceipt(uiParts: unknown): SketchRenderReceiptV1 | null {
  if (!Array.isArray(uiParts)) return null;
  const raw = [...uiParts].reverse().find((part) => isRecord(part) && part.type === SKETCH_RENDER_PART_TYPE);
  if (!isRecord(raw) || raw.v !== 1 || typeof raw.versionId !== "string" || typeof raw.filesRevision !== "string") return null;
  const checked = raw.checked === true;
  const parts = list(raw.parts, readPart);
  const functions = list(raw.functions, readFunction);
  return {
    v: 1,
    versionId: raw.versionId,
    filesRevision: raw.filesRevision,
    checked,
    reason: typeof raw.reason === "string" ? raw.reason : null,
    // A receipt that did not run never carries a seen row.
    parts: checked ? parts : parts.map((part) => ({ ...part, render: "unverified", desktop: "unverified", mobile: "unverified" })),
    functions: checked ? functions : functions.map((fn) => ({ ...fn, render: fn.render === "missing" ? "missing" : "unverified" })),
  };
}

type MessageWithParts = { role: string; uiParts?: unknown[] };

function staticReceiptKey(uiParts: unknown): string | null {
  const receipt = readSketchBuildReceipt(uiParts);
  return receipt ? JSON.stringify(receipt) : null;
}

function rawRenderPart(uiParts: unknown): Record<string, unknown> | null {
  if (!Array.isArray(uiParts)) return null;
  const raw = [...uiParts].reverse().find((part) => isRecord(part) && part.type === SKETCH_RENDER_PART_TYPE);
  return isRecord(raw) ? raw : null;
}

/**
 * The rendered receipt is written on the server's message after the turn
 * ended, while the tab that built keeps its own copy of the turn (its message
 * ids are the client's, and it often has more parts than the server's row).
 * This copies each server message's rendered receipt onto the local message
 * that carries the same static receipt (the n-th such local message gets the
 * n-th such server message's), and changes nothing else. Returns `local`
 * itself when nothing changed. Pure.
 */
export function graftSketchRenderParts<T extends MessageWithParts>(local: T[], server: readonly MessageWithParts[] | undefined): T[] {
  if (!server?.length) return local;
  const queues = new Map<string, Array<Record<string, unknown> | null>>();
  for (const message of server) {
    if (message.role !== "assistant") continue;
    const key = staticReceiptKey(message.uiParts);
    if (!key) continue;
    queues.set(key, [...(queues.get(key) ?? []), rawRenderPart(message.uiParts)]);
  }
  if (!queues.size) return local;
  let changed = false;
  const next = local.map((message) => {
    if (message.role !== "assistant") return message;
    const key = staticReceiptKey(message.uiParts);
    const render = key ? queues.get(key)?.shift() : null;
    if (!render) return message;
    const own = rawRenderPart(message.uiParts);
    if (own && JSON.stringify(own) === JSON.stringify(render)) return message;
    changed = true;
    return {
      ...message,
      uiParts: [...(message.uiParts ?? []).filter((part) => !(isRecord(part) && part.type === SKETCH_RENDER_PART_TYPE)), render],
    } as T;
  });
  return changed ? next : local;
}
