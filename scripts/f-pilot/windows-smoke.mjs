import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const temp = process.env.RUNNER_TEMP;
const state = join(temp, "f-pilot-private");
const cli = join(temp, "f-pilot-prefix/node_modules/openclaw/openclaw.mjs");
const configPath = join(state, "openclaw.json");
const gatewayToken = randomUUID(), registryToken = randomUUID(), providerToken = randomUUID();
const items = ["item-" + randomUUID(), "item-" + randomUUID()];
const receipts = items.map(() => "read-" + randomUUID());
const providerModel = "qwen3-1.7b", model = "pilot-local/" + providerModel;
const tools = ["search_registry", "read_registry_item"];
const calls = [];
const readIds = [];
const discoveries = [];
const registryArgs = [{ query: { type: "string" } }, { id: { type: "string" } }];
const gatewayPort = 19431, gatewayUrl = "http://127.0.0.1:" + gatewayPort;
const local = createServer(async (req, res) => {
  const json = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
  try {
    if (req.method !== "POST") { res.writeHead(405).end(); return; }
    const body = JSON.parse(Buffer.concat(await Array.fromAsync(req)).toString());
    if (req.url === "/api/openclaw/registry-mcp" && req.headers.authorization === "Bearer " + registryToken) {
      if (body.id === undefined) { res.writeHead(202).end(); return; }
      let result;
      if (body.method === "initialize") result = { protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "pilot", version: "1" } };
      else if (body.method === "tools/list") result = { tools: tools.map((name, i) => ({ name, description: name,
        annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: registryArgs[i], required: Object.keys(registryArgs[i]) } })) };
      else if (body.method === "tools/call") {
        const { name, arguments: args } = body.params;
        assert.ok((name === tools[0] && args.query === "menu") || (name === tools[1] && items.includes(args.id)));
        calls.push(name);
        if (name === tools[1]) readIds.push(args.id);
        result = { content: [{ type: "text", text: name === tools[0] ? items.join(" ") : receipts[items.indexOf(args.id)] }] };
      } else { json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Unknown method" } }); return; }
      json({ jsonrpc: "2.0", id: body.id, result }); return;
    }
    if (req.url !== "/v1/chat/completions" || req.headers.authorization !== "Bearer " + providerToken) {
      res.writeHead(404).end(); return;
    }
    const offered = (body.tools ?? []).map(t => t.function?.name);
    console.log("Synthetic provider tool names:", offered.join(", "));
    const history = JSON.stringify(body.messages.filter(m => m.role === "tool"));
    const resultIndex = receipts.findIndex(receipt => !history.includes(receipt));
    const searched = items.every(item => history.includes(item));
    const target = searched ? tools[1] : tools[0];
    let action;
    if (resultIndex !== -1) {
      const name = "shadcn__" + target;
      const args = searched ? { id: items[resultIndex] } : { query: "menu" };
      if (offered.includes(name)) action = { name, args };
      else {
        assert.ok(offered.includes("tool_search") && offered.includes("dispatch_action"), "Missing discovery/dispatch controls");
        const found = ["mcp:shadcn:" + target, name].find(id => history.includes(id));
        if (found) action = { name: "dispatch_action", args: { id: found, args } };
        else {
          assert.ok(!discoveries.includes(name), "Exact search did not return " + name);
          discoveries.push(name);
          action = { name: "tool_search", args: { query: name, limit: 3 } };
        }
      }
    }
    const finish = action ? "tool_calls" : "stop";
    const delta = action ? { tool_calls: [{ index: 0, id: "call-" + randomUUID(), type: "function",
      function: { name: action.name, arguments: JSON.stringify(action.args) } }] } : { content: receipts.join(" / ") };
    const meta = { id: "chatcmpl-pilot", created: Math.floor(Date.now()/1000), model: providerModel };
    if (!body.stream) { json({ ...meta, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", ...delta }, finish_reason: finish }] }); return; }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [chunk, reason] of [[{ role: "assistant", ...delta }, null], [{}, finish]]) {
      res.write("data: " + JSON.stringify({ ...meta, object: "chat.completion.chunk", choices: [{ index: 0, delta: chunk, finish_reason: reason }] }) + "\n\n");
    }
    res.end("data: [DONE]\n\n");
  } catch (error) { console.error("Local fixture rejected request:", error.message); res.writeHead(400).end(); }
});

await mkdir(state, { recursive: true });
await new Promise((ok, fail) => local.once("error", fail).listen(0, "127.0.0.1", ok));
const origin = "http://127.0.0.1:" + local.address().port;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(?:path|pathext|systemroot|windir|comspec|temp|tmp|userprofile|appdata|localappdata|programdata|programfiles(?:\(x86\))?|os|processor_architecture)$/i.test(k)));
Object.assign(env, { OPENCLAW_STATE_DIR: state, OPENCLAW_CONFIG_PATH: configPath, OPENCLAW_GATEWAY_BIND: "loopback",
  OPENCLAW_GATEWAY_PORT: String(gatewayPort), OPENCLAW_GATEWAY_TOKEN: gatewayToken, OPENCLAW_NO_RESPAWN: "1",
  OPENCLAW_HEARTBEAT_EVERY: "0m", OPENCLAW_MODEL_PRIMARY: model, OPENCLAW_MODEL_FAST: model, OPENCLAW_MODEL_BALANCED: model,
  OPENCLAW_MODEL_FALLBACK: "", OPENCLAW_MODEL_FAST_FALLBACK: "", OPENCLAW_MODEL_BALANCED_FALLBACK: "",
  SAJTAGENT_TARGET_SITE_URL: origin, SAJTAGENT_SHADCN_MCP_URL: origin + "/api/openclaw/registry-mcp", SAJTAGENT_SHADCN_MCP_TOKEN: registryToken });
