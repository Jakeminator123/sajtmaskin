/**
 * Client helpers for community registry proxy routes.
 * Keeps browser code free of Node Buffer / server-only fetch paths.
 */

import type { ShadcnRegistryItem } from "@/lib/shadcn/registry-types";
import {
  SHADCNBLOCKS_NAMESPACE,
  type CommunityIndexPage,
} from "@/lib/shadcn/community-registry-catalog";
import { isUsableRegistryItem } from "@/lib/shadcn/registry-service";

export type CommunityIndexClientQuery = {
  /** Bläddringsbart register (standard `@shadcnblocks`). */
  namespace?: string;
  q?: string;
  category?: string;
  limit?: number;
  cursor?: string | null;
};

export async function fetchCommunityIndexPage(
  query: CommunityIndexClientQuery = {},
): Promise<CommunityIndexPage> {
  const params = new URLSearchParams();
  params.set("namespace", query.namespace ?? SHADCNBLOCKS_NAMESPACE);
  if (query.q?.trim()) params.set("q", query.q.trim());
  if (query.category?.trim()) params.set("category", query.category.trim());
  if (query.cursor?.trim()) params.set("cursor", query.cursor.trim());
  if (query.limit != null) params.set("limit", String(query.limit));

  const response = await fetch(`/api/shadcn/community/index?${params.toString()}`);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error || `Kunde inte hämta marknadsblock (HTTP ${response.status})`);
  }
  return (await response.json()) as CommunityIndexPage;
}

export async function fetchCommunityRegistryItem(
  registry: string,
  name: string,
): Promise<ShadcnRegistryItem | null> {
  const params = new URLSearchParams({
    registry,
    name,
  });
  try {
    const response = await fetch(`/api/shadcn/community/item?${params.toString()}`);
    if (!response.ok) return null;
    const item = (await response.json()) as ShadcnRegistryItem;
    return isUsableRegistryItem(item) ? item : null;
  } catch {
    return null;
  }
}

export { SHADCNBLOCKS_NAMESPACE };
