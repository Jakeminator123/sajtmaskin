import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { buildRegistryIndex, buildRegistryItem } from "@/lib/sajtmaskin-registry/registry";
import {
  buildAvailablePreviewImageUrl,
  fetchRegistryIndexWithOptions,
  fetchRegistryItemWithOptions,
  type RegistryIndexItem,
} from "./registry-service";
import { matchOfficialIndex, OFFICIAL_REGISTRY } from "./registry-search";
import type { ShadcnRegistryItem } from "./registry-types";

const REGISTRIES = [OFFICIAL_REGISTRY, "@sajtmaskin"] as const;
const ITEM_NAME = /^[a-z0-9][a-z0-9-]{0,80}$/;
const ITEM_ID = /^(@shadcn|@sajtmaskin)\/([a-z0-9][a-z0-9-]{0,80})$/;
const MAX_HITS = 6;

type Registry = (typeof REGISTRIES)[number];
type RegistryCandidate = Pick<RegistryIndexItem, "name" | "title" | "description">;

function reference(registry: Registry, item: RegistryCandidate) {
  const previewImageUrl = registry === OFFICIAL_REGISTRY
    ? buildAvailablePreviewImageUrl(item.name, "light")
    : undefined;
  return {
    id: `${registry}/${item.name}`,
    registry,
    name: item.name,
    title: item.title?.slice(0, 140),
    description: item.description?.slice(0, 400),
    ...(previewImageUrl && { previewImageUrl }),
  };
}

function mcpResult<T extends Record<string, unknown>>(value: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
    structuredContent: value,
  };
}

export function createCustomerRegistryMcp() {
  const server = new McpServer(
    { name: "sajtmaskin-shadcn-registry", version: "1.0.0" },
    {
      instructions: "Use search_registry for shadcn-compatible candidates and read_registry_item for each exact candidate before recommending it. The tools only read the registry. Offer a local design if the requested registry or item is unavailable.",
    },
  );
  const annotations = { readOnlyHint: true, idempotentHint: true, destructiveHint: false };

  server.registerTool(
    "search_registry",
    {
      description: "Search the allowed shadcn/UI and Sajtmaskin registries for components and blocks. For food menus, use 'restaurant food menu' and prefer Sajtmaskin's purpose-built blocks over navigation menus.",
      inputSchema: {
        query: z.string().trim().min(2).max(120),
        registry: z.enum(REGISTRIES).optional(),
      },
      annotations,
    },
    async ({ query, registry }, { signal }) => {
      const selected = registry ? [registry] : REGISTRIES;
      const results = await Promise.all(selected.map(async (namespace) => {
        try {
          const index = namespace === OFFICIAL_REGISTRY
            ? await fetchRegistryIndexWithOptions(undefined, {
              signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
            })
            : buildRegistryIndex();
          const candidates = index.items.filter((item) => ITEM_NAME.test(item?.name));
          const hits = matchOfficialIndex(candidates, [query], MAX_HITS).map((match) => ({
            ...reference(namespace, match),
            score: match.score,
          }));
          return { namespace, hits, available: true };
        } catch {
          return { namespace, hits: [], available: false };
        }
      }));
      const unavailableRegistries = results.filter((result) => !result.available)
        .map((result) => result.namespace);
      const items = results.flatMap((result) => result.hits)
        .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
        .slice(0, MAX_HITS)
        .map(({ score: _score, ...candidate }) => candidate);
      console.info("[shadcn/mcp] search_registry", { count: items.length, unavailableRegistries });
      return mcpResult({ items, unavailableRegistries });
    },
  );

  server.registerTool(
    "read_registry_item",
    {
      description: "Read a block or component from an allowed registry using its exact search result ID. Returns description, dependencies, file names and a preview URL if available.",
      inputSchema: {
        id: z.string().max(100).regex(ITEM_ID),
      },
      annotations,
    },
    async ({ id }, { signal }) => {
      const [, namespace, name] = ITEM_ID.exec(id)!;
      const registry = namespace as Registry;
      let item: ShadcnRegistryItem | null;
      try {
        item = registry === OFFICIAL_REGISTRY
          ? await fetchRegistryItemWithOptions(name, undefined, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
          })
          : buildRegistryItem(name);
      } catch {
        item = null;
      }
      const available = item?.name === name;
      console.info("[shadcn/mcp] read_registry_item", { id, available });
      if (!item || !available) return mcpResult({ id, available });
      return mcpResult({
        ...reference(registry, item),
        available,
        type: item.type,
        files: item.files?.slice(0, 12).map((file) => file.target || file.path),
        dependencies: item.dependencies?.slice(0, 12),
        registryDependencies: item.registryDependencies?.slice(0, 12),
        includesCss: Boolean(item.css || item.cssVars || item.files?.some((file) => /\.css$/i.test(file.path))),
      });
    },
  );
  return server;
}
