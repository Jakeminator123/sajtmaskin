import type { SourcePhoto } from "./types";
import { hostedMediaUrl } from "@/lib/openclaw/source-page";
import { getMediaLibraryItemById } from "@/lib/db/services/media";
import { ALLOWED_REMOTE_IMAGE_TYPES } from "@/lib/media/rehost-remote-image";

/** Resolve the confirmed order before charging, never trust the submitted URL, file type or project. */
export async function resolveSourcePhotos(photos: readonly SourcePhoto[], owner: { userId: string; projectId: string }) {
  const files = await Promise.all(photos.map(async (photo, index) => {
    const row = await getMediaLibraryItemById(photo.id, owner.userId);
    if (!row || row.user_id !== owner.userId || row.project_id !== owner.projectId ||
      row.file_type !== "image" || !ALLOWED_REMOTE_IMAGE_TYPES.has(row.mime_type) ||
      row.blob_url !== photo.url || hostedMediaUrl(row.blob_url) !== photo.url) return null;
    const mimeType = row.mime_type === "image/jpg" ? "image/jpeg" : row.mime_type;
    return {
      type: "user_file" as const, url: row.blob_url, mimeType, size: row.size_bytes,
      filename: `kundbild-${index + 1}.${ALLOWED_REMOTE_IMAGE_TYPES.get(row.mime_type)}`,
      purpose: photo.hero
        ? "Kundens valda huvudbild. Visa överst på startsidan och behåll även bildens plats i galleriet."
        : "Kundens godkända bild från den befintliga webbplatsen. Använd i den nya sajten.",
    };
  }));
  return files.every((file) => file !== null) ? files : null;
}
