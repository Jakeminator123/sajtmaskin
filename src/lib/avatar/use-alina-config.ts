"use client";

import { useEffect, useState } from "react";

let pending: Promise<boolean> | null = null;

/**
 * Whether Alina's talserver serves this visitor. `/api/alina/config` is the
 * only switch: it answers `enabled` when the hosted talserver is configured
 * (`ALINA_STUDIO_URL` + `ALINA_BRIDGE_TOKEN`, see `alina-hosted.ts`) and the
 * caller passes its access check, or when the local studio runs in dev.
 * Everything else (404, 401/403, network error) means plain text.
 *
 * One request per page load; a failed request is retried on the next mount.
 */
export function readAlinaAvatarEnabled(): Promise<boolean> {
  pending ??= fetch("/api/alina/config", { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) return false;
      const data = (await response.json()) as { enabled?: unknown } | null;
      return data?.enabled === true;
    })
    .catch(() => {
      pending = null;
      return false;
    });
  return pending;
}

export function useAlinaAvatarEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    void readAlinaAvatarEnabled().then((value) => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return enabled;
}

export function resetAlinaAvatarConfigForTests(): void {
  pending = null;
}
