import type { KostnadsfriAnalyticsEvent, KostnadsfriQuickStats, QuickMailCorrelation, QuickMailStatus } from "@/lib/kostnadsfri/analytics-paths";
import type { KostnadsfriQuickBuilderStats } from "@/lib/kostnadsfri/mail-register-contract";
import type { KostnadsfriStepFunnel } from "@/lib/kostnadsfri/step-funnel-contract";

/**
 * Shared payload types for the admin console.
 *
 * Each block mirrors one `/api/admin/*` (or `/api/analytics`) response — the API
 * is the contract, this file is just the typed view of it. Fields the UI does not
 * render are deliberately absent so drift is visible in review.
 */

/**
 * Counters are `number | string` on purpose: Postgres returns `count(*)` as a
 * string over the wire even where the service types it as `number`. The honest
 * type forces callers through `formatCount`/`toCount` in `ui-bits.tsx`.
 */
export type DbCount = number | string;

export interface AnalyticsStats {
  days: number;
  totalPageViews: DbCount;
  uniqueVisitors: DbCount;
  totalUsers: DbCount;
  totalProjects: DbCount;
  metricScopes: {
    totalPageViews: "period";
    uniqueVisitors: "period";
    totalUsers: "period";
    totalProjects: "period";
  };
  recentPageViews: { path: string; count: DbCount }[];
  dailyViews: { date: string; views: DbCount; unique: DbCount }[];
  topReferrers: { referrer: string; count: DbCount }[];
}

/** `GET /api/admin/kostnadsfri`. */
export interface KostnadsfriAdminPayload {
  days: number;
  /** False when neither KOSTNADSFRI_PASSWORD_SEED nor KOSTNADSFRI_API_KEY is set. */
  configured: boolean;
  /** True when the period exceeded the server's row cap — counts are a lower bound. */
  truncated: boolean;
  registry: { available: boolean; complete: boolean; checkedAt: string; returned: number };
  analytics: { available: boolean; complete: boolean; windowDays: number; checkedAt: string };
  generationStatus: { available: boolean; checkedAt: string };
  mailboxFeedback?: {
    mailboxes: { mailbox: string; checked_at: string | null; hasAcceptedMail: boolean }[];
    counts: Record<string, number>;
    recent: { messageId: string; kind: string; at: string; recipient: string; slug: string }[];
  } | null;
  mailStats: {
    available: boolean;
    total: number | null;
    accepted: number | null;
    delivered: number | null;
    replied: number | null;
    byVariant: {
      variant: "text" | "animated";
      total: number;
      accepted: number;
      firstAccepted: number;
      delivered: number;
      replied: number;
    }[];
  };
  pages: {
    slug: string;
    companyName: string;
    industry: string | null;
    website: string | null;
    contactEmail: string | null;
    contactName: string | null;
    status: string;
    createdAt: string;
    expiresAt: string | null;
    consumedAt: string | null;
    /** When the invite mail went out. Null = created but never sent. */
    sentAt: string | null;
    /** Who registered the send, e.g. `python-utskick`. */
    source: string | null;
    mailType: "text" | "animated" | "unregistered";
    quickBuilder: KostnadsfriQuickBuilderStats | null;
    generation: {
      state: "unknown" | "not-started" | "in-progress" | "succeeded" | "failed";
      completedAt: string | null;
      siteId: string | null;
    };
  }[];
  stats: {
    slug: string;
    visits: number;
    uniqueVisitors: number;
    verified: number;
    wizardDone: number;
    authShown: number;
    started: number;
    quick: KostnadsfriQuickStats;
    quickByMail: Record<QuickMailStatus, KostnadsfriQuickStats>;
    firstSeen: string;
    lastSeen: string;
  }[];
  recent: {
    slug: string;
    event: KostnadsfriAnalyticsEvent;
    mail: QuickMailCorrelation | null;
    at: string;
    userEmail: string | null;
    userId: string | null;
    sessionId: string | null;
    ipAddress: string | null;
    userAgent: string | null;
  }[];
  /** Direct-link step funnel. Optional: an older server without it renders no funnel card. */
  stepFunnel?: KostnadsfriStepFunnel;
}

