import { db } from "@/lib/db/client";
import { appProjects, deployments, engineChats } from "@/lib/db/schema";
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { getChatByIdForRequest, getEngineChatByIdForRequest } from "@/lib/tenant";
import { DeploymentInProgressError } from "@/lib/deploy/deployment-in-progress";
import {
  normalizeDomainHostname,
  persistableDeploymentUrl,
  selectCurrentProductionIdentityUrl,
  type CurrentProductionHostProof,
} from "@/lib/live-site-url";

export { selectCurrentProductionIdentityUrl } from "@/lib/live-site-url";

export type DeploymentStatus = "pending" | "building" | "ready" | "error" | "cancelled";

export type UpdateDeploymentStatusResult = {
  /**
   * `true` only when THIS call atomically flipped the row from a non-`error`
   * status to `error`. Lets callers (Vercel-webhook + SSE-poll) log a deploy
   * failure EXACTLY once — previously both paths logged on `status === "error"`
   * without cross-path dedup, so one build failure produced duplicate
   * `engine_version_error_logs` rows + RAG/bus signals (BB#deploy2).
   */
  transitionedToError: boolean;
  /**
   * `true` when this call wrote `status` to the row. A non-error status is
   * only written over `pending`/`building` (or a new Vercel deployment for
   * the row), so an event that arrives late never moves a finished row back
   * (bugglistan F-10). Callers that fan the status out (Redis) skip it when
   * nothing changed.
   */
  statusApplied: boolean;
};

/** Statuses a non-error status may replace. `ready`, `error` and `cancelled` are final. */
const OPEN_DEPLOYMENT_STATUSES = ["pending", "building"] as const;

/** Publiceringsruttens `maxDuration` (literalen i `src/app/api/v0/deployments/route.ts`). */
export const DEPLOY_PUBLISH_MAX_DURATION_SECONDS = 300;

/**
 * Hur länge en publicering som aldrig skrev ett slut räknas som pågående:
 * publiceringsruttens tak plus en minuts marginal. En levande publicering
 * räknas alltid, och en rad vars funktion dödades mitt i spärrar versionen
 * högst så här länge (granskningen av #2273, F1).
 */
export const DEPLOYMENT_CLAIM_STALE_AFTER_SECONDS = DEPLOY_PUBLISH_MAX_DURATION_SECONDS + 60;

/**
 * Skapar publiceringens rad, en publicering i taget per version (SM-228, G10).
 *
 * Debiteringen nycklas på raden (`deploy:<id>`). Tidigare fick varje anrop en
 * ny rad, så två samtidiga publiceringar av samma version (två flikar, en egen
 * API-klient) debiterades båda. Nu tas först ett rådgivande lås per version i
 * samma transaktion som raden skapas, och finns en pågående publicering av
 * versionen kastas `DeploymentInProgressError` utan att någon rad skapas.
 * Spärren hänger inte på något klienten skickar.
 *
 * Pågående: `pending` utan `vercel_deployment_id`, yngre än
 * `DEPLOYMENT_CLAIM_STALE_AFTER_SECONDS`. Publiceringsrutten skriver `error`
 * vid varje fel den fångar och Vercels status och id vid leverans, så ett
 * misslyckat eller avslutat försök spärrar aldrig nästa. En ny publicering
 * efter en avslutad (till exempel «Publicera om» med nya företagsuppgifter) är
 * ett nytt försök och debiteras som ett.
 */
export async function createDeploymentRecord(params: {
  chatId: string;
  versionId: string;
  vercelProjectId?: string;
  vercelDeploymentId?: string;
  providerUrl?: string;
  url?: string;
  inspectorUrl?: string;
}): Promise<string> {
  const id = nanoid();

  return db.transaction(async (tx) => {
    // Släpps vid commit. Den andra av två samtidiga transaktioner väntar här
    // och läser sedan (READ COMMITTED, ny ögonblicksbild per sats) den första
    // radens commit.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`deploy-publish:${params.versionId}`}, 0))`,
    );
    const inFlight = await tx
      .select({ id: deployments.id })
      .from(deployments)
      .where(
        and(
          eq(deployments.versionId, params.versionId),
          eq(deployments.status, "pending"),
          isNull(deployments.vercelDeploymentId),
          sql`${deployments.createdAt} > now() - make_interval(secs => ${DEPLOYMENT_CLAIM_STALE_AFTER_SECONDS})`,
        ),
      )
      .orderBy(desc(deployments.createdAt))
      .limit(1);
    if (inFlight[0]) {
      throw new DeploymentInProgressError(inFlight[0].id);
    }

    await tx.insert(deployments).values({
      id,
      chatId: params.chatId,
      versionId: params.versionId,
      vercelProjectId: params.vercelProjectId || null,
      vercelDeploymentId: params.vercelDeploymentId || null,
      providerUrl: params.providerUrl || null,
      status: "pending",
      url: params.url || null,
      inspectorUrl: params.inspectorUrl || null,
    });

    return id;
  });
}

