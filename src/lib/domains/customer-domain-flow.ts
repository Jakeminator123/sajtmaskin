/**
 * C2 customer-domain flow: link, inspect, verify, activate, unlink.
 *
 * `app_projects.custom_domain` is canonical. `deployments.domain` is only
 * updated after a successful activate so it cannot become authority.
 * Provider IDs never leave this module in customer-facing payloads.
 */

import {
  fetchWithPinnedDns,
  PINNED_ADDRESS_BLOCKED_MESSAGE,
} from "@/lib/capture/pinned-fetch";
import { withSelectedDomainWrite, stopPurchasedDomainConnections } from "@/lib/db/services/domain-orders";
import { domainOrderWorkerEnabled } from "./order-worker-config";
import { isAffirmativeEnvValue } from "@/lib/env-affirmative";
import {
  automaticDnsConnector,
  customerHostPair,
  humanDomainStatus,
  HUMAN_DOMAIN_STATUS_SV,
  normalizeObservedDomain,
  type CustomerDomainSnapshot,
  type DnsRecord,
  type DomainHttpsStatus,
  type DomainObservation,
  type HostCheck,
  type HostOpResult,
} from "@/lib/domains/domain-observation";
import {
  addDomainToProject,
  getProjectDomain,
  removeDomainFromProject,
  updateProjectDomainRedirect,
} from "@/lib/vercel/vercel-client";
import { observeVercelDomain } from "@/lib/vercel/domain-observation";
import {
  clearProjectCustomDomain,
  clearProjectCustomDomainVerification,
  getProjectById,
  setProjectCustomDomainCandidate,
  setProjectVerifiedCustomDomain,
} from "@/lib/db/services/projects";
import { setLatestDeploymentLiveUrlForChat } from "@/lib/deployment";
import { normalizeDomainHostname } from "@/lib/live-site-url";
import { getVercelToken } from "@/lib/vercel";

const HTTPS_TIMEOUT_MS = 8_000;
const HTTPS_MAX_REDIRECTS = 3;

export type { CustomerDomainSnapshot, HostCheck };

export type FlowFailure = {
  ok: false;
  status: number;
  error: string;
  code?: string;
  snapshot?: CustomerDomainSnapshot;
};

export const CUSTOMER_DOMAIN_WRITES_CLOSED_CODE = "customer_domain_writes_closed";

/**
 * C2 provider writes are closed until the flow has been proven end-to-end on a
 * throwaway domain. Read-only inspection stays open, so the sajtvy can still
 * show status and DNS instructions while the gate is shut.
 *
 * The gate lives here rather than in a route because three endpoints reach
 * these writes: `POST /api/projects/[id]/domain`, `POST /api/domains/link` and
 * `POST /api/domains/verify`.
 */
export function customerDomainWritesEnabled(): boolean {
  return isAffirmativeEnvValue(process.env.SAJTMASKIN_CUSTOMER_DOMAIN_WRITES);
}

function writesClosed(): FlowFailure {
  return {
    ok: false,
    status: 503,
    error:
      "Domänändringar är tillfälligt stängda i den här miljön. Den nuvarande adressen är oförändrad.",
    code: CUSTOMER_DOMAIN_WRITES_CLOSED_CODE,
  };
}

export type FlowSuccess = {
  ok: true;
  snapshot: CustomerDomainSnapshot;
};

export type FlowResult = FlowSuccess | FlowFailure;

export type ResolvedHosting = {
  vercelProjectId: string;
  appProjectId: string;
  chatId: string | null;
};

function teamId(): string | undefined {
  const value = process.env.VERCEL_TEAM_ID?.trim();
  return value || undefined;
}

function allowedHttpsHop(
  location: string,
  currentUrl: string,
  self: string | null,
  primary: string | null,
): string | null {
  try {
    const dest = new URL(location, currentUrl);
    if (dest.protocol !== "https:") return null;
    const host = normalizeDomainHostname(dest.hostname);
    if (!host || (host !== self && host !== primary)) return null;
    return `https://${host}${dest.pathname || "/"}${dest.search}`;
  } catch {
    return null;
  }
}

function pinnedFetchFailureStatus(error: unknown): DomainHttpsStatus {
  const message = error instanceof Error ? error.message : "";
  if (message.includes(PINNED_ADDRESS_BLOCKED_MESSAGE)) return "invalid";
  if (/ENOTFOUND|CERT_|certificate|ERR_TLS|SSL|unable to verify/i.test(message)) {
    return "invalid";
  }
  return "unknown";
}

