/**
 * Website scraper for audit feature
 * Extracts multi-page content so the audit is not limited to a weak landing page.
 */

import type { ScrapedSiteImage, WebsiteContent } from "@/types/audit";
import { safeFetch as guardedFetch, validateSsrfTarget } from "@/lib/ssrf-guard";
import { normalizeWebsiteInputUrl } from "@/lib/website-input-url";

// Crawl settings
const MAX_PAGES = 4; // absolute ceiling: root + up to three strong internal pages

export function resolveScrapePageLimit(maxPages?: number): number {
  if (typeof maxPages === "number" && Number.isFinite(maxPages)) {
    return Math.max(1, Math.min(MAX_PAGES, Math.floor(maxPages)));
  }
  return MAX_PAGES;
}
const PRIMARY_MIN_WORDS = 160; // prefer pages with real copy, not just hero
const SECONDARY_MIN_WORDS = 80; // minimum words to include a secondary page
const MIN_AGGREGATION_WORDS = 40; // skip near-empty pages from aggregation
const AGGREGATE_WORD_LIMIT = 2000; // cap aggregated text to reduce token usage
const MAX_LINKS_TO_CONSIDER = 25; // cap to avoid crawling too broadly
const SITEMAP_URL_LIMIT = 40; // cap sitemap URLs to consider
const SITEMAP_INDEX_LIMIT = 3; // cap sitemap index fan-out

type ScrapeLogger = Pick<Console, "info" | "warn">;

type CandidateLink = {
  url: string;
  anchor?: string;
  score: number;
};

/**
 * Contact/legal signals extracted separately from body text so they are not
 * truncated by the per-page / aggregate word caps (G#67/U#43). These end up
 * prepended to the aggregated text so the audit prompt's `textPreview` can see
 * them and the model can populate `site_content.contact`.
 */
type ContactSignals = {
  emails: string[];
  phones: string[];
  socials: string[];
  orgNumbers: string[];
};

const CONTACT_CAPS = { emails: 5, phones: 3, socials: 6, orgNumbers: 3 } as const;
const CONTACT_SUMMARY_MAX_CHARS = 300;

// Social profile hosts (compared after stripping a leading `www.`).
const SOCIAL_HOSTS = [
  "facebook.com",
  "instagram.com",
  "linkedin.com",
  "twitter.com",
  "x.com",
  "youtube.com",
  "tiktok.com",
];

// ASCII-only patterns (no `\b` next to non-ASCII letters) — see unicode-regex rule.
const EMAIL_REGEX = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Swedish organisation number NNNNNN-NNNN; digit lookarounds avoid matching
// longer numeric runs (e.g. phone numbers).
const ORG_NUMBER_REGEX = /(?<!\d)\d{6}-\d{4}(?!\d)/g;

const IMAGE_EXTENSION_RE = /\.(jpe?g|png|gif|webp)(?:\?|#|$)/i;

type ParsedPage = WebsiteContent & {
  linksForFollow: CandidateLink[];
  contact: ContactSignals;
  imageCandidates: ScrapedSiteImage[];
};

function pageRichnessScore(page: ParsedPage): number {
  const topLinkScore = page.linksForFollow[0]?.score ?? 0;
  return page.wordCount + topLinkScore * 15 + page.headings.length * 8;
}

// Use dynamic import for cheerio to avoid build issues
async function getCheerio() {
  const cheerio = await import("cheerio");
  return cheerio;
}

function normalizeInputUrl(url: string): string {
  return normalizeWebsiteInputUrl(url);
}

function isLikelyHtml(contentType: string | null): boolean {
  if (!contentType) return false;
  return contentType.includes("text/html") || contentType.includes("application/xhtml+xml");
}

/**
 * Prefer the page's main content, but fall back to the full body when the
 * selected container is only an empty/thin layout shell. Shared by quick and
 * full scrape so wizard enrichment sees the same server-rendered copy.
 */
function extractBodyText($: CheerioRoot): string {
  const mainContent = $("main, article, [role='main'], .content, .main-content").first();
  let bodyText = mainContent.length > 0 ? mainContent.text() : "";
  if (!bodyText || bodyText.trim().length < 50) {
    bodyText = $("body").text();
  }
  return bodyText.replace(/\s+/g, " ").trim();
}

function absoluteUrl(href: string, base: URL): string | null {
  if (!href) return null;
  const trimmed = href.trim();

  if (!trimmed || trimmed.startsWith("javascript:")) return null;
  if (trimmed.startsWith("mailto:") || trimmed.startsWith("tel:")) return null;

  try {
    if (trimmed.startsWith("//")) {
      return `${base.protocol}${trimmed}`;
    }
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      return trimmed;
    }
    if (trimmed.startsWith("#")) {
      return null; // fragment only
    }
    return new URL(trimmed, base).toString();
  } catch {
    return null;
  }
}

function looksLikeLogo(value: string): boolean {
  return /logo|logotyp|brand|wordmark/i.test(value);
}

type CheerioRoot = ReturnType<Awaited<ReturnType<typeof getCheerio>>["load"]>;

type PageImage = ScrapedSiteImage & { larger?: string[] };

