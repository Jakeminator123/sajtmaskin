import { NextResponse } from "next/server";
import { z } from "zod";
import { withRateLimit } from "@/lib/rate-limit";
import {
  getEngineChatByIdForRequest,
  getEngineVersionForChatByIdForRequest,
  getRequestUserId,
} from "@/lib/tenant";
import { readCampaignRegisterAddress } from "@/lib/db/services/kostnadsfri-quick-start";
import {
  turnHasUnconfirmedRegisterStreet,
  UNCONFIRMED_REGISTER_ADDRESS_MESSAGE,
  UNCONFIRMED_REGISTER_ADDRESS_REASON,
} from "@/lib/kostnadsfri/register-address-guard";
import { readBusinessFactsForProject } from "@/lib/projects/business-facts-loader";
import {
  getLatestVersion,
  getPreferredVersion,
  type Version,
} from "@/lib/db/chat-repository-pg";
import { getVersionFilesSnapshot, parseCodeFilesFromFilesJson } from "@/lib/gen/version-manager";
import { runQuickEdit } from "@/lib/gen/quick-edit";
import { chatGenerationLockFailureResponse } from "@/lib/gen/stream/generation-lock";
import type { QuickEditOp } from "@/lib/gen/quick-edit";
import {
  PREVIEW_HOST_FILE_BUDGET,
  isSafeRelativePath,
} from "../../../../../../../preview-host/src/files-contract.js";

export const runtime = "nodejs";

const editPathSchema = z
  .string()
  .min(1)
  .max(PREVIEW_HOST_FILE_BUDGET.maxPathLength)
  .refine(isSafeRelativePath, "path must stay inside the project");
const editContentSchema = z.string().refine(
  (content) => Buffer.byteLength(content, "utf8") <= PREVIEW_HOST_FILE_BUDGET.maxFileBytes,
  "content is too large",
);
const nonEmptyEditContentSchema = z.string().min(1).refine(
  (content) => Buffer.byteLength(content, "utf8") <= PREVIEW_HOST_FILE_BUDGET.maxFileBytes,
  "content is too large",
);

const opSchema = z.union([
  z.object({
    kind: z.literal("replace_content"),
    path: editPathSchema,
    content: editContentSchema,
  }),
  z.object({
    kind: z.literal("replace_text"),
    path: editPathSchema,
    find: nonEmptyEditContentSchema,
    replace: editContentSchema,
    occurrence: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("delete_file"),
    path: editPathSchema,
  }),
  z.object({
    kind: z.literal("delete_jsx_node"),
    path: editPathSchema,
    lineNumber: z.number().int().positive(),
    tagName: z.string().max(200),
  }),
]);

const bodySchema = z.object({
  baseVersionId: z.string().min(1).max(200).optional(),
  baseFilesRevision: z.string().min(1).max(128).nullable().optional(),
  engineLatestKnownVersionId: z.string().min(1).max(200).optional(),
  summary: z.string().max(300).optional(),
  ops: z.array(opSchema).min(1).max(50),
  /**
   * Syntax gate, on unless explicitly disabled. Only the code view's manual
   * save opts out (human-authored, possibly half-finished content must still be
   * savable) — every machine-authored op set is gated.
   */
  guardSyntax: z.boolean().optional(),
  /**
   * B9: Alinas `apply_quick_edit` skickar `"agent"` (`OpenClawMessage.tsx`).
   * Bara då prövas registrets gata; kundens egna ändringar går igenom.
   */
  origin: z.literal("agent").optional(),
});