const run = async (...args) => (await promisify(execFile)(process.execPath, args, { env, cwd: state, timeout: 90000, windowsHide: true })).stdout;
const headers = { authorization: "Bearer " + gatewayToken, "content-type": "application/json" };
let gateway;
try {
  const version = (await run(cli, "--version")).trim();
  assert.match(version, /\b2026\.10\.34\b/);
  await run(resolve("infra/openclaw/generate-config.mjs"), configPath, state);
  const config = JSON.parse(await readFile(configPath, "utf8"));
  config.gateway.controlUi.enabled = false;
  config.models = { providers: { "pilot-local": { baseUrl: origin + "/v1", apiKey: providerToken, api: "openai-completions",
    models: [{ id: providerModel, name: providerModel, reasoning: false, input: ["text"], contextWindow: 16384, maxTokens: 700 }] } } };
  for (const agent of Object.values(config.agents.entries)) agent.thinkingDefault = "off";
  await writeFile(configPath, JSON.stringify(config));
  await run(cli, "config", "validate");
  const probe = JSON.parse(await run(cli, "mcp", "probe", "shadcn", "--json"));
  assert.deepEqual(probe.diagnostics, []);
  assert.deepEqual([...probe.tools].sort(), tools.map(t => "shadcn__" + t).sort());
  gateway = spawn(process.execPath, [cli, "gateway", "--port", String(gatewayPort), "--bind", "loopback"], { env, cwd: state, windowsHide: true, stdio: "inherit" });
  let ready = false;
  const deadline = Date.now() + 150000;
  while (Date.now() < deadline && gateway.exitCode === null) {
    try { if ((await fetch(gatewayUrl + "/v1/models", {headers, signal: AbortSignal.timeout(2500)})).ok) { ready = true; break; } } catch {}
    await delay(800);
  }
  assert.ok(ready, "gateway failed to become ready");
  const response = await fetch(gatewayUrl + "/v1/chat/completions", { method: "POST", headers,
    body: JSON.stringify({ model: "openclaw/sajtagenten", messages: [{ role: "user", content: "Search the pilot menu registry and read both matching items." }] }),
    signal: AbortSignal.timeout(120000) });
  assert.equal(response.status, 200);
  const text = (await response.json()).choices[0].message.content;
  assert.ok(receipts.every(receipt => text.includes(receipt)));
  assert.deepEqual(calls, [tools[0], tools[1], tools[1]]);
  assert.deepEqual(readIds, items);
  await writeFile(join(temp, "f-pilot-proof.json"), JSON.stringify({ version, gatewayReady: true, tools: probe.tools, discoveries, calls, distinctReads: readIds.length, textReceipt: true }));
  console.log("Pinned CLI, config, discovery, both MCP calls and the returned text passed.");
} finally {
  gateway?.kill();
  local.closeAllConnections();
  local.close();
}
