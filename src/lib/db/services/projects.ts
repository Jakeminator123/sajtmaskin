import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { createHash } from "node:crypto";
import { db } from "@/lib/db/client";
import {
  appProjects,
  companyProfiles,
  projectData,
  projectFiles,
  promptHandoffs,
} from "@/lib/db/schema";
import { assertDbConfigured } from "./shared";
import { hasPostgresErrorCode } from "../postgres-errors";
import { withProjectOwner } from "./project-owner";
import { startedProjectCondition } from "./project-started";
import type { Project, ProjectData, PromptHandoff } from "./shared";
import {
  buildBrandedLiveDomain,
  normalizeDomainHostname,
  slugCandidate,
} from "@/lib/live-site-url";
import { invalidateProjectCaches } from "@/lib/projects/project-cache";
import { invalidateProjectListCache } from "@/lib/projects/project-list-cache";

function cacheOwner(row: { user_id: string | null; session_id: string | null }) {
  return { userId: row.user_id, sessionId: row.session_id };
}

type ProjectOwnerScope = {
  userId?: string | null;
  sessionId?: string | null;
};

function buildProjectOwnerCondition(scope: ProjectOwnerScope) {
  const userId = scope.userId?.trim();
  const sessionId = scope.sessionId?.trim();

  if (userId && sessionId) {
    // Logged-in user: match their own projects OR unclaimed session projects
    return or(
      eq(appProjects.user_id, userId),
      and(isNull(appProjects.user_id), eq(appProjects.session_id, sessionId)),
    );
  }
  if (userId) {
    return eq(appProjects.user_id, userId);
  }
  if (sessionId) {
    return and(isNull(appProjects.user_id), eq(appProjects.session_id, sessionId));
  }
  return null;
}

/**
 * Private rows share the handoff store and are never served or consumed by
 * the public handoff API (`GET /api/prompts/[id]`): build receipts
 * (`build_request:`, `build-request.ts`), the unbilled orders of F07 step 5
 * (`f07-unbilled:`, `unbilled-order-block.ts`, whose count reads
 * `consumed_at` as an admin's reopening) and the build basis (`prep_draft:`
 * and `prep:`, `build-preparation.ts`). The rule is the id's form, so a new
 * private row type is refused without being listed here: every private id
 * is namespaced with `:`, and the public API only hands out ids that never
 * contain one (a nanoid from `createPromptHandoff`, `guided_`/`audit_` plus
 * hex from `audit-build-handoff.ts`).
 */
function isPrivatePromptHandoffId(id: string): boolean {
  return id.includes(":");
}

function buildPromptHandoffOwnerCondition(scope: ProjectOwnerScope) {
  const userId = scope.userId?.trim();
  const sessionId = scope.sessionId?.trim();

  if (userId && sessionId) {
    return or(
      eq(promptHandoffs.user_id, userId),
      and(isNull(promptHandoffs.user_id), eq(promptHandoffs.session_id, sessionId)),
    );
  }
  if (userId) {
    return eq(promptHandoffs.user_id, userId);
  }
  if (sessionId) {
    return and(isNull(promptHandoffs.user_id), eq(promptHandoffs.session_id, sessionId));
  }
  return null;
}

export async function createPromptHandoff(params: {
  prompt: string;
  source?: string | null;
  projectId?: string | null;
  userId?: string | null;
  sessionId?: string | null;
  payload?: Record<string, unknown> | null;
}): Promise<PromptHandoff> {
  assertDbConfigured();
  const id = nanoid();
  const now = new Date();
  const rows = await db
    .insert(promptHandoffs)
    .values({
      id,
      prompt: params.prompt,
      source: params.source || null,
      project_id: params.projectId || null,
      user_id: params.userId || null,
      session_id: params.sessionId || null,
      payload: params.payload ?? null,
      created_at: now,
    })
    .returning();
  return rows[0];
}

