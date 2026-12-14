import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * The OpenClaw gateway boots from `infra/openclaw/docker-entrypoint.sh`, which
 * generates `openclaw.json` from environment variables. A parsing or
 * JSON-generation regression there takes the gateway offline on the next Render
 * deploy, with no TypeScript or vitest coverage to catch it — so this runs the
 * real script in a sandbox and validates the emitted config.
 *
 * `OPENCLAW_MODEL_FALLBACK` is the interesting part: it accepts a
 * comma-separated chain so the steps can span different provider quotas.
 */

const REPO_ROOT = path.resolve(__dirname, "..");
const ENTRYPOINT = path.join(REPO_ROOT, "infra", "openclaw", "docker-entrypoint.sh");
const DOCKERFILE = path.join(REPO_ROOT, "infra", "openclaw", "Dockerfile");
const CONFIG_GENERATOR = path.join(REPO_ROOT, "infra", "openclaw", "generate-config.mjs");

/** Git-for-Windows `sh` needs forward slashes; a no-op on POSIX. */
function toShellPath(value: string): string {
  return value.replace(/\\/g, "/");
}

interface PosixShell {
  /** Absolute path to `sh`. */
  path: string;
  /** Directories prepended to PATH so `tr` and `awk` resolve inside the shell. */
  toolDirs: string[];
}

/**
 * A POSIX shell that can also reach the coreutils the entrypoint calls. Finding
 * `sh.exe` is not enough on Windows: Git ships it separately from `tr`/`awk`, so
 * a shell found without its `usr/bin` on PATH fails on the entrypoint's first
 * `tr` and reports it as a config-generation failure. Probing for the utilities
 * too means the suite either runs truthfully or skips, never fails on setup.
 */
