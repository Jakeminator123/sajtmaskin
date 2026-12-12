import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { ALINA_PREVIEW_SHELL_PATH } from "@/lib/alina-library/preview/protocol";
import { proxy } from "@/proxy";
import { GET } from "./route";

const SECRET_ENV = ["JWT_SECRET", "OPENAI_API_KEY", "DATABASE_URL"] as const;
const saved = Object.fromEntries(SECRET_ENV.map((name) => [name, process.env[name]]));

afterEach(() => {
  for (const name of SECRET_ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

function directive(csp: string, name: string): string {
  return (
    csp
      .split(";")
      .map((d) => d.trim())
      .find((d) => d === name || d.startsWith(`${name} `)) ?? ""
  );
}

describe("GET /api/alina-library/preview-shell", () => {
  it("serves the static shell as cacheable HTML", async () => {
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    const html = await res.text();
    expect(html).toContain("sm-preview-ready");
    expect(html).toContain('<div id="sm-root"');
  });

  it("sandboxes the document itself, so item code never gets the app's origin", () => {
    expect(GET().headers.get("content-security-policy")).toBe("sandbox allow-scripts");
  });

  it("contains no environment values or credentials", async () => {
    for (const name of SECRET_ENV) process.env[name] = `secret-${name.toLowerCase()}-value`;
    const html = await GET().text();
    for (const name of SECRET_ENV) expect(html).not.toContain(`secret-${name.toLowerCase()}-value`);
    expect(html).not.toMatch(/sk-[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}/);
  });
});

describe("proxy CSP for the preview shell", () => {
  async function headersFor(path: string) {
    return (await proxy(new NextRequest(new URL(`https://sajtmaskin.se${path}`)))).headers;
  }

  it("gets its own narrow policy without auth redirects", async () => {
    const headers = await headersFor(ALINA_PREVIEW_SHELL_PATH);
    expect(headers.get("location")).toBeNull();
    const csp = headers.get("Content-Security-Policy") ?? headers.get("Content-Security-Policy-Report-Only") ?? "";
    expect(directive(csp, "default-src")).toBe("default-src 'none'");
    expect(directive(csp, "script-src")).toBe(
      "script-src 'self' 'unsafe-inline' blob: https://esm.sh https://cdn.jsdelivr.net",
    );
    expect(directive(csp, "worker-src")).toBe("worker-src blob:");
    expect(directive(csp, "frame-ancestors")).toBe("frame-ancestors 'self'");
    expect(directive(csp, "script-src")).not.toContain("'unsafe-eval'");
  });

  it("carries the route's sandbox directive once CSP is enforced, since its header then replaces the route's", async () => {
    const previous = process.env.CSP_ENFORCE;
    const own = GET().headers.get("content-security-policy") ?? "";
    try {
      delete process.env.CSP_ENFORCE;
      const reportOnly = await headersFor(ALINA_PREVIEW_SHELL_PATH);
      expect(reportOnly.get("Content-Security-Policy")).toBeNull();
      expect(directive(reportOnly.get("Content-Security-Policy-Report-Only") ?? "", "sandbox")).toBe("");

      process.env.CSP_ENFORCE = "true";
      const enforced = (await headersFor(ALINA_PREVIEW_SHELL_PATH)).get("Content-Security-Policy") ?? "";
      expect(directive(enforced, "sandbox")).toBe(own);
      expect(directive(enforced, "default-src")).toBe("default-src 'none'");

      const neighbour = (await headersFor("/admin/alina-bibliotek")).get("Content-Security-Policy") ?? "";
      expect(directive(neighbour, "sandbox")).toBe("");
    } finally {
      if (previous === undefined) delete process.env.CSP_ENFORCE;
      else process.env.CSP_ENFORCE = previous;
    }
  });

  it("keeps the app's nonce policy for neighbouring paths", async () => {
    const headers = await headersFor("/api/alina-library/preview-shell-other");
    const csp = headers.get("Content-Security-Policy") ?? headers.get("Content-Security-Policy-Report-Only") ?? "";
    expect(directive(csp, "script-src")).toContain("'nonce-");
    expect(directive(csp, "script-src")).not.toContain("https://esm.sh");
  });
});
