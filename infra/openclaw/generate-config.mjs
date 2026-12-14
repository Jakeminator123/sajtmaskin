import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";

const [configFile, openClawDir] = process.argv.slice(2);

if (!configFile || !openClawDir) {
  throw new Error("Usage: generate-config.mjs <config-file> <openclaw-dir>");
}

function env(name, fallback = "") {
  const value = process.env[name];
  return value === undefined ? fallback : value;
}

function parseHttpUrl(name, value, { originOnly = false } = {}) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute HTTP(S) URL`);
  }

  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error(`${name} must be an absolute HTTP(S) URL without credentials`);
  }
  if (originOnly && (parsed.pathname !== "/" || parsed.search || parsed.hash)) {
    throw new Error(`${name} entries must not contain paths, queries, or fragments`);
  }
  return parsed;
}

function parseModelRef(name, value) {
  const trimmed = value.trim();
  if (!/^[a-z0-9][a-z0-9_-]*\/[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(trimmed)) {
    throw new Error(`${name} must use provider/model format`);
  }
  return trimmed === "openai/gpt-6.1-sol" ? "openai/gpt-6.2-sol" : trimmed;
}

function parseModelChain(name, value) {
  const seen = new Set();
  const models = [];
  for (const raw of value.split(",")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const model = parseModelRef(name, trimmed);
    if (seen.has(model)) continue;
    seen.add(model);
    models.push(model);
  }
  return models;
}

function unique(values) {
  return [...new Set(values)];
}

function parsePositiveInt(name, value) {
  const trimmed = value.trim();
  if (!/^[1-9]\d{0,2}$/.test(trimmed)) {
    throw new Error(`${name} must be a whole number from 1 to 999`);
  }
  return Number(trimmed);
}

// A call without service_tier runs on the OpenAI project's own setting
// (`auto`), which has served Fast at twice the standard price. Same env and
// values as the app (`src/lib/openai/service-tier.ts`); missing or anything
// else is `default`. OpenClaw sends it as an inherited default: the paid
// per-request Fast route still asks for `priority` on that run.
const OPENAI_SERVICE_TIERS = ["default", "auto", "flex", "priority"];
function parseOpenAIServiceTier(value) {
  const tier = value.trim().toLowerCase();
  return OPENAI_SERVICE_TIERS.includes(tier) ? tier : "default";
}
const openAIServiceTier = parseOpenAIServiceTier(env("OPENAI_SERVICE_TIER"));

const targetUrl = parseHttpUrl(
  "SAJTAGENT_TARGET_SITE_URL",
  env("SAJTAGENT_TARGET_SITE_URL", "http://localhost:3000"),
);
const allowedOrigins = unique([
  "http://localhost:3000",
  targetUrl.origin,
  ...env("SAJTAGENT_ALLOWED_ORIGINS")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) =>
      parseHttpUrl("SAJTAGENT_ALLOWED_ORIGINS", value, { originOnly: true }).origin,
    ),
]);

function modelPolicy(primaryKey, defaultPrimary, fallbackKey, defaultFallback) {
  const primary = parseModelRef(primaryKey, env(primaryKey, defaultPrimary));
  const fallbacks = parseModelChain(fallbackKey, env(fallbackKey, defaultFallback));
  return { primary, fallbacks: fallbacks.filter((model) => model !== primary) };
}

const strong = modelPolicy(
  "OPENCLAW_MODEL_PRIMARY", "openai/gpt-6.2-astra",
  "OPENCLAW_MODEL_FALLBACK", "openai/gpt-6.2-sol",
);
const balanced = modelPolicy(
  "OPENCLAW_MODEL_BALANCED", "openai/gpt-6.2-sol",
  "OPENCLAW_MODEL_BALANCED_FALLBACK", "openai/gpt-6.2-astra",
);
const fast = modelPolicy(
  "OPENCLAW_MODEL_FAST", "openai/gpt-6.2-sol",
  "OPENCLAW_MODEL_FAST_FALLBACK", "openai/gpt-6.1-terra",
);

const allModels = unique([
  strong.primary,
  ...strong.fallbacks,
  balanced.primary,
  ...balanced.fallbacks,
  fast.primary,
  ...fast.fallbacks,
]);
const modelSettings = Object.fromEntries(
  allModels.map((model) => {
    const openAI = model.startsWith("openai/");
    const params = {
      ...(openAI ? { serviceTier: openAIServiceTier } : {}),
      ...(model === fast.primary ? { thinking: "low" } : {}),
    };
    return [
      model,
      {
        // Keep OpenAI lanes on the built-in tools policy and API-key Responses route.
        ...(openAI ? { agentRuntime: { id: "openclaw" } } : {}),
        ...(Object.keys(params).length ? { params } : {}),
      },
    ];
  }),
);
const workspace = path.join(openClawDir, "workspace-sajtagenten");

// Preserve the gateway's previous minimal tool set across OpenClaw releases.
// Version 2026.10.34 also includes gateway administration and presence in minimal.
const chatTools = {
  profile: "minimal",
  allow: ["session_status"],
  deny: ["gateway", "presence"],
};

// Code Mode cells (the model's `exec` and `wait`) ran in `node:vm`, which
// OpenClaw documents as trusted host execution, not a security boundary.
// Customer text reaches these agents, so cells run in the bundled QuickJS
// WASM guest instead (plugin `code-mode-quickjs`, shipped in 2026.10.34).
// `enabled: "auto"` keeps today's per-model activation: an authored object
// without `enabled` turns Code Mode off. Agents inherit the global choice. If
// the executor cannot load, a run fails with `runtime_unavailable`; OpenClaw
// never falls back to Node.
const codeMode = { enabled: "auto", executor: "quickjs" };

// The 2 GiB Render gateway was OOM-killed right after memory-core's nightly
// dreaming sweep (03:00 UTC) on 2026-12-01, 12-03 and 12-10; every sweep
// logged candidates=0, applied=0. Customer memory lives in session
// transcripts, so dreaming stays off. The boot log listed 14 bundled plugins.
// These ten give the agents nothing: the minimal tool profile above exposes
// none of their tools, no node host is paired, no model ref uses their
// providers, and the app only calls /health, /v1/models and chat completions.
// Kept: openai (models), anthropic (an OPENCLAW_MODEL_* override may name it),
// device-pair (dashboard login) and memory-core (memory slot).
const UNUSED_PLUGINS = [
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
];

function agent({ id, model, thinkingDefault }) {
  return {
    name: id,
    workspace,
    agentDir: path.join(openClawDir, "agents", id, "agent"),
    model,
    thinkingDefault,
    skills: [],
    tools: chatTools,
  };
}

const config = {
  gateway: {
    mode: "local",
    bind: env("RENDER") ? "loopback" : env("OPENCLAW_GATEWAY_BIND", "lan"),
    ...(env("RENDER") ? {
      port: Number(env("SAJTAGENT_INTERNAL_PORT", "18789")),
      trustedProxies: ["127.0.0.1"],
    } : {}),
    auth: {
      mode: "token",
      token: env("OPENCLAW_GATEWAY_TOKEN"),
      rateLimit: {
        maxAttempts: 10,
        windowMs: 60_000,
        lockoutMs: 300_000,
        exemptLoopback: true,
      },
    },
    controlUi: {
      enabled: true,
      allowedOrigins,
    },
    http: {
      endpoints: {
        chatCompletions: { enabled: true },
      },
    },
  },
  tools: { ...chatTools, codeMode },
  agents: {
    ownership: "explicit",
    defaults: {
      workspace,
      skipBootstrap: true,
      skills: [],
      // Before a compaction OpenClaw runs a silent turn that writes daily
      // notes (memory/YYYY-MM-DD.md) into the workspace, and every account
      // shares the agents' workspaces. Customer memory lives in the session
      // transcripts, so nothing is written there.
      compaction: { memoryFlush: { enabled: false } },
      heartbeat: { agentId: "sajtagenten", every: env("OPENCLAW_HEARTBEAT_EVERY", "0m") },
      systemAgent: { agentId: "sajtagenten" },
      model: strong,
      utilityModel: fast.primary,
      models: modelSettings,
      // Parallel agent runs across sessions (H04). OpenClaw's default is
      // max(8, CPU parallelism * 4), and this container sees the host's CPUs,
      // so a traffic peak could run far more turns than 2 GB holds. Extra turns
      // wait in the gateway's queue instead.
      maxConcurrent: parsePositiveInt(
        "OPENCLAW_MAX_CONCURRENT",
        env("OPENCLAW_MAX_CONCURRENT", "4"),
      ),
    },
    entries: {
      sajtagenten: agent({
        id: "sajtagenten",
        model: strong,
        thinkingDefault: "high",
      }),
      "sajtagenten-balanced": agent({
        id: "sajtagenten-balanced",
        model: balanced,
        thinkingDefault: "medium",
      }),
      "sajtagenten-fast": agent({
        id: "sajtagenten-fast",
        model: fast,
        thinkingDefault: "low",
      }),
      "alina-init": {
        ...agent({ id: "alina-init", model: strong, thinkingDefault: "high" }),
        name: "Alina",
        workspace: path.join(openClawDir, "workspace-alina-init"),
        skills: ["guida-sajtbygge"],
        tools: chatTools,
      },
    },
  },
  plugins: {
    entries: {
      "memory-core": { config: { dreaming: { enabled: false } } },
      ...Object.fromEntries(UNUSED_PLUGINS.map((id) => [id, { enabled: false }])),
    },
  },
  session: {
    maintenance: {
      mode: "enforce",
      pruneAfter: "14d",
      maxEntries: 500,
      resetArchiveRetention: "7d",
      maxDiskBytes: "512mb",
      highWaterBytes: "400mb",
    },
  },
};

writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
chmodSync(configFile, 0o600);

process.stdout.write(
  `[entrypoint] Config written — agents=${Object.keys(config.agents.entries).join(",")}, ` +
    `models=${strong.primary}|${balanced.primary}|${fast.primary}, ` +
    `heartbeat=${config.agents.defaults.heartbeat.every}, ` +
    `openaiServiceTier=${openAIServiceTier}, ` +
    `maxConcurrent=${config.agents.defaults.maxConcurrent}, ` +
    `dreaming=${config.plugins.entries["memory-core"].config.dreaming.enabled ? "on" : "off"}, ` +
    `codeMode=${config.tools.codeMode.enabled}/${config.tools.codeMode.executor}, ` +
    `memoryFlush=${config.agents.defaults.compaction.memoryFlush.enabled ? "on" : "off"}, ` +
    `pluginsOff=${UNUSED_PLUGINS.join(",")}\n`,
);