/** No network requests here. Preview a concrete size before approving any copy. */
function largerImageSources(raw: string, base: URL, width: number, srcset?: string, linked?: string): string[] {
  const src = URL.parse(raw, base);
  if (!src || src.protocol !== "https:" || src.username || src.password || !validateSsrfTarget(src).ok) return [];
  const alternatives = new Set<string>();
  const add = (value: string) => {
    const url = URL.parse(value, base);
    if (!url || url.protocol !== "https:" || url.username || url.password || url.href.length > 2048 ||
        !validateSsrfTarget(url).ok || /\.(?:svg|ico|avif)$/i.test(url.pathname)) return;
    url.hash = "";
    if (url.href !== src.href) alternatives.add(url.href);
  };
  if (linked && IMAGE_EXTENSION_RE.test(URL.parse(linked, base)?.pathname ?? "")) add(linked);
  // Standard WordPress thumbnail naming. Keep signed and off-site URLs intact.
  if (src.origin === base.origin && !src.search && src.pathname.includes("/wp-content/uploads/")) {
    add(src.href.replace(/-\d{2,5}x\d{2,5}(?=\.(?:jpe?g|png|webp)$)/i, ""));
  }
  const candidates: { url: string; size: number }[] = [];
  let declaredSize = 0;
  src.hash = "";
  for (const entry of (srcset ?? "").slice(0, 8192).split(/,\s+|(?<=[wx]),/, 32)) {
    const match = /^(\S+)\s+(\d{1,5}(?:\.\d{1,2})?)(w|x)$/.exec(entry.trim());
    if (!match) continue;
    const density = match[3] === "x";
    const size = Number(match[2]) * (density ? width || 1 : 1);
    const url = URL.parse(match[1]!, base);
    if (!url) continue;
    url.hash = "";
    if (url.href === src.href) declaredSize = Math.max(declaredSize, size);
    else if (!density || Number(match[2]) > 1) candidates.push({ url: url.href, size });
  }
  // HTML width is a layout hint. An explicit descriptor for src takes precedence.
  for (const { url, size } of candidates.sort((a, b) => b.size - a.size)) {
    if (size > (declaredSize || width)) add(url);
  }
  return [...alternatives].slice(0, 3);
}

function extractSiteImages(
  $: CheerioRoot,
  baseUrl: URL,
  options?: { allowExtensionless: boolean; faviconAsLogo?: boolean },
): PageImage[] {
  const seen = new Map<string, PageImage>();
  const collected: PageImage[] = [];

  const push = (raw: string | undefined, alt: string | undefined, kind: ScrapedSiteImage["kind"], larger?: string[]) => {
    const abs = raw ? absoluteUrl(raw, baseUrl) : null;
    if (!abs) return;
    let candidate = abs;
    if (options?.allowExtensionless) {
      const parsed = URL.parse(abs);
      if (!parsed || parsed.username || parsed.password || !validateSsrfTarget(parsed).ok) return;
      parsed.hash = "";
      candidate = parsed.href;
    } else if (!IMAGE_EXTENSION_RE.test(abs)) {
      return;
    }
    const existing = seen.get(candidate);
    if (existing) {
      if (larger?.length) existing.larger = [...new Set([...(existing.larger ?? []), ...larger])].slice(0, 3);
      if (options?.allowExtensionless && !existing.alt && alt?.trim()) existing.alt = alt.trim();
      return;
    }
    const image: PageImage = {
      url: candidate,
      ...(larger?.length ? { larger } : {}),
      ...(alt?.trim() ? { alt: alt.trim() } : {}),
      kind,
    };
    seen.set(candidate, image);
    collected.push(image);
  };

  push(
    $('meta[property="og:image"]').attr("content") || $('meta[name="og:image"]').attr("content"),
    $('meta[property="og:image:alt"]').attr("content"),
    "og",
  );

  const logoEl = $("img").toArray().find((el) => {
    const node = $(el);
    return looksLikeLogo(
      [node.attr("alt"), node.attr("src"), node.attr("class"), node.attr("id")].filter(Boolean).join(" "),
    );
  });
  if (logoEl) {
    const node = $(logoEl);
    push(node.attr("src"), node.attr("alt"), "logo");
  } else if (options?.faviconAsLogo === false) {
    push($('link[rel="icon"][type^="image/"]').attr("href"), undefined, "content");
  } else {
    push($('link[rel="icon"][type^="image/"]').attr("href"), "logo", "logo");
  }

  $("img").each((_, el) => {
    const node = $(el);
    const src = (options?.allowExtensionless ? node.attr("data-src") : undefined) || node.attr("src");
    const alt = node.attr("alt");
    if (!src) return;
    if (looksLikeLogo([alt, src, node.attr("class"), node.attr("id")].filter(Boolean).join(" "))) {
      return;
    }
    let larger: string[] | undefined;
    if (options?.allowExtensionless && collected.length < 20) {
      const sets = [node.attr("data-srcset") || node.attr("srcset")];
      node.parent("picture").children("source").slice(0, 4).each((_, source) => {
        sets.push($(source).attr("data-srcset") || $(source).attr("srcset"));
      });
      larger = largerImageSources(src, baseUrl, Number(node.attr("width")) || 0,
        sets.filter(Boolean).join(", "), node.closest("a").attr("href"));
    }
    push(src, alt, "content", larger);
  });

  return collected;
}

export async function collectSiteImagesFromHtml(
  html: string,
  url: string,
): Promise<ScrapedSiteImage[]> {
  const cheerio = await getCheerio();
  const $ = cheerio.load(html);
  return extractSiteImages($, new URL(url));
}

function mergeSiteImages(pages: ParsedPage[]): ScrapedSiteImage[] {
  const seen = new Set<string>();
  const og: ScrapedSiteImage[] = [];
  const logos: ScrapedSiteImage[] = [];
  const content: ScrapedSiteImage[] = [];
  for (const page of pages) {
    for (const image of page.imageCandidates ?? []) {
      if (seen.has(image.url)) continue;
      seen.add(image.url);
      if (image.kind === "og") og.push(image);
      else if (image.kind === "logo") logos.push(image);
      else content.push(image);
    }
  }
  return [...og.slice(0, 1), ...logos.slice(0, 1), ...content.slice(0, 3)];
}

function scoreLink(url: string, anchor?: string): number {
  const value = `${url} ${anchor || ""}`.toLowerCase();
  let score = 0;

  // Prefer core navigation/overview pages
  if (value.includes("om oss") || value.includes("about")) score += 6;
  if (value.includes("tjänster") || value.includes("services")) score += 5;
  if (value.includes("produkter") || value.includes("product")) score += 4;
  if (value.includes("portfolio") || value.includes("case") || value.includes("work")) score += 3;
  if (value.includes("blog") || value.includes("nyheter")) score += 2;
  if (value.includes("home") || value.includes("hem") || value.includes("start")) score += 2;
  if (value.includes("kontakt") || value.includes("contact")) score += 1;

  // Penalize low-value/legal-only links
  if (
    value.includes("policy") ||
    value.includes("cookie") ||
    value.includes("privacy") ||
    value.includes("integritet") ||
    value.includes("terms")
  ) {
    score -= 4;
  }
  if (value.includes("login") || value.includes("logga in") || value.includes("signup")) {
    score -= 3;
  }

  // Slight boost for short, clean paths
  const pathSegments = url.split("/").filter(Boolean);
  if (pathSegments.length <= 2) score += 1;

  return score;
}