/**
 * Prove HTTPS by following a short same-host / primary-host chain. Each hop is
 * a fresh `fetchWithPinnedDns` so SSRF pinning is re-applied — never rewrite
 * the URL to an IP and never reuse a socket across hops.
 *
 * The probe is headers-only: a typical customer HTML document is larger than
 * a small body cap, and aborting on that cap was classified as `unknown`
 * ("Kontrollerar HTTPS") even when the origin had already answered 200.
 */
export async function checkCustomerHttps(
  hostname: string,
  intendedPrimary?: string,
): Promise<DomainHttpsStatus> {
  const self = normalizeDomainHostname(hostname);
  const primary = normalizeDomainHostname(intendedPrimary ?? hostname);
  const visited = new Set<string>();
  let currentUrl = `https://${hostname}/`;

  for (let redirects = 0; redirects <= HTTPS_MAX_REDIRECTS; redirects += 1) {
    if (visited.has(currentUrl)) return "invalid";
    visited.add(currentUrl);

    let result: Awaited<ReturnType<typeof fetchWithPinnedDns>>;
    try {
      result = await fetchWithPinnedDns(currentUrl, {
        method: "GET",
        timeoutMs: HTTPS_TIMEOUT_MS,
        headersOnly: true,
      });
    } catch (error) {
      return pinnedFetchFailureStatus(error);
    }

    if (result.status >= 200 && result.status < 300) return "valid";
    if (result.status >= 500) return "unknown";
    if (result.status < 300 || result.status >= 400) return "invalid";

    if (redirects === HTTPS_MAX_REDIRECTS) return "invalid";
    const nextUrl = allowedHttpsHop(result.headers["location"] ?? "", currentUrl, self, primary);
    if (!nextUrl) return "invalid";
    if (visited.has(nextUrl)) return "invalid";
    currentUrl = nextUrl;
  }

  return "invalid";
}

function pairHosts(domain: string): Set<string> {
  const pair = customerHostPair(domain);
  return new Set([pair.entered, pair.apex, pair.www].filter((host): host is string => Boolean(host)));
}

function sameHostPair(left: string | null, right: string | null): boolean {
  if (!left || !right) return false;
  const other = pairHosts(right);
  for (const host of pairHosts(left)) {
    if (other.has(host)) return true;
  }
  return false;
}

function isFullyReady(host: HostCheck): boolean {
  return (
    host.connection === "connected" &&
    host.ownership === "verified" &&
    host.dns === "valid" &&
    host.https === "valid"
  );
}

function toHostCheck(
  observation: DomainObservation,
  https: DomainHttpsStatus,
  role: HostCheck["role"],
  isLivePrimary: boolean,
  paused: boolean,
): HostCheck {
  const withHttps = { ...observation, https };
  const status = humanDomainStatus({
    observation: withHttps,
    isLivePrimary,
    paused,
  });
  return {
    domain: observation.domain,
    role,
    connection: observation.connection,
    ownership: observation.ownership,
    dns: observation.dns,
    https,
    status,
    statusLabel: HUMAN_DOMAIN_STATUS_SV[status],
    records: observation.records,
  };
}

async function observeHost(vercelProjectId: string, domain: string): Promise<DomainObservation> {
  try {
    return await observeVercelDomain({
      projectId: vercelProjectId,
      domain,
      teamId: teamId(),
    });
  } catch {
    return {
      domain,
      connection: "unknown",
      ownership: "unknown",
      dns: "unknown",
      https: "unknown",
      activation: "not_started",
      records: [],
    };
  }
}

