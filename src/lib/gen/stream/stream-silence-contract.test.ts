import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ENGINE_ROUTE_BUDGET_SECONDS, STREAM_RESPONSE_TIMEOUT_MS, STREAM_SILENCE_TIMEOUT_MS } from "@/lib/gen/defaults";
import { BUILDER_STREAM_PING_INTERVAL_MS } from "./builder-stream-contract";

const manifest = JSON.parse(
  readFileSync(join(__dirname, "..", "..", "..", "..", "config/ai_models/manifest.json"), "utf8"),
) as { routeTimeouts: { streamSafetyTimeoutMs: { default: number; min: number } } };

describe("the client's silence window against the server's pings", () => {
  it("gives up a dead stream within about a minute, after at least three missed pings", () => {
    expect(STREAM_SILENCE_TIMEOUT_MS).toBeGreaterThanOrEqual(3 * BUILDER_STREAM_PING_INTERVAL_MS);
    expect(STREAM_SILENCE_TIMEOUT_MS).toBeLessThanOrEqual(4 * BUILDER_STREAM_PING_INTERVAL_MS);
    expect(manifest.routeTimeouts.streamSafetyTimeoutMs.default).toBe(STREAM_SILENCE_TIMEOUT_MS);
  });

  it("never lets the backoffice set a window that one late ping could trip", () => {
    expect(manifest.routeTimeouts.streamSafetyTimeoutMs.min).toBeGreaterThanOrEqual(2 * BUILDER_STREAM_PING_INTERVAL_MS);
  });

  it("waits for the first byte inside the route's own budget", () => {
    expect(STREAM_RESPONSE_TIMEOUT_MS).toBeLessThan(ENGINE_ROUTE_BUDGET_SECONDS * 1000);
    expect(STREAM_RESPONSE_TIMEOUT_MS).toBeGreaterThan(STREAM_SILENCE_TIMEOUT_MS);
  });
});
