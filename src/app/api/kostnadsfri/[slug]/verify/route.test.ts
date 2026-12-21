import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getKostnadsfriPageBySlug = vi.hoisted(() => vi.fn());
const backfillKostnadsfriPageProfile = vi.hoisted(() => vi.fn(async () => true));
const markKostnadsfriProfileLookupSettled = vi.hoisted(() => vi.fn(async () => true));
const getAcceptedKostnadsfriMailEvent = vi.hoisted(() => vi.fn());
const recordPageView = vi.hoisted(() => vi.fn(async () => undefined));
const verifyPassword = vi.hoisted(() => vi.fn(() => false));
const isKostnadsfriLookupConfigured = vi.hoisted(() => vi.fn(() => false));
const lookupKostnadsfriProfile = vi.hoisted(() => vi.fn());
const getCurrentUser = vi.hoisted(() => vi.fn(async (): Promise<unknown> => null));
const setAuthCookie = vi.hoisted(() => vi.fn(async () => undefined));
const clearAuthCookie = vi.hoisted(() => vi.fn(async () => undefined));
const createToken = vi.hoisted(() => vi.fn(() => "campaign-token"));
const CAMPAIGN_USER = vi.hoisted(() => ({
  id: "user_campaign",
  email: "kostnadsfri+zax-2-0-ab@kampanj.sajtmaskin.invalid",
  provider: "kostnadsfri",
  password_hash: null,
}));
const findOrCreateKostnadsfriCampaignUser = vi.hoisted(() =>
  vi.fn(async (): Promise<unknown> => CAMPAIGN_USER),
);

vi.mock("@/lib/db/services/kostnadsfri-account", () => ({
  findOrCreateKostnadsfriCampaignUser,
}));

const getKostnadsfriBoundProjectIdForOwner = vi.hoisted(() =>
  vi.fn(async (): Promise<string | null> => null),
);
const getKostnadsfriReentryProject = vi.hoisted(() =>
  vi.fn(async (): Promise<{ projectId: string; chatId: string; userId: string } | null> => null),
);
vi.mock("@/lib/db/services/kostnadsfri-campaign", () => ({
  getKostnadsfriBoundProjectIdForOwner,
  getKostnadsfriReentryProject,
}));

const ensureQuickDemo = vi.hoisted(() => vi.fn(async (): Promise<unknown> => null));
vi.mock("@/lib/db/services/kostnadsfri-quick", () => ({ ensureQuickDemo }));

vi.mock("@/lib/db/services/users", () => ({
  updateUserLastLogin: vi.fn(async () => undefined),
}));

const withRateLimit = vi.hoisted(() =>
  vi.fn((_request: unknown, _endpoint: string, handler: () => Promise<Response>) => handler()),
);
vi.mock("@/lib/rate-limit", () => ({ withRateLimit }));

vi.mock("@/lib/db/services/kostnadsfri", () => ({
  getKostnadsfriPageBySlug,
  backfillKostnadsfriPageProfile,
  markKostnadsfriProfileLookupSettled,
  getAcceptedKostnadsfriMailEvent,
}));

vi.mock("@/lib/db/services/analytics", () => ({
  recordPageView,
}));

vi.mock("@/lib/auth/auth", () => ({
  clearAuthCookie,
  createToken,
  getCurrentUser,
  setAuthCookie,
  verifyPassword,
}));

vi.mock("@/lib/kostnadsfri/profile-lookup", () => ({
  isKostnadsfriLookupConfigured,
  lookupKostnadsfriProfile,
}));

// `after()` needs a request scope in Next; run the callback inline in tests.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: (cb: () => unknown) => void cb() };
});

import { POST } from "./route";
import { generatePassword } from "@/lib/kostnadsfri";
import {
  buildKostnadsfriProfileFallback,
  KOSTNADSFRI_PROFILE_FALLBACK_MISS_TTL_MS,
} from "@/lib/kostnadsfri/company-profile";

const SESSION_ID = "sess_ffffffff-eeee-4ddd-8ccc-bbbbbbbbbbbb";

afterEach(() => {
  vi.clearAllMocks();
  verifyPassword.mockReturnValue(false);
  isKostnadsfriLookupConfigured.mockReturnValue(false);
  getCurrentUser.mockResolvedValue(null);
  findOrCreateKostnadsfriCampaignUser.mockResolvedValue(CAMPAIGN_USER);
  getKostnadsfriBoundProjectIdForOwner.mockResolvedValue(null);
  getKostnadsfriReentryProject.mockResolvedValue(null);
  delete process.env.KOSTNADSFRI_PASSWORD_SEED;
  delete process.env.KOSTNADSFRI_API_KEY;
  delete process.env.QUICK_KOSTNADSFRI;
  ensureQuickDemo.mockResolvedValue(null);
});

