import { NextRequest, NextResponse } from "next/server";
import JSZip from "jszip";
import { importedFileContentForExport } from "@/lib/import/extract-imported-archive";
import { extractContent } from "@/lib/backoffice/content-extractor";
import { generateBackofficeFiles } from "@/lib/backoffice/template-generator";
import { getCurrentUser } from "@/lib/auth/auth";
import { withRateLimit } from "@/lib/rate-limit";
import { refuseCampaignAccountDownload } from "@/lib/kostnadsfri/campaign-account-guard";
import { sanitizeProjectPath } from "@/lib/utils/path-utils";
import { getEngineVersionForChatByIdForRequest } from "@/lib/tenant";
import { parseCodeFilesFromFilesJson } from "@/lib/gen/version-manager";
import { buildPortableExportProject } from "@/lib/gen/export/build-portable-export-project";
import { trackSiteDownload } from "@/lib/analytics/track-site-download";

const MAX_DOWNLOAD_ID_CHARS = 128;
const MAX_BACKOFFICE_PASSWORD_CHARS = 256;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Download endpoint with optional backoffice injection
 *
 * Supports both GET (without password) and POST (with password for security).
 * GET refuses a `password` parameter outright (400) so it never travels in a URL.
 *
 * GET params: chatId, versionId, includeBackoffice
 * POST body: { chatId, versionId, includeBackoffice, password }
 */

async function buildZipBufferFromEngineVersion(
  request: NextRequest,
  chatId: string,
  versionId: string,
): Promise<ArrayBuffer | null> {
  const scopedVersion = await getEngineVersionForChatByIdForRequest(request, chatId, versionId);
  if (!scopedVersion) {
    return null;
  }
  const files = parseCodeFilesFromFilesJson(scopedVersion.version.files_json);
  if (!files || files.length === 0) {
    return null;
  }
  // GitHub export and ZIP download share this exact portable artifact builder.
  const completeProject = await buildPortableExportProject(files, chatId);
  const zip = new JSZip();
  for (const file of completeProject) {
    const path = typeof file.path === "string" ? file.path.trim() : "";
    if (!path || typeof file.content !== "string") continue;
    zip.file(path, importedFileContentForExport(path, file.content, file.language));
  }
  return zip.generateAsync({ type: "arraybuffer" });
}

