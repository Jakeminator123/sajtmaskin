import { NextResponse } from "next/server";
import { z } from "zod/v4";
import {
  findKostnadsfriMailRecipient,
  suppressKostnadsfriEmail,
} from "@/lib/db/services/kostnadsfri-mail-suppressions";
import { hasKostnadsfriApiKey } from "@/lib/kostnadsfri/api-key";
import { kostnadsfriSuppressionKey } from "@/lib/kostnadsfri/unsubscribe";

/**
 * Lägger en mejladress på spärrlistan för kostnadsfri-utskicken. Kräver
 * registrets `x-api-key`. Det här är «nej tack»-vägen: JakobScrapes
 * inkorgsläsare anropar rutten när ett «nej tack» kommer in
 * (`source: "reply"`), och en adress kan läggas för hand (`source: "manual"`).
 * Ingen företagsrad behövs: adressen är nyckeln.
 *
 * Med `messageId` (id:t för mejlet som besvarades) spärras också adressen som
 * det mejlet skickades till. Svaret kan komma från en annan adress än den vi
 * mejlade, till exempel när info@ vidarebefordras till en person.
 *
 * Anropet är idempotent. Finns adressen redan ändras inget, och svaret bär den
 * första spärren med `created: false`.
 */
const bodySchema = z
  .object({
    // Samma prövning som one-click-vägen (`kostnadsfriSuppressionKey`), inte en
    // striktare e-postregel: en adress vi har mejlat ska alltid gå att spärra.
    email: z.string().max(400),
    source: z.enum(["reply", "manual"]).default("manual"),
    /** När mottagaren sa nej, t.ex. mejlets mottagningstid. Utelämnad eller i framtiden: nu. */
    suppressedAt: z.string().datetime({ offset: true }).optional(),
    messageId: z.string().regex(/^[a-f0-9]{32}$/).optional(),
  })
  .strict();

const INVALID = { success: false, error: "Validation failed" };

export async function POST(request: Request) {
  if (!hasKostnadsfriApiKey(request)) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }
  const body = bodySchema.safeParse(await request.json().catch(() => null));
  const email = body.success ? kostnadsfriSuppressionKey(body.data.email) : null;
  if (!body.success || !email) return NextResponse.json(INVALID, { status: 400 });
  const { source, suppressedAt, messageId } = body.data;
  const at = suppressedAt ? { at: new Date(suppressedAt) } : {};
  try {
    const saved = await suppressKostnadsfriEmail({ email, source, ...at });
    // The address is valid, so no row means it was removed between the write and the read: try again.
    if (!saved) throw new Error("suppression row missing after write");
    const { created, ...suppression } = saved;

    // The address the answered mail went to, when it is another one than the sender's.
    const mailed = messageId ? kostnadsfriSuppressionKey(await findKostnadsfriMailRecipient(messageId)) : null;
    const recipient = mailed && mailed !== email ? await suppressKostnadsfriEmail({ email: mailed, source, ...at }) : null;

    return NextResponse.json({
      success: true,
      created,
      suppression,
      ...(recipient && {
        mailRecipient: { email: recipient.email, suppressedAt: recipient.suppressedAt, source: recipient.source, created: recipient.created },
      }),
    });
  } catch (error) {
    // Aldrig adressen eller felets text i loggen; ett Drizzle-fel bär frågans parametrar.
    const kind = error instanceof Error ? error.name : typeof error;
    console.error(`[API/kostnadsfri/suppressions] Failed to save suppression (${kind})`);
    return NextResponse.json({ success: false, error: "Spärren kunde inte sparas." }, { status: 503 });
  }
}
