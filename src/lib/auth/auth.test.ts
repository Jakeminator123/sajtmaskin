import crypto from "crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cookies, headers } from "next/headers";
import {
  AUTH_COOKIE_HOST_NAME,
  AUTH_COOKIE_LEGACY_NAME,
  SESSION_COOKIE_HOST_NAME,
  SESSION_COOKIE_LEGACY_NAME,
} from "./host-cookies";
import { getTokenFromRequestEdge, verifyTokenEdge } from "./edge-auth";
import { SECRETS } from "@/lib/config";

const claimUnclaimedSessionProjects = vi.hoisted(() => vi.fn());

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    set: vi.fn(),
    get: vi.fn(),
    getAll: vi.fn(() => []),
    delete: vi.fn(),
  })),
  headers: vi.fn(async () => ({
    get: vi.fn(() => null),
  })),
}));

// The only write that could move project ownership. Mocked so a claim would be
// observable instead of throwing on the missing database connection.
vi.mock("@/lib/db/services/projects", () => ({ claimUnclaimedSessionProjects }));

vi.mock("@/lib/db/services/users", () => ({
  getUserById: vi.fn(),
  getUserByEmail: vi.fn(),
  createUser: vi.fn(),
  createGoogleUser: vi.fn(),
  updateUserLastLogin: vi.fn(),
  isAdminEmail: vi.fn(() => false),
  setUserDiamonds: vi.fn(),
  markEmailVerified: vi.fn(),
}));

vi.mock("@/lib/config", () => ({
  SECRETS: {
    jwtSecret: "unit-test-jwt-secret",
    googleClientId: "google-client-id",
    googleClientSecret: "google-client-secret",
    superadminEmail: "",
    superadminPassword: "",
    testUserEmail: "",
    testUserPassword: "",
  },
  URLS: {
    googleCallbackUrl: "http://localhost:3000/api/auth/google/callback",
  },
  IS_PRODUCTION: false,
}));

const VALID_GUEST = "sess_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const OTHER_GUEST = "sess_11111111-2222-4333-8444-555555555555";

/** One `headers()` resolution with the exact header set a test needs. */
function mockIncomingHeaders(values: Record<string, string>): void {
  vi.mocked(headers).mockResolvedValueOnce({
    get: (name: string) => values[name.toLowerCase()] ?? null,
  } as never);
}

// The `...Once` queues below must not survive a test: a reader that returns
// early leaves its cookie-store mock unconsumed and would shift the next test.
beforeEach(() => {
  vi.mocked(cookies).mockReset();
  vi.mocked(cookies).mockResolvedValue({
    set: vi.fn(),
    get: vi.fn(),
    getAll: vi.fn(() => []),
    delete: vi.fn(),
  } as never);
  vi.mocked(headers).mockReset();
  vi.mocked(headers).mockResolvedValue({ get: () => null } as never);
});

function mockCookieStore(overrides?: { getAll?: () => { name: string; value: string }[] }) {
  const set = vi.fn();
  const getAll = vi.fn(overrides?.getAll ?? (() => []));
  vi.mocked(cookies).mockResolvedValueOnce({
    set,
    get: vi.fn(),
    getAll,
    delete: vi.fn(),
  } as never);
  return { set, getAll };
}

