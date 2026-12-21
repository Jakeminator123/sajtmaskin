import { describe, expect, it } from "vitest";
import { PROJECT_CREATE_FALLBACK_MESSAGE, projectCreateErrorMessage } from "./project-create-error";

describe("projectCreateErrorMessage (F-27)", () => {
  it("visar serverns svenska besked som det är", () => {
    expect(projectCreateErrorMessage(new Error("Logga in för att bygga hemsidan."))).toBe(
      "Logga in för att bygga hemsidan.",
    );
  });

  it.each([
    new Error("Failed to create project"),
    new Error("Invalid request body"),
    new Error(""),
    new TypeError("Failed to fetch"),
    new SyntaxError("Unexpected token < in JSON"),
    "inte ett Error",
  ])("byter engelska texter, nätfel och trasiga svar mot ett svenskt besked (%s)", (error) => {
    expect(projectCreateErrorMessage(error)).toBe(PROJECT_CREATE_FALLBACK_MESSAGE);
  });
});