export async function updateDeploymentStatus(
  deploymentId: string,
  status: DeploymentStatus,
  updates?: {
    url?: string | null;
    providerUrl?: string | null;
    inspectorUrl?: string | null;
    vercelDeploymentId?: string | null;
    vercelProjectId?: string | null;
    /**
     * SM-230: Vercel says this deployment went live (`promoted`/`succeeded`), so
     * `ready` may also lift an `error` on the row with the same Vercel id. Such
     * an `error` came from `checks.failed` (checks run again, or not blocking)
     * or from our route after Vercel accepted it; a failed Vercel build never
     * goes live, and a refunded publish has no Vercel id to match.
     */
    liftErrorOfVercelDeployment?: string | null;
  },
): Promise<UpdateDeploymentStatusResult> {
  // Metadata (url/inspectorUrl/…) must ALWAYS be written — even a repeated
  // `error` event may carry a late-arriving inspectorUrl. Only the transition
  // DETECTION is conditional; the metadata merge is not (BB#deploy2 design).
  const metadataValues: Record<string, string | Date | null> = {
    updatedAt: new Date(),
  };
  if (updates && Object.prototype.hasOwnProperty.call(updates, "url")) {
    metadataValues.url = updates.url ?? null;
  }
  if (updates && Object.prototype.hasOwnProperty.call(updates, "providerUrl")) {
    metadataValues.providerUrl = updates.providerUrl ?? null;
  }
  if (updates && Object.prototype.hasOwnProperty.call(updates, "inspectorUrl")) {
    metadataValues.inspectorUrl = updates.inspectorUrl ?? null;
  }
  if (updates && Object.prototype.hasOwnProperty.call(updates, "vercelDeploymentId")) {
    metadataValues.vercelDeploymentId = updates.vercelDeploymentId ?? null;
  }
  if (updates && Object.prototype.hasOwnProperty.call(updates, "vercelProjectId")) {
    metadataValues.vercelProjectId = updates.vercelProjectId ?? null;
  }
  // `metadataValues` always carries `updatedAt`; anything beyond that is a real
  // metadata field worth persisting on the already-error path.
  const hasExtraMetadata = Object.keys(metadataValues).length > 1;

  if (status === "error") {
    // Atomic transition claim: `IS DISTINCT FROM` (not `<>`) so a NULL-status
    // row also flips correctly. Exactly one concurrent writer (webhook vs poll)
    // gets a row back — that caller owns the single deploy-error log.
    const claimed = await db
      .update(deployments)
      .set({ ...metadataValues, status })
      .where(
        and(eq(deployments.id, deploymentId), sql`${deployments.status} is distinct from 'error'`),
      )
      .returning({ id: deployments.id });
    if (claimed.length > 0) {
      return { transitionedToError: true, statusApplied: true };
    }
    // Row already in `error` (or gone): merge late metadata but never re-signal
    // the transition, so the duplicate never produces a second error log.
    if (hasExtraMetadata) {
      await db.update(deployments).set(metadataValues).where(eq(deployments.id, deploymentId));
    }
    return { transitionedToError: false, statusApplied: false };
  }

  // F-10: Vercel levererar händelser i valfri ordning och flera skrivare
  // (webhook, SSE-poll, GET-refresh) tävlar. En status som inte är fel skrivs
  // därför bara över en öppen rad: `deployment.created` efter
  // `deployment.succeeded` fick tidigare en publicerad sajt att visas som
  // «bygger» igen. En ny Vercel-deploy för samma rad (annat
  // `vercelDeploymentId`) börjar om och får skriva.
  const newVercelDeploymentId = updates?.vercelDeploymentId ?? null;
  const liftErrorOf = status === "ready" ? updates?.liftErrorOfVercelDeployment?.trim() || null : null;
  const applied = await db
    .update(deployments)
    .set({ ...metadataValues, status })
    .where(
      and(
        eq(deployments.id, deploymentId),
        or(
          isNull(deployments.status),
          inArray(deployments.status, [...OPEN_DEPLOYMENT_STATUSES]),
          newVercelDeploymentId
            ? sql`${deployments.vercelDeploymentId} is distinct from ${newVercelDeploymentId}`
            : undefined,
          liftErrorOf
            ? and(eq(deployments.status, "error"), eq(deployments.vercelDeploymentId, liftErrorOf))
            : undefined,
        ),
      ),
    )
    .returning({ id: deployments.id });
  if (applied.length > 0) {
    return { transitionedToError: false, statusApplied: true };
  }
  // Finished row: keep its status, but still merge late metadata (url,
  // inspectorUrl) exactly like the duplicate-error path above.
  if (hasExtraMetadata) {
    await db.update(deployments).set(metadataValues).where(eq(deployments.id, deploymentId));
  }
  return { transitionedToError: false, statusApplied: false };
}