function resolveShell(): PosixShell | null {
  const gitUsrBin = "C:\\Program Files\\Git\\usr\\bin";
  const candidates: PosixShell[] =
    process.platform === "win32"
      ? [
          { path: `${gitUsrBin}\\sh.exe`, toolDirs: [gitUsrBin] },
          { path: "C:\\Program Files\\Git\\bin\\sh.exe", toolDirs: [gitUsrBin] },
        ]
      : [{ path: "/bin/sh", toolDirs: [] }];
  for (const candidate of candidates) {
    try {
      execFileSync(
        candidate.path,
        ["-c", "command -v tr >/dev/null && command -v awk >/dev/null"],
        {
          env: { NODE_ENV: process.env.NODE_ENV ?? "test", PATH: buildShellPath(candidate) },
          stdio: "ignore",
        },
      );
      return candidate;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

function buildShellPath(target: PosixShell): string {
  return [...target.toolDirs, process.env.PATH ?? ""].join(path.delimiter);
}

const shell = resolveShell();
const sandboxes: string[] = [];

afterAll(() => {
  for (const dir of sandboxes) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface GeneratedConfig {
  agents: {
    ownership: string;
    defaults: {
      heartbeat: { agentId: string; every: string };
      systemAgent: { agentId: string };
      model: { primary: string; fallbacks: string[] };
      utilityModel: string;
      skipBootstrap: boolean;
      skills: string[];
      models: Record<string, { agentRuntime?: { id: string }; params?: { thinking?: string; serviceTier?: string } }>;
    };
    entries: Record<string, {
      workspace: string;
      agentDir: string;
      model: { primary: string; fallbacks: string[] };
      thinkingDefault: string;
      skills: string[];
      tools: { profile: string; allow?: string[]; alsoAllow?: string[] };
    }>;
  };
  tools: { profile: string; allow: string[] };
  mcp?: { servers: Record<string, { toolFilter: { include: string[] } }> };
  session: {
    maintenance: {
      mode: string;
      pruneAfter: string;
      maxEntries: number;
      resetArchiveRetention: string;
      maxDiskBytes: string;
      highWaterBytes: string;
    };
  };
  gateway: {
    mode: string;
    auth: {
      mode: string;
      token: string;
      rateLimit: {
        maxAttempts: number;
        windowMs: number;
        lockoutMs: number;
        exemptLoopback: boolean;
      };
    };
    controlUi: {
      enabled: boolean;
      allowedOrigins: string[];
      dangerouslyDisableDeviceAuth?: boolean;
    };
    http: { endpoints: { chatCompletions: { enabled: boolean } } };
  };
}

/**
 * Run the entrypoint with a stubbed `openclaw` binary and a sandboxed home/seed
 * directory, then parse the config it wrote.
 */
function createBootSandbox() {
  const sandbox = mkdtempSync(path.join(tmpdir(), "openclaw-entrypoint-"));
  sandboxes.push(sandbox);

  const home = path.join(sandbox, "home");
  const seed = path.join(sandbox, "seed");
  const binDir = path.join(sandbox, "bin");
  mkdirSync(path.join(seed, "workspace"), { recursive: true });
  cpSync(path.join(REPO_ROOT, "infra/openclaw/config/alina-init"), path.join(seed, "alina-init"), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(path.join(seed, "IDENTITY.md"), "# stub identity\n");

  const stub = path.join(binDir, "openclaw");
  writeFileSync(stub, [
    "#!/bin/sh",
    'if [ "$1" = "--version" ]; then echo openclaw-stub; exit 0; fi',
    '[ "$OPENCLAW_STATE_DIR" = "$SAJTAGENT_HOME_DIR" ] || exit 82',
    '[ "$OPENCLAW_CONFIG_PATH" = "$OPENCLAW_STATE_DIR/openclaw.json" ] || exit 83',
    '[ -s "$OPENCLAW_CONFIG_PATH" ] || exit 84',
    'echo "$1" >> "$OPENCLAW_STATE_DIR/boot-trace"',
    'if [ "$1" = "doctor" ]; then',
    '  [ "$*" = "doctor --fix --non-interactive" ] || exit 85',
    '  echo private-doctor-output; echo private-doctor-error >&2',
    '  echo "{}" > "$OPENCLAW_CONFIG_PATH"',
    '  case "$TEST_DOCTOR_RESULT" in',
    '    blocked) echo "—  Doctor blocked; required repairs remain incomplete."; exit 0 ;;',
    '    failed) echo "—  Doctor complete."; exit 1 ;;',
    '  esac',
    '  echo "—  Doctor complete."',
    'elif [ "$1" = "gateway" ]; then',
    '  cp "$OPENCLAW_CONFIG_PATH" "$OPENCLAW_STATE_DIR/gateway-config.json"',
    'else exit 86; fi',
    "",
  ].join("\n"));
  chmodSync(stub, 0o755);

  // Deliberately NOT spreading process.env: a developer with OPENCLAW_MODEL_*
  // set locally would otherwise change what the default case asserts.
  function run(env: Record<string, string>) {
    return execFileSync(shell!.path, [toShellPath(ENTRYPOINT)], {
      env: {
        NODE_ENV: process.env.NODE_ENV ?? "test",
        PATH: `${binDir}${path.delimiter}${buildShellPath(shell!)}`,
        SAJTAGENT_HOME_DIR: toShellPath(home),
        SAJTAGENT_SEED_DIR: toShellPath(seed),
        SAJTAGENT_CONFIG_GENERATOR: toShellPath(CONFIG_GENERATOR),
        OPENCLAW_GATEWAY_TOKEN: "test-token",
        ...env,
      },
      stdio: "pipe",
      encoding: "utf8",
    });
  }
  return { home, run };
}

function bootAndReadConfig(env: Record<string, string>): GeneratedConfig {
  const { home, run } = createBootSandbox();
  run(env);
  return JSON.parse(readFileSync(path.join(home, "gateway-config.json"), "utf8")) as GeneratedConfig;
}

// Each case boots the real entrypoint in `sh`; on Windows a single boot can
// take 3–6 s, so the default 5 s per-test timeout is too tight.
describe.skipIf(!shell)("docker-entrypoint.sh config generation", { timeout: 30_000 }, () => {
  it.each(["blocked", "failed"])("blocks %s repair and retries on the same mount", (failure) => {
    const { home, run } = createBootSandbox();
    const trace = () => readFileSync(path.join(home, "boot-trace"), "utf8").trim().split(/\r?\n/);

    try {
      run({ TEST_DOCTOR_RESULT: failure });
      expect.unreachable("gateway started after failed repair");
    } catch (error) {
      expect(error).toMatchObject({ status: 78 });
      const { stdout, stderr } = error as { stdout: string; stderr: string };
      expect(stderr).toContain("Gateway startup stopped");
      expect(stdout + stderr).not.toContain("private-doctor");
    }
    expect(trace()).toEqual(["doctor"]);
    expect(run({})).not.toContain("private-doctor");
    expect(trace()).toEqual(["doctor", "doctor", "gateway"]);
    const config = JSON.parse(readFileSync(path.join(home, "gateway-config.json"), "utf8"));
    expect(config.gateway.auth.token).toBe("test-token");
    const workspace = path.join(home, "workspace-alina-init");
    const skill = readFileSync(path.join(workspace, "skills/guida-sajtbygge/SKILL.md"), "utf8");
    const instructions = readFileSync(path.join(workspace, "AGENTS.md"), "utf8");
    const skillBody = skill.slice(skill.indexOf("# Guida"));
    expect(instructions.replace(/\r\n/g, "\n").trim()).toEqual(skillBody.replace(/\r\n/g, "\n").trim());
    expect(readFileSync(path.join(workspace, "IDENTITY.md"), "utf8")).toContain("Alina");
  });

  it("pins the OpenClaw package used by production rebuilds", () => {
    const dockerfile = readFileSync(DOCKERFILE, "utf8");
    const versionPin = dockerfile.match(/^ARG OPENCLAW_VERSION=(.+)$/m)?.[1];

    expect(versionPin).toMatch(/^2026\.\d+\.\d+(?:-\d+)?$/);
    expect(dockerfile).not.toMatch(/ARG OPENCLAW_VERSION=(?:latest|next|beta)\b/);
  });

  it("emits the documented defaults when no model env is set", () => {
    const config = bootAndReadConfig({});

    expect(config.agents.ownership).toBe("explicit");
    expect(config.agents.defaults.systemAgent).toEqual({ agentId: "sajtagenten" });
    expect(config.agents.defaults.model).toEqual({
      primary: "openai/gpt-6.2-astra",
      fallbacks: ["openai/gpt-6.2-sol"],
    });
    expect(config.agents.entries.sajtagenten.model).toEqual(config.agents.defaults.model);
    expect(config.agents.entries["sajtagenten-balanced"].model).toEqual({
      primary: "openai/gpt-6.2-sol",
      fallbacks: ["openai/gpt-6.2-astra"],
    });
    expect(config.agents.entries["sajtagenten-fast"].model).toEqual({
      primary: "openai/gpt-6.2-sol",
      fallbacks: ["openai/gpt-6.1-terra"],
    });
    expect(config.agents.defaults.utilityModel).toBe("openai/gpt-6.2-sol");
    const models = config.agents.defaults.models;
    expect(models[config.agents.defaults.utilityModel].params?.thinking).toBe("low");
    for (const settings of Object.values(models)) {
      expect(settings.agentRuntime?.id).toBe("openclaw");
    }
    expect(Object.keys(config.agents.entries)).toEqual([
      "sajtagenten",
      "sajtagenten-balanced",
      "sajtagenten-fast",
      "alina-init",
    ]);
    expect(config.gateway.http.endpoints.chatCompletions.enabled).toBe(true);
  });

  it("keeps the original lanes isolated from the Alina project skill", () => {
    const config = bootAndReadConfig({});
    expect(config.mcp).toBeUndefined();

    expect(Object.values(config.agents.entries).map((agent) => agent.thinkingDefault)).toEqual([
      "high",
      "medium",
      "low",
      "high",
    ]);
    const chatTools = {
      profile: "minimal",
      allow: ["session_status"],
      deny: ["gateway", "presence"],
    };
    expect(config.tools).toEqual({
      ...chatTools,
      codeMode: { enabled: "auto", executor: "quickjs" },
    });
    expect(config.agents.defaults.skipBootstrap).toBe(true);
    expect(config.agents.defaults.skills).toEqual([]);
    for (const [id, agent] of Object.entries(config.agents.entries)) {
      expect(agent.skills).toEqual(id === "alina-init" ? ["guida-sajtbygge"] : []);
      // No agent-level Code Mode object: every agent inherits the global one.
      expect(agent.tools).toEqual(chatTools);
    }
    const alina = config.agents.entries["alina-init"];
    expect(alina.workspace).not.toBe(config.agents.entries.sajtagenten.workspace);
    expect(alina.agentDir).not.toBe(config.agents.entries.sajtagenten.agentDir);
    expect(alina.model).toEqual(config.agents.defaults.model);
  });

  // A call without service_tier runs on the OpenAI project's setting, which
  // has served Fast at twice the standard price (2026-12-09). Every OpenAI
  // model therefore names its tier; only the paid per-request Fast route
  // (`/v1/chat/completions/fast`) overrides it with priority inside OpenClaw.
  it("sends every OpenAI model on the standard tier by default", () => {
    const models = bootAndReadConfig({}).agents.defaults.models;
    expect(Object.keys(models).length).toBeGreaterThan(0);
    for (const [model, settings] of Object.entries(models)) {
      expect({ model, tier: settings.params?.serviceTier }).toEqual({ model, tier: "default" });
    }
    // The fast lane keeps its thinking level next to the tier.
    expect(models["openai/gpt-6.2-sol"].params).toEqual({ serviceTier: "default", thinking: "low" });
  });

  it("follows OPENAI_SERVICE_TIER like the app and ignores an invalid value", () => {
    const tiers = (env: Record<string, string>) =>
      [...new Set(Object.values(bootAndReadConfig(env).agents.defaults.models)
        .map((settings) => settings.params?.serviceTier))];
    expect(tiers({ OPENAI_SERVICE_TIER: " Flex " })).toEqual(["flex"]);
    expect(tiers({ OPENAI_SERVICE_TIER: "fast" })).toEqual(["default"]);
  });

  it("leaves a non-OpenAI model without an OpenAI tier", () => {
    const models = bootAndReadConfig({ OPENCLAW_MODEL_FAST_FALLBACK: "anthropic/claude-test" }).agents.defaults.models;
    expect(models["anthropic/claude-test"].params?.serviceTier).toBeUndefined();
    expect(models["openai/gpt-6.2-astra"].params?.serviceTier).toBe("default");
  });

  it("enforces bounded session retention on the persistent disk", () => {
    expect(bootAndReadConfig({}).session.maintenance).toEqual({
      mode: "enforce",
      pruneAfter: "14d",
      maxEntries: 500,
      resetArchiveRetention: "7d",
      maxDiskBytes: "512mb",
      highWaterBytes: "400mb",
    });
  });

  it("disables the heartbeat by default and honours an override", () => {
    // Default 30m heartbeats woke gpt-5.5 with full agent context every half
    // hour on an instance with no delivery channel — pure credit burn
    // (2026-08-17). "0m" must survive every redeploy since this config is
    // regenerated on boot.
    expect(bootAndReadConfig({}).agents.defaults.heartbeat).toEqual({ agentId: "sajtagenten", every: "0m" });
    expect(
      bootAndReadConfig({ OPENCLAW_HEARTBEAT_EVERY: "45m" }).agents.defaults.heartbeat,
    ).toEqual({ agentId: "sajtagenten", every: "45m" });
  });

  it("splits a comma-separated fallback chain", () => {
    const config = bootAndReadConfig({
      OPENCLAW_MODEL_FALLBACK: "openai/gpt-5.4,openai/gpt-5.5",
    });

    expect(config.agents.defaults.model.fallbacks).toEqual([
      "openai/gpt-5.4",
      "openai/gpt-5.5",
    ]);
    expect(config.agents.entries.sajtagenten.model.fallbacks).toEqual([
      "openai/gpt-5.4",
      "openai/gpt-5.5",
    ]);
  });

  it("trims whitespace and drops blanks and duplicates", () => {
    const config = bootAndReadConfig({
      OPENCLAW_MODEL_FALLBACK: " openai/gpt-5.4 ,, openai/gpt-5.4 , openai/gpt-5.5 ",
    });

    expect(config.agents.defaults.model.fallbacks).toEqual([
      "openai/gpt-5.4",
      "openai/gpt-5.5",
    ]);
  });

  it("honours a primary override", () => {
    const config = bootAndReadConfig({
      OPENCLAW_MODEL_PRIMARY: "openai/gpt-5.4-mini",
      OPENCLAW_MODEL_FALLBACK: "openai/gpt-5.5",
    });

    expect(config.agents.defaults.model.primary).toBe("openai/gpt-5.4-mini");
    expect(config.agents.entries.sajtagenten.model.primary).toBe("openai/gpt-5.4-mini");
  });

  it("configures independent fast and balanced model chains", () => {
    const config = bootAndReadConfig({
      OPENCLAW_MODEL_BALANCED: "openai/gpt-5.5",
      OPENCLAW_MODEL_BALANCED_FALLBACK: "openai/gpt-5.6-sol",
      OPENCLAW_MODEL_FAST: "openai/gpt-6.1-terra",
      OPENCLAW_MODEL_FAST_FALLBACK: "openai/gpt-5.6-terra",
    });

    expect(config.agents.entries["sajtagenten-balanced"].model).toEqual({
      primary: "openai/gpt-5.5",
      fallbacks: ["openai/gpt-5.6-sol"],
    });
    expect(config.agents.entries["sajtagenten-fast"].model).toEqual({
      primary: "openai/gpt-6.1-terra",
      fallbacks: ["openai/gpt-5.6-terra"],
    });
  });

  it("upgrades old Sol gateway settings before deduplicating fallbacks", () => {
    const config = bootAndReadConfig({
      OPENCLAW_MODEL_PRIMARY: "openai/gpt-6.1-sol",
      OPENCLAW_MODEL_FALLBACK: "openai/gpt-6.1-sol,openai/gpt-6.2-sol",
    });
    expect(config.agents.defaults.model.primary).toBe("openai/gpt-6.2-sol");
    expect(config.agents.defaults.model.fallbacks).toEqual([]);
  });

  it("keeps the config parseable when every fallback entry is blank", () => {
    const config = bootAndReadConfig({ OPENCLAW_MODEL_FALLBACK: " , , " });

    expect(config.agents.defaults.model.fallbacks).toEqual([]);
  });

  it("writes the failed-auth rate limit explicitly", () => {
    // Implicit defaults are not enough: `openclaw security audit` reports a
    // non-loopback gateway without the explicit key as a finding on every run.
    const config = bootAndReadConfig({});

    expect(config.gateway.auth.rateLimit).toEqual({
      maxAttempts: 10,
      windowMs: 60000,
      lockoutMs: 300000,
      exemptLoopback: true,
    });
  });

  it("builds allowedOrigins from env without hardcoding a hostname", () => {
    const config = bootAndReadConfig({
      SAJTAGENT_TARGET_SITE_URL: "https://example.test",
      SAJTAGENT_ALLOWED_ORIGINS: "https://staging.example.test,https://example.test",
    }) as GeneratedConfig & {
      gateway: { controlUi: { allowedOrigins: string[] } };
    };

    expect(config.gateway.controlUi.allowedOrigins).toEqual([
      "http://localhost:3000",
      "https://example.test",
      "https://staging.example.test",
    ]);
  });

  it("derives an origin from a target URL path", () => {
    const config = bootAndReadConfig({
      SAJTAGENT_TARGET_SITE_URL: "https://example.test/a/path?preview=1",
    });

    expect(config.gateway.controlUi.allowedOrigins).toEqual([
      "http://localhost:3000",
      "https://example.test",
    ]);
  });

  it("rejects malformed extra origins instead of writing broken JSON", () => {
    expect(() =>
      bootAndReadConfig({
        SAJTAGENT_ALLOWED_ORIGINS: "SAJTAGENT_ALLOWED_ORIGINS=https://example.test",
      }),
    ).toThrow();
  });

  it("normalizes valid origin casing and default ports", () => {
    const config = bootAndReadConfig({
      SAJTAGENT_ALLOWED_ORIGINS: "HTTPS://EXAMPLE.test:443,http://LOCALHOST:80/",
    });

    expect(config.gateway.controlUi.allowedOrigins).toEqual([
      "http://localhost:3000",
      "https://example.test",
      "http://localhost",
    ]);
  });

  it("keeps browser device auth on without writing the retired bypass key", () => {
    const config = bootAndReadConfig({
      OPENCLAW_CONTROLUI_DISABLE_DEVICE_AUTH: "true",
    });

    expect(config.gateway.controlUi.enabled).toBe(true);
    expect(config.gateway.controlUi).not.toHaveProperty("dangerouslyDisableDeviceAuth");
  });

  it("JSON-escapes a gateway token before writing config", () => {
    const token = 'quote"and\\backslash';
    const config = bootAndReadConfig({ OPENCLAW_GATEWAY_TOKEN: token });

    expect(config.gateway.auth.token).toBe(token);
  });

  it("accepts a valid gateway token beginning with a dash", () => {
    const token = "-rotated-token-value";
    const config = bootAndReadConfig({ OPENCLAW_GATEWAY_TOKEN: token });

    expect(config.gateway.auth.token).toBe(token);
  });

  it("makes only the local ingress a trusted Render proxy", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "openclaw-render-config-"));
    sandboxes.push(dir);
    const configFile = path.join(dir, "openclaw.json");
    execFileSync(process.execPath, [CONFIG_GENERATOR, configFile, dir], {
      env: {
        NODE_ENV: "test",
        RENDER: "true",
        OPENCLAW_GATEWAY_TOKEN: "test-token",
        OPENCLAW_GATEWAY_BIND: "lan",
        SAJTAGENT_INTERNAL_PORT: "18790",
      },
      stdio: "pipe",
    });
    expect(JSON.parse(readFileSync(configFile, "utf8")).gateway).toMatchObject({
      bind: "loopback",
      port: 18790,
      trustedProxies: ["127.0.0.1"],
      auth: { mode: "token", token: "test-token" },
      http: { endpoints: { chatCompletions: { enabled: true } } },
    });
  });

  it("fails fast on Render when the shared gateway token is missing", () => {
    expect(() =>
      bootAndReadConfig({
        RENDER: "true",
        OPENCLAW_GATEWAY_BIND: "loopback",
        OPENCLAW_GATEWAY_TOKEN: "",
      }),
    ).toThrow();
  });
});

// Runs the generator directly with Node, so it needs no POSIX shell.
describe("generate-config.mjs concurrency cap (H04)", () => {
  function generate(env: Record<string, string>) {
    const dir = mkdtempSync(path.join(tmpdir(), "openclaw-concurrency-"));
    sandboxes.push(dir);
    const configFile = path.join(dir, "openclaw.json");
    execFileSync(process.execPath, [CONFIG_GENERATOR, configFile, dir], {
      env: { NODE_ENV: "test", OPENCLAW_GATEWAY_TOKEN: "test-token", ...env },
      stdio: "pipe",
    });
    return JSON.parse(readFileSync(configFile, "utf8")) as { agents: { defaults: { maxConcurrent: number } } };
  }

  it("H04: caps parallel agent runs at 4 by default and honours an override", () => {
    expect(generate({}).agents.defaults.maxConcurrent).toBe(4);
    expect(generate({ OPENCLAW_MAX_CONCURRENT: " 6 " }).agents.defaults.maxConcurrent).toBe(6);
  });

  it.each(["0", "-2", "four", "1.5", "1000"])(
    "H04: refuses OPENCLAW_MAX_CONCURRENT=%s instead of writing an unbounded config",
    (value) => {
      expect(() => generate({ OPENCLAW_MAX_CONCURRENT: value })).toThrow();
    },
  );
});

// The gateway was OOM-killed at 2 GiB right after the nightly dreaming sweep
// (03:00 UTC) on 2026-12-01, 12-03 and 12-10. The boot log listed 14 plugins.
describe("generate-config.mjs memory footprint (2 GiB Render gateway)", () => {
  type PluginEntry = { enabled?: boolean; config?: { dreaming?: { enabled?: boolean } } };
  function generatePlugins() {
    const dir = mkdtempSync(path.join(tmpdir(), "openclaw-plugins-"));
    sandboxes.push(dir);
    const configFile = path.join(dir, "openclaw.json");
    const stdout = execFileSync(process.execPath, [CONFIG_GENERATOR, configFile, dir], {
      env: { NODE_ENV: "test", OPENCLAW_GATEWAY_TOKEN: "test-token" },
      stdio: "pipe",
      encoding: "utf8",
    });
    const config = JSON.parse(readFileSync(configFile, "utf8")) as {
      plugins?: { entries?: Record<string, PluginEntry> };
    };
    return { entries: config.plugins?.entries ?? {}, stdout };
  }

  it("turns off memory-core dreaming but keeps the memory plugin", () => {
    const { entries, stdout } = generatePlugins();
    expect(entries["memory-core"]).toEqual({ config: { dreaming: { enabled: false } } });
    expect(stdout).toContain("dreaming=off");
  });

  it("disables the bundled plugins no agent or app path uses, and only those", () => {
    const { entries } = generatePlugins();
    const disabled = Object.entries(entries)
      .filter(([, entry]) => entry.enabled === false)
      .map(([id]) => id)
      .sort();
    expect(disabled).toEqual([
      "browser",
      "canvas",
      "cua-computer",
      "file-transfer",
      "geolocation",
      "github",
      "linux-node",
      "ollama",
      "talk-voice",
      "xai",
    ]);
    // Kept: the OpenAI provider, Anthropic for an OPENCLAW_MODEL_* override,
    // device pairing for the dashboard login, and the memory slot.
    for (const id of ["openai", "anthropic", "device-pair", "memory-core"]) {
      expect(entries[id]?.enabled).not.toBe(false);
    }
  });
});

// Customer text reaches the agents. `node:vm` is documented by OpenClaw as
// trusted host execution, and the pre-compaction flush writes notes into a
// workspace that every account shares.
describe("generate-config.mjs isolation between customers", () => {
  function generate() {
    const dir = mkdtempSync(path.join(tmpdir(), "openclaw-isolation-"));
    sandboxes.push(dir);
    const configFile = path.join(dir, "openclaw.json");
    const stdout = execFileSync(process.execPath, [CONFIG_GENERATOR, configFile, dir], {
      env: { NODE_ENV: "test", OPENCLAW_GATEWAY_TOKEN: "test-token" },
      stdio: "pipe",
      encoding: "utf8",
    });
    const config = JSON.parse(readFileSync(configFile, "utf8")) as {
      tools: { codeMode?: { enabled?: unknown; executor?: unknown } };
      agents: {
        defaults: { compaction?: { memoryFlush?: { enabled?: unknown } } };
        entries: Record<string, { tools: { codeMode?: unknown } }>;
      };
      plugins?: { entries?: Record<string, { enabled?: boolean }> };
    };
    return { config, stdout };
  }

  it("runs Code Mode cells in the QuickJS guest and keeps per-model activation", () => {
    const { config, stdout } = generate();
    // Without `enabled` an authored Code Mode object turns Code Mode off.
    expect(config.tools.codeMode).toEqual({ enabled: "auto", executor: "quickjs" });
    for (const agent of Object.values(config.agents.entries)) {
      expect(agent.tools.codeMode).toBeUndefined();
    }
    // A disabled or denied plugin would make every Code Mode run fail.
    expect(config.plugins?.entries?.["code-mode-quickjs"]?.enabled).not.toBe(false);
    expect(stdout).toContain("codeMode=auto/quickjs");
  });

  it("turns off the pre-compaction memory flush", () => {
    const { config, stdout } = generate();
    expect(config.agents.defaults.compaction).toEqual({ memoryFlush: { enabled: false } });
    expect(stdout).toContain("memoryFlush=off");
  });
});
