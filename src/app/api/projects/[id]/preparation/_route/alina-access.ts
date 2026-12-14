import { isLibraryConfigured } from "@/lib/alina-library/library-client.server";
import { isLibraryGatewayConfigured } from "@/lib/alina-library/library-gateway.server";
import { isAdminEmailEdge } from "@/lib/auth/edge-auth";
import { alinaAudience, alinaAudienceAdmits } from "@/lib/avatar/alina-audience";
import type { PreparationUser } from "./owner";

/**
 * Who may ask Alina in the preparation (L5c PR N): the audience that already
 * decides Alina's avatar (`ALINA_AVATAR_AUDIENCE`, no new flag). An
 * administrator always; every signed-in account once the audience says
 * `accounts`. The admin predicate is the one `requireAdminAccess` uses.
 */
export function preparationAlinaAdmits(user: PreparationUser): boolean {
  const admin = Boolean(user.email && isAdminEmailEdge(user.email));
  return alinaAudienceAdmits(alinaAudience(), { signedIn: true, admin });
}

/** The gateway and the library are set up in this environment. Reads configuration only, calls nothing. */
export function preparationAlinaConfigured(): boolean {
  return isLibraryGatewayConfigured() && isLibraryConfigured();
}

/**
 * What the preparation's `GET` tells the panel, so it shows Alina's column
 * only to someone who can use it, without a request to Alina's route on open
 * (contract §8).
 */
export function preparationAlinaAvailable(user: PreparationUser): boolean {
  return preparationAlinaAdmits(user) && preparationAlinaConfigured();
}
