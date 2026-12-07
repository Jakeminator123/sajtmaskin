/**
 * The user shape that auth routes send to the browser (`/api/auth/me`,
 * `/api/auth/login`). One serializer so the routes cannot drift apart.
 *
 * GitHub: only the login and a connected flag leave the server. The OAuth
 * token stays in the database; server routes read it from `getCurrentUser`.
 */
import type { User } from "@/lib/db/services/shared";
import { isAdminEmailEdge } from "@/lib/auth/edge-auth";

export type PublicAuthUser = {
  id: string;
  email: string | null;
  name: string | null;
  image: string | null;
  diamonds: number;
  freeGenerationAvailable: boolean;
  /**
   * Kostnadsfria versioner kvar (H25, högst `FREE_GENERATION_VERSIONS`).
   * Bara `/api/auth/me` räknar fram talet; saknas det gäller
   * `freeGenerationAvailable`.
   */
  freeGenerationsRemaining?: number;
  provider: string | null;
  emailVerified: boolean;
  github_username: string | null;
  github_connected: boolean;
  /**
   * Display only: the builder shows internal generation details (model
   * reasoning, work log) to admins. Admin APIs still check on the server.
   */
  isAdmin: boolean;
};

type PublicAuthUserSource = Pick<
  User,
  | "id"
  | "email"
  | "name"
  | "image"
  | "diamonds"
  | "free_generation_available"
  | "provider"
  | "email_verified"
  | "github_token"
  | "github_username"
>;

export function toPublicAuthUser(
  user: PublicAuthUserSource,
  extras: { freeGenerationsRemaining?: number | null } = {},
): PublicAuthUser {
  const githubUsername = user.github_username?.trim() || null;
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    image: user.image,
    diamonds: user.diamonds,
    freeGenerationAvailable: user.free_generation_available,
    ...(typeof extras.freeGenerationsRemaining === "number"
      ? { freeGenerationsRemaining: extras.freeGenerationsRemaining }
      : {}),
    provider: user.provider,
    emailVerified: user.email_verified,
    github_username: githubUsername,
    // Same condition as the export route's "GitHub is not connected" check.
    github_connected: Boolean(user.github_token && githubUsername),
    isAdmin: Boolean(user.email && isAdminEmailEdge(user.email)),
  };
}