/** `POST /api/admin/kostnadsfri`. */
export interface KostnadsfriInvitePayload {
  invite: { slug: string; companyName: string; password: string; url: string };
  saved: boolean;
  /**
   * Set when a saved DB row (or a failed lookup) changes what the shown link
   * and password actually do. `error` = the shown values will not work as-is.
   */
  warning?: { level: "error" | "info"; message: string };
}

export interface DatabaseStats {
  database: {
    users: DbCount;
    projects: DbCount;
    pageViews: DbCount;
    transactions: DbCount;
    guestUsage: DbCount;
    companyProfiles: DbCount;
  };
  redis: {
    connected: boolean;
    memoryUsed?: string;
    totalKeys?: DbCount;
    uptime?: number;
  } | null;
  dbFileSize: string;
  uploads?: {
    fileCount: DbCount;
    totalSize: string;
    files: { name: string; size: string }[];
  };
  dataDir?: string;
}

/** `POST /api/admin/database` action `get-cleanup-stats`. */
export interface CleanupStatsPayload {
  success: boolean;
  stats: {
    anonymousProjects: DbCount;
    anonymousProjectsOld: DbCount;
    userProjects: DbCount;
    orphanedFiles: DbCount;
    orphanedImages: DbCount;
    templateCacheCount: DbCount;
    templateCacheExpired: DbCount;
  };
  config?: Record<string, unknown>;
}

export interface EnvKeyStatus {
  key: string;
  required: boolean;
  present: boolean;
  /** From the canonical env policy (`src/lib/env-audit.ts`). */
  classification?:
    | "shared_runtime"
    | "optional_runtime"
    | "environment_specific"
    | "local_only"
    | "vercel_managed";
  notes?: string;
}

export interface OpenClawStatus {
  status: "ok" | "unconfigured" | "unhealthy" | "unreachable";
  surfaceEnabled: boolean;
  surfaceStatus: string;
  blockers: string[];
  debugEnabled: boolean;
  editEnabled: boolean;
  upstream?: number;
  error?: string;
  healthEndpoint?: string;
}

export interface EnvStatusPayload {
  runtime: {
    nodeEnv: string | null;
    vercelEnv: string | null;
    vercel: string | null;
    appUrl: string | null;
    baseUrl: string;
    vercelUrl: string | null;
  };
  vercel: {
    teamId: string | null;
    projectId: string | null;
  };
  openclaw?: OpenClawStatus;
  features: Record<string, boolean>;
  keys: EnvKeyStatus[];
}

export interface IntegrationItem {
  id: string;
  label: string;
  enabled: boolean;
  required: boolean;
  requiredEnv: string[];
  affects: string;
  notes?: string;
}

export interface IntegrationStatus {
  updatedAt: string;
  items: IntegrationItem[];
}

export interface VercelProject {
  id: string;
  name: string;
  accountId: string;
  updatedAt: number;
  /**
   * Set by `GET /api/admin/vercel/projects` for Sajtmaskin's own project
   * (`VERCEL_PROJECT_ID`). The UI refuses to offer deletion for it and the API
   * refuses to perform it — the old admin UI happily deleted production.
   */
  isSelf?: boolean;
  /**
   * The delete decision from `src/lib/vercel/self-project-guard.ts`, mirrored so
   * the UI never offers an action the API rejects. `false` for the app's own
   * project AND for every project while the app's own id is unknown.
   */
  deletable?: boolean;
}

/** `GET /api/admin/vercel/projects` envelope. */
export interface VercelProjectsPayload {
  projects: VercelProject[];
  /** False → the app cannot identify its own project, so deletion is disabled. */
  selfProjectKnown?: boolean;
  selfProjectIdSource?: "env" | "vercel-link" | null;
}

export interface VercelEnvVar {
  id: string | null;
  key: string;
  target: string[];
  type?: string | null;
}

export interface FrontlogEntry {
  ts: string;
  target: string;
  slug: string | null;
  data: Record<string, unknown>;
}

export interface FrontlogsPayload {
  success: boolean;
  available: boolean;
  slug: string | null;
  latestSlug: string | null;
  slugs: string[];
  entryCount: number;
  entries: FrontlogEntry[];
  note?: string | null;
}

