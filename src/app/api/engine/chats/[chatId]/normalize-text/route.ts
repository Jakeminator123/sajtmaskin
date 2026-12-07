import { NextResponse } from "next/server";
import { previewUrlField } from "@/lib/api/preview-url-contract";
import { z } from "zod";
import { getEngineVersionForChatByIdForRequest } from "@/lib/tenant";
import { normalizeUnicodeEscapes } from "@/lib/utils/unicode-normalizer";
import { rewriteVersionFiles } from "@/lib/gen/autofix/rewrite-version-files";
import { versionBusyResponseIfLeaseHeld } from "@/lib/api/version-busy-response";

export const runtime = "nodejs";

const normalizeRequestSchema = z.object({
  versionId: z.string().min(1),
  autoFix: z.boolean().optional().default(false),
});

export async function POST(req: Request, { params }: { params: Promise<{ chatId: string }> }) {
  try {
    const { chatId } = await params;

    const body = await req.json().catch(() => ({}));
    const parsed = normalizeRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Validation failed", details: parsed.error.issues },
        { status: 400 },
      );
    }

    const { versionId, autoFix } = parsed.data;

    const scopedVersion = await getEngineVersionForChatByIdForRequest(req, chatId, versionId);
    if (!scopedVersion) {
      return NextResponse.json({ error: "Version not found for chat" }, { status: 404 });
    }
    // Bound to the files it read: a parallel validate-css or a customer edit
    // makes the write re-read and normalize the new content instead.
    const outcome = await rewriteVersionFiles(scopedVersion.version.id, (files) => {
      let changedFiles = 0;
      let replacements = 0;
      const updatedFiles = files.map((file) => {
        if (typeof file?.content !== "string") return file;
        const { output, summary } = normalizeUnicodeEscapes(file.content);
        if (summary.changed) {
          changedFiles += 1;
          replacements += summary.replacements;
        }
        return { ...file, content: output };
      });
      return {
        result: { changedFiles, replacements },
        ...(autoFix && changedFiles > 0 ? { updatedFiles } : {}),
      };
    });

    if (outcome.kind === "unchanged" || outcome.kind === "verdict_kept") {
      const { changedFiles, replacements } = outcome.result;
      return NextResponse.json({
        normalized: true,
        changed: changedFiles > 0,
        changedFiles,
        replacements,
        // Verify/repair already judged these files: a cosmetic fix must not
        // reset that verdict, so the escapes are reported but left in place.
        ...(outcome.kind === "verdict_kept" ? { verdictKept: true } : {}),
        message: changedFiles > 0 ? "Unicode escapes detected" : "No unicode escapes found",
      });
    }
    if (outcome.kind === "not_persisted") {
      // Bugbot on #507: never answer `normalized: true` when the write
      // no-op'd — the normalization was NOT persisted.
      return NextResponse.json({ error: "Failed to persist normalized files" }, { status: 500 });
    }
    if (outcome.kind === "written") {
      return NextResponse.json({
        normalized: true,
        changed: true,
        ...outcome.result,
        fixed: true,
        ...previewUrlField(null),
      });
    }

    return NextResponse.json(
      {
        normalized: true,
        changed: false,
        changedFiles: 0,
        replacements: 0,
        message: "No files to normalize",
      },
      { status: 404 },
    );
  } catch (err) {
    // A verify/repair job owns the version lease → retryable 409, nothing was
    // written (the atomic guard in updateVersionFiles no-op'd).
    const busy = versionBusyResponseIfLeaseHeld(err);
    if (busy) return busy;
    console.error("Unicode normalization error:", err);
    return NextResponse.json({ error: "Normalization failed" }, { status: 500 });
  }
}