function dedupeLinks(links: CandidateLink[]): CandidateLink[] {
  const seen = new Set<string>();
  const result: CandidateLink[] = [];

  for (const link of links) {
    if (seen.has(link.url)) continue;
    seen.add(link.url);
    result.push(link);
  }

  return result;
}

function dedupeStrings(values: string[], cap: number, caseInsensitive = false): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const value = raw.trim();
    if (!value) continue;
    const key = caseInsensitive ? value.toLowerCase() : value;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * Extract contact/legal signals (e-mail, phone, social profiles, Swedish org.nr)
 * from a page's raw HTML. Pure and side-effect free so it can be unit-tested with
 * static HTML. Loads its own cheerio instance (mirrors `tryWordPressFallback`).
 */
export async function extractContactSignals(
  html: string,
  baseUrlHint?: string,
): Promise<ContactSignals> {
  const empty: ContactSignals = { emails: [], phones: [], socials: [], orgNumbers: [] };
  if (!html) return empty;

  let $: ReturnType<Awaited<ReturnType<typeof getCheerio>>["load"]>;
  try {
    const cheerio = await getCheerio();
    $ = cheerio.load(html);
  } catch {
    return empty;
  }

  let base: URL | null = null;
  if (baseUrlHint) {
    try {
      base = new URL(baseUrlHint);
    } catch {
      base = null;
    }
  }

  const emails: string[] = [];
  const phones: string[] = [];
  const socials: string[] = [];

  // Explicit mailto:/tel: links are the most reliable signal.
  $('a[href^="mailto:"]').each((_, el) => {
    const href = $(el).attr("href") || "";
    const value = href.slice("mailto:".length).split("?")[0].trim();
    if (value) emails.push(value);
  });
  $('a[href^="tel:"]').each((_, el) => {
    const href = $(el).attr("href") || "";
    const value = href.slice("tel:".length).split("?")[0].trim();
    if (value) phones.push(value);
  });

  // Social profile links.
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    const abs = base ? absoluteUrl(href, base) : null;
    const candidate = abs || (href.startsWith("http://") || href.startsWith("https://") ? href : null);
    if (!candidate) return;
    try {
      const host = new URL(candidate).hostname.toLowerCase().replace(/^www\./, "");
      if (SOCIAL_HOSTS.some((s) => host === s || host.endsWith(`.${s}`))) {
        socials.push(candidate);
      }
    } catch {
      // ignore malformed URLs
    }
  });

  // Scan visible text for inline e-mails and org numbers.
  $("script, style, noscript").remove();
  const text = ($("body").length ? $("body").text() : $.root().text()).replace(/\s+/g, " ");

  const emailMatches = text.match(EMAIL_REGEX);
  if (emailMatches) emails.push(...emailMatches);

  const orgMatches = text.match(ORG_NUMBER_REGEX);
  const orgNumbers = orgMatches ? [...orgMatches] : [];

  return {
    emails: dedupeStrings(emails, CONTACT_CAPS.emails, true),
    phones: dedupeStrings(phones, CONTACT_CAPS.phones),
    socials: dedupeStrings(socials, CONTACT_CAPS.socials, true),
    orgNumbers: dedupeStrings(orgNumbers, CONTACT_CAPS.orgNumbers),
  };
}

/** Merge + dedupe contact signals collected across multiple pages. */
export function mergeContactSignals(list: ContactSignals[]): ContactSignals {
  const emails: string[] = [];
  const phones: string[] = [];
  const socials: string[] = [];
  const orgNumbers: string[] = [];
  for (const item of list) {
    if (!item) continue;
    emails.push(...item.emails);
    phones.push(...item.phones);
    socials.push(...item.socials);
    orgNumbers.push(...item.orgNumbers);
  }
  return {
    emails: dedupeStrings(emails, CONTACT_CAPS.emails, true),
    phones: dedupeStrings(phones, CONTACT_CAPS.phones),
    socials: dedupeStrings(socials, CONTACT_CAPS.socials, true),
    orgNumbers: dedupeStrings(orgNumbers, CONTACT_CAPS.orgNumbers),
  };
}

/**
 * Render a compact, labelled contact/legal block. Returns "" when there is
 * nothing to show. Hard-capped so it cannot eat the whole 800-char preview.
 */
export function formatContactSummary(signals: ContactSignals): string {
  const parts: string[] = [];
  if (signals.emails.length) parts.push(`E-post: ${signals.emails.join(", ")}`);
  if (signals.phones.length) parts.push(`Telefon: ${signals.phones.join(", ")}`);
  if (signals.orgNumbers.length) parts.push(`Org.nr: ${signals.orgNumbers.join(", ")}`);
  if (signals.socials.length) parts.push(`Sociala: ${signals.socials.join(", ")}`);
  if (parts.length === 0) return "";
  let summary = `KONTAKT & JURIDIK: ${parts.join(". ")}.`;
  if (summary.length > CONTACT_SUMMARY_MAX_CHARS) {
    summary = summary.slice(0, CONTACT_SUMMARY_MAX_CHARS).trimEnd();
  }
  return summary;
}

/**
 * Prepend the contact summary words before the body words, then cap to `limit`.
 * Prepending guarantees the contact/legal block survives the aggregate word cap
 * (G#67/U#43) instead of being dropped from the tail of the body.
 */
