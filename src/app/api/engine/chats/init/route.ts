import {
  checkProjectCapForFirstChat,
  createFirstChatWithinProjectCap,
} from "@/lib/projects/project-cap";
import {
  isPaidProjectTier,
  projectLimitResponseBody,
  type ProjectCapOwner,
} from "@/lib/projects/project-limit";
import { NextResponse } from "next/server";
import { withRateLimit } from "@/lib/rate-limit";
import { z } from "zod/v4";
import {
  allocateProjectId,
  createProject as createAppProject,
  saveProjectData,
} from "@/lib/db/services/projects";
import * as chatRepo from "@/lib/db/chat-repository-pg";
import { getCurrentUser } from "@/lib/auth/auth";
import { ensureSessionIdFromRequest } from "@/lib/auth/session";
import { prepareCredits } from "@/lib/credits/server";
import { resolveAppProjectIdForRequest } from "@/lib/tenant";
import { resolveNewBuildDefaultTier } from "@/lib/credits/pricing";
import { resolveEngineModelId } from "@/lib/models/selection";
import type { CodeFile } from "@/lib/gen/parser";
import { startPreviewSession } from "@/lib/gen/preview/preview-session";
import { buildPreviewEnvLocalContents } from "@/lib/gen/preview/env-local";
import { applyPreviewOnlyRulesToFiles, prepareVerbatimPreviewFiles } from "@/lib/gen/preview/preview-only-files";
import { previewUrlField } from "@/lib/api/preview-url-contract";
import { normalizeImportedRepoFiles } from "@/lib/templates/normalize-imported-package-json";
import { buildImportedRepoBaselineSnapshot } from "@/lib/templates/imported-repo-contract";
import {
  persistImportedRepoInitialization,
  recordImportedRepoPreviewOutcome,
} from "@/lib/templates/imported-repo-initialization";
import {
  decodeLocalZipContent,
  extractImportedFilesFromZip,
  findPrimaryImportedFile,
  hasUsableImportedSource,
} from "@/lib/import/extract-imported-archive";
import { validateFilesJson } from "../../../../../../preview-host/src/files-contract.js";
import { ImportInitError, importErrorJson } from "@/lib/import/github-import-errors";
import {
  assertPrivateGithubAccess,
  downloadGithubZipBuffer,
  downloadZipBufferFromUrl,
  resolveGithubImport,
} from "@/lib/import/github-import-transport";
import {
  MAX_GITHUB_IMPORT_URL_LENGTH,
  MAX_GITHUB_REF_LENGTH,
  MAX_REMOTE_ARCHIVE_BYTES,
  type ImportInitPreview,
  type ImportInitSuccess,
} from "@/lib/import/import-init-contract";

export const runtime = "nodejs";

const initChatSchema = z.object({
  source: z.union([
    z.object({
      type: z.literal("github"),
      url: z.string().url("Invalid GitHub URL").max(MAX_GITHUB_IMPORT_URL_LENGTH),
      branch: z.string().max(MAX_GITHUB_REF_LENGTH).optional(),
      preferZip: z.boolean().optional(),
    }),
    z.object({
      type: z.literal("zip"),
      content: z.string().min(1, "ZIP content is required"),
    }),
    z.object({
      type: z.literal("zip"),
      url: z.string().url("Invalid ZIP URL").max(MAX_GITHUB_IMPORT_URL_LENGTH),
    }),
  ]),
  message: z.string().max(4_000).optional(),
  projectId: z.string().max(200).optional(),
  lockConfigFiles: z.boolean().default(false),
  lockedFiles: z.array(z.string().min(1).max(500)).max(100).optional(),
});

function toErrorResponse(
  error: ImportInitError,
  attachSessionCookie: (response: Response) => Response,
) {
  return attachSessionCookie(NextResponse.json(importErrorJson(error), { status: error.status }));
}

async function prepareImportedPreviewTransport(
  files: CodeFile[],
  appProjectId: string,
  includeStoredProjectEnvVars: boolean,
): Promise<{ envLocalContents: string }> {
  const previewFiles = prepareVerbatimPreviewFiles(applyPreviewOnlyRulesToFiles(files));
  const runtimeFiles = previewFiles.map((file) => ({ name: file.path, content: file.content }));
  const filesJson = Object.fromEntries(runtimeFiles.map((file) => [file.name, file.content]));
  const envLocalContents = await buildPreviewEnvLocalContents({
    appProjectId,
    includeStoredProjectEnvVars,
    generatedEnvLocal: null,
    scopePlaceholdersToFiles: runtimeFiles,
  });
  filesJson[".env.local"] = envLocalContents;
  validateFilesJson(filesJson, "filesJson");
  return { envLocalContents };
}

