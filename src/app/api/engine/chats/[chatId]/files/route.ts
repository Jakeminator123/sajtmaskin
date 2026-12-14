import { NextResponse } from "next/server";
import { previewUrlField } from "@/lib/api/preview-url-contract";
import { z } from "zod";
import {
  getEngineChatByIdForRequest,
  getEngineVersionForChatByIdForRequest,
} from "@/lib/tenant";
import { normalizeProviderError } from "@/lib/providers/errors/normalize-provider-error";
import { getVersionFiles, getVersionFilesSnapshot } from "@/lib/gen/version-manager";
import type { CodeFile } from "@/lib/gen/parser";
import {
  getPreferredVersion,
  getLatestVersion as getLatestEngineVersion,
  updateVersionFiles,
} from "@/lib/db/chat-repository-pg";
import { inferFileLanguage } from "@/lib/utils/infer-file-language";
import { versionBusyResponseIfLeaseHeld } from "@/lib/api/version-busy-response";
import {
  chatGenerationLockFailureResponse,
  withChatWriteLock,
} from "@/lib/gen/stream/generation-lock";
import {
  PREVIEW_HOST_FILE_BUDGET,
  isSafeRelativePath,
  validateFilesJson,
} from "../../../../../../../preview-host/src/files-contract.js";

function engineErrorResponse(err: unknown, fallbackMessage: string) {
  const info = normalizeProviderError(err);
  return NextResponse.json(
    { error: info.code === "error" ? fallbackMessage : info.message || fallbackMessage, code: info.code },
    { status: info.status },
  );
}

const filePathSchema = z
  .string()
  .min(1, "File name is required")
  .max(PREVIEW_HOST_FILE_BUDGET.maxPathLength)
  .refine(isSafeRelativePath, "File path must be relative and stay inside the project");
const fileContentSchema = z.string().refine(
  (content) => Buffer.byteLength(content, "utf8") <= PREVIEW_HOST_FILE_BUDGET.maxFileBytes,
  "File content is too large",
);

const updateFilesSchema = z.object({
  versionId: z.string().min(1, "Version ID is required").max(200),
  files: z
    .array(
      z.object({
        name: filePathSchema,
        content: fileContentSchema,
        locked: z.boolean().optional(),
      }),
    )
    .min(1, "At least one file is required")
    .max(PREVIEW_HOST_FILE_BUDGET.maxFiles),
});

const singleFileSchema = z.object({
  versionId: z.string().min(1).max(200),
  fileName: filePathSchema,
  content: fileContentSchema,
  locked: z.boolean().optional(),
});
const resourceIdSchema = z.string().min(1).max(200);

function fitsPreviewFileBudget(files: CodeFile[]): boolean {
  try {
    validateFilesJson(
      Object.fromEntries(files.map((file) => [file.path, file.content])),
      "filesJson",
    );
    return true;
  } catch {
    return false;
  }
}

async function loadOwnEngineFilesForChat(req: Request, chatId: string, versionId: string) {
  const scopedVersion = await getEngineVersionForChatByIdForRequest(req, chatId, versionId);
  if (!scopedVersion) {
    return null;
  }

  const existingFiles = (await getVersionFiles(scopedVersion.version.id)) ?? [];
  return {
    scopedVersion,
    existingFiles,
  };
}

/**
 * Persist a MATERIAL user edit (PUT/PATCH/DELETE). GET only reads snapshots.
 * An edited file set is new content — any
 * `promoted`/`passed` verdict on the row belonged to the previous contents,
 * so the write also resets the row to `draft`/`pending` (post-#351 P1:
 * a promoted F3 version must not stay deploy-green after an in-place edit).
 *
 * A build running in the chat saves its version from the base it read when it
 * started, so an in-place edit saved now is missing from the newest version:
 * same gate as every writer that is not a build (`held` → the build's 409).
 */
