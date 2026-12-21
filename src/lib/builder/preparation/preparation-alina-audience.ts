/**
 * Who may ask Alina in the preparation before the first build (L5c PR N;
 * owner decision 2026-12-14): its own setting, apart from the voice
 * avatar's `ALINA_AVATAR_AUDIENCE`. `ALINA_PREPARATION_AUDIENCE` is a
 * comma list, read like the avatar's:
 *
 * - `admin` (default): administrators only.
 * - `accounts`: every signed-in account that owns the project.
 *
 * Administrators are always included. An unknown value is ignored, so a typo
 * keeps the preparation's Alina closed rather than open. This setting opens
 * nothing for the avatar, and the avatar's audience opens nothing here. It
 * decides both what the preparation's `GET` tells the panel and whether
 * Alina's route answers. No server imports.
 */
export type PreparationAlinaAudience = { accounts: boolean };

export function parsePreparationAlinaAudience(raw: string | null | undefined): PreparationAlinaAudience {
  const values = (raw ?? "").split(",").map((value) => value.trim().toLowerCase());
  return { accounts: values.includes("accounts") };
}

export function preparationAlinaAudience(): PreparationAlinaAudience {
  return parsePreparationAlinaAudience(process.env.ALINA_PREPARATION_AUDIENCE);
}

/** The account owns the project already (the route checks that first); this decides only who among owners. */
export function preparationAlinaAudienceAdmits(
  audience: PreparationAlinaAudience,
  visitor: { admin: boolean },
): boolean {
  return visitor.admin || audience.accounts;
}
