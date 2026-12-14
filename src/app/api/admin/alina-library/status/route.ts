import { NextRequest, NextResponse } from "next/server";
import type { LibraryStatus } from "@/lib/alina-library/contract";
import {
  isLibraryConfigured,
  LibraryClientError,
  libraryProblemText,
  listLibraryTools,
  readLibraryServerInfo,
} from "@/lib/alina-library/library-client.server";
import { requireAdminAccess } from "@/lib/auth/admin";
import { withRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const STATUS_TIMEOUT_MS = 25_000;
const privateHeaders = { "Cache-Control": "private, no-store" };

/** Admin lab: is the component library configured and reachable, and which tools does it offer. */
export async function GET(request: NextRequest) {
  const access = await requireAdminAccess(request);
  if (!access.ok) return access.response;
  return withRateLimit(
    request,
    "registry:proposals",
    async () => {
      const closed: LibraryStatus = {
        configured: false,
        reachable: false,
        serverName: null,
        serverVersion: null,
        tools: [],
        problem: libraryProblemText(new LibraryClientError("not_configured", "Library is not configured")),
      };
      if (!isLibraryConfigured()) return NextResponse.json(closed, { headers: privateHeaders });
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(STATUS_TIMEOUT_MS)]);
      try {
        const [info, tools] = await Promise.all([readLibraryServerInfo(signal), listLibraryTools(signal)]);
        const status: LibraryStatus = {
          configured: true,
          reachable: true,
          serverName: info.name,
          serverVersion: info.version,
          tools: tools.map((tool) => ({ name: tool.name, title: tool.title, description: tool.description })),
          problem: null,
        };
        return NextResponse.json(status, { headers: privateHeaders });
      } catch (error) {
        console.warn("[alina-library/status]", error instanceof Error ? error.message : "unknown");
        return NextResponse.json(
          { ...closed, configured: true, problem: libraryProblemText(error) } satisfies LibraryStatus,
          { headers: privateHeaders },
        );
      }
    },
    { userId: access.user.id },
  );
}
