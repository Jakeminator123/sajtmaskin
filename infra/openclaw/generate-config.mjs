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
  allModels.map((model) => [
    model,
    {
      // Keep OpenAI lanes on the built-in tools policy and API-key Responses route.
      ...(model.startsWith("openai/") ? { agentRuntime: { id: "openclaw" } } : {}),
      ...(model === fast.primary ? { params: { thinking: "low" } } : {}),
    },
  ]),
);
const workspace = path.join(openClawDir, "workspace-sajtagenten");

const registryMcpUrl = env("SAJTAGENT_SHADCN_MCP_URL").trim();
const registryMcpToken = env("SAJTAGENT_SHADCN_MCP_TOKEN").trim();
const registryToolNames = ["search_registry", "read_registry_item"];
const exposedRegistryToolNames = registryToolNames.map((name) => `shadcn__${name}`);
function registryMcp() {
  if (!registryMcpUrl || !registryMcpToken) return null;
  const url = parseHttpUrl("SAJTAGENT_SHADCN_MCP_URL", registryMcpUrl);
  if ((url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      || url.pathname !== "/api/openclaw/registry-mcp" || url.search || url.hash) {
    throw new Error("SAJTAGENT_SHADCN_MCP_URL must point to the registry MCP endpoint over HTTPS or loopback");
  }
  return {
    servers: {
      shadcn: {
        transport: "streamable-http",
        url: url.href,
        headers: { Authorization: `Bearer ${registryMcpToken}` },
        connectionTimeoutMs: 4_000,
        requestTimeoutMs: 6_000,
        toolFilter: { include: registryToolNames },
      },
    },
  };
}
const mcp = registryMcp();

// Preserve the gateway's previous minimal tool set across OpenClaw releases.
// Version 2026.10.34 also includes gateway administration and presence in minimal.
const chatTools = {
  profile: "minimal",
  allow: ["session_status"],
  deny: ["gateway", "presence"],
};

const registryTools = mcp ? {
  ...chatTools,
  allow: [...chatTools.allow, ...exposedRegistryToolNames],
} : chatTools;
const customerAgentTools = mcp ? {
  profile: chatTools.profile,
  alsoAllow: exposedRegistryToolNames,
  deny: chatTools.deny,
} : chatTools;

function agent({ id, model, thinkingDefault }) {
  return {
    name: id,
    workspace,
    agentDir: path.join(openClawDir, "agents", id, "agent"),
    model,
    thinkingDefault,
    skills: [],
    tools: customerAgentTools,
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
  tools: registryTools,
  ...(mcp && { mcp }),
  agents: {
    ownership: "explicit",
    defaults: {
      workspace,
      skipBootstrap: true,
      skills: [],
      heartbeat: { agentId: "sajtagenten", every: env("OPENCLAW_HEARTBEAT_EVERY", "0m") },
      systemAgent: { agentId: "sajtagenten" },
      model: strong,
      utilityModel: fast.primary,
      models: modelSettings,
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
    `heartbeat=${config.agents.defaults.heartbeat.every}\n`,
);