export async function getPromptHandoffByIdForOwner(
  id: string,
  scope: ProjectOwnerScope,
): Promise<PromptHandoff | null> {
  if (isPrivatePromptHandoffId(id)) return null;
  assertDbConfigured();
  const ownerCondition = buildPromptHandoffOwnerCondition(scope);
  if (!ownerCondition) return null;
  const rows = await db
    .select()
    .from(promptHandoffs)
    .where(and(eq(promptHandoffs.id, id), ownerCondition))
    .limit(1);
  return rows[0] ?? null;
}

export async function consumePromptHandoffForOwner(
  id: string,
  scope: ProjectOwnerScope,
): Promise<PromptHandoff | null> {
  if (isPrivatePromptHandoffId(id)) return null;
  assertDbConfigured();
  const ownerCondition = buildPromptHandoffOwnerCondition(scope);
  if (!ownerCondition) return null;
  const now = new Date();
  const rows = await db
    .update(promptHandoffs)
    .set({ consumed_at: now })
    .where(and(eq(promptHandoffs.id, id), isNull(promptHandoffs.consumed_at), ownerCondition))
    .returning();
  return rows[0] ?? null;
}

export async function createProject(
  name: string,
  category?: string,
  description?: string,
  sessionId?: string,
  userId?: string,
  options?: { preallocatedId?: string },
): Promise<Project> {
  assertDbConfigured();
  const preallocatedId = options?.preallocatedId;
  if (preallocatedId !== undefined && !/^[A-Za-z0-9_-]{21}$/.test(preallocatedId)) {
    throw new Error("Invalid server-preallocated project id");
  }
  const id = preallocatedId ?? allocateProjectId();
  const now = new Date();
  const rows = await withProjectOwner(userId, (tx) =>
    tx
      .insert(appProjects)
      .values({
        id,
        name,
        category: category || null,
        description: description || null,
        session_id: sessionId || null,
        user_id: userId || null,
        created_at: now,
        updated_at: now,
      })
      .returning(),
  );
  return rows[0];
}

/** Allocate an app-project id server-side before persistence when a preflight needs the final id. */
export function allocateProjectId(): string {
  return nanoid();
}

/**
 * Ägarens projekt för `/projects`. Tomma projekt (ingen chatt, se
 * `startedProjectCondition`) är med flit utelämnade, med samma definition som
 * projekttaket räknar (SM-133).
 */
export async function getAllProjectsForOwner(scope: ProjectOwnerScope): Promise<Project[]> {
  assertDbConfigured();
  const ownerCondition = buildProjectOwnerCondition(scope);
  if (!ownerCondition) return [];
  return await db
    .select()
    .from(appProjects)
    .where(and(ownerCondition, startedProjectCondition()))
    .orderBy(desc(appProjects.updated_at));
}

/**
 * Latest project this owner already started from `templateId`.
 * Used by `POST /api/template` when the client has no `projectId` so a retry
 * does not mint a second project. Gallery clicks always send `projectId` and
 * never go through this lookup.
 */
export async function findLatestTemplateInitProjectIdForOwner(
  scope: ProjectOwnerScope,
  templateId: string,
): Promise<string | null> {
  assertDbConfigured();
  const ownerCondition = buildProjectOwnerCondition(scope);
  const trimmedTemplateId = templateId.trim();
  if (!ownerCondition || !trimmedTemplateId) return null;
  const rows = await db
    .select({ id: appProjects.id })
    .from(appProjects)
    .innerJoin(projectData, eq(projectData.project_id, appProjects.id))
    .where(and(ownerCondition, sql`${projectData.meta}->>'templateId' = ${trimmedTemplateId}`))
    .orderBy(desc(projectData.updated_at))
    .limit(1);
  return rows[0]?.id ?? null;
}

export async function getProjectById(id: string): Promise<Project | null> {
  assertDbConfigured();
  const rows = await db.select().from(appProjects).where(eq(appProjects.id, id)).limit(1);
  return rows[0] ?? null;
}

/**
 * Attach every still-unclaimed project of one guest session to a user.
 *
 * Currently uncalled: the login path must not claim from a leftover cookie,
 * because a subdomain can plant a `sess_` id and a login only proves the
 * account (see `setAuthCookie`). Reserved for the controlled restore where the
 * user proves the project — do not wire it to anything a client can supply.
 *
 * Unlike {@link getProjectByIdForOwner} this never widens to `user_id IS NULL`
 * without a session match: only rows carrying exactly this `session_id` move.
 */
