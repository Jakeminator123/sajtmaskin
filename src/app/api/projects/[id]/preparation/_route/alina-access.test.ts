// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Who may ask Alina in the preparation (owner decision 2026-12-14): its own
// setting, `ALINA_PREPARATION_AUDIENCE`, apart from the avatar's
// `ALINA_AVATAR_AUDIENCE`. The gateway and the library count as set up; no
// call reaches either.
vi.mock("@/lib/alina-library/library-client.server", () => ({ isLibraryConfigured: () => true }));
vi.mock("@/lib/alina-library/library-gateway.server", () => ({ isLibraryGatewayConfigured: () => true }));

import { alinaAudience, alinaAudienceAdmits } from "@/lib/avatar/alina-audience";
import { preparationAlinaAdmits, preparationAlinaAvailable } from "./alina-access";

const customer = { id: "user_1", name: "Eva", email: "eva@example.se" };
const admin = { id: "user_2", name: "Ada", email: "admin@sajtmaskin.test" };

beforeEach(() => {
  vi.stubEnv("ADMIN_EMAILS", "admin@sajtmaskin.test");
  vi.stubEnv("SUPERADMIN_EMAIL", "");
  vi.stubEnv("ALINA_AVATAR_AUDIENCE", "");
  vi.stubEnv("ALINA_PREPARATION_AUDIENCE", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Alina i förberedelsen: egen inställning", () => {
  it("(1) avatarens publik öppnar inte förberedelsen för ett vanligt konto", () => {
    vi.stubEnv("ALINA_AVATAR_AUDIENCE", "accounts");
    expect(preparationAlinaAdmits(customer)).toBe(false);
    expect(preparationAlinaAvailable(customer)).toBe(false);
  });

  it("(2) ALINA_PREPARATION_AUDIENCE=accounts öppnar förberedelsen för ett vanligt konto", () => {
    vi.stubEnv("ALINA_PREPARATION_AUDIENCE", "accounts");
    expect(preparationAlinaAdmits(customer)).toBe(true);
    expect(preparationAlinaAvailable(customer)).toBe(true);
  });

  it("(3) en administratör får alltid förberedelsens Alina", () => {
    for (const value of ["", "admin", "accounts", "okänt"]) {
      vi.stubEnv("ALINA_PREPARATION_AUDIENCE", value);
      expect(preparationAlinaAdmits(admin)).toBe(true);
    }
  });

  it("(4) förvalet och ett okänt värde håller stängt", () => {
    for (const value of [undefined, "", "admin", "Accounts-all", "all", "campaign", "true", "1"]) {
      if (value === undefined) delete process.env.ALINA_PREPARATION_AUDIENCE;
      else vi.stubEnv("ALINA_PREPARATION_AUDIENCE", value);
      expect(preparationAlinaAdmits(customer)).toBe(false);
    }
    // Same tolerance as the avatar's list: case and spaces.
    vi.stubEnv("ALINA_PREPARATION_AUDIENCE", " Accounts ");
    expect(preparationAlinaAdmits(customer)).toBe(true);
  });

  it("(5) förberedelsens inställning ändrar ingenting för röstavataren", () => {
    vi.stubEnv("ALINA_PREPARATION_AUDIENCE", "accounts");
    expect(alinaAudience()).toEqual({ accounts: false, campaign: false });
    expect(alinaAudienceAdmits(alinaAudience(), { signedIn: true, admin: false })).toBe(false);
  });
});
