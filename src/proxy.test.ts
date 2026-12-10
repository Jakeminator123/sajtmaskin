import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { ALINA_CAMPAIGN_PASS_COOKIE, createAlinaCampaignPass } from "@/lib/avatar/alina-campaign-pass";
import { config, proxy } from "./proxy";

async function cspFor(url: string): Promise<string> {
  const res = await proxy(new NextRequest(new URL(url)));
  // CSP_ENFORCE is unset in tests, so the policy lands on the report-only header.
  return (
    res.headers.get("Content-Security-Policy") ??
    res.headers.get("Content-Security-Policy-Report-Only") ??
    ""
  );
}

function directive(csp: string, name: string): string {
  return (
    csp
      .split(";")
      .map((d) => d.trim())
      .find((d) => d === name || d.startsWith(`${name} `)) ?? ""
  );
}

describe("proxy duplicate public host redirect", () => {
  it("permanently redirects sajtmaskin.vercel.app pages to sajtmaskin.se with path and query", async () => {
    const res = await proxy(new NextRequest("https://sajtmaskin.vercel.app/foo?a=1&b=2"));

    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://sajtmaskin.se/foo?a=1&b=2");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
  });

  it("does not redirect the canonical host (loop guard)", async () => {
    const res = await proxy(new NextRequest("https://sajtmaskin.se/foo?a=1"));

    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("location")).toBeNull();
  });

  it("leaves git/preview Vercel hosts and local development alone", async () => {
    const preview = await proxy(
      new NextRequest(
        "https://sajtmaskin-git-preview-jakeminator123s-projects.vercel.app/foo?a=1",
      ),
    );
    const unique = await proxy(
      new NextRequest("https://sajtmaskin-abc12def34-jakeminator123s-projects.vercel.app/om"),
    );
    const staging = await proxy(new NextRequest("https://preview.sajtmaskin.se/foo?a=1"));
    const local = await proxy(new NextRequest("http://127.0.0.1:3999/foo?a=1"));

    for (const res of [preview, unique, staging, local]) {
      expect(res.status).toBe(200);
      expect(res.headers.get("x-middleware-next")).toBe("1");
      expect(res.headers.get("location")).toBeNull();
    }
  });

  it("redirects alias app routes before the auth gate so they are not a second host", async () => {
    const res = await proxy(new NextRequest("https://sajtmaskin.vercel.app/projects?tab=all"));

    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://sajtmaskin.se/projects?tab=all");
  });

  it("does not redirect API or registry traffic on the alias host", async () => {
    const api = await proxy(new NextRequest("https://sajtmaskin.vercel.app/api/projects"));
    const registry = await proxy(new NextRequest("https://sajtmaskin.vercel.app/r/button.json"));

    expect(api.status).toBe(200);
    expect(registry.status).toBe(200);
    expect(api.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
    expect(registry.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
  });
});

describe("proxy auth gate — customer portal routes", () => {
  it.each(["SCEN/index.html", "TAL/valkommen.mp4", "SCEN/kvall.webp"])(
    "keeps hosted Alina assets private without a session (%s)", async asset => {
      const response = await proxy(new NextRequest("https://sajtmaskin.example/video/alina/presenter-v2/" + asset));
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    },
  );
  describe("the scene follows ALINA_AVATAR_AUDIENCE (H30)", () => {
    function bearer(email: string) {
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const now = Math.floor(Date.now() / 1000);
      const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ userId: "u1", email, iat: now, exp: now + 600 })}`;
      return `Bearer ${unsigned}.${createHmac("sha256", "proxy-test-secret").update(unsigned).digest("base64url")}`;
    }
    const scene = (email?: string) => proxy(new NextRequest(
      "https://sajtmaskin.example/video/alina/presenter-v2/SCEN/index.html",
      email ? { headers: { authorization: bearer(email) } } : undefined,
    ));

    beforeEach(() => {
      vi.stubEnv("JWT_SECRET", "proxy-test-secret");
      vi.stubEnv("ADMIN_EMAILS", "boss@example.test");
    });
    afterEach(() => vi.unstubAllEnvs());

    it.each([
      [undefined, { admin: 200, account: 404, anonymous: 404 }],
      ["campaign", { admin: 200, account: 404, anonymous: 404 }],
      ["accounts", { admin: 200, account: 200, anonymous: 404 }],
    ])("ALINA_AVATAR_AUDIENCE=%s", async (audience, expected) => {
      if (audience) vi.stubEnv("ALINA_AVATAR_AUDIENCE", audience);
      const admin = await scene("boss@example.test");
      const account = await scene("anna@example.test");
      const anonymous = await scene();
      expect({ admin: admin.status, account: account.status, anonymous: anonymous.status }).toEqual(expected);
      expect(account.headers.get("cache-control")).toBe("private, no-store");
    });

    // H30 PR B: the campaign mail page's signed pass opens the scene for an anonymous visitor.
    const withPass = (cookie: string) => proxy(new NextRequest(
      "https://sajtmaskin.example/video/alina/presenter-v2/SCEN/studio.js",
      { headers: { cookie: `${ALINA_CAMPAIGN_PASS_COOKIE}=${cookie}` } },
    ));

    it.each([
      [undefined, 404],
      ["accounts", 404],
      ["campaign", 200],
      ["accounts,campaign", 200],
    ])("opens the scene for the campaign page's pass only with campaign (ALINA_AVATAR_AUDIENCE=%s)", async (audience, status) => {
      if (audience) vi.stubEnv("ALINA_AVATAR_AUDIENCE", audience);
      const response = await withPass((await createAlinaCampaignPass("fika-ab"))!);
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    });

    it("keeps the scene closed for an expired, forged or missing pass with campaign", async () => {
      vi.stubEnv("ALINA_AVATAR_AUDIENCE", "campaign");
      const expired = (await createAlinaCampaignPass("fika-ab", Date.now() - 3 * 60 * 60 * 1000))!;
      const valid = (await createAlinaCampaignPass("fika-ab"))!;
      const forged = Buffer.from(JSON.stringify({ slug: "fika-ab", exp: 4_000_000_000 })).toString("base64url") + "." + valid.split(".")[1];
      expect((await withPass(expired)).status).toBe(404);
      expect((await withPass(forged)).status).toBe(404);
      expect((await withPass("")).status).toBe(404);
      expect((await scene()).status).toBe(404);
      // The account rules are unchanged next to it.
      expect((await scene("anna@example.test")).status).toBe(404);
      expect((await scene("boss@example.test")).status).toBe(200);
    });
  });
  it("runs the private gate for Alina's media, including the image files the general matcher skips", () => {
    expect(config.matcher).toContain("/video/alina/presenter-v2/:path*");
    expect(config.matcher.some((pattern) => pattern.includes("/video/aida/"))).toBe(false);
  });
  it.each(["/projects", "/projects/abc123", "/projects/abc123/", "/buy-credits", "/konto"])(
    "redirects an anonymous visitor away from %s",
    async (path) => {
      const res = await proxy(new NextRequest(new URL(`https://sajtmaskin.example${path}`)));

      // `AUTH_REQUIRED_PATHS` is an exact-match set, so the dynamic site view
      // would fall through without the prefix rule. A signed-out visitor must
      // not reach the page at all.
      expect(res.status).toBe(307);
      // Instead of a silent bounce to "/", the home page opens login and
      // returns the visitor to the gated page afterwards.
      const location = new URL(res.headers.get("location") ?? "");
      expect(location.origin).toBe("https://sajtmaskin.example");
      expect(location.pathname).toBe("/");
      expect(location.searchParams.get("login")).toBe("required");
      expect(location.searchParams.get("returnTo")).toBe(path);
    },
  );

  it("keeps the query string in the return target", async () => {
    const res = await proxy(
      new NextRequest(new URL("https://sajtmaskin.example/buy-credits?package=starter")),
    );
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.searchParams.get("returnTo")).toBe("/buy-credits?package=starter");
  });

  it.each(["/admin", "/admin/alina", "/admin/promptatlas?scaffold=landing-page", "/admin/grundval?chat=abcd1234"])(
    "still sends anonymous visitors of admin-only %s to the plain home page",
    async (path) => {
      const res = await proxy(new NextRequest(new URL(`https://sajtmaskin.example${path}`)));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toBe("https://sajtmaskin.example/");
    },
  );

  it("does not treat /konto as a prefix — only the exact path is gated", async () => {
    const res = await proxy(
      new NextRequest(new URL("https://sajtmaskin.example/konto/installningar")),
    );

    expect(res.status).not.toBe(307);
  });

  it("does not gate unrelated public routes that merely start similarly", async () => {
    const res = await proxy(new NextRequest(new URL("https://sajtmaskin.example/templates")));

    expect(res.status).not.toBe(307);
  });
});