export function assembleAggregatedWords(
  contactSummary: string,
  bodyWords: string[],
  limit: number,
): string[] {
  const contactWords = contactSummary ? contactSummary.split(" ").filter(Boolean) : [];
  return [...contactWords, ...bodyWords].slice(0, limit);
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  headers?: Record<string, string>,
): Promise<Response> {
  const check = validateSsrfTarget(new URL(url));
  if (!check.ok) {
    throw new Error(`Blockerad URL: ${check.reason}`);
  }
  return guardedFetch(url, {
    timeoutMs,
    headers: headers || undefined,
  });
}

function extractSitemapLocs(xml: string): string[] {
  const locs: string[] = [];
  const regex = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml))) {
    const value = match[1]?.trim();
    if (value) locs.push(value);
  }
  return locs;
}

async function fetchSitemapUrls(origin: string): Promise<string[]> {
  const sitemapUrl = `${origin.replace(/\/$/, "")}/sitemap.xml`;
  try {
    const res = await fetchWithTimeout(sitemapUrl, 8000, {
      Accept: "application/xml,text/xml,*/*;q=0.8",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
    });
    if (!res.ok) return [];
    const xml = await res.text();
    if (!xml || xml.length < 20) return [];

    const locs = extractSitemapLocs(xml);
    if (locs.length === 0) return [];

    // If this is a sitemap index, fetch a few child sitemaps and merge URLs.
    const isIndex = /<sitemapindex\b/i.test(xml);
    if (isIndex) {
      const childSitemaps = locs.slice(0, SITEMAP_INDEX_LIMIT);
      const childUrls: string[] = [];
      for (const child of childSitemaps) {
        try {
          const childRes = await fetchWithTimeout(child, 8000, {
            Accept: "application/xml,text/xml,*/*;q=0.8",
          });
          if (!childRes.ok) continue;
          const childXml = await childRes.text();
          childUrls.push(...extractSitemapLocs(childXml));
        } catch {
          // ignore individual sitemap failures
        }
      }
      return childUrls;
    }

    // Regular sitemap: locs are the URLs.
    return locs;
  } catch {
    return [];
  }
}

