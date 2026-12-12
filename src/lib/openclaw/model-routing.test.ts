import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decideOpenClawCodeContextMode } from "./chat-context-policy";
import { resolveOpenClawChatModelRoute } from "./chat-model-route";
import {
  ALINA_INIT_ROUTE,
  OPENCLAW_LANE_PRICE_MODELS,
  openClawRouteAllowsFast,
  resetOpenClawModelRoutingFlagWarning,
  resolveAlinaVoiceRoute,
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

describe("openClawRouteAllowsFast (alternativ B, 2026-12-10)", () => {
  const short = { fullCode: false, lookup: false, attachment: false };

  it.each([
    [{ enabled: true, surface: "chat", routingIntent: "greeting" }, true],
    [{ enabled: true, surface: "chat", routingIntent: "general" }, true],
    // A short question in a chat with a version carries the manifest (#2109 F1).
    [{ enabled: true, surface: "chat", routingIntent: "general", codeContextMode: "manifest" }, true],
    // «Förklara», «kod»: the page's code rides along, so the answer reads code (#2112 F1).
    [{ enabled: true, surface: "chat", routingIntent: "general", codeContextMode: "light" }, false],
    [{ enabled: true, surface: "chat", routingIntent: "review" }, false],
    [{ enabled: true, surface: "chat", routingIntent: "general", turnNeed: "review" }, false],
    [{ enabled: true, surface: "chat", routingIntent: "general", turnNeed: "change", canAct: true }, false],
    [{ enabled: true, surface: "chat", routingIntent: "general", turnNeed: "repair" }, false],
    [{ enabled: true, surface: "chat", routingIntent: "general", turnNeed: "code" }, false],
    [{ enabled: true, surface: "chat", routingIntent: "general", turnNeed: "attachment" }, false],
    [{ enabled: true, surface: "chat", routingIntent: "general", debug: true }, false],
    [{ enabled: true, surface: "chat", routingIntent: "complex_build" }, false],
    [{ enabled: true, surface: "chat", routingIntent: "general", codeContextMode: "full" }, false],
    [{ enabled: false, surface: "chat", routingIntent: "greeting" }, false],
  ] as const)("%o → Fast %s", (input, allowed) => {
    expect(openClawRouteAllowsFast(resolveOpenClawModelRoute(input), short)).toBe(allowed);
  });

  it("keeps the whole code and file-content rounds on the standard tier", () => {
    const manifest = resolveOpenClawModelRoute({
      enabled: true, surface: "chat", routingIntent: "general", codeContextMode: "manifest",
    });
    const light = resolveOpenClawModelRoute({ enabled: true, surface: "chat", routingIntent: "general" });
    expect(openClawRouteAllowsFast(manifest, { fullCode: true, lookup: false, attachment: false })).toBe(false);
    expect(openClawRouteAllowsFast(light, { fullCode: false, lookup: true, attachment: false })).toBe(false);
  });

  // #2112 F2: without powers an order is `change` before `attachment`, so the
  // route stays light; the attachment alone keeps the tier at standard.
  it("keeps a turn with an attachment on the standard tier on any lane", () => {
    const order = resolveOpenClawChatModelRoute({
      enabled: true, guest: false, messages: [{ role: "user", content: "Lägg bilden i hero" }],
      buildConsent: true, hasAttachment: true, canAct: false,
    });
    expect(order.lane).not.toBe("strong");
    expect(openClawRouteAllowsFast(order, { fullCode: false, lookup: false, attachment: true })).toBe(false);
  });

  it("never allows Fast on Alina's own profile", () => {
    expect(openClawRouteAllowsFast(ALINA_INIT_ROUTE, short)).toBe(false);
  });

  // The reviewer's probe on #2109: builder-chat turns in a chat with a version.
  it.each([
    ["Tack!", true],
    ["Vad kostar en egen domän?", true],
    ["Var ligger kontaktsidan?", true],
    ["Granska koden mot standarden", false],
    ["Läs koden och säg vad som är fel", false],
  ])("a turn in a chat with a version: %s → Fast %s", (content, allowed) => {
    const messages = [{ role: "user" as const, content }];
    const codeContextMode = decideOpenClawCodeContextMode({
      messages, page: "builder", chatId: "chat_1", navigate: true,
    });
    const route = resolveOpenClawChatModelRoute({
      enabled: true, guest: false, messages, codeContextMode,
    });
    expect(openClawRouteAllowsFast(route, short)).toBe(allowed);
  });
});

// Ägarbeslut 2026-12-12: röstspåret på dyr modell bara för tunga frågor om
// problem och kod; vardagligt tal går snabbt. Samma klassning som textchatten.
describe("resolveAlinaVoiceRoute (röstspåret, 2026-12-12)", () => {
  const short = { fullCode: false, lookup: false, attachment: false };
  const voiceRoute = (content: string, options: { enabled?: boolean; chatId?: string; canAct?: boolean } = {}) => {
    const messages = [{ role: "user" as const, content }];
    const codeContextMode = decideOpenClawCodeContextMode({
      messages, page: "builder", chatId: options.chatId ?? "chat_1", navigate: true,
    });
    const chatRoute = resolveOpenClawChatModelRoute({
      enabled: options.enabled ?? true, guest: false, messages, codeContextMode, canAct: options.canAct,
    });
    return resolveAlinaVoiceRoute(chatRoute, short);
  };

  it.each([
    ["Hej!", "fast", "sajtagenten-fast"],
    ["Tack, vad bra!", "fast", "sajtagenten-fast"],
    ["Okej, låter bra", "fast", "sajtagenten-fast"],
    ["Vad kostar en egen domän?", "fast", "sajtagenten-fast"],
    ["Sidan kraschar när jag öppnar menyn, varför?", "strong", "alina-init"],
    ["Felsök kontaktformuläret", "strong", "alina-init"],
    ["Läs koden och säg vad som är fel", "strong", "alina-init"],
    ["```tsx\nexport default function Page() {}\n```", "strong", "alina-init"],
  ])("«%s» → %s (%s)", (content, lane, agentId) => {
    expect(voiceRoute(content)).toMatchObject({ lane, agentId });
  });

  it("sends a change order to alina-init when an edit power is on", () => {
    expect(voiceRoute("Byt rubriken till Välkommen", { canAct: true }).agentId).toBe("alina-init");
  });

  it("keeps a turn with code, a lookup or an attachment on the balanced lane", () => {
    const messages = [{ role: "user" as const, content: "Vad kostar en egen domän?" }];
    const chatRoute = resolveOpenClawChatModelRoute({
      enabled: true, guest: false, messages, codeContextMode: "manifest",
    });
    expect(chatRoute.lane).toBe("balanced");
    for (const turn of [
      { ...short, fullCode: true },
      { ...short, lookup: true },
      { ...short, attachment: true },
    ]) {
      expect(resolveAlinaVoiceRoute(chatRoute, turn)).toMatchObject({ lane: "balanced", agentId: "sajtagenten-balanced" });
    }
  });

  it("keeps every voice turn on alina-init while routing is off, as before", () => {
    expect(voiceRoute("Hej!", { enabled: false })).toMatchObject({ lane: "strong", agentId: "alina-init" });
    expect(voiceRoute("Tack!", { enabled: false })).toEqual({ ...ALINA_INIT_ROUTE, reason: "routing_disabled" });
  });

  it("names the rule in the strong route's reason", () => {
    expect(voiceRoute("Felsök kontaktformuläret").reason).toBe("review");
    expect(voiceRoute("Tack, vad bra!").reason).toBe("voice_short_turn");
  });
});
