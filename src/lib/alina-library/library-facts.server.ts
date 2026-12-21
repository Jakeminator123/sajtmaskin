/**
 * Facts and source for one library item, read by the server from the library
 * itself (`get_registry_item`, `assess_compatibility`, `resolve_dependencies`).
 * Nothing here comes from the model: a card or a directive step carries what
 * the library said, and `exists: false` when it could not return the item.
 *
 * Ids in Sajtmaskin's own catalogue namespaces (`config/community-registries.json`)
 * are read through the app's catalogue instead (`providers/sajtmaskin.server.ts`).
 *
 * Output shapes relied on (Shadcn Registry Studio 4.1, structuredContent):
 * - get_registry_item → { id, registry, name, style, title, description, type,
 *   dependencies[], registryDependencies[], fileCount, sourceUrl,
 *   files[{ path, type, content }], license{ spdx, status } }; a missing item is
 *   `isError` with text such as "HTTP 404 från …" or "… finns endast som katalogreferens …".
 * - assess_compatibility → { items[{ id, status, summary, issues[{code,message}],
 *   adaptations[{code,message}] }], failures[{ item, error }], complete }.
 * - resolve_dependencies → { items[same as get_registry_item], dependencies[],
 *   devDependencies[], edges[{from,to}], warnings[], complete }.
 */
import {
  libraryItemId,
  type LibraryCompatibility,
  type LibraryItemFacts,
  type LibraryItemRef,
  type LibraryItemSource,
} from "./contract";
import {
  callLibraryTool,
  isProtocolErrorText,
  LibraryClientError,
  libraryProblemText,
  type LibraryCallResult,
} from "./library-client.server";
import {
  CATALOGUE_DEPENDENCY_NOTE,
  isCatalogueRegistry,
  readCatalogueItemFacts,
  readCatalogueItemSource,
} from "./providers/sajtmaskin.server";

/** Styles the library must be asked for, per namespace (Sajtmaskin's sites use new-york-v4; @reui defaults to Base UI). */
export const LIBRARY_DEFAULT_STYLES: Readonly<Record<string, string>> = {
  "@shadcn": "new-york-v4",
  "@reui": "radix-nova",
};

const COMPATIBILITY = new Set<LibraryCompatibility>(["candidate", "needs-adaptation", "incompatible", "unknown"]);
const CACHE_MAX_ENTRIES = 300;
const CACHE_TTL_MS = 15 * 60_000;
const MAX_REASONS = 6;
const REASON_MAX_CHARS = 300;

const factsCache = new Map<string, { at: number; facts: LibraryItemFacts }>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function clip(text: string, max = REASON_MAX_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

export function normalizeLibraryRef(ref: LibraryItemRef): LibraryItemRef {
  const raw = ref.registry.trim().toLowerCase();
  const registry = raw.startsWith("@") ? raw : `@${raw}`;
  const style = ref.style?.trim() || LIBRARY_DEFAULT_STYLES[registry];
  return { registry, name: ref.name.trim(), ...(style && { style }) };
}

function cacheKey(ref: LibraryItemRef): string {
  return `${libraryItemId(ref)}@${ref.style ?? ""}`;
}

function cacheGet(key: string): LibraryItemFacts | null {
  const entry = factsCache.get(key);
  if (!entry) return null;
  factsCache.delete(key);
  if (Date.now() - entry.at > CACHE_TTL_MS) return null;
  factsCache.set(key, entry);
  return entry.facts;
}

function cacheSet(key: string, facts: LibraryItemFacts): void {
  factsCache.delete(key);
  factsCache.set(key, { at: Date.now(), facts });
  while (factsCache.size > CACHE_MAX_ENTRIES) {
    const oldest = factsCache.keys().next().value;
    if (oldest === undefined) break;
    factsCache.delete(oldest);
  }
}

/** Clears the facts cache. Tests only. */
export function resetLibraryFactsCacheForTests(): void {
  factsCache.clear();
}

function missingFacts(reason: string): LibraryItemFacts {
  return {
    exists: false,
    type: null,
    description: null,
    fileCount: 0,
    files: [],
    dependencies: [],
    registryDependencies: [],
    license: null,
    sourceUrl: null,
    compatibility: "unknown",
    compatibilityReasons: [clip(reason)],
  };
}

function licenseText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (!isRecord(value)) return null;
  const spdx = typeof value.spdx === "string" && value.spdx ? value.spdx : null;
  const status = typeof value.status === "string" && value.status ? value.status : null;
  if (!spdx && !status) return null;
  return status ? `${spdx ?? "okänd licens"} (${status})` : spdx;
}

