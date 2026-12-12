// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({ list: vi.fn(), call: vi.fn() }));
vi.mock("../library-client.server", async (original) => ({
  ...(await original<typeof import("../library-client.server")>()),
  listLibraryTools: client.list,
  callLibraryTool: client.call,
}));

import { LibraryClientError } from "../library-client.server";
import {
  cleanToolSchema,
  compactStudioValue,
  createStudioToolProvider,
  summarizeStudioResult,
} from "./studio.server";

const context = { signal: new AbortController().signal, emit: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  client.list.mockResolvedValue([
    {
      name: "search_registries",
      title: "Search selected registries together",
      description: "Search up to eight namespaces.",
      inputSchema: {
        $schema: "http://json-schema.org/draft-07/schema#",
        type: "object",
        properties: { query: { type: "string" }, registries: { type: "array", items: { type: "string" } } },
        additionalProperties: false,
      },
    },
    {
      name: "list_design_options",
      title: null,
      description: "List controls.",
      inputSchema: { $schema: "http://json-schema.org/draft-07/schema#", type: "object", properties: {} },
    },
    { name: "list_registries", title: "List", description: "Directory.", inputSchema: { type: "object" } },
  ]);
});

describe("bibliotekets verktyg som funktionsverktyg", () => {
  it("ger varje verktyg prefixet library_ och rensar bort $schema", async () => {
    const tools = await createStudioToolProvider().tools();
    expect(tools.map((tool) => tool.function.name)).toEqual([
      "library_search_registries",
      "library_list_design_options",
      "library_list_registries",
    ]);
    expect(tools[0].type).toBe("function");
    expect(tools[0].function.parameters).toEqual({
      type: "object",
      properties: { query: { type: "string" }, registries: { type: "array", items: { type: "string" } } },
      additionalProperties: false,
    });
    expect(tools[0].function.description).toContain("Search selected registries together.");
    expect(tools[0].function.description).toContain("radix-nova");
    expect(tools[2].function.parameters).toEqual({ type: "object", properties: {} });
  });

  it("rensar $schema på alla nivåer men behåller ett argument som heter $schema", () => {
    expect(
      cleanToolSchema({
        $schema: "x",
        properties: {
          $schema: { type: "string" },
          nested: { type: "object", $schema: "y", properties: { a: { type: "number" } } },
        },
      }),
    ).toEqual({
      type: "object",
      properties: {
        $schema: { type: "string" },
        nested: { type: "object", properties: { a: { type: "number" } } },
      },
    });
  });

  it("kör verktyget utan prefix, sätter ett litet limit och tar bort upprepade fält", async () => {
    client.call.mockResolvedValue({
      ok: true,
      text: "{}",
      bytes: 10,
      value: {
        items: [{ id: "@magicui/marquee", raw: { big: true }, provenance: {}, sha256: "x" }],
        total: 9,
        projectProfile: { profile: {} },
      },
    });
    const provider = createStudioToolProvider();
    await provider.tools();
    const result = await provider.run("library_search_registries", { query: "marquee", registries: ["@magicui"] }, context);
    expect(client.call).toHaveBeenCalledWith(
      "search_registries",
      { query: "marquee", registries: ["@magicui"], limit: 12 },
      context.signal,
    );
    expect(result).toEqual({
      ok: true,
      value: { items: [{ id: "@magicui/marquee" }], total: 9 },
      summary: "1 av 9 träffar i @magicui",
    });

    await provider.run("library_list_registries", { limit: 1000 }, context);
    expect(client.call).toHaveBeenLastCalledWith("list_registries", { limit: 40 }, context.signal);
  });

  it("svarar med ett fel för okända verktyg och verktygsfel, och på svenska för nätfel", async () => {
    const provider = createStudioToolProvider();
    await provider.tools();
    expect(await provider.run("library_drop_tables", {}, context)).toMatchObject({ ok: false });
    expect(await provider.run("search_registries", {}, context)).toMatchObject({ ok: false });
    expect(client.call).not.toHaveBeenCalled();

    client.call.mockResolvedValueOnce({ ok: false, value: "HTTP 404", text: "HTTP 404 från x.json.", bytes: 1 });
    expect(await provider.run("library_list_design_options", {}, context)).toEqual({
      ok: false,
      value: { error: "HTTP 404 från x.json." },
      summary: "Fel: HTTP 404 från x.json.",
    });

    client.call.mockRejectedValueOnce(new LibraryClientError("timeout", "timed out"));
    const failed = await provider.run("library_list_design_options", {}, context);
    expect(failed.ok).toBe(false);
    expect(JSON.stringify(failed.value)).toContain("svarade inte i tid");

    client.call.mockRejectedValueOnce(new LibraryClientError("aborted", "aborted"));
    await expect(provider.run("library_list_design_options", {}, context)).rejects.toMatchObject({ kind: "aborted" });
  });

  it("sammanfattar resultaten på svenska", () => {
    expect(summarizeStudioResult("get_registry_item", {}, { id: "@shadcn/button", files: [{}], dependencies: ["a", "b"] }))
      .toBe("@shadcn/button: 1 filer, 2 paket");
    expect(
      summarizeStudioResult("assess_compatibility", {}, {
        items: [{ status: "candidate" }, { status: "needs-adaptation" }, { status: "needs-adaptation" }],
        failures: [{}],
      }),
    ).toBe("1 kandidat, 2 kräver anpassning, 1 gick inte att läsa");
    expect(summarizeStudioResult("resolve_dependencies", {}, { items: [1, 2], dependencies: ["x"], warnings: [] }))
      .toBe("2 poster, 1 paket");
  });

  it("tar bort profilen per bedömd post", () => {
    expect(compactStudioValue("assess_compatibility", { items: [{ id: "a", target: {}, status: "unknown" }], profile: {} }))
      .toEqual({ items: [{ id: "a", status: "unknown" }], profile: {} });
  });
});
