import { NextResponse } from "next/server";
import { previewUrlField } from "@/lib/api/preview-url-contract";
import { getEngineVersionForChatByIdForRequest } from "@/lib/tenant";
import { validateFiles, formatIssuesForDisplay, fixCssIssues } from "@/lib/utils/css-validator";
import { z } from "zod";
import { rewriteVersionFiles } from "@/lib/gen/autofix/rewrite-version-files";
import { versionBusyResponseIfLeaseHeld } from "@/lib/api/version-busy-response";

export const runtime = "nodejs";

const validateRequestSchema = z.object({
  versionId: z.string().min(1),
  autoFix: z.boolean().optional().default(false),
});

export async function POST(req: Request, { params }: { params: Promise<{ chatId: string }> }) {
  try {
    const { chatId } = await params;

    const body = await req.json().catch(() => ({}));
    const validation = validateRequestSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: "Validation failed", details: validation.error.issues },
        { status: 400 },
      );
    }

    const { versionId, autoFix } = validation.data;

    const scopedVersion = await getEngineVersionForChatByIdForRequest(req, chatId, versionId);
    if (!scopedVersion) {
      return NextResponse.json({ error: "Version not found for chat" }, { status: 404 });
    }
    // Bound to the files it read: a parallel normalize-text or a customer edit
    // makes the write re-read and re-validate the new content instead.
    const outcome = await rewriteVersionFiles(scopedVersion.version.id, (codeFiles) => {
      const filePairs = codeFiles.map((f) => ({ name: f.path, content: f.content }));
      const results = validateFiles(filePairs);
      const hasErrors = results.some((r) => r.issues.some((i) => i.severity === "error"));
      if (results.length === 0 || !autoFix || !hasErrors) return { result: { results, hasErrors } };
      const updatedFiles = codeFiles.map((file) => {
        const result = results.find((r) => r.fileName === file.path);
        const errorIssues = result
          ? result.issues.filter(
              (issue) => issue.severity === "error" && Boolean(issue.suggestion),
            )
          : [];
        if (errorIssues.length > 0) {
          return { ...file, content: fixCssIssues(file.content, errorIssues) };
        }
        return file;
      });
      // An identical file set is not a fix: never invalidate the verdict for it.
      const changed = updatedFiles.some((file, i) => file.content !== codeFiles[i]?.content);
      return { result: { results, hasErrors }, ...(changed ? { updatedFiles } : {}) };
    });

    if (outcome.kind === "not_persisted") {
      // Bugbot on #507: never answer `fixed: true` when the write no-op'd
      // (missing row / degraded guard) — the fix was NOT persisted.
      return NextResponse.json({ error: "Failed to persist CSS fixes" }, { status: 500 });
    }
    if (outcome.kind !== "no_files") {
      const { results, hasErrors } = outcome.result;

      if (results.length === 0) {
        return NextResponse.json({
          valid: true,
          issues: [],
          message: "All CSS files are valid",
        });
      }

      if (outcome.kind === "written") {
        const fixedIssueCount = results.reduce(
          (sum, result) =>
            sum +
            result.issues.filter(
              (issue) => issue.severity === "error" && Boolean(issue.suggestion),
            ).length,
          0,
        );

        return NextResponse.json({
          valid: false,
          issues: results,
          fixed: true,
          message: `Fixed ${fixedIssueCount} CSS issues`,
          ...previewUrlField(null),
          formattedIssues: formatIssuesForDisplay(results),
        });
      }

      return NextResponse.json({
        valid: !hasErrors,
        issues: results,
        fixed: false,
        // Verify/repair already judged these files: the fix is not written so
        // the verdict stays, and the client must not start an AI autofix for it.
        ...(outcome.kind === "verdict_kept" ? { verdictKept: true } : {}),
        message: hasErrors
          ? `Found ${results.reduce((sum, r) => sum + r.issues.filter((i) => i.severity === "error").length, 0)} CSS errors that may cause Tailwind v4 runtime issues`
          : "Found warnings but no critical errors",
        formattedIssues: formatIssuesForDisplay(results),
      });
    }

    return NextResponse.json(
      {
        valid: true,
        issues: [],
        message: "No files to validate",
      },
      { status: 404 },
    );
  } catch (err) {
    // A verify/repair job owns the version lease → retryable 409, no CSS fix
    // was written (the atomic guard in updateVersionFiles no-op'd).
    const busy = versionBusyResponseIfLeaseHeld(err);
    if (busy) return busy;
    console.error("CSS validation error:", err);
    return NextResponse.json({ error: "Validation failed" }, { status: 500 });
  }
}