function messages(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap((entry) =>
        isRecord(entry) && typeof entry.message === "string" && entry.message.trim() ? [entry.message] : [])
    : [];
}

function compatibilityFrom(
  assess: PromiseSettledResult<LibraryCallResult>,
): Pick<LibraryItemFacts, "compatibility" | "compatibilityReasons"> {
  if (assess.status === "rejected") {
    return { compatibility: "unknown", compatibilityReasons: [libraryProblemText(assess.reason)] };
  }
  const value = assess.value.value;
  if (!assess.value.ok || !isRecord(value)) {
    return { compatibility: "unknown", compatibilityReasons: [clip(assess.value.text || "Kompatibiliteten gick inte att läsa.")] };
  }
  const item = Array.isArray(value.items) ? value.items.find(isRecord) : undefined;
  if (!item) {
    const failure = Array.isArray(value.failures) ? value.failures.find(isRecord) : undefined;
    const reason = typeof failure?.error === "string" ? failure.error : "Kompatibiliteten gick inte att läsa.";
    return { compatibility: "unknown", compatibilityReasons: [clip(reason)] };
  }
  const status = COMPATIBILITY.has(item.status as LibraryCompatibility) ? (item.status as LibraryCompatibility) : "unknown";
  const reasons = [...messages(item.issues), ...messages(item.adaptations)];
  if (!reasons.length && typeof item.summary === "string" && item.summary.trim()) reasons.push(item.summary);
  return { compatibility: status, compatibilityReasons: reasons.slice(0, MAX_REASONS).map((reason) => clip(reason)) };
}

/** A status string on an arbitrary registry is not evidence for the official shadcn source. */
function verifiedShadcnItem(item: Record<string, unknown>): string | null {
  const license = item.license;
  if (item.registry !== "@shadcn" || typeof item.name !== "string" || !/^[a-z0-9-]+$/.test(item.name) ||
      typeof item.sourceUrl !== "string" || !/^https:\/\/ui\.shadcn\.com\/r\/(?:styles\/[a-z0-9-]+\/)?[a-z0-9-]+\.json$/.test(item.sourceUrl) ||
      !item.sourceUrl.endsWith(`/${item.name}.json`) || !isRecord(license) ||
      license.status !== "verified-repository-license" || license.scope !== "official-source" ||
      license.spdx !== "MIT" || typeof license.evidenceUrl !== "string" ||
      !/^https:\/\/github\.com\/shadcn-ui\/ui\/blob\/[0-9a-f]{40}\/LICENSE\.md$/.test(license.evidenceUrl)) return null;
  return `@shadcn/${item.name}`;
}

function factsFromItem(
  item: Record<string, unknown>,
  assess: PromiseSettledResult<LibraryCallResult>,
): LibraryItemFacts {
  const files = Array.isArray(item.files) ? item.files.filter(isRecord) : [];
  const paths = files.flatMap((file) => (typeof file.path === "string" ? [file.path] : []));
  const description = typeof item.description === "string" ? item.description.trim() : "";
  const verified = verifiedShadcnItem(item);
  return {
    exists: true,
    type: typeof item.type === "string" && item.type ? item.type : null,
    description: description || null,
    fileCount: typeof item.fileCount === "number" && Number.isFinite(item.fileCount) ? item.fileCount : paths.length,
    files: paths,
    dependencies: strings(item.dependencies),
    registryDependencies: strings(item.registryDependencies),
    license: licenseText(item.license),
    ...(verified && { verifiedShadcnItem: verified }),
    sourceUrl: typeof item.sourceUrl === "string" && item.sourceUrl ? item.sourceUrl : null,
    ...compatibilityFrom(assess),
  };
}

function rethrowAbort(signal: AbortSignal, results: PromiseSettledResult<unknown>[]): void {
  if (signal.aborted) throw new LibraryClientError("aborted", "Library call aborted");
  for (const result of results) {
    if (result.status === "rejected" && result.reason instanceof LibraryClientError && result.reason.kind === "aborted") {
      throw result.reason;
    }
  }
}

interface ItemRead {
  facts: LibraryItemFacts;
  item: Record<string, unknown> | null;
  /** True when the library itself answered (found, or said it is missing). */
  definitive: boolean;
  /** True when the facts are complete: a compatibility check that failed or timed out must be asked again. */
  cacheable: boolean;
}

/** Words in a tool error that say it may pass: never the library's lasting no on their own. */
const PASSING_ERROR =
  /tillgänglig|tillfällig|just nu|försök igen|uppströms|\bupstream\b|try again|temporar|unavailable|timed? ?out|tidsgräns|rate.?limit|internt fel|internal error/iu;
