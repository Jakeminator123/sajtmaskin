/**
 * API Route: Quick Website Scrape
 * POST /api/wizard/quick-scrape
 *
 * Lightweight scrape of a single page -- title, description, headings, word count.
 * Designed to complete in 1-2 seconds for immediate wizard feedback.
 * The full deep analysis runs separately via /api/analyze-website.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { requireNotBot } from "@/lib/bot-protection";
import { withRateLimit } from "@/lib/rate-limit";
import { quickScrapeWebsite } from "@/lib/webscraper";
import { debugLog } from "@/lib/utils/debug";
import { readRequestJsonWithLimit } from "@/lib/api/read-limited-body";
import { validateSsrfTarget } from "@/lib/ssrf-guard";
import { parseWebsiteInputUrl, WEBSITE_INPUT_URL_MAX_LENGTH } from "@/lib/website-input-url";

export const runtime = "nodejs";
export const maxDuration = 10;

const requestSchema = z.object({
  url: z.string().min(4).max(WEBSITE_INPUT_URL_MAX_LENGTH),
});
const MAX_QUICK_SCRAPE_BODY_BYTES = 4_096;

export async function POST(req: Request) {
  const botError = requireNotBot(req);
  if (botError) return botError;
  return withRateLimit(req, "wizard:quick-scrape", () => handlePOST(req));
}

async function handlePOST(req: Request) {
  try {
    const bodyResult = await readRequestJsonWithLimit<unknown>(req, MAX_QUICK_SCRAPE_BODY_BYTES);
    if (!bodyResult.ok && bodyResult.reason === "too_large") {
      return NextResponse.json({ success: false, error: "Request too large" }, { status: 413 });
    }
    const body = bodyResult.ok ? bodyResult.value : null;
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ success: false, error: "Invalid URL" }, { status: 400 });
    }

    // Normalize first (`aftonbladet.se` → `https://aftonbladet.se/`), then
    // SSRF-check: a refused address is the caller's 400, not a scrape 502.
    const target = parseWebsiteInputUrl(parsed.data.url);
    if (!target || !validateSsrfTarget(target).ok) {
      return NextResponse.json({ success: false, error: "Invalid URL" }, { status: 400 });
    }
    const url = target.href;
    const startTime = Date.now();

    const data = await quickScrapeWebsite(url);

    debugLog("WIZARD", "Quick scrape completed", {
      url,
      title: data.title,
      wordCount: data.wordCount,
      durationMs: Date.now() - startTime,
    });

    return NextResponse.json({ success: true, data });
  } catch (err) {
    debugLog("WIZARD", "Quick scrape failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { success: false, error: "Website scrape failed" },
      { status: 502 },
    );
  }
}