export async function claimUnclaimedSessionProjects(
  sessionId: string,
  userId: string,
): Promise<string[]> {
  assertDbConfigured();
  const session = sessionId.trim();
  const owner = userId.trim();
  if (!session || !owner) return [];

  const rows = await withProjectOwner(owner, (tx) =>
    tx
      .update(appProjects)
      .set({ user_id: owner, updated_at: new Date() })
      .where(and(isNull(appProjects.user_id), eq(appProjects.session_id, session)))
      .returning({ id: appProjects.id }),
  );

  if (rows.length > 0) await invalidateProjectListCache(owner, session);
  return rows.map((row) => row.id);
}

export async function getProjectByIdForOwner(
  id: string,
  scope: ProjectOwnerScope,
): Promise<Project | null> {
  assertDbConfigured();
  const ownerCondition = buildProjectOwnerCondition(scope);
  if (!ownerCondition) return null;
  const rows = await db
    .select()
    .from(appProjects)
    .where(and(eq(appProjects.id, id), ownerCondition))
    .limit(1);
  const project = rows[0] ?? null;

  // Claim unclaimed session projects for the logged-in user
  const userId = scope.userId?.trim();
  const sessionId = scope.sessionId?.trim() || project?.session_id || null;
  if (project && userId && !project.user_id) {
    const claimWhere = sessionId
      ? and(
          eq(appProjects.id, id),
          isNull(appProjects.user_id),
          eq(appProjects.session_id, sessionId),
        )
      : and(eq(appProjects.id, id), isNull(appProjects.user_id));
    const claimedRows = await withProjectOwner(userId, (tx) =>
      tx
        .update(appProjects)
        .set({ user_id: userId, updated_at: new Date() })
        .where(claimWhere)
        .returning(),
    );
    const claimedProject = claimedRows[0] ?? null;
    if (claimedProject) {
      console.info("[DB] Claimed session project", id, "for user", userId);
      // Projektet flyttar från gästens lista till användarens.
      await invalidateProjectListCache(userId, claimedProject.session_id);
      return claimedProject;
    }

    const refreshedRows = await db
      .select()
      .from(appProjects)
      .where(and(eq(appProjects.id, id), eq(appProjects.user_id, userId)))
      .limit(1);
    return refreshedRows[0] ?? project;
  }

  return project;
}

export async function updateProject(
  id: string,
  updates: Partial<Project>,
  scope?: ProjectOwnerScope,
): Promise<Project | null> {
  assertDbConfigured();
  const allowed: Partial<Project> = {};
  if (typeof updates.name === "string") allowed.name = updates.name;
  if (typeof updates.category === "string") allowed.category = updates.category;
  if (typeof updates.description === "string") allowed.description = updates.description;
  if (typeof updates.thumbnail_path === "string") allowed.thumbnail_path = updates.thumbnail_path;

  if (Object.keys(allowed).length === 0) {
    return scope ? getProjectByIdForOwner(id, scope) : getProjectById(id);
  }

  const ownerCondition = scope ? buildProjectOwnerCondition(scope) : null;
  const whereClause = ownerCondition
    ? and(eq(appProjects.id, id), ownerCondition)
    : eq(appProjects.id, id);

  const rows = await db
    .update(appProjects)
    .set({ ...allowed, updated_at: new Date() })
    .where(whereClause)
    .returning();
  const updated = rows[0] ?? null;
  if (updated) await invalidateProjectCaches(id, cacheOwner(updated));
  return updated;
}

/**
 * Compare-and-set rename: sets `name` only while the row still has
 * `expectedName` and belongs to the caller, in one conditional UPDATE. The
 * builder names a placeholder project from the first prompt this way, so a
 * name it loaded earlier (another tab, the portal) can never overwrite a name
 * set since. Returns the updated row, or null when the name had changed or
 * the project is not the caller's.
 */
