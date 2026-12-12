/**
 * Deterministic post-merge rewrite of a scaffold nav `navItems` array from
 * the route plan. Lives outside the fixer registry (same class as
 * `checkCrossFileImports`): it needs the merged file set + the plan, and
 * it does not emit a `FixEntry`.
 *
 * The target files are `ScaffoldManifest.navSurface` (string or list) —
 * the manifest points the scaffold's nav surfaces out, so targets are
 * never guessed from filenames (the SM-051 bug class). Scaffolds without
 * a `navSurface` (auth-pages, portfolio, base-nextjs, projekt-bas-app)
 * are a no-op.
 *
 * Three stable shapes are handled:
 *
 *  - `{ label, href, icon }` (app-shell/dashboard sidebars): the `navItems`
 *    array is REWRITTEN from the plan — planned routes in, unplanned links
 *    out.
 *  - `{ label, href }` (site-/marketing-headers): the `navItems` array is
 *    FILTERED — internal page links whose route is not in the plan are
 *    removed; in-page anchors (`#pricing`), `mailto:`/`tel:`, external URLs
 *    and template hrefs are never touched.
 *  - grouped `footerLinks = { Col: [{ label, href }] }` (ecommerce footer):
 *    same FILTER as the header form, per column. Empty columns are dropped.
 *
 * F14 (ägarbeslut 2026-12-12, «beställda publika informationssidor ska vara
 * nåbara»): after the filter, a planned public information page that has its
 * page file but no link in any nav source file (header, footer, menu) gets
 * one item appended to the menu array of the first `navSurface` file that
 * another file imports (`appendMenuItems` lists the known forms). Only
 * top-level static routes count; dynamic and nested detail routes and
 * technical pages (thank-you, legal, auth, cart, admin) are left to their
 * own intended paths. An item with the same text already in the menu (an
 * anchor such as `Om oss → /#om`) is not doubled. A menu in an unknown form
 * is left as it is and the preflight warning stands. A page is never
 * removed, and the footer form never gets items added.
 *
 * Follow-up freeze: never rewrite when `isFollowUp` is true. A user who
 * deleted a nav link in a previous round must not get it written back.
 * Even on init, rewrite only while `navItems` still has a stable form
 * (scaffold default or an LLM copy of that form). A rewrite that changes
 * the shape is left untouched.
 */

import type { CodeFile } from "@/lib/gen/parser";
import { listNavSurfaces, type ScaffoldManifest } from "@/lib/gen/scaffolds/types";
import {
  extractAppRoutePathsFromFilePaths,
  normalizeRoutePath,
  type RoutePlan,
} from "@/lib/gen/route-plan";
import { swedishRouteName } from "@/lib/gen/route-plan/swedish-route-names";
import {
  crossCheckRoutesAgainstHrefs,
  extractHrefsFromFiles,
  isNavSourceFile,
} from "@/lib/gen/verify/href-route-cross-check";

const FALLBACK_ICON = "LayoutDashboard";

const NAV_ICON_BY_PATH: Record<string, string> = {
  "/": "LayoutDashboard",
  "/analytics": "BarChart3",
  "/users": "Users",
  "/settings": "Settings",
  "/dashboard": "LayoutDashboard",
};