function isLikelyWordPressHtml(html: string): boolean {
  return (
    /wp-content|wp-includes|\/wp-json\//i.test(html) ||
    /<meta[^>]+name=["']generator["'][^>]+wordpress/i.test(html)
  );
}

async function tryWordPressFallback(
  html: string,
  url: string,
  logger: ScrapeLogger = console,
): Promise<{ text: string; headings: string[]; source: string } | null> {
  // Avoid WP fallback if the page doesn't look like WordPress.
  if (!isLikelyWordPressHtml(html)) {
    return null;
  }

  const cheerio = await getCheerio();
  const $ = cheerio.load(html);
  const baseUrl = new URL(url);

  const candidates: string[] = [];

  const addCandidate = (href: string | null | undefined) => {
    if (!href) return;
    const abs = absoluteUrl(href, baseUrl);
    if (!abs) return;
    if (!abs.includes("/wp-json/")) return;
    candidates.push(abs);
  };

  // WordPress exposes JSON entry points we can reuse when HTML is JS-gated
  addCandidate($('link[rel="alternate"][type="application/json"]').attr("href"));
  const shortlinkHref = $('link[rel="shortlink"]').attr("href");
  if (shortlinkHref) {
    try {
      const shortUrl = new URL(absoluteUrl(shortlinkHref, baseUrl) ?? shortlinkHref);
      const id = shortUrl.searchParams.get("p");
      if (id) {
        candidates.push(`${shortUrl.origin}/wp-json/wp/v2/posts/${id}`);
      }
    } catch {
      // ignore invalid shortlink
    }
  }

  const canonicalHref = $('link[rel="canonical"]').attr("href") || url;
  try {
    const canonicalUrl = new URL(absoluteUrl(canonicalHref, baseUrl) ?? canonicalHref);
    const pathSegments = canonicalUrl.pathname.split("/").filter(Boolean);
    const slug = pathSegments[pathSegments.length - 1];
    const apiBase = `${canonicalUrl.protocol}//${canonicalUrl.host}`;
    if (slug) {
      candidates.push(`${apiBase}/wp-json/wp/v2/posts?slug=${slug}`);
      candidates.push(`${apiBase}/wp-json/wp/v2/pages?slug=${slug}`);
    }
  } catch {
    // ignore invalid canonical
  }

  // HTML hints cannot authorize another origin to supply this site's text.
  const uniqueCandidates = Array.from(new Set(candidates)).filter(
    (candidate) => new URL(candidate).origin === baseUrl.origin,
  );

  for (const candidate of uniqueCandidates) {
    try {
      const wpCheck = validateSsrfTarget(new URL(candidate));
      if (!wpCheck.ok) continue;
      const response = await guardedFetch(candidate, {
        headers: { Accept: "application/json" },
        timeoutMs: 10_000,
      });
      // safeFetch follows redirects: bind the resulting content as well.
      if (!response.ok || new URL(response.url).origin !== baseUrl.origin) continue;

      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        // Not a JSON API response (likely not WP) - skip silently
        continue;
      }

      const json = await response.json();
      const node = Array.isArray(json) ? json[0] : json;
      const contentHtml: string | undefined = node?.content?.rendered || node?.excerpt?.rendered;
      if (!contentHtml || typeof contentHtml !== "string") continue;

      const wp$ = cheerio.load(contentHtml);
      const text = wp$.text().replace(/\s+/g, " ").trim();
      const words = text.split(" ").filter((word) => word.trim().length > 0);
      if (words.length < 30) continue; // still too thin to be useful

      const headings: string[] = [];
      wp$("h1, h2, h3").each((_, el) => {
        const text = wp$(el).text().trim();
        if (text && headings.length < 25) headings.push(text);
      });

      return { text, headings, source: candidate };
    } catch (error) {
      logger.warn(
        `[WebScraper] WP fallback failed for ${candidate}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
  }

  return null;
}

async function fetchPage(url: string, maxBodyBytes?: number, signal?: AbortSignal): Promise<{
  html: string;
  finalUrl: string;
  responseTime: number;
}> {
  const urlObj = new URL(url);
  const check = validateSsrfTarget(urlObj);
  if (!check.ok) {
    throw new Error(`Blockerad URL: ${check.reason}`);
  }

  const start = Date.now();
  let response: Response;

  try {
    response = await guardedFetch(url, {
      timeoutMs: 15_000,
      signal,
      maxBodyBytes,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "sv-SE,sv;q=0.9,en-US;q=0.8,en;q=0.7",
        "Accept-Encoding": "gzip, deflate, br",
        "Cache-Control": "no-cache",
        Pragma: "no-cache",
        Referer: `${urlObj.protocol}//${urlObj.host}/`,
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "none",
        "Sec-Fetch-User": "?1",
        "Upgrade-Insecure-Requests": "1",
      },
    });
  } catch (fetchError) {
    if (fetchError instanceof Error) {
      if (fetchError.name === "AbortError") {
        throw new Error("Timeout: Hemsidan svarade inte inom 15 sekunder");
      }
      const errorMessage = fetchError.message || "";
      const cause = fetchError.cause as { code?: string; message?: string } | undefined;
      const causeMessage = cause?.message || "";
      const causeCode = cause?.code || "";
      if (
        errorMessage.includes("ConnectTimeout") ||
        errorMessage.includes("Connect Timeout") ||
        errorMessage.includes("ETIMEDOUT") ||
        causeMessage.includes("ConnectTimeout") ||
        causeMessage.includes("Connect Timeout") ||
        causeCode === "UND_ERR_CONNECT_TIMEOUT" ||
        causeCode === "ETIMEDOUT"
      ) {
        throw new Error(
          `Timeout: Kunde inte ansluta till ${urlObj.hostname}. ` +
            `Servern svarade inte på anslutningsförsöket. ` +
            `Detta kan bero på att sidan är nere, har brandvägg som blockerar, eller har nätverksproblem. ` +
            `Försök igen om en stund eller kontrollera att URL:en är korrekt.`,
        );
      }
      if (errorMessage.includes("ENOTFOUND") || causeMessage.includes("ENOTFOUND")) {
        throw new Error(
          `DNS-fel: Kunde inte hitta domänen ${urlObj.hostname}. ` +
            `Kontrollera att URL:en är korrekt stavad.`,
        );
      }
      if (errorMessage.includes("ECONNREFUSED") || causeMessage.includes("ECONNREFUSED")) {
        throw new Error(
          `Anslutning nekad: Servern ${urlObj.hostname} avvisade anslutningen. ` +
            `Sidan kan vara nere eller ha problem.`,
        );
      }
    }
    throw fetchError;
  }

  if (!response.ok) {
    const status = response.status;
    if (status === 403) {
      throw new Error(
        `403 Forbidden: ${urlObj.hostname} blockerar automatiska requests. ` +
          `Många stora webbplatser (t.ex. IKEA, Amazon, etc.) använder Cloudflare eller liknande bot-skydd som förhindrar automatisk scraping. ` +
          `Tyvärr kan vi inte kringgå dessa säkerhetsåtgärder. ` +
          `Försök med en annan webbplats eller kontakta webbplatsens ägare om du behöver analysera deras sida.`,
      );
    }
    if (status === 401) {
      throw new Error(
        `401 Unauthorized: Webbplatsen kräver autentisering för att komma åt innehållet.`,
      );
    }
    if (status === 404) {
      throw new Error(`404 Not Found: Sidan kunde inte hittas på den angivna URL:en.`);
    }
    if (status >= 500) {
      throw new Error(
        `Serverfel (${status}): Webbplatsens server svarar inte korrekt. Försök igen senare.`,
      );
    }
    throw new Error(`HTTP-fel: ${status} ${response.statusText}`);
  }

  const contentType = response.headers.get("content-type");
  if (!isLikelyHtml(contentType)) {
    throw new Error("Hittade inget HTML-innehåll att analysera");
  }

  const html = await response.text();
  const responseTime = Date.now() - start;

  return {
    html,
    finalUrl: response.url || url,
    responseTime,
  };
}

