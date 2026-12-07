"use client";

import { useEffect, useState } from "react";
import { useAuthStore, type AuthUser } from "@/lib/auth/auth-store";

function visitorKey(auth: { user: AuthUser | null; isInitialized: boolean }): string {
  return JSON.stringify([auth.isInitialized, auth.user?.id, auth.user?.isAdmin === true]);
}

let pending: { visitor: string; request: Promise<boolean> } | null = null;

/**
 * Whether Alina's talserver serves this visitor. `/api/alina/config` is the
 * only switch: it answers `enabled` when the hosted talserver is configured
 * (`ALINA_STUDIO_URL` + `ALINA_BRIDGE_TOKEN`, see `alina-hosted.ts`), the
 * caller is in `ALINA_AVATAR_AUDIENCE` and within the daily cap, or when the
 * local studio runs in dev. Everything else (`{ enabled: false, reason }`,
 * 404, 401/403, network error) means plain text.
 *
 * Share a successful response for the current visitor. A failed request can
 * be retried on the next mount, and an account change always checks again.
 */
export function readAlinaAvatarEnabled(visitor = visitorKey(useAuthStore.getState())): Promise<boolean> {
  if (pending?.visitor === visitor) return pending.request;
  const request = fetch("/api/alina/config", { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) {
        if (pending?.request === request) pending = null;
        return false;
      }
      const data = (await response.json()) as { enabled?: unknown; reason?: unknown } | null;
      // A talserver or counter outage is retried on the next mount, like a 503 (H30).
      if (data?.reason === "unavailable" && pending?.request === request) pending = null;
      return data?.enabled === true;
    })
    .catch(() => {
      if (pending?.request === request) pending = null;
      return false;
    });
  pending = { visitor, request };
  return request;
}

export function useAlinaAvatarEnabled(): boolean {
  const visitor = useAuthStore(visitorKey);
  const [config, setConfig] = useState<{ visitor: string; enabled: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    void readAlinaAvatarEnabled(visitor).then((enabled) => {
      if (active) setConfig({ visitor, enabled });
    });
    return () => {
      active = false;
    };
  }, [visitor]);
  return config?.visitor === visitor && config.enabled;
}

/** Ask `/api/alina/config` again on the next mount, after the scene went back to text (H30). */
export function forgetAlinaAvatarConfig(): void {
  pending = null;
}

export function resetAlinaAvatarConfigForTests(): void {
  forgetAlinaAvatarConfig();
}
