import { createHash } from "node:crypto";
import { after } from "next/server";
import { isQuickSite, renderQuickSiteHtml, type QuickSite } from "./quick-site";
import { hasQuickEmailImage, saveQuickEmailImage } from "./quick-email-image-store";
import presets from "./quick-email-image-presets.json";

type ImageJob = { creating: boolean; result: Promise<boolean> };
type ImagePreparation = "ready" | "pending" | "unavailable";

const pending = new Map<string, ImageJob>();
const knownScreenshots: Record<string, string> = presets;

/**
 * The draft's first screen as the mail shows it (760×600 JPEG): the stored
 * preset for a known draft, otherwise the mail's own capture. The campaign's
 * first build uses the same picture as its visual reference
 * (`campaign-first-build-phase.ts`).
 */
export async function renderQuickDraftJpeg(site: QuickSite, signal: AbortSignal): Promise<Buffer> {
  const html = renderQuickSiteHtml(site);
  const preset = knownScreenshots[createHash("sha256").update(html).digest("hex")];
  const jpeg = preset
    ? Buffer.from(preset, "base64")
    : await (await import("./quick-email-image-capture")).captureQuickEmailImage(html, site, signal);
  signal.throwIfAborted();
  return jpeg;
}

async function createImage(token: string, site: QuickSite, signal: AbortSignal) {
  const jpeg = await renderQuickDraftJpeg(site, signal);
  return saveQuickEmailImage(token, jpeg, signal);
}

function startImageJob(token: string, site: QuickSite): ImageJob {
  const signal = AbortSignal.timeout(25_000);
  const job: ImageJob = {
    creating: false,
    result: hasQuickEmailImage(token, signal).then((exists) => {
      if (exists) return true;
      job.creating = true;
      return createImage(token, site, signal);
    }).catch(() => false).finally(() => pending.delete(token)),
  };
  return job;
}

// The invitation can be sent without an image. Slow work can still populate
// the immutable object for a subsequent preparation of the same invitation.
export async function prepareQuickEmailImage(imageToken: string, site: QuickSite): Promise<ImagePreparation> {
  if (!isQuickSite(site) || !/^[A-Za-z0-9_-]{27}$/.test(imageToken)) return "unavailable";
  let job = pending.get(imageToken);
  if (!job) {
    job = startImageJob(imageToken, site);
    pending.set(imageToken, job);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const slow = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1_500); });
    const ready = await Promise.race([job.result, slow]);
    if (ready !== null) return ready ? "ready" : "unavailable";
    const background = job.result;
    try {
      after(async () => { await background; });
    } catch {
      return "unavailable";
    }
    // A slow lookup alone cannot confirm that a screenshot is being prepared.
    return job.creating ? "pending" : "unavailable";
  } finally {
    clearTimeout(timer);
  }
}