export async function renameProjectIfNameIs(
  id: string,
  expectedName: string,
  nextName: string,
  scope: ProjectOwnerScope,
): Promise<Project | null> {
  assertDbConfigured();
  const ownerCondition = buildProjectOwnerCondition(scope);
  if (!ownerCondition) return null;
  const rows = await db
    .update(appProjects)
    .set({ name: nextName, updated_at: new Date() })
    .where(and(eq(appProjects.id, id), ownerCondition, eq(appProjects.name, expectedName)))
    .returning();
  const renamed = rows[0] ?? null;
  if (renamed) await invalidateProjectCaches(id, cacheOwner(renamed));
  return renamed;
}

/**
 * Persist the project thumbnail and return the PREVIOUS path so the caller
 * can delete the superseded blob (each capture uploads under a unique name —
 * Vercel Blob rejects overwrites by default).
 *
 * Note on `updated_at`: the capture always targets the project the user has
 * open in the builder right after a preview became ready, so a recency bump
 * is semantically fine — and unavoidable anyway: the `set_updated_at_app_projects`
 * DB trigger bumps `updated_at` unconditionally on every UPDATE.
 */
export async function setProjectThumbnail(
  id: string,
  thumbnailPath: string,
  scope: ProjectOwnerScope,
): Promise<{ previousThumbnailPath: string | null } | null> {
  assertDbConfigured();
  const ownerCondition = buildProjectOwnerCondition(scope);
  if (!ownerCondition) return null;
  const existing = await db
    .select({ thumbnail_path: appProjects.thumbnail_path })
    .from(appProjects)
    .where(and(eq(appProjects.id, id), ownerCondition))
    .limit(1);
  if (existing.length === 0) return null;

  // RETURNING as rowcount check: the row can vanish (delete/claim) between the
  // SELECT above and this UPDATE — a 0-row UPDATE must not report success
  // (audit A#19 false-green).
  const updated = await db
    .update(appProjects)
    .set({ thumbnail_path: thumbnailPath, updated_at: new Date() })
    .where(and(eq(appProjects.id, id), ownerCondition))
    .returning({ user_id: appProjects.user_id, session_id: appProjects.session_id });
  if (updated.length === 0) return null;
  await invalidateProjectCaches(id, cacheOwner(updated[0]));
  return { previousThumbnailPath: existing[0].thumbnail_path ?? null };
}

/**
 * Persist the Vercel project a Sajtmaskin project publishes to. Only non-null,
 * non-empty values overwrite — so a deploy that only knows the used project
 * name (Vercel didn't return a projectId) doesn't wipe an existing id, and vice
 * versa. Best-effort caller contract: the publish flow must not fail if this
 * write throws.
 */
export async function setProjectVercelLink(
  id: string,
  link: { vercelProjectId?: string | null; vercelProjectName?: string | null },
): Promise<Project | null> {
  assertDbConfigured();
  const updates: Partial<typeof appProjects.$inferInsert> = {};
  const vercelProjectId =
    typeof link.vercelProjectId === "string" ? link.vercelProjectId.trim() : "";
  const vercelProjectName =
    typeof link.vercelProjectName === "string" ? link.vercelProjectName.trim() : "";
  if (vercelProjectId) updates.vercel_project_id = vercelProjectId;
  if (vercelProjectName) updates.vercel_project_name = vercelProjectName;

  if (Object.keys(updates).length === 0) {
    return getProjectById(id);
  }

  const rows = await db
    .update(appProjects)
    .set({ ...updates, updated_at: new Date() })
    .where(eq(appProjects.id, id))
    .returning();
  return rows[0] ?? null;
}

/**
 * Allocate the stable public identity once, immediately before the first
 * branded publish. The unique DB index is the final collision guard; retries
 * turn a simultaneous same-name publish into predictable `-2`, `-3`, … slugs.
 */
