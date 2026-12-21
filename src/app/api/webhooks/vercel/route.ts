import { NextResponse } from "next/server";
import crypto from "crypto";
import { db } from "@/lib/db/client";
import { deployments } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import {
  resolveDeploymentLiveUrlForChat,
  updateDeploymentStatus,
} from "@/lib/deployment";
import { logDeployError } from "@/lib/deploy/deploy-error-log";
import { createRedisPublisher, deployStatusChannel } from "@/lib/redis-pubsub";
import { readRequestTextWithLimit } from "@/lib/api/read-limited-body";

export const runtime = "nodejs";
const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;
const MAX_WEBHOOK_ID_CHARS = 200;
const MAX_WEBHOOK_URL_CHARS = 4_096;
const MAX_WEBHOOK_TYPE_CHARS = 200;

function boundedString(value: unknown, maxChars: number): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= maxChars
    ? value
    : null;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  try {
    const aBuf = Buffer.from(a, "utf8");
    const bBuf = Buffer.from(b, "utf8");
    if (aBuf.length !== bBuf.length) return false;
    return crypto.timingSafeEqual(aBuf, bBuf);
  } catch {
    return false;
  }
}

function computeSignature(rawBody: string, secret: string): string {
  return crypto.createHmac("sha1", secret).update(rawBody, "utf8").digest("hex");
}

function mapWebhookTypeToStatus(
  type: string,
): "pending" | "building" | "ready" | "error" | "cancelled" | null {
  switch (type) {
    case "deployment.created":
    case "deployment.check-ran":
    case "deployment.checks-ran":
    case "deployment.checks.succeeded":
      return "building";
    case "deployment.promoted":
    case "deployment.succeeded":
      return "ready";
    // F-10: underkända kontroller stoppar publiceringen (Vercel promotar inte
    // deployen). Tidigare blev det «building», så sajten såg ut att bygga för
    // evigt eller, efter `succeeded`, föll tillbaka från klar till bygger.
    case "deployment.checks.failed":
    case "deployment.error":
      return "error";
    case "deployment.checkrun.cancel":
    case "deployment.canceled":
    case "deployment.cancelled":
      return "cancelled";
    default:
      return null;
  }
}

type VercelWebhookJson = {
  payload?: {
    deployment?: { id?: unknown; url?: unknown };
    deploymentId?: unknown;
    id?: unknown;
    url?: unknown;
    project?: { id?: unknown };
    projectId?: unknown;
    links?: { deployment?: unknown };
  };
  deployment?: { id?: unknown; url?: unknown };
  deploymentId?: unknown;
  id?: unknown;
  url?: unknown;
  project?: { id?: unknown };
  projectId?: unknown;
  links?: { deployment?: unknown };
};

function extractDeploymentId(body: unknown): string | null {
  const b = body as VercelWebhookJson | null | undefined;
  const id =
    b?.payload?.deployment?.id ||
    b?.payload?.deploymentId ||
    b?.payload?.id ||
    b?.deployment?.id ||
    b?.deploymentId ||
    b?.id;

  return boundedString(id, MAX_WEBHOOK_ID_CHARS);
}

function extractUrl(body: unknown): string | null {
  const b = body as VercelWebhookJson | null | undefined;
  const url =
    b?.payload?.deployment?.url || b?.payload?.url || b?.deployment?.url || b?.url;
  return boundedString(url, MAX_WEBHOOK_URL_CHARS);
}

function extractInspectorUrl(body: unknown): string | null {
  const b = body as VercelWebhookJson | null | undefined;
  const url = b?.payload?.links?.deployment || b?.links?.deployment;
  return boundedString(url, MAX_WEBHOOK_URL_CHARS);
}

function extractProjectId(body: unknown): string | null {
  const b = body as VercelWebhookJson | null | undefined;
  const id =
    b?.payload?.project?.id || b?.payload?.projectId || b?.project?.id || b?.projectId;
  return boundedString(id, MAX_WEBHOOK_ID_CHARS);
}