beforeEach(() => {
  delete process.env.KOSTNADSFRI_PASSWORD_SEED;
  delete process.env.KOSTNADSFRI_API_KEY;
});

function pageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    slug: "zax-2-0-ab",
    password_hash: "hash",
    company_name: "Zax 2.0 AB",
    industry: null,
    website: null,
    contact_email: null,
    contact_name: null,
    extra_data: null,
    status: "active",
    created_at: new Date("2026-09-01T00:00:00Z"),
    updated_at: new Date("2026-09-01T00:00:00Z"),
    expires_at: null,
    consumed_at: null,
    sent_at: null,
    source: null,
    ...overrides,
  };
}

const LOOKUP_HIT = {
  status: "hit" as const,
  companyName: "Zax 2.0 Aktiebolag",
  contactEmail: "info@zax.example",
  profile: { city: "Kista", businessDescription: "Bolaget skall bedriva frisörverksamhet." },
};

function verifyRequest(
  slug: string,
  password: string,
  forwardedFor?: string,
  extra: Record<string, unknown> = {},
) {
  return new NextRequest(`http://localhost/api/kostnadsfri/${slug}/verify`, {
    method: "POST",
    body: JSON.stringify({ password, ...extra }),
    headers: {
      "content-type": "application/json",
      "x-real-ip": "10.0.0.1",
      ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}),
      cookie: `sajtmaskin_session=${SESSION_ID}`,
    },
  });
}

describe("kostnadsfri verify route", () => {
  it("rejects an invalid slug before lookup", async () => {
    const slug = `acme-${"x".repeat(121)}`;
    const res = await POST(verifyRequest(slug, "secret"), {
      params: Promise.resolve({ slug }),
    });

    expect(res.status).toBe(400);
    expect(getKostnadsfriPageBySlug).not.toHaveBeenCalled();
  });

  it("rejects an oversized request body before lookup", async () => {
    const request = verifyRequest("acme", "secret");
    request.headers.set("content-length", "4097");
    const res = await POST(request, { params: Promise.resolve({ slug: "acme" }) });

    expect(res.status).toBe(413);
    expect(getKostnadsfriPageBySlug).not.toHaveBeenCalled();
  });

  it("rejects an oversized password before lookup or hashing", async () => {
    const res = await POST(verifyRequest("acme", "x".repeat(257)), {
      params: Promise.resolve({ slug: "acme" }),
    });

    expect(res.status).toBe(400);
    expect(getKostnadsfriPageBySlug).not.toHaveBeenCalled();
    expect(verifyPassword).not.toHaveBeenCalled();
  });

  it("returns a generic 503 when deterministic verification is not configured", async () => {
    getKostnadsfriPageBySlug.mockResolvedValueOnce(null);

    const res = await POST(verifyRequest("acme", "secret"), {
      params: Promise.resolve({ slug: "acme" }),
    });
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body).toEqual({
      success: false,
      error: "Länkverifiering är inte konfigurerad.",
    });
    expect(recordPageView).not.toHaveBeenCalled();
  });

  it("records a `verifierad` event only when the deterministic password matches", async () => {
    process.env.KOSTNADSFRI_PASSWORD_SEED = "test-seed";
    getKostnadsfriPageBySlug.mockResolvedValue(null);
    const slug = "jakobs-foretag-ab";
    const params = { params: Promise.resolve({ slug }) };
    // Härlett ur testseeden ovan — inget riktigt lösenord (GitGuardian på #1306
    // flaggade den tidigare inline-raden som "Generic Password").
    const derived = generatePassword(slug);

    const wrong = await POST(verifyRequest(slug, "fel"), params);
    expect(wrong.status).toBe(401);
    expect(recordPageView).not.toHaveBeenCalled();

    const ok = await POST(verifyRequest(slug, derived), params);
    const body = await ok.json();

    expect(ok.status).toBe(200);
    expect(body.companyData.companyName).toBe("Jakobs Foretag AB");
    expect(ok.headers.get("set-cookie")).toContain("sajtmaskin_kostnadsfri_campaign=");
    expect(ok.headers.get("set-cookie")).toContain("HttpOnly");
    expect(recordPageView).toHaveBeenCalledWith(
      "/kostnadsfri/jakobs-foretag-ab/verifierad",
      SESSION_ID,
      undefined,
      "10.0.0.1",
      undefined,
    );
  });

  it("signs only a server-verified accepted mail correlation into the campaign receipt", async () => {
    const messageId = "c".repeat(32);
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValueOnce(pageRow());
    getAcceptedKostnadsfriMailEvent.mockResolvedValueOnce({
      message_id: messageId,
      slug: "zax-2-0-ab",
      variant: "animated",
      outcome: "accepted",
    });

    const res = await POST(
      verifyRequest("zax-2-0-ab", "rätt", "10.9.0.20", {
        mailId: messageId,
        variant: "rent",
      }),
      { params: Promise.resolve({ slug: "zax-2-0-ab" }) },
    );

    expect(res.status).toBe(200);
    expect(getAcceptedKostnadsfriMailEvent).toHaveBeenCalledWith(messageId, "zax-2-0-ab");
    expect(res.headers.get("set-cookie")).toContain("sajtmaskin_kostnadsfri_campaign=");
  });

  it("returns the host session and expires an HTTPS parent-domain leftover", async () => {
    process.env.KOSTNADSFRI_PASSWORD_SEED = "test-seed";
    getKostnadsfriPageBySlug.mockResolvedValue(null);
    const slug = "legacy-cookie-company";
    const request = new NextRequest(
      `https://preview.sajtmaskin.se/api/kostnadsfri/${slug}/verify`,
      {
        method: "POST",
        body: JSON.stringify({ password: generatePassword(slug) }),
        headers: {
          "content-type": "application/json",
          "x-real-ip": "10.0.0.2",
          host: "preview.sajtmaskin.se",
          cookie: `sajtmaskin_session=${SESSION_ID}`,
        },
      },
    );

    const response = await POST(request, { params: Promise.resolve({ slug }) });

    expect(response.status).toBe(200);
    const setCookies = response.headers.getSetCookie();
    expect(setCookies).toHaveLength(3);
    expect(setCookies.some((header) => header.startsWith("__Host-sajtmaskin_session=sess_"))).toBe(
      true,
    );
    expect(
      setCookies.some(
        (header) =>
          header.startsWith("sajtmaskin_session=;") &&
          header.includes("Domain=.sajtmaskin.se") &&
          header.includes("Max-Age=0"),
      ),
    ).toBe(true);
  });
});

