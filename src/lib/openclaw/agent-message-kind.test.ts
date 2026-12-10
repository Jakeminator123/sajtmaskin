import { describe, expect, it } from "vitest";
import { classifyAgentMessage, describeInternalAgentTurn, hasOpenClawLookupSinceCustomerTurn } from "./agent-message-kind";

describe("classifyAgentMessage", () => {
  it("litar på ett uttryckligt kind-fält", () => {
    expect(classifyAgentMessage({ role: "user", content: "hej", kind: "internal" })).toBe(
      "internal",
    );
    expect(
      classifyAgentMessage({ role: "user", content: "[Automatisk väckning] x", kind: "chat" }),
    ).toBe("chat");
  });

  it("känner igen interna prefix på persisterade user-rader utan kind", () => {
    expect(
      classifyAgentMessage({ role: "user", content: "[Automatisk fortsättning] Builderturen är klar." }),
    ).toBe("internal");
    expect(classifyAgentMessage({ role: "user", content: "  [Byggresultat] status ready" })).toBe(
      "internal",
    );
  });

  it("behandlar vanliga meddelanden och assistentsvar som samtal", () => {
    expect(classifyAgentMessage({ role: "user", content: "Vad tycker du?" })).toBe("chat");
    expect(
      classifyAgentMessage({ role: "assistant", content: "[Automatisk väckning] citat" }),
    ).toBe("chat");
  });
});

describe("describeInternalAgentTurn", () => {
  it("ger en svensk statusrad per prefix och en fallback", () => {
    expect(describeInternalAgentTurn("[Automatisk fortsättning] …")).toBe(
      "Alina läser byggresultatet",
    );
    expect(describeInternalAgentTurn("[Automatisk väckning] …")).toBe(
      "Alina förbereder nästa steg",
    );
    expect(describeInternalAgentTurn("[Byggresultat] …")).toBe(
      "Alina tittar på den nya versionen",
    );
    expect(describeInternalAgentTurn("något annat")).toBe("Alina arbetar vidare");
  });

  it("visar Alinas sidbild som en statusrad och räknar den som ett uppslag i rundan", () => {
    const turn = { role: "user" as const, content: "[Sidbild] Alina bad att få se /om-oss (dator)." };
    expect(classifyAgentMessage(turn)).toBe("internal");
    expect(describeInternalAgentTurn(turn.content)).toBe("Alina tittar på sidan");
    expect(hasOpenClawLookupSinceCustomerTurn([{ role: "user", content: "Hur ser kontaktsidan ut?" }, turn])).toBe(true);
  });
});

describe("hasOpenClawLookupSinceCustomerTurn (#2112 F3)", () => {
  const ask = { role: "user", content: "Var ligger kontaktsidan?" };
  const answer = { role: "assistant", content: "Jag läser filen." };
  it.each([
    ["no lookup", [ask], false],
    ["file contents last", [ask, answer, { role: "user", content: "[Filinnehåll]\napp/page.tsx" }], true],
    // A read round, then Alina's own next step: the round still carries the file.
    ["a lookup before Alina's latest reply", [ask, answer, { role: "user", content: "[Webbsökning]\nträffar" }, answer], true],
    ["a lookup from an earlier customer turn", [
      { role: "user", content: "[Registerträffar]\nkort" }, answer, ask,
    ], false],
  ] as const)("%s", (_label, messages, expected) => {
    expect(hasOpenClawLookupSinceCustomerTurn(messages)).toBe(expected);
  });
});
