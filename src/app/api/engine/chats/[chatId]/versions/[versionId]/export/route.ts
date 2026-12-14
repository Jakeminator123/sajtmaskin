import { NextResponse } from "next/server";
import { importedFileContentForExport } from "@/lib/import/extract-imported-archive";
import { withRateLimit } from "@/lib/rate-limit";
import { refuseCampaignAccountDownload } from "@/lib/kostnadsfri/campaign-account-guard";
import { getEngineVersionForChatByIdForRequest } from "@/lib/tenant";
import { getVersionFiles } from "@/lib/gen/version-manager";
import {
  buildExportableProject,
  chatUsesVerbatimRepo,
} from "@/lib/gen/export/build-exportable-project";
import { sanitizeEnvSecretsForPublicExport } from "@/lib/gen/export/sanitize-public-export";
import { stripGeneratedEnvLocalForZip } from "@/lib/gen/export/strip-env-local-for-zip";

export const runtime = "nodejs";

/**
 * GET: ZIP av versionen utan hemligheter, för att dela med någon annan.
 *
 * Bugglistan F-12: rutten laddade tidigare upp hela källkoden som en publik
 * blob (`put(..., { access: "public" })`) och knappen hette «Exportera bilder
 * till bildlagring». Nu svarar rutten med filen direkt, bara till den inloggade
 * ägaren (samma ägarkontroll som «Ladda ner som ZIP»), och inget lämnar
 * servern publikt. Env-värden tas fortfarande bort, eftersom filen är tänkt att
 * delas vidare. Bara zip stöds: `format` med annat värde nekas i stället för
 * att tyst ignoreras.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ chatId: string; versionId: string }> },
) {
  return withRateLimit(req, "blob:export", async () => {
    try {
      // Kampanjkontot registreras först (ägarbeslut 2026-12-08).
      const refused = await refuseCampaignAccountDownload(req);
      if (refused) return refused;

      const format = new URL(req.url).searchParams.get("format");
      if (format !== null && format !== "zip") {
        return NextResponse.json({ error: "Bara zip stöds." }, { status: 400 });
      }

      const { chatId, versionId } = await ctx.params;
      const scopedVersion = await getEngineVersionForChatByIdForRequest(req, chatId, versionId);
      if (!scopedVersion) {
        return NextResponse.json({ error: "Version not found for chat" }, { status: 404 });
      }
      const codeFiles = await getVersionFiles(scopedVersion.version.id);
      if (!codeFiles || codeFiles.length === 0) {
        return NextResponse.json({ error: "No files found for version" }, { status: 404 });
      }
      // Imported repos (v0-templates / ZIP imports) export verbatim — no
      // scaffold merge / baseline dep pins on top of the template's stack.
      const verbatimRepo = await chatUsesVerbatimRepo(chatId);
      // B11: the file is meant to be shared, so strip secret values from any
      // `.env*` file before zipping (the plain «Ladda ner som ZIP» keeps full
      // content). Then drop the verify-lane placeholder `.env.local` entirely
      // from the artifact (compose AFTER sanitize).
      const completeProject = stripGeneratedEnvLocalForZip(
        sanitizeEnvSecretsForPublicExport(
          await buildExportableProject(codeFiles, { verbatimRepo }),
        ),
      );
      const JSZip = (await import("jszip")).default;
      const zip = new JSZip();
      for (const file of completeProject) {
        zip.file(file.path, importedFileContentForExport(file.path, file.content, file.language));
      }

      const buffer = await zip.generateAsync({ type: "nodebuffer" });
      const filename = `version-${scopedVersion.version.id.slice(0, 8)}-utan-hemligheter.zip`;
      return new Response(new Uint8Array(buffer), {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "private, no-store",
        },
      });
    } catch (err) {
      console.error("Version export error:", err);
      return NextResponse.json({ error: "Failed to export version" }, { status: 500 });
    }
  });
}