// Profilfallbacken (beslutsrad 2026-09-15 «Kostnadsfri / bolagsdata», vänd):
// bara efter korrekt lösenord, bara när profilen saknas, aldrig ett fel.
describe("kostnadsfri verify route — profilfallback", () => {
  const params = { params: Promise.resolve({ slug: "zax-2-0-ab" }) };

  it("frågar inte dashen när raden redan bär en profil", async () => {
    isKostnadsfriLookupConfigured.mockReturnValue(true);
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(
      pageRow({ extra_data: { profile: { city: "Kista" } } }),
    );

    const res = await POST(verifyRequest("zax-2-0-ab", "rätt", "10.9.0.1"), params);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.companyData.profile).toEqual({ city: "Kista" });
    expect(lookupKostnadsfriProfile).not.toHaveBeenCalled();
    expect(backfillKostnadsfriPageProfile).not.toHaveBeenCalled();
  });

  it("frågar inte dashen alls när fallbacken inte är konfigurerad", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());

    const res = await POST(verifyRequest("zax-2-0-ab", "rätt", "10.9.0.2"), params);

    expect(res.status).toBe(200);
    expect(lookupKostnadsfriProfile).not.toHaveBeenCalled();
  });

  it("frågar inte dashen vid fel lösenord", async () => {
    isKostnadsfriLookupConfigured.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());

    const res = await POST(verifyRequest("zax-2-0-ab", "fel", "10.9.0.3"), params);

    expect(res.status).toBe(401);
    expect(lookupKostnadsfriProfile).not.toHaveBeenCalled();
  });

  it("fyller profilen från dashen och skriver tillbaka den till raden", async () => {
    isKostnadsfriLookupConfigured.mockReturnValue(true);
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());
    lookupKostnadsfriProfile.mockResolvedValue(LOOKUP_HIT);

    const res = await POST(verifyRequest("zax-2-0-ab", "rätt", "10.9.0.4"), params);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(lookupKostnadsfriProfile).toHaveBeenCalledWith("zax-2-0-ab");
    expect(body.companyData.profile).toEqual(LOOKUP_HIT.profile);
    // Raden äger namnet — dashens variant skriver inte över det.
    expect(body.companyData.companyName).toBe("Zax 2.0 AB");
    expect(backfillKostnadsfriPageProfile).toHaveBeenCalledWith("zax-2-0-ab", LOOKUP_HIT.profile);
  });

  it("tar registrets namn utan DB-rad, men skriver inte tillbaka något", async () => {
    process.env.KOSTNADSFRI_PASSWORD_SEED = "test-seed";
    isKostnadsfriLookupConfigured.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(null);
    lookupKostnadsfriProfile.mockResolvedValue(LOOKUP_HIT);
    // Härlett ur testseeden, i egen variabel — samma skäl som i det första
    // deterministiska fallet ovan (GitGuardian flaggar inline-formen).
    const slug = "zax-2-0-ab";
    const derived = generatePassword(slug);

    const res = await POST(verifyRequest(slug, derived, "10.9.0.5"), params);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.companyData.companyName).toBe("Zax 2.0 Aktiebolag");
    expect(body.companyData.profile).toEqual(LOOKUP_HIT.profile);
    expect(backfillKostnadsfriPageProfile).not.toHaveBeenCalled();
  });

  it("degraderar till dagens svar när dashen inte svarar", async () => {
    isKostnadsfriLookupConfigured.mockReturnValue(true);
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());
    lookupKostnadsfriProfile.mockResolvedValue({ status: "unavailable", reason: "timeout" });

    const res = await POST(verifyRequest("zax-2-0-ab", "rätt", "10.9.0.6"), params);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.companyData.profile).toBeNull();
    expect(body.companyData.companyName).toBe("Zax 2.0 AB");
    expect(backfillKostnadsfriPageProfile).not.toHaveBeenCalled();
    expect(markKostnadsfriProfileLookupSettled).not.toHaveBeenCalled();
  });

  it("skriver inte tillbaka en träff utan profil men sätter negativ sentinel", async () => {
    isKostnadsfriLookupConfigured.mockReturnValue(true);
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());
    lookupKostnadsfriProfile.mockResolvedValue({ ...LOOKUP_HIT, profile: null });

    const res = await POST(verifyRequest("zax-2-0-ab", "rätt", "10.9.0.7"), params);

    expect(res.status).toBe(200);
    expect(backfillKostnadsfriPageProfile).not.toHaveBeenCalled();
    expect(markKostnadsfriProfileLookupSettled).toHaveBeenCalledWith("zax-2-0-ab", "empty");
  });

  it("sätter negativ sentinel vid miss så nästa verify inte frågar dashen igen", async () => {
    isKostnadsfriLookupConfigured.mockReturnValue(true);
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());
    lookupKostnadsfriProfile.mockResolvedValue({ status: "miss" });

    const res = await POST(verifyRequest("zax-2-0-ab", "rätt", "10.9.0.8"), params);

    expect(res.status).toBe(200);
    expect(markKostnadsfriProfileLookupSettled).toHaveBeenCalledWith("zax-2-0-ab", "miss");
    expect(backfillKostnadsfriPageProfile).not.toHaveBeenCalled();
  });

  it("frågar inte dashen när negativ sentinel fortfarande gäller", async () => {
    isKostnadsfriLookupConfigured.mockReturnValue(true);
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(
      pageRow({ extra_data: { profileFallback: buildKostnadsfriProfileFallback("miss") } }),
    );

    const res = await POST(verifyRequest("zax-2-0-ab", "rätt", "10.9.0.9"), params);

    expect(res.status).toBe(200);
    expect(lookupKostnadsfriProfile).not.toHaveBeenCalled();
    expect(backfillKostnadsfriPageProfile).not.toHaveBeenCalled();
  });

  it("frågar dashen igen när miss-sentinel har passerat 24 h", async () => {
    isKostnadsfriLookupConfigured.mockReturnValue(true);
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(
      pageRow({
        extra_data: {
          profileFallback: buildKostnadsfriProfileFallback(
            "miss",
            new Date(Date.now() - KOSTNADSFRI_PROFILE_FALLBACK_MISS_TTL_MS),
          ),
        },
      }),
    );
    lookupKostnadsfriProfile.mockResolvedValue(LOOKUP_HIT);

    const res = await POST(verifyRequest("zax-2-0-ab", "rätt", "10.9.0.11"), params);

    expect(res.status).toBe(200);
    expect(lookupKostnadsfriProfile).toHaveBeenCalledWith("zax-2-0-ab");
    expect(backfillKostnadsfriPageProfile).toHaveBeenCalledWith("zax-2-0-ab", LOOKUP_HIT.profile);
  });

  it("frågar dashen när profilnyckeln är JSON-null — slotten är tom, inte en giltig push", async () => {
    isKostnadsfriLookupConfigured.mockReturnValue(true);
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow({ extra_data: { profile: null } }));
    lookupKostnadsfriProfile.mockResolvedValue(LOOKUP_HIT);

    const res = await POST(verifyRequest("zax-2-0-ab", "rätt", "10.9.0.10"), params);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(lookupKostnadsfriProfile).toHaveBeenCalledWith("zax-2-0-ab");
    expect(body.companyData.profile).toEqual(LOOKUP_HIT.profile);
    expect(backfillKostnadsfriPageProfile).toHaveBeenCalledWith("zax-2-0-ab", LOOKUP_HIT.profile);
  });

  it("skriver fallback när legacy-profilen inte överlever normalisering", async () => {
    isKostnadsfriLookupConfigured.mockReturnValue(true);
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(
      pageRow({
        extra_data: { profile: { personer: [{ namn: "X" }], aktiekapital: "25.000 SEK" } },
      }),
    );
    lookupKostnadsfriProfile.mockResolvedValue(LOOKUP_HIT);

    const res = await POST(verifyRequest("zax-2-0-ab", "rätt", "10.9.0.12"), params);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(lookupKostnadsfriProfile).toHaveBeenCalledWith("zax-2-0-ab");
    expect(body.companyData.profile).toEqual(LOOKUP_HIT.profile);
    expect(backfillKostnadsfriPageProfile).toHaveBeenCalledWith("zax-2-0-ab", LOOKUP_HIT.profile);
  });

  it("låter giltig push vinna — ingen lookup och ingen overwrite", async () => {
    isKostnadsfriLookupConfigured.mockReturnValue(true);
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(
      pageRow({ extra_data: { profile: { city: "Kista", orgNumber: "559599-5639" } } }),
    );

    const res = await POST(verifyRequest("zax-2-0-ab", "rätt", "10.9.0.13"), params);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.companyData.profile).toEqual({ city: "Kista", orgNumber: "559599-5639" });
    expect(lookupKostnadsfriProfile).not.toHaveBeenCalled();
    expect(backfillKostnadsfriPageProfile).not.toHaveBeenCalled();
  });
});

