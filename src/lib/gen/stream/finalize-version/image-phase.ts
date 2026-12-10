import type { BuildSpec } from "@/lib/gen/build-spec";
import type { CodeFile } from "@/lib/gen/parser";
import { homepagePhotoScope } from "@/lib/gen/post-process/homepage-photo-scope";
import { materializeImages, type MaterializeResult } from "@/lib/gen/post-process/image-materializer";
import { createOpeningAiImage } from "@/lib/gen/post-process/ai-opening-image";
import { addGalleryPhotoCredits } from "@/lib/gen/post-process/gallery-photo-literals";
import {
  addStockPhotoCredits,
  applyStockPhotoFallback,
  bindPriorityPhotoCrops,
  ensureRequestedOpeningPhoto,
  markDirectPriorityStockPhotos,
  settleOpeningFallbacks,
} from "@/lib/gen/post-process/stock-photo-sources";

export type MaterializedPhotoCredits = Pick<MaterializeResult, "credits" | "galleryCredits" | "galleryFallbacks">;

/** Runs on every finalize path, also without materialization. A saved
 * fallback graphic under the heading therefore goes when the file is emitted again. */
export function applyMaterializedPhotoCredits(content: string, result?: MaterializedPhotoCredits): string {
  const withStockCredits = addStockPhotoCredits(settleOpeningFallbacks(content), result?.credits);
  return addGalleryPhotoCredits(withStockCredits, result?.galleryCredits, result?.galleryFallbacks);
}

/** Shared image phase for the deep finalizer and the opt-in guided eval. */
export async function runDeepImageMaterialization(params: {
  content: string;
  buildSpec?: BuildSpec | null;
  previousFiles?: CodeFile[];
  originalPrompt?: string;
  maxReplacements: number;
  /** The customer's «AI-bilder» switch for this build. Absent means off. */
  imageGenerations?: boolean;
  chatId?: string;
}) {
  const { content, buildSpec, previousFiles, originalPrompt, maxReplacements } = params;
  const aiOpeningImage = createOpeningAiImage({ chatId: params.chatId, imageGenerations: params.imageGenerations });
  const openingImage = buildSpec?.designPlan?.imagery?.opening;
  const homepageFiles = homepagePhotoScope(content, previousFiles);
  const requestOpening = (buildSpec?.changeScope !== "copy" && buildSpec?.designPlan?.composition?.direction === "image-led") ||
    buildSpec?.designPlan?.sectionDecisions.some((decision) => decision.aspect === "imagery" && decision.action === "change" &&
      decision.description === openingImage?.requestedSubject &&
      (!decision.route || decision.route === "/") && originalPrompt?.includes(decision.evidence));
  const activeOpening = openingImage && (requestOpening ? openingImage : { ...openingImage, requestedSubject: null });
  const customerPhotoUrls = new Set(buildSpec?.designPlan?.assets.flatMap(({ url }) => url ? [url] : []));
  const candidates = ensureRequestedOpeningPhoto(
    markDirectPriorityStockPhotos(content, previousFiles, originalPrompt, activeOpening, homepageFiles, customerPhotoUrls),
    requestOpening ? activeOpening : undefined,
    homepageFiles,
    previousFiles,
  );
  const image = await materializeImages(candidates, {
    maxReplacements,
    originalPrompt,
    ...(activeOpening && { openingImage: activeOpening }),
    ...(homepageFiles && openingImage && { homepageFiles }),
    ...(aiOpeningImage && { aiOpeningImage }),
  });
  return {
    ...image,
    content: image.replacedCount > 0
      ? bindPriorityPhotoCrops(applyStockPhotoFallback(image.content), image.priorityPhotos ?? [], homepageFiles)
      : content,
  };
}
