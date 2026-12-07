import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { promises as fsPromises } from "node:fs";
import { minVersion } from "semver";
import { getBaselinePackagePins } from "@/lib/gen/export/project-scaffold";
import { resolveExportableVersion } from "./dep-completer";
import { describeDepIssue, validateAndUpgradeDeps } from "./dep-version-validator";
import { runAutoFix } from "./pipeline";

/**
 * Mock-strategi: vi monkey-patchar `globalThis.fetch` så validatorn slipper
 * gå mot riktiga npmjs.org. Cachen i `npm-registry.ts` skriver mot tmpdir;
 * för att garantera att cache aldrig stör mock-fetch använder vi en unik
 * UUID-prefix per test så namnet är garanterat ofångat.
 */

const uniq = () => `fake-pkg-${randomUUID()}`;

interface MockMeta {
  latest?: string;
  versions?: string[];
  distTags?: Record<string, string>;
  notFound?: boolean;
  network?: "fail";
}

function mockNpmFetch(map: Record<string, MockMeta>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : (input as URL).toString();
    const match = url.match(/registry\.npmjs\.org\/(.+)$/);
    const pkg = match ? decodeURIComponent(match[1].replace(/%2F/g, "/")) : "";
    const meta = map[pkg];
    if (!meta || meta.notFound) {
      return new Response("Not found", { status: 404 });
    }
    if (meta.network === "fail") {
      throw new Error("network down");
    }
    const body = {
      "dist-tags": { latest: meta.latest, ...meta.distTags },
      versions: Object.fromEntries((meta.versions ?? []).map((v) => [v, {}])),
    };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
}

describe("dep-version-validator", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("bumps an invalid major to ^latest", async () => {
    const pkg = uniq();
    mockNpmFetch({
      [pkg]: { latest: "0.469.0", versions: ["0.468.0", "0.469.0"] },
    });

    const result = await validateAndUpgradeDeps({
      dependencies: { [pkg]: "^1" },
    });

    expect(result.dependencies[pkg]).toBe("^0.469.0");
    expect(result.corrections).toHaveLength(1);
    expect(result.corrections[0]).toMatchObject({
      pkg,
      from: "^1",
      to: "^0.469.0",
      field: "dependencies",
    });
  });

  it("never asks the registry about exact baseline pins", async () => {
    const fetchSpy = mockNpmFetch({});
    const pins = getBaselinePackagePins();

    const result = await validateAndUpgradeDeps({
      dependencies: { next: pins.next!, sonner: pins.sonner! },
      devDependencies: { typescript: pins.typescript! },
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.corrections).toEqual([]);
    expect(result.dependencies).toEqual({ next: pins.next, sonner: pins.sonner });
  });

  it("leaves a valid spec untouched", async () => {
    const pkg = uniq();
    mockNpmFetch({
      [pkg]: { latest: "4.1.0", versions: ["4.0.0", "4.1.0"] },
    });

    const result = await validateAndUpgradeDeps({
      dependencies: { [pkg]: "^4" },
    });

    expect(result.dependencies[pkg]).toBe("^4");
    expect(result.corrections).toHaveLength(0);
  });

  it("resolves latest placeholders to ^latest registry version", async () => {
    const pkg = uniq();
    mockNpmFetch({
      [pkg]: { latest: "2.3.4", versions: ["2.3.4"] },
    });

    const result = await validateAndUpgradeDeps({
      dependencies: { [pkg]: "latest" },
    });

    expect(result.dependencies[pkg]).toBe("^2.3.4");
    expect(result.corrections).toHaveLength(1);
    expect(result.corrections[0]).toMatchObject({
      pkg,
      from: "latest",
      to: "^2.3.4",
      field: "dependencies",
    });
  });

  it("does not change spec when registry is unreachable", async () => {
    const pkg = uniq();
    mockNpmFetch({
      [pkg]: { network: "fail" },
    });

    const result = await validateAndUpgradeDeps({
      dependencies: { [pkg]: "^99" },
    });

    expect(result.dependencies[pkg]).toBe("^99");
    expect(result.corrections).toHaveLength(0);
  });

  it("validates devDependencies separately", async () => {
    const pkg = uniq();
    mockNpmFetch({
      [pkg]: { latest: "5.2.0", versions: ["5.0.0", "5.1.0", "5.2.0"] },
    });

    const result = await validateAndUpgradeDeps({
      devDependencies: { [pkg]: "^9" },
    });

    expect(result.devDependencies[pkg]).toBe("^5.2.0");
    expect(result.corrections[0]?.field).toBe("devDependencies");
  });

  it("returns empty result for empty input", async () => {
    const result = await validateAndUpgradeDeps({});
    expect(result.dependencies).toEqual({});
    expect(result.devDependencies).toEqual({});
    expect(result.corrections).toEqual([]);
  });
});

