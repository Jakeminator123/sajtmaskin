import { afterEach, describe, expect, it, vi } from "vitest";
import { toAnthropicEffort } from "./engine";

async function loadDefaultThinkingModule(env: {
  defaultThinking?: string;
}) {
  vi.resetModules();
  vi.doMock("@/lib/env", () => ({
    getServerEnv: () => ({
      SAJTMASKIN_DEFAULT_THINKING: env.defaultThinking,
    }),
  }));
  return import("./default-thinking");
}

afterEach(() => {
  vi.resetModules();
});

describe("getDefaultThinkingEnabled", () => {
  it("returns true when SAJTMASKIN_DEFAULT_THINKING is affirmative", async () => {
    const { getDefaultThinkingEnabled } = await loadDefaultThinkingModule({
      defaultThinking: "true",
    });

    expect(getDefaultThinkingEnabled()).toBe(true);
  });

  it("returns false when SAJTMASKIN_DEFAULT_THINKING is unset", async () => {
    const { getDefaultThinkingEnabled } = await loadDefaultThinkingModule({});

    expect(getDefaultThinkingEnabled()).toBe(false);
  });

  it("returns false when SAJTMASKIN_DEFAULT_THINKING is explicitly false", async () => {
    const { getDefaultThinkingEnabled } = await loadDefaultThinkingModule({
      defaultThinking: "false",
    });

    expect(getDefaultThinkingEnabled()).toBe(false);
  });
});

describe("toAnthropicEffort", () => {
  it.each(["claude-opus-5.5", "claude-fable-5.2", "claude-opus-4.8"])(
    "maps shared reasoning effort levels to supported Anthropic effort levels on %s",
    (modelId) => {
      expect(toAnthropicEffort("none", modelId)).toBe("low");
      expect(toAnthropicEffort("low", modelId)).toBe("low");
      expect(toAnthropicEffort("medium", modelId)).toBe("medium");
      expect(toAnthropicEffort("high", modelId)).toBe("high");
      expect(toAnthropicEffort("max", modelId)).toBe("max");
    },
  );

  it.each([
    "claude-opus-5.5",
    "claude-opus-5-5",
    "claude-fable-5.2",
    "anthropic-direct/claude-fable-5-2",
  ])("keeps xhigh on %s, which supports it", (modelId) => {
    expect(toAnthropicEffort("xhigh", modelId)).toBe("xhigh");
  });

  it.each(["claude-opus-4.8", "claude-opus-4-6", "claude-haiku-4-5-20251001"])(
    "falls back to max for xhigh on %s, which lacks it",
    (modelId) => {
      expect(toAnthropicEffort("xhigh", modelId)).toBe("max");
    },
  );
});
