/**
 * API Route: Get current user
 * GET /api/auth/me
 */

import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/auth";
import { toPublicAuthUser } from "@/lib/auth/public-user";

export async function GET(req: NextRequest) {
  try {
    // Try to get authenticated user
    const user = await getCurrentUser(req);

    if (user) {
      // H25: kontots kostnadsfria versioner kvar. Ett konto med stängd flagga
      // har noll kvar utan någon läsning. Avräkningens modul, och med den
      // databasklienten, läses därför in först när det finns något att räkna,
      // så att kontosvaret i övrigt inte beror på den. Ett fel i räkningen får
      // inte logga ut kunden; då saknas talet och `freeGenerationAvailable` gäller.
      let freeGenerationsRemaining: number | null = 0;
      if (user.free_generation_available) {
        try {
          const { getRemainingFreeGenerationVersions } = await import(
            "@/lib/db/services/generation-billing"
          );
          freeGenerationsRemaining = await getRemainingFreeGenerationVersions(user);
        } catch (error) {
          freeGenerationsRemaining = null;
          console.error("[API/auth/me] Could not count free versions:", error);
        }
      }
      return NextResponse.json({
        success: true,
        authenticated: true,
        user: toPublicAuthUser(user, { freeGenerationsRemaining }),
      });
    }

    return NextResponse.json({
      success: true,
      authenticated: false,
      user: null,
      guest: null,
    });
  } catch (error) {
    console.error("[API/auth/me] Error:", error);
    return NextResponse.json(
      { success: false, error: "Kunde inte hämta användarinformation. Försök ladda om sidan." },
      { status: 500 },
    );
  }
}