/**
 * The canonical Vercel project id from the most relevant deployment of a chat.
 * Used before the best-effort `app_projects` cache by deploy/domain resolution,
 * including sites published before the cache column existed. Prefers a `ready`
 * deployment; otherwise takes the most recent one that carries a project id.
 */
export type LatestReadyDeploymentIdentity = {
  url: string | null;
  providerUrl: string | null;
  vercelProjectId: string | null;
};

export type LastWorkingProductionIdentityOptions = CurrentProductionHostProof & {
  vercelProjectId?: string | null;
};

function isProductionReadyIdentity(
  row: LatestReadyDeploymentIdentity,
  options?: LastWorkingProductionIdentityOptions,
): boolean {
  const expectedProjectId = options?.vercelProjectId?.trim() || null;
  const rowProjectId = row.vercelProjectId?.trim() || null;
  if (expectedProjectId && rowProjectId && rowProjectId !== expectedProjectId) {
    return false;
  }
  return selectCurrentProductionIdentityUrl(row, options) !== null;
}

/**
 * Newest READY row that currently proves a production identity.
 */
export function pickProductionReadyIdentity(
  rows: LatestReadyDeploymentIdentity[],
  options?: LastWorkingProductionIdentityOptions,
): LatestReadyDeploymentIdentity | null {
  return rows.find((row) => isProductionReadyIdentity(row, options)) ?? null;
}

/**
 * Latest READY production identity for this chat. Other-project rows are
 * skipped. A host counts only with current proof.
 */
export async function getLatestReadyDeploymentIdentityForChat(
  chatId: string,
  options?: LastWorkingProductionIdentityOptions,
): Promise<LatestReadyDeploymentIdentity | null> {
  const rows = await db
    .select({
      url: deployments.url,
      providerUrl: deployments.providerUrl,
      vercelProjectId: deployments.vercelProjectId,
    })
    .from(deployments)
    .where(and(eq(deployments.chatId, chatId), eq(deployments.status, "ready")))
    .orderBy(desc(deployments.createdAt))
    .limit(25);
  return pickProductionReadyIdentity(rows, options);
}

export async function getLatestVercelProjectIdForChat(chatId: string): Promise<string | null> {
  const rows = await db
    .select({
      vercelProjectId: deployments.vercelProjectId,
      status: deployments.status,
    })
    .from(deployments)
    .where(and(eq(deployments.chatId, chatId), isNotNull(deployments.vercelProjectId)))
    .orderBy(desc(deployments.createdAt));
  if (rows.length === 0) return null;
  const ready = rows.find((r) => r.status === "ready");
  return (ready ?? rows[0]).vercelProjectId ?? null;
}

/**
 * Den senaste icke-null `deployments.domain` för en chat, eller `null` om
 * ingen custom-domän är kopplad. Används av deploy-route:n (A2) för att låsa
 * Vercel-projektnamnet så länge en domän sitter kopplad — vi läser DB i
 * stället för att slå mot Vercel-API:t i deploy-hot-path:en.
 *
 * Tenant-säkerhet: anroparen har redan bekräftat ägarskap av `chatId` (via
 * `getEngineVersionForChatByIdForRequest` i deploy-route:n) innan denna
 * läsning körs — precis som `getLatestVercelProjectIdForChat` ovan, som också
 * är chat-scopad utan egen req-guard.
 */