const NAV_ITEMS_HEAD_RE = /(?:const|let|var)\s+navItems\s*=\s*\[/;
const FOOTER_LINKS_HEAD_RE = /(?:const|let|var)\s+footerLinks\s*=\s*\{/;
// One stable nav item. `icon:` is optional: sidebars carry it
// (`{ label, href, icon }`), site-/marketing-headers do not (`{ label, href }`).
const NAV_ITEM_RE =
  /\{\s*label:\s*(["'`])((?:\\[\s\S]|(?!\1)[^\\])*?)\1\s*,\s*href:\s*(["'`])((?:\\[\s\S]|(?!\3)[^\\])*?)\3\s*(?:,\s*icon:\s*([A-Za-z_$][\w$]*)\s*)?,?\s*\}/g;
const LUCIDE_IMPORT_RE = /import\s*\{[^}]*\}\s*from\s*["']lucide-react["']\s*;?/;

export interface SyncNavFromRoutePlanResult {
  files: CodeFile[];
  changedPaths: string[];
}

export function syncNavItemsFromRoutePlan(params: {
  files: CodeFile[];
  routePlan: RoutePlan | null | undefined;
  /** When true the file is left untouched (follow-up freeze). */
  isFollowUp?: boolean;
  /**
   * Scaffold whose manifest `navSurface` points out the nav file(s) to sync.
   * No scaffold or no `navSurface` → no-op.
   */
  scaffold: Pick<ScaffoldManifest, "navSurface"> | null | undefined;
}): SyncNavFromRoutePlanResult {
  const { files, routePlan, isFollowUp = false, scaffold } = params;
  if (isFollowUp) return { files, changedPaths: [] };
  if (!routePlan || routePlan.routes.length === 0) return { files, changedPaths: [] };
  const surfaces = listNavSurfaces(scaffold?.navSurface);
  if (surfaces.length === 0) return { files, changedPaths: [] };

  const changedPaths: string[] = [];
  const nextFiles = files.map((file) => {
    if (!isNavSurfacePath(file.path, surfaces)) return file;
    const next = rewriteNavFile(file.content, routePlan);
    if (!next || next === file.content) return file;
    changedPaths.push(file.path);
    return { ...file, content: next };
  });
  return linkUnlinkedPlannedPages(nextFiles, changedPaths, routePlan, surfaces);
}

/**
 * Technical pages are reached through a form, a footer notice, a login flow
 * or the shop, never as a main menu item (F14). Two lists:
 *
 *  - parts that may sit inside a compound, so `/allmanna-villkor`,
 *    `/dataskyddspolicy` and `/orderbekraftelse` count as well as `/villkor`;
 *  - words that must be whole hyphen-separated words of the slug, because
 *    they also start ordinary words: `/mitt-konto` is technical, but
 *    `/kontor`, `/om-kontoret`, `/administration`, `/kassasystem`,
 *    `/profilklader`, `/registervard` and `/research` are not.
 */
const TECHNICAL_COMPOUND_PARTS: readonly string[] = [
  "bekraftelse", "bekräftelse", "confirmation",
  "villkor", "policy", "integritet", "privacy", "dataskydd", "personuppgift",
  "logga-in", "logga-ut", "losenord", "lösenord", "password",
  "unsubscribe", "avregistrera", "avsluta-prenumeration",
  "varukorg", "checkout", "installningar", "inställningar",
];
const TECHNICAL_WHOLE_WORDS: readonly string[] = [
  "tack", "thanks", "thank-you", "404", "not-found", "500", "error",
  "terms", "cookie", "cookies", "gdpr", "legal",
  "login", "logout", "signin", "sign-in", "signout", "sign-out", "signup", "sign-up",
  "registrera", "register", "konto", "account", "min-sida", "mina-sidor",
  "profil", "profile", "admin", "dashboard", "settings",
  "cart", "kassa", "sok", "sök", "search",
];

function isTechnicalSegment(segment: string): boolean {
  const lower = segment.toLowerCase();
  const padded = `-${lower}-`;
  return (
    TECHNICAL_COMPOUND_PARTS.some((part) => lower.includes(part)) ||
    TECHNICAL_WHOLE_WORDS.some((word) => padded.includes(`-${word}-`))
  );
}

/** F14: a top-level static page a visitor should reach from the menu. */
export function isPublicInformationRoute(path: string): boolean {
  const normalized = normalizeRoutePath(path);
  if (normalized === "/" || normalized.includes("[")) return false;
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length !== 1) return false;
  if (segments[0]!.startsWith("_") || segments[0]!.startsWith("(")) return false;
  return !isTechnicalSegment(segments[0]!);
}

/**
 * Menu text for an added link: the plan's name in Swedish (common English
 * route names translated, `swedishRouteName`), else a readable text from the
 * slug (`om-oss` → «Om oss»). Never a raw slug with slashes.
 */
export function menuLabelForRoute(path: string, name: string): string {
  const trimmed = name.trim();
  if (trimmed && !trimmed.includes("/")) return swedishRouteName(trimmed);
  const slug = normalizeRoutePath(path).split("/").filter(Boolean).pop() ?? "";
  const words = slug.replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Sida";
}

function normalizeMenuText(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("sv-SE");
}

function linkUnlinkedPlannedPages(
  files: CodeFile[],
  changedPaths: string[],
  routePlan: RoutePlan,
  surfaces: readonly string[],
): SyncNavFromRoutePlanResult {
  const actualRoutes = new Set(
    extractAppRoutePathsFromFilePaths(files.map((file) => file.path.replace(/\\/g, "/"))).map(
      (path) => normalizeRoutePath(path),
    ),
  );
  const navHrefs = extractHrefsFromFiles(files).filter((href) => isNavSourceFile(href.file));
  const seen = new Set<string>();
  const candidates: Array<{ path: string; label: string }> = [];
  for (const route of routePlan.routes) {
    const path = normalizeRoutePath(route.path);
    if (seen.has(path)) continue;
    seen.add(path);
    // A link without its page file would be a dead link: never add one.
    if (!isPublicInformationRoute(path) || !actualRoutes.has(path)) continue;
    candidates.push({ path, label: menuLabelForRoute(path, route.name) });
  }
  if (candidates.length === 0) return { files, changedPaths };
  const unlinked = new Set(
    crossCheckRoutesAgainstHrefs(
      candidates.map((route) => route.path),
      navHrefs,
    ).map((route) => route.path),
  );
  const additions = candidates.filter((route) => unlinked.has(route.path));
  if (additions.length === 0) return { files, changedPaths };

  // The first surface in manifest order that the site renders and whose menu
  // array has a known form takes the links. A scaffold header the model
  // replaced with its own file is not imported anywhere: writing there would
  // hide the preflight warning while the visible header still lacks the link.
  for (const surface of surfaces) {
    const index = files.findIndex((file) => isNavSurfacePath(file.path, [surface]));
    if (index === -1) continue;
    const target = files[index]!;
    const importers = filesImporting(target.path, files);
    if (importers.length === 0) continue;
    const next = appendMenuItems(
      target.content,
      additions,
      importers.map((file) => file.content ?? ""),
    );
    if (!next) continue;
    const nextFiles = files.slice();
    nextFiles[index] = { ...target, content: next };
    const nextChanged = changedPaths.includes(target.path)
      ? changedPaths
      : [...changedPaths, target.path];
    return { files: nextFiles, changedPaths: nextChanged };
  }
  return { files, changedPaths };
}

/**
 * The other files that import `path` (alias, relative or bare module path).
 * Matched on the file name only (a known limit: two files with the same
 * name in different folders are not told apart).
 */
function filesImporting(path: string, files: readonly CodeFile[]): CodeFile[] {
  const normalized = path.replace(/\\/g, "/");
  const moduleBase = normalized.replace(/\.(?:[cm]?[jt]sx?)$/, "").split("/").pop();
  if (!moduleBase) return [];
  const escaped = moduleBase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const importRe = new RegExp(
    `(?:\\bfrom\\s*|\\bimport\\s*\\(\\s*|\\bimport\\s+)["'][^"']*\\/${escaped}(?:\\.(?:[cm]?[jt]sx?))?["']`,
  );
  return files.filter(
    (file) => file.path.replace(/\\/g, "/") !== normalized && importRe.test(file.content ?? ""),
  );
}

/**
 * One menu item in a known form: exactly a text field (`label`, `name` or
 * `title`) and `href`, both plain string literals, in either order.
 */
interface MenuItem {
  textKey: "label" | "name" | "title";
  text: string;
  href: string;
  /** `textKey` first in the source (`{ label, href }`) or `href` first. */
  textFirst: boolean;
  quote: string;
}

const MENU_ARRAY_HEAD_RE =
  /(?:^|\n)([ \t]*)(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*([^=\n]+))?=\s*\[/g;
// Groups: 1 key, 2 quote, 3 value, 4 key, 5 quote, 6 value. Plain string
// literals only; a template literal or an expression is an unknown form.
const MENU_ITEM_RE =
  /^\{\s*(label|name|title|href)\s*:\s*(["'])((?:\\.|(?!\2)[^\\\n])*)\2\s*,\s*(label|name|title|href)\s*:\s*(["'])((?:\\.|(?!\5)[^\\\n])*)\5\s*,?\s*\}$/;

function parseMenuItem(raw: string): MenuItem | null {
  const match = MENU_ITEM_RE.exec(raw.trim());
  if (!match) return null;
  const [, keyA, quote, valueA, keyB, , valueB] = match;
  if (keyA === keyB) return null;
  if (keyA === "href") {
    if (keyB === "href") return null;
    return { textKey: keyB as MenuItem["textKey"], text: valueB!, href: valueA!, textFirst: false, quote: quote! };
  }
  if (keyB !== "href") return null;
  return { textKey: keyA as MenuItem["textKey"], text: valueA!, href: valueB!, textFirst: true, quote: quote! };
}

/** Splits an array body into top-level `{ … }` items; null on anything else. */
function splitObjectItems(body: string): string[] | null {
  const items: string[] = [];
  let cursor = 0;
  const skip = (): void => {
    while (cursor < body.length && /[\s,]/.test(body[cursor]!)) cursor += 1;
  };
  skip();
  while (cursor < body.length) {
    if (body[cursor] !== "{") return null;
    const extracted = extractBalanced(body, cursor, "{", "}");
    if (!extracted) return null;
    items.push(body.slice(cursor, extracted.end + 1));
    cursor = extracted.end + 1;
    skip();
  }
  return items;
}

const NOT_A_MENU_NAME_RE = /social|share|follow|lang|locale/i;

function isInternalMenuHref(href: string): boolean {
  const trimmed = href.trim();
  return trimmed.startsWith("#") || (trimmed.startsWith("/") && !trimmed.startsWith("//"));
}

/**
 * Any `typeof <name>` in the header or a file that imports it. Strict on
 * purpose: even a prop typed `(typeof links)[number]["href"]` can reach a
 * `switch` with a `never` check or index a fixed table, and a new href then
 * fails the customer's type check. Better no link than a type error.
 */
function hasTypeofUse(name: string, contents: readonly string[]): boolean {
  const use = new RegExp(`\\btypeof\\s+${name.replace(/\$/g, "\\$")}\\b`);
  return contents.some((text) => use.test(text));
}

/**
 * The type after `]` in `] as const satisfies <type>;` or `] satisfies
 * <type>;`, read to the first `;` or line end outside brackets. Null when
 * there is no `satisfies`; an unreadable type returns the raw rest, which
 * `isWideMenuType` then refuses.
 */
function readSatisfiesType(content: string, from: number): string | null {
  const head = /^\s*(?:as\s+const\b\s*)?satisfies\s+/.exec(content.slice(from));
  if (!head) return null;
  const start = from + head[0].length;
  let depth = 0;
  for (let i = start; i < content.length; i += 1) {
    const ch = content[i]!;
    if (ch === "<" || ch === "{" || ch === "[" || ch === "(") depth += 1;
    else if (ch === ">" || ch === "}" || ch === "]" || ch === ")") depth -= 1;
    else if (depth <= 0 && (ch === ";" || ch === "\n")) return content.slice(start, i).trim();
  }
  return content.slice(start).trim();
}

/**
 * The array's declared type (annotation or `satisfies`) takes a new item
 * only when its element type says `href: string` and `<textKey>: string`
 * outright, inline or in a `type`/`interface` of the same file. A literal
 * union (`href: "/" | "/besok"`), an alias of one or anything unread is a
 * no.
 */
function isWideMenuType(typeText: string, textKey: string, content: string): boolean {
  let element = typeText.trim().replace(/;$/, "").trim();
  element = element.replace(/^readonly\s+/, "");
  const generic = /^(?:Readonly)?Array\s*<([\s\S]*)>$/.exec(element);
  if (generic) element = generic[1]!.trim();
  else if (element.endsWith("[]")) element = element.slice(0, -2).trim();
  else return false;
  let body: string | null = null;
  if (element.startsWith("{")) {
    body = element;
  } else if (/^[A-Za-z_$][\w$]*$/.test(element)) {
    const escaped = element.replace(/\$/g, "\\$");
    const decl = new RegExp(
      `(?:\\btype\\s+${escaped}\\s*=\\s*|\\binterface\\s+${escaped}\\s*)\\{`,
    ).exec(content);
    if (decl) {
      const open = decl.index + decl[0].length - 1;
      const extracted = extractBalanced(content, open, "{", "}");
      if (extracted) body = `{${extracted.body}}`;
    }
  }
  if (!body) return false;
  const isString = (key: string): boolean =>
    new RegExp(`(?:^|[{;,\\s])${key}\\??\\s*:\\s*string\\s*(?:[;,}\\n]|$)`).test(body!);
  return isString("href") && isString(textKey);
}

/**
 * F14: appends menu items to the one array the header renders as its menu.
 * Known forms: any array name used as `<name>.map(` in the file, items of
 * exactly `{ label|name|title, href }` with string literals, optionally
 * followed by `as const` or `satisfies …`, or a type annotation. The array
 * must hold at least one internal link (`/…` or `#…`) and not be named like
 * a social or language list. Types are strict: any `typeof <name>` in the
 * header or an importing file, or a declared type without an outright
 * `href: string`, leaves the array alone (`hasTypeofUse`,
 * `isWideMenuType`). The text of a route that
 * already has an item with the same text (an anchor such as `Om oss → /#om`)
 * is not added again. Any other form returns null and leaves the file as it
 * is.
 */
function appendMenuItems(
  content: string,
  additions: Array<{ path: string; label: string }>,
  /** Contents of the other files that import this one (their `typeof` uses count too). */
  importerContents: readonly string[] = [],
): string | null {
  type Candidate = {
    name: string;
    open: number;
    end: number;
    indent: string;
    items: MenuItem[];
    rawItems: string[];
    /** Annotation and/or `satisfies` type of the array, as written. */
    declaredTypes: string[];
  };
  const candidates: Candidate[] = [];
  const head = new RegExp(MENU_ARRAY_HEAD_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = head.exec(content)) !== null) {
    const name = match[2]!;
    const open = match.index + match[0].length - 1;
    if (!new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\s*\\.\\s*map\\s*\\(`).test(content)) continue;
    const extracted = extractArrayBody(content, open);
    if (!extracted) continue;
    const rawItems = splitObjectItems(extracted.body);
    if (!rawItems || rawItems.length === 0) continue;
    const items = rawItems.map(parseMenuItem);
    if (items.some((item) => item === null)) continue;
    const parsed = items as MenuItem[];
    const first = parsed[0]!;
    if (parsed.some((item) => item.textKey !== first.textKey || item.textFirst !== first.textFirst)) continue;
    const annotation = match[3]?.trim() || null;
    const satisfiesType = readSatisfiesType(content, extracted.end + 1);
    candidates.push({
      name,
      open,
      end: extracted.end,
      indent: match[1] ?? "",
      items: parsed,
      rawItems,
      declaredTypes: [annotation, satisfiesType].filter((type): type is string => Boolean(type)),
    });
  }
  // Exactly one menu array, or nothing: two candidates means we cannot tell
  // the menu from, say, a social-links list.
  if (candidates.length !== 1) return null;
  const menu = candidates[0]!;
  // A list of social links or languages is not the site menu, even when it
  // is the only array: it has no internal link, or its name says so.
  if (NOT_A_MENU_NAME_RE.test(menu.name)) return null;
  if (!menu.items.some((item) => isInternalMenuHref(item.href))) return null;
  // Types: no `typeof <name>` anywhere, and a declared element type must say
  // `href: string` outright. A plain `as const` with no `typeof` is fine:
  // its literal types are never used.
  if (hasTypeofUse(menu.name, [content, ...importerContents])) return null;
  if (menu.declaredTypes.some((type) => !isWideMenuType(type, menu.items[0]!.textKey, content))) return null;
  const existingTexts = new Set(menu.items.map((item) => normalizeMenuText(item.text)));
  const toAdd = additions.filter((route) => {
    const key = normalizeMenuText(route.label);
    if (existingTexts.has(key)) return false;
    existingTexts.add(key);
    return true;
  });
  if (toAdd.length === 0) return null;

  const first: Pick<MenuItem, "textKey" | "textFirst" | "quote"> =
    menu.items[0] ?? { textKey: "label", textFirst: true, quote: '"' };
  const q = first.quote;
  const esc = (value: string): string =>
    q === '"' ? escapeJsDoubleQuoted(value) : value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\r?\n/g, "\\n");
  const render = (route: { path: string; label: string }): string => {
    const text = `${first.textKey}: ${q}${esc(route.label)}${q}`;
    const href = `href: ${q}${esc(route.path)}${q}`;
    return `{ ${first.textFirst ? `${text}, ${href}` : `${href}, ${text}`} }`;
  };
  // Indent of the existing items, from the line of the first one.
  const body = content.slice(menu.open + 1, menu.end);
  const itemIndent = /\n([ \t]*)\{/.exec(body)?.[1] ?? `${menu.indent}  `;
  const kept = body.replace(/\s*$/, "");
  const separator = kept.trim() === "" || kept.endsWith(",") ? "" : ",";
  const added = toAdd.map((route) => `\n${itemIndent}${render(route)},`).join("");
  const closing = body.slice(kept.length);
  return (
    content.slice(0, menu.open + 1) +
    kept + separator + added + (closing.includes("\n") ? closing : `\n${menu.indent}`) +
    content.slice(menu.end)
  );
}

function isNavSurfacePath(path: string, surfaces: readonly string[]): boolean {
  const normalized = path.replace(/\\/g, "/");
  // Suffix match tolerates `src/`-rooted copies of the same component.
  return surfaces.some(
    (surface) => normalized === surface || normalized.endsWith(`/${surface}`),
  );
}

function rewriteNavFile(content: string, routePlan: RoutePlan): string | null {
  if (NAV_ITEMS_HEAD_RE.test(content)) {
    return rewriteNavItems(content, routePlan);
  }
  return rewriteFooterLinks(content, routePlan);
}

function rewriteNavItems(content: string, routePlan: RoutePlan): string | null {
  const head = NAV_ITEMS_HEAD_RE.exec(content);
  if (!head) return null;
  const openBracket = head.index + head[0].length - 1;
  const extracted = extractArrayBody(content, openBracket);
  if (!extracted) return null;
  const items = parseStableNavItems(extracted.body);
  if (!items) return null;

  const decl = head[0]!.replace(/\[$/, "");

  if (items.every((item) => item.icon !== null)) {
    // Sidebar form ({ label, href, icon }): rewrite wholly from the plan.
    const routes = routesForNav(routePlan);
    if (routes.length === 0) return null;
    const next =
      content.slice(0, head.index) + decl + renderNavItems(routes) + content.slice(extracted.end + 1);
    return syncLucideImport(
      next,
      routes.map((route) => iconForPath(route.path)),
    );
  }

  // Header form ({ label, href }): FILTER only. Drop internal page links
  // whose route the plan does not include; keep anchors, mailto:/tel:,
  // external URLs, template hrefs and planned routes verbatim. Missing links
  // to planned public pages are added afterwards (`linkUnlinkedPlannedPages`).
  const planned = new Set(
    routePlan.routes.map((route) => normalizeRoutePath(route.path)),
  );
  const kept = items.filter((item) => !isUnplannedInternalHref(item.href, planned));
  if (kept.length === items.length) return null;
  const body =
    kept.length === 0 ? "[]" : `[\n${kept.map((item) => `  ${item.raw},`).join("\n")}\n]`;
  return content.slice(0, head.index) + decl + body + content.slice(extracted.end + 1);
}

function rewriteFooterLinks(content: string, routePlan: RoutePlan): string | null {
  const head = FOOTER_LINKS_HEAD_RE.exec(content);
  if (!head) return null;
  const openBrace = head.index + head[0].length - 1;
  const extracted = extractBalanced(content, openBrace, "{", "}");
  if (!extracted) return null;
  const groups = parseFooterLinkGroups(extracted.body);
  if (!groups) return null;

  const planned = new Set(routePlan.routes.map((route) => normalizeRoutePath(route.path)));
  let changed = false;
  const nextGroups: FooterLinkGroup[] = [];
  for (const group of groups) {
    const kept = group.items.filter((item) => !isUnplannedInternalHref(item.href, planned));
    if (kept.length !== group.items.length) changed = true;
    if (kept.length === 0) {
      changed = true;
      continue;
    }
    nextGroups.push({ keyRaw: group.keyRaw, items: kept });
  }
  if (!changed) return null;

  const decl = head[0]!.replace(/\{$/, "");
  return content.slice(0, head.index) + decl + renderFooterLinks(nextGroups) + content.slice(extracted.end + 1);
}

function isUnplannedInternalHref(href: string, planned: Set<string>): boolean {
  const trimmed = href.trim();
  if (!trimmed.startsWith("/")) return false;
  // Protocol-relative URLs ("//example.com") are external, not internal
  // routes (PR #986 AI-review finding F-5d7cbff1a261).
  if (trimmed.startsWith("//")) return false;
  if (trimmed.includes("${")) return false;
  const base = trimmed.split(/[?#]/, 1)[0] || "/";
  const normalized = normalizeRoutePath(base);
  if (normalized === "/") return false;
  return !planned.has(normalized);
}

function extractArrayBody(
  source: string,
  openBracketIndex: number,
): { body: string; end: number } | null {
  return extractBalanced(source, openBracketIndex, "[", "]");
}

function extractBalanced(
  source: string,
  openIndex: number,
  openCh: string,
  closeCh: string,
): { body: string; end: number } | null {
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i]!;
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === openCh) depth += 1;
    else if (ch === closeCh) {
      depth -= 1;
      if (depth === 0) {
        return { body: source.slice(openIndex + 1, i), end: i };
      }
    }
  }
  return null;
}

interface ParsedNavItem {
  /** Verbatim matched item text (braces included, no trailing separator). */
  raw: string;
  label: string;
  href: string;
  icon: string | null;
}

/** Returns the parsed items, or null when the array is not in a stable form. */
function parseStableNavItems(body: string): ParsedNavItem[] | null {
  let cursor = 0;
  const items: ParsedNavItem[] = [];
  const re = new RegExp(NAV_ITEM_RE.source, "g");
  while (cursor < body.length && /\s/.test(body[cursor]!)) cursor += 1;

  while (cursor < body.length) {
    re.lastIndex = cursor;
    const match = re.exec(body);
    if (!match || match.index !== cursor) {
      return body.slice(cursor).trim() === "" && items.length > 0 ? items : null;
    }
    items.push({
      raw: match[0]!,
      label: match[2]!,
      href: match[4]!,
      icon: match[5] ?? null,
    });
    cursor = match.index + match[0].length;
    while (cursor < body.length && /\s/.test(body[cursor]!)) cursor += 1;
    if (body[cursor] === ",") {
      cursor += 1;
      while (cursor < body.length && /\s/.test(body[cursor]!)) cursor += 1;
    }
  }
  return items.length > 0 ? items : null;
}

interface FooterLinkGroup {
  /** Verbatim group key, quoted or identifier (`Butik` / `"Info"`). */
  keyRaw: string;
  items: ParsedNavItem[];
}

function parseFooterLinkGroups(body: string): FooterLinkGroup[] | null {
  let cursor = 0;
  const groups: FooterLinkGroup[] = [];

  const skipWs = (): void => {
    while (cursor < body.length && /\s/.test(body[cursor]!)) cursor += 1;
  };

  skipWs();
  while (cursor < body.length) {
    const ch = body[cursor]!;
    let keyRaw: string;
    if (ch === '"' || ch === "'" || ch === "`") {
      let i = cursor + 1;
      let escaped = false;
      while (i < body.length) {
        const next = body[i]!;
        if (escaped) {
          escaped = false;
          i += 1;
          continue;
        }
        if (next === "\\") {
          escaped = true;
          i += 1;
          continue;
        }
        if (next === ch) {
          i += 1;
          break;
        }
        i += 1;
      }
      keyRaw = body.slice(cursor, i);
      cursor = i;
    } else if (/[A-Za-z_$]/.test(ch)) {
      let i = cursor + 1;
      while (i < body.length && /[\w$]/.test(body[i]!)) i += 1;
      keyRaw = body.slice(cursor, i);
      cursor = i;
    } else {
      return body.slice(cursor).trim() === "" && groups.length > 0 ? groups : null;
    }

    skipWs();
    if (body[cursor] !== ":") return null;
    cursor += 1;
    skipWs();
    if (body[cursor] !== "[") return null;
    const extracted = extractBalanced(body, cursor, "[", "]");
    if (!extracted) return null;
    const items = parseStableNavItems(extracted.body);
    if (!items) return null;
    groups.push({ keyRaw, items });
    cursor = extracted.end + 1;
    skipWs();
    if (body[cursor] === ",") {
      cursor += 1;
      skipWs();
    }
  }
  return groups.length > 0 ? groups : null;
}

function renderFooterLinks(groups: FooterLinkGroup[]): string {
  if (groups.length === 0) return "{}";
  const rendered = groups.map((group) => {
    const items = group.items.map((item) => `    ${item.raw},`).join("\n");
    return `  ${group.keyRaw}: [\n${items}\n  ],`;
  });
  return `{\n${rendered.join("\n")}\n}`;
}

function routesForNav(routePlan: RoutePlan): Array<{ path: string; name: string }> {
  const seen = new Set<string>();
  const routes: Array<{ path: string; name: string }> = [];
  for (const route of routePlan.routes) {
    const path = normalizeRoutePath(route.path);
    if (path.includes("[")) continue;
    if (seen.has(path)) continue;
    seen.add(path);
    const name = route.name.trim() || path;
    routes.push({ path, name });
  }
  return routes;
}

function iconForPath(path: string): string {
  return NAV_ICON_BY_PATH[path] ?? FALLBACK_ICON;
}

function escapeJsDoubleQuoted(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\n");
}

function renderNavItems(routes: Array<{ path: string; name: string }>): string {
  const lines = routes.map((route) => {
    const icon = iconForPath(route.path);
    return `  { label: "${escapeJsDoubleQuoted(route.name)}", href: "${escapeJsDoubleQuoted(route.path)}", icon: ${icon} },`;
  });
  return `[\n${lines.join("\n")}\n]`;
}

function parseLucideSpecifier(raw: string): { rawSpec: string; localName: string } {
  const rawSpec = raw.trim();
  const aliasParts = rawSpec.split(/\s+as\s+/);
  const localName = (aliasParts[aliasParts.length - 1] ?? rawSpec).trim();
  return { rawSpec, localName };
}

function insertLucideImport(content: string, nextImport: string): string {
  // `"use client"` måste förbli första statement — en prepend före
  // direktivet gör att Next behandlar sidebaren som Server Component.
  const directive = /^\s*(?:"use client"|'use client');?\s*\r?\n/.exec(content);
  if (directive) {
    return (
      content.slice(0, directive[0].length) +
      `${nextImport}\n` +
      content.slice(directive[0].length)
    );
  }
  return `${nextImport}\n${content}`;
}

function syncLucideImport(content: string, neededIcons: string[]): string {
  // Ersätt aldrig importen rakt av: filen kan använda lucide-ikoner UTANFÖR
  // navItems (LLM lägger gärna en <LogOut /> i samma sidebar), och en
  // wholesale-ersättning droppade den importen → runtime-ReferenceError som
  // F2 inte typcheckar bort (granskningsfynd). Behåll befintliga namn som
  // fortfarande refereras i filen efter omskrivningen; släpp de som bara
  // levde i gamla navItems (t.ex. scaffoldens Users/BarChart3).
  // Alias (`LogOut as LogoutIcon`): behåll-testet körs på localName, men
  // unionen renderar rawSpec oförändrad så identifieraren inte tappas.
  const existingMatch = LUCIDE_IMPORT_RE.exec(content);
  const importStatement = existingMatch?.[0] ?? "";
  const existingSpecs = importStatement
    ? (importStatement.match(/\{([^}]*)\}/)?.[1] ?? "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .map(parseLucideSpecifier)
    : [];
  const contentWithoutImport = importStatement
    ? content.replace(importStatement, "")
    : content;
  const stillUsed = existingSpecs.filter((spec) =>
    new RegExp(
      `\\b${spec.localName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
    ).test(contentWithoutImport),
  );
  const unique = [
    ...new Set([...neededIcons, ...stillUsed.map((spec) => spec.rawSpec)]),
  ];
  const preferred = ["LayoutDashboard", "BarChart3", "Users", "Settings"];
  unique.sort((a, b) => {
    const ia = preferred.indexOf(a);
    const ib = preferred.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
  const nextImport = `import { ${unique.join(", ")} } from "lucide-react";`;
  if (LUCIDE_IMPORT_RE.test(content)) {
    return content.replace(LUCIDE_IMPORT_RE, nextImport);
  }
  return insertLucideImport(content, nextImport);
}