describe("auth token security", () => {
  let auth: typeof import("./auth");

  beforeAll(async () => {
    auth = await import("./auth");
  });

  beforeEach(() => {
    claimUnclaimedSessionProjects.mockReset();
    claimUnclaimedSessionProjects.mockResolvedValue(["proj_1"]);
  });

  it("jämför lösenordshashar utan att godkänna ett avvikande eller avhugget hash", () => {
    const password = crypto.randomBytes(12).toString("base64url");
    const stored = auth.hashPassword(password);
    expect(auth.verifyPassword(password, stored)).toBe(true);
    expect(auth.verifyPassword(`${password}!`, stored)).toBe(false);
    expect(auth.verifyPassword(password, stored.slice(0, -2))).toBe(false);
    expect(auth.verifyPassword(password, "inte-en-hash")).toBe(false);
  });

  it("refuses signing and verification with an empty HMAC key", () => {
    const originalSecret = SECRETS.jwtSecret;
    Object.defineProperty(SECRETS, "jwtSecret", { value: "", configurable: true });
    try {
      const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
      const body = Buffer.from(JSON.stringify({ userId: "victim", email: "victim@example.test", iat: 1, exp: 4_000_000_000 })).toString("base64url");
      const signature = crypto.createHmac("sha256", "").update(`${header}.${body}`).digest("base64url");
      expect(auth.verifyToken(`${header}.${body}.${signature}`)).toBeNull();
      expect(() => auth.createToken("victim", "victim@example.test", null)).toThrow("JWT_SECRET");
    } finally {
      Object.defineProperty(SECRETS, "jwtSecret", { value: originalSecret, configurable: true });
    }
  });

  it("creates and verifies JWT tokens", () => {
    const token = auth.createToken("user_1", "user@example.com", null);
    const payload = auth.verifyToken(token);

    expect(payload).not.toBeNull();
    expect(payload?.userId).toBe("user_1");
    expect(payload?.email).toBe("user@example.com");
  });

  it("rejects tampered JWT signatures", () => {
    const token = auth.createToken("user_2", "tamper@example.com", null);
    const [header, body, signature] = token.split(".");
    const tamperedSignature = `${signature.slice(0, -1)}x`;
    const tampered = `${header}.${body}.${tamperedSignature}`;

    expect(auth.verifyToken(tampered)).toBeNull();
    expect(auth.verifyToken(`${token}.extra`)).toBeNull();
    expect(auth.verifyToken(`${"x".repeat(8_193)}.body.signature`)).toBeNull();
  });

  it("rejects expired JWT tokens", () => {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const body = Buffer.from(
      JSON.stringify({
        userId: "user_expired",
        email: "expired@example.com",
        iat: 1,
        exp: 2,
      }),
    ).toString("base64url");
    const signature = crypto
      .createHmac("sha256", "unit-test-jwt-secret")
      .update(`${header}.${body}`)
      .digest("base64url");

    const expiredToken = `${header}.${body}.${signature}`;
    expect(auth.verifyToken(expiredToken)).toBeNull();
  });

  it("adds OAuth state and PKCE to the Google authorization URL", () => {
    const url = new URL(
      auth.getGoogleAuthUrl(
        "signed-state",
        "https://sajtmaskin.se/api/auth/google/callback",
        "pkce-challenge",
      ),
    );

    expect(url.searchParams.get("state")).toBe("signed-state");
    expect(url.searchParams.get("code_challenge")).toBe("pkce-challenge");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://sajtmaskin.se/api/auth/google/callback",
    );
  });

  it("rejects malformed or oversized Google token responses", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: "access-only" }))
      .mockResolvedValueOnce(
        Response.json({ access_token: "a".repeat(8_193), id_token: "id-token" }),
      );
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(auth.exchangeGoogleCode("code")).resolves.toBeNull();
      await expect(auth.exchangeGoogleCode("code")).resolves.toBeNull();
      expect(fetchMock.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects malformed Google user profiles", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({ id: "google-id", email: "person@example.com", name: { nested: true } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(auth.getGoogleUserInfo("access-token")).resolves.toBeNull();
      expect(fetchMock).toHaveBeenCalledWith(
        "https://www.googleapis.com/oauth2/v2/userinfo",
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("extracts token from authorization header and cookie", () => {
    const fromHeader = new Request("https://example.com", {
      headers: { authorization: "Bearer token_from_header" },
    });
    expect(auth.getTokenFromRequest(fromHeader)).toBe("token_from_header");

    const fromCookie = new Request("http://127.0.0.1:3010", {
      headers: { cookie: "foo=bar; sajtmaskin_auth=token_from_cookie; x=y" },
    });
    expect(auth.getTokenFromRequest(fromCookie)).toBe("token_from_cookie");
  });

  it("does not accept a lone leftover auth cookie as a session over HTTPS", () => {
    const request = new Request("https://sajtmaskin.se/", {
      headers: { cookie: `${AUTH_COOKIE_LEGACY_NAME}=leftover_jwt` },
    });
    expect(auth.getTokenFromRequest(request)).toBeNull();
    expect(getTokenFromRequestEdge(request)).toBeNull();
  });

  it("prefers the __Host- auth cookie over a leftover unprefixed name", () => {
    const request = new Request("https://sajtmaskin.se/", {
      headers: {
        cookie: `${AUTH_COOKIE_LEGACY_NAME}=legacy_token; ${AUTH_COOKIE_HOST_NAME}=host_token`,
      },
    });
    expect(auth.getTokenFromRequest(request)).toBe("host_token");
    expect(getTokenFromRequestEdge(request)).toBe("host_token");
  });

  it("refuses a duplicated auth cookie name instead of first-wins", () => {
    const request = new Request("https://sajtmaskin.se/", {
      headers: {
        cookie: `${AUTH_COOKIE_LEGACY_NAME}=host_only_token; ${AUTH_COOKIE_LEGACY_NAME}=parent_domain_token`,
      },
    });
    expect(auth.getTokenFromRequest(request)).toBeNull();
    expect(getTokenFromRequestEdge(request)).toBeNull();
  });

  it("uses __Host- when the leftover name is duplicated", () => {
    const request = new Request("https://sajtmaskin.se/", {
      headers: {
        cookie: [
          `${AUTH_COOKIE_LEGACY_NAME}=host_only_token`,
          `${AUTH_COOKIE_LEGACY_NAME}=parent_domain_token`,
          `${AUTH_COOKIE_HOST_NAME}=host_token`,
        ].join("; "),
      },
    });
    expect(auth.getTokenFromRequest(request)).toBe("host_token");
  });

  it("writes __Host- and expires the leftover name over HTTPS", async () => {
    const { set } = mockCookieStore();

    await auth.setAuthCookie("fresh_token", { secure: true });

    expect(set).toHaveBeenCalledWith(
      AUTH_COOKIE_HOST_NAME,
      "fresh_token",
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
      }),
    );
    expect(set).toHaveBeenCalledWith(
      AUTH_COOKIE_LEGACY_NAME,
      "",
      expect.objectContaining({
        path: "/",
        maxAge: 0,
        secure: true,
      }),
    );
    const writeOptions = set.mock.calls[0]?.[2] as { domain?: string };
    expect(writeOptions.domain).toBeUndefined();
  });

  it("keeps the unprefixed name on local HTTP so __Host- is not sent without Secure", async () => {
    const { set } = mockCookieStore();

    await auth.setAuthCookie("dev_token", { secure: false });

    expect(set).toHaveBeenCalledWith(
      AUTH_COOKIE_LEGACY_NAME,
      "dev_token",
      expect.objectContaining({ secure: false, path: "/", httpOnly: true }),
    );
    expect(set.mock.calls.some((call) => call[0] === AUTH_COOKIE_HOST_NAME)).toBe(
      false,
    );
  });

  it("clears both auth cookie names on logout", async () => {
    const { set } = mockCookieStore();

    await auth.clearAuthCookie({ secure: true });

    const names = set.mock.calls.map((call) => call[0]);
    expect(names).toContain(AUTH_COOKIE_HOST_NAME);
    expect(names).toContain(AUTH_COOKIE_LEGACY_NAME);
    expect(
      set.mock.calls.every((call) => (call[2] as { maxAge: number }).maxAge === 0),
    ).toBe(true);
  });

  it("expires the leftover auth name on the parent Domain over HTTPS", async () => {
    const { set } = mockCookieStore();
    mockIncomingHeaders({ host: "preview.sajtmaskin.se" });

    await auth.clearAuthCookie({ secure: true });

    const leftover = set.mock.calls.find(
      (call) => call[0] === AUTH_COOKIE_LEGACY_NAME,
    );
    expect(leftover?.[2]).toMatchObject({
      domain: ".sajtmaskin.se",
      maxAge: 0,
      path: "/",
      secure: true,
    });
    const hostCookie = set.mock.calls.find(
      (call) => call[0] === AUTH_COOKIE_HOST_NAME,
    );
    expect((hostCookie?.[2] as { domain?: string }).domain).toBeUndefined();
  });
});