export async function inspectCustomerDomain(params: {
  hosting: ResolvedHosting;
  domain: string | null;
  checkHttps: boolean;
}): Promise<CustomerDomainSnapshot> {
  const project = await getProjectById(params.hosting.appProjectId);
  const stored = project?.custom_domain?.trim() || null;
  const storedVerified = Boolean(project?.custom_domain_verified_at);
  const publishedSlug = project?.published_slug?.trim() || null;
  const paused = !params.hosting.vercelProjectId;
  const target = params.domain || stored;

  if (!target) {
    return {
      primary: null,
      companion: null,
      liveDomain: storedVerified ? stored : null,
      candidateDomain: stored && !storedVerified ? stored : null,
      canActivate: false,
      canUnlink: Boolean(stored),
      redirectArmed: false,
      canArmRedirect: false,
      publishedSlug,
      slugLocked: Boolean(publishedSlug),
      automaticDns: automaticDnsConnector(),
      message: null,
    };
  }

  const pair = customerHostPair(target);
  const primaryName = stored && storedVerified && !params.domain ? stored : pair.entered;
  const companionName =
    !pair.www ? null : primaryName === pair.www ? pair.apex : pair.www;

  const [primaryObs, companionObs] = await Promise.all([
    observeHost(params.hosting.vercelProjectId, primaryName),
    companionName ? observeHost(params.hosting.vercelProjectId, companionName) : Promise.resolve(null),
  ]);

  const [primaryHttps, companionHttps] = params.checkHttps
    ? await Promise.all([
        checkCustomerHttps(primaryName, primaryName),
        companionName
          ? checkCustomerHttps(companionName, primaryName)
          : Promise.resolve("not_checked" as const),
      ])
    : (["not_checked", "not_checked"] as const);

  const primary = toHostCheck(
    primaryObs,
    primaryHttps,
    "primary",
    storedVerified && stored === primaryName,
    paused,
  );
  const companion = companionObs
    ? toHostCheck(
        companionObs,
        companionHttps,
        "redirect",
        false,
        paused,
      )
    : null;

  const bothReady = Boolean(companion && isFullyReady(primary) && isFullyReady(companion));
  const canActivate =
    isFullyReady(primary) && (!storedVerified || stored !== primaryName);
  const observedRedirect = companionName
    ? await getProjectDomain(params.hosting.vercelProjectId, companionName, teamId())
        .then((row) => normalizeDomainHostname(row.redirect ?? null))
        .catch(() => null)
    : null;
  const redirectArmed = Boolean(
    bothReady && observedRedirect && observedRedirect === normalizeDomainHostname(primaryName),
  );

  return {
    primary,
    companion,
    liveDomain: storedVerified ? stored : null,
    candidateDomain: stored && !storedVerified ? stored : target !== stored ? target : null,
    canActivate,
    canUnlink: Boolean(stored),
    redirectArmed,
    canArmRedirect: Boolean(bothReady && !redirectArmed),
    publishedSlug,
    slugLocked: Boolean(publishedSlug),
    automaticDns: automaticDnsConnector(),
    message: null,
  };
}

async function attachHost(
  vercelProjectId: string,
  domain: string,
  purchase?: { orderId: string; userId: string },
): Promise<{ ok: true } | { ok: false; unknown: boolean; error: string }> {
  try {
    if (purchase) {
      await addDomainToProject(vercelProjectId, domain, teamId(), { signal: AbortSignal.timeout(8_000) });
    } else {
      await addDomainToProject(vercelProjectId, domain, teamId());
    }
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Kunde inte koppla domänen.";
    const unknown = /502|503|500|timeout|network|fetch/i.test(message);
    return {
      ok: false,
      unknown,
      error: unknown
        ? "Hostingleverantören svarade inte. Försök igen — den tidigare adressen är oförändrad."
        : "Domänen kunde inte kopplas. Kontrollera att den inte redan används av en annan sajt.",
    };
  }
}

function applyHostResults(
  snapshot: CustomerDomainSnapshot,
  results: HostOpResult[],
  partialMessage: string,
): CustomerDomainSnapshot {
  snapshot.hostResults = results;
  const failed = results.filter((row) => row.outcome === "failed").map((row) => row.domain);
  const done = results.filter((row) => row.outcome === "ok").map((row) => row.domain);
  if (failed.length > 0) {
    snapshot.message =
      done.length > 0
        ? `${partialMessage} Klart: ${done.join(", ")}. Kvar: ${failed.join(", ")}. Försök igen.`
        : `${partialMessage} Försök igen.`;
  }
  return snapshot;
}