export async function ensureProjectPublishedIdentity(
  id: string,
  preferredName: string,
): Promise<{
  publishedSlug: string | null;
  brandedDomain: string | null;
  brandedDomainVerifiedAt: Date | null;
  customDomain: string | null;
  customDomainVerifiedAt: Date | null;
} | null> {
  assertDbConfigured();
  const project = await getProjectById(id);
  if (!project) return null;

  const existingSlug = project.published_slug?.trim() || null;
  if (existingSlug) {
    // The rollout flag is the rollback switch. Keep stored history intact when
    // off, but do not return/provision the alias until the current environment
    // explicitly enables a parent domain.
    const brandedDomain = buildBrandedLiveDomain(existingSlug);
    if (brandedDomain && brandedDomain !== project.branded_domain) {
      await db
        .update(appProjects)
        .set({
          branded_domain: brandedDomain,
          branded_domain_verified_at: null,
          branded_domain_checked_at: null,
          updated_at: new Date(),
        })
        .where(eq(appProjects.id, id));
    }
    return {
      publishedSlug: existingSlug,
      brandedDomain,
      brandedDomainVerifiedAt:
        brandedDomain && brandedDomain === project.branded_domain
          ? (project.branded_domain_verified_at ?? null)
          : null,
      customDomain: project.custom_domain?.trim() || null,
      customDomainVerifiedAt: project.custom_domain_verified_at ?? null,
    };
  }

  const base = slugCandidate(preferredName);
  for (let number = 1; number <= 100; number += 1) {
    const candidate = number === 1 ? base : `${base}-${number}`;
    const brandedDomain = buildBrandedLiveDomain(candidate);
    try {
      const rows = await db
        .update(appProjects)
        .set({
          published_slug: candidate,
          ...(brandedDomain ? { branded_domain: brandedDomain } : {}),
          updated_at: new Date(),
        })
        .where(and(eq(appProjects.id, id), isNull(appProjects.published_slug)))
        .returning();
      const saved = rows[0];
      if (!saved) {
        // Another request allocated this same project's identity first.
        return ensureProjectPublishedIdentity(id, preferredName);
      }
      const savedSlug = saved.published_slug?.trim() || null;
      return {
        publishedSlug: savedSlug,
        brandedDomain: saved.branded_domain?.trim() || buildBrandedLiveDomain(savedSlug ?? ""),
        brandedDomainVerifiedAt: saved.branded_domain_verified_at ?? null,
        customDomain: saved.custom_domain?.trim() || null,
        customDomainVerifiedAt: saved.custom_domain_verified_at ?? null,
      };
    } catch (error) {
      // PostgreSQL unique violation: another project owns this candidate.
      if (!hasPostgresErrorCode(error, "23505")) {
        throw error;
      }
    }
  }
  const stableSuffix = createHash("sha256").update(id).digest("hex").slice(0, 10);
  const stableCandidate = `${base.slice(0, 39).replace(/-+$/, "")}-${stableSuffix}`;
  const brandedDomain = buildBrandedLiveDomain(stableCandidate);
  try {
    const rows = await db
      .update(appProjects)
      .set({
        published_slug: stableCandidate,
        ...(brandedDomain ? { branded_domain: brandedDomain } : {}),
        updated_at: new Date(),
      })
      .where(and(eq(appProjects.id, id), isNull(appProjects.published_slug)))
      .returning();
    if (rows[0]) {
      return {
        publishedSlug: rows[0].published_slug?.trim() || stableCandidate,
        brandedDomain: rows[0].branded_domain?.trim() || brandedDomain,
        brandedDomainVerifiedAt: rows[0].branded_domain_verified_at ?? null,
        customDomain: rows[0].custom_domain?.trim() || null,
        customDomainVerifiedAt: rows[0].custom_domain_verified_at ?? null,
      };
    }
    return ensureProjectPublishedIdentity(id, preferredName);
  } catch (error) {
    if (hasPostgresErrorCode(error, "23505")) {
      throw new Error("Could not allocate a collision-safe public site slug");
    }
    throw error;
  }
}