async function saveOwnEngineFiles(chatId: string, versionId: string, files: CodeFile[]) {
  return withChatWriteLock(chatId, () => updateVersionFiles(versionId, JSON.stringify(files), {
    invalidateVerification: true,
    // F07 (R1): the customer's own change closes an open build order.
    customerEdit: true,
  }));
}

export async function GET(req: Request, { params }: { params: Promise<{ chatId: string }> }) {
  try {
    const { chatId } = await params;

    const { searchParams } = new URL(req.url);
    const requestedVersionId = searchParams.get("versionId");
    if (
      !resourceIdSchema.safeParse(chatId).success ||
      (requestedVersionId !== null && !resourceIdSchema.safeParse(requestedVersionId).success)
    ) {
      return NextResponse.json({ error: "Invalid chat or version ID" }, { status: 400 });
    }
    const engineChat = await getEngineChatByIdForRequest(req, chatId);

    if (!engineChat) {
      return NextResponse.json({ error: "Chat not found" }, { status: 404 });
    }

    const version = requestedVersionId
      ? (await getEngineVersionForChatByIdForRequest(req, chatId, requestedVersionId))?.version
      : (await getPreferredVersion(engineChat.id)) ?? (await getLatestEngineVersion(engineChat.id));
    if (requestedVersionId && !version) {
      return NextResponse.json({ error: "Version not found for chat" }, { status: 404 });
    }
    const snapshot = version ? await getVersionFilesSnapshot(version.id) : null;
    if (snapshot && version) {
      // env.example (no leading dot) is canonical and is materialized into
      // version files by `injectProjectEnvFileIntoFilesJson` in the
      // finalize preflight phase. We deliberately do NOT inject a second
      // `.env.example` here — that would surface two near-identical env
      // files in the builder file panel and confuse users about which
      // one to copy. Builder shows env.example; export-only `.env.local`
      // is added by `buildCompleteProject` in the export scaffold.
      const formattedFiles = snapshot.files.map((f) => ({
        name: f.path,
        content: f.content,
        language: f.language,
      }));

      return NextResponse.json({
        versionId: version.id,
        filesRevision: snapshot.filesRevision,
        files: formattedFiles,
      });
    }

    return NextResponse.json({ error: "No files found for version" }, { status: 404 });
  } catch (err) {
    console.error("Error fetching files:", err);
    return engineErrorResponse(err, "Failed to fetch files");
  }
}