describe("server-component auth cookie reader", () => {
  let auth: typeof import("./auth");
  let users: typeof import("@/lib/db/services/users");

  beforeAll(async () => {
    auth = await import("./auth");
    users = await import("@/lib/db/services/users");
  });

  beforeEach(() => {
    vi.mocked(users.getUserById).mockReset();
    vi.mocked(users.getUserById).mockResolvedValue({ id: "user_1" } as never);
  });

  it("refuses a duplicated auth cookie name and does not let cookies() rescue it", async () => {
    const first = auth.createToken("user_1", "one@example.com", null);
    const second = auth.createToken("user_2", "two@example.com", null);
    mockIncomingHeaders({
      cookie: `${AUTH_COOKIE_LEGACY_NAME}=${first}; ${AUTH_COOKIE_LEGACY_NAME}=${second}`,
    });
    // Next's parser collapses the pair, so a fall-through would hand back a
    // usable JWT even though the raw header was ambiguous.
    const { getAll } = mockCookieStore({
      getAll: () => [{ name: AUTH_COOKIE_LEGACY_NAME, value: second }],
    });

    await expect(auth.getCurrentUserFromCookies()).resolves.toBeNull();
    expect(getAll).not.toHaveBeenCalled();
    expect(users.getUserById).not.toHaveBeenCalled();
  });

  it("ignores a lone leftover JWT once the request is on the HTTPS policy", async () => {
    const token = auth.createToken("user_1", "one@example.com", null);
    mockIncomingHeaders({
      cookie: `${AUTH_COOKIE_LEGACY_NAME}=${token}`,
      "x-forwarded-proto": "https",
    });

    await expect(auth.getCurrentUserFromCookies()).resolves.toBeNull();
    expect(users.getUserById).not.toHaveBeenCalled();
  });

  it("still reads the leftover JWT on local HTTP", async () => {
    const token = auth.createToken("user_1", "one@example.com", null);
    mockIncomingHeaders({ cookie: `${AUTH_COOKIE_LEGACY_NAME}=${token}` });

    await expect(auth.getCurrentUserFromCookies()).resolves.toEqual({
      id: "user_1",
    });
  });

  it("uses the __Host- cookie over a shadowed leftover on HTTPS", async () => {
    const host = auth.createToken("user_1", "one@example.com", null);
    const parent = auth.createToken("user_2", "two@example.com", null);
    mockIncomingHeaders({
      cookie: [
        `${AUTH_COOKIE_LEGACY_NAME}=${parent}`,
        `${AUTH_COOKIE_HOST_NAME}=${host}`,
      ].join("; "),
      "x-forwarded-proto": "https",
    });

    await expect(auth.getCurrentUserFromCookies()).resolves.toEqual({
      id: "user_1",
    });
    expect(users.getUserById).toHaveBeenCalledWith("user_1");
  });

  it("treats a session for a saved campaign account as signed out", async () => {
    const token = auth.createToken("user_campaign", "kostnadsfri+zax@kampanj.sajtmaskin.invalid", null);
    mockIncomingHeaders({ cookie: `${AUTH_COOKIE_LEGACY_NAME}=${token}` });
    vi.mocked(users.getUserById).mockResolvedValue({
      id: "user_campaign",
      provider: "kostnadsfri_claimed",
    } as never);

    await expect(auth.getCurrentUserFromCookies()).resolves.toBeNull();
    await expect(
      auth.getCurrentUser(
        new Request("http://localhost/api/auth/me", {
          headers: { cookie: `${AUTH_COOKIE_LEGACY_NAME}=${token}` },
        }),
      ),
    ).resolves.toBeNull();
  });
});

