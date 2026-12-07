"use client";

/**
 * FileUploadZone Component
 * ========================
 *
 * Drag & drop zone for uploading images and files to include in website generation.
 * Uploaded files are stored in Vercel Blob storage to get PUBLIC URLs the live preview can access.
 *
 * CRITICAL: the preview/VM runs outside the user's local machine and CANNOT access local files.
 * All images must be uploaded to Vercel Blob (or similar public storage) BEFORE
 * being included in own-engine prompts.
 *
 * SUPPORTED FILE TYPES (kept in sync with the server allow-list):
 * - Images: jpg, jpeg, png, gif, webp
 * - Videos: mp4, webm, mov, avi
 * - Documents: pdf, and text files (txt, md, json, css) for content/inspiration
 *
 * UPLOAD FLOW:
 * 1. User drags files or clicks to select
 * 2. Files are IMMEDIATELY uploaded to Vercel Blob via /api/media/upload
 * 3. Public URLs are returned instantly
 * 4. URLs can be included in prompts - the live preview can access them!
 */

import { useState, useRef, useCallback, useId, useImperativeHandle, type Ref } from "react";
import { MAX_MEDIA_FILE_BYTES } from "@/lib/media/upload-limits";
import { appendProjectMediaLibraryScope } from "@/lib/media/project-media-library";
import {
  Paperclip,
  Upload,
  X,
  Image as ImageIcon,
  FileText,
  Film,
  Loader2,
  CheckCircle,
  AlertCircle,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";

// Accepted file types — kept in sync with the server allow-list in
// src/app/api/media/upload/route.ts. Anything that passes here must also pass
// there, so SVG (rejected server-side) is intentionally excluded.
const ACCEPTED_IMAGE_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/gif",
  "image/webp",
];
const ACCEPTED_VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime", "video/x-msvideo"];
const ACCEPTED_DOC_TYPES = ["application/pdf"];
const ACCEPTED_TEXT_TYPES = ["text/plain", "text/markdown", "application/json", "text/css"];
const ACCEPTED_TYPES = [
  ...ACCEPTED_IMAGE_TYPES,
  ...ACCEPTED_VIDEO_TYPES,
  ...ACCEPTED_DOC_TYPES,
  ...ACCEPTED_TEXT_TYPES,
];
// The server enforces a 4MB Blob-safe cap for preview reliability; match it.
const MAX_FILE_SIZE = MAX_MEDIA_FILE_BYTES;
const MAX_FILES = 5;
/** Flest bilagor en komposer tar emot; menyn som öppnar väljaren läser samma tak. */
export const MAX_UPLOAD_FILES = MAX_FILES;

/** Öppnar filväljaren utifrån, till exempel från komposerns «Lägg till»-meny. */
export interface FileUploadZoneHandle {
  openPicker: () => void;
}

export interface UploadedFile {
  id: string;
  url: string;
  filename: string;
  mimeType: string;
  size: number;
  purpose?: string;
  status: "uploading" | "success" | "error";
  error?: string;
  isPublicUrl?: boolean; // True if URL is publicly accessible (Vercel Blob)
}

export type V0UserFileAttachment = {
  type: "user_file";
  url: string;
  filename: string;
  mimeType?: string;
  size?: number;
  purpose?: string;
};

interface FileUploadZoneProps {
  projectId: string | null;
  chatId?: string;
  onFilesChange: (files: UploadedFile[]) => void;
  files: UploadedFile[];
  disabled?: boolean;
  compact?: boolean; // Smaller version for inline use
  /**
   * Compact only: the add button is a round icon button, and the file chips
   * take a full row above it in the parent's flex row (builder composer).
   */
  iconOnly?: boolean;
  /**
   * Compact only: no add button of its own. The owner opens the picker through
   * `ref.openPicker()` (the builder composer's «Lägg till» menu); the file
   * chips still render here.
   */
  hideAddButton?: boolean;
  ref?: Ref<FileUploadZoneHandle>;
}