export async function markProjectBrandedDomainVerified(
  id: string,
  domain: string,
): Promise<Project | null> {
  assertDbConfigured();
  const normalized = normalizeDomainHostname(domain);
  if (!normalized) throw new Error("Invalid branded domain");
  const verifiedAt = new Date();
  const rows = await db
    .update(appProjects)
    .set({
      branded_domain: normalized,
      branded_domain_verified_at: verifiedAt,
      branded_domain_checked_at: verifiedAt,
      updated_at: new Date(),
    })
    .where(and(eq(appProjects.id, id), eq(appProjects.branded_domain, normalized)))
    .returning();
  return rows[0] ?? null;
}

export async function clearProjectBrandedDomainVerification(
  id: string,
  domain: string,
): Promise<void> {
  assertDbConfigured();
  const normalized = normalizeDomainHostname(domain);
  if (!normalized) return;
  const checkedAt = new Date();
  await db
    .update(appProjects)
    .set({
      branded_domain_verified_at: null,
      branded_domain_checked_at: checkedAt,
      updated_at: checkedAt,
    })
    .where(and(eq(appProjects.id, id), eq(appProjects.branded_domain, normalized)));
}

/**
 * #486 Fix C: advance the recheck throttle clock WITHOUT touching
 * verification state. Used when a periodic recheck of an ALREADY-verified
 * branded domain hits a transient provider error/`null` (network blip,
 * non-2xx) — a live verification must never be revoked on a blip, but the
 * check must still count as "done" so every page reload doesn't repeat the
 * same external request and defeat the throttle.
 */
export async function touchProjectBrandedDomainCheckedAt(
  id: string,
  domain: string,
): Promise<void> {
  assertDbConfigured();
  const normalized = normalizeDomainHostname(domain);
  if (!normalized) return;
  await db
    .update(appProjects)
    .set({ branded_domain_checked_at: new Date() })
    .where(and(eq(appProjects.id, id), eq(appProjects.branded_domain, normalized)));
}

/** Only call after the provider's domain verification endpoint returned true. */
export async function setProjectVerifiedCustomDomain(
  id: string,
  domain: string,
  requireStoredCandidate = false,
): Promise<Project | null> {
  assertDbConfigured();
  const normalized = normalizeDomainHostname(domain);
  if (!normalized) {
    throw new Error("Invalid custom domain");
  }
  const rows = await db
    .update(appProjects)
    .set({
      custom_domain: normalized,
      custom_domain_verified_at: new Date(),
      updated_at: new Date(),
    })
    .where(and(eq(appProjects.id, id), requireStoredCandidate ? eq(appProjects.custom_domain, normalized) : undefined))
    .returning();
  return rows[0] ?? null;
}

export async function clearProjectCustomDomainVerification(
  id: string,
  domain: string,
): Promise<void> {
  assertDbConfigured();
  const normalized = normalizeDomainHostname(domain);
  if (!normalized) return;
  await db
    .update(appProjects)
    .set({ custom_domain_verified_at: null, updated_at: new Date() })
    .where(and(eq(appProjects.id, id), eq(appProjects.custom_domain, normalized)));
}

/**
 * Remember a candidate hostname without making it live. Refuses to overwrite a
 * domain that already has `custom_domain_verified_at` — fail-closed for switch.
 */
export async function setProjectCustomDomainCandidate(
  id: string,
  domain: string,
): Promise<Project | null> {
  assertDbConfigured();
  const normalized = normalizeDomainHostname(domain);
  if (!normalized) {
    throw new Error("Invalid custom domain");
  }
  const rows = await db
    .update(appProjects)
    .set({
      custom_domain: normalized,
      updated_at: new Date(),
    })
    .where(and(eq(appProjects.id, id), isNull(appProjects.custom_domain_verified_at)))
    .returning();
  return rows[0] ?? null;
}

/**
 * Drop the customer hostname we intended to remove. A row that has already
 * become a different domain is left untouched (same idea as D2 expectedDesired).
 */
export async function clearProjectCustomDomain(
  id: string,
  expectedDomain: string,
): Promise<boolean> {
  assertDbConfigured();
  const normalized = normalizeDomainHostname(expectedDomain);
  if (!normalized) return false;
  const rows = await db
    .update(appProjects)
    .set({
      custom_domain: null,
      custom_domain_verified_at: null,
      updated_at: new Date(),
    })
    .where(and(eq(appProjects.id, id), eq(appProjects.custom_domain, normalized)))
    .returning();
  return rows.length > 0;
}

