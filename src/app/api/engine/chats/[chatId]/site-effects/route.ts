import { NextResponse } from "next/server";
import { z } from "zod";
import { withRateLimit } from "@/lib/rate-limit";
import {
  getEngineChatByIdForRequest,
  getEngineVersionForChatByIdForRequest,
} from "@/lib/tenant";
import { getLatestVersion, getPreferredVersion } from "@/lib/db/chat-repository-pg";
import { getVersionFilesSnapshot, parseCodeFilesFromFilesJson } from "@/lib/gen/version-manager";
import { runQuickEdit } from "@/lib/gen/quick-edit";
import { chatGenerationLockFailureResponse } from "@/lib/gen/stream/generation-lock";
import { planSiteEffectsPatch } from "@/lib/gen/site-effects/patch.server";
import { SKETCH_EFFECT_IDS, SKETCH_MOTION_LEVELS } from "@/lib/alina-library/sketch/model";

export const runtime = "nodejs";

/**
 * The effect switch: turns one effect on one part (or on every part), or the
 * site's motion level, on or off in `lib/site-effects.ts` and saves it as a new
 * minor version through the quick-edit lane. No model call, no credits: the
 * lane is deterministic and charges nothing. Undo is the same route with the
 * reverse change (`undo` in the answer), or the version restore.
 */
const bodySchema = z.strictObject({
  baseVersionId: z.string().min(1).max(200),
  baseFilesRevision: z.string().min(1).max(128).nullable(),
  /**
   * Required and equal to `baseVersionId`: the switch only edits the version
   * the customer is looking at when it is still the chat's head, so a minor
   * from an older base never becomes the head over newer changes.
   */
  engineLatestKnownVersionId: z.string().min(1).max(200),
  change: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("effect"),
      part: z.string().regex(/^[\w*-]{1,64}$/).nullable(),
      effect: z.enum(SKETCH_EFFECT_IDS),
      enabled: z.boolean(),
    }),
    z.strictObject({
      kind: z.literal("motion"),
      motion: z.enum(SKETCH_MOTION_LEVELS),
    }),
  ]),
});

const INTEGRATIONS_MESSAGE = "Effekter ändras i designläget. Den här versionen är i integrationsläget.";

function statusForQuickEditFailure(reason: string): number {
  switch (reason) {
    case "base_busy":
    case "stale_base_version":
    case "stale_base_revision":
    case "integrations_base":
      return 409;
    case "lease_unavailable":
      return 503;
    case "unsafe_path":
    case "protected_path":
    case "binary_file":
      return 400;
    default:
      return 422;
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  // Own bucket (`RATE_LIMITS`): a save without a live preview starts a session.
  return withRateLimit(req, "site-effects:apply", async () => {
    try {
      const { chatId } = await ctx.params;

      const chat = await getEngineChatByIdForRequest(req, chatId);
      if (!chat) {
        return NextResponse.json({ ok: false, error: "Chat not found" }, { status: 404 });
      }

      const raw = await req.json().catch(() => null);
      const parsed = bodySchema.safeParse(raw);
      if (!parsed.success) {
        return NextResponse.json(
          { ok: false, error: "Invalid body", details: parsed.error.issues },
          { status: 400 },
        );
      }
      const { change } = parsed.data;

      const scoped = await getEngineVersionForChatByIdForRequest(req, chatId, parsed.data.baseVersionId);
      if (!scoped) {
        return NextResponse.json({ ok: false, error: "Base version not found for chat" }, { status: 404 });
      }
      const baseVersion = scoped.version;

      // The base must be the version the client shows and the chat's head:
      // anything else re-syncs instead of forking history. The save checks the
      // head again under the lock (`requirePreferredBase` below).
      const serverPreferred = (await getPreferredVersion(chatId)) ?? (await getLatestVersion(chatId));
      const serverPreferredId = serverPreferred?.id ?? null;
      if (parsed.data.engineLatestKnownVersionId !== baseVersion.id || baseVersion.id !== serverPreferredId) {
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
      if (parsed.data.baseFilesRevision !== baseFilesRevision) {
        return NextResponse.json(
          { ok: false, reason: "stale_base_revision", error: "stale_base_revision", baseFilesRevision },
          { status: 409 },
        );
      }
      if (baseFiles.length === 0) {
        return NextResponse.json({ ok: false, error: "Base version has no files" }, { status: 400 });
      }

      // The quick-edit lane declines integrations versions (`runQuickEdit`);
      // answer before the file is read, in Swedish.
      if (baseVersion.lifecycle_stage === "integrations") {
        return NextResponse.json(
          { ok: false, reason: "integrations_base", error: INTEGRATIONS_MESSAGE },
          { status: 409 },
        );
      }

      const patch = planSiteEffectsPatch(baseFiles, change);
      if (!patch.ok) {
        return NextResponse.json(
          { ok: false, reason: patch.reason, error: patch.message, baseFilesRevision },
          { status: 422 },
        );
      }
      if (patch.status === "no_change") {
        return NextResponse.json({
          ok: true,
          reason: "no_change",
          changed: 0,
          versionId: baseVersion.id,
          baseFilesRevision,
          filesRevision: baseFilesRevision,
        });
      }

      const appProjectId =
        typeof chat.project_id === "string" && chat.project_id.trim() ? chat.project_id.trim() : null;
      const result = await runQuickEdit({
        chatId,
        baseVersion,
        baseFiles,
        baseFilesRevision,
        requirePreferredBase: true,
        ops: [patch.op],
        appProjectId,
        summary: patch.summary,
      });

      if (!result.ok) {
        if (result.reason === "generation_in_progress") {
          return chatGenerationLockFailureResponse("held", { chatId: chat.id });
        }
        if (result.reason === "no_change") {
          return NextResponse.json({
            ok: true, reason: "no_change", changed: 0, versionId: baseVersion.id,
            baseFilesRevision, filesRevision: baseFilesRevision,
          });
        }
        const retryable = result.reason === "base_busy" || result.reason === "lease_unavailable";
        return NextResponse.json(
          {
            ok: false,
            reason: result.reason,
            error: result.reason === "integrations_base" ? INTEGRATIONS_MESSAGE : result.message,
            retryable,
            baseFilesRevision,
          },
          { status: statusForQuickEditFailure(result.reason), headers: retryable ? { "Retry-After": "3" } : undefined },
        );
      }

      return NextResponse.json({
        ok: true,
        changed: patch.changed,
        summary: patch.summary,
        undo: patch.undo,
        baseFilesRevision,
        versionId: result.versionId,
        filesRevision: result.filesRevision,
        messageId: result.messageId,
        changedFiles: result.changedPaths,
        previewUrl: result.previewUrl,
        previewSessionId: result.previewSessionId,
        lifecycleToken: result.lifecycleToken,
        previewMode: result.previewMode,
        ...(result.previewError ? { previewError: result.previewError } : {}),
      });
    } catch (err) {
      console.error("[site-effects] Unexpected error:", err);
      return NextResponse.json({ ok: false, error: "Effect switch failed" }, { status: 500 });
    }
  });
}