export async function POST(req: Request) {
  const session = ensureSessionIdFromRequest(req);
  const sessionId = session.sessionId;
  const attachSessionCookie = (response: Response) => {
    const setCookies = session.setCookies ?? (session.setCookie ? [session.setCookie] : []);
    for (const setCookie of setCookies) {
      response.headers.append("Set-Cookie", setCookie);
    }
    return response;
  };
  return withRateLimit(req, "chat:create", async () => {
    try {
      const body = await req.json().catch(() => ({}));

      const validationResult = initChatSchema.safeParse(body);
      if (!validationResult.success) {
        return attachSessionCookie(
          NextResponse.json(
            {
              success: false,
              error: "Ogiltiga importuppgifter.",
              code: "validation_failed",
              step: "parse",
              details: validationResult.error.issues,
            },
            { status: 400 },
          ),
        );
      }

      const { source, message, projectId, lockConfigFiles, lockedFiles } = validationResult.data;
      const user = await getCurrentUser(req);
      if (!user) {
        return attachSessionCookie(
          NextResponse.json(
            {
              success: false,
              error: "Skapa ett konto eller logga in för att importera ett projekt.",
              code: "auth_required",
              step: "auth",
              requiresAuth: true,
            },
            { status: 401 },
          ),
        );
      }
      const configLockedFiles =
        lockedFiles ||
        (lockConfigFiles
          ? [
              "package.json",
              "tsconfig.json",
              "next.config.js",
              "next.config.mjs",
              "tailwind.config.cjs",
              "tailwind.config.js",
              ".env",
              ".env.local",
              ".gitignore",
            ]
          : []);
      const lockedSet = new Set(configLockedFiles.map((p) => p.replace(/^\.?\//, "")));
      const trimmedMessage = message?.trim() || "";

      const resolvedProjectId = projectId
        ? await resolveAppProjectIdForRequest(req, { appProjectId: projectId }, { sessionId })
        : null;
      if (projectId && !resolvedProjectId) {
        return toErrorResponse(
          new ImportInitError({
            message: "Projektet hittades inte eller är inte tillgängligt för den här sessionen.",
            code: "project_not_found",
            step: "persist",
            status: 404,
          }),
          attachSessionCookie,
        );
      }

      // SM-133: importen ger projektet (eller ett nytt) dess första chatt. Pröva
      // taket innan arkivet hämtas och innan krediter förbereds.
      const importCapOwner: ProjectCapOwner = {
        userId: user.id,
        sessionId: sessionId || null,
        isPaidUser: isPaidProjectTier(user),
      };
      const earlyProjectCap = await checkProjectCapForFirstChat(resolvedProjectId, importCapOwner);
      if (!earlyProjectCap.allowed) {
        return attachSessionCookie(
          NextResponse.json(projectLimitResponseBody(earlyProjectCap), { status: 403 }),
        );
      }

      let importLabel = `ZIP Import ${new Date().toISOString().slice(0, 10)}`;
      let importedFiles: CodeFile[] = [];

      if (source.type === "github") {
        const resolved = await resolveGithubImport({
          url: source.url,
          explicitBranch: source.branch,
          token: user.github_token || null,
        });
        assertPrivateGithubAccess({
          isPrivate: resolved.private,
          token: resolved.accessToken,
        });

        const zipBuffer = await downloadGithubZipBuffer({
          repo: resolved.repo,
          commitSha: resolved.commitSha,
          token: resolved.accessToken,
          maxBytes: MAX_REMOTE_ARCHIVE_BYTES,
        });

        importedFiles = await extractImportedFilesFromZip(zipBuffer);
        importLabel = `Import: ${resolved.repo.owner}/${resolved.repo.repo}`;
      } else {
        const zipBuffer =
          "content" in source
            ? decodeLocalZipContent(source.content)
            : await downloadZipBufferFromUrl({
                url: source.url,
                maxBytes: MAX_REMOTE_ARCHIVE_BYTES,
              });
        importedFiles = await extractImportedFilesFromZip(zipBuffer);
      }

      if (importedFiles.length === 0) {
        return toErrorResponse(
          new ImportInitError({
            message:
              "Inga stödda filer hittades i arkivet. Importen tar med kod, config, stil, markdown samt vanliga bilder och typsnitt.",
            code: "zip_empty",
            step: "extract",
            status: 400,
          }),
          attachSessionCookie,
        );
      }
      if (!hasUsableImportedSource(importedFiles)) {
        return toErrorResponse(
          new ImportInitError({
            message:
              "Arkivet innehåller assets men ingen användbar källfil. Lägg till exempelvis HTML, MDX, JavaScript eller TypeScript.",
            code: "zip_invalid",
            step: "extract",
            status: 400,
          }),
          attachSessionCookie,
        );
      }

      const importNormalize = normalizeImportedRepoFiles(importedFiles);
      if (importNormalize.applied.length > 0) {
        console.info(
          "[API /engine/chats/init] Normalize applied on import:",
          importNormalize.applied.join("; "),
        );
        importedFiles = importNormalize.files;
      }
      if (importNormalize.conflicts.length > 0) {
        console.warn(
          "[API /engine/chats/init] Imported package.json is an npm ERESOLVE tree; publish will be blocked:",
          importNormalize.conflicts
            .map((conflict) => `${conflict.nextRange} + ${conflict.reactRange}`)
            .join("; "),
        );
      }
      const previewAppProjectId = resolvedProjectId ?? allocateProjectId();
      let preparedPreviewEnvLocalContents: string;
      try {
        ({ envLocalContents: preparedPreviewEnvLocalContents } =
          await prepareImportedPreviewTransport(
            importedFiles,
            previewAppProjectId,
            resolvedProjectId != null,
          ));
      } catch {
        return toErrorResponse(
          new ImportInitError({
            message: "Importerat projekt överskrider preview-hostens filbudget.",
            code: "zip_too_large",
            step: "extract",
            status: 413,
          }),
          attachSessionCookie,
        );
      }

      // Importen drar bara det fasta priset och etablerar ingen version för
      // tokenavräkning, så grinden kräver det fasta priset och inte byggets
      // startkrav (H19 D4, samma som planläget i H03).
      const creditCheck = await prepareCredits(
        req,
        "prompt.create",
        { modelId: "pro" },
        { sessionId, fixedPriceOnly: true },
      );
      if (!creditCheck.ok) {
        return attachSessionCookie(creditCheck.response);
      }

      const project =
        resolvedProjectId != null
          ? { id: resolvedProjectId }
          : await createAppProject(
              importLabel,
              "import",
              source.type === "github"
                ? `Imported from ${source.url}`
                : "Imported from ZIP archive",
              user ? undefined : sessionId || undefined,
              user?.id,
              { preallocatedId: previewAppProjectId },
            );

      // H19 D3: den importerade chattens nivå är förvalet för ett nytt bygge.
      // Nästa debiterbara steg är kundens första ändring, så förvalet Hög
      // (igen sedan 2026-12-11) väljs när saldot efter importen (eller kontots
      // gratisversioner) räcker till en ändring på Hög, annars den högsta nivå
      // som räcker (Mellan, sedan Låg). Startkraven räknas med samma
      // prislista som grinden just läste, inte med standardpriserna.
      const importTier = resolveNewBuildDefaultTier({
        action: "prompt.refine",
        balance: user.diamonds - (creditCheck.isTest ? 0 : creditCheck.cost),
        freeGenerationAvailable: user.free_generation_available,
        unlimited: creditCheck.isTest,
        overrides: creditCheck.creditActionPrices,
      });
      const engineModel = resolveEngineModelId(importTier);
      const createdChat = await createFirstChatWithinProjectCap({
        projectId: project.id,
        owner: importCapOwner,
        createChat: (database) =>
          chatRepo.createChat(project.id, engineModel, undefined, undefined, { database, modelTier: importTier }),
      });
      if (createdChat.status === "project_limit") {
        return attachSessionCookie(
          NextResponse.json(projectLimitResponseBody(createdChat.denial), { status: 403 }),
        );
      }
      const chat = createdChat.chat;
      if (trimmedMessage) {
        await chatRepo.addMessage(chat.id, "user", trimmedMessage);
      }
      const assistantSummary = trimmedMessage
        ? "Projektet importerades till own-engine och ar redo for vidare andringar. Din startinstruktion sparades i chatten, men har inte korsts automatiskt an."
        : "Projektet importerades till own-engine och ar redo for vidare andringar.";
      const assistantMessage = await chatRepo.addMessage(chat.id, "assistant", assistantSummary);
      // G6: the customer's own code (ZIP or GitHub), so the version gets its
      // own record of a customer save, and every follow-up build on it carries
      // it: a free system autofix is then never verified on this code.
      const version = await chatRepo.createDraftVersion(
        chat.id,
        assistantMessage.id,
        JSON.stringify(importedFiles),
        undefined,
        { editKind: "imported_repo", customerFiles: true },
      );
      const importedRepoOrigin = { kind: source.type } as const;
      const importedRepoBaseline = buildImportedRepoBaselineSnapshot({
        files: importedFiles,
        origin: importedRepoOrigin,
        versionId: version.id,
        filesRevision: version.files_revision ?? null,
      });
      await persistImportedRepoInitialization({
        chatId: chat.id,
        versionId: version.id,
        filesRevision: version.files_revision ?? null,
        model: engineModel,
        // Den här skrivningen ersätter chattens snapshot. Utan nivån här
        // tappas den, och chatten läses sedan tillbaka via modellnamnet som
        // en annan nivå (Hög blir Extra hög, Låg blir Mellan).
        modelTier: importTier,
        buildIntent: null,
        files: importedFiles,
        origin: importedRepoOrigin,
        baseline: importedRepoBaseline,
      });

      await saveProjectData({
        project_id: project.id,
        chat_id: chat.id,
        demo_url: null,
        current_code: findPrimaryImportedFile(importedFiles),
        files: importedFiles.map((file) => ({
          name: file.path,
          content: file.content,
          language: file.language,
          locked: lockedSet.has(file.path.replace(/^\.?\//, "")),
        })),
        messages: (await chatRepo.getChat(chat.id))?.messages ?? [],
        meta_patch: {
          source: "import-init:own-engine",
          importSource: source.type,
          importLockedFiles: configLockedFiles,
        },
      });

      try {
        // Fasta drag får aldrig ge minussaldo (H03); ett kapplöpt drag loggas.
        await creditCheck.commit({ rejectIfNegative: true });
      } catch (error) {
        console.error("[credits] Failed to charge init:", error);
      }

      let preview: ImportInitPreview = {
        status: "failed",
        runtimeReady: false,
        retryable: true,
        message:
          "Preview kunde inte startas. Använd Försök igen i buildern — ingen ny import behövs.",
      };
      let previewUrl: string | null = null;

      try {
        const previewSessionStarted = await startPreviewSession(importedFiles, {
          chatId: chat.id,
          appProjectId: project.id,
          preparedEnvLocalContents: preparedPreviewEnvLocalContents,
          versionIdForSession: version.id,
          filesRevisionForSession: version.files_revision,
          skipRepair: true,
          skipProjectScaffold: true,
        });
        if (!previewSessionStarted.ok) {
          await recordImportedRepoPreviewOutcome({
            versionId: version.id,
            outcome: "failed",
          });
          preview = {
            status: "failed",
            runtimeReady: false,
            retryable: true,
            message: `Preview kunde inte startas (${previewSessionStarted.error.stage}). Använd Försök igen i buildern — ingen ny import behövs.`,
          };
        } else {
          previewUrl = previewSessionStarted.result.previewUrl?.trim() || null;
          if (!previewUrl) {
            await recordImportedRepoPreviewOutcome({
              versionId: version.id,
              outcome: "failed",
            });
            preview = {
              status: "failed",
              runtimeReady: false,
              retryable: true,
              message:
                "Preview startade utan adress. Använd Försök igen i buildern — ingen ny import behövs.",
            };
          } else {
            const runtimeReady = previewSessionStarted.result.runtimeReady === true;
            await recordImportedRepoPreviewOutcome({
              versionId: version.id,
              filesRevision:
                previewSessionStarted.result.filesRevision ?? version.files_revision ?? null,
              outcome: runtimeReady ? "runtime-ready" : "pending",
            });
            await chatRepo.updateVersionPreviewUrl(version.id, previewUrl);
            await saveProjectData({
              project_id: project.id,
              chat_id: chat.id,
              demo_url: previewUrl,
              meta_patch: {
                source: "import-init:own-engine",
                importSource: source.type,
                importLockedFiles: configLockedFiles,
              },
            });
            preview = {
              status: runtimeReady ? "ready" : "starting",
              runtimeReady,
              retryable: !runtimeReady,
              ...(runtimeReady
                ? {}
                : { message: "Importen är sparad. Preview startar i buildern." }),
            };
          }
        }
      } catch (previewError) {
        console.error("[API /engine/chats/init] Preview after persist failed:", previewError);
        try {
          await recordImportedRepoPreviewOutcome({
            versionId: version.id,
            outcome: "failed",
          });
        } catch (outcomeError) {
          console.error("[API /engine/chats/init] Failed to record preview outcome:", outcomeError);
        }
        previewUrl = null;
        preview = {
          status: "failed",
          runtimeReady: false,
          retryable: true,
          message:
            "Preview kunde inte startas. Använd Försök igen i buildern — ingen ny import behövs.",
        };
      }

      const payload: ImportInitSuccess = {
        success: true,
        id: chat.id,
        chatId: chat.id,
        versionId: version.id,
        ...previewUrlField(previewUrl),
        preview,
        projectId: project.id,
        source: source.type,
        lockedFiles: configLockedFiles,
      };

      return attachSessionCookie(NextResponse.json(payload));
    } catch (err) {
      console.error("Init chat error:", err);
      if (err instanceof ImportInitError) {
        return toErrorResponse(err, attachSessionCookie);
      }
      return attachSessionCookie(
        NextResponse.json(
          {
            success: false,
            error: "Importen misslyckades.",
            code: "import_failed",
            step: "persist",
          },
          { status: 500 },
        ),
      );
    }
  });
}