export async function getLinkedDomainForChat(chatId: string): Promise<string | null> {
  const rows = await db
    .select({ domain: deployments.domain })
    .from(deployments)
    .where(and(eq(deployments.chatId, chatId), isNotNull(deployments.domain)))
    .orderBy(desc(deployments.createdAt))
    .limit(1);
  if (rows.length === 0) return null;
  const domain = rows[0].domain?.trim();
  return domain ? domain : null;
}

/**
 * #519 P1 (Codex review round 2): the SAME row `getLinkedDomainForChat`
 * reads (latest deployment row that carries a domain, saved once via
 * `/api/domains/save`) but exposing its `vercel_project_id` instead of the
 * domain string. A domain can be saved onto an OLDER deployment row while a
 * newer, unrelated row (with no domain of its own) carries a DIFFERENT
 * project id — `getLatestVercelProjectIdForChat` alone would then resolve to
 * that newer/unrelated project, silently retargeting hosting away from the
 * project the domain is actually attached to. The deploy route's
 * project-name lock and deploy target must prefer THIS id whenever a domain
 * is linked, so a republish always goes to the project the domain sits on.
 */
export async function getLinkedDomainProjectIdForChat(chatId: string): Promise<string | null> {
  const rows = await db
    .select({ vercelProjectId: deployments.vercelProjectId })
    .from(deployments)
    .where(and(eq(deployments.chatId, chatId), isNotNull(deployments.domain)))
    .orderBy(desc(deployments.createdAt))
    .limit(1);
  if (rows.length === 0) return null;
  return rows[0].vercelProjectId?.trim() || null;
}

/**
 * The generic "latest deployment overall, else `app_projects` cache" project
 * id order — the SAME priority `resolveVercelProjectForChat`
 * (`src/lib/domains/resolve-vercel-project.ts`) uses. This is the single,
 * shared building block for "whichever Vercel project currently hosts this
 * chat" WITHOUT regard to any specific domain row.
 *
 * #519 bugbot (review round 3): this must be the ONE place both the deploy
 * route's GET branded/custom-domain recheck AND the custom/branded branches
 * of `resolveCanonicalVercelProjectForDomain` below call — those domains are
 * RE-ATTACHED to whatever project the deploy path currently targets on every
 * successful publish (`ensureVercelProjectDomain`), so they must never
 * resolve against a stale/unrelated row's id (that was bugbot's finding: the
 * legacy `deployments.domain` row's id could otherwise win here too and
 * diverge from what a republish would actually target).
 */
export async function resolveLatestOrCachedVercelProjectId(
  chatId: string,
  vercelProjectIdCache?: string | null,
): Promise<string | null> {
  // Only an authoritative empty result permits the legacy cache fallback.
  // A read failure cannot prove that the cached project still hosts this chat.
  return (
    (await getLatestVercelProjectIdForChat(chatId))?.trim() ||
    vercelProjectIdCache?.trim() ||
    null
  );
}

export type LinkedDomainSource = "custom" | "branded" | "legacy-row" | "none";

export type CanonicalDomainProject = {
  /** `null` when no domain is linked at all. */
  domain: string | null;
  source: LinkedDomainSource;
  /** The Vercel project id the linked domain is (or should be) attached to. */
  projectId: string | null;
};

/**
 * #519 bugbot (review round 3): ONE canonical priority for "which domain is
 * linked" + "which project id does that domain's hosting resolve to" — used
 * by BOTH the deploy route's project-name lock/deploy-target (POST) and (via
 * `resolveLatestOrCachedVercelProjectId` above) the GET branded-domain
 * recheck, so the two can never diverge again.
 *
 * Domain priority (mirrors `linkedDomain` in the deploy route): a verified
 * `app_projects` custom domain, then a verified branded domain, then the
 * legacy `deployments.domain` row (`/api/domains/save`).
 *
 * Project-id priority MIRRORS the domain source:
 *  - custom/branded (`app_projects`-owned): the generic order — these
 *    domains are re-provisioned onto whatever project a deploy currently
 *    targets, so there is no separate "domain's own" id to prefer.
 *  - legacy-row: that row's OWN `vercel_project_id` — the ONE domain source
 *    NOT re-attached automatically on every deploy — falling back to the
 *    generic order for rows that predate the project-id column.
 *  - none: the generic order (no domain is locking anything).
 */
