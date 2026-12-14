/**
 * API Route: Resend email verification link
 * POST /api/auth/resend-verification
 *
 * Accepts an email address and sends a fresh verification link when
 * the account exists and is not yet verified.
 */

import { NextRequest, NextResponse } from "next/server";
import {
  VERIFICATION_TOKEN_EXPIRY_HOURS,
  createVerificationToken,
  getUserByEmail,
} from "@/lib/db/services/users";
import { sendVerificationEmail } from "@/lib/email/send";
import { withRateLimit } from "@/lib/rate-limit";
import { URLS } from "@/lib/config";
import { sanitizeAuthReturnTo } from "@/lib/auth/auth-return";
import { readRequestJsonWithLimit } from "@/lib/api/read-limited-body";

const MAX_EMAIL_LENGTH = 254;
const MAX_RETURN_TO_LENGTH = 2_048;
const MAX_RESEND_BODY_BYTES = 4_096;

function genericResponse(): NextResponse {
  return NextResponse.json({
    success: true,
    message: "Om kontot finns har ett verifieringsmail skickats.",
  });
}

export async function POST(req: NextRequest) {
  return withRateLimit(req, "auth:resend-verification", async () => {
    try {
      const parsedBody = await readRequestJsonWithLimit<Record<string, unknown> | null>(
        req,
        MAX_RESEND_BODY_BYTES,
      );
      if (!parsedBody.ok && parsedBody.reason === "too_large") {
        return NextResponse.json(
          { success: false, error: "För stor request body" },
          { status: 413 },
        );
      }
      const body = parsedBody.ok ? parsedBody.value : null;
      const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
      const rawReturnTo = typeof body?.returnTo === "string" ? body.returnTo : null;
      const safeReturnTo = sanitizeAuthReturnTo(
        rawReturnTo && rawReturnTo.length <= MAX_RETURN_TO_LENGTH ? rawReturnTo : null,
        URLS.baseUrl,
      );
      if (!email || email.length > MAX_EMAIL_LENGTH) {
        return NextResponse.json({ success: false, error: "E-post krävs" }, { status: 400 });
      }

      const user = await getUserByEmail(email);

      // Svaret är detsamma för okänd, redan verifierad och overifierad adress,
      // också när utskicket faller: en avvikande status eller orsakskod skulle
      // avslöja att kontot finns. Orsaken står bara i serverloggen.
      if (!user || user.email_verified) return genericResponse();

      try {
        const token = await createVerificationToken(user.id);
        const result = await sendVerificationEmail(user.email, token, {
          name: user.name,
          baseUrl: URLS.baseUrl,
          returnTo: safeReturnTo,
          validHours: VERIFICATION_TOKEN_EXPIRY_HOURS,
        });
        if (!result.success) {
          console.error(
            "[API/auth/resend-verification] Verification email not sent:",
            result.deliveryMode ?? "failed",
          );
        }
      } catch (error) {
        console.error("[API/auth/resend-verification] Verification email failed:", error);
      }
      return genericResponse();
    } catch (error) {
      console.error("[API/auth/resend-verification] Error:", error);
      return NextResponse.json({ success: false, error: "Något gick fel" }, { status: 500 });
    }
  });
}
