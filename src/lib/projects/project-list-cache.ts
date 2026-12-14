/**
 * Redis-cachen för ägarens projektlista (`GET /api/projects`, 120 s).
 *
 * Nyckeln är per begärare: inloggad med gästcookie, bara inloggad, bara gäst.
 * Posten bär versionerna för begärarens användare och session
 * (`readVersionedCache`). En ändring byter versionerna för projektets ägare i
 * stället för att radera nycklar, av två skäl: skrivaren vet ägaren men inte
 * vilken gästcookie varje läsare har, och en läsning som hämtade databasen
 * före ändringen får inte lägga tillbaka den gamla listan.
 *
 * Ett projekt kommer in i listan när det slutar vara tomt (SM-133,
 * `startedProjectCondition`), i praktiken när första chatten skapas. Därför
 * nollar både `POST /api/projects` och chattskapandet i
 * `create-chat-stream-post.ts` cachen här, så att ett nytt bygge syns direkt.
 * Ändringar av ett befintligt projekt nollar via `invalidateProjectCaches`
 * (`project-cache.ts`), som skrivarna i `services/projects.ts` anropar.
 */
import {
  bumpCacheVersions,
  readVersionedCache,
  writeVersionedCache,
  type VersionedCacheRead,
} from "@/lib/data/redis";

const LIST_PREFIX = "projects:list";
const LIST_TTL_SECONDS = 120;

/** Ägarsegmentet i nyckeln, exakt som listan läser det. */
export function projectListOwnerSegment(userId: string | null, sessionId: string | null): string {
  if (userId && sessionId) return `user:${userId}:session:${sessionId}`;
  if (userId) return `user:${userId}`;
  if (sessionId) return `session:${sessionId}`;
  return "anonymous";
}

export function projectListCacheKey(userId: string | null, sessionId: string | null): string {
  return `${LIST_PREFIX}:${projectListOwnerSegment(userId, sessionId)}`;
}

/**
 * Versionerna för en ägare. En lista för (användare, session) visar
 * användarens projekt och sessionens projekt som ingen tagit över, så den
 * beror på båda; en ändring av ett projekt byter versionerna för dess ägare.
 */
export function projectOwnerVersionKeys(userId: string | null, sessionId: string | null): string[] {
  return [
    userId ? `projects:user:${userId}` : null,
    sessionId ? `projects:session:${sessionId}` : null,
  ].filter((value): value is string => Boolean(value));
}

export async function readProjectListCache<T>(
  userId: string | null,
  sessionId: string | null,
): Promise<VersionedCacheRead<T>> {
  return readVersionedCache<T>(
    projectListCacheKey(userId, sessionId),
    projectOwnerVersionKeys(userId, sessionId),
  );
}

/** `stamp` kommer från `readProjectListCache`, som lästes före databasen. */
export async function writeProjectListCache(
  userId: string | null,
  sessionId: string | null,
  stamp: string | null,
  value: unknown,
): Promise<void> {
  await writeVersionedCache(projectListCacheKey(userId, sessionId), stamp, value, LIST_TTL_SECONDS);
}

/**
 * Gör varje lista ägaren kan stå i inaktuell, oavsett begärarens gästcookie.
 * Kastar aldrig: `bumpCacheVersions` loggar Redis-fel.
 */
export async function invalidateProjectListCache(
  userId: string | null,
  sessionId: string | null,
): Promise<void> {
  await bumpCacheVersions(projectOwnerVersionKeys(userId, sessionId));
}