export function FileUploadZone({
  projectId,
  chatId,
  onFilesChange,
  files,
  disabled = false,
  compact = false,
  iconOnly = false,
  hideAddButton = false,
  ref,
}: FileUploadZoneProps) {
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({
    openPicker() {
      if (!disabled && files.length < MAX_FILES) fileInputRef.current?.click();
    },
  }), [disabled, files.length]);
  const uploadInputId = useId();
  const resolvedUploadInputId = `file-upload-${uploadInputId}`;

  // Handle file selection
  // CRITICAL: Files are uploaded to Vercel Blob to get PUBLIC URLs
  // The live preview cannot access local files - must use public URLs.
  const handleFiles = useCallback(
    async (selectedFiles: FileList | null) => {
      if (!selectedFiles || disabled) return;

      const filesToUpload = Array.from(selectedFiles).slice(0, MAX_FILES - files.length);
      let workingFiles = files;

      for (const file of filesToUpload) {
        // Validate file type
        if (!ACCEPTED_TYPES.includes(file.type)) {
          const errorFile: UploadedFile = {
            id: `error-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            url: "",
            filename: file.name,
            mimeType: file.type,
            size: file.size,
            status: "error",
            error:
              "Filtyp stöds inte. Använd bild (JPG, PNG, GIF, WebP), video (MP4, WebM, MOV) eller PDF/text.",
          };
          workingFiles = [...workingFiles, errorFile];
          onFilesChange(workingFiles);
          continue;
        }

        // Validate file size (Blob-safe limit for preview reliability)
        if (file.size > MAX_FILE_SIZE) {
          const errorFile: UploadedFile = {
            id: `error-${Date.now()}-${Math.random().toString(36).slice(2)}`,
            url: "",
            filename: file.name,
            mimeType: file.type,
            size: file.size,
            status: "error",
            error: "Filen är för stor. Max 4 MB för bilagor.",
          };
          workingFiles = [...workingFiles, errorFile];
          onFilesChange(workingFiles);
          continue;
        }

        // Create uploading placeholder
        const uploadingFile: UploadedFile = {
          id: `uploading-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          url: "",
          filename: file.name,
          mimeType: file.type,
          size: file.size,
          status: "uploading",
        };

        workingFiles = [...workingFiles, uploadingFile];
        onFilesChange(workingFiles);

        // Upload file to Vercel Blob via media API (gets public URLs!)
        try {
          const formData = new FormData();
          formData.append("file", file);
          appendProjectMediaLibraryScope(formData, projectId, chatId);

          // Use media upload API - it handles Vercel Blob uploads
          // and returns PUBLIC URLs that the preview can access.
          const response = await fetch("/api/media/upload", {
            method: "POST",
            body: formData,
          });

          const result = await response.json();

          if (result.success && result.media) {
            // Check if we got a public URL (Vercel Blob)
            const isPublicUrl =
              result.media.url?.includes("blob.vercel-storage.com") ||
              result.media.storageType === "blob";

            // Update with success
            const successFile: UploadedFile = {
              ...uploadingFile,
              id: String(result.media.id) || uploadingFile.id,
              url: result.media.url,
              status: "success",
              isPublicUrl,
            };

            // Log warning if URL is not public (won't work in the live preview).
            if (!isPublicUrl) {
              console.warn(
                "[FileUploadZone] ⚠️ File uploaded but URL is NOT public!",
                "This file will NOT appear in preview.",
                "URL:",
                result.media.url,
              );
            } else {
              console.info("[FileUploadZone] ✓ File uploaded with public URL:", result.media.url);
            }

            workingFiles = workingFiles.map((f) => (f.id === uploadingFile.id ? successFile : f));
            onFilesChange(workingFiles);
          } else {
            // Update with error
            const errorFile: UploadedFile = {
              ...uploadingFile,
              status: "error",
              error: result.error || "Uppladdning misslyckades",
            };
            workingFiles = workingFiles.map((f) => (f.id === uploadingFile.id ? errorFile : f));
            onFilesChange(workingFiles);
          }
        } catch (error) {
          console.error("[FileUploadZone] Upload error:", error);
          // Update with error
          const errorFile: UploadedFile = {
            ...uploadingFile,
            status: "error",
            error: "Nätverksfel vid uppladdning",
          };
          workingFiles = workingFiles.map((f) => (f.id === uploadingFile.id ? errorFile : f));
          onFilesChange(workingFiles);
        }
      }
    },
    [projectId, chatId, files, onFilesChange, disabled],
  );

  // Remove file
  const removeFile = useCallback(
    (fileId: string) => {
      onFilesChange(files.filter((f) => f.id !== fileId));
    },
    [files, onFilesChange],
  );

  // Update file purpose
  const updatePurpose = useCallback(
    (fileId: string, purpose: string) => {
      onFilesChange(files.map((f) => (f.id === fileId ? { ...f, purpose } : f)));
    },
    [files, onFilesChange],
  );

  // Drag handlers
  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!disabled) setIsDragging(true);
    },
    [disabled],
  );

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(false);
      handleFiles(e.dataTransfer.files);
    },
    [handleFiles],
  );

  // Click to select
  const handleClick = useCallback(() => {
    if (!disabled) fileInputRef.current?.click();
  }, [disabled]);

  const canAddMore = files.length < MAX_FILES && !disabled;
  const hasFiles = files.length > 0;

  // Format file size
  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  // Get file icon
  const getFileIcon = (mimeType: string) => {
    if (mimeType.startsWith("image/")) {
      return <ImageIcon className="h-4 w-4" />;
    }
    if (mimeType.startsWith("video/")) {
      return <Film className="h-4 w-4" />;
    }
    return <FileText className="h-4 w-4" />;
  };

  if (compact) {
    // Compact inline version
    return (
      <div className={iconOnly ? "contents" : "space-y-2"}>
        {/* Uploaded files list */}
        {hasFiles && (
          <div className={cn("flex flex-wrap gap-2", iconOnly && "order-first basis-full")}>
            {files.map((file) => (
              <div
                key={file.id}
                className={cn(
                  "flex items-center gap-2 rounded px-2 py-1 text-xs",
                  file.status === "success" && "bg-brand-teal/20 text-brand-teal",
                  file.status === "uploading" && "bg-gray-700 text-gray-400",
                  file.status === "error" && "bg-red-500/20 text-red-400",
                )}
              >
                {file.status === "uploading" ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : file.status === "success" ? (
                  <CheckCircle className="h-3 w-3" />
                ) : (
                  <AlertCircle className="h-3 w-3" />
                )}
                <span className="max-w-[100px] truncate">{file.filename}</span>
                {file.status === "error" && <span role="alert">{file.error || "Uppladdning misslyckades"}</span>}
                <button type="button" aria-label={`Ta bort ${file.filename}`}
                  onClick={() => removeFile(file.id)} className="hover:text-white">
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Add button */}
        {canAddMore && !hideAddButton && (
          // En vanlig knapp med samma klasser som komposerns övriga
          // verktygsknappar. `Button variant="outline"` bär egna `dark:`-klasser
          // och skugga som inte går att skriva över med en className.
          <button
            type="button"
            onClick={handleClick}
            disabled={disabled}
            aria-label={iconOnly ? "Lägg till media" : undefined}
            title={iconOnly ? "Lägg till bild, video, PDF eller text" : undefined}
            className={cn(
              "border-border/70 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex items-center border transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50",
              iconOnly
                ? "bg-background/70 size-8 shrink-0 justify-center rounded-full"
                : "bg-background/80 h-8 gap-1.5 rounded-lg px-2.5 text-[11px] font-medium",
            )}
          >
            {iconOnly ? (
              <Paperclip className="size-4" aria-hidden="true" />
            ) : (
              <>
                <Upload className="h-3 w-3" aria-hidden="true" />
                Lägg till media
              </>
            )}
          </button>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_TYPES.join(",")}
          multiple
          onChange={(e) => handleFiles(e.target.files)}
          className="hidden"
          id={resolvedUploadInputId}
          name={resolvedUploadInputId}
          aria-label="Ladda upp filer"
        />
      </div>
    );
  }

  // Full drop zone version
  return (
    <div className="space-y-3">
      {/* Drop zone */}
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClick={handleClick}
        className={cn(
          "relative cursor-pointer rounded-lg border-2 border-dashed p-4 transition-colors",
          isDragging && "border-brand-teal bg-brand-teal/10",
          !isDragging && canAddMore && "border-gray-700 hover:border-gray-600 hover:bg-gray-800/50",
          !canAddMore && "cursor-not-allowed border-gray-800 bg-gray-900/50 opacity-50",
        )}
      >
        <div className="flex flex-col items-center gap-2 text-center">
          <div
            className={cn(
              "flex h-10 w-10 items-center justify-center rounded-full",
              isDragging ? "bg-brand-teal/20" : "bg-gray-800",
            )}
          >
            <Upload className={cn("h-5 w-5", isDragging ? "text-brand-teal" : "text-gray-500")} />
          </div>
          <div>
            <p className="text-sm text-gray-300">
              {isDragging ? "Släpp filer här" : "Dra filer hit eller klicka för att välja"}
            </p>
            <p className="mt-1 text-xs text-gray-500">
              Bild, video, PDF eller text • Max 4MB • Max {MAX_FILES} filer
            </p>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_TYPES.join(",")}
          multiple
          onChange={(e) => handleFiles(e.target.files)}
          className="hidden"
          id={resolvedUploadInputId}
          name={resolvedUploadInputId}
          aria-label="Ladda upp filer"
        />
      </div>

      {/* Uploaded files list */}
      {hasFiles && (
        <div className="space-y-2">
          <p className="text-xs text-gray-500">
            Uppladdade filer ({files.length}/{MAX_FILES})
          </p>
          <div className="space-y-2">
            {files.map((file) => (
              <div
                key={file.id}
                className={cn(
                  "flex items-center gap-3 rounded border p-2",
                  file.status === "success" && "border-gray-700 bg-gray-800/50",
                  file.status === "uploading" && "border-gray-700 bg-gray-800/30",
                  file.status === "error" && "border-red-500/30 bg-red-500/10",
                )}
              >
                {/* Preview or icon */}
                <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded bg-gray-700">
                  {file.status === "success" && file.mimeType.startsWith("image/") ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={file.url}
                      alt={file.filename}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className={cn(file.status === "error" ? "text-red-400" : "text-gray-400")}>
                      {getFileIcon(file.mimeType)}
                    </div>
                  )}
                </div>

                {/* File info */}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-gray-300">{file.filename}</p>
                  <div className="flex items-center gap-2 text-xs">
                    {file.status === "uploading" && (
                      <span className="flex items-center gap-1 text-gray-500">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Laddar upp...
                      </span>
                    )}
                    {file.status === "success" && (
                      <span className="text-gray-500">{formatSize(file.size)}</span>
                    )}
                    {file.status === "error" && <span className="text-red-400">{file.error}</span>}
                  </div>

                  {/* Purpose input for successful uploads */}
                  {file.status === "success" && (
                    <>
                      {/* Public URL indicator */}
                      {file.isPublicUrl === false && (
                        <span className="text-brand-amber mt-0.5 block text-[10px]">
                          ⚠️ Ej publik URL - fungerar inte i preview
                        </span>
                      )}
                      <input
                        type="text"
                        id={`file-purpose-${file.id}`}
                        name={`file-purpose-${file.id}`}
                        aria-label={`Syfte för ${file.filename}`}
                        placeholder="Syfte: t.ex. 'hero-bild', 'logotyp'..."
                        value={file.purpose || ""}
                        onChange={(e) => updatePurpose(file.id, e.target.value)}
                        className="focus:border-brand-teal mt-1 w-full border-b border-gray-700 bg-transparent py-0.5 text-xs text-gray-400 outline-none placeholder:text-gray-600"
                      />
                    </>
                  )}
                </div>

                {/* Remove button */}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    removeFile(file.id);
                  }}
                  className="p-1 text-gray-500 transition-colors hover:text-red-400"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Help text */}
      <p className="text-xs text-gray-500">
        💡 Bilder laddas upp till bildlagring för publika adresser som fungerar i preview.
      </p>
    </div>
  );
}

/**
 * Helper to convert uploaded files to prompt text
 * This text is appended to user prompts to include file URLs
 *
 * CRITICAL: Only includes files with public URLs (isPublicUrl !== false)
 * Non-public URLs won't work in live preview.
 */
export function filesToPromptText(files: UploadedFile[]): string {
  // Filter for successful uploads with public URLs only
  const successFiles = files.filter((f) => f.status === "success" && f.isPublicUrl !== false);

  if (successFiles.length === 0) {
    // Check if there were files but none with public URLs
    const hasNonPublicFiles = files.some((f) => f.status === "success" && f.isPublicUrl === false);
    if (hasNonPublicFiles) {
      return "\n\n⚠️ De uppladdade filerna har inte publika URLs och kan inte användas i preview.";
    }
    return "";
  }

  const lines = successFiles.map((file, index) => {
    const purpose = file.purpose ? ` (${file.purpose})` : "";
    const label = file.mimeType.startsWith("image/")
      ? "Bild"
      : file.mimeType === "application/pdf"
        ? "PDF"
        : "Fil";
    // URL should already be a full public URL from Vercel Blob
    // Only add base URL as fallback for legacy local URLs
    const fullUrl = file.url.startsWith("http")
      ? file.url
      : `${typeof window !== "undefined" ? window.location.origin : ""}${file.url}`;
    return `- ${label} ${index + 1}${purpose}: ${fullUrl}`;
  });

  const hasNonImages = successFiles.some((file) => !file.mimeType.startsWith("image/"));
  const usageHint = hasNonImages
    ? 'Använd bild-URLs i <img src="...">. PDF: använd som referens för innehåll.'
    : 'Använd dessa EXAKTA URLs i <img src="..."> taggar.';

  return `\n\nVIKTIGT: Använd följande uppladdade filer i designen (publika URLs som fungerar i preview):\n${lines.join(
    "\n",
  )}\n\n${usageHint}`;
}

/**
 * Convert uploaded files to user-file attachments.
 */
export function filesToAttachments(files: UploadedFile[]): V0UserFileAttachment[] {
  return files
    .filter((f) => f.status === "success" && f.isPublicUrl !== false)
    .map((f) => ({
      type: "user_file" as const,
      url: f.url,
      filename: f.filename,
      mimeType: f.mimeType,
      size: f.size,
      purpose: f.purpose,
    }));
}
