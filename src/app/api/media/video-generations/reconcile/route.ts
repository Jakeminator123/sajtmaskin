import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { hasVideoGenerationStorage } from "@/lib/db/services/media";
import { refundStaleImageGenerations } from "@/lib/media/image-generation-store";
import { getVideoGenerationCredentials } from "@/lib/media/video-generation-provider";
import { advanceVideoGeneration } from "@/lib/media/video-generation-runner";
import { listDueVideoGenerationIds } from "@/lib/media/video-generation-store";

export const runtime = "nodejs";
export const maxDuration = 90;

async function reconcileVideos() {
  const available = getVideoGenerationCredentials() || await hasVideoGenerationStorage();
  const ids = available ? await listDueVideoGenerationIds(6) : [];
  const results = await Promise.allSettled(ids.map((id) => advanceVideoGeneration(id)));
  const errors = results.filter((result) => result.status === "rejected").length;
  if (errors) console.error("[VideoGeneration] Reconcile step(s) failed:", errors);
  return { checked: ids.length, errors };
}

/** Bildbeställningar vars funktion dog efter dragningen får tillbaka krediterna här. */
async function reconcileImages() {
  const result = await refundStaleImageGenerations();
  if (result.errors) console.error("[ImageGeneration] Stale refund(s) failed:", result.errors);
  return result;
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  const supplied = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from("Bearer " + (secret ?? ""));
  if (!secret || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // One sweep must not block the other.
  const [videos, images] = await Promise.allSettled([reconcileVideos(), reconcileImages()]);
  if (videos.status === "rejected") console.error("[VideoGeneration] Reconcile unavailable");
  if (images.status === "rejected") console.error("[ImageGeneration] Stale refund sweep unavailable");
  const video = videos.status === "fulfilled" ? videos.value : null;
  const image = images.status === "fulfilled" ? images.value : null;
  const failed = !video || !image || video.errors > 0 || image.errors > 0;
  return NextResponse.json({
    checked: video?.checked ?? 0,
    errors: video?.errors ?? 1,
    images: image,
  }, { status: failed ? 503 : 200 });
}
