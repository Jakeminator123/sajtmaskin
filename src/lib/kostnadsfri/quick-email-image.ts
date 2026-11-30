import { createHash } from "node:crypto";
import { after } from "next/server";
import { isQuickSite, renderQuickSiteHtml, type QuickSite } from "./quick-site";
import { hasQuickEmailImage, saveQuickEmailImage } from "./quick-email-image-store";
import presets from "./quick-email-image-presets.json";

const pending = new Map<string, Promise<boolean>>();
const knownScreenshots: Record<string, string> = presets;

async function prepare(token: string, site: QuickSite) {
  const signal = AbortSignal.timeout(25_000);
  if (await hasQuickEmailImage(token, signal)) return true;
  const html = renderQuickSiteHtml(site);
  const preset = knownScreenshots[createHash("sha256").update(html).digest("hex")];
  const jpeg = preset
    ? Buffer.from(preset, "base64")
    : await (await import("./quick-email-image-capture")).captureQuickEmailImage(html, site, signal);
  signal.throwIfAborted();
  return saveQuickEmailImage(token, jpeg, signal);
}

// The invitation can be sent without an image. Slow work can still populate
// the immutable object for a subsequent preparation of the same invitation.
export async function prepareQuickEmailImage(imageToken: string, site: QuickSite): Promise<boolean> {
  if (!isQuickSite(site) || !/^[A-Za-z0-9_-]{27}$/.test(imageToken)) return false;
  let job = pending.get(imageToken);
  if (!job) {
    job = prepare(imageToken, site).catch(() => false).finally(() => pending.delete(imageToken));
    pending.set(imageToken, job);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const slow = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1_500); });
    const ready = await Promise.race([job, slow]);
    if (ready !== null) return ready;
    const background = job;
    try { after(async () => { await background; }); } catch { /* No Next request context in CLI tools. */ }
    return false;
  } finally {
    clearTimeout(timer);
  }
}
