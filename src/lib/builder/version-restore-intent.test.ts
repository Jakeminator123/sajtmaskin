import { describe, expect, it } from "vitest";
import { isVersionRestoreChatRequest } from "./version-restore-intent";

describe("isVersionRestoreChatRequest", () => {
  it.each(["Backa", "backa.", "Ångra", "undo", "förra versionen", "gå tillbaka"])(
    "matches short restore ask: %s",
    (message) => {
      expect(isVersionRestoreChatRequest(message)).toBe(true);
    },
  );

  it.each([
    "Backa färgerna till blått",
    "Kan du backa hero-sektionen?",
    "Gör menyn bättre",
    "",
  ])("leaves ordinary prompts alone: %s", (message) => {
    expect(isVersionRestoreChatRequest(message)).toBe(false);
  });
});
