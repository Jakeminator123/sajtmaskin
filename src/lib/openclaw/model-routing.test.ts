import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALINA_INIT_ROUTE,
  OPENCLAW_LANE_PRICE_MODELS,
  openClawRouteAllowsFast,
  resetOpenClawModelRoutingFlagWarning,
  resolveOpenClawModelRoute,
  resolveOpenClawModelRoutingFlag,
} from "./model-routing";

describe("resolveOpenClawModelRoute", () => {
  it.each([
    [{ enabled: true, surface: "did", routingIntent: "complex_build" }, "strong"],
    [{ enabled: true, surface: "chat", routingIntent: "explanation", canAct: true }, "fast"],
    [{ enabled: true, surface: "chat", routingIntent: "explanation", canAct: true, codeContextMode: "manifest" }, "balanced"],
    [{ enabled: true, surface: "chat", routingIntent: "greeting", canAct: true, debug: true }, "fast"],
    [{ enabled: true, surface: "did", routingIntent: "greeting", codeContextMode: "manifest" }, "fast"],
    [{ enabled: false, surface: "chat", routingIntent: "greeting" }, "strong"],
    [{ enabled: true, surface: "tips", routingIntent: "general" }, "fast"],
    [{ enabled: true, surface: "chat", routingIntent: "general" }, "fast"],
    [
      {
        enabled: true,
        surface: "chat",
        routingIntent: "general",
        codeContextMode: "manifest",
      },
      "balanced",
    ],
    [
      {
        enabled: true,
        surface: "did",
        routingIntent: "general",
        codeContextMode: "light",
      },
      "balanced",
    ],
    [{ enabled: true, surface: "chat", routingIntent: "review" }, "strong"],
    // H23: powers alone no longer pick the strong lane; a change order does.
    [{ enabled: true, surface: "chat", routingIntent: "general", canAct: true, codeContextMode: "manifest" }, "balanced"],
    [{ enabled: true, surface: "chat", routingIntent: "general", canAct: true, turnNeed: "change" }, "strong"],
    [{ enabled: true, surface: "chat", routingIntent: "general", canAct: false, turnNeed: "change" }, "fast"],
    [{ enabled: true, surface: "chat", routingIntent: "general", turnNeed: "repair" }, "strong"],
    [{ enabled: true, surface: "chat", routingIntent: "general", turnNeed: "review" }, "strong"],
    [{ enabled: true, surface: "chat", routingIntent: "general", turnNeed: "code" }, "strong"],
    [{ enabled: true, surface: "chat", routingIntent: "general", turnNeed: "attachment" }, "strong"],
    [{ enabled: true, surface: "chat", routingIntent: "general", codeContextMode: "full" }, "strong"],
    [
      {
        enabled: true,
        surface: "chat",
        routingIntent: "general",
        debug: true,
      },
      "strong",
    ],
    [{ enabled: false, surface: "tips", routingIntent: "general" }, "strong"],
  ] as const)("routes %o to %s", (input, expected) => {
    expect(resolveOpenClawModelRoute(input).lane).toBe(expected);
  });
});

describe("resolveOpenClawModelRoutingFlag (H23)", () => {
  afterEach(() => resetOpenClawModelRoutingFlagWarning());

  it.each([
    ["true", true], ["TRUE", true], ["1", true], ["on", true], [" Yes ", true],
    ["false", false], ["0", false], ["OFF", false], ["no", false], [undefined, false], ["", false],
  ] as const)("reads %j as %s without warning", (raw, expected) => {
    const warn = vi.fn();
    expect(resolveOpenClawModelRoutingFlag(raw, warn)).toBe(expected);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps an unknown value off and warns once, without the value", () => {
    const warn = vi.fn();
    expect(resolveOpenClawModelRoutingFlag("enabeld", warn)).toBe(false);
    expect(resolveOpenClawModelRoutingFlag("enabeld", warn)).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain("OPENCLAW_MODEL_ROUTING_ENABLED");
    expect(warn.mock.calls[0][0]).not.toContain("enabeld");
  });
});

describe("OPENCLAW_LANE_PRICE_MODELS (H23)", () => {
  it("matches the gateway's default model per lane", () => {
    const config = readFileSync(join(process.cwd(), "infra", "openclaw", "generate-config.mjs"), "utf8");
    const primary = (key: string) =>
      new RegExp(`"${key}",\\s*"openai/([^"]+)"`).exec(config)?.[1];
    expect(OPENCLAW_LANE_PRICE_MODELS).toEqual({
      strong: primary("OPENCLAW_MODEL_PRIMARY"),
      balanced: primary("OPENCLAW_MODEL_BALANCED"),
      fast: primary("OPENCLAW_MODEL_FAST"),
    });
  });
});

describe("openClawRouteAllowsFast (Fast bara för korta svar, 2026-12-10)", () => {
  it.each([
    [{ enabled: true, surface: "chat", routingIntent: "greeting" }, true],
    [{ enabled: true, surface: "chat", routingIntent: "general" }, true],
    [{ enabled: true, surface: "chat", routingIntent: "general", codeContextMode: "manifest" }, false],
    [{ enabled: true, surface: "chat", routingIntent: "review" }, false],
    [{ enabled: true, surface: "chat", routingIntent: "general", turnNeed: "change", canAct: true }, false],
    [{ enabled: true, surface: "chat", routingIntent: "general", codeContextMode: "full" }, false],
    [{ enabled: false, surface: "chat", routingIntent: "greeting" }, false],
  ] as const)("%o → Fast %s", (input, allowed) => {
    expect(openClawRouteAllowsFast(resolveOpenClawModelRoute(input))).toBe(allowed);
  });

  it("never allows Fast on Alina's own profile", () => {
    expect(openClawRouteAllowsFast(ALINA_INIT_ROUTE)).toBe(false);
  });
});
