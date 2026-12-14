/**
 * Redis-cachen för projektets `project_data` (`GET /api/projects/[id]`, 120 s)
 * och den gemensamma nollningen efter en skrivning.
 *
 * Nyckeln är projektets id, inte begäraren: rutten prövar ägaren mot databasen
 * vid varje anrop, också vid träff, så ett gästprojekt som tagits över eller
 * raderats slutar svaras direkt. Projektets rad läses därför alltid färsk; bara
 * datan (kod, filer, meddelanden) cachas.
 *
 * Skrivarna av projektets data och namn anropar `invalidateProjectCaches`
 * efter sin commit: `saveProjectData`, skapa, ändra, byt namn, tumnagel, radera
 * och övertagandet av ett gästprojekt i `services/projects.ts`, så att också
 * inställningar, miljövariabler, chattstart och export syns direkt.
 *
 * Nollar inte (listan kan visa det gamla i högst 120 s, som före versionerna):
 * Vercel-länken, publiceringsidentiteten och domänfunktionerna i samma fil,
 * flytten av kampanjprojekt till kundens konto (`kostnadsfri-account.ts`),
 * `domain-orders.ts` och städningen i `project-cleanup.ts`.
 */
import {
  bumpCacheVersions,
  readVersionedCache,
  writeVersionedCache,
  type VersionedCacheRead,
} from "@/lib/data/redis";
import type { ProjectData } from "@/lib/db/services/shared";
import { projectOwnerVersionKeys } from "./project-list-cache";

const DATA_TTL_SECONDS = 120;

function projectDataCacheKey(projectId: string): string {
  return `project-data:${projectId}`;
}

function projectVersionKey(projectId: string): string {
  return `project:${projectId}`;
}

export async function readProjectDataCache(
  projectId: string,
): Promise<VersionedCacheRead<ProjectData | null>> {
  return readVersionedCache<ProjectData | null>(projectDataCacheKey(projectId), [
    projectVersionKey(projectId),
  ]);
}

/** `stamp` kommer från `readProjectDataCache`, som lästes före databasen. */
export async function writeProjectDataCache(
  projectId: string,
  stamp: string | null,
  data: ProjectData | null,
): Promise<void> {
  await writeVersionedCache(projectDataCacheKey(projectId), stamp, data, DATA_TTL_SECONDS);
}

export type ProjectCacheOwner = { userId: string | null; sessionId: string | null };

/**
 * Efter varje skrivning av ett projekts rad eller data: byter projektets
 * version (detaljen) och ägarens (listorna). `owner` är projektets ägare enligt
 * databasen. Kastar aldrig.
 */
export async function invalidateProjectCaches(
  projectId: string,
  owner: ProjectCacheOwner,
): Promise<void> {
  await bumpCacheVersions([
    projectVersionKey(projectId),
    ...projectOwnerVersionKeys(owner.userId, owner.sessionId),
  ]);
}