/**
 * Studio's documented lasting no, whatever else the text says (S1 on #2271):
 * a 404 for the item's file («HTTP 404 från x.json.», «Registret svarade 404.»),
 * not a 404 inside a path or a name («/404-page.json»), or an item that is only
 * a catalogue reference.
 */
const ITEM_GONE = /(?<![\w./-])404(?![\w/-]|\.\w)|katalogreferens/iu;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** «@registry/name not found», «Beroendet @acme/x finns inte», «Item "nope" not found»: the phrase is about a named item. */
function namedItemNotThere(text: string, ref: LibraryItemRef): boolean {
  const id = `(?:@[a-z0-9][\\w.-]*\\/[\\w.-]+|(?<![\\w-])${escapeRegExp(ref.name)}(?![\\w-]))`;
  const phrase = "(?:not found|finns inte)";
  return new RegExp(
    `${id}["'\`»]?[^.;:\\n]{0,40}?\\b${phrase}\\b|\\b${phrase}\\b\\s*:?\\s*["'\`«]?${id}`,
    "iu",
  ).test(text);
}

/**
 * The library's own lasting no: a tool error that says the item (or a
 * dependency it names) is not there. Never a protocol failure (unknown tool or
 * method, invalid arguments, a JSON-RPC error: `protocolError`, whatever its
 * text says; Q1 on #2270). A 404 or a catalogue reference is the lasting no
 * even beside words that may pass; otherwise a text that says it may pass
 * («finns inte tillgänglig», «could not find upstream», «Internt fel.») or a
 * general «not found» that names no item is unread: retried, never frozen,
 * never cached.
 */
function isLastingNo(result: LibraryCallResult, ref: LibraryItemRef): boolean {
  if (result.ok || result.protocolError) return false;
  const text = result.text;
  if (ITEM_GONE.test(text)) return true;
  if (PASSING_ERROR.test(text)) return false;
  return namedItemNotThere(text, ref);
}

/**
 * An assessment `failures[].error` that is the library's lasting no about the
 * item: not shaped like a protocol failure and not saying it may pass (S3 on
 * #2271). A failure without text is the library's own no, as before.
 */
function isLastingFailure(failure: Record<string, unknown>): boolean {
  const error = typeof failure.error === "string" ? failure.error : "";
  if (ITEM_GONE.test(error)) return true;
  return !isProtocolErrorText(error) && !PASSING_ERROR.test(error);
}

function readItem(
  ref: LibraryItemRef,
  itemResult: PromiseSettledResult<LibraryCallResult>,
  assess: PromiseSettledResult<LibraryCallResult>,
): ItemRead {
  if (itemResult.status === "rejected") {
    return { facts: missingFacts(libraryProblemText(itemResult.reason)), item: null, definitive: false, cacheable: false };
  }
  const { ok, value, text } = itemResult.value;
  if (!ok || !isRecord(value)) {
    const reason = text.trim() || "Biblioteket hittade inte posten.";
    const definitive = isLastingNo(itemResult.value, ref);
    return { facts: missingFacts(reason), item: null, definitive, cacheable: definitive };
  }
  return {
    facts: factsFromItem(value, assess),
    item: value,
    definitive: true,
    // An unread compatibility check (thrown, a protocol error, an error that may pass, an empty answer) is asked again.
    cacheable: compatibilityCheck(assess, ref) !== "unread",
  };
}

function itemArgs(ref: LibraryItemRef): Record<string, unknown> {
  return { registry: ref.registry, name: ref.name, ...(ref.style && { style: ref.style }) };
}

/**
 * The item's facts from the library (or from Sajtmaskin's catalogue for its
 * own namespaces). Never invents: a failed read gives `exists: false` with the
 * reason. Throws only when `signal` aborts.
 */
export async function readLibraryItemFacts(ref: LibraryItemRef, signal: AbortSignal): Promise<LibraryItemFacts> {
  const normalized = normalizeLibraryRef(ref);
  if (isCatalogueRegistry(normalized.registry)) return readCatalogueItemFacts(normalized, { signal });
  const key = cacheKey(normalized);
  const cached = cacheGet(key);
  if (cached) return cached;
  const args = itemArgs(normalized);
  const results = await Promise.allSettled([
    callLibraryTool("get_registry_item", args, signal),
    callLibraryTool("assess_compatibility", { items: [args] }, signal),
  ]);
  rethrowAbort(signal, results);
  const read = readItem(normalized, results[0], results[1]);
  if (read.cacheable) cacheSet(key, read.facts);
  return read.facts;
}

