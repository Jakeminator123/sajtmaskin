/**
 * Every tool of the library bridge, offered to Alina as `library_<name>`.
 *
 * The parameters are the bridge's own MCP `inputSchema`, with `$schema`
 * dropped (the function-tool subset does not take it). Results are passed on
 * as the library gave them, minus fields that only repeat other fields
 * (`raw` copies of an item, the project profile repeated in every search, the
 * profile repeated per assessed item); the loop truncates what is left.
 */
import type { LibraryFunctionTool, LibraryToolProvider, LibraryToolResult } from "../tool-provider";
import {
  callLibraryTool,
  libraryProblemText,
  listLibraryTools,
  LibraryClientError,
  type LibraryMcpTool,
} from "../library-client.server";

export const STUDIO_TOOL_PREFIX = "library_";

/** Defaults the app adds when the model leaves them out, so one answer stays small. */
const DEFAULT_LIMITS: Readonly<Record<string, { default: number; max: number }>> = {
  list_registries: { default: 20, max: 40 },
  search_registry: { default: 12, max: 60 },
  search_registries: { default: 12, max: 60 },
  search_docs: { default: 8, max: 40 },
  list_website_capabilities: { default: 12, max: 50 },
};

/** Short extra guidance appended to a tool's own description. */
const DESCRIPTION_NOTES: Readonly<Record<string, string>> = {
  list_registries: " Always pass a small limit (at most 20); the full directory is very large.",
  search_registries:
    " Name the registries explicitly. Use style new-york-v4 for @shadcn and radix-nova for @reui.",
  get_registry_item: " Use style new-york-v4 for @shadcn and radix-nova for @reui.",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanNode(node: unknown, inPropertyMap: boolean): unknown {
  if (Array.isArray(node)) return node.map((entry) => cleanNode(entry, false));
  if (!isRecord(node)) return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    // Inside `properties` the keys are argument names, not schema keywords.
    if (!inPropertyMap && key === "$schema") continue;
    out[key] = cleanNode(value, !inPropertyMap && (key === "properties" || key === "patternProperties"));
  }
  return out;
}

/** The MCP input schema as a function-tool `parameters` object. */
export function cleanToolSchema(schema: unknown): Record<string, unknown> {
  const cleaned = cleanNode(isRecord(schema) ? schema : {}, false) as Record<string, unknown>;
  return {
    ...cleaned,
    type: "object",
    properties: isRecord(cleaned.properties) ? cleaned.properties : {},
  };
}

export function studioToolName(mcpName: string): string {
  return `${STUDIO_TOOL_PREFIX}${mcpName}`;
}

function toFunctionTool(tool: LibraryMcpTool): LibraryFunctionTool {
  const title = tool.title ? `${tool.title}. ` : "";
  return {
    type: "function",
    function: {
      name: studioToolName(tool.name),
      description: `${title}${tool.description}${DESCRIPTION_NOTES[tool.name] ?? ""}`.trim().slice(0, 1_000),
      parameters: cleanToolSchema(tool.inputSchema),
    },
  };
}

function withDefaults(name: string, args: Record<string, unknown>): Record<string, unknown> {
  const limits = DEFAULT_LIMITS[name];
  if (!limits) return args;
  const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.trunc(args.limit) : limits.default;
  return { ...args, limit: Math.min(Math.max(limit, 1), limits.max) };
}

/** Keys that repeat other fields: the raw registry JSON, hashes, the profile per item. */
const REPEATED_ITEM_KEYS = ["raw", "target", "provenance", "sha256", "downloadSha256"] as const;

function without(record: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out = { ...record };
  for (const key of keys) delete out[key];
  return out;
}

/** Drop fields that only repeat other fields. Never adds anything. */
export function compactStudioValue(name: string, value: unknown): unknown {
  if (!isRecord(value)) return value;
  const out = without(value, ["raw", "sha256", "downloadSha256"]);
  if (name === "search_registries" || name === "search_registry" || name === "plan_page") delete out.projectProfile;
  if (Array.isArray(out.items)) {
    out.items = out.items.map((item) => (isRecord(item) ? without(item, REPEATED_ITEM_KEYS) : item));
  }
  return out;
}

