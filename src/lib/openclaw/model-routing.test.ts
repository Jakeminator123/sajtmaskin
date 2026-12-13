import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decideOpenClawCodeContextMode } from "./chat-context-policy";
import {
  ALINA_VOICE_SMALL_TALK_MAX_WORDS,
  alinaAskedBeforeLatestCustomerTurn,
  resolveAlinaVoiceChatRoute,
  resolveOpenClawChatModelRoute,
} from "./chat-model-route";
import {
  ALINA_INIT_ROUTE,
  OPENCLAW_LANE_PRICE_MODELS,
  openClawRouteAllowsFast,
  resetOpenClawModelRoutingFlagWarning,
  openClawLaneRank,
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

// Ägarbeslut 2026-12-12: röstspåret på dyr modell för frågor om problem och
// kod; vardagligt tal går snabbt. Fraserna är granskningens klassningsprov på
// #2220, i en chatt med version (bara filmanifestet).
describe("resolveAlinaVoiceChatRoute (röstspåret, 2026-12-12)", () => {
  const short = { fullCode: false, lookup: false, attachment: false };
  // Granskningen av #2220 på a86f255b3: Alina har just ställt en fråga.
  const ASKED = [
    { role: "user" as const, content: "Kan rubriken vara större?" },
    { role: "assistant" as const, content: "Jag kan göra rubriken större i en ny version. Ska jag lägga upp det som ett förslag?" },
  ];
  const turn = (
    content: string,
    options: { enabled?: boolean; canAct?: boolean; guest?: boolean; hasOpenFindings?: boolean; asked?: boolean } = {},
  ) => {
    const messages = [...(options.asked ? ASKED : []), { role: "user" as const, content }];
    const codeContextMode = decideOpenClawCodeContextMode({
      messages, page: "builder", chatId: "chat_1", navigate: true,
    });
    const input = {
      enabled: options.enabled ?? true, guest: options.guest ?? false, messages, codeContextMode, canAct: options.canAct,
    };
    return {
      text: resolveOpenClawChatModelRoute(input),
      voice: resolveAlinaVoiceChatRoute({ ...input, load: short, hasOpenFindings: options.hasOpenFindings }),
    };
  };

  const PROBLEMS = [
    "Varför kraschar sidan?",
    "Varför är sidan tom?",
    "Sidan är helt vit",
    "Det blir fel när jag klickar på knappen",
    "Jag får ett felmeddelande",
    "Formuläret skickar ingenting",
    "Knappen gör ingenting",
    "Menyn hänger sig",
    "Bilden saknas på startsidan",
    "Varför ser mobilversionen konstig ut?",
    "Kan du fixa det?",
    "Kan du laga det?",
    "Laga felet",
    "Rätta felet i sidfoten",
    "Vad är problemet?",
    "Det funkar inte",
    "Det fungerar inte längre",
    "Bygget misslyckades",
    "Vad betyder TypeError: cannot read properties of undefined?",
    "Varför får jag 404?",
    "Hur fixar jag buggen?",
  ];
  // Positiv-listan: hälsning, tack, medhåll, beröm. Det enda tillåtna
  // undantaget från invarianten nedan.
  const SMALL_TALK = [
    "Hej!", "Hej Alina!", "Hur mår du?", "God morgon", "Tack!", "Tack, vad bra!", "Okej", "Okej, låter bra",
    "Snyggt!", "Bra jobbat", "Toppen", "Perfekt, tack så mycket", "Thanks, looks great",
  ];
  // Granskningens deltaprov: korta påståenden och bekräftelser som startar något.
  const STATEMENTS = [
    "Loggan är borta", "Inget händer", "Kontaktformuläret är borta", "Länken går ingenstans",
    "Knappen är osynlig", "Den ligger snett", "Nej, det blev inte rätt", "Hmm, det stämmer inte",
    "Sidan är långsam", "Det ser inte bra ut", "Jag ser inget", "Bilden är suddig",
  ];
  const CONFIRMATIONS = ["Ja, kör", "Gör det", "Kör på", "Ja tack, bygg det"];
  const OTHER = [
    "Byt rubriken till Välkommen",
    "Gör bakgrunden blå",
    "Lägg till en kontaktsida",
    "Vad tycker du om färgerna?",
    "Vad kostar en egen domän?",
    "Kan du berätta lite mer om hur jag får fler kunder att hitta till min nya sajt via sökmotorer",
  ];

  it.each(PROBLEMS.flatMap((content) => [[content, false], [content, true]] as const))(
    "a problem question goes to alina-init: «%s» (powers %s)",
    (content, canAct) => {
      expect(turn(content, { canAct }).voice).toMatchObject({ lane: "strong", agentId: "alina-init" });
    },
  );

  it.each(SMALL_TALK)("small talk goes fast: «%s»", (content) => {
    expect(turn(content).voice).toMatchObject({ lane: "fast", agentId: "sajtagenten-fast" });
  });

  it.each(SMALL_TALK)("small talk goes fast with open findings too: «%s»", (content) => {
    expect(turn(content, { hasOpenFindings: true }).voice.agentId).toBe("sajtagenten-fast");
  });

  // Invariant: utom positiv-listan hamnar rösten aldrig lägre än textchatten,
  // och aldrig på snabbspåret. Med och utan befogenhet och med öppna fynd.
  const VARIANTS = [
    ["plain", {}],
    ["powers", { canAct: true }],
    ["open findings", { hasOpenFindings: true }],
  ] as const;
  it.each([...PROBLEMS, ...OTHER, ...STATEMENTS, ...CONFIRMATIONS].flatMap((content) =>
    VARIANTS.map(([label, options]) => [content, label, options] as const)))(
    "never below the text chat's lane: «%s» (%s)",
    (content, _label, options) => {
      const { text, voice } = turn(content, options);
      expect(openClawLaneRank(voice.lane)).toBeGreaterThanOrEqual(openClawLaneRank(text.lane));
      expect(voice.lane).not.toBe("fast");
    },
  );

  // Ett ja på Alinas fråga är en bekräftelse, inte småprat: textchattens spår.
  const YES_ANSWERS = ["Japp", "Absolut", "Visst", "Självklart", "Precis", "Okej", "Ok", "Perfekt", "Sure", "Alright"];
  it.each(YES_ANSWERS.flatMap((content) => [[content, false], [content, true]] as const))(
    "a yes to Alina's question is not small talk: «%s» (powers %s)",
    (content, canAct) => {
      const { text, voice } = turn(content, { canAct, asked: true });
      expect(voice.lane).not.toBe("fast");
      expect(openClawLaneRank(voice.lane)).toBeGreaterThanOrEqual(openClawLaneRank(text.lane));
    },
  );

  it.each(["Okej", "Perfekt"])("«%s» without a question before it is small talk", (content) => {
    expect(turn(content).voice.agentId).toBe("sajtagenten-fast");
  });

  it.each(["Hej!", "Tack!", "Tack så mycket"])("greeting and thanks stay fast after Alina's question: «%s»", (content) => {
    expect(turn(content, { asked: true }).voice.agentId).toBe("sajtagenten-fast");
  });

  it("reads Alina's question from the history, also before her spoken summary", () => {
    const user = (content: string) => ({ role: "user" as const, content });
    const alina = (content: string) => ({ role: "assistant" as const, content });
    expect(alinaAskedBeforeLatestCustomerTurn([alina("Ska jag göra det?"), user("Japp")])).toBe(true);
    expect(alinaAskedBeforeLatestCustomerTurn([alina("Klart. Vill du se den?\n\n[ALINA-TAL]\nDen är klar."), user("Japp")])).toBe(true);
    expect(alinaAskedBeforeLatestCustomerTurn([alina("Rubriken är nu större."), user("Japp")])).toBe(false);
    expect(alinaAskedBeforeLatestCustomerTurn([user("Japp")])).toBe(false);
    // An explicit signal wins over the history.
    const messages = [...ASKED, user("Japp")];
    const input = { enabled: true, guest: false, messages, codeContextMode: "manifest" as const, load: short };
    expect(resolveAlinaVoiceChatRoute(input).agentId).not.toBe("sajtagenten-fast");
    expect(resolveAlinaVoiceChatRoute({ ...input, afterAlinaQuestion: false }).agentId).toBe("sajtagenten-fast");
  });

  // SM-186: a question followed by a statement, an action block or an emoji in
  // Alina's last paragraph is still her question.
  const ALINA_ASKED = [
    "Vill du att jag lägger till den? Säg bara till.",
    "Ska jag byta färg på knappen? 😊",
    "Vill du se den?\n\n🙂",
    "Ska jag lägga in bilden?\n<openclaw-action>{\"type\":\"noop\"}</openclaw-action>",
    "Vill du ha en mörkare ton? Jag kan också göra den ljusare.\n\n[ALINA-TAL]\nJag kan ändra tonen.",
  ];
  const ALINA_TOLD = [
    "Rubriken är nu större. 😊",
    "Vad tycker du om färgerna?\n\nJag har gjort rubriken större.",
    "Klart.\n<openclaw-action>{\"type\":\"noop\"}</openclaw-action>",
    // A question mark inside the action block's payload is not Alina's question.
    "Klart.\n<openclaw-action>{\"type\":\"start_build\",\"prompt\":\"Vill du?\"}</openclaw-action>",
  ];
  it.each(ALINA_ASKED)("reads Alina's question in her last paragraph: %j", (content) => {
    const messages = [{ role: "assistant" as const, content }, { role: "user" as const, content: "Okej" }];
    expect(alinaAskedBeforeLatestCustomerTurn(messages)).toBe(true);
    const input = { enabled: true, guest: false, messages, codeContextMode: "manifest" as const, load: short };
    expect(resolveAlinaVoiceChatRoute(input).agentId).not.toBe("sajtagenten-fast");
  });
  it.each(ALINA_TOLD)("a statement last is no question: %j", (content) => {
    const messages = [{ role: "assistant" as const, content }, { role: "user" as const, content: "Okej" }];
    expect(alinaAskedBeforeLatestCustomerTurn(messages)).toBe(false);
  });

  it.each(STATEMENTS)("a short complaint with open findings goes to alina-init: «%s»", (content) => {
    expect(turn(content, { hasOpenFindings: true }).voice).toMatchObject({ agentId: "alina-init", reason: "voice_problem" });
  });

  it("keeps a long question without a problem word off the fast lane, also in a chat without a version", () => {
    const content = OTHER.at(-1)!;
    const messages = [{ role: "user" as const, content }];
    const input = { enabled: true, guest: false, messages, codeContextMode: "none" as const };
    expect(resolveOpenClawChatModelRoute(input).lane).toBe("fast");
    expect(resolveAlinaVoiceChatRoute({ ...input, load: short })).toMatchObject({ lane: "balanced", reason: "voice_not_small_talk" });
  });

  it("sends a change order to alina-init when an edit power is on", () => {
    expect(turn("Byt rubriken till Välkommen", { canAct: true }).voice.agentId).toBe("alina-init");
  });

  it("sends a non-small-talk turn to alina-init when the version has open findings", () => {
    expect(turn("Vad tycker du om färgerna?", { hasOpenFindings: true }).voice).toMatchObject({
      agentId: "alina-init", reason: "voice_problem",
    });
    expect(turn("Tack, vad bra!", { hasOpenFindings: true }).voice.agentId).toBe("sajtagenten-fast");
  });

  it("keeps small talk with code, a lookup or an attachment off the fast lane", () => {
    const messages = [{ role: "user" as const, content: "Tack, vad bra!" }];
    const input = { enabled: true, guest: false, messages, codeContextMode: "manifest" as const };
    for (const load of [{ ...short, fullCode: true }, { ...short, lookup: true }, { ...short, attachment: true }]) {
      expect(resolveAlinaVoiceChatRoute({ ...input, load })).toMatchObject({ lane: "balanced", agentId: "sajtagenten-balanced" });
    }
  });

  it("keeps every voice turn on alina-init while routing is off, signed out too", () => {
    expect(turn("Hej!", { enabled: false }).voice).toEqual({ ...ALINA_INIT_ROUTE, reason: "routing_disabled" });
    expect(turn("Hej!", { enabled: false, guest: true }).voice).toEqual({ ...ALINA_INIT_ROUTE, reason: "routing_disabled" });
  });

  it("names the rule in the reason", () => {
    expect(turn("Felsök kontaktformuläret").voice.reason).toBe("review");
    expect(turn("Varför är sidan tom?").voice.reason).toBe("voice_problem");
    expect(turn("Tack, vad bra!").voice.reason).toBe("voice_small_talk");
  });

  it("caps small talk at the word limit", () => {
    const long = Array.from({ length: ALINA_VOICE_SMALL_TALK_MAX_WORDS + 1 }, () => "bra").join(" ");
    expect(turn(long).voice.lane).not.toBe("fast");
  });
});