export async function deleteProject(id: string, scope?: ProjectOwnerScope): Promise<boolean> {
  assertDbConfigured();
  const existing = scope ? await getProjectByIdForOwner(id, scope) : await getProjectById(id);
  if (!existing) return false;

  // Tack vare FK CASCADE räcker det med en DELETE på app_projects:
  //   project_data, project_files, images                         (FK CASCADE)
  //   engine_chats → engine_messages, engine_versions,            (FK CASCADE,
  //     engine_generation_logs, engine_version_error_logs,         add-cascade-
  //     generation_telemetry, version_comments, version_approvals  *.sql)
  //
  // Tabeller utan FK raderas explicit (annars orphanas raderna):
  //   company_profiles – `project_id TEXT` utan references() i schema.ts, så
  //                      ingen CASCADE finns. Raderades tidigare aldrig och
  //                      blev orphan vid projekt-radering (#190).
  //   domain_orders behålls. En betalning och kundens domänägande överlever sajten.
  //   media_library    – text-kolumn utan FK *by design*: media ägs av
  //                      användaren och kan delas mellan projekt, så vi rör
  //                      den INTE här.
  //
  // Wrap:as i en transaktion så vi inte hamnar i partial-failure där en
  // explicit delete körts men app_projects-rensningen faller (deadlock,
  // timeout etc). Motsvarande pattern finns i scripts/db/cleanup-test-
  // projects.mjs (`deleteProjectsCascade`).
  const { purgeLiveReviewBlobsForProject } = await import("./live-review-runs");
  await purgeLiveReviewBlobsForProject(id);

  await db.transaction(async (tx) => {
    await tx.delete(companyProfiles).where(eq(companyProfiles.project_id, id));
    await tx.delete(appProjects).where(eq(appProjects.id, id));
  });
  await invalidateProjectCaches(id, cacheOwner(existing));

  return true;
}

export async function getProjectData(projectId: string): Promise<ProjectData | null> {
  assertDbConfigured();
  const rows = await db
    .select()
    .from(projectData)
    .where(eq(projectData.project_id, projectId))
    .limit(1);
  return (rows[0] as ProjectData) ?? null;
}

/**
 * Förhandsadressen per projekt för projektkorten (F-15). En smal fråga för
 * hela listan: `getProjectData` per projekt hämtade kod, filer och
 * meddelanden för varje kort bara för att läsa en adress.
 */
export async function getProjectDemoUrls(projectIds: string[]): Promise<Map<string, string | null>> {
  assertDbConfigured();
  const demoUrls = new Map<string, string | null>();
  if (projectIds.length === 0) return demoUrls;
  const rows = await db
    .select({ project_id: projectData.project_id, demo_url: projectData.demo_url })
    .from(projectData)
    .where(inArray(projectData.project_id, projectIds));
  for (const row of rows) demoUrls.set(row.project_id, row.demo_url ?? null);
  return demoUrls;
}