export async function PUT(req: Request, { params }: { params: Promise<{ chatId: string }> }) {
  try {
    const { chatId } = await params;
    const body = await req.json().catch(() => null);

    const validationResult = updateFilesSchema.safeParse(body);
    if (!validationResult.success) {
      return NextResponse.json(
        { error: "Validation failed", details: validationResult.error.issues },
        { status: 400 },
      );
    }

    const { versionId, files } = validationResult.data;

    const scopedVersion = await getEngineVersionForChatByIdForRequest(req, chatId, versionId);
    if (!scopedVersion) {
      return NextResponse.json({ error: "Version not found for chat" }, { status: 404 });
    }
    const existingFiles = (await getVersionFiles(scopedVersion.version.id)) ?? [];
    const nextFiles = [...existingFiles];

    for (const file of files) {
      const nextFile = {
        path: file.name,
        content: file.content,
        language:
          existingFiles.find((existing) => existing.path === file.name)?.language ??
          inferFileLanguage(file.name),
      };
      const existingIndex = nextFiles.findIndex((existing) => existing.path === file.name);
      if (existingIndex >= 0) {
        nextFiles[existingIndex] = nextFile;
      } else {
        nextFiles.push(nextFile);
      }
    }

    if (!fitsPreviewFileBudget(nextFiles)) {
      return NextResponse.json({ error: "Updated files exceed the preview file budget" }, { status: 400 });
    }

    const updated = await saveOwnEngineFiles(chatId, scopedVersion.version.id, nextFiles);
    if (updated.status === "held") {
      return chatGenerationLockFailureResponse("held", { chatId });
    }
    if (!updated.value) {
      return NextResponse.json({ error: "Failed to update version files" }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      versionId: scopedVersion.version.id,
      files: nextFiles.map((file) => ({
        name: file.path,
        content: file.content,
      })),
      ...previewUrlField(null),
    });
  } catch (err) {
    // A verify/repair job owns the version lease → retryable 409, no file
    // mutation happened (the atomic guard in updateVersionFiles no-op'd).
    const busy = versionBusyResponseIfLeaseHeld(err);
    if (busy) return busy;
    console.error("Error updating files:", err);
    return engineErrorResponse(err, "Failed to update files");
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ chatId: string }> }) {
  try {
    const { chatId } = await params;
    const body = await req.json().catch(() => null);

    const validationResult = singleFileSchema.safeParse(body);
    if (!validationResult.success) {
      return NextResponse.json(
        { error: "Validation failed", details: validationResult.error.issues },
        { status: 400 },
      );
    }

    const { versionId, fileName, content, locked } = validationResult.data;
    const loaded = await loadOwnEngineFilesForChat(req, chatId, versionId);
    if (!loaded) {
      return NextResponse.json({ error: "Version not found for chat" }, { status: 404 });
    }

    const nextFiles = loaded.existingFiles.map((file) => {
      if (file.path === fileName) {
        return {
          ...file,
          content,
          language: file.language ?? inferFileLanguage(fileName),
        };
      }
      return file;
    });

    if (!nextFiles.some((file) => file.path === fileName)) {
      nextFiles.push({
        path: fileName,
        content,
        language: inferFileLanguage(fileName),
      });
    }

    if (!fitsPreviewFileBudget(nextFiles)) {
      return NextResponse.json({ error: "Updated files exceed the preview file budget" }, { status: 400 });
    }

    const updated = await saveOwnEngineFiles(chatId, loaded.scopedVersion.version.id, nextFiles);
    if (updated.status === "held") {
      return chatGenerationLockFailureResponse("held", { chatId });
    }
    if (!updated.value) {
      return NextResponse.json({ error: "Failed to update version files" }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      versionId: loaded.scopedVersion.version.id,
      file: nextFiles.find((file) => file.path === fileName)
        ? {
            name: fileName,
            content,
            locked: locked ?? false,
          }
        : null,
      ...previewUrlField(null),
    });
  } catch (err) {
    const busy = versionBusyResponseIfLeaseHeld(err);
    if (busy) return busy;
    console.error("Error updating file:", err);
    return engineErrorResponse(err, "Failed to update file");
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ chatId: string }> }) {
  try {
    const { chatId } = await params;
    const { searchParams } = new URL(req.url);
    const versionId = searchParams.get("versionId");
    const fileName = searchParams.get("fileName");

    if (
      !versionId ||
      !fileName ||
      !resourceIdSchema.safeParse(versionId).success ||
      !filePathSchema.safeParse(fileName).success
    ) {
      return NextResponse.json(
        { error: "versionId and fileName are required query parameters" },
        { status: 400 },
      );
    }

    const loaded = await loadOwnEngineFilesForChat(req, chatId, versionId);
    if (!loaded) {
      return NextResponse.json({ error: "Version not found for chat" }, { status: 404 });
    }

    const updatedFiles = loaded.existingFiles.filter((file) => file.path !== fileName);
    const updated = await saveOwnEngineFiles(chatId, loaded.scopedVersion.version.id, updatedFiles);
    if (updated.status === "held") {
      return chatGenerationLockFailureResponse("held", { chatId });
    }
    if (!updated.value) {
      return NextResponse.json({ error: "Failed to update version files" }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      deleted: fileName,
      versionId: loaded.scopedVersion.version.id,
      remainingFiles: updatedFiles.length,
    });
  } catch (err) {
    const busy = versionBusyResponseIfLeaseHeld(err);
    if (busy) return busy;
    console.error("Error deleting file:", err);
    return engineErrorResponse(err, "Failed to delete file");
  }
}