export async function linkCustomerDomain(params: {
  hosting: ResolvedHosting;
  domain: string;
  purchase?: { orderId: string; userId: string };
}): Promise<FlowResult> {
  if (!customerDomainWritesEnabled()) return writesClosed();
  const normalized = normalizeObservedDomain(params.domain);
  if (!normalized.ok) {
    return { ok: false, status: 400, error: normalized.error };
  }

  if (params.purchase && (await getProjectById(params.hosting.appProjectId))?.custom_domain !== normalized.domain) {
    return { ok: false, status: 409, error: "Projektets domän har ändrats." };
  }
  const pair = customerHostPair(normalized.domain);
  const hosts = [pair.entered, pair.www && pair.www !== pair.entered ? pair.www : null].filter(
    (value): value is string => Boolean(value),
  );
  if (pair.apex !== pair.entered && !hosts.includes(pair.apex)) {
    hosts.push(pair.apex);
  }

  const hostResults: HostOpResult[] = [];
  let unknown = false;
  for (const host of hosts) {
    const attach = () => attachHost(params.hosting.vercelProjectId, host, params.purchase);
    const result = params.purchase
      ? await withSelectedDomainWrite({ projectId: params.hosting.appProjectId, ...params.purchase }, normalized.domain, attach)
      : await attach();
    hostResults.push({ domain: host, outcome: result.ok ? "ok" : "failed" });
    if (!result.ok) unknown = unknown || result.unknown;
  }

  if (hostResults.some((row) => row.outcome === "failed")) {
    const snapshot = applyHostResults(
      await inspectCustomerDomain({
        hosting: params.hosting,
        domain: normalized.domain,
        checkHttps: false,
      }),
      hostResults,
      "Alla hostar är inte kopplade. Den tidigare adressen är oförändrad.",
    );
    return {
      ok: false,
      status: unknown ? 503 : 502,
      error: snapshot.message ?? "Domänen kunde inte kopplas helt.",
      snapshot,
    };
  }

  const project = await getProjectById(params.hosting.appProjectId);
  if (!params.purchase && project && !project.custom_domain_verified_at) {
    try {
      await setProjectCustomDomainCandidate(params.hosting.appProjectId, pair.entered);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "23505") {
        return { ok: false, status: 409, error: "Domänen är redan kopplad till ett annat projekt." };
      }
      throw error;
    }
  }

  const snapshot = await inspectCustomerDomain({
    hosting: params.hosting,
    domain: pair.entered,
    checkHttps: false,
  });
  snapshot.hostResults = hostResults;
  snapshot.message =
    hostResults.length > 1
      ? "Domänen är kopplad. Lägg in DNS-posterna nedan. www och apex kopplas som par."
      : "Domänen är kopplad. Lägg in DNS-posterna nedan hos din registrar.";
  return { ok: true, snapshot };
}