export async function saveProjectData(data: {
  project_id: string;
  chat_id?: string | null;
  demo_url?: string | null;
  current_code?: string | null;
  files?: unknown[] | null;
  messages?: unknown[] | null;
  /**
   * Full metadata snapshot. Seeds a new `project_data` row (or a still-NULL
   * column). Replacing a stored document is refused — that would wipe sibling
   * namespaces. Same-document replace needs revision-CAS and is D1b.
   */
  meta?: unknown | null;
  /** Atomically merge top-level metadata namespaces in PostgreSQL. */
  meta_patch?: Record<string, unknown>;
}): Promise<void> {
  assertDbConfigured();
  const now = new Date();

  if ("meta" in data && "meta_patch" in data) {
    throw new Error("saveProjectData accepts either meta or meta_patch, not both");
  }

  const insertValues: typeof projectData.$inferInsert = {
    project_id: data.project_id,
    created_at: now,
    updated_at: now,
  };
  const updateValues: Partial<typeof projectData.$inferInsert> = {
    updated_at: now,
  };

  if ("chat_id" in data) {
    insertValues.chat_id = data.chat_id ?? null;
    updateValues.chat_id = data.chat_id ?? null;
  }
  if ("demo_url" in data) {
    insertValues.demo_url = data.demo_url ?? null;
    updateValues.demo_url = data.demo_url ?? null;
  }
  if ("current_code" in data) {
    insertValues.current_code = data.current_code ?? null;
    updateValues.current_code = data.current_code ?? null;
  }
  if ("files" in data) {
    insertValues.files = data.files ?? [];
    updateValues.files = data.files ?? [];
  }
  if ("messages" in data) {
    insertValues.messages = data.messages ?? [];
    updateValues.messages = data.messages ?? [];
  }
  if ("meta_patch" in data) {
    const metaPatch = data.meta_patch ?? {};
    insertValues.meta = metaPatch;
    // Merge inside the single UPSERT statement. JSONB `||` is a shallow
    // top-level merge: each caller owns whole namespaces (`palette`, `seo`,
    // `projectEnvVars`, …). A Node read-merge-write can lose a concurrent
    // write to a *different* namespace after both requests read the same
    // snapshot. Same-namespace races (two SEO patches) remain D1b.
    updateValues.meta = sql`COALESCE(${projectData.meta}, '{}'::jsonb) || ${JSON.stringify(metaPatch)}::jsonb`;
  } else if ("meta" in data) {
    insertValues.meta = data.meta ?? null;
    // Insert-only snapshot. COALESCE keeps a stored document so a stale
    // full-meta writer cannot wipe palette/seo/projectEnvVars. D1b if a
    // caller ever needs an explicit replace (revision-CAS).
    updateValues.meta = sql`COALESCE(${projectData.meta}, ${JSON.stringify(data.meta ?? null)}::jsonb)`;
  }

  const fileRows =
    "files" in data && Array.isArray(data.files)
      ? (data.files
          .map((file) => {
            if (!file || typeof file !== "object") return null;
            const name = (file as { name?: string }).name;
            const content = (file as { content?: string }).content;
            if (!name) return null;
            return {
              project_id: data.project_id,
              path: name,
              size_bytes: typeof content === "string" ? content.length : null,
              created_at: now,
            };
          })
          .filter(Boolean) as Array<{
          project_id: string;
          path: string;
          size_bytes: number | null;
          created_at: Date;
        }>)
      : null;

  // F-24: datan och fillistan skrivs i samma transaktion. Annars kunde en
  // läsare se projektet utan filer mellan DELETE och INSERT, och ett fel efter
  // DELETE lämnade fillistan tom medan `project_data` redan bar de nya filerna.
  // UPSERT:en låser `project_data`-raden först, så två samtidiga sparningar
  // av samma projekt turas om i stället för att blanda sina fillistor.
  const owner = await db.transaction(async (tx) => {
    await tx.insert(projectData).values(insertValues).onConflictDoUpdate({
      target: projectData.project_id,
      set: updateValues,
    });

    if (fileRows) {
      await tx.delete(projectFiles).where(eq(projectFiles.project_id, data.project_id));
      if (fileRows.length > 0) {
        await tx.insert(projectFiles).values(fileRows);
      }
    }

    const [row] = await tx
      .select({ user_id: appProjects.user_id, session_id: appProjects.session_id })
      .from(appProjects)
      .where(eq(appProjects.id, data.project_id))
      .limit(1);
    return row ?? null;
  });

  // Nollningen bor här och inte i rutterna: inställningar, miljövariabler,
  // chattstart, export och publicering skriver också hit, och byggaren läste
  // annars deras gamla data i upp till 120 s. Den sker efter commit: en läsning
  // som tog sin version före bytet skriver under den gamla versionen, som nästa
  // läsare inte godtar.
  await invalidateProjectCaches(
    data.project_id,
    owner ? cacheOwner(owner) : { userId: null, sessionId: null },
  );
}
