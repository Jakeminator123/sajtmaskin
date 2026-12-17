import type { LibraryLane } from "@/lib/alina-library/contract";
import { LIBRARY_LANES } from "@/lib/alina-library/contract";

export const DEFAULT_STORAGE_NAMESPACE = "sajtmaskin:alina-bibliotek";

export interface LabStorageKeys {
  lane: string;
  project: string;
  trace: string;
  wide: string;
}

export function labStorageKeys(namespace: string = DEFAULT_STORAGE_NAMESPACE): LabStorageKeys {
  return {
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