// Ägarbeslut 2026-10-17 «Kostnadsfri / kampanjkonto».
describe("kostnadsfri verify route — kampanjkonto", () => {
  const params = { params: Promise.resolve({ slug: "zax-2-0-ab" }) };

  function verifyOverHttps(password: string) {
    return new NextRequest("https://sajtmaskin.se/api/kostnadsfri/zax-2-0-ab/verify", {
      method: "POST",
      body: JSON.stringify({ password }),
      headers: { "content-type": "application/json", "x-real-ip": "10.0.0.3" },
    });
  }

  it("loggar in en utloggad besökare i sidans kampanjkonto", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());

    const res = await POST(verifyOverHttps("rätt"), params);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ success: true, account: "campaign" });
    expect(findOrCreateKostnadsfriCampaignUser).toHaveBeenCalledWith({
      email: CAMPAIGN_USER.email,
      companyName: "Zax 2.0 AB",
    });
    // Sessionens fingeravtryck räknas på radens hash; kampanjkontot har ingen.
    expect(createToken).toHaveBeenCalledWith(CAMPAIGN_USER.id, CAMPAIGN_USER.email, null);
    expect(setAuthCookie).toHaveBeenCalledWith("campaign-token", { secure: true });
  });

  it("behåller besökarens eget konto och rör inte kampanjkontot", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());
    getCurrentUser.mockResolvedValue({ id: "user_own", provider: "google" });

    const res = await POST(verifyOverHttps("rätt"), params);

    await expect(res.json()).resolves.toMatchObject({ success: true, account: "existing" });
    expect(findOrCreateKostnadsfriCampaignUser).not.toHaveBeenCalled();
    expect(setAuthCookie).not.toHaveBeenCalled();
  });

  it.each(["kostnadsfri_claimed", "email"])(
    "loggar inte in när adressen ägs av provider %s",
    async (provider) => {
      verifyPassword.mockReturnValue(true);
      getKostnadsfriPageBySlug.mockResolvedValue(pageRow());
      findOrCreateKostnadsfriCampaignUser.mockResolvedValue({ ...CAMPAIGN_USER, provider });

      const res = await POST(verifyOverHttps("rätt"), params);

      await expect(res.json()).resolves.toMatchObject({ success: true, account: "claimed" });
      expect(setAuthCookie).not.toHaveBeenCalled();
      expect(clearAuthCookie).not.toHaveBeenCalled();
    },
  );

  it("loggar ut en annan inbjudans kampanjsession när den här redan är sparad", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());
    getCurrentUser.mockResolvedValue({ id: "user_other_campaign", provider: "kostnadsfri" });
    findOrCreateKostnadsfriCampaignUser.mockResolvedValue({
      ...CAMPAIGN_USER,
      provider: "kostnadsfri_claimed",
    });

    const res = await POST(verifyOverHttps("rätt"), params);

    await expect(res.json()).resolves.toMatchObject({ success: true, account: "claimed" });
    expect(clearAuthCookie).toHaveBeenCalledWith({ secure: true });
    expect(setAuthCookie).not.toHaveBeenCalled();
  });

  it("verifierar inbjudan även när kontot inte kan skapas", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());
    findOrCreateKostnadsfriCampaignUser.mockRejectedValue(new Error("db down"));

    const res = await POST(verifyOverHttps("rätt"), params);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ success: true, account: "unavailable" });
    expect(setAuthCookie).not.toHaveBeenCalled();
  });

  it("loggar ut en annan inbjudans kampanjsession när kontot för den här inte kan slås upp", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());
    getCurrentUser.mockResolvedValue({
      id: "user_other_campaign",
      email: "kostnadsfri+annan-ab@kampanj.sajtmaskin.invalid",
      provider: "kostnadsfri",
    });
    findOrCreateKostnadsfriCampaignUser.mockRejectedValue(new Error("db timeout"));

    const res = await POST(verifyOverHttps("rätt"), params);

    await expect(res.json()).resolves.toMatchObject({ success: true, account: "unavailable" });
    expect(clearAuthCookie).toHaveBeenCalledWith({ secure: true });
    expect(setAuthCookie).not.toHaveBeenCalled();
  });

  it("behåller den här inbjudans egen kampanjsession vid ett tillfälligt uppslagsfel", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());
    getCurrentUser.mockResolvedValue({ ...CAMPAIGN_USER });
    findOrCreateKostnadsfriCampaignUser.mockRejectedValue(new Error("db timeout"));

    const res = await POST(verifyOverHttps("rätt"), params);

    await expect(res.json()).resolves.toMatchObject({ success: true, account: "unavailable" });
    expect(clearAuthCookie).not.toHaveBeenCalled();
  });

  it("skickar med projektet inbjudan redan är bunden till, slaget mot den inloggade ägaren", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());
    getKostnadsfriBoundProjectIdForOwner.mockResolvedValue("proj_original");

    const res = await POST(verifyOverHttps("rätt"), params);

    await expect(res.json()).resolves.toMatchObject({
      success: true,
      account: "campaign",
      boundProjectId: "proj_original",
    });
    expect(getKostnadsfriBoundProjectIdForOwner).toHaveBeenCalledWith("zax-2-0-ab", CAMPAIGN_USER.id);
  });

  it("slår inte upp något bundet projekt när ingen användare är inloggad efteråt", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());
    findOrCreateKostnadsfriCampaignUser.mockResolvedValue({ ...CAMPAIGN_USER, provider: "kostnadsfri_claimed" });

    const body = await (await POST(verifyOverHttps("rätt"), params)).json();

    expect(body).not.toHaveProperty("boundProjectId");
    expect(getKostnadsfriBoundProjectIdForOwner).not.toHaveBeenCalled();
  });

  it("skapar inget konto vid fel lösenord", async () => {
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());

    const res = await POST(verifyOverHttps("fel"), params);

    expect(res.status).toBe(401);
    expect(findOrCreateKostnadsfriCampaignUser).not.toHaveBeenCalled();
    expect(setAuthCookie).not.toHaveBeenCalled();
  });
});

