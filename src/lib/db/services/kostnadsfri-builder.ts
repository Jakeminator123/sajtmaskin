import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "@/lib/db/client";
import * as chatRepo from "@/lib/db/chat-repository-pg";
import {
  appProjects,
  engineChats,
  kostnadsfriCampaignEntitlements,
  kostnadsfriMailEvents,
  kostnadsfriPages,
  projectData,
  users,
} from "@/lib/db/schema";
import {
  alinaQuestionStepEvent,
  kostnadsfriEventPath,
  kostnadsfriStepEventPath,
  readQuickMailCorrelation,
} from "@/lib/kostnadsfri/analytics-paths";
import type { NormalizedAlinaAnswer } from "@/lib/kostnadsfri/alina-start-prompt";
import type { AlinaStyleId } from "@/lib/kostnadsfri/alina-style";
import { isUnclaimedCampaignAccount } from "@/lib/kostnadsfri/campaign-account";
import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import {
  acceptsQuickKey,
  isQuickMailViewToken,
  QUICK_ATTEMPT_LIMIT,
  QUICK_EDIT_LEASE_MS,
  readQuickDemo,
  readQuickDemoForReentry,
} from "@/lib/kostnadsfri/quick-access";
import {
  hasQuickBuilderCampaignMarker,
  readQuickBuilderCampaignMarker,
  type QuickBuilderCampaignMarker,
} from "@/lib/kostnadsfri/quick-builder-campaign";
import type { SketchEdits } from "@/lib/kostnadsfri/sketch-edits";
import { withDraftLook, type DraftLookId } from "@/lib/kostnadsfri/draft-look";
import { KOSTNADSFRI_DRAFT_EDIT_KIND } from "@/lib/kostnadsfri/draft-version";
import { buildQuickBuilderFiles } from "@/lib/kostnadsfri/quick-builder-files";
import { quickMailCorrelationFromView } from "@/lib/kostnadsfri/quick-mail-link";
import { readQuickStartRecord, type QuickStartRecord } from "@/lib/kostnadsfri/quick-start";
import { DEFAULT_MODEL_ID } from "@/lib/models/catalog";
import { resolveEngineModelId } from "@/lib/models/selection";
import { checkFirstChatCapUnderLock } from "@/lib/projects/project-cap";
import { invalidateProjectListCache } from "@/lib/projects/project-list-cache";
import { buildImportedRepoBaselineSnapshot } from "@/lib/templates/imported-repo-contract";
import {
  buildImportedInitializationSnapshot,
  buildImportedInitializationTelemetry,
} from "@/lib/templates/imported-repo-initialization";
import { createGenerationTelemetryRecord } from "./generation-telemetry";
import { recordPageView } from "./analytics";
import { readQuickStartChatTaken } from "./kostnadsfri-campaign";
import { allocateProjectId } from "./projects";

export class QuickBuilderUnavailable extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Input = {
  slug: string;
  userId: string;
  sessionId: string;
  viewKey: string | null;
  editKey?: string;
  sessionKey?: string;
  correlation?: string;
  userAgent?: string;
  /**
   * Alina's answers. Stored as a one-time pending start only when this call
   * creates the project and `viewKey` is the mail's own 27-char token.
   */
  start?: { answers: NormalizedAlinaAnswer[]; sections?: string[]; style?: AlinaStyleId; look?: DraftLookId; edits?: SketchEdits; onePage?: true };
};

type BuilderTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * This chat's start, to run in the builder: one still unconsumed, or one the
 * builder took whose build never reached the server (a lost answer, a reload
 * before the send; `readQuickStartChatTaken`), also while the chat's lock is
 * held or cannot be read (`busy`: the builder waits and asks again).
 * `consumeQuickStart` decides again under the page's row lock when the builder
 * trades the id.
 */