async function parsePage(html: string, url: string, responseTime: number, logger: ScrapeLogger = console): Promise<ParsedPage> {
  const cheerio = await getCheerio();
  const $ = cheerio.load(html);
  const baseUrl = new URL(url);

  const scriptCountBeforeCleanup = $("script").length;

  // Remove noise
  $("script, style, noscript").remove();

  // Extract core fields
  const title = $("title").text().trim() || "Ingen titel";
  const description =
    $('meta[name="description"]').attr("content") ||
    $('meta[property="og:description"]').attr("content") ||
    "";

  let headings: string[] = [];
  $("h1, h2, h3").each((_, el) => {
    const text = $(el).text().trim();
    if (text && headings.length < 25) headings.push(text);
  });

  // Extract text from body, preferring real main content over navigation.
  let bodyText = extractBodyText($);

  // Split into words and filter out empty strings
  let words = bodyText.split(" ").filter((word) => word.trim().length > 0);
  let limitedText = words.slice(0, 1500).join(" ");
  let wordCount = words.length;

  // Log warning if very little content found (might be JS-rendered)
  if (wordCount < 10) {
    logger.warn(
      `[WebScraper] Very little text found (${wordCount} words) for ${url}. ` +
        `This might be a JavaScript-rendered page. Found ${scriptCountBeforeCleanup} script tags. ` +
        `Body text length: ${bodyText.length} chars.`,
    );
  }

  // Fallback for JS/Cloudflare gated WordPress pages
  if (wordCount < SECONDARY_MIN_WORDS) {
    const wpFallback = await tryWordPressFallback(html, url, logger);
    if (wpFallback) {
      const fallbackWords = wpFallback.text.split(" ").filter((word) => word.trim().length > 0);
      if (fallbackWords.length > wordCount) {
        words = fallbackWords;
        wordCount = fallbackWords.length;
        limitedText = fallbackWords.slice(0, 1500).join(" ");
        headings = Array.from(new Set([...headings, ...wpFallback.headings].filter(Boolean))).slice(
          0,
          25,
        );
        bodyText = wpFallback.text;
        logger.info(
          `[WebScraper] Used WordPress JSON fallback for ${url} (${wordCount} words) from ${wpFallback.source}`,
        );
      }
    }
  }

  let internalLinks = 0;
  let externalLinks = 0;
  const images = $("img").length;
  const imageCandidates = extractSiteImages($, new URL(url));

  const linksForFollow: CandidateLink[] = [];

  // Canonical/OG URLs are strong candidates
  const canonicalHref = $('link[rel="canonical"]').attr("href");
  const ogHref = $('meta[property="og:url"]').attr("content");

  [canonicalHref, ogHref].forEach((href) => {
    if (!href) return;
    const abs = absoluteUrl(href, baseUrl);
    if (!abs) return;
    try {
      const u = new URL(abs);
      if (!isSameSiteHost(u.hostname, baseUrl.hostname)) return;
      linksForFollow.push({
        url: u.toString(),
        anchor: "canonical",
        score: 10,
      });
    } catch {
      // Ignore invalid canonical
    }
  });

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    const anchor = $(el).text().trim();
    if (!href) return;

    const abs = absoluteUrl(href, baseUrl);
    if (!abs) return;

    try {
      const linkUrl = new URL(abs);
      if (isSameSiteHost(linkUrl.hostname, baseUrl.hostname)) {
        internalLinks++;
        const scored: CandidateLink = {
          url: linkUrl.toString(),
          anchor,
          score: scoreLink(linkUrl.pathname, anchor),
        };
        linksForFollow.push(scored);
      } else {
        externalLinks++;
      }
    } catch {
      // Skip invalid URLs
    }
  });

  const meta = {
    keywords: $('meta[name="keywords"]').attr("content"),
    author: $('meta[name="author"]').attr("content"),
    viewport: $('meta[name="viewport"]').attr("content"),
    robots: $('meta[name="robots"]').attr("content"),
  };

  const textPreview = limitedText.substring(0, 800) + (limitedText.length > 800 ? "..." : "");

  // Extract contact/legal separately from the body so the word caps don't drop it.
  const contact = await extractContactSignals(html, url);

  return {
    url,
    title,
    description,
    headings: headings.slice(0, 20),
    text: limitedText,
    images,
    links: {
      internal: internalLinks,
      external: externalLinks,
    },
    meta,
    hasSSL: url.startsWith("https://"),
    responseTime,
    wordCount,
    textPreview,
    linksForFollow: dedupeLinks(linksForFollow).sort((a, b) => b.score - a.score),
    contact,
    imageCandidates,
  };
}

