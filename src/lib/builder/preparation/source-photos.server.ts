import type { SourcePhoto } from "./types";
import { hostedMediaUrl } from "@/lib/openclaw/source-page";
import { getMediaLibraryItemById } from "@/lib/db/services/media";

/** Resolve the confirmed order before charging, never trust the submitted URL, file type or project. */
export async function resolveSourcePhotos(photos: readonly SourcePhoto[], owner: { userId: string; projectId: string }) {
  const files = await Promise.all(photos.map(async (photo, index) => {
    const row = await getMediaLibraryItemById(photo.id, owner.userId);
    if (!row || row.user_id !== owner.userId || row.project_id !== owner.projectId ||
      row.file_type !== "image" || !/^image\/(jpeg|png|gif|webp)$/.test(row.mime_type) ||
      row.blob_url !== photo.url || hostedMediaUrl(row.blob_url) !== photo.url) return null;
    return {
      type: "user_file" as const, url: row.blob_url, mimeType: row.mime_type, size: row.size_bytes,
      filename: `kundbild-${index + 1}.${row.mime_type.split("/")[1]}`,
      purpose: "Kundens godkända bild från den befintliga webbplatsen. Använd i den nya sajten.",
    };
  }));
  return files.every((file) => file !== null) ? files : null;
}