function count(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function firstLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

const STATUS_LABEL: Record<string, string> = {
  candidate: "kandidat",
  "needs-adaptation": "kräver anpassning",
  incompatible: "inkompatibel",
  unknown: "okänd",
};

/** One readable Swedish line per tool for the trace. */
export function summarizeStudioResult(name: string, args: Record<string, unknown>, value: unknown): string {
  const v = isRecord(value) ? value : {};
  switch (name) {
    case "search_registry":
    case "search_registries": {
      const registries = Array.isArray(args.registries)
        ? args.registries.filter((entry) => typeof entry === "string")
        : [typeof args.registry === "string" ? args.registry : "@shadcn"];
      const total = typeof v.total === "number" ? v.total : count(v.items);
      const failures = count(v.failures);
      return `${count(v.items)} av ${total} träffar i ${registries.join(", ")}${failures ? ` (${failures} register svarade inte)` : ""}`;
    }
    case "get_registry_item":
      return `${typeof v.id === "string" ? v.id : "Posten"}: ${count(v.files)} filer, ${count(v.dependencies)} paket`;
    case "resolve_dependencies":
      return `${count(v.items)} poster, ${count(v.dependencies)} paket${count(v.warnings) ? `, ${count(v.warnings)} varningar` : ""}`;
    case "assess_compatibility": {
      const tally = new Map<string, number>();
      for (const item of Array.isArray(v.items) ? v.items : []) {
        const status = isRecord(item) && typeof item.status === "string" ? item.status : "unknown";
        tally.set(status, (tally.get(status) ?? 0) + 1);
      }
      const parts = [...tally].map(([status, n]) => `${n} ${STATUS_LABEL[status] ?? status}`);
      if (count(v.failures)) parts.push(`${count(v.failures)} gick inte att läsa`);
      return parts.join(", ") || "Ingen bedömning";
    }
    case "search_docs":
      return `${count(v.items)} dokument`;
    case "read_docs":
      return `${typeof v.title === "string" ? v.title : "Dokument"} (${typeof v.content === "string" ? v.content.length : 0} tecken)`;
    case "list_registries":
      return `${count(v.registries)} av ${typeof v.total === "number" ? v.total : count(v.registries)} register`;
    case "registry_overview":
      return `Katalogen: ${typeof v.total === "number" ? v.total : "?"} poster`;
    case "plan_page": {
      const sections = Array.isArray(v.sections) ? v.sections.filter(isRecord) : [];
      const candidates = sections.reduce((sum, section) => sum + count(section.candidates), 0);
      return `${sections.length} sektioner, ${candidates} kandidater`;
    }
    case "list_design_options":
      return `${count(v.controls) || Object.keys(isRecord(v.controls) ? v.controls : {}).length} designval`;
    case "create_design_preset":
      return `Designförinställning ${typeof v.presetCode === "string" ? v.presetCode : ""}`.trim();
    case "list_website_capabilities":
      return `${count(v.items)} funktionsrecept`;
    case "plan_website_requirements":
      return `${count(v.requirements)} krav`;
    case "get_install_plan":
      return `Installationsplan, ${count(v.steps)} steg`;
    case "get_install_command":
      return "Installationskommando";
    case "get_project_profile":
      return `Projektprofil ${isRecord(v.profile) && typeof v.profile.id === "string" ? v.profile.id : ""}`.trim();
    case "registry_coverage":
      return "Bibliotekets täckning";
    default:
      return "Klart";
  }
}

export interface StudioProviderOptions {
  /** Aborts the tool listing (the request's signal). */
  signal?: AbortSignal;
}

export function createStudioToolProvider(options: StudioProviderOptions = {}): LibraryToolProvider {
  let known: Set<string> | null = null;
  return {
    id: "studio",
    async tools() {
      const tools = await listLibraryTools(options.signal);
      known = new Set(tools.map((tool) => tool.name));
      return tools.map(toFunctionTool);
    },
    async run(name, args, context): Promise<LibraryToolResult> {
      const mcpName = name.startsWith(STUDIO_TOOL_PREFIX) ? name.slice(STUDIO_TOOL_PREFIX.length) : "";
      if (!mcpName || (known && !known.has(mcpName))) {
        return { ok: false, value: { error: `Okänt verktyg: ${name}` }, summary: `Okänt verktyg ${name}` };
      }
      const sent = withDefaults(mcpName, args);
      try {
        const result = await callLibraryTool(mcpName, sent, context.signal);
        if (!result.ok) {
          const message = firstLine(result.text) || "Biblioteket gav ett fel.";
          return { ok: false, value: { error: result.text.slice(0, 2_000) || message }, summary: `Fel: ${message}` };
        }
        return { ok: true, value: compactStudioValue(mcpName, result.value), summary: summarizeStudioResult(mcpName, sent, result.value) };
      } catch (error) {
        if (error instanceof LibraryClientError && error.kind === "aborted") throw error;
        if (context.signal.aborted) throw error;
        const message = libraryProblemText(error);
        console.warn("[alina-library/studio]", mcpName, error instanceof Error ? error.message : "unknown error");
        return { ok: false, value: { error: message }, summary: `Fel: ${message}` };
      }
    },
  };
}