/** Public contact candidates only. Keep the footer, skip query strings, link bodies and tracking data. */
function sourceContact($: ReturnType<Awaited<ReturnType<typeof getCheerio>>["load"]>) {
  const contact: { email?: string; phone?: string } = {};
  const email = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
  $("a[href]").each((_, el) => {
    const href = ($(el).attr("href") ?? "").trim().split(/[?#]/, 1)[0];
    if (/^mailto:/i.test(href) && !contact.email) {
      const value = href.slice(7).trim();
      if (value.length <= 254 && email.test(value)) contact.email = value;
    }
    if (/^tel:/i.test(href) && !contact.phone) {
      const value = href.slice(4).replace(/[\s().-]/g, "");
      if (/^\+?\d{6,15}$/.test(value)) contact.phone = value;
    }
    if (contact.email && contact.phone) return false;
  });
  if (!contact.email) {
    // Text from neighbouring elements must never become part of the address.
    $("body, body *").each((_, element) => {
      for (const node of element.children) {
        if (node.type !== "text" || !node.data.includes("@")) continue;
        const value = node.data.split(/[\s,;:<>()\[\]"“”]+/u)
          .filter((word) => word.length <= 256)
          .map((word) => word.replace(/[.!?]+$/, ""))
          .find((word) => word.length <= 254 && email.test(word));
        if (value) {
          contact.email = value;
          return false;
        }
      }
    });
  }
  return contact.email || contact.phone ? contact : undefined;
}

/** Read only the supplied document. The audit's link and CMS fallbacks stay out of this path. */
export async function readPublicSourcePage(url: string, signal?: AbortSignal): Promise<import("@/lib/openclaw/source-page").PublicSourcePage> {
  const page = await fetchPage(url, 1_500_000, signal);
  const cheerio = await getCheerio();
  const $ = cheerio.load(page.html);
  $("script, style, noscript, template, [hidden]").remove();
  // The logo usually sits in the header's <nav>: collect pictures before the
  // navigation and footer leave the text passages. A favicon is no logo.
  const images = extractSiteImages($, new URL(page.finalUrl), { allowExtensionless: true, faviconAsLogo: false });
  const contact = sourceContact($);
  $("nav, footer").remove();
  const main = $("main, article, [role='main']").first();
  const body = main.length ? main : $("body");
  const passages = new Set<string>();
  body.find("h1, h2, h3, p, li, blockquote, figcaption").each((_, element) => {
    if (passages.size >= 30) return false;
    const text = $(element).text().replace(/\s+/g, " ").trim().slice(0, 900);
    if (text) passages.add(text);
  });
  if (passages.size === 0) {
    const text = body.text().replace(/\s+/g, " ").trim().slice(0, 900);
    if (text) passages.add(text);
  }

  return {
    url: page.finalUrl,
    title: $("title").text().trim().slice(0, 150),
    passages: [...passages],
    ...(contact && { contact }),
    images: images
      .filter((image) => image.url.length <= 2_048)
      .slice(0, 20)
      .map(({ url, alt, kind, larger }) => ({
        url, alt: alt?.slice(0, 160), ...(kind === "logo" && { kind }), ...(larger?.length && { larger }),
      })),
  };
}

async function fetchAndParse(targetUrl: string, logger: ScrapeLogger = console): Promise<ParsedPage> {
  const page = await fetchPage(targetUrl);
  return parsePage(page.html, page.finalUrl, page.responseTime, logger);
}

async function tryFetchPage(targetUrl: string, logger: ScrapeLogger = console): Promise<ParsedPage | null> {
  try {
    return await fetchAndParse(targetUrl, logger);
  } catch (error) {
    logger.warn(
      `[webscraper] Skipping ${targetUrl}: ${error instanceof Error ? error.message : "okänt fel"}`,
    );
    return null;
  }
}

/**
 * Quick scrape: fetches only the root page and extracts title, description,
 * headings, and a text summary. Typically completes in 1-2 seconds.
 * Used by the wizard for immediate feedback before the full deep scrape runs.
 */
export async function quickScrapeWebsite(url: string): Promise<{
  title: string;
  description: string;
  headings: string[];
  wordCount: number;
  hasImages: boolean;
  textSummary: string;
}> {
  const normalizedUrl = normalizeInputUrl(url);
  if (!normalizedUrl) throw new Error("URL måste anges");

  const res = await fetchWithTimeout(normalizedUrl, 10000, {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  const cheerio = await getCheerio();
  const $ = cheerio.load(html);

  $("script, style, noscript").remove();

  const title = $("title").text().trim() || "Ingen titel";
  const description =
    $('meta[name="description"]').attr("content") ||
    $('meta[property="og:description"]').attr("content") ||
    "";
  const headings: string[] = [];
  $("h1, h2, h3").each((_, el) => {
    const text = $(el).text().trim();
    if (text && headings.length < 15) headings.push(text);
  });
  const bodyText = extractBodyText($);
  const words = bodyText.split(" ").filter((w) => w.length > 0);
  const hasImages = $("img").length > 0;

  return {
    title,
    description: description.trim(),
    headings,
    wordCount: words.length,
    hasImages,
    textSummary: words.slice(0, 200).join(" "),
  };
}

/**
 * Scrape website content for audit analysis.
 * Tries to pick a meaningful entry page and pulls a few internal pages for context.
 */
export async function scrapeWebsite(
  url: string,
  options?: { maxPages?: number; logger?: ScrapeLogger },
): Promise<WebsiteContent> {
  const logger = options?.logger ?? console;
  const pageLimit = resolveScrapePageLimit(options?.maxPages);
  const normalizedUrl = normalizeInputUrl(url);
  if (!normalizedUrl) {
    throw new Error("URL måste anges");
  }

  const visited = new Set<string>();
  const enqueued = new Set<string>();
  const pages: ParsedPage[] = [];
  const candidateQueue: CandidateLink[] = [];

  const enqueueCandidates = (parsed: ParsedPage) => {
    for (const candidate of parsed.linksForFollow.slice(0, MAX_LINKS_TO_CONSIDER)) {
      if (visited.has(candidate.url) || enqueued.has(candidate.url)) continue;
      enqueued.add(candidate.url);
      candidateQueue.push(candidate);
    }
    candidateQueue.sort((a, b) => b.score - a.score);
  };

  const firstPage = await fetchAndParse(normalizedUrl, logger);
  pages.push(firstPage);
  visited.add(firstPage.url);
  enqueueCandidates(firstPage);

  // Smart fallback: if the entry page is JS-rendered / thin, try sitemap.xml to find richer pages.
  if (firstPage.wordCount < SECONDARY_MIN_WORDS) {
    try {
      const origin = new URL(firstPage.url).origin;
      const sitemapUrls = await fetchSitemapUrls(origin);
      if (sitemapUrls.length > 0) {
        const baseHost = new URL(firstPage.url).hostname;
        const scored = sitemapUrls
          .map((u) => {
            try {
              const parsed = new URL(u);
              if (!isSameSiteHost(parsed.hostname, baseHost)) return null;
              return {
                url: parsed.toString(),
                score: scoreLink(parsed.pathname),
              } as CandidateLink;
            } catch {
              return null;
            }
          })
          .filter(Boolean) as CandidateLink[];

        // Sort and enqueue top candidates
        scored
          .sort((a, b) => b.score - a.score)
          .slice(0, SITEMAP_URL_LIMIT)
          .forEach((candidate) => {
            if (visited.has(candidate.url) || enqueued.has(candidate.url)) return;
            enqueued.add(candidate.url);
            candidateQueue.push(candidate);
          });

        if (scored.length > 0) {
          candidateQueue.sort((a, b) => b.score - a.score);
          logger.info(
            `[WebScraper] Sitemap fallback: queued ${Math.min(
              scored.length,
              SITEMAP_URL_LIMIT,
            )} URL(s) from sitemap.xml`,
          );
        }
      }
    } catch {
      // ignore sitemap failures
    }
  }

  // Crawl top-scoring internal links until we reach the cap or run out of good candidates
  while (candidateQueue.length > 0 && pages.length < pageLimit) {
    const candidate = candidateQueue.shift();
    if (!candidate || visited.has(candidate.url)) continue;

    // Mark the candidate URL as visited immediately to avoid refetching the original
    // URL even if it redirects to another location.
    visited.add(candidate.url);

    const parsed = await tryFetchPage(candidate.url, logger);
    if (!parsed) continue;

    // Also mark the final resolved URL to prevent duplicates after redirects.
    visited.add(parsed.url);

    const isRichEnough = parsed.wordCount >= SECONDARY_MIN_WORDS;
    const isUsableFallback = parsed.wordCount >= MIN_AGGREGATION_WORDS;
    if (isRichEnough || isUsableFallback) {
      pages.push(parsed);
    }

    // Even thin nav pages can point to richer content, so we still enqueue their links
    enqueueCandidates(parsed);
  }

  // Choose the richest page as primary (prefers real content over hero-only landers)
  const rankedByRichness = [...pages].sort((a, b) => pageRichnessScore(b) - pageRichnessScore(a));
  const primaryPage =
    rankedByRichness.find((p) => p.wordCount >= PRIMARY_MIN_WORDS) || rankedByRichness[0];

  // Aggregate content across pages
  const aggregationCandidates = pages.filter((p) => p.wordCount >= MIN_AGGREGATION_WORDS);

  const pagesForAggregation: ParsedPage[] = [];
  const addForAggregation = (p: ParsedPage) => {
    if (pagesForAggregation.length >= pageLimit) return;
    if (pagesForAggregation.some((x) => x.url === p.url)) return;
    pagesForAggregation.push(p);
  };

  // Always include primary page for consistency between metadata and content
  addForAggregation(primaryPage);

  const aggregationSource = aggregationCandidates.length > 0 ? aggregationCandidates : pages;
  for (const page of aggregationSource) {
    if (pagesForAggregation.length >= pageLimit) break;
    addForAggregation(page);
  }

  const allHeadings = Array.from(
    new Set(pagesForAggregation.flatMap((p) => p.headings).filter(Boolean)),
  ).slice(0, 20);

  // Prepend extracted contact/legal so it survives the aggregate word cap and
  // reaches the audit prompt's textPreview (G#67/U#43). The aggregated word
  // count is intentionally left as the sum of page word counts so existing
  // is-JS-rendered thresholds downstream are unaffected.
  const mergedContact = mergeContactSignals(pagesForAggregation.map((p) => p.contact));
  const contactSummary = formatContactSummary(mergedContact);
  const bodyWords = pagesForAggregation.flatMap((p) => p.text.split(" "));
  const aggregatedWordCount = pagesForAggregation.reduce((sum, p) => sum + p.wordCount, 0);
  const limitedWords = assembleAggregatedWords(contactSummary, bodyWords, AGGREGATE_WORD_LIMIT);
  const aggregatedText = limitedWords.join(" ");
  const textPreview = aggregatedText.substring(0, 800) + (aggregatedText.length > 800 ? "..." : "");

  const totalImages = pagesForAggregation.reduce((sum, p) => sum + p.images, 0);
  const totalInternal = pagesForAggregation.reduce((sum, p) => sum + p.links.internal, 0);
  const totalExternal = pagesForAggregation.reduce((sum, p) => sum + p.links.external, 0);

  return {
    url: primaryPage.url,
    title: primaryPage.title,
    description: primaryPage.description,
    headings: allHeadings,
    text: aggregatedText,
    images: totalImages,
    links: {
      internal: totalInternal,
      external: totalExternal,
    },
    meta: primaryPage.meta,
    hasSSL: primaryPage.hasSSL,
    responseTime: primaryPage.responseTime,
    wordCount: aggregatedWordCount,
    textPreview,
    sampledUrls: pagesForAggregation.map((p) => p.url),
    imageCandidates: mergeSiteImages(pagesForAggregation),
  };
}

/**
 * Validate and normalize URL format for consistent audit caching and comparison.
 *
 * Normalizes:
 * - Protocol: adds https:// if missing
 * - Hostname: lowercases
 * - Trailing slash: removes from path (except root)
 * - Query params: removes common tracking params (utm_*, fbclid, gclid, etc.)
 * - Fragment: removes hash fragment
 *
 * @param url - URL string to validate
 * @returns Normalized URL or throws error
 */
export function validateAndNormalizeUrl(url: string): string {
  if (!url || typeof url !== "string") {
    throw new Error("URL måste anges");
  }

  let normalized = url.trim();

  if (!normalized) {
    throw new Error("URL kan inte vara tom");
  }

  normalized = normalizeWebsiteInputUrl(normalized);

  // Validate URL format
  try {
    const urlObj = new URL(normalized);
    if (!urlObj.hostname || urlObj.hostname.length === 0) {
      throw new Error("Ogiltig URL - saknar domännamn");
    }

    // Normalize hostname to lowercase
    urlObj.hostname = urlObj.hostname.toLowerCase();

    // Remove trailing slash from path (keep root "/" intact)
    if (urlObj.pathname.length > 1 && urlObj.pathname.endsWith("/")) {
      urlObj.pathname = urlObj.pathname.slice(0, -1);
    }

    // Remove fragment (hash)
    urlObj.hash = "";

    // Remove common tracking/session query params for cleaner URLs
    const trackingParams = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content",
      "fbclid",
      "gclid",
      "gclsrc",
      "dclid",
      "msclkid",
      "twclid",
      "li_fat_id",
      "mc_cid",
      "mc_eid",
      "_ga",
      "_gl",
      "ref",
      "referrer",
    ];
    for (const param of trackingParams) {
      urlObj.searchParams.delete(param);
    }

    // Sort remaining query params for consistent comparison
    urlObj.searchParams.sort();

    return urlObj.toString();
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error("Ogiltig URL-format. Ange t.ex. 'exempel.se' eller 'https://exempel.se'");
    }
    throw error;
  }
}

/**
 * Create a canonical key from a URL for caching/deduplication.
 * Strips www. prefix for consistency (www.example.com == example.com).
 */
export function getCanonicalUrlKey(url: string): string {
  try {
    const normalized = validateAndNormalizeUrl(url);
    const urlObj = new URL(normalized);

    // Remove www. prefix for canonical comparison
    urlObj.hostname = urlObj.hostname.replace(/^www\./, "");

    return urlObj.toString();
  } catch {
    // If normalization fails, return original trimmed URL
    return url.trim().toLowerCase();
  }
}

/**
 * Compare two hostnames as "same site", ignoring a leading `www.` and casing.
 *
 * U#44: internal-vs-external link detection previously used raw `hostname`
 * equality, so a link to `www.example.com` from a page served at
 * `example.com` (or vice versa) was misclassified as external and never
 * crawled — inconsistent with `getCanonicalUrlKey`, which already strips
 * `www.`. This normalizes host comparison everywhere the crawler decides
 * whether a link belongs to the same site.
 */
export function isSameSiteHost(a: string, b: string): boolean {
  const norm = (h: string) => h.trim().toLowerCase().replace(/^www\./, "");
  const normA = norm(a);
  return normA.length > 0 && normA === norm(b);
}