export async function resolveCanonicalVercelProjectForDomain(
  chatId: string,
  ownedProject: {
    vercel_project_id?: string | null;
    custom_domain?: string | null;
    custom_domain_verified_at?: unknown;
    branded_domain?: string | null;
    branded_domain_verified_at?: unknown;
  },
): Promise<CanonicalDomainProject> {
  const customDomain = ownedProject.custom_domain_verified_at
    ? ownedProject.custom_domain?.trim() || null
    : null;
  if (customDomain) {
    return {
      domain: customDomain,
      source: "custom",
      projectId: await resolveLatestOrCachedVercelProjectId(chatId, ownedProject.vercel_project_id),
    };
  }

  const brandedDomain = ownedProject.branded_domain_verified_at
    ? ownedProject.branded_domain?.trim() || null
    : null;
  if (brandedDomain) {
    return {
      domain: brandedDomain,
      source: "branded",
      projectId: await resolveLatestOrCachedVercelProjectId(chatId, ownedProject.vercel_project_id),
    };
  }

  const legacyDomain = await getLinkedDomainForChat(chatId);
  if (legacyDomain) {
    const legacyProjectId =
      (await getLinkedDomainProjectIdForChat(chatId))?.trim() || null;
    return {
      domain: legacyDomain,
      source: "legacy-row",
      projectId:
        legacyProjectId ||
        (await resolveLatestOrCachedVercelProjectId(chatId, ownedProject.vercel_project_id)),
    };
  }

  return {
    domain: null,
    source: "none",
    projectId: await resolveLatestOrCachedVercelProjectId(chatId, ownedProject.vercel_project_id),
  };
}

export async function setDeploymentDomainForRequest(
  req: Request,
  deploymentId: string,
  domain: string,
): Promise<boolean> {
  const [deployment] = await db
    .select({ chatId: deployments.chatId })
    .from(deployments)
    .where(eq(deployments.id, deploymentId))
    .limit(1);
  if (!deployment) return false;

  // `deployments.chat_id` holds an `engine_chats.id` for own-engine publishes
  // and a legacy `chats.id` for older v0-era deployments. Authorize against both
  // (engine first), mirroring the deployments GET/link resolution order — the
  // legacy-only lookup returned 404 for every own-engine domain save, so the
  // domain was never persisted even though the Vercel link succeeded.
  const engineChat = await getEngineChatByIdForRequest(req, deployment.chatId);
  if (!engineChat) {
    const legacyChat = await getChatByIdForRequest(req, deployment.chatId);
    if (!legacyChat) return false;
  }

  const result = await db
    .update(deployments)
    .set({ domain, updatedAt: new Date() })
    .where(eq(deployments.id, deploymentId));
  return (result.rowCount ?? 0) > 0;
}

/** Promote the verified project domain onto the current ready live row. */
export async function setLatestDeploymentLiveUrlForChat(
  chatId: string,
  domain: string,
): Promise<string | null> {
  const normalizedDomain = normalizeDomainHostname(domain);
  if (!normalizedDomain) return null;
  const [latest] = await db
    .select({ id: deployments.id })
    .from(deployments)
    .where(and(eq(deployments.chatId, chatId), eq(deployments.status, "ready")))
    .orderBy(desc(deployments.createdAt))
    .limit(1);
  if (!latest) return null;
  await db
    .update(deployments)
    .set({
      url: `https://${normalizedDomain}`,
      domain: normalizedDomain,
      updatedAt: new Date(),
    })
    .where(eq(deployments.id, latest.id));
  return latest.id;
}

/** Resolve the public URL for status/webhook paths that do not have an app request context. */
export async function resolveDeploymentLiveUrlForChat(params: {
  chatId: string;
  versionId: string;
  providerUrl?: string | null;
  fallbackUrl?: string | null;
}): Promise<string | null> {
  const [project] = await db
    .select({
      projectId: appProjects.id,
      brandedDomain: appProjects.branded_domain,
      brandedDomainVerifiedAt: appProjects.branded_domain_verified_at,
      customDomain: appProjects.custom_domain,
      customDomainVerifiedAt: appProjects.custom_domain_verified_at,
    })
    .from(engineChats)
    .innerJoin(appProjects, eq(engineChats.projectId, appProjects.id))
    .where(eq(engineChats.id, params.chatId))
    .limit(1);
  return persistableDeploymentUrl({
    existingUrl: params.fallbackUrl,
    candidateUrl: params.providerUrl,
    verifiedCustomerHosts: [
      project?.customDomainVerifiedAt ? (project.customDomain ?? null) : null,
      project?.brandedDomainVerifiedAt ? (project.brandedDomain ?? null) : null,
    ],
  });
}