describe("kostnadsfri verify route: snabbförslag efter rätt kod", () => {
  const quickDraft = {
    version: 1 as const,
    nonce: "11111111-2222-4333-8444-555555555555",
    expiresAt: Date.now() + 86_400_000,
    site: {},
    completed: [],
    attempts: 0,
    demoUserId: null,
    pending: null,
  };

  function enableQuick() {
    process.env.QUICK_KOSTNADSFRI = "1";
    process.env.KOSTNADSFRI_PASSWORD_SEED = "test-seed";
    verifyPassword.mockReturnValue(true);
  }

  async function verify(row = pageRow({ industry: "Taxi" }), extra: Record<string, unknown> = {}) {
    getKostnadsfriPageBySlug.mockResolvedValue(row);
    const res = await POST(verifyRequest("zax-2-0-ab", "secret", undefined, extra), {
      params: Promise.resolve({ slug: "zax-2-0-ab" }),
    });
    return { res, body: await res.json() };
  }

  it("lämnar guiden orörd när snabbspåret är avstängt", async () => {
    verifyPassword.mockReturnValue(true);
    const { res, body } = await verify();
    expect(res.status).toBe(200);
    expect(body.quickPath).toBeUndefined();
    expect(ensureQuickDemo).not.toHaveBeenCalled();
  });

  it("ger kampanjbesökaren en relativ adress till förslaget, med mejlets spårning", async () => {
    enableQuick();
    const row = pageRow({ industry: "Taxi" });
    ensureQuickDemo.mockResolvedValue({ page: row, draft: quickDraft });
    getAcceptedKostnadsfriMailEvent.mockResolvedValue(null);
    const { body } = await verify(row, { mailId: "a".repeat(32), variant: "animated" });
    expect(body.account).toBe("campaign");
    const url = new URL(body.quickPath, "http://localhost");
    expect(body.quickPath.startsWith("/kostnadsfri/zax-2-0-ab?visa=")).toBe(true);
    expect(url.searchParams.get("visa")).toMatch(/^[\w-]{43}$/);
    expect(url.searchParams.get("mail_id")).toBe("a".repeat(32));
    expect(url.searchParams.get("variant")).toBe("animated");
    expect(url.hash).toMatch(/^#demo=[\w-]{43}$/);
  });

  it("bygger förslaget av radens bransch och den verifierade profilen", async () => {
    enableQuick();
    const row = pageRow({
      industry: "Taxi",
      extra_data: { profile: { registeredOffice: "Kista", businessDescription: "Bolaget ska bedriva taxitrafik samt därmed förenlig verksamhet." } },
    });
    await verify(row);
    const [slug, prepare] = ensureQuickDemo.mock.calls[0] as unknown as [string, (page: typeof row) => unknown];
    expect(slug).toBe("zax-2-0-ab");
    expect(prepare(row)).toMatchObject({ template: "transport", place: "Kista", offerings: [{ title: "Taxitrafik" }] });
  });

  // Den klassiska vägen (länk och kod) är kampanjens mätbas och ändras inte av D7
  // (2026-12-07): utan igenkänd bransch får företaget guiden, som förut.
  it("skapar inget nytt förslag efter koden när branschen inte känns igen", async () => {
    enableQuick();
    const unknown = pageRow({
      industry: "Övrigt",
      extra_data: { profile: { businessDescription: "Bolaget ska bedriva taxitrafik samt därmed förenlig verksamhet." } },
    });
    await verify(unknown);
    const [, prepare] = ensureQuickDemo.mock.calls[0] as unknown as [string, (page: Record<string, unknown>) => unknown];
    expect(prepare(unknown)).toBeNull();
    expect(prepare({ ...unknown, industry: null })).toBeNull();
    expect(prepare({ ...unknown, industry: "Lagerbolag" })).toBeNull();
    expect(prepare({ ...unknown, industry: "Taxi" })).toMatchObject({ template: "transport" });

    // En fotomall kräver en styrkt undertyp och räknas som igenkänd.
    const barber = pageRow({
      company_name: "Melvins Barbershop AB",
      industry: "Övrigt",
      extra_data: { profile: { businessDescription: "Bolaget ska bedriva herrklippning och skäggvård." } },
    });
    await verify(barber);
    const [, preparePhoto] = ensureQuickDemo.mock.calls[1] as unknown as [string, (page: typeof barber) => unknown];
    expect(preparePhoto(barber)).toMatchObject({ template: "barber" });
  });

  it("behåller guiden för eget konto och för ett bygge som startade i guiden", async () => {
    enableQuick();
    getCurrentUser.mockResolvedValue({ id: "user_own", email: "eget@example.com", provider: "email" });
    expect((await verify()).body.quickPath).toBeUndefined();
    getCurrentUser.mockResolvedValue(null);
    getKostnadsfriBoundProjectIdForOwner.mockResolvedValue("project_legacy");
    const { body } = await verify();
    expect(body.boundProjectId).toBe("project_legacy");
    expect(body.quickPath).toBeUndefined();
    expect(ensureQuickDemo).not.toHaveBeenCalled();
  });

  it("leder tillbaka till förslaget när projektet skapades från det", async () => {
    enableQuick();
    getKostnadsfriBoundProjectIdForOwner.mockResolvedValue("project_quick");
    const row = pageRow({ industry: "Taxi", extra_data: { quickBuilder: { version: 1 } } });
    ensureQuickDemo.mockResolvedValue({ page: row, draft: quickDraft });
    expect((await verify(row)).body.quickPath).toContain("?visa=");
  });

  it("verifierar ändå när förslaget inte kan förberedas", async () => {
    enableQuick();
    ensureQuickDemo.mockRejectedValue(new Error("db down"));
    const { res, body } = await verify();
    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.quickPath).toBeUndefined();
  });
});

