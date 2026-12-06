/**
 * Community-registry HTTP helpers and the single community item fetcher.
 *
 * A descriptor's bearer key (`auth.bearerEnv`, today shadcnblocks Pro) is sent
 * only to the hosts of THAT descriptor's `url`/`index.url` — never to another
 * registry and never to ui.shadcn.com (the official fetch uses
 * `REGISTRY_AUTH_TOKEN` in `registry-service.ts`). shadcnblocks' apex host
 * 301:ar till `www` och tappar headern — apex skrivs därför om till den
 * deklarerade www-värden.
 *
 * Headers läggs inte i `components.json`: publikt repo, och shadcn CLI kräver
 * då env även för fria poster.
 */

import { buildRegistryItem } from "@/lib/sajtmaskin-registry/registry";
import { isUsableRegistryItem } from "@/lib/shadcn/registry-service";
import type { ShadcnRegistryItem } from "@/lib/shadcn/registry-types";
import {
  REGISTRY_DESCRIPTORS,
  buildRegistryItemUrl,
  getAvailableRegistryDescriptor,
  type RegistryDescriptor,
} from "@/lib/shadcn/registry-descriptors";

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Hosts a descriptor publishes on (declared hosts plus their bare apex). */
function descriptorHosts(descriptor: RegistryDescriptor): Set<string> {
  const hosts = new Set<string>();
  for (const url of [descriptor.url.replace("{name}", "x"), descriptor.index?.url]) {
    const host = url ? hostnameOf(url) : null;
    if (!host) continue;
    hosts.add(host);
    if (host.startsWith("www.")) hosts.add(host.slice(4));
  }
  return hosts;
}

/** The descriptor whose own hosts serve this URL, if any. */
export function registryDescriptorForUrl(url: string): RegistryDescriptor | undefined {
  const host = hostnameOf(url);
  if (!host) return undefined;
  return REGISTRY_DESCRIPTORS.find((descriptor) => descriptorHosts(descriptor).has(host));
}

/** Apex → declared `www.` host so an Authorization header survives. */
export function rewriteCommunityRegistryUrl(url: string): string {
  const descriptor = registryDescriptorForUrl(url);
  if (!descriptor) return url;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const wwwHost = `www.${host}`;
    const declared = hostnameOf(descriptor.url.replace("{name}", "x"));
    if (declared === wwwHost) {
      parsed.hostname = wwwHost;
      return parsed.toString();
    }
    return url;
  } catch {
    return url;
  }
}

export function communityRegistryFetchHeaders(url: string): Record<string, string> {
  const bearerEnv = registryDescriptorForUrl(url)?.auth?.bearerEnv;
  if (!bearerEnv) return {};
  const key = process.env[bearerEnv]?.trim();
  if (!key) return {};
  return { Authorization: `Bearer ${key}` };
}

/** True when the descriptor declares a key and the server has it. */
export function hasRegistryKey(descriptor: RegistryDescriptor): boolean {
  return Boolean(descriptor.auth && process.env[descriptor.auth.bearerEnv]?.trim());
}

function plainHeaders(headers: HeadersInit | undefined): Record<string, string> {
  if (!headers) return {};
  if (headers instanceof Headers) {
    return Object.fromEntries(headers.entries());
  }
  if (Array.isArray(headers)) {
    return Object.fromEntries(headers);
  }
  return { ...headers };
}

export function buildCommunityRegistryRequest(
  url: string,
  init: RequestInit = {},
): { url: string; init: RequestInit } {
  const safeUrl = rewriteCommunityRegistryUrl(url);
  const auth = communityRegistryFetchHeaders(safeUrl);
  if (Object.keys(auth).length === 0) {
    return { url: safeUrl, init };
  }
  return {
    url: safeUrl,
    init: {
      ...init,
      headers: {
        ...plainHeaders(init.headers),
        ...auth,
      },
    },
  };
}

const ITEM_NAME = /^[a-z0-9][a-z0-9._-]*$/iu;

/**
 * Read one item of a descriptor registry. `in-process` registries
 * (`@sajtmaskin`) are built from the bundled source and never fetched over
 * public HTTP; others go through `buildCommunityRegistryRequest`. Returns
 * `null` for unknown registries, invalid names, HTTP errors and unusable
 * payloads. Throws only when `signal` aborts.
 */
export async function readRegistryItemSource(
  namespace: string,
  name: string,
  init: RequestInit = {},
): Promise<ShadcnRegistryItem | null> {
  // Licence gate: a preview-only registry is an unknown registry in production.
  const descriptor = getAvailableRegistryDescriptor(namespace);
  if (!descriptor || !ITEM_NAME.test(name)) return null;
  if (descriptor.source === "in-process") return buildRegistryItem(name);
  const request = buildCommunityRegistryRequest(buildRegistryItemUrl(descriptor, name), {
    redirect: "error",
    ...init,
  });
  let response: Response;
  try {
    response = await fetch(request.url, request.init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    return null;
  }
  if (!response.ok) return null;
  const item = (await response.json().catch(() => null)) as ShadcnRegistryItem | null;
  return isUsableRegistryItem(item) ? item : null;
}
