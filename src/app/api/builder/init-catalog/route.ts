/**
 * Customer catalog before the first build (Leverans 3, PR J): variants,
 * inspiration cards and deterministic dossier suggestions for the
 * preparation panel. Projection and rules: `customer-init-catalog.ts`.
 *
 * Signed-in only (the preparation needs an account) and in the shared `read`
 * bucket like the other customer read routes. No model call, no embedding
 * search, no database: the data is static per deployment, so the client may
 * keep it for a few minutes.
 *
 * Query (optional): `siteType` (a Byggval site type other than `auto`) and
 * `variantId` (that site type's variant) → `suggestedDossierIds`.
 */
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/auth";
import { initRegistryIdSchema } from "@/lib/builder/init-build-choices";
import {
  isCustomerSiteType,
  listCustomerInitCatalog,
  suggestDossiersForChoice,
  type CustomerInitCatalogResponse,
} from "@/lib/builder/preparation/customer-init-catalog";
import { withRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return withRateLimit(request, "read", async () => {
    const user = await getCurrentUser(request);
    if (!user) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const params = new URL(request.url).searchParams;
    const siteType = params.get("siteType");
    const variantParam = params.get("variantId");
    if (siteType !== null && !isCustomerSiteType(siteType)) {
      return NextResponse.json({ error: "Unknown siteType" }, { status: 400 });
    }
    const variantId = variantParam === null ? null : initRegistryIdSchema.safeParse(variantParam).data;
    if (variantParam !== null && (!variantId || siteType === null)) {
      return NextResponse.json({ error: "variantId requires a siteType and a valid id" }, { status: 400 });
    }

    const response: CustomerInitCatalogResponse = {
      success: true,
      scaffolds: listCustomerInitCatalog(),
      suggestedDossierIds: siteType === null ? null : suggestDossiersForChoice(siteType, variantId),
    };
    return NextResponse.json(response, {
      headers: { "Cache-Control": "private, max-age=300" },
    });
  });
}
