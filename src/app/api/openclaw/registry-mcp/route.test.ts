import { createServer } from "node:http";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fetchRegistryIndexWithOptions, fetchRegistryItemWithOptions } from "@/lib/shadcn/registry-service";
import { POST } from "./route";

vi.mock("@/lib/shadcn/registry-service", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/shadcn/registry-service")>(),
  fetchRegistryIndexWithOptions: vi.fn(),
  fetchRegistryItemWithOptions: vi.fn(),
}));

const TOKEN = "mcp-contract-test";
const ITEM_IDS = [
  "@sajtmaskin/restaurant-menu-list",
  "@sajtmaskin/restaurant-menu-tabs",
] as const;

async function overHttp(run: (client: Client) => Promise<void>) {
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const body = Buffer.concat(await Array.fromAsync(req));
    const headers = new Headers();
    for (const [name, values] of Object.entries(req.headersDistinct)) {
      for (const value of values ?? []) headers.append(name, value);
    }
    const result = await POST(new Request("http://localhost/api/openclaw/registry-mcp", {
      method: "POST",
      headers,
      body: new Uint8Array(body),
    }));
    res.writeHead(result.status, Object.fromEntries(result.headers));
    res.end(Buffer.from(await result.arrayBuffer()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test listener port");

  const client = new Client({ name: "sajtmaskin-registry-probe", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${address.port}/api/openclaw/registry-mcp`),
    { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } },
  );
  try {
    await client.connect(transport);
    await run(client);
  } finally {
    await client.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

beforeEach(() => {
  vi.stubEnv("SAJTAGENT_SHADCN_MCP_TOKEN", TOKEN);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.mocked(fetchRegistryIndexWithOptions).mockResolvedValue({ items: [] });
  vi.mocked(fetchRegistryItemWithOptions).mockRejectedValue(new Error("Unavailable"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("keeps the gateway-only endpoint closed by default and rejects a different token", async () => {
  const request = new Request("http://localhost/api/openclaw/registry-mcp", {
    method: "POST",
    headers: { Authorization: "Bearer wrong" },
  });
  expect((await POST(request)).status).toBe(401);
  vi.stubEnv("SAJTAGENT_SHADCN_MCP_TOKEN", "");
  expect((await POST(request)).status).toBe(404);
});

it("discovers two read-only tools, searches for menu blocks and reads both actual local items", async () => {
  await overHttp(async (client) => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(["read_registry_item", "search_registry"]);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);

    const search = await client.callTool({ name: "search_registry", arguments: { query: "restaurant food menu" } });
    expect(search.structuredContent).toEqual({
      items: ITEM_IDS.map((id) => expect.objectContaining({ id, registry: "@sajtmaskin" })),
      unavailableRegistries: [],
    });
    for (const id of ITEM_IDS) {
      const read = await client.callTool({ name: "read_registry_item", arguments: { id } });
      const expectedPackage = id === "@sajtmaskin/restaurant-menu-tabs"
        ? {
          files: [
            "components/blocks/restaurant-menu-tabs.tsx",
            "components/blocks/restaurant-menu-dish.tsx",
            "components/blocks/restaurant-menu-tabs.module.css",
          ],
          dependencies: ["radix-ui"],
          includesCss: true,
        }
        : { files: ["components/blocks/restaurant-menu-list.tsx"], includesCss: false };
      expect(read.structuredContent).toEqual(expect.objectContaining({
        id,
        available: true,
        type: "registry:block",
        ...expectedPackage,
      }));
      expect(read.structuredContent).not.toHaveProperty("content");
    }
    expect(fetchRegistryItemWithOptions).not.toHaveBeenCalled();
  });
});

it("returns a known official preview and identifies an unavailable or disallowed source", async () => {
  vi.mocked(fetchRegistryIndexWithOptions).mockRejectedValue(new Error("Unavailable"));
  vi.mocked(fetchRegistryItemWithOptions).mockResolvedValueOnce({
    name: "sidebar-01",
    type: "registry:block",
  });
  await overHttp(async (client) => {
    const read = await client.callTool({
      name: "read_registry_item",
      arguments: { id: "@shadcn/sidebar-01" },
    });
    expect(read.structuredContent).toMatchObject({
      previewImageUrl: "https://ui.shadcn.com/r/styles/new-york/sidebar-01-light.png",
    });
    const search = await client.callTool({
      name: "search_registry",
      arguments: { query: "restaurant food menu" },
    });
    expect(search.structuredContent).toMatchObject({
      items: ITEM_IDS.map((id) => expect.objectContaining({ id })),
      unavailableRegistries: ["@shadcn"],
    });
    expect(fetchRegistryIndexWithOptions).toHaveBeenCalledTimes(1);

    const officialOutage = await client.callTool({
      name: "search_registry",
      arguments: { query: "accordion", registry: "@shadcn" },
    });
    expect(officialOutage.structuredContent).toEqual({ items: [], unavailableRegistries: ["@shadcn"] });

    const forbidden = await client.callTool({
      name: "read_registry_item",
      arguments: { id: "@shadcn/https://foreign.example/item.json" },
    });
    expect(forbidden.isError).toBe(true);
    const licenseRestricted = await client.callTool({
      name: "search_registry",
      arguments: { query: "menu", registry: "@shadcnblocks" },
    });
    expect(licenseRestricted.isError).toBe(true);
    expect(fetchRegistryItemWithOptions).toHaveBeenCalledTimes(1);
    expect(fetchRegistryIndexWithOptions).toHaveBeenCalledTimes(2);
  });
});