describe("proxy exact-Origin guard", () => {
  const browserMutations = [
    "/api/projects",
    "/api/engine/chats/stream",
    "/api/media/upload",
    "/api/auth/logout",
    "/api/github/export",
  ];

  it.each(browserMutations)("allows %s from the exact preview portal origin", async (path) => {
    const res = await proxy(
      new NextRequest(`https://sajtmaskin.vercel.app${path}`, {
        method: "POST",
        headers: {
          origin: "https://preview.sajtmaskin.se",
          cookie: "__Host-sajtmaskin_auth=signed",
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("allows browser mutations from Vercel's persistent preview-branch origin", async () => {
    const branchOrigin = "https://sajtmaskin-git-preview-jakeminator123s-projects.vercel.app";
    vi.stubEnv("VERCEL_BRANCH_URL", new URL(branchOrigin).hostname);

    try {
      const res = await proxy(
        new NextRequest("https://sajtmaskin.vercel.app/api/projects", {
          method: "POST",
          headers: {
            origin: branchOrigin,
            cookie: "__Host-sajtmaskin_auth=signed",
          },
        }),
      );

      expect(res.status).toBe(200);
      expect(res.headers.get("x-middleware-next")).toBe("1");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("allows a same-port loopback alias in development but not another port", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("NODE_ENV", "development");

    try {
      const allowed = await proxy(
        new NextRequest("http://127.0.0.1:3000/api/projects", {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1:3000",
            cookie: "sajtmaskin_session=local",
          },
        }),
      );
      const denied = await proxy(
        new NextRequest("http://127.0.0.1:3001/api/projects", {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1:3001",
            cookie: "sajtmaskin_session=local",
          },
        }),
      );

      expect(allowed.status).toBe(200);
      expect(allowed.headers.get("x-middleware-next")).toBe("1");
      expect(denied.status).toBe(403);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("rejects a customer sibling even when the browser calls it same-site", async () => {
    const res = await proxy(
      new NextRequest("https://sajtmaskin.se/api/projects", {
        method: "POST",
        headers: {
          origin: "https://customer.sajtmaskin.se",
          "sec-fetch-site": "same-site",
          cookie: "sajtmaskin_session=shadowed",
        },
      }),
    );

    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: "origin_not_allowed" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("does not derive trust from the request Host", async () => {
    const res = await proxy(
      new NextRequest("https://customer.sajtmaskin.se/api/auth/logout", {
        method: "POST",
        headers: {
          origin: "https://customer.sajtmaskin.se",
          cookie: "sajtmaskin_auth=shadowed",
        },
      }),
    );

    expect(res.status).toBe(403);
  });

  it.each(["null", "*", "https://sajtmaskin.se/", "malformed"])(
    "rejects the non-exact Origin value %s",
    async (origin) => {
      const res = await proxy(
        new NextRequest("https://sajtmaskin.se/api/projects", {
          method: "POST",
          headers: { origin },
        }),
      );

      expect(res.status).toBe(403);
    },
  );

  it("accepts a no-Origin cookie mutation only with same-origin browser evidence", async () => {
    const allowed = await proxy(
      new NextRequest("https://sajtmaskin.se/api/projects", {
        method: "POST",
        headers: {
          cookie: "__Host-sajtmaskin_session=signed",
          "sec-fetch-site": "same-origin",
        },
      }),
    );
    const denied = await proxy(
      new NextRequest("https://sajtmaskin.se/api/projects", {
        method: "POST",
        headers: {
          cookie: "sajtmaskin_session=shadowed",
          "sec-fetch-site": "same-site",
        },
      }),
    );

    expect(allowed.status).toBe(200);
    expect(denied.status).toBe(403);
  });

  it("keeps the no-Origin API-key client outside browser CSRF handling", async () => {
    const res = await proxy(
      new NextRequest("https://sajtmaskin.se/api/kostnadsfri", {
        method: "POST",
        headers: { "x-api-key": "owned-by-the-route" },
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it.each([
    "/api/drains/vercel",
    "/api/stripe/webhook",
    "/api/webhooks/openai",
    "/api/webhooks/vercel",
    "/api/kostnadsfri/unsubscribe",
    "/api/admin/handoff",
  ])("leaves signed machine receiver %s to its route-owned authentication", async (path) => {
    const res = await proxy(
      new NextRequest(`https://sajtmaskin.se${path}`, {
        method: "POST",
        headers: { origin: "https://untrusted.example" },
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("does not let the dashboard origin through on a normal mutation", async () => {
    const res = await proxy(
      new NextRequest("https://sajtmaskin.se/api/projects", {
        method: "POST",
        headers: { origin: "https://sajtmaskin-dash.onrender.com" },
      }),
    );

    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: "origin_not_allowed" });
  });

  it("rejects an untrusted API preflight and answers an exact trusted one", async () => {
    const denied = await proxy(
      new NextRequest("https://sajtmaskin.se/api/projects", {
        method: "OPTIONS",
        headers: { origin: "https://customer.sajtmaskin.se" },
      }),
    );
    const allowed = await proxy(
      new NextRequest("https://sajtmaskin.se/api/projects", {
        method: "OPTIONS",
        headers: { origin: "https://preview.sajtmaskin.se" },
      }),
    );

    expect(denied.status).toBe(403);
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(
      "https://preview.sajtmaskin.se",
    );
  });

  it("does not block a read but does not reflect an untrusted read Origin", async () => {
    const res = await proxy(
      new NextRequest("https://sajtmaskin.se/api/projects", {
        headers: { origin: "https://customer.sajtmaskin.se" },
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("proxy CSP — Vercel Toolbar / Live allowlist", () => {
  it("allows vercel.live (+ Pusher + Vercel CDN) so the injected toolbar stops tripping CSP", async () => {
    const csp = await cspFor("https://sajtmaskin.example/");

    expect(directive(csp, "script-src")).toContain("https://vercel.live");
    expect(directive(csp, "frame-src")).toContain("https://vercel.live");
    expect(directive(csp, "style-src")).toContain("https://vercel.live");
    expect(directive(csp, "font-src")).toContain("https://vercel.live");
    expect(directive(csp, "font-src")).toContain("https://assets.vercel.com");
    expect(directive(csp, "connect-src")).toContain("https://vercel.live");
    expect(directive(csp, "connect-src")).toContain("wss://*.pusher.com");
  });
});

describe("proxy CSP — WebAssembly (#1905)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("allows Wasm compilation in production without allowing eval", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const scriptSrc = directive(await cspFor("https://sajtmaskin.example/"), "script-src").split(/\s+/);

    expect(scriptSrc).toContain("'wasm-unsafe-eval'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
  });

  it("keeps 'unsafe-eval' to dev", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const scriptSrc = directive(await cspFor("https://sajtmaskin.example/"), "script-src").split(/\s+/);

    expect(scriptSrc).toContain("'unsafe-eval'");
  });
});

describe("proxy CSP — Vercel Blob media host", () => {
  it("allows the public Blob store on media-src so the kostnadsfri intro film can play", async () => {
    const mediaSrc = directive(
      await cspFor("https://sajtmaskin.example/kostnadsfri/exempel-ab"),
      "media-src",
    );

    // `blob:` is the URL scheme, not the Blob storage domain. Both are needed:
    // dropping either one blocks the film or the in-page blob: media sources.
    expect(mediaSrc).toContain("https://*.public.blob.vercel-storage.com");
    expect(mediaSrc.split(/\s+/)).toContain("blob:");
  });

  it("keeps the Blob media host once CSP enforcement is switched on", async () => {
    const previous = process.env.CSP_ENFORCE;
    process.env.CSP_ENFORCE = "true";

    try {
      const response = await proxy(
        new NextRequest(new URL("https://sajtmaskin.example/kostnadsfri/exempel-ab")),
      );
      const enforced = response.headers.get("Content-Security-Policy") ?? "";

      expect(response.headers.get("Content-Security-Policy-Report-Only")).toBeNull();
      expect(directive(enforced, "media-src")).toContain(
        "https://*.public.blob.vercel-storage.com",
      );
    } finally {
      if (previous === undefined) {
        delete process.env.CSP_ENFORCE;
      } else {
        process.env.CSP_ENFORCE = previous;
      }
    }
  });
});

describe("proxy CSP — first-party third-party egress allowlist", () => {
  it("allows Google Sign-In fonts + Mixpanel so they stop flooding /api/csp-report", async () => {
    const csp = await cspFor("https://sajtmaskin.example/");

    // Google Sign-In "Google Sans" webfont + its stylesheet
    expect(directive(csp, "font-src")).toContain("https://fonts.gstatic.com");
    expect(directive(csp, "style-src")).toContain("https://fonts.googleapis.com");
    // Mixpanel client SDK event egress
    expect(directive(csp, "connect-src")).toContain("https://api-js.mixpanel.com");
  });

  it("allows only the exact Google Maps origins needed by the Maps JS loader", async () => {
    const csp = await cspFor("https://sajtmaskin.example/");
    const scriptSrc = directive(csp, "script-src");
    const connectSrc = directive(csp, "connect-src");

    expect(scriptSrc).toContain("https://maps.googleapis.com");
    expect(scriptSrc).toContain("https://maps.gstatic.com");
    expect(connectSrc).toContain("https://maps.googleapis.com");
    expect(connectSrc).toContain("https://maps.gstatic.com");

    expect(scriptSrc.split(/\s+/)).not.toContain("https:");
    expect(scriptSrc).not.toContain("https://*.googleapis.com");
    expect(scriptSrc).not.toContain("https://*.gstatic.com");
    expect(connectSrc.split(/\s+/)).not.toContain("https:");
    expect(connectSrc).not.toContain("https://*.googleapis.com");
    expect(connectSrc).not.toContain("https://*.gstatic.com");
  });

  it("allows the OpenAI Ads pixel hosts on script/connect/img", async () => {
    const csp = await cspFor("https://sajtmaskin.example/");
    expect(directive(csp, "script-src")).toContain("https://bzrcdn.openai.com");
    expect(directive(csp, "connect-src")).toContain("https://bzrcdn.openai.com");
    expect(directive(csp, "connect-src")).toContain("https://bzr.openai.com");
    expect(directive(csp, "img-src")).toContain("https://bzr.openai.com");
    expect(directive(csp, "script-src")).not.toContain("https://bzr.openai.com");
  });

  it("allows the Google Ads conversion hosts on script/connect/img/frame", async () => {
    const csp = await cspFor("https://sajtmaskin.example/");
    const hosts = [
      "https://www.googletagmanager.com",
      "https://www.googleadservices.com",
      "https://googleads.g.doubleclick.net",
      "https://www.google.com",
      "https://www.google.se",
    ];

    for (const host of hosts) {
      expect(directive(csp, "script-src")).toContain(host);
      expect(directive(csp, "connect-src")).toContain(host);
      expect(directive(csp, "img-src")).toContain(host);
      expect(directive(csp, "frame-src")).toContain(host);
    }
  });

  it("puts the Google Maps allowlist in report-only CSP by default", async () => {
    const previous = process.env.CSP_ENFORCE;
    delete process.env.CSP_ENFORCE;

    try {
      const response = await proxy(new NextRequest(new URL("https://sajtmaskin.example/")));
      const reportOnly = response.headers.get("Content-Security-Policy-Report-Only") ?? "";

      expect(response.headers.get("Content-Security-Policy")).toBeNull();
      expect(directive(reportOnly, "script-src")).toContain("https://maps.googleapis.com");
      expect(directive(reportOnly, "script-src")).toContain("https://maps.gstatic.com");
      expect(directive(reportOnly, "connect-src")).toContain("https://maps.googleapis.com");
      expect(directive(reportOnly, "connect-src")).toContain("https://maps.gstatic.com");
    } finally {
      if (previous === undefined) {
        delete process.env.CSP_ENFORCE;
      } else {
        process.env.CSP_ENFORCE = previous;
      }
    }
  });

  it("keeps the Google Maps allowlist in the proxy header when enforcement is enabled", async () => {
    const previous = process.env.CSP_ENFORCE;
    process.env.CSP_ENFORCE = "true";

    try {
      // This is deliberately a proxy unit contract. next.config.ts also owns a
      // report-only header in the complete Next.js response pipeline.
      const response = await proxy(new NextRequest(new URL("https://sajtmaskin.example/")));
      const enforced = response.headers.get("Content-Security-Policy") ?? "";

      expect(response.headers.get("Content-Security-Policy-Report-Only")).toBeNull();
      expect(directive(enforced, "script-src")).toContain("https://maps.googleapis.com");
      expect(directive(enforced, "script-src")).toContain("https://maps.gstatic.com");
      expect(directive(enforced, "connect-src")).toContain("https://maps.googleapis.com");
      expect(directive(enforced, "connect-src")).toContain("https://maps.gstatic.com");
    } finally {
      if (previous === undefined) {
        delete process.env.CSP_ENFORCE;
      } else {
        process.env.CSP_ENFORCE = previous;
      }
    }
  });
});

describe("proxy Permissions-Policy", () => {
  it("sends a restrictive Permissions-Policy on document responses", async () => {
    const response = await proxy(new NextRequest("https://sajtmaskin.se/"));
    const policy = response.headers.get("Permissions-Policy") ?? "";

    expect(policy).toContain("camera=(self)");
    expect(policy).toContain("microphone=(self)");
    expect(policy).toContain("autoplay=(self)");
    expect(policy).not.toContain("d-id.com");
    expect(policy).toContain("fullscreen=(self)");
    expect(policy).not.toContain("camera=*");
    expect(policy).not.toContain("microphone=*");
    expect(policy).toContain("geolocation=()");
    expect(policy).toContain("browsing-topics=()");
    expect(policy).toContain("usb=()");
  });
});

describe("per-chat preview origin CSP (M03)", () => {
  it("frames the per-chat preview origins without any env", async () => {
    const csp = await cspFor("https://sajtmaskin.example/");
    expect(directive(csp, "frame-src")).toContain("https://*.vm.sajtmaskin.com");
    expect(directive(csp, "connect-src")).toContain("https://*.vm.sajtmaskin.com");
  });
});
