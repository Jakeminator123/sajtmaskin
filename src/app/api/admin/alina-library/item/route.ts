import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isLibraryConfigured, LibraryClientError, libraryProblemText } from "@/lib/alina-library/library-client.server";
import { readLibraryItemSourceWithStatus } from "@/lib/alina-library/library-facts.server";
import { isCatalogueRegistry } from "@/lib/alina-library/providers/sajtmaskin.server";
import { requireAdminAccess } from "@/lib/auth/admin";
import { withRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const ITEM_TIMEOUT_MS = 45_000;
const privateHeaders = { "Cache-Control": "private, no-store" };

const querySchema = z.strictObject({
  registry: z.string().trim().regex(/^@?[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u),
  name: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u),
  style: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,59}$/u).optional(),
});

/** Admin lab: one item's real source, its dependency files and npm packages, for a preview. */
export async function GET(request: NextRequest) {
  const access = await requireAdminAccess(request);
  if (!access.ok) return access.response;
  return withRateLimit(
    request,
    "registry:proposals",
    async () => {
      const params = Object.fromEntries(
        [...request.nextUrl.searchParams.entries()].filter(([, value]) => value.trim() !== ""),
      );
      const parsed = querySchema.safeParse(params);
      if (!parsed.success) {
        return NextResponse.json({ error: "Ange registry och name." }, { status: 400, headers: privateHeaders });
      }
      const registry = parsed.data.registry.toLowerCase().startsWith("@")
        ? parsed.data.registry.toLowerCase()
        : `@${parsed.data.registry.toLowerCase()}`;
      if (!isCatalogueRegistry(registry) && !isLibraryConfigured()) {
        return NextResponse.json(
          { error: libraryProblemText(new LibraryClientError("not_configured", "Library is not configured")) },
          { status: 503, headers: privateHeaders },
        );
      }
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(ITEM_TIMEOUT_MS)]);
      try {
        const { source, definitive } = await readLibraryItemSourceWithStatus(
          { registry, name: parsed.data.name, ...(parsed.data.style && { style: parsed.data.style }) },
          signal,
        );
        if (!source.facts.exists) {
          return NextResponse.json(
            {
              error: definitive ? "Posten finns inte i biblioteket." : "Posten gick inte att läsa just nu.",
              reasons: source.facts.compatibilityReasons,
            },
            { status: definitive ? 404 : 502, headers: privateHeaders },
          );
        }
        return NextResponse.json(source, { headers: privateHeaders });
      } catch (error) {
        return NextResponse.json({ error: libraryProblemText(error) }, { status: 504, headers: privateHeaders });
      }
    },
    { userId: access.user.id },
  );
}