/** Files of every item in a `resolve_dependencies` graph, except the item `skipId` itself. */
function graphFiles(graph: Record<string, unknown>, skipId: string | null): LibraryItemSource["dependencyFiles"] {
  const found: LibraryItemSource["dependencyFiles"] = [];
  for (const item of Array.isArray(graph.items) ? graph.items.filter(isRecord) : []) {
    const id = typeof item.id === "string" ? item.id : null;
    if (!id || id === skipId) continue;
    for (const file of Array.isArray(item.files) ? item.files.filter(isRecord) : []) {
      if (typeof file.path === "string" && typeof file.content === "string") {
        found.push({ item: id, path: file.path, content: file.content });
      }
    }
  }
  return found;
}

const PRIMITIVE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_CATALOGUE_PRIMITIVES = 24;

/**
 * A block in Sajtmaskin's own catalogue imports shadcn primitives
 * (`@/components/ui/card`) that the build engine installs. The library holds
 * the same primitives, so a preview gets their files from it. Only plain names
 * and `@shadcn/<name>` are asked for; when the library cannot answer, the
 * source is returned as it was. The catalogue's note that the dependencies are
 * not included goes away only when every one of them came back with files.
 */
async function withCataloguePrimitives(source: LibraryItemSource, signal: AbortSignal): Promise<LibraryItemSource> {
  if (!source.files.length) return source;
  const entries = source.facts.registryDependencies;
  const plain = [
    ...new Set(
      entries
        .map((entry) => entry.trim().toLowerCase().replace(/^@shadcn\//, ""))
        .filter((name) => PRIMITIVE_NAME.test(name)),
    ),
  ];
  const names = plain.slice(0, MAX_CATALOGUE_PRIMITIVES);
  if (!names.length) return source;
  const style = LIBRARY_DEFAULT_STYLES["@shadcn"];
  let result: LibraryCallResult;
  try {
    result = await callLibraryTool(
      "resolve_dependencies",
      { items: names.map((name) => ({ registry: "@shadcn", name, style })) },
      signal,
    );
  } catch (error) {
    if (signal.aborted || (error instanceof LibraryClientError && error.kind === "aborted")) throw error;
    return source;
  }
  if (!result.ok || !isRecord(result.value)) return source;
  const dependencyFiles = graphFiles(result.value, null);
  if (!dependencyFiles.length) return source;
  const withFiles = new Set(dependencyFiles.map((file) => file.item));
  const complete =
    result.value.complete !== false &&
    names.length === plain.length &&
    entries.every((entry) => withFiles.has(`@shadcn/${entry.trim().toLowerCase().replace(/^@shadcn\//, "")}`));
  return {
    ...source,
    dependencyFiles,
    npm: [...new Set([...source.npm, ...strings(result.value.dependencies)])].sort(),
    warnings: complete ? source.warnings.filter((warning) => warning !== CATALOGUE_DEPENDENCY_NOTE) : source.warnings,
  };
}

interface ItemSourceOptions {
  /**
   * False when only the item's own code is read (the sketch tools look for
   * effects in it): a catalogue block's primitives are then not fetched.
   */
  primitives?: boolean;
}

/**
 * The item's real source plus its registry dependencies' files and the npm
 * union, for a preview. Throws only when `signal` aborts.
 */
export async function readLibraryItemSource(
  ref: LibraryItemRef,
  signal: AbortSignal,
  options: ItemSourceOptions = {},
): Promise<LibraryItemSource> {
  return (await readLibraryItemSourceWithStatus(ref, signal, options)).source;
}

/**
 * How the library answered one check of an item it returned:
 * - `answered`: it gave the assessment or the dependency graph.
 * - `refused`: it answered with its own lasting no: `failures` for the item,
 *   or a tool error (`isError`) that says the item or a dependency it names
 *   is not there (`isLastingNo`). The source keeps `unknown` or the warning
 *   with the reason, and a caller may freeze it.
 * - `unread`: the call never got a lasting answer: unreachable, timed out, a
 *   protocol error (Q1 on #2270), or any other tool error, which may pass
 *   («Internt fel.»; P1 on #2261). A caller that freezes the source (the
 *   sketch's confirmation) must retry, never take that for the library's answer.
 */
export type LibraryItemCheck = "answered" | "refused" | "unread";

export interface LibraryItemSourceChecks {
  compatibility: LibraryItemCheck;
  dependencies: LibraryItemCheck;
}

/** A tool error, or an answer of an unknown shape: `refused` only when it is the library's lasting no. */
function toolErrorCheck(result: LibraryCallResult, ref: LibraryItemRef): LibraryItemCheck {
  return isLastingNo(result, ref) ? "refused" : "unread";
}

function compatibilityCheck(assess: PromiseSettledResult<LibraryCallResult>, ref: LibraryItemRef): LibraryItemCheck {
  if (assess.status === "rejected") return "unread";
  const { ok, value } = assess.value;
  if (!ok || !isRecord(value)) return toolErrorCheck(assess.value, ref);
  if (Array.isArray(value.items) && value.items.some(isRecord)) return "answered";
  const failures = Array.isArray(value.failures) ? value.failures.filter(isRecord) : [];
  return failures.length && failures.every(isLastingFailure) ? "refused" : "unread";
}

function dependencyCheck(resolved: PromiseSettledResult<LibraryCallResult>, ref: LibraryItemRef): LibraryItemCheck {
  if (resolved.status === "rejected") return "unread";
  return resolved.value.ok && isRecord(resolved.value.value) ? "answered" : toolErrorCheck(resolved.value, ref);
}

/**
 * `readLibraryItemSource` plus whether a missing item is the library's own
 * answer (`definitive`) or a failed read (unreachable, timed out), and how
 * the library answered the item's checks (`checks`; both `answered` for
 * Sajtmaskin's catalogue and for a missing item).
 */
export async function readLibraryItemSourceWithStatus(
  ref: LibraryItemRef,
  signal: AbortSignal,
  options: ItemSourceOptions = {},
): Promise<{ source: LibraryItemSource; definitive: boolean; checks: LibraryItemSourceChecks }> {
  const normalized = normalizeLibraryRef(ref);
  if (isCatalogueRegistry(normalized.registry)) {
    const source = await readCatalogueItemSource(normalized, { signal });
    return {
      source: options.primitives === false ? source : await withCataloguePrimitives(source, signal),
      definitive: true,
      checks: { compatibility: "answered", dependencies: "answered" },
    };
  }
  const args = itemArgs(normalized);
  const results = await Promise.allSettled([
    callLibraryTool("get_registry_item", args, signal),
    callLibraryTool("assess_compatibility", { items: [args] }, signal),
    callLibraryTool("resolve_dependencies", { items: [args] }, signal),
  ]);
  rethrowAbort(signal, results);
  const [itemResult, assess, resolved] = results;
  const read = readItem(normalized, itemResult, assess);
  if (read.cacheable) cacheSet(cacheKey(normalized), read.facts);
  if (!read.item) {
    return {
      source: { ref: normalized, facts: read.facts, files: [], dependencyFiles: [], npm: [], warnings: [] },
      definitive: read.definitive,
      checks: { compatibility: "answered", dependencies: "answered" },
    };
  }

  const files = (Array.isArray(read.item.files) ? read.item.files.filter(isRecord) : []).flatMap((file) =>
    typeof file.path === "string" && typeof file.content === "string"
      ? [{ path: file.path, content: file.content, type: typeof file.type === "string" && file.type ? file.type : null }]
      : []);
  const ownId = typeof read.item.id === "string" ? read.item.id : libraryItemId(normalized);
  const warnings: string[] = [];
  const dependencyFiles: LibraryItemSource["dependencyFiles"] = [];
  let npm = read.facts.dependencies;
  if (resolved.status === "rejected") {
    warnings.push(`Beroendena kunde inte lösas: ${libraryProblemText(resolved.reason)}`);
  } else if (!resolved.value.ok || !isRecord(resolved.value.value)) {
    warnings.push(clip(resolved.value.text || "Beroendena kunde inte lösas."));
  } else {
    const graph = resolved.value.value;
    dependencyFiles.push(...graphFiles(graph, ownId));
    const resolvedNpm = strings(graph.dependencies);
    if (resolvedNpm.length || Array.isArray(graph.dependencies)) npm = resolvedNpm;
    warnings.push(...strings(graph.warnings).map((warning) => clip(warning)));
    if (graph.complete === false && !strings(graph.warnings).length) warnings.push("Beroendena är inte helt lösta.");
  }
  return {
    source: {
      ref: normalized,
      facts: read.facts,
      files,
      dependencyFiles,
      npm: [...new Set([...npm, ...read.facts.dependencies])].sort(),
      warnings,
    },
    definitive: true,
    checks: { compatibility: compatibilityCheck(assess, normalized), dependencies: dependencyCheck(resolved, normalized) },
  };
}

/** `readLibraryItemSource`, or null when the item does not exist (for the sketch tools). */
export async function readExistingLibraryItemSource(
  ref: LibraryItemRef,
  signal: AbortSignal,
): Promise<LibraryItemSource | null> {
  const source = await readLibraryItemSource(ref, signal, { primitives: false });
  return source.facts.exists ? source : null;
}
