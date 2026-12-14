import { isLibraryConfigured } from "@/lib/alina-library/library-client.server";
import { isLibraryGatewayConfigured } from "@/lib/alina-library/library-gateway.server";
import { isAdminEmailEdge } from "@/lib/auth/edge-auth";
import {
  preparationAlinaAudience,
  preparationAlinaAudienceAdmits,
} from "@/lib/builder/preparation/preparation-alina-audience";
import type { PreparationUser } from "./owner";

/**
 * Who may ask Alina in the preparation (L5c PR N): the preparation's own
 * setting, `ALINA_PREPARATION_AUDIENCE` (owner decision 2026-12-14), not the
 * avatar's `ALINA_AVATAR_AUDIENCE`. An administrator always; every
 * signed-in owner of the project once the setting says `accounts`. Without
 * it, or with an unknown value, only administrators. The admin predicate is
 * the one `requireAdminAccess` uses. The project's ownership is checked
 * before this, in `resolvePreparationOwner`.
 */
export function preparationAlinaAdmits(user: PreparationUser): boolean {
  const admin = Boolean(user.email && isAdminEmailEdge(user.email));
  return preparationAlinaAudienceAdmits(preparationAlinaAudience(), { admin });
}

/** The gateway and the library are set up in this environment. Reads configuration only, calls nothing. */
export function preparationAlinaConfigured(): boolean {
  return isLibraryGatewayConfigured() && isLibraryConfigured();
}

/**
 * What the preparation's `GET` tells the panel, so it shows Alina's column
 * only to someone who can use it, without a request to Alina's route on open
 * (contract §8). The same setting decides the route, so the panel never
 * shows a column the route refuses.
 */
export function preparationAlinaAvailable(user: PreparationUser): boolean {
  return preparationAlinaAdmits(user) && preparationAlinaConfigured();
}