async function openQuickStartId(tx: BuilderTransaction, extra: unknown, chatId: string): Promise<string | null> {
  const record = readQuickStartRecord(extra);
  if (!record || record.chatId !== chatId) return null;
  if (record.consumedAt === null) return record.id;
  const taken = await readQuickStartChatTaken(tx, record);
  return taken === null || taken === "busy" ? record.id : null;
}

/** A single invitation can create only one ordinary project and one baseline version. */
export async function openQuickBuilder(input: Input) {
  const prepared = await db.transaction(async (tx) => {
    const [page] = await tx
      .select()
      .from(kostnadsfriPages)
      .where(eq(kostnadsfriPages.slug, input.slug))
      .for("update");
    // Återinträde (2026-12-07): past the proposal's time limit only the builder it
    // already opened is reachable. That draft carries the marker, so the branch
    // below only ever hands back the existing project.
    const live = page && readQuickDemo(page);
    const draft = live || (page && readQuickDemoForReentry(page));
    if (!draft || !acceptsQuickKey(page, draft, input.viewKey, "view")) {
      throw new QuickBuilderUnavailable(403, "Skissen är inte tillgänglig.");
    }
    const signedSession =
      draft.demoUserId === input.userId &&
      acceptsQuickKey(page, draft, input.sessionKey, "session", input.sessionId);
    // D1 (2026-12-07): the mail's own short token alone gives the right to start.
    if (
      !signedSession &&
      !acceptsQuickKey(page, draft, input.editKey, "edit") &&
      !isQuickMailViewToken(page, draft, input.viewKey)
    ) {
      throw new QuickBuilderUnavailable(
        403,
        "Öppna ägarlänken från företagets mejl för att redigera.",
      );
    }
    const [owner] = await tx
      .select({ id: users.id, provider: users.provider })
      .from(users)
      .where(and(eq(users.id, input.userId), eq(users.email, kostnadsfriCampaignEmail(input.slug))))
      .for("share");
    if (
      !isUnclaimedCampaignAccount(owner) ||
      (draft.demoUserId && draft.demoUserId !== input.userId)
    ) {
      throw new QuickBuilderUnavailable(403, "Projektet har redan sparats till ett eget konto.");
    }
    const [binding] = await tx
      .select()
      .from(kostnadsfriCampaignEntitlements)
      .where(eq(kostnadsfriCampaignEntitlements.invitation_slug, input.slug))
      .for("update");
    if (binding || hasQuickBuilderCampaignMarker(page.extra_data)) {
      const marker = readQuickBuilderCampaignMarker(page.extra_data);
      if (
        marker &&
        binding?.project_id === marker.projectId &&
        binding.initial_chat_id === marker.chatId &&
        binding.initial_version_id === marker.initialVersionId &&
        binding.user_id === input.userId
      ) {
        const [owned] = await tx
          .select({ id: engineChats.id })
          .from(engineChats)
          .innerJoin(appProjects, eq(appProjects.id, engineChats.projectId))
          .where(
            and(
              eq(appProjects.id, marker.projectId),
              eq(appProjects.user_id, input.userId),
              eq(engineChats.id, marker.chatId),
            ),
          );
        if (owned) {
          // A later call never overwrites a pending start; it only hands back the open one
          // (or one taken but never sent), and only while the proposal lasts (its free
          // first build ends with it).
          return { marker, draft, created: false as const,
            quickStartId: live ? await openQuickStartId(tx, page.extra_data, marker.chatId) : null };
        }
      }
      throw new QuickBuilderUnavailable(
        409,
        "Inbjudan hör redan till ett annat bygge. Det finns under Projekt för ägaren.",
      );
    }
    if (draft.pending && draft.pending.since + QUICK_EDIT_LEASE_MS > Date.now()) {
      throw new QuickBuilderUnavailable(
        409,
        "En tidigare textändring sparas. Öppna byggaren igen om en stund.",
      );
    }
    const projectId = allocateProjectId();
    const cap = await checkFirstChatCapUnderLock(tx, projectId, {
      userId: input.userId,
      sessionId: input.sessionId,
      isPaidUser: false,
    });
    if (!cap.allowed) throw new QuickBuilderUnavailable(403, cap.reason);
    const now = new Date();
    const site = draft.site;
    // Only the mail token's own page may store a start (see `quickStart` below).
    const alinaStart = Boolean(input.start && isQuickMailViewToken(page, draft, input.viewKey));
    // The builder's first version is the draft in the look the company picked on the
    // cube, as the page showed it; the stored proposal keeps its own look.
    const files = buildQuickBuilderFiles(alinaStart ? withDraftLook(site, input.start?.look) : site);
    await tx
      .insert(appProjects)
      .values({
        id: projectId,
        user_id: input.userId,
        session_id: input.sessionId,
        name: site.companyName,
        category: page.industry,
        description: site.introduction,
      });
    // Kampanjens uppföljningar ingår i inbjudan, så bygget startar på förvalet
    // Hög (ägarbeslut 2026-12-11, som tog tillbaka Hög från H19 efter Mellan 2026-12-10).
    const model = resolveEngineModelId(DEFAULT_MODEL_ID);
    const chat = await chatRepo.createChat(projectId, model, undefined, undefined, {
      database: tx,
      modelTier: DEFAULT_MODEL_ID,
    });
    // Alinas start (ägarbeslut 2026-12-08): skissen är en referens, och bygget
    // som följer är chattens första riktiga generering. Utan hennes svar är
    // skissen som förut ett importerat repo som kunden ändrar i.
    const introduction = alinaStart
      ? `Här är skissen för ${site.companyName}. Det första bygget gör en riktig första version av sajten utifrån era svar. Se den som en ren startpunkt: säg sedan vad ni vill ändra, lägga till eller ta bort, så bygger vi vidare.`
      : `Här är skissen för ${site.companyName}. Beskriv vad du vill ändra i designen, innehållet eller funktionerna – till exempel «lägg in vårt telefonnummer och vår e-post», «byt till blå färger» eller «skriv om rubriken».`;
    const { version } = await chatRepo.addAssistantMessageAndCreateDraftVersion(
      chat.id,
      introduction,
      JSON.stringify(files),
      { editKind: alinaStart ? KOSTNADSFRI_DRAFT_EDIT_KIND : "imported_repo" },
      tx,
    );
    if (!alinaStart) {
      const origin = { kind: "kostnadsfri" as const, templateId: site.template };
      const initialization = {
        chatId: chat.id,
        versionId: version.id,
        filesRevision: version.files_revision,
        model,
        modelTier: DEFAULT_MODEL_ID,
        buildIntent: "website",
        files,
        origin,
        baseline: buildImportedRepoBaselineSnapshot({
          files,
          origin,
          versionId: version.id,
          filesRevision: version.files_revision ?? null,
        }),
      };
      await tx
        .update(engineChats)
        .set({ orchestrationSnapshot: buildImportedInitializationSnapshot(initialization) })
        .where(eq(engineChats.id, chat.id));
      await createGenerationTelemetryRecord(buildImportedInitializationTelemetry(initialization), tx);
    }
    const serverTrace = quickMailCorrelationFromView(input.viewKey, page, draft);
    const activationMailId = readQuickMailCorrelation(serverTrace ?? null, null)?.messageId;
    const marker: QuickBuilderCampaignMarker = {
      version: 1,
      projectId,
      chatId: chat.id,
      initialVersionId: version.id,
      priorTextEdits: draft.completed.length,
      expiresAt: draft.expiresAt,
      ...(activationMailId ? { activationMailId } : {}),
      // The D5 cost guards apply only to builders opened from the mail's own link.
      ...(isQuickMailViewToken(page, draft, input.viewKey) ? { origin: "mail" as const } : {}),
    };
    const reportedId =
      activationMailId ?? readQuickMailCorrelation(input.correlation ?? null, null)?.messageId;
    const [accepted] = reportedId
      ? await tx
          .select({ id: kostnadsfriMailEvents.message_id })
          .from(kostnadsfriMailEvents)
          .where(
            and(
              eq(kostnadsfriMailEvents.slug, input.slug),
              eq(kostnadsfriMailEvents.kostnadsfri_page_id, page.id),
              eq(kostnadsfriMailEvents.message_id, reportedId),
              eq(kostnadsfriMailEvents.outcome, "accepted"),
              isNotNull(kostnadsfriMailEvents.smtp_accepted_at),
            ),
          )
      : [];
    await tx
      .insert(kostnadsfriCampaignEntitlements)
      .values({
        id: nanoid(),
        invitation_slug: input.slug,
        kostnadsfri_page_id: page.id,
        project_id: projectId,
        user_id: input.userId,
        session_id: input.sessionId,
        initial_chat_id: chat.id,
        initial_version_id: version.id,
        initial_claimed_at: now,
        mail_message_id: accepted?.id ?? null,
      });
    // Even a still-open older pilot deployment must stop spending the text-only allowance.
    const savedDraft = {
      ...draft,
      demoUserId: input.userId,
      pending: null,
      attempts: QUICK_ATTEMPT_LIMIT,
    };
    // Only the mail token's own page may store a start, and its step rows carry
    // only the mail id the server verified from that token, never a client header.
    const quickStart: QuickStartRecord | null = input.start && alinaStart
      ? {
          version: 1,
          id: randomUUID(),
          projectId,
          chatId: chat.id,
          initialVersionId: version.id,
          answers: input.start.answers,
          ...(input.start.sections ? { sections: input.start.sections } : {}),
          ...(input.start.style ? { style: input.start.style } : {}),
          ...(input.start.edits && { edits: input.start.edits }),
          ...(input.start.look !== undefined ? { look: input.start.look } : {}),
          ...(input.start.onePage ? { onePage: true as const } : {}),
          ...(serverTrace ? { correlation: serverTrace } : {}),
          createdAt: Date.now(),
          consumedAt: null,
        }
      : null;
    await tx
      .update(kostnadsfriPages)
      .set({
        extra_data: sql`coalesce(${kostnadsfriPages.extra_data}, '{}'::jsonb) || ${JSON.stringify({ quickDemo: savedDraft, quickBuilder: marker, ...(quickStart ? { quickStart } : {}) })}::jsonb`,
        updated_at: now,
      })
      .where(eq(kostnadsfriPages.id, page.id));
    await tx
      .insert(projectData)
      .values({
        project_id: projectId,
        chat_id: chat.id,
        current_code: files.find((file) => file.path === "app/page.tsx")?.content,
        meta: { source: "kostnadsfri", buildIntent: "website" },
      });
    if (!draft.demoUserId)
      await recordPageView(
        kostnadsfriEventPath(input.slug, "demokonto"),
        input.sessionId,
        input.userId,
        undefined,
        input.userAgent,
        input.correlation,
        tx,
      );
    await recordPageView(
      kostnadsfriEventPath(input.slug, "skapad"),
      input.sessionId,
      input.userId,
      undefined,
      input.userAgent,
      input.correlation,
      tx,
    );
    if (quickStart) {
      // D6: the button press and each question outcome, in the transaction that stores the pending start.
      const steps = [
        ...quickStart.answers.map((answer) =>
          alinaQuestionStepEvent(answer.position, answer.kind === "skipped" ? "hoppad" : "besvarad")),
        "bygge" as const,
      ];
      for (const step of steps) {
        await recordPageView(
          kostnadsfriStepEventPath(input.slug, step),
          input.sessionId,
          input.userId,
          undefined,
          input.userAgent,
          quickStart.correlation,
          tx,
        );
      }
    }
    return { marker, draft: savedDraft, created: true as const, quickStartId: quickStart?.id ?? null };
  });
  if (prepared.created) {
    await invalidateProjectListCache(input.userId, input.sessionId);
  }
  return { marker: prepared.marker, draft: prepared.draft, quickStartId: prepared.quickStartId };
}
