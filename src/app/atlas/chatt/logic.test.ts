// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createInitialVersion } from "@/app/demo/_lib/mock-data";
import { simulateTurn } from "./logic";

function draft() {
  return {
    site: createInitialVersion("Bygg en webbplats åt Kafé Linnea i Göteborg.", "amber", 0),
    mode: "auto",
    history: [],
    agentCanBuild: true,
    builderAwaitingReply: false,
  } as const;
}

describe("Atlas provchatt", () => {
  it("besvarar en fråga utan beställning eller ny skissversion", () => {
    const result = simulateTurn({ ...draft(), text: "Vad tycker du om huvudrubriken?" });
    expect(result.kind).toBe("agent");
    expect(result.order).toBeUndefined();
    expect(result.next).toBeUndefined();
  });

  it("ber om förtydligande när ett svar kan gälla både byggmotorn och agentens förslag", () => {
    const input = draft();
    const { advice } = simulateTurn({ ...input, text: "Föreslå två ändringar för sajten." });
    expect(advice).toBeDefined();
    const result = simulateTurn({
      ...input,
      text: "Ja, gör det.",
      builderAwaitingReply: true,
      history: advice ? [advice] : [],
    });
    expect(result.kind).toBe("clarify");
    expect(result.routing.clarifyBuilderOrProposal).toBe(true);
    expect(result.order).toBeUndefined();
    expect(result.next).toBeUndefined();
  });

  it("registrerar ett byggsvar som svar utan att tillämpa det som ändring", () => {
    const result = simulateTurn({ ...draft(), text: "Alternativ B", builderAwaitingReply: true });
    expect(result.routing).toEqual({ route: "build", answersBuilder: true });
    expect(result.builderReply).toEqual({ text: "Alternativ B", baseVersion: "v1" });
    expect(result.order).toBeUndefined();
    expect(result.next).toBeUndefined();
  });

  it("ber om underlag för första bygget även efter bara en hälsning", () => {
    const result = simulateTurn({
      ...draft(), site: null, text: "Bygg den", history: [
        { id: "1", role: "user", content: "Hej", timestamp: 0 },
        { id: "2", role: "assistant", content: "Hej!", timestamp: 1 },
      ],
    });
    expect(result.kind).toBe("clarify");
    expect(result.next).toBeUndefined();
    expect(result.order).toBeUndefined();
  });

  it("skickar ett aktuellt, valt råd som kundens order när agentens mandat är av", () => {
    const input = { ...draft(), agentCanBuild: false };
    const { advice } = simulateTurn({ ...input, text: "Föreslå två ändringar för sajten." });
    const history = advice ? [advice] : [];
    const result = simulateTurn({ ...input, history, text: "Gör punkt 1." });
    expect(result).toMatchObject({
      kind: "build", routing: { route: "build" },
      next: { parentId: input.site.id, content: { hero: { title: "En plats för kvarteret" } } },
      order: { details: { basversion: input.site.id, kundtext: "Gör punkt 1." } },
    });
    expect(result.order?.details).not.toHaveProperty("sajtagentOrder");
    const stale = simulateTurn({ ...input, history, site: result.next!, text: "Gör punkt 2." });
    expect(stale.kind).toBe("clarify");
    expect(stale.next).toBeUndefined();
    const askOnly = simulateTurn({ ...input, history, mode: "agent", text: "Gör punkt 1." });
    expect(askOnly.order).toBeUndefined();
    expect(askOnly.next).toBeUndefined();
  });

  it("binder en snabbändring till skissens bas och uppdaterar bara beställt fält", () => {
    const input = draft();
    const text = "Byt knapptexten till ”Vår meny”.";
    const result = simulateTurn({ ...input, text });
    expect(result.kind).toBe("quick");
    expect(result.order?.details).toMatchObject({
      basversion: input.site.id,
      simuleradÅtgärd: {
        type: "apply_quick_edit",
        ops: [{ kind: "replace_text", path: "app/page.tsx", find: input.site.content.hero.cta, replace: "Vår meny" }],
      },
    });
    expect(result.next?.parentId).toBe(input.site.id);
    expect(result.next?.changed).toEqual(["hero"]);
    expect(result.next?.content).toEqual({
      ...input.site.content,
      hero: { ...input.site.content.hero, cta: "Vår meny" },
    });
  });

  it.each(["Byt domän till kafelinnea.se.", "Lägg till ett bildgalleri."])("visar ordern utan att skapa en skissversion: %s", (text) => {
    const result = simulateTurn({ ...draft(), text });
    expect(result.kind).toBe("build");
    expect(result.order?.instruction).toBe(text);
    expect(result.reply).toContain("Ingen skissändring simulerades");
    expect(result.next).toBeUndefined();
  });

  it("ritar om skissen när ordern begär en mörk palett och bokning", () => {
    const input = draft();
    const result = simulateTurn({ ...input, text: "Gör sajten mörk och lägg till bokning." });
    expect(result.kind).toBe("build");
    expect(result.next).toMatchObject({ parentId: input.site.id, theme: "night", content: { booking: true } });
    expect(result.next?.content.offers).toEqual(input.site.content.offers);
  });
});
