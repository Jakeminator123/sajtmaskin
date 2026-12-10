import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { readRequestJsonWithLimit } from "@/lib/api/read-limited-body";
import { getCurrentUser } from "@/lib/auth/auth";
import { requireMediaUploadProject } from "@/lib/db/services/media";
import { InsufficientCreditsError } from "@/lib/db/services/transactions";
import {
  IMAGE_GENERATION_FORMATS,
  IMAGE_GENERATION_MODEL,
  IMAGE_GENERATION_PROMPT_MAX_LENGTH,
  type ImageGenerationResponse,
  type ImageGenerationsResponse,
} from "@/lib/media/image-generation-contract";
import { getImageGenerationPrice, getImageGenerationQuotes } from "@/lib/media/image-generation-cost";
import { ImageGenerationError } from "@/lib/media/image-generation-error";
import { getImageGenerationCredentials } from "@/lib/media/image-generation-provider";
import { orderImageGeneration } from "@/lib/media/image-generation-service";
import { MediaUploadPolicyError } from "@/lib/media/upload-policy-error";
import { withRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
// One synchronous OpenAI call (up to 150 s) plus Blob and database writes.
export const maxDuration = 300;

const projectIdSchema = z.string().trim().min(1).max(200);
const imageOrderSchema = z.object({
  projectId: projectIdSchema,
  prompt: z.string().trim().min(1).max(IMAGE_GENERATION_PROMPT_MAX_LENGTH),
  format: z.enum(IMAGE_GENERATION_FORMATS),
  requestId: z.uuid().transform((value) => value.toLowerCase()),
  maxCredits: z.number().int().positive().max(2_147_483_647),
});

function imageJson(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function withImageGenerationUser(request: Request, handler: (userId: string) => Promise<Response>) {
  try {
    const user = await getCurrentUser(request);
    if (!user) return imageJson({ error: "Du måste vara inloggad." }, 401);
    return await handler(user.id);
  } catch (error) {
    if (error instanceof ImageGenerationError || error instanceof MediaUploadPolicyError) {
      return imageJson({ error: error.message }, error.status);
    }
    if (error instanceof InsufficientCreditsError) {
      return imageJson({ error: "Du har inte tillräckligt med credits för bilden." }, 402);
    }
    // Provider responses can contain request details; log only the failure site.
    console.error("[ImageGeneration] Request failed");
    return imageJson({ error: "Bildgenereringen är tillfälligt otillgänglig." }, 503);
  }
}

export async function GET(request: NextRequest) {
  return withImageGenerationUser(request, async (userId) => {
    const project = projectIdSchema.safeParse(request.nextUrl.searchParams.get("projectId"));
    if (!project.success) return imageJson({ error: "Välj en giltig sajt." }, 400);
    await requireMediaUploadProject(userId, project.data);
    const credentials = getImageGenerationCredentials((missing) => {
      console.warn("[ImageGeneration] disabled", { missing });
    });
    const body: ImageGenerationsResponse = {
      enabled: Boolean(credentials),
      model: IMAGE_GENERATION_MODEL,
      quotes: await getImageGenerationQuotes(),
    };
    return imageJson(body);
  });
}

export async function POST(request: NextRequest) {
  return withImageGenerationUser(request, (userId) => withRateLimit(
    request, "media:image-generation", async () => {
      if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
        return imageJson({ error: "Beställningen måste skickas som JSON." }, 400);
      }
      const body = await readRequestJsonWithLimit(request, 8_192);
      if (!body.ok && body.reason === "too_large") {
        return imageJson({ error: "Beställningen är för stor." }, 413);
      }
      const parsed = imageOrderSchema.safeParse(body.ok ? body.value : null);
      if (!parsed.success) return imageJson({ error: "Ogiltig bildbeställning." }, 400);

      const credentials = getImageGenerationCredentials();
      if (!credentials) return imageJson({ error: "Bildgenerering är inte aktiverad." }, 503);
      const order = parsed.data;
      // Ownership, quota and the debit are checked in one transaction before
      // the model call (`reserveImageGeneration`).
      const price = await getImageGenerationPrice(order.format);
      const result: ImageGenerationResponse = await orderImageGeneration(userId, order, price.credits, credentials);
      return imageJson(result);
    }, { userId, failClosedOnTimeout: true },
  ));
}