function httpStatusForQuickEditFailure(reason: string): number {
  switch (reason) {
    case "unsafe_path":
    case "protected_path":
    case "binary_file":
    case "empty_ops":
    case "jsx_delete_unsupported":
      return 400;
    case "ambiguous_match":
    case "base_busy":
    case "stale_base_version":
    case "stale_base_revision":
      return 409;
    case "lease_unavailable":
      return 503;
    case "file_not_found":
    case "no_match":
    case "no_base_files":
    case "jsx_delete_unsafe":
    case "parse_regression":
      return 422;
    case "no_change":
      return 200;
    default:
      return 422;
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  return withRateLimit(req, "quick-edit:apply", async () => {
    try {
      const { chatId } = await ctx.params;

      const chat = await getEngineChatByIdForRequest(req, chatId);
      if (!chat) {
        return NextResponse.json({ ok: false, error: "Chat not found" }, { status: 404 });
      }

      const raw = await req.json().catch(() => ({}));
      const parsed = bodySchema.safeParse(raw);
      if (!parsed.success) {
        return NextResponse.json(
          { ok: false, error: "Invalid body", details: parsed.error.issues },
          { status: 400 },
        );
      }

      // Resolve the base version (explicit id, else preferred/latest).
      let baseVersion: Version;
      if (parsed.data.baseVersionId) {
        const scoped = await getEngineVersionForChatByIdForRequest(
          req,
          chatId,
          parsed.data.baseVersionId,
        );
        if (!scoped) {
          return NextResponse.json(
            { ok: false, error: "Base version not found for chat" },
            { status: 404 },
          );
        }
        baseVersion = scoped.version;
      } else {
        const v = (await getPreferredVersion(chatId)) ?? (await getLatestVersion(chatId));
        if (!v) {
          return NextResponse.json(
            { ok: false, error: "No versions for chat" },
            { status: 400 },
          );
        }
        baseVersion = v;
      }

      // Stale-base guard (mirrors the chat-stream follow-up rule): if the client
      // is editing against a view that is neither the server's preferred version
      // nor the base it claims, reject so it re-syncs instead of forking history.
      if (parsed.data.engineLatestKnownVersionId) {
        const serverPreferred =
          (await getPreferredVersion(chatId)) ?? (await getLatestVersion(chatId));
        const serverPreferredId = serverPreferred?.id ?? null;
        const latestKnown = parsed.data.engineLatestKnownVersionId;
        if (
          serverPreferredId !== null &&
          latestKnown !== serverPreferredId &&
          baseVersion.id !== serverPreferredId
        ) {
          return NextResponse.json(
            {
              ok: false,
              error: "stale_base_version",
              reason: "stale_base_version",
              serverPreferredVersionId: serverPreferredId,
            },
            { status: 409 },
          );
        }
      }

      const snapshot = await getVersionFilesSnapshot(baseVersion.id);
      let baseFiles = snapshot?.files ?? [];
      let baseFilesRevision = snapshot?.filesRevision ?? null;
      if (baseFiles.length === 0 && baseVersion.files_json?.trim()) {
        const fromJson = parseCodeFilesFromFilesJson(baseVersion.files_json);
        if (fromJson?.length) {
          baseFiles = fromJson;
          baseFilesRevision = baseVersion.files_revision ?? null;
        }
      }
      if (parsed.data.baseFilesRevision !== undefined && parsed.data.baseFilesRevision !== baseFilesRevision) {
        return NextResponse.json(
          { ok: false, reason: "stale_base_revision", error: "stale_base_revision" },
          { status: 409 },
        );
      }
      if (baseFiles.length === 0) {
        return NextResponse.json(
          { ok: false, error: "Base version has no files" },
          { status: 400 },
        );
      }

      const appProjectId =
        typeof chat.project_id === "string" && chat.project_id.trim()
          ? chat.project_id.trim()
          : null;

      // B9 (dokument 06 §3): Alinas snabbändring får inte skriva in registrets
      // gatuadress obekräftad. Ursprunget är klientens `origin`; det räcker,
      // eftersom den enda som kan förfalska det är kunden själv, vars egna ord
      // ändå är tillåtna. Vid ett läsfel går ändringen igenom.
      if (parsed.data.origin === "agent" && appProjectId) {
        const userId = await getRequestUserId(req).catch(() => null);
        const text = parsed.data.ops
          .map((op) => op.kind === "replace_content" ? op.content : op.kind === "replace_text" ? op.replace : "")
          .join("\n");
        // SM-190: a street the edited files already bear is not Alina's to confirm.
        const editedPaths = new Set(parsed.data.ops.map((op) => op.path));
        const presentText = baseFiles.filter((file) => editedPaths.has(file.path)).map((file) => file.content).join("\n");
        if (userId && await turnHasUnconfirmedRegisterStreet({
          text,
          presentText,
          readRegisterStreet: async () => (await readCampaignRegisterAddress({
            projectId: appProjectId, chatId: chat.id, userId,
          }))?.street ?? null,
          readConfirmed: async () => (await readBusinessFactsForProject(appProjectId))?.contact.address ?? null,
        })) {
          return NextResponse.json({
            ok: false, reason: UNCONFIRMED_REGISTER_ADDRESS_REASON, error: UNCONFIRMED_REGISTER_ADDRESS_MESSAGE,
          }, { status: 409 });
        }
      }

      const result = await runQuickEdit({
        chatId,
        baseVersion,
        baseFiles,
        baseFilesRevision,
        ...(parsed.data.engineLatestKnownVersionId === baseVersion.id ? { requirePreferredBase: true } : {}),
        ops: parsed.data.ops as QuickEditOp[],
        appProjectId,
        summary: parsed.data.summary,
        guardSyntax: parsed.data.guardSyntax,
        // G6: the customer's own edit; the version gets its own record.
        customerFiles: true,
      });

      if (!result.ok) {
        // A build holds the chat lock (`withChatWriteLock` in runQuickEdit): the
        // same 409 as a second build gets, and nothing was saved.
        if (result.reason === "generation_in_progress") {
          return chatGenerationLockFailureResponse("held", { chatId: chat.id });
        }
        const status = httpStatusForQuickEditFailure(result.reason);
        const retryable = result.reason === "base_busy" || result.reason === "lease_unavailable";
        return NextResponse.json(
          {
            ok: false,
            reason: result.reason,
            error: result.message,
            retryable,
            baseFilesRevision,
          },
          {
            status,
            headers: retryable ? { "Retry-After": "3" } : undefined,
          },
        );
      }

      return NextResponse.json({
        ok: true,
        baseFilesRevision,
        versionId: result.versionId,
        filesRevision: result.filesRevision,
        messageId: result.messageId,
        changedFiles: result.changedPaths,
        structuralChange: result.structuralChange,
        previewUrl: result.previewUrl,
        previewSessionId: result.previewSessionId,
        lifecycleToken: result.lifecycleToken,
        previewMode: result.previewMode,
        ...(result.previewError ? { previewError: result.previewError } : {}),
      });
    } catch (err) {
      console.error("[quick-edit] Unexpected error:", err);
      return NextResponse.json({ ok: false, error: "Quick edit failed" }, { status: 500 });
    }
  });
}
