/**
 * What the lab remembers in this browser: the sketch, the lane, the project
 * text and two view choices. Every read is validated and every failure is
 * silent: storage is a convenience, never a reason for the lab not to open.
 */

import type { LibraryLane } from "@/lib/alina-library/contract";
import { LIBRARY_LANES } from "@/lib/alina-library/contract";
import type { LibrarySketch } from "@/lib/alina-library/sketch/model";
import { parseSketch } from "@/lib/alina-library/sketch/schema";

export const DEFAULT_STORAGE_NAMESPACE = "sajtmaskin:alina-bibliotek";

export interface LabStorageKeys {
  sketch: string;
  lane: string;
  project: string;
  trace: string;
  wide: string;
}

export function labStorageKeys(namespace: string = DEFAULT_STORAGE_NAMESPACE): LabStorageKeys {
  return {
    sketch: `${namespace}:skiss`,
    lane: `${namespace}:niva`,
    project: `${namespace}:projekt`,
    trace: `${namespace}:visa-vad-som-hande`,
    wide: `${namespace}:helskarm`,
  };
}

export function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function read(storage: Storage | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(storage: Storage | null, key: string, value: string | null): void {
  try {
    if (!storage) return;
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {
    // Full or blocked storage: the lab keeps working without it.
  }
}

/**
 * A sketch saved by an earlier version of the lab, brought up to the current
 * rules. Before 2026-12-13 a hard function (a connection that needs the
 * customer's own account) could carry effects; it no longer can, and such a
 * sketch would otherwise be refused. The effects are dropped from those parts
 * only, since they never reached a build. Anything else is returned as is.
 */
export function migrateStoredSketch(input: unknown): unknown {
  if (!input || typeof input !== "object" || !Array.isArray((input as { parts?: unknown }).parts)) return input;
  const sketch = input as { parts: unknown[] };
  let changed = false;
  const parts = sketch.parts.map((part) => {
    if (!part || typeof part !== "object") return part;
    const p = part as { hard?: unknown; effects?: unknown };
    if (p.hard !== true || !Array.isArray(p.effects) || p.effects.length === 0) return part;
    changed = true;
    return { ...p, effects: [] };
  });
  return changed ? { ...sketch, parts } : input;
}

/** The stored sketch, or null. An invalid one is dropped so it cannot break the next visit. */
export function readStoredSketch(storage: Storage | null, key: string): LibrarySketch | null {
  const raw = read(storage, key);
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    write(storage, key, null);
    return null;
  }
  const migrated = migrateStoredSketch(parsed);
  const sketch = parseSketch(migrated);
  if (!sketch) write(storage, key, null);
  else if (migrated !== parsed) writeStoredSketch(storage, key, sketch);
  return sketch;
}

export function writeStoredSketch(storage: Storage | null, key: string, sketch: LibrarySketch): void {
  write(storage, key, JSON.stringify(sketch));
}

export function readStoredLane(storage: Storage | null, key: string): LibraryLane | null {
  const raw = read(storage, key);
  return raw && (LIBRARY_LANES as readonly string[]).includes(raw) ? (raw as LibraryLane) : null;
}

export function writeStoredLane(storage: Storage | null, key: string, lane: LibraryLane): void {
  write(storage, key, lane);
}

export interface LabProject {
  name: string;
  text: string;
}

export function readStoredProject(storage: Storage | null, key: string): LabProject | null {
  const raw = read(storage, key);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<LabProject>;
    return {
      name: typeof value.name === "string" ? value.name.slice(0, 120) : "",
      text: typeof value.text === "string" ? value.text.slice(0, 4_000) : "",
    };
  } catch {
    return null;
  }
}

export function writeStoredProject(storage: Storage | null, key: string, project: LabProject): void {
  write(storage, key, project.name || project.text ? JSON.stringify(project) : null);
}

export function readStoredFlag(storage: Storage | null, key: string): boolean {
  return read(storage, key) === "1";
}

export function writeStoredFlag(storage: Storage | null, key: string, on: boolean): void {
  write(storage, key, on ? "1" : null);
}