export interface TeamPlanInfo {
  id: string;
  slug: string;
  name: string;
  plan: string;
  isFree: boolean;
  isPro: boolean;
  isEnterprise: boolean;
}

export interface TeamStatus {
  configured: boolean;
  configuredTeamId: string | null;
  configuredTeam: TeamPlanInfo | null;
  teams: TeamPlanInfo[];
  warnings: string[];
}

/** `GET`/`PATCH /api/admin/pricing-settings`. */
export interface PricingSettingsAdminPayload {
  success: boolean;
  settings: {
    domainMarkupBasisPoints: number;
    domainUsdToSekOre: number;
    domain: { markup: number; usdToSek: number };
    creditActionPrices: {
      promptCreate?: Partial<Record<string, number>> | null;
      promptRefine?: Partial<Record<string, number>> | null;
      wizard?: number | null;
      auditBasic?: number | null;
      auditAdvanced?: number | null;
      deployPreview?: number | null;
      deployProduction?: number | null;
      openclawTip?: number | null;
    };
    updatedAt: string | null;
    updatedBy: string | null;
  };
  defaults: {
    domain: { markup: number; usdToSek: number };
    creditActionPrices: {
      promptCreate: Record<string, number>;
      promptRefine: Record<string, number>;
      wizard: number;
      auditBasic: number;
      auditAdvanced: number;
      deployPreview: number;
      deployProduction: number;
      openclawTip: number;
    };
  };
  effective: {
    domain: { markup: number; usdToSek: number };
    creditActionPrices: {
      promptCreate: Record<string, number>;
      promptRefine: Record<string, number>;
      wizard: number;
      auditBasic: number;
      auditAdvanced: number;
      deployPreview: number;
      deployProduction: number;
      openclawTip: number;
    };
  };
}

export interface GenerationBillingSettingsPayload {
  markupBasisPoints: number;
  markupMultiplier: number;
  usdToSekOre: number;
  usdToSek: number;
  sekPerCreditOre: number;
  sekPerCredit: number;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface GenerationBillingRowPayload {
  id: string;
  versionId: string;
  versionNumber: number | null;
  chatId: string;
  /** Resolved display title (stored column is unpopulated). */
  chatTitle: string | null;
  projectId: string | null;
  projectName: string | null;
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  status: string;
  providerCostMicroUsd: number;
  providerCostOre: number;
  markupBasisPoints: number;
  billableOre: number;
  usdToSekOre: number;
  sekPerCreditOre: number;
  creditsCharged: number;
  /** Credits som skrevs av när saldot nådde övertrasseringsgränsen. */
  writtenOffCredits: number;
  freeGenerationApplied: boolean;
  llmCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  pricingVersion: string;
  priceBreakdown: unknown;
  promptExcerpt: string | null;
  /** Our cost at the served service tier; `null` = level unknown (`readServedTierCost`). */
  servedTier: { costMicroUsd: number; costOre: number; uncertainCalls: number } | null;
  createdAt: string;
  updatedAt: string;
}

export interface GenerationBillingPayload {
  success: boolean;
  settings: GenerationBillingSettingsPayload;
  days: number;
  windowStart: string;
  windowEnd: string;
  summary: {
    generations: number;
    providerCostOre: number;
    billableOre: number;
    creditsCharged: number;
    writtenOffCredits: number;
    freeGenerations: number;
    llmCalls: number;
    openAiProviderCostMicroUsd: number;
  };
  users: Array<{
    userId: string | null;
    name: string;
    email: string | null;
    generations: number;
    providerCostOre: number;
    billableOre: number;
    marginOre: number;
    creditsCharged: number;
    freeGenerations: number;
  }>;
  generations: GenerationBillingRowPayload[];
  openAiReconciliation: {
    status: "ok" | "unconfigured" | "error";
    scope: "organization";
    attribution: "daily_org_project_api_key_line_item_only";
    windowStart: string;
    windowEnd: string;
    totalCostMicroUsd: number;
    currency: "usd";
    buckets: Array<{
      startTime: string;
      endTime: string;
      costMicroUsd: number;
    }>;
    lineItems: Array<{
      lineItem: string;
      projectId: string | null;
      apiKeyId: string | null;
      costMicroUsd: number;
    }>;
    fetchedAt: string | null;
    error: string | null;
  };
}