// Återinträde (ägarbeslut 2026-12-07): en sajt som redan byggts på inbjudans
// osparade kampanjkonto öppnas i byggaren med länk och kod, även efter
// förslagets tidsgräns och inbjudans slutdatum. Inget nytt gratisbygge.
describe("kostnadsfri verify route: återinträde till en byggd sajt", () => {
  const params = { params: Promise.resolve({ slug: "zax-2-0-ab" }) };
  const built = { projectId: "project_built", chatId: "chat_built", userId: CAMPAIGN_USER.id };
  const ended = { expires_at: new Date("2026-11-01T00:00:00Z") };

  async function verify(row: ReturnType<typeof pageRow>, password = "rätt") {
    getKostnadsfriPageBySlug.mockResolvedValue(row);
    const res = await POST(verifyRequest("zax-2-0-ab", password), params);
    return { res, body: await res.json() };
  }

  it("leder kampanjkontot till byggaren med den byggda sajten i stället för guiden", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriBoundProjectIdForOwner.mockResolvedValue("project_built");
    getKostnadsfriReentryProject.mockResolvedValue(built);
    const { res, body } = await verify(pageRow());
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, account: "campaign" });
    expect(body.reentryPath).toBe("/builder?project=project_built&chatId=chat_built");
    expect(body.quickPath).toBeUndefined();
  });

  it("ger ingen återinträdesadress när inget har byggts, så guiden fungerar som förut", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriBoundProjectIdForOwner.mockResolvedValue("project_bound");
    const { res, body } = await verify(pageRow());
    expect(res.status).toBe(200);
    expect(body.boundProjectId).toBe("project_bound");
    expect(body).not.toHaveProperty("reentryPath");
  });

  it("öppnar den byggda sajten efter inbjudans slutdatum, men bara med rätt kod", async () => {
    getKostnadsfriReentryProject.mockResolvedValue(built);
    const wrong = await verify(pageRow(ended), "fel");
    expect(wrong.res.status).toBe(401);
    expect(setAuthCookie).not.toHaveBeenCalled();

    verifyPassword.mockReturnValue(true);
    const { res, body } = await verify(pageRow(ended));
    expect(res.status).toBe(200);
    expect(body.reentryPath).toBe("/builder?project=project_built&chatId=chat_built");
    expect(setAuthCookie).toHaveBeenCalled();
  });

  it("säger att länken gått ut efter slutdatum när inget har byggts", async () => {
    verifyPassword.mockReturnValue(true);
    const { res, body } = await verify(pageRow(ended));
    expect(res.status).toBe(403);
    expect(body.error).toBe("Denna länk har gått ut.");
    expect(verifyPassword).not.toHaveBeenCalled();
    expect(findOrCreateKostnadsfriCampaignUser).not.toHaveBeenCalled();
  });

  it("håller en inbjudan som ägaren stängt för hand stängd, också med byggt projekt och rätt kod", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriReentryProject.mockResolvedValue(built);
    for (const row of [pageRow({ status: "expired" }), pageRow({ status: "expired", ...ended })]) {
      const { res, body } = await verify(row);
      expect(res.status).toBe(403);
      expect(body).toEqual({ success: false, error: "Denna länk har gått ut." });
    }
    expect(getKostnadsfriReentryProject).not.toHaveBeenCalled();
    expect(verifyPassword).not.toHaveBeenCalled();
    expect(findOrCreateKostnadsfriCampaignUser).not.toHaveBeenCalled();
    expect(setAuthCookie).not.toHaveBeenCalled();
  });

  it("öppnar inget efter slutdatum för en besökare som är inloggad med ett eget konto", async () => {
    verifyPassword.mockReturnValue(true);
    getKostnadsfriReentryProject.mockResolvedValue(built);
    getCurrentUser.mockResolvedValue({ id: "user_own", email: "eget@example.com", provider: "email" });
    const { res, body } = await verify(pageRow(ended));
    expect(res.status).toBe(403);
    expect(body.error).toBe("Denna länk har gått ut.");
    expect(setAuthCookie).not.toHaveBeenCalled();
  });

  it("ändrar inget för ett sparat konto: verify svarar claimed utan återinträde", async () => {
    verifyPassword.mockReturnValue(true);
    findOrCreateKostnadsfriCampaignUser.mockResolvedValue({ ...CAMPAIGN_USER, provider: "kostnadsfri_claimed" });
    const { body } = await verify(pageRow());
    expect(body.account).toBe("claimed");
    expect(body).not.toHaveProperty("reentryPath");
    expect(getKostnadsfriReentryProject).not.toHaveBeenCalled();
  });
});