async function processDownload(
  request: NextRequest,
  chatId: string,
  versionId: string,
  includeBackoffice: boolean,
  password?: string,
): Promise<NextResponse> {
  try {
    let zipBuffer: ArrayBuffer | null;
    try {
      zipBuffer = await buildZipBufferFromEngineVersion(request, chatId, versionId);
    } catch (downloadError) {
      const errorMessage = downloadError instanceof Error ? downloadError.message : "Okänt fel";
      console.error("[API/download] Failed to build ZIP:", errorMessage);
      return NextResponse.json(
        { success: false, error: "Nedladdning misslyckades." },
        { status: 500 },
      );
    }
    if (!zipBuffer) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Version hittades inte eller saknar sparade filer (own-engine). Kontrollera chatId och versionId.",
        },
        { status: 404 },
      );
    }

    if (!includeBackoffice) {
      return new NextResponse(zipBuffer, {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="sajtmaskin-${chatId}.zip"`,
        },
      });
    }

    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(zipBuffer);
    } catch (zipError) {
      const errorMessage = zipError instanceof Error ? zipError.message : "Okänt fel";
      console.error("[API/download] Failed to load ZIP:", errorMessage);
      return NextResponse.json(
        { success: false, error: "Ogiltig ZIP-fil." },
        { status: 400 },
      );
    }

    const codeFiles: { name: string; content: string }[] = [];
    const filePromises: Promise<void>[] = [];

    zip.forEach((relativePath, file) => {
      const normalizedZipPath = relativePath.split("\\").join("/");
      const safeName = sanitizeProjectPath(normalizedZipPath);
      if (!safeName) {
        console.warn(
          `[API/download] Skipping unsafe zip path: ${JSON.stringify(relativePath.slice(0, 200))}`,
        );
        return;
      }
      if (
        !file.dir &&
        (safeName.endsWith(".tsx") ||
          safeName.endsWith(".ts") ||
          safeName.endsWith(".jsx") ||
          safeName.endsWith(".js"))
      ) {
        filePromises.push(
          file
            .async("string")
            .then((content) => {
              codeFiles.push({ name: safeName, content });
            })
            .catch((error) => {
              console.warn(`[API/download] Failed to read file ${relativePath}:`, error);
            }),
        );
      }
    });

    await Promise.all(filePromises);

    const MAX_COMBINED_CODE_SIZE = 5 * 1024 * 1024;
    let combinedCode = codeFiles.map((f) => f.content).join("\n\n");
    if (combinedCode.length > MAX_COMBINED_CODE_SIZE) {
      combinedCode = combinedCode.substring(0, MAX_COMBINED_CODE_SIZE);
    }
    const manifest = extractContent(combinedCode, codeFiles);

    const backofficePassword = password && password.trim().length > 0 ? password.trim() : undefined;
    const backoffice = generateBackofficeFiles(manifest, backofficePassword);

    for (const file of backoffice.files) {
      zip.file(file.path, importedFileContentForExport(file.path, file.content));
    }

    zip.file(".env.example", backoffice.envExample);
    zip.file("BACKOFFICE-SETUP.md", backoffice.setupInstructions);

    const newZipBuffer = await zip.generateAsync({
      type: "arraybuffer",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });

    return new NextResponse(newZipBuffer, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="sajtmaskin-${chatId}-with-backoffice.zip"`,
      },
    });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    console.error("[API/download] Unexpected error:", errorMessage);
    return NextResponse.json(
      { success: false, error: "Nedladdning misslyckades." },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  return withRateLimit(request, "download:create", async () => {
    const user = await getCurrentUser(request);
    if (!user) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }
    // Kampanjkontot registreras först (ägarbeslut 2026-12-08).
    const refused = await refuseCampaignAccountDownload(request, user);
    if (refused) return refused;

    try {
      const body = asRecord(await request.json().catch(() => null));
      if (!body) {
        return NextResponse.json(
          { success: false, error: "Invalid request body" },
          { status: 400 },
        );
      }
      const { chatId, versionId, includeBackoffice, password } = body;

      if (
        typeof chatId !== "string" ||
        !chatId.trim() ||
        chatId.length > MAX_DOWNLOAD_ID_CHARS ||
        typeof versionId !== "string" ||
        !versionId.trim() ||
        versionId.length > MAX_DOWNLOAD_ID_CHARS
      ) {
        return NextResponse.json(
          { success: false, error: "chatId and versionId are required" },
          { status: 400 },
        );
      }
      if (
        (includeBackoffice !== undefined && typeof includeBackoffice !== "boolean") ||
        (password !== undefined &&
          password !== null &&
          (typeof password !== "string" || password.length > MAX_BACKOFFICE_PASSWORD_CHARS))
      ) {
        return NextResponse.json(
          { success: false, error: "Invalid download options" },
          { status: 400 },
        );
      }

      const response = await processDownload(
        request,
        chatId.trim(),
        versionId.trim(),
        includeBackoffice === true,
        typeof password === "string" ? password : undefined,
      );
      if (response.ok) trackSiteDownload(request, "zip", user.id);
      return response;
    } catch (error) {
      console.error("[API/download] POST error:", error);
      return NextResponse.json({ success: false, error: "Invalid request body" }, { status: 400 });
    }
  });
}

export async function GET(request: NextRequest) {
  return withRateLimit(request, "download:create", async () => {
    const searchParams = request.nextUrl.searchParams;
    // F-22: ett lösenord i adressen hamnar i webbläsarhistorik, loggar och
    // Referer. GET tar det aldrig emot; backoffice med lösenord går via POST.
    if (searchParams.has("password")) {
      return NextResponse.json(
        {
          success: false,
          error: "Lösenordet får inte skickas i adressen. Skicka det i en POST-begäran.",
        },
        { status: 400 },
      );
    }

    const user = await getCurrentUser(request);
    if (!user) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }
    // Kampanjkontot registreras först (ägarbeslut 2026-12-08).
    const refused = await refuseCampaignAccountDownload(request, user);
    if (refused) return refused;

    const chatId = searchParams.get("chatId");
    const versionId = searchParams.get("versionId");
    const includeBackoffice = searchParams.get("includeBackoffice") === "true";

    if (
      !chatId ||
      chatId.length > MAX_DOWNLOAD_ID_CHARS ||
      !versionId ||
      versionId.length > MAX_DOWNLOAD_ID_CHARS
    ) {
      return NextResponse.json(
        { success: false, error: "chatId and versionId are required" },
        { status: 400 },
      );
    }

    const response = await processDownload(request, chatId, versionId, includeBackoffice);
    if (response.ok) trackSiteDownload(request, "zip", user.id);
    return response;
  });
}
