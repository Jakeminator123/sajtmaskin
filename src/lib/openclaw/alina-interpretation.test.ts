import { describe, expect, it, vi } from "vitest";
import type { InterpretationMode } from "@/lib/ai-models/load-manifest";
import {
  alinaContextModelWithoutWords,
  isWordSearchOnlyReadTask,
  logAlinaContextModelShadow,
  shouldRunAlinaLookupShortcut,
  type AlinaTurnSignals,
} from "./alina-interpretation";
import { decideOpenClawCodeContextMode, decideOpenClawCodeContextModeWithoutWords } from "./chat-context-policy";
import { decideOpenClawTurnNeed, decideOpenClawTurnNeedFromSignals } from "./chat-model-route";
import { OPENCLAW_GUEST_ROUTE } from "./model-routing";

const inMode = (mode: InterpretationMode) => () => mode;

describe("alinaTools: the customer's lookup shortcuts (PR-10, rad 56 och 58)", () => {
  it("runs the shortcut in keyword without asking whether Alina has the tool", async () => {
    const hasTool = vi.fn(() => true);
    const log = vi.fn();
    await expect(shouldRunAlinaLookupShortcut("search_web", hasTool, { mode: inMode("keyword"), log })).resolves.toBe(true);
    expect(hasTool).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("runs the shortcut in shadow and logs that it went before Alina's own choice", async () => {
    const log = vi.fn();
    await expect(shouldRunAlinaLookupShortcut("search_web", () => true, { mode: inMode("shadow"), log })).resolves.toBe(true);
    expect(log).toHaveBeenCalledWith("[interpretation] diff", {
      point: "alinaTools",
      source: "agent",
      keywordOnly: ["search_web"],
      interpretationOnly: [],
      agreed: [],
      same: false,
      dropped: [],
    });
  });

  it("logs agreement in shadow where Alina lacks the tool, since the shortcut would stay", async () => {
    const log = vi.fn();
    await shouldRunAlinaLookupShortcut("check_domain", async () => false, { mode: inMode("shadow"), log });
    expect(log).toHaveBeenCalledWith("[interpretation] diff", expect.objectContaining({ agreed: ["check_domain"], same: true }));
  });

  it.each([
    [true, false],
    [false, true],
  ])("in interpretation, Alina having the tool (%s) decides whether the shortcut runs (%s)", async (hasTool, runs) => {
    const log = vi.fn();
    await expect(shouldRunAlinaLookupShortcut("check_domain", () => hasTool, { mode: inMode("interpretation"), log })).resolves.toBe(runs);
    expect(log).not.toHaveBeenCalled();
  });

  it("keeps the shortcut when the ownership lookup fails", async () => {
    await expect(shouldRunAlinaLookupShortcut("search_web", async () => {
      throw new Error("db down");
    }, { mode: inMode("interpretation") })).resolves.toBe(true);
  });

  it("hands only a read task that is nothing but the word search to Alina", () => {
    expect(isWordSearchOnlyReadTask({ search: true })).toBe(true);
    expect(isWordSearchOnlyReadTask({ search: true, attachmentIds: [] })).toBe(true);
    // The read task answers these turns and only searches when `search` is set.
    expect(isWordSearchOnlyReadTask({ search: true, attachmentIds: [7] })).toBe(false);
    expect(isWordSearchOnlyReadTask({ search: true, source: { url: "https://example.org", passage: "x" } })).toBe(false);
    expect(isWordSearchOnlyReadTask({ search: true, reviewCurrentSite: true })).toBe(false);
    expect(isWordSearchOnlyReadTask({ search: false })).toBe(false);
    expect(isWordSearchOnlyReadTask({ attachmentIds: [1] })).toBe(false);
    expect(isWordSearchOnlyReadTask(null)).toBe(false);
    expect(isWordSearchOnlyReadTask("search")).toBe(false);
  });
});

const owned: AlinaTurnSignals = {
  messages: [{ role: "user", content: "Läs koden och granska allt, den kraschar" }],
  context: { page: "builder", chatId: "chat-1" },
  debug: false,
  contextDebug: false,
  edit: false,
  navigate: true,
  guest: false,
  routingEnabled: true,
  canAct: false,
  armedAutonomy: false,
  buildConsent: false,
  repairOnly: false,
  hasAttachment: false,
  hasOpenFindings: false,
  reviewBlock: false,
};

describe("alinaContextModel without words (PR-10, rad 60, 61 och 63)", () => {
  it("reads no words: the code context depends on the chat, not on what the customer wrote", () => {
    const base = { page: "builder", chatId: "chat-1", navigate: true } as const;
    expect(decideOpenClawCodeContextModeWithoutWords({ ...base, hasCustomerText: true })).toBe("manifest");
    expect(decideOpenClawCodeContextMode({ ...base, messages: [{ role: "user", content: "läs koden" }] })).toBe("full");
    expect(decideOpenClawCodeContextModeWithoutWords({ ...base, hasCustomerText: false })).toBe("none");
    expect(decideOpenClawCodeContextModeWithoutWords({ page: "builder", currentCode: "x", edit: true, hasCustomerText: true })).toBe("light");
    expect(decideOpenClawCodeContextModeWithoutWords({ page: "builder", currentCode: "x", hasCustomerText: true })).toBe("none");
    expect(decideOpenClawCodeContextModeWithoutWords({ ...base, debug: true, hasCustomerText: true })).toBe("full");
    expect(decideOpenClawCodeContextModeWithoutWords({ page: "home", chatId: "chat-1", navigate: true, hasCustomerText: true })).toBe("none");
  });

  it("reads no words: a review or bug-hunt sentence alone is a simple turn", () => {
    const messages = [{ role: "user", content: "Granska koden, sidan kraschar" }];
    expect(decideOpenClawTurnNeed({ messages })).toBe("review");
    expect(decideOpenClawTurnNeedFromSignals({ messages })).toBe("simple");
    expect(decideOpenClawTurnNeedFromSignals({ messages, hasOpenFindings: true })).toBe("review");
    expect(decideOpenClawTurnNeedFromSignals({ messages, repairOnly: true })).toBe("repair");
    expect(decideOpenClawTurnNeedFromSignals({ messages, buildConsent: true })).toBe("change");
    expect(decideOpenClawTurnNeedFromSignals({ messages, hasAttachment: true })).toBe("attachment");
  });

  it.each<[string, Partial<AlinaTurnSignals>, string]>([
    ["an owned chat's manifest floor", {}, "balanced"],
    ["open findings", { hasOpenFindings: true }, "strong"],
    ["a repair mission", { repairOnly: true }, "strong"],
    ["consent with a power", { buildConsent: true, canAct: true }, "strong"],
    ["a guest", { guest: true }, OPENCLAW_GUEST_ROUTE.lane],
    ["routing switched off", { routingEnabled: false }, "strong"],
    // Röstspåret 2026-12-12: samma regel som chat-routen (`resolveAlinaVoiceRoute`).
    // Utan ord känns småprat inte igen, så rösten stannar på textens golv.
    ["a short voice turn", { voiceTurn: { fullCode: false, lookup: false, attachment: false } }, "balanced"],
    ["a voice turn with the whole code", { voiceTurn: { fullCode: true, lookup: false, attachment: false } }, "balanced"],
    ["a voice turn with open findings", { hasOpenFindings: true, voiceTurn: { fullCode: false, lookup: false, attachment: false } }, "strong"],
  ])("picks the lane from %s", (_label, change, lane) => {
    expect(alinaContextModelWithoutWords({ ...owned, ...change }).lane).toBe(lane);
  });

  it("always carries the voice facts where the voice lane has an owned version", () => {
    expect(alinaContextModelWithoutWords({ ...owned, voiceFactsEligible: true }).voiceFacts).toBe(true);
    expect(alinaContextModelWithoutWords(owned)).not.toHaveProperty("voiceFacts");
  });

  it("does nothing outside shadow and never computes the choices", () => {
    const choices = vi.fn();
    const log = vi.fn();
    for (const mode of ["keyword", "interpretation"] as const) {
      expect(logAlinaContextModelShadow(choices, { mode: inMode(mode), log })).toBeNull();
    }
    expect(choices).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("logs the difference as ids in shadow", () => {
    const log = vi.fn();
    const diff = logAlinaContextModelShadow(() => ({
      keyword: { lane: "strong", codeContext: "full", reviewBlock: true, voiceFacts: false },
      wordless: { lane: "balanced", codeContext: "manifest", reviewBlock: false, voiceFacts: true },
    }), { mode: inMode("shadow"), log });
    expect(diff).toEqual({
      point: "alinaContextModel",
      source: "fallback",
      keywordOnly: ["context:full", "lane:strong", "review-block"],
      interpretationOnly: ["context:manifest", "lane:balanced", "voice-facts"],
      agreed: [],
      same: false,
      dropped: [],
    });
    expect(log).toHaveBeenCalledWith("[interpretation] diff", diff);
  });

  it("never lets a failing shadow reach the turn", () => {
    const log = vi.fn();
    expect(logAlinaContextModelShadow(() => {
      throw new Error("boom");
    }, { mode: inMode("shadow"), log })).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });
});