// Ägarbeslutet 2026-12-06 (PR #1946) gäller med begränsningen av kodförsök kvar:
// koden ger nu också förslagets nycklar, så gränsen får inte falla bort.
describe("kostnadsfri verify route: begränsning av kodförsök", () => {
  it("prövar varje kod genom IP-gränsen, 10 försök per 15 minuter", async () => {
    const { RATE_LIMITS } = await vi.importActual<typeof import("@/lib/rate-limit")>("@/lib/rate-limit");
    expect(RATE_LIMITS["kostnadsfri:verify"]).toEqual({ maxRequests: 10, windowMs: 15 * 60 * 1000 });
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow());

    const res = await POST(verifyRequest("zax-2-0-ab", "fel"), { params: Promise.resolve({ slug: "zax-2-0-ab" }) });

    expect(res.status).toBe(401);
    expect(withRateLimit).toHaveBeenCalledTimes(1);
    expect(withRateLimit.mock.calls[0]?.[1]).toBe("kostnadsfri:verify");
  });

  it("svarar 429 utan att pröva koden, logga in eller skapa förslaget när gränsen är nådd", async () => {
    process.env.QUICK_KOSTNADSFRI = "1";
    process.env.KOSTNADSFRI_PASSWORD_SEED = "test-seed";
    verifyPassword.mockReturnValue(true);
    getKostnadsfriPageBySlug.mockResolvedValue(pageRow({ industry: "Taxi" }));
    withRateLimit.mockImplementationOnce(async () =>
      new Response(JSON.stringify({ error: "Too many requests" }), { status: 429 }),
    );

    const res = await POST(verifyRequest("zax-2-0-ab", "secret"), { params: Promise.resolve({ slug: "zax-2-0-ab" }) });

    expect(res.status).toBe(429);
    expect(getKostnadsfriPageBySlug).not.toHaveBeenCalled();
    expect(verifyPassword).not.toHaveBeenCalled();
    expect(findOrCreateKostnadsfriCampaignUser).not.toHaveBeenCalled();
    expect(ensureQuickDemo).not.toHaveBeenCalled();
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

