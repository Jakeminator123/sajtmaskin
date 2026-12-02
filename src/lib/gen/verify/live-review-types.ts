import { z } from "zod";
import type { DesignPlan } from "@/lib/builder/design-plan";

export const ReviewVerdictSchema = z.enum([
  "pass",
  "micro_fix",
  "targeted_repair",
  "advisory",
]);

export const ReviewIssueSchema = z.object({
  severity: z.enum(["low", "medium", "high"]),
  evidence: z.string().min(1).max(800),
  target: z.string().max(400).optional(),
  suggestedOperation: z.string().max(800).optional(),
});

const ResultStatusSchema = z.enum(["passed", "mismatch", "unverified"]);
const ReviewViewportSchema = z.enum(["desktop", "mobile"]);
export const PILOT_EVIDENCE_REVISION = 2;
const DesignAssessmentSchema = z.object({
  status: ResultStatusSchema,
  observations: z.array(z.object({
    viewport: ReviewViewportSchema,
    basis: z.enum(["plan", "preservation"]).optional(),
    evidence: z.string().trim().min(1).max(400),
  })).max(6),
});

export const ReviewDecisionSchema = z.object({
  verdict: ReviewVerdictSchema,
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(1).max(600),
  reasoning: z.string().max(4000).optional().default(""),
  issues: z.array(ReviewIssueSchema).max(12).default([]),
  design: DesignAssessmentSchema.optional(),
});

export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;
export type ReviewIssue = z.infer<typeof ReviewIssueSchema>;
export type ReviewDecision = z.infer<typeof ReviewDecisionSchema>;

export const PilotReviewAssessmentSchema = z.object({
  evidenceRevision: z.union([z.literal(1), z.literal(PILOT_EVIDENCE_REVISION)]).optional(),
  route: z.string().startsWith("/").max(120),
  designRevision: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  functionStatus: ResultStatusSchema,
  designStatus: ResultStatusSchema,
  viewports: z.array(ReviewViewportSchema).max(2),
});

export type PilotReviewAssessment = z.infer<typeof PilotReviewAssessmentSchema>;

export type PilotTypography = Partial<Record<"desktop" | "mobile", {
  section: string;
  label: string;
  family: string;
  renderedFonts?: string[];
}[]>>;

export type PilotReviewInput = {
  route: string;
  functionStatus: PilotReviewAssessment["functionStatus"];
  comparePrevious?: boolean;
  typography?: PilotTypography;
};

export type LiveReviewBaseline = { id: string; filesRevision: string | null; filesJson: string | null };

export type LiveReviewScreenshotSet = {
  desktopUrl: string | null;
  mobileUrl: string | null;
  previousDesktopUrl?: string | null;
  previousMobileUrl?: string | null;
};

export type ProductDomSummary = {
  title: string | null;
  headings: string[];
  ctaLabels: string[];
  imageCount: number;
  formCount: number;
};

export type ReviewFinding = {
  code: string;
  message: string;
};

export type UserRequestPinSource =
  | "version_message_id"
  | "version_created_at"
  | "latest_user_fallback"
  | "empty";

export type ReviewBundle = {
  versionId: string;
  parentVersionId: string | null;
  userRequest: string;
  userRequestSource?: UserRequestPinSource;
  briefSummary: string;
  designPlan?: DesignPlan | null;
  pilot?: PilotReviewInput;
  previousTypography?: PilotTypography;
  changedFiles: string[];
  screenshots: LiveReviewScreenshotSet;
  consoleErrors: string[];
  nextOverlayErrors: string[];
  failedRequests: string[];
  findings: ReviewFinding[];
  domSummary: ProductDomSummary | null;
};

export type LiveReviewSkipReason =
  | "flag_off"
  | "grant_off"
  | "edit_off"
  | "missing_revision"
  | "cost_capped"
  | "claim_busy"
  | "postcheck_skipped"
  | "preview_superseded"
  | "preview_not_ready"
  | "preview_unreadable"
  | "runtime_crash"
  | "followup_no_sensor"
  | "no_screenshots"
  | "pilot_incomplete_views"
  | "pilot_missing_design_plan"
  | "model_unavailable"
  | "invalid_model_output"
  | "review_error";

export type LiveReviewResult = (
  | {
      status: "completed";
      decision: ReviewDecision;
      durationMs: number;
      modelId: string;
      /** Transient read projection; durable ownership stays in DB URL columns. */
      screenshots?: LiveReviewScreenshotSet | null;
      /** Current rendered samples, retained for the next exact-revision comparison. */
      typography?: PilotTypography;
    }
  | { status: "skipped"; reason: LiveReviewSkipReason; detail?: string }
) & { pilot?: PilotReviewAssessment };

export const SAFE_FALLBACK_DECISION: ReviewDecision = {
  verdict: "advisory",
  confidence: 0,
  rationale: "Modellen gav ett ogiltigt svar. Ingen automatisk åtgärd.",
  reasoning: "",
  issues: [],
};

export function parseReviewDecision(raw: unknown): ReviewDecision {
  const parsed = ReviewDecisionSchema.safeParse(raw);
  return parsed.success ? parsed.data : SAFE_FALLBACK_DECISION;
}

/**
 * Null on schema failure instead of the sentinel. `runLiveReview` needs the
 * explicit signal: a REAL advisory decision with confidence 0 and no issues is
 * schema-valid and must complete, not be shape-matched into
 * `invalid_model_output` (bugbot medium, 2026-08-19).
 */
export function tryParseReviewDecision(raw: unknown): ReviewDecision | null {
  const parsed = ReviewDecisionSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
