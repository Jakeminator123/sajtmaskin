import { after } from "next/server";
import { getCurrentUser } from "@/lib/auth/auth";
import { getSessionIdFromRequest } from "@/lib/auth/session";
import { recordPageView } from "@/lib/db/services/analytics";
import { SITE_DOWNLOAD_EVENT_PATHS, type SiteDownloadKind } from "./site-download-events";

/**
 * Registrerar en lyckad nedladdning (ZIP eller GitHub-export) för `/admin` (H17).
 *
 * Skrivningen schemaläggs med `after()` och körs först när svaret är skickat,
 * så den kan aldrig blockera eller fördröja nedladdningen (beslut E3: kunden får
 * alltid ladda ner). Alla fel fångas här; anroparen behöver inget try/catch.
 * Bara sökväg, gästsession och konto-id sparas — ingen IP eller user agent.
 *
 * `userId` utelämnad: kontot slås upp efter svaret. `null`: ingen inloggning.
 */
export function trackSiteDownload(
  request: Request,
  kind: SiteDownloadKind,
  userId?: string | null,
): void {
  try {
    const sessionId = getSessionIdFromRequest(request) ?? undefined;
    after(async () => {
      try {
        const accountId =
          userId === undefined ? ((await getCurrentUser(request))?.id ?? null) : userId;
        await recordPageView(SITE_DOWNLOAD_EVENT_PATHS[kind], sessionId, accountId ?? undefined);
      } catch (error) {
        console.warn(
          "[site-download] Kunde inte registrera nedladdningen:",
          kind,
          error instanceof Error ? error.name : "unknown",
        );
      }
    });
  } catch (error) {
    // `after()` kastar utanför en request (t.ex. i tester). Då mäter vi inte
    // hellre än att röra nedladdningens svar.
    console.warn(
      "[site-download] Nedladdningen mättes inte:",
      kind,
      error instanceof Error ? error.name : "unknown",
    );
  }
}
