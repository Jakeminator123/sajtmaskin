import type { BuildSpec } from "@/lib/gen/build-spec";
import type { CodeFile } from "@/lib/gen/parser";
import { homepagePhotoScope } from "@/lib/gen/post-process/homepage-photo-scope";
import { materializeImages, type MaterializeResult } from "@/lib/gen/post-process/image-materializer";
import { createOpeningAiImage, type OpeningAiImage } from "@/lib/gen/post-process/ai-opening-image";
import { openingSubjectSource } from "@/lib/gen/post-process/opening-image-prefetch";
import { addGalleryPhotoCredits } from "@/lib/gen/post-process/gallery-photo-literals";
import { withCurrentStockPhotoFallback } from "@/lib/gen/post-process/priority-stock-photo";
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
  const withStockCredits = addStockPhotoCredits(settleOpeningFallbacks(withCurrentStockPhotoFallback(content)), result?.credits);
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
  /**
   * BILD 2 B: the build's image creator when its opening image was started
   * with the code generation. Absent: this step makes its own, as before.
   */
  openingAiImage?: OpeningAiImage;
  /**
   * FOTO (samordnarbeslut 2026-12-10): the campaign's first build, where the
   * draft's opening leads. No AI image is ordered, no opening subject is
   * requested and no stock photo fills the start page's hero (FOTO F2, also
   * where the code itself wrote a placeholder there), so none replaces the
   * draft's photograph or drawn opening. The company's own opening photo
   * still comes first.
   */
  campaignDraftOpening?: boolean;
}) {
  const { buildSpec, previousFiles, originalPrompt, maxReplacements, campaignDraftOpening } = params;
  // A saved file with the fallback from before it had a size (G1) is read as the current fallback.
  const content = withCurrentStockPhotoFallback(params.content);
  const aiOpeningImage = campaignDraftOpening ? undefined
    : (params.imageGenerations === true ? params.openingAiImage : undefined) ??
      createOpeningAiImage({ chatId: params.chatId, imageGenerations: params.imageGenerations });
  const openingImage = buildSpec?.designPlan?.imagery?.opening;
  const homepageFiles = homepagePhotoScope(content, previousFiles);
  const requestOpening = !campaignDraftOpening && openingSubjectSource(buildSpec, originalPrompt) !== null;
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
    ...(campaignDraftOpening && { draftOpening: true }),
  });
  return {
    ...image,
    content: image.replacedCount > 0
      ? bindPriorityPhotoCrops(applyStockPhotoFallback(image.content), image.priorityPhotos ?? [], homepageFiles)
      : content,
  };
}
