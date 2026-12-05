import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PERMISSIONS_POLICY } from "./permissions-policy";

function feature(policy: string, name: string): string {
  return (
    policy
      .split(",")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${name}=`)) ?? ""
  );
}

describe("Permissions-Policy", () => {
  it("allows camera, microphone and autoplay for this origin only", () => {
    const nextConfig = readFileSync(resolve(process.cwd(), "next.config.ts"), "utf8");
    const proxy = readFileSync(resolve(process.cwd(), "src/proxy.ts"), "utf8");

    expect(nextConfig).toContain("PERMISSIONS_POLICY");
    expect(proxy).toContain('response.headers.set("Permissions-Policy", PERMISSIONS_POLICY)');

    for (const name of ["camera", "microphone", "autoplay", "fullscreen"] as const) {
      expect(feature(PERMISSIONS_POLICY, name)).toBe(`${name}=(self)`);
    }
    expect(feature(PERMISSIONS_POLICY, "geolocation")).toBe("geolocation=()");
    expect(feature(PERMISSIONS_POLICY, "payment")).toBe("payment=()");
    expect(feature(PERMISSIONS_POLICY, "usb")).toBe("usb=()");
    expect(feature(PERMISSIONS_POLICY, "display-capture")).toBe("display-capture=()");
    expect(PERMISSIONS_POLICY).not.toContain("*");
  });

  it("no longer lets a D-ID frame use camera, microphone or autoplay", () => {
    expect(PERMISSIONS_POLICY).not.toContain("d-id.com");
  });
});