export async function verifyCustomerDomain(params: {
  hosting: ResolvedHosting;
  domain: string;
  requireStoredCandidate?: boolean;
}): Promise<FlowResult> {
  if (!customerDomainWritesEnabled()) return writesClosed();
  const normalized = normalizeObservedDomain(params.domain);
  if (!normalized.ok) {
    return { ok: false, status: 400, error: normalized.error };
  }

  let token: string;
  try {
    token = getVercelToken();
  } catch {
    return { ok: false, status: 503, error: "Hostingleverantören är inte konfigurerad." };
  }

  const query = teamId() ? `?teamId=${encodeURIComponent(teamId()!)}` : "";
  try {
    const verifyRes = await fetch(
      `https://api.vercel.com/v9/projects/${encodeURIComponent(params.hosting.vercelProjectId)}/domains/${encodeURIComponent(normalized.domain)}/verify${query}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      },
    );
    if (!verifyRes.ok && verifyRes.status >= 500) {
      const snapshot = await inspectCustomerDomain({
        hosting: params.hosting,
        domain: normalized.domain,
        checkHttps: false,
      });
      snapshot.message = "Kunde inte kontrollera domänen just nu. Tidigare status gäller.";
      return { ok: true, snapshot };
    }
  } catch {
    const snapshot = await inspectCustomerDomain({
      hosting: params.hosting,
      domain: normalized.domain,
      checkHttps: false,
    });
    snapshot.message = "Kunde inte kontrollera domänen just nu. Tidigare status gäller.";
    return { ok: true, snapshot };
  }

  const snapshot = await inspectCustomerDomain({
    hosting: params.hosting,
    domain: normalized.domain,
    checkHttps: true,
  });

  const project = await getProjectById(params.hosting.appProjectId);
  if (params.requireStoredCandidate && project?.custom_domain !== normalized.domain) {
    return { ok: false, status: 409, error: "Projektets domän har ändrats." };
  }
  const alreadyLive =
    Boolean(project?.custom_domain_verified_at) &&
    project?.custom_domain?.trim() === normalized.domain;

  if (snapshot.primary && isFullyReady(snapshot.primary) && !alreadyLive && !project?.custom_domain_verified_at) {
    const activated = await activateFromSnapshot(params.hosting, snapshot, normalized.domain, params.requireStoredCandidate);
    if (activated.ok) return activated;
  }

  if (snapshot.canArmRedirect) {
    const armed = await armRedirectIfReady(params.hosting, snapshot);
    if (armed) {
      snapshot.redirectArmed = true;
      snapshot.canArmRedirect = false;
    } else {
      snapshot.message =
        snapshot.message ?? "Omdirigeringen kunde inte aktiveras. Försök igen.";
    }
  }

  snapshot.message = snapshot.primary
    ? snapshot.primary.status === "unknown"
      ? "Statusen är tillfälligt okänd. Den tidigare adressen är oförändrad."
      : snapshot.message
    : snapshot.message;
  return { ok: true, snapshot };
}

async function armRedirectIfReady(
  hosting: ResolvedHosting,
  snapshot: CustomerDomainSnapshot,
): Promise<boolean> {
  if (!snapshot.primary || !snapshot.companion) return false;
  if (!isFullyReady(snapshot.primary) || !isFullyReady(snapshot.companion)) return false;
  try {
    await updateProjectDomainRedirect(
      hosting.vercelProjectId,
      snapshot.companion.domain,
      snapshot.primary.domain,
      teamId(),
    );
    return true;
  } catch {
    return false;
  }
}

async function activateFromSnapshot(
  hosting: ResolvedHosting,
  snapshot: CustomerDomainSnapshot,
  domain: string,
  requireStoredCandidate = false,
): Promise<FlowResult> {
  if (!snapshot.primary || !isFullyReady(snapshot.primary) || snapshot.primary.domain !== domain) {
    return {
      ok: false,
      status: 409,
      error: "Domänen är inte redo att bli primäradress. Kontrollera DNS och HTTPS först.",
      snapshot,
    };
  }

  const project = await getProjectById(hosting.appProjectId);
  const previous = project?.custom_domain?.trim() || null;
  const previousVerified = Boolean(project?.custom_domain_verified_at);

  try {
    const saved = requireStoredCandidate
      ? await setProjectVerifiedCustomDomain(hosting.appProjectId, domain, true)
      : await setProjectVerifiedCustomDomain(hosting.appProjectId, domain);
    if (!saved) {
      return {
        ok: false,
        status: 500,
        error: "Adressbytet kunde inte sparas. Senaste fungerande adress är kvar.",
        snapshot,
      };
    }
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "23505") {
      return { ok: false, status: 409, error: "Domänen är redan kopplad till ett annat projekt." };
    }
    throw error;
  }

  if (hosting.chatId) {
    await setLatestDeploymentLiveUrlForChat(hosting.chatId, domain);
  }

  const armed = await armRedirectIfReady(hosting, snapshot);

  if (previous && previousVerified && previous !== domain && previous !== snapshot.companion?.domain) {
    const oldPair = customerHostPair(previous);
    const keep = new Set([domain, snapshot.companion?.domain].filter(Boolean));
    for (const host of [oldPair.entered, oldPair.apex, oldPair.www]) {
      if (!host || keep.has(host)) continue;
      const removed = await removeDomainFromProject(hosting.vercelProjectId, host, teamId()).catch(
        () => ({ removed: false, unknown: true }),
      );
      if (!removed.removed) {
        const next = await inspectCustomerDomain({ hosting, domain, checkHttps: true });
        if (armed) {
          next.redirectArmed = true;
          next.canArmRedirect = false;
        } else if (
          next.primary &&
          next.companion &&
          isFullyReady(next.primary) &&
          isFullyReady(next.companion)
        ) {
          next.redirectArmed = false;
          next.canArmRedirect = true;
        }
        next.message =
          "Nya adressen är primär, men den gamla kunde inte kopplas loss. Försök igen.";
        return { ok: true, snapshot: next };
      }
    }
  }

  const next = await inspectCustomerDomain({ hosting, domain, checkHttps: true });
  if (armed) {
    next.redirectArmed = true;
    next.canArmRedirect = false;
    next.message = "Adressbytet är klart.";
  } else if (
    next.primary &&
    next.companion &&
    isFullyReady(next.primary) &&
    isFullyReady(next.companion)
  ) {
    next.redirectArmed = false;
    next.canArmRedirect = true;
    next.message = "Adressbytet är klart, men omdirigeringen kunde inte aktiveras. Försök igen.";
  } else {
    next.message = "Adressbytet är klart.";
  }
  return { ok: true, snapshot: next };
}

export async function activateCustomerDomain(params: {
  hosting: ResolvedHosting;
  domain: string;
}): Promise<FlowResult> {
  if (!customerDomainWritesEnabled()) return writesClosed();
  const normalized = normalizeObservedDomain(params.domain);
  if (!normalized.ok) {
    return { ok: false, status: 400, error: normalized.error };
  }

  const snapshot = await inspectCustomerDomain({
    hosting: params.hosting,
    domain: normalized.domain,
    checkHttps: true,
  });

  if (snapshot.primary?.https !== "valid") {
    snapshot.message =
      snapshot.primary?.https === "unknown"
        ? "Statusen är tillfälligt okänd. Senaste fungerande adress är kvar."
        : "HTTPS är inte bevisat. Senaste fungerande adress är kvar.";
    return { ok: false, status: 409, error: snapshot.message, snapshot };
  }

  return activateFromSnapshot(params.hosting, snapshot, normalized.domain);
}

export async function unlinkCustomerDomain(params: {
  hosting: ResolvedHosting;
  domain?: string;
}): Promise<FlowResult> {
  if (!customerDomainWritesEnabled()) return writesClosed();
  const project = await getProjectById(params.hosting.appProjectId);
  const stored = project?.custom_domain?.trim() || null;
  const candidate = params.domain ? normalizeObservedDomain(params.domain) : null;
  const extra = candidate && candidate.ok ? candidate.domain : null;
  // Same apex/www pair as the stored live domain is the live domain — even
  // when the typed host is www.* and the row stores apex, or the reverse.
  const removingCandidateOnly = Boolean(extra && stored && !sameHostPair(extra, stored));

  const hosts = new Set<string>();
  for (const name of removingCandidateOnly ? [extra] : [stored, extra]) {
    if (!name) continue;
    const pair = customerHostPair(name);
    for (const host of [pair.entered, pair.apex, pair.www]) {
      if (host) hosts.add(host);
    }
  }

  if (hosts.size === 0) {
    const snapshot = await inspectCustomerDomain({
      hosting: params.hosting,
      domain: null,
      checkHttps: false,
    });
    return { ok: true, snapshot };
  }

  if (domainOrderWorkerEnabled()) {
    await stopPurchasedDomainConnections(params.hosting.appProjectId, [...hosts]);
  }
  const hostResults: HostOpResult[] = [];
  for (const host of hosts) {
    const result = await removeDomainFromProject(
      params.hosting.vercelProjectId,
      host,
      teamId(),
    ).catch(() => ({ removed: false, unknown: true }));
    hostResults.push({ domain: host, outcome: result.removed ? "ok" : "failed" });
  }

  if (hostResults.some((row) => row.outcome === "failed")) {
    const snapshot = applyHostResults(
      await inspectCustomerDomain({
        hosting: params.hosting,
        domain: stored ?? extra,
        checkHttps: false,
      }),
      hostResults,
      "Kunde inte koppla loss helt hos hostingleverantören. Senaste fungerande adress är kvar.",
    );
    return { ok: false, status: 503, error: snapshot.message ?? "Kopplingen är ofullständig.", snapshot };
  }

  if (stored && !removingCandidateOnly) {
    await clearProjectCustomDomainVerification(params.hosting.appProjectId, stored);
    await clearProjectCustomDomain(params.hosting.appProjectId, stored);
  }
  const snapshot = await inspectCustomerDomain({
    hosting: params.hosting,
    domain: removingCandidateOnly ? stored : null,
    checkHttps: false,
  });
  snapshot.hostResults = hostResults;
  snapshot.message = removingCandidateOnly
    ? "Den påbörjade domänen är bortkopplad. Den nuvarande adressen är oförändrad."
    : "Domänen är bortkopplad. Sajten använder Sajtmaskin-adressen eller den tekniska adressen.";
  return { ok: true, snapshot };
}

export function dnsInstructionRecords(snapshot: CustomerDomainSnapshot): DnsRecord[] {
  const seen = new Set<string>();
  const records: DnsRecord[] = [];
  for (const host of [snapshot.primary, snapshot.companion]) {
    if (!host) continue;
    for (const record of host.records) {
      const key = `${record.purpose}:${record.type}:${record.host}:${record.value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      records.push(record);
    }
  }
  return records;
}