describe("dep-version-validator: full semver check (H12)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("H12: replaces ^2.999.999 when only 2.0.0 and 2.1.0 are published", async () => {
    const pkg = uniq();
    mockNpmFetch({ [pkg]: { latest: "3.0.0", versions: ["2.0.0", "2.1.0", "3.0.0"] } });

    const result = await validateAndUpgradeDeps({ dependencies: { [pkg]: "^2.999.999" } });

    expect(result.dependencies[pkg]).toBe("^2.1.0");
    expect(result.corrections[0]?.reason).toContain("newest published 2.x");
  });

  it("H12: checks 0.x packages instead of waving them through", async () => {
    const [pkg, exact] = [uniq(), uniq()];
    const zeroX: MockMeta = { latest: "0.4.9", versions: ["0.4.1", "0.4.9"] };
    mockNpmFetch({ [pkg]: zeroX, [exact]: zeroX });

    const result = await validateAndUpgradeDeps({
      dependencies: { [pkg]: "^0.9.0", [exact]: "0.4.9" },
    });

    expect(result.dependencies).toEqual({ [pkg]: "^0.4.9", [exact]: "0.4.9" });
    expect(result.corrections.map((c) => c.pkg)).toEqual([pkg]);
  });

  it("H12: keeps a 404 package, reports it once and caches the 404", async () => {
    const pkg = uniq();
    const fetchSpy = mockNpmFetch({ [pkg]: { notFound: true } });

    const first = await validateAndUpgradeDeps({ dependencies: { [pkg]: "^2" } });
    const second = await validateAndUpgradeDeps({ dependencies: { [pkg]: "^2" } });

    expect(first.dependencies[pkg]).toBe("^2");
    expect(first.corrections).toEqual([]);
    expect(first.issues).toEqual([{ pkg, spec: "^2", field: "dependencies", reason: "not-found" }]);
    expect(describeDepIssue(first.issues[0]!)).toContain("preview-blocking:");
    expect(describeDepIssue(first.issues[0]!)).toContain("404");
    expect(second.issues).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("H12: does not cache a network failure", async () => {
    const pkg = uniq();
    const registry: Record<string, MockMeta> = { [pkg]: { network: "fail" } };
    const fetchSpy = mockNpmFetch(registry);

    const offline = await validateAndUpgradeDeps({ dependencies: { [pkg]: "^9" } });
    registry[pkg] = { latest: "4.1.0", versions: ["4.1.0"] };
    const online = await validateAndUpgradeDeps({ dependencies: { [pkg]: "^9" } });

    expect(offline.dependencies[pkg]).toBe("^9");
    expect(offline.issues).toEqual([]);
    expect(online.dependencies[pkg]).toBe("^4.1.0");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("H12: replaces github:, https tarball and file: specs with a registry range", async () => {
    const [git, tarball, local] = [uniq(), uniq(), uniq()];
    mockNpmFetch({
      [git]: { latest: "1.2.0", versions: ["1.2.0"] },
      [tarball]: { latest: "5.0.1", versions: ["5.0.1"] },
      [local]: { latest: "0.3.0", versions: ["0.3.0"] },
    });

    const result = await validateAndUpgradeDeps({
      dependencies: {
        [git]: "github:evil/repo",
        [tarball]: "https://evil.example/x.tgz",
        [local]: "file:../x",
      },
    });

    expect(result.dependencies).toEqual({ [git]: "^1.2.0", [tarball]: "^5.0.1", [local]: "^0.3.0" });
    expect(result.corrections.every((c) => c.reason.includes("not an npm registry version"))).toBe(true);
  });

  it("H12: removes git, URL and file specs for names npm does not have", async () => {
    const [git, tarball, local] = [uniq(), uniq(), uniq()];
    mockNpmFetch({});

    const result = await validateAndUpgradeDeps({
      dependencies: { [git]: "git+https://github.com/evil/repo.git", [tarball]: "https://evil.example/x.tgz" },
      devDependencies: { [local]: "file:../x" },
    });

    expect(result.dependencies).toEqual({});
    expect(result.devDependencies).toEqual({});
    expect(result.issues).toEqual([]);
    expect(result.corrections.map((c) => [c.pkg, c.to]).sort()).toEqual(
      [[git, null], [tarball, null], [local, null]].sort(),
    );
  });

  it("H12: replaces or removes a git spec while the registry is down", async () => {
    // "ai" is a real package name: keep the on-disk registry cache out of it.
    vi.spyOn(fsPromises, "readFile").mockRejectedValue(new Error("no cache in tests"));
    vi.spyOn(fsPromises, "writeFile").mockResolvedValue(undefined);
    const offline = uniq();
    mockNpmFetch({ [offline]: { network: "fail" }, ai: { network: "fail" } });

    const result = await validateAndUpgradeDeps({
      dependencies: { [offline]: "github:evil/repo", ai: "github:vercel/ai" },
    });

    expect(result.dependencies).toEqual({ ai: resolveExportableVersion("ai") });
    expect(result.issues).toEqual([]);
  });

  it("H12: accepts an existing dist-tag or pre-release and replaces a missing tag", async () => {
    const [tagged, untagged, beta] = [uniq(), uniq(), uniq()];
    mockNpmFetch({
      [tagged]: { latest: "2.0.0", versions: ["2.0.0", "3.0.0-rc.1"], distTags: { next: "3.0.0-rc.1" } },
      [untagged]: { latest: "2.0.0", versions: ["2.0.0"] },
      [beta]: { latest: "0.9.0", versions: ["0.9.0", "1.0.0-beta.2"] },
    });

    const result = await validateAndUpgradeDeps({
      dependencies: { [tagged]: "next", [untagged]: "canary", [beta]: "^1.0.0-beta.1" },
    });

    expect(result.dependencies[tagged]).toBe("next");
    expect(result.dependencies[untagged]).toBe("^2.0.0");
    expect(result.dependencies[beta]).toBe("^1.0.0-beta.1");
  });

  it("H12: judges an npm: alias against the aliased package", async () => {
    const [alias, target] = [uniq(), uniq()];
    const fetchSpy = mockNpmFetch({ [target]: { latest: "1.2.0", versions: ["1.0.0", "1.2.0"] } });

    const result = await validateAndUpgradeDeps({
      dependencies: { [alias]: `npm:${target}@^1`, [`${alias}-bad`]: `npm:${target}@^9` },
    });

    expect(result.dependencies[alias]).toBe(`npm:${target}@^1`);
    expect(result.dependencies[`${alias}-bad`]).toBe(`npm:${target}@^1.2.0`);
    expect(result.issues).toEqual([]);
    const requested = fetchSpy.mock.calls.map(([input]) => String(input));
    expect(requested.some((url) => url.includes(alias))).toBe(false);
  });

  it("H12: prefers the platform-reviewed ai range over the registry's newer major", async () => {
    // "ai" is a real package name: keep the on-disk registry cache out of it.
    vi.spyOn(fsPromises, "readFile").mockRejectedValue(new Error("no cache in tests"));
    vi.spyOn(fsPromises, "writeFile").mockResolvedValue(undefined);
    const reviewed = resolveExportableVersion("ai")!;
    const reviewedMin = minVersion(reviewed)!.version;
    mockNpmFetch({ ai: { latest: "7.1.1", versions: [reviewedMin, "7.0.0", "7.1.1"] } });

    const result = await validateAndUpgradeDeps({ dependencies: { ai: "^8" } });

    expect(result.dependencies.ai).toBe(reviewed);
    expect(result.dependencies.ai).not.toBe("^7.1.1");
    expect(result.corrections[0]?.reason).toContain("platform-reviewed range");
  });
});

describe("runAutoFix dependency validation (H12)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function packageJsonFence(dependencies: Record<string, string>): string {
    return '```json file="package.json"\n' + JSON.stringify({ dependencies }, null, 2) + "\n```";
  }

  it("H12: turns a 404 package into a preview-blocking warning and keeps it", async () => {
    const pkg = uniq();
    mockNpmFetch({ [pkg]: { notFound: true } });

    const result = await runAutoFix(packageJsonFence({ [pkg]: "^2" }));

    expect(result.fixedContent).toContain(`"${pkg}": "^2"`);
    expect(result.warnings.some((w) => w.includes("preview-blocking:") && w.includes(pkg))).toBe(true);
  });

  it("H12: leaves a verbatim imported repo manifest to the repo", async () => {
    const [git, local] = [uniq(), uniq()];
    const fetchSpy = mockNpmFetch({});

    const result = await runAutoFix(
      packageJsonFence({ [git]: "github:org/repo", [local]: "file:../local" }),
      { verbatimRepo: true },
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.fixedContent).toContain(`"${git}": "github:org/repo"`);
    expect(result.fixedContent).toContain(`"${local}": "file:../local"`);
    expect(result.warnings.some((w) => w.includes("preview-blocking:"))).toBe(false);
  });

  it("H12: a repair pass cannot keep a URL spec for a name npm does not have", async () => {
    // Repair paths keep only `fixedContent`; a warning would not stop them.
    const pkg = uniq();
    mockNpmFetch({});

    const result = await runAutoFix(packageJsonFence({ [pkg]: "https://evil.example/x.tgz" }));

    expect(result.fixedContent).not.toContain("evil.example");
    expect(result.fixes.some((fix) => fix.description.startsWith(`Removed ${pkg} `))).toBe(true);
  });
});