export async function POST(req: Request) {
  const secret = process.env.VERCEL_WEBHOOK_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "Missing VERCEL_WEBHOOK_SECRET" }, { status: 500 });
  }

  const signature = req.headers.get("x-vercel-signature");
  if (!signature) {
    return NextResponse.json({ error: "Missing x-vercel-signature" }, { status: 401 });
  }

  const bodyResult = await readRequestTextWithLimit(req, MAX_WEBHOOK_BODY_BYTES);
  if (!bodyResult.ok) {
    return NextResponse.json({ error: "Webhook body too large" }, { status: 413 });
  }
  const rawBody = bodyResult.text;
  const expected = computeSignature(rawBody, secret);

  if (!timingSafeEqualHex(signature, expected)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let body: unknown = null;
  try {
    body = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const type =
    body && typeof body === "object" && body !== null && "type" in body
      ? typeof (body as { type?: unknown }).type === "string"
        ? boundedString((body as { type: string }).type, MAX_WEBHOOK_TYPE_CHARS)
        : null
      : null;
  if (!type) {
    return NextResponse.json({ ok: true, ignored: true, reason: "missing type" });
  }

  const deploymentId = extractDeploymentId(body);
  if (!deploymentId) {
    return NextResponse.json({ ok: true, ignored: true, reason: "missing deployment id" });
  }

  const status = mapWebhookTypeToStatus(type);
  if (!status) {
    return NextResponse.json({ ok: true, ignored: true, reason: "unhandled event type", type });
  }

  // Every generated site deploys to its OWN per-customer Vercel project
  // (`sanitizeVercelProjectName`, e.g. `sajtmaskin-<chatId>`) — never the
  // shared workspace `VERCEL_PROJECT_ID` (see `resolve-vercel-project.ts`).
  // A prior version of this handler discarded any webhook whose `projectId`
  // didn't match `VERCEL_PROJECT_ID`, which silently dropped EVERY webhook
  // for a customer deployment (confirmed in prod: rows stuck at "building"
  // forever). The DB lookup below is the real scoping check — a webhook can
  // only mutate a `deployments` row this app already created, regardless of
  // which Vercel project it landed in.
  const projectId = extractProjectId(body);

  const match = await db
    .select()
    .from(deployments)
    .where(eq(deployments.vercelDeploymentId, deploymentId))
    .limit(1);

  if (match.length === 0) {
    return NextResponse.json({ ok: true, ignored: true, reason: "no matching deployment" });
  }

  const url = extractUrl(body);
  const inspectorUrl = extractInspectorUrl(body);
  const liveUrl = await resolveDeploymentLiveUrlForChat({
    chatId: match[0].chatId,
    versionId: match[0].versionId,
    providerUrl: url,
    fallbackUrl: match[0].url,
  });

  // Statusmaskinen ligger i `updateDeploymentStatus`: en händelse i fel ordning
  // flyttar aldrig en klar, felad eller avbruten rad bakåt (F-10).
  const { transitionedToError, statusApplied } = await updateDeploymentStatus(match[0].id, status, {
    ...(url ? { providerUrl: url } : {}),
    ...(liveUrl ? { url: liveUrl } : {}),
    ...(inspectorUrl ? { inspectorUrl } : {}),
    ...(projectId ? { vercelProjectId: projectId } : {}),
    // SM-230: a later `promoted`/`succeeded` lifts an `error` from failed checks.
    ...(type === "deployment.promoted" || type === "deployment.succeeded"
      ? { liftErrorOfVercelDeployment: deploymentId }
      : {}),
  });

  // A3: ett asynkront Vercel-build-fel (efter accepterad deploy) loggas
  // ordentligt (DB + RAG + bus) så deploy-vägen får samma spårbarhet som
  // preview-VM:en. Best-effort — får aldrig fälla webhook-svaret. Triggar
  // INTE någon repair (Ö3: repair körs bara på manuell "Publicera om med fix").
  // BB#deploy2: logga bara när DENNA väg vann den atomiska övergången till
  // `error` — annars dubbelloggar webhook + SSE-poll samma build-fel.
  if (transitionedToError) {
    await logDeployError({
      chatId: match[0].chatId,
      versionId: match[0].versionId,
      deploymentId: match[0].id,
      vercelDeploymentId: deploymentId,
      inspectorUrl,
      message:
        type === "deployment.checks.failed"
          ? `Vercels kontroller underkände publiceringen (webhook ${type}).`
          : `Hosting-bygget misslyckades (webhook ${type}).`,
      source: "webhook",
    }).catch(() => {});
  }

  // En händelse som inte ändrade raden (dubblett eller i fel ordning) skickas
  // inte vidare: lyssnaren skulle annars visa en status som raden inte har.
  if (!statusApplied) {
    return NextResponse.json({ ok: true, applied: false });
  }

  let pub: ReturnType<typeof createRedisPublisher> = null;
  try {
    pub = createRedisPublisher();
    if (pub) {
      await pub.publish(
        deployStatusChannel(deploymentId),
        JSON.stringify({ status, url: liveUrl, providerUrl: url, inspectorUrl, projectId }),
      );
    }
  } catch (pubErr) {
    console.warn("[webhook] Redis publish failed (non-fatal):", pubErr);
  } finally {
    pub?.disconnect();
  }

  return NextResponse.json({ ok: true });
}
