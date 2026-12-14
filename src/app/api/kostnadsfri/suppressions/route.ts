import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { suppressKostnadsfriEmail } from "@/lib/db/services/kostnadsfri-mail-suppressions";
import { hasKostnadsfriApiKey } from "@/lib/kostnadsfri/api-key";

/**
 * Lägger en mejladress på spärrlistan för kostnadsfri-utskicken. Kräver
 * registrets `x-api-key`. Det här är «nej tack»-vägen: JakobScrapes
 * inkorgsläsare anropar rutten när ett mejl med ämnet «nej tack» kommer in
 * (`source: "reply"`), och en adress kan läggas för hand (`source: "manual"`).
 * Ingen företagsrad behövs: adressen är nyckeln.
 *
 * Anropet är idempotent. Finns adressen redan ändras inget, och svaret bär den
 * första spärren med `created: false`.
 */
const bodySchema = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email().max(320)),
    source: z.enum(["reply", "manual"]).default("manual"),
    /** När mottagaren sa nej, t.ex. mejlets mottagningstid. Utelämnad eller i framtiden: nu. */
    suppressedAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export async function POST(request: Request) {
  if (!hasKostnadsfriApiKey(request)) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }
  const body = bodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ success: false, error: "Validation failed" }, { status: 400 });
  }
  try {
    const saved = await suppressKostnadsfriEmail({
      email: body.data.email,
      source: body.data.source,
      ...(body.data.suppressedAt && { at: new Date(body.data.suppressedAt) }),
    });
    if (!saved) return NextResponse.json({ success: false, error: "Validation failed" }, { status: 400 });
    const { created, ...suppression } = saved;
    return NextResponse.json({ success: true, created, suppression });
  } catch (error) {
    // Aldrig adressen eller felets text i loggen; ett Drizzle-fel bär frågans parametrar.
    const kind = error instanceof Error ? error.name : typeof error;
    console.error(`[API/kostnadsfri/suppressions] Failed to save suppression (${kind})`);
    return NextResponse.json({ success: false, error: "Spärren kunde inte sparas." }, { status: 503 });
  }
}