function signClaims(claims: unknown, secret = "unit-test-jwt-secret"): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${signature}`;
}

function bearer(token: string): Request {
  return new Request("http://localhost/api/auth/me", {
    headers: { authorization: `Bearer ${token}` },
  });
}

// F-03 (SM-166): en session ska inte överleva att lösenordet byts.
describe("session password fingerprint", () => {
  let auth: typeof import("./auth");
  let users: typeof import("@/lib/db/services/users");

  beforeAll(async () => {
    auth = await import("./auth");
    users = await import("@/lib/db/services/users");
  });

  beforeEach(() => {
    vi.mocked(users.getUserById).mockReset();
  });

  it("signs a short keyed fingerprint of the hash into new tokens, never the hash", () => {
    const hash = auth.hashPassword("first-password");
    const token = auth.createToken("user_1", "one@example.com", hash);
    const payload = auth.verifyToken(token);

    expect(payload?.pwf).toBe(auth.passwordFingerprint("user_1", hash));
    expect(payload?.pwf).toHaveLength(22);
    const [salt, digest] = hash.split(":");
    const body = Buffer.from(token.split(".")[1], "base64url").toString();
    expect(body).not.toContain(salt);
    expect(body).not.toContain(digest.slice(0, 16));
  });

  it("signs out a session issued before the password was changed", async () => {
    const oldHash = auth.hashPassword("first-password");
    const token = auth.createToken("user_1", "one@example.com", oldHash);
    // Återställning och «välj lösenord» skriver alltid en ny hash med nytt salt.
    const newHash = auth.hashPassword("first-password");
    vi.mocked(users.getUserById).mockResolvedValue({ id: "user_1", password_hash: newHash } as never);

    await expect(auth.getCurrentUser(bearer(token))).resolves.toBeNull();
    mockIncomingHeaders({ cookie: `${AUTH_COOKIE_LEGACY_NAME}=${token}` });
    await expect(auth.getCurrentUserFromCookies()).resolves.toBeNull();
  });

  it("keeps the session while the stored hash is unchanged", async () => {
    const hash = auth.hashPassword("first-password");
    const token = auth.createToken("user_1", "one@example.com", hash);
    vi.mocked(users.getUserById).mockResolvedValue({ id: "user_1", password_hash: hash } as never);

    await expect(auth.getCurrentUser(bearer(token))).resolves.toMatchObject({ id: "user_1" });
  });

  it("keeps a campaign or Google session that has no password", async () => {
    const token = auth.createToken("user_campaign", "kampanj@example.com", null);
    vi.mocked(users.getUserById).mockResolvedValue({ id: "user_campaign", password_hash: null } as never);

    await expect(auth.getCurrentUser(bearer(token))).resolves.toMatchObject({ id: "user_campaign" });
  });

  it("accepts a token from before the fingerprint until it expires", async () => {
    const now = Math.floor(Date.now() / 1000);
    const legacy = signClaims({ userId: "user_1", email: "one@example.com", iat: now, exp: now + 60 });
    vi.mocked(users.getUserById).mockResolvedValue({
      id: "user_1",
      password_hash: auth.hashPassword("whatever"),
    } as never);

    await expect(auth.getCurrentUser(bearer(legacy))).resolves.toMatchObject({ id: "user_1" });
  });

  it("refuses a fingerprint that does not match the row", async () => {
    const now = Math.floor(Date.now() / 1000);
    const hash = auth.hashPassword("first-password");
    const wrong = signClaims({
      userId: "user_1",
      email: "one@example.com",
      iat: now,
      exp: now + 60,
      pwf: auth.passwordFingerprint("user_2", hash),
    });
    vi.mocked(users.getUserById).mockResolvedValue({ id: "user_1", password_hash: hash } as never);

    await expect(auth.getCurrentUser(bearer(wrong))).resolves.toBeNull();
  });
});

// 6A-08, 13A-13, 6B-12: proxyn och Node-vägen ska godta exakt samma token.
describe("proxy and Node path accept the same tokens", () => {
  let auth: typeof import("./auth");

  beforeAll(async () => {
    auth = await import("./auth");
  });

  const now = Math.floor(Date.now() / 1000);
  const base = { userId: "user_1", email: "one@example.com", iat: now, exp: now + 60 };
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const valid = signClaims(base);
  const lastChar = valid.at(-1)!;
  const nonCanonical = `${valid.slice(0, -1)}${alphabet[alphabet.indexOf(lastChar) + 1]}`;
  const flipAt = valid.lastIndexOf(".") + 5;
  const tampered = `${valid.slice(0, flipAt)}${valid[flipAt] === "A" ? "B" : "A"}${valid.slice(flipAt + 1)}`;

  const cases: Array<{ name: string; token: string; accepted: boolean }> = [
    { name: "a valid token", token: valid, accepted: true },
    { name: "a valid token with a fingerprint", token: signClaims({ ...base, pwf: "A".repeat(22) }), accepted: true },
    { name: "a token without exp", token: signClaims({ userId: "user_1", email: "one@example.com", iat: now }), accepted: false },
    { name: "a token over the length cap", token: signClaims({ ...base, pad: "a".repeat(9_000) }), accepted: false },
    { name: "an expired token", token: signClaims({ ...base, iat: 1, exp: 2 }), accepted: false },
    { name: "exp before iat", token: signClaims({ ...base, exp: now + 10, iat: now + 20 }), accepted: false },
    { name: "a fractional iat", token: signClaims({ ...base, iat: now + 0.5 }), accepted: false },
    { name: "an empty email", token: signClaims({ ...base, email: "" }), accepted: false },
    { name: "a fingerprint of the wrong length", token: signClaims({ ...base, pwf: "short" }), accepted: false },
    { name: "an array payload", token: signClaims([base]), accepted: false },
    { name: "another secret", token: signClaims(base, "some-other-secret"), accepted: false },
    { name: "a tampered signature", token: tampered, accepted: false },
    { name: "a non-canonical signature encoding", token: nonCanonical, accepted: false },
  ];

  it.each(cases)("$name", async ({ token, accepted }) => {
    const node = auth.verifyToken(token);
    const proxy = await verifyTokenEdge(token, "unit-test-jwt-secret");

    if (accepted) {
      expect(node?.userId).toBe("user_1");
      expect(proxy).toEqual(node);
    } else {
      expect(node).toBeNull();
      expect(proxy).toBeNull();
    }
  });

  it("refuses everything in the proxy when the secret is empty", async () => {
    await expect(verifyTokenEdge(signClaims(base, ""), "")).resolves.toBeNull();
  });
});

// A leftover cookie is plantable from a subdomain, and a login only proves the
// account. So no shape of leftover — lone, shadowed, or on HTTP — may move
// `app_projects.user_id` at login.
describe("leftover guest cookie at __Host- login", () => {
  let auth: typeof import("./auth");

  beforeAll(async () => {
    auth = await import("./auth");
  });

  beforeEach(() => {
    claimUnclaimedSessionProjects.mockReset();
    claimUnclaimedSessionProjects.mockResolvedValue(["proj_1"]);
  });

  it("does not claim from an unambiguous leftover guest session", async () => {
    const token = auth.createToken("user_1", "one@example.com", null);
    const { set } = mockCookieStore();
    mockIncomingHeaders({
      cookie: `${SESSION_COOKIE_LEGACY_NAME}=${VALID_GUEST}`,
      host: "sajtmaskin.se",
    });

    await auth.setAuthCookie(token, { secure: true });

    expect(claimUnclaimedSessionProjects).not.toHaveBeenCalled();
    // Login writes auth cookies only; the guest name is cleaned up by the
    // guest-session path, which is complementary cleanup and not the control.
    expect(
      set.mock.calls.map((call) => call[0]),
    ).toEqual([AUTH_COOKIE_HOST_NAME, AUTH_COOKIE_LEGACY_NAME]);
  });

  it("does not claim from a shadowed leftover guest cookie", async () => {
    const token = auth.createToken("user_1", "one@example.com", null);
    const { set } = mockCookieStore();
    mockIncomingHeaders({
      cookie: `${SESSION_COOKIE_LEGACY_NAME}=${VALID_GUEST}; ${SESSION_COOKIE_LEGACY_NAME}=${OTHER_GUEST}`,
      host: "sajtmaskin.se",
    });

    await auth.setAuthCookie(token, { secure: true });

    expect(claimUnclaimedSessionProjects).not.toHaveBeenCalled();
    expect(
      set.mock.calls.some((call) => call[0] === SESSION_COOKIE_LEGACY_NAME),
    ).toBe(false);
  });

  it("does not claim on local HTTP, where the leftover is still the live cookie", async () => {
    const token = auth.createToken("user_1", "one@example.com", null);
    const { set } = mockCookieStore();
    mockIncomingHeaders({
      cookie: `${SESSION_COOKIE_LEGACY_NAME}=${VALID_GUEST}`,
      host: "127.0.0.1:3010",
    });

    await auth.setAuthCookie(token, { secure: false });

    expect(claimUnclaimedSessionProjects).not.toHaveBeenCalled();
    expect(set.mock.calls.map((call) => call[0])).toEqual([
      AUTH_COOKIE_LEGACY_NAME,
    ]);
  });

  it("does not claim when a __Host- guest session is also present", async () => {
    const token = auth.createToken("user_1", "one@example.com", null);
    mockCookieStore();
    mockIncomingHeaders({
      cookie: [
        `${SESSION_COOKIE_HOST_NAME}=${OTHER_GUEST}`,
        `${SESSION_COOKIE_LEGACY_NAME}=${VALID_GUEST}`,
      ].join("; "),
      host: "sajtmaskin.se",
    });

    await auth.setAuthCookie(token, { secure: true });

    expect(claimUnclaimedSessionProjects).not.toHaveBeenCalled();
  });
});
